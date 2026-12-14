export type Team = 'blue' | 'red';
export type BattleMode = '5v5' | '50v50';
export type RoleType = 'ground' | 'tank' | 'mlrs' | 'jet' | 'radar';
export type SectorId = 'alpha' | 'bravo' | 'charlie';
export type GroundWeapon = 'rifle' | 'stinger' | 'repair';
export type ToolId = 'standard_wrench' | 'heavy_welder' | 'repair_drone' | 'decoy_jammer';
export type HudThemeId = 'phosphor_green' | 'desert_amber';
export type CamoId = 'savanna_tan' | 'night_ops';
export type CameraMode = 'third' | 'first';

export const SECTORS: readonly SectorId[] = ['alpha', 'bravo', 'charlie'] as const;

export const SECTOR_X: Record<SectorId, number> = {
  alpha: -115,
  bravo: 0,
  charlie: 115,
};

export const ARENA_HALF_W = 240;
export const ARENA_HALF_D = 260;
export const BORDER_Z = 0;
export const BLUE_RADAR_Z = -75;
export const RED_RADAR_Z = 75;
export const BLUE_HQ_Z = -215;
export const RED_HQ_Z = 215;
export const PROXIMITY_VOICE_RANGE = 35;

export interface UnitEntity {
  id: string;
  team: Team;
  role: RoleType;
  isPlayer: boolean;
  isRemotePeer: boolean;
  callsign: string;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  yaw: number;
  pitch: number;
  roll: number;
  turretYaw: number;
  hp: number;
  maxHp: number;
  disabledTimer: number;
  targetId: string | null;
  fireCooldown: number;
  secondaryCooldown: number;
  flareCooldown: number;
  lockedBySam: number;
  respawnTimer: number;
  sector: SectorId;
  spawnSlot: number;
  speed: number;
  alive: boolean;
}

export interface RadarStation {
  id: string;
  team: Team;
  sector: SectorId;
  x: number;
  z: number;
  hp: number;
  maxHp: number;
  online: boolean;
}

export interface BorderGate {
  id: string;
  sector: SectorId;
  x: number;
  z: number;
  hp: number;
  maxHp: number;
  breached: boolean;
  breachedBy: Team | null;
  captureProgress: number;
}

export interface MainHQ {
  team: Team;
  x: number;
  z: number;
  hp: number;
  maxHp: number;
}

export interface SupplyCrate {
  id: string;
  x: number;
  z: number;
  active: boolean;
  respawnTimer: number;
}

export type ProjectileKind = 'bullet' | 'shell' | 'rocket' | 'sam' | 'a2a' | 'bomb' | 'cruise';

export interface Projectile {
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
  damage: number;
  splashRadius: number;
}

export interface DecoyBlip {
  id: string;
  team: Team;
  x: number;
  z: number;
  ttl: number;
}

export interface RadarPing {
  id: string;
  team: Team;
  x: number;
  z: number;
  label: string;
  ttl: number;
}

export interface ExplosionEffect {
  id: string;
  x: number;
  y: number;
  z: number;
  radius: number;
  ttl: number;
  maxTtl: number;
  color: number;
}

export interface RepairBeamEffect {
  x1: number;
  y1: number;
  z1: number;
  x2: number;
  y2: number;
  z2: number;
  ttl: number;
}

export interface CommsMessage {
  id: string;
  sender: string;
  role: RoleType;
  text: string;
  kind: 'proximity' | 'radio' | 'jammed' | 'alert';
  distanceMeters: number;
  timestamp: number;
}

export interface ArmoryState {
  equippedTool: ToolId;
  equippedHudTheme: HudThemeId;
  equippedCamo: CamoId;
  unlockedTools: ToolId[];
  unlockedThemes: HudThemeId[];
  unlockedCamos: CamoId[];
  sandboxUnlocked: boolean;
}

export interface PlayerResources {
  scrapParts: number;
  maxScrapParts: number;
  credits: number;
  kills: number;
  repairsDone: number;
  breachesDone: number;
  droneActiveTimer: number;
  decoyActiveTimer: number;
  decoyCooldown: number;
}

export interface MatchState {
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
  playerTeam: Team;
  playerRole: RoleType;
  groundWeapon: GroundWeapon;
  cameraMode: CameraMode;
  playerLockWarning: number;
}

export interface ControlInput {
  moveX: number; // -1 left .. +1 right
  moveY: number; // -1 back .. +1 forward
  aimDeltaYaw: number;
  aimDeltaPitch: number;
  firingPrimary: boolean;
  firingSecondary: boolean;
  repairPressed: boolean;
  breachPressed: boolean;
  flarePressed: boolean;
  sprint: boolean;
}

export interface RemotePeerSnapshot {
  id: string;
  callsign: string;
  team: Team;
  role: RoleType;
  x: number;
  y: number;
  z: number;
  yaw: number;
  pitch: number;
  hp: number;
}
