// Keyboard, gamepad and touch, folded into one BikeInput plus a few one-shot actions.
//
// One scheme on every device. The left hand rides (pedal, brake, steer) and the right hand moves
// the rider's weight: forward and back on the ground, pitch and spin in the air. In the air the
// left hand throws tricks instead: sideways whips the bike, up takes the hands off (a tap spins
// the bars) and down stretches the rider out behind it.
import { clamp } from '../core/math';
import { BikeInput, TRICK_BARSPIN, TRICK_NOFOOTER, TRICK_NOHANDER, TRICK_SUPERMAN, TRICK_TAILWHIP, neutralInput } from '../sim/bike';

export type Action = 'pause' | 'respawn' | 'restart' | 'camera' | 'confirm' | 'back' | 'photo' | 'mute' | 'blur';
export type Device = 'keyboard' | 'gamepad' | 'touch';

/** An "up" press in the air shorter than this (s) is a bar spin; held longer it takes the hands off. */
export const TAP_TIME = 0.2;
/** How long a tapped bar spin is asked of the bike (s): long enough to start, shorter than one turn. */
const BARSPIN_PULSE = 0.25;

const ACTION_KEYS: Record<string, Action> = {
  Escape: 'pause',
  KeyP: 'pause',
  KeyR: 'respawn',
  KeyT: 'restart',
  Backspace: 'restart',
  KeyC: 'camera',
  Enter: 'confirm',
  NumpadEnter: 'confirm',
  KeyH: 'photo',
  KeyM: 'mute',
};

/** Every trick also has a key of its own. */
const TRICK_KEYS: Record<string, number> = {
  Digit1: TRICK_NOHANDER,
  Digit2: TRICK_SUPERMAN,
  Digit3: TRICK_NOFOOTER,
  Digit4: TRICK_TAILWHIP,
  Digit5: TRICK_BARSPIN,
  Numpad1: TRICK_NOHANDER,
  Numpad2: TRICK_SUPERMAN,
  Numpad3: TRICK_NOFOOTER,
  Numpad4: TRICK_TAILWHIP,
  Numpad5: TRICK_BARSPIN,
};

/** Keys the game uses; their default browser behaviour (scrolling, going back a page) is suppressed. */
const GAME_KEYS = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space', 'Backspace']);

let padsBlocked = false;

/** Connected gamepads. An embedding frame may forbid the API outright; then there are simply none. */
export function readPads(): readonly (Gamepad | null)[] {
  if (padsBlocked || typeof navigator.getGamepads !== 'function') return [];
  try {
    return navigator.getGamepads();
  } catch {
    padsBlocked = true;
    return [];
  }
}

/**
 * A control that means one thing on the ground and another in the air. It remembers where its
 * press began: only a press made in the air throws a trick or a spin, so whatever was held through
 * the take-off (pedalling off a lip, braking into it) never does.
 */
class Latch {
  down = false;
  /** The press began in the air and the bike has not touched down since. */
  air = false;
  /** Seconds held. */
  time = 0;
  /** Length (s) of an air press that ended in this update; -1 otherwise. */
  tapped = -1;

  update(down: boolean, airborne: boolean, dt: number): void {
    this.tapped = -1;
    if (down) {
      if (!this.down) {
        this.air = airborne;
        this.time = 0;
      } else {
        this.time += dt;
        if (!airborne) this.air = false;
      }
    } else {
      if (this.down && this.air && airborne) this.tapped = this.time;
      this.air = false;
    }
    this.down = down;
  }

  /** Held with its meaning on the ground: pressed there, or carried through a landing. */
  get ground(): boolean {
    return this.down && !this.air;
  }

  clear(): void {
    this.down = this.air = false;
    this.time = 0;
    this.tapped = -1;
  }
}

/** Dead zone, rescaled so the output still reaches 1. */
function dead(x: number, d: number): number {
  return Math.abs(x) < d ? 0 : (x - Math.sign(x) * d) / (1 - d);
}

export class Input {
  readonly state: BikeInput = neutralInput();
  device: Device = 'keyboard';
  /** Touch: pedal automatically unless braking. */
  autoPedal = true;
  /** Steering sensitivity setting (1 = stock). Shapes the stick curve; the bike ramps keys by it. */
  steerSens = 1;
  /**
   * Set by the touch UI. Two thumb pads, each -1..1 with x to the right and y up: the left one
   * rides (up pedals, down brakes, sideways steers; in the air, tricks) and the right one is the
   * rider's weight (up forward, down back, sideways spins in the air).
   */
  touch = { lx: 0, ly: 0, rx: 0, ry: 0, jump: false };
  /** True while any "start" style input is held (space, enter, A button, the jump button). */
  anyStart = false;

  private keys = new Set<string>();
  private actions = new Set<Action>();
  private padPrev: boolean[] = [];
  private enabled = true;
  /** Left hand up / down: pedal and brake on the ground, tricks in the air (keys and the touch pad). */
  private up = new Latch();
  private dn = new Latch();
  /** The same two tricks on a gamepad's left stick, where up and down do nothing on the ground. */
  private padUp = new Latch();
  private padDn = new Latch();
  /** Spin: left and right keys, and the sideways throw of a stick or pad. */
  private spinL = new Latch();
  private spinR = new Latch();
  private spinStick = new Latch();
  /** Time left (s) of a tapped bar spin. */
  private barspin = 0;

  constructor() {
    window.addEventListener('keydown', (e) => this.onKey(e, true));
    window.addEventListener('keyup', (e) => this.onKey(e, false));
    window.addEventListener('blur', () => {
      this.keys.clear();
      this.actions.add('blur');
    });
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        this.keys.clear();
        this.actions.add('blur');
      }
    });
  }

  private onKey(e: KeyboardEvent, down: boolean): void {
    const target = e.target as HTMLElement | null;
    if (target && (target.tagName === 'INPUT' || target.tagName === 'SELECT' || target.tagName === 'TEXTAREA')) {
      // A focused slider keeps its own keys, but Esc still has to lead back out of the screen.
      if (down && !e.repeat && e.code === 'Escape') this.actions.add('pause');
      return;
    }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (GAME_KEYS.has(e.code)) e.preventDefault();
    if (down) {
      if (!e.repeat) {
        const a = ACTION_KEYS[e.code];
        if (a) this.actions.add(a);
        if (e.code === 'Space') this.actions.add('confirm');
      }
      this.keys.add(e.code);
      this.device = 'keyboard';
    } else {
      this.keys.delete(e.code);
    }
  }

  /** Returns true once for each press of an action. */
  take(a: Action): boolean {
    if (this.actions.has(a)) {
      this.actions.delete(a);
      return true;
    }
    return false;
  }

  push(a: Action): void {
    this.actions.add(a);
  }

  clearActions(): void {
    this.actions.clear();
  }

  setEnabled(on: boolean): void {
    this.enabled = on;
    if (!on) {
      this.keys.clear();
      this.release();
    }
  }

  /** Let go of everything. */
  private release(): void {
    Object.assign(this.state, neutralInput());
    for (const l of [this.up, this.dn, this.padUp, this.padDn, this.spinL, this.spinR, this.spinStick]) l.clear();
    this.barspin = 0;
  }

  private key(...codes: string[]): boolean {
    for (const c of codes) if (this.keys.has(c)) return true;
    return false;
  }

  /** Stick or thumb-pad deflection to steering: soft around the centre, full lock at the edge. */
  private curve(x: number): number {
    const p = clamp(1.5 / Math.max(0.1, this.steerSens), 0.8, 3);
    return Math.sign(x) * Math.pow(Math.abs(x), p);
  }

  /**
   * Sample all devices. `airborne` is true once the bike has properly left the ground: it turns
   * the left hand from riding to tricks and arms the spin.
   */
  update(dt: number, airborne: boolean): void {
    const st = this.state;
    const t = this.touch;
    /** Steering from keys and the d-pad, which the bike ramps in and out. */
    let steerKeys = 0;
    /** Steering from a stick or thumb pad, which the bike follows as it is. */
    let steerStick: number | null = null;
    let pedal = 0;
    let brake = 0;
    let lean = 0;
    let spinAxis = 0;
    let crouch = false;
    let trick = 0;
    let start = false;
    let leftUp = false;
    let leftDown = false;
    let stickUp = false;
    let stickDown = false;

    // --- Keyboard ---------------------------------------------------------------------------------
    if (this.key('KeyA')) steerKeys += 1;
    if (this.key('KeyD')) steerKeys -= 1;
    if (this.key('KeyW')) leftUp = true;
    if (this.key('KeyS')) leftDown = true;
    if (this.key('ArrowUp')) lean += 1;
    if (this.key('ArrowDown')) lean -= 1;
    if (this.key('Space')) crouch = true;
    for (const code of this.keys) {
      const id = TRICK_KEYS[code];
      if (id) trick = id;
    }
    if (this.key('Space', 'Enter', 'NumpadEnter')) start = true;

    // --- Gamepad ----------------------------------------------------------------------------------
    const pads = readPads();
    for (const pad of pads) {
      if (!pad || !pad.connected || pad.mapping !== 'standard') continue;
      const b = (i: number): number => (pad.buttons[i] ? pad.buttons[i].value : 0);
      const lx = dead(pad.axes[0] ?? 0, 0.14);
      const ly = dead(pad.axes[1] ?? 0, 0.3);
      const rx = dead(pad.axes[2] ?? 0, 0.25);
      const ry = dead(pad.axes[3] ?? 0, 0.25);
      const active = lx !== 0 || ly !== 0 || rx !== 0 || ry !== 0 || pad.buttons.some((x) => x.pressed);
      if (active) this.device = 'gamepad';
      if (this.device !== 'gamepad') continue;
      steerStick = this.curve(-lx);
      if (b(14) > 0.5) steerKeys += 1;
      if (b(15) > 0.5) steerKeys -= 1;
      pedal = Math.max(pedal, b(7));
      brake = Math.max(brake, b(6));
      // Stick axes read positive downwards.
      stickUp = ly < -0.5;
      stickDown = ly > 0.5;
      lean += -ry;
      spinAxis += -rx;
      if (b(0) > 0.5) crouch = true;
      if (b(2) > 0.5) trick = TRICK_TAILWHIP;
      if (b(1) > 0.5) trick = TRICK_NOFOOTER;
      if (b(0) > 0.5 || b(9) > 0.5) start = true;
      const edge = (i: number, a: Action): void => {
        const down = b(i) > 0.5;
        if (down && !this.padPrev[i]) this.actions.add(a);
        this.padPrev[i] = down;
      };
      edge(9, 'pause');
      edge(8, 'restart');
      edge(3, 'respawn');
      edge(5, 'camera');
      edge(0, 'confirm');
      break;
    }

    // --- Touch ------------------------------------------------------------------------------------
    if (this.device === 'touch') {
      steerStick = this.curve(-dead(t.lx, 0.12));
      if (t.ly > 0.4) leftUp = true;
      if (t.ly < -0.4) leftDown = true;
      lean += dead(t.ry, 0.25);
      spinAxis += -dead(t.rx, 0.25);
      if (t.jump) crouch = start = true;
    }

    if (!this.enabled) {
      this.release();
      this.anyStart = start;
      return;
    }

    // --- Ground or air ----------------------------------------------------------------------------
    this.up.update(leftUp, airborne, dt);
    this.dn.update(leftDown, airborne, dt);
    this.padUp.update(stickUp, airborne, dt);
    this.padDn.update(stickDown, airborne, dt);
    this.spinL.update(this.key('ArrowLeft'), airborne, dt);
    this.spinR.update(this.key('ArrowRight'), airborne, dt);
    this.spinStick.update(Math.abs(spinAxis) > 0.01, airborne, dt);

    if (this.up.ground) pedal = 1;
    if (this.dn.ground) brake = 1;
    if (this.device === 'touch' && this.autoPedal && !this.up.air && !this.dn.down) pedal = 1;

    let spin = 0;
    if (airborne) {
      if (this.up.tapped >= 0 && this.up.tapped < TAP_TIME) this.barspin = BARSPIN_PULSE;
      if (this.padUp.tapped >= 0 && this.padUp.tapped < TAP_TIME) this.barspin = BARSPIN_PULSE;
      if (trick === 0) {
        if (this.dn.air || this.padDn.air) trick = TRICK_SUPERMAN;
        else if ((this.up.air && this.up.time >= TAP_TIME) || (this.padUp.air && this.padUp.time >= TAP_TIME)) trick = TRICK_NOHANDER;
        else if (this.barspin > 0) trick = TRICK_BARSPIN;
      }
      this.barspin = Math.max(0, this.barspin - dt);
      if (this.spinL.air) spin += 1;
      if (this.spinR.air) spin -= 1;
      if (this.spinStick.air) spin += spinAxis;
    } else {
      this.barspin = 0;
    }

    steerKeys = clamp(steerKeys, -1, 1);
    const steer = clamp(steerKeys + (steerStick ?? 0), -1, 1);
    // The bike sorts ground from air itself: it steers by `steer` on its wheels and whips by `whip` off them.
    st.steer = steer;
    st.whip = steer;
    st.analog = steerStick !== null && steerKeys === 0;
    st.pedal = pedal;
    st.brake = brake;
    st.lean = clamp(lean, -1, 1);
    st.spin = clamp(spin, -1, 1);
    st.crouch = crouch;
    st.trick = trick;
    this.anyStart = start;
  }
}
