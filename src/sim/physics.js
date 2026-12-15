// ---------------------------------------------------------------------------
// MUDRIDE — 2D rigid-body + verlet ragdoll primitives
// Everything here is written for a side-view vehicle sim: a handful of bodies,
// analytic heightfield contacts, and a small position-based ragdoll solver.
// ---------------------------------------------------------------------------
import { clamp, rotate, sq } from '../core/math.js';

export class Body {
  constructor(mass, inertia) {
    this.x = 0; this.y = 0;
    this.vx = 0; this.vy = 0;
    this.a = 0; this.av = 0;
    this.m = mass; this.im = mass > 0 ? 1 / mass : 0;
    this.I = inertia; this.iI = inertia > 0 ? 1 / inertia : 0;
    this.fx = 0; this.fy = 0; this.torque = 0;
  }
  setMass(m, I) {
    this.m = m; this.im = m > 0 ? 1 / m : 0;
    this.I = I; this.iI = I > 0 ? 1 / I : 0;
  }
  // world point from local offset
  toWorld(lx, ly) {
    const c = Math.cos(this.a), s = Math.sin(this.a);
    return [this.x + lx * c - ly * s, this.y + lx * s + ly * c];
  }
  toLocal(wx, wy) {
    const c = Math.cos(-this.a), s = Math.sin(-this.a);
    const dx = wx - this.x, dy = wy - this.y;
    return [dx * c - dy * s, dx * s + dy * c];
  }
  dir(lx, ly) {
    const c = Math.cos(this.a), s = Math.sin(this.a);
    return [lx * c - ly * s, lx * s + ly * c];
  }
  // velocity of a world point
  pointVel(wx, wy) {
    const rx = wx - this.x, ry = wy - this.y;
    return [this.vx - this.av * ry, this.vy + this.av * rx];
  }
  addForce(fx, fy) { this.fx += fx; this.fy += fy; }
  addForceAt(fx, fy, wx, wy) {
    this.fx += fx; this.fy += fy;
    this.torque += (wx - this.x) * fy - (wy - this.y) * fx;
  }
  addImpulseAt(ix, iy, wx, wy) {
    this.vx += ix * this.im; this.vy += iy * this.im;
    this.av += ((wx - this.x) * iy - (wy - this.y) * ix) * this.iI;
  }
  integrate(dt, gravity) {
    this.vx += (this.fx * this.im) * dt;
    this.vy += (this.fy * this.im + gravity) * dt;
    this.av += (this.torque * this.iI) * dt;
    this.x += this.vx * dt;
    this.y += this.vy * dt;
    this.a += this.av * dt;
    this.fx = 0; this.fy = 0; this.torque = 0;
  }
  clearForces() { this.fx = 0; this.fy = 0; this.torque = 0; }
  get speed() { return Math.hypot(this.vx, this.vy); }
}

// --- verlet point ragdoll ---------------------------------------------------
// Used for the rider on crash: fast, stable, and looks convincingly floppy.
export class Ragdoll {
  constructor() {
    this.pts = [];   // {x,y,px,py,m,r,pin,fric}
    this.links = []; // {a,b,len,stiff,break}
    this.angles = []; // {a,b,c,min,max,stiff} soft joint limits
    this.active = false;
  }
  point(x, y, r = 0.08, m = 1) {
    this.pts.push({ x, y, px: x, py: y, r, m, im: 1 / m, pin: false, grounded: 0, nx: 0, ny: 1 });
    return this.pts.length - 1;
  }
  link(a, b, stiff = 1, lenOverride) {
    const pa = this.pts[a], pb = this.pts[b];
    const len = lenOverride !== undefined ? lenOverride : Math.hypot(pb.x - pa.x, pb.y - pa.y);
    this.links.push({ a, b, len, stiff });
    return this.links.length - 1;
  }
  angleLimit(a, b, c, min, max, stiff = 0.35) {
    this.angles.push({ a, b, c, min, max, stiff });
  }
  setVel(vx, vy, spread = 0) {
    for (const p of this.pts) {
      p.px = p.x - (vx + (Math.random() - 0.5) * spread) * (1 / 120);
      p.py = p.y - (vy + (Math.random() - 0.5) * spread) * (1 / 120);
    }
  }
  step(dt, gravity, terrain, drag = 0.015) {
    const d = 1 - drag;
    for (const p of this.pts) {
      if (p.pin) { p.px = p.x; p.py = p.y; continue; }
      const vx = (p.x - p.px) * d, vy = (p.y - p.py) * d;
      p.px = p.x; p.py = p.y;
      p.x += vx + 0;
      p.y += vy + gravity * dt * dt;
      p.grounded *= 0.85;
    }
    const iters = 6;
    for (let k = 0; k < iters; k++) {
      for (const l of this.links) {
        const pa = this.pts[l.a], pb = this.pts[l.b];
        let dx = pb.x - pa.x, dy = pb.y - pa.y;
        let dl = Math.hypot(dx, dy);
        if (dl < 1e-6) dl = 1e-6;
        const diff = ((dl - l.len) / dl) * l.stiff * 0.5;
        const ox = dx * diff, oy = dy * diff;
        const wa = pa.pin ? 0 : 1, wb = pb.pin ? 0 : 1;
        const tw = wa + wb || 1;
        pa.x += ox * (wa * 2 / tw); pa.y += oy * (wa * 2 / tw);
        pb.x -= ox * (wb * 2 / tw); pb.y -= oy * (wb * 2 / tw);
      }
      for (const j of this.angles) {
        const A = this.pts[j.a], B = this.pts[j.b], C = this.pts[j.c];
        const a1 = Math.atan2(A.y - B.y, A.x - B.x);
        const a2 = Math.atan2(C.y - B.y, C.x - B.x);
        let diff = a2 - a1;
        while (diff > Math.PI) diff -= Math.PI * 2;
        while (diff < -Math.PI) diff += Math.PI * 2;
        let corr = 0;
        if (diff < j.min) corr = j.min - diff;
        else if (diff > j.max) corr = j.max - diff;
        if (corr !== 0) {
          const ang = a2 + corr * j.stiff;
          const r = Math.hypot(C.x - B.x, C.y - B.y);
          const tx = B.x + Math.cos(ang) * r, ty = B.y + Math.sin(ang) * r;
          C.x += (tx - C.x) * 0.5; C.y += (ty - C.y) * 0.5;
        }
      }
      if (terrain) {
        for (const p of this.pts) {
          if (p.pin) continue;
          const h = terrain.heightAt(p.x);
          if (p.y - p.r < h) {
            const n = terrain.normalAt(p.x);
            const pen = h - (p.y - p.r);
            p.x += n[0] * pen; p.y += n[1] * pen;
            // friction against surface
            const vx = p.x - p.px, vy = p.y - p.py;
            const tn = vx * n[0] + vy * n[1];
            const tx = vx - n[0] * tn, ty = vy - n[1] * tn;
            const f = 0.55;
            p.px += tx * f; p.py += ty * f;
            p.grounded = 1; p.nx = n[0]; p.ny = n[1];
          }
        }
      }
    }
  }
  center() {
    let x = 0, y = 0;
    for (const p of this.pts) { x += p.x; y += p.y; }
    return [x / this.pts.length, y / this.pts.length];
  }
  velocity() {
    let x = 0, y = 0;
    for (const p of this.pts) { x += p.x - p.px; y += p.y - p.py; }
    return [x / this.pts.length * 120, y / this.pts.length * 120];
  }
  settled() {
    const [vx, vy] = this.velocity();
    return Math.hypot(vx, vy) < 0.35;
  }
}

// --- contact resolution helper ---------------------------------------------
// Circle (wheel) vs heightfield: sample a fan of points along the footprint,
// take the deepest penetration and an area-averaged normal. Much steadier than
// a single sample on sharp ledges and stair steps.
export function wheelContact(terrain, cx, cy, r, samples = 7) {
  let bestPen = -Infinity, bx = 0, by = 0, nx = 0, ny = 0, hits = 0;
  let anx = 0, any = 0;
  const span = r * 0.96;
  for (let i = 0; i < samples; i++) {
    const t = samples === 1 ? 0 : (i / (samples - 1)) * 2 - 1;
    const px = cx + t * span;
    // vertical offset of the circle surface at this x
    const dy = Math.sqrt(Math.max(0, r * r - sq(t * span)));
    const surfY = cy - dy;
    const h = terrain.heightAt(px);
    const pen = h - surfY;
    if (pen > 0) {
      hits++;
      const n = terrain.normalAt(px);
      const w = 1 + pen * 6;
      anx += n[0] * w; any += n[1] * w;
    }
    if (pen > bestPen) {
      bestPen = pen; bx = px; by = h;
      const n = terrain.normalAt(px);
      nx = n[0]; ny = n[1];
    }
  }
  if (bestPen <= 0) return null;
  if (hits > 0) {
    const l = Math.hypot(anx, any) || 1;
    nx = anx / l; ny = any / l;
  }
  return { pen: bestPen, x: bx, y: by, nx, ny, hits };
}
