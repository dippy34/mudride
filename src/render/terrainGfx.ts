// Terrain rendering: a continuous level-of-detail quadtree (vertex morphing, no cracks) displaced on the
// GPU from the simulation heightfield, and a layered procedural ground material.
import * as THREE from 'three';
import { clamp, lerp, smoothstep } from '../core/math';
import { LevelDef } from '../sim/levels';
import { Scatter } from '../sim/scatter';
import { CELL, FAR_CELL, FAR_N, Terrain } from '../sim/terrain';
import { Surface, Trail } from '../sim/trail';
import { Gfx } from './gfx';
import { GLSL_ATMOSPHERE, GLSL_GLOBALS, GLSL_LIGHTING, GLSL_NOISE, GlobalUniforms, linearColor, pickGlobals } from './shaderlib';
import { SPECIES } from './species';
import { makeDetailTexture } from './textures';

const GRID = 32;
const LEAF = 16;
const LEVELS = 10;
const MAX_NODES = 1400;

export interface TerrainTextures {
  height: THREE.DataTexture;
  normal: THREE.DataTexture;
  mask: THREE.DataTexture;
  /** Signed lateral distance from the trail centreline (128 = on it, 16 steps per metre). */
  lat: THREE.DataTexture;
  farHeight: THREE.DataTexture;
  farNormal: THREE.DataTexture;
  /** Tree cover 0..1 on the coarse (2 m) grid, for vegetation placement. */
  canopy: Float32Array;
  cnx: number;
  cnz: number;
}

/** Bake the GPU data for a terrain: heights, normals, ambient occlusion, sun shade and material masks. */
export function* buildTerrainTextures(terrain: Terrain, scatter: Scatter, level: LevelDef, sunDir: THREE.Vector3, trail: Trail): Generator<number, TerrainTextures, void> {
  const nx = terrain.nx;
  const nz = terrain.nz;
  const h = terrain.h;
  const C = 2;
  const cnx = Math.floor((nx - 1) * CELL / C) + 1;
  const cnz = Math.floor((nz - 1) * CELL / C) + 1;

  // --- Sun visibility on the coarse grid: march towards the sun over the heightfield ------------
  const shade = new Float32Array(cnx * cnz);
  const horiz = Math.hypot(sunDir.x, sunDir.z);
  const sx = sunDir.x / Math.max(horiz, 1e-4);
  const sz = sunDir.z / Math.max(horiz, 1e-4);
  const tanEl = sunDir.y / Math.max(horiz, 1e-4);
  for (let cz = 0; cz < cnz; cz++) {
    for (let cx = 0; cx < cnx; cx++) {
      const x = terrain.originX + cx * C;
      const z = terrain.originZ + cz * C;
      const y0 = terrain.heightAt(x, z) + 0.6;
      let vis = 1;
      if (tanEl < 3) {
        let d = 3;
        for (let k = 0; k < 46 && vis > 0; k++) {
          const hy = terrain.heightAnywhere(x + sx * d, z + sz * d);
          const ray = y0 + d * tanEl;
          const over = (hy - ray) / (d * 0.045 + 0.4);
          if (over > 0) vis = Math.min(vis, 1 - over);
          d *= 1.13;
          d += 1.5;
        }
      }
      shade[cz * cnx + cx] = clamp(vis, 0, 1);
    }
    if ((cz & 63) === 0) yield 0.25 * (cz / cnz);
  }

  // --- Canopy cover and canopy shadow blobs --------------------------------------------------------
  const canopy = new Float32Array(cnx * cnz);
  const cshade = new Float32Array(cnx * cnz).fill(1);
  const trees = scatter.trees;
  const species = level.env.trees;
  const splat = (arr: Float32Array, wx: number, wz: number, radius: number, amount: number, multiply: boolean): void => {
    const fx = (wx - terrain.originX) / C;
    const fz = (wz - terrain.originZ) / C;
    const r = radius / C;
    const x0 = Math.max(0, Math.floor(fx - r));
    const x1 = Math.min(cnx - 1, Math.ceil(fx + r));
    const z0 = Math.max(0, Math.floor(fz - r));
    const z1 = Math.min(cnz - 1, Math.ceil(fz + r));
    for (let iz = z0; iz <= z1; iz++) {
      for (let ix = x0; ix <= x1; ix++) {
        const dx = ix - fx;
        const dz = iz - fz;
        const q = 1 - (dx * dx + dz * dz) / (r * r);
        if (q <= 0) continue;
        const w = q * q * amount;
        const i = iz * cnx + ix;
        if (multiply) arr[i] *= 1 - w;
        else arr[i] = Math.min(1, arr[i] + w);
      }
    }
  };
  const invTan = 1 / Math.max(tanEl, 0.12);
  for (let i = 0; i < trees.count; i++) {
    const sp = SPECIES[species[trees.species[i]].species];
    const sc = trees.scale[i];
    const hgt = sp.height * sc;
    const rad = Math.max(1.2, sp.crown * sc);
    if (sp.kind !== 'cactus' && sp.kind !== 'dead') splat(canopy, trees.x[i], trees.z[i], rad * 1.55 + 1.5, 0.75, false);
    // Shadow of the crown, stretched away from the sun.
    const a0 = hgt * sp.crownBase;
    for (let k = 0; k < 4; k++) {
      const hh = lerp(a0, hgt * 0.92, (k + 0.5) / 4);
      const rr = rad * (sp.kind === 'conifer' ? 1.15 - 0.75 * ((k + 0.5) / 4) : 0.95) + 1.2;
      const off = Math.min(hh * invTan, 90);
      splat(cshade, trees.x[i] - sx * off, trees.z[i] - sz * off, rr + off * 0.05, sp.shade * 0.5, true);
    }
    if ((i & 8191) === 0) yield 0.25 + 0.15 * (i / Math.max(1, trees.count));
  }

  // --- Fine textures --------------------------------------------------------------------------------
  const normal = new Uint8Array(nx * nz * 4);
  const mask = new Uint8Array(nx * nz * 4);
  const coarse = (arr: Float32Array, ix: number, iz: number): number => {
    const fx = Math.min((ix * CELL) / C, cnx - 1.001);
    const fz = Math.min((iz * CELL) / C, cnz - 1.001);
    const x0 = Math.floor(fx);
    const z0 = Math.floor(fz);
    const tx = fx - x0;
    const tz = fz - z0;
    const i = z0 * cnx + x0;
    return lerp(lerp(arr[i], arr[i + 1], tx), lerp(arr[i + cnx], arr[i + cnx + 1], tx), tz);
  };
  const inv2 = 1 / (2 * CELL);
  for (let iz = 0; iz < nz; iz++) {
    const zm = Math.max(0, iz - 1);
    const zp = Math.min(nz - 1, iz + 1);
    const z3m = Math.max(0, iz - 3);
    const z3p = Math.min(nz - 1, iz + 3);
    const z9m = Math.max(0, iz - 9);
    const z9p = Math.min(nz - 1, iz + 9);
    for (let ix = 0; ix < nx; ix++) {
      const xm = Math.max(0, ix - 1);
      const xp = Math.min(nx - 1, ix + 1);
      const i = iz * nx + ix;
      const hc = h[i];
      const dx = (h[iz * nx + xp] - h[iz * nx + xm]) * inv2;
      const dz = (h[zp * nx + ix] - h[zm * nx + ix]) * inv2;
      const inv = 1 / Math.sqrt(dx * dx + dz * dz + 1);
      const o = i * 4;
      normal[o] = Math.round(127.5 + 127.5 * -dx * inv);
      normal[o + 1] = Math.round(127.5 + 127.5 * -dz * inv);
      normal[o + 2] = Math.round(255 * coarse(shade, ix, iz));
      // Cavity occlusion from two rings of neighbours.
      const x3m = Math.max(0, ix - 3);
      const x3p = Math.min(nx - 1, ix + 3);
      const x9m = Math.max(0, ix - 9);
      const x9p = Math.min(nx - 1, ix + 9);
      const a1 = (h[iz * nx + x3m] + h[iz * nx + x3p] + h[z3m * nx + ix] + h[z3p * nx + ix]) * 0.25 - hc;
      const a2 = (h[iz * nx + x9m] + h[iz * nx + x9p] + h[z9m * nx + ix] + h[z9p * nx + ix]) * 0.25 - hc;
      const occ = clamp(Math.max(0, a1) * 1.5 + Math.max(0, a2) * 0.4, 0, 0.62);
      normal[o + 3] = Math.round(255 * (1 - occ));
      mask[o] = terrain.tread[i];
      mask[o + 1] = terrain.surf[i] === Surface.Rock ? 255 : 0;
      mask[o + 2] = Math.round(255 * coarse(cshade, ix, iz));
      mask[o + 3] = Math.round(255 * coarse(canopy, ix, iz));
    }
    if ((iz & 127) === 0) yield 0.4 + 0.5 * (iz / nz);
  }

  const mkData = (data: Uint8Array | Float32Array, w: number, hh: number, fmt: THREE.PixelFormat, type: THREE.TextureDataType, linear: boolean, mips: boolean): THREE.DataTexture => {
    const t = new THREE.DataTexture(data, w, hh, fmt, type);
    t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
    t.magFilter = linear ? THREE.LinearFilter : THREE.NearestFilter;
    t.minFilter = linear ? (mips ? THREE.LinearMipmapLinearFilter : THREE.LinearFilter) : THREE.NearestFilter;
    t.generateMipmaps = mips;
    t.colorSpace = THREE.NoColorSpace;
    t.unpackAlignment = 1;
    t.needsUpdate = true;
    return t;
  };
  // --- Signed distance from the trail centreline, so ruts and edges can run along the trail -------
  const lat = new Uint8Array(nx * nz).fill(128);
  const loc = { s: 0, d: 0, dist: 0 };
  for (let iz = 0; iz < nz; iz++) {
    let hint = -1;
    for (let ix = 0; ix < nx; ix++) {
      const i = iz * nx + ix;
      if (terrain.tread[i] === 0) {
        hint = -1;
        continue;
      }
      const x = terrain.originX + ix * CELL;
      const z = terrain.originZ + iz * CELL;
      trail.locate(x, z, hint, loc);
      if (hint >= 0 && loc.dist > 4.5) trail.locate(x, z, -1, loc);
      hint = loc.s;
      lat[i] = clamp(Math.round(128 + loc.d * 16), 0, 255);
    }
  }
  const latTex = mkData(lat, nx, nz, THREE.RedFormat, THREE.UnsignedByteType, true, false);
  const height = mkData(h, nx, nz, THREE.RedFormat, THREE.FloatType, false, false);
  const normalTex = mkData(normal, nx, nz, THREE.RGBAFormat, THREE.UnsignedByteType, true, true);
  const maskTex = mkData(mask, nx, nz, THREE.RGBAFormat, THREE.UnsignedByteType, true, true);
  yield 0.92;

  // --- Far backdrop -------------------------------------------------------------------------------
  const fh = terrain.farH;
  const farN = new Uint8Array(FAR_N * FAR_N * 4);
  const fInv = 1 / (2 * FAR_CELL);
  for (let iz = 0; iz < FAR_N; iz++) {
    const zm = Math.max(0, iz - 1);
    const zp = Math.min(FAR_N - 1, iz + 1);
    for (let ix = 0; ix < FAR_N; ix++) {
      const xm = Math.max(0, ix - 1);
      const xp = Math.min(FAR_N - 1, ix + 1);
      const dx = (fh[iz * FAR_N + xp] - fh[iz * FAR_N + xm]) * fInv;
      const dz = (fh[zp * FAR_N + ix] - fh[zm * FAR_N + ix]) * fInv;
      const inv = 1 / Math.sqrt(dx * dx + dz * dz + 1);
      const o = (iz * FAR_N + ix) * 4;
      farN[o] = Math.round(127.5 + 127.5 * -dx * inv);
      farN[o + 1] = Math.round(127.5 + 127.5 * -dz * inv);
      // Far sun visibility: a short march is enough at this scale.
      let vis = 1;
      if (tanEl < 2.5) {
        const x = terrain.farOriginX + ix * FAR_CELL;
        const z = terrain.farOriginZ + iz * FAR_CELL;
        const y0 = fh[iz * FAR_N + ix] + 2;
        let d = 14;
        for (let k = 0; k < 22 && vis > 0; k++) {
          const hy = terrain.heightAnywhere(x + sx * d, z + sz * d);
          const over = (hy - (y0 + d * tanEl)) / (d * 0.05 + 2);
          if (over > 0) vis = Math.min(vis, 1 - over);
          d = d * 1.22 + 6;
        }
      }
      farN[o + 2] = Math.round(255 * clamp(vis, 0, 1));
      farN[o + 3] = 255;
    }
  }
  const farHeight = mkData(fh, FAR_N, FAR_N, THREE.RedFormat, THREE.FloatType, false, false);
  const farNormal = mkData(farN, FAR_N, FAR_N, THREE.RGBAFormat, THREE.UnsignedByteType, true, true);
  yield 1;
  return { height, normal: normalTex, mask: maskTex, lat: latTex, farHeight, farNormal, canopy, cnx, cnz };
}

/** GLSL: terrain height lookup (fine grid inside the play area, far backdrop outside). */
export const TERRAIN_HEIGHT_GLSL = /* glsl */ `
uniform highp sampler2D tHeight;
uniform highp sampler2D tFarHeight;
uniform vec4 uFineGrid;   // origin x, origin z, nx, nz
uniform vec4 uFarGrid;    // origin x, origin z, cell, n

float fineHeight(vec2 xz) {
  vec2 f = clamp((xz - uFineGrid.xy) / ${CELL.toFixed(1)}, vec2(0.0), uFineGrid.zw - 1.001);
  ivec2 i = ivec2(floor(f));
  vec2 t = f - floor(f);
  float a = texelFetch(tHeight, i, 0).r;
  float b = texelFetch(tHeight, i + ivec2(1, 0), 0).r;
  float c = texelFetch(tHeight, i + ivec2(0, 1), 0).r;
  float d = texelFetch(tHeight, i + ivec2(1, 1), 0).r;
  return mix(mix(a, b, t.x), mix(c, d, t.x), t.y);
}
float farHeight(vec2 xz) {
  vec2 f = clamp((xz - uFarGrid.xy) / uFarGrid.z, vec2(0.0), vec2(uFarGrid.w - 1.001));
  ivec2 i = ivec2(floor(f));
  vec2 t = f - floor(f);
  float a = texelFetch(tFarHeight, i, 0).r;
  float b = texelFetch(tFarHeight, i + ivec2(1, 0), 0).r;
  float c = texelFetch(tFarHeight, i + ivec2(0, 1), 0).r;
  float d = texelFetch(tFarHeight, i + ivec2(1, 1), 0).r;
  return mix(mix(a, b, t.x), mix(c, d, t.x), t.y);
}
float terrainHeight(vec2 xz) {
  vec2 lo = xz - uFineGrid.xy;
  vec2 hi = uFineGrid.xy + (uFineGrid.zw - 1.0) * ${CELL.toFixed(1)} - xz;
  float w = clamp(min(min(lo.x, lo.y), min(hi.x, hi.y)) / 40.0, 0.0, 1.0);
  if (w >= 1.0) return fineHeight(xz);
  if (w <= 0.0) return farHeight(xz);
  return mix(farHeight(xz), fineHeight(xz), w * w * (3.0 - 2.0 * w));
}
`;

const TERRAIN_VERT_CORE = /* glsl */ `
${TERRAIN_HEIGHT_GLSL}
uniform vec3 uLodCam;
uniform vec2 uLod;        // range of level 0, morph on/off
attribute vec4 aNode;
vec3 terrainVertex() {
  vec2 gp = position.xz;
  vec2 xz = aNode.xy + gp * aNode.z;
  float h0 = terrainHeight(xz);
  float range = uLod.x * exp2(aNode.w);
  float dist = distance(vec3(xz.x, h0, xz.y), uLodCam);
  float morph = clamp((dist - range * 0.7) / (range * 0.27), 0.0, 1.0) * uLod.y;
  vec2 fr = fract(gp * ${(GRID / 2).toFixed(1)}) * ${(2 / GRID).toFixed(6)};
  xz -= fr * aNode.z * morph;
  return vec3(xz.x, terrainHeight(xz), xz.y);
}
`;

const TERRAIN_VERT = /* glsl */ `
${TERRAIN_VERT_CORE}
varying vec3 vWorld;
void main() {
  vec3 wp = terrainVertex();
  vWorld = wp;
  gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
}
`;

const TERRAIN_DEPTH_VERT = /* glsl */ `
${TERRAIN_VERT_CORE}
void main() {
  vec3 wp = terrainVertex();
  gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
}
`;

const TERRAIN_FRAG = /* glsl */ `
${GLSL_GLOBALS}
${GLSL_NOISE}
${GLSL_ATMOSPHERE}
${GLSL_LIGHTING}
uniform sampler2D tNormal;
uniform sampler2D tMask;
uniform sampler2D tFarNormal;
uniform sampler2D tDetail;
uniform sampler2D tLat;
uniform vec4 uFarRect;
uniform vec3 uGrass;
uniform vec3 uGrassDry;
uniform vec3 uFloor;
uniform vec3 uDirt;
uniform vec3 uDirtDark;
uniform vec3 uRock;
uniform vec3 uRockDark;
uniform vec3 uSand;
uniform vec3 uSnowCol;
uniform vec3 uForestCol;
uniform vec4 uLines;   // tree line, snow line, forest cover, sand amount
uniform vec4 uStyle;   // strata strength, flowers, far canopy paint strength, -
varying vec3 vWorld;

void main() {
  vec3 wp = vWorld;
  vec3 toCam = uCamPos - wp;
  float dist = length(toCam);
  vec3 V = toCam / dist;

  vec2 uvF = (wp.xz - uTerrainRect.xy) * uTerrainRect.zw;
  vec2 em = min(uvF, 1.0 - uvF) / uTerrainRect.zw;
  float fine = clamp(min(em.x, em.y) / 40.0, 0.0, 1.0);
  fine = fine * fine * (3.0 - 2.0 * fine);
  vec2 uvFar = (wp.xz - uFarRect.xy) * uFarRect.zw;
  vec4 tn = texture2D(tNormal, uvF);
  vec4 tfar = texture2D(tFarNormal, uvFar);
  vec2 nxz = mix(tfar.rg, tn.rg, fine) * 2.0 - 1.0;
  vec3 N0 = normalize(vec3(nxz.x, sqrt(max(1.0 - dot(nxz, nxz), 0.01)), nxz.y));
  float terrShade = mix(tfar.b, tn.b, fine);
  float ao = mix(1.0, tn.a, fine);
  vec4 mk = texture2D(tMask, uvF);
  float tread = mk.r * fine;
  float rockW = mk.g * fine;
  float canopyShade = mix(1.0, mk.b, fine);
  float canopy = mk.a * fine;

  vec4 nA = texture2D(uNoiseTex, wp.xz * 0.0041);
  vec4 nB = texture2D(uNoiseTex, wp.xz * 0.039 + nA.rg * 0.2);
  vec4 nC = texture2D(uNoiseTex, wp.xz * 0.33);
  float nearF = 1.0 - smoothstep(28.0, 120.0, dist);
  vec4 nD = mix(vec4(0.5), texture2D(uNoiseTex, wp.xz * 2.3), nearF);
  vec4 nF = texture2D(uNoiseTex, wp.xz * 0.00117 + vec2(0.37, 0.11));
  vec4 nT = texture2D(uNoiseTex, wp.xz * 0.023 + nB.rg * 0.05);

  float slope = 1.0 - N0.y;
  float alt = wp.y;
  float treeLineF = smoothstep(uLines.x - 50.0, uLines.x + 60.0, alt + (nA.r - 0.5) * 110.0);
  float ft = mix(0.74, 0.3, uLines.z);
  // Broad, soft-edged stands a few hundred metres across; single crowns only break up the edges.
  float coverN = nF.r * 0.6 + nA.r * 0.4 + (nT.g - 0.45) * 0.1;
  float farForest = smoothstep(ft - 0.06, ft + 0.06, coverN) * (1.0 - treeLineF) * (1.0 - smoothstep(0.3, 0.5, slope));
  float forestAmt = mix(farForest * uStyle.z, canopy, fine);
  float canopyPaint = farForest * (1.0 - fine) * uStyle.z;

  float rock = smoothstep(0.3, 0.5, slope + (nB.a - 0.5) * 0.26 + (nC.r - 0.5) * 0.1 + treeLineF * 0.06);

  // Grass and forest floor: broad, calm colour fields.
  vec3 grass = mix(uGrass, uGrassDry, smoothstep(0.36, 0.68, nA.b * 0.45 + nB.r * 0.55 + treeLineF * 0.3));
  grass *= 0.88 + 0.24 * nB.g;
  grass *= 0.95 + 0.1 * nC.r;
  vec3 floorC = uFloor * (0.9 + 0.2 * nC.b);
  vec3 ground = mix(grass, floorC, clamp(forestAmt * 1.1, 0.0, 0.85));
  float sandy = uLines.w * (1.0 - smoothstep(0.1, 0.32, slope)) * smoothstep(0.3, 0.62, nB.g * 0.6 + nA.r * 0.5);
  ground = mix(ground, uSand * (0.82 + 0.34 * nC.r), sandy);

  // Rock with layered strata.
  vec3 rockC = mix(uRockDark, uRock, clamp(nB.a * 0.6 + nC.g * 0.5, 0.0, 1.0));
  float strata = texture2D(uNoiseTex, vec2(alt * 0.047 + nB.r * 0.3, alt * 0.0113)).r;
  rockC *= 0.86 + (strata - 0.5) * uStyle.x + 0.1 * (nD.b - 0.5);
  rockC = mix(rockC, mix(uRockDark, uGrass, 0.4) * 0.8, (1.0 - uLines.w) * smoothstep(0.55, 0.8, nC.a) * 0.35);
  vec3 albedo = mix(ground, rockC, rock);

  // The trail: a darker ridden line that wanders inside pale, looser dirt, a damp rim where the
  // grass begins, and rock slabs where built.
  float packed = smoothstep(0.7, 1.0, tread);
  float lat = (texture2D(tLat, uvF).r * 255.0 - 128.0) / 16.0;
  float lineD = abs(lat + (nB.r - 0.5) * 1.1 + (nC.g - 0.5) * 0.3);
  float line = (1.0 - smoothstep(0.2, 0.62, lineD)) * packed;
  vec3 dirt = mix(uDirt, uDirtDark, 0.18 + 0.3 * (nB.g - 0.5));
  dirt = mix(dirt, uDirt * 1.14, smoothstep(0.55, 1.3, lineD) * (0.35 + 0.4 * nC.r));
  dirt = mix(dirt, uDirtDark * 0.96, line * 0.62);
  float rim = smoothstep(0.12, 0.45, tread) * (1.0 - smoothstep(0.5, 0.95, tread));
  dirt = mix(dirt, uDirtDark * 0.78, rim * 0.5);
  dirt *= 0.95 + 0.1 * nD.b;
  vec3 treadC = mix(dirt, rockC * 1.06, rockW);
  float tEdge = smoothstep(0.1, 0.5, tread + (nC.g - 0.5) * 0.3 * (1.0 - packed));
  albedo = mix(albedo, treadC, tEdge);

  // Snow.
  float snowAlt = smoothstep(uLines.y - 40.0, uLines.y + 60.0, alt + (nA.a - 0.5) * 150.0 - slope * 170.0);
  float snowB = uWeather.y * (1.0 - smoothstep(0.4, 0.62, slope + (nC.r - 0.5) * 0.16));
  float snow = max(snowAlt, snowB) * (1.0 - canopyPaint);
  vec3 snowC = uSnowCol * (0.92 + 0.12 * nC.r);
  snowC = mix(snowC, uSnowCol * vec3(0.62, 0.7, 0.86), tEdge * 0.8);
  snowC = mix(snowC, dirt * 0.9, line * (0.4 + 0.3 * nB.r));
  albedo = mix(albedo, snowC, snow);

  // Distant forest canopy painted onto the far mountains.
  vec3 canopyC = uForestCol * (0.62 + 0.5 * nT.r + 0.35 * nB.b);
  canopyC = mix(canopyC, uSnowCol * 0.8, uWeather.y * 0.45 * nT.r);
  albedo = mix(albedo, canopyC, canopyPaint);

  // Wet ground and puddles.
  float wet = uWeather.x * (1.0 - snow);
  float puddle = wet * tEdge * smoothstep(0.66, 0.74, nB.g * 0.55 + nC.r * 0.45) * (1.0 - smoothstep(0.03, 0.12, slope));
  albedo *= 1.0 - 0.3 * wet;
  albedo = mix(albedo, albedo * 0.5, puddle);

  // Detail normals.
  float detF = 1.0 - smoothstep(14.0, 60.0, dist);
  vec4 dn = texture2D(tDetail, wp.xz * 0.9);
  vec4 dn2 = texture2D(tDetail, wp.xz * 0.085);
  vec4 dn3 = texture2D(tDetail, wp.xz * 0.21 + 0.37);
  vec2 soil = ((dn.rg - 0.5) * 0.3 + (dn3.rg - 0.5) * 0.3) * detF;
  vec2 rk = (dn2.ba - 0.5) * 2.0 + (dn3.ba - 0.5) * 0.8 * detF;
  vec2 pert = mix(soil * (0.35 + 0.65 * tEdge), rk * 1.1, max(rock, rockW * tEdge));
  pert *= (1.0 - 0.75 * snow) * (1.0 - puddle);
  pert = mix(pert, vec2(nT.r - 0.5, nT.b - 0.5) * 1.5 + (nB.rg - 0.5) * 0.8, canopyPaint);
  vec3 N = normalize(N0 + vec3(pert.x, 0.0, pert.y));

  float ndl = max(dot(N, uSunDir), 0.0);
  float vis = sunShadow(wp, N0, canopyShade) * terrShade;
  vec3 amb = hemiAmbient(N) * ao * mix(1.0, 0.8, canopy * 0.7) * mix(1.0, 0.75, canopyPaint);
  vec3 col = albedo * (uSunColor * ndl * vis + amb);
  // Grass glows a little when the sun is behind it.
  float back = pow(max(dot(V, -uSunDir), 0.0), 3.0);
  col += albedo * uSunColor * back * 0.22 * (1.0 - rock) * (1.0 - tEdge) * (1.0 - snow) * vis * (1.0 - forestAmt * 0.6);

  vec3 H = normalize(uSunDir + V);
  float ndh = max(dot(N, H), 0.0);
  float gloss = mix(0.03 + snow * 0.22 + rock * 0.07 + wet * 0.1 * tEdge, 1.0, puddle);
  float sp = mix(22.0, 420.0, puddle);
  col += uSunColor * pow(ndh, sp) * gloss * (sp + 8.0) * 0.04 * vis * step(0.0, ndl);
  // Snow sparkle.
  float sparkle = step(0.93, nD.g) * step(0.86, hash12(floor(wp.xz * 28.0) + floor(V.xz * 14.0)));
  col += uSunColor * sparkle * snow * vis * nearF * 0.9;
  float fres = pow(1.0 - max(dot(N, V), 0.0), 5.0);
  vec3 R = reflect(-V, N);
  // Under trees a puddle mirrors the canopy, not the sky, so it stays dark except at a glancing angle.
  // Seen at a glancing angle it is the tree line that is mirrored, so near the horizon the reflection
  // takes the forest's colour wherever the trail runs through woods.
  vec3 mirror = skyGradient(vec3(R.x, abs(R.y), R.z)) * (0.3 + 0.7 * terrShade);
  float treeLine = (1.0 - smoothstep(0.08, 0.5, abs(R.y))) * smoothstep(0.02, 0.3, farForest) * uStyle.z;
  mirror = mix(mirror, uForestCol * (0.25 + 0.3 * terrShade), treeLine);
  col = mix(col, mirror * mix(1.0, 0.28, max(canopy, forestAmt)), puddle * (0.06 + 0.5 * fres));

  col += lampLight(wp, N) * albedo;
  col = applyAtmosphere(col, wp);
  gl_FragColor = vec4(col, 1.0);
}
`;

export class TerrainGfx {
  readonly mesh: THREE.Mesh;
  readonly shadowMesh: THREE.Mesh;
  readonly textures: TerrainTextures;
  /** Uniforms needed by TERRAIN_HEIGHT_GLSL, for other materials that sample the terrain. */
  heightUniforms!: { [k: string]: THREE.IUniform };
  private nodes: Float32Array;
  private nodeAttr: THREE.InstancedBufferAttribute;
  private geometry: THREE.InstancedBufferGeometry;
  private shadowNodes: Float32Array;
  private shadowAttr: THREE.InstancedBufferAttribute;
  private shadowGeo: THREE.InstancedBufferGeometry;
  private material: THREE.ShaderMaterial;
  private depthMaterial: THREE.ShaderMaterial;
  private rootX: number;
  private rootZ: number;
  private bounds = new Map<number, [number, number]>();
  private frustum = new THREE.Frustum();
  private box = new THREE.Box3();
  private pv = new THREE.Matrix4();
  private count = 0;
  private range0: number;
  private camPos = new THREE.Vector3();
  nodeCount = 0;

  constructor(private gfx: Gfx, private terrain: Terrain, textures: TerrainTextures, level: LevelDef) {
    this.textures = textures;
    const g: GlobalUniforms = gfx.globals;
    const env = level.env;
    const sizeX = (terrain.nx - 1) * CELL;
    const sizeZ = (terrain.nz - 1) * CELL;
    g.uTerrainRect.value.set(terrain.originX, terrain.originZ, 1 / sizeX, 1 / sizeZ);
    g.uShadeMap.value = textures.normal;
    g.uMaskMap.value = textures.mask;
    const farSize = (FAR_N - 1) * FAR_CELL;
    const farCx = terrain.farOriginX + farSize / 2;
    const farCz = terrain.farOriginZ + farSize / 2;
    const rootSize = LEAF * (1 << (LEVELS - 1));
    this.rootX = terrain.originX - Math.round((terrain.originX - (farCx - rootSize / 2)) / LEAF) * LEAF;
    this.rootZ = terrain.originZ - Math.round((terrain.originZ - (farCz - rootSize / 2)) / LEAF) * LEAF;
    this.range0 = 30 * gfx.quality.terrainDetail;

    // One grid patch, instanced per quadtree node.
    const verts = new Float32Array((GRID + 1) * (GRID + 1) * 3);
    for (let j = 0; j <= GRID; j++) {
      for (let i = 0; i <= GRID; i++) {
        const o = (j * (GRID + 1) + i) * 3;
        verts[o] = i / GRID;
        verts[o + 1] = 0;
        verts[o + 2] = j / GRID;
      }
    }
    const idx = new Uint16Array(GRID * GRID * 6);
    let k = 0;
    for (let j = 0; j < GRID; j++) {
      for (let i = 0; i < GRID; i++) {
        const a = j * (GRID + 1) + i;
        const b = a + GRID + 1;
        idx[k++] = a;
        idx[k++] = b;
        idx[k++] = a + 1;
        idx[k++] = a + 1;
        idx[k++] = b;
        idx[k++] = b + 1;
      }
    }
    const mkGeo = (nodes: Float32Array): [THREE.InstancedBufferGeometry, THREE.InstancedBufferAttribute] => {
      const geo = new THREE.InstancedBufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(verts, 3));
      geo.setIndex(new THREE.BufferAttribute(idx, 1));
      const attr = new THREE.InstancedBufferAttribute(nodes, 4);
      attr.setUsage(THREE.DynamicDrawUsage);
      geo.setAttribute('aNode', attr);
      geo.instanceCount = 0;
      return [geo, attr];
    };
    this.nodes = new Float32Array(MAX_NODES * 4);
    [this.geometry, this.nodeAttr] = mkGeo(this.nodes);
    this.shadowNodes = new Float32Array(160 * 4);
    [this.shadowGeo, this.shadowAttr] = mkGeo(this.shadowNodes);

    const forest = new THREE.Color(0, 0, 0);
    let wsum = 0;
    for (const t of env.trees) {
      const sp = SPECIES[t.species];
      forest.add(linearColor(sp.leafDark).lerp(linearColor(sp.leafLight), 0.38).multiplyScalar(t.weight));
      wsum += t.weight;
    }
    forest.multiplyScalar(0.8 / Math.max(wsum, 1e-3));

    const shared = {
      tHeight: { value: textures.height },
      tFarHeight: { value: textures.farHeight },
      uFineGrid: { value: new THREE.Vector4(terrain.originX, terrain.originZ, terrain.nx, terrain.nz) },
      uFarGrid: { value: new THREE.Vector4(terrain.farOriginX, terrain.farOriginZ, FAR_CELL, FAR_N) },
      uLodCam: { value: this.camPos },
    };
    this.heightUniforms = { tHeight: shared.tHeight, tFarHeight: shared.tFarHeight, uFineGrid: shared.uFineGrid, uFarGrid: shared.uFarGrid };
    const desert = env.biome === 'desert';
    const uniforms = pickGlobals(g, {
      ...shared,
      uLod: { value: new THREE.Vector2(this.range0, 1) },
      tNormal: { value: textures.normal },
      tMask: { value: textures.mask },
      tLat: { value: textures.lat },
      tFarNormal: { value: textures.farNormal },
      tDetail: { value: makeDetailTexture(gfx.maxAnisotropy) },
      uFarRect: { value: new THREE.Vector4(terrain.farOriginX, terrain.farOriginZ, 1 / farSize, 1 / farSize) },
      uGrass: { value: linearColor(env.grass) },
      uGrassDry: { value: linearColor(env.grassDry) },
      uFloor: { value: linearColor(env.forestFloor) },
      uDirt: { value: linearColor(env.dirt) },
      uDirtDark: { value: linearColor(env.dirtDark) },
      uRock: { value: linearColor(env.rock) },
      uRockDark: { value: linearColor(env.rockDark) },
      uSand: { value: linearColor(env.sand) },
      uSnowCol: { value: new THREE.Color(0.86, 0.9, 0.96) },
      uForestCol: { value: forest },
      uLines: { value: new THREE.Vector4(env.treeLine, env.snowLine, env.forestCover, desert ? 0.85 : 0.0) },
      uStyle: { value: new THREE.Vector4(desert ? 0.75 : 0.4, env.flowers, desert ? 0.28 : 1, 0) },
    });
    this.material = new THREE.ShaderMaterial({ vertexShader: TERRAIN_VERT, fragmentShader: TERRAIN_FRAG, uniforms });
    for (const t of [textures.normal, textures.mask, textures.farNormal]) t.anisotropy = gfx.maxAnisotropy;
    this.mesh = new THREE.Mesh(this.geometry, this.material);
    this.mesh.frustumCulled = false;
    this.mesh.matrixAutoUpdate = false;

    this.depthMaterial = new THREE.ShaderMaterial({
      vertexShader: TERRAIN_DEPTH_VERT,
      fragmentShader: 'void main() { gl_FragColor = vec4(1.0); }',
      uniforms: { ...shared, uLod: { value: new THREE.Vector2(this.range0, 0) } },
    });
    this.depthMaterial.colorWrite = false;
    this.shadowMesh = new THREE.Mesh(this.shadowGeo, this.depthMaterial);
    this.shadowMesh.frustumCulled = false;
    this.shadowMesh.matrixAutoUpdate = false;
    this.shadowMesh.layers.set(1);
  }

  setDetail(scale: number): void {
    this.range0 = 30 * scale;
    this.material.uniforms.uLod.value.x = this.range0;
  }

  private nodeBounds(level: number, ix: number, iz: number): [number, number] {
    const key = level * 1048576 + iz * 1024 + ix;
    let b = this.bounds.get(key);
    if (b) return b;
    const size = LEAF * (1 << level);
    const x0 = this.rootX + ix * size;
    const z0 = this.rootZ + iz * size;
    const S = level >= 5 ? 12 : 6;
    let lo = Infinity;
    let hi = -Infinity;
    for (let j = 0; j <= S; j++) {
      for (let i = 0; i <= S; i++) {
        const hh = this.terrain.heightAnywhere(x0 + (i / S) * size, z0 + (j / S) * size);
        if (hh < lo) lo = hh;
        if (hh > hi) hi = hh;
      }
    }
    const pad = 2 + size * 0.12;
    b = [lo - pad, hi + pad];
    this.bounds.set(key, b);
    return b;
  }

  private visit(level: number, ix: number, iz: number): void {
    const size = LEAF * (1 << level);
    const x0 = this.rootX + ix * size;
    const z0 = this.rootZ + iz * size;
    const b = this.nodeBounds(level, ix, iz);
    this.box.min.set(x0, b[0], z0);
    this.box.max.set(x0 + size, b[1], z0 + size);
    if (!this.frustum.intersectsBox(this.box)) return;
    let emit = level === 0;
    if (!emit) {
      const c = this.camPos;
      const dx = Math.max(x0 - c.x, 0, c.x - (x0 + size));
      const dy = Math.max(b[0] - c.y, 0, c.y - b[1]);
      const dz = Math.max(z0 - c.z, 0, c.z - (z0 + size));
      const range = this.range0 * (1 << (level - 1));
      emit = dx * dx + dy * dy + dz * dz > range * range;
    }
    if (emit) {
      if (this.count >= MAX_NODES) return;
      const o = this.count * 4;
      this.nodes[o] = x0;
      this.nodes[o + 1] = z0;
      this.nodes[o + 2] = size;
      this.nodes[o + 3] = level;
      this.count++;
      return;
    }
    const cx = ix * 2;
    const cz = iz * 2;
    this.visit(level - 1, cx, cz);
    this.visit(level - 1, cx + 1, cz);
    this.visit(level - 1, cx, cz + 1);
    this.visit(level - 1, cx + 1, cz + 1);
  }

  /** Select the visible nodes for this frame. */
  update(camera: THREE.PerspectiveCamera, shadowFocus: THREE.Vector3, shadowRange: number): void {
    this.camPos.setFromMatrixPosition(camera.matrixWorld);
    this.pv.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this.frustum.setFromProjectionMatrix(this.pv);
    this.count = 0;
    this.visit(LEVELS - 1, 0, 0);
    this.geometry.instanceCount = this.count;
    this.nodeCount = this.count;
    this.nodeAttr.clearUpdateRanges();
    this.nodeAttr.addUpdateRange(0, this.count * 4);
    this.nodeAttr.needsUpdate = true;

    // Shadow casters: a fixed ring of 1 m patches around the shadow focus.
    const size = LEAF * 2;
    const r = shadowRange + 26;
    const ix0 = Math.floor((shadowFocus.x - r - this.rootX) / size);
    const ix1 = Math.floor((shadowFocus.x + r - this.rootX) / size);
    const iz0 = Math.floor((shadowFocus.z - r - this.rootZ) / size);
    const iz1 = Math.floor((shadowFocus.z + r - this.rootZ) / size);
    let n = 0;
    for (let iz = iz0; iz <= iz1 && n < 160; iz++) {
      for (let ix = ix0; ix <= ix1 && n < 160; ix++) {
        const o = n * 4;
        this.shadowNodes[o] = this.rootX + ix * size;
        this.shadowNodes[o + 1] = this.rootZ + iz * size;
        this.shadowNodes[o + 2] = size;
        this.shadowNodes[o + 3] = 1;
        n++;
      }
    }
    this.shadowGeo.instanceCount = n;
    this.shadowAttr.clearUpdateRanges();
    this.shadowAttr.addUpdateRange(0, n * 4);
    this.shadowAttr.needsUpdate = true;
  }

  dispose(): void {
    this.geometry.dispose();
    this.shadowGeo.dispose();
    this.material.dispose();
    this.depthMaterial.dispose();
    const t = this.textures;
    for (const tex of [t.height, t.normal, t.mask, t.lat, t.farHeight, t.farNormal]) tex.dispose();
    (this.material.uniforms.tDetail.value as THREE.Texture).dispose();
  }
}

// Kept for callers that tune placement against the same thresholds as the ground shader.
export function grassAllowed(slope: number, tread: number): number {
  return (1 - smoothstep(0.26, 0.42, slope)) * (1 - smoothstep(0.05, 0.3, tread));
}
