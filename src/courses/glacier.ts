import type { CourseDef } from '../world/course';
import { layout, snake, coinsAlong, PathField } from './helpers';
import { smoothstep } from '../core/math';

// High-alpine snow race: an open bowl under the peaks, then fast tree-lined lanes.
const pts = snake({ from: [0, -40], to: [40, 1080], turns: 6, amp: 52, seed: 404, jitter: 10, ampFn: (t) => 0.55 + 0.6 * smoothstep(0.1, 0.5, t) });
const features = layout(pts, [
  { f: 'rollers', n: 4, h: 0.6 },
  { f: 'jump', h: 1.5, lip: 28, speed: 32, table: true, name: 'cornice' },
  { f: 'jump', h: 1.8, lip: 30, speed: 35, name: 'ice-double' },
  { f: 'step', h: -1.5, len: 6 },
  { f: 'jump', h: 1.7, lip: 29, speed: 34, table: true },
  { f: 'rollers', n: 3, h: 0.7 },
  { f: 'jump', h: 2.0, lip: 31, speed: 36, name: 'crevasse' },
  { f: 'drop', h: 1.6, name: 'serac-drop' },
  { f: 'jump', h: 1.8, lip: 30, speed: 35, table: true },
  { f: 'step', h: -1.6, len: 6 },
  { f: 'jump', h: 2.2, lip: 32, speed: 37, name: 'big-air' },
  { f: 'rollers', n: 4, h: 0.65 },
  { f: 'jump', h: 1.9, lip: 31, speed: 36, name: 'tree-gap' },
  { f: 'drop', h: 1.5 },
  { f: 'jump', h: 2.1, lip: 31, speed: 37, name: 'finale' },
], { start: 50, end: 50, kmax: 1 / 34, spacing: 14, spread: true });

let field: PathField | null = null;

export const glacier: CourseDef = {
  id: 'glacier', name: 'Glacier Run', subtitle: 'High-alpine snow race',
  description: 'Bluebird day on the glacier. Big cornice kickers in an open bowl, then a fast, narrow run through snowy firs. Grip is low — brake before the turns.',
  difficulty: 'hard', kind: 'race', biome: 'snow', weather: 'clear', weathers: ['clear', 'snow', 'overcast', 'golden', 'morning'],
  seed: 7123, bounds: [-280, -110, 300, 1140], unlock: 14,
  terrain: (x, z, n) => {
    field ??= new PathField([pts], -290, -120, 310, 1150, 4);
    const d = field.dist(x, z);
    const away = smoothstep(14, 150, d);
    const base = -z * 0.11 + x * 0.02;
    const bowl = (1 - smoothstep(0, 380, z)) * smoothstep(30, 220, d) * 40;
    const ridges = n.ridged(x * 0.0045 + 1, z * 0.0045, 5) * 58 * away;
    const swell = n.fbm(x * 0.008, z * 0.008, 3) * (2.2 + 22 * away);
    const drifts = n.fbm(x * 0.04 + 6, z * 0.04, 2) * (0.4 + 1.6 * away);
    const top = smoothstep(-30, -110, z) * 30;
    return base + bowl + ridges + swell + drifts + top;
  },
  forest: (x, z, n) => smoothstep(260, 520, z) * smoothstep(0.35, 0.6, n.fbm(x * 0.01 + 3, z * 0.01, 3) * 0.5 + 0.5),
  far: { height: 760, snow: 260, rugged: 1.4 },
  trails: [{ id: 'main', points: pts, width: 3.2, autoBerms: 1.1, smooth: 7, maxClimb: 0.02, features, surface: 'snow', dirtiness: 0.6 }],
  props: [
    { type: 'startGate', trail: 'main', s: 8 },
    { type: 'finishArch', trail: 'main', s: -1 },
    { type: 'tape', trail: 'main', from: 2, to: 46 },
    { type: 'gondola', x: 30, z: -64, yaw: 0.3 },
    { type: 'hut', x: -26, z: -58, yaw: -0.2 },
    { type: 'flags', trail: 'main', from: 12, to: 70, every: 7, colors: [0xe8452c, 0x2f6fa8] },
    { type: 'crowd', trail: 'main', from: -70, to: -18, density: 0.6 },
    { type: 'tent', x: 60, z: 1090, yaw: -0.5, color: 0xe8452c },
    { type: 'banner', x: 14, z: -46, yaw: 0, text: 'GLACIER RUN', color: 0x2f6fa8 },
  ],
  spawn: { trail: 'main', s: 3 },
  finish: { trail: 'main', s: -12 },
  checkpoints: [{ trail: 'main', s: 420 }, { trail: 'main', s: 840 }],
  medals: { gold: 141, silver: 158, bronze: 190 },
  tasks: [
    { id: 'finish', label: 'Reach the finish', kind: 'time', value: 9999 },
    { id: 'big', label: 'Sweet-spot Big Air', kind: 'sweetChain', jumps: ['big-air'] },
    { id: 'speed', label: 'Hit 44 km/h', kind: 'speed', value: 44 },
    { id: 'flip', label: 'Land a backflip', kind: 'trick', trick: 'BACKFLIP' },
    { id: 'clean', label: 'Clean run (no crash)', kind: 'noCrash' },
  ],
  collectibles: coinsAlong('main', 60, 1180, 40, 17),
  music: 'epic', reward: 110, accent: 0x5ab8f0,
};
