// ---------------------------------------------------------------------------
// MUDRIDE — immediate-mode 2D shape batcher
//
// Geometry is tessellated on the CPU into one dynamic buffer and drawn in a
// single call. Each vertex carries a colour, a fake 2-D normal (for cylindrical
// metal/rubber shading) and a material id, so the fragment shader can light
// tubes, rubber, paint, glass and emissive parts convincingly.
// ---------------------------------------------------------------------------
import { GLSL_COMMON } from './gl.js';
import { clamp01, TAU } from '../core/math.js';

export const MATL = {
  FLAT: 0, PAINT: 1, METAL: 2, RUBBER: 3, PLASTIC: 4, GLASS: 5, EMISSIVE: 6, CLOTH: 7, CHROME: 8, MUD: 9,
};

const MESH_VS = /* glsl */`#version 300 es
precision highp float;
layout(location=0) in vec2 aPos;
layout(location=1) in vec4 aCol;
layout(location=2) in vec4 aNrm;   // xy = fake normal, z = material, w = aux (wetness / glow)
uniform mat3 uView;
out vec4 vCol;
out vec4 vNrm;
out vec2 vWorld;
void main(){
  vCol = aCol;
  vNrm = aNrm;
  vWorld = aPos;
  vec3 p = uView * vec3(aPos, 1.0);
  gl_Position = vec4(p.xy, 0.0, 1.0);
}`;

const MESH_FS = /* glsl */`#version 300 es
precision highp float;
${GLSL_COMMON}
in vec4 vCol;
in vec4 vNrm;
in vec2 vWorld;
uniform vec3 uSunDir;      // xy direction, z = up-ness
uniform vec3 uSunCol;
uniform vec3 uSkyCol;
uniform vec3 uGroundCol;
uniform float uTime;
uniform float uMud;        // global mud caking 0..1
uniform vec3 uMudCol;
uniform vec3 uTint;
uniform vec3 uHaze;
uniform float uFade;
out vec4 oCol;

void main(){
  vec3 base = vCol.rgb;
  float mat = vNrm.z;
  float aux = vNrm.w;
  vec2 n2 = vNrm.xy;
  float nl = length(n2);
  vec3 N = nl > 0.001 ? vec3(n2 / max(nl,0.001) * min(nl,1.0), sqrt(max(0.0, 1.0 - min(nl*nl,1.0)))) : vec3(0.0,0.0,1.0);

  vec3 L = normalize(vec3(uSunDir.xy, max(uSunDir.z, 0.15)));
  float ndl = dot(N, L);
  float wrap = (ndl * 0.5 + 0.5);

  // hemisphere ambient
  float up = N.y * 0.5 + 0.5;
  vec3 amb = mix(uGroundCol, uSkyCol, up);

  vec3 col = base;
  float spec = 0.0;
  float rough = 0.6;

  if (mat < 0.5) {            // FLAT
    col = base * (amb * 0.55 + uSunCol * max(ndl,0.0) * 0.55 + 0.25);
  } else if (mat < 1.5) {     // PAINT
    rough = 0.22;
    vec3 H = normalize(L + vec3(0,0,1));
    spec = pow(max(dot(N,H),0.0), 34.0) * 0.85;
    float fres = pow(1.0 - max(N.z,0.0), 3.0) * 0.5;
    col = base * (amb * 0.5 + uSunCol * max(ndl,0.0) * 0.75 + 0.12) + uSunCol * spec + uSkyCol * fres * 0.6;
  } else if (mat < 2.5) {     // METAL
    vec3 H = normalize(L + vec3(0,0,1));
    spec = pow(max(dot(N,H),0.0), 60.0);
    float aniso = pow(sat(1.0 - abs(N.x)), 6.0);
    col = base * (amb * 0.35 + uSunCol * (max(ndl,0.0)*0.5 + wrap*0.3));
    col += uSunCol * spec * 1.9 + uSkyCol * aniso * 0.35;
  } else if (mat < 3.5) {     // RUBBER
    col = base * (amb * 0.42 + uSunCol * max(ndl,0.0) * 0.35 + 0.06);
    vec3 H = normalize(L + vec3(0,0,1));
    col += uSunCol * pow(max(dot(N,H),0.0), 14.0) * 0.14;
  } else if (mat < 4.5) {     // PLASTIC
    vec3 H = normalize(L + vec3(0,0,1));
    spec = pow(max(dot(N,H),0.0), 22.0) * 0.5;
    col = base * (amb * 0.55 + uSunCol * max(ndl,0.0) * 0.6 + 0.14) + uSunCol * spec;
  } else if (mat < 5.5) {     // GLASS
    float fres = pow(1.0 - max(N.z,0.0), 2.0);
    col = mix(base, uSkyCol, 0.35 + fres * 0.5);
    vec3 H = normalize(L + vec3(0,0,1));
    col += uSunCol * pow(max(dot(N,H),0.0), 90.0) * 2.2;
  } else if (mat < 6.5) {     // EMISSIVE
    col = base * (1.6 + aux * 3.0);
  } else if (mat < 7.5) {     // CLOTH
    float sheen = pow(1.0 - max(N.z,0.0), 2.5) * 0.4;
    col = base * (amb * 0.6 + uSunCol * wrap * 0.62 + 0.1) + uSkyCol * sheen * 0.5;
  } else if (mat < 8.5) {     // CHROME
    vec2 r = reflect(vec3(0,0,-1.0), N).xy;
    vec3 env = mix(uGroundCol, uSkyCol, sat(r.y*0.5+0.5));
    env += uSunCol * pow(sat(dot(normalize(vec3(r, 0.6)), L)), 50.0) * 3.0;
    col = mix(base * 0.3, env, 0.82);
  } else {                    // MUD
    col = base * (amb * 0.4 + uSunCol * max(ndl,0.0) * 0.5 + 0.1);
    vec3 H = normalize(L + vec3(0,0,1));
    col += uSunCol * pow(max(dot(N,H),0.0), 40.0) * aux * 1.4;
  }

  // caked mud overlay driven by a world-space noise so it looks sprayed on
  if (uMud > 0.01 && mat < 8.6) {
    float m = fbm(vWorld * 7.0, 3);
    float cover = sat((uMud * 1.35 - 0.12) * 1.4);
    float mask = sat((m - (1.0 - cover)) * 6.0);
    // mud sticks to lower surfaces more
    mask *= sat(0.35 + (0.5 - N.y * 0.5) * 1.3);
    vec3 mc = uMudCol * (0.75 + m * 0.5);
    col = mix(col, mc * (amb * 0.5 + uSunCol * max(ndl,0.0)*0.5 + 0.12), mask * 0.92);
  }

  col *= uTint;
  col = mix(col, uHaze, uFade);
  oCol = vec4(col, vCol.a);
}`;

export class ShapeBatch {
  constructor(glc, maxVerts = 262144) {
    this.glc = glc;
    const gl = glc.gl;
    this.prog = glc.program(MESH_VS, MESH_FS, 'shapes');
    this.max = maxVerts;
    this.pos = new Float32Array(maxVerts * 2);
    this.col = new Float32Array(maxVerts * 4);
    this.nrm = new Float32Array(maxVerts * 4);
    this.n = 0;
    this.bPos = glc.buffer(null, gl.DYNAMIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.bPos);
    gl.bufferData(gl.ARRAY_BUFFER, maxVerts * 8, gl.DYNAMIC_DRAW);
    this.bCol = glc.buffer(null, gl.DYNAMIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.bCol);
    gl.bufferData(gl.ARRAY_BUFFER, maxVerts * 16, gl.DYNAMIC_DRAW);
    this.bNrm = glc.buffer(null, gl.DYNAMIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.bNrm);
    gl.bufferData(gl.ARRAY_BUFFER, maxVerts * 16, gl.DYNAMIC_DRAW);
    this.vao = glc.vao([
      { loc: 0, buffer: this.bPos, size: 2 },
      { loc: 1, buffer: this.bCol, size: 4 },
      { loc: 2, buffer: this.bNrm, size: 4 },
    ], null);
    // current transform stack
    this.tx = 0; this.ty = 0; this.ca = 1; this.sa = 0; this.sc = 1;
    this.stack = [];
    this.mud = 0;
    this.mudCol = [0.22, 0.15, 0.10];
    this.tint = [1, 1, 1];
    this.haze = [0.5, 0.55, 0.6];
    this.fade = 0;
  }

  // --- transform ----------------------------------------------------------
  push() { this.stack.push([this.tx, this.ty, this.ca, this.sa, this.sc]); }
  pop() { const s = this.stack.pop(); if (s) { this.tx = s[0]; this.ty = s[1]; this.ca = s[2]; this.sa = s[3]; this.sc = s[4]; } }
  identity() { this.tx = 0; this.ty = 0; this.ca = 1; this.sa = 0; this.sc = 1; }
  setTransform(x, y, a, s = 1) {
    this.tx = x; this.ty = y; this.ca = Math.cos(a) * s; this.sa = Math.sin(a) * s; this.sc = s;
  }
  translate(x, y) {
    this.tx += x * this.ca - y * this.sa;
    this.ty += x * this.sa + y * this.ca;
  }
  rotate(a) {
    const c = Math.cos(a), s = Math.sin(a);
    const nc = this.ca * c - this.sa * s;
    const ns = this.ca * s + this.sa * c;
    this.ca = nc; this.sa = ns;
  }
  scale(k) { this.ca *= k; this.sa *= k; this.sc *= k; }
  xf(x, y) { return [this.tx + x * this.ca - y * this.sa, this.ty + x * this.sa + y * this.ca]; }
  xfDir(x, y) { const l = Math.hypot(this.ca, this.sa) || 1; return [(x * this.ca - y * this.sa) / l, (x * this.sa + y * this.ca) / l]; }

  // --- primitives ---------------------------------------------------------
  vert(x, y, c, nx, ny, mat, aux) {
    if (this.n >= this.max) return;
    const i = this.n++;
    const wx = this.tx + x * this.ca - y * this.sa;
    const wy = this.ty + x * this.sa + y * this.ca;
    this.pos[i * 2] = wx; this.pos[i * 2 + 1] = wy;
    this.col[i * 4] = c[0]; this.col[i * 4 + 1] = c[1]; this.col[i * 4 + 2] = c[2];
    this.col[i * 4 + 3] = c.length > 3 ? c[3] : 1;
    const l = Math.hypot(this.ca, this.sa) || 1;
    this.nrm[i * 4] = (nx * this.ca - ny * this.sa) / l;
    this.nrm[i * 4 + 1] = (nx * this.sa + ny * this.ca) / l;
    this.nrm[i * 4 + 2] = mat;
    this.nrm[i * 4 + 3] = aux;
  }

  tri(ax, ay, bx, by, cx, cy, col, o = {}) {
    const mat = o.mat ?? 0, aux = o.aux ?? 0;
    const n = o.n || [0, 0];
    this.vert(ax, ay, o.ca || col, n[0], n[1], mat, aux);
    this.vert(bx, by, o.cb || col, n[0], n[1], mat, aux);
    this.vert(cx, cy, o.cc || col, n[0], n[1], mat, aux);
  }

  quad(ax, ay, bx, by, cx, cy, dx, dy, col, o = {}) {
    this.tri(ax, ay, bx, by, cx, cy, col, o);
    this.tri(ax, ay, cx, cy, dx, dy, col, { ...o, cb: o.cc, cc: o.cd });
  }

  // disc with cylindrical normals (reads as a sphere/roller)
  circle(x, y, r, col, o = {}) {
    const seg = o.seg || Math.max(10, Math.min(64, Math.ceil(r * 90)));
    const mat = o.mat ?? 0, aux = o.aux ?? 0;
    const inner = o.inner ?? 0;
    const bulge = o.bulge ?? 1;
    const a0 = o.a0 ?? 0, a1 = o.a1 ?? TAU;
    const edgeCol = o.edge || col;
    for (let i = 0; i < seg; i++) {
      const t0 = a0 + (a1 - a0) * (i / seg);
      const t1 = a0 + (a1 - a0) * ((i + 1) / seg);
      const c0 = Math.cos(t0), s0 = Math.sin(t0);
      const c1 = Math.cos(t1), s1 = Math.sin(t1);
      if (inner > 0) {
        this.vert(x + c0 * inner, y + s0 * inner, col, c0 * bulge * 0.3, s0 * bulge * 0.3, mat, aux);
        this.vert(x + c0 * r, y + s0 * r, edgeCol, c0 * bulge, s0 * bulge, mat, aux);
        this.vert(x + c1 * r, y + s1 * r, edgeCol, c1 * bulge, s1 * bulge, mat, aux);
        this.vert(x + c0 * inner, y + s0 * inner, col, c0 * bulge * 0.3, s0 * bulge * 0.3, mat, aux);
        this.vert(x + c1 * r, y + s1 * r, edgeCol, c1 * bulge, s1 * bulge, mat, aux);
        this.vert(x + c1 * inner, y + s1 * inner, col, c1 * bulge * 0.3, s1 * bulge * 0.3, mat, aux);
      } else {
        this.vert(x, y, col, 0, 0, mat, aux);
        this.vert(x + c0 * r, y + s0 * r, edgeCol, c0 * bulge, s0 * bulge, mat, aux);
        this.vert(x + c1 * r, y + s1 * r, edgeCol, c1 * bulge, s1 * bulge, mat, aux);
      }
    }
  }

  // thick line with round caps; normals bulge across the width (a tube)
  capsule(x0, y0, x1, y1, r, col, o = {}) {
    const dx = x1 - x0, dy = y1 - y0;
    const l = Math.hypot(dx, dy) || 1;
    const ux = dx / l, uy = dy / l;
    const px = -uy, py = ux;
    const mat = o.mat ?? 0, aux = o.aux ?? 0;
    const bulge = o.bulge ?? 1;
    const edge = o.edge || col;
    const steps = o.steps || 3;
    // taper narrows the far end: blades of grass, branches, antennae
    const r0 = r, r1 = r * (o.taper ?? 1);
    // body as strips across the width for a gradient tube look
    for (let i = 0; i < steps; i++) {
      const t0 = (i / steps) * 2 - 1, t1 = ((i + 1) / steps) * 2 - 1;
      const c0 = o.grad ? lerpCol(col, edge, Math.abs(t0)) : col;
      const c1 = o.grad ? lerpCol(col, edge, Math.abs(t1)) : col;
      this.vert(x0 + px * r0 * t0, y0 + py * r0 * t0, c0, px * t0 * bulge, py * t0 * bulge, mat, aux);
      this.vert(x1 + px * r1 * t0, y1 + py * r1 * t0, c0, px * t0 * bulge, py * t0 * bulge, mat, aux);
      this.vert(x1 + px * r1 * t1, y1 + py * r1 * t1, c1, px * t1 * bulge, py * t1 * bulge, mat, aux);
      this.vert(x0 + px * r0 * t0, y0 + py * r0 * t0, c0, px * t0 * bulge, py * t0 * bulge, mat, aux);
      this.vert(x1 + px * r1 * t1, y1 + py * r1 * t1, c1, px * t1 * bulge, py * t1 * bulge, mat, aux);
      this.vert(x0 + px * r0 * t1, y0 + py * r0 * t1, c1, px * t1 * bulge, py * t1 * bulge, mat, aux);
    }
    if (o.caps !== false) {
      const a = Math.atan2(uy, ux);
      this.circle(x0, y0, r, col, { ...o, a0: a + Math.PI * 0.5, a1: a + Math.PI * 1.5, seg: 8 });
      this.circle(x1, y1, r1, col, { ...o, a0: a - Math.PI * 0.5, a1: a + Math.PI * 0.5, seg: 8 });
    }
  }

  // polyline tube (frame members, cables, spokes)
  tube(pts, r, col, o = {}) {
    for (let i = 0; i < pts.length - 1; i++) {
      this.capsule(pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1], r, col, { caps: i === 0 || i === pts.length - 2, ...o });
    }
  }

  // convex / simple polygon fan
  poly(pts, col, o = {}) {
    const mat = o.mat ?? 0, aux = o.aux ?? 0;
    const n = o.n || [0, 0];
    if (pts.length < 3) return;
    if (o.center) {
      let cx = 0, cy = 0;
      for (const p of pts) { cx += p[0]; cy += p[1]; }
      cx /= pts.length; cy /= pts.length;
      for (let i = 0; i < pts.length; i++) {
        const a = pts[i], b = pts[(i + 1) % pts.length];
        this.vert(cx, cy, o.centerCol || col, 0, 0, mat, aux);
        this.vert(a[0], a[1], col, n[0], n[1], mat, aux);
        this.vert(b[0], b[1], col, n[0], n[1], mat, aux);
      }
    } else {
      for (let i = 1; i < pts.length - 1; i++) {
        this.vert(pts[0][0], pts[0][1], col, n[0], n[1], mat, aux);
        this.vert(pts[i][0], pts[i][1], col, n[0], n[1], mat, aux);
        this.vert(pts[i + 1][0], pts[i + 1][1], col, n[0], n[1], mat, aux);
      }
    }
  }

  roundRect(x, y, w, h, r, col, o = {}) {
    r = Math.min(r, Math.min(w, h) * 0.5);
    const pts = [];
    const seg = o.cornerSeg || 4;
    const corners = [[x + w - r, y + h - r, 0], [x + r, y + h - r, Math.PI * 0.5], [x + r, y + r, Math.PI], [x + w - r, y + r, Math.PI * 1.5]];
    for (const [cx, cy, a0] of corners) {
      for (let i = 0; i <= seg; i++) {
        const a = a0 + (i / seg) * Math.PI * 0.5;
        pts.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]);
      }
    }
    this.poly(pts, col, { ...o, center: true });
  }

  // a quadratic bezier stroke
  curve(p0, p1, p2, r, col, o = {}) {
    const seg = o.seg || 10;
    const pts = [];
    for (let i = 0; i <= seg; i++) {
      const t = i / seg, u = 1 - t;
      pts.push([u * u * p0[0] + 2 * u * t * p1[0] + t * t * p2[0], u * u * p0[1] + 2 * u * t * p1[1] + t * t * p2[1]]);
    }
    this.tube(pts, r, col, o);
    return pts;
  }

  // --- drawing ------------------------------------------------------------
  flush(view, env) {
    if (this.n === 0) return;
    const gl = this.glc.gl;
    const p = this.prog.use();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.bPos);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.pos, 0, this.n * 2);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.bCol);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.col, 0, this.n * 4);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.bNrm);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.nrm, 0, this.n * 4);
    p.set('uView', view);
    if (env) {
      p.set('uSunDir', env.sunDir);
      p.set('uSunCol', env.sunCol);
      p.set('uSkyCol', env.skyCol);
      p.set('uGroundCol', env.groundCol);
      p.set('uTime', env.time || 0);
    }
    p.set('uMud', this.mud);
    p.set('uMudCol', this.mudCol);
    p.set('uTint', this.tint || [1, 1, 1]);
    p.set('uHaze', this.haze || [0.5, 0.55, 0.6]);
    p.set('uFade', this.fade || 0);
    this.glc.bindVAO(this.vao);
    gl.drawArrays(gl.TRIANGLES, 0, this.n);
    this.glc.drawCalls++;
    this.n = 0;
  }
  reset() { this.n = 0; this.identity(); this.stack.length = 0; }
}

function lerpCol(a, b, t) {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t, (a[3] ?? 1) + ((b[3] ?? 1) - (a[3] ?? 1)) * t];
}
