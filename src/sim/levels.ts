// Level catalogue: every trail is generated from these recipes (hill shape, natural terrain,
// trail style, weather and look). All names and designs are original to this game.
import { hashString } from '../core/math';
import { HillDef } from './hill';
import { TerrainDef } from './terrain';
import { Surface, TrailStyle } from './trail';

export type Biome = 'alpine' | 'autumn' | 'desert' | 'rainforest' | 'snow' | 'night';

export interface EnvDef {
  biome: Biome;
  /** Sun elevation above the horizon and azimuth (0 = +Z, 90 = +X), degrees. */
  sunElevation: number;
  sunAzimuth: number;
  sunColor: number;
  sunIntensity: number;
  /** Sky gradient. */
  skyZenith: number;
  skyHorizon: number;
  /** Colour the horizon takes around the sun. */
  skyGlow: number;
  ambient: number;
  ambientIntensity: number;
  fogColor: number;
  /** Fog density per meter at the valley floor. */
  fogDensity: number;
  /** Height (m) over which the fog thins out. */
  fogHeight: number;
  cloudCover: number;
  cloudColor: number;
  /** 0..1 */
  wind: number;
  rain: number;
  snowfall: number;
  /** Global wetness 0..1: darker, glossier ground, puddles. */
  wetness: number;
  exposure: number;
  saturation: number;
  contrast: number;
  /** Colour grade multiplier. */
  tint: number;
  /** Moonlight / night flag enables the rider's light and fireflies. */
  night: boolean;
  /** Altitudes (m) above which trees thin out and snow appears. */
  treeLine: number;
  snowLine: number;
  /** Ground palette. */
  grass: number;
  grassDry: number;
  forestFloor: number;
  dirt: number;
  dirtDark: number;
  rock: number;
  rockDark: number;
  sand: number;
  /** Tree mix: species id and weight. */
  trees: { species: TreeSpecies; weight: number }[];
  /** Trees per hectare in dense forest. */
  treeDensity: number;
  /** 0..1 how much of the hill is forested. */
  forestCover: number;
  /** Undergrowth density 0..1 and tint. */
  undergrowth: number;
  flowers: number;
  rockAmount: number;
  /** Falling leaves / pollen / fireflies amounts. */
  leaves: number;
  motes: number;
}

export type TreeSpecies = 'spruce' | 'pine' | 'birch' | 'maple' | 'fir_snow' | 'juniper' | 'cactus' | 'deadwood' | 'cedar';

export interface LevelDef {
  id: string;
  name: string;
  region: string;
  tagline: string;
  description: string;
  /** 1 (green) .. 5 (double black). */
  difficulty: number;
  seed: number;
  hill: HillDef;
  terrain: TerrainDef;
  style: TrailStyle;
  env: EnvDef;
  /** Global tyre grip multiplier. */
  grip: number;
  /** Surface used off the trail for physics purposes. */
  natural: { grip: number; rolling: number; drag: number };
  /** Tokens needed to unlock (0 = open from the start). */
  unlock: number;
  /** Music mood seed. */
  mood: 'bright' | 'warm' | 'dusty' | 'moody' | 'icy' | 'nocturne';
}

const alpineEnv: EnvDef = {
  biome: 'alpine',
  sunElevation: 34,
  sunAzimuth: 118,
  sunColor: 0xfff1d6,
  sunIntensity: 3.3,
  skyZenith: 0x2f6fd0,
  skyHorizon: 0xb9dcf5,
  skyGlow: 0xfff0cf,
  ambient: 0x9fc4ee,
  ambientIntensity: 1.0,
  fogColor: 0xc3dcf0,
  fogDensity: 0.00034,
  fogHeight: 520,
  cloudCover: 0.32,
  cloudColor: 0xffffff,
  wind: 0.35,
  rain: 0,
  snowfall: 0,
  wetness: 0.05,
  exposure: 1.0,
  saturation: 1.08,
  contrast: 1.04,
  tint: 0xffffff,
  night: false,
  treeLine: 640,
  snowLine: 880,
  grass: 0x5f8f3a,
  grassDry: 0x8f9a4a,
  forestFloor: 0x4b4a2e,
  dirt: 0x8a6a48,
  dirtDark: 0x5d452e,
  rock: 0x8d8f8c,
  rockDark: 0x5a5c5e,
  sand: 0xc2b28a,
  trees: [
    { species: 'spruce', weight: 0.62 },
    { species: 'pine', weight: 0.3 },
    { species: 'deadwood', weight: 0.08 },
  ],
  treeDensity: 430,
  forestCover: 0.72,
  undergrowth: 0.85,
  flowers: 0.6,
  rockAmount: 0.5,
  leaves: 0.05,
  motes: 0.6,
};

const baseTerrain: TerrainDef = { midAmp: 5.5, midScale: 110, smallAmp: 0.22, cragAmp: 5, cragAmount: 0.26, terraceStep: 0, terraceStrength: 0 };

export const LEVELS: LevelDef[] = [
  {
    id: 'pinecrest',
    name: 'Pinecrest Flow',
    region: 'Halden Range',
    tagline: 'Fast berms through morning pines',
    description: 'A friendly flow trail that drops off the alpine meadow into tall spruce. Smooth berms, rollers and small tables: the perfect place to learn how the bike moves.',
    difficulty: 1,
    seed: 1107,
    hill: { slopeTop: 0.16, slopeBottom: 0.09, slopeNoise: 0.22, descentLength: 820, undAmp: 20, undScale: 340, bowl: 2.2, mountainAmp: 620, mountainScale: 1500, baseAltitude: 420, lakeDepth: 4.5 },
    terrain: { ...baseTerrain },
    style: { difficulty: 1, treadHalfWidth: 1.35, mix: { flow: 5, jumps: 2.2, tech: 0.3, chute: 0, switchbacks: 0.6, traverse: 1 }, jumpSize: 0.85, roughness: 0.3, tread: Surface.Dirt, maxLength: 1700 },
    env: { ...alpineEnv },
    grip: 1,
    natural: { grip: 0.74, rolling: 0.07, drag: 9 },
    unlock: 0,
    mood: 'bright',
  },
  {
    id: 'amber',
    name: 'Amber Hollow',
    region: 'Birchwater Valley',
    tagline: 'Golden hour in the birches',
    description: 'Late light, falling leaves and a jump line that keeps getting bigger. Tabletops turn into doubles as the hollow steepens towards the lake.',
    difficulty: 2,
    seed: 2203,
    hill: { slopeTop: 0.24, slopeBottom: 0.12, slopeNoise: 0.25, descentLength: 820, undAmp: 24, undScale: 300, bowl: 2.8, mountainAmp: 480, mountainScale: 1300, baseAltitude: 310, lakeDepth: 5 },
    terrain: { ...baseTerrain, midAmp: 6, cragAmount: 0.2 },
    style: { difficulty: 2, treadHalfWidth: 1.3, mix: { flow: 3.4, jumps: 3.6, tech: 0.8, chute: 0.3, switchbacks: 0.8, traverse: 0.8 }, jumpSize: 1.0, roughness: 0.45, tread: Surface.Dirt, maxLength: 1900 },
    env: {
      ...alpineEnv,
      biome: 'autumn',
      sunElevation: 13,
      sunAzimuth: 236,
      sunColor: 0xffc27a,
      sunIntensity: 3.6,
      skyZenith: 0x3a62b8,
      skyHorizon: 0xf2c79a,
      skyGlow: 0xffb36b,
      ambient: 0xb8a6c8,
      ambientIntensity: 0.85,
      fogColor: 0xf0c9a2,
      fogDensity: 0.00055,
      fogHeight: 330,
      cloudCover: 0.42,
      cloudColor: 0xffe2c4,
      wind: 0.45,
      exposure: 1.0,
      saturation: 1.12,
      contrast: 1.06,
      tint: 0xfff3e6,
      treeLine: 900,
      snowLine: 2000,
      grass: 0x7d8438,
      grassDry: 0xb08a3c,
      forestFloor: 0x7a5527,
      dirt: 0x86603e,
      dirtDark: 0x573c26,
      rock: 0x86827c,
      rockDark: 0x57524e,
      trees: [
        { species: 'birch', weight: 0.5 },
        { species: 'maple', weight: 0.32 },
        { species: 'spruce', weight: 0.18 },
      ],
      treeDensity: 390,
      forestCover: 0.8,
      undergrowth: 0.7,
      flowers: 0.15,
      leaves: 1,
      motes: 0.8,
    },
    grip: 1,
    natural: { grip: 0.72, rolling: 0.07, drag: 9 },
    unlock: 0,
    mood: 'warm',
  },
  {
    id: 'cinder',
    name: 'Cinder Mesa',
    region: 'Red Ledge Desert',
    tagline: 'Slickrock, ledges and big sky',
    description: 'Sun-baked sandstone with ledge drops, rock gardens and fast open traverses. Grip is superb on the rock and vanishes the moment you find the sand.',
    difficulty: 3,
    seed: 3301,
    hill: { slopeTop: 0.3, slopeBottom: 0.13, slopeNoise: 0.35, descentLength: 800, undAmp: 30, undScale: 280, bowl: 1.4, mountainAmp: 380, mountainScale: 1100, baseAltitude: 1250, lakeDepth: 0 },
    terrain: { midAmp: 7, midScale: 120, smallAmp: 0.2, cragAmp: 9, cragAmount: 0.42, terraceStep: 7, terraceStrength: 0.8 },
    style: { difficulty: 3, treadHalfWidth: 1.25, mix: { flow: 2.2, jumps: 2.4, tech: 3.2, chute: 1, switchbacks: 1, traverse: 1 }, jumpSize: 1.05, roughness: 0.75, tread: Surface.Dirt, maxLength: 1900 },
    env: {
      ...alpineEnv,
      biome: 'desert',
      sunElevation: 52,
      sunAzimuth: 152,
      sunColor: 0xfff4e0,
      sunIntensity: 3.9,
      skyZenith: 0x2a65c8,
      skyHorizon: 0xd6dfe6,
      skyGlow: 0xffe9c8,
      ambient: 0xd9c7b0,
      ambientIntensity: 1.05,
      fogColor: 0xe2cdb6,
      fogDensity: 0.00022,
      fogHeight: 700,
      cloudCover: 0.14,
      wind: 0.5,
      exposure: 0.96,
      saturation: 1.1,
      contrast: 1.08,
      tint: 0xfff6ea,
      treeLine: 5000,
      snowLine: 6000,
      grass: 0x8f8b4e,
      grassDry: 0xb59c5f,
      forestFloor: 0xb56a3d,
      dirt: 0xc1683a,
      dirtDark: 0x8e4526,
      rock: 0xc96f43,
      rockDark: 0x8a4429,
      sand: 0xdca471,
      trees: [
        { species: 'juniper', weight: 0.55 },
        { species: 'cactus', weight: 0.3 },
        { species: 'deadwood', weight: 0.15 },
      ],
      treeDensity: 70,
      forestCover: 0.5,
      undergrowth: 0.4,
      flowers: 0.1,
      rockAmount: 1,
      leaves: 0,
      motes: 0.25,
    },
    grip: 1.03,
    natural: { grip: 0.7, rolling: 0.065, drag: 7 },
    unlock: 600,
    mood: 'dusty',
  },
  {
    id: 'mossback',
    name: 'Mossback Gully',
    region: 'Tidewood Rainforest',
    tagline: 'Rain, roots and deep mud',
    description: 'A steep, dark gully in the pouring rain. Everything is slick, puddles hide the ruts and the fog eats the next corner. Brake early, commit late.',
    difficulty: 4,
    seed: 4409,
    hill: { slopeTop: 0.33, slopeBottom: 0.15, slopeNoise: 0.3, descentLength: 760, undAmp: 26, undScale: 250, bowl: 3.6, mountainAmp: 520, mountainScale: 1200, baseAltitude: 140, lakeDepth: 5 },
    terrain: { ...baseTerrain, midAmp: 7, midScale: 95, smallAmp: 0.28, cragAmount: 0.3 },
    style: { difficulty: 4, treadHalfWidth: 1.2, mix: { flow: 2.2, jumps: 2, tech: 3, chute: 1.6, switchbacks: 1.6, traverse: 0.6 }, jumpSize: 1.05, roughness: 0.8, tread: Surface.Mud, maxLength: 2000 },
    env: {
      ...alpineEnv,
      biome: 'rainforest',
      sunElevation: 38,
      sunAzimuth: 95,
      sunColor: 0xcfd8dc,
      sunIntensity: 1.25,
      skyZenith: 0x6f7f8c,
      skyHorizon: 0xaab6bd,
      skyGlow: 0xc4ccd0,
      ambient: 0xa9bcc4,
      ambientIntensity: 1.35,
      fogColor: 0x9fb0b4,
      fogDensity: 0.0042,
      fogHeight: 260,
      cloudCover: 0.97,
      cloudColor: 0xa9b3b8,
      wind: 0.65,
      rain: 0.85,
      wetness: 0.95,
      exposure: 1.08,
      saturation: 1.02,
      contrast: 1.03,
      tint: 0xeef6f4,
      treeLine: 900,
      snowLine: 2000,
      grass: 0x3f7d33,
      grassDry: 0x5a7d2f,
      forestFloor: 0x34361f,
      dirt: 0x5b4632,
      dirtDark: 0x35281c,
      rock: 0x5f6661,
      rockDark: 0x383d3a,
      trees: [
        { species: 'cedar', weight: 0.55 },
        { species: 'spruce', weight: 0.25 },
        { species: 'maple', weight: 0.12 },
        { species: 'deadwood', weight: 0.08 },
      ],
      treeDensity: 520,
      forestCover: 0.92,
      undergrowth: 1,
      flowers: 0.05,
      rockAmount: 0.6,
      leaves: 0.2,
      motes: 0,
    },
    grip: 0.86,
    natural: { grip: 0.6, rolling: 0.08, drag: 11 },
    unlock: 1800,
    mood: 'moody',
  },
  {
    id: 'frostline',
    name: 'Frostline',
    region: 'Kestrel Summit',
    tagline: 'Blue hour above the tree line',
    description: 'Start on wind-packed snow at dusk and plunge down the summit face. The steepest chutes and the biggest gaps in the game, with alpenglow on every ridge.',
    difficulty: 5,
    seed: 5521,
    hill: { slopeTop: 0.38, slopeBottom: 0.16, slopeNoise: 0.3, descentLength: 860, undAmp: 30, undScale: 320, bowl: 1.2, mountainAmp: 760, mountainScale: 1600, baseAltitude: 1480, lakeDepth: 0 },
    terrain: { midAmp: 6, midScale: 130, smallAmp: 0.16, cragAmp: 10, cragAmount: 0.36, terraceStep: 0, terraceStrength: 0 },
    style: { difficulty: 5, treadHalfWidth: 1.3, mix: { flow: 2.2, jumps: 3.4, tech: 2, chute: 2.2, switchbacks: 1, traverse: 0.6 }, jumpSize: 1.25, roughness: 0.7, tread: Surface.Snow, maxLength: 2200 },
    env: {
      ...alpineEnv,
      biome: 'snow',
      sunElevation: 5.5,
      sunAzimuth: 248,
      sunColor: 0xff9e6b,
      sunIntensity: 2.6,
      skyZenith: 0x1f3f8f,
      skyHorizon: 0xf2a890,
      skyGlow: 0xff8c5a,
      ambient: 0x7f9ee0,
      ambientIntensity: 1.25,
      fogColor: 0xb8b6d6,
      fogDensity: 0.00042,
      fogHeight: 420,
      cloudCover: 0.36,
      cloudColor: 0xffc9b0,
      wind: 0.75,
      snowfall: 0.35,
      wetness: 0,
      exposure: 1.02,
      saturation: 1.06,
      contrast: 1.05,
      tint: 0xf2f4ff,
      treeLine: 1640,
      snowLine: 1380,
      grass: 0x73805a,
      grassDry: 0x8c8a66,
      forestFloor: 0x55503c,
      dirt: 0x6e5b4a,
      dirtDark: 0x4a3c30,
      rock: 0x70747e,
      rockDark: 0x444851,
      trees: [
        { species: 'fir_snow', weight: 0.85 },
        { species: 'deadwood', weight: 0.15 },
      ],
      treeDensity: 260,
      forestCover: 0.55,
      undergrowth: 0.2,
      flowers: 0,
      rockAmount: 0.8,
      leaves: 0,
      motes: 0.2,
    },
    grip: 0.95,
    natural: { grip: 0.6, rolling: 0.075, drag: 12 },
    unlock: 4200,
    mood: 'icy',
  },
  {
    id: 'midnight',
    name: 'Midnight Loam',
    region: 'Halden Range',
    tagline: 'Headlamp, fireflies and a full moon',
    description: 'The pines again, but after dark. Your light cuts a tunnel through the trunks while fireflies drift over the trail. Trust the beam and keep it pinned.',
    difficulty: 3,
    seed: 6607,
    hill: { slopeTop: 0.24, slopeBottom: 0.12, slopeNoise: 0.24, descentLength: 800, undAmp: 22, undScale: 320, bowl: 2.4, mountainAmp: 600, mountainScale: 1500, baseAltitude: 420, lakeDepth: 4.5 },
    terrain: { ...baseTerrain },
    style: { difficulty: 3, treadHalfWidth: 1.35, mix: { flow: 4, jumps: 3, tech: 1.2, chute: 0.5, switchbacks: 0.8, traverse: 0.8 }, jumpSize: 1.0, roughness: 0.5, tread: Surface.Dirt, maxLength: 1900 },
    env: {
      ...alpineEnv,
      biome: 'night',
      sunElevation: 42,
      sunAzimuth: 205,
      sunColor: 0xa9c4ff,
      sunIntensity: 0.55,
      skyZenith: 0x050b1e,
      skyHorizon: 0x1a2c52,
      skyGlow: 0x4a6aa8,
      ambient: 0x4a6aa8,
      ambientIntensity: 0.55,
      fogColor: 0x101c36,
      fogDensity: 0.0016,
      fogHeight: 300,
      cloudCover: 0.22,
      cloudColor: 0x53658c,
      wind: 0.25,
      exposure: 1.1,
      saturation: 0.95,
      contrast: 1.08,
      tint: 0xe6efff,
      night: true,
      flowers: 0.2,
      leaves: 0,
      motes: 1,
    },
    grip: 1,
    natural: { grip: 0.74, rolling: 0.07, drag: 9 },
    unlock: 2800,
    mood: 'nocturne',
  },
];

export function levelById(id: string): LevelDef {
  return LEVELS.find((l) => l.id === id) ?? LEVELS[0];
}

/** A fresh trail every day: biome, hill and style are derived from the date. */
export function dailyLevel(dateKey: string): LevelDef {
  const h = hashString('loamline-daily-' + dateKey);
  const base = LEVELS[h % LEVELS.length];
  const d = 2 + ((h >>> 8) % 3);
  const mixes = [
    { flow: 4, jumps: 3, tech: 1, chute: 0.6, switchbacks: 0.8, traverse: 0.8 },
    { flow: 2, jumps: 4.5, tech: 1, chute: 0.8, switchbacks: 0.6, traverse: 0.6 },
    { flow: 2, jumps: 2, tech: 3.4, chute: 1.6, switchbacks: 1.4, traverse: 0.6 },
  ];
  return {
    ...base,
    id: 'daily-' + dateKey,
    name: 'Daily Line',
    tagline: `${base.region} · ${dateKey}`,
    description: 'A brand new hand-me-down from the trail gnomes, rebuilt every day. Same trail for everyone, one day only.',
    difficulty: d,
    seed: (h % 90000) + 10007,
    hill: { ...base.hill, slopeTop: base.hill.slopeTop * (0.9 + ((h >>> 12) % 30) / 100), undScale: base.hill.undScale * (0.85 + ((h >>> 17) % 30) / 100) },
    style: { ...base.style, difficulty: d, mix: mixes[(h >>> 4) % mixes.length], jumpSize: 0.9 + ((h >>> 20) % 40) / 100 },
    unlock: 0,
  };
}
