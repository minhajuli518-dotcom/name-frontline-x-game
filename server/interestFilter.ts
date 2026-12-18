import type {
  WireProjectileSnapshot,
  WireUnitSnapshot,
} from '../src/net/protocol.ts';
import { dist2D, round2 } from '../src/sim/sharedPhysics.ts';
import {
  PROXIMITY_VOICE_RANGE,
  SECTORS,
  type BattleMode,
  type DecoyBlip,
  type Projectile,
  type RadarPing,
  type RadarStation,
  type RoleType,
  type SectorId,
  type Team,
  type UnitEntity,
} from '../src/types.ts';

export interface ViewerInterestContext {
  viewerPlayerId: string;
  viewerTeam: Team;
  viewerRole: RoleType;
  viewerUnit: UnitEntity | null;
  mode: BattleMode;
  reconActive: boolean;
  reconSector: SectorId;
}

export interface FilteredWorldEntities {
  units: WireUnitSnapshot[];
  projectiles: WireProjectileSnapshot[];
  pings: RadarPing[];
  decoys: DecoyBlip[];
  cullingActive: boolean;
  totalFieldUnits: number;
}

function serializeUnit(u: UnitEntity): WireUnitSnapshot {
  return {
    id: u.id,
    team: u.team,
    role: u.role,
    ownerPlayerId: u.ownerPlayerId ?? null,
    callsign: u.callsign,
    x: round2(u.x),
    y: round2(u.y),
    z: round2(u.z),
    yaw: round2(u.yaw),
    pitch: round2(u.pitch),
    roll: round2(u.roll),
    turretYaw: round2(u.turretYaw),
    hp: Math.round(u.hp),
    maxHp: u.maxHp,
    disabledTimer: round2(u.disabledTimer),
    lockedBySam: round2(u.lockedBySam),
    respawnTimer: round2(u.respawnTimer),
    sector: u.sector,
    speed: round2(u.speed),
    alive: u.alive,
  };
}

function serializeProjectile(p: Projectile): WireProjectileSnapshot {
  return {
    id: p.id,
    kind: p.kind,
    team: p.team,
    ownerId: p.ownerId,
    x: round2(p.x),
    y: round2(p.y),
    z: round2(p.z),
    vx: round2(p.vx),
    vy: round2(p.vy),
    vz: round2(p.vz),
    gravity: p.gravity,
    targetId: p.targetId,
    ttl: round2(p.ttl),
    splashRadius: p.splashRadius,
  };
}

/**
 * Computes per-recipient world replication applying:
 * 1. Server-enforced Radar Fog-of-War (offline friendly sector radars hide deep-sector enemies on the wire).
 * 2. 50v50 Spatial Interest Culling for distant ground units & high-volume projectiles.
 * 3. Team-private tactical pings.
 */
export function filterWorldForViewer(
  ctx: ViewerInterestContext,
  units: readonly UnitEntity[],
  radars: readonly RadarStation[],
  projectiles: readonly Projectile[],
  pings: readonly RadarPing[],
  decoys: readonly DecoyBlip[],
): FilteredWorldEntities {
  const { viewerTeam, viewerRole, viewerUnit, mode, reconActive, reconSector } = ctx;

  const sectorCovered: Record<SectorId, boolean> = {
    alpha: false,
    bravo: false,
    charlie: false,
  };

  for (const sector of SECTORS) {
    const station = radars.find((r) => r.team === viewerTeam && r.sector === sector);
    const radarOnline = station ? station.online : false;
    const reconOnline = reconActive && reconSector === sector;
    sectorCovered[sector] = radarOnline || reconOnline;
  }

  const viewerRadioClear =
    viewerRole === 'radar' ||
    !viewerUnit ||
    sectorCovered[viewerUnit.sector];

  const friendlyFieldUnits = units.filter(
    (u) => u.alive && u.team === viewerTeam && u.role !== 'radar',
  );

  const replicatedUnits: WireUnitSnapshot[] = [];
  let totalFieldUnits = 0;

  for (const u of units) {
    const isOwnUnit = viewerUnit !== null && u.id === viewerUnit.id;
    if (u.role !== 'radar') {
      totalFieldUnits += 1;
    }

    // Always replicate the viewer's own unit (even while dead/respawning or in radar role)
    if (isOwnUnit) {
      replicatedUnits.push(serializeUnit(u));
      continue;
    }

    // Non-field radar commander anchors do not render 3D avatars
    if (u.role === 'radar' || !u.alive) {
      continue;
    }

    if (u.team === viewerTeam) {
      // Friendly units: full map for Radar/Jet or 5v5/20v20; 260m spatial bubble for 50v50 ground/armor
      if (
        mode === '50v50' &&
        viewerRole !== 'radar' &&
        viewerRole !== 'jet' &&
        u.role !== 'jet' &&
        viewerUnit
      ) {
        if (dist2D(viewerUnit.x, viewerUnit.z, u.x, u.z) > 260) {
          continue;
        }
      }
      replicatedUnits.push(serializeUnit(u));
      continue;
    }

    // --- ENEMY UNIT: SERVER-ENFORCED RADAR FOG-OF-WAR & INTEREST MANAGEMENT ---
    let visible = false;

    // 1. Direct line-of-sight bubble around viewer's active combat unit
    if (viewerUnit && viewerUnit.alive && viewerRole !== 'radar') {
      const losRadius = viewerRole === 'jet' || u.role === 'jet' ? 210 : 120;
      if (dist2D(viewerUnit.x, viewerUnit.z, u.x, u.z) <= losRadius) {
        visible = true;
      }
    }

    // 2. Border defense perimeter sensors: enemies crossing onto or within 18m of friendly territory
    if (!visible) {
      const nearOrInsideFriendlySide =
        viewerTeam === 'blue' ? u.z <= 18 : u.z >= -18;
      if (nearOrInsideFriendlySide) {
        visible = true;
      }
    }

    // 3. Active Friendly Forward Radar Station or Recon Drone covering enemy's sector
    if (!visible && sectorCovered[u.sector]) {
      if (
        viewerRole === 'radar' ||
        viewerRole === 'jet' ||
        u.role === 'jet' ||
        mode !== '50v50' ||
        !viewerUnit
      ) {
        visible = true;
      } else if (dist2D(viewerUnit.x, viewerUnit.z, u.x, u.z) <= 230) {
        // 50v50 spatial interest radius for radar-spotted distant ground troops
        visible = true;
      }
    }

    // 4. Forward squad spotter sharing contact over clear radio or 35m proximity voice
    if (!visible) {
      for (const ally of friendlyFieldUnits) {
        const spotRadius = ally.role === 'jet' ? 140 : 68;
        if (dist2D(ally.x, ally.z, u.x, u.z) <= spotRadius) {
          const nearViewer =
            viewerUnit !== null &&
            dist2D(viewerUnit.x, viewerUnit.z, ally.x, ally.z) <= PROXIMITY_VOICE_RANGE;
          const allyRadioClear = sectorCovered[ally.sector] && viewerRadioClear;
          if (nearViewer || allyRadioClear || viewerRole === 'radar') {
            visible = true;
            break;
          }
        }
      }
    }

    if (visible) {
      replicatedUnits.push(serializeUnit(u));
    }
  }

  // Projectiles spatial culling
  const replicatedProjectiles: WireProjectileSnapshot[] = [];
  for (const p of projectiles) {
    const isStrategicAir =
      p.kind === 'sam' || p.kind === 'cruise' || p.kind === 'a2a';
    const involvesViewer =
      viewerUnit !== null &&
      (p.ownerId === viewerUnit.id || p.targetId === viewerUnit.id);

    if (
      isStrategicAir ||
      involvesViewer ||
      viewerRole === 'radar' ||
      mode === '5v5' ||
      !viewerUnit
    ) {
      replicatedProjectiles.push(serializeProjectile(p));
      continue;
    }

    if (dist2D(viewerUnit.x, viewerUnit.z, p.x, p.z) <= 195) {
      replicatedProjectiles.push(serializeProjectile(p));
    }
  }

  // Team-private tactical pings
  const teamPings = pings.filter((ping) => ping.team === viewerTeam);

  return {
    units: replicatedUnits,
    projectiles: replicatedProjectiles,
    pings: teamPings,
    decoys: [...decoys],
    cullingActive: replicatedUnits.length < totalFieldUnits,
    totalFieldUnits,
  };
}
