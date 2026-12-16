// HUD for built features: a callout for the jump coming up, a pip per feature showing how each one
// went, and the landing verdict. Owns its own DOM inside the HUD layer.
import { Feature, Trail } from '../sim/trail';
import { featureGrade, featureLabel } from '../render/features';
import './featureHud.css';

export type LandGrade = 'sweet' | 'clean' | 'heavy' | 'short' | 'rolled' | 'crashed';

export interface FeatureRow {
  label: string;
  size: string;
  grade: LandGrade | null;
  points: number;
}

const GRADE_TEXT: Record<LandGrade, string> = {
  sweet: 'DIALLED',
  clean: 'CLEAN',
  heavy: 'HEAVY',
  short: 'CASED IT',
  rolled: 'ROLLED IT',
  crashed: 'DOWN',
};

const GRADE_SUB: Record<LandGrade, string> = {
  sweet: 'all your speed carried',
  clean: '',
  heavy: 'match the bike to the slope before it touches',
  short: 'more speed in, and pop off the lip',
  rolled: 'squeeze up the face, let go on the lip',
  crashed: '',
};

/** Came down past the landing ramp, on the flat. */
const LONG_SUB = 'too fast in: you flew past the landing';

function sizeText(f: Feature): string {
  if (f.kind === 'drop') return `${Math.max(1, Math.round((f.height ?? 1) * 10) / 10)} m`;
  return `${Math.max(1, Math.round(f.gap ?? 1))} m`;
}

export class FeatureHud {
  private call: HTMLElement;
  private mark: HTMLElement;
  private name: HTMLElement;
  private size: HTMLElement;
  private bar: HTMLElement;
  private tip: HTMLElement;
  private pips: HTMLElement;
  private pop: HTMLElement;
  private popBig: HTMLElement;
  private popSub: HTMLElement;
  private feats: Feature[] = [];
  private grades: (LandGrade | null)[] = [];
  private points: number[] = [];
  private pipEls: HTMLElement[] = [];
  private shown = -1;
  private popTimer = 0;
  private tipsLeft = 3;
  private lastBar = '';
  /** Words for the jump control on the current device (the game sets it). */
  jumpKey = 'Space';

  constructor(root: HTMLElement) {
    const wrap = document.createElement('div');
    wrap.className = 'fx';
    wrap.innerHTML = `
<div class="fx-pips"></div>
<div class="fx-call"><div class="fx-mark"></div><div class="fx-txt"><b></b><span></span></div><div class="fx-dist"><i></i></div><div class="fx-tip"></div></div>
<div class="fx-pop"><b class="h"></b><span></span></div>`;
    root.append(wrap);
    this.pips = wrap.querySelector('.fx-pips') as HTMLElement;
    this.call = wrap.querySelector('.fx-call') as HTMLElement;
    this.mark = wrap.querySelector('.fx-mark') as HTMLElement;
    this.name = wrap.querySelector('.fx-txt b') as HTMLElement;
    this.size = wrap.querySelector('.fx-txt span') as HTMLElement;
    this.bar = wrap.querySelector('.fx-dist i') as HTMLElement;
    this.tip = wrap.querySelector('.fx-tip') as HTMLElement;
    this.pop = wrap.querySelector('.fx-pop') as HTMLElement;
    this.popBig = wrap.querySelector('.fx-pop b') as HTMLElement;
    this.popSub = wrap.querySelector('.fx-pop span') as HTMLElement;
  }

  /** The jump features of a trail, in riding order. */
  static jumps(trail: Trail): Feature[] {
    return trail.features.filter((f) => f.kind === 'table' || f.kind === 'double' || f.kind === 'drop');
  }

  setup(trail: Trail): void {
    this.feats = FeatureHud.jumps(trail);
    this.reset();
  }

  /** Start of a run: forget every verdict. */
  reset(): void {
    this.grades = this.feats.map(() => null);
    this.points = this.feats.map(() => 0);
    this.pips.innerHTML = '';
    this.pipEls = this.feats.map((f) => {
      const el = document.createElement('i');
      el.className = `k-${f.kind}`;
      this.pips.append(el);
      return el;
    });
    this.shown = -1;
    this.call.classList.remove('on');
    this.pop.classList.remove('show');
    this.popTimer = 0;
    this.tipsLeft = 3;
  }

  visible(on: boolean): void {
    this.pips.style.visibility = on ? '' : 'hidden';
    if (!on) {
      this.call.classList.remove('on');
      this.pop.classList.remove('show');
      this.popTimer = 0;
      this.shown = -1;
    }
  }

  /** Index of the feature whose take-off is next ahead of `s`, or -1. */
  private next(s: number): number {
    for (let i = 0; i < this.feats.length; i++) {
      const lip = this.feats[i].lipS ?? this.feats[i].s0;
      if (lip > s - 0.5) return i;
    }
    return -1;
  }

  /** Feature (if any) whose span contains `s`: used to attribute a landing. */
  indexAt(s: number): number {
    let best = -1;
    for (let i = 0; i < this.feats.length; i++) {
      const f = this.feats[i];
      const lip = f.lipS ?? f.s0;
      if (s >= lip - 1 && s <= f.s1 + 14) best = i;
    }
    return best;
  }

  update(s: number, speed: number, crouching: boolean, dt: number): void {
    if (this.popTimer > 0) {
      this.popTimer -= dt;
      if (this.popTimer <= 0) this.pop.classList.remove('show');
    }
    const i = this.next(s);
    const f = i >= 0 ? this.feats[i] : null;
    const lip = f ? (f.lipS ?? f.s0) : 0;
    const d = f ? lip - s : 1e9;
    // Announce early enough to act on: about three seconds out, never less than 35 m.
    const range = Math.max(35, Math.min(90, speed * 3.2));
    if (!f || d > range || d < -0.5) {
      if (this.shown !== -1) {
        this.call.classList.remove('on');
        this.shown = -1;
      }
      return;
    }
    if (this.shown !== i) {
      this.shown = i;
      this.call.className = `fx-call on k-${f.kind}`;
      this.mark.className = `fx-mark g${featureGrade(f)}`;
      this.name.textContent = featureLabel(f.kind);
      this.size.textContent = sizeText(f);
      const showTip = this.tipsLeft > 0;
      if (showTip) this.tipsLeft--;
      this.tip.style.display = showTip ? '' : 'none';
      this.tip.innerHTML =
        f.kind === 'drop'
          ? `Roll off straight · level the bike in the air`
          : `Hold <kbd>${this.jumpKey}</kbd> up the face · let go at the lip`;
    }
    const w = `${Math.round((1 - Math.max(0, d) / range) * 100)}%`;
    if (w !== this.lastBar) {
      this.lastBar = w;
      this.bar.style.width = w;
    }
    this.call.classList.toggle('armed', crouching);
    this.call.classList.toggle('now', d < Math.max(4, speed * 0.3));
  }

  /** Record how a feature went and show the verdict. */
  resolve(index: number, grade: LandGrade, points = 0, long = false): void {
    if (index >= 0 && index < this.feats.length) {
      // A later, better attempt (after a reset) replaces the earlier one.
      this.grades[index] = grade;
      this.points[index] = points;
      this.pipEls[index].className = `k-${this.feats[index].kind} r-${grade}`;
    }
    this.verdict(grade, points, long);
  }

  /** Landing verdict; also used without a feature (natural lips, hops). `long`: came down past the landing. */
  verdict(grade: LandGrade, points = 0, long = false): void {
    this.popBig.textContent = GRADE_TEXT[grade];
    const sub = long && (grade === 'heavy' || grade === 'clean') ? LONG_SUB : GRADE_SUB[grade];
    this.popSub.textContent = points > 0 ? `+${points.toLocaleString('en-US')}${sub ? ' · ' + sub : ''}` : sub;
    this.pop.className = `fx-pop r-${grade}`;
    void this.pop.offsetWidth;
    this.pop.classList.add('show');
    this.popTimer = 1.9;
  }

  rows(): FeatureRow[] {
    return this.feats.map((f, i) => ({ label: featureLabel(f.kind), size: sizeText(f), grade: this.grades[i], points: this.points[i] }));
  }

  counts(): { total: number; sweet: number; clean: number; heavy: number; missed: number } {
    const c = { total: this.feats.length, sweet: 0, clean: 0, heavy: 0, missed: 0 };
    for (const g of this.grades) {
      if (g === 'sweet') c.sweet++;
      else if (g === 'clean') c.clean++;
      else if (g === 'heavy') c.heavy++;
      else c.missed++;
    }
    return c;
  }
}
