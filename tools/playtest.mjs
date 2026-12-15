#!/usr/bin/env node
// ---------------------------------------------------------------------------
// MUDRIDE play test — hands the controls to the hands-off rider inside a real
// browser and watches the whole game run: physics, rendering, HUD, crashes,
// respawns and results. It is the only check here that exercises the WebGL
// path, so it is where shader errors and undefined-variable bugs in the render
// loop actually surface.
//
//   node tools/serve.mjs &                 # the game needs a server
//   node tools/playtest.mjs                # every trail, 30s each
//   node tools/playtest.mjs granite 60     # one trail, longer
//
// Needs playwright (`npm i -D playwright`), which is not a dependency of the
// game itself — nothing in src/ imports anything.
// ---------------------------------------------------------------------------
import { createRequire } from 'node:module';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const { TRAILS } = await import('file://' + resolve(ROOT, 'src/data/levels.js'));

let chromium;
try { ({ chromium } = createRequire(import.meta.url)('playwright')); }
catch { console.error('playwright is not installed: npm i -D playwright'); process.exit(2); }

const PORT = process.env.PORT || 8111;
const arg = process.argv[2];
const seconds = +(process.argv[3] || 30);
const list = arg ? TRAILS.filter((t) => t.id === arg) : TRAILS;
if (!list.length) { console.error(`no trail "${arg}"`); process.exit(2); }

const b = await chromium.launch({ args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader', '--no-sandbox'] });
let bad = 0;

for (const trail of list) {
  const p = await b.newPage({ viewport: { width: 480, height: 270 }, deviceScaleFactor: 1 });
  const errs = new Map();
  const add = (k) => errs.set(k, (errs.get(k) || 0) + 1);
  p.on('pageerror', (e) => add(e.message + '  ' + ((e.stack || '').split('\n')[1] || '').trim()));
  p.on('console', (m) => { if (m.type() === 'error') add('[console] ' + m.text().slice(0, 160)); });

  try {
    await p.goto(`http://localhost:${PORT}/index.html?go=${trail.id}&auto=1&quality=low`, { waitUntil: 'domcontentloaded' });
    await p.waitForTimeout(seconds * 1000);
    const s = await p.evaluate(() => {
      const g = window.MUDRIDE.game;
      return {
        state: g.state, x: g.bike.body.x, finishX: g.terrain.finishX, cp: g.checkpoint,
        crashes: g.crashes, score: g.tricks.displayScore, time: g.runTime,
        diverged: g.bike.diverged || 0, medal: g.results && g.results.medal,
        hudTime: (document.querySelector('.timer') || {}).textContent,
      };
    });
    const pct = Math.round((s.x - 0) / s.finishX * 100);
    const flags = [];
    if (s.diverged) flags.push(`DIVERGED x${s.diverged}`);
    if (s.score < 0) flags.push('NEGATIVE SCORE');
    if (!s.hudTime) flags.push('NO HUD');
    if (pct < 5) flags.push('WENT NOWHERE');
    if (flags.length || errs.size) bad++;
    console.log(
      `${trail.id.padEnd(13)} ${String(pct).padStart(3)}% of the trail  ` +
      `${String(s.cp)}/3 cps  ${String(s.crashes).padStart(2)} crashes  ` +
      `score ${String(s.score).padStart(6)}  ${s.medal ? s.medal.toUpperCase() : s.state}` +
      (flags.length ? '  <- ' + flags.join(', ') : ''));
    for (const [k, n] of errs) console.log(`   ERROR x${n}: ${k}`);
  } catch (e) {
    bad++;
    console.log(`${trail.id.padEnd(13)} FAILED: ${e.message.split('\n')[0]}`);
  }
  await p.close();
}

await b.close();
console.log(bad ? `\n${bad} trail(s) reported problems` : '\nall trails played clean');
process.exit(bad ? 1 : 0);
