// ---------------------------------------------------------------------------
// MUDRIDE — hands-off rider
//
// Used for the attract-mode loop behind the menus and by tools/calibrate.mjs to
// time the trails. It is deliberately competent rather than perfect: it reads
// the ground a short way ahead, commits to marked gaps, levels the bike for the
// landing, and takes a respawn when it bins one — the same information and the
// same options a player has.
// ---------------------------------------------------------------------------
import { clamp, clamp01, damp } from '../core/math.js';

export class AutoRider {
  constructor(seed = 0) {
    this.seed = seed;
    this.reset();
  }

  reset() {
    this.lean = 0;
    this.t = 0;
    this.commit = 0;        // metres of committed run-up remaining
  }

  // Work out, once per terrain, how fast the bike has to leave each lip to
  // clear the gap behind it. Ballistics from the lip angle and the far rim:
  //   dy = D tan(th) - g D^2 / (2 v^2 cos^2 th)
  launches(terrain) {
    if (terrain._launches) return terrain._launches;
    const list = [];
    for (const v of terrain.voids) {
      // The void edges sit part-way down the wall, so walk outward to find the
      // real lip and the real far rim before doing any ballistics.
      let lipX = v.x0, lipY = -Infinity;
      for (let x = v.x0 - 5; x <= v.x0 + 0.3; x += 0.1) {
        const y = terrain.heightAt(x);
        if (y > lipY) { lipY = y; lipX = x; }
      }
      let rimX = v.x1, rimY = -Infinity;
      for (let x = v.x1 - 0.3; x <= v.x1 + 5; x += 0.1) {
        const y = terrain.heightAt(x);
        if (y > rimY) { rimY = y; rimX = x; }
      }
      const th = Math.atan(terrain.slopeAt(lipX - 1.2));
      const D = Math.max(1, rimX - lipX), dy = rimY - lipY;
      const den = 2 * Math.cos(th) ** 2 * (D * Math.tan(th) - dy);
      const need = den > 0 ? Math.sqrt(9.81 * D * D / den) : 26;
      list.push({ x: lipX, need: Math.min(need, 26), D, dy, deg: th * 57.2958 });
    }
    list.sort((a, b) => a.x - b.x);
    terrain._launches = list;
    return list;
  }

  // The lip the rider is currently running at, if any.
  nextLaunch(terrain, x) {
    for (const l of this.launches(terrain)) {
      const d = l.x - x;
      if (d > -1 && d < 60) return { d, need: l.need };
    }
    return null;
  }

  // Returns the input axes for this frame.
  step(dt, bike, terrain) {
    this.t += dt;
    const b = bike.body;
    const air = !bike.grounded;
    const lip = this.nextLaunch(terrain, b.x);

    // look ahead by roughly the distance covered in half a second
    const ahead = b.x + Math.max(3.2, bike.forwardSpeed * 0.6);
    const slope = terrain.slopeAt(ahead);
    const v = bike.forwardSpeed;

    // --- throttle and brake -----------------------------------------------
    let throttle, brake = 0;
    if (lip && !air) {
      // Aim to arrive a little over the speed the gap needs — fast enough to
      // commit, slow enough that the landing is still a landing.
      const want = lip.need * 1.2 + 1.5;
      if (v < want) throttle = 1;
      else if (v > want * 1.22 && lip.d > 10) { throttle = 0; brake = 0.45; }
      else throttle = 0.35;
    } else {
      throttle = clamp01(0.80 - slope * 0.45 + Math.sin(this.t * 0.41 + this.seed) * 0.10);
      if (bike.speedKmh > 86) throttle *= 0.35;
    }

    // --- weight shift -----------------------------------------------------
    let want;
    if (air) {
      if (bike.airTime > 0.26) {
        // aim the bike at the slope it is about to meet, and stop rotating
        const target = Math.atan(terrain.slopeAt(b.x + bike.forwardSpeed * 0.4));
        want = clamp((target - b.a) * 2.4 - b.av * 0.55, -1, 1);
      } else {
        want = -0.12;
      }
    } else if (lip && lip.d < 3.5) {
      want = -0.22;                                   // light front off the edge
    } else {
      want = clamp(-slope * 1.3 + 0.10, -1, 1);
    }
    this.lean = damp(this.lean, want, 0.002, dt);

    // --- preload ----------------------------------------------------------
    const pump = !air && ((lip && lip.d > 1.5 && lip.d < 7) || slope < -0.16) ? 1 : 0;

    return { throttle, brake, lean: this.lean, pump, trick: 0 };
  }
}
