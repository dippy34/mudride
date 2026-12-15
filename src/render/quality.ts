// Graphics quality presets.
import type { VegQuality } from './vegetation';
import type { PostQuality } from './post';

export type QualityId = 'low' | 'medium' | 'high' | 'ultra';

export interface QualityPreset {
  label: string;
  pixelRatio: number;
  shadowSize: number;
  shadows: boolean;
  texSize: number;
  lodFactor: number;
  veg: VegQuality;
  post: PostQuality;
  precipMul: number;
}

export function qualityPreset(id: QualityId): QualityPreset {
  const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
  switch (id) {
    case 'low':
      return {
        label: 'Low', pixelRatio: Math.min(dpr, 1) * 0.8, shadowSize: 1024, shadows: true, texSize: 512, lodFactor: 2.0,
        veg: { treeDist: 380, lod0: 30, lod1: 110, shrubDist: 55, rockDist: 120, shadows: false, grassN: 0, grassSpacing: 0.5 },
        post: { ao: 0, bloom: false, smaa: true, msaa: 0, speedBlur: false }, precipMul: 0.4,
      };
    case 'medium':
      return {
        label: 'Medium', pixelRatio: Math.min(dpr, 1.25), shadowSize: 2048, shadows: true, texSize: 1024, lodFactor: 2.5,
        veg: { treeDist: 650, lod0: 45, lod1: 160, shrubDist: 85, rockDist: 200, shadows: true, grassN: 130, grassSpacing: 0.42 },
        post: { ao: 1, bloom: true, smaa: true, msaa: 0, speedBlur: true }, precipMul: 0.7,
      };
    case 'ultra':
      return {
        label: 'Ultra', pixelRatio: Math.min(dpr, 2), shadowSize: 4096, shadows: true, texSize: 2048, lodFactor: 3.6,
        veg: { treeDist: 1500, lod0: 90, lod1: 320, shrubDist: 170, rockDist: 420, shadows: true, grassN: 240, grassSpacing: 0.3 },
        post: { ao: 3, bloom: true, smaa: true, msaa: 0, speedBlur: true }, precipMul: 1,
      };
    case 'high':
    default:
      return {
        label: 'High', pixelRatio: Math.min(dpr, 1.5), shadowSize: 4096, shadows: true, texSize: 1024, lodFactor: 3.0,
        veg: { treeDist: 1000, lod0: 65, lod1: 230, shrubDist: 120, rockDist: 300, shadows: true, grassN: 180, grassSpacing: 0.36 },
        post: { ao: 2, bloom: true, smaa: true, msaa: 0, speedBlur: true }, precipMul: 1,
      };
  }
}
