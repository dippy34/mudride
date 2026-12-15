// Persistent player progress: wallet, bikes, cosmetics, per-course bests and completed tasks.
import { loadJSON, saveJSON } from '../core/storage';
import type { RiderOutfit } from '../render/riderModel';

export type Medal = 'gold' | 'silver' | 'bronze';
export interface CourseRecord { time?: number; score?: number; medal?: Medal; tasks: string[]; runs: number; bestCombo?: number }

export interface ProgressData {
  coins: number;
  bikes: string[];
  bike: string;
  paint: Record<string, { frame: number; accent: number }>;
  outfit: RiderOutfit;
  courses: Record<string, CourseRecord>;
  seenIntro: boolean;
  totalTricks: number;
  lastCourse: string;
}

const DEFAULT: ProgressData = {
  coins: 0,
  bikes: ['trail'],
  bike: 'trail',
  paint: {},
  outfit: { jersey: 0x1f6fd0, pants: 0x23272e, helmet: 0xf2f2f2, accent: 0xff6a2b },
  courses: {},
  seenIntro: false,
  totalTricks: 0,
  lastCourse: '',
};

class ProgressStore {
  d: ProgressData;
  constructor() {
    const saved = loadJSON<Partial<ProgressData>>('progress', {});
    this.d = { ...DEFAULT, ...saved, outfit: { ...DEFAULT.outfit, ...(saved.outfit ?? {}) } };
  }
  save() { saveJSON('progress', this.d); }
  course(id: string): CourseRecord {
    return (this.d.courses[id] ??= { tasks: [], runs: 0 });
  }
  stars() {
    let n = 0;
    for (const c of Object.values(this.d.courses)) n += c.tasks.length;
    return n;
  }
  paintFor(bike: string, fallback: { frame: number; accent: number }) {
    return this.d.paint[bike] ?? fallback;
  }
  addCoins(n: number) { this.d.coins = Math.max(0, this.d.coins + n); this.save(); }
}

export const progress = new ProgressStore();
