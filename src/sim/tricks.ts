// Trick detection and scoring.
import { clamp } from '../core/math';
import { Bike, BikeEvent, TRICK_BARSPIN, TRICK_NOFOOTER, TRICK_NOHANDER, TRICK_SUPERMAN, TRICK_TAILWHIP } from './bike';

export interface TrickEntry {
  name: string;
  points: number;
}

export type TrickEvent =
  | { type: 'trick'; name: string; points: number }
  | { type: 'bank'; total: number; multiplier: number; quality: number; entries: TrickEntry[] }
  | { type: 'lost'; total: number }
  | { type: 'flow'; multiplier: number };

const COUNT_NAMES = ['', '', 'Double ', 'Triple ', 'Quad '];

export const TRICK_NAMES: Record<number, string> = {
  [TRICK_NOHANDER]: 'No-Hander',
  [TRICK_SUPERMAN]: 'Superman',
  [TRICK_NOFOOTER]: 'No-Footer',
  [TRICK_TAILWHIP]: 'Tailwhip',
  [TRICK_BARSPIN]: 'Barspin',
};

export class TrickSystem {
  score = 0;
  /** Tricks performed but not yet banked by a clean landing. */
  pending: TrickEntry[] = [];
  /** Flow multiplier, grows with consecutive banked tricks. */
  multiplier = 1;
  bestCombo = 0;
  events: TrickEvent[] = [];
  private flowTimer = 0;
  private maxWhip = 0;
  private manualDist = 0;
  private manualTime = 0;
  private noseDist = 0;
  private noseTime = 0;
  private railTime = 0;
  private nearMissCooldown = 0;
  private wasAir = false;
  private bankDelay = 0;

  reset(): void {
    this.score = 0;
    this.pending.length = 0;
    this.multiplier = 1;
    this.bestCombo = 0;
    this.events.length = 0;
    this.flowTimer = 0;
    this.maxWhip = 0;
    this.manualDist = this.manualTime = 0;
    this.noseDist = this.noseTime = 0;
    this.railTime = 0;
    this.wasAir = false;
    this.bankDelay = 0;
  }

  /** Points earned outside the trick combos (graded landings, features); negative takes them back. */
  award(points: number): void {
    this.score = Math.max(0, this.score + points);
  }

  private add(name: string, points: number): void {
    points = Math.round(points / 5) * 5;
    if (points <= 0) return;
    this.pending.push({ name, points });
    this.events.push({ type: 'trick', name, points });
  }

  private bank(quality: number): void {
    if (this.pending.length === 0) return;
    let sum = 0;
    const kinds = new Set<string>();
    for (const e of this.pending) {
      sum += e.points;
      kinds.add(e.name);
    }
    // Variety and clean landings are rewarded.
    const variety = 1 + 0.15 * (kinds.size - 1);
    const clean = quality > 0.88 ? 1.25 : quality > 0.6 ? 1 : 0.8;
    const total = Math.round((sum * variety * clean * this.multiplier) / 5) * 5;
    this.score += total;
    if (total > this.bestCombo) this.bestCombo = total;
    this.events.push({ type: 'bank', total, multiplier: this.multiplier, quality, entries: this.pending.slice() });
    this.pending.length = 0;
    const next = Math.min(5, this.multiplier + 0.25);
    if (next !== this.multiplier) {
      this.multiplier = next;
      this.events.push({ type: 'flow', multiplier: next });
    }
    this.flowTimer = 7;
  }

  private lose(): void {
    let sum = 0;
    for (const e of this.pending) sum += e.points;
    this.pending.length = 0;
    if (sum > 0) this.events.push({ type: 'lost', total: sum });
    if (this.multiplier !== 1) {
      this.multiplier = 1;
      this.events.push({ type: 'flow', multiplier: 1 });
    }
    this.manualDist = this.manualTime = this.noseDist = this.noseTime = 0;
  }

  /** Call once per simulation step, after the bike has been stepped. */
  update(dt: number, bike: Bike, bikeEvents: BikeEvent[]): void {
    this.nearMissCooldown -= dt;
    if (this.flowTimer > 0) {
      this.flowTimer -= dt;
      if (this.flowTimer <= 0 && this.multiplier > 1) {
        this.multiplier = Math.max(1, this.multiplier - 0.25);
        this.events.push({ type: 'flow', multiplier: this.multiplier });
        this.flowTimer = this.multiplier > 1 ? 5 : 0;
      }
    }

    for (const e of bikeEvents) {
      if (e.type === 'crash') {
        this.lose();
        return;
      }
      if (e.type === 'trick') {
        const name = TRICK_NAMES[e.a] ?? 'Trick';
        if (e.a === TRICK_TAILWHIP || e.a === TRICK_BARSPIN) {
          const n = clamp(Math.round(e.b), 1, 4);
          this.add(COUNT_NAMES[n] + name, (e.a === TRICK_TAILWHIP ? 320 : 220) * n * (1 + 0.25 * (n - 1)));
        } else {
          const base = e.a === TRICK_SUPERMAN ? 260 : e.a === TRICK_NOHANDER ? 180 : 160;
          this.add(name, base + 280 * Math.min(1.5, e.b));
        }
      }
      if (e.type === 'nearmiss' && this.nearMissCooldown <= 0) {
        this.nearMissCooldown = 1.2;
        this.add('Close Call', 40 + 4 * e.b);
        this.bankDelay = 0.6;
      }
      if (e.type === 'land') {
        const flips = Math.floor((Math.abs(bike.airPitch) + 0.95) / (Math.PI * 2));
        const spins = Math.floor((Math.abs(bike.airYaw) + 1.0) / (Math.PI * 2));
        if (flips > 0 && spins > 0) {
          this.add(`${spins * 360} ${bike.airPitch > 0 ? 'Backflip' : 'Frontflip'}`, 900 * flips + 700 * spins);
        } else if (flips > 0) {
          const n = Math.min(4, flips);
          this.add(COUNT_NAMES[n] + (bike.airPitch > 0 ? 'Backflip' : 'Frontflip'), (bike.airPitch > 0 ? 500 : 560) * n * (1 + 0.5 * (n - 1)));
        } else if (spins > 0) {
          this.add(`${spins * 360}`, 380 * spins * (1 + 0.4 * (spins - 1)));
        }
        if (this.maxWhip > 0.5) this.add(this.maxWhip > 0.88 ? 'Big Whip' : 'Whip', 90 + 240 * (this.maxWhip - 0.5));
        const dist = bike.lastAirDist;
        if (bike.lastAirTime > 0.8 && dist > 5) this.add(`Air ${dist.toFixed(1)} m`, 6 * dist + 40 * bike.lastAirTime);
        this.maxWhip = 0;
        this.bank(e.b);
      }
    }

    const air = !bike.onGround;
    if (air) {
      const w = Math.abs(bike.whip);
      if (w > this.maxWhip) this.maxWhip = w;
    }
    this.wasAir = air;

    // Manuals and nose presses.
    const rel = bike.pitch - bike.groundPitch;
    if (bike.onGround && bike.contact[0] && !bike.contact[1] && rel > 0.16 && bike.speed > 3) {
      this.manualTime += dt;
      this.manualDist += bike.speed * dt;
    } else if (this.manualTime > 0) {
      if (this.manualTime > 0.7 && bike.onGround) {
        this.add(`Manual ${this.manualDist.toFixed(0)} m`, 7 * this.manualDist);
        this.bankDelay = 0.35;
      }
      this.manualTime = this.manualDist = 0;
    }
    if (bike.onGround && bike.contact[1] && !bike.contact[0] && rel < -0.14 && bike.speed > 2.5) {
      this.noseTime += dt;
      this.noseDist += bike.speed * dt;
    } else if (this.noseTime > 0) {
      if (this.noseTime > 0.6 && bike.onGround) {
        this.add(`Nose Press ${this.noseDist.toFixed(0)} m`, 12 * this.noseDist);
        this.bankDelay = 0.35;
      }
      this.noseTime = this.noseDist = 0;
    }

    // Railing a berm: sustained lateral g.
    const latG = Math.abs(bike.speedFwd * bike.yawRate) / 9.81;
    if (bike.onGround && latG > 1.05) {
      this.railTime += dt;
    } else {
      if (this.railTime > 0.7) {
        this.add('Railed Berm', 50 + 60 * Math.min(2, this.railTime));
        this.bankDelay = 0.3;
      }
      this.railTime = 0;
    }

    // Ground tricks bank on their own shortly after they finish.
    if (this.bankDelay > 0 && bike.onGround) {
      this.bankDelay -= dt;
      if (this.bankDelay <= 0) this.bank(0.75);
    }
  }
}
