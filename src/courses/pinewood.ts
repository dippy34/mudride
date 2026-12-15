import type { CourseDef } from '../world/course';
import { layout, snake, coinsAlong, PathField } from './helpers';
import { smoothstep } from '../core/math';

const pts = snake({ from: [0, -30], to: [10, 780], turns: 7.5, amp: 42, seed: 11, jitter: 12 });
const features = layout(pts, [
  { f: 'rollers', n: 3, h: 0.55 },
  { f: 'jump', h: 1.1, lip: 26, speed: 27, table: true, name: 'first-table' },
  { f: 'jump', h: 1.3, lip: 28, speed: 30, table: true },
  { f: 'rollers', n: 4, h: 0.6 },
  { f: 'jump', h: 1.5, lip: 30, speed: 32, name: 'double-1' },
  { f: 'drop', h: 1.2, name: 'stump-drop' },
  { f: 'jump', h: 1.4, lip: 28, speed: 31, table: true },
  { f: 'rollers', n: 3, h: 0.7 },
  { f: 'jump', h: 1.7, lip: 30, speed: 32, name: 'big-double' },
  { f: 'jump', h: 1.5, lip: 29, speed: 33, table: true },
  { f: 'drop', h: 1.6, name: 'last-drop' },
  { f: 'jump', h: 1.6, lip: 30, speed: 34, name: 'hip-double' },
  { f: 'rollers', n: 4, h: 0.6 },
  { f: 'jump', h: 1.3, lip: 27, speed: 30, table: true },
  { f: 'step', h: -1.2, len: 7 },
  { f: 'jump', h: 1.7, lip: 30, speed: 35, name: 'pine-gap' },
  { f: 'jump', h: 1.4, lip: 28, speed: 32, table: true },
  { f: 'rollers', n: 3, h: 0.55 },
  { f: 'jump', h: 1.9, lip: 31, speed: 36, name: 'finale' },
], { start: 40, end: 40, kmax: 1 / 38, spacing: 12 });
let field: PathField | null = null;

export const pinewood: CourseDef = {
  id: 'pinewood', name: 'Pinewood Flow', subtitle: 'Alpine flow trail',
  description: 'A buttery-smooth flow line through tall pines: berms, rollers and tables that reward pumping. The perfect warm-up.',
  difficulty: 'easy', kind: 'race', biome: 'alpine', weather: 'clear', weathers: ['clear', 'golden', 'morning', 'overcast', 'rain', 'dusk'],
  seed: 1201, bounds: [-230, -70, 240, 830],
  terrain: (x, z, n) => {
    field ??= new PathField([pts], -240, -80, 250, 840, 4);
    const d = field.dist(x, z);
    const away = smoothstep(14, 140, d);
    const base = -z * 0.1 + x * 0.025;
    const swell = n.fbm(x * 0.006, z * 0.006, 3) * (3.5 + 30 * away);
    const ridge = n.ridged(x * 0.004 + 3, z * 0.004, 4) * 26 * away;
    const detail = n.fbm(x * 0.03 + 10, z * 0.03, 3) * (0.8 + 2.5 * away);
    const top = smoothstep(-20, -80, z) * 20;
    return base + swell + ridge + detail + top + away * 6;
  },
  far: { height: 520, snow: 380, rugged: 1.2 },
  trails: [{ id: 'main', points: pts, width: 2.8, autoBerms: 1, smooth: 7, maxClimb: 0.025, features }],
  props: [
    { type: 'startGate', trail: 'main', s: 8 },
    { type: 'finishArch', trail: 'main', s: -1 },
    { type: 'tape', trail: 'main', from: 2, to: 40 },
    { type: 'hut', x: 22, z: -48, yaw: 0.6 },
    { type: 'tent', x: -18, z: -40, yaw: -0.4, color: 0xe8452c },
    { type: 'flags', trail: 'main', from: 12, to: 60, every: 8 },
    { type: 'crowd', trail: 'main', from: -60, to: -20, density: 0.6 },
  ],
  spawn: { trail: 'main', s: 3 },
  finish: { trail: 'main', s: -12 },
  checkpoints: [],
  medals: { gold: 123, silver: 138, bronze: 166 },
  tasks: [
    { id: 'finish', label: 'Reach the finish', kind: 'time', value: 999 },
    { id: 'pp', label: 'Perfect pop off a lip', kind: 'perfectPop' },
    { id: 'sweet', label: 'Sweet-spot landing', kind: 'sweetSpot' },
    { id: 'clean', label: 'Clean run (no crash)', kind: 'noCrash' },
    { id: 'coins', label: 'Collect 15 coins', kind: 'collect', value: 15 },
  ],
  collectibles: coinsAlong('main', 60, 900, 38, 3),
  music: 'chill', reward: 60, accent: 0x5fbf4a,
};
