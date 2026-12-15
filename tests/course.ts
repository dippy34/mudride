import type { CourseDef } from '../src/world/course';

export const testCourse: CourseDef = {
  id: 'test', name: 'Test', subtitle: '', description: '', difficulty: 'easy', kind: 'freeride', biome: 'alpine', weather: 'clear', seed: 3,
  bounds: [-60, -40, 60, 400],
  terrain: (x, z) => -z * 0.04,
  trails: [{
    id: 'main', points: [[0, -20], [0, 50], [0, 150], [0, 250], [0, 380]], width: 4,
    features: [
      { type: 'rollers', at: 40, count: 3, height: 0.6, spacing: 5 },
      { type: 'jump', at: 90, height: 1.4, lip: 28, speed: 30, name: 'j1' },
      { type: 'jump', at: 150, height: 1.8, lip: 30, speed: 34, name: 'j2', table: true },
      { type: 'drop', at: 220, height: 1.6, name: 'drop1' },
    ],
  }],
  spawn: { trail: 'main', s: 4 },
};

