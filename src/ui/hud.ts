// In-ride heads-up display: timer, speed, minimap, tasks, trick feed, countdown, toasts and lessons.
import { Vector3 } from 'three';
import type { Ride } from '../game/ride';
import { settings } from '../core/settings';
import { h, icon, fmtTime } from './dom';

const KEY_HTML: Record<string, string> = {};

function lessonHtml(t: string) {
  // [W] style key references become kbd chips
  return t.replace(/\[([^\]]+)\]/g, (_m, k) => `<kbd>${KEY_HTML[k] ?? k}</kbd>`);
}

export class Hud {
  root: HTMLElement;
  private timer: HTMLElement;
  private cp: HTMLElement;
  private score: HTMLElement;
  private coins: HTMLElement;
  private speedV: HTMLElement;
  private speedArc: SVGPathElement;
  private speedUnit: HTMLElement;
  private air: HTMLElement;
  private feed: HTMLElement;
  private toasts: HTMLElement;
  private center: HTMLElement;
  private lesson: HTMLElement;
  private popHint: HTMLElement;
  private taskEls = new Map<string, HTMLElement>();
  private mini: HTMLCanvasElement;
  private mctx: CanvasRenderingContext2D;
  private fps: HTMLElement;
  private fpsAcc = 0; private fpsN = 0;
  private trailPaths: { pts: Float32Array; main: boolean }[] = [];
  private offs: (() => void)[] = [];
  private photoUi: HTMLElement;
  onPause: (() => void) | null = null;

  constructor(private ride: Ride) {
    const def = ride.def;
    this.timer = h('div', { class: 'timer num' }, '0:00.00');
    this.cp = h('div', { class: 'cp' });
    this.score = h('div', { class: 'score num' }, '0');
    this.coins = h('div', { class: 'coins-hud num' }, h('i'), '0');
    const tl = h('div', { class: 'tl' }, h('div', { class: 'course-name' }, def.name), ride.isRace ? this.timer : null, this.cp, this.score);
    // speedometer arc
    const sp = h('div', { class: 'speedo' });
    sp.innerHTML = `<svg viewBox="0 0 150 150"><path d="M 30 120 A 60 60 0 1 1 120 120" fill="none" stroke="rgba(255,255,255,.16)" stroke-width="9" stroke-linecap="round"/><path class="arc" d="M 30 120 A 60 60 0 1 1 120 120" fill="none" stroke="url(#sg)" stroke-width="9" stroke-linecap="round" pathLength="100" stroke-dasharray="0 100"/><defs><linearGradient id="sg" x1="0" x2="1"><stop offset="0" stop-color="#ffb02e"/><stop offset="1" stop-color="#ff5a1f"/></linearGradient></defs></svg>`;
    this.speedArc = sp.querySelector('.arc') as SVGPathElement;
    this.speedV = h('b', null, '0');
    this.speedUnit = h('small', null, settings.data.speedUnits === 'mph' ? 'MPH' : 'KM/H');
    sp.append(h('div', { class: 'v' }, this.speedV, this.speedUnit));
    this.air = h('div', { class: 'air-meter num' });
    const bl = h('div', { class: 'bl' }, sp, this.air);
    // minimap + tasks
    this.mini = h('canvas', { width: 380, height: 380 });
    this.mctx = this.mini.getContext('2d')!;
    const tasks = h('div', { class: 'hud-tasks' });
    for (const t of def.tasks ?? []) {
      const el = h('div', { class: 'hud-task' }, icon('star'), t.label);
      this.taskEls.set(t.id, el);
      tasks.append(el);
    }
    const tr = h('div', { class: 'tr' }, h('div', { class: 'minimap' }, this.mini), this.coins, tasks);
    this.feed = h('div', { class: 'feed' });
    this.toasts = h('div', { class: 'toasts' });
    this.center = h('div', { class: 'center-msg' });
    this.lesson = h('div', { class: 'lesson off' });
    this.popHint = h('div', { class: 'pop-hint' }, 'POP!');
    this.fps = h('div', { class: 'fps' });
    const pauseBtn = h('button', { class: 'icon-btn pause-btn', 'aria-label': 'Pause', onclick: () => this.onPause?.() }, icon('pause'));
    this.photoUi = h('div', { class: 'photo-ui hidden' },
      h('span', null, h('kbd', null, 'W'), h('kbd', null, 'A'), h('kbd', null, 'S'), h('kbd', null, 'D'), ' orbit'),
      h('span', null, h('kbd', null, 'Q'), h('kbd', null, 'E'), ' zoom'),
      h('span', null, h('kbd', null, 'F'), ' focus blur'),
      h('span', null, h('kbd', null, 'P'), ' exit photo mode'));
    this.root = h('div', { class: 'hud' }, tl, bl, tr, this.feed, this.toasts, this.center, this.lesson, this.popHint, this.fps, pauseBtn, this.photoUi);
    if (!settings.data.showFps) this.fps.classList.add('hidden');
    // minimap geometry
    for (const t of ride.world.trails) {
      const n = Math.ceil(t.length / 4);
      const pts = new Float32Array((n + 1) * 2);
      for (let i = 0; i <= n; i++) { const p = t.pointAt(Math.min(t.length, i * 4)); pts[i * 2] = p.x; pts[i * 2 + 1] = p.z; }
      this.trailPaths.push({ pts, main: t === ride.world.main });
    }
    const ev = ride.events;
    this.offs.push(
      ev.on('countdown', (n) => this.showCount(n)),
      ev.on('tricks', (t) => this.showTricks(t.tricks.map((x) => ({ name: x.name, kind: x.kind })), t.total, t.mult, t.big)),
      ev.on('toast', (t) => this.toast(t.text, t.kind)),
      ev.on('checkpoint', (c) => this.showCheckpoint(c.index, c.count, c.time, c.delta)),
      ev.on('task', (t) => this.taskDone(t.id, t.label)),
      ev.on('lesson', (l) => this.showLesson(l)),
      ev.on('popHint', () => { this.popHint.classList.remove('on'); void this.popHint.offsetWidth; this.popHint.classList.add('on'); }),
      ev.on('photo', (on) => { this.root.classList.toggle('photo', on); this.photoUi.classList.toggle('hidden', !on); }),
    );
    for (const id of ride.tasksDone) this.taskEls.get(id)?.classList.add('done');
    this.cp.textContent = ride.world.checkpoints.length ? `Checkpoint 0/${ride.world.checkpoints.length}` : '';
  }

  private showCount(n: number) {
    this.center.innerHTML = '';
    const el = h('div', { class: `count ${n === 0 ? 'go' : ''}` }, n === 0 ? 'GO!' : String(n));
    this.center.append(el);
    if (n === 0) setTimeout(() => el.remove(), 900);
  }

  private showTricks(tricks: { name: string; kind: string }[], total: number, mult: number, big: boolean) {
    const names = h('div', { class: 'names' }, ...tricks.map((t) => h('div', { class: `t ${t.kind} ${(t.name === 'HEAVY LANDING' || t.name === 'TO FLAT') ? 'bad' : ''}` }, t.name)));
    const el = h('div', { class: `trick-pop ${big ? 'big' : ''}` }, names, total > 0 ? h('div', { class: 'pts num' }, `+${total.toLocaleString()}${mult > 1.01 ? `  ×${mult.toFixed(1)}` : ''}`) : null);
    this.feed.append(el);
    while (this.feed.children.length > 3) this.feed.firstElementChild?.remove();
    setTimeout(() => el.remove(), 2500);
  }

  toast(text: string, kind: string) {
    const el = h('div', { class: `toast ${kind}` }, text);
    this.toasts.append(el);
    while (this.toasts.children.length > 3) this.toasts.firstElementChild?.remove();
    setTimeout(() => el.remove(), 2700);
  }

  private showCheckpoint(i: number, n: number, time: number, delta: number | null) {
    this.cp.innerHTML = '';
    this.cp.append(`Checkpoint ${i + 1}/${n}  `, h('span', { class: 'num' }, fmtTime(time)));
    if (delta != null) this.cp.append(h('span', { class: `delta num ${delta <= 0 ? 'ahead' : 'behind'}` }, `${delta <= 0 ? '−' : '+'}${Math.abs(delta).toFixed(2)}`));
  }

  private taskDone(id: string, label: string) {
    const el = this.taskEls.get(id);
    if (el) { el.classList.add('done', 'flash'); setTimeout(() => el.classList.remove('flash'), 1000); }
    this.toast(`★ ${label}`, 'gold');
  }

  private showLesson(l: { title: string; text: string } | null) {
    if (!l) { this.lesson.classList.add('off'); return; }
    this.lesson.innerHTML = '';
    this.lesson.append(h('b', null, l.title));
    const p = h('p');
    p.innerHTML = lessonHtml(l.text);
    this.lesson.append(p);
    this.lesson.classList.remove('off');
  }

  update(dt: number) {
    const r = this.ride;
    if (r.isRace) this.timer.innerHTML = fmtTime(r.raceTime).replace(/(\.\d+)$/, '<small>$1</small>');
    this.score.textContent = r.score > 0 ? `${r.score.toLocaleString()} pts` : '';
    (this.coins.lastChild as Text).textContent = ` ${r.coinsTaken}/${r.world.collectibles.length}`;
    this.coins.classList.toggle('hidden', r.world.collectibles.length === 0);
    const mph = settings.data.speedUnits === 'mph';
    const v = r.hudSpeed * (mph ? 2.23694 : 3.6);
    this.speedV.textContent = String(Math.round(v));
    this.speedArc.setAttribute('stroke-dasharray', `${Math.min(100, (v / (mph ? 50 : 80)) * 100).toFixed(1)} 100`);
    const ph = r.phys;
    const airOn = !ph.grounded && !ph.crashed && ph.airTime > 0.3;
    this.air.classList.toggle('on', airOn);
    if (airOn) this.air.textContent = `AIR ${ph.airTime.toFixed(1)}s`;
    this.drawMinimap();
    if (settings.data.showFps) {
      this.fpsAcc += dt; this.fpsN++;
      if (this.fpsAcc > 0.5) { this.fps.textContent = `${Math.round(this.fpsN / this.fpsAcc)} fps`; this.fpsAcc = 0; this.fpsN = 0; }
    }
  }

  private drawMinimap() {
    const c = this.mctx, W = this.mini.width;
    const r = this.ride;
    const p = r.phys.crashed ? r.rider.j.hip : r.phys.pos;
    const yaw = Math.atan2(r.camera.getWorldDirection(this.tmpDir).x, this.tmpDir.z);
    const scale = W / 240; // px per metre
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.clearRect(0, 0, W, W);
    c.fillStyle = 'rgba(20, 30, 24, 0.35)';
    c.fillRect(0, 0, W, W);
    // heading-up: rotate world so camera forward points up
    c.setTransform(1, 0, 0, 1, W / 2, W / 2);
    c.rotate(Math.PI + yaw);
    c.scale(-scale, scale);
    c.translate(-p.x, -p.z);
    c.lineCap = 'round'; c.lineJoin = 'round';
    for (const t of this.trailPaths) {
      c.beginPath();
      for (let i = 0; i < t.pts.length; i += 2) { if (i === 0) c.moveTo(t.pts[i], t.pts[i + 1]); else c.lineTo(t.pts[i], t.pts[i + 1]); }
      c.strokeStyle = 'rgba(0,0,0,.45)'; c.lineWidth = (t.main ? 9 : 6) / scale; c.stroke();
      c.strokeStyle = t.main ? '#f4e2c4' : 'rgba(244,226,196,.6)'; c.lineWidth = (t.main ? 5 : 3) / scale; c.stroke();
    }
    // checkpoints & finish
    r.world.checkpoints.forEach((cp, i) => {
      c.fillStyle = i < r.checkpointIdx ? 'rgba(126,227,107,.9)' : '#5fb6ff';
      c.beginPath(); c.arc(cp.x, cp.z, 7 / scale, 0, Math.PI * 2); c.fill();
    });
    const f = r.world.finish;
    if (f && r.hasFinish) {
      c.fillStyle = '#ffffff'; c.beginPath(); c.arc(f.x, f.z, 9 / scale, 0, Math.PI * 2); c.fill();
      c.fillStyle = '#ff6a2b'; c.beginPath(); c.arc(f.x, f.z, 5 / scale, 0, Math.PI * 2); c.fill();
    }
    c.fillStyle = '#ffc83a';
    r.world.collectibles.forEach((cc, i) => { if (!r.view.coinTaken[i]) { c.beginPath(); c.arc(cc.x, cc.z, 3.5 / scale, 0, Math.PI * 2); c.fill(); } });
    // rider arrow (always up)
    c.setTransform(1, 0, 0, 1, W / 2, W / 2);
    const by = r.phys.yaw - yaw;
    c.rotate(-by);
    c.beginPath(); c.moveTo(0, -16); c.lineTo(11, 12); c.lineTo(0, 6); c.lineTo(-11, 12); c.closePath();
    c.fillStyle = '#ff6a2b'; c.strokeStyle = '#fff'; c.lineWidth = 3; c.fill(); c.stroke();
  }
  private tmpDir = new Vector3();

  dispose() {
    for (const o of this.offs) o();
    this.root.remove();
  }
}
