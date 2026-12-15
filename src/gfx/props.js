// ---------------------------------------------------------------------------
// MUDRIDE — trail props: bridges, logs, barriers, markers, signage
// ---------------------------------------------------------------------------
import { MATL } from './shapes.js';
import { clamp, clamp01, lerp, mixc, hash11, TAU } from '../core/math.js';

export function drawProps(b, terrain, cam, env, biome, time, pass) {
  const L = cam.left - 8, R = cam.right + 8;
  for (const p of terrain.props) {
    const px = p.x1 !== undefined ? (p.x + p.x1) * 0.5 : p.x;
    if (px < L - 20 || px > R + 20) continue;
    switch (p.type) {
      case 'bridge': if (pass === 'back') bridge(b, p, terrain, env, biome, time); break;
      case 'log': if (pass === 'front') log(b, p, terrain, env, biome); break;
      default: break;
    }
  }
  if (pass === 'back') edgeDressing(b, terrain, cam, env, biome, time);
}

function bridge(b, p, terrain, env, biome, time) {
  const x0 = p.x, x1 = p.x1, sag = p.sag || 0.25;
  const len = x1 - x0;
  const wood = [0.30, 0.21, 0.13];
  const woodL = [0.42, 0.31, 0.19];
  const rope = [0.42, 0.36, 0.24];
  // posts at each end
  for (const px of [x0 + 0.4, x1 - 0.4]) {
    const gy = terrain.heightAt(px);
    b.capsule(px, gy - 3.5, px, gy + 1.3, 0.11, wood, { mat: MATL.FLAT, bulge: 1.1, grad: true, edge: [0.16, 0.11, 0.07] });
  }
  // deck underside beams
  const seg = Math.max(6, Math.ceil(len / 1.2));
  for (let i = 0; i < seg; i++) {
    const t0 = i / seg, t1 = (i + 1) / seg;
    const ax = x0 + len * t0, bx = x0 + len * t1;
    const ay = terrain.heightAt(ax) - 0.16, by = terrain.heightAt(bx) - 0.16;
    b.capsule(ax, ay, bx, by, 0.07, mixc(wood, [0, 0, 0], 0.3), { mat: MATL.FLAT, caps: false });
  }
  // handrails with slight sway
  for (const s of [-1, 1]) {
    const yOff = 1.0 + s * 0.0;
    const pts = [];
    for (let i = 0; i <= 10; i++) {
      const t = i / 10;
      const x = x0 + len * t;
      const sway = Math.sin(time * 0.8 + t * 5 + s) * 0.05 * (env.wind || 1);
      pts.push([x, terrain.heightAt(x) + yOff + Math.sin(t * Math.PI) * -sag * 0.5 + sway]);
    }
    b.tube(pts, 0.035, rope, { mat: MATL.CLOTH });
  }
  // vertical ties
  for (let i = 1; i < 9; i++) {
    const t = i / 9;
    const x = x0 + len * t;
    const gy = terrain.heightAt(x);
    b.capsule(x, gy, x, gy + 1.0, 0.022, rope, { mat: MATL.CLOTH, caps: false });
  }
}

function log(b, p, terrain, env, biome) {
  const r = p.r || 0.35;
  const x = p.x, y = terrain.heightAt(x) - r * 0.25;
  const bark = [0.26, 0.18, 0.12];
  b.circle(x, y + r * 0.6, r, bark, { mat: MATL.FLAT, bulge: 1.3, seg: 18, edge: [0.14, 0.09, 0.06] });
  // end grain rings
  b.circle(x + r * 0.1, y + r * 0.6, r * 0.82, [0.52, 0.38, 0.22], { mat: MATL.FLAT, bulge: 0.4, seg: 16 });
  for (let i = 1; i <= 3; i++) {
    b.circle(x + r * 0.1, y + r * 0.6, r * 0.82 * (1 - i * 0.22), [0.44, 0.31, 0.18], { mat: MATL.FLAT, inner: r * 0.82 * (1 - i * 0.22) - 0.02, seg: 14 });
  }
  // moss on top
  b.poly([[x - r * 0.8, y + r * 1.25], [x, y + r * 1.55], [x + r * 0.8, y + r * 1.25], [x, y + r * 1.15]],
    mixc(biome.grass, [0.2, 0.3, 0.1], 0.3), { mat: MATL.CLOTH, n: [0, 0.8] });
}

// Edge dressing: posts, tape, mile markers and biome structures along the trail
function edgeDressing(b, terrain, cam, env, biome, time) {
  const step = 26;
  const i0 = Math.floor((cam.left - step) / step);
  const i1 = Math.ceil((cam.right + step) / step);
  for (let i = i0; i <= i1; i++) {
    const h = hash11(i * 3.77 + 11.3);
    if (h > 0.55) continue;
    const x = i * step + h * 10;
    if (x < 4 || x > terrain.length - 10) continue;
    const y = terrain.heightAt(x);
    const n = terrain.normalAt(x);
    if (n[1] < 0.6) continue;
    const h2 = hash11(i * 7.11 + 3.1);
    b.push();
    b.setTransform(x, y, Math.atan2(-n[0], n[1]), 1);
    if (h2 < 0.42) {
      // marker post with tape
      const col = biome.id === 'neon' ? [0.2, 0.95, 0.85] : [0.92, 0.35, 0.12];
      b.capsule(0, 0, 0.03, 1.5, 0.045, [0.22, 0.20, 0.18], { mat: MATL.FLAT, bulge: 1 });
      for (let k = 0; k < 3; k++) {
        b.capsule(-0.05, 0.85 + k * 0.22, 0.09, 0.88 + k * 0.22, 0.038, k % 2 ? [0.9, 0.9, 0.9] : col, { mat: MATL.CLOTH, caps: false });
      }
    } else if (h2 < 0.68) {
      // leaning hazard flag
      const col = [0.95, 0.78, 0.12];
      const lean = (hash11(i * 2.3) - 0.5) * 0.4;
      b.rotate(lean);
      b.capsule(0, 0, 0, 1.9, 0.035, [0.3, 0.28, 0.26], { mat: MATL.METAL });
      const flap = Math.sin(time * 4 + i) * 0.14 * (env.wind || 1);
      b.poly([[0.02, 1.9], [0.75, 1.75 + flap], [0.70, 1.42 + flap * 1.3], [0.02, 1.5]], col, { mat: MATL.CLOTH, n: [0, 0.6] });
    } else if (h2 < 0.86) {
      // tyre barrier stack
      for (let k = 0; k < 2 + (h2 * 10 | 0) % 2; k++) {
        b.circle(0, 0.18 + k * 0.30, 0.26, [0.10, 0.10, 0.11], { mat: MATL.RUBBER, inner: 0.15, bulge: 1.2, seg: 14 });
      }
    } else {
      // small cairn / debris
      for (let k = 0; k < 4; k++) {
        const rr = 0.10 + hash11(i + k * 3.3) * 0.12;
        b.circle((hash11(i + k) - 0.5) * 0.3, rr + k * 0.14, rr, mixc(biome.rock, [0, 0, 0], 0.1 + k * 0.05),
          { mat: MATL.FLAT, bulge: 0.9, seg: 8 });
      }
    }
    b.pop();
  }
}
