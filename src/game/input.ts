// Keyboard, gamepad and touch, folded into one BikeInput plus a few one-shot actions.
import { clamp } from '../core/math';
import { BikeInput, neutralInput } from '../sim/bike';

/** Time constants of digital steering (s): towards a held key, and back to centre. */
export const STEER_TAU_ON = 0.14;
export const STEER_TAU_OFF = 0.11;

export type Action = 'pause' | 'respawn' | 'restart' | 'camera' | 'confirm' | 'back' | 'photo' | 'mute' | 'blur';
export type Device = 'keyboard' | 'gamepad' | 'touch';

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

const TRICK_KEYS: Record<string, number> = {
  Digit1: 1,
  Digit2: 2,
  Digit3: 3,
  Digit4: 4,
  Digit5: 5,
  KeyZ: 1,
  KeyX: 2,
  KeyV: 3,
  KeyB: 4,
  KeyN: 5,
  Numpad1: 1,
  Numpad2: 2,
  Numpad3: 3,
  Numpad4: 4,
  Numpad5: 5,
};

/** Keys the game uses; their default browser behaviour (scrolling, quick find) is suppressed. */
const GAME_KEYS = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space', 'Backspace', 'Slash', 'Quote']);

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

export class Input {
  readonly state: BikeInput = neutralInput();
  device: Device = 'keyboard';
  /** Touch: pedal automatically unless braking. */
  autoPedal = true;
  /** Set by the touch UI. */
  touch = { left: false, right: false, pedal: false, brake: false, hop: false, flip: false, trick: false };
  /** True while any "start" style input is held (space, enter, A button, tap). */
  anyStart = false;

  private keys = new Set<string>();
  private actions = new Set<Action>();
  private steer = 0;
  private padPrev: boolean[] = [];
  private trickCycle = 0;
  private touchTrickHeld = false;
  private enabled = true;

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
    if (target && (target.tagName === 'INPUT' || target.tagName === 'SELECT' || target.tagName === 'TEXTAREA')) return;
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
      Object.assign(this.state, neutralInput());
      this.steer = 0;
    }
  }

  private key(...codes: string[]): boolean {
    for (const c of codes) if (this.keys.has(c)) return true;
    return false;
  }

  /** Sample all devices. `airborne` switches left/right from steering to whipping. */
  update(dt: number, airborne: boolean): void {
    const st = this.state;
    let steerTarget = 0;
    let pedal = 0;
    let brake = 0;
    let lean = 0;
    let spin = 0;
    let crouch = false;
    let trick = 0;
    let analogSteer: number | null = null;
    let start = false;

    // --- Keyboard ---------------------------------------------------------------------------------
    if (this.key('KeyA', 'ArrowLeft')) steerTarget += 1;
    if (this.key('KeyD', 'ArrowRight')) steerTarget -= 1;
    if (this.key('KeyW', 'ArrowUp')) pedal = 1;
    if (this.key('KeyS', 'ArrowDown')) brake = 1;
    if (this.key('ShiftLeft', 'ShiftRight', 'KeyK')) lean -= 1;
    if (this.key('KeyF', 'KeyI', 'Slash')) lean += 1;
    if (this.key('KeyQ', 'KeyJ')) spin += 1;
    if (this.key('KeyE', 'KeyL')) spin -= 1;
    if (this.key('Space')) crouch = true;
    for (const code of this.keys) {
      const t = TRICK_KEYS[code];
      if (t) trick = t;
    }
    if (this.key('Space', 'Enter')) start = true;

    // --- Gamepad ----------------------------------------------------------------------------------
    const pads = readPads();
    for (const pad of pads) {
      if (!pad || !pad.connected || pad.mapping !== 'standard') continue;
      const b = (i: number): number => (pad.buttons[i] ? pad.buttons[i].value : 0);
      const dz = (x: number, d = 0.14): number => (Math.abs(x) < d ? 0 : (x - Math.sign(x) * d) / (1 - d));
      const sx = dz(pad.axes[0] ?? 0);
      const sy = dz(pad.axes[1] ?? 0, 0.35);
      const active = Math.abs(sx) > 0 || Math.abs(sy) > 0 || pad.buttons.some((x) => x.pressed);
      if (active) this.device = 'gamepad';
      if (this.device !== 'gamepad') continue;
      if (sx !== 0) analogSteer = -sx * Math.abs(sx) * 0.4 - sx * 0.6;
      if (b(14) > 0.5) steerTarget += 1;
      if (b(15) > 0.5) steerTarget -= 1;
      pedal = Math.max(pedal, b(7));
      brake = Math.max(brake, b(6));
      if (sy !== 0) lean += -sy;
      if (b(4) > 0.5) spin += 1;
      if (b(5) > 0.5) spin -= 1;
      if (b(0) > 0.5) crouch = true;
      if (b(2) > 0.5) trick = 1;
      if (b(3) > 0.5) trick = 2;
      if (b(1) > 0.5) trick = 3;
      if (b(12) > 0.5) trick = 4;
      if (b(13) > 0.5) trick = 5;
      if (b(0) > 0.5 || b(9) > 0.5) start = true;
      const edge = (i: number, a: Action): void => {
        const down = b(i) > 0.5;
        if (down && !this.padPrev[i]) this.actions.add(a);
        this.padPrev[i] = down;
      };
      edge(9, 'pause');
      edge(8, 'respawn');
      edge(11, 'camera');
      edge(0, 'confirm');
      break;
    }

    // --- Touch ------------------------------------------------------------------------------------
    const t = this.touch;
    if (this.device === 'touch') {
      if (t.left) steerTarget += 1;
      if (t.right) steerTarget -= 1;
      if (t.brake) brake = 1;
      if (t.pedal || (this.autoPedal && !t.brake)) pedal = 1;
      if (t.hop) crouch = true;
      if (t.flip) lean -= 1;
      if (t.trick) {
        if (!this.touchTrickHeld) this.trickCycle = (this.trickCycle % 5) + 1;
        trick = this.trickCycle;
      }
      this.touchTrickHeld = t.trick;
    }

    if (!this.enabled) {
      Object.assign(st, neutralInput());
      this.anyStart = start;
      return;
    }

    steerTarget = clamp(steerTarget, -1, 1);
    if (analogSteer !== null) {
      this.steer = clamp(analogSteer + steerTarget, -1, 1);
    } else {
      // Digital steering is a short lag towards the key. Taps then average out to proportional
      // steering: a held key is full lock and quick taps are a nudge of matching size.
      const opposing = steerTarget !== 0 && this.steer !== 0 && Math.sign(steerTarget) !== Math.sign(this.steer);
      const tau = steerTarget === 0 ? STEER_TAU_OFF : opposing ? STEER_TAU_ON * 0.6 : STEER_TAU_ON;
      this.steer += (steerTarget - this.steer) * (1 - Math.exp(-dt / tau));
      if (steerTarget === 0 && Math.abs(this.steer) < 0.003) this.steer = 0;
    }
    if (airborne) {
      st.steer = this.steer * 0.3;
      st.whip = this.steer;
    } else {
      st.steer = this.steer;
      st.whip = 0;
    }
    st.pedal = pedal;
    st.brake = brake;
    st.lean = clamp(lean, -1, 1);
    st.spin = clamp(spin, -1, 1);
    st.crouch = crouch;
    st.trick = trick;
    this.anyStart = start;
  }
}
