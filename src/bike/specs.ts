// Bike models: physical parameters and visual style.
export type FrameStyle = 'trail' | 'enduro' | 'dh' | 'dj' | 'fat';

export interface BikeSpec {
  id: string;
  name: string;
  blurb: string;
  style: FrameStyle;
  cost: number;
  // geometry
  wheelR: number;
  tyreW: number;
  wheelbase: number;
  travelF: number;
  travelR: number;
  dualCrown: boolean;
  // physics
  mass: number; // bike + rider
  springF: number;
  springR: number;
  dampComp: number;
  dampReb: number;
  comHeight: number;
  comFrac: number; // fraction of wheelbase from rear axle to COM
  power: number; // W
  driveForce: number; // N cap
  topPedal: number; // m/s
  grip: number; // friction multiplier
  rollMul: number; // rolling resistance multiplier
  popV: number; // m/s flat pop
  flipRate: number; // rad/s
  spinRate: number; // rad/s
  stability: number; // 0..1 (landing forgiveness)
  // stats for UI (0..10)
  stats: { speed: number; grip: number; tricks: number; suspension: number; pedal: number };
}

export const BIKES: BikeSpec[] = [
  {
    id: 'trail', name: 'Ridgeline 150', blurb: 'Balanced 29er trail bike. Quick, stable and happy anywhere.', style: 'trail', cost: 0,
    wheelR: 0.365, tyreW: 0.062, wheelbase: 1.22, travelF: 0.15, travelR: 0.14, dualCrown: false,
    mass: 94, springF: 10500, springR: 11000, dampComp: 420, dampReb: 760, comHeight: 1.05, comFrac: 0.47,
    power: 880, driveForce: 330, topPedal: 12.8, grip: 1, rollMul: 1, popV: 2.45, flipRate: 7.6, spinRate: 8.8, stability: 0.5,
    stats: { speed: 6, grip: 7, tricks: 7, suspension: 6, pedal: 7 },
  },
  {
    id: 'enduro', name: 'Apex Enduro', blurb: 'Long, low and slack. Eats rock gardens and holds speed.', style: 'enduro', cost: 350,
    wheelR: 0.37, tyreW: 0.064, wheelbase: 1.27, travelF: 0.17, travelR: 0.165, dualCrown: false,
    mass: 96, springF: 10000, springR: 10500, dampComp: 450, dampReb: 820, comHeight: 1.04, comFrac: 0.46,
    power: 900, driveForce: 330, topPedal: 13.2, grip: 1.06, rollMul: 0.95, popV: 2.4, flipRate: 7.0, spinRate: 8.1, stability: 0.65,
    stats: { speed: 8, grip: 8, tricks: 6, suspension: 8, pedal: 6 },
  },
  {
    id: 'dj', name: 'Pocket Rocket DJ', blurb: '26" dirt jumper. Snappy pop and lightning spins; nervous at speed.', style: 'dj', cost: 250,
    wheelR: 0.335, tyreW: 0.058, wheelbase: 1.08, travelF: 0.1, travelR: 0.0, dualCrown: false,
    mass: 89, springF: 13000, springR: 30000, dampComp: 520, dampReb: 900, comHeight: 1.0, comFrac: 0.45,
    power: 950, driveForce: 350, topPedal: 12.2, grip: 0.95, rollMul: 0.9, popV: 2.75, flipRate: 8.9, spinRate: 10.9, stability: 0.35,
    stats: { speed: 5, grip: 6, tricks: 10, suspension: 2, pedal: 8 },
  },
  {
    id: 'dh', name: 'Gravity DH', blurb: 'Dual-crown downhill sled. Unshakeable at warp speed. No barspins.', style: 'dh', cost: 500,
    wheelR: 0.355, tyreW: 0.066, wheelbase: 1.3, travelF: 0.2, travelR: 0.2, dualCrown: true,
    mass: 99, springF: 9500, springR: 10000, dampComp: 480, dampReb: 900, comHeight: 1.02, comFrac: 0.46,
    power: 820, driveForce: 300, topPedal: 12.0, grip: 1.12, rollMul: 1, popV: 2.35, flipRate: 6.5, spinRate: 7.3, stability: 0.85,
    stats: { speed: 10, grip: 9, tricks: 4, suspension: 10, pedal: 4 },
  },
  {
    id: 'fat', name: 'Tundra Fat', blurb: '4.8" fat tyres float over snow and sand. Slow, comfy, unstoppable.', style: 'fat', cost: 200,
    wheelR: 0.38, tyreW: 0.12, wheelbase: 1.18, travelF: 0.12, travelR: 0.0, dualCrown: false,
    mass: 97, springF: 10500, springR: 26000, dampComp: 520, dampReb: 900, comHeight: 1.06, comFrac: 0.46,
    power: 820, driveForce: 320, topPedal: 11.5, grip: 1.25, rollMul: 1.35, popV: 2.3, flipRate: 6.6, spinRate: 7.5, stability: 0.7,
    stats: { speed: 4, grip: 10, tricks: 5, suspension: 5, pedal: 5 },
  },
];

export const bikeById = (id: string) => BIKES.find((b) => b.id === id) ?? BIKES[0];
