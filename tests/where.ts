import { buildWorld } from '../src/world/world';
import { COURSES } from '../src/courses';
(async () => {
  const def = COURSES.find((c) => c.id === process.argv[3])!;
  const w = await buildWorld(def);
  for (const a of process.argv.slice(4)) { const s = +a; const p = w.main.pointAt(s); const d = w.main.dirAt(s); console.log(`s=${s} x=${p.x.toFixed(1)} z=${p.z.toFixed(1)} y=${p.y.toFixed(2)} dir=(${d.x.toFixed(2)},${d.z.toFixed(2)})`); }
})();
