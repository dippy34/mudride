// Menu backdrop: a real course world with the player's bike and rider, slow cinematic camera moves.
import { PerspectiveCamera, Quaternion, Vector3, type WebGLRenderer } from 'three';
import type { BikeSpec } from '../bike/specs';
import { WEATHERS } from '../render/atmosphere';
import { BikeModel } from '../render/bikeModel';
import { PostFX } from '../render/post';
import type { QualityPreset } from '../render/quality';
import { RiderModel, type RiderOutfit } from '../render/riderModel';
import { WorldView } from '../render/worldView';
import type { WeatherId } from '../world/course';
import type { World } from '../world/world';
import { makeSurface } from '../world/types';

export type ShowcaseView = 'home' | 'garage' | 'select';

export class Showcase {
  view: WorldView;
  post: PostFX;
  camera = new PerspectiveCamera(42, innerWidth / innerHeight, 0.1, 12000);
  bike: BikeModel;
  rider: RiderModel;
  private t = 0;
  private spot = new Vector3();
  private yaw = 0;
  private q = new Quaternion();
  private mode: ShowcaseView = 'home';
  private camPos = new Vector3();
  private camLook = new Vector3();
  private blend = 0;
  private anchors = { gripL: new Vector3(), gripR: new Vector3(), pedalL: new Vector3(), pedalR: new Vector3(), saddle: new Vector3(), bb: new Vector3() };
  orbit = 0;

  constructor(renderer: WebGLRenderer, public world: World, q: QualityPreset, weather: WeatherId, private spec: BikeSpec, frame: number, accent: number, outfit: RiderOutfit) {
    this.view = new WorldView(renderer, world, q, weather);
    this.post = new PostFX(renderer, this.view.scene, this.camera, { ...q.post, speedBlur: false });
    const w = WEATHERS[weather];
    this.post.setWeatherLook(w.exposure, w.bloom, !!w.night);
    this.bike = new BikeModel(spec, frame, accent);
    this.rider = new RiderModel(outfit, true);
    this.view.scene.add(this.bike.root, this.rider.group);
    this.bike.root.traverse((o) => { o.castShadow = true; });
    this.rider.group.traverse((o) => { o.castShadow = true; });
    // stand the bike a few metres down the trail from the spawn, angled for a three-quarter view
    const t = world.main;
    const s = Math.min(t.length - 5, (world.spawn.s ?? 0) + 14);
    const p = world.place({ s, d: 0.3 });
    const dir = t.dirAt(s);
    this.yaw = Math.atan2(dir.x, dir.z);
    const surf = makeSurface();
    const g = world.surfaceAt(p.x, p.z, p.y + 2, surf).h;
    this.spot.set(p.x, g, p.z);
    this.placeBike();
    this.camPos.copy(this.desiredPos(0));
    this.camLook.copy(this.spot).add(new Vector3(0, 0.8, 0));
    this.view.scene.updateMatrixWorld();
  }

  setBike(spec: BikeSpec, frame: number, accent: number) {
    if (spec.id !== this.spec.id) {
      this.bike.dispose();
      this.spec = spec;
      this.bike = new BikeModel(spec, frame, accent);
      this.bike.root.traverse((o) => { o.castShadow = true; });
      this.view.scene.add(this.bike.root);
      this.placeBike();
    } else this.bike.setColors(frame, accent);
  }

  setOutfit(o: RiderOutfit) { this.rider.setOutfit(o); }

  setView(m: ShowcaseView) { this.mode = m; }

  private placeBike() {
    const s = this.spec;
    // lean the bike a touch to the left: rider has a foot down
    const lean = 0.1;
    this.q.setFromAxisAngle(new Vector3(0, 1, 0), this.yaw).multiply(new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), -lean));
    const pos = this.spot.clone().add(new Vector3(0, s.comHeight - s.wheelR * 0.05, 0));
    this.bike.update({ pos, q: this.q, whip: 0, steer: 0.18, barAngle: 0, spinF: 0, spinR: 0, compF: s.travelF * 0.3, compR: s.travelR * 0.3, crank: 1.2 });
    this.bike.anchors(this.anchors);
    // left foot on the ground beside the bike
    const left = new Vector3(1, 0, 0).applyQuaternion(this.q);
    const fwd = new Vector3(0, 0, 1).applyQuaternion(this.q);
    this.anchors.pedalL.copy(this.spot).addScaledVector(left, 0.42).addScaledVector(fwd, 0.15);
    this.anchors.pedalL.y = this.spot.y + 0.05;
    this.rider.pose(pos, this.q, this.anchors, { crouch: 0.05, shift: -0.12, lean: 0.25, nh: 0, sm: 0, bar: 0, pedalling: false, look: -0.15, wave: 0 });
  }

  private desiredPos(t: number) {
    const fwd = new Vector3(Math.sin(this.yaw), 0, Math.cos(this.yaw));
    const left = new Vector3(fwd.z, 0, -fwd.x);
    const c = this.spot;
    if (this.mode === 'garage') {
      const a = 0.9 + Math.sin(t * 0.12) * 0.35 + this.orbit;
      return c.clone().addScaledVector(fwd, Math.cos(a) * 3.6).addScaledVector(left, Math.sin(a) * 3.6).add(new Vector3(0, 1.15, 0));
    }
    if (this.mode === 'select') {
      return c.clone().addScaledVector(fwd, -6).addScaledVector(left, -9).add(new Vector3(0, 4.6, 0));
    }
    const a = 2.2 + Math.sin(t * 0.05) * 0.5;
    return c.clone().addScaledVector(fwd, Math.cos(a) * 5.2).addScaledVector(left, Math.sin(a) * 5.2 - 1.2).add(new Vector3(0, 1.5 + Math.sin(t * 0.08) * 0.25, 0));
  }

  update(dt: number) {
    this.t += dt;
    this.blend = Math.min(1, this.blend + dt);
    const want = this.desiredPos(this.t);
    const g = this.world.hf.heightAt(want.x, want.z) + 0.6;
    if (want.y < g) want.y = g;
    const k = 1 - Math.exp(-dt * 2.2);
    this.camPos.lerp(want, k);
    const fwd = new Vector3(Math.sin(this.yaw), 0, Math.cos(this.yaw));
    const left = new Vector3(fwd.z, 0, -fwd.x);
    const look = this.spot.clone().add(new Vector3(0, this.mode === 'garage' ? 0.75 : 0.95, 0));
    // home: keep the rider on the right third of the frame (menu sits on the left)
    if (this.mode === 'home') look.addScaledVector(left, 1.6);
    if (this.mode === 'select') look.addScaledVector(fwd, 8).addScaledVector(left, 2);
    if (this.mode === 'garage') look.addScaledVector(left, -0.55);
    this.camLook.lerp(look, k);
    this.camera.position.copy(this.camPos);
    this.camera.lookAt(this.camLook);
    this.view.update(dt, this.camera, this.spot);
  }

  render(dt: number) { this.post.render(dt); }

  resize(w: number, h: number) {
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.post.setSize(w, h);
  }

  dispose() {
    this.post.dispose();
    this.bike.dispose();
    this.view.dispose();
  }
}
