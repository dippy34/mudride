// How far the carved trail sits below (or above) the natural terrain along the main line.
import { buildWorld } from '../src/world/world';
import { COURSES } from '../src/courses';
(async () => {
  const ids = process.argv[3] ? [process.argv[3]] : COURSES.map((c) => c.id);
  for (const id of ids) {
    const def = COURSES.find((c) => c.id === id)!;
    const w = await buildWorld(def);
    for (const t of w.trails) {
      let deep = 0, high = 0, nDeep = 0;
      const spots: string[] = [];
      for (let s = 0; s < t.length; s += 2) {
        const p = t.pointAt(s);
        // natural terrain a few metres either side of the trail (outside the carve)
        const dir = t.dirAt(s);
        const lx = dir.z, lz = -dir.x, off = t.widthAt(s) / 2 + 3;
        const side = (def.terrain(p.x + lx * off, p.z + lz * off, w.noise) + def.terrain(p.x - lx * off, p.z - lz * off, w.noise)) / 2;
        if (w.jumps.some((j) => j.trail === t && s > j.sStart - 3 && s < j.sEnd + 6)) continue;
        const d = side - t.centerY(s);
        if (d > 1.2) { nDeep++; if (spots.length < 8 && (spots.length === 0 || !spots[spots.length - 1].startsWith(`${Math.round(s / 20) * 20}`))) spots.push(`${s.toFixed(0)}(${d.toFixed(1)})`); }
        deep = Math.max(deep, d); high = Math.min(high, d);
      }
      console.log(`${def.name.padEnd(20)} ${t.id.padEnd(6)} max cut ${deep.toFixed(1)}m, max fill ${(-high).toFixed(1)}m, ${((nDeep * 2) / t.length * 100).toFixed(0)}% of length cut >1.2m ${spots.join(' ')}`);
    }
  }
})();
