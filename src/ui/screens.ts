// Menu screens built from plain DOM. Each returns a root element; the App wires navigation.
import { BIKES, type BikeSpec } from '../bike/specs';
import { settings, type Settings } from '../core/settings';
import type { CourseDef, WeatherId } from '../world/course';
import { WEATHERS } from '../render/atmosphere';
import { progress, type Medal } from '../game/progress';
import type { RunResult } from '../game/ride';
import { audio } from '../audio/audio';
import { courseArt } from './art';
import { h, icon, fmtTime, svg, ICONS } from './dom';

export interface Ctx {
  courses: CourseDef[];
  thumbs: Record<string, string>;
  go(screen: 'home' | 'select' | 'garage' | 'settings' | 'controls'): void;
  ride(def: CourseDef, weather: WeatherId): void;
  previewBike(spec: BikeSpec): void;
  previewOutfit(): void;
  orbit(d: number): void;
}

const btn = (label: string, cls: string, onClick: () => void, extra: Record<string, string> = {}) =>
  h('button', { class: `btn ${cls}`, 'data-nav': '', onclick: () => { audio.play('click'); onClick(); }, ...extra }, label);

const backBtn = (onClick: () => void, label = 'Back') =>
  h('button', { class: 'back', 'data-nav': '', onclick: () => { audio.play('back'); onClick(); } }, icon('back'), label);

const footKeys = (...pairs: [string[], string][]) =>
  h('div', { class: 'page-foot' }, ...pairs.map(([keys, label]) => h('span', null, ...keys.map((k) => h('kbd', null, k)), label)));

export function logo() {
  return h('div', { class: 'logo' }, svg(ICONS.bike), h('div', { class: 'word', html: 'MUD<b>RIDE</b>' }));
}

export function walletChips() {
  return h('div', { class: 'wallet' },
    h('span', { class: 'chip' }, h('span', { style: 'color:var(--gold);display:inline-flex;width:16px' }, icon('star')), `${progress.stars()}`),
    h('span', { class: 'chip' }, h('span', { style: 'display:inline-flex;width:16px' }, icon('coin')), `${progress.d.coins}`));
}

// ------------------------------------------------------------------------------------------------
export function homeScreen(ctx: Ctx) {
  const item = (label: string, sub: string, fn: () => void) =>
    h('button', { class: 'menu-item', 'data-nav': '', onclick: () => { audio.play('click'); fn(); } }, label, h('small', null, sub));
  return h('div', { class: 'screen home' },
    h('div', { class: 'home-top' }, logo(), walletChips()),
    h('div', { class: 'home-menu' },
      item('Ride', 'Pick a trail and send it', () => ctx.go('select')),
      item('Garage', 'Bikes, paint and kit', () => ctx.go('garage')),
      item('Settings', 'Graphics, sound, assists', () => ctx.go('settings')),
      item('Controls', 'How to ride and trick', () => ctx.go('controls'))),
    h('div', { class: 'home-foot' },
      h('div', { class: 'keys' },
        h('span', null, h('kbd', null, '↑'), h('kbd', null, '↓'), 'Move'),
        h('span', null, h('kbd', null, 'Enter'), 'Select'),
        h('span', null, h('kbd', null, 'Esc'), 'Back')),
      h('div', null, 'Procedural worlds · original game · v1.0')));
}

// ------------------------------------------------------------------------------------------------
const MEDAL_LABEL: Record<Medal, string> = { gold: 'Gold', silver: 'Silver', bronze: 'Bronze' };

export function courseUnlocked(def: CourseDef) { return progress.stars() >= (def.unlock ?? 0); }

export function selectScreen(ctx: Ctx, initial?: string) {
  let current = ctx.courses.find((c) => c.id === initial) ?? ctx.courses[0];
  let weather: WeatherId = current.weather;
  const grid = h('div', { class: 'course-grid' });
  const detail = h('div', { class: 'detail panel' });
  const cards = new Map<string, HTMLElement>();
  for (const def of ctx.courses) {
    const rec = progress.course(def.id);
    const locked = !courseUnlocked(def);
    const art = h('div', { class: 'art' });
    if (ctx.thumbs[def.id]) art.style.backgroundImage = `url(${ctx.thumbs[def.id]})`;
    else art.innerHTML = courseArt(def);
    const total = def.tasks?.length ?? 0;
    const card = h('button', { class: `card ${locked ? 'locked' : ''}`, 'data-nav': '' },
      art,
      h('div', { class: 'badges' }, h('span', { class: `chip ${def.difficulty}` }, def.difficulty.toUpperCase()),
        h('span', { class: 'chip' }, h('span', { style: 'color:var(--gold);display:inline-flex;width:14px' }, icon('star')), `${rec.tasks.length}/${total}`)),
      h('div', { class: 'meta' }, h('div', { class: 'name' }, def.name), h('div', { class: 'sub' }, def.subtitle + (rec.time ? ` · best ${fmtTime(rec.time)}` : rec.score ? ` · best ${rec.score.toLocaleString()} pts` : ''))),
      locked ? h('div', { class: 'lock' }, h('div', null, icon('lock'), `${def.unlock} stars`)) : null);
    card.addEventListener('navfocus', () => { current = def; weather = def.weather; renderDetail(); });
    card.addEventListener('mouseenter', () => { if (current !== def) { current = def; weather = def.weather; renderDetail(); } });
    card.addEventListener('click', () => {
      if (locked) { audio.play('fail'); return; }
      audio.play('click');
      ctx.ride(def, weather);
    });
    cards.set(def.id, card);
    grid.append(card);
  }
  const renderDetail = () => {
    const def = current;
    const rec = progress.course(def.id);
    const locked = !courseUnlocked(def);
    detail.innerHTML = '';
    const wsel = h('div', { class: 'seg' });
    const ws: WeatherId[] = def.weathers ?? [def.weather];
    for (const id of ws) {
      const b = h('button', { class: id === weather ? 'on' : '' }, WEATHERS[id].label);
      b.addEventListener('click', (e) => { e.stopPropagation(); weather = id; audio.play('click'); renderDetail(); });
      wsel.append(b);
    }
    const tasks = h('div', { class: 'tasks' }, ...(def.tasks ?? []).map((t) => h('div', { class: `task ${rec.tasks.includes(t.id) ? 'done' : ''}` }, h('span', { class: 'star' }, icon('star')), t.label)));
    const m = def.medals;
    const parts: (HTMLElement | null)[] = [
      h('div', { class: 'h-s' }, `${def.kind === 'race' ? 'Race' : def.kind === 'skills' ? 'Skills' : 'Freeride'} · ${def.difficulty}`),
      h('div', { class: 'h-l' }, def.name),
      h('div', { class: 'desc' }, def.description),
      h('div', { class: 'stat-row' },
        h('div', { class: 'stat' }, h('label', null, def.kind === 'race' ? 'Best time' : 'Best score'), h('b', { class: 'num' }, def.kind === 'race' ? (rec.time ? fmtTime(rec.time) : '—') : (rec.score ? rec.score.toLocaleString() : '—'))),
        h('div', { class: 'stat' }, h('label', null, 'Medal'), h('b', null, rec.medal ? MEDAL_LABEL[rec.medal] : '—')),
        h('div', { class: 'stat' }, h('label', null, 'Runs'), h('b', { class: 'num' }, String(rec.runs)))),
      m && def.kind === 'race' ? h('div', { class: 'medals' }, ...(['gold', 'silver', 'bronze'] as Medal[]).map((k) => h('span', { class: `medal ${k}` }, h('i'), fmtTime(m[k], 0)))) : null,
      h('div', { class: 'h-s' }, 'Tasks'), tasks,
      ws.length > 1 ? h('div', { class: 'h-s' }, 'Conditions') : null, ws.length > 1 ? wsel : null,
      h('div', { style: 'flex:1' }),
      locked ? h('div', { class: 'muted' }, `Earn ${def.unlock} stars to unlock this trail (you have ${progress.stars()}).`)
        : btn('Ride', 'primary big', () => ctx.ride(def, weather))];
    for (const p of parts) if (p) detail.append(p);
  };
  renderDetail();
  const root = h('div', { class: 'screen page' },
    h('div', { class: 'page-head' }, backBtn(() => ctx.go('home')), h('div', { class: 'h-l grow' }, 'Choose a trail'), walletChips()),
    h('div', { class: 'courses' }, grid, detail),
    footKeys([['←', '→', '↑', '↓'], 'Browse'], [['Enter'], 'Ride'], [['Esc'], 'Back']));
  return { root, first: cards.get(current.id) ?? null };
}

// ------------------------------------------------------------------------------------------------
const FRAME_COLORS = [0xe8452c, 0xff8a1e, 0xf2c230, 0x7bd14a, 0x22b39a, 0x2f7fe0, 0x7454e0, 0xe24aa0, 0xf4f4f0, 0x2a2e33, 0x8a9198, 0x1e5a3a];
const ACCENT_COLORS = [0x15181c, 0xf4f4f0, 0xe8452c, 0xf2c230, 0x2f7fe0, 0x7bd14a, 0xc0c4c8, 0xff6a2b];
const JERSEY = [0x1f6fd0, 0xe8452c, 0x2a2e33, 0xf2c230, 0x22b39a, 0x7454e0, 0xf4f4f0, 0xff8a1e, 0x3e6b2e, 0xe24aa0];
const PANTS = [0x23272e, 0x3b4a5a, 0x5a4632, 0x2e3b2a, 0x8a8f96, 0x101214];
const HELMET = [0xf2f2f2, 0x15181c, 0xe8452c, 0xf2c230, 0x2f7fe0, 0x7bd14a, 0xff8a1e];

export const DEFAULT_PAINT: Record<string, { frame: number; accent: number }> = {
  trail: { frame: 0xe8452c, accent: 0x15181c }, enduro: { frame: 0x22b39a, accent: 0x15181c }, dj: { frame: 0xf2c230, accent: 0x15181c },
  dh: { frame: 0x2a2e33, accent: 0xff6a2b }, fat: { frame: 0x2f7fe0, accent: 0xf4f4f0 },
};

export function garageScreen(ctx: Ctx) {
  let sel = BIKES.find((b) => b.id === progress.d.bike) ?? BIKES[0];
  const list = h('div', { class: 'bike-list' });
  const side = h('div', { class: 'garage-side panel' });
  const items = new Map<string, HTMLElement>();
  const wallet = h('div');
  const refreshWallet = () => { wallet.innerHTML = ''; wallet.append(walletChips()); };
  refreshWallet();
  const renderList = () => {
    list.innerHTML = '';
    for (const b of BIKES) {
      const owned = progress.d.bikes.includes(b.id);
      const using = progress.d.bike === b.id;
      const el = h('button', { class: `bike-item ${b.id === sel.id ? 'on' : ''}`, 'data-nav': '' },
        h('div', { class: 'bn' }, b.name),
        h('span', { class: 'chip' }, using ? 'Riding' : owned ? 'Owned' : `${b.cost} coins`),
        h('div', { class: 'bs' }, b.blurb));
      el.addEventListener('navfocus', () => choose(b));
      el.addEventListener('click', () => { choose(b); audio.play('click'); });
      items.set(b.id, el);
      list.append(el);
    }
  };
  const swatches = (colors: number[], cur: number, set: (c: number) => void) => {
    const row = h('div', { class: 'swatches' });
    for (const c of colors) {
      const s = h('button', { class: `sw ${c === cur ? 'on' : ''}`, 'data-nav': '', style: `background:#${c.toString(16).padStart(6, '0')}` });
      s.addEventListener('click', () => { audio.play('click'); set(c); renderSide(); });
      row.append(s);
    }
    return row;
  };
  const renderSide = () => {
    const b = sel;
    const owned = progress.d.bikes.includes(b.id);
    const paint = progress.paintFor(b.id, DEFAULT_PAINT[b.id] ?? DEFAULT_PAINT.trail);
    side.innerHTML = '';
    const st = b.stats;
    const bar = (label: string, v: number) => h('div', { class: 'sbar' }, label, h('span', null, h('i', { style: `width:${v * 10}%` })));
    const setPaint = (k: 'frame' | 'accent', c: number) => {
      progress.d.paint[b.id] = { ...paint, [k]: c };
      progress.save();
      ctx.previewBike(b);
    };
    const o = progress.d.outfit;
    const setOutfit = (k: 'jersey' | 'pants' | 'helmet', c: number) => { progress.d.outfit = { ...o, [k]: c }; progress.save(); ctx.previewOutfit(); };
    let action: HTMLElement;
    if (progress.d.bike === b.id) action = h('div', { class: 'chip', style: 'justify-content:center;height:44px;font-size:15px' }, 'Currently riding');
    else if (owned) action = btn('Ride this bike', 'primary', () => { progress.d.bike = b.id; progress.save(); renderList(); renderSide(); items.get(b.id)?.classList.add('focus'); });
    else {
      const afford = progress.d.coins >= b.cost;
      action = btn(afford ? `Buy · ${b.cost} coins` : `Need ${b.cost - progress.d.coins} more coins`, afford ? 'primary' : '', () => {
        if (progress.d.coins < b.cost) { audio.play('fail'); return; }
        progress.d.coins -= b.cost;
        progress.d.bikes.push(b.id);
        progress.d.bike = b.id;
        progress.save();
        audio.play('unlock');
        refreshWallet(); renderList(); renderSide();
      });
      if (!afford) action.setAttribute('disabled', '');
    }
    side.append(
      h('div', { class: 'h-s' }, b.style === 'dj' ? 'Dirt jumper' : b.style === 'dh' ? 'Downhill' : b.style === 'fat' ? 'Fat bike' : b.style === 'enduro' ? 'Enduro' : 'Trail'),
      h('div', { class: 'h-l' }, b.name),
      h('div', { class: 'bars' }, bar('Speed', st.speed), bar('Grip', st.grip), bar('Tricks', st.tricks), bar('Suspension', st.suspension), bar('Pedalling', st.pedal)),
      action,
      h('div', { class: 'h-s' }, 'Frame paint'), swatches(FRAME_COLORS, paint.frame, (c) => setPaint('frame', c)),
      h('div', { class: 'h-s' }, 'Accents'), swatches(ACCENT_COLORS, paint.accent, (c) => setPaint('accent', c)),
      h('div', { class: 'h-s' }, 'Jersey'), swatches(JERSEY, o.jersey, (c) => setOutfit('jersey', c)),
      h('div', { class: 'h-s' }, 'Pants'), swatches(PANTS, o.pants, (c) => setOutfit('pants', c)),
      h('div', { class: 'h-s' }, 'Helmet'), swatches(HELMET, o.helmet, (c) => setOutfit('helmet', c)));
  };
  const choose = (b: BikeSpec) => {
    if (sel === b) return;
    sel = b;
    for (const [id, el] of items) el.classList.toggle('on', id === b.id);
    ctx.previewBike(b);
    renderSide();
  };
  renderList();
  renderSide();
  ctx.previewBike(sel);
  const root = h('div', { class: 'screen page', style: 'background:linear-gradient(90deg, rgba(6,10,9,.8), rgba(6,10,9,.1) 40%, rgba(6,10,9,.1) 62%, rgba(6,10,9,.8))' },
    h('div', { class: 'page-head' }, backBtn(() => ctx.go('home')), h('div', { class: 'h-l grow' }, 'Garage'), wallet),
    h('div', { class: 'garage' }, list, h('div', { class: 'garage-mid pe-none' }), side),
    footKeys([['↑', '↓'], 'Browse'], [['Enter'], 'Choose'], [['Esc'], 'Back']));
  root.addEventListener('wheel', (e) => ctx.orbit((e as WheelEvent).deltaY * 0.002), { passive: true });
  return { root, first: items.get(sel.id) ?? null };
}

// ------------------------------------------------------------------------------------------------
type OptDef =
  | { k: keyof Settings; label: string; help?: string; type: 'seg'; opts: [string | number, string][] }
  | { k: keyof Settings; label: string; help?: string; type: 'range'; min: number; max: number; step: number; fmt?: (v: number) => string }
  | { k: keyof Settings; label: string; help?: string; type: 'toggle' };

const TABS: { id: string; label: string; opts: OptDef[] }[] = [
  {
    id: 'graphics', label: 'Graphics', opts: [
      { k: 'quality', label: 'Quality preset', help: 'Shadows, draw distance, grass density, ambient occlusion and texture detail. Applies on the next load.', type: 'seg', opts: [['low', 'Low'], ['medium', 'Medium'], ['high', 'High'], ['ultra', 'Ultra']] },
      { k: 'renderScale', label: 'Render scale', help: 'Lower for more FPS on high-resolution screens.', type: 'range', min: 0.5, max: 1, step: 0.05, fmt: (v) => `${Math.round(v * 100)}%` },
      { k: 'fov', label: 'Field of view', type: 'range', min: 55, max: 90, step: 1, fmt: (v) => `${v}°` },
      { k: 'motionBlur', label: 'Speed blur', help: 'Radial blur at high speed.', type: 'toggle' },
      { k: 'cameraShake', label: 'Camera shake', type: 'range', min: 0, max: 1, step: 0.05, fmt: (v) => `${Math.round(v * 100)}%` },
      { k: 'showFps', label: 'Show FPS', type: 'toggle' },
    ],
  },
  {
    id: 'gameplay', label: 'Gameplay', opts: [
      { k: 'assist', label: 'Riding assist', help: 'Strong: automatic jump speed, line keeping, levelling in the air and pop timing hints. Weak: levelling and hints only.', type: 'seg', opts: [['off', 'Off'], ['weak', 'Weak'], ['strong', 'Strong']] },
      { k: 'camera', label: 'Camera', type: 'seg', opts: [['chase', 'Chase'], ['far', 'Far'], ['side', 'Side'], ['helmet', 'Helmet'], ['chest', 'Chest']] },
      { k: 'steerSensitivity', label: 'Steering sensitivity', type: 'range', min: 0.5, max: 1.5, step: 0.05, fmt: (v) => `${Math.round(v * 100)}%` },
      { k: 'trickFeedback', label: 'Trick call-outs', help: 'Show the names of every trick you land.', type: 'toggle' },
      { k: 'ghost', label: 'Race your best ghost', type: 'toggle' },
      { k: 'speedUnits', label: 'Speed units', type: 'seg', opts: [['kmh', 'km/h'], ['mph', 'mph']] },
      { k: 'touchControls', label: 'Touch controls', type: 'seg', opts: [['auto', 'Auto'], ['on', 'On'], ['off', 'Off']] },
      { k: 'vibration', label: 'Controller rumble', type: 'toggle' },
    ],
  },
  {
    id: 'audio', label: 'Audio', opts: [
      { k: 'masterVolume', label: 'Master volume', type: 'range', min: 0, max: 1, step: 0.05, fmt: (v) => `${Math.round(v * 100)}` },
      { k: 'musicVolume', label: 'Music', type: 'range', min: 0, max: 1, step: 0.05, fmt: (v) => `${Math.round(v * 100)}` },
      { k: 'sfxVolume', label: 'Bike & effects', type: 'range', min: 0, max: 1, step: 0.05, fmt: (v) => `${Math.round(v * 100)}` },
      { k: 'ambienceVolume', label: 'Ambience', type: 'range', min: 0, max: 1, step: 0.05, fmt: (v) => `${Math.round(v * 100)}` },
    ],
  },
];

export function settingsScreen(onBack: () => void) {
  let tab = TABS[0];
  const tabs = h('div', { class: 'tabs' });
  const opts = h('div', { class: 'opts panel' });
  const tabEls: HTMLElement[] = [];
  const renderOpts = () => {
    opts.innerHTML = '';
    for (const o of tab.opts) {
      const cur = settings.data[o.k] as unknown;
      let ctrl: HTMLElement;
      const row = h('div', { class: 'opt', 'data-nav': '' });
      if (o.type === 'seg') {
        ctrl = h('div', { class: 'seg' });
        const btns: HTMLElement[] = [];
        o.opts.forEach(([v, label], i) => {
          const b = h('button', { class: v === cur ? 'on' : '' }, label);
          b.addEventListener('click', (e) => { e.stopPropagation(); settings.set(o.k, v as never); audio.play('click'); btns.forEach((x, j) => x.classList.toggle('on', j === i)); });
          btns.push(b);
          ctrl.append(b);
        });
        row.dataset.navSeg = '';
        row.addEventListener('segstep', (e) => {
          const d = (e as CustomEvent).detail as number;
          const idx = o.opts.findIndex(([v]) => v === settings.data[o.k]);
          const ni = Math.max(0, Math.min(o.opts.length - 1, idx + d));
          btns[ni].click();
        });
        row.addEventListener('click', () => {
          const idx = o.opts.findIndex(([v]) => v === settings.data[o.k]);
          btns[(idx + 1) % btns.length].click();
        });
      } else if (o.type === 'range') {
        const out = h('output', null, o.fmt ? o.fmt(cur as number) : String(cur));
        const inp = h('input', { type: 'range', min: o.min, max: o.max, step: o.step, value: String(cur) }) as HTMLInputElement;
        inp.addEventListener('input', () => {
          const v = Math.max(o.min, Math.min(o.max, Number(inp.value)));
          settings.set(o.k, v as never);
          out.textContent = o.fmt ? o.fmt(v) : String(v);
        });
        inp.addEventListener('change', () => audio.play('click'));
        ctrl = h('div', { class: 'range' }, inp, out);
        row.dataset.navRange = '';
      } else {
        const t = h('button', { class: `toggle ${cur ? 'on' : ''}`, 'aria-label': o.label });
        const flip = () => { const v = !settings.data[o.k]; settings.set(o.k, v as never); t.classList.toggle('on', v); audio.play('click'); };
        t.addEventListener('click', (e) => { e.stopPropagation(); flip(); });
        row.addEventListener('click', flip);
        ctrl = t;
      }
      row.append(h('div', { class: 'ol' }, h('b', null, o.label), o.help ? h('small', null, o.help) : null), ctrl);
      opts.append(row);
    }
  };
  for (const t of TABS) {
    const el = h('button', { class: `tab ${t === tab ? 'on' : ''}`, 'data-nav': '' }, t.label);
    el.addEventListener('click', () => { tab = t; tabEls.forEach((e) => e.classList.toggle('on', e === el)); renderOpts(); audio.play('click'); });
    el.addEventListener('navfocus', () => { if (tab !== t) { tab = t; tabEls.forEach((e) => e.classList.toggle('on', e === el)); renderOpts(); } });
    tabEls.push(el);
    tabs.append(el);
  }
  renderOpts();
  const reset = h('button', { class: 'btn small', 'data-nav': '', onclick: () => { settings.reset(); renderOpts(); audio.play('click'); } }, 'Reset to defaults');
  const root = h('div', { class: 'screen page' },
    h('div', { class: 'page-head' }, backBtn(onBack), h('div', { class: 'h-l grow' }, 'Settings'), reset),
    h('div', { class: 'settings' }, tabs, opts),
    footKeys([['↑', '↓'], 'Move'], [['←', '→'], 'Change'], [['Esc'], 'Back']));
  return { root, first: tabEls[0] };
}

// ------------------------------------------------------------------------------------------------
export function controlsScreen(onBack: () => void) {
  const k = (...keys: string[]) => h('dt', null, ...keys.map((x) => h('kbd', null, x)));
  const d = (text: string, sub?: string) => h('dd', null, text, sub ? h('small', null, ` — ${sub}`) : null);
  const card = (title: string, ...rows: HTMLElement[]) => h('div', { class: 'ctl panel' }, h('h3', null, title), h('dl', null, ...rows));
  const root = h('div', { class: 'screen page' },
    h('div', { class: 'page-head' }, backBtn(onBack), h('div', { class: 'h-l grow' }, 'Controls')),
    h('div', { class: 'controls' },
      card('Riding',
        k('W'), d('Pedal'), k('S'), d('Brake', 'hold when stopped to roll back'), k('A', 'D'), d('Steer / lean'),
        k('Space'), d('Hold to preload, release to pop', 'release right at the lip for a PERFECT POP'),
        k('↓'), d('Manual (weight back)', 'pop from a manual for a bunny hop'), k('↑'), d('Stoppie (weight forward)'),
        k('R'), d('Reset to the trail', '+3 s in races'), k('C'), d('Change camera'), k('P'), d('Photo mode'), k('Esc'), d('Pause')),
      card('In the air',
        k('↓'), d('Backflip'), k('↑'), d('Frontflip'), k('←', '→'), d('Spin 180 / 360…'), k('A', 'D'), d('Whip the bike sideways'),
        k('W'), d('Hold: no hander · tap: barspin'), k('S'), d('Hold: superman'),
        h('dt', null, h('kbd', null, '!')), d('Keys held when you leave the lip must be pressed again', 'so a manual into a jump never flips you by accident')),
      card('Gamepad',
        k('L-stick'), d('Steer · up/down = no hander / superman'), k('R-stick'), d('Flips (↕) and spins (↔)'), k('RT'), d('Pedal'), k('LT'), d('Brake'),
        k('A'), d('Preload / pop'), k('RB'), d('Camera'), k('Y'), d('Reset'), k('B'), d('Photo mode'), k('Start'), d('Pause')),
      card('Landing well',
        h('dt', null, h('kbd', null, '1')), d('Match the bike to the landing slope — SWEET SPOT bonus'),
        h('dt', null, h('kbd', null, '2')), d('Landing on flat ground or nose-heavy hurts: HEAVY LANDING / TO FLAT'),
        h('dt', null, h('kbd', null, '3')), d('Finish rotations and straighten whips before touchdown'),
        h('dt', null, h('kbd', null, '4')), d('Chain tricks in one jump to build a combo multiplier'))),
    footKeys([['Esc'], 'Back']));
  return { root, first: root.querySelector('[data-nav]') as HTMLElement };
}

// ------------------------------------------------------------------------------------------------
export function pauseScreen(o: { onResume: () => void; onRestart: () => void; onSettings: () => void; onControls: () => void; onQuit: () => void; onEndFree?: () => void; title: string }) {
  const m = h('div', { class: 'modal panel' },
    h('div', { class: 'h-s' }, o.title), h('div', { class: 'h-l' }, 'Paused'),
    btn('Resume', 'primary', o.onResume),
    btn('Restart', '', o.onRestart),
    o.onEndFree ? btn('Finish session', '', o.onEndFree) : null,
    btn('Settings', '', o.onSettings),
    btn('Controls', '', o.onControls),
    btn('Quit to menu', '', o.onQuit));
  const root = h('div', { class: 'screen overlay' }, m);
  return { root, first: m.querySelector('[data-nav]') as HTMLElement };
}

// ------------------------------------------------------------------------------------------------
export interface ResultsInfo { res: RunResult; def: CourseDef; medal: Medal | null; newBest: boolean; prevBest: number | null; newTasks: string[]; coinsEarned: number; hasNext: boolean }

export function resultsScreen(info: ResultsInfo, o: { onRetry: () => void; onNext: () => void; onMenu: () => void }) {
  const { res, def } = info;
  const race = def.kind === 'race' && res.finished;
  const medalEl = race ? h('div', { class: `medal-big ${info.medal ?? 'none'}` }, h('div', { class: 'disc' }, icon('trophy')), info.medal ? `${MEDAL_LABEL[info.medal]} medal` : 'No medal') : null;
  const stat = (label: string, v: string) => h('div', { class: 'stat' }, h('label', null, label), h('b', { class: 'num' }, v));
  const tasks = h('div', { class: 'tasks' }, ...(def.tasks ?? []).map((t) => {
    const done = progress.course(def.id).tasks.includes(t.id);
    const fresh = info.newTasks.includes(t.id);
    return h('div', { class: `task ${done ? 'done' : ''}` }, h('span', { class: 'star' }, icon('star')), t.label, fresh ? h('span', { class: 'chip', style: 'color:var(--gold);margin-left:auto' }, 'NEW') : null);
  }));
  const units = settings.data.speedUnits === 'mph';
  const left = h('div', { class: 'left' },
    h('div', { class: 'h-s' }, def.name),
    h('div', { class: 'h-l' }, race ? 'Finished!' : 'Session over'),
    race ? h('div', { class: 'big-time' }, fmtTime(res.time)) : h('div', { class: 'big-time' }, `${res.score.toLocaleString()}`),
    race && res.penalty > 0 ? h('div', { class: 'muted' }, `includes +${res.penalty.toFixed(0)} s reset penalty`) : !race ? h('div', { class: 'muted' }, 'trick points') : null,
    info.newBest ? h('div', { class: 'new-best' }, 'New best!') : info.prevBest != null && race ? h('div', { class: 'muted' }, `Best ${fmtTime(info.prevBest)} (${res.time - info.prevBest >= 0 ? '+' : '−'}${Math.abs(res.time - info.prevBest).toFixed(2)})`) : null,
    medalEl,
    h('div', { class: 'res-stats' },
      race ? stat('Trick score', res.score.toLocaleString()) : stat('Time ridden', fmtTime(res.time, 0)),
      stat('Top speed', `${Math.round(res.maxSpeed * (units ? 2.237 : 3.6))} ${units ? 'mph' : 'km/h'}`),
      stat('Longest air', `${res.maxAir.toFixed(1)} s`),
      stat('Crashes', String(res.crashes))));
  const right = h('div', { class: 'right' },
    h('div', { class: 'h-s' }, 'Tasks'), tasks,
    info.coinsEarned > 0 ? h('div', { class: 'reward' }, h('span', { style: 'display:inline-flex;width:20px' }, icon('coin')), `+${info.coinsEarned} coins`) : null,
    h('div', { class: 'btn-row' },
      btn('Retry', 'primary', o.onRetry),
      info.hasNext ? btn('Next trail', '', o.onNext) : null,
      btn('Menu', '', o.onMenu)));
  const root = h('div', { class: 'screen overlay' }, h('div', { class: 'results panel' }, left, right));
  if (info.medal || info.newBest) setTimeout(() => audio.play('medal'), 450);
  return { root, first: root.querySelector('.btn.primary') as HTMLElement };
}
