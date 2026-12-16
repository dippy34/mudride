// The forest: tens of thousands of trees drawn as full models near the camera and as baked
// two-view impostors further away, with per-tree cross-fade distances so there is no visible LOD ring.
import * as THREE from 'three';
import { World } from '../sim/world';
import { Gfx } from './gfx';
import { GLSL_ATMOSPHERE, GLSL_GLOBALS, GLSL_LIGHTING, linearColor, pickGlobals } from './shaderlib';
import { TreeModel, buildTreeModel } from './treeModels';

const CHUNK = 110;
const NEAR_CELL = 32;
const NEAR_CAP = 2600;

const TREE_VERT = /* glsl */ `
${GLSL_GLOBALS}
attribute vec4 aInst;
attribute vec2 aInst2;
#ifdef IMPOSTOR
#else
attribute vec4 aData;
#endif
uniform vec4 uLod;    // near radius, band, mode (+1 near model, -1 impostor), bake flag
uniform vec4 uTree;   // height, snow, -, -
varying vec2 vUv;
varying vec3 vWorld;
varying vec3 vN;
varying vec3 vT;
varying vec4 vData;
varying vec2 vInst;
void main() {
  float c = cos(aInst2.x);
  float s = sin(aInst2.x);
  mat2 rot = mat2(c, s, -s, c);
  vec3 p = position * aInst.w;
  p.xz = rot * p.xz;
  vec3 n = normal;
  n.xz = rot * n.xz;
  float hf = clamp(position.y / uTree.x, 0.0, 1.0);
  #ifdef IMPOSTOR
    vec4 data = vec4(1.0, hf, 1.0, 0.5);
    vec3 tng = vec3(n.z, 0.0, -n.x);
    vT = tng;
  #else
    vec4 data = aData;
    vT = vec3(0.0);
  #endif
  if (uLod.w < 0.5) {
    float phase = aInst.x * 0.071 + aInst.z * 0.053;
    float bend = (sin(uTime * 0.9 + phase) * 0.55 + sin(uTime * 2.3 + phase * 1.7) * 0.22 + 0.4) * uWind.z;
    p.xz += uWind.xy * bend * hf * hf * 0.055 * uTree.x * aInst.w;
    float fl = sin(uTime * 3.9 + phase * 3.1 + position.y * 1.7 + position.x * 2.3) * data.y * uWind.z;
    p.y += fl * 0.07 * data.x;
    p.xz += vec2(uWind.y, -uWind.x) * fl * 0.05 * data.x;
  }
  vec3 wp = aInst.xyz + p;
  if (uLod.w < 0.5) {
    float d = distance(aInst.xz, uCamPos.xz);
    float thr = uLod.x + (aInst2.y - 0.5) * uLod.y;
    float show = uLod.z > 0.0 ? step(d, thr) : step(thr, d);
    wp = mix(aInst.xyz, wp, show);
  }
  vUv = uv;
  vWorld = wp;
  vN = n;
  vData = data;
  vInst = vec2(aInst2.y, hf);
  gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
}
`;

const TREE_FRAG = /* glsl */ `
${GLSL_GLOBALS}
${GLSL_ATMOSPHERE}
${GLSL_LIGHTING}
uniform sampler2D tMap;
uniform vec4 uTree;
uniform vec3 uLeafA;
uniform vec3 uLeafB;
varying vec2 vUv;
varying vec3 vWorld;
varying vec3 vN;
varying vec3 vT;
varying vec4 vData;
varying vec2 vInst;
void main() {
  vec4 tex = texture2D(tMap, vUv);
  float fol = step(0.5, vData.x);
  float a = mix(1.0, tex.a, fol);
  #ifdef DEPTH_ONLY
    if (a < 0.38) discard;
    gl_FragColor = vec4(1.0);
  #else
    #ifdef BAKE
      if (a < 0.3) discard;
      vec3 nb = normalize(vN);
      vec3 leafB = mix(uLeafA, uLeafB, vData.z) * (0.86 + 0.28 * tex.g);
      vec3 alb = mix(pow(tex.rgb, vec3(2.2)), leafB, fol) * (0.74 + 0.26 * nb.y);
      alb = mix(alb, vec3(0.86, 0.9, 0.96), uTree.y * fol * smoothstep(0.3, 0.8, vData.w * 0.6 + nb.y * 0.5));
      gl_FragColor = vec4(pow(alb, vec3(1.0 / 2.2)), 1.0);
    #else
      float alpha = clamp((a - 0.42) / max(fwidth(a), 1e-3) + 0.5, 0.0, 1.0);
      if (alpha < 0.03) discard;
      // Boughs dissolve when the camera brushes past them instead of smearing across the lens.
      float camD = distance(vWorld, uCamPos);
      if (fol > 0.5 && camD < 7.0) {
        float keep = smoothstep(2.5, 7.0, camD);
        if (keep < fract(dot(gl_FragCoord.xy, vec2(0.7548777, 0.5698403)))) discard;
      }
      vec3 albedo = tex.rgb;
      vec3 N;
      float inner = 1.0;
      #ifdef IMPOSTOR
        albedo = pow(albedo, vec3(2.2));
        float fx = fract(vUv.x * 2.0) * 2.0 - 1.0;
        vec3 nf = normalize(vN) * (gl_FrontFacing ? 1.0 : -1.0);
        N = normalize(normalize(vT) * fx * 0.85 + nf * sqrt(max(1.0 - fx * fx * 0.72, 0.05)) + vec3(0.0, 0.4, 0.0));
      #else
        N = normalize(vN);
        if (fol < 0.5 && !gl_FrontFacing) N = -N;
        // Foliage colour comes from the per-vertex shade (dark inside the crown, light at the tips).
        albedo = mix(albedo, mix(uLeafA, uLeafB, vData.z) * (0.86 + 0.28 * tex.g), fol);
        // The underside of a bough is in the tree's own shade.
        if (fol > 0.5 && !gl_FrontFacing) { albedo *= 0.5; inner = 0.6; }
        float snow = uTree.y * fol * smoothstep(0.3, 0.8, vData.w * 0.6 + N.y * 0.5);
        albedo = mix(albedo, vec3(0.86, 0.9, 0.96), snow);
      #endif
      albedo *= mix(0.8, 1.2, vInst.x);
      vec3 V = normalize(uCamPos - vWorld);
      float ndl = dot(N, uSunDir);
      float wrap = mix(max(ndl, 0.0), clamp((ndl + 0.45) / 1.45, 0.0, 1.0), fol);
      wrap *= mix(1.0, inner, fol);
      float canopyVis = mix(bakedCanopy(vWorld), 1.0, clamp(vInst.y * 1.1, 0.0, 1.0));
      float vis = sunShadow(vWorld, N, canopyVis) * bakedShade(vWorld);
      vec3 amb = hemiAmbient(N) * mix(1.25, 0.62 + 0.38 * vInst.y, fol);
      vec3 col = albedo * (uSunColor * wrap * vis + amb);
      float back = pow(max(dot(V, -uSunDir), 0.0), 4.0) * fol;
      col += albedo * uSunColor * back * 0.35 * vis;
      col += lampLight(vWorld, N) * albedo;
      col = applyAtmosphere(col, vWorld);
      gl_FragColor = vec4(col, alpha);
    #endif
  #endif
}
`;

interface SpeciesSet {
  model: TreeModel;
  impostor: THREE.WebGLRenderTarget;
  nearGeo: THREE.InstancedBufferGeometry;
  shadowGeo: THREE.InstancedBufferGeometry;
  nearInst: THREE.InstancedBufferAttribute;
  nearInst2: THREE.InstancedBufferAttribute;
  nearMesh: THREE.Mesh;
  nearCount: number;
  materials: THREE.ShaderMaterial[];
}

export class Forest {
  readonly group = new THREE.Group();
  private sets: SpeciesSet[] = [];
  private cells = new Map<number, number[]>();
  private lastX = 1e9;
  private lastZ = 1e9;
  private lodUniform = { value: new THREE.Vector4(80, 14, 1, 0) };
  private disposables: { dispose(): void }[] = [];
  nearVisible = 0;

  private constructor(private gfx: Gfx, private world: World) {}

  static *build(gfx: Gfx, world: World): Generator<number, Forest, void> {
    const f = new Forest(gfx, world);
    const trees = world.scatter.trees;
    const defs = world.level.env.trees;
    const g = gfx.globals;
    const nearR = gfx.quality.treeNear;
    f.lodUniform.value.set(nearR, 16, 1, 0);

    // Spatial hash for the near-model pass.
    for (let i = 0; i < trees.count; i++) {
      const key = Math.floor(trees.x[i] / NEAR_CELL) * 4096 + Math.floor(trees.z[i] / NEAR_CELL) + 2048 * 4096 + 2048;
      let list = f.cells.get(key);
      if (!list) {
        list = [];
        f.cells.set(key, list);
      }
      list.push(i);
    }

    for (let si = 0; si < defs.length; si++) {
      const model = buildTreeModel(defs[si].species, gfx.maxAnisotropy);
      const treeU = { value: new THREE.Vector4(model.height, model.shape.snow, 0, 0) };
      const leafA = { value: linearColor(model.shape.leafDark) };
      const leafB = { value: linearColor(model.shape.leafLight) };
      const mk = (defines: { [k: string]: string }, map: THREE.Texture, lod: THREE.IUniform, depthOnly: boolean): THREE.ShaderMaterial => {
        const m = new THREE.ShaderMaterial({
          vertexShader: TREE_VERT,
          fragmentShader: TREE_FRAG,
          uniforms: pickGlobals(g, { tMap: { value: map }, uTree: treeU, uLod: lod, uLeafA: leafA, uLeafB: leafB }),
          defines: depthOnly ? { ...defines, DEPTH_ONLY: '1' } : defines,
          side: THREE.DoubleSide,
        });
        if (depthOnly) m.colorWrite = false;
        else m.alphaToCoverage = gfx.quality.msaa > 0;
        f.disposables.push(m);
        return m;
      };

      // --- Bake the impostor: two orthographic side views -------------------------------------
      const bakeGeo = new THREE.InstancedBufferGeometry();
      bakeGeo.index = model.geometry.index;
      for (const name of ['position', 'normal', 'uv', 'aData']) bakeGeo.setAttribute(name, model.geometry.getAttribute(name));
      bakeGeo.setAttribute('aInst', new THREE.InstancedBufferAttribute(new Float32Array([0, 0, 0, 1]), 4));
      bakeGeo.setAttribute('aInst2', new THREE.InstancedBufferAttribute(new Float32Array([0, 0.5]), 2));
      bakeGeo.instanceCount = 1;
      const bakeMat = mk({ BAKE: '1' }, model.atlas, { value: new THREE.Vector4(0, 0, 1, 1) }, false);
      bakeMat.alphaToCoverage = false;
      const bakeMesh = new THREE.Mesh(bakeGeo, bakeMat);
      bakeMesh.frustumCulled = false;
      const bakeScene = new THREE.Scene();
      bakeScene.add(bakeMesh);
      const R = model.radius;
      const H = model.height;
      const cam = new THREE.OrthographicCamera(-R, R, H, -0.02 * H, 0.1, 200);
      const FW = 256;
      const FH = 512;
      const rt = new THREE.WebGLRenderTarget(FW * 2, FH, {
        samples: 4,
        generateMipmaps: true,
        minFilter: THREE.LinearMipmapLinearFilter,
        magFilter: THREE.LinearFilter,
        depthBuffer: true,
      });
      rt.texture.anisotropy = gfx.maxAnisotropy;
      const r = gfx.renderer;
      const prevClear = new THREE.Color();
      r.getClearColor(prevClear);
      const prevAlpha = r.getClearAlpha();
      const lc = model.shape.leafDark;
      r.setClearColor(new THREE.Color().setRGB(((lc >> 16) & 255) / 255, ((lc >> 8) & 255) / 255, (lc & 255) / 255, THREE.LinearSRGBColorSpace), 0);
      r.setRenderTarget(rt);
      r.clear(true, true, false);
      rt.scissorTest = true;
      const prevAuto = r.autoClear;
      r.autoClear = false;
      for (let view = 0; view < 2; view++) {
        rt.viewport.set(view * FW, 0, FW, FH);
        rt.scissor.set(view * FW, 0, FW, FH);
        if (view === 0) cam.position.set(0, 0, 60);
        else cam.position.set(60, 0, 0);
        cam.lookAt(view === 0 ? new THREE.Vector3(0, 0, 0) : new THREE.Vector3(0, 0, 0));
        cam.updateMatrixWorld(true);
        r.setRenderTarget(rt);
        r.render(bakeScene, cam);
      }
      r.autoClear = prevAuto;
      rt.scissorTest = false;
      rt.viewport.set(0, 0, FW * 2, FH);
      r.setRenderTarget(null);
      r.setClearColor(prevClear, prevAlpha);
      bakeGeo.dispose();
      f.disposables.push(rt, model.geometry, model.atlas);

      // --- Impostor geometry: two crossed quads, one per baked view ------------------------------
      const y0 = -0.02 * H;
      const pos = new Float32Array([-R, y0, 0, R, y0, 0, -R, H, 0, R, H, 0, 0, y0, R, 0, y0, -R, 0, H, R, 0, H, -R]);
      const nrm = new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0]);
      const uv = new Float32Array([0, 0, 0.5, 0, 0, 1, 0.5, 1, 0.5, 0, 1, 0, 0.5, 1, 1, 1]);
      const farBase = new THREE.BufferGeometry();
      farBase.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      farBase.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
      farBase.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
      farBase.setIndex(new THREE.BufferAttribute(new Uint16Array([0, 1, 2, 2, 1, 3, 4, 5, 6, 6, 5, 7]), 1));
      f.disposables.push(farBase);

      const farLod = { value: new THREE.Vector4(nearR, 16, -1, 0) };
      const farMat = mk({ IMPOSTOR: '1' }, rt.texture, farLod, false);
      const farDepth = mk({ IMPOSTOR: '1' }, rt.texture, farLod, true);
      const nearMat = mk({}, model.atlas, f.lodUniform, false);
      const nearDepth = mk({}, model.atlas, f.lodUniform, true);

      // --- Static impostor chunks ------------------------------------------------------------------
      const chunks = new Map<number, number[]>();
      for (let i = 0; i < trees.count; i++) {
        if (trees.species[i] !== si) continue;
        const key = Math.floor(trees.x[i] / CHUNK) * 4096 + Math.floor(trees.z[i] / CHUNK) + 2048 * 4096 + 2048;
        let list = chunks.get(key);
        if (!list) {
          list = [];
          chunks.set(key, list);
        }
        list.push(i);
      }
      for (const list of chunks.values()) {
        const n = list.length;
        const inst = new Float32Array(n * 4);
        const inst2 = new Float32Array(n * 2);
        const box = new THREE.Box3();
        const v = new THREE.Vector3();
        for (let k = 0; k < n; k++) {
          const i = list[k];
          inst[k * 4] = trees.x[i];
          inst[k * 4 + 1] = trees.y[i];
          inst[k * 4 + 2] = trees.z[i];
          inst[k * 4 + 3] = trees.scale[i];
          inst2[k * 2] = trees.rot[i];
          inst2[k * 2 + 1] = trees.tint[i];
          box.expandByPoint(v.set(trees.x[i], trees.y[i], trees.z[i]));
          box.expandByPoint(v.set(trees.x[i], trees.y[i] + H * trees.scale[i], trees.z[i]));
        }
        const geo = new THREE.InstancedBufferGeometry();
        geo.index = farBase.index;
        for (const name of ['position', 'normal', 'uv']) geo.setAttribute(name, farBase.getAttribute(name));
        geo.setAttribute('aInst', new THREE.InstancedBufferAttribute(inst, 4));
        geo.setAttribute('aInst2', new THREE.InstancedBufferAttribute(inst2, 2));
        geo.instanceCount = n;
        geo.boundingSphere = new THREE.Sphere();
        box.expandByScalar(R * 1.6);
        box.getBoundingSphere(geo.boundingSphere);
        geo.boundingBox = box;
        const mesh = new THREE.Mesh(geo, farMat);
        mesh.matrixAutoUpdate = false;
        f.group.add(mesh);
        gfx.addCaster(mesh, farDepth);
        f.disposables.push(geo);
      }

      // --- Dynamic near set ------------------------------------------------------------------------
      const nearGeo = new THREE.InstancedBufferGeometry();
      nearGeo.index = model.geometry.index;
      for (const name of ['position', 'normal', 'uv', 'aData']) nearGeo.setAttribute(name, model.geometry.getAttribute(name));
      const nearInst = new THREE.InstancedBufferAttribute(new Float32Array(NEAR_CAP * 4), 4);
      const nearInst2 = new THREE.InstancedBufferAttribute(new Float32Array(NEAR_CAP * 2), 2);
      nearInst.setUsage(THREE.DynamicDrawUsage);
      nearInst2.setUsage(THREE.DynamicDrawUsage);
      nearGeo.setAttribute('aInst', nearInst);
      nearGeo.setAttribute('aInst2', nearInst2);
      nearGeo.instanceCount = 0;
      const nearMesh = new THREE.Mesh(nearGeo, nearMat);
      nearMesh.frustumCulled = false;
      nearMesh.matrixAutoUpdate = false;
      f.group.add(nearMesh);
      // The shadow pass draws the same instances with a lighter index list, from a mesh that only
      // the shadow camera sees.
      const shadowGeo = new THREE.InstancedBufferGeometry();
      shadowGeo.index = model.shadowIndex;
      for (const name of ['position', 'normal', 'uv', 'aData', 'aInst', 'aInst2']) shadowGeo.setAttribute(name, nearGeo.getAttribute(name));
      shadowGeo.instanceCount = 0;
      const shadowMesh = new THREE.Mesh(shadowGeo, nearDepth);
      shadowMesh.frustumCulled = false;
      shadowMesh.matrixAutoUpdate = false;
      shadowMesh.layers.set(1);
      f.group.add(shadowMesh);
      f.disposables.push(nearGeo, shadowGeo);
      f.sets.push({ model, impostor: rt, nearGeo, shadowGeo, nearInst, nearInst2, nearMesh, nearCount: 0, materials: [farMat, farDepth, nearMat, nearDepth] });
      yield (si + 1) / defs.length;
    }
    return f;
  }

  /** Refresh the list of trees drawn as full models. Cheap: only runs when the camera has moved. */
  update(camPos: THREE.Vector3): void {
    const dx = camPos.x - this.lastX;
    const dz = camPos.z - this.lastZ;
    if (dx * dx + dz * dz < 36) return;
    this.lastX = camPos.x;
    this.lastZ = camPos.z;
    const trees = this.world.scatter.trees;
    const lod = this.lodUniform.value;
    const reach = lod.x + lod.y * 0.5 + 8;
    for (const s of this.sets) s.nearCount = 0;
    const cx0 = Math.floor((camPos.x - reach) / NEAR_CELL);
    const cx1 = Math.floor((camPos.x + reach) / NEAR_CELL);
    const cz0 = Math.floor((camPos.z - reach) / NEAR_CELL);
    const cz1 = Math.floor((camPos.z + reach) / NEAR_CELL);
    const r2 = reach * reach;
    for (let cx = cx0; cx <= cx1; cx++) {
      for (let cz = cz0; cz <= cz1; cz++) {
        const list = this.cells.get(cx * 4096 + cz + 2048 * 4096 + 2048);
        if (!list) continue;
        for (let k = 0; k < list.length; k++) {
          const i = list[k];
          const ex = trees.x[i] - camPos.x;
          const ez = trees.z[i] - camPos.z;
          if (ex * ex + ez * ez > r2) continue;
          const s = this.sets[trees.species[i]];
          if (s.nearCount >= NEAR_CAP) continue;
          const n = s.nearCount++;
          const a = s.nearInst.array as Float32Array;
          const b = s.nearInst2.array as Float32Array;
          a[n * 4] = trees.x[i];
          a[n * 4 + 1] = trees.y[i];
          a[n * 4 + 2] = trees.z[i];
          a[n * 4 + 3] = trees.scale[i];
          b[n * 2] = trees.rot[i];
          b[n * 2 + 1] = trees.tint[i];
        }
      }
    }
    let total = 0;
    for (const s of this.sets) {
      s.nearGeo.instanceCount = s.nearCount;
      s.shadowGeo.instanceCount = s.nearCount;
      s.nearInst.clearUpdateRanges();
      s.nearInst.addUpdateRange(0, s.nearCount * 4);
      s.nearInst.needsUpdate = true;
      s.nearInst2.clearUpdateRanges();
      s.nearInst2.addUpdateRange(0, s.nearCount * 2);
      s.nearInst2.needsUpdate = true;
      total += s.nearCount;
    }
    this.nearVisible = total;
  }

  dispose(): void {
    this.gfx.removeCasters(this.group);
    for (const d of this.disposables) d.dispose();
  }
}
