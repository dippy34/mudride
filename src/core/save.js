// ---------------------------------------------------------------------------
// MUDRIDE — persistent save (localStorage, versioned, fail-safe)
// ---------------------------------------------------------------------------
const KEY = 'mudride.save.v1';

const DEFAULTS = () => ({
  version: 1,
  coins: 0,
  xp: 0,
  rider: { name: 'RIDER', helmet: 0, jersey: 0, pants: 0, goggles: 0 },
  bike: 'scrambler',
  bikes: { scrambler: { owned: true, paint: 0, upgrades: { engine: 0, suspension: 0, tires: 0, frame: 0 } } },
  trails: {},           // id -> { best, bestScore, medals:[], objectives:[], runs, crashes }
  settings: {
    quality: 'high', bloom: 1, motionBlur: 1, grain: 1, chroma: 1, godrays: 1,
    fov: 1, shake: 1, master: 0.9, sfx: 1, music: 0.65, hud: 1, units: 'kmh',
    cameraMode: 0, showGhost: 1, dirtyLens: 1, vignette: 1, rumble: 1,
  },
  binds: null,
  stats: { distance: 0, airTime: 0, tricks: 0, crashes: 0, playTime: 0, flips: 0, bestAir: 0, topSpeed: 0 },
  achievements: {},
  seen: {},
});

export class Save {
  constructor() {
    this.data = DEFAULTS();
    this.load();
    this._dirty = false;
    this._t = 0;
  }
  load() {
    try {
      const raw = localStorage.getItem(KEY);
      if (raw) {
        const d = JSON.parse(raw);
        this.data = deepMerge(DEFAULTS(), d);
      }
    } catch (e) { console.warn('save load failed', e); }
    return this.data;
  }
  flush() {
    try { localStorage.setItem(KEY, JSON.stringify(this.data)); this._dirty = false; }
    catch (e) { /* quota or private mode: ignore */ }
  }
  mark() { this._dirty = true; }
  tick(dt) {
    this._t += dt;
    if (this._dirty && this._t > 1.5) { this._t = 0; this.flush(); }
  }
  reset() { this.data = DEFAULTS(); this.flush(); }

  trail(id) {
    if (!this.data.trails[id]) {
      this.data.trails[id] = { best: 0, bestScore: 0, medals: [], objectives: [], runs: 0, crashes: 0, unlocked: false };
    }
    return this.data.trails[id];
  }
  bikeState(id) {
    if (!this.data.bikes[id]) {
      this.data.bikes[id] = { owned: false, paint: 0, upgrades: { engine: 0, suspension: 0, tires: 0, frame: 0 } };
    }
    return this.data.bikes[id];
  }
  get s() { return this.data.settings; }
}

function deepMerge(base, over) {
  if (over === null || over === undefined) return base;
  if (Array.isArray(base)) return Array.isArray(over) ? over : base;
  if (typeof base !== 'object') return typeof over === typeof base ? over : base;
  const out = { ...base };
  for (const k in over) {
    if (k in base) out[k] = deepMerge(base[k], over[k]);
    else out[k] = over[k];
  }
  return out;
}
