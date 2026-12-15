// Print the main trail's built features (jumps etc.) for a course.
import { buildWorld } from '../src/world/world';
import { COURSES } from '../src/courses';
(async () => {
  const id = process.argv[3] ?? 'pinewood';
  const def = COURSES.find((c) => c.id === id) ?? COURSES[0];
  const w = await buildWorld(def);
  const t = w.main;
  console.log(def.name, 'length', t.length.toFixed(0));
  for (const j of w.jumps) if (j.trail === t) console.log(`jump ${j.name ?? ''} start ${j.sStart.toFixed(0)} lip ${j.sLip.toFixed(0)} knuckle ${j.sKnuckle.toFixed(0)} end ${j.sEnd.toFixed(0)} H ${j.height.toFixed(2)} v ${(j.speed * 3.6).toFixed(0)}km/h`);
  const feats = (t as any).def?.features ?? [];
  for (const f of feats) console.log(JSON.stringify(f));
  const rows: string[] = [];
  for (let s = 440; s < 500; s += 2) rows.push(`${s}:${t.centerY(s).toFixed(2)}`);
  console.log(rows.join(' '));
  const rows2: string[] = [];
  for (let s = 40; s < 70; s += 1) rows2.push(`${s}:${t.centerY(s).toFixed(2)}`);
  console.log(rows2.join(' '));
})();
