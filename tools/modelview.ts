// Dev tool: the bike and rider on a bare stage (see modelview.html).
//
// Query parameters (all optional) describe one view; a script can instead call
//   window.__mv.sheet([{...view}, ...], cols, tileW, tileH)  -> PNG data URL of a contact sheet
//   window.__mv.show({...view})                             -> render one view to the page
// View fields: bike, kit, speed (m/s), lean, steer, pitch, whip, look (degrees), compF, compR
// (total compression, m), crouch, shift, pedal (0..1), crank (degrees), brake, air, height (m),
// trick, trickBlend, trickPhase, skid, rider (0 hides him), ghost, cam (side, sideL, front, rear,
// rear34, front34, top, chase, close) or camYaw / camEl / camDist / camFov / camY, and
// anim (seconds of simulated time to run the pose springs before the still, crank turning).
import * as THREE from 'three';
import { DEG } from '../src/core/math';
import { Bike, COM_HEIGHT } from '../src/sim/bike';
import { BIKES, bikeById } from '../src/sim/bikes';
import { LEVELS } from '../src/sim/levels';
import { BikePose, capturePose, newPose } from '../src/sim/pose';
import { BikeModel, DEFAULT_KIT, RiderKit } from '../src/render/bikeModel';
import { Gfx, QUALITY } from '../src/render/gfx';
import { patchMaterial } from '../src/render/shaderlib';
import { Sky } from '../src/render/sky';

interface View {
  [k: string]: number | string | undefined;
}

const KITS: RiderKit[] = [
  DEFAULT_KIT,
  { jersey: 0x3f7d4f, pants: 0x1d2420, helmet: 0xe9e2c8, accent: 0xf2b134, gloves: 0x16171a, shoes: 0x2a2622, plate: '12' },
  { jersey: 0x2f7fd0, pants: 0x1c222c, helmet: 0xf4f6f8, accent: 0xff5a36, gloves: 0x101418, shoes: 0xe8e8e8, plate: '4' },
  { jersey: 0x2a2c34, pants: 0x15171b, helmet: 0x7d7cf0, accent: 0x9ff3ff, gloves: 0x0e0f12, shoes: 0x15171b, plate: '00' },
];

const CAMS: Record<string, { yaw: number; el: number; dist: number; fov: number; y: number; z?: number }> = {
  side: { yaw: -90, el: 4, dist: 4.6, fov: 30, y: 0.92 },
  sideL: { yaw: 90, el: 4, dist: 4.6, fov: 30, y: 0.92 },
  front: { yaw: 0, el: 6, dist: 4.6, fov: 30, y: 0.95 },
  rear: { yaw: 180, el: 8, dist: 4.6, fov: 30, y: 0.95 },
  rear34: { yaw: -145, el: 16, dist: 4.4, fov: 32, y: 0.9 },
  front34: { yaw: -38, el: 12, dist: 4.4, fov: 32, y: 0.9 },
  top: { yaw: 180, el: 78, dist: 5.2, fov: 30, y: 0.8 },
  chase: { yaw: 180, el: 14, dist: 3.9, fov: 68, y: 1.0, z: 1.2 },
  close: { yaw: -55, el: 8, dist: 2.3, fov: 30, y: 1.25 },
  wheel: { yaw: -90, el: 2, dist: 1.9, fov: 30, y: 0.4, z: -0.4 },
};

const canvas = document.getElementById('gl') as HTMLCanvasElement;
const sheetCanvas = document.getElementById('sheet') as HTMLCanvasElement;
const gfx = new Gfx(canvas, QUALITY.high);
gfx.autoScale = false;
const g = gfx.globals;
const env = LEVELS[0].env;
const sky = new Sky(g);
sky.applyEnv(env, 0);
gfx.exposure = 0.62 * env.exposure;
gfx.contrast = env.contrast;
gfx.saturation = env.saturation;
gfx.vignette = 0;
gfx.scene.add(sky.mesh);
sky.buildEnvironment(gfx.renderer, gfx.scene);
// No baked terrain shade on the stage: park the lookup rectangle far away.
g.uTerrainRect.value.set(1e7, 1e7, 1e-9, 1e-9);
g.uFogParams.value.set(0.00002, 1 / 500, 0, 1);
const sun = new THREE.DirectionalLight(0xffffff, 1);
sun.color.copy(g.uSunColor.value).multiplyScalar(Math.PI);
sun.position.copy(g.uSunDir.value).multiplyScalar(100);
gfx.scene.add(sun);
const lum = (c: THREE.Color): number => 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
gfx.scene.environmentIntensity = Math.min(2.5, Math.max(0.2, lum(g.uAmbSky.value) / Math.max(0.55 * lum(g.uSkyZenith.value) + 0.45 * lum(g.uSkyHorizon.value), 1e-3)));

const ground = new THREE.Mesh(new THREE.PlaneGeometry(400, 400), patchMaterial(new THREE.MeshStandardMaterial({ color: 0x9c8767, roughness: 1, metalness: 0 }), g));
const groundPivot = new THREE.Group();
groundPivot.add(ground);
gfx.scene.add(groundPivot);

let model: BikeModel | null = null;
let modelKey = '';
const pose: BikePose = newPose();

function num(v: View, k: string, d: number): number {
  const x = v[k];
  if (x === undefined || x === '') return d;
  const n = Number(x);
  return Number.isFinite(n) ? n : d;
}

function ensureModel(v: View): BikeModel {
  const spec = bikeById(String(v.bike ?? 'ridgeline'));
  const kit = Math.max(0, Math.min(KITS.length - 1, Math.round(num(v, 'kit', 0))));
  const ghost = num(v, 'ghost', 0) > 0;
  const key = `${spec.id}:${kit}:${ghost}`;
  if (!model || key !== modelKey) {
    model?.dispose();
    model = new BikeModel(gfx, spec, KITS[kit], { ghost });
    gfx.scene.add(model.group);
    modelKey = key;
  }
  model.setRiderVisible(num(v, 'rider', 1) > 0);
  return model;
}

/** Build a physics-consistent pose from the view's numbers and set the stage under it. */
function buildPose(v: View, crankDeg: number): void {
  const spec = bikeById(String(v.bike ?? 'ridgeline'));
  const b = new Bike(spec);
  const sag = 0.28 * Math.max(spec.travelRear, 0.06);
  const pitch = num(v, 'pitch', 0) * DEG;
  const air = num(v, 'air', 0);
  b.yaw = 0;
  b.pitch = pitch;
  b.lean = num(v, 'lean', 0) * DEG;
  b.steer = num(v, 'steer', 0) * DEG;
  b.comp[0] = num(v, 'compR', air > 0.5 ? 0 : sag);
  b.comp[1] = num(v, 'compF', air > 0.5 ? 0 : sag);
  const speed = num(v, 'speed', 8);
  b.speed = speed;
  b.speedFwd = speed;
  b.wheelRate[0] = b.wheelRate[1] = num(v, 'wheelRate', 0);
  b.wheelSpin[0] = num(v, 'spin', 0.4);
  b.wheelSpin[1] = num(v, 'spin', 0.4) + 0.9;
  b.crank = crankDeg * DEG;
  b.crankRate = 0;
  b.crouch = num(v, 'crouch', 0);
  b.shift = num(v, 'shift', 0);
  b.whip = num(v, 'whip', 0) * DEG;
  b.trick = Math.round(num(v, 'trick', 0));
  b.trickBlend = num(v, 'trickBlend', b.trick ? 1 : 0);
  b.trickPhase = num(v, 'trickPhase', 0.35);
  b.skid = num(v, 'skid', 0);
  b.onGround = air < 0.5;
  capturePose(b, num(v, 'brake', 0), pose);
  pose.air = air;
  pose.look = num(v, 'look', 0) * DEG;
  pose.pedalling = num(v, 'pedal', 0);
  // Put the midpoint between the tyre contacts on the stage origin.
  const L = spec.wheelbase;
  const a = L * 0.47 - b.shift;
  const hc = COM_HEIGHT - 0.12 * b.crouch;
  const comp = (b.comp[0] + b.comp[1]) * 0.5;
  const cy = -hc + comp - spec.wheelRadius;
  const cz = L / 2 - a;
  const c = Math.cos(-pitch);
  const s = Math.sin(-pitch);
  pose.x = 0;
  pose.y = -(cy * c - cz * s) + num(v, 'height', air > 0.5 ? 1.1 : 0);
  pose.z = -(cy * s + cz * c);
  ground.rotation.x = -Math.PI / 2 - pitch;
  ground.visible = num(v, 'ground', 1) > 0;
}

function setCamera(v: View): void {
  const preset = CAMS[String(v.cam ?? 'rear34')] ?? CAMS.rear34;
  const yaw = num(v, 'camYaw', preset.yaw) * DEG;
  const el = num(v, 'camEl', preset.el) * DEG;
  const dist = num(v, 'camDist', preset.dist);
  const ty = num(v, 'camY', preset.y) + (num(v, 'air', 0) > 0.5 ? num(v, 'height', 1.1) : 0);
  const tz = num(v, 'camZ', preset.z ?? 0.05);
  const cam = gfx.camera;
  cam.fov = num(v, 'camFov', preset.fov);
  cam.near = 0.1;
  cam.far = 5000;
  cam.position.set(Math.sin(yaw) * Math.cos(el) * dist, ty + Math.sin(el) * dist, tz + Math.cos(yaw) * Math.cos(el) * dist);
  cam.lookAt(0, ty, tz);
  cam.updateProjectionMatrix();
  cam.updateMatrixWorld(true);
}

let clock = 0;
function render(v: View): { tris: number; calls: number } {
  const m = ensureModel(v);
  const crank0 = num(v, 'crank', 0);
  const anim = num(v, 'anim', 0);
  if (anim > 0) {
    // Run the model's springs: start from a neutral snap, then hold this view's inputs.
    const steps = Math.max(1, Math.round(anim * 60));
    const cadence = num(v, 'cadence', 80) * 6; // degrees per second
    for (let i = 0; i <= steps; i++) {
      buildPose(v, crank0 + (num(v, 'pedal', 0) > 0 ? (cadence * i) / 60 : 0));
      m.update(pose, i === 0 ? 0 : 1 / 60);
    }
  } else {
    buildPose(v, crank0);
    m.update(pose, 0);
  }
  setCamera(v);
  gfx.shadowFocus.set(0, 0.8, 0);
  sky.update(gfx.camera);
  clock += 1 / 60;
  gfx.render(clock, 0);
  // Count what the model itself costs.
  let tris = 0;
  let calls = 0;
  m.group.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh || !mesh.visible) return;
    let p: THREE.Object3D | null = mesh.parent;
    while (p) {
      if (!p.visible) return;
      p = p.parent;
    }
    const geo = mesh.geometry;
    const range = geo.drawRange.count === Infinity ? (geo.index ? geo.index.count : geo.attributes.position.count) : geo.drawRange.count;
    tris += range / 3;
    calls++;
  });
  return { tris: Math.round(tris), calls };
}

function size(w: number, h: number): void {
  canvas.style.width = `${w}px`;
  canvas.style.height = `${h}px`;
  gfx.resize(w, h, 1);
}

const api = {
  show(v: View, w = 960, h = 720): { tris: number; calls: number } {
    size(w, h);
    return render(v);
  },
  /** Render many views into one image. Labels come from each view's `label`. */
  sheet(views: View[], cols = 4, tileW = 480, tileH = 400): string {
    size(tileW, tileH);
    const rows = Math.ceil(views.length / cols);
    sheetCanvas.width = cols * tileW;
    sheetCanvas.height = rows * tileH;
    const ctx = sheetCanvas.getContext('2d')!;
    ctx.fillStyle = '#111';
    ctx.fillRect(0, 0, sheetCanvas.width, sheetCanvas.height);
    views.forEach((v, i) => {
      const stats = render(v);
      const x = (i % cols) * tileW;
      const y = Math.floor(i / cols) * tileH;
      ctx.drawImage(canvas, 0, 0, canvas.width, canvas.height, x, y, tileW, tileH);
      ctx.fillStyle = 'rgba(0,0,0,0.55)';
      ctx.fillRect(x, y, tileW, 18);
      ctx.fillStyle = '#fff';
      ctx.font = '12px system-ui, sans-serif';
      ctx.fillText(`${v.label ?? ''}  [${stats.tris} tris, ${stats.calls} draws]`, x + 6, y + 13);
    });
    return sheetCanvas.toDataURL('image/png');
  },
  bikes: BIKES.map((b) => b.id),
};
(window as unknown as { __mv: typeof api }).__mv = api;

// Stand-alone use: one view from the query string.
const q: View = {};
new URLSearchParams(location.search).forEach((val, key) => {
  q[key] = val;
});
const stats = api.show(q, window.innerWidth || 960, window.innerHeight || 720);
(window as unknown as { __mvReady: unknown }).__mvReady = stats;
