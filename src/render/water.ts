// Animated water with sky reflection, sun glints, depth tint and shoreline foam.
import { Color, Mesh, PlaneGeometry, ShaderMaterial, type Scene } from 'three';
import { ATMOS_GLSL, atmosUniforms } from './atmosphere';
import { NOISE_GLSL } from './glsl';
import type { World } from '../world/world';
import type { TerrainRenderer } from './terrain';

export function buildWater(world: World, scene: Scene, terrain: TerrainRenderer): Mesh | null {
  if (!(world.waterLevel > -1e8)) return null;
  const hf = world.hf;
  const col = new Color(world.def.water?.color ?? 0x1d5a6a);
  const mat = new ShaderMaterial({
    transparent: true,
    depthWrite: true,
    uniforms: {
      ...atmosUniforms,
      uHeight: terrain.material ? { value: terrain.heightTex } : { value: null },
      uHfRect: { value: [hf.x0, hf.z0, hf.cell, 0] },
      uHfMax: { value: [hf.x1, hf.z1, hf.nx, hf.nz] },
      uWaterCol: { value: col },
      uLevel: { value: world.waterLevel },
      uFoam: { value: world.def.water?.foam === false ? 0 : 1 },
    },
    vertexShader: /* glsl */ `
varying vec3 vW;
void main() {
  vec4 w = modelMatrix * vec4(position, 1.0);
  vW = w.xyz;
  gl_Position = projectionMatrix * viewMatrix * w;
}`,
    fragmentShader: /* glsl */ `
${ATMOS_GLSL}
${NOISE_GLSL}
uniform sampler2D uHeight;
uniform vec4 uHfRect; uniform vec4 uHfMax;
uniform vec3 uWaterCol; uniform float uLevel; uniform float uFoam; uniform float uSunInt; uniform float uWind;
varying vec3 vW;
float terrH(vec2 xz) {
  vec2 g = (xz - uHfRect.xy) / uHfRect.z;
  if (g.x < 0.0 || g.y < 0.0 || g.x > uHfMax.z - 2.0 || g.y > uHfMax.w - 2.0) return uLevel - 30.0;
  ivec2 i0 = ivec2(floor(g)); vec2 t = fract(g);
  float a = texelFetch(uHeight, i0, 0).r, b = texelFetch(uHeight, i0 + ivec2(1, 0), 0).r;
  float c = texelFetch(uHeight, i0 + ivec2(0, 1), 0).r, d = texelFetch(uHeight, i0 + ivec2(1, 1), 0).r;
  return mix(mix(a, b, t.x), mix(c, d, t.x), t.y);
}
vec2 waveGrad(vec2 p, float t) {
  vec2 g = vec2(0.0);
  float e = 0.05;
  float amp = 0.35 + uWind * 0.5;
  for (int i = 0; i < 3; i++) {
    float s = pow(2.1, float(i));
    vec2 q = p * 0.18 * s + vec2(t * 0.25 * (1.0 + float(i) * 0.3), t * 0.11);
    float h0 = gnoise(q), hx = gnoise(q + vec2(e, 0.0)), hz = gnoise(q + vec2(0.0, e));
    g += vec2(hx - h0, hz - h0) / e * amp / s;
  }
  return g;
}
void main() {
  vec3 V = vW - cameraPosition;
  float dist = length(V);
  vec3 rd = V / dist;
  float fade = 1.0 - smoothstep(80.0, 900.0, dist);
  vec2 g = waveGrad(vW.xz, uTime) * fade;
  vec3 N = normalize(vec3(-g.x * 0.12, 1.0, -g.y * 0.12));
  vec3 R = reflect(rd, N);
  R.y = abs(R.y);
  float fres = 0.02 + 0.98 * pow(1.0 - max(dot(-rd, N), 0.0), 5.0);
  vec3 refl = skyBase(R);
  float depth = max(uLevel - terrH(vW.xz), 0.0);
  vec3 deep = uWaterCol * (0.25 + 0.5 * max(uSunDir.y, 0.0));
  vec3 shallow = mix(uWaterCol * 1.6, vec3(0.55, 0.6, 0.45), 0.3);
  vec3 body = mix(shallow, deep, 1.0 - exp(-depth * 0.35));
  vec3 col = mix(body, refl, fres);
  float spec = pow(max(dot(R, uSunDir), 0.0), 380.0) * 7.0 + pow(max(dot(R, uSunDir), 0.0), 40.0) * 0.25;
  col += uSunColor * uSunInt * spec * 0.25;
  float foam = uFoam * (1.0 - smoothstep(0.0, 0.6, depth)) * (0.55 + 0.45 * sin(uTime * 1.3 + depth * 9.0 + gnoise(vW.xz * 0.8) * 3.0));
  col = mix(col, vec3(0.92, 0.95, 0.97) * (0.4 + 0.6 * max(uSunDir.y, 0.2)), clamp(foam, 0.0, 1.0) * 0.7);
  float alpha = clamp(0.55 + depth * 0.6 + fres * 0.4, 0.0, 1.0);
  col = mix(col, fogColorFor(rd), fogAmount(cameraPosition, rd, dist));
  gl_FragColor = vec4(col, alpha);
}`,
  });
  // uniform arrays -> vec4 objects
  (mat.uniforms.uHfRect as { value: unknown }).value = { x: hf.x0, y: hf.z0, z: hf.cell, w: 0, isVector4: true };
  (mat.uniforms.uHfMax as { value: unknown }).value = { x: hf.x1, y: hf.z1, z: hf.nx, w: hf.nz, isVector4: true };
  const size = 20000;
  const geo = new PlaneGeometry(size, size, 1, 1);
  geo.rotateX(-Math.PI / 2);
  const mesh = new Mesh(geo, mat);
  mesh.position.set((hf.x0 + hf.x1) / 2, world.waterLevel, (hf.z0 + hf.z1) / 2);
  mesh.renderOrder = 2;
  mesh.frustumCulled = false;
  scene.add(mesh);
  return mesh;
}
