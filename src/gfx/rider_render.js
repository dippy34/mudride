// ---------------------------------------------------------------------------
// MUDRIDE — rider
//
// An original, anonymous motocross rider: helmet, goggles, jersey, pants,
// boots. The pose is procedural — pelvis and chest are placed from the bike's
// state (lean, crouch, air, braking) and the limbs are solved with two-bone IK
// onto the handlebars and footpegs, so the rider always looks attached.
// ---------------------------------------------------------------------------
import { MATL } from './shapes.js';
import { clamp, clamp01, lerp, mixc, damp, smoothstep, TAU } from '../core/math.js';

export const KITS = {
  helmet: [
    { name: 'Clay', col: [0.86, 0.33, 0.12], acc: [0.95, 0.95, 0.95] },
    { name: 'Carbon', col: [0.10, 0.10, 0.12], acc: [0.55, 0.58, 0.62] },
    { name: 'Alpine', col: [0.92, 0.94, 0.97], acc: [0.15, 0.38, 0.75] },
    { name: 'Lime', col: [0.70, 0.92, 0.12], acc: [0.12, 0.14, 0.16] },
    { name: 'Magenta', col: [0.88, 0.14, 0.52], acc: [0.98, 0.92, 0.35] },
    { name: 'Copper', col: [0.72, 0.42, 0.18], acc: [0.25, 0.20, 0.16] },
  ],
  jersey: [
    { name: 'Team Orange', col: [0.92, 0.38, 0.09], acc: [0.10, 0.10, 0.12] },
    { name: 'Night Navy', col: [0.10, 0.16, 0.32], acc: [0.85, 0.88, 0.95] },
    { name: 'Moss', col: [0.26, 0.40, 0.20], acc: [0.80, 0.76, 0.52] },
    { name: 'Hazard', col: [0.95, 0.82, 0.10], acc: [0.10, 0.10, 0.12] },
    { name: 'Blackout', col: [0.12, 0.12, 0.14], acc: [0.55, 0.12, 0.12] },
    { name: 'Glacier', col: [0.72, 0.88, 0.95], acc: [0.15, 0.35, 0.55] },
  ],
  pants: [
    { name: 'Charcoal', col: [0.17, 0.17, 0.19] },
    { name: 'Sand', col: [0.62, 0.55, 0.40] },
    { name: 'Navy', col: [0.12, 0.17, 0.30] },
    { name: 'Olive', col: [0.28, 0.30, 0.19] },
    { name: 'White', col: [0.82, 0.83, 0.85] },
    { name: 'Oxblood', col: [0.32, 0.10, 0.12] },
  ],
  goggles: [
    { name: 'Smoke', lens: [0.12, 0.14, 0.18], strap: [0.10, 0.10, 0.12] },
    { name: 'Gold Mirror', lens: [0.85, 0.65, 0.18], strap: [0.15, 0.15, 0.18] },
    { name: 'Ice Blue', lens: [0.40, 0.70, 0.92], strap: [0.90, 0.92, 0.95] },
    { name: 'Rose', lens: [0.88, 0.42, 0.55], strap: [0.20, 0.10, 0.16] },
    { name: 'Clear', lens: [0.70, 0.78, 0.82], strap: [0.55, 0.12, 0.12] },
    { name: 'Violet', lens: [0.55, 0.35, 0.90], strap: [0.12, 0.10, 0.18] },
  ],
};

const SKIN = [0.72, 0.52, 0.40];

// two-bone IK: returns the joint position
function ik(ax, ay, bx, by, l1, l2, flip) {
  const dx = bx - ax, dy = by - ay;
  let d = Math.hypot(dx, dy);
  const maxD = (l1 + l2) * 0.999;
  if (d > maxD) d = maxD;
  if (d < 1e-4) d = 1e-4;
  const ux = dx / Math.hypot(dx, dy || 1e-4), uy = dy / Math.hypot(dx, dy || 1e-4);
  const a = (l1 * l1 - l2 * l2 + d * d) / (2 * d);
  const h = Math.sqrt(Math.max(0, l1 * l1 - a * a));
  const mx = ax + ux * a, my = ay + uy * a;
  return [mx + -uy * h * flip, my + ux * h * flip];
}

export class Rider {
  constructor() {
    this.pelvis = [0, 0]; this.chest = [0, 0]; this.head = [0, 0];
    this.sm = { lean: 0, crouch: 0, air: 0, brake: 0, twist: 0, look: 0, dangle: 0 };
    this.t = 0;
  }

  update(bike, dt) {
    this.t += dt;
    const s = this.sm;
    const air = clamp01(bike.airTime * 2.2);
    const lean = bike.lean;
    const thr = bike.throttle;
    const brk = bike._lastInput ? bike._lastInput.brake : 0;
    s.lean = damp(s.lean, lean, 0.0006, dt);
    s.crouch = damp(s.crouch, clamp01(bike.crouch * 0.7 + bike.pumpCharge * 0.8 + clamp01(bike.landingShock) * 0.9), 0.0003, dt);
    s.air = damp(s.air, air, 0.002, dt);
    s.brake = damp(s.brake, brk, 0.001, dt);
    s.twist = damp(s.twist, clamp(bike.body.av * 0.09, -1, 1), 0.004, dt);
    s.look = damp(s.look, clamp(bike.body.vx * 0.03, -0.4, 0.5), 0.01, dt);
    s.dangle = damp(s.dangle, air * clamp01(Math.abs(bike.body.av) * 0.25), 0.01, dt);
  }

  // Draw the rider in bike-local space (call inside the chassis transform)
  draw(b, bike, kit, env) {
    const s = this.sm;
    const spec = bike.spec;
    const half = spec.wheelbase * 0.5;
    const hel = KITS.helmet[(kit.helmet ?? 0) % KITS.helmet.length];
    const jer = KITS.jersey[(kit.jersey ?? 0) % KITS.jersey.length];
    const pan = KITS.pants[(kit.pants ?? 0) % KITS.pants.length];
    const gog = KITS.goggles[(kit.goggles ?? 0) % KITS.goggles.length];

    // --- anchors on the machine --------------------------------------------
    const barX = half * 0.70 + 0.21, barY = 0.97;
    const pegX = -0.02, pegY = -0.175;
    const seatX = -0.26, seatY = 0.76;

    // --- pose --------------------------------------------------------------
    const stand = clamp01(s.air * 0.55 + Math.abs(s.lean) * 0.5 + s.crouch * 0.4 + s.brake * 0.35);
    const fwd = s.lean * 0.5 + s.brake * 0.12;
    const px = lerp(seatX, pegX - 0.10, stand) + fwd * 0.30;
    const py = lerp(seatY, pegY + 0.86, stand) - s.crouch * 0.17 + clamp01(s.air) * 0.03;
    const pelvis = [px, py];

    const torsoLen = 0.42 - s.crouch * 0.05;
    const leanAng = -0.62 - fwd * 0.52 + s.crouch * 0.30 + s.brake * 0.22 - s.air * 0.12;
    const chest = [px + Math.cos(leanAng + Math.PI * 0.5) * torsoLen, py + Math.sin(leanAng + Math.PI * 0.5) * torsoLen];
    const neckAng = leanAng * 0.42 + 0.12 + s.look * 0.2;
    const head = [chest[0] + Math.sin(-neckAng) * 0.19 + 0.045, chest[1] + Math.cos(neckAng) * 0.19];

    this.pelvis = pelvis; this.chest = chest; this.head = head;

    // shoulders / hips
    const shoulder = [chest[0] + 0.015, chest[1] + 0.045];
    const hip = [pelvis[0], pelvis[1]];

    // --- limbs -------------------------------------------------------------
    const upperArm = 0.25, foreArm = 0.26;
    const thigh = 0.30, shin = 0.31;
    const handX = barX, handY = barY;
    const elbow = ik(shoulder[0], shoulder[1], handX, handY, upperArm, foreArm, -1);

    const dang = s.dangle;
    const footX = lerp(pegX, pegX - 0.22 - Math.sin(this.t * 6) * 0.1, dang);
    const footY = lerp(pegY, pegY - 0.22, dang);
    const knee = ik(hip[0], hip[1], footX, footY, thigh, shin, 1);

    // --- draw: far side first ---------------------------------------------
    const farK = 0.62;  // darker for the limbs on the far side
    const farJ = jer.col.map((c) => c * farK);
    const farP = pan.col.map((c) => c * farK);

    // far leg
    this.limb(b, hip, [knee[0] + 0.03, knee[1] - 0.02], [footX + 0.04, footY], 0.075, 0.062, farP, farP.map(c=>c*0.9));
    this.boot(b, [footX + 0.04, footY], farP, 0.86);
    // far arm
    this.limb(b, shoulder, [elbow[0] - 0.02, elbow[1] - 0.03], [handX - 0.03, handY - 0.01], 0.058, 0.048, farJ, farJ);
    this.glove(b, [handX - 0.03, handY - 0.01], jer.acc.map(c=>c*farK));

    // --- torso -------------------------------------------------------------
    const tAng = Math.atan2(chest[1] - pelvis[1], chest[0] - pelvis[0]);
    const tnx = -Math.sin(tAng), tny = Math.cos(tAng);
    const wTop = 0.145, wBot = 0.115;
    b.poly([
      [pelvis[0] - tnx * wBot, pelvis[1] - tny * wBot],
      [chest[0] - tnx * wTop, chest[1] - tny * wTop],
      [chest[0] + tnx * wTop, chest[1] + tny * wTop],
      [pelvis[0] + tnx * wBot, pelvis[1] + tny * wBot],
    ], jer.col, { mat: MATL.CLOTH, center: true, centerCol: mixc(jer.col, [1, 1, 1], 0.18), n: [tnx * 0.5, tny * 0.5] });
    // chest protector plate
    b.poly([
      [chest[0] - tnx * 0.12 - Math.cos(tAng) * 0.05, chest[1] - tny * 0.12 - Math.sin(tAng) * 0.05],
      [chest[0] + tnx * 0.12 - Math.cos(tAng) * 0.05, chest[1] + tny * 0.12 - Math.sin(tAng) * 0.05],
      [chest[0] + tnx * 0.10 + Math.cos(tAng) * 0.10, chest[1] + tny * 0.10 + Math.sin(tAng) * 0.10],
      [chest[0] - tnx * 0.10 + Math.cos(tAng) * 0.10, chest[1] - tny * 0.10 + Math.sin(tAng) * 0.10],
    ], jer.acc, { mat: MATL.PLASTIC, n: [tnx * 0.6, tny * 0.6], center: true, centerCol: mixc(jer.acc, [1, 1, 1], 0.3) });
    // number
    b.circle(lerp(pelvis[0], chest[0], 0.45) + tnx * 0.02, lerp(pelvis[1], chest[1], 0.45) + tny * 0.02, 0.055, jer.acc, { mat: MATL.CLOTH, seg: 10 });

    // waist / kidney belt
    b.capsule(pelvis[0] - tnx * 0.11, pelvis[1] - tny * 0.11, pelvis[0] + tnx * 0.11, pelvis[1] + tny * 0.11, 0.055, pan.col, { mat: MATL.CLOTH, bulge: 1.1 });

    // --- near leg ----------------------------------------------------------
    this.limb(b, hip, knee, [footX, footY], 0.080, 0.066, pan.col, mixc(pan.col, [0, 0, 0], 0.25));
    this.boot(b, [footX, footY], pan.col, 1);

    // --- head --------------------------------------------------------------
    this.helmet(b, head, neckAng, hel, gog, s);

    // --- near arm ----------------------------------------------------------
    this.limb(b, shoulder, elbow, [handX, handY], 0.062, 0.050, jer.col, mixc(jer.col, [0, 0, 0], 0.2));
    // elbow guard
    b.circle(elbow[0], elbow[1], 0.052, jer.acc, { mat: MATL.PLASTIC, bulge: 1.2, seg: 10 });
    this.glove(b, [handX, handY], jer.acc);
  }

  limb(b, a, m, c, r1, r2, col, col2) {
    b.capsule(a[0], a[1], m[0], m[1], r1, col, { mat: MATL.CLOTH, bulge: 1.2, grad: true, edge: col2 });
    b.capsule(m[0], m[1], c[0], c[1], r2, col2, { mat: MATL.CLOTH, bulge: 1.2, grad: true, edge: col2 });
  }

  boot(b, p, col, k) {
    const dark = [0.09 * k, 0.09 * k, 0.10 * k];
    b.capsule(p[0] - 0.02, p[1] + 0.09, p[0] - 0.01, p[1] - 0.01, 0.072, dark, { mat: MATL.PLASTIC, bulge: 1.2 });
    b.poly([[p[0] - 0.07, p[1] - 0.05], [p[0] + 0.14, p[1] - 0.04], [p[0] + 0.14, p[1] + 0.02], [p[0] - 0.07, p[1] + 0.04]],
      dark, { mat: MATL.PLASTIC, n: [0, 0.7], center: true, centerCol: [0.18 * k, 0.18 * k, 0.20 * k] });
    // buckles
    for (let i = 0; i < 3; i++) {
      b.capsule(p[0] - 0.06, p[1] + 0.02 + i * 0.045, p[0] + 0.03, p[1] + 0.025 + i * 0.045, 0.012,
        [0.65 * k, 0.66 * k, 0.70 * k], { mat: MATL.METAL, caps: false });
    }
  }

  glove(b, p, col) {
    b.circle(p[0], p[1], 0.056, col, { mat: MATL.CLOTH, bulge: 1.2, seg: 10 });
    b.circle(p[0] + 0.03, p[1] - 0.01, 0.035, mixc(col, [0, 0, 0], 0.3), { mat: MATL.CLOTH, seg: 8 });
  }

  helmet(b, p, ang, hel, gog, s) {
    const R = 0.155;
    const c = Math.cos(-ang), sn = Math.sin(-ang);
    const rx = (x, y) => [p[0] + x * c - y * sn, p[1] + x * sn + y * c];
    // shell
    b.circle(p[0], p[1], R, hel.col, { mat: MATL.PAINT, bulge: 1.15, seg: 22, edge: mixc(hel.col, [0, 0, 0], 0.3) });
    // chin bar
    const cb = rx(0.12, -0.07);
    b.poly([rx(0.02, -0.14), rx(0.17, -0.10), rx(0.21, 0.01), rx(0.10, 0.02), rx(0.02, -0.04)],
      hel.col, { mat: MATL.PAINT, n: [0.5, -0.3], center: true, centerCol: mixc(hel.col, [1, 1, 1], 0.2) });
    // vents
    b.capsule(...rx(0.12, -0.08), ...rx(0.19, -0.05), 0.016, [0.07, 0.07, 0.08], { mat: MATL.FLAT, caps: false });
    // peak / visor
    b.poly([rx(0.02, 0.11), rx(0.30, 0.14), rx(0.33, 0.09), rx(0.04, 0.05)],
      hel.acc, { mat: MATL.PLASTIC, n: [0.2, 0.75], center: true, centerCol: mixc(hel.acc, [1, 1, 1], 0.25) });
    // goggle strap
    b.capsule(...rx(-0.16, 0.02), ...rx(0.08, 0.035), 0.040, gog.strap, { mat: MATL.CLOTH, caps: false });
    // goggle lens
    const g0 = rx(0.055, 0.045), g1 = rx(0.165, 0.025);
    b.capsule(g0[0], g0[1], g1[0], g1[1], 0.052, gog.lens, { mat: MATL.GLASS, bulge: 1.3 });
    b.capsule(g0[0], g0[1], g1[0], g1[1], 0.058, mixc(gog.strap, [0, 0, 0], 0.2), { mat: MATL.PLASTIC, bulge: 1.0, steps: 1, caps: false });
    b.capsule(g0[0], g0[1], g1[0], g1[1], 0.046, gog.lens, { mat: MATL.GLASS, bulge: 1.4 });
    // helmet stripe
    b.capsule(...rx(-0.10, 0.12), ...rx(0.10, 0.10), 0.022, hel.acc, { mat: MATL.PAINT, caps: false });
  }

  // --- crash ragdoll -------------------------------------------------------
  drawRagdoll(b, rd, kit, env) {
    const hel = KITS.helmet[(kit.helmet ?? 0) % KITS.helmet.length];
    const jer = KITS.jersey[(kit.jersey ?? 0) % KITS.jersey.length];
    const pan = KITS.pants[(kit.pants ?? 0) % KITS.pants.length];
    const gog = KITS.goggles[(kit.goggles ?? 0) % KITS.goggles.length];
    const I = rd.indices;
    if (!I) return;
    const P = (i) => [rd.pts[i].x, rd.pts[i].y];
    const head = P(I.head), chest = P(I.chest), pelvis = P(I.pelvis);
    const hand = P(I.hand), elbow = P(I.elbow), knee = P(I.knee), foot = P(I.foot);
    b.identity();
    // legs
    this.limb(b, pelvis, knee, foot, 0.082, 0.068, pan.col, mixc(pan.col, [0, 0, 0], 0.25));
    this.boot(b, foot, pan.col, 1);
    // torso
    const tAng = Math.atan2(chest[1] - pelvis[1], chest[0] - pelvis[0]);
    const tnx = -Math.sin(tAng), tny = Math.cos(tAng);
    b.poly([
      [pelvis[0] - tnx * 0.115, pelvis[1] - tny * 0.115],
      [chest[0] - tnx * 0.145, chest[1] - tny * 0.145],
      [chest[0] + tnx * 0.145, chest[1] + tny * 0.145],
      [pelvis[0] + tnx * 0.115, pelvis[1] + tny * 0.115],
    ], jer.col, { mat: MATL.CLOTH, center: true, centerCol: mixc(jer.col, [1, 1, 1], 0.18) });
    // arm
    this.limb(b, chest, elbow, hand, 0.062, 0.050, jer.col, mixc(jer.col, [0, 0, 0], 0.2));
    this.glove(b, hand, jer.acc);
    // head
    const hAng = Math.atan2(head[1] - chest[1], head[0] - chest[0]) - Math.PI * 0.5;
    this.helmet(b, head, -hAng, hel, gog, this.sm);
  }
}
