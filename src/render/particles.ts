// Particles. Two systems, both animated entirely on the GPU:
//  - Particles: event-driven puffs (dust, roost, splashes, leaves kicked up) in a ring buffer.
//  - Weather: rain, snow, pollen motes, falling leaves and fireflies that wrap around the camera.
import * as THREE from 'three';
import { EnvDef } from '../sim/levels';
import { Gfx } from './gfx';
import { GLSL_ATMOSPHERE, GLSL_GLOBALS, GLSL_LIGHTING, linearColor, pickGlobals } from './shaderlib';
import { TERRAIN_HEIGHT_GLSL } from './terrainGfx';

export const P_DUST = 0;
export const P_CLOD = 1;
export const P_LEAF = 2;
export const P_SPLASH = 3;

const QUAD = new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]);
const QUAD_INDEX = [0, 1, 2, 0, 2, 3];

const P_VERT = /* glsl */ `
${GLSL_GLOBALS}
${GLSL_LIGHTING}
attribute vec3 iPos;
attribute vec3 iVel;
attribute vec4 iData;
attribute vec4 iColor;
varying vec2 vUv;
varying vec4 vColor;
varying float vKind;
varying vec3 vWorld;
varying vec3 vLight;
void main() {
  float age = uTime - iData.x;
  float t = age / max(iData.y, 0.001);
  float kind = iData.w;
  if (t < 0.0 || t >= 1.0) {
    gl_Position = vec4(0.0, 0.0, -2.0, 1.0);
    return;
  }
  vec3 p = iPos;
  float size = iData.z;
  float alpha = iColor.a;
  float rot = iData.x * 3.7;
  if (kind < 0.5) {
    float k = 2.4;
    p += iVel * (1.0 - exp(-k * age)) / k;
    p.y += 0.3 * age;
    p.xz += uWind.xy * uWind.z * age * 1.4;
    size *= 0.8 + 1.5 * t;
    alpha *= 0.75 * (1.0 - t) * (1.0 - t) * smoothstep(0.0, 0.07, t);
    rot += age * 0.4;
  } else if (kind < 1.5) {
    p += iVel * age;
    p.y -= 4.9 * age * age;
    alpha *= 1.0 - smoothstep(0.7, 1.0, t);
  } else if (kind < 2.5) {
    float k = 1.3;
    p += iVel * (1.0 - exp(-k * age)) / k;
    p.y -= 0.8 * age;
    float ph = iData.x * 7.0;
    p.x += sin(age * 3.0 + ph) * 0.22;
    p.z += cos(age * 2.3 + ph) * 0.22;
    alpha *= 1.0 - smoothstep(0.8, 1.0, t);
    rot += age * 5.0;
  } else {
    p += iVel * age;
    p.y -= 4.9 * age * age;
    alpha *= 1.0 - t;
  }
  vec4 mv = viewMatrix * vec4(p, 1.0);
  vec2 c = position.xy;
  float cs = cos(rot);
  float sn = sin(rot);
  c = vec2(c.x * cs - c.y * sn, c.x * sn + c.y * cs);
  mv.xy += c * size;
  gl_Position = projectionMatrix * mv;
  vUv = position.xy;
  vColor = vec4(iColor.rgb, alpha);
  vKind = kind;
  vWorld = p;
  vLight = hemiAmbient(vec3(0.0, 1.0, 0.0)) + uSunColor * 0.55 * sunVisibility(p, vec3(0.0, 1.0, 0.0)) + lampLight(p, -uLampDir);
}
`;

const P_FRAG = /* glsl */ `
${GLSL_GLOBALS}
${GLSL_ATMOSPHERE}
varying vec2 vUv;
varying vec4 vColor;
varying float vKind;
varying vec3 vWorld;
varying vec3 vLight;
void main() {
  float r2 = dot(vUv, vUv);
  float a;
  vec3 col = vColor.rgb * vLight;
  if (vKind < 0.5) {
    a = smoothstep(1.0, 0.0, r2);
    a *= a;
    float n = texture2D(uNoiseTex, vUv * 0.19 + vWorld.xz * 0.07).r;
    a *= 0.5 + 1.0 * n;
  } else if (vKind < 1.5) {
    a = step(r2, 0.75);
  } else if (vKind < 2.5) {
    a = step(vUv.x * vUv.x * 3.4 + vUv.y * vUv.y, 0.92);
    col *= 0.75 + 0.5 * (vUv.y * 0.5 + 0.5);
  } else {
    a = smoothstep(1.0, 0.2, r2);
    col = mix(col, uSkyHorizon * 0.8, 0.35);
  }
  a *= vColor.a;
  if (a < 0.008) discard;
  col = applyAtmosphere(col, vWorld);
  gl_FragColor = vec4(col, a);
}
`;

export class Particles {
  readonly mesh: THREE.Mesh;
  private cap: number;
  private head = 0;
  private aPos: THREE.InstancedBufferAttribute;
  private aVel: THREE.InstancedBufferAttribute;
  private aData: THREE.InstancedBufferAttribute;
  private aColor: THREE.InstancedBufferAttribute;
  private dirtyFrom = -1;
  private dirtyCount = 0;
  private now = 0;
  /** Scales how many particles each effect emits. */
  density = 1;

  constructor(gfx: Gfx, capacity = 3072) {
    this.cap = capacity;
    const geo = new THREE.InstancedBufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(QUAD, 3));
    geo.setIndex(QUAD_INDEX);
    const mk = (n: number): THREE.InstancedBufferAttribute => {
      const a = new THREE.InstancedBufferAttribute(new Float32Array(capacity * n), n);
      a.setUsage(THREE.DynamicDrawUsage);
      return a;
    };
    this.aPos = mk(3);
    this.aVel = mk(3);
    this.aData = mk(4);
    this.aColor = mk(4);
    // Park every slot in the past.
    for (let i = 0; i < capacity; i++) this.aData.array[i * 4] = -1000;
    geo.setAttribute('iPos', this.aPos);
    geo.setAttribute('iVel', this.aVel);
    geo.setAttribute('iData', this.aData);
    geo.setAttribute('iColor', this.aColor);
    geo.instanceCount = capacity;
    const mat = new THREE.ShaderMaterial({
      vertexShader: P_VERT,
      fragmentShader: P_FRAG,
      uniforms: pickGlobals(gfx.globals),
      transparent: true,
      depthWrite: false,
    });
    this.mesh = new THREE.Mesh(geo, mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 30;
    this.density = gfx.quality.particles;
  }

  /** Call once per frame before emitting, with the same clock that is passed to Gfx.render. */
  begin(time: number): void {
    this.now = time;
  }

  emit(kind: number, x: number, y: number, z: number, vx: number, vy: number, vz: number, size: number, life: number, r: number, g: number, b: number, a: number): void {
    const i = this.head;
    this.head = (this.head + 1) % this.cap;
    const p = this.aPos.array as Float32Array;
    const v = this.aVel.array as Float32Array;
    const d = this.aData.array as Float32Array;
    const c = this.aColor.array as Float32Array;
    p[i * 3] = x;
    p[i * 3 + 1] = y;
    p[i * 3 + 2] = z;
    v[i * 3] = vx;
    v[i * 3 + 1] = vy;
    v[i * 3 + 2] = vz;
    d[i * 4] = this.now;
    d[i * 4 + 1] = life;
    d[i * 4 + 2] = size;
    d[i * 4 + 3] = kind;
    c[i * 4] = r;
    c[i * 4 + 1] = g;
    c[i * 4 + 2] = b;
    c[i * 4 + 3] = a;
    if (this.dirtyFrom < 0) this.dirtyFrom = i;
    this.dirtyCount++;
  }

  /** Upload what was emitted this frame. */
  flush(): void {
    if (this.dirtyCount === 0) return;
    const full = this.dirtyCount >= this.cap;
    for (const a of [this.aPos, this.aVel, this.aData, this.aColor]) {
      a.clearUpdateRanges();
      if (!full) {
        const n = a.itemSize;
        const first = Math.min(this.dirtyCount, this.cap - this.dirtyFrom);
        a.addUpdateRange(this.dirtyFrom * n, first * n);
        if (first < this.dirtyCount) a.addUpdateRange(0, (this.dirtyCount - first) * n);
      }
      a.needsUpdate = true;
    }
    this.dirtyFrom = -1;
    this.dirtyCount = 0;
  }

  /** A burst of soft dust. */
  dust(x: number, y: number, z: number, vx: number, vy: number, vz: number, count: number, spread: number, size: number, color: THREE.Color, alpha: number, life = 1.4): void {
    const n = Math.max(1, Math.round(count * this.density));
    for (let i = 0; i < n; i++) {
      const rx = (Math.random() - 0.5) * 2;
      const ry = Math.random();
      const rz = (Math.random() - 0.5) * 2;
      this.emit(P_DUST, x + rx * spread * 0.3, y + ry * 0.1, z + rz * spread * 0.3, vx + rx * spread, vy + ry * spread * 0.8, vz + rz * spread, size * (0.7 + Math.random() * 0.6), life * (0.7 + Math.random() * 0.6), color.r, color.g, color.b, alpha);
    }
  }

  /** Clods of dirt thrown from a tyre. */
  roost(x: number, y: number, z: number, vx: number, vy: number, vz: number, count: number, spread: number, color: THREE.Color): void {
    const n = Math.max(1, Math.round(count * this.density));
    for (let i = 0; i < n; i++) {
      const rx = (Math.random() - 0.5) * 2;
      const ry = Math.random();
      const rz = (Math.random() - 0.5) * 2;
      const k = 0.55 + Math.random() * 0.4;
      this.emit(P_CLOD, x, y, z, vx + rx * spread, vy + ry * spread, vz + rz * spread, 0.012 + Math.random() * 0.02, 0.5 + Math.random() * 0.5, color.r * k, color.g * k, color.b * k, 1);
    }
  }

  splash(x: number, y: number, z: number, vx: number, vz: number, count: number, power: number): void {
    const n = Math.max(1, Math.round(count * this.density));
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2;
      const s = Math.random() * power;
      this.emit(P_SPLASH, x, y, z, vx * 0.4 + Math.cos(a) * s, 1 + Math.random() * power * 1.3, vz * 0.4 + Math.sin(a) * s, 0.012 + Math.random() * 0.022, 0.4 + Math.random() * 0.4, 0.62, 0.68, 0.72, 0.5);
    }
  }

  leaves(x: number, y: number, z: number, vx: number, vz: number, count: number, color: THREE.Color): void {
    const n = Math.max(1, Math.round(count * this.density));
    for (let i = 0; i < n; i++) {
      const k = 0.7 + Math.random() * 0.6;
      this.emit(P_LEAF, x + (Math.random() - 0.5), y + Math.random() * 0.2, z + (Math.random() - 0.5), vx * 0.5 + (Math.random() - 0.5) * 3, 1 + Math.random() * 2.2, vz * 0.5 + (Math.random() - 0.5) * 3, 0.045 + Math.random() * 0.03, 1.6 + Math.random(), color.r * k, color.g * k, color.b * k, 1);
    }
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
  }
}

// --------------------------------------------------------------------------------------------------

const W_VERT = /* glsl */ `
${GLSL_GLOBALS}
${GLSL_LIGHTING}
${TERRAIN_HEIGHT_GLSL}
attribute vec4 iSeed;
attribute float iKind;
uniform vec3 uLeafA;
uniform vec3 uLeafB;
varying vec2 vUv;
varying vec4 vColor;
varying float vKind;
varying float vAdd;
vec3 wrapBox(vec3 q, vec3 box) {
  return mod(q - uCamPos + box * 0.5, box) - box * 0.5;
}
void main() {
  vec3 seed = iSeed.xyz;
  float rnd = iSeed.w;
  vec2 c = position.xy;
  vec3 p;
  vec3 col = vec3(1.0);
  float alpha = 1.0;
  float size = 0.03;
  float add = 0.0;
  vec3 right = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
  vec3 up = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
  vec3 offset;
  if (iKind < 0.5) {
    // Rain: streaks along the fall direction.
    vec3 box = vec3(30.0, 22.0, 30.0);
    vec3 vel = vec3(uWind.x * uWind.z * 9.0, -19.0 - rnd * 6.0, uWind.y * uWind.z * 9.0);
    vec3 rel = wrapBox(seed * box + vel * uTime, box);
    p = uCamPos + rel;
    vec3 dir = normalize(vel);
    vec3 side = normalize(cross(dir, normalize(rel)));
    offset = dir * c.y * (0.32 + rnd * 0.3) + side * c.x * 0.0045;
    col = uSkyHorizon * 0.9 + uAmbSky * 0.4;
    alpha = 0.34 * smoothstep(15.0, 9.0, length(rel.xz));
  } else if (iKind < 1.5) {
    // Snow.
    vec3 box = vec3(34.0, 20.0, 34.0);
    vec3 vel = vec3(uWind.x * uWind.z * 3.0, -1.5 - rnd * 0.9, uWind.y * uWind.z * 3.0);
    vec3 q = seed * box + vel * uTime;
    q.x += sin(uTime * 0.9 + rnd * 40.0) * 0.5;
    q.z += cos(uTime * 0.7 + rnd * 31.0) * 0.5;
    vec3 rel = wrapBox(q, box);
    p = uCamPos + rel;
    size = 0.018 + rnd * 0.022;
    offset = (right * c.x + up * c.y) * size;
    col = (hemiAmbient(vec3(0.0, 1.0, 0.0)) + uSunColor * 0.5) * 1.1;
    alpha = 0.9 * smoothstep(17.0, 11.0, length(rel.xz));
  } else if (iKind < 2.5) {
    // Motes of pollen that light up in the sun.
    vec3 box = vec3(26.0, 9.0, 26.0);
    vec3 q = seed * box + vec3(uWind.x, 0.0, uWind.y) * uWind.z * uTime * 0.6;
    q += vec3(sin(uTime * 0.31 + rnd * 50.0), sin(uTime * 0.23 + rnd * 20.0) * 0.6, cos(uTime * 0.27 + rnd * 33.0)) * 0.7;
    vec3 rel = wrapBox(q, box);
    p = uCamPos + rel;
    size = 0.009 + rnd * 0.011;
    offset = (right * c.x + up * c.y) * size;
    float vis = sunVisibility(p, uSunDir);
    col = uSunColor * (0.1 + 0.16 * rnd);
    // Only under the trees, near the ground: against open sky they read as stars.
    float above = p.y - terrainHeight(p.xz);
    alpha = vis * smoothstep(13.0, 8.0, length(rel)) * (0.5 + 0.5 * sin(uTime * (1.0 + rnd) + rnd * 60.0)) * (1.0 - smoothstep(2.0, 4.5, above)) * smoothstep(0.05, 0.4, above);
    add = 1.0;
  } else if (iKind < 3.5) {
    // Falling leaves.
    vec3 box = vec3(44.0, 18.0, 44.0);
    vec3 vel = vec3(uWind.x * uWind.z * 2.5, -1.0 - rnd * 0.5, uWind.y * uWind.z * 2.5);
    vec3 q = seed * box + vel * uTime;
    q.x += sin(uTime * 1.3 + rnd * 40.0) * 0.8;
    q.z += cos(uTime * 1.1 + rnd * 31.0) * 0.8;
    vec3 rel = wrapBox(q, box);
    p = uCamPos + rel;
    float ground = terrainHeight(p.xz);
    alpha = smoothstep(ground, ground + 0.6, p.y) * smoothstep(22.0, 15.0, length(rel.xz));
    size = 0.05 + rnd * 0.035;
    float rot = uTime * (2.0 + rnd * 3.0) + rnd * 50.0;
    float cs = cos(rot);
    float sn = sin(rot);
    c = vec2(c.x * cs - c.y * sn, c.x * sn + c.y * cs);
    offset = (right * c.x + up * c.y * (0.35 + 0.65 * abs(sin(rot * 0.7)))) * size;
    col = mix(uLeafA, uLeafB, fract(rnd * 7.3)) * (hemiAmbient(vec3(0.0, 1.0, 0.0)) + uSunColor * 0.6 * sunVisibility(p, uSunDir));
  } else {
    // Fireflies near the ground.
    vec3 box = vec3(46.0, 1.0, 46.0);
    vec3 q = seed * box;
    q += vec3(sin(uTime * 0.4 + rnd * 50.0), 0.0, cos(uTime * 0.33 + rnd * 33.0)) * 1.6;
    vec3 rel = wrapBox(q, box);
    p = uCamPos + rel;
    p.y = terrainHeight(p.xz) + 0.5 + seed.y * 2.2 + sin(uTime * 0.8 + rnd * 20.0) * 0.3;
    size = 0.05;
    offset = (right * c.x + up * c.y) * size;
    float pulse = pow(0.5 + 0.5 * sin(uTime * (1.2 + rnd * 1.5) + rnd * 60.0), 3.0);
    col = vec3(1.9, 2.4, 0.7) * pulse * 2.2;
    alpha = smoothstep(23.0, 14.0, length(rel.xz)) * step(0.02, pulse);
    add = 1.0;
  }
  float camDist = distance(p, uCamPos);
  alpha *= smoothstep(0.25, 1.4, camDist);
  if (alpha <= 0.002) {
    gl_Position = vec4(0.0, 0.0, -2.0, 1.0);
    return;
  }
  gl_Position = projectionMatrix * viewMatrix * vec4(p + offset, 1.0);
  vUv = position.xy;
  vColor = vec4(col, alpha);
  vKind = iKind;
  vAdd = add;
}
`;

const W_FRAG = /* glsl */ `
varying vec2 vUv;
varying vec4 vColor;
varying float vKind;
varying float vAdd;
void main() {
  float r2 = dot(vUv, vUv);
  float a;
  if (vKind < 0.5) a = 1.0 - abs(vUv.x);
  else if (vKind > 2.5 && vKind < 3.5) a = step(vUv.x * vUv.x * 3.0 + vUv.y * vUv.y, 0.92);
  else {
    a = smoothstep(1.0, 0.0, r2);
    a *= a;
  }
  a *= vColor.a;
  if (a < 0.004) discard;
  // Premultiplied output: additive kinds add light without covering what is behind them.
  gl_FragColor = vec4(vColor.rgb * a, a * (1.0 - vAdd));
}
`;

export class Weather {
  readonly mesh: THREE.Mesh | null = null;

  constructor(gfx: Gfx, env: EnvDef, heightUniforms: { [k: string]: THREE.IUniform }) {
    const q = gfx.quality.particles;
    const counts = [
      Math.round(2400 * env.rain * q),
      Math.round(2600 * env.snowfall * q),
      env.night ? 0 : Math.round(520 * env.motes * q),
      Math.round(300 * env.leaves * q),
      env.night ? Math.round(170 * q) : 0,
    ];
    const total = counts.reduce((a, b) => a + b, 0);
    if (total === 0) return;
    const seeds = new Float32Array(total * 4);
    const kinds = new Float32Array(total);
    let o = 0;
    for (let k = 0; k < counts.length; k++) {
      for (let i = 0; i < counts[k]; i++) {
        seeds[o * 4] = Math.random();
        seeds[o * 4 + 1] = Math.random();
        seeds[o * 4 + 2] = Math.random();
        seeds[o * 4 + 3] = Math.random();
        kinds[o] = k;
        o++;
      }
    }
    const geo = new THREE.InstancedBufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(QUAD, 3));
    geo.setIndex(QUAD_INDEX);
    geo.setAttribute('iSeed', new THREE.InstancedBufferAttribute(seeds, 4));
    geo.setAttribute('iKind', new THREE.InstancedBufferAttribute(kinds, 1));
    geo.instanceCount = total;
    const autumn = env.biome === 'autumn';
    const uniforms = pickGlobals(gfx.globals, {
      ...heightUniforms,
      uLeafA: { value: linearColor(autumn ? 0xd9812a : 0x7f8f3a) },
      uLeafB: { value: linearColor(autumn ? 0xb8461f : 0xa89a45) },
    });
    const mat = new THREE.ShaderMaterial({
      vertexShader: W_VERT,
      fragmentShader: W_FRAG,
      uniforms,
      transparent: true,
      depthWrite: false,
      blending: THREE.CustomBlending,
      blendSrc: THREE.OneFactor,
      blendDst: THREE.OneMinusSrcAlphaFactor,
      blendSrcAlpha: THREE.ZeroFactor,
      blendDstAlpha: THREE.OneFactor,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.frustumCulled = false;
    mesh.renderOrder = 31;
    this.mesh = mesh;
  }

  dispose(): void {
    if (!this.mesh) return;
    this.mesh.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
  }
}
