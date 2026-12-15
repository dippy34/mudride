// ---------------------------------------------------------------------------
// MUDRIDE — chase camera
// ---------------------------------------------------------------------------
import { clamp, clamp01, lerp, damp, smoothstep } from '../core/math.js';

export class Camera {
  constructor() {
    this.x = 0; this.y = 0;
    this.targetX = 0; this.targetY = 0;
    this.scale = 64;          // pixels per metre (at 1080p reference height)
    this.targetScale = 64;
    this.rot = 0;
    this.shake = 0;
    this.shakeX = 0; this.shakeY = 0; this.shakeR = 0;
    this.vw = 1920; this.vh = 1080;
    this.baseScale = 64;
    this.mode = 0;            // 0 = chase, 1 = wide, 2 = close
    this.fovScale = 1;
    this.kick = { x: 0, y: 0 };
    this.velX = 0; this.velY = 0;
    this.time = 0;
    this.introT = 0;
  }

  resize(w, h) {
    this.vw = w; this.vh = h;
    this.pxPerM = (h / 1080) * this.baseScale;
  }

  worldToScreen(x, y) {
    const s = this.scale * (this.vh / 1080);
    return [(x - this.x) * s + this.vw * 0.5, this.vh * 0.5 - (y - this.y) * s];
  }
  screenToWorld(sx, sy) {
    const s = this.scale * (this.vh / 1080);
    return [(sx - this.vw * 0.5) / s + this.x, (this.vh * 0.5 - sy) / s + this.y];
  }
  get worldWidth() { return this.vw / (this.scale * (this.vh / 1080)); }
  get worldHeight() { return this.vh / (this.scale * (this.vh / 1080)); }
  get left() { return this.x - this.worldWidth * 0.5; }
  get right() { return this.x + this.worldWidth * 0.5; }
  get bottom() { return this.y - this.worldHeight * 0.5; }
  get top() { return this.y + this.worldHeight * 0.5; }

  follow(bike, terrain, dt, settings = {}) {
    this.time += dt;
    const b = bike.body;
    const spd = Math.hypot(b.vx, b.vy);
    const fwd = Math.sign(b.vx) || 1;

    // look ahead in the direction of travel, more at speed
    // Enough to see what is coming without shoving the rider off the left edge
    // of the screen: at top speed this puts them about a third of the way in.
    const lead = clamp(b.vx * 0.22, -5, 6);
    const vertLead = clamp(b.vy * 0.16, -4.5, 5);
    const airLift = clamp01(bike.airTime * 1.6) * clamp01(bike.airHeight / 5) * 2.2;

    // bias pushes the bike off-centre: used behind the menus so the action sits
    // clear of the text column instead of under it
    const bias = (settings.bias ?? 0) * this.worldWidth * 0.5;
    this.targetX = b.x + lead + fwd * (settings.nose ?? 0.8) - bias;
    // Sit the rider high in the frame. The ground below the trail is a shadowed
    // cut bank with nothing to look at, so the screen is better spent on sky,
    // ridgelines and whatever is coming next.
    this.targetY = b.y + (settings.lift ?? 2.9) + vertLead + airLift;

    // keep the ground in frame on steep terrain
    const groundAhead = terrain ? terrain.heightAt(b.x + 10) : this.targetY;
    const groundBehind = terrain ? terrain.heightAt(b.x - 8) : this.targetY;
    const groundMid = (groundAhead + groundBehind) * 0.5;
    this.targetY = lerp(this.targetY, groundMid + 4.6, settings.groundMix ?? 0.26);

    const speedZoom = 1 - clamp01(spd / 34) * 0.20;
    const airZoom = 1 - clamp01(bike.airHeight / 14) * 0.18;
    const modeZoom = this.mode === 1 ? 0.78 : this.mode === 2 ? 1.22 : 1;
    this.targetScale = this.baseScale * speedZoom * airZoom * modeZoom
      * (settings.fov ?? 1) * (settings.zoom ?? 1);

    const k = bike.state === 'crash' ? 0.004 : 0.0009;
    this.x = damp(this.x, this.targetX, k, dt);
    this.y = damp(this.y, this.targetY, k * 2.2, dt);
    this.scale = damp(this.scale, this.targetScale, 0.08, dt);

    // subtle roll with the bike for a planted feel
    const tiltTarget = clamp(b.a * 0.10, -0.16, 0.16) * (settings.shake ?? 1);
    this.rot = damp(this.rot, tiltTarget, 0.02, dt);

    // shake
    this.shake = Math.max(0, this.shake - dt * 2.4);
    const amp = this.shake * this.shake * (settings.shake ?? 1);
    const t = this.time * 46;
    this.shakeX = (Math.sin(t * 1.7) + Math.sin(t * 2.9) * 0.6) * amp * 0.42;
    this.shakeY = (Math.cos(t * 2.1) + Math.sin(t * 3.7) * 0.5) * amp * 0.42;
    this.shakeR = Math.sin(t * 1.3) * amp * 0.028;

    this.kick.x = damp(this.kick.x, 0, 0.0001, dt);
    this.kick.y = damp(this.kick.y, 0, 0.0001, dt);
  }

  addShake(v) { this.shake = Math.min(2.2, this.shake + v); }

  // final view values including shake
  get vx() { return this.x + this.shakeX + this.kick.x; }
  get vy() { return this.y + this.shakeY + this.kick.y; }
  get vr() { return this.rot + this.shakeR; }

  // view matrix: world -> clip
  matrix(out) {
    const aspect = this.vw / this.vh;
    const s = (this.scale * (this.vh / 1080)) / (this.vh * 0.5);
    const c = Math.cos(this.vr), sn = Math.sin(this.vr);
    const m = out || new Float32Array(9);
    // scale to clip, rotate, translate
    m[0] = c * s / aspect; m[1] = sn * s; m[2] = 0;
    m[3] = -sn * s / aspect; m[4] = c * s; m[5] = 0;
    m[6] = (-(this.vx * c) + this.vy * sn) * s / aspect;
    m[7] = (-(this.vx * sn) - this.vy * c) * s;
    m[8] = 1;
    return m;
  }
}
