// Bike + rider physics.
//
// The bike is a rigid body simulated in the vertical plane of its heading (forward, up, pitch)
// resting on two independent suspension struts. It is embedded in 3D through one steering law:
// the input sets the lean, the lean sets the yaw rate, the tyres hold the velocity on the heading
// up to their grip, and banked ground (berms) adds cornering force through its normal. Past the
// grip the back end steps out in a bounded slide. Airborne, the rider's weight turns the bike
// (flips, spins, whips); matching the landing is the rider's job, and every landing is graded.
import { GRAVITY, angleDelta, approach, clamp, damp, lerp, smoothstep, wrapAngle } from '../core/math';
import { BikeSpec } from './bikes';
import { Terrain } from './terrain';
import { POP, SPEED_MODEL, SURFACE_DRAG, SURFACE_ROLLING, Surface } from './trail';

export interface BikeInput {
  /** -1 (right) .. 1 (left). */
  steer: number;
  /** 0..1 */
  pedal: number;
  /** 0..1 */
  brake: number;
  /**
   * Weight: -1 (back) .. 1 (forward). On the ground, back lifts the front wheel into a manual and
   * forward lifts the rear into a nose wheelie (a quick push forward on a backside is a pump). In the
   * air it pitches the bike: back is nose up, forward is nose down.
   */
  lean: number;
  /** Hold to preload (about a second to full), release to pop. */
  crouch: boolean;
  /** Air: -1..1 yaw spin (left positive). */
  spin: number;
  /** Air: -1..1 whip (left positive). */
  whip: number;
  /** Held trick id (0 = none). */
  trick: number;
  /** True when `steer` comes from a stick or the autopilot and is used as it is. A key is ramped. */
  analog: boolean;
}

export function neutralInput(): BikeInput {
  return { steer: 0, pedal: 0, brake: 0, lean: 0, crouch: false, spin: 0, whip: 0, trick: 0, analog: false };
}

export interface SurfaceProps {
  grip: number;
  rolling: number;
  /** Viscous drag in N per (m/s) while a wheel is on it. */
  drag: number;
}

export function defaultSurfaces(): SurfaceProps[] {
  const s: SurfaceProps[] = [];
  const grip = [0.74, 1.0, 0.9, 0.86, 0.66, 0.7, 0.72];
  for (let i = 0; i < grip.length; i++) s[i] = { grip: grip[i], rolling: SURFACE_ROLLING[i], drag: SURFACE_DRAG[i] };
  return s;
}

export interface Collider {
  x: number;
  z: number;
  /** Radius in meters. */
  r: number;
  /** Height of the obstacle top above its base. */
  h: number;
  /** Ground height at the obstacle. */
  y: number;
  kind: 'tree' | 'rock' | 'post';
}

export class ColliderGrid {
  private cell = 8;
  private map = new Map<number, Collider[]>();
  count = 0;

  private key(cx: number, cz: number): number {
    return (cx + 8192) * 16384 + (cz + 8192);
  }

  add(c: Collider): void {
    const k = this.key(Math.floor(c.x / this.cell), Math.floor(c.z / this.cell));
    let list = this.map.get(k);
    if (!list) {
      list = [];
      this.map.set(k, list);
    }
    list.push(c);
    this.count++;
  }

  /** Visit colliders whose cell is within reach of the query circle. */
  query(x: number, z: number, radius: number, cb: (c: Collider) => void): void {
    const c0x = Math.floor((x - radius - 1.5) / this.cell);
    const c1x = Math.floor((x + radius + 1.5) / this.cell);
    const c0z = Math.floor((z - radius - 1.5) / this.cell);
    const c1z = Math.floor((z + radius + 1.5) / this.cell);
    for (let cx = c0x; cx <= c1x; cx++) {
      for (let cz = c0z; cz <= c1z; cz++) {
        const list = this.map.get(this.key(cx, cz));
        if (list) for (const c of list) cb(c);
      }
    }
  }
}

export interface PhysWorld {
  terrain: Terrain;
  surfaces: SurfaceProps[];
  /** Global grip multiplier (rain, frost). */
  gripScale: number;
  colliders: ColliderGrid | null;
}

/**
 * Tunables that the headless tools may override. `slam` is the strut speed (m/s) at full travel
 * that ends a landing in a crash; `airAssist` (1/s^2) and `airAssistMax` (rad/s^2) set how much
 * the bike eases its own nose towards the landing when the rider does nothing.
 */
export const TUNE = { slam: 5.0, airAssist: 4, airAssistMax: 2 };

export type CrashReason = 'landing' | 'slam' | 'head' | 'loopout' | 'endo' | 'washout' | 'tree' | 'rock' | 'sideways' | 'trick' | 'water';

/** How a landing went. `short` is given by the session when a jump was cased. */
export type LandGrade = 'sweet' | 'clean' | 'heavy' | 'short';

export interface Landing {
  grade: LandGrade;
  /** Seconds in the air, horizontal distance flown (m) and greatest wheel clearance on the way (m). */
  air: number;
  dist: number;
  height: number;
  /** Speed into the ground along its normal (m/s). */
  impact: number;
  /** Pitch of the bike minus the slope it landed on (rad, nose high positive). */
  pitchErr: number;
  /** Yaw and whip left over at touchdown (rad). */
  yawErr: number;
  /** Slope of the ground along the heading where it came down (rad, downhill negative). */
  slope: number;
}

export interface BikeEvent {
  type: 'takeoff' | 'land' | 'crash' | 'hop' | 'pump' | 'bottom' | 'nearmiss' | 'bonk' | 'trick';
  /** land: speed into the ground; crash: speed; nearmiss: distance; hop: preload 0..1; pump: speed gained (m/s). */
  a: number;
  /** land: quality 0..1 (sweet 1, clean 0.75, heavy 0.4); */
  b: number;
  reason?: CrashReason;
  /** land: the graded landing. */
  land?: Landing;
}

/**
 * Landing grade limits: speed into the ground (m/s), pitch and yaw mismatch (rad). Past `crashVn`
 * (a drop of about two and a half metres to flat ground) nobody rides away.
 */
export const LAND = { sweetVn: 3.0, sweetPitch: 0.16, sweetYaw: 0.16, cleanVn: 4.4, cleanPitch: 0.36, cleanYaw: 0.36, crashVn: 7.6 };

/** Share of the tyres' grip a full steering input uses in a steady turn. */
const HOLD_GRIP = 0.92;
/** Tightest turn the bars allow (m); it sets the steering below a jogging pace. */
const TURN_RADIUS_MIN = 2.3;
/** Steering key ramp (1/s): leaning in, coming back upright, and passing through upright to the other side. */
export const STEER_ATTACK = 5;
export const STEER_RELEASE = 1 / 0.15;
export const STEER_REVERSE = 1 / 0.085;
/** How closely the lean follows the command (1/s). */
const LEAN_FOLLOW = 26;
/** Slides: pull of the heading towards the direction of travel (1/s) and the angles (rad) the back steps out. */
const SLIDE_ALIGN = 7;
const SKID_ANGLE = 0.3;
const PUSH_ANGLE = 0.12;
const SAT_ANGLE = 0.2;
const SLIDE_MAX = 0.42;
/** Seconds of full lock at the limit before the back end starts to push out. */
const PUSH_DELAY = 0.45;
/** Side grip a locked rear wheel gives up, and what weight over the front adds in a corner. */
const SKID_LOSS = 0.35;
const FWD_GRIP = 0.1;
/** Share of the tyres' grip the brakes use at full pull. */
const BRAKE_GRIP = 0.72;
/** Speed (m/s) the bike rolls back at when the brake is held at a standstill. */
const REVERSE_SPEED = 1.7;
/** Preload: seconds to full. The pop itself is `POP`, shared with the jump designer. */
export const PRELOAD_TIME = 1;
/** Pumping: how long one push with the weight lasts (s), its strength, and what an uncrouch on a backside adds (m/s). */
const PUMP_TIME = 0.5;
const PUMP_GAIN = 0.9;
const PUMP_POP = 0.45;
/**
 * Air: pitch rate at full weight shift (rad/s), how fast it builds (rad/s^2) and how fast it settles
 * hands-off (s). The build-up starts at `AIR_PITCH_SOFT` of its full strength and reaches it after
 * `AIR_PITCH_GROW` seconds of holding, so a tap of a key trims the nose by a few degrees and a hold
 * still winds up into a flip.
 */
export const AIR_PITCH_RATE = 7.3;
const AIR_PITCH_ACCEL = 18;
const AIR_PITCH_SOFT = 0.35;
const AIR_PITCH_GROW = 0.25;
const AIR_SETTLE = 0.1;

/** Height of the centre of mass above the axle line with the suspension extended. */
export const COM_HEIGHT = 0.72;
/** Extra travel provided by the rider's arms and legs. */
export const RIDER_TRAVEL = 0.26;

export const TRICK_NOHANDER = 1;
export const TRICK_SUPERMAN = 2;
export const TRICK_NOFOOTER = 3;
export const TRICK_TAILWHIP = 4;
export const TRICK_BARSPIN = 5;
const ENVELOPE = [-0.26, -0.13, 0, 0.13, 0.26];
const tmpN = { x: 0, y: 1, z: 0 };

export class Bike {
  spec: BikeSpec;
  // Centre of mass.
  x = 0;
  y = 0;
  z = 0;
  vx = 0;
  vy = 0;
  vz = 0;
  /** Heading (rotation about +Y; 0 faces +Z, positive turns left). */
  yaw = 0;
  /** Nose-up positive. */
  pitch = 0;
  /** Lean to the left positive. */
  lean = 0;
  yawRate = 0;
  pitchRate = 0;
  leanRate = 0;
  /** Commanded path curvature (1/m). */
  kappa = 0;
  /** Handlebar angle for rendering. */
  steer = 0;
  /** Total compression per wheel (0 = rear, 1 = front), bike travel + rider absorption. */
  comp = [0, 0];
  compVel = [0, 0];
  contact = [false, false];
  load = [0, 0];
  wheelSurface: Surface[] = [Surface.Dirt, Surface.Dirt];
  wheelSpin = [0, 0];
  wheelRate = [0, 0];
  crank = 0;
  crankRate = 0;
  crouch = 0;
  charge = 0;
  /** Rearward shift of the centre of mass (m). */
  shift = 0;
  whip = 0;
  whipRate = 0;
  airTime = 0;
  groundTime = 0;
  onGround = true;
  /** Forward ground speed and total speed (m/s). */
  speedFwd = 0;
  speed = 0;
  /** Lateral slip speed (m/s) and fraction of lateral grip in use. */
  slip = 0;
  gripUse = 0;
  /** 0..1 how hard the rear tyre is skidding under braking. */
  skid = 0;
  /** Slope of the ground along the heading under the bike (radians, nose-up positive). */
  groundPitch = 0;
  /** Height of the lowest wheel above the ground. */
  clearance = 0;
  crashed = false;
  crashReason: CrashReason | null = null;
  /** Accumulated rotation while airborne (radians). */
  airPitch = 0;
  airYaw = 0;
  maxAirHeight = 0;
  /** Duration and horizontal length of the most recent flight. */
  lastAirTime = 0;
  lastAirDist = 0;
  takeoffX = 0;
  takeoffZ = 0;
  /** Active trick id, its pose blend (0..1), rotation count (rotation tricks) and hold time. */
  trick = 0;
  trickBlend = 0;
  trickPhase = 0;
  trickTime = 0;
  /** Steering command after the key ramp (-1..1, left positive). */
  steerCmd = 0;
  /** Steering sensitivity: scales how fast a key leans the bike in (1 = default). */
  steerSens = 1;
  /** Angle of the heading inside the direction of travel (rad, left positive): the back end stepping out. */
  slideAngle = 0;
  /** 0..1 how hard the rider is pushing the back end out by holding full lock at the limit. */
  push = 0;
  /** Lateral acceleration (m/s^2) a full steering input gives right now, to the left and to the right. */
  aFullL = 8;
  aFullR = 8;
  /** 0..1 while a pump is adding speed. */
  pumping = 0;
  /** True while the bike is being rolled backwards with the brake. */
  reversing = false;
  /** Seconds of sustained lateral slide, for washout detection. */
  private slideTime = 0;
  /** Seconds left after a reset during which hard hits are forgiven. */
  private grace = 0;
  private wasCrouch = false;
  private pedalHold = 0;
  private chargeTime = 0;
  private muEst = 1;
  private latShare = 1;
  private bank = 0;
  private holdTime = 0;
  private slideAllow = 0;
  private stopTime = 0;
  private pumpTime = 0;
  private noseHold = 0;
  /** Seconds the weight has been held off centre in the air. */
  private airLeanTime = 0;
  /** Slope of the ground along the heading, averaged over the last second or so of riding. */
  private slopeAvg = 0;
  /** Last ground normal (average of contacts). */
  nx = 0;
  ny = 1;
  nz = 0;
  events: BikeEvent[] = [];
  // Cached per-wheel static data.
  private k1 = [0, 0];
  private k2 = [0, 0];
  private c1 = [0, 0];
  private travelTot = [0, 0];
  private dampC = [0, 0];
  private staticLoad = [0, 0];

  constructor(spec: BikeSpec) {
    this.spec = spec;
    this.configure(spec);
  }

  configure(spec: BikeSpec): void {
    this.spec = spec;
    const L = spec.wheelbase;
    const a0 = L * 0.47;
    const W = spec.mass * GRAVITY;
    const travel = [spec.travelRear, spec.travelFront];
    this.staticLoad[0] = (W * (L - a0)) / L;
    this.staticLoad[1] = (W * a0) / L;
    for (let i = 0; i < 2; i++) {
      const tEff = Math.max(travel[i], 0.06);
      const Wi = this.staticLoad[i];
      this.k1[i] = Wi / (0.28 * tEff);
      this.c1[i] = 0.8 * tEff;
      this.travelTot[i] = travel[i] + RIDER_TRAVEL;
      const f1 = this.k1[i] * this.c1[i];
      this.k2[i] = (9 * Wi - f1) / (this.travelTot[i] - this.c1[i]);
      this.dampC[i] = 2 * Math.sqrt(this.k1[i] * (Wi / GRAVITY));
    }
  }

  /** Visual compression of the bike's own suspension for wheel i. */
  bikeTravel(i: number): number {
    const travel = i === 0 ? this.spec.travelRear : this.spec.travelFront;
    const tEff = Math.max(travel, 0.06);
    const c = this.comp[i];
    const c1 = this.c1[i];
    if (c <= c1) return c * (travel / tEff);
    return travel * (0.8 + 0.2 * (1 - Math.exp(-(c - c1) / 0.1)));
  }

  /** How far the rider's limbs are absorbing beyond the bike's suspension (m). */
  riderAbsorb(): number {
    return Math.max(0, (this.comp[0] - this.bikeTravel(0) + this.comp[1] - this.bikeTravel(1)) * 0.5);
  }

  /** Place the bike at rest on the ground. */
  reset(world: PhysWorld, x: number, z: number, yaw: number, speed: number): void {
    const t = world.terrain;
    this.yaw = yaw;
    const sinY = Math.sin(yaw);
    const cosY = Math.cos(yaw);
    const L = this.spec.wheelbase;
    const a = L * 0.47;
    // Same wheel envelope as the suspension uses, so the pose starts exactly on the ground.
    const r = this.spec.wheelRadius;
    let gr = -1e9;
    let gf = -1e9;
    for (let k = 0; k < ENVELOPE.length; k++) {
      const dx = ENVELOPE[k];
      const lift = Math.sqrt(r * r - dx * dx) - r;
      gr = Math.max(gr, t.heightAt(x - sinY * (a - dx), z - cosY * (a - dx)) + lift);
      gf = Math.max(gf, t.heightAt(x + sinY * (L - a + dx), z + cosY * (L - a + dx)) + lift);
    }
    this.grace = 0.6;
    this.pitch = Math.atan2(gf - gr, L);
    this.groundPitch = this.pitch;
    const sag = 0.28 * Math.max(this.spec.travelRear, 0.06);
    const gy = lerp(gr, gf, a / L);
    this.x = x;
    this.z = z;
    this.y = gy + this.spec.wheelRadius + (COM_HEIGHT - sag) * Math.cos(this.pitch);
    const cp = Math.cos(this.pitch);
    const sp = Math.sin(this.pitch);
    this.vx = sinY * cp * speed;
    this.vy = sp * speed;
    this.vz = cosY * cp * speed;
    this.lean = 0;
    this.yawRate = this.pitchRate = this.leanRate = 0;
    this.kappa = 0;
    this.steer = 0;
    this.comp[0] = this.comp[1] = sag;
    this.compVel[0] = this.compVel[1] = 0;
    this.contact[0] = this.contact[1] = true;
    this.wheelRate[0] = this.wheelRate[1] = speed / this.spec.wheelRadius;
    this.crouch = 0;
    this.charge = 0;
    this.shift = 0;
    this.whip = 0;
    this.whipRate = 0;
    this.airTime = 0;
    this.groundTime = 1;
    this.onGround = true;
    this.speed = this.speedFwd = speed;
    this.slip = 0;
    this.skid = 0;
    this.crashed = false;
    this.crashReason = null;
    this.airPitch = this.airYaw = 0;
    this.trick = 0;
    this.trickBlend = 0;
    this.trickPhase = 0;
    this.trickTime = 0;
    this.slideTime = 0;
    this.wasCrouch = false;
    this.steerCmd = 0;
    this.slideAngle = 0;
    this.push = 0;
    this.pumping = 0;
    this.reversing = false;
    this.chargeTime = 0;
    this.muEst = 1;
    this.latShare = 1;
    this.bank = 0;
    this.holdTime = 0;
    this.slideAllow = 0;
    this.stopTime = 0;
    this.pumpTime = 0;
    this.noseHold = 0;
    this.airLeanTime = 0;
    this.slopeAvg = this.pitch;
    this.events.length = 0;
  }

  private crash(reason: CrashReason): void {
    if (this.crashed) return;
    this.crashed = true;
    this.crashReason = reason;
    this.events.push({ type: 'crash', a: this.speed, b: 0, reason });
  }

  /** Suspension force for wheel i at compression c with compression rate cv. */
  private springForce(i: number, c: number, cv: number): number {
    const c1 = this.c1[i];
    let f = c <= c1 ? this.k1[i] * c : this.k1[i] * c1 + this.k2[i] * (c - c1);
    const zeta = cv > 0 ? 0.34 : 0.9;
    f += zeta * this.dampC[i] * cv;
    const tt = this.travelTot[i];
    if (c > tt) f += 280000 * (c - tt) + (cv > 0 ? 5200 * cv : 0);
    return f > 0 ? f : 0;
  }

  step(dt: number, inp: BikeInput, world: PhysWorld): void {
    if (this.crashed) return;
    if (this.grace > 0) this.grace -= dt;
    const wasGround = this.onGround;
    // Speed into the ground along its normal, taken before the wheels touch: what a landing is graded on.
    let approachVn = 0;
    if (!wasGround) {
      world.terrain.normalAt(this.x, this.z, tmpN);
      approachVn = Math.max(0, -(this.vx * tmpN.x + this.vy * tmpN.y + this.vz * tmpN.z));
    }
    const sub = 2;
    const h = dt / sub;
    let landVn = 0;
    for (let i = 0; i < sub; i++) {
      const vn = this.substep(h, inp, world);
      if (vn > landVn) landVn = vn;
      if (this.crashed) return;
    }
    this.wasCrouch = inp.crouch;

    const grounded = this.contact[0] || this.contact[1];
    if (grounded) {
      if (!wasGround) this.onLanding(Math.max(approachVn, landVn * 0.5), world);
      this.groundTime += dt;
      this.airTime = 0;
      this.onGround = true;
    } else {
      if (wasGround && this.airTime === 0) {
        this.takeoffX = this.x;
        this.takeoffZ = this.z;
        this.airPitch = 0;
        this.airYaw = 0;
        this.maxAirHeight = 0;
      }
      this.airTime += dt;
      this.airPitch += this.pitchRate * dt;
      this.airYaw += this.yawRate * dt;
      if (this.clearance > this.maxAirHeight) this.maxAirHeight = this.clearance;
      if (this.airTime > 0.1 && this.onGround) {
        this.onGround = false;
        this.groundTime = 0;
        this.events.push({ type: 'takeoff', a: this.speed, b: 0 });
      }
    }
    if (this.crashed) return;

    this.updateTrick(dt, inp);

    this.checkBodyHits(world);
    this.checkColliders(world, dt);
  }

  /** Lose (keep < 1) or gain (keep > 1) rolling speed in one go: heavy landings, cased jumps, boosts. */
  scrub(keep: number): void {
    this.vx *= keep;
    this.vz *= keep;
    if (keep < 1 && this.vy > 0) this.vy *= keep;
  }

  /**
   * Touchdown after real air. The landing is graded on how hard the bike meets the ground (a
   * down-slope that matches the arc is soft, flat ground from height is not), how well its pitch
   * matches the slope, and how straight it is. Sweet landings carry a little extra speed out, heavy
   * ones lose a chunk, and only the really bad ones are crashes.
   */
  private onLanding(vn: number, world: PhysWorld): void {
    const air = this.airTime;
    this.lastAirTime = air;
    this.lastAirDist = Math.hypot(this.x - this.takeoffX, this.z - this.takeoffZ);
    if (air < 0.16) return;
    const st = this.spec.stability;
    const sinY = Math.sin(this.yaw);
    const cosY = Math.cos(this.yaw);
    const t = world.terrain;
    const slope = Math.atan2(t.heightAt(this.x + sinY * 0.6, this.z + cosY * 0.6) - t.heightAt(this.x - sinY * 0.6, this.z - cosY * 0.6), 1.2);
    this.groundPitch = slope;
    const pitchErr = wrapAngle(this.pitch - slope);
    const hs = Math.hypot(this.vx, this.vz);
    const velHeading = Math.atan2(this.vx, this.vz);
    const yawErr = hs > 2.5 ? Math.abs(angleDelta(velHeading, this.yaw)) : 0;
    const whipErr = Math.abs(this.whip);
    if (pitchErr > 1.0 + 0.1 * st || pitchErr < -(0.82 + 0.1 * st)) return this.crash('landing');
    if (Math.cos(pitchErr) < 0.3) return this.crash('landing');
    if (yawErr > 0.72 + 0.08 * st || whipErr > 0.62) return this.crash('sideways');
    if (this.trickBlend > 0.45) return this.crash('trick');
    if (vn > LAND.crashVn + 0.6 * st && this.grace <= 0) return this.crash('slam');
    const misP = Math.abs(pitchErr);
    const misY = yawErr + whipErr * 0.6;
    let grade: LandGrade;
    if (vn <= LAND.sweetVn && misP <= LAND.sweetPitch && misY <= LAND.sweetYaw && air >= 0.4) grade = 'sweet';
    else if (vn <= LAND.cleanVn + 0.4 * st && misP <= LAND.cleanPitch && misY <= LAND.cleanYaw) grade = 'clean';
    else grade = 'heavy';
    if (grade === 'sweet') {
      this.scrub(1 + Math.min(0.04, 0.6 / Math.max(hs, 1)));
    } else if (grade === 'heavy') {
      const loss = 0.1 + 0.055 * Math.max(0, vn - LAND.cleanVn) + 0.3 * Math.max(0, misP - LAND.cleanPitch) + 0.25 * Math.max(0, misY - LAND.cleanYaw);
      this.scrub(1 - clamp(loss, 0.1, 0.4));
    }
    // A crooked landing scrubs speed and snaps the heading back onto the direction of travel.
    if (yawErr > 0.2) {
      this.scrub(1 - clamp((yawErr - 0.2) * 0.7, 0, 0.4));
      this.yaw += angleDelta(this.yaw, velHeading) * 0.6;
    }
    this.yawRate = 0;
    const land: Landing = { grade, air, dist: this.lastAirDist, height: this.maxAirHeight, impact: vn, pitchErr, yawErr: misY, slope };
    this.events.push({ type: 'land', a: vn, b: grade === 'sweet' ? 1 : grade === 'clean' ? 0.75 : 0.4, land });
  }

  /** Advance one substep. Returns the largest normal approach speed of a newly touching wheel. */
  private substep(h: number, inp: BikeInput, world: PhysWorld): number {
    const sp = this.spec;
    const terrain = world.terrain;
    const M = sp.mass;
    const inertia = M * 0.42 * 0.42;
    const r = sp.wheelRadius;
    const L = sp.wheelbase;
    const grounded0 = this.contact[0] || this.contact[1];

    // --- Rider posture ---------------------------------------------------------------------------
    this.crouch = approach(this.crouch, inp.crouch ? 1 : 0, h / (inp.crouch ? 0.2 : 0.075));
    const shiftTarget = clamp(-inp.lean * 0.17 + (grounded0 ? inp.brake * 0.13 : 0), -0.14, 0.26);
    this.shift = damp(this.shift, shiftTarget, 14, h);
    const a = L * 0.47 - this.shift;
    const b = L - a;
    const hc = COM_HEIGHT - 0.12 * this.crouch;

    const sinY = Math.sin(this.yaw);
    const cosY = Math.cos(this.yaw);
    const sinP = Math.sin(this.pitch);
    const cosP = Math.cos(this.pitch);
    // Body axes in world space: forward F, up U; heading f = (sinY, 0, cosY), left l = (cosY, 0, -sinY).
    const Fx = sinY * cosP;
    const Fy = sinP;
    const Fz = cosY * cosP;
    const Ux = -sinY * sinP;
    const Uy = cosP;
    const Uz = -cosY * sinP;

    let fx = 0;
    let fy = -M * GRAVITY;
    let fz = 0;
    let torque = 0;
    let nSumX = 0;
    let nSumY = 0;
    let nSumZ = 0;
    let nTot = 0;
    let landVn = 0;
    const gH = [0, 0];
    const cu = [0, 0];
    const cv = [0, 0];
    let minClear = 1e9;

    // --- Suspension -------------------------------------------------------------------------------
    for (let i = 0; i < 2; i++) {
      const xi = i === 0 ? -a : b;
      const px = this.x + Fx * xi - Ux * hc;
      const py = this.y + Fy * xi - Uy * hc;
      const pz = this.z + Fz * xi - Uz * hc;
      // Envelope of a wheel-sized circle rolling over the heightfield.
      let g = -1e9;
      for (let k = 0; k < ENVELOPE.length; k++) {
        const dx = ENVELOPE[k];
        const hh = terrain.heightAt(px + sinY * dx, pz + cosY * dx) + Math.sqrt(r * r - dx * dx) - r;
        if (hh > g) g = hh;
      }
      gH[i] = g;
      const clear = py - r - g;
      if (clear < minClear) minClear = clear;
      const prev = this.comp[i];
      let need = Uy > 0.2 ? (g + r - py) / Math.max(Uy, 0.35) : -1;
      if (need > 0) {
        if (need > this.travelTot[i] + 0.35) need = this.travelTot[i] + 0.35;
        let cvel = (need - prev) / h;
        cvel = clamp(cvel, -30, 30);
        terrain.normalAt(px, pz, tmpN);
        const nDotU = Math.max(0.4, tmpN.x * Ux + tmpN.y * Uy + tmpN.z * Uz);
        const fs = this.springForce(i, need, cvel);
        const N = fs / nDotU;
        if (!this.contact[i] && cvel > landVn) landVn = cvel;
        if (need > this.travelTot[i] && cvel > 2.2 && prev <= this.travelTot[i]) {
          this.events.push({ type: 'bottom', a: cvel, b: i });
          if (cvel > TUNE.slam + 0.8 * sp.stability && this.grace <= 0) {
            this.comp[i] = need;
            this.crash('slam');
            return landVn;
          }
        }
        this.comp[i] = need;
        this.compVel[i] = cvel;
        this.contact[i] = true;
        this.load[i] = N;
        this.wheelSurface[i] = terrain.surfaceAt(px, pz);
        fx += tmpN.x * N;
        fy += tmpN.y * N;
        fz += tmpN.z * N;
        // Contact point relative to the centre of mass, in heading-plane coordinates.
        const rx = px + Ux * need - tmpN.x * r - this.x;
        const ry = py + Uy * need - tmpN.y * r - this.y;
        const rz = pz + Uz * need - tmpN.z * r - this.z;
        const ru = rx * sinY + rz * cosY;
        cu[i] = ru;
        cv[i] = ry;
        const Fu = (tmpN.x * sinY + tmpN.z * cosY) * N;
        torque += ru * tmpN.y * N - ry * Fu;
        nSumX += tmpN.x * N;
        nSumY += tmpN.y * N;
        nSumZ += tmpN.z * N;
        nTot += N;
      } else {
        // Wheel hangs free; the strut extends quickly.
        this.comp[i] = Math.max(0, prev - 2.4 * h);
        this.compVel[i] = 0;
        this.contact[i] = false;
        this.load[i] = 0;
      }
    }
    this.clearance = Math.max(0, minClear);
    const rearC = this.contact[0];
    const frontC = this.contact[1];
    const grounded = rearC || frontC;

    let nX = 0;
    let nY = 1;
    let nZ = 0;
    if (nTot > 1) {
      const inv = 1 / Math.hypot(nSumX, nSumY, nSumZ);
      nX = nSumX * inv;
      nY = nSumY * inv;
      nZ = nSumZ * inv;
      this.nx = nX;
      this.ny = nY;
      this.nz = nZ;
    }

    const vf = this.vx * sinY + this.vz * cosY;
    const hSpeed = Math.hypot(this.vx, this.vz);
    const spd = Math.hypot(hSpeed, this.vy);
    const gamma = Math.atan2(this.vy, Math.max(hSpeed, 0.5));
    if (rearC && frontC) this.groundPitch = Math.atan2(gH[1] - gH[0], L * Math.max(0.5, cosP));

    if (rearC && frontC) this.slopeAvg = damp(this.slopeAvg, this.groundPitch, 0.9, h);
    // How much steeper downhill the ground is here than the trail has been lately: the back side of a
    // roller or a landing, where pushing the bike into the ground pays back as speed.
    const backside = rearC && frontC ? clamp(this.slopeAvg - this.groundPitch, 0, 0.3) : 0;
    const fwdLean = Math.max(0, inp.lean);
    const cornering = smoothstep(0.2, 0.45, Math.abs(this.lean));

    // --- Tyre forces ------------------------------------------------------------------------------
    let longTotal = 0;
    let muSum = 0;
    let slipAngle = 0;
    let over = 0;
    let shareNow = 1;
    this.skid = 0;
    this.pumping = 0;
    if (grounded) {
      // Ground tangent along the heading.
      const fDotN = sinY * nX + cosY * nZ;
      let tx = sinY - nX * fDotN;
      let ty = -nY * fDotN;
      let tz = cosY - nZ * fDotN;
      const tInv = 1 / Math.max(1e-4, Math.hypot(tx, ty, tz));
      tx *= tInv;
      ty *= tInv;
      tz *= tInv;
      const tu = tx * sinY + tz * cosY;
      const dir = vf >= 0 ? 1 : -1;
      // Holding the brake at a standstill lets the bike roll back slowly.
      if (inp.brake > 0.5 && inp.pedal < 0.1) {
        if (Math.abs(vf) < 0.45) this.stopTime += h;
      } else {
        this.stopTime = 0;
        this.reversing = false;
      }
      if (this.stopTime > 0.3) this.reversing = true;
      for (let i = 0; i < 2; i++) {
        if (!this.contact[i]) continue;
        const N = this.load[i];
        const sProps = world.surfaces[this.wheelSurface[i]] ?? world.surfaces[Surface.Dirt];
        const mu = sProps.grip * sp.grip * world.gripScale;
        muSum += mu * N;
        let fl = 0;
        if (this.reversing) {
          if (i === 0) fl += clamp((-REVERSE_SPEED - vf) * M * 3, -0.22 * M * GRAVITY, 0.22 * M * GRAVITY);
        } else {
          if (i === 0 && inp.pedal > 0 && inp.brake < 0.05) {
            const fade = 1 - smoothstep(SPEED_MODEL.fade0, SPEED_MODEL.fade1, vf);
            const drive = inp.pedal * Math.min((sp.power * SPEED_MODEL.power) / Math.max(Math.abs(vf), 1.6), SPEED_MODEL.launch * M) * fade;
            fl += Math.min(drive, mu * N);
          }
          if (inp.brake > 0) {
            let fb = inp.brake * mu * N * BRAKE_GRIP;
            if (i === 1 && inp.lean < 0.35) fb *= smoothstep(0.05, 0.4, this.load[0] / this.staticLoad[0]);
            if (Math.abs(vf) < 0.4) fb = Math.min(fb, ((M * Math.abs(vf)) / h) * 0.5);
            fl -= dir * fb;
            if (i === 0 && inp.brake > 0.85 && Math.abs(vf) > 3) this.skid = clamp((inp.brake - 0.85) / 0.15, 0, 1);
          }
        }
        fl -= dir * sProps.rolling * sp.rolling * N * smoothstep(0.02, 0.6, Math.abs(vf));
        fl -= sProps.drag * vf * (N / Math.max(1, this.staticLoad[i]));
        longTotal += fl;
        fx += tx * fl;
        fy += ty * fl;
        fz += tz * fl;
        torque += cu[i] * ty * fl - cv[i] * tu * fl;
      }

      // Pumping with the weight: a push forward into a backside adds to the pull of the slope for a
      // moment. Each push is spent after half a second, so it has to be timed, not held.
      if (fwdLean > 0.3) this.pumpTime += h;
      else this.pumpTime = 0;
      if (backside > 0.03 && fwdLean > 0.3 && this.pumpTime < PUMP_TIME && vf > 2) {
        const aP = GRAVITY * PUMP_GAIN * backside * fwdLean * (1 - this.pumpTime / PUMP_TIME);
        fx += tx * M * aP;
        fy += ty * M * aP;
        fz += tz * M * aP;
        this.pumping = clamp(aP / 3, 0, 1);
      }

      // Lateral grip. The tyres supply what the turn needs beyond what the tilt of the ground already
      // gives, and pull any sideways slip back onto the heading, up to what the friction allows.
      const lxh = cosY;
      const lzh = -sinY;
      const lDotN = lxh * nX + lzh * nZ;
      let lgx = lxh - nX * lDotN;
      let lgy = -nY * lDotN;
      let lgz = lzh - nZ * lDotN;
      const lInv = 1 / Math.max(1e-4, Math.hypot(lgx, lgy, lgz));
      lgx *= lInv;
      lgy *= lInv;
      lgz *= lInv;
      const vl = this.vx * lgx + this.vy * lgy + this.vz * lgz;
      const fMax = muSum;
      const use = fMax > 1 ? clamp(longTotal / fMax, -1, 1) : 0;
      shareNow = Math.sqrt(Math.max(0.2, 1 - 0.5 * use * use));
      let latMax = fMax * shareNow;
      // A locked rear tyre gives up side grip; weight over the front finds a little more in a corner.
      if (this.skid > 0) latMax *= 1 - SKID_LOSS * this.skid;
      if (rearC && frontC) latMax *= 1 + FWD_GRIP * fwdLean * cornering;
      const cosB = Math.sqrt(Math.max(0.25, 1 - lDotN * lDotN));
      const fromGround = nSumX * lxh + nSumZ * lzh;
      const need = (M * vf * this.yawRate - fromGround) / cosB;
      const want = need - (M * vl) / Math.max(0.045, 2 * h);
      const fLat = clamp(want, -latMax, latMax);
      fx += lgx * fLat;
      fy += lgy * fLat;
      fz += lgz * fLat;
      this.slip = vl;
      this.gripUse = latMax > 1 ? Math.abs(want) / latMax : 0;
      slipAngle = Math.atan2(vl, Math.max(1.5, Math.abs(vf)));
      // How far the turn being asked for is beyond the tyres (not counting the slide itself).
      const needCmd = Math.abs((M * vf * vf * this.kappa - fromGround) / cosB);
      over = latMax > 1 ? clamp((needCmd - latMax) / latMax, 0, 1) : 0;
      // Only a long, wild slide at speed ends in a washout.
      if (Math.abs(slipAngle) > 0.7 && spd > 6.5 && rearC && frontC) this.slideTime += h;
      else this.slideTime = Math.max(0, this.slideTime - h * 2);
      if (this.slideTime > 0.5) {
        this.crash('washout');
        return landVn;
      }
    } else {
      this.slip = 0;
      this.gripUse = 0;
      this.slideTime = 0;
      this.pumpTime = 0;
    }

    // Aerodynamic drag.
    const dragK = 0.5 * 1.2 * sp.dragArea * SPEED_MODEL.aero * (1 - 0.12 * this.crouch);
    fx -= dragK * spd * this.vx;
    fy -= dragK * spd * this.vy;
    fz -= dragK * spd * this.vz;

    // --- Steering and yaw -------------------------------------------------------------------------
    // One law. The steering input sets how far the rider leans, and the lean sets the turn:
    // yaw rate = g tan(lean) / v. A full input leans as far as the tyres and the bank under them
    // can hold right now, so a held key carves at the limit and a tap is a nudge. A key is ramped
    // in and out; a stick (or the autopilot) is used as it is.
    {
      const target = grounded ? clamp(inp.steer, -1, 1) : 0;
      const c = this.steerCmd;
      if (inp.analog) {
        this.steerCmd = damp(c, target, 45, h);
      } else {
        let rate: number;
        if (c !== 0 && target * c < 0) rate = STEER_REVERSE;
        else if (Math.abs(target) < Math.abs(c)) rate = STEER_RELEASE;
        else rate = STEER_ATTACK * (1.6 - 0.9 * Math.abs(c)) * this.steerSens;
        this.steerCmd = approach(c, target, rate * h);
      }
    }
    if (grounded) {
      const vAbs = Math.max(Math.abs(vf), 0.5);
      const cmd = this.steerCmd;
      const dirn = cmd !== 0 ? Math.sign(cmd) : this.lean >= 0 ? 1 : -1;
      // A smoothed view of the grip under the tyres, the share of it braking leaves over, and the bank.
      if (nTot > 1) this.muEst = damp(this.muEst, muSum / nTot, 8, h);
      this.latShare = damp(this.latShare, shareNow, 14, h);
      this.bank = damp(this.bank, clamp((nX * cosY - nZ * sinY) / Math.max(nY, 0.3), -1, 1), 10, h);
      const tyre = HOLD_GRIP * this.muEst * this.latShare * (1 + FWD_GRIP * fwdLean);
      const aBar = (vAbs * vAbs) / TURN_RADIUS_MIN;
      const aGripL = GRAVITY * Math.max(0.1, tyre + clamp(this.bank, -0.3, 0.9));
      const aGripR = GRAVITY * Math.max(0.1, tyre + clamp(-this.bank, -0.3, 0.9));
      this.aFullL = Math.min(aGripL, aBar);
      this.aFullR = Math.min(aGripR, aBar);
      const aFull = dirn > 0 ? this.aFullL : this.aFullR;
      const before = this.lean;
      this.lean = damp(this.lean, Math.atan((cmd * aFull) / GRAVITY), LEAN_FOLLOW, h);
      this.leanRate = (this.lean - before) / h;
      // Below a jogging pace the bars steer directly.
      const w = smoothstep(1.5, 3.5, vAbs);
      let kappa = lerp(cmd / TURN_RADIUS_MIN, (GRAVITY * Math.tan(this.lean)) / (vAbs * vAbs), w);
      kappa = clamp(kappa, -1 / TURN_RADIUS_MIN, 1 / TURN_RADIUS_MIN) * (frontC ? 1 : 0.35);
      this.kappa = kappa;
      // Slides. The heading is held to the direction of travel plus the slide the rider has asked
      // for: a locked rear wheel in a turn steps the back out, so does keeping full lock on at the
      // limit, and so does asking the tyres for more than they have. All of it scrubs speed, and all
      // of it comes back when the input is released.
      // (A berm holds the bike: the push only comes on ground that is close to flat.)
      const atLimit = Math.abs(cmd) > 0.985 && vAbs > 5 && (dirn > 0 ? aGripL : aGripR) < aBar && dirn * this.bank < 0.2;
      this.holdTime = atLimit ? this.holdTime + h : 0;
      const pushing = this.holdTime > PUSH_DELAY;
      this.push = approach(this.push, pushing ? 1 : 0, h / (pushing ? 0.5 : 0.2));
      const allow = Math.min(SLIDE_MAX, this.skid * SKID_ANGLE * Math.abs(cmd) + this.push * PUSH_ANGLE + over * SAT_ANGLE);
      this.slideAllow = damp(this.slideAllow, allow, 10, h);
      this.yawRate = vf * kappa + SLIDE_ALIGN * (slipAngle + dirn * this.slideAllow) * smoothstep(1.5, 4, vAbs);
      this.slideAngle = -slipAngle;
    } else {
      const velHeading = Math.atan2(this.vx, this.vz);
      if (Math.abs(inp.spin) > 0.15) {
        this.yawRate = approach(this.yawRate, inp.spin * 6.4 * sp.airControl, 21 * sp.airControl * h);
      } else {
        const err = angleDelta(this.yaw, velHeading);
        if (Math.abs(err) < 0.85 && hSpeed > 2) {
          const acc = clamp(34 * err - 10 * this.yawRate, -28, 28);
          this.yawRate += acc * h;
        } else {
          this.yawRate *= 1 - 0.35 * h;
        }
      }
      this.kappa = damp(this.kappa, 0, 6, h);
      // The bike comes back upright in the air.
      this.leanRate += (36 * -this.lean - 2 * 0.9 * 6 * this.leanRate) * h;
      this.lean += this.leanRate * h;
      this.holdTime = 0;
      this.push = 0;
      this.slideAllow = 0;
      this.slideAngle = 0;
    }
    this.yaw += this.yawRate * h;
    // Handlebars: into the turn, and opposite lock while the back end is out.
    this.steer = damp(this.steer, clamp(Math.atan(L * this.kappa) * 2.2 + this.steerCmd * 0.12 - this.slideAngle * 0.9, -0.75, 0.75), 18, h);

    // --- Whip -------------------------------------------------------------------------------------
    {
      let target = grounded ? 0 : inp.whip * 1.05;
      // Bringing the bike back straight is the rider's job; reflex only takes the worst off a late one.
      if (!grounded && this.vy < -0.5) target *= 0.4 + 0.6 * smoothstep(0.1, 0.42, this.clearance / -this.vy);
      const w = grounded ? 17 : 10.5;
      this.whipRate += (w * w * (target - this.whip) - 2 * 0.82 * w * this.whipRate) * h;
      this.whip += this.whipRate * h;
    }

    // --- Pitch control (the rider's weight) -------------------------------------------------------
    if (grounded) {
      let target: number;
      let limit: number;
      let kp = 700;
      // Weight forward has to be held for a moment before the rear wheel comes up, so a quick push
      // is a pump and a hold is a nose wheelie.
      this.airLeanTime = 0;
      this.noseHold = fwdLean > 0.2 ? this.noseHold + h : 0;
      const nose = fwdLean * smoothstep(0.12, 0.32, this.noseHold) * (1 - cornering);
      if (inp.lean < -0.2 && rearC) {
        // Manual: balance the centre of mass over the rear contact patch.
        const hTot = hc + r - this.comp[0];
        const slopeRear = Math.atan2(-(nX * sinY + nZ * cosY), nY);
        target = slopeRear + Math.atan2(a, hTot) * Math.min(1, -inp.lean) * 1.02;
        limit = 620;
        kp = 1000;
      } else if (nose > 0.05 && frontC && Math.abs(vf) > 1.5) {
        // Nose wheelie (a stoppie under braking): most of the way to balancing over the front wheel.
        const hTot = hc + r - this.comp[1];
        const slopeFront = Math.atan2(-(nX * sinY + nZ * cosY), nY);
        target = slopeFront - Math.atan2(b, hTot) * Math.min(1, nose) * 0.78;
        limit = 620;
        kp = 1000;
      } else {
        target = rearC && frontC ? this.groundPitch : clamp(gamma, -0.9, 0.9);
        limit = 300 + 80 * sp.stability;
      }
      const err = wrapAngle(target - this.pitch);
      torque += clamp(kp * err - 190 * this.pitchRate, -limit, limit);
    } else if (Math.abs(inp.lean) > 0.05) {
      // In the air the weight turns the bike: a tap trims the nose, a hold is a flip.
      this.airLeanTime += h;
      const build = AIR_PITCH_ACCEL * clamp(AIR_PITCH_SOFT + this.airLeanTime / AIR_PITCH_GROW, AIR_PITCH_SOFT, 1);
      this.pitchRate = approach(this.pitchRate, -inp.lean * AIR_PITCH_RATE * sp.airControl, build * sp.airControl * h);
    } else {
      this.airLeanTime = 0;
      // Hands off, the rotation settles and a light touch of help eases the nose towards the arc and
      // then the landing. Matching the landing properly is up to the rider.
      let target = gamma * 0.8;
      if (this.vy < -0.5) {
        const tImpact = this.clearance / -this.vy;
        if (tImpact < 0.6) {
          const lx = this.x + this.vx * tImpact;
          const lz = this.z + this.vz * tImpact;
          const g0 = terrain.heightAt(lx - sinY * 0.6, lz - cosY * 0.6);
          const g1 = terrain.heightAt(lx + sinY * 0.6, lz + cosY * 0.6);
          const slope = Math.atan2(g1 - g0, 1.2);
          target = lerp(target, slope, 1 - smoothstep(0.12, 0.6, tImpact));
        }
      }
      const err = wrapAngle(target - this.pitch);
      if (Math.abs(err) < 1.15) {
        const help = clamp(TUNE.airAssist * err, -TUNE.airAssistMax, TUNE.airAssistMax) * sp.airControl;
        this.pitchRate += (help - this.pitchRate / AIR_SETTLE) * h;
      } else {
        this.pitchRate *= 1 - 0.2 * h;
      }
    }

    // --- Preload and pop --------------------------------------------------------------------------
    if (inp.crouch) {
      this.chargeTime = Math.min(PRELOAD_TIME, this.chargeTime + h);
      const u = 1 - this.chargeTime / PRELOAD_TIME;
      this.charge = 1 - u * u;
    } else if (this.wasCrouch && this.charge > 0) {
      if (grounded || this.airTime < 0.09) {
        const c = this.charge;
        // On a backside the push goes into the ground and comes back as speed, not height.
        const plant = clamp(backside / 0.12, 0, 1);
        const dv = sp.hop * (POP.min + POP.gain * c) * (1 - 0.8 * plant);
        // A pop adds a fixed amount of energy, so it adds less to a launch that is already steep.
        const up0 = Math.max(0, this.vy);
        const dvUp = dv * nY;
        const gain = (Math.sqrt(up0 * up0 + dvUp * dvUp) - up0) / Math.max(0.3, nY);
        this.vx += nX * gain;
        this.vy += nY * gain;
        this.vz += nZ * gain;
        if (inp.lean < 0.3) this.pitchRate += 0.55 * c * (1 - plant);
        if (plant > 0.2 && vf > 2) {
          const add = sp.hop * PUMP_POP * Math.sqrt(c) * clamp(backside / 0.2, 0, 1);
          const cg = Math.cos(this.groundPitch);
          this.vx += sinY * cg * add;
          this.vy += Math.sin(this.groundPitch) * add;
          this.vz += cosY * cg * add;
          this.pumping = 1;
          this.events.push({ type: 'pump', a: add, b: 0 });
        }
        this.events.push({ type: 'hop', a: c, b: 0 });
      }
      this.charge = 0;
      this.chargeTime = 0;
      this.wasCrouch = false;
    } else {
      this.chargeTime = 0;
    }

    // --- Integrate --------------------------------------------------------------------------------
    const inv = 1 / M;
    this.vx += fx * inv * h;
    this.vy += fy * inv * h;
    this.vz += fz * inv * h;
    this.pitchRate += (torque / inertia) * h;
    this.pitchRate = clamp(this.pitchRate, -14, 14);
    this.x += this.vx * h;
    this.y += this.vy * h;
    this.z += this.vz * h;
    this.pitch += this.pitchRate * h;

    this.speed = Math.hypot(this.vx, this.vy, this.vz);
    this.speedFwd = this.vx * Math.sin(this.yaw) + this.vz * Math.cos(this.yaw);

    // --- Wheels and drivetrain (visual + audio state) ---------------------------------------------
    for (let i = 0; i < 2; i++) {
      if (this.contact[i]) {
        const locked = inp.brake > 0.85 && i === 0 && this.skid > 0.5 ? 0.25 : 1;
        this.wheelRate[i] = (this.speedFwd / r) * locked;
      } else {
        const hold = i === 0 && inp.pedal > 0 ? 1 : 0;
        this.wheelRate[i] *= 1 - (inp.brake > 0.2 ? 14 : 0.25) * h * (1 - hold);
      }
      this.wheelSpin[i] += this.wheelRate[i] * h;
    }
    if (inp.pedal > 0.05 && inp.brake < 0.05 && this.speedFwd < SPEED_MODEL.fade1 && !this.reversing) {
      this.pedalHold = 0.18;
      this.crankRate = damp(this.crankRate, clamp((Math.max(this.speedFwd, 1.5) / r) * 0.36, 4, 13), 10, h);
    } else {
      this.pedalHold -= h;
      this.crankRate = damp(this.crankRate, 0, 9, h);
    }
    this.crank += this.crankRate * h;
    if (this.pedalHold <= 0 && this.crankRate < 0.5) {
      // Coasting: ease the cranks level.
      const level = Math.round(this.crank / Math.PI) * Math.PI;
      this.crank = damp(this.crank, level, 7, h);
    }
    return landVn;
  }

  /** Held-pose and rotation tricks. Rotation tricks always finish the turn they started. */
  private updateTrick(dt: number, inp: BikeInput): void {
    const air = !this.onGround && this.airTime > 0.12;
    const want = air ? inp.trick : 0;
    if (this.trick === 0) {
      if (want === 0) return;
      this.trick = want;
      this.trickPhase = 0;
      this.trickTime = 0;
      this.trickBlend = 0;
    }
    const id = this.trick;
    const held = want === id;
    const rotation = id === TRICK_TAILWHIP || id === TRICK_BARSPIN;
    let target = held ? 1 : 0;
    if (rotation) {
      const period = (id === TRICK_TAILWHIP ? 0.6 : 0.4) / Math.sqrt(this.spec.airControl);
      const next = Math.max(1, Math.ceil(this.trickPhase - 1e-4));
      if (held) this.trickPhase += dt / period;
      else if (this.trickPhase < next - 1e-4) this.trickPhase = Math.min(next, this.trickPhase + dt / period);
      const frac = this.trickPhase - Math.floor(this.trickPhase + 1e-4);
      target = held || frac > 1e-3 ? 1 : 0;
    } else if (this.trickBlend > 0.8) {
      this.trickTime += dt;
    }
    this.trickBlend = approach(this.trickBlend, target, dt / (target ? 0.15 : 0.19));
    if (this.trickBlend <= 0 && target === 0) {
      const value = rotation ? Math.floor(this.trickPhase + 0.02) : this.trickTime;
      if (value > (rotation ? 0.5 : 0.2)) this.events.push({ type: 'trick', a: id, b: value });
      this.trick = 0;
      this.trickPhase = 0;
      this.trickTime = 0;
    }
  }

  private checkBodyHits(world: PhysWorld): void {
    const t = world.terrain;
    const sinY = Math.sin(this.yaw);
    const cosY = Math.cos(this.yaw);
    const sinP = Math.sin(this.pitch);
    const cosP = Math.cos(this.pitch);
    const Ux = -sinY * sinP;
    const Uy = cosP;
    const Uz = -cosY * sinP;
    // Helmet.
    const hx = this.x + Ux * 0.62;
    const hy = this.y + Uy * 0.62;
    const hz = this.z + Uz * 0.62;
    if (hy < t.heightAt(hx, hz) + 0.1) return this.crash('head');
    if (this.onGround) {
      const rel = wrapAngle(this.pitch - this.groundPitch);
      if (this.contact[0] && !this.contact[1] && rel > 1.12) return this.crash('loopout');
      if (this.contact[1] && !this.contact[0] && rel < -0.95) return this.crash('endo');
    }
    // Centre of mass through the floor (upside-down landings and the like).
    if (this.y < t.heightAt(this.x, this.z) + 0.28) return this.crash('landing');
    if (this.y < t.waterLevel - 0.1) return this.crash('water');
  }

  private checkColliders(world: PhysWorld, dt: number): void {
    const grid = world.colliders;
    if (!grid || this.crashed) return;
    const sinY = Math.sin(this.yaw);
    const cosY = Math.cos(this.yaw);
    const half = this.spec.wheelbase * 0.5;
    const baseY = this.y - COM_HEIGHT - this.spec.wheelRadius;
    let nearest = 1e9;
    grid.query(this.x, this.z, half + 1.2, (c) => {
      if (this.crashed) return;
      if (baseY > c.y + c.h) return;
      // Closest point on the bike's centre segment to the obstacle.
      const dx = c.x - this.x;
      const dz = c.z - this.z;
      const along = clamp(dx * sinY + dz * cosY, -half, half);
      const px = this.x + sinY * along;
      const pz = this.z + cosY * along;
      const ox = px - c.x;
      const oz = pz - c.z;
      const dist = Math.hypot(ox, oz);
      const reach = c.r + 0.3;
      if (dist - c.r < nearest) nearest = dist - c.r;
      if (dist >= reach) return;
      const nx = dist > 1e-4 ? ox / dist : -sinY;
      const nz = dist > 1e-4 ? oz / dist : -cosY;
      const vn = -(this.vx * nx + this.vz * nz);
      if (vn > 4.2) {
        this.crash(c.kind === 'tree' ? 'tree' : 'rock');
        return;
      }
      // Slow contact: push out and bleed speed.
      const push = reach - dist;
      this.x += nx * push;
      this.z += nz * push;
      if (vn > 0) {
        this.vx += nx * vn * 1.25;
        this.vz += nz * vn * 1.25;
        this.vx *= 0.9;
        this.vz *= 0.9;
        this.events.push({ type: 'bonk', a: vn, b: 0 });
      }
    });
    void dt;
    if (nearest < 0.95 && nearest > 0.3 && this.speed > 8) this.events.push({ type: 'nearmiss', a: nearest, b: this.speed });
  }
}
