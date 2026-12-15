// Tyre tracks: fading ribbons pressed into soft ground.
import { BufferAttribute, BufferGeometry, DynamicDrawUsage, Mesh, MeshStandardMaterial, Vector3, type Scene } from 'three';
import { withAtmosphere } from './atmosphere';

const SEG = 1800;

export class TyreTracks {
  private geo = new BufferGeometry();
  private pos = new Float32Array(SEG * 4 * 3);
  private col = new Float32Array(SEG * 4 * 4);
  private head = 0;
  private last: (Vector3 | null)[] = [null, null];
  private lastSide: (Vector3 | null)[] = [null, null];
  private mesh: Mesh;
  private age = new Float32Array(SEG);
  private strength = new Float32Array(SEG);

  constructor(scene: Scene) {
    const idx = new Uint32Array(SEG * 6);
    for (let i = 0; i < SEG; i++) {
      const b = i * 4;
      idx.set([b, b + 2, b + 1, b + 1, b + 2, b + 3], i * 6);
    }
    this.geo.setIndex(new BufferAttribute(idx, 1));
    this.geo.setAttribute('position', new BufferAttribute(this.pos, 3).setUsage(DynamicDrawUsage));
    this.geo.setAttribute('color', new BufferAttribute(this.col, 4).setUsage(DynamicDrawUsage));
    const nrm = new Float32Array(SEG * 4 * 3);
    for (let i = 1; i < nrm.length; i += 3) nrm[i] = 1;
    this.geo.setAttribute('normal', new BufferAttribute(nrm, 3));
    const mat = withAtmosphere(new MeshStandardMaterial({
      color: 0x000000, transparent: true, vertexColors: true, roughness: 0.6, metalness: 0,
      depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4,
    }));
    this.mesh = new Mesh(this.geo, mat);
    this.mesh.frustumCulled = false;
    this.mesh.receiveShadow = true;
    this.mesh.renderOrder = 1;
    scene.add(this.mesh);
  }

  /** Add a point for wheel i (0 front, 1 rear). Pass null to lift the wheel. */
  add(i: number, p: Vector3 | null, side: Vector3, width: number, strength: number) {
    if (!p || strength <= 0) { this.last[i] = null; return; }
    const prev = this.last[i];
    if (prev && prev.distanceToSquared(p) < 0.0625) return;
    if (prev && prev.distanceToSquared(p) < 9) {
      const s = this.head;
      const ps = this.lastSide[i]!;
      const b = s * 12;
      const hw = width / 2;
      this.pos.set([prev.x - ps.x * hw, prev.y + 0.015, prev.z - ps.z * hw, prev.x + ps.x * hw, prev.y + 0.015, prev.z + ps.z * hw,
        p.x - side.x * hw, p.y + 0.015, p.z - side.z * hw, p.x + side.x * hw, p.y + 0.015, p.z + side.z * hw], b);
      this.age[s] = 0;
      this.strength[s] = strength;
      this.head = (this.head + 1) % SEG;
      (this.geo.getAttribute('position') as BufferAttribute).needsUpdate = true;
    }
    this.last[i] = p.clone();
    this.lastSide[i] = side.clone();
  }

  update(dt: number) {
    const c = this.col;
    for (let s = 0; s < SEG; s++) {
      this.age[s] += dt;
      const a = this.strength[s] * Math.max(0, 1 - this.age[s] / 90) * 0.45;
      for (let k = 0; k < 4; k++) { const o = (s * 4 + k) * 4; c[o] = 0; c[o + 1] = 0; c[o + 2] = 0; c[o + 3] = a; }
    }
    (this.geo.getAttribute('color') as BufferAttribute).needsUpdate = true;
  }

  clear() { this.strength.fill(0); this.last = [null, null]; }
  dispose() { this.mesh.removeFromParent(); this.geo.dispose(); }
}
