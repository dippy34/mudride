// Procedural rider with 2-bone IK (arms to grips, legs to pedals), trick poses and a verlet ragdoll.
import {
  CapsuleGeometry, Group, Mesh, MeshStandardMaterial, Quaternion, SphereGeometry, Vector3, CylinderGeometry, BoxGeometry, TorusGeometry, Matrix4,
} from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { withAtmosphere } from './atmosphere';
import type { World } from '../world/world';
import { makeSurface } from '../world/types';

const UP = new Vector3(0, 1, 0);
const L = { thigh: 0.43, shin: 0.43, upper: 0.29, fore: 0.27, torso: 0.5, neck: 0.1, hipW: 0.095, shW: 0.19 };

export interface RiderOutfit { jersey: number; pants: number; helmet: number; skin?: number; accent?: number }

function solveIK(root: Vector3, target: Vector3, l1: number, l2: number, pole: Vector3, outMid: Vector3, outEnd: Vector3) {
  const d = new Vector3().subVectors(target, root);
  let dist = d.length();
  const maxR = (l1 + l2) * 0.999, minR = Math.abs(l1 - l2) + 1e-3;
  dist = Math.max(minR, Math.min(maxR, dist));
  d.normalize();
  const a = (l1 * l1 - l2 * l2 + dist * dist) / (2 * dist);
  const h = Math.sqrt(Math.max(0, l1 * l1 - a * a));
  const pdir = pole.clone().sub(root);
  pdir.addScaledVector(d, -pdir.dot(d));
  if (pdir.lengthSq() < 1e-8) pdir.set(0, 1, 0).addScaledVector(d, -d.y);
  pdir.normalize();
  outMid.copy(root).addScaledVector(d, a).addScaledVector(pdir, h);
  outEnd.copy(root).addScaledVector(d, dist);
}

class Limb {
  mesh: Mesh;
  constructor(len: number, r0: number, r1: number, mat: MeshStandardMaterial) {
    const g = new CapsuleGeometry((r0 + r1) / 2, Math.max(0.01, len - (r0 + r1) / 2), 4, 10);
    g.translate(0, len / 2, 0);
    // taper
    const p = g.getAttribute('position');
    for (let i = 0; i < p.count; i++) {
      const t = Math.max(0, Math.min(1, p.getY(i) / len));
      const k = (r0 + (r1 - r0) * t) / ((r0 + r1) / 2);
      p.setX(i, p.getX(i) * k); p.setZ(i, p.getZ(i) * k);
    }
    g.computeVertexNormals();
    this.mesh = new Mesh(g, mat);
    this.mesh.castShadow = true;
  }
  set(a: Vector3, b: Vector3, twistUp?: Vector3) {
    const d = new Vector3().subVectors(b, a).normalize();
    this.mesh.position.copy(a);
    this.mesh.quaternion.setFromUnitVectors(UP, d);
    void twistUp;
  }
}

export interface RiderPose {
  crouch: number;   // 0 = tall, 1 = deep attack
  shift: number;    // fore/aft weight shift (m, + forward)
  lean: number;     // side lean (rad)
  nh: number;       // no-hander 0..1
  sm: number;       // superman 0..1
  bar: number;      // barspin release 0..1
  pedalling: boolean;
  look: number;     // head pitch (rad, + down)
  wave: number;     // celebration 0..1
}

export class RiderModel {
  group = new Group();
  private mats: Record<string, MeshStandardMaterial> = {};
  private pelvis: Mesh;
  private torso: Mesh;
  private head: Group;
  private limbs: Record<string, Limb> = {};
  private feet: Mesh[] = [];
  private hands: Mesh[] = [];
  // joints in world space
  j = {
    hip: new Vector3(), chest: new Vector3(), neck: new Vector3(), head: new Vector3(),
    shL: new Vector3(), shR: new Vector3(), elL: new Vector3(), elR: new Vector3(), haL: new Vector3(), haR: new Vector3(),
    hpL: new Vector3(), hpR: new Vector3(), knL: new Vector3(), knR: new Vector3(), ftL: new Vector3(), ftR: new Vector3(),
  };
  private fwd = new Vector3();
  private up = new Vector3();
  private left = new Vector3();
  headVisible = true;

  constructor(outfit: RiderOutfit, fullFace = true) {
    const m = (c: number, r = 0.8, metal = 0) => withAtmosphere(new MeshStandardMaterial({ color: c, roughness: r, metalness: metal }));
    this.mats.jersey = m(outfit.jersey, 0.85);
    this.mats.pants = m(outfit.pants, 0.9);
    this.mats.helmet = m(outfit.helmet, 0.35, 0.1);
    this.mats.dark = m(0x1a1b1e, 0.7);
    this.mats.skin = m(outfit.skin ?? 0xe0b090, 0.6);
    this.mats.accent = m(outfit.accent ?? 0xffffff, 0.6);
    this.mats.goggle = m(0x222a36, 0.1, 0.6);
    const pg = new SphereGeometry(1, 14, 10);
    pg.scale(0.17, 0.11, 0.12);
    this.pelvis = new Mesh(pg, this.mats.pants);
    const tg = new CapsuleGeometry(0.14, 0.26, 6, 14);
    tg.scale(1.25, 1, 0.82);
    tg.translate(0, 0.25, 0);
    this.torso = new Mesh(tg, this.mats.jersey);
    // helmet head
    this.head = new Group();
    const helmet = new SphereGeometry(0.145, 20, 14, 0, Math.PI * 2, 0, Math.PI * 0.62);
    helmet.scale(1, 1.02, 1.12);
    const hm = new Mesh(helmet, this.mats.helmet);
    hm.position.y = 0.02;
    const visor = new Mesh(new BoxGeometry(0.22, 0.012, 0.09).translate(0, 0.07, 0.15), this.mats.helmet);
    visor.rotation.x = -0.25;
    const face = new Mesh(new SphereGeometry(0.115, 14, 10), this.mats.skin);
    face.scale.set(0.95, 1.05, 1);
    face.position.set(0, -0.02, 0.01);
    const goggles = new Mesh(mergeGeometries([new BoxGeometry(0.19, 0.055, 0.04).translate(0, 0, 0.13), new TorusGeometry(0.135, 0.008, 6, 20, Math.PI).rotateZ(Math.PI).translate(0, 0, 0)])!, this.mats.goggle);
    goggles.position.y = 0.0;
    this.head.add(hm, visor, face, goggles);
    if (fullFace) {
      const chin = new Mesh(new TorusGeometry(0.12, 0.03, 8, 16, Math.PI * 0.9).rotateX(Math.PI / 2).rotateY(Math.PI * 0.55), this.mats.helmet);
      chin.position.set(0, -0.08, 0.04);
      this.head.add(chin);
    }
    this.limbs.thL = new Limb(L.thigh, 0.075, 0.058, this.mats.pants);
    this.limbs.thR = new Limb(L.thigh, 0.075, 0.058, this.mats.pants);
    this.limbs.shinL = new Limb(L.shin, 0.056, 0.045, this.mats.pants);
    this.limbs.shinR = new Limb(L.shin, 0.056, 0.045, this.mats.pants);
    this.limbs.uaL = new Limb(L.upper, 0.05, 0.043, this.mats.jersey);
    this.limbs.uaR = new Limb(L.upper, 0.05, 0.043, this.mats.jersey);
    this.limbs.faL = new Limb(L.fore, 0.042, 0.035, this.mats.jersey);
    this.limbs.faR = new Limb(L.fore, 0.042, 0.035, this.mats.jersey);
    this.limbs.neck = new Limb(L.neck, 0.045, 0.045, this.mats.skin);
    const kneePad = new SphereGeometry(0.06, 10, 8); kneePad.scale(1, 1.2, 0.9);
    for (let i = 0; i < 2; i++) {
      const shoe = new Mesh(new BoxGeometry(0.1, 0.07, 0.27).translate(0, 0.0, 0.04), this.mats.dark);
      this.feet.push(shoe);
      const hand = new Mesh(new SphereGeometry(0.045, 10, 8), this.mats.dark);
      this.hands.push(hand);
    }
    const pack = new Mesh(new BoxGeometry(0.24, 0.3, 0.1).translate(0, 0.25, -0.15), this.mats.dark);
    this.torso.add(pack);
    this.group.add(this.pelvis, this.torso, this.head, ...Object.values(this.limbs).map((l) => l.mesh), ...this.feet, ...this.hands);
    this.group.traverse((o) => { if ((o as Mesh).isMesh) { o.castShadow = true; o.receiveShadow = true; } });
    void CylinderGeometry;
  }

  setOutfit(o: RiderOutfit) {
    this.mats.jersey.color.setHex(o.jersey);
    this.mats.pants.color.setHex(o.pants);
    this.mats.helmet.color.setHex(o.helmet);
  }

  /**
   * Pose the rider in world space. bodyQ = physics body orientation (non-whipped), anchors from the bike model.
   */
  pose(bodyPos: Vector3, bodyQ: Quaternion, a: { gripL: Vector3; gripR: Vector3; pedalL: Vector3; pedalR: Vector3; saddle: Vector3; bb: Vector3 }, p: RiderPose) {
    const f = this.fwd.set(0, 0, 1).applyQuaternion(bodyQ);
    const u = this.up.set(0, 1, 0).applyQuaternion(bodyQ);
    const l = this.left.set(1, 0, 0).applyQuaternion(bodyQ);
    const J = this.j;
    // hips: above the bottom bracket, behind it, height from crouch
    const hipH = 0.86 - p.crouch * 0.26 + p.sm * 0.12;
    const hipBack = -0.1 - p.crouch * 0.06 - p.sm * 0.2;
    J.hip.copy(a.bb).addScaledVector(u, hipH).addScaledVector(f, hipBack + p.shift).addScaledVector(l, Math.sin(p.lean) * 0.12);
    // torso leans forward more when crouched
    const tl = 0.62 + p.crouch * 0.35 + p.sm * 0.35 - p.nh * 0.25 - p.wave * 0.3;
    const tdir = new Vector3().addScaledVector(u, Math.cos(tl)).addScaledVector(f, Math.sin(tl)).addScaledVector(l, Math.sin(p.lean) * 0.25).normalize();
    J.neck.copy(J.hip).addScaledVector(tdir, L.torso);
    J.chest.copy(J.hip).addScaledVector(tdir, L.torso * 0.55);
    J.shL.copy(J.neck).addScaledVector(tdir, -0.06).addScaledVector(l, L.shW);
    J.shR.copy(J.neck).addScaledVector(tdir, -0.06).addScaledVector(l, -L.shW);
    const hdir = new Vector3().copy(tdir).lerp(u, 0.55).normalize();
    J.head.copy(J.neck).addScaledVector(hdir, L.neck + 0.1);
    // hands: on the grips unless doing a no-hander / barspin release
    const hl = new Vector3().copy(a.gripL), hr = new Vector3().copy(a.gripR);
    if (p.nh > 0 || p.bar > 0 || p.wave > 0) {
      const outL = J.shL.clone().addScaledVector(l, 0.45).addScaledVector(u, 0.32).addScaledVector(f, 0.05);
      const outR = J.shR.clone().addScaledVector(l, -0.45).addScaledVector(u, 0.32).addScaledVector(f, 0.05);
      const k = Math.max(p.nh, p.wave);
      hl.lerp(outL, k); hr.lerp(outR, k);
      if (p.bar > 0) { hl.addScaledVector(u, 0.1 * p.bar); hr.addScaledVector(u, 0.1 * p.bar); }
    }
    const elbowPoleL = J.shL.clone().addScaledVector(l, 0.4).addScaledVector(f, -0.3).addScaledVector(u, -0.1);
    const elbowPoleR = J.shR.clone().addScaledVector(l, -0.4).addScaledVector(f, -0.3).addScaledVector(u, -0.1);
    solveIK(J.shL, hl, L.upper, L.fore, elbowPoleL, J.elL, J.haL);
    solveIK(J.shR, hr, L.upper, L.fore, elbowPoleR, J.elR, J.haR);
    // legs: feet on pedals unless superman
    J.hpL.copy(J.hip).addScaledVector(l, L.hipW);
    J.hpR.copy(J.hip).addScaledVector(l, -L.hipW);
    const fl = a.pedalL.clone().addScaledVector(u, 0.04), fr = a.pedalR.clone().addScaledVector(u, 0.04);
    if (p.sm > 0) {
      const back = J.hip.clone().addScaledVector(f, -0.85).addScaledVector(u, 0.05);
      fl.lerp(back.clone().addScaledVector(l, 0.12), p.sm);
      fr.lerp(back.clone().addScaledVector(l, -0.12), p.sm);
    }
    const kneePoleL = J.hpL.clone().addScaledVector(f, 0.6).addScaledVector(l, 0.15);
    const kneePoleR = J.hpR.clone().addScaledVector(f, 0.6).addScaledVector(l, -0.15);
    solveIK(J.hpL, fl, L.thigh, L.shin, kneePoleL, J.knL, J.ftL);
    solveIK(J.hpR, fr, L.thigh, L.shin, kneePoleR, J.knR, J.ftR);
    this.applyMeshes(bodyQ, p.look);
  }

  private applyMeshes(bodyQ: Quaternion, look: number) {
    const J = this.j;
    this.pelvis.position.copy(J.hip);
    this.pelvis.quaternion.copy(bodyQ);
    const td = new Vector3().subVectors(J.neck, J.hip).normalize();
    this.torso.position.copy(J.hip);
    // orient torso: y along spine, keep its x along shoulders
    const sx = new Vector3().subVectors(J.shL, J.shR).normalize();
    const sz = new Vector3().crossVectors(sx, td).normalize();
    const sxx = new Vector3().crossVectors(td, sz).normalize();
    const m = new Matrix4().makeBasis(sxx, td, sz);
    this.torso.quaternion.setFromRotationMatrix(m);
    this.head.position.copy(J.head);
    const hq = new Quaternion().setFromRotationMatrix(m);
    const lookQ = new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), 0.9 + look);
    this.head.quaternion.copy(hq).multiply(lookQ);
    this.head.visible = this.headVisible;
    this.limbs.neck.set(J.neck, J.head);
    this.limbs.thL.set(J.hpL, J.knL); this.limbs.thR.set(J.hpR, J.knR);
    this.limbs.shinL.set(J.knL, J.ftL); this.limbs.shinR.set(J.knR, J.ftR);
    this.limbs.uaL.set(J.shL, J.elL); this.limbs.uaR.set(J.shR, J.elR);
    this.limbs.faL.set(J.elL, J.haL); this.limbs.faR.set(J.elR, J.haR);
    const f = this.fwd;
    for (let i = 0; i < 2; i++) {
      const ft = i === 0 ? J.ftL : J.ftR;
      this.feet[i].position.copy(ft);
      const kn = i === 0 ? J.knL : J.knR;
      const shin = new Vector3().subVectors(kn, ft).normalize();
      const side = new Vector3().crossVectors(shin, f).normalize();
      const fz = new Vector3().crossVectors(side, this.up).normalize().negate();
      const mm = new Matrix4().makeBasis(side.negate(), this.up, fz.lengthSq() > 0.5 ? fz : f);
      this.feet[i].quaternion.setFromRotationMatrix(mm);
      this.hands[i].position.copy(i === 0 ? J.haL : J.haR);
    }
  }

  // ---------------- ragdoll ----------------
  private rag: { p: Vector3[]; o: Vector3[]; c: [number, number, number][] } | null = null;
  private ragNames = ['hip', 'chest', 'neck', 'head', 'shL', 'shR', 'elL', 'elR', 'haL', 'haR', 'hpL', 'hpR', 'knL', 'knR', 'ftL', 'ftR'] as const;
  private surf = makeSurface();

  startRagdoll(vel: Vector3, spin: Vector3) {
    const J = this.j as Record<string, Vector3>;
    const p = this.ragNames.map((n) => J[n].clone());
    const dt = 1 / 120;
    const center = J.hip;
    const o = p.map((q) => {
      const r = q.clone().sub(center);
      const v = vel.clone().add(new Vector3().crossVectors(spin, r));
      return q.clone().addScaledVector(v, -dt);
    });
    const idx = (n: string) => this.ragNames.indexOf(n as never);
    const pairs: [string, string][] = [
      ['hip', 'chest'], ['chest', 'neck'], ['neck', 'head'], ['neck', 'shL'], ['neck', 'shR'], ['shL', 'shR'], ['shL', 'elL'], ['elL', 'haL'], ['shR', 'elR'], ['elR', 'haR'],
      ['hip', 'hpL'], ['hip', 'hpR'], ['hpL', 'hpR'], ['hpL', 'knL'], ['knL', 'ftL'], ['hpR', 'knR'], ['knR', 'ftR'],
      ['shL', 'hpL'], ['shR', 'hpR'], ['shL', 'hpR'], ['shR', 'hpL'], ['chest', 'shL'], ['chest', 'shR'], ['head', 'shL'], ['head', 'shR'],
    ];
    const c = pairs.map(([a, b]) => [idx(a), idx(b), p[idx(a)].distanceTo(p[idx(b)])] as [number, number, number]);
    this.rag = { p, o, c };
  }

  stepRagdoll(dt: number, world: World) {
    const r = this.rag;
    if (!r) return;
    const sub = 3;
    const h = dt / sub;
    for (let s = 0; s < sub; s++) {
      for (let i = 0; i < r.p.length; i++) {
        const p = r.p[i], o = r.o[i];
        const vx = (p.x - o.x) * 0.995, vy = (p.y - o.y) * 0.995, vz = (p.z - o.z) * 0.995;
        o.copy(p);
        p.x += vx; p.y += vy - 9.81 * h * h; p.z += vz;
      }
      for (let it = 0; it < 4; it++) {
        for (const [a, b, len] of r.c) {
          const pa = r.p[a], pb = r.p[b];
          const d = new Vector3().subVectors(pb, pa);
          const dl = d.length() || 1e-6;
          const k = ((dl - len) / dl) * 0.5;
          pa.addScaledVector(d, k); pb.addScaledVector(d, -k);
        }
        for (let i = 0; i < r.p.length; i++) {
          const p = r.p[i];
          const rad = i === 3 ? 0.14 : 0.06;
          const g = world.surfaceAt(p.x, p.z, p.y + 1.0, this.surf).h + rad;
          if (p.y < g) {
            p.y = g;
            const o = r.o[i];
            // friction
            o.x = p.x - (p.x - o.x) * 0.55; o.z = p.z - (p.z - o.z) * 0.55;
            if (o.y < p.y) o.y = p.y + (p.y - o.y) * 0.0;
          }
        }
      }
    }
    const J = this.j as Record<string, Vector3>;
    this.ragNames.forEach((n, i) => J[n].copy(r.p[i]));
    // derive orientation from body points
    const td = new Vector3().subVectors(this.j.neck, this.j.hip).normalize();
    const sx = new Vector3().subVectors(this.j.shL, this.j.shR).normalize();
    const fz = new Vector3().crossVectors(sx, td).normalize();
    const m = new Matrix4().makeBasis(sx, td, fz);
    const q = new Quaternion().setFromRotationMatrix(m);
    this.fwd.copy(fz); this.up.copy(td);
    this.applyMeshes(q, 0);
  }

  get ragdolling() { return !!this.rag; }
  stopRagdoll() { this.rag = null; }
  ragCenter(out: Vector3) { return out.copy(this.j.hip); }

  dispose() { this.group.traverse((o) => { const m = o as Mesh; if (m.isMesh) m.geometry.dispose(); }); this.group.removeFromParent(); }
}
