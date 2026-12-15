// ---------------------------------------------------------------------------
// MUDRIDE — game shell: run logic, progression, state machine
// ---------------------------------------------------------------------------
import { Renderer } from '../gfx/renderer.js';
import { Camera } from '../gfx/camera.js';
import { Env } from '../gfx/env.js';
import { Scenery } from '../gfx/scenery.js';
import { drawBike, PAINTS } from '../gfx/bike_render.js';
import { Rider, KITS } from '../gfx/rider_render.js';
import { Bike, BIKES, UPGRADE_DEFS } from '../sim/bike.js';
import { buildTrail } from './trailgen.js';
import { VFX } from './vfx.js';
import { PT } from '../gfx/particles.js';
import { TrickSystem } from './tricks.js';
import { Input } from '../core/input.js';
import { Save } from '../core/save.js';
import { Audio } from '../core/audio.js';
import { BIOMES } from '../data/biomes.js';
import { TRAILS, TRAIL_BY_ID } from '../data/levels.js';
import { clamp, clamp01, lerp, damp, smoothstep, mixc, fmtTime, fmtNum, wrapAngle, TAU } from '../core/math.js';
import { drawProps } from '../gfx/props.js';
import { AutoRider } from './autorider.js';

export const STATE = {
  BOOT: 'boot', MENU: 'menu', SELECT: 'select', GARAGE: 'garage',
  COUNTDOWN: 'countdown', PLAY: 'play', PAUSE: 'pause', CRASH: 'crash',
  RESULTS: 'results', SETTINGS: 'settings', STATS: 'stats', HOWTO: 'howto',
};

export class Game {
  constructor(canvas, uiRoot) {
    this.canvas = canvas;
    this.renderer = new Renderer(canvas);
    this.cam = new Camera();
    this.env = new Env();
    this.scenery = new Scenery();
    this.rider = new Rider();
    this.save = new Save();
    this.input = new Input(this.save.data.binds || undefined);
    this.audio = new Audio();
    this.vfx = new VFX(this.renderer.glc);
    this.tricks = new TrickSystem();
    this.bike = new Bike(this.save.data.bike || 'scrambler', this.save.bikeState(this.save.data.bike || 'scrambler').upgrades);
    this.state = STATE.BOOT;
    this.prevState = null;
    this.terrain = null;
    this.trail = null;
    this.biome = BIOMES.forest;
    this.time = 0;
    this.runTime = 0;
    this.countdown = 0;
    this.checkpoint = 0;
    this.crashTimer = 0;
    this.crashes = 0;
    this.finished = false;
    this.results = null;
    this.toasts = [];
    this.popups = [];
    this.flash = 0;
    this.slowmo = 1;
    this.ghost = null;
    this.ghostPlay = null;
    this.recording = [];
    this.recordAcc = 0;
    this.stateTime = 0;
    this.applySettings();
    this.menuScrollX = 0;
    this.lastLightning = 0;
    this.objectiveState = {};
    this.lastSpeedKmh = 0;
    this.hudAlpha = 1;
    this.freeRide = false;
    this.sessionCoins = 0;
    this.photoMode = false;
    // Adaptive quality. A fixed 'high' default is a bet on the player's GPU;
    // this watches real frame times and gives ground if the machine cannot
    // hold a playable rate. It never steps back up on its own, because a
    // machine sitting right on the boundary would then oscillate.
    this.perf = { samples: [], warm: 4 };
    this.perfLocked = false;
  }

  static QUALITY_ORDER = ['low', 'medium', 'high', 'ultra'];

  tickPerf(dtRaw) {
    if (this.perfLocked) return;
    const p = this.perf;
    // a frame over a third of a second is a stall, a tab switch or a load,
    // not a measurement
    if (dtRaw > 0.34 || dtRaw <= 0) { p.samples.length = 0; p.warm = 2; return; }
    if (p.warm > 0) { p.warm -= dtRaw; return; }
    p.samples.push(dtRaw);
    if (p.samples.length < 120) return;
    const median = p.samples.slice().sort((a, b) => a - b)[60];
    p.samples.length = 0;
    const order = Game.QUALITY_ORDER;
    const i = order.indexOf(this.save.s.quality);
    if (i <= 0) { this.perfLocked = true; return; }
    // A display capped at 30 Hz hands out 33 ms frames however light the
    // scene is, and one threshold would walk such a machine all the way down
    // for no reason. The last step costs the most, so it asks for clearer
    // evidence: under 25 fps rather than under 42.
    if (median <= (i === 1 ? 0.040 : 0.0238)) return;
    const next = order[i - 1];
    this.save.s.quality = next;
    this.save.mark();
    this.applySettings();
    this.toast('GRAPHICS LOWERED', `${next.toUpperCase()} \u00b7 change it in settings`, '#ffcf4a');
    p.warm = 4;
  }

  applySettings() {
    const s = this.save.s;
    this.renderer.setQuality(s.quality);
    this.vfx.quality = { low: 0.35, medium: 0.7, high: 1.0, ultra: 1.5 }[s.quality] ?? 1;
    this.cam.baseScale = 64 * (s.fov ?? 1);
    this.audio.setVolumes(s.master, s.sfx, s.music);
  }

  setState(s) {
    this.prevState = this.state;
    this.state = s;
    this.stateTime = 0;
    if (this.onStateChange) this.onStateChange(s, this.prevState);
  }

  // --- trail lifecycle -----------------------------------------------------
  loadTrail(id, opts = {}) {
    const trail = TRAIL_BY_ID[id] || TRAILS[0];
    this.trail = trail;
    this.biome = BIOMES[trail.biome] || BIOMES.forest;
    this.terrain = buildTrail({
      length: trail.length, seed: trail.seed, startHeight: trail.startHeight,
      biome: {
        mud: trail.ground.mud, wet: trail.ground.wet,
        groundMat: trail.ground.mat, roughness: trail.ground.rough,
      },
      features: trail.features,
    });
    this.env.applyBiome(this.biome, trail.seed % 97);
    this.freeRide = !!opts.freeRide;
    this.showcase = false;
    this.parkX = null;

    const bikeId = this.save.data.bike;
    const bs = this.save.bikeState(bikeId);
    this.bike.setSpec(bikeId, bs.upgrades);
    this.respawnAt(this.terrain.startX, 0);
    this.bike.mudLoad = 0;

    this.runTime = 0;
    this.checkpoint = 0;
    this.crashes = 0;
    this.finished = false;
    this.results = null;
    this.tricks.reset();
    this.vfx.clear();
    this.terrain.resetDeform();
    this.toasts.length = 0;
    this.popups.length = 0;
    this.sessionCoins = 0;
    this.objectiveState = { airTime: 0, topSpeed: 0, flips: 0, combo: 0, crashed: false, gaps: new Set() };
    this.recording = [];
    this.recordAcc = 0;
    this.bailTimer = 0;
    this.stuckTimer = 0;
    this.stuckX = this.bike.body.x;
    const saved = this.save.trail(trail.id);
    this.ghostPlay = (saved.ghost && this.save.s.showGhost) ? { data: saved.ghost, t: 0 } : null;
    this.cam.x = this.bike.body.x;
    this.cam.y = this.bike.body.y + 2;
    this.cam.scale = this.cam.baseScale;
    this.countdown = opts.freeRide ? 0.9 : 3.2;
    this.setState(STATE.COUNTDOWN);
  }

  respawnAt(x, cpIndex, rolling = 0) {
    const t = this.terrain;
    const y = t.heightAt(x) + 0.75;
    const slope = Math.atan(t.slopeAt(x));
    this.bike.reset(x, y, slope * 0.8, rolling);
    this.bike.state = 'ride';
    this.rider.sm.air = 0;
    this.crashTimer = 0;
    this.cam.addShake(0.15);
  }

  restart() {
    if (this.trail) this.loadTrail(this.trail.id, { freeRide: this.freeRide });
  }

  // --- attract mode: a trail running quietly behind the menus ---------------
  loadShowcase(id) {
    const list = TRAILS.filter((t) => this.isUnlocked(t));
    const pick = id || list[(Math.random() * list.length) | 0].id;
    this.loadTrail(pick, { freeRide: true });
    this.showcase = true;
    this.countdown = 0;
    this.demo = { t: 0, respawn: 0, rider: new AutoRider(Math.random() * 6) };
    this.parkX = null;
    this.setState(STATE.MENU);
  }

  // The garage shows the real machine rather than an illustration of one: park
  // it on the flattest ground nearby, engine off, and let the camera frame it
  // inside the stage panel.
  tickParked(dt) {
    const bike = this.bike, t = this.terrain, b = bike.body;
    if (this.parkX === null || this.parkX === undefined) {
      let best = 10, bestScore = Infinity;
      const far = Math.min(t.finishX - 24, 190);
      for (let x = 10; x < far; x += 2) {
        const slope = Math.abs(t.heightAt(x + 4) - t.heightAt(x - 4));
        const bump = Math.abs(t.heightAt(x) - (t.heightAt(x + 4) + t.heightAt(x - 4)) * 0.5);
        const s = slope + bump * 4 + (t.inVoid && t.inVoid(x) ? 50 : 0);
        if (s < bestScore) { bestScore = s; best = x; }
      }
      this.parkX = best;
      bike.reset(best, t.heightAt(best) + 0.55, 0, 0);
    }
    const axes = { throttle: 0, brake: 1, lean: 0, pump: 0 };
    bike._lastInput = axes;
    bike.throttleTarget = 0;
    bike.step(dt, axes, t, this.env);
    bike.throttle = 0;
    this.rider.update(bike, dt);
    this.vfx.update(dt, bike, t, this.env, this.cam, this.biome);
    for (const w of bike.wheels) w.lastImpact = 0;
  }

  tickShowcase(dt) {
    const bike = this.bike, t = this.terrain, d = this.demo;
    this.parkX = null;          // so the next visit to the garage re-parks it
    d.t += dt;
    const b = bike.body;
    const axes = d.rider.step(dt, bike, t);
    bike._lastInput = axes;
    bike.throttleTarget = axes.throttle;
    bike.step(dt, axes, t, this.env);
    bike.throttle = axes.throttle;
    t.settle(b.x, 36, dt);
    this.rider.update(bike, dt);
    this.vfx.update(dt, bike, t, this.env, this.cam, this.biome);
    for (const w of bike.wheels) w.lastImpact = 0;

    // loop the demo
    const vz = t.voids.find((z) => b.x >= z.x0 && b.x <= z.x1);
    const bailed = (vz && b.y < (vz.rim ?? 0) - 1.6) || b.y < t.minY - 10;
    if (bike.state === 'crash' || b.x > t.finishX - 6 || bailed) {
      d.respawn += dt;
      if (d.respawn > (bike.state === 'crash' ? 1.6 : 0.4)) {
        d.respawn = 0;
        this.loadShowcase(null);
      }
    } else d.respawn = 0;
  }

  // --- main tick ------------------------------------------------------------
  update(dtRaw) {
    this.tickPerf(dtRaw);
    const dt = Math.min(0.05, dtRaw);
    this.time += dt;
    this.stateTime += dt;
    this.input.update();
    this.save.tick(dt);
    this.save.data.stats.playTime += dt;

    const playing = this.state === STATE.PLAY || this.state === STATE.CRASH || this.state === STATE.COUNTDOWN;

    if (this.state === STATE.COUNTDOWN) {
      this.countdown -= dt;
      if (this.countdown <= 0) this.setState(STATE.PLAY);
    }

    // time scaling for slow-motion moments
    const targetSlow = this.state === STATE.CRASH ? 0.42 : (this.bigAirSlow ? 0.65 : 1);
    this.slowmo = damp(this.slowmo, targetSlow, 0.001, dt);
    const sdt = dt * (playing ? this.slowmo : 1);

    this.env.update(this.state === STATE.PAUSE ? 0 : sdt);
    this.scenery.update(this.state === STATE.PAUSE ? 0 : sdt);

    if (playing && this.terrain) this.tickRun(sdt);
    else if (this.showcase && this.terrain && this.state === STATE.GARAGE) this.tickParked(sdt);
    else if (this.showcase && this.terrain && this.state !== STATE.PAUSE) this.tickShowcase(sdt);
    else if (this.terrain && this.state !== STATE.PAUSE) {
      this.vfx.update(sdt, null, this.terrain, this.env, this.cam, this.biome);
    }

    // lightning audio
    if (this.env.lightning > 0.9 && this.time - this.lastLightning > 1) {
      this.lastLightning = this.time;
      this.audio.thunder(Math.random());
    }

    this.flash = Math.max(0, this.flash - dt * 2.6);
    for (let i = this.toasts.length - 1; i >= 0; i--) {
      this.toasts[i].life -= dt;
      if (this.toasts[i].life <= 0) this.toasts.splice(i, 1);
    }
    for (let i = this.popups.length - 1; i >= 0; i--) {
      const p = this.popups[i];
      p.life -= dt;
      p.y += dt * 1.1;
      if (p.life <= 0) this.popups.splice(i, 1);
    }

    this.audio.musicTick(dt, this.state === STATE.PLAY ? clamp01(this.bike.speedKmh / 70) : 0.25);
    this.input.endFrame();
  }

  tickRun(dt) {
    const bike = this.bike, t = this.terrain, env = this.env;
    const inp = this.input.axes;
    const live = this.state === STATE.PLAY;

    // countdown locks the throttle
    const axes = live ? inp : { throttle: 0, brake: this.state === STATE.COUNTDOWN ? 1 : 0, lean: 0, pump: 0, trick: 0 };
    bike._lastInput = axes;
    bike.throttleTarget = axes.throttle;

    if (this.state !== STATE.CRASH) {
      bike.step(dt, axes, t, env);
    } else {
      bike.step(dt, { throttle: 0, brake: 0, lean: 0, pump: 0 }, t, env);
    }
    bike.throttle = axes.throttle;

    if (live) this.runTime += dt;
    t.settle(bike.body.x, 36, dt);
    this.rider.update(bike, dt);
    this.vfx.update(dt, bike, t, env, this.cam, this.biome);

    // --- impact audio -----------------------------------------------------
    for (const w of bike.wheels) {
      if (w.lastImpact > 2.2) {
        const water = t.waterAt(w.cx);
        if (water && w.cy - w.r < water.level + 0.1) this.audio.splash(w.lastImpact);
        else this.audio.land(w.lastImpact, t.mudAt(w.contactX), 0);
        this.cam.addShake(clamp01(w.lastImpact / 16) * 0.5);
        w.lastImpact = 0;
      }
    }
    if (bike.sparks > 0.2 && Math.random() < 0.3) this.audio.scrape(bike.sparks);

    this.audio.engine(dt, bike.rpm, bike.engineLoad, live || this.state === STATE.COUNTDOWN, bike.spec.electric);
    this.audio.ambience(bike.speedKmh / 3.6, env.rain, bike.wheelSlipAmount(), t.mudAt(bike.body.x), bike.waterDepth);

    // --- tricks ------------------------------------------------------------
    if (live) {
      this.tricks.update(dt, bike, t, (ev) => this.onTrick(ev));
      const o = this.objectiveState;
      o.airTime = this.tricks.totalAir;
      o.topSpeed = Math.max(o.topSpeed, bike.speedKmh);
      o.flips = this.tricks.flips;
      o.combo = Math.max(o.combo, this.tricks.bestCombo);
      o.gaps = this.tricks.gapsCleared;
      const st = this.save.data.stats;
      st.topSpeed = Math.max(st.topSpeed, bike.speedKmh);
      st.bestAir = Math.max(st.bestAir, this.tricks.bestAir);
      st.distance += Math.abs(bike.body.vx) * dt;
      st.airTime += bike.grounded ? 0 : dt;
      this.save.mark();
    }

    // big air slow-mo
    this.bigAirSlow = live && bike.airHeight > 7.5 && bike.airTime > 0.8;

    // --- checkpoints -------------------------------------------------------
    if (live) {
      const cps = t.checkpoints;
      while (this.checkpoint < cps.length && bike.body.x > cps[this.checkpoint].x) {
        const cp = cps[this.checkpoint];
        this.checkpoint++;
        this.audio.checkpoint();
        this.toast(`CHECKPOINT ${this.checkpoint}/${cps.length}`, cp.label, '#8affa0');
        this.vfx.burst(cp.x, t.heightAt(cp.x) + 1, { count: 26, type: PT.GLOW, col: [0.5, 1, 0.6], speed: 5, life: 0.7, grav: -0.1, additive: true, size: 0.14, collide: false });
      }
      // --- finish ----------------------------------------------------------
      if (!this.finished && bike.body.x > t.finishX) this.finishRun();
    }

    // --- ghost -------------------------------------------------------------
    if (live && !this.freeRide) {
      this.recordAcc += dt;
      if (this.recordAcc > 1 / 20) {
        this.recordAcc = 0;
        this.recording.push([+bike.body.x.toFixed(2), +bike.body.y.toFixed(2), +bike.body.a.toFixed(3)]);
      }
      if (this.ghostPlay) this.ghostPlay.t += dt;
    }

    // --- crash handling ----------------------------------------------------
    if (bike.state === 'crash' && this.state !== STATE.CRASH) {
      this.setState(STATE.CRASH);
      this.crashTimer = 0;
      this.crashes++;
      this.objectiveState.crashed = true;
      this.save.data.stats.crashes++;
      this.tricks.breakCombo((ev) => this.onTrick(ev));
      this.audio.crash();
      this.cam.addShake(1.5);
      this.flash = 0.35;
      const b = bike.body;
      this.vfx.burst(b.x, b.y, { count: 30, type: PT.MUD, col: mixc(this.biome.soil, [0.1, 0.08, 0.06], 0.4), speed: 7, size: 0.16, life: 1.1 });
    }
    if (this.state === STATE.CRASH) {
      this.crashTimer += dt;
      const settled = bike.ragdoll.settled() && this.crashTimer > 1.0;
      if (this.crashTimer > 2.6 || (settled && this.crashTimer > 1.4) || this.input.pressed('reset')) {
        this.respawnFromCrash();
      }
    }

    // --- bailed out: down a ravine or off the world ------------------------
    // Not a crash — the rider is upright at the bottom of a hole with no way
    // out — but the run is over all the same, so put them back on the trail.
    if (live) {
      const bb = bike.body;
      const v = t.voids.find((z) => bb.x >= z.x0 && bb.x <= z.x1);
      const sunk = (v && bb.y < (v.rim ?? 0) - 1.6) || bb.y < t.minY - 10;
      this.bailTimer = sunk ? this.bailTimer + dt : 0;
      if (this.bailTimer > 1.1) {
        this.bailTimer = 0;
        this.toast('BACK TO THE CHECKPOINT', v ? 'You came up short on the gap' : 'Off the trail', '#ffb347');
        this.audio.ui('deny');
        this.respawnFromCrash();
      }
    }

    // --- bogged down: not moving, not crashed, nothing to do about it -------
    if (live) {
      const moved = Math.abs(bike.body.x - (this.stuckX ?? bike.body.x));
      if (moved > 1.5) { this.stuckX = bike.body.x; this.stuckTimer = 0; }
      else {
        this.stuckTimer = (this.stuckTimer || 0) + dt;
        if (this.stuckTimer > 7 && bike.grounded) {
          this.stuckTimer = 0; this.stuckX = bike.body.x;
          this.toast('STUCK', 'Reset to the last checkpoint', '#ffb347');
          this.respawnFromCrash();
        }
      }
    }

    // manual reset
    if (live && this.input.pressed('reset')) this.respawnFromCrash();
    if (live && this.input.pressed('checkpoint')) this.respawnFromCrash();
  }

  respawnFromCrash() {
    const t = this.terrain;
    const cps = t.checkpoints;
    let x = t.startX;
    if (this.checkpoint > 0) x = cps[this.checkpoint - 1].x;
    // back up far enough that whatever is next is actually clearable
    const floor = this.checkpoint > 1 ? cps[this.checkpoint - 2].x : t.startX;
    x = t.spawnNear(x, floor);
    this.respawnAt(x, this.checkpoint, 7);
    this.bike.mudLoad *= 0.65;
    this.setState(STATE.PLAY);
    this.slowmo = 1;
  }

  onTrick(ev) {
    if (ev.cashed) {
      this.popup(`+${fmtNum(ev.points)}`, ev.color, 1.4, true);
      this.audio.trick(ev.points);
      return;
    }
    if (ev.lost) { this.popup('COMBO LOST', '#ff5a5a', 1.2); return; }
    this.popup(ev.name, ev.color, 1.3, false, ev.points, ev.combo);
    this.audio.trick(Math.abs(ev.points));
    if (ev.points > 900) this.flash = Math.min(0.3, ev.points / 9000);
  }

  finishRun() {
    this.finished = true;
    this.tricks.cashCombo((ev) => this.onTrick(ev));
    const trail = this.trail;
    const rec = this.save.trail(trail.id);
    const time = this.runTime;
    const score = this.tricks.score;
    const medals = trail.medals;
    let medal = null;
    if (time <= medals.gold) medal = 'gold';
    else if (time <= medals.silver) medal = 'silver';
    else if (time <= medals.bronze) medal = 'bronze';

    const prevBest = rec.best || 0;
    const isPB = !prevBest || time < prevBest;
    if (isPB) { rec.best = time; rec.ghost = this.recording.slice(0, 4000); }
    rec.bestScore = Math.max(rec.bestScore || 0, score);
    rec.runs = (rec.runs || 0) + 1;
    rec.crashes = (rec.crashes || 0) + this.crashes;
    if (medal && !rec.medals.includes(medal)) rec.medals.push(medal);

    // objectives
    const done = [];
    for (const ob of trail.objectives) {
      if (this.checkObjective(ob)) {
        done.push(ob.id);
        if (!rec.objectives.includes(ob.id)) rec.objectives.push(ob.id);
      }
    }

    // payout
    const base = trail.reward;
    const medalMul = medal === 'gold' ? 2.0 : medal === 'silver' ? 1.5 : medal === 'bronze' ? 1.2 : 1.0;
    // Style pays on a curve. A long clean run can bank a six-figure score once
    // the combo multiplier gets going, and a linear rate would make the trail
    // rewards and the medals irrelevant next to it.
    const styleCoins = Math.floor(Math.sqrt(Math.max(0, score)) * 1.1);
    const cleanBonus = this.crashes === 0 ? Math.floor(base * 0.35) : 0;
    const firstClear = rec.cleared ? 0 : Math.floor(base * 0.8);
    rec.cleared = true;
    const coins = Math.floor(base * medalMul) + styleCoins + cleanBonus + firstClear;
    this.save.data.coins += coins;
    this.save.data.xp += Math.floor(base / 10 + Math.sqrt(Math.max(0, score)) * 0.25);
    this.sessionCoins = coins;
    this.save.mark();
    this.save.flush();
    this.unlockCheck();

    this.results = {
      time, score, medal, isPB, prevBest, coins, crashes: this.crashes,
      breakdown: { base: Math.floor(base * medalMul), style: styleCoins, clean: cleanBonus, first: firstClear },
      objectives: trail.objectives.map((o) => ({ ...o, done: done.includes(o.id), already: rec.objectives.includes(o.id) })),
      bestCombo: this.tricks.bestCombo, bestAir: this.tricks.bestAir, flips: this.tricks.flips,
      trail: trail.id,
    };
    this.audio.finish();
    this.setState(STATE.RESULTS);
    const b = this.bike.body;
    for (let i = 0; i < 3; i++) {
      setTimeout(() => this.vfx.burst(b.x + (Math.random() - 0.5) * 4, b.y + 2 + Math.random() * 2, {
        count: 40, type: PT.GLOW, col: [1, 0.85, 0.3], speed: 8, life: 1.2, grav: 0.2, additive: true, size: 0.12, collide: false,
      }), i * 180);
    }
  }

  checkObjective(ob) {
    const o = this.objectiveState;
    switch (ob.type) {
      case 'finish': return this.finished;
      case 'noCrash': return this.crashes === 0;
      case 'airTime': return o.airTime >= ob.value;
      case 'topSpeed': return o.topSpeed >= ob.value;
      case 'flips': return o.flips >= ob.value;
      case 'combo': return o.combo >= ob.value;
      case 'score': return this.tricks.score >= ob.value;
      case 'gapCleared': return o.gaps.has(ob.value);
      default: return false;
    }
  }

  unlockCheck() {
    let stars = 0;
    for (const t of TRAILS) {
      const r = this.save.data.trails[t.id];
      if (!r) continue;
      stars += (r.medals || []).length;
      stars += (r.objectives || []).length;
    }
    this.stars = stars;
    for (const t of TRAILS) {
      const r = this.save.trail(t.id);
      if (!r.unlocked && stars >= t.unlock) {
        r.unlocked = true;
        if (t.unlock > 0) this.toast('TRAIL UNLOCKED', t.name, '#ffd24a');
      }
    }
    this.save.mark();
  }

  isUnlocked(trail) {
    if (trail.unlock === 0) return true;
    return (this.save.data.trails[trail.id] || {}).unlocked || this.starCount() >= trail.unlock;
  }

  starCount() {
    let stars = 0;
    for (const t of TRAILS) {
      const r = this.save.data.trails[t.id];
      if (!r) continue;
      stars += (r.medals || []).length + (r.objectives || []).length;
    }
    return stars;
  }

  toast(title, sub, color) { this.toasts.push({ title, sub, color, life: 2.8, t: 0 }); }
  popup(text, color, life = 1.2, big = false, points, combo) {
    // A chain of clean landings used to stack seven identical banners down the
    // middle of the screen and bury the checkpoint toast. Repeat a label while
    // the last one is still fresh and it just updates in place.
    const last = this.popups[this.popups.length - 1];
    if (last && last.text === text && last.maxLife - last.life < 0.55) {
      last.life = life; last.maxLife = life; last.points = points;
      last.combo = combo; last.big = big || last.big;
      return;
    }
    this.popups.push({ text, color, life, maxLife: life, y: 0, big, points, combo });
    if (this.popups.length > 4) this.popups.shift();
  }

  // --- rendering ------------------------------------------------------------
  render(dt) {
    const r = this.renderer, cam = this.cam, env = this.env, t = this.terrain;
    const rect = this.canvas.getBoundingClientRect();
    r.resize(rect.width || innerWidth, rect.height || innerHeight);

    if (this.state !== STATE.PAUSE && t) {
      // behind the menus the trail is scenery, so pull back and push the rider
      // over to the right, clear of the text
      const garage = this.showcase && this.state === STATE.GARAGE;
      const menu = this.showcase && !garage && this.state !== STATE.PLAY && this.state !== STATE.COUNTDOWN;
      // Positive bias moves the camera right of the rider, so the rider sits
      // left of centre. The title text is on the left, the garage panel is on
      // the left, so the two want opposite signs.
      cam.follow(this.bike, t, dt, {
        fov: 1,
        shake: garage ? 0 : menu ? 0.35 : this.save.s.shake,
        bias: garage ? -0.34 : menu ? 0.42 : 0,
        zoom: garage ? 2.45 : menu ? 0.78 : 1,
        lift: garage ? 0.85 : 2.9,
        groundMix: garage ? 0 : 0.26,
        nose: garage ? 0 : 0.8,
      });
    }
    cam.resize(r.canvas.width, r.canvas.height);

    r.begin(cam);
    r.drawSky(env, cam);
    if (t) {
      this.scenery.draw(r.batch, cam, t, env, this.biome);
      drawProps(r.batch, t, cam, env, this.biome, this.time, 'back');
      r.flushShapes(env);
      this.setLamp(env);
      r.drawTerrain(t, cam, env, this.biome);
      r.drawWater(t, cam, env, this.biome);
      drawProps(r.batch, t, cam, env, this.biome, this.time, 'front');
      this.drawMarkers(r.batch, t, cam, env);
      r.flushShapes(env);

      // ghost
      if (this.ghostPlay) this.drawGhost(r.batch, env);

      // bike + rider
      const batch = r.batch;
      batch.mud = this.bike.mudLoad;
      batch.mudCol = this.biome.soil.map((c, i) => c * [0.6, 0.52, 0.45][i]);
      const bs = this.save.bikeState(this.save.data.bike);
      drawBike(batch, this.bike, env, { paint: bs.paint ?? 0, headlight: env.night > 0.35 ? 1 : 0 });
      if (this.bike.state !== 'crash') {
        batch.push();
        batch.setTransform(this.bike.body.x, this.bike.body.y, this.bike.body.a, 1);
        this.rider.draw(batch, this.bike, this.save.data.rider, env);
        batch.pop();
      }
      batch.flush(r.view, env);
      if (this.bike.state === 'crash') {
        batch.mud = this.bike.mudLoad * 0.7;
        this.rider.drawRagdoll(batch, this.bike.ragdoll, this.save.data.rider, env);
        batch.flush(r.view, env);
      }
      batch.mud = 0;
      this.vfx.draw(r.view, env);

      // near-plane silhouettes the rider passes behind
      this.scenery.drawForeground(batch, cam, t, env, this.biome);
    }

    // post
    const b = this.bike.body;
    const spd = Math.hypot(b.vx, b.vy);
    const blurAmt = this.save.s.motionBlur * clamp01((spd - 14) / 34) * 0.013;
    const sdir = spd > 0.1 ? [b.vx / spd, -b.vy / spd] : [0, 0];
    r.finish(env, cam, {
      bloom: 0.34 * this.save.s.bloom + (env.night > 0.4 ? 0.14 : 0),
      rays: 0.55 * this.save.s.godrays,
      chroma: 0.8 * this.save.s.chroma,
      grain: 0.5 * this.save.s.grain,
      vignette: 0.44 * this.save.s.vignette,
      dirt: 0.26 * this.save.s.dirtyLens,
      blurVec: sdir, blurAmt,
      rain: env.rain * 0.9,
      flash: this.flash * 0.8 + env.lightning * 0.25,
      desat: this.state === STATE.CRASH ? 0.35 : 0,
      speedLines: clamp01((spd - 26) / 24) * 0.34,
      speedOrigin: [0.5 - sdir[0] * 0.18, 0.5],
      scanline: this.biome.id === 'neon' ? 0.4 : 0,
      exposure: 1.12 * (this.biome.exposure || 1),
    });
  }

  // The headlight the bike carries has to land on something. This hands the
  // terrain shader the lamp's world position and beam direction so the cone
  // falls down the trail ahead of the rider, which is the difference between
  // a readable night trail and a black strip.
  setLamp(env) {
    const amt = clamp01((env.night - 0.30) / 0.30);
    if (amt <= 0.001) { env.lampCol = [0, 0, 0]; return; }
    const b = this.bike.body;
    const half = this.bike.spec.wheelbase * 0.5;
    const [lx, ly] = b.toWorld(half * 0.70 + 0.28, 0.68);
    // forward, aimed a little below the horizon the way a bike lamp sits
    const a = b.a - 0.26;
    env.lamp = [lx, ly, Math.cos(a), Math.sin(a)];
    const k = amt * 1.5;
    env.lampCol = [1.0 * k, 0.90 * k, 0.70 * k];
  }

  drawGhost(batch, env) {
    const g = this.ghostPlay;
    if (!g || !g.data || !g.data.length) return;
    const idx = Math.floor(g.t * 20);
    if (idx >= g.data.length - 1) return;
    const a = g.data[idx], bb = g.data[idx + 1];
    const f = g.t * 20 - idx;
    const x = lerp(a[0], bb[0], f), y = lerp(a[1], bb[1], f), ang = lerp(a[2], bb[2], f);
    batch.push();
    batch.fade = 0.55; batch.haze = [0.45, 0.78, 1.0];
    batch.setTransform(x, y, ang, 1);
    batch.roundRect(-0.72, -0.1, 1.44, 0.5, 0.18, [0.4, 0.75, 1.0, 0.35], { mat: 0 });
    batch.circle(-0.72, -0.16, 0.33, [0.4, 0.75, 1.0, 0.28], { mat: 0, inner: 0.22, seg: 18 });
    batch.circle(0.72, -0.16, 0.33, [0.4, 0.75, 1.0, 0.28], { mat: 0, inner: 0.22, seg: 18 });
    batch.capsule(-0.2, 0.4, 0.1, 1.0, 0.16, [0.4, 0.75, 1.0, 0.3], { mat: 0 });
    batch.circle(0.16, 1.12, 0.17, [0.4, 0.75, 1.0, 0.3], { mat: 0, seg: 12 });
    batch.pop();
    batch.fade = 0;
  }

  drawMarkers(batch, t, cam, env) {
    const time = this.time;
    for (const cp of t.checkpoints) {
      if (cp.x < cam.left - 4 || cp.x > cam.right + 4) continue;
      const passed = t.checkpoints.indexOf(cp) < this.checkpoint;
      const y = t.heightAt(cp.x);
      const col = passed ? [0.35, 1.0, 0.45] : [1.0, 0.82, 0.25];
      const pulse = 0.55 + 0.45 * Math.sin(time * 3 + cp.x);
      batch.push();
      batch.setTransform(cp.x, y, 0, 1);
      batch.capsule(0, 0, 0, 3.4, 0.055, [0.14, 0.14, 0.16], { mat: 2 });
      for (let i = 0; i < 5; i++) {
        batch.capsule(0.06, 0.6 + i * 0.6, 0.06, 1.0 + i * 0.6, 0.045, col, { mat: 6, aux: pulse * 0.42, caps: false });
      }
      batch.poly([[0.1, 2.6], [1.5, 3.0], [0.1, 3.4]], col, { mat: 6, aux: pulse * 0.30 });
      batch.pop();
    }
    // finish gate
    const fx = t.finishX;
    if (fx > cam.left - 6 && fx < cam.right + 6) {
      const y = t.heightAt(fx);
      batch.push();
      batch.setTransform(fx, y, 0, 1);
      batch.capsule(-1.6, 0, -1.6, 4.6, 0.09, [0.2, 0.2, 0.22], { mat: 2 });
      batch.capsule(1.6, 0, 1.6, 4.6, 0.09, [0.2, 0.2, 0.22], { mat: 2 });
      batch.roundRect(-1.9, 4.3, 3.8, 0.8, 0.12, [0.95, 0.2, 0.15], { mat: 1 });
      for (let i = 0; i < 10; i++) {
        batch.roundRect(-1.8 + i * 0.37, 4.4, 0.33, 0.28, 0.02, (i % 2) ? [0.95, 0.95, 0.95] : [0.1, 0.1, 0.1], { mat: 0 });
      }
      const pulse = 0.5 + 0.5 * Math.sin(this.time * 5);
      batch.capsule(-1.6, 4.0, 1.6, 4.0, 0.05, [1, 0.9, 0.3], { mat: 6, aux: pulse, caps: false });
      batch.pop();
    }
  }
}
