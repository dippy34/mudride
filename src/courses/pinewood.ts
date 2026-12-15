import type { CourseDef } from '../world/course';
import { layout, snake, coinsAlong } from './helpers';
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
  { f: 'jump', h: 1.8, lip: 31, speed: 35, name: 'big-double' },
  { f: 'jump', h: 1.5, lip: 29, speed: 33, table: true },
  { f: 'drop', h: 1.6, name: 'last-drop' },
  { f: 'jump', h: 1.6, lip: 30, speed: 34, name: 'finale' },
], { start: 40, end: 30, kmax: 1 / 38 });

export const pinewood: CourseDef = {
  id: 'pinewood', name: 'Pinewood Flow', subtitle: 'Alpine flow trail',
  description: 'A buttery-smooth flow line through tall pines: berms, rollers and tables that reward pumping. The perfect warm-up.',
  difficulty: 'easy', kind: 'race', biome: 'alpine', weather: 'clear', weathers: ['clear', 'golden', 'morning', 'overcast', 'rain', 'dusk'],
  seed: 1201, bounds: [-230, -70, 240, 830],
  terrain: (x, z, n) => {
    const base = -z * 0.09;
    const hills = n.fbm(x * 0.0035, z * 0.0035, 4) * 34;
    const detail = n.fbm(x * 0.018 + 10, z * 0.018, 3) * 3.2;
    const walls = Math.pow(Math.abs(x - 5) / 230, 2) * 55;
    const top = smoothstep(-20, -70, z) * 18;
    return base + hills + detail + walls + top;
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
  medals: { gold: 68, silver: 78, bronze: 92 },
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
