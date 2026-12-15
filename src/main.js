// ---------------------------------------------------------------------------
// MUDRIDE — boot
// ---------------------------------------------------------------------------
import { Game, STATE } from './game/game.js';
import { UI } from './game/ui.js';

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
if (qs.get('quality')) { game.save.s.quality = qs.get('quality'); game.applySettings(); }
let frames = 0;

// ---------------------------------------------------------------------------
// the loop
let last = performance.now();
let acc = 0;
function frame(now) {
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  acc += dt;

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
document.body.classList.add('ready');
requestAnimationFrame(frame);

window.MUDRIDE = { game, ui, STATE };
