// Headless check of how a keyboard player gets on.
//   npx tsx tools/humancheck.ts [levelId ...] [--bike sprig] [--runs 3] [--tempers careful,casual] [--verbose]
// The autopilot steers with a perfect analog stick and times every jump to the centimetre. A
// person has two steering keys that the bike ramps in and out, a reaction time, and a thumb on the
// space bar. This rider is built the same way:
//   steering  taps A/D: within each fifth of a second the key is held for the share of the time
//             that averages out to the turn the trail asked for a reaction time ago
//   jumps     holds Space on the way up the face and lets go around the lip, a few hundredths of
//             a second early or late
//   air       taps Up/Down when the nose is clearly off the landing
// in five temperaments:
//   careful   brakes for what the trail asks, a little late; preloads every jump and levels the nose
//   guided    rides flat out and brakes when the HUD's brake cue lights up
//   casual    holds the pedal and only brakes when clearly too fast; sloppy with the space bar
//   pinned    never brakes
//   novice    careful with speed, but has not found the space bar or the weight keys yet
// It reports crashes, how the jumps went and the medal each would earn: the closest thing to a
// play test that runs without a person. The bar: a careful rider finishes with at most 2 crashes
// on the first two trails and at most 4 on the others.
import { GRAVITY, clamp, lerp, smoothstep, wrapAngle } from '../src/core/math';
import { Bike, BikeInput, STEER_ATTACK, STEER_RELEASE, neutralInput } from '../src/sim/bike';
import { bikeById } from '../src/sim/bikes';
import { Autopilot, paceRatio } from '../src/sim/bot';
import { LEVELS, levelById } from '../src/sim/levels';
import { MEDAL_NAMES, medalFor } from '../src/game/save';
import { Session } from '../src/sim/session';
import { POP, Trail } from '../src/sim/trail';
import { World, buildWorldSync } from '../src/sim/world';

interface Temper {
  /** Brakes above this multiple of the speed the trail ahead was built for, plus a margin in m/s (null: never). */
  brake: [number, number] | null;
  /** Brakes by the HUD's brake cue instead. */
  cue: boolean;
  /** Pedals below this share of the built speed. */
  pedal: number;
  /** Seconds the space bar is held before a lip, shortest and longest (null: never touches it). */
  hold: [number, number] | null;
  /** How far off the lip the release lands (s, standard deviation). */
  timing: number;
  /** Nose error (rad) the rider corrects in the air (0: leaves the weight keys alone). */
  level: number;
}

const TEMPERS: Record<string, Temper> = {
  careful: { brake: [1.1, 0.5], cue: false, pedal: 0.98, hold: [0.4, 0.55], timing: 0.035, level: 0.1 },
  guided: { brake: null, cue: true, pedal: 9, hold: [0.35, 0.6], timing: 0.05, level: 0.12 },
  casual: { brake: [1.28, 1], cue: false, pedal: 9, hold: [0.25, 0.8], timing: 0.07, level: 0.2 },
  pinned: { brake: null, cue: false, pedal: 9, hold: [0.3, 0.9], timing: 0.07, level: 0.2 },
  novice: { brake: [1.1, 0.5], cue: false, pedal: 0.98, hold: null, timing: 0, level: 0 },
};

const args = process.argv.slice(2);
const verbose = args.includes('--verbose');
/** One line per trail: crashes per run for each temperament. */
const summary = args.includes('--summary');
const opt = (name: string, def: string): string => {
  const i = args.indexOf('--' + name);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : def;
};

const H = 1 / 120;
/** Reaction time (s): the rider acts on what the trail looked like this long ago. */
const DELAY = Math.max(1, Math.round(parseFloat(opt('delay', '0.2')) / H));
/** Length of one steering tap cycle (sim steps). */
const PERIOD = Math.round(parseFloat(opt('period', '0.2')) / H);
/** Steering noise: how far off the wanted turn a tap can be (share of full lock). */
const NOISE = parseFloat(opt('noise', '0.1'));
/** Brake cue threshold of the guided rider (the HUD lights it at 1.16). */
const CUE = parseFloat(opt('cue', '1.16'));
/** How far ahead of the bike (s of travel) the rider reads the trail, on top of the autopilot's look-ahead. */
const PREVIEW = parseFloat(opt('preview', '0.35'));
const TRACE = opt('win', '') ? opt('win', '').split(',').map(Number) : null;

/** Mean steering command that results from holding a key for a share `duty` of every tap cycle. */
function meanSteer(duty: number): number {
  let c = 0;
  let sum = 0;
  let n = 0;
  for (let p = 0; p < 6; p++) {
    for (let k = 0; k < PERIOD; k++) {
      // The bike's own key ramp.
      if (k < duty * PERIOD) c = Math.min(1, c + STEER_ATTACK * (1.6 - 0.9 * c) * H);
      else c = Math.max(0, c - STEER_RELEASE * H);
      if (p >= 3) {
        sum += c;
        n++;
      }
    }
  }
  return sum / n;
}
const DUTY_TABLE: number[] = [];
for (let i = 0; i <= 40; i++) DUTY_TABLE.push(meanSteer(i / 40));
function dutyFor(u: number): number {
  if (u < 0.04) return 0;
  for (let i = 1; i <= 40; i++) {
    if (DUTY_TABLE[i] >= u) {
      const a = DUTY_TABLE[i - 1];
      const b = DUTY_TABLE[i];
      return (i - 1 + (u - a) / Math.max(1e-6, b - a)) / 40;
    }
  }
  return 1;
}

const pt = { x: 0, y: 0, z: 0 };
/**
 * The steering the rider wants: the autopilot's pure pursuit, aimed further up the trail. A person
 * knows their hands are slow and reads the trail ahead of where the bike will be when the key takes
 * hold; without that preview a delayed rider weaves from edge to edge.
 */
function wantedSteer(trail: Trail, bike: Bike, s: number): number {
  const v = Math.max(0, bike.speedFwd);
  const look = Math.min(26, clamp(1.6 + 0.42 * v, 3.2, 13) + v * PREVIEW);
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

/** Nose angle (rad) that suits where the bike is about to come down, as a rider reads it. */
function noseTarget(trail: Trail, bike: Bike, s: number): number {
  const vh = Math.hypot(bike.vx, bike.vz);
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
  return lerp(arc * 0.85, slope, 1 - smoothstep(0.25, 0.6, tHit));
}

interface Result {
  finished: boolean;
  time: number;
  crashes: Record<string, number>;
  total: number;
  steps: number;
  off: number;
  features: Record<string, number>;
  cleaned: number;
  featureTotal: number;
}

function ride(world: World, bikeId: string, name: string, seed: number): Result {
  const temper = TEMPERS[name];
  const trail = world.trail;
  const session = new Session(world, bikeById(bikeId));
  const input: BikeInput = neutralInput();
  session.begin('timetrial', 0);
  const res: Result = { finished: false, time: 0, crashes: {}, total: 0, steps: 0, off: 0, features: {}, cleaned: 0, featureTotal: 0 };
  const jumps = trail.features.filter((f) => f.kind === 'table' || f.kind === 'double');
  let rnd = seed * 9301 + 49297;
  const rand = (): number => {
    rnd = (rnd * 9301 + 49297) % 233280;
    return rnd / 233280;
  };
  /** Roughly normal, unit variance. */
  const gauss = (): number => (rand() + rand() + rand() + rand() - 2) * 1.732;

  // What the rider saw a reaction time ago: wanted steering, speed, built speed, brake cue.
  const ring = new Float32Array(DELAY * 4);
  const clearSight = (): void => {
    ring.fill(0);
    for (let k = 0; k < DELAY; k++) ring[k * 4 + 2] = 99;
  };
  clearSight();
  let braking = false;
  let keySign = 0;
  let keyOff = 0;
  let pedal = 0;
  let brake = 0;
  let nextDecision = 0;
  // Jumps: which one is next, how long the space bar will be held for it and how late it is let go.
  let ji = 0;
  let holdT = 0;
  let late = 0;
  let planned = -1;
  let crouch = false;
  let airKey = 0;
  let nextAir = 0;

  for (let step = 0; step < 120 * 900; step++) {
    const bike = session.bike;
    const v = Math.max(0, bike.speedFwd);
    const vd = trail.sample(trail.vDesign, Math.min(trail.length, session.s + v * 0.5));
    const slot = (step % DELAY) * 4;
    const seenSteer = ring[slot];
    const seenV = ring[slot + 1];
    const seenVd = ring[slot + 2];
    const seenCue = ring[slot + 3];
    ring[slot] = bike.onGround ? wantedSteer(trail, bike, session.s) : 0;
    ring[slot + 1] = v;
    ring[slot + 2] = vd;
    ring[slot + 3] = paceRatio(trail, session.s, v);

    if (step >= nextDecision) {
      // A practised player taps: within each short cycle the key is held for the share of the time
      // that averages out to the steering they want.
      nextDecision = step + PERIOD;
      const u = clamp(seenSteer + NOISE * (rand() - 0.5) * 2, -1, 1);
      keySign = Math.sign(u);
      keyOff = step + Math.round(dutyFor(Math.abs(u)) * PERIOD);
      if (temper.cue) {
        if (seenCue > CUE) braking = true;
        else if (seenCue < CUE - 0.1) braking = false;
        brake = braking ? 1 : 0;
      } else {
        brake = temper.brake && seenV > seenVd * temper.brake[0] + temper.brake[1] ? 1 : 0;
      }
      pedal = !brake && seenV < seenVd * temper.pedal ? 1 : 0;
      if (session.s > trail.finishS + 4) {
        pedal = 0;
        brake = 1;
      }
    }

    // --- Jumps: hold the space bar up the face, let go around the lip ---
    while (ji < jumps.length && session.s > (jumps[ji].lipS ?? jumps[ji].s0) + 2) ji++;
    if (temper.hold && ji < jumps.length) {
      if (planned !== ji) {
        planned = ji;
        holdT = lerp(temper.hold[0], temper.hold[1], rand());
        late = temper.timing * gauss();
      }
      const toLip = (jumps[ji].lipS ?? jumps[ji].s0) - session.s;
      // The moment of release the rider is aiming for is the autopilot's: front wheel on the lip.
      const tRelease = (toLip - POP.lead) / Math.max(3, v) + late;
      if (bike.onGround) crouch = tRelease > 0 && tRelease < holdT;
      else if (tRelease <= 0) crouch = false;
    } else {
      crouch = false;
    }

    // --- Air: tap the weight keys when the nose is clearly off ---
    if (!bike.onGround && temper.level > 0) {
      if (step >= nextAir) {
        nextAir = step + 12;
        // A rider sees the bike turning and lets go before the nose is there.
        const err = wrapAngle(noseTarget(trail, bike, session.s) - (bike.pitch + bike.pitchRate * 0.12)) + 0.03 * gauss();
        // Pitch is nose-up positive; weight forward (+1) brings the nose down.
        airKey = Math.abs(err) > temper.level ? -Math.sign(err) : 0;
      }
    } else {
      airKey = 0;
      nextAir = step + 14;
    }

    input.steer = bike.onGround && step < keyOff ? keySign : 0;
    input.whip = 0;
    input.analog = false;
    input.pedal = pedal;
    input.brake = brake;
    input.lean = airKey;
    input.spin = 0;
    input.crouch = crouch;
    input.trick = 0;
    session.update(H, input);

    if (TRACE && step % 12 === 0 && session.s > TRACE[0] && session.s < TRACE[1]) {
      console.log(`    t=${session.time.toFixed(1)} s=${session.s.toFixed(0).padStart(4)} d=${session.d.toFixed(2).padStart(6)} v=${(v * 3.6).toFixed(0).padStart(3)} vd=${(vd * 3.6).toFixed(0).padStart(3)} want=${seenSteer.toFixed(2).padStart(5)} key=${input.steer} ${input.pedal ? 'P' : ' '}${input.brake ? 'B' : ' '}${crouch ? 'C' : ' '} lean=${airKey} pitch=${bike.pitch.toFixed(2)} ${bike.onGround ? 'G' : 'A'} ${session.state}`);
    }
    if (session.state === 'running' && bike.onGround) {
      const hw = trail.sample(trail.halfWidth, session.s);
      res.steps++;
      if (Math.abs(session.d) > hw) res.off++;
    }
    for (const ev of session.events) {
      if (ev.type === 'crash') {
        res.crashes[ev.reason] = (res.crashes[ev.reason] ?? 0) + 1;
        res.total++;
        if (verbose) {
          const f = trail.featureAt(session.s);
          const sec = trail.sections.find((x) => session.s >= x.s0 && session.s <= x.s1);
          console.log(`      ${ev.reason.padEnd(8)} s=${session.s.toFixed(0).padStart(5)} d=${session.d.toFixed(1).padStart(5)} v=${(ev.speed * 3.6).toFixed(0).padStart(3)} km/h vd=${(trail.sample(trail.vDesign, session.s) * 3.6).toFixed(0)} ${sec?.type ?? ''} ${f?.kind ?? ''}`);
        }
      } else if (ev.type === 'featureResult' && verbose) {
        const f = session.featureList[ev.index];
        console.log(`      #${String(ev.index).padStart(2)} ${f.kind.padEnd(6)} lip=${f.lipS.toFixed(0).padStart(5)} gap=${f.gap.toFixed(1).padStart(4)} -> ${ev.result}`);
      }
    }
    session.events.length = 0;
    if ((session.state === 'crashed' && session.crashTimer > 2.1) || session.stuckTime > 2.5) {
      // Back on the trail: the rider starts from what they see now, not from the crash.
      const from = session.s;
      const prog = session.progress;
      session.respawn();
      if (verbose) console.log(`        back at s=${session.s.toFixed(0)} (crashed at ${from.toFixed(0)}, progress ${prog.toFixed(0)}), ${(session.bike.speed * 3.6).toFixed(0)} km/h`);
      session.events.length = 0;
      keySign = 0;
      keyOff = 0;
      braking = false;
      crouch = false;
      planned = -1;
      ji = jumps.findIndex((f) => (f.lipS ?? f.s0) > session.s);
      if (ji < 0) ji = jumps.length;
      clearSight();
    }
    if (session.state === 'finished') {
      res.finished = true;
      break;
    }
    if (res.total > 80) break;
  }
  res.time = session.time;
  for (const f of session.featureList) {
    const r = f.result ?? 'missed';
    res.features[r] = (res.features[r] ?? 0) + 1;
  }
  res.cleaned = session.featuresCleaned;
  res.featureTotal = session.featuresTotal;
  return res;
}

/** The pace rider's time: the autopilot on the reference bike, as the game measures it. */
function paceOf(world: World): number {
  const session = new Session(world, bikeById('ridgeline'));
  const bot = new Autopilot(world.trail);
  const input = neutralInput();
  session.begin('timetrial', 0);
  for (let step = 0; step < 120 * 600 && session.state !== 'finished'; step++) {
    bot.update(session.bike, session.s, input);
    session.update(H, input);
    session.events.length = 0;
    if (session.state === 'crashed' && session.crashTimer > 1.5) session.respawn();
  }
  return session.time;
}

function medal(time: number, pace: number): string {
  return MEDAL_NAMES[medalFor(time, pace)].toLowerCase();
}

const ids = args.filter((a) => !a.startsWith('--') && LEVELS.some((l) => l.id === a));
const targets = ids.length ? ids.map(levelById) : LEVELS;
const bikeId = opt('bike', 'sprig');
const runs = parseInt(opt('runs', '3'), 10);
const tempers = opt('tempers', 'careful,guided,casual,pinned,novice').split(',').filter((t) => TEMPERS[t]);
let failed = 0;
const grand: Record<string, number> = {};
for (const level of targets) {
  const world = buildWorldSync(level);
  const pace = paceOf(world);
  const bar = LEVELS.indexOf(level) < 2 ? 2 : 4;
  if (!summary) console.log(`\n== ${level.name} [${level.id}] pace ${pace.toFixed(1)} s, bike ${bikeId}`);
  let line = `${level.id.padEnd(10)} pace ${pace.toFixed(0).padStart(3)}`;
  for (const temper of tempers) {
    let worst = 0;
    let dnf = false;
    const counts: string[] = [];
    for (let r = 0; r < runs; r++) {
      const res = ride(world, bikeId, temper, r + 1);
      worst = Math.max(worst, res.total);
      dnf = dnf || !res.finished;
      counts.push(res.finished ? `${res.total}` : 'DNF');
      grand[temper] = (grand[temper] ?? 0) + res.total;
      if (summary) {
        if (r === runs - 1) line += `  ${temper} ${counts.join('/')} (${(res.time / pace).toFixed(2)}x, ${res.cleaned}/${res.featureTotal})`;
        continue;
      }
      const list = Object.entries(res.crashes)
        .map(([k, n]) => `${k}×${n}`)
        .join(' ');
      const feats = Object.entries(res.features)
        .map(([k, n]) => `${k} ${n}`)
        .join(', ');
      console.log(`  ${temper.padEnd(8)} ${res.finished ? res.time.toFixed(1).padStart(6) + ' s' : '   DNF  '}  ${medal(res.time, pace).padEnd(8)} crashes ${String(res.total).padStart(2)} ${list.padEnd(18)} jumps ${res.cleaned}/${res.featureTotal} (${feats})  off-tread ${((100 * res.off) / Math.max(1, res.steps)).toFixed(0)}%`);
    }
    if (temper === 'careful') {
      const ok = !dnf && worst <= bar;
      if (!ok) failed++;
      if (!summary) console.log(`  careful: worst run ${worst} crashes, bar ${bar}: ${ok ? 'PASS' : 'FAIL'}`);
    }
  }
  if (summary) console.log(line);
}
if (summary) console.log('crashes in all: ' + Object.entries(grand).map(([k, n]) => `${k} ${n}`).join(', '));
if (tempers.includes('careful')) console.log(failed === 0 ? '\nCAREFUL RIDER: ALL WITHIN THE BAR' : `\nCAREFUL RIDER: ${failed} TRAIL(S) OVER THE BAR`);
