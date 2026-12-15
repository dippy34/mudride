// Turns physics landing reports and ground events into named tricks with points.
import type { LandingInfo } from '../bike/physics';

export interface Trick { name: string; points: number; kind: 'air' | 'style' | 'ground' | 'land' | 'fail' }

const RAD = 180 / Math.PI;

export function flipName(n: number, back: boolean) {
  const base = back ? 'BACKFLIP' : 'FRONTFLIP';
  return n === 1 ? base : n === 2 ? `DOUBLE ${base}` : n === 3 ? `TRIPLE ${base}` : `${n}x ${base}`;
}

export function analyseLanding(L: LandingInfo, landSlopeDeg: number): { tricks: Trick[]; sweet: boolean; clean: boolean } {
  const tricks: Trick[] = [];
  const flipDeg = L.flip * RAD;
  const nFlip = Math.round(Math.abs(flipDeg) / 360);
  if (nFlip >= 1 && Math.abs(Math.abs(flipDeg) - nFlip * 360) < 80) {
    tricks.push({ name: flipName(nFlip, flipDeg > 0), points: 600 * nFlip * (nFlip > 1 ? 1.5 : 1), kind: 'air' });
  }
  const spinDeg = Math.abs(L.spin * RAD);
  const nHalf = Math.round(spinDeg / 180);
  if (nHalf >= 1 && Math.abs(spinDeg - nHalf * 180) < 55) {
    const deg = nHalf * 180;
    tricks.push({ name: String(deg), points: [0, 220, 480, 800, 1150, 1600][Math.min(nHalf, 5)], kind: 'air' });
  }
  const whipDeg = Math.abs(L.whip * RAD);
  if (whipDeg >= 60) tricks.push({ name: 'BIG WHIP', points: 320, kind: 'style' });
  else if (whipDeg >= 34) tricks.push({ name: 'WHIP', points: 160, kind: 'style' });
  if (L.barspins >= 2) tricks.push({ name: L.barspins >= 3 ? 'TRIPLE BARSPIN' : 'DOUBLE BARSPIN', points: 260 * L.barspins, kind: 'style' });
  else if (L.barspins === 1) tricks.push({ name: 'BARSPIN', points: 180, kind: 'style' });
  if (L.nh >= 0.22) tricks.push({ name: L.nh > 0.8 ? 'LONG NO HANDER' : 'NO HANDER', points: Math.round(180 + L.nh * 200), kind: 'style' });
  if (L.sm >= 0.22) tricks.push({ name: L.sm > 0.8 ? 'FULL SUPERMAN' : 'SUPERMAN', points: Math.round(220 + L.sm * 240), kind: 'style' });
  if (L.perfectPop) tricks.push({ name: 'PERFECT POP', points: 120, kind: 'air' });
  if (L.air >= 1.35 || L.distance >= 18) tricks.push({ name: 'SEND IT', points: 250, kind: 'air' });
  const sweet = !L.heavy && !L.sketchy && Math.abs(L.pitchErr) < 8 && Math.abs(L.yawErr) < 9 && L.air > 0.45 && landSlopeDeg > 4;
  if (L.heavy) {
    if (landSlopeDeg < 3.5 && L.height > 1.2) tricks.push({ name: 'TO FLAT', points: 0, kind: 'land' });
    else tricks.push({ name: 'HEAVY LANDING', points: 0, kind: 'land' });
  } else if (sweet) tricks.push({ name: 'SWEET SPOT', points: 150, kind: 'land' });
  if (L.air > 0.35 && tricks.length === 0) tricks.push({ name: 'AIR', points: Math.round(40 + L.air * 60), kind: 'air' });
  return { tricks, sweet, clean: !L.heavy };
}

export function comboMultiplier(tricks: Trick[]) {
  const scoring = tricks.filter((t) => t.points > 0 && t.kind !== 'land');
  return 1 + Math.max(0, scoring.length - 1) * 0.3;
}
