// ---------------------------------------------------------------------------
// MUDRIDE — vehicle simulation
//
// Chassis is a rigid body; wheels are massless spring-loaded contact probes
// (the classic "ray-cast wheel" model) with a slip-based tyre force. That gives
// stable, tuneable behaviour on a deforming heightfield: wheelspin in mud,
// weight transfer, bottom-out, wheelies, stoppies, and clean air control.
// ---------------------------------------------------------------------------
import { Body, Ragdoll, wheelContact } from './physics.js';
import { clamp, clamp01, lerp, damp, smoothstep, wrapAngle, TAU, sq } from '../core/math.js';

export const GRAVITY = -9.81;

export const BIKES = {
  scrambler: {
    name: 'SCRAMBLER 250',
    tag: 'All-round trail',
    mass: 172, wheelbase: 1.47, wheelR: 0.335, cogY: 0.40,
    torque: 640, topSpeed: 30, brakeF: 900, brakeR: 620,
    susStiff: 34000, susDamp: 2600, susTravel: 0.30, susRest: 0.20,
    grip: 1.0, airControl: 4.7, mudFloat: 1.0,
    price: 0, colorIdx: 0,
    stats: { speed: 0.55, accel: 0.55, grip: 0.6, air: 0.6, weight: 0.5 },
  },
  mudhog: {
    name: 'MUDHOG 450',
    tag: 'Big-bore bog slayer',
    mass: 205, wheelbase: 1.55, wheelR: 0.36, cogY: 0.42,
    torque: 980, topSpeed: 33, brakeF: 1050, brakeR: 760,
    susStiff: 40000, susDamp: 3100, susTravel: 0.33, susRest: 0.22,
    grip: 1.08, airControl: 3.9, mudFloat: 1.35,
    price: 4200, colorIdx: 1,
    stats: { speed: 0.72, accel: 0.8, grip: 0.75, air: 0.45, weight: 0.8 },
  },
  hornet: {
    name: 'HORNET 125',
    tag: 'Light, flickable, loves air',
    mass: 138, wheelbase: 1.36, wheelR: 0.31, cogY: 0.37,
    torque: 430, topSpeed: 27, brakeF: 760, brakeR: 540,
    susStiff: 27000, susDamp: 2050, susTravel: 0.28, susRest: 0.19,
    grip: 0.94, airControl: 6.7, mudFloat: 0.8,
    price: 2600, colorIdx: 2,
    stats: { speed: 0.4, accel: 0.45, grip: 0.5, air: 0.95, weight: 0.2 },
  },
  voltic: {
    name: 'VOLTIC E1',
    tag: 'Silent instant torque',
    mass: 185, wheelbase: 1.45, wheelR: 0.335, cogY: 0.33,
    torque: 1150, topSpeed: 29, brakeF: 980, brakeR: 700,
    susStiff: 36000, susDamp: 2800, susTravel: 0.31, susRest: 0.21,
    grip: 1.12, airControl: 4.8, mudFloat: 1.1,
    electric: true,
    price: 9800, colorIdx: 3,
    stats: { speed: 0.6, accel: 1.0, grip: 0.85, air: 0.6, weight: 0.65 },
  },
  dunewhip: {
    name: 'DUNEWHIP 300',
    tag: 'Paddle tyre, sand & snow',
    mass: 166, wheelbase: 1.52, wheelR: 0.375, cogY: 0.40,
    torque: 720, topSpeed: 31, brakeF: 850, brakeR: 600,
    susStiff: 31000, susDamp: 2400, susTravel: 0.35, susRest: 0.23,
    grip: 1.0, airControl: 5.3, mudFloat: 1.6,
    price: 7400, colorIdx: 4,
    stats: { speed: 0.62, accel: 0.62, grip: 0.7, air: 0.7, weight: 0.45 },
  },
  rocket: {
    name: 'ROCKET RS',
    tag: 'Prototype. Barely legal.',
    mass: 158, wheelbase: 1.42, wheelR: 0.33, cogY: 0.35,
    torque: 1320, topSpeed: 41, brakeF: 1200, brakeR: 820,
    susStiff: 38000, susDamp: 2900, susTravel: 0.30, susRest: 0.20,
    grip: 1.16, airControl: 5.9, mudFloat: 1.2,
    price: 18500, colorIdx: 5,
    stats: { speed: 1.0, accel: 0.95, grip: 0.9, air: 0.85, weight: 0.35 },
  },
};

export const UPGRADE_DEFS = {
  engine: { name: 'Engine', desc: 'More torque, higher ceiling', costs: [600, 1400, 2800, 5200], icon: 'engine' },
  suspension: { name: 'Suspension', desc: 'Softer landings, less bottom-out', costs: [500, 1200, 2400, 4600], icon: 'spring' },
  tires: { name: 'Tyres', desc: 'Grip in mud and on rock', costs: [450, 1100, 2200, 4200], icon: 'tire' },
  frame: { name: 'Frame', desc: 'Lighter, sharper in the air', costs: [700, 1600, 3100, 5800], icon: 'frame' },
};

function applyUpgrades(spec, up) {
  const s = { ...spec };
  const e = (up.engine || 0), su = (up.suspension || 0), t = (up.tires || 0), f = (up.frame || 0);
  s.torque *= 1 + e * 0.11;
  s.topSpeed *= 1 + e * 0.045;
  s.susStiff *= 1 + su * 0.05;
  s.susDamp *= 1 + su * 0.10;
  s.susTravel *= 1 + su * 0.055;
  s.grip *= 1 + t * 0.075;
  s.mudFloat *= 1 + t * 0.07;
  s.mass *= 1 - f * 0.028;
  s.airControl *= 1 + f * 0.075;
  s.brakeF *= 1 + t * 0.05;
  s.brakeR *= 1 + t * 0.05;
  return s;
}

class Wheel {
  constructor(lx, ly, r, drive) {
    this.lx = lx; this.ly = ly; this.r = r; this.drive = drive;
    this.comp = 0;        // suspension compression (m)
    this.compVel = 0;
    this.spin = 0;        // rad/s
    this.spinAngle = 0;
    this.grounded = false;
    this.groundTime = 0;
    this.airTime = 0;
    this.nx = 0; this.ny = 1;
    this.cx = 0; this.cy = 0;    // wheel centre, world
    this.contactX = 0; this.contactY = 0;
    this.load = 0;        // N
    this.slip = 0;        // m/s longitudinal slip
    this.slipNorm = 0;    // 0..1 how saturated the tyre is
    this.mudDepth = 0;
    this.inWater = false;
    this.lastImpact = 0;
    this.bottomOut = 0;
    this.inertia = 1.15;
    this.rollDist = 0;
  }
}

export class Bike {
  constructor(specId = 'scrambler', upgrades = {}) {
    this.setSpec(specId, upgrades);
    this.body = new Body(this.spec.mass, 1);
    this.ragdoll = new Ragdoll();
    this.state = 'idle';   // idle | ride | crash | finish
    this.reset(0, 0, 0);
  }

  setSpec(specId, upgrades = {}) {
    this.specId = specId;
    this.baseSpec = BIKES[specId] || BIKES.scrambler;
    this.spec = applyUpgrades(this.baseSpec, upgrades);
    const s = this.spec;
    const half = s.wheelbase * 0.5;
    this.wheels = [
      new Wheel(-half, 0, s.wheelR, true),   // 0 = rear (driven)
      new Wheel(half, 0, s.wheelR, false),   // 1 = front
    ];
    if (this.body) {
      this.body.setMass(s.mass, s.mass * (sq(s.wheelbase) + sq(0.55)) / 12 * 1.55);
    }
  }

  // `speed` gives a rolling restart: being dropped from a standstill halfway
  // down a hill is both unpleasant and, on soft ground, sometimes unrecoverable.
  reset(x, y, angle = 0, speed = 0) {
    const b = this.body;
    const s = this.spec;
    b.x = x; b.y = y; b.a = angle;
    b.vx = Math.cos(angle) * speed; b.vy = Math.sin(angle) * speed; b.av = 0;
    b.setMass(s.mass, s.mass * (sq(s.wheelbase) + sq(0.55)) / 12 * 1.55);
    for (const w of this.wheels) {
      w.comp = s.susRest * 0.45; w.compVel = 0; w.spinAngle = 0;
      w.spin = speed / w.r;
      w.grounded = false; w.airTime = 0; w.groundTime = 0; w.load = 0; w.slip = 0;
      w.bottomOut = 0; w.rollDist = 0;
    }
    this.state = 'ride';
    this.lean = 0; this.leanVel = 0;
    this.crouch = 0; this.crouchVel = 0;
    this.pumpCharge = 0; this.pumpRelease = 0;
    this.throttle = 0; this.brake = 0;
    this.rpm = 0.12; this.gear = 1; this.shiftFlash = 0;
    this.airTime = 0; this.airStart = 0; this.airHeight = 0; this.maxAirHeight = 0;
    this.airRot = 0; this.airRotStart = 0;
    this.grounded = true; this.groundedTime = 0;
    this.distance = 0;
    this.crashImpulse = 0;
    this.crashTimer = 0;
    this.wheelieTime = 0; this.stoppieTime = 0;
    this.mudLoad = 0;         // mud caked on bike 0..1
    this.engineLoad = 0;
    this.lastLandingQuality = 1;
    this.landingShock = 0;
    this.sparks = 0;
    this.spinFx = 0;
    this.tiltLock = false;
    this.ragdoll.active = false;
    this.impactEvents = [];
    this.waterDepth = 0;
    this.prevAngle = angle;
  }

  get rearWheel() { return this.wheels[0]; }
  get frontWheel() { return this.wheels[1]; }

  // Nose-angle relative to the surface under the bike.
  surfaceAngle(terrain) {
    return Math.atan(terrain.slopeAt(this.body.x));
  }

  step(dt, input, terrain, world) {
    if (this.state === 'crash') { this.stepCrash(dt, terrain); return; }
    const sub = 4;
    const h = dt / sub;
    for (let i = 0; i < sub; i++) this.substep(h, input, terrain, world);
    this.postStep(dt, terrain, world);
  }

  substep(dt, input, terrain, world) {
    const b = this.body;
    const s = this.spec;

    // ---- rider weight shift -------------------------------------------
    const leanTarget = clamp(input.lean, -1, 1);
    this.leanVel += (leanTarget - this.lean) * 26 * dt;
    this.leanVel *= Math.pow(0.0015, dt);
    this.lean = clamp(this.lean + this.leanVel * dt, -1.35, 1.35);

    // pump: charge while held on the ground, release as a spring kick
    if (input.pump > 0.5 && this.grounded) {
      this.pumpCharge = Math.min(1, this.pumpCharge + dt * 3.4);
      this.crouchVel += (1 - this.crouch) * 30 * dt;
    } else if (this.pumpCharge > 0.02) {
      this.pumpRelease = this.pumpCharge;
      this.pumpCharge = 0;
    }
    this.crouchVel += (0 - this.crouch) * 22 * dt;
    this.crouchVel *= Math.pow(0.002, dt);
    this.crouch = clamp01(this.crouch + this.crouchVel * dt);

    // ---- wheels --------------------------------------------------------
    let groundedAny = false;
    let totalLoad = 0;
    const upx = -Math.sin(b.a), upy = Math.cos(b.a);

    for (const w of this.wheels) {
      // suspension anchor in world space
      const [ax, ay] = b.toWorld(w.lx, w.ly);
      const restLen = s.susRest;
      const travel = s.susTravel;

      // candidate wheel centre at current compression
      const targetLen = restLen - w.comp;
      let cx = ax - upx * targetLen;
      let cy = ay - upy * targetLen;

      const contact = wheelContact(terrain, cx, cy, w.r, 7);
      let load = 0;

      if (contact) {
        // push wheel up along suspension axis so it rides the surface
        const along = contact.pen / Math.max(0.2, Math.abs(upy) * contact.ny + Math.abs(upx) * contact.nx || 1);
        const newComp = clamp(w.comp + along, 0, travel);
        const compVel = (newComp - w.comp) / dt;
        w.compVel = damp(w.compVel, compVel, 0.0001, dt);
        w.comp = newComp;

        const pumpBoost = this.pumpRelease > 0 ? this.pumpRelease * 1.0 : 0;
        const stiff = s.susStiff * (1 + pumpBoost * 1.25);
        const dampC = s.susDamp * (w.compVel > 0 ? 1.0 : 0.62); // less rebound damping
        load = stiff * w.comp + dampC * w.compVel;

        // progressive bump-stop near full travel
        const over = w.comp - travel * 0.86;
        if (over > 0) {
          load += sq(over / (travel * 0.14)) * s.susStiff * 0.9;
          w.bottomOut = Math.max(w.bottomOut, clamp01(over / (travel * 0.14)));
        }
        load = Math.max(0, load);

        // recompute wheel centre at the corrected compression
        cx = ax - upx * (restLen - w.comp);
        cy = ay - upy * (restLen - w.comp);

        const surf = terrain.surfaceAt(contact.x);
        w.mudDepth = surf.mud;

        // --- apply suspension force along the chassis up axis -------------
        b.addForceAt(upx * load, upy * load, ax, ay);

        // --- tyre forces in the contact plane ----------------------------
        const nx = contact.nx, ny = contact.ny;
        let tx = ny, ty = -nx;                        // tangent, +x forward
        if (tx < 0) { tx = -tx; ty = -ty; }
        const [pvx, pvy] = b.pointVel(cx, cy);
        const vTan = pvx * tx + pvy * ty;
        const vNorm = pvx * nx + pvy * ny;

        const surfVel = w.spin * w.r;
        const slip = surfVel - vTan;
        w.slip = slip;

        const gripCoef = s.grip * surf.grip * (world?.gripScale ?? 1);
        const maxF = gripCoef * load;

        // Pacejka-style slip curve: peak grip just past 15% slip, then a
        // gentle fall-off so wheelspin is readable but never a dead stop.
        const vRef = Math.max(Math.abs(vTan), 1.4);
        const sr = slip / vRef;
        const B = 7.4, C = 1.56, E = 0.93;
        const bs = B * sr;
        const fLongMag = Math.sin(C * Math.atan(bs - E * (bs - Math.atan(bs))));
        let fLong = maxF * clamp(fLongMag, -1, 1);
        w.slipRatio = sr;
        w.slipNorm = clamp01(Math.abs(sr) / 0.22);

        b.addForceAt(fLong * tx, fLong * ty, cx, cy);
        // reaction on the wheel
        w.spin -= (fLong * w.r / w.inertia) * dt;

        // rolling resistance + mud drag
        const roll = surf.roll * load * 0.09;
        b.addForceAt(-Math.sign(vTan) * roll * tx, -Math.sign(vTan) * roll * ty, cx, cy);
        if (surf.mud > 0.05) {
          const sink = clamp01((surf.mud * 0.9 + surf.rut * 0.3) / s.mudFloat);
          const dragF = sink * Math.abs(vTan) * 26 * (0.4 + surf.wet * 0.6);
          b.addForceAt(-Math.sign(vTan) * dragF * tx, -Math.sign(vTan) * dragF * ty, cx, cy);
        }

        // normal damping to kill jitter on hard surfaces
        if (vNorm < 0) b.addForceAt(nx * -vNorm * 60, ny * -vNorm * 60, cx, cy);

        if (!w.grounded) {
          w.lastImpact = Math.max(w.lastImpact, -vNorm);
          this.impactEvents.push({ x: cx, y: cy, v: -vNorm, wheel: w, mud: surf.mud, mat: terrain.matAt(contact.x) });
        }
        w.grounded = true;
        w.groundTime += dt; w.airTime = 0;
        w.nx = nx; w.ny = ny;
        w.contactX = contact.x; w.contactY = contact.y;
        groundedAny = true;
        totalLoad += load;
      } else {
        // extend suspension back toward rest
        const target = 0;
        w.compVel = damp(w.compVel, (target - w.comp) * 9, 0.002, dt);
        w.comp = clamp(w.comp + w.compVel * dt, 0, travel);
        w.grounded = false;
        w.airTime += dt; w.groundTime = 0;
        w.load = 0;
        w.slipNorm = 0;
        cx = ax - upx * (restLen - w.comp);
        cy = ay - upy * (restLen - w.comp);
      }
      w.cx = cx; w.cy = cy;
      w.load = load;
    }

    this.pumpRelease = Math.max(0, this.pumpRelease - dt * 6);

    // ---- drivetrain ------------------------------------------------------
    const rw = this.wheels[0];
    const vFwd = b.vx * Math.cos(b.a) + b.vy * Math.sin(b.a);
    const wheelSpeed = Math.abs(rw.spin * rw.r);
    const refSpeed = Math.max(wheelSpeed, Math.abs(vFwd));
    const sp = clamp01(refSpeed / s.topSpeed);
    // torque curve: strong midrange, soft limiter at the top
    const curve = (1.05 - 0.75 * sq(sp - 0.42) / 0.34) * (1 - smoothstep(0.86, 1.04, sp));
    const throttle = input.throttle;
    let driveT = throttle * s.torque * clamp(curve, 0.08, 1.25);
    if (this.spec.electric) driveT = throttle * s.torque * (1 - smoothstep(0.78, 1.02, sp)) * 0.86;

    // reverse / rocking when stalled against an obstacle
    if (input.brake > 0.5 && Math.abs(vFwd) < 0.9 && throttle < 0.1) {
      driveT = -input.brake * s.torque * 0.22;
    }
    rw.spin += (driveT / (rw.inertia * 2.2)) * dt;

    // brakes
    const brakeInput = input.brake;
    if (brakeInput > 0.01 && !(Math.abs(vFwd) < 0.9 && throttle < 0.1)) {
      for (let i = 0; i < 2; i++) {
        const w = this.wheels[i];
        const bt = (i === 0 ? s.brakeR : s.brakeF) * brakeInput;
        const dec = (bt / w.inertia) * dt;
        if (Math.abs(w.spin) <= dec) w.spin = 0;
        else w.spin -= Math.sign(w.spin) * dec;
      }
    }
    // free-spin decay
    for (const w of this.wheels) {
      if (!w.grounded) w.spin *= Math.pow(0.55, dt);
      w.spinAngle += w.spin * dt;
      w.rollDist += Math.abs(w.spin * w.r) * dt;
    }

    // ---- air control -----------------------------------------------------
    if (!groundedAny) {
      // Leaving a lip, the suspension unloads and kicks the chassis into a
      // rotation nobody asked for. Bleed most of that off at the moment of
      // take-off, so rotation in the air is something the rider chooses.
      if (this.grounded) b.av *= 0.42;

      const ac = s.airControl * (1 + this.pumpCharge * 0.2);
      b.av += -this.lean * ac * dt * 1.5;
      b.av *= Math.pow(0.35, dt);        // aero damping
      // slight forward pitch bias so the bike noses over on long airs
      b.av += -0.22 * dt;
      // a rider can hold about one rotation a second; past that it is a crash
      // waiting to happen and no amount of input will save it
      b.av = clamp(b.av, -6.6, 6.6);
    } else {
      // on the ground, lean shifts the rider's mass fore/aft
      const [ax, ay] = b.toWorld(this.lean * s.wheelbase * 0.40, 0.35);
      const shift = 62 * Math.abs(this.lean);
      b.addForceAt(0, -shift * 9.81 * 0.09 * Math.sign(Math.abs(this.lean)), ax, ay);
      // and gives a torque authority for wheelies / stoppies
      b.torque += -this.lean * s.mass * 2.6;
    }

    // ---- aerodynamic drag -------------------------------------------------
    const v = Math.hypot(b.vx, b.vy);
    if (v > 0.1) {
      const cd = 0.42 * (1 - this.crouch * 0.22);
      const f = cd * v * v * 0.35;
      b.addForce(-b.vx / v * f, -b.vy / v * f);
    }

    // ---- water ------------------------------------------------------------
    const water = terrain.waterAt(b.x);
    if (water) {
      const depth = water.level - (b.y - 0.1);
      if (depth > 0) {
        this.waterDepth = clamp01(depth / 0.9);
        const buoy = clamp01(depth / 0.8) * s.mass * 4.6;
        b.addForce(0, buoy);
        b.addForce(-b.vx * 44 * this.waterDepth, -b.vy * 60 * this.waterDepth);
        b.torque -= b.av * 120 * this.waterDepth;
      } else this.waterDepth = damp(this.waterDepth, 0, 0.001, dt);
    } else this.waterDepth = damp(this.waterDepth, 0, 0.001, dt);

    b.integrate(dt, GRAVITY);

    // keep the chassis from tunnelling through steep walls
    const frameHit = wheelContact(terrain, b.x, b.y - 0.02, 0.26, 5);
    if (frameHit && frameHit.pen > 0.001) {
      const pen = frameHit.pen;
      b.x += frameHit.nx * pen * 0.9;
      b.y += frameHit.ny * pen * 0.9;
      const vn = b.vx * frameHit.nx + b.vy * frameHit.ny;
      if (vn < 0) {
        b.vx -= frameHit.nx * vn * 1.25;
        b.vy -= frameHit.ny * vn * 1.25;
        // Only a head-on hit ends the run. Dragging the frame up a steep face
        // or over a crest is a scrape: loud and slow, but you ride out of it.
        const vlen = Math.hypot(b.vx, b.vy);
        const headOn = vlen > 0.6 ? clamp01((-vn / vlen - 0.22) / 0.5) : 0;
        this.crashImpulse += -vn * headOn;
        this.sparks = Math.max(this.sparks, clamp01(-vn / 7));
      }
      b.av *= 0.90;
    }
    this.grounded = groundedAny;
  }

  // A single non-finite frame would otherwise poison the run for good, so we
  // keep the last sane chassis state and roll back to it if that ever happens.
  snapshot() {
    const b = this.body;
    this._good = [b.x, b.y, b.a, b.vx, b.vy, b.av];
  }

  recover() {
    const b = this.body;
    const g = this._good;
    if (!g) { this.reset(b.x || 0, (b.y || 0) + 1, 0); return; }
    b.x = g[0]; b.y = g[1]; b.a = g[2];
    b.vx = g[3] * 0.3; b.vy = Math.min(0, g[4]) * 0.3; b.av = 0;
    b.fx = 0; b.fy = 0; b.torque = 0;
    for (const w of this.wheels) {
      w.spin = 0; w.comp = this.spec.susRest * 0.5; w.compVel = 0;
      w.load = 0; w.slip = 0; w.slipRatio = 0; w.slipNorm = 0;
    }
    this.diverged = (this.diverged || 0) + 1;
  }

  postStep(dt, terrain, world) {
    const b = this.body;
    const s = this.spec;

    if (!Number.isFinite(b.x + b.y + b.a + b.vx + b.vy + b.av)) this.recover();
    else this.snapshot();

    this.distance = Math.max(this.distance, b.x);
    if (this.grounded) {
      if (this.airTime > 0.30) {
        // landing!
        const tilt = Math.abs(wrapAngle(b.a - Math.atan(terrain.slopeAt(b.x))));
        this.lastLandingQuality = clamp01(1 - tilt / 1.15);
        this.landingShock = clamp01((this.wheels[0].lastImpact + this.wheels[1].lastImpact) / 14);
        this.lastAir = { time: this.airTime, height: this.maxAirHeight, rot: this.airRot, quality: this.lastLandingQuality };
      }
      this.airTime = 0;
      this.maxAirHeight = 0;
      this.groundedTime += dt;
      this.airRot = 0;
    } else {
      this.airTime += dt;
      this.groundedTime = 0;
      const ground = terrain.heightAt(b.x);
      this.airHeight = b.y - ground - s.wheelR;
      this.maxAirHeight = Math.max(this.maxAirHeight, this.airHeight);
      this.airRot += wrapAngle(b.a - this.prevAngle);
    }
    this.prevAngle = b.a;

    // rpm display value
    const wheelSpeed = Math.abs(this.wheels[0].spin * this.wheels[0].r);
    const sp = clamp01(wheelSpeed / s.topSpeed);
    const gears = 5;
    const g = clamp(Math.floor(sp * gears) + 1, 1, gears);
    if (g !== this.gear) { this.shiftFlash = 1; this.gear = g; }
    this.shiftFlash = Math.max(0, this.shiftFlash - dt * 4);
    const gearFrac = sp * gears - (g - 1);
    const idle = 0.13;
    const target = this.throttle > 0.05 || sp > 0.02 ? clamp(idle + gearFrac * 0.86 + this.wheels[0].slipNorm * 0.1, 0, 1.08) : idle;
    this.rpm = damp(this.rpm, target, 0.0005, dt);
    this.engineLoad = damp(this.engineLoad, this.throttle, 0.002, dt);

    // wheelie / stoppie tracking
    const rG = this.wheels[0].grounded, fG = this.wheels[1].grounded;
    if (rG && !fG && b.vx > 2.5) this.wheelieTime += dt; else this.wheelieTime = 0;
    if (fG && !rG && b.vx > 2.5) this.stoppieTime += dt; else this.stoppieTime = 0;

    // mud caking
    const surf = terrain.surfaceAt(b.x);
    const slipping = this.wheels[0].slipNorm;
    if (this.grounded && surf.mud > 0.1) {
      this.mudLoad = clamp01(this.mudLoad + dt * (0.12 + slipping * 0.5) * surf.mud);
    } else if (this.waterDepth > 0.3) {
      this.mudLoad = clamp01(this.mudLoad - dt * 0.9);
    } else {
      this.mudLoad = clamp01(this.mudLoad - dt * 0.02);
    }

    // crash detection
    const upy = Math.cos(b.a);
    const hardHit = this.crashImpulse > 6.2;
    const upsideDown = upy < -0.25 && this.grounded && this.groundedTime > 0.18;
    const hugeLanding = this.landingShock > 0.96 && this.lastLandingQuality < 0.22;
    if ((hardHit || upsideDown || hugeLanding) && this.state === 'ride') {
      this.crash(terrain, hardHit ? 'impact' : upsideDown ? 'flip' : 'landing');
    }
    this.crashImpulse *= Math.pow(0.02, dt);
    this.sparks = Math.max(0, this.sparks - dt * 2.4);
    this.landingShock = Math.max(0, this.landingShock - dt * 3);
    for (const w of this.wheels) {
      w.lastImpact = Math.max(0, w.lastImpact - dt * 20);
      w.bottomOut = Math.max(0, w.bottomOut - dt * 3);
    }
    this.throttle = damp(this.throttle, this._lastInput ? this._lastInput.throttle : 0, 0.001, dt);
  }

  crash(terrain, cause = 'impact') {
    if (this.state === 'crash') return;
    this.state = 'crash';
    this.crashCause = cause;
    this.crashTimer = 0;
    const b = this.body;
    this.buildRagdoll(b);
    this.ragdoll.active = true;
  }

  buildRagdoll(b) {
    const rd = this.ragdoll = new Ragdoll();
    const [hx, hy] = b.toWorld(0.08, 1.02);   // head
    const [cx, cy] = b.toWorld(0.02, 0.70);   // chest
    const [px, py] = b.toWorld(-0.06, 0.42);  // pelvis
    const head = rd.point(hx, hy, 0.13, 1.1);
    const chest = rd.point(cx, cy, 0.14, 2.4);
    const pelvis = rd.point(px, py, 0.13, 2.0);
    const [lhx, lhy] = b.toWorld(0.36, 0.78);
    const [lex, ley] = b.toWorld(0.22, 0.64);
    const hand = rd.point(lhx, lhy, 0.07, 0.5);
    const elbow = rd.point(lex, ley, 0.07, 0.7);
    const [kx, ky] = b.toWorld(0.10, 0.22);
    const [fx2, fy2] = b.toWorld(-0.02, 0.0);
    const knee = rd.point(kx, ky, 0.09, 1.1);
    const foot = rd.point(fx2, fy2, 0.08, 0.8);
    rd.link(head, chest, 1);
    rd.link(chest, pelvis, 1);
    rd.link(chest, elbow, 0.9);
    rd.link(elbow, hand, 0.9);
    rd.link(pelvis, knee, 1);
    rd.link(knee, foot, 1);
    rd.link(head, pelvis, 0.3);          // spine stiffener
    rd.link(chest, hand, 0.14);
    rd.link(pelvis, foot, 0.12);
    rd.angleLimit(chest, elbow, hand, -2.6, -0.15, 0.3);
    rd.angleLimit(pelvis, knee, foot, 0.15, 2.6, 0.3);
    rd.angleLimit(head, chest, pelvis, -0.5, 0.5, 0.25);
    rd.indices = { head, chest, pelvis, hand, elbow, knee, foot };
    const [vx, vy] = [b.vx, b.vy];
    for (const p of rd.pts) {
      const rx = p.x - b.x, ry = p.y - b.y;
      const pvx = vx - b.av * ry, pvy = vy + b.av * rx;
      p.px = p.x - pvx * (1 / 120);
      p.py = p.y - pvy * (1 / 120);
    }
  }

  stepCrash(dt, terrain) {
    this.crashTimer += dt;
    const b = this.body;
    // the bike keeps tumbling as a rigid body
    const sub = 3, h = dt / sub;
    for (let i = 0; i < sub; i++) {
      for (const w of this.wheels) {
        const [ax, ay] = b.toWorld(w.lx, w.ly);
        const c = wheelContact(terrain, ax, ay, w.r * 1.02, 5);
        if (c) {
          const pen = c.pen;
          b.x += c.nx * pen * 0.6; b.y += c.ny * pen * 0.6;
          const vn = b.vx * c.nx + b.vy * c.ny;
          if (vn < 0) {
            b.vx -= c.nx * vn * 1.35; b.vy -= c.ny * vn * 1.35;
            b.av += (-vn) * (w.lx > 0 ? -0.9 : 0.9);
            if (-vn > 2) this.sparks = Math.max(this.sparks, clamp01(-vn / 8));
          }
          // surface friction
          let tx = c.ny, ty = -c.nx;
          const vt = b.vx * tx + b.vy * ty;
          b.vx -= tx * vt * 0.09; b.vy -= ty * vt * 0.09;
          b.av *= 0.97;
          w.grounded = true;
        } else w.grounded = false;
        w.spin *= Math.pow(0.4, h);
        w.spinAngle += w.spin * h;
      }
      const fh = wheelContact(terrain, b.x, b.y, 0.34, 5);
      if (fh) {
        b.x += fh.nx * fh.pen * 0.5; b.y += fh.ny * fh.pen * 0.5;
        const vn = b.vx * fh.nx + b.vy * fh.ny;
        if (vn < 0) { b.vx -= fh.nx * vn * 1.2; b.vy -= fh.ny * vn * 1.2; }
        b.av *= 0.95;
      }
      b.integrate(h, GRAVITY);
      b.vx *= Math.pow(0.55, h);
      b.av = clamp(b.av, -16, 16);
    }
    // The wheels are drawn at their world centres, and the normal step is the
    // only place that writes them. Without this the chassis tumbled away while
    // the wheels stayed where the crash happened, and the fork and swingarm
    // stretched into metre-long struts across the screen.
    const s = this.spec;
    const upx = -Math.sin(b.a), upy = Math.cos(b.a);
    for (const w of this.wheels) {
      // suspension droops back toward full extension with the wheel unloaded
      w.comp = Math.max(0, w.comp - dt * 1.6);
      const [ax, ay] = b.toWorld(w.lx, w.ly);
      const len = s.susRest - w.comp;
      w.cx = ax - upx * len;
      w.cy = ay - upy * len;
      w.load = 0;
    }
    this.ragdoll.step(dt, GRAVITY, terrain, 0.02);
    this.sparks = Math.max(0, this.sparks - dt * 1.6);
  }

  // --- helpers for rendering / audio ---------------------------------------
  get speedKmh() { return Math.hypot(this.body.vx, this.body.vy) * 3.6; }
  get forwardSpeed() {
    const b = this.body;
    return b.vx * Math.cos(b.a) + b.vy * Math.sin(b.a);
  }
  wheelSlipAmount() {
    const w = this.wheels[0];
    if (!w.grounded) return 0;
    return clamp01(Math.abs(w.slip) / 6);
  }
}
