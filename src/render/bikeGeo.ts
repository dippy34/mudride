// Geometry toolkit for the bike and rider, plus the shared surface palette.
//
// The whole bike and rider are drawn with ONE material. Albedo comes from vertex colours (times the
// kit atlas, which is white outside its artwork); gloss, metalness and clearcoat come from a tiny
// lookup texture addressed by UV. Parts with different finishes can therefore be merged into one mesh
// per rigid group, which keeps the most visible object in the game at about twenty draw calls.
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { TAU } from '../core/math';

export type V3 = THREE.Vector3;

export function v(x: number, y: number, z: number): V3 {
  return new THREE.Vector3(x, y, z);
}

/** Surface finishes. The number is the swatch index in the lookup texture. */
export const SURF = {
  paint: 0,
  accent: 1,
  black: 2,
  steel: 3,
  stanchion: 4,
  rubber: 5,
  cloth: 6,
  shell: 7,
  lens: 8,
  plastic: 9,
  ano: 10,
  print: 11,
  satin: 12,
} as const;
export type Surf = (typeof SURF)[keyof typeof SURF];

/** [clearcoat, roughness, metalness] per finish. */
const SURF_PARAMS: [number, number, number][] = [
  [0.9, 0.44, 0.2], // paint under clearcoat
  [0.7, 0.42, 0.15], // accent paint
  [0, 0.46, 0.6], // black anodised alloy
  [0, 0.3, 1], // raw metal
  [0, 0.15, 1], // fork stanchion
  [0, 0.9, 0], // rubber
  [0, 0.84, 0], // cloth
  [0.95, 0.34, 0.05], // helmet shell
  [1, 0.06, 0.95], // mirrored lens
  [0, 0.6, 0], // matte plastic
  [0, 0.32, 0.9], // colour anodised alloy
  [0, 0.62, 0], // printed plate
  [0.3, 0.5, 0.15], // satin (carbon look)
];

export const ATLAS = 512;
const SWATCHES = 16;
const LOOKUP = 64;

/** Atlas rectangles (pixels, y down) that hold artwork. The bottom 32 rows stay white: swatches. */
export const ART = {
  /** The jersey, unwrapped right round the trunk (seam down the front, back in the middle). */
  trunk: { x: 0, y: 0, w: 512, h: 320 },
  /** The race plate on the bars. */
  plate: { x: 0, y: 320, w: 192, h: 160 },
} as const;
export type ArtRect = { x: number; y: number; w: number; h: number };
/** Artwork is drawn this far inside its rectangle so mip levels do not bleed across regions. */
export const ART_PAD = 4;

/** UV of a point in an art rectangle: `a` across (0..1), `b` down (0..1). */
export function artU(r: ArtRect, a: number): number {
  return (r.x + ART_PAD + a * (r.w - 2 * ART_PAD)) / ATLAS;
}
export function artV(r: ArtRect, b: number): number {
  return 1 - (r.y + ART_PAD + b * (r.h - 2 * ART_PAD)) / ATLAS;
}

/** The finish lookup: R clearcoat, G roughness, B metalness. Same UV space as the atlas. */
export function makeSurfaceLookup(): THREE.DataTexture {
  const data = new Uint8Array(LOOKUP * LOOKUP * 4);
  const cloth = SURF_PARAMS[SURF.cloth];
  for (let i = 0; i < LOOKUP * LOOKUP; i++) {
    data[i * 4] = Math.round(cloth[0] * 255);
    data[i * 4 + 1] = Math.round(cloth[1] * 255);
    data[i * 4 + 2] = Math.round(cloth[2] * 255);
    data[i * 4 + 3] = 255;
  }
  const put = (col: number, row: number, p: [number, number, number]): void => {
    const o = (row * LOOKUP + col) * 4;
    data[o] = Math.round(p[0] * 255);
    data[o + 1] = Math.round(p[1] * 255);
    data[o + 2] = Math.round(p[2] * 255);
  };
  // Swatches along the bottom (v = 0 is the first row of a data texture).
  const sw = LOOKUP / SWATCHES;
  for (let s = 0; s < SURF_PARAMS.length; s++) for (let y = 0; y < sw; y++) for (let x = 0; x < sw; x++) put(s * sw + x, y, SURF_PARAMS[s]);
  // The number plate is printed plastic.
  const k = LOOKUP / ATLAS;
  const pr = ART.plate;
  for (let y = Math.floor((ATLAS - pr.y - pr.h) * k); y < Math.ceil((ATLAS - pr.y) * k); y++) for (let x = Math.floor(pr.x * k); x < Math.ceil((pr.x + pr.w) * k); x++) put(x, y, SURF_PARAMS[SURF.print]);
  const tex = new THREE.DataTexture(data, LOOKUP, LOOKUP, THREE.RGBAFormat);
  tex.colorSpace = THREE.NoColorSpace;
  tex.magFilter = tex.minFilter = THREE.NearestFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

export function surfU(s: Surf): number {
  return (s + 0.5) / SWATCHES;
}
export const SURF_V = 0.5 / SWATCHES;

const tmpC = new THREE.Color();

/** Give a geometry its flat colour and finish. Every part goes through here before merging. */
export function tag(g: THREE.BufferGeometry, hex: number, surf: Surf): THREE.BufferGeometry {
  const n = g.attributes.position.count;
  tmpC.setHex(hex);
  const col = new Float32Array(n * 3);
  const uv = new Float32Array(n * 2);
  const u = surfU(surf);
  for (let i = 0; i < n; i++) {
    col[i * 3] = tmpC.r;
    col[i * 3 + 1] = tmpC.g;
    col[i * 3 + 2] = tmpC.b;
    uv[i * 2] = u;
    uv[i * 2 + 1] = SURF_V;
  }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  if (!g.attributes.normal) g.computeVertexNormals();
  if (!g.index) {
    const idx: number[] = [];
    for (let i = 0; i < n; i++) idx.push(i);
    g.setIndex(idx);
  }
  return g;
}

export function merge(list: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const g = mergeGeometries(list, false);
  if (!g) throw new Error('bike: geometry merge failed');
  for (const l of list) l.dispose();
  return g;
}

// ----------------------------------------------------------------------------------------------------
// Colour helpers (sRGB hex in, sRGB hex out)
// ----------------------------------------------------------------------------------------------------

export function hexCss(hex: number): string {
  return `#${hex.toString(16).padStart(6, '0')}`;
}

export function mixHex(a: number, b: number, t: number): number {
  const ar = (a >> 16) & 255;
  const ag = (a >> 8) & 255;
  const ab = a & 255;
  const r = Math.round(ar + (((b >> 16) & 255) - ar) * t);
  const g = Math.round(ag + (((b >> 8) & 255) - ag) * t);
  const bl = Math.round(ab + ((b & 255) - ab) * t);
  return (r << 16) | (g << 8) | bl;
}

/** Perceived lightness 0..1 of an sRGB colour. */
export function lumHex(hex: number): number {
  return (0.2126 * ((hex >> 16) & 255) + 0.7152 * ((hex >> 8) & 255) + 0.0722 * (hex & 255)) / 255;
}

/**
 * Lift a colour to a minimum lightness and nudge its saturation up. Parts in tree shade only get sky
 * light, so anything close to black would turn the bike and rider into a silhouette.
 */
export function liftHex(hex: number, minL = 0.2, sat = 1.12): number {
  const r = ((hex >> 16) & 255) / 255;
  const g = ((hex >> 8) & 255) / 255;
  const b = (hex & 255) / 255;
  const mx = Math.max(r, g, b);
  const mn = Math.min(r, g, b);
  let l = (mx + mn) / 2;
  const d = mx - mn;
  let s = d < 1e-5 ? 0 : d / (1 - Math.abs(2 * l - 1));
  let h = 0;
  if (d >= 1e-5) {
    if (mx === r) h = ((g - b) / d + 6) % 6;
    else if (mx === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
  }
  l = Math.max(l, minL);
  if (s > 0.12) s = Math.min(1, s * sat);
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs((h % 2) - 1));
  const m = l - c / 2;
  const k = Math.floor(h) % 6;
  const rgb = k === 0 ? [c, x, 0] : k === 1 ? [x, c, 0] : k === 2 ? [0, c, x] : k === 3 ? [0, x, c] : k === 4 ? [x, 0, c] : [c, 0, x];
  const q = (u: number): number => Math.round(Math.max(0, Math.min(1, u + m)) * 255);
  return (q(rgb[0]) << 16) | (q(rgb[1]) << 8) | q(rgb[2]);
}

// ----------------------------------------------------------------------------------------------------
// Primitives
// ----------------------------------------------------------------------------------------------------

const Y_AXIS = new THREE.Vector3(0, 1, 0);

/** Tapered round tube from a to b. `sx` squashes it sideways. */
export function tube(a: V3, b: V3, r0: number, r1 = r0, seg = 10, sx = 1, open = false): THREE.BufferGeometry {
  const d = new THREE.Vector3().subVectors(b, a);
  const len = d.length();
  const g = new THREE.CylinderGeometry(r1, r0, len, seg, 1, open);
  if (sx !== 1) g.scale(sx, 1, 1);
  g.translate(0, len / 2, 0);
  g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(Y_AXIS, d.normalize()));
  g.translate(a.x, a.y, a.z);
  return g;
}

/** Cylinder with its axis along X, centred on (x, y, z). `r0` is the radius at the +X end. */
export function cylX(r0: number, r1: number, len: number, x: number, y: number, z: number, seg = 14): THREE.BufferGeometry {
  const g = new THREE.CylinderGeometry(r0, r1, len, seg, 1, false);
  g.rotateZ(-Math.PI / 2);
  g.translate(x, y, z);
  return g;
}

/** Flat ring in the YZ plane at `x`, facing +X (or -X when `flip`). */
export function ringX(rIn: number, rOut: number, seg: number, x: number, flip = false): THREE.BufferGeometry {
  const g = new THREE.RingGeometry(rIn, rOut, seg, 1);
  g.rotateY(flip ? -Math.PI / 2 : Math.PI / 2);
  g.translate(x, 0, 0);
  return g;
}

/** Box with rounded edges ("pillow"), centred on (x, y, z), optionally pitched about X. */
export function rbox(w: number, h: number, d: number, r: number, x = 0, y = 0, z = 0, rx = 0): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(2, 2, 2, 3, 3, 3);
  const half = [w / 2, h / 2, d / 2];
  const rr = Math.min(r, half[0], half[1], half[2]) * 0.999;
  const pos = g.attributes.position as THREE.BufferAttribute;
  const nor = g.attributes.normal as THREE.BufferAttribute;
  const p = [0, 0, 0];
  const q = [0, 0, 0];
  for (let i = 0; i < pos.count; i++) {
    p[0] = pos.getX(i);
    p[1] = pos.getY(i);
    p[2] = pos.getZ(i);
    let len = 0;
    for (let k = 0; k < 3; k++) {
      const inner = half[k] - rr;
      const c = Math.abs(p[k]) > 0.5 ? Math.sign(p[k]) * half[k] : Math.sign(p[k]) * inner;
      q[k] = Math.max(-inner, Math.min(inner, c));
      p[k] = c - q[k];
      len += p[k] * p[k];
    }
    len = Math.sqrt(len) || 1;
    pos.setXYZ(i, q[0] + (p[0] / len) * rr, q[1] + (p[1] / len) * rr, q[2] + (p[2] / len) * rr);
    nor.setXYZ(i, p[0] / len, p[1] / len, p[2] / len);
  }
  if (rx) g.rotateX(rx);
  g.translate(x, y, z);
  return g;
}

/** Points of a quadratic Bezier, ends included. */
export function bez(p0: V3, p1: V3, p2: V3, n: number): V3[] {
  const out: V3[] = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const a = (1 - t) * (1 - t);
    const b = 2 * t * (1 - t);
    const c = t * t;
    out.push(new THREE.Vector3(p0.x * a + p1.x * b + p2.x * c, p0.y * a + p1.y * b + p2.y * c, p0.z * a + p1.z * b + p2.z * c));
  }
  return out;
}

/** Points along the straight line a -> b at the given fractions. */
export function along(a: V3, b: V3, ts: number[]): V3[] {
  return ts.map((t) => new THREE.Vector3().lerpVectors(a, b, t));
}

export interface SweepOpts {
  /** Sides of the cross-section. */
  seg?: number;
  /** Superellipse exponent: 2 is an ellipse, higher is boxier. */
  power?: number;
  /** Flat end caps (default true). */
  caps?: boolean;
  /** Direction the `w` axis of the section should follow (default +X). */
  hint?: V3;
}

/**
 * Sweep a rounded cross-section along a path. `w` is the half-size along the hint axis and `h` the
 * half-size along the other one; both may vary per path point. Used for every shaped frame tube.
 */
export function sweep(pts: V3[], w: number | number[], h: number | number[], o: SweepOpts = {}): THREE.BufferGeometry {
  const seg = o.seg ?? 10;
  const e = 2 / (o.power ?? 2);
  const caps = o.caps !== false;
  const n = pts.length;
  const pos: number[] = [];
  const nor: number[] = [];
  const idx: number[] = [];
  const T = new THREE.Vector3();
  const S = (o.hint ?? new THREE.Vector3(1, 0, 0)).clone();
  const N = new THREE.Vector3();
  const ends: number[][] = [];
  for (let i = 0; i < n; i++) {
    T.subVectors(pts[Math.min(i + 1, n - 1)], pts[Math.max(i - 1, 0)]).normalize();
    S.addScaledVector(T, -S.dot(T));
    if (S.lengthSq() < 1e-8) S.set(0, 1, 0).addScaledVector(T, -T.y);
    S.normalize();
    N.crossVectors(T, S);
    const wi = Math.max(1e-5, typeof w === 'number' ? w : w[i]);
    const hi = Math.max(1e-5, typeof h === 'number' ? h : h[i]);
    const p = pts[i];
    for (let k = 0; k < seg; k++) {
      const a = (k / seg) * TAU;
      const c = Math.cos(a);
      const s = Math.sin(a);
      const cx = Math.sign(c) * Math.pow(Math.abs(c), e) * wi;
      const sy = Math.sign(s) * Math.pow(Math.abs(s), e) * hi;
      pos.push(p.x + S.x * cx + N.x * sy, p.y + S.y * cx + N.y * sy, p.z + S.z * cx + N.z * sy);
      const nx = (Math.sign(c) * Math.pow(Math.abs(c), 2 - e)) / wi;
      const ny = (Math.sign(s) * Math.pow(Math.abs(s), 2 - e)) / hi;
      let x = S.x * nx + N.x * ny;
      let y = S.y * nx + N.y * ny;
      let z = S.z * nx + N.z * ny;
      const l = Math.hypot(x, y, z) || 1;
      x /= l;
      y /= l;
      z /= l;
      nor.push(x, y, z);
    }
    if (i === 0 || i === n - 1) ends.push([T.x, T.y, T.z]);
  }
  for (let i = 0; i < n - 1; i++) {
    for (let k = 0; k < seg; k++) {
      const a = i * seg + k;
      const b = i * seg + ((k + 1) % seg);
      const c = a + seg;
      const d = b + seg;
      idx.push(a, b, c, b, d, c);
    }
  }
  if (caps) {
    for (let end = 0; end < 2; end++) {
      const ring = end === 0 ? 0 : (n - 1) * seg;
      const t = ends[end];
      const sgn = end === 0 ? -1 : 1;
      const base = pos.length / 3;
      const p = pts[end === 0 ? 0 : n - 1];
      pos.push(p.x, p.y, p.z);
      nor.push(t[0] * sgn, t[1] * sgn, t[2] * sgn);
      for (let k = 0; k < seg; k++) {
        const o3 = (ring + k) * 3;
        pos.push(pos[o3], pos[o3 + 1], pos[o3 + 2]);
        nor.push(t[0] * sgn, t[1] * sgn, t[2] * sgn);
      }
      for (let k = 0; k < seg; k++) {
        const a = base + 1 + k;
        const b = base + 1 + ((k + 1) % seg);
        if (end === 0) idx.push(base, b, a);
        else idx.push(base, a, b);
      }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array((pos.length / 3) * 2), 2));
  g.setIndex(idx);
  return g;
}

/**
 * Surface of revolution about the X axis. The profile is a list of [x, radius] points walked
 * "over the top" from -X to +X for an outward-facing surface (reverse it for an inward-facing one).
 * `a0..a1` limits the angle (for coloured arcs); `j0..j1` limits the part of the profile that is
 * built, while normals still come from the whole profile so adjacent parts shade as one surface.
 */
export function revolveX(profile: [number, number][], seg: number, a0 = 0, a1 = TAU, j0 = 0, j1 = profile.length - 1): THREE.BufferGeometry {
  const full = Math.abs(a1 - a0 - TAU) < 1e-6;
  const cols = full ? seg : seg + 1;
  const pos: number[] = [];
  const nor: number[] = [];
  const idx: number[] = [];
  const m = profile.length;
  for (let j = j0; j <= j1; j++) {
    const pa = profile[Math.max(j - 1, 0)];
    const pb = profile[Math.min(j + 1, m - 1)];
    let tx = pb[0] - pa[0];
    let tr = pb[1] - pa[1];
    const tl = Math.hypot(tx, tr) || 1;
    tx /= tl;
    tr /= tl;
    const nx = -tr;
    const nr = tx;
    const x = profile[j][0];
    const r = profile[j][1];
    for (let i = 0; i < cols; i++) {
      const a = a0 + ((a1 - a0) * i) / seg;
      const s = Math.sin(a);
      const c = Math.cos(a);
      pos.push(x, r * s, r * c);
      nor.push(nx, nr * s, nr * c);
    }
  }
  const rows = j1 - j0;
  for (let j = 0; j < rows; j++) {
    for (let i = 0; i < seg; i++) {
      const i1 = full ? (i + 1) % seg : i + 1;
      const a = j * cols + i;
      const b = (j + 1) * cols + i;
      const c = j * cols + i1;
      const d = (j + 1) * cols + i1;
      idx.push(a, b, c, b, d, c);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array((pos.length / 3) * 2), 2));
  g.setIndex(idx);
  return g;
}

/** Raw indexed geometry with smooth normals (for hand-built parts such as tyre knobs). */
export function rawGeo(pos: number[], idx: number[]): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array((pos.length / 3) * 2), 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}
