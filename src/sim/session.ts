// One run down a trail: timing, checkpoints, respawns, course-cutting protection, the built
// features and how each one went, and scoring. Independent of rendering so it can be exercised
// headlessly.
import { clamp } from '../core/math';
import { Bike, BikeEvent, BikeInput, CrashReason, LandGrade, Landing } from './bike';
import { BikeSpec } from './bikes';
import { TrickEvent, TrickSystem } from './tricks';
import { World } from './world';

export type RunState = 'ready' | 'countdown' | 'running' | 'crashed' | 'finished';
export type RunMode = 'timetrial' | 'freeride';

/** The features a run is judged on. */
export type JumpKind = 'table' | 'double' | 'drop';
/** How a feature went: the landing grades, plus `rolled` (never left the ground) and `crashed`. */
export type FeatureResult = LandGrade | 'rolled' | 'crashed';

export interface RunFeature {
  /** Position among the trail's tables, doubles and drops, in riding order. */
  index: number;
  kind: JumpKind;
  /** Arc length where the feature begins (the foot of the face, the start of a drop's shelf). */
  s0: number;
  /** Arc length of the lip, of the landing sweet spot and of the landing ramp (knuckle to run-out). */
  lipS: number;
  landS: number;
  rampS0: number;
  rampS1: number;
  /** Horizontal flight (m) and height (m: lip height for jumps, the fall for drops). */
  gap: number;
  height: number;
  /** Speed at the lip the feature was built for (m/s). */
  speed: number;
  /** Latest result, null until the feature has been ridden. */
  result: FeatureResult | null;
  points: number;
}

export type SessionEvent =
  | { type: 'countdown'; n: number }
  | { type: 'go' }
  | { type: 'checkpoint'; index: number; time: number; delta: number | null }
  | { type: 'finish'; time: number; delta: number | null }
  | { type: 'crash'; reason: CrashReason; speed: number }
  /** `penalty`: seconds added to the clock; `feature`: the feature the rider was put back before, or -1. */
  | { type: 'respawn'; penalty: number; feature: number }
  /** `cut`: the rider came down on a later part of the trail instead of riding to it. */
  | { type: 'offcourse'; on: boolean; cut?: boolean }
  | { type: 'bike'; ev: BikeEvent }
  | { type: 'trick'; ev: TrickEvent }
  /** A feature is coming up (about 40 m before its lip). `speed` is what it was built for (m/s). */
  | { type: 'feature'; index: number; kind: JumpKind; gap: number; height: number; speed: number }
  /** A feature has been ridden, rolled or crashed on. `long`: the rider came down past its landing. */
  | { type: 'featureResult'; index: number; kind: JumpKind; result: FeatureResult; points: number; long?: boolean }
  /** A landing after real air. `feature` is the feature it belongs to, or -1 (a hop, a natural lip). */
  | { type: 'landing'; grade: LandGrade; airtime: number; distance: number; height: number; impact: number; feature: number; points: number };

/** Seconds a reset to the last feature adds to the clock. */
export const RESET_PENALTY = 3;
/** How far before its lip a feature is announced, and how far before it a reset puts the rider (m). */
const ANNOUNCE_DIST = 40;
const RESET_DIST = 28;
/** A crash puts the rider back before the same spot this many times in a row; after that they are waved past it. */
const CRASH_TRIES = 3;
/** Crashes this close together along the trail (m) count as the same spot. */
const SAME_SPOT = 30;
/** Turning up this far (m) ahead of the part of the trail ridden so far is a cut, not progress. */
const CUT_DIST = 45;
/** Shortest flight (s) that is worth a landing verdict of its own. */
const MIN_AIR = 0.35;

const loc = { s: 0, d: 0, dist: 0 };
const pt = { x: 0, y: 0, z: 0 };

/** Points for a feature: bigger is worth more, and the landing decides how much of it is paid. */
function featurePoints(f: RunFeature, result: FeatureResult): number {
  const size = f.kind === 'drop' ? 120 + 180 * f.height : (f.kind === 'double' ? 140 : 100) + 28 * f.gap;
  const share = result === 'sweet' ? 1.5 : result === 'clean' ? 1 : result === 'heavy' ? 0.35 : result === 'short' ? 0.15 : 0;
  return Math.round((size * share) / 5) * 5;
}

export class Session {
  readonly world: World;
  readonly bike: Bike;
  readonly tricks = new TrickSystem();
  mode: RunMode = 'timetrial';
  state: RunState = 'ready';
  /** Run clock in seconds (reset penalties included). */
  time = 0;
  countdown = 0;
  /** Nearest trail coordinates of the bike. */
  s = 0;
  d = 0;
  /** Legitimate progress along the course (cannot skip ahead by cutting). */
  progress = 0;
  cpIndex = 0;
  splits: number[] = [];
  /** Reference splits (personal best or ghost) for deltas. */
  refSplits: number[] | null = null;
  finishTime = 0;
  crashes = 0;
  crashTimer = 0;
  lastSafeS = 0;
  offCourse = false;
  offCourseTime = 0;
  maxSpeed = 0;
  airTimeTotal = 0;
  distance = 0;
  events: SessionEvent[] = [];
  /** Seconds the bike has been (nearly) stationary during a run: wedged against something. */
  stuckTime = 0;
  /** The trail's tables, doubles and drops with how each went in this run. */
  readonly featureList: RunFeature[] = [];
  featuresTotal = 0;
  /** Features landed sweet or clean. */
  featuresCleaned = 0;
  /** Sum of the points of the features. */
  featureScore = 0;
  /** Seconds of reset penalties in this run. */
  penaltyTime = 0;
  private safeTimer = 0;
  /** Feature the last crash belonged to (-1: none) and where along the trail it happened. */
  private crashFeature = -1;
  private crashFeature0 = -2;
  private crashS = -1e9;
  /** Crashes in a row at the same feature or the same spot. */
  private crashRun = 0;
  /** Feature announced last, feature the bike is in the air over, and the one resolved last (with its age). */
  private announced = -1;
  private attempt = -1;
  private resolved = -1;
  private resolvedAge = 0;
  /** Features that still wait for a result on this pass (a reset opens them again). */
  private open: boolean[] = [];

  constructor(world: World, spec: BikeSpec) {
    this.world = world;
    this.bike = new Bike(spec);
    const trail = world.trail;
    for (const f of trail.features) {
      if (f.kind !== 'table' && f.kind !== 'double' && f.kind !== 'drop') continue;
      const lipS = f.lipS ?? f.s0;
      const landS = f.landS ?? f.s1;
      this.featureList.push({
        index: this.featureList.length,
        kind: f.kind,
        s0: Math.min(f.s0, lipS),
        lipS,
        landS,
        rampS0: f.rampS0 ?? landS - 1,
        rampS1: f.rampS1 ?? f.s1,
        gap: f.gap ?? 0,
        height: f.height ?? 0,
        speed: f.speed ?? trail.sample(trail.vDesign, lipS),
        result: null,
        points: 0,
      });
      this.open.push(true);
    }
    this.featuresTotal = this.featureList.length;
    this.placeAtStart();
  }

  placeAtStart(): void {
    const trail = this.world.trail;
    trail.pointAt(trail.startS, 0, pt);
    this.bike.reset(this.world, pt.x, pt.z, trail.headingAt(trail.startS), 0);
    this.s = trail.startS;
    this.d = 0;
    this.progress = trail.startS;
    this.lastSafeS = trail.startS;
  }

  /** Reset everything and begin the countdown (or start immediately when seconds is 0). */
  begin(mode: RunMode, countdownSeconds: number): void {
    this.mode = mode;
    this.time = 0;
    this.cpIndex = 0;
    this.splits = [];
    this.finishTime = 0;
    this.crashes = 0;
    this.crashTimer = 0;
    this.crashFeature = -1;
    this.crashFeature0 = -2;
    this.crashS = -1e9;
    this.crashRun = 0;
    this.offCourse = false;
    this.offCourseTime = 0;
    this.maxSpeed = 0;
    this.airTimeTotal = 0;
    this.distance = 0;
    this.events.length = 0;
    this.tricks.reset();
    for (const f of this.featureList) {
      f.result = null;
      f.points = 0;
      this.open[f.index] = true;
    }
    this.featuresCleaned = 0;
    this.featureScore = 0;
    this.penaltyTime = 0;
    this.announced = -1;
    this.attempt = -1;
    this.resolved = -1;
    this.placeAtStart();
    if (countdownSeconds > 0) {
      this.state = 'countdown';
      this.countdown = countdownSeconds;
      this.events.push({ type: 'countdown', n: Math.ceil(countdownSeconds) });
    } else {
      this.state = 'running';
      this.events.push({ type: 'go' });
    }
  }

  /** Put the bike on the centre line at s, rolling, and clear everything a crash leaves behind. */
  private placeAt(s: number, speed: number): void {
    const trail = this.world.trail;
    trail.pointAt(s, 0, pt);
    this.bike.reset(this.world, pt.x, pt.z, trail.headingAt(s), speed);
    this.s = s;
    this.d = 0;
    this.progress = Math.max(trail.startS, Math.min(this.progress, s));
    this.state = this.state === 'finished' ? 'finished' : 'running';
    this.crashTimer = 0;
    this.stuckTime = 0;
    this.offCourse = false;
    this.offCourseTime = 0;
    this.safeTimer = 0;
    this.announced = -1;
    this.attempt = -1;
    this.resolved = -1;
    // Whatever lies ahead of here is ridden again.
    for (const f of this.featureList) if (f.lipS > s) this.open[f.index] = true;
  }

  /** Where a rider is put to line up for a feature: a run-in before its lip, clear of the landing before it. */
  private runIn(target: number): number {
    const trail = this.world.trail;
    const f = this.featureList[target];
    let s = f.lipS - RESET_DIST;
    if (target > 0) s = Math.max(s, this.featureList[target - 1].rampS1 + 6);
    return clamp(s, trail.startS, Math.max(trail.startS, f.lipS - 8));
  }

  /**
   * Back on the trail after a crash or a wrong turn, rolling.
   *
   * A crash on a feature puts the rider on its run-in at the pace it was built for. Anything else
   * puts them a little before where the tyres last had the tread, slow enough for what comes next.
   * Nobody is left to fail at the same place for ever: the third crash in a row at one feature or
   * one spot waves the rider past it.
   */
  respawn(): void {
    const trail = this.world.trail;
    const list = this.featureList;
    const past = this.crashRun >= CRASH_TRIES;
    let target = -1;
    let s: number;
    if (this.crashFeature >= 0) {
      if (past) s = list[this.crashFeature].rampS1 + 6;
      else {
        target = this.crashFeature;
        s = this.runIn(target);
      }
    } else {
      s = past ? Math.max(this.crashS, this.lastSafeS) + 12 : this.lastSafeS - 6;
    }
    this.crashFeature = -1;
    if (past) this.crashRun = 0;
    s = clamp(s, trail.startS, trail.finishS - 5);
    // The middle of a feature or of a rock garden is no place to start from.
    for (let pass = 0; pass < 8 && target < 0; pass++) {
      let moved = false;
      for (const f of list) {
        if (s <= f.lipS - RESET_DIST || s >= f.rampS1 + 6) continue;
        if (s > f.rampS0 && (past || !this.open[f.index])) {
          // On the way out of a landing that is behind the rider: carry on from the end of it.
          s = f.rampS1 + 6;
          moved = true;
        } else {
          target = f.index;
          s = this.runIn(target);
        }
        break;
      }
      if (target >= 0) break;
      for (const f of trail.features) {
        if (f.kind !== 'rockgarden' || s <= f.s0 - 6 || s >= f.s1 + 4) continue;
        s = past ? f.s1 + 4 : f.s0 - 8;
        moved = true;
        break;
      }
      s = clamp(s, trail.startS, trail.finishS - 5);
      if (!moved) break;
    }
    let speed: number;
    if (target >= 0) {
      // Lined up for a feature: the pace it was built for.
      speed = trail.sample(trail.vDesign, s) * 0.98;
    } else {
      // Open trail: a touch under its pace, and no faster than what the next seconds can take.
      let slowest = trail.sample(trail.vDesign, s);
      for (let k = 1; k <= 6; k++) slowest = Math.min(slowest, trail.sample(trail.vDesign, Math.min(trail.length, s + k * 5)));
      speed = Math.min(trail.sample(trail.vDesign, s) * 0.9, slowest * 0.95, 12);
    }
    if (s <= trail.startS + 1) speed = 0;
    this.placeAt(s, speed);
    if (past) this.progress = Math.max(this.progress, s);
    this.lastSafeS = s;
    this.events.push({ type: 'respawn', penalty: 0, feature: target });
  }

  /**
   * The rider's own reset: back to a run-in before the last feature reached (the one being
   * approached or ridden, else the one just behind), at the pace it was built for. Costs
   * `RESET_PENALTY` seconds.
   */
  resetToFeature(): void {
    if (this.state !== 'running' && this.state !== 'crashed') return;
    const trail = this.world.trail;
    let target = -1;
    for (const f of this.featureList) if (f.lipS - ANNOUNCE_DIST <= this.progress) target = f.index;
    this.crashFeature = -1;
    this.crashRun = 0;
    if (target < 0) {
      this.lastSafeS = trail.startS;
      this.respawn();
      this.events.pop();
    } else {
      const s = this.runIn(target);
      this.placeAt(s, s <= trail.startS + 1 ? 0 : trail.sample(trail.vDesign, s) * 0.98);
      this.lastSafeS = s;
    }
    this.time += RESET_PENALTY;
    this.penaltyTime += RESET_PENALTY;
    this.events.push({ type: 'respawn', penalty: RESET_PENALTY, feature: target });
  }

  /** Record how a feature went; a later pass replaces an earlier one. */
  private resolve(f: RunFeature, result: FeatureResult, long = false): number {
    const points = featurePoints(f, result);
    this.tricks.award(points - f.points);
    f.result = result;
    f.points = points;
    this.open[f.index] = false;
    this.resolved = f.index;
    this.resolvedAge = 0;
    let cleaned = 0;
    let score = 0;
    for (const g of this.featureList) {
      if (g.result === 'sweet' || g.result === 'clean') cleaned++;
      score += g.points;
    }
    this.featuresCleaned = cleaned;
    this.featureScore = score;
    this.events.push({ type: 'featureResult', index: f.index, kind: f.kind, result, points, long });
    return points;
  }

  /** Feature whose take-off holds the arc length s, or -1. */
  private featureAtTakeoff(s: number): number {
    for (const f of this.featureList) {
      // Anywhere on the face counts: a pop let go early still is an attempt at the jump.
      const face = f.kind === 'drop' ? 3 : 12;
      if (s > f.lipS - face && s < f.lipS + 3) return f.index;
    }
    return -1;
  }

  /** Grade a touchdown: the bike says how hard and how straight, the feature says where. */
  private onLanding(land: Landing): void {
    const bike = this.bike;
    const index = this.attempt;
    this.attempt = -1;
    if (index < 0) {
      if (land.air < MIN_AIR) return;
      // A hop or a natural lip: a small bonus for getting it right.
      const points = land.grade === 'sweet' ? 40 : land.grade === 'clean' ? 15 : 0;
      this.tricks.award(points);
      this.events.push({ type: 'landing', grade: land.grade, airtime: land.air, distance: land.dist, height: land.height, impact: land.impact, feature: -1, points });
      return;
    }
    const f = this.featureList[index];
    let grade: LandGrade = land.grade;
    if (this.s < f.rampS0 - 0.6) {
      // Barely left the ground: that was rolling it, not jumping it.
      if (land.air < MIN_AIR) return;
      // Short of the landing: on the deck of a table, in the hole of a double, on the shelf of a drop.
      // It costs speed: a little when the landing was nearly reached on a table, a lot otherwise.
      grade = 'short';
      const near = f.kind === 'table' && this.s > f.rampS0 - 2.2;
      bike.scrub(land.grade === 'heavy' ? 0.94 : near ? 0.94 : f.kind === 'table' ? 0.86 : 0.76);
    } else if (this.s > f.rampS1 + 1.5 && grade === 'sweet') {
      // Past the ramp, on the flat: a good save, not a sweet landing.
      grade = 'clean';
    }
    land.grade = grade;
    const points = this.resolve(f, grade, this.s > f.rampS1 + 1.5);
    this.events.splice(this.events.length - 1, 0, { type: 'landing', grade, airtime: land.air, distance: land.dist, height: land.height, impact: land.impact, feature: index, points });
  }

  update(dt: number, input: BikeInput): void {
    const trail = this.world.trail;
    const bike = this.bike;

    if (this.state === 'countdown') {
      const before = Math.ceil(this.countdown);
      this.countdown -= dt;
      const after = Math.ceil(this.countdown);
      if (this.countdown <= 0) {
        this.state = 'running';
        this.events.push({ type: 'go' });
      } else if (after !== before) {
        this.events.push({ type: 'countdown', n: after });
      }
      return;
    }
    if (this.state === 'ready') return;

    if (this.state === 'crashed') {
      this.crashTimer += dt;
      if (this.mode === 'timetrial') this.time += dt;
      return;
    }

    bike.step(dt, input, this.world);
    this.tricks.update(dt, bike, bike.events);
    let landing: Landing | null = null;
    let tookOff = false;
    for (const ev of bike.events) {
      this.events.push({ type: 'bike', ev });
      if (ev.type === 'land' && ev.land) landing = ev.land;
      if (ev.type === 'takeoff') tookOff = true;
    }
    for (const ev of this.tricks.events) this.events.push({ type: 'trick', ev });
    this.tricks.events.length = 0;

    if (this.state === 'running') this.time += dt;
    this.stuckTime = this.state === 'running' && bike.speed < 0.9 && this.time > 2.5 ? this.stuckTime + dt : 0;
    this.distance += bike.speed * dt;
    if (bike.speed > this.maxSpeed) this.maxSpeed = bike.speed;
    if (!bike.onGround) this.airTimeTotal += dt;
    this.resolvedAge += dt;

    if (bike.crashed) {
      bike.events.length = 0;
      if (this.state === 'running') {
        this.state = 'crashed';
        this.crashes++;
      }
      this.crashTimer = 0;
      this.events.push({ type: 'crash', reason: bike.crashReason ?? 'landing', speed: bike.speed });
      // A crash in the air over a feature, on it, or straight out of its landing is that feature's result.
      let index = this.attempt;
      if (index < 0 && this.resolved >= 0 && this.resolvedAge < 0.8) index = this.resolved;
      if (index < 0) for (const f of this.featureList) if (this.open[f.index] && this.s > f.lipS - 2 && this.s < f.rampS1 + 4) index = f.index;
      this.attempt = -1;
      if (index >= 0) this.resolve(this.featureList[index], 'crashed');
      // The same feature or the same spot again?
      const same = index >= 0 ? index === this.crashFeature0 : this.crashFeature0 < 0 && Math.abs(this.s - this.crashS) < SAME_SPOT;
      this.crashRun = same ? this.crashRun + 1 : 1;
      this.crashFeature = this.crashFeature0 = index;
      this.crashS = this.s;
      return;
    }
    bike.events.length = 0;

    // Trail coordinates. The search starts around the legitimate progress, which keeps it continuous
    // where the trail doubles back on itself.
    trail.locate(bike.x, bike.z, this.progress, loc);
    this.s = loc.s;
    this.d = loc.d;
    const ahead = loc.s - this.progress;
    // On course means near the trail at the part of it the rider has reached by riding it. Coming
    // down on a later stretch (flying off a corner onto the trail below) is a cut.
    const cut = loc.dist < 28 && ahead >= CUT_DIST;
    const onCourse = loc.dist < 28 && Math.abs(ahead) < CUT_DIST;
    if (onCourse && ahead > 0) this.progress = loc.s;

    // Features: announce the next one, follow the attempt, and settle the ones left behind.
    if (tookOff) {
      trail.locate(bike.takeoffX, bike.takeoffZ, this.progress, loc);
      this.attempt = loc.dist < 6 ? this.featureAtTakeoff(loc.s) : -1;
    }
    if (landing) this.onLanding(landing);
    else if (this.attempt >= 0 && bike.onGround && bike.groundTime > 0.25) this.attempt = -1;
    if (this.state === 'running') {
      for (const f of this.featureList) {
        if (!this.open[f.index]) continue;
        if (this.s > f.rampS1 + 2 && this.attempt !== f.index && Math.abs(this.s - this.progress) < 10) {
          this.resolve(f, 'rolled');
        } else if (f.lipS > this.s) {
          if (f.lipS - this.s < ANNOUNCE_DIST && this.announced !== f.index && onCourse) {
            this.announced = f.index;
            this.events.push({ type: 'feature', index: f.index, kind: f.kind, gap: f.gap, height: f.height, speed: f.speed });
          }
          break;
        }
      }
    }

    // Where the tyres last had the tread under control: a respawn starts from there.
    const hw = trail.sample(trail.halfWidth, this.s);
    if (bike.onGround && bike.contact[0] && bike.contact[1] && Math.abs(this.d) < hw + 0.9 && onCourse && bike.speed > 1.5) {
      this.safeTimer += dt;
      if (this.safeTimer > 0.4 && Math.abs(this.s - this.progress) < 10) this.lastSafeS = this.s;
    } else {
      this.safeTimer = 0;
    }

    if (this.state !== 'running') return;

    // Off-course detection.
    const lost = !onCourse || Math.abs(this.d) > 38 || !this.world.terrain.inside(bike.x, bike.z, 12);
    if (lost) {
      this.offCourseTime += dt;
      // A cut is called at once; a rider who has merely wandered off gets time to find the way back.
      if (!this.offCourse && this.offCourseTime > (cut ? 0.3 : 1.2)) {
        this.offCourse = true;
        this.events.push({ type: 'offcourse', on: true, cut });
      }
      if (this.offCourseTime > (cut ? 1.4 : 6) || !this.world.terrain.inside(bike.x, bike.z, 6)) this.respawn();
    } else {
      this.offCourseTime = 0;
      if (this.offCourse) {
        this.offCourse = false;
        this.events.push({ type: 'offcourse', on: false });
      }
    }

    // Checkpoints and finish.
    while (this.cpIndex < trail.checkpoints.length && this.progress >= trail.checkpoints[this.cpIndex]) {
      const ref = this.refSplits && this.refSplits.length > this.cpIndex ? this.refSplits[this.cpIndex] : null;
      this.splits.push(this.time);
      this.events.push({ type: 'checkpoint', index: this.cpIndex, time: this.time, delta: ref === null ? null : this.time - ref });
      this.cpIndex++;
      this.lastSafeS = Math.max(this.lastSafeS, Math.min(this.progress, trail.checkpoints[this.cpIndex - 1]));
    }
    if (this.progress >= trail.finishS && this.cpIndex >= trail.checkpoints.length) {
      this.finishTime = this.time;
      this.splits.push(this.time);
      this.state = 'finished';
      const n = trail.checkpoints.length;
      const ref = this.refSplits && this.refSplits.length > n ? this.refSplits[n] : null;
      this.events.push({ type: 'finish', time: this.time, delta: ref === null ? null : this.time - ref });
    }
  }
}
