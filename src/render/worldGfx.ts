// Everything visual that belongs to one generated world: sky, terrain and (later) its dressing.
import * as THREE from 'three';
import { World } from '../sim/world';
import { Forest } from './forest';
import { Gfx } from './gfx';
import { Grass } from './grass';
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
    const tg = buildTerrainTextures(world.terrain, world.scatter, world.level, gfx.globals.uSunDir.value);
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
  }
}
