// Autopilot rider. Used for trail validation, medal calibration, the attract-mode demo and
// the built-in pace ghost.
import { clamp, smoothstep } from '../core/math';
import { Bike, BikeInput } from './bike';
import { Trail } from './trail';

const pt = { x: 0, y: 0, z: 0 };

/**
 * Pure-pursuit steering towards a point on the centre line ahead, as a share of the steering the
 * bike has at this speed (-1..1).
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
  const kMax = Math.min(1 / 2.3, 12.8 / Math.max(0.25, v * v));
  return clamp(kappa / kMax, -1, 1);
}

/**
 * Steering assist for the player: a share `amount` of what the trail asks for, added to the rider's
 * own steering. A held key still decides the line; with no key the bike keeps to gentle curves by
 * itself. It lets go when the rider is well off the trail, crawling, or pointing the wrong way.
 */
export function steerAssist(trail: Trail, bike: Bike, s: number, d: number, amount: number): number {
  if (amount <= 0 || !bike.onGround) return 0;
  const v = bike.speedFwd;
  if (v < 2.5) return 0;
  const hw = trail.sample(trail.halfWidth, s);
  const off = Math.abs(d) - hw;
  if (off > 9) return 0;
  const along = Math.cos(bike.yaw - trail.headingAt(s));
  if (along < 0.25) return 0;
  const fade = (1 - smoothstep(3, 9, off)) * smoothstep(2.5, 5, v) * smoothstep(0.25, 0.6, along);
  return pursuitSteer(trail, bike, s) * amount * fade;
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

export class Autopilot {
  /** 1 = rides the designed pace; lower values brake earlier and pedal less. */
  skill = 1;

  constructor(private trail: Trail) {}

  update(bike: Bike, s: number, out: BikeInput): void {
    const trail = this.trail;
    const v = Math.max(0, bike.speedFwd);
    out.crouch = false;
    out.trick = 0;
    out.spin = 0;
    out.whip = 0;
    out.lean = 0;
    if (!bike.onGround) {
      out.steer = 0;
      out.pedal = 0;
      out.brake = 0;
      return;
    }
    out.steer = pursuitSteer(trail, bike, s);
    // Speed: follow the designed profile, looking a little ahead for braking.
    let target = trail.sample(trail.vDesign, s);
    for (let k = 1; k <= 3; k++) target = Math.min(target, trail.sample(trail.vDesign, Math.min(trail.length, s + k * (v * 0.25 + 1))));
    target *= this.skill;
    if (s > trail.finishS + 4) {
      out.pedal = 0;
      out.brake = 1;
      return;
    }
    out.brake = clamp((v - target * 1.01) / 1.1, 0, 1);
    out.pedal = v < target * 0.97 && out.brake === 0 ? 1 : 0;
  }
}
