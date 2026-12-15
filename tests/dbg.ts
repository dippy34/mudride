import { buildWorld } from '../src/world/world';
import type { CourseDef } from '../src/world/course';
import { BikePhysics } from '../src/bike/physics';
import { BIKES } from '../src/bike/specs';
import type { RideInput } from '../src/core/input';
const flat: CourseDef = {
  id: 'test', name: 'Test', subtitle: '', description: '', difficulty: 'easy', kind: 'freeride', biome: 'alpine', weather: 'clear', seed: 3,
  bounds: [-100, -100, 100, 100], terrain: () => 0,
  trails: [{ id: 'main', points: [[0, -90], [0, 90]], width: 4 }], spawn: { trail: 'main', s: 50 },
};
const DT = 1 / 240;
(async () => {
  const world = await buildWorld(flat);
  const bike = new BikePhysics(world, BIKES[0]);
  const sp = world.spawn;
  bike.reset(sp.x, sp.y, sp.z, sp.yaw, 8);
  const i: RideInput = { steer: 1, pedal: 0, brake: 0, lean: 0, spin: 0, pop: false, noHander: false, superman: false, barspinTap: false };
  for (let t = 0; t < 2; t += DT) {
    bike.step(DT, i);
    if (Math.round(t * 240) % 30 === 0) console.log(t.toFixed(2), 'v', bike.speed.toFixed(2), 'fwd', bike.forwardSpeed.toFixed(2), 'steer', (bike.steer * 57.3).toFixed(1), 'yawRate', bike.w.dot(bike.u).toFixed(3), 'wy', bike.w.y.toFixed(3), 'lean', (bike.lean * 57.3).toFixed(1), 'slipF', bike.wheels[0].slip.toFixed(2), 'slipR', bike.wheels[1].slip.toFixed(2), 'contact', bike.wheels.map((w) => w.contact ? 1 : 0).join(''), 'u', bike.u.toArray().map((x) => x.toFixed(2)).join(','));
  }
})();
