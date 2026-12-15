// Bike + rider rigid-body physics: raycast-circle wheels with suspension, tyre friction impulses,
// kinematic lean on the ground, rider weight shift, pop / bunny hop, pumping and air tricks.
import { Matrix4, Quaternion, Vector3 } from 'three';
import type { RideInput } from '../core/input';
import { clamp, smoothstep, approach, wrapAngle, DEG } from '../core/math';
import type { World } from '../world/world';
import { SURFACES, makeSurface, type SurfaceMat } from '../world/types';
import type { BikeSpec } from './specs';

export type CrashReason = 'landing' | 'sideways' | 'head' | 'wall' | 'loop' | 'trick' | 'flat' | 'water' | 'bounds' | 'otb';

export type PhysEvent =
  | { t: 'takeoff'; speed: number; lip: number; vy: number }
  | { t: 'pop'; bunny: boolean; height: number }
  | { t: 'land'; info: LandingInfo }
  | { t: 'crash'; reason: CrashReason; speed: number }
  | { t: 'impact'; strength: number; mat: SurfaceMat; front: boolean }
  | { t: 'manual'; time: number; front: boolean }
  | { t: 'barspinStart' };

export interface LandingInfo {
  air: number;
  impact: number;
  pitchErr: number; // deg, + = rear first
  yawErr: number; // deg
  heavy: boolean;
  sketchy: boolean;
  flip: number; // rad accumulated (+ = backflip direction / nose up)
  spin: number; // rad accumulated (+ = left / counter-clockwise from above)
  whip: number; // max whip rad
  nh: number; // no hander seconds
  sm: number; // superman seconds
  barspins: number;
  perfectPop: boolean;
  popped: boolean;
  takeoffSpeed: number;
  distance: number; // horizontal distance flown
  height: number; // max height above takeoff
  x: number; y: number; z: number;
  mat: SurfaceMat;
  launchTag: string;
}

const UP = new Vector3(0, 1, 0);
const G = 9.81;

export class Wheel {
  contact = false;
  comp = 0;
  compVel = 0;
  force = 0;
  center = new Vector3();
  point = new Vector3();
  normal = new Vector3(0, 1, 0);
  surfNormal = new Vector3(0, 1, 0);
  mat: SurfaceMat = 'dirt';
  spin = 0;
  omega = 0;
  slip = 0;
  skid = 0;
  hp = new Vector3();
  travel = 0.15;
  k = 10000;
  lastContact = -10;
  tag = '';
  constructor(public front: boolean) {}
}

const _v1 = new Vector3(), _v2 = new Vector3(), _v3 = new Vector3(), _v4 = new Vector3(), _v5 = new Vector3();
const _v6 = new Vector3(), _v7 = new Vector3(), _v8 = new Vector3();
const _q1 = new Quaternion();
const _m4 = new Matrix4();
const _surf = makeSurface();

export class BikePhysics {
  spec: BikeSpec;
  world: World;
  pos = new Vector3();
  vel = new Vector3();
  q = new Quaternion();
  w = new Vector3();
  steer = 0;
  /** sideways sliding amount (for skid sounds / dust) */
  slide = 0;
  slideVel = 0;
  lastLandSlope = 0;
  lean = 0;
  wheels: [Wheel, Wheel] = [new Wheel(true), new Wheel(false)];
  grounded = false;
  both = false;
  airTime = 0;
  groundTime = 0;
  time = 0;
  // frame vectors (updated each step)
  f = new Vector3(0, 0, 1);
  u = new Vector3(0, 1, 0);
  l = new Vector3(1, 0, 0);
  // rider
  comShift = 0;
  preload = 0;
  popHeld = false;
  popHeldTime = 0;
  lastPopTime = -10;
  takeoffTime = -10;
  crankAngle = 0;
  pedalling = 0;
  crouch = 0; // 0..1 visual crouch from landings / preload
  legComp = 0; // compression beyond suspension travel (rider legs)
  whip = 0;
  maxWhip = 0;
  nh = 0; // no-hander blend 0..1
  sm = 0; // superman blend 0..1
  nhTime = 0;
  smTime = 0;
  barspin = 0; // remaining barspin angle to rotate
  barAngle = 0; // visual bar angle
  barspins = 0;
  armedNH = true;
  armedSM = true;
  armedFlip = true;
  armedSpin = true;
  airFlip = 0;
  airSpin = 0;
  takeoffSpeed = 0;
  takeoffPos = new Vector3();
  maxAirY = 0;
  popped = false;
  perfectPop = false;
  launchTag = '';
  manualTime = 0;
  stoppieTime = 0;
  crashed = false;
  crashReason: CrashReason | null = null;
  events: PhysEvent[] = [];
  speed = 0;
  forwardSpeed = 0;
  stoppedTime = 0;
  /** assist: 0..1 automatic air levelling strength multiplier */
  airAssist = 0.5;
  invertSpinAssist = false;
  inertia = new Vector3(22, 20, 9); // pitch(about left), yaw, roll
  private hpBase: [Vector3, Vector3] = [new Vector3(), new Vector3()];
  private sag = 0.25;
  private lastTakeoffVy = 0;
  private wasGrounded = false;

  constructor(world: World, spec: BikeSpec) {
    this.world = world;
    this.spec = spec;
    this.setSpec(spec);
  }

  setSpec(spec: BikeSpec) {
    this.spec = spec;
    const R = spec.wheelR;
    const bR = spec.comFrac * spec.wheelbase;
    const bF = spec.wheelbase - bR;
    const [wf, wr] = this.wheels;
    wf.travel = spec.travelF; wr.travel = Math.max(0.04, spec.travelR);
    wf.k = spec.springF; wr.k = spec.travelR < 0.02 ? spec.springR : spec.springR;
    // axle height relative to COM at static sag
    const axleY = -(spec.comHeight - R);
    for (const [i, wh] of this.wheels.entries()) {
      const sagComp = wh.travel * this.sag;
      const z = i === 0 ? bF : -bR;
      this.hpBase[i].set(0, axleY + (wh.travel - sagComp), z);
    }
  }

  /** Place the bike at a position with yaw, sitting on the ground. */
  reset(x: number, y: number, z: number, yaw: number, speed = 0) {
    const s = this.spec;
    this.q.setFromAxisAngle(UP, yaw);
    // pitch to ground slope along heading
    const fx = Math.sin(yaw), fz = Math.cos(yaw);
    const hb = this.world.surfaceAt(x - fx * 0.6, z - fz * 0.6, y + 2, _surf).h;
    const hf = this.world.surfaceAt(x + fx * 0.6, z + fz * 0.6, y + 2, _surf).h;
    const pitch = Math.atan2(hf - hb, 1.2);
    _q1.setFromAxisAngle(_v1.set(1, 0, 0), -pitch);
    this.q.multiply(_q1);
    const g = this.world.surfaceAt(x, z, y + 2, _surf).h;
    this.pos.set(x, g + s.comHeight - s.wheelR * 0.05, z);
    this.vel.set(fx * speed, 0, fz * speed);
    this.w.set(0, 0, 0);
    this.steer = 0; this.lean = 0;
    this.crashed = false; this.crashReason = null;
    for (const wh of this.wheels) { wh.comp = wh.travel * this.sag; wh.compVel = 0; wh.contact = true; wh.omega = speed / s.wheelR; }
    this.airTime = 0; this.groundTime = 1; this.grounded = true; this.wasGrounded = true;
    this.whip = 0; this.nh = 0; this.sm = 0; this.barspin = 0; this.barAngle = 0;
    this.preload = 0; this.popHeld = false; this.legComp = 0;
    this.events.length = 0;
    this.updateFrame();
  }

  get yaw() { return Math.atan2(this.f.x, this.f.z); }
  get pitch() { return Math.asin(clamp(this.f.y, -1, 1)); }

  private updateFrame() {
    const f = this.f.set(0, 0, 1).applyQuaternion(this.q);
    const ub = _v1.set(0, 1, 0).applyQuaternion(this.q);
    if (ub.dot(UP) > 0.15 && Math.abs(f.y) < 0.97) {
      this.u.copy(UP).addScaledVector(f, -f.y).normalize();
    } else {
      this.u.copy(ub).addScaledVector(f, -ub.dot(f)).normalize();
    }
    this.l.crossVectors(this.u, f).normalize();
  }

  private applyInvInertia(v: Vector3, out: Vector3, ground: boolean) {
    const a = v.dot(this.l) / this.inertia.x;
    const b = v.dot(this.u) / this.inertia.y;
    const c = ground ? 0 : v.dot(this.f) / this.inertia.z;
    return out.copy(this.l).multiplyScalar(a).addScaledVector(this.u, b).addScaledVector(this.f, c);
  }

  private applyImpulse(J: Vector3, r: Vector3, ground: boolean) {
    this.vel.addScaledVector(J, 1 / this.spec.mass);
    _v5.crossVectors(r, J);
    this.applyInvInertia(_v5, _v5, ground);
    this.w.add(_v5);
  }

  private effMass(dir: Vector3, r: Vector3, ground: boolean) {
    _v4.crossVectors(r, dir);
    this.applyInvInertia(_v4, _v4, ground);
    _v4.cross(r);
    return 1 / this.spec.mass + dir.dot(_v4);
  }

  /** Wheel contact via a circle swept down the suspension axis against sampled ground points. */
  private contact(i: number, wh: Wheel) {
    const R = this.spec.wheelR;
    const hp = wh.hp.copy(this.hpBase[i]);
    hp.z -= this.comShift;
    // hardpoint world
    const H = _v1.copy(this.pos).addScaledVector(this.l, hp.x).addScaledVector(this.u, hp.y).addScaledVector(this.f, hp.z);
    const a = _v2.copy(this.u).negate();
    const prevExt = wh.travel - Math.min(wh.comp, wh.travel);
    const cx = H.x + a.x * prevExt, cy = H.y + a.y * prevExt, cz = H.z + a.z * prevExt;
    const yMax = cy + R * 0.7;
    let fhx = this.f.x, fhz = this.f.z;
    const fl = Math.hypot(fhx, fhz);
    if (fl < 1e-3) { fhx = 0; fhz = 1; } else { fhx /= fl; fhz /= fl; }
    let best = Infinity, gx = 0, gy = 0, gz = 0;
    let bnx = 0, bny = 1, bnz = 0;
    let bmat: SurfaceMat = 'dirt';
    for (let k = -3; k <= 3; k++) {
      const off = k * 0.3 * R;
      const x = cx + fhx * off, z = cz + fhz * off;
      const s = this.world.surfaceAt(x, z, yMax, _surf);
      const Dx = H.x - x, Dy = H.y - s.h, Dz = H.z - z;
      const ad = a.x * Dx + a.y * Dy + a.z * Dz;
      const disc = ad * ad - (Dx * Dx + Dy * Dy + Dz * Dz) + R * R;
      if (disc < 0) continue;
      const d = -ad - Math.sqrt(disc);
      if (d < -R * 0.6) continue; // ground behind the axis origin: not a valid suspension contact
      if (d < best) { best = d; gx = x; gy = s.h; gz = z; bnx = s.nx; bny = s.ny; bnz = s.nz; bmat = s.mat; }
    }
    const prevComp = wh.comp;
    if (best <= wh.travel && a.y < -0.2) {
      wh.contact = true;
      wh.comp = wh.travel - best;
      const ccx = H.x + a.x * best, ccy = H.y + a.y * best, ccz = H.z + a.z * best;
      wh.center.set(ccx, ccy, ccz);
      // normal from contact point to centre, with lateral tilt from the true surface normal
      let nx = ccx - gx, ny = ccy - gy, nz = ccz - gz;
      const nl = Math.hypot(nx, ny, nz) || 1;
      nx /= nl; ny /= nl; nz /= nl;
      const lat = bnx * this.l.x + bny * this.l.y + bnz * this.l.z;
      const nlat = nx * this.l.x + ny * this.l.y + nz * this.l.z;
      nx += this.l.x * (lat - nlat); ny += this.l.y * (lat - nlat); nz += this.l.z * (lat - nlat);
      wh.normal.set(nx, ny, nz).normalize();
      wh.surfNormal.set(bnx, bny, bnz);
      wh.point.set(gx, gy, gz);
      wh.mat = bmat;
      wh.lastContact = this.time;
    } else {
      wh.contact = false;
      wh.comp = 0;
      wh.center.set(H.x + a.x * wh.travel, H.y + a.y * wh.travel, H.z + a.z * wh.travel);
    }
    return prevComp;
  }

  step(dt: number, inp: RideInput) {
    this.events.length = 0;
    if (this.crashed) return;
    this.time += dt;
    const s = this.spec;
    const m = s.mass;
    this.updateFrame();
    const f = this.f, u = this.u, l = this.l;

    // ---------- contacts ----------
    for (let i = 0; i < 2; i++) {
      const wh = this.wheels[i];
      const prev = this.contact(i, wh);
      wh.compVel = wh.contact ? (wh.comp - prev) / dt : 0;
    }
    const [wf, wr] = this.wheels;
    const grounded = wf.contact || wr.contact;
    const both = wf.contact && wr.contact;
    this.speed = this.vel.length();
    this.forwardSpeed = this.vel.dot(f);

    // ---------- steering ----------
    const vh = Math.max(0.5, Math.abs(this.forwardSpeed));
    // available lateral acceleration from grip, helped by banking (berms) when turning into the bank
    let mu = 0.6;
    let tb = 0;
    if (grounded) {
      let nl = 0, nu = 0, cnt = 0, fr = 0;
      for (const wh of this.wheels) if (wh.contact) { nl += wh.normal.dot(l); nu += wh.normal.dot(u); fr += SURFACES[wh.mat].friction; cnt++; }
      mu = (fr / cnt) * s.grip;
      const sigma = inp.steer > 0 ? -1 : 1; // left turn = +1
      tb = clamp((sigma * nl) / Math.max(0.3, nu), -0.6, 1.6);
    }
    const tbc = Math.min(tb, 0.9 / Math.max(0.2, mu));
    const aMax = G * clamp((mu * 0.92 + tbc) / Math.max(0.15, 1 - mu * 0.92 * tbc), 0.25, 4.5);
    const kMax = Math.min(1 / 2.0, aMax / (vh * vh));
    // this.steer > 0 turns left (rotation about up); input steer +1 = right
    const targetSteer = grounded ? Math.atan(-inp.steer * kMax * s.wheelbase) : this.steer * 0.9;
    const rate = 3.2 + 3 / (1 + vh * 0.2);
    this.steer = approach(this.steer, targetSteer, rate * dt);

    // ---------- rider weight shift ----------
    const shiftTarget = grounded ? -inp.lean * 0.11 : 0;
    this.comShift = approach(this.comShift, shiftTarget, 0.6 * dt);

    // ---------- forces ----------
    const F = _v3.set(0, -m * G, 0);
    const T = _v4.set(0, 0, 0);
    let maxImpact = 0;
    for (const wh of this.wheels) {
      if (!wh.contact) { wh.force = 0; continue; }
      const c = wh.comp;
      const surf = SURFACES[wh.mat];
      let force = wh.k * c + wh.k * 9 * c * c * c / (wh.travel * wh.travel) * 0.4;
      const damp = wh.compVel > 0 ? s.dampComp * (1 + surf.soft * 2) : s.dampReb;
      force += damp * wh.compVel;
      if (c > wh.travel) {
        // rider legs absorb beyond suspension travel
        const e = c - wh.travel;
        force += 26000 * e + 2600 * Math.max(0, wh.compVel) + 120000 * Math.max(0, e - 0.32) ** 2 * 10;
      }
      force = Math.max(0, force);
      if (wh.compVel > 2.5) maxImpact = Math.max(maxImpact, wh.compVel);
      wh.force = force;
      const fv = _v5.copy(wh.normal).multiplyScalar(force);
      F.add(fv);
      const r = _v1.copy(wh.center).sub(this.pos);
      T.add(_v2.crossVectors(r, fv));
    }
    if (maxImpact > 3.2) {
      const wh = wf.compVel > wr.compVel ? wf : wr;
      this.events.push({ t: 'impact', strength: maxImpact, mat: wh.mat, front: wh.front });
    }
    // aerodynamic drag (rider tuck vs upright)
    const cd = 0.36 + (grounded ? 0 : 0.02);
    F.addScaledVector(this.vel, -cd * this.speed);

    // ---------- rider torques (pitch control) ----------
    const pitchNoseUpRate = -this.w.dot(l);
    let bodyPitch = Math.asin(clamp(f.y, -1, 1));
    if (grounded) {
      const ref = wr.contact ? wr : wf;
      const tn = _v1.copy(f).addScaledVector(ref.normal, -f.dot(ref.normal)).normalize();
      const gp = Math.asin(clamp(tn.y, -1, 1));
      const rel = bodyPitch - gp;
      let target: number | null = null;
      let gain = 1;
      if (inp.lean < -0.2 && wr.contact) {
        target = 20 * DEG * Math.min(1, (-inp.lean - 0.2) / 0.6 + 0.35);
      } else if (inp.lean > 0.2 && wf.contact && this.forwardSpeed < 11) {
        target = -14 * DEG * Math.min(1, (inp.lean - 0.2) / 0.6 + 0.35);
        gain = 0.9;
      }
      let neutral = false;
      if (target === null && Math.abs(inp.lean) <= 0.2 && ((wr.contact && !wf.contact && rel > 5 * DEG) || (wf.contact && !wr.contact && rel < -5 * DEG))) {
        // hands-off rider: shift weight to put the lifted wheel back down (no runaway wheelies/endos)
        target = 0; gain = 0.75; neutral = true;
      }
      if (target !== null) {
        // gravity feed-forward about the pivot wheel keeps the balance point steady
        let ff = 0;
        const pivot = wr.contact && !wf.contact ? wr : wf.contact && !wr.contact ? wf : target > 0 ? wr : wf;
        if (!neutral && pivot.contact && !(pivot === wr ? wf.contact : wr.contact)) {
          const cpx = pivot.center.x - pivot.normal.x * s.wheelR, cpz = pivot.center.z - pivot.normal.z * s.wheelR;
          const fl2 = Math.hypot(f.x, f.z) || 1;
          const off = ((this.pos.x - cpx) * f.x + (this.pos.z - cpz) * f.z) / fl2;
          ff = m * G * off * 0.85;
        }
        const tq = (ff + 3200 * (target - rel) - 700 * pitchNoseUpRate) * gain;
        T.addScaledVector(l, -clamp(tq, -1800, 1800));
      }
      // manual / stoppie timing
      const manual = wr.contact && !wf.contact && rel > 4 * DEG;
      const stoppie = wf.contact && !wr.contact && rel < -4 * DEG;
      if (manual) this.manualTime += dt; else if (this.manualTime > 0) { if (this.manualTime > 0.5) this.events.push({ t: 'manual', time: this.manualTime, front: false }); this.manualTime = 0; }
      if (stoppie) this.stoppieTime += dt; else if (this.stoppieTime > 0) { if (this.stoppieTime > 0.4) this.events.push({ t: 'manual', time: this.stoppieTime, front: true }); this.stoppieTime = 0; }
      // loop-out
      if (both || (wr.contact && !wf.contact)) { if (rel > 62 * DEG) return this.crash('loop'); }
      if (wf.contact && !wr.contact && rel < -58 * DEG && this.forwardSpeed > 2) return this.crash('otb');
    }

    // integrate forces -> velocities
    this.vel.addScaledVector(F, dt / m);
    this.applyInvInertia(T, _v1, grounded);
    this.w.addScaledVector(_v1, dt);

    // ---------- tyre friction impulses ----------
    const brakeIn = inp.brake;
    let pedal = inp.pedal;
    if (!grounded) pedal = 0;
    for (let iter = 0; iter < 2; iter++) {
      for (let i = 0; i < 2; i++) {
        const wh = this.wheels[i];
        if (!wh.contact) { wh.slip = 0; wh.skid = 0; continue; }
        const surf = SURFACES[wh.mat];
        const mu = surf.friction * s.grip;
        const N = wh.force * dt / 2; // split budget across two iterations
        const n = wh.normal;
        const r = _v1.copy(wh.center).addScaledVector(n, -s.wheelR).sub(this.pos);
        // wheel heading
        const hd = _v2.copy(f);
        if (wh.front && this.steer !== 0) hd.applyAxisAngle(u, this.steer);
        const tl = hd.addScaledVector(n, -hd.dot(n)).normalize();
        const lw = _v3.crossVectors(n, tl).normalize();
        const maxJ = mu * N;
        // longitudinal
        const vp2 = _v4.crossVectors(this.w, r).add(this.vel);
        const vlong = vp2.dot(tl);
        const klong = this.effMass(tl, r, true);
        let J = 0;
        if (!wh.front) {
          if (pedal > 0 && vlong > -0.5) {
            const fade = 1 - smoothstep(s.topPedal * 0.82, s.topPedal * 1.04, vlong);
            const Fd = Math.min(s.driveForce, s.power / Math.max(vlong, 1.6)) * fade * pedal;
            J += (Fd * dt) / 2;
          }
          if (brakeIn > 0 && !inp.pedal && Math.abs(vlong) < 0.6 && this.stoppedTime > 0.35) {
            if (vlong > -1.6) J -= (85 * dt) / 2; // reverse walk
          }
        }
        const brakeShare = wh.front ? 0.62 : 0.5;
        const reversing = !wh.front && this.stoppedTime > 0.35 && vlong < 0.05;
        if (brakeIn > 0 && !reversing) {
          const want = brakeIn * brakeShare * mu * (wh.force * dt / 2) * 1.15;
          const stop = Math.abs(vlong) / klong;
          wh.skid = iter === 0 ? clamp((want - stop) > 0 ? 0 : 0, 0, 1) : wh.skid;
          J -= Math.sign(vlong) * Math.min(want, stop);
          if (!wh.front && brakeIn > 0.7 && Math.abs(vlong) > 2) wh.skid = Math.min(1, Math.abs(vlong) / 8);
        } else if (iter === 0) wh.skid = 0;
        // rolling resistance
        const rr = surf.rolling * s.rollMul * (wh.force * dt / 2);
        J -= Math.sign(vlong) * Math.min(rr, Math.abs(vlong) / klong * 0.5);
        const remaining = maxJ;
        J = clamp(J, -remaining, remaining);
        this.applyImpulse(_v5.copy(tl).multiplyScalar(J), r, true);
        if (iter === 1) {
          wh.omega = wh.skid > 0.5 ? wh.omega * 0.8 : vlong / s.wheelR;
        }
      }
    }

    // ---------- lateral grip + yaw: stable kinematic bicycle model with a grip budget ----------
    this.slide = 0;
    if (grounded) {
      const nA = _v6.set(0, 0, 0);
      let Nsum = 0, muSum = 0, cnt = 0;
      for (const wh of this.wheels) if (wh.contact) { nA.add(wh.normal); Nsum += wh.force; muSum += SURFACES[wh.mat].friction; cnt++; }
      nA.normalize();
      const muG = (muSum / cnt) * s.grip;
      const hf = _v7.copy(f).addScaledVector(nA, -f.dot(nA)).normalize();
      const lat = _v8.crossVectors(nA, hf).normalize(); // left
      const vF = this.vel.dot(hf);
      let wd = (vF * Math.tan(this.steer)) / s.wheelbase;
      if (Math.abs(wd * vF) > aMax) wd = (Math.sign(wd) * aMax) / Math.max(0.5, Math.abs(vF));
      // locked rear wheel lets the tail step out: steering swings it further (skid turn)
      const rs = wr.contact ? wr.skid : 0;
      if (rs > 0.2 && Math.abs(vF) > 2) wd += -inp.steer * rs * 1.7;
      const wn = this.w.dot(nA);
      const resp = both ? 16 : 7;
      this.w.addScaledVector(nA, (wd - wn) * (1 - Math.exp(-resp * dt)));
      // remove sideways velocity within the friction budget (both tyres)
      const vl = this.vel.dot(lat);
      const budget = ((muG * Nsum * dt) / m) * (1 - 0.5 * rs);
      const dv = clamp(-vl, -budget, budget);
      this.vel.addScaledVector(lat, dv);
      this.slide = Math.max(0, Math.abs(vl) - budget * 0.5) / Math.max(1, Math.abs(vF) * 0.1 + 1);
      this.slideVel = vl;
      for (const wh of this.wheels) wh.slip = wh.contact ? clamp(Math.abs(vl) * 0.6, 0, 3) : 0;
    }

    // ---------- pumping ----------
    if (grounded && inp.pop && this.speed > 2) {
      const vdir = _v1.copy(this.vel).normalize();
      const nearest = this.world.main ? this.world.main.nearest(this.pos.x, this.pos.z, 12) : null;
      const baseDown = nearest ? -this.world.main.baseSlope(nearest.s, 4) : 0;
      const extra = -vdir.y - baseDown - 0.04;
      if (extra > 0) this.vel.addScaledVector(vdir, Math.min(extra, 0.6) * 4.2 * dt);
    }

    // ---------- pop / preload ----------
    if (inp.pop) {
      this.popHeldTime += dt;
      this.preload = Math.min(1, this.preload + dt / 0.22);
    }
    const coyote = this.time - Math.max(wf.lastContact, wr.lastContact) < 0.14;
    const inManual = grounded && wr.contact && !wf.contact && bodyPitch - this.groundPitch(wr) > 4 * DEG;
    if (inp.pop && !this.popHeld && inManual) {
      // bunny hop pops on press from a manual
      const rel = bodyPitch - this.groundPitch(wr);
      const hopV = s.popV * 1.22 * clamp(0.62 + rel / (20 * DEG) * 0.38, 0.62, 1.05);
      this.doPop(hopV, true);
      this.popHeldTime = -1; // consumed
    } else if (!inp.pop && this.popHeld) {
      if (this.popHeldTime > 0.06 && (grounded || coyote) && this.time - this.lastPopTime > 0.35) this.doPop(s.popV, false);
      this.popHeldTime = 0;
    }
    if (!inp.pop) this.preload = Math.max(0, this.preload - dt / 0.12);
    this.popHeld = inp.pop;

    // ---------- air control ----------
    if (!grounded) {
      // arm tricks once inputs are released after take-off
      if (!this.armedNH && inp.noHander === false) this.armedNH = true;
      if (!this.armedSM && inp.superman === false) this.armedSM = true;
      if (!this.armedFlip && Math.abs(inp.lean) < 0.2) this.armedFlip = true;
      if (!this.armedSpin && Math.abs(inp.spin) < 0.2) this.armedSpin = true;
      const upright = _v1.set(0, 1, 0).applyQuaternion(this.q).dot(UP) > 0.25;
      // pitch / flips
      let rateNU = pitchNoseUpRate;
      const flipping = this.armedFlip && Math.abs(inp.lean) > 0.15;
      if (flipping) {
        const target = -inp.lean * s.flipRate;
        rateNU = approach(rateNU, target, 24 * dt);
      } else {
        const full = Math.round(this.airFlip / (Math.PI * 2)) * Math.PI * 2;
        const residual = full - this.airFlip;
        if (Math.abs(this.airFlip) > 1.4 && Math.abs(residual) < 1.25) {
          // finishing a flip: gently rotate to the nearest upright, matching trajectory
          const traj = Math.atan2(this.vel.y, Math.hypot(this.vel.x, this.vel.z));
          const tgt = residual + clamp(traj * 0.7 - 0, -0.6, 0.5) * 0.5;
          rateNU = approach(rateNU, clamp(tgt * 4.5, -6, 6), 18 * dt);
        } else if (upright && Math.abs(this.airFlip) <= 1.4) {
          let traj = clamp(Math.atan2(this.vel.y, Math.hypot(this.vel.x, this.vel.z)), -45 * DEG, 35 * DEG) * 0.82;
          // blend toward the slope of the ground we are about to land on
          const vhz = Math.hypot(this.vel.x, this.vel.z);
          if (vhz > 1) {
            const dx = this.vel.x / vhz, dz = this.vel.z / vhz;
            const ahead = Math.max(0.5, vhz * 0.18);
            const gNow = this.world.surfaceAt(this.pos.x, this.pos.z, this.pos.y, _surf).h;
            const hA = this.world.surfaceAt(this.pos.x + dx * (ahead + 1.2), this.pos.z + dz * (ahead + 1.2), this.pos.y, _surf).h;
            const hB = this.world.surfaceAt(this.pos.x + dx * (ahead - 1.2), this.pos.z + dz * (ahead - 1.2), this.pos.y, _surf).h;
            const slope = Math.atan2(hA - hB, 2.4);
            const hgt = this.pos.y - gNow;
            const wgt = this.vel.y < 0 ? 1 - smoothstep(1.2, 4.0, hgt) : 0;
            traj = traj + (clamp(slope, -50 * DEG, 30 * DEG) - traj) * wgt;
          }
          const err = traj - bodyPitch;
          const assist = 2.2 + this.airAssist * 2.5;
          rateNU = approach(rateNU, clamp(err * assist, -3, 3), (9 + this.airAssist * 10) * dt);
        } else {
          rateNU *= Math.exp(-dt / 0.45);
        }
      }
      this.w.addScaledVector(l, -(rateNU - pitchNoseUpRate));
      // spins about world up
      const yawRate = this.w.dot(UP);
      let yr = yawRate;
      if (this.armedSpin && Math.abs(inp.spin) > 0.15) {
        yr = approach(yr, -inp.spin * s.spinRate, 30 * dt);
      } else {
        const vh2 = Math.hypot(this.vel.x, this.vel.z);
        if (vh2 > 2) {
          const velYaw = Math.atan2(this.vel.x, this.vel.z);
          const err = wrapAngle(velYaw - this.yaw);
          const near = Math.abs(err) < 70 * DEG;
          const big = Math.abs(this.airSpin) > 2.4;
          if (near && (big || this.airAssist > 0.4)) yr = approach(yr, clamp(err * (2 + this.airAssist * 3), -5, 5), 14 * dt);
          else yr *= Math.exp(-dt / 0.4);
        } else yr *= Math.exp(-dt / 0.4);
      }
      this.w.addScaledVector(UP, yr - yawRate);
      // roll levelling
      const rollRate = this.w.dot(f);
      this.w.addScaledVector(f, -rollRate * Math.min(1, 8 * dt));
      // whip (visual yaw/roll of bike vs body)
      const whipTarget = clamp(inp.steer, -1, 1) * 78 * DEG;
      if (Math.abs(inp.steer) > 0.1) this.whip = approach(this.whip, whipTarget, 6.5 * dt);
      else this.whip = approach(this.whip, 0, 4.2 * dt);
      this.maxWhip = Math.max(this.maxWhip, Math.abs(this.whip));
      // no hander / superman holds
      const nhOn = this.armedNH && inp.noHander && !inp.superman && this.barspin <= 0;
      const smOn = this.armedSM && inp.superman && !inp.noHander;
      this.nh = approach(this.nh, nhOn ? 1 : 0, dt / 0.2);
      this.sm = approach(this.sm, smOn ? 1 : 0, dt / 0.24);
      if (this.nh > 0.85) this.nhTime += dt;
      if (this.sm > 0.85) this.smTime += dt;
      // barspin
      if (inp.barspinTap && !s.dualCrown && this.nh < 0.3 && this.airTime > 0.08) {
        this.barspin += Math.PI * 2;
        this.events.push({ t: 'barspinStart' });
      }
    } else {
      this.whip = approach(this.whip, 0, 6 * dt);
      this.nh = approach(this.nh, 0, dt / 0.15);
      this.sm = approach(this.sm, 0, dt / 0.15);
    }
    if (this.barspin > 0) {
      const step = Math.min(this.barspin, (Math.PI * 2 / 0.4) * dt);
      this.barspin -= step;
      this.barAngle += step;
      if (this.barspin <= 0) { this.barspins++; this.barAngle = 0; }
    }

    // ---------- integrate positions ----------
    this.pos.addScaledVector(this.vel, dt);
    const wl = this.w.length();
    if (wl > 1e-6) {
      _q1.setFromAxisAngle(_v1.copy(this.w).divideScalar(wl), wl * dt);
      this.q.premultiply(_q1).normalize();
    }

    // ---------- lean (kinematic roll on the ground) ----------
    this.updateFrame();
    if (grounded) {
      const yawRate = this.w.dot(this.u);
      const v = Math.max(0, this.forwardSpeed);
      let targetLean = Math.atan((v * yawRate) / G);
      targetLean = clamp(targetLean, -55 * DEG, 55 * DEG);
      this.lean += (targetLean - this.lean) * Math.min(1, 10 * dt);
      // remove roll angular velocity
      this.w.addScaledVector(this.f, -this.w.dot(this.f));
      this.setRoll(this.lean);
    } else {
      this.lean *= Math.exp(-dt * 3);
    }

    // ---------- body collisions with structures ----------
    this.collide(dt);

    // ---------- ground state bookkeeping ----------
    if (this.speed < 0.3 && grounded) this.stoppedTime += dt; else this.stoppedTime = 0;
    for (const wh of this.wheels) { if (!wh.contact) wh.omega *= Math.exp(-dt * (inp.brake > 0.5 ? 6 : 0.15)); wh.spin += wh.omega * dt; }
    if (pedal > 0.05 && grounded) {
      this.pedalling = approach(this.pedalling, 1, dt * 5);
      this.crankAngle += (Math.max(0, this.forwardSpeed) / (s.wheelR * 2.6) + 1.5) * dt;
    } else {
      this.pedalling = approach(this.pedalling, 0, dt * 3);
      // settle cranks level
      const target = Math.round(this.crankAngle / Math.PI) * Math.PI;
      this.crankAngle += (target - this.crankAngle) * Math.min(1, dt * 4);
    }
    const legs = Math.max(0, wf.comp - wf.travel, wr.comp - wr.travel);
    this.legComp = legs;
    this.crouch = approach(this.crouch, clamp(this.preload * 0.6 + legs * 2.2, 0, 1), dt * 6);

    if (grounded) {
      if (!this.wasGrounded) this.onLand();
      this.groundTime += dt;
      this.airTime = 0;
    } else {
      if (this.wasGrounded) this.onTakeoff();
      this.airTime += dt;
      this.groundTime = 0;
      // accumulate rotations
      this.airFlip += -this.w.dot(this.l) * dt;
      this.airSpin += this.w.dot(UP) * dt;
      this.maxAirY = Math.max(this.maxAirY, this.pos.y);
    }
    this.grounded = grounded;
    this.both = both;
    this.wasGrounded = grounded;

    // ---------- failure checks ----------
    this.checkBody();
  }

  groundPitch(wh: Wheel) {
    const tn = _v5.copy(this.f).addScaledVector(wh.normal, -this.f.dot(wh.normal)).normalize();
    return Math.asin(clamp(tn.y, -1, 1));
  }

  private setRoll(roll: number) {
    const f = this.f;
    const u0 = _v1.copy(UP).addScaledVector(f, -f.y);
    if (u0.lengthSq() < 1e-4) return;
    u0.normalize();
    const l0 = _v2.crossVectors(u0, f).normalize();
    const c = Math.cos(roll), sn = Math.sin(roll);
    const up = _v3.copy(u0).multiplyScalar(c).addScaledVector(l0, sn);
    const left = _v4.crossVectors(up, f).normalize();
    _m4.makeBasis(left, up, f);
    this.q.setFromRotationMatrix(_m4);
  }

  private doPop(v: number, bunny: boolean) {
    const [wf, wr] = this.wheels;
    let nx = 0, ny = 0, nz = 0;
    for (const wh of [wf, wr]) if (wh.contact) { nx += wh.normal.x; ny += wh.normal.y; nz += wh.normal.z; }
    if (nx === 0 && ny === 0 && nz === 0) { nx = this.u.x; ny = this.u.y; nz = this.u.z; }
    const dir = _v1.set(nx, ny, nz).normalize().lerp(UP, 0.5).normalize();
    // a lip already provides most of the lift: popping off a ramp adds less than on the flat
    v *= clamp(1 - Math.max(0, this.vel.y) * 0.12, 0.6, 1);
    this.vel.addScaledVector(dir, v);
    if (bunny) {
      // level out: rear follows the front up
      const pitchRate = -this.w.dot(this.l);
      this.w.addScaledVector(this.l, pitchRate + 2.2);
    } else {
      // slight nose-up kick from a lip pop
      this.w.addScaledVector(this.l, -0.6);
    }
    this.lastPopTime = this.time;
    this.preload = 0;
    this.popped = true;
    const sinceTakeoff = this.time - this.takeoffTime;
    if (!this.wasGrounded && sinceTakeoff < 0.12 && this.lastTakeoffVy > 1.2) this.perfectPop = true;
    this.events.push({ t: 'pop', bunny, height: (v * v) / (2 * G) });
  }

  private onTakeoff() {
    this.takeoffTime = this.time;
    this.takeoffSpeed = this.speed;
    this.takeoffPos.copy(this.pos);
    this.maxAirY = this.pos.y;
    this.airFlip = 0; this.airSpin = 0; this.maxWhip = 0; this.nhTime = 0; this.smTime = 0; this.barspins = 0;
    this.armedNH = false; this.armedSM = false;
    this.armedFlip = false; this.armedSpin = false;
    const sincePop = this.time - this.lastPopTime;
    this.popped = sincePop < 0.25;
    this.lastTakeoffVy = this.vel.y;
    this.perfectPop = this.popped && sincePop < 0.09 && this.vel.y > 1.2;
    // tag of structure we launched from
    this.launchTag = '';
    const near = this.world.colliders.near(this.pos.x, this.pos.z);
    if (near) {
      for (const c of near) {
        if (c.tag && this.pos.x > c.minX - 1.5 && this.pos.x < c.maxX + 1.5 && this.pos.z > c.minZ - 1.5 && this.pos.z < c.maxZ + 1.5 && this.pos.y < c.maxY + 2.5) { this.launchTag = c.tag; break; }
      }
    }
    // the rider soaks up crest rotation with arms and legs: bleed off most of the pitch rate the
    // ground imparted at take-off (rollers and lip transitions would otherwise spin the bike)
    const nu = -this.w.dot(this.l);
    const keep = clamp(nu * (this.popped ? 0.55 : 0.3), -0.9, 1.4);
    this.w.addScaledVector(this.l, nu - keep);
    const lip = Math.atan2(this.vel.y, Math.hypot(this.vel.x, this.vel.z)) / DEG;
    this.events.push({ t: 'takeoff', speed: this.speed, lip, vy: this.vel.y });
  }

  private onLand() {
    const air = this.airTime;
    if (air < 0.12) return;
    const [wf, wr] = this.wheels;
    const ref = wr.contact ? wr : wf;
    const n = _v1.copy(ref.normal);
    if (wf.contact && wr.contact) n.add(wf.normal).normalize();
    const impact = Math.max(0, -this.vel.dot(n));
    // landing slope sampled along the heading with a wheelbase-sized baseline (robust to edges)
    let pitchErr = 0;
    {
      const fx = this.f.x, fz = this.f.z, fl = Math.hypot(fx, fz) || 1;
      const hx = fx / fl, hz = fz / fl, b = this.spec.wheelbase * 0.5;
      const yTop = this.pos.y + 0.5;
      const ha = this.world.surfaceAt(this.pos.x + hx * b, this.pos.z + hz * b, yTop, _surf).h;
      const hb = this.world.surfaceAt(this.pos.x - hx * b, this.pos.z - hz * b, yTop, _surf).h;
      const gp = Math.atan2(ha - hb, 2 * b);
      pitchErr = (this.pitch - gp) / DEG;
      this.lastLandSlope = gp;
    }
    const upDot = _v3.set(0, 1, 0).applyQuaternion(this.q).dot(n);
    const vh = Math.hypot(this.vel.x, this.vel.z);
    const velYaw = Math.atan2(this.vel.x, this.vel.z);
    // whip > 0 = bike rotated to the right (clockwise from above) => effective yaw decreases
    const yawErr = vh > 2.5 ? Math.abs(wrapAngle(velYaw - (this.yaw - this.whip))) / DEG : 0;
    const stab = this.spec.stability;
    const info: LandingInfo = {
      air, impact, pitchErr, yawErr,
      heavy: impact > 6.8 + stab * 1.5,
      sketchy: yawErr > 28 || Math.abs(pitchErr) > 30,
      flip: this.airFlip, spin: this.airSpin, whip: this.maxWhip,
      nh: this.nhTime, sm: this.smTime, barspins: this.barspins,
      perfectPop: this.perfectPop, popped: this.popped,
      takeoffSpeed: this.takeoffSpeed,
      distance: Math.hypot(this.pos.x - this.takeoffPos.x, this.pos.z - this.takeoffPos.z),
      height: this.maxAirY - this.takeoffPos.y,
      x: this.pos.x, y: this.pos.y, z: this.pos.z,
      mat: ref.mat,
      launchTag: this.launchTag,
    };
    const soft = SURFACES[ref.mat].soft >= 1;
    // whip residual becomes real yaw on landing
    if (Math.abs(this.whip) > 0.05) {
      _q1.setFromAxisAngle(UP, -this.whip * 0.85);
      this.q.premultiply(_q1);
      this.whip = 0;
    }
    if (!soft) {
      if (upDot < 0.25) return this.crash('landing');
      if (this.nh > 0.45 || this.sm > 0.45 || this.barspin > 0.4) return this.crash('trick');
      if (yawErr > 62 + stab * 8) return this.crash('sideways');
      if (pitchErr > 58 + stab * 8) return this.crash('loop');
      if (pitchErr < -(48 + stab * 8)) return this.crash('otb');
      if (impact > 11.5 + stab * 2.5) return this.crash('flat');
    }
    if (info.sketchy && !soft) {
      // scrub speed
      const loss = clamp((yawErr - 25) / 60, 0, 0.45) + clamp((Math.abs(pitchErr) - 30) / 60, 0, 0.3);
      this.vel.multiplyScalar(1 - loss);
    }
    if (soft) { this.vel.multiplyScalar(0.25); }
    this.events.push({ t: 'land', info });
  }

  private pr = { nx: 0, ny: 0, nz: 0, depth: 0, mat: 'wood' as SurfaceMat };
  private collide(dt: number) {
    const cs = this.world.colliders;
    const R = this.spec.wheelR;
    // wheels & head against structure sides
    const probes: [Vector3, number, boolean][] = [];
    const head = _v5.copy(this.pos).addScaledVector(this.u, 0.62 - this.crouch * 0.25).addScaledVector(this.f, 0.12 + this.comShift);
    probes.push([this.wheels[0].center, R * 0.92, false], [this.wheels[1].center, R * 0.92, false], [head.clone(), 0.2, true]);
    for (const [p, r, isHead] of probes) {
      if (!cs.pushSphere(p.x, p.y, p.z, r, this.pr)) continue;
      const pr = this.pr;
      if (pr.ny > 0.75 && !isHead) continue; // top surfaces are handled by wheel contact
      this.pos.x += pr.nx * pr.depth;
      this.pos.y += pr.ny * pr.depth;
      this.pos.z += pr.nz * pr.depth;
      const vn = this.vel.x * pr.nx + this.vel.y * pr.ny + this.vel.z * pr.nz;
      if (vn < 0) {
        if ((-vn > 5.2 && !isHead) || (isHead && -vn > 2.5)) return this.crash(isHead ? 'head' : 'wall');
        this.vel.x -= pr.nx * vn * 1.25;
        this.vel.y -= pr.ny * vn * 1.25;
        this.vel.z -= pr.nz * vn * 1.25;
      }
    }
    void dt;
  }

  private checkBody() {
    if (this.crashed) return;
    const w = this.world;
    const hf = w.hf;
    if (!hf.inside(this.pos.x, this.pos.z, 2) || this.pos.y < hf.heightAt(this.pos.x, this.pos.z) - 4) return this.crash('bounds');
    // head / torso vs terrain
    const ub = _v1.set(0, 1, 0).applyQuaternion(this.q);
    const head = _v2.copy(this.pos).addScaledVector(ub, 0.6 - this.crouch * 0.2);
    const gh = w.surfaceAt(head.x, head.z, head.y + 0.3, _surf).h;
    if (head.y < gh + 0.08) return this.crash('head');
    const gc = w.surfaceAt(this.pos.x, this.pos.z, this.pos.y + 0.2, _surf).h;
    if (this.pos.y < gc + 0.22) return this.crash(this.grounded ? 'flat' : 'landing');
    if (w.waterLevel > -1e8 && this.pos.y < w.waterLevel + 0.45 && hf.heightAt(this.pos.x, this.pos.z) < w.waterLevel - 0.2) return this.crash('water');
    if (this.grounded && ub.dot(UP) < 0.1) return this.crash('landing');
  }

  crash(reason: CrashReason) {
    if (this.crashed) return;
    this.crashed = true;
    this.crashReason = reason;
    this.events.push({ t: 'crash', reason, speed: this.speed });
  }

  /** Compact state for replays / ghosts. */
  snapshot(out: Float32Array, o: number) {
    out[o] = this.pos.x; out[o + 1] = this.pos.y; out[o + 2] = this.pos.z;
    out[o + 3] = this.q.x; out[o + 4] = this.q.y; out[o + 5] = this.q.z; out[o + 6] = this.q.w;
    out[o + 7] = this.steer; out[o + 8] = this.wheels[0].comp; out[o + 9] = this.wheels[1].comp;
    out[o + 10] = this.crouch; out[o + 11] = this.whip; out[o + 12] = this.nh; out[o + 13] = this.sm;
    out[o + 14] = this.barAngle; out[o + 15] = this.crankAngle; out[o + 16] = this.wheels[0].spin; out[o + 17] = this.wheels[1].spin;
    out[o + 18] = this.comShift; out[o + 19] = this.speed;
  }
}

export const SNAP_SIZE = 20;
