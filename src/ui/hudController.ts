import { BattleSimulation } from '../sim/battleSimulation.ts';
import {
  PROXIMITY_VOICE_RANGE,
  SECTORS,
  type BattleMode,
  type CamoId,
  type HudThemeId,
  type RoleType,
  type ToolId,
} from '../types.ts';

interface ArmoryCatalogEntry {
  kind: 'tool' | 'theme' | 'camo';
  id: ToolId | HudThemeId | CamoId;
  title: string;
  cost: number;
  desc: string;
}

const ARMORY_CATALOG: ArmoryCatalogEntry[] = [
  {
    kind: 'tool',
    id: 'standard_wrench',
    title: 'Standard Repair Wrench',
    cost: 0,
    desc: 'Free issue engineer kit. Repairs friendly Radar Stations & Tanks at 55 HP/s using Scrap Parts.',
  },
  {
    kind: 'tool',
    id: 'heavy_welder',
    title: 'Heavy Plasma Welder',
    cost: 220,
    desc: 'High-output field torch boosting repair rate to 95 HP/s under active enemy fire.',
  },
  {
    kind: 'tool',
    id: 'repair_drone',
    title: 'Autonomous Repair Drone',
    cost: 350,
    desc: 'Hovering support drone that automatically welds nearby Radars & Tanks for 25s while you fight.',
  },
  {
    kind: 'tool',
    id: 'decoy_jammer',
    title: 'Decoy Radar Jammer Pod',
    cost: 280,
    desc: 'Projects 3 phantom aircraft blips onto enemy Radar Consoles for 12s to mask strike runs.',
  },
  {
    kind: 'theme',
    id: 'phosphor_green',
    title: 'Phosphor Green Console',
    cost: 0,
    desc: 'Standard military green tactical radar & telemetry scope theme.',
  },
  {
    kind: 'theme',
    id: 'desert_amber',
    title: 'Desert Amber Command HUD',
    cost: 160,
    desc: 'High-contrast golden-amber Radar Commander scope theme.',
  },
  {
    kind: 'camo',
    id: 'savanna_tan',
    title: 'Savanna Coalition Armor',
    cost: 0,
    desc: 'Standard coalition blue/savanna finish for vehicles and troops.',
  },
  {
    kind: 'camo',
    id: 'night_ops',
    title: 'Night Ops Stealth Camo',
    cost: 180,
    desc: 'Dark slate tactical finish across your coalition ground & air units.',
  },
];

export class HudController {
  private sim: BattleSimulation;
  private onCamoChanged: (camo: CamoId) => void;

  private selectedMode: BattleMode = '5v5';
  private selectedRole: RoleType = 'ground';

  private lobbyOverlay = document.getElementById('lobby-overlay')!;
  private lobbyNetStatus = document.getElementById('lobby-net-status')!;
  private roomCodeInput = document.getElementById('room-code-input') as HTMLInputElement;
  private hudLayer = document.getElementById('hud-layer')!;
  private hudNetTelemetry = document.getElementById('hud-net-telemetry')!;

  private blueHqFill = document.getElementById('blue-hq-fill')!;
  private blueHqHp = document.getElementById('blue-hq-hp')!;
  private redHqFill = document.getElementById('red-hq-fill')!;
  private redHqHp = document.getElementById('red-hq-hp')!;

  private phaseLabel = document.getElementById('phase-label')!;
  private matchClock = document.getElementById('match-clock')!;
  private lastSyncedStarted = false;
  private lastSyncedRole: RoleType = 'ground';

  private minimapCanvas = document.getElementById('minimap-canvas') as HTMLCanvasElement;
  private minimapCtx: CanvasRenderingContext2D | null;

  private commsProxStatus = document.getElementById('comms-prox-status')!;
  private commsRadioStatus = document.getElementById('comms-radio-status')!;
  private commsFeed = document.getElementById('comms-feed')!;

  private samLockBanner = document.getElementById('sam-lock-banner')!;
  private contextPrompt = document.getElementById('context-prompt')!;
  private crosshairEl = document.getElementById('crosshair')!;

  private weaponSlotsEl = document.getElementById('weapon-slots')!;
  private slotRifle = document.getElementById('slot-rifle')!;
  private slotStinger = document.getElementById('slot-stinger')!;
  private slotRepair = document.getElementById('slot-repair')!;

  private vitalHp = document.getElementById('vital-hp')!;
  private vitalScrap = document.getElementById('vital-scrap')!;
  private vitalCredits = document.getElementById('vital-credits')!;
  private vitalTool = document.getElementById('vital-tool')!;

  private touchJoystick = document.getElementById('touch-joystick')!;
  private actionCluster = document.getElementById('touch-action-cluster')!;
  private aimPad = document.getElementById('aim-pad')!;
  private btnFire = document.getElementById('btn-fire')!;
  private btnSecondary = document.getElementById('btn-secondary')!;
  private btnRepairAction = document.getElementById('btn-repair-action')!;
  private btnBreachAction = document.getElementById('btn-breach-action')!;
  private btnFlare = document.getElementById('btn-flare')!;

  private roleModal = document.getElementById('role-modal')!;
  private armoryModal = document.getElementById('armory-modal')!;
  private armoryCreditsLabel = document.getElementById('armory-credits-label')!;
  private armoryItemsGrid = document.getElementById('armory-items-grid')!;
  private sandboxUnlockBtn = document.getElementById('btn-sandbox-unlock')!;

  private victoryModal = document.getElementById('victory-modal')!;
  private victoryTitle = document.getElementById('victory-title')!;
  private victoryReason = document.getElementById('victory-reason')!;
  private victoryStats = document.getElementById('victory-stats')!;

  private lastCommsDigest = '';

  constructor(sim: BattleSimulation, onCamoChanged: (camo: CamoId) => void) {
    this.sim = sim;
    this.onCamoChanged = onCamoChanged;
    this.minimapCtx = this.minimapCanvas.getContext('2d');

    this.bindLobby();
    this.bindHudActions();
    this.bindModals();
    this.renderArmoryItems();
    this.syncVisibility();
  }

  private bindLobby(): void {
    const mode5 = document.getElementById('mode-5v5')!;
    const mode20 = document.getElementById('mode-20v20')!;
    const mode50 = document.getElementById('mode-50v50')!;

    const syncLobbyRoomPreview = () => {
      if (this.sim.net.isConnected() && !this.sim.match.started) {
        this.sim.net.joinRoom(
          this.selectedMode,
          this.selectedRole,
          false,
          this.roomCodeInput?.value ?? '',
        );
      }
    };

    const setMode = (mode: BattleMode) => {
      this.selectedMode = mode;
      mode5.classList.toggle('active', mode === '5v5');
      mode20.classList.toggle('active', mode === '20v20');
      mode50.classList.toggle('active', mode === '50v50');
      syncLobbyRoomPreview();
    };

    mode5.addEventListener('click', () => setMode('5v5'));
    mode20.addEventListener('click', () => setMode('20v20'));
    mode50.addEventListener('click', () => setMode('50v50'));

    document.getElementById('btn-auto-room')?.addEventListener('click', () => {
      if (this.roomCodeInput) {
        this.roomCodeInput.value = '';
      }
      syncLobbyRoomPreview();
    });

    document.getElementById('btn-random-room')?.addEventListener('click', () => {
      const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
      let code = 'FX-';
      for (let i = 0; i < 4; i++) {
        code += chars[Math.floor(Math.random() * chars.length)];
      }
      if (this.roomCodeInput) {
        this.roomCodeInput.value = code;
      }
      syncLobbyRoomPreview();
    });

    this.roomCodeInput?.addEventListener('change', () => {
      syncLobbyRoomPreview();
    });

    const roleIds: Array<[string, RoleType]> = [
      ['select-role-ground', 'ground'],
      ['select-role-radar', 'radar'],
      ['select-role-tank', 'tank'],
      ['select-role-mlrs', 'mlrs'],
      ['select-role-jet', 'jet'],
    ];

    for (const [elId, role] of roleIds) {
      const btn = document.getElementById(elId);
      if (!btn) continue;
      btn.addEventListener('click', () => {
        this.selectedRole = role;
        for (const [otherId] of roleIds) {
          document.getElementById(otherId)?.classList.toggle('active', otherId === elId);
        }
      });
    }

    document.getElementById('btn-open-armory')?.addEventListener('click', () => {
      this.openArmory();
    });

    document.getElementById('btn-deploy')?.addEventListener('click', () => {
      this.sim.sound.unlock();
      const roomCode = this.roomCodeInput?.value.trim() ?? '';
      this.sim.setupMatch(this.selectedMode, this.selectedRole, true, roomCode);
      this.victoryModal.classList.add('hidden');
      this.syncVisibility();
    });
  }

  private bindHudActions(): void {
    document.getElementById('btn-switch-role')?.addEventListener('click', () => {
      this.roleModal.classList.remove('hidden');
    });

    document.getElementById('btn-hud-armory')?.addEventListener('click', () => {
      this.openArmory();
    });

    const muteBtn = document.getElementById('btn-mute')!;
    muteBtn.addEventListener('click', () => {
      const muted = this.sim.sound.toggleMuted();
      muteBtn.textContent = muted ? 'Audio Off' : 'Audio On';
    });

    this.slotRifle.addEventListener('click', () => this.sim.setGroundWeapon('rifle'));
    this.slotStinger.addEventListener('click', () => this.sim.setGroundWeapon('stinger'));
    this.slotRepair.addEventListener('click', () => this.sim.setGroundWeapon('repair'));

    document.getElementById('comms-repair')?.addEventListener('click', () => {
      this.sim.sendQuickCallout('Need Engineer repair on our damaged Radar / Tank!');
    });
    document.getElementById('comms-air')?.addEventListener('click', () => {
      this.sim.sendQuickCallout('Enemy Fighter inbound — Radar SAM cover requested!');
    });
    document.getElementById('comms-breach')?.addEventListener('click', () => {
      this.sim.sendQuickCallout('Border Gate weakened — Ground Squad pushing to breach!');
    });
  }

  private bindModals(): void {
    document.getElementById('btn-close-role-modal')?.addEventListener('click', () => {
      this.roleModal.classList.add('hidden');
    });

    this.roleModal.querySelectorAll<HTMLElement>('[data-switch-role]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const role = btn.dataset.switchRole as RoleType | undefined;
        if (!role) return;
        this.sim.switchPlayerRole(role);
        this.roleModal.classList.add('hidden');
        this.syncVisibility();
      });
    });

    document.getElementById('btn-close-armory')?.addEventListener('click', () => {
      this.armoryModal.classList.add('hidden');
    });

    this.sandboxUnlockBtn.addEventListener('click', () => {
      const enabled = this.sim.toggleArmorySandbox();
      this.sandboxUnlockBtn.textContent = enabled
        ? 'Sandbox All-Unlocked: ON'
        : 'Enable Free Sandbox Unlock';
      this.renderArmoryItems();
    });

    document.getElementById('btn-play-again')?.addEventListener('click', () => {
      this.victoryModal.classList.add('hidden');
      const roomCode = this.roomCodeInput?.value.trim() ?? '';
      this.sim.setupMatch(this.selectedMode, this.sim.match.playerRole, false, roomCode);
      this.syncVisibility();
    });
  }

  openArmory(): void {
    this.renderArmoryItems();
    this.armoryModal.classList.remove('hidden');
  }

  private renderArmoryItems(): void {
    this.armoryCreditsLabel.textContent = `Supply Credits: ${this.sim.resources.credits}`;
    this.sandboxUnlockBtn.textContent = this.sim.armory.sandboxUnlocked
      ? 'Sandbox All-Unlocked: ON'
      : 'Enable Free Sandbox Unlock';
    this.armoryItemsGrid.innerHTML = '';

    for (const item of ARMORY_CATALOG) {
      const card = document.createElement('div');
      card.className = 'armory-item';

      const unlocked =
        this.sim.armory.sandboxUnlocked ||
        item.cost === 0 ||
        (item.kind === 'tool' && this.sim.armory.unlockedTools.includes(item.id as ToolId)) ||
        (item.kind === 'theme' && this.sim.armory.unlockedThemes.includes(item.id as HudThemeId)) ||
        (item.kind === 'camo' && this.sim.armory.unlockedCamos.includes(item.id as CamoId));

      const equipped =
        (item.kind === 'tool' && this.sim.armory.equippedTool === item.id) ||
        (item.kind === 'theme' && this.sim.armory.equippedHudTheme === item.id) ||
        (item.kind === 'camo' && this.sim.armory.equippedCamo === item.id);

      if (equipped) card.classList.add('equipped');

      const header = document.createElement('div');
      const title = document.createElement('strong');
      title.textContent = item.title;
      const body = document.createElement('p');
      body.textContent = item.desc;
      header.append(title, body);

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn-secondary';
      if (equipped) {
        btn.textContent = 'Equipped';
      } else if (unlocked) {
        btn.textContent = 'Equip';
      } else {
        btn.textContent = `Unlock (${item.cost} CR)`;
      }

      btn.addEventListener('click', () => {
        const ok = this.sim.unlockOrEquipArmoryItem(item.kind, item.id);
        if (!ok) {
          btn.textContent = `Need ${item.cost} CR (or toggle Sandbox)`;
          return;
        }
        if (item.kind === 'camo') {
          this.onCamoChanged(item.id as CamoId);
        }
        this.renderArmoryItems();
        this.syncVisibility();
      });

      card.append(header, btn);
      this.armoryItemsGrid.append(card);
    }
  }

  syncVisibility(): void {
    const started = this.sim.match.started;
    const role = this.sim.match.playerRole;
    this.lastSyncedStarted = started;
    this.lastSyncedRole = role;

    this.lobbyOverlay.classList.toggle('hidden', started);
    this.hudLayer.classList.toggle('hidden', !started);

    const isCombatRole = started && role !== 'radar';
    this.touchJoystick.classList.toggle('hidden', !isCombatRole);
    this.actionCluster.classList.toggle('hidden', !isCombatRole);
    this.aimPad.classList.toggle('hidden', !isCombatRole);
    this.crosshairEl.classList.toggle('hidden', !isCombatRole);
    this.weaponSlotsEl.classList.toggle('hidden', role !== 'ground');
    this.minimapCanvas.classList.toggle('hidden', role === 'radar');

    if (role === 'ground') {
      this.btnFire.textContent = 'FIRE';
      this.btnSecondary.textContent = 'STINGER';
      this.btnRepairAction.textContent =
        this.sim.armory.equippedTool === 'repair_drone' ? 'DRONE' : 'REPAIR';
      this.btnRepairAction.classList.remove('hidden');
      this.btnBreachAction.classList.remove('hidden');
      this.btnFlare.textContent =
        this.sim.armory.equippedTool === 'decoy_jammer' ? 'DECOY' : 'SPRINT';
    } else if (role === 'tank') {
      this.btnFire.textContent = '120MM';
      this.btnSecondary.textContent = 'COAX MG';
      this.btnRepairAction.classList.add('hidden');
      this.btnBreachAction.classList.add('hidden');
      this.btnFlare.textContent = 'LOCK';
    } else if (role === 'mlrs') {
      this.btnFire.textContent = 'SALVO';
      this.btnSecondary.textContent = 'DEFENSE';
      this.btnRepairAction.classList.add('hidden');
      this.btnBreachAction.classList.add('hidden');
      this.btnFlare.textContent = 'LOCK';
    } else if (role === 'jet') {
      this.btnFire.textContent = 'MISSILE';
      this.btnSecondary.textContent = 'BOMB';
      this.btnRepairAction.classList.add('hidden');
      this.btnBreachAction.classList.add('hidden');
      this.btnFlare.textContent = 'FLARES';
    }
  }

  update(): void {
    if (
      this.sim.match.started !== this.lastSyncedStarted ||
      this.sim.match.playerRole !== this.lastSyncedRole
    ) {
      this.syncVisibility();
    }

    const room = this.sim.net.getRoomTelemetry();
    const pTeam = this.sim.match.playerTeam;
    const rtt = this.sim.net.getRttMs();

    if (this.sim.net.isAuthoritative() && room) {
      const rttLabel = rtt > 0 ? `${rtt}ms` : '<5ms';
      this.lobbyNetStatus.textContent = `${room.roomId} • ${room.tickRateHz}Hz Auth • ${room.humanPlayers}/${room.maxPlayers} Players (+${room.aiUnits} AI) • ${this.sim.net.getCallsign()} (${pTeam.toUpperCase()}) • ${rttLabel}`;
      if (this.hudNetTelemetry) {
        this.hudNetTelemetry.textContent = `${room.roomId} • ${room.tickRateHz}Hz • ${rttLabel} • Vis ${room.replicatedUnits}/${room.totalUnits}`;
      }
    } else {
      this.lobbyNetStatus.textContent = 'Offline Local Sim Ready (Authoritative WS Reconnecting...)';
      if (this.hudNetTelemetry) {
        this.hudNetTelemetry.textContent = 'LOCAL SIM';
      }
    }

    if (!this.sim.match.started) return;

    // 1. Top HQ & Radar Status
    const bluePct = Math.max(0, Math.round((this.sim.hqs.blue.hp / this.sim.hqs.blue.maxHp) * 100));
    const redPct = Math.max(0, Math.round((this.sim.hqs.red.hp / this.sim.hqs.red.maxHp) * 100));
    this.blueHqFill.style.width = `${bluePct}%`;
    this.blueHqHp.textContent = `${bluePct}%`;
    this.redHqFill.style.width = `${redPct}%`;
    this.redHqHp.textContent = `${redPct}%`;

    for (const sector of SECTORS) {
      const bRad = this.sim.radars.find((r) => r.team === 'blue' && r.sector === sector);
      const rRad = this.sim.radars.find((r) => r.team === 'red' && r.sector === sector);
      const bEl = document.getElementById(`blue-rad-${sector}`);
      const rEl = document.getElementById(`red-rad-${sector}`);
      if (bEl && bRad) {
        bEl.className = `led ${bRad.online ? 'online-blue' : 'offline'}`;
      }
      if (rEl && rRad) {
        rEl.className = `led ${rRad.online ? 'online-red' : 'offline'}`;
      }

      const gate = this.sim.gates.find((g) => g.sector === sector);
      const gEl = document.getElementById(`gate-${sector}`);
      if (gEl && gate) {
        const gPct = Math.round((gate.hp / gate.maxHp) * 100);
        gEl.textContent = gate.breached ? `${sector[0].toUpperCase()}:OPEN` : `${sector[0].toUpperCase()}:${gPct}%`;
        gEl.className = `gate-chip ${gate.breached ? 'breached' : gPct <= 35 ? 'softened' : ''}`;
      }
    }

    const phaseText =
      this.sim.match.phase === 1
        ? 'PHASE 1: BLIND ENEMY RADAR'
        : this.sim.match.phase === 2
          ? 'PHASE 2: BREACH BORDER GATES'
          : 'PHASE 3: DESTROY ENEMY HQ';
    this.phaseLabel.textContent = phaseText;

    const mins = Math.floor(this.sim.match.timeRemaining / 60);
    const secs = Math.floor(this.sim.match.timeRemaining % 60);
    this.matchClock.textContent = `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;

    // 2. Weapon Slots & Vitals
    this.slotRifle.classList.toggle('active', this.sim.match.groundWeapon === 'rifle');
    this.slotStinger.classList.toggle('active', this.sim.match.groundWeapon === 'stinger');
    this.slotRepair.classList.toggle('active', this.sim.match.groundWeapon === 'repair');

    const player = this.sim.getPlayerUnit();
    const friendlyHqPct = pTeam === 'blue' ? bluePct : redPct;
    const hpText =
      this.sim.match.playerRole === 'radar'
        ? `HQ ${friendlyHqPct}%`
        : player
          ? `${Math.max(0, Math.round(player.hp))}/${player.maxHp}`
          : '0';
    this.vitalHp.textContent = `HP ${hpText}`;
    this.vitalScrap.textContent = `SCRAP ${Math.round(this.sim.resources.scrapParts)}`;
    this.vitalCredits.textContent = `CR ${this.sim.resources.credits}`;
    const toolLabel =
      this.sim.armory.equippedTool === 'repair_drone'
        ? this.sim.resources.droneActiveTimer > 0
          ? `DRONE ${Math.ceil(this.sim.resources.droneActiveTimer)}s`
          : 'DRONE'
        : this.sim.armory.equippedTool === 'heavy_welder'
          ? 'WELDER+'
          : this.sim.armory.equippedTool === 'decoy_jammer'
            ? 'JAMMER'
            : 'WRENCH';
    this.vitalTool.textContent = toolLabel;

    // 3. SAM Warning & Context Prompts
    this.samLockBanner.classList.toggle('hidden', this.sim.match.playerLockWarning <= 0.1);
    this.updateContextPrompt();

    // 4. Proximity & Radio Comms
    const nearbyCount = this.sim.getNearbyAllyCount();
    this.commsProxStatus.textContent = `PROX 35m: ${nearbyCount} Allies`;
    const radioOnline = this.sim.isPlayerSectorRadioOnline();
    this.commsRadioStatus.textContent = radioOnline ? 'RADIO: CLEAR' : 'RADIO: STATIC';
    this.commsRadioStatus.className = radioOnline ? 'prox-on' : 'radio-jam';

    const digest = this.sim.comms.map((c) => c.id).join(',');
    if (digest !== this.lastCommsDigest) {
      this.lastCommsDigest = digest;
      this.commsFeed.innerHTML = '';
      for (const msg of this.sim.comms.slice(0, 4)) {
        const line = document.createElement('div');
        line.className = `comms-line ${msg.kind}`;
        const tag =
          msg.kind === 'proximity'
            ? `[${msg.distanceMeters}m]`
            : msg.kind === 'jammed'
              ? '[STATIC]'
              : '[RADIO]';
        line.textContent = `${tag} ${msg.sender}: ${msg.text}`;
        this.commsFeed.append(line);
      }
    }

    // 5. Minimap
    if (this.sim.match.playerRole !== 'radar') {
      this.renderMinimap();
    }

    // 6. Victory Modal
    if (this.sim.match.ended && this.victoryModal.classList.contains('hidden')) {
      this.victoryTitle.textContent =
        this.sim.match.winner === pTeam ? 'VICTORY — BORDER SECURED' : 'DEFEAT — FRONTLINE LOST';
      this.victoryReason.textContent = this.sim.match.winReason;
      this.victoryStats.textContent = `Kills: ${this.sim.resources.kills} | Repairs: ${this.sim.resources.repairsDone} | Gate Breaches: ${this.sim.resources.breachesDone} | Credits Earned: ${this.sim.resources.credits}`;
      this.victoryModal.classList.remove('hidden');
    }
  }

  private updateContextPrompt(): void {
    const player = this.sim.getPlayerUnit();
    if (!player || !player.alive || player.role !== 'ground') {
      this.contextPrompt.classList.add('hidden');
      return;
    }

    for (const r of this.sim.radars) {
      if (r.team === player.team && r.hp < r.maxHp && Math.hypot(r.x - player.x, r.z - player.z) <= 22) {
        this.contextPrompt.textContent = `Sector ${r.sector.toUpperCase()} Radar (${Math.round((r.hp / r.maxHp) * 100)}%) — Hold REPAIR [E] to restore`;
        this.contextPrompt.classList.remove('hidden');
        return;
      }
    }

    for (const g of this.sim.gates) {
      if (!g.breached && Math.hypot(g.x - player.x, g.z - player.z) <= 26) {
        const pct = Math.round((g.hp / g.maxHp) * 100);
        this.contextPrompt.textContent =
          pct <= 35
            ? `Border Gate ${g.sector.toUpperCase()} (${pct}%) — Tap BREACH [F] to plant demolition charge!`
            : `Gate ${g.sector.toUpperCase()} Armor (${pct}%) — Call Jet/MLRS to soften below 35%`;
        this.contextPrompt.classList.remove('hidden');
        return;
      }
    }

    this.contextPrompt.classList.add('hidden');
  }

  private renderMinimap(): void {
    const ctx = this.minimapCtx;
    const player = this.sim.getPlayerUnit();
    if (!ctx || !player) return;

    const w = this.minimapCanvas.width;
    const h = this.minimapCanvas.height;
    const range = 95;

    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = '#09121a';
    ctx.fillRect(0, 0, w, h);

    // 35m Proximity Voice ring
    const proxPx = (PROXIMITY_VOICE_RANGE / range) * (w / 2);
    ctx.strokeStyle = 'rgba(34, 197, 94, 0.35)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(w / 2, h / 2, proxPx, 0, Math.PI * 2);
    ctx.stroke();

    const toMini = (wx: number, wz: number): [number, number] | null => {
      const dx = wx - player.x;
      const dz = wz - player.z;
      const sx = w / 2 + (dx / range) * (w / 2);
      const sy = h / 2 - (dz / range) * (h / 2);
      if (sx < -6 || sx > w + 6 || sy < -6 || sy > h + 6) return null;
      return [sx, sy];
    };

    // Border line
    const borderY = h / 2 - ((0 - player.z) / range) * (h / 2);
    if (borderY >= 0 && borderY <= h) {
      ctx.strokeStyle = 'rgba(245, 158, 11, 0.6)';
      ctx.beginPath();
      ctx.moveTo(0, borderY);
      ctx.lineTo(w, borderY);
      ctx.stroke();
    }

    // Radars & Crates
    for (const r of this.sim.radars) {
      const pt = toMini(r.x, r.z);
      if (!pt) continue;
      ctx.strokeStyle = r.online ? (r.team === 'blue' ? '#38bdf8' : '#ef4444') : '#f97316';
      ctx.strokeRect(pt[0] - 4, pt[1] - 4, 8, 8);
    }
    for (const c of this.sim.crates) {
      if (!c.active) continue;
      const pt = toMini(c.x, c.z);
      if (!pt) continue;
      ctx.fillStyle = '#22c55e';
      ctx.fillRect(pt[0] - 2, pt[1] - 2, 4, 4);
    }

    // Units
    for (const u of this.sim.units) {
      if (!u.alive || u.isPlayer || u.role === 'radar') continue;
      const pt = toMini(u.x, u.z);
      if (!pt) continue;
      ctx.fillStyle = u.team === 'blue' ? '#38bdf8' : '#f87171';
      ctx.beginPath();
      ctx.arc(pt[0], pt[1], u.role === 'ground' ? 2.1 : 3.2, 0, Math.PI * 2);
      ctx.fill();
    }

    // Radar Pings
    for (const ping of this.sim.pings) {
      const pt = toMini(ping.x, ping.z);
      if (!pt) continue;
      ctx.strokeStyle = '#22d3ee';
      ctx.beginPath();
      ctx.arc(pt[0], pt[1], 6, 0, Math.PI * 2);
      ctx.stroke();
    }

    // Player heading chevron
    ctx.save();
    ctx.translate(w / 2, h / 2);
    ctx.rotate(player.yaw);
    ctx.fillStyle = '#facc15';
    ctx.beginPath();
    ctx.moveTo(0, -6);
    ctx.lineTo(4, 5);
    ctx.lineTo(-4, 5);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }
}
