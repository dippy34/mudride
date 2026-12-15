// Unified input: keyboard, gamepad and touch mapped to riding actions and menu navigation.
import { clamp, approach } from './math';

export type EdgeAction =
  | 'reset' | 'camera' | 'photo' | 'pause' | 'confirm' | 'back'
  | 'navUp' | 'navDown' | 'navLeft' | 'navRight' | 'tabPrev' | 'tabNext' | 'map' | 'hud';

export interface RideInput {
  steer: number; // -1..1, +1 = right
  pedal: number; // 0..1
  brake: number; // 0..1
  lean: number; // -1 = weight back (manual / backflip), +1 = forward (stoppie / frontflip)
  spin: number; // -1..1, +1 = clockwise seen from above (right)
  pop: boolean; // preload held
  noHander: boolean; // air trick hold (W / stick up)
  superman: boolean; // air trick hold (S / stick down)
  barspinTap: boolean; // edge: quick tap of W in the air / stick flick
}

export type Device = 'keyboard' | 'gamepad' | 'touch';

const KEY_EDGES: Record<string, EdgeAction> = {
  KeyR: 'reset', KeyC: 'camera', KeyP: 'photo', Escape: 'pause', Enter: 'confirm', NumpadEnter: 'confirm',
  Backspace: 'back', KeyM: 'map', KeyH: 'hud', KeyQ: 'tabPrev', KeyE: 'tabNext',
};

export class Input {
  private down = new Set<string>();
  private edges = new Set<EdgeAction>();
  private keyTapTimes = new Map<string, number>();
  private padPrev: boolean[] = [];
  private padAxesPrev: number[] = [];
  lastDevice: Device = 'keyboard';
  sensitivity = 1;
  /** Touch controls write into this object directly. */
  touch = { steer: 0, lean: 0, pedal: false, brake: false, pop: false, spinL: false, spinR: false, active: false };
  private touchEdges = new Set<EdgeAction>();
  private steerKb = 0;
  private leanKb = 0;
  private wTapStart = -1;
  private barspinEdge = false;
  private padStickUpPrev = false;
  state: RideInput = { steer: 0, pedal: 0, brake: 0, lean: 0, spin: 0, pop: false, noHander: false, superman: false, barspinTap: false };
  /** When true, arrow keys / WASD are captured for menus rather than riding. */
  menuMode = true;
  gamepadConnected = false;
  onAnyKey: (() => void) | null = null;

  constructor() {
    window.addEventListener('keydown', (e) => {
      if (e.target instanceof HTMLInputElement) return;
      const code = e.code;
      if (['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Tab'].includes(code)) e.preventDefault();
      if (!this.down.has(code)) {
        const edge = KEY_EDGES[code];
        if (edge) this.edges.add(edge);
        if (this.menuMode) {
          if (code === 'ArrowUp' || code === 'KeyW') this.edges.add('navUp');
          if (code === 'ArrowDown' || code === 'KeyS') this.edges.add('navDown');
          if (code === 'ArrowLeft' || code === 'KeyA') this.edges.add('navLeft');
          if (code === 'ArrowRight' || code === 'KeyD') this.edges.add('navRight');
          if (code === 'Space') this.edges.add('confirm');
        }
        if (code === 'KeyW') this.wTapStart = performance.now();
        this.keyTapTimes.set(code, performance.now());
      }
      this.down.add(code);
      this.lastDevice = 'keyboard';
      this.onAnyKey?.();
    });
    window.addEventListener('keyup', (e) => {
      const code = e.code;
      this.down.delete(code);
      if (code === 'KeyW' && this.wTapStart >= 0) {
        if (performance.now() - this.wTapStart < 180) this.barspinEdge = true;
        this.wTapStart = -1;
      }
    });
    window.addEventListener('blur', () => this.down.clear());
    window.addEventListener('gamepadconnected', () => { this.gamepadConnected = true; });
    window.addEventListener('gamepaddisconnected', () => { this.gamepadConnected = navigator.getGamepads().some((g) => !!g); });
  }

  isDown(code: string) { return this.down.has(code); }

  pushEdge(a: EdgeAction) { this.touchEdges.add(a); }

  consume(a: EdgeAction) {
    if (this.edges.has(a)) { this.edges.delete(a); return true; }
    return false;
  }
  peek(a: EdgeAction) { return this.edges.has(a); }
  clearEdges() { this.edges.clear(); this.barspinEdge = false; }

  private readPad(): Gamepad | null {
    if (!navigator.getGamepads) return null;
    const pads = navigator.getGamepads();
    for (const p of pads) if (p && p.connected) return p;
    return null;
  }

  /** Poll devices; call once per rendered frame. */
  update(dt: number) {
    for (const e of this.touchEdges) this.edges.add(e);
    this.touchEdges.clear();
    const k = (c: string) => this.down.has(c);
    // Keyboard ride state
    const steerTarget = (k('KeyD') ? 1 : 0) - (k('KeyA') ? 1 : 0);
    const arrowSteer = (k('ArrowRight') ? 1 : 0) - (k('ArrowLeft') ? 1 : 0);
    const steerRate = steerTarget === 0 ? 7 : 5;
    this.steerKb = approach(this.steerKb, steerTarget, steerRate * dt);
    const leanTarget = (k('ArrowUp') ? 1 : 0) - (k('ArrowDown') ? 1 : 0);
    this.leanKb = approach(this.leanKb, leanTarget, 8 * dt);
    let steer = this.steerKb;
    let spin = arrowSteer;
    let lean = this.leanKb;
    let pedal = k('KeyW') ? 1 : 0;
    let brake = k('KeyS') ? 1 : 0;
    let pop = k('Space') || k('ShiftLeft') && false;
    let noHander = k('KeyW');
    let superman = k('KeyS');
    let barspin = this.barspinEdge;
    this.barspinEdge = false;

    // Gamepad
    const pad = this.readPad();
    if (pad) {
      this.gamepadConnected = true;
      const dz = (v: number, d = 0.16) => (Math.abs(v) < d ? 0 : (v - Math.sign(v) * d) / (1 - d));
      const ax = (i: number) => dz(pad.axes[i] ?? 0);
      const btn = (i: number) => !!pad.buttons[i] && (pad.buttons[i].pressed || pad.buttons[i].value > 0.5);
      const val = (i: number) => (pad.buttons[i] ? pad.buttons[i].value : 0);
      const lx = ax(0), ly = ax(1), rx = ax(2), ry = ax(3);
      let used = Math.abs(lx) + Math.abs(ly) + Math.abs(rx) + Math.abs(ry) > 0.2 || pad.buttons.some((b) => b.pressed);
      if (used) this.lastDevice = 'gamepad';
      if (Math.abs(lx) > 0) steer = clamp(Math.sign(lx) * Math.pow(Math.abs(lx), 1.4), -1, 1);
      if (Math.abs(rx) > 0) spin = rx;
      if (Math.abs(ry) > 0) lean = -ry;
      const rt = val(7), lt = val(6);
      if (rt > 0.05) pedal = Math.max(pedal, rt);
      if (lt > 0.05) brake = Math.max(brake, lt);
      if (btn(0)) pop = true;
      if (ly < -0.6) noHander = true;
      if (ly > 0.6) superman = true;
      const stickUp = ly < -0.85;
      if (stickUp && !this.padStickUpPrev) this.padUpTime = performance.now();
      if (!stickUp && this.padStickUpPrev && performance.now() - this.padUpTime < 200) barspin = true;
      this.padStickUpPrev = stickUp;
      // Edge buttons
      const edgeMap: [number, EdgeAction][] = this.menuMode
        ? [[0, 'confirm'], [1, 'back'], [9, 'pause'], [12, 'navUp'], [13, 'navDown'], [14, 'navLeft'], [15, 'navRight'], [4, 'tabPrev'], [5, 'tabNext'], [3, 'reset']]
        : [[3, 'reset'], [5, 'camera'], [1, 'photo'], [9, 'pause'], [8, 'map'], [12, 'navUp'], [13, 'navDown'], [14, 'navLeft'], [15, 'navRight'], [0, 'confirm']];
      for (const [i, a] of edgeMap) {
        const now = btn(i);
        if (now && !this.padPrev[i]) this.edges.add(a);
        this.padPrev[i] = now;
      }
      if (this.menuMode) {
        // stick navigation with repeat guard
        const nav = (axisVal: number, idx: number, neg: EdgeAction, pos: EdgeAction) => {
          const prev = this.padAxesPrev[idx] ?? 0;
          const cur = Math.abs(axisVal) > 0.6 ? Math.sign(axisVal) : 0;
          if (cur !== 0 && cur !== prev) this.edges.add(cur < 0 ? neg : pos);
          this.padAxesPrev[idx] = cur;
        };
        nav(pad.axes[1] ?? 0, 1, 'navUp', 'navDown');
        nav(pad.axes[0] ?? 0, 0, 'navLeft', 'navRight');
      }
    }

    // Touch
    const t = this.touch;
    if (t.active) {
      if (Math.abs(t.steer) > 0.02) steer = t.steer;
      if (Math.abs(t.lean) > 0.02) lean = t.lean;
      if (t.pedal) { pedal = 1; noHander = true; }
      if (t.brake) { brake = 1; superman = true; }
      if (t.pop) pop = true;
      if (t.spinL) spin = -1;
      if (t.spinR) spin = 1;
    }

    const s = this.state;
    s.steer = clamp(steer * this.sensitivity, -1, 1);
    s.pedal = pedal;
    s.brake = brake;
    s.lean = clamp(lean, -1, 1);
    s.spin = clamp(spin, -1, 1);
    s.pop = pop;
    s.noHander = noHander;
    s.superman = superman;
    s.barspinTap = barspin;
  }
  private padUpTime = 0;

  /** Rumble when supported (gamepad). */
  rumble(strength: number, ms: number) {
    const pad = this.readPad() as (Gamepad & { vibrationActuator?: { playEffect?: (t: string, p: object) => Promise<unknown> } }) | null;
    try {
      pad?.vibrationActuator?.playEffect?.('dual-rumble', { duration: ms, strongMagnitude: clamp(strength, 0, 1), weakMagnitude: clamp(strength * 0.6, 0, 1) });
    } catch { /* ignore */ }
  }
}
