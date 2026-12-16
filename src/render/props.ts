// Trail furniture: start gate, finish arch, checkpoint flags, corner stakes and jump markers.
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { World } from '../sim/world';
import { Gfx } from './gfx';
import { patchMaterial } from './shaderlib';
import { canvasTexture, makeCanvas } from './textures';

const pt = { x: 0, y: 0, z: 0 };

function bannerCanvas(text: string, bg: string, fg: string, checker: boolean): HTMLCanvasElement {
  const { canvas, ctx } = makeCanvas(1024, 192);
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, 1024, 192);
  if (checker) {
    const s = 32;
    for (let y = 0; y < 6; y++) {
      for (let x = 0; x < 6; x++) {
        if ((x + y) % 2 === 0) continue;
        ctx.fillStyle = fg;
        ctx.fillRect(x * s, y * s, s, s);
        ctx.fillRect(1024 - (x + 1) * s, y * s, s, s);
      }
    }
  } else {
    ctx.fillStyle = fg;
    ctx.fillRect(0, 0, 1024, 14);
    ctx.fillRect(0, 178, 1024, 14);
  }
  ctx.fillStyle = fg;
  ctx.font = 'italic 900 128px system-ui, "Segoe UI", Helvetica, Arial, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, 512, 92);
  ctx.font = '700 26px system-ui, "Segoe UI", Helvetica, Arial, sans-serif';
  ctx.globalAlpha = 0.85;
  ctx.fillText('L O A M L I N E', 512, 164);
  ctx.globalAlpha = 1;
  return canvas;
}

function colored(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    arr[i * 3] = c.r;
    arr[i * 3 + 1] = c.g;
    arr[i * 3 + 2] = c.b;
  }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}

function boxAt(w: number, h: number, d: number, x: number, y: number, z: number, hex: number): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(w, h, d);
  g.translate(x, y, z);
  return colored(g, hex);
}

export class Props {
  readonly group = new THREE.Group();
  /** World positions of the checkpoint gates (for effects). */
  readonly checkpoints: THREE.Vector3[] = [];
  private textures: THREE.Texture[] = [];
  private gfx: Gfx;

  constructor(gfx: Gfx, world: World) {
    this.gfx = gfx;
    const g = gfx.globals;
    const trail = world.trail;
    const terrain = world.terrain;
    const aniso = gfx.maxAnisotropy;
    const solid = patchMaterial(new THREE.MeshStandardMaterial({ color: 0xffffff, vertexColors: true, roughness: 0.8, metalness: 0 }), g);
    const ground = (s: number, d: number, out: THREE.Vector3): THREE.Vector3 => {
      trail.pointAt(s, d, pt);
      return out.set(pt.x, terrain.heightAt(pt.x, pt.z), pt.z);
    };
    const banner = (text: string, bg: string, fg: string, checker: boolean): THREE.Material => {
      const tex = canvasTexture(bannerCanvas(text, bg, fg, checker), aniso, true);
      this.textures.push(tex);
      return patchMaterial(new THREE.MeshStandardMaterial({ map: tex, roughness: 0.7, metalness: 0, side: THREE.DoubleSide }), g);
    };

    // --- Start gate -------------------------------------------------------------------------------
    {
      const s = trail.startS - 1.1;
      const hw = trail.sample(trail.halfWidth, s) + 0.75;
      const c = ground(s, 0, new THREE.Vector3());
      const l = ground(s, hw, new THREE.Vector3());
      const r = ground(s, -hw, new THREE.Vector3());
      const base = Math.min(l.y, r.y, c.y);
      const top = c.y + 2.95;
      const gate = new THREE.Group();
      gate.position.set(c.x, 0, c.z);
      gate.rotation.y = trail.headingAt(s);
      const geo: THREE.BufferGeometry[] = [];
      for (const side of [1, -1]) {
        geo.push(boxAt(0.16, top - base + 0.5, 0.16, side * hw, (top + base - 0.5) / 2, 0, 0x6f4e30));
        geo.push(boxAt(0.12, 0.12, 1.5, side * hw, c.y + 1.2, -0.6, 0x6f4e30));
        geo.push(boxAt(0.12, top - base - 0.6, 0.12, side * hw, (top + base - 1.7) / 2, -1.3, 0x5f4229));
      }
      geo.push(boxAt(hw * 2 + 0.5, 0.14, 0.2, 0, top + 0.05, 0, 0x5f4229));
      geo.push(boxAt(hw * 2 + 0.9, 0.06, 1.7, 0, top + 0.2, -0.6, 0x3b3d42));
      const frame = new THREE.Mesh(mergeGeometries(geo, false)!, solid);
      gate.add(frame);
      const sign = new THREE.Mesh(new THREE.PlaneGeometry(hw * 2 - 0.1, 0.62), banner('START', '#f2542d', '#fff8ec', false));
      sign.position.set(0, top - 0.42, 0.03);
      gate.add(sign);
      // The rider waits behind the gate, so the side they read is the uphill one.
      const back = sign.clone();
      back.position.z = -0.03;
      back.rotation.y = Math.PI;
      gate.add(back);
      this.group.add(gate);
    }

    // --- Finish arch ------------------------------------------------------------------------------
    {
      const s = trail.finishS;
      const hw = trail.sample(trail.halfWidth, s) + 1.5;
      const c = ground(s, 0, new THREE.Vector3());
      const arch = new THREE.Group();
      arch.position.set(c.x, c.y - 0.4, c.z);
      arch.rotation.y = trail.headingAt(s);
      const tube = new THREE.TorusGeometry(hw, 0.3, 10, 28, Math.PI);
      tube.scale(1, 1.25, 1);
      const feet = [boxAt(0.9, 0.5, 0.9, hw, 0.1, 0, 0x22252b), boxAt(0.9, 0.5, 0.9, -hw, 0.1, 0, 0x22252b)];
      arch.add(new THREE.Mesh(mergeGeometries([colored(tube, 0x1f9e8f), ...feet], false)!, solid));
      const sign = new THREE.Mesh(new THREE.PlaneGeometry(hw * 1.5, 0.75), banner('FINISH', '#15171c', '#fff8ec', true));
      sign.position.set(0, hw * 1.25 - 0.95, 0.34);
      arch.add(sign);
      const back = sign.clone();
      back.position.z = -0.34;
      back.rotation.y = Math.PI;
      arch.add(back);
      this.group.add(arch);
    }

    // --- Checkpoint flags -------------------------------------------------------------------------
    {
      const flagShape = new THREE.Shape();
      flagShape.moveTo(0, 0);
      flagShape.bezierCurveTo(0.55, 0.1, 0.62, 1.2, 0.08, 1.75);
      flagShape.lineTo(0, 1.75);
      flagShape.lineTo(0, 0);
      const flagGeo = new THREE.ShapeGeometry(flagShape, 10);
      const flagMat = patchMaterial(new THREE.MeshStandardMaterial({ color: 0xffb703, roughness: 0.75, metalness: 0, side: THREE.DoubleSide, emissive: 0xffb703, emissiveIntensity: 0.12 }), g);
      const poles: THREE.BufferGeometry[] = [];
      const flags: THREE.BufferGeometry[] = [];
      const m = new THREE.Matrix4();
      const p = new THREE.Vector3();
      for (const s of trail.checkpoints) {
        const hw = trail.sample(trail.halfWidth, s) + 1.0;
        const psi = trail.headingAt(s);
        this.checkpoints.push(ground(s, 0, new THREE.Vector3()));
        for (const side of [1, -1]) {
          ground(s, side * hw, p);
          const pole = new THREE.CylinderGeometry(0.018, 0.024, 2.9, 6);
          pole.translate(p.x, p.y + 1.35, p.z);
          poles.push(colored(pole, 0xd8dadd));
          const f = flagGeo.clone();
          m.makeRotationY(psi + (side > 0 ? Math.PI : 0)).setPosition(p.x, p.y + 1.0, p.z);
          f.applyMatrix4(m);
          flags.push(f);
        }
      }
      if (poles.length) {
        this.group.add(new THREE.Mesh(mergeGeometries(poles, false)!, solid));
        this.group.add(new THREE.Mesh(mergeGeometries(flags, false)!, flagMat));
      }
      flagGeo.dispose();
    }

    // --- Corner stakes and jump markers (instanced) -------------------------------------------------
    {
      const stakeGeo = mergeGeometries([boxAt(0.05, 0.75, 0.05, 0, 0.3, 0, 0x8a6a48), boxAt(0.056, 0.16, 0.056, 0, 0.7, 0, 0xffffff)], false)!;
      const items: { x: number; y: number; z: number; rot: number; color: number; scale: number }[] = [];
      const v = new THREE.Vector3();
      let lastS = -100;
      for (let s = trail.startS + 20; s < trail.finishS - 10; s += 1) {
        const k = trail.sample(trail.kappa, s);
        if (Math.abs(k) < 0.032 || s - lastS < 5.5) continue;
        lastS = s;
        const hw = trail.sample(trail.halfWidth, s);
        const crest = trail.sample(trail.bermCrest, s);
        const side = k > 0 ? -1 : 1;
        ground(s, side * (Math.max(hw, crest) + 0.55), v);
        items.push({ x: v.x, y: v.y, z: v.z, rot: trail.headingAt(s), color: Math.abs(k) > 0.07 ? 0xff5a36 : 0xf4f1de, scale: 1 });
      }
      for (const f of trail.features) {
        if (f.kind !== 'table' && f.kind !== 'double' && f.kind !== 'drop') continue;
        const s = f.lipS ?? f.s0;
        const hw = trail.sample(trail.halfWidth, s) + 0.45;
        const color = f.kind === 'double' ? 0xff3b30 : f.kind === 'drop' ? 0x3a86ff : 0xffb703;
        for (const side of [1, -1]) {
          ground(s - 0.4, side * hw, v);
          items.push({ x: v.x, y: v.y, z: v.z, rot: trail.headingAt(s), color, scale: 1.45 });
        }
      }
      if (items.length) {
        const mesh = new THREE.InstancedMesh(stakeGeo, solid, items.length);
        const m = new THREE.Matrix4();
        const q = new THREE.Quaternion();
        const up = new THREE.Vector3(0, 1, 0);
        const sc = new THREE.Vector3();
        const c = new THREE.Color();
        items.forEach((it, i) => {
          q.setFromAxisAngle(up, it.rot);
          m.compose(v.set(it.x, it.y - 0.05, it.z), q, sc.set(1, it.scale, 1));
          mesh.setMatrixAt(i, m);
          mesh.setColorAt(i, c.setHex(it.color));
        });
        mesh.instanceMatrix.needsUpdate = true;
        if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
        mesh.frustumCulled = false;
        this.group.add(mesh);
      }
    }
    gfx.addCasters(this.group);
  }

  dispose(): void {
    this.gfx.removeCasters(this.group);
    const mats = new Set<THREE.Material>();
    this.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) {
        m.geometry.dispose();
        mats.add(m.material as THREE.Material);
      }
    });
    for (const m of mats) m.dispose();
    for (const t of this.textures) t.dispose();
  }
}
