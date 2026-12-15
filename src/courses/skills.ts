import type { CourseDef, LessonDef } from '../world/course';
import type { FeatureDef } from '../world/trail';
import { layout, snake, coinsAlong, PathField } from './helpers';
import { smoothstep } from '../core/math';

// Tutorial: a gentle meadow line where every feature comes with a short lesson.
const pts = snake({ from: [0, -20], to: [6, 560], turns: 3.2, amp: 16, seed: 5, jitter: 5 });
const features = layout(pts, [
  { f: 'gap', len: 30 },
  { f: 'jump', h: 0.7, lip: 20, speed: 20, table: true, name: 'pop-1' },
  { f: 'jump', h: 0.9, lip: 22, speed: 22, table: true, name: 'pop-2' },
  { f: 'rollers', n: 4, h: 0.45 },
  { f: 'gap', len: 46 },
  { f: 'jump', h: 1.1, lip: 24, speed: 25, table: true, name: 'air-1' },
  { f: 'jump', h: 1.2, lip: 25, speed: 26, table: true, name: 'air-2' },
  { f: 'drop', h: 0.9, name: 'drop' },
  { f: 'jump', h: 1.3, lip: 26, speed: 28, name: 'double' },
  { f: 'jump', h: 1.2, lip: 25, speed: 27, table: true, name: 'last' },
], { start: 10, end: 25, kmax: 1 / 30, spacing: 16 });

const byName = (n: string) => features.find((f) => 'name' in f && f.name === n) as FeatureDef | undefined;
const rollers = features.find((f) => f.type === 'rollers') as Extract<FeatureDef, { type: 'rollers' }> | undefined;
const rollEnd = rollers ? rollers.at + Math.max(rollers.spacing ?? 6, 4 + (rollers.height ?? 0.6) * 4.5) * rollers.count : 150;
const logS = rollEnd + 30;
const at = (n: string, off: number, fb: number) => (byName(n)?.at ?? fb) + off;

const lessons: LessonDef[] = [
  { at: 0, until: at('pop-1', -30, 40), title: 'Let’s ride', text: 'Hold [W] to pedal and [S] to brake. Steer with [A] [D] — lean into the berms.' },
  { at: at('pop-1', -30, 40), until: at('pop-2', 14, 110), title: 'Pop', text: 'Hold [SPACE] to load the bike, release it right at the lip to pop. Time it for a PERFECT POP.' },
  { at: (rollers?.at ?? 120) - 18, until: rollEnd, title: 'Pump', text: 'Hold [SPACE] on the backside of each roller to pump — free speed, no pedalling.' },
  { at: logS - 34, until: logS + 6, title: 'Manual → bunny hop', text: 'Hold [↓] to lift the front wheel, then press [SPACE] to hop the log.' },
  { at: at('air-1', -28, 260), until: at('air-2', 14, 330), title: 'Air tricks', text: 'In the air: [←] [→] spin, [↓] backflip. Hold [W] for a no-hander, [S] for a superman, steer [A] [D] to whip.' },
  { at: at('drop', -16, 350), until: at('drop', 18, 380), title: 'Drops', text: 'Keep your speed and let the bike level out — no pop needed off a drop.' },
  { at: at('double', -28, 400), until: at('double', 16, 440), title: 'Sweet spot', text: 'Match the landing’s slope and touch down just past the knuckle for a SWEET SPOT bonus.' },
  { at: at('last', -26, 460), until: at('last', 20, 500), title: 'Combos', text: 'Stack tricks in one jump — say a 360 with a no-hander — for a combo multiplier. Bring it home!' },
];

let field: PathField | null = null;

export const skills: CourseDef = {
  id: 'skills', name: 'Skills Meadow', subtitle: 'Learn the ropes',
  description: 'A sunny practice line through wildflower meadows. Short lessons teach popping, pumping, manuals, air tricks and landings.',
  difficulty: 'easy', kind: 'skills', biome: 'meadow', weather: 'clear', weathers: ['clear', 'golden', 'morning', 'overcast'],
  seed: 77, bounds: [-200, -80, 210, 640],
  terrain: (x, z, n) => {
    field ??= new PathField([pts], -210, -90, 220, 650, 4);
    const d = field.dist(x, z);
    const away = smoothstep(10, 130, d);
    const base = -z * 0.05 + x * 0.01;
    const swell = n.fbm(x * 0.008, z * 0.008, 3) * (1.2 + 16 * away);
    const ridge = n.ridged(x * 0.005 + 7, z * 0.005, 3) * 12 * away;
    const detail = n.fbm(x * 0.04 + 3, z * 0.04, 2) * (0.25 + 1.2 * away);
    const top = smoothstep(-20, -80, z) * 8;
    return base + swell + ridge + detail + top + away * 4;
  },
  far: { height: 420, snow: 360, rugged: 1.0 },
  trails: [{ id: 'main', points: pts, width: 3.2, autoBerms: 0.8, smooth: 8, maxClimb: 0.02, features, dirtiness: 0.6 }],
  structures: [{ type: 'log', trail: 'main', s: logS, radius: 0.15 }],
  props: [
    { type: 'startGate', trail: 'main', s: 6 },
    { type: 'finishArch', trail: 'main', s: -1 },
    { type: 'tape', trail: 'main', from: 1, to: 26 },
    { type: 'tent', x: 14, z: -30, yaw: 0.5, color: 0x2f8fd8 },
    { type: 'tent', x: -15, z: -26, yaw: -0.6, color: 0xf0b429 },
    { type: 'hut', x: -24, z: -46, yaw: 0.2 },
    { type: 'flags', trail: 'main', from: 10, to: 46, every: 9 },
    { type: 'flags', trail: 'main', from: -40, to: -6, every: 8 },
    { type: 'crowd', trail: 'main', from: -46, to: -16, density: 0.5 },
  ],
  spawn: { trail: 'main', s: 2 },
  finish: { trail: 'main', s: -10 },
  lessons,
  tasks: [
    { id: 'finish', label: 'Complete the lesson line', kind: 'time', value: 9999 },
    { id: 'pp', label: 'Land a perfect pop', kind: 'perfectPop' },
    { id: 'manual', label: 'Manual for 2 seconds', kind: 'manual', value: 2 },
    { id: 'hop', label: 'Bunny hop the log', kind: 'trick', trick: 'BUNNY HOP' },
    { id: 'spin', label: 'Land a 360', kind: 'trick', trick: '360' },
  ],
  collectibles: coinsAlong('main', 26, 540, 30, 9),
  music: 'chill', reward: 40, accent: 0x3fb0e0,
};
