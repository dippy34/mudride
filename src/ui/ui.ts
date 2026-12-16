// DOM user interface: menus, garage, settings, HUD, results and touch controls. The game owns the
// state; this module only draws it and reports what the player picked.
import './style.css';
import { clamp, formatTime } from '../core/math';
import { Input, readPads } from '../game/input';
import { MEDAL_NAMES, Settings, Store, medalTimes } from '../game/save';
import { BIKES, BikeSpec } from '../sim/bikes';
import { LEVELS, LevelDef } from '../sim/levels';
import { RunMode } from '../sim/session';

export type Screen = 'none' | 'title' | 'levels' | 'garage' | 'settings' | 'help' | 'loading' | 'pause' | 'results';

export interface KitSwatch {
  name: string;
  jersey: number;
  helmet: number;
}

export interface UiCallbacks {
  play(level: LevelDef, mode: RunMode): void;
  previewBike(id: string): void;
  buyBike(id: string): boolean;
  selectBike(id: string): void;
  setKit(index: number): void;
  settingsChanged(key: keyof Settings): void;
  resume(): void;
  restart(): void;
  quit(): void;
  replay(): void;
  stopReplay(): void;
  next(): void;
  resetProgress(): void;
  screenChanged(screen: Screen, prev: Screen): void;
  sound(name: string): void;
  /** Pace rider's time for a level, or 0 while unknown. */
  paceFor(levelId: string): number;
  daily(): LevelDef;
  kits(): KitSwatch[];
}

export interface HudState {
  /** True while the rider is too fast for what comes next. */
  brake: boolean;
  time: number;
  /** m/s */
  speed: number;
  progress: number;
  /** Ghost progress 0..1, or -1 when there is none. */
  ghost: number;
  cp: number;
  cpTotal: number;
  score: number;
  multiplier: number;
  pending: number;
  timed: boolean;
}

export interface ResultsData {
  level: LevelDef;
  mode: RunMode;
  time: number;
  /** Previous best (0 = first finish). */
  best: number;
  pb: boolean;
  medal: number;
  newMedal: boolean;
  pace: number;
  score: number;
  crashes: number;
  topSpeed: number;
  air: number;
  earn: { label: string; amount: number }[];
  total: number;
  unlocked: string[];
  next: LevelDef | null;
  /** How each built feature went, in riding order (empty on a trail without any). */
  features: { label: string; size: string; grade: string | null }[];
}

const TIPS = [
  'Squeeze Space as you roll up to a jump and let go right on the lip. A longer squeeze means a bigger pop.',
  'Every take-off has a painted edge and every landing has green flags. Come down between the flags, on the downslope, and you keep your speed.',
  'Not sure you have the speed? Tables forgive coming up short. Gaps do not.',
  'Level the bike before the wheels touch: nose a little down for a downslope, flat for flat ground.',
  'Weight back on the ground lifts the front wheel. Carry it across a set of rollers instead of bouncing through them.',
  'Push your weight forward down the back of a roller and the bike picks up free speed.',
  'A trick only counts once hands and feet are back on the bike. Let go early.',
  'Clean landings in a row build the flow multiplier. A heavy one or a crash knocks it back.',
  'Brake in a straight line before the corner, then let the berm carry you round.',
  'Side-on view is the easy way to learn jump timing. The bar camera is the one for feeling the speed.',
  'Medals come from the pace rider. Chase the ghost to find the fast line.',
  'The hardtail is quick on the pedals but unforgiving. More travel forgives bigger mistakes.',
];

function h(html: string): HTMLElement {
  const t = document.createElement('template');
  t.innerHTML = html.trim();
  return t.content.firstElementChild as HTMLElement;
}

function num(n: number): string {
  return Math.round(n).toLocaleString('en-US');
}

function hex(c: number): string {
  return '#' + c.toString(16).padStart(6, '0');
}

function pips(n: number): string {
  let s = '<span class="pips">';
  for (let i = 1; i <= 5; i++) s += `<i class="${i <= n ? 'on' : ''}"></i>`;
  return s + '</span>';
}

function esc(s: string): string {
  return s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] as string);
}

const TONES: Record<string, string> = { alpine: '#4fb477', autumn: '#f2a23a', desert: '#e0683c', rainforest: '#3f8f7b', snow: '#8fd3ff', night: '#7d7cf0' };

type OptValue = string | boolean;
type Opt =
  | { k: keyof Settings; label: string; hint?: string; type: 'seg'; values: { v: OptValue; label: string }[] }
  | { k: keyof Settings; label: string; hint?: string; type: 'range'; min: number; max: number; step: number; fmt: (v: number) => string };

const pct = (v: number): string => `${Math.round(v * 100)}%`;
const ONOFF = [
  { v: true, label: 'On' },
  { v: false, label: 'Off' },
];

const OPTIONS: Opt[] = [
  {
    k: 'quality',
    label: 'Graphics',
    hint: 'Auto picks a level for your device and adapts. Vegetation density updates on the next trail load.',
    type: 'seg',
    values: [
      { v: 'auto', label: 'Auto' },
      { v: 'low', label: 'Low' },
      { v: 'medium', label: 'Medium' },
      { v: 'high', label: 'High' },
      { v: 'ultra', label: 'Ultra' },
    ],
  },
  { k: 'master', label: 'Master volume', type: 'range', min: 0, max: 1, step: 0.05, fmt: pct },
  { k: 'music', label: 'Music', type: 'range', min: 0, max: 1, step: 0.05, fmt: pct },
  { k: 'sfx', label: 'Effects', type: 'range', min: 0, max: 1, step: 0.05, fmt: pct },
  {
    k: 'camera',
    label: 'Camera',
    hint: 'Press C while riding to switch.',
    type: 'seg',
    values: [
      { v: 'chase', label: 'Behind' },
      { v: 'right', label: 'Right' },
      { v: 'left', label: 'Left' },
      { v: 'side', label: 'Side' },
      { v: 'first', label: 'Helmet' },
      { v: 'bar', label: 'Bars' },
    ],
  },
  { k: 'cue', label: 'Brake cue', hint: 'Warns when you are carrying too much speed for the corner ahead.', type: 'seg', values: ONOFF },
  { k: 'fov', label: 'Field of view', type: 'range', min: 60, max: 95, step: 1, fmt: (v) => `${Math.round(v)}°` },
  { k: 'steerSens', label: 'Steering sensitivity', hint: 'How quickly a held key or a small stick movement turns the bars.', type: 'range', min: 0.6, max: 1.6, step: 0.05, fmt: (v) => `${Math.round(v * 100)}%` },
  { k: 'ghost', label: 'Ghost rider', hint: 'Your best run, or the pace rider until you set one.', type: 'seg', values: ONOFF },
  { k: 'shake', label: 'Camera shake', type: 'seg', values: ONOFF },
  { k: 'blur', label: 'Speed blur', type: 'seg', values: ONOFF },
  {
    k: 'mph',
    label: 'Speed units',
    type: 'seg',
    values: [
      { v: false, label: 'km/h' },
      { v: true, label: 'mph' },
    ],
  },
  { k: 'autoPedal', label: 'Auto pedal', hint: 'Touch controls: pedal whenever the brake is not held.', type: 'seg', values: ONOFF },
];

const HELP_KEYS: [string, string][] = [
  ['Pedal', '<span class="kbd">W</span>'],
  ['Brake · keep holding at a stop to roll backwards', '<span class="kbd">S</span>'],
  ['Steer', '<span class="kbd">A</span> <span class="kbd">D</span>'],
  ['Load the bike · let go on the lip to pop', '<span class="kbd">Space</span>'],
  ['Weight back · front wheel up', '<span class="kbd">↓</span>'],
  ['Weight forward · rear wheel up, pump a downslope', '<span class="kbd">↑</span>'],
  ['Back to just before the last feature', '<span class="kbd">R</span>'],
  ['Restart the run', '<span class="kbd">T</span>'],
  ['Change the view', '<span class="kbd">C</span>'],
  ['Pause', '<span class="kbd">Esc</span> <span class="kbd">P</span>'],
  ['Hide the HUD', '<span class="kbd">H</span>'],
  ['Mute', '<span class="kbd">M</span>'],
];

const HELP_AIR: [string, string][] = [
  ['Tip the nose up / down · flips', '<span class="kbd">↓</span> <span class="kbd">↑</span>'],
  ['Spin left / right', '<span class="kbd">←</span> <span class="kbd">→</span>'],
  ['Whip the back end out', '<span class="kbd">A</span> <span class="kbd">D</span>'],
  ['Hands off · a quick tap spins the bars', '<span class="kbd">W</span>'],
  ['Stretch out behind the bike', '<span class="kbd">S</span>'],
  ['Pick a trick directly', '<span class="kbd">1</span>–<span class="kbd">5</span>'],
];

const HELP_PAD: [string, string][] = [
  ['Pedal / brake', 'RT / LT'],
  ['Steer · tricks in the air', 'Left stick'],
  ['Weight · flips and spins in the air', 'Right stick'],
  ['Load the bike · pop', 'A'],
  ['Tailwhip / feet off', 'X / B'],
  ['Back to just before the last feature', 'Y'],
  ['Change the view', 'RB'],
  ['Restart the run', 'Back / View'],
  ['Pause', 'Start / Menu'],
];

const HELP_TOUCH: [string, string][] = [
  ['Steer · push up to pedal, pull down to brake', 'Left pad'],
  ['In the air: whip, hands off, stretch out', 'Left pad'],
  ['Weight · flips and spins in the air', 'Right pad'],
  ['Load the bike · pop', 'JUMP, hold and release'],
  ['Back to just before the last feature', 'RESET'],
  ['The bike pedals by itself until you brake', 'Auto pedal, in Settings'],
];

export class UI {
  screen: Screen = 'none';
  /** Level highlighted on the trail select screen. */
  levelId = LEVELS[0].id;
  /** Bike highlighted in the garage. */
  bikeId = BIKES[0].id;

  private root: HTMLElement;
  private screens = new Map<Screen, HTMLElement>();
  private returnTo: Screen = 'title';
  private hudEl: HTMLElement;
  private touchEl: HTMLElement;
  private tapEl: HTMLElement;
  private toastEl: HTMLElement;
  private fadeEl: HTMLElement;
  private toastTimer = 0;
  private q: Record<string, HTMLElement> = {};
  private last: Record<string, string> = {};
  private deltaTimer = 0;
  private feedItems: { el: HTMLElement; until: number }[] = [];
  private flashTimer = 0;
  private padPrev: boolean[] = [];
  private padRepeat = 0;
  private resetArmed = false;
  private hudHidden = false;
  private now = 0;

  constructor(
    private store: Store,
    private input: Input,
    private cb: UiCallbacks,
  ) {
    this.root = document.getElementById('ui') as HTMLElement;
    this.root.innerHTML = '';
    this.hudEl = this.buildHud();
    this.touchEl = this.buildTouch();
    this.tapEl = h('<div class="tapcatch"></div>');
    this.tapEl.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      this.input.push('confirm');
    });
    this.root.append(this.hudEl, this.tapEl, this.touchEl);
    for (const s of ['title', 'levels', 'garage', 'settings', 'help', 'loading', 'pause', 'results'] as Screen[]) {
      const el = this.buildScreen(s);
      this.screens.set(s, el);
      this.root.append(el);
    }
    this.toastEl = h('<div class="toast"></div>');
    this.fadeEl = h('<div class="fade"></div>');
    this.root.append(this.toastEl, this.fadeEl);

    this.root.addEventListener('click', (e) => this.onClick(e));
    this.root.addEventListener('pointerover', (e) => {
      const t = (e.target as HTMLElement).closest('button');
      if (t && !t.dataset.hovered) {
        t.dataset.hovered = '1';
        this.cb.sound('hover');
      }
    });
    this.root.addEventListener('pointerout', (e) => {
      const t = (e.target as HTMLElement).closest('button');
      if (t) delete t.dataset.hovered;
    });
    window.addEventListener('keydown', (e) => this.onKey(e));
    window.addEventListener(
      'touchstart',
      () => {
        this.input.device = 'touch';
      },
      { passive: true },
    );
  }

  // --- Construction -----------------------------------------------------------------------------

  private buildScreen(s: Screen): HTMLElement {
    switch (s) {
      case 'title':
        return h(`
<div class="screen title shade-l" data-s="title">
  <div class="wallet"></div>
  <div class="logo h">Loam<i>line</i></div>
  <div class="tagline">Freeride mountain biking on six mountains. Load the bike, pop the lip, land it clean, then do it with style.</div>
  <div class="menu">
    <button class="btn primary" data-act="go:levels" data-focus><span>Ride</span></button>
    <button class="btn" data-act="daily"><span>Daily line</span></button>
    <button class="btn" data-act="go:garage"><span>Garage</span></button>
    <button class="btn" data-act="go:settings"><span>Settings</span></button>
    <button class="btn" data-act="go:help"><span>How to ride</span></button>
  </div>
  <div class="foot">Keyboard, gamepad or touch · <span class="kbd">M</span> mutes · progress is saved in this browser</div>
</div>`);
      case 'levels':
        return h(`
<div class="screen page shade-full" data-s="levels">
  <header><h1 class="h">Pick a line</h1><div class="sub"></div><button class="btn small back" data-act="back"><span>Back</span></button></header>
  <div class="levels-body"><div class="cards scroll"></div><div class="detail panel scroll"></div></div>
</div>`);
      case 'garage':
        return h(`
<div class="screen page shade-sides" data-s="garage">
  <header><h1 class="h">Garage</h1><div class="sub"></div><button class="btn small back" data-act="back"><span>Back</span></button></header>
  <div class="garage-body"><div class="bikes scroll"></div><div class="spacer"></div><div class="detail panel scroll"></div></div>
</div>`);
      case 'settings':
        return h(`
<div class="screen page shade-full" data-s="settings">
  <header><h1 class="h">Settings</h1><div class="sub"></div><button class="btn small back" data-act="back"><span>Back</span></button></header>
  <div class="narrow panel scroll"></div>
</div>`);
      case 'help': {
        const grid = (rows: [string, string][]): string => `<div class="help-grid">${rows.map(([x, y]) => `<div><span>${x}</span><span>${y}</span></div>`).join('')}</div>`;
        const head = (t: string): string => `<div class="h help-h">${t}</div>`;
        const keys = head('On the ground') + grid(HELP_KEYS) + head('In the air') + grid(HELP_AIR);
        const pad = head('Gamepad') + grid(HELP_PAD);
        const touch = head('Touch') + grid(HELP_TOUCH);
        // Lead with the controls of the device in hand.
        const coarse = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
        const sections = coarse ? touch + pad + keys : keys + pad + touch;
        return h(`
<div class="screen page shade-full" data-s="help">
  <header><h1 class="h">How to ride</h1><div class="sub"></div><button class="btn small back" data-act="back" data-focus><span>Back</span></button></header>
  <div class="narrow panel scroll">
    <p class="help-lead">Roll in, squeeze the bike into the take-off, let go on the lip, and bring both wheels down together between the green flags. Everything else is style.</p>
    ${sections}
    ${head('Trail wisdom')}
    <ul class="tips">${TIPS.slice(0, 8).map((t) => `<li>${t}</li>`).join('')}</ul>
  </div>
</div>`);
      }
      case 'loading':
        return h(`
<div class="screen loading" data-s="loading">
  <div class="stage" data-q="loadRegion"></div>
  <h1 class="h" data-q="loadName">Loamline</h1>
  <div class="loadbar"><i data-q="loadBar"></i></div>
  <div class="stage" data-q="loadStage">Waking up the mountain</div>
  <div class="tip" data-q="loadTip"></div>
</div>`);
      case 'pause':
        return h(`
<div class="screen center shade-full" data-s="pause">
  <div class="dialog panel">
    <h1 class="h">Paused</h1>
    <div class="menu">
      <button class="btn primary" data-act="resume" data-focus><span>Resume</span></button>
      <button class="btn" data-act="restart"><span>Restart run</span></button>
      <button class="btn" data-act="go:settings"><span>Settings</span></button>
      <button class="btn" data-act="go:help"><span>How to ride</span></button>
      <button class="btn" data-act="quit"><span>Back to the lodge</span></button>
    </div>
  </div>
</div>`);
      default:
        return h(`<div class="screen center shade-full" data-s="results"><div class="dialog results panel scroll"></div></div>`);
    }
  }

  private buildHud(): HTMLElement {
    const el = h(`
<div class="hud">
  <div class="tl"><div class="timer h" data-q="timer">0:00.00</div><div class="delta" data-q="delta"></div><div class="cp" data-q="cp"></div></div>
  <div class="progress" data-q="progress"><div class="fill" data-q="fill"></div><div class="ghost" data-q="ghost"></div></div>
  <div class="bl"><div class="feed" data-q="feed"></div><div class="score h" data-q="score"></div></div>
  <div class="br"><div class="brakecue" data-q="brake"><i></i><i></i><i></i><b>BRAKE</b></div><div class="speed h" data-q="speed">0</div><div class="unit" data-q="unit">KM/H</div></div>
  <div class="flash" data-q="flash"><div class="big h" data-q="flashBig"></div><div class="sub" data-q="flashSub"></div></div>
  <div class="hint" data-q="hint"></div>
  <div class="intro" data-q="intro"></div>
  <div class="replaybar panel" data-q="replay"><span class="rec">● REPLAY</span><span data-q="replayTime"></span><button class="btn small" data-act="stopReplay"><span>Done</span></button></div>
</div>`);
    el.querySelectorAll<HTMLElement>('[data-q]').forEach((e) => (this.q[e.dataset.q as string] = e));
    return el;
  }

  private buildTouch(): HTMLElement {
    // Two thumb pads and a jump button. The left pad rides (up pedals, down brakes, sideways steers;
    // in the air it throws tricks); the right pad is the rider's weight (and pitch and spin in the air).
    const el = h(`
<div class="touch">
  <div class="tpad" data-pad="l"><i class="tp-n">▲<small data-t="pedal"> GO</small></i><i class="tp-s" data-t="brake">▼ BRAKE</i><i class="tp-w">◀</i><i class="tp-e">▶</i><b class="tknob"></b></div>
  <div class="tpad" data-pad="r"><i class="tp-n">FWD</i><i class="tp-s">BACK</i><i class="tp-w">⟲</i><i class="tp-e">⟳</i><b class="tknob"></b></div>
  <div class="tb big" data-t="jump">JUMP</div>
  <div class="tb sm" data-t="reset" style="right:3vmin;top:calc(3.6vmin + max(9vmin, 46px))">RESET</div>
  <div class="tb sm" data-t="pause" style="right:3vmin;top:2vmin">II</div>
</div>`);
    const touch = this.input.touch;
    el.querySelectorAll<HTMLElement>('.tpad').forEach((pad) => {
      const left = pad.dataset.pad === 'l';
      const knob = pad.querySelector('.tknob') as HTMLElement;
      let finger = -1;
      /** Thumb position to a -1..1 square around the middle of the pad (x right, y up); null lets go. */
      const move = (e: PointerEvent | null): void => {
        let x = 0;
        let y = 0;
        if (e) {
          const r = pad.getBoundingClientRect();
          const reach = r.width * 0.36;
          x = clamp((e.clientX - (r.left + r.width * 0.5)) / reach, -1, 1);
          y = clamp((r.top + r.height * 0.5 - e.clientY) / reach, -1, 1);
        }
        if (left) {
          touch.lx = x;
          touch.ly = y;
        } else {
          touch.rx = x;
          touch.ry = y;
        }
        knob.style.transform = `translate(${(x * 90).toFixed(1)}%, ${(-y * 90).toFixed(1)}%)`;
        pad.classList.toggle('down', e !== null);
      };
      pad.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        this.input.device = 'touch';
        finger = e.pointerId;
        try {
          pad.setPointerCapture(e.pointerId);
        } catch {
          /* not capturable */
        }
        move(e);
      });
      pad.addEventListener('pointermove', (e) => {
        if (e.pointerId === finger) move(e);
      });
      for (const ev of ['pointerup', 'pointercancel', 'lostpointercapture']) {
        pad.addEventListener(ev, (e) => {
          if ((e as PointerEvent).pointerId !== finger) return;
          finger = -1;
          move(null);
        });
      }
      pad.addEventListener('contextmenu', (e) => e.preventDefault());
    });
    el.querySelectorAll<HTMLElement>('.tb').forEach((b) => {
      const key = b.dataset.t as string;
      const set = (down: boolean): void => {
        b.classList.toggle('down', down);
        if (key === 'pause') {
          if (down) this.input.push('pause');
        } else if (key === 'reset') {
          if (down) this.input.push('respawn');
        } else {
          // The jump button also gets the rider back up after a crash, as the space bar does.
          touch.jump = down;
          if (down) this.input.push('confirm');
        }
      };
      b.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        this.input.device = 'touch';
        try {
          b.setPointerCapture(e.pointerId);
        } catch {
          /* not capturable */
        }
        set(true);
      });
      for (const ev of ['pointerup', 'pointercancel', 'lostpointercapture']) b.addEventListener(ev, () => set(false));
      b.addEventListener('contextmenu', (e) => e.preventDefault());
    });
    return el;
  }

  // --- Navigation -------------------------------------------------------------------------------

  show(s: Screen): void {
    const prev = this.screen;
    if (s === prev) {
      this.refresh();
      return;
    }
    if ((s === 'settings' || s === 'help') && (prev === 'title' || prev === 'pause')) this.returnTo = prev;
    if (s === 'levels' || s === 'garage') this.returnTo = 'title';
    this.screen = s;
    for (const [k, el] of this.screens) el.classList.toggle('on', k === s);
    this.resetArmed = false;
    this.refresh();
    if (s === 'none') {
      (document.activeElement as HTMLElement | null)?.blur?.();
    } else {
      const el = this.screens.get(s) as HTMLElement;
      const f =
        el.querySelector<HTMLElement>('[data-focus]') ??
        el.querySelector<HTMLElement>('button:not([disabled]):not(.back)') ??
        el.querySelector<HTMLElement>('button:not([disabled])');
      f?.focus({ preventScroll: true });
    }
    this.cb.screenChanged(s, prev);
  }

  /** One step back from the current screen. */
  back(): void {
    switch (this.screen) {
      case 'levels':
      case 'garage':
        this.cb.sound('back');
        this.show('title');
        break;
      case 'settings':
      case 'help':
        this.cb.sound('back');
        this.show(this.returnTo);
        break;
      case 'pause':
        this.cb.resume();
        break;
      default:
        break;
    }
  }

  refresh(): void {
    switch (this.screen) {
      case 'title':
        this.renderWallet();
        break;
      case 'levels':
        this.renderLevels();
        break;
      case 'garage':
        this.renderGarage();
        break;
      case 'settings':
        this.renderSettings();
        break;
      default:
        break;
    }
  }

  private onClick(e: MouseEvent): void {
    const t = (e.target as HTMLElement).closest<HTMLElement>('[data-act]');
    if (!t || (t as HTMLButtonElement).disabled) return;
    const act = t.dataset.act as string;
    const [verb, arg] = act.split(':');
    switch (verb) {
      case 'go':
        this.cb.sound('ui');
        this.show(arg as Screen);
        break;
      case 'back':
        this.back();
        break;
      case 'daily':
        this.cb.sound('ui');
        this.levelId = this.cb.daily().id;
        this.show('levels');
        break;
      case 'level':
        // Keys and pads move the pick with the focus, so pressing the picked trail means "ride it".
        if (this.levelId === arg && e.detail === 0) {
          const lv = this.levelDef(arg);
          if (this.unlocked(lv)) {
            this.cb.sound('ui');
            this.cb.play(lv, 'timetrial');
          } else {
            this.cb.sound('deny');
          }
          break;
        }
        if (this.levelId !== arg) this.cb.sound('ui');
        this.levelId = arg;
        this.renderLevels();
        this.toTop('levels');
        break;
      case 'play': {
        const lv = this.levelDef(this.levelId);
        if (!this.unlocked(lv)) {
          this.cb.sound('deny');
          break;
        }
        this.cb.sound('ui');
        this.cb.play(lv, arg as RunMode);
        break;
      }
      case 'bike':
        if (this.bikeId === arg && e.detail === 0) {
          // Pressed on the bike already shown: ride it if it is owned, otherwise step to the buy button.
          const d = this.store.data;
          if (d.bikes.includes(arg)) {
            if (d.bike !== arg) {
              this.cb.sound('ui');
              this.cb.selectBike(arg);
            }
            this.renderGarage();
          } else {
            const buy = (this.screens.get('garage') as HTMLElement).querySelector<HTMLElement>('.actions button:not([disabled])');
            if (buy) buy.focus({ preventScroll: true });
            else this.cb.sound('deny');
          }
          break;
        }
        if (this.bikeId !== arg) {
          this.cb.sound('ui');
          this.bikeId = arg;
          this.cb.previewBike(arg);
        }
        this.renderGarage();
        this.toTop('garage');
        break;
      case 'buy':
        if (this.cb.buyBike(this.bikeId)) {
          this.cb.sound('buy');
          this.toast(`${BIKES.find((b) => b.id === this.bikeId)?.name ?? 'Bike'} is yours`);
        } else {
          this.cb.sound('deny');
        }
        this.renderGarage();
        break;
      case 'use':
        this.cb.sound('ui');
        this.cb.selectBike(this.bikeId);
        this.renderGarage();
        break;
      case 'kit':
        this.cb.sound('ui');
        this.cb.setKit(parseInt(arg, 10));
        this.renderGarage();
        break;
      case 'set':
        this.applyOption(t);
        break;
      case 'reset':
        if (this.resetArmed) {
          this.cb.resetProgress();
          this.resetArmed = false;
          this.toast('Progress reset');
        } else {
          this.resetArmed = true;
          this.cb.sound('deny');
        }
        this.renderSettings();
        break;
      case 'resume':
        this.cb.resume();
        break;
      case 'restart':
        this.cb.sound('ui');
        this.cb.restart();
        break;
      case 'quit':
        this.cb.sound('back');
        this.cb.quit();
        break;
      case 'replay':
        this.cb.sound('ui');
        this.cb.replay();
        break;
      case 'stopReplay':
        (t as HTMLElement).blur();
        this.cb.stopReplay();
        break;
      case 'next':
        this.cb.sound('ui');
        this.cb.next();
        break;
      default:
        break;
    }
  }

  /** On a narrow screen the details sit above the list in one scrolling column: bring them into view after a pick. */
  private toTop(screen: 'levels' | 'garage'): void {
    const body = (this.screens.get(screen) as HTMLElement).querySelector<HTMLElement>('.levels-body, .garage-body');
    if (body && body.scrollTop > 0) body.scrollTo({ top: 0, behavior: 'smooth' });
  }

  private focusables(): HTMLElement[] {
    const el = this.screens.get(this.screen);
    if (!el) return [];
    return Array.from(el.querySelectorAll<HTMLElement>('button:not([disabled]), input')).filter((e) => e.offsetParent !== null);
  }

  private moveFocus(dx: number, dy: number): void {
    const els = this.focusables();
    if (!els.length) return;
    const cur = document.activeElement as HTMLElement | null;
    if (!cur || !els.includes(cur)) {
      els[0].focus();
      return;
    }
    const r = cur.getBoundingClientRect();
    const cx = r.left + r.width / 2;
    const cy = r.top + r.height / 2;
    let best: HTMLElement | null = null;
    let bestScore = Infinity;
    for (const e of els) {
      if (e === cur) continue;
      const b = e.getBoundingClientRect();
      const ex = b.left + b.width / 2 - cx;
      const ey = b.top + b.height / 2 - cy;
      const along = ex * dx + ey * dy;
      if (along < 4) continue;
      // Sideways distance is the gap between the two boxes, so a wide slider under a small button
      // counts as straight below it; the centres only break ties.
      const gap = dy !== 0 ? Math.max(0, b.left - r.right, r.left - b.right) : Math.max(0, b.top - r.bottom, r.top - b.bottom);
      const off = Math.abs(ex * dy) + Math.abs(ey * dx);
      const score = along + gap * 2.5 + off * 0.05;
      if (score < bestScore) {
        bestScore = score;
        best = e;
      }
    }
    if (best) {
      const screen = this.screens.get(this.screen) as HTMLElement;
      const from = cur.closest('.cards, .bikes');
      const list = best.closest('.cards, .bikes');
      if (list && !list.contains(cur)) {
        // Stepping into a list from outside lands on its picked entry, not on whichever is level with the button.
        best = list.querySelector<HTMLElement>('.sel') ?? best;
      } else if (from && !list && dx !== 0) {
        // Stepping sideways out of a list goes to what can be done with the pick.
        best = screen.querySelector<HTMLElement>('.detail .actions button:not([disabled])') ?? best;
      }
      best.focus();
      best.scrollIntoView({ block: 'nearest' });
      this.cb.sound('hover');
      this.pick(best);
    }
  }

  /** Moving onto a trail or a bike with keys or a pad picks it, so its details follow the focus. */
  private pick(el: HTMLElement): void {
    const [verb, arg] = (el.dataset.act ?? '').split(':');
    if (verb === 'level' && arg !== this.levelId) {
      this.levelId = arg;
      this.renderLevels();
    } else if (verb === 'bike' && arg !== this.bikeId) {
      this.bikeId = arg;
      this.cb.previewBike(arg);
      this.renderGarage();
    }
  }

  private onKey(e: KeyboardEvent): void {
    if (this.screen === 'none' || this.screen === 'loading') return;
    const range = (e.target as HTMLElement | null)?.tagName === 'INPUT';
    switch (e.code) {
      case 'ArrowDown':
        this.moveFocus(0, 1);
        e.preventDefault();
        break;
      case 'ArrowUp':
        this.moveFocus(0, -1);
        e.preventDefault();
        break;
      case 'ArrowLeft':
        if (!range) this.moveFocus(-1, 0);
        break;
      case 'ArrowRight':
        if (!range) this.moveFocus(1, 0);
        break;
      default:
        break;
    }
  }

  /** Gamepad menu navigation; call every frame. */
  pollPad(dt: number): void {
    if (this.screen === 'none' || this.screen === 'loading') return;
    const pads = readPads();
    for (const pad of pads) {
      if (!pad || !pad.connected || pad.mapping !== 'standard') continue;
      const b = (i: number): boolean => !!pad.buttons[i] && pad.buttons[i].pressed;
      const ax = pad.axes[0] ?? 0;
      const ay = pad.axes[1] ?? 0;
      const now = [b(12) || ay < -0.6, b(13) || ay > 0.6, b(14) || ax < -0.6, b(15) || ax > 0.6, b(0), b(1)];
      const held = now[0] || now[1] || now[2] || now[3];
      this.padRepeat = held ? this.padRepeat + dt : 0;
      const repeat = this.padRepeat > 0.42;
      if (repeat) this.padRepeat = 0.3;
      const edge = (i: number): boolean => now[i] && (!this.padPrev[i] || (i < 4 && repeat));
      if (edge(0)) this.moveFocus(0, -1);
      if (edge(1)) this.moveFocus(0, 1);
      if (edge(2)) this.moveFocus(-1, 0);
      if (edge(3)) this.moveFocus(1, 0);
      if (edge(4)) {
        const a = document.activeElement as HTMLElement | null;
        if (a && this.focusables().includes(a)) a.click();
      }
      if (edge(5)) this.back();
      this.padPrev = now;
      break;
    }
  }

  // --- Title ------------------------------------------------------------------------------------

  private walletHtml(): string {
    const d = this.store.data;
    return `<span class="chip rep">REP <b>${num(d.rep)}</b></span><span class="chip">TOKENS <b>${num(d.tokens)}</b></span>`;
  }

  private renderWallet(): void {
    const el = (this.screens.get('title') as HTMLElement).querySelector('.wallet') as HTMLElement;
    el.innerHTML = this.walletHtml();
  }

  // --- Levels -----------------------------------------------------------------------------------

  private levelDef(id: string): LevelDef {
    const daily = this.cb.daily();
    if (id === daily.id) return daily;
    return LEVELS.find((l) => l.id === id) ?? LEVELS[0];
  }

  unlocked(l: LevelDef): boolean {
    return this.store.data.rep >= l.unlock;
  }

  private renderLevels(): void {
    const root = this.screens.get('levels') as HTMLElement;
    const d = this.store.data;
    const daily = this.cb.daily();
    const all = [...LEVELS, daily];
    if (!all.some((l) => l.id === this.levelId)) this.levelId = all[0].id;
    (root.querySelector('.sub') as HTMLElement).innerHTML = this.walletHtml();
    const focused = (document.activeElement as HTMLElement | null)?.dataset?.act;
    const cards = root.querySelector('.cards') as HTMLElement;
    cards.innerHTML = all
      .map((l) => {
        const rec = d.levels[l.id];
        const open = this.unlocked(l);
        const best = rec && rec.best > 0 ? formatTime(rec.best) : '–:––.––';
        return `
<button class="card ${l.id === this.levelId ? 'sel' : ''} ${open ? '' : 'locked'}" data-act="level:${l.id}"${l.id === this.levelId && !open ? ' data-focus' : ''} style="--tone:${TONES[l.env.biome] ?? '#ff5a36'}">
  <div class="name h">${esc(l.name)}</div>
  <div class="region">${esc(l.region)}${l.id === daily.id ? ' · today only' : ''}</div>
  <div class="row">${pips(l.difficulty)}<span style="margin-left:auto">${open ? best : ''}</span>${open ? `<span class="medal m${rec ? rec.medal : 0}"></span>` : ''}</div>
  ${open ? '' : `<div class="lock">🔒 ${num(l.unlock)} rep</div>`}
</button>`;
      })
      .join('');
    if (focused && focused.startsWith('level:')) cards.querySelector<HTMLElement>(`[data-act="${focused}"]`)?.focus({ preventScroll: true });

    const l = this.levelDef(this.levelId);
    const rec = d.levels[l.id];
    const open = this.unlocked(l);
    const pace = this.cb.paceFor(l.id);
    let times = '';
    if (pace > 0) {
      const mt = medalTimes(pace);
      for (let m = 4; m >= 1; m--) {
        const got = rec && rec.medal >= m;
        times += `<span class="medal m${m}"></span><span>${MEDAL_NAMES[m]}</span><span class="t ${got ? 'got' : ''}">${formatTime(mt[m])}${got ? ' ✓' : ''}</span>`;
      }
    } else {
      times = `<span></span><span style="color:var(--faint)">Medal times are set by the pace rider on your first visit.</span><span></span>`;
    }
    const detail = root.querySelector('.detail') as HTMLElement;
    detail.innerHTML = `
<div style="color:var(--dim);font-weight:700;letter-spacing:.08em;text-transform:uppercase;font-size:.85em">${esc(l.region)} · ${pips(l.difficulty)}</div>
<h2 class="h">${esc(l.name)}</h2>
<p><b style="color:var(--ink)">${esc(l.tagline)}.</b> ${esc(l.description)}</p>
<div class="times">${times}</div>
<div style="display:flex;gap:1.4em;font-variant-numeric:tabular-nums">
  <div><small style="color:var(--faint)">YOUR BEST</small><br><b style="font-size:1.4em">${rec && rec.best > 0 ? formatTime(rec.best) : '—'}</b></div>
  <div><small style="color:var(--faint)">BEST TRICK SCORE</small><br><b style="font-size:1.4em">${rec && rec.bestTrick > 0 ? num(rec.bestTrick) : '—'}</b></div>
  <div><small style="color:var(--faint)">RUNS</small><br><b style="font-size:1.4em">${rec ? rec.runs : 0}</b></div>
</div>
${
  open
    ? `<div class="actions"><button class="btn primary" data-act="play:timetrial" data-focus><span>Race the clock</span></button><button class="btn" data-act="play:freeride"><span>Free ride</span></button></div>`
    : `<p>🔒 Opens at <b style="color:var(--accent2)">${num(l.unlock)} rep</b>. You have ${num(d.rep)}: every token you earn adds to your rep.</p>`
}`;
  }

  // --- Garage -----------------------------------------------------------------------------------

  private renderGarage(): void {
    const root = this.screens.get('garage') as HTMLElement;
    const d = this.store.data;
    (root.querySelector('.sub') as HTMLElement).innerHTML = this.walletHtml();
    const focused = (document.activeElement as HTMLElement | null)?.dataset?.act;
    const list = root.querySelector('.bikes') as HTMLElement;
    list.innerHTML = BIKES.map((b) => {
      const owned = d.bikes.includes(b.id);
      const cur = d.bike === b.id;
      return `
<button class="bike ${b.id === this.bikeId ? 'sel' : ''} ${cur ? 'cur' : ''}" data-act="bike:${b.id}"${b.id === this.bikeId ? ' data-focus' : ''}>
  <span class="sw" style="background:${hex(b.paint)}"></span><span class="nm h">${esc(b.name)}</span>
  <span class="st">${cur ? 'RIDING' : owned ? 'OWNED' : num(b.price)}</span><span class="kd">${esc(b.kind)}</span>
</button>`;
    }).join('');
    if (focused && focused.startsWith('bike:')) list.querySelector<HTMLElement>(`[data-act="${focused}"]`)?.focus({ preventScroll: true });

    const b = BIKES.find((x) => x.id === this.bikeId) ?? BIKES[0];
    const owned = d.bikes.includes(b.id);
    const cur = d.bike === b.id;
    const stat = (f: (s: BikeSpec) => number): number => {
      let lo = Infinity;
      let hi = -Infinity;
      for (const s of BIKES) {
        const v = f(s);
        lo = Math.min(lo, v);
        hi = Math.max(hi, v);
      }
      return hi > lo ? 0.22 + 0.78 * ((f(b) - lo) / (hi - lo)) : 0.6;
    };
    const rows: [string, number][] = [
      ['Speed', stat((s) => s.power / s.mass - s.dragArea * 6 - s.rolling * 2)],
      ['Handling', stat((s) => s.agility)],
      ['Air control', stat((s) => s.airControl + s.hop * 0.5)],
      ['Suspension', stat((s) => s.travelFront + s.travelRear)],
      ['Stability', stat((s) => s.stability)],
      ['Grip', stat((s) => s.grip)],
    ];
    let action: string;
    if (cur) action = `<button class="btn" disabled><span>Riding this one</span></button>`;
    else if (owned) action = `<button class="btn primary" data-act="use"><span>Ride this bike</span></button>`;
    else if (d.tokens >= b.price) action = `<button class="btn primary" data-act="buy"><span>Buy · ${num(b.price)}</span></button>`;
    else action = `<button class="btn" disabled><span>${num(b.price - d.tokens)} tokens short</span></button>`;
    const kits = this.cb.kits();
    const detail = root.querySelector('.detail') as HTMLElement;
    detail.innerHTML = `
<div style="color:var(--dim);font-weight:700;letter-spacing:.08em;text-transform:uppercase;font-size:.85em">${esc(b.kind)} · ${Math.round(b.travelFront * 1000)} / ${Math.round(b.travelRear * 1000)} mm</div>
<h2 class="h">${esc(b.name)}</h2>
<p>${esc(b.blurb)}</p>
<div class="stats">${rows.map(([n, v]) => `<span>${n}</span><div class="bar"><i style="width:${Math.round(clamp(v, 0, 1) * 100)}%"></i></div>`).join('')}</div>
<div class="actions">${action}</div>
<div style="margin-top:.4em;color:var(--faint);font-size:.8em;font-weight:700;letter-spacing:.08em">RIDER KIT</div>
<div class="seg">${kits
      .map((k, i) => `<button class="${i === d.kit ? 'on' : ''}" data-act="kit:${i}" title="${esc(k.name)}" style="${i === d.kit ? '' : `border-bottom:4px solid ${hex(k.jersey)}`}">${esc(k.name)}</button>`)
      .join('')}</div>`;
  }

  // --- Settings ---------------------------------------------------------------------------------

  private renderSettings(): void {
    const root = this.screens.get('settings') as HTMLElement;
    const s = this.store.data.settings as unknown as Record<string, OptValue | number>;
    const focused = (document.activeElement as HTMLElement | null)?.dataset?.act;
    const body = root.querySelector('.narrow') as HTMLElement;
    body.innerHTML =
      OPTIONS.map((o, i) => {
        const head = `<div>${o.label}${o.hint ? `<small>${o.hint}</small>` : ''}</div>`;
        if (o.type === 'seg') {
          return `<div class="opt">${head}<div class="seg">${o.values.map((v, j) => `<button class="${s[o.k] === v.v ? 'on' : ''}" data-act="set:${i}:${j}">${v.label}</button>`).join('')}</div></div>`;
        }
        return `<div class="opt">${head}<div style="display:flex;gap:.8em;align-items:center"><input type="range" min="${o.min}" max="${o.max}" step="${o.step}" value="${s[o.k]}" data-opt="${i}"><b style="min-width:3.2em;text-align:right">${o.fmt(s[o.k] as number)}</b></div></div>`;
      }).join('') +
      `<div class="opt" style="margin-top:.6em"><div>Reset progress<small>Clears tokens, bikes, records and ghosts. Settings stay.</small></div><div class="seg"><button data-act="reset" style="${this.resetArmed ? 'background:var(--bad);color:#14100d' : ''}">${this.resetArmed ? 'Press again to erase everything' : 'Reset'}</button></div></div>`;
    body.querySelectorAll<HTMLInputElement>('input[type=range]').forEach((inp) => {
      inp.addEventListener('input', () => {
        const o = OPTIONS[parseInt(inp.dataset.opt as string, 10)];
        if (o.type !== 'range') return;
        const v = parseFloat(inp.value);
        s[o.k] = v;
        (inp.nextElementSibling as HTMLElement).textContent = o.fmt(v);
        this.store.save();
        this.cb.settingsChanged(o.k);
      });
      inp.addEventListener('change', () => this.cb.sound('ui'));
    });
    if (focused && focused.startsWith('set:')) body.querySelector<HTMLElement>(`[data-act="${focused}"]`)?.focus({ preventScroll: true });
  }

  private applyOption(t: HTMLElement): void {
    const [, oi, vi] = (t.dataset.act as string).split(':');
    const o = OPTIONS[parseInt(oi, 10)];
    if (o.type !== 'seg') return;
    const s = this.store.data.settings as unknown as Record<string, OptValue | number>;
    s[o.k] = o.values[parseInt(vi, 10)].v;
    this.store.save();
    this.cb.sound('ui');
    this.cb.settingsChanged(o.k);
    this.renderSettings();
  }

  // --- Loading ----------------------------------------------------------------------------------

  loading(name: string, region: string): void {
    this.q0('loadName').textContent = name;
    this.q0('loadRegion').textContent = region;
    this.q0('loadTip').textContent = TIPS[Math.floor(Math.random() * TIPS.length)];
    this.loadProgress(0, 'Surveying the mountain');
    this.show('loading');
  }

  loadProgress(p: number, stage: string): void {
    (this.q0('loadBar') as HTMLElement).style.width = `${Math.round(clamp(p, 0, 1) * 100)}%`;
    this.text('loadStage', stage);
  }

  private q0(name: string): HTMLElement {
    let el = this.q[name];
    if (!el) {
      el = this.root.querySelector(`[data-q="${name}"]`) as HTMLElement;
      this.q[name] = el;
    }
    return el;
  }

  private text(name: string, value: string): void {
    if (this.last[name] === value) return;
    this.last[name] = value;
    this.q0(name).textContent = value;
  }

  // --- HUD --------------------------------------------------------------------------------------

  /** The HUD layer, for widgets that own their own DOM (see game/featureHud.ts). */
  get hudRoot(): HTMLElement {
    return this.hudEl;
  }

  hudShow(on: boolean): void {
    this.hudEl.classList.toggle('on', on);
    if (!on) {
      this.hint(null);
      this.intro(null);
      // A held countdown digit must not be waiting when the HUD comes back.
      this.clearFlash();
    }
  }

  /** Photo mode: keep the HUD layer but hide the read-outs. */
  hudReadouts(on: boolean): void {
    this.hudHidden = !on;
    for (const k of ['timer', 'delta', 'cp', 'progress', 'feed', 'score', 'speed', 'unit']) this.q0(k).style.visibility = on ? '' : 'hidden';
  }

  get readoutsHidden(): boolean {
    return this.hudHidden;
  }

  hudSetup(checkpoints: number[], timed: boolean): void {
    const bar = this.q0('progress');
    bar.querySelectorAll('.tick').forEach((t) => t.remove());
    for (const c of checkpoints) {
      const t = document.createElement('div');
      t.className = 'tick';
      t.style.left = `${(c * 100).toFixed(2)}%`;
      bar.append(t);
    }
    this.q0('timer').style.display = timed ? '' : 'none';
    this.q0('delta').textContent = '';
    this.q0('feed').innerHTML = '';
    this.feedItems.length = 0;
    this.last = {};
    this.q0('flash').classList.remove('show', 'hold');
    this.q0('flashBig').textContent = '';
    this.q0('flashSub').textContent = '';
  }

  hud(s: HudState, dt: number): void {
    this.now += dt;
    this.text('timer', formatTime(s.time));
    const mph = this.store.data.settings.mph;
    this.text('speed', String(Math.round(s.speed * (mph ? 2.23694 : 3.6))));
    this.text('unit', mph ? 'MPH' : 'KM/H');
    if (this.last.brake !== String(s.brake)) {
      this.last.brake = String(s.brake);
      this.q0('brake').classList.toggle('on', s.brake);
      this.touchEl.querySelector('[data-t="brake"]')?.classList.toggle('cue', s.brake);
    }
    this.text('cp', s.timed ? `CHECKPOINT ${Math.min(s.cp, s.cpTotal)} / ${s.cpTotal}` : 'FREE RIDE');
    const fill = `${(clamp(s.progress, 0, 1) * 100).toFixed(1)}%`;
    if (this.last.fill !== fill) {
      this.last.fill = fill;
      this.q0('fill').style.width = fill;
    }
    const ghost = s.ghost < 0 ? 'none' : `${(clamp(s.ghost, 0, 1) * 100).toFixed(1)}%`;
    if (this.last.ghost !== ghost) {
      this.last.ghost = ghost;
      const g = this.q0('ghost');
      g.style.display = s.ghost < 0 ? 'none' : '';
      if (s.ghost >= 0) g.style.left = ghost;
    }
    const mult = s.multiplier > 1 ? ` ×${s.multiplier.toFixed(2).replace(/0$/, '')}` : '';
    const pend = s.pending > 0 ? ` +${num(s.pending)}` : '';
    const score = `${num(s.score)}${mult}${pend}`;
    if (this.last.score !== score) {
      this.last.score = score;
      this.q0('score').innerHTML = `<small>SCORE</small>${num(s.score)}<span class="goldc" style="font-size:.6em">${mult}</span><span style="font-size:.6em;color:var(--dim)">${pend}</span>`;
    }
    if (this.deltaTimer > 0) {
      this.deltaTimer -= dt;
      if (this.deltaTimer <= 0) this.q0('delta').style.opacity = '0';
    }
    if (this.flashTimer > 0) {
      this.flashTimer -= dt;
      if (this.flashTimer <= 0) this.q0('flash').classList.remove('show', 'hold');
    }
    while (this.feedItems.length && this.feedItems[0].until < this.now) (this.feedItems.shift() as { el: HTMLElement }).el.remove();
  }

  /** Split against the reference shown under the timer. */
  delta(seconds: number, label: string): void {
    const el = this.q0('delta');
    el.textContent = `${formatTime(seconds, true)} ${label}`;
    el.className = `delta ${seconds <= 0 ? 'good' : 'bad'}`;
    el.style.opacity = '1';
    this.deltaTimer = 4;
  }

  feed(text: string, cls = ''): void {
    const el = document.createElement('div');
    if (cls) el.className = cls;
    el.textContent = text;
    this.q0('feed').append(el);
    this.feedItems.push({ el, until: this.now + 3.2 });
    while (this.feedItems.length > 5) (this.feedItems.shift() as { el: HTMLElement }).el.remove();
  }

  /** Big centre message. `hold` keeps it up until the next message. */
  flash(big: string, sub = '', cls = '', hold = false): void {
    const el = this.q0('flash');
    const b = this.q0('flashBig');
    b.textContent = big;
    b.className = `big h ${cls}`;
    const s = this.q0('flashSub');
    s.textContent = sub;
    s.className = `sub ${cls}`;
    el.classList.remove('show', 'hold');
    void el.offsetWidth;
    el.classList.add(hold ? 'hold' : 'show');
    this.flashTimer = hold ? 0 : 1.7;
  }

  clearFlash(): void {
    this.q0('flash').classList.remove('show', 'hold');
    this.flashTimer = 0;
  }

  hint(html: string | null): void {
    const el = this.q0('hint');
    const v = html ?? '';
    if (this.last.hint === v) return;
    this.last.hint = v;
    el.innerHTML = v;
    el.classList.toggle('on', !!html);
  }

  /** Level title card shown at the start gate. */
  intro(level: LevelDef | null, sub = '', prompt = ''): void {
    const el = this.q0('intro');
    this.tapEl.classList.toggle('on', !!level);
    if (!level) {
      el.classList.remove('on');
      return;
    }
    el.innerHTML = `<div class="meta">${esc(level.region)} · ${pips(level.difficulty)} ${sub ? '· ' + esc(sub) : ''}</div><h1 class="h">${esc(level.name)}</h1><div style="color:var(--dim);font-size:1.2em">${esc(level.tagline)}</div><div class="go">${prompt}</div>`;
    el.classList.add('on');
  }

  replayBar(on: boolean): void {
    this.q0('replay').classList.toggle('on', on);
    this.tapEl.classList.remove('on');
  }

  replayTime(t: number, total: number): void {
    this.text('replayTime', `${formatTime(t)} / ${formatTime(total)}`);
  }

  touchShow(on: boolean): void {
    this.touchEl.classList.toggle('on', on);
    // The thumbs own the bottom corners, so the HUD moves its readouts up out of the way.
    this.hudEl.classList.toggle('touchmode', on);
    (this.touchEl.querySelector('[data-t="pedal"]') as HTMLElement).style.display = this.store.data.settings.autoPedal ? 'none' : '';
  }

  toast(text: string): void {
    this.toastEl.textContent = text;
    this.toastEl.classList.add('on');
    window.clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => this.toastEl.classList.remove('on'), 2600);
  }

  fade(on: boolean): void {
    this.fadeEl.classList.toggle('on', on);
  }

  // --- Results ----------------------------------------------------------------------------------

  results(r: ResultsData): void {
    const el = (this.screens.get('results') as HTMLElement).querySelector('.dialog') as HTMLElement;
    const timed = r.mode === 'timetrial';
    let delta = '';
    if (timed && r.best > 0) {
      const dlt = r.time - r.best;
      delta = `<span class="delta ${dlt <= 0 ? 'good' : 'bad'}" style="font-weight:800;font-size:1.3em">${formatTime(dlt, true)} vs best</span>`;
    } else if (timed) {
      delta = `<span style="color:var(--dim);font-weight:700">First time down</span>`;
    }
    let medals = '';
    if (timed && r.pace > 0) {
      const mt = medalTimes(r.pace);
      for (let m = 1; m <= 4; m++) medals += `<span class="${r.medal === m ? 'cur' : ''}"><span class="medal m${r.medal >= m ? m : 0}"></span> ${formatTime(mt[m])}</span>`;
    }
    const mph = this.store.data.settings.mph;
    const headline = !timed ? 'Free ride' : r.newMedal ? `${MEDAL_NAMES[r.medal]} medal` : r.pb ? 'New best' : 'Finished';
    let features = '';
    if (r.features.length) {
      const landed = r.features.filter((f) => f.grade === 'sweet' || f.grade === 'clean').length;
      const sweet = r.features.filter((f) => f.grade === 'sweet').length;
      features = `<div class="fxres"><div class="fxres-h"><small>Features landed clean</small><b>${landed} / ${r.features.length}</b>${sweet ? `<span class="good">${sweet} dialled</span>` : ''}</div><div class="fxres-row">${r.features
        .map((f) => `<i class="r-${f.grade ?? 'none'}" title="${esc(f.label)} ${esc(f.size)}"><em>${esc(f.label.slice(0, 1))}</em></i>`)
        .join('')}</div></div>`;
    }
    el.innerHTML = `
<div style="color:var(--dim);font-weight:700;letter-spacing:.08em;text-transform:uppercase">${esc(r.level.name)} · ${esc(r.level.region)}</div>
<h1 class="h ${r.newMedal || r.pb ? 'goldc' : ''}" style="margin:0">${headline}</h1>
<div style="display:flex;align-items:baseline;gap:1em;flex-wrap:wrap"><div class="bigtime h">${timed ? formatTime(r.time) : num(r.score)}</div>${timed ? delta : '<span style="color:var(--dim);font-weight:700">trick score</span>'}</div>
${medals ? `<div class="medalrow">${medals}</div>` : ''}
<div class="rgrid">
  <div><small>${timed ? 'Trick score' : 'Time'}</small><b>${timed ? num(r.score) : formatTime(r.time)}</b></div>
  <div><small>Crashes</small><b>${r.crashes}</b></div>
  <div><small>Top speed</small><b>${Math.round(r.topSpeed * (mph ? 2.23694 : 3.6))} ${mph ? 'mph' : 'km/h'}</b></div>
  <div><small>Air time</small><b>${r.air.toFixed(1)} s</b></div>
</div>
${features}
<div style="display:flex;flex-wrap:wrap;gap:.3em 1.2em;color:var(--dim)">${r.earn.map((e) => `<span>${esc(e.label)} <b class="earn">+${num(e.amount)}</b></span>`).join('')}<span style="margin-left:auto;color:var(--ink);font-weight:800">TOKENS <b class="earn">+${num(r.total)}</b></span></div>
${r.unlocked.length ? `<div style="color:var(--accent2);font-weight:800">Unlocked: ${r.unlocked.map(esc).join(', ')}</div>` : ''}
<div class="actions">
  <button class="btn primary" data-act="restart" data-focus><span>Ride again</span></button>
  <button class="btn" data-act="replay"><span>Replay</span></button>
  ${r.next ? `<button class="btn" data-act="next"><span>Next: ${esc(r.next.name)}</span></button>` : ''}
  <button class="btn" data-act="quit"><span>Lodge</span></button>
</div>`;
    this.show('results');
  }
}
