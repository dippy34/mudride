import type { CourseDef } from '../world/course';
import { layout, snake, coinsAlong, PathField } from './helpers';
import { smoothstep } from '../core/math';

// Expert downhill: steep, rooty and tight through old-growth forest as the light fades.
const pts = snake({ from: [0, -30], to: [30, 900], turns: 9, amp: 30, seed: 1313, jitter: 9 });
const features = layout(pts, [
  { f: 'drop', h: 1.5, name: 'entry-drop' },
  { f: 'jump', h: 1.8, lip: 30, speed: 34, name: 'root-double' },
  { f: 'step', h: -1.6, len: 5 },
  { f: 'jump', h: 1.9, lip: 31, speed: 35, table: true },
  { f: 'drop', h: 1.9, name: 'rock-drop' },
  { f: 'rollers', n: 3, h: 0.7 },
  { f: 'jump', h: 2.2, lip: 32, speed: 37, name: 'widow-gap' },
  { f: 'step', h: -1.8, len: 5 },
  { f: 'jump', h: 2.0, lip: 31, speed: 36, name: 'owl-double' },
  { f: 'drop', h: 2.1, name: 'cliff-drop' },
  { f: 'jump', h: 2.3, lip: 32, speed: 37, name: 'night-gap' },
  { f: 'jump', h: 2.0, lip: 31, speed: 36, table: true },
], { start: 40, end: 45, kmax: 1 / 26, spacing: 12, spread: true });

let field: PathField | null = null;

export const nightfall: CourseDef = {
  id: 'nightfall', name: 'Nightfall Descent', subtitle: 'Expert downhill',
  description: 'The last run of the day. Steep chutes, root gardens, cliff drops and big gaps under a canopy that swallows the last light. Only for the brave.',
  difficulty: 'expert', kind: 'race', biome: 'forest', weather: 'dusk', weathers: ['dusk', 'overcast', 'fog', 'rain', 'night'],
  seed: 1919, bounds: [-220, -90, 260, 960], unlock: 22,
  treeScale: 1.15,
  terrain: (x, z, n) => {
    field ??= new PathField([pts], -230, -100, 270, 970, 4);
    const d = field.dist(x, z);
    const away = smoothstep(10, 120, d);
    const base = -z * 0.14 + x * 0.03;
    const ribs = n.ridged(x * 0.006 + 8, z * 0.006, 4) * 36 * away;
    const swell = n.fbm(x * 0.009, z * 0.009, 3) * (2.5 + 20 * away);
    const roots = n.fbm(x * 0.06 + 1, z * 0.06, 2) * (0.3 + 1.2 * away);
    const top = smoothstep(-25, -95, z) * 22;
    return base + ribs + swell + roots + top + away * 8;
  },
  far: { height: 560, snow: 470, rugged: 1.3 },
  trails: [{
    id: 'main', points: pts, width: 2.5, autoBerms: 1.3, smooth: 6, maxClimb: 0.02, features, dirtiness: 1.3,
    rough: [{ from: 150, to: 185, value: 0.35 }, { from: 420, to: 450, value: 0.4 }, { from: 690, to: 720, value: 0.35 }],
  }],
  structures: [
    { type: 'log', trail: 'main', s: 110, radius: 0.16 },
    { type: 'log', trail: 'main', s: 400, radius: 0.16 },
    { type: 'log', trail: 'main', s: 760, radius: 0.18 },
  ],
  props: [
    { type: 'startGate', trail: 'main', s: 8 },
    { type: 'finishArch', trail: 'main', s: -1 },
    { type: 'tape', trail: 'main', from: 2, to: 30 },
    { type: 'hut', x: 22, z: -58, yaw: 0.5 },
    { type: 'lightpole', x: 8, z: -40, height: 8 },
    { type: 'lightpole', x: -10, z: -20, height: 8 },
    { type: 'flags', trail: 'main', from: 12, to: 50, every: 7, colors: [0xff6a2b, 0x22252b] },
    { type: 'crowd', trail: 'main', from: -50, to: -14, density: 0.6 },
  ],
  spawn: { trail: 'main', s: 3 },
  finish: { trail: 'main', s: -12 },
  checkpoints: [{ trail: 'main', s: 320 }, { trail: 'main', s: 640 }],
  medals: { gold: 117, silver: 131, bronze: 158 },
  tasks: [
    { id: 'finish', label: 'Survive to the finish', kind: 'time', value: 9999 },
    { id: 'gaps', label: 'Sweet-spot Widow Gap and Night Gap', kind: 'sweetChain', jumps: ['widow-gap', 'night-gap'] },
    { id: 'flip', label: 'Backflip any gap', kind: 'trick', trick: 'BACKFLIP' },
    { id: 'clean', label: 'Clean run (no crash)', kind: 'noCrash' },
    { id: 'coins', label: 'Collect 20 coins', kind: 'collect', value: 20 },
  ],
  collectibles: coinsAlong('main', 50, 1000, 34, 31),
  music: 'night', reward: 150, accent: 0xb04ad8,
};
