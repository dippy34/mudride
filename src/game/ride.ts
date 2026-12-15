// A single ride on a course: fixed-step physics, bike/rider visuals, camera, scoring, checkpoints,
// collectibles, crashes and respawns, ghosts, photo mode, sound and particles.
import { Color, PerspectiveCamera, Quaternion, Vector3, type WebGLRenderer } from 'three';
import { BikePhysics, SNAP_SIZE, type CrashReason, type LandingInfo } from '../bike/physics';
import type { BikeSpec } from '../bike/specs';
import { Emitter } from '../core/events';
import type { Input, RideInput } from '../core/input';
import { clamp, lerp, smoothstep, wrapAngle } from '../core/math';
import { settings, type Assist } from '../core/settings';
import type { CourseDef, TaskDef, WeatherId } from '../world/course';
import { makeSurface, SURFACES, type SurfaceMat } from '../world/types';
import type { World } from '../world/world';
import { WEATHERS } from '../render/atmosphere';
import { BikeModel } from '../render/bikeModel';
import { PostFX } from '../render/post';
import type { QualityPreset } from '../render/quality';
import { RiderModel, type RiderOutfit, type RiderPose } from '../render/riderModel';
import { WorldView } from '../render/worldView';
import { audio } from '../audio/audio';
import { CameraRig, type CamTarget } from './cameraRig';
import { GHOST_HZ, Recorder, sampleGhost, type GhostData } from './ghost';
import { analyseLanding, comboMultiplier, type Trick } from './tricks';

export interface RideConfig {
  course: CourseDef;
  world: World;
  bike: BikeSpec;
  frame: number;
  accent: number;
  outfit: RiderOutfit;
  weather: WeatherId;
  quality: QualityPreset;
  ghost: GhostData | null;
}

export interface RunResult {
  course: string;
  finished: boolean;
  time: number;
  penalty: number;
  score: number;
  crashes: number;
  coins: number;
  tricks: number;
  bestCombo: number;
  maxSpeed: number;
  maxAir: number;
  tasksDone: string[];
  recording: Float32Array | null;
}

export type RideEvents = {
  countdown: number;
  tricks: { tricks: Trick[]; mult: number; total: number; big: boolean };
  toast: { text: string; kind: 'info' | 'good' | 'bad' | 'gold' };
  checkpoint: { index: number; count: number; time: number; delta: number | null };
  coin: { taken: number; total: number };
  task: { id: string; label: string };
  crash: { reason: CrashReason };
  respawn: undefined;
  finish: RunResult;
  lesson: { title: string; text: string } | null;
  popHint: number;
  photo: boolean;
};

const STEP = 1 / 240;
const UP = new Vector3(0, 1, 0);
const _v = new Vector3(), _v2 = new Vector3(), _q = new Quaternion();

const CRASH_TEXT: Record<CrashReason, string> = {
  landing: 'Cased it!', sideways: 'Washed out', head: 'Faceplant', wall: 'Hit an obstacle', loop: 'Looped out',
  trick: 'Under-rotated', flat: 'Went down', water: 'Splashdown', bounds: 'Out of bounds', otb: 'Over the bars',
};

interface SafePoint { x: number; y: number; z: number; yaw: number; speed: number; t: number; s: number }

class BikeTumble {
  pos = new Vector3(); vel = new Vector3(); q = new Quaternion(); w = new Vector3();
  private pts: Vector3[] = [];
  private surf = makeSurface();
  settle = 0;
  constructor(private world: World, spec: BikeSpec) {
    const L = spec.wheelbase, R = spec.wheelR, h = spec.comHeight;
    this.pts = [new Vector3(0, R - h, L * 0.55), new Vector3(0, R - h, -L * 0.45), new Vector3(0, R * 2 - h, L * 0.55), new Vector3(0, R * 2 - h, -L * 0.45),
      new Vector3(0, -h + 0.28, 0), new Vector3(0.36, 0.55 - h + 0.6, L * 0.4), new Vector3(-0.36, 0.55 - h + 0.6, L * 0.4), new Vector3(0, 0.2, -0.1)];
  }
  start(pos: Vector3, vel: Vector3, q: Quaternion, w: Vector3) {
    this.pos.copy(pos); this.vel.copy(vel).multiplyScalar(0.8); this.q.copy(q); this.w.copy(w).multiplyScalar(0.6);
    this.w.x += (Math.random() - 0.5) * 3; this.w.z += (Math.random() - 0.5) * 4;
    this.settle = 0;
  }
  step(dt: number) {
    const m = 15, I = 1.6;
    this.vel.y -= 9.81 * dt;
    this.pos.addScaledVector(this.vel, dt);
    const wl = this.w.length();
    if (wl > 1e-6) { _q.setFromAxisAngle(_v.copy(this.w).multiplyScalar(1 / wl), wl * dt); this.q.premultiply(_q).normalize(); }
    let touching = false;
    for (const lp of this.pts) {
      const r = _v.copy(lp).applyQuaternion(this.q);
      const p = _v2.copy(this.pos).add(r);
      const s = this.world.surfaceAt(p.x, p.z, p.y + 0.5, this.surf);
      const depth = s.h + 0.02 - p.y;
      if (depth <= 0) continue;
      touching = true;
      const n = new Vector3(s.nx, s.ny, s.nz);
      const vp = new Vector3().crossVectors(this.w, r).add(this.vel);
      const vn = vp.dot(n);
      this.pos.addScaledVector(n, depth * 0.6);
      if (vn < 0) {
        const rn = new Vector3().crossVectors(r, n);
        const j = (-(1 + 0.25) * vn) / (1 / m + rn.lengthSq() / I);
        const J = n.clone().multiplyScalar(j);
        const vt = vp.clone().addScaledVector(n, -vn);
        const vtl = vt.length();
        if (vtl > 1e-4) J.addScaledVector(vt, -Math.min(0.7 * j, vtl * m * 0.5) / vtl);
        this.vel.addScaledVector(J, 1 / m);
        this.w.addScaledVector(new Vector3().crossVectors(r, J), 1 / I);
      }
    }
    if (touching) { this.w.multiplyScalar(1 - 2.5 * dt); this.vel.multiplyScalar(1 - 1.2 * dt); }
    this.w.multiplyScalar(1 - 0.3 * dt);
    if (this.vel.length() < 0.3 && this.w.length() < 0.4) this.settle += dt;
  }
}

export class Ride {
  readonly events = new Emitter<RideEvents>();
  view: WorldView;
  post: PostFX;
  camera: PerspectiveCamera;
  rig: CameraRig;
  phys: BikePhysics;
  bikeModel: BikeModel;
  rider: RiderModel;
  world: World;
  def: CourseDef;
  state: 'intro' | 'countdown' | 'ride' | 'finished' = 'intro';
  paused = false;
  photo = false;
  // race
  time = 0;
  penalty = 0;
  score = 0;
  crashes = 0;
  coinsTaken = 0;
  trickCount = 0;
  bestCombo = 0;
  maxSpeed = 0;
  maxAir = 0;
  checkpointIdx = 0;
  checkpointTimes: number[] = [];
  trailS = 0;
  trailD = 0;
  offTrailTime = 0;
  tasksDone = new Set<string>();
  sweetJumps = new Set<string>();
  clearedJumps = new Set<string>();
  assist: Assist = 'off';
  hudSpeed = 0;
  manualBest = 0;
  // internals
  private acc = 0;
  private prevPos = new Vector3();
  private prevQ = new Quaternion();
  private rPos = new Vector3();
  private rQ = new Quaternion();
  private introT = 0;
  private countT = 0;
  private lastCount = 4;
  private crashT = 0;
  private tumble: BikeTumble;
  private safe: SafePoint[] = [];
  private safeTimer = 0;
  private hint = -1;
  private input: RideInput = { steer: 0, pedal: 0, brake: 0, lean: 0, spin: 0, pop: false, noHander: false, superman: false, barspinTap: false };
  private held = { pedal: false, brake: false, lean: 0, spin: 0 };
  private mask = { nh: false, sm: false, lean: false, spin: false };
  private recorder = new Recorder();
  private recT = 0;
  private ghostBike: BikeModel | null = null;
  private ghostRider: RiderModel | null = null;
  private ghostBuf = new Float32Array(SNAP_SIZE);
  private anchors = { gripL: new Vector3(), gripR: new Vector3(), pedalL: new Vector3(), pedalR: new Vector3(), saddle: new Vector3(), bb: new Vector3() };
  private pose: RiderPose = { crouch: 0, shift: 0, lean: 0, nh: 0, sm: 0, bar: 0, pedalling: false, look: 0, wave: 0 };
  private camTarget: CamTarget;
  private dustTimer = [0, 0];
  private impactCooldown = 0;
  private lessonIdx = -1;
  private comboWindow = 0;
  private comboTricks: Trick[] = [];
  private finishWave = 0;
  private skidTime = 0;
  private lastPopHint = 0;
  private surf = makeSurface();
  private coinColor = new Color(1, 0.8, 0.2);
  private dustCol: Color;
  private mudCol: Color;

  constructor(private renderer: WebGLRenderer, private cfg: RideConfig, private inputSys: Input) {
    this.world = cfg.world;
    this.def = cfg.course;
    this.camera = new PerspectiveCamera(settings.data.fov, innerWidth / innerHeight, 0.08, 12000);
    this.view = new WorldView(renderer, cfg.world, cfg.quality, cfg.weather);
    const q = { ...cfg.quality.post, speedBlur: cfg.quality.post.speedBlur && settings.data.motionBlur };
    this.post = new PostFX(renderer, this.view.scene, this.camera, q);
    const w = WEATHERS[cfg.weather];
    this.post.setWeatherLook(w);
    this.rig = new CameraRig(this.camera, cfg.world);
    this.rig.mode = settings.data.camera;
    this.rig.fovBase = settings.data.fov;
    this.rig.shakeScale = settings.data.cameraShake;
    this.phys = new BikePhysics(cfg.world, cfg.bike);
    this.bikeModel = new BikeModel(cfg.bike, cfg.frame, cfg.accent);
    this.rider = new RiderModel(cfg.outfit, true);
    this.view.scene.add(this.bikeModel.root, this.rider.group);
    this.bikeModel.root.traverse((o) => { o.castShadow = true; });
    this.rider.group.traverse((o) => { o.castShadow = true; });
    // trail light when it gets dark (added before first render so shaders compile once)
    if (w.night || cfg.weather === 'dusk') this.bikeModel.setLamp(w.night ? 110 : 70);
    this.tumble = new BikeTumble(cfg.world, cfg.bike);
    if (cfg.ghost && settings.data.ghost) {
      this.ghostBike = new BikeModel(cfg.bike, cfg.ghost.frame, cfg.ghost.accent);
      this.ghostRider = new RiderModel({ ...cfg.outfit, jersey: cfg.ghost.jersey }, true);
      for (const g of [this.ghostBike.root, this.ghostRider.group]) {
        g.traverse((o) => {
          const mesh = o as unknown as { material?: { clone: () => { transparent: boolean; opacity: number; depthWrite: boolean } } };
          if (mesh.material) {
            const mm = mesh.material.clone();
            mm.transparent = true; mm.opacity = 0.38; mm.depthWrite = false;
            (o as unknown as { material: unknown }).material = mm;
          }
          o.castShadow = false;
        });
        this.view.scene.add(g);
      }
    }
    const b = cfg.world.biome;
    this.dustCol = new Color(b.colors.dirt).lerp(new Color(0xd8c8a8), 0.45);
    this.mudCol = new Color(b.colors.dirt2);
    this.camTarget = {
      pos: this.rPos, q: this.rQ, vel: this.phys.vel, f: this.phys.f, u: this.phys.u, grounded: true, speed: 0, crashed: false, airTime: 0,
      head: new Vector3(), chest: new Vector3(), focus: null, lean: 0,
    };
    this.assist = settings.data.assist;
    this.applyAssist();
    this.placeAtStart();
    this.updateVisuals(0);
    this.rig.snap(this.camTarget);
    this.introPose();
    const amb = b.ambience as never;
    audio.setAmbience(amb, w.wet, !!w.night || cfg.weather === 'dusk');
    audio.setMusic(this.def.music ?? 'chill');
    audio.startRide();
  }

  private applyAssist() {
    this.phys.airAssist = this.assist === 'strong' ? 1 : this.assist === 'weak' ? 0.6 : 0.3;
  }

  private placeAtStart() {
    const sp = this.world.spawn;
    this.phys.reset(sp.x, sp.y, sp.z, sp.yaw, 0);
    this.prevPos.copy(this.phys.pos); this.prevQ.copy(this.phys.q);
    this.rPos.copy(this.phys.pos); this.rQ.copy(this.phys.q);
    this.trailS = sp.s ?? 0;
    this.hint = -1;
    this.view.tracks.clear();
  }

  private introPose() {
    // start the intro camera wide and to the side, then let the rig pull in
    const sp = this.world.spawn;
    const cam = this.camera;
    cam.position.set(sp.x + Math.cos(sp.yaw) * 9, sp.y + 4.5, sp.z - Math.sin(sp.yaw) * 9);
    cam.lookAt(sp.x, sp.y + 0.8, sp.z);
  }

  /** Start the run again on the same world without rebuilding anything. */
  restart() {
    this.state = 'intro';
    this.introT = 0.6;
    this.time = 0; this.penalty = 0; this.score = 0; this.crashes = 0; this.coinsTaken = 0; this.trickCount = 0;
    this.bestCombo = 0; this.maxSpeed = 0; this.maxAir = 0; this.checkpointIdx = 0; this.checkpointTimes = [];
    this.offTrailTime = 0; this.tasksDone.clear(); this.sweetJumps.clear(); this.clearedJumps.clear(); this.manualBest = 0;
    this.comboTricks = []; this.safe = []; this.recorder.clear(); this.recT = 0; this.crashT = 0; this.acc = 0; this.lessonIdx = -1;
    this.paused = false;
    if (this.photo) this.setPhoto(false);
    this.view.resetCoins();
    this.view.particles.clear();
    this.rider.stopRagdoll();
    this.placeAtStart();
    this.updateVisuals(0);
    this.rig.snap(this.camTargetFresh());
    this.events.emit('lesson', null);
  }

  get raceTime() { return this.time + this.penalty; }
  get isRace() { return this.def.kind === 'race' && !!this.world.finish; }
  /** Races and skills courses end at a finish line; free-ride sessions are ended from the pause menu. */
  get hasFinish() { return this.def.kind !== 'freeride' && !!this.world.finish; }

  start() {
    if (this.isRace) { this.state = 'countdown'; this.countT = 0; this.lastCount = 4; }
    else { this.state = 'ride'; }
  }

  // ---------------------------------------------------------------------------------------------
  update(frameDt: number) {
    const dt = Math.min(frameDt, 0.1);
    const inp = this.inputSys;
    if (this.photo) { this.updatePhoto(dt); return; }
    if (this.paused) return;
    if (this.state === 'intro') {
      this.introT += dt;
      if (this.introT > 1.2) this.start();
    }
    if (this.state === 'countdown') {
      this.countT += dt;
      const n = Math.max(0, 3 - Math.floor(this.countT / 0.8));
      if (n !== this.lastCount) {
        this.lastCount = n;
        this.events.emit('countdown', n);
        audio.play(n === 0 ? 'go' : 'count');
        if (n === 0) this.state = 'ride';
      }
    }
    // controls
    if (inp.consume('camera')) {
      this.rig.cycle();
      settings.set('camera', this.rig.mode);
      this.events.emit('toast', { text: `Camera: ${this.rig.mode}`, kind: 'info' });
    }
    if (inp.consume('reset') && this.state !== 'finished') this.respawn(true);
    if (inp.consume('photo')) { this.setPhoto(true); return; }
    this.buildInput();
    // physics
    if (this.state === 'ride' || this.state === 'finished' || this.state === 'countdown') {
      this.acc += dt;
      let n = 0;
      while (this.acc >= STEP && n < 30) {
        this.prevPos.copy(this.phys.pos); this.prevQ.copy(this.phys.q);
        const frozen = this.state === 'countdown';
        if (frozen) { this.input.pedal = 0; this.input.brake = 1; }
        if (!this.phys.crashed) {
          this.phys.step(STEP, this.input);
          this.handleEvents();
          if (this.state === 'ride') this.time += STEP;
        } else {
          this.tumble.step(STEP);
          this.rider.stepRagdoll(STEP, this.world);
          if (this.state === 'ride') this.time += STEP;
        }
        this.acc -= STEP;
        n++;
      }
      if (n >= 30) this.acc = 0;
    }
    const alpha = this.acc / STEP;
    this.rPos.lerpVectors(this.prevPos, this.phys.pos, alpha);
    this.rQ.slerpQuaternions(this.prevQ, this.phys.q, alpha);
    this.afterPhysics(dt);
    this.updateVisuals(dt);
    // camera
    const ct = this.camTarget;
    ct.grounded = this.phys.grounded; ct.speed = this.phys.speed; ct.crashed = this.phys.crashed; ct.airTime = this.phys.airTime;
    ct.head.copy(this.rider.j.head).addScaledVector(this.phys.f, 0.12).addScaledVector(this.phys.u, 0.05);
    ct.chest.copy(this.rider.j.chest).addScaledVector(this.phys.f, 0.22);
    ct.lean = this.phys.lean;
    ct.focus = this.phys.crashed ? this.rider.j.hip : null;
    this.rider.headVisible = this.rig.mode !== 'helmet' || this.phys.crashed;
    if (this.state !== 'intro') this.rig.update(dt, ct);
    else {
      // slow push-in during intro
      const k = 1 - Math.exp(-dt * 1.6);
      const tmp = new PerspectiveCamera();
      const saved = this.rig.camera;
      this.rig.camera = tmp;
      tmp.position.copy(saved.position); tmp.quaternion.copy(saved.quaternion); tmp.fov = saved.fov;
      this.rig.update(dt, ct);
      saved.position.lerp(tmp.position, k);
      saved.quaternion.slerp(tmp.quaternion, k);
      this.rig.camera = saved;
    }
    this.post.speed = this.phys.crashed ? 0 : this.phys.speed;
    this.view.update(dt, this.camera, this.rPos, this.rPos);
  }

  private buildInput() {
    const src = this.inputSys.state;
    const out = this.input;
    // keys held through the take-off must be pressed again before they trigger air tricks
    const m = this.mask;
    if (this.phys.grounded) { m.nh = m.sm = m.lean = m.spin = false; }
    else {
      if (m.nh && !src.noHander) m.nh = false;
      if (m.sm && !src.superman) m.sm = false;
      if (m.lean && Math.abs(src.lean) < 0.2) m.lean = false;
      if (m.spin && Math.abs(src.spin) < 0.2) m.spin = false;
    }
    out.steer = src.steer * settings.data.steerSensitivity;
    out.pedal = src.pedal;
    out.brake = src.brake;
    out.lean = m.lean ? 0 : src.lean;
    out.spin = m.spin ? 0 : src.spin;
    out.pop = src.pop;
    out.noHander = src.noHander && !m.nh;
    out.superman = src.superman && !m.sm;
    out.barspinTap = src.barspinTap && !m.nh;
    if (this.state === 'finished') { out.pedal = 0; out.brake = this.phys.speed > 2 ? 0.6 : 1; out.steer = 0; out.pop = false; }
    // assists
    if (this.assist === 'strong' && this.phys.grounded && !this.phys.crashed && this.state === 'ride') {
      const j = this.nextJump(60);
      if (j) {
        const v = this.phys.forwardSpeed;
        const target = j.speed * 1.0;
        if (v < target - 0.6) out.pedal = Math.max(out.pedal, 1);
        else if (v > target + 1.2 && out.pedal < 0.5) out.brake = Math.max(out.brake, clamp((v - target - 1.2) * 0.4, 0, 0.7));
      }
      // gentle line keeping
      if (Math.abs(src.steer) < 0.15 && this.hint >= 0 && Math.abs(this.trailD) < 12) {
        // pure pursuit towards a point further down the trail (steer +1 = right, yaw grows to the left)
        const t = this.world.main;
        const p = t.pointAt(this.trailS + 4 + this.phys.speed * 0.45);
        const want = Math.atan2(p.x - this.phys.pos.x, p.z - this.phys.pos.z);
        const e = wrapAngle(want - this.phys.yaw);
        out.steer = clamp(-e * 2.4, -0.75, 0.75) + out.steer;
      }
    }
  }

  private nextJump(range: number) {
    let best: (typeof this.world.jumps)[number] | null = null;
    for (const j of this.world.jumps) {
      if (j.trail !== this.world.main) continue;
      const ds = j.sLip - this.trailS;
      if (ds > -2 && ds < range && (!best || j.sLip < best.sLip)) best = j;
    }
    return best;
  }

  // ---------------------------------------------------------------------------------------------
  private handleEvents() {
    for (const e of this.phys.events) {
      switch (e.t) {
        case 'pop':
          audio.play('pop', clamp(e.height * 2, 0.4, 1.2));
          if (e.bunny) this.addTricks([{ name: 'BUNNY HOP', points: 80, kind: 'ground' }], false);
          break;
        case 'takeoff': {
          this.launchS = this.trailS;
          this.launchPos.copy(this.phys.pos);
          const st = this.inputSys.state;
          this.mask.nh = st.noHander; this.mask.sm = st.superman; this.mask.lean = Math.abs(st.lean) > 0.2; this.mask.spin = Math.abs(st.spin) > 0.2;
          audio.play('whoosh', clamp(e.speed / 12, 0.3, 1));
          break;
        }
        case 'land': this.onLand(e.info); break;
        case 'crash': this.onCrash(e.reason); break;
        case 'impact':
          if (this.impactCooldown <= 0 && e.strength > 1.2) {
            this.impactCooldown = 0.18;
            audio.play(e.strength > 4 ? 'land' : 'bump', clamp(e.strength / 6, 0.2, 1.3));
            this.rig.addShake(clamp(e.strength / 10, 0, 0.8));
            this.inputSys.rumble(clamp(e.strength / 8, 0.1, 1), 120);
          }
          break;
        case 'manual':
          if (e.time > 1.2) {
            this.addTricks([{ name: e.front ? 'STOPPIE' : 'MANUAL', points: Math.round(e.time * (e.front ? 140 : 90)), kind: 'ground' }], false);
            if (!e.front) this.manualBest = Math.max(this.manualBest, e.time);
            this.checkTasks();
          }
          break;
        case 'barspinStart': audio.play('whoosh', 0.4); break;
      }
    }
  }

  private onLand(L: LandingInfo) {
    const slopeDeg = Math.abs(this.phys.lastLandSlope) * (180 / Math.PI);
    const res = analyseLanding(L, slopeDeg);
    this.maxAir = Math.max(this.maxAir, L.air);
    audio.play('land', clamp(L.impact / 6, 0.3, 1.4));
    this.rig.addShake(clamp(L.impact / 9, 0.1, 1));
    this.inputSys.rumble(clamp(L.impact / 8, 0.2, 1), 160);
    // dust burst
    const s = SURFACES[this.phys.wheels[1].mat];
    if (s.dust !== 'none') this.burst(this.phys.wheels[1].point, s.dust, 10 + Math.min(20, L.impact * 3));
    // jump bookkeeping
    // the jump we launched from, on any line (lip within a few metres of the take-off point)
    const lp = this.launchPos;
    const j = this.world.jumps.find((jj) => { const p = jj.trail.pointAt(jj.sLip); return Math.hypot(p.x - lp.x, p.z - lp.z) < 5; });
    if (j?.name) {
      this.clearedJumps.add(j.name);
      if (res.sweet) this.sweetJumps.add(j.name);
    }
    if (L.launchTag) this.clearedJumps.add(L.launchTag);
    if (res.tricks.length) this.addTricks(res.tricks, true);
    this.checkTasks();
  }
  private launchS = -1e9;
  private launchPos = new Vector3(1e9, 0, 1e9);

  private addTricks(tricks: Trick[], air: boolean) {
    const good = tricks.filter((t) => t.points > 0);
    this.comboTricks.push(...good);
    const mult = comboMultiplier(good);
    const pts = Math.round(good.reduce((a, t) => a + t.points, 0) * mult);
    this.score += pts;
    this.trickCount += good.filter((t) => t.kind !== 'land').length;
    this.bestCombo = Math.max(this.bestCombo, good.length);
    const big = good.some((t) => t.kind === 'air' && t.points >= 400) || pts >= 900;
    if (settings.data.trickFeedback || big) this.events.emit('tricks', { tricks, mult, total: pts, big });
    if (pts > 0 && air) audio.play(big ? 'bigTrick' : 'trick');
    if (big) this.view.particles.emit('confetti', _v.copy(this.phys.pos).addScaledVector(UP, 1.5), _v2.set(0, 1, 0), 30);
  }

  private onCrash(reason: CrashReason) {
    this.crashes++;
    this.crashT = 0;
    audio.play(reason === 'water' ? 'splash' : 'crash');
    if (reason === 'water') this.burst(this.phys.pos, 'water', 40);
    this.rig.addShake(1);
    this.inputSys.rumble(1, 400);
    this.tumble.start(this.phys.pos, this.phys.vel, this.phys.q, this.phys.w);
    this.rider.startRagdoll(this.phys.vel.clone().multiplyScalar(0.92).add(new Vector3(0, 1.2, 0)), this.phys.w.clone().multiplyScalar(0.5));
    this.events.emit('crash', { reason });
    this.events.emit('tricks', { tricks: [{ name: 'WIPEOUT', points: 0, kind: 'fail' }], mult: 1, total: 0, big: false });
    this.events.emit('toast', { text: CRASH_TEXT[reason], kind: 'bad' });
    this.comboTricks = [];
  }

  respawn(manual: boolean) {
    if (this.state === 'intro' || this.state === 'countdown') return;
    const now = this.time;
    // pick a safe point at least ~1.5 s before now (or the oldest we have)
    let sp: SafePoint | null = null;
    for (let i = this.safe.length - 1; i >= 0; i--) { if (now - this.safe[i].t >= 1.5) { sp = this.safe[i]; break; } }
    if (!sp) sp = this.safe[0] ?? null;
    if (sp && this.phys.crashed && this.safe.length) {
      // avoid respawning right on a jump approach that we just failed: step back a little more
      const idx = this.safe.indexOf(sp);
      if (idx > 0 && this.phys.crashReason === 'landing') sp = this.safe[Math.max(0, idx - 2)];
    }
    if (sp) {
      const t = this.world.main;
      const hit = t.nearest(sp.x, sp.z, 30);
      if (hit && hit.dist < 6) {
        let rs = hit.s, speed = Math.min(sp.speed, 9);
        // never put the rider down inside a jump (gap, lip or landing): back off to its run-up
        const j = this.jumpZoneAt(rs);
        if (j) { rs = Math.max(2, j.sStart - 9); speed = Math.min(Math.max(speed, j.speed * 0.9), j.speed); }
        const p = this.world.place({ s: rs, d: rs === hit.s ? clamp(hit.d, -0.6, 0.6) : 0 });
        const dir = t.dirAt(rs);
        this.phys.reset(p.x, p.y, p.z, Math.atan2(dir.x, dir.z), speed);
      } else this.phys.reset(sp.x, sp.y, sp.z, sp.yaw, Math.min(sp.speed, 6));
    } else this.placeAtStart();
    this.prevPos.copy(this.phys.pos); this.prevQ.copy(this.phys.q);
    this.rider.stopRagdoll();
    this.view.tracks.clear();
    if (this.state === 'ride' && this.isRace) { this.penalty += 3; this.events.emit('toast', { text: '+3.0 s', kind: 'bad' }); }
    this.events.emit('respawn', undefined);
    this.rig.snap(this.camTargetFresh());
    this.hint = -1;
    void manual;
  }

  private jumpZoneAt(s: number) {
    for (const j of this.world.jumps) if (j.trail === this.world.main && s > j.sStart - 2 && s < j.sEnd + 1.5) return j;
    return null;
  }

  private camTargetFresh() {
    this.rPos.copy(this.phys.pos); this.rQ.copy(this.phys.q);
    this.camTarget.crashed = false; this.camTarget.focus = null;
    return this.camTarget;
  }

  // ---------------------------------------------------------------------------------------------
  private afterPhysics(dt: number) {
    const ph = this.phys;
    this.impactCooldown -= dt;
    const t = this.world.main;
    // progress along the main trail
    const hit = t.nearest(ph.pos.x, ph.pos.z, 50, this.hint);
    if (hit) {
      this.hint = hit.i;
      if (hit.dist < 25) { this.trailS = hit.s; this.trailD = hit.d; }
      this.offTrailTime = hit.dist > 18 ? this.offTrailTime + dt : 0;
    } else { this.hint = -1; this.offTrailTime += dt; }
    this.hudSpeed = lerp(this.hudSpeed, ph.crashed ? 0 : ph.speed, 1 - Math.exp(-dt * 8));
    if (!ph.crashed) this.maxSpeed = Math.max(this.maxSpeed, ph.speed);
    // crash → auto respawn
    if (ph.crashed) {
      this.crashT += dt;
      if (this.crashT > 2.6 && this.state === 'ride') this.respawn(false);
      if (this.crashT > 2.6 && this.state === 'finished') this.respawn(false);
    } else if (ph.grounded && ph.both && Math.abs(ph.pitch) < 0.5 && this.state === 'ride' && (!this.isRace || Math.abs(this.trailD) < 3.5) && !this.jumpZoneAt(this.trailS)) {
      this.safeTimer += dt;
      if (this.safeTimer > 0.25) {
        this.safeTimer = 0;
        this.safe.push({ x: ph.pos.x, y: ph.pos.y, z: ph.pos.z, yaw: ph.yaw, speed: ph.speed, t: this.time, s: this.trailS });
        if (this.safe.length > 40) this.safe.shift();
      }
    }
    if (this.offTrailTime > 6 && !ph.crashed && this.state === 'ride') {
      this.offTrailTime = -4;
      this.events.emit('toast', { text: 'Off the trail — press R to reset', kind: 'info' });
    }
    // checkpoints & finish
    if (this.state === 'ride' && !ph.crashed) {
      const cps = this.world.checkpoints;
      while (this.checkpointIdx < cps.length && (cps[this.checkpointIdx].s ?? 0) <= this.trailS && Math.abs(this.trailD) < 14) {
        const time = this.raceTime;
        this.checkpointTimes.push(time);
        const best = this.cfg.ghost ? this.ghostTimeAtS(cps[this.checkpointIdx].s ?? 0) : null;
        this.events.emit('checkpoint', { index: this.checkpointIdx, count: cps.length, time, delta: best != null ? time - best : null });
        audio.play('checkpoint');
        this.checkpointIdx++;
      }
      const fin = this.world.finish;
      if (fin && this.hasFinish && this.trailS >= (fin.s ?? 0) - 0.5 && Math.abs(this.trailD) < 16) this.finish();
    }
    // coins
    const cs = this.world.collectibles;
    for (let i = 0; i < cs.length; i++) {
      if (this.view.coinTaken[i]) continue;
      const c = cs[i];
      const dx = c.x - ph.pos.x, dy = c.y - (ph.pos.y + 0.4), dz = c.z - ph.pos.z;
      if (dx * dx + dy * dy + dz * dz < 1.9 * 1.9) {
        this.view.coinTaken[i] = true;
        this.coinsTaken++;
        audio.play('coin');
        this.view.particles.emit('spark', _v.set(c.x, c.y, c.z), _v2.set(0, 1, 0), 12);
        this.events.emit('coin', { taken: this.coinsTaken, total: cs.length });
        this.checkTasks();
      }
    }
    // lessons
    const ls = this.def.lessons;
    if (ls) {
      let idx = -1;
      for (let i = 0; i < ls.length; i++) {
        const l = ls[i];
        if (this.trailS >= l.at && this.trailS < (l.until ?? l.at + 45)) idx = i;
      }
      if (idx !== this.lessonIdx) {
        this.lessonIdx = idx;
        this.events.emit('lesson', idx >= 0 ? { title: ls[idx].title, text: ls[idx].text } : null);
      }
    }
    // pop timing hint for assisted riders
    if (this.assist !== 'off' && ph.grounded && !ph.crashed && this.state === 'ride') {
      const j = this.nextJump(30);
      if (j) {
        const tt = (j.sLip - this.trailS) / Math.max(1, ph.forwardSpeed);
        if (tt > 0 && tt < 0.9 && performance.now() - this.lastPopHint > 900) {
          this.lastPopHint = performance.now();
          this.events.emit('popHint', tt);
        }
      }
    }
    // style: skid turns
    if (ph.grounded && ph.slide > 0.55 && ph.speed > 4) {
      this.skidTime += dt;
      if (this.skidTime > 0.5 && this.skidTime - dt <= 0.5) this.addTricks([{ name: 'SKID TURN', points: 60, kind: 'ground' }], false);
    } else this.skidTime = 0;
    // record ghost/replay
    if (this.state === 'ride') {
      this.recT += dt;
      while (this.recT >= 1 / GHOST_HZ) {
        this.recT -= 1 / GHOST_HZ;
        this.recorder.push((o, k) => this.snapshotVisual(o, k));
      }
    }
    // audio
    const wf = ph.wheels[0], wr = ph.wheels[1];
    const mat: SurfaceMat = wr.contact ? wr.mat : wf.mat;
    const rough = Math.min(1, Math.abs(wr.compVel) * 0.25 + Math.abs(wf.compVel) * 0.2);
    this.rig.setRough(ph.grounded ? rough * Math.min(1, ph.speed / 8) : 0);
    audio.updateRide({
      speed: ph.crashed ? 0 : ph.speed, contactF: wf.contact && !ph.crashed, contactR: wr.contact && !ph.crashed, mat, skid: Math.max(wr.skid, ph.slide * 0.8),
      air: !ph.grounded, pedalling: ph.pedalling > 0.2, wheelOmega: wr.omega, rough, wet: 0,
    });
    // particles and tracks
    if (!ph.crashed) {
      const side = _v2.copy(ph.l);
      for (let i = 0; i < 2; i++) {
        const w = ph.wheels[i];
        const s = SURFACES[w.mat];
        if (w.contact && ph.speed > 0.5) {
          if (s.tracks) this.view.tracks.add(i, w.point, side, this.cfg.bike.tyreW * 1.3, w.mat === 'mud' || w.mat === 'snow' ? 0.55 : 0.32);
          else this.view.tracks.add(i, null, side, 0, 0);
          const amount = ph.speed * 0.15 + w.skid * 6 + ph.slide * 5;
          this.dustTimer[i] += dt * amount;
          while (this.dustTimer[i] > 1) {
            this.dustTimer[i] -= 1;
            if (s.dust !== 'none') this.burst(w.point, s.dust, 1, ph.vel);
          }
        } else this.view.tracks.add(i, null, side, 0, 0);
      }
    }
  }

  private burst(p: Vector3, kind: string, n: number, vel?: Vector3) {
    const v = _v.set(0, 0.5, 0);
    if (vel) v.copy(vel).multiplyScalar(-0.15).add(UP);
    const k = kind === 'gravel' ? 'dust' : kind === 'water' ? 'splash' : kind;
    const col = kind === 'mud' ? this.mudCol : kind === 'gravel' ? new Color(0.62, 0.6, 0.56) : this.dustCol;
    this.view.particles.emit(k as never, p, v, Math.ceil(n), col);
    if (kind === 'mud' && Math.random() < 0.5) this.view.particles.emit('mud', p, v, 2, col);
  }

  private snapshotVisual(o: Float32Array, k: number) {
    if (this.phys.crashed) {
      o[k] = this.tumble.pos.x; o[k + 1] = this.tumble.pos.y; o[k + 2] = this.tumble.pos.z;
      o[k + 3] = this.tumble.q.x; o[k + 4] = this.tumble.q.y; o[k + 5] = this.tumble.q.z; o[k + 6] = this.tumble.q.w;
      for (let i = 7; i < SNAP_SIZE; i++) o[k + i] = 0;
    } else this.phys.snapshot(o, k);
  }

  private ghostTimeAtS(s: number): number | null {
    const g = this.cfg.ghost;
    if (!g) return null;
    const t = this.world.main;
    const n = g.data.length / SNAP_SIZE;
    let hint = -1;
    for (let i = 0; i < n; i++) {
      const o = i * SNAP_SIZE;
      const hit = t.nearest(g.data[o], g.data[o + 2], 30, hint);
      if (!hit) continue;
      hint = hit.i;
      if (hit.s >= s) return i / GHOST_HZ;
    }
    return null;
  }

  private finish() {
    this.state = 'finished';
    this.finishWave = 0;
    audio.play('finish');
    this.view.particles.emit('confetti', _v.copy(this.phys.pos).addScaledVector(UP, 2.5), _v2.set(0, 2, 0), 80);
    this.checkTasks(true);
    const res: RunResult = {
      course: this.def.id, finished: true, time: this.raceTime, penalty: this.penalty, score: this.score, crashes: this.crashes,
      coins: this.coinsTaken, tricks: this.trickCount, bestCombo: this.bestCombo, maxSpeed: this.maxSpeed, maxAir: this.maxAir,
      tasksDone: [...this.tasksDone], recording: this.recorder.data(),
    };
    setTimeout(() => this.events.emit('finish', res), 1600);
  }

  /** Results for free-ride courses (ended from the pause menu). */
  freeRideResult(): RunResult {
    this.checkTasks(true);
    return {
      course: this.def.id, finished: false, time: this.time, penalty: 0, score: this.score, crashes: this.crashes, coins: this.coinsTaken,
      tricks: this.trickCount, bestCombo: this.bestCombo, maxSpeed: this.maxSpeed, maxAir: this.maxAir, tasksDone: [...this.tasksDone], recording: null,
    };
  }

  // ---------------------------------------------------------------------------------------------
  private taskDone(t: TaskDef, final: boolean): boolean {
    switch (t.kind) {
      case 'trick': {
        const n = this.comboTricks.filter((x) => x.name === t.trick || x.name.includes(t.trick)).length;
        return n >= (t.min ?? 1);
      }
      case 'perfectPop': return this.comboTricks.some((x) => x.name === 'PERFECT POP');
      case 'sweetSpot': return this.comboTricks.some((x) => x.name === 'SWEET SPOT');
      case 'noCrash': return final && this.state === 'finished' && this.crashes === 0;
      case 'sweetChain': return t.jumps.every((j) => this.sweetJumps.has(j));
      case 'clearJump': return this.clearedJumps.has(t.jump);
      case 'clearTag': return this.clearedJumps.has(t.tag);
      case 'score': return this.score >= t.value;
      case 'time': return final && this.state === 'finished' && this.raceTime <= t.value;
      case 'collect': return this.coinsTaken >= t.value;
      case 'manual': return this.manualBest >= t.value;
      case 'airtime': return this.maxAir >= t.value;
      case 'speed': return this.maxSpeed * 3.6 >= t.value;
      case 'combo': return this.bestCombo >= t.value;
    }
    return false;
  }

  checkTasks(final = false) {
    for (const t of this.def.tasks ?? []) {
      if (this.tasksDone.has(t.id)) continue;
      if (this.taskDone(t, final)) {
        this.tasksDone.add(t.id);
        this.events.emit('task', { id: t.id, label: t.label });
        audio.play('unlock');
      }
    }
  }

  // ---------------------------------------------------------------------------------------------
  private updateVisuals(dt: number) {
    const ph = this.phys;
    const bm = this.bikeModel;
    if (ph.crashed) {
      bm.update({ pos: this.tumble.pos, q: this.tumble.q, whip: 0, steer: Math.sin(this.crashT * 3) * 0.3, barAngle: ph.barAngle, spinF: ph.wheels[0].spin, spinR: ph.wheels[1].spin, compF: 0.05, compR: 0.05, crank: ph.crankAngle });
      this.rider.pose(this.tumble.pos, this.tumble.q, this.anchors, this.pose); // keeps meshes valid; ragdoll overrides joints
    } else {
      bm.update({ pos: this.rPos, q: this.rQ, whip: ph.whip, steer: ph.steer, barAngle: ph.barAngle, spinF: ph.wheels[0].spin, spinR: ph.wheels[1].spin, compF: ph.wheels[0].comp, compR: ph.wheels[1].comp, crank: ph.crankAngle });
      bm.anchors(this.anchors);
      const p = this.pose;
      p.crouch = clamp(ph.crouch + ph.preload * 0.6, 0, 1);
      p.shift = ph.comShift;
      p.lean = -ph.lean * 0.15;
      p.nh = ph.nh; p.sm = ph.sm; p.bar = Math.abs(ph.barspin) > 0.05 ? 1 : 0;
      p.pedalling = ph.pedalling > 0.1;
      p.look = clamp(-ph.pitch * 0.4, -0.3, 0.4);
      if (this.state === 'finished') this.finishWave = Math.min(1, this.finishWave + dt * 2);
      p.wave = this.state === 'finished' && ph.speed < 6 ? this.finishWave * (0.6 + 0.4 * Math.sin(performance.now() / 160)) : 0;
      this.rider.pose(this.rPos, this.rQ, this.anchors, p);
    }
    // ghost
    if (this.ghostBike && this.ghostRider && this.cfg.ghost) {
      const visible = this.state === 'ride' || this.state === 'finished';
      const has = visible && sampleGhost(this.cfg.ghost, this.time, this.ghostBuf);
      this.ghostBike.root.visible = has; this.ghostRider.group.visible = has;
      if (has) {
        const g = this.ghostBuf;
        const pos = _v.set(g[0], g[1], g[2]);
        const q = _q.set(g[3], g[4], g[5], g[6]);
        this.ghostBike.update({ pos, q, whip: g[11], steer: g[7], barAngle: g[14], spinF: g[16], spinR: g[17], compF: g[8], compR: g[9], crank: g[15] });
        this.ghostBike.anchors(this.anchors);
        this.ghostRider.pose(pos, q, this.anchors, { crouch: g[10], shift: g[18], lean: 0, nh: g[12], sm: g[13], bar: 0, pedalling: false, look: 0, wave: 0 });
        // ghosts fade when very close to the camera so they never block the view
        const d = this.camera.position.distanceTo(pos);
        const op = 0.38 * smoothstep(1.5, 5, d);
        for (const r of [this.ghostBike.root, this.ghostRider.group]) r.traverse((o) => { const m = (o as { material?: { opacity: number } }).material; if (m) m.opacity = op; });
      }
    }
  }

  // ---------------------------------------------------------------------------------------------
  setPhoto(on: boolean) {
    if (on === this.photo) return;
    this.photo = on;
    if (on) {
      this.rig.enterPhoto(this.camTarget);
      audio.play('click');
    } else {
      this.rig.exitPhoto();
      this.post.setDOF(false);
    }
    this.events.emit('photo', on);
  }

  photoDOF = true;
  private updatePhoto(dt: number) {
    const inp = this.inputSys;
    if (inp.consume('photo') || inp.consume('back') || inp.consume('pause')) { this.setPhoto(false); return; }
    const k = (c: string) => inp.isDown(c);
    const r = this.rig;
    r.orbitYaw += ((k('KeyD') || k('ArrowRight') ? 1 : 0) - (k('KeyA') || k('ArrowLeft') ? 1 : 0)) * dt * 1.4;
    r.orbitPitch = clamp(r.orbitPitch + ((k('KeyW') || k('ArrowUp') ? 1 : 0) - (k('KeyS') || k('ArrowDown') ? 1 : 0)) * dt * 0.9, -0.15, 1.35);
    r.orbitDist = clamp(r.orbitDist + ((k('KeyQ') ? 1 : 0) - (k('KeyE') ? 1 : 0)) * dt * 3, 1.6, 14);
    r.update(dt, this.camTarget);
    this.post.setDOF(this.photoDOF, r.orbitDist);
    this.view.update(dt, this.camera, this.rPos);
  }

  // ---------------------------------------------------------------------------------------------
  render(dt: number) { this.post.render(dt); }

  resize(w: number, h: number) {
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.post.setSize(w, h);
  }

  setPaused(p: boolean) {
    this.paused = p;
    audio.duck(p);
    if (p) audio.stopRide(); else audio.startRide();
  }

  dispose() {
    audio.stopRide();
    this.post.dispose();
    this.bikeModel.dispose();
    this.ghostBike?.dispose();
    this.view.dispose();
    this.events.clear();
  }
}
