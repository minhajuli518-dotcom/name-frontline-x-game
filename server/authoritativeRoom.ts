import { randomUUID } from 'node:crypto';
import {
  RECONNECT_GRACE_MS,
  SERVER_TICK_HZ,
  type ClientArmoryActionMessage,
  type ClientInputCommandMessage,
  type ClientQuickActionMessage,
  type ClientRadarActionMessage,
  type RoomTelemetrySnapshot,
  type ServerEnvelope,
  type ServerWorldSnapshotMessage,
  type WireCombatEvent,
  type WireMatchSnapshot,
} from '../src/net/protocol.ts';
import {
  applyBorderAndBounds,
  clamp,
  dist2D,
  dist3D,
  round2,
  stepUnitKinematics,
} from '../src/sim/sharedPhysics.ts';
import {
  ARENA_HALF_D,
  ARENA_HALF_W,
  ARMORY_ITEM_COSTS,
  BLUE_HQ_Z,
  BLUE_RADAR_Z,
  BORDER_Z,
  MATCH_DURATION_BY_MODE,
  MAX_HP_BY_ROLE,
  MODE_MAX_PLAYERS,
  MODE_QUOTAS,
  PROXIMITY_VOICE_RANGE,
  RED_HQ_Z,
  RED_RADAR_Z,
  SECTOR_X,
  SECTORS,
  sectorFromX,
  type ArmoryState,
  type BattleMode,
  type BorderGate,
  type CamoId,
  type CommsMessage,
  type DecoyBlip,
  type GroundWeapon,
  type HudThemeId,
  type MainHQ,
  type PlayerResources,
  type Projectile,
  type RadarPing,
  type RadarStation,
  type RepairBeamEffect,
  type RoleType,
  type SectorId,
  type SupplyCrate,
  type Team,
  type ToolId,
  type UnitEntity,
} from '../src/types.ts';
import { filterWorldForViewer } from './interestFilter.ts';

export type { ServerWorldSnapshotMessage };

export interface PlayerSession {
  playerId: string;
  sessionToken: string;
  callsign: string;
  team: Team;
  role: RoleType;
  unitId: string;
  deployed: boolean;
  groundWeapon: GroundWeapon;
  armory: ArmoryState;
  resources: PlayerResources;
  lastAckSeq: number;
  lastClientAckTick: number;
  lastSentSnapshotTick: number;
  inputBudgetSec: number;
  droneWeldCooldown: number;
  gateWarnCooldown: number;
  pendingEvents: WireCombatEvent[];
  connected: boolean;
  disconnectedAtMs: number | null;
  isBackpressured: (() => boolean) | null;
  send: ((msg: ServerEnvelope) => void) | null;
}

interface TeamTacticalState {
  samCooldown: number;
  cruiseCooldown: number;
  reconDroneTimer: number;
  reconSector: SectorId;
  radarAlertCooldown: number;
}

const CRATE_COORDS: ReadonlyArray<readonly [number, number]> = [
  [-115, -52],
  [0, -52],
  [115, -52],
  [-55, -24],
  [55, -24],
  [-115, 52],
  [0, 52],
  [115, 52],
];

export class AuthoritativeRoom {
  readonly roomId: string;
  readonly roomCode: string;
  readonly isCustomRoom: boolean;
  mode: BattleMode;

  serverTick = 0;
  timeNow = 0;
  started = false;
  ended = false;
  endedAtMs: number | null = null;
  winner: Team | null = null;
  winReason = '';
  timeRemaining: number;
  phase: 1 | 2 | 3 = 1;
  blueScore = 0;
  redScore = 0;

  units: UnitEntity[] = [];
  radars: RadarStation[] = [];
  gates: BorderGate[] = [];
  hqs: Record<Team, MainHQ>;
  crates: SupplyCrate[] = [];
  projectiles: Projectile[] = [];
  pings: RadarPing[] = [];
  decoys: DecoyBlip[] = [];
  activeRepairBeam: RepairBeamEffect | null = null;

  private readonly sessions = new Map<string, PlayerSession>();
  private readonly sessionsByToken = new Map<string, PlayerSession>();
  private readonly teamTactical: Record<Team, TeamTacticalState> = {
    blue: {
      samCooldown: 0,
      cruiseCooldown: 0,
      reconDroneTimer: 0,
      reconSector: 'bravo',
      radarAlertCooldown: 0,
    },
    red: {
      samCooldown: 0,
      cruiseCooldown: 0,
      reconDroneTimer: 0,
      reconSector: 'bravo',
      radarAlertCooldown: 0,
    },
  };

  private idCounter = 1;
  private playerSeq = 1;
  private ambientCommsTimer = 4.0;
  lastActivityMs = Date.now();

  constructor(params: {
    roomId: string;
    roomCode: string;
    mode: BattleMode;
    isCustomRoom: boolean;
  }) {
    this.roomId = params.roomId;
    this.roomCode = params.roomCode;
    this.mode = params.mode;
    this.isCustomRoom = params.isCustomRoom;
    this.timeRemaining = MATCH_DURATION_BY_MODE[params.mode];
    this.hqs = {
      blue: { team: 'blue', x: 0, z: BLUE_HQ_Z, hp: 4500, maxHp: 4500 },
      red: { team: 'red', x: 0, z: RED_HQ_Z, hp: 4500, maxHp: 4500 },
    };
    this.resetWorld(params.mode);
  }

  resetWorld(mode: BattleMode = this.mode): void {
    this.mode = mode;
    this.started = false;
    this.ended = false;
    this.endedAtMs = null;
    this.winner = null;
    this.winReason = '';
    this.timeRemaining = MATCH_DURATION_BY_MODE[mode];
    this.phase = 1;
    this.blueScore = 0;
    this.redScore = 0;

    this.units = [];
    this.projectiles = [];
    this.pings = [];
    this.decoys = [];
    this.activeRepairBeam = null;

    for (const team of ['blue', 'red'] as const) {
      this.teamTactical[team] = {
        samCooldown: 0,
        cruiseCooldown: 0,
        reconDroneTimer: 0,
        reconSector: 'bravo',
        radarAlertCooldown: 0,
      };
    }

    this.hqs = {
      blue: { team: 'blue', x: 0, z: BLUE_HQ_Z, hp: 4500, maxHp: 4500 },
      red: { team: 'red', x: 0, z: RED_HQ_Z, hp: 4500, maxHp: 4500 },
    };

    this.radars = [];
    for (const team of ['blue', 'red'] as const) {
      const z = team === 'blue' ? BLUE_RADAR_Z : RED_RADAR_Z;
      for (const sector of SECTORS) {
        this.radars.push({
          id: `${team}-${sector}`,
          team,
          sector,
          x: SECTOR_X[sector],
          z,
          hp: 1000,
          maxHp: 1000,
          online: true,
        });
      }
    }

    this.gates = SECTORS.map((sector) => ({
      id: `gate-${sector}`,
      sector,
      x: SECTOR_X[sector],
      z: BORDER_Z,
      hp: 2000,
      maxHp: 2000,
      breached: false,
      breachedBy: null,
      captureProgress: 0,
    }));

    this.crates = CRATE_COORDS.map(([cx, cz], idx) => ({
      id: `crate-${idx}`,
      x: cx,
      z: cz,
      active: true,
      respawnTimer: 0,
    }));

    this.spawnInitialTeamRoster('blue', mode);
    this.spawnInitialTeamRoster('red', mode);

    // Re-bind any existing sessions to fresh units in the reset match
    for (const session of this.sessions.values()) {
      session.resources.scrapParts = 160;
      session.resources.kills = 0;
      session.resources.repairsDone = 0;
      session.resources.breachesDone = 0;
      session.resources.droneActiveTimer = 0;
      session.resources.decoyActiveTimer = 0;
      session.resources.decoyCooldown = 0;
      session.unitId = '';
      this.claimUnitForSession(session, session.role);
      if (session.deployed && session.connected) {
        this.started = true;
      }
    }
  }

  private spawnInitialTeamRoster(team: Team, mode: BattleMode): void {
    const quotas = MODE_QUOTAS[mode];
    let fieldSlot = 0;
    const rolesOrder: RoleType[] = ['radar', 'jet', 'tank', 'mlrs', 'ground'];
    for (const role of rolesOrder) {
      for (let i = 0; i < quotas[role]; i++) {
        const slotIndex = role === 'radar' ? i : fieldSlot++;
        this.units.push(this.createUnit(team, role, null, slotIndex, i + 1));
      }
    }
  }

  private createUnit(
    team: Team,
    role: RoleType,
    ownerSession: PlayerSession | null,
    slotIndex: number,
    callsignNum = slotIndex + 1,
  ): UnitEntity {
    const isHuman = ownerSession !== null;
    const sector = SECTORS[slotIndex % SECTORS.length];
    const dir = team === 'blue' ? 1 : -1;
    const laneJitter = ((slotIndex % 5) - 2) * 14;
    let x = SECTOR_X[sector] + laneJitter;
    let y = 0;
    let z = team === 'blue' ? -135 : 135;

    if (role === 'ground') {
      z = team === 'blue' ? -95 - (slotIndex % 4) * 12 : 95 + (slotIndex % 4) * 12;
      if (isHuman) {
        x = ((slotIndex % 3) - 1) * 14;
        z = team === 'blue' ? -58 : 58;
      }
    } else if (role === 'tank') {
      z = team === 'blue' ? -118 - (slotIndex % 3) * 14 : 118 + (slotIndex % 3) * 14;
      if (isHuman) {
        x = 6 + ((slotIndex % 3) - 1) * 12;
        z = team === 'blue' ? -84 : 84;
      }
    } else if (role === 'mlrs') {
      z = team === 'blue' ? -145 : 145;
      if (isHuman) {
        x = -24 + (slotIndex % 2) * 16;
        z = team === 'blue' ? -112 : 112;
      }
    } else if (role === 'jet') {
      y = 42 + (slotIndex % 4) * 6;
      z = team === 'blue' ? -175 : 175;
      if (isHuman) {
        x = ((slotIndex % 3) - 1) * 20;
        y = 46;
        z = team === 'blue' ? -165 : 165;
      }
    } else {
      x = 0;
      y = 0;
      z = team === 'blue' ? BLUE_HQ_Z : RED_HQ_Z;
    }

    const yaw = dir > 0 ? 0 : Math.PI;
    const prefix = team === 'blue' ? 'BLUE' : 'RED';
    const roleTag = role.toUpperCase();
    const callsign = ownerSession
      ? ownerSession.callsign
      : `${prefix}-${roleTag}-${String(callsignNum).padStart(2, '0')}`;

    return {
      id: `u-${team}-${this.idCounter++}`,
      team,
      role,
      isPlayer: false,
      isRemotePeer: false,
      ownerPlayerId: ownerSession?.playerId ?? null,
      callsign,
      x,
      y,
      z,
      vx: 0,
      vy: 0,
      vz: 0,
      yaw,
      pitch: 0,
      roll: 0,
      turretYaw: yaw,
      hp: MAX_HP_BY_ROLE[role],
      maxHp: MAX_HP_BY_ROLE[role],
      disabledTimer: 0,
      targetId: null,
      fireCooldown: isHuman ? 0 : Math.random() * 0.6,
      secondaryCooldown: isHuman ? 0 : Math.random() * 1.2,
      flareCooldown: 0,
      lockedBySam: 0,
      respawnTimer: 0,
      sector: sectorFromX(x),
      spawnSlot: slotIndex,
      speed: role === 'jet' ? 40 : 0,
      alive: true,
    };
  }

  getActiveHumanCount(): number {
    let count = 0;
    for (const s of this.sessions.values()) {
      if (s.connected) count += 1;
    }
    return count;
  }

  getReservedSlotCount(): number {
    return this.sessions.size;
  }

  isFull(): boolean {
    return this.sessions.size >= MODE_MAX_PLAYERS[this.mode];
  }

  hasToken(sessionToken: string): boolean {
    return this.sessionsByToken.has(sessionToken);
  }

  private pickBalancedTeam(): Team {
    let blue = 0;
    let red = 0;
    for (const s of this.sessions.values()) {
      if (s.team === 'blue') blue += 1;
      else red += 1;
    }
    return blue <= red ? 'blue' : 'red';
  }

  addOrResumePlayer(params: {
    sessionToken?: string;
    role: RoleType;
    deploy: boolean;
    isBackpressured?: () => boolean;
    send: (msg: ServerEnvelope) => void;
  }): { session: PlayerSession; resumed: boolean } {
    this.lastActivityMs = Date.now();

    if (params.sessionToken) {
      const existing = this.sessionsByToken.get(params.sessionToken);
      if (existing) {
        existing.connected = true;
        existing.disconnectedAtMs = null;
        existing.lastClientAckTick = this.serverTick;
        existing.lastSentSnapshotTick = this.serverTick;
        existing.isBackpressured = params.isBackpressured ?? null;
        existing.send = params.send;
        if (params.deploy) {
          if (this.ended) {
            this.resetWorld(this.mode);
          }
          existing.deployed = true;
          this.started = true;
        }
        if (existing.role !== params.role && params.deploy) {
          this.switchSessionRole(existing.playerId, params.role);
        }
        return { session: existing, resumed: true };
      }
    }

    if (this.ended && params.deploy) {
      this.resetWorld(this.mode);
    }

    const seq = this.playerSeq++;
    const team = this.pickBalancedTeam();
    const playerId = `op-${seq}-${randomUUID().slice(0, 6)}`;
    const sessionToken = randomUUID().replace(/-/g, '');
    const callsign = `${team === 'blue' ? 'VANGUARD' : 'IRON'}-${String(seq).padStart(2, '0')}`;

    const session: PlayerSession = {
      playerId,
      sessionToken,
      callsign,
      team,
      role: params.role,
      unitId: '',
      deployed: params.deploy,
      groundWeapon: 'rifle',
      armory: {
        equippedTool: 'standard_wrench',
        equippedHudTheme: 'phosphor_green',
        equippedCamo: 'savanna_tan',
        unlockedTools: ['standard_wrench'],
        unlockedThemes: ['phosphor_green'],
        unlockedCamos: ['savanna_tan'],
        sandboxUnlocked: false,
      },
      resources: {
        scrapParts: 160,
        maxScrapParts: 200,
        credits: 450,
        kills: 0,
        repairsDone: 0,
        breachesDone: 0,
        droneActiveTimer: 0,
        decoyActiveTimer: 0,
        decoyCooldown: 0,
      },
      lastAckSeq: 0,
      lastClientAckTick: this.serverTick,
      lastSentSnapshotTick: this.serverTick,
      inputBudgetSec: 0.1,
      droneWeldCooldown: 0,
      gateWarnCooldown: 0,
      pendingEvents: [],
      connected: true,
      disconnectedAtMs: null,
      isBackpressured: params.isBackpressured ?? null,
      send: params.send,
    };

    this.sessions.set(playerId, session);
    this.sessionsByToken.set(sessionToken, session);
    this.claimUnitForSession(session, params.role);

    if (params.deploy) {
      this.started = true;
      const enemyName = team === 'blue' ? 'Red' : 'Blue';
      this.enqueueComms(
        session,
        'OVERWATCH-HQ',
        'radar',
        `Authoritative Room ${this.roomId} (${this.mode.toUpperCase()}): Blind ${enemyName} Radars, breach Border Gates, destroy HQ!`,
        'radio',
        0,
      );
    }

    return { session, resumed: false };
  }

  deploySession(playerId: string, role: RoleType): PlayerSession | null {
    const session = this.sessions.get(playerId);
    if (!session) return null;
    this.lastActivityMs = Date.now();

    if (this.ended) {
      session.role = role;
      session.deployed = true;
      this.resetWorld(this.mode);
    } else {
      if (session.role !== role || !this.getUnitById(session.unitId)) {
        this.switchSessionRole(playerId, role);
      } else {
        // Fresh spawn at tactical deployment start
        const unit = this.getUnitById(session.unitId);
        if (unit) {
          const fresh = this.createUnit(session.team, role, session, unit.spawnSlot);
          fresh.id = unit.id;
          Object.assign(unit, fresh);
        }
      }
      session.deployed = true;
      if (!this.started) {
        this.started = true;
      }
    }

    const enemyName = session.team === 'blue' ? 'Red' : 'Blue';
    this.enqueueComms(
      session,
      'OVERWATCH-HQ',
      'radar',
      `Deployed as ${this.describeRole(session.role)} (${this.mode.toUpperCase()}) — Blind ${enemyName} Radars & breach Gates!`,
      'radio',
      0,
    );
    return session;
  }

  disconnectPlayer(playerId: string, immediateRemove = false, nowMs = Date.now()): void {
    const session = this.sessions.get(playerId);
    if (!session) return;
    session.connected = false;
    session.send = null;
    session.disconnectedAtMs = nowMs;

    if (immediateRemove) {
      this.releaseSessionCompletely(session);
    }
  }

  private releaseSessionCompletely(session: PlayerSession): void {
    const unit = this.getUnitById(session.unitId);
    if (unit && unit.ownerPlayerId === session.playerId) {
      unit.ownerPlayerId = null;
      const prefix = unit.team === 'blue' ? 'BLUE' : 'RED';
      unit.callsign = `${prefix}-${unit.role.toUpperCase()}-${String(unit.spawnSlot + 1).padStart(2, '0')}`;
    }
    this.sessions.delete(session.playerId);
    this.sessionsByToken.delete(session.sessionToken);
  }

  private claimUnitForSession(session: PlayerSession, desiredRole: RoleType): UnitEntity {
    session.role = desiredRole;
    // Prefer an unclaimed AI slot matching the desired role on the player's team
    let candidate =
      this.units.find(
        (u) => u.team === session.team && !u.ownerPlayerId && u.role === desiredRole,
      ) ??
      this.units.find((u) => u.team === session.team && !u.ownerPlayerId);

    const slot = desiredRole === 'radar' ? 0 : candidate?.spawnSlot ?? 1;
    const spawned = this.createUnit(session.team, desiredRole, session, slot);

    if (candidate) {
      spawned.id = candidate.id;
      Object.assign(candidate, spawned);
      session.unitId = candidate.id;
      return candidate;
    }

    this.units.push(spawned);
    session.unitId = spawned.id;
    return spawned;
  }

  switchSessionRole(playerId: string, newRole: RoleType): UnitEntity | null {
    const session = this.sessions.get(playerId);
    if (!session) return null;
    const oldRole = session.role;
    if (oldRole === newRole && this.getUnitById(session.unitId)) {
      return this.getUnitById(session.unitId);
    }

    const currentUnit = this.getUnitById(session.unitId);
    const aiTargetRoleUnit = this.units.find(
      (u) => u.team === session.team && !u.ownerPlayerId && u.role === newRole,
    );

    session.role = newRole;

    if (currentUnit && aiTargetRoleUnit) {
      // Swap roles between current unit and AI backfill slot so team role composition stays balanced
      const oldSlot = currentUnit.spawnSlot;
      const newSlot = newRole === 'radar' ? 0 : aiTargetRoleUnit.spawnSlot;

      const aiReplacement = this.createUnit(session.team, oldRole, null, oldSlot, oldSlot + 1);
      aiReplacement.id = aiTargetRoleUnit.id;
      Object.assign(aiTargetRoleUnit, aiReplacement);

      const humanSpawn = this.createUnit(session.team, newRole, session, newSlot);
      humanSpawn.id = currentUnit.id;
      Object.assign(currentUnit, humanSpawn);
    } else if (currentUnit) {
      const humanSpawn = this.createUnit(
        session.team,
        newRole,
        session,
        newRole === 'radar' ? 0 : currentUnit.spawnSlot,
      );
      humanSpawn.id = currentUnit.id;
      Object.assign(currentUnit, humanSpawn);
    } else {
      this.claimUnitForSession(session, newRole);
    }

    this.enqueueComms(
      session,
      'COMMAND',
      'radar',
      `Redeployed as ${this.describeRole(newRole)}.`,
      'alert',
      0,
    );

    return this.getUnitById(session.unitId);
  }

  private describeRole(role: RoleType): string {
    switch (role) {
      case 'ground':
        return 'Ground Combat Engineer';
      case 'tank':
        return 'Main Battle Tank';
      case 'mlrs':
        return 'MLRS Rocket Artillery';
      case 'jet':
        return 'Strike Fighter Jet';
      case 'radar':
        return 'Radar & SAM Commander';
    }
  }

  getSession(playerId: string): PlayerSession | null {
    return this.sessions.get(playerId) ?? null;
  }

  getUnitById(unitId: string): UnitEntity | null {
    return this.units.find((u) => u.id === unitId) ?? null;
  }

  getTelemetry(replicatedUnits = 0, totalUnits = 0, cullingActive = false): RoomTelemetrySnapshot {
    let blueHumans = 0;
    let redHumans = 0;
    for (const s of this.sessions.values()) {
      if (!s.connected) continue;
      if (s.team === 'blue') blueHumans += 1;
      else redHumans += 1;
    }
    const humanPlayers = blueHumans + redHumans;
    const aiUnits = this.units.filter((u) => !u.ownerPlayerId).length;
    return {
      roomId: this.roomId,
      roomCode: this.roomCode,
      mode: this.mode,
      tickRateHz: SERVER_TICK_HZ,
      humanPlayers,
      blueHumans,
      redHumans,
      aiUnits,
      maxPlayers: MODE_MAX_PLAYERS[this.mode],
      cullingActive,
      replicatedUnits,
      totalUnits,
    };
  }

  // --- AUTHORITATIVE INTENT HANDLERS ---

  recordClientAckTick(playerId: string, ackTick?: number): void {
    if (ackTick === undefined) return;
    const session = this.sessions.get(playerId);
    if (!session) return;
    if (ackTick > session.lastClientAckTick && ackTick <= this.serverTick) {
      session.lastClientAckTick = ackTick;
    }
  }

  handleInputCommand(playerId: string, cmd: ClientInputCommandMessage): void {
    const session = this.sessions.get(playerId);
    if (!session || !session.connected) return;

    session.lastAckSeq = Math.max(session.lastAckSeq, cmd.seq);
    this.recordClientAckTick(playerId, cmd.ackTick);
    session.groundWeapon = cmd.groundWeapon;

    if (!this.started || this.ended || !session.deployed) return;
    const unit = this.getUnitById(session.unitId);
    if (!unit || !unit.alive || unit.role === 'radar') return;

    // Anti-speed-hack movement budget check
    const allowedDt = Math.min(cmd.dt, session.inputBudgetSec);
    if (allowedDt > 0.0005) {
      session.inputBudgetSec = Math.max(0, session.inputBudgetSec - allowedDt);
      stepUnitKinematics(unit, allowedDt, cmd, this.gates);
    } else {
      // Still allow small aim updates without extra spatial translation
      unit.yaw += clamp(cmd.aimDeltaYaw, -0.15, 0.15);
      unit.pitch = clamp(unit.pitch + clamp(cmd.aimDeltaPitch, -0.15, 0.15), -0.58, 0.62);
      if (unit.role === 'ground') unit.turretYaw = unit.yaw;
      if (unit.role === 'tank' || unit.role === 'mlrs') {
        unit.turretYaw += clamp(cmd.aimDeltaYaw, -0.15, 0.15);
      }
    }

    // Combat & engineering actions validated against server-side cooldowns
    if (unit.role === 'ground') {
      if (cmd.firingPrimary && unit.fireCooldown <= 0) {
        if (session.groundWeapon === 'rifle') {
          this.fireBullet(unit, session);
        } else if (session.groundWeapon === 'stinger') {
          this.fireGroundStinger(unit, session);
        } else if (session.groundWeapon === 'repair') {
          this.handlePlayerRepairAction(session, unit, Math.max(0.016, allowedDt));
        }
      }
      if (cmd.firingSecondary && unit.secondaryCooldown <= 0) {
        this.fireGroundStinger(unit, session);
      }
      if (cmd.repairPressed) {
        this.handlePlayerRepairAction(session, unit, Math.max(0.016, allowedDt));
      }
      if (cmd.breachPressed) {
        this.tryPlantBreachCharge(session, unit);
      }
      if (cmd.flarePressed && session.armory.equippedTool === 'decoy_jammer') {
        this.triggerDecoyJammer(session, unit);
      }
      return;
    }

    if (unit.role === 'tank' || unit.role === 'mlrs') {
      if (unit.disabledTimer > 0) return;
      if (cmd.firingPrimary && unit.fireCooldown <= 0) {
        if (unit.role === 'tank') {
          this.fireTankShell(unit, session);
        } else {
          this.fireMlrsSalvo(unit, session);
        }
      }
      if (cmd.firingSecondary && unit.secondaryCooldown <= 0) {
        this.fireBullet(unit, session);
      }
      return;
    }

    if (unit.role === 'jet') {
      if (cmd.firingPrimary && unit.fireCooldown <= 0) {
        this.fireJetMissile(unit, session);
      }
      if ((cmd.firingSecondary || cmd.repairPressed) && unit.secondaryCooldown <= 0) {
        this.dropBunkerBomb(unit, session);
      }
      if (cmd.flarePressed && unit.flareCooldown <= 0) {
        this.deployJetFlares(unit, session);
      }
    }
  }

  handleQuickAction(playerId: string, msg: ClientQuickActionMessage): void {
    const session = this.sessions.get(playerId);
    if (!session || !this.started || this.ended) return;
    const unit = this.getUnitById(session.unitId);
    if (!unit || !unit.alive || unit.role !== 'ground') return;

    if (msg.action === 'deploy_drone') {
      if (
        session.armory.equippedTool === 'repair_drone' &&
        session.resources.droneActiveTimer <= 0
      ) {
        session.resources.droneActiveTimer = 25;
        this.enqueueSfx(session, 'radar_ping');
        this.enqueueComms(
          session,
          session.callsign,
          'ground',
          'Autonomous Repair Drone deployed — auto-welding within 24m!',
          'alert',
          0,
        );
      }
    } else if (msg.action === 'plant_breach') {
      this.tryPlantBreachCharge(session, unit);
    } else if (msg.action === 'trigger_decoy') {
      if (session.armory.equippedTool === 'decoy_jammer') {
        this.triggerDecoyJammer(session, unit);
      }
    }
  }

  handleRadarAction(
    playerId: string,
    msg: ClientRadarActionMessage,
  ): { ok: boolean; reason: string } {
    const session = this.sessions.get(playerId);
    if (!session || !this.started || this.ended) {
      return { ok: false, reason: 'Match not active' };
    }
    if (session.role !== 'radar') {
      return { ok: false, reason: 'Radar Console requires Radar & SAM Commander role' };
    }

    const team = session.team;
    const tac = this.teamTactical[team];
    const enemyTeam: Team = team === 'blue' ? 'red' : 'blue';

    if (msg.action === 'fire_sam') {
      if (tac.samCooldown > 0) {
        return { ok: false, reason: 'SAM battery reloading...' };
      }
      let target: UnitEntity | null = null;
      if (msg.targetId) {
        target =
          this.units.find(
            (u) => u.id === msg.targetId && u.alive && u.team === enemyTeam && u.role !== 'radar',
          ) ?? null;
      }
      if (!target) {
        target =
          this.units.find((u) => u.alive && u.team === enemyTeam && u.role === 'jet') ?? null;
      }
      if (!target) {
        return { ok: false, reason: 'No hostile aircraft currently in airspace.' };
      }

      const sector = sectorFromX(target.x);
      const launcher =
        this.radars.find((r) => r.team === team && r.sector === sector && r.online) ??
        this.radars.find((r) => r.team === team && r.online);
      if (!launcher) {
        this.enqueueSfx(session, 'static');
        return {
          ok: false,
          reason: 'ALL Forward Radar Stations OFFLINE! Ground Engineers must repair a tower!',
        };
      }

      tac.samCooldown = 3.0;
      this.launchSamProjectile(team, launcher, target, session.unitId || session.playerId);
      this.broadcastTeamComms(
        team,
        session.callsign,
        'radar',
        `SAM Fox-2 away from Sector ${launcher.sector.toUpperCase()} tracking ${target.callsign}!`,
      );
      return { ok: true, reason: `SAM launched from ${launcher.sector.toUpperCase()}` };
    }

    if (msg.action === 'ping') {
      this.pings.push({
        id: `ping-${this.idCounter++}`,
        team,
        x: round2(msg.x),
        z: round2(msg.z),
        label: msg.label,
        ttl: 12,
      });
      this.enqueueSfx(session, 'radar_ping');
      this.broadcastTeamComms(team, session.callsign, 'radar', `Tactical Ping marked: ${msg.label}`);
      return { ok: true, reason: `Ping marked: ${msg.label}` };
    }

    if (msg.action === 'recon_drone') {
      tac.reconSector = msg.sector;
      tac.reconDroneTimer = 15;
      this.enqueueSfx(session, 'radar_ping');
      this.broadcastTeamComms(
        team,
        session.callsign,
        'radar',
        `High-Altitude Recon Drone sweeping Sector ${msg.sector.toUpperCase()} for 15s!`,
      );
      return { ok: true, reason: `Recon sweeping ${msg.sector.toUpperCase()}` };
    }

    // cruise_strike
    if (tac.cruiseCooldown > 0) {
      return { ok: false, reason: 'Cruise missile battery recharging...' };
    }
    tac.cruiseCooldown = 14;
    const startX = 0;
    const startY = 38;
    const startZ = team === 'blue' ? BLUE_HQ_Z : RED_HQ_Z;
    const dx = msg.x - startX;
    const dy = 2 - startY;
    const dz = msg.z - startZ;
    const d = Math.max(1, Math.hypot(dx, dy, dz));
    const speed = 92;

    this.projectiles.push({
      id: `p-${this.idCounter++}`,
      kind: 'cruise',
      team,
      ownerId: session.unitId || session.playerId,
      x: startX,
      y: startY,
      z: startZ,
      vx: (dx / d) * speed,
      vy: (dy / d) * speed,
      vz: (dz / d) * speed,
      gravity: 0,
      targetId: null,
      ttl: 5.5,
      damage: 420,
      splashRadius: 22,
    });
    this.enqueueSfx(session, 'sam');
    this.broadcastTeamComms(
      team,
      session.callsign,
      'radar',
      `Precision Cruise Strike launched toward (${Math.round(msg.x)}, ${Math.round(msg.z)})!`,
    );
    return { ok: true, reason: 'Cruise Strike Away' };
  }

  handleArmoryAction(
    playerId: string,
    msg: ClientArmoryActionMessage,
  ): { ok: boolean; reason: string } {
    const session = this.sessions.get(playerId);
    if (!session) return { ok: false, reason: 'Session not found' };

    if (msg.action === 'toggle_sandbox') {
      session.armory.sandboxUnlocked = msg.enabled;
      return {
        ok: true,
        reason: msg.enabled ? 'Sandbox mode enabled' : 'Sandbox mode disabled',
      };
    }

    const cost = ARMORY_ITEM_COSTS[msg.itemId] ?? 0;
    const alreadyUnlocked =
      session.armory.sandboxUnlocked ||
      cost === 0 ||
      (msg.kind === 'tool' && session.armory.unlockedTools.includes(msg.itemId as ToolId)) ||
      (msg.kind === 'theme' && session.armory.unlockedThemes.includes(msg.itemId as HudThemeId)) ||
      (msg.kind === 'camo' && session.armory.unlockedCamos.includes(msg.itemId as CamoId));

    if (!alreadyUnlocked) {
      if (session.resources.credits < cost) {
        return { ok: false, reason: `Insufficient Supply Credits (need ${cost} CR)` };
      }
      session.resources.credits -= cost;
      if (msg.kind === 'tool') session.armory.unlockedTools.push(msg.itemId as ToolId);
      if (msg.kind === 'theme') session.armory.unlockedThemes.push(msg.itemId as HudThemeId);
      if (msg.kind === 'camo') session.armory.unlockedCamos.push(msg.itemId as CamoId);
    }

    if (msg.kind === 'tool') session.armory.equippedTool = msg.itemId as ToolId;
    if (msg.kind === 'theme') session.armory.equippedHudTheme = msg.itemId as HudThemeId;
    if (msg.kind === 'camo') session.armory.equippedCamo = msg.itemId as CamoId;

    return { ok: true, reason: `Equipped ${msg.itemId}` };
  }

  handleVoiceCallout(playerId: string, text: string): void {
    const sender = this.sessions.get(playerId);
    if (!sender) return;
    const senderUnit = this.getUnitById(sender.unitId);
    const sx = senderUnit?.x ?? 0;
    const sz = senderUnit?.z ?? (sender.team === 'blue' ? -100 : 100);

    for (const recipient of this.sessions.values()) {
      if (!recipient.connected || recipient.team !== sender.team) continue;
      this.deliverCommsRespectingRadar(
        recipient,
        sender.callsign,
        sender.role,
        text,
        sx,
        sz,
      );
    }
  }

  // --- 20HZ AUTHORITATIVE SIMULATION STEP ---

  step(dt = 1 / SERVER_TICK_HZ, nowMs = Date.now()): void {
    const clampedDt = clamp(dt, 0.005, 0.1);
    this.serverTick += 1;
    this.timeNow += clampedDt;

    // Expire disconnected sessions beyond 90-second mobile reconnect window
    for (const session of Array.from(this.sessions.values())) {
      if (
        !session.connected &&
        session.disconnectedAtMs !== null &&
        nowMs - session.disconnectedAtMs >= RECONNECT_GRACE_MS
      ) {
        this.releaseSessionCompletely(session);
        continue;
      }
      // Refill anti-speed-hack movement time budget (1.12x tolerance for jitter, capped at 0.12s)
      session.inputBudgetSec = Math.min(0.12, session.inputBudgetSec + clampedDt * 1.12);
      session.droneWeldCooldown = Math.max(0, session.droneWeldCooldown - clampedDt);
      session.gateWarnCooldown = Math.max(0, session.gateWarnCooldown - clampedDt);
      session.resources.droneActiveTimer = Math.max(0, session.resources.droneActiveTimer - clampedDt);
      session.resources.decoyActiveTimer = Math.max(0, session.resources.decoyActiveTimer - clampedDt);
      session.resources.decoyCooldown = Math.max(0, session.resources.decoyCooldown - clampedDt);
    }

    if (this.activeRepairBeam) {
      this.activeRepairBeam.ttl -= clampedDt;
      if (this.activeRepairBeam.ttl <= 0) {
        this.activeRepairBeam = null;
      }
    }

    if (this.started && !this.ended) {
      this.timeRemaining = Math.max(0, this.timeRemaining - clampedDt);

      for (const team of ['blue', 'red'] as const) {
        const tac = this.teamTactical[team];
        tac.samCooldown = Math.max(0, tac.samCooldown - clampedDt);
        tac.cruiseCooldown = Math.max(0, tac.cruiseCooldown - clampedDt);
        tac.reconDroneTimer = Math.max(0, tac.reconDroneTimer - clampedDt);
        tac.radarAlertCooldown = Math.max(0, tac.radarAlertCooldown - clampedDt);
      }

      this.updateCrates(clampedDt);
      this.updateUnits(clampedDt);
      this.updateAutonomousRepairDrones();
      this.updateProjectiles(clampedDt);
      this.updatePingsAndDecoys(clampedDt);
      this.updateAmbientComms(clampedDt);
      this.evaluateMatchPhaseAndWin(nowMs);
    }

    this.broadcastSnapshots();
  }

  private updateCrates(dt: number): void {
    for (const crate of this.crates) {
      if (!crate.active) {
        crate.respawnTimer -= dt;
        if (crate.respawnTimer <= 0) crate.active = true;
        continue;
      }

      for (const session of this.sessions.values()) {
        if (!session.deployed) continue;
        const unit = this.getUnitById(session.unitId);
        if (!unit || !unit.alive || unit.role === 'radar') continue;
        if (dist2D(unit.x, unit.z, crate.x, crate.z) < 7.5) {
          crate.active = false;
          crate.respawnTimer = 24;
          session.resources.scrapParts = Math.min(
            session.resources.maxScrapParts,
            session.resources.scrapParts + 65,
          );
          unit.hp = Math.min(unit.maxHp, unit.hp + 35);
          this.enqueueSfx(session, 'radar_ping');
          this.enqueueComms(
            session,
            'SUPPLY',
            'ground',
            'Resupplied +65 Scrap Parts & Field Medkit!',
            'alert',
            0,
          );
          break;
        }
      }
    }
  }

  private updateUnits(dt: number): void {
    for (const unit of this.units) {
      unit.fireCooldown = Math.max(0, unit.fireCooldown - dt);
      unit.secondaryCooldown = Math.max(0, unit.secondaryCooldown - dt);
      unit.flareCooldown = Math.max(0, unit.flareCooldown - dt);
      unit.lockedBySam = Math.max(0, unit.lockedBySam - dt);

      const ownerSession = unit.ownerPlayerId
        ? (this.sessions.get(unit.ownerPlayerId) ?? null)
        : null;
      const activelyHumanControlled =
        ownerSession !== null && ownerSession.connected && ownerSession.deployed;

      if (!unit.alive) {
        unit.respawnTimer -= dt;
        if (unit.respawnTimer <= 0) {
          const fresh = this.createUnit(
            unit.team,
            unit.role,
            ownerSession,
            unit.spawnSlot,
          );
          fresh.id = unit.id;
          fresh.callsign = unit.callsign;
          Object.assign(unit, fresh);
        }
        continue;
      }

      if (unit.disabledTimer > 0) {
        unit.disabledTimer = Math.max(0, unit.disabledTimer - dt);
      }

      if (!activelyHumanControlled) {
        this.updateAIUnit(unit, dt);
      }
    }
  }

  private updateAutonomousRepairDrones(): void {
    for (const session of this.sessions.values()) {
      if (session.resources.droneActiveTimer <= 0 || session.droneWeldCooldown > 0) continue;
      const unit = this.getUnitById(session.unitId);
      if (unit && unit.alive && unit.role === 'ground') {
        const repaired = this.tryRepairNearestFriendly(session, unit, 24, 24, true);
        if (repaired) {
          session.droneWeldCooldown = 0.25;
        }
      }
    }
  }

  private updateAIUnit(unit: UnitEntity, dt: number): void {
    if (unit.role === 'radar') {
      this.updateAIRadarCommander(unit);
      return;
    }

    const enemyTeam: Team = unit.team === 'blue' ? 'red' : 'blue';
    const dir = unit.team === 'blue' ? 1 : -1;

    if (unit.role === 'jet') {
      const enemyJet = this.findNearestUnit(unit.x, unit.z, enemyTeam, 240, 'jet');
      const enemyRadar = this.radars.find((r) => r.team === enemyTeam && r.online);
      const targetX = enemyJet
        ? enemyJet.x
        : enemyRadar
          ? enemyRadar.x
          : Math.sin(this.timeNow * 0.4 + unit.x * 0.01) * 140;
      const targetZ = enemyJet
        ? enemyJet.z
        : enemyRadar
          ? enemyRadar.z
          : Math.cos(this.timeNow * 0.35) * 120;

      const desiredYaw = Math.atan2(targetX - unit.x, targetZ - unit.z);
      let yawDiff = desiredYaw - unit.yaw;
      while (yawDiff > Math.PI) yawDiff -= Math.PI * 2;
      while (yawDiff < -Math.PI) yawDiff += Math.PI * 2;
      unit.yaw += clamp(yawDiff, -1.2 * dt, 1.2 * dt);
      unit.roll = clamp(-yawDiff * 0.6, -0.6, 0.6);

      const speed = 38;
      unit.x = clamp(
        unit.x + Math.sin(unit.yaw) * speed * dt,
        -ARENA_HALF_W + 15,
        ARENA_HALF_W - 15,
      );
      unit.z = clamp(
        unit.z + Math.cos(unit.yaw) * speed * dt,
        -ARENA_HALF_D + 15,
        ARENA_HALF_D - 15,
      );
      unit.y = 44 + Math.sin(this.timeNow + unit.x * 0.02) * 5;
      unit.sector = sectorFromX(unit.x);

      if (unit.lockedBySam > 0.3 && unit.flareCooldown <= 0 && Math.random() < 0.45) {
        this.deployJetFlares(unit, null);
      }

      if (unit.fireCooldown <= 0) {
        if (enemyJet && dist2D(unit.x, unit.z, enemyJet.x, enemyJet.z) < 135) {
          this.fireJetMissile(unit, null, enemyJet.id);
          unit.fireCooldown = 3.2;
        } else if (enemyRadar && dist2D(unit.x, unit.z, enemyRadar.x, enemyRadar.z) < 55) {
          this.dropBunkerBomb(unit, null);
          unit.fireCooldown = 4.2;
        }
      }
      return;
    }

    if (unit.role === 'ground') {
      const damagedRadar = this.radars.find(
        (r) =>
          r.team === unit.team &&
          r.hp < r.maxHp * 0.65 &&
          dist2D(unit.x, unit.z, r.x, r.z) < 75,
      );
      if (damagedRadar) {
        const d = dist2D(unit.x, unit.z, damagedRadar.x, damagedRadar.z);
        if (d > 10) {
          const ay = Math.atan2(damagedRadar.x - unit.x, damagedRadar.z - unit.z);
          unit.yaw = ay;
          applyBorderAndBounds(
            unit,
            unit.x + Math.sin(ay) * 11 * dt,
            unit.z + Math.cos(ay) * 11 * dt,
            this.gates,
          );
          unit.sector = sectorFromX(unit.x);
        } else {
          damagedRadar.hp = Math.min(damagedRadar.maxHp, damagedRadar.hp + 26 * dt);
          if (damagedRadar.hp >= 350) damagedRadar.online = true;
        }
        return;
      }
    }

    const sectorGate = this.gates.find((g) => g.sector === unit.sector) ?? this.gates[1];
    const breachedGate = this.gates.find((g) => g.breached);
    const enemyHQ = this.hqs[enemyTeam];

    let goalX = sectorGate.x;
    let goalZ =
      sectorGate.z - dir * (unit.role === 'mlrs' ? 88 : unit.role === 'tank' ? 22 : 14);

    if (breachedGate) {
      const pastBorder = unit.team === 'blue' ? unit.z > 4 : unit.z < -4;
      if (!pastBorder) {
        goalX = breachedGate.x;
        goalZ = breachedGate.z + dir * 12;
      } else {
        goalX = enemyHQ.x;
        goalZ = enemyHQ.z - dir * (unit.role === 'mlrs' ? 85 : 28);
      }
    }

    const nearestEnemy = this.findNearestUnit(
      unit.x,
      unit.z,
      enemyTeam,
      unit.role === 'mlrs' ? 145 : 75,
    );
    const distGoal = dist2D(unit.x, unit.z, goalX, goalZ);
    const moveSpeed =
      unit.disabledTimer > 0 || unit.hp <= unit.maxHp * 0.25
        ? 3
        : unit.role === 'ground'
          ? 9.5
          : unit.role === 'tank'
            ? 10.5
            : 11.5;

    if (distGoal > 6 && (!nearestEnemy || unit.role === 'ground')) {
      const desiredYaw = Math.atan2(goalX - unit.x, goalZ - unit.z);
      unit.yaw = desiredYaw;
      applyBorderAndBounds(
        unit,
        unit.x + Math.sin(desiredYaw) * moveSpeed * dt,
        unit.z + Math.cos(desiredYaw) * moveSpeed * dt,
        this.gates,
      );
      unit.sector = sectorFromX(unit.x);
    }

    if (unit.disabledTimer > 0) return;

    if (nearestEnemy && unit.fireCooldown <= 0) {
      const aimYaw = Math.atan2(nearestEnemy.x - unit.x, nearestEnemy.z - unit.z);
      unit.turretYaw = aimYaw;
      if (unit.role === 'ground') {
        unit.yaw = aimYaw;
        this.fireBullet(unit, null, nearestEnemy);
        unit.fireCooldown = 0.42;
      } else if (unit.role === 'tank') {
        this.fireTankShell(unit, null, nearestEnemy);
        unit.fireCooldown = 2.6;
      } else if (unit.role === 'mlrs') {
        this.fireMlrsSalvo(unit, null, nearestEnemy.x, nearestEnemy.z);
        unit.fireCooldown = 5.4;
      }
      return;
    }

    if (unit.fireCooldown <= 0) {
      if (!sectorGate.breached && dist2D(unit.x, unit.z, sectorGate.x, sectorGate.z) < 95) {
        const aimYaw = Math.atan2(sectorGate.x - unit.x, sectorGate.z - unit.z);
        unit.turretYaw = aimYaw;
        if (unit.role === 'ground') {
          unit.yaw = aimYaw;
          this.fireBullet(unit, null);
          unit.fireCooldown = 0.45;
        } else if (unit.role === 'tank') {
          this.fireTankShell(unit, null);
          unit.fireCooldown = 2.8;
        } else {
          this.fireMlrsSalvo(unit, null, sectorGate.x, sectorGate.z);
          unit.fireCooldown = 5.5;
        }
      } else if (breachedGate && dist2D(unit.x, unit.z, enemyHQ.x, enemyHQ.z) < 120) {
        const aimYaw = Math.atan2(enemyHQ.x - unit.x, enemyHQ.z - unit.z);
        unit.turretYaw = aimYaw;
        if (unit.role === 'ground') {
          this.fireBullet(unit, null);
          unit.fireCooldown = 0.45;
        } else if (unit.role === 'tank') {
          this.fireTankShell(unit, null);
          unit.fireCooldown = 2.6;
        } else {
          this.fireMlrsSalvo(unit, null, enemyHQ.x, enemyHQ.z);
          unit.fireCooldown = 5.5;
        }
      }
    }
  }

  private updateAIRadarCommander(unit: UnitEntity): void {
    if (unit.fireCooldown > 0) return;
    const enemyTeam: Team = unit.team === 'blue' ? 'red' : 'blue';
    const hostileAir = this.units.find(
      (u) => u.alive && u.team === enemyTeam && u.role === 'jet',
    );
    if (!hostileAir) return;

    const sector = sectorFromX(hostileAir.x);
    const station = this.radars.find(
      (r) => r.team === unit.team && r.sector === sector && r.online,
    );
    if (!station) return;

    this.launchSamProjectile(unit.team, station, hostileAir, unit.id);
    unit.fireCooldown = this.mode === '5v5' ? 6.5 : this.mode === '20v20' ? 5.5 : 4.5;
  }

  private findNearestUnit(
    x: number,
    z: number,
    team: Team,
    maxDist: number,
    onlyRole?: RoleType,
  ): UnitEntity | null {
    let best: UnitEntity | null = null;
    let bestD = maxDist;
    for (const u of this.units) {
      if (!u.alive || u.team !== team || u.role === 'radar') continue;
      if (onlyRole && u.role !== onlyRole) continue;
      if (!onlyRole && u.role === 'jet') continue;
      const d = dist2D(x, z, u.x, u.z);
      if (d < bestD) {
        bestD = d;
        best = u;
      }
    }
    return best;
  }

  // --- WEAPONS & PROJECTILE BALLISTICS ---

  private fireBullet(
    unit: UnitEntity,
    ownerSession: PlayerSession | null,
    target?: UnitEntity,
  ): void {
    unit.fireCooldown = ownerSession ? 0.13 : 0.42;
    const yaw = unit.role === 'ground' ? unit.yaw : unit.turretYaw;
    let pitch = ownerSession ? unit.pitch : 0;
    if (target) {
      const d = Math.max(1, dist2D(unit.x, unit.z, target.x, target.z));
      pitch = Math.atan2(target.y + 1.2 - (unit.y + 1.6), d);
    }
    const speed = 135;
    this.projectiles.push({
      id: `p-${this.idCounter++}`,
      kind: 'bullet',
      team: unit.team,
      ownerId: unit.id,
      x: unit.x + Math.sin(yaw) * 1.4,
      y: unit.y + 1.7,
      z: unit.z + Math.cos(yaw) * 1.4,
      vx: Math.sin(yaw) * Math.cos(pitch) * speed,
      vy: Math.sin(pitch) * speed,
      vz: Math.cos(yaw) * Math.cos(pitch) * speed,
      gravity: 0,
      targetId: null,
      ttl: 1.15,
      damage: ownerSession ? 24 : 11,
      splashRadius: 0,
    });
    if (ownerSession) this.enqueueSfx(ownerSession, 'rifle');
  }

  private fireGroundStinger(unit: UnitEntity, ownerSession: PlayerSession | null): void {
    unit.secondaryCooldown = 2.4;
    if (ownerSession?.groundWeapon === 'stinger') unit.fireCooldown = 1.6;
    const enemyTeam: Team = unit.team === 'blue' ? 'red' : 'blue';
    let bestTarget: UnitEntity | null = null;
    let bestScore = 9999;
    const fx = Math.sin(unit.yaw);
    const fz = Math.cos(unit.yaw);
    for (const u of this.units) {
      if (!u.alive || u.team !== enemyTeam || u.role === 'radar') continue;
      const dx = u.x - unit.x;
      const dz = u.z - unit.z;
      const d = Math.hypot(dx, dz);
      if (d > 195 || d < 4) continue;
      const dot = (dx * fx + dz * fz) / d;
      if (dot < 0.45) continue;
      const score = d - (u.role === 'jet' ? 30 : 0);
      if (score < bestScore) {
        bestScore = score;
        bestTarget = u;
      }
    }

    const yaw = unit.yaw;
    const pitch = bestTarget ? 0.28 : clamp(unit.pitch + 0.1, -0.2, 0.5);
    const speed = 78;
    this.projectiles.push({
      id: `p-${this.idCounter++}`,
      kind: 'rocket',
      team: unit.team,
      ownerId: unit.id,
      x: unit.x + Math.sin(yaw) * 1.6,
      y: unit.y + 2.0,
      z: unit.z + Math.cos(yaw) * 1.6,
      vx: Math.sin(yaw) * speed,
      vy: Math.sin(pitch) * speed,
      vz: Math.cos(yaw) * speed,
      gravity: 0,
      targetId: bestTarget?.id ?? null,
      ttl: 3.4,
      damage: 145,
      splashRadius: 8,
    });
    if (ownerSession) this.enqueueSfx(ownerSession, 'rocket');
  }

  private fireTankShell(
    unit: UnitEntity,
    ownerSession: PlayerSession | null,
    target?: UnitEntity,
  ): void {
    unit.fireCooldown = ownerSession ? 1.25 : 2.6;
    const yaw = unit.turretYaw;
    let pitch = ownerSession ? clamp(unit.pitch, -0.15, 0.35) : 0.04;
    if (target) {
      const d = Math.max(1, dist2D(unit.x, unit.z, target.x, target.z));
      pitch = Math.atan2(target.y + 1.0 - 2.3, d);
    }
    const speed = 110;
    this.projectiles.push({
      id: `p-${this.idCounter++}`,
      kind: 'shell',
      team: unit.team,
      ownerId: unit.id,
      x: unit.x + Math.sin(yaw) * 4.5,
      y: 2.5,
      z: unit.z + Math.cos(yaw) * 4.5,
      vx: Math.sin(yaw) * speed,
      vy: Math.sin(pitch) * speed,
      vz: Math.cos(yaw) * speed,
      gravity: 9.5,
      targetId: null,
      ttl: 2.2,
      damage: 175,
      splashRadius: 9.5,
    });
    if (ownerSession) this.enqueueSfx(ownerSession, 'cannon');
  }

  private fireMlrsSalvo(
    unit: UnitEntity,
    ownerSession: PlayerSession | null,
    targetX?: number,
    targetZ?: number,
  ): void {
    unit.fireCooldown = ownerSession ? 3.8 : 5.4;
    const yaw = unit.turretYaw;
    const range =
      targetX !== undefined && targetZ !== undefined
        ? clamp(dist2D(unit.x, unit.z, targetX, targetZ), 24, 235)
        : clamp(105 + unit.pitch * 155, 28, 235);
    const mlrsGravity = 28;
    const deltaY = 0.4 - 3.4;

    for (let i = 0; i < 4; i++) {
      const spreadYaw = yaw + (i - 1.5) * 0.045;
      const horizSpeed = 62 + i * 1.6;
      const flightTime = range / horizSpeed;
      const vy = (deltaY + 0.5 * mlrsGravity * flightTime * flightTime) / flightTime;
      this.projectiles.push({
        id: `p-${this.idCounter++}`,
        kind: 'rocket',
        team: unit.team,
        ownerId: unit.id,
        x: unit.x + Math.sin(spreadYaw) * 2.5,
        y: 3.4,
        z: unit.z + Math.cos(spreadYaw) * 2.5,
        vx: Math.sin(spreadYaw) * horizSpeed,
        vy,
        vz: Math.cos(spreadYaw) * horizSpeed,
        gravity: mlrsGravity,
        targetId: null,
        ttl: Math.max(4.5, flightTime + 1.2),
        damage: 115,
        splashRadius: 11,
      });
    }
    if (ownerSession) this.enqueueSfx(ownerSession, 'rocket');
  }

  private fireJetMissile(
    unit: UnitEntity,
    ownerSession: PlayerSession | null,
    explicitTargetId?: string,
  ): void {
    unit.fireCooldown = ownerSession ? 1.35 : 3.2;
    const enemyTeam: Team = unit.team === 'blue' ? 'red' : 'blue';
    let targetId: string | null = explicitTargetId ?? null;
    if (!targetId) {
      const enemyJet = this.findNearestUnit(unit.x, unit.z, enemyTeam, 185, 'jet');
      const enemyTank = this.findNearestUnit(unit.x, unit.z, enemyTeam, 160, 'tank');
      targetId = enemyJet?.id ?? enemyTank?.id ?? null;
    }

    const speed = 96;
    this.projectiles.push({
      id: `p-${this.idCounter++}`,
      kind: 'a2a',
      team: unit.team,
      ownerId: unit.id,
      x: unit.x + Math.sin(unit.yaw) * 4,
      y: unit.y - 0.5,
      z: unit.z + Math.cos(unit.yaw) * 4,
      vx: Math.sin(unit.yaw) * speed,
      vy: Math.sin(unit.pitch) * speed,
      vz: Math.cos(unit.yaw) * speed,
      gravity: 0,
      targetId,
      ttl: 3.5,
      damage: 155,
      splashRadius: 9,
    });
    if (ownerSession) this.enqueueSfx(ownerSession, 'rocket');
  }

  private dropBunkerBomb(unit: UnitEntity, ownerSession: PlayerSession | null): void {
    unit.secondaryCooldown = 2.8;
    this.projectiles.push({
      id: `p-${this.idCounter++}`,
      kind: 'bomb',
      team: unit.team,
      ownerId: unit.id,
      x: unit.x,
      y: unit.y - 1.5,
      z: unit.z,
      vx: Math.sin(unit.yaw) * unit.speed * 0.65,
      vy: -12,
      vz: Math.cos(unit.yaw) * unit.speed * 0.65,
      gravity: 26,
      targetId: null,
      ttl: 5.0,
      damage: 340,
      splashRadius: 17,
    });
    if (ownerSession) this.enqueueSfx(ownerSession, 'cannon');
  }

  private deployJetFlares(unit: UnitEntity, ownerSession: PlayerSession | null): void {
    unit.flareCooldown = 6.5;
    unit.lockedBySam = 0;
    for (const p of this.projectiles) {
      if (p.kind === 'sam' && p.targetId === unit.id) {
        p.targetId = null;
      }
    }
    this.broadcastExplosion(unit.x, unit.y - 2, unit.z, 5.5, 0xfef08a, 0.55);
    if (ownerSession) {
      this.enqueueSfx(ownerSession, 'radar_ping');
      this.enqueueComms(
        ownerSession,
        unit.callsign,
        'jet',
        'IR Flares deployed — SAM lock broken!',
        'alert',
        0,
      );
    }
  }

  private launchSamProjectile(
    team: Team,
    station: RadarStation,
    target: UnitEntity,
    ownerId: string,
  ): void {
    const dx = target.x - station.x;
    const dy = target.y - 14;
    const dz = target.z - station.z;
    const d = Math.max(1, Math.hypot(dx, dy, dz));
    const speed = 115;

    target.lockedBySam = 2.6;
    if (target.ownerPlayerId) {
      const targetSession = this.sessions.get(target.ownerPlayerId);
      if (targetSession) this.enqueueSfx(targetSession, 'missile_warn');
    }

    this.projectiles.push({
      id: `p-${this.idCounter++}`,
      kind: 'sam',
      team,
      ownerId,
      x: station.x,
      y: 16,
      z: station.z,
      vx: (dx / d) * speed,
      vy: (dy / d) * speed,
      vz: (dz / d) * speed,
      gravity: 0,
      targetId: target.id,
      ttl: 4.5,
      damage: 210,
      splashRadius: 10,
    });

    for (const s of this.sessions.values()) {
      if (s.connected && s.team === team) {
        this.enqueueSfx(s, 'sam');
      }
    }
  }

  // --- REPAIRS, BREACHING & DECOYS ---

  private handlePlayerRepairAction(
    session: PlayerSession,
    unit: UnitEntity,
    dt: number,
  ): void {
    if (
      session.armory.equippedTool === 'repair_drone' &&
      session.resources.droneActiveTimer <= 0
    ) {
      session.resources.droneActiveTimer = 25;
      this.enqueueSfx(session, 'radar_ping');
      this.enqueueComms(
        session,
        unit.callsign,
        'ground',
        'Autonomous Repair Drone launched — auto-welding friendly units within 24m!',
        'alert',
        0,
      );
      return;
    }

    const ratePerSec = session.armory.equippedTool === 'heavy_welder' ? 95 : 55;
    this.tryRepairNearestFriendly(session, unit, 22, ratePerSec * dt, false);
  }

  private tryRepairNearestFriendly(
    session: PlayerSession,
    engineer: UnitEntity,
    maxRange: number,
    healAmount: number,
    silent: boolean,
  ): boolean {
    if (session.resources.scrapParts <= 1) {
      if (!silent) {
        this.enqueueComms(
          session,
          'ENGINEER',
          'ground',
          'Out of Scrap Parts! Grab a green Supply Crate to repair.',
          'alert',
          0,
        );
      }
      return false;
    }

    for (const r of this.radars) {
      if (r.team !== engineer.team || r.hp >= r.maxHp) continue;
      if (dist2D(engineer.x, engineer.z, r.x, r.z) <= maxRange) {
        const applied = Math.min(healAmount, r.maxHp - r.hp, session.resources.scrapParts * 4);
        const wasOffline = !r.online;
        r.hp = Math.min(r.maxHp, r.hp + applied);
        session.resources.scrapParts = Math.max(0, session.resources.scrapParts - applied * 0.25);
        this.activeRepairBeam = {
          x1: round2(engineer.x),
          y1: round2(engineer.y + 1.6),
          z1: round2(engineer.z),
          x2: r.x,
          y2: 6.5,
          z2: r.z,
          ttl: 0.22,
        };
        this.enqueueSfx(session, 'weld');
        if (wasOffline && r.hp >= 350) {
          r.online = true;
          session.resources.repairsDone += 1;
          session.resources.credits += 45;
          this.addScore(engineer.team, 120);
          this.broadcastTeamComms(
            engineer.team,
            engineer.callsign,
            'ground',
            `Sector ${r.sector.toUpperCase()} Radar Station restored ONLINE!`,
          );
        }
        return true;
      }
    }

    for (const ally of this.units) {
      if (
        !ally.alive ||
        ally.team !== engineer.team ||
        ally.id === engineer.id ||
        (ally.role !== 'tank' && ally.role !== 'mlrs') ||
        ally.hp >= ally.maxHp
      ) {
        continue;
      }
      if (dist2D(engineer.x, engineer.z, ally.x, ally.z) <= maxRange) {
        const applied = Math.min(
          healAmount,
          ally.maxHp - ally.hp,
          session.resources.scrapParts * 4,
        );
        ally.hp = Math.min(ally.maxHp, ally.hp + applied);
        if (ally.hp > ally.maxHp * 0.35) {
          ally.disabledTimer = 0;
        }
        session.resources.scrapParts = Math.max(0, session.resources.scrapParts - applied * 0.25);
        this.activeRepairBeam = {
          x1: round2(engineer.x),
          y1: round2(engineer.y + 1.6),
          z1: round2(engineer.z),
          x2: round2(ally.x),
          y2: 1.8,
          z2: round2(ally.z),
          ttl: 0.22,
        };
        this.enqueueSfx(session, 'weld');
        if (ally.hp >= ally.maxHp - 5) {
          session.resources.repairsDone += 1;
          session.resources.credits += 25;
        }
        return true;
      }
    }

    return false;
  }

  tryPlantBreachCharge(session: PlayerSession, player: UnitEntity): boolean {
    if (!player.alive || player.role !== 'ground') return false;
    for (const gate of this.gates) {
      if (gate.breached) continue;
      if (dist2D(player.x, player.z, gate.x, gate.z) <= 26) {
        if (gate.hp > gate.maxHp * 0.35) {
          this.enqueueComms(
            session,
            'DEMOLITION',
            'ground',
            `Gate ${gate.sector.toUpperCase()} armor too thick (${Math.round((gate.hp / gate.maxHp) * 100)}%) — call air/artillery to soften below 35%!`,
            'alert',
            0,
          );
          return false;
        }
        gate.hp = 0;
        gate.breached = true;
        gate.breachedBy = player.team;
        session.resources.breachesDone += 1;
        session.resources.credits += 120;
        this.addScore(player.team, 300);
        this.broadcastExplosion(gate.x, 4, gate.z, 18, 0xf97316, 1.1, 1.3, true);
        this.broadcastAllComms(
          player.callsign,
          'ground',
          `DEMOLITION COMPLETE! Border Gate ${gate.sector.toUpperCase()} BREACHED by ${player.team.toUpperCase()}!`,
          'radio',
        );
        return true;
      }
    }
    return false;
  }

  private triggerDecoyJammer(session: PlayerSession, player: UnitEntity): void {
    if (session.resources.decoyCooldown > 0) return;
    session.resources.decoyActiveTimer = 12;
    session.resources.decoyCooldown = 20;
    for (let i = 0; i < 3; i++) {
      this.decoys.push({
        id: `decoy-${this.idCounter++}`,
        team: player.team,
        x: clamp(round2(player.x + (i - 1) * 55), -200, 200),
        z: BORDER_Z + (i % 2 === 0 ? -25 : 25),
        ttl: 12,
      });
    }
    this.enqueueSfx(session, 'radar_ping');
    this.enqueueComms(
      session,
      player.callsign,
      'ground',
      'Decoy Radar Jammer active — 3 phantom aircraft blips projected!',
      'alert',
      0,
    );
  }

  // --- PROJECTILE COLLISION & DAMAGE VALIDATION ---

  private updateProjectiles(dt: number): void {
    const remaining: Projectile[] = [];

    for (const p of this.projectiles) {
      p.ttl -= dt;
      if (p.ttl <= 0) continue;

      if (p.targetId && (p.kind === 'sam' || p.kind === 'a2a' || p.kind === 'rocket')) {
        const target = this.units.find((u) => u.id === p.targetId && u.alive);
        if (target) {
          const dx = target.x - p.x;
          const dy = target.y + (target.role === 'jet' ? 0 : 1.4) - p.y;
          const dz = target.z - p.z;
          const d = Math.max(0.5, Math.hypot(dx, dy, dz));
          const speed = Math.hypot(p.vx, p.vy, p.vz);
          const turn = Math.min(1, dt * (p.kind === 'sam' ? 7.5 : 5.2));
          p.vx += ((dx / d) * speed - p.vx) * turn;
          p.vy += ((dy / d) * speed - p.vy) * turn;
          p.vz += ((dz / d) * speed - p.vz) * turn;
          if (p.kind === 'sam') {
            target.lockedBySam = Math.max(target.lockedBySam, 0.8);
          }
        }
      }

      if (p.gravity > 0 && !p.targetId) {
        p.vy -= p.gravity * dt;
      }

      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.z += p.vz * dt;

      const hit = this.checkProjectileHit(p);
      if (!hit && p.y > 0.2) {
        remaining.push(p);
      } else if (!hit && p.y <= 0.2) {
        this.detonateSplash(p, p.x, 0.4, p.z);
      }
    }

    this.projectiles = remaining;
  }

  private checkProjectileHit(p: Projectile): boolean {
    const enemyTeam: Team = p.team === 'blue' ? 'red' : 'blue';

    for (const u of this.units) {
      if (!u.alive || u.team !== enemyTeam || u.role === 'radar') continue;
      const hitRadius = u.role === 'ground' ? 2.1 : u.role === 'jet' ? 5.6 : 4.2;
      if (
        dist3D(p.x, p.y, p.z, u.x, u.y + (u.role === 'jet' ? 0 : 1.5), u.z) <= hitRadius
      ) {
        this.detonateSplash(p, p.x, p.y, p.z, u);
        return true;
      }
    }

    for (const r of this.radars) {
      if (r.team !== enemyTeam || r.hp <= 0) continue;
      if (dist2D(p.x, p.z, r.x, r.z) <= 8.5 && p.y <= 18) {
        this.detonateSplash(p, p.x, p.y, p.z);
        return true;
      }
    }

    for (const g of this.gates) {
      if (g.breached) continue;
      if (Math.abs(p.z - g.z) <= 4.8 && Math.abs(p.x - g.x) <= 13 && p.y <= 11.5) {
        this.detonateSplash(p, p.x, p.y, p.z);
        return true;
      }
    }

    const hq = this.hqs[enemyTeam];
    if (hq.hp > 0 && dist2D(p.x, p.z, hq.x, hq.z) <= 15 && p.y <= 14) {
      this.detonateSplash(p, p.x, p.y, p.z);
      return true;
    }

    return false;
  }

  private resolveOwnerSession(ownerId: string): PlayerSession | null {
    const direct = this.sessions.get(ownerId);
    if (direct) return direct;
    const unit = this.units.find((u) => u.id === ownerId);
    if (unit?.ownerPlayerId) {
      return this.sessions.get(unit.ownerPlayerId) ?? null;
    }
    return null;
  }

  private detonateSplash(
    p: Projectile,
    hx: number,
    hy: number,
    hz: number,
    directUnit?: UnitEntity,
  ): void {
    const enemyTeam: Team = p.team === 'blue' ? 'red' : 'blue';
    const radius = Math.max(2.5, p.splashRadius);
    const ownerSession = this.resolveOwnerSession(p.ownerId);

    if (p.kind !== 'bullet') {
      const gain =
        ownerSession || p.splashRadius >= 12
          ? p.kind === 'cruise' || p.kind === 'bomb'
            ? 1.25
            : 0.7
          : undefined;
      this.broadcastExplosion(
        hx,
        Math.max(0.8, hy),
        hz,
        Math.max(3.5, radius * 0.72),
        0xf97316,
        0.55,
        gain,
      );
    }

    for (const u of this.units) {
      if (!u.alive || u.team !== enemyTeam || u.role === 'radar') continue;
      const d =
        u === directUnit
          ? 0
          : dist3D(hx, hy, hz, u.x, u.y + (u.role === 'jet' ? 0 : 1.5), u.z);
      if (d <= radius) {
        const falloff = u === directUnit ? 1 : Math.max(0.3, 1 - d / (radius + 1));
        this.applyUnitDamage(u, p.damage * falloff, ownerSession);
      }
    }

    for (const r of this.radars) {
      if (r.team !== enemyTeam || r.hp <= 0) continue;
      if (dist2D(hx, hz, r.x, r.z) <= radius + 8) {
        const prevOnline = r.online;
        r.hp = Math.max(0, r.hp - p.damage);
        if (r.hp < r.maxHp * 0.25) {
          r.online = false;
        }
        if (prevOnline && !r.online) {
          this.addScore(p.team, 180);
          if (ownerSession) {
            ownerSession.resources.credits += 75;
          }
          this.broadcastAllComms(
            'RADAR-NET',
            'radar',
            `${enemyTeam.toUpperCase()} Sector ${r.sector.toUpperCase()} Radar CRIPPLED — blind spot created!`,
            'radio',
          );
          const enemyTac = this.teamTactical[enemyTeam];
          if (enemyTac.radarAlertCooldown <= 0) {
            enemyTac.radarAlertCooldown = 14;
            this.broadcastTeamComms(
              enemyTeam,
              'RADAR-CMD',
              'radar',
              `WARNING: Sector ${r.sector.toUpperCase()} Radar OFFLINE! Engineers needed for repair!`,
              'alert',
            );
          }
        }
      }
    }

    for (const g of this.gates) {
      if (g.breached) continue;
      if (dist2D(hx, hz, g.x, g.z) <= radius + 12) {
        const attacker = this.units.find((u) => u.id === p.ownerId);
        const canFinishBreach =
          attacker !== undefined &&
          (attacker.role === 'ground' ||
            (attacker.role === 'tank' && dist2D(attacker.x, attacker.z, g.x, g.z) <= 34));

        const minFloor = canFinishBreach ? 0 : g.maxHp * 0.3;
        if (g.hp <= minFloor && !canFinishBreach) {
          if (ownerSession && ownerSession.gateWarnCooldown <= 0) {
            ownerSession.gateWarnCooldown = 4.5;
            this.enqueueComms(
              ownerSession,
              'FRONTLINE',
              'ground',
              `Gate ${g.sector.toUpperCase()} softened to 30%! Ground Troops or close Tank must breach the core!`,
              'alert',
              0,
            );
          }
          continue;
        }

        g.hp = Math.max(minFloor, g.hp - p.damage);
        if (g.hp <= 0) {
          g.breached = true;
          g.breachedBy = p.team;
          this.addScore(p.team, 300);
          if (ownerSession) {
            ownerSession.resources.breachesDone += 1;
            ownerSession.resources.credits += 120;
          }
          this.broadcastExplosion(g.x, 4, g.z, 18, 0xf97316, 1.1, 1.2, true);
          this.broadcastAllComms(
            'FRONTLINE',
            'ground',
            `BORDER GATE ${g.sector.toUpperCase()} BREACHED by ${p.team.toUpperCase()}! Armor advancing to HQ!`,
            'radio',
          );
        }
      }
    }

    const hq = this.hqs[enemyTeam];
    if (hq.hp > 0 && dist2D(hx, hz, hq.x, hq.z) <= radius + 15) {
      const anyGateBreached = this.gates.some((g) => g.breached);
      const mult = anyGateBreached ? 1.0 : 0.15;
      hq.hp = Math.max(0, hq.hp - p.damage * mult);
    }
  }

  private applyUnitDamage(
    unit: UnitEntity,
    dmg: number,
    killerSession: PlayerSession | null,
  ): void {
    unit.hp = Math.max(0, unit.hp - dmg);
    if (
      (unit.role === 'tank' || unit.role === 'mlrs') &&
      unit.hp > 0 &&
      unit.hp <= unit.maxHp * 0.25
    ) {
      unit.disabledTimer = Math.max(unit.disabledTimer, 6);
    }
    if (unit.hp <= 0) {
      unit.alive = false;
      const victimSession = unit.ownerPlayerId
        ? (this.sessions.get(unit.ownerPlayerId) ?? null)
        : null;
      unit.respawnTimer = victimSession ? 4.5 : 8.5;
      this.broadcastExplosion(
        unit.x,
        unit.y + 1.5,
        unit.z,
        unit.role === 'ground' ? 3.5 : 8.5,
        0xef4444,
        0.75,
        0.8,
      );
      const killerTeam: Team = unit.team === 'blue' ? 'red' : 'blue';
      this.addScore(killerTeam, unit.role === 'ground' ? 30 : 85);
      if (killerSession) {
        killerSession.resources.kills += 1;
        killerSession.resources.credits += unit.role === 'ground' ? 30 : 65;
      }
      if (victimSession) {
        this.enqueueComms(
          victimSession,
          'HQ-MEDEVAC',
          'ground',
          'Unit destroyed — respawning in 4s...',
          'alert',
          0,
        );
      }
    }
  }

  private addScore(team: Team, pts: number): void {
    if (team === 'blue') this.blueScore += pts;
    else this.redScore += pts;
  }

  private updatePingsAndDecoys(dt: number): void {
    this.pings = this.pings.filter((p) => {
      p.ttl -= dt;
      return p.ttl > 0;
    });
    this.decoys = this.decoys.filter((d) => {
      d.ttl -= dt;
      return d.ttl > 0;
    });
  }

  private updateAmbientComms(dt: number): void {
    this.ambientCommsTimer -= dt;
    if (this.ambientCommsTimer > 0) return;
    this.ambientCommsTimer = 6.5;

    const lines = [
      'Covering your flank — keep pushing!',
      'Watch the ridge line, enemy armor spotted ahead!',
      'Need cover while I prep anti-tank rockets!',
      'Hold formation near the trench — moving up!',
    ];

    for (const session of this.sessions.values()) {
      if (!session.connected || !session.deployed) continue;
      const playerUnit = this.getUnitById(session.unitId);
      if (!playerUnit || playerUnit.role === 'radar') continue;

      const nearbyAlly = this.units.find(
        (u) =>
          u.alive &&
          u.id !== playerUnit.id &&
          u.team === session.team &&
          u.role !== 'radar' &&
          dist2D(playerUnit.x, playerUnit.z, u.x, u.z) <= PROXIMITY_VOICE_RANGE,
      );
      if (nearbyAlly) {
        const distM = Math.round(dist2D(playerUnit.x, playerUnit.z, nearbyAlly.x, nearbyAlly.z));
        const text = lines[Math.floor(Math.random() * lines.length)];
        this.enqueueComms(session, nearbyAlly.callsign, nearbyAlly.role, text, 'proximity', distM);
        continue;
      }

      const sector = sectorFromX(playerUnit.x);
      const localRadar = this.radars.find(
        (r) => r.team === session.team && r.sector === sector,
      );
      if (localRadar && !localRadar.online) {
        const teamLabel = session.team === 'blue' ? 'Blue' : 'Red';
        this.enqueueComms(
          session,
          'RADAR-NET',
          'radar',
          `[STATIC — ${teamLabel} Sector ${sector.toUpperCase()} Radar OFFLINE — Radio jammed]`,
          'jammed',
          0,
        );
      }
    }
  }

  private evaluateMatchPhaseAndWin(nowMs: number): void {
    const anyGateBreached = this.gates.some((g) => g.breached);
    const anyRadarDown = this.radars.some((r) => !r.online);
    const anyGateSoftened = this.gates.some((g) => g.hp < g.maxHp * 0.75);

    if (anyGateBreached) {
      this.phase = 3;
    } else if (anyRadarDown || anyGateSoftened) {
      this.phase = 2;
    } else {
      this.phase = 1;
    }

    if (this.hqs.red.hp <= 0) {
      this.ended = true;
      this.endedAtMs = nowMs;
      this.winner = 'blue';
      this.winReason =
        'Blue Coalition breached the border and destroyed Red Main Control Center HQ!';
      return;
    }
    if (this.hqs.blue.hp <= 0) {
      this.ended = true;
      this.endedAtMs = nowMs;
      this.winner = 'red';
      this.winReason =
        'Red Iron Guard broke through and destroyed Blue Main Control Center HQ!';
      return;
    }

    if (this.timeRemaining <= 0) {
      this.ended = true;
      this.endedAtMs = nowMs;
      const blueBreaches = this.gates.filter(
        (g) => g.breached && g.breachedBy === 'blue',
      ).length;
      const redBreaches = this.gates.filter(
        (g) => g.breached && g.breachedBy === 'red',
      ).length;

      if (blueBreaches !== redBreaches) {
        this.winner = blueBreaches > redBreaches ? 'blue' : 'red';
        const winnerName =
          this.winner === 'blue' ? 'Blue Coalition' : 'Red Iron Guard';
        this.winReason = `Match timer expired — ${winnerName} breached more Border Gates (${blueBreaches} vs ${redBreaches})!`;
        return;
      }

      const blueDom =
        this.blueScore +
        this.hqs.blue.hp * 0.25 +
        this.radars.filter((r) => r.team === 'blue' && r.online).length * 200;
      const redDom =
        this.redScore +
        this.hqs.red.hp * 0.25 +
        this.radars.filter((r) => r.team === 'red' && r.online).length * 200;
      this.winner = blueDom >= redDom ? 'blue' : 'red';
      this.winReason =
        this.winner === 'blue'
          ? 'Match timer expired — Blue Coalition holds superior Frontline Dominance!'
          : 'Match timer expired — Red Iron Guard holds superior Frontline Dominance!';
    }
  }

  // --- EVENT & SNAPSHOT REPLICATION ---

  private enqueueSfx(
    session: PlayerSession,
    sfx: Extract<WireCombatEvent, { kind: 'weapon_sfx' }>['sfx'],
  ): void {
    if (!session.connected) return;
    session.pendingEvents.push({ kind: 'weapon_sfx', sfx });
  }

  private enqueueComms(
    session: PlayerSession,
    sender: string,
    role: RoleType,
    text: string,
    kind: CommsMessage['kind'],
    distanceMeters: number,
  ): void {
    if (!session.connected) return;
    session.pendingEvents.push({
      kind: 'comms',
      msg: {
        id: `c-${this.idCounter++}`,
        sender,
        role,
        text,
        kind,
        distanceMeters,
      },
    });
  }

  private broadcastTeamComms(
    team: Team,
    sender: string,
    role: RoleType,
    text: string,
    kind: CommsMessage['kind'] = 'radio',
  ): void {
    for (const s of this.sessions.values()) {
      if (s.connected && s.team === team) {
        this.enqueueComms(s, sender, role, text, kind, 0);
      }
    }
  }

  private broadcastAllComms(
    sender: string,
    role: RoleType,
    text: string,
    kind: CommsMessage['kind'] = 'radio',
  ): void {
    for (const s of this.sessions.values()) {
      if (s.connected) {
        this.enqueueComms(s, sender, role, text, kind, 0);
      }
    }
  }

  private deliverCommsRespectingRadar(
    recipient: PlayerSession,
    senderCallsign: string,
    senderRole: RoleType,
    text: string,
    senderX: number,
    senderZ: number,
  ): void {
    const unit = this.getUnitById(recipient.unitId);
    if (!unit || recipient.role === 'radar') {
      this.enqueueComms(recipient, senderCallsign, senderRole, text, 'radio', 0);
      return;
    }

    const d = Math.round(dist2D(unit.x, unit.z, senderX, senderZ));
    if (d <= PROXIMITY_VOICE_RANGE) {
      this.enqueueComms(recipient, senderCallsign, senderRole, text, 'proximity', d);
      return;
    }

    const sector = sectorFromX(unit.x);
    const station = this.radars.find(
      (r) => r.team === recipient.team && r.sector === sector,
    );
    if (station && !station.online) {
      this.enqueueSfx(recipient, 'static');
      this.enqueueComms(
        recipient,
        senderCallsign,
        senderRole,
        `[STATIC — Sector ${sector.toUpperCase()} Radar Offline]`,
        'jammed',
        d,
      );
      return;
    }

    this.enqueueComms(recipient, senderCallsign, senderRole, text, 'radio', d);
  }

  private broadcastExplosion(
    x: number,
    y: number,
    z: number,
    radius: number,
    color: number,
    ttl: number,
    soundGain?: number,
    breachAlarm?: boolean,
  ): void {
    const expId = `exp-${this.idCounter++}`;
    for (const s of this.sessions.values()) {
      if (!s.connected) continue;
      const viewerUnit = this.getUnitById(s.unitId);
      // 50v50 spatial interest filter for explosions (>220m away skipped for ground players unless major breach)
      if (
        !breachAlarm &&
        this.mode === '50v50' &&
        s.role !== 'radar' &&
        viewerUnit &&
        dist2D(viewerUnit.x, viewerUnit.z, x, z) > 220
      ) {
        continue;
      }
      s.pendingEvents.push({
        kind: 'explosion',
        id: expId,
        x: round2(x),
        y: round2(y),
        z: round2(z),
        radius: round2(radius),
        color,
        ttl: round2(ttl),
        soundGain,
        breachAlarm,
      });
    }
  }

  buildSnapshotForPlayer(playerId: string): ServerWorldSnapshotMessage | null {
    const session = this.sessions.get(playerId);
    if (!session) return null;

    const viewerUnit = this.getUnitById(session.unitId);
    const tac = this.teamTactical[session.team];

    const filtered = filterWorldForViewer(
      {
        viewerPlayerId: session.playerId,
        viewerTeam: session.team,
        viewerRole: session.role,
        viewerUnit,
        mode: this.mode,
        reconActive: tac.reconDroneTimer > 0,
        reconSector: tac.reconSector,
      },
      this.units,
      this.radars,
      this.projectiles,
      this.pings,
      this.decoys,
    );

    const matchSnap: WireMatchSnapshot = {
      mode: this.mode,
      started: this.started && session.deployed,
      ended: this.ended,
      winner: this.winner,
      winReason: this.winReason,
      timeRemaining: round2(this.timeRemaining),
      phase: this.phase,
      blueScore: this.blueScore,
      redScore: this.redScore,
      reconDroneTimer: round2(tac.reconDroneTimer),
      reconSector: tac.reconSector,
      samCooldown: round2(tac.samCooldown),
      cruiseCooldown: round2(tac.cruiseCooldown),
    };

    const events = session.pendingEvents.splice(0, session.pendingEvents.length);

    return {
      type: 'world_snapshot',
      serverTick: this.serverTick,
      ackSeq: session.lastAckSeq,
      playerUnitId: session.unitId,
      playerTeam: session.team,
      playerRole: session.role,
      groundWeapon: session.groundWeapon,
      room: this.getTelemetry(
        filtered.units.length,
        filtered.totalFieldUnits,
        filtered.cullingActive,
      ),
      match: matchSnap,
      resources: {
        ...session.resources,
        scrapParts: round2(session.resources.scrapParts),
      },
      armory: {
        ...session.armory,
        unlockedTools: [...session.armory.unlockedTools],
        unlockedThemes: [...session.armory.unlockedThemes],
        unlockedCamos: [...session.armory.unlockedCamos],
      },
      hqs: {
        blue: { ...this.hqs.blue, hp: Math.round(this.hqs.blue.hp) },
        red: { ...this.hqs.red, hp: Math.round(this.hqs.red.hp) },
      },
      radars: this.radars.map((r) => ({ ...r, hp: Math.round(r.hp) })),
      gates: this.gates.map((g) => ({ ...g, hp: Math.round(g.hp) })),
      crates: this.crates.map((c) => ({
        ...c,
        respawnTimer: round2(c.respawnTimer),
      })),
      units: filtered.units,
      projectiles: filtered.projectiles,
      pings: filtered.pings,
      decoys: filtered.decoys,
      repairBeam: this.activeRepairBeam,
      events,
    };
  }

  private broadcastSnapshots(): void {
    for (const session of this.sessions.values()) {
      if (!session.connected || !session.send) continue;

      const ticksSinceLastSend = this.serverTick - session.lastSentSnapshotTick;

      // Pre-deploy lobby sessions only need 1Hz room telemetry updates
      if (!session.deployed && ticksSinceLastSend < SERVER_TICK_HZ) {
        continue;
      }

      // Skip if OS/ws send buffer is actively backpressured (events remain safely queued)
      if (session.isBackpressured?.() && ticksSinceLastSend < SERVER_TICK_HZ) {
        continue;
      }

      // Windowed flow control: keep at most 2 unacknowledged snapshots in flight
      // to prevent TCP buffer bloat on slower mobile GPUs or software WebGL renderers
      const unackedInFlight = session.lastSentSnapshotTick - session.lastClientAckTick;
      if (unackedInFlight >= 2 && ticksSinceLastSend < 10) {
        continue;
      }

      const snap = this.buildSnapshotForPlayer(session.playerId);
      if (snap) {
        session.lastSentSnapshotTick = this.serverTick;
        session.send(snap);
      }
    }
  }
}
