// ---------------------------------------------------------------------------
// MUDRIDE — effects director
//
// Reads the simulation each frame and turns it into particles: tyre roost,
// mud spray, dust, water splash, sparks, exhaust smoke, weather and impacts.
// ---------------------------------------------------------------------------
import { Particles, PT } from '../gfx/particles.js';
import { clamp, clamp01, lerp, mixc, TAU, rng } from '../core/math.js';
import { MAT } from '../sim/terrain.js';

export class VFX {
  constructor(glc) {
    this.p = new Particles(glc);
    this.rainAcc = 0;
    this.snowAcc = 0;
    this.exhaustAcc = 0;
    this.roostAcc = 0;
    this.ambientAcc = 0;
    this.quality = 1;
    this.r = rng(99);
  }

  clear() { this.p.clear(); }

  update(dt, bike, terrain, env, cam, biome) {
    const P = this.p;
    const q = this.quality;
    P.update(dt, terrain, env);

    if (bike) {
      if (bike.state === 'ride') this.wheels(dt, bike, terrain, env, biome);
      this.exhaust(dt, bike, env, biome);
      this.impacts(bike, terrain, env, biome);
      if (bike.sparks > 0.02) this.sparks(dt, bike, env);
    }
    this.weather(dt, env, cam, biome);
    this.ambient(dt, env, cam, biome, terrain);
  }

  // --- tyre roost + spray --------------------------------------------------
  wheels(dt, bike, terrain, env, biome) {
    const P = this.p;
    const q = this.quality;
    for (let wi = 0; wi < 2; wi++) {
      const w = bike.wheels[wi];
      if (!w.grounded) continue;
      const surf = terrain.surfaceAt(w.contactX);
      const slip = Math.abs(w.slip);
      const spd = Math.abs(bike.forwardSpeed);
      const drive = wi === 0 ? 1 : 0.45;
      const mat = terrain.matAt(w.contactX);

      // carve a rut into soft ground
      if (surf.deform > 0.02) {
        const load = clamp01(w.load / (bike.spec.mass * 9.0));
        const cut = (0.06 + slip * 0.05) * load * surf.deform * dt * 3.2;
        terrain.carve(w.contactX, w.r * 0.42, cut, 1);
      }

      const intensity = clamp01((slip * 0.22 + spd * 0.05) * (0.35 + surf.m.spray * 1.2)) * drive;
      if (intensity < 0.04) continue;
      const rate = intensity * 120 * q;
      this.roostAcc += rate * dt;
      let count = Math.floor(this.roostAcc);
      this.roostAcc -= count;
      count = Math.min(count, 14);
      const nx = w.nx, ny = w.ny;
      const tx = ny, ty = -nx;
      const back = -Math.sign(bike.body.vx || 1);
      const wet = surf.wet, mud = surf.mud;

      for (let i = 0; i < count; i++) {
        const sp = (2.5 + slip * 1.6 + spd * 0.45) * (0.5 + this.r() * 0.9);
        const spread = (this.r() - 0.5) * 0.85;
        const vx = (tx * back + nx * 0.55) * sp + spread * sp * 0.35;
        const vy = (ty * back + ny * 0.95) * sp + this.r() * sp * 0.35;
        let type, col, size, life, grav, drag, alpha, stick;
        if (mat === MAT.SNOW) {
          type = PT.SPRAY; col = mixc([0.92, 0.95, 1.0], env.sunCol, 0.15);
          size = 0.10 + this.r() * 0.22; life = 0.5 + this.r() * 0.6; grav = 0.55; drag = 0.45; alpha = 0.8;
        } else if (mat === MAT.SAND) {
          type = PT.DUST; col = mixc([0.76, 0.66, 0.45], biome.soil, 0.3);
          size = 0.16 + this.r() * 0.38; life = 0.6 + this.r() * 0.8; grav = 0.14; drag = 0.72; alpha = 0.55;
        } else if (mud > 0.3 || wet > 0.5) {
          type = this.r() < 0.72 ? PT.MUD : PT.SPRAY;
          col = mixc(biome.soil, [0.10, 0.07, 0.05], 0.45 + this.r() * 0.3);
          size = 0.06 + this.r() * 0.17; life = 0.55 + this.r() * 0.75; grav = 1.0; drag = 0.30; alpha = 1; stick = this.r() < 0.4;
        } else if (surf.m.spray > 0.2) {
          type = PT.DUST; col = mixc(biome.soil, [0.62, 0.56, 0.46], 0.5);
          size = 0.14 + this.r() * 0.34; life = 0.7 + this.r() * 0.9; grav = 0.10; drag = 0.78; alpha = 0.42;
        } else {
          type = PT.DUST; col = mixc(biome.rock, [0.55, 0.55, 0.55], 0.4);
          size = 0.08 + this.r() * 0.16; life = 0.35 + this.r() * 0.4; grav = 0.1; drag = 0.8; alpha = 0.22;
        }
        P.spawn({
          x: w.contactX + (this.r() - 0.5) * w.r * 0.7, y: w.contactY + 0.03,
          vx, vy, type, col, size, size1: size * (type === PT.DUST ? 2.4 : 0.35),
          life, grav, drag, alpha, collide: type === PT.MUD, stick,
          spin: (this.r() - 0.5) * 12,
        });
      }

      // water spray when riding through a ford
      const water = terrain.waterAt(w.cx);
      if (water && w.cy - w.r < water.level && spd > 1.4) {
        const n = Math.min(8, Math.floor(spd * 1.4 * q));
        for (let i = 0; i < n; i++) {
          const sp = 1.8 + this.r() * spd * 0.7;
          P.spawn({
            x: w.cx + (this.r() - 0.5) * 0.4, y: water.level,
            vx: back * -sp * (0.5 + this.r()) + (this.r() - 0.5) * 2,
            vy: sp * (0.7 + this.r() * 1.1),
            type: PT.SPLASH, col: mixc([0.70, 0.80, 0.88], env.skyCol, 0.45),
            size: 0.08 + this.r() * 0.2, size1: 0.02,
            life: 0.4 + this.r() * 0.5, grav: 1, drag: 0.35, alpha: 0.72, collide: false,
          });
        }
      }
    }
  }

  exhaust(dt, bike, env, biome) {
    if (bike.spec.electric) return;
    const load = bike.engineLoad * 0.8 + 0.12;
    this.exhaustAcc += dt * (8 + load * 34) * this.quality;
    let n = Math.floor(this.exhaustAcc);
    this.exhaustAcc -= n;
    n = Math.min(n, 4);
    const b = bike.body;
    const [ex, ey] = b.toWorld(-0.88, 0.30);
    const [dx, dy] = b.dir(-1, 0.14);
    for (let i = 0; i < n; i++) {
      const sp = 1.2 + load * 3.4 + this.r();
      const smoky = clamp01(load * 0.5 + (bike.mudLoad > 0.6 ? 0.25 : 0));
      this.p.spawn({
        x: ex, y: ey, vx: b.vx * 0.55 + dx * sp + (this.r() - 0.5), vy: b.vy * 0.55 + dy * sp + this.r() * 0.7,
        type: PT.SMOKE,
        col: mixc([0.55, 0.55, 0.58], [0.18, 0.17, 0.17], smoky),
        size: 0.09, size1: 0.44 + load * 0.5,
        life: 0.5 + this.r() * 0.8, grav: -0.06, drag: 0.84,
        alpha: 0.10 + smoky * 0.26, spin: (this.r() - 0.5) * 2,
      });
    }
  }

  impacts(bike, terrain, env, biome) {
    if (!bike.impactEvents || bike.impactEvents.length === 0) return;
    for (const e of bike.impactEvents) {
      const v = clamp(e.v, 0, 30);
      if (v < 1.2) continue;
      const mat = e.mat;
      const n = Math.min(34, Math.floor(v * 2.4 * this.quality));
      const water = terrain.waterAt(e.x);
      for (let i = 0; i < n; i++) {
        const a = -Math.PI * 0.08 + this.r() * Math.PI * 1.16;
        const sp = v * (0.18 + this.r() * 0.55);
        let col, type, size, life, grav, drag, alpha;
        if (water && e.y <= water.level + 0.2) {
          type = PT.SPLASH; col = mixc([0.75, 0.85, 0.92], env.skyCol, 0.4);
          size = 0.08 + this.r() * 0.22; life = 0.5 + this.r() * 0.6; grav = 1; drag = 0.3; alpha = 0.8;
        } else if (mat === MAT.SNOW) {
          type = PT.SPRAY; col = [0.94, 0.96, 1.0]; size = 0.1 + this.r() * 0.26; life = 0.6 + this.r() * 0.7; grav = 0.5; drag = 0.5; alpha = 0.85;
        } else if (e.mud > 0.25) {
          type = this.r() < 0.6 ? PT.MUD : PT.SPRAY;
          col = mixc(biome.soil, [0.09, 0.06, 0.04], 0.5); size = 0.07 + this.r() * 0.2;
          life = 0.5 + this.r() * 0.8; grav = 1; drag = 0.28; alpha = 1;
        } else {
          type = PT.DUST; col = mixc(biome.soil, [0.6, 0.55, 0.48], 0.45);
          size = 0.14 + this.r() * 0.4; life = 0.6 + this.r() * 0.9; grav = 0.08; drag = 0.8; alpha = 0.4;
        }
        this.p.spawn({
          x: e.x + (this.r() - 0.5) * 0.3, y: e.y + 0.02,
          vx: Math.cos(a) * sp + bike.body.vx * 0.25, vy: Math.sin(a) * sp * 1.25,
          type, col, size, size1: size * (type === PT.DUST ? 2.2 : 0.3),
          life, grav, drag, alpha, collide: type === PT.MUD, spin: (this.r() - 0.5) * 14,
        });
      }
      // ground shock ring on heavy hits
      if (v > 7) {
        this.p.spawn({
          x: e.x, y: e.y + 0.05, vx: 0, vy: 0, type: PT.RING,
          // v is unbounded on a big hit, and uncapped this grew to a seven
          // metre additive ring that sat over the trail as a grey halo
          col: mixc(biome.soil, [1, 1, 1], 0.32),
          size: 0.3 + Math.min(v, 14) * 0.09, size1: 0.9 + Math.min(v, 14) * 0.14,
          life: 0.32, grav: 0, drag: 1, alpha: 0.24, additive: true,
        });
      }
    }
    bike.impactEvents.length = 0;
  }

  sparks(dt, bike, env) {
    const n = Math.floor(bike.sparks * 26 * this.quality * dt * 60);
    const b = bike.body;
    for (let i = 0; i < Math.min(n, 16); i++) {
      const a = this.r() * TAU;
      const sp = 2 + this.r() * 9;
      this.p.spawn({
        x: b.x + (this.r() - 0.5) * 0.5, y: b.y - 0.25 + (this.r() - 0.5) * 0.3,
        vx: Math.cos(a) * sp + b.vx * 0.3, vy: Math.abs(Math.sin(a)) * sp * 0.8,
        type: PT.SPARK, col: [1.0, 0.72 + this.r() * 0.25, 0.25],
        size: 0.035 + this.r() * 0.04, size1: 0.01,
        life: 0.25 + this.r() * 0.5, grav: 0.8, drag: 0.1, alpha: 1,
        additive: true, collide: true, stretch: 1.4 + this.r() * 2,
      });
    }
  }

  // --- weather -------------------------------------------------------------
  weather(dt, env, cam, biome) {
    if (!cam) return;
    const W = cam.worldWidth, H = cam.worldHeight;
    const left = cam.vx - W * 0.75, right = cam.vx + W * 0.75;
    const top = cam.vy + H * 0.62;
    if (env.rain > 0.01) {
      this.rainAcc += env.rain * 420 * this.quality * dt;
      let n = Math.floor(this.rainAcc); this.rainAcc -= n;
      n = Math.min(n, 60);
      const windX = env.wind * env.windGust * 4.5;
      for (let i = 0; i < n; i++) {
        this.p.spawn({
          x: left + this.r() * (right - left) - windX * 0.6, y: top + this.r() * 2,
          vx: windX + (this.r() - 0.5), vy: -16 - this.r() * 10,
          type: PT.RAIN, col: mixc([0.62, 0.70, 0.82], env.skyCol, 0.5),
          size: 0.13 + this.r() * 0.16, size1: 0.13,
          life: (H + 4) / 20, grav: 0.25, drag: 0.02,
          // stretched much past this a drop reads as a scratch on the lens
          alpha: 0.26 + this.r() * 0.26, collide: true, stretch: 1.7 + this.r() * 1.4,
        });
      }
    }
    if (env.snowFall > 0.01) {
      this.snowAcc += env.snowFall * 110 * this.quality * dt;
      let n = Math.floor(this.snowAcc); this.snowAcc -= n;
      n = Math.min(n, 24);
      for (let i = 0; i < n; i++) {
        this.p.spawn({
          x: left + this.r() * (right - left), y: top + this.r() * 2,
          vx: env.wind * env.windGust * 1.6 + (this.r() - 0.5) * 2, vy: -0.8 - this.r() * 1.6,
          type: PT.SNOW, col: [0.95, 0.97, 1.0],
          size: 0.05 + this.r() * 0.09, size1: 0.05,
          life: 4 + this.r() * 3, grav: 0.02, drag: 0.55,
          alpha: 0.5 + this.r() * 0.5, spin: (this.r() - 0.5) * 3,
        });
      }
    }
  }

  ambient(dt, env, cam, biome, terrain) {
    const pa = biome.particles;
    if (!pa || !cam) return;
    this.ambientAcc += dt * 26 * this.quality;
    let n = Math.floor(this.ambientAcc); this.ambientAcc -= n;
    n = Math.min(n, 6);
    const W = cam.worldWidth, H = cam.worldHeight;
    for (let i = 0; i < n; i++) {
      const x = cam.vx + (this.r() - 0.5) * W * 1.3;
      const gy = terrain ? terrain.heightAt(x) : cam.vy;
      if (pa.ash) {
        this.p.spawn({ x, y: cam.vy + H * 0.6, vx: (this.r() - 0.5) * 2, vy: -0.6 - this.r(),
          type: PT.SNOW, col: [0.32, 0.30, 0.30], size: 0.035 + this.r() * 0.05, size1: 0.03,
          life: 7, grav: 0.015, drag: 0.6, alpha: 0.45 });
      }
      if (pa.ember && this.r() < 0.5) {
        this.p.spawn({ x, y: gy + this.r() * 2, vx: (this.r() - 0.5) * 1.5, vy: 0.6 + this.r() * 1.6,
          type: PT.EMBER, col: [1.0, 0.45 + this.r() * 0.3, 0.12], size: 0.04 + this.r() * 0.04, size1: 0.01,
          life: 1.6 + this.r() * 2, grav: -0.03, drag: 0.5, alpha: 0.9, additive: true });
      }
      if (pa.pollen && this.r() < 0.6) {
        this.p.spawn({ x, y: gy + this.r() * 4, vx: (this.r() - 0.5) * 0.8, vy: (this.r() - 0.4) * 0.5,
          type: PT.GLOW, col: mixc(env.sunCol, [1, 0.95, 0.7], 0.5), size: 0.045, size1: 0.02,
          life: 3 + this.r() * 3, grav: -0.004, drag: 0.7, alpha: 0.35, additive: true });
      }
      if (pa.leaves && this.r() < 0.35) {
        this.p.spawn({ x, y: gy + 3 + this.r() * 5, vx: (this.r() - 0.5) * 2, vy: -0.5 - this.r(),
          type: PT.LEAF, col: mixc(biome.grass, [0.75, 0.55, 0.15], this.r() * 0.8),
          size: 0.10 + this.r() * 0.08, size1: 0.1, life: 5 + this.r() * 3, grav: 0.07, drag: 0.6,
          alpha: 0.9, spin: (this.r() - 0.5) * 6 });
      }
      if (pa.dust && this.r() < 0.5) {
        this.p.spawn({ x, y: gy + this.r() * 2.5, vx: env.wind * env.windGust * (1.5 + this.r()), vy: (this.r() - 0.3) * 0.6,
          type: PT.DUST, col: mixc(biome.soil, [0.75, 0.68, 0.52], 0.55), size: 0.5 + this.r() * 1.4, size1: 0.2,
          life: 2.6 + this.r() * 2, grav: 0.0, drag: 0.9, alpha: 0.055 });
      }
      if (pa.mist && this.r() < 0.6) {
        this.p.spawn({ x, y: gy + this.r() * 1.4, vx: env.wind * env.windGust * 0.5, vy: 0.05 + this.r() * 0.15,
          type: PT.SMOKE, col: mixc(env.groundHaze, [1, 1, 1], 0.3), size: 1.2 + this.r() * 2.6, size1: 0.6,
          life: 5 + this.r() * 4, grav: -0.002, drag: 0.95, alpha: 0.055 });
      }
      if (pa.spark && this.r() < 0.1) {
        this.p.spawn({ x, y: gy + 1 + this.r() * 3, vx: (this.r() - 0.5) * 3, vy: (this.r() - 0.5) * 2,
          type: PT.GLOW, col: [0.4, 0.8, 1.0], size: 0.05, size1: 0.01, life: 1 + this.r(), grav: 0, drag: 0.6,
          alpha: 0.5, additive: true });
      }
    }
  }

  // --- one-shot bursts -----------------------------------------------------
  burst(x, y, opts = {}) {
    const n = Math.floor((opts.count || 20) * this.quality);
    for (let i = 0; i < n; i++) {
      const a = (opts.a0 ?? 0) + this.r() * (opts.aSpan ?? TAU);
      const sp = (opts.speed || 4) * (0.3 + this.r());
      this.p.spawn({
        x: x + (this.r() - 0.5) * (opts.spread || 0.3),
        y: y + (this.r() - 0.5) * (opts.spread || 0.3),
        vx: Math.cos(a) * sp + (opts.vx || 0), vy: Math.sin(a) * sp + (opts.vy || 0),
        type: opts.type ?? PT.MUD, col: opts.col || [0.5, 0.4, 0.3],
        size: (opts.size || 0.15) * (0.5 + this.r()), size1: (opts.size1 ?? (opts.size || 0.15) * 0.3),
        life: (opts.life || 0.8) * (0.6 + this.r() * 0.8),
        grav: opts.grav ?? 1, drag: opts.drag ?? 0.4, alpha: opts.alpha ?? 1,
        collide: opts.collide ?? true, additive: opts.additive, spin: (this.r() - 0.5) * 12,
        stretch: opts.stretch || 0,
      });
    }
  }

  draw(view, env) {
    this.p.draw(view, env, false);
    this.p.draw(view, env, true);
  }
}
