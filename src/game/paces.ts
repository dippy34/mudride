// Pace rider times (seconds) for the built-in trails, used by the menu before a trail has been
// loaded on this device. The authoritative value is measured again every time a trail loads.
// Regenerate with: npx tsx tools/paces.ts
export const PACE_TABLE: Record<string, number> = {
  pinecrest: 92.4,
  amber: 149.1,
  cinder: 102.4,
  mossback: 152.6,
  frostline: 137.6,
  midnight: 106.4,
};
