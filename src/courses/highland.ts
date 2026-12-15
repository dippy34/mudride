import type { CourseDef } from '../world/course';
import { layout, snake, coinsAlong, PathField } from './helpers';
import { smoothstep } from '../core/math';

// A fast ridge-line race in morning mist, with lochs in the valleys either side.
const pts = snake({ from: [0, -30], to: [-24, 1240], turns: 5, amp: 34, seed: 515, jitter: 10 });
const features = layout(pts, [
  { f: 'rollers', n: 3, h: 0.6 },
  { f: 'jump', h: 1.4, lip: 27, speed: 31, table: true, name: 'heather-table' },
  { f: 'step', h: -1.4, len: 6 },
  { f: 'jump', h: 1.7, lip: 30, speed: 34, name: 'cairn-double' },
  { f: 'rollers', n: 4, h: 0.65 },
  { f: 'jump', h: 1.6, lip: 29, speed: 33, table: true },
  { f: 'drop', h: 1.5, name: 'crag-drop' },
  { f: 'jump', h: 1.9, lip: 31, speed: 35, name: 'loch-gap' },
  { f: 'step', h: -1.5, len: 6 },
  { f: 'jump', h: 1.7, lip: 30, speed: 34, table: true },
  { f: 'rollers', n: 3, h: 0.7 },
  { f: 'jump', h: 2.0, lip: 31, speed: 36, name: 'ridge-double' },
  { f: 'drop', h: 1.4 },
  { f: 'jump', h: 1.8, lip: 30, speed: 35, table: true },
  { f: 'jump', h: 2.1, lip: 31, speed: 36, name: 'last-light' },
], { start: 50, end: 50, kmax: 1 / 34, spacing: 14, spread: true });

let field: PathField | null = null;
const smax = (a: number, b: number, k: number) => { const h = Math.max(k - Math.abs(a - b), 0) / k; return Math.max(a, b) + h * h * k * 0.25; };

export const highland: CourseDef = {
  id: 'highland', name: 'Highland Ridge', subtitle: 'Ridge-line race',
  description: 'Mist pours over the heather as you race the spine of the ridge, lochs glinting far below on both sides. Long, fast and exposed.',
  difficulty: 'hard', kind: 'race', biome: 'highland', weather: 'morning', weathers: ['morning', 'fog', 'overcast', 'clear', 'golden', 'rain'],
  seed: 8181, bounds: [-300, -90, 280, 1300], unlock: 18,
  water: { level: 0, foam: true },
  terrain: (x, z, n) => {
    field ??= new PathField([pts], -310, -100, 290, 1310, 4);
    const d = field.dist(x, z);
    const crest = 118 - z * 0.088;
    const fall = Math.pow(Math.max(0, d - 6) / 55, 1.45) * 24;
    const floor = -7 + n.fbm(x * 0.006 + 2, z * 0.006, 3) * 12;
    const ridge = smax(crest - fall + n.fbm(x * 0.02, z * 0.02, 3) * (0.6 + 1.6 * smoothstep(10, 60, d)), floor, 10);
    const hills = smoothstep(180, 420, d) * (n.ridged(x * 0.004 + 3, z * 0.004, 4) * 90 + 10);
    const top = smoothstep(-25, -90, z) * 14;
    return Math.max(ridge, ridge + hills * 0.9) + top;
  },
  far: { height: 520, snow: 430, rugged: 1.1 },
  trails: [{ id: 'main', points: pts, width: 2.8, autoBerms: 0.9, smooth: 7, maxClimb: 0.02, features, dirtiness: 0.9 }],
  structures: [
    ...Array.from({ length: 9 }, (_, i) => ({ type: 'box' as const, x: -46 + i * 2.6, z: 80 + i * 0.7, len: 2.5, height: 0.9, width: 0.7, yaw: 1.3, style: 'rockblock' as const })),
    ...Array.from({ length: 8 }, (_, i) => ({ type: 'box' as const, x: 40 + i * 2.6, z: 560 - i * 0.8, len: 2.5, height: 0.8, width: 0.7, yaw: 1.9, style: 'rockblock' as const })),
  ],
  props: [
    { type: 'startGate', trail: 'main', s: 8 },
    { type: 'finishArch', trail: 'main', s: -1 },
    { type: 'tape', trail: 'main', from: 2, to: 40 },
    { type: 'hut', x: 22, z: -52, yaw: 0.3 },
    { type: 'tent', x: -18, z: -44, yaw: -0.4, color: 0x2f8a5a },
    { type: 'flags', trail: 'main', from: 12, to: 60, every: 8, colors: [0x2f6fa8, 0xf2f2f2] },
    { type: 'crowd', trail: 'main', from: -60, to: -18, density: 0.6 },
    { type: 'banner', x: 6, z: -42, yaw: 0, text: 'HIGHLAND RIDGE', color: 0x2f6fa8 },
  ],
  spawn: { trail: 'main', s: 3 },
  finish: { trail: 'main', s: -12 },
  checkpoints: [{ trail: 'main', s: 430 }, { trail: 'main', s: 860 }],
  medals: { gold: 146, silver: 164, bronze: 196 },
  tasks: [
    { id: 'finish', label: 'Reach the finish', kind: 'time', value: 9999 },
    { id: 'loch', label: 'Sweet-spot the Loch Gap', kind: 'sweetChain', jumps: ['loch-gap'] },
    { id: 'combo', label: 'Land a 3-trick combo', kind: 'combo', value: 3 },
    { id: 'clean', label: 'Clean run (no crash)', kind: 'noCrash' },
    { id: 'coins', label: 'Collect 25 coins', kind: 'collect', value: 25 },
  ],
  collectibles: coinsAlong('main', 60, 1300, 36, 29),
  music: 'drive', reward: 120, accent: 0x7a9a5a,
};
