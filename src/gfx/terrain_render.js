// ---------------------------------------------------------------------------
// MUDRIDE — terrain surface renderer
//
// The visible span of the heightfield is rebuilt every frame as a triangle
// strip that reaches from a little above the surface (for the grass/snow
// fringe) down past the bottom of the screen. The fragment shader does the
// heavy lifting: strata, topsoil, mud sheen, tyre ruts, lichen, snow, planks,
// and a wet contact line where water meets ground.
// ---------------------------------------------------------------------------
import { GLSL_COMMON } from './gl.js';
import { clamp, clamp01 } from '../core/math.js';

const TERRAIN_VS = /* glsl */`#version 300 es
precision highp float;
layout(location=0) in vec2 aPos;
layout(location=1) in vec4 aSurf;   // x: surfaceY, y: normalX, z: normalY, w: fringe height
layout(location=2) in vec4 aMat;    // x: material, y: mud, z: wet, w: rut depth
uniform mat3 uView;
out vec2 vPos;
out vec4 vSurf;
out vec4 vMat;
void main(){
  vPos = aPos; vSurf = aSurf; vMat = aMat;
  vec3 p = uView * vec3(aPos, 1.0);
  gl_Position = vec4(p.xy, 0.0, 1.0);
}`;

const TERRAIN_FS = /* glsl */`#version 300 es
precision highp float;
${GLSL_COMMON}
in vec2 vPos;
in vec4 vSurf;
in vec4 vMat;
uniform vec3 uSunDir;
uniform vec3 uSunCol;
uniform vec3 uSkyCol;
uniform vec3 uGroundCol;
uniform vec3 uHaze;
uniform float uTime;
uniform float uFog;
uniform float uNight;
uniform vec3 uRockTint;
uniform vec3 uSoilTint;
uniform vec3 uGrassTint;
uniform vec3 uSnowTint;
uniform float uSnowAmount;
uniform float uDetail;
uniform float uSeed;
// bike headlight: xy is the lamp in world space, zw the unit beam direction
uniform vec4 uLamp;
uniform vec3 uLampCol;
out vec4 oCol;

// --- material surface colour ----------------------------------------------
// Returns albedo and fills rough/bump for lighting.
vec3 matColour(int m, vec2 p, float depth, float mud, float wet, out float rough, out vec2 bump, out float ao){
  rough = 0.75; bump = vec2(0.0); ao = 1.0;
  vec2 q = p * uDetail * 2.6;
  if (m == 0){ // DIRT
    float n = fbm(q * 2.2 + uSeed, 4);
    float grit = vnoise(q * 26.0);
    vec3 c = mix(uSoilTint * 0.58, uSoilTint * 1.26, n);
    c *= 0.80 + grit * 0.40;
    // small stones
    vec2 vo = voronoi(q * 9.0);
    float stone = sat(1.0 - vo.x * 7.0) * step(0.62, vo.y);
    c = mix(c, mix(uRockTint, vec3(0.5), 0.3) * (0.7 + vo.y * 0.6), stone * 0.75);
    bump = vec2(fbm(q * 7.0 + 3.0, 2) - 0.5, fbm(q * 7.0 + 19.0, 2) - 0.5) * 0.6;
    rough = 0.82;
    return c;
  } else if (m == 1){ // MUD
    float n = fbm(q * 1.7 + uSeed, 5);
    float swirl = fbm(q * 5.5 + vec2(n * 2.0, 0.0), 3);
    vec3 dark = uSoilTint * vec3(0.40, 0.34, 0.31);
    vec3 c = mix(dark * 0.58, dark * 1.55, n * 0.6 + swirl * 0.5);
    // clumps and churned texture
    vec2 vo = voronoi(q * 6.0);
    c *= 0.84 + vo.y * 0.3;
    c = mix(c, c * 0.62, sat(1.0 - vo.x * 4.5) * 0.5);
    bump = vec2(fbm(q * 5.0 + 11.0, 3) - 0.5, fbm(q * 5.0 + 27.0, 3) - 0.5) * 1.4;
    rough = mix(0.62, 0.12, wet);
    ao = 0.8 + vo.x * 0.3;
    return c;
  } else if (m == 2){ // ROCK
    float strata = sin(p.y * 2.6 + fbm(q * 0.9, 3) * 4.2 + uSeed) * 0.5 + 0.5;
    float n = fbm(q * 2.6 + uSeed * 2.0, 5);
    vec3 c = mix(uRockTint * 0.72, uRockTint * 1.25, strata * 0.65 + n * 0.45);
    // fracture lines
    vec2 vo = voronoi(q * 3.2 + vec2(0.0, p.y * 0.4));
    float crack = sat(1.0 - abs(vo.x - 0.06) * 26.0);
    c *= 1.0 - crack * 0.55;
    ao = 1.0 - crack * 0.4;
    // lichen in the damp shade
    float lich = sat(fbm(q * 4.2 + 31.0, 3) * 1.8 - 0.75) * sat(0.5 + wet);
    c = mix(c, uGrassTint * vec3(0.8, 1.0, 0.6) * 0.55, lich * 0.35);
    bump = vec2(fbm(q * 4.0 + 5.0, 3) - 0.5, strata - 0.5) * 1.1;
    rough = 0.7;
    return c;
  } else if (m == 3){ // GRASS over soil
    float n = fbm(q * 3.4 + uSeed, 4);
    vec3 c = mix(uGrassTint * 0.65, uGrassTint * 1.25, n);
    float blades = vnoise(vec2(q.x * 48.0, q.y * 7.0));
    c *= 0.82 + blades * 0.36;
    c = mix(c, uSoilTint * 0.9, sat(depth * 1.6 - 0.1));
    bump = vec2(blades - 0.5, fbm(q * 9.0, 2) - 0.5) * 0.8;
    rough = 0.88;
    return c;
  } else if (m == 4){ // SNOW
    float n = fbm(q * 2.4 + uSeed, 4);
    vec3 c = uSnowTint * (0.88 + n * 0.22);
    // wind-packed ridges
    float wind = sin(q.x * 3.0 + n * 3.0) * 0.5 + 0.5;
    c *= 0.94 + wind * 0.1;
    // sparkle
    float sp = pow(sat(vnoise(q * 90.0) * 1.6 - 0.55), 6.0);
    c += vec3(1.1, 1.15, 1.3) * sp * 2.4;
    bump = vec2(fbm(q * 6.0 + 7.0, 3) - 0.5, wind - 0.5) * 0.5;
    rough = 0.42;
    return c;
  } else if (m == 5){ // WOOD planks
    float plank = floor(p.x * 1.4 + 0.5);
    float grain = fbm(vec2(p.x * 26.0, plank * 7.0 + p.y * 2.0), 4);
    vec3 base = vec3(0.34, 0.23, 0.14) * (0.72 + hash11(plank) * 0.5);
    vec3 c = base * (0.78 + grain * 0.45);
    float seam = sat(1.0 - abs(fract(p.x * 1.4 + 0.5) - 0.5) * 14.0);
    c *= 1.0 - seam * 0.7;
    ao = 1.0 - seam * 0.5;
    bump = vec2(grain - 0.5, seam * 2.0 - 0.2) * 0.8;
    rough = 0.6;
    return c;
  } else if (m == 6){ // METAL deck
    float rib = sat(sin(p.x * 16.0) * 0.5 + 0.5);
    vec3 c = vec3(0.42, 0.45, 0.50) * (0.7 + rib * 0.6);
    float rust = sat(fbm(q * 5.0 + 17.0, 4) * 1.7 - 0.72);
    c = mix(c, vec3(0.42, 0.20, 0.09), rust * 0.75);
    bump = vec2(cos(p.x * 16.0) * 0.8, 0.0);
    rough = mix(0.22, 0.8, rust);
    return c;
  } else if (m == 7){ // SAND
    float n = fbm(q * 2.8 + uSeed, 4);
    float ripple = sin(q.x * 11.0 + n * 5.0) * 0.5 + 0.5;
    vec3 c = mix(vec3(0.62, 0.52, 0.36), vec3(0.78, 0.68, 0.48), n * 0.6 + ripple * 0.4);
    c *= 0.9 + vnoise(q * 60.0) * 0.2;
    bump = vec2(cos(q.x * 11.0) * 0.5, ripple - 0.5) * 0.5;
    rough = 0.9;
    return c;
  } else if (m == 8){ // ICE
    float n = fbm(q * 3.0 + uSeed, 4);
    vec3 c = mix(vec3(0.55, 0.72, 0.82), vec3(0.78, 0.9, 0.97), n);
    vec2 vo = voronoi(q * 4.0);
    float crack = sat(1.0 - abs(vo.x - 0.05) * 30.0);
    c = mix(c, vec3(0.9, 0.97, 1.0), crack * 0.6);
    bump = vec2(fbm(q * 5.0, 2) - 0.5, 0.0) * 0.3;
    rough = 0.08;
    return c;
  } else { // ASPHALT
    float n = fbm(q * 6.0 + uSeed, 4);
    vec3 c = vec3(0.14, 0.145, 0.155) * (0.8 + n * 0.5);
    float agg = pow(sat(vnoise(q * 38.0) * 1.5 - 0.35), 2.0);
    c += vec3(0.22) * agg * 0.6;
    bump = vec2(agg - 0.3, n - 0.5) * 0.4;
    rough = 0.55;
    return c;
  }
}

void main(){
  float surfY = vSurf.x;
  vec2 N2 = normalize(vSurf.yz);
  float depth = surfY - vPos.y;      // >0 means below the surface
  float mud = vMat.y, wet = vMat.z, rut = vMat.w;

  // ---- grass / snow fringe above the surface line -------------------------
  float alpha = 1.0;
  if (depth < 0.0){
    float up = -depth;                       // metres above the ground
    float fh = vSurf.w;
    float bladeN = fbm(vec2(vPos.x * 26.0 + uSeed, 0.0), 3);
    float blade2 = vnoise(vec2(vPos.x * 74.0, 3.0));
    float h = fh * (0.45 + bladeN * 0.9) * (0.6 + blade2 * 0.7);
    alpha = sat((h - up) * 26.0);
    if (alpha < 0.01) discard;
  }

  // The material id is interpolated across the strip, so a change between two
  // samples switched at the exact midpoint and cut a dead straight vertical
  // seam down the full depth of the bank. Jittering the threshold with noise
  // turns that into an irregular edge the eye reads as a change of ground.
  int m = int(vMat.x + 0.5 + (fbm(vPos * vec2(2.6, 1.7) + 13.0, 2) - 0.5) * 0.85);
  float rough; vec2 bump; float ao;
  vec3 albedo = matColour(m, vPos, max(depth, 0.0), mud, wet, rough, bump, ao);

  // the fringe above the line is vegetation, not soil
  float fringeT = sat(-depth * 7.0);
  if (fringeT > 0.001){
    float bn = fbm(vec2(vPos.x * 9.0 + uSeed, vPos.y * 3.0), 3);
    vec3 veg = uGrassTint * (0.55 + bn * 0.85);
    veg = mix(veg, uGrassTint * vec3(1.25, 1.1, 0.6), sat(bn * 1.6 - 0.7));
    if (uSnowAmount > 0.3) veg = mix(veg, uSnowTint, sat(uSnowAmount * 1.2));
    // tips catch light
    veg *= 0.8 + sat(-depth * 5.0) * 0.6;
    albedo = mix(albedo, veg, sat(fringeT * 1.4));
    rough = mix(rough, 0.9, fringeT);
  }

  // ---- tyre ruts -----------------------------------------------------------
  if (rut > 0.001){
    float r = sat(rut / 0.22);
    // churned, darker, wetter
    albedo = mix(albedo, albedo * vec3(0.52, 0.47, 0.45), r * 0.85);
    rough = mix(rough, 0.08, r * 0.8);
    ao *= 1.0 - r * 0.35;
    float churn = fbm(vPos * 16.0 + uSeed, 3);
    albedo *= 0.85 + churn * 0.4 * r;
    bump += vec2(churn - 0.5, 0.3) * r * 1.5;
  }

  // ---- mud wetness ---------------------------------------------------------
  float wetness = sat(wet * (0.35 + mud * 0.9) + sat(rut / 0.2) * 0.4);
  albedo *= mix(1.0, 0.62, wetness * 0.8);
  rough = mix(rough, 0.05, wetness * 0.75);

  // ---- topsoil crust -------------------------------------------------------
  if (depth > 0.02 && depth < 0.42){
    float t = sat((depth - 0.02) / 0.40);
    vec3 crust = albedo * mix(1.06, 0.55, t);
    crust = mix(crust, uSoilTint * 0.42, t * 0.5);
    albedo = mix(albedo, crust, 0.9);
    ao *= mix(1.0, 0.72, t);
  }

  // ---- subsurface strata deep below the topsoil ---------------------------
  if (depth > 0.22){
    float t = sat((depth - 0.22) / 1.1);
    float bandN = fbm(vec2(vPos.x * 0.6 + uSeed, vPos.y * 1.8), 4);
    vec3 sub = mix(uSoilTint * 0.38, uRockTint * 0.60, sat(bandN * 1.5 - 0.1));
    float band = sin(vPos.y * 3.2 + bandN * 5.0) * 0.5 + 0.5;
    float band2 = sin(vPos.y * 11.0 + bandN * 9.0) * 0.5 + 0.5;
    // vertical erosion channels down the face, which is what stops a tall
    // cut from reading as one flat sheet of colour
    float flute = fbm(vec2(vPos.x * 5.5 + 41.0, vPos.y * 0.35), 3);
    sub *= 0.52 + band * 0.62 + band2 * 0.16;
    sub *= 0.82 + flute * 0.42;
    // pebble seams and roots near the top of the cut
    float roots = sat(fbm(vPos * vec2(5.0, 9.0) + 71.0, 3) * 1.8 - 0.9) * (1.0 - t);
    sub = mix(sub, uSoilTint * 0.3, roots * 0.6);
    albedo = mix(albedo, sub, t * 0.95);
    ao *= mix(1.0, 0.30, t);
    rough = mix(rough, 0.9, t);
  }
  // snow dusting from the biome, on upward faces
  if (uSnowAmount > 0.01 && m != 4){
    float face = sat(N2.y * 1.4 - 0.1);
    float cover = sat(uSnowAmount * 1.4 * face - sat(depth * 2.0) - rut * 3.0);
    float n = fbm(vPos * 7.0 + 51.0, 3);
    cover *= sat(n * 1.6 - 0.15);
    albedo = mix(albedo, uSnowTint * 0.96, sat(cover));
    rough = mix(rough, 0.45, sat(cover));
  }

  // ---- lighting ------------------------------------------------------------
  vec2 nb = N2 + bump * 0.22 * (1.0 - sat(depth * 0.8));
  vec3 N = normalize(vec3(nb, 0.85 + 0.3 * (1.0 - length(bump) * 0.2)));
  vec3 L = normalize(vec3(uSunDir.xy, max(uSunDir.z, 0.18)));
  float ndl = dot(N, L);
  // soft terminator + a little translucency through the fringe
  float diff = sat(ndl) * 0.88 + sat(ndl * 0.5 + 0.5) * 0.3;
  // self-shadow: ground below the surface receives less sky
  float skyOcc = mix(1.0, 0.25, sat(depth * 0.7));
  vec3 ambient = mix(uGroundCol, uSkyCol, sat(N.y * 0.5 + 0.5)) * skyOcc * ao;

  vec3 col = albedo * (ambient * 0.95 + uSunCol * diff * 1.05);

  // specular (wet mud, ice, metal)
  vec3 V = vec3(0.0, 0.0, 1.0);
  vec3 H = normalize(L + V);
  float shin = mix(4.0, 220.0, pow(1.0 - rough, 1.6));
  float spec = pow(sat(dot(N, H)), shin) * (1.0 - rough * 0.85);
  col += uSunCol * spec * (0.5 + wetness * 2.4);
  // sky reflection on wet surfaces
  col += uSkyCol * pow(1.0 - sat(N.z), 3.0) * wetness * 0.55;

  // ---- headlight -----------------------------------------------------------
  // At night the ambient alone leaves the trail unreadable, and a lamp drawn
  // on the bike that lights nothing is worse than no lamp. This throws a warm
  // cone down the trail that moves with the machine.
  if (uLampCol.r + uLampCol.g + uLampCol.b > 0.002){
    vec2 toP = vPos - uLamp.xy;
    float dist = length(toP) + 0.001;
    vec2 ld = toP / dist;
    float ca = dot(ld, uLamp.zw);
    // a tight core inside a wide spill, both soft-edged: a single power term
    // gave the beam a razor boundary that looked stencilled on
    float cone = smoothstep(0.55, 0.985, ca) * 0.85 + smoothstep(0.02, 0.72, ca) * 0.24;
    float atten = 1.0 / (1.0 + dist * dist * 0.035);
    float lam = sat(dot(N, vec3(-ld * 0.9, 0.5)));
    // through the albedo, so dark mud stays dark and only snow goes bright.
    // Added straight to the colour it blew the snow out to flat white.
    vec3 beam = uLampCol * cone * atten * (0.18 + lam * 0.9);
    col += albedo * beam * (1.0 - sat(depth * 0.5) * 0.45);
    // Run only through the albedo, the beam lit nothing at all on the dark
    // wet ground of the harbour trail. A small term that does not depend on
    // albedo keeps the cone visible whatever it lands on, and wet ground
    // throws more of it straight back at the camera.
    col += beam * (0.12 + wetness * 0.34);
  }

  // rim light along the top edge: catches the sun and separates from the sky
  if (depth < 0.22 && depth > -0.5){
    float rim = sat(1.0 - abs(depth) * 4.5);
    col += uSunCol * rim * 0.35 * sat(0.3 + N2.y);
    // After dark there is no sun to catch and the trail went to a flat black
    // silhouette you could not read. The sky itself picks out the lip.
    col += uSkyCol * rim * uNight * 0.75 * sat(0.3 + N2.y);
  }

  // contact shadow right under the lip of vegetation
  col *= 1.0 - sat(0.16 - depth) * 1.6 * step(0.0, depth) * sat(0.3 + vSurf.w * 3.0);

  // Depth AO. A cut bank below the trail is in shadow, but shadow is lit by
  // the sky, not by nothing: crushing it to black threw away every stratum
  // the material above spends its time drawing, and a tall cut turned the
  // bottom half of the screen into one dead slab. Keep a sky-lit floor that
  // carries the albedo through, and the trail line still wins on contrast.
  float deep = sat((depth - 0.35) / 2.8);
  col *= mix(1.0, 0.17, deep);
  col += albedo * mix(uSkyCol, uHaze, 0.45) * deep * 0.17;
  // a little light bounces back off the far wall of the cut
  col += uHaze * deep * 0.035 * (0.55 + 0.45 * sin(vPos.x * 0.9 + vPos.y * 1.7));

  // ---- a whisper of aerial perspective -------------------------------------
  col = mix(col, uHaze, uFog * 0.035);

  oCol = vec4(col, alpha);
}`;

export class TerrainRenderer {
  constructor(glc, maxSamples = 2600) {
    this.glc = glc;
    const gl = glc.gl;
    this.prog = glc.program(TERRAIN_VS, TERRAIN_FS, 'terrain');
    this.max = maxSamples * 2;
    this.pos = new Float32Array(this.max * 2);
    this.surf = new Float32Array(this.max * 4);
    this.mat = new Float32Array(this.max * 4);
    this.bPos = glc.buffer(null, gl.DYNAMIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.bPos); gl.bufferData(gl.ARRAY_BUFFER, this.max * 8, gl.DYNAMIC_DRAW);
    this.bSurf = glc.buffer(null, gl.DYNAMIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.bSurf); gl.bufferData(gl.ARRAY_BUFFER, this.max * 16, gl.DYNAMIC_DRAW);
    this.bMat = glc.buffer(null, gl.DYNAMIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.bMat); gl.bufferData(gl.ARRAY_BUFFER, this.max * 16, gl.DYNAMIC_DRAW);
    this.vao = glc.vao([
      { loc: 0, buffer: this.bPos, size: 2 },
      { loc: 1, buffer: this.bSurf, size: 4 },
      { loc: 2, buffer: this.bMat, size: 4 },
    ], null);
    this.count = 0;
  }

  build(terrain, cam, biome) {
    const x0 = cam.left - 4, x1 = cam.right + 4;
    const span = x1 - x0;
    const px = cam.vw;
    // roughly one sample every 3 screen pixels, clamped
    let samples = Math.min(this.max / 2 - 2, Math.max(64, Math.ceil(px / 3)));
    const step = span / (samples - 1);
    const bottom = cam.bottom - 2;
    const fringeBase = biome && biome.fringe !== undefined ? biome.fringe : 0.16;
    let k = 0;
    for (let i = 0; i < samples; i++) {
      const x = x0 + i * step;
      const h = terrain.heightAt(x);
      const n = terrain.normalAt(x);
      const mat = terrain.matAt(x);
      const mud = terrain.mudAt(x);
      const wet = terrain.wetAt(x);
      const rut = Math.max(0, terrain.rutAt(x));
      // fringe only where it makes sense (grass/dirt/snow, flat-ish, no rut)
      let fringe = fringeBase;
      if (mat === 2 || mat === 5 || mat === 6 || mat === 8 || mat === 9) fringe *= 0.12;
      if (mat === 1) fringe *= 0.25;
      fringe *= Math.max(0, n[1] - 0.35) / 0.65;
      fringe *= 1 - clamp01(rut / 0.1) * 0.85;
      const top = h + fringe * 1.4;

      const o2 = k * 2, o4 = k * 4;
      this.pos[o2] = x; this.pos[o2 + 1] = top;
      this.surf[o4] = h; this.surf[o4 + 1] = n[0]; this.surf[o4 + 2] = n[1]; this.surf[o4 + 3] = fringe;
      this.mat[o4] = mat; this.mat[o4 + 1] = mud; this.mat[o4 + 2] = wet; this.mat[o4 + 3] = rut;
      k++;
      const p2 = k * 2, p4 = k * 4;
      this.pos[p2] = x; this.pos[p2 + 1] = Math.min(bottom, h - 0.5);
      this.surf[p4] = h; this.surf[p4 + 1] = n[0]; this.surf[p4 + 2] = n[1]; this.surf[p4 + 3] = fringe;
      this.mat[p4] = mat; this.mat[p4 + 1] = mud; this.mat[p4 + 2] = wet; this.mat[p4 + 3] = rut;
      k++;
    }
    this.count = k;
  }

  draw(view, env, biome) {
    if (this.count < 4) return;
    const gl = this.glc.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.bPos); gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.pos, 0, this.count * 2);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.bSurf); gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.surf, 0, this.count * 4);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.bMat); gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.mat, 0, this.count * 4);
    const p = this.prog.use();
    p.set('uView', view);
    p.set('uSunDir', env.sunDir);
    p.set('uSunCol', env.sunCol);
    p.set('uSkyCol', env.skyCol);
    p.set('uGroundCol', env.groundCol);
    p.set('uHaze', env.groundHaze);
    p.set('uTime', env.time);
    p.set('uFog', env.fog);
    p.set('uNight', env.night);
    p.set('uRockTint', biome.rock);
    p.set('uSoilTint', biome.soil);
    p.set('uGrassTint', biome.grass);
    p.set('uSnowTint', env.snowCol);
    p.set('uSnowAmount', biome.snowCover || 0);
    p.set('uDetail', biome.detail || 1);
    p.set('uSeed', env.seed * 7.31);
    p.set('uLamp', env.lamp);
    p.set('uLampCol', env.lampCol);
    this.glc.blend('alpha');
    this.glc.bindVAO(this.vao);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, this.count);
    this.glc.drawCalls++;
  }
}
