# AGENTS.md — Sidewalk (看工地)

Rules for AI agents and developers working on this project. For what it is and how to use it, see `README.md`. For building, testing, performance and the architecture overview, see `docs/DEVELOPMENT.md`. This file records the **principles that must be followed** and how we work.

Related documents:
- `docs/DEVELOPMENT.md`: building and URL parameters, time scale, test structure and diagnostic tools, TODO, measured performance and measurement tools, architecture overview (the technical content that used to be in the README).
- `docs/ANIMATION.md`: the list of animations for every machine and every kind of worker action, completeness ratings and TODO (update it whenever you change an animation; the threshold check is `tools/test/renderbudget.mjs`).
- `docs/VEHICLE_MODELS.md`: specification, triangle budgets and levels of detail (LOD) of the Blender models for the 13 site machines (construction hoist included) and 6 city vehicle types (all in use), and TODO (LOD2 for the machines that still lack it).
- `docs/TRAFFIC.md`: target principles for earthmoving vehicle routes (wait only in waiting bays, reserve before setting off, trucks called from the pit entry, one owner per spot, work never blocks a lane); the current lane and queuing rules (including the mixer waiting bays); how people, vehicles and machines interact (the order of making way, going around and backing up when blocked; the off-site detour, where a queuing truck drives out and around the block; idle units never in the way); baseline figures from the measurement tools `tools/test/haulprobe.ts` and `trafficwatch.ts`; the test `tools/test/traffic.test.ts`; and the root cause and suggested fix for each open problem.
- `docs/EARTHWORK.md`: the soil system — height-field terrain operations and passability (the soil itself changes whether vehicles can get through), the soil stockpile area and its face locks, the loader scooping head-on from the toe of the pile, backfill positions and bought-in soil, the V-shaped shuttle for loading soil to be hauled off site, tiered routing for earthmoving machines (avoid work areas, cross them only when there is no other way), wait reasons, the test `tools/test/backfill.test.ts` and known gaps.
- `docs/SCENE.md`: scene design — user-defined buildings (number of buildings, floors, floor plans), goals and rules for the engine to lay out the site automatically, the current Demo site's layout, what is hard-coded, design mistakes (parking bays built as roadside parking, trucks having to turn round inside the shallow pits B and D), the surrounding city blocks (visuals only), and a phased TODO.
- `docs/UI.md`: interface design — watching comes first, design principles, the layout (a single top bar, inspection cards and an information drawer that appear on demand, sandbox controls that feel like playing with a model), the simulation internals to lay open to the viewer, the switch to recording costs only, and a phased TODO (update it whenever you change the interface; the threshold check is `tools/test/renderbudget.mjs`).
- `docs/FOUNDATION.md`: foundation work (excavation, earth retention, piles, blinding concrete, ground beams, raft, backfill) — target sequence, implementation notes and TODO. Stages 1–3 are done; only optional items remain (setting out, gravel bed, basement waterproofing).
- `docs/TOWER_CRANE.md`: the tower crane — three types (freestanding, tied to the building, internal climbing, with the building-supported types preferred), the visible work chain for erecting, jacking up and adding mast sections, tying in, climbing and dismantling, the rule that the crane grows with the building, one tower crane per site, the role of the mobile crane (erecting and dismantling the tower crane; it can also be rented in the sandbox), and a phased TODO. P1–P4 are done; P5 (choosing type and position in the automatic site layout) and the known issues remain. The measurement tool is `tools/test/liftprobe.ts`.
- `docs/INTERIOR.md`: redesign of vertical circulation and interior space — the core (double-flight RC safety stairs, permanent elevator shafts, main service risers, rooftop structures), zoning of the four buildings and of B1 / 1F / typical floors, the single source of truth `src/sim/interior.ts`, piece-by-piece work chains for services and finishes, installing and running the permanent elevators, removing the temporary construction hoist and stair towers and closing their openings, the cutaway view and render budget, and a phased TODO. Stages 0–3 are done; stage 4 (optional extras) remains.
- `docs/PERFORMANCE.md`: simulation performance (`src/sim`) — baseline time per step, the root cause of stutter when fast-forwarding in the browser (single synchronous route plans for tipper trucks and others, originally 2–7 s; planning is now spread over several steps, so the slowest step takes 24–38 ms) and how the main loop is paced, including time-lapse mode above 16×, steady-state hot spots, test throughput and site setup time, and a phased TODO of improvements. The measurement tool is `tools/test/simprof.ts`.
- `docs/RENDER.md`: performance baseline of the rendering engine (draw call distribution, CPU-side update time), known performance and correctness problems, and a phased TODO of improvements (update it whenever you change the rendering architecture, geometry merging or post-processing; the threshold check is `tools/test/renderbudget.mjs`).

## Project goals

A real-time 3D construction sandbox built with three.js. Once opened, the site runs itself through its task system, resource system and state machines, and the buildings take shape one element at a time as the actual work is done.

- **The main purpose is to let the user watch a miniature model being built**, not to have the user play the site manager.
- **The user can operate the sandbox, and the purpose of that is fun**, like running an N-scale model railway: add or remove machines and workers, plan roads and storage pads, switch cameras and follow along. Running to a schedule is not required, but a user who wants to play that way is not stopped: priorities and work policies can both be adjusted.

**The core pursuit is a construction process you can see.** Detailed animation is not polish; it is the main value of this sandbox. The interface follows the same idea: as simple as possible by default, but with enough detail once opened to lay out what the simulation has worked out internally (what is being done, why someone is waiting, how long they have waited, who is blocking them, what comes next), so that no information stays hidden in the computation. The specification is in `docs/UI.md`.

## Hard rules

1. **The construction process must be visible. Never "move to the spot → instantly done".**
   - Every step needs a continuous visible chain: pick up the material → carry or lift it → place or apply it → the element's state changes gradually.
   - Draw what the machine's work actually involves: the bucket fills with soil, the soil tips into the truck bed, the bed gradually fills up; concrete flows out of the placing boom and the slab slowly fills; material really hangs from the hook; workers really hold things in their hands.
   - Whenever you add or change a task or agent, check this chain. A missing part is a bug, not something to optimize later.
   - The surface to be poured must be clear before the pour starts: leftover material in that floor's landing bay is first lifted back to the materials yard, and only then may the pour begin. No material is lifted onto it between the start of the pour and the end of curing (`src/sim/landing.ts` `deckHold`, `tools/test/pour.test.ts`).
2. **No teleporting.** The position of every entity must be continuous between consecutive simulation steps.
   - Rented machines drive in from the junction at the edge of the map. When a rental ends, the machine first stows where it stands (placing boom and crane boom retracted, outriggers up), then drives to the junction, and only then is removed.
   - Workers walk to, onto and off elevators and stairs; never set their coordinates directly.
   - `tools/test/hire.test.ts` checks for position jumps at every step.
3. **No clipping.**
   - The pump truck's placing boom, the mobile crane's boom and suspended loads must stay clear of structure already built. Query with `src/sim/skyline.ts`; measure with `tools/test/boomcheck.ts`.
   - Openings that vehicles pass through (the site gate and so on) must be designed for the widest vehicle plus turning clearance.
   - Cranes may only lower the hook to set down or pick up loads in a floor staging area (landing bay) with a slab below and clear air above, as decided by `src/sim/landing.ts`. Material needed only after a floor is closed over (façade panels) must be lifted in before the slab above seals the landing bay, and the bay containing the landing bay is the last part of that floor's slab formwork to be built. Floors already closed over are supplied only by hand, by construction hoist or stairs (reused formwork after stripping, whatever was not brought in ahead in sufficient quantity, building services material and bricks), and everything still needed after the tower crane has been dismantled goes up the same way. `tools/test/landing.test.ts` checks this at every step.
   - People must stand on surfaces that really exist (hoist landing platforms, floor slabs, stairs, scaffolding, the tower crane's platforms).
   - Props on site (waste skips, sand piles, cable drums, formwork stacks, lighting towers and so on) are blockers for people and vehicles (`layout.ts` `PROP_FOOT`). They must not be placed on roads, within the swept area of vehicle corners and turnarounds, or on the routes in and out of parking bays and work areas (`tools/test/props.test.ts`).
4. **Fuel is not simulated.** Machines have no fuel level, refueling tasks or fuel purchases.
5. **Only natural bottlenecks.** Every wait comes from an actual resource limit, such as the single tower crane, the ramp, the unloading bays, the pump truck, formwork reuse or the weather. Do not add random forced events. Bottlenecks must be reasonable: if a simplification in the model makes some part of the site get stuck implausibly, for example when the time scale makes one hoist trip take tens of minutes, fix the model rather than accept it.
6. **Determinism.**
   - The simulation may only use seeded random numbers (`w.rng`); `Math.random()` is forbidden in `src/sim`.
   - The same seed gives bit-identical results, and a run continued after save → load must match the original world exactly.
   - Entity fields are serialized directly to JSON: they may hold only finite numbers, strings, arrays and plain objects, never `Infinity`, `NaN` or functions.
   - Derived data must either be computed from state every time or be stored in a field; it must not depend on an unserialized cache.
7. **Economy: no budget limit, only a record of costs.**
   - No sandbox action fails for lack of money. All spending is recorded by category and date, so people can see how much this way of playing cost. There is no contract income. "Not enough budget" is not a natural bottleneck of the site (see rule 5).
   - Cost records live in `Inventory`: `cost` (running total), `spent` (by category), `daily` (by category per day) and `ledger` (large expenses of $1,000 or more, with the item). Every payment goes through `inv.pay()`.
   - Rules that stay: the minimum machine rental is half a day (4 hours); wages are paid by the day; adding or removing machines and workers must involve an actual arrival or departure.
8. **Look at the whole specification, not just the latest request.** The core simulation comes before visual polish. Of the weather effects, high winds stop the cranes and heavy rain stops pours and slows work; the effect of rain on excavation and roads is still on the TODO list.
9. **No z-fighting (flicker).** No two meshes may have coplanar, overlapping faces. Thin parts must sit at least 2–3 cm off the face beneath them, or be shortened so that they just meet without overlapping. Moving objects (a façade panel being lowered, a suspended load, an arm) must not pass through the plane of parts already installed. When adding geometry, compare it one by one with the faces already there (slab tops, scaffold decks, façade surfaces, storage pads, the ground and lanes). Common trap: two boxes that end at the same endpoint or top face (crossing beams at a column head, formwork flush with the top of the concrete, a railing as long as its platform, a strap as wide as its pallet).
   - Verification: `node tools/test/coplanar.mjs` must PASS (it scans the whole scene for triangles that face the same way, are coplanar and overlap). Comparing several frames from a fixed camera does not reveal z-fighting: it is stable while the camera is still and only flickers when the camera moves.
   - Draw parts thinner than 1 pixel (crane ropes, slings, chains) with `ScreenRope` / `ScreenRopes` from `kit.ts`, which keep them at a stable width on screen; otherwise they flicker on and off as they move.
   - Two people must never stand on the same point (bodies inside each other): waiting and lunch areas claim positions with `claimSpot`, work points are spread out with `freeSpot`, and idle workers use `stepAside`. Walking people avoid each other through `src/sim/crowd.ts` (`tools/test/crowd.test.ts`).
10. **Scenes**: for now the focus is the Demo scene (active construction site). Expanding the choice of scenes is postponed until the core mechanics are complete.
11. **In the interface, watching comes first.**
    - Keep only the minimum interface by default and give the screen to the site; details appear only when clicked open.
    - The opened details must answer: what is being done, why someone is waiting, how long they have waited, who is blocking them and what comes next.
    - The interface explains the situation. It does not give instructions like "you should rent more trucks".
    - Sandbox controls should feel like playing with a model: direct, with results you can see at once.
    - The specification and TODO are in `docs/UI.md`.

## Architecture boundaries

- `src/sim/`: pure simulation. It must not import `three` or any module from `src/render` or `src/ui`, and it must run in Node.
- `src/render/`: reads the simulation state and draws it with interpolation. It must not modify the simulation state.
- `src/ui/`: the DOM interface. The user's sandbox actions are issued through methods on `World` (such as `deployMachine`, `offHire`, `hireWorker`). Explanations in the interface (what is being done, why someone is waiting, for how long, who is blocking them, their place in the queue, what comes next) are derived read-only from the simulation state by `src/ui/explain.ts`, which must not keep state of its own. If the simulation does not record the raw data you need, add a serializable field to the simulation (such as `Entity.waitSince`, or `e`/`b`/`x`/`z` on events) rather than guessing in the interface.
- The simulation step is fixed at 20 Hz (`SIM_DT`), and 1 simulation second = 15 game seconds (`TS = 4` simulation seconds per game minute). Physical movement (walking, vehicles, hoists, cranes, buckets) uses real speeds and simulation seconds. Game time (work durations, curing, delivery times, wages, rental periods) always uses `w.gm` (game minutes); do not compare game time against `w.t` directly.
- The position of goods on truck beds and storage pads is defined in one place, `src/sim/cargo.ts`, shared by the simulation (forklift pick-up and set-down) and rendering. Neither may hard-code its own coordinates.
- For every piece of rebar (spacers, bars and bar chairs of slab mats; main bars and ties of columns; wall bars; main bars and stirrups of beams), the position, assembly order, worker positions and stepladder steps are defined in one place, `src/sim/rebar.ts`, shared by the simulation (workers move along with progress) and rendering (draws the pieces already placed).
- For every piece of formwork (raft edge forms, column forms, basement wall forms, and the panels, studs/joists, column clamps and vertical/raking shores of beam and slab forms), the position, assembly and stripping order, carpenter positions and stepladder steps are defined in one place, `src/sim/formwork.ts`, shared by the simulation and rendering.
- For every piece of scaffolding (adjustable base jacks at 1F, portal frames, cross braces, non-slip steel planks, yellow toe boards, double guardrails, wall ties), the position, the order of erection from the bottom up and dismantling from the top down, the general laborers' positions and their retreat inside the building when done are defined in one place, `src/sim/scaffold.ts`, shared by the simulation and rendering.
- The sweep path and height field of every concrete pour (blinding, ground beams, the two raft layers, beams, slabs) are defined in one place, `src/sim/pour.ts`, shared by the simulation and rendering.
- The cores, stairs, permanent elevators, slab openings and every piece of building services and finishes (position, installation order, worker positions) are defined in one place, `src/sim/interior.ts`, shared by the simulation and rendering.
- The geometry of the tower crane (mast sections, jacking cage, platforms, ties, climbing frames and loose parts) is defined in one place, `src/sim/craneGeometry.ts`, shared by the simulation and rendering. Its position, type and tie plan are site data (`World.site`, `src/sim/craneSite.ts`), not hard-coded.
- Every timber board of the deep pit's lagging (spacing, seating in the H-pile flange slots, wedges, slide-in animation, the board storage area beside the pit and the general laborers' positions) is defined in one place, `src/sim/lagging.ts`, shared by the simulation and rendering.

## Development conventions

- TypeScript `strict` + `erasableSyntaxOnly`: no `enum`, namespaces or constructor parameter properties. Tool scripts run `.ts` files directly with Node 26 `--experimental-strip-types`.
- Interface text is written in the source as Traditional Chinese and passed through `t()` (with arguments) or `display()` (names and messages from the simulation) in `src/i18n/`. Every new string needs a row there with all seven languages (Traditional Chinese, English, Spanish, German, French, Japanese, Simplified Chinese; `tools/test/i18n.test.ts`). The interface defaults to the browser's language, then English.
- Code identifiers and comments are written in English. `README.md`, `AGENTS.md` and `docs/DEVELOPMENT.md` are in English; the other documents in `docs/` are in Traditional Chinese.
- Do not add dependencies without a good reason.
- Always attach DOM listeners through the owning object's `AbortController` and remove them in `dispose()` (the UI, camera and renderer are rebuilt when a save is loaded or a new site is started).

## Verification

After each change, the type check and the **related tests** are enough; you do not need to run the full test suite every time. Run the full suite (`npm test` / `npm run check`) only for large changes with a wide reach, such as changes across several systems or a whole new construction phase.

```bash
npm run typecheck            # type check (src + tools)
npm test                     # core regression tests (60 files, excluding multi-day soak/fuzz tests; about 5.5 minutes at 6 parallel, with the time per file listed at the end)
npm run test:long            # multi-day soak and randomised stress tests (lifecycle*, commands-priority, robustness-random-*)
npm run test:all             # core + long regression tests (all 66 files)
npm run check                # types + render logic + determinism + core tests
npm run test:browser         # needs npm run dev first: load path, worker picking/hover, render budget, flicker (paused multi-frame pixel comparison), z-fighting
node --experimental-strip-types tools/test/boomcheck.ts 400 green   # measure placing boom / crane boom clipping
```

- Tests do not only run the fixed starting scenario: use the scene generators in `tools/test/kit.ts` (`greenfield`, `newGame`, `progress`…) to create different starting points. `run()` checks invariants and deadlocks at every step.
- New behavior needs a matching test that at least observes its effect. When fixing a bug, first write a check that reproduces it, then fix it.
- Verify visuals with screenshots from a real GPU (WSLg; without `GALLIUM_DRIVER=d3d12`, a non-interactive shell silently falls back to software rendering):
  `GALLIUM_DRIVER=d3d12 GPU=1 node tools/shot.mjs "?hour=10&notilt=1" out.png 5000 1200 800 "__cstr.renderer.rig.focus(x,z,zoom)"`
  Then actually look at the screenshot; do not rely on the numbers alone.
- Diagnostic tools are in `tools/test/`: `explore.ts`, `diag.ts`, `lockprof.ts`, `matflow.ts`, `routes.ts`, `divergence.ts` and others. For what each one does, see "Test structure" in `docs/DEVELOPMENT.md`.
