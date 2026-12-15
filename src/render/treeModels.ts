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
  b.tube(0, -0.6, 0, 0, 0.9, 0, r0 * 1.4, r0, 8, 0, 0.02);
  b.tube(0, 0.9, 0, 0, H * 0.55, 0, r0, r0 * 0.6, 7, 0.02, 0.3);
  b.tube(0, H * 0.55, 0, 0, H * 0.97, 0, r0 * 0.6, 0.035, 5, 0.3, 1);
  const y0 = H * sp.crownBase;
  const pine = sp.crownBase > 0.35;
  const layers = pine ? 9 : 15;
  const gap = (H * 0.965 - y0) / layers;
  for (let k = 0; k < layers; k++) {
    const t = (k + rng.range(0.1, 0.5)) / layers;
    const y = lerp(y0, H * 0.965, Math.pow(t, 0.92));
    // Pines carry a rounded crown high up; spruces, firs and cedars are a long cone.
    const prof = pine ? Math.pow(Math.sin(Math.PI * clamp(0.16 + 0.84 * t, 0, 1)), 0.6) * (1 - 0.25 * t) : Math.pow(1 - t, 0.78) * (0.92 + 0.08 * Math.sin(k * 2.4)) + 0.05;
    const rad = Math.max(0.42, R * prof * rng.range(0.9, 1.08));
    const droop = pine ? lerp(0.16, -0.1, t) : lerp(0.4, 0.8, t);
    const segs = t > 0.8 ? 6 : pine ? 8 : 9;
    b.skirt(y, rad, droop, segs, rng, 0.35 + 0.65 * t, lerp(0.8, 1, t), 1);
    // A shorter ring underneath fills the crown when seen from the side and from below. It adds
    // nothing to the tree's shadow, so the shadow pass skips it.
    b.cast = false;
    if (t < 0.86) b.skirt(y - gap * (pine ? 0.4 : 0.5), rad * 0.7, droop * 1.2 + 0.12, Math.max(5, segs - 3), rng, 0.35 + 0.65 * t, lerp(0.58, 0.85, t), 0.5);
    b.cast = true;
  }
  // Leader.
  for (let j = 0; j < 3; j++) {
    const a = (j / 3) * TAU;
    b.card(0, H * 0.9, 0, 0, 1, 0, Math.cos(a), 0, Math.sin(a), H * 0.11, 0.3, 0, H * 0.8, 0, 1, 0.8, 1, 0.6);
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
  b.tube(0, -0.5, 0, lean * y0, y0, lean2 * y0, r0 * 1.2, r0 * 0.8, 6, 0, 0.15);
  const cx = lean * H * 0.7;
  const cz = lean2 * H * 0.7;
  const cyc = lerp(y0, H, 0.52);
  const ry = (H - y0) * 0.56;
  b.tube(lean * y0, y0, lean2 * y0, cx, H * 0.86, cz, r0 * 0.8, 0.03, 5, 0.15, 0.8);
  const limbs = bushy ? 3 : 5;
  for (let i = 0; i < limbs; i++) {
    const a = rng.range(0, TAU);
    const hy = lerp(y0, H * 0.7, (i + 0.5) / limbs);
    const ex = cx + Math.cos(a) * R * 0.7;
    const ez = cz + Math.sin(a) * R * 0.7;
    b.tube(lerp(lean * y0, cx, 0.3), hy, lerp(lean2 * y0, cz, 0.3), ex, hy + R * 0.55, ez, r0 * 0.42, 0.02, 4, 0.3, 0.9);
  }
  const cards = bushy ? 34 : 58;
  for (let i = 0; i < cards; i++) {
    // Points on an ellipsoid shell, denser on top.
    const u = rng.range(-0.55, 1);
    const a = rng.range(0, TAU);
    const rr = Math.sqrt(Math.max(0, 1 - u * u));
    const shell = rng.range(0.55, 1);
    const px = cx + Math.cos(a) * rr * R * shell;
    const py = cyc + u * ry * shell;
    const pz = cz + Math.sin(a) * rr * R * shell;
    const size = rng.range(0.75, 1.25) * (bushy ? 0.85 : 1.15) * Math.max(0.7, R * 0.36);
    // Card faces roughly outwards with a random twist.
    let nx = px - cx;
    let ny = (py - cyc) * 0.6 + 0.2;
    let nz = pz - cz;
    const nl = Math.hypot(nx, ny, nz) || 1;
    nx /= nl;
    ny /= nl;
    nz /= nl;
    // Two tangents.
    let tx = -nz;
    const ty = 0;
    let tz = nx;
    const tl = Math.hypot(tx, tz) || 1;
    tx /= tl;
    tz /= tl;
    const bx = ny * tz - nz * ty;
    const by = nz * tx - nx * tz;
    const bz = nx * ty - ny * tx;
    const tw = rng.range(-0.6, 0.6);
    const c = Math.cos(tw);
    const s = Math.sin(tw);
    const d1x = tx * c + bx * s;
    const d1y = ty * c + by * s;
    const d1z = tz * c + bz * s;
    const d2x = -tx * s + bx * c;
    const d2y = -ty * s + by * c;
    const d2z = -tz * s + bz * c;
    const depth = clamp((shell - 0.55) / 0.45, 0, 1);
    const sh = lerp(0.42, 1, depth) * lerp(0.72, 1, clamp((u + 0.55) / 1.55, 0, 1));
    b.card(px - d2x * size * 0.5, py - d2y * size * 0.5, pz - d2z * size * 0.5, d2x, d2y, d2z, d1x, d1y, d1z, size, size * 0.5, cx, cyc - ry * 0.25, cz, 0.6 + 0.4 * depth, sh, sh, 0.6);
  }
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
  // Fill the foliage half with the mean colour at zero alpha so mip-mapping does not bleed black.
  const mean = hex(sp.leafDark);
  const img = ctx.createImageData(fw, Hh);
  for (let i = 0; i < img.data.length; i += 4) {
    img.data[i] = mean[0];
    img.data[i + 1] = mean[1];
    img.data[i + 2] = mean[2];
    img.data[i + 3] = 0;
  }
  ctx.putImageData(img, 0, 0);
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, fw, Hh);
  ctx.clip();
  if (sp.kind === 'conifer' || species === 'juniper') {
    // A spray of needles seen from above. It grows from the bottom centre (v = 0, where it joins the
    // tree) and ends in a pointed tip at the top. Boughs are mapped as fans, so only that wedge shows.
    const cx = fw / 2;
    const top = 8;
    const bot = Hh - 2;
    const half = (v: number): number => (fw / 2) * (v < 0.55 ? 0.07 + v * 1.0 : lerp(0.62, 0.03, Math.pow((v - 0.55) / 0.45, 1.35)));
    const Y = (v: number): number => bot - v * (bot - top);
    ctx.fillStyle = mixHex(sp.leafDark, 0x000000, 0.3, 0, rng);
    ctx.beginPath();
    ctx.moveTo(cx, bot);
    for (let i = 0; i <= 30; i++) ctx.lineTo(cx - half(i / 30) * 0.8, Y(i / 30));
    for (let i = 30; i >= 0; i--) ctx.lineTo(cx + half(i / 30) * 0.8, Y(i / 30));
    ctx.closePath();
    ctx.fill();
    ctx.lineCap = 'round';
    const twig = (x0: number, y0: number, x1: number, y1: number, v: number, dense: number): void => {
      const len = Math.hypot(x1 - x0, y1 - y0);
      const ang = Math.atan2(y1 - y0, x1 - x0);
      const steps = Math.max(4, Math.round(len / 3.2));
      for (let k = 0; k < steps; k++) {
        const q = k / steps;
        const x = x0 + (x1 - x0) * q;
        const y = y0 + (y1 - y0) * q;
        for (let n = 0; n < dense; n++) {
          const na = ang + rng.sign() * rng.range(0.45, 1.15);
          const nl = rng.range(8, 17) * (1 - 0.35 * q);
          ctx.strokeStyle = mixHex(sp.leafDark, sp.leafLight, clamp(q * 0.55 + v * 0.45 + rng.range(-0.25, 0.3), 0, 1) ** 1.2, 0.1, rng);
          ctx.lineWidth = rng.range(1.7, 2.9);
          ctx.beginPath();
          ctx.moveTo(x, y);
          ctx.lineTo(x + Math.cos(na) * nl, y + Math.sin(na) * nl);
          ctx.stroke();
        }
      }
    };
    const rows = 36;
    for (let i = 0; i < rows; i++) {
      const v = (i + rng.range(0, 0.9)) / rows;
      for (const side of [-1, 1]) {
        const v1 = Math.min(1, v + rng.range(0.1, 0.2));
        twig(cx, Y(v), cx + side * half(v1) * rng.range(0.8, 1.02), Y(v1), v, 4);
      }
    }
    twig(cx, Y(0.03), cx, Y(1), 0.7, 4);
  } else if (sp.kind === 'broadleaf') {
    // A cluster of leaves.
    for (let i = 0; i < 230; i++) {
      const a = rng.range(0, TAU);
      const r = Math.sqrt(rng.next()) * fw * 0.46;
      const x = fw / 2 + Math.cos(a) * r;
      const y = Hh / 2 + Math.sin(a) * r * (Hh / fw) * 0.96;
      const s = rng.range(9, 17);
      ctx.fillStyle = mixHex(sp.leafDark, sp.leafLight, rng.next() ** 0.8, 0.14, rng);
      ctx.globalAlpha = 1;
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(rng.range(0, TAU));
      ctx.beginPath();
      ctx.ellipse(0, 0, s, s * 0.52, 0, 0, TAU);
      ctx.fill();
      ctx.restore();
    }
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
      grd.addColorStop(0, 'rgba(0,0,0,0.34)');
      grd.addColorStop(0.5, 'rgba(255,255,220,0.14)');
      grd.addColorStop(1, 'rgba(0,0,0,0.34)');
      ctx.fillStyle = grd;
      ctx.fillRect(x, 0, fw / 18, Hh);
    }
    for (let i = 0; i < 500; i++) {
      ctx.fillStyle = 'rgba(240,235,200,0.75)';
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
