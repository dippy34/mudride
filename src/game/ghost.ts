// Run recording for ghosts and replays: fixed-rate snapshots of the bike/rider state.
import { SNAP_SIZE } from '../bike/physics';
import { loadJSON, saveJSON, removeKey } from '../core/storage';

export const GHOST_HZ = 20;

export class Recorder {
  private chunks: Float32Array[] = [];
  private cur = new Float32Array(SNAP_SIZE * 256);
  private n = 0;
  frames = 0;
  push(write: (out: Float32Array, o: number) => void) {
    if (this.n * SNAP_SIZE >= this.cur.length) { this.chunks.push(this.cur); this.cur = new Float32Array(SNAP_SIZE * 256); this.n = 0; }
    write(this.cur, this.n * SNAP_SIZE);
    this.n++; this.frames++;
  }
  data(): Float32Array {
    const out = new Float32Array(this.frames * SNAP_SIZE);
    let o = 0;
    for (const c of this.chunks) { out.set(c, o); o += c.length; }
    out.set(this.cur.subarray(0, this.n * SNAP_SIZE), o);
    return out;
  }
  clear() { this.chunks = []; this.n = 0; this.frames = 0; }
}

export interface GhostData { course: string; bike: string; frame: number; accent: number; jersey: number; time: number; data: Float32Array }

function toB64(f: Float32Array) {
  const u8 = new Uint8Array(f.buffer, f.byteOffset, f.byteLength);
  let s = '';
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000));
  return btoa(s);
}
function fromB64(s: string) {
  const bin = atob(s);
  const u8 = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
  return new Float32Array(u8.buffer);
}

export function saveGhost(g: GhostData) {
  saveJSON(`ghost:${g.course}`, { ...g, data: toB64(g.data) });
}
export function loadGhost(course: string): GhostData | null {
  const raw = loadJSON<(Omit<GhostData, 'data'> & { data: string }) | null>(`ghost:${course}`, null);
  if (!raw || !raw.data) return null;
  try { return { ...raw, data: fromB64(raw.data) }; } catch { removeKey(`ghost:${course}`); return null; }
}

/** Interpolated sample of a ghost at time t (seconds). Returns false when past the end. */
export function sampleGhost(g: GhostData, t: number, out: Float32Array): boolean {
  const n = g.data.length / SNAP_SIZE;
  const f = t * GHOST_HZ;
  const i = Math.floor(f);
  if (i >= n - 1) { out.set(g.data.subarray((n - 1) * SNAP_SIZE, n * SNAP_SIZE)); return false; }
  const a = i * SNAP_SIZE, b = a + SNAP_SIZE, k = f - i;
  for (let j = 0; j < SNAP_SIZE; j++) out[j] = g.data[a + j] + (g.data[b + j] - g.data[a + j]) * k;
  // quaternion: renormalise after lerp (with hemisphere fix)
  const dot = g.data[a + 3] * g.data[b + 3] + g.data[a + 4] * g.data[b + 4] + g.data[a + 5] * g.data[b + 5] + g.data[a + 6] * g.data[b + 6];
  if (dot < 0) for (let j = 3; j < 7; j++) out[j] = g.data[a + j] - (g.data[b + j] + g.data[a + j]) * k;
  const l = Math.hypot(out[3], out[4], out[5], out[6]) || 1;
  for (let j = 3; j < 7; j++) out[j] /= l;
  return true;
}
