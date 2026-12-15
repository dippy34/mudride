// Assembles every renderable piece of a World into a scene.
import {
  Color, CylinderGeometry, FogExp2, InstancedMesh, Matrix4, MeshStandardMaterial, Quaternion, Scene, TorusGeometry, Vector3,
  type PerspectiveCamera, type WebGLRenderer, type Mesh,
} from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { World } from '../world/world';
import type { WeatherId } from '../world/course';
import { Atmosphere, WEATHERS } from './atmosphere';
import { TerrainRenderer, buildFarTerrain } from './terrain';
import { bakeMacroNoise, bakeMaterialArrays, type LayerSpec, type MatKind, type MaterialArrays } from './texgen';
import { GrassField, VegetationRenderer } from './vegetation';
import { StructureRenderer } from './structures';
import { buildWater } from './water';
import { ParticleSystem, Precipitation } from './particles';
import { TyreTracks } from './tracks';
import type { QualityPreset } from './quality';
import type { Texture } from 'three';

export function layerSpecs(world: World): LayerSpec[] {
  const b = world.biome;
  const c = b.colors;
  const baseKind: MatKind = b.baseStyle === 'moss' ? 'moss' : b.baseStyle === 'sand' ? 'sand' : b.baseStyle === 'snow' ? 'snow' : b.baseStyle === 'concrete' ? 'concrete' : 'grass';
  const tm = world.trailMat;
  const trailKind: MatKind = tm === 'mud' ? 'mud' : tm === 'sand' ? 'sand' : tm === 'snow' ? 'snow' : tm === 'concrete' ? 'concrete' : tm === 'asphalt' ? 'asphalt' : tm === 'gravel' ? 'gravel' : 'dirt';
  const altKind: MatKind = b.altStyle === 'mud' ? 'mud' : b.altStyle === 'snow' ? 'snow' : b.altStyle === 'sand' ? 'sand' : 'gravel';
  const darker = (h: number, k: number) => new Color(h).multiplyScalar(k).getHex();
  return [
    { kind: baseKind, a: c.grass, b: c.grass2, c: c.dry },
    { kind: trailKind, a: c.dirt, b: c.dirt2, c: c.rock },
    { kind: 'rock', a: c.rock, b: c.rock2, c: b.id === 'desert' ? 0xc89a70 : darker(c.grass, 0.8) },
    { kind: altKind, a: c.alt, b: darker(c.alt, 0.7), c: altKind === 'gravel' ? c.rock : c.dirt },
    { kind: 'wood', a: 0xc8a070, b: 0x8a6444, c: 0x7a7468 },
    { kind: 'metal', a: 0xe0e0e0, b: 0x8a4a2a, c: 0x000000 },
    { kind: 'concrete', a: 0xbcbab4, b: 0x9a9892, c: 0x7a7874 },
  ];
}

export class WorldView {
  scene = new Scene();
  atmos: Atmosphere;
  terrain: TerrainRenderer;
  far: Mesh;
  veg: VegetationRenderer;
  grass: GrassField | null = null;
  structures: StructureRenderer;
  water: Mesh | null;
  particles: ParticleSystem;
  precip: Precipitation | null = null;
  tracks: TyreTracks;
  arrays: MaterialArrays;
  macro: Texture;
  coins: InstancedMesh | null = null;
  coinTaken: boolean[] = [];
  private t = 0;

  constructor(private renderer: WebGLRenderer, public world: World, public q: QualityPreset, weather: WeatherId) {
    const scene = this.scene;
    scene.fog = new FogExp2(0xffffff, 0.001);
    this.atmos = new Atmosphere(renderer, scene);
    const bc = world.biome.colors;
    this.atmos.groundAlbedo.setHex(world.biome.baseStyle === 'concrete' ? 0x8a8a86 : bc.grass);
    this.atmos.setShadowMapSize(q.shadowSize, q.shadows);
    this.arrays = bakeMaterialArrays(renderer, layerSpecs(world), q.texSize);
    this.macro = bakeMacroNoise(renderer);
    this.terrain = new TerrainRenderer(world, this.arrays, this.macro, renderer);
    this.terrain.lodFactor = q.lodFactor;
    scene.add(this.terrain.mesh);
    this.far = buildFarTerrain(world, scene);
    this.veg = new VegetationRenderer(world, scene, q.veg);
    if (world.biome.grass && q.veg.grassN > 0) this.grass = new GrassField(world, scene, this.terrain, this.macro, q.veg.grassN, q.veg.grassSpacing);
    this.structures = new StructureRenderer(world, this.arrays, scene);
    this.water = buildWater(world, scene, this.terrain);
    this.particles = new ParticleSystem(scene, 2500);
    this.particles.groundAt = (x, z) => world.hf.heightAt(x, z);
    this.tracks = new TyreTracks(scene);
    this.buildCoins();
    this.setWeather(weather);
  }

  setWeather(id: WeatherId) {
    const minH = this.world.spawn ? this.world.spawn.y - 60 : 0;
    this.atmos.setWeather(id, { sunAz: this.world.def.sunAzimuth, fogBase: minH });
    this.precip?.dispose();
    this.precip = null;
    const w = WEATHERS[id];
    if (w.precip !== 'none') this.precip = new Precipitation(this.scene, w.precip, w.precipRate * this.q.precipMul);
  }

  private buildCoins() {
    const cs = this.world.collectibles;
    if (!cs.length) return;
    const ring = new TorusGeometry(0.32, 0.07, 10, 24);
    const disc = new CylinderGeometry(0.25, 0.25, 0.05, 20).rotateX(Math.PI / 2);
    const g = mergeGeometries([ring, disc])!;
    const mat = new MeshStandardMaterial({ color: 0xffc83a, emissive: 0xff9a10, emissiveIntensity: 1.6, roughness: 0.25, metalness: 0.9 });
    this.coins = new InstancedMesh(g, mat, cs.length);
    this.coins.castShadow = true;
    this.coins.frustumCulled = false;
    this.coinTaken = cs.map(() => false);
    this.scene.add(this.coins);
  }

  resetCoins() { this.coinTaken.fill(false); }

  update(dt: number, camera: PerspectiveCamera, focus: Vector3, bikePos?: Vector3) {
    this.t += dt;
    camera.updateMatrixWorld();
    this.atmos.update(dt, camera, focus);
    this.terrain.update(camera, focus);
    this.veg.update(camera);
    this.grass?.update(camera, bikePos);
    this.particles.update(dt);
    this.precip?.update(dt, camera, this.atmos.weather.wind);
    this.tracks.update(dt);
    if (this.coins) {
      const m = new Matrix4(), q = new Quaternion(), s = new Vector3(1, 1, 1), p = new Vector3();
      this.world.collectibles.forEach((c, i) => {
        q.setFromAxisAngle(new Vector3(0, 1, 0), this.t * 2.2 + i);
        s.setScalar(this.coinTaken[i] ? 0 : 1);
        p.set(c.x, c.y + Math.sin(this.t * 2 + i) * 0.12, c.z);
        m.compose(p, q, s);
        this.coins!.setMatrixAt(i, m);
      });
      this.coins.instanceMatrix.needsUpdate = true;
    }
  }

  dispose() {
    this.atmos.dispose();
    this.terrain.dispose();
    this.veg.dispose();
    this.grass?.dispose();
    this.structures.dispose();
    this.particles.dispose();
    this.precip?.dispose();
    this.tracks.dispose();
    this.arrays.dispose();
    this.macro.dispose();
    this.scene.traverse((o) => {
      const m = o as Mesh;
      if (m.geometry) m.geometry.dispose();
      const mat = m.material as { dispose?: () => void } | undefined;
      mat?.dispose?.();
    });
  }
}
