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
  spruce: { kind: 'conifer', height: 19, crown: 3.2, crownBase: 0.32, leafDark: 0x1c4428, leafLight: 0x5c9a42, bark: 0x6a5140, snow: 0, shade: 0.72 },
  pine: { kind: 'conifer', height: 16, crown: 3.3, crownBase: 0.5, leafDark: 0x285230, leafLight: 0x7fab4c, bark: 0x8a5f42, snow: 0, shade: 0.6 },
  cedar: { kind: 'conifer', height: 24, crown: 4.4, crownBase: 0.36, leafDark: 0x1a4630, leafLight: 0x4f9456, bark: 0x7a4f38, snow: 0, shade: 0.8 },
  fir_snow: { kind: 'conifer', height: 15.5, crown: 3.0, crownBase: 0.26, leafDark: 0x234a3c, leafLight: 0x5f8f74, bark: 0x66544a, snow: 0.38, shade: 0.7 },
  birch: { kind: 'broadleaf', height: 12.5, crown: 2.6, crownBase: 0.38, leafDark: 0xd08a12, leafLight: 0xffd24a, bark: 0xd9d6cc, snow: 0, shade: 0.5 },
  alder: { kind: 'broadleaf', height: 12, crown: 3.4, crownBase: 0.36, leafDark: 0x2a5a2a, leafLight: 0x74ad48, bark: 0x7a6a5a, snow: 0, shade: 0.6 },
  maple: { kind: 'broadleaf', height: 11.5, crown: 3.7, crownBase: 0.32, leafDark: 0xb83418, leafLight: 0xff8a32, bark: 0x6a544a, snow: 0, shade: 0.62 },
  juniper: { kind: 'bush', height: 3.6, crown: 1.7, crownBase: 0.18, leafDark: 0x4c5e3a, leafLight: 0x8f9c60, bark: 0x7a6a58, snow: 0, shade: 0.55 },
  cactus: { kind: 'cactus', height: 4.6, crown: 0.7, crownBase: 0, leafDark: 0x4a7a3c, leafLight: 0x8ab662, bark: 0x7fa860, snow: 0, shade: 0.5 },
  deadwood: { kind: 'dead', height: 9.5, crown: 0.6, crownBase: 0.3, leafDark: 0x5a5148, leafLight: 0x8a8076, bark: 0x7a7066, snow: 0, shade: 0.25 },
};
