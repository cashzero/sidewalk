// World: owns all simulation state and advances it with a fixed timestep.
// Rendering reads from it; nothing here depends on rendering.
import { Rng } from '../core/rng.ts';
import {
  SIM_DT, PLAN_BUDGET, TS, START_MIN, WORK_START_MIN, WORK_END_MIN, LUNCH_START_MIN, LUNCH_END_MIN, WAGE_PER_DAY, NIGHT_WAGE_FACTOR, MIN_RENT_MIN, MACHINE_RENT,
  type Material, MATERIALS, LOT, MAP, TILE, MACHINE_DEPLOY_FEE, MACHINE_LABEL, RECRUIT_FEE, TRADE_LABEL, MATERIAL_LABEL, type Trade,
} from './config.ts';
import { BUILDINGS, PAD_SIZE, RETIRED_EAST_GATE, initialPads, padRect } from './layout.ts';
import { defaultSite, legacySite, type SiteConfig } from './craneSite.ts';
import { updateCraneWorks } from './craneWorks.ts';
import { Terrain } from './terrain.ts';
import type { PoseMemo } from './posePlan.ts';
import { GroundNav, RoadNet } from './nav.ts';
import { Locks } from './locks.ts';
import { Entity } from './entity.ts';
import { TaskBoard, type Task } from './tasks.ts';
import { Inventory, BIG_EXPENSE, type Store } from './inventory.ts';
import { Building, F, type WP, type WPKind } from './building.ts';
import { Construction, runWorkerTask } from './construction.ts';
import { Logistics } from './logistics.ts';
import { Earthworks } from './earthworks.ts';
import { Traffic } from './traffic.ts';
import { Worker, pickWorkerName } from './agents/worker.ts';
import { Hoist } from './agents/hoist.ts';
import { Elevator } from './agents/elevator.ts';
import { TowerCrane, MobileCrane } from './agents/cranes.ts';
import { Excavator, DumpTruck, Loader, Bulldozer, Roller } from './agents/earthmovers.ts';
import { PileRig } from './agents/pileRig.ts';
import { PumpTruck, Mixer, Flatbed, Forklift, CityCar } from './agents/trucks.ts';
import { Vehicle } from './vehicle.ts';

export { START_MIN };

export interface Weather { kind: 'clear' | 'cloudy' | 'rain' | 'windy'; rain: number; wind: number; cloud: number; temp: number; timer: number; targetRain: number; targetWind: number; targetCloud: number }
/** `e`: entity, `b`: building, `x`/`z`: a spot the event is about (the UI's event list locates it). */
export interface LogRef { e?: number; b?: string; x?: number; z?: number }
export interface LogEntry extends LogRef { t: number; text: string; kind: string }
export interface Settings {
  nightShift: boolean; autoProcure: boolean; nightSkip: boolean; concreteInterval: number;
  reorder: Record<Material, number>; haulOffsite: boolean;
}

export class Stats {
  buckets: Record<string, number>[] = [];
  cur: Record<string, number> = {};
  counters: Record<string, number> = {};
  sums: Record<string, number> = {};
  flags: Record<string, number> = {};
  util: Record<string, { work: number; wait: number; idle: number }> = {};
  bucketT = 0;
  t = 0;
  count(k: string, n = 1) { this.counters[k] = (this.counters[k] ?? 0) + n; }
  n(k: string) { return this.counters[k] ?? 0; }
  add(k: string, v: number) { this.sums[k] = (this.sums[k] ?? 0) + v; }
  flag(k: string) { this.flags[k] = this.t; }
  accumulate(w: World, dt: number) {
    this.t = w.t;
    for (const e of w.list) {
      if (!e.active || e.kind === 'car' || e.kind === 'mixer' || e.kind === 'flatbed' || e.kind === 'hoist' || e.kind === 'elevator') continue;
      const k = e.kind;
      const u = this.util[k] ?? (this.util[k] = { work: 0, wait: 0, idle: 0 });
      if (e.wait) { u.wait += dt; this.cur[e.wait] = (this.cur[e.wait] ?? 0) + dt; }
      else if (e.taskId) u.work += dt; else u.idle += dt;
    }
    this.bucketT += dt / TS;
    if (this.bucketT >= 60) {
      this.bucketT = 0; this.buckets.push(this.cur); this.cur = {};
      if (this.buckets.length > 12) this.buckets.shift();
    }
  }
  /** Wait totals over the last N game hours. */
  recentWaits(): Record<string, number> {
    const out: Record<string, number> = { ...this.cur };
    for (const b of this.buckets) for (const k in b) out[k] = (out[k] ?? 0) + b[k];
    return out;
  }
}

type Ctor = new () => Entity;
export const ENTITY_CLASSES: Record<string, Ctor> = {
  worker: Worker, hoist: Hoist, elevator: Elevator, towerCrane: TowerCrane, mobileCrane: MobileCrane, excavator: Excavator, dumpTruck: DumpTruck,
  loader: Loader, bulldozer: Bulldozer, roller: Roller, pileRig: PileRig, pump: PumpTruck, mixer: Mixer, flatbed: Flatbed, forklift: Forklift, car: CityCar,
};

export class World {
  seed: number;
  rng: Rng;
  t = 0;
  tick = 0;
  /** Manoeuvre search pose checks still to be had this step by plans worked out over several steps (Vehicle.planPaced;
   *  reset every step, so never saved). */
  planLeft = 0;
  /** Manoeuvre searches remembered (src/sim/posePlan.ts, PoseMemo; docs/PERFORMANCE.md P7): saved, since a search
   *  remembered costs a plan none of its step's share — a world loaded has to remember the same ones. */
  poseMemo: PoseMemo[] = [];
  terrain = new Terrain();
  nav: GroundNav;
  roads = new RoadNet();
  locks = new Locks();
  list: Entity[] = [];
  map = new Map<number, Entity>();
  nextId = 1;
  buildings: Building[] = [];
  bmap: Record<string, Building> = {};
  wps: Record<number, WP> = {};
  nextWP = 1;
  tasks = new TaskBoard();
  inv = new Inventory();
  construction = new Construction();
  logistics = new Logistics();
  earth = new Earthworks();
  traffic = new Traffic();
  stats = new Stats();
  events: LogEntry[] = [];
  weather: Weather = { kind: 'clear', rain: 0, wind: 3, cloud: 0.15, temp: 24, timer: 420, targetRain: 0, targetWind: 3, targetCloud: 0.15 };
  settings: Settings = {
    nightShift: false, autoProcure: true, nightSkip: true, concreteInterval: 28, haulOffsite: true,
    reorder: { rebar: 0.45, formwork: 0.3, facade: 0.4, mep: 0.4, blocks: 0.4 },
  };
  clock = { day: 1, minOfDay: START_MIN, hour: 8 };
  /** Game time in minutes since the start (process timers, ledgers, events). */
  get gm() { return this.t / TS; }
  /** Calendar day of the project at sim time 0 (scenarios start part-way through the job). */
  startDay = 1;
  maxY = 0;
  costT = 0;
  completeLogged = false;
  /** Site setup chosen when the game began (tower-crane type and position): read by buildStatic, saved with the world. */
  site: SiteConfig = defaultSite(BUILDINGS);

  constructor(seed = 20261130) {
    this.seed = seed;
    this.rng = new Rng(seed);
    this.nav = new GroundNav(this.terrain);
    this.logistics.w = this;
  }

  // ------------------------------------------------------------------ entities
  add<T extends Entity>(e: T): T {
    e.id = this.nextId++;
    if (!e.name) e.name = `${e.kind}#${e.id}`;
    this.list.push(e); this.map.set(e.id, e);
    return e;
  }
  ent(id: number): Entity | undefined { return this.map.get(id); }
  hoistFor(b: string): Hoist | undefined { return this.list.find((e) => e.kind === 'hoist' && !e.removed && e.active && (e as Hoist).b === b) as Hoist | undefined; }
  elevatorsFor(b: string): Elevator[] { return this.list.filter((e) => e.kind === 'elevator' && !e.removed && (e as Elevator).b === b) as Elevator[]; }
  elevatorFor(b: string): Elevator | undefined {
    const ready = this.elevatorsFor(b).filter((e) => e.ready);
    if (!ready.length) return undefined;
    return ready.sort((a, c) => a.reqs.length - c.reqs.length || a.shaftIdx - c.shaftIdx)[0];
  }
  spawnCar(from: string, to: string) {
    const c = new CityCar();
    c.variant = this.rng.int(0, 5); c.color = this.rng.int(0, 7);
    c.name = ['轎車', '休旅車', '計程車', '廂型車', '公車', '機車'][c.variant] ?? '車輛';
    this.add(c); c.spawnAt(this, from);
    if (!c.plan(this, { port: to })) c.removed = true;
  }

  // ------------------------------------------------------------------ queries
  groundY(x: number, z: number): number {
    if (x >= LOT.x0 && x <= LOT.x1 && z >= LOT.z0 && z <= LOT.z1) return this.terrain.heightAt(x, z);
    return 0;
  }
  isRoadAt(x: number, z: number) { return this.roads.at(Math.floor((x - MAP.x0) / TILE), Math.floor((z - MAP.z0) / TILE)) !== 0; }   // (tileOf, without its tuple)
  maxStructureY() { return this.maxY; }
  findWP(b: string, kind: WPKind): WP | undefined {
    const bd = this.bmap[b]; if (!bd) return undefined;
    for (const id of bd.wps) if (this.wps[id].kind === kind) return this.wps[id];
    return undefined;
  }
  storeLabel(s: Store) {
    if (s.kind === 'stage') { const b = this.bmap[s.b]; return `${s.b}棟 ${this.construction.levelName(b, s.level)}`; }
    return s.kind === 'laydown' ? '轉運區B' : '材料場';
  }
  isWorkTime() { if (this.settings.nightShift) return true; const m = this.clock.minOfDay; return m >= WORK_START_MIN && m < WORK_END_MIN; }
  isLunch() { const m = this.clock.minOfDay; return m >= LUNCH_START_MIN && m < LUNCH_END_MIN; }
  isNight() { const h = this.clock.minOfDay / 60; return h < 5.8 || h > 19.2; }
  isDeliveryTime() { if (this.settings.nightShift) return true; const m = this.clock.minOfDay; return m >= 6 * 60 && m < 21 * 60; }
  workFactor() { let f = 1; if (this.weather.rain > 0.4) f *= 0.82; if (this.isNight()) f *= 0.88; return f; }
  log(text: string, kind = 'info', ref: LogRef = {}) {
    this.events.push({ t: this.gm, text, kind, ...ref });
    if (this.events.length > 200) this.events.shift();
  }

  // ------------------------------------------------------------------ task hooks
  onTaskDone(t: Task) { void t; }
  onTaskCancelled(t: Task) {
    if (t.type === 'elem') this.construction.releaseItem(this, t);
    if (t.type === 'lift' || t.type === 'transfer' || t.type === 'unload' || t.type === 'carry') this.logistics.unreserve(this, t);
  }
  onTaskReleased(t: Task) {
    if (t.type === 'elem' && t.d.picked) {
      // put the material back on the floor stage and keep it reserved for this task
      const st = this.inv.stores[t.d.stage];
      if (st && t.d.mat) { this.inv.put(st, t.d.mat, t.d.amt); st.reserved[t.d.mat as Material] += t.d.amt; }
      t.d.picked = false;
    }
  }
  workerTask(wk: Worker, t: Task, dt: number) { runWorkerTask(this, wk, t, dt); }

  // ------------------------------------------------------------------ stepping
  step(dt = SIM_DT) {
    this.t += dt; this.tick++;
    this.planLeft = PLAN_BUDGET;
    const tm = START_MIN + this.t / TS;
    this.clock.day = Math.floor(tm / (24 * 60)) + this.startDay;
    this.clock.minOfDay = tm % (24 * 60);
    this.clock.hour = Math.floor(this.clock.minOfDay / 60);
    this.updateWeather(dt);
    for (let i = 0; i < this.list.length; i++) this.list[i].snapshot();
    this.nav.syncTerrain();
    this.traffic.prepare(this);
    if (this.tick % 10 === 0) {
      this.maxY = 0; for (const b of this.buildings) this.maxY = Math.max(this.maxY, b.heightNow());
      this.construction.update(this);
      this.earth.update(this);
      this.logistics.update(this);
      updateCraneWorks(this);
      this.workforce();
    }
    if (this.tick % 10 === 5) this.tasks.assignPass(this);
    for (let i = 0; i < this.list.length; i++) {
      const e = this.list[i];
      if (e.removed) continue;
      if ((e as Vehicle).leaving) {
        const v = e as Vehicle;
        if (!v.offsite) v.offHireStep(this, dt);
        if (v.offsite) v.removed = true;
        continue;
      }
      if (e.active || (e as Vehicle).offsite || e.kind === 'worker') e.update(this, dt);
    }
    for (let i = 0; i < this.list.length; i++) { const e = this.list[i]; if (e.wait !== e.waitOf) { e.waitOf = e.wait; e.waitSince = this.gm; } }
    this.logistics.tickPours(this, dt);
    this.traffic.updateCity(this, dt);
    this.stats.accumulate(this, dt);
    this.costs(dt);
    this.cleanup();   // release tasks / locks of removed entities immediately (cheap when nothing was removed)
  }
  private cleanup() {
    let any = false;
    for (let i = 0; i < this.list.length; i++) if (this.list[i].removed) { any = true; break; }
    if (!any) return;
    for (const e of this.list) if (e.removed) { this.locks.releaseAll(e.id); this.map.delete(e.id); for (const t of this.tasks.list()) if (t.agent === e.id && t.state !== 'done') this.tasks.release(this, t); }
    this.list = this.list.filter((e) => !e.removed);
  }
  private costs(dt: number) {
    this.costT += dt / TS;
    if (this.costT < 60) return;
    this.costT -= 60;
    let wages = 0, rent = 0;
    // night shift: everyone still on site after hours is paid one extra (night) day wage per night
    const night = this.settings.nightShift && this.isNight() ? Math.floor((this.gm + (24 * 60 - WORK_END_MIN)) / (24 * 60)) : -1;
    for (const e of this.list) {
      if (e.kind === 'worker') {
        const w = e as Worker;
        // a day's wage for every day on site (arrivals pay on the way in; this also covers crews already on site)
        if (w.onSite && !w.dismissed && w.paidDay !== this.clock.day) { w.paidDay = this.clock.day; wages += WAGE_PER_DAY[w.trade]; }
        if (night >= 0 && w.onSite && w.paidNight !== night) { w.paidNight = night; wages += WAGE_PER_DAY[w.trade] * NIGHT_WAGE_FACTOR; }
      } else if (e.rented && MACHINE_RENT[e.kind as keyof typeof MACHINE_RENT] && (e.active || (e as Vehicle).offsite) && this.gm >= ((e as Vehicle).rentFrom ?? 0)) {
        rent += MACHINE_RENT[e.kind as keyof typeof MACHINE_RENT]!;
      }
    }
    if (wages) this.inv.pay(this.gm, wages, 'wage');
    if (rent) this.inv.pay(this.gm, rent, 'rent');
  }
  private workforce() {
    // nothing autonomous to hire; handled by player. Keep stats of headcount.
  }
  private updateWeather(dt: number) {
    const W = this.weather;
    W.timer -= dt / TS;
    if (W.timer <= 0) {
      const r = this.rng.next();
      const prev = W.kind;
      if (prev === 'clear') W.kind = r < 0.5 ? 'cloudy' : r < 0.62 ? 'windy' : 'clear';
      else if (prev === 'cloudy') W.kind = r < 0.3 ? 'rain' : r < 0.85 ? 'clear' : 'windy';
      else if (prev === 'rain') W.kind = r < 0.6 ? 'cloudy' : 'clear';
      else W.kind = r < 0.5 ? 'clear' : 'cloudy';
      W.timer = this.rng.range(150, 520) * (W.kind === 'rain' ? 0.6 : 1);
      W.targetRain = W.kind === 'rain' ? this.rng.range(0.55, 1) : 0;
      W.targetWind = W.kind === 'windy' ? this.rng.range(10, 15.5) : W.kind === 'rain' ? this.rng.range(5, 10) : this.rng.range(1.5, 6);
      W.targetCloud = W.kind === 'clear' ? this.rng.range(0.05, 0.25) : W.kind === 'cloudy' ? this.rng.range(0.5, 0.8) : W.kind === 'rain' ? 0.95 : 0.4;
      if (W.kind !== prev) this.log(`天氣變化：${({ clear: '晴朗', cloudy: '多雲', rain: '降雨', windy: '強風' } as const)[W.kind]}`, 'weather');
    }
    const k = Math.min(1, dt / TS / 25);
    W.rain += (W.targetRain - W.rain) * k;
    W.wind += (W.targetWind - W.wind) * k;
    W.cloud += (W.targetCloud - W.cloud) * k;
    const h = this.clock.minOfDay / 60;
    W.temp = 21 + 6 * Math.sin(((h - 9) / 24) * Math.PI * 2) - W.rain * 4;
  }

  // ------------------------------------------------------------------ queries for UI
  overallProgress() {
    let s = 0; for (const b of this.buildings) s += this.construction.progress(this, b);
    return this.buildings.length ? s / this.buildings.length : 0;
  }
  /** The workers of `list`, in its order (callers read it, never change it). The same as filtering it every call:
   *  `list` only grows (add) or is made again (filter, load: which drops this), and an entity's kind never changes. */
  workers(): Worker[] {
    const m = this.workerMemo;
    if (m && m.of === this.list && m.n === this.list.length) return m.out;
    const out = this.list.filter((e) => e.kind === 'worker') as Worker[];
    this.workerMemo = { of: this.list, n: this.list.length, out };
    return out;
  }
  private workerMemo: { of: Entity[]; n: number; out: Worker[] } | null = null;

  // ------------------------------------------------------------------ serialization
  serialize(): string {
    const ents = this.list.filter((e) => !e.removed).map((e) => ({ c: e.kind, d: e }));
    const data = {
      v: 2, seed: this.seed, startDay: this.startDay, site: this.site, t: this.t, tick: this.tick, rng: this.rng.s, nextId: this.nextId, nextWP: this.nextWP,
      terrain: this.terrain.toJSON(), roads: this.roads.toJSON(), locks: this.locks.m, ents, poseMemo: this.poseMemo,
      tasks: { tasks: this.tasks.tasks, nextId: this.tasks.nextId }, wps: this.wps,
      buildings: this.buildings.map((b) => ({ id: b.id, elems: b.elems, priority: b.priority, complete: b.complete, navBlocked: b.navBlocked })),
      inv: { cost: this.inv.cost, stores: this.inv.stores, orders: this.inv.orders, nextOrder: this.inv.nextOrder, spent: this.inv.spent, daily: this.inv.daily, ledger: this.inv.ledger, formworkOwned: this.inv.formworkOwned },
      jobs: this.logistics.jobs, nextJob: this.logistics.nextJob, scafBundles: this.logistics.scafBundles, nextBundle: this.logistics.nextBundle, earth: { prep: this.earth.prepStage, roadQueue: this.earth.roadQueue, spots: Object.fromEntries(Object.entries(this.earth.pits).map(([k, p]) => [k, { spots: p.spots, loading: p.loading, done: p.done, pileDriven: p.piles.map((q) => q.driven), lagDepth: p.bays.map((b) => b.depth) }])) },
      weather: this.weather, settings: this.settings, events: this.events.slice(-60), stats: { counters: this.stats.counters, sums: this.stats.sums, util: this.stats.util, cur: this.stats.cur, buckets: this.stats.buckets, bucketT: this.stats.bucketT, flags: this.stats.flags },
      timers: { costT: this.costT, spawnT: this.traffic.spawnT, backfillT: this.earth.backfillT, gradePasses: this.earth.gradePasses, lastOrderT: this.logistics.lastOrderT, maxY: this.maxY },
    };
    return JSON.stringify(data);
  }
  load(json: string, rebuild: (w: World) => void) {
    const d = JSON.parse(json);
    // the site setup decides the static layout (crane foundation, tie anchors, slab openings): restore it first
    this.site = d.site ?? legacySite(BUILDINGS);
    rebuild(this); // creates buildings, pits, static nav
    this.seed = d.seed ?? this.seed; this.startDay = d.startDay ?? 1; this.t = d.t; this.tick = d.tick; this.rng.s = d.rng; this.nextId = d.nextId; this.nextWP = d.nextWP;
    this.terrain.load(d.terrain); this.roads.loadJSON(d.roads); this.locks.m = d.locks;
    this.poseMemo = d.poseMemo ?? [];
    // saves from before the site had a single gate still carry the east gate's road tiles
    const eg = RETIRED_EAST_GATE.gate;
    if (this.roads.at(eg[0], eg[1]) === 3) for (const [i, j] of RETIRED_EAST_GATE.tiles) this.roads.set(i, j, 0);
    this.list = []; this.map.clear();
    for (const { c, d: ed } of d.ents) {
      const Cls = ENTITY_CLASSES[c]; if (!Cls) continue;
      const e = Object.assign(new Cls(), ed);
      if (d.v === 1 && e instanceof PumpTruck) e.restoreFoldedPose();
      if (e instanceof Flatbed) {
        if (ed.gate === undefined) e.restoreUnloadingGate();
        if (ed.strapRelease === undefined) e.restoreTieDowns();
      }
      if (e instanceof TowerCrane && ed.sections === undefined) e.restoreLegacy();
      this.list.push(e); this.map.set(e.id, e);
    }
    this.list.sort((a, b) => a.id - b.id); this.workerMemo = null;
    this.tasks.tasks = d.tasks.tasks; this.tasks.nextId = d.tasks.nextId;
    this.wps = d.wps;
    for (const bd of d.buildings) {
      const b = this.bmap[bd.id]; b.elems = bd.elems; b.priority = bd.priority; b.complete = bd.complete; b.version++;
      for (const e of b.elems) {
        if (e.bFill === undefined) e.bFill = (e.t === 'raft' || e.t === 'gbeam') && (e.st & (F.CONC | F.REBAR | F.FORM)) ? 1 : 0;
        if (e.bPourT === undefined) e.bPourT = -1;
        if (e.bFill >= 1) e.st |= F.BLIND;
      }
      if (bd.navBlocked) this.construction.blockBuilding(this, b);
    }
    Object.assign(this.inv, d.inv);
    this.inv.held = d.inv.held ?? {};   // saves from before trucks held their room on the yard pads
    // saves from before a pad was added to the site's own yard (the second blocks pad): it is there, empty; and from
    // before a pad was moved (the first blocks pad, 0.4 m west off the facade pad it butted onto): it goes where the
    // layout has it, load and all, as the ground it stands on is blocked by the layout (staticBlockers)
    for (const p of initialPads()) {
      const s = this.inv.stores[p.id];
      if (!s) this.inv.addPad(p);
      else if (s.kind === 'pad' && s.material === p.material && (s.x !== p.x || s.z !== p.z)) { s.x = p.x; s.z = p.z; }
    }
    // saves from before the cost-only economy: a budget and progress-payment income, no total or daily record
    const inv = this.inv as Inventory & { budget?: number; earned?: number };
    delete inv.budget; delete inv.earned;
    if (d.inv.cost === undefined) this.inv.cost = Object.values(this.inv.spent).reduce((a, v) => a + v, 0);
    this.inv.daily ??= {}; this.inv.ledger = (this.inv.ledger ?? []).filter((x) => x.amt >= BIG_EXPENSE).map((x) => ({ ...x, what: x.what ?? '' }));
    this.logistics.jobs = d.jobs; this.logistics.nextJob = d.nextJob;
    this.logistics.scafBundles = d.scafBundles ?? []; this.logistics.nextBundle = d.nextBundle ?? 1;
    this.earth.prepStage = d.earth.prep; this.earth.roadQueue = d.earth.roadQueue;
    for (const k in d.earth.spots) {
      const p = this.earth.pits[k], sd = d.earth.spots[k];
      if (!p || !sd) continue;
      p.spots = sd.spots; p.loading = sd.loading; p.done = sd.done;
      if (sd.pileDriven && sd.pileDriven.length === p.piles.length) {
        for (let i = 0; i < p.piles.length; i++) p.piles[i].driven = sd.pileDriven[i];
        if (sd.lagDepth && sd.lagDepth.length === p.bays.length) for (let i = 0; i < p.bays.length; i++) p.bays[i].depth = sd.lagDepth[i];
        p.wallVer++;
      } else if (p.piles.length) p.syncWalls(this, true);
    }
    this.weather = d.weather; this.settings = d.settings; this.events = d.events;
    Object.assign(this.stats, d.stats);
    if (d.timers) {
      this.costT = d.timers.costT; this.traffic.spawnT = d.timers.spawnT; this.earth.backfillT = d.timers.backfillT;
      this.earth.gradePasses = d.timers.gradePasses; this.logistics.lastOrderT = d.timers.lastOrderT; this.maxY = d.timers.maxY;
    }
    // player-placed storage pads block navigation too
    for (const s of Object.values(this.inv.stores)) {
      if (s.kind === 'stage' || !s.material) continue;
      this.nav.addBlocker({ r: padRect({ ...s, material: s.material as Material }, 0.2), mask: 3, pad: true }, false);
    }
    this.nav.recomputeAll();
    this.nav.setRoadCells((x, z) => this.isRoadAt(x, z));
  }
  materials() { return MATERIALS; }

  // ------------------------------------------------------------------ player commands
  deployMachine(kind: string): Entity | null {
    const Cls = ENTITY_CLASSES[kind];
    const fee = MACHINE_DEPLOY_FEE[kind as keyof typeof MACHINE_DEPLOY_FEE] ?? 0;
    const minRent = ((MACHINE_RENT[kind as keyof typeof MACHINE_RENT] ?? 0) * MIN_RENT_MIN) / 60;
    if (!Cls) return null;
    const label = MACHINE_LABEL[kind as keyof typeof MACHINE_LABEL] ?? kind;
    this.inv.pay(this.gm, fee, 'deploy', label);
    // half a day is the shortest hire: prepaid now, hourly billing starts after it
    if (minRent) this.inv.pay(this.gm, minRent, 'rent', `${label} 預付租金`);
    const e = new Cls() as Vehicle;
    const n = this.list.filter((x) => x.kind === kind).length + 1;
    e.name = `${MACHINE_LABEL[kind as keyof typeof MACHINE_LABEL] ?? kind} #${n}`;
    this.add(e);
    e.rentFrom = this.gm + MIN_RENT_MIN;
    e.spawnAt(this, 'WN');
    const zone: Record<string, string> = { excavator: 'pitC', bulldozer: 'plotD', roller: 'plotD', loader: 'stockpile', forklift: 'yard' };
    if (kind === 'pileRig') {
      const aPile = this.findWP('A', 'piling');
      if (aPile && aPile.state !== 'done') e.plan(this, { zone: 'pitA' });
      else this.logistics.parkVehicle(e);
    } else if (zone[kind]) e.plan(this, { zone: zone[kind] });
    else if (kind === 'pump') this.logistics.parkPump(e);
    else if (kind === 'dumpTruck') { if (!this.logistics.parkVehicle(e, false, false)) { e.plan(this, { port: 'EN' }); (e as DumpTruck).offDest = 'EN'; } }
    if (kind === 'excavator') e.assignZone = 'C';
    this.log(`租用並調派 ${e.name} 進場`, 'order', { e: e.id });
    return e;
  }
  offHire(id: number): boolean {
    const e = this.ent(id) as Vehicle | undefined;
    if (!e || !(e instanceof Vehicle) || e.kind === 'mixer' || e.kind === 'flatbed' || e.kind === 'car') return false;
    if (e.leaving) return false;
    if (e.taskId) { const t = this.tasks.get(e.taskId); if (t) this.tasks.release(this, t); }
    // packs up where it stands, then drives out (see Vehicle.offHireStep)
    e.leaving = true; e.dock = null; e.destPort = ''; e.departT = 0;
    this.log(`${e.name} 退租離場`, 'order', { e: e.id });
    return true;
  }
  /** Off-hire one machine of a kind, preferring an idle one (then the most recently hired). */
  offHireKind(kind: string): Vehicle | null {
    const c = this.list.filter((e) => e.kind === kind && !e.removed && e instanceof Vehicle && !e.leaving) as Vehicle[];
    if (!c.length) return null;
    c.sort((a, b) => (a.taskId ? 1 : 0) - (b.taskId ? 1 : 0) || b.id - a.id);
    return this.offHire(c[0].id) ? c[0] : null;
  }
  hireWorker(trade: Trade): Worker | null {
    this.inv.pay(this.gm, RECRUIT_FEE, 'recruit', TRADE_LABEL[trade]);
    const wk = new Worker(); wk.trade = trade; wk.skill = this.rng.range(0.85, 1.1);
    wk.name = pickWorkerName(this.rng, trade); wk.arriveOffset = 0;
    this.add(wk); wk.active = false; wk.onSite = false; wk.setState('off');
    this.log(`招募 ${TRADE_LABEL[trade]} 1 名`, 'order', { e: wk.id });
    return wk;
  }
  /** Dismiss one worker of a trade, preferring one without a task (then the most recently hired). */
  dismissWorker(trade: Trade): boolean {
    const pool = this.workers().filter((x) => x.trade === trade && !x.dismissed);
    const c = pool.filter((x) => !x.taskId).sort((a, b) => b.id - a.id)[0] ?? pool.sort((a, b) => b.id - a.id)[0];
    return !!c && this.dismissWorkerId(c.id);
  }
  /** Dismiss a worker: they put down their work and walk off site through the worker gate. */
  dismissWorkerId(id: number): boolean {
    const c = this.ent(id) as Worker | undefined;
    if (!c || c.kind !== 'worker' || c.dismissed || c.removed) return false;
    if (c.taskId) { const t = this.tasks.get(c.taskId); if (t) this.tasks.release(this, t); }
    c.dismissed = true;
    if (!c.onSite) c.removed = true; // not on site today: nothing to walk out
    this.log(`解僱 ${c.name}`, 'order', { e: c.id });
    return true;
  }
  addPad(m: Material, x: number, z: number): boolean {
    const cost = 2500;
    const [pw, pd] = PAD_SIZE[m];
    const r = { x0: x - pw / 2 - 0.2, z0: z - pd / 2 - 0.2, x1: x + pw / 2 + 0.2, z1: z + pd / 2 + 0.2 };
    for (let px = r.x0; px <= r.x1; px += 0.5) for (let pz = r.z0; pz <= r.z1; pz += 0.5) if (!this.nav.passable(px, pz, 0) || this.isRoadAt(px, pz)) return false;
    if (Math.abs(this.terrain.heightAt(x, z)) > 0.4) return false;
    this.inv.pay(this.gm, cost, 'storage', `${MATERIAL_LABEL[m]}堆置區`);
    const id = 'pad' + (Object.keys(this.inv.stores).length + 100);
    this.inv.addPad({ id, material: m, x, z, yaw: 0, cap: m === 'rebar' ? 6 : m === 'blocks' ? 8 : m === 'formwork' ? 5 : 5, kind: 'yard' });
    this.nav.addBlocker({ r, mask: 3, pad: true });
    this.log(`新增${MATERIAL_LABEL[m]}堆置區`, 'order', { x, z });
    return true;
  }
}
