// A compact snapshot of everything needed to draw a bike and its rider. The renderer only ever sees
// poses, so live riding, replays and ghosts all go through the same path.
import { angleDelta, clamp, lerp, smoothstep, wrapAngle } from '../core/math';
import { Bike } from './bike';

export interface BikePose {
  x: number;
  y: number;
  z: number;
  yaw: number;
  pitch: number;
  lean: number;
  steer: number;
  /** Compression of the bike's own suspension (m), rear and front. */
  travelR: number;
  travelF: number;
  /** What the rider's arms and legs soak up on top of that (m). */
  absorbR: number;
  absorbF: number;
  spinR: number;
  spinF: number;
  rateR: number;
  rateF: number;
  crank: number;
  crouch: number;
  shift: number;
  whip: number;
  trick: number;
  trickBlend: number;
  trickPhase: number;
  speed: number;
  /** 0 on the ground, 1 in the air. */
  air: number;
  brake: number;
  /** Head yaw: the rider looks into the turn. */
  look: number;
  pedalling: number;
  /** 0..1 rear tyre skid. */
  skid: number;
  /** 0..1 how far a held preload has wound up; drops to 0 the moment the rider pops. */
  charge: number;
  /** Pitch relative to the ground under the bike: positive in a manual, negative in a nose wheelie. */
  pitchRel: number;
}

export const POSE_SIZE = 30;

export function newPose(): BikePose {
  return {
    x: 0,
    y: 0,
    z: 0,
    yaw: 0,
    pitch: 0,
    lean: 0,
    steer: 0,
    travelR: 0,
    travelF: 0,
    absorbR: 0,
    absorbF: 0,
    spinR: 0,
    spinF: 0,
    rateR: 0,
    rateF: 0,
    crank: 0,
    crouch: 0,
    shift: 0,
    whip: 0,
    trick: 0,
    trickBlend: 0,
    trickPhase: 0,
    speed: 0,
    air: 0,
    brake: 0,
    look: 0,
    pedalling: 0,
    skid: 0,
    charge: 0,
    pitchRel: 0,
  };
}

/** True when the frame has a real rear shock (otherwise the rear end is drawn rigid). */
export function hasRearSuspension(travelRear: number): boolean {
  return travelRear > 0.06;
}

export function capturePose(b: Bike, brake: number, out: BikePose): BikePose {
  out.x = b.x;
  out.y = b.y;
  out.z = b.z;
  out.yaw = b.yaw;
  out.pitch = b.pitch;
  out.lean = b.lean;
  out.steer = b.steer;
  const rear = hasRearSuspension(b.spec.travelRear) ? b.bikeTravel(0) : 0;
  const front = b.bikeTravel(1);
  out.travelR = rear;
  out.travelF = front;
  out.absorbR = b.comp[0] - rear;
  out.absorbF = b.comp[1] - front;
  out.spinR = b.wheelSpin[0];
  out.spinF = b.wheelSpin[1];
  out.rateR = b.wheelRate[0];
  out.rateF = b.wheelRate[1];
  out.crank = b.crank;
  out.crouch = b.crouch;
  out.shift = b.shift;
  out.whip = b.whip;
  out.trick = b.trick;
  out.trickBlend = b.trickBlend;
  out.trickPhase = b.trickPhase;
  out.speed = b.speed;
  out.air = b.onGround ? 0 : smoothstep(0.04, 0.28, b.airTime);
  out.brake = brake;
  out.look = clamp(b.kappa * 6.5, -0.65, 0.65);
  out.pedalling = clamp(b.crankRate / 5, 0, 1);
  out.skid = b.skid;
  out.charge = b.charge;
  out.pitchRel = b.onGround ? wrapAngle(b.pitch - b.groundPitch) : 0;
  return out;
}

export function copyPose(a: BikePose, out: BikePose): BikePose {
  return Object.assign(out, a);
}

const KEYS: (keyof BikePose)[] = [
  'x',
  'y',
  'z',
  'yaw',
  'pitch',
  'lean',
  'steer',
  'travelR',
  'travelF',
  'absorbR',
  'absorbF',
  'spinR',
  'spinF',
  'rateR',
  'rateF',
  'crank',
  'crouch',
  'shift',
  'whip',
  'trick',
  'trickBlend',
  'trickPhase',
  'speed',
  'air',
  'brake',
  'look',
  'pedalling',
  'skid',
  'charge',
  'pitchRel',
];

export function writePose(p: BikePose, arr: Float32Array, offset: number): void {
  for (let i = 0; i < KEYS.length; i++) arr[offset + i] = p[KEYS[i]];
}

export function readPose(arr: Float32Array, offset: number, out: BikePose): BikePose {
  for (let i = 0; i < KEYS.length; i++) out[KEYS[i]] = arr[offset + i];
  return out;
}

/** Interpolate two poses (angles take the short way round). */
export function lerpPose(a: BikePose, b: BikePose, t: number, out: BikePose): BikePose {
  for (let i = 0; i < KEYS.length; i++) {
    const k = KEYS[i];
    out[k] = lerp(a[k], b[k], t);
  }
  out.yaw = a.yaw + angleDelta(a.yaw, b.yaw) * t;
  out.pitch = a.pitch + angleDelta(a.pitch, b.pitch) * t;
  out.lean = a.lean + angleDelta(a.lean, b.lean) * t;
  // Discrete state does not blend.
  out.trick = t < 0.5 ? a.trick : b.trick;
  if (a.trick !== b.trick) {
    out.trickPhase = t < 0.5 ? a.trickPhase : b.trickPhase;
    out.trickBlend = t < 0.5 ? a.trickBlend : b.trickBlend;
  }
  return out;
}
