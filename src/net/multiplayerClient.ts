import type { RemotePeerSnapshot, RoleType, Team } from '../types.ts';

export interface MultiplayerEvent {
  type: 'fire_event' | 'radar_ping' | 'sam_launch' | 'repair_event' | 'voice_callout';
  senderId?: string;
  senderCallsign?: string;
  senderTeam?: Team;
  payload?: Record<string, unknown>;
}

export class MultiplayerClient {
  private ws: WebSocket | null = null;
  private connected = false;
  private localId = `local-${Math.random().toString(36).slice(2, 6)}`;
  private localCallsign = 'VANGUARD-01';
  private assignedTeam: Team = 'blue';
  private peers = new Map<string, RemotePeerSnapshot>();
  private eventQueue: MultiplayerEvent[] = [];
  private lastSentAt = 0;

  connect(): void {
    if (typeof window === 'undefined' || typeof WebSocket === 'undefined') return;
    try {
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const url = `${protocol}//${window.location.host}/ws`;
      const socket = new WebSocket(url);
      this.ws = socket;

      socket.addEventListener('open', () => {
        this.connected = true;
      });

      socket.addEventListener('message', (event) => {
        this.handleMessage(String(event.data));
      });

      socket.addEventListener('close', () => {
        this.connected = false;
        this.peers.clear();
      });

      socket.addEventListener('error', () => {
        this.connected = false;
      });
    } catch {
      this.connected = false;
    }
  }

  private handleMessage(raw: string): void {
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return;
    }

    const msgType = typeof msg.type === 'string' ? msg.type : '';

    if (msgType === 'welcome') {
      if (typeof msg.playerId === 'string') this.localId = msg.playerId;
      if (typeof msg.callsign === 'string') this.localCallsign = msg.callsign;
      if (msg.team === 'blue' || msg.team === 'red') this.assignedTeam = msg.team;
      this.peers.clear();
      if (Array.isArray(msg.peers)) {
        for (const item of msg.peers) {
          const snap = this.parsePeer(item);
          if (snap && snap.id !== this.localId) {
            this.peers.set(snap.id, snap);
          }
        }
      }
      return;
    }

    if (msgType === 'peer_joined') {
      const snap = this.parsePeer(msg.peer);
      if (snap && snap.id !== this.localId) {
        this.peers.set(snap.id, snap);
      }
      return;
    }

    if (msgType === 'peer_left' && typeof msg.id === 'string') {
      this.peers.delete(msg.id);
      return;
    }

    if (msgType === 'player_state') {
      const snap = this.parsePeer(msg);
      if (snap && snap.id !== this.localId) {
        this.peers.set(snap.id, snap);
      }
      return;
    }

    if (
      msgType === 'fire_event' ||
      msgType === 'radar_ping' ||
      msgType === 'sam_launch' ||
      msgType === 'repair_event' ||
      msgType === 'voice_callout'
    ) {
      this.eventQueue.push({
        type: msgType,
        senderId: typeof msg.senderId === 'string' ? msg.senderId : undefined,
        senderCallsign: typeof msg.senderCallsign === 'string' ? msg.senderCallsign : undefined,
        senderTeam: msg.senderTeam === 'blue' || msg.senderTeam === 'red' ? msg.senderTeam : undefined,
        payload: (msg.payload && typeof msg.payload === 'object'
          ? (msg.payload as Record<string, unknown>)
          : msg) as Record<string, unknown>,
      });
    }
  }

  private parsePeer(raw: unknown): RemotePeerSnapshot | null {
    if (!raw || typeof raw !== 'object') return null;
    const obj = raw as Record<string, unknown>;
    if (typeof obj.id !== 'string') return null;
    const roleRaw = typeof obj.role === 'string' ? obj.role : 'ground';
    const validRole: RoleType =
      roleRaw === 'tank' ||
      roleRaw === 'mlrs' ||
      roleRaw === 'jet' ||
      roleRaw === 'radar' ||
      roleRaw === 'ground'
        ? roleRaw
        : 'ground';

    return {
      id: obj.id,
      callsign: typeof obj.callsign === 'string' ? obj.callsign : 'ALLY',
      team: obj.team === 'red' ? 'red' : 'blue',
      role: validRole,
      x: typeof obj.x === 'number' ? obj.x : 0,
      y: typeof obj.y === 'number' ? obj.y : 1.7,
      z: typeof obj.z === 'number' ? obj.z : -155,
      yaw: typeof obj.yaw === 'number' ? obj.yaw : 0,
      pitch: typeof obj.pitch === 'number' ? obj.pitch : 0,
      hp: typeof obj.hp === 'number' ? obj.hp : 100,
    };
  }

  sendState(state: {
    role: RoleType;
    x: number;
    y: number;
    z: number;
    yaw: number;
    pitch: number;
    hp: number;
  }): void {
    if (!this.connected || !this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    const now = performance.now();
    if (now - this.lastSentAt < 65) return;
    this.lastSentAt = now;
    try {
      this.ws.send(
        JSON.stringify({
          type: 'player_state',
          ...state,
        }),
      );
    } catch {
      // Ignore send errors
    }
  }

  sendEvent(
    type: MultiplayerEvent['type'],
    payload: Record<string, unknown>,
  ): void {
    if (!this.connected || !this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    try {
      this.ws.send(
        JSON.stringify({
          type,
          payload,
        }),
      );
    } catch {
      // Ignore send errors
    }
  }

  drainEvents(): MultiplayerEvent[] {
    if (this.eventQueue.length === 0) return [];
    const copy = this.eventQueue;
    this.eventQueue = [];
    return copy;
  }

  getRemotePeers(): RemotePeerSnapshot[] {
    return Array.from(this.peers.values());
  }

  isConnected(): boolean {
    return this.connected;
  }

  getPeerCount(): number {
    return this.peers.size + (this.connected ? 1 : 0);
  }

  getLocalId(): string {
    return this.localId;
  }

  getCallsign(): string {
    return this.localCallsign;
  }

  getAssignedTeam(): Team {
    return this.assignedTeam;
  }
}
