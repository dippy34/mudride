// ---------------------------------------------------------------------------
// MUDRIDE — bike artwork
//
// The machine is drawn from primitives every frame so suspension travel, wheel
// spin, chain motion and mud build-up are all live. Nothing is pre-baked.
// ---------------------------------------------------------------------------
import { MATL } from './shapes.js';
import { clamp, clamp01, lerp, mixc, TAU } from '../core/math.js';

export const PAINTS = [
  { name: 'Factory Orange', body: [0.95, 0.35, 0.06], accent: [0.08, 0.09, 0.11], trim: [0.95, 0.95, 0.95] },
  { name: 'Swamp Green', body: [0.22, 0.42, 0.20], accent: [0.12, 0.13, 0.12], trim: [0.82, 0.78, 0.55] },
  { name: 'Hornet Yellow', body: [0.98, 0.78, 0.07], accent: [0.09, 0.09, 0.10], trim: [0.15, 0.15, 0.16] },
  { name: 'Voltic Cyan', body: [0.10, 0.72, 0.85], accent: [0.07, 0.10, 0.14], trim: [0.85, 0.95, 1.00] },
  { name: 'Dune Sand', body: [0.80, 0.68, 0.42], accent: [0.25, 0.20, 0.14], trim: [0.55, 0.30, 0.12] },
  { name: 'Carbon Red', body: [0.78, 0.09, 0.12], accent: [0.10, 0.10, 0.11], trim: [0.70, 0.72, 0.75] },
  { name: 'Arctic White', body: [0.92, 0.93, 0.95], accent: [0.14, 0.16, 0.20], trim: [0.20, 0.45, 0.85] },
  { name: 'Midnight Purple', body: [0.35, 0.16, 0.56], accent: [0.09, 0.08, 0.12], trim: [0.90, 0.40, 0.95] },
  { name: 'Rust Patina', body: [0.52, 0.28, 0.14], accent: [0.22, 0.18, 0.15], trim: [0.42, 0.45, 0.42] },
  { name: 'Neon Split', body: [0.08, 0.09, 0.12], accent: [0.95, 0.15, 0.45], trim: [0.20, 0.95, 0.85] },
];

const TYRE = [0.072, 0.070, 0.074];
const TYRE_EDGE = [0.038, 0.037, 0.040];
const RIM = [0.62, 0.64, 0.68];
const DARK = [0.10, 0.10, 0.12];

export function drawBike(b, bike, env, opts = {}) {
  const spec = bike.spec;
  const paint = PAINTS[(opts.paint ?? 0) % PAINTS.length];
  const body = bike.body;
  const R = spec.wheelR;
  const half = spec.wheelbase * 0.5;

  // wheels are positioned in world space (suspension moves them relative to
  // the chassis), so draw them outside the chassis transform
  const rear = bike.wheels[0], front = bike.wheels[1];

  // ---- rear wheel + swingarm ----------------------------------------------
  const [sx, sy] = body.toWorld(-half * 0.28, 0.02);   // swingarm pivot
  drawSwingarm(b, sx, sy, rear.cx, rear.cy, paint, bike);
  drawWheel(b, rear.cx, rear.cy, R, rear.spinAngle, paint, bike, true);

  // ---- front fork ----------------------------------------------------------
  const [fx, fy] = body.toWorld(half * 0.72, 0.30);    // steering head
  drawFork(b, fx, fy, front.cx, front.cy, paint, bike, R);
  drawWheel(b, front.cx, front.cy, R, front.spinAngle, paint, bike, false);

  // ---- chassis -------------------------------------------------------------
  b.push();
  b.setTransform(body.x, body.y, body.a, 1);
  drawChassis(b, bike, paint, env, opts);
  b.pop();

  // chain: rear sprocket to engine sprocket, in world space
  const [cx0, cy0] = body.toWorld(-half * 0.18, -0.02);
  drawChain(b, cx0, cy0, rear.cx, rear.cy, rear.spinAngle, R);
}

function drawWheel(b, x, y, R, spin, paint, bike, isRear) {
  const mud = bike.mudLoad;
  // tyre carcass
  b.circle(x, y, R, TYRE, { inner: R * 0.70, mat: MATL.RUBBER, bulge: 1.0, edge: TYRE_EDGE, seg: 40 });
  // knobbly tread
  const lugs = 20;
  for (let i = 0; i < lugs; i++) {
    const a = spin + (i / lugs) * TAU;
    const ca = Math.cos(a), sa = Math.sin(a);
    const r0 = R * 0.965, r1 = R * 1.035;
    const w = R * 0.085 * (i % 2 ? 1 : 0.7);
    const px = -sa, py = ca;
    const c = i % 2 ? [0.085, 0.082, 0.088] : [0.055, 0.054, 0.058];
    b.quad(
      x + ca * r0 - px * w, y + sa * r0 - py * w,
      x + ca * r1 - px * w * 0.7, y + sa * r1 - py * w * 0.7,
      x + ca * r1 + px * w * 0.7, y + sa * r1 + py * w * 0.7,
      x + ca * r0 + px * w, y + sa * r0 + py * w,
      c, { mat: MATL.RUBBER, n: [ca * 0.8, sa * 0.8] });
  }
  // rim
  b.circle(x, y, R * 0.70, RIM, { inner: R * 0.60, mat: MATL.METAL, bulge: 0.8, edge: [0.42, 0.44, 0.48], seg: 32 });
  b.circle(x, y, R * 0.605, [0.30, 0.31, 0.34], { inner: R * 0.56, mat: MATL.METAL, seg: 28 });
  // spokes
  const spokes = 16;
  for (let i = 0; i < spokes; i++) {
    const a = spin * 1.0 + (i / spokes) * TAU;
    const off = (i % 2 ? 1 : -1) * 0.10;
    b.capsule(x + Math.cos(a + off) * R * 0.15, y + Math.sin(a + off) * R * 0.15,
              x + Math.cos(a) * R * 0.62, y + Math.sin(a) * R * 0.62,
              R * 0.016, [0.72, 0.74, 0.78], { mat: MATL.METAL, caps: false, bulge: 1.2 });
  }
  // brake disc
  b.circle(x, y, R * 0.42, [0.52, 0.54, 0.58], { inner: R * 0.17, mat: MATL.CHROME, seg: 24 });
  for (let i = 0; i < 10; i++) {
    const a = spin + (i / 10) * TAU;
    b.circle(x + Math.cos(a) * R * 0.30, y + Math.sin(a) * R * 0.30, R * 0.035, [0.14, 0.15, 0.17], { mat: MATL.FLAT, seg: 7 });
  }
  // hub
  b.circle(x, y, R * 0.17, mixc(paint.accent, [0.5, 0.5, 0.5], 0.35), { mat: MATL.METAL, bulge: 1.1, seg: 16 });
  b.circle(x, y, R * 0.07, [0.18, 0.18, 0.20], { mat: MATL.METAL, seg: 10 });
  if (isRear) {
    // rear sprocket
    const sp = 14;
    b.circle(x, y, R * 0.33, mixc(paint.trim, [0.4, 0.4, 0.4], 0.3), { inner: R * 0.2, mat: MATL.METAL, seg: 20 });
    for (let i = 0; i < sp; i++) {
      const a = spin + (i / sp) * TAU;
      b.circle(x + Math.cos(a) * R * 0.345, y + Math.sin(a) * R * 0.345, R * 0.028, mixc(paint.trim, [0.4, 0.4, 0.4], 0.3), { mat: MATL.METAL, seg: 6 });
    }
  }
}

function drawSwingarm(b, px, py, wx, wy, paint, bike) {
  const c = mixc(paint.accent, [0.45, 0.47, 0.5], 0.55);
  const dx = wx - px, dy = wy - py;
  const l = Math.hypot(dx, dy) || 1;
  const nx = -dy / l, ny = dx / l;
  // tapered arm
  b.poly([
    [px + nx * 0.075, py + ny * 0.075], [wx + nx * 0.045, wy + ny * 0.045],
    [wx - nx * 0.045, wy - ny * 0.045], [px - nx * 0.075, py - ny * 0.075],
  ], c, { mat: MATL.METAL, n: [nx * 0.9, ny * 0.9], center: true, centerCol: mixc(c, [1, 1, 1], 0.25) });
  // shock
  const shockTop = [px + dx * 0.12 - nx * 0.30, py + dy * 0.12 - ny * 0.30 + 0.34];
  const shockBot = [px + dx * 0.55, py + dy * 0.55];
  const sdx = shockBot[0] - shockTop[0], sdy = shockBot[1] - shockTop[1];
  const sl = Math.hypot(sdx, sdy) || 1;
  b.capsule(shockTop[0], shockTop[1], shockBot[0], shockBot[1], 0.030, [0.35, 0.36, 0.40], { mat: MATL.METAL, bulge: 1.1 });
  // spring coils
  const coils = 9;
  const compT = clamp01(1 - sl / 0.5);
  for (let i = 0; i <= coils; i++) {
    const t = i / coils;
    const x0 = shockTop[0] + sdx * (0.12 + t * 0.74);
    const y0 = shockTop[1] + sdy * (0.12 + t * 0.74);
    const nx2 = -sdy / sl, ny2 = sdx / sl;
    b.capsule(x0 - nx2 * 0.052, y0 - ny2 * 0.052, x0 + nx2 * 0.052 + sdx * 0.055, y0 + ny2 * 0.052 + sdy * 0.055,
      0.019, mixc(paint.body, [1, 0.3, 0.1], 0.2), { mat: MATL.METAL, bulge: 1.3, caps: false });
  }
  b.capsule(shockTop[0], shockTop[1], shockTop[0] + sdx * 0.1, shockTop[1] + sdy * 0.1, 0.045, [0.22, 0.23, 0.26], { mat: MATL.METAL });
}

function drawFork(b, hx, hy, wx, wy, paint, bike, R) {
  const dx = wx - hx, dy = wy - hy;
  const l = Math.hypot(dx, dy) || 1;
  const ux = dx / l, uy = dy / l;
  const nx = -uy, ny = ux;
  // stanchion (upper, chrome) and lower (coloured)
  const splitA = 0.34, splitB = 0.42;
  for (const s of [-1, 1]) {
    const ox = nx * 0.055 * s, oy = ny * 0.055 * s;
    b.capsule(hx + ox, hy + oy, hx + ux * l * splitB + ox, hy + uy * l * splitB + oy, 0.034,
      [0.78, 0.80, 0.84], { mat: MATL.CHROME, bulge: 1.2 });
    b.capsule(hx + ux * l * splitA + ox, hy + uy * l * splitA + oy, wx + ox, wy + oy, 0.046,
      mixc(paint.accent, paint.body, 0.25), { mat: MATL.METAL, bulge: 1.2, grad: true, edge: mixc(paint.accent, [0, 0, 0], 0.4) });
  }
  // triple clamps
  b.capsule(hx - nx * 0.09, hy - ny * 0.09, hx + nx * 0.09, hy + ny * 0.09, 0.042, mixc(paint.accent, [0.5, 0.5, 0.52], 0.5), { mat: MATL.METAL });
  b.capsule(hx + ux * 0.16 - nx * 0.09, hy + uy * 0.16 - ny * 0.09, hx + ux * 0.16 + nx * 0.09, hy + uy * 0.16 + ny * 0.09, 0.038, mixc(paint.accent, [0.5, 0.5, 0.52], 0.5), { mat: MATL.METAL });
  // front fender
  const fa = Math.atan2(uy, ux) + Math.PI * 0.5;
  const fr = R * 1.22;
  const fpts = [];
  for (let i = 0; i <= 10; i++) {
    const a = fa - 0.5 + (i / 10) * 1.5;
    fpts.push([wx + Math.cos(a) * fr, wy + Math.sin(a) * fr]);
  }
  const fpts2 = [];
  for (let i = 10; i >= 0; i--) {
    const a = fa - 0.5 + (i / 10) * 1.5;
    fpts2.push([wx + Math.cos(a) * (fr - 0.055), wy + Math.sin(a) * (fr - 0.055)]);
  }
  b.poly(fpts.concat(fpts2), paint.body, { mat: MATL.PLASTIC, n: [0, 0.8], center: true, centerCol: mixc(paint.body, [1, 1, 1], 0.2) });
}

function drawChain(b, ex, ey, wx, wy, spin, R) {
  const dx = wx - ex, dy = wy - ey;
  const l = Math.hypot(dx, dy) || 1;
  const ux = dx / l, uy = dy / l;
  const nx = -uy, ny = ux;
  const c = [0.38, 0.38, 0.42];
  // upper run (taut) and lower run (slack)
  b.capsule(ex + nx * 0.085, ey + ny * 0.085, wx + nx * R * 0.33, wy + ny * R * 0.33, 0.016, c, { mat: MATL.METAL, caps: false });
  const sag = 0.07;
  const mid = [(ex + wx) * 0.5 - nx * (0.085 + sag), (ey + wy) * 0.5 - ny * (0.085 + sag)];
  b.curve([ex - nx * 0.085, ey - ny * 0.085], mid, [wx - nx * R * 0.33, wy - ny * R * 0.33], 0.016, c, { mat: MATL.METAL, seg: 8 });
  // link glints that scroll with the sprocket
  const links = 16;
  for (let i = 0; i < links; i++) {
    const t = ((i / links) + (spin * R / (l * 2)) % 1 + 1) % 1;
    const px = ex + dx * t + nx * 0.085, py = ey + dy * t + ny * 0.085;
    b.circle(px, py, 0.019, [0.55, 0.56, 0.6], { mat: MATL.METAL, seg: 5 });
  }
}

function drawChassis(b, bike, paint, env, opts) {
  const spec = bike.spec;
  const half = spec.wheelbase * 0.5;
  const acc = paint.accent, bod = paint.body, trim = paint.trim;
  const frameC = mixc(acc, [0.55, 0.57, 0.62], 0.5);

  // ---- engine block --------------------------------------------------------
  b.roundRect(-0.30, -0.22, 0.56, 0.46, 0.08, [0.34, 0.35, 0.38], { mat: MATL.METAL, n: [0, 0.4] });
  // cooling fins
  for (let i = 0; i < 6; i++) {
    b.capsule(-0.27, -0.16 + i * 0.062, 0.24, -0.16 + i * 0.062, 0.014, [0.46, 0.47, 0.5], { mat: MATL.METAL, caps: false });
  }
  // cylinder head
  b.roundRect(-0.12, 0.20, 0.34, 0.24, 0.05, [0.40, 0.41, 0.45], { mat: MATL.METAL, n: [0, 0.5] });
  b.roundRect(-0.08, 0.41, 0.26, 0.09, 0.035, mixc(acc, [0.6, 0.6, 0.6], 0.3), { mat: MATL.METAL });
  // clutch cover
  b.circle(0.0, -0.02, 0.17, mixc(acc, [0.5, 0.52, 0.56], 0.45), { mat: MATL.METAL, bulge: 1.1, seg: 18 });
  b.circle(0.0, -0.02, 0.055, [0.25, 0.26, 0.29], { mat: MATL.METAL, seg: 10 });
  // front sprocket
  b.circle(-0.26, -0.02, 0.075, [0.5, 0.51, 0.55], { mat: MATL.METAL, seg: 12 });

  // ---- exhaust -------------------------------------------------------------
  const ec = [0.72, 0.73, 0.76];
  b.curve([0.14, 0.42], [0.46, 0.30], [0.30, 0.02], 0.034, ec, { mat: MATL.CHROME, seg: 8 });
  b.curve([0.30, 0.02], [0.10, -0.14], [-0.36, 0.06], 0.036, ec, { mat: MATL.CHROME, seg: 10 });
  // muffler
  b.capsule(-0.36, 0.06, -0.78, 0.26, 0.072, mixc(acc, [0.45, 0.46, 0.5], 0.4), { mat: MATL.METAL, bulge: 1.2, grad: true, edge: [0.22, 0.23, 0.26] });
  b.capsule(-0.76, 0.25, -0.86, 0.30, 0.055, [0.14, 0.14, 0.16], { mat: MATL.METAL });
  b.capsule(-0.52, 0.14, -0.60, 0.18, 0.082, mixc(trim, [0.3, 0.3, 0.3], 0.4), { mat: MATL.METAL, caps: false });

  // ---- frame tubes ---------------------------------------------------------
  const tubes = [
    [[half * 0.72, 0.30], [0.30, 0.56], [-0.02, 0.62]],   // top tube to seat
    [[half * 0.72, 0.30], [0.20, 0.12], [-0.12, -0.18]],  // down tube
    [[-0.02, 0.62], [-0.30, 0.52], [-0.34, 0.14]],        // seat stay
    [[-0.34, 0.14], [-0.30, -0.08], [-0.14, -0.20]],      // cradle
  ];
  for (const t of tubes) {
    b.curve(t[0], t[1], t[2], 0.035, frameC, { mat: MATL.METAL, seg: 7, bulge: 1.2, grad: true, edge: mixc(frameC, [0, 0, 0], 0.45) });
  }
  // subframe
  b.capsule(-0.02, 0.62, -0.62, 0.60, 0.028, frameC, { mat: MATL.METAL, bulge: 1.1 });
  b.capsule(-0.34, 0.14, -0.58, 0.42, 0.026, frameC, { mat: MATL.METAL, bulge: 1.1 });

  // ---- bodywork ------------------------------------------------------------
  // tank + shroud
  b.poly([[0.52, 0.42], [0.60, 0.62], [0.30, 0.78], [-0.04, 0.72], [-0.02, 0.56], [0.26, 0.48]],
    bod, { mat: MATL.PAINT, n: [0.1, 0.85], center: true, centerCol: mixc(bod, [1, 1, 1], 0.28) });
  // shroud graphic stripe
  b.poly([[0.50, 0.46], [0.56, 0.60], [0.34, 0.70], [0.26, 0.56]], trim, { mat: MATL.PAINT, n: [0.2, 0.8] });
  // seat
  b.poly([[-0.04, 0.72], [-0.30, 0.74], [-0.62, 0.66], [-0.62, 0.58], [-0.04, 0.66]],
    [0.10, 0.10, 0.12], { mat: MATL.CLOTH, n: [0, 0.9], center: true, centerCol: [0.20, 0.20, 0.23] });
  // rear fender + number plate
  b.poly([[-0.56, 0.68], [-0.92, 0.72], [-1.02, 0.62], [-0.60, 0.56]], bod, { mat: MATL.PLASTIC, n: [0, 0.8] });
  b.poly([[-0.62, 0.60], [-0.95, 0.65], [-0.98, 0.56], [-0.64, 0.52]], trim, { mat: MATL.PLASTIC, n: [0, 0.7] });
  // radiator shroud left
  b.poly([[0.30, 0.30], [0.52, 0.40], [0.50, 0.56], [0.28, 0.50]], mixc(bod, [0, 0, 0], 0.25), { mat: MATL.PAINT, n: [0, 0.6] });
  // front number plate
  b.poly([[half * 0.72 + 0.10, 0.52], [half * 0.72 + 0.24, 0.40], [half * 0.72 + 0.20, 0.20], [half * 0.72 + 0.04, 0.26]],
    bod, { mat: MATL.PLASTIC, n: [0.5, 0.4] });

  // ---- cockpit -------------------------------------------------------------
  const barY = 0.95, barX = half * 0.70;
  b.capsule(barX - 0.02, 0.44, barX + 0.04, barY, 0.030, frameC, { mat: MATL.METAL, bulge: 1.2 });
  b.capsule(barX - 0.14, barY - 0.03, barX + 0.22, barY + 0.04, 0.027, [0.30, 0.31, 0.34], { mat: MATL.METAL, bulge: 1.3 });
  // grips
  b.capsule(barX + 0.14, barY + 0.02, barX + 0.28, barY + 0.05, 0.036, [0.12, 0.12, 0.14], { mat: MATL.RUBBER, bulge: 1.3 });
  // brake lever
  b.capsule(barX + 0.16, barY + 0.03, barX + 0.34, barY - 0.03, 0.013, [0.72, 0.73, 0.76], { mat: MATL.CHROME });
  // bar pad
  b.roundRect(barX - 0.06, barY - 0.01, 0.16, 0.08, 0.035, mixc(trim, [0.2, 0.2, 0.2], 0.2), { mat: MATL.CLOTH });
  // headlight / number plate mask
  const hl = opts.headlight ?? 0;
  b.poly([[barX + 0.16, 0.86], [barX + 0.34, 0.74], [barX + 0.30, 0.52], [barX + 0.12, 0.58]], bod, { mat: MATL.PLASTIC, n: [0.6, 0.5] });
  if (hl > 0.01) {
    b.circle(barX + 0.28, 0.68, 0.085, [1.0, 0.95, 0.82], { mat: MATL.EMISSIVE, aux: hl * 1.6, seg: 14 });
    b.circle(barX + 0.28, 0.68, 0.045, [1.0, 1.0, 0.95], { mat: MATL.EMISSIVE, aux: hl * 3.0, seg: 10 });
  } else {
    b.circle(barX + 0.28, 0.68, 0.085, [0.30, 0.33, 0.36], { mat: MATL.GLASS, seg: 14 });
  }
  // tail light
  const tl = (bike.brake > 0.1 ? 1 : 0.25) * (hl > 0.01 ? 1 : 0.6);
  b.circle(-0.98, 0.64, 0.045, [1.0, 0.12, 0.08], { mat: MATL.EMISSIVE, aux: tl * 2.0, seg: 10 });

  // ---- footpegs ------------------------------------------------------------
  b.capsule(-0.10, -0.16, 0.06, -0.19, 0.022, [0.55, 0.56, 0.6], { mat: MATL.METAL });
  // kickstarter
  b.capsule(-0.18, -0.02, -0.30, -0.14, 0.016, [0.5, 0.5, 0.54], { mat: MATL.METAL });
}
