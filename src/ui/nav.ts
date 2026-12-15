// Keyboard / gamepad focus navigation for menus: arrows move between focusable elements by geometry.
import type { Input } from '../core/input';
import { audio } from '../audio/audio';

export class Nav {
  private root: HTMLElement | null = null;
  focused: HTMLElement | null = null;
  onBack: (() => void) | null = null;
  constructor(private input: Input) {
    window.addEventListener('mousemove', () => { if (this.focused && document.body.classList.contains('kbnav')) document.body.classList.remove('kbnav'); });
  }

  setRoot(root: HTMLElement | null, onBack: (() => void) | null = null, initial?: HTMLElement | null) {
    this.root = root;
    this.onBack = onBack;
    this.setFocus(initial ?? (root ? this.items()[0] ?? null : null), false);
  }

  items(): HTMLElement[] {
    if (!this.root) return [];
    return Array.from(this.root.querySelectorAll<HTMLElement>('[data-nav]')).filter((e) => e.offsetParent !== null && !(e as HTMLButtonElement).disabled);
  }

  setFocus(el: HTMLElement | null, sound = true) {
    if (this.focused === el) return;
    this.focused?.classList.remove('focus');
    this.focused = el;
    if (el) {
      el.classList.add('focus');
      el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      el.dispatchEvent(new CustomEvent('navfocus'));
      if (sound) audio.play('hover');
    }
  }

  private move(dx: number, dy: number) {
    const items = this.items();
    if (!items.length) return;
    const cur = this.focused && items.includes(this.focused) ? this.focused : null;
    if (!cur) { this.setFocus(items[0]); return; }
    const a = cur.getBoundingClientRect();
    const ax = a.left + a.width / 2, ay = a.top + a.height / 2;
    let best: HTMLElement | null = null, bestScore = Infinity;
    for (const el of items) {
      if (el === cur) continue;
      const b = el.getBoundingClientRect();
      const bx = b.left + b.width / 2, by = b.top + b.height / 2;
      const ddx = bx - ax, ddy = by - ay;
      const along = ddx * dx + ddy * dy;
      if (along <= 4) continue;
      const across = Math.abs(ddx * dy) + Math.abs(ddy * dx);
      const score = along + across * 2.2;
      if (score < bestScore) { bestScore = score; best = el; }
    }
    if (best) this.setFocus(best);
  }

  update() {
    const i = this.input;
    if (!this.root) return;
    if (i.consume('navUp')) { document.body.classList.add('kbnav'); this.focusedAdjust(0, -1); }
    if (i.consume('navDown')) { document.body.classList.add('kbnav'); this.focusedAdjust(0, 1); }
    if (i.consume('navLeft')) { document.body.classList.add('kbnav'); this.focusedAdjust(-1, 0); }
    if (i.consume('navRight')) { document.body.classList.add('kbnav'); this.focusedAdjust(1, 0); }
    if (i.consume('confirm') && this.focused) { this.focused.click(); }
    if ((i.consume('back') || i.consume('pause')) && this.onBack) { audio.play('back'); this.onBack(); }
  }

  /** Sliders take left/right themselves. */
  private focusedAdjust(dx: number, dy: number) {
    const f = this.focused;
    if (f && dx !== 0 && f.dataset.navRange !== undefined) {
      const inp = f.querySelector('input[type=range]') as HTMLInputElement | null;
      if (inp) {
        const step = Number(inp.step || 1);
        inp.value = String(Number(inp.value) + dx * step);
        inp.dispatchEvent(new Event('input'));
        return;
      }
    }
    if (f && dx !== 0 && f.dataset.navSeg !== undefined) {
      f.dispatchEvent(new CustomEvent('segstep', { detail: dx }));
      return;
    }
    this.move(dx, dy);
  }
}
