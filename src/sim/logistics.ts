// Logistics: procurement, deliveries, unloading, crane lift planning, rigging,
// concrete pours (pump + mixers + crew) and parking.
import type { World } from './world.ts';
import type { Task } from './tasks.ts';
import type { Store } from './inventory.ts';
import { MATERIALS, type Material, DELIVERY_SIZE, MATERIAL_COST, MIXER_CAPACITY, PUMP_RATE, CONCRETE_COST_M3, MATERIAL_LABEL, MATERIAL_UNIT } from './config.ts';
import { PAD_SIZE, zoneById } from './layout.ts';
import { F, WPS, type WP, type Building, type Elem } from './building.ts';
import { scaffoldBundleSpot } from './scaffold.ts';
import { Flatbed, Mixer, PumpTruck, Forklift } from './agents/trucks.ts';
import type { Vehicle } from './vehicle.ts';
import type { Entity } from './entity.ts';
import { DumpTruck } from './agents/earthmovers.ts';
import type { Worker } from './agents/worker.ts';
import { DECK_EMPTY, craneLanding, deckHold, handLanding, liftLandingsOpen } from './landing.ts';
import { isPaintPourElem, pourCursor, pourCrewSpot } from './pour.ts';
import { clamp } from '../core/math.ts';
import { opRigDone, opRigReady, partDropped, partPicked } from './craneWorks.ts';
import type { TowerCrane } from './agents/cranes.ts';

export interface PourJob {
  id: number; wp: number; b: string; station: string; mixStation: string;
  elems: number[]; cur: number; need: number; ordered: number; poured: number;
  pump: number; pumpReady: boolean; mixers: number[]; crewTasks: number[];
  state: 'waitPump' | 'active' | 'done'; lastDispatch: number; waitReason: string; lvl: number;
  blinding?: boolean;
}
export interface Demand { store: string; mat: Material; units: number; prio: number }
/** Tied steel scaffold bundle awaiting crane hoist-down from an intact lower scaffold deck, or stacked on ground. */
export interface ScafBundle {
  id: number; b: string; lv: number;
  x: number; y: number; z: number; yaw: number;
  state: 'wait' | 'lifting' | 'ground';
  taskId: number; bornT: number;
}

const SCAF_DROPS: Record<string, [number, number][]> = {
  A: [[-10, -10], [-10, 12], [-26, -12], [-42, -10]],
  B: [[-39, 13.5], [-47, 13.5], [-33, 14], [-40, 32]],
  C: [[15, 2], [15, 10], [28, 1], [15, 16]],
  D: [[-4, 18.5], [-10, 18.5], [6, 26], [-16, 27]],
};

const LIFT_CAP: Record<Material, number> = { rebar: 6, formwork: 4, facade: 2, mep: 2, blocks: 2 };
/** Game minutes a truck stands in its bay with no room on the yard for what is left on the bed before it takes that
 *  back (only loads that set off without room held for them, from older saves; docs/TRAFFIC.md T30). */
const TAKE_BACK = 15;
/** Open orders of one material at a time (each material counts its own: one held back never stops another). */
const OPEN_ORDERS = 2;
/** The least an automatic order brings, as a share of a full truck (less, and small loads would crowd the two bays). */
const MIN_LOAD = 0.5;
/** Loaded mixers out to one pour at a time: one at the pump, one in the mixer bay's holding bay (ZoneDef.holdLock),
 *  one waiting off site until that is free (Mixer 'toSite'): none waits on a road (docs/TRAFFIC.md P1, P2). */
const MIXERS_OUT = 3;

export class Logistics {
  jobs: Record<number, PourJob> = {};
  nextJob = 1;
  demands: Demand[] = [];
  lastOrderT: Record<string, number> = {};
  scafBundles: ScafBundle[] = [];
  nextBundle = 1;

  // ------------------------------------------------------------------ helpers
  zonePose(id: string) { const z = zoneById.get(id); return z ? { ...z.pose } : null; }

  // ------------------------------------------------------------------ main update (2 Hz)
  update(w: World) {
    this.holdRoom(w);
    this.procure(w);
    this.spawnDeliveries(w);
    this.planUnloads(w);
    this.planLifts(w);
    this.clearDecks(w);
    this.dispatchMixers(w);
  }

  // ------------------------------------------------------------------ procurement
  procure(w: World) {
    if (!w.settings.autoProcure) return;
    for (const m of MATERIALS) {
      const cap = w.inv.yardCap(m);
      const have = w.inv.yardStock(m) + w.inv.inTransit(m);
      const reorder = cap * w.settings.reorder[m];
      // demand-aware: also order when total open demand exceeds stock
      const dem = this.demands.filter((d) => d.mat === m).reduce((a, d) => a + d.units, 0);
      // as much as fits, after everything already ordered and on its way: a truck need not come full, but at least half
      // full (ordered with room for only part of a load, trucks stood in the bays waiting for room and no other
      // material got in, docs/TRAFFIC.md T30; waiting for room for a whole load, the floors ran out meanwhile, T31)
      const units = Math.min(DELIVERY_SIZE[m], Math.floor(w.inv.yardFree(m) - this.unplaced(w, m) + 1e-6));
      if ((have < reorder || (dem > w.inv.yardStock(m) && have < cap)) && units >= Math.ceil(DELIVERY_SIZE[m] * MIN_LOAD)) {
        if (w.gm - (this.lastOrderT[m] ?? -999) < 60) continue;
        if (w.inv.orders.filter((o) => o.state !== 'done' && o.material === m).length >= OPEN_ORDERS) continue;
        this.order(w, m, units, true);
      }
    }
  }
  order(w: World, m: Material, units: number, auto: boolean): boolean {
    const cost = MATERIAL_COST[m] * units;
    w.inv.pay(w.gm, cost, 'material', `${MATERIAL_LABEL[m]} ${units}${MATERIAL_UNIT[m]}`);
    const lead = 35 + w.rng.range(0, 40);
    w.inv.orders.push({ id: w.inv.nextOrder++, material: m, units, eta: w.gm + lead, truck: 0, state: 'scheduled', auto });
    this.lastOrderT[m] = w.gm;
    w.log(`${auto ? '自動' : ''}訂購 ${MATERIAL_LABEL[m]} ${units}`, 'order');
    return true;
  }
  /** Units of `m` ordered but with no room on a pad yet: orders not yet set off, and what is on a truck beyond the room
   *  it holds and its unloading tasks. */
  unplaced(w: World, m: Material): number {
    let n = 0;
    for (const o of w.inv.orders) {
      if (o.material !== m || o.state === 'done') continue;
      if (o.state === 'scheduled') { n += o.units; continue; }
      const f = w.ent(o.truck) as Flatbed | undefined;
      if (!f || f.removed || f.back) continue;
      n += Math.max(0, f.units - this.unloading(w, f) - f.resv.reduce((a, r) => a + r[1], 0));
    }
    return n;
  }
  /** Units of a truck's load given an unloading task (forklift or crane). */
  unloading(w: World, f: Flatbed): number {
    return w.tasks.list().filter((t) => (t.type === 'unload' && t.d.truck === f.id) || (t.type === 'lift' && t.d.from.type === 'truck' && t.d.from.id === f.id)).reduce((a, t) => a + t.d.units, 0);
  }
  /** Room on the yard pads for all of `units` of `m`, as [pad id, units] (most room first), or null if it does not fit. */
  roomFor(w: World, m: Material, units: number): [string, number][] | null {
    const pads = w.inv.pads(m).map((p) => ({ p, s: w.inv.space(p, m) })).filter((x) => x.s > 1e-6)
      .sort((a, b) => b.s - a.s || (a.p.id < b.p.id ? -1 : 1));
    const out: [string, number][] = [];
    let left = units;
    for (const { p, s } of pads) { if (left <= 1e-6) break; const u = Math.min(left, s); out.push([p.id, u]); left -= u; }
    return left > 1e-6 ? null : out;
  }
  /** Sum again the room trucks on their way in hold on each pad (Inventory.held): a truck gone holds none. */
  holdRoom(w: World) {
    const h: Record<string, number> = {};
    for (const e of w.list) if (e instanceof Flatbed && !e.removed) for (const [id, u] of e.resv) h[id] = (h[id] ?? 0) + u;
    w.inv.held = h;
  }
  /** Trucks in or bound for an unloading bay `k` (reads the locks without making them: also for the interface). */
  private bayUse(w: World, k: string): number {
    const l = w.locks.m['z:' + k];
    return (l ? l.holders.length + l.queue.length : 0) + w.list.filter((e) => e instanceof Flatbed && !e.removed && e.bay === k && e.phase === 'toSite').length;
  }
  /** Why an order that is due has not set off: no room on the yard for the whole load, or no bay free ('' if neither). */
  orderHold(w: World, o: { material: Material; units: number; state: string; eta: number }): '' | 'yardFull' | 'bayFull' {
    if (o.state !== 'scheduled' || w.gm < o.eta) return '';
    if (!this.roomFor(w, o.material, o.units)) return 'yardFull';
    return Math.min(this.bayUse(w, 'unload'), this.bayUse(w, 'unload2')) > 0 ? 'bayFull' : '';
  }
  spawnDeliveries(w: World) {
    for (const o of w.inv.orders) {
      if (o.state !== 'scheduled' || w.gm < o.eta) continue;
      if (!w.isDeliveryTime()) continue;
      // the supplier holds the truck back until a bay is free: a queue inside the gate blocks the mixers
      if (Math.min(this.bayUse(w, 'unload'), this.bayUse(w, 'unload2')) > 0) { w.stats.flag('bayFull'); break; }
      // ... and until the whole load has room on the yard, held for it from the moment it sets off: nothing else takes
      // that room while it drives in, and it never stands in a bay waiting for room; meanwhile the orders of other
      // materials go ahead of it
      const room = this.roomFor(w, o.material, o.units);
      if (!room) { w.stats.flag('yardFull'); continue; }
      const f = new Flatbed();
      f.mat = o.material; f.units = o.units; f.order = o.id; f.resv = room;
      f.bay = this.bayUse(w, 'unload') <= this.bayUse(w, 'unload2') ? 'unload' : 'unload2';
      f.name = `平板貨車（${MATERIAL_LABEL[o.material]}）`;
      w.add(f);
      f.spawnAt(w, 'WN');
      o.truck = f.id; o.state = 'enroute';
      for (const [id, u] of room) w.inv.held[id] = (w.inv.held[id] ?? 0) + u;
    }
  }
  onFlatbedArrived(f: Flatbed) { void f; }
  flatbedWait(f: Flatbed) { return f.back ? '' : f.fullSince >= 0 ? 'yardFull' : f.units > 0 || f.parts.length > 0 ? 'unloading' : ''; }

  // ------------------------------------------------------------------ unloading
  planUnloads(w: World) {
    for (const e of w.list) {
      if (!(e instanceof Flatbed) || e.phase !== 'unloading' || e.back || (!e.tanker && (e.gate < 1 || e.strapRelease < 1))) continue;
      const committed = this.unloading(w, e);
      let left = e.units - committed;
      let slot = w.tasks.countBy((t) => t.type === 'unload' && t.d.truck === e.id);
      while (left > 0.01) {
        // the room held for this load since it set off, then any room left on the yard
        const hold = e.resv.find((r) => r[1] > 1e-6 && w.inv.stores[r[0]]);
        const pad = hold ? w.inv.stores[hold[0]] : this.padWithSpace(w, e.mat);
        if (!pad) {
          w.stats.flag('yardFull'); e.wait = 'yardFull';
          // a load that set off without room held for it (older saves): none for a while and nothing coming off the
          // bed, it takes the rest back rather than keep the bay from the other trucks
          if (e.fullSince < 0) e.fullSince = w.gm;
          else if (w.gm - e.fullSince > TAKE_BACK && committed < 0.01) this.takeBack(w, e);
          break;
        }
        e.fullSince = -1;
        const chunk = Math.min(left, e.mat === 'rebar' ? LIFT_CAP.rebar : 2);
        const u = hold ? Math.min(chunk, hold[1]) : Math.min(chunk, w.inv.space(pad, e.mat));
        if (hold) { hold[1] -= u; w.inv.held[pad.id] = Math.max(0, (w.inv.held[pad.id] ?? 0) - u); }
        pad.inbound[e.mat] += u;
        // long bars come off by crane while one works; without a crane the forklift takes everything
        const fork = w.list.some((x) => x.kind === 'forklift' && x.active);
        const useCrane = (e.mat === 'rebar' && this.craneCanReach(w, e, pad)) || !fork;
        if (useCrane) {
          w.tasks.add(w, { type: 'lift', prio: 6, kinds: ['towerCrane', 'mobileCrane'], x: e.x, z: e.z, zone: 'yard', b: '', label: `卸貨吊運 ${MATERIAL_LABEL[e.mat]}`, d: { from: { type: 'truck', id: e.id }, to: { type: 'store', id: pad.id }, mat: e.mat, units: u, unload: true } });
        } else {
          w.tasks.add(w, { type: 'unload', prio: 6, kinds: ['forklift'], x: e.x, z: e.z, zone: 'yard', b: '', label: `卸貨 ${MATERIAL_LABEL[e.mat]}`, d: { truck: e.id, to: pad.id, mat: e.mat, units: u, slot: slot++ } });
        }
        left -= u;
      }
      e.resv = e.resv.filter((r) => r[1] > 1e-6);
    }
  }
  /** A truck with no room on the yard for what is left on its bed takes it back (strapped down, it leaves with it);
   *  the rest comes again on a later truck, already paid for. */
  takeBack(w: World, f: Flatbed) {
    f.back = 1; f.resv = []; f.fullSince = -1;
    const o = w.inv.orders.find((q) => q.id === f.order);
    w.inv.orders.push({ id: w.inv.nextOrder++, material: f.mat, units: f.units, eta: w.gm + 35 + w.rng.range(0, 40), truck: 0, state: 'scheduled', auto: o?.auto ?? true });
    w.log(`材料場沒有空位，${MATERIAL_LABEL[f.mat]} ${+f.units.toFixed(2)} 載回，之後再送`, 'order', { e: f.id });
  }
  padWithSpace(w: World, m: Material): Store | null {
    let best: Store | null = null, bs = 0;
    for (const p of w.inv.pads(m)) { const s = w.inv.space(p, m); if (s > bs) { bs = s; best = p; } }
    return bs >= 0.99 ? best : null;
  }
  /** Forklift lifts `n` units (the top of the last stack) off the truck or store of task t. */
  forkPick(t: Task, n: number): number {
    const w = this.w!;
    if (t.type === 'unload') {
      const f = w.ent(t.d.truck) as Flatbed | undefined;
      const u = f ? Math.min(f.units, n) : 0;
      if (f) f.units -= u;
      return u;
    }
    const s = w.inv.stores[t.d.from];
    s.reserved[t.d.mat as Material] -= t.d.units;
    return w.inv.take(s, t.d.mat, Math.min(n, t.d.units));
  }
  forkPlace(t: Task, units: number, done = true) {
    const w = this.w!;
    const s = w.inv.stores[t.d.to];
    const dec = done ? Math.max(units, t.d.units - (t.d.placed ?? 0)) : units;
    t.d.placed = (t.d.placed ?? 0) + units;
    s.inbound[t.d.mat as Material] = Math.max(0, s.inbound[t.d.mat as Material] - dec);
    w.inv.put(s, t.d.mat, units);
    if (done) w.stats.count('forkMoves');
  }
  w: World | null = null;

  // ------------------------------------------------------------------ staging lifts
  setDemands(d: Demand[]) { this.demands = d; }
  /** Stores holding at least half a unit of `m` to spare: yard pads, and floors with more than their own unfinished
   *  work will use (and no open demand there). */
  sources(w: World, m: Material, exclude: string, ear: Map<string, number>): Store[] {
    const out: Store[] = [];
    for (const k in w.inv.stores) {
      const s = w.inv.stores[k];
      if (s.id === exclude) continue;
      if (this.spare(w, s, m, ear) < 0.5) continue;
      if (s.kind === 'stage' && this.demands.some((d) => d.store === s.id && d.mat === m)) continue;
      out.push(s);
    }
    return out;
  }
  /**
   * Facade panels on each floor still set aside for that floor's own unfinished facade (`stageId|facade`): they were
   * craned in before the deck above closed (Construction.preloadFor) and wait there for the fixers, so they are not
   * surplus to hand on to another floor. Derived from the work packages every pass, never stored.
   */
  earmarks(w: World): Map<string, number> {
    const ear = new Map<string, number>();
    for (const b of w.buildings) for (const id of b.wps) {
      const wp = w.wps[id], spec = WPS[wp.kind];
      if (wp.state === 'done' || spec.mat !== 'facade') continue;
      for (let k = 0; k < wp.items.length; k++) {
        if (wp.claim[k] !== 0) continue;
        const e = b.elems[wp.items[k]];
        const key = `stg:${b.id}:${w.construction.standLevel(b, wp, e)}|${spec.mat}`;
        ear.set(key, (ear.get(key) ?? 0) + spec.amt(e));
      }
    }
    return ear;
  }
  /** What can be taken from a store: everything unreserved on a yard pad, only the surplus on a floor. */
  spare(w: World, s: Store, m: Material, ear: Map<string, number>): number {
    const a = w.inv.available(s, m);
    return s.kind === 'stage' ? a - (ear.get(`${s.id}|${m}`) ?? 0) : a;
  }
  craneCanReach(w: World, a: { x: number; z: number }, b: { x: number; z: number }): boolean {
    for (const e of w.list) {
      if (e.kind === 'towerCrane') {
        const c = e as TowerCrane;
        const leaving = c.op?.kind === 'lower' || c.op?.kind === 'untie' || c.op?.kind === 'dismantle';
        if (c.operational() && !leaving && c.reach(a) && c.reach(b)) return true;
      }
      if (e.kind === 'mobileCrane' && (e.state === 'ready' || e.state === 'setup')) { const c = e as any; if (c.reach(a) && c.reach(b)) return true; }
    }
    return false;
  }
  /**
   * Material to the floors. A crane only lands on (or picks from) a floor landing with open sky above it
   * (src/sim/landing.ts). What a floor needs after the deck above has closed over it is craned in beforehand
   * (Construction.preloadFor); hand carrying through the hoist / stairs covers the rest — stripped formwork turned over
   * to the working deck or back to the yard, and whatever did not make it in before the landing closed.
   */
  planLifts(w: World) {
    // lifts still waiting for a crane whose floor landing has since closed over (or whose crane has departed): hand
    // delivery takes over on the next pass
    const anyCrane = w.list.some((e) => (e.kind === 'towerCrane' && (e as TowerCrane).operational() && !((e as TowerCrane).op?.kind === 'lower' || (e as TowerCrane).op?.kind === 'untie' || (e as TowerCrane).op?.kind === 'dismantle')) || (e.kind === 'mobileCrane' && (e.state === 'ready' || e.state === 'setup')));
    for (const t of w.tasks.list()) if (t.type === 'lift' && t.state === 'pending' && !t.d.unload && !t.d.op && (!liftLandingsOpen(w, t) || !anyCrane)) this.liftFailed(t);
    // deliveries not yet picked up to a deck now kept clear for its pour (landing.ts deckHold): called off
    for (const t of w.tasks.list()) {
      if (t.state !== 'pending' || (t.type !== 'lift' && t.type !== 'carry') || t.d.unload) continue;
      const to = w.inv.stores[t.type === 'lift' ? (t.d.to.type === 'store' ? t.d.to.id : '') : t.d.to];
      if (to && deckHold(w, to)) this.liftFailed(t);
    }
    const ear = this.earmarks(w);
    const spare = (s: Store, m: Material) => this.spare(w, s, m, ear);
    const open = w.tasks.countBy((t) => t.type === 'lift' && !t.d.unload);
    let made = 0;
    /** Crane lifts from `srcs` (in order) into `st`; returns the need still uncovered. */
    const byCrane = (st: Store, m: Material, need: number, prio: number, srcs: Store[]): number => {
      for (const src of srcs) {
        while (need > 1e-6 && made < 6 && open <= 10) {
          const space = st.cap - w.inv.total(st) - w.inv.totalIn(st);
          if (space < 0.5) return need;
          const u = Math.min(LIFT_CAP[m], Math.ceil(need * 2) / 2, spare(src, m), space);
          if (u < 0.25) break;
          src.reserved[m] += u; st.inbound[m] += u;
          w.tasks.add(w, { type: 'lift', prio, kinds: ['towerCrane', 'mobileCrane'], x: src.x, z: src.z, zone: st.b, b: st.b, label: `吊運 ${MATERIAL_LABEL[m]} → ${w.storeLabel(st)}`, d: { from: { type: 'store', id: src.id }, to: { type: 'store', id: st.id }, mat: m, units: u } });
          need -= u; made++;
        }
      }
      return need;
    };
    const sorted = [...this.demands].sort((a, b) => b.prio - a.prio);
    for (const d of sorted) {
      const st = w.inv.stores[d.store]; if (!st) continue;
      if (!handLanding(w, st)) continue;   // no floor under that landing yet
      if (deckHold(w, st)) continue;       // a deck about to be poured, or setting, takes nothing
      const m = d.mat;
      let need = d.units - st.stock[m] - st.inbound[m];
      if (need <= 1e-6) continue;          // any shortfall (a 0.05 cut-off deadlocked on float residue)
      const pads = w.inv.pads(m).filter((p) => w.inv.available(p, m) >= 0.5).sort((a, b) => w.inv.available(b, m) - w.inv.available(a, m));
      if (m === 'mep' || m === 'blocks') {
        // light materials are always hand-carried via the hoist / stairs
        if (!pads.length) { w.stats.flag('yardEmpty'); continue; }
        this.planCarries(w, st, m, need, d.prio, 2, pads, ear);
        continue;
      }
      // surplus on this building's other floors, nearest floor first
      const floors = this.sources(w, m, st.id, ear).filter((s) => s.kind === 'stage' && s.b === st.b && handLanding(w, s))
        .sort((a, b) => Math.abs(a.level - st.level) - Math.abs(b.level - st.level) || (a.id < b.id ? -1 : 1));
      if (!craneLanding(w, st)) {
        // a floor closed over by the deck above, short of what was craned in before: the rest comes by hand
        if (!floors.length && !pads.length) { w.stats.flag(m === 'formwork' ? 'formwork' : 'yardEmpty'); continue; }
        this.planCarries(w, st, m, need, d.prio, 3, [...floors, ...pads], ear);
        continue;
      }
      const crane = this.sources(w, m, st.id, ear).filter((s) => craneLanding(w, s) && this.craneCanReach(w, s, st));
      crane.sort((a, b) => Math.hypot(a.x - st.x, a.z - st.z) - Math.hypot(b.x - st.x, b.z - st.z));
      const closed = floors.filter((s) => !craneLanding(w, s));
      if (!crane.length && !closed.length) {
        if (!anyCrane && (floors.length || pads.length)) {
          // after the tower crane departs, open roofs / slabs still receive materials by hand via the hoist & stairs
          this.planCarries(w, st, m, need, d.prio, 3, [...floors, ...pads], ear);
          continue;
        }
        w.stats.flag(m === 'formwork' ? 'formwork' : 'yardEmpty');
        continue;
      }
      // surplus on open floors by crane, surplus turned over by hand from closed floors (a few carriers at a time),
      // the rest from the yard by crane
      need = byCrane(st, m, need, d.prio, crane.filter((s) => s.kind === 'stage'));
      need = this.planCarries(w, st, m, need, d.prio, 3, closed, ear);
      byCrane(st, m, need, d.prio, crane.filter((s) => s.kind !== 'stage'));
    }
    // surplus formwork on finished floors goes back to the yard (and from there on to the other buildings): by crane
    // from an open landing when nothing needs formwork; by hand from a closed floor once its own building has no more
    // formwork work, or when the yard has run dry while another building waits for formwork
    const fwDemand = this.demands.filter((d) => d.mat === 'formwork');
    const fwLeft = new Set<string>();
    for (const b of w.buildings) if (b.wps.some((id) => w.wps[id].state !== 'done' && WPS[w.wps[id].kind].mat === 'formwork')) fwLeft.add(b.id);
    const yardDry = w.inv.pads('formwork').reduce((a, p) => a + w.inv.available(p, 'formwork'), 0) < 1;
    let returned = false;
    for (const k in w.inv.stores) {
      const s = w.inv.stores[k];
      if (s.kind !== 'stage' || spare(s, 'formwork') < 1 || !handLanding(w, s)) continue;
      const pad = this.padWithSpace(w, 'formwork');
      if (!pad) break;
      if (!craneLanding(w, s)) {
        if (fwLeft.has(s.b) && !(yardDry && fwDemand.some((d) => w.inv.stores[d.store]?.b !== s.b))) continue;
        if (w.tasks.countBy((t) => t.type === 'carry' && t.d.from === s.id) >= 2) continue;
        this.planCarries(w, pad, 'formwork', spare(s, 'formwork'), 1, 4, [s], ear);
        continue;
      }
      if (returned || made > 0 || open >= 4 || fwDemand.length || !this.craneCanReach(w, s, pad)) continue;
      const u = Math.min(2, spare(s, 'formwork'), w.inv.space(pad, 'formwork'));
      if (u < 1) continue;
      s.reserved.formwork += u; pad.inbound.formwork += u;
      w.tasks.add(w, { type: 'lift', prio: 1, kinds: ['towerCrane', 'mobileCrane'], x: s.x, z: s.z, zone: s.b, b: s.b, label: `模板回收 → 材料場`, d: { from: { type: 'store', id: s.id }, to: { type: 'store', id: pad.id }, mat: 'formwork', units: u } });
      returned = true;
    }
    this.planScaffoldLifts(w);
  }
  /** Spawn a tied steel scaffold bundle on the intact (e.lv - 1) scaffold deck after dismantling an upper bay. */
  spawnScafBundle(w: World, b: Building, e: Elem) {
    if (e.lv < 2) return;
    const p = scaffoldBundleSpot(b, e);
    this.scafBundles.push({
      id: this.nextBundle++, b: b.id, lv: e.lv,
      x: p.x, y: p.y, z: p.z, yaw: p.yaw,
      state: 'wait', taskId: 0, bornT: w.gm,
    });
  }
  /** True while a dismantled scaffold bundle from storey (lowerLv + 1) is still waiting on lowerLv's scaffold deck. */
  hasWaitingScafBundle(bId: string, lowerLv: number): boolean {
    return this.scafBundles.some((sb) => sb.b === bId && sb.lv === lowerLv + 1 && sb.state === 'wait');
  }
  /** Clear ground-stacked scaffold bundles for a building once site cleanup finishes. */
  clearGroundScafBundles(bId: string) {
    this.scafBundles = this.scafBundles.filter((sb) => !(sb.b === bId && sb.state === 'ground'));
  }
  private scafDropSpot(w: World, bId: string, from: { x: number; z: number }): { x: number; y: number; z: number } | null {
    const cands = SCAF_DROPS[bId] ?? [];
    const grounded = this.scafBundles.filter((sb) => sb.b === bId && sb.state === 'ground').length;
    const layer = grounded % 4;
    const shift = Math.floor(grounded / 4) * 1.4;
    for (const [cx, cz] of cands) {
      const gx = cx + shift, gz = cz;
      if (w.isRoadAt(gx, gz) || !w.nav.passable(gx, gz, 0)) continue;
      if (!this.craneCanReach(w, from, { x: gx, z: gz })) continue;
      return { x: gx, y: w.groundY(gx, gz) + layer * 0.36, z: gz };
    }
    return null;
  }
  private planScaffoldLifts(w: World) {
    for (const sb of this.scafBundles) {
      if (sb.state !== 'wait') continue;
      if (sb.taskId && w.tasks.get(sb.taskId)) continue;
      sb.taskId = 0;
      const drop = this.scafDropSpot(w, sb.b, sb);
      if (drop) {
        const t = w.tasks.add(w, {
          type: 'lift', prio: 2.5, kinds: ['towerCrane', 'mobileCrane'],
          x: sb.x, z: sb.z, zone: sb.b, b: sb.b,
          label: `吊卸外架束（${sb.b}棟 ${sb.lv}F）→ 地面`,
          d: {
            from: { type: 'point', x: sb.x, y: sb.y + 0.08, z: sb.z, b: sb.b, lv: sb.lv - 1, bundleId: sb.id, yaw: sb.yaw },
            to: { type: 'point', x: drop.x, y: drop.y, z: drop.z },
            mat: 'scaffold', units: 1, bundleId: sb.id,
          },
        });
        sb.taskId = t.id;
      } else if (w.gm - sb.bornT > 25) {
        // Fallback when no crane can reach this building: move bundle down by hand so scaffoldDown never deadlocks
        const fallback = SCAF_DROPS[sb.b]?.[0];
        if (fallback) {
          const grounded = this.scafBundles.filter((x) => x.b === sb.b && x.state === 'ground').length;
          sb.x = fallback[0]; sb.z = fallback[1]; sb.y = w.groundY(sb.x, sb.z) + (grounded % 4) * 0.36;
        }
        sb.state = 'ground'; sb.taskId = 0;
      }
    }
  }
  /**
   * Hand deliveries — a laborer per unit, through the hoist / stairs — from `srcs` (in order) into `st`, with at most
   * `max` carries to `st` under way at once. Returns the need still uncovered.
   */
  planCarries(w: World, st: Store, m: Material, need: number, prio: number, max: number, srcs: Store[], ear: Map<string, number>): number {
    let open = w.tasks.countBy((t) => t.type === 'carry' && t.d.to === st.id);
    for (const src of srcs) {
      while (need > 1e-6 && open < max) {
        const u = Math.min(1, Math.ceil(need * 2) / 2, this.spare(w, src, m, ear), w.inv.space(st, m));
        if (u < 0.25) break;
        src.reserved[m] += u; st.inbound[m] += u;
        const b = src.kind === 'stage' ? src.b : st.b;
        w.tasks.add(w, { type: 'carry', prio: prio - 0.5, kinds: ['worker'], trade: 'laborer', x: src.x, z: src.z, y: src.kind === 'stage' ? src.y : 0, zone: b, b, label: `搬運 ${MATERIAL_LABEL[m]} → ${w.storeLabel(st)}`, d: { from: src.id, to: st.id, mat: m, units: u } });
        need -= u; open++;
      }
      if (need <= 1e-6 || open >= max) break;
    }
    return need;
  }
  /**
   * A deck whose pour is due is cleared first: what still stands on its landing (the rebar and formwork left over
   * from the work on it) goes back to the nearest yard pad or laydown with room for it — by crane while the landing is
   * open to the sky and a crane reaches both ends, by hand otherwise. The pour waits for it (Construction, 'deckClear').
   */
  clearDecks(w: World) {
    for (const k in w.inv.stores) {
      const s = w.inv.stores[k];
      if (s.kind !== 'stage' || deckHold(w, s) !== 'pour') continue;
      const b = w.bmap[s.b], prio = 6 + b.priority;
      for (const m of MATERIALS) {
        let left = w.inv.available(s, m);
        if (left <= DECK_EMPTY) continue;
        const pads = [...w.inv.pads(m), ...w.inv.pads(m, 'laydown')].filter((p) => w.inv.space(p, m) > DECK_EMPTY)
          .sort((a, c) => Math.hypot(a.x - s.x, a.z - s.z) - Math.hypot(c.x - s.x, c.z - s.z) || (a.id < c.id ? -1 : 1));
        if (!pads.length) { w.stats.flag('yardFull'); continue; }
        const crane = craneLanding(w, s) ? pads.filter((p) => craneLanding(w, p) && this.craneCanReach(w, s, p)) : [];
        for (const p of crane) {
          while (left > DECK_EMPTY) {
            const u = Math.min(LIFT_CAP[m], left, w.inv.space(p, m));
            if (u <= DECK_EMPTY) break;
            s.reserved[m] += u; p.inbound[m] += u; left -= u;
            w.tasks.add(w, { type: 'lift', prio, kinds: ['towerCrane', 'mobileCrane'], x: s.x, z: s.z, zone: s.b, b: s.b, label: `清空澆置面 ${MATERIAL_LABEL[m]} → ${w.storeLabel(p)}`, d: { from: { type: 'store', id: s.id }, to: { type: 'store', id: p.id }, mat: m, units: u } });
          }
        }
        if (left <= DECK_EMPTY) continue;
        // no crane for it: carried off by hand, a few carriers at a time
        let open = w.tasks.countBy((t) => t.type === 'carry' && t.d.from === s.id);
        for (const p of pads) {
          while (left > DECK_EMPTY && open < 3) {
            const u = Math.min(1, left, w.inv.space(p, m));
            if (u <= DECK_EMPTY) break;
            s.reserved[m] += u; p.inbound[m] += u; left -= u; open++;
            w.tasks.add(w, { type: 'carry', prio: prio - 0.5, kinds: ['worker'], trade: 'laborer', x: s.x, z: s.z, y: s.y, zone: s.b, b: s.b, label: `清空澆置面 搬運 ${MATERIAL_LABEL[m]} → ${w.storeLabel(p)}`, d: { from: s.id, to: p.id, mat: m, units: u } });
          }
        }
      }
    }
  }
  // ------------------------------------------------------------------ lift callbacks
  onLiftAssigned(t: Task) {
    const w = this.w!;
    if (t.d.op) return;   // a crane operation's lift: its own erection crew does the rigging
    const p = this.liftPickLoc(w, t);
    w.tasks.add(w, { type: 'rig', prio: 9, kinds: ['worker'], trade: 'laborer', x: p.x, z: p.z, zone: '', b: p.b ?? '', label: '吊掛作業', d: { lift: t.id, ...p } });
  }
  liftPickLoc(w: World, t: Task): { mode: 'g' | 'b'; x: number; z: number; b?: string; level?: number } {
    if (t.d.from.type === 'point') {
      const f = t.d.from;
      const ry = f.yaw ?? 0;
      const rx = f.x + Math.cos(ry) * 0.95, rz = f.z - Math.sin(ry) * 0.95;
      return f.b !== undefined ? { mode: 'b', b: f.b, level: f.lv ?? 0, x: rx, z: rz } : { mode: 'g', x: rx, z: rz };
    }
    if (t.d.from.type === 'truck') {
      const f = w.ent(t.d.from.id) as Vehicle; const rx = -Math.cos(f.yaw), rz = Math.sin(f.yaw);
      return { mode: 'g', x: f.x + rx * 2.4, z: f.z + rz * 2.4 };
    }
    const s = w.inv.stores[t.d.from.id];
    if (s.kind === 'stage') return { mode: 'b', b: s.b, level: s.level, x: s.x + 1.6, z: s.z + 0.8 };
    const [pw] = PAD_SIZE[s.material || 'mep'];
    return { mode: 'g', x: s.x + pw / 2 + 0.9, z: s.z + 1.6 };
  }
  riggerReady(t: Task): boolean {
    const w = this.w!;
    if (t.d.op) return opRigReady(w, t);
    const rig = w.tasks.list().find((r) => r.type === 'rig' && r.d.lift === t.id);
    if (!rig) { this.onLiftAssigned(t); return false; }
    return rig.state === 'executing';
  }
  riggerDone(t: Task) {
    const w = this.w!;
    if (t.d.op) { opRigDone(w, t); return; }
    const rig = w.tasks.list().find((r) => r.type === 'rig' && r.d.lift === t.id);
    if (rig) { rig.d.released = true; }
  }
  pickLoad(t: Task): number {
    const w = this.w!;
    if (t.d.part) { partPicked(w, t); return 1; }
    if (t.d.from.type === 'point') {
      const sb = this.scafBundles.find((x) => x.id === t.d.bundleId);
      if (sb) sb.state = 'lifting';
      return t.d.units;
    }
    if (t.d.from.type === 'truck') {
      const f = w.ent(t.d.from.id) as Flatbed | undefined;
      const u = f ? Math.min(f.units, t.d.units) : 0;
      if (f) f.units -= u;
      return u;
    }
    const s = w.inv.stores[t.d.from.id];
    s.reserved[t.d.mat as Material] = Math.max(0, s.reserved[t.d.mat as Material] - t.d.units);
    return w.inv.take(s, t.d.mat, t.d.units);
  }
  dropLoad(t: Task, units: number) {
    const w = this.w!;
    if (t.d.part) { partDropped(w, t); w.stats.count('partLifts'); return; }
    if (t.d.to.type === 'point') {
      const sb = this.scafBundles.find((x) => x.id === t.d.bundleId);
      if (sb) {
        sb.state = 'ground'; sb.taskId = 0;
        sb.x = t.d.to.x; sb.y = t.d.to.y; sb.z = t.d.to.z;
      }
      w.stats.count('lifts');
      return;
    }
    const s = w.inv.stores[t.d.to.id];
    s.inbound[t.d.mat as Material] = Math.max(0, s.inbound[t.d.mat as Material] - t.d.units);
    w.inv.put(s, t.d.mat, units);
    w.stats.count('lifts');
  }
  liftFailed(t: Task) {
    const w = this.w!;
    this.unreserve(w, t);
    w.tasks.cancel(w, t);
  }
  unreserve(w: World, t: Task) {
    if (t.d.unreserved) return;
    t.d.unreserved = true;
    if (t.type === 'lift' && t.d.bundleId) {
      const sb = this.scafBundles.find((x) => x.id === t.d.bundleId);
      if (sb) { sb.taskId = 0; if (sb.state !== 'ground') sb.state = 'wait'; }
    }
    if (t.type === 'lift' || t.type === 'transfer') {
      const from = t.type === 'lift' ? (t.d.from.type === 'store' ? w.inv.stores[t.d.from.id] : null) : w.inv.stores[t.d.from];
      const to = t.type === 'lift' ? (t.d.to.type === 'store' ? w.inv.stores[t.d.to.id] : null) : w.inv.stores[t.d.to];
      const m = t.d.mat as Material;
      if (from && t.state !== 'executing' && t.state !== 'completing') from.reserved[m] = Math.max(0, from.reserved[m] - t.d.units);
      if (to) to.inbound[m] = Math.max(0, to.inbound[m] - t.d.units);
    }
    if (t.type === 'carry') { const f = w.inv.stores[t.d.from], to = w.inv.stores[t.d.to]; if (f && !t.d.picked) f.reserved[t.d.mat as Material] = Math.max(0, f.reserved[t.d.mat as Material] - t.d.units); if (to) to.inbound[t.d.mat as Material] = Math.max(0, to.inbound[t.d.mat as Material] - t.d.units); }
    if (t.type === 'unload') { const to = w.inv.stores[t.d.to]; if (to) to.inbound[t.d.mat as Material] = Math.max(0, to.inbound[t.d.mat as Material] - t.d.units); }
  }

  // ------------------------------------------------------------------ concrete
  startPour(w: World, wp: WP): PourJob | null {
    const b = w.bmap[wp.b];
    if (Object.values(this.jobs).some((j) => j.wp === wp.id)) return null;
    const blinding = wp.kind === 'blinding';
    const flag = blinding ? F.BLIND : F.CONC;
    const elems = [...wp.items].filter((id) => !(b.elems[id].st & flag)).sort((a, c) => {
      const A = b.elems[a], C = b.elems[c]; return A.x - C.x || A.z - C.z;
    });
    // pour order: beams / ground beams before slabs / raft bays, retreating from farthest to nearest the pump
    const st = zoneById.get(b.def.pumpStation)!.pose;
    elems.sort((a, c) => {
      const A = b.elems[a], C = b.elems[c];
      const ga = A.t === 'gbeam' || A.t === 'beam' ? 0 : 1, gc = C.t === 'gbeam' || C.t === 'beam' ? 0 : 1;
      return ga - gc || Math.hypot(C.x - st.x, C.z - st.z) - Math.hypot(A.x - st.x, A.z - st.z);
    });
    const blindVol = (e: { t: string; w: number; d: number }) => e.t === 'gbeam' ? Math.max(e.w, e.d) * 0.6 * 0.06 : e.w * e.d * 0.08;
    const need = elems.reduce((s, id) => {
      const e = b.elems[id];
      const vol = blinding ? blindVol(e) : e.vol;
      const fill = blinding ? e.bFill : e.fill;
      return s + vol * (1 - fill);
    }, 0) + 0.3;
    const job: PourJob = { id: this.nextJob++, wp: wp.id, b: wp.b, station: b.def.pumpStation, mixStation: b.def.mixerStation, elems, cur: 0, need, ordered: 0, poured: 0, pump: 0, pumpReady: false, mixers: [], crewTasks: [], state: 'waitPump', lastDispatch: -999, waitReason: 'noPump', lvl: WPS[wp.kind].stand(wp.lv, b.base, b.top), blinding };
    this.jobs[job.id] = job;
    w.tasks.add(w, { type: 'pour', prio: 7 + b.priority, kinds: ['pump'], x: st.x, z: st.z, zone: wp.b, b: wp.b, label: `${b.id}棟 ${WPS[wp.kind].label}`, d: { job: job.id } });
    const crewN = WPS[wp.kind].crew;
    for (let k = 0; k < crewN; k++) {
      const ct = w.tasks.add(w, { type: 'pourCrew', prio: 7 + b.priority, kinds: ['worker'], trade: 'concrete', x: b.def.staging.x, z: b.def.staging.z, zone: wp.b, b: wp.b, label: '混凝土澆置作業', d: { job: job.id, k } });
      job.crewTasks.push(ct.id);
    }
    w.log(`${b.def.name} ${WPS[wp.kind].label}（${wp.lv}F/${wp.zn + 1}區）開始調度 ${need.toFixed(1)} m³`, 'info', { b: b.id });
    return job;
  }
  pourTarget(job: PourJob): { x: number; y: number; z: number } | null {
    const w = this.w!;
    const b = w.bmap[job.b];
    const id = job.elems[Math.min(job.cur, job.elems.length - 1)];
    const e = b.elems[id]; if (!e) return null;
    if (isPaintPourElem(e.t)) {
      const cur = pourCursor(b, e, job.blinding ? e.bFill : e.fill, !!job.blinding);
      if (cur) return { x: cur.x, y: cur.y, z: cur.z };
    }
    const y = e.t === 'col' || e.t === 'wall' || e.t === 'coreWall' ? b.levelY(e.lv) - 0.2 : e.t === 'stair' ? b.levelY(e.lv - 1) + b.storeyH(e.lv) * e.fill : b.levelY(e.lv);
    return { x: e.x, y, z: e.z };
  }
  crewPresent(w: World, job: PourJob): number {
    let n = 0;
    for (const id of job.crewTasks) { const t = w.tasks.get(id); if (t && t.state === 'executing') n++; }
    return n;
  }
  /** Sends the next mixer to a pour once its interval is up (the plant's dispatching), with at most MIXERS_OUT loaded
   *  at a time. */
  dispatchMixers(w: World) {
    for (const k in this.jobs) {
      const job = this.jobs[k];
      if (job.state === 'done') continue;
      const t = w.tasks.list().find((x) => x.type === 'pour' && x.d.job === job.id);
      if (t && t.agent) { job.pump = t.agent; if (job.state === 'waitPump') job.state = 'active'; }
      if (!job.pump) { job.waitReason = 'noPump'; continue; }
      job.mixers = job.mixers.filter((id) => { const m = w.ent(id); return m && !m.removed; });
      const live = job.mixers.filter((id) => { const m = w.ent(id) as Mixer; return m.load > 0.01; }).length;
      if (job.ordered < job.need - 0.01 && live < MIXERS_OUT && w.gm - job.lastDispatch >= w.settings.concreteInterval && w.isDeliveryTime()) {
        const vol = Math.min(MIXER_CAPACITY, job.need - job.ordered);
        const cost = vol * CONCRETE_COST_M3;
        w.inv.pay(w.gm, cost, 'concrete', `混凝土 ${vol.toFixed(1)} m³`);
        const m = new Mixer();
        m.load = vol; m.job = job.id; m.name = `預拌車 #${w.stats.n('mixers') + 1}`;
        w.add(m); m.spawnAt(w, w.rng.chance(0.5) ? 'NE' : 'EN');
        job.mixers.push(m.id); job.ordered += vol; job.lastDispatch = w.gm;
        w.stats.count('mixers');
      }
    }
  }
  /** Per-tick concrete flow simulation. */
  tickPours(w: World, dt: number) {
    for (const k in this.jobs) {
      const job = this.jobs[k];
      if (job.state === 'done') { continue; }
      const pump = job.pump ? (w.ent(job.pump) as PumpTruck | undefined) : undefined;
      if (pump) pump.flow = 0;
      if (!pump || !job.pumpReady) { job.waitReason = 'noPump'; continue; }
      const crew = this.crewPresent(w, job);
      const docked = job.mixers.map((id) => w.ent(id) as Mixer).filter((m) => m && m.phase === 'ready' && m.load > 0.01);
      for (const m of job.mixers.map((id) => w.ent(id) as Mixer)) if (m) m.discharging = 0;
      if (crew < Math.min(2, job.crewTasks.length)) { job.waitReason = 'noCrew'; continue; }
      if (!docked.length) { job.waitReason = job.ordered < job.need ? 'noMixer' : 'noMixer'; continue; }
      const tgt = this.pourTarget(job);
      if (!pump.atPourTarget(tgt)) { job.waitReason = ''; continue; }
      job.waitReason = '';
      const m = docked[0];
      const b = w.bmap[job.b];
      const e = b.elems[job.elems[job.cur]];
      const rate = PUMP_RATE * (w.weather.rain > 0.6 ? 0.7 : 1);
      const vol = job.blinding ? (e.t === 'gbeam' ? Math.max(e.w, e.d) * 0.6 * 0.06 : e.w * e.d * 0.08) : e.vol;
      const fill = job.blinding ? e.bFill : e.fill;
      const take = Math.min(rate * dt, m.load, vol * (1 - fill));
      m.load -= take; m.discharging = 1; pump.flow = 1;
      const nextFill = fill + take / vol;
      if (job.blinding) e.bFill = nextFill; else e.fill = nextFill;
      job.poured += take;
      const finished = nextFill >= 0.999 || vol * (1 - nextFill) < 0.005;
      // Paint-poured elements are rendered live by ActivePourView; only rebuild static building meshes on start/finish (or vertical col/wall).
      if (!isPaintPourElem(e.t) || fill === 0 || finished) b.version++;
      if (finished) {
        if (job.blinding) { e.bFill = 1; e.st |= F.BLIND; e.bPourT = w.gm; }
        else { e.fill = 1; e.st |= F.CONC; e.pourT = w.gm; }
        job.cur++;
        if (job.cur >= job.elems.length) this.finishJob(w, job);
        else if (!pump.atPourTarget(this.pourTarget(job))) pump.flow = 0;
      }
    }
  }
  finishJob(w: World, job: PourJob) {
    job.state = 'done';
    for (const id of job.crewTasks) { const t = w.tasks.get(id); if (t) w.tasks.complete(w, t); }
    const wp = w.wps[job.wp];
    w.construction.finishWP(w, wp);
    w.stats.add('concrete', job.poured);
    delete this.jobs[job.id];
    // the pump task keeps running until folded (it notices the job is gone)
  }


  // ------------------------------------------------------------------ parking
  /** `leaveStock`: a truck waiting for its next job may not idle at the stockpile entrance (its
   *  tail stands on the road there) — it moves on to a parking bay. */
  /** Send a vehicle to a parking bay, which is assigned to it before it sets off (so it never
   *  arrives to find the bay taken and waits on the road). No free bay: with `fallback`, the edge of
   *  the stockpile area; without, nothing is planned and false is returned (the caller decides). */
  /** Park an idle concrete pump at pumpA (away from R4/pit haul routes) instead of taking dump-truck
   *  parking bays or the stockpile; extra pumps fall back to other free pump stations. */
  parkPump(v: Vehicle): boolean {
    const w = this.w!;
    // a station on the edge of a pit being backfilled stands where the loader tips: an idle pump waits elsewhere
    // (it comes back for that building's pours, and the loader works round it meanwhile)
    const clear = (id: string) => w.findWP(id.slice(4), 'backfill')?.state !== 'active';
    if (v.zoneId === 'pumpA' && clear('pumpA')) return true;
    // pumpB stands right beside pit B's entrance strip: never idle a pump there until B's backfill is complete (T9)
    const safe = (id: string) => (id === 'pumpA' || !!w.earth.pits[id.slice(4)]?.done)
      && clear(id)
      && (id !== 'pumpB' || w.findWP('B', 'backfill')?.state === 'done');
    for (const p of ['pumpA', 'pumpD', 'pumpC', 'pumpB']) {
      if (!safe(p)) continue;
      if (v.zoneId === p) return true;
      const key = 'z:' + p, l = w.locks.get(key, 1);
      if (l.holders.length || l.queue.length) continue;
      w.locks.acquire(key, v.id); if (!v.held.includes(key)) v.held.push(key);
      if (v.plan(w, { zone: p })) return true;
      v.releaseLock(w, key);
    }
    // nowhere clear to go: it stays at its station (the truck bays are too short for it, it would stand in the road)
    if (v.zoneId === 'pumpA') return true;
    return this.parkVehicle(v, true, false);
  }
  parkVehicle(v: Vehicle, leaveStock = false, _fallback = false): boolean {
    const w = this.w!;
    if (v.zoneId.startsWith('park') || (v.zoneId === 'stockpile' && !leaveStock)) return true;
    for (const p of ['park1', 'park2', 'park3']) {
      const key = 'z:' + p, l = w.locks.get(key, 1);
      if (l.holders.length || l.queue.length) continue;
      w.locks.acquire(key, v.id); if (!v.held.includes(key)) v.held.push(key);
      if (v.plan(w, { zone: p })) return true;
      v.releaseLock(w, key);
    }
    return false;
  }

  // ------------------------------------------------------------------ loader ↔ trucks
  /**
   * Where a truck stands to be loaded from the stockpile (docs/EARTHWORK.md, load-out): on the open ground south of
   * the pile, along the east fence, cab north, so the loader works a V between the pile's south face and the bed:
   * backing out of the face and turning about a quarter turn on the way, then forward to the truck's west side
   * (with the truck square to the face, the loader would have to turn right round, which the strip between R3 and
   * the fence has no room for at its turning radius). The truck gets there round a loop through the open ground
   * further south (`lead`, then `loop`), clear of the lay-by (park1) south of it: no turning round on the spot.
   */
  loaderTruckSpot() {
    return {
      x: 60.6, z: 7, lead: { x: 55.1, z: 5.6 },
      loop: [{ x: 55.1, z: 3.6 }, { x: 55.9, z: 1.7 }, { x: 57.85, z: 0.85 }, { x: 59.8, z: 1.7 }, { x: 60.6, z: 3.6 }, { x: 60.6, z: 7 }],
    };
  }
  loaderTruck(loader: Entity): DumpTruck | null {
    const w = this.w!;
    for (const e of w.list) {
      if (!(e instanceof DumpTruck) || !e.taskId) continue;
      const t = w.tasks.get(e.taskId);
      if (t && t.type === 'haul' && t.d.src === 'stock' && e.phase === 'loading' && !e.loaded) return e;
    }
    // request a truck
    if (!w.tasks.countBy((t) => t.type === 'haul' && t.d.src === 'stock')) {
      w.tasks.add(w, { type: 'haul', prio: 3, kinds: ['dumpTruck'], x: 57, z: 18, zone: '', b: '', label: '土方外運', d: { src: 'stock', loader: loader.id } });
    }
    return null;
  }
  /** Executing pour-crew worker responsible for steering / moving the concrete delivery pipe (prefers k = 0). */
  hoseOperator(w: World, job: PourJob): Worker | null {
    let best: Worker | null = null, bestK = Infinity;
    for (const id of job.crewTasks) {
      const t = w.tasks.get(id);
      if (!t || t.state !== 'executing' || !t.agent) continue;
      const e = w.ent(t.agent);
      if (!e || !this.isWorker(e) || !e.onSite || e.inHoist || e.mode !== 'b' || e.bId !== job.b) continue;
      const k = t.d.k ?? 0;
      if (k < bestK) { bestK = k; best = e; }
    }
    return best;
  }
  /** Standing / walking spot right beside the live delivery pipe nozzle, clamped inside the building slab. */
  hoseHoldSpot(job: PourJob, lx: number, lz: number): { x: number; z: number } {
    const r = this.w!.bmap[job.b].rect;
    const xMin = r.x0 + 0.55, xMax = r.x1 - 0.55, zMin = r.z0 + 0.55, zMax = r.z1 - 0.55;
    const cx = (r.x0 + r.x1) * 0.5, cz = (r.z0 + r.z1) * 0.5;
    const dx = cx - lx, dz = cz - lz, d = Math.hypot(dx, dz) || 1;
    return { x: clamp(lx + (dx / d) * 0.72, xMin, xMax), z: clamp(lz + (dz / d) * 0.72, zMin, zMax) };
  }
  /** Concrete pour: worker lookup helper. */
  crewSpot(job: PourJob, k: number): { x: number; z: number; lookX: number; lookZ: number } {
    const w = this.w!;
    const b = w.bmap[job.b];
    const e = b.elems[job.elems[Math.min(job.cur, job.elems.length - 1)]];
    if (isPaintPourElem(e.t)) {
      const s = pourCrewSpot(b, e, job.blinding ? e.bFill : e.fill, !!job.blinding, k);
      if (s) return s;
    }
    const r = b.rect;
    const xMin = r.x0 + 0.55, xMax = r.x1 - 0.55, zMin = r.z0 + 0.55, zMax = r.z1 - 0.55;
    if (k === 0) {
      const s = this.hoseHoldSpot(job, e.x, e.z);
      return { x: s.x, z: s.z, lookX: e.x, lookZ: e.z };
    }
    const a = k * 2.1 + w.t * 0.05;
    return {
      x: clamp(e.x + Math.cos(a) * 1.35, xMin, xMax),
      z: clamp(e.z + Math.sin(a) * 1.35, zMin, zMax),
      lookX: e.x, lookZ: e.z,
    };
  }
  isWorker(e: Entity): e is Worker { return e.kind === 'worker'; }
}
void Forklift;
