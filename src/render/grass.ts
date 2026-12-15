// Ground cover: grass tufts, wildflowers, ferns and dry scrub drawn as instanced cards on a grid that
// wraps around the camera. Placement, height and tint are all derived on the GPU from the terrain maps.
import * as THREE from 'three';
import { Rng, TAU } from '../core/math';
import { LevelDef } from '../sim/levels';
import { CELL, Terrain } from '../sim/terrain';
import { Gfx } from './gfx';
import { GLSL_ATMOSPHERE, GLSL_GLOBALS, GLSL_LIGHTING, GLSL_NOISE, linearColor, pickGlobals } from './shaderlib';
import { TerrainTextures } from './terrainGfx';
import { canvasTexture, makeCanvas } from './textures';

function paintGrassAtlas(aniso: number): THREE.CanvasTexture {
  const F = 256;
  const { canvas, ctx } = makeCanvas(F * 4, F);
  const rng = new Rng(9001);
  const img = ctx.createImageData(F * 4, F);
  for (let i = 0; i < img.data.length; i += 4) {
    img.data[i] = img.data[i + 1] = img.data[i + 2] = 150;
    img.data[i + 3] = 0;
  }
  ctx.putImageData(img, 0, 0);
  ctx.lineCap = 'round';
  const blade = (x0: number, baseY: number, lean: number, h: number, w: number, shade: number): void => {
    const steps = 7;
    let px = x0;
    let py = baseY;
    for (let k = 1; k <= steps; k++) {
      const t = k / steps;
      const x = x0 + lean * t * t;
      const y = baseY - h * t;
      const g = Math.round(255 * shade * (0.55 + 0.45 * t));
      ctx.strokeStyle = `rgb(${g},${g},${g})`;
      ctx.lineWidth = Math.max(0.8, w * (1 - t * 0.85));
      ctx.beginPath();
      ctx.moveTo(px, py);
      ctx.lineTo(x, y);
      ctx.stroke();
      px = x;
      py = y;
    }
  };
  for (let frame = 0; frame < 4; frame++) {
    const ox = frame * F;
    ctx.save();
    ctx.beginPath();
    ctx.rect(ox + 1, 0, F - 2, F);
    ctx.clip();
    if (frame === 2) {
      // Fern: arching fronds with leaflets.
      for (let f = 0; f < 7; f++) {
        const dir = (f / 6 - 0.5) * 2;
        const len = rng.range(150, 215);
        const shade = rng.range(0.7, 1);
        let px = ox + F / 2;
        let py = F - 2;
        for (let k = 1; k <= 22; k++) {
          const t = k / 22;
          const x = ox + F / 2 + dir * len * 0.62 * t;
          const y = F - 2 - len * (t - 0.42 * t * t * (0.4 + Math.abs(dir)));
          const g = Math.round(255 * shade * (0.6 + 0.4 * t));
          ctx.strokeStyle = `rgb(${g},${g},${g})`;
          ctx.lineWidth = 2.4;
          ctx.beginPath();
          ctx.moveTo(px, py);
          ctx.lineTo(x, y);
          ctx.stroke();
          const ll = 26 * Math.sin(Math.PI * Math.min(1, t * 1.15)) + 3;
          const ang = Math.atan2(y - py, x - px);
          for (const sgn of [-1, 1]) {
            ctx.lineWidth = 4.2;
            ctx.beginPath();
            ctx.moveTo(x, y);
            ctx.lineTo(x + Math.cos(ang + sgn * 1.25) * ll, y + Math.sin(ang + sgn * 1.25) * ll);
            ctx.stroke();
          }
          px = x;
          py = y;
        }
      }
    } else {
      const n = frame === 3 ? 26 : 56;
      for (let i = 0; i < n; i++) {
        const x0 = ox + F / 2 + rng.gauss() * F * 0.12;
        const h = (frame === 3 ? rng.range(90, 215) : rng.range(110, 240)) * (1 - Math.min(0.5, Math.abs(x0 - ox - F / 2) / F));
        blade(x0, F - 1, rng.range(-1, 1) * F * 0.36, h, frame === 3 ? rng.range(2, 4) : rng.range(3, 6.5), rng.range(0.62, 1));
      }
      if (frame === 1) {
        // Wildflowers: saturated heads above the blades.
        const cols = ['#ffffff', '#ffd94a', '#c58bff', '#ff9ac4', '#ffffff'];
        for (let i = 0; i < 11; i++) {
          const x = ox + F / 2 + rng.range(-0.34, 0.34) * F;
          const y = rng.range(26, 120);
          ctx.strokeStyle = 'rgb(150,150,150)';
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.moveTo(x + rng.range(-10, 10), F - 2);
          ctx.lineTo(x, y);
          ctx.stroke();
          const c = cols[i % cols.length];
          ctx.fillStyle = c;
          for (let p = 0; p < 6; p++) {
            const a = (p / 6) * TAU;
            ctx.beginPath();
            ctx.ellipse(x + Math.cos(a) * 7, y + Math.sin(a) * 7, 6.5, 4.2, a, 0, TAU);
            ctx.fill();
          }
          ctx.fillStyle = c === '#ffd94a' ? '#c8742a' : '#ffcf3a';
          ctx.beginPath();
          ctx.arc(x, y, 4.2, 0, TAU);
          ctx.fill();
        }
      }
    }
    ctx.restore();
  }
  const tex = canvasTexture(canvas, aniso, true);
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
  return tex;
}

const GRASS_VERT = /* glsl */ `
${GLSL_GLOBALS}
${GLSL_NOISE}
uniform highp sampler2D tHeight;
uniform vec4 uFineGrid;
uniform vec4 uGridP;   // spacing, cells per side, radius, card height
uniform vec4 uDens;    // grass density, fern density, flower chance, dry chance
uniform vec4 uLines;   // tree line, snow line, -, -
varying vec2 vUv;
varying vec3 vWorld;
varying vec3 vN;
varying vec4 vInfo;    // colour mix, shade, frame, tint

float fineHeight(vec2 xz) {
  vec2 f = clamp((xz - uFineGrid.xy) / ${CELL.toFixed(1)}, vec2(0.0), uFineGrid.zw - 1.001);
  ivec2 i = ivec2(floor(f));
  vec2 t = f - floor(f);
  float a = texelFetch(tHeight, i, 0).r;
  float b = texelFetch(tHeight, i + ivec2(1, 0), 0).r;
  float c = texelFetch(tHeight, i + ivec2(0, 1), 0).r;
  float d = texelFetch(tHeight, i + ivec2(1, 1), 0).r;
  return mix(mix(a, b, t.x), mix(c, d, t.x), t.y);
}

void main() {
  float G = uGridP.y;
  float id = float(gl_InstanceID);
  vec2 cellIdx = vec2(mod(id, G), floor(id / G));
  vec2 camCell = floor(uCamPos.xz / uGridP.x);
  vec2 cell = camCell + mod(cellIdx - camCell, G) - G * 0.5;
  vec2 r1 = hash22(cell);
  vec2 r2 = hash22(cell + 71.7);
  vec2 r3 = hash22(cell + 153.1);
  vec2 xz = (cell + r1) * uGridP.x;
  vec2 tuv = (xz - uTerrainRect.xy) * uTerrainRect.zw;
  float inside = step(0.002, tuv.x) * step(0.002, tuv.y) * step(tuv.x, 0.998) * step(tuv.y, 0.998);
  vec4 mk = textureLod(uMaskMap, tuv, 0.0);
  vec4 tn = textureLod(uShadeMap, tuv, 0.0);
  vec2 nxz = tn.rg * 2.0 - 1.0;
  vec3 N = normalize(vec3(nxz.x, sqrt(max(1.0 - dot(nxz, nxz), 0.01)), nxz.y));
  float slope = 1.0 - N.y;
  float h = fineHeight(xz);

  vec4 nA = textureLod(uNoiseTex, xz * 0.0041, 0.0);
  vec4 nB = textureLod(uNoiseTex, xz * 0.039 + nA.rg * 0.2, 0.0);
  float treeLineF = smoothstep(uLines.x - 50.0, uLines.x + 60.0, h + (nA.r - 0.5) * 110.0);
  float snowAlt = smoothstep(uLines.y - 40.0, uLines.y + 60.0, h + (nA.a - 0.5) * 150.0 - slope * 170.0);
  float mixDry = smoothstep(0.36, 0.68, nA.b * 0.45 + nB.r * 0.55 + treeLineF * 0.3);

  float canopy = mk.a;
  float open = (1.0 - smoothstep(0.03, 0.22, mk.r)) * (1.0 - smoothstep(0.24, 0.4, slope + (nB.a - 0.5) * 0.2)) * (1.0 - snowAlt);
  float patchy = smoothstep(0.25, 0.6, nB.g * 0.6 + nB.b * 0.4 + 0.12);
  float fern = step(r3.x, canopy * uDens.y * 1.4) * step(0.3, canopy);
  float density = mix(uDens.x * mix(1.0, 0.22, smoothstep(0.2, 0.75, canopy)) * mix(0.35, 1.0, patchy), 1.0, fern);
  float d = distance(xz, uCamPos.xz);
  float fade = 1.0 - smoothstep(uGridP.z * 0.62, uGridP.z * 0.98, d);
  float keep = step(r2.x, density * open) * inside * step(0.001, fade);

  float frame = 0.0;
  if (fern > 0.5) frame = 2.0;
  else if (r3.y < uDens.w) frame = 3.0;
  else if (r2.y < uDens.z) frame = 1.0;

  float hgt = uGridP.w * mix(0.62, 1.38, r1.y * r1.y + 0.25 * r2.y) * mix(1.0, 1.7, step(1.5, frame) * step(frame, 2.5));
  hgt *= mix(0.55, 1.0, fade) * keep;
  float wdt = hgt * mix(1.25, 1.7, step(1.5, frame));
  float ang = r1.x * 6.2831853;
  float c = cos(ang);
  float s = sin(ang);
  vec3 lp = vec3(position.x * c - position.z * s, position.y, position.x * s + position.z * c);
  vec3 upv = normalize(mix(vec3(0.0, 1.0, 0.0), N, 0.6));
  float gust = textureLod(uNoiseTex, xz * 0.017 - uWind.xy * uTime * 0.07, 0.0).r;
  float sway = (gust * 0.9 - 0.25 + 0.2 * sin(uTime * 3.1 + r1.x * 9.0)) * uWind.z * 0.75;
  vec3 wp = vec3(xz.x, h - 0.03, xz.y) + vec3(lp.x, 0.0, lp.z) * wdt + upv * (lp.y * hgt);
  wp.xz += uWind.xy * sway * hgt * position.y * position.y;
  wp.y -= abs(sway) * hgt * 0.18 * position.y * position.y;

  vUv = vec2((uv.x + frame) * 0.25, uv.y);
  vWorld = wp;
  vN = N;
  vInfo = vec4(mixDry, mix(1.0, 0.72, canopy * 0.7) * tn.a, frame, r2.y);
  gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
}
`;

const GRASS_FRAG = /* glsl */ `
${GLSL_GLOBALS}
${GLSL_ATMOSPHERE}
${GLSL_LIGHTING}
uniform sampler2D tGrass;
uniform vec3 uGrass;
uniform vec3 uGrassDry;
uniform vec3 uFern;
varying vec2 vUv;
varying vec3 vWorld;
varying vec3 vN;
varying vec4 vInfo;
void main() {
  vec4 tex = texture2D(tGrass, vUv);
  float alpha = clamp((tex.a - 0.45) / max(fwidth(tex.a), 1e-3) + 0.5, 0.0, 1.0);
  if (alpha < 0.03) discard;
  float sat = max(tex.r, max(tex.g, tex.b)) - min(tex.r, min(tex.g, tex.b));
  float flower = smoothstep(0.08, 0.25, sat);
  vec3 base = mix(uGrass, uGrassDry, vInfo.x);
  if (vInfo.z > 2.5) base = uGrassDry * 1.15;
  else if (vInfo.z > 1.5) base = uFern;
  base *= mix(0.82, 1.2, vInfo.w);
  float lum = tex.r;
  vec3 albedo = base * (0.5 + 1.25 * vUv.y) * (0.45 + 0.9 * lum);
  albedo = mix(albedo, tex.rgb * 0.9, flower);
  vec3 N = normalize(vN);
  vec3 V = normalize(uCamPos - vWorld);
  float ndl = max(dot(N, uSunDir), 0.0);
  float vis = sunShadow(vWorld, N, bakedCanopy(vWorld)) * bakedShade(vWorld);
  vec3 amb = hemiAmbient(N) * vInfo.y * (0.5 + 0.5 * vUv.y);
  vec3 col = albedo * (uSunColor * (ndl * 0.8 + 0.2) * vis + amb);
  float back = pow(max(dot(V, -uSunDir), 0.0), 3.0);
  col += albedo * uSunColor * back * 0.6 * vis * vUv.y;
  col += lampLight(vWorld, N) * albedo;
  col = applyAtmosphere(col, vWorld);
  gl_FragColor = vec4(col, alpha);
}
`;

export class Grass {
  readonly group = new THREE.Group();
  private disposables: { dispose(): void }[] = [];

  constructor(gfx: Gfx, terrain: Terrain, textures: TerrainTextures, level: LevelDef) {
    const env = level.env;
    const q = gfx.quality.grass;
    if (q <= 0 || env.undergrowth <= 0.01) return;
    const atlas = paintGrassAtlas(gfx.maxAnisotropy);
    this.disposables.push(atlas);

    // Three crossed cards per tuft.
    const pos: number[] = [];
    const uv: number[] = [];
    const idx: number[] = [];
    for (let k = 0; k < 3; k++) {
      const a = (k / 3) * Math.PI + 0.3;
      const cx = Math.cos(a) * 0.5;
      const cz = Math.sin(a) * 0.5;
      const b = pos.length / 3;
      pos.push(-cx, 0, -cz, cx, 0, cz, -cx, 1, -cz, cx, 1, cz);
      uv.push(0.02, 0.01, 0.98, 0.01, 0.02, 0.99, 0.98, 0.99);
      idx.push(b, b + 1, b + 2, b + 2, b + 1, b + 3);
    }
    const desert = env.biome === 'desert';
    const snowy = env.biome === 'snow';
    const dens = env.undergrowth * (desert ? 0.3 : snowy ? 0.22 : 1);
    const dry = desert ? 0.85 : snowy ? 0.9 : env.biome === 'autumn' ? 0.28 : 0.07;
    const fernCol = linearColor(env.grass).lerp(new THREE.Color(0.02, 0.09, 0.02), 0.45);
    const layers = [
      { spacing: 0.36, cells: Math.round(96 * Math.sqrt(q)), height: 0.42 },
      { spacing: 0.95, cells: Math.round(130 * Math.sqrt(q)), height: 0.62 },
    ];
    for (const L of layers) {
      const geo = new THREE.InstancedBufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pos), 3));
      geo.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(uv), 2));
      geo.setIndex(idx);
      geo.instanceCount = L.cells * L.cells;
      const mat = new THREE.ShaderMaterial({
        vertexShader: GRASS_VERT,
        fragmentShader: GRASS_FRAG,
        uniforms: pickGlobals(gfx.globals, {
          tHeight: { value: textures.height },
          uFineGrid: { value: new THREE.Vector4(terrain.originX, terrain.originZ, terrain.nx, terrain.nz) },
          uGridP: { value: new THREE.Vector4(L.spacing, L.cells, L.spacing * L.cells * 0.5, L.height * (desert ? 0.8 : 1)) },
          uDens: { value: new THREE.Vector4(dens, env.undergrowth * (desert || snowy ? 0 : 0.5), env.flowers * 0.14, dry) },
          uLines: { value: new THREE.Vector4(env.treeLine, env.snowLine, 0, 0) },
          tGrass: { value: atlas },
          uGrass: { value: linearColor(env.grass) },
          uGrassDry: { value: linearColor(env.grassDry) },
          uFern: { value: fernCol },
        }),
        side: THREE.DoubleSide,
      });
      mat.alphaToCoverage = gfx.quality.msaa > 0;
      const mesh = new THREE.Mesh(geo, mat);
      mesh.frustumCulled = false;
      mesh.matrixAutoUpdate = false;
      this.group.add(mesh);
      this.disposables.push(geo, mat);
    }
  }

  dispose(): void {
    for (const d of this.disposables) d.dispose();
  }
}
