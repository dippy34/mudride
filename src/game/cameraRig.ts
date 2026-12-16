// Cameras: the chase camera you ride with (and its over-the-shoulder, side-on, helmet and bar views),
// trackside replay shots and menu orbits.
import * as THREE from 'three';
import { angleDelta, clamp, damp, dampAngle, lerp, smoothstep } from '../core/math';
import { BikePose } from '../sim/pose';
import { SPECIES, SpeciesShape } from '../render/species';
import { TreeSpecies } from '../sim/levels';
import { TreeSet } from '../sim/scatter';
import { Terrain } from '../sim/terrain';
import { Trail } from '../sim/trail';

/** Views the rider can cycle through while riding. */
export type RideCam = 'chase' | 'right' | 'left' | 'side' | 'first' | 'bar';
export type CamMode = RideCam | 'orbit' | 'replay' | 'crash';

export const RIDE_CAMS: RideCam[] = ['chase', 'right', 'left', 'side', 'first', 'bar'];
export const RIDE_CAM_NAMES: Record<RideCam, string> = {
  chase: 'Behind',
  right: 'Behind right',
  left: 'Behind left',
  side: 'Side on',
  first: 'Helmet',
  bar: 'Bar cam',
};

/** True for the views that sit on the rider and should hide the head mesh. */
export function isOnboard(mode: CamMode): boolean {
  return mode === 'first' || mode === 'bar';
}

const DEG = Math.PI / 180;
/** Chest camera mount in the bike's body space (m): up and forward of the pose origin. */
const CHEST_UP = 0.3;
const CHEST_FWD = 0.06;

const tmp = new THREE.Vector3();
const tmp2 = new THREE.Vector3();
const UP = new THREE.Vector3(0, 1, 0);
const spot = { x: 0, y: 0, z: 0 };
const mark = { x: 0, y: 0, z: 0 };
const where = { s: 0, d: 0, dist: 0 };

export class CameraRig {
  mode: CamMode = 'chase';
  /** Orbit parameters (menus, finish, crash). */
  orbitAngle = 0.6;
  orbitDist = 4.2;
  orbitHeight = 1.1;
  orbitSpeed = 0.12;
  orbitLook = 0.2;
  baseFov = 76;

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
  private airSmooth = 0;
  private dip = 0;
  private sideSign = 1;
  private sideHold = 0;

  private trees: TreeSet | null = null;
  private shapes: SpeciesShape[] = [];
  /** Indices of the trees around the current replay shot. */
  private near: number[] = [];

  constructor(
    readonly camera: THREE.PerspectiveCamera,
    private terrain: Terrain,
    private trail: Trail,
    trees: TreeSet | null = null,
    kinds: TreeSpecies[] = [],
  ) {
    this.trees = trees;
    this.shapes = kinds.map((k) => SPECIES[k]);
  }

  setWorld(terrain: Terrain, trail: Trail, trees: TreeSet | null = null, kinds: TreeSpecies[] = []): void {
    this.terrain = terrain;
    this.trail = trail;
    this.trees = trees;
    this.shapes = kinds.map((k) => SPECIES[k]);
    this.fresh = true;
  }

  /** Jump straight to the target next frame (respawns, mode changes). */
  snap(): void {
    this.fresh = true;
    this.replayUntil = -1;
  }

  addShake(amount: number): void {
    this.shake = Math.min(1.2, this.shake + amount);
    // A hit also drops the camera for a moment, the way a rider's eyes do on a landing.
    this.dip = Math.min(0.3, this.dip + amount * 0.16);
  }

  private ground(x: number, z: number): number {
    return Math.max(this.terrain.heightAnywhere(x, z), this.terrain.waterLevel);
  }

  /**
   * @param vx,vy,vz velocity of the bike
   * @param time     session time, used to pace replay cuts
   */
  update(dt: number, p: BikePose, vx: number, vy: number, vz: number, time: number, head?: THREE.Vector3, headDir?: THREE.Vector3, body?: THREE.Matrix4): void {
    const cam = this.camera;
    const speed = Math.hypot(vx, vz);
    let targetFov = this.baseFov;
    let roll = 0;
    const k = (lambda: number): number => (this.fresh ? 1 : 1 - Math.exp(-lambda * dt));

    if (this.mode === 'chase' || this.mode === 'right' || this.mode === 'left') {
      const want = speed > 2.5 ? Math.atan2(vx, vz) : p.yaw;
      const fast = smoothstep(4, 20, speed);
      // The boom swings round more slowly than the bike turns, so in a corner the bike carves across
      // the frame and you see it lean instead of watching a fixed rear wheel.
      this.heading = this.fresh ? want : dampAngle(this.heading, want, speed > 2.5 ? lerp(3.4, 4.8, fast) : 2.5, dt);
      const lag = angleDelta(this.heading, want);
      this.airSmooth = this.fresh ? p.air : damp(this.airSmooth, p.air, p.air > this.airSmooth ? 3.5 : 6, dt);
      const air = this.airSmooth;
      const dist = 2.85 + 0.75 * fast + 0.6 * air;
      const height = 1.2 + 0.12 * fast + 0.4 * air;
      const sx = Math.sin(this.heading);
      const cz = Math.cos(this.heading);
      // Follow the slope: on steep trail the camera stays behind *and above* the rider.
      const slope = clamp(Math.atan2(vy, Math.max(speed, 3)), -0.75, 0.5);
      this.pitchSmooth = this.fresh ? slope : damp(this.pitchSmooth, slope, 2.6, dt);
      const back = dist * Math.cos(this.pitchSmooth * 0.6);
      const lift = height - dist * Math.sin(this.pitchSmooth * 0.6);
      // Over-the-shoulder views slide the boom sideways; the plain view only drifts a little to the
      // outside of a turn so the exit of the corner is in sight.
      const shoulder = this.mode === 'right' ? 1.15 : this.mode === 'left' ? -1.15 : clamp(-lag * 1.1, -0.55, 0.55);
      tmp.set(p.x - sx * back - cz * shoulder, p.y - 0.5 + lift, p.z - cz * back + sx * shoulder);
      const g = this.ground(tmp.x, tmp.z) + 0.8;
      if (tmp.y < g) tmp.y = g;
      this.pos.x = lerp(this.pos.x, tmp.x, k(10));
      this.pos.z = lerp(this.pos.z, tmp.z, k(10));
      this.pos.y = lerp(this.pos.y, tmp.y, k(5.5));
      const g2 = this.ground(this.pos.x, this.pos.z) + 0.55;
      if (this.pos.y < g2) this.pos.y = g2;
      // Look well down the trail: further at speed, and down towards the landing while airborne.
      const ahead = 3.2 + speed * 0.2;
      const hx = speed > 2.5 ? vx / speed : Math.sin(p.yaw);
      const hz = speed > 2.5 ? vz / speed : Math.cos(p.yaw);
      tmp2.set(p.x + hx * ahead - cz * shoulder * 0.35, p.y - 0.18 + clamp(vy * 0.055, -1.4, 0.9) - 0.5 * air, p.z + hz * ahead + sx * shoulder * 0.35);
      this.look.lerp(tmp2, k(12));
      targetFov = this.baseFov + 13 * fast + 3 * air;
      // Bank a little with the bike (positive lean and positive roll are both to the left), and a touch
      // more while the boom is still swinging round, so a carve tips the horizon the way it does for
      // the rider.
      roll = p.lean * 0.12 * (1 - 0.6 * p.air) + clamp(lag, -0.5, 0.5) * 0.06;
    } else if (this.mode === 'side') {
      // Side-on tracking shot: the best seat in the house for jumps and manuals.
      const want = speed > 2.5 ? Math.atan2(vx, vz) : p.yaw;
      this.heading = this.fresh ? want : dampAngle(this.heading, want, 2.2, dt);
      const sx = Math.sin(this.heading);
      const cz = Math.cos(this.heading);
      const out = 5.6 + smoothstep(8, 22, speed) * 1.6;
      // Stand on the downhill side, where the ground falls away from the lens instead of rising in
      // front of it. Changing sides is a cut, so it needs a clear reason and some time since the last.
      const gR = this.ground(p.x - cz * out, p.z + sx * out);
      const gL = this.ground(p.x + cz * out, p.z - sx * out);
      this.sideHold -= dt;
      if (this.fresh) {
        this.sideSign = gR <= gL ? 1 : -1;
        this.sideHold = 2.5;
      } else if (this.sideHold <= 0) {
        const mine = this.sideSign > 0 ? gR : gL;
        const other = this.sideSign > 0 ? gL : gR;
        if (mine - other > 1.1 && mine > p.y - 0.2) {
          this.sideSign = -this.sideSign;
          this.sideHold = 3.5;
          this.fresh = true;
        }
      }
      tmp.set(p.x - cz * out * this.sideSign + sx * 1.4, p.y + 0.35, p.z + sx * out * this.sideSign + cz * 1.4);
      const g = this.ground(tmp.x, tmp.z) + 0.9;
      if (tmp.y < g) tmp.y = g;
      this.pos.x = lerp(this.pos.x, tmp.x, k(8));
      this.pos.z = lerp(this.pos.z, tmp.z, k(8));
      this.pos.y = lerp(this.pos.y, tmp.y, k(4));
      tmp2.set(p.x + sx * 1.6, p.y - 0.2, p.z + cz * 1.6);
      this.look.lerp(tmp2, k(14));
      targetFov = this.baseFov - 12;
    } else if (this.mode === 'bar') {
      // Chest mount: forearms, gloves, bars and the front wheel working below fill the lower half.
      const yaw = p.yaw + p.steer * 0.1;
      this.heading = this.fresh ? yaw : dampAngle(this.heading, yaw, 18, dt);
      this.pitchSmooth = this.fresh ? p.pitch : damp(this.pitchSmooth, p.pitch, 10, dt);
      const sx = Math.sin(this.heading);
      const cz = Math.cos(this.heading);
      const tilt = this.pitchSmooth * 0.85 - 22 * DEG;
      const cp = Math.cos(tilt);
      const sp = Math.sin(tilt);
      if (body) {
        // The mount rides on the bike, so it moves sideways with the lean and dips with the crouch.
        this.pos.set(0, CHEST_UP, CHEST_FWD).applyMatrix4(body);
      } else {
        this.pos.set(p.x + sx * CHEST_FWD, p.y + CHEST_UP, p.z + cz * CHEST_FWD);
      }
      this.look.set(this.pos.x + sx * cp * 10, this.pos.y + sp * 10, this.pos.z + cz * cp * 10);
      targetFov = this.baseFov + 12 + 6 * smoothstep(5, 22, speed);
      // The mount leans with the bike; a little less than all the way keeps the horizon readable.
      roll = p.lean * 0.78;
    } else if (this.mode === 'first') {
      const hx = head ? head.x : p.x;
      const hy = head ? head.y : p.y + 0.6;
      const hz = head ? head.z : p.z;
      const yaw = p.yaw + p.look * 0.7;
      this.heading = this.fresh ? yaw : dampAngle(this.heading, yaw, 16, dt);
      this.pitchSmooth = this.fresh ? p.pitch : damp(this.pitchSmooth, p.pitch, 9, dt);
      const sx = Math.sin(this.heading);
      const cz = Math.cos(this.heading);
      const tilt = this.pitchSmooth * 0.8 - 13 * DEG;
      const cp = Math.cos(tilt);
      const sp = Math.sin(tilt);
      this.pos.set(hx + sx * 0.12, hy + 0.02, hz + cz * 0.12);
      this.look.set(this.pos.x + sx * cp * 10, this.pos.y + sp * 10, this.pos.z + cz * cp * 10);
      targetFov = this.baseFov + 10 + 9 * smoothstep(5, 22, speed);
      // A rider keeps their head more upright than the bike.
      roll = p.lean * 0.5;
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
      // A fixed shot also ends once the rider is well past it.
      if (this.fresh || time > this.replayUntil || (this.replayStyle !== 2 && ((receding && d > 46) || d > 120))) {
        this.pickReplaySpot(p, vx, vz, time);
      }
      if (this.replayStyle === 2) {
        // Tracking shot just ahead of the bike, at hip height so the verge grass stays below the lens.
        const want = speed > 2 ? Math.atan2(vx, vz) : p.yaw;
        this.heading = dampAngle(this.heading, want, 3, dt);
        const sx = Math.sin(this.heading);
        const cz = Math.cos(this.heading);
        const side = this.replayCount % 2 === 0 ? 1 : -1;
        tmp.set(p.x + cz * side * 2.7 + sx * 2.6, p.y + 0.1, p.z - sx * side * 2.7 + cz * 2.6);
        const g = this.ground(tmp.x, tmp.z) + 1.0;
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
    if (this.dip > 0.0005) {
      cam.position.y -= this.dip;
      this.dip *= Math.exp(-7 * dt);
    }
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

  /** Radius (m) of a tree's crown at world height y, 0 above or below it. */
  private crownRadius(i: number, y: number): number {
    const t = this.trees as TreeSet;
    const sh = this.shapes[t.species[i]];
    if (!sh) return 0;
    const sc = t.scale[i];
    const top = sh.height * sc;
    const base = sh.crownBase * top;
    const h = y - t.y[i];
    if (h > top || h < base - 0.5) return 0;
    const r = sh.crown * sc;
    return sh.kind === 'conifer' ? r * (1 - clamp((h - base) / (top - base), 0, 0.95)) : r;
  }

  private gatherTrees(x: number, z: number, range: number): void {
    const t = this.trees;
    this.near.length = 0;
    if (!t) return;
    for (let i = 0; i < t.count; i++) {
      const dx = t.x[i] - x;
      if (dx > range || dx < -range) continue;
      const dz = t.z[i] - z;
      if (dz > range || dz < -range) continue;
      this.near.push(i);
    }
  }

  /** Free space (m) between a point and the nearest trunk or crown; 0 when inside one. */
  private treeRoom(x: number, y: number, z: number): number {
    const t = this.trees;
    if (!t) return 99;
    let room = 99;
    for (const i of this.near) {
      const h = y - t.y[i];
      if (h < -1) continue;
      const r = Math.hypot(t.x[i] - x, t.z[i] - z) - Math.max(this.crownRadius(i, y), 0.5 * t.scale[i]);
      if (r < room) room = r;
    }
    return Math.max(0, room);
  }

  /** True when neither the ground nor a tree crown gets into the line between two points. */
  private clearLine(ax: number, ay: number, az: number, bx: number, by: number, bz: number): boolean {
    for (let i = 1; i < 10; i++) {
      const k = i / 10;
      if (this.ground(lerp(ax, bx, k), lerp(az, bz, k)) + 0.3 > lerp(ay, by, k)) return false;
    }
    const t = this.trees;
    if (!t) return true;
    const ex = bx - ax;
    const ez = bz - az;
    const len2 = ex * ex + ez * ez || 1;
    for (const i of this.near) {
      const k = clamp(((t.x[i] - ax) * ex + (t.z[i] - az) * ez) / len2, 0, 1);
      const dist = Math.hypot(t.x[i] - (ax + ex * k), t.z[i] - (az + ez * k));
      if (dist > 6) continue;
      if (dist < this.crownRadius(i, lerp(ay, by, k)) * 0.85) return false;
    }
    return true;
  }

  private pickReplaySpot(p: BikePose, vx: number, vz: number, time: number): void {
    this.replayCount++;
    const style = this.replayCount % 4;
    this.replayStyle = style === 3 ? 2 : style === 1 ? 1 : 0;
    this.heading = Math.atan2(vx, vz);
    if (this.replayStyle !== 2) {
      // Fixed shot: try a handful of spots beside the trail ahead and keep the one that sees the
      // most of the pass. Style 1 is a crane over the edge of the tread, style 0 a tripod in the
      // verge or a little way into the woods.
      const trail = this.trail;
      const speed = Math.hypot(vx, vz);
      const high = this.replayStyle === 1;
      trail.locate(p.x, p.z, -1, where);
      const s0 = where.s;
      const ahead = clamp(speed * 1.9, 14, 42);
      const side0 = this.replayCount % 2 === 0 ? 1 : -1;
      const base = high ? 13 + (this.replayCount % 3) * 4 : 5.5 + (this.replayCount % 3) * 1.5;
      this.gatherTrees(p.x + Math.sin(this.heading) * ahead * 0.6, p.z + Math.cos(this.heading) * ahead * 0.6, 75);
      let best = -1e9;
      let bestSeen = 0;
      let n = 0;
      for (const ds of [0, 5, -5]) {
        const s = Math.min(s0 + ahead + ds, trail.finishS + 20);
        const hw = trail.sample(trail.halfWidth, s);
        const spots = high
          ? [
              [base, 5.5],
              [hw + 0.7, 4.6 + (this.replayCount % 3) * 0.7],
              [base * 0.6, 5.5],
            ]
          : [
              [base, 1.6 + (this.replayCount % 2) * 0.7],
              [hw + 1.4, 1.5 + (this.replayCount % 2) * 0.5],
              [base + 2.5, 2.2],
            ];
        for (const [off, lift] of spots) {
          for (const side of [side0, -side0]) {
            trail.pointAt(s, side * off, spot);
            const y = this.ground(spot.x, spot.z) + lift;
            let seen = 0;
            for (let j = 0; j < 5; j++) {
              const sj = Math.min(s0 + ahead * (0.1 + 0.3 * j), trail.finishS + 30);
              trail.pointAt(sj, 0, mark);
              if (this.clearLine(spot.x, y, spot.z, mark.x, this.ground(mark.x, mark.z) + 0.9, mark.z)) seen++;
            }
            const room = this.treeRoom(spot.x, y, spot.z);
            const score = seen * 10 - (room < 1 ? 60 : 0) - n * 0.4;
            n++;
            if (score > best) {
              best = score;
              bestSeen = seen;
              this.replayPos.set(spot.x, y, spot.z);
            }
          }
        }
      }
      // Nothing with a decent view here (a gully, a wall of trunks): ride along instead.
      if (bestSeen < 3 || best < 0) this.replayStyle = 2;
      else this.look.set(p.x, p.y - 0.3, p.z);
    }
    this.replayUntil = time + (this.replayStyle === 2 ? 4.5 : 7);
  }
}
