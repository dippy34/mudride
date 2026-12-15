// Tree species: sizes shared by baked shadows, level-of-detail models and placement.
import { TreeSpecies } from '../sim/levels';

export interface SpeciesShape {
  kind: 'conifer' | 'broadleaf' | 'cactus' | 'dead' | 'bush';
  /** Height (m) and crown radius (m) at scale 1. */
  height: number;
  crown: number;
  /** Fraction of the height where the crown starts. */
  crownBase: number;
  /** sRGB colours: foliage dark / light, bark. */
  leafDark: number;
  leafLight: number;
  bark: number;
  /** 0..1 how much the crown is covered in snow. */
  snow: number;
  /** Shadow density 0..1. */
  shade: number;
}

export const SPECIES: Record<TreeSpecies, SpeciesShape> = {
  spruce: { kind: 'conifer', height: 17, crown: 2.7, crownBase: 0.16, leafDark: 0x16301c, leafLight: 0x3f6b33, bark: 0x4a3a2c, snow: 0, shade: 0.72 },
  pine: { kind: 'conifer', height: 15, crown: 2.9, crownBase: 0.42, leafDark: 0x1f3a20, leafLight: 0x55783a, bark: 0x6b4a34, snow: 0, shade: 0.6 },
  cedar: { kind: 'conifer', height: 23, crown: 3.7, crownBase: 0.22, leafDark: 0x12301f, leafLight: 0x356b3c, bark: 0x5a3a2a, snow: 0, shade: 0.8 },
  fir_snow: { kind: 'conifer', height: 15, crown: 2.5, crownBase: 0.14, leafDark: 0x1a3328, leafLight: 0x4a6b55, bark: 0x4a3c32, snow: 0.8, shade: 0.7 },
  birch: { kind: 'broadleaf', height: 12.5, crown: 2.6, crownBase: 0.38, leafDark: 0xb87a16, leafLight: 0xf2c53a, bark: 0xd9d6cc, snow: 0, shade: 0.5 },
  maple: { kind: 'broadleaf', height: 11.5, crown: 3.7, crownBase: 0.32, leafDark: 0x9a2c12, leafLight: 0xe8702a, bark: 0x51403a, snow: 0, shade: 0.62 },
  juniper: { kind: 'bush', height: 4.6, crown: 1.9, crownBase: 0.18, leafDark: 0x2c3f26, leafLight: 0x6b8048, bark: 0x7a6a58, snow: 0, shade: 0.55 },
  cactus: { kind: 'cactus', height: 5.2, crown: 0.7, crownBase: 0, leafDark: 0x35552e, leafLight: 0x6b8f4a, bark: 0x4b6b3a, snow: 0, shade: 0.5 },
  deadwood: { kind: 'dead', height: 9.5, crown: 0.6, crownBase: 0.3, leafDark: 0x5a5148, leafLight: 0x8a8076, bark: 0x7a7066, snow: 0, shade: 0.25 },
};
