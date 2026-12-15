// ---------------------------------------------------------------------------
// MUDRIDE — interface layer (DOM)
// ---------------------------------------------------------------------------
import { STATE } from './game.js';
import { TRAILS } from '../data/levels.js';
import { BIOMES } from '../data/biomes.js';
import { BIKES, UPGRADE_DEFS } from '../sim/bike.js';
import { PAINTS } from '../gfx/bike_render.js';
import { KITS } from '../gfx/rider_render.js';
import { DEFAULT_BINDS } from '../core/input.js';
import { clamp, clamp01, lerp, fmtTime, fmtNum, rgb2css, mixc, hex2rgb, TAU } from '../core/math.js';

const h = (tag, attrs = {}, ...kids) => {
  const e = document.createElement(tag);
  for (const k in attrs) {
    if (k === 'class') e.className = attrs[k];
    else if (k === 'html') e.innerHTML = attrs[k];
    else if (k.startsWith('on')) e.addEventListener(k.slice(2).toLowerCase(), attrs[k]);
    else if (attrs[k] !== undefined && attrs[k] !== null && attrs[k] !== false) e.setAttribute(k, attrs[k]);
  }
  for (const kid of kids.flat()) {
    if (kid === null || kid === undefined || kid === false) continue;
    e.appendChild(typeof kid === 'string' || typeof kid === 'number' ? document.createTextNode(String(kid)) : kid);
  }
  return e;
};

export class UI {
  constructor(game, root) {
    this.g = game;
    this.root = root;
    this.screens = {};
    this.listening = null;
    this.build();
    game.onStateChange = (s, prev) => this.onState(s, prev);
    this.lastHudUpdate = 0;
  }

  // ======================================================================
  build() {
    this.root.innerHTML = '';
    this.root.appendChild(this.buildHUD());
    this.root.appendChild(this.buildTouch());
    this.screens.menu = this.mk('s-menu', this.buildMenu());
    this.screens.select = this.mk('s-select', this.buildSelect());
    this.screens.garage = this.mk('s-garage', this.buildGarage());
    this.screens.settings = this.mk('s-settings', this.buildSettings());
    this.screens.howto = this.mk('s-howto', this.buildHowTo());
    this.screens.stats = this.mk('s-stats', this.buildStats());
    this.screens.pause = this.mk('s-pause', this.buildPause());
    this.screens.results = this.mk('s-results', this.buildResults());
    for (const k in this.screens) this.root.appendChild(this.screens[k]);
    this.show('menu');
  }

  mk(id, content) {
    const s = h('div', { class: 'screen off', id });
    s.appendChild(h('div', { class: 'scrim' }));
    s.appendChild(content);
    s.appendChild(h('div', { class: 'vignette' }));
    return s;
  }

  show(name) {
    for (const k in this.screens) {
      const on = k === name;
      this.screens[k].classList.toggle('on', on);
      this.screens[k].classList.toggle('off', !on);
    }
    this.current = name;
    if (name === 'select') this.refreshSelect();
    if (name === 'garage') this.refreshGarage();
    if (name === 'stats') this.refreshStats();
    if (name === 'settings') this.refreshSettings();
    this.refreshTopbars();
  }

  hideAll() { this.show(null); }

  onState(s) {
    const g = this.g;
    switch (s) {
      case STATE.MENU: this.show('menu'); this.hud.classList.remove('on'); break;
      case STATE.SELECT: this.show('select'); break;
      case STATE.GARAGE: this.show('garage'); break;
      case STATE.SETTINGS: this.show('settings'); break;
      case STATE.HOWTO: this.show('howto'); break;
      case STATE.STATS: this.show('stats'); break;
      case STATE.PAUSE: this.show('pause'); break;
      case STATE.RESULTS: this.show('results'); this.fillResults(); this.hud.classList.remove('on'); break;
      case STATE.COUNTDOWN:
      case STATE.PLAY:
      case STATE.CRASH:
        this.hideAll(); this.hud.classList.add('on'); break;
    }
    const touchOn = this.isTouch() && (s === STATE.PLAY || s === STATE.COUNTDOWN || s === STATE.CRASH);
    this.touch.classList.toggle('on', touchOn);
    this.hud.classList.toggle('touch', touchOn);
  }

  isTouch() { return matchMedia('(pointer: coarse)').matches; }

  // ======================================================================
  // Title
  buildMenu() {
    const g = this.g;
    const wrap = h('div', { class: 'panelwrap', style: 'justify-content:center' });
    const logo = h('div', { class: 'logo' },
      h('h1', {}, 'MUDRIDE'),
      h('div', { class: 'edge' }, 'MUDRIDE'));
    const tag = h('p', { class: 'tag sub' },
      'A downhill physics rider. Ten trails, deformable mud, real suspension, and a bike that will absolutely throw you off if you ask it to.');
    const acts = h('div', { class: 'menu-actions' },
      this.btn('RIDE', () => { g.audio.resume(); g.audio.ui('ok'); g.setState(STATE.SELECT); }, 'primary', 'ENTER'),
      this.btn('GARAGE', () => { g.audio.ui('click'); g.setState(STATE.GARAGE); }, '', 'G'),
      this.btn('HOW TO PLAY', () => { g.audio.ui('click'); g.setState(STATE.HOWTO); }),
      this.btn('SETTINGS', () => { g.audio.ui('click'); g.setState(STATE.SETTINGS); }),
      this.btn('STATS', () => { g.audio.ui('click'); g.setState(STATE.STATS); }),
    );
    this.menuFoot = h('div', { class: 'menu-foot' });
    wrap.append(h('div', { class: 'kicker' }, 'DOWNHILL \u00b7 MUD \u00b7 PHYSICS'), logo, tag, acts, this.menuFoot);
    this.menuBars = h('div', { class: 'menu-stats' });
    wrap.appendChild(this.menuBars);
    return wrap;
  }

  btn(label, onClick, cls = '', key) {
    return h('button', {
      class: 'btn-main ' + cls,
      onclick: (e) => { e.stopPropagation(); onClick(); },
      onmouseenter: () => this.g.audio.ui('hover'),
    }, label, key ? h('span', { class: 'k' }, key) : null);
  }

  refreshTopbars() {
    const g = this.g;
    const stars = g.starCount();
    const totalStars = TRAILS.reduce((a, t) => a + 3 + t.objectives.length, 0);
    if (this.menuBars) {
      this.menuBars.innerHTML = '';
      this.menuBars.append(
        h('div', { class: 'pill coin' }, h('span', { class: 'ic' }, '◉'), fmtNum(g.save.data.coins)),
        h('div', { class: 'pill star' }, h('span', { class: 'ic' }, '★'), `${stars}`),
      );
    }
    if (this.menuFoot) {
      const cleared = TRAILS.filter((t) => (g.save.data.trails[t.id] || {}).cleared).length;
      this.menuFoot.innerHTML = '';
      this.menuFoot.append(
        h('span', {}, 'TRAILS ', h('b', {}, `${cleared}/${TRAILS.length}`)),
        h('span', {}, 'STARS ', h('b', {}, `${stars}`)),
        h('span', {}, 'DISTANCE ', h('b', {}, `${(g.save.data.stats.distance / 1000).toFixed(1)} km`)),
        h('span', {}, 'TOP SPEED ', h('b', {}, `${Math.round(g.save.data.stats.topSpeed)} km/h`)),
      );
    }
    for (const el of this.root.querySelectorAll('[data-coins]')) el.textContent = fmtNum(g.save.data.coins);
  }

  // ======================================================================
  // Trail select
  buildSelect() {
    const g = this.g;
    const wrap = h('div', { class: 'panelwrap' });
    this.selGrid = h('div', { class: 'grid' });
    wrap.append(
      h('div', { class: 'phead' },
        h('div', {},
          h('div', { class: 'kicker' }, 'CHOOSE YOUR LINE'),
          h('h2', {}, 'TRAILS')),
        h('div', { class: 'hint sub' }, h('span', { 'data-coins': '1', class: 'mono' }, '0'), ' coins · earn stars with medals and objectives to unlock more')),
      h('div', { class: 'pbody' }, this.selGrid),
      h('div', { class: 'pfoot' },
        this.btn('BACK', () => { g.audio.ui('back'); g.setState(STATE.MENU); }, 'ghost', 'ESC'),
        h('div', { class: 'spacer' }),
        this.btn('GARAGE', () => { g.audio.ui('click'); g.setState(STATE.GARAGE); })),
    );
    return wrap;
  }

  refreshSelect() {
    const g = this.g;
    this.selGrid.innerHTML = '';
    for (const t of TRAILS) {
      const rec = g.save.data.trails[t.id] || {};
      const unlocked = g.isUnlocked(t);
      const biome = BIOMES[t.biome];
      const card = h('button', { class: 'trail' + (unlocked ? '' : ' locked'), onclick: () => {
        if (!unlocked) { g.audio.ui('deny'); return; }
        g.audio.ui('ok');
        g.loadTrail(t.id);
      }, onmouseenter: () => unlocked && g.audio.ui('hover') });
      const thumb = h('div', { class: 'thumb' });
      const cv = h('canvas', { width: 420, height: 130 });
      thumb.appendChild(cv);
      this.paintThumb(cv, t, biome);
      const diff = h('div', { class: 'diff' }, ...Array.from({ length: 5 }, (_, i) =>
        h('i', { class: i < t.difficulty ? 'on' : '' })));
      const medals = h('div', { class: 'medals' },
        h('i', { class: (rec.medals || []).includes('bronze') ? 'b' : '' }),
        h('i', { class: (rec.medals || []).includes('silver') ? 's' : '' }),
        h('i', { class: (rec.medals || []).includes('gold') ? 'g' : '' }));
      const objs = h('div', { class: 'objrow' }, ...t.objectives.map((o) =>
        h('span', { class: (rec.objectives || []).includes(o.id) ? 'done' : '', title: o.label },
          o.type === 'finish' ? 'FINISH' : o.type === 'noCrash' ? 'CLEAN' :
          o.type === 'airTime' ? 'AIR' : o.type === 'topSpeed' ? 'SPEED' :
          o.type === 'flips' ? 'FLIPS' : o.type === 'combo' ? 'COMBO' :
          o.type === 'score' ? 'SCORE' : 'GAP')));
      card.append(thumb,
        h('div', { class: 'body' },
          h('div', { class: 't1' }, h('h3', {}, t.name), diff),
          h('p', { class: 'd' }, t.desc),
          objs,
          h('div', { class: 'meta' },
            medals,
            h('span', { class: 'best' }, rec.best ? fmtTime(rec.best) : '—:—'),
            h('div', { class: 'spacer', style: 'flex:1' }),
            h('span', {}, biome.name.toUpperCase()))));
      if (!unlocked) card.appendChild(h('div', { class: 'lockbadge' }, `★ ${t.unlock}`));
      this.selGrid.appendChild(card);
    }
  }

  // small painted preview of the trail profile
  paintThumb(cv, trail, biome) {
    const c = cv.getContext('2d');
    const W = cv.width, H = cv.height;
    const col = (v) => (Array.isArray(v) ? v : hex2rgb(v));
    const sky = c.createLinearGradient(0, 0, 0, H * 0.7);
    sky.addColorStop(0, rgb2css(mixc(col(biome.layers[0].col), [0.06, 0.07, 0.10], 0.45)));
    sky.addColorStop(1, rgb2css(mixc(col(biome.layers[0].col), [1, 0.95, 0.85], 0.22)));
    c.fillStyle = sky; c.fillRect(0, 0, W, H);
    // layered ridges, back to front
    for (let L = 0; L < biome.layers.length; L++) {
      const lc = col(biome.layers[L].col);
      c.fillStyle = rgb2css(mixc(lc, [0.05, 0.06, 0.08], L * 0.12));
      c.beginPath();
      c.moveTo(0, H);
      for (let x = 0; x <= W; x += 5) {
        const t = x / W;
        const y = H * (0.30 + L * 0.095)
          + Math.sin(t * (6 + L * 3) + L * 2.1 + trail.seed * 0.7) * (16 - L * 2)
          + Math.sin(t * (19 + L * 7) + L) * (5 - L * 0.6);
        c.lineTo(x, y);
      }
      c.lineTo(W, H); c.closePath(); c.fill();
    }
    // the trail profile itself
    const drops = trail.features.map((f) => (f.drop ?? f.height ?? f.depth ?? 0));
    c.beginPath(); c.moveTo(0, H);
    for (let x = 0; x <= W; x += 3) {
      const t = x / W;
      const i = t * Math.max(1, drops.length - 1);
      const d = lerp(drops[Math.floor(i)] || 0, drops[Math.ceil(i)] || 0, i % 1);
      const y = H * (0.40 + t * 0.46) + Math.sin(t * 24 + trail.seed) * 3.2 + d * 0.55;
      c.lineTo(x, Math.min(H - 1, y));
    }
    c.lineTo(W, H); c.closePath();
    const gg = c.createLinearGradient(0, H * 0.34, 0, H);
    gg.addColorStop(0, rgb2css(col(biome.grass).map((v) => v * 1.15)));
    gg.addColorStop(0.14, rgb2css(col(biome.soil)));
    gg.addColorStop(1, rgb2css(col(biome.soil).map((v) => v * 0.3)));
    c.fillStyle = gg; c.fill();
    // sun bloom + vignette
    const sun = c.createRadialGradient(W * 0.74, H * 0.2, 0, W * 0.74, H * 0.2, W * 0.4);
    sun.addColorStop(0, 'rgba(255,220,160,.30)'); sun.addColorStop(1, 'rgba(255,220,160,0)');
    c.fillStyle = sun; c.fillRect(0, 0, W, H);
    const v = c.createLinearGradient(0, 0, 0, H);
    v.addColorStop(0, 'rgba(0,0,0,0)'); v.addColorStop(0.7, 'rgba(8,10,12,.25)'); v.addColorStop(1, 'rgba(8,10,12,.85)');
    c.fillStyle = v; c.fillRect(0, 0, W, H);
  }

  // ======================================================================
  // Garage
  buildGarage() {
    const g = this.g;
    const wrap = h('div', { class: 'panelwrap' });
    this.gStage = h('div', { class: 'gstage' });
    // No illustration here: the live machine is rendered behind this panel by
    // the game itself, parked and lit by whatever trail is running. The stage
    // is a frame over it, with the name and the real numbers from its spec.
    this.gName = h('div', { class: 'name' }, h('h3', {}, ''), h('p', {}, ''), h('div', { class: 'gspec' }));
    this.gStage.append(this.gName);
    this.gSide = h('div', { class: 'gside' });
    wrap.append(
      h('div', { class: 'phead' },
        h('div', {}, h('div', { class: 'kicker' }, 'WORKSHOP'), h('h2', {}, 'GARAGE')),
        h('div', { class: 'hint sub' }, h('span', { class: 'pill coin' }, h('span', { class: 'ic' }, '◉'), h('span', { 'data-coins': '1' }, '0')))),
      h('div', { class: 'pbody' }, h('div', { class: 'garage' }, this.gStage, this.gSide)),
      h('div', { class: 'pfoot' },
        this.btn('BACK', () => { g.audio.ui('back'); g.setState(STATE.MENU); }, 'ghost', 'ESC'),
        h('div', { class: 'spacer' }),
        this.btn('RIDE', () => { g.audio.ui('ok'); g.setState(STATE.SELECT); }, 'primary')),
    );
    return wrap;
  }

  refreshGarage() {
    const g = this.g;
    const side = this.gSide;
    side.innerHTML = '';
    const curId = g.save.data.bike;
    const cur = BIKES[curId];
    const bs = g.save.bikeState(curId);
    this.gName.querySelector('h3').textContent = cur.name;
    this.gName.querySelector('p').textContent = cur.tag;

    // --- bikes
    const bikeSec = h('div', { class: 'gsec card' }, h('h4', {}, 'Machines'));
    const list = h('div', { class: 'bikelist' });
    for (const id in BIKES) {
      const b = BIKES[id];
      const st = g.save.bikeState(id);
      const owned = st.owned || b.price === 0;
      const row = h('button', { class: 'bikerow' + (id === curId ? ' sel' : ''), onclick: () => {
        if (owned) { g.save.data.bike = id; g.save.mark(); g.audio.ui('click'); }
        else if (g.save.data.coins >= b.price) {
          g.save.data.coins -= b.price; st.owned = true; g.save.data.bike = id;
          g.save.mark(); g.save.flush(); g.audio.ui('ok'); g.toast('PURCHASED', b.name, '#ffcf4a');
        } else { g.audio.ui('deny'); return; }
        g.bike.setSpec(g.save.data.bike, g.save.bikeState(g.save.data.bike).upgrades);
        this.refreshGarage(); this.refreshTopbars();
      } },
        h('div', { class: 'nm' }, h('b', {}, b.name), h('span', {}, b.tag)),
        h('div', { class: 'pr' + (owned ? ' owned' : '') }, owned ? (id === curId ? 'EQUIPPED' : 'OWNED') : `◉ ${fmtNum(b.price)}`));
      list.appendChild(row);
    }
    bikeSec.appendChild(list);

    // --- stats
    const upg = bs.upgrades;
    const statSec = h('div', { class: 'gsec card' }, h('h4', {}, 'Performance'));
    const bars = h('div', { class: 'statbars' });
    const base = cur.stats;
    const bonus = {
      speed: (upg.engine || 0) * 0.05, accel: (upg.engine || 0) * 0.06,
      grip: (upg.tires || 0) * 0.06, air: (upg.frame || 0) * 0.06,
      weight: -(upg.frame || 0) * 0.04,
    };
    for (const k of ['speed', 'accel', 'grip', 'air', 'weight']) {
      const v = clamp01(base[k] + (bonus[k] || 0));
      bars.appendChild(h('div', { class: 'statbar' },
        h('label', {}, k === 'weight' ? 'MASS' : k),
        h('div', { class: 'track' }, h('div', { class: 'fill' + ((bonus[k] || 0) > 0 ? ' up' : ''), style: `width:${v * 100}%` }))));
    }
    statSec.appendChild(bars);

    // --- upgrades
    const upSec = h('div', { class: 'gsec card' }, h('h4', {}, 'Upgrades'));
    const ups = h('div', { class: 'upg' });
    for (const key in UPGRADE_DEFS) {
      const def = UPGRADE_DEFS[key];
      const lvl = upg[key] || 0;
      const maxed = lvl >= def.costs.length;
      const cost = maxed ? 0 : def.costs[lvl];
      ups.appendChild(h('div', { class: 'upgrow' },
        h('div', { class: 'lab', title: def.desc }, def.name),
        h('div', { class: 'pips' }, ...Array.from({ length: def.costs.length }, (_, i) => h('i', { class: i < lvl ? 'on' : '' }))),
        h('button', { class: 'buybtn' + (maxed ? ' max' : ''), onclick: () => {
          if (maxed) return;
          if (g.save.data.coins < cost) { g.audio.ui('deny'); return; }
          g.save.data.coins -= cost; upg[key] = lvl + 1;
          g.save.mark(); g.save.flush(); g.audio.ui('ok');
          g.bike.setSpec(curId, upg);
          this.refreshGarage(); this.refreshTopbars();
        } }, maxed ? 'MAX' : `◉ ${fmtNum(cost)}`)));
    }
    upSec.appendChild(ups);

    // --- paint
    const paintSec = h('div', { class: 'gsec card' }, h('h4', {}, 'Paint'));
    const sw = h('div', { class: 'swatches' });
    PAINTS.forEach((p, i) => {
      sw.appendChild(h('button', {
        class: 'sw' + (i === (bs.paint ?? 0) ? ' sel' : ''),
        title: p.name,
        style: `background:linear-gradient(135deg,${rgb2css(p.body)} 0 55%,${rgb2css(p.accent)} 55% 78%,${rgb2css(p.trim)} 78% 100%)`,
        onclick: () => { bs.paint = i; g.save.mark(); g.audio.ui('click'); this.refreshGarage(); },
      }));
    });
    paintSec.appendChild(sw);

    // --- rider kit
    const kitSec = h('div', { class: 'gsec card' }, h('h4', {}, 'Rider kit'));
    const kg = h('div', { class: 'kitgrid' });
    for (const part of ['helmet', 'jersey', 'pants', 'goggles']) {
      const col = h('div', { class: 'kitcol' }, h('label', {}, part.toUpperCase()));
      const pick = h('div', { class: 'kitpick' });
      KITS[part].forEach((k, i) => {
        const c = k.col || k.lens;
        const c2 = k.acc || k.strap || c;
        pick.appendChild(h('button', {
          class: 'sw' + (i === (g.save.data.rider[part] ?? 0) ? ' sel' : ''),
          style: `width:22px;height:22px;border-radius:6px;background:linear-gradient(135deg,${rgb2css(c)} 0 60%,${rgb2css(c2)} 60% 100%)`,
          title: k.name,
          onclick: () => { g.save.data.rider[part] = i; g.save.mark(); g.audio.ui('click'); this.refreshGarage(); },
        }));
      });
      col.appendChild(pick);
      kg.appendChild(col);
    }
    kitSec.appendChild(kg);

    side.append(bikeSec, statSec, upSec, paintSec, kitSec);
    const travel = Math.round((cur.susTravel + (upg.suspension || 0) * 0.02) * 1000);
    this.gName.querySelector('.gspec').innerHTML = [
      ['MASS', `${cur.mass} kg`], ['TORQUE', `${cur.torque} Nm`],
      ['TRAVEL', `${travel} mm`], ['TOP', `${Math.round(cur.topSpeed * 3.6)} km/h`],
    ].map(([k, v]) => `<span><i>${k}</i>${v}</span>`).join('');
  }

  // ======================================================================
  buildSettings() {
    const g = this.g;
    const wrap = h('div', { class: 'panelwrap' });
    this.setBody = h('div', { class: 'pbody' });
    wrap.append(
      h('div', { class: 'phead' },
        h('div', {}, h('div', { class: 'kicker' }, 'TUNING'), h('h2', {}, 'SETTINGS'))),
      this.setBody,
      h('div', { class: 'pfoot' },
        this.btn('BACK', () => { g.audio.ui('back'); g.setState(g.prevState === STATE.PAUSE ? STATE.PAUSE : STATE.MENU); }, 'ghost', 'ESC'),
        h('div', { class: 'spacer' }),
        this.btn('RESET PROGRESS', () => this.confirm(
          'Erase everything?',
          'All progress, times, medals, coins and unlocked bikes go. This cannot be undone.',
          'ERASE', () => {
            g.save.reset();
            g.input.binds = structuredClone(DEFAULT_BINDS);
            g.bike.setSpec(g.save.data.bike, g.save.bikeState(g.save.data.bike).upgrades);
            g.applySettings();
            g.toast('PROGRESS ERASED', 'Back to the start', '#ff7a1a');
            g.setState(STATE.MENU);
          }), 'ghost')),
    );
    return wrap;
  }

  refreshSettings() {
    const g = this.g, s = g.save.s;
    const body = this.setBody;
    body.innerHTML = '';
    const grid = h('div', { class: 'setgrid' });

    const seg = (label, desc, key, opts) => h('div', { class: 'setrow' },
      h('div', { class: 'lab' }, label, desc ? h('span', {}, desc) : null),
      h('div', { class: 'seg' }, ...opts.map(([v, l]) => h('button', {
        class: s[key] === v ? 'on' : '',
        onclick: () => {
          s[key] = v; g.save.mark(); g.applySettings(); g.audio.ui('click');
          // picking a quality by hand means the player has made the call: stop
          // the frame-time governor from overriding it
          if (key === 'quality') g.perfLocked = true;
          this.refreshSettings();
        },
      }, l))));

    const slider = (label, desc, key, min = 0, max = 1, step = 0.05) => {
      const out = h('span', { class: 'mono', style: 'width:38px;text-align:right;font-size:11px;color:var(--dim)' },
        typeof s[key] === 'number' ? Math.round(s[key] * 100) + '%' : '');
      return h('div', { class: 'setrow' },
        h('div', { class: 'lab' }, label, desc ? h('span', {}, desc) : null),
        h('input', {
          type: 'range', min, max, step, value: s[key],
          oninput: (e) => { s[key] = parseFloat(e.target.value); out.textContent = Math.round(s[key] * 100) + '%'; g.save.mark(); g.applySettings(); },
        }), out);
    };

    const gfx = h('div', { class: 'gsec card' }, h('h4', {}, 'Graphics'),
      seg('Quality', 'Resolution, bloom and particle budget', 'quality',
        [['low', 'LOW'], ['medium', 'MED'], ['high', 'HIGH'], ['ultra', 'ULTRA']]),
      slider('Bloom', 'Glow around bright areas', 'bloom'),
      slider('God rays', 'Shafts of light from the sun', 'godrays'),
      slider('Motion blur', 'Smear at speed', 'motionBlur'),
      slider('Chromatic', 'Lens colour fringing', 'chroma'),
      slider('Film grain', '', 'grain'),
      slider('Vignette', '', 'vignette'),
      slider('Lens dirt', '', 'dirtyLens'),
    );
    const cam = h('div', { class: 'gsec card' }, h('h4', {}, 'Camera & audio'),
      slider('Field of view', 'Lower pulls the camera in', 'fov', 0.7, 1.4, 0.05),
      slider('Screen shake', '', 'shake'),
      slider('Master volume', '', 'master'),
      slider('Effects', '', 'sfx'),
      slider('Music', '', 'music'),
      seg('Speed units', '', 'units', [['kmh', 'KM/H'], ['mph', 'MPH']]),
      seg('Ghost rider', 'Replay of your best run', 'showGhost', [[1, 'ON'], [0, 'OFF']]),
    );

    const keys = h('div', { class: 'gsec card' }, h('h4', {}, 'Controls'));
    const binds = g.input.binds;
    const labels = {
      throttle: 'Throttle', brake: 'Brake / reverse', leanBack: 'Lean back', leanFwd: 'Lean forward',
      pump: 'Preload / hop', reset: 'Respawn', camera: 'Camera', pause: 'Pause',
    };
    for (const act in labels) {
      const cap = h('button', { class: 'keycap', onclick: (e) => {
        this.listening = { act, el: e.target };
        e.target.classList.add('listening');
        e.target.textContent = 'PRESS…';
      } }, keyName(binds[act] && binds[act][0]));
      keys.appendChild(h('div', { class: 'setrow' }, h('div', { class: 'lab' }, labels[act]), cap));
    }
    keys.appendChild(h('div', { class: 'setrow' },
      h('div', { class: 'lab' }, 'Reset bindings'),
      h('button', { class: 'buybtn', onclick: () => {
        g.input.binds = structuredClone(DEFAULT_BINDS);
        g.save.data.binds = g.input.binds; g.save.mark(); this.refreshSettings();
      } }, 'DEFAULTS')));

    grid.append(gfx, cam, keys);
    body.appendChild(grid);
  }

  handleKeyBinding(code) {
    if (!this.listening) return false;
    const { act, el } = this.listening;
    this.g.input.bindKey(act, code);
    this.g.save.data.binds = this.g.input.binds;
    this.g.save.mark();
    el.classList.remove('listening');
    el.textContent = keyName(code);
    this.listening = null;
    return true;
  }

  // The viewer frame refuses window.confirm, and a browser dialog would look
  // wrong here anyway, so destructive actions get their own panel.
  confirm(title, body, okLabel, onOk) {
    const g = this.g;
    if (this.modal) this.modal.remove();
    const close = () => { this.modal.remove(); this.modal = null; };
    const card = h('div', { class: 'confirmcard card' },
      h('div', { class: 'kicker', style: 'color:#ff5a3c' }, 'ARE YOU SURE'),
      h('h2', {}, title),
      h('p', { class: 'sub' }, body),
      h('div', { class: 'pausebtns' },
        this.btn(okLabel, () => { close(); onOk(); }, 'danger'),
        this.btn('CANCEL', () => { g.audio.ui('back'); close(); }, 'ghost')));
    this.modal = h('div', { class: 'modal', onclick: (e) => { if (e.target === this.modal) close(); } }, card);
    this.root.appendChild(this.modal);
    g.audio.ui('deny');
  }

  // ======================================================================
  buildHowTo() {
    const g = this.g;
    const wrap = h('div', { class: 'panelwrap' });
    const card = (title, rows) => h('div', { class: 'howcard card' }, h('h4', {}, title),
      h('ul', {}, ...rows.map(([k, v]) => h('li', {}, h('b', {}, k), v))));
    wrap.append(
      h('div', { class: 'phead' },
        h('div', {}, h('div', { class: 'kicker' }, 'BRIEFING'), h('h2', {}, 'HOW TO RIDE'))),
      h('div', { class: 'pbody' },
        h('div', { class: 'howgrid' },
          card('Controls', [
            ['W / ↑', 'Throttle. In mud, feather it — wheelspin digs you in.'],
            ['S / ↓', 'Brake. Hold with no throttle to reverse out of a hole.'],
            ['A / D', 'Shift your weight. On the ground it loads the suspension; in the air it rotates the bike.'],
            ['SPACE', 'Preload the suspension, then release for a bunny hop off the lip.'],
            ['R', 'Respawn at the last checkpoint.'],
            ['ESC', 'Pause.'],
          ]),
          card('Riding well', [
            ['LIPS', 'Pump just before the lip for extra pop.'],
            ['LANDING', 'Match the bike to the slope. A flat landing on a steep face costs you everything.'],
            ['MUD', 'Soft ground deforms. Your ruts stay, and they bite on the next lap.'],
            ['WATER', 'Hit it fast and light or you will bog down.'],
            ['WHEELIE', 'Lean back under power to loft the front over logs and steps.'],
          ]),
          card('Scoring', [
            ['FLIPS', 'Full rotations in the air. Backflips score, doubles score more.'],
            ['WHIP', 'Hold a lean at the apex without completing a rotation.'],
            ['TUCK', 'Hold preload in the air for a tuck no-hander.'],
            ['COMBO', 'Chain tricks without touching down to raise the multiplier.'],
            ['LANDING', 'Clean landings bank the combo. Crashing loses it.'],
          ]),
          card('Gamepad', [
            ['RT', 'Throttle'], ['LT', 'Brake'], ['STICK', 'Weight shift'],
            ['A', 'Preload'], ['START', 'Pause'], ['BACK', 'Respawn'],
          ]))),
      h('div', { class: 'pfoot' },
        this.btn('BACK', () => { g.audio.ui('back'); g.setState(STATE.MENU); }, 'ghost', 'ESC')),
    );
    return wrap;
  }

  // ======================================================================
  buildStats() {
    const g = this.g;
    const wrap = h('div', { class: 'panelwrap' });
    this.statsBody = h('div', { class: 'pbody' });
    wrap.append(
      h('div', { class: 'phead' }, h('div', {}, h('div', { class: 'kicker' }, 'LOGBOOK'), h('h2', {}, 'STATS'))),
      this.statsBody,
      h('div', { class: 'pfoot' }, this.btn('BACK', () => { g.audio.ui('back'); g.setState(STATE.MENU); }, 'ghost', 'ESC')),
    );
    return wrap;
  }

  refreshStats() {
    const g = this.g, st = g.save.data.stats;
    const b = this.statsBody;
    b.innerHTML = '';
    const grid = h('div', { class: 'rgrid' });
    const S = (l, v) => h('div', { class: 'rstat' }, h('div', { class: 'l' }, l), h('div', { class: 'v' }, v));
    grid.append(
      S('DISTANCE', `${(st.distance / 1000).toFixed(2)} km`),
      S('AIR TIME', `${st.airTime.toFixed(1)} s`),
      S('BEST AIR', `${st.bestAir.toFixed(1)} m`),
      S('TOP SPEED', `${Math.round(st.topSpeed)}`),
      S('CRASHES', fmtNum(st.crashes)),
      S('PLAY TIME', fmtTime(st.playTime)),
      S('COINS', fmtNum(g.save.data.coins)),
      S('STARS', `${g.starCount()}`),
    );
    const list = h('div', { class: 'rlist' });
    for (const t of TRAILS) {
      const rec = g.save.data.trails[t.id] || {};
      list.appendChild(h('div', { class: 'rrow' + (rec.cleared ? ' done' : '') },
        h('div', { class: 'tick' }, rec.cleared ? '✓' : ''),
        h('div', { style: 'flex:1' }, t.name),
        h('div', { class: 'mono', style: 'color:var(--dim);font-size:11px' },
          `${rec.runs || 0} runs · ${rec.crashes || 0} crashes`),
        h('div', { class: 'amt' }, rec.best ? fmtTime(rec.best) : '—')));
    }
    b.append(grid, h('div', { style: 'height:16px' }), list);
  }

  // ======================================================================
  buildPause() {
    const g = this.g;
    const card = h('div', { class: 'pausecard card' },
      h('div', { class: 'kicker' }, 'PAUSED'),
      h('h2', {}, 'TAKE A BREATH'),
      h('p', { class: 'sub' }, 'The trail will wait.'),
      h('div', { class: 'pausebtns' },
        this.btn('RESUME', () => { g.audio.ui('ok'); g.setState(STATE.PLAY); }, 'primary', 'ESC'),
        this.btn('RESTART', () => { g.audio.ui('click'); g.restart(); }, '', 'R'),
        this.btn('SETTINGS', () => { g.audio.ui('click'); g.setState(STATE.SETTINGS); }),
        this.btn('QUIT TO TRAILS', () => { g.audio.ui('back'); g.setState(STATE.SELECT); })));
    return card;
  }

  // ======================================================================
  buildResults() {
    this.resCard = h('div', { class: 'resultcard card' });
    return this.resCard;
  }

  fillResults() {
    const g = this.g, r = g.results;
    if (!r) return;
    const trail = TRAILS.find((t) => t.id === r.trail);
    const c = this.resCard;
    c.innerHTML = '';
    const medalEl = h('div', { class: 'medal ' + (r.medal || 'none') }, (r.medal || 'NO').toUpperCase());
    c.append(
      h('div', { class: 'rhead' }, medalEl,
        h('div', { class: 'ti' },
          h('h2', {}, r.medal ? `${r.medal.toUpperCase()} MEDAL` : 'TRAIL COMPLETE'),
          h('p', {}, `${trail.name} · ${r.crashes === 0 ? 'clean run' : `${r.crashes} crash${r.crashes > 1 ? 'es' : ''}`}`))),
      h('div', { class: 'rgrid' },
        h('div', { class: 'rstat' }, h('div', { class: 'l' }, 'TIME'),
          h('div', { class: 'v' + (r.isPB ? ' pb' : '') }, fmtTime(r.time))),
        h('div', { class: 'rstat' }, h('div', { class: 'l' }, 'STYLE'),
          h('div', { class: 'v' }, fmtNum(r.score))),
        h('div', { class: 'rstat' }, h('div', { class: 'l' }, 'BEST COMBO'),
          h('div', { class: 'v' }, `${r.bestCombo}x`)),
        h('div', { class: 'rstat' }, h('div', { class: 'l' }, 'BIGGEST AIR'),
          h('div', { class: 'v' }, `${r.bestAir.toFixed(1)}m`))),
      r.isPB ? h('div', { class: 'badge new', style: 'margin-bottom:14px' }, 'NEW PERSONAL BEST') : null,
      h('div', { class: 'rlist' }, ...r.objectives.map((o) =>
        h('div', { class: 'rrow' + (o.done ? ' done' : '') },
          h('div', { class: 'tick' }, o.done ? '✓' : ''),
          h('div', { style: 'flex:1' }, o.label),
          o.already && !o.done ? h('div', { class: 'badge' }, 'DONE BEFORE') : null))),
      h('div', { class: 'payout' },
        h('div', { class: 'pr' }, h('span', {}, 'Trail reward'), h('span', {}, `◉ ${fmtNum(r.breakdown.base)}`)),
        h('div', { class: 'pr' }, h('span', {}, 'Style bonus'), h('span', {}, `◉ ${fmtNum(r.breakdown.style)}`)),
        r.breakdown.clean ? h('div', { class: 'pr' }, h('span', {}, 'Clean run'), h('span', {}, `◉ ${fmtNum(r.breakdown.clean)}`)) : null,
        r.breakdown.first ? h('div', { class: 'pr' }, h('span', {}, 'First clear'), h('span', {}, `◉ ${fmtNum(r.breakdown.first)}`)) : null,
        h('div', { class: 'pr total' }, h('span', {}, 'EARNED'), h('span', {}, `◉ ${fmtNum(r.coins)}`))),
      h('div', { class: 'pfoot', style: 'padding-top:0' },
        this.btn('RIDE AGAIN', () => { g.audio.ui('ok'); g.restart(); }, 'primary', 'R'),
        this.btn('TRAILS', () => { g.audio.ui('back'); g.setState(STATE.SELECT); }),
        this.btn('GARAGE', () => { g.audio.ui('click'); g.setState(STATE.GARAGE); })),
    );
  }

  // ======================================================================
  // HUD
  buildHUD() {
    const hud = this.hud = h('div', { id: 'hud' });
    this.elTimer = h('div', { class: 'timer' }, '0:00.00');
    this.elDelta = h('div', { class: 'delta' });
    this.elCps = h('div', { class: 'cps' });
    this.elScore = h('div', { class: 'v' }, '0');
    this.elCombo = h('div', { class: 'combo' }, '');
    this.elGear = h('div', { class: 'g' }, '1');
    this.speedCanvas = h('canvas', { width: 264, height: 264 });
    this.elSpeed = h('b', {}, '0');
    this.elUnit = h('span', {}, 'KM/H');
    this.elAir = h('div', { class: 'f', style: 'height:0%' });
    this.elProgFill = h('div', { class: 'fill', style: 'width:0%' });
    this.elProgMe = h('div', { class: 'me', style: 'left:0%' });
    this.elProgMarks = h('div', {});
    this.elTrailName = h('span', {}, '');
    this.elDist = h('span', {}, '');
    this.popups = h('div', { id: 'popups' });
    this.toasts = h('div', { id: 'toasts' });
    this.countdownEl = h('div', { id: 'countdown' }, h('div', { class: 'n' }, ''));
    this.countdownEl.style.display = 'none';

    hud.append(
      h('div', { class: 'hud-tl' },
        h('div', { class: 'hbox' }, h('small', {}, 'TIME'), this.elTimer, this.elDelta),
        h('div', { class: 'hbox', style: 'padding:9px 13px' }, this.elCps)),
      h('div', { class: 'hud-tr' },
        h('div', { class: 'hbox scorebox' }, h('div', { class: 'l' }, 'STYLE'), this.elScore, this.elCombo)),
      h('div', { class: 'hud-br' },
        h('div', { class: 'airbar' }, this.elAir),
        h('div', { class: 'gearbox' }, this.elGear, h('div', { class: 'l' }, 'GEAR')),
        h('div', { class: 'speedo' }, this.speedCanvas,
          h('div', { class: 'num' }, this.elSpeed, this.elUnit))),
      h('div', { class: 'progress' },
        h('div', { class: 'track' }, this.elProgFill, this.elProgMarks, this.elProgMe),
        h('div', { class: 'lbl' }, this.elTrailName, this.elDist)),
      this.popups, this.toasts, this.countdownEl,
    );
    return hud;
  }

  updateHUD(dt) {
    const g = this.g;
    if (!g.terrain) return;
    const playing = g.state === STATE.PLAY || g.state === STATE.CRASH || g.state === STATE.COUNTDOWN;
    if (!playing) { this.countdownEl.style.display = 'none'; return; }

    const bike = g.bike, t = g.terrain;
    this.elTimer.textContent = fmtTime(g.runTime);
    const rec = g.save.data.trails[g.trail.id] || {};
    if (rec.best) {
      const prog = clamp01((bike.body.x - t.startX) / (t.finishX - t.startX));
      const expected = rec.best * prog;
      const d = g.runTime - expected;
      this.elDelta.textContent = (d <= 0 ? '−' : '+') + fmtTime(Math.abs(d)).replace(/^0:/, '');
      this.elDelta.className = 'delta ' + (d <= 0 ? 'ahead' : 'behind');
    } else this.elDelta.textContent = '';

    // checkpoints
    const n = t.checkpoints.length;
    if (this.elCps.childElementCount !== n) {
      this.elCps.innerHTML = '';
      for (let i = 0; i < n; i++) this.elCps.appendChild(h('i', {}));
    }
    [...this.elCps.children].forEach((e, i) => e.classList.toggle('on', i < g.checkpoint));

    this.elScore.textContent = fmtNum(g.tricks.displayScore);
    const combo = g.tricks.combo;
    this.elCombo.textContent = combo > 1 ? `${combo}x CHAIN · ${g.tricks.multiplier.toFixed(1)}×` : '';
    this.elCombo.classList.toggle('on', combo > 1);

    const mph = g.save.s.units === 'mph';
    const spd = bike.speedKmh * (mph ? 0.6214 : 1);
    this.elSpeed.textContent = Math.round(spd);
    this.elUnit.textContent = mph ? 'MPH' : 'KM/H';
    this.elGear.textContent = bike.spec.electric ? 'E' : bike.gear;
    this.drawSpeedo(bike);

    const airPct = clamp01(bike.airHeight / 12) * 100;
    this.elAir.style.height = airPct + '%';

    const prog = clamp01((bike.body.x - t.startX) / (t.finishX - t.startX));
    this.elProgFill.style.width = prog * 100 + '%';
    this.elProgMe.style.left = prog * 100 + '%';
    if (this.elProgMarks.childElementCount !== n) {
      this.elProgMarks.innerHTML = '';
      for (const cp of t.checkpoints) {
        const p = clamp01((cp.x - t.startX) / (t.finishX - t.startX));
        this.elProgMarks.appendChild(h('div', { class: 'mk', style: `left:${p * 100}%` }));
      }
    }
    [...this.elProgMarks.children].forEach((e, i) => e.classList.toggle('on', i < g.checkpoint));
    this.elTrailName.textContent = g.trail.name.toUpperCase();
    this.elDist.textContent = `${Math.round((t.finishX - bike.body.x))} M TO GO`;

    // countdown
    if (g.state === STATE.COUNTDOWN && g.countdown > 0) {
      this.countdownEl.style.display = 'flex';
      const n2 = Math.ceil(g.countdown - 0.2);
      const el = this.countdownEl.firstChild;
      const txt = n2 <= 0 ? 'GO' : String(n2);
      if (el.textContent !== txt) {
        el.textContent = txt;
        el.style.animation = 'none'; void el.offsetWidth;
        el.style.animation = 'fade .3s ease both';
        g.audio.tone({ freq: txt === 'GO' ? 880 : 440, vol: 0.09, decay: 0.3, type: 'triangle' });
      }
    } else this.countdownEl.style.display = 'none';

    this.syncPopups();
    this.syncToasts();
  }

  drawSpeedo(bike) {
    const c = this.speedCanvas.getContext('2d');
    const W = this.speedCanvas.width, H = this.speedCanvas.height;
    c.clearRect(0, 0, W, H);
    const cx = W / 2, cy = H / 2, R = W * 0.42;
    const a0 = Math.PI * 0.75, a1 = Math.PI * 2.25;
    // track
    c.lineWidth = W * 0.052; c.lineCap = 'round';
    c.strokeStyle = 'rgba(255,255,255,.09)';
    c.beginPath(); c.arc(cx, cy, R, a0, a1); c.stroke();
    // rpm fill
    const rpm = clamp01(bike.rpm);
    const grad = c.createLinearGradient(0, 0, W, H);
    grad.addColorStop(0, '#ff7a1a'); grad.addColorStop(0.7, '#ffb347'); grad.addColorStop(1, '#ff3a2a');
    c.strokeStyle = grad;
    c.beginPath(); c.arc(cx, cy, R, a0, a0 + (a1 - a0) * rpm); c.stroke();
    // redline arc
    c.lineWidth = W * 0.016;
    c.strokeStyle = 'rgba(255,58,42,.65)';
    c.beginPath(); c.arc(cx, cy, R * 1.12, a0 + (a1 - a0) * 0.86, a1); c.stroke();
    // ticks
    c.strokeStyle = 'rgba(255,255,255,.25)'; c.lineWidth = W * 0.008;
    for (let i = 0; i <= 10; i++) {
      const a = a0 + (a1 - a0) * (i / 10);
      const r0 = R * 0.80, r1 = R * (i % 5 === 0 ? 0.66 : 0.73);
      c.beginPath();
      c.moveTo(cx + Math.cos(a) * r0, cy + Math.sin(a) * r0);
      c.lineTo(cx + Math.cos(a) * r1, cy + Math.sin(a) * r1);
      c.stroke();
    }
    // slip indicator
    const slip = bike.wheelSlipAmount();
    if (slip > 0.05) {
      c.strokeStyle = `rgba(255,90,60,${0.25 + slip * 0.6})`;
      c.lineWidth = W * 0.02;
      c.beginPath(); c.arc(cx, cy, R * 1.2, a0, a0 + (a1 - a0) * slip); c.stroke();
    }
  }

  syncPopups() {
    const list = this.g.popups;
    const el = this.popups;
    while (el.childElementCount > list.length) el.removeChild(el.lastChild);
    while (el.childElementCount < list.length) el.appendChild(h('div', { class: 'pop' }));
    list.forEach((p, i) => {
      const e = el.children[i];
      const a = clamp01(p.life / p.maxLife);
      e.className = 'pop' + (p.big ? ' big' : '');
      e.style.color = p.color;
      e.style.opacity = a < 0.3 ? a / 0.3 : 1;
      e.style.transform = `translateY(${-p.y * 22}px) scale(${lerp(1.18, 1, clamp01((p.maxLife - p.life) * 5))})`;
      const txt = p.text + (p.points ? ` ${p.points > 0 ? '+' : ''}${fmtNum(p.points)}` : '');
      if (e.dataset.txt !== txt) {
        e.dataset.txt = txt;
        e.innerHTML = '';
        e.append(document.createTextNode(p.text));
        if (p.points) e.appendChild(h('span', { class: 'pts' }, `${p.points > 0 ? '+' : ''}${fmtNum(p.points)}`));
        if (p.combo > 1) e.appendChild(h('span', { class: 'cx' }, `${p.combo}x`));
      }
    });
  }

  syncToasts() {
    const list = this.g.toasts;
    const el = this.toasts;
    while (el.childElementCount > list.length) el.removeChild(el.lastChild);
    while (el.childElementCount < list.length) el.appendChild(h('div', { class: 'toast' }, h('b', {}), h('span', {})));
    list.forEach((t, i) => {
      const e = el.children[i];
      e.firstChild.textContent = t.title;
      e.firstChild.style.color = t.color || '#fff';
      e.lastChild.textContent = t.sub || '';
      const a = clamp01(t.life / 0.5);
      e.style.opacity = a;
    });
  }

  // ======================================================================
  buildTouch() {
    const t = this.touch = h('div', { id: 'touch' });
    const g = this.g;
    const mk = (id, label, set) => {
      const b = h('div', { class: 'tbtn', id }, label);
      const on = (e) => { e.preventDefault(); b.classList.add('press'); set(1); g.input.touch.active = true; };
      const off = (e) => { e.preventDefault(); b.classList.remove('press'); set(0); };
      b.addEventListener('touchstart', on, { passive: false });
      b.addEventListener('touchend', off, { passive: false });
      b.addEventListener('touchcancel', off, { passive: false });
      b.addEventListener('mousedown', on);
      b.addEventListener('mouseup', off);
      b.addEventListener('mouseleave', off);
      return b;
    };
    const T = g.input.touch;
    t.append(
      mk('t-gas', 'GAS', (v) => { T.throttle = v; }),
      mk('t-brake', 'BRK', (v) => { T.brake = v; }),
      mk('t-left', '◀', (v) => { T.lean = -v; }),
      mk('t-right', '▶', (v) => { T.lean = v; }),
      mk('t-pump', 'HOP', (v) => { T.pump = v; }),
      mk('t-pause', '❚❚', (v) => { if (v) g.setState(g.state === STATE.PAUSE ? STATE.PLAY : STATE.PAUSE); }),
    );
    return t;
  }
}

function keyName(code) {
  if (!code) return '—';
  return code
    .replace('Key', '').replace('Digit', '')
    .replace('Arrow', '')
    .replace('ShiftLeft', 'L-SHIFT').replace('ShiftRight', 'R-SHIFT')
    .replace('Space', 'SPACE').replace('Escape', 'ESC')
    .toUpperCase();
}
