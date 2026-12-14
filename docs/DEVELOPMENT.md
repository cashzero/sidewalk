# Developer guide

Building, time scale, testing, performance and architecture. For what the project is and how to use it, see `README.md`. For the principles you must follow when developing, see `AGENTS.md`.

## Running and building

```bash
npm install
npm run dev        # http://localhost:5173
npm run build      # outputs dist/
```

URL parameters: `?scenario=active|greenfield|late` (starting scenario), `?crane=tied|climb|free` (tower crane type), `?observer=1` (start with the whole interface hidden, same as pressing `H`), `?q=low|medium|high` (image quality), `?hour=20` (fast-forward to the given time of day; ignored if it has already passed that day), `?speed=16`, `?notilt=1` (tilt-shift off), `?tv=1|0` (force TV mode on or off).

Every push to `master` builds the app and publishes it to GitHub Pages (`.github/workflows/pages.yml`): <https://cashzero.github.io/sidewalk/>. The app itself builds with Node 22.12 or later; the tool scripts and tests need Node 26.

**Time scale**: 1 simulation second = 15 game seconds (`TS = 4` simulation seconds per game minute). Physical movement such as walking, vehicles, hoists, cranes and buckets runs at real speed; work durations, curing, delivery times, wages and so on are counted in game time. At 1× a full game day takes about 96 minutes; with the default policy of fast-forwarding 8× outside working hours (06:30–21:30), about 65 minutes. Speeds are 1/4/16/32/64×. When a device cannot keep up, the interface shows the speed actually reached (`src/core/framePacer.ts`).

Headless verification (Node 26 runs TypeScript directly):

```bash
npm test                 # core regression tests (tools/test/*.test.ts; tools/test/run.ts runs 6 files at a time, longest first, about 27 minutes; the time per file is listed at the end)
npm test -- tools/test/haul.test.ts   # only the given files; TEST_CONCURRENCY changes how many run at once
npm run check            # type check + render logic + determinism + core tests
npm run simtest -- 240   # simulate 240 game hours and print progress, bottlenecks and events
npm run determinism      # same-seed determinism + consistency when continuing from a save
npm run commands         # quick smoke test of the sandbox actions
```

## Test structure

The tests do not only run the fixed starting scenario. They use composable scene generators (`tools/test/kit.ts`) to create different starting points, and check invariants at every step:

| File | What it covers |
|---|---|
| `lifecycle.test.ts` | 12 days from an empty site (excavation → raft → structure floor by floor → façade → finishes; B must be completed, C/D must finish excavation, A must reach backfill and structural floors). The other lifecycle scenarios each have their own file so that the runner can run them at the same time (`docs/PERFORMANCE.md` T3): `lifecycle-prepared.test.ts` (8 days of the active site) and `lifecycle-saveload.test.ts` (save/load during excavation and during structure, and 2 days of the late structural phase) |
| `commands.test.ts` | Every sandbox action must have an observable effect: renting each kind of machine, ending rentals, hiring and dismissing each trade (dismissed workers disappear only after walking off the site), storage pads, roads, work areas, manual orders, night work, hauling soil off site. Priorities (measured in work hours, two 72-hour runs) are in `commands-priority.test.ts` |
| `hoist-queue.test.ts` | The crowd returning from lunch waits on the construction hoist's landing platform in order, in staggered positions, without overlapping or jumping |
| `rebar.test.ts` | Every kind of rebar is assembled piece by piece, never scaled up; steel fixers move and climb ladders step by step with the progress, place a piece only once they are in position, do not overlap each other, and put the ladder away when done; save/load while on a ladder is consistent |
| `economy.test.ts` | Costs only: no action is refused because of money, spending by category and by day adds up, there is no income, save/load keeps the records, and old saves (with budget and income) are converted when loaded |
| `explain.test.ts` | Interface explanations: a queuing vehicle names the lock, its place in the queue and the holder; waiting time counts from when the wait began; a work package's preceding steps and curing countdown; recent activity |
| `nav-overlay.test.ts` | Classification of the navigability grid, data for zones and the selected object's waypoints; the layers only read the simulation and never change it |
| `haul.test.ts` | Soil haulage: only one tipper truck on pit C's ramp at a time, waiting trucks do not stop on the road, no passing through other vehicles around the pit entry; excavated soil is hauled off site by default; when backfill is kept, the stockpile receives only the amount backfilling needs; when backfill runs short, soil is bought in |
| `backfill.test.ts` | Stockpile, backfill and hauling off site (rules in `docs/EARTHWORK.md`): a stockpile recorded on day 4 of an empty-site start, a thin spread layer, and a dozer parked on the pile can all still be scooped from the toe, and the backfill around building A is completed; thin films that cannot be scooped are replaced by bought-in soil; with no soil to scoop, the loader keeps its task and waits with `noSoil`; after random dumping, shaping and scooping, the entrances and standby positions stay passable; trucks hauling off site are loaded to 55%; no truck ever leaves with an empty bed, the dozer pushes tipped loads up the pile and hands the face to a truck between passes, grading spoil is kept clear of roads and bays, no straight-line fallback, no passing through others in the stockpile area or off the site roads; the loader is no more than 5° off when it reaches the soil face, truck bed or dump point, and never turns on the spot; save/load is bit-identical |
| `traffic.test.ts` | How people, vehicles and machines interact (`docs/TRAFFIC.md`, section 「人車與機具互動」, "How people, vehicles and machines interact"): three scenes (empty-site excavation, backfilling at building A, Demo structural phase) are checked every 0.25 simulation seconds: idle people and machines do not stand on roads, in work areas or in the path of waiting vehicles; no vehicle passes through a vehicle or a person; nobody is inside a vehicle body; vehicles waiting on the road do not block vehicles that need to pass. There are also constructed cases: an idle machine parked in pit B's waiting bay makes way, and no vehicle passes through it; the next mixer for bays A–D stops in the waiting bay beside the mixer bay (off the road, not blocking the way out) and reverses in after the one ahead leaves; a mixer queuing on the road drives off site and around the block (off-site detour) when another vehicle needs to pass, then rejoins the queue. Goals not yet met are marked todo (they still run and are reported, but do not fail the suite) |
| `site-gate.test.ts` | The site has only one entrance: the road network leaves the site only at the gate; people and vehicles cross the hoarding only through the gate (including the workers' gate beside it); every vehicle leaving goes through the wheel wash; the east gate's road tiles in old saves are removed on load |
| `hire.test.ts` | After rental, every kind of machine drives in from the junction; when the rental ends, it stows first (placing boom, crane boom, outriggers) and then drives out. Every step is checked for position jumps |
| `pace.test.ts` | Planning spread over several steps (`docs/PERFORMANCE.md` P6): over two game hours of the Demo, a vehicle waiting for a plan stays where it is, its wait reason is `plan` (planning a route), and planning finishes within `PACE_MAX`; the poses checked per step do not exceed `PLAN_BUDGET` plus one expansion; when saved and loaded halfway through a search, both copies continue bit-identically; a search around a wall split over many steps (with a save/load in the middle and the search tree rebuilt) finds exactly the same route as one done in a single go |
| `posememo.test.ts` | Remembering maneuvers already searched (`docs/PERFORMANCE.md` P7): a route found before is followed again the second time, and searched again if something new is in the way; a failed search is not repeated while the surroundings stay the same, and is repeated when the planning conditions change; over three game hours of the Demo the memory is used, holds no more than 48 entries and is saved with finite numbers only, and the run after save/load is bit-identical |
| `reedsshepp.test.ts` | What callers see stays the same after Reeds–Shepp candidate paths were changed to be computed one by one in scratch arrays (`docs/PERFORMANCE.md` M1): every path ends at the goal, paths are sorted by length, and the shortest length equals the first path; asking again after asking something else gives the same answer; asking for paths again inside the check function does not affect the outer call |
| `framepacer.test.ts` | How the browser's main loop allocates steps (`src/core/framePacer.ts`, `docs/PERFORMANCE.md` L1), simulated with a fake clock. When it can keep up: every step runs and the achieved speed equals the selected one. When it cannot: simulation per frame does not exceed the budget plus one step, frame length is stable, the time owed does not exceed one frame, and the actual speed drops and is reported honestly. After a single very slow step, it does not chase hard over several frames. When paused, nothing runs and nothing accumulates. With ×8 at night, the actual speed is still expressed in terms of the selected speed. Time-lapse mode (R1): above 16×, the simulation uses the time left in a longer frame; a frame at 64× does not exceed 66.7 ms (15 fps) and at 32× does not exceed 33 ms; at 16× and below every frame is the same as before; when the graphics card is the limit, idle time is used; frames do not get longer after a slow step; an expensive stretch is made up by the cheap steps that follow (debt is kept for 8 frames) |
| `landing.test.ts` | Cranes lower the hook to set down or pick up loads only in a floor landing bay with a slab below and clear air above, and the hook never enters structure already built; the bay containing the landing bay is closed last; façade panels are lifted in before the floor is closed over; floors already closed over at the start have façade panels brought in ahead |
| `pour.test.ts` | The sweep of the round concrete brush, pausing across grid cells, and the pour crew following the brush; flat pours (blinding, raft, slabs) start only once the surface is clear: in the Demo, rebar left over from tying building B's raft is first lifted back to the materials yard, and nothing lies in that floor's landing bay during the pour and curing |
| `props.test.ts` | The footprints of site props (waste skips, sand piles, cable drums, formwork stacks, pallets, lighting towers, barriers, cones and so on) are all blockers for people and vehicles; they are not on road tiles and are at least 1.8 m from the routes in and out of any parking bay or work area; over 6 hours each in the Demo and the empty site, no vehicle body or worker enters a prop (except the wheel wash and barriers at the gate, see `docs/TRAFFIC.md` T15); ground props do not overlap each other, loose material props and the materials yard stacks are all parallel to the site axes, and stacks are at least 0.4 m apart (`docs/SCENE.md` 6.5) |
| `towercrane.test.ts` | The tied tower crane jacks itself up and adds sections, embedded plates in the 8F edge beam and tie-in, the erection crew climbing up and down the ladder and leaving, suspended lifting and continuous movement, D6 scaffolding not held up by hole patching, D8 load charts of the tower crane and mobile crane; on an empty site, the foundation, piece-by-piece erection by a mobile crane and the crane then jacking itself up; the reach check of the three crane types; internal climbing with floor openings and closing them afterwards; dismantling of the tied and internal-climbing cranes; save/load while jacking, erecting, climbing and dismantling is bit-identical |
| `robustness.test.ts` | Automatic recovery after running out of material. Three days of random actions with several seeds (invariants, no deadlock, bit-identical save/load) are in `robustness-random-1.test.ts` (seeds 11 and 37) and `robustness-random-2.test.ts` (seeds 23 and 41), with the action sequences in `randomPlayer.ts` |
| `delivery.test.ts` | A materials truck is dispatched only when space for its load can be reserved in the materials yard: when one material's stacks are full, its order stays with the supplier while other materials still arrive and unload, and the unloading bays are not held up (`docs/TRAFFIC.md` T30); trucks in old saves that cannot unload are strapped down again and leave with their load, and the order is rescheduled; the materials yard has room for two truckloads of each material, and two truckloads of bricks are unloaded onto two stacks; whole-truck orders (no order when there is less than a truckload of space, a full truckload when there is enough, T31); old saves without the second brick stack get it added on load, stacks that had been shifted go back into place, and save/load is consistent |
| `crowd.test.ts` | People avoiding people (`src/sim/crowd.ts`): keeping right when meeting head-on, who goes first when crossing, following when going the same way, going around people who are standing; passing on the indoor safety stairs and starting side by side without waiting for each other, one-way external stair towers; limits on overlapping and forced passing over 4 hours of the Demo and from an empty site to lunch, and sitting in a circle at lunch |
| `excavator-clip.test.ts` | The excavator's boom, stick and bucket do not cut through the terrain: 1 hour in the deep pit and 8 hours in a shallow pit on an empty site, checked at every step, with output no lower than the minimum |
| `excavator-stuck.test.ts` | The excavator never stalls on what its own digging left around it (`docs/EARTHWORK.md` §9): it drives down off a mound or out of a pocket, and tips its bucket even when the pit wall or a bank is in the way |
| `shallow-dig.test.ts` | Digging order of the shallow pits (`docs/EARTHWORK.md` §1): pit A lane by lane with the trucks lined up on undug ground, pits B and D in bands from the far side back; when boxed in, the excavator waits with a reason, then climbs down once and digs on |
| `foundation.test.ts` | The foundation chain (`docs/FOUNDATION.md` stages 1–3): shallow excavation, compaction, blinding, piles and pile-head trimming, ground beams, raft side forms and backfill, soldier piles and lagging in deep pit C; the drilling rig folds its mast before leaving; old saves load |
| `formwork.test.ts` | Every kind of formwork goes up and comes off piece by piece at full size and in physical order, with the carpenters walking and climbing ladders along with it; level of detail; save/load while on a ladder |
| `scaffold.test.ts`, `scaffold-lod.test.ts` | Scaffolding goes up strictly from the bottom and comes down strictly from the top, piece by piece, with bundles lowered by crane and nobody standing on thin air; save/load while dismantling; triangle counts and switching of the three levels of detail |
| `interior.test.ts` | Cores, stairs, permanent elevators and interior fit-out (`docs/INTERIOR.md`): no conflicts between cores and floor openings, services and finishes put in piece by piece, workers walking the interior stairs, commissioning and riding the permanent elevators, removing the external stair towers and construction hoist and closing the openings, bit-identical save/load |
| `turning.test.ts` | Vehicles turn at their own turning radius, planned on the way (`docs/TRAFFIC.md`): gate, site junctions and corners, bays, the forklift in front of a stack, the roller onto its lanes; one vehicle at a time through a junction, and no vehicle stands in one |
| `vehicle-work.test.ts`, `flatbed-gate.test.ts` | Work details of the machines: slings, tie-downs, truck side gates, the stationary pump line, mixer wash-out, the dozer's ripper, the forklift at a pallet, vertical hoisting and aligning loads in the air |
| `*-model.test.ts`, `excavator-bucket.test.ts`, `vehicle-lod.test.ts` | Blender models of the 13 site machines (construction hoist included), the 6 city vehicle types and the workers (`docs/VEHICLE_MODELS.md`): triangle budgets, joints, pins and contact points matching the simulation, and switching levels of detail without flipping back and forth |
| `autoplay.test.ts`, `camera-view.test.ts`, `camera-touch.test.ts` | The auto camera (takes turns, only shows subjects really at work, does not change the simulation), the four corner viewpoints and reset, and touch gestures (tap, pan, pinch, twist, tilt) with the top view |
| `i18n.test.ts` | Every message has all seven languages with the same arguments; switching languages also translates live messages and text from old saves; detecting the browser's language |
| `tv.test.ts` | Recognizing TV browsers and the `?tv=` override; moving the focus with a D-pad |
| `tools/rendertest.ts` | Seamless textures tile correctly, wheel-rut layer geometry, cross-checked against vehicle tracks from a real simulation |
| `tools/test/loadpath.mjs`, `pickcheck.mjs` (`npm run test:browser`, needs the dev server) | In the browser, input is handled only once after save → load → new site; when the cursor is near a worker (within 12 px) there is a highlight and a name tooltip, and clicking selects the right person |
| `tools/test/flicker.mjs` (part of `npm run test:browser`, needs a GPU) | With the simulation paused and the camera fixed, 8 consecutive frames from each of four views must be identical pixel by pixel (this only catches noise that changes every frame; z-fighting is stable while the camera is still, so it does not show up here) |
| `tools/test/renderbudget.mjs` (part of `npm run test:browser`, headless) | Render budget: draw calls, shadow passes, number of materials and number of shader programs for each subsystem and each vehicle must not exceed the thresholds in the Demo and the late structural phase (thresholds only go down, never up, see `docs/RENDER.md`); the patches for three's shadow PCF noise and for N8AO noise must still be in effect |
| `tools/test/coplanar.mjs` (part of `npm run test:browser`, headless) | z-fighting check: scans the triangles of every mesh in the scene for faces that point the same way, lie in the same plane (within 1 mm) and actually overlap (different objects or different colors), once every 2 game hours; it must PASS. The check itself is in `coplanar-audit.mjs` and can also be called directly from Node tests; merged meshes use `geometry.userData.parts` to tell the original pieces apart |
| `environment-merge.test.ts` | Environment merging (`docs/RENDER.md` stage 1): limits on the environment's draw calls, shadows, triangles and materials; vertex colors are complete; no coplanar faces within the environment; the diffuse color is equal before and after color baking; the city façade mesh and the insertion points of the shader patch |
| `building-incremental.test.ts` | Incremental building updates (`docs/RENDER.md` stage 3): a building view updated step by step is bit-identical to a newly built one (three scenes: structure, façade and finishes, piles and excavation, including cutaway switching); elements that change only because a neighboring element's state changed are redrawn; the shader patch for the color change of curing concrete is applied, and its formula gives the same color as the original |
| `terrain-view.test.ts` | Terrain mesh (stage 3): normals are bit-identical to `computeVertexNormals()`; after the terrain changes, only the changed rows are rewritten and uploaded, and the result is the same as a newly built mesh |
| `cargo-instances.test.ts` | Material instancing (stage 3): every unit on a storage pad is at its `cargo.ts` position; the number of draw calls is fixed and stock changes create no new geometry; goods on vehicles share the unit geometry and release old instance buffers |
| `tools/test/tvcheck.mjs` (run separately, needs the dev server) | TV mode in a real browser; `GPU=1` uses the native GPU |
| `tools/test/panflicker.mjs` (measurement, needs a GPU) | Flicker caused by camera movement: `MODE=pan` pans by a whole number of pixels and compares with the shifted first frame, `MODE=zoom` zooms slightly and compares the center of the picture, `MODE=sun` keeps the camera still and advances only the sun angle |
| `tools/test/ropecheck.mjs` (measurement, needs a GPU) | Whether the crane's hoist rope keeps a constant width on screen while the camera pans |
| `tools/test/boomcheck.ts` (measurement) | Whether the pump truck's placing boom, the mobile crane's boom and suspended loads pass through structure already built, with the seconds of clipping counted per phase |

At every step, `run()` checks that the task lifecycle does not go backwards, tasks and the agents carrying them out agree in both directions, stock is never negative, work packages follow dependency order, every element of a completed work package has its flag, and overall progress does not go backwards. It also detects deadlocks (the holder of a queued-for lock does not change for a long time, or something that should be travelling does not move).

Diagnostic tools (`tools/test/`):

- `explore.ts`: progress, blockages and waits day by day.
- `diag.ts`: which lock a stuck machine is waiting for and who is blocking it.
- `lockprof.ts`: breakdown of lock holding time.
- `matflow.ts`: snapshot of material flow.
- `routes.ts`: failed route plans.
- `divergence.ts`: the first field that diverges after save/load.
- `simhash.ts`: hash of the save at every game hour, to compare whether two versions of the source give bit-identical results.
- `allocprof.ts`: how much memory each step allocates, and who allocates it.
- `trace.ts` / `pitcheck.ts` / `mccheck.ts`: one vehicle's controller state step by step / excavator and truck positions in a pit / the mobile crane's lift state.
- `simprof.ts`: what a simulation step costs, by subsystem, the slowest steps, and the speed the browser's main loop would reach: `node --experimental-strip-types --no-warnings tools/test/simprof.ts [demo|green|late] [hours] [top] [render ms]`; see `docs/PERFORMANCE.md`.
- `haulprobe.ts`: how excavation trucks queue around the pits, vehicles passing through each other, and waits on roads: `node --experimental-strip-types tools/test/haulprobe.ts [hours] [--log]`; see `docs/TRAFFIC.md`.
- `bayexit.ts`: a truck and a pump leaving each parking bay for every destination; see `docs/SCENE.md`.
- `leak.ts`: zone locks that are never handed back.
- `geo.ts`: footprint, pit, zones and road tiles around a building, for layout work.
- `liftprobe.ts`: number of lifts and busy rate of each crane, and whether the tower crane could also have reached the mobile crane's lifts; see `docs/TOWER_CRANE.md`.
- `envprobe.ts`: without opening a browser, lists the draw calls, triangles and materials of every mesh in the environment; see `docs/RENDER.md`.
- `viewprof.ts`: without opening a browser, measures the CPU time and upload size of each update of the terrain, buildings and storage pads: `node --experimental-strip-types --no-warnings tools/test/viewprof.ts [demo|late|green] [hours]`; see `docs/RENDER.md`.
- `trafficwatch.ts`: runs the `traffic.test.ts` checks on a single scene and lists every finding: `node --experimental-strip-types --no-warnings tools/test/trafficwatch.ts [green|backfill|demo] [hours]`; see `docs/TRAFFIC.md`.
- `walkprobe.ts`: how often workers pass through each other, grouped by walking, stairs and standing, with the time, place and the two people involved: `node --experimental-strip-types --no-warnings tools/test/walkprobe.ts [hours] [demo|green] [number to list]`; see `docs/ANIMATION.md`, section 「人與人」 ("People and people").
- `excclip.ts`: measures how far the excavator's boom, stick and bucket cut into the soil; see `docs/EARTHWORK.md`.

## TODO

The open items of each system are in its own document (`docs/`). Items across systems, or with no document of their own:

- Next stage of the interface: cost split per building; scene layers for locks and queues and for material flow; automated interface checks (`docs/UI.md` §10).
- Weather: rain does not yet affect excavation and roads. Already in place: the tower crane and mobile crane stop lifting at a wind of 13 m/s or more, and jacking, tying and dismantling the tower crane stop at 8.3 m/s; heavy rain blocks pours and slows pumping; rain lowers productivity.
- More scenario choices (custom buildings, starting progress and automatic site layout; `docs/SCENE.md`, including the choice of tower crane type and position, `docs/TOWER_CRANE.md` P5): for now the focus is the Demo scene, and this will move forward once the core mechanics are complete.
- Realistic construction time: the last figure for one structural floor of building A was about 1.3 game days (about 7–10 days in reality). It has not been measured again since, because the tower crane problem below stops the Demo first. Work durations (`WPS.dur`) still need to be adjusted to actual productivity.
- People overlapping: walking people now avoid each other (`src/sim/crowd.ts`), but a few forced passes and some work positions that are too close together remain (`docs/ANIMATION.md`, section 「已觀測的 bug（待修）」, "Observed bugs (to fix)").
- **The tower crane can wait forever for a rigger** when the rigging point lies on ground workers cannot reach. In the default Demo scene this happens about 31 game hours after the start, and the buildings then run out of material; it also stops building B at 30% in the 12-day empty-site test (`docs/TOWER_CRANE.md` §10, known issues).
- Shadow detail (not a priority): the edges of PCF soft shadows still shimmer while the camera pans and zooms (`panflicker.mjs`: about 9k px/step with a softening radius of 3, about 450 px/step with hard shadows, cause unknown; the shadow frustum is already aligned to shadow map texels and the noise is now based on world coordinates); shadows of thin members shimmer as the sun angle moves. Ambient occlusion (N8AO) noise still rearranges itself when zooming and rotating (it is already fixed for panning).
- The guard in the gatehouse is a render-side figure (moving with the barrier), not part of the crew list or wages.

## Performance (measured on a GTX 1050 Ti)

| Environment | Resolution | High | Medium | Low |
|---|---|---|---|---|
| Windows Edge (D3D11, recommended) | 1600×900 | 59 fps | 56 fps | 60 fps |
| Same, without the 60 Hz cap (`UNLIMITED=1`) | 1600×900 | 76 fps | 99 fps | 108 fps |
| Windows Edge (D3D11) | 1920×1080 | 52 fps (54 fps at 16× simulation speed) | | |
| WSLg Chromium (ANGLE→GL→Mesa d3d12) | 1600×900 | 29 fps | 32 fps | 37 fps |

The two Windows Edge rows at 1600×900 were measured on 2026-12-02; the other two rows are earlier figures. None of them has been measured again since the scenery was merged and the buildings, stacks and slings were changed to incremental updates and instancing (2026-12-03 and 12-11). Those changes cut the draw calls of the main pass from 687 to 464 in the Demo scene and the shadow pass from 639 to 427. Under WSLg (1400×900, high quality), the 12-11 changes took the frame rate at 1× from about 12 to 24 fps, and 64× now really reaches 33–40× in the Demo scene and 49–54× in the late structural phase (`docs/RENDER.md`).

In the 2026-12-02 measurement the frame rate was capped by 60 Hz vertical sync. Without the cap, about 9 ms per frame went to submitting roughly 1,000 draw calls (main and shadow passes), and high quality added about 4 ms more (analysis and improvement plan in `docs/RENDER.md`).

Above 16×, the simulation may use the rest of a longer frame: down to 30 fps at 32× and 15 fps at 64× (time-lapse mode, `docs/PERFORMANCE.md` R1). A simulation step takes about 0.5 ms on average in the Demo.

WSLg's translation layer makes each draw call cost about 5–10 times as much as it does natively. We recommend opening `http://localhost:5173` in a browser on the Windows side (in mirrored networking mode it connects directly).
The main rendering techniques are: static parts merged by material (`freeze` / `flattenStatic`), InstancedMesh for wheels and track shoes, full instancing of building elements, storage pads and cargo, incremental updates that rewrite only what changed (terrain rows, building elements), two or three levels of detail for vehicles, workers, formwork and scaffolding, N8AO (normals reconstructed from depth, so no extra scene pass) + SMAA, and shadow maps updated every other frame while the camera is still.

Measurement tools:

```bash
GPU=1 node tools/shot.mjs "?q=high" out.png 6000 1600 900   # real GPU under WSLg (off-screen window)
# If the reported renderer is llvmpipe, Mesa did not pick d3d12 (non-interactive shells do not read ~/.bashrc): prefix the command with GALLIUM_DRIVER=d3d12
node tools/winperf.mjs 'C:\Users\<you>\AppData\Local\Temp\cstr-edge-perf' '?q=high,?q=low' 1600 900   # Windows Edge (temporary profile, closes itself when done)
UNLIMITED=1 node tools/winperf.mjs '<same as above>' '?q=high,?q=low' 1600 900   # removes the 60 Hz cap to show the real headroom
node tools/test/renderbudget.mjs --json                        # draw calls, shadows, material counts and budget per subsystem (docs/RENDER.md)
```

In the console, `window.__perf` holds moving averages of frame time, simulation, scene update, submission, interface update, draw calls and triangles, and `window.__peak` their peaks.

## Architecture

```
src/main.ts   starts the world, renderer and interface; main loop
src/core/     fixed steps per frame (framePacer.ts), seeded random numbers (rng.ts), math helpers
src/sim/      simulation (no dependency on rendering, runs in Node)
  world.ts         fixed 20 Hz step, clock, weather, sandbox actions, statistics, serialization
  config.ts        constants: time scale, rates, wages, rents, wind limits
  scenario.ts      the starting scenarios
  layout.ts        site layout: roads, buildings, zones, storage pads, props
  entity.ts, tasks.ts, locks.ts   entity base; task board (Pending → Assigned → Travelling → Preparing → Executing → Completing); first-come, first-served locks
  inventory.ts     cost record, storage locations and stock, orders
  vehicle.ts       pure-pursuit path following (forward/reverse), lock events, right of way and deadlock release, road network + zones + A* route planning
  maneuver.ts, posePlan.ts, reedsShepp.ts   maneuvers at the vehicle's turning radius to a position and heading
  traffic.ts       spatial hash, intent sampling, conflict yielding, city traffic
  crowd.ts         walking people avoiding each other
  nav.ts           1 m ground navigation grid (A*, slopes/obstacles/inflation) and directional road-tile A*
  terrain.ts       height field: excavation, dumping (angle-of-repose relaxation), dozer blade, compaction
  earthworks.ts    pit excavation order, excavator positions/loading spots, stockpile, grading, backfill, building user-planned roads
  building.ts      elements (columns/beams/slabs/raft/retaining walls/façade panels/scaffolding/finishes) and the work dependency graph
  construction.ts  work package progress, element task creation, floor staging demand
  logistics.ts     purchasing, deliveries, unloading, lift planning and reservations, riggers, concrete pours, parking
  landing.ts       floor landing bay state: whether there is a slab below and whether it is closed over above (decides between crane lifting and carrying by hand via the hoist)
  craneSite.ts, craneWorks.ts   tower crane: type, position and tie plan; erecting, jacking, tying, climbing and dismantling
  skyline.ts       top of everything built so far, for boom clearance
  Shared by simulation and rendering (position, order and worker positions of every piece):
    cargo.ts, rebar.ts, formwork.ts, scaffold.ts, lagging.ts, pour.ts, interior.ts,
    craneGeometry.ts, hoistGeometry.ts, earthmoverGeometry.ts, pileRigGeometry.ts
  agents/          workers, construction hoist, permanent elevators, tower crane/mobile crane, excavator/loader/dozer/roller, drilling rig, pump truck/mixer truck/tipper truck/materials truck/forklift
src/render/   three.js rendering (reads the simulation state and interpolates)
  renderer.ts      orthographic camera, day/night lighting, shadows, N8AO, SMAA, selection outline, tilt-shift (adjusts with zoom), picking
  camera.ts, autoplay.ts   camera control (mouse, keyboard, touch), viewpoints and top view; auto camera
  models/          Blender models (public/models/*.glb) bound to the simulated joints, with levels of detail; procedural models while they load
  buildingView.ts  draws rebar, formwork, shoring, wet/dry concrete, scaffolding, façade, services and finishes with instanced meshes according to element state, rewriting only what changed
  pourMesh.ts      height-field surface of the concrete being poured
  storeView.ts     material stacks on storage pads and floors
  terrainView.ts   dynamic terrain mesh (soil layer bands, gravel roads, compaction, pit wall strata); wear.ts: wheel tracks gradually form where machines actually drive
  environment.ts, city.ts, facade.ts   roads, hoarding and site facilities; the surrounding city blocks and their façade shader
  workers.ts       instanced workers and procedural actions (walking, carrying, tying rebar, welding, hammering formwork, vibrating, rigging, climbing ladders…)
  effects.ts       particles: dust, falling soil, welding sparks, exhaust, rain
  navOverlay.ts, statusMarkers.ts   scene layers: navigability grid, zones, route; wait markers
  kit.ts, textures.ts   palette, materials, geometry helpers and screen-space ropes; seamless procedural textures (soil grain, gravel, strata, large-scale variation)
src/ui/       DOM interface: top bar, information drawer on the left, inspection card and legend on the right (ui.ts), explanations (explain.ts), recent activity (history.ts), labels (labels.ts), TV remote control (tv.ts)
src/i18n/     interface text in seven languages
tools/        tests and diagnostics (test/), screenshots and browser measurements, Blender model generators (blender/)
```

Design highlights:

- **Simulation first, with traceable cause and effect**: an element's state changes only because a worker finished a work item or concrete actually flowed in. Materials have real positions and quantities (stacks in the materials yard, floor staging areas, truck beds, forks, hooks).
- **Clear the surface before pouring**: once the steps before a flat pour (blinding, raft, slab) are done, material left in that floor's landing bay (leftovers from tying rebar and setting formwork) is first lifted back to the materials yard (general laborers carry it when a crane cannot reach), and the pour starts only when the surface is clear. From the pour to the end of curing, nothing is lifted into that floor's landing bay (`src/sim/landing.ts` `deckHold`, work package wait reason `deckClear`).
- **Bring material in before closing the floor**: cranes lower the hook only in floor landing bays with clear air above. Façade panels, which are needed only after the floor is closed over, are lifted in before the slab above seals the landing bay, and the bay containing the landing bay is closed last. Floors already closed over are supplied only by workers using the construction hoist or stairs (formwork reuse, top-ups, building services material and bricks).
- **The tower crane is part of the work**: its foundation, erection by a mobile crane, jacking, ties or internal climbing, and dismantling are all visible work that takes time and stops lifting. After it has left, the remaining material is carried by hand.
- **Natural bottlenecks**: the single tower crane, single-lane ramp, construction hoist, unloading bays, pump truck, mixer dispatch interval, formwork reuse and weather all cause queues and waits. There are no random forced events.
- **Determinism**: the simulation uses only seeded random numbers. The same seed gives bit-identical results, and continuing from a save matches the original world exactly.

## Starting scenarios in detail

The README gives only a short description. Below is the full starting point of each scenario (for scene design, see `docs/SCENE.md`).

Under **Scenarios → Start a new site** in the drawer there are three starting points (or use the `?scenario=` URL parameter). The tower crane type is chosen there too (or with `?crane=`): externally tied (default), internal climbing or freestanding. Below is the default type.

| Scenario | Starting day | Contents |
|---|---|---|
| `active` Demo: active construction site (default) | Day 124 | See below |
| `greenfield` Start from an empty site | Day 1 | All four buildings start from nothing: excavation, grading and raft through to the structure of each floor, with machines and crews already on site. No tower crane yet: its foundation is built first, then a mobile crane drives in to erect it |
| `late` Late structural phase | Day 236 | Building A's structure has risen to the 11th floor, façade, building services and finishes follow floor by floor, and scaffolding is dismantled from the top down once the top floor is complete; the tower crane has 16 sections and one tie at 8F; building B's structure is complete and its façade has started; C and D are the same as in the Demo scene |

The default active site:

- **Building A, residential tower** (12 floors): the structure is complete up to the 5th floor, column rebar and column formwork are being assembled on the 6th floor, façade, building services and finishes are under way on the lower floors, and scaffolding stands up to the 6th floor. The tower crane is tied to this building (10 sections at the start) and raises itself as it grows.
- **Building B, annex**: shallow excavation and the blinding are complete and the raft rebar is being tied (half done).
- **Building C, shopping center**: the basement pit is about 55% excavated. The excavator works on the pit floor, facing the excavation face, and tipper trucks go in and out by a single-vehicle ramp: the next truck waits in the waiting bay beside the ramp entry, next to the x=50 road, and goes down only after the truck ahead has left the pit and is back on the road. Excavated soil is hauled straight off site by default, and soil is bought in later for backfilling.
- **Building D, community center**: site grading (the dozer levels lane by lane, the roller compacts) → shallow excavation.
- The site has only one entrance: the vehicle gate and the workers' gate stand side by side, with one gatehouse and one guard. Every vehicle is checked here on the way in and goes through the wheel wash on the way out.
- The tower crane, construction hoist, pump truck, mixer trucks, materials trucks and city traffic all run at the same time.

## Interface layers

Layers in the display options: floor cutaway; navigability grid (the 1 m navigation grid colored by whether it can be passed and why: passable, road tile, gate, planned road, vehicle body margin, ground too uneven, obstacle); zones (each zone's routes in and out, waiting bays (pit entries and mixers), occupancy / capacity); waypoints (only for the currently selected vehicle or worker: the remaining waypoints, plus the locks a vehicle will acquire and release along the way, or a worker's changes of floor). These layers only read the simulation state and are drawn by `src/render/navOverlay.ts`.

The interface explanations (what is being done, why someone is waiting, who is blocking them) are derived read-only from the simulation state by `src/ui/explain.ts`. For the interface design, see `docs/UI.md`.
