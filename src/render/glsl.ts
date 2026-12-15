// Shared GLSL snippets: hashes, gradient/value noise, fbm, periodic (tileable) variants, voronoi.
export const NOISE_GLSL = /* glsl */ `
#ifndef MR_NOISE
#define MR_NOISE
float hash12(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
float hash13(vec3 p3) { p3 = fract(p3 * 0.1031); p3 += dot(p3, p3.zyx + 31.32); return fract((p3.x + p3.y) * p3.z); }
vec2 hash22(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973)); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.xx + p3.yz) * p3.zy); }
float vnoise(vec2 p) {
  vec2 i = floor(p), f = fract(p); vec2 u = f * f * (3.0 - 2.0 * f);
  float a = hash12(i), b = hash12(i + vec2(1.0, 0.0)), c = hash12(i + vec2(0.0, 1.0)), d = hash12(i + vec2(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y) * 2.0 - 1.0;
}
float gnoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  vec2 ga = hash22(i) * 2.0 - 1.0, gb = hash22(i + vec2(1.0, 0.0)) * 2.0 - 1.0;
  vec2 gc = hash22(i + vec2(0.0, 1.0)) * 2.0 - 1.0, gd = hash22(i + vec2(1.0, 1.0)) * 2.0 - 1.0;
  float va = dot(ga, f), vb = dot(gb, f - vec2(1.0, 0.0)), vc = dot(gc, f - vec2(0.0, 1.0)), vd = dot(gd, f - vec2(1.0, 1.0));
  return (va + u.x * (vb - va) + u.y * (vc - va) + u.x * u.y * (va - vb - vc + vd)) * 1.6;
}
float fbm2(vec2 p, int oct) {
  float s = 0.0, a = 0.5;
  for (int i = 0; i < 8; i++) { if (i >= oct) break; s += a * gnoise(p); p = mat2(1.6, 1.2, -1.2, 1.6) * p; a *= 0.5; }
  return s;
}
// ---- periodic variants (period in lattice cells) ----
vec2 hashP(vec2 i, vec2 per) { return hash22(mod(i, per)); }
float gnoiseP(vec2 p, vec2 per) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  vec2 ga = hashP(i, per) * 2.0 - 1.0, gb = hashP(i + vec2(1.0, 0.0), per) * 2.0 - 1.0;
  vec2 gc = hashP(i + vec2(0.0, 1.0), per) * 2.0 - 1.0, gd = hashP(i + vec2(1.0, 1.0), per) * 2.0 - 1.0;
  float va = dot(ga, f), vb = dot(gb, f - vec2(1.0, 0.0)), vc = dot(gc, f - vec2(0.0, 1.0)), vd = dot(gd, f - vec2(1.0, 1.0));
  return (va + u.x * (vb - va) + u.y * (vc - va) + u.x * u.y * (va - vb - vc + vd)) * 1.6;
}
float fbmP(vec2 p, vec2 per, int oct) {
  float s = 0.0, a = 0.5;
  for (int i = 0; i < 8; i++) { if (i >= oct) break; s += a * gnoiseP(p, per); p = p * 2.0 + vec2(17.13, 9.71) * float(i + 1); per *= 2.0; a *= 0.5; }
  return s;
}
float ridgedP(vec2 p, vec2 per, int oct) {
  float s = 0.0, a = 0.5, w = 1.0;
  for (int i = 0; i < 8; i++) {
    if (i >= oct) break;
    float n = 1.0 - abs(gnoiseP(p, per)); n *= n; n *= w; w = clamp(n * 1.5, 0.0, 1.0);
    s += a * n; p = p * 2.0 + vec2(5.3, 11.7) * float(i + 1); per *= 2.0; a *= 0.5;
  }
  return s;
}
// returns F1, F2 and a cell hash
vec3 voronoiP(vec2 p, vec2 per) {
  vec2 i = floor(p), f = fract(p);
  float f1 = 8.0, f2 = 8.0, id = 0.0;
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    vec2 g = vec2(float(x), float(y));
    vec2 o = hashP(i + g, per);
    vec2 r = g + o - f;
    float d = length(r);
    if (d < f1) { f2 = f1; f1 = d; id = hash12(mod(i + g, per) + 0.37); } else if (d < f2) { f2 = d; }
  }
  return vec3(f1, f2, id);
}
#endif
`;
