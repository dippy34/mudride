// Post-processing chain: AO, speed blur, depth of field, bloom, exposure, tone mapping (neutral by default), grade, vignette, SMAA.
import { Color, HalfFloatType, Uniform, Vector2, Vector3, type PerspectiveCamera, type Scene, type WebGLRenderer } from 'three';
import {
  BlendFunction, BloomEffect, DepthOfFieldEffect, Effect, EffectAttribute, EffectComposer, EffectPass, RenderPass,
  SMAAEffect, SMAAPreset, ToneMappingEffect, ToneMappingMode, VignetteEffect,
} from 'postprocessing';
import { N8AOPostPass } from 'n8ao';
import type { WeatherParams } from './atmosphere';

class ExposureEffect extends Effect {
  constructor() {
    super('Exposure', /* glsl */ `
uniform float exposure;
uniform vec3 whiteBalance;
void mainImage(const in vec4 inputColor, const in vec2 uv, out vec4 outputColor) {
  outputColor = vec4(inputColor.rgb * exposure * whiteBalance, inputColor.a);
}`, { uniforms: new Map<string, Uniform>([['exposure', new Uniform(1)], ['whiteBalance', new Uniform(new Vector3(1, 1, 1))]]) });
  }
  set exposure(v: number) { (this.uniforms.get('exposure') as Uniform).value = v; }
  /** Partial camera white balance against the key light, so low warm sun doesn't turn everything red. */
  setWhiteBalance(lightHex: number, strength: number) {
    const c = new Color(lightHex);
    const lum = c.r * 0.2126 + c.g * 0.7152 + c.b * 0.0722;
    const g = new Vector3(lum / Math.max(c.r, 1e-3), lum / Math.max(c.g, 1e-3), lum / Math.max(c.b, 1e-3));
    g.set(g.x ** strength, g.y ** strength, g.z ** strength);
    g.divideScalar(g.x * 0.2126 + g.y * 0.7152 + g.z * 0.0722);
    g.clampScalar(0.6, 1.8);
    ((this.uniforms.get('whiteBalance') as Uniform).value as Vector3).copy(g);
  }
}

class GradeEffect extends Effect {
  constructor() {
    super('Grade', /* glsl */ `
uniform float saturation;
uniform float contrast;
uniform vec3 lift;
uniform vec3 gain;
uniform float grain;
uniform float time;
uniform float flash;
float hashG(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233)) + time) * 43758.5453); }
void mainImage(const in vec4 inputColor, const in vec2 uv, out vec4 outputColor) {
  // grading runs on linear values: saturation around luminance, contrast as a power curve pivoting
  // on mid grey (0.18) so shadows keep their colour instead of being clipped to a single channel
  vec3 c = max(inputColor.rgb, 0.0);
  float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
  c = max(mix(vec3(l), c, saturation), 0.0);
  c = 0.18 * pow(c / 0.18, vec3(contrast));
  c = c * gain + lift * (1.0 - c);
  c += (hashG(uv * 913.7) - 0.5) * grain * sqrt(max(l, 0.0004)); // roughly even grain in display space
  c = mix(c, vec3(1.0), flash);
  outputColor = vec4(clamp(c, 0.0, 1.0), inputColor.a);
}`, {
      uniforms: new Map<string, Uniform>([
        ['saturation', new Uniform(1.08)], ['contrast', new Uniform(1.04)], ['lift', new Uniform([0, 0, 0])],
        ['gain', new Uniform([1, 1, 1])], ['grain', new Uniform(0.04)], ['time', new Uniform(0)], ['flash', new Uniform(0)],
      ]),
    });
  }
  u(name: string) { return this.uniforms.get(name) as Uniform; }
}

class SpeedBlurEffect extends Effect {
  constructor() {
    super('SpeedBlur', /* glsl */ `
uniform float strength;
uniform vec2 center;
void mainImage(const in vec4 inputColor, const in vec2 uv, out vec4 outputColor) {
  if (strength < 0.001) { outputColor = inputColor; return; }
  vec2 d = uv - center;
  float r = length(d);
  float k = strength * smoothstep(0.15, 0.75, r);
  vec4 acc = inputColor;
  for (int i = 1; i < 8; i++) {
    float t = float(i) / 7.0;
    acc += texture2D(inputBuffer, uv - d * k * t * 0.12);
  }
  outputColor = acc / 8.0;
}`, { attributes: EffectAttribute.CONVOLUTION, uniforms: new Map<string, Uniform>([['strength', new Uniform(0)], ['center', new Uniform(new Vector2(0.5, 0.52))]]) });
  }
  set strength(v: number) { (this.uniforms.get('strength') as Uniform).value = v; }
}

export interface PostQuality { ao: 0 | 1 | 2 | 3; bloom: boolean; smaa: boolean; msaa: number; speedBlur: boolean }

export class PostFX {
  composer: EffectComposer;
  private renderPass: RenderPass;
  private aoPass: N8AOPostPass | null = null;
  private blur: SpeedBlurEffect;
  private blurPass: EffectPass;
  private dof: DepthOfFieldEffect;
  private dofPass: EffectPass;
  private bloom: BloomEffect | null = null;
  private exposure = new ExposureEffect();
  grade = new GradeEffect();
  private vignette: VignetteEffect;
  private mainPass: EffectPass;
  private smaaPass: EffectPass | null = null;
  speed = 0;
  time = 0;
  tone!: ToneMappingEffect;

  constructor(private renderer: WebGLRenderer, scene: Scene, private camera: PerspectiveCamera, q: PostQuality) {
    this.composer = new EffectComposer(renderer, { frameBufferType: HalfFloatType, multisampling: q.ao ? 0 : q.msaa });
    this.renderPass = new RenderPass(scene, camera);
    this.composer.addPass(this.renderPass);
    const size = renderer.getDrawingBufferSize(new Vector2());
    if (q.ao > 0) {
      const ao = new N8AOPostPass(scene, camera, size.x, size.y);
      ao.configuration.aoRadius = 2.2;
      ao.configuration.distanceFalloff = 1.2;
      ao.configuration.intensity = 2.6;
      ao.configuration.halfRes = q.ao < 3;
      ao.configuration.gammaCorrection = false;
      ao.setQualityMode(q.ao === 1 ? 'Performance' : q.ao === 2 ? 'Medium' : 'High');
      this.aoPass = ao;
      this.composer.addPass(ao as never);
    }
    this.blur = new SpeedBlurEffect();
    this.blurPass = new EffectPass(camera, this.blur);
    this.blurPass.enabled = q.speedBlur;
    this.composer.addPass(this.blurPass);
    this.dof = new DepthOfFieldEffect(camera, { focusDistance: 0.02, focalLength: 0.04, bokehScale: 3, height: 540 });
    this.dofPass = new EffectPass(camera, this.dof);
    this.dofPass.enabled = false;
    this.composer.addPass(this.dofPass);
    const effects: Effect[] = [];
    if (q.bloom) {
      this.bloom = new BloomEffect({ intensity: 0.4, luminanceThreshold: 0.9, luminanceSmoothing: 0.3, mipmapBlur: true, radius: 0.7 });
      effects.push(this.bloom);
    }
    this.tone = new ToneMappingEffect({ mode: ToneMappingMode.NEUTRAL });
    effects.push(this.exposure, this.tone, this.grade);
    this.vignette = new VignetteEffect({ offset: 0.3, darkness: 0.45, blendFunction: BlendFunction.NORMAL });
    effects.push(this.vignette);
    this.mainPass = new EffectPass(camera, ...effects);
    this.composer.addPass(this.mainPass);
    if (q.smaa) {
      this.smaaPass = new EffectPass(camera, new SMAAEffect({ preset: SMAAPreset.MEDIUM }));
      this.composer.addPass(this.smaaPass);
    }
  }

  setWeatherLook(w: Pick<WeatherParams, 'exposure' | 'bloom' | 'night' | 'sunColor'>) {
    const night = !!w.night;
    this.exposure.exposure = w.exposure;
    this.exposure.setWhiteBalance(w.sunColor, night ? 0 : 0.35);
    if (this.bloom) this.bloom.intensity = w.bloom;
    this.grade.u('saturation').value = night ? 0.95 : 1.04;
    this.grade.u('contrast').value = night ? 1.04 : 1.1;
    this.grade.u('lift').value = night ? [0.005, 0.008, 0.02] : [0.0, 0.0, 0.004];
  }

  setDOF(on: boolean, focusDist = 6) {
    this.dofPass.enabled = on;
    if (on) {
      const cm = this.dof.cocMaterial;
      cm.focusDistance = Math.min(1, focusDist / this.camera.far * 1.0);
      cm.worldFocusDistance = focusDist;
      cm.worldFocusRange = Math.max(2, focusDist * 0.6);
    }
  }

  setSize(w: number, h: number) {
    this.composer.setSize(w, h, false);
    this.aoPass?.setSize(w, h);
  }

  setToneMapping(m: 'agx' | 'neutral' | 'aces') {
    this.tone.mode = m === 'agx' ? ToneMappingMode.AGX : m === 'aces' ? ToneMappingMode.ACES_FILMIC : ToneMappingMode.NEUTRAL;
  }

  setFlash(v: number) { this.grade.u('flash').value = v; }

  render(dt: number) {
    this.time += dt;
    this.grade.u('time').value = this.time % 100;
    this.blur.strength = this.blurPass.enabled ? Math.max(0, Math.min(1, (this.speed - 11) / 14)) * 0.9 : 0;
    this.composer.render(dt);
  }

  dispose() { this.composer.dispose(); }
}
