// GPU-baked tileable PBR-ish textures (albedo+roughness, normal+height) packed in texture arrays.
import {
  Color, LinearFilter, LinearMipmapLinearFilter, Mesh, OrthographicCamera, PlaneGeometry, RepeatWrapping,
  Scene, ShaderMaterial, SRGBColorSpace, WebGLArrayRenderTarget, WebGLRenderTarget, NoColorSpace,
  type DataArrayTexture, type Texture, type WebGLRenderer,
} from 'three';
import { NOISE_GLSL } from './glsl';

export type MatKind = 'grass' | 'moss' | 'dirt' | 'mud' | 'rock' | 'sand' | 'snow' | 'concrete' | 'asphalt' | 'gravel' | 'wood' | 'metal' | 'bark';
const KIND_ID: Record<MatKind, number> = { grass: 0, moss: 1, dirt: 2, mud: 3, rock: 4, sand: 5, snow: 6, concrete: 7, asphalt: 8, gravel: 9, wood: 10, metal: 11, bark: 12 };
const STRENGTH: Record<MatKind, number> = { grass: 0.018, moss: 0.02, dirt: 0.03, mud: 0.016, rock: 0.04, sand: 0.02, snow: 0.012, concrete: 0.012, asphalt: 0.02, gravel: 0.045, wood: 0.02, metal: 0.03, bark: 0.05 };

export interface LayerSpec { kind: MatKind; a: number; b: number; c: number; seed?: number }

const FRAG = /* glsl */ `
${NOISE_GLSL}
uniform vec3 uA; uniform vec3 uB; uniform vec3 uC;
uniform int uKind; uniform int uOut; uniform float uTexel; uniform float uStrength; uniform float uSeed;
varying vec2 vUv;
struct M { vec3 col; float rough; float h; };

M mGrass(vec2 uv, bool moss) {
  float n1 = fbmP(uv * 6.0 + uSeed, vec2(6.0), 5);
  float n2 = fbmP(uv * 24.0 + 7.3, vec2(24.0), 3);
  float clump = smoothstep(-0.35, 0.45, n1);
  vec3 c = mix(uA, uB, clump);
  c = mix(c, uC, smoothstep(0.25, 0.65, fbmP(uv * 3.0 + 3.1, vec2(3.0), 3)) * 0.45);
  float bl = gnoiseP(vec2(uv.x * 192.0, uv.y * 48.0), vec2(192.0, 48.0)) * 0.6 + gnoiseP(vec2(uv.x * 64.0 + 3.0, uv.y * 256.0), vec2(64.0, 256.0)) * 0.4;
  c *= 0.8 + 0.3 * (bl * 0.5 + 0.5);
  vec3 v = voronoiP(uv * 40.0, vec2(40.0));
  float litter = step(0.86, v.z) * smoothstep(0.28, 0.12, v.x);
  vec3 lc = moss ? mix(vec3(0.42, 0.25, 0.1), vec3(0.55, 0.38, 0.16), fract(v.z * 31.0)) : uC * 0.75;
  c = mix(c, lc, litter * (moss ? 0.8 : 0.4));
  if (moss) {
    float needles = smoothstep(0.7, 0.95, gnoiseP(vec2(uv.x * 300.0, uv.y * 40.0) + vec2(uv.y * 30.0, 0.0), vec2(300.0, 40.0)));
    c = mix(c, vec3(0.38, 0.24, 0.12), needles * 0.35);
  }
  float h = 0.5 + 0.22 * n1 + 0.14 * bl + 0.08 * n2 + litter * 0.1;
  return M(c, 0.9, h);
}
M mDirt(vec2 uv) {
  float n = fbmP(uv * 5.0 + uSeed, vec2(5.0), 5);
  vec3 c = mix(uA, uB, smoothstep(-0.45, 0.5, n));
  vec3 v = voronoiP(uv * 22.0, vec2(22.0));
  float peb = smoothstep(0.34, 0.16, v.x) * step(0.58, v.z);
  float pebH = sqrt(max(0.0, 1.0 - v.x / 0.34)) * peb;
  vec3 pc = mix(uC * 0.85, uC * 1.3, fract(v.z * 13.7));
  c = mix(c, pc, peb * 0.8);
  vec3 v3 = voronoiP(uv * 64.0 + 0.5, vec2(64.0));
  float grit = smoothstep(0.3, 0.1, v3.x) * step(0.7, v3.z);
  c = mix(c, uC * 1.1, grit * 0.35);
  float g = gnoiseP(uv * 160.0, vec2(160.0));
  c *= 0.9 + 0.14 * g;
  vec3 v2 = voronoiP(uv * 5.0 + 3.3, vec2(5.0));
  float crack = 1.0 - smoothstep(0.0, 0.035, v2.y - v2.x);
  crack *= smoothstep(0.1, 0.5, fbmP(uv * 4.0 + 8.0, vec2(4.0), 3));
  c *= 1.0 - crack * 0.4;
  float h = 0.42 + 0.2 * n + 0.32 * pebH + 0.08 * grit + 0.04 * g - crack * 0.18;
  return M(c, mix(0.9, 0.72, peb), h);
}
M mMud(vec2 uv) {
  float n = fbmP(uv * 4.0 + uSeed, vec2(4.0), 5);
  float n2 = fbmP(uv * 18.0 + 4.0, vec2(18.0), 3);
  vec3 c = mix(uA, uB, smoothstep(-0.5, 0.5, n));
  float puddle = smoothstep(0.18, 0.4, -n);
  c = mix(c, uB * 0.5, puddle * 0.75);
  float ruts = smoothstep(0.75, 0.95, abs(sin((uv.x * 3.0 + n * 0.2) * 6.2831853)));
  c *= 1.0 - ruts * 0.12;
  float g = gnoiseP(uv * 128.0, vec2(128.0));
  c *= 0.93 + 0.1 * g;
  float h = 0.5 + 0.28 * n + 0.08 * n2 - puddle * 0.22 - ruts * 0.05;
  return M(c, mix(0.55, 0.08, puddle), h);
}
M mRock(vec2 uv) {
  float n = fbmP(uv * 3.0 + uSeed, vec2(3.0), 6);
  float strata = sin((uv.y * 14.0 + n * 2.2) * 6.2831853) * 0.5 + 0.5;
  float r = ridgedP(uv * 6.0 + 1.7, vec2(6.0), 5);
  vec3 c = mix(uB, uA, smoothstep(0.15, 0.85, r * 0.65 + strata * 0.35));
  vec3 v = voronoiP(uv * 6.0, vec2(6.0));
  float crack = 1.0 - smoothstep(0.0, 0.05, v.y - v.x);
  c *= 1.0 - crack * 0.55;
  float facet = fract(v.z * 7.0) * 0.16 - 0.08;
  c *= 1.0 + facet;
  float li = smoothstep(0.5, 0.78, fbmP(uv * 8.0 + 2.0, vec2(8.0), 4));
  c = mix(c, uC, li * 0.4);
  float fine = gnoiseP(uv * 96.0, vec2(96.0)) * 0.6 + gnoiseP(uv * 256.0, vec2(256.0)) * 0.4;
  c *= 0.88 + 0.16 * (fine * 0.5 + 0.5);
  float h = 0.45 + 0.32 * r + 0.08 * strata - crack * 0.3 + 0.04 * fine + facet;
  return M(c, 0.72 - li * 0.08, h);
}
M mSand(vec2 uv) {
  float w = fbmP(uv * 3.0 + uSeed, vec2(3.0), 4);
  float rip = sin((uv.x * 16.0 + uv.y * 5.0 + w * 2.2) * 6.2831853);
  float rip2 = sin((uv.x * 40.0 - uv.y * 12.0 + w * 3.0) * 6.2831853);
  float g = gnoiseP(uv * 220.0, vec2(220.0));
  vec3 c = mix(uA, uB, smoothstep(-0.5, 0.5, w));
  c *= (0.96 + 0.04 * rip) * (0.9 + 0.12 * (g * 0.5 + 0.5));
  vec3 v = voronoiP(uv * 50.0, vec2(50.0));
  float peb = smoothstep(0.22, 0.08, v.x) * step(0.9, v.z);
  c = mix(c, uC, peb * 0.6);
  float h = 0.5 + 0.12 * rip + 0.04 * rip2 + 0.2 * w + 0.02 * g + peb * 0.1;
  return M(c, 0.94, h);
}
M mSnow(vec2 uv) {
  float n = fbmP(uv * 4.0 + uSeed, vec2(4.0), 5);
  float g = gnoiseP(uv * 180.0, vec2(180.0));
  vec3 c = mix(uA, uB, smoothstep(-0.3, 0.7, n) * 0.55);
  c *= 0.97 + 0.03 * g;
  float spark = step(0.985, hash12(floor(uv * 512.0)));
  float h = 0.5 + 0.3 * n + 0.02 * g;
  return M(c, mix(0.62, 0.18, spark), h);
}
M mConcrete(vec2 uv, bool asphalt) {
  float n = fbmP(uv * 4.0 + uSeed, vec2(4.0), 5);
  float g = gnoiseP(uv * 256.0, vec2(256.0));
  vec3 v = voronoiP(uv * (asphalt ? 120.0 : 70.0), vec2(asphalt ? 120.0 : 70.0));
  float ag = smoothstep(0.35, 0.15, v.x) * step(asphalt ? 0.4 : 0.75, v.z);
  vec3 c = mix(uA, uB, smoothstep(-0.4, 0.6, n)) * (0.92 + 0.1 * g);
  c = mix(c, uC, ag * (asphalt ? 0.35 : 0.25));
  float st = smoothstep(0.25, 0.75, fbmP(uv * 2.0 + 9.0, vec2(2.0), 4));
  c *= 1.0 - st * 0.18;
  float joint = 0.0;
  if (!asphalt) {
    vec2 j = abs(fract(uv * 2.0) - 0.5);
    joint = smoothstep(0.488, 0.497, max(j.x, j.y));
    c *= 1.0 - joint * 0.45;
  }
  vec3 v2 = voronoiP(uv * 3.0 + 1.0, vec2(3.0));
  float crack = (1.0 - smoothstep(0.0, 0.02, v2.y - v2.x)) * smoothstep(0.2, 0.6, fbmP(uv * 5.0, vec2(5.0), 3));
  c *= 1.0 - crack * 0.4;
  float h = 0.5 + 0.08 * n + 0.04 * g + ag * 0.12 - joint * 0.4 - crack * 0.2;
  return M(c, asphalt ? 0.88 - st * 0.1 : 0.82, h);
}
M mGravel(vec2 uv) {
  vec3 v = voronoiP(uv * 34.0 + uSeed, vec2(34.0));
  float stone = smoothstep(0.55, 0.15, v.x);
  vec3 sc = mix(uA, uB, fract(v.z * 17.0));
  sc = mix(sc, uC, step(0.8, fract(v.z * 5.3)) * 0.6);
  vec3 c = mix(uB * 0.45, sc, stone);
  float g = gnoiseP(uv * 200.0, vec2(200.0));
  c *= 0.9 + 0.12 * g;
  float h = 0.3 + 0.6 * sqrt(max(0.0, 1.0 - v.x / 0.55)) * stone + 0.03 * g;
  return M(c, 0.8, h);
}
M mWood(vec2 uv) {
  // planks run along x (u), 6 planks across the tile
  float py = uv.y * 6.0;
  float id = floor(py);
  float fy = fract(py);
  float pr = hash12(vec2(id, 3.0 + uSeed));
  float grain = gnoiseP(vec2(uv.x * 6.0, uv.y * 140.0 + pr * 50.0), vec2(6.0, 140.0));
  float rings = sin((uv.y * 140.0 + grain * 4.0 + pr * 20.0) * 1.0);
  vec3 c = mix(uA, uB, pr);
  c *= 0.86 + 0.1 * rings + 0.08 * grain;
  float knot = smoothstep(0.08, 0.0, length((vec2(fract(uv.x * 2.0 + pr), fy) - vec2(0.5)) * vec2(3.0, 1.0)) - 0.02) * step(0.6, pr);
  c = mix(c, uB * 0.6, knot);
  float gap = smoothstep(0.03, 0.0, fy) + smoothstep(0.97, 1.0, fy);
  c *= 1.0 - gap * 0.7;
  float wear = smoothstep(0.2, 0.8, fbmP(uv * 3.0, vec2(3.0), 3));
  c = mix(c, uC, wear * 0.25);
  float h = 0.6 + 0.03 * grain - gap * 0.5 - knot * 0.05;
  return M(c, 0.78 - wear * 0.1, h);
}
M mMetal(vec2 uv) {
  float corr = sin(uv.x * 24.0 * 6.2831853);
  float n = fbmP(uv * 4.0 + uSeed, vec2(4.0), 4);
  vec3 c = uA * (0.92 + 0.08 * corr);
  float rust = smoothstep(0.35, 0.7, fbmP(uv * 6.0 + 2.0, vec2(6.0), 5)) * smoothstep(0.3, 0.0, abs(uv.y - 0.5) - 0.3);
  c = mix(c, uB, rust * 0.7);
  float dirt = smoothstep(0.0, 0.8, n);
  c *= 1.0 - dirt * 0.12;
  float h = 0.5 + 0.35 * corr + rust * 0.03;
  return M(c, mix(0.45, 0.85, rust), h);
}
M mBark(vec2 uv) {
  float n = fbmP(vec2(uv.x * 8.0, uv.y * 2.0) + uSeed, vec2(8.0, 2.0), 5);
  float ridges = abs(gnoiseP(vec2(uv.x * 14.0 + n * 1.2, uv.y * 3.0), vec2(14.0, 3.0)));
  vec3 c = mix(uB, uA, smoothstep(0.0, 0.7, ridges));
  c = mix(c, uC, smoothstep(0.5, 0.8, fbmP(uv * 5.0 + 4.0, vec2(5.0), 3)) * 0.35);
  float h = 0.3 + 0.6 * ridges + 0.1 * n;
  return M(c, 0.9, h);
}
M sampleM(vec2 uv) {
  if (uKind == 0) return mGrass(uv, false);
  if (uKind == 1) return mGrass(uv, true);
  if (uKind == 2) return mDirt(uv);
  if (uKind == 3) return mMud(uv);
  if (uKind == 4) return mRock(uv);
  if (uKind == 5) return mSand(uv);
  if (uKind == 6) return mSnow(uv);
  if (uKind == 7) return mConcrete(uv, false);
  if (uKind == 8) return mConcrete(uv, true);
  if (uKind == 9) return mGravel(uv);
  if (uKind == 10) return mWood(uv);
  if (uKind == 11) return mMetal(uv);
  return mBark(uv);
}
void main() {
  vec2 uv = vUv;
  if (uOut == 0) {
    M m = sampleM(uv);
    gl_FragColor = vec4(clamp(m.col, 0.0, 1.0), m.rough);
  } else {
    float e = uTexel;
    float hl = sampleM(fract(uv - vec2(e, 0.0))).h, hr = sampleM(fract(uv + vec2(e, 0.0))).h;
    float hd = sampleM(fract(uv - vec2(0.0, e))).h, hu = sampleM(fract(uv + vec2(0.0, e))).h;
    float hc = (hl + hr + hd + hu) * 0.25;
    vec3 n = normalize(vec3(-(hr - hl) / (2.0 * e) * uStrength, -(hu - hd) / (2.0 * e) * uStrength, 1.0));
    gl_FragColor = vec4(n * 0.5 + 0.5, clamp(hc, 0.0, 1.0));
  }
}`;

const VERT = /* glsl */ `varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`;

export interface MaterialArrays {
  albedo: DataArrayTexture;
  normal: DataArrayTexture;
  layers: LayerSpec[];
  dispose(): void;
}

export function bakeMaterialArrays(renderer: WebGLRenderer, layers: LayerSpec[], size: number): MaterialArrays {
  const depth = layers.length;
  const mk = (srgb: boolean) => {
    const rt = new WebGLArrayRenderTarget(size, size, depth, { depthBuffer: false, generateMipmaps: true, minFilter: LinearMipmapLinearFilter, magFilter: LinearFilter });
    rt.texture.colorSpace = srgb ? SRGBColorSpace : NoColorSpace;
    rt.texture.wrapS = rt.texture.wrapT = RepeatWrapping;
    rt.texture.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
    return rt;
  };
  const albRT = mk(true), nrmRT = mk(false);
  const mat = new ShaderMaterial({
    vertexShader: VERT, fragmentShader: FRAG,
    uniforms: {
      uA: { value: new Color() }, uB: { value: new Color() }, uC: { value: new Color() },
      uKind: { value: 0 }, uOut: { value: 0 }, uTexel: { value: 1 / size }, uStrength: { value: 0.03 }, uSeed: { value: 0 },
    },
    depthTest: false, depthWrite: false,
  });
  const quad = new Mesh(new PlaneGeometry(2, 2), mat);
  quad.frustumCulled = false;
  const scene = new Scene();
  scene.add(quad);
  const cam = new OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const prevRT = renderer.getRenderTarget();
  const prevAuto = renderer.autoClear;
  renderer.autoClear = false;
  layers.forEach((L, i) => {
    const u = mat.uniforms;
    u.uA.value.setHex(L.a); u.uB.value.setHex(L.b); u.uC.value.setHex(L.c);
    u.uKind.value = KIND_ID[L.kind];
    u.uStrength.value = STRENGTH[L.kind];
    u.uSeed.value = L.seed ?? i * 1.37;
    for (const [out, rt] of [[0, albRT], [1, nrmRT]] as const) {
      u.uOut.value = out;
      renderer.setRenderTarget(rt, i);
      renderer.render(scene, cam);
    }
  });
  renderer.setRenderTarget(prevRT);
  renderer.autoClear = prevAuto;
  mat.dispose();
  quad.geometry.dispose();
  return {
    albedo: albRT.texture as unknown as DataArrayTexture,
    normal: nrmRT.texture as unknown as DataArrayTexture,
    layers,
    dispose() { albRT.dispose(); nrmRT.dispose(); },
  };
}

/** Small tileable macro-variation texture (RGBA noise octaves). */
export function bakeMacroNoise(renderer: WebGLRenderer, size = 256): Texture {
  const rt = new WebGLRenderTarget(size, size, { depthBuffer: false, generateMipmaps: true, minFilter: LinearMipmapLinearFilter, magFilter: LinearFilter });
  rt.texture.wrapS = rt.texture.wrapT = RepeatWrapping;
  const mat = new ShaderMaterial({
    vertexShader: VERT,
    fragmentShader: `${NOISE_GLSL}
varying vec2 vUv;
void main() {
  vec2 uv = vUv;
  float a = fbmP(uv * 4.0, vec2(4.0), 5) * 0.5 + 0.5;
  float b = fbmP(uv * 12.0 + 3.0, vec2(12.0), 4) * 0.5 + 0.5;
  float c = fbmP(uv * 32.0 + 7.0, vec2(32.0), 3) * 0.5 + 0.5;
  float d = ridgedP(uv * 6.0 + 1.0, vec2(6.0), 4);
  gl_FragColor = vec4(a, b, c, d);
}`,
    depthTest: false, depthWrite: false,
  });
  const quad = new Mesh(new PlaneGeometry(2, 2), mat);
  quad.frustumCulled = false;
  const scene = new Scene();
  scene.add(quad);
  const prev = renderer.getRenderTarget();
  renderer.setRenderTarget(rt);
  renderer.render(scene, new OrthographicCamera(-1, 1, 1, -1, 0, 1));
  renderer.setRenderTarget(prev);
  mat.dispose();
  quad.geometry.dispose();
  return rt.texture;
}
