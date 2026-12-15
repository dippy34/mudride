// ---------------------------------------------------------------------------
// MUDRIDE — unified input: keyboard, gamepad, touch
// ---------------------------------------------------------------------------
import { clamp, clamp01 } from './math.js';

export const DEFAULT_BINDS = {
  throttle: ['KeyW', 'ArrowUp'],
  brake: ['KeyS', 'ArrowDown'],
  leanBack: ['KeyA', 'ArrowLeft'],
  leanFwd: ['KeyD', 'ArrowRight'],
  pump: ['Space'],
  trick: ['ShiftLeft', 'ShiftRight'],
  reset: ['KeyR'],
  checkpoint: ['KeyC'],
  camera: ['KeyV'],
  pause: ['Escape', 'KeyP'],
  photo: ['KeyF'],
};

export class Input {
  constructor(binds) {
    this.binds = binds || structuredClone(DEFAULT_BINDS);
    this.keys = new Set();
    this.pressedKeys = new Set();
    this.releasedKeys = new Set();
    this.axes = { throttle: 0, brake: 0, lean: 0, pump: 0 };
    this.touch = { throttle: 0, brake: 0, lean: 0, pump: 0, trick: 0, active: false };
    this.padIndex = -1;
    this.padConnected = false;
    this.lastDevice = 'key';
    this._prevPad = {};
    this.enabled = true;
    this._listeners = [];

    const kd = (e) => {
      if (e.repeat) return;
      // don't swallow dev/browser shortcuts
      if (e.metaKey || e.ctrlKey) return;
      this.keys.add(e.code);
      this.pressedKeys.add(e.code);
      this.lastDevice = 'key';
      if (['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Tab'].includes(e.code)) e.preventDefault();
    };
    const ku = (e) => { this.keys.delete(e.code); this.releasedKeys.add(e.code); };
    const blur = () => { this.keys.clear(); };
    addEventListener('keydown', kd, { passive: false });
    addEventListener('keyup', ku);
    addEventListener('blur', blur);
    addEventListener('gamepadconnected', (e) => { this.padIndex = e.gamepad.index; this.padConnected = true; });
    addEventListener('gamepaddisconnected', () => { this.padConnected = false; this.padIndex = -1; });
    this._listeners.push(['keydown', kd], ['keyup', ku], ['blur', blur]);
  }

  bindKey(action, code) { this.binds[action] = [code]; }

  down(action) {
    const codes = this.binds[action];
    if (codes) for (const c of codes) if (this.keys.has(c)) return true;
    return false;
  }
  pressed(action) {
    const codes = this.binds[action];
    if (codes) for (const c of codes) if (this.pressedKeys.has(c)) return true;
    return false;
  }

  // --- gamepad -------------------------------------------------------------
  pollPad() {
    if (!navigator.getGamepads) return null;
    const pads = navigator.getGamepads();
    let pad = this.padIndex >= 0 ? pads[this.padIndex] : null;
    if (!pad) { for (const p of pads) if (p && p.connected) { pad = p; this.padIndex = p.index; break; } }
    this.padConnected = !!pad;
    return pad;
  }

  update() {
    const pad = this.pollPad();
    let t = 0, b = 0, lean = 0, pump = 0, trick = 0;

    if (this.down('throttle')) t = 1;
    if (this.down('brake')) b = 1;
    if (this.down('leanBack')) lean -= 1;
    if (this.down('leanFwd')) lean += 1;
    if (this.down('pump')) pump = 1;
    if (this.down('trick')) trick = 1;

    if (pad) {
      const dz = (v) => (Math.abs(v) < 0.14 ? 0 : (v - Math.sign(v) * 0.14) / 0.86);
      const rt = pad.buttons[7] ? pad.buttons[7].value : 0;
      const lt = pad.buttons[6] ? pad.buttons[6].value : 0;
      const a = pad.buttons[0] ? pad.buttons[0].pressed : false;
      const x = pad.buttons[2] ? pad.buttons[2].pressed : false;
      const lx = dz(pad.axes[0] || 0);
      if (rt > 0.05 || lt > 0.05 || Math.abs(lx) > 0.05 || a) this.lastDevice = 'pad';
      t = Math.max(t, rt);
      b = Math.max(b, lt);
      if (Math.abs(lx) > Math.abs(lean)) lean = lx;
      if (a) pump = 1;
      if (x) trick = 1;
      // dpad fallback
      if (pad.buttons[12] && pad.buttons[12].pressed) t = 1;
      if (pad.buttons[13] && pad.buttons[13].pressed) b = 1;
      if (pad.buttons[14] && pad.buttons[14].pressed) lean = -1;
      if (pad.buttons[15] && pad.buttons[15].pressed) lean = 1;
      this._padEdges(pad);
    }

    if (this.touch.active) {
      t = Math.max(t, this.touch.throttle);
      b = Math.max(b, this.touch.brake);
      if (Math.abs(this.touch.lean) > Math.abs(lean)) lean = this.touch.lean;
      pump = Math.max(pump, this.touch.pump);
      trick = Math.max(trick, this.touch.trick);
      this.lastDevice = 'touch';
    }

    this.axes.throttle = clamp01(t);
    this.axes.brake = clamp01(b);
    this.axes.lean = clamp(lean, -1, 1);
    this.axes.pump = clamp01(pump);
    this.axes.trick = clamp01(trick);
  }

  _padEdges(pad) {
    const map = { 9: 'pause', 8: 'reset', 1: 'resetB', 3: 'camera' };
    this.padPressed = this.padPressed || new Set();
    this.padPressed.clear();
    for (const k in map) {
      const btn = pad.buttons[k];
      const now = btn ? btn.pressed : false;
      if (now && !this._prevPad[k]) this.padPressed.add(map[k]);
      this._prevPad[k] = now;
    }
  }

  padAction(name) { return this.padPressed ? this.padPressed.has(name) : false; }

  endFrame() { this.pressedKeys.clear(); this.releasedKeys.clear(); }
}
