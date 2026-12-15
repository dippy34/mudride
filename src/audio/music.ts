// Generative soundtrack: a small step sequencer with synthesized drums, bass, keys, pads and arps.
export type MusicStyle = 'menu' | 'chill' | 'drive' | 'desert' | 'night' | 'epic';

interface StyleDef {
  bpm: number; swing: number; scale: number[]; progs: number[][]; root: [number, number];
  drums: { k: string; s: string; h: string } | null; bass: 'root' | 'pulse' | 'walk' | 'none';
  keys: 'rhodes' | 'pad' | 'pluck' | 'stab'; arp: boolean; lead: number; bright: number;
}

const MAJ = [0, 2, 4, 5, 7, 9, 11], MIN = [0, 2, 3, 5, 7, 8, 10], DOR = [0, 2, 3, 5, 7, 9, 10], PHR = [0, 1, 4, 5, 7, 8, 10];
const STYLES: Record<MusicStyle, StyleDef> = {
  menu: { bpm: 82, swing: 0.12, scale: MAJ, progs: [[0, 5, 3, 4], [0, 3, 5, 4], [3, 4, 2, 5]], root: [55, 60], drums: { k: 'x.........x.....', s: '....x.......x...', h: '..x...x...x...x.' }, bass: 'root', keys: 'rhodes', arp: false, lead: 0.15, bright: 0.5 },
  chill: { bpm: 88, swing: 0.14, scale: DOR, progs: [[0, 3, 6, 4], [0, 4, 3, 6], [1, 4, 0, 5]], root: [52, 57], drums: { k: 'x.....x...x.....', s: '....x.......x...', h: 'x.x.x.x.x.x.x.x.' }, bass: 'walk', keys: 'rhodes', arp: false, lead: 0.35, bright: 0.6 },
  drive: { bpm: 122, swing: 0, scale: MIN, progs: [[0, 5, 2, 6], [0, 3, 5, 4], [5, 6, 0, 0]], root: [50, 55], drums: { k: 'x...x...x...x...', s: '....x.......x..x', h: '..x...x...x...xx' }, bass: 'pulse', keys: 'stab', arp: true, lead: 0.5, bright: 0.85 },
  desert: { bpm: 96, swing: 0.08, scale: PHR, progs: [[0, 1, 0, 6], [0, 6, 5, 1]], root: [50, 52], drums: { k: 'x..x..x...x..x..', s: '....x.......x...', h: 'x.xx.xx.x.xx.xx.' }, bass: 'root', keys: 'pluck', arp: true, lead: 0.4, bright: 0.7 },
  night: { bpm: 72, swing: 0.1, scale: MIN, progs: [[0, 5, 3, 4], [0, 6, 5, 6]], root: [48, 53], drums: { k: 'x.........x.....', s: '........x.......', h: '....x.......x...' }, bass: 'root', keys: 'pad', arp: false, lead: 0.25, bright: 0.35 },
  epic: { bpm: 128, swing: 0, scale: MIN, progs: [[0, 5, 2, 6], [5, 6, 0, 4]], root: [50, 52], drums: { k: 'x...x...x...x.x.', s: '....x.......x...', h: 'xxxxxxxxxxxxxxxx' }, bass: 'pulse', keys: 'pad', arp: true, lead: 0.6, bright: 1 },
};

const mtof = (m: number) => 440 * 2 ** ((m - 69) / 12);

export class Music {
  private out: GainNode;
  private dry: GainNode;
  private delay: DelayNode;
  private fb: GainNode;
  private verb: ConvolverNode;
  private noise: AudioBuffer;
  private style: StyleDef | null = null;
  private styleId: MusicStyle | null = null;
  private timer: number | null = null;
  private step = 0;
  private nextT = 0;
  private bar = 0;
  private prog: number[] = [];
  private root = 50;
  private section = 0;
  private melodyPhase = Math.random() * 10;

  constructor(private ctx: AudioContext, bus: AudioNode) {
    this.out = ctx.createGain(); this.out.gain.value = 0; this.out.connect(bus);
    this.dry = ctx.createGain(); this.dry.connect(this.out);
    this.delay = ctx.createDelay(1.5); this.fb = ctx.createGain(); this.fb.gain.value = 0.32;
    const dl = ctx.createBiquadFilter(); dl.type = 'lowpass'; dl.frequency.value = 2400;
    this.delay.connect(dl).connect(this.fb).connect(this.delay);
    const dg = ctx.createGain(); dg.gain.value = 0.35; dl.connect(dg).connect(this.out);
    this.verb = ctx.createConvolver();
    const len = ctx.sampleRate * 2.4;
    const ir = ctx.createBuffer(2, len, ctx.sampleRate);
    for (let c = 0; c < 2; c++) { const d = ir.getChannelData(c); for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / len) ** 2.6; }
    this.verb.buffer = ir;
    const vg = ctx.createGain(); vg.gain.value = 0.32; this.verb.connect(vg).connect(this.out);
    this.noise = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
    const nd = this.noise.getChannelData(0); for (let i = 0; i < nd.length; i++) nd[i] = Math.random() * 2 - 1;
  }

  play(id: MusicStyle | null) {
    if (id === this.styleId) return;
    const t = this.ctx.currentTime;
    this.out.gain.cancelScheduledValues(t);
    this.out.gain.setTargetAtTime(0, t, 0.4);
    if (this.timer) { clearInterval(this.timer); this.timer = null; }
    this.styleId = id;
    if (!id) return;
    const st = STYLES[id];
    setTimeout(() => {
      if (this.styleId !== id) return;
      this.style = st;
      this.root = st.root[0] + Math.floor(Math.random() * (st.root[1] - st.root[0] + 1));
      this.prog = st.progs[Math.floor(Math.random() * st.progs.length)];
      this.step = 0; this.bar = 0; this.section = 0;
      this.delay.delayTime.value = (60 / st.bpm) * 0.75;
      this.nextT = this.ctx.currentTime + 0.1;
      this.out.gain.cancelScheduledValues(this.ctx.currentTime);
      this.out.gain.setTargetAtTime(1, this.ctx.currentTime, 1.2);
      this.timer = window.setInterval(() => this.schedule(), 40);
    }, this.style ? 900 : 10);
  }

  private schedule() {
    const st = this.style;
    if (!st) return;
    const spb = 60 / st.bpm / 4;
    while (this.nextT < this.ctx.currentTime + 0.2) {
      const swing = this.step % 2 === 1 ? spb * st.swing : 0;
      this.playStep(this.nextT + swing, st, spb);
      this.nextT += spb;
      this.step++;
      if (this.step % 16 === 0) {
        this.bar++;
        if (this.bar % 8 === 0) {
          this.section = (this.section + 1) % 4;
          if (Math.random() < 0.5) this.prog = st.progs[Math.floor(Math.random() * st.progs.length)];
        }
      }
    }
  }

  private chordNotes(st: StyleDef, degree: number, octave = 0) {
    const sc = st.scale;
    return [0, 2, 4, 6].map((k) => {
      const d = degree + k;
      return this.root + 12 * octave + sc[d % 7] + 12 * Math.floor(d / 7);
    });
  }

  private playStep(t: number, st: StyleDef, spb: number) {
    const s16 = this.step % 16;
    const deg = this.prog[this.bar % this.prog.length];
    const chord = this.chordNotes(st, deg);
    const intro = this.bar < 2;
    const sparse = this.section === 3;
    // drums
    if (st.drums && !intro) {
      if (st.drums.k[s16] === 'x') this.kick(t);
      if (st.drums.s[s16] === 'x' && !(sparse && s16 > 8)) this.snare(t, st.bright);
      if (st.drums.h[s16] === 'x' && !sparse) this.hat(t, s16 % 4 === 2 ? 0.05 : 0.03);
      if (this.bar % 8 === 7 && s16 >= 12 && st.bpm > 100) this.snare(t, st.bright * 0.7);
    }
    // bass
    if (st.bass !== 'none' && !(intro && this.bar === 0)) {
      const b = chord[0] - 24;
      if (st.bass === 'pulse' && s16 % 2 === 0) this.bass(t, mtof(s16 % 8 === 6 ? b + 12 : b), spb * 1.6, 0.18);
      if (st.bass === 'root' && (s16 === 0 || s16 === 10)) this.bass(t, mtof(b), spb * 6, 0.22);
      if (st.bass === 'walk' && s16 % 4 === 0) this.bass(t, mtof(b + [0, 7, 12, 10][s16 / 4] * (s16 ? 1 : 0)), spb * 3.5, 0.2);
    }
    // harmony
    if (s16 === 0 || (st.keys === 'stab' && (s16 === 6 || s16 === 10))) {
      const dur = st.keys === 'stab' ? spb * 1.5 : spb * 16;
      chord.forEach((n, i) => {
        if (st.keys === 'rhodes') this.rhodes(t + i * 0.012, mtof(n), dur * 0.95, 0.055);
        else if (st.keys === 'pad') this.pad(t, mtof(n), dur, 0.04);
        else if (st.keys === 'pluck') this.pluck(t + i * 0.03, mtof(n), 0.6, 0.05);
        else this.stab(t, mtof(n + 12), dur, 0.04);
      });
    }
    if (st.keys === 'pluck' && (s16 === 6 || s16 === 11)) this.pluck(t, mtof(chord[s16 === 6 ? 1 : 2] + 12), 0.4, 0.05);
    // arpeggio
    if (st.arp && !intro && !sparse && s16 % 2 === 0) {
      const n = chord[(s16 / 2) % 4] + 12 + (s16 >= 8 ? 12 : 0);
      this.pluck(t, mtof(n), 0.18, 0.03 * st.bright, true);
    }
    // melody: sparse, scale-bound random walk shaped by a slow phase
    if (!intro && this.section !== 0 && Math.random() < st.lead * (s16 % 4 === 0 ? 0.6 : s16 % 2 === 0 ? 0.25 : 0.05)) {
      this.melodyPhase += 0.37;
      const idx = Math.round(3 + Math.sin(this.melodyPhase) * 3 + Math.sin(this.melodyPhase * 0.31) * 2);
      const d = deg + idx;
      const n = this.root + 12 + st.scale[((d % 7) + 7) % 7] + 12 * Math.floor(d / 7);
      this.lead(t, mtof(n), spb * (s16 % 4 === 0 ? 3 : 1.6), 0.05);
    }
  }

  // ---------------- instruments ----------------
  private env(t: number, a: number, peak: number, d: number, dest: AudioNode = this.dry, send = 0.2) {
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(peak, t + a);
    g.gain.exponentialRampToValueAtTime(0.0001, t + a + d);
    g.connect(dest);
    if (send > 0) { const s = this.ctx.createGain(); s.gain.value = send; g.connect(s).connect(this.verb); }
    return g;
  }
  private kick(t: number) {
    const o = this.ctx.createOscillator();
    o.frequency.setValueAtTime(140, t); o.frequency.exponentialRampToValueAtTime(42, t + 0.14);
    const g = this.env(t, 0.002, 0.55, 0.32, this.dry, 0);
    o.connect(g); o.start(t); o.stop(t + 0.4);
  }
  private snare(t: number, bright: number) {
    const s = this.ctx.createBufferSource(); s.buffer = this.noise;
    const f = this.ctx.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = 1500 + bright * 1500; f.Q.value = 0.8;
    const g = this.env(t, 0.002, 0.22, 0.16, this.dry, 0.25);
    s.connect(f).connect(g); s.start(t, Math.random() * 0.5, 0.25);
    const o = this.ctx.createOscillator(); o.frequency.setValueAtTime(220, t); o.frequency.exponentialRampToValueAtTime(140, t + 0.08);
    const og = this.env(t, 0.002, 0.12, 0.08, this.dry, 0);
    o.connect(og); o.start(t); o.stop(t + 0.15);
  }
  private hat(t: number, v: number) {
    const s = this.ctx.createBufferSource(); s.buffer = this.noise;
    const f = this.ctx.createBiquadFilter(); f.type = 'highpass'; f.frequency.value = 7500;
    const g = this.env(t, 0.001, v, 0.035, this.dry, 0.05);
    s.connect(f).connect(g); s.start(t, Math.random() * 0.5, 0.06);
  }
  private bass(t: number, freq: number, dur: number, v: number) {
    const o = this.ctx.createOscillator(); o.type = 'sawtooth'; o.frequency.value = freq;
    const o2 = this.ctx.createOscillator(); o2.type = 'sine'; o2.frequency.value = freq;
    const f = this.ctx.createBiquadFilter(); f.type = 'lowpass'; f.Q.value = 2;
    f.frequency.setValueAtTime(900, t); f.frequency.exponentialRampToValueAtTime(220, t + dur);
    const g = this.env(t, 0.008, v, dur, this.dry, 0);
    o.connect(f).connect(g); o2.connect(g);
    o.start(t); o2.start(t); o.stop(t + dur + 0.05); o2.stop(t + dur + 0.05);
  }
  private rhodes(t: number, freq: number, dur: number, v: number) {
    const c = this.ctx.createOscillator(); c.frequency.value = freq;
    const m = this.ctx.createOscillator(); m.frequency.value = freq * 1.0;
    const mg = this.ctx.createGain();
    mg.gain.setValueAtTime(freq * 1.6, t); mg.gain.exponentialRampToValueAtTime(freq * 0.08, t + 0.6);
    m.connect(mg).connect(c.frequency);
    const tr = this.ctx.createOscillator(); tr.frequency.value = 4.5;
    const trg = this.ctx.createGain(); trg.gain.value = v * 0.25;
    const g = this.env(t, 0.006, v, Math.min(dur, 2.8), this.dry, 0.35);
    tr.connect(trg).connect(g.gain);
    c.connect(g);
    for (const o of [c, m, tr]) { o.start(t); o.stop(t + Math.min(dur, 2.8) + 0.1); }
  }
  private pad(t: number, freq: number, dur: number, v: number) {
    const f = this.ctx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 1100; f.Q.value = 0.5;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(v, t + dur * 0.35); g.gain.linearRampToValueAtTime(0.0001, t + dur * 1.05);
    f.connect(g); g.connect(this.dry);
    const s = this.ctx.createGain(); s.gain.value = 0.6; g.connect(s).connect(this.verb);
    for (const det of [-7, 6]) {
      const o = this.ctx.createOscillator(); o.type = 'sawtooth'; o.frequency.value = freq; o.detune.value = det;
      o.connect(f); o.start(t); o.stop(t + dur * 1.1);
    }
  }
  private pluck(t: number, freq: number, dur: number, v: number, toDelay = false) {
    const o = this.ctx.createOscillator(); o.type = 'square'; o.frequency.value = freq;
    const f = this.ctx.createBiquadFilter(); f.type = 'lowpass'; f.Q.value = 3;
    f.frequency.setValueAtTime(freq * 6, t); f.frequency.exponentialRampToValueAtTime(freq * 1.2, t + dur);
    const g = this.env(t, 0.003, v, dur, this.dry, 0.2);
    o.connect(f).connect(g);
    if (toDelay) { const d = this.ctx.createGain(); d.gain.value = 0.6; g.connect(d).connect(this.delay); }
    o.start(t); o.stop(t + dur + 0.05);
  }
  private stab(t: number, freq: number, dur: number, v: number) {
    const o = this.ctx.createOscillator(); o.type = 'sawtooth'; o.frequency.value = freq;
    const f = this.ctx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.setValueAtTime(3000, t); f.frequency.exponentialRampToValueAtTime(500, t + dur);
    const g = this.env(t, 0.004, v, dur, this.dry, 0.2);
    o.connect(f).connect(g); o.start(t); o.stop(t + dur + 0.05);
  }
  private lead(t: number, freq: number, dur: number, v: number) {
    const o = this.ctx.createOscillator(); o.type = 'triangle'; o.frequency.value = freq;
    const vib = this.ctx.createOscillator(); vib.frequency.value = 5.2;
    const vg = this.ctx.createGain(); vg.gain.setValueAtTime(0, t); vg.gain.linearRampToValueAtTime(freq * 0.006, t + dur);
    vib.connect(vg).connect(o.frequency);
    const g = this.env(t, 0.02, v, dur, this.dry, 0.4);
    const d = this.ctx.createGain(); d.gain.value = 0.5; g.connect(d).connect(this.delay);
    o.connect(g); o.start(t); vib.start(t); o.stop(t + dur + 0.1); vib.stop(t + dur + 0.1);
  }
}
