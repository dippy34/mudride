import type { CourseDef } from '../world/course';
import { layout, snake, coinsAlong, PathField } from './helpers';
import { smoothstep } from '../core/math';

// Rainforest descent on timber boardwalks, finishing on a beach by the sea.
const pts = snake({ from: [0, -30], to: [24, 975], turns: 6, amp: 40, seed: 91, jitter: 12, ampFn: (t) => 1 - 0.45 * smoothstep(0.85, 1, t) });
const features = layout(pts, [
  { f: 'rollers', n: 3, h: 0.55 },
  { f: 'jump', h: 1.2, lip: 26, speed: 28, table: true, name: 'fern-table' },
  { f: 'gap', len: 70 },
  { f: 'jump', h: 1.4, lip: 28, speed: 30, name: 'cedar-double' },
  { f: 'drop', h: 1.1, name: 'root-drop' },
  { f: 'rollers', n: 4, h: 0.6 },
  { f: 'gap', len: 70 },
  { f: 'jump', h: 1.5, lip: 29, speed: 31, table: true },
  { f: 'jump', h: 1.6, lip: 30, speed: 32, name: 'moss-gap' },
  { f: 'drop', h: 1.4, name: 'ledge' },
  { f: 'gap', len: 60 },
  { f: 'jump', h: 1.5, lip: 29, speed: 31, table: true },
  { f: 'rollers', n: 3, h: 0.6 },
  { f: 'jump', h: 1.7, lip: 30, speed: 33, name: 'sea-view' },
], { start: 40, end: 50, kmax: 1 / 32, spacing: 14, spread: true });

let field: PathField | null = null;
const L0 = 1000; // where the sand meets the sea

export const timbercoast: CourseDef = {
  id: 'timbercoast', name: 'Timber Coast', subtitle: 'Rainforest to the sea',
  description: 'Giant cedars, ferns and mist. Ride the timber boardwalks over the bog, drop off the decks and sprint across the sand to the finish.',
  difficulty: 'medium', kind: 'race', biome: 'rainforest', weather: 'morning', weathers: ['morning', 'overcast', 'rain', 'clear', 'golden'],
  seed: 3303, bounds: [-260, -80, 280, 1170], unlock: 8,
  water: { level: 0, foam: true },
  terrain: (x, z, n) => {
    field ??= new PathField([pts], -270, -90, 290, 1180, 4);
    const d = field.dist(x, z);
    const away = smoothstep(12, 130, d);
    const inland = 92 - z * 0.088;
    const beachH = 1.3 - (z - 985) * 0.055;
    const b = smoothstep(925, 990, z);
    const base = inland * (1 - b) + beachH * b + x * 0.012 * (1 - b);
    const shore = 1 - smoothstep(960, 1080, z) * 0.85;
    const hills = (n.ridged(x * 0.005 + 4, z * 0.005, 4) * 34 + n.fbm(x * 0.007, z * 0.007, 3) * 16) * away * shore;
    const swell = n.fbm(x * 0.012 + 9, z * 0.012, 3) * (1.2 + 3 * away) * (1 - b * 0.7);
    const top = smoothstep(-20, -80, z) * 16;
    const headland = smoothstep(80, 200, Math.abs(x - 20)) * smoothstep(900, 1060, z) * 28 * (0.6 + 0.4 * n.fbm(x * 0.01, z * 0.01, 2));
    return base + hills + swell + top + headland;
  },
  far: { height: 380, snow: 520, rugged: 1.1 },
  trails: [{
    id: 'main', points: pts, width: 2.8, autoBerms: 1, smooth: 7, maxClimb: 0.025, features, surface: 'dirt', dirtiness: 1.2,
    wood: [
      { from: 170, to: 222, height: 0.9, width: 1.8, ramp: 4 },
      { from: 455, to: 505, height: 1.3, width: 1.7, ramp: 5, drop: true },
      { from: 745, to: 790, height: 1.0, width: 1.8, ramp: 4 },
    ],
  }],
  structures: [
    { type: 'log', trail: 'main', s: 140, radius: 0.15 },
    { type: 'log', trail: 'main', s: 600, radius: 0.15 },
  ],
  props: [
    { type: 'startGate', trail: 'main', s: 8 },
    { type: 'finishArch', trail: 'main', s: -1 },
    { type: 'tape', trail: 'main', from: 2, to: 36 },
    { type: 'hut', x: 20, z: -50, yaw: 0.4 },
    { type: 'tent', x: -16, z: -44, yaw: -0.3, color: 0x2fa7d8 },
    { type: 'flags', trail: 'main', from: 12, to: 52, every: 8 },
    { type: 'crowd', trail: 'main', from: -60, to: -16, density: 0.7 },
    { type: 'tent', x: 50, z: 990, yaw: -0.4, color: 0xf2d36b },
    { type: 'tent', x: -4, z: 1000, yaw: 0.3, color: 0xe8452c },
    { type: 'boat', x: 70, z: L0 + 70, yaw: 0.6, color: 0xe8e2d4 },
    { type: 'boat', x: -40, z: L0 + 110, yaw: -1.1, color: 0xc84a2a },
    { type: 'banner', x: 34, z: 1005, yaw: Math.PI, text: 'TIMBER COAST', color: 0x2f8a5a },
  ],
  spawn: { trail: 'main', s: 3 },
  finish: { trail: 'main', s: -12 },
  checkpoints: [{ trail: 'main', s: 360 }, { trail: 'main', s: 720 }],
  medals: { gold: 125, silver: 142, bronze: 165 },
  tasks: [
    { id: 'finish', label: 'Reach the beach', kind: 'time', value: 9999 },
    { id: 'drop', label: 'Clear the boardwalk drop', kind: 'clearTag', tag: 'deck' },
    { id: 'sweet', label: 'Sweet-spot the Moss Gap', kind: 'sweetChain', jumps: ['moss-gap'] },
    { id: 'clean', label: 'Clean run (no crash)', kind: 'noCrash' },
    { id: 'coins', label: 'Collect 20 coins', kind: 'collect', value: 20 },
  ],
  collectibles: coinsAlong('main', 50, 1040, 36, 13),
  music: 'chill', reward: 90, accent: 0x2f9a6a,
};
