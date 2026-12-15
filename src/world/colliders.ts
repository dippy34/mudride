// Static colliders for built structures (timber, containers, buildings, logs) with a spatial hash.
import type { Surface, SurfaceMat } from './types';

export interface PushResult { nx: number; ny: number; nz: number; depth: number; mat: SurfaceMat }

export abstract class Collider {
  minX = 0; minY = 0; minZ = 0; maxX = 0; maxY = 0; maxZ = 0;
  mat: SurfaceMat = 'wood';
  /** Free-form tag used by gameplay (tasks, decor). */
  tag = '';
  /** Top surface at (x, z); returns false when outside the footprint. */
  abstract top(x: number, z: number, out: Surface): boolean;
  /** Push a sphere out of the collider. */
  abstract push(x: number, y: number, z: number, r: number, out: PushResult): boolean;
}

/** Oriented box. Axes are unit vectors: ax (length), ay (thickness / up), az (width). */
export class BoxCollider extends Collider {
  cx: number; cy: number; cz: number;
  hx: number; hy: number; hz: number;
  ax: [number, number, number];
  ay: [number, number, number];
  az: [number, number, number];
  walkable: boolean;
  constructor(c: [number, number, number], half: [number, number, number], axes: { ax: [number, number, number]; ay: [number, number, number]; az: [number, number, number] }, mat: SurfaceMat = 'wood') {
    super();
    [this.cx, this.cy, this.cz] = c;
    [this.hx, this.hy, this.hz] = half;
    this.ax = axes.ax; this.ay = axes.ay; this.az = axes.az;
    this.mat = mat;
    this.walkable = this.ay[1] > 0.3;
    // AABB
    const ex = Math.abs(this.ax[0]) * this.hx + Math.abs(this.ay[0]) * this.hy + Math.abs(this.az[0]) * this.hz;
    const ey = Math.abs(this.ax[1]) * this.hx + Math.abs(this.ay[1]) * this.hy + Math.abs(this.az[1]) * this.hz;
    const ez = Math.abs(this.ax[2]) * this.hx + Math.abs(this.ay[2]) * this.hy + Math.abs(this.az[2]) * this.hz;
    this.minX = this.cx - ex; this.maxX = this.cx + ex;
    this.minY = this.cy - ey; this.maxY = this.cy + ey;
    this.minZ = this.cz - ez; this.maxZ = this.cz + ez;
  }

  /** Axis-aligned-in-yaw box: centre, size (x = length along yaw dir, y = height, z = width). */
  static yawBox(cx: number, cy: number, cz: number, len: number, height: number, width: number, yaw: number, mat: SurfaceMat = 'wood') {
    const s = Math.sin(yaw), c = Math.cos(yaw);
    // right-handed frame: ax = forward (sin, 0, cos), ay = up, az = right (-cos, 0, sin)
    return new BoxCollider([cx, cy, cz], [len / 2, height / 2, width / 2], { ax: [s, 0, c], ay: [0, 1, 0], az: [-c, 0, s] }, mat);
  }

  /** A plank/deck from point a to point b (top surface centre line), with width, thickness and bank (roll, radians). */
  static plank(a: number[], b: number[], width: number, thick: number, bank = 0, mat: SurfaceMat = 'wood') {
    let dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2];
    const len = Math.hypot(dx, dy, dz) || 1e-3;
    dx /= len; dy /= len; dz /= len;
    // horizontal right vector (right-handed frame: ax = forward, ay = up, az = right; ay = az x ax)
    let rx = -dz, rz = dx;
    const rl = Math.hypot(rx, rz) || 1;
    rx /= rl; rz /= rl;
    let az: [number, number, number] = [rx, 0, rz];
    const ax: [number, number, number] = [dx, dy, dz];
    let ay: [number, number, number] = [az[1] * ax[2] - az[2] * ax[1], az[2] * ax[0] - az[0] * ax[2], az[0] * ax[1] - az[1] * ax[0]];
    if (bank !== 0) {
      // rotate ay and az around ax by bank
      const cb = Math.cos(bank), sb = Math.sin(bank);
      const ny: [number, number, number] = [ay[0] * cb + az[0] * sb, ay[1] * cb + az[1] * sb, ay[2] * cb + az[2] * sb];
      const nz: [number, number, number] = [az[0] * cb - ay[0] * sb, az[1] * cb - ay[1] * sb, az[2] * cb - ay[2] * sb];
      ay = ny; az = nz;
    }
    const mx = (a[0] + b[0]) / 2 - ay[0] * thick / 2;
    const my = (a[1] + b[1]) / 2 - ay[1] * thick / 2;
    const mz = (a[2] + b[2]) / 2 - ay[2] * thick / 2;
    return new BoxCollider([mx, my, mz], [len / 2, thick / 2, width / 2], { ax, ay, az }, mat);
  }

  top(x: number, z: number, out: Surface): boolean {
    if (!this.walkable) return false;
    const ay = this.ay;
    const tx = this.cx + ay[0] * this.hy, ty = this.cy + ay[1] * this.hy, tz = this.cz + ay[2] * this.hy;
    const y = ty - (ay[0] * (x - tx) + ay[2] * (z - tz)) / ay[1];
    const rx = x - this.cx, ry = y - this.cy, rz = z - this.cz;
    const lx = rx * this.ax[0] + ry * this.ax[1] + rz * this.ax[2];
    if (lx < -this.hx || lx > this.hx) return false;
    const lz = rx * this.az[0] + ry * this.az[1] + rz * this.az[2];
    if (lz < -this.hz || lz > this.hz) return false;
    out.h = y; out.nx = ay[0]; out.ny = ay[1]; out.nz = ay[2]; out.mat = this.mat;
    return true;
  }

  push(x: number, y: number, z: number, r: number, out: PushResult): boolean {
    const rx = x - this.cx, ry = y - this.cy, rz = z - this.cz;
    const l0 = rx * this.ax[0] + ry * this.ax[1] + rz * this.ax[2];
    const l1 = rx * this.ay[0] + ry * this.ay[1] + rz * this.ay[2];
    const l2 = rx * this.az[0] + ry * this.az[1] + rz * this.az[2];
    const q0 = Math.max(-this.hx, Math.min(this.hx, l0));
    const q1 = Math.max(-this.hy, Math.min(this.hy, l1));
    const q2 = Math.max(-this.hz, Math.min(this.hz, l2));
    let d0 = l0 - q0, d1 = l1 - q1, d2 = l2 - q2;
    const dist2 = d0 * d0 + d1 * d1 + d2 * d2;
    if (dist2 > r * r) return false;
    let dist = Math.sqrt(dist2);
    if (dist < 1e-5) {
      // centre inside: push along axis of least penetration
      const p0 = this.hx - Math.abs(l0), p1 = this.hy - Math.abs(l1), p2 = this.hz - Math.abs(l2);
      d0 = d1 = d2 = 0;
      if (p0 <= p1 && p0 <= p2) { d0 = Math.sign(l0) || 1; dist = -p0; }
      else if (p1 <= p2) { d1 = Math.sign(l1) || 1; dist = -p1; }
      else { d2 = Math.sign(l2) || 1; dist = -p2; }
      out.nx = this.ax[0] * d0 + this.ay[0] * d1 + this.az[0] * d2;
      out.ny = this.ax[1] * d0 + this.ay[1] * d1 + this.az[1] * d2;
      out.nz = this.ax[2] * d0 + this.ay[2] * d1 + this.az[2] * d2;
      out.depth = r - dist;
      out.mat = this.mat;
      return true;
    }
    const inv = 1 / dist;
    d0 *= inv; d1 *= inv; d2 *= inv;
    out.nx = this.ax[0] * d0 + this.ay[0] * d1 + this.az[0] * d2;
    out.ny = this.ax[1] * d0 + this.ay[1] * d1 + this.az[1] * d2;
    out.nz = this.ax[2] * d0 + this.ay[2] * d1 + this.az[2] * d2;
    out.depth = r - dist;
    out.mat = this.mat;
    return true;
  }
}

/**
 * Ramp with a curved top profile along its length (kickers, quarter pipes, wedges).
 * Frame: origin at the start of the ramp on the ground, yaw sets the riding direction.
 */
export class RampCollider extends Collider {
  ox: number; oy: number; oz: number;
  fx: number; fz: number; // forward unit (horizontal)
  len: number; hw: number;
  profile: (u: number) => number; // height above oy at distance u along
  slope: (u: number) => number;
  backDrop: boolean;
  constructor(ox: number, oy: number, oz: number, yaw: number, len: number, width: number, profile: (u: number) => number, mat: SurfaceMat = 'wood', backDrop = true) {
    super();
    this.ox = ox; this.oy = oy; this.oz = oz;
    this.fx = Math.sin(yaw); this.fz = Math.cos(yaw);
    this.len = len; this.hw = width / 2;
    this.profile = profile;
    const e = 0.01;
    this.slope = (u: number) => (profile(Math.min(len, u + e)) - profile(Math.max(0, u - e))) / (Math.min(len, u + e) - Math.max(0, u - e));
    this.mat = mat;
    this.backDrop = backDrop;
    let maxH = 0;
    for (let i = 0; i <= 20; i++) maxH = Math.max(maxH, profile((len * i) / 20));
    const pts = [[0, -this.hw], [0, this.hw], [len, -this.hw], [len, this.hw]].map(([u, w]) => [ox + this.fx * u + this.fz * w, oz + this.fz * u - this.fx * w]);
    this.minX = Math.min(...pts.map((p) => p[0])); this.maxX = Math.max(...pts.map((p) => p[0]));
    this.minZ = Math.min(...pts.map((p) => p[1])); this.maxZ = Math.max(...pts.map((p) => p[1]));
    this.minY = oy - 0.5; this.maxY = oy + maxH;
  }
  local(x: number, z: number) {
    const rx = x - this.ox, rz = z - this.oz;
    return { u: rx * this.fx + rz * this.fz, w: rx * this.fz - rz * this.fx };
  }
  top(x: number, z: number, out: Surface): boolean {
    const { u, w } = this.local(x, z);
    if (u < 0 || u > this.len || w < -this.hw || w > this.hw) return false;
    const h = this.profile(u);
    const s = this.slope(u);
    // normal in local (u, y): (-s, 1) normalised; convert u to world
    const inv = 1 / Math.sqrt(1 + s * s);
    out.h = this.oy + h; out.nx = -s * this.fx * inv; out.ny = inv; out.nz = -s * this.fz * inv; out.mat = this.mat;
    return true;
  }
  push(x: number, y: number, z: number, r: number, out: PushResult): boolean {
    const { u, w } = this.local(x, z);
    if (u < -r || u > this.len + r || w < -this.hw - r || w > this.hw + r) return false;
    const uc = Math.max(0, Math.min(this.len, u));
    const h = this.oy + this.profile(uc);
    if (y - r > h || y + r < this.oy - 0.3) return false;
    // inside footprint and below the top surface: side or back face contact
    const dSide = this.hw - Math.abs(w);
    const dBack = this.len - u;
    if (y > h - 0.05 && u >= 0 && u <= this.len && Math.abs(w) <= this.hw) return false; // on top: handled by ground contact
    if (dBack < dSide && this.backDrop && u > this.len * 0.5) {
      const pen = r - (u - this.len);
      if (pen <= 0) return false;
      out.nx = this.fx; out.ny = 0; out.nz = this.fz; out.depth = Math.min(pen, r); out.mat = this.mat;
      return true;
    }
    const sideSign = Math.sign(w) || 1;
    const pen = r - (Math.abs(w) - this.hw);
    if (pen <= 0) return false;
    // side normal = left vector * sign
    out.nx = this.fz * sideSign; out.ny = 0; out.nz = -this.fx * sideSign; out.depth = Math.min(pen, r); out.mat = this.mat;
    return true;
  }
}

/** Horizontal cylinder (log) from a to b. */
export class LogCollider extends Collider {
  ax: number; ay: number; az: number; bx: number; by: number; bz: number; r: number;
  constructor(a: number[], b: number[], r: number, mat: SurfaceMat = 'wood') {
    super();
    [this.ax, this.ay, this.az] = a;
    [this.bx, this.by, this.bz] = b;
    this.r = r;
    this.mat = mat;
    this.minX = Math.min(a[0], b[0]) - r; this.maxX = Math.max(a[0], b[0]) + r;
    this.minY = Math.min(a[1], b[1]) - r; this.maxY = Math.max(a[1], b[1]) + r;
    this.minZ = Math.min(a[2], b[2]) - r; this.maxZ = Math.max(a[2], b[2]) + r;
  }
  top(x: number, z: number, out: Surface): boolean {
    const dx = this.bx - this.ax, dz = this.bz - this.az;
    const L2 = dx * dx + dz * dz;
    const t = Math.max(0, Math.min(1, ((x - this.ax) * dx + (z - this.az) * dz) / L2));
    const px = this.ax + dx * t, pz = this.az + dz * t;
    const py = this.ay + (this.by - this.ay) * t;
    const ox = x - px, oz = z - pz;
    const u2 = ox * ox + oz * oz;
    if (u2 >= this.r * this.r) return false;
    const hy = Math.sqrt(this.r * this.r - u2);
    out.h = py + hy;
    out.nx = ox / this.r; out.ny = hy / this.r; out.nz = oz / this.r; out.mat = this.mat;
    return true;
  }
  push(x: number, y: number, z: number, r: number, out: PushResult): boolean {
    const dx = this.bx - this.ax, dy = this.by - this.ay, dz = this.bz - this.az;
    const L2 = dx * dx + dy * dy + dz * dz;
    const t = Math.max(0, Math.min(1, ((x - this.ax) * dx + (y - this.ay) * dy + (z - this.az) * dz) / L2));
    const px = this.ax + dx * t, py = this.ay + dy * t, pz = this.az + dz * t;
    const ox = x - px, oy = y - py, oz = z - pz;
    const d = Math.hypot(ox, oy, oz);
    const R = r + this.r;
    if (d >= R || d < 1e-5) return false;
    if (oy > this.r * 0.7) return false; // riding over the top
    out.nx = ox / d; out.ny = oy / d; out.nz = oz / d; out.depth = R - d; out.mat = this.mat;
    return true;
  }
}

export class ColliderSet {
  list: Collider[] = [];
  private grid = new Map<number, Collider[]>();
  private cell = 8;
  private key(ix: number, iz: number) { return (ix + 8192) * 16384 + (iz + 8192); }
  add<T extends Collider>(c: T): T {
    this.list.push(c);
    const c0x = Math.floor(c.minX / this.cell), c1x = Math.floor(c.maxX / this.cell);
    const c0z = Math.floor(c.minZ / this.cell), c1z = Math.floor(c.maxZ / this.cell);
    for (let ix = c0x; ix <= c1x; ix++) for (let iz = c0z; iz <= c1z; iz++) {
      const k = this.key(ix, iz);
      let arr = this.grid.get(k);
      if (!arr) this.grid.set(k, (arr = []));
      arr.push(c);
    }
    return c;
  }
  near(x: number, z: number): Collider[] | undefined {
    return this.grid.get(this.key(Math.floor(x / this.cell), Math.floor(z / this.cell)));
  }
  private tmp: Surface = { h: 0, nx: 0, ny: 1, nz: 0, mat: 'wood', vx: 0, vy: 0, vz: 0 };
  /** Highest collider top at (x, z) that lies below yMax. Updates out if higher than out.h. */
  surfaceBelow(x: number, z: number, yMax: number, out: Surface): boolean {
    const arr = this.near(x, z);
    if (!arr) return false;
    let hit = false;
    const t = this.tmp;
    for (const c of arr) {
      if (x < c.minX || x > c.maxX || z < c.minZ || z > c.maxZ) continue;
      if (c.minY > yMax) continue;
      if (c.top(x, z, t) && t.h <= yMax && t.h > out.h) {
        out.h = t.h; out.nx = t.nx; out.ny = t.ny; out.nz = t.nz; out.mat = t.mat; out.vx = 0; out.vy = 0; out.vz = 0;
        hit = true;
      }
    }
    return hit;
  }
  private pr: PushResult = { nx: 0, ny: 0, nz: 0, depth: 0, mat: 'wood' };
  /** Deepest sphere penetration against colliders. */
  pushSphere(x: number, y: number, z: number, r: number, out: PushResult): boolean {
    const arr = this.near(x, z);
    if (!arr) return false;
    let hit = false;
    out.depth = 0;
    for (const c of arr) {
      if (x + r < c.minX || x - r > c.maxX || z + r < c.minZ || z - r > c.maxZ || y + r < c.minY || y - r > c.maxY) continue;
      if (c.push(x, y, z, r, this.pr) && this.pr.depth > out.depth) {
        out.nx = this.pr.nx; out.ny = this.pr.ny; out.nz = this.pr.nz; out.depth = this.pr.depth; out.mat = this.pr.mat;
        hit = true;
      }
    }
    return hit;
  }
}
