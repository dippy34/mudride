// Sky, sun, fog and weather. All lit materials get the same height-fog + aerial colour via atmospherePatch.
import {
  BackSide, Color, DirectionalLight, Mesh, PMREMGenerator, Scene, ShaderMaterial, SphereGeometry,
  Vector3, type Camera, type WebGLRenderer, type WebGLRenderTarget, type Material,
} from 'three';
import type { WeatherId } from '../world/course';
import { addPatch, inject } from './patch';
import { NOISE_GLSL } from './glsl';

export interface WeatherParams {
  label: string;
  sunElev: number; sunAz: number;
  sunColor: number; sunIntensity: number;
  zenith: number; horizon: number; ground: number;
  glow: number;
  fogDensity: number; fogFalloff: number;
  cloudCover: number; cloudColor: number; cloudShade: number; cloudSpeed: number;
  ambient: number; exposure: number; bloom: number;
  precip: 'none' | 'rain' | 'snow'; precipRate: number;
  wet: number; stars: number; wind: number; sunSize: number; night?: boolean;
}

export const WEATHERS: Record<WeatherId, WeatherParams> = {
  clear: { label: 'Clear', sunElev: 44, sunAz: 140, sunColor: 0xfff1de, sunIntensity: 3.4, zenith: 0x2a66c2, horizon: 0xb6d2ee, ground: 0x707c84, glow: 0.7, fogDensity: 0.00055, fogFalloff: 0.010, cloudCover: 0.32, cloudColor: 0xffffff, cloudShade: 0x8794a8, cloudSpeed: 1, ambient: 1.0, exposure: 1.0, bloom: 0.35, precip: 'none', precipRate: 0, wet: 0, stars: 0, wind: 0.45, sunSize: 0.012 },
  morning: { label: 'Morning mist', sunElev: 20, sunAz: 100, sunColor: 0xffe0bc, sunIntensity: 2.9, zenith: 0x4677bd, horizon: 0xdce0e4, ground: 0x6a6e70, glow: 1.2, fogDensity: 0.0022, fogFalloff: 0.028, cloudCover: 0.22, cloudColor: 0xfff2e4, cloudShade: 0x98a0b0, cloudSpeed: 0.6, ambient: 1.05, exposure: 1.05, bloom: 0.5, precip: 'none', precipRate: 0, wet: 0.25, stars: 0, wind: 0.2, sunSize: 0.013 },
  golden: { label: 'Golden hour', sunElev: 10, sunAz: 250, sunColor: 0xffc890, sunIntensity: 3.1, zenith: 0x3a64aa, horizon: 0xf2ca9c, ground: 0x5a5048, glow: 1.7, fogDensity: 0.0009, fogFalloff: 0.012, cloudCover: 0.38, cloudColor: 0xffd4a6, cloudShade: 0x7a6e7c, cloudSpeed: 0.8, ambient: 0.9, exposure: 1.1, bloom: 0.6, precip: 'none', precipRate: 0, wet: 0, stars: 0, wind: 0.35, sunSize: 0.014 },
  overcast: { label: 'Overcast', sunElev: 52, sunAz: 160, sunColor: 0xe2e6ec, sunIntensity: 0.95, zenith: 0x8692a0, horizon: 0xbcc4cc, ground: 0x6a7076, glow: 0.12, fogDensity: 0.0013, fogFalloff: 0.010, cloudCover: 0.95, cloudColor: 0xd0d4da, cloudShade: 0x6c7280, cloudSpeed: 1.2, ambient: 1.35, exposure: 1.12, bloom: 0.25, precip: 'none', precipRate: 0, wet: 0.2, stars: 0, wind: 0.6, sunSize: 0.012 },
  rain: { label: 'Rain', sunElev: 48, sunAz: 160, sunColor: 0xc8d0da, sunIntensity: 0.55, zenith: 0x5a6470, horizon: 0x8c949c, ground: 0x50565c, glow: 0.08, fogDensity: 0.0032, fogFalloff: 0.012, cloudCover: 1.0, cloudColor: 0x9ca2aa, cloudShade: 0x4c525a, cloudSpeed: 1.8, ambient: 1.15, exposure: 1.3, bloom: 0.25, precip: 'rain', precipRate: 1, wet: 1, stars: 0, wind: 0.9, sunSize: 0.012 },
  fog: { label: 'Fog', sunElev: 30, sunAz: 120, sunColor: 0xf4f0e8, sunIntensity: 1.1, zenith: 0xa6b2be, horizon: 0xcad0d6, ground: 0x8a9096, glow: 0.35, fogDensity: 0.0075, fogFalloff: 0.018, cloudCover: 0.7, cloudColor: 0xe4e8ec, cloudShade: 0x9098a2, cloudSpeed: 0.4, ambient: 1.2, exposure: 1.08, bloom: 0.45, precip: 'none', precipRate: 0, wet: 0.5, stars: 0, wind: 0.15, sunSize: 0.012 },
  dusk: { label: 'Dusk', sunElev: 4, sunAz: 265, sunColor: 0xffa070, sunIntensity: 2.1, zenith: 0x2c3c74, horizon: 0xf0a07a, ground: 0x3c3a44, glow: 2.0, fogDensity: 0.0011, fogFalloff: 0.012, cloudCover: 0.45, cloudColor: 0xffa682, cloudShade: 0x4c4466, cloudSpeed: 0.6, ambient: 1.6, exposure: 1.3, bloom: 0.7, precip: 'none', precipRate: 0, wet: 0, stars: 0.25, wind: 0.3, sunSize: 0.016 },
  night: { label: 'Night', sunElev: 38, sunAz: 210, sunColor: 0x9cb4e8, sunIntensity: 0.32, zenith: 0x040914, horizon: 0x13203a, ground: 0x07090e, glow: 0.35, fogDensity: 0.0009, fogFalloff: 0.012, cloudCover: 0.28, cloudColor: 0x2c3850, cloudShade: 0x0c1220, cloudSpeed: 0.5, ambient: 0.4, exposure: 1.6, bloom: 0.9, precip: 'none', precipRate: 0, wet: 0.1, stars: 1, wind: 0.25, sunSize: 0.008, night: true },
  snow: { label: 'Snowfall', sunElev: 26, sunAz: 150, sunColor: 0xe8eef6, sunIntensity: 1.25, zenith: 0x98a6b8, horizon: 0xd2dae4, ground: 0x9aa2ac, glow: 0.3, fogDensity: 0.0036, fogFalloff: 0.010, cloudCover: 0.88, cloudColor: 0xe6eaf0, cloudShade: 0x8a94a4, cloudSpeed: 0.8, ambient: 1.3, exposure: 1.1, bloom: 0.35, precip: 'snow', precipRate: 1, wet: 0, stars: 0, wind: 0.5, sunSize: 0.012 },
};

export const ATMOS_GLSL = /* glsl */ `
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uZenith;
uniform vec3 uHorizon;
uniform vec3 uGroundCol;
uniform float uGlow;
uniform float uFogDensity;
uniform float uFogFalloff;
uniform float uFogBase;
uniform float uTime;
vec3 skyBase(vec3 rd) {
  float y = rd.y;
  float t = pow(clamp(y, 0.0, 1.0), 0.5);
  vec3 col = mix(uHorizon, uZenith, t);
  col = mix(col, uGroundCol, smoothstep(0.0, -0.2, y));
  float mu = max(dot(rd, uSunDir), 0.0);
  float hz = 1.0 - abs(y);
  col += uSunColor * uGlow * (0.07 * pow(mu, 3.0) * (0.4 + hz * hz) + 0.22 * pow(mu, 24.0) + 0.5 * pow(mu, 180.0));
  return col;
}
float fogAmount(vec3 ro, vec3 rd, float dist) {
  float b = uFogFalloff;
  float h = clamp(ro.y - uFogBase, -60.0, 4000.0);
  float k = rd.y * b;
  float base = uFogDensity * exp(-h * b);
  float integ = abs(k) < 1e-5 ? dist : (1.0 - exp(clamp(-dist * k, -80.0, 80.0))) / k;
  return clamp(1.0 - exp(-base * min(integ, 1e6)), 0.0, 1.0);
}
vec3 fogColorFor(vec3 rd) {
  vec3 r = normalize(vec3(rd.x, max(rd.y, 0.0) * 0.5 + 0.012, rd.z));
  return skyBase(r);
}
`;

/** Shared uniform objects: every patched material references these same objects. */
export const atmosUniforms = {
  uSunDir: { value: new Vector3(0.4, 0.7, 0.3).normalize() },
  uSunColor: { value: new Color(1, 1, 1) },
  uZenith: { value: new Color() },
  uHorizon: { value: new Color() },
  uGroundCol: { value: new Color() },
  uGlow: { value: 1 },
  uFogDensity: { value: 0.001 },
  uFogFalloff: { value: 0.01 },
  uFogBase: { value: 0 },
  uTime: { value: 0 },
  uWind: { value: 0.4 },
  uWet: { value: 0 },
  uSunInt: { value: 3 },
};

export const atmospherePatch = {
  key: 'atmos',
  apply(shader: { uniforms: Record<string, { value: unknown }>; vertexShader: string; fragmentShader: string }) {
    Object.assign(shader.uniforms, atmosUniforms);
    shader.vertexShader = inject(shader.vertexShader, '#include <fog_pars_vertex>', '#ifdef USE_FOG\nvarying vec3 vFogWorldPos;\n#endif');
    shader.vertexShader = inject(shader.vertexShader, '#include <fog_vertex>', `#ifdef USE_FOG
{
  vec4 fwp = vec4(transformed, 1.0);
  #ifdef USE_INSTANCING
  fwp = instanceMatrix * fwp;
  #endif
  fwp = modelMatrix * fwp;
  vFogWorldPos = fwp.xyz;
}
#endif`);
    shader.fragmentShader = inject(shader.fragmentShader, '#include <fog_pars_fragment>', `#ifdef USE_FOG
varying vec3 vFogWorldPos;
#endif
${ATMOS_GLSL}`);
    shader.fragmentShader = inject(shader.fragmentShader, '#include <fog_fragment>', `#ifdef USE_FOG
{
  vec3 fd = vFogWorldPos - cameraPosition;
  float fdist = length(fd);
  vec3 frd = fd / max(fdist, 1e-3);
  gl_FragColor.rgb = mix(gl_FragColor.rgb, fogColorFor(frd), fogAmount(cameraPosition, frd, fdist));
}
#endif`);
  },
};

export function withAtmosphere<M extends Material>(m: M): M {
  return addPatch(m, atmospherePatch);
}

const SKY_VERT = /* glsl */ `
varying vec3 vDir;
void main() {
  vDir = position;
  vec4 p = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  gl_Position = p.xyww;
}`;

const SKY_FRAG = /* glsl */ `
${ATMOS_GLSL}
${NOISE_GLSL}
uniform float uCloudCover;
uniform vec3 uCloudColor;
uniform vec3 uCloudShade;
uniform float uCloudTime;
uniform float uStars;
uniform float uSunSize;
uniform float uSunDisk;
uniform float uNight;
uniform float uEnvDesat;
uniform vec3 uBounce;
varying vec3 vDir;

float cloudDensity(vec2 p) {
  vec2 q = p + vec2(fbm2(p * 0.7 + 3.1, 3), fbm2(p * 0.7 - 1.7, 3)) * 0.6;
  float n = fbm2(q, 5) * 0.5 + 0.5;
  float c = 1.0 - uCloudCover;
  return smoothstep(c - 0.08, c + 0.32, n);
}

void main() {
  vec3 rd = normalize(vDir);
  vec3 col = skyBase(rd);
  float mu = dot(rd, uSunDir);
  // sun / moon disk with limb darkening
  float cs = cos(uSunSize);
  float disk = smoothstep(cs, cos(uSunSize * 0.85), mu);
  float limb = mix(0.55, 1.0, sqrt(clamp((mu - cs) / (1.0 - cs), 0.0, 1.0)));
  col += uSunColor * disk * limb * uSunDisk * (uNight > 0.5 ? 1.2 : 24.0);
  // stars
  if (uStars > 0.0 && rd.y > 0.0) {
    vec3 sp = rd * 420.0;
    vec3 cell = floor(sp);
    float h = hash13(cell);
    if (h > 0.9965) {
      vec3 f = fract(sp) - 0.5;
      float tw = 0.6 + 0.4 * sin(uTime * (2.0 + h * 9.0) + h * 80.0);
      float st = smoothstep(0.22, 0.0, length(f)) * (h - 0.9965) / 0.0035 * tw;
      col += vec3(0.9, 0.95, 1.0) * st * uStars * 2.5 * smoothstep(0.0, 0.25, rd.y);
    }
    // milky band
    float band = exp(-pow(dot(rd, normalize(vec3(0.3, 0.5, -0.8))) * 3.0, 2.0));
    col += vec3(0.05, 0.06, 0.09) * band * uStars * (fbm2(rd.xz * 6.0 / (rd.y + 0.3), 4) * 0.5 + 0.5) * smoothstep(0.0, 0.3, rd.y);
  }
  // clouds on a curved layer
  if (rd.y > -0.02 && uCloudCover > 0.01) {
    float t = 1.0 / (max(rd.y, 0.0) + 0.06);
    vec2 p = rd.xz * t * 0.55 + vec2(uCloudTime * 0.012, uCloudTime * 0.004);
    float d = cloudDensity(p);
    if (d > 0.001) {
      vec2 toSun = normalize(uSunDir.xz + 1e-4) * 0.12;
      float d2 = cloudDensity(p + toSun);
      float d3 = cloudDensity(p + toSun * 2.2);
      float light = exp(-(d2 * 1.8 + d3 * 1.2));
      vec3 cc = mix(uCloudShade, uCloudColor, light);
      float muP = max(mu, 0.0);
      cc += uSunColor * uGlow * (pow(muP, 6.0) * 0.35 + pow(muP, 40.0) * 0.9) * (1.0 - d) * 0.7;
      float haze = 1.0 - exp(-t * 0.08);
      cc = mix(cc, skyBase(normalize(vec3(rd.x, 0.02, rd.z))), haze * 0.85);
      float a = d * smoothstep(-0.02, 0.12, rd.y);
      col = mix(col, cc, a);
    }
  }
  if (uEnvDesat > 0.0) {
    // image-based lighting: soften the blue cast of shade and add bounce light from the ground
    float l = dot(col, vec3(0.2126, 0.7152, 0.0722));
    col = mix(col, vec3(l), uEnvDesat);
    col = mix(col, uBounce, smoothstep(0.02, -0.3, rd.y));
  }
  gl_FragColor = vec4(col, 1.0);
}`;

const toLin = (hex: number) => new Color(hex); // three converts hex (sRGB) to linear working space

export class Atmosphere {
  readonly uniforms = atmosUniforms;
  sky: Mesh;
  skyMat: ShaderMaterial;
  sun: DirectionalLight;
  weather: WeatherParams = WEATHERS.clear;
  weatherId: WeatherId = 'clear';
  private pmrem: PMREMGenerator;
  private envScene = new Scene();
  private envSky: Mesh;
  envRT: WebGLRenderTarget | null = null;
  shadowSize = 70;
  /** Linear albedo of the dominant ground, used for bounce light in the environment map. */
  groundAlbedo = new Color(0x6a6e58);
  private lightRight = new Vector3();
  private lightUp = new Vector3();
  time = 0;

  constructor(private renderer: WebGLRenderer, private scene: Scene) {
    this.skyMat = new ShaderMaterial({
      vertexShader: SKY_VERT,
      fragmentShader: SKY_FRAG,
      uniforms: {
        ...atmosUniforms,
        uCloudCover: { value: 0.3 },
        uCloudColor: { value: new Color() },
        uCloudShade: { value: new Color() },
        uCloudTime: { value: 0 },
        uStars: { value: 0 },
        uSunSize: { value: 0.012 },
        uSunDisk: { value: 1 },
        uNight: { value: 0 },
        uEnvDesat: { value: 0 },
        uBounce: { value: new Color() },
      },
      side: BackSide,
      depthWrite: false,
    });
    const geo = new SphereGeometry(1, 64, 32);
    this.sky = new Mesh(geo, this.skyMat);
    this.sky.frustumCulled = false;
    this.sky.renderOrder = -10;
    this.sky.scale.setScalar(5000);
    scene.add(this.sky);
    const envMat = this.skyMat.clone();
    envMat.uniforms = { ...this.skyMat.uniforms, uSunDisk: { value: 0.12 }, uEnvDesat: { value: 0.3 }, uBounce: { value: new Color() } };
    this.envSky = new Mesh(geo, envMat);
    this.envSky.scale.setScalar(100);
    this.envScene.add(this.envSky);

    this.sun = new DirectionalLight(0xffffff, 3);
    this.sun.castShadow = true;
    this.sun.shadow.bias = -0.00025;
    this.sun.shadow.normalBias = 0.04;
    scene.add(this.sun);
    scene.add(this.sun.target);
    this.pmrem = new PMREMGenerator(renderer);
  }

  setShadowMapSize(n: number, enabled: boolean) {
    this.sun.castShadow = enabled;
    this.sun.shadow.mapSize.set(n, n);
    this.sun.shadow.map?.dispose();
    this.sun.shadow.map = null as never;
    const c = this.sun.shadow.camera;
    c.left = -this.shadowSize; c.right = this.shadowSize; c.top = this.shadowSize; c.bottom = -this.shadowSize;
    c.near = 1; c.far = 700;
    c.updateProjectionMatrix();
  }

  setWeather(id: WeatherId, opts: { sunAz?: number; fogBase?: number; fogScale?: number } = {}) {
    const w = WEATHERS[id] ?? WEATHERS.clear;
    this.weather = w;
    this.weatherId = id;
    const u = this.uniforms;
    const el = (w.sunElev * Math.PI) / 180, az = ((opts.sunAz ?? w.sunAz) * Math.PI) / 180;
    u.uSunDir.value.set(Math.cos(el) * Math.sin(az), Math.sin(el), Math.cos(el) * Math.cos(az)).normalize();
    u.uSunColor.value.copy(toLin(w.sunColor));
    u.uZenith.value.copy(toLin(w.zenith));
    u.uHorizon.value.copy(toLin(w.horizon));
    u.uGroundCol.value.copy(toLin(w.ground));
    u.uGlow.value = w.glow;
    u.uFogDensity.value = w.fogDensity * (opts.fogScale ?? 1);
    u.uFogFalloff.value = w.fogFalloff;
    u.uFogBase.value = opts.fogBase ?? 0;
    u.uWind.value = w.wind;
    u.uWet.value = w.wet;
    const sm = this.skyMat.uniforms;
    sm.uCloudCover.value = w.cloudCover;
    sm.uCloudColor.value.copy(toLin(w.cloudColor));
    sm.uCloudShade.value.copy(toLin(w.cloudShade));
    sm.uStars.value = w.stars;
    sm.uSunSize.value = w.sunSize;
    sm.uNight.value = w.night ? 1 : 0;
    const em = (this.envSky.material as ShaderMaterial).uniforms;
    for (const k of Object.keys(sm)) if (k !== 'uSunDisk' && k !== 'uEnvDesat' && k !== 'uBounce') em[k] = sm[k];
    // ground bounce: ground albedo lit by sun + sky, desaturated
    const b = (em.uBounce.value as Color).copy(this.groundAlbedo);
    const sunK = w.sunIntensity * Math.max(Math.sin(el), 0.06) * (w.night ? 0.6 : 1);
    const irr = new Color().copy(u.uSunColor.value).multiplyScalar(sunK).add(new Color().copy(u.uZenith.value).multiplyScalar(1.3));
    b.multiply(irr).multiplyScalar(0.45);
    const bl = b.r * 0.2126 + b.g * 0.7152 + b.b * 0.0722;
    b.lerp(new Color(bl, bl, bl), 0.5);
    this.sun.color.copy(toLin(w.sunColor));
    this.sun.intensity = w.sunIntensity;
    u.uSunInt.value = w.sunIntensity;
    this.updateEnv();
  }

  updateEnv() {
    this.envRT?.dispose();
    this.envSky.position.set(0, 0, 0);
    this.envRT = this.pmrem.fromScene(this.envScene, 0.02, 0.1, 1000);
    this.scene.environment = this.envRT.texture;
    this.scene.environmentIntensity = this.weather.ambient;
  }

  update(dt: number, camera: Camera, focus: Vector3) {
    this.time += dt;
    this.uniforms.uTime.value = this.time;
    this.skyMat.uniforms.uCloudTime.value += dt * this.weather.cloudSpeed;
    this.sky.position.copy(camera.position);
    // shadow camera centred on focus, snapped to texels to avoid shimmer
    const L = this.uniforms.uSunDir.value;
    const size = this.shadowSize;
    const mapSize = this.sun.shadow.mapSize.x || 2048;
    const texel = (2 * size) / mapSize;
    this.lightRight.set(0, 1, 0).cross(L).normalize();
    if (this.lightRight.lengthSq() < 1e-6) this.lightRight.set(1, 0, 0);
    this.lightUp.copy(L).cross(this.lightRight).normalize();
    const fx = focus.dot(this.lightRight), fy = focus.dot(this.lightUp);
    const sx = Math.floor(fx / texel) * texel - fx, sy = Math.floor(fy / texel) * texel - fy;
    const t = this.sun.target.position.copy(focus).addScaledVector(this.lightRight, sx).addScaledVector(this.lightUp, sy);
    this.sun.position.copy(t).addScaledVector(L, 350);
    this.sun.target.updateMatrixWorld();
  }

  dispose() {
    this.envRT?.dispose();
    this.pmrem.dispose();
    this.scene.remove(this.sky, this.sun, this.sun.target);
    this.sky.geometry.dispose();
    this.skyMat.dispose();
  }
}
