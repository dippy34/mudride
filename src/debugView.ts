// Debug viewer: renders a course with an orbiting/fly camera. Used for headless screenshot checks.
import { PerspectiveCamera, Vector3, WebGLRenderer } from 'three';
import { buildWorld } from './world/world';
import { WorldView } from './render/worldView';
import { PostFX } from './render/post';
import { qualityPreset, type QualityId } from './render/quality';
import { COURSES } from './courses';
import { WEATHERS } from './render/atmosphere';
import type { WeatherId } from './world/course';

export async function debugView(params: URLSearchParams) {
  const id = params.get('course') ?? 'pinewood';
  const qid = (params.get('q') ?? 'medium') as QualityId;
  const def = COURSES.find((c) => c.id === id) ?? COURSES[0];
  const weather = (params.get('weather') ?? def.weather) as WeatherId;
  const q = qualityPreset(qid);
  const status = document.createElement('div');
  status.style.cssText = 'position:fixed;left:8px;top:8px;color:#fff;font:12px monospace;z-index:9;text-shadow:0 1px 2px #000';
  document.body.appendChild(status);
  const t0 = performance.now();
  const world = await buildWorld(def, (p, l) => { status.textContent = `${l} ${(p * 100) | 0}%`; });
  const tWorld = performance.now() - t0;
  const renderer = new WebGLRenderer({ antialias: false, powerPreference: 'high-performance', stencil: false });
  renderer.setPixelRatio(q.pixelRatio);
  renderer.setSize(innerWidth, innerHeight);
  renderer.shadowMap.enabled = q.shadows;
  document.getElementById('app')!.appendChild(renderer.domElement);
  const camera = new PerspectiveCamera(62, innerWidth / innerHeight, 0.1, 12000);
  const view = new WorldView(renderer, world, q, weather);
  const post = new PostFX(renderer, view.scene, camera, q.post);
  const w = WEATHERS[weather];
  post.setWeatherLook(w);
  if (params.get('tm')) post.setToneMapping(params.get('tm') as 'agx');
  const s = Number(params.get('s') ?? 60);
  const tr = world.main;
  const pp = tr.pointAt(s), dd = tr.dirAt(s);
  const p = [pp.x, pp.z], dir = [dd.x, dd.z];
  const y = tr.surfaceY(s, 0);
  const camMode = params.get('cam') ?? 'chase';
  const focus = new Vector3(p[0], y + 1, p[1]);
  const place = () => {
    if (camMode === 'high') camera.position.set(p[0] - dir[0] * 40 + 30, y + 35, p[1] - dir[1] * 40);
    else if (camMode === 'top') camera.position.set(p[0] + 0.1, y + 45, p[1] + 0.1);
    else if (camMode === 'side') camera.position.set(p[0] + dir[1] * 9, y + 2.2, p[1] - dir[0] * 9);
    else if (camMode === 'thumb') camera.position.set(p[0] - dir[0] * 11 + dir[1] * 4.5, y + 3.6, p[1] - dir[1] * 11 - dir[0] * 4.5);
    else camera.position.set(p[0] - dir[0] * 6, y + 2.3, p[1] - dir[1] * 6);
    camera.lookAt(p[0] + dir[0] * 12, y + (camMode === 'high' ? 0 : 0.6), p[1] + dir[1] * 12);
  };
  place();
  let frames = 0, last = performance.now();
  const info = { world: tWorld | 0, frames: 0, fps: 0, ready: false };
  (window as unknown as { __mr: unknown }).__mr = info;
  (window as unknown as { __view: unknown }).__view = { view, camera, world, renderer };
  const loop = () => {
    const now = performance.now();
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    view.update(dt, camera, focus, focus);
    if (params.has('nopost')) renderer.render(view.scene, camera); else post.render(dt);
    frames++;
    info.frames = frames;
    info.fps = frames / ((now - t0 - tWorld) / 1000);
    status.textContent = `${def.name} · ${weather} · ${q.label} · world ${tWorld | 0}ms · ${renderer.info.render.calls} calls · ${(renderer.info.render.triangles / 1000) | 0}k tris`;
    if (params.has('clean')) status.style.display = 'none';
    if (frames > 2) info.ready = true;
    requestAnimationFrame(loop);
  };
  addEventListener('resize', () => {
    renderer.setSize(innerWidth, innerHeight);
    camera.aspect = innerWidth / innerHeight;
    camera.updateProjectionMatrix();
    post.setSize(innerWidth, innerHeight);
  });
  loop();
}
