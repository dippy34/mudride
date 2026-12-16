// Headless check of how a keyboard player gets on.
//   npx tsx tools/humancheck.ts [levelId ...] [--bike sprig] [--runs 3]
// The autopilot steers with a perfect analogue stick. A person has two keys, the game's steering
// ramp and a reaction time. This rider is built the same way, in three temperaments:
//   careful  brakes for what the trail asks, a little late
//   casual   holds the pedal and only brakes when clearly too fast
//   pinned   never brakes
// It reports crashes and the medal each would earn, which is the closest thing to a play test that
// runs without a person.
import { approach } from '../src/core/math';
import { BikeInput, TUNE, neutralInput } from '../src/sim/bike';
import { bikeById } from '../src/sim/bikes';
import { Autopilot, paceRatio, steerAssist } from '../src/sim/bot';
import { LEVELS, levelById } from '../src/sim/levels';
import { MEDAL_NAMES, medalFor } from '../src/game/save';
import { Session } from '../src/sim/session';
import { World, buildWorldSync } from '../src/sim/world';

type Temper = 'careful' | 'guided' | 'casual' | 'pinned';

const args = process.argv.slice(2);
const verbose = args.includes('--verbose');
const opt = (name: string, def: string): string => {
  const i = args.indexOf('--' + name);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : def;
};

interface Result {
  finished: boolean;
  time: number;
  crashes: Record<string, number>;
  total: number;
  steps: number;
  off: number;
  maxD: number;
}

const pt = { x: 0, y: 0, z: 0 };
/** The autopilot's pure-pursuit steering, with extra preview for a rider who reads the trail ahead. */
function pursuit(world: World, session: Session, lead: number): number {
  const bike = session.bike;
  const trail = world.trail;
  const v = Math.max(0, bike.speedFwd);
  const look = Math.min(22, Math.max(3.2, 1.6 + 0.42 * v) + v * lead);
  trail.pointAt(Math.min(trail.length, session.s + look), 0, pt);
  const dx = pt.x - bike.x;
  const dz = pt.z - bike.z;
  const sinY = Math.sin(bike.yaw);
  const cosY = Math.cos(bike.yaw);
  const left = dx * cosY - dz * sinY;
  const fwd = dx * sinY + dz * cosY;
  const d2 = Math.max(1, left * left + fwd * fwd);
  const kappa = (2 * left) / d2;
  const kMax = Math.min(1 / 2.3, 12.8 / Math.max(0.25, v * v));
  return Math.max(-1, Math.min(1, kappa / kMax));
}

const LEAD = parseFloat(opt('lead', '0'));
TUNE.slam = parseFloat(opt('slam', String(TUNE.slam)));
const WIN = opt('win', '') ? opt('win', '').split(',').map(Number) : null;
const STEER = opt('steer', 'pwm');
const CUE = parseFloat(opt('cue', '1.16'));
const AIRHOLD = args.includes('--airhold');
const JUMPS = args.includes('--jumps');
const TRACE = parseFloat(opt('trace', '0'));
const NOISE = parseFloat(opt('noise', '0.1'));
const PERIOD = Math.round(parseFloat(opt('period', '0.2')) * 120);
const RAMP_IN = parseFloat(opt('rampin', '4.2'));
const RAMP_OUT = parseFloat(opt('rampout', '9'));
// Alternative steering law: a first-order lag towards the key, so tapping gives proportional control.
const FILTER = !args.includes('--ramp');
const ASSIST = parseFloat(opt('assist', '0.5'));
const TAU_ON = parseFloat(opt('tauon', '0.14'));
const TAU_OFF = parseFloat(opt('tauoff', '0.11'));

/** Mean steering that results from holding a key for a share `duty` of every tap period. */
function meanSteer(duty: number): number {
  let st = 0;
  let sum = 0;
  let n = 0;
  for (let p = 0; p < 6; p++) {
    for (let k = 0; k < PERIOD; k += 2) {
      const key = k < duty * PERIOD ? 1 : 0;
      st = FILTER ? st + (key - st) * (1 - Math.exp(-(1 / 60) / (key ? TAU_ON : TAU_OFF))) : approach(st, key, (key ? RAMP_IN : RAMP_OUT) / 60);
      if (p >= 3) {
        sum += st;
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
const ANALOG = args.includes('--analog');

function ride(world: World, bikeId: string, temper: Temper, seed: number): Result {
  const session = new Session(world, bikeById(bikeId));
  const guide = new Autopilot(world.trail);
  const want = neutralInput();
  const input: BikeInput = neutralInput();
  const H = 1 / 120;
  session.begin('timetrial', 0);
  const res: Result = { finished: false, time: 0, crashes: {}, total: 0, steps: 0, off: 0, maxD: 0 };
  // Perception delay: the rider acts on what the trail looked like a moment ago.
  const DELAY = Math.max(1, Math.round(parseFloat(opt('delay', '0.2')) * 120));
  const ring = new Float32Array(DELAY * 3);
  const cueRing = new Float32Array(DELAY);
  let braking = false;
  let key = 0;
  let keySign = 0;
  let airKey = 1;
  let keyOff = 0;
  let steer = 0;
  let pedal = 0;
  let brake = 0;
  let rnd = seed * 9301 + 49297;
  const rand = (): number => {
    rnd = (rnd * 9301 + 49297) % 233280;
    return rnd / 233280;
  };
  let nextDecision = 0;
  for (let step = 0; step < 120 * 900; step++) {
    guide.update(session.bike, session.s, want);
    const v = Math.max(0, session.bike.speedFwd);
    const vd = world.trail.sample(world.trail.vDesign, Math.min(world.trail.length, session.s + v * 0.5));
    const slot = (step % DELAY) * 3;
    const seenSteer = ring[slot];
    const seenV = ring[slot + 1];
    const seenVd = ring[slot + 2];
    const seenCue = cueRing[step % DELAY];
    cueRing[step % DELAY] = paceRatio(world.trail, session.s, v);
    ring[slot] = LEAD > 0 ? pursuit(world, session, LEAD) : want.steer;
    ring[slot + 1] = v;
    ring[slot + 2] = vd;
    if (step >= nextDecision) {
      // A practised player taps: within each short period the key is held for the share of the time
      // that averages out to the steering they want.
      nextDecision = step + PERIOD;
      // With the assist on, the rider only has to add what is still missing.
      const u = Math.max(-1, Math.min(1, seenSteer * (1 - ASSIST) + NOISE * (rand() - 0.5) * 2));
      // 'none' never touches the steering keys; 'crude' holds a key whenever the trail clearly bends.
      const duty = !session.bike.onGround || STEER === 'none' ? 0 : STEER === 'crude' ? (Math.abs(seenSteer) > 0.45 ? 1 : 0) : dutyFor(Math.abs(u));
      keySign = Math.sign(u);
      keyOff = step + Math.round(duty * PERIOD);
      if (temper === 'pinned') {
        pedal = 1;
        brake = 0;
      } else if (temper === 'guided') {
        // Rides flat out and brakes when the HUD's brake cue lights up.
        if (seenCue > CUE) braking = true;
        else if (seenCue < CUE - 0.1) braking = false;
        brake = braking ? 1 : 0;
        pedal = braking ? 0 : 1;
      } else if (temper === 'casual') {
        brake = seenV > seenVd * 1.28 + 1 ? 1 : 0;
        pedal = brake ? 0 : 1;
      } else {
        brake = seenV > seenVd * 1.1 + 0.5 ? 1 : 0;
        pedal = !brake && seenV < seenVd * 0.98 ? 1 : 0;
      }
      if (session.s > world.trail.finishS + 4) {
        pedal = 0;
        brake = 1;
      }
    }
    key = step < keyOff ? keySign : 0;
    // A rider who keeps a steering key down through every jump (it whips the bike in the air).
    if (AIRHOLD && !session.bike.onGround) key = airKey;
    else airKey = keySign || airKey;
    // The game's own keyboard ramp, sampled once per rendered frame.
    if (ANALOG) steer = Math.max(-1, Math.min(1, seenSteer + NOISE * Math.sin(step * 0.05)));
    else if (step % 2 === 0) {
      if (FILTER) {
        const opposing = key !== 0 && Math.sign(key) !== Math.sign(steer) && steer !== 0;
        const tau = key === 0 ? TAU_OFF : opposing ? TAU_ON * 0.6 : TAU_ON;
        steer += (key - steer) * (1 - Math.exp(-(1 / 60) / tau));
      } else {
        const rate = key === 0 ? RAMP_OUT : Math.sign(key) !== Math.sign(steer) && steer !== 0 ? 12 : RAMP_IN;
        steer = approach(steer, key, rate * (1 / 60));
      }
    }
    const air = !session.bike.onGround;
    input.steer = air ? steer * 0.3 : Math.max(-1, Math.min(1, steer + steerAssist(world.trail, session.bike, session.s, session.d, ASSIST)));
    input.whip = air ? steer : 0;
    input.pedal = pedal;
    input.brake = brake;
    input.lean = 0;
    input.spin = 0;
    input.crouch = false;
    input.trick = 0;
    const sBefore = session.s;
    session.update(H, input);
    if (JUMPS) {
      for (const f of world.trail.features) {
        if (f.lipS !== undefined && sBefore < f.lipS && session.s >= f.lipS && session.s - sBefore < 2) {
          const vd = world.trail.sample(world.trail.vDesign, f.lipS);
          console.log(`      lip ${f.kind.padEnd(6)} s=${f.lipS.toFixed(0).padStart(5)} v=${(session.bike.speed * 3.6).toFixed(0).padStart(3)} design=${(vd * 3.6).toFixed(0).padStart(3)} (${((100 * session.bike.speed) / vd).toFixed(0)}%) gap=${f.gap?.toFixed(1)} h=${f.height?.toFixed(2)}`);
        }
      }
    }
    if ((TRACE && step % 12 === 0 && session.time < TRACE) || (WIN && step % 12 === 0 && session.s > WIN[0] && session.s < WIN[1] && session.time < WIN[2])) {
      console.log(`    t=${session.time.toFixed(1)} s=${session.s.toFixed(0).padStart(4)} d=${session.d.toFixed(2).padStart(6)} v=${(v * 3.6).toFixed(0).padStart(3)} want=${seenSteer.toFixed(2).padStart(5)} now=${want.steer.toFixed(2).padStart(5)} steer=${steer.toFixed(2).padStart(5)} in=${input.steer.toFixed(2).padStart(5)} k=${world.trail.sample(world.trail.kappa, session.s).toFixed(3)} key=${key} ${session.bike.onGround ? 'G' : 'A'} ${session.state}`);
    }
    if (session.state === 'running' && session.bike.onGround) {
      const hw = world.trail.sample(world.trail.halfWidth, session.s);
      res.steps++;
      if (Math.abs(session.d) > hw) res.off++;
      res.maxD = Math.max(res.maxD, Math.abs(session.d));
    }
    for (const ev of session.events) {
      if (ev.type === 'crash') {
        res.crashes[ev.reason] = (res.crashes[ev.reason] ?? 0) + 1;
        res.total++;
        if (verbose) {
          const f = world.trail.featureAt(session.s);
          const sec = world.trail.sections.find((x) => session.s >= x.s0 && session.s <= x.s1);
          console.log(`      ${ev.reason.padEnd(8)} s=${session.s.toFixed(0).padStart(5)} d=${session.d.toFixed(1).padStart(5)} v=${(ev.speed * 3.6).toFixed(0).padStart(3)} km/h vd=${(world.trail.sample(world.trail.vDesign, session.s) * 3.6).toFixed(0)} ${sec?.type ?? ''} ${f?.kind ?? ''}`);
        }
      }
    }
    session.events.length = 0;
    if ((session.state === 'crashed' && session.crashTimer > 2.1) || session.stuckTime > 2.5) {
      // Back on the trail: the rider starts from what they see now, not from the crash.
      session.respawn();
      steer = 0;
      key = 0;
      keySign = 0;
      keyOff = 0;
      ring.fill(0);
      cueRing.fill(0);
      braking = false;
      for (let k = 0; k < DELAY; k++) ring[k * 3 + 2] = 99;
    }
    if (session.state === 'finished') {
      res.finished = true;
      break;
    }
    if (res.total > 80) break;
  }
  res.time = session.time;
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
    session.update(1 / 120, input);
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
const runs = parseInt(opt('runs', '2'), 10);
for (const level of targets) {
  const world = buildWorldSync(level);
  const pace = paceOf(world);
  console.log(`\n== ${level.name} [${level.id}] pace ${pace.toFixed(1)} s, bike ${bikeId}`);
  for (const temper of (opt('tempers', 'careful,guided,casual,pinned').split(',') as Temper[])) {
    for (let r = 0; r < runs; r++) {
      const res = ride(world, bikeId, temper, r + 1);
      const list = Object.entries(res.crashes)
        .map(([k, n]) => `${k}×${n}`)
        .join(' ');
      console.log(`  ${temper.padEnd(8)} ${res.finished ? res.time.toFixed(1).padStart(6) + ' s' : '   DNF  '}  ${medal(res.time, pace).padEnd(8)} crashes ${String(res.total).padStart(2)} ${list}  off-tread ${((100 * res.off) / Math.max(1, res.steps)).toFixed(0)}%`);
    }
  }
}
