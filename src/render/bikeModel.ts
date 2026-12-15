// Procedural bike and rider. The bike is built from its spec (wheelbase, travel, head angle, frame
// type), so every bike in the garage has its own silhouette and working suspension. The rider is a
// set of body parts posed by inverse kinematics: hands on the grips, feet on the pedals, weight where
// the physics says it is. The same parts are driven by a ragdoll after a crash.
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { DEG, TAU, clamp, lerp, smoothstep } from '../core/math';
import { COM_HEIGHT, TRICK_BARSPIN, TRICK_NOFOOTER, TRICK_NOHANDER, TRICK_SUPERMAN, TRICK_TAILWHIP } from '../sim/bike';
import { BikeSpec } from '../sim/bikes';
import { BikePose, hasRearSuspension } from '../sim/pose';
import { Gfx } from './gfx';
import { patchMaterial } from './shaderlib';
import { canvasTexture, makeCanvas } from './textures';

export interface RiderKit {
  jersey: number;
  pants: number;
  helmet: number;
  accent: number;
  gloves: number;
  shoes: number;
  /** Race number shown on the plate. */
  plate: string;
}

export const DEFAULT_KIT: RiderKit = { jersey: 0xe8e4d8, pants: 0x23272e, helmet: 0xf2542d, accent: 0x1f9e8f, gloves: 0x16171a, shoes: 0x1b1c20, plate: '27' };

/** Segment lengths of the rider (m). Shared with the ragdoll. */
export const RIDER = { upperArm: 0.285, foreArm: 0.32, thigh: 0.435, shin: 0.435, torso: 0.5, shoulder: 0.19, hip: 0.095, neck: 0.2 };

export const J = { hipL: 0, hipR: 1, shL: 2, shR: 3, elL: 4, elR: 5, haL: 6, haR: 7, knL: 8, knR: 9, anL: 10, anR: 11, head: 12 } as const;
export const JOINT_COUNT = 13;

interface FrameGeo {
  cs: number;
  bbDrop: number;
  seatAngle: number;
  stLen: number;
  saddle: number;
  htLen: number;
  ttJoin: number;
  bar: number;
  rise: number;
  dual: boolean;
  pivotY: number;
  pivotZ: number;
  eye: number;
  eyeZ: number;
  shockAt: number;
  coil: boolean;
}

const FRAMES: Record<BikeSpec['frame'], FrameGeo> = {
  hardtail: { cs: 0.43, bbDrop: 0.055, seatAngle: 74, stLen: 0.43, saddle: 0.62, htLen: 0.11, ttJoin: 0.9, bar: 0.76, rise: 0.02, dual: false, pivotY: 0, pivotZ: 0, eye: 0, eyeZ: 0, shockAt: 0, coil: false },
  trail: { cs: 0.435, bbDrop: 0.035, seatAngle: 76, stLen: 0.42, saddle: 0.6, htLen: 0.115, ttJoin: 0.86, bar: 0.78, rise: 0.025, dual: false, pivotY: 0.085, pivotZ: -0.01, eye: 0.25, eyeZ: 0.045, shockAt: 0.4, coil: false },
  enduro: { cs: 0.44, bbDrop: 0.025, seatAngle: 77, stLen: 0.42, saddle: 0.58, htLen: 0.12, ttJoin: 0.84, bar: 0.8, rise: 0.03, dual: false, pivotY: 0.1, pivotZ: -0.012, eye: 0.27, eyeZ: 0.05, shockAt: 0.42, coil: false },
  downhill: { cs: 0.445, bbDrop: 0.005, seatAngle: 73, stLen: 0.4, saddle: 0.54, htLen: 0.11, ttJoin: 0.82, bar: 0.8, rise: 0.025, dual: true, pivotY: 0.13, pivotZ: -0.02, eye: 0.3, eyeZ: 0.06, shockAt: 0.45, coil: true },
  jumper: { cs: 0.385, bbDrop: -0.015, seatAngle: 71, stLen: 0.31, saddle: 0.4, htLen: 0.11, ttJoin: 0.92, bar: 0.74, rise: 0.05, dual: false, pivotY: 0, pivotZ: 0, eye: 0, eyeZ: 0, shockAt: 0, coil: false },
};

type V3 = THREE.Vector3;
const Y_AXIS = new THREE.Vector3(0, 1, 0);

function v(x: number, y: number, z: number): V3 {
  return new THREE.Vector3(x, y, z);
}

/** Tapered tube from a to b. `sx` squashes it sideways (for tubes lying in the bike's plane). */
function tube(a: V3, b: V3, r0: number, r1 = r0, seg = 10, sx = 1): THREE.BufferGeometry {
  const d = new THREE.Vector3().subVectors(b, a);
  const len = d.length();
  const g = new THREE.CylinderGeometry(r1, r0, len, seg, 1, false);
  if (sx !== 1) g.scale(sx, 1, 1);
  g.translate(0, len / 2, 0);
  g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(Y_AXIS, d.normalize()));
  g.translate(a.x, a.y, a.z);
  return g;
}

function box(w: number, h: number, d: number, x: number, y: number, z: number, rx = 0): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(w, h, d);
  if (rx) g.rotateX(rx);
  g.translate(x, y, z);
  return g;
}

/** Cylinder with its axis along X, centred on (x, y, z). The +Y end (r1) points to -X. */
function cylX(r0: number, r1: number, len: number, x: number, y: number, z: number, seg = 14): THREE.BufferGeometry {
  const g = new THREE.CylinderGeometry(r1, r0, len, seg, 1, false);
  g.rotateZ(Math.PI / 2);
  g.translate(x, y, z);
  return g;
}

function merge(list: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const g = mergeGeometries(list, false);
  if (!g) throw new Error('bike: geometry merge failed');
  for (const l of list) l.dispose();
  return g;
}

/** Bake a flat colour into a geometry so many parts can share one material. */
function paint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    arr[i * 3] = c.r;
    arr[i * 3 + 1] = c.g;
    arr[i * 3 + 2] = c.b;
  }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}

/** A limb segment along +Y: tapered cylinder with rounded ends. */
function limb(len: number, r0: number, r1: number, seg = 10): THREE.BufferGeometry {
  const c = new THREE.CylinderGeometry(r1, r0, len, seg, 1, true);
  c.translate(0, len / 2, 0);
  const s0 = new THREE.SphereGeometry(r0, seg, 6);
  const s1 = new THREE.SphereGeometry(r1, seg, 6);
  s1.translate(0, len, 0);
  return merge([c, s0, s1]);
}

interface Ring {
  y: number;
  hw: number;
  hd: number;
  z?: number;
  color: number;
}

/** Skin a stack of rounded cross-sections (the rider's trunk). */
function loft(rings: Ring[], seg = 18): THREE.BufferGeometry {
  const pos: number[] = [];
  const col: number[] = [];
  const uv: number[] = [];
  const idx: number[] = [];
  const c = new THREE.Color();
  for (let k = 0; k < rings.length; k++) {
    const r = rings[k];
    c.setHex(r.color);
    for (let i = 0; i <= seg; i++) {
      const a = (i / seg) * TAU;
      const cs = Math.cos(a);
      const sn = Math.sin(a);
      const x = r.hw * Math.sign(cs) * Math.pow(Math.abs(cs), 0.82);
      const z = r.hd * Math.sign(sn) * Math.pow(Math.abs(sn), 0.82) + (r.z ?? 0);
      pos.push(x, r.y, z);
      col.push(c.r, c.g, c.b);
      uv.push(i / seg, k / (rings.length - 1));
    }
  }
  const w = seg + 1;
  for (let k = 0; k < rings.length - 1; k++) {
    for (let i = 0; i < seg; i++) {
      const a = k * w + i;
      const b = a + 1;
      const d = a + w;
      const e = d + 1;
      idx.push(a, d, b, b, d, e);
    }
  }
  // Caps.
  for (const end of [0, rings.length - 1]) {
    const r = rings[end];
    c.setHex(r.color);
    const centre = pos.length / 3;
    pos.push(0, r.y, r.z ?? 0);
    col.push(c.r, c.g, c.b);
    uv.push(0.5, end ? 1 : 0);
    for (let i = 0; i < seg; i++) {
      const a = end * w + i;
      if (end) idx.push(centre, a + 1, a);
      else idx.push(centre, a, a + 1);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

function hexCss(hex: number): string {
  return `#${hex.toString(16).padStart(6, '0')}`;
}

function tyreCanvas(bump: boolean): HTMLCanvasElement {
  const { canvas, ctx } = makeCanvas(128, 128);
  const wall = bump ? '#808080' : '#1d1c1a';
  const groove = bump ? '#404040' : '#121110';
  const knob = bump ? '#ffffff' : '#39342c';
  ctx.fillStyle = wall;
  ctx.fillRect(0, 0, 128, 128);
  ctx.fillStyle = groove;
  ctx.fillRect(0, 0, 128, 33);
  ctx.fillRect(0, 95, 128, 33);
  ctx.fillStyle = knob;
  const knobs: number[][] = [
    [8, -9, 46, 18],
    [72, 119, 46, 18],
    [72, -9, 46, 18],
    [40, 11, 46, 9],
    [-24, 11, 46, 9],
    [104, 11, 46, 9],
    [40, 108, 46, 9],
    [-24, 108, 46, 9],
    [104, 108, 46, 9],
    [6, 22, 40, 10],
    [70, 22, 40, 10],
    [6, 96, 40, 10],
    [70, 96, 40, 10],
  ];
  for (const k of knobs) ctx.fillRect(k[0], k[1], k[2], k[3]);
  if (!bump) {
    // Dust in the tread and a faint wear line on the sidewall.
    ctx.fillStyle = 'rgba(120, 100, 74, 0.18)';
    ctx.fillRect(0, 0, 128, 33);
    ctx.fillRect(0, 95, 128, 33);
    ctx.fillStyle = 'rgba(150, 140, 120, 0.25)';
    ctx.fillRect(0, 44, 128, 2);
    ctx.fillRect(0, 82, 128, 2);
  }
  return canvas;
}

function averageColumns(src: HTMLCanvasElement): HTMLCanvasElement {
  const { canvas, ctx } = makeCanvas(4, src.height);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(src, 0, 0, src.width, src.height, 0, 0, 4, src.height);
  return canvas;
}

function rimCanvas(accent: number): HTMLCanvasElement {
  const { canvas, ctx } = makeCanvas(512, 16);
  ctx.fillStyle = '#131416';
  ctx.fillRect(0, 0, 512, 16);
  for (let k = 0; k < 3; k++) {
    const x0 = k * 170 + 22;
    ctx.fillStyle = hexCss(accent);
    ctx.fillRect(x0, 2, 84, 12);
    ctx.fillStyle = '#e9e9e4';
    ctx.fillRect(x0 + 90, 2, 10, 12);
  }
  return canvas;
}

function plateCanvas(kit: RiderKit): HTMLCanvasElement {
  const { canvas, ctx } = makeCanvas(256, 224);
  ctx.fillStyle = '#f4f3ee';
  ctx.beginPath();
  ctx.roundRect(4, 4, 248, 216, 30);
  ctx.fill();
  ctx.fillStyle = hexCss(kit.accent);
  ctx.beginPath();
  ctx.roundRect(4, 4, 248, 52, [30, 30, 0, 0]);
  ctx.fill();
  ctx.fillStyle = '#ffffff';
  ctx.font = '800 30px system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('LOAMLINE', 128, 32);
  ctx.fillStyle = '#15161a';
  ctx.font = '900 132px system-ui, sans-serif';
  ctx.fillText(kit.plate, 128, 142);
  return canvas;
}

interface Mats {
  paint: THREE.Material;
  accent: THREE.Material;
  black: THREE.Material;
  steel: THREE.Material;
  stanchion: THREE.Material;
  rubber: THREE.Material;
  tyre: THREE.Material;
  tyreFast: THREE.Material;
  rim: THREE.Material;
  rimFast: THREE.Material;
  cloth: THREE.Material;
  shell: THREE.Material;
  lens: THREE.Material;
  plate: THREE.Material;
  lamp: THREE.MeshStandardMaterial | null;
}

interface Wheel {
  root: THREE.Group;
  spin: THREE.Group;
  tyre: THREE.Mesh;
  rim: THREE.Mesh;
  spokes: THREE.Mesh;
  blur: THREE.Mesh;
  blurMat: THREE.Material;
}

const tA = new THREE.Vector3();
const tB = new THREE.Vector3();
const tC = new THREE.Vector3();
const tD = new THREE.Vector3();
const tE = new THREE.Vector3();
const tM = new THREE.Matrix4();
const bX = new THREE.Vector3();
const bY = new THREE.Vector3();
const bZ = new THREE.Vector3();

/** Orient an object so its +Y runs along `yDir` and its +X is as close to `xHint` as possible. */
function setFrame(o: THREE.Object3D, origin: V3, yDir: V3, xHint: V3): void {
  bY.copy(yDir);
  if (bY.lengthSq() < 1e-10) bY.set(0, 1, 0);
  bY.normalize();
  bZ.crossVectors(xHint, bY);
  if (bZ.lengthSq() < 1e-8) bZ.crossVectors(bY.x * bY.x > 0.9 ? tE.set(0, 0, 1) : tE.set(1, 0, 0), bY);
  bZ.normalize();
  bX.crossVectors(bY, bZ);
  tM.makeBasis(bX, bY, bZ);
  o.quaternion.setFromRotationMatrix(tM);
  o.position.copy(origin);
}

/** Two-bone IK. Writes the middle joint and the reachable end point. */
function ik2(a: V3, target: V3, l1: number, l2: number, pole: V3, mid: V3, end: V3): void {
  tA.subVectors(target, a);
  let d = tA.length();
  if (d < 1e-5) {
    tA.set(0, -1, 0);
    d = 1e-5;
  } else {
    tA.multiplyScalar(1 / d);
  }
  const dc = clamp(d, Math.abs(l1 - l2) + 0.01, (l1 + l2) * 0.999);
  const x = (l1 * l1 - l2 * l2 + dc * dc) / (2 * dc);
  const h = Math.sqrt(Math.max(0, l1 * l1 - x * x));
  tB.copy(pole).addScaledVector(tA, -pole.dot(tA));
  if (tB.lengthSq() < 1e-8) tB.set(1, 0, 0).addScaledVector(tA, -tA.x);
  tB.normalize();
  mid.copy(a).addScaledVector(tA, x).addScaledVector(tB, h);
  end.copy(a).addScaledVector(tA, dc);
}

export class BikeModel {
  readonly group = new THREE.Group();
  /** World-space rider joints after the last update (JOINT_COUNT * 3). */
  readonly joints = new Float32Array(JOINT_COUNT * 3);
  /** World-space head position and facing (first-person camera, lamp). */
  readonly headPos = new THREE.Vector3();
  readonly headDir = new THREE.Vector3(0, 0, 1);
  readonly spec: BikeSpec;

  private gfx: Gfx;
  private ghost: boolean;
  private mats: Mats;
  private textures: THREE.Texture[] = [];
  private fg: FrameGeo;
  private fullSus: boolean;

  private body = new THREE.Group();
  private frame = new THREE.Group();
  private whipGroup = new THREE.Group();
  private inner = new THREE.Group();
  private swing = new THREE.Group();
  private steer = new THREE.Group();
  private front = new THREE.Group();
  private lowers = new THREE.Group();
  private cranks = new THREE.Group();
  private pedals: THREE.Group[] = [];
  private wheels: Wheel[] = [];
  private chain: THREE.Mesh[] = [];
  private shockBody: THREE.Group | null = null;
  private shockShaft: THREE.Group | null = null;
  private spring: THREE.Mesh | null = null;
  private gripL = new THREE.Object3D();
  private gripR = new THREE.Object3D();
  private pedalL = new THREE.Object3D();
  private pedalR = new THREE.Object3D();
  private saddleM = new THREE.Object3D();
  private lampM = new THREE.Object3D();

  // Frame-space reference points.
  private us = new THREE.Vector3();
  private crown = new THREE.Vector3();
  private bb = new THREE.Vector3();
  private pivot = new THREE.Vector3();
  private eye0 = new THREE.Vector3();
  private shockMount = new THREE.Vector3();
  private shockLen0 = 0.2;
  private headAngle = 65 * DEG;

  // Rider parts.
  private rider = new THREE.Group();
  private trunk!: THREE.Mesh;
  private head!: THREE.Group;
  private upperArm: THREE.Mesh[] = [];
  private foreArm: THREE.Mesh[] = [];
  private hand: THREE.Mesh[] = [];
  private thigh: THREE.Mesh[] = [];
  private shin: THREE.Mesh[] = [];
  private shoe: THREE.Group[] = [];

  private inv = new THREE.Matrix4();
  private jb: THREE.Vector3[] = [];
  private lookSmooth = 0;
  private leanSmooth = 0;

  constructor(gfx: Gfx, spec: BikeSpec, kit: RiderKit = DEFAULT_KIT, opts: { ghost?: boolean; rider?: boolean } = {}) {
    this.gfx = gfx;
    this.spec = spec;
    this.ghost = !!opts.ghost;
    this.fg = FRAMES[spec.frame];
    this.fullSus = hasRearSuspension(spec.travelRear);
    this.mats = this.makeMaterials(kit);
    for (let i = 0; i < JOINT_COUNT; i++) this.jb.push(new THREE.Vector3());
    this.body.matrixAutoUpdate = false;
    this.group.add(this.body);
    this.body.add(this.frame);
    this.frame.add(this.whipGroup);
    this.whipGroup.add(this.inner);
    this.buildBike();
    this.buildRider(kit);
    this.group.add(this.rider);
    this.rider.visible = opts.rider !== false;
    if (!this.ghost) {
      this.group.traverse((o) => {
        const m = o as THREE.Mesh;
        if (m.isMesh && !m.userData.noShadow) gfx.addCaster(m);
      });
    } else {
      this.group.traverse((o) => {
        o.renderOrder = 20;
      });
    }
  }

  // ------------------------------------------------------------------------------------------------
  // Materials
  // ------------------------------------------------------------------------------------------------

  private makeMaterials(kit: RiderKit): Mats {
    const g = this.gfx.globals;
    const sp = this.spec;
    if (this.ghost) {
      const m = patchMaterial(new THREE.MeshBasicMaterial({ color: new THREE.Color(0.55, 0.95, 1.25), transparent: true, opacity: 0.2, depthWrite: false }), g, { shadow: false });
      return { paint: m, accent: m, black: m, steel: m, stanchion: m, rubber: m, tyre: m, tyreFast: m, rim: m, rimFast: m, cloth: m, shell: m, lens: m, plate: m, lamp: null };
    }
    const aniso = this.gfx.maxAnisotropy;
    const std = (p: THREE.MeshStandardMaterialParameters): THREE.MeshStandardMaterial => patchMaterial(new THREE.MeshStandardMaterial(p), g);
    const phys = (p: THREE.MeshPhysicalMaterialParameters): THREE.MeshPhysicalMaterial => patchMaterial(new THREE.MeshPhysicalMaterial(p), g);

    const tyreC = tyreCanvas(false);
    const tyreMap = canvasTexture(tyreC, aniso, true);
    const tyreBump = canvasTexture(tyreCanvas(true), aniso, false);
    const tyreFastMap = canvasTexture(averageColumns(tyreC), 1, true);
    const rimC = rimCanvas(sp.accent);
    const rimMap = canvasTexture(rimC, aniso, true);
    const rimFastMap = canvasTexture(averageColumns(rimC), 1, true);
    for (const t of [tyreMap, tyreBump, tyreFastMap, rimMap, rimFastMap]) {
      t.wrapS = t.wrapT = THREE.RepeatWrapping;
      this.textures.push(t);
    }
    tyreMap.repeat.set(30, 1);
    tyreBump.repeat.set(30, 1);
    const plateMap = canvasTexture(plateCanvas(kit), aniso, true);
    this.textures.push(plateMap);

    const darkPaint = new THREE.Color(sp.paint).getHSL({ h: 0, s: 0, l: 0 }).l < 0.12;
    return {
      paint: phys({ color: sp.paint, metalness: 0.3, roughness: 0.42, clearcoat: 0.8, clearcoatRoughness: 0.16 }),
      accent: phys({ color: sp.accent, metalness: 0.25, roughness: 0.4, clearcoat: 0.5, clearcoatRoughness: 0.2 }),
      black: std({ color: 0x17181b, metalness: 0.55, roughness: 0.5 }),
      steel: std({ color: 0xc9ccd0, metalness: 1, roughness: 0.3 }),
      stanchion: std({ color: sp.frame === 'enduro' || darkPaint ? 0xa07c2c : sp.frame === 'downhill' ? 0x1b1b1e : 0xd6d8da, metalness: 1, roughness: 0.16 }),
      rubber: std({ color: 0x141414, metalness: 0, roughness: 0.9 }),
      tyre: std({ color: 0xffffff, map: tyreMap, bumpMap: tyreBump, bumpScale: 2.2, metalness: 0, roughness: 0.93 }),
      tyreFast: std({ color: 0xffffff, map: tyreFastMap, metalness: 0, roughness: 0.93 }),
      rim: std({ color: 0xffffff, map: rimMap, metalness: 0.5, roughness: 0.42 }),
      rimFast: std({ color: 0xffffff, map: rimFastMap, metalness: 0.5, roughness: 0.42 }),
      cloth: std({ color: 0xffffff, vertexColors: true, metalness: 0, roughness: 0.82 }),
      shell: phys({ color: 0xffffff, vertexColors: true, metalness: 0.1, roughness: 0.3, clearcoat: 0.9, clearcoatRoughness: 0.12 }),
      lens: std({ color: 0x0b0d12, metalness: 0.95, roughness: 0.06 }),
      plate: std({ color: 0xffffff, map: plateMap, metalness: 0, roughness: 0.6, side: THREE.DoubleSide }),
      lamp: std({ color: 0x111111, emissive: 0xfff2d8, emissiveIntensity: 0, metalness: 0, roughness: 0.4 }),
    };
  }

  private mesh(parent: THREE.Object3D, geos: THREE.BufferGeometry[], mat: THREE.Material): THREE.Mesh | null {
    if (!geos.length) return null;
    const m = new THREE.Mesh(merge(geos), mat);
    parent.add(m);
    return m;
  }

  // ------------------------------------------------------------------------------------------------
  // Bike
  // ------------------------------------------------------------------------------------------------

  private buildWheel(rear: boolean): Wheel {
    const R = this.spec.wheelRadius;
    const m = this.mats;
    const root = new THREE.Group();
    const spin = new THREE.Group();
    root.add(spin);
    const t = Math.min(0.031, R * 0.085);
    const tg = new THREE.TorusGeometry(R - t, t, 12, 48);
    tg.rotateY(Math.PI / 2);
    const tyre = new THREE.Mesh(tg, m.tyre);
    const rimR = R - 2 * t + 0.006;
    const rg = new THREE.TorusGeometry(rimR, 0.011, 6, 48);
    rg.rotateY(Math.PI / 2);
    rg.scale(1.45, 1, 1);
    const rim = new THREE.Mesh(rg, m.rim);
    spin.add(tyre, rim);

    const black: THREE.BufferGeometry[] = [cylX(rear ? 0.027 : 0.022, rear ? 0.027 : 0.022, rear ? 0.142 : 0.11, 0, 0, 0)];
    const steel: THREE.BufferGeometry[] = [];
    // Brake rotor on the left.
    for (const side of [1, -1]) {
      const ring = new THREE.RingGeometry(0.058, 0.092, 28);
      ring.rotateY((side * Math.PI) / 2);
      ring.translate(0.046 + side * 0.001, 0, 0);
      steel.push(ring);
    }
    black.push(cylX(0.032, 0.032, 0.006, 0.046, 0, 0));
    if (rear) {
      if (this.spec.frame === 'jumper') steel.push(cylX(0.032, 0.032, 0.006, -0.05, 0, 0, 18));
      else steel.push(cylX(0.056, 0.022, 0.036, -0.053, 0, 0, 18));
    }
    this.mesh(spin, black, m.black);
    this.mesh(spin, steel, m.steel);

    const spokeGeo: THREE.BufferGeometry[] = [];
    const n = 28;
    const rimIn = rimR - 0.008;
    for (let i = 0; i < n; i++) {
      const side = i % 2 === 0 ? 1 : -1;
      const ang = (i / n) * TAU;
      const lace = (Math.floor(i / 2) % 2 === 0 ? 1 : -1) * 0.75;
      const a = v(side * 0.03, Math.sin(ang + lace) * 0.03, Math.cos(ang + lace) * 0.03);
      const b = v(0, Math.sin(ang) * rimIn, Math.cos(ang) * rimIn);
      spokeGeo.push(tube(a, b, 0.0018, 0.0018, 4));
    }
    const spokes = new THREE.Mesh(merge(spokeGeo), m.steel);
    spin.add(spokes);

    // Motion blur stand-in for fast spinning spokes.
    const bgeo = new THREE.RingGeometry(0.03, rimIn, 36);
    bgeo.rotateY(Math.PI / 2);
    const blurMat = this.ghost
      ? m.steel
      : patchMaterial(new THREE.MeshStandardMaterial({ color: 0xa8abaf, metalness: 0.4, roughness: 0.5, transparent: true, opacity: 0, depthWrite: false, side: THREE.DoubleSide }), this.gfx.globals);
    const blur = new THREE.Mesh(bgeo, blurMat);
    blur.userData.noShadow = true;
    blur.visible = false;
    root.add(blur);
    return { root, spin, tyre, rim, spokes, blur, blurMat };
  }

  private buildBike(): void {
    const sp = this.spec;
    const f = this.fg;
    const m = this.mats;
    const L = sp.wheelbase;
    const HA = sp.headAngle * DEG;
    this.headAngle = HA;
    const us = this.us.set(0, Math.sin(HA), -Math.cos(HA));
    const nf = v(0, Math.cos(HA), Math.sin(HA));
    const a2c = 0.41 + sp.travelFront;
    const p0 = v(0, 0, L).addScaledVector(nf, -0.044);
    const crown = this.crown.copy(p0).addScaledVector(us, a2c);
    const htBot = crown.clone().addScaledVector(us, 0.01);
    const htTop = crown.clone().addScaledVector(us, 0.01 + f.htLen);
    const bb = this.bb.set(0, -f.bbDrop, f.cs);
    const SA = f.seatAngle * DEG;
    const sd = v(0, Math.sin(SA), -Math.cos(SA));
    const stTop = bb.clone().addScaledVector(sd, f.stLen);
    const saddle = bb.clone().addScaledVector(sd, f.saddle);

    this.whipGroup.position.copy(crown);
    this.inner.position.copy(crown).multiplyScalar(-1);

    const paintG: THREE.BufferGeometry[] = [];
    const blackG: THREE.BufferGeometry[] = [];
    const steelG: THREE.BufferGeometry[] = [];
    const accentG: THREE.BufferGeometry[] = [];

    // --- Front triangle ---------------------------------------------------------------------------
    paintG.push(tube(htBot.clone().addScaledVector(us, -0.012), htTop.clone().addScaledVector(us, 0.012), 0.035, 0.03, 14));
    const dtA = htBot.clone().addScaledVector(us, 0.028).addScaledVector(nf, -0.022);
    paintG.push(tube(dtA, bb, 0.03, 0.036, 12, 0.86));
    const ttA = htTop.clone().addScaledVector(us, -0.026).addScaledVector(nf, -0.022);
    const ttB = bb.clone().addScaledVector(sd, f.stLen * f.ttJoin);
    paintG.push(tube(ttA, ttB, 0.025, 0.02, 12, 0.88));
    paintG.push(tube(bb, stTop, 0.022, 0.019, 12));
    paintG.push(tube(ttB.clone().lerp(ttA, 0.2), stTop.clone().addScaledVector(sd, -0.02), 0.013, 0.012, 8));
    blackG.push(cylX(0.026, 0.026, 0.092, 0, bb.y, bb.z));
    accentG.push(tube(stTop.clone().addScaledVector(sd, -0.012), stTop.clone().addScaledVector(sd, 0.006), 0.0225, 0.0225, 12));
    // Seatpost and saddle.
    blackG.push(tube(stTop, saddle.clone().addScaledVector(sd, -0.03), 0.0155, 0.0155, 10));
    {
      const sg = new THREE.SphereGeometry(1, 16, 10);
      const pa = sg.attributes.position;
      for (let i = 0; i < pa.count; i++) {
        const z = pa.getZ(i);
        const y = pa.getY(i);
        pa.setX(i, pa.getX(i) * lerp(1, 0.3, smoothstep(-0.25, 1, z)));
        pa.setY(i, y > 0 ? y * 0.55 : y);
      }
      sg.scale(0.07, 0.024, 0.135);
      sg.computeVertexNormals();
      sg.rotateX(sp.frame === 'jumper' ? -0.3 : -0.04);
      sg.translate(0, saddle.y, saddle.z + 0.012);
      blackG.push(sg);
    }
    this.saddleM.position.copy(saddle);
    this.inner.add(this.saddleM);

    // --- Rear end ---------------------------------------------------------------------------------
    const rearWheel = this.buildWheel(true);
    const derailleur = (out: THREE.BufferGeometry[], ax: V3): void => {
      if (sp.frame === 'jumper') return;
      out.push(box(0.014, 0.1, 0.026, -0.062, ax.y - 0.062, ax.z + 0.022, 0.25));
      out.push(cylX(0.022, 0.022, 0.01, -0.062, ax.y - 0.108, ax.z + 0.034, 10));
      out.push(box(0.03, 0.03, 0.04, -0.07, ax.y - 0.012, ax.z + 0.012));
    };
    if (this.fullSus) {
      const pm = this.pivot.copy(bb).add(v(0, f.pivotY, f.pivotZ));
      const ax = v(0, 0, 0).sub(pm);
      const e0 = bb.clone().addScaledVector(sd, f.eye).add(v(0, 0, f.eyeZ));
      this.eye0.copy(e0);
      const e = e0.clone().sub(pm);
      blackG.push(cylX(0.021, 0.021, 0.09, 0, pm.y, pm.z));
      const swingPaint: THREE.BufferGeometry[] = [];
      const swingBlack: THREE.BufferGeometry[] = [];
      for (const s of [1, -1]) {
        swingPaint.push(tube(v(s * 0.052, 0, 0), v(s * 0.074, ax.y, ax.z), 0.017, 0.012, 8, 0.72));
        swingPaint.push(tube(v(s * 0.074, ax.y + 0.012, ax.z), v(s * 0.036, e.y, e.z), 0.011, 0.012, 8));
        swingPaint.push(tube(v(s * 0.036, e.y, e.z), v(s * 0.052, 0, 0), 0.013, 0.015, 8));
        swingBlack.push(box(0.012, 0.052, 0.046, s * 0.074, ax.y + 0.004, ax.z));
      }
      swingBlack.push(cylX(0.012, 0.012, 0.085, 0, e.y, e.z));
      swingBlack.push(cylX(0.007, 0.007, 0.16, 0, ax.y, ax.z));
      swingBlack.push(box(0.03, 0.055, 0.034, 0.062, ax.y + 0.075, ax.z + 0.05));
      derailleur(swingBlack, ax);
      this.swing.position.copy(pm);
      this.mesh(this.swing, swingPaint, m.paint);
      this.mesh(this.swing, swingBlack, m.black);
      rearWheel.root.position.copy(ax);
      this.swing.add(rearWheel.root);
      this.inner.add(this.swing);

      // Shock: body on the down tube, shaft on the swingarm.
      const dtDir = dtA.clone().sub(bb);
      const dtN = v(0, dtDir.z, -dtDir.y).normalize();
      if (dtN.y < 0) dtN.multiplyScalar(-1);
      const sm = this.shockMount.copy(bb).addScaledVector(dtDir, f.shockAt).addScaledVector(dtN, 0.05);
      this.shockLen0 = sm.distanceTo(e0);
      blackG.push(box(0.03, 0.05, 0.03, 0, sm.y - dtN.y * 0.02, sm.z - dtN.z * 0.02));
      const bodyLen = this.shockLen0 * 0.52;
      this.shockBody = new THREE.Group();
      const bodyG: THREE.BufferGeometry[] = [tube(v(0, 0, 0), v(0, bodyLen, 0), f.coil ? 0.017 : 0.025, f.coil ? 0.017 : 0.025, 12)];
      bodyG.push(cylX(0.012, 0.012, 0.04, 0, 0, 0, 8));
      if (!f.coil && sp.frame !== 'trail') bodyG.push(tube(v(0, 0.012, 0.036), v(0, 0.085, 0.036), 0.016, 0.016, 10));
      this.mesh(this.shockBody, bodyG, m.black);
      this.shockShaft = new THREE.Group();
      this.mesh(this.shockShaft, [tube(v(0, 0, 0), v(0, this.shockLen0 * 0.62, 0), 0.0075, 0.0075, 8)], m.steel);
      this.mesh(this.shockShaft, [cylX(0.012, 0.012, 0.04, 0, 0, 0, 8)], m.black);
      this.inner.add(this.shockBody, this.shockShaft);
      if (f.coil) {
        const turns = 6.5;
        const pts: V3[] = [];
        for (let i = 0; i <= 90; i++) {
          const u = i / 90;
          pts.push(v(Math.cos(u * turns * TAU) * 0.027, u, Math.sin(u * turns * TAU) * 0.027));
        }
        const sgeo = new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 110, 0.0046, 5, false);
        this.spring = new THREE.Mesh(sgeo, m.accent);
        this.inner.add(this.spring);
      }
    } else {
      this.pivot.copy(bb);
      const ttJ = bb.clone().addScaledVector(sd, f.stLen * f.ttJoin);
      for (const s of [1, -1]) {
        paintG.push(tube(v(s * 0.04, bb.y, bb.z - 0.02), v(s * 0.072, 0, 0), 0.013, 0.01, 8, 0.8));
        paintG.push(tube(v(s * 0.022, ttJ.y, ttJ.z), v(s * 0.072, 0.012, 0), 0.01, 0.009, 8));
        blackG.push(box(0.012, 0.05, 0.042, s * 0.072, 0.005, 0));
      }
      blackG.push(cylX(0.007, 0.007, 0.155, 0, 0, 0));
      blackG.push(box(0.03, 0.05, 0.034, 0.062, 0.07, 0.045));
      derailleur(blackG, v(0, 0, 0));
      this.inner.add(rearWheel.root);
    }
    this.wheels.push(rearWheel);

    // --- Drivetrain -------------------------------------------------------------------------------
    {
      const crankBlack: THREE.BufferGeometry[] = [];
      crankBlack.push(tube(v(-0.066, 0, 0), v(-0.082, 0, 0.17), 0.014, 0.011, 8, 0.7));
      crankBlack.push(tube(v(0.066, 0, 0), v(0.082, 0, -0.17), 0.014, 0.011, 8, 0.7));
      crankBlack.push(cylX(0.011, 0.011, 0.15, 0, 0, 0, 8));
      crankBlack.push(cylX(0.079, 0.079, 0.004, -0.052, 0, 0, 28));
      if (sp.frame === 'downhill' || sp.frame === 'enduro') crankBlack.push(cylX(0.088, 0.088, 0.005, -0.058, 0, 0, 28));
      this.mesh(this.cranks, crankBlack, m.black);
      this.mesh(this.cranks, [cylX(0.03, 0.03, 0.007, -0.062, 0, 0, 12)], m.accent);
      for (const s of [1, -1]) {
        const pg = new THREE.Group();
        pg.position.set(s * 0.138, 0, s * -0.17);
        const geo: THREE.BufferGeometry[] = [box(0.098, 0.016, 0.104, 0, 0, 0), cylX(0.006, 0.006, 0.06, -s * 0.04, 0, 0, 6)];
        this.mesh(pg, geo, m.accent);
        this.cranks.add(pg);
        this.pedals.push(pg);
        const marker = s > 0 ? this.pedalL : this.pedalR;
        pg.add(marker);
      }
      this.cranks.position.copy(bb);
      this.inner.add(this.cranks);
      for (let i = 0; i < 2; i++) {
        const cg = new THREE.BoxGeometry(0.007, 1, 0.005);
        cg.translate(0, 0.5, 0);
        const c = new THREE.Mesh(cg, m.steel);
        this.inner.add(c);
        this.chain.push(c);
      }
    }

    // --- Fork, cockpit and front wheel ------------------------------------------------------------
    {
      const ex = v(1, 0, 0);
      tM.makeBasis(ex, us, nf);
      this.steer.quaternion.setFromRotationMatrix(tM);
      this.steer.position.copy(crown);
      this.steer.add(this.front);
      this.inner.add(this.steer);
      const sx = f.dual ? 0.078 : 0.068;
      const sr = f.dual ? 0.02 : 0.0175;
      const yTop = f.htLen + 0.02;
      const upBlack: THREE.BufferGeometry[] = [];
      const upSteel: THREE.BufferGeometry[] = [];
      upBlack.push(box(2 * sx + 0.052, 0.03, 0.052, 0, -0.004, 0));
      if (f.dual) upBlack.push(box(2 * sx + 0.052, 0.022, 0.052, 0, yTop + 0.012, 0));
      upBlack.push(tube(v(0, 0, 0), v(0, yTop + 0.04, 0), 0.0165, 0.0165, 10));
      const barC = v(0, yTop + 0.024, 0.044);
      upBlack.push(box(0.044, 0.038, 0.062, 0, barC.y, 0.02));
      const stan: THREE.BufferGeometry[] = [];
      for (const s of [1, -1]) stan.push(tube(v(s * sx, f.dual ? yTop + 0.02 : -0.005, 0), v(s * sx, -(sp.travelFront + 0.15), 0), sr, sr, 12));
      // Handlebar.
      const hw = f.bar / 2;
      const pts = [
        v(-hw, f.rise + 0.012, -0.03),
        v(-hw * 0.62, f.rise + 0.004, -0.008),
        v(-0.11, f.rise, 0),
        v(-0.045, 0, 0),
        v(0.045, 0, 0),
        v(0.11, f.rise, 0),
        v(hw * 0.62, f.rise + 0.004, -0.008),
        v(hw, f.rise + 0.012, -0.03),
      ].map((p) => p.add(barC));
      upBlack.push(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts, false, 'catmullrom', 0.35), 44, 0.0125, 8, false));
      const gy = barC.y + f.rise + 0.011;
      const gz = barC.z - 0.026;
      const rubber: THREE.BufferGeometry[] = [];
      const acc: THREE.BufferGeometry[] = [];
      for (const s of [1, -1]) {
        rubber.push(cylX(0.0168, 0.0168, 0.13, s * (hw - 0.066), gy, gz, 10));
        acc.push(cylX(0.0185, 0.0185, 0.012, s * (hw - 0.137), gy - 0.002, gz + 0.004, 10));
        upBlack.push(box(0.09, 0.009, 0.014, s * (hw - 0.165), gy - 0.016, gz + 0.05, 0.5));
        upBlack.push(box(0.024, 0.02, 0.03, s * (hw - 0.15), gy - 0.004, gz + 0.022));
      }
      this.gripL.position.set(hw - 0.066, gy, gz);
      this.gripR.position.set(-(hw - 0.066), gy, gz);
      this.front.add(this.gripL, this.gripR);
      this.mesh(this.front, upBlack, m.black);
      this.mesh(this.front, upSteel, m.steel);
      this.mesh(this.front, stan, m.stanchion);
      this.mesh(this.front, rubber, m.rubber);
      this.mesh(this.front, acc, m.accent);
      // Race plate.
      const plate = new THREE.Mesh(new THREE.PlaneGeometry(0.2, 0.175), m.plate);
      plate.position.set(0, yTop - 0.07, 0.078);
      plate.rotation.x = -0.12;
      this.front.add(plate);
      // Lamp (lit on night trails).
      if (m.lamp) {
        const lamp = new THREE.Mesh(merge([cylX(0.02, 0.02, 0.05, 0, 0, 0, 12).rotateY(Math.PI / 2)]), m.lamp);
        lamp.position.set(0.07, barC.y + 0.03, barC.z + 0.03);
        lamp.userData.noShadow = true;
        this.front.add(lamp);
      }
      this.lampM.position.set(0, barC.y + 0.04, barC.z + 0.08);
      this.front.add(this.lampM);

      // Lowers and wheel slide along the steering axis.
      const lowTop = -(sp.travelFront + 0.04);
      const axY = -a2c;
      const lowBlack: THREE.BufferGeometry[] = [];
      for (const s of [1, -1]) {
        lowBlack.push(tube(v(s * sx, axY - 0.028, 0), v(s * sx, lowTop, 0), 0.027, 0.0245, 12));
        lowBlack.push(box(0.024, 0.052, 0.075, s * sx, axY, 0.024));
      }
      const arch = new THREE.TorusGeometry(sx, 0.012, 6, 14, Math.PI);
      arch.scale(1, 0.85, 1);
      arch.translate(0, lowTop - 0.022, 0.03);
      lowBlack.push(arch);
      lowBlack.push(cylX(0.008, 0.008, 2 * sx + 0.03, 0, axY, 0.044, 8));
      lowBlack.push(box(0.03, 0.06, 0.034, sx - 0.014, axY + 0.088, -0.03));
      this.mesh(this.lowers, lowBlack, m.black);
      const frontWheel = this.buildWheel(false);
      frontWheel.root.position.set(0, axY, 0.044);
      this.lowers.add(frontWheel.root);
      this.front.add(this.lowers);
      this.wheels.push(frontWheel);
    }

    this.mesh(this.inner, paintG, m.paint);
    this.mesh(this.inner, blackG, m.black);
    this.mesh(this.inner, steelG, m.steel);
    this.mesh(this.inner, accentG, m.accent);
  }

  // ------------------------------------------------------------------------------------------------
  // Rider
  // ------------------------------------------------------------------------------------------------

  private buildRider(kit: RiderKit): void {
    const m = this.mats;
    const R = RIDER;
    // Trunk: pelvis to shoulders, pants below the waist and jersey above.
    const trunk = loft([
      { y: -0.085, hw: 0.105, hd: 0.085, z: -0.01, color: kit.pants },
      { y: -0.03, hw: 0.15, hd: 0.108, z: -0.012, color: kit.pants },
      { y: 0.05, hw: 0.152, hd: 0.108, z: -0.008, color: kit.pants },
      { y: 0.075, hw: 0.15, hd: 0.106, z: -0.006, color: kit.jersey },
      { y: 0.19, hw: 0.142, hd: 0.1, z: 0, color: kit.jersey },
      { y: 0.33, hw: 0.168, hd: 0.112, z: 0.008, color: kit.jersey },
      { y: 0.44, hw: 0.186, hd: 0.106, z: 0.004, color: kit.jersey },
      { y: 0.5, hw: 0.172, hd: 0.09, z: 0, color: kit.jersey },
      { y: 0.545, hw: 0.092, hd: 0.072, z: 0, color: kit.jersey },
      { y: 0.572, hw: 0.06, hd: 0.058, z: 0.004, color: kit.jersey },
    ]);
    this.trunk = new THREE.Mesh(trunk, m.cloth);
    this.rider.add(this.trunk);
    for (let i = 0; i < 2; i++) {
      this.upperArm.push(new THREE.Mesh(paint(limb(R.upperArm, 0.054, 0.043), kit.jersey), m.cloth));
      this.foreArm.push(new THREE.Mesh(paint(limb(R.foreArm - 0.05, 0.043, 0.034), kit.jersey), m.cloth));
      const hg = new THREE.SphereGeometry(1, 10, 8);
      hg.scale(0.043, 0.052, 0.036);
      this.hand.push(new THREE.Mesh(paint(hg, kit.gloves), m.cloth));
      this.thigh.push(new THREE.Mesh(paint(limb(R.thigh, 0.082, 0.062), kit.pants), m.cloth));
      const sh = merge([paint(limb(R.shin, 0.06, 0.044), kit.pants), paint(limb(0.13, 0.066, 0.06).translate(0, -0.02, 0.008), 0x15161a)]);
      this.shin.push(new THREE.Mesh(sh, m.cloth));
      // Shoe: origin at the ankle, toe along +Z.
      const shoe = new THREE.Group();
      const upper = new THREE.CapsuleGeometry(0.047, 0.15, 4, 10);
      upper.rotateX(Math.PI / 2);
      upper.scale(1, 0.72, 1);
      upper.translate(0, -0.058, 0.048);
      const cuff = new THREE.CylinderGeometry(0.046, 0.05, 0.07, 10);
      cuff.translate(0, -0.012, -0.004);
      const sole = new THREE.BoxGeometry(0.096, 0.02, 0.262);
      sole.translate(0, -0.094, 0.046);
      shoe.add(new THREE.Mesh(merge([paint(upper, kit.shoes), paint(cuff, kit.shoes), paint(sole, 0xd8d2c4)]), m.cloth));
      this.shoe.push(shoe);
      this.rider.add(this.upperArm[i], this.foreArm[i], this.hand[i], this.thigh[i], this.shin[i], shoe);
    }
    // Head: full-face helmet, goggles, neck.
    this.head = new THREE.Group();
    const shell = new THREE.SphereGeometry(0.128, 22, 16);
    shell.scale(0.96, 1, 1.15);
    shell.translate(0, 0.012, -0.006);
    const chin = new THREE.TorusGeometry(0.097, 0.036, 8, 18, Math.PI);
    chin.rotateX(Math.PI / 2);
    chin.scale(1, 1, 1.36);
    chin.translate(0, -0.08, 0.004);
    const visor = new THREE.BoxGeometry(0.15, 0.007, 0.1);
    visor.rotateX(-0.36);
    visor.translate(0, 0.108, 0.125);
    const vent = new THREE.BoxGeometry(0.03, 0.012, 0.16);
    vent.translate(0, 0.142, -0.01);
    const mouth = new THREE.BoxGeometry(0.07, 0.03, 0.02);
    mouth.translate(0, -0.082, 0.152);
    this.head.add(new THREE.Mesh(merge([paint(shell, kit.helmet), paint(chin, kit.helmet), paint(visor, kit.helmet), paint(vent, 0x15161a), paint(mouth, 0x15161a)]), m.shell));
    const strap = new THREE.TorusGeometry(0.1245, 0.011, 6, 26);
    strap.rotateX(Math.PI / 2);
    strap.scale(0.97, 1.35, 1.16);
    strap.translate(0, 0.0, -0.008);
    const neck = new THREE.CylinderGeometry(0.05, 0.058, 0.12, 10);
    neck.translate(0, -0.13, -0.02);
    this.head.add(new THREE.Mesh(merge([paint(strap, 0x15161a), paint(neck, 0x1a1b1e)]), m.cloth));
    const lens = new THREE.SphereGeometry(1, 16, 10);
    lens.scale(0.09, 0.044, 0.04);
    lens.translate(0, -0.004, 0.11);
    this.head.add(new THREE.Mesh(lens, m.lens));
    const frame = new THREE.SphereGeometry(1, 16, 10);
    frame.scale(0.097, 0.052, 0.036);
    frame.translate(0, -0.004, 0.103);
    this.head.add(new THREE.Mesh(paint(frame, kit.accent), m.cloth));
    this.rider.add(this.head);
  }

  // ------------------------------------------------------------------------------------------------
  // Posing
  // ------------------------------------------------------------------------------------------------

  /** Pose the bike and rider from a physics snapshot. */
  update(p: BikePose, dt: number): void {
    const sp = this.spec;
    const L = sp.wheelbase;
    const a = L * 0.47 - p.shift;
    const hc = COM_HEIGHT - 0.12 * p.crouch;
    const R = sp.wheelRadius;

    // Body space -> world. On the ground the bike leans about the tyre contact line.
    const comp = (p.travelR + p.absorbR + p.travelF + p.absorbF) * 0.5;
    const pivotY = lerp(-(hc + R) + comp, 0, p.air);
    const roll = p.lean + p.whip * 0.5;
    const whipYaw = p.whip * 0.62;
    const zf = (L - a) * 0.6;
    const bm = this.body.matrix;
    bm.makeRotationY(p.yaw);
    bm.multiply(tM.makeRotationX(-p.pitch));
    bm.multiply(tM.makeTranslation(0, pivotY, 0));
    bm.multiply(tM.makeRotationZ(-roll));
    bm.multiply(tM.makeTranslation(0, -pivotY, 0));
    if (whipYaw !== 0) {
      bm.multiply(tM.makeTranslation(0, 0, zf));
      bm.multiply(tM.makeRotationY(whipYaw));
      bm.multiply(tM.makeTranslation(0, 0, -zf));
    }
    bm.premultiply(tM.makeTranslation(p.x, p.y, p.z));
    this.poseBike(p, a, hc);
    this.body.matrixWorldNeedsUpdate = true;
    this.group.updateMatrixWorld(true);
    this.poseRider(p, dt);
  }

  /** Internal state of the bike: suspension, steering, wheels, drivetrain. */
  private poseBike(p: BikePose, a: number, hc: number): void {
    const sp = this.spec;
    const L = sp.wheelbase;
    this.frame.position.set(0, -hc + p.absorbR, -a);
    this.frame.rotation.x = -Math.atan2(p.absorbF - p.absorbR, L);
    let whipAng = 0;
    let barAng = 0;
    if (p.trick === TRICK_TAILWHIP) whipAng = TAU * p.trickPhase;
    if (p.trick === TRICK_BARSPIN) barAng = TAU * p.trickPhase;
    this.whipGroup.quaternion.setFromAxisAngle(this.us, whipAng);
    this.front.rotation.y = p.steer - p.whip * 0.5 + barAng - whipAng;
    this.lowers.position.y = p.travelF / Math.sin(this.headAngle);

    // Rear suspension.
    let axY = 0;
    let axZ = 0;
    if (this.fullSus) {
      const dy = -this.pivot.y;
      const dz = -this.pivot.z;
      const len = Math.hypot(dy, dz);
      const a0 = Math.asin(clamp(dy / len, -1, 1));
      const a1 = Math.asin(clamp((dy + p.travelR) / len, -1, 1));
      const d = a1 - a0;
      this.swing.rotation.x = d;
      axY = this.pivot.y + Math.sin(a1) * len;
      axZ = this.pivot.z - Math.cos(a1) * len;
      // Shock between the down tube mount and the moving eye on the swingarm.
      const ey = this.eye0.y - this.pivot.y;
      const ez = this.eye0.z - this.pivot.z;
      const c = Math.cos(d);
      const s = Math.sin(d);
      tC.set(0, this.pivot.y + ey * c - ez * s, this.pivot.z + ey * s + ez * c);
      tD.subVectors(tC, this.shockMount);
      const ex = tE.set(1, 0, 0);
      if (this.shockBody && this.shockShaft) {
        setFrame(this.shockBody, this.shockMount, tD, ex);
        tD.multiplyScalar(-1);
        setFrame(this.shockShaft, tC, tD, ex);
        if (this.spring) {
          setFrame(this.spring, tC, tD, ex);
          this.spring.scale.set(1, Math.max(0.04, tD.length() - 0.03), 1);
        }
      }
    }

    // Wheels.
    const rates = [p.rateR, p.rateF];
    const spins = [p.spinR, p.spinF];
    for (let i = 0; i < 2; i++) {
      const w = this.wheels[i];
      w.spin.rotation.x = spins[i];
      if (this.ghost) continue;
      const b = smoothstep(9, 28, Math.abs(rates[i]));
      w.spokes.visible = b < 0.8;
      w.blur.visible = b > 0.02;
      (w.blurMat as THREE.MeshStandardMaterial).opacity = 0.2 * b;
      const fast = b > 0.55;
      w.tyre.material = fast ? this.mats.tyreFast : this.mats.tyre;
      w.rim.material = fast ? this.mats.rimFast : this.mats.rim;
    }

    // Drivetrain.
    this.cranks.rotation.x = p.crank;
    for (const pg of this.pedals) pg.rotation.x = -p.crank;
    const ex = tE.set(1, 0, 0);
    const single = sp.frame === 'jumper';
    tA.set(-0.052, this.bb.y + 0.076, this.bb.z);
    tB.set(-0.052, axY + (single ? 0.03 : 0.036), axZ).sub(tA);
    setFrame(this.chain[0], tA, tB, ex);
    this.chain[0].scale.y = tB.length();
    tA.set(-0.052, this.bb.y - 0.076, this.bb.z);
    if (single) tB.set(-0.052, axY - 0.03, axZ);
    else tB.set(-0.06, axY - 0.118, axZ + 0.036);
    tB.sub(tA);
    setFrame(this.chain[1], tA, tB, ex);
    this.chain[1].scale.y = tB.length();
  }

  private toBody(m: THREE.Object3D, out: V3): V3 {
    return out.setFromMatrixPosition(m.matrixWorld).applyMatrix4(this.inv);
  }

  /** Solve the rider's joints in body space, then draw them in world space. */
  private poseRider(p: BikePose, dt: number): void {
    const R = RIDER;
    const jb = this.jb;
    this.inv.copy(this.body.matrix).invert();
    const gripL = this.toBody(this.gripL, new THREE.Vector3());
    const gripR = this.toBody(this.gripR, new THREE.Vector3());
    const pedL = this.toBody(this.pedalL, new THREE.Vector3());
    const pedR = this.toBody(this.pedalR, new THREE.Vector3());
    const saddle = this.toBody(this.saddleM, new THREE.Vector3());

    const absorb = (p.absorbR + p.absorbF) * 0.5;
    const tk = p.trick !== 0 ? p.trickBlend : 0;
    const tr = p.trick;
    this.leanSmooth = dt > 0 ? lerp(this.leanSmooth, p.lean, 1 - Math.exp(-10 * dt)) : p.lean;
    this.lookSmooth = dt > 0 ? lerp(this.lookSmooth, p.look, 1 - Math.exp(-7 * dt)) : p.look;
    const leanS = Math.sin(this.leanSmooth) * (1 - p.air);

    // --- Pelvis and trunk -------------------------------------------------------------------------
    const pedal = p.pedalling * (1 - p.air);
    const bob = pedal * Math.sin(p.crank * 2) * 0.012;
    const sway = pedal * Math.sin(p.crank) * 0.028;
    const shiftBack = Math.max(p.shift, 0);
    const pelvis = new THREE.Vector3(sway - leanS * 0.085, 0.07 - 0.035 * p.crouch - 0.05 * pedal + bob - 0.2 * shiftBack + absorb * 0.08, -0.24 - 0.05 * p.crouch - 0.55 * p.shift - 0.2 * absorb);
    let tau = (50 + 13 * p.crouch + 50 * absorb + 7 * smoothstep(7, 17, p.speed) - 60 * shiftBack + 40 * Math.max(-p.shift, 0)) * DEG;
    if (tr === TRICK_NOHANDER) {
      tau = lerp(tau, 18 * DEG, tk);
      pelvis.y += 0.05 * tk;
      pelvis.z += 0.06 * tk;
    } else if (tr === TRICK_SUPERMAN) {
      tau = lerp(tau, 86 * DEG, tk);
      pelvis.y = lerp(pelvis.y, 0.36, tk);
      pelvis.z = lerp(pelvis.z, -0.42, tk);
    } else if (tr === TRICK_NOFOOTER) {
      pelvis.y += 0.05 * tk;
    } else if (tr === TRICK_TAILWHIP) {
      pelvis.y += 0.17 * tk;
      pelvis.z += 0.1 * tk;
      tau = lerp(tau, 42 * DEG, tk);
    } else if (tr === TRICK_BARSPIN) {
      tau = lerp(tau, 34 * DEG, tk);
    }
    // Stay off the saddle.
    if (tr !== TRICK_TAILWHIP) {
      const over = saddle.y + 0.115 - pelvis.y;
      if (over > 0 && Math.abs(pelvis.z - saddle.z) < 0.2) {
        pelvis.y += over * 0.7;
        pelvis.z -= over * 0.5;
      }
    }

    // Feet.
    const anL = jb[J.anL].copy(pedL).add(tC.set(0, 0.105, -0.03));
    const anR = jb[J.anR].copy(pedR).add(tC.set(0, 0.105, -0.03));
    let footFlat = 1;
    if (tk > 0) {
      if (tr === TRICK_SUPERMAN) {
        anL.lerp(tC.set(0.11, 0.03, -0.83).add(pelvis), tk);
        anR.lerp(tC.set(-0.11, 0.03, -0.83).add(pelvis), tk);
        footFlat = 1 - tk;
      } else if (tr === TRICK_NOFOOTER) {
        anL.lerp(tC.set(0.52, -0.5, 0.14).add(pelvis), tk);
        anR.lerp(tC.set(-0.52, -0.5, 0.14).add(pelvis), tk);
        footFlat = 1 - tk;
      } else if (tr === TRICK_TAILWHIP) {
        anL.lerp(tC.set(0.14, -0.5, 0.16).add(pelvis), tk);
        anR.lerp(tC.set(-0.14, -0.52, 0.02).add(pelvis), tk);
      }
    }
    // Keep the hips within reach of both feet.
    const legMax = (R.thigh + R.shin) * 0.985;
    for (let it = 0; it < 2; it++) {
      for (const s of [1, -1]) {
        const an = s > 0 ? anL : anR;
        tC.set(pelvis.x + s * R.hip, pelvis.y, pelvis.z);
        tD.subVectors(an, tC);
        const d = tD.length();
        if (d > legMax && !(tk > 0.5 && (tr === TRICK_SUPERMAN || tr === TRICK_NOFOOTER))) pelvis.addScaledVector(tD, (d - legMax) / d);
      }
    }

    // Chest from the pelvis; then pull it towards the bars until both hands reach.
    const chest = new THREE.Vector3();
    const upper = -leanS * 0.1 + sway * -0.4;
    const armMax = (R.upperArm + R.foreArm) * 0.985;
    const shYaw = (p.steer - p.whip * 0.5) * 0.3;
    const handsOn = !(tk > 0.02 && (tr === TRICK_NOHANDER || tr === TRICK_BARSPIN));
    const setChest = (): void => {
      chest.set(pelvis.x + upper, pelvis.y + Math.cos(tau) * R.torso, pelvis.z + Math.sin(tau) * R.torso);
    };
    setChest();
    const cy = Math.cos(shYaw);
    const sy = Math.sin(shYaw);
    const reach = handsOn ? 1 : 1 - tk;
    if (reach > 0.001) {
      for (let it = 0; it < 4; it++) {
        let worst = 0;
        let n = 0;
        tD.set(0, 0, 0);
        for (const s of [1, -1]) {
          const grip = s > 0 ? gripL : gripR;
          tC.set(chest.x + s * R.shoulder * cy, chest.y, chest.z - s * R.shoulder * sy);
          tA.subVectors(grip, tC);
          const d = tA.length();
          if (d > armMax) {
            tD.addScaledVector(tA, (d - armMax) / d);
            worst = Math.max(worst, d - armMax);
            n++;
          }
        }
        if (worst <= 0.002) break;
        // Rotate the trunk towards the bars, and let the hips follow if that is not enough.
        chest.addScaledVector(tD, reach / n);
        tA.subVectors(chest, pelvis);
        const len = tA.length();
        tau = Math.atan2(tA.z, tA.y);
        if (it >= 2) pelvis.addScaledVector(tA, (len - R.torso) / len);
        chest.copy(pelvis).addScaledVector(tA, R.torso / len);
      }
    }

    const hipL = jb[J.hipL].set(pelvis.x + R.hip, pelvis.y, pelvis.z);
    const hipR = jb[J.hipR].set(pelvis.x - R.hip, pelvis.y, pelvis.z);
    const shL = jb[J.shL].set(chest.x + R.shoulder * cy, chest.y, chest.z - R.shoulder * sy);
    const shR = jb[J.shR].set(chest.x - R.shoulder * cy, chest.y, chest.z + R.shoulder * sy);

    // Hands.
    const haL = jb[J.haL].copy(gripL);
    const haR = jb[J.haR].copy(gripR);
    if (tk > 0) {
      if (tr === TRICK_NOHANDER) {
        haL.lerp(tC.set(0.5, 0.26, -0.2).add(chest), tk);
        haR.lerp(tC.set(-0.5, 0.26, -0.2).add(chest), tk);
      } else if (tr === TRICK_BARSPIN) {
        haL.lerp(tC.set(0.25, -0.26, 0.26).add(chest), tk);
        haR.lerp(tC.set(-0.25, -0.26, 0.26).add(chest), tk);
      }
    }
    ik2(shL, haL, R.upperArm, R.foreArm, tC.set(0.8, 0.3, -0.5), jb[J.elL], haL);
    ik2(shR, haR, R.upperArm, R.foreArm, tC.set(-0.8, 0.3, -0.5), jb[J.elR], haR);
    ik2(hipL, anL, R.thigh, R.shin, tC.set(0.3, 0.25, 1), jb[J.knL], anL);
    ik2(hipR, anR, R.thigh, R.shin, tC.set(-0.3, 0.25, 1), jb[J.knR], anR);

    // Head: above the shoulders, held more upright than the trunk, looking where the bike is going.
    tA.subVectors(chest, pelvis).normalize();
    tB.copy(tA).multiplyScalar(0.55).add(tC.set(leanS * -0.25, 0.6, 0.22)).normalize();
    jb[J.head].copy(chest).addScaledVector(tA, 0.05).addScaledVector(tB, R.neck - 0.05);
    const lookYaw = this.lookSmooth - p.whip * 0.55;
    const fwd = new THREE.Vector3(Math.sin(lookYaw), -0.1 + (tr === TRICK_SUPERMAN ? 0.2 * tk : 0), Math.cos(lookYaw)).normalize();

    // To world space.
    const bm = this.body.matrix;
    for (let i = 0; i < JOINT_COUNT; i++) {
      tC.copy(jb[i]).applyMatrix4(bm);
      this.joints[i * 3] = tC.x;
      this.joints[i * 3 + 1] = tC.y;
      this.joints[i * 3 + 2] = tC.z;
    }
    fwd.transformDirection(bm);
    const up = new THREE.Vector3(-leanS * 0.5, 1, 0).normalize().transformDirection(bm);
    const fUp = new THREE.Vector3(0, 1, 0).transformDirection(bm);
    const fFwd = new THREE.Vector3(0, 0, 1).transformDirection(bm);
    this.drawRider(this.joints, fwd, up, footFlat, fUp, fFwd);
  }

  /**
   * Place the rider's body parts from world-space joints. With no head direction the head follows the
   * trunk (ragdoll); `footFlat` blends the shoes between "along the shin" and "flat on the pedal".
   */
  drawRider(j: Float32Array, headFwd?: V3, headUp?: V3, footFlat = 0, footUp?: V3, footFwd?: V3): void {
    const P = (i: number, out: V3): V3 => out.set(j[i * 3], j[i * 3 + 1], j[i * 3 + 2]);
    const hipL = P(J.hipL, new THREE.Vector3());
    const hipR = P(J.hipR, new THREE.Vector3());
    const shL = P(J.shL, new THREE.Vector3());
    const shR = P(J.shR, new THREE.Vector3());
    const pelvis = new THREE.Vector3().addVectors(hipL, hipR).multiplyScalar(0.5);
    const chest = new THREE.Vector3().addVectors(shL, shR).multiplyScalar(0.5);
    const side = new THREE.Vector3().subVectors(shL, shR).add(tA.subVectors(hipL, hipR));
    const spine = new THREE.Vector3().subVectors(chest, pelvis);
    setFrame(this.trunk, pelvis, spine, side);
    this.trunk.scale.y = clamp(spine.length() / RIDER.torso, 0.7, 1.3);
    const trunkFwd = new THREE.Vector3(0, 0, 1).applyQuaternion(this.trunk.quaternion);
    const trunkUp = new THREE.Vector3(0, 1, 0).applyQuaternion(this.trunk.quaternion);

    const a = new THREE.Vector3();
    const b = new THREE.Vector3();
    const c = new THREE.Vector3();
    const seg = (mesh: THREE.Object3D, from: V3, to: V3): void => {
      tB.subVectors(to, from);
      if (tB.lengthSq() < 1e-10) tB.set(0, -1, 0);
      mesh.position.copy(from);
      mesh.quaternion.setFromUnitVectors(Y_AXIS, tB.normalize());
    };
    for (let i = 0; i < 2; i++) {
      const sh = i === 0 ? shL : shR;
      P(i === 0 ? J.elL : J.elR, a);
      P(i === 0 ? J.haL : J.haR, b);
      seg(this.upperArm[i], sh, a);
      seg(this.foreArm[i], a, b);
      c.subVectors(b, a);
      setFrame(this.hand[i], b, c, side);
      const hip = i === 0 ? hipL : hipR;
      P(i === 0 ? J.knL : J.knR, a);
      P(i === 0 ? J.anL : J.anR, b);
      seg(this.thigh[i], hip, a);
      seg(this.shin[i], a, b);
      // Shoe: +Y up the shin, +Z towards the toes.
      c.subVectors(a, b).normalize();
      const up = new THREE.Vector3().copy(c);
      const fw = new THREE.Vector3().copy(trunkFwd).addScaledVector(trunkUp, 0.4);
      if (footFlat > 0 && footUp && footFwd) {
        up.lerp(footUp, footFlat).normalize();
        fw.lerp(footFwd, footFlat);
      }
      tC.crossVectors(up, fw);
      setFrame(this.shoe[i], b, up, tC);
    }
    // Head.
    P(J.head, a);
    const hu = headUp ? b.copy(headUp) : b.subVectors(a, chest).normalize();
    const hf = headFwd ? c.copy(headFwd) : c.copy(trunkFwd).addScaledVector(trunkUp, 0.35).normalize();
    tC.crossVectors(hu, hf);
    setFrame(this.head, a, hu, tC);
    this.headPos.copy(a);
    this.headDir.copy(hf).addScaledVector(hu, -hf.dot(hu)).normalize();
  }

  /** Drive the whole bike as a rigid body (crashes). `m` maps body space to world space. */
  setRigid(m: THREE.Matrix4): void {
    this.body.matrix.copy(m);
    this.body.matrixWorldNeedsUpdate = true;
  }

  /** Current body-space -> world matrix. */
  get bodyMatrix(): THREE.Matrix4 {
    return this.body.matrix;
  }

  setRiderVisible(v: boolean): void {
    this.rider.visible = v;
  }

  /** Hide the head for the first-person camera (it would fill the screen). */
  setHeadVisible(v: boolean): void {
    this.head.visible = v;
  }

  setLamp(on: boolean): void {
    if (this.mats.lamp) this.mats.lamp.emissiveIntensity = on ? 26 : 0;
  }

  /** World position and direction of the bar lamp. */
  lamp(pos: V3, dir: V3): void {
    this.lampM.getWorldPosition(pos);
    // The fork's local Z tilts up with the head angle; aim a little below level instead.
    const th = Math.PI / 2 - this.headAngle + 9 * DEG;
    dir.set(0, -Math.sin(th), Math.cos(th)).transformDirection(this.front.matrixWorld);
  }

  /** World positions of five points on the bike that pin down its pose: hubs, saddle and grips. */
  crashPoints(out: Float32Array): void {
    const list = [this.wheels[0].root, this.wheels[1].root, this.saddleM, this.gripL, this.gripR];
    for (let i = 0; i < list.length; i++) {
      list[i].getWorldPosition(tA);
      out[i * 3] = tA.x;
      out[i * 3 + 1] = tA.y;
      out[i * 3 + 2] = tA.z;
    }
  }

  /** World position of a wheel's axle (0 = rear, 1 = front). */
  wheelPos(i: number, out: V3): V3 {
    return this.wheels[i].root.getWorldPosition(out);
  }

  dispose(): void {
    this.gfx.removeCasters(this.group);
    this.group.parent?.remove(this.group);
    const mats = new Set<THREE.Material>();
    this.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) {
        m.geometry.dispose();
        mats.add(m.material as THREE.Material);
      }
    });
    for (const k of Object.values(this.mats)) if (k) mats.add(k as THREE.Material);
    for (const m of mats) m.dispose();
    for (const t of this.textures) t.dispose();
  }
}
