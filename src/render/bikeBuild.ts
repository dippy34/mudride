// Builds the bike from its spec: wheels, frame, suspension, cockpit and drivetrain. Geometry only;
// `BikeModel` owns the scene graph above it and animates the groups returned here.
//
// The look is deliberately chunky: tyres, tubes, fork and cockpit are fatter than on a real bike and
// kept to a few flat-shaded facets, so the bike still reads as a mountain bike when it is a couple of
// dozen pixels wide in the chase camera.
//
// Frame space: origin at the rear axle with the suspension topped out, +Z forward, +Y up, +X to the
// rider's left. The drivetrain is on -X and the brake rotors on +X.
import * as THREE from 'three';
import { DEG, TAU, lerp, smoothstep } from '../core/math';
import { BikeSpec } from '../sim/bikes';
import { hasRearSuspension } from '../sim/pose';
import { ART, SURF, Surf, V3, along, artU, artV, bez, cylX, liftHex, lumHex, merge, mixHex, rawGeo, rbox, revolveX, ringX, sweep, tag, tube, v } from './bikeGeo';

type Geo = THREE.BufferGeometry;

export interface FrameGeo {
  /** Chainstay length and how far the bottom bracket sits below the axles. */
  cs: number;
  bbDrop: number;
  seatAngle: number;
  stLen: number;
  /** Saddle height along the seat tube with the post down, and how far the dropper post extends. */
  saddle: number;
  dropper: number;
  htLen: number;
  /** Where the top tube meets the seat tube, as a fraction of the seat tube. */
  ttJoin: number;
  bar: number;
  rise: number;
  dual: boolean;
  /** Main pivot relative to the bottom bracket, and the shock's moving eye along the seat tube. */
  pivotY: number;
  pivotZ: number;
  eye: number;
  eyeZ: number;
  shockAt: number;
  coil: boolean;
}

export const FRAMES: Record<BikeSpec['frame'], FrameGeo> = {
  hardtail: { cs: 0.43, bbDrop: 0.055, seatAngle: 74, stLen: 0.43, saddle: 0.585, dropper: 0.105, htLen: 0.11, ttJoin: 0.9, bar: 0.8, rise: 0.025, dual: false, pivotY: 0, pivotZ: 0, eye: 0, eyeZ: 0, shockAt: 0, coil: false },
  trail: { cs: 0.435, bbDrop: 0.035, seatAngle: 76, stLen: 0.42, saddle: 0.565, dropper: 0.125, htLen: 0.115, ttJoin: 0.86, bar: 0.82, rise: 0.03, dual: false, pivotY: 0.085, pivotZ: -0.01, eye: 0.25, eyeZ: 0.045, shockAt: 0.4, coil: false },
  enduro: { cs: 0.44, bbDrop: 0.025, seatAngle: 77, stLen: 0.42, saddle: 0.55, dropper: 0.14, htLen: 0.12, ttJoin: 0.84, bar: 0.84, rise: 0.035, dual: false, pivotY: 0.1, pivotZ: -0.012, eye: 0.27, eyeZ: 0.05, shockAt: 0.42, coil: false },
  downhill: { cs: 0.445, bbDrop: 0.005, seatAngle: 73, stLen: 0.4, saddle: 0.53, dropper: 0, htLen: 0.11, ttJoin: 0.82, bar: 0.84, rise: 0.03, dual: true, pivotY: 0.13, pivotZ: -0.02, eye: 0.3, eyeZ: 0.06, shockAt: 0.45, coil: true },
  jumper: { cs: 0.385, bbDrop: -0.015, seatAngle: 71, stLen: 0.31, saddle: 0.4, dropper: 0, htLen: 0.11, ttJoin: 0.92, bar: 0.77, rise: 0.07, dual: false, pivotY: 0, pivotZ: 0, eye: 0, eyeZ: 0, shockAt: 0, coil: false },
};

/** Darkest tone used on the bike: dark grey rather than black, so parts keep their shape in shade. */
const DARK = 0x2a2d33;
const DARKER = 0x23262b;
const ALLOY = 0xc9ccd0;
const RUBBER = 0x2c2c2b;

/** The details that tell one bike from another at a glance. */
export interface BikeStyle {
  paint: number;
  accent: number;
  tyreW: number;
  tanWall: boolean;
  rimDepth: number;
  rimColor: number;
  rimSurf: Surf;
  rimDecal: number;
  spoke: number;
  hub: number;
  hubSurf: Surf;
  rotor: number;
  bottle: boolean;
  mudguard: boolean;
  guide: boolean;
  piggy: boolean;
  frameSurf: Surf;
  swing: number;
  swingSurf: Surf;
  lowers: number;
  stanchion: number;
  decal: number;
  hardware: number;
  pedal: number;
  pedalSurf: Surf;
}

export function styleOf(sp: BikeSpec): BikeStyle {
  const dark = lumHex(sp.paint) < 0.14;
  const paint = liftHex(sp.paint, 0.17);
  const accent = liftHex(sp.accent, 0.17);
  const accentDark = lumHex(sp.accent) < 0.2;
  const frameSurf: Surf = dark ? SURF.satin : SURF.paint;
  const st: BikeStyle = {
    paint,
    accent,
    tyreW: 0.05,
    tanWall: false,
    rimDepth: 0.046,
    rimColor: DARK,
    rimSurf: SURF.black,
    rimDecal: accentDark ? 0xe9e6dc : accent,
    spoke: ALLOY,
    hub: DARK,
    hubSurf: SURF.black,
    rotor: 0.105,
    bottle: false,
    mudguard: false,
    guide: false,
    piggy: false,
    frameSurf,
    swing: paint,
    swingSurf: frameSurf,
    lowers: DARK,
    stanchion: 0xd6d8da,
    decal: accent,
    hardware: accentDark ? 0x9a9da3 : accent,
    pedal: DARK,
    pedalSurf: SURF.black,
  };
  switch (sp.frame) {
    case 'hardtail':
      st.tyreW = 0.046;
      st.tanWall = true;
      st.rotor = 0.095;
      st.bottle = true;
      st.rimDecal = 0xe9e6dc;
      st.pedal = 0xe9e6dc;
      st.pedalSurf = SURF.plastic;
      break;
    case 'trail':
      st.pedal = accent;
      st.pedalSurf = SURF.ano;
      break;
    case 'jumper':
      st.tyreW = 0.044;
      st.tanWall = true;
      st.rimColor = accent;
      st.rimSurf = SURF.ano;
      st.rimDecal = paint;
      st.rotor = 0.09;
      st.pedal = accent;
      st.pedalSurf = SURF.ano;
      break;
    case 'enduro':
      st.tyreW = 0.053;
      st.rotor = 0.11;
      st.mudguard = true;
      st.guide = true;
      st.piggy = true;
      st.swing = accent;
      st.swingSurf = SURF.accent;
      st.stanchion = 0xb08a2e;
      st.pedal = accent;
      st.pedalSurf = SURF.ano;
      break;
    case 'downhill':
      st.tyreW = 0.056;
      st.rotor = 0.115;
      st.mudguard = true;
      st.guide = true;
      st.hub = accent;
      st.hubSurf = SURF.ano;
      st.stanchion = 0x4a4d55;
      st.pedal = accent;
      st.pedalSurf = SURF.ano;
      break;
  }
  if (sp.id === 'halo') {
    // The flagship: stealth frame, deep rims and anodised hardware.
    st.rimDepth = 0.066;
    st.spoke = 0x3a3d44;
    st.hub = accent;
    st.hubSurf = SURF.ano;
    st.swing = paint;
    st.swingSurf = frameSurf;
    st.mudguard = false;
    st.stanchion = 0x4a4d55;
  }
  return st;
}

export interface WheelRig {
  root: THREE.Group;
  spin: THREE.Group;
  /**
   * Knobs, spokes and rim decals, turning with the wheel. At speed it is swapped for `fast`, which
   * has the tread smeared into ridges and does not turn, so nothing strobes against the frame rate.
   */
  detail: THREE.Mesh;
  fast: THREE.Mesh;
  blur: THREE.Mesh;
  blurMat: THREE.Material;
}

export interface BikeRig {
  fg: FrameGeo;
  style: BikeStyle;
  fullSus: boolean;
  /** Everything fixed to the front triangle, in frame space. */
  inner: THREE.Group;
  seat: THREE.Group;
  swing: THREE.Group;
  steer: THREE.Group;
  front: THREE.Group;
  lowers: THREE.Group;
  cranks: THREE.Group;
  pedals: THREE.Group[];
  wheels: WheelRig[];
  chain: THREE.Mesh[];
  shockBody: THREE.Group | null;
  shockShaft: THREE.Group | null;
  spring: THREE.Mesh | null;
  /** Length the coil spring was modelled at. */
  springLen: number;
  gripL: THREE.Object3D;
  gripR: THREE.Object3D;
  pedalL: THREE.Object3D;
  pedalR: THREE.Object3D;
  saddleM: THREE.Object3D;
  lampM: THREE.Object3D;
  // Frame-space reference points.
  us: V3;
  sd: V3;
  crown: V3;
  bb: V3;
  pivot: V3;
  eye0: V3;
  shockMount: V3;
  headAngle: number;
  /** Half the distance between the grip centres, and between the pedal centres. */
  gripHalf: number;
  pedalHalf: number;
  /** Chain line (x) and the radii the chain wraps at the front and the back. */
  chainX: number;
  ringR: number;
  cogR: number;
}

export interface BikeMats {
  /** The shared flat-shaded bike/rider material (or the ghost material). */
  main: THREE.Material;
  /** Makes the transparent disc that stands in for fast-spinning spokes. */
  blur: () => THREE.Material;
  lamp: THREE.Material | null;
}

function put(parent: THREE.Object3D, geos: Geo[], mat: THREE.Material): THREE.Mesh | null {
  if (!geos.length) return null;
  const m = new THREE.Mesh(merge(geos), mat);
  parent.add(m);
  return m;
}

// ----------------------------------------------------------------------------------------------------
// Wheel
// ----------------------------------------------------------------------------------------------------

/** `half` is half the spacing of the dropouts the wheel sits in. */
function buildWheel(sp: BikeSpec, st: BikeStyle, rear: boolean, mats: BikeMats, half: number): WheelRig {
  const R = sp.wheelRadius;
  const tw = st.tyreW;
  const th = tw * 0.9;
  const kh = 0.011;
  const cy = R - kh - th;
  const Rb = cy - th * 0.75;
  const rw = tw * 0.66;
  const COLS = 32;
  const root = new THREE.Group();
  const spin = new THREE.Group();
  root.add(spin);

  // Tyre carcass cross-section, bead to bead over the crown: a squared-off, fat profile. `grow`
  // pushes the tread out to knob height for the smooth version used at speed.
  const carcass = (grow: number): [number, number][] => [
    [-rw, Rb],
    [-tw * 0.88, cy - th * 0.42],
    [-tw - grow * 0.4, cy + th * 0.12],
    [-tw * 0.8 - grow * 0.7, cy + th * 0.72 + grow * 0.7],
    [-tw * 0.38, cy + th + grow],
    [tw * 0.38, cy + th + grow],
    [tw * 0.8 + grow * 0.7, cy + th * 0.72 + grow * 0.7],
    [tw + grow * 0.4, cy + th * 0.12],
    [tw * 0.88, cy - th * 0.42],
    [rw, Rb],
  ];
  const wall = st.tanWall ? 0xb8925c : RUBBER;
  const detail: Geo[] = [];
  const fast: Geo[] = [];
  const pd = carcass(0);
  detail.push(tag(revolveX(pd, COLS, 0, TAU, 0, 2), wall, SURF.rubber));
  detail.push(tag(revolveX(pd, COLS, 0, TAU, 2, 7), RUBBER, SURF.rubber));
  detail.push(tag(revolveX(pd, COLS, 0, TAU, 7, 9), wall, SURF.rubber));
  // At speed the knobs smear into three ridges with a groove either side of the crown.
  const top = cy + th;
  const pf: [number, number][] = [
    [-rw, Rb],
    [-tw * 0.88, cy - th * 0.42],
    [-tw, cy + th * 0.12],
    [-tw * 0.9, cy + th * 0.6],
    [-tw * 0.92, cy + th * 0.72 + kh * 0.7],
    [-tw * 0.52, top - th * 0.06 + kh],
    [-tw * 0.47, top - 0.001],
    [-tw * 0.37, top],
    [-tw * 0.33, top + kh],
    [tw * 0.33, top + kh],
    [tw * 0.37, top],
    [tw * 0.47, top - 0.001],
    [tw * 0.52, top - th * 0.06 + kh],
    [tw * 0.92, cy + th * 0.72 + kh * 0.7],
    [tw * 0.9, cy + th * 0.6],
    [tw, cy + th * 0.12],
    [tw * 0.88, cy - th * 0.42],
    [rw, Rb],
  ];
  fast.push(tag(revolveX(pf, COLS, 0, TAU, 0, 2), wall, SURF.rubber));
  fast.push(tag(revolveX(pf, COLS, 0, TAU, 2, 15), 0x34332f, SURF.rubber));
  fast.push(tag(revolveX(pf, COLS, 0, TAU, 15, 17), wall, SURF.rubber));

  // Block knobs: a pair on the crown alternating with a bigger one on each shoulder.
  const kp: number[] = [];
  const ki: number[] = [];
  const CORNERS = [
    [-1, -1],
    [1, -1],
    [1, 1],
    [-1, 1],
  ];
  /** One knob at angle theta: base centre (x0, r0), lateral direction (tx, tr), half sizes and height. */
  const knob = (theta: number, x0: number, r0: number, tx: number, tr: number, hw: number, hl: number, h: number): void => {
    const base = kp.length / 3;
    const nx = -tr;
    const nr = tx;
    for (let lvl = 0; lvl < 2; lvl++) {
      const k = lvl ? 0.74 : 1;
      const lift = lvl ? h : -0.002;
      for (const [sa, sb] of CORNERS) {
        const x = x0 + sa * hw * k * tx + nx * lift;
        const r = r0 + sa * hw * k * tr + nr * lift;
        const a = theta + (sb * hl * k) / r;
        kp.push(x, r * Math.sin(a), r * Math.cos(a));
      }
    }
    ki.push(base + 4, base + 5, base + 6, base + 4, base + 6, base + 7);
    for (let e = 0; e < 4; e++) {
      const a = base + e;
      const b = base + ((e + 1) % 4);
      ki.push(a, b, b + 4, a, b + 4, a + 4);
    }
  };
  const nk = Math.round((TAU * R) / 0.105);
  // Shoulder facet runs from the crown edge down to the shoulder point.
  const sdx = tw * 0.42;
  const sdr = -th * 0.28;
  const sl = Math.hypot(sdx, sdr);
  for (let i = 0; i < nk; i++) {
    const a = (i / nk) * TAU;
    const step2 = (0.5 / nk) * TAU;
    knob(a, -tw * 0.19, cy + th, 1, 0, tw * 0.15, 0.021, kh);
    knob(a, tw * 0.19, cy + th, 1, 0, tw * 0.15, 0.021, kh);
    knob(a + step2, tw * 0.6, cy + th * 0.85, sdx / sl, sdr / sl, tw * 0.2, 0.024, kh);
    knob(a + step2, -tw * 0.6, cy + th * 0.85, sdx / sl, -sdr / sl, tw * 0.2, 0.024, kh);
  }
  detail.push(tag(rawGeo(kp, ki), 0x383734, SURF.rubber));

  // Deep rim: visible walls and the face towards the hub, with bold colour blocks.
  const d = st.rimDepth;
  const rimP: [number, number][] = [
    [rw, Rb + 0.004],
    [rw, Rb - d * 0.35],
    [rw * 0.42, Rb - d],
    [-rw * 0.42, Rb - d],
    [-rw, Rb - d * 0.35],
    [-rw, Rb + 0.004],
  ];
  const step = TAU / COLS;
  const arc = (i0: number, i1: number, hex: number, surf: Surf): void => {
    detail.push(tag(revolveX(rimP, i1 - i0, i0 * step, i1 * step), hex, surf));
  };
  // 32 columns: four repeats of three decal columns and five plain ones.
  for (let k = 0; k < 4; k++) {
    arc(k * 8, k * 8 + 3, st.rimDecal, SURF.accent);
    arc(k * 8 + 3, k * 8 + 8, st.rimColor, st.rimSurf);
  }
  fast.push(tag(revolveX(rimP, COLS), mixHex(st.rimColor, st.rimDecal, 0.375), st.rimSurf));

  // Spokes (detail only; the blur disc replaces them at speed).
  const rimIn = Rb - d + 0.002;
  const fl = rear ? 0.042 : 0.038;
  const fx = half * 0.44;
  for (let i = 0; i < 20; i++) {
    const side = i % 2 === 0 ? 1 : -1;
    const ang = (i / 20) * TAU;
    const lace = (Math.floor(i / 2) % 2 === 0 ? 1 : -1) * 0.7;
    const a = v(side * fx, Math.sin(ang + lace) * fl, Math.cos(ang + lace) * fl);
    const b = v(0, Math.sin(ang) * rimIn, Math.cos(ang) * rimIn);
    detail.push(tag(tube(a, b, 0.0034, 0.0034, 4, 1, true), st.spoke, SURF.steel));
  }

  // Hub, rotor and cassette go into both versions.
  const core = (): Geo[] => {
    const c: Geo[] = [];
    const hubR = rear ? 0.032 : 0.029;
    const hubW = 2 * half - 0.02;
    c.push(tag(cylX(hubR, hubR, hubW * 0.8, 0, 0, 0, 8), st.hub, st.hubSurf));
    c.push(tag(cylX(fl + 0.006, fl + 0.006, 0.008, fx, 0, 0, 10), st.hub, st.hubSurf));
    c.push(tag(cylX(fl + 0.006, fl + 0.006, 0.008, -fx, 0, 0, 10), st.hub, st.hubSurf));
    c.push(tag(cylX(0.014, 0.014, hubW + 0.01, 0, 0, 0, 6), DARK, SURF.black));
    const xr = half - 0.03;
    const rr = st.rotor;
    c.push(tag(ringX(rr - 0.03, rr, 20, xr + 0.002), ALLOY, SURF.steel));
    c.push(tag(ringX(rr - 0.03, rr, 20, xr - 0.002, true), ALLOY, SURF.steel));
    for (let i = 0; i < 5; i++) {
      const g = new THREE.BoxGeometry(0.004, rr - 0.05, 0.016);
      g.rotateX(0.35);
      g.translate(xr, (rr + 0.004) / 2, 0);
      g.rotateX((i / 5) * TAU);
      c.push(tag(g, ALLOY, SURF.steel));
    }
    c.push(tag(cylX(0.036, 0.036, 0.008, xr, 0, 0, 10), DARK, SURF.black));
    if (rear) {
      if (sp.frame === 'jumper') c.push(tag(cylX(0.042, 0.042, 0.007, -(half - 0.03), 0, 0, 12), 0xa3a6ab, SURF.steel));
      else for (let i = 0; i < 4; i++) c.push(tag(cylX(lerp(0.1, 0.042, i / 3), lerp(0.1, 0.042, i / 3), 0.006, -(half - 0.05) - i * 0.009, 0, 0, 14), 0x9a9da2, SURF.steel));
    }
    return c;
  };
  const detailMesh = new THREE.Mesh(merge([...detail, ...core()]), mats.main);
  const fastMesh = new THREE.Mesh(merge([...fast, ...core()]), mats.main);
  fastMesh.visible = false;
  spin.add(detailMesh);
  root.add(fastMesh);

  const bgeo = new THREE.RingGeometry(0.04, rimIn, 32);
  bgeo.rotateY(Math.PI / 2);
  const blurMat = mats.blur();
  const blur = new THREE.Mesh(bgeo, blurMat);
  blur.userData.noShadow = true;
  blur.visible = false;
  root.add(blur);
  return { root, spin, detail: detailMesh, fast: fastMesh, blur, blurMat };
}

// ----------------------------------------------------------------------------------------------------
// Whole bike
// ----------------------------------------------------------------------------------------------------

export function buildBike(sp: BikeSpec, mats: BikeMats): BikeRig {
  const f = FRAMES[sp.frame];
  const st = styleOf(sp);
  const mat = mats.main;
  const fullSus = hasRearSuspension(sp.travelRear);
  const L = sp.wheelbase;
  const HA = sp.headAngle * DEG;
  const us = v(0, Math.sin(HA), -Math.cos(HA));
  const nf = v(0, Math.cos(HA), Math.sin(HA));
  const a2c = 0.41 + sp.travelFront;
  const p0 = v(0, 0, L).addScaledVector(nf, -0.044);
  const crown = p0.clone().addScaledVector(us, a2c);
  const htBot = crown.clone().addScaledVector(us, 0.014);
  const htTop = crown.clone().addScaledVector(us, 0.014 + f.htLen);
  const bb = v(0, -f.bbDrop, f.cs);
  const SA = f.seatAngle * DEG;
  const sd = v(0, Math.sin(SA), -Math.cos(SA));
  const stTop = bb.clone().addScaledVector(sd, f.stLen);
  const saddle = bb.clone().addScaledVector(sd, f.saddle);
  const fs = st.frameSurf;
  const paint = st.paint;
  /** Half the rear dropout spacing (the fat tyre sets it), and where the chain runs. */
  const DROP = st.tyreW + 0.046;
  const chainX = -(DROP - 0.03);
  const ringR = 0.08;
  const cogR = sp.frame === 'jumper' ? 0.04 : 0.062;

  const inner = new THREE.Group();
  const seat = new THREE.Group();
  const swing = new THREE.Group();
  const steer = new THREE.Group();
  const front = new THREE.Group();
  const lowers = new THREE.Group();
  const cranks = new THREE.Group();
  const pedals: THREE.Group[] = [];
  const wheels: WheelRig[] = [];
  const chain: THREE.Mesh[] = [];
  const gripL = new THREE.Object3D();
  const gripR = new THREE.Object3D();
  const pedalL = new THREE.Object3D();
  const pedalR = new THREE.Object3D();
  const saddleM = new THREE.Object3D();
  const lampM = new THREE.Object3D();
  const pivot = bb.clone();
  const eye0 = new THREE.Vector3();
  const shockMount = new THREE.Vector3();
  let shockBody: THREE.Group | null = null;
  let shockShaft: THREE.Group | null = null;
  let spring: THREE.Mesh | null = null;
  let springLen = 0.1;

  const P: Geo[] = [];
  const add = (g: Geo, hex: number, surf: Surf): void => {
    P.push(tag(g, hex, surf));
  };

  // --- Front triangle -----------------------------------------------------------------------------
  // Tapered head tube, fat at the lower bearing.
  add(sweep([htBot.clone().addScaledVector(us, -0.018), htBot.clone().addScaledVector(us, 0.03), htTop.clone().addScaledVector(us, 0.014)], [0.053, 0.05, 0.044], [0.053, 0.05, 0.044], { seg: 8 }), paint, fs);
  const dtA = htBot.clone().addScaledVector(us, 0.03).addScaledVector(nf, -0.032);
  add(sweep(along(dtA, bb, [0, 0.12, 0.34, 0.72, 1]), [0.042, 0.045, 0.046, 0.048, 0.05], [0.066, 0.056, 0.05, 0.052, 0.056], { seg: 8, power: 2.6 }), paint, fs);
  const ttA = htTop.clone().addScaledVector(us, -0.034).addScaledVector(nf, -0.032);
  const ttB = bb.clone().addScaledVector(sd, f.stLen * f.ttJoin);
  const ttC = ttA.clone().lerp(ttB, 0.5);
  ttC.y -= 0.03;
  add(sweep(bez(ttA, ttC, ttB, 4), [0.038, 0.036, 0.034, 0.032, 0.03], [0.05, 0.04, 0.034, 0.032, 0.03], { seg: 8, power: 2.5 }), paint, fs);
  add(sweep([bb, stTop], [0.032, 0.029], [0.032, 0.029], { seg: 8 }), paint, fs);
  add(sweep([ttB.clone().lerp(ttA, 0.22), stTop.clone().addScaledVector(sd, -0.03)], 0.018, 0.021, { seg: 6, power: 2.5 }), paint, fs);
  add(cylX(0.05, 0.05, 0.11, 0, bb.y, bb.z, 10), paint, fs);
  add(cylX(0.034, 0.034, 0.13, 0, bb.y, bb.z, 8), DARK, SURF.black);
  // Colour panel on the down tube, a hair proud of the paint.
  add(sweep(along(dtA, bb, [0.3, 0.5, 0.72]), [0.0472, 0.0482, 0.0492], 0.022, { seg: 8, power: 8 }), st.decal, SURF.accent);
  // Seat clamp and the fixed part of the post.
  add(tube(stTop.clone().addScaledVector(sd, -0.018), stTop.clone().addScaledVector(sd, 0.009), 0.034, 0.034, 8), st.hardware, SURF.ano);
  if (f.dropper > 0) add(tube(stTop, stTop.clone().addScaledVector(sd, 0.045), 0.023, 0.023, 8), DARK, SURF.black);
  const dtDir = dtA.clone().sub(bb);
  const dtN = v(0, dtDir.z, -dtDir.y).normalize();
  if (dtN.y < 0) dtN.multiplyScalar(-1);
  if (st.bottle) {
    const u = dtDir.clone().normalize();
    const b0 = bb.clone().addScaledVector(u, 0.22).addScaledVector(dtN, 0.09);
    add(sweep(along(b0, b0.clone().addScaledVector(u, 0.2), [0, 0.06, 0.62, 0.78, 0.9, 1]), [0.03, 0.035, 0.035, 0.028, 0.018, 0.016], [0.03, 0.035, 0.035, 0.028, 0.018, 0.016], { seg: 8 }), 0xe6e3d8, SURF.plastic);
    add(tube(b0.clone().addScaledVector(u, 0.2), b0.clone().addScaledVector(u, 0.224), 0.014, 0.012, 6), st.hardware, SURF.plastic);
  }

  // --- Seat post and saddle (slides along the seat tube on dropper bikes) -----------------------------
  {
    const S: Geo[] = [];
    S.push(tag(tube(stTop.clone().addScaledVector(sd, -(f.dropper + 0.03)), saddle.clone().addScaledVector(sd, -0.03), 0.019, 0.019, 8), 0x3a3d44, SURF.black));
    S.push(tag(rbox(0.04, 0.026, 0.06, 0.009, 0, saddle.y - 0.032, saddle.z + 0.004), DARK, SURF.black));
    const sg = new THREE.SphereGeometry(1, 10, 6);
    const pa = sg.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < pa.count; i++) {
      const z = pa.getZ(i);
      const y = pa.getY(i);
      pa.setX(i, pa.getX(i) * lerp(1, 0.3, smoothstep(-0.25, 1, z)));
      pa.setY(i, y > 0 ? y * 0.5 : y);
    }
    sg.scale(0.084, 0.03, 0.152);
    sg.rotateX(sp.frame === 'jumper' ? -0.3 : -0.04);
    sg.translate(0, saddle.y, saddle.z + 0.012);
    S.push(tag(sg, DARK, SURF.plastic));
    put(seat, S, mat);
    saddleM.position.copy(saddle);
    seat.add(saddleM);
    inner.add(seat);
  }

  // --- Rear end ------------------------------------------------------------------------------------
  const rearWheel = buildWheel(sp, st, true, mats, DROP);
  const rr = st.rotor;
  /** Half the width of the rear end where it passes the tyre. */
  const WIDE = st.tyreW + 0.024;
  const rearBits = (out: Geo[], ax: V3): void => {
    // Dropouts, axle, brake caliper and derailleur, around the rear axle `ax`.
    for (const s of [1, -1]) out.push(tag(rbox(0.014, 0.064, 0.058, 0.006, s * DROP, ax.y + 0.004, ax.z), DARK, SURF.black));
    out.push(tag(cylX(0.009, 0.009, 2 * DROP + 0.03, 0, ax.y, ax.z, 6), DARK, SURF.black));
    out.push(tag(rbox(0.032, 0.062, 0.04, 0.009, DROP - 0.024, ax.y + rr * 0.72, ax.z + rr * 0.6), DARKER, SURF.black));
    if (sp.frame === 'jumper') return;
    out.push(tag(rbox(0.028, 0.042, 0.054, 0.009, -DROP, ax.y - 0.034, ax.z + 0.008), DARKER, SURF.black));
    out.push(tag(sweep([v(chainX - 0.014, ax.y - 0.05, ax.z + 0.014), v(chainX - 0.012, ax.y - 0.128, ax.z + 0.05)], 0.005, 0.017, { seg: 6, power: 3 }), DARK, SURF.black));
    out.push(tag(cylX(0.026, 0.026, 0.011, chainX - 0.004, ax.y - 0.066, ax.z + 0.02, 8), 0x3a3d44, SURF.plastic));
    out.push(tag(cylX(0.026, 0.026, 0.011, chainX - 0.004, ax.y - 0.132, ax.z + 0.052, 8), 0x3a3d44, SURF.plastic));
  };
  if (fullSus) {
    const pm = pivot.copy(bb).add(v(0, f.pivotY, f.pivotZ));
    const ax = v(0, 0, 0).sub(pm);
    const e0 = eye0.copy(bb).addScaledVector(sd, f.eye).add(v(0, 0, f.eyeZ));
    const e = e0.clone().sub(pm);
    const W: Geo[] = [];
    for (const s of [1, -1]) {
      // Chainstay, seatstay and the upright that drives the shock: one rigid triangle per side.
      W.push(tag(sweep(bez(v(s * WIDE, 0, 0), v(s * (DROP - 0.004), ax.y * 0.45, ax.z * 0.5), v(s * DROP, ax.y, ax.z + 0.014), 4), 0.012, [0.031, 0.029, 0.026, 0.023, 0.021], { seg: 6, power: 2.6 }), st.swing, st.swingSurf));
      W.push(tag(sweep(bez(v(s * DROP, ax.y + 0.018, ax.z + 0.004), v(s * (DROP - 0.004), (ax.y + e.y) * 0.5 + 0.014, (ax.z + e.z) * 0.5), v(s * WIDE, e.y, e.z), 4), 0.012, 0.019, { seg: 6 }), st.swing, st.swingSurf));
      W.push(tag(sweep([v(s * WIDE, e.y + 0.01, e.z), v(s * WIDE, -0.008, 0)], 0.012, 0.024, { seg: 6, power: 2.6 }), st.swing, st.swingSurf));
    }
    W.push(tag(cylX(0.015, 0.015, 2 * WIDE + 0.02, 0, e.y, e.z, 8), st.hardware, SURF.ano));
    rearBits(W, ax);
    swing.position.copy(pm);
    put(swing, W, mat);
    rearWheel.root.position.copy(ax);
    swing.add(rearWheel.root);
    inner.add(swing);
    add(cylX(0.03, 0.03, 2 * WIDE + 0.03, 0, pm.y, pm.z, 10), st.hardware, SURF.ano);

    // Shock: body on the down tube, shaft on the swingarm.
    const sm = shockMount.copy(bb).addScaledVector(dtDir, f.shockAt).addScaledVector(dtN, 0.062);
    const len0 = sm.distanceTo(e0);
    add(rbox(0.044, 0.06, 0.044, 0.011, 0, sm.y - dtN.y * 0.026, sm.z - dtN.z * 0.026), paint, fs);
    const bodyLen = len0 * 0.52;
    const br = f.coil ? 0.02 : 0.031;
    shockBody = new THREE.Group();
    const B: Geo[] = [tag(tube(v(0, 0, 0), v(0, bodyLen, 0), br, br, 8), 0x3a3d44, SURF.black), tag(cylX(0.016, 0.016, 0.05, 0, 0, 0, 6), DARK, SURF.black)];
    if (f.coil) B.push(tag(tube(v(0, 0.026, 0), v(0, 0.038, 0), 0.041, 0.041, 10), DARK, SURF.black));
    else B.push(tag(tube(v(0, bodyLen * 0.4, 0), v(0, bodyLen * 0.66, 0), br + 0.001, br + 0.001, 8, 1, true), st.decal, SURF.accent));
    if (st.piggy || f.coil) B.push(tag(tube(v(0, 0.006, 0.05), v(0, 0.1, 0.05), 0.02, 0.02, 8), 0x3a3d44, SURF.black), tag(rbox(0.03, 0.026, 0.06, 0.008, 0, 0.014, 0.026), DARK, SURF.black));
    put(shockBody, B, mat);
    shockShaft = new THREE.Group();
    const Sh: Geo[] = [tag(tube(v(0, 0, 0), v(0, len0 * 0.62, 0), 0.011, 0.011, 6), ALLOY, SURF.stanchion), tag(cylX(0.016, 0.016, 0.05, 0, 0, 0, 6), DARK, SURF.black)];
    if (f.coil) Sh.push(tag(tube(v(0, 0.008, 0), v(0, 0.02, 0), 0.041, 0.041, 10), DARK, SURF.black));
    put(shockShaft, Sh, mat);
    inner.add(shockBody, shockShaft);
    if (f.coil) {
      // Modelled at rest length so the wire keeps its section; scaled a little as it compresses.
      springLen = len0 - 0.058;
      const turns = 5;
      const pts: V3[] = [];
      for (let i = 0; i <= 60; i++) {
        const u = i / 60;
        pts.push(v(Math.cos(u * turns * TAU) * 0.034, u * springLen, Math.sin(u * turns * TAU) * 0.034));
      }
      const sgeo = new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 60, 0.007, 5, false);
      spring = new THREE.Mesh(tag(sgeo, st.decal, SURF.accent), mat);
      inner.add(spring);
    }
  } else {
    for (const s of [1, -1]) {
      add(sweep(bez(v(s * 0.05, bb.y - 0.004, bb.z - 0.02), v(s * (DROP + 0.012), bb.y * 0.6, bb.z * 0.62), v(s * DROP, 0, 0.014), 4), 0.012, [0.027, 0.024, 0.022, 0.02, 0.019], { seg: 6, power: 2.6 }), paint, fs);
      add(sweep(bez(v(s * 0.03, ttB.y - 0.014, ttB.z - 0.016), v(s * (DROP + 0.012), ttB.y * 0.5, ttB.z * 0.62), v(s * DROP, 0.018, 0.006), 4), 0.0115, 0.017, { seg: 6 }), paint, fs);
    }
    rearBits(P, v(0, 0, 0));
    inner.add(rearWheel.root);
  }
  wheels.push(rearWheel);

  // --- Drivetrain ----------------------------------------------------------------------------------
  /** The cranks clear the fat rear end; the pedals sit outboard of them. */
  const CRANK = WIDE + 0.024;
  const PEDAL = WIDE + 0.094;
  {
    const C: Geo[] = [];
    for (const s of [1, -1]) {
      const a = v(s * CRANK, 0, 0);
      const b = v(s * (CRANK + 0.008), 0, s * -0.17);
      C.push(tag(sweep(along(a, b, [0, 0.15, 0.85, 1]), [0.011, 0.01, 0.009, 0.01], [0.025, 0.02, 0.016, 0.018], { seg: 6, power: 3 }), 0x33363c, SURF.black));
      C.push(tag(cylX(0.017, 0.017, 0.022, s * (CRANK + 0.008), 0, s * -0.17, 8), 0x33363c, SURF.black));
    }
    C.push(tag(cylX(0.015, 0.015, 2 * CRANK + 0.016, 0, 0, 0, 6), DARK, SURF.black));
    C.push(tag(cylX(0.027, 0.027, 0.014, -(CRANK + 0.008), 0, 0, 8), st.hardware, SURF.ano));
    // Chainring with a four-arm spider.
    C.push(tag(ringX(0.05, ringR, 16, chainX + 0.003), 0x3a3d44, SURF.black));
    C.push(tag(ringX(0.05, ringR, 16, chainX - 0.003, true), 0x3a3d44, SURF.black));
    for (let i = 0; i < 4; i++) {
      const g = new THREE.BoxGeometry(0.007, 0.05, 0.018);
      g.translate(chainX, 0.03, 0);
      g.rotateX((i / 4) * TAU + 0.6);
      C.push(tag(g, 0x3a3d44, SURF.black));
    }
    put(cranks, C, mat);
    for (const s of [1, -1]) {
      const pg = new THREE.Group();
      pg.position.set(s * PEDAL, 0, s * -0.17);
      put(pg, [tag(rbox(0.112, 0.022, 0.108, 0.006), st.pedal, st.pedalSurf), tag(cylX(0.008, 0.008, 0.07, -s * 0.05, 0, 0, 6), 0xa3a6ab, SURF.steel)], mat);
      cranks.add(pg);
      pedals.push(pg);
      pg.add(s > 0 ? pedalL : pedalR);
    }
    cranks.position.copy(bb);
    inner.add(cranks);
    if (st.guide) {
      add(rbox(0.024, 0.028, 0.054, 0.007, chainX, bb.y + ringR + 0.012, bb.z + 0.004), DARKER, SURF.plastic);
      add(rbox(0.02, 0.02, 0.11, 0.007, chainX, bb.y - ringR - 0.008, bb.z + 0.012), DARKER, SURF.plastic);
    }
    for (let i = 0; i < 2; i++) {
      const cg = new THREE.BoxGeometry(0.008, 1, 0.012);
      cg.translate(0, 0.5, 0);
      const c = new THREE.Mesh(tag(cg, 0x6a6d73, SURF.steel), mat);
      inner.add(c);
      chain.push(c);
    }
  }

  // --- Fork, cockpit and front wheel ---------------------------------------------------------------
  const hw = f.bar / 2;
  const GRIP = hw - 0.07;
  {
    steer.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(v(1, 0, 0), us, nf));
    steer.position.copy(crown);
    steer.add(front);
    inner.add(steer);
    const sx = st.tyreW + (f.dual ? 0.058 : 0.054);
    const sr = f.dual ? 0.03 : 0.0275;
    const yTop = f.htLen + 0.03;
    const barC = v(0, yTop + 0.036, 0.05);
    const U: Geo[] = [];
    const blk = (g: Geo, hex = DARK): void => {
      U.push(tag(g, hex, SURF.black));
    };
    // Crown(s), headset cap and a short, blocky stem.
    blk(rbox(2 * sx + 0.07, 0.044, 0.07, 0.016, 0, -0.008, 0));
    blk(tube(v(0, -0.034, 0), v(0, 0.016, 0), 0.046, 0.042, 8));
    if (f.dual) blk(rbox(2 * sx + 0.07, 0.03, 0.07, 0.012, 0, yTop + 0.012, 0));
    blk(tube(v(0, yTop - 0.012, 0), v(0, yTop + 0.006, 0), 0.03, 0.027, 8));
    blk(tube(v(0, yTop + 0.004, 0), v(0, barC.y + 0.026, 0), 0.025, 0.025, 8), DARKER);
    blk(rbox(0.056, 0.046, 0.07, 0.013, 0, barC.y, 0.03), DARKER);
    blk(cylX(0.028, 0.028, 0.062, 0, barC.y, barC.z, 8), DARKER);
    U.push(tag(tube(v(0, barC.y + 0.026, 0), v(0, barC.y + 0.032, 0), 0.02, 0.016, 8), st.hardware, SURF.ano));
    for (const s of [1, -1]) U.push(tag(tube(v(s * sx, f.dual ? yTop + 0.026 : -0.004, 0), v(s * sx, -(sp.travelFront + 0.15), 0), sr, sr, 8), st.stanchion, SURF.stanchion));
    // Wide riser bar: fat at the clamp, swept back and up to the grips.
    const curve = new THREE.CatmullRomCurve3(
      [v(-hw, f.rise + 0.012, -0.034), v(-hw * 0.62, f.rise + 0.004, -0.009), v(-0.12, f.rise, 0), v(-0.05, 0, 0), v(0.05, 0, 0), v(0.12, f.rise, 0), v(hw * 0.62, f.rise + 0.004, -0.009), v(hw, f.rise + 0.012, -0.034)].map((p) => p.add(barC)),
      false,
      'catmullrom',
      0.35,
    );
    const bp = curve.getSpacedPoints(18);
    const br = bp.map((p) => 0.0145 + 0.0055 * (1 - smoothstep(0.03, 0.13, Math.abs(p.x))));
    U.push(tag(sweep(bp, br, br, { seg: 6, hint: v(0, 1, 0) }), 0x3a3d44, SURF.black));
    const gy = barC.y + f.rise + 0.011;
    const gz = barC.z - 0.03;
    for (const s of [1, -1]) {
      U.push(tag(cylX(0.021, 0.021, 0.136, s * GRIP, gy, gz, 8), 0x303236, SURF.rubber));
      U.push(tag(cylX(0.0245, 0.0245, 0.014, s * (GRIP - 0.075), gy - 0.001, gz + 0.003, 8), st.hardware, SURF.ano));
      U.push(tag(cylX(0.023, 0.023, 0.008, s * (GRIP + 0.07), gy + 0.001, gz - 0.002, 8), st.hardware, SURF.ano));
      // Brake lever: clamp, blade and a hose that tucks in behind the number plate.
      blk(rbox(0.028, 0.03, 0.042, 0.008, s * (GRIP - 0.1), gy - 0.004, gz + 0.024));
      blk(sweep([v(s * (GRIP - 0.1), gy - 0.008, gz + 0.048), v(s * (GRIP - 0.06), gy - 0.016, gz + 0.07), v(s * (GRIP - 0.005), gy - 0.02, gz + 0.068), v(s * (GRIP + 0.025), gy - 0.02, gz + 0.076)], 0.0045, 0.008, { seg: 4, hint: v(0, 0, 1) }));
      U.push(tag(sweep(bez(v(s * (GRIP - 0.1), gy - 0.004, gz + 0.044), v(s * 0.2, gy + 0.034, 0.11), v(s * 0.034, yTop - 0.02, 0.056), 6), 0.0035, 0.0035, { seg: 4, caps: false, hint: v(0, 1, 0) }), DARKER, SURF.rubber));
    }
    gripL.position.set(GRIP, gy, gz);
    gripR.position.set(-GRIP, gy, gz);
    front.add(gripL, gripR);
    // Race plate: printed front from the kit atlas, plain back.
    {
      const w = 0.23;
      const h = 0.2;
      const r = 0.03;
      const shape = new THREE.Shape();
      shape.moveTo(-w / 2 + r, -h / 2);
      shape.lineTo(w / 2 - r, -h / 2);
      shape.quadraticCurveTo(w / 2, -h / 2, w / 2, -h / 2 + r);
      shape.lineTo(w / 2, h / 2 - r);
      shape.quadraticCurveTo(w / 2, h / 2, w / 2 - r, h / 2);
      shape.lineTo(-w / 2 + r, h / 2);
      shape.quadraticCurveTo(-w / 2, h / 2, -w / 2, h / 2 - r);
      shape.lineTo(-w / 2, -h / 2 + r);
      shape.quadraticCurveTo(-w / 2, -h / 2, -w / 2 + r, -h / 2);
      const face = new THREE.ShapeGeometry(shape, 3);
      const back = face.clone();
      const n = face.attributes.position.count;
      const uv = face.attributes.uv as THREE.BufferAttribute;
      const pos = face.attributes.position as THREE.BufferAttribute;
      const col = new Float32Array(n * 3).fill(1);
      for (let i = 0; i < n; i++) uv.setXY(i, artU(ART.plate, (pos.getX(i) + w / 2) / w), artV(ART.plate, 1 - (pos.getY(i) + h / 2) / h));
      face.setAttribute('color', new THREE.BufferAttribute(col, 3));
      back.rotateY(Math.PI);
      back.translate(0, 0, -0.002);
      const both = merge([face, tag(back, 0xcfccc2, SURF.print)]);
      both.rotateX(-0.12);
      both.translate(0, yTop - 0.07, 0.092);
      U.push(both);
    }
    put(front, U, mat);
    if (mats.lamp) {
      const lg = new THREE.CylinderGeometry(0.024, 0.02, 0.056, 8);
      lg.rotateX(Math.PI / 2);
      const lamp = new THREE.Mesh(lg, mats.lamp);
      lamp.position.set(0.085, barC.y + 0.036, barC.z + 0.03);
      lamp.userData.noShadow = true;
      front.add(lamp);
    }
    lampM.position.set(0, barC.y + 0.04, barC.z + 0.09);
    front.add(lampM);

    // Lowers and front wheel slide along the steering axis.
    const lowTop = -(sp.travelFront + 0.04);
    const axY = -a2c;
    const Lw: Geo[] = [];
    for (const s of [1, -1]) {
      Lw.push(tag(sweep([v(s * sx, lowTop, 0), v(s * sx, lowTop - 0.025, 0), v(s * sx, lerp(lowTop, axY, 0.5), 0), v(s * sx, axY - 0.04, 0.004)], [0.0385, 0.04, 0.0385, 0.034], [0.0385, 0.04, 0.0385, 0.034], { seg: 8 }), st.lowers, SURF.black));
      Lw.push(tag(tube(v(s * sx, lowTop - 0.004, 0), v(s * sx, lowTop + 0.012, 0), 0.037, 0.032, 8), DARKER, SURF.rubber));
      Lw.push(tag(rbox(0.04, 0.074, 0.094, 0.013, s * sx, axY, 0.028), st.lowers, SURF.black));
      Lw.push(tag(tube(v(s * sx, lerp(lowTop, axY, 0.3), 0), v(s * sx, lerp(lowTop, axY, 0.6), 0), 0.0405, 0.0398, 8, 1, true), st.decal, SURF.accent));
    }
    const arch = new THREE.TorusGeometry(sx, 0.019, 5, 10, Math.PI);
    arch.scale(1, 0.72, 1);
    arch.translate(0, lowTop - 0.05, 0.026);
    Lw.push(tag(arch, st.lowers, SURF.black));
    Lw.push(tag(cylX(0.011, 0.011, 2 * sx + 0.046, 0, axY, 0.044, 6), DARKER, SURF.black));
    Lw.push(tag(rbox(0.032, 0.064, 0.04, 0.009, sx - 0.036, axY + rr * 0.7, 0.044 - rr * 0.66), DARKER, SURF.black));
    if (st.mudguard) {
      const Rg = sp.wheelRadius + 0.016;
      const pts: V3[] = [];
      const ws: number[] = [];
      for (let i = 0; i <= 7; i++) {
        const a = lerp(-30, 58, i / 7) * DEG;
        pts.push(v(0, axY + Rg * Math.cos(a), 0.044 - Rg * Math.sin(a)));
        ws.push((st.tyreW + 0.012) * (0.6 + 0.4 * Math.sin((i / 7) * Math.PI)));
      }
      Lw.push(tag(sweep(pts, ws, 0.0025, { seg: 4 }), DARKER, SURF.plastic));
    }
    put(lowers, Lw, mat);
    const frontWheel = buildWheel(sp, st, false, mats, sx - 0.018);
    frontWheel.root.position.set(0, axY, 0.044);
    lowers.add(frontWheel.root);
    front.add(lowers);
    wheels.push(frontWheel);
  }

  put(inner, P, mat);
  return {
    fg: f,
    style: st,
    fullSus,
    inner,
    seat,
    swing,
    steer,
    front,
    lowers,
    cranks,
    pedals,
    wheels,
    chain,
    shockBody,
    shockShaft,
    spring,
    springLen,
    gripL,
    gripR,
    pedalL,
    pedalR,
    saddleM,
    lampM,
    us,
    sd,
    crown,
    bb,
    pivot,
    eye0,
    shockMount,
    headAngle: HA,
    gripHalf: GRIP,
    pedalHalf: PEDAL,
    chainX,
    ringR,
    cogR,
  };
}
