// Heightfield terrain: the smooth hill + natural bumps, with the designed trail carved in.
// The same grid drives physics (CPU sampling) and rendering (uploaded as textures).
import { Noise2D } from '../core/noise';
import { clamp, lerp, smoothstep } from '../core/math';
import { Hill } from './hill';
import { DS, Surface, Trail } from './trail';

export interface TerrainDef {
  /** Medium-scale natural bumps away from the trail: amplitude (m), largest wavelength (m). */
  midAmp: number;
  midScale: number;
  /** Small-scale bumps (m). */
  smallAmp: number;
  /** Rock outcrops: amplitude (m) and how common they are (0..1). */
  cragAmp: number;
  cragAmount: number;
  /** Strata terracing (desert mesas): step height in m, 0 disables. */
  terraceStep: number;
  terraceStrength: number;
}

/** Fine grid resolution in meters. */
export const CELL = 0.5;
/** Coarse helper grid resolution in meters. */
const COARSE = 2;
const MARGIN = 150;
/** Far backdrop grid. */
export const FAR_CELL = 12;
export const FAR_N = 768;

export class Terrain {
  readonly cell = CELL;
  originX = 0;
  originZ = 0;
  nx = 0;
  nz = 0;
  h!: Float32Array;
  /** Surface id per cell (see Surface). */
  surf!: Uint8Array;
  /** 0..255 strength of the ridden tread (for shading and vegetation masks). */
  tread!: Uint8Array;
  /** Distance to the trail centerline on the coarse grid, quantised to 0.25 m (0..63.75 m). */
  distCoarse!: Uint8Array;
  cnx = 0;
  cnz = 0;
  minH = Infinity;
  maxH = -Infinity;
  /** Far backdrop heights (FAR_N x FAR_N, FAR_CELL spacing). */
  farH!: Float32Array;
  farOriginX = 0;
  farOriginZ = 0;
  waterLevel = -1e9;

  get sizeX(): number {
    return (this.nx - 1) * CELL;
  }
  get sizeZ(): number {
    return (this.nz - 1) * CELL;
  }

  inside(x: number, z: number, margin = 0): boolean {
    return x >= this.originX + margin && z >= this.originZ + margin && x <= this.originX + this.sizeX - margin && z <= this.originZ + this.sizeZ - margin;
  }

  /** Bilinear height lookup on the fine grid (clamped at the edges). */
  heightAt(x: number, z: number): number {
    const fx = clamp((x - this.originX) / CELL, 0, this.nx - 1.001);
    const fz = clamp((z - this.originZ) / CELL, 0, this.nz - 1.001);
    const ix = Math.floor(fx);
    const iz = Math.floor(fz);
    const tx = fx - ix;
    const tz = fz - iz;
    const i = iz * this.nx + ix;
    const h = this.h;
    const a = h[i];
    const b = h[i + 1];
    const c = h[i + this.nx];
    const d = h[i + this.nx + 1];
    return a + (b - a) * tx + (c - a) * tz + (a - b - c + d) * tx * tz;
  }

  /** Surface normal from central differences over one cell. */
  normalAt(x: number, z: number, out: { x: number; y: number; z: number }): void {
    const e = CELL;
    const dx = (this.heightAt(x + e, z) - this.heightAt(x - e, z)) / (2 * e);
    const dz = (this.heightAt(x, z + e) - this.heightAt(x, z - e)) / (2 * e);
    const inv = 1 / Math.sqrt(dx * dx + dz * dz + 1);
    out.x = -dx * inv;
    out.y = inv;
    out.z = -dz * inv;
  }

  surfaceAt(x: number, z: number): Surface {
    const ix = clamp(Math.round((x - this.originX) / CELL), 0, this.nx - 1);
    const iz = clamp(Math.round((z - this.originZ) / CELL), 0, this.nz - 1);
    return this.surf[iz * this.nx + ix] as Surface;
  }

  treadAt(x: number, z: number): number {
    const ix = clamp(Math.round((x - this.originX) / CELL), 0, this.nx - 1);
    const iz = clamp(Math.round((z - this.originZ) / CELL), 0, this.nz - 1);
    return this.tread[iz * this.nx + ix] / 255;
  }

  /** Approximate distance (m) to the trail centerline, saturating at ~63 m. */
  trailDistAt(x: number, z: number): number {
    const fx = clamp((x - this.originX) / COARSE, 0, this.cnx - 1.001);
    const fz = clamp((z - this.originZ) / COARSE, 0, this.cnz - 1.001);
    const ix = Math.floor(fx);
    const iz = Math.floor(fz);
    const tx = fx - ix;
    const tz = fz - iz;
    const i = iz * this.cnx + ix;
    const d = this.distCoarse;
    const a = d[i];
    const b = d[i + 1];
    const c = d[i + this.cnx];
    const e = d[i + this.cnx + 1];
    return (a + (b - a) * tx + (c - a) * tz + (a - b - c + e) * tx * tz) * 0.25;
  }

  /** Height anywhere in the world: fine grid inside the play area, far backdrop outside. */
  heightAnywhere(x: number, z: number): number {
    if (this.inside(x, z, 1)) return this.heightAt(x, z);
    const fx = clamp((x - this.farOriginX) / FAR_CELL, 0, FAR_N - 1.001);
    const fz = clamp((z - this.farOriginZ) / FAR_CELL, 0, FAR_N - 1.001);
    const ix = Math.floor(fx);
    const iz = Math.floor(fz);
    const tx = fx - ix;
    const tz = fz - iz;
    const i = iz * FAR_N + ix;
    const h = this.farH;
    return lerp(lerp(h[i], h[i + 1], tx), lerp(h[i + FAR_N], h[i + FAR_N + 1], tx), tz);
  }
}

function catmull(p0: number, p1: number, p2: number, p3: number, t: number): number {
  return 0.5 * (2 * p1 + (-p0 + p2) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t * t + (-p0 + 3 * p1 - 3 * p2 + p3) * t * t * t);
}

/**
 * Build the terrain. Implemented as a generator so the browser can spread the work over
 * several frames; each yield reports progress in 0..1.
 */
export function* buildTerrain(hill: Hill, trail: Trail, def: TerrainDef, seed: number): Generator<number, Terrain, void> {
  const T = new Terrain();
  const noise = new Noise2D(seed * 131 + 7);
  const noise2 = new Noise2D(seed * 257 + 3);
  T.waterLevel = hill.waterLevel;

  // Grid extents, aligned to 32 m so the coarse grids line up exactly.
  const align = 32;
  T.originX = Math.floor((trail.minX - MARGIN) / align) * align;
  T.originZ = Math.floor((trail.minZ - MARGIN) / align) * align;
  const endX = Math.ceil((trail.maxX + MARGIN) / align) * align;
  const endZ = Math.ceil((trail.maxZ + MARGIN) / align) * align;
  const nx = Math.round((endX - T.originX) / CELL) + 1;
  const nz = Math.round((endZ - T.originZ) / CELL) + 1;
  T.nx = nx;
  T.nz = nz;
  const ratio = COARSE / CELL;
  const cnx = (nx - 1) / ratio + 1;
  const cnz = (nz - 1) / ratio + 1;
  T.cnx = cnx;
  T.cnz = cnz;

  // --- Distance to the trail on the coarse grid ------------------------------------------------
  const cdist = new Float32Array(cnx * cnz).fill(1e9);
  {
    const R = 62;
    const rc = Math.ceil(R / COARSE);
    for (let i = 0; i < trail.n; i += 4) {
      const px = trail.x[i];
      const pz = trail.z[i];
      const cx = Math.round((px - T.originX) / COARSE);
      const cz = Math.round((pz - T.originZ) / COARSE);
      const x0 = Math.max(0, cx - rc);
      const x1 = Math.min(cnx - 1, cx + rc);
      const z0 = Math.max(0, cz - rc);
      const z1 = Math.min(cnz - 1, cz + rc);
      for (let iz = z0; iz <= z1; iz++) {
        const wz = T.originZ + iz * COARSE - pz;
        const row = iz * cnx;
        for (let ix = x0; ix <= x1; ix++) {
          const wx = T.originX + ix * COARSE - px;
          const d2 = wx * wx + wz * wz;
          if (d2 < cdist[row + ix]) cdist[row + ix] = d2;
        }
      }
    }
    T.distCoarse = new Uint8Array(cnx * cnz);
    for (let i = 0; i < cdist.length; i++) {
      cdist[i] = Math.sqrt(cdist[i]);
      T.distCoarse[i] = Math.min(255, Math.round(cdist[i] * 4));
    }
  }
  yield 0.08;

  // --- Natural terrain on the coarse grid ------------------------------------------------------
  const cbase = new Float32Array(cnx * cnz);
  {
    const ms = def.midScale;
    for (let iz = 0; iz < cnz; iz++) {
      const z = T.originZ + iz * COARSE;
      const row = iz * cnx;
      for (let ix = 0; ix < cnx; ix++) {
        const x = T.originX + ix * COARSE;
        const dist = cdist[row + ix];
        let h = hill.height(x, z);
        const mMid = smoothstep(7, 46, dist);
        if (mMid > 0) {
          let add = def.midAmp * noise.fbm(x / ms, z / ms, 4, 2.1, 0.5);
          if (def.cragAmount > 0) {
            const mask = noise2.simplex(x / 95 + 3.1, z / 95 - 1.7) * 0.5 + 0.5;
            const cm = smoothstep(1 - def.cragAmount, 1 - def.cragAmount + 0.22, mask);
            if (cm > 0) add += def.cragAmp * cm * Math.pow(noise2.ridged(x / 26, z / 26, 3, 2.2, 0.55), 1.6);
          }
          h += add * mMid;
          if (def.terraceStep > 0) {
            const st = def.terraceStep;
            const warped = h + 1.6 * noise.simplex(x / 60, z / 60);
            const f = warped / st;
            const fl = Math.floor(f);
            const tt = smoothstep(0.38, 0.62, f - fl);
            const terr = (fl + tt) * st - (warped - h);
            h = lerp(h, terr, def.terraceStrength * smoothstep(16, 55, dist));
          }
        }
        cbase[row + ix] = h;
      }
      if ((iz & 63) === 0) yield 0.08 + 0.27 * (iz / cnz);
    }
  }

  // --- Bicubic upsample to the fine grid -------------------------------------------------------
  const h = new Float32Array(nx * nz);
  T.h = h;
  {
    // Horizontal pass into a temporary (cnz rows x nx columns).
    const tmp = new Float32Array(cnz * nx);
    for (let iz = 0; iz < cnz; iz++) {
      const row = iz * cnx;
      const orow = iz * nx;
      for (let ix = 0; ix < nx; ix++) {
        const f = ix / ratio;
        const i1 = Math.min(cnx - 1, Math.floor(f));
        const t = f - i1;
        const i0 = Math.max(0, i1 - 1);
        const i2 = Math.min(cnx - 1, i1 + 1);
        const i3 = Math.min(cnx - 1, i1 + 2);
        tmp[orow + ix] = catmull(cbase[row + i0], cbase[row + i1], cbase[row + i2], cbase[row + i3], t);
      }
    }
    yield 0.4;
    for (let iz = 0; iz < nz; iz++) {
      const f = iz / ratio;
      const j1 = Math.min(cnz - 1, Math.floor(f));
      const t = f - j1;
      const j0 = Math.max(0, j1 - 1) * nx;
      const j2 = Math.min(cnz - 1, j1 + 1) * nx;
      const j3 = Math.min(cnz - 1, j1 + 2) * nx;
      const jj1 = j1 * nx;
      const orow = iz * nx;
      for (let ix = 0; ix < nx; ix++) {
        h[orow + ix] = catmull(tmp[j0 + ix], tmp[jj1 + ix], tmp[j2 + ix], tmp[j3 + ix], t);
      }
    }
  }
  yield 0.46;

  // --- Small-scale bumps (skipped right next to the trail) --------------------------------
  if (def.smallAmp > 0) {
    const amp = def.smallAmp;
    for (let iz = 0; iz < nz; iz++) {
      const z = T.originZ + iz * CELL;
      const crow = Math.min(cnz - 1, Math.round(iz / ratio)) * cnx;
      const row = iz * nx;
      for (let ix = 0; ix < nx; ix++) {
        const dist = cdist[crow + Math.min(cnx - 1, Math.round(ix / ratio))];
        if (dist < 1.2) continue;
        const x = T.originX + ix * CELL;
        const m = smoothstep(1.2, 7, dist);
        h[row + ix] += amp * m * (noise2.simplex(x / 6.3, z / 6.3) * 0.7 + noise2.simplex(x / 2.7 + 11, z / 2.7 + 5) * 0.3);
      }
      if ((iz & 127) === 0) yield 0.46 + 0.26 * (iz / nz);
    }
  }
  yield 0.72;

  // --- Nearest trail sample for cells in the corridor -----------------------------------------
  const nearest = new Int32Array(nx * nz).fill(-1);
  const nd2 = new Float32Array(nx * nz).fill(1e9);
  {
    const R = 15;
    const rc = Math.ceil(R / CELL);
    for (let i = 0; i < trail.n; i += 2) {
      const px = trail.x[i];
      const pz = trail.z[i];
      const cx = Math.round((px - T.originX) / CELL);
      const cz = Math.round((pz - T.originZ) / CELL);
      const x0 = Math.max(0, cx - rc);
      const x1 = Math.min(nx - 1, cx + rc);
      const z0 = Math.max(0, cz - rc);
      const z1 = Math.min(nz - 1, cz + rc);
      for (let iz = z0; iz <= z1; iz++) {
        const wz = T.originZ + iz * CELL - pz;
        const row = iz * nx;
        for (let ix = x0; ix <= x1; ix++) {
          const wx = T.originX + ix * CELL - px;
          const d2 = wx * wx + wz * wz;
          if (d2 < nd2[row + ix]) {
            nd2[row + ix] = d2;
            nearest[row + ix] = i;
          }
        }
      }
    }
  }
  yield 0.8;

  // --- Carve the trail cross-section ---------------------------------------------------------
  T.surf = new Uint8Array(nx * nz);
  T.tread = new Uint8Array(nx * nz);
  {
    const R2 = 15 * 15;
    for (let c = 0; c < nearest.length; c++) {
      let i = nearest[c];
      if (i < 0 || nd2[c] > R2) continue;
      const ix = c % nx;
      const iz = (c - ix) / nx;
      const x = T.originX + ix * CELL;
      const z = T.originZ + iz * CELL;
      // Refine to the closest of the neighbouring samples, then project onto the tangent.
      let bd = nd2[c];
      for (let j = Math.max(0, i - 1); j <= Math.min(trail.n - 1, i + 1); j += 2) {
        const dx = x - trail.x[j];
        const dz = z - trail.z[j];
        const d2 = dx * dx + dz * dz;
        if (d2 < bd) {
          bd = d2;
          i = j;
        }
      }
      const sinP = Math.sin(trail.psi[i]);
      const cosP = Math.cos(trail.psi[i]);
      const dx = x - trail.x[i];
      const dz = z - trail.z[i];
      const along = clamp(dx * sinP + dz * cosP, -DS, DS);
      const d = dx * cosP - dz * sinP;
      const fi = clamp(i + along / DS, 0, trail.n - 1.001);
      const i0 = Math.floor(fi);
      const t = fi - i0;
      const i1 = i0 + 1;
      const y = lerp(trail.y[i0], trail.y[i1], t);
      const hw = lerp(trail.halfWidth[i0], trail.halfWidth[i1], t);
      const bank = lerp(trail.bankTan[i0], trail.bankTan[i1], t);
      const bermA = lerp(trail.bermA[i0], trail.bermA[i1], t);
      const crest = lerp(trail.bermCrest[i0], trail.bermCrest[i1], t);
      const kappa = lerp(trail.kappa[i0], trail.kappa[i1], t);
      const rough = lerp(trail.rough[i0], trail.rough[i1], t);
      const ad = Math.abs(d);
      // Offset towards the outside of the turn (a left turn has its outside on the right).
      const out = kappa > 0 ? -d : d;
      const outerEdge = Math.max(hw, crest);
      let e: number;
      let core: number;
      if (out >= 0) {
        const oc = Math.min(out, outerEdge);
        e = bank * oc + bermA * oc * oc;
        core = outerEdge + 0.25;
      } else {
        e = bank * Math.max(out, -hw - 0.3);
        core = hw + 0.25;
      }
      const blend = d > 0 ? lerp(trail.blendL[i0], trail.blendL[i1], t) : lerp(trail.blendR[i0], trail.blendR[i1], t);
      const w = 1 - smoothstep(core, core + blend, ad);
      if (w <= 0) continue;
      let surfY = y + e;
      if (ad < hw) surfY -= 0.035 * (1 - (ad / hw) * (ad / hw));
      if (rough > 0.01) {
        const rk = noise.billow(x / 2.6, z / 2.6, 2, 2.2, 0.5) - 0.32;
        surfY += rough * 0.2 * rk * (1 - smoothstep(hw * 0.8, hw + 1.2, ad));
      }
      h[c] = lerp(h[c], surfY, w);
      const treadEdge = out >= 0 ? Math.max(hw, crest * 0.92) : hw;
      const tm = 1 - smoothstep(treadEdge * 0.86, treadEdge + 0.55, ad);
      if (tm > 0) {
        T.tread[c] = Math.round(tm * 255);
        if (tm > 0.5) T.surf[c] = trail.surface[Math.round(fi)];
      }
    }
  }
  yield 0.9;

  let minH = Infinity;
  let maxH = -Infinity;
  for (let i = 0; i < h.length; i++) {
    const v = h[i];
    if (v < minH) minH = v;
    if (v > maxH) maxH = v;
  }
  T.minH = minH;
  T.maxH = maxH;

  // --- Far backdrop ------------------------------------------------------------------------
  {
    const far = new Float32Array(FAR_N * FAR_N);
    T.farH = far;
    const cxw = (T.originX + endX) / 2;
    const czw = (T.originZ + endZ) / 2;
    T.farOriginX = Math.round((cxw - (FAR_N * FAR_CELL) / 2) / FAR_CELL) * FAR_CELL;
    T.farOriginZ = Math.round((czw - (FAR_N * FAR_CELL) / 2) / FAR_CELL) * FAR_CELL;
    for (let iz = 0; iz < FAR_N; iz++) {
      const z = T.farOriginZ + iz * FAR_CELL;
      for (let ix = 0; ix < FAR_N; ix++) {
        const x = T.farOriginX + ix * FAR_CELL;
        far[iz * FAR_N + ix] = hill.height(x, z) + def.midAmp * 0.8 * noise.fbm(x / def.midScale, z / def.midScale, 2, 2.1, 0.5);
      }
      if ((iz & 127) === 0) yield 0.9 + 0.1 * (iz / FAR_N);
    }
  }
  yield 1;
  return T;
}
