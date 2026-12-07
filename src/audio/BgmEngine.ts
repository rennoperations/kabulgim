/**
 * Original copyright-free procedural winter synth-jazz loop in pure Web Audio API.
 * Inspired by chill icy electric-piano, glockenspiel bell, and bouncy synth-bass vibes
 * with 100% original melody, harmony, and zero external audio assets.
 */

type BgmMood = 'calm' | 'intense';

// 4 bars * 16 sixteenth-note steps = 64 steps at 104 BPM
const STEP_SEC = 60 / 104 / 4;

// Progression in F minor / Ab major feel: Fm9 -> DbMaj9 -> Bbm9 -> Eb13sus4
const CHORDS: ReadonlyArray<readonly number[]> = [
  [53, 60, 63, 67, 68], // Fm9 (F3, C4, Eb4, G4, Ab4)
  [49, 56, 60, 63, 65], // DbMaj9
  [46, 53, 56, 60, 61], // Bbm9
  [51, 58, 63, 65, 67]  // Eb9sus4 -> crisp winter resolve
];

// Bouncy winter bassline per 16th step (null = rest)
const BASS_PATTERN: ReadonlyArray<number | null> = [
  // Bar 1: Fm9
  41, null, null, 41, null, 48, null, 41, null, 44, null, 48, 41, null, 46, null,
  // Bar 2: DbMaj9
  37, null, null, 37, null, 44, null, 37, null, 41, null, 44, 37, null, 43, null,
  // Bar 3: Bbm9
  34, null, null, 34, null, 41, null, 34, null, 37, null, 41, 34, null, 39, null,
  // Bar 4: Eb9sus4
  39, null, null, 39, null, 46, null, 39, null, 43, null, 46, 39, null, 48, null
];

// Icy glockenspiel / music-box melody motif (high octave, crystalline)
const BELL_PATTERN: ReadonlyArray<number | null> = [
  // Bar 1
  77, null, 80, null, 84, null, null, 80, null, 79, null, 80, 77, null, null, null,
  // Bar 2
  73, null, 77, null, 80, null, null, 84, null, 82, null, 80, 77, null, null, null,
  // Bar 3
  70, null, 73, null, 77, null, null, 80, null, 79, null, 77, 75, null, null, null,
  // Bar 4
  75, null, 79, null, 82, null, 84, null, 80, null, 79, null, 77, null, 75, null
];

// Chord stab steps inside each 16-step bar
const CHORD_HIT_STEPS = new Set([0, 6, 10, 14]);

function midiToFreq(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

export class BgmEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private chordFilter: BiquadFilterNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private timerId: ReturnType<typeof setInterval> | null = null;
  private nextStepTime = 0;
  private currentStep = 0;

  private enabled = true;
  private muted = false;
  private mood: BgmMood = 'calm';
  private pageHidden = false;
  private readonly onVisibilityChange = (): void => {
    this.pageHidden = typeof document !== 'undefined' && document.hidden;
    this.syncGain();
  };

  constructor() {
    if (typeof document !== 'undefined') {
      this.pageHidden = document.hidden;
      document.addEventListener('visibilitychange', this.onVisibilityChange);
    }
  }

  unlockAndSync(): void {
    if (typeof window === 'undefined') return;
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return;

      this.ctx = new AudioCtx();
      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = 0;
      this.masterGain.connect(this.ctx.destination);

      this.chordFilter = this.ctx.createBiquadFilter();
      this.chordFilter.type = 'lowpass';
      this.chordFilter.frequency.value = 1650;
      this.chordFilter.Q.value = 0.65;
      this.chordFilter.connect(this.masterGain);

      this.noiseBuffer = this.createNoiseBuffer(this.ctx);
    }

    if (this.ctx.state === 'suspended' && this.shouldPlay()) {
      void this.ctx.resume().catch(() => {});
    }

    if (this.shouldPlay()) {
      this.startLoop();
    }
    this.syncGain();
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (this.shouldPlay()) {
      this.unlockAndSync();
    } else {
      this.syncGain();
      this.stopLoop();
    }
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    if (this.shouldPlay() && this.ctx) {
      if (this.ctx.state === 'suspended') {
        void this.ctx.resume().catch(() => {});
      }
      this.startLoop();
    }
    this.syncGain();
  }

  setMood(mood: BgmMood): void {
    this.mood = mood;
    if (this.chordFilter && this.ctx) {
      const targetFreq = mood === 'intense' ? 2150 : 1650;
      this.chordFilter.frequency.setTargetAtTime(targetFreq, this.ctx.currentTime, 0.35);
    }
  }

  destroy(): void {
    this.stopLoop();
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.onVisibilityChange);
    }
    if (this.ctx && this.ctx.state !== 'closed') {
      void this.ctx.close().catch(() => {});
    }
    this.ctx = null;
    this.masterGain = null;
    this.chordFilter = null;
    this.noiseBuffer = null;
  }

  private shouldPlay(): boolean {
    return this.enabled && !this.muted && !this.pageHidden;
  }

  private syncGain(): void {
    if (!this.ctx || !this.masterGain) return;
    const now = this.ctx.currentTime;
    const target = this.shouldPlay() ? (this.mood === 'intense' ? 0.145 : 0.125) : 0;
    this.masterGain.gain.cancelScheduledValues(now);
    this.masterGain.gain.setTargetAtTime(target, now, 0.08);
  }

  private startLoop(): void {
    if (!this.ctx || this.timerId !== null) return;
    this.nextStepTime = Math.max(this.nextStepTime, this.ctx.currentTime + 0.05);
    this.timerId = setInterval(() => this.schedulerTick(), 65);
  }

  private stopLoop(): void {
    if (this.timerId !== null) {
      clearInterval(this.timerId);
      this.timerId = null;
    }
  }

  private schedulerTick(): void {
    if (!this.ctx || !this.shouldPlay()) return;
    if (this.ctx.state === 'suspended') return;

    const horizon = this.ctx.currentTime + 0.18;
    if (this.nextStepTime < this.ctx.currentTime - 0.3) {
      // Catch up cleanly after tab sleep without playing a burst of notes.
      this.nextStepTime = this.ctx.currentTime + 0.03;
    }

    while (this.nextStepTime < horizon) {
      this.scheduleStep(this.currentStep, this.nextStepTime);
      this.nextStepTime += STEP_SEC;
      this.currentStep = (this.currentStep + 1) % 64;
    }
  }

  private scheduleStep(step: number, time: number): void {
    const bar = Math.floor(step / 16);
    const beatStep = step % 16;

    // 1. Soft brushed kick & crisp rim/hat pulse
    if (beatStep === 0 || beatStep === 10) {
      this.triggerSoftKick(time);
    }
    if (beatStep === 4 || beatStep === 12) {
      this.triggerSoftRim(time);
    }
    if (beatStep % 2 === 0 || this.mood === 'intense') {
      const hatGain = beatStep % 4 === 2 ? 0.035 : 0.018;
      this.triggerBrushHat(time, hatGain);
    }

    // 2. Warm Rhodes/EP chill chord comping
    if (CHORD_HIT_STEPS.has(beatStep)) {
      const chord = CHORDS[bar] ?? CHORDS[0]!;
      const holdSec = beatStep === 0 ? STEP_SEC * 4.5 : STEP_SEC * 2.2;
      this.triggerRhodesChord(chord, time, holdSec, beatStep === 0 ? 0.16 : 0.11);
    }

    // 3. Bouncy PS2-era synth bass
    const bassMidi = BASS_PATTERN[step];
    if (bassMidi !== null && bassMidi !== undefined) {
      this.triggerBass(bassMidi, time, STEP_SEC * 1.45);
    }

    // 4. Icy glockenspiel / snow bell melody
    const bellMidi = BELL_PATTERN[step];
    if (bellMidi !== null && bellMidi !== undefined) {
      this.triggerFrostBell(bellMidi, time, STEP_SEC * 2.4);
      if (this.mood === 'intense') {
        this.triggerFrostBell(bellMidi + 7, time + 0.015, STEP_SEC * 1.5, 0.06);
      }
    }
  }

  private createNoiseBuffer(ctx: AudioContext): AudioBuffer {
    const len = Math.floor(ctx.sampleRate * 0.12);
    const buffer = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < len; i++) {
      data[i] = Math.random() * 2 - 1;
    }
    return buffer;
  }

  private triggerRhodesChord(
    notes: readonly number[],
    time: number,
    durationSec: number,
    totalGain: number
  ): void {
    if (!this.ctx || !this.chordFilter) return;
    const perNote = totalGain / notes.length;

    for (let idx = 0; idx < notes.length; idx++) {
      const freq = midiToFreq(notes[idx]!);
      const osc = this.ctx.createOscillator();
      const tint = this.ctx.createOscillator();
      const tintGain = this.ctx.createGain();
      const env = this.ctx.createGain();

      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, time);
      osc.detune.setValueAtTime((idx - 2) * 3.5, time);

      // Gentle electric-piano tine overtone on attack
      tint.type = 'triangle';
      tint.frequency.setValueAtTime(freq * 2, time);
      tintGain.gain.setValueAtTime(0.24, time);
      tintGain.gain.exponentialRampToValueAtTime(0.01, time + 0.09);

      env.gain.setValueAtTime(0.0001, time);
      env.gain.linearRampToValueAtTime(perNote, time + 0.014);
      env.gain.exponentialRampToValueAtTime(0.0001, time + durationSec);

      osc.connect(env);
      tint.connect(tintGain).connect(env);
      env.connect(this.chordFilter);

      osc.start(time);
      tint.start(time);
      osc.stop(time + durationSec + 0.02);
      tint.stop(time + durationSec + 0.02);
    }
  }

  private triggerBass(midi: number, time: number, durationSec: number): void {
    if (!this.ctx || !this.masterGain) return;
    const freq = midiToFreq(midi);
    const osc = this.ctx.createOscillator();
    const sub = this.ctx.createOscillator();
    const filter = this.ctx.createBiquadFilter();
    const env = this.ctx.createGain();

    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(freq, time);
    sub.type = 'triangle';
    sub.frequency.setValueAtTime(freq, time);

    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(680, time);
    filter.frequency.exponentialRampToValueAtTime(260, time + durationSec);
    filter.Q.value = 1.6;

    env.gain.setValueAtTime(0.0001, time);
    env.gain.linearRampToValueAtTime(0.19, time + 0.01);
    env.gain.exponentialRampToValueAtTime(0.0001, time + durationSec);

    osc.connect(filter);
    sub.connect(filter);
    filter.connect(env).connect(this.masterGain);

    osc.start(time);
    sub.start(time);
    osc.stop(time + durationSec + 0.02);
    sub.stop(time + durationSec + 0.02);
  }

  private triggerFrostBell(midi: number, time: number, durationSec: number, vol = 0.12): void {
    if (!this.ctx || !this.masterGain) return;
    const freq = midiToFreq(midi);
    const carrier = this.ctx.createOscillator();
    const shimmer = this.ctx.createOscillator();
    const shimmerGain = this.ctx.createGain();
    const env = this.ctx.createGain();

    carrier.type = 'sine';
    carrier.frequency.setValueAtTime(freq, time);

    shimmer.type = 'sine';
    shimmer.frequency.setValueAtTime(freq * 3.0, time);
    shimmerGain.gain.setValueAtTime(0.18, time);
    shimmerGain.gain.exponentialRampToValueAtTime(0.001, time + 0.08);

    env.gain.setValueAtTime(0.0001, time);
    env.gain.linearRampToValueAtTime(vol, time + 0.008);
    env.gain.exponentialRampToValueAtTime(0.0001, time + durationSec);

    carrier.connect(env);
    shimmer.connect(shimmerGain).connect(env);
    env.connect(this.masterGain);

    carrier.start(time);
    shimmer.start(time);
    carrier.stop(time + durationSec + 0.02);
    shimmer.stop(time + durationSec + 0.02);
  }

  private triggerSoftKick(time: number): void {
    if (!this.ctx || !this.masterGain) return;
    const osc = this.ctx.createOscillator();
    const env = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(118, time);
    osc.frequency.exponentialRampToValueAtTime(46, time + 0.09);

    env.gain.setValueAtTime(0.0001, time);
    env.gain.linearRampToValueAtTime(0.18, time + 0.006);
    env.gain.exponentialRampToValueAtTime(0.0001, time + 0.11);

    osc.connect(env).connect(this.masterGain);
    osc.start(time);
    osc.stop(time + 0.13);
  }

  private triggerSoftRim(time: number): void {
    if (!this.ctx || !this.masterGain) return;
    const osc = this.ctx.createOscillator();
    const env = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(640, time);
    osc.frequency.exponentialRampToValueAtTime(360, time + 0.035);

    env.gain.setValueAtTime(0.0001, time);
    env.gain.linearRampToValueAtTime(0.055, time + 0.003);
    env.gain.exponentialRampToValueAtTime(0.0001, time + 0.04);

    osc.connect(env).connect(this.masterGain);
    osc.start(time);
    osc.stop(time + 0.05);
  }

  private triggerBrushHat(time: number, gainAmt: number): void {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer) return;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;

    const filter = this.ctx.createBiquadFilter();
    filter.type = 'highpass';
    filter.frequency.value = 6400;

    const env = this.ctx.createGain();
    env.gain.setValueAtTime(0.0001, time);
    env.gain.linearRampToValueAtTime(gainAmt, time + 0.003);
    env.gain.exponentialRampToValueAtTime(0.0001, time + 0.045);

    src.connect(filter).connect(env).connect(this.masterGain);
    src.start(time);
    src.stop(time + 0.06);
  }
}
