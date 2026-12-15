import { buildWorld } from '../src/world/world';
import { COURSES } from '../src/courses';
(async () => {
  const id = process.argv[3] ?? 'pinewood';
  const def = COURSES.find((c) => c.id === id) ?? COURSES[0];
  const w = await buildWorld(def);
  const t = w.main;
  const rows: string[] = [];
  for (let s = 0; s < t.length; s += 25) {
    const p = t.pointAt(s);
    const raw = def.terrain(p.x, p.z, w.noise);
    rows.push(`s=${s.toFixed(0).padStart(5)} x=${p.x.toFixed(0).padStart(5)} z=${p.z.toFixed(0).padStart(5)} raw=${raw.toFixed(1).padStart(6)} hf=${w.hf.heightAt(p.x, p.z).toFixed(1).padStart(6)} trail=${t.centerY(s).toFixed(1).padStart(6)} base=${t.sampleArr(t.base, s).toFixed(1)}`);
  }
  console.log(rows.join('\n'));
})();
