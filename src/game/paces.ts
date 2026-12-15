// Pace rider times (seconds) for the built-in trails, used by the menu before a trail has been
// loaded on this device. The authoritative value is measured again every time a trail loads.
// Regenerate with: npx tsx tools/paces.ts
export const PACE_TABLE: Record<string, number> = {
  pinecrest: 92.7,
  amber: 150.3,
  cinder: 103.4,
  mossback: 154.1,
  frostline: 139.4,
  midnight: 107.2,
};
