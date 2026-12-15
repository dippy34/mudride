// Trail splines: dense arc-length samples with a height profile, jump features, berms and queries.
import { clamp, smoothstep, lerp } from '../core/math';
import { Noise } from '../core/noise';
import type { SurfaceMat } from './types';

export type FeatureDef =
  | { type: 'jump'; at: number; height: number; lip: number; gap?: number; speed?: number; land?: number; landHeight?: number; table?: boolean; power?: number; name?: string; pit?: number; landLength?: number }
  | { type: 'rollers'; at: number; count: number; height?: number; spacing?: number; name?: string }
  | { type: 'drop'; at: number; height: number; land?: number; runup?: number; name?: string }
  | { type: 'step'; at: number; height: number; length?: number; recover?: number } // smooth step up (+) or down (-), easing back to the base line over `recover` metres
  | { type: 'bump'; at: number; height: number; length: number };

export interface BermDef { from: number; to: number; height?: number; side?: 1 | -1 }
export interface RangeDef { from: number; to: number; value: number }

export interface TrailDef {
  id: string;
  /** Control points [x, z] or [x, z, y]. */
  points: number[][];
  width?: number;
  widths?: RangeDef[];
  features?: FeatureDef[];
  berms?: BermDef[];
  /** Auto berm strength for tight turns (0 = none). */
  autoBerms?: number;
  rough?: RangeDef[];
  /** Base profile smoothing (metres). */
  smooth?: number;
  /** Keep the base profile from going uphill by more than this grade (e.g. 0.02). Undefined = no constraint. */
  maxClimb?: number;
  surface?: SurfaceMat;
  /** Sections that are built from timber rather than carved (s ranges). */
  wood?: { from: number; to: number; height?: number; width?: number; ramp?: number; drop?: boolean }[];
  /** Skip carving the terrain (e.g. a line drawn over a deck). */
  noCarve?: boolean;
  /** Routing line only (progress, minimap, coins): not painted on the ground. */
  hidden?: boolean;
  /** Extra trail-mask spread / dirt look. */
  dirtiness?: number;
}

export interface JumpInfo {
  name?: string;
  sStart: number;
  sLip: number;
  sKnuckle: number;
  sEnd: number;
  sweetFrom: number;
  sweetTo: number;
  speed: number; // design speed m/s
  height: number;
}

export interface TrailHit {
  i: number;
  s: number;
  d: number; // signed lateral offset, + = left of travel direction
  dist: number;
}

const DS = 0.25;
const G = 9.81;

function centripetalCatmull(points: number[][], spacing = 0.5): number[][] {
  // Returns a dense polyline through control points (x, z, y?) using centripetal Catmull-Rom.
  const out: number[][] = [];
  const P = points;
  const n = P.length;
  const get = (i: number) => {
    if (i < 0) { // extrapolate
      const a = P[0], b = P[1];
      return [2 * a[0] - b[0], 2 * a[1] - b[1], a[2] !== undefined && b[2] !== undefined ? 2 * a[2] - b[2] : a[2]];
    }
    if (i >= n) {
      const a = P[n - 1], b = P[n - 2];
      return [2 * a[0] - b[0], 2 * a[1] - b[1], a[2] !== undefined && b[2] !== undefined ? 2 * a[2] - b[2] : a[2]];
    }
    return P[i];
  };
  for (let i = 0; i < n - 1; i++) {
    const p0 = get(i - 1), p1 = get(i), p2 = get(i + 1), p3 = get(i + 2);
    const d01 = Math.pow(Math.hypot(p1[0] - p0[0], p1[1] - p0[1]) || 1e-3, 0.5);
    const d12 = Math.pow(Math.hypot(p2[0] - p1[0], p2[1] - p1[1]) || 1e-3, 0.5);
    const d23 = Math.pow(Math.hypot(p3[0] - p2[0], p3[1] - p2[1]) || 1e-3, 0.5);
    const segLen = Math.hypot(p2[0] - p1[0], p2[1] - p1[1]);
    const steps = Math.max(2, Math.ceil(segLen / spacing));
    for (let k = 0; k < steps; k++) {
      const t = k / steps;
      const pt: number[] = [];
      for (let c = 0; c < 3; c++) {
        const v0 = p0[c], v1 = p1[c], v2 = p2[c], v3 = p3[c];
        if (v1 === undefined || v2 === undefined) { pt.push(NaN); continue; }
        const a0 = v0 ?? v1, a3 = v3 ?? v2;
        // Barry-Goldman pyramidal formulation with centripetal knots
        const t0 = 0, t1 = d01, t2 = t1 + d12, t3 = t2 + d23;
        const tt = t1 + t * (t2 - t1);
        const A1 = ((t1 - tt) * a0 + (tt - t0) * v1) / (t1 - t0);
        const A2 = ((t2 - tt) * v1 + (tt - t1) * v2) / (t2 - t1);
        const A3 = ((t3 - tt) * v2 + (tt - t2) * a3) / (t3 - t2);
        const B1 = ((t2 - tt) * A1 + (tt - t0) * A2) / (t2 - t0);
        const B2 = ((t3 - tt) * A2 + (tt - t1) * A3) / (t3 - t1);
        pt.push(((t2 - tt) * B1 + (tt - t1) * B2) / (t2 - t1));
      }
      out.push(pt);
    }
  }
  const last = P[n - 1];
  out.push([last[0], last[1], last[2] ?? NaN]);
  return out;
}

/** Smooth max/min helpers for rounding piecewise profiles. */
function smin(a: number, b: number, k: number) {
  const h = Math.max(k - Math.abs(a - b), 0) / k;
  return Math.min(a, b) - h * h * k * 0.25;
}
function smax(a: number, b: number, k: number) { return -smin(-a, -b, k); }

export class Trail {
  readonly id: string;
  readonly def: TrailDef;
  n = 0;
  length = 0;
  px!: Float32Array;
  pz!: Float32Array;
  base!: Float32Array; // smoothed base height
  dy!: Float32Array; // feature offsets
  tx!: Float32Array;
  tz!: Float32Array;
  kappa!: Float32Array;
  width!: Float32Array;
  bank!: Float32Array; // berm height signed (+ raises the left side)
  rough!: Float32Array;
  woodH!: Float32Array; // >0 where the trail is a timber deck (height above ground)
  jumps: JumpInfo[] = [];
  private hash = new Map<number, number[]>();
  private hashCell = 8;
  private noise: Noise;

  constructor(def: TrailDef, seed: number) {
    this.def = def;
    this.id = def.id;
    this.noise = new Noise(seed * 7 + 13);
    this.buildPath();
  }

  private buildPath() {
    const dense = centripetalCatmull(this.def.points, 0.4);
    // arc length resample
    const cum: number[] = [0];
    for (let i = 1; i < dense.length; i++) cum.push(cum[i - 1] + Math.hypot(dense[i][0] - dense[i - 1][0], dense[i][1] - dense[i - 1][1]));
    const total = cum[cum.length - 1];
    const n = Math.max(2, Math.floor(total / DS) + 1);
    this.n = n;
    this.length = (n - 1) * DS;
    this.px = new Float32Array(n);
    this.pz = new Float32Array(n);
    this.base = new Float32Array(n);
    this.dy = new Float32Array(n);
    this.tx = new Float32Array(n);
    this.tz = new Float32Array(n);
    this.kappa = new Float32Array(n);
    this.width = new Float32Array(n);
    this.bank = new Float32Array(n);
    this.rough = new Float32Array(n);
    this.woodH = new Float32Array(n);
    const yGiven = new Float32Array(n);
    let k = 0;
    for (let i = 0; i < n; i++) {
      const s = i * DS;
      while (k < cum.length - 2 && cum[k + 1] < s) k++;
      const t = clamp((s - cum[k]) / Math.max(1e-6, cum[k + 1] - cum[k]), 0, 1);
      const a = dense[k], b = dense[k + 1];
      this.px[i] = lerp(a[0], b[0], t);
      this.pz[i] = lerp(a[1], b[1], t);
      yGiven[i] = isNaN(a[2]) || isNaN(b[2]) ? NaN : lerp(a[2], b[2], t);
    }
    (this as unknown as { yGiven: Float32Array }).yGiven = yGiven;
    // tangents (central difference) & curvature
    for (let i = 0; i < n; i++) {
      const i0 = Math.max(0, i - 2), i1 = Math.min(n - 1, i + 2);
      let dx = this.px[i1] - this.px[i0], dz = this.pz[i1] - this.pz[i0];
      const l = Math.hypot(dx, dz) || 1;
      dx /= l; dz /= l;
      this.tx[i] = dx;
      this.tz[i] = dz;
    }
    for (let i = 0; i < n; i++) {
      const i0 = Math.max(0, i - 4), i1 = Math.min(n - 1, i + 4);
      const a0 = Math.atan2(this.tx[i0], this.tz[i0]);
      const a1 = Math.atan2(this.tx[i1], this.tz[i1]);
      let da = a1 - a0;
      while (da > Math.PI) da -= Math.PI * 2;
      while (da < -Math.PI) da += Math.PI * 2;
      // d(fwd)/d(yaw) is the left vector (tz, 0, -tx): yaw increases when turning left, so kappa > 0 = left turn.
      this.kappa[i] = da / ((i1 - i0) * DS);
    }
    // widths
    const w0 = this.def.width ?? 3.2;
    for (let i = 0; i < n; i++) this.width[i] = w0;
    for (const r of this.def.widths ?? []) this.applyRange(this.width, r.from, r.to, r.value, 6);
    for (const r of this.def.rough ?? []) this.applyRange(this.rough, r.from, r.to, r.value, 4);
    // spatial hash
    for (let i = 0; i < n; i += 2) {
      const key = this.key(this.px[i], this.pz[i]);
      let arr = this.hash.get(key);
      if (!arr) this.hash.set(key, (arr = []));
      arr.push(i);
    }
  }

  private applyRange(arr: Float32Array, from: number, to: number, value: number, blend: number) {
    for (let i = 0; i < this.n; i++) {
      const s = i * DS;
      const w = smoothstep(from - blend, from, s) * (1 - smoothstep(to, to + blend, s));
      if (w > 0) arr[i] = lerp(arr[i], value, w);
    }
  }

  private key(x: number, z: number) {
    return (Math.floor(x / this.hashCell) + 4096) * 8192 + (Math.floor(z / this.hashCell) + 4096);
  }

  /** Build the vertical profile. groundAt samples the natural terrain. */
  buildProfile(groundAt: (x: number, z: number) => number) {
    const n = this.n;
    const yGiven = (this as unknown as { yGiven: Float32Array }).yGiven;
    const raw = new Float32Array(n);
    const hasGiven = this.def.points.some((p) => p.length > 2);
    for (let i = 0; i < n; i++) {
      // sample ground across the trail width to avoid following micro-bumps
      const lx = this.tz[i], lz = -this.tx[i];
      const w = this.width[i] * 0.5;
      let h = 0;
      h += groundAt(this.px[i], this.pz[i]) * 2;
      h += groundAt(this.px[i] + lx * w, this.pz[i] + lz * w);
      h += groundAt(this.px[i] - lx * w, this.pz[i] - lz * w);
      raw[i] = h / 4;
      if (hasGiven && !isNaN(yGiven[i])) raw[i] = yGiven[i];
    }
    // Gaussian-ish smoothing via repeated box blur
    const sigma = this.def.smooth ?? 6;
    const radius = Math.max(1, Math.round(sigma / DS));
    let a = raw, b = new Float32Array(n);
    for (let pass = 0; pass < 3; pass++) {
      let acc = 0;
      const win = radius * 2 + 1;
      for (let i = -radius; i <= radius; i++) acc += a[clamp(i, 0, n - 1)];
      for (let i = 0; i < n; i++) {
        b[i] = acc / win;
        acc += a[clamp(i + radius + 1, 0, n - 1)] - a[clamp(i - radius, 0, n - 1)];
      }
      const t = a; a = b; b = t;
    }
    // Optional: forbid climbing
    if (this.def.maxClimb !== undefined) {
      const mc = this.def.maxClimb * DS;
      for (let i = 1; i < n; i++) if (a[i] > a[i - 1] + mc) a[i] = a[i - 1] + mc;
    }
    this.base = a;
    this.buildFeatures();
    this.buildBerms();
    this.buildWood();
  }

  /** Base slope (dy/ds) around s. */
  baseSlope(s: number, span = 6) {
    const y0 = this.sampleArr(this.base, s - span), y1 = this.sampleArr(this.base, s + span);
    return (y1 - y0) / (2 * span);
  }

  private buildFeatures() {
    const n = this.n;
    const dy = this.dy;
    // step offsets accumulate separately so later features sit on the stepped base line
    const stepOff = new Float32Array(n);
    const add = (from: number, to: number, fn: (s: number) => number, mode: 'max' | 'add' = 'max') => {
      const i0 = Math.max(0, Math.floor(from / DS)), i1 = Math.min(n - 1, Math.ceil(to / DS));
      for (let i = i0; i <= i1; i++) {
        const v = fn(i * DS);
        if (mode === 'add') stepOff[i] += v;
        else if (Math.abs(v) > Math.abs(dy[i]) || (v < 0 && dy[i] === 0)) dy[i] = v;
      }
    };
    for (const f of this.def.features ?? []) {
      if (f.type === 'rollers') {
        const h = f.height ?? 0.7, sp = Math.max(f.spacing ?? 6, 4 + h * 4.5);
        add(f.at, f.at + sp * f.count, (s) => {
          const u = (s - f.at) / sp;
          if (u < 0 || u > f.count) return 0;
          const v = Math.sin(Math.PI * u);
          return h * v * v;
        });
      } else if (f.type === 'bump') {
        add(f.at - f.length / 2, f.at + f.length / 2, (s) => {
          const u = (s - f.at) / (f.length / 2);
          return Math.abs(u) > 1 ? 0 : f.height * (0.5 + 0.5 * Math.cos(Math.PI * u));
        });
      } else if (f.type === 'step') {
        // Built to stay on or above the natural ground: a step-down is a gently raised approach
        // that drops back to grade; a step-up rises at `at` and eases back down afterwards.
        const L = f.length ?? 8;
        const R = f.recover ?? 70;
        const H = Math.abs(f.height);
        if (f.height < 0) add(f.at - R, f.at + L, (s) => H * smoothstep(f.at - R, f.at - R * 0.35, s) * (1 - smoothstep(f.at, f.at + L, s)), 'add');
        else add(f.at, f.at + L + 4 + R, (s) => H * smoothstep(f.at, f.at + L, s) * (1 - smoothstep(f.at + L + 4, f.at + L + 4 + R, s)), 'add');
      } else if (f.type === 'jump') {
        this.buildJump(f, add);
      } else if (f.type === 'drop') {
        // raised run-up deck then a drop onto a landing
        const H = f.height;
        const runup = f.runup ?? 8;
        const ramp = H / Math.tan(10 * Math.PI / 180);
        const s0 = f.at, sDeck = s0 + ramp, sLip = sDeck + runup;
        const beta = ((f.land ?? 22) * Math.PI) / 180;
        const g = this.baseSlope(sLip + 6);
        // design speed ~ 6 m/s off the deck; landing placed by trajectory
        const v = 7;
        const ang = Math.atan(g);
        const Ll = (H * 0.85) / Math.tan(beta);
        const a = G / (2 * v * v * Math.cos(ang) ** 2);
        const c = H - 0.6 * H * 0.85;
        const u = (0 + Math.sqrt(4 * a * c)) / (2 * a);
        const gap = Math.max(1.5, u - 0.4 * Ll);
        const sK = sLip + gap;
        const Hl = H * 0.85;
        add(s0, sK + Ll + 4, (s) => {
          if (s < sDeck) return smax(0, (s - s0) * Math.tan(10 * Math.PI / 180), 0.5);
          if (s <= sLip) return H;
          // vertical-ish drop face then landing ramp
          const face = H - (s - sLip) * 4;
          const land = smin(Hl, smax(0, Hl - Math.tan(beta) * (s - sK), 0.8), 0.8);
          return Math.max(face, s >= sK - 1 ? land : 0, 0);
        });
        this.jumps.push({ name: f.name, sStart: s0, sLip, sKnuckle: sK, sEnd: sK + Ll, sweetFrom: sK + 0.15 * Ll, sweetTo: sK + 0.7 * Ll, speed: v, height: H });
      }
    }
    for (let i = 0; i < n; i++) dy[i] += stepOff[i];
  }

  private buildJump(f: Extract<FeatureDef, { type: 'jump' }>, add: (from: number, to: number, fn: (s: number) => number, mode?: 'max' | 'add') => void) {
    const H = f.height;
    const alpha = (f.lip * Math.PI) / 180;
    const p = f.power ?? 2;
    const Lt = (p * H) / Math.tan(alpha);
    const s0 = f.at;
    const sLip = s0 + Lt;
    const Hl = f.landHeight ?? H * 0.92;
    const beta = ((f.land ?? 28) * Math.PI) / 180;
    // curved landing: steepest (beta) right after the knuckle, easing into the run-out
    const LP = 1.8;
    const Ll = f.landLength ?? (2.0 * Hl) / Math.tan(beta);
    const landAt = (x: number) => (x <= 0 ? Hl : x >= Ll ? 0 : Hl * Math.pow(1 - x / Ll, LP));
    const gamma = Math.atan(this.baseSlope(sLip + 4, 8));
    const sweetFrac = 0.3;
    // design speed = approach speed at the foot of the ramp. Climbing the lip costs speed
    // (v_lip^2 = v^2 - 2gH) and the transition/suspension soak up a little launch angle.
    // Gaps are sized for an un-popped launch landing early on the ramp; a pop carries further.
    const alphaEff = alpha * 0.9;
    const lipV = (va: number) => Math.sqrt(Math.max(4, va * va - 2 * G * H * 0.95)) * 0.98;
    const aAbs = Math.atan(Math.tan(gamma) + Math.tan(alphaEff));
    let gap: number;
    let v: number;
    const c = H - landAt(sweetFrac * Ll);
    if (f.gap !== undefined) {
      gap = f.gap;
      const u = gap + sweetFrac * Ll;
      const denom = 2 * Math.cos(aAbs) ** 2 * (Math.tan(alphaEff) * u + c);
      const vl = Math.sqrt((G * u * u) / Math.max(0.1, denom)) / 0.98;
      v = Math.sqrt(vl * vl + 2 * G * H * 0.95);
    } else {
      v = (f.speed ?? 32) / 3.6;
      const vEff = lipV(v);
      const a = G / (2 * vEff * vEff * Math.cos(aAbs) ** 2);
      const b = Math.tan(alphaEff);
      const disc = b * b + 4 * a * c;
      const u = (b + Math.sqrt(Math.max(0, disc))) / (2 * a);
      gap = Math.max(f.table ? 1.5 : 1.0, u - sweetFrac * Ll);
    }
    const sK = sLip + gap;
    const sEnd = sK + Ll;
    const pit = f.pit ?? 0;
    const k = Math.min(0.9, Hl * 0.45);
    add(s0, sEnd + 3, (s) => {
      if (s < s0) return 0;
      if (s <= sLip) {
        const t = (s - s0) / Lt;
        return H * Math.pow(t, p);
      }
      const land = smin(Hl + 0.02, landAt(s - sK), k * 0.6);
      if (f.table) {
        const deck = Math.min(H, Hl) - Math.min(0.55, 0.28 * Math.min(H, Hl));
        // deck edge rounding at the lip
        const lipRound = H - (s - sLip) * 0.9;
        return s < sK ? Math.max(deck, Math.min(H, lipRound), s > sK - 1.2 ? land : 0) : land;
      }
      // gap: back of takeoff drops steeply, landing face rises steeply
      const back = H - (s - sLip) * 1.6;
      const front = Hl - (sK - s) * 1.4;
      return Math.max(back, s < sK ? smin(Math.max(front, pit), Hl, k) : land, pit);
    });
    this.jumps.push({ name: f.name, sStart: s0, sLip, sKnuckle: sK, sEnd, sweetFrom: sK + 0.15 * Ll, sweetTo: sK + 0.72 * Ll, speed: v, height: H });
  }

  private buildBerms() {
    const n = this.n;
    const strength = new Float32Array(n);
    const heights = new Float32Array(n);
    const auto = this.def.autoBerms ?? 0;
    if (auto > 0) {
      for (let i = 0; i < n; i++) {
        const k = Math.abs(this.kappa[i]);
        const st = smoothstep(1 / 60, 1 / 18, k) * auto;
        strength[i] = st;
        heights[i] = 1.4 * st;
      }
    }
    for (const b of this.def.berms ?? []) {
      for (let i = 0; i < n; i++) {
        const s = i * DS;
        const w = smoothstep(b.from - 5, b.from + 2, s) * (1 - smoothstep(b.to - 2, b.to + 5, s));
        if (w > strength[i]) { strength[i] = w; heights[i] = (b.height ?? 1.6) * w; }
      }
    }
    // smooth heights to avoid kinks, apply curvature sign
    for (let i = 0; i < n; i++) {
      const side = Math.sign(this.kappa[i]) || 1;
      // left turn (kappa > 0): raise the right side => negative bank (raises right, d<0)
      this.bank[i] = -side * heights[i];
    }
    const tmp = new Float32Array(n);
    const R = 12;
    for (let pass = 0; pass < 2; pass++) {
      for (let i = 0; i < n; i++) {
        let acc = 0, cnt = 0;
        for (let j = -R; j <= R; j += 2) { acc += this.bank[clamp(i + j, 0, n - 1)]; cnt++; }
        tmp[i] = acc / cnt;
      }
      this.bank.set(tmp);
    }
  }

  private buildWood() {
    for (const w of this.def.wood ?? []) {
      const h = w.height ?? 1.2;
      const ramp = w.ramp ?? 4;
      const rampOut = w.drop ? 0.3 : ramp; // a drop exit ends the deck abruptly
      for (let i = 0; i < this.n; i++) {
        const s = i * DS;
        if (s < w.from || s > w.to) continue;
        const e = Math.min(1, (s - w.from) / ramp, (w.to - s) / rampOut);
        this.woodH[i] = Math.max(this.woodH[i], 0.05 + h * smoothstep(0, 1, e));
      }
      if (w.width) this.applyRange(this.width, w.from, w.to, w.width, 1);
    }
  }

  sampleArr(arr: Float32Array, s: number) {
    const f = clamp(s / DS, 0, this.n - 1.0001);
    const i = f | 0;
    const t = f - i;
    return arr[i] + (arr[i + 1] - arr[i]) * t;
  }

  /** Centre-line surface height (without cross-section). */
  centerY(s: number) { return this.sampleArr(this.base, s) + this.sampleArr(this.dy, s); }

  /** Cross-section height offset at lateral offset d (left positive). */
  crossOffset(s: number, d: number) {
    const bank = this.sampleArr(this.bank, s);
    const w = this.sampleArr(this.width, s);
    let off = 0;
    if (bank !== 0) {
      // bank > 0 raises the left (d > 0) side
      const side = bank > 0 ? 1 : -1;
      const u = clamp((d * side) / w + 0.5, 0, 1.25);
      off += Math.abs(bank) * Math.pow(Math.min(u, 1), 1.8);
    }
    const r = this.sampleArr(this.rough, s);
    if (r > 0) {
      const x = s * 0.9, y = d * 0.9;
      off += r * (this.noise.n2(x, y) * 0.6 + this.noise.n2(x * 2.3 + 7, y * 2.3) * 0.4) * 0.5;
    }
    // subtle braking bumps / texture
    off += 0.012 * this.noise.n2(s * 1.7, d * 1.3);
    return off;
  }

  surfaceY(s: number, d: number) { return this.centerY(s) + this.crossOffset(s, d); }

  /** Find nearest trail sample to (x, z). Returns null when farther than maxDist. */
  nearest(x: number, z: number, maxDist = 40, hintI = -1): TrailHit | null {
    let best = -1, bestD2 = maxDist * maxDist;
    if (hintI >= 0) {
      // local search around the hint for continuity (avoids jumping between overlapping sections)
      const r = 120;
      for (let i = Math.max(0, hintI - r); i <= Math.min(this.n - 1, hintI + r); i += 2) {
        const dx = this.px[i] - x, dz = this.pz[i] - z;
        const d2 = dx * dx + dz * dz;
        if (d2 < bestD2) { bestD2 = d2; best = i; }
      }
    }
    if (best < 0) {
      const c = this.hashCell;
      const cx = Math.floor(x / c), cz = Math.floor(z / c);
      const rad = Math.ceil(maxDist / c);
      for (let ix = cx - rad; ix <= cx + rad; ix++) {
        for (let iz = cz - rad; iz <= cz + rad; iz++) {
          const arr = this.hash.get((ix + 4096) * 8192 + (iz + 4096));
          if (!arr) continue;
          for (const i of arr) {
            const dx = this.px[i] - x, dz = this.pz[i] - z;
            const d2 = dx * dx + dz * dz;
            if (d2 < bestD2) { bestD2 = d2; best = i; }
          }
        }
      }
    }
    if (best < 0) return null;
    // refine among neighbours
    for (let i = Math.max(0, best - 3); i <= Math.min(this.n - 1, best + 3); i++) {
      const dx = this.px[i] - x, dz = this.pz[i] - z;
      const d2 = dx * dx + dz * dz;
      if (d2 < bestD2) { bestD2 = d2; best = i; }
    }
    // project onto segment for sub-sample accuracy
    const i = best;
    const tx = this.tx[i], tz = this.tz[i];
    const rx = x - this.px[i], rz = z - this.pz[i];
    const along = rx * tx + rz * tz;
    const d = rx * tz - rz * tx; // left = (tz, -tx)
    const s = clamp(i * DS + along, 0, this.length);
    return { i, s, d, dist: Math.abs(d) + Math.max(0, Math.abs(along) - DS) };
  }

  pointAt(s: number) {
    return { x: this.sampleArr(this.px, s), z: this.sampleArr(this.pz, s), y: this.centerY(s) };
  }
  dirAt(s: number) {
    const x = this.sampleArr(this.tx, s), z = this.sampleArr(this.tz, s);
    const l = Math.hypot(x, z) || 1;
    return { x: x / l, z: z / l };
  }
  widthAt(s: number) { return this.sampleArr(this.width, s); }
  woodAt(s: number) { return this.sampleArr(this.woodH, s); }
  static get DS() { return DS; }
}
