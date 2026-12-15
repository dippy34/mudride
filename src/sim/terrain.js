// ---------------------------------------------------------------------------
// MUDRIDE — deformable heightfield terrain
//
// The trail is a 1-D heightfield sampled every `res` metres. On top of the
// immutable designed surface sits a deformation layer (ruts carved by tyres and
// berms of displaced material) and a mud layer (depth + wetness) that drives
// grip, drag, spray and shading.
// ---------------------------------------------------------------------------
import { clamp, clamp01, lerp, smoothstep, fbm1, noise1 } from '../core/math.js';

export const MAT = {
  DIRT: 0, MUD: 1, ROCK: 2, GRASS: 3, SNOW: 4, WOOD: 5, METAL: 6, SAND: 7, ICE: 8, ASPHALT: 9,
};

export const MAT_PROPS = [
  // grip  roll   deform  spray             bounce  name
  { grip: 1.00, roll: 0.018, deform: 0.55, spray: 0.5, bounce: 0.14, name: 'dirt' },
  { grip: 0.74, roll: 0.075, deform: 1.00, spray: 1.0, bounce: 0.05, name: 'mud' },
  { grip: 1.18, roll: 0.012, deform: 0.03, spray: 0.1, bounce: 0.30, name: 'rock' },
  { grip: 0.86, roll: 0.035, deform: 0.30, spray: 0.3, bounce: 0.18, name: 'grass' },
  { grip: 0.66, roll: 0.055, deform: 0.85, spray: 0.9, bounce: 0.08, name: 'snow' },
  { grip: 0.92, roll: 0.014, deform: 0.00, spray: 0.0, bounce: 0.26, name: 'wood' },
  { grip: 0.78, roll: 0.008, deform: 0.00, spray: 0.0, bounce: 0.40, name: 'metal' },
  { grip: 0.70, roll: 0.065, deform: 0.90, spray: 0.7, bounce: 0.06, name: 'sand' },
  { grip: 0.26, roll: 0.006, deform: 0.00, spray: 0.0, bounce: 0.22, name: 'ice' },
  { grip: 1.25, roll: 0.010, deform: 0.00, spray: 0.0, bounce: 0.22, name: 'asphalt' },
];

export class Terrain {
  constructor(length = 1200, res = 0.1) {
    this.res = res;
    this.length = length;
    this.n = Math.ceil(length / res) + 4;
    this.base = new Float32Array(this.n);
    this.deform = new Float32Array(this.n);
    this.mud = new Float32Array(this.n);      // 0..1 depth of soft material
    this.wet = new Float32Array(this.n);      // 0..1 moisture (visual + grip)
    this.mat = new Uint8Array(this.n);
    this.rutAge = new Float32Array(this.n);   // for drying / settling
    this.water = [];      // {x0,x1,level,depth,flow}
    this.voids = [];      // {x0,x1} regions with no ground (deep gaps)
    this.props = [];      // decorative/structural props
    this.markers = [];    // {x, type, label}
    this.finishX = length - 20;
    this.startX = 8;
    this.dirtyMin = 0; this.dirtyMax = this.n - 1;
  }

  idx(x) { return clamp(x / this.res, 0, this.n - 2); }

  heightAt(x) {
    const f = this.idx(x);
    const i = f | 0;
    const t = f - i;
    const a = this.base[i] + this.deform[i];
    const b = this.base[i + 1] + this.deform[i + 1];
    return a + (b - a) * t;
  }

  baseAt(x) {
    const f = this.idx(x);
    const i = f | 0, t = f - i;
    return this.base[i] + (this.base[i + 1] - this.base[i]) * t;
  }

  normalAt(x) {
    const d = this.res * 2;
    const h0 = this.heightAt(x - d), h1 = this.heightAt(x + d);
    const dx = (h1 - h0) / (d * 2);
    const l = Math.hypot(1, dx);
    return [-dx / l, 1 / l];
  }

  slopeAt(x) {
    const d = this.res * 2;
    return (this.heightAt(x + d) - this.heightAt(x - d)) / (d * 2);
  }

  matAt(x) { return this.mat[clamp(Math.round(x / this.res), 0, this.n - 1)]; }
  mudAt(x) {
    const f = this.idx(x), i = f | 0, t = f - i;
    return this.mud[i] + (this.mud[i + 1] - this.mud[i]) * t;
  }
  wetAt(x) {
    const f = this.idx(x), i = f | 0, t = f - i;
    return this.wet[i] + (this.wet[i + 1] - this.wet[i]) * t;
  }
  rutAt(x) {
    const f = this.idx(x), i = f | 0, t = f - i;
    return -(this.deform[i] + (this.deform[i + 1] - this.deform[i]) * t);
  }

  // Effective grip/roll at a point, blending material with mud state.
  surfaceAt(x) {
    const m = MAT_PROPS[this.matAt(x)] || MAT_PROPS[0];
    const mud = this.mudAt(x);
    const wet = this.wetAt(x);
    const rut = clamp01(this.rutAt(x) / 0.18);
    // mud reduces grip, wetness reduces further, ruts give a little back (bite)
    const grip = m.grip * lerp(1, 0.70, mud) * lerp(1, 0.86, wet) * lerp(1, 1.16, rut * mud);
    const roll = m.roll + mud * 0.07 + wet * 0.012;
    return { m, grip, roll, mud, wet, rut, deform: m.deform * lerp(0.35, 1, mud) };
  }

  waterAt(x) {
    for (const w of this.water) if (x >= w.x0 && x <= w.x1) return w;
    return null;
  }

  inVoid(x) {
    for (const v of this.voids) if (x >= v.x0 && x <= v.x1) return true;
    return false;
  }

  // Where to put a rider back on the trail near x.
  //
  // A checkpoint can sit a few metres before a gap, leaving no room to build
  // the speed the gap needs; it can also sit in a bog or on a steep face, where
  // a rider dropped in from a standstill never gets going again. So rather than
  // trust the checkpoint, score every metre of a window behind it and take the
  // best spot: firm, not too steep, out of any hole, with a run-up if one is
  // needed. `floor` keeps it from rolling the run back past the checkpoint
  // before last.
  spawnNear(x, floor = this.startX) {
    // the lip of the next gap, if one is close enough to matter
    let edge = null;
    for (const v of this.voids) {
      const d = v.x0 - x;
      if (d > -2 && d < 48 && (edge === null || v.x0 < edge)) edge = v.x0;
    }
    // never roll back across an earlier gap to find a run-up
    let lo = Math.max(this.startX, floor);
    for (const v of this.voids) if (v.x1 < x && v.x1 > lo) lo = v.x1 + 3;
    lo = Math.max(lo, x - 46);
    const hi = Math.min(this.finishX - 6, x + 5);
    if (hi <= lo) return clamp(x, this.startX, this.finishX - 2);

    let bestX = clamp(x, lo, hi), bestScore = -Infinity;
    for (let px = lo; px <= hi; px += 0.5) {
      if (this.inVoid(px)) continue;
      const slope = this.slopeAt(px);
      const mud = this.mudAt(px);
      let sc = 0;
      sc -= Math.abs(px - x) * 0.025;                 // stay near the checkpoint
      sc -= mud * 2.4;                                // firm ground to pull away on
      if (slope > 0) sc -= slope * 3.2;               // never facing up a wall
      else sc += Math.min(-slope, 0.35) * 1.2;        // a little downhill is ideal
      sc -= Math.max(0, Math.abs(slope) - 0.5) * 4;   // not on a steep face either
      if (edge !== null) {
        // reward having room to get up to speed before the lip
        const run = edge - px;
        sc += Math.min(run, 44) * 0.07;
        if (run < 14) sc -= 6;                        // right on the edge: no
      }
      if (this.waterAt(px)) sc -= 3;
      if (sc > bestScore) { bestScore = sc; bestX = px; }
    }
    return clamp(bestX, this.startX, this.finishX - 2);
  }

  // --- deformation ---------------------------------------------------------
  // Carve a rut and push displaced material into berms at the edges.
  carve(x, radius, depth, hardness = 1) {
    if (depth <= 0) return 0;
    const i0 = clamp(Math.floor((x - radius) / this.res), 0, this.n - 1);
    const i1 = clamp(Math.ceil((x + radius) / this.res), 0, this.n - 1);
    let moved = 0;
    for (let i = i0; i <= i1; i++) {
      const px = i * this.res;
      const d = Math.abs(px - x) / radius;
      if (d > 1) continue;
      const soft = this.mud[i];
      if (soft <= 0.02) continue;
      const w = Math.cos(d * Math.PI * 0.5);
      const maxRut = 0.03 + soft * 0.30;
      const cur = -this.deform[i];
      const room = Math.max(0, maxRut - cur);
      const dd = Math.min(room, depth * w * w * hardness * soft);
      this.deform[i] -= dd;
      this.rutAge[i] = 0;
      moved += dd;
    }
    // berm: displaced mud piles just outside the footprint
    if (moved > 0) {
      const bermW = radius * 0.9;
      for (const sgn of [-1, 1]) {
        const bx = x + sgn * radius * 1.05;
        const j0 = clamp(Math.floor((bx - bermW) / this.res), 0, this.n - 1);
        const j1 = clamp(Math.ceil((bx + bermW) / this.res), 0, this.n - 1);
        for (let j = j0; j <= j1; j++) {
          const d = Math.abs(j * this.res - bx) / bermW;
          if (d > 1) continue;
          const w = (1 - d) * (1 - d);
          this.deform[j] += moved * 0.18 * w / Math.max(1, (j1 - j0) * 0.35);
        }
      }
    }
    this.dirtyMin = Math.min(this.dirtyMin, i0 - 2);
    this.dirtyMax = Math.max(this.dirtyMax, i1 + 2);
    return moved;
  }

  // Pack/settle: ruts slowly relax, berms slump. Called each frame for the
  // region near the rider only, so cost is bounded.
  settle(cx, span, dt) {
    const i0 = clamp(Math.floor((cx - span) / this.res), 1, this.n - 2);
    const i1 = clamp(Math.ceil((cx + span) / this.res), 1, this.n - 2);
    const k = clamp01(dt * 0.9);
    for (let i = i0; i <= i1; i++) {
      if (this.deform[i] === 0) continue;
      const avg = (this.deform[i - 1] + this.deform[i + 1]) * 0.5;
      this.deform[i] = lerp(this.deform[i], avg, k * 0.25);
      if (this.deform[i] > 0) this.deform[i] *= 1 - k * 0.12; // berms slump faster
      if (Math.abs(this.deform[i]) < 1e-4) this.deform[i] = 0;
      this.rutAge[i] += dt;
    }
  }

  resetDeform() {
    this.deform.fill(0);
    this.rutAge.fill(0);
    this.dirtyMin = 0; this.dirtyMax = this.n - 1;
  }

  // --- building ------------------------------------------------------------
  smooth(x0, x1, passes = 1, k = 0.5) {
    const i0 = clamp(Math.floor(x0 / this.res), 1, this.n - 2);
    const i1 = clamp(Math.ceil(x1 / this.res), 1, this.n - 2);
    for (let p = 0; p < passes; p++) {
      const copy = this.base.slice(i0 - 1, i1 + 2);
      for (let i = i0; i <= i1; i++) {
        const j = i - (i0 - 1);
        this.base[i] = lerp(this.base[i], (copy[j - 1] + copy[j] * 2 + copy[j + 1]) * 0.25, k);
      }
    }
  }

  setRange(x0, x1, fn) {
    const i0 = clamp(Math.floor(x0 / this.res), 0, this.n - 1);
    const i1 = clamp(Math.ceil(x1 / this.res), 0, this.n - 1);
    for (let i = i0; i <= i1; i++) {
      const x = i * this.res;
      const t = x1 > x0 ? clamp01((x - x0) / (x1 - x0)) : 0;
      fn(i, x, t);
    }
  }

  paint(x0, x1, mat, mud, wet) {
    this.setRange(x0, x1, (i) => {
      if (mat !== undefined && mat !== null) this.mat[i] = mat;
      if (mud !== undefined && mud !== null) this.mud[i] = mud;
      if (wet !== undefined && wet !== null) this.wet[i] = wet;
    });
  }

  // Build a renderable polyline of the current surface (with deformation).
  sampleStrip(x0, x1, step, out) {
    const count = Math.ceil((x1 - x0) / step) + 1;
    const arr = out && out.length >= count * 2 ? out : new Float32Array(count * 2);
    for (let i = 0; i < count; i++) {
      const x = x0 + i * step;
      arr[i * 2] = x;
      arr[i * 2 + 1] = this.heightAt(x);
    }
    return { arr, count };
  }
}
