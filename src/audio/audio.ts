// Procedural WebAudio: riding loops (tyres, wind, freewheel, skid), one-shot effects, ambience beds.
// Nothing is loaded from files; every sound is synthesised.
import { settings } from '../core/settings';
import type { SurfaceMat } from '../world/types';
import { Music, type MusicStyle } from './music';

export type Sfx =
  | 'pop' | 'land' | 'crash' | 'trick' | 'bigTrick' | 'coin' | 'checkpoint' | 'count' | 'go' | 'finish' | 'medal'
  | 'click' | 'hover' | 'back' | 'splash' | 'whoosh' | 'fail' | 'unlock' | 'shutter' | 'bump';

export interface RideSound {
  speed: number; contactF: boolean; contactR: boolean; mat: SurfaceMat; skid: number; air: boolean;
  pedalling: boolean; wheelOmega: number; rough: number; wet: number;
}

const SURF: Record<string, { f: number; q: number; g: number; crackle: number; hollow: number }> = {
  dirt: { f: 520, q: 0.7, g: 1, crackle: 0.15, hollow: 0 },
  loam: { f: 380, q: 0.6, g: 0.9, crackle: 0.1, hollow: 0 },
  grass: { f: 700, q: 0.5, g: 0.7, crackle: 0.05, hollow: 0 },
  gravel: { f: 1500, q: 0.5, g: 1.2, crackle: 0.9, hollow: 0 },
  rock: { f: 950, q: 0.8, g: 1.0, crackle: 0.45, hollow: 0 },
  sand: { f: 300, q: 0.4, g: 0.8, crackle: 0.2, hollow: 0 },
  snow: { f: 2300, q: 0.6, g: 0.8, crackle: 0.6, hollow: 0 },
  mud: { f: 240, q: 0.9, g: 1.0, crackle: 0.05, hollow: 0 },
  wood: { f: 330, q: 2.2, g: 1.2, crackle: 0.2, hollow: 1 },
  metal: { f: 900, q: 3.5, g: 0.9, crackle: 0.3, hollow: 0.6 },
  concrete: { f: 1100, q: 0.5, g: 0.8, crackle: 0.2, hollow: 0 },
  asphalt: { f: 800, q: 0.45, g: 0.7, crackle: 0.05, hollow: 0 },
  ice: { f: 2600, q: 0.6, g: 0.5, crackle: 0.1, hollow: 0 },
};

export class AudioEngine {
  ctx: AudioContext | null = null;
  private master!: GainNode;
  private sfx!: GainNode;
  private amb!: GainNode;
  private musicBus!: GainNode;
  private noise!: AudioBuffer;
  private brown!: AudioBuffer;
  // ride loop nodes
  private rollSrc: AudioBufferSourceNode | null = null;
  private rollF!: BiquadFilterNode;
  private rollF2!: BiquadFilterNode;
  private rollG!: GainNode;
  private windF!: BiquadFilterNode;
  private windG!: GainNode;
  private skidF!: BiquadFilterNode;
  private skidG!: GainNode;
  private nextTick = 0;
  private nextCrackle = 0;
  private ambNodes: AudioNode[] = [];
  private ambTimer: number | null = null;
  private ambId = '';
  music: Music | null = null;
  private rideOn = false;
  unlocked = false;

  /** Must be called from a user gesture. */
  unlock() {
    if (this.ctx) { if (this.ctx.state === 'suspended') this.ctx.resume(); return; }
    const AC = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AC) return;
    let ctx: AudioContext;
    try { ctx = new AC({ latencyHint: 'interactive' }); } catch { return; }
    this.ctx = ctx;
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -14; comp.knee.value = 12; comp.ratio.value = 4; comp.attack.value = 0.004; comp.release.value = 0.2;
    comp.connect(ctx.destination);
    this.master = ctx.createGain(); this.master.connect(comp);
    this.sfx = ctx.createGain(); this.sfx.connect(this.master);
    this.amb = ctx.createGain(); this.amb.connect(this.master);
    this.musicBus = ctx.createGain(); this.musicBus.connect(this.master);
    this.applyVolumes();
    settings.onChange(() => this.applyVolumes());
    const sr = ctx.sampleRate;
    this.noise = ctx.createBuffer(1, sr * 2, sr);
    const nd = this.noise.getChannelData(0);
    for (let i = 0; i < nd.length; i++) nd[i] = Math.random() * 2 - 1;
    this.brown = ctx.createBuffer(1, sr * 2, sr);
    const bd = this.brown.getChannelData(0);
    let last = 0;
    for (let i = 0; i < bd.length; i++) { last = (last + 0.02 * (Math.random() * 2 - 1)) / 1.02; bd[i] = last * 3.5; }
    this.music = new Music(ctx, this.musicBus);
    this.unlocked = true;
    if (this.ambId) { const id = this.ambId; this.ambId = ''; this.setAmbience(id as never, this.ambWet); }
  }

  applyVolumes() {
    if (!this.ctx) return;
    const s = settings.data;
    const t = this.ctx.currentTime;
    this.master.gain.setTargetAtTime(s.masterVolume, t, 0.05);
    this.sfx.gain.setTargetAtTime(s.sfxVolume, t, 0.05);
    this.amb.gain.setTargetAtTime(s.ambienceVolume * 0.8, t, 0.05);
    this.musicBus.gain.setTargetAtTime(s.musicVolume * 0.55, t, 0.05);
  }

  private src(buf: AudioBuffer, loop = true) {
    const s = this.ctx!.createBufferSource();
    s.buffer = buf; s.loop = loop;
    s.loopStart = Math.random() * 0.5;
    return s;
  }

  // ---------------- ride loops ----------------
  startRide() {
    if (!this.ctx || this.rideOn) return;
    const ctx = this.ctx;
    this.rideOn = true;
    this.rollSrc = this.src(this.brown);
    this.rollF = ctx.createBiquadFilter(); this.rollF.type = 'bandpass'; this.rollF.frequency.value = 500; this.rollF.Q.value = 0.7;
    this.rollF2 = ctx.createBiquadFilter(); this.rollF2.type = 'peaking'; this.rollF2.frequency.value = 160; this.rollF2.gain.value = 0; this.rollF2.Q.value = 3;
    this.rollG = ctx.createGain(); this.rollG.gain.value = 0;
    this.rollSrc.connect(this.rollF).connect(this.rollF2).connect(this.rollG).connect(this.sfx);
    const w = this.src(this.noise);
    this.windF = ctx.createBiquadFilter(); this.windF.type = 'lowpass'; this.windF.frequency.value = 300; this.windF.Q.value = 0.4;
    this.windG = ctx.createGain(); this.windG.gain.value = 0;
    w.connect(this.windF).connect(this.windG).connect(this.sfx);
    const k = this.src(this.noise);
    this.skidF = ctx.createBiquadFilter(); this.skidF.type = 'bandpass'; this.skidF.frequency.value = 1400; this.skidF.Q.value = 1.2;
    this.skidG = ctx.createGain(); this.skidG.gain.value = 0;
    k.connect(this.skidF).connect(this.skidG).connect(this.sfx);
    this.rollSrc.start(); w.start(); k.start();
    this.rideNodes = [this.rollSrc, w, k];
    this.nextTick = ctx.currentTime;
  }
  private rideNodes: AudioBufferSourceNode[] = [];

  stopRide() {
    if (!this.rideOn || !this.ctx) return;
    const t = this.ctx.currentTime;
    for (const g of [this.rollG, this.windG, this.skidG]) g.gain.setTargetAtTime(0, t, 0.05);
    const nodes = this.rideNodes;
    setTimeout(() => nodes.forEach((n) => { try { n.stop(); n.disconnect(); } catch { /* already stopped */ } }), 400);
    this.rideNodes = [];
    this.rideOn = false;
  }

  updateRide(r: RideSound) {
    if (!this.ctx || !this.rideOn) return;
    const ctx = this.ctx, t = ctx.currentTime;
    const sp = r.speed;
    const contact = r.contactF || r.contactR ? (r.contactF && r.contactR ? 1 : 0.65) : 0;
    const S = SURF[r.mat] ?? SURF.dirt;
    const rollGain = contact * Math.min(1, sp / 9) * (0.16 + Math.min(0.25, sp * 0.012)) * S.g * (1 + r.rough * 0.8);
    this.rollG.gain.setTargetAtTime(rollGain, t, 0.03);
    this.rollF.frequency.setTargetAtTime(S.f * (0.75 + Math.min(0.7, sp * 0.035)), t, 0.05);
    this.rollF.Q.setTargetAtTime(S.q, t, 0.1);
    this.rollF2.gain.setTargetAtTime(S.hollow * 9, t, 0.1);
    const wind = Math.min(1, (sp * sp) / 420) * (r.air ? 1.25 : 1);
    this.windG.gain.setTargetAtTime(wind * 0.22, t, 0.08);
    this.windF.frequency.setTargetAtTime(220 + sp * 45 + (r.air ? 300 : 0), t, 0.1);
    this.skidG.gain.setTargetAtTime(contact * Math.min(1, r.skid) * Math.min(1, sp / 3) * 0.32, t, 0.03);
    this.skidF.frequency.setTargetAtTime(S.f * 2.2, t, 0.1);
    // freewheel clicks: scheduled slightly ahead on the audio clock
    const rate = r.pedalling ? 0 : Math.abs(r.wheelOmega) * 6.5; // pawl clicks per second
    if (rate > 4) {
      if (this.nextTick < t) this.nextTick = t;
      const step = 1 / Math.min(rate, 420);
      let n = 0;
      while (this.nextTick < t + 0.06 && n < 40) { this.click(this.nextTick, 0.012 + Math.min(0.02, rate / 30000)); this.nextTick += step; n++; }
    } else this.nextTick = t;
    // gravel / rock crackle and chain slap on rough ground
    if (contact > 0 && sp > 1.5 && (S.crackle > 0.1 || r.rough > 0.3)) {
      const cr = (S.crackle * 30 + r.rough * 25) * Math.min(1, sp / 8);
      if (this.nextCrackle < t) this.nextCrackle = t;
      while (this.nextCrackle < t + 0.06) {
        this.crackle(this.nextCrackle, 0.04 + Math.random() * 0.05, S.f * (1 + Math.random()));
        this.nextCrackle += -Math.log(1 - Math.random() * 0.999) / Math.max(1, cr);
      }
    } else this.nextCrackle = t;
  }

  private click(at: number, g: number) {
    const ctx = this.ctx!;
    const s = this.src(this.noise, false);
    const f = ctx.createBiquadFilter(); f.type = 'highpass'; f.frequency.value = 3800;
    const e = ctx.createGain();
    e.gain.setValueAtTime(g, at); e.gain.exponentialRampToValueAtTime(0.0001, at + 0.012);
    s.connect(f).connect(e).connect(this.sfx);
    s.start(at, Math.random() * 1.5, 0.02);
  }
  private crackle(at: number, g: number, freq: number) {
    const ctx = this.ctx!;
    const s = this.src(this.noise, false);
    const f = ctx.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = freq; f.Q.value = 2;
    const e = ctx.createGain();
    e.gain.setValueAtTime(g, at); e.gain.exponentialRampToValueAtTime(0.0001, at + 0.03);
    s.connect(f).connect(e).connect(this.sfx);
    s.start(at, Math.random() * 1.5, 0.04);
  }

  // ---------------- one-shots ----------------
  private env(at: number, attack: number, peak: number, decay: number, target: AudioNode) {
    const g = this.ctx!.createGain();
    g.gain.setValueAtTime(0.0001, at);
    g.gain.linearRampToValueAtTime(peak, at + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, at + attack + decay);
    g.connect(target);
    return g;
  }
  private tone(at: number, freq: number, dur: number, peak: number, type: OscillatorType = 'sine', target?: AudioNode, slide?: number) {
    const ctx = this.ctx!;
    const o = ctx.createOscillator();
    o.type = type; o.frequency.setValueAtTime(freq, at);
    if (slide) o.frequency.exponentialRampToValueAtTime(slide, at + dur);
    const g = this.env(at, 0.005, peak, dur, target ?? this.sfx);
    o.connect(g); o.start(at); o.stop(at + dur + 0.05);
  }
  private noiseHit(at: number, dur: number, peak: number, type: BiquadFilterType, freq: number, q = 0.7, freqEnd?: number) {
    const ctx = this.ctx!;
    const s = this.src(this.noise, false);
    const f = ctx.createBiquadFilter(); f.type = type; f.frequency.setValueAtTime(freq, at); f.Q.value = q;
    if (freqEnd) f.frequency.exponentialRampToValueAtTime(freqEnd, at + dur);
    const g = this.env(at, 0.004, peak, dur, this.sfx);
    s.connect(f).connect(g);
    s.start(at, Math.random(), dur + 0.1);
  }

  play(name: Sfx, p = 1) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime + 0.005;
    switch (name) {
      case 'pop': this.noiseHit(t, 0.18, 0.18 * p, 'bandpass', 600, 0.8, 1800); this.tone(t, 90, 0.12, 0.25 * p, 'sine', undefined, 60); break;
      case 'bump': this.tone(t, 70, 0.1, 0.25 * p, 'sine', undefined, 45); this.noiseHit(t, 0.06, 0.08 * p, 'lowpass', 800); break;
      case 'land': {
        const k = Math.min(1.4, p);
        this.tone(t, 95, 0.22 + k * 0.1, 0.5 * k, 'sine', undefined, 38);
        this.noiseHit(t, 0.16 + k * 0.1, 0.25 * k, 'lowpass', 1400, 0.5, 300);
        if (k > 0.8) this.noiseHit(t + 0.02, 0.08, 0.1 * k, 'highpass', 3000); // chain slap
        break;
      }
      case 'crash':
        this.tone(t, 80, 0.4, 0.7, 'sine', undefined, 30);
        this.noiseHit(t, 0.5, 0.45, 'lowpass', 2200, 0.6, 200);
        for (let i = 0; i < 5; i++) this.tone(t + 0.05 + i * 0.07 + Math.random() * 0.05, 1200 + Math.random() * 1800, 0.18, 0.05, 'triangle');
        this.noiseHit(t + 0.25, 0.4, 0.18, 'bandpass', 900, 1.5, 300);
        break;
      case 'trick': { const base = 660; [0, 4, 7].forEach((s, i) => this.tone(t + i * 0.055, base * 2 ** (s / 12), 0.35, 0.09, 'triangle')); break; }
      case 'bigTrick': { const base = 523.25; [0, 4, 7, 12, 16].forEach((s, i) => this.tone(t + i * 0.06, base * 2 ** (s / 12), 0.5, 0.1, 'triangle')); this.noiseHit(t, 0.4, 0.06, 'highpass', 6000); break; }
      case 'coin': this.tone(t, 1318.5, 0.09, 0.12, 'square'); this.tone(t + 0.07, 1975.5, 0.28, 0.1, 'square'); break;
      case 'checkpoint': [0, 7, 12].forEach((s) => this.tone(t, 587.3 * 2 ** (s / 12), 0.7, 0.08, 'triangle')); this.tone(t + 0.12, 1174.7, 0.6, 0.07, 'sine'); break;
      case 'count': this.tone(t, 660, 0.25, 0.22, 'square'); break;
      case 'go': this.tone(t, 1320, 0.6, 0.22, 'square'); this.tone(t, 990, 0.6, 0.1, 'triangle'); break;
      case 'finish': [0, 4, 7, 12, 16, 19, 24].forEach((s, i) => this.tone(t + i * 0.07, 392 * 2 ** (s / 12), 0.6, 0.09, 'triangle')); this.noiseHit(t, 1.2, 0.08, 'highpass', 5000); break;
      case 'medal': [0, 7, 12, 16].forEach((s, i) => this.tone(t + i * 0.12, 523.25 * 2 ** (s / 12), 0.9, 0.11, 'sine')); break;
      case 'unlock': [0, 5, 9, 12].forEach((s, i) => this.tone(t + i * 0.08, 440 * 2 ** (s / 12), 0.5, 0.1, 'triangle')); break;
      case 'fail': this.tone(t, 330, 0.25, 0.12, 'triangle', undefined, 220); this.tone(t + 0.16, 247, 0.35, 0.1, 'triangle', undefined, 160); break;
      case 'click': this.tone(t, 1800, 0.04, 0.06, 'square', undefined, 1200); break;
      case 'hover': this.tone(t, 2400, 0.025, 0.025, 'sine'); break;
      case 'back': this.tone(t, 900, 0.06, 0.06, 'square', undefined, 600); break;
      case 'splash': this.noiseHit(t, 0.6, 0.35, 'lowpass', 2500, 0.4, 400); this.noiseHit(t + 0.05, 0.4, 0.12, 'highpass', 4000); break;
      case 'whoosh': this.noiseHit(t, 0.35, 0.12 * p, 'bandpass', 400, 1, 2400); break;
      case 'shutter': this.noiseHit(t, 0.05, 0.2, 'highpass', 2000); this.noiseHit(t + 0.08, 0.05, 0.15, 'highpass', 2500); break;
    }
  }

  // ---------------- ambience ----------------
  private ambWet = 0;
  setAmbience(id: 'forest' | 'jungle' | 'desert' | 'snow' | 'meadow' | 'harbor' | 'city' | 'none', wet = 0, night = false) {
    this.ambWet = wet;
    if (!this.ctx) { this.ambId = id; return; }
    if (this.ambId === id + (night ? ':n' : '') + wet) return;
    this.stopAmbience();
    this.ambId = id + (night ? ':n' : '') + wet;
    if (id === 'none') return;
    const ctx = this.ctx;
    const bed = (buf: AudioBuffer, type: BiquadFilterType, f: number, g: number, lfo = 0) => {
      const s = this.src(buf);
      const fl = ctx.createBiquadFilter(); fl.type = type; fl.frequency.value = f;
      const gn = ctx.createGain(); gn.gain.value = g;
      s.connect(fl).connect(gn).connect(this.amb);
      if (lfo) {
        const o = ctx.createOscillator(); o.frequency.value = lfo;
        const og = ctx.createGain(); og.gain.value = g * 0.6;
        o.connect(og).connect(gn.gain); o.start();
        this.ambNodes.push(o);
      }
      s.start();
      this.ambNodes.push(s);
    };
    // wind in the trees / open air
    bed(this.brown, 'lowpass', id === 'desert' ? 500 : 700, id === 'snow' ? 0.12 : 0.07, 0.07);
    if (id === 'harbor') bed(this.brown, 'lowpass', 380, 0.18, 0.11);
    if (id === 'city') bed(this.brown, 'lowpass', 160, 0.12, 0.02);
    if (wet > 0.5) { bed(this.noise, 'highpass', 2500, 0.09 * wet); bed(this.noise, 'bandpass', 900, 0.05 * wet); }
    const chirp = () => {
      if (!this.ctx) return;
      const t = ctx.currentTime + 0.02;
      if (night) {
        // crickets
        for (let i = 0; i < 6; i++) this.tone(t + i * 0.05, 4200 + Math.random() * 200, 0.03, 0.01, 'sine', this.amb);
      } else if (id === 'forest' || id === 'jungle' || id === 'meadow') {
        const n = 2 + ((Math.random() * 5) | 0);
        const f0 = 2200 + Math.random() * 2200;
        for (let i = 0; i < n; i++) this.tone(t + i * (0.07 + Math.random() * 0.05), f0 * (1 + (Math.random() - 0.3) * 0.25), 0.06 + Math.random() * 0.05, 0.016, 'sine', this.amb, f0 * (0.8 + Math.random() * 0.6));
        if (id === 'jungle' && Math.random() < 0.3) this.tone(t, 700, 0.4, 0.02, 'sine', this.amb, 900);
      } else if (id === 'harbor' && Math.random() < 0.5) {
        this.tone(t, 1500, 0.25, 0.012, 'sine', this.amb, 1100); // gull
        this.tone(t + 0.3, 1400, 0.3, 0.01, 'sine', this.amb, 1000);
      } else if (id === 'desert' && Math.random() < 0.3) {
        this.tone(t, 1800, 0.5, 0.008, 'sine', this.amb, 1500); // hawk
      }
      this.ambTimer = window.setTimeout(chirp, (night ? 700 : 1400) + Math.random() * (night ? 900 : 4000));
    };
    if (wet < 0.6 && id !== 'snow' && id !== 'city') this.ambTimer = window.setTimeout(chirp, 800);
  }

  private stopAmbience() {
    if (this.ambTimer) clearTimeout(this.ambTimer);
    this.ambTimer = null;
    for (const n of this.ambNodes) { try { (n as AudioScheduledSourceNode).stop(); } catch { /* not started */ } n.disconnect(); }
    this.ambNodes = [];
  }

  setMusic(style: MusicStyle | null) { this.music?.play(style); }
  duck(on: boolean) {
    if (!this.ctx) return;
    this.musicBus.gain.setTargetAtTime(settings.data.musicVolume * (on ? 0.2 : 0.55), this.ctx.currentTime, 0.3);
  }
}

export const audio = new AudioEngine();
