import * as THREE from 'three';
import {
  ARENA_HALF_D,
  ARENA_HALF_W,
  BLUE_HQ_Z,
  BLUE_RADAR_Z,
  BORDER_Z,
  RED_HQ_Z,
  RED_RADAR_Z,
  SECTOR_X,
  SECTORS,
  type BorderGate,
  type CamoId,
  type CameraMode,
  type ExplosionEffect,
  type MainHQ,
  type Projectile,
  type RadarPing,
  type RadarStation,
  type RepairBeamEffect,
  type RoleType,
  type SupplyCrate,
  type Team,
  type UnitEntity,
} from '../types.ts';

interface UnitMeshHandle {
  root: THREE.Group;
  turret?: THREE.Group;
  afterburner?: THREE.Mesh;
  statusHalo: THREE.Mesh;
  role: RoleType;
  team: Team;
}

interface RadarVisual {
  dishGroup: THREE.Group;
  beacon: THREE.Mesh;
  smokeOrb: THREE.Mesh;
}

interface GateVisual {
  door: THREE.Mesh;
  beaconLeft: THREE.Mesh;
  beaconRight: THREE.Mesh;
}

interface HQVisual {
  dishGroup: THREE.Group;
  shieldDome: THREE.Mesh;
}

export class BattlefieldScene {
  private canvas: HTMLCanvasElement;
  private renderer: THREE.WebGLRenderer | null = null;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private webglReady = false;

  private unitMeshes = new Map<string, UnitMeshHandle>();
  private projectileMeshes = new Map<string, THREE.Mesh>();
  private explosionMeshes = new Map<string, THREE.Mesh>();
  private crateMeshes = new Map<string, THREE.Group>();
  private pingMeshes = new Map<string, THREE.Mesh>();

  private radarVisuals = new Map<string, RadarVisual>();
  private gateVisuals = new Map<string, GateVisual>();
  private hqVisuals = new Map<Team, HQVisual>();

  private repairBeamLine: THREE.Line;
  private repairDroneMesh: THREE.Group;

  private currentCamo: CamoId = 'savanna_tan';
  private playerTeam: Team = 'blue';

  private sharedBulletGeo = new THREE.SphereGeometry(0.18, 6, 6);
  private sharedShellGeo = new THREE.SphereGeometry(0.38, 8, 8);
  private sharedMissileGeo = new THREE.CylinderGeometry(0.18, 0.24, 1.8, 8);
  private sharedBombGeo = new THREE.SphereGeometry(0.55, 8, 8);
  private sharedExplosionGeo = new THREE.SphereGeometry(1, 14, 12);

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0xcfa978);
    this.scene.fog = new THREE.FogExp2(0xd5b283, 0.0022);

    this.camera = new THREE.PerspectiveCamera(
      62,
      Math.max(1, window.innerWidth) / Math.max(1, window.innerHeight),
      0.3,
      950,
    );
    this.camera.position.set(0, 48, -140);

    this.initRenderer();
    this.buildLighting();
    this.buildTerrainAndRoads();
    this.buildSceneryAndVillages();
    this.buildBorderFortifications();
    this.buildForwardRadars();
    this.buildMainHQs();

    const beamGeo = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(0, -20, 0),
      new THREE.Vector3(0, -19, 0),
    ]);
    const beamMat = new THREE.LineBasicMaterial({ color: 0x38bdf8 });
    this.repairBeamLine = new THREE.Line(beamGeo, beamMat);
    this.repairBeamLine.visible = false;
    this.scene.add(this.repairBeamLine);

    this.repairDroneMesh = this.createRepairDroneMesh();
    this.repairDroneMesh.visible = false;
    this.scene.add(this.repairDroneMesh);

    window.addEventListener('resize', this.handleResize);
    this.handleResize();
  }

  private initRenderer(): void {
    const attempt = (antialias: boolean): THREE.WebGLRenderer | null => {
      try {
        return new THREE.WebGLRenderer({
          canvas: this.canvas,
          antialias,
          powerPreference: 'high-performance',
        });
      } catch {
        return null;
      }
    };

    this.renderer = attempt(true) ?? attempt(false);
    if (!this.renderer) {
      this.webglReady = false;
      return;
    }

    this.webglReady = true;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
  }

  isWebGLReady(): boolean {
    return this.webglReady;
  }

  private handleResize = (): void => {
    const w = Math.max(320, window.innerWidth);
    const h = Math.max(240, window.innerHeight);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    if (this.renderer) {
      this.renderer.setSize(w, h, false);
    }
  };

  dispose(): void {
    window.removeEventListener('resize', this.handleResize);
    this.renderer?.dispose();
  }

  private buildLighting(): void {
    const hemi = new THREE.HemisphereLight(0xfbe5c4, 0x6f5737, 0.92);
    this.scene.add(hemi);

    const sun = new THREE.DirectionalLight(0xffe1b0, 1.85);
    sun.position.set(160, 210, -110);
    sun.castShadow = true;
    sun.shadow.mapSize.set(1024, 1024);
    sun.shadow.camera.near = 20;
    sun.shadow.camera.far = 650;
    const d = 270;
    sun.shadow.camera.left = -d;
    sun.shadow.camera.right = d;
    sun.shadow.camera.top = d;
    sun.shadow.camera.bottom = -d;
    this.scene.add(sun);

    const fill = new THREE.DirectionalLight(0x9bc5e8, 0.45);
    fill.position.set(-140, 90, 160);
    this.scene.add(fill);
  }

  private createTerrainTexture(): THREE.CanvasTexture {
    const c = document.createElement('canvas');
    c.width = 512;
    c.height = 512;
    const ctx = c.getContext('2d');
    if (ctx) {
      ctx.fillStyle = '#a48349';
      ctx.fillRect(0, 0, 512, 512);
      for (let i = 0; i < 4200; i++) {
        const x = Math.random() * 512;
        const y = Math.random() * 512;
        const r = 2 + Math.random() * 11;
        ctx.fillStyle =
          Math.random() > 0.48
            ? 'rgba(128, 106, 52, 0.25)'
            : 'rgba(182, 145, 86, 0.22)';
        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    const tex = new THREE.CanvasTexture(c);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(10, 10);
    return tex;
  }

  private buildTerrainAndRoads(): void {
    const groundGeo = new THREE.PlaneGeometry(ARENA_HALF_W * 2.5, ARENA_HALF_D * 2.4, 24, 24);
    const groundMat = new THREE.MeshStandardMaterial({
      map: this.createTerrainTexture(),
      roughness: 0.94,
      metalness: 0.04,
    });
    const ground = new THREE.Mesh(groundGeo, groundMat);
    ground.rotation.x = -Math.PI / 2;
    ground.receiveShadow = true;
    this.scene.add(ground);

    const roadMat = new THREE.MeshStandardMaterial({
      color: 0x5c5b57,
      roughness: 0.88,
    });

    // Three North-South combat highway lanes through Alpha, Bravo, Charlie
    for (const sector of SECTORS) {
      const road = new THREE.Mesh(new THREE.BoxGeometry(14, 0.14, 460), roadMat);
      road.position.set(SECTOR_X[sector], 0.06, 0);
      road.receiveShadow = true;
      this.scene.add(road);
    }

    // Lateral radar supply roads behind Blue and Red radar arrays
    for (const zPos of [BLUE_RADAR_Z, RED_RADAR_Z, BLUE_HQ_Z + 25, RED_HQ_Z - 25]) {
      const crossRoad = new THREE.Mesh(new THREE.BoxGeometry(360, 0.13, 10), roadMat);
      crossRoad.position.set(0, 0.05, zPos);
      crossRoad.receiveShadow = true;
      this.scene.add(crossRoad);
    }

    // Perimeter hills & ridges for horizon silhouette
    const ridgeMat = new THREE.MeshStandardMaterial({ color: 0x876a40, roughness: 0.96 });
    const ridgePositions: Array<[number, number, number, number]> = [
      [-265, -180, 48, 22],
      [-268, 40, 56, 26],
      [-260, 190, 44, 20],
      [265, -160, 52, 24],
      [268, 25, 58, 28],
      [262, 185, 48, 22],
      [-120, -295, 70, 26],
      [110, -295, 66, 24],
      [-115, 295, 68, 25],
      [120, 295, 64, 23],
    ];
    for (const [rx, rz, rw, rh] of ridgePositions) {
      const hill = new THREE.Mesh(new THREE.ConeGeometry(rw, rh, 7), ridgeMat);
      hill.position.set(rx, rh * 0.42, rz);
      hill.scale.set(1.2, 1, 1.5);
      this.scene.add(hill);
    }
  }

  private buildSceneryAndVillages(): void {
    const wallMat = new THREE.MeshStandardMaterial({ color: 0xb99a74, roughness: 0.9 });
    const roofMat = new THREE.MeshStandardMaterial({ color: 0x6f3928, roughness: 0.85 });
    const trunkMat = new THREE.MeshStandardMaterial({ color: 0x5c422a, roughness: 0.95 });
    const leafMat = new THREE.MeshStandardMaterial({ color: 0x4b6a30, roughness: 0.85 });

    // Forward village settlements flanking the central road like Screenshot reference
    const villageZones: Array<[number, number]> = [
      [-62, -38],
      [-74, -46],
      [-55, -52],
      [62, -40],
      [75, -50],
      [-64, 42],
      [-76, 52],
      [60, 38],
      [74, 48],
      [-168, -115],
      [165, 110],
    ];

    for (let i = 0; i < villageZones.length; i++) {
      const [bx, bz] = villageZones[i];
      const house = new THREE.Group();
      const w = 8 + (i % 3) * 2.5;
      const d = 7 + ((i + 1) % 2) * 3;
      const h = 4.2;
      const body = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), wallMat);
      body.position.y = h / 2;
      body.castShadow = true;
      body.receiveShadow = true;
      house.add(body);

      const roof = new THREE.Mesh(new THREE.ConeGeometry(Math.max(w, d) * 0.74, 2.8, 4), roofMat);
      roof.position.y = h + 1.35;
      roof.rotation.y = Math.PI / 4;
      roof.castShadow = true;
      house.add(roof);

      house.position.set(bx, 0, bz);
      this.scene.add(house);
    }

    // Palm / savanna trees using deterministic placement
    for (let i = 0; i < 64; i++) {
      const angle = i * 2.39996;
      const rx = Math.sin(angle * 1.7) * 215;
      const rz = Math.cos(angle * 1.3) * 225;
      // Keep clear of main roads and border line
      if (Math.abs(rz) < 16) continue;
      if (
        Math.abs(rx - SECTOR_X.alpha) < 16 ||
        Math.abs(rx - SECTOR_X.bravo) < 16 ||
        Math.abs(rx - SECTOR_X.charlie) < 16
      ) {
        continue;
      }

      const tree = new THREE.Group();
      const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.48, 5.4, 6), trunkMat);
      trunk.position.y = 2.7;
      trunk.castShadow = true;
      tree.add(trunk);

      const canopy = new THREE.Mesh(new THREE.DodecahedronGeometry(2.6, 0), leafMat);
      canopy.position.y = 5.9;
      canopy.scale.set(1.25, 0.65, 1.25);
      canopy.castShadow = true;
      tree.add(canopy);

      tree.position.set(rx, 0, rz);
      this.scene.add(tree);
    }
  }

  private buildBorderFortifications(): void {
    const concreteMat = new THREE.MeshStandardMaterial({ color: 0x7b7870, roughness: 0.9 });
    const sandbagMat = new THREE.MeshStandardMaterial({ color: 0x9b8662, roughness: 0.95 });

    // Wall segments spanning across the border with 26m wide Gate openings at -115, 0, +115
    const wallSegments: Array<[number, number]> = [
      [-240, -129],
      [-101, -14],
      [14, 101],
      [129, 240],
    ];

    for (const [startX, endX] of wallSegments) {
      const len = endX - startX;
      const wall = new THREE.Mesh(new THREE.BoxGeometry(len, 6.2, 4.2), concreteMat);
      wall.position.set((startX + endX) / 2, 3.1, BORDER_Z);
      wall.castShadow = true;
      wall.receiveShadow = true;
      this.scene.add(wall);

      // Forward sandbag firing trenches on both sides of the border
      const blueTrench = new THREE.Mesh(new THREE.BoxGeometry(len * 0.85, 1.6, 2.2), sandbagMat);
      blueTrench.position.set((startX + endX) / 2, 0.8, -14);
      this.scene.add(blueTrench);

      const redTrench = new THREE.Mesh(new THREE.BoxGeometry(len * 0.85, 1.6, 2.2), sandbagMat);
      redTrench.position.set((startX + endX) / 2, 0.8, 14);
      this.scene.add(redTrench);
    }

    // Build 3 Reinforced Sector Gates (Alpha, Bravo, Charlie)
    for (const sector of SECTORS) {
      const gx = SECTOR_X[sector];
      const gateGroup = new THREE.Group();
      gateGroup.position.set(gx, 0, BORDER_Z);

      const pillarMat = new THREE.MeshStandardMaterial({ color: 0x52555a, roughness: 0.75 });
      const leftPillar = new THREE.Mesh(new THREE.BoxGeometry(4.5, 10.5, 6), pillarMat);
      leftPillar.position.set(-13, 5.25, 0);
      leftPillar.castShadow = true;
      gateGroup.add(leftPillar);

      const rightPillar = new THREE.Mesh(new THREE.BoxGeometry(4.5, 10.5, 6), pillarMat);
      rightPillar.position.set(13, 5.25, 0);
      rightPillar.castShadow = true;
      gateGroup.add(rightPillar);

      const lintel = new THREE.Mesh(new THREE.BoxGeometry(30.5, 2.4, 6.2), pillarMat);
      lintel.position.set(0, 10.6, 0);
      gateGroup.add(lintel);

      const doorMat = new THREE.MeshStandardMaterial({
        color: 0x3b4046,
        metalness: 0.45,
        roughness: 0.55,
      });
      const door = new THREE.Mesh(new THREE.BoxGeometry(22, 8.8, 2.4), doorMat);
      door.position.set(0, 4.4, 0);
      door.castShadow = true;
      gateGroup.add(door);

      const beaconLeft = new THREE.Mesh(
        new THREE.SphereGeometry(0.95, 10, 10),
        new THREE.MeshBasicMaterial({ color: 0xf59e0b }),
      );
      beaconLeft.position.set(-13, 11.4, 0);
      gateGroup.add(beaconLeft);

      const beaconRight = new THREE.Mesh(
        new THREE.SphereGeometry(0.95, 10, 10),
        new THREE.MeshBasicMaterial({ color: 0xf59e0b }),
      );
      beaconRight.position.set(13, 11.4, 0);
      gateGroup.add(beaconRight);

      this.scene.add(gateGroup);
      this.gateVisuals.set(sector, { door, beaconLeft, beaconRight });
    }
  }

  private buildForwardRadars(): void {
    const bunkerMat = new THREE.MeshStandardMaterial({ color: 0x62666b, roughness: 0.8 });
    const towerMat = new THREE.MeshStandardMaterial({ color: 0x868c94, metalness: 0.4, roughness: 0.5 });

    const teams: Array<{ team: Team; z: number }> = [
      { team: 'blue', z: BLUE_RADAR_Z },
      { team: 'red', z: RED_RADAR_Z },
    ];

    for (const { team, z } of teams) {
      for (const sector of SECTORS) {
        const id = `${team}-${sector}`;
        const x = SECTOR_X[sector];
        const group = new THREE.Group();
        group.position.set(x, 0, z);

        const bunker = new THREE.Mesh(new THREE.BoxGeometry(11, 3.8, 11), bunkerMat);
        bunker.position.y = 1.9;
        bunker.castShadow = true;
        bunker.receiveShadow = true;
        group.add(bunker);

        const mast = new THREE.Mesh(new THREE.CylinderGeometry(1.1, 1.9, 10, 6), towerMat);
        mast.position.y = 8.4;
        mast.castShadow = true;
        group.add(mast);

        const dishGroup = new THREE.Group();
        dishGroup.position.set(0, 14.1, 0);
        const dishColor = team === 'blue' ? 0x3b82f6 : 0xef4444;
        const dish = new THREE.Mesh(
          new THREE.CylinderGeometry(4.2, 1.2, 2.2, 12, 1, false, 0, Math.PI),
          new THREE.MeshStandardMaterial({ color: 0xd9dde2, metalness: 0.35, roughness: 0.4 }),
        );
        dish.rotation.z = Math.PI / 2;
        dish.rotation.y = Math.PI / 2;
        dishGroup.add(dish);

        const feedHorn = new THREE.Mesh(
          new THREE.CylinderGeometry(0.18, 0.18, 3.2, 6),
          new THREE.MeshStandardMaterial({ color: dishColor }),
        );
        feedHorn.rotation.x = Math.PI / 2;
        feedHorn.position.z = 1.8;
        dishGroup.add(feedHorn);
        group.add(dishGroup);

        const beacon = new THREE.Mesh(
          new THREE.SphereGeometry(0.85, 10, 10),
          new THREE.MeshBasicMaterial({ color: team === 'blue' ? 0x38bdf8 : 0xf87171 }),
        );
        beacon.position.set(0, 17.6, 0);
        group.add(beacon);

        const smokeOrb = new THREE.Mesh(
          new THREE.DodecahedronGeometry(3.5, 0),
          new THREE.MeshBasicMaterial({ color: 0xf97316, transparent: true, opacity: 0.55 }),
        );
        smokeOrb.position.set(0, 12, 0);
        smokeOrb.visible = false;
        group.add(smokeOrb);

        this.scene.add(group);
        this.radarVisuals.set(id, { dishGroup, beacon, smokeOrb });
      }
    }
  }

  private buildMainHQs(): void {
    const teams: Array<{ team: Team; z: number; color: number }> = [
      { team: 'blue', z: BLUE_HQ_Z, color: 0x38bdf8 },
      { team: 'red', z: RED_HQ_Z, color: 0xf87171 },
    ];

    for (const { team, z, color } of teams) {
      const hqGroup = new THREE.Group();
      hqGroup.position.set(0, 0, z);

      const pad = new THREE.Mesh(
        new THREE.BoxGeometry(42, 0.4, 34),
        new THREE.MeshStandardMaterial({ color: 0x45494e, roughness: 0.9 }),
      );
      pad.position.y = 0.2;
      pad.receiveShadow = true;
      hqGroup.add(pad);

      const citadel = new THREE.Mesh(
        new THREE.BoxGeometry(20, 9.5, 16),
        new THREE.MeshStandardMaterial({ color: 0x565c64, roughness: 0.7 }),
      );
      citadel.position.y = 4.9;
      citadel.castShadow = true;
      hqGroup.add(citadel);

      const stripe = new THREE.Mesh(
        new THREE.BoxGeometry(20.4, 1.2, 16.4),
        new THREE.MeshBasicMaterial({ color }),
      );
      stripe.position.y = 8.4;
      hqGroup.add(stripe);

      const dishGroup = new THREE.Group();
      dishGroup.position.set(0, 12.2, 0);
      const dome = new THREE.Mesh(
        new THREE.SphereGeometry(3.8, 12, 8, 0, Math.PI * 2, 0, Math.PI * 0.6),
        new THREE.MeshStandardMaterial({ color: 0xe2e8f0, metalness: 0.3, roughness: 0.45 }),
      );
      dishGroup.add(dome);
      const bar = new THREE.Mesh(
        new THREE.BoxGeometry(10.5, 0.9, 1.1),
        new THREE.MeshBasicMaterial({ color }),
      );
      bar.position.y = 4.2;
      dishGroup.add(bar);
      hqGroup.add(dishGroup);

      const shieldDome = new THREE.Mesh(
        new THREE.SphereGeometry(21, 18, 12, 0, Math.PI * 2, 0, Math.PI * 0.5),
        new THREE.MeshBasicMaterial({
          color,
          transparent: true,
          opacity: 0.14,
          wireframe: true,
        }),
      );
      hqGroup.add(shieldDome);

      this.scene.add(hqGroup);
      this.hqVisuals.set(team, { dishGroup, shieldDome });
    }
  }

  private createRepairDroneMesh(): THREE.Group {
    const group = new THREE.Group();
    const body = new THREE.Mesh(
      new THREE.OctahedronGeometry(0.65, 0),
      new THREE.MeshStandardMaterial({ color: 0x22d3ee, emissive: 0x0891b2 }),
    );
    group.add(body);
    const ring = new THREE.Mesh(
      new THREE.TorusGeometry(1.05, 0.08, 6, 16),
      new THREE.MeshBasicMaterial({ color: 0x38bdf8 }),
    );
    ring.rotation.x = Math.PI / 2;
    group.add(ring);
    return group;
  }

  private createUnitMesh(unit: UnitEntity): UnitMeshHandle {
    const root = new THREE.Group();
    const isBlue = unit.team === 'blue';
    const isNightOps = unit.team === this.playerTeam && this.currentCamo === 'night_ops';

    const primaryArmor = isNightOps
      ? 0x263241
      : isBlue
        ? 0x3f6e8e
        : 0x8d3b32;
    const accentColor = isBlue ? 0x38bdf8 : 0xf87171;
    const armorMat = new THREE.MeshStandardMaterial({
      color: primaryArmor,
      roughness: 0.58,
      metalness: 0.28,
    });
    const darkMat = new THREE.MeshStandardMaterial({ color: 0x22262b, roughness: 0.8 });

    let turret: THREE.Group | undefined;
    let afterburner: THREE.Mesh | undefined;

    if (unit.role === 'ground') {
      const legs = new THREE.Mesh(new THREE.BoxGeometry(0.75, 1.0, 0.55), darkMat);
      legs.position.y = 0.5;
      root.add(legs);

      const torso = new THREE.Mesh(new THREE.BoxGeometry(0.88, 1.05, 0.58), armorMat);
      torso.position.y = 1.45;
      torso.castShadow = true;
      root.add(torso);

      const head = new THREE.Mesh(
        new THREE.SphereGeometry(0.32, 8, 8),
        new THREE.MeshStandardMaterial({ color: isBlue ? 0x35536b : 0x6f312b }),
      );
      head.position.y = 2.2;
      root.add(head);

      const rifle = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.18, 1.15), darkMat);
      rifle.position.set(0.35, 1.5, 0.55);
      root.add(rifle);
    } else if (unit.role === 'tank') {
      const treads = new THREE.Mesh(new THREE.BoxGeometry(4.4, 1.0, 6.2), darkMat);
      treads.position.y = 0.5;
      treads.castShadow = true;
      root.add(treads);

      const hull = new THREE.Mesh(new THREE.BoxGeometry(3.8, 1.15, 5.6), armorMat);
      hull.position.y = 1.45;
      hull.castShadow = true;
      root.add(hull);

      turret = new THREE.Group();
      turret.position.set(0, 2.35, -0.2);
      const turretBody = new THREE.Mesh(new THREE.BoxGeometry(2.6, 1.05, 3.1), armorMat);
      turretBody.castShadow = true;
      turret.add(turretBody);

      const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.24, 4.4, 8), darkMat);
      barrel.rotation.x = Math.PI / 2;
      barrel.position.set(0, 0.08, 3.1);
      turret.add(barrel);
      root.add(turret);
    } else if (unit.role === 'mlrs') {
      const chassis = new THREE.Mesh(new THREE.BoxGeometry(3.3, 1.1, 6.4), darkMat);
      chassis.position.y = 0.7;
      chassis.castShadow = true;
      root.add(chassis);

      const cab = new THREE.Mesh(new THREE.BoxGeometry(3.0, 1.7, 2.1), armorMat);
      cab.position.set(0, 2.0, 1.9);
      cab.castShadow = true;
      root.add(cab);

      turret = new THREE.Group();
      turret.position.set(0, 2.3, -1.2);
      const pod = new THREE.Mesh(new THREE.BoxGeometry(2.7, 1.45, 3.3), armorMat);
      pod.rotation.x = -0.45;
      pod.castShadow = true;
      turret.add(pod);
      root.add(turret);
    } else if (unit.role === 'jet') {
      const fuselage = new THREE.Mesh(new THREE.ConeGeometry(0.95, 9.2, 8), armorMat);
      fuselage.rotation.x = Math.PI / 2;
      fuselage.castShadow = true;
      root.add(fuselage);

      const wings = new THREE.Mesh(new THREE.BoxGeometry(9.6, 0.22, 3.2), armorMat);
      wings.position.set(0, -0.05, -0.7);
      wings.castShadow = true;
      root.add(wings);

      const tailL = new THREE.Mesh(new THREE.BoxGeometry(0.22, 1.9, 1.5), armorMat);
      tailL.position.set(-1.1, 0.95, -3.4);
      tailL.rotation.z = 0.25;
      root.add(tailL);

      const tailR = new THREE.Mesh(new THREE.BoxGeometry(0.22, 1.9, 1.5), armorMat);
      tailR.position.set(1.1, 0.95, -3.4);
      tailR.rotation.z = -0.25;
      root.add(tailR);

      const canopy = new THREE.Mesh(
        new THREE.SphereGeometry(0.62, 8, 8),
        new THREE.MeshBasicMaterial({ color: 0x38bdf8 }),
      );
      canopy.scale.set(0.85, 0.6, 1.9);
      canopy.position.set(0, 0.58, 1.3);
      root.add(canopy);

      afterburner = new THREE.Mesh(
        new THREE.ConeGeometry(0.55, 2.4, 8),
        new THREE.MeshBasicMaterial({ color: 0xfb923c }),
      );
      afterburner.rotation.x = -Math.PI / 2;
      afterburner.position.set(0, 0, -5.2);
      root.add(afterburner);
    }

    const haloRadius = unit.role === 'ground' ? 0.9 : unit.role === 'jet' ? 3.5 : 3.0;
    const statusHalo = new THREE.Mesh(
      new THREE.RingGeometry(haloRadius, haloRadius + 0.35, 16),
      new THREE.MeshBasicMaterial({
        color: accentColor,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: unit.isPlayer ? 0.95 : 0.6,
      }),
    );
    statusHalo.rotation.x = -Math.PI / 2;
    statusHalo.position.y = unit.role === 'jet' ? -1.4 : 0.18;
    root.add(statusHalo);

    this.scene.add(root);
    return {
      root,
      turret,
      afterburner,
      statusHalo,
      role: unit.role,
      team: unit.team,
    };
  }

  setCamo(camo: CamoId): void {
    if (this.currentCamo === camo) return;
    this.currentCamo = camo;
    this.rebuildTeamUnitMeshes(this.playerTeam);
  }

  private rebuildTeamUnitMeshes(team: Team): void {
    for (const [id, handle] of this.unitMeshes.entries()) {
      if (handle.team === team) {
        this.scene.remove(handle.root);
        this.unitMeshes.delete(id);
      }
    }
  }

  syncAndRender(params: {
    units: UnitEntity[];
    radars: RadarStation[];
    gates: BorderGate[];
    hqs: Record<Team, MainHQ>;
    crates: SupplyCrate[];
    projectiles: Projectile[];
    explosions: ExplosionEffect[];
    pings: RadarPing[];
    repairBeam: RepairBeamEffect | null;
    droneActive: boolean;
    playerUnit: UnitEntity | null;
    playerTeam: Team;
    playerRole: RoleType;
    cameraMode: CameraMode;
    dt: number;
    timeNow: number;
  }): void {
    const {
      units,
      radars,
      gates,
      hqs,
      crates,
      projectiles,
      explosions,
      pings,
      repairBeam,
      droneActive,
      playerUnit,
      playerTeam,
      playerRole,
      cameraMode,
      dt,
      timeNow,
    } = params;

    if (playerTeam !== this.playerTeam) {
      this.playerTeam = playerTeam;
      if (this.currentCamo === 'night_ops') {
        this.rebuildTeamUnitMeshes('blue');
        this.rebuildTeamUnitMeshes('red');
      }
    }

    // 1. Sync units
    const seenUnits = new Set<string>();
    for (const unit of units) {
      if (unit.role === 'radar') continue;
      seenUnits.add(unit.id);
      let handle = this.unitMeshes.get(unit.id);
      if (!handle || handle.role !== unit.role || handle.team !== unit.team) {
        if (handle) this.scene.remove(handle.root);
        handle = this.createUnitMesh(unit);
        this.unitMeshes.set(unit.id, handle);
      }

      handle.root.visible = unit.alive && !(unit.isPlayer && cameraMode === 'first' && unit.role === 'ground');
      handle.root.position.set(unit.x, unit.y, unit.z);
      handle.root.rotation.order = 'YXZ';
      handle.root.rotation.y = unit.yaw;
      handle.root.rotation.x = unit.role === 'jet' ? unit.pitch : 0;
      handle.root.rotation.z = unit.role === 'jet' ? unit.roll : 0;

      if (handle.turret) {
        handle.turret.rotation.y = unit.turretYaw - unit.yaw;
      }
      if (handle.afterburner) {
        const pulse = 0.8 + 0.35 * Math.sin(timeNow * 24);
        handle.afterburner.scale.set(1, pulse, 1);
      }

      const haloMat = handle.statusHalo.material as THREE.MeshBasicMaterial;
      if (unit.disabledTimer > 0 || unit.hp <= unit.maxHp * 0.25) {
        haloMat.color.setHex(0xf97316);
      } else {
        haloMat.color.setHex(unit.team === 'blue' ? 0x38bdf8 : 0xf87171);
      }
    }
    for (const [id, handle] of this.unitMeshes.entries()) {
      if (!seenUnits.has(id)) {
        this.scene.remove(handle.root);
        this.unitMeshes.delete(id);
      }
    }

    // 2. Sync Forward Radar Stations
    for (const r of radars) {
      const vis = this.radarVisuals.get(r.id);
      if (!vis) continue;
      const beaconMat = vis.beacon.material as THREE.MeshBasicMaterial;
      if (r.online) {
        vis.dishGroup.rotation.y += dt * 1.45;
        vis.dishGroup.rotation.z = 0;
        vis.smokeOrb.visible = false;
        beaconMat.color.setHex(r.team === 'blue' ? 0x38bdf8 : 0xf87171);
      } else {
        vis.dishGroup.rotation.z = 0.42;
        vis.smokeOrb.visible = true;
        vis.smokeOrb.scale.setScalar(0.85 + 0.3 * Math.sin(timeNow * 7));
        beaconMat.color.setHex(Math.sin(timeNow * 8) > 0 ? 0xf97316 : 0x3f2314);
      }
    }

    // 3. Sync Border Gates
    for (const g of gates) {
      const vis = this.gateVisuals.get(g.sector);
      if (!vis) continue;
      const targetDoorY = g.breached ? -4.3 : 4.4;
      vis.door.position.y += (targetDoorY - vis.door.position.y) * Math.min(1, dt * 4);
      const col = g.breached ? 0x22c55e : g.hp <= g.maxHp * 0.35 ? 0xf97316 : 0xf59e0b;
      (vis.beaconLeft.material as THREE.MeshBasicMaterial).color.setHex(col);
      (vis.beaconRight.material as THREE.MeshBasicMaterial).color.setHex(col);
    }

    // 4. Sync HQs
    const anyGateBreached = gates.some((g) => g.breached);
    for (const team of ['blue', 'red'] as const) {
      const vis = this.hqVisuals.get(team);
      if (!vis) continue;
      if (hqs[team].hp > 0) {
        vis.dishGroup.rotation.y += dt * 0.7;
      }
      vis.shieldDome.visible = !anyGateBreached && hqs[team].hp > 0;
    }

    // 5. Sync Supply Crates
    for (const c of crates) {
      let group = this.crateMeshes.get(c.id);
      if (!group) {
        group = new THREE.Group();
        const box = new THREE.Mesh(
          new THREE.BoxGeometry(2.1, 1.6, 2.1),
          new THREE.MeshStandardMaterial({
            color: 0x16a34a,
            emissive: 0x064e3b,
            roughness: 0.4,
          }),
        );
        box.position.y = 0.9;
        group.add(box);
        const stripe = new THREE.Mesh(
          new THREE.BoxGeometry(2.2, 0.35, 2.2),
          new THREE.MeshBasicMaterial({ color: 0xfacc15 }),
        );
        stripe.position.y = 0.9;
        group.add(stripe);
        this.scene.add(group);
        this.crateMeshes.set(c.id, group);
      }
      group.visible = c.active;
      group.position.set(c.x, 0.25 * Math.sin(timeNow * 3), c.z);
      group.rotation.y += dt * 1.1;
    }

    // 6. Sync Projectiles
    const seenProj = new Set<string>();
    for (const p of projectiles) {
      seenProj.add(p.id);
      let mesh = this.projectileMeshes.get(p.id);
      if (!mesh) {
        const isMissile = p.kind === 'sam' || p.kind === 'a2a' || p.kind === 'rocket' || p.kind === 'cruise';
        const geo =
          p.kind === 'bullet'
            ? this.sharedBulletGeo
            : p.kind === 'shell'
              ? this.sharedShellGeo
              : p.kind === 'bomb'
                ? this.sharedBombGeo
                : this.sharedMissileGeo;
        const color =
          p.kind === 'sam'
            ? 0x22d3ee
            : p.kind === 'cruise'
              ? 0xf43f5e
              : p.team === 'blue'
                ? 0xfbbf24
                : 0xf97316;
        mesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color }));
        if (isMissile) {
          mesh.scale.setScalar(p.kind === 'cruise' ? 2.1 : 1.25);
        }
        this.scene.add(mesh);
        this.projectileMeshes.set(p.id, mesh);
      }
      mesh.position.set(p.x, p.y, p.z);
      if (p.kind === 'sam' || p.kind === 'a2a' || p.kind === 'rocket' || p.kind === 'cruise') {
        const targetPos = new THREE.Vector3(p.x + p.vx, p.y + p.vy, p.z + p.vz);
        mesh.lookAt(targetPos);
        mesh.rotateX(Math.PI / 2);
      }
    }
    for (const [id, mesh] of this.projectileMeshes.entries()) {
      if (!seenProj.has(id)) {
        this.scene.remove(mesh);
        this.projectileMeshes.delete(id);
      }
    }

    // 7. Sync Explosions
    const seenExp = new Set<string>();
    for (const ex of explosions) {
      seenExp.add(ex.id);
      let mesh = this.explosionMeshes.get(ex.id);
      if (!mesh) {
        mesh = new THREE.Mesh(
          this.sharedExplosionGeo,
          new THREE.MeshBasicMaterial({
            color: ex.color,
            transparent: true,
            opacity: 0.85,
          }),
        );
        this.scene.add(mesh);
        this.explosionMeshes.set(ex.id, mesh);
      }
      const progress = 1 - ex.ttl / Math.max(0.05, ex.maxTtl);
      const scale = Math.max(0.4, ex.radius * (0.35 + progress * 0.95));
      mesh.position.set(ex.x, ex.y, ex.z);
      mesh.scale.setScalar(scale);
      (mesh.material as THREE.MeshBasicMaterial).opacity = Math.max(0.05, 0.85 * (1 - progress));
    }
    for (const [id, mesh] of this.explosionMeshes.entries()) {
      if (!seenExp.has(id)) {
        this.scene.remove(mesh);
        this.explosionMeshes.delete(id);
      }
    }

    // 8. Sync Radar Pings on battlefield
    const seenPings = new Set<string>();
    for (const ping of pings) {
      seenPings.add(ping.id);
      let beam = this.pingMeshes.get(ping.id);
      if (!beam) {
        beam = new THREE.Mesh(
          new THREE.CylinderGeometry(0.6, 1.4, 85, 8, 1, true),
          new THREE.MeshBasicMaterial({
            color: ping.team === 'blue' ? 0x22d3ee : 0xf43f5e,
            transparent: true,
            opacity: 0.42,
            side: THREE.DoubleSide,
          }),
        );
        this.scene.add(beam);
        this.pingMeshes.set(ping.id, beam);
      }
      beam.position.set(ping.x, 42, ping.z);
      beam.rotation.y += dt * 2.5;
    }
    for (const [id, mesh] of this.pingMeshes.entries()) {
      if (!seenPings.has(id)) {
        this.scene.remove(mesh);
        this.pingMeshes.delete(id);
      }
    }

    // 9. Sync Repair Beam & Drone
    if (repairBeam && repairBeam.ttl > 0) {
      this.repairBeamLine.visible = true;
      const positions = this.repairBeamLine.geometry.attributes.position as THREE.BufferAttribute;
      positions.setXYZ(0, repairBeam.x1, repairBeam.y1, repairBeam.z1);
      positions.setXYZ(1, repairBeam.x2, repairBeam.y2, repairBeam.z2);
      positions.needsUpdate = true;
    } else {
      this.repairBeamLine.visible = false;
    }

    if (droneActive && playerUnit && playerUnit.alive && playerRole === 'ground') {
      this.repairDroneMesh.visible = true;
      this.repairDroneMesh.position.set(
        playerUnit.x + Math.cos(timeNow * 2.4) * 3.4,
        playerUnit.y + 3.4 + Math.sin(timeNow * 3.2) * 0.35,
        playerUnit.z + Math.sin(timeNow * 2.4) * 3.4,
      );
      this.repairDroneMesh.rotation.y += dt * 3;
    } else {
      this.repairDroneMesh.visible = false;
    }

    // 10. Update Camera
    this.updateCamera(playerUnit, playerTeam, playerRole, cameraMode, dt, timeNow);

    if (this.renderer && this.webglReady) {
      this.renderer.render(this.scene, this.camera);
    }
  }

  private updateCamera(
    player: UnitEntity | null,
    playerTeam: Team,
    role: RoleType,
    cameraMode: CameraMode,
    dt: number,
    timeNow: number,
  ): void {
    const smooth = Math.min(1, dt * 10);

    if (role === 'radar' || !player || !player.alive) {
      // Elevated command satellite drone orbit over friendly frontline
      const orbitX = Math.sin(timeNow * 0.11) * 55;
      const orbitZ = playerTeam === 'blue' ? -145 : 145;
      const lookZ = playerTeam === 'blue' ? 10 : -10;
      const desiredPos = new THREE.Vector3(orbitX, 138, orbitZ);
      this.camera.position.lerp(desiredPos, smooth);
      this.camera.lookAt(0, 4, lookZ);
      return;
    }

    if (role === 'ground') {
      const sinY = Math.sin(player.yaw);
      const cosY = Math.cos(player.yaw);
      if (cameraMode === 'first') {
        const eye = new THREE.Vector3(player.x, player.y + 1.9, player.z);
        this.camera.position.lerp(eye, 0.85);
        const look = new THREE.Vector3(
          player.x + sinY * 32,
          player.y + 1.9 + Math.sin(player.pitch) * 26,
          player.z + cosY * 32,
        );
        this.camera.lookAt(look);
      } else {
        const rightX = cosY;
        const rightZ = -sinY;
        const desiredPos = new THREE.Vector3(
          player.x - sinY * 7.5 + rightX * 1.4,
          player.y + 3.8 - Math.sin(player.pitch) * 2.4,
          player.z - cosY * 7.5 + rightZ * 1.4,
        );
        this.camera.position.lerp(desiredPos, smooth);
        const look = new THREE.Vector3(
          player.x + sinY * 22,
          player.y + 1.7 + Math.sin(player.pitch) * 18,
          player.z + cosY * 22,
        );
        this.camera.lookAt(look);
      }
      return;
    }

    if (role === 'tank' || role === 'mlrs') {
      const aimYaw = player.turretYaw;
      const sinY = Math.sin(aimYaw);
      const cosY = Math.cos(aimYaw);
      const dist = cameraMode === 'first' ? 4.2 : 16.5;
      const height = cameraMode === 'first' ? 4.6 : 8.5;
      const desiredPos = new THREE.Vector3(
        player.x - sinY * dist,
        player.y + height - Math.sin(player.pitch) * 3.5,
        player.z - cosY * dist,
      );
      this.camera.position.lerp(desiredPos, smooth);
      this.camera.lookAt(
        player.x + sinY * 30,
        player.y + 2.2 + Math.sin(player.pitch) * 18,
        player.z + cosY * 30,
      );
      return;
    }

    // Fighter Jet chase camera
    const sinY = Math.sin(player.yaw);
    const cosY = Math.cos(player.yaw);
    const dist = cameraMode === 'first' ? 1.5 : 22;
    const height = cameraMode === 'first' ? 1.6 : 6.4;
    const desiredPos = new THREE.Vector3(
      player.x - sinY * dist,
      player.y + height - Math.sin(player.pitch) * 7,
      player.z - cosY * dist,
    );
    this.camera.position.lerp(desiredPos, Math.min(1, dt * 8));
    this.camera.lookAt(
      player.x + sinY * 45,
      player.y + Math.sin(player.pitch) * 32,
      player.z + cosY * 45,
    );
  }
}
