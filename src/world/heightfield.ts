// Regular-grid terrain heightfield with bilinear sampling plus per-sample surface masks.
export class Heightfield {
  readonly x0: number;
  readonly z0: number;
  readonly cell: number;
  readonly nx: number;
  readonly nz: number;
  readonly h: Float32Array;
  /** 0..255 amount of packed trail dirt. */
  readonly trail: Uint8Array;
  /** 0..255 exposed rock. */
  readonly rock: Uint8Array;
  /** 0..255 secondary layer: mud / snow / sand depending on biome. */
  readonly alt: Uint8Array;
  /** 0..255 "no vegetation" mask (structures, roads, water edges). */
  readonly clear: Uint8Array;

  constructor(x0: number, z0: number, width: number, depth: number, cell: number) {
    this.x0 = x0;
    this.z0 = z0;
    this.cell = cell;
    this.nx = Math.floor(width / cell) + 1;
    this.nz = Math.floor(depth / cell) + 1;
    const n = this.nx * this.nz;
    this.h = new Float32Array(n);
    this.trail = new Uint8Array(n);
    this.rock = new Uint8Array(n);
    this.alt = new Uint8Array(n);
    this.clear = new Uint8Array(n);
  }

  get width() { return (this.nx - 1) * this.cell; }
  get depth() { return (this.nz - 1) * this.cell; }
  get x1() { return this.x0 + this.width; }
  get z1() { return this.z0 + this.depth; }

  idx(i: number, j: number) { return j * this.nx + i; }

  inside(x: number, z: number, margin = 0) {
    return x >= this.x0 + margin && z >= this.z0 + margin && x <= this.x1 - margin && z <= this.z1 - margin;
  }

  /** Height at grid sample, clamped to edges. */
  at(i: number, j: number) {
    i = i < 0 ? 0 : i >= this.nx ? this.nx - 1 : i;
    j = j < 0 ? 0 : j >= this.nz ? this.nz - 1 : j;
    return this.h[j * this.nx + i];
  }

  heightAt(x: number, z: number): number {
    let fx = (x - this.x0) / this.cell;
    let fz = (z - this.z0) / this.cell;
    const maxX = this.nx - 1.0001, maxZ = this.nz - 1.0001;
    fx = fx < 0 ? 0 : fx > maxX ? maxX : fx;
    fz = fz < 0 ? 0 : fz > maxZ ? maxZ : fz;
    const i = fx | 0, j = fz | 0;
    const tx = fx - i, tz = fz - j;
    const nx = this.nx, h = this.h;
    const k = j * nx + i;
    const a = h[k], b = h[k + 1], c = h[k + nx], d = h[k + nx + 1];
    return (a + (b - a) * tx) * (1 - tz) + (c + (d - c) * tx) * tz;
  }

  /** Writes the (unnormalised then normalised) surface normal into out[0..2]. */
  normalAt(x: number, z: number, out: { x: number; y: number; z: number }) {
    const e = this.cell;
    const hl = this.heightAt(x - e, z), hr = this.heightAt(x + e, z);
    const hd = this.heightAt(x, z - e), hu = this.heightAt(x, z + e);
    const nx = hl - hr, ny = 2 * e, nz = hd - hu;
    const inv = 1 / Math.hypot(nx, ny, nz);
    out.x = nx * inv; out.y = ny * inv; out.z = nz * inv;
    return out;
  }

  /** Bilinear sample of a Uint8 mask, returning 0..1. */
  maskAt(mask: Uint8Array, x: number, z: number): number {
    let fx = (x - this.x0) / this.cell;
    let fz = (z - this.z0) / this.cell;
    const maxX = this.nx - 1.0001, maxZ = this.nz - 1.0001;
    fx = fx < 0 ? 0 : fx > maxX ? maxX : fx;
    fz = fz < 0 ? 0 : fz > maxZ ? maxZ : fz;
    const i = fx | 0, j = fz | 0;
    const tx = fx - i, tz = fz - j;
    const nx = this.nx;
    const k = j * nx + i;
    const a = mask[k], b = mask[k + 1], c = mask[k + nx], d = mask[k + nx + 1];
    return ((a + (b - a) * tx) * (1 - tz) + (c + (d - c) * tx) * tz) / 255;
  }

  /** Slope (0 = flat, 1 = 45 degrees) at a sample. */
  slopeAt(x: number, z: number) {
    const e = this.cell;
    const dx = (this.heightAt(x + e, z) - this.heightAt(x - e, z)) / (2 * e);
    const dz = (this.heightAt(x, z + e) - this.heightAt(x, z - e)) / (2 * e);
    return Math.hypot(dx, dz);
  }
}
