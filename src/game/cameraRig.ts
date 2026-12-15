// Cameras: the chase camera you ride with, a helmet view, trackside replay shots and menu orbits.
import * as THREE from 'three';
import { clamp, damp, dampAngle, lerp, smoothstep } from '../core/math';
import { BikePose } from '../sim/pose';
import { Terrain } from '../sim/terrain';
import { Trail } from '../sim/trail';

export type CamMode = 'chase' | 'far' | 'first' | 'orbit' | 'replay' | 'crash';

const tmp = new THREE.Vector3();
const tmp2 = new THREE.Vector3();
const UP = new THREE.Vector3(0, 1, 0);

export class CameraRig {
  mode: CamMode = 'chase';
  /** Orbit parameters (menus, finish, crash). */
  orbitAngle = 0.6;
  orbitDist = 4.2;
  orbitHeight = 1.1;
  orbitSpeed = 0.12;
  orbitLook = 0.2;
  baseFov = 64;

  private heading = 0;
  private pos = new THREE.Vector3();
  private look = new THREE.Vector3();
  private fresh = true;
  private shake = 0;
  private shakeT = 0;
  private roll = 0;
  private fov = 68;
  private replayPos = new THREE.Vector3();
  private replayUntil = -1;
  private replayStyle = 0;
  private replayCount = 0;
  private pitchSmooth = 0;

  constructor(
    readonly camera: THREE.PerspectiveCamera,
    private terrain: Terrain,
    private trail: Trail,
  ) {}

  setWorld(terrain: Terrain, trail: Trail): void {
    this.terrain = terrain;
    this.trail = trail;
    this.fresh = true;
  }

  /** Jump straight to the target next frame (respawns, mode changes). */
  snap(): void {
    this.fresh = true;
    this.replayUntil = -1;
  }

  addShake(amount: number): void {
    this.shake = Math.min(1.2, this.shake + amount);
  }

  private ground(x: number, z: number): number {
    return Math.max(this.terrain.heightAnywhere(x, z), this.terrain.waterLevel);
  }

  /**
   * @param vx,vy,vz velocity of the bike
   * @param time     session time, used to pace replay cuts
   */
  update(dt: number, p: BikePose, vx: number, vy: number, vz: number, time: number, head?: THREE.Vector3, headDir?: THREE.Vector3): void {
    const cam = this.camera;
    const speed = Math.hypot(vx, vz);
    let targetFov = this.baseFov;
    let roll = 0;
    const k = (lambda: number): number => (this.fresh ? 1 : 1 - Math.exp(-lambda * dt));

    if (this.mode === 'chase' || this.mode === 'far') {
      const far = this.mode === 'far';
      const want = speed > 3 ? Math.atan2(vx, vz) : p.yaw;
      this.heading = this.fresh ? want : dampAngle(this.heading, want, speed > 3 ? 5.2 : 2.5, dt);
      const fast = smoothstep(5, 22, speed);
      const dist = (far ? 6.6 : 3.7) + 1.1 * fast;
      const height = (far ? 2.7 : 1.4) + 0.2 * fast;
      const sx = Math.sin(this.heading);
      const cz = Math.cos(this.heading);
      // Follow the slope: on steep trail the camera stays behind *and above* the rider.
      const slope = clamp(Math.atan2(vy, Math.max(speed, 3)), -0.7, 0.5);
      this.pitchSmooth = this.fresh ? slope : damp(this.pitchSmooth, slope, 2.4, dt);
      const back = dist * Math.cos(this.pitchSmooth * 0.55);
      const lift = height - dist * Math.sin(this.pitchSmooth * 0.55);
      tmp.set(p.x - sx * back, p.y - 0.5 + lift, p.z - cz * back);
      const g = this.ground(tmp.x, tmp.z) + 0.9;
      if (tmp.y < g) tmp.y = g;
      this.pos.x = lerp(this.pos.x, tmp.x, k(11));
      this.pos.z = lerp(this.pos.z, tmp.z, k(11));
      this.pos.y = lerp(this.pos.y, tmp.y, k(6));
      const g2 = this.ground(this.pos.x, this.pos.z) + 0.6;
      if (this.pos.y < g2) this.pos.y = g2;
      const ahead = 2.2 + speed * 0.14;
      tmp2.set(p.x + sx * ahead, p.y - 0.25 + vy * 0.05, p.z + cz * ahead);
      this.look.lerp(tmp2, k(13));
      targetFov = this.baseFov + 13 * fast;
      roll = -p.lean * 0.11 * (1 - p.air);
    } else if (this.mode === 'first') {
      const hx = head ? head.x : p.x;
      const hy = head ? head.y : p.y + 0.6;
      const hz = head ? head.z : p.z;
      const yaw = p.yaw + p.look * 0.7;
      this.heading = this.fresh ? yaw : dampAngle(this.heading, yaw, 16, dt);
      this.pitchSmooth = this.fresh ? p.pitch : damp(this.pitchSmooth, p.pitch, 9, dt);
      const sx = Math.sin(this.heading);
      const cz = Math.cos(this.heading);
      const cp = Math.cos(this.pitchSmooth * 0.8);
      const sp = Math.sin(this.pitchSmooth * 0.8);
      this.pos.set(hx + sx * 0.1, hy + 0.07, hz + cz * 0.1);
      this.look.set(this.pos.x + sx * cp * 10, this.pos.y + sp * 10 - 1.6, this.pos.z + cz * cp * 10);
      targetFov = this.baseFov + 12 + 10 * smoothstep(5, 22, speed);
      roll = -p.lean * 0.55;
      void headDir;
    } else if (this.mode === 'orbit' || this.mode === 'crash') {
      this.orbitAngle += this.orbitSpeed * dt;
      const a = this.orbitAngle;
      tmp.set(p.x + Math.sin(a) * this.orbitDist, p.y - 0.4 + this.orbitHeight, p.z + Math.cos(a) * this.orbitDist);
      const g = this.ground(tmp.x, tmp.z) + 0.45;
      if (tmp.y < g) tmp.y = g;
      this.pos.lerp(tmp, k(this.mode === 'crash' ? 2.2 : 5));
      tmp2.set(p.x, p.y - 0.45 + this.orbitLook, p.z);
      this.look.lerp(tmp2, k(8));
      targetFov = this.mode === 'crash' ? 58 : 52;
    } else if (this.mode === 'replay') {
      // Trackside shots: pick a spot ahead of the rider, hold it while they pass, then cut.
      const dx = p.x - this.replayPos.x;
      const dz = p.z - this.replayPos.z;
      const d = Math.hypot(dx, dz);
      const receding = dx * vx + dz * vz > 0;
      if (this.fresh || time > this.replayUntil || (receding && d > 46) || d > 120) {
        this.pickReplaySpot(p, vx, vz, time);
      }
      if (this.replayStyle === 2) {
        // Low tracking shot alongside the bike.
        const want = speed > 2 ? Math.atan2(vx, vz) : p.yaw;
        this.heading = dampAngle(this.heading, want, 3, dt);
        const sx = Math.sin(this.heading);
        const cz = Math.cos(this.heading);
        const side = this.replayCount % 2 === 0 ? 1 : -1;
        tmp.set(p.x + cz * side * 3.4 + sx * 2.2, p.y - 0.55, p.z - sx * side * 3.4 + cz * 2.2);
        const g = this.ground(tmp.x, tmp.z) + 0.4;
        if (tmp.y < g) tmp.y = g;
        this.pos.lerp(tmp, k(6));
        this.look.lerp(tmp2.set(p.x, p.y - 0.4, p.z), k(14));
        targetFov = 58;
      } else {
        this.pos.copy(this.replayPos);
        this.look.lerp(tmp2.set(p.x, p.y - 0.3, p.z), k(16));
        targetFov = clamp(lerp(64, 17, smoothstep(6, 60, d)), 15, 64);
      }
    }

    this.fov = this.fresh ? targetFov : lerp(this.fov, targetFov, 1 - Math.exp(-4 * dt));
    this.roll = this.fresh ? roll : lerp(this.roll, roll, 1 - Math.exp(-8 * dt));
    cam.position.copy(this.pos);
    if (this.shake > 0.001) {
      this.shakeT += dt * 38;
      const s = this.shake * this.shake * 0.11;
      cam.position.x += Math.sin(this.shakeT * 1.3) * s;
      cam.position.y += Math.sin(this.shakeT * 1.71 + 1.3) * s;
      cam.position.z += Math.sin(this.shakeT * 0.93 + 2.1) * s;
      this.shake = Math.max(0, this.shake - dt * 2.6);
    }
    cam.up.copy(UP);
    cam.lookAt(this.look);
    if (Math.abs(this.roll) > 1e-4) cam.rotateZ(this.roll);
    if (Math.abs(cam.fov - this.fov) > 0.01) {
      cam.fov = this.fov;
      cam.updateProjectionMatrix();
    }
    this.fresh = false;
  }

  private pickReplaySpot(p: BikePose, vx: number, vz: number, time: number): void {
    this.replayCount++;
    const style = this.replayCount % 4;
    this.replayStyle = style === 3 ? 2 : style === 1 ? 1 : 0;
    this.replayUntil = time + (this.replayStyle === 2 ? 4.5 : 7);
    const speed = Math.hypot(vx, vz);
    const loc = { s: 0, d: 0, dist: 0 };
    this.trail.locate(p.x, p.z, -1, loc);
    const ahead = clamp(speed * 1.9, 14, 42);
    const s = Math.min(loc.s + ahead, this.trail.finishS + 20);
    const side = this.replayCount % 2 === 0 ? 1 : -1;
    const off = this.replayStyle === 1 ? 13 + (this.replayCount % 3) * 4 : 5.5 + (this.replayCount % 3) * 1.5;
    const o = { x: 0, y: 0, z: 0 };
    this.trail.pointAt(s, side * off, o);
    const g = this.ground(o.x, o.z);
    this.replayPos.set(o.x, g + (this.replayStyle === 1 ? 5.5 : 1.1 + (this.replayCount % 2) * 0.8), o.z);
    this.heading = Math.atan2(vx, vz);
    if (this.replayStyle !== 2) this.look.set(p.x, p.y - 0.3, p.z);
  }
}
