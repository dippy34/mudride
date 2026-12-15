import type { CourseDef } from '../world/course';
import { layout, snake, coinsAlong, PathField } from './helpers';
import { smoothstep } from '../core/math';

// Free-ride jump park on a sunny hillside: three parallel lines of rising difficulty and a foam pit.
const flowPts = snake({ from: [-46, -30], to: [-40, 335], turns: 3, amp: 15, seed: 31, jitter: 4 });
const mainPts = snake({ from: [0, -34], to: [0, 340], turns: 2.4, amp: 12, seed: 32, jitter: 3 });
const proPts = snake({ from: [46, -30], to: [42, 335], turns: 2, amp: 9, seed: 33, jitter: 2 });

const flow = layout(flowPts, [
  { f: 'rollers', n: 4, h: 0.5 },
  { f: 'jump', h: 0.9, lip: 22, speed: 23, table: true },
  { f: 'rollers', n: 3, h: 0.55 },
  { f: 'jump', h: 1.0, lip: 24, speed: 25, table: true },
  { f: 'jump', h: 1.1, lip: 24, speed: 26, table: true },
  { f: 'rollers', n: 4, h: 0.6 },
  { f: 'jump', h: 1.2, lip: 25, speed: 27, table: true },
  { f: 'jump', h: 1.2, lip: 25, speed: 27, table: true },
], { start: 20, end: 20, kmax: 1 / 26, spacing: 12 });
const main = layout(mainPts, [
  { f: 'jump', h: 1.2, lip: 26, speed: 27, table: true, name: 'yard-1' },
  { f: 'jump', h: 1.4, lip: 28, speed: 30, name: 'yard-2' },
  { f: 'jump', h: 1.5, lip: 29, speed: 31, name: 'yard-3' },
  { f: 'rollers', n: 2, h: 0.6 },
  { f: 'jump', h: 1.6, lip: 30, speed: 32, name: 'yard-4' },
  { f: 'jump', h: 1.6, lip: 30, speed: 32, name: 'yard-5' },
  { f: 'jump', h: 1.7, lip: 31, speed: 33, name: 'yard-6' },
], { start: 22, end: 30, kmax: 1 / 30, spacing: 13 });
const pro = layout(proPts, [
  { f: 'jump', h: 1.8, lip: 31, speed: 33, name: 'pro-1' },
  { f: 'jump', h: 2.1, lip: 32, speed: 35, name: 'pro-2' },
  { f: 'jump', h: 2.3, lip: 33, speed: 36, name: 'pro-3' },
  { f: 'jump', h: 2.5, lip: 34, speed: 37, name: 'pro-4' },
  { f: 'jump', h: 2.4, lip: 33, speed: 37, name: 'pro-5' },
], { start: 26, end: 30, kmax: 1 / 34, spacing: 14 });

let field: PathField | null = null;
const PLAZA = 352;

export const dirtyard: CourseDef = {
  id: 'dirtyard', name: 'Sundown Dirt Yard', subtitle: 'Free-ride jump park',
  description: 'Three hand-shaped lines side by side — green flow, blue doubles and the black pro line — plus a kicker into the foam pit for learning flips.',
  difficulty: 'medium', kind: 'freeride', biome: 'meadow', weather: 'golden', weathers: ['golden', 'clear', 'dusk', 'overcast'],
  seed: 4401, bounds: [-170, -90, 170, 440], unlock: 3,
  terrain: (x, z, n) => {
    field ??= new PathField([flowPts, mainPts, proPts], -180, -100, 180, 450, 4);
    const d = field.dist(x, z);
    const inPark = 1 - smoothstep(60, 70, Math.abs(x)) * 1;
    const away = Math.max(smoothstep(10, 110, d), 1 - inPark);
    const zz = Math.min(z, PLAZA - 6) + smoothstep(PLAZA - 30, PLAZA + 4, z) * 0;
    const base = -zz * 0.105 - smoothstep(PLAZA - 40, PLAZA - 4, z) * 0.6;
    const swell = n.fbm(x * 0.007, z * 0.007, 3) * (0.6 + 18 * away);
    const ridge = n.ridged(x * 0.005 + 11, z * 0.005, 3) * 16 * away;
    const detail = n.fbm(x * 0.05 + 2, z * 0.05, 2) * (0.15 + 1.4 * away);
    const top = smoothstep(-30, -90, z) * 10;
    const rim = smoothstep(PLAZA + 30, PLAZA + 90, z) * 14;
    return base + swell + ridge + detail + top + rim + away * 5;
  },
  far: { height: 360, snow: 330, rugged: 0.9 },
  trails: [
    { id: 'main', points: mainPts, width: 3.2, autoBerms: 1, smooth: 6, maxClimb: 0.02, features: main, dirtiness: 1 },
    { id: 'flow', points: flowPts, width: 3.0, autoBerms: 1.2, smooth: 6, maxClimb: 0.02, features: flow, dirtiness: 1 },
    { id: 'pro', points: proPts, width: 3.4, autoBerms: 0.8, smooth: 6, maxClimb: 0.02, features: pro, dirtiness: 1 },
  ],
  structures: [
    { type: 'kicker', x: 0, z: PLAZA - 1, yaw: 0, height: 1.5, angle: 40, width: 2.6, tag: 'foam-kicker' },
    { type: 'box', x: 0, z: PLAZA + 11, len: 13, height: 0.7, width: 10, yaw: 0, style: 'foam' },
    { type: 'box', x: 0, z: PLAZA + 18.2, len: 1.2, height: 1.4, width: 10.6, yaw: 0, style: 'concrete' },
    { type: 'box', x: 5.6, z: PLAZA + 11, len: 14, height: 1.2, width: 0.5, yaw: 0, style: 'concrete' },
    { type: 'box', x: -5.6, z: PLAZA + 11, len: 14, height: 1.2, width: 0.5, yaw: 0, style: 'concrete' },
    { type: 'ramp', x: -24, z: PLAZA - 2, yaw: 0.5, len: 3.2, height: 1.1, width: 2.4, curve: 2, style: 'wood', tag: 'wedge' },
    { type: 'ramp', x: 24, z: PLAZA - 2, yaw: -0.5, len: 3.6, height: 1.3, width: 2.4, curve: 2, style: 'metal', tag: 'wedge' },
  ],
  clearings: [{ x: 0, z: PLAZA + 6, r: 34 }, { x: 0, z: -48, r: 30 }],
  props: [
    { type: 'hut', x: -16, z: -58, yaw: 0.25 },
    { type: 'tent', x: 18, z: -54, yaw: -0.35, color: 0xff7a1a },
    { type: 'tent', x: 26, z: -48, yaw: -0.6, color: 0x2fa7d8 },
    { type: 'car', x: -30, z: -50, yaw: 1.2, color: 0x2c4a6e },
    { type: 'banner', x: 0, z: -44, yaw: 0, text: 'SUNDOWN DIRT YARD', color: 0xff6a2b },
    { type: 'flags', trail: 'main', from: 4, to: 24, every: 6 },
    { type: 'flags', trail: 'flow', from: 4, to: 22, every: 6, colors: [0x46c25a] },
    { type: 'flags', trail: 'pro', from: 4, to: 24, every: 6, colors: [0x22252b] },
    { type: 'crowd', trail: 'main', from: -40, to: -4, density: 0.7 },
    { type: 'lightpole', x: -14, z: PLAZA + 4 },
    { type: 'lightpole', x: 14, z: PLAZA + 4 },
    { type: 'lightpole', x: -30, z: 120 },
    { type: 'lightpole', x: 30, z: 200 },
    { type: 'tent', x: -22, z: PLAZA + 16, yaw: 0.4, color: 0xe8452c },
    { type: 'car', x: 26, z: PLAZA + 18, yaw: -0.8, color: 0xd8d2c4 },
  ],
  spawn: { trail: 'main', s: 3 },
  tasks: [
    { id: 'score', label: 'Score 6,000 in one session', kind: 'score', value: 6000 },
    { id: 'flip', label: 'Land a backflip', kind: 'trick', trick: 'BACKFLIP' },
    { id: 'pro4', label: 'Clear Pro 4', kind: 'clearJump', jump: 'pro-4' },
    { id: 'air', label: '1.5 s of airtime in one jump', kind: 'airtime', value: 1.5 },
    { id: 'combo', label: 'Land a 3-trick combo', kind: 'combo', value: 3 },
  ],
  collectibles: [...coinsAlong('main', 20, 350, 26, 4), ...coinsAlong('flow', 20, 340, 30, 5, 1.1), ...coinsAlong('pro', 24, 340, 30, 6, 1.8)],
  music: 'drive', reward: 70, accent: 0xff8a2b,
};
