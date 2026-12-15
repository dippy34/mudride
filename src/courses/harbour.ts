import type { CourseDef, StructureDef, PropDef } from '../world/course';
import { coinsAlong } from './helpers';
import { smoothstep } from '../core/math';

// Free-ride in a container port: table lines, a container gap, a loading dock with stairs.
const G0 = 2; // yard level
const QUAY_X = 128;

/** Kicker → deck → landing wedge, running along +z (dir 1) or -z (dir -1). */
function tableJump(x: number, z0: number, h: number, angle: number, table: number, landLen: number, dir: 1 | -1 = 1, tag?: string): StructureDef[] {
  const L = (2 * h) / Math.tan((angle * Math.PI) / 180);
  const yaw = dir === 1 ? 0 : Math.PI;
  const zLip = z0 + dir * L;
  return [
    { type: 'kicker', x, z: z0, yaw, height: h, angle, width: 2.6, tag },
    { type: 'box', x, z: zLip + dir * table / 2, len: table, height: h - 0.03, width: 2.6, yaw, style: 'deck' },
    { type: 'ramp', x, z: zLip + dir * (table + landLen), yaw: yaw + Math.PI, len: landLen, height: h, width: 2.6, curve: 1.35, style: 'wood', back: false },
  ];
}

const structures: StructureDef[] = [
  // west: table line along +z
  ...tableJump(-56, 20, 1.1, 26, 3.2, 5.5, 1, 'table-1'),
  ...tableJump(-56, 56, 1.3, 28, 3.8, 6.5, 1, 'table-2'),
  ...tableJump(-56, 96, 1.5, 30, 4.4, 7, 1, 'table-3'),
  // east: return line along -z
  ...tableJump(56, 250, 1.2, 27, 3.4, 6, -1, 'table-4'),
  ...tableJump(56, 210, 1.6, 31, 4.6, 7.5, -1, 'table-5'),
  // container gap: ramp up, ride the roof, kicker, gap, roof, drop onto a landing wedge
  { type: 'ramp', x: 0, z: 116, yaw: 0, len: 16, height: 2.59, width: 3.0, curve: 1, style: 'metal' },
  { type: 'container-stack', x: 0, z: 138.1, yaw: 0, levels: 1, long: true, color: 0x2f6fa8 },
  { type: 'kicker', x: 0, z: 140.6, y: G0 + 2.59, yaw: 0, height: 0.55, angle: 24, width: 2.3, tag: 'container-gap', mat: 'metal' },
  { type: 'container-stack', x: 0, z: 152.3, yaw: 0, levels: 1, long: true, color: 0xb8452f },
  { type: 'ramp', x: 0, z: 173.5, yaw: Math.PI, len: 15, height: 2.5, width: 3.0, curve: 1.25, style: 'metal', back: false },
  // loading dock with a stair set
  { type: 'ramp', x: 40, z: 44, yaw: 0, len: 12, height: 1.6, width: 4, curve: 1, style: 'concrete' },
  { type: 'box', x: 40, z: 66, len: 20, height: 1.6, width: 14, yaw: 0, style: 'concrete', tag: 'dock' },
  { type: 'stairs', x: 40, z: 76, yaw: 0, steps: 5, rise: 0.32, run: 0.45, width: 5, tag: 'stairs' },
  // funbox in the middle
  { type: 'ramp', x: -10, z: 200, yaw: 0, len: 6, height: 1.2, width: 5, curve: 1, style: 'concrete' },
  { type: 'box', x: -10, z: 209, len: 6, height: 1.2, width: 5, yaw: 0, style: 'concrete', tag: 'funbox' },
  { type: 'ramp', x: -10, z: 218, yaw: Math.PI, len: 6, height: 1.2, width: 5, curve: 1, style: 'concrete', back: false },
  { type: 'ramp', x: -3.5, z: 209, yaw: -Math.PI / 2, len: 4, height: 1.2, width: 6, curve: 1, style: 'concrete', back: false },
  // pallets & crates as decoration / obstacles
  { type: 'box', x: 22, z: 120, len: 1.2, height: 0.9, width: 1.2, yaw: 0.3, style: 'crate' },
  { type: 'box', x: 24, z: 122, len: 1.2, height: 0.9, width: 1.2, yaw: -0.2, style: 'crate' },
  { type: 'box', x: -30, z: 160, len: 1.2, height: 0.15, width: 1.0, yaw: 0.1, style: 'pallet' },
  // scenery stacks around the yard
  { type: 'container-stack', x: -100, z: 40, yaw: 0, levels: 3, long: true },
  { type: 'container-stack', x: -100, z: 70, yaw: 0, levels: 2, long: true },
  { type: 'container-stack', x: -100, z: 100, yaw: 0, levels: 4, long: true },
  { type: 'container-stack', x: -103, z: 140, yaw: 0, levels: 2, long: true },
  { type: 'container-stack', x: -96, z: 170, yaw: 0, levels: 3, long: true },
  { type: 'container-stack', x: -100, z: 230, yaw: 0, levels: 3, long: true },
  { type: 'container-stack', x: 96, z: 120, yaw: 0, levels: 2, long: true },
  { type: 'container-stack', x: 100, z: 150, yaw: 0, levels: 3, long: true },
  { type: 'container-stack', x: 98, z: 300, yaw: Math.PI / 2, levels: 2, long: true },
  { type: 'container-stack', x: -40, z: 312, yaw: Math.PI / 2, levels: 3, long: true },
  { type: 'container-stack', x: -10, z: 316, yaw: Math.PI / 2, levels: 2, long: true },
  { type: 'container-stack', x: -78, z: 20, yaw: 0, levels: 1, long: true },
  { type: 'container-stack', x: -78, z: 60, yaw: 0, levels: 2 },
  { type: 'container-stack', x: -80, z: 120, yaw: 0, levels: 1, long: true },
  { type: 'container-stack', x: -26, z: 40, yaw: Math.PI / 2, levels: 2 },
  { type: 'container-stack', x: 22, z: 96, yaw: 0, levels: 2, long: true },
  { type: 'container-stack', x: 30, z: 218, yaw: 0, levels: 1, long: true },
  { type: 'container-stack', x: 78, z: 180, yaw: 0, levels: 2, long: true },
  { type: 'container-stack', x: 78, z: 230, yaw: 0, levels: 1 },
  { type: 'container-stack', x: 74, z: 60, yaw: 0, levels: 3 },
  { type: 'container-stack', x: -60, z: 280, yaw: Math.PI / 2, levels: 1, long: true },
  ...Array.from({ length: 14 }, (_, i) => ({ type: 'box' as const, x: QUAY_X - 1.2, z: -20 + i * 26, len: 0.5, height: 0.6, width: 0.5, yaw: 0, style: 'concrete' as const, color: 0x2a2c30 })),
  { type: 'box', x: -20, z: -60, len: 40, height: 9, width: 20, yaw: 0, style: 'building', floors: 3 },
  { type: 'box', x: 40, z: -64, len: 30, height: 12, width: 16, yaw: 0, style: 'building', floors: 4 },
];

const mainPts = [[0, -26], [10, 30], [10, 110], [12, 190], [18, 240], [40, 272], [56, 262], [56, 200], [56, 140], [52, 60], [30, 10], [-20, 2], [-56, 0], [-56, 60], [-56, 130], [-46, 158], [-26, 172], [-10, 182], [-10, 192], [-10, 226], [-10, 236], [-26, 268]];

const props: PropDef[] = [
  { type: 'crane', x: 112, z: 80, yaw: Math.PI / 2, color: 0xd49a2a },
  { type: 'crane', x: 112, z: 220, yaw: Math.PI / 2, color: 0xb8452f },
  { type: 'boat', x: QUAY_X + 40, z: 140, yaw: 0, color: 0x3a3f48 },
  { type: 'boat', x: QUAY_X + 70, z: 300, yaw: 0.4, color: 0xe8e2d4 },
  { type: 'lightpole', x: -20, z: 60, height: 12 },
  { type: 'lightpole', x: 24, z: 170, height: 12 },
  { type: 'lightpole', x: -24, z: 250, height: 12 },
  { type: 'lightpole', x: 70, z: 20, height: 12 },
  { type: 'car', x: 14, z: -30, yaw: 1.5, color: 0xe8e2d4 },
  { type: 'car', x: 20, z: -30, yaw: 1.5, color: 0x2c4a6e },
  { type: 'car', x: -14, z: -34, yaw: 1.6, color: 0xc84a2a },
  { type: 'banner', x: 0, z: -12, yaw: 0, text: 'HARBOUR YARD', color: 0x2f6fa8 },
  { type: 'tent', x: -18, z: -16, yaw: 0.2, color: 0xff7a1a },
  { type: 'crowd', trail: 'main', from: 2, to: 30, density: 0.3 },
];

export const harbour: CourseDef = {
  id: 'harbour', name: 'Harbour Yard', subtitle: 'Container port free-ride',
  description: 'After hours at the docks: table lines on the quay, a gap between shipping containers, a stair set off the loading dock and a concrete funbox.',
  difficulty: 'medium', kind: 'freeride', biome: 'harbor', weather: 'golden', weathers: ['golden', 'clear', 'overcast', 'dusk'],
  seed: 9091, bounds: [-170, -110, 250, 420], unlock: 11,
  water: { level: 0, foam: true },
  terrain: (x, z, n) => {
    const yard = G0 + n.fbm(x * 0.02, z * 0.02, 2) * 0.04;
    const quay = smoothstep(QUAY_X, QUAY_X + 1.5, x) + smoothstep(352, 354, z) * (1 - smoothstep(QUAY_X, QUAY_X + 1.5, x));
    const sea = -5 - n.fbm(x * 0.01, z * 0.01, 2) * 1.5;
    const hills = smoothstep(-80, -150, z) * (10 + n.ridged(x * 0.01, z * 0.01, 3) * 25) + smoothstep(-130, -170, x) * 18;
    return yard * (1 - quay) + sea * quay + hills;
  },
  far: { height: 340, snow: 250, rugged: 0.9 },
  trails: [{ id: 'main', points: mainPts, width: 3, noCarve: true, hidden: true, dirtiness: 0, smooth: 4 }],
  structures,
  props,
  spawn: { trail: 'main', s: 2 },
  tasks: [
    { id: 'gap', label: 'Clear the container gap', kind: 'clearTag', tag: 'container-gap' },
    { id: 'dock', label: 'Drop off the loading dock', kind: 'clearTag', tag: 'dock' },
    { id: 'score', label: 'Score 8,000 in one session', kind: 'score', value: 8000 },
    { id: 'spin', label: 'Land a 360', kind: 'trick', trick: '360' },
    { id: 'coins', label: 'Collect 15 coins', kind: 'collect', value: 15 },
  ],
  collectibles: coinsAlong('main', 10, 620, 34, 21, 1.4),
  music: 'night', reward: 90, accent: 0x3a8fd8,
};
