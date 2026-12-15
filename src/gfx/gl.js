// ---------------------------------------------------------------------------
// MUDRIDE — minimal WebGL2 helper layer
// ---------------------------------------------------------------------------

export class GL {
  constructor(canvas) {
    const opts = {
      alpha: false, antialias: false, depth: false, stencil: false,
      premultipliedAlpha: false,
      preserveDrawingBuffer: /[?&]preserve=1/.test(location.search),
      powerPreference: 'high-performance', desynchronized: true,
    };
    const gl = canvas.getContext('webgl2', opts);
    if (!gl) throw new Error('WebGL2 unavailable');
    this.gl = gl;
    this.canvas = canvas;
    this.extFloat = gl.getExtension('EXT_color_buffer_float');
    this.extLin = gl.getExtension('OES_texture_float_linear');
    this.extHalfLin = gl.getExtension('OES_texture_half_float_linear');
    this.anis = gl.getExtension('EXT_texture_filter_anisotropic');
    this.maxAnis = this.anis ? gl.getParameter(this.anis.MAX_TEXTURE_MAX_ANISOTROPY_EXT) : 1;
    this._prog = null;
    this._vao = null;
    this._units = new Array(16).fill(null);
    this.drawCalls = 0;
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    // full-screen triangle
    this.quadVAO = this.vao([], null);
  }

  // --- shaders -------------------------------------------------------------
  shader(type, src) {
    const gl = this.gl;
    const s = gl.createShader(type);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(s);
      const lines = src.split('\n').map((l, i) => `${String(i + 1).padStart(4)}| ${l}`).join('\n');
      console.error('shader compile failed:\n' + log + '\n' + lines);
      throw new Error('shader: ' + log);
    }
    return s;
  }

  program(vsSrc, fsSrc, name = 'prog') {
    const gl = this.gl;
    const vs = this.shader(gl.VERTEX_SHADER, vsSrc);
    const fs = this.shader(gl.FRAGMENT_SHADER, fsSrc);
    const p = gl.createProgram();
    gl.attachShader(p, vs);
    gl.attachShader(p, fs);
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
      throw new Error(`link ${name}: ` + gl.getProgramInfoLog(p));
    }
    gl.deleteShader(vs); gl.deleteShader(fs);
    const uniforms = new Map();
    const nu = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
    for (let i = 0; i < nu; i++) {
      const info = gl.getActiveUniform(p, i);
      const nm = info.name.replace(/\[0\]$/, '');
      uniforms.set(nm, gl.getUniformLocation(p, nm));
    }
    const attribs = new Map();
    const na = gl.getProgramParameter(p, gl.ACTIVE_ATTRIBUTES);
    for (let i = 0; i < na; i++) {
      const info = gl.getActiveAttrib(p, i);
      attribs.set(info.name, gl.getAttribLocation(p, info.name));
    }
    return new Program(this, p, uniforms, attribs, name);
  }

  // --- buffers -------------------------------------------------------------
  buffer(data, usage) {
    const gl = this.gl;
    const b = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, b);
    if (data) gl.bufferData(gl.ARRAY_BUFFER, data, usage || gl.STATIC_DRAW);
    return b;
  }

  vao(attribs, indices) {
    const gl = this.gl;
    const v = gl.createVertexArray();
    gl.bindVertexArray(v);
    for (const a of attribs) {
      gl.bindBuffer(gl.ARRAY_BUFFER, a.buffer);
      gl.enableVertexAttribArray(a.loc);
      if (a.int) gl.vertexAttribIPointer(a.loc, a.size, a.type || gl.INT, a.stride || 0, a.offset || 0);
      else gl.vertexAttribPointer(a.loc, a.size, a.type || gl.FLOAT, !!a.norm, a.stride || 0, a.offset || 0);
      if (a.divisor) gl.vertexAttribDivisor(a.loc, a.divisor);
    }
    if (indices) gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, indices);
    gl.bindVertexArray(null);
    this._vao = null;
    return v;
  }

  bindVAO(v) {
    if (this._vao !== v) { this.gl.bindVertexArray(v); this._vao = v; }
  }

  // --- textures ------------------------------------------------------------
  texture(opts = {}) {
    const gl = this.gl;
    const t = gl.createTexture();
    const target = opts.target || gl.TEXTURE_2D;
    gl.bindTexture(target, t);
    const filter = opts.filter === undefined ? gl.LINEAR : opts.filter;
    const wrap = opts.wrap === undefined ? gl.CLAMP_TO_EDGE : opts.wrap;
    gl.texParameteri(target, gl.TEXTURE_MIN_FILTER, opts.mips ? gl.LINEAR_MIPMAP_LINEAR : filter);
    gl.texParameteri(target, gl.TEXTURE_MAG_FILTER, filter);
    gl.texParameteri(target, gl.TEXTURE_WRAP_S, wrap);
    gl.texParameteri(target, gl.TEXTURE_WRAP_T, wrap);
    if (opts.anis && this.anis) gl.texParameterf(target, this.anis.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(opts.anis, this.maxAnis));
    const w = opts.w || 1, h = opts.h || 1;
    const ifmt = opts.internalFormat || gl.RGBA8;
    const fmt = opts.format || gl.RGBA;
    const type = opts.type || gl.UNSIGNED_BYTE;
    if (opts.source) {
      gl.texImage2D(target, 0, ifmt, fmt, type, opts.source);
    } else {
      gl.texImage2D(target, 0, ifmt, w, h, 0, fmt, type, opts.data || null);
    }
    if (opts.mips) gl.generateMipmap(target);
    return { tex: t, w, h, target, ifmt, fmt, type, mips: !!opts.mips };
  }

  updateTexture(t, data, w, h) {
    const gl = this.gl;
    gl.bindTexture(t.target, t.tex);
    if (w !== undefined && (w !== t.w || h !== t.h)) {
      t.w = w; t.h = h;
      gl.texImage2D(t.target, 0, t.ifmt, w, h, 0, t.fmt, t.type, data);
    } else {
      gl.texSubImage2D(t.target, 0, 0, 0, t.w, t.h, t.fmt, t.type, data);
    }
    if (t.mips) gl.generateMipmap(t.target);
  }

  bindTex(unit, t) {
    const gl = this.gl;
    if (this._units[unit] === t) return;
    this._units[unit] = t;
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(t ? t.target : gl.TEXTURE_2D, t ? t.tex : null);
  }

  // --- framebuffers --------------------------------------------------------
  fbo(w, h, opts = {}) {
    const gl = this.gl;
    const fb = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    const n = opts.count || 1;
    const texes = [];
    const bufs = [];
    for (let i = 0; i < n; i++) {
      const t = this.texture({
        w, h,
        internalFormat: opts.hdr ? gl.RGBA16F : (opts.internalFormat || gl.RGBA8),
        format: gl.RGBA,
        type: opts.hdr ? gl.HALF_FLOAT : (opts.type || gl.UNSIGNED_BYTE),
        filter: opts.filter === undefined ? gl.LINEAR : opts.filter,
        wrap: opts.wrap,
      });
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, gl.TEXTURE_2D, t.tex, 0);
      texes.push(t);
      bufs.push(gl.COLOR_ATTACHMENT0 + i);
    }
    if (n > 1) gl.drawBuffers(bufs);
    const st = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
    if (st !== gl.FRAMEBUFFER_COMPLETE) console.warn('FBO incomplete', st.toString(16));
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return { fb, tex: texes[0], texes, w, h, count: n, opts };
  }

  resizeFBO(f, w, h) {
    if (f.w === w && f.h === h) return f;
    const gl = this.gl;
    f.w = w; f.h = h;
    for (const t of f.texes) {
      gl.bindTexture(gl.TEXTURE_2D, t.tex);
      gl.texImage2D(gl.TEXTURE_2D, 0, t.ifmt, w, h, 0, t.fmt, t.type, null);
      t.w = w; t.h = h;
    }
    this._units.fill(null);
    return f;
  }

  bindFBO(f) {
    const gl = this.gl;
    if (f) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, f.fb);
      gl.viewport(0, 0, f.w, f.h);
    } else {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    }
  }

  clear(r = 0, g = 0, b = 0, a = 1) {
    const gl = this.gl;
    gl.clearColor(r, g, b, a);
    gl.clear(gl.COLOR_BUFFER_BIT);
  }

  blend(mode) {
    const gl = this.gl;
    switch (mode) {
      case 'none': gl.disable(gl.BLEND); break;
      case 'alpha':
        gl.enable(gl.BLEND);
        gl.blendEquation(gl.FUNC_ADD);
        gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        break;
      case 'premul':
        gl.enable(gl.BLEND);
        gl.blendEquation(gl.FUNC_ADD);
        gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        break;
      case 'add':
        gl.enable(gl.BLEND);
        gl.blendEquation(gl.FUNC_ADD);
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
        break;
      case 'addpremul':
        gl.enable(gl.BLEND);
        gl.blendEquation(gl.FUNC_ADD);
        gl.blendFunc(gl.ONE, gl.ONE);
        break;
      case 'mul':
        gl.enable(gl.BLEND);
        gl.blendEquation(gl.FUNC_ADD);
        gl.blendFunc(gl.DST_COLOR, gl.ZERO);
        break;
    }
  }

  // full-screen triangle draw (shader uses gl_VertexID)
  fsTri() {
    this.bindVAO(this.quadVAO);
    this.gl.drawArrays(this.gl.TRIANGLES, 0, 3);
    this.drawCalls++;
  }
}

export class Program {
  constructor(glc, prog, uniforms, attribs, name) {
    this.glc = glc; this.prog = prog; this.u = uniforms; this.a = attribs; this.name = name;
    this._cache = new Map();
  }
  use() {
    const glc = this.glc;
    if (glc._prog !== this.prog) { glc.gl.useProgram(this.prog); glc._prog = this.prog; }
    return this;
  }
  loc(n) { return this.u.get(n); }
  set(name, ...v) {
    const l = this.u.get(name);
    if (l === undefined || l === null) return this;
    const gl = this.glc.gl;
    if (v.length === 1) {
      const x = v[0];
      if (typeof x === 'number') gl.uniform1f(l, x);
      else if (typeof x === 'boolean') gl.uniform1i(l, x ? 1 : 0);
      else if (x.length === 2) gl.uniform2fv(l, x);
      else if (x.length === 3) gl.uniform3fv(l, x);
      else if (x.length === 4) gl.uniform4fv(l, x);
      else if (x.length === 9) gl.uniformMatrix3fv(l, false, x);
      else if (x.length === 16) gl.uniformMatrix4fv(l, false, x);
      else gl.uniform1fv(l, x);
    } else if (v.length === 2) gl.uniform2f(l, v[0], v[1]);
    else if (v.length === 3) gl.uniform3f(l, v[0], v[1], v[2]);
    else if (v.length === 4) gl.uniform4f(l, v[0], v[1], v[2], v[3]);
    return this;
  }
  seti(name, i) {
    const l = this.u.get(name);
    if (l) this.glc.gl.uniform1i(l, i);
    return this;
  }
  tex(name, unit, t) {
    const l = this.u.get(name);
    if (l === undefined || l === null) return this;
    this.glc.bindTex(unit, t);
    this.glc.gl.uniform1i(l, unit);
    return this;
  }
}

// Common GLSL preamble + helpers shared by all shaders.
export const GLSL_COMMON = /* glsl */`
#define PI 3.14159265359
#define TAU 6.28318530718
float sat(float x){ return clamp(x,0.0,1.0); }
vec2 sat(vec2 x){ return clamp(x,0.0,1.0); }
vec3 sat(vec3 x){ return clamp(x,0.0,1.0); }
float hash11(float p){ p=fract(p*0.1031); p*=p+33.33; p*=p+p; return fract(p); }
float hash12(vec2 p){ vec3 p3=fract(vec3(p.xyx)*0.1031); p3+=dot(p3,p3.yzx+33.33); return fract((p3.x+p3.y)*p3.z); }
vec2 hash22(vec2 p){ vec3 p3=fract(vec3(p.xyx)*vec3(0.1031,0.1030,0.0973)); p3+=dot(p3,p3.yzx+33.33); return fract((p3.xx+p3.yz)*p3.zy); }
vec3 hash32(vec2 p){ vec3 p3=fract(vec3(p.xyx)*vec3(0.1031,0.1030,0.0973)); p3+=dot(p3,p3.yxz+33.33); return fract((p3.xxy+p3.yzz)*p3.zyx); }
float vnoise(vec2 p){
  vec2 i=floor(p), f=fract(p);
  vec2 u=f*f*(3.0-2.0*f);
  float a=hash12(i), b=hash12(i+vec2(1,0)), c=hash12(i+vec2(0,1)), d=hash12(i+vec2(1,1));
  return mix(mix(a,b,u.x),mix(c,d,u.x),u.y);
}
float fbm(vec2 p, int oct){
  float a=0.5, s=0.0, n=0.0;
  for(int i=0;i<8;i++){ if(i>=oct) break; s+=a*vnoise(p); n+=a; a*=0.5; p=p*2.03+vec2(17.0,9.0); }
  return s/n;
}
float ridge(vec2 p, int oct){
  float a=0.5,s=0.0,n=0.0;
  for(int i=0;i<8;i++){ if(i>=oct) break; s+=a*(1.0-abs(vnoise(p)*2.0-1.0)); n+=a; a*=0.5; p=p*2.07+vec2(5.0,11.0);}
  return s/n;
}
// voronoi: returns (F1, cellId)
vec2 voronoi(vec2 p){
  vec2 n=floor(p), f=fract(p);
  float md=8.0; vec2 mg=vec2(0);
  for(int j=-1;j<=1;j++) for(int i=-1;i<=1;i++){
    vec2 g=vec2(float(i),float(j));
    vec2 o=hash22(n+g);
    vec2 r=g+o-f;
    float d=dot(r,r);
    if(d<md){ md=d; mg=n+g; }
  }
  return vec2(sqrt(md), hash12(mg));
}
vec3 aces(vec3 x){
  const float a=2.51,b=0.03,c=2.43,d=0.59,e=0.14;
  return sat((x*(a*x+b))/(x*(c*x+d)+e));
}
vec3 srgb(vec3 c){ return mix(c*12.92, 1.055*pow(max(c,1e-5),vec3(1.0/2.4))-0.055, step(0.0031308,c)); }
vec3 unsrgb(vec3 c){ return mix(c/12.92, pow((c+0.055)/1.055, vec3(2.4)), step(0.04045,c)); }
float luma(vec3 c){ return dot(c, vec3(0.2126,0.7152,0.0722)); }
mat2 rot2(float a){ float s=sin(a),c=cos(a); return mat2(c,-s,s,c); }
`;

// Vertex shader for a full-screen triangle; provides vUV in [0,1].
export const FS_TRI_VS = /* glsl */`#version 300 es
precision highp float;
out vec2 vUV;
void main(){
  vec2 p = vec2((gl_VertexID<<1)&2, gl_VertexID&2);
  vUV = p;
  gl_Position = vec4(p*2.0-1.0, 0.0, 1.0);
}`;

export function fsShader(body, defines = '') {
  return `#version 300 es
precision highp float;
precision highp int;
${defines}
${GLSL_COMMON}
in vec2 vUV;
out vec4 oCol;
${body}`;
}
