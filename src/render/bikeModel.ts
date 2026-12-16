// The bike and its rider as the game draws them.
//
// The bike is a rig built from its spec (see bikeBuild.ts) and posed from a physics snapshot:
// suspension, steering, wheels and drivetrain all move. The rider is solved every frame on top of it:
// hands on the grips, feet on the pedals, and a posture (hips, chest, head) that follows what the bike
// is doing - attack position by default, weight back for manuals and steep ground, forward under
// braking, a deep squat while a jump is being wound up and a full extension when it is let go. Every
// change of posture goes through a spring, so nothing snaps. After a crash the same body is driven by
// the ragdoll.
import * as THREE from 'three';
import { DEG, TAU, clamp, clamp01, lerp, smoothstep, wrapAngle } from '../core/math';
import { COM_HEIGHT, TRICK_BARSPIN, TRICK_NOFOOTER, TRICK_NOHANDER, TRICK_SUPERMAN, TRICK_TAILWHIP } from '../sim/bike';
import { BikeSpec } from '../sim/bikes';
import { BikePose } from '../sim/pose';
import { BikeRig, buildBike } from './bikeBuild';
import { V3, makeSurfaceLookup } from './bikeGeo';
import { Gfx } from './gfx';
import { ANKLE_HEIGHT, DEFAULT_KIT, J, JOINT_COUNT, OnboardView, RIDER, RiderBody, RiderDraw, RiderKit, drawKitAtlas } from './riderBody';
import { patchMaterial } from './shaderlib';
import { canvasTexture } from './textures';

export { DEFAULT_KIT, J, JOINT_COUNT, RIDER };
export type { OnboardView, RiderKit };

/** Half the thickness of a pedal platform. */
const PEDAL_TOP = 0.011;

const tA = new THREE.Vector3();
const tB = new THREE.Vector3();
const tC = new THREE.Vector3();
const tD = new THREE.Vector3();
const tE = new THREE.Vector3();
const tM = new THREE.Matrix4();
const bX = new THREE.Vector3();
const bY = new THREE.Vector3();
const bZ = new THREE.Vector3();

/** Orient an object so its +Y runs along `yDir`, with +X as close to `xHint` as that allows. */
function setFrame(o: THREE.Object3D, origin: V3, yDir: V3, xHint: V3): void {
  bY.copy(yDir);
  if (bY.lengthSq() < 1e-10) bY.set(0, 1, 0);
  bY.normalize();
  bZ.crossVectors(xHint, bY);
  if (bZ.lengthSq() < 1e-8) bZ.crossVectors(bY.x * bY.x > 0.9 ? tE.set(0, 0, 1) : tE.set(1, 0, 0), bY);
  bZ.normalize();
  bX.crossVectors(bY, bZ);
  tM.makeBasis(bX, bY, bZ);
  o.quaternion.setFromRotationMatrix(tM);
  o.position.copy(origin);
}

/** Two-bone IK from `a` to `target`; the joint bends towards `pole`. Writes the joint and the reached end. */
function ik2(a: V3, target: V3, l1: number, l2: number, pole: V3, mid: V3, end: V3): void {
  tA.subVectors(target, a);
  let d = tA.length();
  if (d < 1e-5) {
    tA.set(0, -1, 0);
    d = 1e-5;
  } else {
    tA.multiplyScalar(1 / d);
  }
  const dc = clamp(d, Math.abs(l1 - l2) + 0.01, (l1 + l2) * 0.999);
  const x = (l1 * l1 - l2 * l2 + dc * dc) / (2 * dc);
  const h = Math.sqrt(Math.max(0, l1 * l1 - x * x));
  tB.copy(pole).addScaledVector(tA, -pole.dot(tA));
  if (tB.lengthSq() < 1e-8) tB.set(1, 0, 0).addScaledVector(tA, -tA.x);
  tB.normalize();
  mid.copy(a).addScaledVector(tA, x).addScaledVector(tB, h);
  end.copy(a).addScaledVector(tA, dc);
}

/** Blend factor that moves a value `rate` of the way per second; a non-positive step snaps. */
function ease(rate: number, dt: number): number {
  return dt > 0 ? 1 - Math.exp(-rate * dt) : 1;
}

/** A damped spring chasing a moving target. `w` is its natural frequency (rad/s), `z` its damping ratio. */
class Spring {
  x = 0;
  v = 0;

  step(target: number, w: number, z: number, dt: number): number {
    if (!(dt > 0)) {
      this.x = target;
      this.v = 0;
      return target;
    }
    const n = Math.max(1, Math.ceil((Math.min(dt, 0.25) * w) / 0.35));
    const h = Math.min(dt, 0.25) / n;
    for (let i = 0; i < n; i++) {
      this.v += (w * w * (target - this.x) - 2 * z * w * this.v) * h;
      this.x += this.v * h;
    }
    return this.x;
  }
}

export class BikeModel {
  readonly group = new THREE.Group();
  /** World-space joint positions of the rider after the last update (see `J`). */
  readonly joints = new Float32Array(JOINT_COUNT * 3);
  /** World position and facing of the rider's head, and of the breastbone, for onboard cameras. */
  readonly headPos: THREE.Vector3;
  readonly headDir: THREE.Vector3;
  readonly chestPos: THREE.Vector3;
  readonly chestDir: THREE.Vector3;
  readonly spec: BikeSpec;

  private gfx: Gfx;
  private ghost: boolean;
  private lampMat: THREE.MeshStandardMaterial | null = null;
  private textures: THREE.Texture[] = [];
  private mats: THREE.Material[] = [];
  private rig: BikeRig;
  private riderBody: RiderBody;

  private body = new THREE.Group();
  private rockG = new THREE.Group();
  private frame = new THREE.Group();
  private whipGroup = new THREE.Group();

  private inv = new THREE.Matrix4();
  private jb: THREE.Vector3[] = [];
  private footUp = [new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 1, 0)];
  private footFwd = [new THREE.Vector3(0, 0, 1), new THREE.Vector3(0, 0, 1)];
  private aGripL = new THREE.Vector3();
  private aGripR = new THREE.Vector3();
  private aSaddle = new THREE.Vector3();
  private aAxle = new THREE.Vector3();
  private pelvis = new THREE.Vector3();
  private chest = new THREE.Vector3();
  private headFwd = new THREE.Vector3();
  private headUp = new THREE.Vector3();
  private draw: RiderDraw = {};

  /** Slow-moving posture state: every input the rider reacts to, smoothed. */
  private s = {
    lean: 0,
    look: 0,
    slope: 0,
    brake: 0,
    pedal: 0,
    still: 0,
    manual: 0,
    nose: 0,
    seat: 0,
    sprint: 0,
    pedalTime: 0,
    charge: 0,
    chargePeak: 0,
    pop: 0,
    popArmed: false,
    prevCrouch: 0,
    drop: 0,
    rock: 0,
    footPitch: [0, 0],
    pitchRate: 0,
    prevPitch: 0,
    time: 0,
  };
  private spX = new Spring();
  private spY = new Spring();
  private spZ = new Spring();
  private spTau = new Spring();

  constructor(gfx: Gfx, spec: BikeSpec, kit: RiderKit = DEFAULT_KIT, opts: { ghost?: boolean; rider?: boolean } = {}) {
    this.gfx = gfx;
    this.spec = spec;
    this.ghost = !!opts.ghost;
    const g = gfx.globals;
    let main: THREE.Material;
    if (this.ghost) {
      main = patchMaterial(new THREE.MeshBasicMaterial({ color: new THREE.Color(0.55, 0.95, 1.25), transparent: true, opacity: 0.3, depthWrite: true }), g, { shadow: false });
    } else {
      // One material for the whole bike and rider: colour from the vertices (times the kit artwork),
      // gloss, metal and clearcoat from a small lookup, facets from flat shading.
      const atlas = canvasTexture(drawKitAtlas(kit, { paint: spec.paint, accent: spec.accent }), gfx.maxAnisotropy, true);
      const lookup = makeSurfaceLookup();
      this.textures.push(atlas, lookup);
      main = patchMaterial(
        new THREE.MeshPhysicalMaterial({ color: 0xffffff, vertexColors: true, map: atlas, roughnessMap: lookup, metalnessMap: lookup, clearcoatMap: lookup, roughness: 1, metalness: 1, clearcoat: 1, clearcoatRoughness: 0.16, flatShading: true }),
        g,
      );
      this.lampMat = patchMaterial(new THREE.MeshStandardMaterial({ color: 0x3a3d44, emissive: 0xfff2d8, emissiveIntensity: 0, metalness: 0, roughness: 0.4 }), g);
      this.mats.push(this.lampMat);
    }
    this.mats.push(main);
    const blur = (): THREE.Material => {
      if (this.ghost) return main;
      const m = patchMaterial(new THREE.MeshStandardMaterial({ color: 0xb4b7bd, transparent: true, opacity: 0, depthWrite: false, side: THREE.DoubleSide, metalness: 0.3, roughness: 0.6 }), g);
      this.mats.push(m);
      return m;
    };
    this.rig = buildBike(spec, { main, blur, lamp: this.lampMat });

    for (let i = 0; i < JOINT_COUNT; i++) this.jb.push(new THREE.Vector3());
    this.body.matrixAutoUpdate = false;
    this.group.add(this.body);
    this.body.add(this.rockG);
    this.rockG.add(this.frame);
    this.frame.add(this.whipGroup);
    this.whipGroup.position.copy(this.rig.crown);
    this.rig.inner.position.copy(this.rig.crown).multiplyScalar(-1);
    this.whipGroup.add(this.rig.inner);

    this.riderBody = new RiderBody(kit, main);
    this.headPos = this.riderBody.headPos;
    this.headDir = this.riderBody.headDir;
    this.chestPos = this.riderBody.chestPos;
    this.chestDir = this.riderBody.chestDir;
    this.group.add(this.riderBody.group);
    this.riderBody.group.visible = opts.rider !== false;

    if (!this.ghost) {
      this.group.traverse((o) => {
        const m = o as THREE.Mesh;
        if (m.isMesh && !m.userData.noShadow) gfx.addCaster(m);
      });
    } else {
      this.group.traverse((o) => {
        o.renderOrder = 20;
      });
    }
  }

  // ------------------------------------------------------------------------------------------------
  // Posing
  // ------------------------------------------------------------------------------------------------

  /** Pose the bike and rider from a physics snapshot. `dt` drives the rider's springs; 0 snaps them. */
  update(p: BikePose, dt: number): void {
    const sp = this.spec;
    const L = sp.wheelbase;
    const a = L * 0.47 - p.shift;
    const hc = COM_HEIGHT - 0.12 * p.crouch;
    const R = sp.wheelRadius;
    this.signals(p, dt);

    // Body space -> world. On the ground the bike leans about the tyre contact line.
    const comp = (p.travelR + p.absorbR + p.travelF + p.absorbF) * 0.5;
    const pivotY = lerp(-(hc + R) + comp, 0, p.air);
    const roll = p.lean + p.whip * 0.5;
    const whipYaw = p.whip * 0.62;
    const zf = (L - a) * 0.6;
    const bm = this.body.matrix;
    bm.makeRotationY(p.yaw);
    bm.multiply(tM.makeRotationX(-p.pitch));
    bm.multiply(tM.makeTranslation(0, pivotY, 0));
    bm.multiply(tM.makeRotationZ(-roll));
    bm.multiply(tM.makeTranslation(0, -pivotY, 0));
    if (whipYaw !== 0) {
      bm.multiply(tM.makeTranslation(0, 0, zf));
      bm.multiply(tM.makeRotationY(whipYaw));
      bm.multiply(tM.makeTranslation(0, 0, -zf));
    }
    bm.premultiply(tM.makeTranslation(p.x, p.y, p.z));
    this.poseBike(p, a, hc, pivotY);
    this.body.matrixWorldNeedsUpdate = true;
    this.group.updateMatrixWorld(true);
    this.poseRider(p, dt);
  }

  /** Smooth the inputs the posture depends on, and work out the slow states (seated, sprinting, pop). */
  private signals(p: BikePose, dt: number): void {
    const s = this.s;
    const ground = 1 - p.air;
    const tk = p.trick !== 0 ? p.trickBlend : 0;
    const slope = p.pitch - p.pitchRel;
    s.lean = lerp(s.lean, p.lean, ease(10, dt));
    s.look = lerp(s.look, p.look, ease(7, dt));
    s.slope = lerp(s.slope, slope, ease(6, dt));
    s.brake = lerp(s.brake, p.brake * ground, ease(9, dt));
    s.pedal = lerp(s.pedal, p.pedalling * ground, ease(8, dt));
    s.still = lerp(s.still, (1 - smoothstep(0.4, 3, p.speed)) * ground, ease(4, dt));
    s.manual = lerp(s.manual, smoothstep(0.08, 0.42, p.pitchRel) * ground, ease(10, dt));
    s.nose = lerp(s.nose, smoothstep(0.06, 0.36, -p.pitchRel) * ground, ease(10, dt));
    s.charge = lerp(s.charge, p.charge, ease(p.charge > s.charge ? 14 : 30, dt));

    // Sit down only for a steady spin on easy ground; everything else is ridden standing.
    if (dt > 0) {
      s.pedalTime = p.pedalling > 0.5 && p.air < 0.5 ? s.pedalTime + dt : Math.max(0, s.pedalTime - 4 * dt);
      s.time += dt;
    } else {
      s.pedalTime = 0;
    }
    const sit = this.rig.fg.dropper > 0 && s.pedalTime > 1.2 && p.speed > 2 && p.speed < 9.5 && Math.abs(p.lean) < 0.22 && slope > -0.1 && p.crouch < 0.1 && p.air < 0.05 && tk < 0.05 && p.brake < 0.1;
    s.seat = lerp(s.seat, sit ? 1 : 0, ease(sit ? 3.5 : 6, dt));
    // Out of the saddle the effort shows; spun out at speed it settles into a tuck.
    s.sprint = s.pedal * (1 - s.seat) * (1 - 0.6 * smoothstep(10.5, 16, p.speed));

    // Letting go of a preload: the rider drives up off the pedals, harder the longer it was held.
    if (dt > 0) {
      if (p.crouch > s.prevCrouch + 1e-4) s.popArmed = true;
      if (p.crouch > 0.05) s.chargePeak = Math.max(s.chargePeak, p.charge);
      if (s.popArmed && s.prevCrouch > 0.25 && p.crouch < s.prevCrouch - 0.03) {
        s.pop = Math.max(s.pop, 0.4 + 0.6 * s.chargePeak);
        s.popArmed = false;
      }
      if (p.crouch <= 0.05) s.chargePeak = 0;
      s.pop *= Math.exp(-4.2 * dt);
      s.pitchRate = lerp(s.pitchRate, wrapAngle(p.pitch - s.prevPitch) / dt, ease(8, dt));
    } else {
      s.pop = 0;
      s.popArmed = false;
      s.chargePeak = p.charge;
      s.pitchRate = 0;
    }
    s.prevCrouch = p.crouch;
    s.prevPitch = p.pitch;

    // Coasting through a corner the cranks turn to put the outside foot down.
    const drop = 1.05 * smoothstep(0.14, 0.52, Math.abs(s.lean)) * Math.sign(s.lean) * Math.cos(p.crank) * (1 - s.pedal) * ground * (1 - tk);
    s.drop = lerp(s.drop, drop, ease(7, dt));
    // Sprinting out of the saddle the bike rocks away from the foot that is pushing.
    s.rock = 0.12 * s.sprint * Math.cos(p.crank - 0.35) * ground;
    // Heels drop in the attack position, further under braking and on steep ground; ankles work when pedalling.
    const steep = clamp01((-s.slope - 0.17) / 0.5);
    const heel = (0.13 + 0.2 * s.brake + 0.12 * steep) * ground + 0.04 * p.air - 0.08 * s.sprint - 0.05 * s.seat;
    s.footPitch[0] = heel + 0.16 * s.pedal * Math.sin(p.crank + Math.PI - 0.6);
    s.footPitch[1] = heel + 0.16 * s.pedal * Math.sin(p.crank - 0.6);
  }

  /** Internal state of the bike: suspension, steering, wheels, drivetrain. */
  private poseBike(p: BikePose, a: number, hc: number, pivotY: number): void {
    const sp = this.spec;
    const rig = this.rig;
    const s = this.s;
    const L = sp.wheelbase;
    // The frame hangs off a pivot on the ground line, so a sprinting rider can rock it side to side.
    this.rockG.position.set(0, pivotY, 0);
    this.rockG.rotation.z = -s.rock;
    this.frame.position.set(0, -hc + p.absorbR - pivotY, -a);
    this.frame.rotation.x = -Math.atan2(p.absorbF - p.absorbR, L);
    let whipAng = 0;
    let barAng = 0;
    if (p.trick === TRICK_TAILWHIP) whipAng = TAU * p.trickPhase;
    if (p.trick === TRICK_BARSPIN) barAng = TAU * p.trickPhase;
    this.whipGroup.quaternion.setFromAxisAngle(rig.us, whipAng);
    rig.front.rotation.y = p.steer - p.whip * 0.5 + barAng - whipAng;
    rig.lowers.position.y = p.travelF / Math.sin(rig.headAngle);
    rig.seat.position.copy(rig.sd).multiplyScalar(rig.fg.dropper * s.seat);

    // Rear suspension.
    let axY = 0;
    let axZ = 0;
    if (rig.fullSus) {
      const dy = -rig.pivot.y;
      const dz = -rig.pivot.z;
      const len = Math.hypot(dy, dz);
      const a0 = Math.asin(clamp(dy / len, -1, 1));
      const a1 = Math.asin(clamp((dy + p.travelR) / len, -1, 1));
      const d = a1 - a0;
      rig.swing.rotation.x = d;
      axY = rig.pivot.y + Math.sin(a1) * len;
      axZ = rig.pivot.z - Math.cos(a1) * len;
      // Shock between the down tube mount and the moving eye on the swingarm.
      const ey = rig.eye0.y - rig.pivot.y;
      const ez = rig.eye0.z - rig.pivot.z;
      const c = Math.cos(d);
      const sn = Math.sin(d);
      tC.set(0, rig.pivot.y + ey * c - ez * sn, rig.pivot.z + ey * sn + ez * c);
      tD.subVectors(tC, rig.shockMount);
      const ex = tE.set(1, 0, 0);
      if (rig.shockBody && rig.shockShaft) {
        const len1 = tD.length();
        setFrame(rig.shockBody, rig.shockMount, tD, ex);
        tD.multiplyScalar(-1);
        setFrame(rig.shockShaft, tC, tD, ex);
        if (rig.spring) {
          setFrame(rig.spring, tC, tD, tE.set(1, 0, 0));
          rig.spring.position.addScaledVector(tD.normalize(), 0.02);
          rig.spring.scale.set(1, Math.max(0.2, (len1 - 0.058) / rig.springLen), 1);
        }
      }
    }

    // Wheels: knobs and spokes while they can be seen, a smeared stand-in and a blur disc at speed.
    const rates = [p.rateR, p.rateF];
    const spins = [p.spinR, p.spinF];
    for (let i = 0; i < 2; i++) {
      const w = rig.wheels[i];
      w.spin.rotation.x = spins[i];
      if (this.ghost) continue;
      const b = smoothstep(9, 28, Math.abs(rates[i]));
      const fast = b > 0.55;
      w.detail.visible = !fast;
      w.fast.visible = fast;
      w.blur.visible = b > 0.02;
      (w.blurMat as THREE.MeshStandardMaterial).opacity = 0.3 * b;
    }

    // Drivetrain.
    const crank = p.crank + s.drop;
    rig.cranks.rotation.x = crank;
    for (let i = 0; i < 2; i++) rig.pedals[i].rotation.x = -crank - s.footPitch[i];
    const ex = tE.set(1, 0, 0);
    const single = sp.frame === 'jumper';
    const cx = rig.chainX;
    tA.set(cx, rig.bb.y + rig.ringR * 0.97, rig.bb.z);
    tB.set(cx, axY + rig.cogR * 0.95, axZ).sub(tA);
    setFrame(rig.chain[0], tA, tB, ex);
    rig.chain[0].scale.y = tB.length();
    tA.set(cx, rig.bb.y - rig.ringR * 0.97, rig.bb.z);
    if (single) tB.set(cx, axY - rig.cogR * 0.95, axZ);
    else tB.set(cx - 0.004, axY - 0.132, axZ + 0.052);
    tB.sub(tA);
    setFrame(rig.chain[1], tA, tB, tE.set(1, 0, 0));
    rig.chain[1].scale.y = tB.length();
  }

  private toBody(m: THREE.Object3D, out: V3): V3 {
    return out.setFromMatrixPosition(m.matrixWorld).applyMatrix4(this.inv);
  }

  /** Solve the rider's joints in body space, then draw them in world space. */
  private poseRider(p: BikePose, dt: number): void {
    const Rr = RIDER;
    const rig = this.rig;
    const sp = this.spec;
    const fg = rig.fg;
    const s = this.s;
    const jb = this.jb;
    const inv = this.inv.copy(this.body.matrix).invert();
    const gripL = this.toBody(rig.gripL, this.aGripL);
    const gripR = this.toBody(rig.gripR, this.aGripR);
    const saddle = this.toBody(rig.saddleM, this.aSaddle);
    const axle = this.toBody(rig.wheels[0].root, this.aAxle);

    const ground = 1 - p.air;
    const tr = p.trick;
    const tk = tr !== 0 ? p.trickBlend : 0;
    const leanS = Math.sin(s.lean) * ground;
    const absorb = (p.absorbR + p.absorbF) * 0.5;

    // --- Feet: planted on the pedals, which carry the heel drop --------------------------------------
    const anL = jb[J.anL];
    const anR = jb[J.anR];
    for (let i = 0; i < 2; i++) {
      const m = rig.pedals[i].matrixWorld;
      const up = this.footUp[i].setFromMatrixColumn(m, 1).normalize();
      const fw = this.footFwd[i].setFromMatrixColumn(m, 2).normalize();
      (i === 0 ? anL : anR)
        .setFromMatrixPosition(m)
        .addScaledVector(up, PEDAL_TOP + ANKLE_HEIGHT)
        .addScaledVector(fw, -0.055)
        .applyMatrix4(inv);
    }
    let footFlat = 1;

    // --- Where the hips want to be ------------------------------------------------------------------
    // Height is measured from where the bottom bracket rests under the centre of mass, so the bike
    // can come up under the rider (bumps, preload) while the hips hold their line; fore and aft from
    // the bottom bracket before the rider's weight shift, which already slides the bike underneath.
    const bbY0 = -COM_HEIGHT - fg.bbDrop;
    const bbZ0 = -0.47 * sp.wheelbase + fg.cs;
    // Attack position: hips back and low, knees and elbows bent.
    let py = 0.705;
    let pz = -0.215;
    let px = -leanS * 0.085;
    /** How far the shoulders sit from the grips (in the bike's plane): short is chest on the bars. */
    let reach = 0.41;
    // Stopped: stand taller and relax.
    py += 0.045 * s.still;
    pz += 0.035 * s.still;
    reach += 0.06 * s.still;
    // At speed, a little lower.
    const quick = smoothstep(8, 18, p.speed) * ground;
    py -= 0.03 * quick;
    reach -= 0.02 * quick;
    // Winding up a jump: squat right down behind the saddle, chest to the bars, deeper the longer it is held.
    const pre = p.crouch * (0.8 + 0.2 * s.charge);
    py -= 0.045 * pre + 0.03 * s.charge * p.crouch;
    pz -= 0.105 * pre;
    reach -= 0.1 * pre;
    // Letting it go: drive up to full height.
    py += 0.13 * s.pop;
    pz += 0.06 * s.pop;
    reach += 0.13 * s.pop;
    // Hits: the bike comes up under the rider; the arms give with the front wheel and the hips sink a little.
    py -= 0.22 * absorb;
    pz -= 0.25 * absorb;
    reach -= 0.6 * p.absorbF + 0.25 * p.absorbR;
    // Braking throws the weight forward onto the arms (the frame has already slid ahead by the brace).
    pz += 0.1 * s.brake;
    py -= 0.035 * s.brake;
    reach -= 0.085 * s.brake;
    // Steep ground: back and low on the way down, forward on the way up.
    const steep = clamp01((-s.slope - 0.17) / 0.5) * (0.55 + 0.45 * ground);
    const climb = clamp01((s.slope - 0.08) / 0.3) * ground * (1 - s.manual);
    pz -= 0.2 * steep;
    py -= 0.07 * steep;
    reach += 0.08 * steep;
    pz += 0.09 * climb;
    reach -= 0.05 * climb;
    // The rider's own weight shift, drawn a little bigger than the physics moves it.
    const lean = p.shift - 0.13 * s.brake;
    pz -= 0.5 * lean;
    py -= 0.3 * Math.max(lean, 0);
    // Manual: hips right back behind the saddle and low, arms straight. (These two are placed from
    // the frame as it really sits, so the weight shift is added back.)
    pz = lerp(pz, -0.37 + p.shift, s.manual);
    py = lerp(py, 0.6, s.manual);
    reach = lerp(reach, 0.575, s.manual);
    // Nose wheelie: hips forward and up over the bars.
    pz = lerp(pz, 0.07 + p.shift, s.nose);
    py = lerp(py, 0.8, s.nose);
    reach = lerp(reach, 0.36, s.nose);
    // In the air: the bike comes up under a loose rider, who lags behind its rotation.
    py -= 0.1 * p.air;
    pz += 0.01 * p.air + clamp(s.pitchRate * 0.035, -0.07, 0.07) * p.air;
    reach -= 0.03 * p.air;
    py += 0.006 * Math.sin(s.time * 5.3) * p.air;
    // Standing sprint: up over the bottom bracket, bobbing on each stroke.
    const stroke = Math.cos(2 * (p.crank - 0.3));
    py += s.sprint * (0.075 + 0.024 * stroke);
    pz += 0.17 * s.sprint;
    reach -= 0.035 * s.sprint;
    px -= 0.035 * s.sprint * Math.cos(p.crank - 0.35);

    const pt = tC.set(px, bbY0 + py, bbZ0 + pz);
    // Seated spin: on the saddle (the dropper has come up under the rider).
    if (s.seat > 0.001) {
      pt.lerp(tD.set(saddle.x, saddle.y + 0.105 + 0.004 * Math.sin(p.crank * 2), saddle.z - 0.03), s.seat);
      reach = lerp(reach, 0.47, s.seat);
    }
    // Tricks move the hips bodily.
    let tauTrick = -1;
    if (tk > 0) {
      if (tr === TRICK_NOHANDER) {
        pt.y += 0.06 * tk;
        pt.z += 0.07 * tk;
        tauTrick = 16 * DEG;
      } else if (tr === TRICK_SUPERMAN) {
        pt.y = lerp(pt.y, 0.36, tk);
        pt.z = lerp(pt.z, -0.42, tk);
        tauTrick = 86 * DEG;
      } else if (tr === TRICK_NOFOOTER) {
        pt.y += 0.06 * tk;
      } else if (tr === TRICK_TAILWHIP) {
        pt.y += 0.17 * tk;
        pt.z += 0.1 * tk;
        tauTrick = 42 * DEG;
      } else if (tr === TRICK_BARSPIN) {
        tauTrick = 32 * DEG;
      }
    }
    const pelvis = this.pelvis.set(this.spX.step(pt.x, 15, 0.8, dt), this.spY.step(pt.y, 17, 0.7, dt), this.spZ.step(pt.z, 15, 0.78, dt));

    // Feet leave the pedals for some tricks.
    if (tk > 0) {
      if (tr === TRICK_SUPERMAN) {
        anL.lerp(tC.set(0.12, 0.03, -0.82).add(pelvis), tk);
        anR.lerp(tC.set(-0.12, 0.03, -0.82).add(pelvis), tk);
        footFlat = 1 - tk;
      } else if (tr === TRICK_NOFOOTER) {
        anL.lerp(tC.set(0.54, -0.48, 0.16).add(pelvis), tk);
        anR.lerp(tC.set(-0.54, -0.48, 0.16).add(pelvis), tk);
        footFlat = 1 - tk;
      } else if (tr === TRICK_TAILWHIP) {
        // The frame goes round underneath; the feet hover level until it comes back.
        anL.lerp(tC.set(0.15, -0.5, 0.16).add(pelvis), tk);
        anR.lerp(tC.set(-0.15, -0.52, 0.02).add(pelvis), tk);
        const bm = this.body.matrix;
        for (let i = 0; i < 2; i++) {
          this.footUp[i].lerp(tC.setFromMatrixColumn(bm, 1), tk).normalize();
          this.footFwd[i].lerp(tC.setFromMatrixColumn(bm, 2), tk).normalize();
        }
      }
    }

    // --- Keep the hips where a body can be ------------------------------------------------------------
    const legMax = (Rr.thigh + Rr.shin) * 0.985;
    const offSaddle = (1 - s.seat) * (tr === TRICK_TAILWHIP ? 1 - tk : 1);
    const freeLegs = tk > 0.5 && (tr === TRICK_SUPERMAN || tr === TRICK_NOFOOTER);
    for (let it = 0; it < 2; it++) {
      // Clear of the saddle and the rear tyre: the hips are lifted over them, never shoved sideways,
      // so a bike slammed up under the rider cannot push him through the frame.
      if (offSaddle > 0.01) {
        let floor = -1e9;
        const dz = pelvis.z - saddle.z;
        const rs = 0.18;
        if (Math.abs(dz) < rs) floor = saddle.y - 0.07 + Math.sqrt(rs * rs - dz * dz);
        const ez = pelvis.z - axle.z;
        const rt = sp.wheelRadius + 0.15;
        if (Math.abs(ez) < rt) floor = Math.max(floor, axle.y + Math.sqrt(rt * rt - ez * ez));
        if (pelvis.y < floor) pelvis.y = lerp(pelvis.y, floor, offSaddle);
      }
      // Within reach of both feet.
      if (!freeLegs) {
        for (let i = 0; i < 2; i++) {
          const an = i === 0 ? anL : anR;
          tC.set(pelvis.x + (i === 0 ? Rr.hip : -Rr.hip), pelvis.y, pelvis.z);
          tD.subVectors(an, tC);
          const d = tD.length();
          if (d > legMax) pelvis.addScaledVector(tD, (d - legMax) / d);
        }
      }
    }

    // --- Chest: where the trunk meets the arms ------------------------------------------------------
    const T = Rr.torso;
    const gy = (gripL.y + gripR.y) * 0.5;
    const gz = (gripL.z + gripR.z) * 0.5;
    const armMax = (Rr.upperArm + Rr.foreArm) * 0.985;
    const spread = rig.gripHalf - Rr.shoulder;
    const reachMax = Math.sqrt(Math.max(0.01, armMax * armMax - spread * spread));
    let tau: number;
    {
      const dy = gy - pelvis.y;
      const dz = gz - pelvis.z;
      const d = Math.max(Math.hypot(dy, dz), 1e-4);
      const r = clamp(reach, 0.2, reachMax);
      const dd = clamp(d, Math.abs(T - r) + 0.01, T + r - 0.002);
      const along = (T * T - r * r + dd * dd) / (2 * dd);
      const off = Math.sqrt(Math.max(0, T * T - along * along));
      const uy = dy / d;
      const uz = dz / d;
      tau = Math.atan2(along * uz - off * uy, along * uy + off * uz);
    }
    if (tauTrick >= 0) tau = lerp(tau, tauTrick, tk);
    tau += 0.012 * Math.sin(s.time * 2.3) * (s.still + 0.5 * p.air);
    tau = this.spTau.step(tau, 14, 0.68, dt);
    const sway = -0.03 * s.sprint * Math.cos(p.crank - 0.35);
    const upper = -leanS * 0.075 + sway;
    const chest = this.chest;
    const handsOn = !(tk > 0.02 && (tr === TRICK_NOHANDER || tr === TRICK_BARSPIN));
    const shYaw = (p.steer - p.whip * 0.5) * 0.3 - p.whip * 0.2 * p.air;
    const shRoll = 0.32 * s.lean * ground - 0.4 * s.rock;
    const sx = Rr.shoulder * Math.cos(shYaw) * Math.cos(shRoll);
    const sy = Rr.shoulder * Math.sin(shRoll);
    const sz = -Rr.shoulder * Math.sin(shYaw);
    chest.set(pelvis.x + upper, pelvis.y + Math.cos(tau) * T, pelvis.z + Math.sin(tau) * T);
    // Pull the chest towards the bars until both hands reach; let the hips follow if that is not enough.
    const hold = handsOn ? 1 : 1 - tk;
    if (hold > 0.001) {
      for (let it = 0; it < 4; it++) {
        let worst = 0;
        let n = 0;
        tD.set(0, 0, 0);
        for (let i = 0; i < 2; i++) {
          const sgn = i === 0 ? 1 : -1;
          const grip = i === 0 ? gripL : gripR;
          tC.set(chest.x + sgn * sx, chest.y + sgn * sy, chest.z + sgn * sz);
          tA.subVectors(grip, tC);
          const d = tA.length();
          if (d > armMax) {
            tD.addScaledVector(tA, (d - armMax) / d);
            worst = Math.max(worst, d - armMax);
            n++;
          }
        }
        if (worst <= 0.002) break;
        chest.addScaledVector(tD, hold / n);
        tA.subVectors(chest, pelvis);
        tA.x = upper;
        const len = Math.hypot(tA.y, tA.z) || 1e-4;
        if (it >= 2) {
          pelvis.y += (tA.y * (len - T)) / len;
          pelvis.z += (tA.z * (len - T)) / len;
        }
        chest.set(pelvis.x + upper, pelvis.y + (tA.y * T) / len, pelvis.z + (tA.z * T) / len);
      }
    }

    const hipRoll = 0.1 * s.sprint * Math.cos(p.crank - 0.35) + 0.05 * s.seat * Math.sin(p.crank);
    const hipL = jb[J.hipL].set(pelvis.x + Rr.hip, pelvis.y + Rr.hip * hipRoll, pelvis.z);
    const hipR = jb[J.hipR].set(pelvis.x - Rr.hip, pelvis.y - Rr.hip * hipRoll, pelvis.z);
    const shL = jb[J.shL].set(chest.x + sx, chest.y + sy, chest.z + sz);
    const shR = jb[J.shR].set(chest.x - sx, chest.y - sy, chest.z - sz);

    // --- Hands ----------------------------------------------------------------------------------------
    const haL = jb[J.haL].copy(gripL);
    const haR = jb[J.haR].copy(gripR);
    if (tk > 0) {
      if (tr === TRICK_NOHANDER) {
        haL.lerp(tC.set(0.52, 0.24, -0.16).add(chest), tk);
        haR.lerp(tC.set(-0.52, 0.24, -0.16).add(chest), tk);
      } else if (tr === TRICK_BARSPIN) {
        haL.lerp(tC.set(0.26, -0.24, 0.27).add(chest), tk);
        haR.lerp(tC.set(-0.26, -0.24, 0.27).add(chest), tk);
      }
    }
    // Elbows out and a little back; knees forward, the inside one opening into a corner.
    const elbowY = -0.12 + 0.35 * s.manual - 0.1 * s.seat;
    ik2(shL, haL, Rr.upperArm, Rr.foreArm, tC.set(1, elbowY, -0.5), jb[J.elL], haL);
    ik2(shR, haR, Rr.upperArm, Rr.foreArm, tC.set(-1, elbowY, -0.5), jb[J.elR], haR);
    const open = leanS * 0.55;
    const kneeOut = 0.2 + 0.1 * p.crouch - 0.1 * s.pedal;
    ik2(hipL, anL, Rr.thigh, Rr.shin, tC.set(kneeOut + Math.max(open, 0) + 0.25 * Math.min(open, 0), 0.15, 1), jb[J.knL], anL);
    ik2(hipR, anR, Rr.thigh, Rr.shin, tC.set(-kneeOut + Math.min(open, 0) + 0.25 * Math.max(open, 0), 0.15, 1), jb[J.knR], anR);

    // --- Head: up and level, looking where the bike is going ------------------------------------------
    tA.subVectors(chest, pelvis).normalize();
    tB.copy(tA).multiplyScalar(0.5).add(tC.set(-leanS * 0.22, 0.66, 0.28)).normalize();
    jb[J.head].copy(chest).addScaledVector(tA, 0.075).addScaledVector(tB, Rr.neck - 0.035);
    const lookYaw = s.look - p.whip * 0.55 + p.steer * 0.12;
    // Look down the trail, not along the bike, when the front wheel is in the air or the nose is down.
    const lookPitch = -0.1 - 0.75 * Math.sin(p.pitchRel) + (tr === TRICK_SUPERMAN ? 0.2 * tk : 0) - 0.12 * p.crouch;
    const fwd = this.headFwd.set(Math.sin(lookYaw), lookPitch, Math.cos(lookYaw)).normalize();

    // --- To world space -------------------------------------------------------------------------------
    const bm = this.body.matrix;
    for (let i = 0; i < JOINT_COUNT; i++) {
      tC.copy(jb[i]).applyMatrix4(bm);
      this.joints[i * 3] = tC.x;
      this.joints[i * 3 + 1] = tC.y;
      this.joints[i * 3 + 2] = tC.z;
    }
    fwd.transformDirection(bm);
    const up = this.headUp.set(-leanS * 0.5 - s.rock * 0.5, 1, 0).normalize().transformDirection(bm);
    const o = this.draw;
    o.headFwd = fwd;
    o.headUp = up;
    o.footFlat = footFlat;
    o.footUp = this.footUp;
    o.footFwd = this.footFwd;
    this.riderBody.draw(this.joints, o);
  }

  /**
   * Draw the rider from world-space joints. With no options the head follows the trunk and the feet
   * hang from the shins, which is what the ragdoll wants.
   */
  drawRider(j: Float32Array, o?: RiderDraw): void {
    this.riderBody.draw(j, o);
  }

  /** Drive the whole bike as a rigid body (crashes). `m` maps body space to world space. */
  setRigid(m: THREE.Matrix4): void {
    this.body.matrix.copy(m);
    this.body.matrixWorldNeedsUpdate = true;
  }

  /** Current body-space -> world matrix. */
  get bodyMatrix(): THREE.Matrix4 {
    return this.body.matrix;
  }

  setRiderVisible(v: boolean): void {
    this.riderBody.group.visible = v;
  }

  /**
   * Take out of the main view whatever would block an onboard camera: the head for the helmet view,
   * the head and trunk for the chest view. The rider's shadow stays whole.
   */
  setOnboard(view: OnboardView): void {
    this.riderBody.setOnboard(view);
  }

  /** Hide the head for the first-person camera (it would fill the screen). */
  setHeadVisible(v: boolean): void {
    this.setOnboard(v ? 'none' : 'helmet');
  }

  setLamp(on: boolean): void {
    if (this.lampMat) this.lampMat.emissiveIntensity = on ? 26 : 0;
  }

  /** World position and direction of the bar lamp. */
  lamp(pos: V3, dir: V3): void {
    this.rig.lampM.getWorldPosition(pos);
    // The fork's local Z tilts up with the head angle; aim a little below level instead.
    const th = Math.PI / 2 - this.rig.headAngle + 9 * DEG;
    dir.set(0, -Math.sin(th), Math.cos(th)).transformDirection(this.rig.front.matrixWorld);
  }

  /** World positions of five points on the bike that pin down its pose: hubs, saddle and grips. */
  crashPoints(out: Float32Array): void {
    const rig = this.rig;
    const list = [rig.wheels[0].root, rig.wheels[1].root, rig.saddleM, rig.gripL, rig.gripR];
    for (let i = 0; i < list.length; i++) {
      list[i].getWorldPosition(tA);
      out[i * 3] = tA.x;
      out[i * 3 + 1] = tA.y;
      out[i * 3 + 2] = tA.z;
    }
  }

  /** World position of a wheel's axle (0 = rear, 1 = front). */
  wheelPos(i: number, out: V3): V3 {
    return this.rig.wheels[i].root.getWorldPosition(out);
  }

  dispose(): void {
    this.gfx.removeCasters(this.group);
    this.group.parent?.remove(this.group);
    const mats = new Set<THREE.Material>(this.mats);
    this.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) {
        m.geometry.dispose();
        mats.add(m.material as THREE.Material);
      }
    });
    for (const m of mats) m.dispose();
    for (const t of this.textures) t.dispose();
  }
}
