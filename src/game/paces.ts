// Pace rider times (seconds) for the built-in trails, used by the menu before a trail has been
// loaded on this device. The authoritative value is measured again every time a trail loads.
// Regenerate with: npx tsx tools/paces.ts
export const PACE_TABLE: Record<string, number> = {
  pinecrest: 98.2,
  amber: 101.6,
  cinder: 102.6,
  mossback: 117.9,
  frostline: 96.8,
  midnight: 88.2,
};
