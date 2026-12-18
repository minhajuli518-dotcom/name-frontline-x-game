import {
  ARENA_HALF_D,
  ARENA_HALF_W,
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
  type ProjectileKind,
  type RadarPing,
  type RadarStation,
  type RepairBeamEffect,
  type RoleType,
  type SectorId,
  type SupplyCrate,
  type Team,
  type ToolId,
} from '../types.ts';
import { clamp } from '../sim/sharedPhysics.ts';

export const PROTOCOL_VERSION = 2;
export const SERVER_TICK_HZ = 20;
export const RECONNECT_GRACE_MS = 90_000;

// --- CLIENT -> SERVER INTENTS (NO CLIENT-TRUSTED POSITIONS OR HP) ---

export interface ClientHelloMessage {
  type: 'hello';
  sessionToken?: string;
  preferredMode?: BattleMode;
  preferredRole?: RoleType;
  roomCode?: string;
}

export interface ClientJoinRoomMessage {
  type: 'join_room';
  mode: BattleMode;
  role: RoleType;
  roomCode?: string;
  deploy: boolean;
}

export interface ClientInputCommandMessage {
  type: 'input_cmd';
  seq: number;
  ackTick?: number;
  dt: number;
  moveX: number;
  moveY: number;
  aimDeltaYaw: number;
  aimDeltaPitch: number;
  firingPrimary: boolean;
  firingSecondary: boolean;
  repairPressed: boolean;
  breachPressed: boolean;
  flarePressed: boolean;
  sprint: boolean;
  groundWeapon: GroundWeapon;
}

export interface ClientSwitchRoleMessage {
  type: 'switch_role';
  role: RoleType;
}

export type RadarActionPayload =
  | { action: 'fire_sam'; targetId: string | null }
  | { action: 'ping'; x: number; z: number; label: string }
  | { action: 'recon_drone'; sector: SectorId }
  | { action: 'cruise_strike'; x: number; z: number };

export type ClientRadarActionMessage = {
  type: 'radar_action';
} & RadarActionPayload;

export type ClientArmoryActionMessage =
  | {
      type: 'armory_action';
      action: 'unlock_or_equip';
      kind: 'tool' | 'theme' | 'camo';
      itemId: ToolId | HudThemeId | CamoId;
    }
  | {
      type: 'armory_action';
      action: 'toggle_sandbox';
      enabled: boolean;
    };

export interface ClientQuickActionMessage {
  type: 'quick_action';
  action: 'deploy_drone' | 'plant_breach' | 'trigger_decoy';
}

export interface ClientVoiceCalloutMessage {
  type: 'voice_callout';
  text: string;
}

export interface ClientPingRttMessage {
  type: 'ping_rtt';
  clientTime: number;
  ackTick?: number;
}

export type ClientEnvelope =
  | ClientHelloMessage
  | ClientJoinRoomMessage
  | ClientInputCommandMessage
  | ClientSwitchRoleMessage
  | ClientRadarActionMessage
  | ClientArmoryActionMessage
  | ClientQuickActionMessage
  | ClientVoiceCalloutMessage
  | ClientPingRttMessage;

// --- SERVER -> CLIENT SNAPSHOTS & EVENTS ---

export interface RoomTelemetrySnapshot {
  roomId: string;
  roomCode: string;
  mode: BattleMode;
  tickRateHz: number;
  humanPlayers: number;
  blueHumans: number;
  redHumans: number;
  aiUnits: number;
  maxPlayers: number;
  cullingActive: boolean;
  replicatedUnits: number;
  totalUnits: number;
}

export interface WireUnitSnapshot {
  id: string;
  team: Team;
  role: RoleType;
  ownerPlayerId: string | null;
  callsign: string;
  x: number;
  y: number;
  z: number;
  yaw: number;
  pitch: number;
  roll: number;
  turretYaw: number;
  hp: number;
  maxHp: number;
  disabledTimer: number;
  lockedBySam: number;
  respawnTimer: number;
  sector: SectorId;
  speed: number;
  alive: boolean;
}

export interface WireProjectileSnapshot {
  id: string;
  kind: ProjectileKind;
  team: Team;
  ownerId: string;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  gravity: number;
  targetId: string | null;
  ttl: number;
  splashRadius: number;
}

export interface WireMatchSnapshot {
  mode: BattleMode;
  started: boolean;
  ended: boolean;
  winner: Team | null;
  winReason: string;
  timeRemaining: number;
  phase: 1 | 2 | 3;
  blueScore: number;
  redScore: number;
  reconDroneTimer: number;
  reconSector: SectorId;
  samCooldown: number;
  cruiseCooldown: number;
}

export type WireCombatEvent =
  | {
      kind: 'explosion';
      id: string;
      x: number;
      y: number;
      z: number;
      radius: number;
      color: number;
      ttl: number;
      soundGain?: number;
      breachAlarm?: boolean;
    }
  | {
      kind: 'weapon_sfx';
      sfx: 'rifle' | 'rocket' | 'cannon' | 'sam' | 'radar_ping' | 'weld' | 'static' | 'missile_warn';
    }
  | {
      kind: 'comms';
      msg: Omit<CommsMessage, 'timestamp'>;
    };

export interface ServerWelcomeMessage {
  type: 'welcome';
  protocolVersion: number;
  playerId: string;
  sessionToken: string;
  resumedSession: boolean;
  callsign: string;
  team: Team;
  role: RoleType;
  unitId: string;
  room: RoomTelemetrySnapshot;
}

export interface ServerRoomJoinedMessage {
  type: 'room_joined';
  playerId: string;
  sessionToken: string;
  callsign: string;
  team: Team;
  role: RoleType;
  unitId: string;
  room: RoomTelemetrySnapshot;
}

export interface ServerWorldSnapshotMessage {
  type: 'world_snapshot';
  serverTick: number;
  ackSeq: number;
  playerUnitId: string;
  playerTeam: Team;
  playerRole: RoleType;
  groundWeapon: GroundWeapon;
  room: RoomTelemetrySnapshot;
  match: WireMatchSnapshot;
  resources: PlayerResources;
  armory: ArmoryState;
  hqs: Record<Team, MainHQ>;
  radars: RadarStation[];
  gates: BorderGate[];
  crates: SupplyCrate[];
  units: WireUnitSnapshot[];
  projectiles: WireProjectileSnapshot[];
  pings: RadarPing[];
  decoys: DecoyBlip[];
  repairBeam: RepairBeamEffect | null;
  events: WireCombatEvent[];
}

export interface ServerActionResultMessage {
  type: 'action_result';
  action: string;
  ok: boolean;
  reason: string;
}

export interface ServerPongRttMessage {
  type: 'pong_rtt';
  clientTime: number;
  serverTick: number;
}

export interface ServerErrorMessage {
  type: 'error';
  code: string;
  message: string;
}

export type ServerEnvelope =
  | ServerWelcomeMessage
  | ServerRoomJoinedMessage
  | ServerWorldSnapshotMessage
  | ServerActionResultMessage
  | ServerPongRttMessage
  | ServerErrorMessage;

// --- STRICT RUNTIME VALIDATION & SANITIZATION ---

const VALID_MODES = new Set<BattleMode>(['5v5', '20v20', '50v50']);
const VALID_ROLES = new Set<RoleType>(['ground', 'tank', 'mlrs', 'jet', 'radar']);
const VALID_SECTORS = new Set<SectorId>(['alpha', 'bravo', 'charlie']);
const VALID_WEAPONS = new Set<GroundWeapon>(['rifle', 'stinger', 'repair']);
const VALID_TOOLS = new Set<ToolId>([
  'standard_wrench',
  'heavy_welder',
  'repair_drone',
  'decoy_jammer',
]);
const VALID_THEMES = new Set<HudThemeId>(['phosphor_green', 'desert_amber']);
const VALID_CAMOS = new Set<CamoId>(['savanna_tan', 'night_ops']);

function finiteNumber(v: unknown, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

export function sanitizeRoomCode(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const cleaned = raw
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9-]/g, '')
    .slice(0, 12);
  return cleaned.length >= 2 ? cleaned : undefined;
}

export type ParseClientResult =
  | { ok: true; msg: ClientEnvelope; isHighFreq: boolean }
  | { ok: false; reason: string };

export function parseAndSanitizeClientMessage(raw: string): ParseClientResult {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 16_384) {
    return { ok: false, reason: 'Invalid payload size' };
  }

  let obj: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, reason: 'Payload must be JSON object' };
    }
    obj = parsed as Record<string, unknown>;
  } catch {
    return { ok: false, reason: 'Malformed JSON' };
  }

  // Explicitly reject legacy client-trusted state injection attempts
  if (obj.type === 'player_state') {
    return {
      ok: false,
      reason: 'Client-provided player_state is forbidden on authoritative server',
    };
  }

  const type = typeof obj.type === 'string' ? obj.type : '';

  switch (type) {
    case 'hello': {
      const preferredMode =
        typeof obj.preferredMode === 'string' && VALID_MODES.has(obj.preferredMode as BattleMode)
          ? (obj.preferredMode as BattleMode)
          : undefined;
      const preferredRole =
        typeof obj.preferredRole === 'string' && VALID_ROLES.has(obj.preferredRole as RoleType)
          ? (obj.preferredRole as RoleType)
          : undefined;
      const sessionToken =
        typeof obj.sessionToken === 'string' &&
        /^[a-zA-Z0-9_-]{8,96}$/.test(obj.sessionToken)
          ? obj.sessionToken
          : undefined;
      return {
        ok: true,
        isHighFreq: false,
        msg: {
          type: 'hello',
          sessionToken,
          preferredMode,
          preferredRole,
          roomCode: sanitizeRoomCode(obj.roomCode),
        },
      };
    }

    case 'join_room': {
      if (typeof obj.mode !== 'string' || !VALID_MODES.has(obj.mode as BattleMode)) {
        return { ok: false, reason: 'Invalid battle mode' };
      }
      if (typeof obj.role !== 'string' || !VALID_ROLES.has(obj.role as RoleType)) {
        return { ok: false, reason: 'Invalid role' };
      }
      return {
        ok: true,
        isHighFreq: false,
        msg: {
          type: 'join_room',
          mode: obj.mode as BattleMode,
          role: obj.role as RoleType,
          roomCode: sanitizeRoomCode(obj.roomCode),
          deploy: Boolean(obj.deploy),
        },
      };
    }

    case 'input_cmd': {
      if (
        typeof obj.seq !== 'number' ||
        !Number.isFinite(obj.seq) ||
        obj.seq < 0
      ) {
        return { ok: false, reason: 'Invalid input sequence number' };
      }
      const weapon: GroundWeapon =
        typeof obj.groundWeapon === 'string' &&
        VALID_WEAPONS.has(obj.groundWeapon as GroundWeapon)
          ? (obj.groundWeapon as GroundWeapon)
          : 'rifle';

      const ackTick =
        typeof obj.ackTick === 'number' &&
        Number.isFinite(obj.ackTick) &&
        obj.ackTick >= 0
          ? Math.floor(obj.ackTick)
          : undefined;

      return {
        ok: true,
        isHighFreq: true,
        msg: {
          type: 'input_cmd',
          seq: Math.floor(obj.seq),
          ackTick,
          dt: clamp(finiteNumber(obj.dt, 0.016), 0.004, 0.08),
          moveX: clamp(finiteNumber(obj.moveX, 0), -1, 1),
          moveY: clamp(finiteNumber(obj.moveY, 0), -1, 1),
          // Prevent impossible spin-bot delta injection per packet
          aimDeltaYaw: clamp(finiteNumber(obj.aimDeltaYaw, 0), -0.85, 0.85),
          aimDeltaPitch: clamp(finiteNumber(obj.aimDeltaPitch, 0), -0.65, 0.65),
          firingPrimary: Boolean(obj.firingPrimary),
          firingSecondary: Boolean(obj.firingSecondary),
          repairPressed: Boolean(obj.repairPressed),
          breachPressed: Boolean(obj.breachPressed),
          flarePressed: Boolean(obj.flarePressed),
          sprint: Boolean(obj.sprint),
          groundWeapon: weapon,
        },
      };
    }

    case 'switch_role': {
      if (typeof obj.role !== 'string' || !VALID_ROLES.has(obj.role as RoleType)) {
        return { ok: false, reason: 'Invalid role switch target' };
      }
      return {
        ok: true,
        isHighFreq: false,
        msg: {
          type: 'switch_role',
          role: obj.role as RoleType,
        },
      };
    }

    case 'radar_action': {
      const action = typeof obj.action === 'string' ? obj.action : '';
      if (action === 'fire_sam') {
        const targetId =
          typeof obj.targetId === 'string' && obj.targetId.length <= 48
            ? obj.targetId
            : null;
        return {
          ok: true,
          isHighFreq: false,
          msg: { type: 'radar_action', action: 'fire_sam', targetId },
        };
      }
      if (action === 'ping') {
        const x = clamp(finiteNumber(obj.x, 0), -ARENA_HALF_W, ARENA_HALF_W);
        const z = clamp(finiteNumber(obj.z, 0), -ARENA_HALF_D, ARENA_HALF_D);
        const rawLabel = typeof obj.label === 'string' ? obj.label.trim() : 'SECTOR PING';
        const label = rawLabel.replace(/[^\w\s-]/g, '').slice(0, 36) || 'SECTOR PING';
        return {
          ok: true,
          isHighFreq: false,
          msg: { type: 'radar_action', action: 'ping', x, z, label },
        };
      }
      if (action === 'recon_drone') {
        if (typeof obj.sector !== 'string' || !VALID_SECTORS.has(obj.sector as SectorId)) {
          return { ok: false, reason: 'Invalid recon sector' };
        }
        return {
          ok: true,
          isHighFreq: false,
          msg: {
            type: 'radar_action',
            action: 'recon_drone',
            sector: obj.sector as SectorId,
          },
        };
      }
      if (action === 'cruise_strike') {
        const x = clamp(finiteNumber(obj.x, 0), -ARENA_HALF_W, ARENA_HALF_W);
        const z = clamp(finiteNumber(obj.z, 0), -ARENA_HALF_D, ARENA_HALF_D);
        return {
          ok: true,
          isHighFreq: false,
          msg: { type: 'radar_action', action: 'cruise_strike', x, z },
        };
      }
      return { ok: false, reason: 'Unknown radar_action' };
    }

    case 'armory_action': {
      const action = typeof obj.action === 'string' ? obj.action : '';
      if (action === 'toggle_sandbox') {
        return {
          ok: true,
          isHighFreq: false,
          msg: {
            type: 'armory_action',
            action: 'toggle_sandbox',
            enabled: Boolean(obj.enabled),
          },
        };
      }
      if (action === 'unlock_or_equip') {
        const kind = obj.kind;
        const itemId = obj.itemId;
        if (
          kind === 'tool' &&
          typeof itemId === 'string' &&
          VALID_TOOLS.has(itemId as ToolId)
        ) {
          return {
            ok: true,
            isHighFreq: false,
            msg: {
              type: 'armory_action',
              action: 'unlock_or_equip',
              kind: 'tool',
              itemId: itemId as ToolId,
            },
          };
        }
        if (
          kind === 'theme' &&
          typeof itemId === 'string' &&
          VALID_THEMES.has(itemId as HudThemeId)
        ) {
          return {
            ok: true,
            isHighFreq: false,
            msg: {
              type: 'armory_action',
              action: 'unlock_or_equip',
              kind: 'theme',
              itemId: itemId as HudThemeId,
            },
          };
        }
        if (
          kind === 'camo' &&
          typeof itemId === 'string' &&
          VALID_CAMOS.has(itemId as CamoId)
        ) {
          return {
            ok: true,
            isHighFreq: false,
            msg: {
              type: 'armory_action',
              action: 'unlock_or_equip',
              kind: 'camo',
              itemId: itemId as CamoId,
            },
          };
        }
      }
      return { ok: false, reason: 'Invalid armory_action' };
    }

    case 'quick_action': {
      const action = obj.action;
      if (
        action === 'deploy_drone' ||
        action === 'plant_breach' ||
        action === 'trigger_decoy'
      ) {
        return {
          ok: true,
          isHighFreq: false,
          msg: { type: 'quick_action', action },
        };
      }
      return { ok: false, reason: 'Invalid quick_action' };
    }

    case 'voice_callout': {
      if (typeof obj.text !== 'string') {
        return { ok: false, reason: 'Callout text required' };
      }
      const cleaned = obj.text.trim().slice(0, 110);
      if (!cleaned) {
        return { ok: false, reason: 'Empty callout text' };
      }
      return {
        ok: true,
        isHighFreq: false,
        msg: { type: 'voice_callout', text: cleaned },
      };
    }

    case 'ping_rtt': {
      if (typeof obj.clientTime !== 'number' || !Number.isFinite(obj.clientTime)) {
        return { ok: false, reason: 'Invalid clientTime' };
      }
      const ackTick =
        typeof obj.ackTick === 'number' &&
        Number.isFinite(obj.ackTick) &&
        obj.ackTick >= 0
          ? Math.floor(obj.ackTick)
          : undefined;
      return {
        ok: true,
        isHighFreq: true,
        msg: { type: 'ping_rtt', clientTime: obj.clientTime, ackTick },
      };
    }

    default:
      return { ok: false, reason: `Unsupported message type: ${type || 'none'}` };
  }
}
