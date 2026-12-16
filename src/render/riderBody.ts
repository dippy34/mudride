// The rider's body: a chunky, flat-shaded figure skinned on the CPU from thirteen joints.
//
// One mesh holds the trunk, limbs, gloves, shoes and hip pack; its vertices are rewritten every frame
// from the joint positions, so limbs bend through their joints without gaps and the riding pose and
// the crash ragdoll both draw through the same path. The helmet is a second, rigid mesh so the
// first-person camera can hide it. Proportions are deliberately heroic: big helmet, thick forearms
// and calves, oversized gloves and shoes, so the figure still reads at chase-camera distance.
import * as THREE from 'three';
import { DEG, TAU, clamp } from '../core/math';
import { ART, ATLAS, SURF, SURF_V, Surf, V3, artU, artV, hexCss, liftHex, lumHex, merge, mixHex, rbox, surfU, sweep, tag, v } from './bikeGeo';
import { makeCanvas } from './textures';

export interface RiderKit {
  jersey: number;
  pants: number;
  helmet: number;
  accent: number;
  gloves: number;
  shoes: number;
  /** Race number shown on the plate and the back of the jersey. */
  plate: string;
}

export const DEFAULT_KIT: RiderKit = { jersey: 0xe8e4d8, pants: 0x23272e, helmet: 0xf2542d, accent: 0x1f9e8f, gloves: 0x16171a, shoes: 0x1b1c20, plate: '27' };

/** Segment lengths of the rider (m). Shared with the ragdoll. */
export const RIDER = { upperArm: 0.285, foreArm: 0.305, thigh: 0.42, shin: 0.42, torso: 0.5, shoulder: 0.19, hip: 0.1, neck: 0.2 };

export const J = { hipL: 0, hipR: 1, shL: 2, shR: 3, elL: 4, elR: 5, haL: 6, haR: 7, knL: 8, knR: 9, anL: 10, anR: 11, head: 12 } as const;
export const JOINT_COUNT = 13;

/** Height of the ankle joint above the sole of the shoe. */
export const ANKLE_HEIGHT = 0.098;

/** The kit as it is actually painted: lifted off black and a touch more saturated. */
export interface KitColors {
  jersey: number;
  accent: number;
  helmet: number;
  pants: number;
  gloves: number;
  shoes: number;
  pad: number;
  sock: number;
  sole: number;
  dark: number;
  /** Colour of the number printed on the jersey. */
  ink: number;
  lens: number;
}

export function kitColors(kit: RiderKit): KitColors {
  const jersey = liftHex(kit.jersey, 0.3);
  const accent = liftHex(kit.accent, 0.34);
  const pants = liftHex(kit.pants, 0.23);
  return {
    jersey,
    accent,
    helmet: liftHex(kit.helmet, 0.3),
    pants,
    // Gloves and shoes carry the accent colour, so hands and feet stay readable from behind.
    gloves: accent,
    shoes: accent,
    pad: lumHex(pants) > 0.32 ? 0x3a3d45 : 0x595d68,
    sock: 0xe4e0d4,
    sole: 0xd8d3c4,
    dark: 0x2a2d33,
    ink: lumHex(jersey) > 0.42 ? 0x2a2d33 : 0xf4f1e6,
    lens: mixHex(accent, 0xffffff, 0.25),
  };
}

/** Colours of the bike the rider is on; the race plate is painted to match it. */
export interface PlateColors {
  paint: number;
  accent: number;
}

/**
 * Paint the kit atlas: the jersey wrap and the race plate. Everything else stays white.
 * The jersey is one bold sash in the accent colour, over the left shoulder and down to the right
 * hip, front and back, with the race number across it.
 */
export function drawKitAtlas(kit: RiderKit, plate: PlateColors = { paint: kit.accent, accent: kit.helmet }): HTMLCanvasElement {
  const { canvas, ctx } = makeCanvas(ATLAS, ATLAS);
  const k = kitColors(kit);
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, ATLAS, ATLAS);

  // Jersey: u runs right round the trunk (0.25 left side, 0.5 back, 0.75 right side), v collar to hem.
  const t = ART.trunk;
  ctx.save();
  ctx.beginPath();
  ctx.rect(t.x, t.y, t.w, t.h);
  ctx.clip();
  ctx.fillStyle = hexCss(k.jersey);
  ctx.fillRect(t.x, t.y, t.w, t.h);
  ctx.fillStyle = hexCss(k.accent);
  const HALF = 0.115;
  const sash = (u0: number, u1: number): void => {
    ctx.beginPath();
    ctx.moveTo(t.x + (u0 - HALF) * t.w, t.y - 2);
    ctx.lineTo(t.x + (u0 + HALF) * t.w, t.y - 2);
    ctx.lineTo(t.x + (u1 + HALF) * t.w, t.y + t.h + 2);
    ctx.lineTo(t.x + (u1 - HALF) * t.w, t.y + t.h + 2);
    ctx.closePath();
    ctx.fill();
  };
  // Across the back, and the same sash carried on round the chest (drawn twice for the seam).
  sash(0.3, 0.7);
  sash(0.2, -0.2);
  sash(1.2, 0.8);
  // Race number across the back, outlined so it reads on both colours.
  ctx.translate(t.x + t.w / 2, t.y + t.h * 0.56);
  ctx.scale(0.74, 1);
  const light = lumHex(k.jersey) <= 0.42;
  ctx.font = '900 150px system-ui, "Arial Black", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  ctx.lineWidth = 16;
  ctx.strokeStyle = light ? hexCss(k.dark) : '#f6f3ea';
  ctx.strokeText(kit.plate, 0, 4);
  ctx.fillStyle = light ? '#f6f3ea' : hexCss(k.dark);
  ctx.fillText(kit.plate, 0, 4);
  ctx.restore();

  // Race plate: the bike's colour round a white number panel.
  const p = ART.plate;
  ctx.fillStyle = hexCss(liftHex(plate.paint, 0.3));
  ctx.fillRect(p.x, p.y, p.w, p.h);
  ctx.fillStyle = '#f4f3ee';
  ctx.beginPath();
  ctx.roundRect(p.x + 16, p.y + 30, p.w - 32, p.h - 52, 16);
  ctx.fill();
  ctx.fillStyle = hexCss(liftHex(plate.accent, 0.3));
  ctx.fillRect(p.x, p.y + p.h - 14, p.w, 14);
  ctx.fillStyle = hexCss(k.dark);
  ctx.font = '900 96px system-ui, "Arial Black", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(kit.plate, p.x + p.w / 2, p.y + 30 + (p.h - 52) / 2 + 6);
  return canvas;
}

// ----------------------------------------------------------------------------------------------------
// Skin topology
// ----------------------------------------------------------------------------------------------------

/** Sides of a limb and of the trunk. */
const NL = 8;
const NT = 12;

/** Collects the static side of the skinned mesh: colours, finishes and triangles. */
class SkinBuilder {
  col: number[] = [];
  uv: number[] = [];
  idx: number[] = [];
  n = 0;
  private c = new THREE.Color();

  vert(hex: number, surf: Surf, u = surfU(surf), w = SURF_V): number {
    this.c.setHex(hex);
    this.col.push(this.c.r, this.c.g, this.c.b);
    this.uv.push(u, w);
    return this.n++;
  }

  ring(n: number, hex: number, surf: Surf): number {
    const first = this.n;
    for (let i = 0; i < n; i++) this.vert(hex, surf);
    return first;
  }

  /** Quads between two rings of `n` vertices; `closed` joins the last vertex back to the first. */
  band(a: number, b: number, n: number, closed = true): void {
    const m = closed ? n : n - 1;
    for (let k = 0; k < m; k++) {
      const k1 = (k + 1) % n;
      this.idx.push(a + k, b + k, a + k1, a + k1, b + k, b + k1);
    }
  }

  /** Fan over the start (facing back along the limb) or the end of a ring; returns the hub vertex. */
  cap(ring: number, n: number, hex: number, surf: Surf, end: boolean): number {
    const c = this.vert(hex, surf);
    for (let k = 0; k < n; k++) {
      const k1 = (k + 1) % n;
      if (end) this.idx.push(c, ring + k1, ring + k);
      else this.idx.push(c, ring + k, ring + k1);
    }
    return c;
  }

  /** Append a finished (tagged) geometry as a rigid piece; returns its first vertex and local positions. */
  rigid(g: THREE.BufferGeometry): Rigid {
    const first = this.n;
    const pos = g.attributes.position.array as Float32Array;
    const col = g.attributes.color.array as Float32Array;
    const uv = g.attributes.uv.array as Float32Array;
    const count = g.attributes.position.count;
    for (let i = 0; i < count; i++) {
      this.col.push(col[i * 3], col[i * 3 + 1], col[i * 3 + 2]);
      this.uv.push(uv[i * 2], uv[i * 2 + 1]);
    }
    const index = g.index!.array;
    for (let i = 0; i < index.length; i++) this.idx.push(first + index[i]);
    this.n += count;
    const local = new Float32Array(pos);
    g.dispose();
    return { first, local };
  }
}

interface Rigid {
  first: number;
  local: Float32Array;
}

interface RingRef {
  first: number;
  /** Half-width along the hinge axis, and towards the inside and the outside of the joint. */
  rx: number;
  ri: number;
  ro: number;
}

/** A cross-section of a limb. `part`: 0 upper segment, 1-3 joint (start, middle, end), 4 lower segment. */
interface Station {
  part: number;
  /** Fraction of the segment (clear of the joint) and an extra offset along it in metres. */
  t: number;
  d: number;
  rings: RingRef[];
  /** Hub vertex of an end cap sitting on this station's centre, or -1. */
  hub: number;
}

interface Limb {
  stations: Station[];
  /** Radius the joint bends around, and the least length the joint takes up either side. */
  rho: number;
  dMin: number;
  hinge: THREE.Vector3;
}

interface TrunkRing {
  first: number;
  /** Position along the spine (0 hips, 1 shoulders) plus an offset in metres. */
  s: number;
  d: number;
  hw: number;
  df: number;
  db: number;
}

const COS8: number[] = [];
const SIN8: number[] = [];
for (let k = 0; k < NL; k++) {
  COS8.push(Math.cos((k / NL) * TAU));
  SIN8.push(Math.sin((k / NL) * TAU));
}
/** Trunk section: a squarish superellipse, started at the front so the atlas seam runs down the chest. */
const COST: number[] = [];
const SINT: number[] = [];
for (let k = 0; k <= NT; k++) {
  const a = Math.PI / 2 + (k / NT) * TAU;
  const c = Math.cos(a);
  const s = Math.sin(a);
  COST.push(Math.sign(c) * Math.pow(Math.abs(c), 0.78));
  SINT.push(Math.sign(s) * Math.pow(Math.abs(s), 0.78));
}

// Scratch vectors.
const T1 = new THREE.Vector3();
const T2 = new THREE.Vector3();
const H = new THREE.Vector3();
const TB = new THREE.Vector3();
const M = new THREE.Vector3();
const ZS = new THREE.Vector3();
const ZE = new THREE.Vector3();
const C = new THREE.Vector3();
const A1 = new THREE.Vector3();
const A2 = new THREE.Vector3();
const A3 = new THREE.Vector3();
const EX = new THREE.Vector3();
const EY = new THREE.Vector3();
const EZ = new THREE.Vector3();
const tM = new THREE.Matrix4();

function st(part: number, t: number, d: number, rings: RingRef[], hub = -1): Station {
  return { part, t, d, rings, hub };
}

export interface RiderDraw {
  /** Head direction and up vector (world). Without them the head follows the trunk (ragdoll). */
  headFwd?: V3;
  headUp?: V3;
  /** 0..1: how firmly the shoes are planted (otherwise they hang from the shins). */
  footFlat?: number;
  /** Up and toe directions of each planted shoe (world), left then right. */
  footUp?: V3[];
  footFwd?: V3[];
}

/** What an onboard camera needs out of its way: nothing, the head, or the head and trunk. */
export type OnboardView = 'none' | 'helmet' | 'chest';

export class RiderBody {
  readonly group = new THREE.Group();
  readonly body: THREE.Mesh;
  readonly head: THREE.Mesh;
  /** The arms and legs alone, shown in place of `body` for the chest camera. */
  readonly limbs: THREE.Mesh;
  /** World position and facing of the head after the last draw. */
  readonly headPos = new THREE.Vector3();
  readonly headDir = new THREE.Vector3(0, 0, 1);
  /** World position of the breastbone, and the way the chest faces. */
  readonly chestPos = new THREE.Vector3();
  readonly chestDir = new THREE.Vector3(0, 0, 1);

  private pos: Float32Array;
  private attr: THREE.BufferAttribute;
  private arms: Limb[] = [];
  private legs: Limb[] = [];
  private gloves: Rigid[] = [];
  private shoes: Rigid[] = [];
  private pack: Rigid;
  private trunk: TrunkRing[] = [];
  private trunkHub: number;
  private neck: number[] = [];
  private jp: THREE.Vector3[] = [];
  private origin = new THREE.Vector3();

  constructor(kit: RiderKit, mat: THREE.Material) {
    const k = kitColors(kit);
    const sb = new SkinBuilder();
    for (let i = 0; i < JOINT_COUNT; i++) this.jp.push(new THREE.Vector3());

    // --- Trunk: shorts, then the jersey hanging over them, then the collar and neck ---------------
    const plain = (hex: number, s: number, d: number, hw: number, df: number, db: number): TrunkRing => {
      const first = sb.n;
      for (let i = 0; i <= NT; i++) sb.vert(hex, SURF.cloth);
      const r = { first, s, d, hw, df, db };
      this.trunk.push(r);
      return r;
    };
    const printed = (b: number, s: number, d: number, hw: number, df: number, db: number): TrunkRing => {
      const first = sb.n;
      // The atlas is mirrored round the body so the number reads the right way from behind.
      for (let i = 0; i <= NT; i++) sb.vert(0xffffff, SURF.cloth, artU(ART.trunk, 1 - i / NT), artV(ART.trunk, b));
      const r = { first, s, d, hw, df, db };
      this.trunk.push(r);
      return r;
    };
    const join = (a: TrunkRing, b: TrunkRing): void => sb.band(a.first, b.first, NT + 1, false);
    const seat = plain(k.pants, 0, -0.085, 0.125, 0.07, 0.085);
    const hips = plain(k.pants, 0, 0, 0.192, 0.108, 0.128);
    const waist = plain(k.pants, 0.2, 0, 0.178, 0.106, 0.118);
    join(seat, hips);
    join(hips, waist);
    // Underside of the seat.
    this.trunkHub = sb.vert(k.pants, SURF.cloth);
    for (let i = 0; i < NT; i++) sb.idx.push(this.trunkHub, seat.first + i, seat.first + i + 1);
    const tuck = printed(1, 0.2, 0, 0.178, 0.106, 0.118);
    const hem = printed(1, 0.2, -0.012, 0.19, 0.116, 0.128);
    const belly = printed(0.66, 0.5, 0, 0.18, 0.12, 0.12);
    const chest = printed(0.36, 0.8, 0, 0.204, 0.13, 0.122);
    const yoke = printed(0.15, 1, 0, 0.192, 0.106, 0.11);
    const collar = printed(0, 1, 0.072, 0.092, 0.072, 0.08);
    join(tuck, hem);
    join(hem, belly);
    join(belly, chest);
    join(chest, yoke);
    join(yoke, collar);
    // Neck: a short dark tube up into the helmet.
    const n0 = sb.ring(NL, k.dark, SURF.cloth);
    const n1 = sb.ring(NL, k.dark, SURF.cloth);
    sb.band(n0, n1, NL);
    this.neck.push(n0, n1);
    // A small hip pack across the small of the back.
    this.pack = sb.rigid(merge([tag(rbox(0.18, 0.085, 0.07, 0.026), k.pad, SURF.cloth), tag(rbox(0.1, 0.03, 0.02, 0.008, 0, 0.012, -0.038), k.dark, SURF.cloth)]));
    // Everything so far is trunk; the chest camera draws only what follows.
    const trunkEnd = sb.idx.length;

    // --- Limbs ------------------------------------------------------------------------------------
    const R = (first: number, rx: number, ri = rx, ro = rx): RingRef => ({ first, rx, ri, ro });
    for (let side = 0; side < 2; side++) {
      // Arm: the sleeve on the sash's shoulder is in the accent colour, the other in the jersey's.
      {
        const sleeve = side === 0 ? k.accent : k.jersey;
        const a0 = sb.ring(NL, sleeve, SURF.cloth);
        const a1 = sb.ring(NL, sleeve, SURF.cloth);
        const hub0 = sb.cap(a0, NL, sleeve, SURF.cloth, false);
        sb.band(a0, a1, NL);
        const b0 = sb.ring(NL, sleeve, SURF.cloth);
        const b1 = sb.ring(NL, sleeve, SURF.cloth);
        const b2 = sb.ring(NL, sleeve, SURF.cloth);
        const b3 = sb.ring(NL, sleeve, SURF.cloth);
        const b4 = sb.ring(NL, sleeve, SURF.cloth);
        const b5 = sb.ring(NL, sleeve, SURF.cloth);
        const b6 = sb.ring(NL, sleeve, SURF.cloth);
        for (const [p, q] of [
          [b0, b1],
          [b1, b2],
          [b2, b3],
          [b3, b4],
          [b4, b5],
          [b5, b6],
        ])
          sb.band(p, q, NL);
        const c0 = sb.ring(NL, k.dark, SURF.cloth);
        const c1 = sb.ring(NL, k.dark, SURF.cloth);
        sb.band(b6, c0, NL);
        sb.band(c0, c1, NL);
        const hub1 = sb.cap(c1, NL, k.dark, SURF.cloth, true);
        this.arms.push({
          rho: 0.066,
          dMin: 0.03,
          hinge: new THREE.Vector3(),
          stations: [
            st(0, 0, -0.05, [], hub0),
            st(0, 0, -0.022, [R(a0, 0.05)]),
            st(0, 0, 0.04, [R(a1, 0.072), R(b0, 0.072)]),
            st(0, 0.6, 0, [R(b1, 0.062)]),
            st(1, 0, 0, [R(b2, 0.055)]),
            st(2, 0, 0, [R(b3, 0.056, 0.05, 0.06)]),
            st(3, 0, 0, [R(b4, 0.055)]),
            st(4, 0.3, 0, [R(b5, 0.057, 0.062, 0.055)]),
            st(4, 0.72, 0, [R(b6, 0.047), R(c0, 0.053)]),
            st(4, 0.94, 0, [R(c1, 0.05)]),
            st(4, 1, 0, [], hub1),
          ],
        });
      }
      // Leg: baggy shorts to above the knee, knee and shin guard, sock.
      {
        const a0 = sb.ring(NL, k.pants, SURF.cloth);
        const a1 = sb.ring(NL, k.pants, SURF.cloth);
        const a2 = sb.ring(NL, k.pants, SURF.cloth);
        const hub0 = sb.cap(a0, NL, k.pants, SURF.cloth, false);
        sb.band(a0, a1, NL);
        sb.band(a1, a2, NL);
        const p0 = sb.ring(NL, k.pad, SURF.plastic);
        const p1 = sb.ring(NL, k.pad, SURF.plastic);
        const p2 = sb.ring(NL, k.pad, SURF.plastic);
        const p3 = sb.ring(NL, k.pad, SURF.plastic);
        const p4 = sb.ring(NL, k.pad, SURF.plastic);
        const p5 = sb.ring(NL, k.pad, SURF.plastic);
        const p6 = sb.ring(NL, k.pad, SURF.plastic);
        for (const [p, q] of [
          [p0, p1],
          [p1, p2],
          [p2, p3],
          [p3, p4],
          [p4, p5],
          [p5, p6],
        ])
          sb.band(p, q, NL);
        const s0 = sb.ring(NL, k.sock, SURF.cloth);
        const s1 = sb.ring(NL, k.sock, SURF.cloth);
        sb.band(p6, s0, NL);
        sb.band(s0, s1, NL);
        const hub1 = sb.cap(s1, NL, k.sock, SURF.cloth, true);
        this.legs.push({
          rho: 0.08,
          dMin: 0.035,
          hinge: new THREE.Vector3(),
          stations: [
            st(0, 0, -0.04, [], hub0),
            st(0, 0, 0, [R(a0, 0.094, 0.104, 0.098)]),
            st(0, 0.45, 0, [R(a1, 0.094, 0.1, 0.098)]),
            st(0, 0.8, 0, [R(a2, 0.1), R(p0, 0.1)]),
            st(0, 0.8, 0.004, [R(p1, 0.072)]),
            st(1, 0, 0, [R(p2, 0.07, 0.068, 0.076)]),
            st(2, 0, 0, [R(p3, 0.072, 0.062, 0.09)]),
            st(3, 0, 0, [R(p4, 0.07, 0.07, 0.08)]),
            st(4, 0.3, 0, [R(p5, 0.066, 0.078, 0.072)]),
            st(4, 0.58, 0, [R(p6, 0.06, 0.068, 0.064), R(s0, 0.054, 0.062, 0.055)]),
            st(4, 0.93, 0, [R(s1, 0.048)]),
            st(4, 1, 0, [], hub1),
          ],
        });
      }
      // Glove: a faceted fist round the grip.
      {
        const g = new THREE.SphereGeometry(1, 7, 5);
        g.scale(0.06, 0.056, 0.06);
        g.translate(0, 0.012, 0);
        this.gloves.push(sb.rigid(tag(g, k.gloves, SURF.cloth)));
      }
      // Shoe: +Z to the toe, +Y up the shin, origin at the ankle.
      {
        const s = side === 0 ? 1 : -1;
        const parts = [
          tag(rbox(0.118, 0.03, 0.3, 0.012, 0, -ANKLE_HEIGHT + 0.015, 0.05), k.sole, SURF.rubber),
          tag(rbox(0.108, 0.07, 0.21, 0.03, s * 0.002, -0.05, 0.085), k.shoes, SURF.cloth),
          tag(rbox(0.104, 0.1, 0.13, 0.03, 0, -0.03, -0.025), k.shoes, SURF.cloth),
          tag(rbox(0.07, 0.016, 0.1, 0.006, 0, -0.008, 0.075, -0.34), k.dark, SURF.cloth),
        ];
        this.shoes.push(sb.rigid(merge(parts)));
      }
    }
    const geo = new THREE.BufferGeometry();
    this.pos = new Float32Array(sb.n * 3);
    this.attr = new THREE.BufferAttribute(this.pos, 3);
    this.attr.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('position', this.attr);
    // Flat shading takes its normals from screen-space derivatives; these only satisfy the shader.
    geo.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(sb.n * 3).fill(0.577), 3));
    geo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(sb.col), 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(sb.uv), 2));
    geo.setIndex(sb.idx);
    this.body = new THREE.Mesh(geo, mat);
    this.body.frustumCulled = false;
    // The same buffers again, drawn from the first limb triangle on.
    const limbGeo = new THREE.BufferGeometry();
    for (const name of ['position', 'normal', 'color', 'uv']) limbGeo.setAttribute(name, geo.getAttribute(name));
    limbGeo.setIndex(geo.index);
    limbGeo.setDrawRange(trunkEnd, sb.idx.length - trunkEnd);
    this.limbs = new THREE.Mesh(limbGeo, mat);
    this.limbs.frustumCulled = false;
    this.limbs.visible = false;
    this.limbs.userData.noShadow = true;
    this.head = new THREE.Mesh(buildHelmet(k), mat);
    this.group.add(this.body, this.limbs, this.head);
  }

  /**
   * Clear the view for an onboard camera. Hidden parts only leave the main view (layer 0): they stay
   * in the shadow pass, so the rider's shadow keeps its head and trunk.
   */
  setOnboard(view: OnboardView): void {
    if (view === 'none') this.head.layers.enable(0);
    else this.head.layers.disable(0);
    const chest = view === 'chest';
    if (chest) this.body.layers.disable(0);
    else this.body.layers.enable(0);
    this.limbs.visible = chest;
  }

  private ring(r: RingRef, c: V3, X: V3, Z: V3): void {
    const P = this.pos;
    let o = r.first * 3;
    for (let k = 0; k < NL; k++) {
      const x = COS8[k] * r.rx;
      const z = SIN8[k] * (SIN8[k] > 0 ? r.ri : r.ro);
      P[o++] = c.x + X.x * x + Z.x * z;
      P[o++] = c.y + X.y * x + Z.y * z;
      P[o++] = c.z + X.z * x + Z.z * z;
    }
  }

  private point(i: number, c: V3): void {
    this.pos[i * 3] = c.x;
    this.pos[i * 3 + 1] = c.y;
    this.pos[i * 3 + 2] = c.z;
  }

  private rigid(r: Rigid, o: V3, ex: V3, ey: V3, ez: V3): void {
    const P = this.pos;
    const L = r.local;
    let w = r.first * 3;
    for (let i = 0; i < L.length; i += 3) {
      const x = L[i];
      const y = L[i + 1];
      const z = L[i + 2];
      P[w++] = o.x + ex.x * x + ey.x * y + ez.x * z;
      P[w++] = o.y + ex.y * x + ey.y * y + ez.y * z;
      P[w++] = o.z + ex.z * x + ey.z * y + ez.z * z;
    }
  }

  /**
   * Skin one limb through A (shoulder/hip), B (elbow/knee) and C (hand/ankle). Leaves the hinge axis
   * in H, the lower segment's direction in T2 and the direction to the inside of the bend in ZE.
   */
  private limb(L: Limb, A: V3, B: V3, C3: V3, hint: V3): void {
    T1.subVectors(B, A);
    let l1 = T1.length();
    if (l1 < 1e-4) {
      T1.set(0, -1, 0);
      l1 = 1e-4;
    } else T1.multiplyScalar(1 / l1);
    T2.subVectors(C3, B);
    let l2 = T2.length();
    if (l2 < 1e-4) {
      T2.copy(T1);
      l2 = 1e-4;
    } else T2.multiplyScalar(1 / l2);
    H.crossVectors(T1, T2);
    const sinB = H.length();
    if (sinB > 0.05) {
      H.multiplyScalar(1 / sinB);
      L.hinge.copy(H);
    } else {
      // Nearly straight: keep bending the way it last did.
      H.copy(L.hinge.lengthSq() > 0.5 ? L.hinge : hint);
      H.addScaledVector(T1, -H.dot(T1));
      if (H.lengthSq() < 1e-6) H.set(T1.y, -T1.x, 0);
      if (H.lengthSq() < 1e-6) H.set(1, 0, 0);
      H.normalize();
    }
    const h = 0.5 * Math.acos(clamp(T1.dot(T2), -1, 1));
    TB.addVectors(T1, T2);
    if (TB.lengthSq() < 1e-6) TB.copy(T1);
    TB.normalize();
    M.crossVectors(H, TB);
    const dT = clamp(L.rho * Math.tan(Math.min(h, 1.45)), L.dMin, 0.36 * Math.min(l1, l2));
    const mid = dT * Math.tan(h * 0.5);
    ZS.crossVectors(H, T1);
    ZE.crossVectors(H, T2);
    for (const s of L.stations) {
      let Z = ZS;
      if (s.part === 0) C.copy(A).addScaledVector(T1, s.t * (l1 - dT) + s.d);
      else if (s.part === 1) C.copy(B).addScaledVector(T1, -dT);
      else if (s.part === 2) {
        C.copy(B).addScaledVector(M, mid);
        Z = M;
      } else if (s.part === 3) {
        C.copy(B).addScaledVector(T2, dT);
        Z = ZE;
      } else {
        C.copy(B).addScaledVector(T2, dT + s.t * (l2 - dT) + s.d);
        Z = ZE;
      }
      for (const r of s.rings) this.ring(r, C, H, Z);
      if (s.hub >= 0) this.point(s.hub, C);
    }
  }

  /** Rebuild the figure from world-space joints. */
  draw(j: Float32Array, o: RiderDraw = {}): void {
    const p = this.jp;
    // Work relative to the hips so the vertex buffer keeps its precision far from the origin.
    this.origin.set((j[0] + j[3]) * 0.5, (j[1] + j[4]) * 0.5, (j[2] + j[5]) * 0.5);
    for (let i = 0; i < JOINT_COUNT; i++) p[i].set(j[i * 3] - this.origin.x, j[i * 3 + 1] - this.origin.y, j[i * 3 + 2] - this.origin.z);
    const hipL = p[J.hipL];
    const hipR = p[J.hipR];
    const shL = p[J.shL];
    const shR = p[J.shR];

    // --- Trunk ------------------------------------------------------------------------------------
    // Spine from the middle of the hips to the middle of the shoulders, bowed towards the back.
    const pel = A1.addVectors(hipL, hipR).multiplyScalar(0.5);
    const top = A2.addVectors(shL, shR).multiplyScalar(0.5);
    const up = EY.subVectors(top, pel);
    const len = Math.max(up.length(), 1e-4);
    up.multiplyScalar(1 / len);
    const xh = T1.subVectors(hipL, hipR);
    if (xh.lengthSq() < 1e-8) xh.set(1, 0, 0);
    xh.normalize();
    const xs = T2.subVectors(shL, shR);
    if (xs.lengthSq() < 1e-8) xs.copy(xh);
    xs.normalize();
    // Forward of the trunk, from the average side-to-side axis.
    EX.addVectors(xh, xs);
    if (EX.lengthSq() < 1e-6) EX.copy(xh);
    EX.addScaledVector(up, -EX.dot(up));
    if (EX.lengthSq() < 1e-8) EX.set(up.y, -up.x, 0);
    EX.normalize();
    EZ.crossVectors(EX, up);
    const trunkFwd = this.tFwd.copy(EZ);
    const trunkUp = this.tUp.copy(up);
    const trunkX = this.tX.copy(EX);
    const bow = 0.055 * clamp(len / RIDER.torso, 0.6, 1.2);
    const ctrl = A3.copy(pel).lerp(top, 0.5).addScaledVector(trunkFwd, -bow);
    for (const r of this.trunk) {
      const s = r.s;
      const a = (1 - s) * (1 - s);
      const b = 2 * s * (1 - s);
      const c = s * s;
      C.set(pel.x * a + ctrl.x * b + top.x * c, pel.y * a + ctrl.y * b + top.y * c, pel.z * a + ctrl.z * b + top.z * c);
      // Tangent of the curve, and the cross-section's axes.
      TB.set(2 * (1 - s) * (ctrl.x - pel.x) + 2 * s * (top.x - ctrl.x), 2 * (1 - s) * (ctrl.y - pel.y) + 2 * s * (top.y - ctrl.y), 2 * (1 - s) * (ctrl.z - pel.z) + 2 * s * (top.z - ctrl.z)).normalize();
      C.addScaledVector(TB, r.d);
      H.copy(xh).lerp(xs, clamp(s, 0, 1));
      H.addScaledVector(TB, -H.dot(TB));
      if (H.lengthSq() < 1e-8) H.copy(trunkX);
      H.normalize();
      M.crossVectors(H, TB);
      const P = this.pos;
      let w = r.first * 3;
      for (let k = 0; k <= NT; k++) {
        const x = COST[k] * r.hw;
        const z = SINT[k] * (SINT[k] > 0 ? r.df : r.db);
        P[w++] = C.x + H.x * x + M.x * z;
        P[w++] = C.y + H.y * x + M.y * z;
        P[w++] = C.z + H.z * x + M.z * z;
      }
      if (r === this.trunk[0]) this.point(this.trunkHub, C.addScaledVector(TB, -0.025));
      else if (r === this.trunk[2]) {
        // Hip pack rides on the small of the back.
        C.addScaledVector(M, -(r.db + 0.022)).addScaledVector(TB, 0.015);
        this.rigid(this.pack, C, H, TB, M);
      }
    }

    // --- Head -------------------------------------------------------------------------------------
    const head = p[J.head];
    const hu = this.hUp;
    if (o.headUp) hu.copy(o.headUp);
    else hu.subVectors(head, top);
    if (hu.lengthSq() < 1e-8) hu.copy(trunkUp);
    hu.normalize();
    const hf = this.hFwd;
    if (o.headFwd) hf.copy(o.headFwd);
    else hf.copy(trunkFwd).addScaledVector(trunkUp, 0.35);
    hf.addScaledVector(hu, -hf.dot(hu));
    if (hf.lengthSq() < 1e-8) hf.copy(trunkFwd).addScaledVector(hu, -trunkFwd.dot(hu));
    hf.normalize();
    EX.crossVectors(hu, hf);
    tM.makeBasis(EX, hu, hf);
    this.head.quaternion.setFromRotationMatrix(tM);
    this.head.position.copy(head).add(this.origin);
    this.headPos.copy(this.head.position);
    this.headDir.copy(hf);
    this.chestPos.copy(top).addScaledVector(trunkFwd, 0.12).addScaledVector(trunkUp, -0.1).add(this.origin);
    this.chestDir.copy(trunkFwd);
    // Neck, from the collar up into the helmet.
    {
      const r0: RingRef = { first: this.neck[0], rx: 0.068, ri: 0.068, ro: 0.068 };
      const r1: RingRef = { first: this.neck[1], rx: 0.07, ri: 0.07, ro: 0.07 };
      C.copy(top).addScaledVector(trunkUp, 0.055);
      A3.copy(head).addScaledVector(hu, -0.1);
      TB.subVectors(A3, C);
      if (TB.lengthSq() < 1e-8) TB.copy(trunkUp);
      TB.normalize();
      H.copy(trunkX).addScaledVector(TB, -trunkX.dot(TB)).normalize();
      M.crossVectors(H, TB);
      this.ring(r0, C, H, M);
      this.ring(r1, A3, H, M);
    }

    // --- Limbs ------------------------------------------------------------------------------------
    const flat = o.footFlat ?? 0;
    for (let i = 0; i < 2; i++) {
      const s = i === 0 ? 1 : -1;
      // Arm.
      A3.copy(trunkX).multiplyScalar(-s);
      this.limb(this.arms[i], i === 0 ? shL : shR, p[i === 0 ? J.elL : J.elR], p[i === 0 ? J.haL : J.haR], A3);
      this.rigid(this.gloves[i], p[i === 0 ? J.haL : J.haR], H, T2, ZE);
      // Leg.
      A3.copy(trunkX).multiplyScalar(s);
      const an = p[i === 0 ? J.anL : J.anR];
      this.limb(this.legs[i], i === 0 ? hipL : hipR, p[i === 0 ? J.knL : J.knR], an, A3);
      // Shoe: hanging, the toes point away from the back of the knee and droop a little.
      EY.copy(T2).multiplyScalar(-1);
      EZ.copy(ZE).multiplyScalar(-1).addScaledVector(T2, 0.3);
      if (flat > 0 && o.footUp && o.footFwd) {
        EY.lerp(o.footUp[i], flat);
        EZ.lerp(o.footFwd[i], flat);
      }
      if (EY.lengthSq() < 1e-8) EY.set(0, 1, 0);
      EY.normalize();
      EZ.addScaledVector(EY, -EZ.dot(EY));
      if (EZ.lengthSq() < 1e-8) EZ.copy(trunkFwd).addScaledVector(EY, -trunkFwd.dot(EY));
      EZ.normalize();
      EX.crossVectors(EY, EZ);
      this.rigid(this.shoes[i], an, EX, EY, EZ);
    }

    this.body.position.copy(this.origin);
    this.limbs.position.copy(this.origin);
    this.attr.needsUpdate = true;
  }

  private tFwd = new THREE.Vector3();
  private tUp = new THREE.Vector3();
  private tX = new THREE.Vector3();
  private hUp = new THREE.Vector3();
  private hFwd = new THREE.Vector3();
}

/** Full-face helmet with a short peak, goggles and a stripe over the crown; about a fifth of the rider's height. */
function buildHelmet(k: KitColors): THREE.BufferGeometry {
  const G: THREE.BufferGeometry[] = [];
  const RX = 0.162;
  const RY = 0.17;
  const RZ = 0.19;
  const CY = 0.012;
  const CZ = -0.008;
  const shell = new THREE.SphereGeometry(1, 10, 7);
  shell.scale(RX, RY, RZ);
  shell.translate(0, CY, CZ);
  G.push(tag(shell, k.helmet, SURF.shell));
  // Chin bar, wrapped round from cheek to cheek.
  const chin = [v(0.124, -0.078, 0.01), v(0.114, -0.098, 0.12), v(0.072, -0.11, 0.204), v(0, -0.114, 0.238), v(-0.072, -0.11, 0.204), v(-0.114, -0.098, 0.12), v(-0.124, -0.078, 0.01)];
  G.push(tag(sweep(chin, 0.05, 0.03, { seg: 6, power: 2.6, hint: v(0, 1, 0) }), k.helmet, SURF.shell));
  G.push(tag(rbox(0.08, 0.032, 0.02, 0.006, 0, -0.114, 0.258), k.dark, SURF.plastic));
  // The face opening, goggles and their mirrored lens.
  G.push(tag(rbox(0.22, 0.11, 0.1, 0.02, 0, -0.022, 0.1), k.dark, SURF.cloth));
  G.push(tag(rbox(0.23, 0.096, 0.05, 0.022, 0, -0.004, 0.156), k.dark, SURF.plastic));
  G.push(tag(rbox(0.196, 0.066, 0.022, 0.012, 0, -0.002, 0.181), k.lens, SURF.lens));
  // Goggle strap right round the back of the helmet.
  const strap: V3[] = [];
  for (let i = 0; i <= 10; i++) {
    const th = (36 + (i / 10) * 288) * DEG;
    strap.push(v(Math.sin(th) * (RX + 0.008), 0.004, Math.cos(th) * (RZ + 0.008) + CZ));
  }
  G.push(tag(sweep(strap, 0.024, 0.007, { seg: 8, power: 6, hint: v(0, 1, 0) }), k.dark, SURF.cloth));
  // One broad stripe over the crown, brow to nape, in the accent colour.
  const stripe: V3[] = [];
  for (let i = 0; i <= 8; i++) {
    const ph = (-52 + (i / 8) * 172) * DEG;
    stripe.push(v(0, CY + Math.cos(ph) * (RY + 0.006), CZ - Math.sin(ph) * (RZ + 0.006)));
  }
  G.push(tag(sweep(stripe, 0.036, 0.007, { seg: 8, power: 6 }), k.accent, SURF.shell));
  // Short peak.
  G.push(tag(sweep([v(0, 0.094, 0.08), v(0, 0.108, 0.17), v(0, 0.116, 0.246)], [0.124, 0.114, 0.098], [0.014, 0.011, 0.008], { seg: 8, power: 6 }), mixHex(k.helmet, k.dark, 0.15), SURF.shell));
  return merge(G);
}
