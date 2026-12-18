import { BattleSimulation, sectorFromX } from '../sim/battleSimulation.ts';
import { ARENA_HALF_D, ARENA_HALF_W, BORDER_Z, SECTOR_X, SECTORS } from '../types.ts';

export class RadarConsole {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D | null;
  private panel: HTMLElement;
  private readoutEl: HTMLElement;
  private selectedTargetId: string | null = null;
  private cursorWorldX = 0;
  private cursorWorldZ: number | null = null;
  private minimized = false;
  private lastServerNote = '';

  constructor(params: {
    canvas: HTMLCanvasElement;
    panel: HTMLElement;
    readoutEl: HTMLElement;
    samBtn: HTMLElement;
    pingBtn: HTMLElement;
    reconBtn: HTMLElement;
    cruiseBtn: HTMLElement;
    minimizeBtn: HTMLElement;
    sim: BattleSimulation;
  }) {
    this.canvas = params.canvas;
    this.ctx = params.canvas.getContext('2d');
    this.panel = params.panel;
    this.readoutEl = params.readoutEl;

    this.canvas.addEventListener('pointerdown', (e) => {
      this.handleCanvasTap(e, params.sim);
    });

    params.samBtn.addEventListener('click', () => {
      const res = params.sim.fireSamAt(this.selectedTargetId);
      this.readoutEl.textContent = res.reason;
    });

    params.pingBtn.addEventListener('click', () => {
      const sector = sectorFromX(this.cursorWorldX);
      const targetZ = this.getCursorZ(params.sim);
      params.sim.pingLocation(
        this.cursorWorldX,
        targetZ,
        `Sector ${sector.toUpperCase()} Priority`,
      );
    });

    params.reconBtn.addEventListener('click', () => {
      const friendlyTeam = params.sim.match.playerTeam;
      const offline = params.sim.radars.find((r) => r.team === friendlyTeam && !r.online);
      const sector = offline ? offline.sector : sectorFromX(this.cursorWorldX);
      params.sim.deployReconDrone(sector);
    });

    params.cruiseBtn.addEventListener('click', () => {
      const targetZ = this.getCursorZ(params.sim);
      const res = params.sim.launchCruiseStrike(this.cursorWorldX, targetZ);
      this.readoutEl.textContent = res.reason;
    });

    params.minimizeBtn.addEventListener('click', () => {
      this.minimized = !this.minimized;
      this.canvas.classList.toggle('hidden', this.minimized);
      params.minimizeBtn.textContent = this.minimized ? 'Expand' : 'Compact';
    });
  }

  private getCursorZ(sim: BattleSimulation): number {
    if (this.cursorWorldZ !== null) return this.cursorWorldZ;
    return sim.match.playerTeam === 'blue' ? 75 : -75;
  }

  private worldToCanvas(wx: number, wz: number, w: number, h: number): [number, number] {
    const nx = (wx + ARENA_HALF_W) / (ARENA_HALF_W * 2);
    const nz = 1 - (wz + ARENA_HALF_D) / (ARENA_HALF_D * 2);
    return [nx * w, nz * h];
  }

  private canvasToWorld(cx: number, cy: number, w: number, h: number): [number, number] {
    const wx = (cx / w) * (ARENA_HALF_W * 2) - ARENA_HALF_W;
    const wz = (1 - cy / h) * (ARENA_HALF_D * 2) - ARENA_HALF_D;
    return [wx, wz];
  }

  private handleCanvasTap(e: PointerEvent, sim: BattleSimulation): void {
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const px = ((e.clientX - rect.left) / rect.width) * this.canvas.width;
    const py = ((e.clientY - rect.top) / rect.height) * this.canvas.height;
    const [wx, wz] = this.canvasToWorld(px, py, this.canvas.width, this.canvas.height);
    this.cursorWorldX = wx;
    this.cursorWorldZ = wz;

    const enemyTeam = sim.match.playerTeam === 'blue' ? 'red' : 'blue';

    // Select nearest visible hostile air or armor unit near tap
    let nearestId: string | null = null;
    let bestD = 32;
    for (const u of sim.units) {
      if (!u.alive || u.team !== enemyTeam || u.role === 'radar') continue;
      const d = Math.hypot(u.x - wx, u.z - wz);
      if (d < bestD) {
        bestD = d;
        nearestId = u.id;
      }
    }
    this.selectedTargetId = nearestId;
    if (nearestId) {
      const unit = sim.units.find((u) => u.id === nearestId);
      if (unit) {
        this.readoutEl.textContent = `LOCKED: ${unit.callsign} (${unit.role.toUpperCase()})`;
      }
    } else {
      this.readoutEl.textContent = `TARGET COORD: X ${Math.round(wx)} / Z ${Math.round(wz)}`;
    }
  }

  render(sim: BattleSimulation): void {
    const isRadar = sim.match.playerRole === 'radar' && sim.match.started && !sim.match.ended;
    this.panel.classList.toggle('hidden', !isRadar);
    if (!isRadar || this.minimized || !this.ctx) return;

    const friendlyTeam = sim.match.playerTeam;
    const enemyTeam = friendlyTeam === 'blue' ? 'red' : 'blue';

    const isAmber = sim.armory.equippedHudTheme === 'desert_amber';
    this.panel.classList.toggle('amber-theme', isAmber);
    const primaryHex = isAmber ? '#f59e0b' : '#22c55e';
    const primaryRgba = isAmber ? 'rgba(245, 158, 11,' : 'rgba(34, 197, 94,';

    const ctx = this.ctx;
    const w = this.canvas.width;
    const h = this.canvas.height;
    ctx.clearRect(0, 0, w, h);

    // Background grid
    ctx.fillStyle = '#07110d';
    ctx.fillRect(0, 0, w, h);

    // Sector vertical lanes
    const sectorBounds: Array<{ id: 'alpha' | 'bravo' | 'charlie'; x0: number; x1: number }> = [
      { id: 'alpha', x0: 0, x1: w * 0.36 },
      { id: 'bravo', x0: w * 0.36, x1: w * 0.64 },
      { id: 'charlie', x0: w * 0.64, x1: w },
    ];

    for (const sb of sectorBounds) {
      const station = sim.radars.find((r) => r.team === friendlyTeam && r.sector === sb.id);
      const reconCovered = sim.match.reconDroneTimer > 0 && sim.match.reconSector === sb.id;
      if (station && !station.online && !reconCovered) {
        ctx.fillStyle = 'rgba(249, 115, 22, 0.12)';
        ctx.fillRect(sb.x0, 0, sb.x1 - sb.x0, h);
        ctx.fillStyle = '#fb923c';
        ctx.font = 'bold 11px monospace';
        ctx.fillText(`${sb.id.toUpperCase()} OFFLINE`, sb.x0 + 8, 22);
      }
    }

    // Concentric range rings
    ctx.strokeStyle = `${primaryRgba} 0.2)`;
    ctx.lineWidth = 1;
    for (const rad of [w * 0.16, w * 0.32, w * 0.48]) {
      ctx.beginPath();
      ctx.arc(w / 2, h / 2, rad, 0, Math.PI * 2);
      ctx.stroke();
    }

    // Border wall line across middle
    const [, borderY] = this.worldToCanvas(0, BORDER_Z, w, h);
    ctx.strokeStyle = 'rgba(245, 158, 11, 0.65)';
    ctx.setLineDash([5, 4]);
    ctx.beginPath();
    ctx.moveTo(0, borderY);
    ctx.lineTo(w, borderY);
    ctx.stroke();
    ctx.setLineDash([]);

    // Rotating radar sweep beam
    const sweepAngle = (sim.timeNow * 1.65) % (Math.PI * 2);
    const sx = w / 2 + Math.cos(sweepAngle) * w * 0.52;
    const sy = h / 2 + Math.sin(sweepAngle) * h * 0.52;
    ctx.strokeStyle = `${primaryRgba} 0.72)`;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(w / 2, h / 2);
    ctx.lineTo(sx, sy);
    ctx.stroke();

    // Draw gates
    for (const sector of SECTORS) {
      const gate = sim.gates.find((g) => g.sector === sector);
      if (!gate) continue;
      const [gx, gy] = this.worldToCanvas(SECTOR_X[sector], BORDER_Z, w, h);
      ctx.fillStyle = gate.breached ? '#22c55e' : '#f59e0b';
      ctx.fillRect(gx - 5, gy - 4, 10, 8);
    }

    // Draw Forward Radar Stations
    for (const r of sim.radars) {
      const [rx, ry] = this.worldToCanvas(r.x, r.z, w, h);
      ctx.strokeStyle = r.online ? (r.team === 'blue' ? '#38bdf8' : '#ef4444') : '#f97316';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(rx, ry, 6, 0, Math.PI * 2);
      ctx.stroke();
    }

    // Draw units (respecting offline friendly radar blind spots for distant enemy ground/air)
    for (const u of sim.units) {
      if (!u.alive || u.role === 'radar') continue;
      if (u.team === enemyTeam) {
        const station = sim.radars.find((r) => r.team === friendlyTeam && r.sector === u.sector);
        const recon = sim.match.reconDroneTimer > 0 && sim.match.reconSector === u.sector;
        const deepInEnemySide = friendlyTeam === 'blue' ? u.z > 20 : u.z < -20;
        if (station && !station.online && !recon && deepInEnemySide) {
          continue;
        }
      }
      const [ux, uy] = this.worldToCanvas(u.x, u.z, w, h);
      ctx.fillStyle = u.team === 'blue' ? '#38bdf8' : '#f87171';
      if (u.role === 'jet') {
        // Aircraft diamond/triangle marker
        ctx.beginPath();
        ctx.moveTo(ux, uy - 6);
        ctx.lineTo(ux + 5, uy + 4);
        ctx.lineTo(ux - 5, uy + 4);
        ctx.closePath();
        ctx.fill();
      } else {
        ctx.beginPath();
        ctx.arc(ux, uy, u.role === 'ground' ? 2.2 : 3.6, 0, Math.PI * 2);
        ctx.fill();
      }

      if (u.id === this.selectedTargetId) {
        ctx.strokeStyle = primaryHex;
        ctx.lineWidth = 2;
        ctx.strokeRect(ux - 8, uy - 8, 16, 16);
      }
    }

    // Draw phantom Decoy Jammer aircraft blips projected by enemy engineers
    for (const d of sim.decoys) {
      if (d.team !== enemyTeam) continue;
      const [dx, dy] = this.worldToCanvas(d.x, d.z, w, h);
      ctx.fillStyle = '#f87171';
      ctx.beginPath();
      ctx.moveTo(dx, dy - 6);
      ctx.lineTo(dx + 5, dy + 4);
      ctx.lineTo(dx - 5, dy + 4);
      ctx.closePath();
      ctx.fill();
    }

    // Draw active SAMs & Cruise missiles
    for (const p of sim.projectiles) {
      if (p.kind !== 'sam' && p.kind !== 'cruise' && p.kind !== 'a2a') continue;
      const [px, py] = this.worldToCanvas(p.x, p.z, w, h);
      ctx.fillStyle = p.kind === 'sam' ? '#22d3ee' : '#facc15';
      ctx.fillRect(px - 2, py - 2, 4, 4);
    }

    const serverNote = sim.getLastRadarStatusNote();
    if (serverNote && serverNote !== this.lastServerNote) {
      this.lastServerNote = serverNote;
      this.readoutEl.textContent = serverNote;
    }

    // Cursor crosshair
    const [cx, cy] = this.worldToCanvas(this.cursorWorldX, this.getCursorZ(sim), w, h);
    ctx.strokeStyle = primaryHex;
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(cx - 7, cy);
    ctx.lineTo(cx + 7, cy);
    ctx.moveTo(cx, cy - 7);
    ctx.lineTo(cx, cy + 7);
    ctx.stroke();
  }
}
