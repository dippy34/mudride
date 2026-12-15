// The "hill prior": a smooth analytic mountain flank that trails are routed across.
// Everything else (trail benching, jumps, natural bumps, rocks) is layered on top of this.
import { Noise2D } from '../core/noise';
import { clamp, lerp, smoothstep } from '../core/math';

export interface HillDef {
  /** Gradient magnitude (rise/run) near the top of the descent. */
  slopeTop: number;
  /** Gradient magnitude near the bottom of the descent. */
  slopeBottom: number;
  /** Relative slope variation along the descent, 0..0.5. */
  slopeNoise: number;
  /** Horizontal length (along +z) of the main descent in meters. */
  descentLength: number;
  /** Amplitude (m) and wavelength (m) of large spurs / gullies. */
  undAmp: number;
  undScale: number;
  /** Cross curvature: >0 forms a valley around x=0, <0 a ridge. Meters of rise at |x| = 100 m. */
  bowl: number;
  /** Amplitude (m) and feature size (m) of the far mountains around the play area. */
  mountainAmp: number;
  mountainScale: number;
  /** Altitude (m) of the valley floor; only matters for snow line / tree line shading. */
  baseAltitude: number;
  /** Depth of the lake in the valley basin; 0 disables the lake. */
  lakeDepth: number;
}

const TABLE_STEP = 2;
const TABLE_Z0 = -1400;

export class Hill {
  readonly def: HillDef;
  readonly waterLevel: number;
  /** Half width of the corridor (in x) that is kept free of far mountains. */
  readonly playHalfWidth = 560;
  private noise: Noise2D;
  private mnoise: Noise2D;
  private table: Float32Array;
  private gain: Float32Array;
  private tableN: number;

  constructor(def: HillDef, seed: number) {
    this.def = def;
    this.noise = new Noise2D(seed * 7919 + 13);
    this.mnoise = new Noise2D(seed * 104729 + 71);

    const zMax = def.descentLength + 3200;
    const n = Math.ceil((zMax - TABLE_Z0) / TABLE_STEP) + 2;
    this.tableN = n;
    this.table = new Float32Array(n);
    // Integrate the slope profile from the top down so that height(0,0) is the trailhead altitude.
    const slopes = new Float32Array(n);
    for (let i = 0; i < n; i++) slopes[i] = this.slopeAt(TABLE_Z0 + i * TABLE_STEP);
    // Spurs and gullies scale with the steepness of the flank: on mellow ground they would otherwise
    // form closed basins and reverse the fall line.
    this.gain = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      let acc = 0;
      let cnt = 0;
      for (let k = -30; k <= 30; k += 3) {
        const j = i + k;
        if (j < 0 || j >= n) continue;
        acc += Math.abs(slopes[j]);
        cnt++;
      }
      this.gain[i] = clamp(acc / cnt / 0.2, 0.42, 1);
    }
    const i0 = Math.round((0 - TABLE_Z0) / TABLE_STEP);
    // First pass relative to z=0, then shift so the valley floor sits at baseAltitude.
    this.table[i0] = 0;
    for (let i = i0 + 1; i < n; i++) {
      this.table[i] = this.table[i - 1] - 0.5 * (slopes[i] + slopes[i - 1]) * TABLE_STEP;
    }
    for (let i = i0 - 1; i >= 0; i--) {
      this.table[i] = this.table[i + 1] + 0.5 * (slopes[i] + slopes[i + 1]) * TABLE_STEP;
    }
    const floorIdx = Math.min(n - 1, Math.round((def.descentLength + 420 - TABLE_Z0) / TABLE_STEP));
    const shift = def.baseAltitude - this.table[floorIdx];
    for (let i = 0; i < n; i++) this.table[i] += shift;
    this.waterLevel = def.lakeDepth > 0 ? def.baseAltitude + def.lakeDepth : -1e9;
  }

  /** Downhill gradient magnitude of the central profile at distance z along the descent. */
  private slopeAt(z: number): number {
    const d = this.def;
    if (z < 0) {
      // Above the trailhead: ease into a rounded summit, then drop away on the far side.
      const t = -z;
      if (t < 160) return lerp(d.slopeTop, 0.1, smoothstep(0, 160, t));
      if (t < 300) return lerp(0.1, -0.45, smoothstep(160, 300, t));
      return -0.45 * (1 - smoothstep(700, 1300, t));
    }
    if (z <= d.descentLength) {
      const t = z / d.descentLength;
      const base = lerp(d.slopeTop, d.slopeBottom, Math.pow(smoothstep(0, 1, t), 0.85));
      const wobble = 1 + d.slopeNoise * this.noise.simplex(z / 190 + 31.4, 7.77);
      return base * wobble;
    }
    // Valley basin: flatten out, then a very gentle climb towards the far side.
    const t = z - d.descentLength;
    if (t < 260) return lerp(d.slopeBottom, 0.0, smoothstep(0, 260, t));
    if (t < 900) return lerp(0.0, -0.02, smoothstep(520, 900, t));
    return -0.02;
  }

  private profile(z: number): number {
    const f = (z - TABLE_Z0) / TABLE_STEP;
    const i = clamp(Math.floor(f), 1, this.tableN - 3);
    const t = clamp(f - i, 0, 1);
    const p0 = this.table[i - 1];
    const p1 = this.table[i];
    const p2 = this.table[i + 1];
    const p3 = this.table[i + 2];
    // Catmull-Rom keeps the gradient continuous.
    return (
      0.5 *
      (2 * p1 + (-p0 + p2) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t * t + (-p0 + 3 * p1 - 3 * p2 + p3) * t * t * t)
    );
  }

  /** 0 inside the play corridor, rising to 1 far outside it. */
  farMask(x: number, z: number): number {
    const d = this.def;
    const dx = Math.max(0, Math.abs(x) - this.playHalfWidth);
    const dzTop = Math.max(0, -260 - z);
    const dzBot = Math.max(0, z - (d.descentLength + 620));
    const dist = Math.sqrt(dx * dx + dzTop * dzTop + dzBot * dzBot);
    return smoothstep(0, 1500, dist);
  }

  /** Height of the smooth hill (no trail, no small-scale bumps). */
  height(x: number, z: number): number {
    const d = this.def;
    let h = this.profile(z);
    // Spurs and gullies. Fade them out near the trailhead so the start area is predictable.
    const und = this.noise.simplex(x / d.undScale, z / d.undScale) * 0.72 + this.noise.simplex(x / (d.undScale * 0.47) + 9.1, z / (d.undScale * 0.47) - 3.3) * 0.28;
    const gf = clamp((z - TABLE_Z0) / TABLE_STEP, 0, this.tableN - 1.001);
    const gi = Math.floor(gf);
    const gain = lerp(this.gain[gi], this.gain[gi + 1], gf - gi);
    h += d.undAmp * gain * und * smoothstep(-40, 160, Math.hypot(x, z));
    // Cross-section curvature (valley or ridge), growing linearly far out so it never explodes.
    const ax = Math.abs(x) / 100;
    h += d.bowl * (ax < 4 ? ax * ax : 16 + 8 * (ax - 4));
    const m = this.farMask(x, z);
    if (m > 0) {
      const s = d.mountainScale;
      const r = this.mnoise.ridged(x / s, z / s, 5, 2.05, 0.52);
      const broad = this.mnoise.simplex(x / (s * 2.6) + 4.2, z / (s * 2.6) - 8.8) * 0.5 + 0.5;
      h += d.mountainAmp * m * (0.25 + 0.75 * broad) * (0.18 + 1.25 * r * r);
    }
    return h;
  }

  /** Numerical gradient (dh/dx, dh/dz). */
  gradient(x: number, z: number, out: { gx: number; gz: number }): void {
    const e = 3;
    out.gx = (this.height(x + e, z) - this.height(x - e, z)) / (2 * e);
    out.gz = (this.height(x, z + e) - this.height(x, z - e)) / (2 * e);
  }
}
