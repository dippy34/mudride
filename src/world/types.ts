// Shared world/course definition types.
export type SurfaceMat =
  | 'dirt' | 'grass' | 'rock' | 'wood' | 'metal' | 'concrete' | 'asphalt'
  | 'snow' | 'sand' | 'mud' | 'gravel' | 'foam' | 'water';

export interface SurfaceInfo {
  friction: number;
  rolling: number;
  /** 0 = hard, 1 = very soft (absorbs landings). */
  soft: number;
  /** Particle style kicked up by tyres. */
  dust: 'dust' | 'mud' | 'snow' | 'sand' | 'none' | 'water' | 'gravel';
  /** Leaves tyre tracks. */
  tracks: boolean;
}

export const SURFACES: Record<SurfaceMat, SurfaceInfo> = {
  dirt: { friction: 1.0, rolling: 0.018, soft: 0.15, dust: 'dust', tracks: true },
  grass: { friction: 0.82, rolling: 0.045, soft: 0.25, dust: 'none', tracks: true },
  rock: { friction: 0.95, rolling: 0.014, soft: 0, dust: 'gravel', tracks: false },
  wood: { friction: 0.92, rolling: 0.012, soft: 0.05, dust: 'none', tracks: false },
  metal: { friction: 0.72, rolling: 0.01, soft: 0, dust: 'none', tracks: false },
  concrete: { friction: 1.02, rolling: 0.01, soft: 0, dust: 'none', tracks: false },
  asphalt: { friction: 1.05, rolling: 0.009, soft: 0, dust: 'none', tracks: false },
  snow: { friction: 0.62, rolling: 0.05, soft: 0.45, dust: 'snow', tracks: true },
  sand: { friction: 0.7, rolling: 0.09, soft: 0.4, dust: 'sand', tracks: true },
  mud: { friction: 0.6, rolling: 0.08, soft: 0.35, dust: 'mud', tracks: true },
  gravel: { friction: 0.78, rolling: 0.03, soft: 0.1, dust: 'gravel', tracks: true },
  foam: { friction: 0.5, rolling: 0.5, soft: 1, dust: 'none', tracks: false },
  water: { friction: 0.4, rolling: 0.2, soft: 0.6, dust: 'water', tracks: false },
};

export interface Surface {
  h: number;
  nx: number;
  ny: number;
  nz: number;
  mat: SurfaceMat;
  /** Velocity of the surface (moving platforms). */
  vx: number;
  vy: number;
  vz: number;
}

export const makeSurface = (): Surface => ({ h: -Infinity, nx: 0, ny: 1, nz: 0, mat: 'dirt', vx: 0, vy: 0, vz: 0 });
