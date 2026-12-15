// Autopilot rider. Used for trail validation, medal calibration, the attract-mode demo and
// the built-in pace ghost.
import { clamp } from '../core/math';
import { Bike, BikeInput } from './bike';
import { Trail } from './trail';

const pt = { x: 0, y: 0, z: 0 };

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
    // Pure pursuit steering towards a point on the centerline ahead.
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
    out.steer = clamp(kappa / kMax, -1, 1);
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
