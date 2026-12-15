// One run down a trail: timing, checkpoints, respawns, course-cutting protection and scoring.
// Independent of rendering so it can be exercised headlessly.
import { clamp } from '../core/math';
import { Bike, BikeEvent, BikeInput, CrashReason } from './bike';
import { BikeSpec } from './bikes';
import { TrickEvent, TrickSystem } from './tricks';
import { World } from './world';

export type RunState = 'ready' | 'countdown' | 'running' | 'crashed' | 'finished';
export type RunMode = 'timetrial' | 'freeride';

export type SessionEvent =
  | { type: 'countdown'; n: number }
  | { type: 'go' }
  | { type: 'checkpoint'; index: number; time: number; delta: number | null }
  | { type: 'finish'; time: number; delta: number | null }
  | { type: 'crash'; reason: CrashReason; speed: number }
  | { type: 'respawn' }
  | { type: 'offcourse'; on: boolean }
  | { type: 'bike'; ev: BikeEvent }
  | { type: 'trick'; ev: TrickEvent };

const loc = { s: 0, d: 0, dist: 0 };
const pt = { x: 0, y: 0, z: 0 };

export class Session {
  readonly world: World;
  readonly bike: Bike;
  readonly tricks = new TrickSystem();
  mode: RunMode = 'timetrial';
  state: RunState = 'ready';
  /** Run clock in seconds. */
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
  private safeTimer = 0;

  constructor(world: World, spec: BikeSpec) {
    this.world = world;
    this.bike = new Bike(spec);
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
    this.offCourse = false;
    this.offCourseTime = 0;
    this.maxSpeed = 0;
    this.airTimeTotal = 0;
    this.distance = 0;
    this.events.length = 0;
    this.tricks.reset();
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

  /** True where a respawn would leave the rider enough room before the next feature. */
  private isSafeSpot(s: number): boolean {
    const trail = this.world.trail;
    for (const f of trail.features) {
      if (f.kind === 'rockgarden') {
        if (s > f.s0 - 6 && s < f.s1 + 4) return false;
        continue;
      }
      if (f.kind !== 'table' && f.kind !== 'double' && f.kind !== 'drop') continue;
      // About two seconds of run-in at the pace the feature was built for.
      const runIn = Math.max(14, 2 * trail.sample(trail.vDesign, f.s0));
      const end = (f.landS ?? f.s1) + 8;
      if (s > f.s0 - runIn && s < end) return false;
    }
    return true;
  }

  respawn(): void {
    const trail = this.world.trail;
    let s = clamp(this.lastSafeS - 3, trail.startS, trail.finishS - 5);
    // Walk back to a spot that is not in the middle of a feature.
    for (let i = 0; i < 160 && !this.isSafeSpot(s) && s > trail.startS + 1; i++) s -= 2;
    s = Math.max(trail.startS, s);
    trail.pointAt(s, 0, pt);
    // Rolling restart. Ahead of a jump the rider needs the pace the jump was built for.
    const vd = trail.sample(trail.vDesign, s);
    let speed = Math.min(vd * 0.85, 11);
    for (const f of trail.features) {
      if ((f.kind === 'table' || f.kind === 'double' || f.kind === 'drop') && f.s0 > s && f.s0 - s < 70) speed = Math.max(speed, vd * 0.96);
    }
    if (s <= trail.startS + 1) speed = 0;
    this.bike.reset(this.world, pt.x, pt.z, trail.headingAt(s), speed);
    this.s = s;
    this.d = 0;
    this.progress = Math.max(trail.startS, Math.min(this.progress, s));
    this.state = this.state === 'finished' ? 'finished' : 'running';
    this.crashTimer = 0;
    this.stuckTime = 0;
    this.offCourse = false;
    this.offCourseTime = 0;
    this.events.push({ type: 'respawn' });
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
    for (const ev of bike.events) this.events.push({ type: 'bike', ev });
    for (const ev of this.tricks.events) this.events.push({ type: 'trick', ev });
    this.tricks.events.length = 0;

    if (this.state === 'running') this.time += dt;
    this.stuckTime = this.state === 'running' && bike.speed < 0.9 && this.time > 2.5 ? this.stuckTime + dt : 0;
    this.distance += bike.speed * dt;
    if (bike.speed > this.maxSpeed) this.maxSpeed = bike.speed;
    if (!bike.onGround) this.airTimeTotal += dt;

    if (bike.crashed) {
      bike.events.length = 0;
      if (this.state === 'running') {
        this.state = 'crashed';
        this.crashes++;
      }
      this.crashTimer = 0;
      this.events.push({ type: 'crash', reason: bike.crashReason ?? 'landing', speed: bike.speed });
      return;
    }
    bike.events.length = 0;

    // Trail coordinates. A local search around the legitimate progress keeps this continuous.
    trail.locate(bike.x, bike.z, this.progress, loc);
    let onCourse = loc.dist < 28;
    if (onCourse) {
      this.s = loc.s;
      this.d = loc.d;
      if (loc.s > this.progress && loc.s - this.progress < 45) this.progress = loc.s;
    } else {
      trail.locate(bike.x, bike.z, -1, loc);
      this.s = loc.s;
      this.d = loc.d;
      // Rejoining close to where we left is fine; popping out further down the hill is a cut.
      if (Math.abs(loc.s - this.progress) < 45 && loc.dist < 28) onCourse = true;
    }

    // Safe respawn spot bookkeeping.
    const hw = trail.sample(trail.halfWidth, this.s);
    if (bike.onGround && bike.contact[0] && bike.contact[1] && Math.abs(this.d) < hw + 0.9 && onCourse && bike.speed > 1.5) {
      this.safeTimer += dt;
      if (this.safeTimer > 0.6 && this.isSafeSpot(this.s) && Math.abs(this.s - this.progress) < 10) {
        this.lastSafeS = this.s;
        this.safeTimer = 0;
      }
    } else {
      this.safeTimer = 0;
    }

    if (this.state !== 'running') return;

    // Off-course detection.
    const lost = !onCourse || Math.abs(this.d) > 38 || !this.world.terrain.inside(bike.x, bike.z, 12);
    if (lost) {
      this.offCourseTime += dt;
      if (!this.offCourse && this.offCourseTime > 1.2) {
        this.offCourse = true;
        this.events.push({ type: 'offcourse', on: true });
      }
      if (this.offCourseTime > 6 || !this.world.terrain.inside(bike.x, bike.z, 6)) this.respawn();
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
