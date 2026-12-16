// Run recording. Full poses at 30 Hz feed the instant replay; a slimmer 10 Hz track is what gets
// saved as a ghost.
import { angleDelta, lerp } from '../core/math';
import { BikePose, POSE_SIZE, copyPose, lerpPose, newPose, readPose, writePose } from '../sim/pose';

const RATE = 30;

export class Recording {
  private data = new Float32Array(POSE_SIZE * RATE * 60);
  frames = 0;
  /** Recorded time of the last pose handed in. */
  private t = 0;
  private started = false;
  private last = newPose();
  private tmp = newPose();
  private a = newPose();
  private b = newPose();

  clear(): void {
    this.frames = 0;
    this.t = 0;
    this.started = false;
  }

  get duration(): number {
    return Math.max(0, (this.frames - 1) / RATE);
  }

  private write(p: BikePose): boolean {
    if ((this.frames + 1) * POSE_SIZE > this.data.length) {
      if (this.frames > RATE * 60 * 12) return false;
      const n = new Float32Array(this.data.length * 2);
      n.set(this.data);
      this.data = n;
    }
    writePose(p, this.data, this.frames * POSE_SIZE);
    this.frames++;
    return true;
  }

  /**
   * Call every rendered frame with the time the pose moved on by. Samples land on a fixed 30 Hz
   * grid whatever the frame rate, so a run recorded at 20 fps plays back at the speed it was ridden.
   */
  add(dt: number, p: BikePose): void {
    if (!this.started) {
      this.started = true;
      this.t = 0;
      this.write(p);
      copyPose(p, this.last);
      return;
    }
    if (!(dt > 0)) return;
    const t0 = this.t;
    const t1 = t0 + dt;
    // A respawn is a cut: no blending across it.
    const jump = Math.hypot(p.x - this.last.x, p.y - this.last.y, p.z - this.last.z) > Math.max(3, 60 * dt);
    while (this.frames / RATE <= t1 + 1e-9) {
      const k = jump ? 1 : (this.frames / RATE - t0) / dt;
      if (!this.write(k >= 1 ? p : lerpPose(this.last, p, Math.max(k, 0), this.tmp))) break;
    }
    copyPose(p, this.last);
    this.t = t1;
  }

  sample(t: number, out: BikePose): BikePose {
    if (this.frames === 0) return out;
    const f = Math.min(Math.max(t * RATE, 0), this.frames - 1);
    const i = Math.min(Math.floor(f), this.frames - 2 < 0 ? 0 : this.frames - 2);
    readPose(this.data, i * POSE_SIZE, this.a);
    if (this.frames < 2) return Object.assign(out, this.a);
    readPose(this.data, (i + 1) * POSE_SIZE, this.b);
    return lerpPose(this.a, this.b, f - i, out);
  }
}

// --- Ghosts -------------------------------------------------------------------------------------

const G_RATE = 10;
const G_SIZE = 12;

/** A slim pose track that can be saved, plus the data needed to draw it again. */
export class Ghost {
  data: Float32Array;
  frames = 0;
  private acc = 0;
  private dist = 0;
  private lastT = -1;

  constructor(data?: Float32Array) {
    this.data = data ?? new Float32Array(G_SIZE * G_RATE * 90);
    if (data) this.frames = Math.floor(data.length / G_SIZE);
  }

  clear(): void {
    this.frames = 0;
    this.acc = 0;
  }

  get duration(): number {
    return Math.max(0, (this.frames - 1) / G_RATE);
  }

  /** Record against run time so that pauses and crashes line up with the clock. */
  add(time: number, p: BikePose): void {
    const want = Math.floor(time * G_RATE);
    while (this.frames <= want) {
      if ((this.frames + 1) * G_SIZE > this.data.length) {
        if (this.frames > G_RATE * 60 * 12) return;
        const n = new Float32Array(this.data.length * 2);
        n.set(this.data);
        this.data = n;
      }
      const o = this.frames * G_SIZE;
      const d = this.data;
      d[o] = p.x;
      d[o + 1] = p.y;
      d[o + 2] = p.z;
      d[o + 3] = p.yaw;
      d[o + 4] = p.pitch;
      d[o + 5] = p.lean;
      d[o + 6] = p.steer;
      d[o + 7] = p.crouch;
      d[o + 8] = p.air;
      d[o + 9] = p.trick;
      d[o + 10] = p.trickBlend;
      d[o + 11] = p.trickPhase;
      this.frames++;
    }
  }

  /** Rebuild a drawable pose at run time t. Returns false once the ghost has finished. */
  sample(t: number, wheelRadius: number, sag: number, out: BikePose): boolean {
    if (this.frames < 2) return false;
    const f = t * G_RATE;
    if (f >= this.frames - 1) return false;
    const i = Math.max(0, Math.floor(f));
    const k = f - i;
    const d = this.data;
    const a = i * G_SIZE;
    const b = a + G_SIZE;
    const dx = d[b] - d[a];
    const dy = d[b + 1] - d[a + 1];
    const dz = d[b + 2] - d[a + 2];
    out.x = d[a] + dx * k;
    out.y = d[a + 1] + dy * k;
    out.z = d[a + 2] + dz * k;
    out.yaw = d[a + 3] + angleDelta(d[a + 3], d[b + 3]) * k;
    out.pitch = d[a + 4] + angleDelta(d[a + 4], d[b + 4]) * k;
    out.lean = d[a + 5] + angleDelta(d[a + 5], d[b + 5]) * k;
    out.steer = lerp(d[a + 6], d[b + 6], k);
    out.crouch = lerp(d[a + 7], d[b + 7], k);
    out.air = lerp(d[a + 8], d[b + 8], k);
    out.trick = d[a + 9];
    out.trickBlend = d[a + 9] === d[b + 9] ? lerp(d[a + 10], d[b + 10], k) : d[a + 10];
    out.trickPhase = d[a + 9] === d[b + 9] ? lerp(d[a + 11], d[b + 11], k) : d[a + 11];
    const speed = Math.hypot(dx, dy, dz) * G_RATE;
    out.speed = speed;
    // Wheels roll with the distance covered.
    if (this.lastT >= 0 && t > this.lastT && t - this.lastT < 0.5) this.dist += speed * (t - this.lastT);
    this.lastT = t;
    out.spinR = out.spinF = this.dist / wheelRadius;
    out.rateR = out.rateF = speed / wheelRadius;
    out.travelR = out.travelF = sag;
    out.absorbR = out.absorbF = 0;
    out.crank = 0;
    out.shift = 0;
    out.whip = 0;
    out.brake = 0;
    out.look = 0;
    out.pedalling = 0;
    out.skid = 0;
    return true;
  }

  encode(): string {
    const bytes = new Uint8Array(this.data.buffer, 0, this.frames * G_SIZE * 4);
    let s = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) s += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk) as unknown as number[]);
    return btoa(s);
  }

  static decode(b64: string): Ghost | null {
    if (!b64) return null;
    try {
      const s = atob(b64);
      const n = Math.floor(s.length / (G_SIZE * 4)) * G_SIZE * 4;
      if (n < G_SIZE * 8) return null;
      const bytes = new Uint8Array(n);
      for (let i = 0; i < n; i++) bytes[i] = s.charCodeAt(i);
      return new Ghost(new Float32Array(bytes.buffer));
    } catch {
      return null;
    }
  }

  clone(): Ghost {
    const g = new Ghost(this.data.slice(0, this.frames * G_SIZE));
    return g;
  }
}
