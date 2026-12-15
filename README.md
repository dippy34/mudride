# MUDRIDE

A downhill physics rider for the browser. Deformable mud, real suspension, ten
hand-built trails, and a bike that will throw you off if you ask it to.

Everything here is original work: the code, the physics, and all of the art,
which is generated procedurally at runtime from primitives and shaders. There
are no image, audio or font assets — the lens-dirt texture is drawn into a
canvas on startup, and every sound is synthesised in WebAudio.

**Zero dependencies.** No build step, no package install, no framework. Open it
and it runs.

---

## Running it

```bash
npm run dev          # or: python3 -m http.server 8111
# then open http://localhost:8111/
```

A server is needed only because the game is written as ES modules. To get a
single file you can open straight off disk or drop on any host:

```bash
npm run build        # -> dist/mudride.html  (~355 KB, self-contained)
```

Requires WebGL2 — any browser from the last five years.

## Controls

| | |
|---|---|
| `W` / `↑` | Throttle. Feather it in mud; wheelspin digs you in. |
| `S` / `↓` | Brake. Hold with no throttle to reverse out of a hole. |
| `A` / `D` | Shift your weight. Loads the suspension on the ground, rotates the bike in the air. |
| `Space` | Preload the suspension, release for a bunny hop off the lip. |
| `R` | Respawn at the last checkpoint. |
| `V` | Camera. `F` photo mode. `Esc` pause. |

Gamepad: triggers for throttle and brake, left stick for weight, `A` to preload.
Touch controls appear on coarse-pointer devices.

---

## What is in here

### Simulation

The bike is a rigid chassis with two massless spring-damper wheels raycast
against a 1-D heightfield, integrated at four substeps a frame. Longitudinal
tyre force comes from a Pacejka-style magic formula, so grip peaks just past 15%
slip and then falls away: wheelspin is readable and recoverable instead of
binary. Progressive bump stops, a torque curve with a soft limiter, five
simulated gears, buoyancy and drag in water, and a Verlet ragdoll for crashes.

The ground deforms. Every sample carries a base height, a deformation offset, a
mud depth, a wetness and a material. Tyres carve ruts and push the displaced
material into berms at the edges; ruts relax over time, and they bite on the
next lap. Grip, rolling resistance, spray and shading all read from that state.

Ten materials, each with its own grip, roll, deformability and bounce:
dirt, mud, rock, grass, snow, wood, metal, sand, ice, asphalt.

Measured, on the starter bike (`npm run check` prints this):

| surface | top speed | 0–60 km/h |
|---|---|---|
| dirt | 98 km/h | 4.3 s |
| rock | 99 km/h | 4.3 s |
| soft mud | 90 km/h | 8.1 s |
| snow | 97 km/h | 6.3 s |
| deep mud | 61 km/h | 25 s |

Deep mud is meant to be a slog.

### Rendering

A custom WebGL2 renderer, HDR throughout, drawing into float framebuffers and
resolving with ACES at the end.

- **Sky** — a single full-screen pass doing a Rayleigh/Mie-style scattering
  approximation with a sun disc, two cloud decks with cheap self-shadowing,
  stars and a milky band, a moon, aurora, and five parallax ridge bands with
  aerial perspective and snow caps.
- **Terrain** — rebuilt per frame as one triangle strip at roughly a sample per
  three screen pixels. The fragment shader does per-material colour with
  voronoi stones, strata, cracks, lichen, planks, rust and ripples; an
  alpha-tested grass or snow fringe above the surface line; rut darkening and
  wetting; a topsoil crust band; sub-surface strata with roots; bump-perturbed
  lighting with hemisphere ambient, wet specular, a rim light at the lip, a
  contact shadow and depth AO. The cut below the trail keeps a sky-lit floor
  rather than falling to black, so the strata and the vertical erosion
  channels down a tall face still read. The bike's headlight is a real light
  here: a soft cone with distance falloff that runs mostly through the albedo,
  plus a small term that does not, so it shows on dark wet ground as well as
  on snow.
- **Water** — the scene is copied to a half-res buffer and sampled back for
  screen-space reflection and refraction, with fresnel, depth tint, sun
  glitter, a surface line and shoreline foam.
  The palettes are deliberately over-saturated at source: they feed a filmic
  tonemap that pulls everything toward mid grey, and values authored to look
  right on screen come out of it as a flat wash.
- **Post** — bright pass, a 13-tap downsample chain, tent-filter upsample bloom,
  radial-scatter god rays whose contributions fall off with distance from the
  projected sun, so shafts form around the sun and an emissive checkpoint flag
  does not smear a beam across the frame, then a composite pass with
  ACES tonemapping, radial motion blur, chromatic aberration, lens dirt, screen
  rain and droplets, speed lines, a lift/gain/contrast/saturation grade,
  vignette, grain and scanlines.
- **Particles** — one instanced draw per blend mode from a struct-of-arrays
  pool, up to six thousand live, shape chosen in the fragment shader, with
  terrain collision, wind and material-dependent spawning.

The bike and rider are drawn from primitives by an immediate-mode tessellator
with a material id per vertex — knobbly tread that rotates with wheel spin,
sixteen spokes, a chain whose links scroll and glint, cylinder fins, a
two-bone IK rider whose hands stay on the bars and feet on the pegs while the
torso reads the bike's state.

### The game

Ten trails across ten biomes, each with its own time of day, weather, palette,
parallax layers and ambient particles. Three checkpoints and three objectives
each, nineteen tricks with a combo multiplier, medals, coins, six bikes, four
upgrade lines, ten paint schemes and a rider kit editor. Your best run is
recorded at 20 Hz and plays back as a ghost.

Behind the menus a hands-off rider plays whichever trail you last unlocked, so
the title screen is the real game rather than a backdrop. The garage frames
that same scene: the bike is parked on the flattest ground the trail has and
the camera zooms in on it, so what you are looking at while you spend coins is
the machine itself, not a picture of one.

Quality defaults to high, but a frame-time governor watches a median over a
120-frame window and steps the setting down if the machine cannot hold a
playable rate. It never steps back up on its own, since a machine sitting on
the boundary would oscillate, and choosing a quality by hand locks it out.
On a touch device the thumb pads land where the speedo and the style box
live on desktop, so the readouts move to the edges and the dial drops to the
bottom middle between the pads.

---

## Tools

```bash
npm run check        # everything that does not need a GPU
npm run build        # single-file bundle
node tools/calibrate.mjs [--write]   # medal times
```

`tools/check.mjs` imports the real modules and exercises them: the module graph,
the data tables, trail generation (looking for non-finite heights), a flat-ground
acceleration test per material, a 45-second run down every trail on every bike
watching for divergence, the medal times against their model, and every gap on
every trail for clearability — including that each checkpoint respawns somewhere
firm, level and out of a hole.

`tools/calibrate.mjs` drives the trails with the same hands-off rider that runs
behind the menus (`src/game/autorider.js`) and reports its times. The medals
themselves come from a model — trail length over a target average speed that
falls with difficulty and with how soft the ground is — because the rider is a
weak proxy for a person: a one-frame lookahead and no memory, so it bins gaps a
player would learn in two tries. Its times are printed alongside as a sanity
check, and it does get down four of the ten.

## Layout

```
index.html              entry
src/main.js             boot, loop, shell keys
src/core/   657 lines   math, input, save, procedural audio
src/sim/   1122 lines   rigid bodies, deformable terrain, the bike
src/gfx/   3583 lines   renderer, sky, terrain, water, post, particles, art
src/game/  2935 lines   state machine, trail generator, tricks, UI, auto rider
src/data/   505 lines   biomes and trails
tools/      455 lines   build, check, calibrate, dev server
```

## Licence

MIT.
