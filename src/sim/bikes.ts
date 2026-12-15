// Bike catalogue. Every bike is an original design; stats feed the physics model directly.

export interface BikeSpec {
  id: string;
  name: string;
  kind: string;
  blurb: string;
  /** Unlock price in tokens (0 = owned from the start). */
  price: number;
  /** Rider + bike mass, kg. */
  mass: number;
  wheelbase: number;
  wheelRadius: number;
  /** Suspension travel of the bike itself (m); the rider's legs add more on top. */
  travelFront: number;
  travelRear: number;
  /** Peak pedalling power in watts. */
  power: number;
  /** Steering quickness multiplier. */
  agility: number;
  /** Rotation authority in the air. */
  airControl: number;
  /** Tyre grip multiplier. */
  grip: number;
  /** Aerodynamic drag area (CdA, m^2). */
  dragArea: number;
  /** Rolling resistance multiplier. */
  rolling: number;
  /** Bunny hop strength multiplier. */
  hop: number;
  /** High-speed stability: damps twitchiness and softens bad landings. */
  stability: number;
  /** Head angle in degrees from horizontal (visual geometry). */
  headAngle: number;
  /** Visual: frame style and default paint. */
  frame: 'hardtail' | 'trail' | 'enduro' | 'downhill' | 'jumper';
  paint: number;
  accent: number;
}

export const BIKES: BikeSpec[] = [
  {
    id: 'sprig',
    name: 'Sprig 120',
    kind: 'Hardtail',
    blurb: 'Light, snappy and honest. Pedals like it means it, but rough landings bite back.',
    price: 0,
    mass: 86,
    wheelbase: 1.17,
    wheelRadius: 0.368,
    travelFront: 0.12,
    travelRear: 0.035,
    power: 660,
    agility: 1.1,
    airControl: 1.0,
    grip: 0.96,
    dragArea: 0.54,
    rolling: 0.92,
    hop: 1.08,
    stability: 0.85,
    headAngle: 66.5,
    frame: 'hardtail',
    paint: 0xf2542d,
    accent: 0x1b1b1f,
  },
  {
    id: 'ridgeline',
    name: 'Ridgeline 140',
    kind: 'Trail',
    blurb: 'The do-everything trail bike. Balanced suspension and a calm head on its shoulders.',
    price: 1500,
    mass: 88,
    wheelbase: 1.22,
    wheelRadius: 0.372,
    travelFront: 0.14,
    travelRear: 0.13,
    power: 620,
    agility: 1.0,
    airControl: 1.0,
    grip: 1.0,
    dragArea: 0.55,
    rolling: 1.0,
    hop: 1.0,
    stability: 1.0,
    headAngle: 65,
    frame: 'trail',
    paint: 0x1f9e8f,
    accent: 0xf4f1de,
  },
  {
    id: 'pivot',
    name: 'Hop Unit',
    kind: 'Dirt Jumper',
    blurb: 'Tiny wheels, huge airtime. Spins and flips faster than anything else in the shed.',
    price: 3200,
    mass: 84,
    wheelbase: 1.08,
    wheelRadius: 0.33,
    travelFront: 0.1,
    travelRear: 0.03,
    power: 600,
    agility: 1.22,
    airControl: 1.45,
    grip: 0.94,
    dragArea: 0.52,
    rolling: 0.95,
    hop: 1.3,
    stability: 0.75,
    headAngle: 69,
    frame: 'jumper',
    paint: 0x7b2cbf,
    accent: 0xffd60a,
  },
  {
    id: 'granite',
    name: 'Granite 170',
    kind: 'Enduro',
    blurb: 'Long, slack and hungry for rock gardens. Carries speed where others flinch.',
    price: 5200,
    mass: 90,
    wheelbase: 1.27,
    wheelRadius: 0.374,
    travelFront: 0.17,
    travelRear: 0.165,
    power: 600,
    agility: 0.94,
    airControl: 0.95,
    grip: 1.05,
    dragArea: 0.56,
    rolling: 1.04,
    hop: 0.96,
    stability: 1.2,
    headAngle: 63.5,
    frame: 'enduro',
    paint: 0xe9c46a,
    accent: 0x264653,
  },
  {
    id: 'anvil',
    name: 'Anvil DH',
    kind: 'Downhill',
    blurb: 'Dual-crown bruiser built for the steepest lines. Stable at silly speeds, lazy on the pedals.',
    price: 9000,
    mass: 93,
    wheelbase: 1.3,
    wheelRadius: 0.374,
    travelFront: 0.2,
    travelRear: 0.2,
    power: 540,
    agility: 0.88,
    airControl: 0.9,
    grip: 1.1,
    dragArea: 0.58,
    rolling: 1.08,
    hop: 0.9,
    stability: 1.4,
    headAngle: 62.5,
    frame: 'downhill',
    paint: 0x3a86ff,
    accent: 0xff006e,
  },
  {
    id: 'halo',
    name: 'Halo Proto',
    kind: 'Prototype',
    blurb: 'A factory prototype that should not exist yet. Fast everywhere, forgiving nowhere.',
    price: 16000,
    mass: 85,
    wheelbase: 1.24,
    wheelRadius: 0.372,
    travelFront: 0.16,
    travelRear: 0.155,
    power: 720,
    agility: 1.12,
    airControl: 1.25,
    grip: 1.12,
    dragArea: 0.5,
    rolling: 0.9,
    hop: 1.15,
    stability: 1.1,
    headAngle: 64,
    frame: 'enduro',
    paint: 0x111318,
    accent: 0x00f5d4,
  },
];

export function bikeById(id: string): BikeSpec {
  return BIKES.find((b) => b.id === id) ?? BIKES[0];
}
