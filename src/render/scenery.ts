// Rocks and water.
import * as THREE from 'three';
import { Noise2D } from '../core/noise';
import { World } from '../sim/world';
import { Gfx } from './gfx';
import { GLSL_ATMOSPHERE, GLSL_GLOBALS, GLSL_LIGHTING, GLSL_NOISE, linearColor, pickGlobals } from './shaderlib';
import { TERRAIN_HEIGHT_GLSL } from './terrainGfx';

const CHUNK = 120;

const ROCK_VERT = /* glsl */ `
${GLSL_GLOBALS}
attribute vec4 aInst;   // x, y, z, radius
attribute vec2 aInst2;  // rotation, squash
varying vec3 vWorld;
varying vec3 vN;
varying vec3 vLocal;
void main() {
  float c = cos(aInst2.x);
  float s = sin(aInst2.x);
  mat2 rot = mat2(c, s, -s, c);
  vec3 p = position * aInst.w * vec3(1.0, aInst2.y, 1.0);
  p.xz = rot * p.xz;
  vec3 n = normal / vec3(1.0, aInst2.y, 1.0);
  n.xz = rot * n.xz;
  vec3 wp = aInst.xyz + p + vec3(0.0, aInst.w * aInst2.y * 0.28, 0.0);
  vWorld = wp;
  vN = normalize(n);
  vLocal = vec3(position.xz, (wp.y - aInst.y) / max(aInst.w, 0.05));
  gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
}
`;

const ROCK_FRAG = /* glsl */ `
${GLSL_GLOBALS}
${GLSL_NOISE}
${GLSL_ATMOSPHERE}
${GLSL_LIGHTING}
uniform vec3 uRock;
uniform vec3 uRockDark;
uniform vec3 uMoss;
uniform vec4 uRockP;   // moss amount, snow amount, -, -
varying vec3 vWorld;
varying vec3 vN;
varying vec3 vLocal;
void main() {
  #ifdef DEPTH_ONLY
    gl_FragColor = vec4(1.0);
  #else
    vec3 N = normalize(vN);
    vec3 w = abs(N);
    w = w * w;
    w /= (w.x + w.y + w.z);
    vec4 nx = texture2D(uNoiseTex, vWorld.zy * 0.31);
    vec4 ny = texture2D(uNoiseTex, vWorld.xz * 0.31);
    vec4 nz = texture2D(uNoiseTex, vWorld.xy * 0.31);
    vec4 n = nx * w.x + ny * w.y + nz * w.z;
    vec4 nf = texture2D(uNoiseTex, vWorld.xz * 1.7 + vWorld.y * 0.9);
    vec3 albedo = mix(uRockDark, uRock, clamp(n.r * 0.9 + n.a * 0.4 - 0.1, 0.0, 1.0));
    albedo *= 0.82 + 0.36 * nf.b;
    // Cracks.
    albedo *= 1.0 - 0.35 * smoothstep(0.3, 0.05, n.a);
    float up = smoothstep(0.35, 0.85, N.y + (n.g - 0.5) * 0.5);
    albedo = mix(albedo, uMoss * (0.7 + 0.6 * nf.r), up * uRockP.x);
    albedo = mix(albedo, vec3(0.86, 0.9, 0.96), smoothstep(0.3, 0.7, N.y + (n.r - 0.5) * 0.3) * uRockP.y);
    albedo *= 1.0 - 0.3 * uWeather.x;
    float ground = smoothstep(-0.05, 0.5, vLocal.z);
    vec3 V = normalize(uCamPos - vWorld);
    float ndl = max(dot(N, uSunDir), 0.0);
    float vis = sunVisibility(vWorld, N);
    vec3 col = albedo * (uSunColor * ndl * vis + hemiAmbient(N) * (0.4 + 0.6 * ground));
    vec3 H = normalize(uSunDir + V);
    col += uSunColor * pow(max(dot(N, H), 0.0), 40.0) * (0.06 + 0.4 * uWeather.x) * vis * step(0.0, ndl);
    col += lampLight(vWorld, N) * albedo;
    col = applyAtmosphere(col, vWorld);
    gl_FragColor = vec4(col, 1.0);
  #endif
}
`;

export class Rocks {
  readonly group = new THREE.Group();
  private disposables: { dispose(): void }[] = [];

  constructor(private gfx: Gfx, world: World) {
    const rocks = world.scatter.rocks;
    if (rocks.count === 0) return;
    const env = world.level.env;
    const noise = new Noise2D(4711);
    const variants: THREE.BufferGeometry[] = [];
    for (let v = 0; v < 3; v++) {
      const g = new THREE.IcosahedronGeometry(1, 2);
      const p = g.getAttribute('position') as THREE.BufferAttribute;
      for (let i = 0; i < p.count; i++) {
        const x = p.getX(i);
        const y = p.getY(i);
        const z = p.getZ(i);
        // Chunky, faceted displacement that is identical for coincident vertices.
        const a = noise.simplex(x * 1.3 + v * 9.1, y * 1.3 + z * 0.7) * 0.22;
        const b = noise.simplex(z * 2.6 - v * 4.3, x * 2.6 + y * 1.9) * 0.1;
        const flat = Math.max(0, noise.simplex(x * 0.9 + 3.3 * v, z * 0.9 - y) - 0.25) * 0.5;
        const r = 1 + a + b - flat;
        p.setXYZ(i, x * r, y * r, z * r);
      }
      g.computeVertexNormals();
      variants.push(g);
      this.disposables.push(g);
    }
    const humid = env.biome === 'rainforest' ? 0.8 : env.biome === 'alpine' ? 0.35 : env.biome === 'night' ? 0.35 : env.biome === 'autumn' ? 0.25 : 0;
    const uniforms = pickGlobals(gfx.globals, {
      uRock: { value: linearColor(env.rock) },
      uRockDark: { value: linearColor(env.rockDark) },
      uMoss: { value: linearColor(env.grass).multiplyScalar(0.75) },
      uRockP: { value: new THREE.Vector4(humid, env.biome === 'snow' ? 1 : 0, 0, 0) },
    });
    const mat = new THREE.ShaderMaterial({ vertexShader: ROCK_VERT, fragmentShader: ROCK_FRAG, uniforms });
    const depth = new THREE.ShaderMaterial({ vertexShader: ROCK_VERT, fragmentShader: ROCK_FRAG, uniforms, defines: { DEPTH_ONLY: '1' } });
    depth.colorWrite = false;
    this.disposables.push(mat, depth);

    const chunks = new Map<number, number[]>();
    for (let i = 0; i < rocks.count; i++) {
      const key = (Math.floor(rocks.x[i] / CHUNK) * 4096 + Math.floor(rocks.z[i] / CHUNK) + 2048 * 4096 + 2048) * 4 + (rocks.variant[i] % 3);
      let list = chunks.get(key);
      if (!list) {
        list = [];
        chunks.set(key, list);
      }
      list.push(i);
    }
    const v3 = new THREE.Vector3();
    for (const [key, list] of chunks) {
      const base = variants[key & 3];
      const n = list.length;
      const inst = new Float32Array(n * 4);
      const inst2 = new Float32Array(n * 2);
      const box = new THREE.Box3();
      for (let k = 0; k < n; k++) {
        const i = list[k];
        inst[k * 4] = rocks.x[i];
        inst[k * 4 + 1] = rocks.y[i];
        inst[k * 4 + 2] = rocks.z[i];
        inst[k * 4 + 3] = rocks.radius[i];
        inst2[k * 2] = rocks.rot[i];
        inst2[k * 2 + 1] = rocks.squash[i];
        box.expandByPoint(v3.set(rocks.x[i], rocks.y[i], rocks.z[i]));
      }
      box.expandByScalar(4);
      const geo = new THREE.InstancedBufferGeometry();
      geo.setAttribute('position', base.getAttribute('position'));
      geo.setAttribute('normal', base.getAttribute('normal'));
      geo.setAttribute('aInst', new THREE.InstancedBufferAttribute(inst, 4));
      geo.setAttribute('aInst2', new THREE.InstancedBufferAttribute(inst2, 2));
      geo.instanceCount = n;
      geo.boundingBox = box;
      geo.boundingSphere = box.getBoundingSphere(new THREE.Sphere());
      const mesh = new THREE.Mesh(geo, mat);
      mesh.matrixAutoUpdate = false;
      this.group.add(mesh);
      gfx.addCaster(mesh, depth);
      this.disposables.push(geo);
    }
  }

  dispose(): void {
    this.gfx.removeCasters(this.group);
    for (const d of this.disposables) d.dispose();
  }
}

const WATER_VERT = /* glsl */ `
varying vec3 vWorld;
void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWorld = wp.xyz;
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

const WATER_FRAG = /* glsl */ `
${GLSL_GLOBALS}
${GLSL_NOISE}
${GLSL_ATMOSPHERE}
${GLSL_LIGHTING}
${TERRAIN_HEIGHT_GLSL}
uniform vec3 uDeep;
uniform vec3 uShallow;
varying vec3 vWorld;
void main() {
  float ground = terrainHeight(vWorld.xz);
  float depth = vWorld.y - ground;
  if (depth < 0.0) discard;
  vec3 V = normalize(uCamPos - vWorld);
  float dist = length(uCamPos - vWorld);
  vec2 flow = uWind.xy * uTime;
  vec4 a = texture2D(uNoiseTex, vWorld.xz * 0.045 + flow * 0.012);
  vec4 b = texture2D(uNoiseTex, vWorld.xz * 0.19 - flow * 0.031 + 0.4);
  vec4 c = texture2D(uNoiseTex, vWorld.xz * 0.61 + flow.yx * 0.05);
  float chop = 0.25 + 0.75 * uWind.z;
  vec2 slope = ((a.rb - 0.5) * 0.5 + (b.rb - 0.5) * 0.32 + (c.rb - 0.5) * 0.2 / (1.0 + dist * 0.02)) * chop;
  vec3 N = normalize(vec3(slope.x, 1.0, slope.y));
  float fres = 0.03 + 0.97 * pow(1.0 - max(dot(N, V), 0.0), 5.0);
  vec3 R = reflect(-V, N);
  R.y = abs(R.y);
  vec3 refl = skyGradient(R);
  vec3 H = normalize(uSunDir + V);
  float vis = bakedShade(vWorld);
  float glint = pow(max(dot(N, H), 0.0), 600.0) * 40.0 + pow(max(dot(N, H), 0.0), 60.0) * 0.6;
  float shallow = 1.0 - smoothstep(0.0, 2.2, depth);
  vec3 body = mix(uDeep, uShallow, shallow) * (uSunColor * max(uSunDir.y, 0.1) * 0.25 * vis + uAmbSky * 0.8);
  vec3 col = mix(body, refl, fres) + uSunColor * glint * vis;
  // Soft foam along the shore.
  float foam = smoothstep(0.35, 0.0, depth) * smoothstep(0.35, 0.65, c.g + 0.3 * sin(uTime * 1.3 + vWorld.x * 0.5));
  col = mix(col, (uSunColor * vis * 0.5 + uAmbSky) * 0.8, foam * 0.6);
  col = applyAtmosphere(col, vWorld);
  float alpha = smoothstep(0.0, 0.25, depth) * mix(0.72, 1.0, max(fres, 1.0 - shallow));
  gl_FragColor = vec4(col, alpha);
}
`;

export class Water {
  readonly mesh: THREE.Mesh | null = null;
  private material: THREE.ShaderMaterial | null = null;

  constructor(gfx: Gfx, world: World, heightUniforms: { [k: string]: THREE.IUniform }) {
    const level = world.terrain.waterLevel;
    if (level < -1e8) return;
    const env = world.level.env;
    const deep = linearColor(env.skyZenith).lerp(new THREE.Color(0.0, 0.05, 0.05), 0.72);
    const shallow = linearColor(env.grass).lerp(new THREE.Color(0.05, 0.3, 0.3), 0.7);
    this.material = new THREE.ShaderMaterial({
      vertexShader: WATER_VERT,
      fragmentShader: WATER_FRAG,
      uniforms: pickGlobals(gfx.globals, { ...heightUniforms, uDeep: { value: deep }, uShallow: { value: shallow } }),
      transparent: true,
      depthWrite: false,
    });
    const geo = new THREE.PlaneGeometry(9000, 9000, 1, 1);
    geo.rotateX(-Math.PI / 2);
    this.mesh = new THREE.Mesh(geo, this.material);
    this.mesh.position.set(0, level, world.level.hill.descentLength + 300);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 5;
  }

  dispose(): void {
    this.mesh?.geometry.dispose();
    this.material?.dispose();
  }
}
