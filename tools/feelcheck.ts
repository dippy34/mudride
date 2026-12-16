// Headless handling probe: the numbers behind how the bike feels.
//   npx tsx tools/feelcheck.ts [--bike sprig]
// Rides synthetic ground (planes, a banked bowl, a step, a kicker, rollers) and reports steering
// response, tap response, slides, acceleration, coasting and top speed, braking distance, hop
// height, air rotation, landing grades and what a pump is worth. Nothing here needs a renderer.
import { GRAVITY } from '../src/core/math';
import { Bike, BikeInput, Landing, PhysWorld, defaultSurfaces, neutralInput } from '../src/sim/bike';
import { bikeById } from '../src/sim/bikes';
import { Terrain } from '../src/sim/terrain';
import { Surface } from '../src/sim/trail';

const args = process.argv.slice(2);
const opt = (name: string, def: string): string => {
  const i = args.indexOf('--' + name);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : def;
};
const spec = bikeById(opt('bike', 'sprig'));
const H = 1 / 120;
const KMH = 3.6;
const DEG = 180 / Math.PI;

/** Ground from a height function; the normal comes from finite differences. */
function ground(height: (x: number, z: number) => number, surface: Surface = Surface.Dirt): PhysWorld {
  const e = 0.04;
  const terrain = {
    waterLevel: -1e9,
    heightAt: height,
    heightAnywhere: height,
    normalAt: (x: number, z: number, out: { x: number; y: number; z: number }): void => {
      const gx = (height(x + e, z) - height(x - e, z)) / (2 * e);
      const gz = (height(x, z + e) - height(x, z - e)) / (2 * e);
      const inv = 1 / Math.sqrt(1 + gx * gx + gz * gz);
      out.x = -gx * inv;
      out.y = inv;
      out.z = -gz * inv;
    },
    surfaceAt: (): Surface => surface,
    inside: (): boolean => true,
  } as unknown as Terrain;
  return { terrain, surfaces: defaultSurfaces(), gripScale: 1, colliders: null };
}

/** A plane that falls away along +z with the given gradient (0.12 = 12 % downhill). */
const plane = (grade: number, surface: Surface = Surface.Dirt): PhysWorld => ground((_x, z) => -grade * z, surface);

interface Rider {
  bike: Bike;
  world: PhysWorld;
  inp: BikeInput;
  t: number;
  landings: Landing[];
  pumps: number;
  crash: string;
}

function start(world: PhysWorld, speed: number, x = 0, z = 0, yaw = 0): Rider {
  const bike = new Bike(spec);
  bike.reset(world, x, z, yaw, speed);
  const r: Rider = { bike, world, inp: neutralInput(), t: 0, landings: [], pumps: 0, crash: '' };
  // Let the suspension settle.
  for (let i = 0; i < 60; i++) tick(r);
  r.t = 0;
  return r;
}

function tick(r: Rider): void {
  r.bike.events.length = 0;
  r.bike.step(H, r.inp, r.world);
  for (const e of r.bike.events) {
    if (e.type === 'land' && e.land) r.landings.push(e.land);
    if (e.type === 'pump') r.pumps += e.a;
    if (e.type === 'crash' && !r.crash) r.crash = ` CRASH(${e.reason}) at ${r.t.toFixed(2)} s`;
  }
  r.t += H;
}

/** Hold a speed with the pedals alone (the brake would eat into the tyres' grip). */
function holdSpeed(r: Rider, v: number): void {
  r.inp.pedal = Math.max(0, Math.min(1, (v - r.bike.speedFwd) * 2));
  r.inp.brake = 0;
}

function cruise(world: PhysWorld, v: number, seconds = 1): Rider {
  const r = start(world, v);
  for (let i = 0; i < seconds * 120; i++) {
    holdSpeed(r, v);
    tick(r);
  }
  return r;
}

function stepSteer(kmh: number, analog = false): string {
  const v = kmh / KMH;
  const r = cruise(plane(0), v);
  r.inp.analog = analog;
  r.inp.steer = 1;
  const rates: number[] = [];
  const lat: number[] = [];
  let maxLean = 0;
  let maxSlide = 0;
  for (let i = 0; i < 360 && !r.bike.crashed; i++) {
    holdSpeed(r, v);
    const h0 = Math.atan2(r.bike.vx, r.bike.vz);
    tick(r);
    rates.push(r.bike.yawRate);
    // Sideways acceleration of the path itself: speed times the turn rate of the velocity.
    let dh = Math.atan2(r.bike.vx, r.bike.vz) - h0;
    if (dh > Math.PI) dh -= 2 * Math.PI;
    if (dh < -Math.PI) dh += 2 * Math.PI;
    lat.push((Math.hypot(r.bike.vx, r.bike.vz) * dh) / H / GRAVITY);
    maxLean = Math.max(maxLean, Math.abs(r.bike.lean));
    maxSlide = Math.max(maxSlide, Math.abs(r.bike.slideAngle));
  }
  const mean = (a: number[], i0: number, i1: number): number => {
    let acc = 0;
    let n = 0;
    for (let i = Math.max(0, i0); i < Math.min(a.length, i1); i++, n++) acc += a[i];
    return n ? acc / n : 0;
  };
  const g1 = mean(lat, 90, 150);
  const latG = mean(lat, 300, 360);
  // Steady state: mean of the last half second.
  const steady = mean(rates, 300, 360);
  // Response time is measured against the rate reached once the lean is in (0.6 s), before any slide builds.
  const ref = rates[Math.min(rates.length - 1, 71)];
  let t63 = -1;
  let t90 = -1;
  for (let i = 0; i < rates.length; i++) {
    if (t63 < 0 && rates[i] >= 0.63 * ref) t63 = (i + 1) * H;
    if (t90 < 0 && rates[i] >= 0.9 * ref) t90 = (i + 1) * H;
  }
  const radius = steady > 1e-4 ? r.bike.speedFwd / steady : Infinity;
  return `  ${analog ? 'stick' : 'key  '} held @${String(kmh).padStart(2)} km/h: 63% in ${t63.toFixed(2)} s, 90% in ${t90.toFixed(2)} s; ${g1.toFixed(2)} g around 1 s, ${latG.toFixed(2)} g around 3 s (radius ${radius.toFixed(1)} m, lean ${(maxLean * DEG).toFixed(0)} deg, back end out ${(maxSlide * DEG).toFixed(0)} deg, ends at ${(r.bike.speed * KMH).toFixed(0)} km/h)${r.crash}`;
}

/** Lateral shift 1 s and 2 s after the start of a tap, and the heading change it leaves behind. */
function tap(kmh: number, ms: number): { at1: number; at2: number; heading: number } {
  const v = kmh / KMH;
  const r = cruise(plane(0), v);
  const x0 = r.bike.x;
  const yaw0 = r.bike.yaw;
  const n = Math.round(ms / 1000 / H);
  let at1 = 0;
  for (let i = 0; i < 240; i++) {
    holdSpeed(r, v);
    r.inp.steer = i < n ? 1 : 0;
    tick(r);
    if (i === 119) at1 = r.bike.x - x0;
  }
  // Left is +x when heading along +z.
  return { at1, at2: r.bike.x - x0, heading: (r.bike.yaw - yaw0) * DEG };
}

function sprint(): string {
  const r = start(plane(0), 0);
  r.inp.pedal = 1;
  let t30 = -1;
  let t20 = -1;
  for (let i = 0; i < 120 * 40; i++) {
    tick(r);
    if (t20 < 0 && r.bike.speed * KMH >= 20) t20 = r.t;
    if (t30 < 0 && r.bike.speed * KMH >= 30) t30 = r.t;
  }
  return `  flat sprint: 0-20 km/h in ${t20.toFixed(1)} s, 0-30 km/h in ${t30 < 0 ? 'never' : t30.toFixed(1) + ' s'}, flat top speed ${(r.bike.speed * KMH).toFixed(0)} km/h`;
}

function terminal(grade: number, pedal: boolean): number {
  const r = start(plane(grade), 6);
  r.inp.pedal = pedal ? 1 : 0;
  for (let i = 0; i < 120 * 120; i++) tick(r);
  return r.bike.speed * KMH;
}

function braking(kmh: number, grade = 0): string {
  const v = kmh / KMH;
  const r = cruise(plane(grade), v, 0.5);
  r.inp.pedal = 0;
  r.inp.brake = 1;
  const z0 = r.bike.z;
  const t0 = r.t;
  for (let i = 0; i < 120 * 20 && r.bike.speed > 0.3 && !r.bike.crashed; i++) tick(r);
  const dist = (r.bike.z - z0) * Math.sqrt(1 + grade * grade);
  return `  braking ${kmh}-0 km/h${grade ? ` on a ${(grade * 100).toFixed(0)}% descent` : ''}: ${dist.toFixed(1)} m in ${(r.t - t0).toFixed(2)} s (mean ${((v * v) / (2 * dist) / GRAVITY).toFixed(2)} g)${r.crash}`;
}

function reverse(): string {
  const r = start(plane(0), 2);
  r.inp.brake = 1;
  for (let i = 0; i < 120 * 4; i++) tick(r);
  return `  brake held from a walk for 4 s: rolling back at ${(-r.bike.speedFwd).toFixed(1)} m/s${r.crash}`;
}

function hop(kmh: number, holdMs: number): string {
  const v = kmh / KMH;
  const r = cruise(plane(0), v);
  const n = Math.round(holdMs / 1000 / H);
  r.inp.pedal = 0;
  let maxClear = 0;
  let air = 0;
  let left = false;
  for (let i = 0; i < 120 * 5; i++) {
    r.inp.crouch = i < n;
    tick(r);
    const up = !r.bike.contact[0] && !r.bike.contact[1];
    if (i >= n) {
      if (up) {
        left = true;
        air += H;
        maxClear = Math.max(maxClear, r.bike.clearance);
      } else if (left) break;
    }
  }
  const land = r.landings[r.landings.length - 1];
  return `  hop (${holdMs} ms preload) @${kmh} km/h: wheels ${maxClear.toFixed(2)} m off the ground, ${air.toFixed(2)} s in the air${land ? `, landing ${land.grade}` : ''}${r.crash}`;
}

function skidTurn(kmh: number): string {
  // A second of held turn with and without the rear brake: does braking tighten the line?
  const v = kmh / KMH;
  const run = (brake: number): { turn: number; dist: number; v1: number; slide: number; crash: string } => {
    const r = cruise(plane(0), v, 0.75);
    r.inp.steer = 1;
    for (let i = 0; i < 60; i++) {
      holdSpeed(r, v);
      tick(r);
    }
    const yaw0 = r.bike.yaw;
    let dist = 0;
    let slide = 0;
    r.inp.pedal = 0;
    r.inp.brake = brake;
    for (let i = 0; i < 120 && !r.bike.crashed; i++) {
      if (brake === 0) holdSpeed(r, v);
      tick(r);
      dist += r.bike.speed * H;
      slide = Math.max(slide, Math.abs(r.bike.slideAngle));
    }
    return { turn: r.bike.yaw - yaw0, dist, v1: r.bike.speed, slide, crash: r.crash };
  };
  const a = run(0);
  const b = run(1);
  const per = (x: { turn: number; dist: number }): string => ((x.turn * DEG) / Math.max(x.dist, 0.1)).toFixed(1);
  return `  1 s of held turn @${kmh} km/h: ${(a.turn * DEG).toFixed(0)} deg rolling (${per(a)} deg/m)${a.crash}; ${(b.turn * DEG).toFixed(0)} deg with the brake held (${per(b)} deg/m, back end out ${(b.slide * DEG).toFixed(0)} deg, leaves at ${(b.v1 * KMH).toFixed(0)} km/h)${b.crash}`;
}

function berm(kmh: number, bankDeg: number): string {
  // A bowl banked towards a centre on the rider's left, ridden with the key held.
  const v = kmh / KMH;
  const bankTan = Math.tan(bankDeg / DEG);
  const R0 = (v * v) / (GRAVITY * 1.2);
  const world = ground((x, z) => bankTan * (Math.hypot(x - R0, z) - R0));
  const r = start(world, v);
  r.inp.steer = 1;
  let g = 0;
  let n = 0;
  for (let i = 0; i < 300 && !r.bike.crashed; i++) {
    holdSpeed(r, v);
    const h0 = Math.atan2(r.bike.vx, r.bike.vz);
    tick(r);
    if (i >= 120) {
      let dh = Math.atan2(r.bike.vx, r.bike.vz) - h0;
      if (dh > Math.PI) dh -= 2 * Math.PI;
      if (dh < -Math.PI) dh += 2 * Math.PI;
      g += (Math.hypot(r.bike.vx, r.bike.vz) * dh) / H / GRAVITY;
      n++;
    }
  }
  return `  ${bankDeg} deg berm @${kmh} km/h, key held: ${(g / Math.max(1, n)).toFixed(2)} g (lean ${(Math.abs(r.bike.lean) * DEG).toFixed(0)} deg, ends at ${(r.bike.speed * KMH).toFixed(0)} km/h)${r.crash}`;
}

/**
 * Ride off a step at speed. With `landDeg` 0 the ground below is flat; otherwise a landing slope
 * is built where the bike comes down, the way a real drop has one.
 */
function drop(kmh: number, height: number, landDeg: number, mode: 'idle' | 'match' = 'idle'): string {
  const v = kmh / KMH;
  const tanL = Math.tan(landDeg / DEG);
  const z0 = 12;
  const zTd = z0 + v * Math.sqrt((2 * height) / GRAVITY);
  const zSlope = zTd - 3;
  const deck = -height + 3 * tanL;
  const world = ground((_x, z) => (z < z0 ? 0 : z < zSlope ? deck : deck - tanL * (z - zSlope)));
  const r = start(world, v);
  let after = 0;
  for (let i = 0; i < 120 * 6 && !r.bike.crashed && after < 0.6; i++) {
    r.inp.pedal = r.bike.z < z0 - 2 ? Math.max(0, Math.min(1, (v - r.bike.speedFwd) * 2)) : 0;
    // A rider matching the landing brings the nose to the slope while the bike is in the air.
    r.inp.lean = 0;
    if (mode === 'match' && !r.bike.onGround && r.landings.length === 0) {
      const err = -Math.atan(tanL) - r.bike.pitch;
      r.inp.lean = Math.max(-1, Math.min(1, -(err * 5 - r.bike.pitchRate) * 0.6));
    }
    tick(r);
    if (r.landings.length > 0) after += H;
  }
  const l = r.landings[0];
  if (!l) return `${r.crash.trim() || 'no landing'}`;
  return `${l.grade} (in at ${l.impact.toFixed(1)} m/s, nose ${(l.pitchErr * DEG).toFixed(0)} deg off, rides on at ${(Math.hypot(r.bike.vx, r.bike.vz) * KMH).toFixed(0)} km/h)${r.crash}`;
}

/** A kicker on flat ground: what does a pop on the lip add? */
function kicker(kmh: number, lipDeg: number, preloadMs: number): string {
  const v = kmh / KMH;
  const tanL = Math.tan(lipDeg / DEG);
  const z0 = 20;
  const lt = 5;
  const ls = 1.3;
  const top = tanL * (lt / 2 + ls);
  // Transition, straight lip, then a table at lip height that falls away as a landing.
  const world = ground((_x, z) => {
    const u = z - z0;
    if (u <= 0) return 0;
    if (u <= lt) return (tanL * u * u) / (2 * lt);
    if (u <= lt + ls) return tanL * (lt / 2 + (u - lt));
    const w = u - lt - ls;
    return w < 6 ? top : Math.max(0, top - 0.4 * (w - 6));
  });
  const r = start(world, v);
  const lipZ = z0 + lt + ls;
  let maxClear = 0;
  let after = 0;
  for (let i = 0; i < 120 * 8 && !r.bike.crashed && after < 0.5; i++) {
    const toLip = lipZ - r.bike.z;
    r.inp.pedal = toLip > 0 ? Math.max(0, Math.min(1, (v - r.bike.speedFwd) * 2)) : 0;
    // Preload on the way in and let go as the front wheel reaches the lip.
    const tLip = toLip / Math.max(r.bike.speedFwd, 1);
    r.inp.crouch = preloadMs > 0 && tLip < preloadMs / 1000 + 0.03 && tLip > 0.03;
    tick(r);
    if (!r.bike.onGround) maxClear = Math.max(maxClear, r.bike.clearance + world.terrain.heightAt(r.bike.x, r.bike.z) - top);
    if (r.landings.length > 0) after += H;
  }
  const l = r.landings[0];
  if (!l) return `${r.crash.trim() || 'no landing'}`;
  return `${l.dist.toFixed(1)} m, ${l.air.toFixed(2)} s, wheels ${maxClear.toFixed(2)} m over the lip, ${l.grade}${r.crash}`;
}

function airPitch(): string {
  // Launch off a tall step so there is time to rotate.
  const world = ground((_x, z) => (z < 10 ? 0 : -60));
  const run = (hold: number, dir: number): { pitch: number; t360: number } => {
    const r = start(world, 9);
    let t = 0;
    let p0 = 0;
    let begun = false;
    let t360 = -1;
    for (let i = 0; i < 120 * 3; i++) {
      r.inp.lean = 0;
      if (!r.bike.onGround && r.bike.airTime > 0.15) {
        if (!begun) {
          begun = true;
          p0 = r.bike.airPitch;
        }
        if (t < hold) r.inp.lean = dir;
        t += H;
        if (t360 < 0 && Math.abs(r.bike.airPitch - p0) >= Math.PI * 2) t360 = t;
      }
      tick(r);
      if (begun && t >= hold + 0.5 && hold < 1) return { pitch: (r.bike.airPitch - p0) * DEG, t360 };
    }
    return { pitch: (r.bike.airPitch - p0) * DEG, t360 };
  };
  const tapBack = run(0.1, -1);
  const tapFwd = run(0.1, 1);
  const flip = run(3, -1);
  return `  air pitch: a 100 ms tap back turns the nose ${tapBack.pitch.toFixed(0)} deg, forward ${tapFwd.pitch.toFixed(0)} deg; held back, a full flip takes ${flip.t360.toFixed(2)} s`;
}

function rollers(kmh: number, grade: number): string {
  const v = kmh / KMH;
  const lambda = 9;
  const amp = 0.45;
  const z0 = 15;
  const count = 5;
  const bumps = (z: number): number => {
    const u = z - z0;
    return u > 0 && u < lambda * count ? (amp * (1 - Math.cos((2 * Math.PI * u) / lambda))) / 2 : 0;
  };
  const run = (mode: 'smooth' | 'none' | 'weight' | 'preload'): { v1: number; crash: string } => {
    const world = ground((_x, z) => -grade * z + (mode === 'smooth' ? 0 : bumps(z)));
    const r = cruise(world, v, 0.5);
    r.inp.pedal = 0;
    for (let i = 0; i < 120 * 12 && r.bike.z < z0 + lambda * count + 4 && !r.bike.crashed; i++) {
      const u = r.bike.z - z0;
      const phase = u > 0 && u < lambda * count ? (u / lambda) % 1 : -1;
      // The backside runs from the crest (0.5) to the trough (1): push at the start of it.
      r.inp.lean = mode === 'weight' && phase > 0.52 && phase < 0.85 ? 1 : 0;
      r.inp.crouch = mode === 'preload' && phase > 0.1 && phase < 0.62;
      tick(r);
    }
    return { v1: r.bike.speed * KMH, crash: r.crash };
  };
  const s0 = run('smooth');
  const a = run('none');
  const b = run('weight');
  const c = run('preload');
  return `  five rollers on a ${(grade * 100).toFixed(0)}% descent from ${kmh} km/h: out at ${a.v1.toFixed(1)} km/h hands off${a.crash} (${s0.v1.toFixed(1)} on smooth ground), ${b.v1.toFixed(1)} pushing the weight forward on each backside${b.crash}, ${c.v1.toFixed(1)} crouching up each face and letting go over the top${c.crash}`;
}

console.log(`feelcheck: ${spec.name}`);
console.log(' steering');
for (const k of [20, 35, 50]) console.log(stepSteer(k));
console.log(stepSteer(35, true));
{
  const a = tap(30, 80);
  const b = tap(30, 150);
  const c = tap(30, 300);
  console.log(`  tap 80 ms @30 km/h: ${a.at1.toFixed(2)} m sideways after 1 s (${a.at2.toFixed(2)} m after 2 s, heading change ${a.heading.toFixed(1)} deg); 150 ms: ${b.at1.toFixed(2)} m; 300 ms: ${c.at1.toFixed(2)} m`);
  const d = tap(50, 80);
  console.log(`  tap 80 ms @50 km/h: ${d.at1.toFixed(2)} m sideways after 1 s (heading change ${d.heading.toFixed(1)} deg)`);
}
console.log(skidTurn(30));
console.log(berm(40, 30));
console.log(' speed');
console.log(sprint());
console.log(`  coasting: ${terminal(0.08, false).toFixed(0)} km/h on an 8% descent, ${terminal(0.12, false).toFixed(0)} on 12%, ${terminal(0.15, false).toFixed(0)} on 15%, ${terminal(0.25, false).toFixed(0)} on 25%`);
console.log(`  pedalling downhill: ${terminal(0.08, true).toFixed(0)} km/h on 8%, ${terminal(0.12, true).toFixed(0)} on 12%, ${terminal(0.15, true).toFixed(0)} on 15%, ${terminal(0.25, true).toFixed(0)} on 25%`);
console.log(braking(40));
console.log(braking(40, 0.15));
console.log(reverse());
console.log(' air');
console.log(hop(25, 60));
console.log(hop(25, 400));
console.log(hop(25, 1000));
console.log(`  15 deg kicker @40 km/h: rolled ${kicker(40, 15, 0)}; popped (600 ms preload) ${kicker(40, 15, 600)}`);
console.log(airPitch());
console.log(' landings');
for (const h of [0.5, 1, 1.5, 2, 2.5, 3]) console.log(`  ${h.toFixed(1)} m drop @35 km/h to flat: ${drop(35, h, 0)}`);
for (const h of [1.5, 3]) console.log(`  ${h.toFixed(1)} m drop @35 km/h onto a 24 deg landing: hands off ${drop(35, h, 24)}; nose matched to it ${drop(35, h, 24, 'match')}`);
console.log(' pumping');
console.log(rollers(30, 0.08));
