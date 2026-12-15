// ---------------------------------------------------------------------------
// MUDRIDE — water
//
// Water bodies are drawn as displaced quads that sample a copy of the scene
// for reflection and refraction, with fresnel mixing, depth tinting, animated
// wave normals, shoreline foam and a sun glitter term.
// ---------------------------------------------------------------------------
import { GLSL_COMMON } from './gl.js';
import { clamp, clamp01 } from '../core/math.js';

const WATER_VS = /* glsl */`#version 300 es
precision highp float;
layout(location=0) in vec2 aPos;
layout(location=1) in vec4 aInfo;   // x: surfaceY, y: depth01, z: shoreDist, w: flow
uniform mat3 uView;
out vec2 vPos;
out vec4 vInfo;
out vec2 vScreen;
void main(){
  vPos = aPos; vInfo = aInfo;
  vec3 p = uView * vec3(aPos, 1.0);
  vScreen = p.xy * 0.5 + 0.5;
  gl_Position = vec4(p.xy, 0.0, 1.0);
}`;

const WATER_FS = /* glsl */`#version 300 es
precision highp float;
${GLSL_COMMON}
in vec2 vPos;
in vec4 vInfo;
in vec2 vScreen;
uniform sampler2D uScene;
uniform vec3 uSunDir;
uniform vec3 uSunCol;
uniform vec3 uSkyCol;
uniform vec3 uDeep;
uniform vec3 uShallow;
uniform float uTime;
uniform float uScale;      // world units per screen unit, for reflection offset
uniform vec2  uRes;
uniform float uMurk;
uniform float uFlow;
out vec4 oCol;

void main(){
  float surfY = vInfo.x;
  float below = surfY - vPos.y;         // >0 under the surface
  float shore = vInfo.z;

  // --- wave field ----------------------------------------------------------
  float w = 0.0;
  w += sin(vPos.x * 2.3 - uTime * 1.7) * 0.5;
  w += sin(vPos.x * 5.1 + uTime * 2.3) * 0.26;
  w += sin(vPos.x * 11.0 - uTime * 3.1) * 0.12;
  w += (fbm(vec2(vPos.x * 3.0 + uTime * 0.6, uTime * 0.35), 3) - 0.5) * 0.7;
  float slope = cos(vPos.x * 2.3 - uTime * 1.7) * 2.3 * 0.5
              + cos(vPos.x * 5.1 + uTime * 2.3) * 5.1 * 0.26
              + cos(vPos.x * 11.0 - uTime * 3.1) * 11.0 * 0.12;
  vec2 N = normalize(vec2(-slope * 0.018, 1.0));

  // --- reflection ----------------------------------------------------------
  // mirror the pixel about the water line, in screen space
  float lineY = vScreen.y + below * uScale;      // screen y of the surface
  vec2 ruv = vec2(vScreen.x + N.x * 0.045, lineY + (lineY - vScreen.y));
  ruv += N * 0.012 * sat(below * 2.0);
  vec3 refl = texture(uScene, clamp(ruv, vec2(0.001), vec2(0.999))).rgb;

  // --- refraction ----------------------------------------------------------
  vec2 tuv = vScreen + N.yx * 0.018 * sat(below) * (0.4 + 0.6 * sin(vPos.x * 6.0 + uTime * 2.0));
  vec3 refr = texture(uScene, clamp(tuv, vec2(0.001), vec2(0.999))).rgb;

  // --- depth tint ----------------------------------------------------------
  float d = sat(below / 1.1);
  vec3 water = mix(uShallow, uDeep, d);
  refr = mix(refr * mix(vec3(1.0), water * 1.6, sat(d * 1.4 + uMurk * 0.6)), water, sat(d * 0.75 + uMurk * 0.5));

  // --- fresnel -------------------------------------------------------------
  float fres = pow(1.0 - sat(0.22 + below * 0.5), 3.0);
  fres = clamp(fres, 0.08, 0.92);
  vec3 col = mix(refr, refl * 0.92 + uSkyCol * 0.08, fres);

  // --- sun glitter ---------------------------------------------------------
  vec3 L = normalize(vec3(uSunDir.xy, max(uSunDir.z, 0.15)));
  vec3 Nn = normalize(vec3(N.x * 2.4, 0.0, N.y));
  float glint = pow(sat(dot(reflect(vec3(0.0,0.0,-1.0), Nn), L)), 60.0);
  float sparkle = pow(sat(vnoise(vec2(vPos.x * 28.0, uTime * 3.0)) * 1.5 - 0.42), 3.0);
  col += uSunCol * (glint * 1.6 + sparkle * 0.55 * sat(1.0 - below * 3.0));

  // --- surface line + foam -------------------------------------------------
  float surfBand = sat(1.0 - abs(below - w * 0.02) * 70.0);
  col += uSkyCol * surfBand * 0.35;

  float foamN = fbm(vec2(vPos.x * 9.0 - uTime * 0.8, uTime * 0.5), 3);
  float foam = sat((1.0 - shore * 3.2) * (0.4 + foamN));
  foam *= sat(1.0 - below * 4.0);
  col = mix(col, vec3(0.92, 0.95, 0.97) * (0.6 + uSunCol * 0.5), foam * 0.75);

  float alpha = sat(0.55 + d * 0.65 + fres * 0.3);
  if (below < 0.0) { alpha = sat(1.0 + below * 60.0) * 0.9; }
  oCol = vec4(col * alpha, alpha);
}`;

export class Water {
  constructor(glc, maxVerts = 4096) {
    this.glc = glc;
    const gl = glc.gl;
    this.prog = glc.program(WATER_VS, WATER_FS, 'water');
    this.max = maxVerts;
    this.pos = new Float32Array(maxVerts * 2);
    this.info = new Float32Array(maxVerts * 4);
    this.bPos = glc.buffer(null, gl.DYNAMIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.bPos); gl.bufferData(gl.ARRAY_BUFFER, maxVerts * 8, gl.DYNAMIC_DRAW);
    this.bInfo = glc.buffer(null, gl.DYNAMIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.bInfo); gl.bufferData(gl.ARRAY_BUFFER, maxVerts * 16, gl.DYNAMIC_DRAW);
    this.vao = glc.vao([
      { loc: 0, buffer: this.bPos, size: 2 },
      { loc: 1, buffer: this.bInfo, size: 4 },
    ], null);
    this.count = 0;
  }

  build(terrain, cam) {
    let k = 0;
    const L = cam.left - 2, R = cam.right + 2;
    const bottom = cam.bottom - 1;
    for (const w of terrain.water) {
      if (w.x1 < L || w.x0 > R) continue;
      const x0 = Math.max(w.x0, L), x1 = Math.min(w.x1, R);
      const steps = Math.max(8, Math.min(180, Math.ceil((x1 - x0) * 5)));
      for (let i = 0; i <= steps; i++) {
        if (k + 2 >= this.max) break;
        const x = x0 + ((x1 - x0) * i) / steps;
        const bed = terrain.heightAt(x);
        const top = w.level;
        if (bed >= top - 0.01) {
          // no water here: emit a degenerate pair at the bed
          this.push(k++, x, top, top, 0, 1, w.flow || 0);
          this.push(k++, x, top, top, 0, 1, w.flow || 0);
          continue;
        }
        const shoreDist = Math.min(x - w.x0, w.x1 - x);
        const depth01 = clamp01((top - bed) / 1.5);
        this.push(k++, x, top, top, depth01, shoreDist, w.flow || 0);
        this.push(k++, x, Math.max(bed, bottom), top, depth01, shoreDist, w.flow || 0);
      }
      // degenerate pair to break the strip between bodies
      if (k + 2 < this.max) {
        const lx = Math.min(w.x1, R);
        this.push(k++, lx, w.level, w.level, 0, 0, 0);
        this.push(k++, lx, w.level, w.level, 0, 0, 0);
      }
    }
    this.count = k;
  }

  push(k, x, y, surfY, depth, shore, flow) {
    this.pos[k * 2] = x; this.pos[k * 2 + 1] = y;
    this.info[k * 4] = surfY; this.info[k * 4 + 1] = depth;
    this.info[k * 4 + 2] = shore; this.info[k * 4 + 3] = flow;
  }

  draw(view, env, cam, sceneTex, biome) {
    if (this.count < 4) return;
    const gl = this.glc.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.bPos); gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.pos, 0, this.count * 2);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.bInfo); gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.info, 0, this.count * 4);
    const p = this.prog.use();
    p.set('uView', view);
    p.tex('uScene', 0, sceneTex);
    p.set('uSunDir', env.sunDir);
    p.set('uSunCol', env.sunCol);
    p.set('uSkyCol', env.skyCol);
    p.set('uDeep', biome.waterDeep || [0.04, 0.10, 0.12]);
    p.set('uShallow', biome.waterShallow || [0.16, 0.30, 0.30]);
    p.set('uTime', env.time);
    p.set('uScale', (cam.scale * (cam.vh / 1080)) / (cam.vh * 0.5) * 0.5);
    p.set('uRes', [cam.vw, cam.vh]);
    p.set('uMurk', biome.waterMurk ?? 0.4);
    p.set('uFlow', 1);
    this.glc.blend('premul');
    this.glc.bindVAO(this.vao);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, this.count);
    this.glc.drawCalls++;
  }
}
