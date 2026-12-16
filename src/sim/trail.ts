// Procedural trail designer.
//
// A trail is routed across the smooth hill the way a real one is built: the rider's heading
// relative to the fall line sets the gradient, direction changes become bermed turns, and
// straights are filled with features (rollers, tabletops, doubles, drops, rock gardens) that
// are sized from the speed a rider is predicted to carry at that point.
import { DEG, GRAVITY, Rng, TAU, angleDelta, clamp, lerp, smoothstep } from '../core/math';
import { Hill } from './hill';

/** Spacing of trail samples along the centerline, meters. */
export const DS = 0.5;

export const enum Surface {
  Natural = 0,
  Dirt = 1,
  Rock = 2,
  Wood = 3,
  Mud = 4,
  Snow = 5,
  Sand = 6,
}

export type SectionType = 'start' | 'flow' | 'jumps' | 'tech' | 'chute' | 'switchbacks' | 'traverse' | 'finish';

export type FeatureKind = 'startramp' | 'roller' | 'table' | 'double' | 'drop' | 'rockgarden' | 'finish';

export interface Feature {
  kind: FeatureKind;
  /** Arc-length range covered by the feature. */
  s0: number;
  s1: number;
  /** Arc length of the take-off lip and of the landing sweet spot (jumps / drops). */
  lipS?: number;
  landS?: number;
  /** Arc-length range of the landing ramp, from its knuckle to where it runs out (jumps / drops). */
  rampS0?: number;
  rampS1?: number;
  /** Horizontal gap (m) and height (m) for display / scoring: lip height for jumps, the fall for drops. */
  gap?: number;
  height?: number;
  /** Speed (m/s) at the take-off that the feature was built for (jumps / drops). */
  speed?: number;
}

export interface TrailStyle {
  /** 1 (green) .. 5 (double black). */
  difficulty: number;
  treadHalfWidth: number;
  /** Relative weights of the section types. */
  mix: { flow: number; jumps: number; tech: number; chute: number; switchbacks: number; traverse: number };
  /** Scales lip angles and lip heights. */
  jumpSize: number;
  /** Shortest and longest table or double, lip to knuckle (m). Defaults follow the difficulty. */
  gap?: [number, number];
  /** Smallest and tallest drop (m of fall). Defaults follow the difficulty. */
  drop?: [number, number];
  /** Share of tables, doubles and drops among the jumps. Defaults follow the difficulty. */
  features?: { table: number; double: number; drop: number };
  /** 0..1, how rough rock gardens get. */
  roughness: number;
  /** Surface used for the tread. */
  tread: Surface;
  /** Hard cap on the length in meters. */
  maxLength: number;
}

export interface SectionInfo {
  type: SectionType;
  s0: number;
  s1: number;
}

export class Trail {
  n = 0;
  length = 0;
  x!: Float32Array;
  z!: Float32Array;
  /** Final centerline surface elevation, including features. */
  y!: Float32Array;
  /** Centerline elevation without features. */
  yBase!: Float32Array;
  psi!: Float32Array;
  kappa!: Float32Array;
  halfWidth!: Float32Array;
  /** tan of the tread tilt, measured towards the outside of the turn. */
  bankTan!: Float32Array;
  /** Parabolic berm coefficient on the outside of turns (1/m). */
  bermA!: Float32Array;
  /** Lateral distance from the centerline to the berm crest (0 when there is no berm). */
  bermCrest!: Float32Array;
  /** Blend distance from the built trail back to natural terrain, per side (left = +d). */
  blendL!: Float32Array;
  blendR!: Float32Array;
  /** Predicted rider speed (m/s). */
  vDesign!: Float32Array;
  surface!: Uint8Array;
  /** 0..1 micro roughness (rock gardens, roots). */
  rough!: Float32Array;
  sections: SectionInfo[] = [];
  features: Feature[] = [];
  checkpoints: number[] = [];
  startS = 6;
  finishS = 0;
  /** Smallest distance between two unrelated parts of the trail. */
  minClear = 0;
  minX = 0;
  maxX = 0;
  minZ = 0;
  maxZ = 0;
  /** Coarse spatial index for global nearest-sample queries. */
  private cellSize = 24;
  private cells = new Map<number, number[]>();

  /** Index (float) of arc length s. */
  idx(s: number): number {
    return clamp(s / DS, 0, this.n - 1);
  }

  sample(arr: Float32Array, s: number): number {
    const f = clamp(s / DS, 0, this.n - 1.0001);
    const i = Math.floor(f);
    const t = f - i;
    return arr[i] + (arr[i + 1] - arr[i]) * t;
  }

  /** Heading interpolation that respects angle wrapping. */
  headingAt(s: number): number {
    const f = clamp(s / DS, 0, this.n - 1.0001);
    const i = Math.floor(f);
    return this.psi[i] + angleDelta(this.psi[i], this.psi[i + 1]) * (f - i);
  }

  /** World position on the centerline at arc length s, lateral offset d (left positive). */
  pointAt(s: number, d: number, out: { x: number; y: number; z: number }): void {
    const psi = this.headingAt(s);
    out.x = this.sample(this.x, s) + Math.cos(psi) * d;
    out.z = this.sample(this.z, s) - Math.sin(psi) * d;
    out.y = this.sample(this.y, s);
  }

  buildIndex(): void {
    this.cells.clear();
    const cs = this.cellSize;
    for (let i = 0; i < this.n; i += 4) {
      const key = this.cellKey(Math.floor(this.x[i] / cs), Math.floor(this.z[i] / cs));
      let list = this.cells.get(key);
      if (!list) {
        list = [];
        this.cells.set(key, list);
      }
      list.push(i);
    }
  }

  private cellKey(cx: number, cz: number): number {
    return (cx + 4096) * 8192 + (cz + 4096);
  }

  /**
   * Locate the trail coordinates (s, signed lateral d; left positive) of a world position.
   * `hintS` makes the search local and continuous; pass a negative value for a global search.
   */
  locate(px: number, pz: number, hintS: number, out: { s: number; d: number; dist: number }): void {
    let best = -1;
    let bestD2 = Infinity;
    if (hintS >= 0) {
      const c = Math.round(hintS / DS);
      const lo = Math.max(0, c - 60);
      const hi = Math.min(this.n - 1, c + 60);
      for (let i = lo; i <= hi; i++) {
        const dx = px - this.x[i];
        const dz = pz - this.z[i];
        const d2 = dx * dx + dz * dz;
        if (d2 < bestD2) {
          bestD2 = d2;
          best = i;
        }
      }
    }
    if (best < 0 || bestD2 > 30 * 30) {
      const cs = this.cellSize;
      const cx = Math.floor(px / cs);
      const cz = Math.floor(pz / cs);
      for (let r = 0; r <= 12 && (best < 0 || r <= 2 || bestD2 > (r - 1) * cs * ((r - 1) * cs)); r++) {
        for (let ix = cx - r; ix <= cx + r; ix++) {
          for (let iz = cz - r; iz <= cz + r; iz++) {
            if (Math.max(Math.abs(ix - cx), Math.abs(iz - cz)) !== r) continue;
            const list = this.cells.get(this.cellKey(ix, iz));
            if (!list) continue;
            for (const i of list) {
              const dx = px - this.x[i];
              const dz = pz - this.z[i];
              const d2 = dx * dx + dz * dz;
              if (d2 < bestD2) {
                bestD2 = d2;
                best = i;
              }
            }
          }
        }
      }
      if (best < 0) best = 0;
      // Refine around the coarse hit.
      const lo = Math.max(0, best - 5);
      const hi = Math.min(this.n - 1, best + 5);
      for (let i = lo; i <= hi; i++) {
        const dx = px - this.x[i];
        const dz = pz - this.z[i];
        const d2 = dx * dx + dz * dz;
        if (d2 < bestD2) {
          bestD2 = d2;
          best = i;
        }
      }
    }
    // Project onto the adjacent segment for a continuous result.
    const i = best;
    const sinP = Math.sin(this.psi[i]);
    const cosP = Math.cos(this.psi[i]);
    const dx = px - this.x[i];
    const dz = pz - this.z[i];
    const along = dx * sinP + dz * cosP;
    out.s = clamp(i * DS + along, 0, this.length);
    out.d = dx * cosP - dz * sinP;
    out.dist = Math.sqrt(bestD2);
  }

  featureAt(s: number): Feature | null {
    for (const f of this.features) if (s >= f.s0 && s <= f.s1) return f;
    return null;
  }
}

interface SectionParams {
  /** Target downhill gradient. */
  grade: number;
  /** Limits of the angle between the heading and the fall line. */
  thetaMin: number;
  thetaMax: number;
  /** Straight distance ridden between two turns (ignored when `hold` is set). */
  straightMin: number;
  straightMax: number;
  /** Turn radius range. */
  rMin: number;
  rMax: number;
  lenMin: number;
  lenMax: number;
  /** Berm strength multiplier. */
  berm: number;
  /** Hold a steady compass heading instead of weaving (jump lines, traverses, chutes). */
  hold: boolean;
}

/** Layout rules of a section type at difficulty d; `soft` is extra fall (rise per metre) for jump lines on ground that swallows speed. */
function sectionParams(type: SectionType, d: number, soft = 0): SectionParams {
  switch (type) {
    case 'flow':
      // Berm, straight with room for a table, berm: the straights grow with the pace of the trail.
      return { grade: 0.06 + 0.012 * d, thetaMin: 27 * DEG, thetaMax: 70 * DEG, straightMin: 28 + 4 * d, straightMax: 40 + 5 * d, rMin: Math.max(9, 14 - d), rMax: Math.max(14, 22 - d), lenMin: 120, lenMax: 190, berm: 1, hold: false };
    case 'jumps':
      return { grade: 0.08 + 0.014 * d + soft, thetaMin: 0, thetaMax: 82 * DEG, straightMin: 0, straightMax: 0, rMin: 13, rMax: 19, lenMin: 120, lenMax: 190, berm: 1, hold: true };
    case 'tech':
      return { grade: 0.12 + 0.02 * d, thetaMin: 14 * DEG, thetaMax: 62 * DEG, straightMin: 24, straightMax: 42, rMin: Math.max(7, 10 - 0.5 * d), rMax: 13, lenMin: 80, lenMax: 135, berm: 0.45, hold: false };
    case 'chute':
      return { grade: 0.27 + 0.03 * d, thetaMin: 0, thetaMax: 40 * DEG, straightMin: 0, straightMax: 0, rMin: 16, rMax: 22, lenMin: 34, lenMax: 58, berm: 0.5, hold: true };
    case 'switchbacks':
      return { grade: 0.08, thetaMin: 58 * DEG, thetaMax: 76 * DEG, straightMin: 12, straightMax: 26, rMin: 6, rMax: 7.5, lenMin: 50, lenMax: 85, berm: 1.15, hold: false };
    case 'traverse':
      return { grade: 0.045, thetaMin: 0, thetaMax: 78 * DEG, straightMin: 0, straightMax: 0, rMin: 14, rMax: 20, lenMin: 55, lenMax: 90, berm: 0.8, hold: true };
    case 'start':
      return { grade: 0.12, thetaMin: 0, thetaMax: 60 * DEG, straightMin: 0, straightMax: 0, rMin: 30, rMax: 40, lenMin: 44, lenMax: 44, berm: 0.8, hold: true };
    case 'finish':
      return { grade: 0.0, thetaMin: 0, thetaMax: 86 * DEG, straightMin: 0, straightMax: 0, rMin: 16, rMax: 20, lenMin: 78, lenMax: 78, berm: 1, hold: true };
  }
}

interface RawPath {
  x: number[];
  z: number[];
  psi: number[];
  kappa: number[];
  berm: number[];
  sections: SectionInfo[];
  minClear: number;
}

/** Route the centerline. Returns null when the attempt runs out of bounds. */
function routePath(hill: Hill, style: TrailStyle, rng: Rng): RawPath | null {
  const xs: number[] = [];
  const zs: number[] = [];
  const psis: number[] = [];
  const kappas: number[] = [];
  const berms: number[] = [];
  const sections: SectionInfo[] = [];
  const g = { gx: 0, gz: 0 };
  const d = style.difficulty;
  // Mud, snow and sand hold the bike back: their jump lines run steeper to keep the pace.
  const soft = SURFACE_DRAG[style.tread] > 0 ? 0.035 : 0;
  const xLimit = hill.playHalfWidth - 190;
  const zEnd = hill.def.descentLength - 60;

  /**
   * Fall line used for routing: the hill gradient averaged over a wide footprint, expressed as a compass
   * angle relative to straight down the mountain (+z). Routing on the raw gradient chases every hollow and
   * can spiral around a flat pocket; this follows the shape of the mountain instead.
   */
  let fallPsi = 0;
  let fallSlope = 0;
  const fallAt = (px: number, pz: number): void => {
    hill.gradient(px, pz, g);
    let gx = g.gx * 2;
    let gz = g.gz * 2;
    for (let k = 0; k < 6; k++) {
      const a = (k * TAU) / 6 + 0.3;
      hill.gradient(px + Math.cos(a) * 30, pz + Math.sin(a) * 30, g);
      gx += g.gx;
      gz += g.gz;
    }
    gx /= 8;
    gz /= 8;
    fallSlope = Math.hypot(gx, gz);
    fallPsi = clamp(Math.atan2(-gx, -gz), -42 * DEG, 42 * DEG);
  };
  /** The trail never points further than this away from straight down the mountain, so it cannot loop. */
  const HEAD_MAX = 98 * DEG;
  /** Distance (m) over which a steady section measures the fall of the ground it is aimed across. */
  const AIM_AHEAD = 60;

  let x = 0;
  let z = 0;
  fallAt(0, 0);
  let psi = fallPsi;
  let kappa = 0;
  let side = rng.sign();
  let s = 0;
  let lastFlipS = 0;

  const types: SectionType[] = ['flow', 'jumps', 'tech', 'chute', 'switchbacks', 'traverse'];
  let prevType: SectionType = 'start';
  let finishing = false;

  /** Heading (unwrapped, relative to +z) that yields the wanted grade on the hill around (px, pz). */
  const headingFor = (px: number, pz: number, grade: number, p: SectionParams): number => {
    fallAt(px, pz);
    let theta = fallSlope > 1e-4 ? Math.acos(clamp(grade / fallSlope, 0, 1)) : 0;
    theta = clamp(theta, p.thetaMin, p.thetaMax);
    if (p.hold) {
      // A steady line is aimed by what the ground really does along it: of the headings on this
      // side of the fall line, the one that loses height at the wanted rate over the next stretch.
      // Spurs and hollows would otherwise leave a jump line flat in one place and plunging in the next.
      const h0 = hill.height(px, pz);
      const third = AIM_AHEAD / 3;
      let bestErr = Infinity;
      let bestTheta = theta;
      for (let k = 0; k <= 14; k++) {
        const th = lerp(p.thetaMin, p.thetaMax, k / 14);
        const a = clamp(fallPsi + side * th, -HEAD_MAX, HEAD_MAX);
        const h1 = hill.height(px + Math.sin(a) * third, pz + Math.cos(a) * third);
        const h2 = hill.height(px + Math.sin(a) * third * 2, pz + Math.cos(a) * third * 2);
        const h3 = hill.height(px + Math.sin(a) * AIM_AHEAD, pz + Math.cos(a) * AIM_AHEAD);
        const g1 = (h0 - h1) / third;
        const g2 = (h1 - h2) / third;
        const g3 = (h2 - h3) / third;
        // The right fall overall, and an even one: not a shelf followed by a plunge.
        const uneven = Math.max(g1, g2, g3) - Math.min(g1, g2, g3);
        const err = Math.abs((h0 - h3) / AIM_AHEAD - grade) + 0.35 * uneven + 0.01 * Math.abs(th - theta);
        if (err < bestErr) {
          bestErr = err;
          bestTheta = th;
        }
      }
      theta = bestTheta;
    }
    return clamp(fallPsi + side * theta, -HEAD_MAX, HEAD_MAX);
  };

  const runSection = (type: SectionType, length: number): boolean => {
    const p = sectionParams(type, d, soft);
    const s0 = s;
    let radius = rng.range(p.rMin, p.rMax);
    let grade = p.grade * rng.range(0.92, 1.08);
    let nextFlip = p.hold ? 1e9 : s + rng.range(p.straightMin, p.straightMax) + 6;
    let settled = true;
    // Steady-heading sections aim at the average fall line a little way ahead.
    let hold = p.hold ? headingFor(x, z, grade, p) : 0;
    let holdCheck = s + 20;
    let entering = true;
    let retarget = true;
    let target = p.hold ? hold : psi;
    const steps = Math.round(length / DS);
    for (let i = 0; i < steps; i++) {
      // Keep the trail inside the play corridor.
      const wantBack = (side > 0 && x > xLimit * 0.75) || (side < 0 && x < -xLimit * 0.75);
      if (wantBack && s - lastFlipS > 18) nextFlip = Math.min(nextFlip, s);
      if (s >= nextFlip || (!p.hold && settled && s - lastFlipS > 120)) {
        const wantSide = -side;
        const blocked = (wantSide > 0 && x > xLimit * 0.75) || (wantSide < 0 && x < -xLimit * 0.75);
        if (!blocked) {
          side = wantSide;
          lastFlipS = s;
          radius = rng.range(p.rMin, p.rMax);
          grade = p.grade * rng.range(0.92, 1.08);
          settled = false;
          entering = true;
          retarget = true;
          if (p.hold) hold = headingFor(x, z, grade, p);
        }
        nextFlip = 1e9;
      }
      if (p.hold) {
        if (s >= holdCheck) {
          // Bend gently to follow the hill, never more than a few degrees at a time.
          const want = headingFor(x, z, grade, p);
          if ((globalThis as any).__RDBG) console.log(`  s=${s.toFixed(0)} type=${type} side=${side} fallPsi=${(fallPsi / DEG).toFixed(0)} slope=${fallSlope.toFixed(2)} hold=${(hold / DEG).toFixed(0)} want=${(want / DEG).toFixed(0)} grade=${grade.toFixed(2)}`);
          hold += clamp(want - hold, -12 * DEG, 12 * DEG);
          holdCheck = s + 20;
        }
        target = hold;
      } else if (i % 4 === 0 || retarget) {
        target = headingFor(x, z, grade, p);
        retarget = false;
      }
      // Headings are unwrapped and bounded, so the plain difference always turns through the fall line.
      const err = target - psi;
      if (entering && Math.abs(err) < 0.05) entering = false;
      const r = p.hold && !entering ? 95 : radius;
      const kMax = 1 / r;
      const kTarget = clamp(err / (0.3 * r), -kMax, kMax);
      const kRate = (1 / radius) / clamp(radius * 0.55, 3.5, 11);
      kappa += clamp(kTarget - kappa, -kRate * DS, kRate * DS);
      if (!p.hold && !settled && Math.abs(err) < 0.07 && Math.abs(kappa) < 0.35 / radius) {
        settled = true;
        nextFlip = s + rng.range(p.straightMin, p.straightMax);
      }
      xs.push(x);
      zs.push(z);
      psis.push(psi);
      kappas.push(kappa);
      berms.push(p.berm);
      x += Math.sin(psi) * DS;
      z += Math.cos(psi) * DS;
      psi += kappa * DS;
      s += DS;
      if (Math.abs(x) > xLimit + 60) return false;
      if (!finishing && z >= zEnd) break;
    }
    sections.push({ type, s0, s1: s });
    return true;
  };

  if (!runSection('start', 44)) return null;
  /** Sections since the last jump line. */
  let sinceLine = 2;
  while (z < zEnd && s < style.maxLength - 90) {
    fallAt(x, z);
    const slope = fallSlope;
    const w = [
      style.mix.flow,
      style.mix.jumps,
      style.mix.tech * (slope > 0.13 ? 1 : 0.35),
      style.mix.chute * (slope > 0.24 ? 1 : 0),
      style.mix.switchbacks * (slope > 0.2 ? 1 : 0),
      style.mix.traverse * (slope > 0.12 ? 1 : 0.2),
    ];
    const pi = types.indexOf(prevType);
    if (pi >= 0) w[pi] *= prevType === 'flow' || prevType === 'jumps' ? 0.35 : 0.05;
    // Corners, rocks and chutes come one at a time: what follows them is somewhere to jump again.
    if (prevType === 'tech' || prevType === 'chute' || prevType === 'switchbacks' || prevType === 'traverse') w[2] = w[3] = w[4] = w[5] = 0;
    // The trail is built around its jump lines: the run opens with one, and the corners,
    // rocks and chutes in between never keep the rider from the next for long.
    if (sinceLine >= 1 && prevType !== 'start') w[1] *= 2.2;
    // ...and the bottom of the run is all flow and air: the last thing before the finish is one more.
    if (zEnd - z < 200) w[2] = w[3] = w[4] = w[5] = 0;
    const last = zEnd - z < 110 || style.maxLength - 90 - s < 150;
    const type: SectionType = prevType === 'start' || ((sinceLine >= 2 || last) && w[1] > 0) ? 'jumps' : types[rng.weighted(w)];
    sinceLine = type === 'jumps' ? 0 : sinceLine + 1;
    const p = sectionParams(type, d, soft);
    // Jump lines and traverses run across the hill: start them on the side with more room, and
    // turn back across it when one follows another, so that a big berm links the two.
    if (p.hold && Math.abs(x) > xLimit * 0.35) side = x > 0 ? -1 : 1;
    else if (p.hold && sectionParams(prevType, d).hold && prevType !== 'start') side = -side;
    if (!runSection(type, rng.range(p.lenMin, p.lenMax))) return null;
    prevType = type;
  }
  finishing = true;
  if (!runSection('finish', 78)) return null;

  // Minimum clearance between non-adjacent parts of the trail.
  let minClear = Infinity;
  const n = xs.length;
  for (let i = 0; i < n; i += 6) {
    for (let j = i + 160; j < n; j += 6) {
      const dx = xs[i] - xs[j];
      const dz = zs[i] - zs[j];
      const d2 = dx * dx + dz * dz;
      if (d2 < minClear * minClear) minClear = Math.sqrt(d2);
    }
  }
  return { x: xs, z: zs, psi: psis, kappa: kappas, berm: berms, sections, minClear };
}

function gaussianSmooth(src: Float32Array, sigmaSamples: number): Float32Array {
  const r = Math.ceil(sigmaSamples * 3);
  const k = new Float32Array(r * 2 + 1);
  let sum = 0;
  for (let i = -r; i <= r; i++) {
    k[i + r] = Math.exp((-0.5 * i * i) / (sigmaSamples * sigmaSamples));
    sum += k[i + r];
  }
  const n = src.length;
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let acc = 0;
    for (let j = -r; j <= r; j++) {
      const idx = clamp(i + j, 0, n - 1);
      acc += src[idx] * k[j + r];
    }
    out[i] = acc / sum;
  }
  return out;
}

function boxBlurRange(a: Float32Array, i0: number, i1: number, radius: number, passes: number): void {
  if (i1 <= i0 || radius < 1) return;
  const tmp = new Float32Array(i1 - i0 + 1);
  for (let p = 0; p < passes; p++) {
    for (let i = i0; i <= i1; i++) {
      let acc = 0;
      let cnt = 0;
      for (let j = -radius; j <= radius; j++) {
        const idx = i + j;
        if (idx < 0 || idx >= a.length) continue;
        acc += a[idx];
        cnt++;
      }
      tmp[i - i0] = acc / cnt;
    }
    for (let i = i0; i <= i1; i++) a[i] = tmp[i - i0];
  }
}

/** Rolling resistance coefficient of each surface, indexed by `Surface`. */
export const SURFACE_ROLLING = [0.07, 0.027, 0.036, 0.022, 0.045, 0.04, 0.06];
/** Viscous drag of each surface in N per (m/s) per wheel: soft ground that swallows speed. */
export const SURFACE_DRAG = [9, 0, 0, 0, 2.2, 2, 6];

/**
 * Speed model shared by the bike physics and the speed planner, so that a trail is designed for
 * the speeds a bike really reaches on it. `aero` scales the aerodynamic drag and `power` the
 * rider's output, `launch` caps the drive from a standstill (m/s^2), and the drive fades out
 * between `fade0` and `fade1` (m/s): past that the rider is spun out and only gravity adds speed.
 */
export const SPEED_MODEL = { aero: 1.5, power: 1.5, launch: 5.0, fade0: 15.5, fade1: 20 };

/**
 * The pop a rider gets by letting go of a preload, shared by the bike and the jump designer: the
 * speed (m/s) it adds off flat ground with no preload (`min`) and what a full preload adds on top
 * (`gain`). Jumps are built for a preload of `design` (0..1) let go `lead` metres before the lip (the
 * front wheel is on it then), so a rolled take-off comes up short.
 */
export const POP = { min: 1.6, gain: 1.2, design: 0.7, lead: 0.55 };

/** The bike the planner designs for: mass (kg), drag area (m^2) and rider power (W). */
const PLAN_BIKE = { mass: 88, dragArea: 0.55, power: 620 };

/** Deceleration of the planner's bike by the air, per (m/s)^2. */
const AIR_DRAG = (0.6 * PLAN_BIKE.dragArea * SPEED_MODEL.aero) / PLAN_BIKE.mass;

/** Acceleration (m/s^2) of the planner's bike at speed v on a descent, with `pedal` 0..1 of the rider's effort. */
export function coastAccel(v: number, gradeDown: number, pedal: number, surface: Surface): number {
  const sinA = gradeDown / Math.sqrt(1 + gradeDown * gradeDown);
  let a = GRAVITY * sinA - AIR_DRAG * v * v - SURFACE_ROLLING[surface] * GRAVITY - (SURFACE_DRAG[surface] * 2 * v) / PLAN_BIKE.mass;
  if (pedal > 0) {
    const fade = 1 - smoothstep(SPEED_MODEL.fade0, SPEED_MODEL.fade1, v);
    a += pedal * Math.min((PLAN_BIKE.power * SPEED_MODEL.power) / (PLAN_BIKE.mass * Math.max(v, 1.6)), SPEED_MODEL.launch) * fade;
  }
  return a;
}

interface JumpGeom {
  kind: 'table' | 'double';
  /** Curved transition length and straight lip length (m). */
  lt: number;
  ls: number;
  /** Slope of the trail at the foot of the take-off and of the lip (rise per metre). */
  s0: number;
  tanL: number;
  /** Height of the lip above the foot, and above the trail under it (m). */
  rise: number;
  hr: number;
  /** Lip to knuckle (m), the fall of the table top per metre, and the slope and length of the landing. */
  gap: number;
  topSlope: number;
  tanLand: number;
  ll: number;
  total: number;
  /** Distance from the foot to where the rider comes down. */
  land: number;
  /** Speed at the lip (m/s). */
  vLip: number;
}

/** Length of the straight section at the top of a take-off: about one wheelbase. */
const LIP_STRAIGHT = 1.3;
/** Nothing shorter than this (lip to knuckle, m) is built as a jump, apart from the first table of a trail. */
const GAP_FLOOR = 4.5;
/** Height (m) by which the flight clears the knuckle of a landing: room for a rider a few km/h short of the pace. */
const KNUCKLE_CLEAR = 0.3;
/** Where the free flight starts, in metres before the lip (measured on the simulated bike). */
const FLIGHT_LEAD = 0.2;
/** Fastest the wheels may meet a landing, measured square to it (m/s): the fall from knee height. */
const LAND_SOFT = 2.7;

/**
 * Size a jump for approach speed v. `base(u)` is the height of the trail u metres past the foot of
 * the take-off, relative to the foot, and tanA its average fall over the jump. `lipDeg` is the
 * take-off angle wanted on flat ground at moderate speed; the lip is then made steeper or mellower
 * until the jump is between `gapMin` and `gapMax` long (lip to knuckle, m), or failing that at least
 * `gapFloor`. `airMax` caps the flight (s) and `hrMax` the lip height (m above the trail);
 * `flatAccel` is what the rider gains or loses on level ground at this speed (m/s^2, negative when
 * the ground and the air win) and `groundLoss` the part of that taken by the ground (m/s^2, positive).
 * The flight is that of a rider who pops off the lip with the design preload. Returns null when no
 * sensible geometry fits.
 */
function sizeJump(
  kind: 'table' | 'double',
  v: number,
  base: (u: number) => number,
  tanA: number,
  lipDeg: number,
  gapMin: number,
  gapFloor: number,
  gapMax: number,
  airMax: number,
  hrMax: number,
  flatAccel: number,
  groundLoss: number,
): JumpGeom | null {
  const SJ = (k: number, lip: number): null => { const D = (globalThis as any).__SJ as string[] | undefined; if (D) D.push(`r${k}@${lip.toFixed(1)}`); return null; };
  const s0 = (base(1.5) - base(-1.5)) / 3;
  /** The jump that a lip of this angle makes, or null when it cannot be built. */
  const at = (lip: number): JumpGeom | null => {
    if (lip < 0 || lip > 26) return SJ(1, lip);
    const tanL = Math.tan(lip * DEG);
    const rel = tanL - s0;
    if (rel < 0.1) return SJ(2, lip);
    const ls = LIP_STRAIGHT;
    // A firm but rideable transition; shortened when the lip would get too tall.
    let lt = clamp((v * v * rel) / 13, 2.5, 12);
    let lr = 0;
    let rise = 0;
    let hr = 0;
    for (;;) {
      // Whole samples, so that the lip sits exactly on one.
      lr = Math.round((lt + ls) / DS) * DS;
      rise = ((s0 + tanL) / 2) * (lr - ls) + tanL * ls;
      hr = rise - base(lr);
      if (hr <= hrMax) break;
      lt -= 0.5;
      // Too abrupt a transition for this speed.
      if (lt < Math.max(2.5, (v * v * rel) / 24)) return SJ(3, lip);
    }
    lt = lr - ls;
    if (hr < 0.3) return SJ(4, lip);
    // Speed at the lip: the climb, what the ground and the air take over the length of the ramp, and
    // what the ground takes on top while the transition presses the wheels into it (the extra load is
    // v^2 times the curvature, so over the whole curve it comes to the change of slope and no more).
    const v2 = v * v - 2 * GRAVITY * rise + 2 * flatAccel * lr - (2 * groundLoss * v * v * rel) / GRAVITY;
    if (v2 < 16) return SJ(5, lip);
    const vLip = Math.sqrt(v2);
    const cosL = Math.cos(lip * DEG);
    const sinL = Math.sin(lip * DEG);
    const pop = (POP.min + POP.gain * POP.design) * cosL;
    /** Launch velocity (forward, up) of a rider who reaches the lip at speed u: the pop pushes along its normal. */
    const launch = (u: number): [number, number] => {
      const up0 = u * sinL;
      const up = Math.hypot(up0, pop);
      // The air slows the bike all the way: the flight is reckoned at its mean forward speed.
      return [u * cosL - (up - up0) * tanL - (AIR_DRAG * u * u * up) / GRAVITY, up];
    };
    // The pop comes as the front wheel reaches the lip, and the ground goes on carrying the bike
    // until the rear one is nearly there too: the flight is reckoned from in between.
    const xL = -FLIGHT_LEAD;
    const yL = rise + xL * tanL;
    const arc = (x: number, fx: number, fy: number): number => yL + ((x - xL) * fy) / fx - (GRAVITY * (x - xL) * (x - xL)) / (2 * fx * fx);
    /** How steeply a flight is coming down x metres past the lip (fall per metre). */
    const sink = (x: number, fx: number, fy: number): number => (GRAVITY * (x - xL)) / (fx * fx) - fy / fx;
    const [vx, vy] = launch(vLip);
    // The knuckle goes where the rider, on the way down, is just clear of the level of the table
    // top, and sits right under the flight. The top falls with the hill, the more so on steep
    // ground: a step down keeps the landing short and lets it be as steep as the flight.
    const topSlope = Math.max(0, tanA) * clamp(0.5 + 2.5 * (tanA - 0.1), 0.5, 0.85);
    let gap = -1;
    for (let x = 2; x < 36; x += DS) {
      if (sink(x, vx, vy) > 0 && arc(x, vx, vy) - KNUCKLE_CLEAR <= rise - topSlope * x) {
        gap = x;
        break;
      }
    }
    if (gap < 0) return SJ(6, lip);
    const yK = arc(gap, vx, vy) - KNUCKLE_CLEAR;
    const mK = sink(gap, vx, vy);
    // The ground the landing has to come back to.
    const tanLocal = (base(lr + gap) - base(lr + gap + 8)) / 8;
    const lo = Math.max(Math.tan(10 * DEG), tanLocal + 0.1);
    const hi = Math.tan(33 * DEG);
    // The ramp starts out parallel to the flight above it, so the wheels settle onto it instead of
    // hitting it; a little mellower where that would leave it too short to land on.
    for (let e = 0; e < 0.15; e += 0.02) {
      const tanLand = clamp(mK - e, lo, hi);
      let ll = -1;
      for (let x = gap + DS; x < gap + 22; x += DS) {
        if (yK - tanLand * (x - gap) <= base(lr + x)) {
          ll = x - gap;
          break;
        }
      }
      if (ll >= 3.5) {
        // Where the planned rider comes down: in the upper half of the ramp, and softly.
        let xtd = -1;
        for (let x = gap; x <= gap + 0.55 * ll; x += 0.1) {
          if (arc(x, vx, vy) <= yK - tanLand * (x - gap)) {
            xtd = x;
            break;
          }
        }
        if (xtd >= 0) {
          const vn = ((sink(xtd, vx, vy) - tanLand) * vx) / Math.hypot(1, tanLand);
          if (vn <= LAND_SOFT && (xtd - xL) / vx <= airMax) {
            return { kind, lt, ls, s0, tanL, rise, hr, gap, topSlope: (rise - yK) / gap, tanLand, ll, total: lr + gap + ll + 3, land: lr + xtd, vLip };
          }
        }
      }
      if (tanLand <= lo + 1e-6) break;
    }
    return SJ(7, lip);
  };
  // Fast jumps and jumps on steep ground get mellower lips: long and low instead of a launch into orbit.
  const lip0 = clamp((lipDeg - 34 * tanA) * clamp(1 - (v - 11) / 24, 0.62, 1), 6, 24);
  let lip = lip0;
  let g = at(lip);
  if (!g) {
    // Not buildable as wanted: the nearest angle that is.
    for (const dl of [1.5, -1.5, 3, -3, 4.5, -4.5]) {
      g = at(lip0 + dl);
      if (g) {
        lip = lip0 + dl;
        break;
      }
    }
    if (!g) return null;
  }
  if (g.gap >= gapMin && g.gap <= gapMax) return g;
  // Too small for this trail: a steeper lip throws further. Too big: a mellower one.
  const dir = g.gap < gapMin ? 1 : -1;
  let best: JumpGeom | null = g.gap >= gapFloor && g.gap <= gapMax ? g : null;
  for (let k = 0; k < 8; k++) {
    lip += 1.5 * dir;
    if (lip > lip0 + 7.6) break;
    const h = at(lip);
    if (!h) break;
    if (h.gap >= gapMin && h.gap <= gapMax) return h;
    if (h.gap >= gapFloor && h.gap <= gapMax && (!best || h.gap > best.gap)) best = h;
    if ((dir > 0 && h.gap > gapMax) || (dir < 0 && h.gap < gapFloor)) break;
  }
  return best;
}

/** Design a complete trail for the given hill. Deterministic for a given seed. */
export function generateTrail(hill: Hill, style: TrailStyle, seed: number, grip = 1): Trail {
  let best: RawPath | null = null;
  for (let attempt = 0; attempt < 24; attempt++) {
    const rng = new Rng(seed * 977 + attempt * 7919 + 1);
    const p = routePath(hill, style, rng);
    if (!p) continue;
    if (!best || p.minClear > best.minClear) best = p;
    if (p.minClear >= 26) break;
  }
  if (!best) throw new Error('trail routing failed for seed ' + seed);
  const rng = new Rng(seed * 31337 + 5);
  const path = best;
  const n = path.x.length;
  const t = new Trail();
  t.n = n;
  t.length = (n - 1) * DS;
  t.x = Float32Array.from(path.x);
  t.z = Float32Array.from(path.z);
  t.psi = Float32Array.from(path.psi);
  t.kappa = Float32Array.from(path.kappa);
  t.sections = path.sections;
  t.minClear = path.minClear;
  t.y = new Float32Array(n);
  t.halfWidth = new Float32Array(n).fill(style.treadHalfWidth);
  t.bankTan = new Float32Array(n);
  t.bermA = new Float32Array(n);
  t.bermCrest = new Float32Array(n);
  t.blendL = new Float32Array(n).fill(4);
  t.blendR = new Float32Array(n).fill(4);
  t.vDesign = new Float32Array(n);
  t.surface = new Uint8Array(n).fill(style.tread);
  t.rough = new Float32Array(n);

  // --- Elevation profile -------------------------------------------------------------------
  const raw = new Float32Array(n);
  for (let i = 0; i < n; i++) raw[i] = hill.height(t.x[i], t.z[i]);
  const ySmooth = gaussianSmooth(raw, 6 / DS);
  // Grade limits. The trail never climbs (apart from the built finish run-out), and where a turn swings
  // through the fall line on steep ground it is benched: cut in above and built up below, like a real
  // switchback platform, instead of plunging at the full slope of the hill.
  const finishSec = path.sections[path.sections.length - 1];
  const finishI = Math.round(finishSec.s0 / DS);
  const gMax = new Float32Array(n);
  const gMin = new Float32Array(n);
  {
    let si = 0;
    for (let i = 0; i < n; i++) {
      const sHere = i * DS;
      while (si < path.sections.length - 1 && sHere >= path.sections[si].s1) si++;
      const type = path.sections[si].type;
      // Jump lines are benched to a steady fall: take-offs and landings need ground that behaves.
      gMax[i] = type === 'chute' ? 0.52 : type === 'tech' ? 0.3 + 0.012 * style.difficulty : type === 'start' ? 0.4 : type === 'jumps' ? 0.19 + 0.01 * style.difficulty : 0.24 + 0.012 * style.difficulty;
      gMin[i] = i < finishI ? 0.012 : -0.004;
    }
  }
  const fwd = Float32Array.from(ySmooth);
  for (let i = 1; i < n; i++) fwd[i] = clamp(fwd[i], fwd[i - 1] - gMax[i] * DS, fwd[i - 1] - gMin[i] * DS);
  const bwd = Float32Array.from(ySmooth);
  for (let i = n - 2; i >= 0; i--) bwd[i] = clamp(bwd[i], bwd[i + 1] + gMin[i + 1] * DS, bwd[i + 1] + gMax[i + 1] * DS);
  const mixed = new Float32Array(n);
  for (let i = 0; i < n; i++) mixed[i] = 0.5 * (fwd[i] + bwd[i]);
  const yBase = gaussianSmooth(mixed, 3 / DS);
  t.yBase = yBase;
  t.finishS = finishSec.s0 + 40;

  const gradeDown = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const a = Math.max(0, i - 2);
    const b = Math.min(n - 1, i + 2);
    gradeDown[i] = (yBase[a] - yBase[b]) / ((b - a) * DS);
  }

  // --- Predicted speed ------------------------------------------------------------------------
  const vCorner = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const k = Math.abs(t.kappa[i]);
    // Flat corners depend on tyre grip; a berm carries most of the load itself.
    const latMax = lerp(6.0 * grip, 11.2 * (0.5 + 0.5 * grip), clamp(path.berm[i], 0, 1));
    vCorner[i] = k > 1e-4 ? Math.sqrt(latMax / k) : 60;
    vCorner[i] = Math.min(vCorner[i], (9.6 + 2.2 * style.difficulty) * (0.4 + 0.6 * grip));
  }
  // The pace is that of a rider who keeps pedalling at a steady effort: coasting falls behind it,
  // so speed for the features has to be worked for, and the tight corners have to be braked for.
  const effort = clamp(0.5 + 0.06 * style.difficulty, 0.5, 0.8);
  const braking = 4.6 * (0.35 + 0.65 * grip);
  const v = t.vDesign;
  v[0] = 3;
  for (let i = 1; i < n; i++) {
    const a = coastAccel(v[i - 1], gradeDown[i - 1], effort, style.tread);
    v[i] = Math.min(vCorner[i], Math.sqrt(Math.max(4, v[i - 1] * v[i - 1] + 2 * a * DS)));
  }
  for (let i = n - 2; i >= 0; i--) {
    const lim = Math.sqrt(v[i + 1] * v[i + 1] + 2 * braking * DS);
    if (v[i] > lim) v[i] = lim;
  }

  // --- Features -------------------------------------------------------------------------------
  const dy = new Float32Array(n);
  const d = style.difficulty;
  const addFeature = (f: Feature): void => {
    t.features.push(f);
  };
  /** Samples taken by a feature, so that nothing is built on top of something else. */
  const used = new Uint8Array(n);
  const claim = (i0: number, i1: number): void => {
    for (let i = Math.max(0, i0); i <= Math.min(n - 1, i1); i++) used[i] = 1;
  };
  const isFree = (i0: number, i1: number): boolean => {
    if (i0 < 0 || i1 >= n) return false;
    for (let i = i0; i <= i1; i++) if (used[i]) return false;
    return true;
  };
  /** True when the trail bends no tighter than 1/tol between two samples. */
  const straight = (i0: number, i1: number, tol: number): boolean => {
    for (let i = Math.max(0, i0); i <= Math.min(n - 1, i1); i++) if (Math.abs(t.kappa[i]) > tol) return false;
    return true;
  };
  const M = (metres: number): number => Math.round(metres / DS);

  // Start ramp: a level pad that rolls into the hill.
  {
    const padEnd = M(9);
    const blendEnd = M(26);
    const y0 = yBase[0];
    for (let i = 0; i <= blendEnd; i++) {
      const lift = y0 - yBase[i];
      const w = i <= padEnd ? 1 : 1 - smoothstep(padEnd, blendEnd, i);
      dy[i] = lift * w;
    }
    addFeature({ kind: 'startramp', s0: 0, s1: blendEnd * DS });
    claim(0, blendEnd + M(12));
  }
  // Nothing is built into the finish corral.
  const iLast = Math.round(finishSec.s0 / DS) - M(4);

  const avgGrade = (i0: number, len: number): number => {
    const i1 = Math.min(n - 1, i0 + Math.round(len / DS));
    return (yBase[i0] - yBase[i1]) / Math.max(DS, (i1 - i0) * DS);
  };

  const lipBase = 13 + 2.6 * d + 4 * (style.jumpSize - 1);
  /** Size range of the jumps (lip to knuckle), longest flight (s) and tallest lip (m) at this difficulty. */
  const gapRange = style.gap ?? [4.5 + 0.6 * (d - 1), Math.min(14, 6 + 2 * d)];
  const airCap = 0.8 + 0.2 * d;
  const hrMax = (0.78 + 0.3 * d) * style.jumpSize;
  const dropRange = style.drop ?? [0.6 + 0.3 * d, 1.2 + 0.4 * d];
  const share = style.features ?? { table: 1, double: d >= 3 ? 0.2 + 0.08 * d : d === 2 ? 0.12 : 0, drop: 0.1 + 0.07 * d };

  /**
   * Build a table or a double with the foot of its take-off at i0, when it fits there: straight from
   * a short run-in to the touchdown, no tight bend under the landing, and nothing else in the way.
   * Returns the last sample of the landing, or -1.
   */
  const tryJump = (i0: number, kind: 'table' | 'double', gapMin: number, gapMax: number, lipDeg: number, tol: number): number => {
    const vv = v[i0];
    const tanA = avgGrade(i0, 24);
    const DBG = (globalThis as any).__JDBG as Record<string, number> | undefined;
    const dbg = (k: string): number => { if (DBG) DBG[k] = (DBG[k] ?? 0) + 1; return -1; };
    if (i0 < 4 || vv < 6.5 || tanA > 0.26) return dbg(vv < 6.5 ? 'slow' : 'steep');
    const base0 = yBase[i0];
    /** Height of the trail u metres past the foot, relative to the foot. */
    const baseAt = (u: number): number => {
      const f = clamp(i0 + u / DS, 0, n - 1.001);
      const i = Math.floor(f);
      return lerp(yBase[i], yBase[i + 1], f - i) - base0;
    };
    const flat = coastAccel(vv, 0, effort, style.tread);
    // Where the pace is too low for the size this trail likes, a smaller jump is better than none.
    const ground = SURFACE_ROLLING[style.tread] * GRAVITY + (SURFACE_DRAG[style.tread] * 2 * vv) / PLAN_BIKE.mass;
    const geom = sizeJump(kind, vv, baseAt, tanA, lipDeg, gapMin, Math.min(gapMin, GAP_FLOOR), gapMax, airCap, hrMax, flat, ground);
    if (!geom) { const D = (globalThis as any).__SJ as string[] | undefined; const why = D ? ' ' + D.join(',') : ''; if (D) D.length = 0; return dbg('nogeom v=' + Math.round(vv) + ' g=' + (Math.round(tanA * 20) / 20).toFixed(2) + ' ' + kind + ' [' + gapMin.toFixed(1) + ',' + gapMax.toFixed(1) + ']' + why); }
    { const D = (globalThis as any).__SJ as string[] | undefined; if (D) D.length = 0; }
    const { lt, ls, s0, tanL, rise, hr, gap, topSlope, tanLand, ll } = geom;
    const lr = lt + ls;
    const iLip = i0 + M(lr);
    const iGapEnd = iLip + M(gap);
    const iEnd = iGapEnd + M(ll);
    const iTd = i0 + M(geom.land);
    if (iEnd + M(5) >= iLast) return dbg('end');
    if (!isFree(i0 - M(3), iEnd + M(4))) return dbg('notfree');
    if (!straight(i0 - M(clamp(vv * 0.45, 4, 8)), iTd + M(2), tol) || !straight(iTd, iEnd + M(3), 1 / 24)) return dbg('bend');
    // Not where the pace is being braked down for something right behind the landing.
    if (v[Math.min(n - 1, iEnd)] < 0.88 * vv) return dbg('braking');
    for (let i = i0; i <= Math.min(n - 1, iEnd); i++) {
      const u = (i - i0) * DS;
      const ground = yBase[i] - base0;
      // Height of the built surface relative to the foot of the take-off.
      let y: number;
      if (u <= lt) {
        // Curved transition out of the trail...
        y = s0 * u + ((tanL - s0) * u * u) / (2 * lt);
      } else if (u <= lr) {
        // ...then a straight lip so both wheels leave at the same angle.
        y = rise - tanL * (lr - u);
      } else if (u <= lr + gap) {
        const ug = u - lr;
        y = rise - topSlope * ug;
        if (kind === 'double') {
          // Hollow out the middle: a back face behind the lip and a front face before the knuckle.
          const back = smoothstep(0.2, 2.6, ug);
          const front = 1 - smoothstep(gap - 3.6, gap - 0.5, ug);
          y = ground + (y - ground) * (1 - 0.5 * Math.min(back, front));
        }
      } else {
        y = rise - topSlope * gap - tanLand * (u - lr - gap);
      }
      dy[i] = Math.max(dy[i], y - ground);
    }
    // Round the knuckle and the landing run-out but keep the lip crisp.
    boxBlurRange(dy, iGapEnd - M(1.5), Math.min(n - 1, iGapEnd + M(1.5)), 2, 2);
    boxBlurRange(dy, iEnd - M(3), Math.min(n - 1, iEnd + M(3.5)), 4, 2);
    // Take-offs are built a little wide and landings wider still: a rider who arrives off line
    // should still come down on the trail.
    for (let i = i0; i <= Math.min(n - 1, iEnd + M(6)); i++) t.halfWidth[i] = Math.max(t.halfWidth[i], style.treadHalfWidth + (i > iLip ? 1.5 : 0.8));
    addFeature({ kind, s0: i0 * DS, s1: iEnd * DS, lipS: iLip * DS, landS: i0 * DS + geom.land, rampS0: iGapEnd * DS, rampS1: iEnd * DS, gap, height: hr, speed: geom.vLip });
    claim(i0 - M(2), iEnd + M(4));
    return iEnd;
  };

  /**
   * A drop with the start of its deck at i0: a level deck built out over the falling trail and a
   * face down to a short shelf, which rolls over into a landing shaped like the flight of a rider
   * who rides off at the design speed: it falls away just under the wheels and then meets them
   * on a long straight ramp. Coming in slow lands flat on the shelf; coming in fast lands further
   * down the ramp. Returns the last sample of the run-out, or -1 when it does not fit.
   */
  const tryDrop = (i0: number, fallMin: number, fallMax: number, tol: number): number => {
    const DBG = (globalThis as any).__JDBG as Record<string, number> | undefined;
    const dbg = (k: string): number => { if (DBG) DBG['drop ' + k] = (DBG['drop ' + k] ?? 0) + 1; return -1; };
    if (i0 < 4 || v[i0] < 5.5 || avgGrade(i0, 24) < 0.05) return dbg(v[i0] < 5.5 ? 'slow' : 'flat');
    const h0 = rng.range(lerp(fallMin, fallMax, 0.35), fallMax);
    // The wanted fall first, then smaller ones, then taller ones (fast riders on steep ground need the height).
    const falls: number[] = [];
    for (let f = h0; f >= fallMin - 1e-6; f -= 0.25) falls.push(f);
    for (let f = h0 + 0.25; f <= fallMax + 1e-6; f += 0.25) falls.push(f);
    /** Half the wheelbase: the rear wheel trails the middle of the bike by this much. */
    const half = 0.58;
    /** Sink rate (m/s) the bike has as it leaves the edge, its front wheel already over it. */
    const sink = 0.3;
    for (const fall of falls) {
      const dig = clamp(0.25 * fall, 0.25, 0.7);
      const face = clamp(0.42 * fall, 0.6, 1.3);
      let la = 14;
      let ok = false;
      let iLip = i0;
      let vL = 0;
      let hL = 0;
      let xT = 0;
      let xS = 0;
      let xK = 0;
      let mR = 0;
      let ext = 0;
      for (let pass = 0; pass < 3; pass++) {
        iLip = i0 + M(la);
        if (iLip + M(45) >= iLast) return dbg('end');
        // The deck is level, so the rider reaches its edge a little under the pace of the falling trail.
        vL = Math.sqrt(Math.max(16, v[iLip] * v[iLip] - GRAVITY * Math.max(0, hL)));
        // Time for the wheels to fall to the touchdown, and where the rear wheel is by then.
        const tT = (-sink + Math.sqrt(sink * sink + 2 * GRAVITY * (fall - 0.06))) / GRAVITY;
        xT = vL * tT - half;
        const mA = (sink + GRAVITY * tT) / vL;
        ext = clamp(0.3 * vL, 3.5, 6);
        const tanAfter = avgGrade(iLip, xT + ext);
        // The ramp is a few degrees mellower than the flight, and steeper than the trail it rejoins.
        mR = Math.tan(Math.atan(mA) - 5 * DEG);
        if (mR < tanAfter + 0.12 || xT < 3) break;
        // The straight ramp takes over from the curve where the two are a hand's width apart.
        xS = xT - 0.18 / (mA - mR);
        // Deck height that brings the end of the ramp down to a little below the trail.
        hL = fall + mR * ext - tanAfter * (xT + ext) - dig;
        // A deck that leaves the trail at its own slope and ends level; on gentle ground that would
        // take too long, so there it is shorter and climbs a little to its edge.
        const gradeHere = Math.max(0.03, avgGrade(i0, la));
        const want = (2 * hL) / gradeHere;
        la = clamp(want, 5, 22);
        ok = hL > 0.3 && want >= 5 && hL - la * gradeHere <= 0.07 * la;
      }
      if (!ok) { dbg('geom v=' + Math.round(v[i0]) + ' g=' + (Math.round(avgGrade(i0, 24) * 20) / 20).toFixed(2)); continue; }
      iLip = i0 + M(la);
      /** Fall of the wheels (m below the edge) when the rear wheel is x metres past it. */
      const path = (x: number): number => {
        const tt = (x + half) / vL;
        return 0.06 + sink * tt + 0.5 * GRAVITY * tt * tt;
      };
      // The shelf ends where the flight comes down to it.
      xK = 1;
      while (xK < xS && path(xK) + 0.18 < face) xK += 0.25;
      /** Depth of the landing below the edge, x metres past it. */
      const surface = (x: number): number => (x < xK ? face : x < xS ? Math.max(face, path(x) + 0.18) : fall + mR * (x - xT));
      const runOut = M(clamp(vL * 0.9, 7, 14));
      const iRampMax = iLip + M(xT + ext + 6);
      if (iRampMax + runOut + M(5) >= iLast) return dbg('end');
      if (!isFree(i0 - M(3), iRampMax + runOut + M(3))) return dbg('notfree');
      // Dead straight from the run-in to the touchdown, nearly so down the ramp; the deck and the run-out may bend.
      if (!straight(iLip - M(7), iLip + M(xT + 3), tol) || !straight(iLip + M(xT + 3), iLip + M(xT + ext), 1 / 30) || !straight(i0 - M(3), iRampMax + runOut, 1 / 14)) return dbg('bend');
      if (v[Math.min(n - 1, iRampMax)] < 0.88 * v[iLip]) return dbg('braking');
      const yLip = yBase[iLip] + hL;
      // Deck: eases away from the trail and ends level.
      const fall0 = (yBase[i0 - 1] - yBase[i0 + 1]) / (2 * DS);
      const laB = (iLip - i0) * DS;
      for (let i = i0; i <= iLip; i++) {
        const tt = (i - i0) / (iLip - i0);
        const yy = yBase[i0] - fall0 * laB * (tt - 2 * tt * tt + tt * tt * tt) + (yLip - yBase[i0]) * (3 * tt * tt - 2 * tt * tt * tt);
        dy[i] = Math.max(dy[i], yy - yBase[i]);
      }
      // Face, shelf and landing, down to a little below the trail.
      let iE = iLip;
      for (let i = iLip + 1; i < n - 1; i++) {
        const x = (i - iLip) * DS;
        const yy = yLip - surface(x);
        if (x > xS && yy <= yBase[i] - dig) break;
        dy[i] = yy - yBase[i];
        iE = i;
      }
      // Run-out: back up to the trail over about a second of riding.
      const depth = dy[iE];
      for (let i = iE + 1; i <= Math.min(n - 1, iE + runOut); i++) dy[i] = depth * (1 - smoothstep(iE, iE + runOut, i));
      boxBlurRange(dy, iE - M(2.5), Math.min(n - 1, iE + M(3)), 3, 2);
      const iEnd = Math.min(n - 1, iE + runOut);
      for (let i = i0; i <= iEnd; i++) t.halfWidth[i] = Math.max(t.halfWidth[i], style.treadHalfWidth + (i > iLip ? 1.5 : 0.7));
      if (style.tread !== Surface.Snow) for (let i = iLip - M(2.5); i <= iLip + 1; i++) t.surface[i] = Surface.Rock;
      addFeature({ kind: 'drop', s0: i0 * DS, s1: iEnd * DS, lipS: iLip * DS, landS: iLip * DS + xT + half, rampS0: iLip * DS + xK, rampS1: iE * DS, gap: xT + half, height: fall, speed: vL });
      claim(i0 - M(2), iEnd + M(3));
      return iEnd;
    }
    return -1;
  };

  const placeRollers = (i0: number, count: number, vv: number): number => {
    const lambda = clamp(vv * 0.9, 7, 13);
    const h = rng.range(0.34, 0.5) + 0.03 * d;
    const len = Math.round((lambda * count) / DS);
    for (let i = i0; i <= Math.min(n - 1, i0 + len); i++) {
      const u = (i - i0) * DS;
      dy[i] = Math.max(dy[i], (h * (1 - Math.cos((2 * Math.PI * u) / lambda))) / 2);
    }
    addFeature({ kind: 'roller', s0: i0 * DS, s1: (i0 + len) * DS, height: h });
    claim(i0, i0 + len);
    return i0 + len;
  };

  const placeRockGarden = (i0: number, len: number): number => {
    const i1 = Math.min(n - 1, i0 + Math.round(len / DS));
    for (let i = i0; i <= i1; i++) {
      const edge = Math.min(smoothstep(i0, i0 + 6, i), 1 - smoothstep(i1 - 6, i1, i));
      t.rough[i] = Math.max(t.rough[i], edge * (0.45 + 0.55 * style.roughness));
      if (edge > 0.35) t.surface[i] = Surface.Rock;
    }
    addFeature({ kind: 'rockgarden', s0: i0 * DS, s1: i1 * DS });
    claim(i0, i1);
    return i1;
  };

  type JumpKind = 'table' | 'double' | 'drop';
  const jumpKinds: JumpKind[] = ['table', 'double', 'drop'];
  /** How the jumps of a section split between tables, doubles and drops. */
  const paletteFor = (type: SectionType): number[] => {
    switch (type) {
      case 'jumps':
        return [share.table, share.double * 1.5, share.drop * 0.6];
      case 'flow':
        return [share.table, share.double * 0.5, share.drop * 0.5];
      case 'tech':
        return [share.table * 0.35, share.double * 0.3, share.drop * 3 + 0.05];
      case 'traverse':
        return [share.table, 0, share.drop * 0.4];
      case 'switchbacks':
        return [share.table, 0, 0];
      default:
        return [0, 0, 0];
    }
  };
  /** Try the kinds in a weighted random order at i0. Returns the end of what was built, or -1. */
  const tryAny = (i0: number, pal: number[], relax: number): number => {
    const w = pal.slice();
    for (let k = 0; k < 3; k++) {
      if (w[0] + w[1] + w[2] <= 0) break;
      const j = rng.weighted(w);
      w[j] = 0;
      const kind = jumpKinds[j];
      const end =
        kind === 'drop'
          ? tryDrop(i0, dropRange[0], dropRange[1], relax / 85)
          : tryJump(i0, kind, gapRange[0] / (relax > 1 ? 1.15 : 1), gapRange[1] * (kind === 'double' ? 0.88 : 1), lipBase + rng.range(-2.5, 3), relax / (kind === 'double' ? 85 : 60));
      if (end >= 0) return end;
    }
    return -1;
  };

  // The first thing on the trail is a small, low table a few seconds in: the place to learn
  // that holding the jump key up a face and letting go at the lip is how the bike flies.
  {
    let iOpen = M(62);
    let placed = false;
    // Low rather than short: at the pace of a fast trail even a gentle lip carries a long way.
    for (; iOpen < M(125) && !placed; iOpen += M(1)) placed = tryJump(iOpen, 'table', 3.5, gapRange[0] + 3.5, 8, 1 / 60) >= 0;
    // No room for it that early: the first good place further on, and nothing else before it.
    for (; iOpen < M(240) && !placed; iOpen += M(1)) placed = tryJump(iOpen, 'table', 3.5, gapRange[0] + 4.5, 9, 1 / 45) >= 0;
    if (placed) claim(0, iOpen);
  }

  // Jump lines, and a jump on every straight that will take one.
  for (const sec of path.sections) {
    if (sec.type === 'start' || sec.type === 'finish') continue;
    const pal = paletteFor(sec.type);
    if (pal[0] + pal[1] + pal[2] <= 0) continue;
    const iS1 = Math.min(iLast, Math.round(sec.s1 / DS));
    let cur = Math.round(sec.s0 / DS) + M(rng.range(3, 8));
    while (cur < iS1) {
      // Cheap test first: is there room for anything at all?
      if (used[cur] || !straight(cur, cur + M(12), 1 / 45)) {
        cur += M(2);
        continue;
      }
      const end = tryAny(cur, pal, 1);
      // In a line the next take-off follows as soon as the rider has settled from the landing.
      cur = end >= 0 ? end + M(clamp(v[end] * rng.range(0.55, 0.95), 7, 15)) : cur + M(2);
    }
  }

  // No long stretch without something to jump: fill what is left with whatever fits, with a
  // little more tolerance for a bend in the run-in.
  {
    const maxQuiet = 130;
    for (let round = 0; round < 12; round++) {
      const jumps = t.features.filter((f) => f.kind === 'table' || f.kind === 'double' || f.kind === 'drop').sort((a, b) => a.s0 - b.s0);
      let placed = false;
      let from = 30;
      for (let k = 0; k <= jumps.length; k++) {
        const to = k < jumps.length ? jumps[k].s0 : iLast * DS;
        if (to - from > maxQuiet) {
          // Work outwards from the middle of the stretch.
          const mid = (from + to) / 2;
          const span = (to - from) / 2 - 22;
          for (let off = 0; off <= span && !placed; off += 2) {
            for (const sgn of [1, -1]) {
              const i0 = M(mid + sgn * off);
              if (used[i0] || !straight(i0, i0 + M(10), 1 / 40)) continue;
              if (tryAny(i0, [share.table, 0, share.drop], 1.45) >= 0) {
                placed = true;
                break;
              }
            }
          }
        }
        if (placed) break;
        if (k < jumps.length) from = jumps[k].rampS1 ?? jumps[k].s1;
      }
      if (!placed) break;
    }
  }

  // Between the jumps: rollers to pump on the straights, rock gardens where the trail is rough.
  for (const sec of path.sections) {
    if (sec.type === 'start' || sec.type === 'finish') continue;
    const iS1 = Math.min(iLast, Math.round(sec.s1 / DS)) - M(4);
    const rocky = sec.type === 'tech' ? 0.55 + 0.3 * style.roughness : sec.type === 'chute' ? 0.12 * style.roughness : sec.type === 'switchbacks' || sec.type === 'traverse' ? 0.08 * style.roughness : 0.05 * style.roughness;
    const rolly = sec.type === 'chute' ? 0 : sec.type === 'tech' ? 0.3 : 0.75;
    let cur = Math.round(sec.s0 / DS) + M(rng.range(3, 8));
    while (cur < iS1) {
      // Free room ahead, keeping clear of the next take-off.
      let free = 0;
      while (cur + free < iS1 && !used[cur + free]) free++;
      const room = free * DS - (cur + free < iS1 ? 9 : 0);
      if (room < 14) {
        cur += Math.max(free, 1) + M(4);
        continue;
      }
      const vv = v[cur];
      let end = -1;
      if (rng.next() < rocky) {
        end = placeRockGarden(cur, Math.min(room, rng.range(14, 30))) + M(rng.range(6, 12));
      } else if (rng.next() < rolly) {
        const lambda = clamp(vv * 0.9, 7, 13);
        let gentle = 0;
        while (gentle < free && Math.abs(t.kappa[cur + gentle]) < 1 / 24) gentle++;
        const count = Math.min(rng.int(2, 4), Math.floor(Math.min(room, gentle * DS) / lambda));
        if (count >= 2) end = placeRollers(cur, count, vv) + M(rng.range(6, 12));
      }
      cur = end >= 0 ? end : cur + M(rng.range(5, 9));
    }
  }

  // Finish corral: wider tread around the line.
  {
    const iF = Math.round(t.finishS / DS);
    for (let i = Math.max(0, iF - 60); i < n; i++) {
      const w = smoothstep(iF - 60, iF - 10, i);
      t.halfWidth[i] = lerp(t.halfWidth[i], style.treadHalfWidth + 2.2, w);
    }
    for (let i = 0; i < Math.round(22 / DS); i++) {
      t.halfWidth[i] = lerp(style.treadHalfWidth + 1.1, t.halfWidth[i], smoothstep(8 / DS, 22 / DS, i));
    }
    addFeature({ kind: 'finish', s0: t.finishS - 2, s1: t.length });
  }

  // Width changes ease in over a few metres.
  {
    const sm = gaussianSmooth(t.halfWidth, 2.2 / DS);
    for (let i = 0; i < n; i++) t.halfWidth[i] = Math.max(style.treadHalfWidth, sm[i]);
  }

  for (let i = 0; i < n; i++) t.y[i] = yBase[i] + dy[i];
  t.features.sort((a, b) => a.s0 - b.s0);

  // --- Banking and berms ----------------------------------------------------------------------
  {
    const tanB = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const lat = (v[i] * v[i] * Math.abs(t.kappa[i])) / GRAVITY;
      tanB[i] = Math.min(Math.tan(44 * DEG), lat) * clamp(path.berm[i], 0, 1.15);
    }
    const sm = gaussianSmooth(tanB, 4 / DS);
    for (let i = 0; i < n; i++) {
      const full = sm[i];
      const strength = smoothstep(0.1, 0.32, full);
      t.bankTan[i] = Math.min(Math.tan(21 * DEG), full * 0.45);
      const bermW = strength * lerp(1.1, 2.1, clamp(full, 0, 1));
      t.bermCrest[i] = bermW > 0.05 ? t.halfWidth[i] * 0.55 + bermW : 0;
      t.bermA[i] = t.bermCrest[i] > 0 ? Math.max(0, full - t.bankTan[i]) / (2 * t.bermCrest[i]) : 0;
    }
  }

  // --- Clearance to other legs caps the blend widths ----------------------------------------
  {
    const clearL = new Float32Array(n).fill(40);
    const clearR = new Float32Array(n).fill(40);
    const step = 2;
    for (let i = 0; i < n; i += step) {
      const sinP = Math.sin(t.psi[i]);
      const cosP = Math.cos(t.psi[i]);
      for (let j = 0; j < n; j += step) {
        if (Math.abs(j - i) < 24) continue;
        const dx = t.x[j] - t.x[i];
        const dz = t.z[j] - t.z[i];
        if (Math.abs(dx) > 40 || Math.abs(dz) > 40) continue;
        const along = dx * sinP + dz * cosP;
        const lat = dx * cosP - dz * sinP;
        if (Math.abs(along) > Math.abs(lat)) continue;
        if (lat > 0) clearL[i] = Math.min(clearL[i], lat);
        else clearR[i] = Math.min(clearR[i], -lat);
      }
    }
    for (let i = 0; i < n; i++) {
      const src = i - (i % step);
      const core = t.halfWidth[i] + 0.4;
      const kL = t.kappa[i] > 0 ? 1 / Math.max(1e-3, t.kappa[i]) : 1e9;
      const kR = t.kappa[i] < 0 ? 1 / Math.max(1e-3, -t.kappa[i]) : 1e9;
      const capL = Math.min(0.5 * clearL[src], 0.86 * kL) - core;
      const capR = Math.min(0.5 * clearR[src], 0.86 * kR) - core;
      t.blendL[i] = clamp(Math.min(5.5, capL), 0.7, 5.5);
      t.blendR[i] = clamp(Math.min(5.5, capR), 0.7, 5.5);
    }
    // Erode then smooth so the width never changes abruptly.
    const erode = (a: Float32Array): Float32Array => {
      const o = new Float32Array(n);
      const r = Math.round(3 / DS);
      for (let i = 0; i < n; i++) {
        let m = a[i];
        for (let j = Math.max(0, i - r); j <= Math.min(n - 1, i + r); j++) m = Math.min(m, a[j]);
        o[i] = m;
      }
      return gaussianSmooth(o, 2.5 / DS);
    };
    t.blendL = erode(t.blendL);
    t.blendR = erode(t.blendR);
  }

  // --- Checkpoints -----------------------------------------------------------------------------
  {
    const count = clamp(Math.round(t.finishS / 260) - 1, 2, 6);
    for (let c = 1; c <= count; c++) {
      let s = (t.finishS * c) / (count + 1);
      for (let tries = 0; tries < 40; tries++) {
        const f = t.featureAt(s);
        const busy = f && (f.kind === 'table' || f.kind === 'double' || f.kind === 'drop');
        if (!busy && Math.abs(t.kappa[Math.round(s / DS)]) < 1 / 30) break;
        s += 3;
      }
      t.checkpoints.push(Math.min(s, t.finishS - 30));
    }
  }

  t.minX = Infinity;
  t.maxX = -Infinity;
  t.minZ = Infinity;
  t.maxZ = -Infinity;
  for (let i = 0; i < n; i++) {
    t.minX = Math.min(t.minX, t.x[i]);
    t.maxX = Math.max(t.maxX, t.x[i]);
    t.minZ = Math.min(t.minZ, t.z[i]);
    t.maxZ = Math.max(t.maxZ, t.z[i]);
  }
  t.buildIndex();
  return t;
}
