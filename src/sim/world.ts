// World assembly: hill -> trail -> terrain -> scatter. Pure simulation data, no rendering.
import { ColliderGrid, PhysWorld, SurfaceProps, defaultSurfaces } from './bike';
import { Hill } from './hill';
import { LevelDef } from './levels';
import { Scatter, buildScatter } from './scatter';
import { Terrain, buildTerrain } from './terrain';
import { Surface, Trail, generateTrail } from './trail';

export interface World extends PhysWorld {
  level: LevelDef;
  hill: Hill;
  trail: Trail;
  terrain: Terrain;
  scatter: Scatter;
  surfaces: SurfaceProps[];
  colliders: ColliderGrid;
}

export interface BuildProgress {
  progress: number;
  stage: string;
}

/** Build a world step by step; each yield reports progress so the UI can stay responsive. */
export function* buildWorld(level: LevelDef): Generator<BuildProgress, World, void> {
  yield { progress: 0, stage: 'Surveying the mountain' };
  const hill = new Hill(level.hill, level.seed);
  yield { progress: 0.03, stage: 'Flagging the line' };
  const trail = generateTrail(hill, level.style, level.seed, level.grip * defaultSurfaces()[level.style.tread].grip);
  yield { progress: 0.1, stage: 'Shaping the terrain' };
  const tgen = buildTerrain(hill, trail, level.terrain, level.seed);
  let terrain: Terrain | null = null;
  for (;;) {
    const r = tgen.next();
    if (r.done) {
      terrain = r.value;
      break;
    }
    yield { progress: 0.1 + 0.6 * r.value, stage: r.value < 0.72 ? 'Shaping the terrain' : 'Digging berms and jumps' };
  }
  const colliders = new ColliderGrid();
  const sgen = buildScatter(level, terrain, trail, colliders);
  let scatter: Scatter | null = null;
  for (;;) {
    const r = sgen.next();
    if (r.done) {
      scatter = r.value;
      break;
    }
    yield { progress: 0.7 + 0.3 * r.value, stage: 'Planting the forest' };
  }
  const surfaces = defaultSurfaces();
  surfaces[Surface.Natural] = { ...level.natural };
  yield { progress: 1, stage: 'Ready' };
  return { level, hill, trail, terrain, scatter, surfaces, gripScale: level.grip, colliders };
}

export function buildWorldSync(level: LevelDef): World {
  const gen = buildWorld(level);
  for (;;) {
    const r = gen.next();
    if (r.done) return r.value;
  }
}
