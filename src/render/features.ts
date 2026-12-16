// Built trail features: timber kickers and drop decks, lip and landing pennants, and a size sign on the
// run-in. Everything follows the terrain the trail generator shaped, so it is dressing only: the ground
// underneath stays the collider.
import * as THREE from 'three';
import { World } from '../sim/world';
import { Feature } from '../sim/trail';
import { Rng } from '../core/math';
import { Gfx } from './gfx';
import { patchMaterial } from './shaderlib';
import { canvasTexture, makeCanvas } from './textures';

type V3 = [number, number, number];

class GeoBuilder {
  private pos: number[] = [];
  private nor: number[] = [];
  private col: number[] = [];
  private uv: number[] = [];
  private idx: number[] = [];
  private c = new THREE.Color();

  get empty(): boolean {
    return this.idx.length === 0;
  }

  /** One flat quad; `hint` says which way its face should point. */
  quad(p0: V3, p1: V3, p2: V3, p3: V3, hex: number, hint: V3, shade = 1, uv?: [number, number, number, number]): void {
    const ax = p1[0] - p0[0];
    const ay = p1[1] - p0[1];
    const az = p1[2] - p0[2];
    const bx = p3[0] - p0[0];
    const by = p3[1] - p0[1];
    const bz = p3[2] - p0[2];
    let nx = ay * bz - az * by;
    let ny = az * bx - ax * bz;
    let nz = ax * by - ay * bx;
    const l = Math.hypot(nx, ny, nz) || 1;
    nx /= l;
    ny /= l;
    nz /= l;
    const flip = nx * hint[0] + ny * hint[1] + nz * hint[2] < 0;
    if (flip) {
      nx = -nx;
      ny = -ny;
      nz = -nz;
    }
    const base = this.pos.length / 3;
    const c = this.c.setHex(hex);
    const pts = [p0, p1, p2, p3];
    const uvs = uv ? [uv[0], uv[1], uv[2], uv[1], uv[2], uv[3], uv[0], uv[3]] : [0, 0, 0, 0, 0, 0, 0, 0];
    for (let i = 0; i < 4; i++) {
      this.pos.push(pts[i][0], pts[i][1], pts[i][2]);
      this.nor.push(nx, ny, nz);
      this.col.push(c.r * shade, c.g * shade, c.b * shade);
      this.uv.push(uvs[i * 2], uvs[i * 2 + 1]);
    }
    if (flip) this.idx.push(base, base + 2, base + 1, base, base + 3, base + 2);
    else this.idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }

  /** A slab hanging `t` below four top corners given in order around the top face. */
  slab(a: V3, b: V3, c: V3, d: V3, t: number, hex: number, shade = 1): void {
    const lo = (p: V3): V3 => [p[0], p[1] - t, p[2]];
    const cx = (a[0] + b[0] + c[0] + d[0]) / 4;
    const cy = (a[1] + b[1] + c[1] + d[1]) / 4 - t / 2;
    const cz = (a[2] + b[2] + c[2] + d[2]) / 4;
    this.quad(a, b, c, d, hex, [0, 1, 0], shade);
    const sides: [V3, V3][] = [
      [a, b],
      [b, c],
      [c, d],
      [d, a],
    ];
    for (const [p, q] of sides) {
      const mx = (p[0] + q[0]) / 2 - cx;
      const mz = (p[2] + q[2]) / 2 - cz;
      this.quad(p, q, lo(q), lo(p), hex, [mx, 0, mz], shade * 0.82);
    }
    void cy;
  }

  /** A square-section beam between two points. */
  beam(p0: V3, p1: V3, r: number, hex: number, shade = 1): void {
    const dx = p1[0] - p0[0];
    const dy = p1[1] - p0[1];
    const dz = p1[2] - p0[2];
    const l = Math.hypot(dx, dy, dz) || 1;
    const fx = dx / l;
    const fy = dy / l;
    const fz = dz / l;
    // Any vector not parallel to the beam gives a usable side axis.
    let sx = fz;
    let sy = 0;
    let sz = -fx;
    if (Math.abs(fy) > 0.95) {
      sx = 1;
      sy = 0;
      sz = 0;
    }
    const sl = Math.hypot(sx, sy, sz) || 1;
    sx /= sl;
    sy /= sl;
    sz /= sl;
    const ux = fy * sz - fz * sy;
    const uy = fz * sx - fx * sz;
    const uz = fx * sy - fy * sx;
    const corner = (p: V3, a: number, b: number): V3 => [p[0] + (sx * a + ux * b) * r, p[1] + (sy * a + uy * b) * r, p[2] + (sz * a + uz * b) * r];
    const sg: [number, number][] = [
      [1, 1],
      [-1, 1],
      [-1, -1],
      [1, -1],
    ];
    for (let i = 0; i < 4; i++) {
      const [a0, b0] = sg[i];
      const [a1, b1] = sg[(i + 1) % 4];
      const hint: V3 = [sx * (a0 + a1) + ux * (b0 + b1), sy * (a0 + a1) + uy * (b0 + b1), sz * (a0 + a1) + uz * (b0 + b1)];
      this.quad(corner(p0, a0, b0), corner(p0, a1, b1), corner(p1, a1, b1), corner(p1, a0, b0), hex, hint, shade * (0.8 + 0.2 * Math.max(0, hint[1] * 0.5)));
    }
    this.quad(corner(p1, 1, 1), corner(p1, -1, 1), corner(p1, -1, -1), corner(p1, 1, -1), hex, [fx, fy, fz], shade);
    this.quad(corner(p0, 1, 1), corner(p0, -1, 1), corner(p0, -1, -1), corner(p0, 1, -1), hex, [-fx, -fy, -fz], shade);
  }

  /** A triangle visible from both sides. */
  tri(p0: V3, p1: V3, p2: V3, hex: number): void {
    const c = this.c.setHex(hex);
    for (const order of [
      [p0, p1, p2],
      [p0, p2, p1],
    ]) {
      const [a, b, d] = order;
      const ax = b[0] - a[0];
      const ay = b[1] - a[1];
      const az = b[2] - a[2];
      const bx = d[0] - a[0];
      const by = d[1] - a[1];
      const bz = d[2] - a[2];
      let nx = ay * bz - az * by;
      let ny = az * bx - ax * bz;
      let nz = ax * by - ay * bx;
      const l = Math.hypot(nx, ny, nz) || 1;
      nx /= l;
      ny /= l;
      nz /= l;
      const base = this.pos.length / 3;
      for (const p of order) {
        this.pos.push(p[0], p[1], p[2]);
        // Pennants are lit like upright cloth: blend the face normal with straight up.
        this.nor.push(nx * 0.4, ny * 0.4 + 0.9, nz * 0.4);
        this.col.push(c.r, c.g, c.b);
        this.uv.push(0, 0);
      }
      this.idx.push(base, base + 1, base + 2);
    }
  }

  build(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nor, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    g.setIndex(this.idx);
    g.computeBoundingSphere();
    return g;
  }
}

/** Colour used for a feature's pennants, signs and HUD callouts. */
export function featureColor(kind: Feature['kind']): number {
  return kind === 'double' ? 0xff4a3a : kind === 'drop' ? 0x3a8cff : 0xffb703;
}

/** Short label for a feature, shared by the signs and the HUD. */
export function featureLabel(kind: Feature['kind']): string {
  return kind === 'double' ? 'GAP' : kind === 'drop' ? 'DROP' : kind === 'table' ? 'TABLE' : kind.toUpperCase();
}

/** 0 = small, 3 = huge. */
export function featureGrade(f: Feature): number {
  const size = Math.max(f.gap ?? 0, (f.height ?? 0) * 3.2);
  return size < 5 ? 0 : size < 8.5 ? 1 : size < 13 ? 2 : 3;
}

const GRADE_COLORS = ['#2f9e44', '#2274d6', '#16181d', '#16181d'];

function drawSign(ctx: CanvasRenderingContext2D, x: number, y: number, s: number, f: Feature): void {
  const grade = featureGrade(f);
  ctx.save();
  ctx.translate(x, y);
  ctx.fillStyle = '#f4efe2';
  ctx.fillRect(0, 0, s, s);
  ctx.strokeStyle = '#3b2f26';
  ctx.lineWidth = s * 0.05;
  ctx.strokeRect(s * 0.025, s * 0.025, s * 0.95, s * 0.95);
  // Difficulty mark, the way bike parks grade their lines.
  ctx.fillStyle = GRADE_COLORS[grade];
  const cx = s * 0.5;
  const cy = s * 0.27;
  const r = s * 0.15;
  const diamond = (ox: number): void => {
    ctx.beginPath();
    ctx.moveTo(ox, cy - r);
    ctx.lineTo(ox + r * 0.8, cy);
    ctx.lineTo(ox, cy + r);
    ctx.lineTo(ox - r * 0.8, cy);
    ctx.closePath();
    ctx.fill();
  };
  if (grade === 0) {
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fill();
  } else if (grade === 1) ctx.fillRect(cx - r, cy - r, r * 2, r * 2);
  else if (grade === 2) diamond(cx);
  else {
    diamond(cx - r * 0.85);
    diamond(cx + r * 0.85);
  }
  ctx.fillStyle = '#16181d';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const metres = f.kind === 'drop' ? Math.max(1, Math.round((f.height ?? 1) * 10) / 10) : Math.max(1, Math.round(f.gap ?? 1));
  ctx.font = `italic 900 ${Math.round(s * 0.3)}px system-ui, "Segoe UI", Helvetica, Arial, sans-serif`;
  ctx.fillText(`${metres}m`, cx, s * 0.61);
  ctx.font = `800 ${Math.round(s * 0.13)}px system-ui, "Segoe UI", Helvetica, Arial, sans-serif`;
  ctx.fillText(featureLabel(f.kind), cx, s * 0.86);
  ctx.restore();
}

export class FeatureDressing {
  readonly group = new THREE.Group();
  private textures: THREE.Texture[] = [];

  constructor(gfx: Gfx, world: World) {
    const g = gfx.globals;
    const trail = world.trail;
    const terrain = world.terrain;
    const snowy = world.level.env.biome === 'snow';
    const rng = new Rng(world.level.seed * 31 + 7);
    const pt = { x: 0, y: 0, z: 0 };
    const P = (s: number, d: number, lift = 0): V3 => {
      trail.pointAt(s, d, pt);
      return [pt.x, terrain.heightAt(pt.x, pt.z) + lift, pt.z];
    };
    const flat = (s: number, d: number, y: number): V3 => {
      trail.pointAt(s, d, pt);
      return [pt.x, y, pt.z];
    };
    /** Highest ground across the tread at `s`, so a plank never sinks into a crowned trail. */
    const deckY = (s: number, w: number): number => {
      let y = -1e9;
      for (let i = -2; i <= 2; i++) y = Math.max(y, P(s, (i / 2) * w)[1]);
      return y;
    };

    const wood = new GeoBuilder();
    const cloth = new GeoBuilder();
    const signs = new GeoBuilder();
    const jumps = trail.features.filter((f) => f.kind === 'table' || f.kind === 'double' || f.kind === 'drop');
    const WOOD = [0xe2ad66, 0xd69f58, 0xecb974, 0xcc9450, 0xdea860];
    const POST = 0x8f653c;
    const LIFT = 0.035;

    // Sign atlas: one cell per feature.
    const cols = 8;
    const cell = 128;
    const rows = Math.max(1, Math.ceil(jumps.length / cols));
    const atlasH = Math.max(128, 2 ** Math.ceil(Math.log2(rows * cell)));
    const atlas = makeCanvas(cols * cell, atlasH);
    atlas.ctx.fillStyle = '#f4efe2';
    atlas.ctx.fillRect(0, 0, cols * cell, atlasH);

    jumps.forEach((f, fi) => {
      const lip = f.lipS ?? f.s0;
      const land = f.landS ?? f.s1;
      const hw = trail.sample(trail.halfWidth, lip);
      const w = Math.max(1.2, hw - 0.18);
      const color = featureColor(f.kind);
      const step = 0.3;
      const depth = 0.26;

      // --- Timber on the take-off -----------------------------------------------------------------
      const runIn = f.kind === 'drop' ? 4.2 : Math.min(6.5, Math.max(2.6, 2.2 + (f.height ?? 1) * 1.5));
      const overhang = f.kind === 'drop' ? 0.35 : 0;
      const lipY = deckY(lip, w) + LIFT;
      const n = Math.round((runIn + overhang) / step);
      for (let i = 0; i < n; i++) {
        const s0 = lip + overhang - (i + 1) * step;
        const s1 = s0 + depth;
        // Past the lip a drop deck carries on level; before it the planks follow the face.
        const y0 = s0 >= lip ? lipY : deckY(s0, w) + LIFT;
        const y1 = s1 >= lip ? lipY : deckY(s1, w) + LIFT;
        const tone = WOOD[rng.int(0, WOOD.length - 1)];
        const jitter = rng.range(-0.05, 0.05);
        wood.slab(flat(s0, w + jitter, y0), flat(s0, -w + jitter, y0), flat(s1, -w + jitter, y1), flat(s1, w + jitter, y1), 0.05, tone, rng.range(0.86, 1.06) * (snowy ? 1.1 : 1));
      }
      // A painted lip line so the take-off reads from a long way back.
      {
        const s0 = lip + overhang - 0.3;
        const s1 = lip + overhang - 0.04;
        const y = lipY + 0.012;
        wood.slab(flat(s0, w + 0.02, y), flat(s0, -w - 0.02, y), flat(s1, -w - 0.02, y), flat(s1, w + 0.02, y), 0.03, color, 1.15);
      }
      // Stringers along both edges.
      for (const side of [1, -1]) {
        let prev: V3 | null = null;
        for (let s = lip + overhang; s >= lip - runIn - 0.01; s -= 0.9) {
          const y = (s >= lip ? lipY : deckY(s, w) + LIFT) - 0.1;
          const cur = flat(s, side * (w + 0.06), y);
          if (prev) wood.beam(prev, cur, 0.055, POST, 0.95);
          prev = cur;
        }
      }
      // Where the ground falls away behind the lip, hold the deck up on posts.
      const behind = P(lip + overhang + 0.25, 0)[1];
      if (lipY - behind > 0.35) {
        const sPost = lip + overhang - 0.08;
        const postsAcross = [-(w - 0.12), 0, w - 0.12];
        for (const d of postsAcross) {
          const foot = P(sPost + 0.3, d)[1] - 0.35;
          const top = flat(sPost, d, lipY - 0.05);
          wood.beam([top[0], foot, top[2]], top, 0.075, POST, 0.9);
        }
        wood.beam(flat(sPost, -(w + 0.05), lipY - 0.17), flat(sPost, w + 0.05, lipY - 0.17), 0.07, POST, 1);
        if (lipY - behind > 1.0) wood.beam(flat(sPost, -(w + 0.05), lipY - 0.75), flat(sPost, w + 0.05, lipY - 0.75), 0.05, POST, 0.95);
      }

      // --- Pennants at the lip and the landing -------------------------------------------------------
      const pennant = (s: number, side: number, height: number, hex: number, size: number): void => {
        const base = P(s, side * (hw + 0.55));
        const top: V3 = [base[0], base[1] + height, base[2]];
        wood.beam([base[0], base[1] - 0.2, base[2]], top, 0.022, 0xe7e2d6, 1);
        // The cloth streams down-trail from the pole.
        const a = P(s + size, side * (hw + 0.55));
        const dx = a[0] - base[0];
        const dz = a[2] - base[2];
        const l = Math.hypot(dx, dz) || 1;
        const tip: V3 = [top[0] + (dx / l) * size, top[1] - size * 0.42, top[2] + (dz / l) * size];
        cloth.tri(top, [top[0], top[1] - size * 0.62, top[2]], tip, hex);
      };
      for (const side of [1, -1]) {
        pennant(lip - 0.2, side, 2.3, color, 0.62);
        pennant(land, side, 1.7, 0x2fbf71, 0.5);
      }
      // Low blocks along the landing sweet spot.
      for (let s = land - 1.5; s <= land + 3.6; s += 1.7) {
        for (const side of [1, -1]) {
          const b = P(s, side * (hw + 0.34));
          const e = P(s + 0.34, side * (hw + 0.34));
          wood.beam([b[0], b[1] + 0.03, b[2]], [e[0], e[1] + 0.03, e[2]], 0.04, 0x3fae6e, 1);
        }
      }

      // --- Size sign on the run-in ---------------------------------------------------------------
      {
        const s = Math.max(trail.startS + 6, lip - runIn - 15);
        const side = fi % 2 === 0 ? -1 : 1;
        const base = P(s, side * (hw + 0.95));
        const ahead = P(s + 1, side * (hw + 0.95));
        let fx = ahead[0] - base[0];
        let fz = ahead[2] - base[2];
        const fl = Math.hypot(fx, fz) || 1;
        fx /= fl;
        fz /= fl;
        // Board faces back up the trail, towards the rider coming down.
        const rx = -fz;
        const rz = fx;
        const half = 0.46;
        const y0 = base[1] + 1.05;
        const y1 = y0 + half * 2;
        wood.beam([base[0], base[1] - 0.3, base[2]], [base[0], y1 + 0.06, base[2]], 0.05, POST, 1);
        const ox = -fx * 0.06;
        const oz = -fz * 0.06;
        const u0 = ((fi % cols) * cell) / (cols * cell);
        const v1 = 1 - (Math.floor(fi / cols) * cell) / atlasH;
        const u1 = u0 + cell / (cols * cell);
        const v0 = v1 - cell / atlasH;
        signs.quad(
          [base[0] + ox - rx * half, y0, base[2] + oz - rz * half],
          [base[0] + ox + rx * half, y0, base[2] + oz + rz * half],
          [base[0] + ox + rx * half, y1, base[2] + oz + rz * half],
          [base[0] + ox - rx * half, y1, base[2] + oz - rz * half],
          0xffffff,
          [-fx, 0, -fz],
          1,
          [u0, v0, u1, v1],
        );
        // Plain back so the board is not see-through from below.
        wood.quad(
          [base[0] + ox * 0.5 + rx * half, y0, base[2] + oz * 0.5 + rz * half],
          [base[0] + ox * 0.5 - rx * half, y0, base[2] + oz * 0.5 - rz * half],
          [base[0] + ox * 0.5 - rx * half, y1, base[2] + oz * 0.5 - rz * half],
          [base[0] + ox * 0.5 + rx * half, y1, base[2] + oz * 0.5 + rz * half],
          0x8a6a48,
          [fx, 0, fz],
        );
        drawSign(atlas.ctx, (fi % cols) * cell, Math.floor(fi / cols) * cell, cell, f);
      }
    });

    if (!wood.empty) {
      // A little warmth of its own keeps fresh timber from going grey under the blue light of tree shade.
      const night = world.level.env.night;
      const mat = patchMaterial(
        new THREE.MeshStandardMaterial({ color: 0xffffff, vertexColors: true, roughness: 0.85, metalness: 0, emissive: 0x8a5a2a, emissiveIntensity: night ? 0 : snowy ? 0.4 : 0.6 }),
        g,
      );
      const mesh = new THREE.Mesh(wood.build(), mat);
      mesh.frustumCulled = false;
      this.group.add(mesh);
    }
    if (!cloth.empty) {
      const mat = patchMaterial(new THREE.MeshStandardMaterial({ color: 0xffffff, vertexColors: true, roughness: 0.8, metalness: 0, side: THREE.DoubleSide }), g);
      const mesh = new THREE.Mesh(cloth.build(), mat);
      mesh.frustumCulled = false;
      this.group.add(mesh);
    }
    if (!signs.empty) {
      const tex = canvasTexture(atlas.canvas, gfx.maxAnisotropy, true);
      this.textures.push(tex);
      const mat = patchMaterial(new THREE.MeshStandardMaterial({ map: tex, roughness: 0.7, metalness: 0 }), g);
      const mesh = new THREE.Mesh(signs.build(), mat);
      mesh.frustumCulled = false;
      this.group.add(mesh);
    }
  }

  dispose(): void {
    for (const t of this.textures) t.dispose();
  }
}
