// Course definition types (data-driven course authoring).
import type { Noise } from '../core/noise';
import type { BiomeId } from './biomes';
import type { TrailDef } from './trail';
import type { SurfaceMat } from './types';

export type WeatherId = 'clear' | 'golden' | 'overcast' | 'rain' | 'fog' | 'dusk' | 'night' | 'snow' | 'morning';
export type Difficulty = 'easy' | 'medium' | 'hard' | 'expert';
export type CourseKind = 'race' | 'freeride' | 'skills';

export interface TrailRef { trail?: string; s: number; d?: number }

export type StructureDef =
  | ({ type: 'kicker'; width?: number; height: number; angle: number; power?: number; mat?: SurfaceMat; tag?: string; yaw?: number; x?: number; z?: number; y?: number; deck?: number } & Partial<TrailRef>)
  | { type: 'box'; x: number; z: number; y?: number; len: number; height: number; width: number; yaw: number; mat?: SurfaceMat; style?: 'container' | 'crate' | 'concrete' | 'building' | 'deck' | 'hay' | 'pallet' | 'foam' | 'rockblock'; color?: number; tag?: string; floors?: number }
  | ({ type: 'log'; length?: number; radius?: number; yaw?: number; x?: number; z?: number } & Partial<TrailRef>)
  | { type: 'plankpath'; points: number[][]; width: number; bank?: number; tag?: string; posts?: boolean; rails?: boolean }
  | { type: 'stairs'; x: number; z: number; y?: number; yaw: number; steps: number; rise: number; run: number; width: number; tag?: string }
  | { type: 'ramp'; x: number; z: number; y?: number; yaw: number; len: number; height: number; width: number; curve?: number; mat?: SurfaceMat; style?: 'wood' | 'metal' | 'concrete' | 'dirt'; tag?: string; back?: boolean }
  | { type: 'container-stack'; x: number; z: number; yaw: number; levels: number; long?: boolean; color?: number };

export type PropDef =
  | ({ type: 'startGate' | 'finishArch' } & TrailRef)
  | ({ type: 'flags'; from: number; to: number; every?: number; trail?: string; colors?: number[] })
  | ({ type: 'tape'; from: number; to: number; trail?: string })
  | { type: 'tent'; x: number; z: number; yaw: number; color?: number }
  | ({ type: 'crowd'; from: number; to: number; trail?: string; side?: number; density?: number })
  | { type: 'sign'; x: number; z: number; yaw: number; text: string; color?: number }
  | { type: 'hut'; x: number; z: number; yaw: number }
  | { type: 'crane'; x: number; z: number; yaw: number; color?: number }
  | { type: 'lightpole'; x: number; z: number; height?: number }
  | { type: 'car'; x: number; z: number; yaw: number; color?: number }
  | { type: 'gondola'; x: number; z: number; yaw: number }
  | { type: 'boat'; x: number; z: number; yaw: number; color?: number }
  | { type: 'road'; points: number[][]; width: number }
  | { type: 'banner'; x: number; z: number; yaw: number; text: string; color?: number };

export type TaskDef =
  | { id: string; label: string; kind: 'trick'; trick: string; min?: number }
  | { id: string; label: string; kind: 'perfectPop' | 'sweetSpot' | 'noCrash' }
  | { id: string; label: string; kind: 'sweetChain'; jumps: string[] }
  | { id: string; label: string; kind: 'clearJump'; jump: string }
  | { id: string; label: string; kind: 'clearTag'; tag: string }
  | { id: string; label: string; kind: 'score' | 'time' | 'collect' | 'manual' | 'airtime' | 'speed' | 'combo'; value: number };

export interface LessonDef { at: number; trail?: string; title: string; text: string; until?: number }

export interface CourseDef {
  id: string;
  name: string;
  subtitle: string;
  description: string;
  difficulty: Difficulty;
  kind: CourseKind;
  biome: BiomeId;
  weather: WeatherId;
  weathers?: WeatherId[];
  seed: number;
  bounds: [number, number, number, number];
  cell?: number;
  terrain: (x: number, z: number, n: Noise) => number;
  /** Distant mountain ring. */
  far?: { height: number; snow?: number; rugged?: number; color?: number; distance?: number };
  water?: { level: number; color?: number; foam?: boolean };
  trails: TrailDef[];
  structures?: StructureDef[];
  props?: PropDef[];
  clearings?: { x: number; z: number; r: number }[];
  spawn: { trail: string; s: number } | { x: number; z: number; yaw: number };
  finish?: { trail: string; s: number };
  checkpoints?: { trail: string; s: number }[];
  medals?: { gold: number; silver: number; bronze: number };
  tasks?: TaskDef[];
  collectibles?: { trail?: string; s?: number; d?: number; x?: number; z?: number; y?: number; h?: number }[];
  lessons?: LessonDef[];
  music?: 'chill' | 'drive' | 'desert' | 'night' | 'epic' | 'menu';
  reward?: number;
  treeScale?: number;
  forest?: (x: number, z: number, n: Noise) => number; // optional custom forest mask (0..1)
  sunAzimuth?: number; // degrees, overrides weather default
  accent?: number; // UI accent colour
  /** Stars needed to unlock. */
  unlock?: number;
}
