import { Trail } from '../src/world/trail';
import { COURSES } from '../src/courses';
const id = process.argv[3] ?? 'canyon';
const def = COURSES.find((c) => c.id === id)!;
const t = new Trail({ ...def.trails[0], features: [] }, 1);
const rows: string[] = [];
for (let s = 0; s < t.length; s += 20) rows.push(`${s}:${(1 / Math.max(1e-4, Math.abs(t.kappa[Math.round(s / 0.25)]))).toFixed(0)}`);
console.log(rows.join(' '));
