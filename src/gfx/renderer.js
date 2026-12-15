// ---------------------------------------------------------------------------
// MUDRIDE — frame orchestrator
// ---------------------------------------------------------------------------
import { GL } from './gl.js';
import { Sky } from './sky.js';
import { TerrainRenderer } from './terrain_render.js';
import { ShapeBatch } from './shapes.js';
import { Post } from './post.js';
import { Water } from './water.js';
import { fsShader, FS_TRI_VS } from './gl.js';
import { clamp, clamp01, lerp, damp } from '../core/math.js';

export const QUALITY = {
  low: { scale: 0.7, bloomLevels: 3, rayQuality: 14, particles: 0.35, fringe: 0.6 },
  medium: { scale: 0.85, bloomLevels: 4, rayQuality: 22, particles: 0.7, fringe: 0.85 },
  high: { scale: 1.0, bloomLevels: 5, rayQuality: 32, particles: 1.0, fringe: 1.0 },
  ultra: { scale: 1.0, bloomLevels: 6, rayQuality: 46, particles: 1.5, fringe: 1.2 },
};

export class Renderer {
  constructor(canvas) {
    this.glc = new GL(canvas);
    this.canvas = canvas;
    this.sky = new Sky(this.glc);
    this.terrain = new TerrainRenderer(this.glc);
    this.batch = new ShapeBatch(this.glc);
    this.post = new Post(this.glc);
    this.water = new Water(this.glc);
    this.copyProg = this.glc.program(FS_TRI_VS, fsShader('uniform sampler2D uTex;\nvoid main(){ oCol = vec4(texture(uTex, vUV).rgb, 1.0); }'), 'copy');
    this.reflect = null;
    this.scene = null;
    this.view = new Float32Array(9);
    this.dpr = Math.min(devicePixelRatio || 1, 2);
    this.quality = 'high';
    this.q = QUALITY.high;
    this.flash = 0;
    this.desat = 0;
    this.renderScale = 1;
    this.frame = 0;
    this.lastW = 0; this.lastH = 0;
  }

  setQuality(name) {
    this.quality = name;
    this.q = QUALITY[name] || QUALITY.high;
  }

  resize(cssW, cssH) {
    const s = this.q.scale * this.dpr * this.renderScale;
    const w = Math.max(2, Math.round(cssW * s));
    const h = Math.max(2, Math.round(cssH * s));
    if (w === this.lastW && h === this.lastH) return;
    this.lastW = w; this.lastH = h;
    this.canvas.width = w; this.canvas.height = h;
    if (!this.scene) this.scene = this.glc.fbo(w, h, { hdr: true });
    else this.glc.resizeFBO(this.scene, w, h);
    const rw = Math.max(2, w >> 1), rh = Math.max(2, h >> 1);
    if (!this.reflect) this.reflect = this.glc.fbo(rw, rh, { hdr: true });
    else this.glc.resizeFBO(this.reflect, rw, rh);
    this.post.resize(w, h);
  }

  begin(cam) {
    cam.resize(this.canvas.width, this.canvas.height);
    cam.matrix(this.view);
    this.glc.drawCalls = 0;
    this.glc.bindFBO(this.scene);
  }

  drawSky(env, cam) { this.sky.draw(env, cam); }

  drawTerrain(terrain, cam, env, biome) {
    this.terrain.build(terrain, cam, biome);
    this.terrain.draw(this.view, env, biome);
  }

  flushShapes(env) { this.batch.flush(this.view, env); }

  drawWater(terrain, cam, env, biome) {
    if (!terrain.water.length) return;
    this.water.build(terrain, cam);
    if (this.water.count < 4) return;
    // snapshot the scene so the water can reflect and refract it
    this.glc.bindFBO(this.reflect);
    this.glc.blend('none');
    this.copyProg.use().tex('uTex', 0, this.scene.tex);
    this.glc.fsTri();
    this.glc.bindFBO(this.scene);
    this.water.draw(this.view, env, cam, this.reflect.tex, biome);
  }

  finish(env, cam, opts = {}) {
    const g = this.glc;
    const sunUV = (() => {
      // project the sun direction into screen UV for the godray origin
      const s = env.sunDir3;
      const aspect = cam.vw / cam.vh;
      const azim = Math.asin(clamp(s[0], -1, 1));
      const u = 0.5 + (azim / (0.42 * aspect)) * 0.5;
      const v = 0.5 + ((s[1] - 0.06) / 0.52) * 0.5;
      return [clamp(u, -0.6, 1.6), clamp(v, -0.6, 1.6)];
    })();

    const sunUp = clamp01(env.sunDir3[1] * 2.2);
    this.post.run(this.scene, {
      target: null,
      time: env.time,
      exposure: opts.exposure ?? 1.12,
      bloomThreshold: opts.bloomThreshold ?? 1.08,
      bloom: (opts.bloom ?? 0.24),
      bloomLevels: this.q.bloomLevels,
      rays: (opts.rays ?? 0.26) * sunUp * (1 - env.cloud * 0.55),
      rayQuality: this.q.rayQuality,
      sunUV,
      chroma: opts.chroma ?? 0.7,
      grain: opts.grain ?? 0.5,
      vignette: opts.vignette ?? 0.42,
      dirt: opts.dirt ?? 0.3,
      blurVec: opts.blurVec ?? [0, 0],
      blurAmt: opts.blurAmt ?? 0,
      saturation: opts.saturation ?? 1.38,
      contrast: opts.contrast ?? 1.10,
      lift: opts.lift ?? [0.006, 0.010, 0.022],
      gain: opts.gain ?? [1.02, 0.995, 0.97],
      rain: opts.rain ?? 0,
      flash: opts.flash ?? 0,
      desat: opts.desat ?? 0,
      speedLines: opts.speedLines ?? 0,
      speedOrigin: opts.speedOrigin ?? [0.5, 0.5],
      scanline: opts.scanline ?? 0,
    });
    this.frame++;
  }
}
