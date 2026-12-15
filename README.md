# MudRide

A 3D mountain-bike game that runs in the browser. It is written from scratch in TypeScript with
[three.js](https://threejs.org/). There are no image, model or sound files: terrain, textures,
trees, the bike, the rider, the sound effects and the music are all generated in code when the
game loads.

The gameplay takes after browser MTB games such as MudRider World: a helmet-cam view, timed runs,
tasks on every course, tricks off jumps, and stars that unlock more courses. All code, courses,
names and art here are original.

## Running it

```bash
npm install
npm run dev        # http://localhost:5173
npm run build      # static build in dist/ (relative paths, works from any folder or host)
npm run preview    # serve the build
npm run build:artifact  # smaller build in dist-artifact/ that loads three.js, postprocessing,
                        # n8ao and the fonts from public CDNs instead of bundling them
```

It needs a browser with WebGL 2. A desktop GPU is recommended for High/Ultra. The game starts on
High (Medium on phones) and you can change it in Settings.

## Controls

| Action | Keyboard | Gamepad |
| --- | --- | --- |
| Pedal / brake | W / S | RT / LT |
| Steer | A / D | Left stick |
| Pop, bunny hop, perfect pop at a lip | Hold and release Space | A |
| Manual / stoppie (on the ground) | ↓ / ↑ | Right stick down / up |
| Backflip / frontflip (in the air) | ↓ / ↑ | Right stick down / up |
| Spin left / right (in the air) | ← / → | Right stick left / right |
| Whip (in the air) | A / D | Left stick |
| No-hander / superman (in the air) | Hold W / hold S | Left stick up / down |
| Barspin (in the air) | Tap W | Flick the left stick up |
| Reset to the trail (+3 s in races) | R | Y |
| Change camera | C | RB |
| Photo mode | P | B |
| Map / hide HUD / pause | M / H / Esc | Back / – / Start |

Keys that are held at take-off have to be pressed again in the air before they count. This stops
a held pedal key from turning into an accidental no-hander. Touch controls appear on phones and
tablets. Steering assist (off, weak or strong) is under Settings.

## What's in it

**Courses.** There are nine courses. Each task you complete earns a star, and stars unlock the
later courses.

| Course | Type | Setting |
| --- | --- | --- |
| Skills Meadow | Tutorial | Meadow. Lessons on pedalling, pumping, popping, manuals, bunny hops, drops, air tricks and combos |
| Pinewood Flow | Race | Alpine forest flow trail with tables, doubles, rollers, berms and a step-down |
| Sundown Dirt Yard | Free-ride | Jump park with three lines (main, flow, pro) and a foam-pit kicker |
| Red Rock Canyon | Race | Desert wash between terraced canyon walls |
| Timber Coast | Race | Rainforest with boardwalks, down to a beach finish |
| Harbour Yard | Free-ride | Container port with a container gap, a dock gap and a funbox |
| Glacier Run | Race | Groomed high-alpine snow |
| Highland Ridge | Race | Exposed ridge line above lochs |
| Nightfall Descent | Race (expert) | Steep, rooty old-growth forest at dusk |

Each course has a default weather and a list of alternatives: clear, morning mist, golden hour,
overcast, rain, fog, dusk, night and snowfall.

**Bikes.** There are five, each with its own geometry, suspension, grip and trick feel: Ridgeline 150
(trail), Apex Enduro, Pocket Rocket DJ, Gravity DH and Tundra Fat (made for snow and sand). Coins
from rides buy the others in the garage.

**Riding.** The physics runs at a fixed 240 Hz. It models suspension, grip that depends on the
surface (dirt, grass, rock, snow, sand, mud, wood, metal, concrete), rider weight shift and
pumping, manuals, stoppies, pop timing, flips, spins, whips, barspins, no-handers, supermans,
sweet-spot landings and crashes.

**Graphics.**
- Terrain is displaced on the GPU with level of detail. Its splat materials are drawn by shaders
  at load time and blended by height.
- Forests, shrubs and rocks are instanced. Grass is dense and moves in the wind.
- The sky has sun, moon, clouds and stars. There is height fog, water, tyre tracks, and dust,
  mud and snow particles, plus rain and snowfall.
- Post-processing: N8AO ambient occlusion, bloom, depth of field, speed blur, tone mapping, colour
  grade, vignette and SMAA.
- Quality presets: Low, Medium, High, Ultra.

**Game.**
- Races have checkpoints, medals and a ghost of your best run. Free-ride sessions are scored.
- Tasks and stars, coins to collect, five cameras (chase, far chase, side, helmet, chest) and a
  photo mode.
- Keyboard, gamepad and touch input. The audio and the music are synthesised in code.

## Project layout

```
src/
  bike/      bike physics and bike specs
  world/     course building: heightfield, trails and features (jumps, drops, rollers, berms, wood), colliders
  courses/   course definitions
  render/    sky, terrain, vegetation, structures, water, particles, post-processing, bike and rider models
  game/      ride session, camera rig, trick scoring, ghosts, progress
  ui/        menus, HUD, course art
  audio/     sound effects and music synthesis
tests/       headless tests that run the real physics and course code in Node
```

## Tests

```bash
npm test                  # physics checks plus an autopilot that rides every course start to finish
npm run test:structures   # checks that the Harbour Yard gaps and ramps can be ridden
npm run typecheck
```

The autopilot (`tests/autoride.ts`) pedals, pops jumps and steers along the trail at race pace. It
fails on any crash, stuck bike or missed finish. `node tests/run.mjs autoride <course> --dump`
prints what happens at each jump.

## Deploying

`.github/workflows/pages.yml` tests, builds and deploys `dist/` to GitHub Pages on every push to
`main`. To turn it on, open the repository's Settings → Pages and set **Source** to
**GitHub Actions**.

## Known limitations

- Medal times and jump speeds were tuned with the autopilot and by checking each jump's
  trajectory. Hand playtesting will probably show that some jumps need adjusting.
- Most of the visual checks were done in a headless software renderer, so the frame rate on real
  hardware hasn't been measured. If a machine struggles, drop to Medium or Low.
- Audio is synthesised, so it sounds stylised rather than recorded.
