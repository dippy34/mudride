// ---------------------------------------------------------------------------
// MUDRIDE — sky, atmosphere and far background
//
// One full-screen pass: analytic atmospheric scattering, sun/moon, two cloud
// decks with self-shadowing, stars, aurora, and up to five parallax terrain
// bands with aerial perspective. Everything is driven by the environment state
// so each trail reads as its own time of day and weather.
// ---------------------------------------------------------------------------
import { fsShader, FS_TRI_VS } from './gl.js';

const SKY_FS = fsShader(/* glsl */`
uniform vec2  uRes;
uniform float uTime;
uniform vec3  uCam;          // x, y, worldHeight
uniform float uAspect;
uniform vec3  uSunDir;       // normalized 3d-ish: xz plane is horizon, y up
uniform vec3  uSunCol;
uniform vec3  uZenith;
uniform vec3  uHorizon;
uniform vec3  uGroundHaze;
uniform float uCloud;        // 0..1 coverage
uniform float uCloudAlt;
uniform float uFog;
uniform float uNight;        // 0 day .. 1 night
uniform float uMoon;
uniform float uAurora;
uniform float uStars;
uniform float uExposure;
uniform vec3  uLayerCol[5];
uniform vec4  uLayerParam[5]; // x: parallax, y: baseHeight(screen), z: amp, w: detail/type
uniform float uLayerCount;
uniform float uSnowLine;
uniform float uSnowAmt;
uniform vec3  uSnowCol;
uniform float uHazePow;
uniform float uSeed;
uniform float uWind;

// ---- atmosphere -----------------------------------------------------------
vec3 atmosphere(vec3 rd, vec3 sd){
  float h = sat(rd.y * 0.5 + 0.5);
  // The camera only sees a narrow band of sky, so rd.y never gets far above
  // zero. Scaling it before the gradient and tightening the horizon term is
  // what stops the whole sky reading as one flat wash of haze.
  float up = sat(rd.y * 1.75);
  float horizon = pow(1.0 - sat(rd.y * 2.7), 4.0);
  vec3 col = mix(uHorizon, uZenith, pow(up, 0.52));
  // forward Mie scattering around the sun
  float mu = dot(rd, sd);
  float mie = pow(sat(mu * 0.5 + 0.5), 10.0);
  float glow = pow(sat(mu), 8.0);
  col += uSunCol * (mie * 0.42 + glow * 0.9) * (1.0 - uNight * 0.75);
  // Warm band at the horizon. This used to be a uniform wash across the whole
  // sky, which is what flattened every scene to grey cream. A real low sun
  // lights the horizon it is standing on and leaves the opposite side blue,
  // so the band is weighted by how close the ray is to the sun's azimuth.
  float lowSun = sat(1.0 - sd.y * 2.2);
  float azim = sat(dot(normalize(vec3(rd.x, 0.0, rd.z)), normalize(vec3(sd.x, 0.0, sd.z))) * 0.5 + 0.5);
  float side = 0.22 + 0.78 * pow(azim, 1.6);
  col += uGroundHaze * horizon * (0.16 + lowSun * 0.62) * side;
  return col;
}

// ---- clouds ---------------------------------------------------------------
float cloudShape(vec2 p, float cov, float detail){
  float f = fbm(p, 5);
  f += 0.26 * fbm(p * 4.3 + vec2(uTime * 0.02, 0.0), 3) * detail;
  float c = sat((f - (1.0 - cov) * 0.97) / max(0.06, cov * 0.72));
  return c * c * (3.0 - 2.0 * c);
}

vec4 cloudLayer(vec3 rd, vec3 sd, float alt, float cov, float scale, float speed, float detail){
  if (rd.y <= 0.012) return vec4(0.0);
  float t = alt / rd.y;
  if (t > 900.0) return vec4(0.0);
  // Dome mapping, not a ground plane. Over a field of view this narrow any
  // depth term in the horizontal coordinate turns lines of constant u into
  // rays through the vanishing point, and the deck comes out as a radial fan
  // of streaks. Azimuth across, elevation down, and the clouds stay clouds.
  float py = max(rd.y, 0.05);
  float ang = atan(rd.x, max(rd.z, 0.05));
  // py * 2.0 saturated at 30 degrees up, which collapsed the whole upper sky
  // onto one row of the noise and drew it as vertical streaks. Keep the
  // mapping monotonic across everything the camera can actually see.
  float el = pow(1.0 - sat(py * 1.05), 1.5);
  // Frequency matters more than mapping here. At the old constants the whole
  // sky spanned about half a noise cell, so one lobe of the fbm filled the
  // frame as a single pale wedge with its interpolation lattice showing as
  // diamonds. These put five or six cloud masses across the sky, which is
  // what makes a deck read as a deck.
  vec2 p = vec2(ang * 17.0, el * 14.0) * alt * scale * 6.0;
  p += vec2(uTime * speed * uWind, uTime * speed * 0.21) + uSeed * 31.0;
  float d = cloudShape(p, cov, detail);
  if (d < 0.004) return vec4(0.0);
  // cheap self-shadowing: sample toward the sun
  float lit = 0.0;
  vec2 step = normalize(sd.xz + vec2(0.001)) * 0.55;
  lit += cloudShape(p + step * 1.0, cov, detail) * 0.5;
  lit += cloudShape(p + step * 2.4, cov, detail) * 0.3;
  lit += cloudShape(p + step * 4.5, cov, detail) * 0.2;
  float shade = exp(-lit * 2.5);
  vec3 bright = mix(uZenith * 1.1, uSunCol * 1.5, 0.55) * (0.55 + 0.75 * shade);
  vec3 dark = mix(uHorizon * 0.55, uZenith * 0.55, 0.5) * (0.42 + uNight * 0.1);
  vec3 c = mix(dark, bright, shade);
  // silver lining when looking near the sun
  float rim = pow(sat(dot(rd, sd)), 16.0) * shade;
  c += uSunCol * rim * 1.4;
  // Below this the elevation term is clamped and the deck would smear into
  // vertical streaks, so it is fully gone before the clamp can show. The
  // ridge bands cover the strip it leaves.
  float fade = sat((rd.y - 0.035) * 10.0);
  return vec4(c, d * fade);
}

// ---- stars ----------------------------------------------------------------
vec3 stars(vec3 rd){
  if (rd.y < 0.0) return vec3(0.0);
  vec2 uv = rd.xz / max(rd.y * 0.6 + 0.4, 0.02);
  vec3 acc = vec3(0.0);
  for (int i = 0; i < 2; i++){
    float sc = 90.0 * (1.0 + float(i) * 2.3);
    vec2 g = uv * sc;
    vec2 id = floor(g);
    vec2 f = fract(g) - 0.5;
    vec3 h = hash32(id + float(i) * 13.0);
    if (h.z > 0.955 - float(i) * 0.012){
      vec2 off = (h.xy - 0.5) * 0.7;
      float d = length(f - off);
      float tw = 0.65 + 0.35 * sin(uTime * (1.4 + h.x * 3.0) + h.y * 20.0);
      float b = exp(-d * d * 420.0) * tw;
      vec3 tint = mix(vec3(0.75,0.85,1.0), vec3(1.0,0.86,0.7), h.x);
      acc += tint * b * (1.4 - float(i) * 0.5);
    }
  }
  // milky band
  float band = exp(-pow((rd.y - 0.45) * 3.2, 2.0)) * sat(fbm(uv * 3.0, 4) * 1.6 - 0.35);
  acc += vec3(0.55,0.6,0.85) * band * 0.22;
  return acc * sat(rd.y * 3.0);
}

vec3 aurora(vec3 rd){
  if (rd.y < 0.05) return vec3(0.0);
  vec3 acc = vec3(0.0);
  for (int i = 0; i < 3; i++){
    float fi = float(i);
    float y = 0.30 + fi * 0.14;
    float w = 0.10 + fi * 0.035;
    float x = rd.x * 2.4 + fbm(vec2(rd.x * 1.4 + uTime * 0.07 + fi * 4.0, uTime * 0.05), 4) * 1.6;
    float curtain = exp(-pow((rd.y - y - sin(x * 1.3) * 0.055) / w, 2.0));
    float ray = sat(fbm(vec2(x * 3.2, rd.y * 6.0 - uTime * 0.25 + fi * 7.0), 4) * 1.7 - 0.25);
    vec3 c = mix(vec3(0.18,1.0,0.55), vec3(0.35,0.5,1.0), sat(rd.y * 1.6 - fi * 0.2));
    acc += c * curtain * ray * (0.6 - fi * 0.13);
  }
  return acc;
}

// ---- parallax ridges ------------------------------------------------------
// Each band is a procedural skyline. Returns coverage 0..1 for this pixel and
// writes the shaded colour.
float ridgeLine(float x, float amp, float detail, float seed){
  float h = fbm(vec2(x * 0.35 + seed, seed * 2.0), 5) * 1.5 - 0.25;
  h += ridge(vec2(x * 0.9 + seed * 3.0, 7.0), 4) * 0.85;
  h += fbm(vec2(x * 3.1 + seed * 5.0, 3.0), 3) * 0.28 * detail;
  // Occasional higher summits. Cubed and unclamped, this term every so often
  // threw up a needle that ran clean off the top of the screen; hazed almost
  // to sky colour it read as a smoke plume hanging in the air rather than as
  // a mountain. Squared, scaled down and capped, it gives a summit with
  // shoulders that stays inside the frame.
  h += pow(sat(fbm(vec2(x * 0.18 + seed, 11.0), 3) * 1.25), 2.0) * 0.55;
  return min(h, 2.0) * amp;
}

void main(){
  vec2 uv = vUV;
  vec2 ndc = uv * 2.0 - 1.0;

  // view ray: screen maps to a dome. y up, x right, z into the screen.
  float elev = ndc.y * 0.52 + 0.06;
  float azim = ndc.x * 0.42 * uAspect;
  vec3 rd = normalize(vec3(sin(azim), elev, cos(azim) * 0.55 + 0.45));
  vec3 sd = normalize(uSunDir);

  vec3 col = atmosphere(rd, sd);

  // night sky
  if (uNight > 0.01){
    vec3 st = stars(rd) * uStars * uNight;
    col += st;
    if (uAurora > 0.01) col += aurora(rd) * uAurora * uNight;
    // moon
    if (uMoon > 0.01){
      vec3 md = normalize(vec3(-sd.x, abs(sd.y) * 0.8 + 0.25, -sd.z));
      float d = distance(rd, md);
      float disc = sat(1.0 - smoothstep(0.016, 0.020, d));
      float craters = fbm((rd.xz - md.xz) * 190.0, 4);
      col += vec3(0.95,0.95,0.88) * disc * (0.8 + craters * 0.5) * uMoon * 2.0;
      col += vec3(0.6,0.7,0.95) * exp(-d * 22.0) * 0.30 * uMoon;
    }
  }

  // sun disc
  float sunD = distance(rd, sd);
  float disc = 1.0 - smoothstep(0.012, 0.0155, sunD);
  col += uSunCol * disc * 14.0 * (1.0 - uNight);
  col += uSunCol * exp(-sunD * 9.0) * 0.5 * (1.0 - uNight);

  // cloud decks (high cirrus + main deck)
  vec4 hi = cloudLayer(rd, sd, 1.0, sat(uCloud * 0.62 + 0.05), 0.055, 0.010, 0.5);
  col = mix(col, hi.rgb, hi.a * 0.38);
  vec4 lo = cloudLayer(rd, sd, uCloudAlt, uCloud, 0.028, 0.022, 1.0);
  col = mix(col, lo.rgb, lo.a);

  // ---- parallax terrain bands ---------------------------------------------
  // Whatever the sky ended up being — gradient, clouds, sun glow — is what the
  // far ranges have to sit against. Anchoring them to it keeps the depth order
  // right in every biome, instead of trusting a hand-picked pale grey that can
  // come out brighter than the sky behind it.
  vec3 skyBehind = col;
  int count = int(uLayerCount);
  for (int i = 0; i < 5; i++){
    if (i >= count) break;
    vec4 pr = uLayerParam[i];
    float px = (uCam.x * pr.x) * 0.02 + float(i) * 37.0 + uSeed;
    float sx = ndc.x * uAspect * (0.9 + pr.x * 0.6) + px;
    float base = pr.y - uCam.y * pr.x * 0.0035;
    float h = base + ridgeLine(sx, pr.z, pr.w, float(i) * 11.0 + uSeed * 3.0);
    float edge = fwidth(ndc.y) * 1.2;
    float cover = 1.0 - smoothstep(h - edge, h + edge, ndc.y);
    if (cover > 0.001){
      vec3 lc = uLayerCol[i];
      // shade: lit on the sun-facing slope
      float slope = (ridgeLine(sx + 0.02, pr.z, pr.w, float(i) * 11.0 + uSeed * 3.0) - h) / 0.02;
      float lit = sat(0.5 + slope * sign(sd.x) * 0.55);
      lc *= 0.66 + lit * 0.46;
      lc += uSunCol * pow(lit, 3.0) * 0.15 * (1.0 - uNight);
      // Gullies and shoulders. One flat colour per band is what made every
      // range in every biome read as a cardboard cut-out; this gives the
      // slope some form without costing another draw.
      float below = sat((h - ndc.y) * 1.9);
      float gul = fbm(vec2(sx * 7.0, below * 2.2 + 5.0), 3);
      float spur = ridge(vec2(sx * 3.4 + 19.0, 2.0), 3);
      lc *= 0.84 + gul * 0.26 + spur * 0.10;
      lc *= 1.0 - below * 0.16;   // the foot of a range sits in its own shade

      // snow caps on the upper slopes of far ranges
      float snowT = sat((ndc.y - uSnowLine) * 9.0);
      float snowN = sat(fbm(vec2(sx * 5.0, ndc.y * 14.0), 3) * 1.5 - 0.25);
      float snowBand = sat(1.0 - pr.x * 3.0);   // only the far ranges
      lc = mix(lc, uSnowCol * (0.82 + lit * 0.55), sat(snowT * snowN) * snowBand * uSnowAmt);
      // aerial perspective: distant bands converge on the sky behind them,
      // staying a touch darker so the ridge line still reads
      float depth = 1.0 - pr.x;
      vec3 haze = mix(skyBehind * 0.80, uGroundHaze, 0.18) * (0.92 + uFog * 0.14);
      // The top of a far summit is seen through far more air than its foot,
      // so it has to converge on the sky faster the higher it climbs. Without
      // this a tall distant band came out brighter than the sky behind it and
      // floated there as a pale shape instead of receding.
      // Against a dark night sky a far band only has to keep a few per cent of
      // its own colour to float there as a pale shape, so the climb term has
      // to take it essentially all the way to the sky.
      float climb = sat((ndc.y - base) * 1.6);
      float hz = pow(depth, uHazePow) * (0.50 + uFog * 0.34 + uNight * 0.22) + climb * depth * 0.75;
      lc = mix(lc, haze, sat(hz));
      // a thin fog shelf hugging the base of each band
      float band = sat((h - ndc.y) * 3.4);
      lc = mix(lc, haze, sat(0.26 - band * 0.95) * (0.12 + uFog * 0.48));
      col = mix(col, lc, cover);
    }
  }

  // ground-level haze lifting from the valley floor, broken up so the strip
  // below the last ridge is not one flat wash of colour
  float lowFog = sat((-ndc.y - 0.18) * 1.3) * uFog;
  vec3 valley = mix(uGroundHaze, uHorizon, 0.4);
  float vn = fbm(vec2(ndc.x * uAspect * 2.6 + uCam.x * 0.012 + uSeed, ndc.y * 5.0), 4);
  valley *= 0.80 + vn * 0.40;
  col = mix(col, valley, lowFog * 0.28);

  oCol = vec4(col * uExposure, 1.0);
}
`);

export class Sky {
  constructor(glc) {
    this.glc = glc;
    this.prog = glc.program(FS_TRI_VS, SKY_FS, 'sky');
  }
  draw(env, cam) {
    const p = this.prog.use();
    const g = this.glc;
    p.set('uRes', [g.canvas.width, g.canvas.height]);
    p.set('uTime', env.time);
    p.set('uCam', [cam.vx, cam.vy, cam.worldHeight]);
    p.set('uAspect', cam.vw / cam.vh);
    p.set('uSunDir', env.sunDir3);
    p.set('uSunCol', env.sunCol);
    p.set('uZenith', env.zenith);
    p.set('uHorizon', env.horizon);
    p.set('uGroundHaze', env.groundHaze);
    p.set('uCloud', env.cloud);
    p.set('uCloudAlt', env.cloudAlt);
    p.set('uFog', env.fog);
    p.set('uNight', env.night);
    p.set('uMoon', env.moon);
    p.set('uAurora', env.aurora);
    p.set('uStars', env.stars);
    p.set('uExposure', env.skyExposure);
    p.set('uSnowLine', env.snowLine);
    p.set('uSnowAmt', env.biome?.snowPeaks ?? 0.7);
    p.set('uSnowCol', env.snowCol);
    p.set('uHazePow', env.hazePow);
    p.set('uSeed', env.seed);
    p.set('uWind', env.wind);
    const lc = new Float32Array(15), lp = new Float32Array(20);
    for (let i = 0; i < 5; i++) {
      const L = env.layers[i];
      if (!L) break;
      lc[i * 3] = L.col[0]; lc[i * 3 + 1] = L.col[1]; lc[i * 3 + 2] = L.col[2];
      lp[i * 4] = L.parallax; lp[i * 4 + 1] = L.base; lp[i * 4 + 2] = L.amp; lp[i * 4 + 3] = L.detail;
    }
    this.glc.gl.uniform3fv(p.loc('uLayerCol'), lc);
    this.glc.gl.uniform4fv(p.loc('uLayerParam'), lp);
    p.set('uLayerCount', Math.min(5, env.layers.length));
    this.glc.blend('none');
    this.glc.fsTri();
  }
}
