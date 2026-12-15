import { buildWorld } from '../src/world/world';
import { COURSES } from '../src/courses';
(async () => {
  for (const def of COURSES) {
    const t0 = Date.now();
    const w = await buildWorld(def);
    const counts: Record<string, number> = {};
    for (const [k, v] of w.decor) counts[k] = v.length;
    console.log(def.id, 'built in', Date.now() - t0, 'ms; trail len', w.main.length.toFixed(0), 'decor', JSON.stringify(counts), 'parts', w.parts.length, 'props', w.props.length, 'coins', w.collectibles.length, 'jumps', w.jumps.length);
    const y0 = w.spawn.y, yf = w.finish ? w.finish.y : NaN;
    console.log(' spawn y', y0.toFixed(1), 'finish y', yf.toFixed(1), 'drop', (y0 - yf).toFixed(1));
  }
})();
