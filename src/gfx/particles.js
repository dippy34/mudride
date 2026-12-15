// ---------------------------------------------------------------------------
// MUDRIDE — particle engine
//
// One pooled CPU-simulated system drawn in a single instanced call. Each
// particle picks a shape in the fragment shader (blob, smoke, streak, drop,
// flake, shard) so mud, dust, spray, sparks, smoke, rain and snow all share
// the same pipeline.
// ---------------------------------------------------------------------------
import { GLSL_COMMON } from './gl.js';
import { clamp, clamp01, lerp, TAU } from '../core/math.js';

export const PT = {
  MUD: 0, SPRAY: 1, DUST: 2, SMOKE: 3, SPARK: 4, SPLASH: 5,
  SNOW: 6, RAIN: 7, LEAF: 8, EMBER: 9, SHARD: 10, RING: 11, GLOW: 12,
};

const PARTICLE_VS = /* glsl */`#version 300 es
precision highp float;
layout(location=0) in vec2 aCorner;
layout(location=1) in vec4 aPos;     // x, y, size, rot
layout(location=2) in vec4 aCol;     // rgb, alpha
layout(location=3) in vec4 aData;    // type, life01, seed, stretch
layout(location=4) in vec2 aVel;     // for streak orientation
uniform mat3 uView;
out vec2 vUV;
out vec4 vCol;
out vec4 vData;
void main(){
  vUV = aCorner;
  vCol = aCol;
  vData = aData;
  float s = aPos.z;
  vec2 c = aCorner - 0.5;
  float type = aData.x;
  vec2 local;
  if (type > 3.5 && type < 4.5 || type > 6.5 && type < 7.5){
    // sparks and rain stretch along velocity
    vec2 d = normalize(aVel + vec2(0.0, -0.001));
    vec2 p = vec2(-d.y, d.x);
    local = d * c.y * s * (1.0 + aData.w) + p * c.x * s * 0.30;
  } else {
    float ca = cos(aPos.w), sa = sin(aPos.w);
    local = vec2(c.x * ca - c.y * sa, c.x * sa + c.y * ca) * s;
    local.x *= 1.0 + aData.w * 0.6;
  }
  vec3 wp = uView * vec3(aPos.xy + local, 1.0);
  gl_Position = vec4(wp.xy, 0.0, 1.0);
}`;

const PARTICLE_FS = /* glsl */`#version 300 es
precision highp float;
${GLSL_COMMON}
in vec2 vUV;
in vec4 vCol;
in vec4 vData;
uniform vec3 uSunDir;
uniform vec3 uSunCol;
uniform vec3 uSkyCol;
out vec4 oCol;

void main(){
  vec2 p = vUV - 0.5;
  float r = length(p) * 2.0;
  int t = int(vData.x + 0.5);
  float life = vData.y;
  float seed = vData.z;
  float a = 0.0;
  vec3 c = vCol.rgb;

  if (t == 0 || t == 10){                 // mud blob / shard: lumpy edge
    float ang = atan(p.y, p.x);
    float wob = 0.78 + 0.34 * vnoise(vec2(ang * 1.7 + seed * 10.0, seed * 3.0) * 2.0);
    a = sat((wob - r) * 5.0);
    // a little shading so clumps read as 3d
    float sh = sat(dot(normalize(vec3(p, 0.6)), normalize(vec3(uSunDir.xy, 0.7))));
    c *= 0.55 + sh * 0.85;
  } else if (t == 1 || t == 5){           // spray / splash droplet cluster
    float wob = 0.72 + 0.3 * vnoise(vec2(atan(p.y,p.x) * 2.4 + seed * 7.0, seed) * 3.0);
    a = sat((wob - r) * 7.0) * 0.85;
    c += uSkyCol * 0.5 * (1.0 - r);
  } else if (t == 2 || t == 3){           // dust / smoke: soft puffs with inner noise
    float n = fbm(p * 3.4 + seed * 17.0, 3);
    float edge = 0.92 - n * 0.45;
    // The old ramp gave the puff a near-hard disc edge, so drifting dust read
    // as pale blobs pasted over the trees behind it. A gentler ramp with a
    // gaussian on top keeps the shape and loses the cut-out.
    a = sat((edge - r) * 1.5) * exp(-r * r * 1.6) * 0.62;
    c *= 0.72 + n * 0.6;
  } else if (t == 4 || t == 9){           // spark / ember
    a = sat(1.0 - r) ;
    a *= a;
    c *= 1.0 + (1.0 - life) * 2.0;
  } else if (t == 6){                     // snowflake
    float ang = atan(p.y, p.x);
    float arms = abs(cos(ang * 3.0 + seed * 6.0));
    a = sat((0.85 - r + arms * 0.15) * 4.0) * 0.9;
  } else if (t == 7){                     // rain drop
    a = sat(1.0 - abs(p.x) * 5.0) * sat(1.0 - abs(p.y) * 2.1);
    c += uSkyCol * 0.6;
  } else if (t == 8){                     // leaf
    vec2 q = p * vec2(1.0, 2.2);
    a = sat((0.5 - length(q)) * 8.0);
    c *= 0.7 + 0.5 * sat(p.y + 0.5);
  } else if (t == 11){                    // shock ring
    float w = 0.12 + life * 0.2;
    a = sat(1.0 - abs(r - (0.4 + life * 0.6)) / w) * 0.8;
  } else {                                // glow
    a = exp(-r * r * 3.2);
    c *= 1.6;
  }

  a *= vCol.a;
  if (a < 0.004) discard;
  oCol = vec4(c * a, a);
}`;

const MAX = 6000;

export class Particles {
  constructor(glc) {
    this.glc = glc;
    const gl = glc.gl;
    this.prog = glc.program(PARTICLE_VS, PARTICLE_FS, 'particles');
    this.n = 0;
    this.cap = MAX;
    // SoA pools
    this.x = new Float32Array(MAX); this.y = new Float32Array(MAX);
    this.vx = new Float32Array(MAX); this.vy = new Float32Array(MAX);
    this.life = new Float32Array(MAX); this.maxLife = new Float32Array(MAX);
    this.size = new Float32Array(MAX); this.size1 = new Float32Array(MAX);
    this.rot = new Float32Array(MAX); this.spin = new Float32Array(MAX);
    this.type = new Uint8Array(MAX);
    this.r = new Float32Array(MAX); this.g = new Float32Array(MAX); this.b = new Float32Array(MAX);
    this.a0 = new Float32Array(MAX);
    this.grav = new Float32Array(MAX); this.drag = new Float32Array(MAX);
    this.flags = new Uint8Array(MAX);   // 1 = collide, 2 = additive, 4 = stick
    this.seed = new Float32Array(MAX);
    this.stretch = new Float32Array(MAX);

    // instance buffers
    this.iPos = new Float32Array(MAX * 4);
    this.iCol = new Float32Array(MAX * 4);
    this.iData = new Float32Array(MAX * 4);
    this.iVel = new Float32Array(MAX * 2);

    const corners = new Float32Array([0, 0, 1, 0, 1, 1, 0, 0, 1, 1, 0, 1]);
    this.bCorner = glc.buffer(corners, gl.STATIC_DRAW);
    this.bPos = glc.buffer(null, gl.DYNAMIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.bPos); gl.bufferData(gl.ARRAY_BUFFER, MAX * 16, gl.DYNAMIC_DRAW);
    this.bCol = glc.buffer(null, gl.DYNAMIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.bCol); gl.bufferData(gl.ARRAY_BUFFER, MAX * 16, gl.DYNAMIC_DRAW);
    this.bData = glc.buffer(null, gl.DYNAMIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.bData); gl.bufferData(gl.ARRAY_BUFFER, MAX * 16, gl.DYNAMIC_DRAW);
    this.bVel = glc.buffer(null, gl.DYNAMIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.bVel); gl.bufferData(gl.ARRAY_BUFFER, MAX * 8, gl.DYNAMIC_DRAW);

    this.vao = glc.vao([
      { loc: 0, buffer: this.bCorner, size: 2 },
      { loc: 1, buffer: this.bPos, size: 4, divisor: 1 },
      { loc: 2, buffer: this.bCol, size: 4, divisor: 1 },
      { loc: 3, buffer: this.bData, size: 4, divisor: 1 },
      { loc: 4, buffer: this.bVel, size: 2, divisor: 1 },
    ], null);
    this.budget = 1;
  }

  clear() { this.n = 0; }

  spawn(o) {
    if (this.n >= this.cap) {
      // replace the oldest cheap particle rather than dropping the new one
      return -1;
    }
    const i = this.n++;
    this.x[i] = o.x; this.y[i] = o.y;
    this.vx[i] = o.vx || 0; this.vy[i] = o.vy || 0;
    this.maxLife[i] = o.life || 1; this.life[i] = o.life || 1;
    this.size[i] = o.size || 0.1; this.size1[i] = o.size1 !== undefined ? o.size1 : this.size[i] * 0.6;
    this.rot[i] = o.rot || Math.random() * TAU; this.spin[i] = o.spin || 0;
    this.type[i] = o.type || 0;
    const c = o.col || [1, 1, 1];
    this.r[i] = c[0]; this.g[i] = c[1]; this.b[i] = c[2];
    this.a0[i] = o.alpha !== undefined ? o.alpha : 1;
    this.grav[i] = o.grav !== undefined ? o.grav : 1;
    this.drag[i] = o.drag !== undefined ? o.drag : 0.6;
    this.flags[i] = (o.collide ? 1 : 0) | (o.additive ? 2 : 0) | (o.stick ? 4 : 0);
    this.seed[i] = Math.random();
    this.stretch[i] = o.stretch || 0;
    return i;
  }

  update(dt, terrain, env) {
    const g = -9.81;
    let n = this.n;
    const wind = (env.wind || 1) * env.windGust * 1.6;
    for (let i = 0; i < n; i++) {
      this.life[i] -= dt;
      if (this.life[i] <= 0) {
        // swap-remove
        n--;
        if (i !== n) this.copy(n, i);
        i--;
        continue;
      }
      const d = Math.pow(1 - clamp01(this.drag[i]), dt * 6);
      this.vx[i] *= d; this.vy[i] *= d;
      this.vy[i] += g * this.grav[i] * dt;
      const t = this.type[i];
      if (t === PT.SMOKE || t === PT.DUST) this.vx[i] += wind * dt * 0.8;
      if (t === PT.SNOW || t === PT.LEAF) {
        this.vx[i] += (wind * 0.6 + Math.sin(this.life[i] * 3 + this.seed[i] * 20) * 1.1) * dt;
        this.rot[i] += Math.sin(this.life[i] * 4 + this.seed[i] * 10) * dt * 2;
      }
      this.x[i] += this.vx[i] * dt;
      this.y[i] += this.vy[i] * dt;
      this.rot[i] += this.spin[i] * dt;
      if (this.flags[i] & 1 && terrain) {
        const h = terrain.heightAt(this.x[i]);
        if (this.y[i] < h) {
          if (this.flags[i] & 4) {
            // stick: settle on the surface
            this.y[i] = h; this.vx[i] *= 0.1; this.vy[i] = 0; this.grav[i] = 0;
            this.life[i] = Math.min(this.life[i], 0.6);
          } else {
            const nrm = terrain.normalAt(this.x[i]);
            const vn = this.vx[i] * nrm[0] + this.vy[i] * nrm[1];
            this.y[i] = h + 0.01;
            this.vx[i] -= nrm[0] * vn * 1.35;
            this.vy[i] -= nrm[1] * vn * 1.35;
            this.vx[i] *= 0.52; this.vy[i] *= 0.52;
            this.life[i] *= 0.62;
          }
        }
      }
    }
    this.n = n;
  }

  copy(from, to) {
    this.x[to] = this.x[from]; this.y[to] = this.y[from];
    this.vx[to] = this.vx[from]; this.vy[to] = this.vy[from];
    this.life[to] = this.life[from]; this.maxLife[to] = this.maxLife[from];
    this.size[to] = this.size[from]; this.size1[to] = this.size1[from];
    this.rot[to] = this.rot[from]; this.spin[to] = this.spin[from];
    this.type[to] = this.type[from];
    this.r[to] = this.r[from]; this.g[to] = this.g[from]; this.b[to] = this.b[from];
    this.a0[to] = this.a0[from];
    this.grav[to] = this.grav[from]; this.drag[to] = this.drag[from];
    this.flags[to] = this.flags[from]; this.seed[to] = this.seed[from];
    this.stretch[to] = this.stretch[from];
  }

  draw(view, env, additive) {
    if (this.n === 0) return;
    const want = additive ? 2 : 0;
    let k = 0;
    for (let i = 0; i < this.n; i++) {
      if ((this.flags[i] & 2) !== want) continue;
      const lifeT = clamp01(this.life[i] / this.maxLife[i]);
      const sz = lerp(this.size1[i], this.size[i], lifeT);
      let alpha = this.a0[i];
      // fade in quickly, out slowly
      alpha *= clamp01((1 - lifeT) * 7) * (lifeT < 0.3 ? lifeT / 0.3 : 1);
      const o4 = k * 4;
      this.iPos[o4] = this.x[i]; this.iPos[o4 + 1] = this.y[i];
      this.iPos[o4 + 2] = sz; this.iPos[o4 + 3] = this.rot[i];
      this.iCol[o4] = this.r[i]; this.iCol[o4 + 1] = this.g[i]; this.iCol[o4 + 2] = this.b[i];
      this.iCol[o4 + 3] = alpha;
      this.iData[o4] = this.type[i]; this.iData[o4 + 1] = lifeT;
      this.iData[o4 + 2] = this.seed[i]; this.iData[o4 + 3] = this.stretch[i];
      this.iVel[k * 2] = this.vx[i]; this.iVel[k * 2 + 1] = this.vy[i];
      k++;
    }
    if (k === 0) return;
    const gl = this.glc.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.bPos); gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.iPos, 0, k * 4);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.bCol); gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.iCol, 0, k * 4);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.bData); gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.iData, 0, k * 4);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.bVel); gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.iVel, 0, k * 2);
    const p = this.prog.use();
    p.set('uView', view);
    p.set('uSunDir', env.sunDir);
    p.set('uSunCol', env.sunCol);
    p.set('uSkyCol', env.skyCol);
    this.glc.blend(additive ? 'addpremul' : 'premul');
    this.glc.bindVAO(this.vao);
    gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, k);
    this.glc.drawCalls++;
  }
}
