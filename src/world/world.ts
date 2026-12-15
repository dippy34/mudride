// World: terrain + trails + colliders + decor generated from a CourseDef.
import { clamp, smoothstep, lerp } from '../core/math';
import { Noise } from '../core/noise';
import { Rng } from '../core/rng';
import { BIOMES, type Biome } from './biomes';
import { BoxCollider, ColliderSet, LogCollider, RampCollider } from './colliders';
import type { CourseDef, PropDef, StructureDef } from './course';
import { Heightfield } from './heightfield';
import { Trail, type JumpInfo } from './trail';
import { SURFACES, type Surface, type SurfaceMat } from './types';

export type PartKind =
  | 'plank' | 'beam' | 'post' | 'rail' | 'container' | 'crate' | 'concrete' | 'building' | 'log' | 'stair'
  | 'foam' | 'hay' | 'pallet' | 'kickerSide' | 'metalPlate' | 'rockblock' | 'roof' | 'window';

export interface Part {
  kind: PartKind;
  /** column-major 4x4 transform of a unit box/cylinder centred at origin */
  m: number[];
  color?: number;
}

export interface Placed { x: number; y: number; z: number; yaw: number; s?: number; trail?: Trail }

export interface ResolvedProp { def: PropDef; x: number; y: number; z: number; yaw: number; extra?: unknown }

export type DecorKind = string;

export class World {
  /** Ridden surface on carved trails (course override or biome default). */
  trailMat: SurfaceMat;
  def: CourseDef;
  biome: Biome;
  hf!: Heightfield;
  noise: Noise;
  trails: Trail[] = [];
  trailMap = new Map<string, Trail>();
  main!: Trail;
  colliders = new ColliderSet();
  parts: Part[] = [];
  props: ResolvedProp[] = [];
  decor = new Map<DecorKind, number[]>(); // flat arrays: x, y, z, scale, yaw, variant
  waterLevel = -Infinity;
  spawn!: Placed;
  finish: Placed | null = null;
  checkpoints: Placed[] = [];
  collectibles: { x: number; y: number; z: number }[] = [];
  jumps: (JumpInfo & { trail: Trail })[] = [];
  /** Optional far mountain height function for the backdrop. */
  farHeight: (x: number, z: number) => number = () => 0;

  constructor(def: CourseDef) {
    this.def = def;
    this.biome = BIOMES[def.biome];
    this.trailMat = def.trails.find((t) => t.surface)?.surface ?? this.biome.trailMat;
    this.noise = new Noise(def.seed);
  }

  trail(id?: string) { return (id ? this.trailMap.get(id) : this.main) ?? this.main; }

  terrainHeight(x: number, z: number) { return this.hf.heightAt(x, z); }

  terrainMat(x: number, z: number): SurfaceMat {
    const hf = this.hf;
    const t = hf.maskAt(hf.trail, x, z);
    const r = hf.maskAt(hf.rock, x, z);
    const a = hf.maskAt(hf.alt, x, z);
    if (this.waterLevel > -1e9 && hf.heightAt(x, z) < this.waterLevel - 0.15) return 'water';
    if (r > 0.6 && t < 0.8) return 'rock';
    if (t > 0.45) {
      if (a > 0.6 && this.biome.altStyle === 'mud') return 'mud';
      return this.trailMat;
    }
    if (a > 0.6) {
      if (this.biome.altStyle === 'mud') return 'mud';
      if (this.biome.altStyle === 'snow') return 'snow';
      if (this.biome.altStyle === 'sand') return 'sand';
      return 'gravel';
    }
    return this.biome.groundMat;
  }

  private nrm = { x: 0, y: 1, z: 0 };
  /** Highest walkable surface at (x, z) below yMax (terrain is always considered). */
  surfaceAt(x: number, z: number, yMax: number, out: Surface): Surface {
    const h = this.hf.heightAt(x, z);
    this.hf.normalAt(x, z, this.nrm);
    out.h = h; out.nx = this.nrm.x; out.ny = this.nrm.y; out.nz = this.nrm.z; out.mat = 'dirt';
    out.vx = out.vy = out.vz = 0;
    const terrainTop = h;
    if (!this.colliders.surfaceBelow(x, z, yMax, out)) out.mat = this.terrainMat(x, z);
    else if (out.h < terrainTop) { out.h = terrainTop; out.mat = this.terrainMat(x, z); }
    return out;
  }

  surfaceInfo(mat: SurfaceMat) { return SURFACES[mat]; }

  /** Place relative to a trail position. */
  place(ref: { trail?: string; s: number; d?: number }): Placed {
    const t = this.trail(ref.trail);
    const s = clamp(ref.s < 0 ? t.length + ref.s : ref.s, 0, t.length);
    const p = t.pointAt(s);
    const dir = t.dirAt(s);
    const d = ref.d ?? 0;
    const x = p.x + dir.z * d, z = p.z - dir.x * d;
    const y = Math.max(this.hf.heightAt(x, z), t.surfaceY(s, d) + t.woodAt(s));
    return { x, y, z, yaw: Math.atan2(dir.x, dir.z), s, trail: t };
  }
}

const tick = () => new Promise<void>((r) => setTimeout(r, 0));

export async function buildWorld(def: CourseDef, progress: (p: number, label: string) => void = () => {}): Promise<World> {
  const w = new World(def);
  const biome = w.biome;
  const [bx0, bz0, bx1, bz1] = def.bounds;
  const cell = def.cell ?? 0.5;
  const hf = new Heightfield(bx0, bz0, bx1 - bx0, bz1 - bz0, cell);
  w.hf = hf;
  const n = w.noise;
  progress(0.02, 'Shaping terrain');
  await tick();

  // 1. Base terrain on a coarse grid, then bicubic upsample + fine detail.
  const cs = 4; // coarse step in samples
  const cnx = Math.ceil((hf.nx - 1) / cs) + 3, cnz = Math.ceil((hf.nz - 1) / cs) + 3;
  const coarse = new Float32Array(cnx * cnz);
  for (let j = 0; j < cnz; j++) {
    for (let i = 0; i < cnx; i++) {
      const x = bx0 + (i - 1) * cs * cell, z = bz0 + (j - 1) * cs * cell;
      coarse[j * cnx + i] = def.terrain(x, z, n);
    }
    if (j % 64 === 0) { progress(0.02 + 0.18 * (j / cnz), 'Shaping terrain'); await tick(); }
  }
  const cr = (p0: number, p1: number, p2: number, p3: number, t: number) =>
    p1 + 0.5 * t * (p2 - p0 + t * (2 * p0 - 5 * p1 + 4 * p2 - p3 + t * (3 * (p1 - p2) + p3 - p0)));
  const fineAmp = biome.id === 'harbor' ? 0.01 : biome.id === 'snow' ? 0.08 : biome.id === 'desert' ? 0.1 : 0.14;
  for (let j = 0; j < hf.nz; j++) {
    const fj = j / cs + 1, jj = Math.floor(fj), tz = fj - jj;
    for (let i = 0; i < hf.nx; i++) {
      const fi = i / cs + 1, ii = Math.floor(fi), tx = fi - ii;
      const row = (r: number) => {
        const b = clamp(r, 0, cnz - 1) * cnx;
        const g = (c: number) => coarse[b + clamp(c, 0, cnx - 1)];
        return cr(g(ii - 1), g(ii), g(ii + 1), g(ii + 2), tx);
      };
      let h = cr(row(jj - 1), row(jj), row(jj + 1), row(jj + 2), tz);
      const x = bx0 + i * cell, z = bz0 + j * cell;
      h += fineAmp * (n.n2(x * 0.25, z * 0.25) * 0.7 + n.n2(x * 0.7 + 30, z * 0.7) * 0.3);
      hf.h[j * hf.nx + i] = h;
    }
    if (j % 256 === 0) { progress(0.2 + 0.1 * (j / hf.nz), 'Shaping terrain'); await tick(); }
  }
  const natural = hf.h.slice();
  const naturalAt = (x: number, z: number) => {
    // bilinear on the natural copy
    let fx = (x - hf.x0) / cell, fz = (z - hf.z0) / cell;
    fx = clamp(fx, 0, hf.nx - 1.0001); fz = clamp(fz, 0, hf.nz - 1.0001);
    const i = fx | 0, j = fz | 0, tx = fx - i, tz = fz - j, k = j * hf.nx + i;
    return (natural[k] * (1 - tx) + natural[k + 1] * tx) * (1 - tz) + (natural[k + hf.nx] * (1 - tx) + natural[k + hf.nx + 1] * tx) * tz;
  };

  // 2. Trails
  progress(0.32, 'Building trails');
  await tick();
  def.trails.forEach((td, idx) => {
    const t = new Trail(td, def.seed + idx * 101);
    t.buildProfile(naturalAt);
    w.trails.push(t);
    w.trailMap.set(td.id, t);
    for (const j of t.jumps) w.jumps.push({ ...j, trail: t });
  });
  w.main = w.trails[0];

  // 3. Carve trails into the terrain
  progress(0.38, 'Carving trails');
  await tick();
  const N = hf.nx * hf.nz;
  const bestW = new Float32Array(N);
  const bestH = new Float32Array(N);
  const hint = new Int32Array(N).fill(-1);
  const stamp = new Int32Array(N).fill(-1);
  const touched: number[] = [];
  for (let ti = 0; ti < w.trails.length; ti++) {
    const t = w.trails[ti];
    touched.length = 0;
    const margin = 18;
    // splat strips
    for (let i = 0; i < t.n; i++) {
      const px = t.px[i], pz = t.pz[i], lx = t.tz[i], lz = -t.tx[i];
      const R = t.width[i] / 2 + margin + Math.abs(t.bank[i]) * 1.5;
      for (let d = -R; d <= R; d += cell * 0.8) {
        const x = px + lx * d, z = pz + lz * d;
        const ci = Math.round((x - hf.x0) / cell), cj = Math.round((z - hf.z0) / cell);
        if (ci < 0 || cj < 0 || ci >= hf.nx || cj >= hf.nz) continue;
        const k = cj * hf.nx + ci;
        if (stamp[k] !== ti) { stamp[k] = ti; hint[k] = i; touched.push(k); }
      }
    }
    // dilate to fill holes on the outside of tight bends
    for (let pass = 0; pass < 3; pass++) {
      const add: number[] = [];
      for (const k of touched) {
        const ci = k % hf.nx, cj = (k / hf.nx) | 0;
        for (let oj = -1; oj <= 1; oj++) for (let oi = -1; oi <= 1; oi++) {
          const ni = ci + oi, nj = cj + oj;
          if (ni < 0 || nj < 0 || ni >= hf.nx || nj >= hf.nz) continue;
          const kk = nj * hf.nx + ni;
          if (stamp[kk] !== ti) { stamp[kk] = ti; hint[kk] = hint[k]; add.push(kk); }
        }
      }
      for (const a of add) touched.push(a);
    }
    const noCarve = !!t.def.noCarve;
    const dirtiness = t.def.dirtiness ?? 1;
    for (let q = 0; q < touched.length; q++) {
      const k = touched[q];
      const ci = k % hf.nx, cj = (k / hf.nx) | 0;
      const x = hf.x0 + ci * cell, z = hf.z0 + cj * cell;
      // refine nearest sample around hint
      let best = hint[k], bestD2 = Infinity;
      const h0 = hint[k];
      for (let i = Math.max(0, h0 - 28); i <= Math.min(t.n - 1, h0 + 28); i++) {
        const dx = t.px[i] - x, dz = t.pz[i] - z;
        const d2 = dx * dx + dz * dz;
        if (d2 < bestD2) { bestD2 = d2; best = i; }
      }
      const i = best;
      const tx = t.tx[i], tz = t.tz[i];
      const rx = x - t.px[i], rz = z - t.pz[i];
      const along = rx * tx + rz * tz;
      const d = rx * tz - rz * tx;
      const s = clamp(i * Trail.DS + along, 0, t.length);
      if (Math.abs(along) > 1.5 && (i === 0 || i === t.n - 1)) {
        // beyond trail ends: fade out radially
      }
      const half = t.sampleArr(t.width, s) / 2;
      const bank = t.sampleArr(t.bank, s);
      const raisedSide = bank > 0 ? 1 : -1;
      const coreHere = half + (Math.sign(d) === raisedSide && Math.abs(bank) > 0.05 ? 0.7 : 0);
      const ad = Math.abs(d);
      const endFade = (i === 0 || i === t.n - 1) ? 1 - smoothstep(0.5, 6, Math.abs(along)) : 1;
      const wood = t.sampleArr(t.woodH, s);
      // masks
      const edgeNoise = n.n2(x * 0.35, z * 0.35) * 0.45 * dirtiness;
      const dirt = (1 - smoothstep(half - 0.35, half + 0.45 + edgeNoise, ad)) * endFade * (wood > 0.25 ? 0.3 : 1);
      const mk = t.def.hidden ? 0 : Math.round(dirt * 255);
      if (mk > hf.trail[k]) hf.trail[k] = mk;
      const clr = Math.round((1 - smoothstep(half + 1.2, half + 3.5, ad)) * endFade * 255);
      if (clr > hf.clear[k]) hf.clear[k] = clr;
      if (noCarve || wood > 0.25) continue;
      const dc = clamp(d, -coreHere, coreHere);
      const ht = t.surfaceY(s, dc);
      const hn = hf.h[k];
      const excess = ad - coreHere;
      const shoulder = clamp(Math.abs(ht - hn) * 1.35, 1.0, 16);
      let wt = excess <= 0 ? 1 : 1 - smoothstep(0, shoulder, excess);
      wt *= endFade;
      if (wt > bestW[k]) { bestW[k] = wt; bestH[k] = ht; }
    }
    progress(0.38 + 0.2 * ((ti + 1) / w.trails.length), 'Carving trails');
    await tick();
  }
  for (let k = 0; k < N; k++) if (bestW[k] > 0) hf.h[k] = lerp(hf.h[k], bestH[k], bestW[k]);

  // 4. Surface masks: rock on steep ground, alt layer patches
  progress(0.6, 'Painting ground');
  await tick();
  const slopeK = biome.rockSlope;
  for (let j = 1; j < hf.nz - 1; j++) {
    for (let i = 1; i < hf.nx - 1; i++) {
      const k = j * hf.nx + i;
      const dx = (hf.h[k + 1] - hf.h[k - 1]) / (2 * cell);
      const dz = (hf.h[k + hf.nx] - hf.h[k - hf.nx]) / (2 * cell);
      const slope = Math.sqrt(dx * dx + dz * dz);
      const x = hf.x0 + i * cell, z = hf.z0 + j * cell;
      const nn = n.n2(x * 0.06, z * 0.06);
      let rock = smoothstep(slopeK * 0.75, slopeK * 1.25, slope + nn * 0.2);
      if (biome.id === 'desert') rock = Math.max(rock, smoothstep(0.35, 0.75, n.ridged(x * 0.012, z * 0.012, 3)) * 0.85);
      const trail = hf.trail[k] / 255;
      rock *= 1 - trail * 0.85;
      hf.rock[k] = Math.round(clamp(rock, 0, 1) * 255);
      // alt layer: mud in trail low spots / sand drifts / snow patches / gravel
      const patch = n.n2(x * 0.045 + 50, z * 0.045 - 20) * 0.5 + n.n2(x * 0.15, z * 0.15) * 0.25;
      let alt = 0;
      if (biome.altStyle === 'mud') alt = smoothstep(0.35, 0.65, patch) * (0.4 + 0.6 * trail);
      else if (biome.altStyle === 'snow') alt = smoothstep(-0.2, 0.4, patch);
      else if (biome.altStyle === 'sand') alt = smoothstep(0.0, 0.5, patch) * (1 - rock);
      else alt = smoothstep(0.3, 0.6, patch) * 0.8;
      hf.alt[k] = Math.round(clamp(alt, 0, 1) * 255);
    }
    if (j % 512 === 0) await tick();
  }

  // 5. Water
  if (def.water) w.waterLevel = def.water.level;

  // 6. Structures & colliders
  progress(0.66, 'Building features');
  await tick();
  buildTrailWood(w);
  for (const s of def.structures ?? []) buildStructure(w, s);

  // 7. Placements
  const sp = def.spawn;
  w.spawn = 'trail' in sp ? w.place({ trail: sp.trail, s: sp.s }) : { x: sp.x, z: sp.z, yaw: sp.yaw, y: hf.heightAt(sp.x, sp.z) };
  if (def.finish) w.finish = w.place(def.finish);
  for (const c of def.checkpoints ?? []) w.checkpoints.push(w.place(c));
  // coins float above whatever is ridden there (terrain, decks, containers, kickers)
  const top: Surface = { h: 0, nx: 0, ny: 1, nz: 0, vx: 0, vy: 0, vz: 0, mat: 'dirt' };
  const rideTop = (x: number, z: number, y: number) => Math.max(y, w.surfaceAt(x, z, y + 8, top).h);
  for (const c of def.collectibles ?? []) {
    if (c.x !== undefined && c.z !== undefined) {
      const y = c.y ?? rideTop(c.x, c.z, hf.heightAt(c.x, c.z));
      w.collectibles.push({ x: c.x, y: y + (c.h ?? 1.2), z: c.z });
    } else {
      const p = w.place({ trail: c.trail, s: c.s ?? 0, d: c.d });
      w.collectibles.push({ x: p.x, y: rideTop(p.x, p.z, p.y) + (c.h ?? 1.2), z: p.z });
    }
  }
  for (const p of def.props ?? []) resolveProp(w, p);

  // 8. Decor
  progress(0.75, 'Growing forest');
  await tick();
  placeDecor(w);
  progress(0.95, 'Final touches');
  await tick();
  // far terrain function
  const far = def.far;
  if (far) {
    const fn = new Noise(def.seed + 999);
    const cx = (bx0 + bx1) / 2, cz = (bz0 + bz1) / 2;
    const rad = Math.max(bx1 - bx0, bz1 - bz0) / 2;
    const rug = far.rugged ?? 1;
    w.farHeight = (x: number, z: number) => {
      const dist = Math.hypot(x - cx, z - cz);
      const t = smoothstep(rad * 1.05 + 120, rad * 1.3 + 1500 + (far.distance ?? 0), dist);
      const m = fn.ridged(x * 0.0009 * rug, z * 0.0009 * rug, 5) * far.height + fn.fbm(x * 0.0025, z * 0.0025, 4) * far.height * 0.15;
      return m * t;
    };
  }
  progress(1, 'Ready');
  return w;
}

/** Timber deck sections declared on trails. */
function buildTrailWood(w: World) {
  for (const t of w.trails) {
    for (const sec of t.def.wood ?? []) {
      const step = 1.0;
      let prev: number[] | null = null;
      let prevS = sec.from;
      for (let s = sec.from; s <= sec.to + 1e-3; s += step) {
        const sc = Math.min(s, sec.to);
        const p = t.pointAt(sc);
        const top = t.centerY(sc) + t.woodAt(sc);
        const cur = [p.x, top, p.z];
        if (prev) {
          const wd = t.widthAt((prevS + sc) / 2);
          const bank = Math.atan2(t.sampleArr(t.bank, (prevS + sc) / 2) * 1.2, wd);
          const c = BoxCollider.plank(prev, cur, wd, 0.14, bank, 'wood');
          c.tag = 'deck';
          w.colliders.add(c);
          emitDeckParts(w, prev, cur, wd, bank, t, (prevS + sc) / 2);
        }
        prev = cur;
        prevS = sc;
      }
    }
  }
}

function boxMatrix(c: number[], ax: number[], ay: number[], az: number[], sx: number, sy: number, sz: number): number[] {
  return [ax[0] * sx, ax[1] * sx, ax[2] * sx, 0, ay[0] * sy, ay[1] * sy, ay[2] * sy, 0, az[0] * sz, az[1] * sz, az[2] * sz, 0, c[0], c[1], c[2], 1];
}

function emitDeckParts(w: World, a: number[], b: number[], width: number, bank: number, t: Trail | null, sMid: number) {
  const tmp = BoxCollider.plank(a, b, width, 0.14, bank);
  const len = tmp.hx * 2;
  // planks across the path
  const pitch = 0.17;
  const count = Math.max(1, Math.round(len / pitch));
  for (let i = 0; i < count; i++) {
    const u = -tmp.hx + (i + 0.5) * (len / count);
    const c = [tmp.cx + tmp.ax[0] * u + tmp.ay[0] * 0.04, tmp.cy + tmp.ax[1] * u + tmp.ay[1] * 0.04, tmp.cz + tmp.ax[2] * u + tmp.ay[2] * 0.04];
    const wj = width + (Math.sin(i * 12.9898 + a[0]) * 0.06);
    w.parts.push({ kind: 'plank', m: boxMatrix(c, tmp.ax, tmp.ay, tmp.az, 0.145, 0.05, wj), color: i });
  }
  // stringers
  for (const side of [-1, 1]) {
    const off = side * (width / 2 - 0.12);
    const c = [tmp.cx + tmp.az[0] * off - tmp.ay[0] * 0.08, tmp.cy + tmp.az[1] * off - tmp.ay[1] * 0.08, tmp.cz + tmp.az[2] * off - tmp.ay[2] * 0.08];
    w.parts.push({ kind: 'beam', m: boxMatrix(c, tmp.ax, tmp.ay, tmp.az, len + 0.02, 0.16, 0.1) });
  }
  // posts every ~2 m (on segment starts with even index)
  const key = Math.round((a[0] * 7.13 + a[2] * 3.71) * 10);
  if (key % 2 === 0) {
    for (const side of [-1, 1]) {
      const off = side * (width / 2 - 0.12);
      const px = a[0] + tmp.az[0] * off, pz = a[2] + tmp.az[2] * off;
      const topY = a[1] + tmp.az[1] * off - 0.2;
      const g = w.hf.heightAt(px, pz);
      const hgt = topY - g + 0.3;
      if (hgt > 0.25) {
        w.parts.push({ kind: 'post', m: boxMatrix([px, g + hgt / 2 - 0.3, pz], [1, 0, 0], [0, 1, 0], [0, 0, 1], 0.16, hgt, 0.16) });
      }
    }
  }
  void t; void sMid;
}

function trailPlace(w: World, ref: { trail?: string; s?: number; d?: number; x?: number; z?: number; yaw?: number }) {
  if (ref.s !== undefined) return w.place({ trail: ref.trail, s: ref.s, d: ref.d });
  const x = ref.x ?? 0, z = ref.z ?? 0;
  return { x, z, y: w.hf.heightAt(x, z), yaw: ref.yaw ?? 0 } as Placed;
}

function buildStructure(w: World, s: StructureDef) {
  const hf = w.hf;
  if (s.type === 'kicker') {
    const p = trailPlace(w, s);
    const yaw = s.yaw ?? p.yaw;
    const H = s.height, ang = (s.angle * Math.PI) / 180, pw = s.power ?? 2;
    const L = (pw * H) / Math.tan(ang);
    const width = s.width ?? 2.2;
    const deck = s.deck ?? 0;
    // place the ramp so it starts here (ramp start on ground)
    const y0 = (s.y ?? p.y) - 0.02;
    const profile = (u: number) => (u <= L ? H * Math.pow(u / L, pw) : H);
    const ramp = new RampCollider(p.x, y0, p.z, yaw, L + deck, width, profile, s.mat ?? 'wood', true);
    ramp.tag = s.tag ?? 'kicker';
    w.colliders.add(ramp);
    // visual planks along the curve
    const fx = Math.sin(yaw), fz = Math.cos(yaw);
    const rx = -fz, rz = fx; // right vector
    const steps = Math.ceil((L + deck) / 0.16);
    for (let i = 0; i < steps; i++) {
      const u = (i + 0.5) * ((L + deck) / steps);
      const h = profile(u);
      const sl = ramp.slope(u);
      const inv = 1 / Math.sqrt(1 + sl * sl);
      const ax = [fx * inv, sl * inv, fz * inv];
      const ay = [-fx * sl * inv, inv, -fz * sl * inv];
      const az = [rx, 0, rz];
      const c = [p.x + fx * u - ay[0] * 0.025, y0 + h - ay[1] * 0.025, p.z + fz * u - ay[2] * 0.025];
      w.parts.push({ kind: s.mat === 'metal' ? 'metalPlate' : 'plank', m: boxMatrix(c, ax, ay, az, (L + deck) / steps * 0.94, 0.05, width), color: i });
    }
    // side panels as a series of boxes
    for (const side of [-1, 1]) {
      for (let i = 0; i < 6; i++) {
        const u0 = ((L + deck) * i) / 6, u1 = ((L + deck) * (i + 1)) / 6;
        const hmid = (profile(u0) + profile(u1)) / 2;
        const um = (u0 + u1) / 2;
        const c = [p.x + fx * um + rx * side * (width / 2 - 0.03), y0 + hmid / 2, p.z + fz * um + rz * side * (width / 2 - 0.03)];
        w.parts.push({ kind: 'kickerSide', m: boxMatrix(c, [fx, 0, fz], [0, 1, 0], [rx, 0, rz], u1 - u0, Math.max(0.05, hmid), 0.05) });
      }
    }
    // back legs
    const backC = [p.x + fx * (L + deck - 0.05), y0 + H / 2, p.z + fz * (L + deck - 0.05)];
    w.parts.push({ kind: 'beam', m: boxMatrix(backC, [fx, 0, fz], [0, 1, 0], [rx, 0, rz], 0.1, H, width) });
    markClear(w, p.x + fx * L * 0.5, p.z + fz * L * 0.5, L + 2);
    return;
  }
  if (s.type === 'box') {
    const g = s.y ?? hf.heightAt(s.x, s.z);
    const mat = s.mat ?? (s.style === 'container' ? 'metal' : s.style === 'concrete' || s.style === 'building' || s.style === 'rockblock' ? 'concrete' : s.style === 'foam' ? 'foam' : 'wood');
    const c = BoxCollider.yawBox(s.x, g + s.height / 2, s.z, s.len, s.height, s.width, s.yaw, mat);
    if (s.tag) c.tag = s.tag;
    w.colliders.add(c);
    const kind: PartKind = s.style === 'container' ? 'container' : s.style === 'crate' ? 'crate' : s.style === 'building' ? 'building' : s.style === 'hay' ? 'hay' : s.style === 'foam' ? 'foam' : s.style === 'pallet' ? 'pallet' : s.style === 'rockblock' ? 'rockblock' : 'concrete';
    w.parts.push({ kind, m: boxMatrix([c.cx, c.cy, c.cz], c.ax, c.ay, c.az, s.len, s.height, s.width), color: s.color });
    markClear(w, s.x, s.z, Math.max(s.len, s.width) * 0.6 + 1);
    return;
  }
  if (s.type === 'container-stack') {
    const len = s.long ? 12.19 : 6.06, hgt = 2.59, wid = 2.44;
    const g = hf.heightAt(s.x, s.z);
    const palette = [0xb8452f, 0x2f6fa8, 0x2f8a5a, 0xd49a2a, 0x7a3a8a, 0x3a3f48, 0xc8c2b8];
    for (let l = 0; l < s.levels; l++) {
      const c = BoxCollider.yawBox(s.x, g + hgt * l + hgt / 2, s.z, len, hgt, wid, s.yaw, 'metal');
      w.colliders.add(c);
      w.parts.push({ kind: 'container', m: boxMatrix([c.cx, c.cy, c.cz], c.ax, c.ay, c.az, len, hgt, wid), color: s.color ?? palette[(Math.abs(Math.round(s.x * 3 + s.z * 7)) + l) % palette.length] });
    }
    markClear(w, s.x, s.z, len * 0.6 + 1);
    return;
  }
  if (s.type === 'log') {
    const p = trailPlace(w, s);
    const yaw = (s.yaw ?? p.yaw) + Math.PI / 2;
    const L = s.length ?? (p.trail ? p.trail.widthAt(p.s ?? 0) + 0.6 : 3.5);
    const r = s.radius ?? 0.18;
    const dx = Math.sin(yaw) * L / 2, dz = Math.cos(yaw) * L / 2;
    const a = [p.x - dx, 0, p.z - dz], b = [p.x + dx, 0, p.z + dz];
    a[1] = hf.heightAt(a[0], a[2]) + r * 0.75;
    b[1] = hf.heightAt(b[0], b[2]) + r * 0.75;
    const ymid = Math.max(a[1], b[1], p.y + r * 0.75);
    a[1] = Math.max(a[1], ymid - 0.2); b[1] = Math.max(b[1], ymid - 0.2);
    const c = new LogCollider(a, b, r, 'wood');
    c.tag = 'log';
    w.colliders.add(c);
    const ax = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const len = Math.hypot(ax[0], ax[1], ax[2]);
    ax[0] /= len; ax[1] /= len; ax[2] /= len;
    // unit cylinder along Y: map Y to the log axis
    const ay = ax; // length direction
    const az = [Math.cos(yaw), 0, -Math.sin(yaw)];
    const bx = [ay[1] * az[2] - ay[2] * az[1], ay[2] * az[0] - ay[0] * az[2], ay[0] * az[1] - ay[1] * az[0]];
    w.parts.push({ kind: 'log', m: boxMatrix([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2], bx, ay, az, r * 2, len, r * 2) });
    return;
  }
  if (s.type === 'plankpath') {
    for (let i = 1; i < s.points.length; i++) {
      const a = s.points[i - 1], b = s.points[i];
      const c = BoxCollider.plank(a, b, s.width, 0.14, s.bank ?? 0, 'wood');
      c.tag = s.tag ?? 'deck';
      w.colliders.add(c);
      emitDeckParts(w, a, b, s.width, s.bank ?? 0, null, 0);
    }
    return;
  }
  if (s.type === 'stairs') {
    const g = s.y ?? hf.heightAt(s.x, s.z);
    const total = s.steps * s.run;
    // stairs descend along yaw direction: start high at u=0
    const H = s.steps * s.rise;
    const profile = (u: number) => {
      const k = Math.min(s.steps - 1, Math.floor(u / s.run));
      return H - k * s.rise;
    };
    const ramp = new RampCollider(s.x, g, s.z, s.yaw, total, s.width, profile, 'concrete', false);
    ramp.tag = s.tag ?? 'stairs';
    w.colliders.add(ramp);
    const fx = Math.sin(s.yaw), fz = Math.cos(s.yaw), rx = -fz, rz = fx;
    for (let k = 0; k < s.steps; k++) {
      const u = (k + 0.5) * s.run;
      const top = H - k * s.rise;
      w.parts.push({ kind: 'stair', m: boxMatrix([s.x + fx * u, g + top / 2, s.z + fz * u], [fx, 0, fz], [0, 1, 0], [rx, 0, rz], s.run, top, s.width) });
    }
    markClear(w, s.x + fx * total / 2, s.z + fz * total / 2, total / 2 + 2);
    return;
  }
  if (s.type === 'ramp') {
    const g = s.y ?? hf.heightAt(s.x, s.z);
    const pw = s.curve ?? 1;
    const profile = (u: number) => s.height * Math.pow(Math.min(1, u / s.len), pw);
    const mat = s.mat ?? (s.style === 'metal' ? 'metal' : s.style === 'concrete' ? 'concrete' : s.style === 'dirt' ? 'dirt' : 'wood');
    const ramp = new RampCollider(s.x, g, s.z, s.yaw, s.len, s.width, profile, mat, s.back ?? true);
    if (s.tag) ramp.tag = s.tag;
    w.colliders.add(ramp);
    const fx = Math.sin(s.yaw), fz = Math.cos(s.yaw), rx = -fz, rz = fx;
    const steps = Math.max(2, Math.ceil(s.len / 0.2));
    for (let i = 0; i < steps; i++) {
      const u = (i + 0.5) * (s.len / steps);
      const h = profile(u);
      const sl = ramp.slope(u);
      const inv = 1 / Math.sqrt(1 + sl * sl);
      const ax = [fx * inv, sl * inv, fz * inv];
      const ay = [-fx * sl * inv, inv, -fz * sl * inv];
      w.parts.push({ kind: mat === 'metal' ? 'metalPlate' : mat === 'concrete' ? 'concrete' : 'plank', m: boxMatrix([s.x + fx * u - ay[0] * 0.03, g + h - ay[1] * 0.03, s.z + fz * u - ay[2] * 0.03], ax, ay, [rx, 0, rz], (s.len / steps) * 1.02, 0.06, s.width), color: i });
    }
    for (const side of [-1, 1]) {
      for (let i = 0; i < 5; i++) {
        const u0 = (s.len * i) / 5, u1 = (s.len * (i + 1)) / 5;
        const hm = (profile(u0) + profile(u1)) / 2;
        const um = (u0 + u1) / 2;
        w.parts.push({ kind: 'kickerSide', m: boxMatrix([s.x + fx * um + rx * side * (s.width / 2 - 0.03), g + hm / 2, s.z + fz * um + rz * side * (s.width / 2 - 0.03)], [fx, 0, fz], [0, 1, 0], [rx, 0, rz], u1 - u0, Math.max(0.04, hm), 0.05) });
      }
    }
    markClear(w, s.x + fx * s.len / 2, s.z + fz * s.len / 2, s.len / 2 + 2);
  }
}

function markClear(w: World, x: number, z: number, r: number) {
  const hf = w.hf;
  const c = hf.cell;
  const i0 = Math.max(0, Math.floor((x - r - hf.x0) / c)), i1 = Math.min(hf.nx - 1, Math.ceil((x + r - hf.x0) / c));
  const j0 = Math.max(0, Math.floor((z - r - hf.z0) / c)), j1 = Math.min(hf.nz - 1, Math.ceil((z + r - hf.z0) / c));
  for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
    const dx = hf.x0 + i * c - x, dz = hf.z0 + j * c - z;
    const d = Math.sqrt(dx * dx + dz * dz);
    const v = Math.round((1 - smoothstep(r * 0.8, r, d)) * 255);
    const k = j * hf.nx + i;
    if (v > hf.clear[k]) hf.clear[k] = v;
  }
}

function resolveProp(w: World, p: PropDef) {
  if (p.type === 'startGate' || p.type === 'finishArch') {
    const pl = w.place({ trail: (p as { trail?: string }).trail, s: (p as { s: number }).s, d: (p as { d?: number }).d });
    w.props.push({ def: p, x: pl.x, y: pl.y, z: pl.z, yaw: pl.yaw });
    markClear(w, pl.x, pl.z, 6);
    return;
  }
  if (p.type === 'flags' || p.type === 'tape' || p.type === 'crowd') {
    const t = w.trail((p as { trail?: string }).trail);
    const r = (v: number) => clamp(v < 0 ? t.length + v : v, 0, t.length);
    const q = { ...p, from: r(p.from), to: r(p.to) } as PropDef;
    w.props.push({ def: q, x: 0, y: 0, z: 0, yaw: 0 });
    return;
  }
  const q = p as { x: number; z: number; yaw?: number };
  const y = w.hf.heightAt(q.x, q.z);
  w.props.push({ def: p, x: q.x, y, z: q.z, yaw: q.yaw ?? 0 });
  const r = p.type === 'crane' ? 10 : p.type === 'hut' || p.type === 'tent' ? 6 : p.type === 'gondola' ? 12 : 3;
  if (p.type !== 'road') markClear(w, q.x, q.z, r);
  if (p.type === 'hut') w.colliders.add(BoxCollider.yawBox(q.x, y + 1.4, q.z, 5, 2.8, 4, q.yaw ?? 0, 'wood'));
}

function placeDecor(w: World) {
  const hf = w.hf;
  const def = w.def;
  const biome = w.biome;
  const rng = new Rng(def.seed * 31 + 7);
  const n = w.noise;
  const push = (kind: string, x: number, y: number, z: number, s: number, yaw: number, v = 0) => {
    let arr = w.decor.get(kind);
    if (!arr) w.decor.set(kind, (arr = []));
    arr.push(x, y, z, s, yaw, v);
  };
  const forestAt = def.forest ?? ((x: number, z: number) => {
    const v = n.fbm(x * 0.006 + 100, z * 0.006 - 40, 3) * 0.5 + 0.5;
    return smoothstep(1 - biome.forestCover - 0.12, 1 - biome.forestCover + 0.12, v);
  });
  const inClearing = (x: number, z: number) => (def.clearings ?? []).some((c) => Math.hypot(x - c.x, z - c.z) < c.r);
  const water = w.waterLevel;
  const ts = def.treeScale ?? 1;
  // Trees
  if (biome.trees.length && biome.treeDensity > 0) {
    const spacing = Math.sqrt(100 / biome.treeDensity);
    const totalW = biome.trees.reduce((a, t) => a + t.weight, 0);
    for (let z = hf.z0; z < hf.z1; z += spacing) {
      for (let x = hf.x0; x < hf.x1; x += spacing) {
        const px = x + rng.range(-0.45, 0.45) * spacing, pz = z + rng.range(-0.45, 0.45) * spacing;
        if (!hf.inside(px, pz, 1)) continue;
        const f = forestAt(px, pz, n);
        const keep = f * 0.95 + 0.04;
        if (rng.next() > keep) continue;
        if (hf.maskAt(hf.clear, px, pz) > 0.02) continue;
        if (inClearing(px, pz)) continue;
        const y = hf.heightAt(px, pz);
        if (y < water + 0.3) continue;
        if (hf.slopeAt(px, pz) > 1.25) continue;
        let r = rng.next() * totalW;
        let kind = biome.trees[0];
        for (const t of biome.trees) { r -= t.weight; if (r <= 0) { kind = t; break; } }
        const sc = rng.range(kind.scale[0], kind.scale[1]) * ts;
        push(kind.kind, px, y - 0.15, pz, sc, rng.range(0, Math.PI * 2), rng.int(0, 3));
      }
    }
  }
  // Rocks
  if (biome.rockDensity > 0) {
    const spacing = 9 / Math.sqrt(biome.rockDensity);
    for (let z = hf.z0; z < hf.z1; z += spacing) {
      for (let x = hf.x0; x < hf.x1; x += spacing) {
        const px = x + rng.range(-0.5, 0.5) * spacing, pz = z + rng.range(-0.5, 0.5) * spacing;
        if (!hf.inside(px, pz, 1)) continue;
        const rock = hf.maskAt(hf.rock, px, pz);
        const p = 0.12 + rock * 0.6;
        if (rng.next() > p) continue;
        const clear = hf.maskAt(hf.clear, px, pz);
        const trail = hf.maskAt(hf.trail, px, pz);
        if (trail > 0.05) continue;
        let sc = rng.range(0.3, 1.0) * (1 + rock * 1.6);
        if (rng.chance(0.06)) sc *= 2.5;
        if (clear > 0.3) sc *= 0.5;
        const y = hf.heightAt(px, pz);
        if (y < water - 1) continue;
        push('rock', px, y - sc * 0.25, pz, sc, rng.range(0, Math.PI * 2), rng.int(0, 5));
      }
    }
  }
  // Trail-side rocks & roots (edges of trails)
  for (const t of w.trails) {
    for (let s = 2; s < t.length; s += rng.range(4, 11)) {
      if (t.woodAt(s) > 0.2) continue;
      const side = rng.chance(0.5) ? 1 : -1;
      const half = t.widthAt(s) / 2;
      const p = w.place({ trail: t.id, s, d: side * (half + rng.range(0.4, 1.6)) });
      if (biome.rockDensity > 0 && rng.chance(0.5)) push('rock', p.x, p.y - 0.1, p.z, rng.range(0.2, 0.6), rng.range(0, 6.28), rng.int(0, 5));
      else if (biome.shrubs.length) push(biome.shrubs[0].kind, p.x, p.y, p.z, rng.range(0.6, 1.2), rng.range(0, 6.28), rng.int(0, 3));
    }
  }
  // Shrubs
  if (biome.shrubs.length && biome.shrubDensity > 0) {
    const spacing = 6 / Math.sqrt(biome.shrubDensity);
    const totalW = biome.shrubs.reduce((a, t) => a + t.weight, 0);
    for (let z = hf.z0; z < hf.z1; z += spacing) {
      for (let x = hf.x0; x < hf.x1; x += spacing) {
        const px = x + rng.range(-0.5, 0.5) * spacing, pz = z + rng.range(-0.5, 0.5) * spacing;
        if (!hf.inside(px, pz, 1)) continue;
        if (hf.maskAt(hf.trail, px, pz) > 0.02) continue;
        if (hf.maskAt(hf.clear, px, pz) > 0.6) continue;
        const f = forestAt(px, pz, n);
        if (rng.next() > 0.35 + f * 0.5) continue;
        const y = hf.heightAt(px, pz);
        if (y < water + 0.1) continue;
        let r = rng.next() * totalW;
        let kind = biome.shrubs[0];
        for (const t of biome.shrubs) { r -= t.weight; if (r <= 0) { kind = t; break; } }
        push(kind.kind, px, y, pz, rng.range(0.6, 1.4), rng.range(0, Math.PI * 2), rng.int(0, 3));
      }
    }
  }
  // Fallen logs and stumps in forests
  if (biome.trees.length && biome.forestCover > 0.3) {
    for (let i = 0; i < (hf.width * hf.depth) / 900; i++) {
      const px = rng.range(hf.x0 + 2, hf.x1 - 2), pz = rng.range(hf.z0 + 2, hf.z1 - 2);
      if (hf.maskAt(hf.clear, px, pz) > 0.05 || forestAt(px, pz, n) < 0.4) continue;
      const y = hf.heightAt(px, pz);
      push(rng.chance(0.6) ? 'stump' : 'fallen', px, y, pz, rng.range(0.7, 1.3), rng.range(0, 6.28), 0);
    }
  }
}
