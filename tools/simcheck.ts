// Headless trail + physics validation.
//   npx tsx tools/simcheck.ts [levelId] [--all] [--quiet] [--bike id] [--skill 0.9] [--svg out.svg]
// Builds the world, sends the autopilot down the trail and reports how the run went.
import { writeFileSync } from 'node:fs';
import { neutralInput } from '../src/sim/bike';
import { BIKES, bikeById } from '../src/sim/bikes';
import { Autopilot } from '../src/sim/bot';
import { LEVELS, LevelDef, levelById } from '../src/sim/levels';
import { Session } from '../src/sim/session';
import { DS } from '../src/sim/trail';
import { World, buildWorldSync } from '../src/sim/world';

const args = process.argv.slice(2);
const flag = (name: string): boolean => args.includes('--' + name);
const opt = (name: string, def: string): string => {
  const i = args.indexOf('--' + name);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : def;
};
const quiet = flag('quiet');
const verbose = flag('verbose');
const trace = flag('trace');

export interface RunReport {
  level: string;
  finished: boolean;
  time: number;
  crashes: { reason: string; s: number; speed: number }[];
  maxSpeed: number;
  airs: { s: number; dist: number; time: number; height: number; quality: number }[];
  score: number;
  stuck: number;
  /** How each table, double and drop went: the result, and what the bot did against what it was built for. */
  features: { index: number; kind: string; result: string; points: number; lipSpeed: number; landAt: number }[];
  cleaned: number;
}

export function runBot(world: World, bikeId: string, skill: number, log = false): RunReport {
  const session = new Session(world, bikeById(bikeId));
  const bot = new Autopilot(world.trail);
  bot.skill = skill;
  const input = neutralInput();
  const dt = 1 / 120;
  session.begin('timetrial', 0);
  const report: RunReport = { level: world.level.id, finished: false, time: 0, crashes: [], maxSpeed: 0, airs: [], score: 0, stuck: 0, features: [], cleaned: 0 };
  let takeoffS = 0;
  const lipSpeed: number[] = session.featureList.map(() => 0);
  const landAt: number[] = session.featureList.map(() => 0);
  let nextLip = 0;
  let lastLog = -1;
  let stuck = 0;
  for (let step = 0; step < 120 * 600; step++) {
    bot.update(session.bike, session.s, input);
    session.update(dt, input);
    while (nextLip < session.featureList.length && session.s >= session.featureList[nextLip].lipS) lipSpeed[nextLip++] = session.bike.speed;
    for (const ev of session.events) {
      if (ev.type === 'landing' && ev.feature >= 0) landAt[ev.feature] = session.s;
      if (ev.type === 'featureResult') report.features.push({ index: ev.index, kind: ev.kind, result: ev.result, points: ev.points, lipSpeed: lipSpeed[ev.index], landAt: landAt[ev.index] });
      if (ev.type === 'respawn') nextLip = session.featureList.findIndex((f) => f.lipS > session.s);
      if (ev.type === 'crash') report.crashes.push({ reason: ev.reason, s: session.s, speed: ev.speed });
      if (ev.type === 'bike' && ev.ev.type === 'takeoff') takeoffS = session.s;
      if (ev.type === 'bike' && ev.ev.type === 'land') {
        const b = session.bike;
        if (b.lastAirTime > 0.3) report.airs.push({ s: takeoffS, dist: b.lastAirDist, time: b.lastAirTime, height: b.maxAirHeight, quality: ev.ev.b });
      }
    }
    session.events.length = 0;
    if (session.state === 'crashed' && session.crashTimer > 1.5) session.respawn();
    else if (session.stuckTime > 2) {
      stuck++;
      session.respawn();
    }
    if (session.state === 'finished') {
      report.finished = true;
      break;
    }
    if (log && trace && Math.floor(session.time) !== lastLog && Math.floor(session.time) % 2 === 0) {
      lastLog = Math.floor(session.time);
      const b = session.bike;
      console.log(
        `  t=${session.time.toFixed(0).padStart(3)} s=${session.s.toFixed(0).padStart(5)} d=${session.d.toFixed(1).padStart(5)} v=${(b.speed * 3.6).toFixed(0).padStart(3)}km/h ` +
          `vd=${(world.trail.sample(world.trail.vDesign, session.s) * 3.6).toFixed(0).padStart(3)} pitch=${((b.pitch * 180) / Math.PI).toFixed(0).padStart(4)} ` +
          `lean=${((b.lean * 180) / Math.PI).toFixed(0).padStart(4)} comp=${b.comp[0].toFixed(2)}/${b.comp[1].toFixed(2)} ${b.onGround ? 'G' : 'A'} ${session.offCourse ? 'OFF' : ''}`,
      );
    }
    if (report.crashes.length > 60) break;
  }
  report.time = session.time;
  report.stuck = stuck;
  report.maxSpeed = session.maxSpeed;
  report.score = session.tricks.score;
  report.cleaned = session.featuresCleaned;
  if (log) {
    for (const r of report.features) {
      const f = session.featureList[r.index];
      console.log(
        `    #${String(r.index).padStart(2)} ${f.kind.padEnd(6)} lip=${f.lipS.toFixed(0).padStart(4)} gap=${f.gap.toFixed(1).padStart(4)} h=${f.height.toFixed(2)} ` +
          `built for ${(f.speed * 3.6).toFixed(0)} km/h, bot ${(r.lipSpeed * 3.6).toFixed(0)}; sweet spot ${(f.landS - f.lipS).toFixed(1)} m (ramp ${(f.rampS0 - f.lipS).toFixed(1)}..${(f.rampS1 - f.lipS).toFixed(1)}), bot ${r.landAt ? (r.landAt - f.lipS).toFixed(1) : '-'} -> ${r.result} ${r.points}`,
      );
    }
  }
  return report;
}

function describeTrail(world: World): void {
  const t = world.trail;
  const drop = t.y[0] - t.y[t.n - 1];
  console.log(`  trail: ${t.length.toFixed(0)} m, drop ${drop.toFixed(0)} m (avg ${((100 * drop) / t.length).toFixed(1)}%), finish at ${t.finishS.toFixed(0)} m, ${t.checkpoints.length} checkpoints`);
  console.log(`  bounds: x ${t.minX.toFixed(0)}..${t.maxX.toFixed(0)}  z ${t.minZ.toFixed(0)}..${t.maxZ.toFixed(0)}  grid ${world.terrain.nx}x${world.terrain.nz}  minClear ${t.minClear.toFixed(0)} m`);
  console.log('  sections: ' + t.sections.map((s) => `${s.type}(${(s.s1 - s.s0).toFixed(0)})`).join(' '));
  const counts: Record<string, number> = {};
  for (const f of t.features) counts[f.kind] = (counts[f.kind] ?? 0) + 1;
  console.log('  features: ' + Object.entries(counts).map(([k, v]) => `${k}×${v}`).join(', '));
  {
    // How densely the trail is built: the jumps, the first one and the longest stretch without any.
    const jumps = t.features.filter((f) => f.kind === 'table' || f.kind === 'double' || f.kind === 'drop');
    let quiet = 0;
    let from = 0;
    for (const f of jumps) {
      quiet = Math.max(quiet, (f.lipS ?? f.s0) - from);
      from = f.rampS1 ?? f.s1;
    }
    quiet = Math.max(quiet, t.finishS - from);
    const gaps = jumps.filter((f) => f.kind !== 'drop').map((f) => f.gap ?? 0).sort((a, b) => a - b);
    const falls = jumps.filter((f) => f.kind === 'drop').map((f) => f.height ?? 0).sort((a, b) => a - b);
    console.log(
      `  jumps: ${jumps.length} (first lip at ${jumps.length ? (jumps[0].lipS ?? 0).toFixed(0) : '-'} m, longest stretch without one ${quiet.toFixed(0)} m)` +
        (gaps.length ? `, gaps ${gaps[0].toFixed(1)}..${gaps[gaps.length - 1].toFixed(1)} m (median ${gaps[gaps.length >> 1].toFixed(1)})` : '') +
        (falls.length ? `, drops ${falls[0].toFixed(1)}..${falls[falls.length - 1].toFixed(1)} m` : ''),
    );
  }
  if (verbose) {
    for (const f of t.features) {
      if (f.kind === 'table' || f.kind === 'double' || f.kind === 'drop') {
        console.log(`    ${f.kind.padEnd(6)} s=${f.s0.toFixed(0)}..${f.s1.toFixed(0)} lip=${f.lipS?.toFixed(0)} gap=${f.gap?.toFixed(1)} h=${f.height?.toFixed(2)} v=${(t.sample(t.vDesign, f.lipS ?? f.s0) * 3.6).toFixed(0)}km/h`);
      }
    }
  }
  let vmax = 0;
  for (let i = 0; i < t.n; i++) vmax = Math.max(vmax, t.vDesign[i]);
  console.log(`  design speed max ${(vmax * 3.6).toFixed(0)} km/h; trees ${world.scatter.trees.count}, rocks ${world.scatter.rocks.count}, colliders ${world.colliders.count}`);
}

function writeSvg(world: World, file: string): void {
  const t = world.trail;
  const pad = 40;
  const w = t.maxX - t.minX + pad * 2;
  const h = t.maxZ - t.minZ + pad * 2;
  const X = (x: number): string => (x - t.minX + pad).toFixed(1);
  const Z = (z: number): string => (z - t.minZ + pad).toFixed(1);
  const colors: Record<string, string> = { start: '#888', flow: '#2a9d8f', jumps: '#e76f51', tech: '#6d597a', chute: '#d00000', switchbacks: '#f4a261', traverse: '#577590', finish: '#333' };
  let body = '';
  for (const sec of t.sections) {
    let d = '';
    for (let i = Math.round(sec.s0 / DS); i <= Math.min(t.n - 1, Math.round(sec.s1 / DS)); i += 2) d += `${d ? 'L' : 'M'}${X(t.x[i])} ${Z(t.z[i])}`;
    body += `<path d="${d}" fill="none" stroke="${colors[sec.type]}" stroke-width="3"/>`;
  }
  for (const f of t.features) {
    const i = Math.round(((f.lipS ?? (f.s0 + f.s1) / 2) / DS));
    const c = f.kind === 'table' ? '#fff' : f.kind === 'double' ? '#ff0' : f.kind === 'drop' ? '#f0f' : f.kind === 'roller' ? '#9cf' : f.kind === 'rockgarden' ? '#aaa' : '#0f0';
    body += `<circle cx="${X(t.x[i])}" cy="${Z(t.z[i])}" r="3.2" fill="${c}" stroke="#000" stroke-width="0.6"/>`;
  }
  for (const s of t.checkpoints) {
    const i = Math.round(s / DS);
    body += `<rect x="${(+X(t.x[i]) - 4).toFixed(1)}" y="${(+Z(t.z[i]) - 4).toFixed(1)}" width="8" height="8" fill="none" stroke="#00f" stroke-width="1.5"/>`;
  }
  // Elevation profile strip.
  let prof = '';
  const y0 = t.y[0];
  const y1 = t.y[t.n - 1];
  for (let i = 0; i < t.n; i += 4) prof += `${prof ? 'L' : 'M'}${((i / t.n) * w).toFixed(1)} ${(h + 20 + ((y0 - t.y[i]) / (y0 - y1)) * 160).toFixed(1)}`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w.toFixed(0)}" height="${(h + 200).toFixed(0)}" style="background:#1d2a1d">${body}<path d="${prof}" fill="none" stroke="#fff" stroke-width="1.5"/></svg>`;
  writeFileSync(file, svg);
}

function check(level: LevelDef): boolean {
  const t0 = performance.now();
  const world = buildWorldSync(level);
  const t1 = performance.now();
  console.log(`\n== ${level.name} [${level.id}] difficulty ${level.difficulty} — built in ${(t1 - t0).toFixed(0)} ms`);
  if (!quiet) describeTrail(world);
  const svg = opt('svg', '');
  if (svg) writeSvg(world, svg);
  const bikeId = opt('bike', 'ridgeline');
  const skill = parseFloat(opt('skill', '1'));
  const rep = runBot(world, bikeId, skill, verbose);
  const worst = rep.airs.reduce((m, a) => Math.min(m, a.quality), 1);
  const tally: Record<string, number> = {};
  for (const f of rep.features) tally[f.result] = (tally[f.result] ?? 0) + 1;
  console.log(
    `  bot(${bikeId}, skill ${skill}): ${rep.finished ? 'FINISHED' : 'DNF'} in ${rep.time.toFixed(1)} s, crashes ${rep.crashes.length}, max ${(rep.maxSpeed * 3.6).toFixed(0)} km/h, ` +
      `airs ${rep.airs.length} (longest ${rep.airs.reduce((m, a) => Math.max(m, a.dist), 0).toFixed(1)} m, worst landing ${worst.toFixed(2)}), score ${rep.score}`,
  );
  console.log(`  features: ${rep.cleaned}/${world.trail.features.filter((f) => f.kind === 'table' || f.kind === 'double' || f.kind === 'drop').length} cleaned (` + Object.entries(tally).map(([k, v]) => `${k} ${v}`).join(', ') + ')');
  if (!quiet || rep.crashes.length) {
    for (const c of rep.crashes.slice(0, 12)) {
      const f = world.trail.featureAt(c.s);
      console.log(`    crash: ${c.reason} at s=${c.s.toFixed(0)} (${(c.speed * 3.6).toFixed(0)} km/h)${f ? ' on ' + f.kind : ''}`);
    }
  }
  if (verbose) for (const a of rep.airs) console.log(`    air: s=${a.s.toFixed(0)} dist=${a.dist.toFixed(1)} t=${a.time.toFixed(2)} h=${a.height.toFixed(2)} q=${a.quality.toFixed(2)}`);
  return rep.finished && rep.crashes.length === 0;
}

const ids = args.filter((a) => !a.startsWith('--') && LEVELS.some((l) => l.id === a));
const targets = flag('all') ? LEVELS : ids.length ? ids.map(levelById) : [LEVELS[0]];
let ok = true;
for (const level of targets) ok = check(level) && ok;
if (flag('bikes')) {
  for (const b of BIKES) {
    const world = buildWorldSync(targets[0]);
    const rep = runBot(world, b.id, 1);
    console.log(`  ${b.name.padEnd(16)} ${rep.finished ? rep.time.toFixed(1) + ' s' : 'DNF'} crashes ${rep.crashes.length}`);
  }
}
console.log(ok ? '\nALL CLEAN' : '\nISSUES FOUND');
process.exit(flag('all') && !ok ? 1 : 0);
