// ---------------------------------------------------------------------------
// MUDRIDE — post-processing stack
// HDR scene -> bright pass -> progressive bloom -> composite with godrays,
// motion blur, chromatic aberration, grain, lens dirt, vignette and tonemap.
// ---------------------------------------------------------------------------
import { fsShader, FS_TRI_VS } from './gl.js';

const BRIGHT = fsShader(/* glsl */`
uniform sampler2D uTex;
uniform float uThreshold;
uniform float uKnee;
void main(){
  vec3 c = texture(uTex, vUV).rgb;
  float l = luma(c);
  float soft = sat((l - uThreshold + uKnee) / (2.0 * uKnee + 1e-4));
  float w = max(l - uThreshold, soft * soft * uKnee) / max(l, 1e-4);
  oCol = vec4(c * w, 1.0);
}`);

const DOWN = fsShader(/* glsl */`
uniform sampler2D uTex;
uniform vec2 uTexel;
void main(){
  // 13-tap Call-of-Duty style downsample: stable, no flicker
  vec2 t = uTexel;
  vec3 a = texture(uTex, vUV + t*vec2(-2,-2)).rgb;
  vec3 b = texture(uTex, vUV + t*vec2( 0,-2)).rgb;
  vec3 c = texture(uTex, vUV + t*vec2( 2,-2)).rgb;
  vec3 d = texture(uTex, vUV + t*vec2(-1,-1)).rgb;
  vec3 e = texture(uTex, vUV + t*vec2( 1,-1)).rgb;
  vec3 f = texture(uTex, vUV + t*vec2(-2, 0)).rgb;
  vec3 g = texture(uTex, vUV).rgb;
  vec3 h = texture(uTex, vUV + t*vec2( 2, 0)).rgb;
  vec3 i = texture(uTex, vUV + t*vec2(-1, 1)).rgb;
  vec3 j = texture(uTex, vUV + t*vec2( 1, 1)).rgb;
  vec3 k = texture(uTex, vUV + t*vec2(-2, 2)).rgb;
  vec3 l = texture(uTex, vUV + t*vec2( 0, 2)).rgb;
  vec3 m = texture(uTex, vUV + t*vec2( 2, 2)).rgb;
  vec3 o = (d+e+i+j) * 0.125;
  o += (a+b+g+f) * 0.03125;
  o += (b+c+h+g) * 0.03125;
  o += (f+g+l+k) * 0.03125;
  o += (g+h+m+l) * 0.03125;
  o += g * 0.125;
  oCol = vec4(o, 1.0);
}`);

const UP = fsShader(/* glsl */`
uniform sampler2D uTex;
uniform vec2 uTexel;
uniform float uRadius;
void main(){
  vec2 t = uTexel * uRadius;
  vec3 o = vec3(0.0);
  o += texture(uTex, vUV + t*vec2(-1,-1)).rgb * 1.0;
  o += texture(uTex, vUV + t*vec2( 0,-1)).rgb * 2.0;
  o += texture(uTex, vUV + t*vec2( 1,-1)).rgb * 1.0;
  o += texture(uTex, vUV + t*vec2(-1, 0)).rgb * 2.0;
  o += texture(uTex, vUV).rgb * 4.0;
  o += texture(uTex, vUV + t*vec2( 1, 0)).rgb * 2.0;
  o += texture(uTex, vUV + t*vec2(-1, 1)).rgb * 1.0;
  o += texture(uTex, vUV + t*vec2( 0, 1)).rgb * 2.0;
  o += texture(uTex, vUV + t*vec2( 1, 1)).rgb * 1.0;
  oCol = vec4(o / 16.0, 1.0);
}`);

const GODRAY = fsShader(/* glsl */`
uniform sampler2D uTex;
uniform vec2 uSunUV;
uniform float uDensity;
uniform float uDecay;
uniform float uWeight;
uniform int uSamples;
void main(){
  vec2 dir = (vUV - uSunUV) * uDensity / float(uSamples);
  vec2 uv = vUV;
  float illum = 1.0;
  vec3 acc = vec3(0.0);
  for (int i = 0; i < 48; i++){
    if (i >= uSamples) break;
    uv -= dir;
    vec3 s = texture(uTex, uv).rgb;
    // only very bright pixels contribute
    s *= sat(luma(s) - 0.80);
    // Shafts come from the sun, not from any bright thing on the screen.
    // Without this an emissive checkpoint flag smeared a green beam clean
    // across the frame along its own line to the sun.
    vec2 ds = uv - uSunUV;
    s *= exp(-dot(ds, ds) * 9.0);
    acc += s * illum * uWeight;
    illum *= uDecay;
  }
  oCol = vec4(acc / float(uSamples) * 3.2, 1.0);
}`);

const COMPOSITE = fsShader(/* glsl */`
uniform sampler2D uScene;
uniform sampler2D uBloom;
uniform sampler2D uRays;
uniform sampler2D uDirt;
uniform vec2  uRes;
uniform float uTime;
uniform float uExposure;
uniform float uBloomAmt;
uniform float uRaysAmt;
uniform float uChroma;
uniform float uGrain;
uniform float uVignette;
uniform float uDirtAmt;
uniform vec2  uBlurVec;     // screen-space motion blur direction
uniform float uBlurAmt;
uniform float uSat;
uniform float uContrast;
uniform vec3  uLift;
uniform vec3  uGain;
uniform float uRain;        // screen rain streaks
uniform float uFlash;
uniform float uDesat;
uniform float uSpeedLines;
uniform vec2  uSpeedOrigin;
uniform float uScanline;

vec3 sampleScene(vec2 uv){ return texture(uScene, uv).rgb; }

void main(){
  vec2 uv = vUV;
  vec2 cuv = uv - 0.5;

  // --- radial motion blur ------------------------------------------------
  vec3 col;
  if (uBlurAmt > 0.002){
    vec3 acc = vec3(0.0);
    float wsum = 0.0;
    const int N = 10;
    for (int i = 0; i < N; i++){
      float t = (float(i) / float(N - 1) - 0.5);
      vec2 off = uBlurVec * t * uBlurAmt;
      // stronger toward the frame edges
      off *= 0.35 + length(cuv) * 1.6;
      float w = 1.0 - abs(t) * 0.7;
      acc += sampleScene(uv + off) * w;
      wsum += w;
    }
    col = acc / wsum;
  } else {
    col = sampleScene(uv);
  }

  // --- chromatic aberration ----------------------------------------------
  if (uChroma > 0.001){
    // keep this to a fringe. At the old strength a tree near the edge of a
    // 1280-wide frame split into separate red and blue copies four pixels
    // apart, which reads as a broken renderer rather than a lens.
    float amt = uChroma * (0.0003 + dot(cuv, cuv) * 0.0024);
    vec2 d = normalize(cuv + 1e-6) * amt;
    col.r = sampleScene(uv + d).r;
    col.b = sampleScene(uv - d).b;
  }

  // --- bloom + godrays ----------------------------------------------------
  vec3 bloom = texture(uBloom, uv).rgb;
  col += bloom * uBloomAmt;
  vec3 rays = texture(uRays, uv).rgb;
  col += rays * uRaysAmt;

  // --- lens dirt reacts to bloom -----------------------------------------
  if (uDirtAmt > 0.001){
    vec3 dirt = texture(uDirt, uv).rgb;
    col += bloom * dirt * uDirtAmt * 2.4;
  }

  // --- screen rain --------------------------------------------------------
  if (uRain > 0.001){
    float a = 0.0;
    for (int i = 0; i < 3; i++){
      float fi = float(i);
      // Seven cells down the frame made every streak a hundred pixels long,
      // which reads as a scratch on the lens, not as rain. Shorter cells and
      // a shear so the fall is not dead vertical.
      vec2 p = vec2(uv.x * (30.0 + fi * 16.0) + uv.y * 3.4,
                    uv.y * (21.0 + fi * 8.0) - uTime * (5.0 + fi * 2.4));
      vec2 id = floor(p);
      vec2 f = fract(p);
      vec3 h = hash32(id + fi * 7.0);
      if (h.z > 0.80){
        float streak = exp(-pow((f.x - h.x) * 22.0, 2.0)) * smoothstep(0.0, 0.35, f.y) * (1.0 - smoothstep(0.55, 1.0, f.y));
        a += streak * (0.5 + h.y * 0.5);
      }
    }
    col += vec3(0.65, 0.72, 0.85) * a * uRain * 0.22;
    // droplets stuck on the lens
    vec2 dp = uv * vec2(uRes.x / uRes.y, 1.0) * 14.0;
    vec2 did = floor(dp);
    vec3 dh = hash32(did + 3.0);
    if (dh.z > 0.90){
      vec2 df = fract(dp) - dh.xy;
      float d = length(df * vec2(1.0, 1.3));
      float drop = sat(1.0 - d * 7.0);
      if (drop > 0.0){
        vec2 refr = normalize(df + 1e-6) * drop * 0.02;
        col = mix(col, sampleScene(uv - refr) * 1.08, drop * uRain * 0.85);
      }
    }
  }

  // --- speed lines --------------------------------------------------------
  if (uSpeedLines > 0.002){
    vec2 d = uv - uSpeedOrigin;
    float ang = atan(d.y, d.x);
    float r = length(d);
    // 34 cells around the circle made wedges ten degrees wide — a fan of
    // coloured spokes across the sky rather than streaks past the camera.
    float lines = sat(vnoise(vec2(ang * 150.0, uTime * 2.0)) * 1.9 - 0.80);
    float edge = smoothstep(0.40, 0.92, r);
    col += vec3(1.0) * lines * edge * uSpeedLines * 0.42;
  }

  // --- tonemap + grade ----------------------------------------------------
  col *= uExposure;
  col += vec3(uFlash);
  col = aces(col);
  float l = luma(col);
  col = mix(vec3(l), col, uSat * (1.0 - uDesat));
  col = (col - 0.5) * uContrast + 0.5;
  col = col * uGain + uLift * (1.0 - col);

  // --- vignette -----------------------------------------------------------
  float vig = 1.0 - uVignette * dot(cuv, cuv) * 1.35;
  vig *= 1.0 - uVignette * pow(abs(cuv.x) * 1.4, 4.0) * 0.5;
  col *= sat(vig);

  // --- grain --------------------------------------------------------------
  if (uGrain > 0.001){
    float n = hash12(uv * uRes + fract(uTime) * 1234.0) - 0.5;
    col += n * uGrain * (0.055 + (1.0 - luma(col)) * 0.07);
  }
  if (uScanline > 0.001){
    col *= 1.0 - uScanline * 0.12 * (0.5 + 0.5 * sin(uv.y * uRes.y * 1.5));
  }

  oCol = vec4(sat(col), 1.0);
}`);

export class Post {
  constructor(glc) {
    this.glc = glc;
    this.bright = glc.program(FS_TRI_VS, BRIGHT, 'bright');
    this.down = glc.program(FS_TRI_VS, DOWN, 'down');
    this.up = glc.program(FS_TRI_VS, UP, 'up');
    this.ray = glc.program(FS_TRI_VS, GODRAY, 'godray');
    this.comp = glc.program(FS_TRI_VS, COMPOSITE, 'composite');
    this.levels = [];
    this.w = 0; this.h = 0;
    this.dirtTex = this.makeDirt();
  }

  makeDirt() {
    // procedural lens-dirt texture: smears, specks and a few arcs
    const S = 512;
    const c = document.createElement('canvas');
    c.width = c.height = S;
    const x = c.getContext('2d');
    x.fillStyle = '#000'; x.fillRect(0, 0, S, S);
    const rnd = (a, b) => a + Math.random() * (b - a);
    x.globalCompositeOperation = 'lighter';
    for (let i = 0; i < 90; i++) {
      const px = rnd(0, S), py = rnd(0, S), r = rnd(2, 36);
      const g = x.createRadialGradient(px, py, 0, px, py, r);
      const a = rnd(0.05, 0.5);
      g.addColorStop(0, `rgba(255,255,255,${a})`);
      g.addColorStop(0.5, `rgba(200,210,230,${a * 0.3})`);
      g.addColorStop(1, 'rgba(0,0,0,0)');
      x.fillStyle = g;
      x.beginPath(); x.ellipse(px, py, r, r * rnd(0.3, 1), rnd(0, 6.28), 0, 6.28); x.fill();
    }
    for (let i = 0; i < 26; i++) {
      x.strokeStyle = `rgba(255,255,255,${rnd(0.03, 0.14)})`;
      x.lineWidth = rnd(1, 7);
      x.beginPath();
      const px = rnd(0, S), py = rnd(0, S);
      x.ellipse(px, py, rnd(20, 140), rnd(4, 40), rnd(0, 6.28), rnd(0, 3), rnd(3, 6.28));
      x.stroke();
    }
    for (let i = 0; i < 1600; i++) {
      x.fillStyle = `rgba(255,255,255,${rnd(0.02, 0.35)})`;
      const s = rnd(0.5, 2.2);
      x.fillRect(rnd(0, S), rnd(0, S), s, s);
    }
    const gl = this.glc.gl;
    return this.glc.texture({ source: c, mips: true, wrap: gl.REPEAT });
  }

  resize(w, h) {
    if (this.w === w && this.h === h) return;
    this.w = w; this.h = h;
    const glc = this.glc;
    for (const l of this.levels) { /* reuse by resizing below */ }
    const n = 6;
    if (this.levels.length === 0) {
      for (let i = 0; i < n; i++) this.levels.push(glc.fbo(Math.max(1, w >> (i + 1)), Math.max(1, h >> (i + 1)), { hdr: true }));
      this.brightFBO = glc.fbo(Math.max(1, w >> 1), Math.max(1, h >> 1), { hdr: true });
      this.rayFBO = glc.fbo(Math.max(1, w >> 2), Math.max(1, h >> 2), { hdr: true });
      this.rayFBO2 = glc.fbo(Math.max(1, w >> 2), Math.max(1, h >> 2), { hdr: true });
    } else {
      for (let i = 0; i < n; i++) glc.resizeFBO(this.levels[i], Math.max(1, w >> (i + 1)), Math.max(1, h >> (i + 1)));
      glc.resizeFBO(this.brightFBO, Math.max(1, w >> 1), Math.max(1, h >> 1));
      glc.resizeFBO(this.rayFBO, Math.max(1, w >> 2), Math.max(1, h >> 2));
      glc.resizeFBO(this.rayFBO2, Math.max(1, w >> 2), Math.max(1, h >> 2));
    }
  }

  run(sceneFBO, opts) {
    const glc = this.glc;
    const gl = glc.gl;
    glc.blend('none');

    // --- bright pass
    glc.bindFBO(this.brightFBO);
    this.bright.use().tex('uTex', 0, sceneFBO.tex).set('uThreshold', opts.bloomThreshold).set('uKnee', 0.55);
    glc.fsTri();

    // --- downsample chain
    let src = this.brightFBO;
    const used = Math.min(this.levels.length, opts.bloomLevels);
    for (let i = 0; i < used; i++) {
      const dst = this.levels[i];
      glc.bindFBO(dst);
      this.down.use().tex('uTex', 0, src.tex).set('uTexel', [1 / src.w, 1 / src.h]);
      glc.fsTri();
      src = dst;
    }
    // --- upsample + accumulate
    glc.blend('addpremul');
    for (let i = used - 2; i >= 0; i--) {
      const dst = this.levels[i];
      glc.bindFBO(dst);
      this.up.use().tex('uTex', 0, this.levels[i + 1].tex).set('uTexel', [1 / this.levels[i + 1].w, 1 / this.levels[i + 1].h]).set('uRadius', 1.1);
      glc.fsTri();
    }
    glc.blend('none');
    glc.bindFBO(this.brightFBO);
    this.up.use().tex('uTex', 0, this.levels[0].tex).set('uTexel', [1 / this.levels[0].w, 1 / this.levels[0].h]).set('uRadius', 1.0);
    glc.fsTri();

    // --- godrays from the sun
    if (opts.rays > 0.001) {
      glc.bindFBO(this.rayFBO);
      this.ray.use()
        .tex('uTex', 0, this.levels[1].tex)
        .set('uSunUV', opts.sunUV)
        .set('uDensity', 0.85)
        .set('uDecay', 0.962)
        .set('uWeight', 1.0)
        .seti('uSamples', opts.rayQuality);
      glc.fsTri();
      // blur the rays a touch
      glc.bindFBO(this.rayFBO2);
      this.up.use().tex('uTex', 0, this.rayFBO.tex).set('uTexel', [1 / this.rayFBO.w, 1 / this.rayFBO.h]).set('uRadius', 2.0);
      glc.fsTri();
    }

    // --- composite to screen
    glc.bindFBO(opts.target || null);
    const c = this.comp.use();
    c.tex('uScene', 0, sceneFBO.tex)
      .tex('uBloom', 1, this.brightFBO.tex)
      .tex('uRays', 2, (opts.rays > 0.001 ? this.rayFBO2 : this.levels[5]).tex)
      .tex('uDirt', 3, this.dirtTex)
      .set('uRes', [sceneFBO.w, sceneFBO.h])
      .set('uTime', opts.time)
      .set('uExposure', opts.exposure)
      .set('uBloomAmt', opts.bloom)
      .set('uRaysAmt', opts.rays)
      .set('uChroma', opts.chroma)
      .set('uGrain', opts.grain)
      .set('uVignette', opts.vignette)
      .set('uDirtAmt', opts.dirt)
      .set('uBlurVec', opts.blurVec)
      .set('uBlurAmt', opts.blurAmt)
      .set('uSat', opts.saturation)
      .set('uContrast', opts.contrast)
      .set('uLift', opts.lift)
      .set('uGain', opts.gain)
      .set('uRain', opts.rain)
      .set('uFlash', opts.flash)
      .set('uDesat', opts.desat)
      .set('uSpeedLines', opts.speedLines)
      .set('uSpeedOrigin', opts.speedOrigin)
      .set('uScanline', opts.scanline || 0);
    glc.fsTri();
  }
}
