// Headless physics checks: run with `node tests/run.mjs sim`.
import { buildWorld } from '../src/world/world';
import { testCourse } from './course';
import { BikePhysics } from '../src/bike/physics';
import { BIKES } from '../src/bike/specs';
import type { RideInput } from '../src/core/input';

const flat = testCourse;

const inp = (): RideInput => ({ steer: 0, pedal: 0, brake: 0, lean: 0, spin: 0, pop: false, noHander: false, superman: false, barspinTap: false });
const DT = 1 / 240;

async function main() {
  const world = await buildWorld(flat);
  console.log('trail length', world.main.length.toFixed(1), 'jumps', world.jumps.map((j) => `${j.name}: lip@${j.sLip.toFixed(1)} knuckle@${j.sKnuckle.toFixed(1)} v=${(j.speed * 3.6).toFixed(1)}kmh h=${j.height}`).join(' | '));
  const bike = new BikePhysics(world, BIKES[0]);
  const check = (cond: boolean, what: string) => { if (!cond) { console.log(`FAIL: ${what}`); process.exitCode = 1; } };
  const sp = world.spawn;
  bike.reset(sp.x, sp.y, sp.z, sp.yaw, 0);
  // 1. rest
  const i0 = inp();
  for (let t = 0; t < 2; t += DT) bike.step(DT, i0);
  console.log('[rest] pos.y', bike.pos.y.toFixed(3), 'ground', world.terrainHeight(bike.pos.x, bike.pos.z).toFixed(3), 'comp', bike.wheels.map((w) => w.comp.toFixed(3)).join(','), 'speed', bike.speed.toFixed(2), 'pitch', (bike.pitch * 57.3).toFixed(1), 'crashed', bike.crashed);
  check(!bike.crashed && bike.speed < 0.3, 'bike settles at rest');
  // 2. pedal on slight downhill
  bike.reset(sp.x, sp.y, sp.z, sp.yaw, 0);
  const ip = inp(); ip.pedal = 1;
  let log = '';
  for (let t = 0; t <= 8; t += DT) {
    bike.step(DT, ip);
    if (Math.abs(t % 1) < DT) log += ` t${t.toFixed(0)}:${(bike.speed * 3.6).toFixed(1)}`;
    if (bike.crashed) { console.log('crashed', bike.crashReason); break; }
  }
  console.log('[pedal] km/h', log, 'z', bike.pos.z.toFixed(1));
  check(!bike.crashed && bike.speed * 3.6 > 15, 'pedalling reaches 15 km/h in 8 s');
  // 3. pop on flat
  bike.reset(sp.x, sp.y, sp.z, sp.yaw, 5);
  const iq = inp();
  let maxH = 0; const g0 = bike.pos.y;
  for (let t = 0; t < 2; t += DT) {
    iq.pop = t > 0.2 && t < 0.5;
    bike.step(DT, iq);
    const gy = world.terrainHeight(bike.pos.x, bike.pos.z);
    maxH = Math.max(maxH, bike.pos.y - gy);
    for (const e of bike.events) if (e.t !== 'impact') console.log('  ev', t.toFixed(2), JSON.stringify(e).slice(0, 160));
  }
  console.log('[pop] max COM above ground', maxH.toFixed(2), '(rest ~', (g0 - world.terrainHeight(sp.x, sp.z)).toFixed(2), ')', 'crashed', bike.crashed);
  check(!bike.crashed && maxH > g0 - world.terrainHeight(sp.x, sp.z) + 0.15, 'pop lifts the bike');
  // 4. steering circle
  bike.reset(sp.x, sp.y, sp.z, sp.yaw, 8);
  const is = inp(); is.steer = 1; is.pedal = 0.3;
  const yaw0 = bike.yaw;
  for (let t = 0; t < 2; t += DT) bike.step(DT, is);
  console.log('[steer] yaw change', ((bike.yaw - yaw0) * 57.3).toFixed(1), 'deg in 2s; speed', (bike.speed * 3.6).toFixed(1), 'lean', (bike.lean * 57.3).toFixed(1), 'crashed', bike.crashed);
  check(!bike.crashed && Math.abs(bike.yaw - yaw0) > 0.5, 'steering turns the bike');
  // 5. manual
  bike.reset(sp.x, sp.y, sp.z, sp.yaw, 6);
  const im = inp(); im.lean = -1;
  let maxPitch = 0, frontAirTime = 0;
  for (let t = 0; t < 3; t += DT) {
    bike.step(DT, im);
    maxPitch = Math.max(maxPitch, bike.pitch);
    if (!bike.wheels[0].contact && bike.wheels[1].contact) frontAirTime += DT;
    if (bike.crashed) { console.log('  manual crashed', bike.crashReason, t.toFixed(2)); break; }
  }
  console.log('[manual] max pitch', (maxPitch * 57.3).toFixed(1), 'front-up time', frontAirTime.toFixed(2), 'speed', (bike.speed * 3.6).toFixed(1));
  check(!bike.crashed && frontAirTime > 1, 'manual holds the front wheel up for 1 s');
  // 6. ride the jumps with an autopilot: speed control to design speed, pop at lips
  const ride = (label: string, popAtLip: boolean, trick?: (t: number, b: BikePhysics, i: RideInput) => void) => {
    bike.reset(sp.x, sp.y, sp.z, sp.yaw, 3);
    const ia = inp();
    let t = 0;
    const lands: string[] = [];
    while (t < 40) {
      const near = world.main.nearest(bike.pos.x, bike.pos.z, 20);
      const s = near ? near.s : 0;
      const nextJ = world.jumps.find((j) => j.sLip > s - 1);
      const target = nextJ && nextJ.sStart - s < 40 ? nextJ.speed : 9;
      ia.pedal = bike.speed < target - 0.3 ? 1 : 0;
      ia.brake = bike.speed > target + 0.8 ? 0.6 : 0;
      if (near) {
        const dir = world.main.dirAt(near.s);
        const ty = Math.atan2(dir.x, dir.z);
        let ye = bike.yaw - ty; while (ye > Math.PI) ye -= 2 * Math.PI; while (ye < -Math.PI) ye += 2 * Math.PI;
        ia.steer = Math.max(-1, Math.min(1, near.d * 0.35 + ye * 1.6));
      } else ia.steer = 0;
      ia.pop = popAtLip && !!nextJ && s > nextJ.sLip - 2.2 && s < nextJ.sLip - 0.2;
      trick?.(t, bike, ia);
      bike.step(DT, ia);
      for (const e of bike.events) {
        if (e.t === 'land') lands.push(`s=${s.toFixed(1)} air=${e.info.air.toFixed(2)} dist=${e.info.distance.toFixed(1)} impact=${e.info.impact.toFixed(1)} pErr=${e.info.pitchErr.toFixed(0)} flip=${(e.info.flip * 57.3).toFixed(0)} slope=${(bike.lastLandSlope*57.3).toFixed(0)} pitch=${(bike.pitch*57.3).toFixed(0)} spin=${(e.info.spin * 57.3).toFixed(0)}${e.info.perfectPop ? ' PERFECT' : ''}`);
        if (e.t === 'crash') lands.push(`CRASH ${e.reason} at s=${s.toFixed(1)} speed=${(e.speed * 3.6).toFixed(0)}`);
      }
      if (bike.crashed || s > 300) break;
      t += DT;
    }
    console.log(`[${label}]`, lands.join('\n   '));
    check(!bike.crashed, `${label}: no crash`);
    return lands;
  };
  ride('jumps no pop', false);
  ride('jumps pop', true);
  const flips = ride('backflip j2', true, (t, b, i) => {
    const near = world.main.nearest(b.pos.x, b.pos.z, 20);
    const j2 = world.jumps[1];
    if (near && !b.grounded && near.s > j2.sLip - 1 && near.s < j2.sKnuckle + 10 && b.airTime > 0.1 && b.airFlip < 4.6) i.lean = -1; else if (!b.grounded) i.lean = 0;
  });
  check(flips.some((l) => /flip=(3[2-9]\d|-3[2-9]\d)/.test(l)), 'backflip lands a full rotation');
}
main();
