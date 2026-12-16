# LOAMLINE

An original 3D freeride mountain bike game that runs in the browser. Roll in, squeeze the bike into
the take-off, pop off the lip, and bring it down clean on the landing. Then do it again with a whip.

![A rider on a forest trail heading for a timber kicker](docs/pinecrest-flow.jpg)

![Riding through autumn birches at golden hour](docs/amber-hollow.jpg)

LOAMLINE is its own game: its own trails, bikes, rider, look, text and sound. It shares a genre and
its control conventions with other freeride bike games, and nothing else.

Everything is generated in code: the mountains, the trails, the trees, the bike and rider, the
textures and all of the sound. There are no asset files to download.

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
- **Built features.** Tables, gaps and drops with timber take-offs, a painted lip, flags on the
  take-off and green flags on the landing, and a sign before each one that says what it is and how
  big. A callout in the HUD counts you in.
- **A jump you have to time.** Hold the jump button to load the bike on the way up the face and let
  go on the lip. Every landing is graded (dialled, clean, heavy, cased), and the grade decides how
  much speed you keep. Each feature on a trail keeps its own mark, and the results screen shows them
  all.
- **Weight shifting.** Back lifts the front wheel into a manual, forward lifts the rear, and a push
  forward down the back of a roller pumps speed out of it. In the air the same inputs pitch and
  spin the bike.
- **Tricks.** Whips, spins, backflips and frontflips, no-hander, bar spin, superman, tailwhip and
  no-footer. Tricks only bank on a clean landing, and clean landings in a row build a flow
  multiplier.
- **Two ways to ride.** Race the clock against a pace rider for bronze, silver, gold and platinum,
  or free ride with no timer.
- **Six bikes.** From the Sprig 120 hardtail to the Anvil DH and the Halo Proto. They differ in
  suspension travel, weight, geometry and how fast they spin. Tokens earned on the hill buy them.
- **Six views.** Behind, behind left, behind right, side on, helmet and bar camera.
- **Ghosts and replays.** Your best run is saved as a ghost to chase. Every run can be watched back
  from trackside cameras.
- **Keyboard, gamepad and touch.**

## Controls

| Action | Keyboard | Gamepad | Touch |
| --- | --- | --- | --- |
| Pedal | `W` | RT | Left pad up (by default the bike pedals by itself) |
| Brake (keep holding at a stop to roll back) | `S` | LT | Left pad down |
| Steer | `A` `D` | Left stick | Left pad |
| Load the bike, let go on the lip to pop | `Space` | A | JUMP |
| Weight back: front wheel up | `↓` | Right stick | Right pad |
| Weight forward: rear wheel up, pump | `↑` | Right stick | Right pad |
| Air: tip the nose up or down, flips | `↓` `↑` | Right stick | Right pad |
| Air: spin left or right | `←` `→` | Right stick | Right pad |
| Air: whip | `A` `D` | Left stick | Left pad |
| Air: hands off (a quick tap spins the bars) | `W` | Left stick up | Left pad up |
| Air: stretch out behind the bike | `S` | Left stick down | Left pad down |
| Air: tailwhip, feet off | `3` `4` | X, B | |
| Back to just before the last feature (adds 3 s) | `R` | Y | RESET |
| Restart the run | `T` | Back / View | |
| Change the view | `C` | RB | |
| Pause | `Esc` or `P` | Start / Menu | Pause |
| Hide the HUD | `H` | | |
| Mute | `M` | | |

An input you are already holding when the wheels leave the ground does nothing until you press it
again, so steering into a take-off does not turn into a whip by accident.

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
person with a keyboard can. It models a rider with a reaction delay who can only tap and hold keys,
at several temperaments, and reports how often they crash and what medal they earn.
`tools/feelcheck.ts` prints the handling in numbers (how far a short tap moves the bike, how long it
takes to get up to speed, braking distance, how hard a held key corners) so that a change to the
physics can be compared with the one before it.

Useful URL parameters while developing: `level=<id>`, `mode=freeride`, `bike=<id>`, `q=<quality>`,
`bot=1` (the autopilot rides), `ff=<seconds>` (skip ahead), `speed=<n>` (time multiplier),
`screen=<name>` (open a menu screen), `cam=<view>` (chase, right, left, side, first, bar),
`noscale=1` (fixed render scale).

## Honest status

- It has only ever been run in headless Chromium with software rendering, at around one frame per
  second, and judged from still frames. Nobody has played it on a real GPU, so real frame rates,
  and how it feels in the hands, are untested. The handling was tuned against numbers and simulated
  riders, not against a person holding a keyboard.
- What was checked in the real page: the menus by keyboard and by touch at phone size, that each
  riding key does what the help screen says (pedal, brake, steer, load and pop, reset, views,
  pause), an autopilot run through to the results screen and its replay, and stills of every trail
  and every kind of feature.
- The sound has never been listened to. `tools/audiocheck.cjs` measures it (loudness per scene,
  peaks, clipping, tonal balance) and the mix was balanced against those numbers, but nobody has
  judged whether it sounds good.
- Difficulty, medal times and jump sizes are tuned against the autopilot and the simulated riders
  above, not against people. In that simulation a careful rider gets down every trail with a few
  crashes at most, and one who never touches the jump button still finishes. A rider who never
  brakes crashes several times a run on Cinder Mesa, Mossback Gully and Frostline, and Frostline's
  gaps are hard on anyone who arrives slow.
- Gamepad input is implemented but has not been tried on a real pad. Touch was tried only with
  synthetic touches in a phone-sized window.
