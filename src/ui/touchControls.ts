import type { ControlInput } from '../types.ts';

export interface TouchControlCallbacks {
  onCycleWeapon?: (slot: 'rifle' | 'stinger' | 'repair') => void;
  onToggleCamera?: () => void;
  onQuickRepair?: () => void;
  onQuickBreach?: () => void;
  onQuickFlare?: () => void;
  onFirstInteraction?: () => void;
}

export class TouchControls {
  private keys = new Set<string>();
  private joyX = 0;
  private joyY = 0;
  private joyPointerId: number | null = null;

  private aimPointerId: number | null = null;
  private lastAimX = 0;
  private lastAimY = 0;
  private pendingYaw = 0;
  private pendingPitch = 0;

  private touchFirePrimary = false;
  private touchFireSecondary = false;
  private touchRepairHold = false;
  private oneShotBreach = false;
  private oneShotFlare = false;
  private mouseFirePrimary = false;
  private mouseFireSecondary = false;

  private joystickEl: HTMLElement;
  private knobEl: HTMLElement;
  private aimPadEl: HTMLElement;
  private callbacks: TouchControlCallbacks;

  constructor(params: {
    joystickEl: HTMLElement;
    knobEl: HTMLElement;
    aimPadEl: HTMLElement;
    fireBtn: HTMLElement;
    secondaryBtn: HTMLElement;
    repairBtn: HTMLElement;
    breachBtn: HTMLElement;
    flareBtn: HTMLElement;
    camBtn: HTMLElement;
    callbacks: TouchControlCallbacks;
  }) {
    this.joystickEl = params.joystickEl;
    this.knobEl = params.knobEl;
    this.aimPadEl = params.aimPadEl;
    this.callbacks = params.callbacks;

    this.bindKeyboard();
    this.bindJoystick();
    this.bindAimPad();
    this.bindActionButtons(params);
  }

  private bindKeyboard(): void {
    window.addEventListener('keydown', (e) => {
      if (
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement
      ) {
        return;
      }
      this.callbacks.onFirstInteraction?.();
      this.keys.add(e.code);

      if (e.code === 'Digit1') this.callbacks.onCycleWeapon?.('rifle');
      if (e.code === 'Digit2') this.callbacks.onCycleWeapon?.('stinger');
      if (e.code === 'Digit3') this.callbacks.onCycleWeapon?.('repair');
      if (e.code === 'KeyV') this.callbacks.onToggleCamera?.();
      if (e.code === 'KeyE') {
        this.touchRepairHold = true;
        this.callbacks.onQuickRepair?.();
      }
      if (e.code === 'KeyF') {
        this.oneShotBreach = true;
        this.oneShotFlare = true;
        this.callbacks.onQuickBreach?.();
        this.callbacks.onQuickFlare?.();
      }
    });

    window.addEventListener('keyup', (e) => {
      this.keys.delete(e.code);
      if (e.code === 'KeyE') this.touchRepairHold = false;
    });
  }

  private bindJoystick(): void {
    const updateStick = (clientX: number, clientY: number) => {
      const rect = this.joystickEl.getBoundingClientRect();
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;
      const maxR = Math.max(24, rect.width * 0.42);
      const dx = clientX - cx;
      const dy = clientY - cy;
      const dist = Math.hypot(dx, dy);
      const clampedDist = Math.min(maxR, dist);
      const angle = Math.atan2(dy, dx);
      const nx = dist > 4 ? (Math.cos(angle) * clampedDist) / maxR : 0;
      const ny = dist > 4 ? (Math.sin(angle) * clampedDist) / maxR : 0;

      this.joyX = nx;
      this.joyY = -ny;
      this.knobEl.style.transform = `translate(${nx * maxR * 0.72}px, ${ny * maxR * 0.72}px)`;
    };

    const resetStick = () => {
      this.joyPointerId = null;
      this.joyX = 0;
      this.joyY = 0;
      this.knobEl.style.transform = 'translate(0px, 0px)';
    };

    this.joystickEl.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      this.callbacks.onFirstInteraction?.();
      this.joyPointerId = e.pointerId;
      try {
        this.joystickEl.setPointerCapture(e.pointerId);
      } catch {
        // Ignore capture errors
      }
      updateStick(e.clientX, e.clientY);
    });

    this.joystickEl.addEventListener('pointermove', (e) => {
      if (e.pointerId !== this.joyPointerId) return;
      updateStick(e.clientX, e.clientY);
    });

    this.joystickEl.addEventListener('pointerup', (e) => {
      if (e.pointerId === this.joyPointerId) resetStick();
    });
    this.joystickEl.addEventListener('pointercancel', (e) => {
      if (e.pointerId === this.joyPointerId) resetStick();
    });
  }

  private bindAimPad(): void {
    this.aimPadEl.addEventListener('pointerdown', (e) => {
      this.callbacks.onFirstInteraction?.();
      if (e.pointerType === 'mouse' && e.button === 0) {
        this.mouseFirePrimary = true;
        this.aimPointerId = e.pointerId;
        this.lastAimX = e.clientX;
        this.lastAimY = e.clientY;
        try {
          this.aimPadEl.setPointerCapture(e.pointerId);
        } catch {
          // Ignore capture errors
        }
        return;
      }
      if (e.pointerType === 'mouse' && e.button === 2) {
        this.mouseFireSecondary = true;
        return;
      }
      this.aimPointerId = e.pointerId;
      this.lastAimX = e.clientX;
      this.lastAimY = e.clientY;
    });

    this.aimPadEl.addEventListener('pointermove', (e) => {
      if (e.pointerId !== this.aimPointerId) return;
      const dx = e.clientX - this.lastAimX;
      const dy = e.clientY - this.lastAimY;
      this.lastAimX = e.clientX;
      this.lastAimY = e.clientY;
      this.pendingYaw -= dx * 0.0055;
      this.pendingPitch -= dy * 0.0042;
    });

    const releaseAim = (e: PointerEvent) => {
      if (e.pointerId === this.aimPointerId) {
        this.aimPointerId = null;
      }
      if (e.button === 0 || e.type === 'pointercancel') this.mouseFirePrimary = false;
      if (e.button === 2 || e.type === 'pointercancel') this.mouseFireSecondary = false;
    };

    this.aimPadEl.addEventListener('pointerup', releaseAim);
    this.aimPadEl.addEventListener('pointercancel', releaseAim);
    this.aimPadEl.addEventListener('contextmenu', (e) => e.preventDefault());

    window.addEventListener('blur', () => {
      this.mouseFirePrimary = false;
      this.mouseFireSecondary = false;
      this.touchFirePrimary = false;
      this.touchFireSecondary = false;
      this.touchRepairHold = false;
      this.aimPointerId = null;
      this.keys.clear();
    });
  }

  private bindActionButtons(params: {
    fireBtn: HTMLElement;
    secondaryBtn: HTMLElement;
    repairBtn: HTMLElement;
    breachBtn: HTMLElement;
    flareBtn: HTMLElement;
    camBtn: HTMLElement;
  }): void {
    const bindHold = (el: HTMLElement, onChange: (active: boolean) => void) => {
      el.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        this.callbacks.onFirstInteraction?.();
        onChange(true);
      });
      const stop = () => onChange(false);
      el.addEventListener('pointerup', stop);
      el.addEventListener('pointercancel', stop);
      el.addEventListener('pointerleave', stop);
    };

    bindHold(params.fireBtn, (v) => {
      this.touchFirePrimary = v;
    });
    bindHold(params.secondaryBtn, (v) => {
      this.touchFireSecondary = v;
    });
    bindHold(params.repairBtn, (v) => {
      this.touchRepairHold = v;
      if (v) this.callbacks.onQuickRepair?.();
    });

    params.breachBtn.addEventListener('click', () => {
      this.callbacks.onFirstInteraction?.();
      this.oneShotBreach = true;
      this.callbacks.onQuickBreach?.();
    });

    params.flareBtn.addEventListener('click', () => {
      this.callbacks.onFirstInteraction?.();
      this.oneShotFlare = true;
      this.callbacks.onQuickFlare?.();
    });

    params.camBtn.addEventListener('click', () => {
      this.callbacks.onFirstInteraction?.();
      this.callbacks.onToggleCamera?.();
    });
  }

  consumeInput(): ControlInput {
    let kbX = 0;
    let kbY = 0;
    if (this.keys.has('KeyA') || this.keys.has('ArrowLeft')) kbX -= 1;
    if (this.keys.has('KeyD') || this.keys.has('ArrowRight')) kbX += 1;
    if (this.keys.has('KeyW') || this.keys.has('ArrowUp')) kbY += 1;
    if (this.keys.has('KeyS') || this.keys.has('ArrowDown')) kbY -= 1;

    const moveX = Math.abs(this.joyX) > 0.08 ? this.joyX : kbX;
    const moveY = Math.abs(this.joyY) > 0.08 ? this.joyY : kbY;

    const aimDeltaYaw = this.pendingYaw;
    const aimDeltaPitch = this.pendingPitch;
    this.pendingYaw = 0;
    this.pendingPitch = 0;

    const breachPressed = this.oneShotBreach;
    const flarePressed = this.oneShotFlare;
    this.oneShotBreach = false;
    this.oneShotFlare = false;

    return {
      moveX,
      moveY,
      aimDeltaYaw,
      aimDeltaPitch,
      firingPrimary: this.touchFirePrimary || this.mouseFirePrimary || this.keys.has('Space'),
      firingSecondary:
        this.touchFireSecondary || this.mouseFireSecondary || this.keys.has('KeyQ'),
      repairPressed: this.touchRepairHold,
      breachPressed,
      flarePressed,
      sprint: this.keys.has('ShiftLeft') || this.keys.has('ShiftRight') || Math.abs(this.joyY) > 0.85,
    };
  }
}
