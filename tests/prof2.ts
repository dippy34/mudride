import { buildWorld } from '../src/world/world';
import { COURSES } from '../src/courses';
(async () => {
  const id = process.argv[3] ?? 'pinewood';
  const a = +(process.argv[4] ?? 0), b = +(process.argv[5] ?? 100), st = +(process.argv[6] ?? 2);
  const def = COURSES.find((c) => c.id === id) ?? COURSES[0];
  const w = await buildWorld(def);
  const t = w.main;
  const rows: string[] = [];
  for (let s = a; s < b; s += st) rows.push(`${s}:${t.centerY(s).toFixed(2)}(${t.sampleArr(t.base, s).toFixed(1)})`);
  console.log(rows.join(' '));
})();
