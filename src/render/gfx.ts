// Renderer core: HDR multisampled scene target, own sun shadow map, and the post-processing chain
// (bloom, light shafts, speed blur, grading, filmic tone mapping).
import * as THREE from 'three';
import { clamp } from '../core/math';
import { GlobalUniforms, createGlobals } from './shaderlib';
import { makeNoiseTexture } from './textures';

export interface Quality {
  id: 'low' | 'medium' | 'high' | 'ultra';
  /** Cap on the device pixel ratio. */
  pixelRatio: number;
  msaa: number;
  shadowSize: number;
  shadowRange: number;
  bloom: boolean;
  shafts: boolean;
  /** Vegetation and detail multipliers. */
  grass: number;
  treeNear: number;
  terrainDetail: number;
  particles: number;
  aniso: number;
}

export const QUALITY: Record<Quality['id'], Quality> = {
  low: { id: 'low', pixelRatio: 1, msaa: 0, shadowSize: 1024, shadowRange: 42, bloom: true, shafts: false, grass: 0.35, treeNear: 40, terrainDetail: 0.7, particles: 0.5, aniso: 2 },
  medium: { id: 'medium', pixelRatio: 1.25, msaa: 2, shadowSize: 2048, shadowRange: 55, bloom: true, shafts: true, grass: 0.65, treeNear: 55, terrainDetail: 0.85, particles: 0.8, aniso: 4 },
  high: { id: 'high', pixelRatio: 1.5, msaa: 4, shadowSize: 2048, shadowRange: 70, bloom: true, shafts: true, grass: 1, treeNear: 75, terrainDetail: 1, particles: 1, aniso: 8 },
  ultra: { id: 'ultra', pixelRatio: 2, msaa: 4, shadowSize: 4096, shadowRange: 90, bloom: true, shafts: true, grass: 1.5, treeNear: 110, terrainDetail: 1.25, particles: 1.4, aniso: 16 },
};

const FS_VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = position.xy * 0.5 + 0.5;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

const BLOOM_PREFILTER = /* glsl */ `
uniform sampler2D tSrc;
uniform vec2 uTexel;
uniform float uThreshold;
varying vec2 vUv;
vec3 pre(vec2 uv) {
  vec3 c = min(texture2D(tSrc, uv).rgb, vec3(60.0));
  float l = max(c.r, max(c.g, c.b));
  float soft = clamp(l - uThreshold + 0.5, 0.0, 1.0);
  soft = soft * soft * 0.5;
  float k = max(soft, l - uThreshold) / max(l, 1e-4);
  return c * k;
}
void main() {
  vec3 c = pre(vUv + uTexel * vec2(-1.0, -1.0)) + pre(vUv + uTexel * vec2(1.0, -1.0)) + pre(vUv + uTexel * vec2(-1.0, 1.0)) + pre(vUv + uTexel * vec2(1.0, 1.0));
  gl_FragColor = vec4(c * 0.25, 1.0);
}
`;

const BLOOM_DOWN = /* glsl */ `
uniform sampler2D tSrc;
uniform vec2 uTexel;
varying vec2 vUv;
void main() {
  vec3 a = texture2D(tSrc, vUv + uTexel * vec2(-2.0, -2.0)).rgb;
  vec3 b = texture2D(tSrc, vUv + uTexel * vec2(0.0, -2.0)).rgb;
  vec3 c = texture2D(tSrc, vUv + uTexel * vec2(2.0, -2.0)).rgb;
  vec3 d = texture2D(tSrc, vUv + uTexel * vec2(-2.0, 0.0)).rgb;
  vec3 e = texture2D(tSrc, vUv).rgb;
  vec3 f = texture2D(tSrc, vUv + uTexel * vec2(2.0, 0.0)).rgb;
  vec3 g = texture2D(tSrc, vUv + uTexel * vec2(-2.0, 2.0)).rgb;
  vec3 h = texture2D(tSrc, vUv + uTexel * vec2(0.0, 2.0)).rgb;
  vec3 i = texture2D(tSrc, vUv + uTexel * vec2(2.0, 2.0)).rgb;
  vec3 j = texture2D(tSrc, vUv + uTexel * vec2(-1.0, -1.0)).rgb;
  vec3 k = texture2D(tSrc, vUv + uTexel * vec2(1.0, -1.0)).rgb;
  vec3 l = texture2D(tSrc, vUv + uTexel * vec2(-1.0, 1.0)).rgb;
  vec3 m = texture2D(tSrc, vUv + uTexel * vec2(1.0, 1.0)).rgb;
  vec3 col = e * 0.125 + (a + c + g + i) * 0.03125 + (b + d + f + h) * 0.0625 + (j + k + l + m) * 0.125;
  gl_FragColor = vec4(col, 1.0);
}
`;

const BLOOM_UP = /* glsl */ `
uniform sampler2D tSrc;
uniform sampler2D tBase;
uniform vec2 uTexel;
uniform float uMix;
varying vec2 vUv;
void main() {
  vec2 t = uTexel;
  vec3 c = texture2D(tSrc, vUv).rgb * 4.0;
  c += (texture2D(tSrc, vUv + vec2(t.x, 0.0)).rgb + texture2D(tSrc, vUv - vec2(t.x, 0.0)).rgb + texture2D(tSrc, vUv + vec2(0.0, t.y)).rgb + texture2D(tSrc, vUv - vec2(0.0, t.y)).rgb) * 2.0;
  c += texture2D(tSrc, vUv + t).rgb + texture2D(tSrc, vUv - t).rgb + texture2D(tSrc, vUv + vec2(t.x, -t.y)).rgb + texture2D(tSrc, vUv + vec2(-t.x, t.y)).rgb;
  c /= 16.0;
  gl_FragColor = vec4(mix(texture2D(tBase, vUv).rgb, c, uMix), 1.0);
}
`;

const SHAFTS = /* glsl */ `
uniform sampler2D tSrc;
uniform vec2 uSunUv;
uniform float uAspect;
uniform float uStrength;
varying vec2 vUv;
float hash(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
void main() {
  vec2 d = uSunUv - vUv;
  float jitter = hash(gl_FragCoord.xy);
  const int N = 40;
  vec2 stepv = d * (0.92 / float(N));
  vec2 uv = vUv + stepv * jitter;
  float acc = 0.0;
  float wsum = 0.0;
  float w = 1.0;
  for (int i = 0; i < N; i++) {
    vec4 s = texture2D(tSrc, clamp(uv, vec2(0.001), vec2(0.999)));
    // Alpha is 0 on the sky: light only streams through where the sky is visible.
    vec2 q = (uv - uSunUv) * vec2(uAspect, 1.0);
    float nearSun = exp(-dot(q, q) * 5.0);
    acc += (1.0 - s.a) * nearSun * w;
    wsum += w;
    w *= 0.972;
    uv += stepv;
  }
  gl_FragColor = vec4(vec3(acc / wsum * uStrength), 1.0);
}
`;

const COMPOSITE = /* glsl */ `
uniform sampler2D tScene;
uniform sampler2D tBloom;
uniform sampler2D tShafts;
uniform vec3 uShaftColor;
uniform float uBloom;
uniform float uExposure;
uniform float uContrast;
uniform float uSaturation;
uniform vec3 uTint;
uniform float uVignette;
uniform float uBlur;
uniform vec2 uBlurCenter;
uniform float uAspect;
uniform float uFade;
uniform float uTime;
uniform float uDesat;
uniform vec3 uFlash;
uniform float uWetLens;
varying vec2 vUv;
float hash(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
// ACES filmic fit (Stephen Hill).
vec3 rrtOdt(vec3 v) {
  vec3 a = v * (v + 0.0245786) - 0.000090537;
  vec3 b = v * (0.983729 * v + 0.4329510) + 0.238081;
  return a / b;
}
vec3 aces(vec3 c) {
  const mat3 inM = mat3(0.59719, 0.07600, 0.02840, 0.35458, 0.90834, 0.13383, 0.04823, 0.01566, 0.83777);
  const mat3 outM = mat3(1.60475, -0.10208, -0.00327, -0.53108, 1.10813, -0.07276, -0.07367, -0.00605, 1.07602);
  c = inM * c;
  c = rrtOdt(c);
  return clamp(outM * c, 0.0, 1.0);
}
void main() {
  vec2 uv = vUv;
  vec2 dir = uv - uBlurCenter;
  float rad = length(dir * vec2(uAspect, 1.0));
  vec3 col;
  if (uBlur > 0.002) {
    float amt = uBlur * smoothstep(0.12, 0.95, rad);
    float j = hash(gl_FragCoord.xy + uTime);
    col = vec3(0.0);
    for (int i = 0; i < 10; i++) {
      float t = (float(i) + j) / 10.0;
      col += texture2D(tScene, uv - dir * amt * t).rgb;
    }
    col /= 10.0;
  } else {
    col = texture2D(tScene, uv).rgb;
  }
  vec3 bloom = texture2D(tBloom, uv).rgb;
  col = mix(col, bloom, uBloom);
  col += texture2D(tShafts, uv).rgb * uShaftColor;
  col *= uExposure;
  col = aces(col * 1.05);
  // Grade in display space.
  col = pow(col, vec3(1.0 / 2.2));
  col = (col - 0.5) * uContrast + 0.5;
  float l = dot(col, vec3(0.2126, 0.7152, 0.0722));
  col = mix(vec3(l), col, uSaturation * (1.0 - uDesat));
  col *= uTint;
  float vig = smoothstep(0.35, 1.25, rad);
  col *= 1.0 - uVignette * vig * vig;
  col = mix(col, uFlash, clamp(dot(uFlash, vec3(1.0)) * 0.0, 0.0, 1.0));
  col *= uFade;
  col += (hash(gl_FragCoord.xy * 1.37 + fract(uTime) * 61.0) - 0.5) / 255.0;
  gl_FragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}
`;

interface Caster {
  mesh: THREE.Mesh;
  depth: THREE.Material;
}

export class Gfx {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera: THREE.PerspectiveCamera;
  readonly globals: GlobalUniforms = createGlobals();
  quality: Quality;
  /** Render scale on top of the pixel ratio (dynamic resolution). */
  scale = 1;
  autoScale = true;
  width = 1;
  height = 1;

  // Post parameters, set by the game each frame.
  exposure = 1;
  contrast = 1.04;
  saturation = 1.08;
  tint = new THREE.Color(1, 1, 1);
  vignette = 0.32;
  blur = 0;
  fade = 1;
  desat = 0;
  bloomStrength = 0.07;
  shaftStrength = 0.55;
  /** Where the shadow map is centred. */
  shadowFocus = new THREE.Vector3();
  /** Default depth-only material for casters that use built-in materials. */
  readonly depthMaterial: THREE.Material;

  private hdr!: THREE.WebGLRenderTarget;
  private bloomRT: THREE.WebGLRenderTarget[] = [];
  private bloomUp: THREE.WebGLRenderTarget[] = [];
  private shaftRT!: THREE.WebGLRenderTarget;
  private shadowRT!: THREE.WebGLRenderTarget;
  private shadowCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 1, 2000);
  private casters: Caster[] = [];
  private swapped: THREE.Material[] = [];
  private postScene = new THREE.Scene();
  private postCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private postMesh: THREE.Mesh;
  private mPre: THREE.ShaderMaterial;
  private mDown: THREE.ShaderMaterial;
  private mUp: THREE.ShaderMaterial;
  private mShafts: THREE.ShaderMaterial;
  private mComposite: THREE.ShaderMaterial;
  private black: THREE.DataTexture;
  private frameMs = 16;
  private scaleTimer = 0;
  private tmpV = new THREE.Vector3();
  private tmpM = new THREE.Matrix4();
  private lightView = new THREE.Matrix4();
  private pixelRatio = 1;

  constructor(canvas: HTMLCanvasElement, quality: Quality) {
    this.quality = quality;
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: false, alpha: false, depth: false, stencil: false, powerPreference: 'high-performance' });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.NoToneMapping;
    this.renderer.autoClear = true;
    this.renderer.setClearColor(0x000000, 0);
    this.renderer.info.autoReset = false;
    this.camera = new THREE.PerspectiveCamera(68, 1, 0.2, 14000);
    this.scene.matrixWorldAutoUpdate = true;

    this.globals.uNoiseTex.value = makeNoiseTexture(Math.min(quality.aniso, this.renderer.capabilities.getMaxAnisotropy()));

    const dm = new THREE.MeshBasicMaterial();
    dm.colorWrite = false;
    this.depthMaterial = dm;

    const tri = new THREE.BufferGeometry();
    tri.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
    const mk = (fs: string, uniforms: { [k: string]: THREE.IUniform }): THREE.ShaderMaterial =>
      new THREE.ShaderMaterial({ vertexShader: FS_VERT, fragmentShader: fs, uniforms, depthTest: false, depthWrite: false, toneMapped: false });
    this.mPre = mk(BLOOM_PREFILTER, { tSrc: { value: null }, uTexel: { value: new THREE.Vector2() }, uThreshold: { value: 1.6 } });
    this.mDown = mk(BLOOM_DOWN, { tSrc: { value: null }, uTexel: { value: new THREE.Vector2() } });
    this.mUp = mk(BLOOM_UP, { tSrc: { value: null }, tBase: { value: null }, uTexel: { value: new THREE.Vector2() }, uMix: { value: 0.6 } });
    this.mShafts = mk(SHAFTS, { tSrc: { value: null }, uSunUv: { value: new THREE.Vector2() }, uAspect: { value: 1 }, uStrength: { value: 1 } });
    this.mComposite = mk(COMPOSITE, {
      tScene: { value: null },
      tBloom: { value: null },
      tShafts: { value: null },
      uShaftColor: { value: new THREE.Color() },
      uBloom: { value: 0.07 },
      uExposure: { value: 1 },
      uContrast: { value: 1 },
      uSaturation: { value: 1 },
      uTint: { value: new THREE.Color(1, 1, 1) },
      uVignette: { value: 0.3 },
      uBlur: { value: 0 },
      uBlurCenter: { value: new THREE.Vector2(0.5, 0.5) },
      uAspect: { value: 1 },
      uFade: { value: 1 },
      uTime: { value: 0 },
      uDesat: { value: 0 },
      uFlash: { value: new THREE.Color(0, 0, 0) },
      uWetLens: { value: 0 },
    });
    this.postMesh = new THREE.Mesh(tri, this.mComposite);
    this.postMesh.frustumCulled = false;
    this.postScene.add(this.postMesh);
    this.black = new THREE.DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1);
    this.black.needsUpdate = true;

    this.buildShadowTarget();
    this.resize(canvas.clientWidth || 1280, canvas.clientHeight || 720, window.devicePixelRatio || 1);
  }

  get maxAnisotropy(): number {
    return Math.min(this.quality.aniso, this.renderer.capabilities.getMaxAnisotropy());
  }

  private buildShadowTarget(): void {
    this.shadowRT?.dispose();
    const s = this.quality.shadowSize;
    const depth = new THREE.DepthTexture(s, s, THREE.UnsignedIntType);
    depth.compareFunction = THREE.LessEqualCompare;
    depth.minFilter = THREE.LinearFilter;
    depth.magFilter = THREE.LinearFilter;
    this.shadowRT = new THREE.WebGLRenderTarget(s, s, { depthTexture: depth, depthBuffer: true, generateMipmaps: false });
    this.globals.uShadowMap.value = depth;
    this.shadowCam.layers.set(1);
  }

  setQuality(q: Quality): void {
    const shadowChanged = q.shadowSize !== this.quality.shadowSize;
    this.quality = q;
    if (shadowChanged) this.buildShadowTarget();
    this.resize(this.width, this.height, this.pixelRatio);
  }

  resize(w: number, h: number, devicePixelRatio: number): void {
    this.width = Math.max(1, Math.floor(w));
    this.height = Math.max(1, Math.floor(h));
    this.pixelRatio = devicePixelRatio;
    const pr = Math.min(devicePixelRatio, this.quality.pixelRatio);
    this.renderer.setPixelRatio(pr);
    this.renderer.setSize(this.width, this.height, false);
    this.camera.aspect = this.width / this.height;
    this.camera.updateProjectionMatrix();
    this.buildTargets();
  }

  private buildTargets(): void {
    const pr = Math.min(this.pixelRatio, this.quality.pixelRatio) * this.scale;
    const w = Math.max(8, Math.round(this.width * pr));
    const h = Math.max(8, Math.round(this.height * pr));
    this.hdr?.dispose();
    this.hdr = new THREE.WebGLRenderTarget(w, h, {
      type: THREE.HalfFloatType,
      format: THREE.RGBAFormat,
      samples: this.quality.msaa,
      depthBuffer: true,
      stencilBuffer: false,
      generateMipmaps: false,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
    });
    for (const rt of this.bloomRT) rt.dispose();
    for (const rt of this.bloomUp) rt.dispose();
    this.bloomRT = [];
    this.bloomUp = [];
    let bw = Math.max(2, w >> 1);
    let bh = Math.max(2, h >> 1);
    const opt = { type: THREE.HalfFloatType, format: THREE.RGBAFormat, depthBuffer: false, generateMipmaps: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter };
    for (let i = 0; i < 6; i++) {
      this.bloomRT.push(new THREE.WebGLRenderTarget(bw, bh, opt));
      this.bloomUp.push(new THREE.WebGLRenderTarget(bw, bh, opt));
      bw = Math.max(2, bw >> 1);
      bh = Math.max(2, bh >> 1);
    }
    this.shaftRT?.dispose();
    this.shaftRT = new THREE.WebGLRenderTarget(Math.max(2, w >> 2), Math.max(2, h >> 2), opt);
  }

  /** Register a mesh as a sun shadow caster. `depth` is needed for custom vertex shaders / alpha tests. */
  addCaster(mesh: THREE.Mesh, depth?: THREE.Material): void {
    mesh.layers.enable(1);
    this.casters.push({ mesh, depth: depth ?? this.depthMaterial });
  }

  /** Register every mesh below `root` that uses built-in materials. */
  addCasters(root: THREE.Object3D): void {
    root.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && !this.casters.some((c) => c.mesh === m)) this.addCaster(m);
    });
  }

  removeCasters(root: THREE.Object3D): void {
    const set = new Set<THREE.Object3D>();
    root.traverse((o) => set.add(o));
    this.casters = this.casters.filter((c) => !set.has(c.mesh));
  }

  clearCasters(): void {
    this.casters.length = 0;
  }

  private pass(mat: THREE.ShaderMaterial, target: THREE.WebGLRenderTarget | null): void {
    this.postMesh.material = mat;
    this.renderer.setRenderTarget(target);
    this.renderer.render(this.postScene, this.postCam);
  }

  private renderShadow(): void {
    const g = this.globals;
    const range = this.quality.shadowRange;
    const size = this.quality.shadowSize;
    const sun = g.uSunDir.value;
    // Light view: looking along -sun. Snap the focus to whole texels so the shadow does not shimmer.
    const up = Math.abs(sun.y) > 0.98 ? this.tmpV.set(1, 0, 0) : this.tmpV.set(0, 1, 0);
    this.lightView.lookAt(sun, new THREE.Vector3(0, 0, 0), up);
    const inv = this.tmpM.copy(this.lightView).invert();
    const f = this.shadowFocus.clone().applyMatrix4(inv);
    const texel = (2 * range) / size;
    f.x = Math.round(f.x / texel) * texel;
    f.y = Math.round(f.y / texel) * texel;
    f.applyMatrix4(this.lightView);
    const cam = this.shadowCam;
    const depthRange = 420;
    cam.left = -range;
    cam.right = range;
    cam.top = range;
    cam.bottom = -range;
    cam.near = 1;
    cam.far = depthRange * 2;
    cam.position.copy(f).addScaledVector(sun, depthRange);
    cam.quaternion.setFromRotationMatrix(this.lightView);
    cam.updateMatrixWorld(true);
    cam.updateProjectionMatrix();
    g.uShadowMatrix.value.set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1).multiply(cam.projectionMatrix).multiply(cam.matrixWorldInverse);
    g.uShadowParams.value.set(1 / size, texel, range, 1);
    g.uShadowCenter.value.copy(f);

    this.swapped.length = 0;
    for (const c of this.casters) {
      this.swapped.push(c.mesh.material as THREE.Material);
      c.mesh.material = c.depth;
    }
    // While drawing into the shadow map nothing may sample it.
    const map = g.uShadowMap.value;
    g.uShadowMap.value = null;
    this.renderer.setRenderTarget(this.shadowRT);
    this.renderer.clear(true, true, false);
    this.renderer.render(this.scene, cam);
    g.uShadowMap.value = map;
    for (let i = 0; i < this.casters.length; i++) this.casters[i].mesh.material = this.swapped[i];
  }

  /** Render one frame. `dtMs` drives the dynamic resolution controller. */
  render(time: number, dtMs: number): void {
    const g = this.globals;
    const r = this.renderer;
    r.info.reset();
    g.uTime.value = time;
    this.camera.updateMatrixWorld(true);
    g.uCamPos.value.setFromMatrixPosition(this.camera.matrixWorld);

    this.renderShadow();

    r.setRenderTarget(this.hdr);
    r.clear(true, true, false);
    r.render(this.scene, this.camera);

    const w = this.hdr.width;
    const h = this.hdr.height;
    let bloomTex: THREE.Texture = this.black;
    if (this.quality.bloom) {
      this.mPre.uniforms.tSrc.value = this.hdr.texture;
      this.mPre.uniforms.uTexel.value.set(0.5 / w, 0.5 / h);
      this.pass(this.mPre, this.bloomRT[0]);
      for (let i = 1; i < this.bloomRT.length; i++) {
        const src = this.bloomRT[i - 1];
        this.mDown.uniforms.tSrc.value = src.texture;
        this.mDown.uniforms.uTexel.value.set(1 / src.width, 1 / src.height);
        this.pass(this.mDown, this.bloomRT[i]);
      }
      let cur = this.bloomRT[this.bloomRT.length - 1];
      for (let i = this.bloomRT.length - 2; i >= 0; i--) {
        this.mUp.uniforms.tSrc.value = cur.texture;
        this.mUp.uniforms.tBase.value = this.bloomRT[i].texture;
        this.mUp.uniforms.uTexel.value.set(1 / cur.width, 1 / cur.height);
        this.pass(this.mUp, this.bloomUp[i]);
        cur = this.bloomUp[i];
      }
      bloomTex = cur.texture;
    }

    let shaftTex: THREE.Texture = this.black;
    const sunView = this.tmpV.copy(g.uSunDir.value).transformDirection(this.camera.matrixWorldInverse);
    if (this.quality.shafts && sunView.z < -0.05 && this.shaftStrength > 0) {
      const p = this.tmpV.copy(g.uSunDir.value).multiplyScalar(5000).add(g.uCamPos.value).project(this.camera);
      const su = p.x * 0.5 + 0.5;
      const sv = p.y * 0.5 + 0.5;
      const off = Math.max(Math.abs(p.x), Math.abs(p.y));
      const vis = clamp(1.9 - off, 0, 1);
      if (vis > 0) {
        this.mShafts.uniforms.tSrc.value = this.hdr.texture;
        this.mShafts.uniforms.uSunUv.value.set(su, sv);
        this.mShafts.uniforms.uAspect.value = w / h;
        this.mShafts.uniforms.uStrength.value = this.shaftStrength * vis;
        this.pass(this.mShafts, this.shaftRT);
        shaftTex = this.shaftRT.texture;
      }
    }

    const u = this.mComposite.uniforms;
    u.tScene.value = this.hdr.texture;
    u.tBloom.value = bloomTex;
    u.tShafts.value = shaftTex;
    u.uShaftColor.value.copy(g.uSunColor.value).multiplyScalar(0.33);
    u.uBloom.value = this.quality.bloom ? this.bloomStrength : 0;
    u.uExposure.value = this.exposure;
    u.uContrast.value = this.contrast;
    u.uSaturation.value = this.saturation;
    u.uTint.value.copy(this.tint);
    u.uVignette.value = this.vignette;
    u.uBlur.value = this.blur;
    u.uAspect.value = w / h;
    u.uFade.value = this.fade;
    u.uTime.value = time;
    u.uDesat.value = this.desat;
    this.pass(this.mComposite, null);

    // Dynamic resolution: keep the frame time near the display rate.
    if (this.autoScale && dtMs > 0) {
      this.frameMs += (Math.min(dtMs, 100) - this.frameMs) * 0.05;
      this.scaleTimer += dtMs;
      if (this.scaleTimer > 1200) {
        this.scaleTimer = 0;
        let s = this.scale;
        if (this.frameMs > 21) s = Math.max(0.55, s - (this.frameMs > 30 ? 0.15 : 0.08));
        else if (this.frameMs < 14.5) s = Math.min(1, s + 0.05);
        if (Math.abs(s - this.scale) > 0.001) {
          this.scale = s;
          this.buildTargets();
        }
      }
    }
  }

  /** Internal render resolution in pixels. */
  get renderSize(): [number, number] {
    return [this.hdr.width, this.hdr.height];
  }
}
