// ---------------------------------------------------------------------------
// MUDRIDE — procedural audio (WebAudio, no sample files)
//
// The engine is a small additive stack driven by rpm and load; everything else
// is shaped noise and short synth hits. A slow generative pad plays underneath.
// ---------------------------------------------------------------------------
import { clamp, clamp01, lerp, damp } from './math.js';

export class Audio {
  constructor() {
    this.ctx = null;
    this.ready = false;
    this.master = 1;
    this.sfxVol = 1;
    this.musicVol = 0.6;
    this.started = false;
    this.muted = false;
  }

  init() {
    if (this.ctx) return;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    const ctx = this.ctx = new AC({ latencyHint: 'interactive' });
    const out = this.out = ctx.createGain();
    out.gain.value = this.master;
    // gentle master compression keeps the mix from clipping on impacts
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -16; comp.knee.value = 24; comp.ratio.value = 5;
    comp.attack.value = 0.004; comp.release.value = 0.22;
    out.connect(comp); comp.connect(ctx.destination);

    this.sfxBus = ctx.createGain(); this.sfxBus.gain.value = this.sfxVol; this.sfxBus.connect(out);
    this.musicBus = ctx.createGain(); this.musicBus.gain.value = 0; this.musicBus.connect(out);

    // shared noise buffer
    const len = ctx.sampleRate * 2;
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = buf.getChannelData(0);
    let b0 = 0, b1 = 0, b2 = 0;
    for (let i = 0; i < len; i++) {
      const w = Math.random() * 2 - 1;
      // a touch of pink shaping
      b0 = 0.99765 * b0 + w * 0.0990460;
      b1 = 0.96300 * b1 + w * 0.2965164;
      b2 = 0.57000 * b2 + w * 1.0526913;
      d[i] = clamp((b0 + b1 + b2 + w * 0.1848) * 0.22, -1, 1);
    }
    this.noiseBuf = buf;

    this.buildEngine();
    this.buildWind();
    this.buildMusic();
    this.ready = true;
  }

  resume() {
    if (!this.ctx) this.init();
    if (this.ctx && this.ctx.state === 'suspended') this.ctx.resume();
  }

  setVolumes(master, sfx, music) {
    this.master = master; this.sfxVol = sfx; this.musicVol = music;
    if (!this.ready) return;
    this.out.gain.value = this.muted ? 0 : master;
    this.sfxBus.gain.value = sfx;
    this.musicBus.gain.setTargetAtTime(music * 0.55, this.ctx.currentTime, 0.4);
  }

  // --- engine --------------------------------------------------------------
  buildEngine() {
    const ctx = this.ctx;
    const g = this.engGain = ctx.createGain();
    g.gain.value = 0;
    const lp = this.engLP = ctx.createBiquadFilter();
    lp.type = 'lowpass'; lp.frequency.value = 1800; lp.Q.value = 0.7;
    const shaper = ctx.createWaveShaper();
    const n = 1024, curve = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const x = (i / (n - 1)) * 2 - 1;
      curve[i] = Math.tanh(x * 2.4) * 0.8;
    }
    shaper.curve = curve; shaper.oversample = '2x';
    g.connect(shaper); shaper.connect(lp); lp.connect(this.sfxBus);

    this.engOscs = [];
    const partials = [
      { type: 'sawtooth', mult: 0.5, gain: 0.42, detune: 0 },
      { type: 'square', mult: 1.0, gain: 0.30, detune: 6 },
      { type: 'sawtooth', mult: 1.0, gain: 0.24, detune: -7 },
      { type: 'sawtooth', mult: 2.0, gain: 0.13, detune: 11 },
      { type: 'square', mult: 3.0, gain: 0.07, detune: -13 },
      { type: 'sawtooth', mult: 4.02, gain: 0.04, detune: 4 },
    ];
    for (const p of partials) {
      const o = ctx.createOscillator();
      o.type = p.type;
      o.frequency.value = 80 * p.mult;
      o.detune.value = p.detune;
      const og = ctx.createGain();
      og.gain.value = p.gain;
      o.connect(og); og.connect(g);
      o.start();
      this.engOscs.push({ o, g: og, mult: p.mult, base: p.gain });
    }
    // induction / mechanical noise
    const ns = ctx.createBufferSource();
    ns.buffer = this.noiseBuf; ns.loop = true;
    const nf = this.engNoiseF = ctx.createBiquadFilter();
    nf.type = 'bandpass'; nf.frequency.value = 900; nf.Q.value = 1.2;
    const ng = this.engNoiseG = ctx.createGain(); ng.gain.value = 0;
    ns.connect(nf); nf.connect(ng); ng.connect(this.sfxBus);
    ns.start();
  }

  engine(dt, rpm, load, running, electric) {
    if (!this.ready) return;
    const t = this.ctx.currentTime;
    const base = electric ? 70 + rpm * 420 : 42 + rpm * 118;
    for (const p of this.engOscs) {
      p.o.frequency.setTargetAtTime(base * p.mult, t, 0.035);
      const lg = p.base * (electric ? (p.mult <= 1 ? 1.1 : 0.25) : (0.55 + load * 0.75));
      p.g.gain.setTargetAtTime(lg, t, 0.06);
    }
    const vol = running ? (0.055 + load * 0.16 + rpm * 0.05) : 0;
    this.engGain.gain.setTargetAtTime(vol, t, 0.05);
    this.engLP.frequency.setTargetAtTime(500 + rpm * 3600 + load * 1400, t, 0.06);
    this.engNoiseG.gain.setTargetAtTime(running ? (0.006 + rpm * 0.022 + load * 0.018) : 0, t, 0.08);
    this.engNoiseF.frequency.setTargetAtTime(500 + rpm * 2600, t, 0.08);
  }

  // --- wind / ambience ------------------------------------------------------
  buildWind() {
    const ctx = this.ctx;
    const ns = ctx.createBufferSource();
    ns.buffer = this.noiseBuf; ns.loop = true;
    const f = this.windF = ctx.createBiquadFilter();
    f.type = 'lowpass'; f.frequency.value = 500; f.Q.value = 0.6;
    const g = this.windG = ctx.createGain(); g.gain.value = 0;
    ns.connect(f); f.connect(g); g.connect(this.sfxBus);
    ns.start();

    const ns2 = ctx.createBufferSource();
    ns2.buffer = this.noiseBuf; ns2.loop = true;
    const f2 = this.rainF = ctx.createBiquadFilter();
    f2.type = 'highpass'; f2.frequency.value = 1400;
    const g2 = this.rainG = ctx.createGain(); g2.gain.value = 0;
    ns2.connect(f2); f2.connect(g2); g2.connect(this.sfxBus);
    ns2.start();

    // tyre scrub
    const ns3 = ctx.createBufferSource();
    ns3.buffer = this.noiseBuf; ns3.loop = true;
    const f3 = this.scrubF = ctx.createBiquadFilter();
    f3.type = 'bandpass'; f3.frequency.value = 420; f3.Q.value = 1.6;
    const g3 = this.scrubG = ctx.createGain(); g3.gain.value = 0;
    ns3.connect(f3); f3.connect(g3); g3.connect(this.sfxBus);
    ns3.start();
  }

  ambience(speed, rain, slip, mud, water) {
    if (!this.ready) return;
    const t = this.ctx.currentTime;
    this.windG.gain.setTargetAtTime(clamp01(speed / 34) * 0.11, t, 0.2);
    this.windF.frequency.setTargetAtTime(260 + clamp01(speed / 34) * 900, t, 0.3);
    this.rainG.gain.setTargetAtTime(rain * 0.045, t, 0.6);
    const sc = clamp01(slip) * 0.05 + water * 0.04;
    this.scrubG.gain.setTargetAtTime(sc, t, 0.08);
    this.scrubF.frequency.setTargetAtTime(300 + mud * 500 + clamp01(slip) * 900, t, 0.1);
  }

  // --- one-shots ------------------------------------------------------------
  noiseHit(o = {}) {
    if (!this.ready) return;
    const ctx = this.ctx, t = ctx.currentTime;
    const s = ctx.createBufferSource();
    s.buffer = this.noiseBuf;
    s.playbackRate.value = o.rate || 1;
    const f = ctx.createBiquadFilter();
    f.type = o.filter || 'bandpass';
    f.frequency.value = o.freq || 500;
    f.Q.value = o.q || 1;
    const g = ctx.createGain();
    const vol = (o.vol || 0.2);
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(vol, t + (o.attack || 0.004));
    g.gain.exponentialRampToValueAtTime(0.0001, t + (o.decay || 0.2));
    if (o.sweep) f.frequency.exponentialRampToValueAtTime(Math.max(40, o.sweep), t + (o.decay || 0.2));
    s.connect(f); f.connect(g); g.connect(this.sfxBus);
    s.start(t, Math.random() * 1.5);
    s.stop(t + (o.decay || 0.2) + 0.05);
  }

  tone(o = {}) {
    if (!this.ready) return;
    const ctx = this.ctx, t = ctx.currentTime;
    const osc = ctx.createOscillator();
    osc.type = o.type || 'sine';
    osc.frequency.setValueAtTime(o.freq || 440, t);
    if (o.to) osc.frequency.exponentialRampToValueAtTime(Math.max(20, o.to), t + (o.decay || 0.2));
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(o.vol || 0.12, t + (o.attack || 0.005));
    g.gain.exponentialRampToValueAtTime(0.0001, t + (o.decay || 0.25));
    osc.connect(g); g.connect(o.music ? this.musicBus : this.sfxBus);
    osc.start(t); osc.stop(t + (o.decay || 0.25) + 0.05);
  }

  land(v, mud, water) {
    const f = clamp01(v / 14);
    if (water > 0.3) {
      this.noiseHit({ vol: 0.12 + f * 0.3, freq: 900, sweep: 220, q: 0.8, decay: 0.45, filter: 'bandpass' });
      this.noiseHit({ vol: 0.05 + f * 0.1, freq: 2600, decay: 0.3, filter: 'highpass' });
    } else if (mud > 0.3) {
      this.noiseHit({ vol: 0.10 + f * 0.30, freq: 260, sweep: 80, q: 0.9, decay: 0.26, filter: 'lowpass' });
    } else {
      this.noiseHit({ vol: 0.08 + f * 0.26, freq: 160, sweep: 60, q: 1.2, decay: 0.2, filter: 'lowpass' });
    }
    this.tone({ freq: 70 + f * 40, to: 32, vol: 0.05 + f * 0.16, decay: 0.2, type: 'sine' });
  }

  splash(v) {
    const f = clamp01(v / 10);
    this.noiseHit({ vol: 0.08 + f * 0.24, freq: 1600, sweep: 400, q: 0.6, decay: 0.5, filter: 'bandpass' });
    this.noiseHit({ vol: 0.04 + f * 0.1, freq: 3400, decay: 0.35, filter: 'highpass' });
  }

  crash() {
    this.noiseHit({ vol: 0.34, freq: 320, sweep: 70, q: 0.7, decay: 0.75, filter: 'lowpass' });
    this.noiseHit({ vol: 0.16, freq: 2400, decay: 0.4, filter: 'highpass' });
    this.tone({ freq: 90, to: 28, vol: 0.22, decay: 0.6, type: 'sine' });
    setTimeout(() => this.noiseHit({ vol: 0.12, freq: 900, q: 1.4, decay: 0.3 }), 90);
    setTimeout(() => this.noiseHit({ vol: 0.08, freq: 1500, q: 2, decay: 0.26 }), 190);
  }

  scrape(v) {
    this.noiseHit({ vol: 0.04 + clamp01(v) * 0.08, freq: 2800, q: 3, decay: 0.12, filter: 'bandpass' });
  }

  trick(points) {
    const n = clamp(Math.log2(Math.max(1, points) / 200), 0, 5);
    const base = 420 * Math.pow(1.18, n);
    this.tone({ freq: base, to: base * 1.5, vol: 0.09, decay: 0.2, type: 'triangle' });
    setTimeout(() => this.tone({ freq: base * 1.5, to: base * 2, vol: 0.07, decay: 0.22, type: 'triangle' }), 70);
  }

  ui(kind = 'click') {
    if (kind === 'click') this.tone({ freq: 520, to: 700, vol: 0.05, decay: 0.08, type: 'square' });
    else if (kind === 'back') this.tone({ freq: 400, to: 260, vol: 0.05, decay: 0.1, type: 'square' });
    else if (kind === 'ok') { this.tone({ freq: 660, vol: 0.06, decay: 0.12, type: 'triangle' }); setTimeout(() => this.tone({ freq: 990, vol: 0.05, decay: 0.16, type: 'triangle' }), 70); }
    else if (kind === 'deny') this.tone({ freq: 180, to: 120, vol: 0.07, decay: 0.2, type: 'sawtooth' });
    else if (kind === 'hover') this.tone({ freq: 880, vol: 0.016, decay: 0.05, type: 'sine' });
  }

  checkpoint() {
    this.tone({ freq: 740, vol: 0.07, decay: 0.14, type: 'triangle' });
    setTimeout(() => this.tone({ freq: 1110, vol: 0.06, decay: 0.2, type: 'triangle' }), 90);
  }

  finish() {
    const notes = [523, 659, 784, 1046];
    notes.forEach((f, i) => setTimeout(() => this.tone({ freq: f, vol: 0.09, decay: 0.5, type: 'triangle' }), i * 110));
  }

  thunder(dist) {
    const d = clamp01(dist);
    setTimeout(() => {
      this.noiseHit({ vol: 0.18 * (1 - d * 0.6), freq: 140 + d * 200, sweep: 50, q: 0.5, decay: 1.6 + d, filter: 'lowpass', rate: 0.6 });
    }, d * 1800);
  }

  // --- generative pad -------------------------------------------------------
  buildMusic() {
    const ctx = this.ctx;
    this.musicNodes = [];
    const conv = ctx.createBiquadFilter();
    conv.type = 'lowpass'; conv.frequency.value = 1200;
    conv.connect(this.musicBus);
    this.musicIn = conv;
    this.musicT = 0;
    this.scale = [0, 3, 5, 7, 10];
    this.root = 48;
  }

  musicTick(dt, intensity = 0.5) {
    if (!this.ready) return;
    this.musicT -= dt;
    if (this.musicT > 0) return;
    this.musicT = lerp(2.6, 1.2, clamp01(intensity)) * (0.8 + Math.random() * 0.5);
    const ctx = this.ctx, t = ctx.currentTime;
    const deg = this.scale[(Math.random() * this.scale.length) | 0];
    const oct = Math.random() < 0.3 ? 12 : 0;
    const midi = this.root + deg + oct;
    const freq = 440 * Math.pow(2, (midi - 69) / 12);
    for (const [m, v] of [[1, 0.08], [2, 0.035], [3, 0.018]]) {
      const o = ctx.createOscillator();
      o.type = m === 1 ? 'triangle' : 'sine';
      o.frequency.value = freq * m;
      o.detune.value = (Math.random() - 0.5) * 12;
      const g = ctx.createGain();
      const dur = 3.5 + Math.random() * 3;
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(v * (0.5 + intensity * 0.8), t + 1.2);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      o.connect(g); g.connect(this.musicIn);
      o.start(t); o.stop(t + dur + 0.1);
    }
  }
}
