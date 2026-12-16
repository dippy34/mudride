// Entry point: start the game on the page's canvas.
import { DebugOpts, Game } from './game/game';
import { RunMode } from './sim/session';

const canvas = document.getElementById('game') as HTMLCanvasElement;
const params = new URLSearchParams(location.search);

// Optional URL switches for testing: ?level=amber&mode=freeride&bot=1&ff=20&q=high&noscale=1
const debug: DebugOpts = {};
if (params.has('level')) debug.level = params.get('level') as string;
if (params.has('mode')) debug.mode = params.get('mode') as RunMode;
if (params.has('bot')) debug.bot = params.get('bot') !== '0';
if (params.has('ff')) debug.ff = parseFloat(params.get('ff') as string) || 0;
if (params.has('noscale')) debug.noscale = true;
if (params.has('q')) debug.quality = params.get('q') as string;
if (params.has('screen')) debug.screen = params.get('screen') as string;
if (params.has('cam')) debug.cam = params.get('cam') as string;
if (params.has('bike')) debug.bike = params.get('bike') as string;
if (params.has('speed')) debug.speed = parseFloat(params.get('speed') as string) || 1;
if (params.has('trick')) debug.trick = parseInt(params.get('trick') as string, 10) || 0;

function fail(message: string): void {
  const ui = document.getElementById('ui');
  if (ui) {
    ui.innerHTML = `<div style="position:absolute;inset:0;display:grid;place-items:center;padding:2em;text-align:center;font:600 18px system-ui;color:#f6f3ea;background:#0b0d10;pointer-events:auto"><div><div style="font-size:42px;font-weight:800;font-style:italic;margin-bottom:.4em">LOAMLINE</div>${message}</div></div>`;
  }
}

try {
  const probe = document.createElement('canvas').getContext('webgl2');
  if (!probe) {
    fail('This game needs WebGL 2. Try a current version of Chrome, Edge, Firefox or Safari with hardware acceleration turned on.');
  } else {
    const game = new Game(canvas, debug);
    (window as unknown as { __game: Game }).__game = game;
  }
} catch (err) {
  console.error(err);
  fail('Something went wrong while starting the renderer. Reloading the page usually fixes it.');
}
