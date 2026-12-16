// Everything visual that belongs to one generated world: sky, terrain and (later) its dressing.
import * as THREE from 'three';
import { World } from '../sim/world';
import { Forest } from './forest';
import { Gfx } from './gfx';
import { Grass } from './grass';
import { Weather } from './particles';
import { Props } from './props';
import { Rocks, Water } from './scenery';
import { Sky } from './sky';
import { TerrainGfx, buildTerrainTextures } from './terrainGfx';

export class WorldGfx {
  readonly root = new THREE.Group();
  sky!: Sky;
  terrain!: TerrainGfx;
  forest!: Forest;
  grass!: Grass;
  rocks!: Rocks;
  water!: Water;
  props!: Props;
  weather!: Weather;
  sun!: THREE.DirectionalLight;
  /** Scale that makes image-based ambient light match the shader ambient. */
  envIntensity = 1;

  private constructor(readonly gfx: Gfx, readonly world: World) {}

  /** Build step by step; yields progress 0..1. */
  static *build(gfx: Gfx, world: World): Generator<number, WorldGfx, void> {
    const w = new WorldGfx(gfx, world);
    const env = world.level.env;
    w.sky = new Sky(gfx.globals);
    w.sky.applyEnv(env, world.level.hill.baseAltitude);
    gfx.exposure = 0.62 * env.exposure;
    gfx.contrast = env.contrast;
    gfx.saturation = env.saturation;
    gfx.tint.setHex(env.tint, THREE.SRGBColorSpace);
    yield 0.02;
    const tg = buildTerrainTextures(world.terrain, world.scatter, world.level, gfx.globals.uSunDir.value, world.trail);
    let tex;
    for (;;) {
      const r = tg.next();
      if (r.done) {
        tex = r.value;
        break;
      }
      yield 0.02 + 0.5 * r.value;
    }
    w.terrain = new TerrainGfx(gfx, world.terrain, tex, world.level);
    w.root.add(w.terrain.mesh, w.terrain.shadowMesh, w.sky.mesh);
    w.sky.buildEnvironment(gfx.renderer, gfx.scene);
    const fg = Forest.build(gfx, world);
    for (;;) {
      const r = fg.next();
      if (r.done) {
        w.forest = r.value;
        break;
      }
      yield 0.55 + 0.2 * r.value;
    }
    w.root.add(w.forest.group);
    w.grass = new Grass(gfx, world.terrain, tex, world.level);
    w.rocks = new Rocks(gfx, world);
    w.water = new Water(gfx, world, w.terrain.heightUniforms);
    w.root.add(w.grass.group, w.rocks.group);
    if (w.water.mesh) w.root.add(w.water.mesh);
    yield 0.85;
    w.props = new Props(gfx, world);
    w.root.add(w.props.group);
    w.weather = new Weather(gfx, env, w.terrain.heightUniforms);
    if (w.weather.mesh) w.root.add(w.weather.mesh);
    yield 0.92;
    // Built-in (PBR) materials are lit by a real light that mirrors the shader sun. Their BRDF divides
    // by pi where the custom shaders do not, hence the factor.
    const g = gfx.globals;
    w.sun = new THREE.DirectionalLight(0xffffff, 1);
    w.sun.color.copy(g.uSunColor.value).multiplyScalar(Math.PI);
    w.sun.position.copy(g.uSunDir.value).multiplyScalar(100);
    w.root.add(w.sun);
    const lum = (c: THREE.Color): number => 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
    const skyAvg = 0.55 * lum(g.uSkyZenith.value) + 0.45 * lum(g.uSkyHorizon.value);
    w.envIntensity = Math.min(2.5, Math.max(0.2, lum(g.uAmbSky.value) / Math.max(skyAvg, 1e-3)));
    gfx.scene.environmentIntensity = w.envIntensity;
    gfx.scene.add(w.root);
    yield 1;
    return w;
  }

  update(_dt: number): void {
    const gfx = this.gfx;
    gfx.camera.updateMatrixWorld(true);
    this.sky.update(gfx.camera);
    this.terrain.update(gfx.camera, gfx.shadowFocus, gfx.quality.shadowRange);
    this.forest.update(gfx.globals.uCamPos.value.setFromMatrixPosition(gfx.camera.matrixWorld));
  }

  dispose(): void {
    this.gfx.scene.remove(this.root);
    this.terrain.dispose();
    this.forest.dispose();
    this.grass.dispose();
    this.rocks.dispose();
    this.water.dispose();
    this.props.dispose();
    this.weather.dispose();
    this.sky.dispose();
    this.gfx.scene.environment = null;
  }
}
