// ---------------------------------------------------------------------------
// MUDRIDE — environment state: time of day, weather, biome palettes
// ---------------------------------------------------------------------------
import { clamp, clamp01, lerp, mixc, smoothstep, hex2rgb, TAU } from '../core/math.js';

// Sun colour across the day, sampled from a hand-tuned ramp.
const SUN_RAMP = [
  [0.00, [0.05, 0.07, 0.14]],   // deep night
  [0.18, [0.10, 0.12, 0.22]],
  [0.24, [0.95, 0.42, 0.20]],   // sunrise
  [0.30, [1.00, 0.72, 0.46]],
  [0.40, [1.00, 0.92, 0.80]],
  [0.50, [1.00, 0.98, 0.93]],   // noon
  [0.62, [1.00, 0.93, 0.80]],
  [0.72, [1.00, 0.66, 0.38]],   // golden
  [0.78, [0.98, 0.38, 0.22]],   // sunset
  [0.84, [0.30, 0.20, 0.30]],
  [1.00, [0.05, 0.07, 0.14]],
];

// These feed a filmic tonemap, which pulls everything toward mid grey. Values
// authored at "about right on screen" came out of it as a flat wash, so the
// ramps below are deliberately over-saturated at the source.
const ZEN_RAMP = [
  [0.00, [0.010, 0.016, 0.055]],
  [0.20, [0.015, 0.028, 0.090]],
  [0.27, [0.055, 0.130, 0.430]],
  [0.38, [0.070, 0.255, 0.720]],
  [0.50, [0.060, 0.270, 0.840]],
  [0.65, [0.075, 0.250, 0.720]],
  [0.76, [0.135, 0.170, 0.530]],
  [0.84, [0.040, 0.055, 0.195]],
  [1.00, [0.010, 0.016, 0.055]],
];

const HOR_RAMP = [
  [0.00, [0.028, 0.038, 0.090]],
  [0.20, [0.070, 0.058, 0.125]],
  [0.26, [0.900, 0.270, 0.140]],
  [0.33, [1.020, 0.600, 0.300]],
  [0.45, [0.560, 0.780, 1.000]],
  [0.55, [0.580, 0.800, 1.020]],
  [0.70, [1.020, 0.620, 0.300]],
  [0.78, [1.000, 0.280, 0.130]],
  [0.86, [0.165, 0.095, 0.205]],
  [1.00, [0.028, 0.038, 0.090]],
];

function ramp(r, t) {
  t = (t % 1 + 1) % 1;
  for (let i = 0; i < r.length - 1; i++) {
    if (t >= r[i][0] && t <= r[i + 1][0]) {
      const f = (t - r[i][0]) / (r[i + 1][0] - r[i][0]);
      return mixc(r[i][1], r[i + 1][1], f);
    }
  }
  return r[r.length - 1][1];
}

export class Env {
  constructor() {
    this.time = 0;
    this.tod = 0.42;            // 0..1 time of day
    this.todSpeed = 0;
    this.cloud = 0.35;
    this.cloudAlt = 1.4;
    // bike headlight, filled in each frame by the game: xy lamp position,
    // zw unit beam direction, and the colour already scaled by intensity
    this.lamp = [0, 0, 1, 0];
    this.lampCol = [0, 0, 0];
    this.fog = 0.25;
    this.wind = 1;
    this.rain = 0;
    this.snowFall = 0;
    this.lightning = 0;
    this.lightningTimer = 4;
    this.aurora = 0;
    this.seed = 1;
    this.biome = null;
    this.gripScale = 1;
    this.windGust = 0;
    this.layers = [];
    this.update(0);
  }

  applyBiome(b, seed = 1) {
    this.biome = b;
    this.seed = seed;
    this.tod = b.tod ?? 0.42;
    this.todSpeed = b.todSpeed ?? 0;
    this.cloud = b.cloud ?? 0.35;
    this.cloudAlt = b.cloudAlt ?? 1.4;
    this.fog = b.fog ?? 0.25;
    this.rain = b.rain ?? 0;
    this.snowFall = b.snow ?? 0;
    this.aurora = b.aurora ?? 0;
    this.wind = b.wind ?? 1;
    this.layers = (b.layers || DEFAULT_LAYERS).map((l) => ({ ...l, col: Array.isArray(l.col) ? l.col.slice() : hex2rgb(l.col) }));
    // Four bands leave a dead strip of flat haze between the lowest ridge and
    // the trail — a tan slab straight across the middle of the screen. Derive
    // a fifth, nearer and darker, from the biome's own last band so every
    // palette gets one without hand-authoring ten more entries.
    if (this.layers.length < 5) {
      const L = this.layers[this.layers.length - 1];
      this.layers.push({
        parallax: Math.min(0.92, L.parallax * 1.65),
        base: L.base - 0.17,
        amp: L.amp * 0.82,
        detail: L.detail * 1.4,
        col: L.col.map((c) => c * 0.58),
      });
    }
    this.snowCol = b.snowCol ? (Array.isArray(b.snowCol) ? b.snowCol : hex2rgb(b.snowCol)) : [0.92, 0.95, 1.0];
    this.snowLine = b.snowLine ?? 0.35;
    this.hazePow = b.hazePow ?? 1.1;
    this.gripScale = b.gripScale ?? 1;
    this.update(0);
  }

  update(dt) {
    this.time += dt;
    if (this.todSpeed) this.tod = (this.tod + dt * this.todSpeed) % 1;
    const t = this.tod;

    // sun elevation: -1 (midnight) .. 1 (noon)
    const elev = Math.sin((t - 0.25) * TAU);
    const azim = Math.cos((t - 0.25) * TAU);
    const sx = -azim * 0.85;
    const sy = elev;
    const sl = Math.hypot(sx, sy, 0.25) || 1;
    this.sunDir3 = [sx / sl, sy / sl, 0.25 / sl];
    this.sunDir = [this.sunDir3[0], Math.max(this.sunDir3[1], -0.2), Math.max(0.12, this.sunDir3[1] * 0.8 + 0.3)];

    this.night = clamp01(smoothstep(0.08, -0.16, elev));
    this.moon = this.night;
    this.stars = this.night * (1 - this.cloud * 0.75);

    const cloudDim = 1 - this.cloud * 0.55;
    const rainDim = 1 - this.rain * 0.3;
    this.sunCol = ramp(SUN_RAMP, t).map((c) => c * cloudDim * rainDim * 1.25);
    // Overcast drains chroma and flattens toward the colour's own brightness.
    // Pulling toward a fixed grey instead turned every cloudy biome to cement.
    const overcast = (c3, k, floor) => {
      const l = 0.2126 * c3[0] + 0.7152 * c3[1] + 0.0722 * c3[2];
      const g = lerp(l, floor * (1 - this.night * 0.75), 0.45);
      return c3.map((c) => lerp(c, lerp(c, g, 0.70), k));
    };
    this.zenith = overcast(ramp(ZEN_RAMP, t), this.cloud * 0.50, 0.11);
    this.horizon = overcast(ramp(HOR_RAMP, t), this.cloud * 0.42, 0.24);
    if (this.biome && this.biome.tint) {
      const tint = Array.isArray(this.biome.tint) ? this.biome.tint : hex2rgb(this.biome.tint);
      const k = this.biome.tintAmount ?? 0.25;
      // the tint belongs to the air near the ground, not to the top of the sky
      this.zenith = mixc(this.zenith, tint, k * 0.40);
      this.horizon = mixc(this.horizon, tint, k * 0.75);
    }
    // Keep the horizon's own colour here. Mixing a quarter of neutral grey in
    // was what drained every distant ridge to cream.
    this.groundHaze = mixc(this.horizon, [0.5, 0.5, 0.52], 0.09).map((c) => c * (1 - this.night * 0.6));
    this.skyCol = mixc(this.zenith, this.horizon, 0.45).map((c) => c * 0.82);
    this.groundCol = mixc(this.groundHaze, [0.14, 0.11, 0.08], 0.68);
    this.skyExposure = this.biome?.skyExposure ?? 1;

    // lightning during storms
    if (this.biome?.storm && this.rain > 0.3) {
      this.lightningTimer -= dt;
      if (this.lightningTimer <= 0) {
        this.lightning = 1;
        this.lightningTimer = 3.2 + Math.random() * 9;
      }
    }
    this.lightning = Math.max(0, this.lightning - dt * 3.2);
    if (this.lightning > 0.01) {
      const f = this.lightning * (0.5 + Math.random() * 0.5);
      this.sunCol = this.sunCol.map((c, i) => c + f * [0.8, 0.86, 1.0][i] * 1.6);
      this.skyCol = this.skyCol.map((c, i) => c + f * [0.5, 0.55, 0.7][i]);
    }

    // wind gusts
    this.windGust = 0.7 + 0.3 * Math.sin(this.time * 0.37) + 0.2 * Math.sin(this.time * 1.13);

    // ambient/sun strength used by the mesh shaders
    const day = 1 - this.night;
    this.sunStrength = (0.25 + day * 0.95) * cloudDim;
    // A floor under the night ambient. Without it the ground below the trail is
    // pure black on the night biomes and the player cannot read the shape of
    // what they are about to land on.
    // Night biomes were bottoming out: the terrain albedo is dark, the sky is
    // dark, and the product was black. A small moonlit floor keeps the ground
    // readable without flattening the night.
    const moonFloor = this.night * 0.052;
    this.ambient = mixc(this.skyCol, this.groundCol, 0.35)
      .map((c, i) => c * (0.42 + this.cloud * 0.30) + moonFloor * [0.82, 0.90, 1.0][i]);
  }
}

const DEFAULT_LAYERS = [
  { parallax: 0.06, base: 0.26, amp: 0.20, detail: 0.3, col: '#8aa0b4' },
  { parallax: 0.14, base: 0.14, amp: 0.22, detail: 0.6, col: '#6d8599' },
  { parallax: 0.26, base: 0.02, amp: 0.24, detail: 1.0, col: '#4e6475' },
  { parallax: 0.45, base: -0.14, amp: 0.22, detail: 1.3, col: '#36464f' },
];
