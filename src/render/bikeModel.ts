// Procedural mountain bike: frame, swingarm + shock, fork, wheels with knobbly tyres, drivetrain, cockpit.
import {
  BoxGeometry, BufferGeometry, Color, CylinderGeometry, Group, Matrix4, Mesh, MeshPhysicalMaterial, MeshStandardMaterial,
  Object3D, Quaternion, SphereGeometry, SpotLight, TorusGeometry, Vector3, CapsuleGeometry,
} from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { BikeSpec } from '../bike/specs';
import { withAtmosphere } from './atmosphere';

const UPv = new Vector3(0, 1, 0);

function tube(a: Vector3, b: Vector3, r0: number, r1 = r0, segs = 12): BufferGeometry {
  const len = a.distanceTo(b);
  const g = new CylinderGeometry(r1, r0, len, segs, 1, false);
  g.translate(0, len / 2, 0);
  const q = new Quaternion().setFromUnitVectors(UPv, new Vector3().subVectors(b, a).normalize());
  g.applyMatrix4(new Matrix4().compose(a, q, new Vector3(1, 1, 1)));
  return g;
}

/** Place a unit-length Y-up object between two points (for dynamic tubes like the shock or chain). */
function stretch(o: Object3D, a: Vector3, b: Vector3) {
  const d = new Vector3().subVectors(b, a);
  const len = d.length();
  o.position.copy(a);
  o.quaternion.setFromUnitVectors(UPv, d.divideScalar(len || 1));
  o.scale.set(1, len, 1);
}

export interface BikeVisualState {
  pos: Vector3; q: Quaternion; whip: number; steer: number; barAngle: number;
  spinF: number; spinR: number; compF: number; compR: number; crank: number;
}

export class BikeModel {
  root = new Group(); // follows physics body (rider frame)
  bike = new Group(); // whip rotation applied here
  private frameGroup = new Group();
  private swing = new Group();
  private steerGroup = new Group();
  private lowers = new Group();
  private wheelF = new Group();
  private wheelR = new Group();
  private crankGroup = new Group();
  private pedalL = new Group();
  private pedalR = new Group();
  private bars = new Group();
  private shock: Mesh;
  private shockShaft: Mesh;
  private chainTop: Mesh;
  private chainBot: Mesh;
  paint: MeshPhysicalMaterial;
  accent: MeshPhysicalMaterial;
  // geometry anchors (body frame)
  readonly bb = new Vector3();
  readonly pivot = new Vector3();
  readonly axleR0 = new Vector3();
  readonly axleF0 = new Vector3();
  readonly steerAxis = new Vector3();
  readonly crown = new Vector3();
  readonly saddle = new Vector3();
  readonly gripL = new Vector3();
  readonly gripR = new Vector3();
  readonly pedalPosL = new Vector3();
  readonly pedalPosR = new Vector3();
  private forkLen = 0.56;
  private shockFrame = new Vector3();
  private shockSwing = new Vector3();
  private swingRest = new Vector3();
  private sinHA = 0.9;
  private headTop = new Vector3();
  private barLocalL = new Vector3();
  private barLocalR = new Vector3();
  private barCentre = new Vector3();
  lamp: SpotLight | null = null;
  spec: BikeSpec;

  constructor(spec: BikeSpec, frameColor = 0xe8452c, accentColor = 0x15181c) {
    this.spec = spec;
    const metal = withAtmosphere(new MeshStandardMaterial({ color: 0xc8ccd2, roughness: 0.32, metalness: 0.9 }));
    const black = withAtmosphere(new MeshStandardMaterial({ color: 0x15171a, roughness: 0.55, metalness: 0.3 }));
    const rubber = withAtmosphere(new MeshStandardMaterial({ color: 0x1b1b1c, roughness: 0.92, metalness: 0 }));
    const gold = withAtmosphere(new MeshStandardMaterial({ color: 0xd4a640, roughness: 0.3, metalness: 0.85 }));
    this.paint = withAtmosphere(new MeshPhysicalMaterial({ color: frameColor, roughness: 0.38, metalness: 0.15, clearcoat: 1, clearcoatRoughness: 0.12 }));
    this.accent = withAtmosphere(new MeshPhysicalMaterial({ color: accentColor, roughness: 0.45, metalness: 0.2, clearcoat: 0.6, clearcoatRoughness: 0.2 }));
    const R = spec.wheelR;
    const bR = spec.comFrac * spec.wheelbase;
    const bF = spec.wheelbase - bR;
    const axleY = -(spec.comHeight - R);
    const dj = spec.id === 'dj';
    const dh = spec.id === 'dh';
    this.axleR0.set(0, axleY, -bR);
    this.axleF0.set(0, axleY, bF);
    this.bb.set(0, axleY - (dj ? 0.0 : 0.03), -bR + (dj ? 0.39 : 0.435));
    const ha = ((dh ? 63 : dj ? 69 : 64.5) * Math.PI) / 180;
    this.sinHA = Math.sin(ha);
    this.steerAxis.set(0, Math.sin(ha), -Math.cos(ha));
    const perp = new Vector3(0, Math.cos(ha), Math.sin(ha));
    this.forkLen = dj ? 0.5 : dh ? 0.6 : 0.56;
    this.crown.copy(this.axleF0).addScaledVector(this.steerAxis, this.forkLen).addScaledVector(perp, -0.044);
    const htBot = this.crown.clone().addScaledVector(this.steerAxis, 0.025);
    const htTop = htBot.clone().addScaledVector(this.steerAxis, dh ? 0.1 : 0.12);
    this.headTop.copy(htTop);
    const sa = ((dj ? 71 : 76.5) * Math.PI) / 180;
    const sDir = new Vector3(0, Math.sin(sa), -Math.cos(sa));
    const seatCluster = this.bb.clone().addScaledVector(sDir, dj ? 0.34 : 0.43);
    this.saddle.copy(this.bb).addScaledVector(sDir, dj ? 0.42 : dh ? 0.5 : 0.6);
    this.pivot.copy(this.bb).add(new Vector3(0, 0.085, 0.035));
    this.swingRest.copy(this.axleR0).sub(this.pivot);

    this.root.add(this.bike);
    this.bike.add(this.frameGroup, this.swing, this.steerGroup, this.crankGroup);

    // ---- main frame
    const tt0 = htTop.clone().addScaledVector(this.steerAxis, -0.02);
    const tt1 = seatCluster.clone().addScaledVector(sDir, -0.02);
    const dt0 = htBot.clone().addScaledVector(this.steerAxis, 0.02);
    const dt1 = this.bb.clone().add(new Vector3(0, 0.03, 0.05));
    const frameGeo = mergeGeometries([
      tube(htBot.clone().addScaledVector(this.steerAxis, -0.01), htTop.clone().addScaledVector(this.steerAxis, 0.01), 0.027, 0.025, 14),
      tube(tt0, tt1, 0.022, 0.019),
      tube(dt0, dt1, 0.031, 0.028),
      tube(this.bb.clone().addScaledVector(sDir, 0.02), seatCluster.clone().addScaledVector(sDir, 0.03), 0.019, 0.017),
      ...(spec.travelR < 0.02
        ? [tube(this.bb, this.axleR0.clone().add(new Vector3(0.04, 0, 0)), 0.012, 0.01), tube(this.bb, this.axleR0.clone().add(new Vector3(-0.04, 0, 0)), 0.012, 0.01),
          tube(seatCluster, this.axleR0.clone().add(new Vector3(0.04, 0, 0)), 0.01, 0.009), tube(seatCluster, this.axleR0.clone().add(new Vector3(-0.04, 0, 0)), 0.01, 0.009)]
        : []),
    ])!;
    const frame = new Mesh(frameGeo, this.paint);
    this.frameGroup.add(frame);
    // bottom bracket shell + decal band
    const bbShell = new Mesh(new CylinderGeometry(0.024, 0.024, 0.09, 14).rotateZ(Math.PI / 2), black);
    bbShell.position.copy(this.bb);
    const band = new Mesh(tube(dt0.clone().lerp(dt1, 0.3), dt0.clone().lerp(dt1, 0.62), 0.0325, 0.0315), this.accent);
    this.frameGroup.add(bbShell, band);
    // seatpost + saddle
    const post = new Mesh(tube(seatCluster, this.saddle, 0.0155, 0.0155), black);
    const saddleGeo = new SphereGeometry(1, 16, 8);
    saddleGeo.scale(0.07, 0.03, 0.14);
    const saddle = new Mesh(saddleGeo, black);
    saddle.position.copy(this.saddle).add(new Vector3(0, 0.03, 0.0));
    saddle.rotation.x = -0.05;
    this.frameGroup.add(post, saddle);

    // ---- rear swingarm (+ shock)
    if (spec.travelR >= 0.02) {
      const ax = this.axleR0;
      const rocker = seatCluster.clone().lerp(this.bb, 0.35).add(new Vector3(0, 0.02, -0.06));
      const swingGeo = mergeGeometries([
        tube(this.pivot.clone().add(new Vector3(0.05, 0, 0)), ax.clone().add(new Vector3(0.055, 0, 0)), 0.016, 0.012),
        tube(this.pivot.clone().add(new Vector3(-0.05, 0, 0)), ax.clone().add(new Vector3(-0.055, 0, 0)), 0.016, 0.012),
        tube(ax.clone().add(new Vector3(0.055, 0, 0)), rocker.clone().add(new Vector3(0.04, 0, 0)), 0.012, 0.012),
        tube(ax.clone().add(new Vector3(-0.055, 0, 0)), rocker.clone().add(new Vector3(-0.04, 0, 0)), 0.012, 0.012),
        tube(rocker.clone().add(new Vector3(0.045, 0, 0)), rocker.clone().add(new Vector3(-0.045, 0, 0)), 0.014, 0.014),
        tube(this.pivot.clone().add(new Vector3(0.06, 0, 0)), this.pivot.clone().add(new Vector3(-0.06, 0, 0)), 0.018, 0.018),
      ].map((g) => g.translate(-this.pivot.x, -this.pivot.y, -this.pivot.z)))!;
      const swingMesh = new Mesh(swingGeo, this.paint);
      this.swing.position.copy(this.pivot);
      this.swing.add(swingMesh);
      this.shockFrame.copy(dt0.clone().lerp(dt1, 0.72)).add(new Vector3(0, 0.035, -0.01));
      this.shockSwing.copy(rocker).sub(this.pivot);
      const sb = new CylinderGeometry(0.022, 0.022, 1, 12).translate(0, 0.5, 0);
      this.shock = new Mesh(sb, spec.id === 'dh' ? gold : black);
      this.shockShaft = new Mesh(new CylinderGeometry(0.009, 0.009, 1, 8).translate(0, 0.5, 0), metal);
      this.bike.add(this.shock, this.shockShaft);
    } else {
      this.shock = new Mesh();
      this.shockShaft = new Mesh();
    }

    // ---- steering assembly: fork, bars, front wheel
    this.steerGroup.position.copy(this.crown);
    const sAx = this.steerAxis.clone();
    const local = (v: Vector3) => v.clone().sub(this.crown);
    const crownW = dh ? 0.085 : 0.075;
    const stanchionTop = sAx.clone().multiplyScalar(dh ? 0.25 : 0.06);
    const forkParts: BufferGeometry[] = [];
    for (const side of [-1, 1]) {
      const off = new Vector3(side * crownW, 0, 0);
      forkParts.push(tube(off.clone().addScaledVector(sAx, -0.28), off.clone().add(stanchionTop), dj ? 0.016 : 0.018, dj ? 0.016 : 0.018));
    }
    const fork = new Mesh(mergeGeometries(forkParts)!, metal);
    const crownMesh = new Mesh(new BoxGeometry(crownW * 2 + 0.05, 0.035, 0.05), black);
    crownMesh.quaternion.setFromUnitVectors(UPv, sAx);
    const steerer = new Mesh(tube(new Vector3(), sAx.clone().multiplyScalar(0.2), 0.016, 0.016), black);
    this.steerGroup.add(fork, crownMesh, steerer);
    if (dh) {
      const crown2 = crownMesh.clone();
      crown2.position.copy(sAx).multiplyScalar(0.17);
      this.steerGroup.add(crown2);
    }
    // lowers slide along the axis
    const lowerGeo: BufferGeometry[] = [];
    for (const side of [-1, 1]) {
      const off = new Vector3(side * crownW, 0, 0);
      lowerGeo.push(tube(off.clone().addScaledVector(sAx, -0.02), off.clone().addScaledVector(sAx, 0.34), 0.023, 0.021));
    }
    lowerGeo.push(new BoxGeometry(crownW * 2 + 0.04, 0.03, 0.035).applyMatrix4(new Matrix4().makeRotationFromQuaternion(new Quaternion().setFromUnitVectors(UPv, sAx))).translate(0, 0.25 * sAx.y, 0.25 * sAx.z));
    const lowers = new Mesh(mergeGeometries(lowerGeo)!, this.accent);
    this.lowers.add(lowers);
    this.steerGroup.add(this.lowers);
    // stem + bars
    const stemTop = local(htTop).addScaledVector(sAx, 0.04);
    const barC = stemTop.clone().add(new Vector3(0, 0.025, 0.045));
    this.barCentre.copy(barC);
    const bw = dj ? 0.37 : 0.39;
    const rise = dj ? 0.06 : 0.025;
    this.barLocalL.set(bw, barC.y + rise, barC.z - 0.03);
    this.barLocalR.set(-bw, barC.y + rise, barC.z - 0.03);
    const barGeo = mergeGeometries([
      tube(new Vector3(-0.08, barC.y, barC.z), new Vector3(0.08, barC.y, barC.z), 0.0175, 0.0175),
      tube(new Vector3(0.08, barC.y, barC.z), this.barLocalL, 0.0175, 0.011),
      tube(new Vector3(-0.08, barC.y, barC.z), this.barLocalR, 0.0175, 0.011),
    ])!;
    const barsMesh = new Mesh(barGeo, black);
    const stem = new Mesh(tube(stemTop.clone().addScaledVector(sAx, -0.03), barC, 0.02, 0.02), black);
    const grips = new Mesh(mergeGeometries([
      tube(this.barLocalL.clone().add(new Vector3(-0.13, -0.005, 0.004)), this.barLocalL.clone().add(new Vector3(0.005, 0, 0)), 0.017, 0.017),
      tube(this.barLocalR.clone().add(new Vector3(0.13, -0.005, 0.004)), this.barLocalR.clone().add(new Vector3(-0.005, 0, 0)), 0.017, 0.017),
    ])!, rubber);
    const levers = new Mesh(mergeGeometries([
      new BoxGeometry(0.1, 0.012, 0.02).translate(this.barLocalL.x - 0.17, this.barLocalL.y - 0.005, this.barLocalL.z + 0.06),
      new BoxGeometry(0.1, 0.012, 0.02).translate(this.barLocalR.x + 0.17, this.barLocalR.y - 0.005, this.barLocalR.z + 0.06),
    ])!, metal);
    this.bars.add(barsMesh, grips, levers);
    // bars rotate (barspin) about the steer axis through the stem
    this.steerGroup.add(this.bars, stem);

    // ---- wheels
    const mkWheel = (front: boolean) => {
      const g = new Group();
      const tireR = 0.034 + (spec.id === 'fat' ? 0.03 : spec.id === 'dh' ? 0.004 : 0);
      const tire = new TorusGeometry(R - tireR, tireR, 12, 56).rotateY(Math.PI / 2);
      const knobs: BufferGeometry[] = [];
      const nK = 44;
      for (let i = 0; i < nK; i++) {
        const a = (i / nK) * Math.PI * 2;
        for (const side of [-1, 0, 1]) {
          if (side !== 0 && i % 2 === 1) continue;
          if (side === 0 && i % 2 === 0) continue;
          const kb = new BoxGeometry(0.014, 0.012, 0.018);
          const rr = R - 0.002 - Math.abs(side) * 0.012;
          kb.translate(side * tireR * 0.65, rr, 0);
          kb.rotateX(a);
          knobs.push(kb);
        }
      }
      const tireMesh = new Mesh(mergeGeometries([tire, ...knobs])!, rubber);
      const rim = new Mesh(new TorusGeometry(R - tireR * 2 - 0.006, 0.011, 8, 48).rotateY(Math.PI / 2), black);
      const spokes: BufferGeometry[] = [];
      const nS = 28, rimR = R - tireR * 2 - 0.012;
      for (let i = 0; i < nS; i++) {
        const a = (i / nS) * Math.PI * 2;
        const side = i % 2 ? 1 : -1;
        const hub = new Vector3(side * 0.035, Math.cos(a + 0.3 * side) * 0.022, Math.sin(a + 0.3 * side) * 0.022);
        const rimP = new Vector3(side * 0.006, Math.cos(a) * rimR, Math.sin(a) * rimR);
        spokes.push(tube(hub, rimP, 0.0012, 0.0012, 3));
      }
      spokes.push(new CylinderGeometry(0.02, 0.02, 0.1, 12).rotateZ(Math.PI / 2));
      const spokeMesh = new Mesh(mergeGeometries(spokes)!, metal);
      const rotor = new Mesh(new CylinderGeometry(front ? 0.1 : 0.09, front ? 0.1 : 0.09, 0.003, 28).rotateZ(Math.PI / 2).translate(0.045, 0, 0), metal);
      g.add(tireMesh, rim, spokeMesh, rotor);
      return g;
    };
    this.wheelF.add(mkWheel(true));
    this.wheelR.add(mkWheel(false));
    this.steerGroup.add(this.wheelF);
    this.bike.add(this.wheelR);
    // cassette + derailleur ride with the rear axle
    const cass = new Mesh(mergeGeometries(Array.from({ length: 8 }, (_, i) => new CylinderGeometry(0.05 - i * 0.004, 0.05 - i * 0.004, 0.003, 20).rotateZ(Math.PI / 2).translate(-0.035 - i * 0.004, 0, 0)))!, metal);
    const derailleur = new Mesh(new BoxGeometry(0.02, 0.08, 0.04).translate(-0.06, -0.06, -0.01), black);
    this.wheelR.parent!.add(cass, derailleur);
    cass.userData.followRear = true;
    derailleur.userData.followRear = true;
    this.followRear = [cass, derailleur];

    // ---- drivetrain
    this.crankGroup.position.copy(this.bb);
    const ring = new Mesh(new CylinderGeometry(0.075, 0.075, 0.006, 32).rotateZ(Math.PI / 2).translate(-0.05, 0, 0), black);
    const armL = new Mesh(new BoxGeometry(0.018, 0.17, 0.03).translate(0.075, -0.085, 0), black);
    const armR = new Mesh(new BoxGeometry(0.018, 0.17, 0.03).translate(-0.075, 0.085, 0), black);
    this.crankGroup.add(ring, armL, armR);
    const pedalGeo = new BoxGeometry(0.1, 0.018, 0.1);
    this.pedalL.add(new Mesh(pedalGeo, black)); this.pedalR.add(new Mesh(pedalGeo, black));
    this.pedalL.position.set(0.12, -0.17, 0);
    this.pedalR.position.set(-0.12, 0.17, 0);
    this.crankGroup.add(this.pedalL, this.pedalR);
    const chainMat = withAtmosphere(new MeshStandardMaterial({ color: 0x5a5c60, roughness: 0.4, metalness: 0.8 }));
    const cg = new BoxGeometry(0.006, 1, 0.009).translate(0, 0.5, 0);
    this.chainTop = new Mesh(cg, chainMat); this.chainBot = new Mesh(cg, chainMat);
    this.bike.add(this.chainTop, this.chainBot);
    // brake calipers
    const cal = new BoxGeometry(0.03, 0.05, 0.06);
    const calF = new Mesh(cal, black); calF.position.set(0.055, 0.08, -0.06); this.wheelF.add(calF);

    this.root.traverse((o) => { if ((o as Mesh).isMesh) { o.castShadow = true; o.receiveShadow = true; } });
    void CapsuleGeometry; void Color;
  }
  private followRear: Object3D[] = [];

  setColors(frame: number, accent: number) {
    this.paint.color.setHex(frame);
    this.accent.color.setHex(accent);
  }

  update(st: BikeVisualState) {
    const s = this.spec;
    this.root.position.copy(st.pos);
    this.root.quaternion.copy(st.q);
    // whip: rotate the bike about a vertical axis through the bottom bracket
    this.bike.position.set(0, 0, 0);
    this.bike.rotation.set(0, 0, 0);
    if (Math.abs(st.whip) > 1e-4) {
      const q = new Quaternion().setFromAxisAngle(UPv, -st.whip);
      const p = this.bb.clone().applyQuaternion(q);
      this.bike.quaternion.copy(q);
      this.bike.position.copy(this.bb).sub(p);
    } else this.bike.quaternion.identity();
    // rear suspension: axle moves along body -Y from its rest position
    const sagR = s.travelR * 0.3, sagF = s.travelF * 0.3;
    const dR = Math.max(-sagR, Math.min(s.travelR, st.compR - sagR));
    const axleR = this.axleR0.clone().add(new Vector3(0, dR, 0));
    if (s.travelR >= 0.02) {
      const cur = axleR.clone().sub(this.pivot);
      const a0 = Math.atan2(this.swingRest.y, -this.swingRest.z), a1 = Math.atan2(cur.y, -cur.z);
      this.swing.rotation.x = -(a1 - a0);
      const sw = this.shockSwing.clone().applyAxisAngle(new Vector3(1, 0, 0), this.swing.rotation.x).add(this.pivot);
      const mid = this.shockFrame.clone().lerp(sw, 0.55);
      stretch(this.shock, this.shockFrame, mid);
      stretch(this.shockShaft, mid.clone().lerp(this.shockFrame, 0.1), sw);
    }
    this.wheelR.position.copy(axleR);
    this.wheelR.rotation.x = st.spinR;
    for (const o of this.followRear) o.position.copy(axleR);
    // steering
    const steerVis = st.steer / Math.max(0.5, this.sinHA);
    this.steerGroup.quaternion.setFromAxisAngle(this.steerAxis, steerVis);
    const dF = Math.max(-sagF, Math.min(s.travelF, st.compF - sagF));
    const along = dF / this.sinHA;
    this.lowers.position.copy(this.steerAxis).multiplyScalar(along);
    const axleF = this.axleF0.clone().sub(this.crown).addScaledVector(this.steerAxis, along);
    this.wheelF.position.copy(axleF);
    this.wheelF.rotation.x = st.spinF;
    // barspin: rotate bars around the steerer
    this.bars.quaternion.setFromAxisAngle(this.steerAxis, st.barAngle);
    // cranks
    this.crankGroup.rotation.x = st.crank;
    this.pedalL.rotation.x = -st.crank;
    this.pedalR.rotation.x = -st.crank;
    // chain from ring to cassette
    const ringTop = this.bb.clone().add(new Vector3(-0.05, 0.075, 0));
    const ringBot = this.bb.clone().add(new Vector3(-0.05, -0.075, 0));
    stretch(this.chainTop, ringTop, axleR.clone().add(new Vector3(-0.05, 0.045, 0)));
    stretch(this.chainBot, ringBot, axleR.clone().add(new Vector3(-0.05, -0.09, -0.01)));
    // anchors in body (rider) frame
    this.root.updateMatrixWorld(true);
  }

  /** World positions for the rider's hands / feet (after update). */
  anchors(out: { gripL: Vector3; gripR: Vector3; pedalL: Vector3; pedalR: Vector3; saddle: Vector3; bb: Vector3 }) {
    this.bars.localToWorld(out.gripL.copy(this.barLocalL).add(new Vector3(-0.06, 0.005, 0)));
    this.bars.localToWorld(out.gripR.copy(this.barLocalR).add(new Vector3(0.06, 0.005, 0)));
    this.pedalL.localToWorld(out.pedalL.set(0, 0.02, 0));
    this.pedalR.localToWorld(out.pedalR.set(0, 0.02, 0));
    this.bike.localToWorld(out.saddle.copy(this.saddle));
    this.bike.localToWorld(out.bb.copy(this.bb));
  }

  /** Bar-mounted trail light for dusk and night rides (no shadows: cheap). */
  setLamp(intensity: number) {
    if (intensity <= 0) { if (this.lamp) this.lamp.visible = false; return; }
    if (!this.lamp) {
      const c = this.barCentre;
      const lamp = new SpotLight(0xfff4e2, intensity, 60, 0.5, 0.75, 1.6);
      lamp.castShadow = false;
      lamp.position.set(0, c.y + 0.02, c.z + 0.05);
      lamp.target.position.set(0, c.y - 1.4, c.z + 12);
      const body = new Mesh(new CylinderGeometry(0.022, 0.026, 0.07, 12).rotateX(Math.PI / 2).translate(0, c.y + 0.035, c.z + 0.03),
        withAtmosphere(new MeshStandardMaterial({ color: 0x15171a, roughness: 0.4, metalness: 0.6 })));
      const lens = new Mesh(new CylinderGeometry(0.019, 0.019, 0.004, 12).rotateX(Math.PI / 2).translate(0, c.y + 0.035, c.z + 0.067),
        new MeshStandardMaterial({ color: 0x000000, emissive: 0xfff4e2, emissiveIntensity: 6 }));
      this.bars.add(lamp, lamp.target, body, lens);
      this.lamp = lamp;
    }
    this.lamp.visible = true;
    this.lamp.intensity = intensity;
  }

  dispose() {
    this.root.traverse((o) => { const m = o as Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.root.removeFromParent();
  }
}
