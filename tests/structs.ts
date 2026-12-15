// Ride straight lines through free-standing structures: pedal to a target speed, pop at given lips.
import { buildWorld } from '../src/world/world';
import { COURSES } from '../src/courses';
import { BikePhysics } from '../src/bike/physics';
import { BIKES } from '../src/bike/specs';
import type { RideInput } from '../src/core/input';
const DT = 1 / 240;
const id = process.argv[3] ?? 'harbour';
const lines: Record<string, { name: string; x: number; z0: number; z1: number; dir: 1 | -1; v: number; pops: number[] }[]> = {
  harbour: [
    { name: 'west tables', x: -56, z0: 0, z1: 125, dir: 1, v: 8.6, pops: [24.5, 60.9, 101.2] },
    { name: 'east tables', x: 56, z0: 270, z1: 175, dir: -1, v: 8.6, pops: [245.4, 204.7] },
    { name: 'container gap', x: 0, z0: 96, z1: 185, dir: 1, v: 10.6, pops: [143.0] },
    { name: 'container gap slow', x: 0, z0: 96, z1: 185, dir: 1, v: 9.6, pops: [143.0] },
    { name: 'container no pop', x: 0, z0: 96, z1: 185, dir: 1, v: 10.6, pops: [] },
    { name: 'dock stairs', x: 40, z0: 30, z1: 95, dir: 1, v: 7.5, pops: [] },
    { name: 'funbox', x: -10, z0: 185, z1: 235, dir: 1, v: 7.5, pops: [] },
  ],
};
(async () => {
  const def = COURSES.find((c) => c.id === id)!;
  const world = await buildWorld(def);
  for (const L of lines[id] ?? []) {
    const bike = new BikePhysics(world, BIKES[0]);
    const yaw = L.dir === 1 ? 0 : Math.PI;
    bike.reset(L.x, world.hf.heightAt(L.x, L.z0) + 1.1, L.z0, yaw, L.v);
    const inp: RideInput = { steer: 0, pedal: 0, brake: 0, lean: 0, spin: 0, pop: false, noHander: false, superman: false, barspinTap: false };
    const out: string[] = [];
    let t = 0;
    while (t < 30) {
      const z = bike.pos.z;
      if ((z - L.z1) * L.dir > 0) break;
      inp.pedal = bike.speed < L.v - 0.2 ? 1 : 0;
      inp.brake = bike.speed > L.v + 1.5 ? 0.4 : 0;
      inp.pop = bike.grounded && L.pops.some((p) => (p - z) * L.dir > 0.3 && (p - z) * L.dir < 3.0);
      // keep the line
      const e = Math.atan2(Math.sin(yaw - bike.yaw), Math.cos(yaw - bike.yaw));
      const lat = (bike.pos.x - L.x) * L.dir; // + = left of travel
      inp.steer = bike.grounded ? Math.max(-1, Math.min(1, -e * 2 + lat * 0.3)) : 0;
      bike.step(DT, inp);
      t += DT;
      for (const e of bike.events) {
        if (e.t === 'land' && e.info.air > 0.25) out.push(`land z=${bike.pos.z.toFixed(1)} air=${e.info.air.toFixed(2)} imp=${e.info.impact.toFixed(1)} pErr=${e.info.pitchErr.toFixed(0)}${e.info.heavy ? ' HEAVY' : ''}${e.info.launchTag ? ' tag=' + e.info.launchTag : ''}`);
      }
      if (bike.crashed) { out.push(`CRASH ${bike.crashReason} z=${bike.pos.z.toFixed(1)} y=${bike.pos.y.toFixed(2)} v=${bike.speed.toFixed(1)}`); break; }
    }
    if (bike.crashed) process.exitCode = 1;
    console.log(`${L.name.padEnd(20)} ${bike.crashed ? 'FAIL' : 'ok  '} ${out.join(' | ')}`);
  }
})();
