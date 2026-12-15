// Camera rig: chase / far / side / helmet / chest views, crash orbit, photo orbit, shake and speed FOV.
import { Euler, PerspectiveCamera, Quaternion, Vector3 } from 'three';
import type { CameraMode } from '../core/settings';
import type { World } from '../world/world';
import { clamp, damp, lerp } from '../core/math';

export interface CamTarget {
  pos: Vector3; q: Quaternion; vel: Vector3; f: Vector3; u: Vector3;
  grounded: boolean; speed: number; crashed: boolean; airTime: number;
  head: Vector3; chest: Vector3; focus: Vector3 | null; lean: number;
}

const UP = new Vector3(0, 1, 0);
const _a = new Vector3(), _b = new Vector3(), _c = new Vector3(), _q2 = new Quaternion(), _e = new Euler();

export const CAMERA_MODES: { id: CameraMode; label: string }[] = [
  { id: 'chase', label: 'Chase' }, { id: 'far', label: 'Far chase' }, { id: 'side', label: 'Side follow' },
  { id: 'helmet', label: 'Helmet cam' }, { id: 'chest', label: 'Chest cam' },
];

export class CameraRig {
  mode: CameraMode = 'chase';
  fovBase = 70;
  shakeScale = 0.7;
  private heading = new Vector3(0, 0, 1);
  private pos = new Vector3();
  private look = new Vector3();
  private shake = 0;
  private shakeT = 0;
  private rough = 0;
  private fov = 70;
  private crashT = 0;
  // photo mode orbit
  photo = false;
  orbitYaw = 0;
  orbitPitch = 0.25;
  orbitDist = 5;
  private photoCenter = new Vector3();
  private sideSign = 1;
  private headQ = new Quaternion();

  constructor(public camera: PerspectiveCamera, private world: World) {}

  private ground(x: number, z: number) { return this.world.hf.heightAt(x, z); }

  snap(t: CamTarget) {
    this.heading.set(t.f.x, 0, t.f.z);
    if (this.heading.lengthSq() < 1e-4) this.heading.set(0, 0, 1);
    this.heading.normalize();
    this.desired(t, this.pos, this.look);
    this.camera.position.copy(this.pos);
    this.camera.lookAt(this.look);
    this.headQ.copy(t.q);
    this.crashT = 0;
  }

  addShake(a: number) { this.shake = Math.min(1.5, this.shake + a * this.shakeScale); }
  setRough(r: number) { this.rough = r * this.shakeScale; }

  enterPhoto(t: CamTarget) {
    this.photo = true;
    this.photoCenter.copy(t.pos).addScaledVector(UP, 0.3);
    const d = _a.copy(this.camera.position).sub(this.photoCenter);
    this.orbitDist = clamp(d.length(), 2.5, 9);
    this.orbitYaw = Math.atan2(d.x, d.z);
    this.orbitPitch = clamp(Math.asin(clamp(d.y / Math.max(0.01, d.length()), -1, 1)), -0.2, 1.3);
  }
  exitPhoto() { this.photo = false; }

  private desired(t: CamTarget, outPos: Vector3, outLook: Vector3) {
    const h = this.heading;
    const sp = t.speed;
    switch (this.mode) {
      case 'far': {
        outPos.copy(t.pos).addScaledVector(h, -(7.2 + sp * 0.05)).addScaledVector(UP, 2.9);
        outLook.copy(t.pos).addScaledVector(h, 3.5).addScaledVector(UP, 0.4);
        break;
      }
      case 'side': {
        const side = _c.set(h.z, 0, -h.x).multiplyScalar(this.sideSign);
        outPos.copy(t.pos).addScaledVector(side, 5.6).addScaledVector(h, -1.4).addScaledVector(UP, 1.3);
        outLook.copy(t.pos).addScaledVector(h, 1.2).addScaledVector(UP, 0.35);
        break;
      }
      case 'helmet':
      case 'chest':
        outPos.copy(this.mode === 'helmet' ? t.head : t.chest);
        outLook.copy(outPos).add(t.f);
        break;
      default: {
        const dist = 3.7 + sp * 0.035;
        outPos.copy(t.pos).addScaledVector(h, -dist).addScaledVector(UP, 1.45 + sp * 0.01);
        outLook.copy(t.pos).addScaledVector(h, 2.4).addScaledVector(UP, 0.55);
      }
    }
  }

  update(dt: number, t: CamTarget) {
    const cam = this.camera;
    if (this.photo) {
      const c = this.photoCenter;
      const cp = Math.cos(this.orbitPitch);
      cam.position.set(c.x + Math.sin(this.orbitYaw) * cp * this.orbitDist, c.y + Math.sin(this.orbitPitch) * this.orbitDist, c.z + Math.cos(this.orbitYaw) * cp * this.orbitDist);
      const g = this.ground(cam.position.x, cam.position.z) + 0.3;
      if (cam.position.y < g) cam.position.y = g;
      cam.lookAt(c);
      this.applyFov(dt, 0, true);
      return;
    }
    if (t.crashed && t.focus) {
      // crash: keep distance and slowly orbit the tumbling rider
      this.crashT += dt;
      const to = _a.copy(this.pos).sub(t.focus);
      to.y = 0;
      const want = 5.5;
      const d = Math.max(0.1, to.length());
      to.multiplyScalar(1 / d);
      to.applyAxisAngle(UP, dt * 0.25);
      const target = _b.copy(t.focus).addScaledVector(to, lerp(d, want, 1 - Math.exp(-dt * 1.5)));
      target.y = Math.max(t.focus.y + 1.8, this.ground(target.x, target.z) + 0.8);
      this.pos.lerp(target, 1 - Math.exp(-dt * 3));
      this.look.lerp(t.focus, 1 - Math.exp(-dt * 6));
      cam.position.copy(this.pos);
      cam.lookAt(this.look);
      this.applyFov(dt, 0, true);
      return;
    }
    this.crashT = 0;
    // heading follows horizontal velocity on the ground, more lazily in the air
    const hv = _a.set(t.vel.x, 0, t.vel.z);
    const hs = hv.length();
    const fwd = _b.set(t.f.x, 0, t.f.z);
    if (fwd.lengthSq() > 1e-4) fwd.normalize();
    let want: Vector3;
    if (hs > 1.5) {
      want = hv.multiplyScalar(1 / hs);
      if (t.grounded && want.dot(fwd) < -0.2) want = fwd; // rolling backwards: keep looking forward
    } else want = fwd;
    const rate = t.grounded ? 3.2 : 1.1;
    const k = 1 - Math.exp(-dt * rate);
    this.heading.lerp(want, k);
    this.heading.y = 0;
    if (this.heading.lengthSq() < 1e-4) this.heading.copy(fwd);
    this.heading.normalize();

    const dp = _a, dl = _b;
    this.desired(t, dp, dl);
    const firstPerson = this.mode === 'helmet' || this.mode === 'chest';
    if (firstPerson) {
      this.pos.copy(dp);
      // keep the horizon steadier than the bike: blend body orientation toward a level frame
      const yaw = Math.atan2(t.f.x, t.f.z);
      const pitch = Math.asin(clamp(t.f.y, -1, 1));
      const level = _q2.setFromEuler(_e.set(pitch * 0.85 - (this.mode === 'chest' ? 0.3 : 0.1), yaw + Math.PI, -t.lean * 0.3, 'YXZ'));
      this.headQ.slerp(level, 1 - Math.exp(-dt * (this.mode === 'helmet' ? 9 : 14)));
      cam.position.copy(this.pos);
      cam.quaternion.copy(this.headQ);
    } else {
      // springy follow; vertical a bit softer so landings read
      const kx = 1 - Math.exp(-dt * (this.mode === 'side' ? 4 : 9));
      const ky = 1 - Math.exp(-dt * (t.grounded ? 7 : 3.5));
      this.pos.x += (dp.x - this.pos.x) * kx;
      this.pos.z += (dp.z - this.pos.z) * kx;
      this.pos.y += (dp.y - this.pos.y) * ky;
      // keep at desired distance (prevents lag growing at speed)
      const maxD = this.mode === 'far' ? 11 : this.mode === 'side' ? 8 : 6.2;
      const off = _c.copy(this.pos).sub(t.pos);
      if (off.length() > maxD) this.pos.copy(t.pos).addScaledVector(off.normalize(), maxD);
      // terrain clearance and line of sight
      const g = this.ground(this.pos.x, this.pos.z) + 0.55;
      if (this.pos.y < g) this.pos.y = g;
      for (let i = 1; i <= 5; i++) {
        const s = i / 6;
        const x = lerp(t.pos.x, this.pos.x, s), z = lerp(t.pos.z, this.pos.z, s);
        const y = lerp(t.pos.y + 0.5, this.pos.y, s);
        const gy = this.ground(x, z) + 0.35;
        if (y < gy) this.pos.y += (gy - y) / Math.max(0.2, s);
      }
      this.look.lerp(dl, 1 - Math.exp(-dt * 12));
      cam.position.copy(this.pos);
      cam.lookAt(this.look);
    }
    // shake
    this.shake = Math.max(0, this.shake - dt * 2.2);
    this.shakeT += dt;
    const amp = (this.shake * this.shake * 0.12 + this.rough * 0.015) * (firstPerson ? 0.6 : 1);
    if (amp > 1e-4) {
      const st = this.shakeT * 31;
      cam.position.x += (Math.sin(st * 1.13) + Math.sin(st * 2.71) * 0.5) * amp;
      cam.position.y += (Math.sin(st * 1.37 + 1) + Math.sin(st * 3.1) * 0.5) * amp;
      cam.rotateZ((Math.sin(st * 0.91 + 2)) * amp * 0.25);
    }
    this.applyFov(dt, t.speed, firstPerson);
  }

  private applyFov(dt: number, speed: number, fp: boolean) {
    const target = this.fovBase + (fp ? 6 : 0) + clamp((speed - 7) * 0.55, 0, 13);
    this.fov = damp(this.fov, target, 3, dt);
    if (Math.abs(this.camera.fov - this.fov) > 0.01) {
      this.camera.fov = this.fov;
      this.camera.updateProjectionMatrix();
    }
  }

  cycle() {
    const ids = CAMERA_MODES.map((m) => m.id);
    this.mode = ids[(ids.indexOf(this.mode) + 1) % ids.length];
    if (this.mode === 'side') this.sideSign = -this.sideSign;
    return this.mode;
  }
}
