// ---------------------------------------------------------------------------
// MUDRIDE — world dressing
//
// Vegetation, rocks and structures are scattered deterministically from a hash
// of the world cell, so a trail always looks the same without storing anything.
// Three depth bands give parallax and aerial perspective; everything sways in
// the wind with a per-instance phase.
// ---------------------------------------------------------------------------
import { clamp, clamp01, lerp, mixc, smoothstep, hash11, hash21, TAU } from '../core/math.js';
import { MATL } from './shapes.js';

const BANDS = [
  { parallax: 0.28, scale: 0.34, fade: 0.58, yOff: 2.6, cell: 6.5, skip: 0.42 },
  { parallax: 0.56, scale: 0.60, fade: 0.28, yOff: 0.9, cell: 9.0, skip: 0.50 },
  { parallax: 1.00, scale: 1.00, fade: 0.00, yOff: 0.0, cell: 14.0, skip: 0.62 },
];

export class Scenery {
  constructor() {
    this.time = 0;
  }

  update(dt) { this.time += dt; }

  draw(batch, cam, terrain, env, biome) {
    const trees = biome.trees || { kind: 'pine', density: 1, col: [0.16, 0.26, 0.18], colB: [0.24, 0.36, 0.22] };
    for (let bi = 0; bi < BANDS.length; bi++) {
      const band = BANDS[bi];
      batch.fade = band.fade * (0.36 + env.fog * 0.42);
      // Fade toward the air overhead, not the warm band at the horizon. Using
      // the ground haze alone turned every distant pine amber at dawn.
      batch.haze = mixc(env.groundHaze, env.skyCol, 0.5);
      batch.tint = [1, 1, 1];
      this.drawBand(batch, cam, terrain, env, biome, trees, band, bi);
      batch.flush(cam.matrix(this._m || (this._m = new Float32Array(9))), env);
    }
    batch.fade = 0;
  }

  // Drawn after the bike: a near plane of silhouettes that the rider passes
  // behind. Nothing here is lit or detailed — it is a dark shape sliding past
  // at 1.7x parallax, and it is what stops the picture reading as a flat
  // cardboard cut-out of trail, trees, sky.
  drawForeground(batch, cam, terrain, env, biome) {
    const trees = biome.trees || { kind: 'pine', density: 1 };
    const px = cam.vx, py = cam.vy;
    const P = 1.7;
    const vis = cam.worldWidth * 0.62 + 14;
    const cell = 17 / clamp(trees.density || 1, 0.4, 2);
    const i0 = Math.floor((px - vis) / cell), i1 = Math.ceil((px + vis) / cell);
    const groundY = terrain.heightAt(px);
    const wind = env.windGust * (env.wind || 1);
    const night = env.night || 0;
    const col = mixc(env.groundCol || [0.1, 0.1, 0.12], [0.02, 0.025, 0.035], 0.55 + night * 0.2);

    batch.fade = 0;
    batch.haze = [0, 0, 0];
    for (let i = i0; i <= i1; i++) {
      const h1 = hash11(i * 3.71 + 311.3);
      if (h1 > 0.46) continue;
      const h2 = hash11(i * 1.93 + 77.1);
      const h3 = hash11(i * 6.17 + 23.9);
      // parallax: shapes slide past faster than the world behind them
      const wx = (i + h2) * cell;
      const sx = px + (wx - px) * P;
      if (sx < px - vis || sx > px + vis) continue;
      // Sunk below the bottom edge so only the tops show. Sized off the world
      // height it was making seven-metre blades that read as a fan of wires
      // strung across the screen.
      const base = groundY - cam.worldHeight * (0.40 + h3 * 0.12);
      const sway = Math.sin(this.time * 1.4 + i * 2.1) * 0.035 * (0.4 + wind);
      const S = cam.worldHeight * (0.16 + h2 * 0.15);
      batch.push();
      batch.setTransform(sx, base, sway * 0.5, 1);
      const c = mixc(col, [0, 0, 0], h3 * 0.3);
      if (h2 < 0.42) {
        // a sheaf of tall grass or reeds
        const n = 16 + Math.floor(h3 * 12);
        for (let k = 0; k < n; k++) {
          const f = k / n;
          const bx = (f - 0.5) * S * 1.5;
          const bh = S * (0.70 + hash11(k * 4.1 + i) * 0.85);
          const lean = (hash11(k * 9.7 + i * 2) - 0.5) * 0.26 + sway * 2;
          batch.capsule(bx, 0, bx + lean * bh, bh, S * 0.045 + 0.028, c,
            { mat: MATL.FLAT, caps: false, taper: 0.18 });
        }
      } else if (h2 < 0.74) {
        // a branch reaching in from the top of the frame
        const top = base + cam.worldHeight * 1.05;
        const dir = h3 < 0.5 ? -1 : 1;
        batch.push();
        batch.setTransform(sx, top, 0, 1);
        const L = cam.worldHeight * (0.30 + h3 * 0.26);
        batch.capsule(0, 0, dir * L, -L * 0.52, S * 0.030 + 0.03, c, { mat: MATL.FLAT, taper: 0.35 });
        for (let k = 1; k <= 5; k++) {
          const f = k / 6;
          const bx = dir * L * f, by = -L * 0.52 * f;
          const nl = L * (0.22 + hash11(k * 3.3 + i) * 0.20);
          batch.capsule(bx, by, bx + dir * nl * 0.55, by - nl * 0.75, S * 0.016 + 0.016, c, { mat: MATL.FLAT, taper: 0.4 });
          // needle clusters / leaves
          for (let j = 0; j < 4; j++) {
            const g = (j + 1) / 5;
            batch.circle(bx + dir * nl * 0.55 * g, by - nl * 0.75 * g,
              nl * (0.17 + hash11(j + k * 2 + i) * 0.12), c, { mat: MATL.FLAT, seg: 7 });
          }
        }
        batch.pop();
      } else {
        // a boulder or stump shouldering into frame
        const w = S * (0.55 + h3 * 0.5), hh = S * (0.42 + h3 * 0.3);
        const pts = [];
        const seg = 11;
        for (let k = 0; k < seg; k++) {
          const a = Math.PI * (k / (seg - 1));
          const r = 1 + (hash11(k * 2.7 + i) - 0.5) * 0.30;
          pts.push([Math.cos(a) * w * r, Math.sin(a) * hh * r]);
        }
        batch.poly(pts, c, { mat: MATL.FLAT, center: true, centerCol: mixc(c, [0, 0, 0], 0.25) });
      }
      batch.pop();
    }
    batch.flush(cam.matrix(this._mf || (this._mf = new Float32Array(9))), env);
    batch.haze = [0, 0, 0];
  }

  drawBand(batch, cam, terrain, env, biome, trees, band, bi) {
    const camX = cam.vx;
    // the band is drawn in a parallax-shifted world space
    const px = cam.vx;
    const shift = (1 - band.parallax) * px;
    const vis = cam.worldWidth / band.parallax * 0.62 + 20;
    const cx = px;
    const cell = (band.cell || 9) / (trees.density || 1);
    const i0 = Math.floor((cx - vis) / cell);
    const i1 = Math.ceil((cx + vis) / cell);
    const wind = env.windGust * (env.wind || 1);

    for (let i = i0; i <= i1; i++) {
      const h1 = hash11(i * 1.37 + bi * 91.7);
      const h2 = hash11(i * 2.71 + bi * 13.3 + 5.5);
      const h3 = hash11(i * 4.13 + bi * 7.1 + 19.5);
      const h4 = hash11(i * 5.91 + bi * 31.7 + 3.1);
      if (h1 > clamp01(band.skip * trees.density)) continue;
      const wx = (i + h2) * cell;
      // ground height: near band follows the real terrain, far bands use a
      // smoothed proxy so forests sit on a believable ridge
      let gy;
      if (bi === 2) gy = terrain.heightAt(wx);
      else {
        const s = 26;
        gy = (terrain.heightAt(wx - s) * 0.3 + terrain.heightAt(wx) * 0.4 + terrain.heightAt(wx + s) * 0.3) + band.yOff;
        // distant ground also parallaxes vertically toward the camera line
        gy = gy * band.parallax + (1 - band.parallax) * (terrain.heightAt(cam.vx) + band.yOff);
      }
      const drawX = wx * band.parallax + shift;
      if (drawX < cam.left - 14 || drawX > cam.right + 14) continue;
      const scl = band.scale * (0.7 + h3 * 0.7);
      const sway = Math.sin(this.time * (0.7 + h4 * 0.5) + i * 2.3) * 0.045 * wind
                 + Math.sin(this.time * (2.1 + h2) + i) * 0.015 * wind;

      batch.push();
      batch.setTransform(drawX, gy, 0, scl);
      switch (trees.kind) {
        case 'pine': this.pine(batch, h1, h2, h3, sway, trees, env, bi); break;
        case 'dead': this.deadTree(batch, h1, h2, h3, sway, trees, env); break;
        case 'palm': this.palm(batch, h1, h2, h3, sway, trees, env); break;
        case 'cactus': this.cactus(batch, h1, h2, h3, sway, trees, env); break;
        case 'crane': this.crane(batch, h1, h2, h3, sway, trees, env); break;
        case 'pylon': this.pylon(batch, h1, h2, h3, sway, trees, env); break;
        default: this.pine(batch, h1, h2, h3, sway, trees, env, bi);
      }
      batch.pop();

      // ground clutter only in the near band
      if (bi === 2 && h4 < 0.75) {
        const gx = wx + (h3 - 0.5) * cell * 0.8;
        this.clutter(batch, gx, terrain, env, biome, h4, h2);
      }
    }
  }

  // --- species -------------------------------------------------------------
  pine(b, h1, h2, h3, sway, trees, env, bi) {
    const H = 5.0 + h2 * 4.2;
    const trunkC = [0.17, 0.12, 0.085];
    const dark = trees.col, lite = trees.colB;
    const slim = 0.30 + h3 * 0.16;          // narrow conifers read better
    b.capsule(0, 0, sway * H * 0.5, H * 0.60, 0.075 + h3 * 0.05, trunkC, { mat: MATL.FLAT, bulge: 0.9, grad: true, edge: [0.10, 0.07, 0.05] });
    const tiers = 9 + Math.floor(h3 * 7);
    for (let t = 0; t < tiers; t++) {
      const f = t / (tiers - 1);
      const y = H * (0.10 + f * 0.88);
      const jag = 0.80 + hash11(t * 3.1 + h2 * 90) * 0.45;
      const w = H * slim * Math.pow(1 - f, 0.85) * jag + 0.08;
      const x = sway * H * f * f * 1.1 + (hash11(t * 7.3 + h3 * 40) - 0.5) * w * 0.18;
      const c = mixc(dark, lite, f * 0.55 + h3 * 0.25 + hash11(t + h2 * 10) * 0.12);
      const drop = w * (0.30 + h3 * 0.22);
      const top = y + w * (0.52 + h2 * 0.35);
      // left half (shaded) and right half (lit) so the sun rakes across the canopy
      b.poly([[x - w, y - drop * 0.3], [x - w * 0.42, y + drop * 0.1], [x, top], [x, y - drop]],
        mixc(c, [0, 0, 0], 0.22), { center: true, centerCol: mixc(c, [0, 0, 0], 0.08), mat: MATL.CLOTH, n: [-0.75, 0.45] });
      b.poly([[x + w, y - drop * 0.3], [x + w * 0.42, y + drop * 0.1], [x, top], [x, y - drop]],
        c, { center: true, centerCol: mixc(c, lite, 0.45), mat: MATL.CLOTH, n: [0.75, 0.45] });
    }
    const cy = H * 1.0;
    b.poly([[sway * H - 0.10, cy - 0.25], [sway * H, cy + H * 0.09], [sway * H + 0.10, cy - 0.25]], lite, { mat: MATL.CLOTH, n: [0, 0.8] });

    // A few bare spurs breaking the outline. Without them a stand of these is
    // a row of identical triangles, which is what gives cheap 2-D forests
    // away; two or three stray branches per tree is enough to kill that.
    const spurs = 2 + Math.floor(h1 * 3);
    for (let k = 0; k < spurs; k++) {
      const f = 0.22 + hash11(k * 5.7 + h2 * 61) * 0.62;
      const y = H * (0.12 + f * 0.82);
      const dir = hash11(k * 2.3 + h3 * 17) < 0.5 ? -1 : 1;
      const w = H * slim * Math.pow(1 - f, 0.85) * (1.15 + hash11(k * 8.1 + h1) * 0.55);
      const x = sway * H * f * f * 1.1;
      const droop = w * (0.18 + hash11(k + h3 * 9) * 0.30);
      b.capsule(x, y, x + dir * w, y - droop, 0.022 + H * 0.004, trunkC,
        { mat: MATL.FLAT, caps: false, taper: 0.3 });
      const tipC = mixc(dark, lite, 0.25 + hash11(k * 3.7) * 0.3);
      for (let j = 1; j <= 3; j++) {
        const g = j / 3;
        b.circle(x + dir * w * g, y - droop * g, w * (0.16 + hash11(j + k * 4) * 0.10) * (1.1 - g * 0.3),
          mixc(tipC, [0, 0, 0], 0.15), { mat: MATL.CLOTH, seg: 7 });
      }
    }
  }

  deadTree(b, h1, h2, h3, sway, trees, env) {
    const H = 3.6 + h2 * 3.4;
    const c = trees.col;
    const pts = [[0, 0], [sway * H * 0.3, H * 0.4], [sway * H * 0.7, H * 0.78], [sway * H, H]];
    b.tube(pts, 0.095 + h3 * 0.05, c, { mat: MATL.FLAT, bulge: 0.9, grad: true, edge: mixc(c, [0, 0, 0], 0.4) });
    const branches = 3 + Math.floor(h3 * 4);
    for (let i = 0; i < branches; i++) {
      const f = 0.35 + (i / branches) * 0.6;
      const y = H * f;
      const dir = (i % 2 ? 1 : -1) * (0.6 + hash11(i * 3.7 + h2 * 50) * 0.9);
      const l = (1 - f) * (1.6 + h3);
      b.capsule(sway * H * f, y, sway * H * f + dir * l, y + l * (0.3 + h3 * 0.5), 0.05, c, { mat: MATL.FLAT, bulge: 0.8 });
      if (h3 > 0.4) {
        b.capsule(sway * H * f + dir * l * 0.6, y + l * 0.3, sway * H * f + dir * l * 1.3, y + l * 0.75, 0.03, c, { mat: MATL.FLAT });
      }
    }
  }

  palm(b, h1, h2, h3, sway, trees, env) {
    const H = 5.5 + h2 * 4;
    const c = [0.32, 0.24, 0.16];
    const bend = (h3 - 0.5) * 1.6;
    const pts = [];
    for (let i = 0; i <= 6; i++) {
      const t = i / 6;
      pts.push([bend * t * t * 1.4 + sway * H * t, H * t]);
    }
    b.tube(pts, 0.14 - 0.05 * 0.5, c, { mat: MATL.FLAT, bulge: 1, grad: true, edge: [0.18, 0.13, 0.08] });
    // ring texture
    for (let i = 1; i < 7; i++) {
      const t = i / 7;
      b.capsule(bend * t * t * 1.4 + sway * H * t - 0.13, H * t, bend * t * t * 1.4 + sway * H * t + 0.13, H * t, 0.025, [0.22, 0.16, 0.1], { mat: MATL.FLAT, caps: false });
    }
    const top = [bend * 1.4 + sway * H, H];
    const fronds = 7 + Math.floor(h3 * 3);
    for (let i = 0; i < fronds; i++) {
      const a = (i / fronds) * TAU;
      const dx = Math.cos(a), dy = Math.sin(a) * 0.55 + 0.25;
      const l = 1.9 + h2 * 1.2;
      const c2 = mixc(trees.col, trees.colB, 0.3 + (i % 3) * 0.3);
      const mid = [top[0] + dx * l * 0.55, top[1] + dy * l * 0.7];
      const end = [top[0] + dx * l, top[1] + dy * l - l * 0.42];
      b.curve(top, mid, end, 0.055, c2, { mat: MATL.CLOTH, seg: 6 });
      // leaflets
      for (let k = 1; k <= 4; k++) {
        const t = k / 5;
        const u = 1 - t;
        const bx = u * u * top[0] + 2 * u * t * mid[0] + t * t * end[0];
        const by = u * u * top[1] + 2 * u * t * mid[1] + t * t * end[1];
        const s = 0.42 * (1 - t * 0.5);
        b.poly([[bx, by], [bx + dx * s * 0.3 - dy * s, by + dy * s * 0.3 + dx * s * 0.6], [bx + dx * s, by + dy * s]], c2, { mat: MATL.CLOTH, n: [0, 0.7] });
        b.poly([[bx, by], [bx + dx * s * 0.3 + dy * s, by + dy * s * 0.3 - dx * s * 0.6], [bx + dx * s, by + dy * s]], mixc(c2, [0, 0, 0], 0.2), { mat: MATL.CLOTH, n: [0, 0.5] });
      }
    }
  }

  cactus(b, h1, h2, h3, sway, trees, env) {
    const H = 1.8 + h2 * 2.6;
    const c = trees.col, c2 = trees.colB;
    b.capsule(0, 0, sway * H * 0.3, H, 0.26 + h3 * 0.1, c, { mat: MATL.PLASTIC, bulge: 1.3, grad: true, edge: c2 });
    const arms = h3 > 0.45 ? 2 : 1;
    for (let i = 0; i < arms; i++) {
      const dir = i === 0 ? -1 : 1;
      const y = H * (0.36 + i * 0.2);
      const al = H * (0.3 + h3 * 0.25);
      b.capsule(0, y, dir * al * 0.8, y, 0.17, c, { mat: MATL.PLASTIC, bulge: 1.3, grad: true, edge: c2 });
      b.capsule(dir * al * 0.8, y, dir * al * 0.8, y + al, 0.17, c, { mat: MATL.PLASTIC, bulge: 1.3, grad: true, edge: c2 });
    }
  }

  crane(b, h1, h2, h3, sway, trees, env) {
    const H = 8 + h2 * 9;
    const c = trees.col, c2 = trees.colB;
    const w = 0.5 + h3 * 0.3;
    // lattice tower
    b.capsule(-w, 0, -w * 0.5, H, 0.08, c, { mat: MATL.METAL });
    b.capsule(w, 0, w * 0.5, H, 0.08, c, { mat: MATL.METAL });
    const rungs = Math.floor(H / 1.1);
    for (let i = 0; i <= rungs; i++) {
      const t = i / rungs, y = t * H;
      const ww = lerp(w, w * 0.5, t);
      b.capsule(-ww, y, ww, y, 0.045, c2, { mat: MATL.METAL, caps: false });
      if (i < rungs) {
        const y2 = ((i + 1) / rungs) * H;
        const ww2 = lerp(w, w * 0.5, (i + 1) / rungs);
        b.capsule(-ww * (i % 2 ? 1 : -1), y, ww2 * (i % 2 ? 1 : -1), y2, 0.035, c2, { mat: MATL.METAL, caps: false });
      }
    }
    // jib
    const jl = H * (0.55 + h3 * 0.4);
    b.capsule(0, H, jl, H + jl * 0.22, 0.09, c, { mat: MATL.METAL });
    b.capsule(0, H, -jl * 0.3, H + jl * 0.1, 0.07, c, { mat: MATL.METAL });
    b.capsule(jl * 0.5, H + jl * 0.11, jl * 0.5, H + jl * 0.11 - 2.2 - h2 * 2, 0.02, [0.3, 0.3, 0.32], { mat: MATL.METAL });
    // warning light
    const blink = (Math.sin(this.time * 2.2 + h2 * 9) > 0.6) ? 1 : 0.1;
    b.circle(jl, H + jl * 0.22 + 0.15, 0.14, [1, 0.25, 0.15], { mat: MATL.EMISSIVE, aux: blink });
  }

  pylon(b, h1, h2, h3, sway, trees, env) {
    const H = 6 + h2 * 7;
    const c = trees.col, c2 = trees.colB;
    b.capsule(0, 0, 0, H, 0.12, c, { mat: MATL.METAL, bulge: 1 });
    for (let i = 0; i < 3; i++) {
      const y = H * (0.55 + i * 0.16);
      const l = (1.5 - i * 0.3) * (0.8 + h3 * 0.5);
      b.capsule(-l, y, l, y, 0.05, c2, { mat: MATL.METAL });
      for (const s of [-1, 1]) {
        b.capsule(s * l, y, s * l, y - 0.3, 0.025, c2, { mat: MATL.METAL });
      }
    }
    // neon strip
    const hue = (h2 * 6 | 0);
    const cols = [[1, 0.2, 0.5], [0.25, 0.85, 1], [0.6, 0.3, 1], [1, 0.6, 0.1], [0.3, 1, 0.6], [1, 0.95, 0.3]];
    const nc = cols[hue % cols.length];
    const pulse = 0.6 + 0.4 * Math.sin(this.time * 3 + h3 * 20);
    b.capsule(0.14, H * 0.3, 0.14, H * 0.86, 0.035, nc, { mat: MATL.EMISSIVE, aux: pulse });
  }

  // --- ground clutter ------------------------------------------------------
  clutter(b, x, terrain, env, biome, h, h2) {
    const y = terrain.heightAt(x);
    const n = terrain.normalAt(x);
    if (n[1] < 0.55) return;
    const mud = terrain.mudAt(x);
    const mat = terrain.matAt(x);
    if (mud > 0.55 || mat === 5 || mat === 6 || mat === 9) return;
    const rot = Math.atan2(-n[0], n[1]);
    b.push();
    b.setTransform(x, y, rot, 1);
    const wind = env.windGust * (env.wind || 1);
    const sway = Math.sin(this.time * 1.9 + x * 0.7) * 0.1 * wind;
    if (h < 0.4) {
      // grass tuft
      const g = biome.grass || [0.3, 0.45, 0.2];
      const blades = 5 + ((h * 50) | 0) % 5;
      for (let i = 0; i < blades; i++) {
        const bx = (i / blades - 0.5) * 0.55 + (h2 - 0.5) * 0.2;
        const bh = 0.22 + hash11(i * 7.7 + x) * 0.3;
        const c = mixc(g, [0.75, 0.7, 0.3], hash11(i * 3.3 + x * 0.2) * 0.45);
        b.poly([[bx - 0.028, 0], [bx + 0.028, 0], [bx + sway * bh * 2.4 + (hash11(i + x) - 0.5) * 0.12, bh]], c, { mat: MATL.CLOTH, n: [sway, 0.7] });
      }
    } else if (h < 0.58) {
      // bush
      const g = mixc(biome.grass || [0.3, 0.45, 0.2], [0.1, 0.18, 0.08], 0.35);
      const r = 0.28 + h2 * 0.3;
      for (let i = 0; i < 5; i++) {
        const a = (i / 5) * TAU + h2 * 3;
        b.circle(Math.cos(a) * r * 0.5 + sway * 0.4, Math.sin(a) * r * 0.3 + r * 0.6, r * (0.5 + hash11(i + x) * 0.35),
          mixc(g, biome.grass || [0.3, 0.5, 0.2], hash11(i * 2.2 + x) * 0.8), { mat: MATL.CLOTH, bulge: 1.1, seg: 10 });
      }
    } else if (h < 0.70) {
      // stone
      const rc = biome.rock || [0.4, 0.4, 0.4];
      const r = 0.14 + h2 * 0.25;
      const pts = [];
      const sides = 6;
      for (let i = 0; i < sides; i++) {
        const a = (i / sides) * TAU;
        const rr = r * (0.7 + hash11(i * 5.1 + x) * 0.6);
        pts.push([Math.cos(a) * rr, Math.sin(a) * rr * 0.75 + r * 0.45]);
      }
      b.poly(pts, mixc(rc, [0, 0, 0], 0.18), { center: true, centerCol: mixc(rc, [1, 1, 1], 0.12), mat: MATL.FLAT, n: [0, 0.6] });
    }
    b.pop();
  }
}
