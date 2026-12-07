/**
 * Procedural Web Audio API synthesizer for crisp Balatro-inspired card & anticipation SFX.
 */
export class SoundEngine {
  private ctx: AudioContext | null = null;
  private muted = false;

  setMuted(muted: boolean): void {
    this.muted = muted;
  }

  unlock(): void {
    if (typeof window === 'undefined') return;
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (AudioCtx) {
        this.ctx = new AudioCtx();
      }
    }
    if (this.ctx && this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
  }

  private getContext(): AudioContext | null {
    if (this.muted) return null;
    this.unlock();
    return this.ctx;
  }

  private playNoiseBurst(duration: number, filterFreq: number, gainPeak: number, q = 1.4): void {
    const ctx = this.getContext();
    if (!ctx) return;

    const sampleCount = Math.max(1, Math.floor(ctx.sampleRate * duration));
    const buffer = ctx.createBuffer(1, sampleCount, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < sampleCount; i++) {
      data[i] = (Math.random() * 2 - 1) * Math.exp((-i / sampleCount) * 4);
    }

    const src = ctx.createBufferSource();
    src.buffer = buffer;

    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = filterFreq;
    filter.Q.value = q;

    const gain = ctx.createGain();
    const now = ctx.currentTime;
    gain.gain.setValueAtTime(gainPeak, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + duration);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(ctx.destination);
    src.start(now);
  }

  private playTone(
    freqStart: number,
    freqEnd: number,
    duration: number,
    type: OscillatorType,
    gainPeak: number,
    delay = 0
  ): void {
    const ctx = this.getContext();
    if (!ctx) return;

    const now = ctx.currentTime + delay;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    osc.type = type;
    osc.frequency.setValueAtTime(freqStart, now);
    if (freqEnd !== freqStart) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(20, freqEnd), now + duration);
    }

    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(gainPeak, now + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.001, now + duration);

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + duration + 0.02);
  }

  playHover(): void {
    this.playTone(540, 700, 0.04, 'triangle', 0.04);
  }

  playDeal(): void {
    this.playNoiseBurst(0.055, 2000, 0.13, 1.3);
    this.playTone(300, 460, 0.05, 'sine', 0.045);
  }

  playFlip(): void {
    this.playNoiseBurst(0.08, 2500, 0.16, 1.6);
    this.playTone(420, 660, 0.08, 'triangle', 0.065);
  }

  playShuffle(): void {
    for (let i = 0; i < 6; i++) {
      const ctx = this.getContext();
      if (!ctx) return;
      setTimeout(() => {
        this.playNoiseBurst(0.04, 1600 + i * 160, 0.13, 1.8);
      }, i * 36);
    }
  }

  playAnticipation(): void {
    this.playNoiseBurst(0.05, 1100, 0.08, 2.2);
    this.playTone(250, 340, 0.1, 'sine', 0.05);
  }

  playRevealWindup(): void {
    this.playTone(250, 390, 0.13, 'triangle', 0.05);
  }

  playSkill(): void {
    this.playTone(523.25, 659.25, 0.14, 'triangle', 0.1);
    this.playTone(783.99, 1046.5, 0.18, 'sine', 0.09, 0.06);
  }

  playSwap(): void {
    this.playNoiseBurst(0.14, 1200, 0.16, 0.9);
    this.playTone(380, 620, 0.14, 'sine', 0.08);
    this.playTone(620, 380, 0.14, 'sine', 0.07, 0.08);
  }

  playSlamOk(): void {
    this.playNoiseBurst(0.1, 2200, 0.28, 1.0);
    this.playTone(170, 58, 0.16, 'sine', 0.25);
    this.playTone(587.33, 880, 0.18, 'triangle', 0.12, 0.03);
  }

  playSlamFail(): void {
    this.playTone(205, 125, 0.18, 'triangle', 0.075);
    this.playTone(150, 95, 0.22, 'sawtooth', 0.052, 0.07);
  }

  playWrongSoft(): void {
    this.playTone(230, 175, 0.075, 'triangle', 0.048);
    this.playTone(170, 130, 0.095, 'triangle', 0.042, 0.065);
  }

  playKabulRiser(): void {
    this.playTone(180, 620, 0.28, 'sawtooth', 0.08);
    this.playNoiseBurst(0.24, 900, 0.09, 1.2);
  }

  playKabul(): void {
    this.playTone(130, 42, 0.45, 'sine', 0.28);
    this.playTone(261.63, 261.63, 0.32, 'triangle', 0.11, 0.02);
    this.playTone(392.0, 392.0, 0.32, 'triangle', 0.09, 0.06);
    this.playTone(523.25, 554.37, 0.36, 'sawtooth', 0.06, 0.1);
  }

  playScoreTick(step: number): void {
    const scale = [392.0, 440.0, 493.88, 523.25, 587.33, 659.25, 783.99, 880.0];
    const freq = scale[Math.min(scale.length - 1, Math.max(0, step - 1))] ?? 440;
    this.playTone(freq, freq * 1.04, 0.14, 'triangle', 0.13);
    this.playTone(freq * 2, freq * 2, 0.08, 'sine', 0.06, 0.02);
  }

  playWin(): void {
    const notes = [523.25, 659.25, 783.99, 1046.5];
    notes.forEach((f, idx) => {
      this.playTone(f, f, 0.24, 'triangle', 0.12, idx * 0.085);
    });
  }

  playLose(): void {
    const notes = [349.23, 311.13, 261.63];
    notes.forEach((f, idx) => {
      this.playTone(f, f * 0.96, 0.25, 'triangle', 0.1, idx * 0.11);
    });
  }

  playCoinToss(): void {
    const pings = [760, 920, 820, 980, 880, 1060];
    pings.forEach((f, idx) => {
      this.playTone(f, f * 1.12, 0.065, 'triangle', 0.08, idx * 0.11);
    });
  }

  playCoinLand(): void {
    this.playTone(783.99, 783.99, 0.22, 'triangle', 0.11, 0);
    this.playTone(1046.5, 1046.5, 0.26, 'sine', 0.12, 0.05);
    this.playTone(1567.98, 1567.98, 0.28, 'sine', 0.09, 0.1);
  }

  playUiClick(): void {
    this.playNoiseBurst(0.03, 3200, 0.07, 1.8);
    this.playTone(880, 660, 0.045, 'triangle', 0.05);
  }

  playToggleOn(): void {
    this.playTone(520, 880, 0.09, 'sine', 0.07);
    this.playTone(1100, 1100, 0.07, 'triangle', 0.045, 0.05);
  }

  playToggleOff(): void {
    this.playTone(700, 380, 0.1, 'triangle', 0.06);
  }

  playMenuOpen(): void {
    this.playNoiseBurst(0.12, 1400, 0.06, 1.1);
    this.playTone(300, 540, 0.12, 'sine', 0.05);
  }

  playMenuClose(): void {
    this.playNoiseBurst(0.1, 1100, 0.05, 1.1);
    this.playTone(540, 300, 0.1, 'sine', 0.045);
  }

  playEmotePop(): void {
    this.playTone(520, 780, 0.06, 'sine', 0.055);
    this.playTone(760, 980, 0.07, 'triangle', 0.045, 0.045);
  }

  playReadyThumb(): void {
    this.playTone(587, 620, 0.08, 'triangle', 0.06);
    this.playTone(880, 920, 0.12, 'triangle', 0.065, 0.07);
  }

  handleSoundEvent(name: string, step?: number): void {
    switch (name) {
      case 'ui_click':
        this.playUiClick();
        break;
      case 'toggle_on':
        this.playToggleOn();
        break;
      case 'toggle_off':
        this.playToggleOff();
        break;
      case 'menu_open':
        this.playMenuOpen();
        break;
      case 'menu_close':
        this.playMenuClose();
        break;
      case 'hover':
        this.playHover();
        break;
      case 'deal':
        this.playDeal();
        break;
      case 'flip':
        this.playFlip();
        break;
      case 'shuffle':
        this.playShuffle();
        break;
      case 'anticipation':
        this.playAnticipation();
        break;
      case 'reveal_windup':
        this.playRevealWindup();
        break;
      case 'skill':
        this.playSkill();
        break;
      case 'swap':
        this.playSwap();
        break;
      case 'slam_ok':
        this.playSlamOk();
        break;
      case 'slam_fail':
        this.playSlamFail();
        break;
      case 'wrong_soft':
        this.playWrongSoft();
        break;
      case 'kabul_riser':
        this.playKabulRiser();
        break;
      case 'kabul':
        this.playKabul();
        break;
      case 'score_tick':
        this.playScoreTick(step ?? 1);
        break;
      case 'win':
        this.playWin();
        break;
      case 'lose':
        this.playLose();
        break;
      case 'coin_toss':
        this.playCoinToss();
        break;
      case 'coin_land':
        this.playCoinLand();
        break;
      case 'emote_pop':
        this.playEmotePop();
        break;
      case 'ready_thumb':
        this.playReadyThumb();
        break;
      default:
        break;
    }
  }
}
