// ---------------------------------------------------------------------------
// MUDRIDE — boot
// ---------------------------------------------------------------------------
import { Game, STATE } from './game/game.js';
import { UI } from './game/ui.js';
import { AutoRider } from './game/autorider.js';

const canvas = document.getElementById('gl');
const uiRoot = document.getElementById('ui');
const qs = new URLSearchParams(location.search);

const game = new Game(canvas, uiRoot);
const ui = new UI(game, uiRoot);
game.ui = ui;

// ---------------------------------------------------------------------------
// keyboard that belongs to the shell rather than the bike
window.addEventListener('keydown', (e) => {
  if (ui.handleKeyBinding(e.code)) { e.preventDefault(); return; }
  const s = game.state;
  const typing = /input|textarea/i.test(document.activeElement?.tagName || '');
  if (typing) return;

  if (e.code === 'Escape') {
    e.preventDefault();
    if (s === STATE.PLAY || s === STATE.COUNTDOWN || s === STATE.CRASH) game.setState(STATE.PAUSE);
    else if (s === STATE.PAUSE) game.setState(STATE.PLAY);
    else if (s === STATE.SETTINGS) game.setState(game.prevState === STATE.PAUSE ? STATE.PAUSE : STATE.MENU);
    else if (s !== STATE.MENU) game.setState(STATE.MENU);
    return;
  }
  if (s === STATE.MENU) {
    if (e.code === 'Enter' || e.code === 'Space') { game.audio.resume(); game.setState(STATE.SELECT); e.preventDefault(); }
    if (e.code === 'KeyG') game.setState(STATE.GARAGE);
    return;
  }
  if (s === STATE.RESULTS && (e.code === 'KeyR' || e.code === 'Enter')) { game.restart(); e.preventDefault(); return; }
  if (s === STATE.PAUSE && e.code === 'KeyR') { game.restart(); e.preventDefault(); return; }
  if (s === STATE.PLAY || s === STATE.CRASH) {
    if (e.code === 'KeyP') { game.setState(STATE.PAUSE); e.preventDefault(); }
    if (e.code === 'KeyF') game.photoMode = !game.photoMode;
  }
}, { capture: true });

// first gesture unlocks WebAudio
const unlock = () => { game.audio.resume(); window.removeEventListener('pointerdown', unlock); window.removeEventListener('keydown', unlock); };
window.addEventListener('pointerdown', unlock);
window.addEventListener('keydown', unlock);

window.addEventListener('blur', () => {
  if (game.state === STATE.PLAY || game.state === STATE.COUNTDOWN) game.setState(STATE.PAUSE);
});
document.addEventListener('visibilitychange', () => {
  if (document.hidden && (game.state === STATE.PLAY || game.state === STATE.COUNTDOWN)) game.setState(STATE.PAUSE);
});
addEventListener('contextmenu', (e) => { if (e.target === canvas) e.preventDefault(); });

// ---------------------------------------------------------------------------
// dev / capture hooks
const frameLimit = parseInt(qs.get('frames') || '0', 10);
if (qs.get('quality')) {
  // an explicit quality is a fixed condition for a test or a capture, so the
  // adaptive governor must not move it
  game.save.s.quality = qs.get('quality');
  game.perfLocked = true;
  game.applySettings();
}
let frames = 0;

// ?auto=1 hands the controls to the same rider that runs behind the menus, so
// a headless browser can play the real game — physics, HUD, crashes, respawns
// and all — and surface anything that throws.
let auto = null;
if (qs.get('auto')) {
  auto = new AutoRider(0);
  game.input.touch.active = true;
}
function driveAuto(dt) {
  if (!auto || !game.terrain) return;
  if (game.state !== STATE.PLAY) { Object.assign(game.input.touch, { throttle: 0, brake: 0, lean: 0, pump: 0 }); return; }
  const a = auto.step(dt, game.bike, game.terrain);
  game.input.touch.throttle = a.throttle;
  game.input.touch.brake = a.brake;
  game.input.touch.lean = a.lean;
  game.input.touch.pump = a.pump;
}

// ---------------------------------------------------------------------------
// the loop
let last = performance.now();
let acc = 0;
function frame(now) {
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  acc += dt;

  driveAuto(dt);
  game.update(dt);
  game.render(dt);
  ui.updateHUD(dt);

  frames++;
  if (frameLimit && frames >= frameLimit) {
    try { window.__SHOT = canvas.toDataURL('image/png'); } catch (err) { window.__SHOT = 'err:' + err.message; }
    return;
  }
  requestAnimationFrame(frame);
}

// ---------------------------------------------------------------------------
game.loadShowcase(qs.get('trail') || null);
if (qs.get('go')) game.loadTrail(qs.get('go'));
game.setState(qs.get('go') ? game.state : STATE.MENU);
// ?warm=N advances the simulation N steps without drawing, so a capture or a
// headless test can start from somewhere down the trail instead of paying to
// render every frame of the way there.
const warm = Math.min(4000, parseInt(qs.get('warm') || '0', 10));
for (let i = 0; i < warm; i++) { driveAuto(1 / 60); game.update(1 / 60); }
document.body.classList.add('ready');
requestAnimationFrame(frame);

// `step` lets a headless capture advance the game by hand after it has clicked
// something. With ?frames=N the render loop stops so the page stays responsive,
// and without it rAF under a software GL driver starves every click.
window.MUDRIDE = {
  game, ui, STATE,
  step(n = 60, dt = 1 / 60) {
    for (let i = 0; i < n; i++) { driveAuto(dt); game.update(dt); game.render(dt); ui.updateHUD(dt); }
    try { window.__SHOT = canvas.toDataURL('image/png'); } catch (err) { /* capture is optional */ }
  },
};
