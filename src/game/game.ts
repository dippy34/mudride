// The game itself: loading, menus with a live attract run, rides, crashes, results, replays and
// everything that ties the simulation to the renderer, the audio and the interface.
import * as THREE from 'three';
import { AudioEngine, RideAudio } from '../audio/audio';
import { clamp, damp, smoothstep } from '../core/math';
import { BikeModel, JOINT_COUNT, RiderKit } from '../render/bikeModel';
import { Gfx, QUALITY, Quality } from '../render/gfx';
import { Particles } from '../render/particles';
import { linearColor } from '../render/shaderlib';
import { WorldGfx } from '../render/worldGfx';
import { BikeEvent, BikeInput, CrashReason, neutralInput } from '../sim/bike';
import { BIKES, bikeById } from '../sim/bikes';
import { Autopilot, paceRatio } from '../sim/bot';
import { LEVELS, LevelDef, dailyLevel } from '../sim/levels';
import { BikePose, capturePose, copyPose, lerpPose, newPose } from '../sim/pose';
import { RunMode, Session } from '../sim/session';
import { Surface } from '../sim/trail';
import { TrickEvent } from '../sim/tricks';
import { World, buildWorld } from '../sim/world';
import { HudState, KitSwatch, ResultsData, Screen, UI } from '../ui/ui';
import { CamMode, CameraRig, RIDE_CAMS, RIDE_CAM_NAMES, isOnboard } from './cameraRig';
import { FeatureHud, LandGrade } from './featureHud';
import { Input } from './input';
import { PACE_TABLE } from './paces';
import { Ragdoll } from './ragdoll';
import { Ghost, Recording } from './replay';
import { MEDAL_NAMES, Settings, Store, medalFor } from './save';

type State = 'boot' | 'loading' | 'menu' | 'intro' | 'ride' | 'finish' | 'results' | 'replay' | 'paused';

export interface DebugOpts {
  level?: string;
  mode?: RunMode;
  /** Let the autopilot ride during a run. */
  bot?: boolean;
  /** Seconds to fast-forward at the start of a run. */
  ff?: number;
  noscale?: boolean;
  quality?: string;
  cam?: string;
  screen?: string;
  bike?: string;
  trick?: number;
  /** Time multiplier, for slow software-rendered test runs. */
  speed?: number;
}

interface LoadStep {
  p: number;
  stage: string;
}

const H = 1 / 120;
const MAX_STEPS = 10;
const PACE_BIKE = 'ridgeline';

const KITS: (RiderKit & { name: string })[] = [
  { name: 'Lodge', jersey: 0xe8e4d8, pants: 0x23272e, helmet: 0xf2542d, accent: 0x1f9e8f, gloves: 0x16171a, shoes: 0x1b1c20, plate: '27' },
  { name: 'Moss', jersey: 0x3f7d4f, pants: 0x1d2420, helmet: 0xe9e2c8, accent: 0xf2b134, gloves: 0x16171a, shoes: 0x2a2622, plate: '12' },
  { name: 'Ember', jersey: 0xd9482b, pants: 0x2a2320, helmet: 0x22252b, accent: 0xffc857, gloves: 0x1a1a1a, shoes: 0x1b1c20, plate: '88' },
  { name: 'Glacier', jersey: 0x2f7fd0, pants: 0x1c222c, helmet: 0xf4f6f8, accent: 0xff5a36, gloves: 0x101418, shoes: 0xe8e8e8, plate: '4' },
  { name: 'Dusk', jersey: 0x2a2c34, pants: 0x15171b, helmet: 0x7d7cf0, accent: 0x9ff3ff, gloves: 0x0e0f12, shoes: 0x15171b, plate: '00' },
];

const CRASH_TEXT: Record<CrashReason, string> = {
  landing: 'Hard landing',
  slam: 'Slammed',
  head: 'Scorpion',
  loopout: 'Looped out',
  endo: 'Over the bars',
  washout: 'Washed out',
  tree: 'Tree',
  rock: 'Rock',
  sideways: 'Sideways',
  trick: 'Hold on next time',
  water: 'Splashdown',
};

const HINTS: Record<string, string[]> = {
  keyboard: [
    '<span class="kbd">W</span> pedal · <span class="kbd">A</span> <span class="kbd">D</span> steer · <span class="kbd">S</span> brake',
    'Hold <span class="kbd">Space</span> as you roll up to a jump, let go on the lip',
    'In the air: <span class="kbd">↑</span> <span class="kbd">↓</span> tip the bike · <span class="kbd">←</span> <span class="kbd">→</span> spin · <span class="kbd">A</span> <span class="kbd">D</span> whip',
    'Come down between the green flags with both wheels together',
    '<span class="kbd">R</span> goes back to before the last feature · <span class="kbd">C</span> changes the view',
  ],
  gamepad: [
    'RT pedal · LT brake · left stick steers',
    'Hold A as you roll up to a jump, let go on the lip',
    'In the air: right stick tips and spins the bike · left stick does tricks',
    'Come down between the green flags with both wheels together',
    'Y goes back to before the last feature · RB changes the view',
  ],
  touch: [
    'Left pad steers · right pad shifts your weight',
    'Hold JUMP as you roll up to a jump, let go on the lip',
    'In the air: right pad tips and spins the bike · left pad does tricks',
    'Come down between the green flags with both wheels together',
    'RESET goes back to before the last feature',
  ],
};

const tA = new THREE.Vector3();
const tB = new THREE.Vector3();
const loc = { s: 0, d: 0, dist: 0 };

export class Game {
  readonly gfx: Gfx;
  readonly store = new Store();
  readonly input = new Input();
  readonly audio = new AudioEngine();
  readonly ui: UI;
  private fhud!: FeatureHud;
  state: State = 'boot';

  private particles: Particles;
  private rig: CameraRig | null = null;
  private world: World | null = null;
  private wgfx: WorldGfx | null = null;
  private session: Session | null = null;
  private bot: Autopilot | null = null;
  private botIn: BikeInput = neutralInput();
  private idleIn: BikeInput = neutralInput();
  private model: BikeModel | null = null;
  private modelKey = '';
  private ghostModel: BikeModel | null = null;
  private ghost: Ghost | null = null;
  private ghostLabel = 'best';
  private ghostS = 0;
  private ghostPose = newPose();
  private runGhost = new Ghost();
  private recording = new Recording();
  private ragdoll = new Ragdoll();
  private pausedFrom: State = 'ride';
  private mode: RunMode = 'timetrial';
  private level: LevelDef | null = null;
  private loader: Generator<LoadStep, void, void> | null = null;
  private loadFrames = 0;
  private afterLoad: (() => void) | null = null;
  private pace = 0;
  private paceSplits: number[] = [];
  private paceGhost: Ghost | null = null;
  private daily: LevelDef | null = null;
  private dailyKey = '';

  private clock = 0;
  private lastT = 0;
  private acc = 0;
  private pose = newPose();
  private posePrev = newPose();
  private poseCur = newPose();
  private camPose = newPose();
  private teleported = true;
  private history = 0;
  private jointsA = new Float32Array(JOINT_COUNT * 3);
  private jointsB = new Float32Array(JOINT_COUNT * 3);
  private ptsA = new Float32Array(15);
  private ptsB = new Float32Array(15);
  private modelDt = 1 / 60;
  private finishTimer = 0;
  private attractTimer = 0;
  private garage = false;
  private replayT = 0;
  private simDt = 0;
  private replayPrev = new THREE.Vector3();
  private results: ResultsData | null = null;
  private photo = false;
  private hintStep = -1;
  private desat = 0;
  private fade = 0;
  private dustAcc = 0;
  private clodAcc = 0;
  private sprayAcc = 0;
  private leafAcc = 0;
  private splashCool = 0;
  private wasAir = false;
  private autoLevel: Quality['id'] = 'high';
  private slowTime = 0;
  private qualityDirty = false;
  private fx = { dust: new THREE.Color(), clod: new THREE.Color(), sand: new THREE.Color(), snow: new THREE.Color(0.86, 0.9, 0.98), rock: new THREE.Color(), leaf: new THREE.Color() };
  private ride: RideAudio = { speed: 0, onGround: true, surface: 1, skid: 0, slip: 0, coasting: true, wheelRate: 0, rough: 0.3 };
  private brakeCue = false;
  private hudState: HudState = { brake: false, time: 0, speed: 0, progress: 0, ghost: -1, cp: 0, cpTotal: 0, score: 0, multiplier: 1, pending: 0, timed: true };
  private fpsFrames = 0;
  private fpsTime = 0;
  private fps = 0;

  constructor(
    canvas: HTMLCanvasElement,
    private debug: DebugOpts = {},
  ) {
    this.gfx = new Gfx(canvas, QUALITY.high);
    this.detectAutoLevel();
    this.gfx.setQuality(this.pickQuality());
    if (debug.noscale) this.gfx.autoScale = false;
    this.particles = new Particles(this.gfx, 4096);
    this.gfx.scene.add(this.particles.mesh);

    this.ui = new UI(this.store, this.input, {
      play: (level, mode) => this.play(level, mode),
      previewBike: (id) => this.setBike(id),
      buyBike: (id) => this.buyBike(id),
      selectBike: (id) => {
        if (this.store.data.bikes.includes(id)) {
          this.store.data.bike = id;
          this.store.save();
        }
      },
      setKit: (i) => {
        this.store.data.kit = clamp(Math.round(i), 0, KITS.length - 1);
        this.store.save();
        this.setBike(this.ui.screen === 'garage' ? this.ui.bikeId : this.store.data.bike);
      },
      settingsChanged: (k) => this.applySetting(k),
      resume: () => this.resume(),
      restart: () => this.startRun(),
      quit: () => this.enterMenu(),
      replay: () => this.startReplay(),
      stopReplay: () => this.stopReplay(),
      next: () => {
        if (this.results?.next) this.play(this.results.next, this.mode);
      },
      resetProgress: () => {
        this.store.reset();
        this.setBike(this.store.data.bike);
      },
      screenChanged: (s, prev) => this.screenChanged(s, prev),
      sound: (n) => this.audio.play(n),
      paceFor: (id) => this.paceFor(id),
      daily: () => this.dailyDef(),
      kits: (): KitSwatch[] => KITS,
    });
    this.fhud = new FeatureHud(this.ui.hudRoot);

    const s = this.store.data.settings;
    this.audio.setVolumes(s.master, s.music, s.sfx);
    this.input.autoPedal = s.autoPedal;
    const unlock = (): void => this.audio.unlock();
    // Browsers differ on which gesture may start audio, so listen for all of them.
    for (const ev of ['pointerdown', 'pointerup', 'click', 'touchend', 'keydown']) window.addEventListener(ev, unlock);
    window.addEventListener('resize', () => this.resize());
    window.addEventListener('beforeunload', () => this.store.flush());
    this.resize();

    let first: LevelDef = LEVELS[0];
    if (debug.level) first = [...LEVELS, this.dailyDef()].find((l) => l.id === debug.level) ?? first;
    this.startLoad(first, () => {
      if (debug.level || debug.mode) this.enterIntro(debug.mode ?? 'timetrial');
      else this.enterMenu();
    });
    requestAnimationFrame(this.frame);
  }

  // --- Setup helpers ----------------------------------------------------------------------------

  private resize(): void {
    this.gfx.resize(window.innerWidth, window.innerHeight, window.devicePixelRatio || 1);
  }

  private detectAutoLevel(): void {
    let name = '';
    try {
      const gl = this.gfx.renderer.getContext();
      const ext = gl.getExtension('WEBGL_debug_renderer_info');
      if (ext) name = String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL));
    } catch {
      /* unknown GPU */
    }
    const software = /swiftshader|llvmpipe|software|basic render/i.test(name);
    const mobile = /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent) || (navigator.maxTouchPoints > 1 && Math.min(screen.width, screen.height) < 900);
    const integrated = /intel|uhd|iris|mali|adreno|powervr|apple gpu/i.test(name) && !/arc|apple m/i.test(name);
    this.autoLevel = software ? 'low' : mobile ? 'medium' : integrated ? 'medium' : 'high';
  }

  private pickQuality(): Quality {
    const forced = this.debug.quality as Quality['id'] | undefined;
    if (forced && QUALITY[forced]) return QUALITY[forced];
    const q = this.store.data.settings.quality;
    return q === 'auto' ? QUALITY[this.autoLevel] : QUALITY[q];
  }

  private dailyDef(): LevelDef {
    const d = new Date();
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    if (!this.daily || this.dailyKey !== key) {
      this.daily = dailyLevel(key);
      this.dailyKey = key;
    }
    return this.daily;
  }

  private paceFor(id: string): number {
    if (this.level && this.level.id === id && this.pace > 0) return this.pace;
    const rec = this.store.data.levels[id];
    if (rec && rec.pace > 0) return rec.pace;
    return PACE_TABLE[id] ?? 0;
  }

  private applySetting(k: keyof Settings): void {
    const s = this.store.data.settings;
    if (k === 'master' || k === 'music' || k === 'sfx') this.audio.setVolumes(s.master, s.music, s.sfx);
    if (k === 'quality') {
      this.gfx.setQuality(this.pickQuality());
      this.particles.density = this.gfx.quality.particles;
      this.qualityDirty = true;
    }
    if (k === 'fov' && this.rig) this.rig.baseFov = s.fov;
    if (k === 'autoPedal') this.input.autoPedal = s.autoPedal;
    if (k === 'camera' && this.rig && (this.state === 'paused' || this.state === 'ride')) this.setCam(s.camera);
  }

  private setCam(mode: CamMode): void {
    if (!this.rig) return;
    this.rig.mode = mode;
    this.model?.setOnboard(mode === 'bar' ? 'chest' : mode === 'first' ? 'helmet' : 'none');
  }

  private setBike(id: string): void {
    const spec = bikeById(id);
    const kit = clamp(this.store.data.kit, 0, KITS.length - 1);
    const key = `${spec.id}:${kit}`;
    if (this.model && this.modelKey === key) return;
    this.model?.dispose();
    this.model = new BikeModel(this.gfx, spec, KITS[kit]);
    this.modelKey = key;
    this.gfx.scene.add(this.model.group);
    this.model.setLamp(!!this.world?.level.env.night);
    if (this.world) {
      this.session = new Session(this.world, spec);
      this.resetPoses();
    }
  }

  private buyBike(id: string): boolean {
    const d = this.store.data;
    const spec = BIKES.find((b) => b.id === id);
    if (!spec || d.bikes.includes(id) || d.tokens < spec.price) return false;
    d.tokens -= spec.price;
    d.bikes.push(id);
    d.bike = id;
    this.store.save();
    return true;
  }

  private resetPoses(): void {
    if (!this.session) return;
    capturePose(this.session.bike, 0, this.poseCur);
    copyPose(this.poseCur, this.posePrev);
    copyPose(this.poseCur, this.pose);
    this.acc = 0;
    this.teleported = true;
    this.history = 0;
    this.wasAir = false;
    this.rig?.snap();
  }

  // --- Loading ----------------------------------------------------------------------------------

  private startLoad(level: LevelDef, then: () => void): void {
    this.state = 'loading';
    this.afterLoad = then;
    this.loadFrames = 0;
    this.ui.hudShow(false);
    this.ui.touchShow(false);
    this.ui.loading(level.name, level.region);
    this.audio.setIntensity(0.12);
    this.loader = this.loadGen(level);
  }

  private disposeWorld(): void {
    this.ragdoll.stop();
    this.ghostModel?.dispose();
    this.ghostModel = null;
    this.ghost = null;
    this.wgfx?.dispose();
    this.wgfx = null;
    this.world = null;
    this.session = null;
  }

  private *loadGen(level: LevelDef): Generator<LoadStep, void, void> {
    this.disposeWorld();
    yield { p: 0, stage: 'Surveying the mountain' };
    const wg = buildWorld(level);
    let world: World;
    for (;;) {
      const r = wg.next();
      if (r.done) {
        world = r.value;
        break;
      }
      yield { p: r.value.progress * 0.4, stage: r.value.stage };
    }
    const gg = WorldGfx.build(this.gfx, world);
    let wgfx: WorldGfx;
    for (;;) {
      const r = gg.next();
      if (r.done) {
        wgfx = r.value;
        break;
      }
      yield { p: 0.4 + r.value * 0.45, stage: r.value < 0.5 ? 'Painting the ground' : r.value < 0.8 ? 'Growing the forest' : 'Hanging the course tape' };
    }
    this.world = world;
    this.wgfx = wgfx;
    this.level = level;
    yield { p: 0.86, stage: 'Sending the pace rider' };

    // The pace rider sets the medal times and leaves a ghost to chase.
    const session = new Session(world, bikeById(PACE_BIKE));
    const bot = new Autopilot(world.trail);
    const input = neutralInput();
    const ghost = new Ghost();
    const pose = newPose();
    session.begin('timetrial', 0);
    let ok = false;
    for (let step = 0; step < 120 * 420; step++) {
      bot.update(session.bike, session.s, input);
      session.update(H, input);
      session.events.length = 0;
      if (session.state === 'crashed' && session.crashTimer > 1.5) session.respawn();
      else if (session.stuckTime > 2) session.respawn();
      if (session.state === 'finished') {
        ok = true;
        break;
      }
      if ((step & 3) === 0) {
        capturePose(session.bike, input.brake, pose);
        ghost.add(session.time, pose);
      }
      if (step % 2000 === 1999) yield { p: 0.86 + 0.1 * clamp(session.progress / world.trail.finishS, 0, 1), stage: 'Sending the pace rider' };
    }
    const trail = world.trail;
    this.pace = ok ? session.finishTime : PACE_TABLE[level.id] ?? (trail.finishS - trail.startS) / 9.5;
    this.paceSplits = ok ? session.splits.slice() : [];
    this.paceGhost = ok ? ghost : null;
    this.store.record(level.id).pace = this.pace;
    this.store.save();
    yield { p: 0.97, stage: 'Dropping in' };

    // Dress the scene for this world and render one frame behind the loading screen so that every
    // shader is compiled before the player sees it.
    const env = level.env;
    this.fx.dust.copy(linearColor(env.dirt)).lerp(new THREE.Color(1, 1, 1), 0.18);
    this.fx.clod.copy(linearColor(env.dirtDark));
    this.fx.sand.copy(linearColor(env.sand));
    this.fx.rock.copy(linearColor(env.rock)).lerp(new THREE.Color(1, 1, 1), 0.2);
    this.fx.leaf.copy(linearColor(env.biome === 'autumn' ? 0xd8862a : 0x6a7a3a));
    this.audio.setAmbience(env.biome, env.night, env.rain, env.wind);
    this.audio.setMood(level.mood);
    const kinds = world.level.env.trees.map((t) => t.species);
    if (this.rig) this.rig.setWorld(world.terrain, trail, world.scatter.trees, kinds);
    else this.rig = new CameraRig(this.gfx.camera, world.terrain, trail, world.scatter.trees, kinds);
    this.rig.baseFov = this.store.data.settings.fov;
    this.modelKey = '';
    this.setBike(this.debug.bike ?? this.store.data.bike);
    this.session = new Session(world, bikeById(this.debug.bike ?? this.store.data.bike));
    this.bot = new Autopilot(trail);
    this.resetPoses();
    const model = this.model as BikeModel;
    model.update(this.pose, 0);
    this.rig.mode = 'orbit';
    this.rig.update(1 / 60, this.pose, 0, 0, 0, this.clock);
    this.gfx.shadowFocus.set(this.pose.x, this.pose.y, this.pose.z);
    wgfx.update(1 / 60);
    this.gfx.fade = 1;
    this.gfx.render(this.clock, 0);
    yield { p: 1, stage: 'Dropping in' };
  }

  private tickLoad(): void {
    // Give the loading screen a couple of frames to appear before the heavy work starts.
    if (++this.loadFrames < 3 || !this.loader) return;
    const t0 = performance.now();
    do {
      const r = this.loader.next();
      if (r.done) {
        this.loader = null;
        const then = this.afterLoad;
        this.afterLoad = null;
        this.qualityDirty = false;
        this.fade = 0;
        then?.();
        return;
      }
      this.ui.loadProgress(r.value.p, r.value.stage);
    } while (performance.now() - t0 < 9);
  }

  // --- State changes ----------------------------------------------------------------------------

  private play(level: LevelDef, mode: RunMode): void {
    if (this.state === 'loading') return;
    this.mode = mode;
    if (this.world && this.level && this.level.id === level.id && !this.qualityDirty) this.enterIntro(mode);
    else this.startLoad(level, () => this.enterIntro(mode));
  }

  private enterMenu(): void {
    if (!this.world || !this.rig) return;
    if (this.qualityDirty && this.level) {
      this.startLoad(this.level, () => this.enterMenu());
      return;
    }
    this.state = 'menu';
    this.garage = false;
    this.ragdoll.stop();
    this.ghostModel?.dispose();
    this.ghostModel = null;
    this.ghost = null;
    this.setBike(this.store.data.bike);
    this.session = new Session(this.world, bikeById(this.store.data.bike));
    this.session.begin('freeride', 0);
    this.resetPoses();
    this.setCam('replay');
    this.attractTimer = 0;
    this.desat = 0;
    this.ui.hudShow(false);
    this.ui.touchShow(false);
    this.ui.replayBar(false);
    this.ui.show(this.debug.screen ? (this.debug.screen as Screen) : 'title');
    this.debug.screen = undefined;
    this.audio.setIntensity(0.32);
    this.input.clearActions();
  }

  private enterIntro(mode: RunMode): void {
    if (!this.world || !this.rig || !this.level) return;
    this.mode = mode;
    this.state = 'intro';
    this.garage = false;
    this.ragdoll.stop();
    this.setBike(this.debug.bike ?? this.store.data.bike);
    this.session = new Session(this.world, bikeById(this.debug.bike ?? this.store.data.bike));
    this.resetPoses();
    this.setCam('orbit');
    this.rig.orbitAngle = this.pose.yaw + 2.5;
    this.rig.orbitDist = 4.6;
    this.rig.orbitHeight = 1.25;
    this.rig.orbitSpeed = 0.2;
    this.rig.orbitLook = 0.2;
    this.rig.snap();
    this.desat = 0;
    this.ui.show('none');
    this.ui.hudShow(true);
    this.ui.replayBar(false);
    this.ui.hudReadouts(false);
    this.ui.clearFlash();
    this.ui.touchShow(false);
    const rec = this.store.data.levels[this.level.id];
    const sub = mode === 'freeride' ? 'Free ride' : rec && rec.best > 0 ? 'Race the clock' : 'First descent';
    const prompt = this.input.device === 'touch' ? 'Tap to drop in' : this.input.device === 'gamepad' ? 'Press A to drop in' : 'Press <span class="kbd">Space</span> to drop in';
    this.ui.intro(this.level, sub, prompt);
    this.audio.setIntensity(0.5);
    this.input.clearActions();
    if (this.debug.ff !== undefined || this.debug.bot) this.startRun();
  }

  private startRun(): void {
    if (!this.world || !this.rig || !this.session || !this.level) return;
    const s = this.store.data.settings;
    const trail = this.world.trail;
    this.state = 'ride';
    this.ragdoll.stop();
    this.results = null;
    this.finishTimer = 0;
    this.desat = 0;
    this.hintStep = -1;
    const rec = this.store.data.levels[this.level.id];
    const timed = this.mode === 'timetrial';
    // What to race against: the personal best, or the pace rider until there is one.
    const pb = timed && rec && rec.best > 0 ? Ghost.decode(rec.ghost) : null;
    this.ghost = !timed || !s.ghost ? null : pb ?? this.paceGhost;
    this.ghostLabel = pb ? 'best' : 'pace';
    this.ghostS = trail.startS;
    this.session.refSplits = !timed ? null : rec && rec.best > 0 && rec.splits.length ? rec.splits : this.paceSplits.length ? this.paceSplits : null;
    if (!(rec && rec.best > 0 && rec.splits.length)) this.ghostLabel = 'pace';
    this.ghostModel?.dispose();
    this.ghostModel = null;
    if (this.ghost) {
      const gs = bikeById(pb && rec && rec.bike ? rec.bike : PACE_BIKE);
      this.ghostModel = new BikeModel(this.gfx, gs, KITS[0], { ghost: true });
      this.ghostModel.group.visible = false;
      this.gfx.scene.add(this.ghostModel.group);
    }
    this.session.begin(this.mode, this.debug.ff !== undefined ? 0 : 3);
    this.resetPoses();
    this.recording.clear();
    this.runGhost = new Ghost();
    this.setCam((this.debug.cam as CamMode | undefined) ?? s.camera);
    this.rig.orbitSpeed = 0.2;
    this.ui.show('none');
    this.ui.intro(null);
    this.ui.hudShow(true);
    this.ui.replayBar(false);
    this.ui.hudReadouts(!this.photo);
    this.ui.hudSetup(
      trail.checkpoints.map((c) => (c - trail.startS) / (trail.finishS - trail.startS)),
      timed,
    );
    this.fhud.setup(trail);
    this.fhud.visible(!this.photo);
    this.ui.touchShow(this.input.device === 'touch');
    this.audio.setIntensity(1);
    this.input.clearActions();
    if (this.debug.ff) {
      // Debug: let the autopilot cover the first seconds instantly.
      const bot = this.bot as Autopilot;
      while (this.session.time < this.debug.ff && this.session.state !== 'finished') {
        bot.update(this.session.bike, this.session.s, this.botIn);
        if (this.debug.trick && !this.session.bike.onGround) this.botIn.trick = this.debug.trick;
        this.session.update(H, this.botIn);
        this.session.events.length = 0;
        if (this.session.state === 'crashed') this.session.respawn();
      }
      this.session.events.length = 0;
      this.resetPoses();
    }
  }

  private pause(): void {
    if (this.state !== 'ride' && this.state !== 'finish' && this.state !== 'intro') return;
    this.pausedFrom = this.state;
    this.state = 'paused';
    this.ui.show('pause');
    this.ui.touchShow(false);
    this.ui.intro(null);
    this.audio.setIntensity(0.25);
  }

  private resume(): void {
    if (this.state !== 'paused') return;
    this.state = this.pausedFrom;
    this.ui.show('none');
    this.ui.touchShow(this.input.device === 'touch' && this.state === 'ride');
    if (this.state === 'intro') this.enterIntro(this.mode);
    else this.audio.setIntensity(1);
    this.input.clearActions();
    this.lastT = 0;
  }

  private startReplay(): void {
    if (!this.rig || this.recording.frames < 10) return;
    this.state = 'replay';
    this.replayT = 0;
    this.ragdoll.stop();
    if (this.ghostModel) this.ghostModel.group.visible = false;
    this.recording.sample(0, this.pose);
    this.replayPrev.set(this.pose.x, this.pose.y, this.pose.z);
    this.setCam('replay');
    this.rig.snap();
    this.ui.show('none');
    this.ui.hudShow(true);
    this.ui.hudReadouts(false);
    this.ui.clearFlash();
    this.ui.hint(null);
    this.fhud.visible(false);
    this.ui.replayBar(true);
    this.audio.setIntensity(0.8);
    this.input.clearActions();
  }

  private stopReplay(): void {
    if (this.state !== 'replay' || !this.rig) return;
    this.state = 'results';
    this.resetPoses();
    this.setCam('orbit');
    this.rig.snap();
    this.ui.replayBar(false);
    this.ui.hudShow(false);
    if (this.results) this.ui.results(this.results);
    this.audio.setIntensity(0.5);
    this.input.clearActions();
  }

  private screenChanged(s: Screen, prev: Screen): void {
    if (this.state !== 'menu' || !this.rig || !this.world) return;
    if (s === 'garage') {
      this.garage = true;
      this.ui.bikeId = this.store.data.bike;
      this.ragdoll.stop();
      this.session = new Session(this.world, bikeById(this.store.data.bike));
      this.resetPoses();
      this.setCam('orbit');
      this.rig.orbitAngle = this.pose.yaw + 2.2;
      this.rig.orbitDist = 3.5;
      this.rig.orbitHeight = 0.95;
      this.rig.orbitSpeed = 0.28;
      this.rig.orbitLook = 0.05;
      this.rig.snap();
      this.ui.refresh();
    } else if (prev === 'garage') {
      this.garage = false;
      this.setBike(this.store.data.bike);
      this.session = new Session(this.world, bikeById(this.store.data.bike));
      this.session.begin('freeride', 0);
      this.resetPoses();
      this.setCam('replay');
    }
    if (prev === 'settings' && s === 'title' && this.qualityDirty) this.enterMenu();
  }

  // --- Frame ------------------------------------------------------------------------------------

  private frame = (tMs: number): void => {
    requestAnimationFrame(this.frame);
    const raw = this.lastT ? (tMs - this.lastT) / 1000 : 1 / 60;
    this.lastT = tMs;
    const dt = clamp(raw, 0.001, 0.1) * (this.debug.speed ?? 1);
    this.clock += dt;
    this.fpsFrames++;
    this.fpsTime += raw;
    if (this.fpsTime > 0.5) {
      this.fps = this.fpsFrames / this.fpsTime;
      this.fpsFrames = 0;
      this.fpsTime = 0;
    }
    // A wheel skipping over a rock is not a jump: the left hand turns to tricks only once the bike has left the ground for good.
    const rider = this.session ? this.session.bike : null;
    this.input.steerSens = this.store.data.settings.steerSens ?? 1;
    this.input.update(dt, rider !== null && !rider.onGround && rider.airTime > 0.07);
    this.ui.pollPad(dt);
    if (this.input.take('mute')) {
      this.audio.setMuted(!this.audio.muted);
      this.ui.toast(this.audio.muted ? 'Sound off' : 'Sound on');
    }
    this.particles.begin(this.clock);

    switch (this.state) {
      case 'loading':
        this.tickLoad();
        this.audio.update(dt, null);
        this.input.clearActions();
        this.expose();
        return;
      case 'menu':
        this.tickMenu(dt);
        break;
      case 'intro':
        this.tickIntro(dt);
        break;
      case 'ride':
        this.tickRide(dt);
        break;
      case 'finish':
      case 'results':
        this.tickFinish(dt);
        break;
      case 'replay':
        this.tickReplay(dt);
        break;
      case 'paused':
        this.tickPaused(dt);
        break;
      default:
        return;
    }
    // A tick may have started loading another trail.
    if ((this.state as State) === 'loading') return;
    this.render(dt, raw);
    this.expose();
  };

  /** State for automated checks and the screenshot tool. */
  private expose(): void {
    const w = window as unknown as { __frames?: number; __info?: unknown };
    w.__frames = (w.__frames ?? 0) + 1;
    const info = this.gfx.renderer.info.render;
    w.__info = {
      state: this.state,
      screen: this.ui.screen,
      run: this.session?.state,
      t: this.session ? +this.session.time.toFixed(2) : 0,
      s: this.session ? +this.session.s.toFixed(1) : 0,
      v: this.session ? +this.session.bike.speed.toFixed(1) : 0,
      fps: +this.fps.toFixed(1),
      scale: this.gfx.scale,
      quality: this.gfx.quality.id,
      calls: info.calls,
      tris: info.triangles,
    };
  }

  private render(dt: number, raw: number): void {
    const gfx = this.gfx;
    if (!this.wgfx) return;
    const p = this.ragdoll.active ? this.camPose : this.pose;
    gfx.shadowFocus.set(p.x, p.y, p.z);
    // Bar lamp on night trails.
    const g = gfx.globals;
    if (this.world?.level.env.night && this.model) {
      this.model.lamp(g.uLampPos.value, g.uLampDir.value);
      g.uLampColor.value.setRGB(6.4, 5.8, 4.8);
    } else {
      g.uLampColor.value.setRGB(0, 0, 0);
    }
    this.fade = Math.min(1, this.fade + dt * 1.6);
    gfx.fade = this.fade;
    gfx.desat = damp(gfx.desat, this.desat, 6, dt);
    this.wgfx.update(dt);
    this.particles.flush();
    gfx.render(this.clock, raw * 1000);

    // "Auto" quality steps down when even the lowest render scale cannot hold a playable rate.
    if (this.store.data.settings.quality === 'auto' && !this.debug.quality && gfx.autoScale && (this.state === 'ride' || this.state === 'menu')) {
      if (raw > 1 / 27 && gfx.scale <= 0.61) this.slowTime += raw;
      else this.slowTime = Math.max(0, this.slowTime - raw * 0.5);
      if (this.slowTime > 4) {
        this.slowTime = 0;
        const next: Quality['id'] | null = this.autoLevel === 'ultra' ? 'high' : this.autoLevel === 'high' ? 'medium' : this.autoLevel === 'medium' ? 'low' : null;
        if (next) {
          this.autoLevel = next;
          gfx.setQuality(QUALITY[next]);
          this.particles.density = gfx.quality.particles;
        }
      }
    }
  }

  // --- Simulation -------------------------------------------------------------------------------

  /** Advance the session in fixed steps. Returns the interpolated pose in `this.pose`. */
  private stepSim(dt: number, driver: 'player' | 'bot' | 'idle', live: boolean): void {
    const session = this.session as Session;
    const bike = session.bike;
    const accBefore = this.acc;
    this.acc += dt;
    let n = 0;
    const maxSteps = MAX_STEPS * (this.debug.speed ?? 1);
    while (this.acc >= H && n < maxSteps) {
      this.acc -= H;
      n++;
      copyPose(this.poseCur, this.posePrev);
      let inp = this.idleIn;
      if (driver === 'bot') {
        (this.bot as Autopilot).update(bike, session.s, this.botIn);
        if (this.debug.trick && !bike.onGround && live) this.botIn.trick = this.debug.trick;
        inp = this.botIn;
      } else if (driver === 'player') {
        inp = this.input.state;
      }
      // Steering sensitivity is the player's setting; the autopilot rides the stock bike.
      bike.steerSens = driver === 'player' ? (this.store.data.settings.steerSens ?? 1) : 1;
      session.update(H, inp);
      if (session.events.length) this.handleEvents(live);
      capturePose(bike, inp.brake, this.poseCur);
      if (this.teleported) {
        copyPose(this.poseCur, this.posePrev);
        this.teleported = false;
      }
      if (live && this.state === 'ride' && session.state !== 'countdown') this.runGhost.add(session.time, this.poseCur);
    }
    if (n >= maxSteps) this.acc = 0;
    // How far the drawn pose moved on in sim time: less than dt when the step limit bit.
    this.simDt = Math.max(0, n * H + this.acc - accBefore);
    lerpPose(this.posePrev, this.poseCur, clamp(this.acc / H, 0, 1), this.pose);
  }

  private handleEvents(live: boolean): void {
    const session = this.session as Session;
    const bike = session.bike;
    const s = this.store.data.settings;
    const trail = (this.world as World).trail;
    for (const ev of session.events) {
      switch (ev.type) {
        case 'countdown':
          if (live) {
            this.ui.flash(String(ev.n), '', '', true);
            this.audio.play('beep');
          }
          break;
        case 'go':
          if (live) {
            this.ui.flash('Go!', '', 'good');
            this.audio.play('go');
          }
          break;
        case 'checkpoint':
          if (live) {
            const ahead = ev.delta === null || ev.delta <= 0;
            this.audio.play('checkpoint', ahead ? 1 : 0);
            if (ev.delta !== null) this.ui.delta(ev.delta, `vs ${this.ghostLabel}`);
            this.ui.feed(`Checkpoint ${ev.index + 1} / ${trail.checkpoints.length}`, ahead ? 'good' : '');
          }
          break;
        case 'finish':
          if (live) this.onFinish(ev.time, ev.delta);
          break;
        case 'crash':
          this.startCrash(ev.reason, live);
          break;
        case 'respawn':
          this.ragdoll.stop();
          this.teleported = true;
          this.history = 0;
          this.desat = 0;
          if (this.rig) {
            if (this.rig.mode === 'crash') this.setCam(live ? s.camera : 'replay');
            this.rig.snap();
          }
          if (live) {
            this.audio.play('respawn');
            this.ui.hint(null);
            if (ev.penalty > 0) this.ui.feed(`Reset  +${ev.penalty} s`, 'bad');
          }
          break;
        case 'offcourse':
          if (live && ev.on) this.ui.feed(ev.cut ? 'Cut the course' : 'Off course', 'bad');
          break;
        case 'bike':
          this.onBikeEvent(ev.ev, live);
          break;
        case 'trick':
          if (live) this.onTrickEvent(ev.ev);
          break;
        case 'featureResult':
          if (live) {
            this.fhud.resolve(ev.index, ev.result, ev.points, ev.long);
            if (ev.result === 'sweet') this.audio.play('bank', 0.7);
            else if (ev.result === 'clean') this.audio.play('bank', 0.3);
            else if (ev.result === 'short' || ev.result === 'heavy') this.audio.play('lost');
          }
          break;
        case 'landing':
          // Landings that settle a feature get their verdict from 'featureResult'.
          if (live && ev.feature < 0 && ev.airtime > 0.55) this.fhud.verdict(ev.grade, ev.points);
          break;
        default:
          break;
      }
    }
    session.events.length = 0;
    void bike;
  }

  private onBikeEvent(ev: BikeEvent, live: boolean): void {
    const s = this.store.data.settings;
    const vol = live ? 1 : 0.35;
    switch (ev.type) {
      case 'takeoff':
        if (live) this.audio.play('takeoff', clamp(ev.a / 16, 0, 1));
        break;
      case 'land': {
        const hit = clamp(ev.a / 7, 0, 1.4);
        this.audio.play('land', hit * vol);
        if (live && s.shake && this.rig) this.rig.addShake(hit * 0.5);
        this.landingBurst(hit);
        break;
      }
      case 'hop':
        if (live) this.audio.play('hop', clamp(ev.a, 0, 1));
        break;
      case 'pump':
        // Speed won from the back of a roller or a landing (ev.a, in m/s).
        if (live && ev.a > 0.3) this.ui.feed(`Pump  +${(ev.a * (s.mph ? 2.23694 : 3.6)).toFixed(1)} ${s.mph ? 'mph' : 'km/h'}`, 'good');
        break;
      case 'bottom':
        if (live) {
          this.audio.play('bottom');
          if (s.shake && this.rig) this.rig.addShake(0.35);
        }
        break;
      case 'nearmiss':
        if (live) this.audio.play('nearmiss', clamp(ev.b / 16, 0, 1));
        break;
      case 'bonk':
        if (live) {
          this.audio.play('bonk');
          if (s.shake && this.rig) this.rig.addShake(0.4);
        }
        break;
      default:
        break;
    }
  }

  private onTrickEvent(ev: TrickEvent): void {
    switch (ev.type) {
      case 'trick':
        this.ui.feed(`${ev.name}  +${ev.points}`);
        this.audio.play('trick');
        break;
      case 'bank':
        this.ui.feed(`Banked ${ev.total.toLocaleString('en-US')}${ev.quality > 0.88 ? '  clean!' : ''}`, 'goldc');
        this.audio.play('bank', clamp(ev.total / 2500, 0, 1));
        if (ev.total >= 1500) this.ui.flash(ev.total.toLocaleString('en-US'), ev.entries.map((e) => e.name).slice(0, 3).join(' + '), 'goldc');
        break;
      case 'lost':
        this.ui.feed(`Dropped ${ev.total.toLocaleString('en-US')}`, 'bad');
        this.audio.play('lost');
        break;
      case 'flow':
        if (ev.multiplier > 1) this.ui.feed(`Flow ×${ev.multiplier.toFixed(2).replace(/0$/, '')}`, 'mult');
        break;
      default:
        break;
    }
  }

  private startCrash(reason: CrashReason, live: boolean): void {
    const session = this.session as Session;
    const bike = session.bike;
    const model = this.model;
    const world = this.world as World;
    if (!model || !this.rig) return;
    const valid = this.history >= 2;
    this.ragdoll.start(model, this.jointsA, valid ? this.jointsB : this.jointsA, this.ptsA, valid ? this.ptsB : this.ptsA, valid ? this.modelDt : 0, reason, bike.vx, bike.vy, bike.vz, world.terrain.waterLevel);
    const cam = this.gfx.camera.position;
    this.rig.orbitAngle = Math.atan2(cam.x - bike.x, cam.z - bike.z);
    this.rig.orbitDist = 5.2;
    this.rig.orbitHeight = 1.7;
    this.rig.orbitSpeed = 0.22;
    this.rig.orbitLook = 0;
    this.setCam('crash');
    this.model?.setHeadVisible(true);
    this.audio.play('crash', live ? 1 : 0.4);
    this.particles.dust(bike.x, bike.y - 0.5, bike.z, bike.vx * 0.3, 1, bike.vz * 0.3, 14, 2.4, 0.7, this.fx.dust, 0.3, 1.8);
    if (reason === 'water') {
      this.particles.splash(bike.x, world.terrain.waterLevel, bike.z, bike.vx, bike.vz, 40, 4);
      this.audio.play('splash');
    }
    if (live) {
      this.desat = 0.55;
      if (this.store.data.settings.shake) this.rig.addShake(0.9);
      this.ui.flash(CRASH_TEXT[reason] ?? 'Crash', '', 'bad');
      this.store.data.stats.crashes++;
    }
  }

  private onFinish(time: number, delta: number | null): void {
    const session = this.session as Session;
    const level = this.level as LevelDef;
    const d = this.store.data;
    const rec = this.store.record(level.id);
    const timed = this.mode === 'timetrial';
    const score = session.tricks.score;
    const prevBest = rec.best;
    const prevMedal = rec.medal;
    const prevRep = d.rep;
    const earn: { label: string; amount: number }[] = [];
    let medal = 0;
    let pb = false;
    rec.runs++;
    if (timed) {
      medal = medalFor(time, this.pace);
      pb = prevBest === 0 || time < prevBest;
      if (pb) {
        rec.best = time;
        rec.splits = session.splits.slice();
        rec.bike = session.bike.spec.id;
        this.runGhost.add(time + 0.3, this.poseCur);
        rec.ghost = this.runGhost.encode();
      }
      earn.push({ label: 'Finish', amount: 120 + 40 * level.difficulty });
      if (session.crashes === 0) earn.push({ label: 'Clean run', amount: 60 });
      if (pb && prevBest > 0) earn.push({ label: 'New best', amount: 80 });
      const bonus = [0, 150, 250, 400, 700];
      let m = 0;
      for (let i = prevMedal + 1; i <= medal; i++) m += bonus[i];
      if (m > 0) earn.push({ label: `${MEDAL_NAMES[medal]} medal`, amount: m });
      if (medal > rec.medal) rec.medal = medal;
    } else {
      earn.push({ label: 'Free ride', amount: 60 });
    }
    if (score > 0) earn.push({ label: 'Tricks', amount: Math.round(score / 25) });
    if (score > rec.bestTrick) rec.bestTrick = score;
    let total = 0;
    for (const e of earn) total += e.amount;
    d.tokens += total;
    d.rep += total;
    d.stats.runs++;
    d.stats.distance += session.distance;
    d.stats.air += session.airTimeTotal;
    d.stats.tricks += score;
    d.seenHelp = true;
    this.store.save();
    const unlocked = LEVELS.filter((l) => l.unlock > prevRep && l.unlock <= d.rep).map((l) => l.name);
    const idx = LEVELS.findIndex((l) => l.id === level.id);
    let next: LevelDef | null = null;
    for (let i = idx + 1; idx >= 0 && i < LEVELS.length; i++) {
      if (d.rep >= LEVELS[i].unlock) {
        next = LEVELS[i];
        break;
      }
    }
    this.results = { level, mode: this.mode, time, best: prevBest, pb, medal, newMedal: medal > prevMedal, pace: this.pace, score, crashes: session.crashes, topSpeed: session.maxSpeed, air: session.airTimeTotal, earn, total, unlocked, next, features: this.fhud.rows() };
    this.state = 'finish';
    this.finishTimer = 0;
    this.audio.play('finish');
    if (timed) {
      const sub = delta === null ? '' : `${delta <= 0 ? '−' : '+'}${Math.abs(delta).toFixed(2)} vs ${this.ghostLabel}`;
      this.ui.flash('Finish', sub, delta !== null && delta <= 0 ? 'good' : '');
    } else {
      this.ui.flash('Finish');
    }
    this.ui.hint(null);
    this.ui.touchShow(false);
    if (this.rig) {
      const cam = this.gfx.camera.position;
      this.rig.orbitAngle = Math.atan2(cam.x - this.pose.x, cam.z - this.pose.z);
      this.rig.orbitDist = 5.6;
      this.rig.orbitHeight = 1.5;
      this.rig.orbitSpeed = 0.3;
      this.rig.orbitLook = 0.1;
      this.setCam('orbit');
    }
  }

  // --- Drawing the rider, effects, sound ------------------------------------------------------------

  private drawRider(dt: number): void {
    const model = this.model;
    const world = this.world;
    if (!model || !world) return;
    if (this.ragdoll.active) {
      this.ragdoll.update(dt, world.terrain);
      this.ragdoll.apply(model);
      const c = this.ragdoll.center;
      if (this.ragdoll.impact > 0.35) {
        this.audio.play('thump', clamp(this.ragdoll.impact, 0, 1));
        this.particles.dust(c.x, c.y, c.z, 0, 0.5, 0, 4, 1.2, 0.5, this.fx.dust, 0.22, 1.2);
      }
      copyPose(this.pose, this.camPose);
      this.camPose.x = c.x;
      this.camPose.y = c.y + 0.6;
      this.camPose.z = c.z;
      this.camPose.air = 0;
      return;
    }
    model.update(this.pose, dt);
    this.jointsB.set(this.jointsA);
    this.jointsA.set(model.joints);
    this.ptsB.set(this.ptsA);
    model.crashPoints(this.ptsA);
    this.modelDt = dt;
    this.history++;
  }

  private updateCamera(dt: number, vx: number, vy: number, vz: number): void {
    const rig = this.rig;
    const model = this.model;
    if (!rig || !model) return;
    const p = this.ragdoll.active ? this.camPose : this.pose;
    rig.update(dt, p, vx, vy, vz, this.clock, model.headPos, model.headDir, this.ragdoll.active ? undefined : model.bodyMatrix);
    const speed = Math.hypot(vx, vz);
    const s = this.store.data.settings;
    this.gfx.blur = s.blur && rig.mode !== 'orbit' && rig.mode !== 'replay' && rig.mode !== 'crash' && rig.mode !== 'side' ? 0.085 * smoothstep(10, 26, speed) : 0;
  }

  /** Dust, roost, spray and leaves from the tyres, driven by the pose so that replays get them too. */
  private rideFx(dt: number, vx: number, vz: number, slip: number): void {
    const world = this.world;
    const model = this.model;
    if (!world || !model || this.ragdoll.active) return;
    const p = this.pose;
    const terrain = world.terrain;
    const env = world.level.env;
    const trail = world.trail;
    const onGround = p.air < 0.5;
    const speed = p.speed;
    const r = model.spec.wheelRadius;
    const ride = this.ride;
    this.splashCool -= dt;
    model.wheelPos(0, tA);
    model.wheelPos(1, tB);
    const gy = terrain.heightAnywhere(tA.x, tA.z);
    const rearDown = tA.y - r - gy < 0.14;
    const surf = terrain.inside(tA.x, tA.z, 1) ? terrain.surfaceAt(tA.x, tA.z) : Surface.Natural;
    ride.speed = speed;
    ride.onGround = onGround;
    ride.surface = surf;
    ride.skid = p.skid;
    ride.slip = slip;
    ride.coasting = p.pedalling < 0.15;
    ride.wheelRate = p.rateR;
    trail.locate(p.x, p.z, this.session ? this.session.s : -1, loc);
    ride.rough = Math.abs(loc.d) < trail.sample(trail.halfWidth, loc.s) + 0.5 ? trail.sample(trail.rough, loc.s) : 0.85;

    // Water: wheels below the surface throw a big splash.
    if (tA.y - r < terrain.waterLevel || tB.y - r < terrain.waterLevel) {
      if (speed > 1.5) {
        this.particles.splash(tB.x, terrain.waterLevel, tB.z, vx, vz, Math.ceil(speed * 18 * dt) + 1, 1.5 + speed * 0.25);
        if (this.splashCool <= 0) {
          this.audio.play('splash');
          this.splashCool = 0.5;
        }
      }
      return;
    }
    // Landing puff for replays (live landings get theirs from the physics event).
    const air = !onGround;
    if (this.state === 'replay' && this.wasAir && !air) this.landingBurst(0.6);
    this.wasAir = air;
    if (!onGround || !rearDown || speed < 1.5) return;

    const wet = env.wetness;
    let color = this.fx.dust;
    let dusty = 1 - wet;
    let alpha = 0.2;
    let clods = 1;
    if (surf === Surface.Sand) {
      color = this.fx.sand;
      dusty = 1.5;
      alpha = 0.26;
    } else if (surf === Surface.Snow) {
      color = this.fx.snow;
      dusty = 1.3;
      alpha = 0.3;
      clods = 0.4;
    } else if (surf === Surface.Rock) {
      color = this.fx.rock;
      dusty = 0.3 * (1 - wet);
      clods = 0.15;
    } else if (surf === Surface.Mud) {
      dusty = 0;
      clods = 1.8;
    } else if (surf === Surface.Wood) {
      dusty = 0.05;
      clods = 0;
    } else if (surf === Surface.Natural) {
      dusty *= 0.45;
      clods = 0.7;
    }
    const fx = Math.sin(p.yaw);
    const fz = Math.cos(p.yaw);
    const slide = clamp(Math.max(p.skid, (Math.abs(slip) - 1.2) / 3.5), 0, 1);
    const corner = smoothstep(0.42, 0.75, Math.abs(p.lean)) * smoothstep(6, 14, speed);
    // Rolling dust.
    this.dustAcc += dt * dusty * (smoothstep(3, 16, speed) * 18 + slide * 55 + corner * 22);
    while (this.dustAcc >= 1) {
      this.dustAcc -= 1;
      this.particles.dust(tA.x, gy + 0.05, tA.z, vx * 0.12, 0.25 + slide * 0.5, vz * 0.12, 1, 0.7 + slide, 0.34 + slide * 0.3 + speed * 0.012, color, alpha, 1.5);
    }
    // Roost: dirt thrown off the rear tyre under braking, drifting or hard cornering.
    const throwing = clods * (slide * 70 + corner * 46 + (p.pedalling > 0.5 && speed < 7 ? 14 : 0));
    this.clodAcc += dt * throwing;
    if (this.clodAcc >= 1) {
      const n = Math.floor(this.clodAcc);
      this.clodAcc -= n;
      const side = p.lean > 0 ? -1 : 1;
      const c = surf === Surface.Snow ? this.fx.snow : surf === Surface.Sand ? this.fx.sand : this.fx.clod;
      this.particles.roost(tA.x, gy + 0.06, tA.z, -fx * speed * 0.28 + fz * side * corner * 2.6, 1.4 + speed * 0.08, -fz * speed * 0.28 - fx * side * corner * 2.6, n, 1.5, c);
    }
    // Wet trails: spray off both tyres.
    if (wet > 0.45 || surf === Surface.Mud) {
      this.sprayAcc += dt * smoothstep(3, 14, speed) * 60 * Math.max(wet, 0.6);
      if (this.sprayAcc >= 1) {
        const n = Math.floor(this.sprayAcc);
        this.sprayAcc -= n;
        this.particles.splash(tA.x, gy + 0.1, tA.z, vx * 0.5, vz * 0.5, n, 0.6 + speed * 0.06);
      }
    }
    // Fallen leaves kicked up from the forest floor.
    if (env.leaves > 0.15 && (surf === Surface.Natural || surf === Surface.Dirt)) {
      this.leafAcc += dt * env.leaves * speed * 0.22;
      if (this.leafAcc >= 1) {
        this.leafAcc -= 1;
        this.particles.leaves(tA.x, gy + 0.05, tA.z, vx, vz, 2, this.fx.leaf);
      }
    }
  }

  private landingBurst(hit: number): void {
    const model = this.model;
    const world = this.world;
    if (!model || !world || hit < 0.22) return;
    const terrain = world.terrain;
    const p = this.pose;
    const vx = Math.sin(p.yaw) * p.speed;
    const vz = Math.cos(p.yaw) * p.speed;
    for (let i = 0; i < 2; i++) {
      model.wheelPos(i, tA);
      const gy = terrain.heightAnywhere(tA.x, tA.z);
      if (gy < terrain.waterLevel) continue;
      const surf = terrain.inside(tA.x, tA.z, 1) ? terrain.surfaceAt(tA.x, tA.z) : Surface.Natural;
      const color = surf === Surface.Snow ? this.fx.snow : surf === Surface.Sand ? this.fx.sand : surf === Surface.Rock ? this.fx.rock : this.fx.dust;
      const wet = surf === Surface.Mud || world.level.env.wetness > 0.6;
      if (wet) this.particles.splash(tA.x, gy + 0.05, tA.z, vx, vz, Math.round(8 + hit * 14), 1.5 + hit * 2);
      else this.particles.dust(tA.x, gy + 0.05, tA.z, vx * 0.25, 0.5 + hit * 0.6, vz * 0.25, Math.round(3 + hit * 6), 1.3 + hit, 0.45 + hit * 0.3, color, 0.26, 1.6);
      this.particles.roost(tA.x, gy + 0.05, tA.z, vx * 0.3, 1.5 + hit * 2, vz * 0.3, Math.round(4 + hit * 8), 2.2, surf === Surface.Snow ? this.fx.snow : this.fx.clod);
    }
  }

  private updateGhost(dt: number): void {
    const gm = this.ghostModel;
    const session = this.session;
    const world = this.world;
    this.hudState.ghost = -1;
    if (!gm || !this.ghost || !session || !world) return;
    const running = session.state === 'running' || session.state === 'crashed';
    const ok = running && this.ghost.sample(session.time, gm.spec.wheelRadius, gm.spec.travelFront * 0.25, this.ghostPose);
    if (!ok) {
      gm.group.visible = false;
      if (running) this.hudState.ghost = 1;
      return;
    }
    const g = this.ghostPose;
    const trail = world.trail;
    trail.locate(g.x, g.z, this.ghostS, loc);
    if (loc.dist < 30) this.ghostS = loc.s;
    this.hudState.ghost = (this.ghostS - trail.startS) / (trail.finishS - trail.startS);
    const cam = this.gfx.camera.position;
    const near = Math.hypot(g.x - cam.x, g.y - cam.y, g.z - cam.z);
    const apart = Math.hypot(g.x - this.pose.x, g.z - this.pose.z);
    gm.group.visible = near > 3.4 && apart > 2.4 && near < 160;
    if (gm.group.visible) gm.update(g, dt);
  }

  // --- State ticks ------------------------------------------------------------------------------

  private tickMenu(dt: number): void {
    const session = this.session;
    if (!session) return;
    if (this.input.take('pause')) this.ui.back();
    this.input.clearActions();
    if (this.garage) {
      this.stepSim(dt, 'idle', false);
      this.acc = 0;
      capturePose(session.bike, 0, this.poseCur);
      copyPose(this.poseCur, this.pose);
      this.drawRider(dt);
      this.updateCamera(dt, 0, 0, 0);
      this.audio.update(dt, null);
      return;
    }
    this.stepSim(dt, 'bot', false);
    if (session.state === 'crashed' && session.crashTimer > 1.5) {
      session.respawn();
      this.handleEvents(false);
    } else if (session.stuckTime > 2.5) {
      session.respawn();
      this.handleEvents(false);
    }
    if (session.state === 'finished') {
      this.attractTimer += dt;
      if (this.attractTimer > 3.5) {
        this.attractTimer = 0;
        session.begin('freeride', 0);
        session.events.length = 0;
        this.resetPoses();
      }
    }
    const b = session.bike;
    this.drawRider(dt);
    this.rideFx(dt, b.vx, b.vz, b.slip);
    this.updateCamera(dt, b.vx, b.vy, b.vz);
    this.audio.update(dt, null);
  }

  private tickIntro(dt: number): void {
    const session = this.session;
    if (!session) return;
    if (this.input.take('pause') || this.input.take('blur')) {
      this.pause();
      return;
    }
    capturePose(session.bike, 0, this.poseCur);
    copyPose(this.poseCur, this.pose);
    this.drawRider(dt);
    this.updateCamera(dt, 0, 0, 0);
    this.audio.update(dt, null);
    if (this.input.take('confirm')) this.startRun();
    this.input.clearActions();
  }

  private tickRide(dt: number): void {
    const session = this.session;
    const world = this.world;
    if (!session || !world) return;
    const input = this.input;
    const s = this.store.data.settings;
    if (input.take('pause') || input.take('blur')) {
      this.pause();
      return;
    }
    if (input.take('restart')) {
      this.startRun();
      return;
    }
    if (input.take('camera')) {
      s.camera = RIDE_CAMS[(RIDE_CAMS.indexOf(s.camera) + 1) % RIDE_CAMS.length];
      this.store.save();
      if (!this.ragdoll.active) this.setCam(s.camera);
      this.ui.toast(`Camera: ${RIDE_CAM_NAMES[s.camera]}`);
    }
    if (input.take('photo')) {
      this.photo = !this.photo;
      this.ui.hudReadouts(!this.photo);
      this.fhud.visible(!this.photo);
    }
    const wantRespawn = input.take('respawn');
    const confirm = input.take('confirm');
    if (session.state === 'crashed') {
      if (session.crashTimer > 2.1 || (session.crashTimer > 0.6 && (wantRespawn || confirm))) {
        session.respawn();
        this.handleEvents(true);
      }
    } else if (session.state === 'running' && wantRespawn) {
      // The rider's own reset: back to the run-in of the last feature, for a few seconds on the clock.
      session.resetToFeature();
      this.handleEvents(true);
    }
    this.ui.touchShow(input.device === 'touch');

    this.stepSim(dt, this.debug.bot ? 'bot' : 'player', true);
    if (this.state !== 'ride') {
      // Finished during this frame.
      this.tickFinish(0);
      return;
    }
    const b = session.bike;
    this.drawRider(dt);
    this.rideFx(dt, b.vx, b.vz, b.slip);
    this.updateCamera(dt, b.vx, b.vy, b.vz);
    this.updateGhost(dt);
    if (session.state === 'running') this.recording.add(this.simDt, this.pose);
    this.audio.update(dt, this.ragdoll.active || session.state === 'countdown' ? null : this.ride);

    // HUD.
    const trail = world.trail;
    const h = this.hudState;
    h.time = session.time;
    h.speed = this.ragdoll.active ? 0 : this.pose.speed;
    h.progress = (session.progress - trail.startS) / (trail.finishS - trail.startS);
    h.cp = session.cpIndex;
    h.cpTotal = trail.checkpoints.length;
    h.score = session.tricks.score;
    h.multiplier = session.tricks.multiplier;
    let pend = 0;
    for (const e of session.tricks.pending) pend += e.points;
    h.pending = pend;
    h.timed = this.mode === 'timetrial';
    // Brake cue, with a little hysteresis so it does not flicker.
    const ratio = session.state === 'running' && b.onGround && !this.debug.bot ? paceRatio(trail, session.s, b.speed) : 0;
    if (ratio > 1.16) this.brakeCue = true;
    else if (ratio < 1.07) this.brakeCue = false;
    h.brake = this.brakeCue && s.cue;
    this.ui.hud(h, dt);
    this.fhud.jumpKey = input.device === 'touch' ? 'JUMP' : input.device === 'gamepad' ? 'A' : 'Space';
    this.fhud.update(session.state === 'running' && !this.ragdoll.active ? session.s : -1e6, this.pose.speed, this.pose.crouch > 0.35, dt);

    // Hints: getting unstuck first, then the first-ride tutorial.
    const dev = input.device;
    const resetKey = dev === 'touch' ? 'RESET' : dev === 'gamepad' ? 'Y' : '<span class="kbd">R</span>';
    if (session.state === 'crashed') {
      this.ui.hint(session.crashTimer > 0.6 ? `${dev === 'touch' ? 'RESET' : dev === 'gamepad' ? 'A' : '<span class="kbd">Space</span>'} to get back up` : null);
    } else if (session.offCourse) {
      this.ui.hint(`Off course · ${resetKey} returns you to the trail`);
    } else if (session.stuckTime > 2.2) {
      this.ui.hint(`Stuck? ${resetKey} puts you back on the trail`);
    } else if (!this.store.data.seenHelp && session.state === 'running') {
      const step = Math.floor(session.time / 7);
      const list = HINTS[dev] ?? HINTS.keyboard;
      this.ui.hint(step < list.length ? list[step] : null);
    } else {
      this.ui.hint(null);
    }
  }

  private tickFinish(dt: number): void {
    const session = this.session;
    if (!session) return;
    if (this.state === 'finish' && (this.input.take('pause') || this.input.take('blur'))) {
      this.pause();
      return;
    }
    if (dt > 0) this.stepSim(dt, 'bot', true);
    if (session.state === 'crashed' && session.crashTimer > 1.5) {
      session.respawn();
      this.handleEvents(false);
    }
    const b = session.bike;
    this.drawRider(dt);
    if (dt > 0) this.rideFx(dt, b.vx, b.vz, b.slip);
    this.updateCamera(dt, b.vx, b.vy, b.vz);
    if (this.ghostModel) this.ghostModel.group.visible = false;
    this.audio.update(dt, this.state === 'finish' && !this.ragdoll.active ? this.ride : null);
    if (this.state === 'finish') {
      if (session.state !== 'crashed' && dt > 0) this.recording.add(this.simDt, this.pose);
      this.ui.hud(this.hudState, dt);
      this.finishTimer += dt;
      const skip = this.finishTimer > 0.8 && this.input.take('confirm');
      if ((this.finishTimer > 2.8 || skip) && this.results) {
        this.state = 'results';
        this.ui.hudShow(false);
        this.ui.results(this.results);
        if (this.results.newMedal) this.audio.play('medal');
        this.audio.setIntensity(0.5);
      }
    }
    this.input.clearActions();
  }

  private tickReplay(dt: number): void {
    if (this.input.take('pause') || this.input.take('confirm') || this.input.take('back')) {
      this.stopReplay();
      return;
    }
    this.input.clearActions();
    const total = this.recording.duration;
    this.replayT += dt;
    if (this.replayT > total + 1.2) {
      this.replayT = 0;
      this.rig?.snap();
      this.recording.sample(0, this.pose);
      this.replayPrev.set(this.pose.x, this.pose.y, this.pose.z);
    }
    const t = Math.min(this.replayT, total);
    this.recording.sample(t, this.pose);
    const p = this.pose;
    let vx = (p.x - this.replayPrev.x) / dt;
    let vy = (p.y - this.replayPrev.y) / dt;
    let vz = (p.z - this.replayPrev.z) / dt;
    if (Math.hypot(vx, vy, vz) > 60) {
      // A respawn cut in the recording.
      vx = vy = vz = 0;
      this.rig?.snap();
    }
    this.replayPrev.set(p.x, p.y, p.z);
    this.drawRider(dt);
    this.rideFx(dt, vx, vz, 0);
    this.updateCamera(dt, vx, vy, vz);
    this.audio.update(dt, this.replayT <= total ? this.ride : null);
    this.ui.replayTime(t, total);
  }

  private tickPaused(dt: number): void {
    if (this.input.take('pause')) {
      this.ui.back();
      return;
    }
    this.input.clearActions();
    this.audio.update(dt, null);
    // The world keeps breathing (wind, clouds) but nothing moves.
    this.rig?.update(0.0001, this.ragdoll.active ? this.camPose : this.pose, 0, 0, 0, this.clock, this.model?.headPos, this.model?.headDir, this.ragdoll.active ? undefined : this.model?.bodyMatrix);
  }
}
