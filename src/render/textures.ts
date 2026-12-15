// Procedural tiling textures generated on the CPU at start-up. No image assets are shipped.
import * as THREE from 'three';
import { Rng } from '../core/math';

function lattice(size: number, seed: number): Float32Array {
  const rng = new Rng(seed);
  const a = new Float32Array(size * size);
  for (let i = 0; i < a.length; i++) a[i] = rng.next();
  return a;
}

/** Tileable value noise sampled at (x, y) in lattice units with the given period. */
function tileNoise(lat: Float32Array, period: number, x: number, y: number): number {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const fx = x - xi;
  const fy = y - yi;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);
  const x0 = ((xi % period) + period) % period;
  const y0 = ((yi % period) + period) % period;
  const x1 = (x0 + 1) % period;
  const y1 = (y0 + 1) % period;
  const a = lat[y0 * period + x0];
  const b = lat[y0 * period + x1];
  const c = lat[y1 * period + x0];
  const d = lat[y1 * period + x1];
  return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy;
}

/** Tileable fbm in 0..1; u, v in 0..1 over the whole tile. */
function tileFbm(lats: Float32Array[], basePeriod: number, u: number, v: number, octaves: number): number {
  let amp = 0.5;
  let sum = 0;
  let norm = 0;
  let period = basePeriod;
  for (let o = 0; o < octaves; o++) {
    sum += amp * tileNoise(lats[o], period, u * period, v * period);
    norm += amp;
    amp *= 0.5;
    period *= 2;
  }
  return sum / norm;
}

/** Tileable Worley noise: returns [F1, F2] distances in cell units. */
function tileWorley(px: Float32Array, py: Float32Array, cells: number, u: number, v: number, out: [number, number]): void {
  const x = u * cells;
  const y = v * cells;
  const cx = Math.floor(x);
  const cy = Math.floor(y);
  let f1 = 9;
  let f2 = 9;
  for (let oy = -1; oy <= 1; oy++) {
    for (let ox = -1; ox <= 1; ox++) {
      const ix = (((cx + ox) % cells) + cells) % cells;
      const iy = (((cy + oy) % cells) + cells) % cells;
      const k = iy * cells + ix;
      const dx = cx + ox + px[k] - x;
      const dy = cy + oy + py[k] - y;
      const d = Math.sqrt(dx * dx + dy * dy);
      if (d < f1) {
        f2 = f1;
        f1 = d;
      } else if (d < f2) f2 = d;
    }
  }
  out[0] = f1;
  out[1] = f2;
}

function finish(tex: THREE.DataTexture, aniso: number): THREE.DataTexture {
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = aniso;
  tex.colorSpace = THREE.NoColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/**
 * General purpose noise: R = soft fbm, G = pebbles (cellular), B = fine grain, A = cracks.
 */
export function makeNoiseTexture(aniso: number): THREE.DataTexture {
  const N = 256;
  const data = new Uint8Array(N * N * 4);
  const lats: Float32Array[] = [];
  for (let o = 0; o < 6; o++) lats.push(lattice(4 << o, 101 + o * 17));
  const fine: Float32Array[] = [];
  for (let o = 0; o < 3; o++) fine.push(lattice(64 << o, 501 + o * 13));
  const rng = new Rng(77);
  const cells = 14;
  const px = new Float32Array(cells * cells);
  const py = new Float32Array(cells * cells);
  for (let i = 0; i < px.length; i++) {
    px[i] = rng.next();
    py[i] = rng.next();
  }
  const cells2 = 7;
  const qx = new Float32Array(cells2 * cells2);
  const qy = new Float32Array(cells2 * cells2);
  for (let i = 0; i < qx.length; i++) {
    qx[i] = rng.next();
    qy[i] = rng.next();
  }
  const w: [number, number] = [0, 0];
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const u = x / N;
      const v = y / N;
      const i = (y * N + x) * 4;
      data[i] = Math.round(255 * tileFbm(lats, 4, u, v, 6));
      tileWorley(px, py, cells, u, v, w);
      data[i + 1] = Math.round(255 * Math.min(1, w[0] * 1.25));
      data[i + 2] = Math.round(255 * tileFbm(fine, 64, u, v, 3));
      tileWorley(qx, qy, cells2, u + 0.08 * (tileFbm(lats, 4, u + 0.3, v + 0.7, 4) - 0.5), v + 0.08 * (tileFbm(lats, 4, u + 0.9, v + 0.1, 4) - 0.5), w);
      data[i + 3] = Math.round(255 * Math.min(1, (w[1] - w[0]) * 1.6));
    }
  }
  return finish(new THREE.DataTexture(data, N, N, THREE.RGBAFormat, THREE.UnsignedByteType), aniso);
}

/**
 * Detail normals: RG = loose soil and gravel, BA = fractured rock. Encoded as 0.5 + 0.5 * n.xy.
 */
export function makeDetailTexture(aniso: number): THREE.DataTexture {
  const N = 512;
  const hA = new Float32Array(N * N);
  const hB = new Float32Array(N * N);
  const lats: Float32Array[] = [];
  for (let o = 0; o < 7; o++) lats.push(lattice(8 << o, 901 + o * 29));
  const rng = new Rng(4242);
  const cells = 26;
  const px = new Float32Array(cells * cells);
  const py = new Float32Array(cells * cells);
  for (let i = 0; i < px.length; i++) {
    px[i] = rng.next();
    py[i] = rng.next();
  }
  const cells2 = 9;
  const qx = new Float32Array(cells2 * cells2);
  const qy = new Float32Array(cells2 * cells2);
  for (let i = 0; i < qx.length; i++) {
    qx[i] = rng.next();
    qy[i] = rng.next();
  }
  const w: [number, number] = [0, 0];
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const u = x / N;
      const v = y / N;
      const k = y * N + x;
      const f = tileFbm(lats, 8, u, v, 7);
      tileWorley(px, py, cells, u, v, w);
      // Pebbles: rounded bumps sitting in soft soil.
      const pebble = Math.max(0, 1 - w[0] * 1.9);
      hA[k] = f * 0.55 + pebble * pebble * (3 - 2 * pebble) * 0.6;
      const wu = u + 0.05 * (tileFbm(lats, 8, u + 0.37, v + 0.11, 4) - 0.5);
      const wv = v + 0.05 * (tileFbm(lats, 8, u + 0.71, v + 0.53, 4) - 0.5);
      tileWorley(qx, qy, cells2, wu, wv, w);
      // Rock: plates separated by cracks, with a grainy face.
      const crack = Math.min(1, (w[1] - w[0]) * 5);
      hB[k] = crack * 0.75 + f * 0.5 + (tileNoise(lats[6], 512, u * 512, v * 512) - 0.5) * 0.08;
    }
  }
  const data = new Uint8Array(N * N * 4);
  const enc = (h: Float32Array, x: number, y: number, strength: number, o: number, i: number): void => {
    const xl = h[y * N + ((x + N - 1) % N)];
    const xr = h[y * N + ((x + 1) % N)];
    const yd = h[((y + N - 1) % N) * N + x];
    const yu = h[((y + 1) % N) * N + x];
    let nx = (xl - xr) * strength;
    let ny = (yd - yu) * strength;
    const inv = 1 / Math.sqrt(nx * nx + ny * ny + 1);
    nx *= inv;
    ny *= inv;
    data[i + o] = Math.round(255 * (0.5 + 0.5 * nx));
    data[i + o + 1] = Math.round(255 * (0.5 + 0.5 * ny));
  };
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const i = (y * N + x) * 4;
      enc(hA, x, y, 9, 0, i);
      enc(hB, x, y, 7, 2, i);
    }
  }
  return finish(new THREE.DataTexture(data, N, N, THREE.RGBAFormat, THREE.UnsignedByteType), aniso);
}

/** Canvas helper for painted textures (foliage cards, banners, decals). */
export function makeCanvas(w: number, h: number): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;
  return { canvas, ctx };
}

export function canvasTexture(canvas: HTMLCanvasElement, aniso: number, srgb = true): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.anisotropy = aniso;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}
