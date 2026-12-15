// On-screen touch controls: left stick (steer + lean), right buttons (pedal, brake, pop, spins).
import type { Input } from '../core/input';
import { h, icon } from './dom';

export class TouchControls {
  root: HTMLElement;
  constructor(private input: Input, onPause: () => void, onReset: () => void, onCamera: () => void) {
    const knob = h('div', { class: 'knob' });
    const stick = h('div', { class: 'stick' }, knob);
    const t = input.touch;
    let sid: number | null = null;
    const moveStick = (e: PointerEvent) => {
      const r = stick.getBoundingClientRect();
      const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
      let dx = (e.clientX - cx) / (r.width / 2), dy = (e.clientY - cy) / (r.height / 2);
      const l = Math.hypot(dx, dy);
      if (l > 1) { dx /= l; dy /= l; }
      knob.style.transform = `translate(${dx * 44}px, ${dy * 44}px)`;
      t.steer = Math.abs(dx) < 0.12 ? 0 : dx;
      t.lean = Math.abs(dy) < 0.3 ? 0 : -dy;
      t.active = true;
    };
    stick.addEventListener('pointerdown', (e) => { sid = e.pointerId; stick.setPointerCapture(e.pointerId); moveStick(e); });
    stick.addEventListener('pointermove', (e) => { if (e.pointerId === sid) moveStick(e); });
    const endStick = (e: PointerEvent) => { if (e.pointerId !== sid) return; sid = null; knob.style.transform = ''; t.steer = 0; t.lean = 0; };
    stick.addEventListener('pointerup', endStick);
    stick.addEventListener('pointercancel', endStick);
    const hold = (label: string, key: 'pedal' | 'brake' | 'pop' | 'spinL' | 'spinR', cls = '') => {
      const b = h('div', { class: `tb ${cls}` }, label);
      const on = (e: PointerEvent) => { e.preventDefault(); b.setPointerCapture(e.pointerId); t[key] = true; t.active = true; b.classList.add('on'); };
      const off = () => { t[key] = false; b.classList.remove('on'); };
      b.addEventListener('pointerdown', on);
      b.addEventListener('pointerup', off);
      b.addEventListener('pointercancel', off);
      return b;
    };
    const btns = h('div', { class: 'tbtns' }, hold('↺', 'spinL'), hold('PEDAL', 'pedal'), hold('POP', 'pop', 'pop'), hold('↻', 'spinR'), hold('BRAKE', 'brake'));
    const top = h('div', { class: 'ttop' },
      h('button', { class: 'icon-btn', onclick: onReset, 'aria-label': 'Reset' }, icon('reset')),
      h('button', { class: 'icon-btn', onclick: onCamera, 'aria-label': 'Camera' }, icon('camera')),
      h('button', { class: 'icon-btn', onclick: onPause, 'aria-label': 'Pause' }, icon('pause')));
    this.root = h('div', { class: 'touch' }, stick, btns, top);
  }
  show(on: boolean) { this.root.classList.toggle('hidden', !on); if (!on) this.input.touch.active = false; }
}
