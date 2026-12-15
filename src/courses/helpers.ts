// Course authoring helpers: serpentine trail generation and automatic feature layout on straights.
import { Trail, type FeatureDef, type TrailDef } from '../world/trail';
import { Noise } from '../core/noise';
import { Rng } from '../core/rng';
import { clamp, smoothstep } from '../core/math';

export function snake(o: {
  from: [number, number]; to: [number, number]; turns: number; amp: number; seed: number; jitter?: number; pts?: number; ampFn?: (t: number) => number; phase?: number;
}): number[][] {
  const n = o.pts ?? Math.max(8, Math.round(o.turns * 5 + 6));
  const [x0, z0] = o.from, [x1, z1] = o.to;
  const dx = x1 - x0, dz = z1 - z0;
  const len = Math.hypot(dx, dz);
  const ux = dx / len, uz = dz / len, lx = uz, lz = -ux;
  const noise = new Noise(o.seed);
  const out: number[][] = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const env = smoothstep(0, 0.08, t) * smoothstep(1, 0.92, t);
    const a = (o.ampFn ? o.ampFn(t) : 1) * o.amp;
    const off = Math.sin(Math.PI * o.turns * t + (o.phase ?? 0)) * a * env + noise.n2(t * 6, 3.3) * (o.jitter ?? 0) * env;
    out.push([x0 + dx * t + lx * off, z0 + dz * t + lz * off]);
  }
  return out;
}

export type PlanItem =
  | { f: 'jump'; h: number; lip?: number; speed: number; table?: boolean; name?: string; land?: number; power?: number }
  | { f: 'rollers'; n: number; h?: number; sp?: number }
  | { f: 'drop'; h: number; name?: string; runup?: number }
  | { f: 'bump'; h: number; len: number }
  | { f: 'step'; h: number; len?: number }
  | { f: 'gap'; len: number };

function footprint(p: PlanItem): number {
  switch (p.f) {
    case 'jump': {
      const lip = ((p.lip ?? 28) * Math.PI) / 180;
      const lt = ((p.power ?? 2) * p.h) / Math.tan(lip);
      const v = p.speed / 3.6;
      const vl2 = Math.max(4, v * v - 2 * 9.81 * p.h * 0.95);
      const gap = Math.max(1.5, (vl2 * Math.sin(2 * lip * 0.9)) / 9.81 * 0.8);
      return lt + gap + (2.0 * p.h * 0.92) / Math.tan(((p.land ?? 28) * Math.PI) / 180) + 5;
    }
    case 'rollers': return Math.max(p.sp ?? 6, 4 + (p.h ?? 0.6) * 4.5) * p.n + 2;
    case 'drop': return p.h / Math.tan((10 * Math.PI) / 180) + (p.runup ?? 7) + 9;
    case 'bump': return p.len + 2;
    case 'step': return (p.len ?? 8) + 2;
    case 'gap': return p.len;
  }
}

/** Lay out planned features along a trail, only where it runs straight enough. */
export function layout(points: number[][], plan: PlanItem[], opts: { start?: number; end?: number; kmax?: number; spacing?: number; width?: number; spread?: boolean } = {}): FeatureDef[] {
  const t = new Trail({ id: 'tmp', points, width: opts.width ?? 3 }, 1);
  const kmax = opts.kmax ?? 1 / 45;
  const end = t.length - (opts.end ?? 40);
  let spacing = opts.spacing ?? 14;
  let s = opts.start ?? 30;
  if (opts.spread) {
    // distribute the plan over the whole trail (leave some slack for waiting on straights)
    let used = 0, count = 0;
    for (const p of plan) { if (p.f === 'gap') { used += p.len; continue; } used += footprint(p) + (p.f === 'jump' ? 8 : 3); count++; }
    spacing = Math.max(spacing, ((end - s - used) / Math.max(1, count)) * 0.8);
  }
  const out: FeatureDef[] = [];
  const DS = 0.25;
  const straightFrom = (s0: number, len: number) => {
    for (let x = s0; x <= s0 + len; x += 1) {
      const i = Math.min(t.n - 1, Math.round(x / DS));
      if (Math.abs(t.kappa[i]) > kmax) return x;
    }
    return -1;
  };
  for (const p of plan) {
    if (p.f === 'gap') { s += p.len; continue; }
    const fp = footprint(p);
    const pre = p.f === 'jump' ? 8 : p.f === 'drop' ? 3 : 3;
    let tries = 0;
    while (s + pre + fp < end && tries < 400) {
      const bad = straightFrom(s, pre + fp);
      if (bad < 0) break;
      s = bad + 2;
      tries++;
    }
    if (s + pre + fp >= end) break;
    const at = s + pre;
    switch (p.f) {
      case 'jump': out.push({ type: 'jump', at, height: p.h, lip: p.lip ?? 28, speed: p.speed, table: p.table, name: p.name, land: p.land, power: p.power }); break;
      case 'rollers': out.push({ type: 'rollers', at, count: p.n, height: p.h ?? 0.6, spacing: p.sp ?? 5 }); break;
      case 'drop': out.push({ type: 'drop', at, height: p.h, name: p.name, runup: p.runup }); break;
      case 'bump': out.push({ type: 'bump', at: at + p.len / 2, height: p.h, length: p.len }); break;
      case 'step': out.push({ type: 'step', at, height: p.h, length: p.len }); break;
    }
    s = at + fp + spacing;
  }
  return out;
}

/** Positions along a trail for collectibles, spaced and slightly offset. */
export function coinsAlong(trail: string, from: number, to: number, every: number, seed = 1, h = 1.3) {
  const r = new Rng(seed);
  const out: { trail: string; s: number; d: number; h: number }[] = [];
  for (let s = from; s < to; s += every) out.push({ trail, s, d: r.range(-0.8, 0.8), h });
  return out;
}

export function trailLength(def: TrailDef) {
  return new Trail(def, 1).length;
}

export const lerpC = (a: number, b: number, t: number) => a + (b - a) * clamp(t, 0, 1);

/** Distance-to-path field on a coarse grid (continuous, bilinear). Used to shape terrain around a planned trail. */
export class PathField {
  private d: Float32Array;
  private nx: number;
  private nz: number;
  constructor(paths: number[][][], private x0: number, private z0: number, x1: number, z1: number, private cell = 4) {
    this.nx = Math.ceil((x1 - x0) / cell) + 1;
    this.nz = Math.ceil((z1 - z0) / cell) + 1;
    this.d = new Float32Array(this.nx * this.nz);
    const segs: number[] = [];
    for (const pts of paths) for (let i = 0; i < pts.length - 1; i++) segs.push(pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1]);
    for (let j = 0; j < this.nz; j++) for (let i = 0; i < this.nx; i++) {
      const x = x0 + i * cell, z = z0 + j * cell;
      let best = 1e9;
      for (let k = 0; k < segs.length; k += 4) {
        const ax = segs[k], az = segs[k + 1], bx = segs[k + 2], bz = segs[k + 3];
        const ex = bx - ax, ez = bz - az;
        const t = clamp(((x - ax) * ex + (z - az) * ez) / (ex * ex + ez * ez || 1), 0, 1);
        const dx = x - ax - ex * t, dz = z - az - ez * t;
        const dd = dx * dx + dz * dz;
        if (dd < best) best = dd;
      }
      this.d[j * this.nx + i] = Math.sqrt(best);
    }
  }
  dist(x: number, z: number) {
    const gx = clamp((x - this.x0) / this.cell, 0, this.nx - 1.001), gz = clamp((z - this.z0) / this.cell, 0, this.nz - 1.001);
    const i = Math.floor(gx), j = Math.floor(gz), fx = gx - i, fz = gz - j;
    const k = j * this.nx + i, d = this.d;
    const a = d[k] + (d[k + 1] - d[k]) * fx, b = d[k + this.nx] + (d[k + this.nx + 1] - d[k + this.nx]) * fx;
    const out = a + (b - a) * fz;
    // outside the grid keep growing so far terrain is not flattened
    const ox = Math.max(0, this.x0 - x, x - (this.x0 + (this.nx - 1) * this.cell));
    const oz = Math.max(0, this.z0 - z, z - (this.z0 + (this.nz - 1) * this.cell));
    return out + Math.hypot(ox, oz);
  }
}
