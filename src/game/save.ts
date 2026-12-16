// Player profile in localStorage: progress, records, ghosts and settings.
export type QualityChoice = 'auto' | 'low' | 'medium' | 'high' | 'ultra';

export interface Settings {
  quality: QualityChoice;
  master: number;
  music: number;
  sfx: number;
  fov: number;
  ghost: boolean;
  shake: boolean;
  blur: boolean;
  mph: boolean;
  autoPedal: boolean;
  camera: 'chase' | 'right' | 'left' | 'side' | 'first' | 'bar';
  /** Steering sensitivity multiplier (0.6 .. 1.6). */
  steerSens: number;
  /** Steering assist: a share of the steering the trail needs is added to the rider's own. */
  assist: 'off' | 'normal' | 'strong';
  /** Show the brake cue when the rider is too fast for what comes next. */
  cue: boolean;
}

/** Share of the trail's steering that each assist level adds. */
export const ASSIST_AMOUNT: Record<Settings['assist'], number> = { off: 0, normal: 0.5, strong: 0.7 };

export interface LevelRecord {
  /** Best time in seconds (0 = never finished). */
  best: number;
  splits: number[];
  /** 0 none, 1 bronze, 2 silver, 3 gold, 4 platinum. */
  medal: number;
  runs: number;
  bestTrick: number;
  bike: string;
  /** Base64 ghost of the best run. */
  ghost: string;
  /** Pace rider's time when the trail was last loaded (medal thresholds derive from it). */
  pace: number;
}

export interface SaveData {
  v: number;
  tokens: number;
  /** Lifetime tokens: the rider's reputation, which opens new trails. */
  rep: number;
  bikes: string[];
  bike: string;
  kit: number;
  levels: Record<string, LevelRecord>;
  settings: Settings;
  stats: { runs: number; crashes: number; distance: number; air: number; tricks: number };
  seenHelp: boolean;
}

// v2: the trails, handling and controls were rebuilt, so v1 records, ghosts and settings do not carry over.
const KEY = 'loamline-save-v2';

export function defaultSettings(): Settings {
  return { quality: 'auto', master: 0.8, music: 0.55, sfx: 0.9, fov: 76, ghost: true, shake: true, blur: true, mph: false, autoPedal: true, camera: 'chase', steerSens: 1, assist: 'off', cue: true };
}

export function defaultSave(): SaveData {
  return {
    v: 1,
    tokens: 0,
    rep: 0,
    bikes: ['sprig'],
    bike: 'sprig',
    kit: 0,
    levels: {},
    settings: defaultSettings(),
    stats: { runs: 0, crashes: 0, distance: 0, air: 0, tricks: 0 },
    seenHelp: false,
  };
}

export function emptyRecord(): LevelRecord {
  return { best: 0, splits: [], medal: 0, runs: 0, bestTrick: 0, bike: '', ghost: '', pace: 0 };
}

export class Store {
  data: SaveData;
  private timer = 0;

  constructor() {
    this.data = this.load();
  }

  private load(): SaveData {
    const d = defaultSave();
    try {
      const raw = localStorage.getItem(KEY);
      if (!raw) return d;
      const p = JSON.parse(raw) as Partial<SaveData>;
      if (!p || typeof p !== 'object') return d;
      const out: SaveData = { ...d, ...p, settings: { ...d.settings, ...(p.settings ?? {}) }, stats: { ...d.stats, ...(p.stats ?? {}) }, levels: {} };
      for (const [k, v] of Object.entries(p.levels ?? {})) out.levels[k] = { ...emptyRecord(), ...v };
      if (!Array.isArray(out.bikes) || !out.bikes.length) out.bikes = ['sprig'];
      if (!out.bikes.includes(out.bike)) out.bike = out.bikes[0];
      return out;
    } catch {
      return d;
    }
  }

  record(levelId: string): LevelRecord {
    let r = this.data.levels[levelId];
    if (!r) {
      r = emptyRecord();
      this.data.levels[levelId] = r;
    }
    return r;
  }

  /** Debounced write. */
  save(): void {
    if (this.timer) return;
    this.timer = window.setTimeout(() => {
      this.timer = 0;
      this.flush();
    }, 400);
  }

  flush(): void {
    try {
      // Old daily trails only keep their time; their ghosts would fill the storage quota.
      const keys = Object.keys(this.data.levels).filter((k) => k.startsWith('daily-')).sort();
      for (const k of keys.slice(0, Math.max(0, keys.length - 2))) this.data.levels[k].ghost = '';
      localStorage.setItem(KEY, JSON.stringify(this.data));
    } catch {
      // Storage full or blocked: drop the ghosts and try once more.
      try {
        const slim = JSON.parse(JSON.stringify(this.data)) as SaveData;
        for (const k of Object.keys(slim.levels)) slim.levels[k].ghost = '';
        localStorage.setItem(KEY, JSON.stringify(slim));
      } catch {
        /* playing without persistence */
      }
    }
  }

  reset(): void {
    const settings = this.data.settings;
    this.data = defaultSave();
    this.data.settings = settings;
    this.flush();
  }
}

export const MEDAL_NAMES = ['', 'Bronze', 'Silver', 'Gold', 'Platinum'];

/** Medal thresholds from the pace rider's time. */
export function medalTimes(pace: number): number[] {
  return [0, pace * 1.3, pace * 1.08, pace * 0.97, pace * 0.9];
}

export function medalFor(time: number, pace: number): number {
  const t = medalTimes(pace);
  for (let m = 4; m >= 1; m--) if (time <= t[m]) return m;
  return 0;
}
