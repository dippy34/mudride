import type { CourseDef } from '../world/course';
import { layout, snake, coinsAlong, PathField } from './helpers';
import { smoothstep } from '../core/math';

// Desert race down a sandstone wash between terraced canyon walls.
const pts = snake({ from: [0, -30], to: [-30, 1030], turns: 6.5, amp: 46, seed: 71, jitter: 14, ampFn: (t) => 0.7 + 0.5 * Math.sin(t * 5.1) });
const features = layout(pts, [
  { f: 'rollers', n: 3, h: 0.6 },
  { f: 'jump', h: 1.3, lip: 27, speed: 29, table: true, name: 'mesa-table' },
  { f: 'drop', h: 1.2, name: 'ledge-1' },
  { f: 'jump', h: 1.5, lip: 29, speed: 31, name: 'wash-double' },
  { f: 'step', h: -1.4, len: 6 },
  { f: 'jump', h: 1.4, lip: 28, speed: 30, table: true },
  { f: 'rollers', n: 4, h: 0.65 },
  { f: 'drop', h: 1.6, name: 'slickrock-drop' },
  { f: 'jump', h: 1.7, lip: 30, speed: 33, name: 'canyon-gap' },
  { f: 'jump', h: 1.5, lip: 29, speed: 31, table: true },
  { f: 'step', h: -1.6, len: 6 },
  { f: 'jump', h: 1.8, lip: 31, speed: 33, name: 'red-double' },
  { f: 'rollers', n: 3, h: 0.6 },
  { f: 'drop', h: 1.4, name: 'ledge-2' },
  { f: 'jump', h: 1.9, lip: 31, speed: 34, name: 'sunset-gap' },
  { f: 'jump', h: 1.5, lip: 29, speed: 31, table: true },
], { start: 45, end: 45, kmax: 1 / 34, spacing: 14, spread: true });

let field: PathField | null = null;

export const canyon: CourseDef = {
  id: 'canyon', name: 'Red Rock Canyon', subtitle: 'Desert wash race',
  description: 'Drop into a sun-baked wash between towering sandstone terraces. Ledges, step-downs and fast gaps — carry your speed.',
  difficulty: 'medium', kind: 'race', biome: 'desert', weather: 'golden', weathers: ['golden', 'clear', 'dusk', 'overcast'],
  seed: 6607, bounds: [-260, -80, 230, 1090], unlock: 5,
  terrain: (x, z, n) => {
    field ??= new PathField([pts], -270, -90, 240, 1100, 4);
    const d = field.dist(x, z);
    const base = -z * 0.095;
    const floorW = 15 + n.fbm(x * 0.012, z * 0.012, 2) * 7;
    const wall = smoothstep(floorW, floorW + 34, d);
    const plateau = 34 + n.fbm(x * 0.004 + 5, z * 0.004, 3) * 14;
    const raw = wall * plateau + smoothstep(120, 420, d) * (n.ridged(x * 0.003 + 2, z * 0.003, 4) * 60);
    const step = 6.5;
    const k = raw / step, fl = Math.floor(k), fr = k - fl;
    const terr = (fl + smoothstep(0.62, 0.98, fr)) * step;
    const floorBumps = n.fbm(x * 0.03, z * 0.03, 3) * 1.1 * (1 - wall);
    const dunes = Math.sin(x * 0.05 + n.fbm(x * 0.01, z * 0.01, 2) * 4) * 0.5 * (1 - wall);
    const top = smoothstep(-25, -85, z) * 16;
    return base + terr + floorBumps + dunes + top;
  },
  far: { height: 320, rugged: 0.6, color: 0xb0603a },
  trails: [{
    id: 'main', points: pts, width: 3.0, autoBerms: 0.9, smooth: 7, maxClimb: 0.025, features, dirtiness: 0.8, surface: 'dirt',
    rough: [{ from: 60, to: 95, value: 0.22 }],
  }],
  props: [
    { type: 'startGate', trail: 'main', s: 8 },
    { type: 'finishArch', trail: 'main', s: -1 },
    { type: 'tape', trail: 'main', from: 2, to: 40 },
    { type: 'tent', x: 20, z: -46, yaw: 0.6, color: 0xf2d36b },
    { type: 'car', x: -22, z: -52, yaw: -1.1, color: 0xc84a2a },
    { type: 'car', x: -30, z: -40, yaw: -1.3, color: 0xe8e2d4 },
    { type: 'flags', trail: 'main', from: 12, to: 60, every: 8, colors: [0xff6a2b, 0xf2d36b] },
    { type: 'crowd', trail: 'main', from: -70, to: -20, density: 0.6 },
    { type: 'banner', x: 8, z: -40, yaw: 0, text: 'RED ROCK CANYON', color: 0xc84a2a },
  ],
  spawn: { trail: 'main', s: 3 },
  finish: { trail: 'main', s: -12 },
  checkpoints: [{ trail: 'main', s: 400 }, { trail: 'main', s: 800 }],
  medals: { gold: 138, silver: 155, bronze: 185 },
  tasks: [
    { id: 'finish', label: 'Reach the finish', kind: 'time', value: 9999 },
    { id: 'gap', label: 'Sweet-spot the Canyon Gap', kind: 'sweetChain', jumps: ['canyon-gap'] },
    { id: 'spin', label: 'Land a 360', kind: 'trick', trick: '360' },
    { id: 'clean', label: 'Clean run (no crash)', kind: 'noCrash' },
    { id: 'coins', label: 'Collect 20 coins', kind: 'collect', value: 20 },
  ],
  collectibles: coinsAlong('main', 60, 1080, 36, 7),
  music: 'desert', reward: 80, accent: 0xe0703a,
};
