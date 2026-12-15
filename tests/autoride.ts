// Headless autopilot over a whole course (physics only): pure-pursuit steering, design-speed
// control, pops at lips. Reports crashes with context so courses can be validated quickly.
// usage: node tests/run.mjs autoride [courseId|all] [--nopop] [--fast]
import { buildWorld } from '../src/world/world';
import { COURSES } from '../src/courses';
import { BikePhysics } from '../src/bike/physics';
import { BIKES } from '../src/bike/specs';
import type { RideInput } from '../src/core/input';

const DT = 1 / 240;
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
const args = process.argv.slice(3);
const which = args.find((a) => !a.startsWith('--')) ?? 'all';
const noPop = args.includes('--nopop');
const fast = args.includes('--fast');

async function run(id: string) {
  const def = COURSES.find((c) => c.id === id)!;
  const world = await buildWorld(def);
  const trailArg = args.find((a) => a.startsWith('--trail='))?.slice(8);
  const t = trailArg ? world.trails.find((x) => x.id === trailArg)! : world.main;
  const bike = new BikePhysics(world, BIKES[0]);
  const sp0 = world.spawn;
  const sp = trailArg ? (() => { const p = t.pointAt(3), d = t.dirAt(3); return { x: p.x, y: t.surfaceY(3, 0) + 0.05, z: p.z, yaw: Math.atan2(d.x, d.z) }; })() : sp0;
  bike.reset(sp.x, sp.y, sp.z, sp.yaw, 0);
  const ia: RideInput = { steer: 0, pedal: 0, brake: 0, lean: 0, spin: 0, pop: false, noHander: false, superman: false, barspinTap: false };
  let time = 0, s = 0, hint = -1, crashes = 0, lastSafe = { x: sp.x, y: sp.y, z: sp.z, yaw: sp.yaw, s: 0 };
  const log: string[] = [];
  const finS = trailArg ? t.length - 12 : world.finish?.s ?? t.length - 12;
  let maxKmh = 0, airT = 0, toS = 0, toV = 0;
  const jl: string[] = [];
  const ring: string[] = [];
  const dump = args.includes('--dump');
  while (time < 400) {
    const near = t.nearest(bike.pos.x, bike.pos.z, 40, hint);
    if (near) { hint = near.i; s = near.s; }
    if (s >= finS) break;
    const nextJ = world.jumps.filter((j) => j.trail === t && j.sLip > s - 1).sort((a, b) => a.sLip - b.sLip)[0];
    const target = nextJ && nextJ.sLip - s < 50 ? nextJ.speed : (fast ? 20 : 10);
    ia.pedal = bike.speed < target - 0.3 ? 1 : 0;
    ia.brake = bike.speed > target + 1.2 ? Math.min(0.7, (bike.speed - target - 1.2) * 0.4) : 0;
    const p = t.pointAt(s + 4 + bike.speed * 0.45);
    const want = Math.atan2(p.x - bike.pos.x, p.z - bike.pos.z);
    ia.steer = bike.grounded ? Math.max(-1, Math.min(1, -wrap(want - bike.yaw) * 2.4)) : 0;
    const ds = nextJ ? nextJ.sLip - s : 99;
    ia.pop = !noPop && !!nextJ && ds < 3.2 && ds > 0.2 && bike.grounded;
    bike.step(DT, ia);
    time += DT;
    if (dump) {
      ring.push(`${time.toFixed(3)} s=${s.toFixed(2)} y=${bike.pos.y.toFixed(2)} cy=${t.centerY(s).toFixed(2)} pitch=${(bike.pitch * 57.3).toFixed(0)} vy=${bike.vel.y.toFixed(2)} v=${bike.speed.toFixed(1)} wf=${bike.wheels[0].contact ? 1 : 0} wr=${bike.wheels[1].contact ? 1 : 0} pop=${ia.pop ? 1 : 0}`);
      if (ring.length > 160) ring.shift();
    }
    maxKmh = Math.max(maxKmh, bike.speed * 3.6);
    if (!bike.grounded) airT += DT;
    for (const e of bike.events) {
      if (e.t === 'takeoff') { toS = s; toV = bike.speed; }
      if (e.t === 'land' && e.info.air > 0.3) {
        const j = world.jumps.filter((j) => j.trail === t && j.sLip <= toS + 1.5 && j.sLip > toS - 4)[0];
        if (j) jl.push(`  jump@${j.sLip.toFixed(0)} H${j.height.toFixed(1)} v ${(toV * 3.6).toFixed(0)}/${(j.speed * 3.6).toFixed(0)} land ${(((s - j.sKnuckle) / (j.sEnd - j.sKnuckle)) * 100).toFixed(0)}% of landing (K ${j.sKnuckle.toFixed(0)}, L ${(j.sEnd - j.sKnuckle).toFixed(1)}m) pop ${e.info.popped ? (e.info.perfectPop ? 'perfect' : 'yes') : 'no'} pitchErr ${e.info.pitchErr.toFixed(0)}${e.info.heavy ? ' HEAVY' : ''}`);
      }
      if (e.t === 'land' && (e.info.heavy || e.info.sketchy)) log.push(`  ${time.toFixed(1)}s s=${s.toFixed(0)} land air=${e.info.air.toFixed(2)} impact=${e.info.impact.toFixed(1)} pitchErr=${e.info.pitchErr.toFixed(0)} yawErr=${e.info.yawErr.toFixed(0)}${e.info.heavy ? ' HEAVY' : ''}`);
    }
    if (bike.grounded && bike.wheels[0].contact && bike.wheels[1].contact && Math.abs(near?.d ?? 99) < 3 && !world.jumps.some((j) => s > j.sStart - 1 && s < j.sEnd + 2)) {
      lastSafe = { x: bike.pos.x, y: bike.pos.y, z: bike.pos.z, yaw: bike.yaw, s };
    }
    if (bike.crashed) {
      crashes++;
      log.push(`  CRASH ${bike.crashReason} at ${time.toFixed(1)}s s=${s.toFixed(1)} d=${(near?.d ?? 0).toFixed(1)} v=${(bike.speed * 3.6).toFixed(0)}km/h`);
      if (dump && crashes === 1) console.log(ring.filter((_, i) => i % 4 === 0).join('\n'));
      if (crashes > 12) break;
      // respawn a bit before the last safe point
      const back = Math.max(0, lastSafe.s - 6);
      const q = t.pointAt(back), dir = t.dirAt(back);
      bike.reset(q.x, t.surfaceY(back, 0) + 0.05, q.z, Math.atan2(dir.x, dir.z), 4);
      hint = -1;
      time += 3;
    }
  }
  const ok = s >= finS;
  if (!ok || crashes > 0) process.exitCode = 1;
  console.log(`${def.name.padEnd(22)} ${ok ? 'FINISHED' : 'DNF'} time ${time.toFixed(1)}s crashes ${crashes} s ${s.toFixed(0)}/${t.length.toFixed(0)} max ${maxKmh.toFixed(0)}km/h air ${airT.toFixed(1)}s`);
  if (log.length) console.log(log.slice(0, 30).join('\n'));
  if (args.includes('--jumps')) console.log(jl.join('\n'));
}

(async () => {
  const ids = which === 'all' ? COURSES.map((c) => c.id) : [which];
  for (const id of ids) await run(id);
})();
