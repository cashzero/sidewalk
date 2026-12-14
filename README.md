# Sidewalk (看工地)

The name comes from *sidewalk superintendent*: the passer-by who stops on the sidewalk and watches a construction site through the peephole in the hoarding. That is the role this sandbox gives you.

It is a miniature 3D construction site that builds itself. Open it and the workers, tower crane, excavators, tipper trucks, mixer trucks, pump truck and forklifts get on with their jobs, and the buildings go up one column and one floor slab at a time. You don't have to direct anyone. Just watch.

## What it is

- **Watch the work happen**: every step is visible. Buckets fill with soil and empty into tipper trucks. Rebar is tied bar by bar, and formwork goes up panel by panel. Concrete flows from the pump truck's boom and slowly fills the slab. The crane hook really carries the material, and workers really hold what they are working with.
- **See what the site is thinking**: click any worker or machine to find out what they are doing, why they are waiting, how long they have waited, who is in the way and where they are going next.
- **Play with it like a model**: rent another excavator, call in a few more workers, draw a new road, mark out a storage pad or change which building comes first, and the site reacts right away. It is like running a model railway: you don't have to follow the schedule, but you can if you enjoy that.
- **Only real bottlenecks**: there is one tower crane, the ramp takes one vehicle at a time, people queue for the construction hoist, formwork has to be stripped before it can be reused, heavy rain stops the pours and high winds stop the cranes. Every wait comes from the site itself. There are no random events.
- **No budget, just a record of costs**: nothing you do fails for lack of money, but all equipment rental, wages and materials are recorded, so you can see what your way of playing cost.

## Getting started

To try it without installing anything, open <https://cashzero.github.io/sidewalk/>. A desktop version of Chrome or Edge with a dedicated graphics card runs most smoothly. Phones, tablets and TV browsers work too, as long as they support WebGL 2.

To run it yourself, you need [Node.js](https://nodejs.org/) 22.12 or later.

```bash
git clone https://github.com/cashzero/sidewalk.git
cd sidewalk
npm install
npm run dev
```

Then open <http://localhost:5173> in your browser, and the site starts working.

You can add options to the URL, for example `http://localhost:5173/?scenario=greenfield&observer=1`:

| Option | Description |
|---|---|
| `?scenario=active` / `greenfield` / `late` | Choose the starting site (see [Starting scenarios](#starting-scenarios) below) |
| `?crane=tied` / `climb` / `free` | Type of tower crane: tied to the building (default), climbing inside it, or freestanding |
| `?observer=1` | Start with all controls hidden, showing only the site |
| `?q=low` / `medium` / `high` | Image quality |
| `?speed=4` | Starting speed (1, 4, 16, 32 or 64) |
| `?tv=1` / `?tv=0` | Force TV mode on or off. It turns on automatically for recognizable TV user agents such as Google TV and Android TV |

### Google TV browsers

Open the site in a Google TV browser that supports **WebGL 2**. TV mode enlarges the interface, keeps a 5% safe margin on all four sides, defaults to low image quality with the miniature blur (tilt-shift) off, and limits the 3D view to 1280×720 (the interface still uses the screen's full resolution). How smoothly it runs depends on the TV's chip and browser, so check it on the model you plan to use.

Detection relies on the user agent. If the browser identifies itself as a desktop or phone, add `?tv=1`. Ordinary Android phones do not enter TV mode automatically, and `?tv=0` turns it off explicitly.

| Remote | Action |
|---|---|
| Arrow keys | Move the focus through the control bar, menus and information; long lists scroll with the focus |
| OK | Activate the current item |
| Back | Close the menu, exit the tool, clear the selection or close the drawer; at the outermost level, control returns to the browser |
| Play/Pause (if present) | Pause or resume work |
| Arrow keys after choosing **Explore** | Move the camera; OK selects whatever is under the central reticle, and Back returns to the control bar |
| **Camera** menu | Zoom in and out, rotate, follow, auto camera, time-lapse, overview, top view and corner viewpoints |
| **Layers** menu | Floor cutaway, wait markers, routes, zones, navigability grid and surrounding buildings |
| Left/Right on a slider or drop-down | Change the value; Up/Down moves to another control |

Planning roads and placing storage pads also use the reticle: choose the tool, move to the target and press OK. Each press places one tile or one pad, and Back exits the tool.

For local development, the TV and the computer must be on the same network. On the TV, enter the `Network` URL that Vite prints, for example `http://192.168.x.x:5173/`; `localhost` on the TV would point to the TV itself. The computer's firewall must allow the connection. For regular use, deploy the `dist/` folder produced by `npm run build` to a static host and open that URL on the TV.

## Controls

The interface comes in English, Traditional Chinese, Simplified Chinese, Spanish, German, French and Japanese. It follows your browser's language and falls back to English. To change it, open the settings menu (the gear at the right end of the top bar) and choose **Language**. Your choice is remembered in this browser, and you can switch while watching without losing the current site.

Normally the only thing on screen is a single top bar. Everything else appears when you click for it.

| Control | Action |
|---|---|
| Left-drag / WASD / arrow keys | Pan |
| Right-drag / Shift-drag / Q E | Rotate the view; dragging up or down also tilts it |
| Scroll wheel / + − | Zoom |
| Left-click | Select a worker, machine, building or storage pad; an inspection card appears on the right |
| Space | Pause/resume |
| `[` `]` | Change speed (1×–64×) |
| `I` | Open or close the left drawer (information pages and sandbox controls) |
| `H` (or `O`) | Hide all controls and show only the site |
| `F` | Follow the selected worker or machine with the camera |
| `T` | Top view: look straight down at the site plan; press again to return |
| `R` | Reset the camera angle (from the southeast, 35° down) |
| `,` `.` | Floor cutaway: hide the upper floors one at a time to see the work inside (you can also scroll over the **Floors** button in the top bar) |
| `G` | Show or hide where it is possible to pass; choose wheeled vehicles, tracked machines or people in the legend |
| `Z` | Show the zones: access routes, waiting bays and who is using them now; zones can be clicked while this is on |
| `P` | Show the route the selected vehicle or worker will take next |
| `M` | Mark waiting machines and workers with the reason they are waiting |
| `2` / `3` / `1` | Plan roads (drag) / place a storage pad / return to selecting |
| `Esc` | In order: close the menu, exit the build tool, clear the selection, close the drawer |

On a touch screen, drag with one finger to pan and tap to select. With two fingers, pinch to zoom, twist to rotate, and drag up or down together to tilt. On a phone, the top bar folds its buttons into fewer menus and the default image quality is medium.

**Top bar**: the drawer button and overall progress are on the left. The clock, weather and speed are in the middle; if your computer cannot keep up with the speed you chose, the speed actually reached is shown next to it. On the right are four menus:

- **Camera**: follow the selection, follow the crane hook, auto camera (cycles through the overview, active work and machinery), time-lapse (the overview at 64×), back to overview, top view, the four corner viewpoints and reset angle.
- **Floors**: the floor cutaway, down to basement level.
- **Layers**: wait markers, route, zones, navigability grid and surrounding buildings.
- **Settings** (gear): image quality, miniature blur (tilt-shift), debug info, language and hide all controls.

**Inspection card**: appears on the right when you select something. For a worker or machine it has the sections **Now / Why / Next / Recent**, with buttons to follow it, end its rental or dismiss the worker, and for a machine a choice of which building it works on. Click a building to see progress floor by floor, then click a floor to cut away to it. Click a storage pad to see its stock. Names on the card are links: click one and the camera moves there.

**Left drawer**, in two parts:

- **Info**: Progress, Logistics, Traffic (including who is waiting for what), Fleet (machines, crew and how their time is spent), Costs and Events. See how far each building has got, where the materials are, who is queuing and how much has been spent.
- **Manage**: Equipment (rent and return), Crew (hire and dismiss), Supply (order materials, set reorder points), Planning (roads, storage pads, building priorities, and work policies such as night work and the mixer dispatch interval) and Scenarios (save, load, choose the tower crane type and start a new site).

Newly rented machines drive in from the junction. When their rental ends, they first stow their booms and outriggers, then drive out. New workers walk in through the gate at the next shift, and dismissed workers walk off the site before they disappear.

**Time**: at 1×, one full day on site takes about 96 real minutes, and you can speed it up to 64×. Work runs from 06:30 to 21:30. By default the hours outside that are fast-forwarded 8×, which brings a day down to about 65 minutes; you can turn this off under **Planning → Work policies**. Saves are stored in this computer's browser.

## Starting scenarios

Choose one in the drawer under **Scenarios → Start a new site**, or use the `?scenario=` URL option. You can also choose the type of tower crane there.

| Scenario | What you get |
|---|---|
| Active construction site (default, day 124) | Four buildings at different stages: the 12-story residential tower is complete up to the 5th floor, with the 6th under way; the annex is having its raft rebar tied; the shopping center's basement is being dug, with one tipper truck after another going down the ramp for soil; the community center's site is being graded |
| Empty site (day 1) | All four buildings start from nothing: excavation, grading, piles and foundations, then up floor by floor. The tower crane does not exist yet either: its foundation is poured first, then a mobile crane erects it |
| Late structural phase (day 236) | The residential tower has reached the 11th floor, with façade, building services and finishes following floor by floor. The annex's structure is complete and its façade has started. Once the tower is topped out, the scaffolding comes down from the top |

The tower crane raises itself as the building grows. When the buildings no longer need it, it is taken down piece by piece and trucked away.

The site has only one entrance. Every vehicle is checked at the gate on the way in and goes through the wheel wash on the way out. The tower crane, construction hoist, pump truck, mixer trucks, materials trucks and the traffic on the streets outside are all running at the same time.

## Development

For building, testing, performance and architecture, see [`docs/DEVELOPMENT.md`](docs/DEVELOPMENT.md). For the development principles, see [`AGENTS.md`](AGENTS.md).
