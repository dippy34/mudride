// GPU-displaced, quadtree-LOD terrain with per-pixel normals, height-blended material splatting,
// wetness and AO, plus a static far-ring backdrop mesh.
import {
  BufferAttribute, BufferGeometry, Color, DataTexture, DynamicDrawUsage, Float32BufferAttribute, FloatType, Frustum,
  InstancedBufferAttribute, InstancedBufferGeometry, LinearFilter, Matrix4, Mesh, MeshDepthMaterial, MeshStandardMaterial,
  NearestFilter, RedFormat, RGBADepthPacking, RGBAFormat, Box3, Vector3, UnsignedByteType, LinearMipmapLinearFilter,
  type PerspectiveCamera, type Scene, type Texture, type WebGLRenderer,
} from 'three';
import type { World } from '../world/world';
import { clamp, smoothstep } from '../core/math';
import { addPatch, inject } from './patch';
import { withAtmosphere, atmosUniforms } from './atmosphere';
import { NOISE_GLSL } from './glsl';
import type { MaterialArrays } from './texgen';

const N = 32; // quads per patch side

function makePatchGeometry(): InstancedBufferGeometry {
  const verts: number[] = [];
  const idx: number[] = [];
  for (let j = 0; j <= N; j++) for (let i = 0; i <= N; i++) verts.push(i / N, 0, j / N);
  const vi = (i: number, j: number) => j * (N + 1) + i;
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
    const a = vi(i, j), b = vi(i + 1, j), c = vi(i, j + 1), d = vi(i + 1, j + 1);
    if ((i + j) % 2 === 0) idx.push(a, c, b, b, c, d); else idx.push(a, c, d, a, d, b);
  }
  // skirts
  const edge = (pts: [number, number][]) => {
    const base = verts.length / 3;
    for (const [i, j] of pts) verts.push(i / N, -1, j / N);
    for (let k = 0; k < pts.length - 1; k++) {
      const t0 = vi(pts[k][0], pts[k][1]), t1 = vi(pts[k + 1][0], pts[k + 1][1]);
      const b0 = base + k, b1 = base + k + 1;
      idx.push(t0, t1, b0, b0, t1, b1, t0, b0, t1, b0, b1, t1);
    }
  };
  const line = (f: (k: number) => [number, number]) => Array.from({ length: N + 1 }, (_, k) => f(k));
  edge(line((k) => [k, 0]));
  edge(line((k) => [k, N]));
  edge(line((k) => [0, k]));
  edge(line((k) => [N, k]));
  const g = new InstancedBufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(verts, 3));
  const nrm = new Float32Array(verts.length);
  for (let k = 1; k < nrm.length; k += 3) nrm[k] = 1;
  g.setAttribute('normal', new BufferAttribute(nrm, 3));
  g.setIndex(idx);
  return g;
}

const TERRAIN_VERT_PARS = /* glsl */ `
attribute vec4 aPatch;
uniform sampler2D uHeight;
uniform vec4 uHfRect; // x0, z0, cell, -
uniform vec4 uHfMax;  // x1, z1, nx, nz
varying vec3 vWorld;
`;
const TERRAIN_BEGIN = /* glsl */ `
vec2 wxz = aPatch.xy + position.xz * aPatch.z;
wxz = clamp(wxz, uHfRect.xy, uHfMax.xy);
ivec2 gi = clamp(ivec2(floor((wxz - uHfRect.xy) / uHfRect.z + 0.5)), ivec2(0), ivec2(uHfMax.zw) - 1);
float th = texelFetch(uHeight, gi, 0).r;
float skirt = position.y < -0.5 ? aPatch.z * 0.05 + 0.4 : 0.0;
vec3 transformed = vec3(wxz.x, th - skirt, wxz.y);
vWorld = transformed;
`;

const TERRAIN_FRAG_PARS = /* glsl */ `
uniform sampler2D uNormalTex;
uniform sampler2D uMask;
uniform sampler2D uMacro;
uniform mediump sampler2DArray uAlb;
uniform mediump sampler2DArray uNrm;
uniform vec4 uHfRect;
uniform vec4 uHfMax;
uniform vec4 uTiles; // base, trail, rock, alt tile sizes (m)
uniform vec3 uTint;  // base colour tint multiplier
uniform float uWetBias;
uniform float uDetail; // 0 = cheap
uniform float uSnowLine;
uniform float uPaint; // 1 = painted yard markings on concrete
varying vec3 vWorld;
${NOISE_GLSL}
float hblend(float w, float hTop, float hBot) {
  float x = (w - 0.5) * 2.6 + 0.5 + (hTop - hBot) * 1.1 * (1.0 - abs(2.0 * w - 1.0));
  return smoothstep(0.0, 1.0, clamp(x, 0.0, 1.0));
}
vec4 lyrA(float L, vec2 uv) { return texture(uAlb, vec3(uv, L)); }
vec4 lyrN(float L, vec2 uv) { return texture(uNrm, vec3(uv, L)); }
`;

const TERRAIN_MAP = /* glsl */ `
vec2 huv = ((vWorld.xz - uHfRect.xy) / uHfRect.z + 0.5) / uHfMax.zw;
vec4 nt = texture(uNormalTex, huv);
vec3 tN = vec3(nt.r * 2.0 - 1.0, 0.0, nt.g * 2.0 - 1.0);
tN.y = sqrt(max(1.0 - tN.x * tN.x - tN.z * tN.z, 0.0));
float terrAO = clamp(nt.b * 1.6, 0.25, 1.0);
vec4 mk = texture(uMask, huv);
float camDist = length(vWorld - cameraPosition);
float detailFade = 1.0 - smoothstep(60.0, 220.0, camDist);
vec4 macro = texture(uMacro, vWorld.xz / 240.0);
vec4 macro2 = texture(uMacro, vWorld.xz / 37.0 + 0.31);

// base layer, two scales against tiling
vec2 uvB = vWorld.xz / uTiles.x;
vec2 uvB2 = mat2(0.8, 0.6, -0.6, 0.8) * vWorld.xz / (uTiles.x * 3.7) + 0.17;
vec4 bA = lyrA(0.0, uvB);
vec4 bA2 = lyrA(0.0, uvB2);
vec4 bN = lyrN(0.0, uvB);
vec3 col = mix(bA.rgb, bA2.rgb, 0.45) * uTint;
col *= 0.8 + 0.4 * macro.r;
col = mix(col, col * vec3(1.08, 1.0, 0.82), smoothstep(0.55, 0.8, macro2.g) * 0.5);
float rough = bA.a;
float hCur = bN.a;
vec2 dn = (bN.xy * 2.0 - 1.0);

// worn ground around trails
col = mix(col, col * vec3(0.92, 0.88, 0.8), mk.a * 0.35);

// painted yard markings and oil stains (harbour / urban concrete)
if (uPaint > 0.5) {
  vec2 q = vWorld.xz;
  float lx = abs(fract(q.x / 26.0 + 0.5) - 0.5) * 26.0;
  float lz = abs(fract(q.y / 42.0 + 0.5) - 0.5) * 42.0;
  float wx = fwidth(lx) + 0.01, wz = fwidth(lz) + 0.01;
  float bay = 1.0 - smoothstep(0.08 - wx, 0.08 + wx, lx);
  float dash = (1.0 - smoothstep(0.07 - wz, 0.07 + wz, lz)) * step(0.45, fract(q.x / 5.0));
  float wear = smoothstep(0.3, 0.6, texture(uMacro, q / 11.0).g) * (0.75 + 0.25 * macro2.b);
  float far = 1.0 - smoothstep(90.0, 240.0, camDist);
  col = mix(col, vec3(0.74, 0.56, 0.1), bay * wear * far * 0.9);
  col = mix(col, vec3(0.82, 0.82, 0.78), dash * wear * far * 0.8);
  float oil = smoothstep(0.66, 0.8, macro2.r) * smoothstep(0.4, 0.7, macro.g);
  col *= 1.0 - oil * 0.35;
}

// alt layer (mud / snow / sand / gravel patches)
if (mk.b > 0.01) {
  vec2 uvA = vWorld.xz / uTiles.w;
  vec4 aA = lyrA(3.0, uvA); vec4 aN = lyrN(3.0, uvA);
  float w = hblend(mk.b, aN.a, hCur);
  col = mix(col, aA.rgb * (0.85 + 0.3 * macro.g), w); rough = mix(rough, aA.a, w); dn = mix(dn, aN.xy * 2.0 - 1.0, w); hCur = mix(hCur, aN.a, w);
}
// trail
if (mk.r > 0.01) {
  vec2 uvT = vWorld.xz / uTiles.y;
  vec4 tA = lyrA(1.0, uvT); vec4 tN2 = lyrN(1.0, uvT);
  vec4 tA2 = lyrA(1.0, vWorld.zx / (uTiles.y * 2.9) + 0.5);
  vec3 tc = mix(tA.rgb, tA2.rgb, 0.35) * (0.88 + 0.24 * macro.b);
  tc *= mix(1.0, 0.86, smoothstep(0.7, 1.0, mk.r));
  float w = hblend(mk.r, tN2.a + 0.05, hCur);
  col = mix(col, tc, w); rough = mix(rough, tA.a, w); dn = mix(dn, tN2.xy * 2.0 - 1.0, w); hCur = mix(hCur, tN2.a, w);
}
// rock: biplanar on steep ground
float rockW = mk.g;
if (rockW > 0.01) {
  vec3 an = abs(tN);
  vec2 uvTop = vWorld.xz / uTiles.z;
  vec2 uvSide = (an.x > an.z ? vWorld.zy : vWorld.xy) / uTiles.z;
  float sideW = smoothstep(0.55, 0.85, 1.0 - an.y);
  vec4 rA = mix(lyrA(2.0, uvTop), lyrA(2.0, uvSide), sideW);
  vec4 rN = mix(lyrN(2.0, uvTop), lyrN(2.0, uvSide), sideW);
  float w = hblend(rockW, rN.a + 0.1, hCur);
  col = mix(col, rA.rgb * (0.85 + 0.3 * macro.a), w); rough = mix(rough, rA.a, w); dn = mix(dn, rN.xy * 2.0 - 1.0, w * 1.3); hCur = mix(hCur, rN.a, w);
}
// snow line on high ground
if (uSnowLine < 9000.0) {
  float sn = smoothstep(uSnowLine - 8.0, uSnowLine + 8.0, vWorld.y + macro.r * 30.0 - 15.0) * smoothstep(0.55, 0.8, tN.y);
  col = mix(col, vec3(0.92, 0.95, 1.0), sn); rough = mix(rough, 0.5, sn);
}
// wetness: darker, glossier, puddles in low trail spots
float wet = clamp(uWet + uWetBias, 0.0, 1.0);
if (wet > 0.01) {
  float puddle = smoothstep(0.42, 0.25, hCur) * mk.r * smoothstep(0.3, 0.7, macro2.r) * wet;
  col *= mix(1.0, 0.62, wet * (0.6 + 0.4 * mk.r));
  rough = mix(rough, 0.3, wet * 0.6);
  rough = mix(rough, 0.04, puddle);
  dn *= 1.0 - puddle;
}
diffuseColor.rgb *= col;
float terrRough = clamp(rough, 0.04, 1.0);
dn *= detailFade * uDetail;
vec3 terrN = normalize(vec3(tN.x + dn.x * tN.y, tN.y, tN.z + dn.y * tN.y));
`;

export class TerrainRenderer {
  mesh: Mesh;
  material: MeshStandardMaterial;
  depthMaterial: MeshDepthMaterial;
  heightTex: DataTexture;
  normalTex: DataTexture;
  maskTex: DataTexture;
  private patchAttr: InstancedBufferAttribute;
  private geo: InstancedBufferGeometry;
  private maxPatches = 3000;
  private leaf: number;
  private rootSize: number;
  private levels: number;
  private minmax: Float32Array[] = []; // per level: [min, max] interleaved
  private dims: [number, number][] = [];
  private frustum = new Frustum();
  private m4 = new Matrix4();
  private box = new Box3();
  private camPos = new Vector3();
  lodFactor = 3;
  count = 0;

  constructor(private world: World, arrays: MaterialArrays, macro: Texture, private renderer: WebGLRenderer) {
    const hf = world.hf;
    this.heightTex = new DataTexture(hf.h, hf.nx, hf.nz, RedFormat, FloatType);
    this.heightTex.minFilter = this.heightTex.magFilter = NearestFilter;
    this.heightTex.needsUpdate = true;
    this.normalTex = this.buildNormalTex();
    this.maskTex = this.buildMaskTex();
    this.leaf = 32 * hf.cell;
    let lv = 0;
    while (this.leaf * 2 ** lv < Math.max(hf.width, hf.depth)) lv++;
    this.levels = lv + 1;
    this.rootSize = this.leaf * 2 ** lv;
    this.buildMinMax();

    this.geo = makePatchGeometry();
    this.patchAttr = new InstancedBufferAttribute(new Float32Array(this.maxPatches * 4), 4);
    this.patchAttr.setUsage(DynamicDrawUsage);
    this.geo.setAttribute('aPatch', this.patchAttr);
    this.geo.instanceCount = 0;

    const b = world.biome;
    const sharedU = {
      uHeight: { value: this.heightTex },
      uHfRect: { value: [hf.x0, hf.z0, hf.cell, 0] as unknown as number[] },
      uHfMax: { value: [hf.x1, hf.z1, hf.nx, hf.nz] as unknown as number[] },
    };
    const v4 = (a: number[]) => ({ value: { x: a[0], y: a[1], z: a[2], w: a[3], isVector4: true } });
    const rect = v4([hf.x0, hf.z0, hf.cell, 0]);
    const rmax = v4([hf.x1, hf.z1, hf.nx, hf.nz]);
    void sharedU;
    const snowLine = world.def.biome === 'snow' ? 9999 : (world.def.far?.snow ?? 9999);
    const fragU = {
      uNormalTex: { value: this.normalTex },
      uMask: { value: this.maskTex },
      uMacro: { value: macro },
      uAlb: { value: arrays.albedo },
      uNrm: { value: arrays.normal },
      uTiles: v4([b.baseStyle === 'concrete' ? 4 : 3.2, world.trailMat === 'concrete' || world.trailMat === 'asphalt' ? 4 : 2.6, 5, 3.4]),
      uTint: { value: new Color(1, 1, 1) },
      uWetBias: { value: b.id === 'rainforest' ? 0.25 : 0 },
      uDetail: { value: 1 },
      uSnowLine: { value: snowLine },
      uPaint: { value: b.baseStyle === 'concrete' ? 1 : 0 },
    };
    const mat = new MeshStandardMaterial({ color: 0xffffff, roughness: 1, metalness: 0 });
    addPatch(mat, {
      key: 'terrain',
      apply: (sh) => {
        Object.assign(sh.uniforms, { uHeight: { value: this.heightTex }, uHfRect: rect, uHfMax: rmax }, fragU, atmosUniforms);
        sh.vertexShader = TERRAIN_VERT_PARS + sh.vertexShader;
        sh.vertexShader = inject(sh.vertexShader, '#include <begin_vertex>', TERRAIN_BEGIN);
        sh.fragmentShader = inject(sh.fragmentShader, '#include <common>', '#include <common>\n' + TERRAIN_FRAG_PARS + '\nuniform float uWet;');
        sh.fragmentShader = inject(sh.fragmentShader, '#include <map_fragment>', TERRAIN_MAP);
        sh.fragmentShader = inject(sh.fragmentShader, '#include <roughnessmap_fragment>', 'float roughnessFactor = terrRough;');
        sh.fragmentShader = inject(sh.fragmentShader, '#include <normal_fragment_maps>', 'normal = normalize((viewMatrix * vec4(terrN, 0.0)).xyz);');
        sh.fragmentShader = inject(sh.fragmentShader, '#include <aomap_fragment>', 'reflectedLight.indirectDiffuse *= terrAO; reflectedLight.indirectSpecular *= terrAO * terrAO;');
      },
    });
    withAtmosphere(mat);
    this.material = mat;
    // the fog patch re-declares uWet? keep a single declaration: atmosphere ATMOS_GLSL doesn't declare uWet
    this.depthMaterial = new MeshDepthMaterial({ depthPacking: RGBADepthPacking });
    addPatch(this.depthMaterial, {
      key: 'terrain-depth',
      apply: (sh) => {
        Object.assign(sh.uniforms, { uHeight: { value: this.heightTex }, uHfRect: rect, uHfMax: rmax });
        sh.vertexShader = TERRAIN_VERT_PARS + sh.vertexShader;
        sh.vertexShader = inject(sh.vertexShader, '#include <begin_vertex>', TERRAIN_BEGIN);
      },
    });
    this.mesh = new Mesh(this.geo, mat);
    this.mesh.customDepthMaterial = this.depthMaterial;
    this.mesh.frustumCulled = false;
    this.mesh.receiveShadow = true;
    this.mesh.castShadow = true;
    this.mesh.matrixAutoUpdate = false;
  }

  private buildNormalTex() {
    const hf = this.world.hf;
    const nx = hf.nx, nz = hf.nz, c = hf.cell, h = hf.h;
    const data = new Uint8Array(nx * nz * 4);
    const H = (i: number, j: number) => h[clamp(j, 0, nz - 1) * nx + clamp(i, 0, nx - 1)];
    const r = Math.max(1, Math.round(1.5 / c)), r2 = Math.max(2, Math.round(5 / c));
    for (let j = 0; j < nz; j++) {
      for (let i = 0; i < nx; i++) {
        const dx = (H(i + 1, j) - H(i - 1, j)) / (2 * c);
        const dz = (H(i, j + 1) - H(i, j - 1)) / (2 * c);
        const inv = 1 / Math.sqrt(dx * dx + 1 + dz * dz);
        const k = (j * nx + i) * 4;
        data[k] = Math.round((-dx * inv * 0.5 + 0.5) * 255);
        data[k + 1] = Math.round((-dz * inv * 0.5 + 0.5) * 255);
        const hc = h[j * nx + i];
        // concavity based occlusion at two scales
        const l1 = (H(i + r, j) + H(i - r, j) + H(i, j + r) + H(i, j - r)) / 4 - hc;
        const l2 = (H(i + r2, j) + H(i - r2, j) + H(i, j + r2) + H(i, j - r2) + H(i + r2, j + r2) + H(i - r2, j - r2) + H(i + r2, j - r2) + H(i - r2, j + r2)) / 8 - hc;
        const ao = 1 - clamp(l1 * 0.9 + l2 * 0.25, 0, 0.6) + clamp(-l1 * 0.3, 0, 0.1);
        data[k + 2] = Math.round(clamp(ao / 1.6, 0, 1) * 255);
        data[k + 3] = 255;
      }
    }
    const t = new DataTexture(data, nx, nz, RGBAFormat, UnsignedByteType);
    t.minFilter = LinearMipmapLinearFilter; t.magFilter = LinearFilter; t.generateMipmaps = true;
    t.needsUpdate = true;
    return t;
  }

  private buildMaskTex() {
    const hf = this.world.hf;
    const n = hf.nx * hf.nz;
    const data = new Uint8Array(n * 4);
    for (let k = 0; k < n; k++) {
      data[k * 4] = hf.trail[k];
      data[k * 4 + 1] = hf.rock[k];
      data[k * 4 + 2] = hf.alt[k];
      data[k * 4 + 3] = hf.clear[k];
    }
    const t = new DataTexture(data, hf.nx, hf.nz, RGBAFormat, UnsignedByteType);
    t.minFilter = LinearMipmapLinearFilter; t.magFilter = LinearFilter; t.generateMipmaps = true;
    t.needsUpdate = true;
    return t;
  }

  /** Update mask texels in a world rect (e.g. after tyre tracks or digs). */
  refreshMask() { (this.maskTex.image.data as Uint8Array).set(this.buildMaskTex().image.data as Uint8Array); this.maskTex.needsUpdate = true; }

  private buildMinMax() {
    const hf = this.world.hf;
    const cellsPerLeaf = 32;
    const lx = Math.ceil((hf.nx - 1) / cellsPerLeaf), lz = Math.ceil((hf.nz - 1) / cellsPerLeaf);
    let w = 2 ** (this.levels - 1), d = w;
    void lx; void lz;
    // level 0 = leaves
    const base = new Float32Array(w * d * 2).fill(0);
    for (let j = 0; j < d; j++) for (let i = 0; i < w; i++) {
      let mn = Infinity, mx = -Infinity;
      const i0 = i * cellsPerLeaf, j0 = j * cellsPerLeaf;
      if (i0 >= hf.nx || j0 >= hf.nz) { base[(j * w + i) * 2] = 0; base[(j * w + i) * 2 + 1] = 0; continue; }
      for (let jj = j0; jj <= Math.min(hf.nz - 1, j0 + cellsPerLeaf); jj += 2) for (let ii = i0; ii <= Math.min(hf.nx - 1, i0 + cellsPerLeaf); ii += 2) {
        const v = hf.h[jj * hf.nx + ii];
        if (v < mn) mn = v; if (v > mx) mx = v;
      }
      base[(j * w + i) * 2] = mn - 0.5; base[(j * w + i) * 2 + 1] = mx + 0.5;
    }
    this.minmax = [base];
    this.dims = [[w, d]];
    for (let L = 1; L < this.levels; L++) {
      const pw = w, prev = this.minmax[L - 1];
      w = Math.max(1, w >> 1); d = Math.max(1, d >> 1);
      const cur = new Float32Array(w * d * 2);
      for (let j = 0; j < d; j++) for (let i = 0; i < w; i++) {
        let mn = Infinity, mx = -Infinity;
        for (let q = 0; q < 4; q++) {
          const ci = i * 2 + (q & 1), cj = j * 2 + (q >> 1);
          const k = (cj * pw + ci) * 2;
          mn = Math.min(mn, prev[k]); mx = Math.max(mx, prev[k + 1]);
        }
        cur[(j * w + i) * 2] = mn; cur[(j * w + i) * 2 + 1] = mx;
      }
      this.minmax.push(cur); this.dims.push([w, d]);
    }
  }

  update(camera: PerspectiveCamera, focus: Vector3) {
    this.m4.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this.frustum.setFromProjectionMatrix(this.m4);
    this.camPos.copy(camera.position);
    this.count = 0;
    const hf = this.world.hf;
    this.visit(0, 0, this.levels - 1, hf, focus);
    this.geo.instanceCount = this.count;
    this.patchAttr.needsUpdate = true;
    this.patchAttr.clearUpdateRanges();
    this.patchAttr.addUpdateRange(0, this.count * 4);
  }

  private visit(i: number, j: number, L: number, hf: World['hf'], focus: Vector3) {
    const size = this.leaf * 2 ** L;
    const x = hf.x0 + i * size, z = hf.z0 + j * size;
    if (x >= hf.x1 || z >= hf.z1) return;
    const mm = this.minmax[L];
    const [w] = this.dims[L];
    const k = (j * w + i) * 2;
    const y0 = mm[k] - size * 0.05 - 0.5, y1 = mm[k + 1];
    this.box.min.set(x, y0, z);
    this.box.max.set(Math.min(x + size, hf.x1), y1, Math.min(z + size, hf.z1));
    const nearFocus = this.box.distanceToPoint(focus) < 40;
    if (!nearFocus && !this.frustum.intersectsBox(this.box)) return;
    const d = this.box.distanceToPoint(this.camPos);
    if (L > 0 && d < size * this.lodFactor) {
      for (let q = 0; q < 4; q++) this.visit(i * 2 + (q & 1), j * 2 + (q >> 1), L - 1, hf, focus);
      return;
    }
    if (this.count >= this.maxPatches) return;
    const a = this.patchAttr.array as Float32Array;
    const o = this.count * 4;
    a[o] = x; a[o + 1] = z; a[o + 2] = size; a[o + 3] = L;
    this.count++;
  }

  dispose() {
    this.geo.dispose();
    this.material.dispose();
    this.depthMaterial.dispose();
    this.heightTex.dispose();
    this.normalTex.dispose();
    this.maskTex.dispose();
  }
}

/** Static low-detail backdrop extending the world to the horizon. */
export function buildFarTerrain(world: World, scene: Scene): Mesh {
  const hf = world.hf;
  const def = world.def;
  const b = world.biome;
  const R = 9000;
  const inner = 8;
  const axis = (a0: number, a1: number) => {
    const xs: number[] = [];
    let x = a0, step = inner;
    const left: number[] = [];
    while (x > a0 - R) { x -= step; step = Math.min(step * 1.1, 260); left.push(x); }
    xs.push(...left.reverse());
    for (let t = a0; t < a1; t += inner) xs.push(t);
    xs.push(a1);
    x = a1; step = inner;
    while (x < a1 + R) { x += step; step = Math.min(step * 1.1, 260); xs.push(x); }
    return xs;
  };
  const xs = axis(hf.x0, hf.x1), zs = axis(hf.z0, hf.z1);
  const nx = xs.length, nz = zs.length;
  const pos = new Float32Array(nx * nz * 3);
  const col = new Float32Array(nx * nz * 3);
  const inside = new Uint8Array(nx * nz);
  const noise = world.noise;
  const cGrass = new Color(b.colors.grass), cRock = new Color(b.colors.rock), cDry = new Color(b.colors.dry);
  const cForest = new Color(b.trees.length ? 0x1f3a1c : b.colors.grass).multiplyScalar(b.trees.length ? 1 : 0.9);
  const cSnow = new Color(0xeef3fa);
  const snowLine = def.far?.snow ?? 9999;
  const forestCover = b.forestCover;
  for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
    const x = xs[i], z = zs[j];
    const k = j * nx + i;
    const inRect = x >= hf.x0 && x <= hf.x1 && z >= hf.z0 && z <= hf.z1;
    const strict = x > hf.x0 + 0.01 && x < hf.x1 - 0.01 && z > hf.z0 + 0.01 && z < hf.z1 - 0.01;
    inside[k] = strict ? 1 : 0;
    let y: number;
    if (inRect) y = hf.heightAt(x, z);
    else {
      const ex = clamp(x, hf.x0, hf.x1), ez = clamp(z, hf.z0, hf.z1);
      const edgeH = hf.heightAt(ex, ez);
      const dist = Math.hypot(x - ex, z - ez);
      const t = smoothstep(0, 400, dist);
      const fn = def.terrain(x, z, noise);
      y = edgeH * (1 - t) + fn * t + world.farHeight(x, z) - smoothstep(0, 60, dist) * 0.3;
    }
    pos[k * 3] = x; pos[k * 3 + 1] = y; pos[k * 3 + 2] = z;
  }
  // colours from slope / height / forest noise
  const geo = new BufferGeometry();
  geo.setAttribute('position', new BufferAttribute(pos, 3));
  const idx: number[] = [];
  for (let j = 0; j < nz - 1; j++) for (let i = 0; i < nx - 1; i++) {
    const a = j * nx + i, bq = a + 1, c = a + nx, d = c + 1;
    if (inside[a] && inside[bq] && inside[c] && inside[d]) continue;
    const allIn = (q: number) => xs[q % nx] >= hf.x0 && xs[q % nx] <= hf.x1 && zs[(q / nx) | 0] >= hf.z0 && zs[(q / nx) | 0] <= hf.z1;
    if (allIn(a) && allIn(bq) && allIn(c) && allIn(d)) continue;
    idx.push(a, c, bq, bq, c, d);
  }
  geo.setIndex(idx);
  geo.computeVertexNormals();
  const nrm = geo.getAttribute('normal') as BufferAttribute;
  const tmp = new Color();
  for (let k = 0; k < nx * nz; k++) {
    const x = pos[k * 3], y = pos[k * 3 + 1], z = pos[k * 3 + 2];
    const ny = nrm.getY(k);
    const slope = Math.sqrt(Math.max(0, 1 - ny * ny)) / Math.max(0.05, ny);
    const n1 = noise.n2(x * 0.004, z * 0.004);
    tmp.copy(cGrass).lerp(cDry, clamp(0.3 + n1 * 0.5, 0, 1) * 0.5);
    const forest = smoothstep(1 - forestCover - 0.1, 1 - forestCover + 0.1, noise.fbm(x * 0.006 + 100, z * 0.006 - 40, 3) * 0.5 + 0.5);
    tmp.lerp(cForest, forest * (slope < 1.1 ? 0.85 : 0.2));
    tmp.lerp(cRock, smoothstep(b.rockSlope * 0.6, b.rockSlope * 1.3, slope));
    const sn = smoothstep(snowLine - 30, snowLine + 30, y + n1 * 60) * smoothstep(1.6, 0.8, slope);
    tmp.lerp(cSnow, sn);
    col[k * 3] = tmp.r; col[k * 3 + 1] = tmp.g; col[k * 3 + 2] = tmp.b;
  }
  geo.setAttribute('color', new BufferAttribute(col, 3));
  const mat = new MeshStandardMaterial({ vertexColors: true, roughness: 0.95, metalness: 0 });
  const fu = {
    uSnowLine: { value: snowLine },
    uRockC: { value: cRock.clone() },
    uSnowC: { value: cSnow.clone() },
    uRockSlope: { value: b.rockSlope },
    uForestC: { value: cForest.clone() },
  };
  addPatch(mat, {
    key: 'farTerrain',
    apply: (sh) => {
      Object.assign(sh.uniforms, fu);
      sh.vertexShader = 'varying vec3 vFarW;\nvarying vec3 vFarN;\n' + sh.vertexShader;
      sh.vertexShader = inject(sh.vertexShader, '#include <begin_vertex>', '#include <begin_vertex>\n vFarW = (modelMatrix * vec4(position, 1.0)).xyz; vFarN = normal;');
      sh.fragmentShader = `varying vec3 vFarW;\nvarying vec3 vFarN;\nuniform float uSnowLine; uniform vec3 uRockC; uniform vec3 uSnowC; uniform float uRockSlope; uniform vec3 uForestC;\n${NOISE_GLSL}\n` + sh.fragmentShader;
      sh.fragmentShader = inject(sh.fragmentShader, '#include <color_fragment>', `#include <color_fragment>
  float fd = length(vFarW - cameraPosition);
  float fine = 1.0 - smoothstep(1500.0, 6000.0, fd);
  vec3 fN = normalize(vFarN);
  float fn = fbm2(vFarW.xz * 0.0035, 4);
  float fs = 1.0 - fN.y;
  float strata = gnoise(vec2(vFarW.y * 0.045 + fn * 3.0, dot(vFarW.xz, vec2(0.0021, 0.0017)))) * 0.5 + 0.5;
  float rockM = smoothstep(0.16, 0.34, fs + fn * 0.12);
  vec3 rc = uRockC * (0.62 + 0.5 * strata) * (0.9 + 0.2 * fbm2(vFarW.xz * 0.02, 2) * fine);
  vec3 fc = diffuseColor.rgb;
  float isForest = smoothstep(0.08, 0.02, distance(fc, uForestC));
  fc *= 1.0 + (gnoise(vFarW.xz * 0.11) * 0.22 + gnoise(vFarW.xz * 0.031) * 0.18) * fine * (0.4 + isForest);
  fc = mix(fc, rc, rockM);
  float snowM = smoothstep(uSnowLine - 30.0, uSnowLine + 50.0, vFarW.y + fn * 90.0) * (1.0 - smoothstep(0.42, 0.62, fs + fn * 0.1));
  fc = mix(fc, uSnowC * (0.92 + 0.08 * strata), snowM);
  diffuseColor.rgb = fc;`);
      sh.fragmentShader = inject(sh.fragmentShader, '#include <normal_fragment_maps>', `#include <normal_fragment_maps>
  {
    float e = 6.0;
    vec2 q = vFarW.xz * 0.012;
    float h0 = fbm2(q, 4);
    float hx = fbm2(q + vec2(e * 0.012, 0.0), 4);
    float hz = fbm2(q + vec2(0.0, e * 0.012), 4);
    float amp = 7.0 * fine;
    vec3 wn = normalize(vFarN + vec3(-(hx - h0) / e * amp, 0.0, -(hz - h0) / e * amp));
    normal = normalize((viewMatrix * vec4(wn, 0.0)).xyz);
  }`);
    },
  });
  withAtmosphere(mat);
  const mesh = new Mesh(geo, mat);
  mesh.receiveShadow = false;
  mesh.castShadow = false;
  mesh.matrixAutoUpdate = false;
  scene.add(mesh);
  return mesh;
}
