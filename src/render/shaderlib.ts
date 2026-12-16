// Shared GLSL and the uniforms every material in the world reads: sun, sky, fog, wind, shadows.
// Custom materials include these chunks directly; three's built-in materials are patched to use the
// same atmosphere and sun shadow so everything sits in one consistent light.
import * as THREE from 'three';

export interface GlobalUniforms {
  [name: string]: THREE.IUniform;
  uTime: THREE.IUniform<number>;
  uCamPos: THREE.IUniform<THREE.Vector3>;
  uSunDir: THREE.IUniform<THREE.Vector3>;
  uSunColor: THREE.IUniform<THREE.Color>;
  uAmbSky: THREE.IUniform<THREE.Color>;
  uAmbGround: THREE.IUniform<THREE.Color>;
  uSkyZenith: THREE.IUniform<THREE.Color>;
  uSkyHorizon: THREE.IUniform<THREE.Color>;
  uSkyGlow: THREE.IUniform<THREE.Color>;
  uFogColor: THREE.IUniform<THREE.Color>;
  uFogParams: THREE.IUniform<THREE.Vector4>;
  uWind: THREE.IUniform<THREE.Vector4>;
  uShadowMap: THREE.IUniform<THREE.Texture | null>;
  uShadowMatrix: THREE.IUniform<THREE.Matrix4>;
  uShadowParams: THREE.IUniform<THREE.Vector4>;
  uShadowCenter: THREE.IUniform<THREE.Vector3>;
  uShadeMap: THREE.IUniform<THREE.Texture | null>;
  uMaskMap: THREE.IUniform<THREE.Texture | null>;
  uTerrainRect: THREE.IUniform<THREE.Vector4>;
  uLampPos: THREE.IUniform<THREE.Vector3>;
  uLampDir: THREE.IUniform<THREE.Vector3>;
  uLampColor: THREE.IUniform<THREE.Color>;
  uWeather: THREE.IUniform<THREE.Vector4>;
  uNoiseTex: THREE.IUniform<THREE.Texture | null>;
}

export function createGlobals(): GlobalUniforms {
  return {
    uTime: { value: 0 },
    uCamPos: { value: new THREE.Vector3() },
    uSunDir: { value: new THREE.Vector3(0.4, 0.7, 0.3).normalize() },
    uSunColor: { value: new THREE.Color(3, 2.9, 2.6) },
    uAmbSky: { value: new THREE.Color(0.5, 0.6, 0.8) },
    uAmbGround: { value: new THREE.Color(0.2, 0.2, 0.15) },
    uSkyZenith: { value: new THREE.Color(0.1, 0.3, 0.8) },
    uSkyHorizon: { value: new THREE.Color(0.6, 0.8, 0.95) },
    uSkyGlow: { value: new THREE.Color(1, 0.9, 0.7) },
    uFogColor: { value: new THREE.Color(0.7, 0.8, 0.9) },
    // density at base height, 1 / falloff height, base height, max opacity
    uFogParams: { value: new THREE.Vector4(0.0003, 1 / 500, 0, 1) },
    // direction x, direction z, strength, gust phase
    uWind: { value: new THREE.Vector4(0.8, 0.6, 0.3, 0) },
    uShadowMap: { value: null },
    uShadowMatrix: { value: new THREE.Matrix4() },
    // texel size (uv), world size of one texel, radius of the covered area, on/off
    uShadowParams: { value: new THREE.Vector4(1 / 2048, 0.07, 60, 0) },
    uShadowCenter: { value: new THREE.Vector3() },
    uShadeMap: { value: null },
    uMaskMap: { value: null },
    // origin x, origin z, 1 / size x, 1 / size z of the fine terrain
    uTerrainRect: { value: new THREE.Vector4(0, 0, 1, 1) },
    uLampPos: { value: new THREE.Vector3() },
    uLampDir: { value: new THREE.Vector3(0, 0, 1) },
    uLampColor: { value: new THREE.Color(0, 0, 0) },
    // wetness, snow cover, night, rain
    uWeather: { value: new THREE.Vector4(0, 0, 0, 0) },
    uNoiseTex: { value: null },
  };
}

/** Pick the globals a material needs by name (shared by reference). */
export function pickGlobals(g: GlobalUniforms, extra: { [name: string]: THREE.IUniform } = {}): { [name: string]: THREE.IUniform } {
  const out: { [name: string]: THREE.IUniform } = {};
  for (const k of Object.keys(g)) out[k] = g[k];
  for (const k of Object.keys(extra)) out[k] = extra[k];
  return out;
}

export const GLSL_GLOBALS = /* glsl */ `
uniform float uTime;
uniform vec3 uCamPos;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uAmbSky;
uniform vec3 uAmbGround;
uniform vec3 uSkyZenith;
uniform vec3 uSkyHorizon;
uniform vec3 uSkyGlow;
uniform vec3 uFogColor;
uniform vec4 uFogParams;
uniform vec4 uWind;
uniform highp sampler2DShadow uShadowMap;
uniform mat4 uShadowMatrix;
uniform vec4 uShadowParams;
uniform vec3 uShadowCenter;
uniform sampler2D uShadeMap;
uniform sampler2D uMaskMap;
uniform vec4 uTerrainRect;
uniform vec3 uLampPos;
uniform vec3 uLampDir;
uniform vec3 uLampColor;
uniform vec4 uWeather;
uniform sampler2D uNoiseTex;
`;

export const GLSL_NOISE = /* glsl */ `
float hash11(float p) { p = fract(p * 0.1031); p *= p + 33.33; p *= p + p; return fract(p); }
float hash12(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
vec2 hash22(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973)); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.xx + p3.yz) * p3.zy); }
float vnoise(vec2 p) {
  vec2 i = floor(p); vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash12(i), hash12(i + vec2(1.0, 0.0)), u.x), mix(hash12(i + vec2(0.0, 1.0)), hash12(i + vec2(1.0, 1.0)), u.x), u.y);
}
float fbm3(vec2 p) {
  float a = 0.5; float s = 0.0;
  for (int i = 0; i < 3; i++) { s += a * vnoise(p); p = p * 2.03 + vec2(17.1, 9.2); a *= 0.5; }
  return s / 0.875;
}
float fbm5(vec2 p) {
  float a = 0.5; float s = 0.0;
  for (int i = 0; i < 5; i++) { s += a * vnoise(p); p = p * 2.03 + vec2(17.1, 9.2); a *= 0.5; }
  return s / 0.96875;
}
`;

/** Sky radiance for a view direction (no sun disc, no clouds) and the height-fog model built on it. */
export const GLSL_ATMOSPHERE = /* glsl */ `
vec3 skyGradient(vec3 dir) {
  float h = max(dir.y, 0.0);
  float t = pow(1.0 - h, 3.2);
  vec3 col = mix(uSkyZenith, uSkyHorizon, t);
  float sd = max(dot(dir, uSunDir), 0.0);
  // Warm glow hugging the horizon under the sun, plus a tight halo around it.
  float glow = pow(sd, 6.0) * 0.55 * (0.35 + 0.65 * t) + pow(sd, 48.0) * 0.6;
  col += uSkyGlow * glow * (1.0 - uWeather.z * 0.6);
  // Below the horizon: fade to a darker ground haze.
  float below = clamp(-dir.y * 4.0, 0.0, 1.0);
  col = mix(col, uFogColor * 0.72, below);
  return col;
}
vec3 fogColorFor(vec3 dir) {
  vec3 flat_ = normalize(vec3(dir.x, 0.04, dir.z));
  return mix(uFogColor, skyGradient(flat_), 0.65);
}
float fogAmount(vec3 camPos, vec3 worldPos) {
  vec3 v = worldPos - camPos;
  float d = length(v);
  float b = uFogParams.y;
  float c = uFogParams.x * exp(-(camPos.y - uFogParams.z) * b);
  float vy = v.y * b;
  float integ = abs(vy) > 0.001 ? (1.0 - exp(-vy)) / vy : 1.0 - 0.5 * vy;
  return (1.0 - exp(-c * d * integ)) * uFogParams.w;
}
vec3 applyAtmosphere(vec3 color, vec3 worldPos) {
  vec3 v = worldPos - uCamPos;
  float f = fogAmount(uCamPos, worldPos);
  return mix(color, fogColorFor(normalize(v)), f);
}
`;

/** Sun shadow (own shadow map with hardware PCF), baked far shade and the rider's lamp. */
export const GLSL_LIGHTING = /* glsl */ `
/** Large-scale terrain shadow (mountains, ridges) baked at load time. */
float bakedShade(vec3 wp) {
  vec2 uv = (wp.xz - uTerrainRect.xy) * uTerrainRect.zw;
  if (uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0) return 1.0;
  return texture2D(uShadeMap, uv).b;
}
/** Soft baked forest canopy shadow, used beyond the reach of the shadow map. */
float bakedCanopy(vec3 wp) {
  vec2 uv = (wp.xz - uTerrainRect.xy) * uTerrainRect.zw;
  if (uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0) return 1.0;
  return texture2D(uMaskMap, uv).b;
}
float shadowTap(vec3 p, vec2 o) {
  return texture(uShadowMap, vec3(p.xy + o * uShadowParams.x, p.z));
}
/** Returns sun visibility 0..1. \`baked\` is used beyond the range of the shadow map. */
float sunShadow(vec3 wp, vec3 n, float baked) {
  if (uShadowParams.w < 0.5) return baked;
  float ndl = clamp(dot(n, uSunDir), 0.0, 1.0);
  vec3 q = wp + n * uShadowParams.y * (1.2 + 2.0 * (1.0 - ndl));
  vec4 sc = uShadowMatrix * vec4(q, 1.0);
  vec3 p = sc.xyz;
  vec2 edge = min(p.xy, 1.0 - p.xy);
  float inside = smoothstep(0.0, 0.06, min(edge.x, edge.y)) * step(p.z, 1.0) * step(0.0, p.z);
  if (inside <= 0.0) return baked;
  p.z -= 0.0006;
  float r = 1.15;
  float s = shadowTap(p, vec2(0.0));
  s += shadowTap(p, vec2(r, 0.35 * r)) + shadowTap(p, vec2(-r, -0.35 * r)) + shadowTap(p, vec2(-0.35 * r, r)) + shadowTap(p, vec2(0.35 * r, -r));
  s += shadowTap(p, vec2(0.75 * r, -0.75 * r) * 1.6) + shadowTap(p, vec2(-0.75 * r, 0.75 * r) * 1.6) + shadowTap(p, vec2(0.8 * r, 0.8 * r) * 1.6) + shadowTap(p, vec2(-0.8 * r, -0.8 * r) * 1.6);
  s /= 9.0;
  return mix(baked, s, inside);
}
float sunVisibility(vec3 wp, vec3 n) {
  return sunShadow(wp, n, bakedCanopy(wp)) * bakedShade(wp);
}
vec3 hemiAmbient(vec3 n) {
  return mix(uAmbGround, uAmbSky, n.y * 0.5 + 0.5);
}
/** Light from the rider's lamp (night levels). */
vec3 lampLight(vec3 wp, vec3 n) {
  vec3 L = uLampPos - wp;
  float d2 = dot(L, L);
  float d = sqrt(d2);
  L /= max(d, 0.001);
  float cone = smoothstep(0.52, 0.97, dot(-L, uLampDir));
  cone *= cone;
  float spill = 0.05 / (1.0 + d2 * 0.4);
  // A slow falloff and a strong wrap: the trail ahead is lit at a grazing angle and still has to read at speed.
  // The ground right under the bars is held back so the beam is a long wash, not a hot oval.
  float att = (cone * (0.3 + 0.7 * smoothstep(1.0, 10.0, d)) + spill) / (1.0 + 0.0038 * d2);
  return uLampColor * att * max(dot(n, L) * 0.5 + 0.5, 0.0);
}
`;

const VERT_PATCH_DECL = /* glsl */ `
varying vec3 vWorldPosA;
`;
const FRAG_PATCH_DECL = `${GLSL_GLOBALS}\n${GLSL_ATMOSPHERE}\n${GLSL_LIGHTING}\nvarying vec3 vWorldPosA;\n`;

/**
 * Patch a built-in three material (Standard / Physical / Lambert / Basic) so that it uses the shared
 * atmosphere, sun shadow and lamp. Returns the same material.
 */
export function patchMaterial<T extends THREE.Material>(mat: T, g: GlobalUniforms, opts: { shadow?: boolean; fog?: boolean } = {}): T {
  const useShadow = opts.shadow !== false;
  const useFog = opts.fog !== false;
  const prev = mat.onBeforeCompile;
  mat.onBeforeCompile = (shader, renderer) => {
    prev?.call(mat, shader, renderer);
    for (const k of Object.keys(g)) shader.uniforms[k] = g[k];
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${VERT_PATCH_DECL}`)
      .replace(
        '#include <project_vertex>',
        `#include <project_vertex>
        {
          vec4 wpA = vec4(transformed, 1.0);
          #ifdef USE_INSTANCING
            wpA = instanceMatrix * wpA;
          #endif
          vWorldPosA = (modelMatrix * wpA).xyz;
        }`,
      );
    let fs = shader.fragmentShader.replace('#include <common>', `#include <common>\n${FRAG_PATCH_DECL}`);
    if (useShadow) {
      fs = fs.replace(
        '#include <lights_fragment_begin>',
        THREE.ShaderChunk.lights_fragment_begin.replace(
          /getDirectionalLightInfo\(\s*directionalLight\s*,\s*directLight\s*\);/,
          (m) => `${m}\n\t\tdirectLight.color *= sunVisibility(vWorldPosA, normalize(inverseTransformDirection(geometryNormal, viewMatrix)));`,
        ),
      );
      // Lamp: add as extra diffuse light.
      fs = fs.replace(
        '#include <lights_fragment_end>',
        `#include <lights_fragment_end>
        #ifdef STANDARD
          reflectedLight.directDiffuse += lampLight(vWorldPosA, normalize(inverseTransformDirection(geometryNormal, viewMatrix))) * material.diffuseColor;
        #endif`,
      );
    }
    if (useFog) {
      fs = fs.replace('#include <fog_fragment>', 'gl_FragColor.rgb = applyAtmosphere(gl_FragColor.rgb, vWorldPosA);');
    }
    shader.fragmentShader = fs;
  };
  mat.customProgramCacheKey = () => `loam-${useShadow ? 1 : 0}${useFog ? 1 : 0}`;
  return mat;
}

/** sRGB hex colour to a linear THREE.Color scaled by an intensity. */
export function linearColor(hex: number, scale = 1): THREE.Color {
  const c = new THREE.Color();
  c.setHex(hex, THREE.SRGBColorSpace);
  c.multiplyScalar(scale);
  return c;
}
