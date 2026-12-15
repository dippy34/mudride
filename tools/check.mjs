#!/usr/bin/env node
// ---------------------------------------------------------------------------
// MUDRIDE self-check — runs the parts of the game that do not need a GPU:
// module graph, data tables, trail generation, and a headless physics pass on
// every bike over every trail. Exits non-zero on the first hard failure.
//
//   node tools/check.mjs
// ---------------------------------------------------------------------------
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const imp = (p) => import('file://' + resolve(ROOT, p));

let fails = 0, warns = 0;
const ok = (m) => console.log(`  ok    ${m}`);
const warn = (m) => { warns++; console.log(`  warn  ${m}`); };
const fail = (m) => { fails++; console.log(`  FAIL  ${m}`); };
const head = (m) => console.log(`\n${m}`);

// --- 1. modules -------------------------------------------------------------
head('modules');
const mods = {};
for (const p of [
  'src/core/math.js', 'src/core/input.js', 'src/core/save.js', 'src/core/audio.js',
  'src/sim/physics.js', 'src/sim/terrain.js', 'src/sim/bike.js',
  'src/game/trailgen.js', 'src/game/tricks.js',
  'src/data/biomes.js', 'src/data/levels.js',
]) {
  try { mods[p] = await imp(p); ok(p); } catch (e) { fail(`${p} — ${e.message}`); }
}
if (fails) { console.log('\nmodule graph broken, stopping.'); process.exit(1); }

const { BIKES, UPGRADE_DEFS, Bike, GRAVITY } = mods['src/sim/bike.js'];
const { TRAILS } = mods['src/data/levels.js'];
const { BIOMES } = mods['src/data/biomes.js'];
const { buildTrail } = mods['src/game/trailgen.js'];
const { MAT, MAT_PROPS } = mods['src/sim/terrain.js'];
const { TRICK_DEFS } = mods['src/game/tricks.js'];

// --- 2. data tables ---------------------------------------------------------
head('data');
for (const id in BIKES) {
  const b = BIKES[id];
  const missing = ['name', 'mass', 'wheelbase', 'wheelR', 'torque', 'topSpeed', 'stats', 'price']
    .filter((k) => b[k] === undefined);
  if (missing.length) fail(`bike ${id} missing ${missing.join(', ')}`);
  for (const k of ['speed', 'accel', 'grip', 'air', 'weight']) {
    if (!(b.stats[k] >= 0 && b.stats[k] <= 1)) fail(`bike ${id} stat ${k} out of 0..1 (${b.stats[k]})`);
  }
}
ok(`${Object.keys(BIKES).length} bikes`);
if (Object.values(BIKES).filter((b) => b.price === 0).length !== 1) warn('expected exactly one free starter bike');
ok(`${Object.keys(UPGRADE_DEFS).length} upgrade lines, ${Object.values(UPGRADE_DEFS)[0].costs.length} tiers each`);

for (const t of TRAILS) {
  if (!BIOMES[t.biome]) fail(`trail ${t.id} references unknown biome "${t.biome}"`);
  const m = t.medals;
  if (!(m.gold < m.silver && m.silver < m.bronze)) fail(`trail ${t.id} medal times are not ordered gold<silver<bronze`);
  if (!t.objectives.length) fail(`trail ${t.id} has no objectives`);
  const ids = new Set(t.objectives.map((o) => o.id));
  if (ids.size !== t.objectives.length) fail(`trail ${t.id} has duplicate objective ids`);
}
ok(`${TRAILS.length} trails, ${Object.keys(BIOMES).length} biomes`);
ok(`${Object.keys(TRICK_DEFS).length} tricks`);

const totalStars = TRAILS.reduce((a, t) => a + 3 + t.objectives.length, 0);
for (const t of TRAILS) {
  // stars available strictly before this trail must cover its unlock cost
  const before = TRAILS.slice(0, TRAILS.indexOf(t)).reduce((a, x) => a + 3 + x.objectives.length, 0);
  if (t.unlock > before) fail(`trail ${t.id} needs ${t.unlock} stars but only ${before} exist before it`);
}
ok(`progression reachable (${totalStars} stars total)`);

// --- 3. trail generation ----------------------------------------------------
head('trails');
const built = [];
for (const t of TRAILS) {
  try {
    const ter = buildTrail({
      length: t.length, seed: t.seed, startHeight: t.startHeight,
      biome: { mud: t.ground.mud, wet: t.ground.wet, groundMat: t.ground.mat, roughness: t.ground.rough },
      features: t.features,
    });
    const bad = [...ter.base].findIndex((v) => !Number.isFinite(v));
    if (bad >= 0) { fail(`${t.id}: non-finite height at sample ${bad}`); continue; }
    const len = ter.finishX - ter.startX;
    if (len < 150) fail(`${t.id}: only ${len.toFixed(0)} m long`);
    if (!ter.checkpoints.length) fail(`${t.id}: no checkpoints`);
    built.push({ t, ter, len });
    ok(`${t.id.padEnd(13)} ${len.toFixed(0).padStart(4)} m  drop ${ter.totalDrop.toFixed(0).padStart(3)} m  cps ${ter.checkpoints.length}`);
  } catch (e) { fail(`${t.id}: ${e.message}`); }
}

// --- 4. physics -------------------------------------------------------------
head('physics');
// a stand-in for the Env object the renderer normally supplies
const env = { wind: 0, windGust: 0, rain: 0, gripScale: 1, lightning: 0, night: 0 };
function driveFlat(bikeId, mat, mud, seconds = 30) {
  const { Terrain } = mods['src/sim/terrain.js'];
  const ter = new Terrain(600, 0.1);
  for (let i = 0; i < ter.n; i++) { ter.base[i] = 0; ter.mat[i] = mat; ter.mud[i] = mud; ter.wet[i] = mud * 0.5; }
  const bike = new Bike(bikeId);
  bike.reset(20, 1.2, 0);
  const dt = 1 / 120;
  let top = 0, t060 = 0;
  for (let s = 0; s < seconds / dt; s++) {
    bike.step(dt, { throttle: 1, brake: 0, lean: 0, pump: 0, trick: 0 }, ter, env);
    if (!Number.isFinite(bike.body.x) || !Number.isFinite(bike.body.vx)) return { err: 'NaN in body state' };
    top = Math.max(top, bike.speedKmh);
    if (!t060 && bike.speedKmh >= 60) t060 = s * dt;
  }
  return { top, t060 };
}
for (const [label, mat, mud] of [['dirt', MAT.DIRT, 0], ['soft mud', MAT.MUD, 0.5], ['deep mud', MAT.MUD, 1], ['rock', MAT.ROCK, 0], ['snow', MAT.SNOW, 0]]) {
  const r = driveFlat('scrambler', mat, mud);
  if (r.err) { fail(`${label}: ${r.err}`); continue; }
  const line = `${label.padEnd(9)} top ${r.top.toFixed(1).padStart(5)} km/h   0-60 ${(r.t060 ? r.t060.toFixed(2) + ' s' : 'never').padStart(8)}`;
  if (r.top < 8) fail(line + '  (impassable)'); else ok(line);
}

// every bike must survive a long run down every trail without blowing up
head('stability');
for (const { t, ter } of built) {
  for (const id in BIKES) {
    const bike = new Bike(id);
    bike.reset(ter.startX, ter.heightAt(ter.startX) + 0.8, 0);
    const dt = 1 / 120;
    let broke = null;
    for (let s = 0; s < 45 / dt; s++) {
      const lean = Math.sin(s * dt * 0.7) * 0.5;
      bike.step(dt, { throttle: 0.8, brake: 0, lean, pump: 0, trick: 0 }, ter, env);
      const b = bike.body;
      if (!Number.isFinite(b.x) || !Number.isFinite(b.y) || !Number.isFinite(b.a)) { broke = `NaN at ${(s * dt).toFixed(1)}s`; break; }
      if (Math.abs(b.vx) > 200) { broke = `vx ${b.vx.toFixed(0)} m/s at ${(s * dt).toFixed(1)}s`; break; }
      if (b.x > ter.finishX) break;
    }
    if (broke) fail(`${t.id} / ${id}: ${broke}`);
  }
}
if (!fails) ok(`${built.length} trails x ${Object.keys(BIKES).length} bikes, 45 s each, no divergence`);

// --- 5. medal times ---------------------------------------------------------
head('medal times');
// Same model tools/calibrate.mjs writes them from: length over a target average
// speed that falls with difficulty and with how soft the ground is.
const targetAvgKmh = (t) => Math.max(22, 52 - t.difficulty * 2.5 - (t.ground.mud ?? 0) * 10);
for (const { t, len } of built) {
  const expect = len / (targetAvgKmh(t) / 3.6);
  const topKmh = Math.max(...Object.values(BIKES).map((b) => b.topSpeed)) * 3.6;
  const floor = len / (topKmh / 3.6);
  if (t.medals.gold < floor) fail(`${t.id}: gold ${t.medals.gold}s is below the physical floor of ${floor.toFixed(1)}s`);
  else if (t.medals.gold < expect * 0.75) warn(`${t.id}: gold ${t.medals.gold}s is much tighter than the model's ${expect.toFixed(0)}s`);
  else if (t.medals.gold > expect * 1.4) warn(`${t.id}: gold ${t.medals.gold}s is much softer than the model's ${expect.toFixed(0)}s`);
  else ok(`${t.id.padEnd(13)} gold ${String(t.medals.gold).padStart(3)}s  silver ${String(t.medals.silver).padStart(3)}s  bronze ${String(t.medals.bronze).padStart(3)}s   (model ${expect.toFixed(0)}s, ${(len / t.medals.gold * 3.6).toFixed(0)} km/h average)`);
}

// --- 6. gaps are clearable --------------------------------------------------
head('gaps');
const { AutoRider } = await imp('src/game/autorider.js');
const probe = new AutoRider(0);
const topKmh = Math.max(...Object.values(BIKES).map((b) => b.topSpeed)) * 3.6;
let gapCount = 0, worst = 0;
for (const { t, ter } of built) {
  for (const L of probe.launches(ter)) {
    gapCount++;
    const needKmh = L.need * 3.6;
    worst = Math.max(worst, needKmh);
    if (needKmh > topKmh * 0.85) fail(`${t.id}: the gap at ${L.x.toFixed(0)} m needs ${needKmh.toFixed(0)} km/h off a ${L.deg.toFixed(0)} deg lip — too close to the bike's ${topKmh.toFixed(0)} km/h`);
  }
  // and a respawn must leave room to build that speed
  ter.checkpoints.forEach((c, i) => {
    const floor = i > 0 ? ter.checkpoints[i - 1].x : ter.startX;
    const sx = ter.spawnNear(c.x, floor);
    if (ter.inVoid(sx)) fail(`${t.id}: checkpoint ${i + 1} respawns inside a gap`);
    if (ter.slopeAt(sx) > 0.45) fail(`${t.id}: checkpoint ${i + 1} respawns facing up a ${(Math.atan(ter.slopeAt(sx)) * 57.3).toFixed(0)} deg slope`);
    if (ter.mudAt(sx) > 0.75) fail(`${t.id}: checkpoint ${i + 1} respawns axle-deep in mud`);
  });
}
if (!fails) ok(`${gapCount} gaps, hardest needs ${worst.toFixed(0)} km/h of ${topKmh.toFixed(0)}; every respawn is on firm, rideable ground`);

// --- done -------------------------------------------------------------------
console.log(`\n${fails ? 'FAILED' : 'passed'} — ${fails} failure(s), ${warns} warning(s)`);
process.exit(fails ? 1 : 0);
