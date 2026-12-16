// Autopilot rider. Used for trail validation, medal calibration, the attract-mode demo and the
// built-in pace ghost. It rides the way the game asks a player to: it pedals to hold the pace the
// trail was built for, brakes for the tight corners, preloads up the face of a jump and lets go at
// the lip, and brings the nose to the landing while it is in the air.
import { GRAVITY, clamp, lerp, smoothstep, wrapAngle } from '../core/math';
import { AIR_PITCH_RATE, Bike, BikeInput, PRELOAD_TIME } from './bike';
import { Feature, POP, Trail } from './trail';

const pt = { x: 0, y: 0, z: 0 };

/**
 * Pure-pursuit steering towards a point on the centre line ahead, as a share of the cornering the
 * bike has right now (-1..1): the same scale as an analog steering input.
 */
export function pursuitSteer(trail: Trail, bike: Bike, s: number): number {
  const v = Math.max(0, bike.speedFwd);
  const look = clamp(1.6 + 0.42 * v, 3.2, 13);
  trail.pointAt(Math.min(trail.length, s + look), 0, pt);
  const dx = pt.x - bike.x;
  const dz = pt.z - bike.z;
  const sinY = Math.sin(bike.yaw);
  const cosY = Math.cos(bike.yaw);
  const left = dx * cosY - dz * sinY;
  const fwd = dx * sinY + dz * cosY;
  const d2 = Math.max(1, left * left + fwd * fwd);
  const kappa = (2 * left) / d2;
  const full = kappa >= 0 ? bike.aFullL : bike.aFullR;
  return clamp((kappa * Math.max(0.25, v * v)) / Math.max(0.1, full), -1, 1);
}

/**
 * Speed relative to what the trail just ahead was built for (1 = on pace). The designed speeds
 * already include the braking zones, so a short look-ahead covers the rider's reaction time.
 */
export function paceRatio(trail: Trail, s: number, v: number): number {
  let target = trail.sample(trail.vDesign, s);
  const reach = v * 0.45 + 2;
  for (let k = 1; k <= 3; k++) target = Math.min(target, trail.sample(trail.vDesign, Math.min(trail.length, s + (reach * k) / 3)));
  return v / Math.max(2, target);
}

/** Seconds a preload has to be held to reach the charge c (0..1). */
export function preloadTime(c: number): number {
  return PRELOAD_TIME * (1 - Math.sqrt(1 - clamp(c, 0, 1)));
}

export class Autopilot {
  /** 1 = rides the designed pace; lower values brake earlier and pedal less. */
  skill = 1;
  /** Preload let go of at the lip of a jump (0..1). The jumps are built for `POP.design`. */
  preload = POP.design;
  /** Distance (m) before the lip at which the preload is released: the front wheel is on the lip. */
  release = POP.lead;
  private jumps: Feature[];

  constructor(private trail: Trail) {
    this.jumps = trail.features.filter((f) => f.kind === 'table' || f.kind === 'double');
  }

  update(bike: Bike, s: number, out: BikeInput): void {
    const trail = this.trail;
    const v = Math.max(0, bike.speedFwd);
    out.analog = true;
    out.crouch = false;
    out.trick = 0;
    out.spin = 0;
    out.whip = 0;
    out.lean = 0;
    if (!bike.onGround) {
      out.steer = 0;
      out.pedal = 0;
      out.brake = 0;
      out.lean = this.airLean(bike, s);
      return;
    }
    out.steer = pursuitSteer(trail, bike, s);
    // Speed: follow the designed profile, looking a little ahead for braking.
    let target = trail.sample(trail.vDesign, s);
    for (let k = 1; k <= 3; k++) target = Math.min(target, trail.sample(trail.vDesign, Math.min(trail.length, s + k * (v * 0.25 + 1))));
    target *= this.skill;
    if (s > trail.finishS + 4) {
      out.pedal = 0;
      out.brake = 0.8;
      return;
    }
    // Short of locking the rear wheel: a skid gives up the grip the corner needs.
    out.brake = clamp((v - target * 1.015) / 1.3, 0, 0.8);
    out.pedal = v < target * 0.985 && out.brake === 0 ? 1 : 0;
    // Jumps: crouch on the way up the face and let go as the front wheel reaches the lip.
    if (this.preload > 0) {
      for (const f of this.jumps) {
        const toLip = (f.lipS ?? f.s0) - s;
        if (toLip < this.release || toLip > 40) continue;
        if (toLip - this.release < v * preloadTime(this.preload)) out.crouch = true;
        break;
      }
    }
  }

  /** Weight shift that brings the nose onto the arc and then onto the slope of the landing. */
  private airLean(bike: Bike, s: number): number {
    const trail = this.trail;
    const vh = Math.hypot(bike.vx, bike.vz);
    // Where and when the wheels come down, flying on along the trail.
    const y0 = trail.sample(trail.y, s) + bike.clearance;
    let tHit = 2;
    let sHit = Math.min(trail.length, s + vh * 2);
    for (let t = 0.04; t <= 2; t += 0.04) {
      const sT = Math.min(trail.length, s + vh * t);
      if (y0 + bike.vy * t - 0.5 * GRAVITY * t * t <= trail.sample(trail.y, sT)) {
        tHit = t;
        sHit = sT;
        break;
      }
    }
    const slope = Math.atan2(trail.sample(trail.y, sHit + 0.6) - trail.sample(trail.y, sHit - 0.6), 1.2);
    const arc = Math.atan2(bike.vy, Math.max(vh, 1));
    const target = lerp(arc * 0.85, slope, 1 - smoothstep(0.25, 0.6, tHit));
    const rate = clamp(7 * wrapAngle(target - bike.pitch), -4, 4);
    return clamp(-rate / (AIR_PITCH_RATE * bike.spec.airControl), -1, 1);
  }
}
