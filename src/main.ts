import './styles/main.css';
import { SoundEngine } from './audio/soundEngine.ts';
import { MultiplayerClient } from './net/multiplayerClient.ts';
import { BattleSimulation } from './sim/battleSimulation.ts';
import { HudController } from './ui/hudController.ts';
import { RadarConsole } from './ui/radarConsole.ts';
import { TouchControls } from './ui/touchControls.ts';
import { BattlefieldScene } from './world/battlefieldScene.ts';

function bootstrap(): void {
  const canvas = document.getElementById('battlefield-canvas') as HTMLCanvasElement;
  const sound = new SoundEngine();
  const net = new MultiplayerClient();
  net.connect();

  const sim = new BattleSimulation(sound, net);
  const scene = new BattlefieldScene(canvas);

  const hud = new HudController(sim, (camo) => {
    scene.setCamo(camo);
  });

  const radarConsole = new RadarConsole({
    canvas: document.getElementById('radar-console-canvas') as HTMLCanvasElement,
    panel: document.getElementById('radar-console-panel')!,
    readoutEl: document.getElementById('radar-target-readout')!,
    samBtn: document.getElementById('btn-sam-fire')!,
    pingBtn: document.getElementById('btn-radar-ping')!,
    reconBtn: document.getElementById('btn-recon-drone')!,
    cruiseBtn: document.getElementById('btn-cruise-strike')!,
    minimizeBtn: document.getElementById('btn-radar-minimize')!,
    sim,
  });

  const controls = new TouchControls({
    joystickEl: document.getElementById('touch-joystick')!,
    knobEl: document.getElementById('joystick-knob')!,
    aimPadEl: document.getElementById('aim-pad')!,
    fireBtn: document.getElementById('btn-fire')!,
    secondaryBtn: document.getElementById('btn-secondary')!,
    repairBtn: document.getElementById('btn-repair-action')!,
    breachBtn: document.getElementById('btn-breach-action')!,
    flareBtn: document.getElementById('btn-flare')!,
    camBtn: document.getElementById('btn-cam-toggle')!,
    callbacks: {
      onFirstInteraction: () => sound.unlock(),
      onCycleWeapon: (slot) => sim.setGroundWeapon(slot),
      onToggleCamera: () => sim.toggleCameraMode(),
      onQuickRepair: () => {
        if (sim.match.playerRole === 'ground' && sim.armory.equippedTool === 'repair_drone') {
          if (sim.resources.droneActiveTimer <= 0) {
            sim.resources.droneActiveTimer = 25;
            sound.playRadarPing();
            sim.pushComms(
              net.getCallsign(),
              'ground',
              'Autonomous Repair Drone deployed!',
              'alert',
              0,
            );
          }
        }
      },
      onQuickBreach: () => {
        const player = sim.getPlayerUnit();
        if (player && sim.match.playerRole === 'ground') {
          sim.tryPlantBreachCharge(player);
        }
      },
      onQuickFlare: () => {
        const player = sim.getPlayerUnit();
        if (player && sim.match.playerRole === 'ground' && sim.armory.equippedTool === 'decoy_jammer') {
          sim.triggerDecoyJammer(player);
        }
      },
    },
  });

  let lastTime = performance.now();
  const frame = (now: number) => {
    const dt = (now - lastTime) / 1000;
    lastTime = now;

    const input = controls.consumeInput();
    sim.step(dt, input);

    scene.syncAndRender({
      units: sim.units,
      radars: sim.radars,
      gates: sim.gates,
      hqs: sim.hqs,
      crates: sim.crates,
      projectiles: sim.projectiles,
      explosions: sim.explosions,
      pings: sim.pings,
      repairBeam: sim.repairBeam,
      droneActive: sim.resources.droneActiveTimer > 0,
      playerUnit: sim.getPlayerUnit(),
      playerTeam: sim.match.playerTeam,
      playerRole: sim.match.playerRole,
      cameraMode: sim.match.cameraMode,
      dt,
      timeNow: sim.timeNow,
    });

    hud.update();
    radarConsole.render(sim);

    requestAnimationFrame(frame);
  };

  requestAnimationFrame(frame);
}

bootstrap();
