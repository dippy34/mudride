// Lists the jumps of every course (or one): `node tests/run.mjs features [courseId]`.
import { buildWorld } from '../src/world/world';
import { COURSES } from '../src/courses';
(async () => {
  const only = process.argv[3];
  for (const def of COURSES.filter((c) => !only || c.id === only)) {
    const w = await buildWorld(def);
    const js = w.jumps.filter((j) => j.trail === w.main).map((j) => `${j.name ?? '?'}@${j.sLip.toFixed(0)}(h${j.height.toFixed(1)})`);
    console.log(`${def.id.padEnd(12)} len ${w.main.length.toFixed(0)}  ${js.join(' ')}`);
  }
})();
