# LOAMLINE

An original 3D downhill mountain bike game that runs in the browser. Drop into a trail, rail the
berms, send the jumps, throw tricks and race the clock for medals.

![A rider leaning through a berm in a pine forest](docs/pinecrest-flow.jpg)

![Riding through autumn birches at golden hour](docs/amber-hollow.jpg)

Everything is generated in code: the mountains, the trails, the trees, the bike and rider, the
textures and all of the sound. There are no asset files to download, and the whole game builds to
about 250 KB gzipped.

## Play it

```sh
npm install
npm run dev          # http://localhost:5173
```

```sh
npm run build        # production build in dist/
npm run build:single # one self-contained file: dist-single/index.html
npm run preview      # serve the production build
```

It needs a browser with WebGL 2. Building it needs Node 22 (or 20.19 and up).

## What is in the game

- **Six trails and a daily one.** Pinecrest Flow (pine forest), Amber Hollow (autumn birches),
  Cinder Mesa (desert slickrock), Mossback Gully (rainforest mud), Frostline (snow above the tree
  line) and Midnight Loam (night, with a bar lamp). The Daily Line is rebuilt from the date, so it
  is the same trail for everyone on a given day.
- **Two ways to ride.** Race the clock against a pace rider for bronze, silver, gold and platinum,
  or free ride with no timer.
- **Six bikes.** From the Sprig 120 hardtail to the Anvil DH and the Halo Proto. They differ in
  suspension travel, weight, geometry and how fast they spin. Tokens earned on the hill buy them.
- **Physics you can feel.** Suspension with separate front and rear travel, tyre grip that depends
  on the surface (dirt, rock, wood, mud, snow, sand), berms that hold more speed than flat corners,
  hops, manuals, crashes with a ragdoll and a respawn.
- **Tricks.** Whips, spins, backflips and frontflips, five grab tricks (no-hander, superman,
  no-footer, tailwhip, barspin), manuals and nose presses. Tricks only bank on a clean landing, and
  clean landings in a row build a flow multiplier.
- **Ghosts and replays.** Your best run is saved as a ghost to chase. Every run can be watched back
  from trackside cameras.
- **Help for keyboards.** Steering is smoothed so a tap is a nudge and a hold is a full turn. A
  steering assist (Off, Normal, Strong) helps hold the line. A BRAKE cue flashes when you are
  carrying too much speed for the corner or landing ahead. Both live in Settings.
- **Keyboard, gamepad and touch.** Touch has on-screen buttons and pedals for you.

## Controls

| Action | Keyboard | Gamepad |
| --- | --- | --- |
| Pedal / brake | `W` `S` or `↑` `↓` | RT / LT |
| Steer (whip in the air) | `A` `D` or `←` `→` | Left stick |
| Crouch, release to hop | `Space` | A |
| Lean back: manual, backflip | `Shift` or `K` | Left stick |
| Lean forward: frontflip | `F` or `I` | Left stick |
| Spin left / right | `Q` `E` | LB / RB |
| Tricks (hold in the air) | `1` to `5` | X, Y, B, D-pad up, D-pad down |
| Back on the trail | `R` | Back / View |
| Restart the run | `T` | |
| Camera | `C` | |
| Pause | `Esc` or `P` | Start / Menu |
| Hide the HUD | `H` | |
| Mute | `M` | |

Progress (tokens, medals, ghosts, settings) is saved in the browser's local storage.

## How it is put together

```
src/core     maths, noise, seeded random numbers
src/sim      the deterministic simulation: hill, trail generator, terrain, scatter, bike physics,
             tricks, session rules, the autopilot. No rendering, runs in Node.
src/render   three.js rendering: HDR pipeline, sky, terrain, forest, grass, water, particles,
             bike and rider model
src/game     the game loop, input, cameras, replays and ghosts, ragdoll, save data
src/audio    all sound, synthesised with WebAudio
src/ui       menus, HUD and touch controls (plain DOM and CSS)
tools        developer tools, see below
```

The simulation runs at a fixed 120 Hz and the renderer interpolates between steps, so the physics
behave the same at any frame rate. Each trail is grown from a seed: a route is laid down the hill,
features (berms, tables, doubles, drops, rock gardens, chutes, switchbacks) are placed along it with
design speeds, and the terrain is carved to fit.

Rendering uses its own HDR pipeline (MSAA target, bloom, light shafts, filmic tone mapping), a sun
shadow map, instanced trees with impostors in the distance, and a render scale that adapts to hold
the frame rate. Graphics quality can be set to Auto, Low, Medium, High or Ultra.

## Developer tools

```sh
npm test                 # every trail: the autopilot must finish cleanly with no crashes
npm run sim -- amber     # one trail, with details (add --bike halo, --skill 0.9, --svg map.svg)
npm run typecheck

npx tsx tools/humancheck.ts            # simulated keyboard riders: crashes, medals, time off the tread
npx tsx tools/paces.ts                 # pace rider times, for src/game/paces.ts
node tools/audiocheck.cjs "mood=moody&rain=0.85"     # render the sound mix offline and print loudness, peaks and balance
node tools/shot.cjs "level=amber" out.png            # headless screenshot (needs Playwright)
node tools/play.cjs "level=amber" wait:state=intro key:Space sleep:3000 shot:out.png
```

`tools/humancheck.ts` exists because an autopilot finishing a trail says nothing about whether a
person with four arrow keys can. It models a rider with a reaction delay who can only tap and hold
keys, at several temperaments (careful, follows the brake cue, never brakes), and reports how often
they crash and what medal they earn. Steering, the assist, the brake cue, jump run-ins and corridor
widths were tuned against it.

Useful URL parameters while developing: `level=<id>`, `mode=freeride`, `bike=<id>`, `q=<quality>`,
`bot=1` (the autopilot rides), `ff=<seconds>` (skip ahead), `speed=<n>` (time multiplier),
`screen=<name>` (open a menu screen), `noscale=1` (fixed render scale).

## Honest status

- It has been run and screenshotted only in headless Chromium with software rendering, at one or
  two frames per second. It has not been played on a real GPU, so real-world frame rates, and how
  it feels in the hands, are untested.
- The sound has never been listened to. `tools/audiocheck.cjs` measures it (loudness per scene,
  peaks, clipping, tonal balance) and the mix was balanced against those numbers, but nobody has
  judged whether it sounds good.
- Difficulty and medal times are tuned against the simulated riders above, not against people.
  With the steering assist off, keyboard play takes real skill.
- For a rider who simply follows the brake cue, the bikes are closer to side-grades than upgrades.
  The fast bikes pay off when you carry more speed than the cue suggests.
- Gamepad and touch input are implemented but were only smoke-tested (layout and button wiring).
