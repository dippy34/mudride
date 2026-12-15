import * as THREE from 'three';
import { Gfx, QUALITY } from './render/gfx';
import { WorldGfx } from './render/worldGfx';
import { levelById, LEVELS } from './sim/levels';
import { buildWorldSync } from './sim/world';

const params = new URLSearchParams(location.search);
const canvas = document.getElementById('game') as HTMLCanvasElement;
canvas.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;display:block';
document.body.style.margin = '0';
const gfx = new Gfx(canvas, QUALITY[(params.get('q') as 'low') ?? 'high'] ?? QUALITY.high);
gfx.autoScale = false;
const level = levelById(params.get('level') ?? 'pinecrest') ?? LEVELS[0];
const world = buildWorldSync(level);
const gen = WorldGfx.build(gfx, world);
let wg: WorldGfx;
for (;;) {
  const r = gen.next();
  if (r.done) {
    wg = r.value;
    break;
  }
}
const trail = world.trail;
const s = parseFloat(params.get('s') ?? '60');
const up = parseFloat(params.get('up') ?? '2.2');
const back = parseFloat(params.get('back') ?? '6');
const p = { x: 0, y: 0, z: 0 };
const q = { x: 0, y: 0, z: 0 };
trail.pointAt(s - back, 0, p);
trail.pointAt(s + 14, 0, q);
gfx.camera.position.set(p.x, world.terrain.heightAt(p.x, p.z) + up, p.z);
gfx.camera.lookAt(new THREE.Vector3(q.x, world.terrain.heightAt(q.x, q.z) + 0.8, q.z));
gfx.shadowFocus.set(q.x, q.y, q.z);
function resize(): void {
  gfx.resize(window.innerWidth, window.innerHeight, window.devicePixelRatio);
}
window.addEventListener('resize', resize);
resize();
let frames = 0;
function frame(t: number): void {
  wg.update(1 / 60);
  gfx.render(t / 1000, 16);
  frames++;
  (window as unknown as { __frames: number }).__frames = frames;
  (window as unknown as { __info: unknown }).__info = { nodes: wg.terrain.nodeCount, calls: gfx.renderer.info.render.calls, tris: gfx.renderer.info.render.triangles };
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
