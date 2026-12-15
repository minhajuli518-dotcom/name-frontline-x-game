import { SoundEngine } from '../audio/soundEngine.ts';
import { MultiplayerClient } from '../net/multiplayerClient.ts';
import {
  ARENA_HALF_D,
  ARENA_HALF_W,
  BLUE_HQ_Z,
  BLUE_RADAR_Z,
  BORDER_Z,
  PROXIMITY_VOICE_RANGE,
  RED_HQ_Z,
  RED_RADAR_Z,
  SECTOR_X,
  SECTORS,
  type ArmoryState,
  type BattleMode,
  type BorderGate,
  type CameraMode,
  type CommsMessage,
  type ControlInput,
  type DecoyBlip,
  type ExplosionEffect,
  type GroundWeapon,
  type MainHQ,
  type MatchState,
  type PlayerResources,
  type Projectile,
  type RadarPing,
  type RadarStation,
  type RepairBeamEffect,
  type RoleType,
  type SectorId,
  type SupplyCrate,
  type Team,
  type UnitEntity,
} from '../types.ts';

interface RoleQuotas {
  radar: number;
  jet: number;
  tank: number;
  mlrs: number;
  ground: number;
}

const MODE_QUOTAS: Record<BattleMode, RoleQuotas> = {
  '5v5': { radar: 1, jet: 1, tank: 1, mlrs: 1, ground: 1 },
  '50v50': { radar: 2, jet: 8, tank: 8, mlrs: 4, ground: 28 },
};

const MAX_HP_BY_ROLE: Record<RoleType, number> = {
  ground: 140,
  tank: 620,
  mlrs: 440,
  jet: 320,
  radar: 1000,
};

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function dist2D(ax: number, az: number, bx: number, bz: number): number {
  return Math.hypot(bx - ax, bz - az);
}

function dist3D(
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
): number {
  return Math.hypot(bx - ax, by - ay, bz - az);
}

export function sectorFromX(x: number): SectorId {
  if (x < -58) return 'alpha';
  if (x > 58) return 'charlie';
  return 'bravo';
}

export class BattleSimulation {
  readonly sound: SoundEngine;
  readonly net: MultiplayerClient;

  match: MatchState;
  armory: ArmoryState;
  resources: PlayerResources;

  units: UnitEntity[] = [];
  radars: RadarStation[] = [];
  gates: BorderGate[] = [];
  hqs: Record<Team, MainHQ>;
  crates: SupplyCrate[] = [];
  projectiles: Projectile[] = [];
  explosions: ExplosionEffect[] = [];
  pings: RadarPing[] = [];
  decoys: DecoyBlip[] = [];
  comms: CommsMessage[] = [];
  repairBeam: RepairBeamEffect | null = null;

  timeNow = 0;
  private idCounter = 1;
  private ambientCommsTimer = 2.5;
  private gateWarnCooldown = 0;
  private radarAlertCooldown = 0;
  private droneWeldCooldown = 0;

  constructor(sound: SoundEngine, net: MultiplayerClient) {
    this.sound = sound;
    this.net = net;

    this.armory = {
      equippedTool: 'standard_wrench',
      equippedHudTheme: 'phosphor_green',
      equippedCamo: 'savanna_tan',
      unlockedTools: ['standard_wrench'],
      unlockedThemes: ['phosphor_green'],
      unlockedCamos: ['savanna_tan'],
      sandboxUnlocked: false,
    };

    this.resources = {
      scrapParts: 140,
      maxScrapParts: 200,
      credits: 450,
      kills: 0,
      repairsDone: 0,
      breachesDone: 0,
      droneActiveTimer: 0,
      decoyActiveTimer: 0,
      decoyCooldown: 0,
    };

    this.hqs = {
      blue: { team: 'blue', x: 0, z: BLUE_HQ_Z, hp: 4500, maxHp: 4500 },
      red: { team: 'red', x: 0, z: RED_HQ_Z, hp: 4500, maxHp: 4500 },
    };

    this.match = this.createInitialMatchState('5v5', 'ground');
    this.setupMatch('5v5', 'ground', false);
  }

  private createInitialMatchState(mode: BattleMode, role: RoleType): MatchState {
    return {
      mode,
      started: false,
      ended: false,
      winner: null,
      winReason: '',
      timeRemaining: mode === '5v5' ? 600 : 1080,
      phase: 1,
      blueScore: 0,
      redScore: 0,
      reconDroneTimer: 0,
      reconSector: 'bravo',
      samCooldown: 0,
      cruiseCooldown: 0,
      playerTeam: this.net.getAssignedTeam(),
      playerRole: role,
      groundWeapon: 'rifle',
      cameraMode: 'third',
      playerLockWarning: 0,
    };
  }

  setupMatch(mode: BattleMode, role: RoleType, started: boolean): void {
    const pTeam = this.net.getAssignedTeam();
    this.match = this.createInitialMatchState(mode, role);
    this.match.playerTeam = pTeam;
    this.match.started = started;
    this.units = [];
    this.projectiles = [];
    this.explosions = [];
    this.pings = [];
    this.decoys = [];
    this.comms = [];
    this.repairBeam = null;

    this.resources.scrapParts = 160;
    this.resources.kills = 0;
    this.resources.repairsDone = 0;
    this.resources.breachesDone = 0;
    this.resources.droneActiveTimer = 0;
    this.resources.decoyActiveTimer = 0;
    this.resources.decoyCooldown = 0;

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

    this.crates = [];
    const crateCoords: Array<[number, number]> = [
      [-115, -52],
      [0, -52],
      [115, -52],
      [-55, -24],
      [55, -24],
      [-115, 52],
      [0, 52],
      [115, 52],
    ];
    crateCoords.forEach(([cx, cz], idx) => {
      this.crates.push({
        id: `crate-${idx}`,
        x: cx,
        z: cz,
        active: true,
        respawnTimer: 0,
      });
    });

    this.spawnTeamRoster('blue', mode, pTeam === 'blue' ? role : null);
    this.spawnTeamRoster('red', mode, pTeam === 'red' ? role : null);

    if (started) {
      const enemyName = pTeam === 'blue' ? 'Red' : 'Blue';
      this.pushComms(
        'OVERWATCH-HQ',
        'radar',
        `Phase 1 active (${mode.toUpperCase()}): Blind ${enemyName} Forward Radars, then breach Border Gates!`,
        'radio',
        120,
      );
    }
  }

  private spawnTeamRoster(team: Team, mode: BattleMode, playerRole: RoleType | null): void {
    const quotas = { ...MODE_QUOTAS[mode] };
    if (playerRole) {
      quotas[playerRole] = Math.max(0, quotas[playerRole] - 1);
      const playerSlot = playerRole === 'radar' ? 0 : 1;
      this.units.push(this.createUnit(team, playerRole, true, playerSlot, 1));
    }

    let fieldSlot = 0;
    const rolesOrder: RoleType[] = ['radar', 'jet', 'tank', 'mlrs', 'ground'];
    for (const role of rolesOrder) {
      for (let i = 0; i < quotas[role]; i++) {
        const slotIndex = role === 'radar' ? i : fieldSlot++;
        this.units.push(this.createUnit(team, role, false, slotIndex, i + 1));
      }
    }
  }

  private createUnit(
    team: Team,
    role: RoleType,
    isPlayer: boolean,
    slotIndex: number,
    callsignNum = slotIndex + 1,
  ): UnitEntity {
    const sector = SECTORS[slotIndex % SECTORS.length];
    const dir = team === 'blue' ? 1 : -1;
    const laneJitter = ((slotIndex % 5) - 2) * 14;
    let x = SECTOR_X[sector] + laneJitter;
    let y = 0;
    let z = team === 'blue' ? -135 : 135;

    if (role === 'ground') {
      z = team === 'blue' ? -95 - (slotIndex % 4) * 12 : 95 + (slotIndex % 4) * 12;
      if (isPlayer) {
        x = -12;
        z = team === 'blue' ? -58 : 58;
      }
    } else if (role === 'tank') {
      z = team === 'blue' ? -118 - (slotIndex % 3) * 14 : 118 + (slotIndex % 3) * 14;
      if (isPlayer) {
        x = 6;
        z = team === 'blue' ? -84 : 84;
      }
    } else if (role === 'mlrs') {
      z = team === 'blue' ? -145 : 145;
      if (isPlayer) {
        x = -24;
        z = team === 'blue' ? -112 : 112;
      }
    } else if (role === 'jet') {
      y = 42 + (slotIndex % 4) * 6;
      z = team === 'blue' ? -175 : 175;
      if (isPlayer) {
        x = 0;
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
    const callsign = isPlayer
      ? this.net.getCallsign()
      : `${prefix}-${roleTag}-${String(callsignNum).padStart(2, '0')}`;

    return {
      id: isPlayer ? 'player-unit' : `ai-${team}-${role}-${this.idCounter++}`,
      team,
      role,
      isPlayer,
      isRemotePeer: false,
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
      fireCooldown: Math.random() * 0.6,
      secondaryCooldown: Math.random() * 1.2,
      flareCooldown: 0,
      lockedBySam: 0,
      respawnTimer: 0,
      sector,
      spawnSlot: slotIndex,
      speed: role === 'jet' ? 40 : 0,
      alive: true,
    };
  }

  getPlayerUnit(): UnitEntity | null {
    return this.units.find((u) => u.isPlayer) ?? null;
  }

  switchPlayerRole(newRole: RoleType): void {
    const oldRole = this.match.playerRole;
    if (oldRole === newRole) return;
    this.match.playerRole = newRole;
    const pTeam = this.match.playerTeam;

    const existing = this.getPlayerUnit();
    const spawn = this.createUnit(pTeam, newRole, true, newRole === 'radar' ? 0 : 1, 1);
    if (existing) {
      Object.assign(existing, spawn);
    } else {
      this.units.unshift(spawn);
    }

    // Rebalance one friendly AI slot between oldRole and newRole so roster counts remain faithful
    const aiFromNew = this.units.find(
      (u) => !u.isPlayer && !u.isRemotePeer && u.team === pTeam && u.role === newRole,
    );
    if (aiFromNew) {
      const replacement = this.createUnit(pTeam, oldRole, false, aiFromNew.spawnSlot, this.idCounter);
      Object.assign(aiFromNew, replacement);
    }

    this.pushComms(
      'COMMAND',
      'radar',
      `Redeployed as ${this.describeRole(newRole)}.`,
      'alert',
      0,
    );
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

  setGroundWeapon(weapon: GroundWeapon): void {
    this.match.groundWeapon = weapon;
  }

  toggleCameraMode(): CameraMode {
    this.match.cameraMode = this.match.cameraMode === 'third' ? 'first' : 'third';
    return this.match.cameraMode;
  }

  step(dt: number, input: ControlInput): void {
    const clampedDt = Math.min(0.05, Math.max(0.001, dt));
    this.timeNow += clampedDt;
    this.gateWarnCooldown = Math.max(0, this.gateWarnCooldown - clampedDt);
    this.radarAlertCooldown = Math.max(0, this.radarAlertCooldown - clampedDt);
    this.droneWeldCooldown = Math.max(0, this.droneWeldCooldown - clampedDt);

    this.syncRemotePeers();
    this.drainNetworkEvents();

    if (this.net.isConnected() && this.net.getAssignedTeam() !== this.match.playerTeam) {
      this.setupMatch(this.match.mode, this.match.playerRole, this.match.started);
      return;
    }

    if (!this.match.started || this.match.ended) {
      return;
    }

    this.match.timeRemaining = Math.max(0, this.match.timeRemaining - clampedDt);
    this.match.samCooldown = Math.max(0, this.match.samCooldown - clampedDt);
    this.match.cruiseCooldown = Math.max(0, this.match.cruiseCooldown - clampedDt);
    this.match.reconDroneTimer = Math.max(0, this.match.reconDroneTimer - clampedDt);
    this.resources.droneActiveTimer = Math.max(0, this.resources.droneActiveTimer - clampedDt);
    this.resources.decoyActiveTimer = Math.max(0, this.resources.decoyActiveTimer - clampedDt);
    this.resources.decoyCooldown = Math.max(0, this.resources.decoyCooldown - clampedDt);

    if (this.repairBeam) {
      this.repairBeam.ttl -= clampedDt;
      if (this.repairBeam.ttl <= 0) {
        this.repairBeam = null;
      }
    }

    // Passive scrap trickle at friendly HQ/depots + crate pickups
    this.updateCrates(clampedDt);

    // Update all units (player + AI)
    const player = this.getPlayerUnit();
    for (const unit of this.units) {
      if (unit.isRemotePeer) continue;
      unit.fireCooldown = Math.max(0, unit.fireCooldown - clampedDt);
      unit.secondaryCooldown = Math.max(0, unit.secondaryCooldown - clampedDt);
      unit.flareCooldown = Math.max(0, unit.flareCooldown - clampedDt);
      unit.lockedBySam = Math.max(0, unit.lockedBySam - clampedDt);

      if (!unit.alive) {
        unit.respawnTimer -= clampedDt;
        if (unit.respawnTimer <= 0) {
          this.respawnUnit(unit);
        }
        continue;
      }

      if (unit.disabledTimer > 0) {
        unit.disabledTimer = Math.max(0, unit.disabledTimer - clampedDt);
      }

      if (unit.isPlayer) {
        this.updatePlayerUnit(unit, clampedDt, input);
      } else {
        this.updateAIUnit(unit, clampedDt);
      }
    }

    // Autonomous Repair Drone passive welding
    if (this.resources.droneActiveTimer > 0 && player && player.alive && player.role === 'ground') {
      if (this.droneWeldCooldown <= 0) {
        const repaired = this.tryRepairNearestFriendly(player, 24, 24, true);
        if (repaired) {
          this.droneWeldCooldown = 0.25;
        }
      }
    }

    this.updateProjectiles(clampedDt);
    this.updateExplosions(clampedDt);
    this.updatePingsAndDecoys(clampedDt);
    this.updateAmbientComms(clampedDt);
    this.evaluateMatchPhaseAndWin();

    if (player && player.alive) {
      this.match.playerLockWarning = player.lockedBySam;
      this.net.sendState({
        role: player.role,
        x: player.x,
        y: player.y,
        z: player.z,
        yaw: player.yaw,
        pitch: player.pitch,
        hp: player.hp,
      });
    } else {
      this.match.playerLockWarning = 0;
    }
  }

  private syncRemotePeers(): void {
    const remotePeers = this.net.getRemotePeers();
    const seen = new Set<string>();
    for (const peer of remotePeers) {
      const id = `peer-${peer.id}`;
      seen.add(id);
      let existing = this.units.find((u) => u.id === id);
      if (!existing) {
        existing = {
          id,
          team: peer.team,
          role: peer.role,
          isPlayer: false,
          isRemotePeer: true,
          callsign: peer.callsign,
          x: peer.x,
          y: peer.y,
          z: peer.z,
          vx: 0,
          vy: 0,
          vz: 0,
          yaw: peer.yaw,
          pitch: peer.pitch,
          roll: 0,
          turretYaw: peer.yaw,
          hp: peer.hp,
          maxHp: MAX_HP_BY_ROLE[peer.role],
          disabledTimer: 0,
          targetId: null,
          fireCooldown: 0,
          secondaryCooldown: 0,
          flareCooldown: 0,
          lockedBySam: 0,
          respawnTimer: 0,
          sector: sectorFromX(peer.x),
          spawnSlot: 0,
          speed: 0,
          alive: peer.hp > 0,
        };
        this.units.push(existing);
      } else {
        existing.team = peer.team;
        existing.role = peer.role;
        existing.x = peer.x;
        existing.y = peer.y;
        existing.z = peer.z;
        existing.yaw = peer.yaw;
        existing.pitch = peer.pitch;
        existing.turretYaw = peer.yaw;
        existing.hp = peer.hp;
        existing.alive = peer.hp > 0;
        existing.sector = sectorFromX(peer.x);
      }
    }

    this.units = this.units.filter((u) => !u.isRemotePeer || seen.has(u.id));
  }

  private drainNetworkEvents(): void {
    const events = this.net.drainEvents();
    for (const ev of events) {
      const p = ev.payload ?? {};
      if (ev.type === 'radar_ping') {
        const x = typeof p.x === 'number' ? p.x : 0;
        const z = typeof p.z === 'number' ? p.z : 0;
        const label = typeof p.label === 'string' ? p.label : 'ALLY PING';
        this.pings.push({
          id: `ping-${this.idCounter++}`,
          team: ev.senderTeam ?? this.match.playerTeam,
          x,
          z,
          label,
          ttl: 12,
        });
      } else if (ev.type === 'voice_callout') {
        const text = typeof p.text === 'string' ? p.text : '';
        if (text) {
          this.deliverCommsRespectingRadar(
            ev.senderCallsign ?? 'ALLY',
            'ground',
            text,
            typeof p.x === 'number' ? p.x : 0,
            typeof p.z === 'number' ? p.z : 0,
          );
        }
      }
    }
  }

  private respawnUnit(unit: UnitEntity): void {
    const fresh = this.createUnit(unit.team, unit.role, unit.isPlayer, unit.spawnSlot);
    fresh.id = unit.id;
    fresh.callsign = unit.callsign;
    Object.assign(unit, fresh);
  }

  private updateCrates(dt: number): void {
    const player = this.getPlayerUnit();
    for (const crate of this.crates) {
      if (!crate.active) {
        crate.respawnTimer -= dt;
        if (crate.respawnTimer <= 0) crate.active = true;
        continue;
      }
      if (player && player.alive && player.role !== 'radar') {
        if (dist2D(player.x, player.z, crate.x, crate.z) < 7.5) {
          crate.active = false;
          crate.respawnTimer = 24;
          this.resources.scrapParts = Math.min(
            this.resources.maxScrapParts,
            this.resources.scrapParts + 65,
          );
          player.hp = Math.min(player.maxHp, player.hp + 35);
          this.sound.playRadarPing();
          this.pushComms(
            'SUPPLY',
            'ground',
            'Resupplied +65 Scrap Parts & Field Medkit!',
            'alert',
            0,
          );
        }
      }
    }
  }

  private updatePlayerUnit(unit: UnitEntity, dt: number, input: ControlInput): void {
    if (unit.role === 'radar') {
      return;
    }

    unit.yaw += input.aimDeltaYaw;
    unit.pitch = clamp(unit.pitch + input.aimDeltaPitch, -0.58, 0.62);

    if (unit.role === 'ground') {
      const moveSpeed = input.sprint ? 19.5 : 13.5;
      const sinY = Math.sin(unit.yaw);
      const cosY = Math.cos(unit.yaw);
      const rightX = cosY;
      const rightZ = -sinY;

      const worldX = sinY * input.moveY + rightX * input.moveX;
      const worldZ = cosY * input.moveY + rightZ * input.moveX;
      const mag = Math.hypot(worldX, worldZ);
      if (mag > 0.05) {
        const nx = unit.x + (worldX / mag) * moveSpeed * dt;
        const nz = unit.z + (worldZ / mag) * moveSpeed * dt;
        this.applyBorderAndBounds(unit, nx, nz);
      }
      unit.y = 0;
      unit.turretYaw = unit.yaw;
      unit.sector = sectorFromX(unit.x);

      if (input.firingPrimary && unit.fireCooldown <= 0) {
        if (this.match.groundWeapon === 'rifle') {
          this.fireBullet(unit);
        } else if (this.match.groundWeapon === 'stinger') {
          this.fireGroundStinger(unit);
        } else if (this.match.groundWeapon === 'repair') {
          this.handlePlayerRepairAction(unit, dt);
        }
      }

      if (input.firingSecondary && unit.secondaryCooldown <= 0) {
        this.fireGroundStinger(unit);
      }

      if (input.repairPressed) {
        this.handlePlayerRepairAction(unit, dt);
      }

      if (input.breachPressed) {
        this.tryPlantBreachCharge(unit);
      }

      if (input.flarePressed && this.armory.equippedTool === 'decoy_jammer') {
        this.triggerDecoyJammer(unit);
      }
      return;
    }

    if (unit.role === 'tank' || unit.role === 'mlrs') {
      const disabledFactor = unit.disabledTimer > 0 || unit.hp <= unit.maxHp * 0.25 ? 0.35 : 1;
      const maxDriveSpeed = (unit.role === 'tank' ? 16 : 18) * disabledFactor;
      unit.yaw -= input.moveX * 1.45 * dt;
      unit.turretYaw += input.aimDeltaYaw;

      const sinY = Math.sin(unit.yaw);
      const cosY = Math.cos(unit.yaw);
      const nx = unit.x + sinY * input.moveY * maxDriveSpeed * dt;
      const nz = unit.z + cosY * input.moveY * maxDriveSpeed * dt;
      this.applyBorderAndBounds(unit, nx, nz);
      unit.y = 0;
      unit.sector = sectorFromX(unit.x);

      if (unit.disabledTimer > 0) return;

      if (input.firingPrimary && unit.fireCooldown <= 0) {
        if (unit.role === 'tank') {
          this.fireTankShell(unit);
        } else {
          this.fireMlrsSalvo(unit);
        }
      }
      if (input.firingSecondary && unit.secondaryCooldown <= 0) {
        this.fireBullet(unit);
      }
      return;
    }

    // Strike Fighter Jet
    const targetSpeed = input.moveY > 0.25 ? 58 : input.moveY < -0.25 ? 28 : 42;
    unit.speed += (targetSpeed - unit.speed) * Math.min(1, dt * 3);
    unit.yaw -= input.moveX * 1.65 * dt;
    unit.roll = clamp(-input.moveX * 0.65, -0.75, 0.75);
    unit.pitch = clamp(unit.pitch + input.moveY * 0.35 * dt, -0.52, 0.52);

    const sinY = Math.sin(unit.yaw);
    const cosY = Math.cos(unit.yaw);
    unit.x = clamp(unit.x + sinY * unit.speed * dt, -ARENA_HALF_W + 10, ARENA_HALF_W - 10);
    unit.z = clamp(unit.z + cosY * unit.speed * dt, -ARENA_HALF_D + 10, ARENA_HALF_D - 10);
    unit.y = clamp(unit.y + Math.sin(unit.pitch) * unit.speed * dt, 22, 92);
    unit.sector = sectorFromX(unit.x);

    if (input.firingPrimary && unit.fireCooldown <= 0) {
      this.fireJetMissile(unit);
    }
    if ((input.firingSecondary || input.repairPressed) && unit.secondaryCooldown <= 0) {
      this.dropBunkerBomb(unit);
    }
    if (input.flarePressed && unit.flareCooldown <= 0) {
      this.deployJetFlares(unit);
    }
  }

  private applyBorderAndBounds(unit: UnitEntity, nx: number, nz: number): void {
    const clampedX = clamp(nx, -ARENA_HALF_W + 8, ARENA_HALF_W - 8);
    let clampedZ = clamp(nz, -ARENA_HALF_D + 8, ARENA_HALF_D - 8);

    // Border wall at z = 0 blocks ground/armor units unless passing through a breached gate corridor
    const crossesBorder = (unit.z < -2.6 && clampedZ >= -2.6) || (unit.z > 2.6 && clampedZ <= 2.6);
    if (crossesBorder || Math.abs(clampedZ) < 2.8) {
      const canPass = this.gates.some(
        (g) => g.breached && Math.abs(clampedX - g.x) < 12.5,
      );
      if (!canPass) {
        clampedZ = unit.z < 0 ? -2.8 : 2.8;
      }
    }

    unit.x = clampedX;
    unit.z = clampedZ;
  }

  private updateAIUnit(unit: UnitEntity, dt: number): void {
    if (unit.role === 'radar') {
      this.updateAIRadarCommander(unit);
      return;
    }

    const enemyTeam: Team = unit.team === 'blue' ? 'red' : 'blue';
    const dir = unit.team === 'blue' ? 1 : -1;

    if (unit.role === 'jet') {
      // AI fighter jets patrol, hunt enemy radars (SEAD), and dogfight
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
      unit.x = clamp(unit.x + Math.sin(unit.yaw) * speed * dt, -ARENA_HALF_W + 15, ARENA_HALF_W - 15);
      unit.z = clamp(unit.z + Math.cos(unit.yaw) * speed * dt, -ARENA_HALF_D + 15, ARENA_HALF_D - 15);
      unit.y = 44 + Math.sin(this.timeNow + unit.x * 0.02) * 5;
      unit.sector = sectorFromX(unit.x);

      // AI flares if locked by SAM
      if (unit.lockedBySam > 0.3 && unit.flareCooldown <= 0 && Math.random() < 0.45) {
        this.deployJetFlares(unit);
      }

      if (unit.fireCooldown <= 0) {
        if (enemyJet && dist2D(unit.x, unit.z, enemyJet.x, enemyJet.z) < 135) {
          this.fireJetMissile(unit, enemyJet.id);
          unit.fireCooldown = 3.2;
        } else if (enemyRadar && dist2D(unit.x, unit.z, enemyRadar.x, enemyRadar.z) < 55) {
          this.dropBunkerBomb(unit);
          unit.fireCooldown = 4.2;
        }
      }
      return;
    }

    // Ground AI Engineer repair behavior if friendly radar or tank is damaged
    if (unit.role === 'ground') {
      const damagedRadar = this.radars.find(
        (r) => r.team === unit.team && r.hp < r.maxHp * 0.65 && dist2D(unit.x, unit.z, r.x, r.z) < 75,
      );
      if (damagedRadar) {
        const d = dist2D(unit.x, unit.z, damagedRadar.x, damagedRadar.z);
        if (d > 10) {
          const ay = Math.atan2(damagedRadar.x - unit.x, damagedRadar.z - unit.z);
          unit.yaw = ay;
          this.applyBorderAndBounds(
            unit,
            unit.x + Math.sin(ay) * 11 * dt,
            unit.z + Math.cos(ay) * 11 * dt,
          );
        } else {
          damagedRadar.hp = Math.min(damagedRadar.maxHp, damagedRadar.hp + 26 * dt);
          if (damagedRadar.hp >= 350) damagedRadar.online = true;
        }
        return;
      }
    }

    // Ground/Tank/MLRS advance toward sector gate or breached lane -> enemy HQ
    const sectorGate = this.gates.find((g) => g.sector === unit.sector) ?? this.gates[1];
    const breachedGate = this.gates.find((g) => g.breached);
    const enemyHQ = this.hqs[enemyTeam];

    let goalX = sectorGate.x;
    let goalZ = sectorGate.z - dir * (unit.role === 'mlrs' ? 88 : unit.role === 'tank' ? 22 : 14);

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

    const nearestEnemy = this.findNearestUnit(unit.x, unit.z, enemyTeam, unit.role === 'mlrs' ? 145 : 75);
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
      this.applyBorderAndBounds(
        unit,
        unit.x + Math.sin(desiredYaw) * moveSpeed * dt,
        unit.z + Math.cos(desiredYaw) * moveSpeed * dt,
      );
    }

    if (unit.disabledTimer > 0) return;

    // Combat targeting
    if (nearestEnemy && unit.fireCooldown <= 0) {
      const aimYaw = Math.atan2(nearestEnemy.x - unit.x, nearestEnemy.z - unit.z);
      unit.turretYaw = aimYaw;
      if (unit.role === 'ground') {
        unit.yaw = aimYaw;
        this.fireBullet(unit, nearestEnemy);
        unit.fireCooldown = 0.42;
      } else if (unit.role === 'tank') {
        this.fireTankShell(unit, nearestEnemy);
        unit.fireCooldown = 2.6;
      } else if (unit.role === 'mlrs') {
        this.fireMlrsSalvo(unit, nearestEnemy.x, nearestEnemy.z);
        unit.fireCooldown = 5.4;
      }
      return;
    }

    // Attack Border Gate or Enemy HQ when in range
    if (unit.fireCooldown <= 0) {
      if (!sectorGate.breached && dist2D(unit.x, unit.z, sectorGate.x, sectorGate.z) < 95) {
        const aimYaw = Math.atan2(sectorGate.x - unit.x, sectorGate.z - unit.z);
        unit.turretYaw = aimYaw;
        if (unit.role === 'ground') {
          unit.yaw = aimYaw;
          this.fireBullet(unit);
          unit.fireCooldown = 0.45;
        } else if (unit.role === 'tank') {
          this.fireTankShell(unit);
          unit.fireCooldown = 2.8;
        } else {
          this.fireMlrsSalvo(unit, sectorGate.x, sectorGate.z);
          unit.fireCooldown = 5.5;
        }
      } else if (breachedGate && dist2D(unit.x, unit.z, enemyHQ.x, enemyHQ.z) < 120) {
        const aimYaw = Math.atan2(enemyHQ.x - unit.x, enemyHQ.z - unit.z);
        unit.turretYaw = aimYaw;
        if (unit.role === 'ground') {
          this.fireBullet(unit);
          unit.fireCooldown = 0.45;
        } else if (unit.role === 'tank') {
          this.fireTankShell(unit);
          unit.fireCooldown = 2.6;
        } else {
          this.fireMlrsSalvo(unit, enemyHQ.x, enemyHQ.z);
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
    unit.fireCooldown = this.match.mode === '5v5' ? 6.5 : 4.5;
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

  private fireBullet(unit: UnitEntity, target?: UnitEntity): void {
    unit.fireCooldown = unit.isPlayer ? 0.13 : 0.42;
    const yaw = unit.role === 'ground' ? unit.yaw : unit.turretYaw;
    let pitch = unit.isPlayer ? unit.pitch : 0;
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
      damage: unit.isPlayer ? 24 : 11,
      splashRadius: 0,
    });
    if (unit.isPlayer) this.sound.playRifle();
  }

  private fireGroundStinger(unit: UnitEntity): void {
    unit.secondaryCooldown = 2.4;
    if (this.match.groundWeapon === 'stinger') unit.fireCooldown = 1.6;
    const enemyTeam: Team = unit.team === 'blue' ? 'red' : 'blue';
    // Lock nearest enemy jet or armored vehicle in front cone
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
    if (unit.isPlayer) this.sound.playRocket();
  }

  private fireTankShell(unit: UnitEntity, target?: UnitEntity): void {
    unit.fireCooldown = unit.isPlayer ? 1.25 : 2.6;
    const yaw = unit.turretYaw;
    let pitch = unit.isPlayer ? clamp(unit.pitch, -0.15, 0.35) : 0.04;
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
    if (unit.isPlayer) this.sound.playCannon();
  }

  private fireMlrsSalvo(unit: UnitEntity, targetX?: number, targetZ?: number): void {
    unit.fireCooldown = unit.isPlayer ? 3.8 : 5.4;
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
    if (unit.isPlayer) this.sound.playRocket();
  }

  private fireJetMissile(unit: UnitEntity, explicitTargetId?: string): void {
    unit.fireCooldown = unit.isPlayer ? 1.35 : 3.2;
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
    if (unit.isPlayer) this.sound.playRocket();
  }

  private dropBunkerBomb(unit: UnitEntity): void {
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
    if (unit.isPlayer) this.sound.playCannon();
  }

  private deployJetFlares(unit: UnitEntity): void {
    unit.flareCooldown = 6.5;
    unit.lockedBySam = 0;
    // Break lock on homing SAMs targeting this aircraft
    for (const p of this.projectiles) {
      if (p.kind === 'sam' && p.targetId === unit.id) {
        p.targetId = null;
      }
    }
    this.spawnExplosion(unit.x, unit.y - 2, unit.z, 5.5, 0xfef08a, 0.55);
    if (unit.isPlayer) {
      this.sound.playRadarPing();
      this.pushComms(unit.callsign, 'jet', 'IR Flares deployed — SAM lock broken!', 'alert', 0);
    }
  }

  private handlePlayerRepairAction(player: UnitEntity, dt: number): void {
    if (this.armory.equippedTool === 'repair_drone' && this.resources.droneActiveTimer <= 0) {
      this.resources.droneActiveTimer = 25;
      this.sound.playRadarPing();
      this.pushComms(
        player.callsign,
        'ground',
        'Autonomous Repair Drone launched — auto-welding friendly units within 24m!',
        'alert',
        0,
      );
      return;
    }

    const ratePerSec = this.armory.equippedTool === 'heavy_welder' ? 95 : 55;
    this.tryRepairNearestFriendly(player, 22, ratePerSec * dt, false);
  }

  private tryRepairNearestFriendly(
    engineer: UnitEntity,
    maxRange: number,
    healAmount: number,
    silent: boolean,
  ): boolean {
    if (this.resources.scrapParts <= 1) {
      if (!silent) {
        this.pushComms(
          'ENGINEER',
          'ground',
          'Out of Scrap Parts! Grab a green Supply Crate to repair.',
          'alert',
          0,
        );
      }
      return false;
    }

    // Prioritize damaged friendly Forward Radar Stations, then friendly Tanks/MLRS
    for (const r of this.radars) {
      if (r.team !== engineer.team || r.hp >= r.maxHp) continue;
      if (dist2D(engineer.x, engineer.z, r.x, r.z) <= maxRange) {
        const applied = Math.min(healAmount, r.maxHp - r.hp, this.resources.scrapParts * 4);
        const wasOffline = !r.online;
        r.hp = Math.min(r.maxHp, r.hp + applied);
        this.resources.scrapParts = Math.max(0, this.resources.scrapParts - applied * 0.25);
        this.repairBeam = {
          x1: engineer.x,
          y1: engineer.y + 1.6,
          z1: engineer.z,
          x2: r.x,
          y2: 6.5,
          z2: r.z,
          ttl: 0.22,
        };
        this.sound.playRepairWeld();
        if (wasOffline && r.hp >= 350) {
          r.online = true;
          this.resources.repairsDone++;
          this.resources.credits += 45;
          this.addScore(engineer.team, 120);
          this.pushComms(
            engineer.callsign,
            'ground',
            `Sector ${r.sector.toUpperCase()} Radar Station restored ONLINE!`,
            'radio',
            0,
          );
          this.net.sendEvent('repair_event', { target: r.id });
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
        const applied = Math.min(healAmount, ally.maxHp - ally.hp, this.resources.scrapParts * 4);
        ally.hp = Math.min(ally.maxHp, ally.hp + applied);
        if (ally.hp > ally.maxHp * 0.35) {
          ally.disabledTimer = 0;
        }
        this.resources.scrapParts = Math.max(0, this.resources.scrapParts - applied * 0.25);
        this.repairBeam = {
          x1: engineer.x,
          y1: engineer.y + 1.6,
          z1: engineer.z,
          x2: ally.x,
          y2: 1.8,
          z2: ally.z,
          ttl: 0.22,
        };
        this.sound.playRepairWeld();
        if (ally.hp >= ally.maxHp - 5) {
          this.resources.repairsDone++;
          this.resources.credits += 25;
        }
        return true;
      }
    }

    return false;
  }

  tryPlantBreachCharge(player: UnitEntity): boolean {
    if (!player.alive || player.role !== 'ground') return false;
    for (const gate of this.gates) {
      if (gate.breached) continue;
      const d = dist2D(player.x, player.z, gate.x, gate.z);
      if (d <= 26) {
        if (gate.hp > gate.maxHp * 0.35) {
          this.pushComms(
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
        this.resources.breachesDone++;
        this.resources.credits += 120;
        this.addScore(player.team, 300);
        this.spawnExplosion(gate.x, 4, gate.z, 18, 0xf97316, 1.1);
        this.sound.playExplosion(1.3);
        this.sound.playBreachAlarm();
        this.pushComms(
          player.callsign,
          'ground',
          `DEMOLITION COMPLETE! Border Gate ${gate.sector.toUpperCase()} BREACHED — push enemy HQ!`,
          'radio',
          0,
        );
        return true;
      }
    }
    return false;
  }

  triggerDecoyJammer(player: UnitEntity): void {
    if (this.resources.decoyCooldown > 0) return;
    this.resources.decoyActiveTimer = 12;
    this.resources.decoyCooldown = 20;
    for (let i = 0; i < 3; i++) {
      this.decoys.push({
        id: `decoy-${this.idCounter++}`,
        team: player.team,
        x: clamp(player.x + (i - 1) * 55, -200, 200),
        z: BORDER_Z + (i % 2 === 0 ? -25 : 25),
        ttl: 12,
      });
    }
    this.sound.playRadarPing();
    this.pushComms(
      player.callsign,
      'ground',
      'Decoy Radar Jammer active — 3 phantom aircraft blips projected!',
      'alert',
      0,
    );
  }

  // --- RADAR & SAM COMMANDER ACTIONS ---

  fireSamAt(targetId: string | null): { ok: boolean; reason: string } {
    if (this.match.samCooldown > 0) {
      return { ok: false, reason: 'SAM battery reloading...' };
    }

    const friendlyTeam = this.match.playerTeam;
    const enemyTeam: Team = friendlyTeam === 'blue' ? 'red' : 'blue';
    let target: UnitEntity | null = null;
    if (targetId) {
      target = this.units.find((u) => u.id === targetId && u.alive && u.team === enemyTeam) ?? null;
    }
    if (!target) {
      // Pick closest enemy jet to friendly radar network
      target = this.units.find((u) => u.alive && u.team === enemyTeam && u.role === 'jet') ?? null;
    }
    if (!target) {
      return { ok: false, reason: 'No hostile aircraft currently in airspace.' };
    }

    const sector = sectorFromX(target.x);
    let launcher = this.radars.find(
      (r) => r.team === friendlyTeam && r.sector === sector && r.online,
    );
    if (!launcher) {
      launcher = this.radars.find((r) => r.team === friendlyTeam && r.online);
    }
    if (!launcher) {
      this.sound.playRadioStatic();
      return {
        ok: false,
        reason: 'ALL Forward Radar Stations OFFLINE! Ground Engineers must repair a tower!',
      };
    }

    this.match.samCooldown = 3.0;
    this.launchSamProjectile(friendlyTeam, launcher, target, 'player-radar');
    this.net.sendEvent('sam_launch', { targetId: target.id, sector: launcher.sector });
    this.pushComms(
      'RADAR-CMD',
      'radar',
      `SAM Fox-2 away from Sector ${launcher.sector.toUpperCase()} tracking ${target.callsign}!`,
      'radio',
      0,
    );
    return { ok: true, reason: `SAM launched from ${launcher.sector.toUpperCase()}` };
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
    if (target.isPlayer) {
      this.sound.playMissileWarning();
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
    if (team === this.match.playerTeam) this.sound.playSamLaunch();
  }

  pingLocation(x: number, z: number, label: string): void {
    this.pings.push({
      id: `ping-${this.idCounter++}`,
      team: this.match.playerTeam,
      x,
      z,
      label,
      ttl: 12,
    });
    this.sound.playRadarPing();
    this.net.sendEvent('radar_ping', { x, z, label });
    this.pushComms('RADAR-CMD', 'radar', `Tactical Ping marked: ${label}`, 'radio', 0);
  }

  deployReconDrone(sector: SectorId): void {
    this.match.reconSector = sector;
    this.match.reconDroneTimer = 15;
    this.sound.playRadarPing();
    this.pushComms(
      'RADAR-CMD',
      'radar',
      `High-Altitude Recon Drone sweeping Sector ${sector.toUpperCase()} for 15s!`,
      'radio',
      0,
    );
  }

  launchCruiseStrike(targetX: number, targetZ: number): { ok: boolean; reason: string } {
    if (this.match.cruiseCooldown > 0) {
      return { ok: false, reason: 'Cruise missile battery recharging...' };
    }
    this.match.cruiseCooldown = 14;
    const friendlyTeam = this.match.playerTeam;
    const startX = 0;
    const startY = 38;
    const startZ = friendlyTeam === 'blue' ? BLUE_HQ_Z : RED_HQ_Z;
    const dx = targetX - startX;
    const dy = 2 - startY;
    const dz = targetZ - startZ;
    const d = Math.max(1, Math.hypot(dx, dy, dz));
    const speed = 92;

    this.projectiles.push({
      id: `p-${this.idCounter++}`,
      kind: 'cruise',
      team: friendlyTeam,
      ownerId: 'player-radar',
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
    this.sound.playSamLaunch();
    this.pushComms(
      'RADAR-CMD',
      'radar',
      `Precision Cruise Strike launched toward (${Math.round(targetX)}, ${Math.round(targetZ)})!`,
      'radio',
      0,
    );
    return { ok: true, reason: 'Cruise Strike Away' };
  }

  private updateProjectiles(dt: number): void {
    const remaining: Projectile[] = [];

    for (const p of this.projectiles) {
      p.ttl -= dt;
      if (p.ttl <= 0) continue;

      // Homing guidance for SAM, A2A, and Stinger rockets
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
          if (p.kind === 'sam' && target.isPlayer) {
            target.lockedBySam = Math.max(target.lockedBySam, 0.8);
            this.sound.playMissileWarning();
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

    // 1. Direct unit hit check
    for (const u of this.units) {
      if (!u.alive || u.team !== enemyTeam || u.role === 'radar') continue;
      const hitRadius = u.role === 'ground' ? 2.1 : u.role === 'jet' ? 5.6 : 4.2;
      if (dist3D(p.x, p.y, p.z, u.x, u.y + (u.role === 'jet' ? 0 : 1.5), u.z) <= hitRadius) {
        this.detonateSplash(p, p.x, p.y, p.z, u);
        return true;
      }
    }

    // 2. Forward Radar Station hit
    for (const r of this.radars) {
      if (r.team !== enemyTeam || r.hp <= 0) continue;
      if (dist2D(p.x, p.z, r.x, r.z) <= 8.5 && p.y <= 18) {
        this.detonateSplash(p, p.x, p.y, p.z);
        return true;
      }
    }

    // 3. Border Gate hit
    for (const g of this.gates) {
      if (g.breached) continue;
      if (Math.abs(p.z - g.z) <= 4.8 && Math.abs(p.x - g.x) <= 13 && p.y <= 11.5) {
        this.detonateSplash(p, p.x, p.y, p.z);
        return true;
      }
    }

    // 4. Main HQ hit
    const hq = this.hqs[enemyTeam];
    if (hq.hp > 0 && dist2D(p.x, p.z, hq.x, hq.z) <= 15 && p.y <= 14) {
      this.detonateSplash(p, p.x, p.y, p.z);
      return true;
    }

    return false;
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

    if (p.kind !== 'bullet') {
      this.spawnExplosion(hx, Math.max(0.8, hy), hz, Math.max(3.5, radius * 0.72), 0xf97316, 0.55);
      if (p.ownerId === 'player-unit' || p.ownerId === 'player-radar' || p.splashRadius >= 12) {
        this.sound.playExplosion(p.kind === 'cruise' || p.kind === 'bomb' ? 1.25 : 0.7);
      }
    }

    // Damage enemy units
    for (const u of this.units) {
      if (!u.alive || u.team !== enemyTeam || u.role === 'radar') continue;
      const d =
        u === directUnit
          ? 0
          : dist3D(hx, hy, hz, u.x, u.y + (u.role === 'jet' ? 0 : 1.5), u.z);
      if (d <= radius) {
        const falloff = u === directUnit ? 1 : Math.max(0.3, 1 - d / (radius + 1));
        this.applyUnitDamage(u, p.damage * falloff, p.ownerId);
      }
    }

    // Damage enemy Forward Radar Stations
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
          if (p.ownerId === 'player-unit' || p.ownerId === 'player-radar') {
            this.resources.credits += 75;
          }
          this.pushComms(
            'RADAR-NET',
            'radar',
            `${enemyTeam.toUpperCase()} Sector ${r.sector.toUpperCase()} Radar CRIPPLED — blind spot created!`,
            'radio',
            0,
          );
        }
      }
    }

    // Alert if a friendly Forward Radar Station went offline
    const friendlyTeam = this.match.playerTeam;
    const friendlyLabel = friendlyTeam === 'blue' ? 'Blue' : 'Red';
    for (const r of this.radars) {
      if (r.team === friendlyTeam && !r.online && this.radarAlertCooldown <= 0) {
        this.radarAlertCooldown = 14;
        this.pushComms(
          'RADAR-CMD',
          'radar',
          `WARNING: ${friendlyLabel} Sector ${r.sector.toUpperCase()} Radar OFFLINE! Engineers needed for repair!`,
          'alert',
          0,
        );
      }
    }

    // Damage Border Gates (Enforce 30% armor floor unless Ground/close Tank!)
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
          if (p.ownerId === 'player-unit' && this.gateWarnCooldown <= 0) {
            this.gateWarnCooldown = 4.5;
            this.pushComms(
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
          if (p.ownerId === 'player-unit') {
            this.resources.breachesDone++;
            this.resources.credits += 120;
          }
          this.spawnExplosion(g.x, 4, g.z, 18, 0xf97316, 1.1);
          this.sound.playBreachAlarm();
          this.pushComms(
            'FRONTLINE',
            'ground',
            `BORDER GATE ${g.sector.toUpperCase()} BREACHED by ${p.team.toUpperCase()}! Armor advancing to HQ!`,
            'radio',
            0,
          );
        }
      }
    }

    // Damage Main Control Center HQ (85% shield until any Border Gate is breached)
    const hq = this.hqs[enemyTeam];
    if (hq.hp > 0 && dist2D(hx, hz, hq.x, hq.z) <= radius + 15) {
      const anyGateBreached = this.gates.some((g) => g.breached);
      const mult = anyGateBreached ? 1.0 : 0.15;
      hq.hp = Math.max(0, hq.hp - p.damage * mult);
    }
  }

  private applyUnitDamage(unit: UnitEntity, dmg: number, ownerId: string): void {
    unit.hp = Math.max(0, unit.hp - dmg);
    if ((unit.role === 'tank' || unit.role === 'mlrs') && unit.hp > 0 && unit.hp <= unit.maxHp * 0.25) {
      unit.disabledTimer = Math.max(unit.disabledTimer, 6);
    }
    if (unit.hp <= 0) {
      unit.alive = false;
      unit.respawnTimer = unit.isPlayer ? 4.5 : 8.5;
      this.spawnExplosion(unit.x, unit.y + 1.5, unit.z, unit.role === 'ground' ? 3.5 : 8.5, 0xef4444, 0.75);
      const killerTeam: Team = unit.team === 'blue' ? 'red' : 'blue';
      this.addScore(killerTeam, unit.role === 'ground' ? 30 : 85);
      if (ownerId === 'player-unit' || ownerId === 'player-radar') {
        this.resources.kills++;
        this.resources.credits += unit.role === 'ground' ? 30 : 65;
      }
      if (unit.isPlayer) {
        this.pushComms('HQ-MEDEVAC', 'ground', 'Unit destroyed — respawning in 4s...', 'alert', 0);
      }
    }
  }

  private addScore(team: Team, pts: number): void {
    if (team === 'blue') this.match.blueScore += pts;
    else this.match.redScore += pts;
  }

  private spawnExplosion(
    x: number,
    y: number,
    z: number,
    radius: number,
    color: number,
    ttl: number,
  ): void {
    this.explosions.push({
      id: `exp-${this.idCounter++}`,
      x,
      y,
      z,
      radius,
      ttl,
      maxTtl: ttl,
      color,
    });
  }

  private updateExplosions(dt: number): void {
    this.explosions = this.explosions.filter((e) => {
      e.ttl -= dt;
      return e.ttl > 0;
    });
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
    this.ambientCommsTimer = 6.2;

    const player = this.getPlayerUnit();
    if (!player) return;

    const friendlyTeam = this.match.playerTeam;
    // Proximity voice from nearest friendly teammate within 35m
    const nearbyAlly = this.units.find(
      (u) =>
        u.alive &&
        !u.isPlayer &&
        u.team === friendlyTeam &&
        u.role !== 'radar' &&
        dist2D(player.x, player.z, u.x, u.z) <= PROXIMITY_VOICE_RANGE,
    );
    if (nearbyAlly) {
      const distM = Math.round(dist2D(player.x, player.z, nearbyAlly.x, nearbyAlly.z));
      const lines = [
        'Covering your flank — keep pushing!',
        'Watch the ridge line, enemy armor spotted ahead!',
        'Need cover while I prep anti-tank rockets!',
        'Hold formation near the trench — moving up!',
      ];
      const text = lines[Math.floor(Math.random() * lines.length)];
      this.pushComms(nearbyAlly.callsign, nearbyAlly.role, text, 'proximity', distM);
      return;
    }

    // Long-range sector radio check
    const sector = sectorFromX(player.x);
    const localRadar = this.radars.find((r) => r.team === friendlyTeam && r.sector === sector);
    if (localRadar && !localRadar.online) {
      const teamLabel = friendlyTeam === 'blue' ? 'Blue' : 'Red';
      this.pushComms(
        'RADAR-NET',
        'radar',
        `[STATIC — ${teamLabel} Sector ${sector.toUpperCase()} Radar OFFLINE — Radio jammed]`,
        'jammed',
        0,
      );
    }
  }

  sendQuickCallout(text: string): void {
    const player = this.getPlayerUnit();
    const px = player?.x ?? 0;
    const pz = player?.z ?? (this.match.playerTeam === 'blue' ? -100 : 100);
    this.deliverCommsRespectingRadar(
      this.net.getCallsign(),
      this.match.playerRole,
      text,
      px,
      pz,
    );
    this.net.sendEvent('voice_callout', { text, x: px, z: pz });
  }

  private deliverCommsRespectingRadar(
    sender: string,
    role: RoleType,
    text: string,
    senderX: number,
    senderZ: number,
  ): void {
    const player = this.getPlayerUnit();
    if (!player) {
      this.pushComms(sender, role, text, 'radio', 0);
      return;
    }

    const d = Math.round(dist2D(player.x, player.z, senderX, senderZ));
    if (d <= PROXIMITY_VOICE_RANGE) {
      this.pushComms(sender, role, text, 'proximity', d);
      return;
    }

    const playerSector = sectorFromX(player.x);
    const station = this.radars.find(
      (r) => r.team === this.match.playerTeam && r.sector === playerSector,
    );
    if (station && !station.online && this.match.playerRole !== 'radar') {
      this.sound.playRadioStatic();
      this.pushComms(
        sender,
        role,
        `[STATIC — Sector ${playerSector.toUpperCase()} Radar Offline]`,
        'jammed',
        d,
      );
      return;
    }
    this.pushComms(sender, role, text, 'radio', d);
  }

  pushComms(
    sender: string,
    role: RoleType,
    text: string,
    kind: CommsMessage['kind'],
    distanceMeters: number,
  ): void {
    this.comms.unshift({
      id: `c-${this.idCounter++}`,
      sender,
      role,
      text,
      kind,
      distanceMeters,
      timestamp: this.timeNow,
    });
    if (this.comms.length > 6) {
      this.comms.length = 6;
    }
  }

  getNearbyAllyCount(): number {
    const player = this.getPlayerUnit();
    if (!player || !player.alive || player.role === 'radar') return 0;
    const friendlyTeam = this.match.playerTeam;
    let count = 0;
    for (const u of this.units) {
      if (!u.alive || u.isPlayer || u.team !== friendlyTeam || u.role === 'radar') continue;
      if (dist2D(player.x, player.z, u.x, u.z) <= PROXIMITY_VOICE_RANGE) count++;
    }
    return count;
  }

  isPlayerSectorRadioOnline(): boolean {
    if (this.match.playerRole === 'radar') return true;
    const player = this.getPlayerUnit();
    if (!player) return true;
    const sector = sectorFromX(player.x);
    const station = this.radars.find(
      (r) => r.team === this.match.playerTeam && r.sector === sector,
    );
    return station ? station.online : true;
  }

  private evaluateMatchPhaseAndWin(): void {
    const enemyTeam: Team = this.match.playerTeam === 'blue' ? 'red' : 'blue';
    const anyGateBreached = this.gates.some((g) => g.breached);
    const anyEnemyRadarDown = this.radars.some((r) => r.team === enemyTeam && !r.online);
    const anyGateSoftened = this.gates.some((g) => g.hp < g.maxHp * 0.75);

    if (anyGateBreached) {
      this.match.phase = 3;
    } else if (anyEnemyRadarDown || anyGateSoftened) {
      this.match.phase = 2;
    } else {
      this.match.phase = 1;
    }

    if (this.hqs.red.hp <= 0) {
      this.match.ended = true;
      this.match.winner = 'blue';
      this.match.winReason = 'Blue Coalition breached the border and destroyed Red Main Control Center HQ!';
      return;
    }
    if (this.hqs.blue.hp <= 0) {
      this.match.ended = true;
      this.match.winner = 'red';
      this.match.winReason = 'Red Iron Guard broke through and destroyed Blue Main Control Center HQ!';
      return;
    }

    if (this.match.timeRemaining <= 0) {
      this.match.ended = true;
      const blueBreaches = this.gates.filter((g) => g.breached && g.breachedBy === 'blue').length;
      const redBreaches = this.gates.filter((g) => g.breached && g.breachedBy === 'red').length;

      if (blueBreaches !== redBreaches) {
        this.match.winner = blueBreaches > redBreaches ? 'blue' : 'red';
        const winnerName = this.match.winner === 'blue' ? 'Blue Coalition' : 'Red Iron Guard';
        this.match.winReason = `Match timer expired — ${winnerName} breached more Border Gates (${blueBreaches} vs ${redBreaches})!`;
        return;
      }

      const blueDom =
        this.match.blueScore +
        this.hqs.blue.hp * 0.25 +
        this.radars.filter((r) => r.team === 'blue' && r.online).length * 200;
      const redDom =
        this.match.redScore +
        this.hqs.red.hp * 0.25 +
        this.radars.filter((r) => r.team === 'red' && r.online).length * 200;
      this.match.winner = blueDom >= redDom ? 'blue' : 'red';
      this.match.winReason =
        this.match.winner === 'blue'
          ? 'Match timer expired — Blue Coalition holds superior Frontline Dominance!'
          : 'Match timer expired — Red Iron Guard holds superior Frontline Dominance!';
    }
  }
}
