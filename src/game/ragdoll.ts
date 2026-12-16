// Crash physics for show: the rider becomes a verlet ragdoll and the bike a tumbling rigid body.
// Purely cosmetic, so it lives outside the deterministic simulation.
import * as THREE from 'three';
import { BikeModel, J, JOINT_COUNT } from '../render/bikeModel';
import { CrashReason } from '../sim/bike';
import { Terrain } from '../sim/terrain';

const H = 1 / 120;
const NB = 5;
const GRAV = 9.81;

interface Link {
  a: number;
  b: number;
  len: number;
}

const RADIUS: number[] = [];
RADIUS[J.hipL] = RADIUS[J.hipR] = 0.12;
RADIUS[J.shL] = RADIUS[J.shR] = 0.11;
RADIUS[J.elL] = RADIUS[J.elR] = 0.06;
RADIUS[J.haL] = RADIUS[J.haR] = 0.06;
RADIUS[J.knL] = RADIUS[J.knR] = 0.08;
RADIUS[J.anL] = RADIUS[J.anR] = 0.095;
RADIUS[J.head] = 0.17;

const PAIRS: [number, number][] = [
  [J.shL, J.shR],
  [J.hipL, J.hipR],
  [J.shL, J.hipL],
  [J.shR, J.hipR],
  [J.shL, J.hipR],
  [J.shR, J.hipL],
  [J.head, J.shL],
  [J.head, J.shR],
  [J.head, J.hipL],
  [J.head, J.hipR],
  [J.shL, J.elL],
  [J.elL, J.haL],
  [J.shR, J.elR],
  [J.elR, J.haR],
  [J.hipL, J.knL],
  [J.knL, J.anL],
  [J.hipR, J.knR],
  [J.knR, J.anR],
];

const vA = new THREE.Vector3();
const vB = new THREE.Vector3();
const vC = new THREE.Vector3();
const mA = new THREE.Matrix4();

export class Ragdoll {
  active = false;
  time = 0;
  /** Where the camera should look. */
  readonly center = new THREE.Vector3();
  readonly joints = new Float32Array(JOINT_COUNT * 3);
  /** Speed of the rider's hips, for sounds and dust. */
  speed = 0;
  /** Set for one update when a body part hits the ground hard. */
  impact = 0;

  private prev = new Float32Array(JOINT_COUNT * 3);
  private links: Link[] = [];
  private bike = new Float32Array(NB * 3);
  private bikePrev = new Float32Array(NB * 3);
  private bikeLinks: Link[] = [];
  private b0inv = new THREE.Matrix4();
  private base = new THREE.Matrix4();
  private matrix = new THREE.Matrix4();
  private acc = 0;
  private wheelR = 0.37;
  private floor = -1e9;

  /**
   * Take over from the last two rendered frames so every limb keeps its own momentum.
   * `dt` is the time between those frames.
   */
  start(model: BikeModel, joints: Float32Array, prevJoints: Float32Array, pts: Float32Array, prevPts: Float32Array, dt: number, reason: CrashReason, vx: number, vy: number, vz: number, waterLevel: number): void {
    this.active = true;
    this.time = 0;
    this.acc = 0;
    this.impact = 0;
    this.wheelR = model.spec.wheelRadius;
    this.floor = waterLevel - 0.35;
    const speed = Math.hypot(vx, vz);
    const fx = speed > 0.5 ? vx / speed : 0;
    const fz = speed > 0.5 ? vz / speed : 1;
    // Crash flavour: what the hit does to the rider and to the bike.
    let riderKeep = 1;
    let bikeKeep = 1;
    let up = 1.2;
    let fwd = 0;
    if (reason === 'tree' || reason === 'rock') {
      riderKeep = 0.5;
      bikeKeep = -0.15;
      up = 1.6;
    } else if (reason === 'endo' || reason === 'slam' || reason === 'landing' || reason === 'head') {
      riderKeep = 0.92;
      bikeKeep = 0.7;
      up = 2.4;
      fwd = 1.6;
    } else if (reason === 'loopout') {
      up = 0.6;
      fwd = -1;
    } else if (reason === 'washout' || reason === 'sideways') {
      riderKeep = 0.9;
      bikeKeep = 0.8;
      up = 0.5;
    }
    const ok = dt > 1e-4 && dt < 0.1;
    const init = (cur: Float32Array, last: Float32Array, out: Float32Array, prev: Float32Array, n: number, keep: number, lift: number, push: number, jitter: number): void => {
      for (let i = 0; i < n; i++) {
        const o = i * 3;
        let ux = ok ? (cur[o] - last[o]) / dt : vx;
        let uy = ok ? (cur[o + 1] - last[o + 1]) / dt : vy;
        let uz = ok ? (cur[o + 2] - last[o + 2]) / dt : vz;
        const m = Math.hypot(ux, uy, uz);
        if (m > 32) {
          ux *= 32 / m;
          uy *= 32 / m;
          uz *= 32 / m;
        }
        ux = ux * keep + fx * push + (Math.random() - 0.5) * jitter;
        uy = uy * Math.abs(keep) + lift + (Math.random() - 0.5) * jitter;
        uz = uz * keep + fz * push + (Math.random() - 0.5) * jitter;
        out[o] = cur[o];
        out[o + 1] = cur[o + 1];
        out[o + 2] = cur[o + 2];
        prev[o] = cur[o] - ux * H;
        prev[o + 1] = cur[o + 1] - uy * H;
        prev[o + 2] = cur[o + 2] - uz * H;
      }
    };
    init(joints, prevJoints, this.joints, this.prev, JOINT_COUNT, riderKeep, up, fwd, 1.2);
    init(pts, prevPts, this.bike, this.bikePrev, NB, bikeKeep, up * 0.5, 0, 0.6);
    const dist = (arr: Float32Array, a: number, b: number): number => Math.hypot(arr[a * 3] - arr[b * 3], arr[a * 3 + 1] - arr[b * 3 + 1], arr[a * 3 + 2] - arr[b * 3 + 2]);
    this.links.length = 0;
    for (const [a, b] of PAIRS) this.links.push({ a, b, len: Math.max(0.08, dist(this.joints, a, b)) });
    this.bikeLinks.length = 0;
    for (let a = 0; a < NB; a++) for (let b = a + 1; b < NB; b++) this.bikeLinks.push({ a, b, len: dist(this.bike, a, b) });
    this.base.copy(model.bodyMatrix);
    this.frame(this.b0inv).invert();
    this.matrix.copy(this.base);
    this.updateCenter();
  }

  stop(): void {
    this.active = false;
  }

  /** Orthonormal frame spanned by the hubs and the saddle. */
  private frame(out: THREE.Matrix4): THREE.Matrix4 {
    const b = this.bike;
    vA.set(b[3] - b[0], b[4] - b[1], b[5] - b[2]).normalize();
    vB.set(b[6] - b[0], b[7] - b[1], b[8] - b[2]);
    vC.crossVectors(vA, vB).normalize();
    vB.crossVectors(vC, vA);
    out.makeBasis(vA, vB, vC);
    out.setPosition(b[0], b[1], b[2]);
    return out;
  }

  private updateCenter(): void {
    const j = this.joints;
    this.center.set((j[J.hipL * 3] + j[J.hipR * 3]) * 0.5, (j[J.hipL * 3 + 1] + j[J.hipR * 3 + 1]) * 0.5, (j[J.hipL * 3 + 2] + j[J.hipR * 3 + 2]) * 0.5);
  }

  update(dt: number, terrain: Terrain): void {
    if (!this.active) return;
    this.time += dt;
    this.acc += Math.min(dt, 0.05);
    this.impact = 0;
    let n = 0;
    const px = this.center.x;
    const py = this.center.y;
    const pz = this.center.z;
    while (this.acc >= H && n < 8) {
      this.step(terrain);
      this.acc -= H;
      n++;
    }
    this.frame(mA);
    this.matrix.multiplyMatrices(mA, this.b0inv).multiply(this.base);
    this.updateCenter();
    if (dt > 0) this.speed = Math.hypot(this.center.x - px, this.center.y - py, this.center.z - pz) / dt;
  }

  private integrate(p: Float32Array, prev: Float32Array, n: number): void {
    const g = GRAV * H * H;
    for (let i = 0; i < n * 3; i += 3) {
      const x = p[i];
      const y = p[i + 1];
      const z = p[i + 2];
      p[i] = x + (x - prev[i]) * 0.9992;
      p[i + 1] = y + (y - prev[i + 1]) * 0.9992 - g;
      p[i + 2] = z + (z - prev[i + 2]) * 0.9992;
      prev[i] = x;
      prev[i + 1] = y;
      prev[i + 2] = z;
    }
  }

  private solve(p: Float32Array, links: Link[], iterations: number): void {
    for (let it = 0; it < iterations; it++) {
      for (const l of links) {
        const a = l.a * 3;
        const b = l.b * 3;
        const dx = p[b] - p[a];
        const dy = p[b + 1] - p[a + 1];
        const dz = p[b + 2] - p[a + 2];
        const d = Math.hypot(dx, dy, dz);
        if (d < 1e-6) continue;
        const k = ((d - l.len) / d) * 0.5;
        p[a] += dx * k;
        p[a + 1] += dy * k;
        p[a + 2] += dz * k;
        p[b] -= dx * k;
        p[b + 1] -= dy * k;
        p[b + 2] -= dz * k;
      }
    }
  }

  private collide(p: Float32Array, prev: Float32Array, i: number, radius: number, terrain: Terrain, friction: number): void {
    const o = i * 3;
    const ground = Math.max(terrain.heightAnywhere(p[o], p[o + 2]), this.floor) + radius;
    if (p[o + 1] >= ground) return;
    const vy = p[o + 1] - prev[o + 1];
    if (vy < -0.035) this.impact = Math.max(this.impact, -vy / H);
    p[o + 1] = ground;
    // Bounce a little, scrub sideways speed.
    prev[o + 1] = ground + Math.min(0, vy) * 0.25;
    prev[o] = p[o] - (p[o] - prev[o]) * friction;
    prev[o + 2] = p[o + 2] - (p[o + 2] - prev[o + 2]) * friction;
  }

  private step(terrain: Terrain): void {
    this.integrate(this.joints, this.prev, JOINT_COUNT);
    this.solve(this.joints, this.links, 5);
    for (let i = 0; i < JOINT_COUNT; i++) this.collide(this.joints, this.prev, i, RADIUS[i], terrain, 0.86);
    this.solve(this.joints, this.links, 1);

    this.integrate(this.bike, this.bikePrev, NB);
    this.solve(this.bike, this.bikeLinks, 8);
    // A wheel lying flat needs less clearance than one standing up.
    const b = this.bike;
    vA.set(b[3] - b[0], b[4] - b[1], b[5] - b[2]).normalize();
    vB.set(b[6] - b[0], b[7] - b[1], b[8] - b[2]);
    vC.crossVectors(vA, vB).normalize();
    const wheel = this.wheelR * Math.sqrt(Math.max(0, 1 - vC.y * vC.y)) + 0.035;
    this.collide(b, this.bikePrev, 0, wheel, terrain, 0.93);
    this.collide(b, this.bikePrev, 1, wheel, terrain, 0.93);
    for (let i = 2; i < NB; i++) this.collide(b, this.bikePrev, i, 0.05, terrain, 0.8);
    this.solve(this.bike, this.bikeLinks, 2);
  }

  /** Push the simulated state into the model. */
  apply(model: BikeModel): void {
    model.setRigid(this.matrix);
    model.drawRider(this.joints);
  }
}
