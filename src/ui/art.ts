// Procedural SVG poster art for course cards (used until/unless a rendered thumbnail is available).
import { Color } from 'three';
import type { CourseDef } from '../world/course';
import { BIOMES } from '../world/biomes';
import { WEATHERS } from '../render/atmosphere';
import { Rng } from '../core/rng';

const hex = (c: Color) => `#${c.getHexString()}`;

export function courseArt(def: CourseDef): string {
  const b = BIOMES[def.biome];
  const w = WEATHERS[def.weather];
  const r = new Rng(def.seed);
  const zen = new Color(w.zenith), hor = new Color(w.horizon);
  const sun = new Color(w.sunColor);
  const far = hor.clone().lerp(new Color(b.colors.rock), 0.35);
  const mid = new Color(b.trees.length ? 0x24402a : b.colors.grass).lerp(hor, 0.45);
  const near = new Color(b.colors.grass).multiplyScalar(0.85);
  const ground = new Color(b.colors.grass2);
  const trail = new Color(b.colors.dirt);
  const W = 320, H = 200;
  const ridge = (y0: number, amp: number, rough: number, seed: number) => {
    const rr = new Rng(seed);
    let d = `M0 ${H} L0 ${y0}`;
    let y = y0;
    for (let x = 0; x <= W; x += 8) {
      y = y0 + Math.sin(x * 0.018 + seed) * amp + Math.sin(x * 0.051 + seed * 2) * amp * 0.4 + rr.range(-rough, rough);
      d += ` L${x} ${y.toFixed(1)}`;
    }
    return d + ` L${W} ${H} Z`;
  };
  const snowCaps = !!def.far?.snow && def.far.snow < 700;
  let trees = '';
  if (b.trees.length) {
    const kind = b.trees[0].kind;
    for (let i = 0; i < 26; i++) {
      const x = r.range(-10, W + 10), y = r.range(118, 150), s = r.range(0.6, 1.3) * (1 + (y - 118) / 40);
      const c = hex(mid.clone().multiplyScalar(0.7 + r.next() * 0.2));
      if (kind === 'palm') trees += `<path d="M${x} ${y} q2 -${18 * s} 6 -${26 * s}" stroke="${c}" stroke-width="${2 * s}" fill="none"/><path d="M${x + 6 * s} ${y - 26 * s} l-12 5 m12 -5 l10 6 m-10 -6 l-6 -8 m6 8 l8 -7" stroke="${c}" stroke-width="${2.4 * s}"/>`;
      else if (kind === 'cactus') trees += `<path d="M${x} ${y} v-${16 * s} m0 ${6 * s} h-${5 * s} v-${6 * s} m${5 * s} ${4 * s} h${4 * s} v-${7 * s}" stroke="${c}" stroke-width="${2.6 * s}" fill="none" stroke-linecap="round"/>`;
      else if (kind === 'oak' || kind === 'birch') trees += `<circle cx="${x}" cy="${y - 14 * s}" r="${8 * s}" fill="${c}"/><rect x="${x - 1}" y="${y - 8 * s}" width="2" height="${8 * s}" fill="${c}"/>`;
      else trees += `<path d="M${x} ${y - 30 * s} L${x + 7 * s} ${y} L${x - 7 * s} ${y} Z" fill="${c}"/>`;
    }
  }
  const sunX = 60 + r.next() * 200, sunY = 40 + (1 - Math.min(1, w.sunElev / 50)) * 55;
  const glow = hex(sun);
  const tp = `M ${W * 0.62} ${H} C ${W * 0.5} 178, ${W * 0.78} 166, ${W * 0.6} 154 S ${W * 0.42} 140, ${W * 0.5} 132`;
  return `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid slice" xmlns="http://www.w3.org/2000/svg">
<defs><linearGradient id="s${def.id}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${hex(zen)}"/><stop offset="1" stop-color="${hex(hor)}"/></linearGradient>
<radialGradient id="g${def.id}" cx="${sunX / W}" cy="${sunY / H}" r="0.5"><stop offset="0" stop-color="${glow}" stop-opacity="0.9"/><stop offset="0.12" stop-color="${glow}" stop-opacity="0.35"/><stop offset="1" stop-color="${glow}" stop-opacity="0"/></radialGradient></defs>
<rect width="${W}" height="${H}" fill="url(#s${def.id})"/><rect width="${W}" height="${H}" fill="url(#g${def.id})"/>
${w.night ? Array.from({ length: 40 }, () => `<circle cx="${r.range(0, W)}" cy="${r.range(0, 90)}" r="${r.range(0.3, 1)}" fill="#fff" opacity="${r.range(0.3, 0.9)}"/>`).join('') : `<circle cx="${sunX}" cy="${sunY}" r="7" fill="#fff" opacity="0.92"/>`}
<path d="${ridge(92, 16, 7, def.seed % 97)}" fill="${hex(far)}"/>
${snowCaps ? `<path d="${ridge(92, 16, 7, def.seed % 97)}" fill="#fff" opacity="0.5" clip-path="inset(0 0 60% 0)"/>` : ''}
<path d="${ridge(118, 10, 3, (def.seed % 89) + 3)}" fill="${hex(mid)}"/>
${trees}
<path d="${ridge(150, 6, 1.5, (def.seed % 83) + 7)}" fill="${hex(near)}"/>
<path d="${tp}" stroke="${hex(trail)}" stroke-width="10" fill="none" stroke-linecap="round"/>
<path d="${tp}" stroke="${hex(trail.clone().lerp(new Color(0xffffff), 0.25))}" stroke-width="3" fill="none" stroke-linecap="round" opacity="0.55"/>
<path d="M0 ${H} L0 180 Q ${W / 2} 168 ${W} 182 L${W} ${H} Z" fill="${hex(ground.multiplyScalar(0.7))}"/>
</svg>`;
}
