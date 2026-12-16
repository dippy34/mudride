// All sound is synthesised with WebAudio: tyres, wind, freehub, impacts, ambience and a small
// generative soundtrack whose key, tempo and instrumentation follow the trail's mood.
import { clamp } from '../core/math';

export interface RideAudio {
  speed: number;
  onGround: boolean;
  /** Surface enum under the rear wheel. */
  surface: number;
  skid: number;
  slip: number;
  coasting: boolean;
  wheelRate: number;
  /** 0..1 how rough the ground is here. */
  rough: number;
}

export type Mood = 'bright' | 'warm' | 'dusty' | 'moody' | 'icy' | 'nocturne';

interface Loop {
  src: AudioBufferSourceNode;
  filter: BiquadFilterNode;
  gain: GainNode;
}

// Surface: Natural, Dirt, Rock, Wood, Mud, Snow, Sand -> [base freq, freq per m/s, Q, gain]
const ROLL: number[][] = [
  [520, 30, 0.7, 0.5],
  [430, 38, 0.8, 0.55],
  [950, 60, 0.9, 0.85],
  [240, 16, 2.6, 1.0],
  [260, 18, 0.8, 0.6],
  [1500, 50, 0.7, 0.45],
  [760, 30, 0.7, 0.55],
];

interface MoodDef {
  bpm: number;
  root: number;
  chords: number[][];
  arp: OscillatorType;
  swing: number;
  kick: number[];
  snare: number[];
  bass: number[];
  bright: number;
}

const MOODS: Record<Mood, MoodDef> = {
  bright: { bpm: 114, root: 50, chords: [[0, 4, 7, 11], [7, 11, 14, 16], [9, 12, 16, 19], [5, 9, 12, 16]], arp: 'triangle', swing: 0, kick: [0, 6, 8, 14], snare: [4, 12], bass: [0, 3, 6, 8, 11, 14], bright: 1 },
  warm: { bpm: 100, root: 53, chords: [[0, 4, 7, 11], [-3, 0, 4, 7], [5, 9, 12, 16], [7, 11, 14, 17]], arp: 'sine', swing: 0.12, kick: [0, 7, 10], snare: [4, 12], bass: [0, 7, 10], bright: 0.8 },
  dusty: { bpm: 106, root: 52, chords: [[0, 3, 7, 10], [5, 9, 12, 16], [0, 3, 7, 10], [-2, 2, 5, 9]], arp: 'triangle', swing: 0.16, kick: [0, 3, 8, 11], snare: [4, 12], bass: [0, 3, 8, 10], bright: 0.75 },
  moody: { bpm: 96, root: 45, chords: [[0, 3, 7, 10], [-4, 0, 3, 7], [3, 7, 10, 14], [-2, 2, 5, 9]], arp: 'sine', swing: 0.08, kick: [0, 10], snare: [4, 12], bass: [0, 6, 10], bright: 0.55 },
  icy: { bpm: 104, root: 48, chords: [[0, 4, 7, 11], [2, 6, 9, 14], [4, 7, 11, 14], [2, 6, 9, 12]], arp: 'sine', swing: 0, kick: [0, 8], snare: [4, 12], bass: [0, 8, 11], bright: 1.1 },
  nocturne: { bpm: 92, root: 49, chords: [[0, 3, 7, 10], [-4, 0, 3, 7], [3, 7, 10, 14], [-2, 2, 5, 10]], arp: 'triangle', swing: 0.1, kick: [0, 7, 10], snare: [4, 12], bass: [0, 7, 10, 14], bright: 0.6 },
};

function mtof(m: number): number {
  return 440 * Math.pow(2, (m - 69) / 12);
}

export class AudioEngine {
  private ctx: AudioContext | null = null;
  private master!: GainNode;
  private sfx!: GainNode;
  private musicBus!: GainNode;
  private ambBus!: GainNode;
  private reverb!: ConvolverNode;
  private white!: AudioBuffer;
  private pink!: AudioBuffer;
  private roll!: Loop;
  private rumble!: Loop;
  private grit!: Loop;
  private wind!: Loop;
  private skid!: Loop;
  private trees!: Loop;
  private rain!: Loop;
  private hub!: { src: AudioBufferSourceNode; gain: GainNode };
  private padFilter!: BiquadFilterNode;
  private delay!: DelayNode;

  private vol = { master: 0.8, music: 0.55, sfx: 0.9 };
  muted = false;
  private mood: MoodDef = MOODS.bright;
  private intensity = 0.2;
  private intensityTarget = 0.2;
  private nextStep = 0;
  private step = 0;
  private musicOn = true;
  private amb = { birds: 0, crickets: 0, wind: 0.3, rain: 0 };
  private birdTimer = 1;
  private cricketTimer = 0.5;
  private duck = 1;
  private offline = false;

  get ready(): boolean {
    return !!this.ctx && this.ctx.state === 'running';
  }

  /** Must be called from a user gesture at least once. */
  unlock(): void {
    if (!this.ctx) {
      try {
        this.build();
      } catch {
        this.ctx = null;
        return;
      }
    }
    // A frame that forbids audio rejects this; the game then simply plays silent.
    if (this.ctx && this.ctx.state === 'suspended') this.ctx.resume().catch(() => undefined);
  }

  suspend(on: boolean): void {
    if (!this.ctx) return;
    if (on && this.ctx.state === 'running') this.ctx.suspend().catch(() => undefined);
    else if (!on && this.ctx.state === 'suspended') this.ctx.resume().catch(() => undefined);
  }

  setVolumes(master: number, music: number, sfx: number): void {
    this.vol = { master, music, sfx };
    this.applyVolumes();
  }

  setMuted(m: boolean): void {
    this.muted = m;
    this.applyVolumes();
  }

  private applyVolumes(): void {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    this.master.gain.setTargetAtTime(this.muted ? 0 : this.vol.master, t, 0.05);
    this.musicBus.gain.setTargetAtTime(this.vol.music * 1.5, t, 0.05);
    this.sfx.gain.setTargetAtTime(this.vol.sfx, t, 0.05);
    this.ambBus.gain.setTargetAtTime(this.vol.sfx * 0.8, t, 0.05);
  }

  private noiseBuffer(seconds: number, pink: boolean): AudioBuffer {
    const ctx = this.ctx!;
    const n = Math.floor(ctx.sampleRate * seconds);
    const buf = ctx.createBuffer(1, n, ctx.sampleRate);
    const d = buf.getChannelData(0);
    let b0 = 0;
    let b1 = 0;
    let b2 = 0;
    for (let i = 0; i < n; i++) {
      const w = Math.random() * 2 - 1;
      if (pink) {
        b0 = 0.99765 * b0 + w * 0.099046;
        b1 = 0.963 * b1 + w * 0.2965164;
        b2 = 0.57 * b2 + w * 1.0526913;
        d[i] = (b0 + b1 + b2 + w * 0.1848) * 0.22;
      } else {
        d[i] = w;
      }
    }
    return buf;
  }

  private loop(buf: AudioBuffer, type: BiquadFilterType, freq: number, q: number, out: AudioNode): Loop {
    const ctx = this.ctx!;
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.loop = true;
    const filter = ctx.createBiquadFilter();
    filter.type = type;
    filter.frequency.value = freq;
    filter.Q.value = q;
    const gain = ctx.createGain();
    gain.gain.value = 0;
    src.connect(filter).connect(gain).connect(out);
    src.start(0, Math.random() * buf.duration);
    return { src, filter, gain };
  }

  /** Build the graph on an offline context instead, so a tool can render and measure the mix. */
  attachOffline(ctx: OfflineAudioContext): void {
    this.offline = true;
    this.build(ctx as unknown as AudioContext);
  }

  private build(given?: AudioContext): void {
    const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = given ?? new AC({ latencyHint: 'interactive' });
    this.ctx = ctx;
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -14;
    comp.knee.value = 18;
    comp.ratio.value = 4;
    comp.attack.value = 0.004;
    comp.release.value = 0.2;
    // A gentle knee on the way out: loud moments round off instead of clipping.
    const shaper = ctx.createWaveShaper();
    const curve = new Float32Array(2049);
    for (let i = 0; i < curve.length; i++) {
      const x = (i / (curve.length - 1)) * 2 - 1;
      const a = Math.abs(x);
      curve[i] = Math.sign(x) * (a < 0.6 ? a : 0.6 + 0.38 * Math.tanh((a - 0.6) / 0.38));
    }
    shaper.curve = curve;
    shaper.oversample = '2x';
    this.master = ctx.createGain();
    this.master.connect(comp).connect(shaper).connect(ctx.destination);
    this.sfx = ctx.createGain();
    this.sfx.connect(this.master);
    this.musicBus = ctx.createGain();
    this.musicBus.connect(this.master);
    this.ambBus = ctx.createGain();
    this.ambBus.connect(this.master);
    this.white = this.noiseBuffer(2.3, false);
    this.pink = this.noiseBuffer(3.1, true);

    // Reverb impulse: decaying noise.
    const len = Math.floor(ctx.sampleRate * 2.2);
    const ir = ctx.createBuffer(2, len, ctx.sampleRate);
    for (let c = 0; c < 2; c++) {
      const d = ir.getChannelData(c);
      for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 2.6);
    }
    this.reverb = ctx.createConvolver();
    this.reverb.buffer = ir;
    const wet = ctx.createGain();
    wet.gain.value = 0.5;
    this.reverb.connect(wet).connect(this.musicBus);
    this.padFilter = ctx.createBiquadFilter();
    this.padFilter.type = 'lowpass';
    this.padFilter.frequency.value = 700;
    this.padFilter.Q.value = 0.4;
    this.padFilter.connect(this.musicBus);
    this.padFilter.connect(this.reverb);
    this.delay = ctx.createDelay(1);
    this.delay.delayTime.value = 0.3;
    const fb = ctx.createGain();
    fb.gain.value = 0.34;
    this.delay.connect(fb).connect(this.delay);
    this.delay.connect(this.musicBus);
    this.delay.connect(this.reverb);

    this.roll = this.loop(this.pink, 'bandpass', 500, 0.8, this.sfx);
    this.rumble = this.loop(this.pink, 'lowpass', 110, 0.7, this.sfx);
    this.grit = this.loop(this.white, 'bandpass', 3200, 0.7, this.sfx);
    this.wind = this.loop(this.white, 'bandpass', 600, 0.5, this.sfx);
    this.skid = this.loop(this.white, 'bandpass', 950, 1.4, this.sfx);
    this.trees = this.loop(this.pink, 'bandpass', 900, 0.35, this.ambBus);
    this.rain = this.loop(this.white, 'highpass', 1800, 0.3, this.ambBus);

    // Freehub: a train of clicks whose playback rate follows the wheel.
    const hb = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
    const hd = hb.getChannelData(0);
    const clicks = 36;
    for (let c = 0; c < clicks; c++) {
      const start = Math.floor((c / clicks) * hd.length);
      const n = Math.floor(ctx.sampleRate * 0.004);
      for (let i = 0; i < n; i++) hd[start + i] = (Math.random() * 2 - 1) * Math.pow(1 - i / n, 2) * (c % 2 ? 0.8 : 1);
    }
    const hs = ctx.createBufferSource();
    hs.buffer = hb;
    hs.loop = true;
    const hf = ctx.createBiquadFilter();
    hf.type = 'highpass';
    hf.frequency.value = 2400;
    const hg = ctx.createGain();
    hg.gain.value = 0;
    hs.connect(hf).connect(hg).connect(this.sfx);
    hs.start();
    this.hub = { src: hs, gain: hg };

    this.nextStep = ctx.currentTime + 0.2;
    this.applyVolumes();
  }

  // --- One-shots ------------------------------------------------------------------------------------

  private env(g: GainNode, t: number, peak: number, attack: number, decay: number): void {
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(Math.max(peak, 0.0002), t + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t + attack + decay);
  }

  private tone(type: OscillatorType, f0: number, f1: number, peak: number, attack: number, decay: number, out: AudioNode, when = 0, pan = 0): void {
    const ctx = this.ctx!;
    const t = ctx.currentTime + when;
    const o = ctx.createOscillator();
    o.type = type;
    o.frequency.setValueAtTime(f0, t);
    if (f1 !== f0) o.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t + attack + decay);
    const g = ctx.createGain();
    this.env(g, t, peak, attack, decay);
    if (pan !== 0 && ctx.createStereoPanner) {
      const p = ctx.createStereoPanner();
      p.pan.value = pan;
      o.connect(g).connect(p).connect(out);
    } else {
      o.connect(g).connect(out);
    }
    o.start(t);
    o.stop(t + attack + decay + 0.05);
  }

  private burst(type: BiquadFilterType, f0: number, f1: number, q: number, peak: number, attack: number, decay: number, out: AudioNode, when = 0): void {
    const ctx = this.ctx!;
    const t = ctx.currentTime + when;
    const s = ctx.createBufferSource();
    s.buffer = this.white;
    const f = ctx.createBiquadFilter();
    f.type = type;
    f.Q.value = q;
    f.frequency.setValueAtTime(f0, t);
    if (f1 !== f0) f.frequency.exponentialRampToValueAtTime(f1, t + attack + decay);
    const g = ctx.createGain();
    this.env(g, t, peak, attack, decay);
    s.connect(f).connect(g).connect(out);
    s.start(t, Math.random() * 1.5);
    s.stop(t + attack + decay + 0.05);
  }

  private bell(midi: number, peak: number, decay: number, when: number, out: AudioNode): void {
    const f = mtof(midi);
    this.tone('sine', f, f, peak, 0.004, decay, out, when);
    this.tone('sine', f * 2.01, f * 2.01, peak * 0.35, 0.004, decay * 0.6, out, when);
    this.tone('triangle', f * 3.0, f * 3.0, peak * 0.12, 0.003, decay * 0.3, out, when);
  }

  /** Play a named effect. `a` is an intensity 0..1 where it applies. */
  play(name: string, a = 1): void {
    if (!this.ctx || (!this.offline && this.ctx.state !== 'running')) return;
    const s = this.sfx;
    a = clamp(a, 0, 1.5);
    switch (name) {
      case 'land':
        this.tone('sine', 120, 42, 0.5 * a + 0.1, 0.004, 0.2, s);
        this.burst('lowpass', 900, 200, 0.6, 0.35 * a + 0.05, 0.003, 0.14, s);
        if (a > 0.6) this.burst('bandpass', 2300, 2300, 9, 0.12 * a, 0.002, 0.08, s, 0.01);
        break;
      case 'bottom':
        this.tone('sine', 150, 50, 0.6, 0.003, 0.16, s);
        this.burst('bandpass', 1900, 1900, 10, 0.25, 0.002, 0.09, s);
        this.burst('bandpass', 3100, 3100, 12, 0.16, 0.002, 0.07, s, 0.02);
        break;
      case 'crash':
        this.tone('sine', 140, 36, 0.9, 0.003, 0.32, s);
        this.burst('lowpass', 1400, 180, 0.6, 0.7, 0.003, 0.4, s);
        for (let i = 0; i < 5; i++) this.burst('bandpass', 1500 + Math.random() * 2600, 1200 + Math.random() * 2000, 11, 0.2 + Math.random() * 0.2, 0.002, 0.07 + Math.random() * 0.1, s, 0.03 + i * (0.05 + Math.random() * 0.07));
        this.burst('bandpass', 700, 420, 1.2, 0.3, 0.02, 0.7, s, 0.1);
        break;
      case 'thump':
        this.tone('sine', 100, 45, 0.35 * a + 0.05, 0.004, 0.14, s);
        this.burst('lowpass', 600, 200, 0.6, 0.2 * a, 0.003, 0.1, s);
        break;
      case 'hop':
        this.burst('bandpass', 500, 1700, 1.1, 0.2 + 0.2 * a, 0.03, 0.2, s);
        this.tone('sine', 190, 90, 0.18, 0.004, 0.09, s);
        break;
      case 'takeoff':
        this.burst('bandpass', 700, 2100, 0.8, 0.1 + 0.16 * a, 0.06, 0.4, s);
        break;
      case 'trick':
        this.burst('bandpass', 900, 3000, 1.6, 0.16, 0.02, 0.16, s);
        break;
      case 'bank': {
        const base = 74 + Math.round(clamp(a, 0, 1) * 7);
        this.bell(base, 0.16, 0.5, 0, s);
        this.bell(base + 4, 0.14, 0.5, 0.07, s);
        this.bell(base + 7, 0.14, 0.7, 0.14, s);
        break;
      }
      case 'lost':
        this.tone('triangle', 330, 150, 0.16, 0.01, 0.35, s);
        break;
      case 'checkpoint':
        this.bell(81, 0.2, 0.5, 0, s);
        this.bell(a >= 0.5 ? 88 : 78, 0.2, 0.9, 0.11, s);
        break;
      case 'finish':
        [74, 78, 81, 86, 90].forEach((n, i) => this.bell(n, 0.2, 1.3, i * 0.1, s));
        this.bell(62, 0.2, 1.6, 0, s);
        break;
      case 'medal':
        [86, 90, 93, 98].forEach((n, i) => this.bell(n, 0.15, 1.0, 0.05 + i * 0.07, s));
        break;
      case 'beep':
        this.tone('triangle', 660, 660, 0.3, 0.005, 0.16, s);
        break;
      case 'go':
        this.tone('triangle', 1320, 1320, 0.32, 0.005, 0.5, s);
        this.tone('sine', 660, 660, 0.2, 0.005, 0.5, s);
        break;
      case 'ui':
        this.tone('triangle', 1250, 900, 0.09, 0.002, 0.05, s);
        break;
      case 'hover':
        this.tone('sine', 1700, 1700, 0.035, 0.002, 0.035, s);
        break;
      case 'back':
        this.tone('triangle', 800, 500, 0.09, 0.002, 0.07, s);
        break;
      case 'buy':
        this.bell(88, 0.18, 0.6, 0, s);
        this.bell(95, 0.18, 0.9, 0.09, s);
        this.burst('highpass', 6000, 6000, 0.5, 0.08, 0.002, 0.2, s);
        break;
      case 'deny':
        this.tone('square', 150, 120, 0.1, 0.005, 0.16, s);
        break;
      case 'respawn':
        this.burst('bandpass', 2400, 500, 1.2, 0.14, 0.02, 0.3, s);
        break;
      case 'splash':
        this.burst('lowpass', 2600, 500, 0.5, 0.5, 0.01, 0.6, s);
        this.burst('highpass', 3500, 5000, 0.5, 0.2, 0.02, 0.5, s, 0.03);
        break;
      case 'nearmiss':
        this.burst('bandpass', 1500, 400, 0.9, 0.2 * a + 0.1, 0.04, 0.22, s);
        break;
      case 'bonk':
        this.tone('sine', 180, 70, 0.4, 0.003, 0.12, s);
        this.burst('lowpass', 1000, 300, 0.7, 0.3, 0.003, 0.12, s);
        break;
    }
  }

  // --- Continuous ---------------------------------------------------------------------------------

  setAmbience(biome: string, night: boolean, rain: number, wind: number): void {
    this.amb.rain = rain;
    this.amb.wind = wind;
    this.amb.crickets = night ? 1 : 0;
    this.amb.birds = night || rain > 0.4 ? 0 : biome === 'desert' ? 0.2 : biome === 'snow' ? 0.15 : 1;
  }

  setMood(mood: Mood): void {
    this.mood = MOODS[mood] ?? MOODS.bright;
  }

  /** 0 = silence, 0.25 = menu, 1 = full ride mix. */
  setIntensity(x: number): void {
    this.intensityTarget = x;
  }

  setMusicEnabled(on: boolean): void {
    this.musicOn = on;
  }

  /** Per-frame update. Pass null when nobody is riding (menus, pause). */
  update(dt: number, ride: RideAudio | null): void {
    const ctx = this.ctx;
    if (!ctx || (!this.offline && ctx.state !== 'running')) return;
    const t = ctx.currentTime;
    const set = (p: AudioParam, v: number, tc = 0.06): void => {
      p.setTargetAtTime(v, t, tc);
    };
    if (ride) {
      const v = ride.speed;
      const r = ROLL[ride.surface] ?? ROLL[1];
      const g = ride.onGround ? Math.pow(clamp(v / 15, 0, 1), 1.15) : 0;
      set(this.roll.filter.frequency, r[0] + r[1] * v);
      set(this.roll.filter.Q, r[2]);
      set(this.roll.gain.gain, g * r[3] * 0.75, 0.04);
      set(this.rumble.gain.gain, g * (0.25 + 0.9 * ride.rough) * 0.45, 0.05);
      set(this.rumble.filter.frequency, 80 + 6 * v + 160 * ride.rough);
      // The crisp top of tyre noise: what tells you how fast the ground is going past.
      set(this.grit.gain.gain, g * r[3] * (0.16 + 0.1 * ride.rough), 0.04);
      set(this.grit.filter.frequency, 2400 + 110 * v);
      set(this.wind.filter.frequency, 380 + 55 * v);
      set(this.wind.gain.gain, Math.pow(clamp(v / 24, 0, 1), 2) * (ride.onGround ? 0.3 : 0.42), 0.12);
      const sk = Math.max(ride.skid, clamp((Math.abs(ride.slip) - 1.2) / 4, 0, 1)) * clamp(v / 5, 0, 1) * (ride.onGround ? 1 : 0);
      set(this.skid.gain.gain, sk * 0.3, 0.03);
      set(this.skid.filter.frequency, 700 + 500 * sk + 20 * v);
      const coast = ride.coasting && v > 1.2 ? clamp(v / 6, 0.3, 1) * 0.085 : 0;
      set(this.hub.gain.gain, coast, 0.05);
      set(this.hub.src.playbackRate, clamp(Math.abs(ride.wheelRate) / 21, 0.35, 3.6), 0.05);
    } else {
      for (const l of [this.roll, this.rumble, this.grit, this.wind, this.skid]) set(l.gain.gain, 0, 0.1);
      set(this.hub.gain.gain, 0, 0.1);
    }

    // Ambience.
    const gust = 0.6 + 0.4 * Math.sin(t * 0.23) * Math.sin(t * 0.071 + 1.3);
    set(this.trees.gain.gain, (0.09 + 0.3 * this.amb.wind) * gust, 0.4);
    set(this.rain.gain.gain, this.amb.rain * 0.12, 0.4);
    this.birdTimer -= dt;
    if (this.birdTimer <= 0 && this.amb.birds > 0) {
      this.birdTimer = (0.7 + Math.random() * 3.2) / this.amb.birds;
      this.bird();
    }
    this.cricketTimer -= dt;
    if (this.cricketTimer <= 0 && this.amb.crickets > 0) {
      this.cricketTimer = 0.35 + Math.random() * 0.9;
      const f = 3900 + Math.random() * 900;
      const pan = Math.random() * 2 - 1;
      for (let i = 0; i < 5; i++) this.tone('sine', f, f, 0.012 + Math.random() * 0.01, 0.004, 0.018, this.ambBus, i * 0.034, pan);
    }

    // Music.
    this.intensity += (this.intensityTarget - this.intensity) * (1 - Math.exp(-1.5 * dt));
    this.duck += (1 - this.duck) * (1 - Math.exp(-2 * dt));
    set(this.padFilter.frequency, 420 + 1500 * this.intensity * this.mood.bright, 0.3);
    if (this.nextStep < t - 0.5) this.nextStep = t + 0.05;
    const stepDur = 60 / this.mood.bpm / 4;
    while (this.nextStep < t + 0.18) {
      if (this.musicOn && this.vol.music > 0.01) this.musicStep(this.step, this.nextStep, stepDur);
      this.step++;
      this.nextStep += stepDur;
    }
  }

  private bird(): void {
    const ctx = this.ctx!;
    const base = 2300 + Math.random() * 2600;
    const pan = Math.random() * 2 - 1;
    const vol = 0.012 + Math.random() * 0.03;
    const n = 1 + Math.floor(Math.random() * 5);
    const style = Math.floor(Math.random() * 3);
    let when = 0;
    for (let i = 0; i < n; i++) {
      const d = 0.05 + Math.random() * 0.09;
      if (style === 0) this.tone('sine', base, base * (1.2 + Math.random() * 0.4), vol, 0.01, d, this.ambBus, when, pan);
      else if (style === 1) this.tone('sine', base * 1.3, base * 0.8, vol, 0.008, d, this.ambBus, when, pan);
      else {
        this.tone('sine', base, base * 1.25, vol, 0.006, d * 0.5, this.ambBus, when, pan);
        this.tone('sine', base * 1.25, base, vol, 0.006, d * 0.5, this.ambBus, when + d * 0.55, pan);
      }
      when += d + 0.03 + Math.random() * 0.08;
    }
    void ctx;
  }

  private musicStep(step: number, t: number, dur: number): void {
    const ctx = this.ctx!;
    const m = this.mood;
    const inten = this.intensity;
    if (inten < 0.02) return;
    // With no drums or bass under them (menus, results) the pad and arpeggio carry the music alone,
    // so they come up to fill the space.
    const solo = 1 + 0.9 * (1 - clamp((inten - 0.2) / 0.4, 0, 1));
    const s16 = step % 16;
    const bar = Math.floor(step / 16);
    const chord = m.chords[bar % m.chords.length];
    const swing = s16 % 2 === 1 ? m.swing * dur : 0;
    const when = Math.max(0, t + swing - ctx.currentTime);

    // Pad: one long chord per bar.
    if (s16 === 0) {
      const len = dur * 16;
      for (let i = 0; i < chord.length; i++) {
        const f = mtof(m.root + chord[i] + 12);
        for (const det of [-6, 7]) {
          const o = ctx.createOscillator();
          o.type = 'sawtooth';
          o.frequency.value = f;
          o.detune.value = det + (Math.random() - 0.5) * 4;
          const g = ctx.createGain();
          const peak = 0.05 * (0.6 + 0.4 * inten) * solo;
          g.gain.setValueAtTime(0.0001, t);
          g.gain.linearRampToValueAtTime(peak, t + len * 0.3);
          g.gain.linearRampToValueAtTime(peak * 0.7, t + len * 0.8);
          g.gain.linearRampToValueAtTime(0.0001, t + len * 1.25);
          o.connect(g).connect(this.padFilter);
          o.start(t);
          o.stop(t + len * 1.3);
        }
      }
    }
    // Arpeggio on eighths (sixteenths when the ride is on).
    const arpOn = s16 % 2 === 0 || (inten > 0.75 && (s16 * 7 + bar * 3) % 5 < 2);
    if (arpOn) {
      const pat = [0, 2, 1, 3, 2, 1, 3, 0];
      const idx = pat[(Math.floor(s16 / 2) + bar) % pat.length] % chord.length;
      const oct = (s16 + bar) % 8 === 6 ? 36 : 24;
      const f = mtof(m.root + chord[idx] + oct);
      const o = ctx.createOscillator();
      o.type = m.arp;
      o.frequency.value = f;
      const g = ctx.createGain();
      const peak = 0.085 * (0.45 + 0.55 * inten) * (s16 % 4 === 0 ? 1.15 : 0.85) * solo;
      const tt = ctx.currentTime + when;
      this.env(g, tt, peak, 0.005, dur * 2.4);
      o.connect(g);
      g.connect(this.musicBus);
      g.connect(this.delay);
      o.start(tt);
      o.stop(tt + dur * 2.6);
    }
    if (inten > 0.4) {
      const lvl = clamp((inten - 0.4) / 0.4, 0, 1);
      // Bass.
      if (m.bass.includes(s16)) {
        const note = m.root + chord[0] - (s16 % 8 === 6 ? 0 : 12);
        const f = mtof(note);
        this.tone('triangle', f, f, 0.2 * lvl, 0.006, dur * 2.2, this.musicBus, when);
        this.tone('sine', f / 2, f / 2, 0.16 * lvl, 0.006, dur * 2.2, this.musicBus, when);
      }
    }
    if (inten > 0.55) {
      const lvl = clamp((inten - 0.55) / 0.3, 0, 1) * this.duck;
      const out = this.musicBus;
      if (m.kick.includes(s16)) {
        this.tone('sine', 150, 42, 0.5 * lvl, 0.002, 0.16, out, when);
      }
      if (m.snare.includes(s16)) {
        this.burst('bandpass', 1900, 1500, 0.8, 0.2 * lvl, 0.002, 0.12, out, when);
        this.tone('triangle', 210, 160, 0.1 * lvl, 0.002, 0.07, out, when);
      }
      if (s16 % 2 === 0 || bar % 4 === 3) this.burst('highpass', 7500, 7500, 0.6, (s16 % 4 === 2 ? 0.07 : 0.035) * lvl, 0.001, s16 % 4 === 2 ? 0.07 : 0.03, out, when);
    }
  }
}
