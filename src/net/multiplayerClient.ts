import {
  sanitizeRoomCode,
  type ClientArmoryActionMessage,
  type ClientEnvelope,
  type RadarActionPayload,
  type RoomTelemetrySnapshot,
  type ServerActionResultMessage,
  type ServerEnvelope,
  type ServerWorldSnapshotMessage,
  type WireCombatEvent,
} from './protocol.ts';
import type {
  BattleMode,
  ControlInput,
  GroundWeapon,
  RoleType,
  Team,
} from '../types.ts';

const SESSION_STORAGE_KEY = 'frontline_x_session_token_v2';

export class MultiplayerClient {
  private ws: WebSocket | null = null;
  private connected = false;
  private authoritativeReady = false;

  private localId = `local-${Math.random().toString(36).slice(2, 6)}`;
  private sessionToken: string | undefined;
  private localCallsign = 'VANGUARD-01';
  private assignedTeam: Team = 'blue';
  private assignedRole: RoleType = 'ground';
  private playerUnitId = '';
  private preferredMode: BattleMode = '5v5';
  private roomCode = '';

  private roomTelemetry: RoomTelemetrySnapshot | null = null;
  private latestSnapshot: ServerWorldSnapshotMessage | null = null;
  private combatEvents: WireCombatEvent[] = [];
  private actionResults: ServerActionResultMessage[] = [];

  private inputSeq = 1;
  private rttMs = 0;
  private serverTick = 0;
  private ackedServerTick = 0;
  private lastInputSentMs = 0;
  private accDt = 0;
  private accAimYaw = 0;
  private accAimPitch = 0;
  private latchedPrimary = false;
  private latchedSecondary = false;
  private latchedRepair = false;
  private latchedBreach = false;
  private latchedFlare = false;
  private pingIntervalId: ReturnType<typeof setInterval> | null = null;
  private reconnectTimeoutId: ReturnType<typeof setTimeout> | null = null;
  private reconnectAttempts = 0;
  private manualClose = false;

  constructor() {
    this.sessionToken = this.loadSavedToken();
  }

  private loadSavedToken(): string | undefined {
    try {
      if (typeof sessionStorage !== 'undefined') {
        const val = sessionStorage.getItem(SESSION_STORAGE_KEY);
        return val && val.length >= 8 ? val : undefined;
      }
    } catch {
      // Ignore storage restrictions
    }
    return undefined;
  }

  private saveToken(token: string): void {
    this.sessionToken = token;
    try {
      if (typeof sessionStorage !== 'undefined') {
        sessionStorage.setItem(SESSION_STORAGE_KEY, token);
      }
    } catch {
      // Ignore storage restrictions
    }
  }

  connect(): void {
    if (typeof window === 'undefined' || typeof WebSocket === 'undefined') return;
    if (
      this.ws &&
      (this.ws.readyState === WebSocket.OPEN ||
        this.ws.readyState === WebSocket.CONNECTING)
    ) {
      return;
    }

    this.manualClose = false;
    try {
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const url = `${protocol}//${window.location.host}/ws`;
      const socket = new WebSocket(url);
      this.ws = socket;

      socket.addEventListener('open', () => {
        this.connected = true;
        this.reconnectAttempts = 0;
        this.sendEnvelope({
          type: 'hello',
          sessionToken: this.sessionToken,
          preferredMode: this.preferredMode,
          preferredRole: this.assignedRole,
          roomCode: sanitizeRoomCode(this.roomCode),
        });
        this.startPingLoop();
      });

      socket.addEventListener('message', (event) => {
        this.handleMessage(String(event.data));
      });

      socket.addEventListener('close', () => {
        this.connected = false;
        this.authoritativeReady = false;
        this.stopPingLoop();
        if (!this.manualClose) {
          this.scheduleReconnect();
        }
      });

      socket.addEventListener('error', () => {
        this.connected = false;
      });
    } catch {
      this.connected = false;
      this.scheduleReconnect();
    }
  }

  disconnect(): void {
    this.manualClose = true;
    this.stopPingLoop();
    if (this.reconnectTimeoutId) {
      clearTimeout(this.reconnectTimeoutId);
      this.reconnectTimeoutId = null;
    }
    this.ws?.close();
    this.ws = null;
    this.connected = false;
    this.authoritativeReady = false;
  }

  private scheduleReconnect(): void {
    if (this.reconnectTimeoutId || this.manualClose) return;
    const delayMs = Math.min(5000, 900 * Math.pow(1.6, this.reconnectAttempts));
    this.reconnectAttempts += 1;
    this.reconnectTimeoutId = setTimeout(() => {
      this.reconnectTimeoutId = null;
      this.connect();
    }, delayMs);
  }

  private startPingLoop(): void {
    this.stopPingLoop();
    this.sendPing();
    this.pingIntervalId = setInterval(() => {
      this.sendPing();
    }, 2000);
  }

  private stopPingLoop(): void {
    if (this.pingIntervalId) {
      clearInterval(this.pingIntervalId);
      this.pingIntervalId = null;
    }
  }

  private sendPing(): void {
    if (!this.connected) return;
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    this.sendEnvelope({
      type: 'ping_rtt',
      clientTime: now,
      ackTick: this.ackedServerTick,
    });
  }

  private sendEnvelope(msg: ClientEnvelope): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    try {
      this.ws.send(JSON.stringify(msg));
    } catch {
      // Ignore transient send failures
    }
  }

  private handleMessage(raw: string): void {
    let parsed: ServerEnvelope;
    try {
      parsed = JSON.parse(raw) as ServerEnvelope;
    } catch {
      return;
    }

    switch (parsed.type) {
      case 'welcome': {
        this.authoritativeReady = true;
        this.localId = parsed.playerId;
        this.saveToken(parsed.sessionToken);
        this.localCallsign = parsed.callsign;
        this.assignedTeam = parsed.team;
        this.assignedRole = parsed.role;
        this.playerUnitId = parsed.unitId;
        this.roomTelemetry = parsed.room;
        return;
      }

      case 'room_joined': {
        this.authoritativeReady = true;
        this.localId = parsed.playerId;
        this.saveToken(parsed.sessionToken);
        this.localCallsign = parsed.callsign;
        this.assignedTeam = parsed.team;
        this.assignedRole = parsed.role;
        this.playerUnitId = parsed.unitId;
        this.roomTelemetry = parsed.room;
        return;
      }

      case 'world_snapshot': {
        this.authoritativeReady = true;
        this.serverTick = parsed.serverTick;
        this.playerUnitId = parsed.playerUnitId;
        this.assignedTeam = parsed.playerTeam;
        this.assignedRole = parsed.playerRole;
        this.roomTelemetry = parsed.room;
        if (parsed.events.length > 0) {
          this.combatEvents.push(...parsed.events);
        }
        this.latestSnapshot = parsed;
        return;
      }

      case 'action_result': {
        this.actionResults.push(parsed);
        return;
      }

      case 'pong_rtt': {
        const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
        const sample = Math.max(1, Math.round(now - parsed.clientTime));
        this.rttMs =
          this.rttMs === 0 ? sample : Math.round(this.rttMs * 0.7 + sample * 0.3);
        this.serverTick = Math.max(this.serverTick, parsed.serverTick);
        return;
      }

      case 'error': {
        return;
      }
    }
  }

  // --- AUTHORITATIVE CLIENT INTENTS ---

  setRoomCode(code: string): void {
    this.roomCode = sanitizeRoomCode(code) ?? '';
  }

  getRoomCode(): string {
    return this.roomCode;
  }

  joinRoom(
    mode: BattleMode,
    role: RoleType,
    deploy: boolean,
    customRoomCode?: string,
  ): void {
    this.preferredMode = mode;
    this.assignedRole = role;
    if (customRoomCode !== undefined) {
      this.roomCode = sanitizeRoomCode(customRoomCode) ?? '';
    }
    this.sendEnvelope({
      type: 'join_room',
      mode,
      role,
      roomCode: sanitizeRoomCode(this.roomCode),
      deploy,
    });
  }

  sendInputCommand(
    input: ControlInput,
    dt: number,
    groundWeapon: GroundWeapon,
  ): number {
    this.accDt += dt;
    this.accAimYaw += input.aimDeltaYaw;
    this.accAimPitch += input.aimDeltaPitch;
    this.latchedPrimary = this.latchedPrimary || input.firingPrimary;
    this.latchedSecondary = this.latchedSecondary || input.firingSecondary;
    this.latchedRepair = this.latchedRepair || input.repairPressed;
    this.latchedBreach = this.latchedBreach || input.breachPressed;
    this.latchedFlare = this.latchedFlare || input.flarePressed;

    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const urgentAction =
      input.breachPressed || input.flarePressed || input.firingSecondary;

    // 30Hz upstream command cadence (~32ms) with immediate flush on tactical button triggers
    if (!urgentAction && now - this.lastInputSentMs < 32 && this.accDt < 0.045) {
      return this.inputSeq;
    }

    this.lastInputSentMs = now;
    const seq = this.inputSeq++;
    this.sendEnvelope({
      type: 'input_cmd',
      seq,
      ackTick: this.ackedServerTick,
      dt: Math.min(0.08, this.accDt),
      moveX: input.moveX,
      moveY: input.moveY,
      aimDeltaYaw: this.accAimYaw,
      aimDeltaPitch: this.accAimPitch,
      firingPrimary: this.latchedPrimary,
      firingSecondary: this.latchedSecondary,
      repairPressed: this.latchedRepair,
      breachPressed: this.latchedBreach,
      flarePressed: this.latchedFlare,
      sprint: input.sprint,
      groundWeapon,
    });

    this.accDt = 0;
    this.accAimYaw = 0;
    this.accAimPitch = 0;
    this.latchedPrimary = false;
    this.latchedSecondary = false;
    this.latchedRepair = false;
    this.latchedBreach = false;
    this.latchedFlare = false;
    return seq;
  }

  sendSwitchRole(role: RoleType): void {
    this.assignedRole = role;
    this.sendEnvelope({ type: 'switch_role', role });
  }

  sendRadarAction(payload: RadarActionPayload): void {
    this.sendEnvelope({ type: 'radar_action', ...payload });
  }

  sendArmoryAction(
    payload:
      | {
          action: 'unlock_or_equip';
          kind: 'tool' | 'theme' | 'camo';
          itemId: Extract<
            ClientArmoryActionMessage,
            { action: 'unlock_or_equip' }
          >['itemId'];
        }
      | { action: 'toggle_sandbox'; enabled: boolean },
  ): void {
    this.sendEnvelope({ type: 'armory_action', ...payload });
  }

  sendQuickAction(
    action: 'deploy_drone' | 'plant_breach' | 'trigger_decoy',
  ): void {
    this.sendEnvelope({ type: 'quick_action', action });
  }

  sendVoiceCallout(text: string): void {
    this.sendEnvelope({ type: 'voice_callout', text });
  }

  // --- SNAPSHOT & TELEMETRY ACCESSORS ---

  consumeLatestSnapshot(): ServerWorldSnapshotMessage | null {
    const snap = this.latestSnapshot;
    this.latestSnapshot = null;
    if (snap) {
      this.ackedServerTick = Math.max(this.ackedServerTick, snap.serverTick);
    }
    return snap;
  }

  drainCombatEvents(): WireCombatEvent[] {
    if (this.combatEvents.length === 0) return [];
    const out = this.combatEvents;
    this.combatEvents = [];
    return out;
  }

  drainActionResults(): ServerActionResultMessage[] {
    if (this.actionResults.length === 0) return [];
    const out = this.actionResults;
    this.actionResults = [];
    return out;
  }

  isConnected(): boolean {
    return this.connected;
  }

  isAuthoritative(): boolean {
    return this.connected && this.authoritativeReady;
  }

  getRoomTelemetry(): RoomTelemetrySnapshot | null {
    return this.roomTelemetry;
  }

  getPeerCount(): number {
    return this.roomTelemetry?.humanPlayers ?? (this.connected ? 1 : 0);
  }

  getRttMs(): number {
    return this.rttMs;
  }

  getServerTick(): number {
    return this.serverTick;
  }

  getLocalId(): string {
    return this.localId;
  }

  getPlayerUnitId(): string {
    return this.playerUnitId;
  }

  getCallsign(): string {
    return this.localCallsign;
  }

  getAssignedTeam(): Team {
    return this.assignedTeam;
  }
}
