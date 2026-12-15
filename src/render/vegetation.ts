// Instanced trees / shrubs / rocks with distance LODs and wind, plus a GPU-placed grass field.
import {
  Quaternion,
  BufferAttribute, BufferGeometry, Color, Frustum, InstancedBufferGeometry, InstancedMesh, Matrix4, Mesh,
  MeshStandardMaterial, Sphere, Vector3, DynamicDrawUsage, DoubleSide, type PerspectiveCamera, type Scene, type Texture,
} from 'three';
import type { World } from '../world/world';
import { Rng } from '../core/rng';
import { clamp } from '../core/math';
import { addPatch, inject } from './patch';
import { withAtmosphere, atmosUniforms } from './atmosphere';
import { buildRock, buildShrub, buildTree } from './flora';
import { NOISE_GLSL } from './glsl';
import type { TreeKind, ShrubKind } from '../world/biomes';
import type { TerrainRenderer } from './terrain';

const FOLIAGE_VERT_PARS = /* glsl */ `
attribute vec2 aWind;
uniform float uTime;
uniform float uWind;
varying float vLeaf;
`;
const FOLIAGE_BEGIN = /* glsl */ `
vec3 transformed = vec3(position);
{
  vec3 ip = vec3(0.0);
  #ifdef USE_INSTANCING
  ip = instanceMatrix[3].xyz;
  #endif
  float ph = dot(ip.xz, vec2(0.21, 0.17));
  float gust = 0.55 + 0.45 * sin(uTime * 0.35 + ip.x * 0.013 + ip.z * 0.007);
  float w = (sin(uTime * 1.3 + ph) * 0.65 + sin(uTime * 2.7 + ph * 1.7) * 0.3) * uWind * gust;
  float flutter = sin(uTime * 6.5 + dot(position, vec3(3.1, 2.3, 1.7)) + ph) * 0.05 * aWind.y * uWind;
  float sw = aWind.x;
  transformed.x += (w * 0.25 + flutter) * sw;
  transformed.z += (w * 0.13 + flutter) * sw;
  vLeaf = aWind.y;
}
`;
const FOLIAGE_FRAG_PARS = /* glsl */ `
varying float vLeaf;
uniform float uSunInt;
`;
const FOLIAGE_LIGHT = /* glsl */ `
#include <lights_fragment_end>
{
  vec3 Lv = normalize((viewMatrix * vec4(uSunDir, 0.0)).xyz);
  float back = pow(max(dot(-normalize(vViewPosition), Lv), 0.0), 3.0);
  float wrap = max(dot(normal, Lv) * 0.5 + 0.5, 0.0);
  reflectedLight.directDiffuse += diffuseColor.rgb * uSunColor * uSunInt * vLeaf * (back * 0.35 + wrap * 0.06);
}
`;

export function foliageMaterial(extra: Partial<{ roughness: number; side: number }> = {}) {
  const m = new MeshStandardMaterial({ vertexColors: true, roughness: extra.roughness ?? 0.85, metalness: 0 });
  if (extra.side !== undefined) m.side = extra.side as never;
  addPatch(m, {
    key: 'foliage',
    apply: (sh) => {
      Object.assign(sh.uniforms, atmosUniforms);
      sh.vertexShader = FOLIAGE_VERT_PARS + sh.vertexShader;
      sh.vertexShader = inject(sh.vertexShader, '#include <begin_vertex>', FOLIAGE_BEGIN);
      sh.fragmentShader = inject(sh.fragmentShader, '#include <common>', '#include <common>\n' + FOLIAGE_FRAG_PARS);
      sh.fragmentShader = inject(sh.fragmentShader, '#include <lights_fragment_end>', FOLIAGE_LIGHT);
    },
  });
  return withAtmosphere(m);
}

interface Lodded { meshes: InstancedMesh[]; dist: number[]; shadowLod: number }

class InstanceGroup {
  n: number;
  pos: Float32Array; // x, y, z, radius
  mats: Float32Array;
  cols: Float32Array;
  lod: Lodded;
  cell = 48;
  grid = new Map<number, number[]>();
  constructor(data: number[], geoHeight: number, geoRadius: number, lod: Lodded, colorVar: (i: number, rng: Rng, out: Color) => void, scaleMul = 1) {
    this.n = data.length / 6;
    this.lod = lod;
    this.pos = new Float32Array(this.n * 4);
    this.mats = new Float32Array(this.n * 16);
    this.cols = new Float32Array(this.n * 3);
    const m = new Matrix4(), q = new Quaternion(), up = new Vector3(0, 1, 0), pv = new Vector3(), sv = new Vector3();
    const rng = new Rng(this.n * 7 + 3);
    const c = new Color();
    for (let i = 0; i < this.n; i++) {
      const x = data[i * 6], y = data[i * 6 + 1], z = data[i * 6 + 2], s = data[i * 6 + 3] * scaleMul, yaw = data[i * 6 + 4];
      q.setFromAxisAngle(up, yaw);
      const sy = s * (0.92 + rng.next() * 0.16);
      m.compose(pv.set(x, y, z), q, sv.set(s, sy, s));
      m.toArray(this.mats, i * 16);
      this.pos[i * 4] = x; this.pos[i * 4 + 1] = y + geoHeight * sy * 0.5; this.pos[i * 4 + 2] = z;
      this.pos[i * 4 + 3] = Math.max(geoHeight * sy * 0.6, geoRadius * s);
      colorVar(i, rng, c);
      this.cols[i * 3] = c.r; this.cols[i * 3 + 1] = c.g; this.cols[i * 3 + 2] = c.b;
      const key = this.key(x, z);
      let arr = this.grid.get(key);
      if (!arr) this.grid.set(key, (arr = []));
      arr.push(i);
    }
    for (const mesh of lod.meshes) {
      mesh.instanceMatrix.setUsage(DynamicDrawUsage);
      mesh.instanceColor?.setUsage(DynamicDrawUsage);
    }
  }
  key(x: number, z: number) { return (Math.floor(x / this.cell) + 4096) * 8192 + (Math.floor(z / this.cell) + 4096); }

  update(cam: Vector3, fr: Frustum, maxDist: number, sph: Sphere) {
    const lod = this.lod;
    const counts = lod.meshes.map(() => 0);
    const maxD = Math.min(maxDist, lod.dist[lod.dist.length - 1]);
    const c0 = Math.floor((cam.x - maxD) / this.cell), c1 = Math.floor((cam.x + maxD) / this.cell);
    const r0 = Math.floor((cam.z - maxD) / this.cell), r1 = Math.floor((cam.z + maxD) / this.cell);
    const limit = lod.meshes.map((m) => (m.instanceMatrix.array as Float32Array).length / 16);
    for (let ci = c0; ci <= c1; ci++) for (let ri = r0; ri <= r1; ri++) {
      const arr = this.grid.get((ci + 4096) * 8192 + (ri + 4096));
      if (!arr) continue;
      for (const i of arr) {
        const px = this.pos[i * 4], py = this.pos[i * 4 + 1], pz = this.pos[i * 4 + 2], pr = this.pos[i * 4 + 3];
        const dx = px - cam.x, dy = py - cam.y, dz = pz - cam.z;
        const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
        if (d > maxD + pr) continue;
        let L = 0;
        while (L < lod.dist.length - 1 && d > lod.dist[L]) L++;
        if (L > lod.shadowLod || d > 45) {
          sph.center.set(px, py, pz); sph.radius = pr;
          if (!fr.intersectsSphere(sph)) continue;
        }
        const mesh = lod.meshes[L];
        const k = counts[L];
        if (k >= limit[L]) continue;
        (mesh.instanceMatrix.array as Float32Array).set(this.mats.subarray(i * 16, i * 16 + 16), k * 16);
        if (mesh.instanceColor) (mesh.instanceColor.array as Float32Array).set(this.cols.subarray(i * 3, i * 3 + 3), k * 3);
        counts[L]++;
      }
    }
    lod.meshes.forEach((m, L) => {
      m.count = counts[L];
      m.instanceMatrix.needsUpdate = true;
      m.instanceMatrix.clearUpdateRanges(); m.instanceMatrix.addUpdateRange(0, counts[L] * 16);
      if (m.instanceColor) { m.instanceColor.needsUpdate = true; m.instanceColor.clearUpdateRanges(); m.instanceColor.addUpdateRange(0, counts[L] * 3); }
    });
  }
}

export interface VegQuality { treeDist: number; lod0: number; lod1: number; shrubDist: number; rockDist: number; shadows: boolean; grassN: number; grassSpacing: number }

export class VegetationRenderer {
  groups: InstanceGroup[] = [];
  private fr = new Frustum();
  private m = new Matrix4();
  private sph = new Sphere();
  private last = new Vector3(1e9, 0, 0);
  private lastDir = new Vector3();
  private dir = new Vector3();
  meshes: InstancedMesh[] = [];
  private q: VegQuality;

  constructor(private world: World, private scene: Scene, q: VegQuality) {
    this.q = q;
    const biome = world.biome;
    const leafMat = foliageMaterial();
    const leafMatDS = foliageMaterial({ side: DoubleSide });
    const add = (mesh: InstancedMesh, shadow: boolean) => {
      mesh.frustumCulled = false;
      mesh.castShadow = shadow && q.shadows;
      mesh.receiveShadow = true;
      mesh.count = 0;
      scene.add(mesh);
      this.meshes.push(mesh);
      return mesh;
    };
    const countIn = (kind: string) => (world.decor.get(kind)?.length ?? 0) / 6;
    const maxVis = (n: number, frac: number) => Math.max(16, Math.min(n, Math.ceil(n * frac) + 64));
    // trees (variants share one geometry per kind for batching; per-instance colour gives variety)
    const treeKinds = new Set<TreeKind>(biome.trees.map((t) => t.kind));
    for (const kind of treeKinds) {
      const data = world.decor.get(kind);
      if (!data || !data.length) continue;
      const tpl = buildTree(kind, 1, biome);
      const n = countIn(kind);
      const ds = kind === 'palm' || kind === 'cactus';
      const meshes = tpl.geos.map((g, L) => add(new InstancedMesh(g, ds ? leafMatDS : leafMat, maxVis(n, L === 0 ? 0.12 : L === 1 ? 0.35 : 0.9)), L <= 1));
      const varC = kind === 'birch' || kind === 'oak' ? 0.12 : 0.08;
      this.groups.push(new InstanceGroup(data, tpl.height, tpl.radius, { meshes, dist: [q.lod0, q.lod1, q.treeDist], shadowLod: 1 }, (_i, rng, c) => {
        const h = rng.range(-varC, varC);
        c.setRGB(1 + h * 0.6, 1 + h * 0.2 + rng.range(-0.05, 0.05), 1 - h * 0.5).multiplyScalar(rng.range(0.85, 1.12));
      }));
    }
    // shrubs, stumps, fallen logs
    const shrubKinds = new Set<string>([...biome.shrubs.map((s) => s.kind), 'stump', 'fallen']);
    for (const kind of shrubKinds) {
      const data = world.decor.get(kind);
      if (!data || !data.length) continue;
      const [g0, g1] = buildShrub(kind as ShrubKind, 1, biome);
      const n = countIn(kind);
      const mat = kind === 'fern' || kind === 'tussock' ? leafMatDS : leafMat;
      const meshes = [add(new InstancedMesh(g0, mat, maxVis(n, 0.25)), kind === 'stump' || kind === 'fallen'), add(new InstancedMesh(g1, mat, maxVis(n, 0.6)), false)];
      this.groups.push(new InstanceGroup(data, 1, 0.8, { meshes, dist: [q.shrubDist * 0.35, q.shrubDist], shadowLod: 0 }, (_i, rng, c) => c.setScalar(rng.range(0.82, 1.15))));
    }
    // rocks: a few shape variants, each with 2 LODs
    const rocks = world.decor.get('rock');
    if (rocks && rocks.length) {
      const rockMat = withAtmosphere(new MeshStandardMaterial({ vertexColors: true, roughness: 0.82, metalness: 0 }));
      const VAR = 5;
      const split: number[][] = Array.from({ length: VAR }, () => []);
      for (let i = 0; i < rocks.length / 6; i++) split[(rocks[i * 6 + 5] | 0) % VAR].push(...rocks.slice(i * 6, i * 6 + 6));
      for (let v = 0; v < VAR; v++) {
        if (!split[v].length) continue;
        const n = split[v].length / 6;
        const meshes = [add(new InstancedMesh(buildRock(v, biome, 0), rockMat, maxVis(n, 0.3)), true), add(new InstancedMesh(buildRock(v, biome, 1), rockMat, maxVis(n, 0.8)), false)];
        this.groups.push(new InstanceGroup(split[v], 0.6, 1.2, { meshes, dist: [q.rockDist * 0.3, q.rockDist], shadowLod: 0 }, (_i, rng, c) => c.setScalar(rng.range(0.85, 1.1))));
      }
    }
  }

  update(camera: PerspectiveCamera, force = false) {
    camera.updateMatrixWorld();
    camera.getWorldDirection(this.dir);
    if (!force && this.last.distanceToSquared(camera.position) < 4 && this.dir.dot(this.lastDir) > 0.995) return;
    this.last.copy(camera.position);
    this.lastDir.copy(this.dir);
    this.m.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this.fr.setFromProjectionMatrix(this.m);
    for (const g of this.groups) g.update(camera.position, this.fr, this.q.treeDist, this.sph);
  }

  dispose() {
    for (const m of this.meshes) { this.scene.remove(m); m.geometry.dispose(); m.dispose(); }
  }
}

// ------------------------------------------------------------------------------------------------
// Grass: a camera-following grid of blade clumps placed entirely on the GPU.

function clumpGeometry(blades: number, seed: number): InstancedBufferGeometry {
  const rng = new Rng(seed);
  const pos: number[] = [], nrm: number[] = [], info: number[] = [], idx: number[] = [];
  const SEG = 3;
  for (let b = 0; b < blades; b++) {
    const ang = rng.range(0, Math.PI);
    const rr = Math.sqrt(rng.next()) * 0.22, ra = rng.range(0, Math.PI * 2);
    const ox = Math.cos(ra) * rr, oz = Math.sin(ra) * rr;
    const h = rng.range(0.5, 1.0) * (1 - rr * 1.2);
    const w = rng.range(0.012, 0.022);
    const lean = rng.range(0.15, 0.55);
    const leanDir = ra + rng.range(-0.6, 0.6);
    const ca = Math.cos(ang), sa = Math.sin(ang);
    const rnd = rng.next();
    const base = pos.length / 3;
    for (let s = 0; s <= SEG; s++) {
      const t = s / SEG;
      const ww = w * (1 - t * 0.8);
      const bend = lean * t * t;
      const cx = ox + Math.cos(leanDir) * bend * h, cz = oz + Math.sin(leanDir) * bend * h;
      const y = h * t * (1 - bend * 0.3);
      // normals lean outward from the clump centre so clumps read as rounded tufts
      const nx = ox * 2.5 + Math.cos(leanDir) * 0.4, nz = oz * 2.5 + Math.sin(leanDir) * 0.4;
      if (s < SEG) {
        pos.push(cx - ca * ww, y, cz - sa * ww, cx + ca * ww, y, cz + sa * ww);
        info.push(t, rnd, t, rnd);
        nrm.push(nx, 1, nz, nx, 1, nz);
      } else {
        pos.push(cx, y, cz);
        info.push(1, rnd);
        nrm.push(nx, 1, nz);
      }
    }
    for (let s = 0; s < SEG - 1; s++) {
      const a = base + s * 2;
      idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
    const a = base + (SEG - 1) * 2;
    idx.push(a, a + 1, a + 2);
  }
  const g = new InstancedBufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  g.setAttribute('normal', new BufferAttribute(new Float32Array(nrm), 3));
  g.setAttribute('aInfo', new BufferAttribute(new Float32Array(info), 2));
  g.setIndex(idx);
  return g;
}

export class GrassField {
  mesh: Mesh;
  private mat: MeshStandardMaterial;
  private u: Record<string, { value: unknown }>;
  private n: number;
  private spacing: number;
  push = new Vector3(0, -999, 0);

  constructor(private world: World, scene: Scene, terrain: TerrainRenderer, macro: Texture, n: number, spacing: number) {
    const g = world.biome.grass!;
    this.n = n; this.spacing = spacing;
    const geo = clumpGeometry(world.biome.id === 'highland' ? 16 : 12, 17);
    geo.instanceCount = n * n;
    const hf = world.hf;
    const v4 = (a: number[]) => ({ value: { x: a[0], y: a[1], z: a[2], w: a[3], isVector4: true } });
    this.u = {
      uHeight: { value: terrain.heightTex },
      uMask: { value: terrain.maskTex },
      uNormalTex: { value: terrain.normalTex },
      uMacro: { value: macro },
      uHfRect: v4([hf.x0, hf.z0, hf.cell, 0]),
      uHfMax: v4([hf.x1, hf.z1, hf.nx, hf.nz]),
      uGrid: v4([0, 0, spacing, n]),
      uGrassH: { value: g.height },
      uBase: { value: new Color(g.base) },
      uTipC: { value: new Color(g.tip) },
      uDry: { value: new Color(g.dry) },
      uFlowerP: { value: g.flowers },
      uFlowerA: { value: new Color(g.flowerColors[0] ?? 0xffffff) },
      uFlowerB: { value: new Color(g.flowerColors[1] ?? 0xffff80) },
      uPush: { value: this.push },
      uWaterLevel: { value: world.waterLevel > -1e8 ? world.waterLevel : -1e5 },
    };
    const mat = new MeshStandardMaterial({ roughness: 0.82, metalness: 0, side: DoubleSide });
    addPatch(mat, {
      key: 'grass',
      apply: (sh) => {
        Object.assign(sh.uniforms, this.u, atmosUniforms);
        sh.vertexShader = /* glsl */ `
attribute vec2 aInfo;
uniform sampler2D uHeight; uniform sampler2D uMask; uniform sampler2D uNormalTex; uniform sampler2D uMacro;
uniform vec4 uHfRect; uniform vec4 uHfMax; uniform vec4 uGrid;
uniform float uGrassH; uniform vec3 uBase; uniform vec3 uTipC; uniform vec3 uDry;
uniform float uFlowerP; uniform vec3 uFlowerA; uniform vec3 uFlowerB;
uniform vec3 uPush; uniform float uWaterLevel;
uniform float uTime; uniform float uWind;
varying vec3 vGrassCol;
varying float vLeaf;
${NOISE_GLSL}
float hAt(vec2 xz) {
  vec2 g = (xz - uHfRect.xy) / uHfRect.z;
  vec2 gf = floor(g); vec2 t = g - gf;
  ivec2 i0 = clamp(ivec2(gf), ivec2(0), ivec2(uHfMax.zw) - 2);
  float a = texelFetch(uHeight, i0, 0).r, b = texelFetch(uHeight, i0 + ivec2(1, 0), 0).r;
  float c = texelFetch(uHeight, i0 + ivec2(0, 1), 0).r, d = texelFetch(uHeight, i0 + ivec2(1, 1), 0).r;
  return mix(mix(a, b, t.x), mix(c, d, t.x), t.y);
}
` + sh.vertexShader;
        sh.vertexShader = inject(sh.vertexShader, '#include <beginnormal_vertex>', `
int gn = int(uGrid.w);
int ix = gl_InstanceID % gn; int iz = gl_InstanceID / gn;
vec2 cellAbs = floor(uGrid.xy / uGrid.z) + vec2(float(ix), float(iz));
vec2 jit = hash22(cellAbs * 1.13 + 7.7);
vec2 wxz = (cellAbs + jit) * uGrid.z;
float rnd = hash12(cellAbs + 3.3);
vec2 huv = ((wxz - uHfRect.xy) / uHfRect.z + 0.5) / uHfMax.zw;
vec4 mk = texture(uMask, huv);
vec4 mac = texture(uMacro, wxz / 90.0);
vec4 mac2 = texture(uMacro, wxz / 17.0 + 0.5);
float inside = step(uHfRect.x + 1.0, wxz.x) * step(wxz.x, uHfMax.x - 1.0) * step(uHfRect.y + 1.0, wxz.y) * step(wxz.y, uHfMax.y - 1.0);
float dens = (1.0 - smoothstep(0.08, 0.35, mk.r)) * (1.0 - smoothstep(0.25, 0.6, mk.g)) * inside;
float patchy = smoothstep(0.25, 0.6, mac.g + rnd * 0.25);
float camd = length(wxz - cameraPosition.xz);
float extent = uGrid.z * uGrid.w * 0.5;
float fade = 1.0 - smoothstep(extent * 0.55, extent * 0.95, camd);
float gh = uGrassH * (0.45 + 0.9 * patchy) * (1.0 - mk.a * 0.55) * (0.7 + rnd * 0.6) * fade * dens;
float ty = hAt(wxz);
if (ty < uWaterLevel + 0.05) gh = 0.0;
float hgt = aInfo.x;
float ca = cos(rnd * 6.2831), sa = sin(rnd * 6.2831);
vec3 objectNormal = normalize(vec3(normal.x * ca - normal.z * sa, normal.y, normal.x * sa + normal.z * ca));
`);
        sh.vertexShader = inject(sh.vertexShader, '#include <begin_vertex>', `
vec3 lp = vec3(position.x * ca - position.z * sa, position.y, position.x * sa + position.z * ca);
lp.y *= gh; lp.xz *= (0.75 + gh * 0.6);
// wind and bike push
float ph = dot(wxz, vec2(0.37, 0.23));
float gust = 0.5 + 0.5 * sin(uTime * 0.6 + wxz.x * 0.05 + wxz.y * 0.03);
float w = (sin(uTime * 2.1 + ph) * 0.5 + sin(uTime * 3.7 + ph * 1.3) * 0.2 + 0.35) * uWind * (0.4 + gust);
vec2 wd = vec2(0.8, 0.45);
lp.xz += wd * w * hgt * hgt * gh * 0.45;
vec2 pd = wxz - uPush.xz;
float pl = length(pd);
float pushK = (1.0 - smoothstep(0.3, 1.4, pl)) * step(abs(ty - uPush.y), 2.5);
lp.xz += (pd / max(pl, 0.01)) * pushK * hgt * gh * 0.9;
lp.y *= 1.0 - pushK * 0.5;
vec3 transformed = vec3(wxz.x + lp.x, ty + lp.y - 0.02, wxz.y + lp.z);
float dry = clamp(mac.r * 1.3 - 0.4 + mac2.b * 0.3, 0.0, 1.0);
vec3 tip = mix(uTipC, uDry, dry * 0.75);
vec3 bc = mix(uBase * 0.78, tip, smoothstep(0.0, 1.0, hgt));
float fl = step(1.0 - uFlowerP, fract(rnd * 17.31)) * smoothstep(0.75, 1.0, hgt);
bc = mix(bc, mix(uFlowerA, uFlowerB, step(0.5, fract(rnd * 91.7))) * 1.2, fl);
vGrassCol = bc * (0.85 + 0.3 * mac2.r);
vLeaf = 1.0;
`);
        sh.fragmentShader = inject(sh.fragmentShader, '#include <common>', '#include <common>\nvarying vec3 vGrassCol;\n' + FOLIAGE_FRAG_PARS);
        sh.fragmentShader = inject(sh.fragmentShader, '#include <color_fragment>', 'diffuseColor.rgb *= vGrassCol;');
        sh.fragmentShader = inject(sh.fragmentShader, '#include <normal_fragment_begin>', '#include <normal_fragment_begin>\n  normal = normalize(vNormal);');
        sh.fragmentShader = inject(sh.fragmentShader, '#include <lights_fragment_end>', FOLIAGE_LIGHT);
      },
    });
    withAtmosphere(mat);
    this.mat = mat;
    this.mesh = new Mesh(geo, mat);
    this.mesh.frustumCulled = false;
    this.mesh.receiveShadow = true;
    this.mesh.castShadow = false;
    this.mesh.matrixAutoUpdate = false;
    scene.add(this.mesh);
  }

  update(camera: PerspectiveCamera, pushAt?: Vector3) {
    const g = this.u.uGrid.value as { x: number; y: number };
    const ext = this.n * this.spacing * 0.5;
    g.x = Math.floor((camera.position.x - ext) / this.spacing) * this.spacing;
    g.y = Math.floor((camera.position.z - ext) / this.spacing) * this.spacing;
    if (pushAt) this.push.copy(pushAt);
    void clamp;
  }

  dispose() { this.mesh.geometry.dispose(); this.mat.dispose(); this.mesh.removeFromParent(); }
}
