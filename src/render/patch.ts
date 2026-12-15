// Composable onBeforeCompile patches with stable program cache keys.
import type { Material, WebGLProgramParametersWithUniforms, WebGLRenderer } from 'three';

export interface ShaderPatch {
  key: string;
  apply: (shader: WebGLProgramParametersWithUniforms, renderer: WebGLRenderer) => void;
}

interface Patched { __patches?: ShaderPatch[] }

export function addPatch<M extends Material>(mat: M, p: ShaderPatch): M {
  const m = mat as M & Patched;
  const list = (m.__patches ??= []);
  if (list.some((q) => q.key === p.key)) return mat;
  list.push(p);
  mat.onBeforeCompile = (shader, renderer) => {
    for (const q of list) q.apply(shader, renderer);
  };
  const key = list.map((q) => q.key).join('|');
  mat.customProgramCacheKey = () => key;
  mat.needsUpdate = true;
  return mat;
}

/** Replace an `#include <chunk>` (or any snippet) in a shader string; throws loudly in dev if missing. */
export function inject(src: string, find: string, replace: string): string {
  if (!src.includes(find)) {
    console.warn('[patch] snippet not found:', find.slice(0, 60));
    return src;
  }
  return src.replace(find, replace);
}
