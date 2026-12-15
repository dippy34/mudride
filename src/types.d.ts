declare module 'n8ao' {
  import type { Camera, Scene, Color } from 'three';
  export class N8AOPostPass {
    constructor(scene: Scene, camera: Camera, width?: number, height?: number);
    configuration: {
      aoSamples: number; aoRadius: number; denoiseSamples: number; denoiseRadius: number; distanceFalloff: number;
      intensity: number; color: Color; gammaCorrection: boolean; halfRes: boolean; screenSpaceRadius: boolean;
      depthAwareUpsampling: boolean; transparencyAware: boolean;
    };
    enabled: boolean;
    setQualityMode(mode: 'Performance' | 'Low' | 'Medium' | 'High' | 'Ultra'): void;
    setSize(w: number, h: number): void;
  }
}
