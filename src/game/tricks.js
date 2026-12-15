// ---------------------------------------------------------------------------
// MUDRIDE — trick detection and style scoring
//
// Watches the bike each frame, recognises what the rider actually did, and
// turns it into points. A combo survives from take-off to a clean landing;
// crashing or casing it drops the chain.
// ---------------------------------------------------------------------------
import { clamp, clamp01, lerp, wrapAngle, TAU } from '../core/math.js';

export const TRICK_DEFS = {
  backflip: { name: 'BACKFLIP', points: 1200, color: '#ff9a3c' },
  frontflip: { name: 'FRONTFLIP', points: 1500, color: '#ff6a3c' },
  double_back: { name: 'DOUBLE BACKFLIP', points: 3600, color: '#ff4a2c' },
  double_front: { name: 'DOUBLE FRONTFLIP', points: 4400, color: '#ff3a1c' },
  triple: { name: 'TRIPLE FLIP', points: 9000, color: '#ff2a6c' },
  whip: { name: 'WHIP', points: 500, color: '#5ad7ff' },
  big_whip: { name: 'BIG WHIP', points: 950, color: '#3ac7ff' },
  tuck: { name: 'TUCK NO-HANDER', points: 420, color: '#b48cff' },
  superman: { name: 'SUPERMAN', points: 1100, color: '#8c6cff' },
  bigair: { name: 'BIG AIR', points: 300, color: '#ffd24a' },
  huge_air: { name: 'HUGE AIR', points: 900, color: '#ffe06a' },
  stratosphere: { name: 'STRATOSPHERE', points: 2200, color: '#fff08a' },
  wheelie: { name: 'WHEELIE', points: 60, color: '#9aff6a' },
  stoppie: { name: 'STOPPIE', points: 90, color: '#6affc0' },
  scrub: { name: 'SCRUB', points: 380, color: '#ff7ad0' },
  perfect: { name: 'PERFECT LANDING', points: 450, color: '#8affa0' },
  nailed: { name: 'NAILED IT', points: 800, color: '#6aff8a' },
  cased: { name: 'CASED IT', points: -200, color: '#ff5a5a' },
  gap: { name: 'GAP CLEARED', points: 600, color: '#ffc14a' },
};

export class TrickSystem {
  constructor() { this.reset(); }

  reset() {
    this.score = 0;
    this.combo = 0;
    this.comboScore = 0;
    this.multiplier = 1;
    this.events = [];       // {name, points, color, t, x, y}
    this.airRot = 0;
    this.wasAir = false;
    this.airStartY = 0;
    this.airStartX = 0;
    this.maxHeight = 0;
    this.whipAmount = 0;
    this.tuckTime = 0;
    this.pendingTricks = [];
    this.lastTrickT = -99;
    this.t = 0;
    this.wheelieAcc = 0;
    this.stoppieAcc = 0;
    this.flips = 0;
    this.totalAir = 0;
    this.bestAir = 0;
    this.bestCombo = 0;
    this.gapsCleared = new Set();
    this.landingStreak = 0;
    this.comboTimer = 0;
    this.lastLanding = null;
  }

  update(dt, bike, terrain, onEvent) {
    this.t += dt;
    const b = bike.body;
    const air = !bike.grounded && bike.state === 'ride';

    if (air) {
      if (!this.wasAir) {
        this.airRot = 0;
        this.airStartY = b.y;
        this.airStartX = b.x;
        this.maxHeight = 0;
        this.whipAmount = 0;
        this.tuckTime = 0;
        this.pendingTricks = [];
      }
      this.airRot += -wrapAngle(b.a - this._lastA);
      this.maxHeight = Math.max(this.maxHeight, bike.airHeight);
      this.totalAir += dt;
      // whip: holding lean hard without completing a rotation
      if (Math.abs(bike.lean) > 0.75 && Math.abs(this.airRot) < 2.4) {
        this.whipAmount += dt * Math.abs(bike.lean);
      }
      if (bike.pumpCharge > 0.4 || (bike._lastInput && bike._lastInput.pump > 0.5)) this.tuckTime += dt;
    } else if (this.wasAir) {
      this.resolveAir(bike, terrain, onEvent);
    }

    // ground tricks
    if (bike.wheelieTime > 0.55) {
      this.wheelieAcc += dt;
      if (this.wheelieAcc > 0.45) {
        this.wheelieAcc = 0;
        this.award('wheelie', b.x, b.y, onEvent, 1, false);
      }
    } else this.wheelieAcc = 0;
    if (bike.stoppieTime > 0.5) {
      this.stoppieAcc += dt;
      if (this.stoppieAcc > 0.45) {
        this.stoppieAcc = 0;
        this.award('stoppie', b.x, b.y, onEvent, 1, false);
      }
    } else this.stoppieAcc = 0;

    // gap detection
    if (terrain && terrain.markers) {
      for (const m of terrain.markers) {
        if (m.type !== 'gap' || !m.label) continue;
        if (this.gapsCleared.has(m.label)) continue;
        if (b.x > m.x + 6 && bike.state === 'ride' && b.y > terrain.heightAt(b.x) - 2) {
          this.gapsCleared.add(m.label);
          this.award('gap', b.x, b.y, onEvent, 1, true, m.label);
        }
      }
    }

    // combo decay once back on the ground
    if (!air && this.combo > 0) {
      this.comboTimer -= dt;
      if (this.comboTimer <= 0) this.cashCombo(onEvent);
    }

    this.wasAir = air;
    this._lastA = b.a;
  }

  resolveAir(bike, terrain, onEvent) {
    const b = bike.body;
    const airTime = bike.lastAir ? bike.lastAir.time : 0;
    const quality = bike.lastLandingQuality;
    const dist = Math.abs(b.x - this.airStartX);
    this.bestAir = Math.max(this.bestAir, this.maxHeight);

    if (bike.state === 'crash') { this.breakCombo(onEvent); return; }
    if (airTime < 0.26) {
      // scrub: a fast flat jump taken low and long
      if (airTime > 0.14 && dist > 3.4 && Math.abs(bike.body.vx) > 11) {
        this.award('scrub', b.x, b.y, onEvent, 1, true);
      }
      return;
    }

    const rot = Math.abs(this.airRot);
    const turns = Math.floor(rot / (TAU * 0.92));
    const dirBack = this.airRot > 0;

    if (turns >= 3) { this.award('triple', b.x, b.y, onEvent, 1, true); this.flips += turns; }
    else if (turns === 2) { this.award(dirBack ? 'double_back' : 'double_front', b.x, b.y, onEvent, 1, true); this.flips += 2; }
    else if (turns === 1) { this.award(dirBack ? 'backflip' : 'frontflip', b.x, b.y, onEvent, 1, true); this.flips += 1; }

    if (this.whipAmount > 0.55) this.award(this.whipAmount > 1.1 ? 'big_whip' : 'whip', b.x, b.y, onEvent, 1, true);
    if (this.tuckTime > 0.45) this.award(this.tuckTime > 0.9 ? 'superman' : 'tuck', b.x, b.y, onEvent, 1, true);

    if (this.maxHeight > 11) this.award('stratosphere', b.x, b.y, onEvent, 1, true);
    else if (this.maxHeight > 6.5) this.award('huge_air', b.x, b.y, onEvent, 1, true);
    else if (this.maxHeight > 3.2) this.award('bigair', b.x, b.y, onEvent, 1, true);

    // landing judgement
    if (quality > 0.93 && airTime > 0.5) this.award('nailed', b.x, b.y, onEvent, 1, true);
    else if (quality > 0.78 && airTime > 0.4) this.award('perfect', b.x, b.y, onEvent, 1, true);
    else if (quality < 0.30 && airTime > 0.7) this.award('cased', b.x, b.y, onEvent, 1, false);

    this.lastLanding = { quality, airTime, height: this.maxHeight, rot: this.airRot };
    this.comboTimer = 1.5;
  }

  award(key, x, y, onEvent, scale = 1, chains = true, label) {
    const def = TRICK_DEFS[key];
    if (!def) return;
    if (chains) {
      this.combo++;
      this.multiplier = 1 + (this.combo - 1) * 0.5;
      this.bestCombo = Math.max(this.bestCombo, this.combo);
      this.comboTimer = 1.6;
    }
    const pts = Math.round(def.points * scale * (chains ? this.multiplier : 1));
    this.comboScore += Math.max(0, pts);
    // Penalties (casing a landing) go straight in rather than through the
    // combo, but the run total never goes negative: a bad run is worth nothing,
    // not a debt.
    if (!chains) this.score = Math.max(0, this.score + pts);
    const ev = {
      key, name: label ? `${def.name}: ${label}` : def.name, points: pts,
      color: def.color, t: this.t, x, y, combo: this.combo, mult: this.multiplier,
    };
    this.events.push(ev);
    if (this.events.length > 40) this.events.shift();
    if (onEvent) onEvent(ev);
    this.lastTrickT = this.t;
  }

  cashCombo(onEvent) {
    if (this.comboScore > 0) {
      this.score += this.comboScore;
      if (onEvent) onEvent({ key: 'cash', name: 'COMBO', points: this.comboScore, color: '#ffd24a', t: this.t, cashed: true, combo: this.combo });
    }
    this.comboScore = 0;
    this.combo = 0;
    this.multiplier = 1;
  }

  breakCombo(onEvent) {
    if (this.combo > 0 && onEvent) {
      onEvent({ key: 'lost', name: 'COMBO LOST', points: -this.comboScore, color: '#ff5a5a', t: this.t, lost: true });
    }
    this.comboScore = 0;
    this.combo = 0;
    this.multiplier = 1;
  }

  get displayScore() { return Math.max(0, this.score + this.comboScore); }
}
