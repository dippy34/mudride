// Procedural tree models and their painted textures. Every species is generated from a handful of
// parameters; nothing is loaded from disk.
import * as THREE from 'three';
import { Rng, TAU, clamp, lerp } from '../core/math';
import { TreeSpecies } from '../sim/levels';
import { SPECIES, SpeciesShape } from './species';
import { canvasTexture, makeCanvas } from './textures';

export interface TreeModel {
  species: TreeSpecies;
  shape: SpeciesShape;
  geometry: THREE.BufferGeometry;
  /** A lighter index list for the shadow pass: the parts that decide the tree's silhouette. */
  shadowIndex: THREE.BufferAttribute;
  /** Left half: foliage card with alpha. Right half: bark. */
  atlas: THREE.CanvasTexture;
  height: number;
  radius: number;
}

class Builder {
  pos: number[] = [];
  nrm: number[] = [];
  uv: number[] = [];
  /** foliage flag, sway weight, inner shade, snow weight */
  data: number[] = [];
  idx: number[] = [];
  /** Subset of `idx` drawn into the shadow map; parts added while `cast` is false are left out. */
  sidx: number[] = [];
  cast = true;

  private tris(...ids: number[]): void {
    for (const i of ids) this.idx.push(i);
    if (this.cast) for (const i of ids) this.sidx.push(i);
  }

  vert(x: number, y: number, z: number, nx: number, ny: number, nz: number, u: number, v: number, fol: number, sway: number, shade: number, snow: number): number {
    this.pos.push(x, y, z);
    this.nrm.push(nx, ny, nz);
    this.uv.push(u, v);
    this.data.push(fol, sway, shade, snow);
    return this.pos.length / 3 - 1;
  }

  /** Tapered tube from a to b (bark). */
  tube(ax: number, ay: number, az: number, bx: number, by: number, bz: number, ra: number, rb: number, sides: number, sway0: number, sway1: number): void {
    const dx = bx - ax;
    const dy = by - ay;
    const dz = bz - az;
    const len = Math.hypot(dx, dy, dz) || 1;
    const tx = dx / len;
    const ty = dy / len;
    const tz = dz / len;
    // Any vector not parallel to the axis.
    let ux = Math.abs(ty) > 0.9 ? 1 : 0;
    let uy = Math.abs(ty) > 0.9 ? 0 : 1;
    let uz = 0;
    let sx = uy * tz - uz * ty;
    let sy = uz * tx - ux * tz;
    let sz = ux * ty - uy * tx;
    const sl = Math.hypot(sx, sy, sz) || 1;
    sx /= sl;
    sy /= sl;
    sz /= sl;
    ux = ty * sz - tz * sy;
    uy = tz * sx - tx * sz;
    uz = tx * sy - ty * sx;
    const base = this.pos.length / 3;
    for (let i = 0; i <= sides; i++) {
      const a = (i / sides) * TAU;
      const c = Math.cos(a);
      const s = Math.sin(a);
      const nx = sx * c + ux * s;
      const ny = sy * c + uy * s;
      const nz = sz * c + uz * s;
      const u = 0.52 + 0.46 * (i / sides);
      this.vert(ax + nx * ra, ay + ny * ra, az + nz * ra, nx, ny, nz, u, (ay * 0.22) % 1, 0, sway0, 0.75, 0);
      this.vert(bx + nx * rb, by + ny * rb, bz + nz * rb, nx, ny, nz, u, (ay * 0.22) % 1 + len * 0.22, 0, sway1, 0.9, 0);
    }
    for (let i = 0; i < sides; i++) {
      const a = base + i * 2;
      this.tris(a, a + 2, a + 1, a + 1, a + 2, a + 3);
    }
  }

  /**
   * Foliage card: a quad spanning from p (inner end) along `dir` for `len`, with half width `hw` along `side`.
   * Normals point away from `centre` (puffy shading).
   */
  card(px: number, py: number, pz: number, dx: number, dy: number, dz: number, sx: number, sy: number, sz: number, len: number, hw: number, cx: number, cy: number, cz: number, sway: number, shade0: number, shade1: number, snow: number, flipV = false): void {
    const corners = [
      [-1, 0],
      [1, 0],
      [-1, 1],
      [1, 1],
    ];
    const base = this.pos.length / 3;
    for (const [a, b] of corners) {
      const x = px + dx * len * b + sx * hw * a;
      const y = py + dy * len * b + sy * hw * a;
      const z = pz + dz * len * b + sz * hw * a;
      let nx = x - cx;
      let ny = y - cy;
      let nz = z - cz;
      const nl = Math.hypot(nx, ny, nz) || 1;
      nx /= nl;
      ny /= nl;
      nz /= nl;
      const v = flipV ? 1 - b : b;
      this.vert(x, y, z, nx, ny, nz, 0.01 + 0.48 * (a * 0.5 + 0.5), v, 1, sway * (0.35 + 0.65 * b), lerp(shade0, shade1, b), snow);
    }
    this.tris(base, base + 1, base + 2, base + 2, base + 1, base + 3);
  }

  /**
   * A ring of boughs radiating from the trunk and sloping down by `droop` (drop per metre). Each bough
   * is a fan of two triangles, so the needle texture is used as a wedge that ends in a pointed tip.
   */
  skirt(y: number, rad: number, droop: number, segs: number, rng: Rng, sway: number, shade: number, snow: number): void {
    const a0 = rng.range(0, TAU);
    const step = TAU / segs;
    for (let i = 0; i < segs; i++) {
      const a = a0 + (i + rng.range(-0.18, 0.18)) * step;
      const len = rad * rng.range(0.84, 1.1) * (i % 2 === 0 ? 1 : 0.86);
      const dr = droop + rng.range(-0.07, 0.07);
      const half = step * 0.8;
      const yi = y + 0.04 * len + (i % 2) * 0.035 * rad;
      const yo = y - dr * len;
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      // Shading normal: up and outwards, like the upper side of a drooping branch.
      const k = 0.55 + 0.45 * dr;
      const nl = Math.hypot(k, 1);
      const nx = (ca * k) / nl;
      const ny = 1 / nl;
      const nz = (sa * k) / nl;
      const base = this.pos.length / 3;
      const ro = len / Math.cos(half * 0.5);
      this.vert(ca * 0.03, yi, sa * 0.03, nx, ny, nz, 0.25, 0, 1, sway * 0.3, shade * 0.4, snow);
      this.vert(Math.cos(a - half) * ro, yo + 0.12 * dr * len, Math.sin(a - half) * ro, nx, ny, nz, 0.01, 1, 1, sway, shade, snow);
      this.vert(ca * len, yo, sa * len, nx, ny, nz, 0.25, 1, 1, sway, shade, snow);
      this.vert(Math.cos(a + half) * ro, yo + 0.12 * dr * len, Math.sin(a + half) * ro, nx, ny, nz, 0.49, 1, 1, sway, shade, snow);
      this.tris(base, base + 1, base + 2, base, base + 2, base + 3);
    }
  }

  /**
   * One tier of a conifer: a cone whose rim is scalloped into drooping bough tips. The hidden apex is
   * dark and the tips are light, so every tier reads as sitting in the shade of the one above it.
   */
  tier(yBase: number, yTop: number, rad: number, segs: number, rng: Rng, sway: number, shadeIn: number, shadeTip: number, snow: number, offX = 0, offZ = 0): void {
    const a0 = rng.range(0, TAU);
    const h = Math.max(yTop - yBase, 0.05);
    const base = this.pos.length / 3;
    this.vert(offX, yTop, offZ, 0, 1, 0, 0.25, 1, 1, sway, shadeIn, snow);
    const up = clamp((rad / h) * 0.85 + 0.3, 0.3, 1.6);
    for (let i = 0; i < segs; i++) {
      const a = a0 + ((i + rng.range(-0.16, 0.16)) / segs) * TAU;
      const tip = i % 2 === 0;
      const r = rad * (tip ? rng.range(0.94, 1.12) : rng.range(0.62, 0.76));
      const y = yBase + (tip ? -0.1 * h * rng.range(0.5, 1.5) : 0.15 * h);
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      const nl = Math.hypot(1, up);
      this.vert(offX + ca * r, y, offZ + sa * r, ca / nl, up / nl, sa / nl, 0.02 + 0.46 * (i / segs), 0, 1, sway, tip ? shadeTip : lerp(shadeIn, shadeTip, 0.55), snow);
    }
    for (let i = 0; i < segs; i++) this.tris(base, base + 1 + ((i + 1) % segs), base + 1 + i);
  }

  /**
   * A soft foliage mass: a lumpy ellipsoid. Normals lean away from the crown centre (cx, cy, cz) so a
   * crown built from several of them shades as one rounded volume.
   */
  blob(px: number, py: number, pz: number, rx: number, ry: number, rz: number, rng: Rng, sway: number, shadeLo: number, shadeHi: number, snow: number, cx: number, cy: number, cz: number): void {
    const segs = 6;
    const rings = 4;
    const base = this.pos.length / 3;
    const jit: number[] = [];
    for (let k = 0; k < segs * (rings + 1); k++) jit.push(rng.range(0.84, 1.16));
    const spin = rng.range(0, TAU);
    for (let j = 0; j <= rings; j++) {
      const phi = (j / rings) * Math.PI;
      for (let i = 0; i <= segs; i++) {
        const th = spin + (i / segs) * TAU;
        const q = j === 0 || j === rings ? 1 : jit[j * segs + (i % segs)];
        const ux = Math.sin(phi) * Math.cos(th);
        const uy = Math.cos(phi);
        const uz = Math.sin(phi) * Math.sin(th);
        const x = px + ux * rx * q;
        const y = py + uy * ry * q;
        const z = pz + uz * rz * q;
        let nx = ux * 0.5 + (x - cx) * 0.22;
        let ny = uy * 0.5 + (y - cy) * 0.22 + 0.12;
        let nz = uz * 0.5 + (z - cz) * 0.22;
        const nl = Math.hypot(nx, ny, nz) || 1;
        nx /= nl;
        ny /= nl;
        nz /= nl;
        const sh = lerp(shadeLo, shadeHi, clamp(uy * 0.6 + 0.5, 0, 1));
        this.vert(x, y, z, nx, ny, nz, 0.02 + 0.46 * (i / segs), j / rings, 1, sway * clamp(0.5 + 0.5 * uy, 0.2, 1), sh, snow);
      }
    }
    const row = segs + 1;
    for (let j = 0; j < rings; j++) {
      for (let i = 0; i < segs; i++) {
        const a = base + j * row + i;
        const b2 = a + row;
        if (j > 0) this.tris(a, a + 1, b2);
        if (j < rings - 1) this.tris(a + 1, b2 + 1, b2);
      }
    }
  }

  build(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(this.pos), 3));
    g.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(this.nrm), 3));
    g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(this.uv), 2));
    g.setAttribute('aData', new THREE.BufferAttribute(new Float32Array(this.data), 4));
    g.setIndex(this.index(this.idx));
    return g;
  }

  index(list: number[]): THREE.BufferAttribute {
    return this.pos.length / 3 > 65535 ? new THREE.BufferAttribute(new Uint32Array(list), 1) : new THREE.BufferAttribute(new Uint16Array(list), 1);
  }
}

function buildConifer(sp: SpeciesShape, rng: Rng, b: Builder): void {
  const H = sp.height;
  const R = sp.crown;
  const r0 = 0.105 + H * 0.0075;
  b.tube(0, -0.6, 0, 0, 0.9, 0, r0 * 1.45, r0, 8, 0, 0.02);
  b.tube(0, 0.9, 0, 0, H * 0.6, 0, r0, r0 * 0.55, 7, 0.02, 0.3);
  const y0 = H * sp.crownBase;
  const pine = sp.crownBase > 0.35;
  const n = pine ? 5 : 8;
  const span = H - y0;
  for (let k = 0; k < n; k++) {
    const t = k / (n - 1);
    // Pines carry a rounded crown high on a bare trunk; spruces, firs and cedars are a long cone.
    const prof = pine ? Math.pow(Math.sin(Math.PI * clamp(0.2 + 0.72 * t, 0, 1)), 0.7) * (1 - 0.3 * t) + 0.08 : Math.pow(1 - t, 0.82) * 0.94 + 0.09;
    const rad = Math.max(0.35, R * prof * rng.range(0.92, 1.08));
    const yB = y0 + span * (pine ? 0.78 : 0.86) * t;
    const hTier = (span / n) * (pine ? 1.7 : 2.3) * (1 - 0.25 * t);
    const yT = Math.min(H * 1.02, yB + hTier);
    const segs = t > 0.72 ? 8 : pine ? 10 : 12;
    const off = pine ? 0.35 : 0.12;
    b.tier(yB, yT, rad, segs, rng, 0.3 + 0.7 * t, lerp(0.02, 0.3, t), lerp(0.55, 1, t), 1, rng.range(-off, off) * (1 - t), rng.range(-off, off) * (1 - t));
  }
}

function buildBroadleaf(sp: SpeciesShape, rng: Rng, b: Builder, bushy: boolean): void {
  const H = sp.height;
  const R = sp.crown;
  const r0 = bushy ? 0.16 : 0.12 + H * 0.008;
  const y0 = H * sp.crownBase;
  // Trunk with a gentle lean.
  const lean = rng.range(-0.06, 0.06);
  const lean2 = rng.range(-0.06, 0.06);
  b.tube(0, -0.5, 0, lean * y0, y0, lean2 * y0, r0 * 1.25, r0 * 0.8, 7, 0, 0.15);
  const cx = lean * H * 0.7;
  const cz = lean2 * H * 0.7;
  const cyc = lerp(y0, H, bushy ? 0.42 : 0.5);
  const ry = (H - y0) * 0.5;
  b.tube(lean * y0, y0, lean2 * y0, cx, H * 0.8, cz, r0 * 0.8, 0.04, 5, 0.15, 0.8);
  const limbs = bushy ? 2 : 4;
  for (let i = 0; i < limbs; i++) {
    const a = rng.range(0, TAU);
    const hy = lerp(y0 * 0.9, H * 0.6, (i + 0.5) / limbs);
    b.tube(lerp(lean * y0, cx, 0.3), hy, lerp(lean2 * y0, cz, 0.3), cx + Math.cos(a) * R * 0.6, hy + R * 0.5, cz + Math.sin(a) * R * 0.6, r0 * 0.4, 0.03, 4, 0.3, 0.9);
  }
  // Crown: one core mass and a ring of lobes around and above it.
  const lobes = bushy ? 3 : 6;
  b.blob(cx, cyc, cz, R * 0.74, ry * 0.86, R * 0.74, rng, 0.5, 0.12, 0.72, 0.6, cx, cyc - ry * 0.3, cz);
  for (let i = 0; i < lobes; i++) {
    const a = (i / lobes) * TAU + rng.range(-0.3, 0.3);
    const up = rng.range(-0.38, 0.62);
    const out = R * rng.range(0.42, 0.62) * Math.sqrt(1 - up * up * 0.6);
    const size = R * rng.range(0.42, 0.6);
    const px = cx + Math.cos(a) * out;
    const py = cyc + up * ry * 0.9;
    const pz = cz + Math.sin(a) * out;
    const top = clamp(up * 0.5 + 0.5, 0, 1);
    b.blob(px, py, pz, size, size * rng.range(0.72, 0.95), size, rng, 0.6 + 0.4 * top, lerp(0.1, 0.4, top), lerp(0.6, 1, top), 0.6, cx, cyc - ry * 0.3, cz);
  }
  if (!bushy) b.blob(cx + rng.range(-0.2, 0.2) * R, cyc + ry * 0.78, cz + rng.range(-0.2, 0.2) * R, R * 0.5, ry * 0.42, R * 0.5, rng, 1, 0.45, 1, 0.6, cx, cyc - ry * 0.3, cz);
}

function buildCactus(sp: SpeciesShape, rng: Rng, b: Builder): void {
  const H = sp.height;
  const r = 0.26;
  const segs = 5;
  for (let i = 0; i < segs; i++) {
    const ya = (i / segs) * H - (i === 0 ? 0.4 : 0);
    const yb = ((i + 1) / segs) * H;
    const ra = i === 0 ? r * 0.92 : r;
    const rb = i === segs - 1 ? r * 0.55 : r;
    b.tube(0, ya, 0, 0, yb, 0, ra, rb, 9, 0, 0);
  }
  b.tube(0, H, 0, 0, H + 0.16, 0, r * 0.55, 0.04, 9, 0, 0);
  const arms = rng.int(1, 3);
  for (let i = 0; i < arms; i++) {
    const a = rng.range(0, TAU);
    const y = H * rng.range(0.32, 0.56);
    const out = rng.range(0.55, 0.85);
    const up = H * rng.range(0.22, 0.4);
    const ax = Math.cos(a);
    const az = Math.sin(a);
    const ar = r * 0.66;
    b.tube(ax * r * 0.5, y, az * r * 0.5, ax * out, y + 0.12, az * out, ar, ar, 7, 0, 0);
    b.tube(ax * out, y + 0.02, az * out, ax * (out + 0.06), y + up, az * (out + 0.06), ar, ar * 0.9, 7, 0, 0);
    b.tube(ax * (out + 0.06), y + up, az * (out + 0.06), ax * (out + 0.06), y + up + 0.13, az * (out + 0.06), ar * 0.9, 0.03, 7, 0, 0);
  }
}

function buildDead(sp: SpeciesShape, rng: Rng, b: Builder): void {
  const H = sp.height * rng.range(0.8, 1);
  const r0 = 0.24;
  const lean = rng.range(-0.08, 0.08);
  b.tube(0, -0.5, 0, lean * H * 0.5, H * 0.5, 0, r0 * 1.2, r0 * 0.75, 7, 0, 0.1);
  b.tube(lean * H * 0.5, H * 0.5, 0, lean * H, H, 0.1, r0 * 0.75, r0 * 0.22, 6, 0.1, 0.3);
  const n = rng.int(4, 6);
  for (let i = 0; i < n; i++) {
    const a = rng.range(0, TAU);
    const y = H * rng.range(0.35, 0.9);
    const len = rng.range(0.8, 2.2);
    const x0 = lean * y;
    b.tube(x0, y, 0, x0 + Math.cos(a) * len, y + len * rng.range(0.1, 0.6), Math.sin(a) * len, 0.07, 0.015, 4, 0.2, 0.6);
  }
}

function hex(c: number): [number, number, number] {
  return [(c >> 16) & 255, (c >> 8) & 255, c & 255];
}
function mixHex(a: number, b: number, t: number, jitter: number, rng: Rng): string {
  const A = hex(a);
  const B = hex(b);
  const j = 1 + rng.range(-jitter, jitter);
  const r = clamp(Math.round(lerp(A[0], B[0], t) * j), 0, 255);
  const g = clamp(Math.round(lerp(A[1], B[1], t) * j), 0, 255);
  const bl = clamp(Math.round(lerp(A[2], B[2], t) * j), 0, 255);
  return `rgb(${r},${g},${bl})`;
}

function paintAtlas(species: TreeSpecies, sp: SpeciesShape, aniso: number): THREE.CanvasTexture {
  const W = 512;
  const Hh = 512;
  const { canvas, ctx } = makeCanvas(W, Hh);
  const rng = new Rng(species.length * 131 + sp.height * 17);
  ctx.clearRect(0, 0, W, Hh);
  const fw = W / 2;
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, fw, Hh);
  ctx.clip();
  // Foliage is solid geometry tinted in the shader; this half only carries a soft mottle (in green).
  ctx.fillStyle = 'rgb(128,128,128)';
  ctx.fillRect(0, 0, fw, Hh);
  for (let i = 0; i < 900; i++) {
    const g = Math.round(128 + rng.range(-70, 70));
    ctx.fillStyle = `rgba(${g},${g},${g},0.35)`;
    ctx.beginPath();
    ctx.ellipse(rng.range(0, fw), rng.range(0, Hh), rng.range(5, 22), rng.range(5, 22), rng.range(0, TAU), 0, TAU);
    ctx.fill();
  }
  ctx.restore();
  ctx.globalAlpha = 1;

  // Bark half.
  const bark = hex(sp.bark);
  ctx.fillStyle = `rgb(${bark[0]},${bark[1]},${bark[2]})`;
  ctx.fillRect(fw, 0, fw, Hh);
  if (species === 'birch') {
    for (let i = 0; i < 90; i++) {
      ctx.fillStyle = `rgba(30,28,26,${rng.range(0.35, 0.9)})`;
      const y = rng.range(0, Hh);
      const x = fw + rng.range(0, fw);
      ctx.fillRect(x, y, rng.range(8, 46), rng.range(1.5, 6));
    }
  } else if (species === 'cactus') {
    for (let i = 0; i < 18; i++) {
      const x = fw + (i / 18) * fw;
      const grd = ctx.createLinearGradient(x, 0, x + fw / 18, 0);
      grd.addColorStop(0, 'rgba(0,0,0,0.16)');
      grd.addColorStop(0.5, 'rgba(255,255,220,0.1)');
      grd.addColorStop(1, 'rgba(0,0,0,0.16)');
      ctx.fillStyle = grd;
      ctx.fillRect(x, 0, fw / 18, Hh);
    }
    for (let i = 0; i < 160; i++) {
      ctx.fillStyle = 'rgba(240,235,200,0.5)';
      ctx.fillRect(fw + Math.round(rng.range(0, 18)) * (fw / 18) + rng.range(-1, 1), rng.range(0, Hh), 2, 2);
    }
  } else {
    for (let i = 0; i < 420; i++) {
      const x = fw + rng.range(0, fw);
      const y = rng.range(0, Hh);
      const l = rng.range(18, 90);
      ctx.strokeStyle = rng.chance(0.55) ? `rgba(0,0,0,${rng.range(0.12, 0.4)})` : `rgba(255,240,220,${rng.range(0.05, 0.16)})`;
      ctx.lineWidth = rng.range(1, 3.5);
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x + rng.range(-3, 3), y + l);
      ctx.stroke();
    }
  }
  const tex = canvasTexture(canvas, aniso, true);
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
  return tex;
}

export function buildTreeModel(species: TreeSpecies, aniso: number): TreeModel {
  const sp = SPECIES[species];
  const rng = new Rng(species.length * 7919 + Math.round(sp.height * 100));
  const b = new Builder();
  if (sp.kind === 'conifer') buildConifer(sp, rng, b);
  else if (sp.kind === 'broadleaf') buildBroadleaf(sp, rng, b, false);
  else if (sp.kind === 'bush') buildBroadleaf(sp, rng, b, true);
  else if (sp.kind === 'cactus') buildCactus(sp, rng, b);
  else buildDead(sp, rng, b);
  const geometry = b.build();
  return { species, shape: sp, geometry, shadowIndex: b.index(b.sidx), atlas: paintAtlas(species, sp, aniso), height: sp.height * 1.03, radius: Math.max(sp.crown * 1.12, 1) };
}
