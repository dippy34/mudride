// Procedural vegetation and rock geometry (vertex coloured, with wind/leaf attributes).
import {
  BufferAttribute, BufferGeometry, Color, ConeGeometry, CylinderGeometry, IcosahedronGeometry, Matrix4,
  PlaneGeometry, Quaternion, Vector3, SphereGeometry,
} from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { Rng } from '../core/rng';
import { Noise } from '../core/noise';
import { clamp, smoothstep } from '../core/math';
import type { Biome, ShrubKind, TreeKind } from '../world/biomes';

export type Lod = 0 | 1 | 2;
type ColFn = (p: Vector3, n: Vector3, out: Color) => void;

const _v = new Vector3(), _n = new Vector3(), _c = new Color(), _m = new Matrix4(), _q = new Quaternion();

/** Prepare a geometry part: transform, colour, wind (sway, leaf) attributes. */
function part(g: BufferGeometry, opts: {
  m?: Matrix4; col: ColFn; sway: (p: Vector3) => number; leaf: number; jitter?: number; noise?: Noise; jfreq?: number;
  outward?: Vector3 | null; outwardMix?: number; droop?: number;
}): BufferGeometry {
  if (opts.m) g.applyMatrix4(opts.m);
  const pos = g.getAttribute('position') as BufferAttribute;
  if (opts.jitter && opts.noise) {
    const nz = opts.noise, f = opts.jfreq ?? 1.3;
    for (let i = 0; i < pos.count; i++) {
      _v.fromBufferAttribute(pos, i);
      const dx = nz.n3(_v.x * f, _v.y * f, _v.z * f) * opts.jitter;
      const dy = nz.n3(_v.x * f + 31, _v.y * f, _v.z * f) * opts.jitter;
      const dz = nz.n3(_v.x * f, _v.y * f + 17, _v.z * f) * opts.jitter;
      pos.setXYZ(i, _v.x + dx, _v.y + dy, _v.z + dz);
    }
  }
  g.computeVertexNormals();
  const nrm = g.getAttribute('normal') as BufferAttribute;
  if (opts.outward) {
    const mix = opts.outwardMix ?? 0.6;
    for (let i = 0; i < nrm.count; i++) {
      _v.fromBufferAttribute(pos, i).sub(opts.outward);
      _v.y *= 0.7;
      _v.normalize();
      _n.fromBufferAttribute(nrm, i).lerp(_v, mix).normalize();
      nrm.setXYZ(i, _n.x, _n.y, _n.z);
    }
  }
  const col = new Float32Array(pos.count * 3);
  const wind = new Float32Array(pos.count * 2);
  for (let i = 0; i < pos.count; i++) {
    _v.fromBufferAttribute(pos, i);
    _n.fromBufferAttribute(nrm, i);
    opts.col(_v, _n, _c);
    col[i * 3] = _c.r; col[i * 3 + 1] = _c.g; col[i * 3 + 2] = _c.b;
    wind[i * 2] = opts.sway(_v);
    wind[i * 2 + 1] = opts.leaf;
  }
  g.setAttribute('color', new BufferAttribute(col, 3));
  g.setAttribute('aWind', new BufferAttribute(wind, 2));
  for (const k of Object.keys(g.attributes)) if (!['position', 'normal', 'color', 'aWind'].includes(k)) g.deleteAttribute(k);
  return g;
}

function merge(parts: BufferGeometry[]): BufferGeometry {
  const fixed = parts.map((p) => (p.index ? p : p));
  const g = mergeGeometries(fixed.map((p) => (p.index ? p.toNonIndexed() : p)), false)!;
  for (const p of parts) p.dispose();
  g.computeBoundingSphere();
  g.computeBoundingBox();
  return g;
}

const hex = (h: number) => new Color(h);

function trunk(h: number, r0: number, r1: number, segs: number, bark: number, bark2: number, noise: Noise, rng: Rng, lean = 0, flare = 0): BufferGeometry {
  const g = new CylinderGeometry(r1, r0, h, segs, Math.max(2, Math.round(h / 1.5)), false);
  g.translate(0, h / 2, 0);
  const pos = g.getAttribute('position') as BufferAttribute;
  const ph = rng.range(0, 10);
  for (let i = 0; i < pos.count; i++) {
    _v.fromBufferAttribute(pos, i);
    const t = _v.y / h;
    const bend = Math.sin(t * 2.2 + ph) * lean * t;
    const fl = flare * Math.pow(1 - clamp(t * 6, 0, 1), 2);
    const ang = Math.atan2(_v.z, _v.x);
    const k = 1 + fl * (1 + 0.4 * Math.sin(ang * 5));
    pos.setXYZ(i, _v.x * k + bend, _v.y, _v.z * k + bend * 0.6);
  }
  const cb = hex(bark), cb2 = hex(bark2);
  return part(g, {
    col: (p, _n2, out) => { const t = noise.n3(p.x * 3, p.y * 0.8, p.z * 3) * 0.5 + 0.5; out.copy(cb).lerp(cb2, t); out.multiplyScalar(0.7 + 0.3 * smoothstep(0, 2, p.y)); },
    sway: (p) => Math.pow(clamp(p.y / h, 0, 1), 2) * 0.35,
    leaf: 0,
  });
}

function coneTier(y: number, r: number, hgt: number, segs: number, rng: Rng, noise: Noise, cIn: Color, cOut: Color, total: number, snow = 0): BufferGeometry {
  const g = new ConeGeometry(r, hgt, segs, 2, true);
  g.translate(0, y + hgt / 2, 0);
  const pos = g.getAttribute('position') as BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    _v.fromBufferAttribute(pos, i);
    const rr = Math.hypot(_v.x, _v.z);
    if (rr > r * 0.5) {
      const ang = Math.atan2(_v.z, _v.x);
      const jag = 1 + 0.22 * Math.sin(ang * segs * 0.5 + rng.range(0, 6)) + rng.range(-0.08, 0.08);
      const droop = (rr / r) * hgt * 0.22 * (0.7 + rng.next() * 0.6);
      pos.setXYZ(i, _v.x * jag, _v.y - droop, _v.z * jag);
    }
  }
  const center = new Vector3(0, y + hgt * 0.35, 0);
  return part(g, {
    col: (p, n, out) => {
      const rr = Math.hypot(p.x, p.z) / r;
      out.copy(cIn).lerp(cOut, clamp(rr * 0.9 + (p.y / total) * 0.25, 0, 1));
      out.multiplyScalar(0.75 + 0.35 * (noise.n3(p.x * 2, p.y * 2, p.z * 2) * 0.5 + 0.5));
      if (snow > 0) {
        const s = smoothstep(0.2, 0.6, n.y) * snow * smoothstep(0.3, 0.9, rr);
        out.lerp(_c.setRGB(0.92, 0.95, 1.0), s);
      }
    },
    sway: (p) => 0.3 + 0.7 * clamp(p.y / total, 0, 1) + clamp(Math.hypot(p.x, p.z) / r, 0, 1) * 0.3,
    leaf: 1, jitter: hgt * 0.06, noise, jfreq: 1.7, outward: center, outwardMix: 0.55,
  });
}

function blob(c: Vector3, r: number, detail: number, col: ColFn, noise: Noise, swayBase: number, squash = 0.85, outwardFrom?: Vector3): BufferGeometry {
  const g = new IcosahedronGeometry(r, detail);
  g.scale(1, squash, 1);
  g.translate(c.x, c.y, c.z);
  return part(g, {
    col, sway: (p) => swayBase + clamp(p.y * 0.04, 0, 0.4), leaf: 1, jitter: r * 0.22, noise, jfreq: 1.6 / Math.max(0.5, r),
    outward: outwardFrom ?? c, outwardMix: 0.65,
  });
}

function branch(a: Vector3, b: Vector3, r0: number, r1: number, bark: Color, h: number): BufferGeometry {
  const len = a.distanceTo(b);
  const g = new CylinderGeometry(r1, r0, len, 5, 1, true);
  g.translate(0, len / 2, 0);
  const dir = _v.copy(b).sub(a).normalize();
  _q.setFromUnitVectors(new Vector3(0, 1, 0), dir);
  _m.compose(a, _q, new Vector3(1, 1, 1));
  g.applyMatrix4(_m);
  return part(g, { col: (_p, _n2, out) => out.copy(bark).multiplyScalar(0.85), sway: (p) => clamp(p.y / h, 0, 1) * 0.5, leaf: 0 });
}

export interface TreeTemplate { geos: [BufferGeometry, BufferGeometry, BufferGeometry]; height: number; radius: number }

export function buildTree(kind: TreeKind, variant: number, biome: Biome): TreeTemplate {
  const rng = new Rng(Rng.hashString(kind) + variant * 977);
  const noise = new Noise(variant * 13 + 5);
  const gGreen = hex(biome.colors.grass);
  const mk = (lod: Lod): BufferGeometry => {
    const parts: BufferGeometry[] = [];
    const r = new Rng(Rng.hashString(kind) + variant * 977);
    const segs = lod === 0 ? 9 : lod === 1 ? 6 : 5;
    switch (kind) {
      case 'pine': case 'fir': case 'snowfir': case 'cedar': {
        const isCedar = kind === 'cedar';
        const H = (kind === 'pine' ? 15 : kind === 'cedar' ? 24 : 17) * r.range(0.85, 1.15);
        const tiers = lod === 0 ? (kind === 'pine' ? 7 : 9) : lod === 1 ? 5 : 3;
        const baseR = (kind === 'pine' ? 3.1 : kind === 'cedar' ? 5.2 : 2.6) * r.range(0.85, 1.15);
        const bark = kind === 'pine' ? 0x6b4a33 : kind === 'cedar' ? 0x6a3f2a : 0x4f3a2c;
        parts.push(trunk(H * 0.75, baseR * 0.11, baseR * 0.03, lod === 0 ? 8 : 5, bark, 0x3a2a1e, noise, r, 0.15, isCedar ? 0.5 : 0.2));
        const cIn = kind === 'pine' ? hex(0x1d3a1c) : kind === 'cedar' ? hex(0x1a3a22) : hex(0x14301f);
        const cOut = kind === 'pine' ? hex(0x4e7a35).lerp(gGreen, 0.25) : kind === 'cedar' ? hex(0x3f7040) : hex(0x2f5a33);
        const start = H * (kind === 'pine' ? 0.32 : 0.18);
        for (let i = 0; i < tiers; i++) {
          const t = i / tiers;
          const y = start + (H - start) * t * 0.92;
          const rr = baseR * (1 - t * 0.85) * r.range(0.9, 1.1);
          const hh = ((H - start) / tiers) * (isCedar ? 2.1 : 1.9);
          parts.push(coneTier(y, rr, hh, segs + (lod === 0 ? 3 : 0), r, noise, cIn, cOut, H, kind === 'snowfir' ? 1 : 0));
        }
        parts.push(coneTier(H * 0.93, baseR * 0.16, H * 0.1, 5, r, noise, cIn, cOut, H, kind === 'snowfir' ? 1 : 0));
        break;
      }
      case 'birch': case 'oak': case 'dead': case 'juniper': {
        const isOak = kind === 'oak', isBirch = kind === 'birch', isDead = kind === 'dead', isJun = kind === 'juniper';
        const H = (isOak ? 11 : isBirch ? 13 : isJun ? 5 : 9) * r.range(0.85, 1.15);
        const tr = isOak ? 0.42 : isBirch ? 0.17 : isJun ? 0.22 : 0.25;
        const bark = isBirch ? 0xe6e2d8 : isDead ? 0x8a8278 : isJun ? 0x6a4a3a : 0x5a4030;
        const bark2 = isBirch ? 0x2e2a26 : isDead ? 0x5a544c : 0x3a2a20;
        const tH = H * (isOak ? 0.45 : isBirch ? 0.75 : isJun ? 0.45 : 0.8);
        if (isBirch) {
          const g = trunk(tH, tr, tr * 0.5, lod === 0 ? 8 : 5, bark, bark, noise, r, 0.25);
          const col = g.getAttribute('color') as BufferAttribute;
          const pos = g.getAttribute('position') as BufferAttribute;
          for (let i = 0; i < col.count; i++) {
            const y = pos.getY(i), x = pos.getX(i), z = pos.getZ(i);
            const mark = smoothstep(0.55, 0.75, noise.n3(x * 2, y * 4.5, z * 2)) ;
            col.setXYZ(i, ...(new Color(bark).lerp(new Color(bark2), mark).toArray() as [number, number, number]));
          }
          parts.push(g);
        } else parts.push(trunk(tH, tr, tr * 0.45, lod === 0 ? 8 : 5, bark, bark2, noise, r, isJun ? 0.6 : 0.2, isOak ? 0.35 : 0.1));
        const barkC = hex(bark);
        const nb = lod === 2 ? 2 : isDead ? 6 : 4;
        const tips: Vector3[] = [];
        for (let i = 0; i < nb; i++) {
          const a = (i / nb) * Math.PI * 2 + r.range(-0.4, 0.4);
          const y0 = tH * r.range(0.55, 0.95);
          const len = H * r.range(0.22, 0.38) * (isDead ? 1.2 : 1);
          const up = isDead ? r.range(0.3, 0.9) : r.range(0.6, 1.1);
          const p0 = new Vector3(0, y0, 0);
          const p1 = new Vector3(Math.cos(a) * len, y0 + len * up, Math.sin(a) * len);
          if (lod < 2 || isDead) parts.push(branch(p0, p1, tr * 0.45, tr * 0.12, barkC, H));
          tips.push(p1);
        }
        if (!isDead) {
          const cA = isOak ? hex(0x2f5a22) : isBirch ? hex(0x6d9a3a) : hex(0x4a6a52);
          const cB = isOak ? hex(0x5f8a34).lerp(gGreen, 0.3) : isBirch ? hex(0xa8c85a) : hex(0x7a9a80);
          const center = new Vector3(0, tH + H * 0.12, 0);
          const nBlobs = lod === 0 ? (isOak ? 10 : 7) : lod === 1 ? 5 : 3;
          for (let i = 0; i < nBlobs; i++) {
            const tip = tips[i % tips.length];
            const a = r.range(0, Math.PI * 2);
            const c = new Vector3().copy(i < tips.length ? tip : center).add(new Vector3(Math.cos(a) * r.range(0, 1.4), r.range(-0.5, 1.2), Math.sin(a) * r.range(0, 1.4)));
            if (isJun) c.y = Math.max(c.y, tH * 0.8);
            const rad = (isOak ? 2.4 : isBirch ? 1.6 : 1.3) * r.range(0.75, 1.2) * (lod === 2 ? 1.4 : 1);
            parts.push(blob(c, rad, lod === 0 ? 2 : 1, (p, n, out) => {
              out.copy(cA).lerp(cB, clamp(0.35 + n.y * 0.45 + (p.y - tH) / H * 0.3, 0, 1));
              out.multiplyScalar(0.8 + 0.3 * (noise.n3(p.x * 1.5, p.y * 1.5, p.z * 1.5) * 0.5 + 0.5));
            }, noise, 0.4, isJun ? 0.55 : 0.82, center));
          }
        }
        break;
      }
      case 'cactus': {
        const H = 5.5 * r.range(0.8, 1.2);
        const cC = hex(0x4f7a3a), cD = hex(0x2f5226);
        const col: ColFn = (p, n, out) => { const ang = Math.atan2(p.z, p.x); out.copy(cD).lerp(cC, 0.5 + 0.5 * Math.cos(ang * 12)); };
        const col2: ColFn = (p, n, out) => { out.copy(cC).multiplyScalar(0.85 + 0.15 * n.y); void p; };
        const main = new CylinderGeometry(0.32, 0.38, H, lod === 0 ? 14 : 8, 4);
        main.translate(0, H / 2, 0);
        parts.push(part(main, { col, sway: () => 0, leaf: 0 }));
        const cap = new SphereGeometry(0.32, lod === 0 ? 12 : 6, 6, 0, Math.PI * 2, 0, Math.PI / 2);
        cap.translate(0, H, 0);
        parts.push(part(cap, { col: col2, sway: () => 0, leaf: 0 }));
        const arms = lod === 2 ? 1 : 2;
        for (let i = 0; i < arms; i++) {
          const side = i === 0 ? 1 : -1;
          const y0 = H * r.range(0.35, 0.55), up = H * r.range(0.25, 0.4);
          const a1 = new CylinderGeometry(0.2, 0.2, 0.9, 8, 1); a1.rotateZ(Math.PI / 2); a1.translate(side * 0.6, y0, 0);
          const a2 = new CylinderGeometry(0.2, 0.22, up, 8, 2); a2.translate(side * 1.05, y0 + up / 2, 0);
          const a3 = new SphereGeometry(0.2, 8, 4, 0, Math.PI * 2, 0, Math.PI / 2); a3.translate(side * 1.05, y0 + up, 0);
          parts.push(part(a1, { col: col2, sway: () => 0, leaf: 0 }), part(a2, { col, sway: () => 0, leaf: 0 }), part(a3, { col: col2, sway: () => 0, leaf: 0 }));
        }
        break;
      }
      case 'palm': {
        const H = 9 * r.range(0.85, 1.15);
        const lean = r.range(0.8, 1.6);
        const tr = trunk(H, 0.26, 0.18, lod === 0 ? 8 : 5, 0x8a7458, 0x5a4a38, noise, r, 0);
        const pos = tr.getAttribute('position') as BufferAttribute;
        for (let i = 0; i < pos.count; i++) { const y = pos.getY(i); pos.setX(i, pos.getX(i) + lean * (y / H) ** 2); }
        tr.computeVertexNormals();
        parts.push(tr);
        const top = new Vector3(lean, H, 0);
        const fronds = lod === 0 ? 9 : lod === 1 ? 6 : 4;
        const cF = hex(0x3f7a2e), cF2 = hex(0x88a848);
        for (let i = 0; i < fronds; i++) {
          const a = (i / fronds) * Math.PI * 2 + r.range(-0.2, 0.2);
          const L = r.range(3.2, 4.2);
          const g = new PlaneGeometry(L, 0.9, lod === 0 ? 8 : 4, 1);
          g.translate(L / 2, 0, 0);
          const p = g.getAttribute('position') as BufferAttribute;
          for (let k = 0; k < p.count; k++) {
            const x = p.getX(k), z = p.getY(k);
            const t = x / L;
            p.setXYZ(k, x, -t * t * L * 0.6 + Math.abs(z) * 0.3, z * (1 - t * 0.7));
          }
          g.rotateY(-a);
          g.translate(top.x, top.y, top.z);
          parts.push(part(g, { col: (pp, n, out) => { out.copy(cF).lerp(cF2, clamp(pp.distanceTo(top) / L, 0, 1)); void n; }, sway: (pp) => 0.6 + clamp(pp.distanceTo(top) / L, 0, 1), leaf: 1 }));
        }
        break;
      }
    }
    return merge(parts);
  };
  void rng;
  const g0 = mk(0), g1 = mk(1), g2 = mk(2);
  g0.computeBoundingBox();
  const bb = g0.boundingBox!;
  return { geos: [g0, g1, g2], height: bb.max.y, radius: Math.max(bb.max.x, -bb.min.x, bb.max.z, -bb.min.z) };
}

export function buildShrub(kind: ShrubKind | 'stump' | 'fallen', variant: number, biome: Biome): [BufferGeometry, BufferGeometry] {
  const noise = new Noise(variant * 7 + 11);
  const mk = (lod: 0 | 1): BufferGeometry => {
    const r = new Rng(Rng.hashString(kind) + variant * 131);
    const parts: BufferGeometry[] = [];
    const g = hex(biome.colors.grass);
    switch (kind) {
      case 'bush': case 'sage': case 'snowbush': case 'flower': {
        const cA = kind === 'sage' ? hex(0x6a7a5a) : kind === 'snowbush' ? hex(0x3a4a3a) : hex(0x2e5020).lerp(g, 0.3);
        const cB = kind === 'sage' ? hex(0xa8b08a) : kind === 'snowbush' ? hex(0xeef2f8) : hex(0x6a9a3a).lerp(g, 0.4);
        const n = lod === 0 ? 4 : 2;
        const center = new Vector3(0, 0.3, 0);
        for (let i = 0; i < n; i++) {
          const a = r.range(0, 6.28), d = r.range(0, 0.45);
          const c = new Vector3(Math.cos(a) * d, r.range(0.25, 0.55), Math.sin(a) * d);
          parts.push(blob(c, r.range(0.4, 0.65), lod === 0 ? 1 : 0, (p, nn, out) => {
            out.copy(cA).lerp(cB, clamp(0.3 + nn.y * 0.6, 0, 1) * (kind === 'snowbush' ? smoothstep(0.3, 0.8, nn.y) : 1));
          }, noise, 0.3, 0.75, center));
        }
        if (kind === 'flower' && lod === 0) {
          const fc = biome.grass?.flowerColors ?? [0xf0d040];
          for (let i = 0; i < 10; i++) {
            const a = r.range(0, 6.28), d = r.range(0.2, 0.7);
            const s = new IcosahedronGeometry(0.07, 0);
            s.translate(Math.cos(a) * d, r.range(0.6, 0.9), Math.sin(a) * d);
            const fcol = hex(r.pick(fc));
            parts.push(part(s, { col: (_p, _nn, out) => out.copy(fcol), sway: () => 0.8, leaf: 1 }));
          }
        }
        break;
      }
      case 'fern': {
        const fronds = lod === 0 ? 10 : 5;
        const cA = hex(0x2a5a1e), cB = hex(0x7aa848);
        for (let i = 0; i < fronds; i++) {
          const a = (i / fronds) * 6.28 + r.range(-0.2, 0.2);
          const L = r.range(0.8, 1.3);
          const pg = new PlaneGeometry(L, 0.32, lod === 0 ? 5 : 2, 1);
          pg.translate(L / 2, 0, 0);
          const p = pg.getAttribute('position') as BufferAttribute;
          for (let k = 0; k < p.count; k++) {
            const x = p.getX(k), z = p.getY(k), t = x / L;
            p.setXYZ(k, x, Math.sin(t * 2.4) * L * 0.55 - t * t * 0.3, z * (1 - t * 0.85));
          }
          pg.rotateY(-a);
          parts.push(part(pg, { col: (pp, _nn, out) => out.copy(cA).lerp(cB, clamp(Math.hypot(pp.x, pp.z) / L, 0, 1)), sway: (pp) => clamp(Math.hypot(pp.x, pp.z), 0, 1), leaf: 1 }));
        }
        break;
      }
      case 'tussock': {
        const blades = lod === 0 ? 14 : 6;
        const cA = hex(0x7a7030), cB = hex(0xd8c070);
        for (let i = 0; i < blades; i++) {
          const cg = new ConeGeometry(0.05, r.range(0.6, 1.0), 3, 2);
          cg.translate(0, 0.4, 0);
          cg.rotateZ(r.range(-0.5, 0.5)); cg.rotateX(r.range(-0.5, 0.5));
          cg.translate(r.range(-0.15, 0.15), 0, r.range(-0.15, 0.15));
          parts.push(part(cg, { col: (pp, _nn, out) => out.copy(cA).lerp(cB, clamp(pp.y, 0, 1)), sway: (pp) => clamp(pp.y, 0, 1), leaf: 1 }));
        }
        break;
      }
      case 'stump': {
        const cg = new CylinderGeometry(0.35, 0.45, 0.6, lod === 0 ? 10 : 6, 1);
        cg.translate(0, 0.3, 0);
        parts.push(part(cg, { col: (pp, nn, out) => { out.setHex(nn.y > 0.8 ? 0xb08a5a : 0x5a4030); void pp; }, sway: () => 0, leaf: 0, jitter: 0.04, noise }));
        break;
      }
      case 'fallen': {
        const L = r.range(5, 8);
        const cg = new CylinderGeometry(0.28, 0.35, L, lod === 0 ? 9 : 6, 3);
        cg.rotateZ(Math.PI / 2);
        cg.translate(0, 0.3, 0);
        parts.push(part(cg, { col: (pp, nn, out) => { out.setHex(0x5a4436).lerp(hex(0x4a6a2a), smoothstep(0.5, 0.9, nn.y) * 0.6); void pp; }, sway: () => 0, leaf: 0, jitter: 0.05, noise }));
        break;
      }
    }
    return merge(parts);
  };
  return [mk(0), mk(1)];
}

export function buildRock(variant: number, biome: Biome, lod: 0 | 1): BufferGeometry {
  const noise = new Noise(variant * 31 + 3);
  const r = new Rng(variant * 991 + 7);
  const g = new IcosahedronGeometry(1, lod === 0 ? 3 : 1);
  const sx = r.range(0.8, 1.4), sy = r.range(0.45, 0.85), sz = r.range(0.8, 1.3);
  const pos = g.getAttribute('position') as BufferAttribute;
  const desert = biome.id === 'desert';
  for (let i = 0; i < pos.count; i++) {
    _v.fromBufferAttribute(pos, i);
    const n1 = noise.n3(_v.x * 1.2, _v.y * 1.2, _v.z * 1.2) * 0.28 + noise.n3(_v.x * 3, _v.y * 3, _v.z * 3) * 0.1;
    let k = 1 + n1;
    // facets / strata
    const strata = desert ? Math.round(_v.y * 4) / 4 : 0;
    _v.multiplyScalar(k);
    if (desert) _v.y = _v.y * 0.6 + strata * 0.4;
    _v.y = Math.max(_v.y, -0.35);
    pos.setXYZ(i, _v.x * sx, _v.y * sy, _v.z * sz);
  }
  g.computeVertexNormals();
  const c1 = hex(biome.colors.rock), c2 = hex(biome.colors.rock2);
  const moss = biome.id === 'forest' || biome.id === 'rainforest' || biome.id === 'alpine';
  const snow = biome.id === 'snow';
  const nrm = g.getAttribute('normal') as BufferAttribute;
  const col = new Float32Array(pos.count * 3);
  const wind = new Float32Array(pos.count * 2);
  for (let i = 0; i < pos.count; i++) {
    _v.fromBufferAttribute(pos, i); _n.fromBufferAttribute(nrm, i);
    _c.copy(c1).lerp(c2, clamp(noise.n3(_v.x * 2, _v.y * 2, _v.z * 2) * 0.6 + 0.4, 0, 1));
    if (moss) _c.lerp(hex(0x3d5a22), smoothstep(0.55, 0.9, _n.y) * 0.65);
    if (snow) _c.lerp(hex(0xf0f4fa), smoothstep(0.45, 0.75, _n.y));
    _c.multiplyScalar(0.75 + 0.25 * smoothstep(-0.3, 0.5, _v.y));
    col[i * 3] = _c.r; col[i * 3 + 1] = _c.g; col[i * 3 + 2] = _c.b;
  }
  g.setAttribute('color', new BufferAttribute(col, 3));
  g.setAttribute('aWind', new BufferAttribute(wind, 2));
  g.deleteAttribute('uv');
  g.computeBoundingSphere();
  return g;
}
