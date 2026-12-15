// Sky dome (gradient, sun, procedural clouds, stars) and the image-based lighting derived from it.
import * as THREE from 'three';
import { DEG } from '../core/math';
import { EnvDef } from '../sim/levels';
import { GLSL_ATMOSPHERE, GLSL_GLOBALS, GLSL_NOISE, GlobalUniforms, linearColor, pickGlobals } from './shaderlib';

const SKY_VERT = /* glsl */ `
varying vec3 vDir;
void main() {
  vDir = position;
  vec4 p = projectionMatrix * vec4(mat3(viewMatrix) * position, 1.0);
  gl_Position = p.xyww;
}
`;

const SKY_FRAG = /* glsl */ `
${GLSL_GLOBALS}
${GLSL_NOISE}
${GLSL_ATMOSPHERE}
uniform vec4 uCloud;      // cover, softness, speed, brightness
uniform vec3 uCloudColor;
uniform vec4 uDisc;       // cos of the disc radius, brightness, halo, stars
uniform float uEnvMode;
uniform vec3 uGroundColor;
varying vec3 vDir;

float cloudDensity(vec2 p) {
  vec2 q = p + vec2(fbm3(p * 0.7 + 3.1), fbm3(p * 0.7 - 5.7)) * 0.55;
  float d = fbm5(q);
  d += (fbm3(q * 3.7 + 11.0) - 0.5) * 0.22;
  return d;
}

void main() {
  vec3 dir = normalize(vDir);
  vec3 col = skyGradient(dir);
  float sd = dot(dir, uSunDir);

  // Stars.
  if (uDisc.w > 0.01 && dir.y > 0.0) {
    vec3 a = abs(dir);
    vec2 uv = a.y > a.x && a.y > a.z ? dir.xz / dir.y : (a.x > a.z ? dir.yz / dir.x : dir.xy / dir.z);
    vec2 cell = floor(uv * 190.0);
    float h = hash12(cell + floor(dir.y * 3.0) * 17.0);
    vec2 f = fract(uv * 190.0) - 0.5 - (hash22(cell) - 0.5) * 0.6;
    float star = smoothstep(0.985, 1.0, h) * exp(-dot(f, f) * 55.0);
    float tw = 0.75 + 0.25 * sin(uTime * (2.0 + h * 5.0) + h * 90.0);
    col += vec3(0.9, 0.95, 1.0) * star * tw * uDisc.w * 2.2 * smoothstep(0.0, 0.25, dir.y);
  }

  // Clouds on a plane high above.
  float horizon = smoothstep(0.015, 0.3, dir.y);
  if (uCloud.x > 0.01 && dir.y > 0.01) {
    vec2 p = dir.xz / (dir.y + 0.16) * 0.85 + uWind.xy * uTime * uCloud.z;
    float d = cloudDensity(p);
    float edge0 = 1.0 - uCloud.x * 0.95 - 0.12;
    float c = smoothstep(edge0, edge0 + uCloud.y, d);
    if (c > 0.001) {
      vec2 toSun = normalize(uSunDir.xz + vec2(1e-4)) * 0.11;
      float d2 = cloudDensity(p + toSun);
      float lit = clamp((d - d2) * 4.5 + 0.55, 0.0, 1.0);
      float thick = smoothstep(edge0, edge0 + 0.45, d);
      vec3 shade = mix(uSkyHorizon * 0.55 + uSkyZenith * 0.25, uCloudColor * 0.45, 0.5);
      vec3 bright = uCloudColor * (0.55 + 0.45 * uCloud.w) + uSunColor * 0.16 * uCloud.w;
      vec3 cc = mix(shade, bright, lit * (1.0 - 0.45 * thick));
      // Silver lining towards the sun.
      cc += uSunColor * pow(max(sd, 0.0), 14.0) * (1.0 - thick) * 0.5;
      cc = mix(fogColorFor(dir), cc, horizon);
      col = mix(col, cc, c * (0.35 + 0.65 * horizon));
    }
  }

  if (uEnvMode < 0.5) {
    // Sun (or moon) disc with a soft limb.
    float disc = smoothstep(uDisc.x - 0.00012, uDisc.x + 0.00004, sd);
    col += uSunColor * disc * uDisc.y;
    col += uSunColor * pow(max(sd, 0.0), 900.0) * uDisc.z;
  } else if (dir.y < 0.0) {
    col = mix(col, uGroundColor, smoothstep(0.0, -0.12, dir.y));
  }
  gl_FragColor = vec4(col, 0.0);
}
`;

export class Sky {
  readonly mesh: THREE.Mesh;
  private material: THREE.ShaderMaterial;
  private envMaterial: THREE.ShaderMaterial;
  private envScene = new THREE.Scene();
  private pmrem: THREE.PMREMGenerator | null = null;
  private envRT: THREE.WebGLRenderTarget | null = null;

  constructor(private globals: GlobalUniforms) {
    const geo = new THREE.SphereGeometry(1, 48, 24);
    const uniforms = pickGlobals(globals, {
      uCloud: { value: new THREE.Vector4(0.3, 0.3, 0.004, 1) },
      uCloudColor: { value: new THREE.Color(1, 1, 1) },
      uDisc: { value: new THREE.Vector4(Math.cos(0.0095), 60, 0.6, 0) },
      uEnvMode: { value: 0 },
      uGroundColor: { value: new THREE.Color(0.1, 0.1, 0.08) },
    });
    this.material = new THREE.ShaderMaterial({ vertexShader: SKY_VERT, fragmentShader: SKY_FRAG, uniforms, side: THREE.BackSide, depthWrite: false, depthTest: true });
    this.material.depthFunc = THREE.LessEqualDepth;
    this.mesh = new THREE.Mesh(geo, this.material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 1000;

    const envUniforms: { [k: string]: THREE.IUniform } = {};
    for (const k of Object.keys(uniforms)) envUniforms[k] = uniforms[k];
    envUniforms.uEnvMode = { value: 1 };
    this.envMaterial = new THREE.ShaderMaterial({
      vertexShader: /* glsl */ `varying vec3 vDir; void main() { vDir = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position * 50.0, 1.0); }`,
      fragmentShader: SKY_FRAG,
      uniforms: envUniforms,
      side: THREE.BackSide,
      depthWrite: false,
      depthTest: false,
    });
    this.envScene.add(new THREE.Mesh(geo, this.envMaterial));
  }

  /** Push an environment definition into the shared uniforms. */
  applyEnv(env: EnvDef, baseAltitude: number): void {
    const g = this.globals;
    const el = env.sunElevation * DEG;
    const az = env.sunAzimuth * DEG;
    g.uSunDir.value.set(Math.sin(az) * Math.cos(el), Math.sin(el), Math.cos(az) * Math.cos(el)).normalize();
    g.uSunColor.value.copy(linearColor(env.sunColor, env.sunIntensity * 0.9));
    const skyGain = env.night ? 1 : 1.2;
    g.uSkyZenith.value.copy(linearColor(env.skyZenith, skyGain));
    g.uSkyHorizon.value.copy(linearColor(env.skyHorizon, skyGain));
    g.uSkyGlow.value.copy(linearColor(env.skyGlow, env.night ? 0.25 : 1.0));
    g.uAmbSky.value.copy(linearColor(env.ambient, env.ambientIntensity * 1.35));
    const ground = linearColor(env.forestFloor).lerp(linearColor(env.grass), 0.5);
    const bounce = env.sunIntensity * Math.max(0.12, Math.sin(el)) * 0.5 + env.ambientIntensity * 0.12;
    g.uAmbGround.value.copy(ground).multiplyScalar(bounce).lerp(g.uAmbSky.value, 0.18);
    g.uFogColor.value.copy(linearColor(env.fogColor, env.night ? 1 : 1.1));
    g.uFogParams.value.set(env.fogDensity, 1 / env.fogHeight, baseAltitude, 1);
    const wa = (env.sunAzimuth + 70) * DEG;
    g.uWind.value.set(Math.sin(wa), Math.cos(wa), env.wind, 0);
    g.uWeather.value.set(env.wetness, env.biome === 'snow' ? 1 : 0, env.night ? 1 : 0, env.rain);

    const u = this.material.uniforms;
    u.uCloud.value.set(env.cloudCover, env.rain > 0.3 ? 0.55 : 0.3, 0.0022 + env.wind * 0.004, env.rain > 0.3 ? 0.35 : 1);
    u.uCloudColor.value.copy(linearColor(env.cloudColor, env.night ? 0.16 : 1.5));
    if (env.night) u.uDisc.value.set(Math.cos(0.02), 14, 0.5, 1);
    else u.uDisc.value.set(Math.cos(0.0098), env.rain > 0.3 ? 4 : 70, env.rain > 0.3 ? 0.1 : 0.7, 0);
    u.uGroundColor.value.copy(g.uAmbGround.value).multiplyScalar(0.8);
  }

  /** Bake the sky into a prefiltered environment map for reflections and ambient light. */
  buildEnvironment(renderer: THREE.WebGLRenderer, scene: THREE.Scene): void {
    if (!this.pmrem) this.pmrem = new THREE.PMREMGenerator(renderer);
    this.envRT?.dispose();
    this.envRT = this.pmrem.fromScene(this.envScene, 0.02, 0.1, 100);
    scene.environment = this.envRT.texture;
  }

  dispose(): void {
    this.envRT?.dispose();
    this.pmrem?.dispose();
    this.mesh.geometry.dispose();
    this.material.dispose();
    this.envMaterial.dispose();
  }

  update(camera: THREE.Camera): void {
    this.mesh.position.setFromMatrixPosition(camera.matrixWorld);
    this.mesh.updateMatrixWorld();
  }
}
