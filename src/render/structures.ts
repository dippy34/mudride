// Built features (decks, ramps, containers ...) as textured instanced boxes, plus course props.
import {
  BoxGeometry, BufferAttribute, BufferGeometry, CanvasTexture, Color, CylinderGeometry, DoubleSide, Group,
  InstancedMesh, Matrix4, Mesh, MeshStandardMaterial, PlaneGeometry, SphereGeometry, SRGBColorSpace,
  TorusGeometry, Vector3, ConeGeometry, CapsuleGeometry, type Scene, type Object3D,
} from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { PartKind, World } from '../world/world';
import { addPatch, inject } from './patch';
import { withAtmosphere, atmosUniforms } from './atmosphere';
import type { MaterialArrays } from './texgen';
import { Rng } from '../core/rng';
import { foliageMaterial } from './vegetation';

// layer indices in the shared material array
export const LAYER = { base: 0, trail: 1, rock: 2, alt: 3, wood: 4, metal: 5, concrete: 6 } as const;

function texturedBoxMaterial(arrays: MaterialArrays, layer: number, opts: { color?: number; rough?: number; metal?: number; scale?: number; plank?: boolean } = {}) {
  const m = new MeshStandardMaterial({ color: opts.color ?? 0xffffff, roughness: opts.rough ?? 0.85, metalness: opts.metal ?? 0 });
  const scale = opts.scale ?? 1;
  addPatch(m, {
    key: `box-${layer}-${scale}-${opts.plank ? 1 : 0}`,
    apply: (sh) => {
      Object.assign(sh.uniforms, { uAlb: { value: arrays.albedo }, uNrm: { value: arrays.normal } }, atmosUniforms);
      sh.vertexShader = 'varying vec2 vBoxUv;\nvarying vec3 vBoxN;\nvarying float vRnd;\n' + sh.vertexShader;
      sh.vertexShader = inject(sh.vertexShader, '#include <begin_vertex>', `#include <begin_vertex>
{
  vec3 sc = vec3(1.0);
  float rnd = 0.0;
  #ifdef USE_INSTANCING
  sc = vec3(length(instanceMatrix[0].xyz), length(instanceMatrix[1].xyz), length(instanceMatrix[2].xyz));
  rnd = fract(sin(dot(instanceMatrix[3].xyz, vec3(12.9898, 78.233, 37.719))) * 43758.5453);
  #endif
  vec3 lp = position * sc;
  vec3 an = abs(normal);
  ${opts.plank ? 'vBoxUv = an.y > 0.5 ? vec2(lp.z * 0.5, lp.x * 0.6 + rnd * 0.83) : (an.x > 0.5 ? vec2(lp.z * 0.5, lp.y) : vec2(lp.x * 0.5, lp.y));' : 'vBoxUv = an.x > 0.5 ? lp.zy : (an.y > 0.5 ? lp.xz : lp.xy);'}
  vBoxUv = vBoxUv / ${scale.toFixed(3)} + rnd * 3.17;
  vBoxN = normal;
  vRnd = rnd;
}`);
      sh.fragmentShader = 'uniform mediump sampler2DArray uAlb;\nuniform mediump sampler2DArray uNrm;\nvarying vec2 vBoxUv;\nvarying vec3 vBoxN;\nvarying float vRnd;\n' + sh.fragmentShader;
      sh.fragmentShader = inject(sh.fragmentShader, '#include <map_fragment>', `
vec4 bxA = texture(uAlb, vec3(vBoxUv, ${layer}.0));
vec4 bxN = texture(uNrm, vec3(vBoxUv, ${layer}.0));
diffuseColor.rgb *= bxA.rgb * (0.9 + vRnd * 0.2);
`);
      sh.fragmentShader = inject(sh.fragmentShader, '#include <roughnessmap_fragment>', 'float roughnessFactor = roughness * (0.6 + bxA.a * 0.5);');
      sh.fragmentShader = inject(sh.fragmentShader, '#include <normal_fragment_maps>', `
{
  vec3 dn = bxN.xyz * 2.0 - 1.0;
  vec3 t = normalize(dFdx(vViewPosition)); vec3 b = normalize(dFdy(vViewPosition));
  normal = normalize(normal + (t * dn.x - b * dn.y) * 0.6);
}`);
    },
  });
  return withAtmosphere(m);
}

const KIND_STYLE: Record<PartKind, { layer: number; color: number; rough?: number; metal?: number; scale?: number; cyl?: boolean; plank?: boolean }> = {
  plank: { layer: LAYER.wood, color: 0xd8b48a, plank: true },
  beam: { layer: LAYER.wood, color: 0x9a7a5a },
  post: { layer: LAYER.wood, color: 0x8a6a4c },
  rail: { layer: LAYER.wood, color: 0xa88a64 },
  container: { layer: LAYER.metal, color: 0xffffff, rough: 0.6, metal: 0.25, scale: 2.4 },
  crate: { layer: LAYER.wood, color: 0xc89a68 },
  concrete: { layer: LAYER.concrete, color: 0xd4d2cc, scale: 4 },
  building: { layer: LAYER.concrete, color: 0xe2dccf, scale: 6 },
  log: { layer: LAYER.wood, color: 0x7a5a40, cyl: true },
  stair: { layer: LAYER.concrete, color: 0xc8c6c0, scale: 3 },
  foam: { layer: LAYER.concrete, color: 0x3a8ee8, rough: 0.95, scale: 8 },
  hay: { layer: LAYER.wood, color: 0xe8c860, rough: 1, scale: 0.6 },
  pallet: { layer: LAYER.wood, color: 0xd0b088, plank: true },
  kickerSide: { layer: LAYER.wood, color: 0xb08a60 },
  metalPlate: { layer: LAYER.metal, color: 0xb8bcc4, rough: 0.45, metal: 0.7, scale: 1.5 },
  rockblock: { layer: LAYER.rock, color: 0xffffff, scale: 3 },
  roof: { layer: LAYER.metal, color: 0x8a3a30, rough: 0.6, metal: 0.2, scale: 2 },
  window: { layer: LAYER.concrete, color: 0x1a2430, rough: 0.15, metal: 0.4, scale: 20 },
};

export class StructureRenderer {
  group = new Group();
  constructor(world: World, arrays: MaterialArrays, scene: Scene) {
    const byKind = new Map<PartKind, typeof world.parts>();
    for (const p of world.parts) {
      let a = byKind.get(p.kind);
      if (!a) byKind.set(p.kind, (a = []));
      a.push(p);
    }
    const box = new BoxGeometry(1, 1, 1);
    const cyl = new CylinderGeometry(0.5, 0.5, 1, 12, 1);
    cyl.rotateZ(Math.PI / 2);
    const m = new Matrix4();
    const c = new Color();
    for (const [kind, parts] of byKind) {
      const st = KIND_STYLE[kind];
      const mat = texturedBoxMaterial(arrays, st.layer, { color: st.color, rough: st.rough, metal: st.metal, scale: st.scale, plank: st.plank });
      const mesh = new InstancedMesh(st.cyl ? cyl : box, mat, parts.length);
      parts.forEach((p, i) => {
        m.fromArray(p.m);
        mesh.setMatrixAt(i, m);
        if (kind === 'container' || kind === 'foam' || kind === 'building' || kind === 'roof') c.setHex(p.color ?? 0xffffff);
        else c.setScalar(0.85 + ((p.color ?? i) * 0.6180339) % 1 * 0.3);
        mesh.setColorAt(i, c);
      });
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.computeBoundingSphere();
      this.group.add(mesh);
    }
    const props = new PropBuilder(world, arrays);
    for (const p of world.props) {
      const o = props.build(p);
      if (o) this.group.add(o);
    }
    scene.add(this.group);
  }
  dispose() {
    this.group.traverse((o) => { const mm = o as Mesh; if (mm.geometry) mm.geometry.dispose(); });
    this.group.removeFromParent();
  }
}

// ------------------------------------------------------------------------------------------------
// Props

type GeoPart = { g: BufferGeometry; color: number };
function colored(g: BufferGeometry, color: number): BufferGeometry {
  const n = g.getAttribute('position').count;
  const col = new Float32Array(n * 3);
  const c = new Color(color);
  for (let i = 0; i < n; i++) { col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b; }
  g.setAttribute('color', new BufferAttribute(col, 3));
  for (const k of Object.keys(g.attributes)) if (!['position', 'normal', 'color'].includes(k)) g.deleteAttribute(k);
  return g.index ? g.toNonIndexed() : g;
}
function mergeColored(parts: GeoPart[]): BufferGeometry {
  return mergeGeometries(parts.map((p) => colored(p.g, p.color)), false)!;
}

export function textTexture(text: string, opts: { bg?: string; fg?: string; w?: number; h?: number; font?: string; border?: string } = {}) {
  const w = opts.w ?? 1024, h = opts.h ?? 256;
  const cv = document.createElement('canvas');
  cv.width = w; cv.height = h;
  const ctx = cv.getContext('2d')!;
  ctx.fillStyle = opts.bg ?? '#e8452c';
  ctx.fillRect(0, 0, w, h);
  if (opts.border) { ctx.strokeStyle = opts.border; ctx.lineWidth = h * 0.06; ctx.strokeRect(h * 0.05, h * 0.05, w - h * 0.1, h - h * 0.1); }
  ctx.fillStyle = opts.fg ?? '#ffffff';
  ctx.font = opts.font ?? `800 ${Math.round(h * 0.56)}px "Barlow Condensed", "Arial Narrow", sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, w / 2, h / 2 + h * 0.03);
  const t = new CanvasTexture(cv);
  t.colorSpace = SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

function checkerTexture() {
  const cv = document.createElement('canvas');
  cv.width = 256; cv.height = 64;
  const ctx = cv.getContext('2d')!;
  for (let y = 0; y < 2; y++) for (let x = 0; x < 8; x++) { ctx.fillStyle = (x + y) % 2 ? '#111' : '#f4f4f4'; ctx.fillRect(x * 32, y * 32, 32, 32); }
  const t = new CanvasTexture(cv);
  t.colorSpace = SRGBColorSpace;
  return t;
}

class PropBuilder {
  private vc = withAtmosphere(new MeshStandardMaterial({ vertexColors: true, roughness: 0.7, metalness: 0.05 }));
  private rng = new Rng(77);
  constructor(private world: World, private arrays: MaterialArrays) {}

  private place(o: Object3D, x: number, y: number, z: number, yaw: number) {
    o.position.set(x, y, z);
    o.rotation.y = yaw;
    o.traverse((c) => { c.castShadow = true; c.receiveShadow = true; });
    return o;
  }

  private banner(text: string, w: number, h: number, bg: string, fg = '#fff') {
    const mat = withAtmosphere(new MeshStandardMaterial({ map: textTexture(text, { bg, fg, w: 1024, h: Math.round(1024 * h / w) }), roughness: 0.75, side: DoubleSide }));
    return new Mesh(new PlaneGeometry(w, h), mat);
  }

  build(p: World['props'][number]): Object3D | null {
    const d = p.def;
    const w = this.world;
    switch (d.type) {
      case 'startGate': {
        const g = new Group();
        const width = (w.trail(d.trail).widthAt(d.s) ?? 3) + 2.2;
        const geo = mergeColored([
          { g: new BoxGeometry(0.22, 3.4, 0.22).translate(-width / 2, 1.7, 0), color: 0x3a3a3e },
          { g: new BoxGeometry(0.22, 3.4, 0.22).translate(width / 2, 1.7, 0), color: 0x3a3a3e },
          { g: new BoxGeometry(width + 0.4, 0.2, 0.3).translate(0, 3.4, 0), color: 0x2a2a2e },
          { g: new BoxGeometry(0.5, 1.1, 0.35).translate(-width / 2 + 0.1, 0.55, 0.45), color: 0xe8452c },
          { g: new BoxGeometry(0.3, 0.2, 0.05).translate(-width / 2 + 0.1, 0.95, 0.64), color: 0x101010 },
        ]);
        g.add(new Mesh(geo, this.vc));
        const b = this.banner('START', width, 0.8, '#e8452c');
        b.position.set(0, 2.9, 0.12);
        const b2 = b.clone(); b2.rotation.y = Math.PI; b2.position.z = -0.12;
        g.add(b, b2);
        return this.place(g, p.x, p.y, p.z, p.yaw);
      }
      case 'finishArch': {
        const g = new Group();
        const width = (w.trail(d.trail).widthAt(d.s) ?? 3) + 3;
        const arch = new TorusGeometry(width / 2, 0.45, 12, 28, Math.PI);
        const archMat = withAtmosphere(new MeshStandardMaterial({ color: 0x1d1d22, roughness: 0.5 }));
        const am = new Mesh(arch, archMat);
        g.add(am);
        const chk = withAtmosphere(new MeshStandardMaterial({ map: checkerTexture(), roughness: 0.6, side: DoubleSide }));
        const band = new Mesh(new PlaneGeometry(width * 0.9, 0.5), chk);
        band.position.set(0, width / 2 - 0.2, 0.47);
        g.add(band);
        const b = this.banner('FINISH', width * 0.75, 0.75, '#ffcc22', '#111');
        b.position.set(0, width / 2 - 0.85, 0.47);
        const b2 = b.clone(); b2.rotation.y = Math.PI; b2.position.z = -0.47;
        g.add(b, b2);
        return this.place(g, p.x, p.y, p.z, p.yaw);
      }
      case 'flags': {
        const t = w.trail(d.trail);
        const every = d.every ?? 6;
        const cols = d.colors ?? [0xe8452c, 0x2a7de1, 0xffcc22, 0xf4f4f4];
        const n = Math.floor((d.to - d.from) / every) + 1;
        const pole = new CylinderGeometry(0.025, 0.03, 2.6, 5).translate(0, 1.3, 0);
        const flag = new PlaneGeometry(0.7, 0.45, 4, 1).translate(0.36, 2.3, 0);
        const fp = flag.getAttribute('position') as BufferAttribute;
        const wind = new Float32Array(fp.count * 2);
        for (let i = 0; i < fp.count; i++) { wind[i * 2] = fp.getX(i) * 1.6; wind[i * 2 + 1] = 1; }
        flag.setAttribute('aWind', new BufferAttribute(wind, 2));
        const pw = new Float32Array(pole.getAttribute('position').count * 2);
        pole.setAttribute('aWind', new BufferAttribute(pw, 2));
        const fcol = new Float32Array(fp.count * 3).fill(1);
        flag.setAttribute('color', new BufferAttribute(fcol, 3));
        pole.setAttribute('color', new BufferAttribute(new Float32Array(pole.getAttribute('position').count * 3).fill(0.85), 3));
        flag.deleteAttribute('uv'); pole.deleteAttribute('uv');
        const geo = mergeGeometries([pole.toNonIndexed(), flag.toNonIndexed()])!;
        const mat = foliageMaterial({ side: DoubleSide, roughness: 0.7 });
        const mesh = new InstancedMesh(geo, mat, n * 2);
        const m = new Matrix4(); const c = new Color();
        let k = 0;
        for (let i = 0; i < n; i++) for (const side of [-1, 1]) {
          const s = d.from + i * every;
          const pl = w.place({ trail: d.trail, s, d: side * (t.widthAt(s) / 2 + 0.9) });
          m.makeRotationY(pl.yaw + (side > 0 ? Math.PI : 0)).setPosition(pl.x, pl.y - 0.1, pl.z);
          mesh.setMatrixAt(k, m);
          mesh.setColorAt(k, c.setHex(cols[(i + (side > 0 ? 1 : 0)) % cols.length]));
          k++;
        }
        mesh.count = k;
        mesh.castShadow = true;
        mesh.computeBoundingSphere();
        return mesh;
      }
      case 'tape': {
        const t = w.trail(d.trail);
        const pts: number[] = [];
        const tapeParts: BufferGeometry[] = [];
        for (const side of [-1, 1]) {
          let prev: Vector3 | null = null;
          for (let s = d.from; s <= d.to; s += 4) {
            const pl = w.place({ trail: d.trail, s, d: side * (t.widthAt(s) / 2 + 0.7) });
            const top = new Vector3(pl.x, pl.y + 0.9, pl.z);
            tapeParts.push(colored(new CylinderGeometry(0.02, 0.02, 1, 4).translate(pl.x, pl.y + 0.5, pl.z), 0xdddddd));
            if (prev) {
              const len = prev.distanceTo(top);
              const seg = new BoxGeometry(0.015, 0.06, len);
              const mid = prev.clone().add(top).multiplyScalar(0.5);
              const mm = new Matrix4().lookAt(prev, top, new Vector3(0, 1, 0)).setPosition(mid);
              seg.applyMatrix4(mm);
              tapeParts.push(colored(seg, this.rng.chance(0.5) ? 0xe8452c : 0xf4f4f4));
            }
            prev = top;
          }
        }
        void pts;
        if (!tapeParts.length) return null;
        const mesh = new Mesh(mergeGeometries(tapeParts)!, this.vc);
        mesh.castShadow = true;
        return mesh;
      }
      case 'crowd': {
        const t = w.trail(d.trail);
        const dens = d.density ?? 0.5;
        const sides = d.side ? [d.side] : [-1, 1];
        const body = new CapsuleGeometry(0.2, 0.75, 3, 8).translate(0, 0.85, 0);
        const head = new SphereGeometry(0.13, 8, 6).translate(0, 1.55, 0);
        const geo = mergeGeometries([colored(body, 0xffffff), colored(head, 0xf0c8a8)])!;
        const mat = withAtmosphere(new MeshStandardMaterial({ vertexColors: true, roughness: 0.8 }));
        const list: Matrix4[] = []; const cols: number[] = [];
        const shirt = [0xe8452c, 0x2a7de1, 0xffcc22, 0x222222, 0xf4f4f4, 0x3aa860, 0xa040c0, 0xff8a20];
        for (const side of sides) for (let s = d.from; s <= d.to; s += 1.1 / dens) {
          const off = t.widthAt(s) / 2 + 1.6 + this.rng.range(0, 1.8);
          const pl = w.place({ trail: d.trail, s: s + this.rng.range(-0.3, 0.3), d: side * off });
          const m = new Matrix4().makeRotationY(pl.yaw + (side > 0 ? -Math.PI / 2 : Math.PI / 2) + this.rng.range(-0.5, 0.5));
          m.scale(new Vector3(1, this.rng.range(0.9, 1.1), 1)).setPosition(pl.x, w.hf.heightAt(pl.x, pl.z), pl.z);
          list.push(m); cols.push(this.rng.pick(shirt));
        }
        const mesh = new InstancedMesh(geo, mat, list.length);
        const c = new Color();
        list.forEach((m, i) => { mesh.setMatrixAt(i, m); mesh.setColorAt(i, c.setHex(cols[i])); });
        mesh.castShadow = true;
        mesh.computeBoundingSphere();
        return mesh;
      }
      case 'tent': {
        const col = d.color ?? 0xe8452c;
        const geo = mergeColored([
          { g: new ConeGeometry(2.6, 1.0, 4, 1).rotateY(Math.PI / 4).translate(0, 3.0, 0), color: col },
          { g: new BoxGeometry(3.6, 0.3, 3.6).translate(0, 2.4, 0), color: col },
          ...[[-1, -1], [1, -1], [-1, 1], [1, 1]].map(([a, b]) => ({ g: new CylinderGeometry(0.04, 0.04, 2.4, 5).translate(a * 1.75, 1.2, b * 1.75), color: 0xcccccc })),
          { g: new BoxGeometry(1.6, 0.8, 0.6).translate(0, 0.4, 0.6), color: 0xeeeeee },
        ]);
        return this.place(new Mesh(geo, this.vc), p.x, p.y, p.z, p.yaw);
      }
      case 'hut': {
        const g = new Group();
        const wood = texturedBoxMaterial(this.arrays, LAYER.wood, { color: 0xa87a50 });
        const walls = new Mesh(new BoxGeometry(5, 2.8, 4), wood);
        walls.position.y = 1.4;
        g.add(walls);
        const roofGeo = new CylinderGeometry(0.01, 3.9, 1.8, 4, 1).rotateY(Math.PI / 4).scale(1.05, 1, 0.85).translate(0, 3.7, 0);
        g.add(new Mesh(roofGeo, texturedBoxMaterial(this.arrays, LAYER.metal, { color: 0x6a2a22, rough: 0.6, metal: 0.2, scale: 2 })));
        const door = new Mesh(new BoxGeometry(1, 2, 0.08), this.vc);
        (door.geometry as BufferGeometry).setAttribute('color', new BufferAttribute(new Float32Array(door.geometry.getAttribute('position').count * 3).fill(0.18), 3));
        door.position.set(0, 1, 2.02);
        g.add(door);
        const win = withAtmosphere(new MeshStandardMaterial({ color: 0x223040, roughness: 0.1, metalness: 0.3, emissive: 0xffb050, emissiveIntensity: 0 }));
        for (const x of [-1.6, 1.6]) { const wm = new Mesh(new BoxGeometry(0.9, 0.8, 0.06), win); wm.position.set(x, 1.6, 2.02); g.add(wm); }
        return this.place(g, p.x, p.y, p.z, p.yaw);
      }
      case 'sign': case 'banner': {
        const g = new Group();
        const isB = d.type === 'banner';
        const wdt = isB ? 6 : 2.2, hgt = isB ? 1.2 : 1.1;
        const b = this.banner(d.text, wdt, hgt, isB ? '#' + (d.color ?? 0x1d6fd8).toString(16).padStart(6, '0') : '#2d4a2a', '#fff');
        b.position.y = isB ? 2.6 : 1.6;
        g.add(b);
        const posts = mergeColored([
          { g: new BoxGeometry(0.12, isB ? 3.2 : 2.1, 0.12).translate(-wdt / 2 + 0.1, (isB ? 3.2 : 2.1) / 2, -0.07), color: 0x5a4030 },
          { g: new BoxGeometry(0.12, isB ? 3.2 : 2.1, 0.12).translate(wdt / 2 - 0.1, (isB ? 3.2 : 2.1) / 2, -0.07), color: 0x5a4030 },
        ]);
        g.add(new Mesh(posts, this.vc));
        return this.place(g, p.x, p.y, p.z, p.yaw);
      }
      case 'lightpole': {
        const h = d.height ?? 9;
        const geo = mergeColored([
          { g: new CylinderGeometry(0.08, 0.14, h, 8).translate(0, h / 2, 0), color: 0x8a8c90 },
          { g: new BoxGeometry(0.9, 0.18, 0.35).translate(0.35, h, 0), color: 0x6a6c70 },
        ]);
        const g = new Group();
        g.add(new Mesh(geo, this.vc));
        const lamp = new Mesh(new BoxGeometry(0.6, 0.06, 0.25), new MeshStandardMaterial({ color: 0xffffff, emissive: 0xfff0d0, emissiveIntensity: 2 }));
        lamp.position.set(0.45, h - 0.12, 0);
        g.add(lamp);
        return this.place(g, p.x, p.y, p.z, 0);
      }
      case 'car': {
        const col = d.color ?? 0x2a5ab0;
        const geo = mergeColored([
          { g: new BoxGeometry(1.8, 0.7, 4.2).translate(0, 0.65, 0), color: col },
          { g: new BoxGeometry(1.6, 0.6, 2.2).translate(0, 1.25, -0.2), color: col },
          { g: new BoxGeometry(1.62, 0.45, 1.9).translate(0, 1.27, -0.2), color: 0x1a2028 },
          ...[[-0.85, 1.3], [0.85, 1.3], [-0.85, -1.3], [0.85, -1.3]].map(([x, z]) => ({ g: new CylinderGeometry(0.34, 0.34, 0.25, 12).rotateZ(Math.PI / 2).translate(x, 0.34, z), color: 0x111111 })),
        ]);
        return this.place(new Mesh(geo, this.vc), p.x, p.y, p.z, p.yaw);
      }
      case 'crane': {
        const col = d.color ?? 0xf0b020;
        const parts: GeoPart[] = [];
        for (let i = 0; i < 14; i++) parts.push({ g: new BoxGeometry(1.4, 2.2, 1.4).translate(0, 1.1 + i * 2.2, 0), color: i % 2 ? col : 0xd89a10 });
        parts.push({ g: new BoxGeometry(26, 1.0, 1.0).translate(7, 31.5, 0), color: col });
        parts.push({ g: new BoxGeometry(3, 2.2, 2.4).translate(-4, 30.5, 0), color: 0x555555 });
        parts.push({ g: new CylinderGeometry(0.03, 0.03, 18, 4).translate(16, 22, 0), color: 0x222222 });
        return this.place(new Mesh(mergeColored(parts), this.vc), p.x, p.y, p.z, p.yaw);
      }
      case 'boat': {
        const col = d.color ?? 0xd8d8d8;
        const hull = new CylinderGeometry(1.6, 1.0, 9, 10, 1).rotateX(Math.PI / 2).scale(1, 0.6, 1).translate(0, 0.4, 0);
        const geo = mergeColored([{ g: hull, color: col }, { g: new BoxGeometry(2, 1.4, 3).translate(0, 1.6, -1), color: 0xf4f4f4 }, { g: new CylinderGeometry(0.06, 0.06, 7, 5).translate(0, 4.5, 1), color: 0xaaaaaa }]);
        return this.place(new Mesh(geo, this.vc), p.x, Math.max(p.y, w.waterLevel) - 0.2, p.z, p.yaw);
      }
      case 'gondola': {
        const geo = mergeColored([
          { g: new BoxGeometry(6, 3, 5).translate(0, 1.5, 0), color: 0xb8b2a6 },
          { g: new BoxGeometry(6.6, 0.4, 5.6).translate(0, 3.2, 0), color: 0x404448 },
          { g: new CylinderGeometry(2.2, 2.2, 0.3, 20).rotateX(Math.PI / 2).translate(0, 4.6, 0), color: 0x60646a },
          { g: new BoxGeometry(0.4, 4.6, 0.4).translate(-2.6, 2.3, 2.3), color: 0x60646a },
        ]);
        return this.place(new Mesh(geo, this.vc), p.x, p.y, p.z, p.yaw);
      }
      case 'road': {
        const pts = d.points;
        const parts: BufferGeometry[] = [];
        for (let i = 0; i < pts.length - 1; i++) {
          const a = pts[i], b = pts[i + 1];
          const dx = b[0] - a[0], dz = b[1] - a[1];
          const len = Math.hypot(dx, dz);
          const steps = Math.max(1, Math.ceil(len / 4));
          for (let k = 0; k < steps; k++) {
            const t0 = k / steps, t1 = (k + 1) / steps;
            const x0 = a[0] + dx * t0, z0 = a[1] + dz * t0, x1 = a[0] + dx * t1, z1 = a[1] + dz * t1;
            const y0 = w.hf.heightAt(x0, z0) + 0.05, y1 = w.hf.heightAt(x1, z1) + 0.05;
            const seg = new BoxGeometry(d.width, 0.1, Math.hypot(x1 - x0, z1 - z0) + 0.05);
            const mid = new Vector3((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);
            seg.applyMatrix4(new Matrix4().lookAt(new Vector3(x0, y0, z0), new Vector3(x1, y1, z1), new Vector3(0, 1, 0)).setPosition(mid));
            parts.push(seg);
          }
        }
        if (!parts.length) return null;
        const mesh = new Mesh(mergeGeometries(parts)!, texturedBoxMaterial(this.arrays, LAYER.concrete, { color: 0x6a6a6e, scale: 4 }));
        mesh.receiveShadow = true;
        return mesh;
      }
    }
    return null;
  }
}
