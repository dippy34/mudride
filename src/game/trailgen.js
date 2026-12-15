// ---------------------------------------------------------------------------
// MUDRIDE — trail construction
//
// A trail is written as a sequence of feature tokens. The painter walks a
// cursor along the heightfield writing the designed surface, materials, mud,
// water, voids and props. Noise detail is seeded, so a trail is identical
// every run but still feels hand-irregular.
// ---------------------------------------------------------------------------
import { Terrain, MAT } from '../sim/terrain.js';
import { clamp, clamp01, lerp, smoothstep, smootherstep, rng, fbm1, noise1, TAU } from '../core/math.js';

class Painter {
  constructor(terrain, seed, biome) {
    this.t = terrain;
    this.x = 0;
    this.y = terrain.length * 0.06 + 40; // start high; trails run downhill
    this.r = rng(seed);
    this.biome = biome;
    this.mat = biome.groundMat ?? MAT.DIRT;
    this.mud = biome.mud ?? 0.2;
    this.wet = biome.wet ?? 0.2;
    this.roughness = biome.roughness ?? 1;
    this.lastFeature = null;
  }

  // write a span using a height function of local t in [0,1]
  span(len, fn, opts = {}) {
    const t = this.t;
    const x0 = this.x, x1 = this.x + len;
    const mat = opts.mat ?? this.mat;
    const mud = opts.mud ?? this.mud;
    const wet = opts.wet ?? this.wet;
    const rough = (opts.rough ?? 1) * this.roughness;
    const seed = this.r() * 1000;
    t.setRange(x0, x1, (i, x, lt) => {
      let h = fn(lt, x - x0, len);
      if (rough > 0) {
        h += fbm1(x * 0.55 + seed, 3) * 0.055 * rough;
        h += fbm1(x * 2.3 + seed * 2, 2) * 0.016 * rough;
      }
      t.base[i] = h;
      t.mat[i] = mat;
      t.mud[i] = clamp01(mud + (opts.mudVar ? noise1(x * 0.3 + seed) * opts.mudVar : 0));
      t.wet[i] = clamp01(wet);
    });
    this.x = x1;
    return this;
  }

  flat(len, opts) {
    const y0 = this.y;
    return this.span(len, () => y0, opts);
  }

  slope(len, drop, opts) {
    const y0 = this.y;
    this.y = y0 - drop;
    const y1 = this.y;
    return this.span(len, (t) => lerp(y0, y1, smootherstep(0, 1, t)), opts);
  }

  ramp(len, drop, opts) {   // linear, for straight descents
    const y0 = this.y;
    this.y = y0 - drop;
    const y1 = this.y;
    return this.span(len, (t) => lerp(y0, y1, t), opts);
  }

  // rolling terrain with multiple sine/noise octaves
  // Rolling ground, measured in wavelength rather than frequency because the
  // thing that matters is crest radius: lambda^2 / (4 pi^2 A). Below about
  // 20 m of radius the bike leaves the ground at trail speed whether the rider
  // wants it to or not, so these stay long and low and reward pumping.
  rollers(len, drop, amp = 0.8, wave = 26, opts) {
    const y0 = this.y;
    this.y = y0 - drop;
    const y1 = this.y;
    const ph = this.r() * TAU;
    const k = TAU / Math.max(8, wave);
    return this.span(len, (t, lx) => {
      const base = lerp(y0, y1, smootherstep(0, 1, t));
      const env = Math.sin(t * Math.PI) ** 0.4;
      return base
        + Math.sin(lx * k + ph) * amp * env
        + Math.sin(lx * k * 1.73 + ph * 1.7) * amp * 0.17 * env
        + Math.sin(lx * k * 0.41 + ph * 0.6) * amp * 0.42 * env;
    }, opts);
  }

  // tight consecutive bumps
  // Whoops are meant to be skimmed or rolled, not launched off every crest, so
  // the crest is flattened against the trough with a raised cosine power.
  whoops(count, spacing = 4.2, amp = 0.75, drop = 0, opts) {
    const len = count * spacing;
    const y0 = this.y;
    this.y = y0 - drop;
    const y1 = this.y;
    return this.span(len, (t, lx) => {
      const base = lerp(y0, y1, t);
      const p = (lx / spacing) * TAU;
      const env = smoothstep(0, 0.12, t) * (1 - smoothstep(0.88, 1, t));
      const shape = Math.pow((1 - Math.cos(p)) * 0.5, 1.45);
      return base + shape * amp * env;
    }, opts);
  }

  // launch ramp: smooth transition up to `angle` at the lip
  kicker(len, height, opts = {}) {
    const y0 = this.y;
    const curve = opts.curve ?? 2.1;
    this.y = y0 + height;
    const y1 = this.y;
    this.span(len, (t) => y0 + (y1 - y0) * Math.pow(t, curve), { rough: 0.25, ...opts });
    this.t.markers.push({ x: this.x, type: 'lip', y: this.y });
    return this;
  }

  // landing ramp (down-slope receiving a jump)
  // A landing is a ramp, not a shelf. Keeping the face steep and straight for
  // most of its length is what makes a jump forgiving: come up short and you
  // catch the top of the face, overshoot and you are still on it. The old
  // shape flattened out within a couple of metres of the rim, which meant a
  // 30% overshoot was a flat landing and a broken collarbone.
  landing(len, drop, opts = {}) {
    const y0 = this.y;
    const face = Math.max(drop, len * 0.42);          // at least ~23 degrees
    this.y = y0 - face;
    const y1 = this.y;
    return this.span(len, (t) => {
      // steep straight face for 74% of it, then a transition into the runout
      const f = t < 0.74
        ? (t / 0.74) * 0.88
        : 0.88 + smoothstep(0, 1, (t - 0.74) / 0.26) * 0.12;
      return y0 + (y1 - y0) * f;
    }, { rough: 0.4, ...opts });
  }

  // a gap of empty air; `deep` = how far the void floor sits below
  // A take-off is packed by every rider who has used it, so the run-up to a
  // gap is firm ground even when the rest of the trail is a bog. Without this
  // there is no way to build the speed the gap needs.
  firmApproach(lipX, len = 30) {
    const t = this.t;
    const i0 = Math.max(0, Math.round((lipX - len) / t.res));
    const i1 = Math.min(t.n - 1, Math.round(lipX / t.res));
    for (let i = i0; i <= i1; i++) {
      const f = (i - i0) / Math.max(1, i1 - i0);      // 0 far, 1 at the lip
      const k = smoothstep(0, 0.75, f);
      t.mud[i] = Math.min(t.mud[i], lerp(t.mud[i], 0.04, k));
      t.wet[i] = Math.min(t.wet[i], lerp(t.wet[i], 0.15, k));
      if (k > 0.45 && (t.mat[i] === MAT.MUD || t.mat[i] === MAT.SAND || t.mat[i] === MAT.SNOW)) {
        t.mat[i] = MAT.DIRT;
      }
    }
  }

  gap(len, deep = 14, opts = {}) {
    const t = this.t;
    const x0 = this.x, x1 = this.x + len;
    const y0 = this.y;
    t.setRange(x0, x1, (i, x, lt) => {
      const edge = Math.min(lt, 1 - lt);
      const fall = smoothstep(0, 0.06, edge);
      t.base[i] = y0 - deep * fall - fbm1(x * 0.4, 3) * 2 * fall;
      t.mat[i] = opts.mat ?? MAT.ROCK;
      t.mud[i] = 0; t.wet[i] = 0.3;
    });
    t.voids.push({ x0: x0 + len * 0.06, x1: x1 - len * 0.06, deep, rim: y0 });
    this.firmApproach(x0, 52);
    this.x = x1;
    if (opts.label) t.markers.push({ x: x0 + len * 0.5, type: 'gap', label: opts.label, y: y0 });
    return this;
  }

  // vertical drop-off onto a lower shelf
  drop(height, runout = 14, opts = {}) {
    const t = this.t;
    const x0 = this.x;
    const y0 = this.y;
    const lipLen = 1.0;
    this.span(lipLen, () => y0, { rough: 0.2, ...opts });
    const y1 = y0 - height;
    const fallLen = Math.max(1.2, height * 0.12);
    this.span(fallLen, (lt) => lerp(y0, y1, Math.pow(lt, 0.35)), { rough: 0.1, ...opts });
    this.y = y1;
    this.span(runout, (lt) => y1 - lt * runout * 0.06, { rough: 0.6, ...opts });
    this.y = y1 - runout * 0.06;
    t.markers.push({ x: x0, type: 'drop', label: opts.label, y: y0, height });
    return this;
  }

  // step up onto a ledge
  stepUp(height, len = 3, opts) {
    const y0 = this.y;
    this.y = y0 + height;
    const y1 = this.y;
    return this.span(len, (t) => lerp(y0, y1, smoothstep(0.15, 0.85, t)), opts);
  }

  stairs(count, rise = 0.32, run = 0.9, opts = {}) {
    const len = count * run;
    const y0 = this.y;
    this.y = y0 - count * rise;
    return this.span(len, (t, lx) => {
      const step = Math.floor(lx / run);
      const f = (lx % run) / run;
      const nose = smoothstep(0.78, 1.0, f);
      return y0 - (step + nose) * rise;
    }, { rough: 0.12, mat: opts.mat ?? MAT.ROCK, mud: 0.03, ...opts });
  }

  // log or pipe lying across the trail
  log(radius = 0.36, opts = {}) {
    const y0 = this.y;
    const len = radius * 2.9;
    this.span(len, (t, lx) => {
      const d = (lx - len * 0.5) / (radius * 1.45);
      const bump = Math.sqrt(Math.max(0, 1 - d * d)) * radius * 1.45;
      return y0 + bump;
    }, { rough: 0.05, mat: MAT.WOOD, mud: 0.02, ...opts });
    this.t.props.push({ type: 'log', x: this.x - len * 0.5, y: y0, r: radius });
    return this;
  }

  rockGarden(len, intensity = 1, opts) {
    const y0 = this.y;
    const drop = (opts && opts.drop) || len * 0.05;
    this.y = y0 - drop;
    const y1 = this.y;
    const seed = this.r() * 500;
    return this.span(len, (t, lx) => {
      const base = lerp(y0, y1, t);
      let h = 0;
      h += Math.abs(fbm1(lx * 1.9 + seed, 3)) * 0.42 * intensity;
      h += Math.max(0, fbm1(lx * 4.5 + seed * 3, 2)) * 0.2 * intensity;
      return base + h;
    }, { mat: MAT.ROCK, mud: 0.04, rough: 0.5, ...opts });
  }

  // water crossing: a basin filled to `level`
  ford(len, depth = 0.7, opts = {}) {
    const t = this.t;
    const y0 = this.y;
    const x0 = this.x;
    const bedDrop = depth + 0.25;
    this.span(len, (lt) => y0 - Math.sin(lt * Math.PI) ** 0.8 * bedDrop, {
      mat: opts.bedMat ?? MAT.SAND, mud: 0.6, wet: 1, rough: 0.5, ...opts,
    });
    t.water.push({ x0: x0 + len * 0.04, x1: this.x - len * 0.04, level: y0 - bedDrop + depth, depth, flow: opts.flow ?? 0.25 });
    return this;
  }

  // deep mud bog: soft, wet, slow
  bog(len, opts = {}) {
    const y0 = this.y;
    const drop = opts.drop ?? len * 0.02;
    this.y = y0 - drop;
    const y1 = this.y;
    const seed = this.r() * 300;
    this.span(len, (t, lx) => lerp(y0, y1, t) + fbm1(lx * 0.8 + seed, 3) * 0.22 - 0.12, {
      mat: MAT.MUD, mud: opts.mud ?? 0.95, wet: opts.wet ?? 0.9, rough: 1.4, mudVar: 0.06, ...opts,
    });
    const t = this.t;
    if (opts.puddles !== false) {
      // standing water in the ruts
      const n = Math.max(1, Math.floor(len / 22));
      for (let i = 0; i < n; i++) {
        const px = this.x - len + (i + 0.3 + this.r() * 0.4) * (len / n);
        const pw = 4 + this.r() * 7;
        const lvl = this.t.baseAt(px) + 0.04;
        t.water.push({ x0: px, x1: px + pw, level: lvl, depth: 0.12, flow: 0, puddle: true });
      }
    }
    return this;
  }

  bridge(len, opts = {}) {
    const y0 = this.y;
    const t = this.t;
    const x0 = this.x;
    const sag = opts.sag ?? 0.25;
    this.span(len, (lt) => y0 - Math.sin(lt * Math.PI) * sag, {
      mat: opts.mat ?? MAT.WOOD, mud: 0, wet: this.wet * 0.5, rough: 0.08,
    });
    t.props.push({ type: 'bridge', x: x0, x1: this.x, y: y0, sag, style: opts.style ?? 'plank' });
    return this;
  }

  berm(len, height = 1.6, opts) {
    const y0 = this.y;
    return this.span(len, (t) => y0 + Math.sin(t * Math.PI) * height * 0.0, opts) // berms read as banking; height used by renderer
      , this.t.props.push({ type: 'berm', x: this.x - len, x1: this.x, h: height }), this;
  }

  checkpoint(label) {
    this.t.markers.push({ x: this.x, type: 'checkpoint', y: this.y, label });
    return this;
  }

  prop(type, extra = {}) {
    this.t.props.push({ type, x: this.x, y: this.y, ...extra });
    return this;
  }

  set(opts) {
    if (opts.mat !== undefined) this.mat = opts.mat;
    if (opts.mud !== undefined) this.mud = opts.mud;
    if (opts.wet !== undefined) this.wet = opts.wet;
    if (opts.rough !== undefined) this.roughness = opts.rough;
    return this;
  }
}

// --- feature interpreter ----------------------------------------------------
const OPS = {
  flat: (p, a) => p.flat(a.len ?? 20, a),
  slope: (p, a) => p.slope(a.len ?? 30, a.drop ?? 6, a),
  ramp: (p, a) => p.ramp(a.len ?? 30, a.drop ?? 6, a),
  rollers: (p, a) => p.rollers(a.len ?? 60, a.drop ?? 8, a.amp ?? 0.8, a.wave ?? (a.freq ? 1 / a.freq : 26), a),
  whoops: (p, a) => p.whoops(a.count ?? 6, a.spacing ?? 4.2, a.amp ?? 0.75, a.drop ?? 0, a),
  kicker: (p, a) => p.kicker(a.len ?? 6, a.height ?? 1.4, a),
  landing: (p, a) => p.landing(a.len ?? 16, a.drop ?? 3, a),
  gap: (p, a) => p.gap(a.len ?? 10, a.deep ?? 14, a),
  drop: (p, a) => p.drop(a.height ?? 4, a.runout ?? 14, a),
  stepUp: (p, a) => p.stepUp(a.height ?? 1, a.len ?? 3, a),
  stairs: (p, a) => p.stairs(a.count ?? 10, a.rise ?? 0.32, a.run ?? 0.9, a),
  log: (p, a) => p.log(a.radius ?? 0.36, a),
  rocks: (p, a) => p.rockGarden(a.len ?? 24, a.intensity ?? 1, a),
  ford: (p, a) => p.ford(a.len ?? 14, a.depth ?? 0.7, a),
  bog: (p, a) => p.bog(a.len ?? 40, a),
  bridge: (p, a) => p.bridge(a.len ?? 18, a),
  cp: (p, a) => p.checkpoint(a.label),
  prop: (p, a) => p.prop(a.type, a),
  set: (p, a) => p.set(a),
  // a jump built as kicker + gap + landing in one token
  jump: (p, a) => {
    const h = a.height ?? 1.6;
    p.kicker(a.lip ?? 6.5, h, { mat: a.mat, mud: a.mud ?? 0.08 });
    p.gap(a.gap ?? 9, a.deep ?? 10, { label: a.label, mat: a.voidMat });
    p.landing(Math.max(14, a.land ?? 15), a.drop ?? (h + 1.6), { mat: a.landMat, mud: a.landMud });
    return p;
  },
  // table top: up, flat deck, down
  table: (p, a) => {
    const h = a.height ?? 1.5;
    p.kicker(a.lip ?? 6, h, { mat: a.mat });
    p.flat(a.deck ?? 5, { rough: 0.2, mat: a.mat });
    p.landing(a.land ?? 9, h + (a.drop ?? 0.4), { mat: a.mat });
    return p;
  },
  // double: kicker, gap, kicker-shaped landing
  double: (p, a) => {
    const h = a.height ?? 1.8;
    p.kicker(a.lip ?? 6, h, { mat: a.mat });
    p.gap(a.gap ?? 11, a.deep ?? 7, { label: a.label });
    p.landing(Math.max(14, a.land ?? 13), h + 1.2, { mat: a.mat });
    return p;
  },
};

export function buildTrail(def) {
  const biome = def.biome || {};
  const length = def.length || 1200;
  const terrain = new Terrain(length + 120, def.res || 0.1);
  const p = new Painter(terrain, def.seed || 1234, biome);
  p.y = def.startHeight ?? (length * 0.055 + 30);
  const startY = p.y;

  // start pad
  p.flat(16, { rough: 0.25, mud: Math.min(p.mud, 0.25) });
  terrain.startX = 7;

  for (const f of def.features) {
    const op = OPS[f.op];
    if (!op) { console.warn('unknown trail op', f.op); continue; }
    op(p, f);
    if (p.x > terrain.length - 60) break;
  }

  // finish straight
  p.flat(26, { rough: 0.3 });
  terrain.finishX = p.x - 12;
  terrain.markers.push({ x: terrain.finishX, type: 'finish', y: p.y });
  // tail runout so the camera never sees the edge
  p.ramp(60, 4, { rough: 0.5 });

  // fill anything beyond
  const t = terrain;
  const lastI = Math.min(t.n - 1, Math.floor(p.x / t.res));
  for (let i = lastI; i < t.n; i++) {
    t.base[i] = t.base[lastI] - (i - lastI) * t.res * 0.08;
    t.mat[i] = t.mat[lastI]; t.mud[i] = t.mud[lastI]; t.wet[i] = t.wet[lastI];
  }
  t.smooth(0, 10, 2, 0.4);

  t.totalDrop = startY - t.base[Math.floor(terrain.finishX / t.res)];
  t.trailLength = terrain.finishX - terrain.startX;

  // derive checkpoints list
  t.checkpoints = t.markers.filter((m) => m.type === 'checkpoint').map((m, i) => ({
    x: m.x, y: t.heightAt(m.x), index: i, label: m.label || `CP ${i + 1}`,
  }));
  // guarantee at least a few
  if (t.checkpoints.length === 0) {
    const n = 3;
    for (let i = 1; i <= n; i++) {
      const x = t.startX + (t.trailLength * i) / (n + 1);
      t.checkpoints.push({ x, y: t.heightAt(x), index: i - 1, label: `CP ${i}` });
    }
  }
  t.minY = Math.min(...t.base);
  t.maxY = Math.max(...t.base);
  return t;
}
