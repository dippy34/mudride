// Biome palettes and vegetation rules shared by world generation and rendering.
import type { SurfaceMat } from './types';

export type TreeKind = 'pine' | 'fir' | 'cedar' | 'birch' | 'oak' | 'dead' | 'cactus' | 'juniper' | 'palm' | 'snowfir';
export type ShrubKind = 'bush' | 'fern' | 'sage' | 'tussock' | 'flower' | 'snowbush';
export type BiomeId = 'alpine' | 'forest' | 'rainforest' | 'desert' | 'snow' | 'highland' | 'harbor' | 'meadow' | 'urban';

export interface Biome {
  id: BiomeId;
  groundMat: SurfaceMat;
  trailMat: SurfaceMat;
  colors: {
    grass: number; grass2: number; dry: number;
    dirt: number; dirt2: number;
    rock: number; rock2: number;
    alt: number; // snow / sand / mud layer
  };
  /** Ground texture style for the base layer. */
  baseStyle: 'grass' | 'sand' | 'snow' | 'concrete' | 'moss';
  altStyle: 'mud' | 'snow' | 'sand' | 'gravel';
  grass: null | { density: number; height: number; base: number; tip: number; dry: number; flowers: number; flowerColors: number[] };
  trees: { kind: TreeKind; weight: number; scale: [number, number] }[];
  treeDensity: number; // trees per 100 m^2 in forested zones
  forestCover: number; // 0..1 fraction of land that is forest
  shrubs: { kind: ShrubKind; weight: number }[];
  shrubDensity: number;
  rockDensity: number;
  rockSlope: number; // slope (tan) above which rock is exposed
  particle: 'dust' | 'mud' | 'snow' | 'sand';
  ambience: 'forest' | 'meadow' | 'desert' | 'snow' | 'harbor' | 'rain' | 'highland' | 'city';
}

export const BIOMES: Record<BiomeId, Biome> = {
  alpine: {
    id: 'alpine', groundMat: 'grass', trailMat: 'dirt',
    colors: { grass: 0x5d8a35, grass2: 0x7ea041, dry: 0xa69a55, dirt: 0x8a6542, dirt2: 0x6b4a2f, rock: 0x8b8a86, rock2: 0x6c6a66, alt: 0x4a3524 },
    baseStyle: 'grass', altStyle: 'mud',
    grass: { density: 1, height: 0.42, base: 0x3d6a1f, tip: 0x9dbb55, dry: 0xb8a860, flowers: 0.025, flowerColors: [0xf4f0e0, 0xe8c840, 0xb07ad8, 0xe86a8a] },
    trees: [{ kind: 'pine', weight: 0.55, scale: [0.8, 1.35] }, { kind: 'fir', weight: 0.35, scale: [0.8, 1.3] }, { kind: 'birch', weight: 0.1, scale: [0.8, 1.1] }],
    treeDensity: 0.9, forestCover: 0.55,
    shrubs: [{ kind: 'bush', weight: 0.5 }, { kind: 'fern', weight: 0.3 }, { kind: 'flower', weight: 0.2 }], shrubDensity: 1,
    rockDensity: 0.5, rockSlope: 0.85, particle: 'dust', ambience: 'forest',
  },
  forest: {
    id: 'forest', groundMat: 'grass', trailMat: 'dirt',
    colors: { grass: 0x4a6e2a, grass2: 0x5f7f30, dry: 0x7f6a3a, dirt: 0x6e4c30, dirt2: 0x4e3420, rock: 0x7d7b76, rock2: 0x5d5b57, alt: 0x3a2818 },
    baseStyle: 'moss', altStyle: 'mud',
    grass: { density: 0.7, height: 0.38, base: 0x2f5418, tip: 0x7fa040, dry: 0x8a7a40, flowers: 0.01, flowerColors: [0xf4f0e0, 0xe8c840] },
    trees: [{ kind: 'fir', weight: 0.5, scale: [0.9, 1.5] }, { kind: 'pine', weight: 0.35, scale: [0.9, 1.4] }, { kind: 'oak', weight: 0.15, scale: [0.8, 1.2] }],
    treeDensity: 1.5, forestCover: 0.85,
    shrubs: [{ kind: 'fern', weight: 0.6 }, { kind: 'bush', weight: 0.4 }], shrubDensity: 1.6,
    rockDensity: 0.4, rockSlope: 0.9, particle: 'dust', ambience: 'forest',
  },
  rainforest: {
    id: 'rainforest', groundMat: 'grass', trailMat: 'mud',
    colors: { grass: 0x3f6626, grass2: 0x52782c, dry: 0x6d6a3a, dirt: 0x5a3e28, dirt2: 0x3d2919, rock: 0x6f736c, rock2: 0x4f544d, alt: 0x2e2216 },
    baseStyle: 'moss', altStyle: 'mud',
    grass: { density: 0.45, height: 0.35, base: 0x284a15, tip: 0x6c9638, dry: 0x6b6a36, flowers: 0, flowerColors: [] },
    trees: [{ kind: 'cedar', weight: 0.6, scale: [1.1, 1.8] }, { kind: 'fir', weight: 0.4, scale: [1.0, 1.6] }],
    treeDensity: 1.4, forestCover: 0.95,
    shrubs: [{ kind: 'fern', weight: 0.85 }, { kind: 'bush', weight: 0.15 }], shrubDensity: 2.6,
    rockDensity: 0.35, rockSlope: 1.0, particle: 'mud', ambience: 'rain',
  },
  desert: {
    id: 'desert', groundMat: 'sand', trailMat: 'sand',
    colors: { grass: 0xb98a5a, grass2: 0xc99a66, dry: 0xa88a5a, dirt: 0xb4693e, dirt2: 0x9a5532, rock: 0xb0603a, rock2: 0x8e4a2c, alt: 0xd8a878 },
    baseStyle: 'sand', altStyle: 'sand',
    grass: { density: 0.12, height: 0.3, base: 0x7a6a3a, tip: 0xc8b070, dry: 0xc8b070, flowers: 0, flowerColors: [] },
    trees: [{ kind: 'juniper', weight: 0.6, scale: [0.6, 1.1] }, { kind: 'cactus', weight: 0.25, scale: [0.7, 1.2] }, { kind: 'dead', weight: 0.15, scale: [0.6, 1.0] }],
    treeDensity: 0.12, forestCover: 0.35,
    shrubs: [{ kind: 'sage', weight: 1 }], shrubDensity: 0.8,
    rockDensity: 1.0, rockSlope: 0.55, particle: 'sand', ambience: 'desert',
  },
  snow: {
    id: 'snow', groundMat: 'snow', trailMat: 'snow',
    colors: { grass: 0xf2f5fa, grass2: 0xe3e9f2, dry: 0xd6dde8, dirt: 0xd9e0ea, dirt2: 0xbfc8d6, rock: 0x6d6f74, rock2: 0x4e5055, alt: 0xffffff },
    baseStyle: 'snow', altStyle: 'snow',
    grass: null,
    trees: [{ kind: 'snowfir', weight: 0.8, scale: [0.9, 1.5] }, { kind: 'fir', weight: 0.2, scale: [0.8, 1.2] }],
    treeDensity: 0.8, forestCover: 0.45,
    shrubs: [{ kind: 'snowbush', weight: 1 }], shrubDensity: 0.4,
    rockDensity: 0.7, rockSlope: 0.75, particle: 'snow', ambience: 'snow',
  },
  highland: {
    id: 'highland', groundMat: 'grass', trailMat: 'dirt',
    colors: { grass: 0x9a8a48, grass2: 0x7f8a3e, dry: 0xc2a860, dirt: 0x7a5a3a, dirt2: 0x5c4129, rock: 0x8a8a84, rock2: 0x6a6a64, alt: 0x4a3828 },
    baseStyle: 'grass', altStyle: 'gravel',
    grass: { density: 1.1, height: 0.55, base: 0x6a6428, tip: 0xd8c070, dry: 0xd8c070, flowers: 0.004, flowerColors: [0xf4f0e0] },
    trees: [{ kind: 'pine', weight: 0.5, scale: [0.8, 1.2] }, { kind: 'oak', weight: 0.5, scale: [0.8, 1.2] }],
    treeDensity: 0.25, forestCover: 0.18,
    shrubs: [{ kind: 'tussock', weight: 0.8 }, { kind: 'bush', weight: 0.2 }], shrubDensity: 1.6,
    rockDensity: 0.7, rockSlope: 0.7, particle: 'dust', ambience: 'highland',
  },
  harbor: {
    id: 'harbor', groundMat: 'concrete', trailMat: 'concrete',
    colors: { grass: 0x8e8e8a, grass2: 0x7a7a76, dry: 0x9a9a92, dirt: 0x6a6a68, dirt2: 0x555553, rock: 0x7a7a78, rock2: 0x5a5a58, alt: 0x3a3a3c },
    baseStyle: 'concrete', altStyle: 'gravel',
    grass: null,
    trees: [], treeDensity: 0, forestCover: 0,
    shrubs: [], shrubDensity: 0,
    rockDensity: 0, rockSlope: 9, particle: 'dust', ambience: 'harbor',
  },
  meadow: {
    id: 'meadow', groundMat: 'grass', trailMat: 'dirt',
    colors: { grass: 0x63922f, grass2: 0x86a83c, dry: 0xb0a450, dirt: 0x93683f, dirt2: 0x74502f, rock: 0x92918c, rock2: 0x6f6e6a, alt: 0x4a3524 },
    baseStyle: 'grass', altStyle: 'mud',
    grass: { density: 1.2, height: 0.36, base: 0x3f7020, tip: 0xa8c858, dry: 0xc8b860, flowers: 0.05, flowerColors: [0xf8f4e8, 0xf0d040, 0xc080e0, 0xf07090, 0xffffff] },
    trees: [{ kind: 'birch', weight: 0.4, scale: [0.8, 1.2] }, { kind: 'oak', weight: 0.3, scale: [0.8, 1.3] }, { kind: 'pine', weight: 0.3, scale: [0.8, 1.3] }],
    treeDensity: 0.5, forestCover: 0.3,
    shrubs: [{ kind: 'flower', weight: 0.5 }, { kind: 'bush', weight: 0.5 }], shrubDensity: 1.2,
    rockDensity: 0.25, rockSlope: 1.0, particle: 'dust', ambience: 'meadow',
  },
  urban: {
    id: 'urban', groundMat: 'concrete', trailMat: 'asphalt',
    colors: { grass: 0x6a8a3a, grass2: 0x7a9a42, dry: 0x9a9050, dirt: 0x6a6a68, dirt2: 0x555553, rock: 0x8a8580, rock2: 0x6a6560, alt: 0x3a3a3c },
    baseStyle: 'grass', altStyle: 'gravel',
    grass: { density: 0.5, height: 0.3, base: 0x3f6a20, tip: 0x98b850, dry: 0xb0a050, flowers: 0.01, flowerColors: [0xf0d040] },
    trees: [{ kind: 'palm', weight: 0.5, scale: [0.9, 1.2] }, { kind: 'oak', weight: 0.5, scale: [0.8, 1.1] }],
    treeDensity: 0.1, forestCover: 0.15,
    shrubs: [{ kind: 'bush', weight: 1 }], shrubDensity: 0.4,
    rockDensity: 0.1, rockSlope: 1.2, particle: 'dust', ambience: 'city',
  },
};
