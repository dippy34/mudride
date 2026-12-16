// Deterministic placement of trees and rocks. Shared by physics (colliders) and rendering.
import { Noise2D } from '../core/noise';
import { clamp, hash2, lerp, smoothstep } from '../core/math';
import { ColliderGrid } from './bike';
import { LevelDef, TreeSpecies } from './levels';
import { Terrain } from './terrain';
import { Trail } from './trail';

export interface TreeSet {
  count: number;
  x: Float32Array;
  y: Float32Array;
  z: Float32Array;
  scale: Float32Array;
  rot: Float32Array;
  /** Index into LevelDef.env.trees. */
  species: Uint8Array;
  /** Per-tree random 0..1 for colour variation. */
  tint: Float32Array;
}

export interface RockSet {
  count: number;
  x: Float32Array;
  y: Float32Array;
  z: Float32Array;
  radius: Float32Array;
  rot: Float32Array;
  variant: Uint8Array;
  squash: Float32Array;
}

export interface Scatter {
  trees: TreeSet;
  rocks: RockSet;
}

/** Trunk radius (m) at scale 1, used for collisions. */
export const TRUNK_RADIUS: Record<TreeSpecies, number> = {
  spruce: 0.24,
  pine: 0.22,
  birch: 0.14,
  maple: 0.22,
  alder: 0.2,
  fir_snow: 0.22,
  juniper: 0.2,
  cactus: 0.24,
  deadwood: 0.18,
  cedar: 0.34,
};

const loc = { s: 0, d: 0, dist: 0 };
const nrm = { x: 0, y: 1, z: 0 };

/** Lateral clearance required at arc length s before something may stand next to the trail. */
function trailClearance(trail: Trail, s: number, d: number, difficulty: number): number {
  const i = Math.round(trail.idx(s));
  // Easy trails run through a wide corridor; hard ones thread between the trunks.
  const ease = 1 - clamp((difficulty - 1) / 4, 0, 1);
  let c = Math.max(trail.halfWidth[i], trail.bermCrest[i]) + lerp(2.6, 4.2, ease);
  // Run-off. On the outside of a tight bend, and for a few metres past it, the ground is open well
  // beyond the tread: a rider who arrives too fast loses time in the rough instead of meeting a trunk.
  let kOut = 0;
  for (let j = 0; j <= 36; j += 4) {
    const kj = trail.kappa[Math.max(0, i - j)];
    if (kj * d < 0) kOut = Math.max(kOut, Math.abs(kj));
  }
  c += smoothstep(1 / 34, 1 / 14, kOut) * lerp(7, 8, ease);
  const f = trail.featureAt(s);
  if (f && (f.kind === 'table' || f.kind === 'double' || f.kind === 'drop')) c += 1.2;
  if (s < 30 || s > trail.finishS - 40) c += 4;
  return c;
}

export function* buildScatter(level: LevelDef, terrain: Terrain, trail: Trail, colliders: ColliderGrid): Generator<number, Scatter, void> {
  const env = level.env;
  const seed = level.seed;
  const noise = new Noise2D(seed * 53 + 11);
  const x0 = terrain.originX + 6;
  const z0 = terrain.originZ + 6;
  const x1 = terrain.originX + terrain.sizeX - 6;
  const z1 = terrain.originZ + terrain.sizeZ - 6;

  // --- Trees ----------------------------------------------------------------------------------
  const spacing = Math.sqrt(10000 / Math.max(20, env.treeDensity)) * 0.86;
  const tx: number[] = [];
  const ty: number[] = [];
  const tz: number[] = [];
  const ts: number[] = [];
  const tr: number[] = [];
  const tsp: number[] = [];
  const tt: number[] = [];
  const weights = env.trees.map((t) => t.weight);
  const wTotal = weights.reduce((a, b) => a + b, 0);
  const gx0 = Math.floor(x0 / spacing);
  const gx1 = Math.ceil(x1 / spacing);
  const gz0 = Math.floor(z0 / spacing);
  const gz1 = Math.ceil(z1 / spacing);
  for (let gz = gz0; gz <= gz1; gz++) {
    for (let gx = gx0; gx <= gx1; gx++) {
      const r1 = hash2(gx, gz, seed);
      const r2 = hash2(gx, gz, seed + 101);
      const x = (gx + 0.12 + 0.76 * r1) * spacing;
      const z = (gz + 0.12 + 0.76 * r2) * spacing;
      if (x < x0 || x > x1 || z < z0 || z > z1) continue;
      const y = terrain.heightAt(x, z);
      if (y < terrain.waterLevel + 0.7) continue;
      // Forest cover: broad patches with clearings.
      const cover = noise.simplex(x / 190, z / 190) * 0.6 + noise.simplex(x / 61 + 7, z / 61 - 3) * 0.4;
      const forest = smoothstep(1 - 2 * env.forestCover - 0.25, 1 - 2 * env.forestCover + 0.35, cover);
      const alt = 1 - smoothstep(env.treeLine - 70, env.treeLine + 30, y + 26 * noise.simplex(x / 80 + 40, z / 80));
      let p = forest * alt;
      if (p <= 0.02) continue;
      terrain.normalAt(x, z, nrm);
      p *= 1 - smoothstep(0.68, 0.52, nrm.y) * 0.95;
      if (hash2(gx, gz, seed + 202) > p) continue;
      const dist = terrain.trailDistAt(x, z);
      if (dist < 17) {
        trail.locate(x, z, -1, loc);
        if (Math.abs(loc.d) < trailClearance(trail, loc.s, loc.d, level.style.difficulty) + hash2(gx, gz, seed + 303) * 1.2) continue;
      }
      // Species clusters.
      const sn = (noise.simplex(x / 120 + 90, z / 120 + 90) * 0.5 + 0.5) * 0.6 + hash2(gx, gz, seed + 404) * 0.4;
      let acc = 0;
      let si = 0;
      for (let k = 0; k < weights.length; k++) {
        acc += weights[k] / wTotal;
        if (sn <= acc) {
          si = k;
          break;
        }
        si = k;
      }
      const edge = 0.75 + 0.25 * clamp(forest * alt * 1.4, 0, 1);
      const scale = (0.72 + 0.56 * hash2(gx, gz, seed + 505)) * edge;
      tx.push(x);
      ty.push(y - 0.12);
      tz.push(z);
      ts.push(scale);
      tr.push(hash2(gx, gz, seed + 606) * Math.PI * 2);
      tsp.push(si);
      tt.push(hash2(gx, gz, seed + 707));
      const species = env.trees[si].species;
      colliders.add({ x, z, r: TRUNK_RADIUS[species] * scale, h: species === 'juniper' ? 2.2 * scale : 30, y, kind: 'tree' });
    }
    if ((gz & 31) === 0) yield 0.75 * ((gz - gz0) / Math.max(1, gz1 - gz0));
  }
  const trees: TreeSet = {
    count: tx.length,
    x: Float32Array.from(tx),
    y: Float32Array.from(ty),
    z: Float32Array.from(tz),
    scale: Float32Array.from(ts),
    rot: Float32Array.from(tr),
    species: Uint8Array.from(tsp),
    tint: Float32Array.from(tt),
  };

  // --- Rocks ----------------------------------------------------------------------------------
  const rx: number[] = [];
  const ry: number[] = [];
  const rz: number[] = [];
  const rr: number[] = [];
  const rrot: number[] = [];
  const rv: number[] = [];
  const rsq: number[] = [];
  const rs = 8.5;
  for (let gz = Math.floor(z0 / rs); gz <= Math.ceil(z1 / rs); gz++) {
    for (let gx = Math.floor(x0 / rs); gx <= Math.ceil(x1 / rs); gx++) {
      const x = (gx + hash2(gx, gz, seed + 11)) * rs;
      const z = (gz + hash2(gx, gz, seed + 12)) * rs;
      if (x < x0 || x > x1 || z < z0 || z > z1) continue;
      const mask = noise.simplex(x / 95 + 3.1, z / 95 - 1.7) * 0.5 + 0.5;
      const p = env.rockAmount * (0.05 + 0.6 * smoothstep(0.45, 0.85, mask));
      if (hash2(gx, gz, seed + 13) > p) continue;
      const y = terrain.heightAt(x, z);
      if (y < terrain.waterLevel - 0.5) continue;
      const u = hash2(gx, gz, seed + 14);
      const radius = 0.3 + 2.3 * u * u * u + 0.5 * u;
      const dist = terrain.trailDistAt(x, z);
      if (dist < 17) {
        trail.locate(x, z, -1, loc);
        if (Math.abs(loc.d) < trailClearance(trail, loc.s, loc.d, level.style.difficulty) + radius * 0.8 - 0.6) continue;
      }
      const squash = 0.55 + 0.4 * hash2(gx, gz, seed + 15);
      rx.push(x);
      ry.push(y - radius * squash * 0.35);
      rz.push(z);
      rr.push(radius);
      rrot.push(hash2(gx, gz, seed + 16) * Math.PI * 2);
      rv.push(Math.floor(hash2(gx, gz, seed + 17) * 4));
      rsq.push(squash);
      if (radius >= 0.6) colliders.add({ x, z, r: radius * 0.78, h: radius * squash * 1.1, y, kind: 'rock' });
    }
  }
  const rocks: RockSet = {
    count: rx.length,
    x: Float32Array.from(rx),
    y: Float32Array.from(ry),
    z: Float32Array.from(rz),
    radius: Float32Array.from(rr),
    rot: Float32Array.from(rrot),
    variant: Uint8Array.from(rv),
    squash: Float32Array.from(rsq),
  };
  yield 1;
  return { trees, rocks };
}
