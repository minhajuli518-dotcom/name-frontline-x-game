export class SoundEngine {
  private ctx: AudioContext | null = null;
  private muted = false;
  private lastWarningAt = 0;
  private lastWeldAt = 0;

  isMuted(): boolean {
    return this.muted;
  }

  setMuted(value: boolean): void {
    this.muted = value;
  }

  toggleMuted(): boolean {
    this.muted = !this.muted;
    return this.muted;
  }

  unlock(): void {
    try {
      const ctx = this.ensureContext();
      if (ctx && ctx.state === 'suspended') {
        void ctx.resume();
      }
    } catch {
      // Ignore in headless or locked audio environments
    }
  }

  private ensureContext(): AudioContext | null {
    if (this.muted) return null;
    if (typeof window === 'undefined') return null;
    try {
      if (!this.ctx) {
        const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (!AudioCtx) return null;
        this.ctx = new AudioCtx();
      }
      if (this.ctx.state === 'suspended') {
        void this.ctx.resume();
      }
      return this.ctx;
    } catch {
      return null;
    }
  }

  private playTone(
    type: OscillatorType,
    startFreq: number,
    endFreq: number,
    duration: number,
    gainPeak: number,
  ): void {
    try {
      const ctx = this.ensureContext();
      if (!ctx) return;
      const now = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(startFreq, now);
      osc.frequency.exponentialRampToValueAtTime(Math.max(25, endFreq), now + duration);
      gain.gain.setValueAtTime(0.001, now);
      gain.gain.linearRampToValueAtTime(gainPeak, now + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + duration + 0.02);
    } catch {
      // Ignore audio errors
    }
  }

  private playNoise(duration: number, filterFreq: number, gainPeak: number): void {
    try {
      const ctx = this.ensureContext();
      if (!ctx) return;
      const sampleRate = ctx.sampleRate;
      const len = Math.max(1, Math.floor(sampleRate * duration));
      const buffer = ctx.createBuffer(1, len, sampleRate);
      const data = buffer.getChannelData(0);
      for (let i = 0; i < len; i++) {
        data[i] = (Math.random() * 2 - 1) * (1 - i / len);
      }
      const source = ctx.createBufferSource();
      source.buffer = buffer;

      const filter = ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.value = filterFreq;
      filter.Q.value = 1.2;

      const gain = ctx.createGain();
      gain.gain.setValueAtTime(gainPeak, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + duration);

      source.connect(filter);
      filter.connect(gain);
      gain.connect(ctx.destination);
      source.start();
    } catch {
      // Ignore audio errors
    }
  }

  playRifle(): void {
    this.playNoise(0.075, 1600, 0.09);
    this.playTone('triangle', 220, 75, 0.06, 0.07);
  }

  playCannon(): void {
    this.playNoise(0.32, 320, 0.18);
    this.playTone('sawtooth', 135, 32, 0.34, 0.16);
  }

  playRocket(): void {
    this.playNoise(0.24, 950, 0.12);
    this.playTone('sawtooth', 360, 140, 0.22, 0.08);
  }

  playSamLaunch(): void {
    this.playNoise(0.36, 1200, 0.16);
    this.playTone('sawtooth', 540, 220, 0.35, 0.11);
  }

  playExplosion(intensity = 1): void {
    const clamped = Math.min(1.6, Math.max(0.35, intensity));
    this.playNoise(0.42 * clamped, 240, 0.22 * clamped);
    this.playTone('sine', 110, 28, 0.4 * clamped, 0.2 * clamped);
  }

  playRadarPing(): void {
    this.playTone('sine', 1240, 980, 0.14, 0.08);
  }

  playMissileWarning(): void {
    const now = Date.now();
    if (now - this.lastWarningAt < 550) return;
    this.lastWarningAt = now;
    this.playTone('square', 920, 920, 0.08, 0.06);
  }

  playRepairWeld(): void {
    const now = Date.now();
    if (now - this.lastWeldAt < 220) return;
    this.lastWeldAt = now;
    this.playNoise(0.11, 2900, 0.05);
    this.playTone('sawtooth', 780, 620, 0.09, 0.04);
  }

  playRadioStatic(): void {
    this.playNoise(0.18, 2200, 0.08);
  }

  playBreachAlarm(): void {
    this.playTone('sawtooth', 520, 390, 0.28, 0.11);
  }
}
