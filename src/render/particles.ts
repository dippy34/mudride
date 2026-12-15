// Billboard particle pool (dust, mud, splashes, snow powder, sparks) and weather precipitation.
import {
  AdditiveBlending, BufferAttribute, Color, DynamicDrawUsage, InstancedBufferAttribute, InstancedBufferGeometry,
  Mesh, NormalBlending, PlaneGeometry, ShaderMaterial, Vector3, type PerspectiveCamera, type Scene,
} from 'three';
import { ATMOS_GLSL, atmosUniforms } from './atmosphere';

export type PKind = 'dust' | 'mud' | 'splash' | 'snow' | 'sand' | 'spark' | 'leaf' | 'confetti';

const PVERT = /* glsl */ `
attribute vec4 aPos;   // xyz, size
attribute vec4 aCol;   // rgb, alpha
attribute vec2 aRot;   // rotation, stretch
varying vec4 vCol;
varying vec2 vUv;
varying vec3 vW;
void main() {
  vec3 right = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
  vec3 up = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
  float c = cos(aRot.x), s = sin(aRot.x);
  vec2 p = vec2(position.x * c - position.y * s, position.x * s + position.y * c);
  p.y *= aRot.y;
  vec3 w = aPos.xyz + (right * p.x + up * p.y) * aPos.w;
  vW = w;
  vCol = aCol;
  vUv = uv;
  gl_Position = projectionMatrix * viewMatrix * vec4(w, 1.0);
}`;
const PFRAG = /* glsl */ `
${ATMOS_GLSL}
uniform float uSoft;
uniform float uLit;
uniform float uSunInt;
varying vec4 vCol;
varying vec2 vUv;
varying vec3 vW;
void main() {
  vec2 d = vUv - 0.5;
  float r = length(d) * 2.0;
  float a = uSoft > 0.5 ? (1.0 - smoothstep(0.0, 1.0, r)) * (1.0 - smoothstep(0.0, 1.0, r)) : 1.0 - smoothstep(0.8, 1.0, r);
  a *= vCol.a;
  if (a < 0.003) discard;
  vec3 light = mix(vec3(1.0), uSunColor * (0.35 + 0.25 * uSunInt) + skyBase(vec3(0.0, 1.0, 0.0)) * 0.6, uLit);
  vec3 col = vCol.rgb * light;
  vec3 fd = vW - cameraPosition; float fdist = length(fd);
  col = mix(col, fogColorFor(fd / fdist), fogAmount(cameraPosition, fd / fdist, fdist));
  gl_FragColor = vec4(col, a);
}`;

interface P { x: number; y: number; z: number; vx: number; vy: number; vz: number; life: number; max: number; size: number; grow: number; r: number; g: number; b: number; a: number; rot: number; vr: number; drag: number; grav: number; stretch: number; ground: boolean }

export class ParticleSystem {
  private pool: P[] = [];
  private mesh: Mesh;
  private aPos: InstancedBufferAttribute;
  private aCol: InstancedBufferAttribute;
  private aRot: InstancedBufferAttribute;
  private geo: InstancedBufferGeometry;
  private max: number;
  groundAt: (x: number, z: number) => number = () => -1e9;

  constructor(scene: Scene, max = 3000, additive = false, lit = 1) {
    this.max = max;
    const g = new InstancedBufferGeometry();
    const base = new PlaneGeometry(1, 1);
    g.index = base.index;
    g.setAttribute('position', base.getAttribute('position'));
    g.setAttribute('uv', base.getAttribute('uv'));
    this.aPos = new InstancedBufferAttribute(new Float32Array(max * 4), 4).setUsage(DynamicDrawUsage) as InstancedBufferAttribute;
    this.aCol = new InstancedBufferAttribute(new Float32Array(max * 4), 4).setUsage(DynamicDrawUsage) as InstancedBufferAttribute;
    this.aRot = new InstancedBufferAttribute(new Float32Array(max * 2), 2).setUsage(DynamicDrawUsage) as InstancedBufferAttribute;
    g.setAttribute('aPos', this.aPos); g.setAttribute('aCol', this.aCol); g.setAttribute('aRot', this.aRot);
    g.instanceCount = 0;
    this.geo = g;
    const mat = new ShaderMaterial({
      vertexShader: PVERT, fragmentShader: PFRAG, transparent: true, depthWrite: false,
      blending: additive ? AdditiveBlending : NormalBlending,
      uniforms: { ...atmosUniforms, uSoft: { value: 1 }, uLit: { value: lit } },
    });
    this.mesh = new Mesh(g, mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 5;
    scene.add(this.mesh);
  }

  emit(kind: PKind, pos: Vector3, vel: Vector3, count: number, color?: Color, spread = 1) {
    for (let i = 0; i < count; i++) {
      if (this.pool.length >= this.max) this.pool.shift();
      const rnd = () => Math.random() * 2 - 1;
      const p: P = { x: pos.x + rnd() * 0.15 * spread, y: pos.y + Math.random() * 0.1, z: pos.z + rnd() * 0.15 * spread, vx: vel.x, vy: vel.y, vz: vel.z, life: 0, max: 1, size: 0.3, grow: 1, r: 1, g: 1, b: 1, a: 1, rot: Math.random() * 6.28, vr: rnd() * 2, drag: 1.5, grav: 0, stretch: 1, ground: false };
      const c = color ?? new Color(0.6, 0.5, 0.4);
      switch (kind) {
        case 'dust': case 'sand':
          p.vx += rnd() * 1.2 * spread; p.vy += Math.random() * 1.2; p.vz += rnd() * 1.2 * spread;
          p.max = 1.2 + Math.random() * 1.6; p.size = 0.25 + Math.random() * 0.3; p.grow = 1.3; p.a = 0.32; p.drag = 2.2; p.grav = -0.15;
          p.r = c.r; p.g = c.g; p.b = c.b; break;
        case 'snow':
          p.vx += rnd() * 1.5; p.vy += Math.random() * 1.8; p.vz += rnd() * 1.5;
          p.max = 0.9 + Math.random() * 1.2; p.size = 0.2 + Math.random() * 0.3; p.grow = 1.6; p.a = 0.6; p.drag = 2.5; p.grav = 1.2;
          p.r = 0.95; p.g = 0.97; p.b = 1.0; break;
        case 'mud':
          p.vx += rnd() * 1.8; p.vy += 1 + Math.random() * 2.5; p.vz += rnd() * 1.8;
          p.max = 0.8 + Math.random() * 0.6; p.size = 0.04 + Math.random() * 0.06; p.grow = 0; p.a = 1; p.drag = 0.4; p.grav = 9.8; p.ground = true;
          p.r = c.r * 0.7; p.g = c.g * 0.7; p.b = c.b * 0.7; break;
        case 'splash':
          p.vx += rnd() * 2.2; p.vy += 1.5 + Math.random() * 3; p.vz += rnd() * 2.2;
          p.max = 0.6 + Math.random() * 0.5; p.size = 0.06 + Math.random() * 0.12; p.grow = 0.5; p.a = 0.75; p.drag = 0.6; p.grav = 9.8;
          p.r = 0.85; p.g = 0.92; p.b = 1.0; break;
        case 'spark':
          p.vx += rnd() * 3; p.vy += Math.random() * 3; p.vz += rnd() * 3;
          p.max = 0.3 + Math.random() * 0.3; p.size = 0.03; p.grow = 0; p.a = 1; p.drag = 0.5; p.grav = 9.8; p.stretch = 4;
          p.r = 3; p.g = 1.6; p.b = 0.5; break;
        case 'leaf':
          p.vx += rnd() * 1.5; p.vy += 0.5 + Math.random() * 1.5; p.vz += rnd() * 1.5;
          p.max = 2 + Math.random() * 2; p.size = 0.08; p.grow = 0; p.a = 1; p.drag = 3; p.grav = 2; p.vr = rnd() * 6; p.ground = true;
          p.r = c.r; p.g = c.g; p.b = c.b; break;
        case 'confetti':
          p.vx += rnd() * 4; p.vy += 3 + Math.random() * 5; p.vz += rnd() * 4;
          p.max = 3 + Math.random() * 2; p.size = 0.07; p.grow = 0; p.a = 1; p.drag = 1.8; p.grav = 3; p.vr = rnd() * 10; p.stretch = 0.5;
          { const hues = [[1, 0.3, 0.2], [0.2, 0.5, 1], [1, 0.85, 0.2], [0.3, 0.9, 0.4], [1, 1, 1]]; const h = hues[(Math.random() * hues.length) | 0]; p.r = h[0]; p.g = h[1]; p.b = h[2]; }
          break;
      }
      this.pool.push(p);
    }
  }

  update(dt: number) {
    const ps = this.pool;
    let w = 0;
    for (let i = 0; i < ps.length; i++) {
      const p = ps[i];
      p.life += dt;
      if (p.life >= p.max) continue;
      const dr = Math.exp(-p.drag * dt);
      p.vx *= dr; p.vz *= dr; p.vy = p.vy * dr - p.grav * dt;
      p.x += p.vx * dt; p.y += p.vy * dt; p.z += p.vz * dt;
      p.rot += p.vr * dt;
      if (p.ground) {
        const g = this.groundAt(p.x, p.z);
        if (p.y < g + 0.02) { p.y = g + 0.02; p.vx *= 0.3; p.vz *= 0.3; p.vy = 0; p.grav = 0; p.vr = 0; }
      }
      ps[w++] = p;
    }
    ps.length = w;
    const n = Math.min(ps.length, this.max);
    const ap = this.aPos.array as Float32Array, ac = this.aCol.array as Float32Array, ar = this.aRot.array as Float32Array;
    for (let i = 0; i < n; i++) {
      const p = ps[i];
      const t = p.life / p.max;
      ap[i * 4] = p.x; ap[i * 4 + 1] = p.y; ap[i * 4 + 2] = p.z; ap[i * 4 + 3] = p.size * (1 + p.grow * t);
      ac[i * 4] = p.r; ac[i * 4 + 1] = p.g; ac[i * 4 + 2] = p.b;
      ac[i * 4 + 3] = p.a * Math.min(1, t * 8) * (1 - t * t);
      ar[i * 2] = p.rot; ar[i * 2 + 1] = p.stretch;
    }
    this.geo.instanceCount = n;
    this.aPos.needsUpdate = true; this.aCol.needsUpdate = true; this.aRot.needsUpdate = true;
  }

  clear() { this.pool.length = 0; }
  dispose() { this.mesh.removeFromParent(); this.geo.dispose(); (this.mesh.material as ShaderMaterial).dispose(); }
}

/** Rain streaks / snowflakes around the camera. */
export class Precipitation {
  private sys: ParticleSystem;
  private acc = 0;
  constructor(scene: Scene, public kind: 'rain' | 'snow', public rate = 1) {
    this.sys = new ParticleSystem(scene, kind === 'rain' ? 5000 : 4000, false, kind === 'rain' ? 0.6 : 1);
  }
  update(dt: number, cam: PerspectiveCamera, wind: number) {
    const perSec = (this.kind === 'rain' ? 3200 : 900) * this.rate;
    this.acc += perSec * dt;
    const p = new Vector3(), v = new Vector3();
    const c = new Color();
    while (this.acc > 1) {
      this.acc -= 1;
      const r = Math.sqrt(Math.random()) * 26, a = Math.random() * 6.28;
      p.set(cam.position.x + Math.cos(a) * r, cam.position.y + 8 + Math.random() * 10, cam.position.z + Math.sin(a) * r);
      if (this.kind === 'rain') {
        v.set(wind * 2.5, -16, wind * 1.2);
        this.sys.emit('spark', p, v, 1, c);
      } else {
        v.set(wind * 1.5, -1.3, wind * 0.8);
        this.sys.emit('snow', p, v, 1, c);
      }
    }
    // re-style the emitted drops
    const pool = (this.sys as unknown as { pool: { r: number; g: number; b: number; a: number; size: number; stretch: number; grav: number; drag: number; max: number; grow: number; vx: number; vy: number; vz: number; life: number; rot: number; vr: number }[] }).pool;
    for (const q of pool) {
      if (q.life > 0) continue;
      q.rot = 0; q.vr = 0;
      if (this.kind === 'rain') { q.r = 0.75; q.g = 0.8; q.b = 0.88; q.a = 0.35; q.size = 0.012; q.stretch = 45; q.grav = 0; q.drag = 0; q.max = 1.6; q.grow = 0; q.vx = wind * 2.5; q.vy = -16; q.vz = wind * 1.2; }
      else { q.a = 0.85; q.size = 0.035 + Math.random() * 0.03; q.grav = 0; q.drag = 0; q.max = 9; q.grow = 0; q.stretch = 1; q.vx = wind * 1.5 + (Math.random() - 0.5); q.vy = -1.1 - Math.random() * 0.5; q.vz = wind * 0.8 + (Math.random() - 0.5); }
    }
    this.sys.update(dt);
  }
  dispose() { this.sys.dispose(); }
}
