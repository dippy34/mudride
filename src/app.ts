// Application shell: renderer, main loop, menu flow, course loading and ride lifecycle.
import '@fontsource/barlow-condensed/latin-600.css';
import '@fontsource/barlow-condensed/latin-700.css';
import '@fontsource/barlow-condensed/latin-800.css';
import '@fontsource/barlow-condensed/latin-800-italic.css';
import '@fontsource/inter/latin-400.css';
import '@fontsource/inter/latin-500.css';
import '@fontsource/inter/latin-600.css';
import '@fontsource/inter/latin-700.css';
import './ui/style.css';
import { PCFShadowMap, WebGLRenderer } from 'three';
import { audio } from './audio/audio';
import { bikeById } from './bike/specs';
import { Input } from './core/input';
import { settings } from './core/settings';
import { COURSES } from './courses';
import { saveGhost, loadGhost } from './game/ghost';
import { progress, type Medal } from './game/progress';
import { Ride, type RunResult } from './game/ride';
import { Showcase } from './game/showcase';
import { qualityPreset } from './render/quality';
import type { CourseDef, WeatherId } from './world/course';
import { buildWorld, type World } from './world/world';
import { h } from './ui/dom';
import { Hud } from './ui/hud';
import { Nav } from './ui/nav';
import { TouchControls } from './ui/touch';
import {
  DEFAULT_PAINT, controlsScreen, courseUnlocked, garageScreen, homeScreen, logo, pauseScreen, resultsScreen, selectScreen, settingsScreen, type Ctx,
} from './ui/screens';

type Mode = 'boot' | 'menu' | 'loading' | 'ride';

const TIPS = [
  'Release <b>Space</b> right at the lip of a jump for a <b>Perfect Pop</b>.',
  'Match your bike to the landing slope for a <b>Sweet Spot</b> bonus.',
  'Keys held at take-off must be pressed again in the air — a manual into a jump will not flip you by accident.',
  'Tap <b>W</b> in the air for a barspin, hold it for a no-hander.',
  'Press <b>R</b> to jump back onto the trail. In races it costs three seconds.',
  'Press <b>C</b> to cycle cameras — try the helmet cam on a fast run.',
  'Press <b>P</b> for photo mode: orbit, zoom and add focus blur.',
  'Combine tricks in one jump to build a combo multiplier.',
  'Your best run on every race becomes a ghost to chase.',
  'Pump the rollers: lean back on the way up, push down the backside.',
];

export class App {
  renderer!: WebGLRenderer;
  input = new Input();
  nav = new Nav(this.input);
  mode: Mode = 'boot';
  ui = h('div', { class: 'layer' });
  showcase: Showcase | null = null;
  ride: Ride | null = null;
  hud: Hud | null = null;
  touch: TouchControls;
  private screen: HTMLElement | null = null;
  private overlay: HTMLElement | null = null;
  private worlds = new Map<string, World>();
  private last = performance.now();
  private current: { def: CourseDef; weather: WeatherId } | null = null;
  private resultsOpen = false;
  private boot: HTMLElement;
  private bootBar: HTMLElement;
  private bootLabel: HTMLElement;
  private started = false;
  private sessionTasks: string[] = [];
  private sessionCoins = 0;
  thumbs: Record<string, string> = {};

  constructor() {
    this.bootBar = h('i');
    this.bootLabel = h('div', { class: 'boot-label' }, 'Loading');
    const tip = h('div', { class: 'boot-tip', html: TIPS[(Math.random() * TIPS.length) | 0] });
    this.boot = h('div', { id: 'boot' }, h('div', { class: 'boot-inner' }, logo(), h('div', { class: 'bar' }, this.bootBar), this.bootLabel, tip));
    document.body.append(this.boot);
    document.getElementById('app')!.append(this.ui);
    this.touch = new TouchControls(this.input, () => this.pause(true), () => this.ride?.respawn(true), () => this.input.pushEdge('camera'));
    document.body.append(this.touch.root);
    this.updateTouch();
    settings.onChange((_s, k) => this.onSetting(k));
  }

  private bootProgress(p: number, label: string) {
    this.bootBar.style.width = `${Math.round(p * 100)}%`;
    this.bootLabel.textContent = label;
  }

  async start() {
    try {
      this.renderer = new WebGLRenderer({ antialias: false, powerPreference: 'high-performance', stencil: false });
    } catch {
      this.fatal('WebGL 2 is not available. Please use a recent Chrome, Edge, Firefox or Safari with hardware acceleration enabled.');
      return;
    }
    const r = this.renderer;
    r.shadowMap.enabled = true;
    r.shadowMap.type = PCFShadowMap;
    this.applyPixelRatio();
    r.setSize(innerWidth, innerHeight);
    document.getElementById('app')!.prepend(r.domElement);
    addEventListener('resize', () => this.resize());
    document.addEventListener('visibilitychange', () => { if (document.hidden && this.mode === 'ride' && !this.resultsOpen) this.pause(true); });
    const unlock = () => {
      audio.unlock();
      if (!this.started) { this.started = true; audio.setMusic(this.mode === 'ride' ? (this.current?.def.music ?? 'chill') : 'menu'); }
    };
    addEventListener('pointerdown', unlock);
    addEventListener('keydown', unlock);
    await this.loadThumbs();
    await this.buildShowcase((p, l) => this.bootProgress(p, l));
    this.bootProgress(1, 'Ready');
    requestAnimationFrame(this.loop);
    setTimeout(() => this.boot.classList.add('done'), 150);
    setTimeout(() => this.boot.remove(), 900);
    this.go('home');
  }

  private async loadThumbs() {
    // optional pre-rendered card images (thumbs/<id>.jpg); missing files fall back to SVG art
    await Promise.all(COURSES.map((c) => new Promise<void>((res) => {
      const img = new Image();
      const url = `thumbs/${c.id}.jpg`;
      img.onload = () => { this.thumbs[c.id] = url; res(); };
      img.onerror = () => res();
      img.src = url;
      setTimeout(res, 2500);
    })));
  }

  private fatal(msg: string) {
    this.boot.innerHTML = '';
    this.boot.append(h('div', { class: 'boot-inner' }, logo(), h('p', { class: 'boot-tip' }, msg)));
  }

  private applyPixelRatio() {
    const q = qualityPreset(settings.data.quality);
    this.renderer.setPixelRatio(Math.max(0.5, q.pixelRatio * settings.data.renderScale));
  }

  private resize() {
    const w = innerWidth, hh = innerHeight;
    this.renderer.setSize(w, hh);
    this.showcase?.resize(w, hh);
    this.ride?.resize(w, hh);
  }

  private onSetting(k: string | null) {
    if (k === 'renderScale' || k === 'quality' || k === null) { this.applyPixelRatio(); this.resize(); }
    if (k === 'touchControls' || k === null) this.updateTouch();
    if (this.ride) {
      const s = settings.data;
      this.ride.rig.fovBase = s.fov;
      this.ride.rig.shakeScale = s.cameraShake;
      this.ride.rig.mode = s.camera;
      this.ride.assist = s.assist;
    }
  }

  private updateTouch() {
    const s = settings.data.touchControls;
    const touchDevice = matchMedia('(pointer: coarse)').matches || navigator.maxTouchPoints > 0 && settings.isMobile;
    const on = this.mode === 'ride' && !this.resultsOpen && (s === 'on' || (s === 'auto' && touchDevice));
    this.touch.show(on);
  }

  // ------------------------------------------------------------------------------------------
  private async getWorld(def: CourseDef, prog: (p: number, l: string) => void) {
    let w = this.worlds.get(def.id);
    if (!w) {
      w = await buildWorld(def, prog);
      if (this.worlds.size >= 2) this.worlds.delete(this.worlds.keys().next().value as string);
      this.worlds.set(def.id, w);
    }
    return w;
  }

  private async buildShowcase(prog: (p: number, l: string) => void) {
    const def = COURSES.find((c) => c.id === progress.d.lastCourse && courseUnlocked(c)) ?? COURSES[0];
    const world = await this.getWorld(def, (p, l) => prog(p * 0.8, l));
    prog(0.85, 'Growing forests');
    await new Promise((r) => setTimeout(r, 0));
    const spec = bikeById(progress.d.bike);
    const paint = progress.paintFor(spec.id, DEFAULT_PAINT[spec.id] ?? DEFAULT_PAINT.trail);
    const weather: WeatherId = def.weathers?.includes('golden') ? 'golden' : def.weather;
    this.showcase = new Showcase(this.renderer, world, qualityPreset(settings.data.quality), weather, spec, paint.frame, paint.accent, progress.d.outfit);
    prog(0.92, 'Compiling shaders');
    await this.compile(this.showcase.view.scene, this.showcase.camera);
  }

  private async compile(scene: import('three').Scene, cam: import('three').Camera) {
    const r = this.renderer as WebGLRenderer & { compileAsync?: (s: unknown, c: unknown) => Promise<unknown> };
    try {
      if (r.compileAsync) await Promise.race([r.compileAsync(scene, cam), new Promise((res) => setTimeout(res, 8000))]);
      else r.compile(scene, cam);
    } catch { /* compile errors surface on first render */ }
  }

  // ------------------------------------------------------------------------------------------
  private ctx(): Ctx {
    return {
      courses: COURSES,
      thumbs: this.thumbs,
      go: (s) => this.go(s),
      ride: (def, weather) => this.startCourse(def, weather),
      previewBike: (spec) => {
        const paint = progress.paintFor(spec.id, DEFAULT_PAINT[spec.id] ?? DEFAULT_PAINT.trail);
        this.showcase?.setBike(spec, paint.frame, paint.accent);
      },
      previewOutfit: () => this.showcase?.setOutfit(progress.d.outfit),
      orbit: (d) => { if (this.showcase) this.showcase.orbit += d; },
    };
  }

  private setScreen(root: HTMLElement | null, first: HTMLElement | null, onBack: (() => void) | null) {
    const old = this.screen;
    if (old) { old.classList.remove('show'); setTimeout(() => old.remove(), 380); }
    this.screen = root;
    if (root) {
      this.ui.append(root);
      requestAnimationFrame(() => root.classList.add('show'));
    }
    this.nav.setRoot(root, onBack, first);
  }

  private setOverlay(root: HTMLElement | null, first: HTMLElement | null, onBack: (() => void) | null) {
    const old = this.overlay;
    if (old) { old.classList.remove('show'); setTimeout(() => old.remove(), 380); }
    this.overlay = root;
    if (root) {
      this.ui.append(root);
      requestAnimationFrame(() => root.classList.add('show'));
      this.nav.setRoot(root, onBack, first);
    } else this.nav.setRoot(null);
  }

  async go(s: 'home' | 'select' | 'garage' | 'settings' | 'controls', initial?: string): Promise<void> {
    if (this.mode === 'ride' || !this.showcase) {
      await this.leaveRide();
      return this.go(s, initial);
    }
    this.mode = 'menu';
    this.input.menuMode = true;
    const ctx = this.ctx();
    this.showcase.setView(s === 'garage' ? 'garage' : s === 'select' ? 'select' : 'home');
    if (s !== 'garage') ctx.previewBike(bikeById(progress.d.bike));
    if (this.started) audio.setMusic('menu');
    switch (s) {
      case 'home': { const root = homeScreen(ctx); this.setScreen(root, root.querySelector('[data-nav]'), null); break; }
      case 'select': { const { root, first } = selectScreen(ctx, initial ?? this.current?.def.id ?? progress.d.lastCourse); this.setScreen(root, first, () => this.go('home')); break; }
      case 'garage': { const { root, first } = garageScreen(ctx); this.setScreen(root, first, () => this.go('home')); break; }
      case 'settings': { const { root, first } = settingsScreen(() => this.go('home')); this.setScreen(root, first, () => this.go('home')); break; }
      case 'controls': { const { root, first } = controlsScreen(() => this.go('home')); this.setScreen(root, first, () => this.go('home')); break; }
    }
  }

  // ------------------------------------------------------------------------------------------
  async startCourse(def: CourseDef, weather: WeatherId) {
    if (this.mode === 'loading') return;
    this.mode = 'loading';
    this.current = { def, weather };
    progress.d.lastCourse = def.id;
    progress.save();
    // loading screen
    const bar = h('i');
    const label = h('div', { class: 'boot-label' }, 'Loading');
    const load = h('div', { class: 'screen show', style: 'background:radial-gradient(1200px 700px at 30% 20%, #1c2a22 0%, #0b100e 60%);align-items:center;justify-content:center;z-index:20' },
      h('div', { class: 'boot-inner' }, h('div', { class: 'h-s' }, def.subtitle), h('div', { class: 'h-xl', style: 'font-size:clamp(48px,7vw,96px)' }, def.name),
        h('div', { class: 'bar' }, bar), label, h('div', { class: 'boot-tip', html: TIPS[(Math.random() * TIPS.length) | 0] })));
    this.setOverlay(null, null, null);
    this.setScreen(null, null, null);
    this.ui.append(load);
    const prog = (p: number, l: string) => { bar.style.width = `${Math.round(p * 100)}%`; label.textContent = l; };
    await new Promise((r) => setTimeout(r, 60));
    this.disposeRide();
    this.showcase?.dispose();
    this.showcase = null;
    const world = await this.getWorld(def, (p, l) => prog(p * 0.75, l));
    prog(0.8, 'Planting trees');
    await new Promise((r) => setTimeout(r, 0));
    const spec = bikeById(progress.d.bike);
    const paint = progress.paintFor(spec.id, DEFAULT_PAINT[spec.id] ?? DEFAULT_PAINT.trail);
    const ghost = def.kind === 'race' ? loadGhost(def.id) : null;
    const ride = new Ride(this.renderer, {
      course: def, world, bike: spec, frame: paint.frame, accent: paint.accent, outfit: progress.d.outfit, weather,
      quality: qualityPreset(settings.data.quality), ghost: ghost && ghost.bike === spec.id ? ghost : ghost,
    }, this.input);
    prog(0.9, 'Compiling shaders');
    await this.compile(ride.view.scene, ride.camera);
    this.ride = ride;
    this.hud = new Hud(ride);
    this.hud.onPause = () => this.pause(true);
    this.ui.append(this.hud.root);
    this.sessionTasks = [];
    this.sessionCoins = 0;
    ride.events.on('finish', (res) => this.onFinish(res));
    ride.events.on('task', (t) => this.onTask(t.id));
    this.mode = 'ride';
    this.input.menuMode = false;
    this.input.clearEdges();
    this.resultsOpen = false;
    this.updateTouch();
    load.classList.remove('show');
    setTimeout(() => load.remove(), 400);
    progress.course(def.id).runs++;
    progress.save();
    if (this.started) audio.setMusic(def.music ?? 'chill');
  }

  private onTask(id: string) {
    const def = this.current!.def;
    const rec = progress.course(def.id);
    if (rec.tasks.includes(id)) return;
    rec.tasks.push(id);
    this.sessionTasks.push(id);
    const per = Math.round((def.reward ?? 60) / Math.max(1, def.tasks?.length ?? 1));
    progress.d.coins += per;
    this.sessionCoins += per;
    progress.save();
  }

  private onFinish(res: RunResult) {
    const def = this.current!.def;
    const rec = progress.course(def.id);
    const race = def.kind === 'race' && res.finished;
    let medal: Medal | null = null;
    if (race && def.medals) medal = res.time <= def.medals.gold ? 'gold' : res.time <= def.medals.silver ? 'silver' : res.time <= def.medals.bronze ? 'bronze' : null;
    const rank = (m?: Medal | null) => (m === 'gold' ? 3 : m === 'silver' ? 2 : m === 'bronze' ? 1 : 0);
    const medalBonus = [0, 15, 25, 40];
    let coins = res.coins;
    if (rank(medal) > rank(rec.medal)) { coins += medalBonus[rank(medal)] - medalBonus[rank(rec.medal)]; rec.medal = medal!; }
    const prevBest = race ? rec.time ?? null : rec.score ?? null;
    const newBest = race ? (rec.time == null || res.time < rec.time) : res.score > (rec.score ?? 0);
    if (race && newBest) {
      rec.time = res.time;
      if (res.recording) {
        const paint = progress.paintFor(progress.d.bike, DEFAULT_PAINT[progress.d.bike] ?? DEFAULT_PAINT.trail);
        saveGhost({ course: def.id, bike: progress.d.bike, frame: paint.frame, accent: paint.accent, jersey: progress.d.outfit.jersey, time: res.time, data: res.recording });
      }
    }
    if (res.score > (rec.score ?? 0)) rec.score = res.score;
    rec.bestCombo = Math.max(rec.bestCombo ?? 0, res.bestCombo);
    progress.d.coins += coins;
    progress.d.totalTricks += res.tricks;
    progress.save();
    this.resultsOpen = true;
    this.updateTouch();
    this.input.menuMode = true;
    const idx = COURSES.indexOf(def);
    const next = COURSES.slice(idx + 1).find((c) => courseUnlocked(c));
    const { root, first } = resultsScreen({ res, def, medal, newBest: newBest && (prevBest != null || race), prevBest: race ? prevBest : null, newTasks: this.sessionTasks, coinsEarned: coins + this.sessionCoins, hasNext: !!next }, {
      onRetry: () => this.restart(),
      onNext: () => { if (next) this.startCourse(next, next.weather); },
      onMenu: () => this.go('select', def.id),
    });
    this.setOverlay(root, first, () => this.go('select', def.id));
  }

  private restart() {
    if (!this.ride) return;
    this.setOverlay(null, null, null);
    this.resultsOpen = false;
    this.ride.restart();
    this.ride.setPaused(false);
    this.sessionTasks = [];
    this.sessionCoins = 0;
    progress.course(this.current!.def.id).runs++;
    progress.save();
    this.input.menuMode = false;
    this.input.clearEdges();
    this.updateTouch();
  }

  pause(on: boolean) {
    const ride = this.ride;
    if (!ride || this.resultsOpen || this.mode !== 'ride') return;
    if (on === ride.paused) return;
    ride.setPaused(on);
    this.input.menuMode = on;
    this.updateTouch();
    if (!on) { this.setOverlay(null, null, null); this.input.clearEdges(); return; }
    const def = ride.def;
    const free = !ride.hasFinish;
    const show = () => {
      const { root, first } = pauseScreen({
        title: def.name,
        onResume: () => this.pause(false),
        onRestart: () => this.restart(),
        onSettings: () => { const s = settingsScreen(show); this.setOverlay(s.root, s.first, show); s.root.style.zIndex = '15'; },
        onControls: () => { const s = controlsScreen(show); this.setOverlay(s.root, s.first, show); },
        onQuit: () => this.go('select', def.id),
        onEndFree: free ? () => { ride.setPaused(false); this.onFinish(ride.freeRideResult()); ride.setPaused(true); } : undefined,
      });
      this.setOverlay(root, first, () => this.pause(false));
    };
    show();
  }

  private disposeRide() {
    this.hud?.dispose();
    this.hud = null;
    this.ride?.dispose();
    this.ride = null;
  }

  private async leaveRide() {
    this.setOverlay(null, null, null);
    this.resultsOpen = false;
    this.disposeRide();
    this.mode = 'loading';
    this.updateTouch();
    const cover = h('div', { class: 'screen show', style: 'background:#0b100e;z-index:20;align-items:center;justify-content:center' }, h('div', { class: 'boot-label' }, 'Loading'));
    this.ui.append(cover);
    await new Promise((r) => setTimeout(r, 30));
    if (!this.showcase) await this.buildShowcase(() => {});
    this.mode = 'menu';
    cover.classList.remove('show');
    setTimeout(() => cover.remove(), 400);
  }

  // ------------------------------------------------------------------------------------------
  private loop = (now: number) => {
    requestAnimationFrame(this.loop);
    const dt = Math.min(0.1, Math.max(0, (now - this.last) / 1000));
    this.last = now;
    this.input.update(dt);
    try {
      if (this.mode === 'ride' && this.ride) {
        const ride = this.ride;
        if (ride.paused) { this.nav.update(); return; }
        if (this.resultsOpen) this.nav.update();
        else if (this.input.consume('pause')) { this.pause(true); return; }
        ride.update(dt);
        this.hud?.update(dt);
        ride.render(dt);
      } else if (this.mode === 'menu' && this.showcase) {
        this.nav.update();
        this.showcase.update(dt);
        this.showcase.render(dt);
      } else if (this.showcase && this.mode !== 'loading') {
        this.showcase.update(dt);
        this.showcase.render(dt);
      }
    } catch (e) {
      console.error(e);
    }
  };
}
