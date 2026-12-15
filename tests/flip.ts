import { buildWorld } from '../src/world/world';
import { BikePhysics } from '../src/bike/physics';
import { BIKES } from '../src/bike/specs';
import type { RideInput } from '../src/core/input';
import { testCourse } from './course';
const DT = 1 / 240;
(async () => {
  const world = await buildWorld(testCourse);
  const bike = new BikePhysics(world, BIKES[0]);
  const j2 = world.jumps[1];
  const p = world.main.pointAt(j2.sStart - 25);
  const d = world.main.dirAt(j2.sStart - 25);
  bike.reset(p.x, p.y + 1, p.z, Math.atan2(d.x, d.z), j2.speed);
  const ia: RideInput = { steer: 0, pedal: 0, brake: 0, lean: 0, spin: 0, pop: false, noHander: false, superman: false, barspinTap: false };
  let t = 0, last = -1;
  while (t < 5) {
    const near = world.main.nearest(bike.pos.x, bike.pos.z, 20)!;
    const s = near.s;
    ia.pedal = bike.speed < j2.speed - 0.2 ? 1 : 0;
    ia.pop = s > j2.sLip - 2.2 && s < j2.sLip - 0.2;
    ia.lean = !bike.grounded && bike.airTime > 0.1 && bike.airFlip < 4.6 ? -1 : 0;
    bike.step(DT, ia);
    for (const e of bike.events) console.log('   ev', t.toFixed(2), JSON.stringify(e).slice(0, 160));
    if (s > j2.sLip - 4 && t - last > 0.05) {
      last = t;
      const g = world.terrainHeight(bike.pos.x, bike.pos.z);
      console.log(t.toFixed(2), 's', s.toFixed(1), 'h', (bike.pos.y - g).toFixed(2), 'gr', bike.grounded ? 1 : 0, 'flip', (bike.airFlip * 57.3).toFixed(0), 'pitch', (bike.pitch * 57.3).toFixed(0), 'v', (bike.speed * 3.6).toFixed(1), 'vy', bike.vel.y.toFixed(2), 'wf', bike.wheels[0].contact ? 1 : 0, 'wr', bike.wheels[1].contact ? 1 : 0);
    }
    if (bike.crashed || s > j2.sKnuckle + 12) break;
    t += DT;
  }
})();
