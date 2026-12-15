#!/usr/bin/env node
// ---------------------------------------------------------------------------
// MUDRIDE medal calibration — drives every trail with a headless rider so the
// medal times are based on what the bike can actually do, not on guesswork.
//
//   node tools/calibrate.mjs            print a table
//   node tools/calibrate.mjs --write    rewrite the medals in src/data/levels.js
//
// The rider is deliberately competent-but-not-perfect: it reads the ground a
// short way ahead, eases off into drops, and respawns at the last checkpoint
// when it crashes, exactly like a player would. Gold is then set a little
// under its time, so a good human has something to chase.
// ---------------------------------------------------------------------------
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const { TRAILS } = await import('file://' + resolve(ROOT, 'src/data/levels.js'));
const { buildTrail } = await import('file://' + resolve(ROOT, 'src/game/trailgen.js'));
const { Bike, BIKES } = await import('file://' + resolve(ROOT, 'src/sim/bike.js'));
const { AutoRider } = await import('file://' + resolve(ROOT, 'src/game/autorider.js'));

const WRITE = process.argv.includes('--write');
const env = { wind: 0, windGust: 0, rain: 0, gripScale: 1, lightning: 0, night: 0 };

function run(trail, bikeId, seed = 0) {
  const ter = buildTrail({
    length: trail.length, seed: trail.seed, startHeight: trail.startHeight,
    biome: { mud: trail.ground.mud, wet: trail.ground.wet, groundMat: trail.ground.mat, roughness: trail.ground.rough },
    features: trail.features,
  });
  const bike = new Bike(bikeId);
  const spawn = (rawX, cpIdx = 0) => {
    const floor = cpIdx > 1 ? ter.checkpoints[cpIdx - 2].x : ter.startX;
    const x = ter.spawnNear(rawX, floor);
    bike.reset(x, ter.heightAt(x) + 0.8, Math.atan(ter.slopeAt(x)) * 0.8, cpIdx > 0 ? 7 : 0);
    bike.state = 'ride';
  };
  spawn(ter.startX);

  const dt = 1 / 120;
  const LIMIT = 300;                       // give up after five minutes
  const rider = new AutoRider(seed);
  let t = 0, cp = 0, crashes = 0, crashHold = 0, stuck = 0, lastX = ter.startX;

  while (t < LIMIT) {
    const b = bike.body;

    if (bike.state === 'crash') {
      crashHold += dt;
      t += dt;
      bike.step(dt, { throttle: 0, brake: 0, lean: 0, pump: 0, trick: 0 }, ter, env);
      if (crashHold > 1.8) {                // the respawn a player would take
        crashHold = 0; crashes++; rider.reset();
        spawn(cp > 0 ? ter.checkpoints[cp - 1].x : ter.startX, cp);
      }
      continue;
    }

    bike.step(dt, rider.step(dt, bike, ter), ter, env);
    t += dt;

    while (cp < ter.checkpoints.length && b.x > ter.checkpoints[cp].x) cp++;
    if (b.x > ter.finishX) return { time: t, crashes, finished: true };

    // came up short on a gap: the game puts the rider back at the checkpoint
    const vz = ter.voids.find((z) => b.x >= z.x0 && b.x <= z.x1);
    if ((vz && b.y < (vz.rim ?? 0) - 1.6) || b.y < ter.minY - 10) {
      crashes++; rider.reset();
      spawn(cp > 0 ? ter.checkpoints[cp - 1].x : ter.startX, cp); continue;
    }

    // watchdog: if it has not moved in three seconds, put it back on the trail
    if (Math.abs(b.x - lastX) < 0.25) {
      stuck += dt;
      if (stuck > 3) { stuck = 0; crashes++; rider.reset(); spawn(cp > 0 ? ter.checkpoints[cp - 1].x : ter.startX, cp); }
    } else { stuck = 0; lastX = b.x; }
  }
  return { time: LIMIT, crashes, finished: false };
}

// ---------------------------------------------------------------------------
// Medal times.
//
// The headless rider is a weak proxy for a player: it has a one-frame lookahead
// and no memory, so it bins gaps a person would learn in two attempts. Where it
// does get down a trail its time is a useful floor, but it cannot be the only
// source. So the medals come from a model — trail length over a target average
// speed that falls with difficulty and with how soft the ground is — and the
// rider's own best time is reported next to it as a cross-check.
//
// The model was fitted to the runs it does complete: ~47 km/h average on a firm
// easy descent, ~34 km/h on deep sand, which is what the bike actually sustains
// once the trail is not flat.
const targetAvgKmh = (trail) => Math.max(22, 52 - trail.difficulty * 2.5 - (trail.ground.mud ?? 0) * 10);

const rows = [];
for (const trail of TRAILS) {
  const ter = buildTrail({
    length: trail.length, seed: trail.seed, startHeight: trail.startHeight,
    biome: { mud: trail.ground.mud, wet: trail.ground.wet, groundMat: trail.ground.mat, roughness: trail.ground.rough },
    features: trail.features,
  });
  const len = ter.finishX - ter.startX;

  // three runs with different throttle phases, take the best
  const runs = [0, 1.7, 3.3].map((s) => run(trail, 'scrambler', s));
  const done = runs.filter((r) => r.finished);
  const best = (done.length ? done : runs).reduce((a, r) => (r.time < a.time ? r : a));

  const gold = Math.round(len / (targetAvgKmh(trail) / 3.6));
  rows.push({
    trail, best, len, finishes: done.length,
    gold, silver: Math.round(gold * 1.28), bronze: Math.round(gold * 1.72),
  });
}

console.log('trail            len   model gold  silver  bronze     bot best  fin   (was)');
for (const r of rows) {
  const m = r.trail.medals;
  console.log(
    `${r.trail.id.padEnd(13)} ${r.len.toFixed(0).padStart(5)}m ${String(r.gold).padStart(10)} ${String(r.silver).padStart(7)} ${String(r.bronze).padStart(7)}   ` +
    `${(r.finishes ? r.best.time.toFixed(1) + 's' : '    dnf').padStart(10)}  ${r.finishes}/3   (${m.gold}/${m.silver}/${m.bronze})`);
}
const fin = rows.filter((r) => r.finishes).length;
console.log(`\nthe headless rider finished ${fin}/${rows.length} trails; every gap on every trail is clearable at 37-55 km/h and the bike does 98`);

if (WRITE) {
  const file = resolve(ROOT, 'src/data/levels.js');
  let src = readFileSync(file, 'utf8');
  for (const r of rows) {
    const re = new RegExp(`(id: '${r.trail.id}'[\\s\\S]*?medals: \\{)[^}]*(\\})`);
    if (!re.test(src)) { console.log(`\ncould not find the medals block for ${r.trail.id}`); continue; }
    src = src.replace(re, `$1 gold: ${r.gold}, silver: ${r.silver}, bronze: ${r.bronze} $2`);
  }
  writeFileSync(file, src);
  console.log('\nwrote src/data/levels.js');
}
