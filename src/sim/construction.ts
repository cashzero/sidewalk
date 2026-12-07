// Construction management: drives the work-package dependency graph, generates
// element tasks for crews, computes floor staging demand and progress payments.
import type { World } from './world.ts';
import type { Task } from './tasks.ts';
import { F, WPS, CURE_TIME, type WP, type Elem, type Building, type WPKind } from './building.ts';
import { CONCRETE_COST_M3, CRANE_FEE, CURE_SLAB_STRIP, LOT, MATERIALS, TS, type Material } from './config.ts';
import { SURF, TW } from './terrain.ts';
import type { Demand } from './logistics.ts';
import type { Worker, Loc } from './agents/worker.ts';
import type { Store } from './inventory.ts';
import { bRect } from './layout.ts';
import { DECK_EMPTY, deckHold, deckLoad, landingElems, landingState, liftsAtLanding } from './landing.ts';
import { hash2 } from '../core/rng.ts';
import { approach } from '../core/math.ts';
import { rebarKindFor, rebarLayout, rebarCursor, rebarSpot, rebarOverhead, PLACE_F } from './rebar.ts';
import { formworkKindFor, formworkLayout, formworkCursor, formworkSpot, formworkOverhead, FORM_PLACE_F, type FormKind } from './formwork.ts';
import { isScaffoldWork, scaffoldLayout, scaffoldCursor, scaffoldSpot, scaffoldOverhead, scaffoldRetreatSpot, SCAF, SCAF_PLACE_F } from './scaffold.ts';
import { LAG, laggingWorkSpot, laggingStackPickSpot } from './lagging.ts';
import { STAGE_SLOTS, UNIT_GEOM } from './cargo.ts';
import { crewTask as craneCrewTask, towerCrane } from './craneWorks.ts';
import { OPENING } from './craneGeometry.ts';
import { floorFinishPieces, floorMepPieces, interiorSpot, interiorVisibleCount } from './interior.ts';

/** Fixers shuffle from piece to piece over the bars a little slower than they walk. */
const MAT_WALK = 1.1;
/** Stepping down into / up out of the raft (m/s), climbing a step ladder (m/s), setting up / folding it (s). */
const STEP_V = 0.8, CLIMB_V = 0.6, LADDER_T = 1.2;

const KIND_PRIO: Partial<Record<WPKind, number>> = {
  scaffold: 4, extStairUp: 3.8, pileChip: 3.6, pitCompactHand: 3.5, gbeamRebar: 3.2, colRebar: 3, colForm: 3, slabForm: 3, slabRebar: 3, raftRebar: 3, raftForm: 3, raftStrip: 3,
  colStrip: 3, slabStrip: 2.5, pentRebar: 2.8, pentForm: 2.8, pentPour: 2.8, pentStrip: 2.5,
  facade: 2, elevRail: 2.0, elevDoor: 1.9, elevCar: 2.0, mep: 1.5, finish: 1.5, roof: 2, scaffoldDown: 1, extStairDown: 1.1, hoistOut: 1.4, hoistPatch: 1.5, cleanup: 1,
  tieAnchor: 3.4, patch: 1.5, plugForm: 2.5, plugRebar: 2.5, plugPour: 2.6, plugStrip: 2,
};
export const ITEM_FLAG: Partial<Record<WPKind, number>> = {
  pileChip: F.DONE, pitCompactHand: F.COMPACT, gbeamRebar: F.REBAR, raftRebar: F.REBAR, colRebar: F.REBAR, slabRebar: F.REBAR, raftForm: F.FORM, colForm: F.FORM, slabForm: F.FORM,
  raftStrip: F.STRIP, colStrip: F.STRIP, slabStrip: F.STRIP,
  pentRebar: F.REBAR, pentForm: F.FORM, pentPour: F.CONC, pentStrip: F.STRIP,
  elevRail: F.DONE, elevDoor: F.DONE, elevCar: F.DONE,
  extStairUp: F.DONE, extStairDown: F.STRIP, hoistOut: F.STRIP, hoistPatch: F.PATCH,
  scaffold: F.DONE, facade: F.DONE, mep: F.MEP, finish: F.DONE, roof: F.DONE,
  scaffoldDown: F.STRIP, cleanup: F.DONE,
  tieAnchor: F.ANCHOR, patch: F.PATCH, plugForm: F.FORM, plugRebar: F.REBAR, plugPour: F.CONC, plugStrip: F.STRIP,
};

export class Construction {
  blockBuilding(w: World, b: Building) {
    const r = bRect(b.def), m = b.def.floors > 0 ? 1.1 : 0.3;
    w.nav.addBlocker({ r: { x0: r.x0 - m, z0: r.z0 - m, x1: r.x1 + m, z1: r.z1 + m }, mask: 3 });
    b.navBlocked = true;
  }
  /** Stand level for an element of a WP. */
  standLevel(b: Building, wp: WP, e: Elem): number {
    const k = wp.kind === 'scaffoldDown' ? e.lv : wp.lv;
    return WPS[wp.kind].stand(k, b.base, b.top);
  }
  stageFor(w: World, b: Building, level: number) {
    const id = `stg:${b.id}:${level}`;
    let s = w.inv.stores[id];
    const sy = b.floorYAt(level, b.def.staging.x, b.def.staging.z, w.groundY(b.def.staging.x, b.def.staging.z)) + 0.02;
    if (!s) s = w.inv.addStage(id, b.id, level, b.def.staging.x, b.def.staging.z, sy);
    else s.y = sy;
    return s;
  }
  /**
   * Two work items whose stand spots coincide would put two workers inside each other: slide this one sideways
   * (keeping its facing) until it is clear of every other work spot on the same floor. Spots stay on the floor
   * (inside the building) or along the scaffold run (outside it, never past the building corner).
   */
  freeSpot(w: World, b: Building, lv: number, ground: boolean, p: { x: number; z: number; yaw: number }) {
    const others = w.tasks.list().filter((x) => x.type === 'elem' && x.b === b.id && x.d.lv === lv && !!x.d.ground === ground);
    const clash = (x: number, z: number) => others.some((o) => Math.hypot(o.d.wx - x, o.d.wz - z) < 0.6);
    if (!clash(p.x, p.z)) return p;
    const r = bRect(b.def);
    const outX = p.x < r.x0 || p.x > r.x1, outZ = p.z < r.z0 || p.z > r.z1;
    const cl = (v: number, a: number, c: number) => Math.max(a, Math.min(c, v));
    const sx = Math.cos(p.yaw), sz = -Math.sin(p.yaw); // sideways: perpendicular to the facing (sin yaw, cos yaw)
    for (const o of [0.65, -0.65, 1.3, -1.3, 1.95, -1.95]) {
      let x = p.x + sx * o, z = p.z + sz * o;
      if (!outX) x = cl(x, r.x0 + 0.3, r.x1 - 0.3);
      if (!outZ) z = cl(z, r.z0 + 0.3, r.z1 - 0.3);
      if (!clash(x, z)) return { x, z, yaw: p.yaw };
    }
    return p;
  }
  workPos(b: Building, e: Elem, kind?: WPKind): { x: number; z: number; yaw: number } {
    const r = bRect(b.def), cx = (r.x0 + r.x1) / 2, cz = (r.z0 + r.z1) / 2;
    const j = (k: number) => (hash2(e.id, k, 7) - 0.5);
    const inward = (x: number, z: number, d: number) => { const dx = cx - x, dz = cz - z, l = Math.hypot(dx, dz) || 1; return { x: x + (dx / l) * d, z: z + (dz / l) * d }; };
    if (e.t === 'raft' && kind === 'pitCompactHand') {
      return { x: e.x - e.w / 2 + 0.7, z: e.z - e.d / 2 + 0.7, yaw: Math.PI / 2 };
    }
    if (e.t === 'raft' && (kind === 'raftForm' || kind === 'raftStrip')) {
      // stand inside the outer edge facing the side formwork being erected / stripped
      if (e.ix === 0) return { x: e.x - e.w / 2 + 0.55, z: e.z + j(1) * e.d * 0.4, yaw: -Math.PI / 2 };
      if (e.ix === b.nx - 1) return { x: e.x + e.w / 2 - 0.55, z: e.z + j(1) * e.d * 0.4, yaw: Math.PI / 2 };
      if (e.iz === 0) return { x: e.x + j(1) * e.w * 0.4, z: e.z - e.d / 2 + 0.55, yaw: Math.PI };
      if (e.iz === b.nz - 1) return { x: e.x + j(1) * e.w * 0.4, z: e.z + e.d / 2 - 0.55, yaw: 0 };
    }
    let p: { x: number; z: number };
    switch (e.t) {
      case 'col': p = inward(e.x, e.z, 0.85); break;
      case 'pile': p = inward(e.x, e.z, 0.8); break;
      case 'beam': p = e.ax === 0 ? { x: e.x + j(1) * 3, z: e.z + (e.z < cz ? 0.8 : -0.8) } : { x: e.x + (e.x < cx ? 0.8 : -0.8), z: e.z + j(1) * 3 }; break;
      case 'wall': case 'roof':
        if (e.ax === 9 || e.lv === -99) { p = { x: e.x + j(2), z: e.z + j(3) }; break; }
        p = e.ax === 0 ? { x: e.x + j(1) * 2, z: e.z + 0.9 } : e.ax === 1 ? { x: e.x + j(1) * 2, z: e.z - 0.9 } : e.ax === 2 ? { x: e.x + 0.9, z: e.z + j(1) * 2 } : { x: e.x - 0.9, z: e.z + j(1) * 2 };
        break;
      case 'coreWall': {
        // stand on the lobby side of the core bay, clear of stair and elevator shafts
        const el = b.core.elevators[0];
        p = el ? { x: el.lobbyX, z: el.lobbyZ } : { x: b.core.stair.outsideX, z: b.core.stair.outsideZ };
        break;
      }
      case 'stair': {
        p = { x: b.core.stair.outsideX, z: b.core.stair.outsideZ };
        break;
      }
      case 'elev': {
        const el = b.core.elevators[e.ix] ?? b.core.elevators[0];
        p = el ? { x: el.lobbyX, z: el.lobbyZ } : { x: e.x, z: e.z };
        break;
      }
      case 'extStair': {
        if (e.ax === 9) { p = { x: b.def.access.x + 0.8, z: b.def.access.z }; break; }
        p = { x: Math.max(r.x0 + 0.45, Math.min(r.x1 - 0.45, b.def.access.x)), z: Math.max(r.z0 + 0.45, Math.min(r.z1 - 0.45, b.def.access.z)) };
        break;
      }
      case 'facade': case 'scaf': {
        if (kind === 'hoistPatch') {
          // work from inside the floor slab edge (scaffold is already dismantled)
          p = { x: r.x1 - 0.55, z: b.def.access.z };
          break;
        }
        const o = SCAF.offMid;
        p = e.ax === 0 ? { x: e.x + j(1) * 2, z: e.z - o } : e.ax === 1 ? { x: e.x + j(1) * 2, z: e.z + o } : e.ax === 2 ? { x: e.x - o, z: e.z + j(1) * 2 } : { x: e.x + o, z: e.z + j(1) * 2 };
        break;
      }
      case 'plug': {
        // concrete finishers stand on the solid slab just outside the opening edge, vibrating concrete into the closure
        const side = e.lv % 4;
        const off = e.w / 2 + 0.48;
        p = side === 0 ? { x: e.x - off, z: e.z } : side === 1 ? { x: e.x + off, z: e.z }
          : side === 2 ? { x: e.x, z: e.z - off } : { x: e.x, z: e.z + off };
        break;
      }
      default: {
        p = { x: e.x + j(4) * e.w * 0.5, z: e.z + j(5) * e.d * 0.5 };
        // keep interior crews (MEP / fit-out) clear of an unclosed internal-climbing slab opening
        const hole = b.openHoleAt(e.lv) ?? b.openHoleAt(e.lv - 1);
        if (hole) {
          const lim = hole.half + OPENING.rail + 0.30;
          const dx = p.x - hole.cx, dz = p.z - hole.cz;
          if (Math.abs(dx) < lim && Math.abs(dz) < lim) {
            if (Math.abs(dx) >= Math.abs(dz)) p.x = hole.cx + (dx >= 0 ? lim : -lim);
            else p.z = hole.cz + (dz >= 0 ? lim : -lim);
          }
        }
      }
    }
    return { ...p, yaw: Math.atan2(e.x - p.x, e.z - p.z) };
  }

  update(w: World) {
    const demands: Demand[] = [];
    for (const b of w.buildings) {
      if (!b.navBlocked) {
        const exc = w.findWP(b.id, 'excavate'), prep = w.findWP(b.id, 'prep'), pc = w.findWP(b.id, 'pitCompact');
        if ((!exc || exc.state === 'done') && (!prep || prep.state === 'done') && (!pc || pc.state === 'done')) this.blockBuilding(w, b);
      }
      // keep every floor stage seated on whatever surface exists there (pit / blinding / deck → rebar → cast slab)
      for (const sid in w.inv.stores) {
        const st = w.inv.stores[sid];
        if (st.kind === 'stage' && st.b === b.id) st.y = b.floorYAt(st.level, st.x, st.z, w.groundY(st.x, st.z)) + 0.02;
      }
      let phase = '';
      for (const id of b.wps) {
        const wp = w.wps[id];
        if (wp.state === 'done') continue;
        if (wp.state === 'locked') {
          if (wp.deps.every((d) => w.wps[d].state === 'done')) { wp.state = 'ready'; }
          else {
            // look-ahead staging for packages whose prerequisites are underway
            if (wp.deps.every((d) => w.wps[d].state !== 'locked' && (w.wps[d].state === 'done' || WPS[w.wps[d].kind].cat !== 'machine'))) this.demandFor(w, b, wp, demands, 0.5);
            continue;
          }
        }
        const spec = WPS[wp.kind];
        if (!phase) phase = spec.label;
        switch (spec.cat) {
          case 'cure':
            if (wp.state === 'ready') { wp.state = 'active'; wp.t0 = w.gm; wp.cureEnd = w.gm + (CURE_TIME[wp.kind] ?? 60) * (w.weather.temp < 12 ? 1.3 : 1); }
            if (w.gm >= wp.cureEnd) this.finishWP(w, wp);
            else wp.block = 'curing';
            break;
          case 'pour':
            if (wp.state === 'ready') {
              if (!w.isWorkTime()) { wp.block = 'night'; break; }
              if (w.weather.rain > 0.5) { wp.block = 'weather'; break; }
              // nothing left standing on the deck: the leftovers on its landing go off first (Logistics.clearDecks)
              const st = w.inv.stores[`stg:${b.id}:${spec.stand(wp.lv, b.base, b.top)}`];
              if (st && deckHold(w, st) === 'pour' && deckLoad(w, st) > DECK_EMPTY) { wp.block = 'deckClear'; break; }
              if (w.logistics.startPour(w, wp)) { wp.state = 'active'; wp.t0 = w.gm; }
            } else {
              const job = Object.values(w.logistics.jobs).find((j) => j.wp === wp.id);
              wp.block = job ? job.waitReason : '';
            }
            break;
          case 'worker':
            this.workerWP(w, b, wp, demands);
            break;
          case 'machine':
            break; // earthworks
        }
      }
      b.phase = phase || (b.complete ? '已完工' : '');
      this.preloadFor(w, b, demands);
    }
    w.logistics.setDemands(demands);
  }

  /**
   * Material a floor will need after the deck above has closed over it goes in while the crane can still land there:
   * from the time the floor is poured (it is then the working deck for the storey above) until its landing closes,
   * the facade panels of the storey above it (their fixers work from this floor) are craned in through the landing,
   * between the structure's own lifts. Whatever does not make it in before the landing closes comes up by hand later
   * (src/sim/landing.ts).
   */
  private preloadFor(w: World, b: Building, out: Demand[]) {
    const poured = b.structureTop();
    for (const id of b.wps) {
      const wp = w.wps[id];
      if (wp.kind !== 'facade' || wp.state === 'done') continue;
      const lv = WPS.facade.stand(wp.lv, b.base, b.top);
      if (lv > poured) continue;
      const st = this.stageFor(w, b, lv);
      if (landingState(w, st) !== 'open') continue;
      let units = 0;
      for (let k = 0; k < wp.items.length; k++) if (wp.claim[k] === 0) units += WPS.facade.amt(b.elems[wp.items[k]]);
      if (units < 1e-6) continue;
      const prio = 3 + b.priority;
      const ex = out.find((d) => d.store === st.id && d.mat === 'facade');
      if (ex) { ex.units = Math.max(ex.units, units); ex.prio = Math.max(ex.prio, prio); }
      else out.push({ store: st.id, mat: 'facade', units, prio });
    }
  }

  private demandFor(w: World, b: Building, wp: WP, out: Demand[], weight: number) {
    const spec = WPS[wp.kind];
    if (!spec.mat) return;
    const per = new Map<number, number>();
    for (let k = 0; k < wp.items.length; k++) {
      if (wp.claim[k] !== 0) continue;
      const e = b.elems[wp.items[k]];
      const lv = this.standLevel(b, wp, e);
      per.set(lv, (per.get(lv) ?? 0) + spec.amt(e));
    }
    for (const [lv, units] of per) {
      const st = this.stageFor(w, b, lv);
      const u = Math.min(st.cap * 0.75, units) * weight;
      // no size cut-off: the last element of a package may need less than any threshold (a beam
      // needs 0.15 units of rebar) and dropping its demand deadlocked the whole package
      if (u < 1e-6) continue;
      const ex = out.find((d) => d.store === st.id && d.mat === spec.mat);
      const prio = 3 + b.priority + (KIND_PRIO[wp.kind] ?? 1) * 0.5 + weight;
      if (ex) { ex.units = Math.min(st.cap * 0.8, ex.units + u); ex.prio = Math.max(ex.prio, prio); }
      else out.push({ store: st.id, mat: spec.mat as Material, units: u, prio });
    }
  }

  private workerWP(w: World, b: Building, wp: WP, demands: Demand[]) {
    const spec = WPS[wp.kind];
    if (wp.state === 'ready') { wp.state = 'active'; wp.t0 = w.gm; }
    if (wp.kind === 'slabStrip' && w.gm < wp.minT) { wp.block = 'curing'; return; }
    if (wp.kind === 'plugForm') {
      // closure forms wait until the internal-climbing mast & climbing gear have fully climbed clear of this floor
      const tc = towerCrane(w);
      if (tc && tc.ctype === 'climb' && tc.asm !== 0 && (tc.baseY <= b.levelY(wp.lv) + 0.4 || tc.climbs.some((c) => c.lv === wp.lv))) {
        wp.block = 'crane';
        return;
      }
    }
    if (wp.kind === 'scaffoldDown' && w.logistics.hasWaitingScafBundle(b.id, wp.lv)) { wp.block = 'crane'; return; }
    this.demandFor(w, b, wp, demands, 1);
    let active = 0;
    for (const c of wp.claim) if (c > 0) active++;
    wp.block = '';
    if (active >= spec.crew) return;
    const free = w.list.filter((e) => e.kind === 'worker' && (e as Worker).trade === spec.trade).length;
    if (!free) { wp.block = 'noCrew'; return; }
    // order: by distance from the staging area so material is used close first — except the deck over the floor's
    // landing (the 吊料口), which closes last: until then the crane keeps landing material on the floor below
    const lid = wp.kind === 'slabForm' ? landingElems(b, spec.stand(wp.lv, b.base, b.top)).over : [];
    const isLid = (k: number) => lid.includes(wp.items[k]);
    const order = wp.items.map((id, k) => k).filter((k) => wp.claim[k] === 0);
    // beam cages go in before the slab mats over them (the slab bars run across the beams)
    const first = (e: Elem) => (wp.kind === 'slabRebar' && e.t === 'beam' ? 0 : 1);
    order.sort((a, c) => {
      const A = b.elems[wp.items[a]], C = b.elems[wp.items[c]];
      return (isLid(a) ? 1 : 0) - (isLid(c) ? 1 : 0) || first(A) - first(C)
        || Math.hypot(A.x - b.def.staging.x, A.z - b.def.staging.z) - Math.hypot(C.x - b.def.staging.x, C.z - b.def.staging.z);
    });
    const pending = w.tasks.countBy((t) => t.type === 'elem' && t.d.wp === wp.id && t.state === 'pending');
    if (pending >= 2) { wp.block = wp.block || 'noCrew'; return; }
    const overlaps = (a: Elem, c: Elem) => {
      if ((a.t === 'stair' && (c.t === 'slab' || c.t === 'beam')) || (c.t === 'stair' && (a.t === 'slab' || a.t === 'beam'))) {
        return Math.abs(a.x - c.x) < (a.w + c.w) * 0.55 && Math.abs(a.z - c.z) < (a.d + c.d) * 0.55;
      }
      if ((a.t === 'slab' && c.t === 'beam' && b.slabHoles(a).length > 0) || (c.t === 'slab' && a.t === 'beam' && b.slabHoles(c).length > 0)) {
        return Math.abs(a.x - c.x) < (a.w + c.w) * 0.55 + 0.3 && Math.abs(a.z - c.z) < (a.d + c.d) * 0.55 + 0.3;
      }
      if (a.t === 'coreWall' || c.t === 'coreWall') return Math.abs(a.x - c.x) < (a.w + c.w) * 0.55 + 0.8 && Math.abs(a.z - c.z) < (a.d + c.d) * 0.55 + 0.8;
      return false;
    };
    for (const k of order) {
      if (active >= spec.crew) break;
      const e = b.elems[wp.items[k]];
      if (wp.claim.some((c, j) => c > 0 && overlaps(e, b.elems[wp.items[j]]))) continue;
      const lv = this.standLevel(b, wp, e);
      const ground = wp.kind === 'cleanup' || wp.kind === 'hoistOut';
      const st = ground ? null : this.stageFor(w, b, lv);
      // the landing closes only once the rest of the deck is under way and no load is on its way down to it / up from it
      if (isLid(k) && st) {
        if (wp.claim.some((c, j) => c === 0 && !isLid(j))) break;
        if (liftsAtLanding(w, st.id)) { wp.block = 'landing'; break; }
      }
      const amt = spec.amt(e);
      if (spec.mat && st) {
        if (w.inv.available(st, spec.mat) < amt - 1e-6) { wp.block = wp.kind.endsWith('Form') && w.inv.yardStock('formwork') < 1 ? 'formwork' : 'noMaterial'; break; }
        st.reserved[spec.mat] += amt;
      }
      // rebar, formwork, and exterior scaffolding go in / come off piece by piece with the worker moving along
      // (rebar.ts / formwork.ts / scaffold.ts): they start at the first piece, and walking / climbing comes out of dur
      const mk = rebarKindFor(wp.kind, e);
      const fk = mk ? null : formworkKindFor(wp.kind, e);
      const sk = !mk && !fk && isScaffoldWork(wp.kind, e);
      const intKind = !mk && !fk && !sk && e.t === 'fit' && (wp.kind === 'mep' || wp.kind === 'finish') ? wp.kind : '';
      const strip = wp.kind.endsWith('Strip') || wp.kind === 'scaffoldDown';
      let pos: { x: number; z: number; yaw: number }, dur = spec.dur(e);
      if (mk) {
        const L = rebarLayout(b, e, mk), s = rebarSpot(L, e, 0, 0);
        pos = { x: s.x, z: s.z, yaw: s.yaw };
        dur = Math.max(dur * 0.45, dur - rebarOverhead(L, e, MAT_WALK, CLIMB_V, LADDER_T) / TS);
      } else if (fk) {
        const L = formworkLayout(b, e, fk);
        const firstStep = strip ? L.stripOrder[0] : { si: 0, rev: false };
        const fi = firstStep && L.stages.length ? (firstStep.rev ? L.stages[firstStep.si].n - 1 : 0) : 0;
        const s = formworkSpot(L, e, firstStep?.si ?? 0, fi, strip);
        pos = { x: s.x, z: s.z, yaw: s.yaw };
        dur = Math.max(dur * 0.45, dur - formworkOverhead(L, e, strip, MAT_WALK, CLIMB_V, LADDER_T) / TS);
      } else if (sk) {
        const L = scaffoldLayout(b, e);
        const firstSi = strip ? L.stages.length - 1 : 0;
        const fi = L.stages.length ? (strip ? L.stages[firstSi].n - 1 : 0) : 0;
        const s = scaffoldSpot(L, firstSi, fi, strip);
        pos = { x: s.x, z: s.z, yaw: s.yaw };
        dur = Math.max(dur * 0.45, dur - scaffoldOverhead(L, strip, MAT_WALK, CLIMB_V) / TS);
      } else if (intKind) {
        const pieces = intKind === 'mep' ? floorMepPieces(b, e.lv, e.ix, e.iz) : floorFinishPieces(b, e.lv, e.ix, e.iz);
        const sp0 = interiorSpot(pieces, 0, this.workPos(b, e, wp.kind));
        pos = this.freeSpot(w, b, lv, ground, sp0);
      } else pos = this.freeSpot(w, b, lv, ground, this.workPos(b, e, wp.kind));
      const t = w.tasks.add(w, {
        type: 'elem', prio: (KIND_PRIO[wp.kind] ?? 1) + b.priority * 2, kinds: ['worker'], trade: spec.trade,
        x: e.x, z: e.z, y: ground ? 0 : b.levelY(lv), zone: b.id, b: b.id, label: `${b.id}棟 ${this.levelName(b, lv)} ${spec.label}`,
        d: { wp: wp.id, el: e.id, k, stage: st ? st.id : '', mat: spec.mat ?? '', amt, ret: spec.returns ?? '', lv, ground, wx: pos.x, wz: pos.z, wyaw: pos.yaw, dur, anim: spec.anim, mk: mk ?? '', fk: fk ?? '', sk: sk ? 1 : 0, intKind, strip: strip ? 1 : 0 },
      });
      wp.claim[k] = t.id;
      active++;
      if (w.tasks.countBy((x) => x.type === 'elem' && x.d.wp === wp.id && x.state === 'pending') >= 2) break;
    }
  }
  levelName(b: Building, lv: number) { return lv < 0 ? `B${-lv}` : lv === 0 ? '1F地坪' : `${lv + 1}F`; }

  itemDone(w: World, wpId: number, elId: number, k: number) {
    const wp = w.wps[wpId]; if (!wp) return;
    // count every item once: a second completion report (e.g. from a task that was released and
    // re-issued) used to over-count `done` and close the package with elements still unfinished
    if (wp.claim[k] === -1 || wp.items[k] !== elId) return;
    const b = w.bmap[wp.b];
    const e = b.elems[elId];
    e.st |= ITEM_FLAG[wp.kind] ?? 0;
    if (wp.kind === 'plugPour' || wp.kind === 'pentPour') {
      e.fill = 1; e.pourT = w.gm;
      if (wp.kind === 'plugPour') w.inv.pay(w.gm, e.vol * CONCRETE_COST_M3 + CRANE_FEE.closure, 'crane', `樓板開口封口（${this.levelName(b, wp.lv)}）`);
      else w.inv.pay(w.gm, e.vol * CONCRETE_COST_M3, 'concrete', `${b.id}棟屋突混凝土`);
    }
    if (wp.kind === 'elevCar') {
      const elev = w.elevatorsFor(b.id).find((el) => el.shaftIdx === e.ix);
      if (elev && !elev.ready) {
        elev.ready = true;
        elev.carY = b.levelY(b.base);
        elev.target = b.base;
        w.log(`${b.def.name} ${elev.name} 試車完成並啟用`, 'milestone', { b: b.id, e: elev.id });
      }
    }
    if (wp.kind === 'hoistOut') {
      const ho = w.hoistFor(b.id);
      if (ho) {
        for (const wid of ho.riders.slice()) {
          const r = w.ent(wid) as Worker | undefined;
          if (r) { r.inHoist = false; r.hoistReq = false; }
        }
        ho.riders = []; ho.reqs = []; ho.active = false; ho.removed = true;
        w.log(`${b.def.name} 外部施工電梯已拆除撤離`, 'milestone', { b: b.id });
      }
    }
    e.wk = 0;
    wp.claim[k] = -1; wp.done++;
    b.version++;
    if (wp.kind === 'scaffoldDown' && e.lv >= 2) {
      const half = Math.ceil(wp.items.length / 2);
      if (wp.done === half || wp.done === wp.items.length) {
        // Avoid spawning a crane pickup right next to Building A's east hoist mast or out of the tower crane's reach
        let pick = e;
        const tc = towerCrane(w);
        const bad = (cand: Elem) => (b.def.access.kind === 'hoist' && cand.ax === 3)
          || (tc && !tc.reach({ x: cand.x, z: cand.z }));
        if (bad(pick)) {
          const alt = wp.items.find((id, idx) => wp.claim[idx] === -1 && !bad(b.elems[id]));
          if (alt !== undefined) pick = b.elems[alt];
          else if (tc) {
            const doneIds = wp.items.filter((_, idx) => wp.claim[idx] === -1);
            if (doneIds.length) {
              pick = b.elems[doneIds.reduce((best, id) => {
                const A = b.elems[best], C = b.elems[id];
                return Math.hypot(C.x - tc.x, C.z - tc.z) < Math.hypot(A.x - tc.x, A.z - tc.z) ? id : best;
              }, doneIds[0])];
            }
          }
        }
        w.logistics.spawnScafBundle(w, b, pick);
      }
    }
    if (wp.done >= wp.items.length) this.finishWP(w, wp);
  }
  releaseItem(w: World, t: Task) {
    if (t.type !== 'elem') return;
    const wp = w.wps[t.d.wp]; if (!wp) return;
    if (wp.claim[t.d.k] === t.id) wp.claim[t.d.k] = 0;
    const st = t.d.stage ? w.inv.stores[t.d.stage] : null;
    if (st && t.d.mat && !t.d.picked) st.reserved[t.d.mat as Material] = Math.max(0, st.reserved[t.d.mat as Material] - t.d.amt);
    const b = w.bmap[wp.b]; b.elems[t.d.el].wk = 0; b.version++;
  }

  finishWP(w: World, wp: WP) {
    if (wp.state === 'done') return;
    wp.state = 'done'; wp.t1 = w.gm; wp.block = '';
    const b = w.bmap[wp.b];
    for (const nid of b.wps) {
      const n = w.wps[nid];
      if (n.state === 'locked' && n.deps.every((d) => w.wps[d].state === 'done')) n.state = 'ready';
    }
    const spec = WPS[wp.kind];
    if (spec.cat === 'cure' && wp.kind !== 'blindingCure') for (const id of wp.items) b.elems[id].st |= F.CURED;
    if (wp.kind === 'slabSet') {
      const strip = b.wps.map((id) => w.wps[id]).find((x) => x.kind === 'slabStrip' && x.lv === wp.lv && x.zn === wp.zn);
      if (strip) strip.minT = w.gm + (CURE_SLAB_STRIP - (CURE_TIME.slabSet ?? 0));
    }
    b.version++;
    if (wp.kind === 'backfill' && w.earth.pits[wp.b]) w.earth.pits[wp.b].wallVer++;
    if (['slabPour', 'raftPour', 'blinding', 'facade', 'excavate', 'piling', 'retainingPile', 'pentStrip', 'elevCar', 'hoistPatch', 'roof', 'prep', 'backfill'].includes(wp.kind)) {
      w.log(`${b.def.name} ${spec.label}${wp.kind === 'excavate' || wp.kind === 'prep' || wp.kind === 'backfill' ? '' : `（${this.levelName(b, wp.lv)}${b.def.zones > 1 && spec.cat === 'pour' ? ' 第' + (wp.zn + 1) + '區' : ''}）`}完成`, 'milestone', { b: b.id });
    }
    if (wp.kind === 'cleanup') { w.logistics.clearGroundScafBundles(wp.b); b.complete = true; w.log(`🏁 ${b.def.name} 竣工！`, 'milestone', { b: b.id }); }
  }

  /** Overall progress of a building (0..1) weighted by work package count. */
  progress(w: World, b: Building): number {
    let done = 0, tot = 0;
    for (const id of b.wps) { const wp = w.wps[id]; const n = Math.max(1, wp.items.length); tot += n; if (wp.state === 'done') done += n; else done += wp.done; }
    return tot ? done / tot : 0;
  }
}

// ====================================================================== worker task execution
export function runWorkerTask(w: World, wk: Worker, t: Task, dt: number) {
  switch (t.type) {
    case 'elem': return elemTask(w, wk, t, dt);
    case 'rig': return rigTask(w, wk, t, dt);
    case 'pourCrew': return crewTask(w, wk, t, dt);
    case 'carry': return carryTask(w, wk, t, dt);
    case 'lagging': return laggingTask(w, wk, t, dt);
    case 'crane': return craneCrewTask(w, wk, t, dt);
    default: w.tasks.release(w, t); wk.finishTask(w);
  }
}

/** Standing spot on the perimeter outside a floor staging area's actual material stacks (never inside a stack). */
function floorStageSpot(w: World, s: Store, wk: Worker): { x: number; z: number } {
  const kinds = MATERIALS.filter((m) => s.stock[m] >= 0.25);
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (const m of kinds) {
    const g = UNIT_GEOM[m], cfg = STAGE_SLOTS[m];
    const nStacks = Math.min(cfg.stacks.length, Math.max(1, Math.ceil(Math.ceil(s.stock[m] - 1e-6) / cfg.layers)));
    for (let si = 0; si < nStacks; si++) {
      const [cx, cz] = cfg.stacks[si];
      if (cx - g.len / 2 < x0) x0 = cx - g.len / 2;
      if (cx + g.len / 2 > x1) x1 = cx + g.len / 2;
      if (cz - g.wid / 2 < z0) z0 = cz - g.wid / 2;
      if (cz + g.wid / 2 > z1) z1 = cz + g.wid / 2;
    }
  }
  if (!Number.isFinite(x0)) { x0 = -0.8; x1 = 0.8; z0 = -0.8; z1 = 0.8; }
  const clr = 0.55;
  const px0 = s.x + x0 - clr, px1 = s.x + x1 + clr, pz0 = s.z + z0 - clr, pz1 = s.z + z1 + clr;
  const b = s.b ? w.bmap[s.b] : undefined;
  const r = b ? bRect(b.def) : null;
  const inside = (x: number, z: number) => !r || (x >= r.x0 + 0.4 && x <= r.x1 - 0.4 && z >= r.z0 + 0.4 && z <= r.z1 - 0.4);
  const cand: { x: number; z: number }[] = [];
  const step = 0.85;
  for (let x = px0; x <= px1 + 1e-4; x += step) {
    if (inside(x, pz1)) cand.push({ x, z: pz1 });
    if (inside(x, pz0)) cand.push({ x, z: pz0 });
  }
  for (let z = pz0 + step; z <= pz1 - step + 1e-4; z += step) {
    if (inside(px1, z)) cand.push({ x: px1, z });
    if (inside(px0, z)) cand.push({ x: px0, z });
  }
  if (!cand.length) {
    const a = (wk.id * 2.39996) % (Math.PI * 2);
    return { x: s.x + Math.cos(a) * 1.3, z: s.z + Math.sin(a) * 1.3 };
  }
  const others = w.workers().filter((o) => o !== wk && o.onSite && o.mode === 'b' && o.bId === s.b && o.level === s.level);
  const start = (wk.id * 7) % cand.length;
  for (let k = 0; k < cand.length; k++) {
    const p = cand[(start + k) % cand.length];
    if (!others.some((o) => Math.hypot(o.x - p.x, o.z - p.z) < 0.6)) return p;
  }
  return cand[start];
}

function stagePos(w: World, t: Task, wk: Worker) {
  return floorStageSpot(w, w.inv.stores[t.d.stage], wk);
}

function elemTask(w: World, wk: Worker, t: Task, dt: number) {
  const d = t.d;
  const wp = w.wps[d.wp];
  if (!wp || wp.state === 'done') { w.tasks.cancel(w, t); wk.finishTask(w); return; }
  const b = w.bmap[t.b];
  const workLoc = d.ground ? { mode: 'g' as const, x: d.wx, z: d.wz } : { mode: 'b' as const, b: t.b, level: d.lv, x: d.wx, z: d.wz };
  switch (wk.phase) {
    case 'start': {
      t.state = 'travelling';
      if (d.mat || (d.sk && !d.strip && d.stage)) { const p = stagePos(w, t, wk); if (!wk.goTo(w, { mode: 'b', b: t.b, level: d.lv, x: p.x, z: p.z })) { w.tasks.release(w, t); wk.finishTask(w); return; } wk.phase = 'toStage'; }
      else { if (!wk.goTo(w, workLoc)) { w.tasks.release(w, t); wk.finishTask(w); return; } wk.phase = 'toWork'; }
      break;
    }
    case 'toStage':
      if (wk.move(w, dt)) { wk.phase = 'pick'; wk.workT = 0; t.state = 'preparing'; }
      break;
    case 'pick': {
      const s = w.inv.stores[d.stage];
      wk.yaw = Math.atan2(s.x - wk.x, s.z - wk.z);
      wk.anim = 'pick'; wk.workT += dt;
      if (wk.workT < 1.5) break;
      if (d.sk && !d.strip) {
        t.wait = ''; wk.wait = '';
        wk.carry = 'scaffold'; wk.carryAmt = 1;
        wk.goTo(w, workLoc); wk.phase = 'toWork'; t.state = 'travelling';
        break;
      }
      if (s.stock[d.mat as Material] + 1e-6 < d.amt) { t.wait = 'noMaterial'; wk.wait = 'noMaterial'; wk.anim = 'idle'; break; }
      w.inv.take(s, d.mat, d.amt); s.reserved[d.mat as Material] = Math.max(0, s.reserved[d.mat as Material] - d.amt);
      d.picked = true; t.wait = ''; wk.wait = '';
      wk.carry = d.mat; wk.carryAmt = d.amt;
      wk.goTo(w, workLoc); wk.phase = 'toWork'; t.state = 'travelling';
      break;
    }
    case 'toWork':
      if (wk.move(w, dt)) { wk.phase = 'work'; wk.workT = 0; t.state = 'executing'; wk.carry = ''; wk.yaw = d.wyaw; }
      break;
    case 'work': {
      const e = b.elems[d.el];
      if (d.mk) { rebarWork(w, wk, b, e, d, dt); if (e.wk >= 1) { wk.phase = 'complete'; wk.workT = 0; t.state = 'completing'; } break; }
      if (d.fk) { formWork(w, wk, b, e, d, dt); if (e.wk >= 1) { wk.phase = 'complete'; wk.workT = 0; t.state = 'completing'; } break; }
      if (d.sk) { scafWork(w, wk, b, e, d, dt); if (e.wk >= 1) { wk.phase = 'complete'; wk.workT = 0; t.state = 'completing'; } break; }
      if (d.intKind) { interiorWork(w, wk, b, e, d, dt); if (e.wk >= 1) { wk.phase = 'complete'; wk.workT = 0; t.state = 'completing'; } break; }
      if (d.anim === 'compact') { compactWork(w, wk, b, e, d, dt); if (e.wk >= 1) { wk.phase = 'complete'; wk.workT = 0; t.state = 'completing'; } break; }
      if (e.t === 'facade' && e.lv >= 2 && wp.kind !== 'hoistPatch') wk.y = approach(wk.y, b.levelY(d.lv) + SCAF.plankTop, STEP_V * dt);
      wk.anim = d.anim; wk.yaw = d.wyaw;
      const p = wk.workProgress(dt, d.dur, w);
      e.wk = p;
      if ((e.t === 'plug' || wp.kind === 'pentPour') && d.anim === 'vibrate') e.fill = p;
      if (wp.kind === 'hoistOut') {
        const ho = w.hoistFor(b.id);
        if (ho) {
          ho.dismantling = true;
          ho.mastSections = Math.max(1, Math.round((1 - p) * Math.max(4, ho.topLevel * 3)));
          ho.j[2] = ho.mastSections;
        }
      }
      if (((w.tick + wk.id) & 15) === 0) b.version++;
      if (p >= 1) { wk.phase = 'complete'; wk.workT = 0; t.state = 'completing'; }
      break;
    }
    case 'complete': {
      wk.workT += dt; wk.anim = 'idle';
      const el = b.elems[d.el];
      // a worker up a ladder climbs down and folds it; step smoothly back to the walkable floor level
      if (d.mk || d.fk) {
        if (wk.lad && !ladderDown(wk, dt)) break;
        const ty = d.mk === 'raft' ? b.levelY(d.lv) - 0.05
          : d.mk === 'slab' ? b.levelY(d.lv) - 0.03
          : d.mk === 'gbeam' ? b.levelY(d.lv) - 0.51
          : b.floorYAt(d.lv, wk.x, wk.z, w.groundY(wk.x, wk.z));
        wk.y = approach(wk.y, ty, STEP_V * dt); if (wk.y !== ty) break;
      }
      // exterior scaffold / facade workers climb to floor elevation and step smoothly inside bRect before going idle
      if (d.sk || (el.t === 'facade' && wp.kind !== 'hoistPatch')) {
        const ty = b.floorYAt(d.lv, wk.x, wk.z, w.groundY(wk.x, wk.z));
        if (wk.y !== ty) { wk.y = approach(wk.y, ty, CLIMB_V * dt); wk.anim = 'climb'; wk.speed = 0; break; }
        const ret = scaffoldRetreatSpot(b, el);
        const dx = ret.x - wk.x, dz = ret.z - wk.z, dd = Math.hypot(dx, dz);
        if (dd > 0.05) {
          if (d.sk && d.strip) wk.carry = 'scaffold';
          const sp = MAT_WALK * w.workFactor(), st = Math.min(dd, sp * dt);
          wk.x += (dx / dd) * st; wk.z += (dz / dd) * st;
          wk.yaw = Math.atan2(dx, dz); wk.speed = sp; wk.anim = 'walk';
          break;
        }
        wk.speed = 0;
      }
      if (wk.workT > 0.8) {
        w.construction.itemDone(w, d.wp, d.el, d.k);
        w.stats.count('items');
        if ((d.ret || (d.sk && d.strip)) && !d.ground && d.stage) {
          wk.carry = d.ret || 'scaffold'; wk.carryAmt = d.amt || 1;
          const p = stagePos(w, t, wk);
          wk.goTo(w, { mode: 'b', b: t.b, level: d.lv, x: p.x, z: p.z });
          wk.phase = 'return';
        } else { wk.carry = ''; w.tasks.complete(w, t); wk.finishTask(w); }
      }
      break;
    }
    case 'return':
      if (wk.move(w, dt)) {
        if (d.ret) {
          const s = w.inv.stores[d.stage];
          w.inv.put(s, d.ret, d.amt);
        }
        wk.carry = '';
        w.tasks.complete(w, t); wk.finishTask(w);
      }
      break;
  }
}

/**
 * Erecting or stripping formwork piece by piece (src/sim/formwork.ts): the carpenter walks to each panel / clamp /
 * prop / waler, climbs a step ladder for high column or wall work, and advances `e.wk` only while standing at it.
 */
function formWork(w: World, wk: Worker, b: Building, e: Elem, d: Task['d'], dt: number) {
  const strip = !!d.strip;
  const L = formworkLayout(b, e, d.fk as FormKind);
  if (!L.stages.length) { e.wk = 1; b.version++; return; }
  const c = formworkCursor(L, e.wk, strip), s = formworkSpot(L, e, c.si, c.i, strip);
  const floor = s.y - s.rung;
  if (wk.lad && Math.hypot(wk.ladX - s.x, wk.ladZ - s.z) > 0.01) { ladderDown(wk, dt); return; }
  const dx = s.x - wk.x, dz = s.z - wk.z, dd = Math.hypot(dx, dz);
  if (dd > 0.005) {
    wk.y = approach(wk.y, s.rung > 0 ? floor : s.y, STEP_V * dt);
    const sp = MAT_WALK * w.workFactor(), st = Math.min(dd, sp * dt);
    wk.x += (dx / dd) * st; wk.z += (dz / dd) * st;
    wk.yaw = dd > 0.6 ? Math.atan2(dx, dz) : s.yaw;
    wk.speed = sp; wk.anim = 'walk';
    return;
  }
  wk.speed = 0; wk.yaw = s.yaw;
  if (s.rung > 0 && !wk.lad) {
    if (wk.y !== floor) { wk.y = approach(wk.y, floor, STEP_V * dt); wk.anim = 'idle'; return; }
    wk.anim = 'pick'; wk.ladT += dt;
    if (wk.ladT >= LADDER_T) { wk.lad = 1; wk.ladT = 0; wk.ladX = s.x; wk.ladZ = s.z; wk.ladY = floor; wk.ladYaw = s.yaw; }
    return;
  }
  if (wk.y !== s.y) { wk.y = approach(wk.y, s.y, (wk.lad ? CLIMB_V : STEP_V) * dt); wk.anim = wk.lad ? 'climb' : 'idle'; return; }
  wk.anim = s.anim;
  const before = c;
  e.wk = wk.workProgress(dt, d.dur, w);
  const after = formworkCursor(L, e.wk, strip);
  const thresh = strip ? 1 - FORM_PLACE_F : FORM_PLACE_F;
  if (after.step !== before.step || after.i !== before.i || (before.f < thresh) !== (after.f < thresh) || ((w.tick + wk.id) & 15) === 0) b.version++;
}

/**
 * Erecting or dismantling exterior scaffolding piece by piece (src/sim/scaffold.ts): walks bay-by-bay along
 * existing planks (or ground on 1F) and climbs smoothly between lower and mid tiers.
 */
function scafWork(w: World, wk: Worker, b: Building, e: Elem, d: Task['d'], dt: number) {
  const strip = !!d.strip;
  const L = scaffoldLayout(b, e);
  if (!L.stages.length) { e.wk = 1; b.version++; return; }
  const c = scaffoldCursor(L, e.wk, strip), s = scaffoldSpot(L, c.si, c.i, strip);
  const dx = s.x - wk.x, dz = s.z - wk.z, dd = Math.hypot(dx, dz);
  if (dd > 0.005) {
    const sp = MAT_WALK * w.workFactor(), st = Math.min(dd, sp * dt);
    wk.x += (dx / dd) * st; wk.z += (dz / dd) * st;
    wk.yaw = dd > 0.6 ? Math.atan2(dx, dz) : s.yaw;
    wk.speed = sp; wk.anim = 'walk';
    // step vertically alongside small horizontal transitions (e.g. stepping onto/off a 7 cm plank), defer large climbs until at bay
    if (Math.abs(s.y - wk.y) <= 0.25) wk.y = approach(wk.y, s.y, STEP_V * dt);
    return;
  }
  wk.speed = 0; wk.yaw = s.yaw;
  if (wk.y !== s.y) {
    const dy = Math.abs(s.y - wk.y);
    wk.y = approach(wk.y, s.y, (dy > 0.25 ? CLIMB_V : STEP_V) * dt);
    wk.anim = dy > 0.25 ? 'climb' : 'idle';
    return;
  }
  wk.anim = s.anim;
  const before = c;
  e.wk = wk.workProgress(dt, d.dur, w);
  const after = scaffoldCursor(L, e.wk, strip);
  const thresh = strip ? 1 - SCAF_PLACE_F : SCAF_PLACE_F;
  if (after.step !== before.step || after.i !== before.i || (before.f < thresh) !== (after.f < thresh) || ((w.tick + wk.id) & 15) === 0) b.version++;
}

/**
 * Putting rebar in piece by piece: the fixer walks to the spot of the piece being placed (stepping down onto the
 * blinding / deck or up onto the top mat; setting up a step ladder and climbing it for high hoops and wall bars), and
 * the work only advances while they are there. Each piece goes in where they are.
 */
function rebarWork(w: World, wk: Worker, b: Building, e: Elem, d: Task['d'], dt: number) {
  const L = rebarLayout(b, e, d.mk), c = rebarCursor(L, e.wk), s = rebarSpot(L, e, c.si, c.i);
  const floor = s.y - s.rung;
  // a beam fixer stands on the deck; where the slab mat of that bay is already (being) laid, on top of it instead:
  // feet down among the bars would z-fight with them
  let ty = s.y;
  if (d.mk === 'beam') {
    const sl = b.elems.find((x) => x.t === 'slab' && x.lv === e.lv && Math.abs(x.x - s.x) <= x.w / 2 && Math.abs(x.z - s.z) <= x.d / 2);
    if (sl && sl.st & F.FORM && (sl.st & F.REBAR || sl.wk > 0)) ty = b.levelY(d.lv);
  }
  // the ladder stands somewhere else: climb down and fold it before walking on
  if (wk.lad && Math.hypot(wk.ladX - s.x, wk.ladZ - s.z) > 0.01) { ladderDown(wk, dt); return; }
  const dx = s.x - wk.x, dz = s.z - wk.z, dd = Math.hypot(dx, dz);
  if (dd > 0.005) {
    wk.y = approach(wk.y, s.rung > 0 ? floor : ty, STEP_V * dt);
    const sp = MAT_WALK * w.workFactor(), st = Math.min(dd, sp * dt);
    wk.x += (dx / dd) * st; wk.z += (dz / dd) * st;
    // a long walk faces the way it goes; a short step to the next piece keeps facing the work (a sidestep / shuffle)
    wk.yaw = dd > 0.6 ? Math.atan2(dx, dz) : s.yaw;
    wk.speed = sp; wk.anim = 'walk';
    return;
  }
  wk.speed = 0; wk.yaw = s.yaw;
  if (s.rung > 0 && !wk.lad) {
    // set the step ladder up here (standing on the floor)
    if (wk.y !== floor) { wk.y = approach(wk.y, floor, STEP_V * dt); wk.anim = 'idle'; return; }
    wk.anim = 'pick'; wk.ladT += dt;
    if (wk.ladT >= LADDER_T) { wk.lad = 1; wk.ladT = 0; wk.ladX = s.x; wk.ladZ = s.z; wk.ladY = floor; wk.ladYaw = s.yaw; }
    return;
  }
  if (wk.y !== ty) { wk.y = approach(wk.y, ty, (wk.lad ? CLIMB_V : STEP_V) * dt); wk.anim = wk.lad ? 'climb' : 'idle'; return; }
  wk.anim = s.anim;
  const before = c;
  e.wk = wk.workProgress(dt, d.dur, w);
  const after = rebarCursor(L, e.wk);
  // redraw when a piece goes in (or now and then while tying), not every step
  if (after.si !== before.si || after.i !== before.i || (before.f < PLACE_F) !== (after.f < PLACE_F) || ((w.tick + wk.id) & 15) === 0) b.version++;
}
/** Progressive piece-by-piece interior MEP / finish work (src/sim/interior.ts): worker walks from piece to piece. */
function interiorWork(w: World, wk: Worker, b: Building, e: Elem, d: Task['d'], dt: number) {
  const pieces = d.intKind === 'mep' ? floorMepPieces(b, e.lv, e.ix, e.iz) : floorFinishPieces(b, e.lv, e.ix, e.iz);
  const sp = interiorSpot(pieces, e.wk, { x: d.wx, z: d.wz, yaw: d.wyaw });
  const dx = sp.x - wk.x, dz = sp.z - wk.z, dd = Math.hypot(dx, dz);
  if (dd > 0.12) {
    const mv = MAT_WALK * w.workFactor(), step = Math.min(dd, mv * dt);
    wk.x += (dx / dd) * step; wk.z += (dz / dd) * step;
    wk.yaw = Math.atan2(dx, dz); wk.speed = mv; wk.anim = 'walk';
    wk.updateY(w, dt);
    return;
  }
  wk.speed = 0; wk.yaw = sp.yaw; wk.anim = sp.anim;
  wk.updateY(w, dt);
  const before = interiorVisibleCount(pieces, e.wk, false);
  e.wk = wk.workProgress(dt, d.dur, w);
  const after = interiorVisibleCount(pieces, e.wk, false);
  if (after !== before || ((w.tick + wk.id) & 15) === 0) b.version++;
}

/** Hand plate-compactor pass across a shallow pit bay: serpentine walk turning dirt into compacted soil. */
function compactWork(w: World, wk: Worker, b: Building, e: Elem, d: Task['d'], dt: number) {
  const strips = 4;
  const x0 = e.x - e.w / 2 + 0.7, x1 = e.x + e.w / 2 - 0.7;
  const z0 = e.z - e.d / 2 + 0.7, z1 = e.z + e.d / 2 - 0.7;
  const u = Math.min(0.9999, e.wk) * strips;
  const si = Math.floor(u), f = u - si;
  const rev = (si & 1) === 1;
  const tx = rev ? x1 + (x0 - x1) * f : x0 + (x1 - x0) * f;
  const tz = z0 + (z1 - z0) * ((si + 0.5) / strips);
  const dx = tx - wk.x, dz = tz - wk.z, dd = Math.hypot(dx, dz);
  const sp = 1.1 * w.workFactor();
  if (dd > 0.02) {
    const step = Math.min(dd, sp * dt);
    wk.x += (dx / dd) * step; wk.z += (dz / dd) * step;
    wk.yaw = Math.atan2(dx, dz); wk.speed = sp;
  } else {
    wk.yaw = rev ? -Math.PI / 2 : Math.PI / 2; wk.speed = 0;
  }
  wk.anim = 'compact';
  wk.updateY(w, dt);
  // stamp compacted surface right under the plate ahead of the operator
  const px = wk.x + Math.sin(wk.yaw) * 0.55, pz = wk.z + Math.cos(wk.yaw) * 0.55;
  const T = w.terrain;
  const cx0 = Math.max(0, Math.floor(px - 0.8 - LOT.x0)), cx1 = Math.min(TW - 2, Math.floor(px + 0.8 - LOT.x0));
  const cz0 = Math.max(0, Math.floor(pz - 0.8 - LOT.z0)), cz1 = Math.min(87, Math.floor(pz + 0.8 - LOT.z0));
  let dirty = false;
  for (let cz = cz0; cz <= cz1; cz++) for (let cx = cx0; cx <= cx1; cx++) {
    const i = cz * (TW - 1) + cx;
    if (T.compact[i] < 1) T.compact[i] = 1;
    if (T.surf[i] !== SURF.compacted) { T.surf[i] = SURF.compacted; dirty = true; }
  }
  if (dirty) T.markDirty(cx0, cz0, cx1 + 1, cz1 + 1);
  if (dd < 0.45) e.wk = wk.workProgress(dt, d.dur, w);
  if (e.wk >= 1) {
    T.setSurfRect(e.x - e.w / 2, e.z - e.d / 2, e.x + e.w / 2, e.z + e.d / 2, SURF.compacted);
    b.version++;
  }
}

/** Climb down the step ladder and fold it; true once it is folded. */
function ladderDown(wk: Worker, dt: number): boolean {
  if (wk.y !== wk.ladY) { wk.y = approach(wk.y, wk.ladY, CLIMB_V * dt); wk.anim = 'climb'; wk.speed = 0; return false; }
  wk.anim = 'pick'; wk.ladT += dt;
  if (wk.ladT < LADDER_T) return false;
  wk.lad = 0; wk.ladT = 0;
  return true;
}

function rigTask(w: World, wk: Worker, t: Task, dt: number) {
  const d = t.d;
  const lift = w.tasks.get(d.lift);
  if (!lift || d.released) {
    // If the rigger was standing outside the building on an exterior scaffold platform, retreat smoothly inside bRect first
    if (wk.mode === 'b' && wk.bId) {
      const b = w.bmap[wk.bId];
      if (b) {
        const r = bRect(b.def);
        if (wk.x < r.x0 + 0.1 || wk.x > r.x1 - 0.1 || wk.z < r.z0 + 0.1 || wk.z > r.z1 - 0.1) {
          const tx = Math.max(r.x0 + 0.55, Math.min(r.x1 - 0.55, wk.x));
          const tz = Math.max(r.z0 + 0.55, Math.min(r.z1 - 0.55, wk.z));
          const dx = tx - wk.x, dz = tz - wk.z, dd = Math.hypot(dx, dz);
          if (dd > 0.05) {
            const sp = MAT_WALK * w.workFactor(), st = Math.min(dd, sp * dt);
            wk.x += (dx / dd) * st; wk.z += (dz / dd) * st;
            wk.yaw = Math.atan2(dx, dz); wk.speed = sp; wk.anim = 'walk';
            wk.updateY(w, dt);
            return;
          }
        }
      }
    }
    if (wk.phase === 'hold' || wk.phase === 'start' || wk.phase === 'go' || d.released || !lift) { w.tasks.complete(w, t); wk.finishTask(w); }
    return;
  }
  switch (wk.phase) {
    case 'start': {
      const loc = d.mode === 'b' ? { mode: 'b' as const, b: d.b, level: d.level, x: d.x, z: d.z } : { mode: 'g' as const, x: d.x, z: d.z };
      if (!wk.goTo(w, loc)) { w.tasks.release(w, t); wk.finishTask(w); return; }
      wk.phase = 'go'; t.state = 'travelling';
      break;
    }
    case 'go':
      if (wk.move(w, dt)) { wk.phase = 'hold'; t.state = 'executing'; }
      break;
    case 'hold': {
      const crane = w.ent(lift.agent) as any;
      if (crane && crane.hookWorld) { const h = crane.hookWorld(); wk.yaw = Math.atan2(h.x - wk.x, h.z - wk.z); }
      if (wk.mode === 'b' && wk.bId && wk.level >= 1) {
        const b = w.bmap[wk.bId];
        if (b) {
          const r = bRect(b.def);
          if (wk.x < r.x0 || wk.x > r.x1 || wk.z < r.z0 || wk.z > r.z1) wk.y = approach(wk.y, b.levelY(wk.level) + SCAF.plankTop, STEP_V * dt);
        }
      }
      wk.anim = lift.state === 'preparing' ? 'rig' : 'signal';
      break;
    }
  }
}

function crewTask(w: World, wk: Worker, t: Task, dt: number) {
  const job = w.logistics.jobs[t.d.job];
  if (!job) { w.tasks.complete(w, t); wk.finishTask(w); return; }
  const b = w.bmap[job.b];
  switch (wk.phase) {
    case 'start': {
      const p = w.logistics.crewSpot(job, t.d.k);
      if (!wk.goTo(w, { mode: 'b', b: job.b, level: job.lvl, x: p.x, z: p.z })) { w.tasks.release(w, t); wk.finishTask(w); return; }
      wk.phase = 'go'; t.state = 'travelling';
      break;
    }
    case 'go':
      if (wk.move(w, dt)) { wk.phase = 'pour'; t.state = 'executing'; }
      break;
    case 'pour': {
      const pump = job.pump ? (w.ent(job.pump) as { line?: number; lx?: number; ly?: number; lz?: number; atPourTarget?: (p: { x: number; y: number; z: number } | null) => boolean } | undefined) : undefined;
      const isLine = !!pump && (pump.line ?? 0) > 0 && (pump.ly ?? -1e9) > -1e8;
      const isOp = isLine && w.logistics.hoseOperator(w, job) === wk;
      const tgt = isOp ? w.logistics.pourTarget(job) : null;
      const relocating = isOp && !!tgt && !pump!.atPourTarget!(tgt);
      if (relocating) {
        const lx = pump!.lx!, ly = pump!.ly!, lz = pump!.lz!;
        const hold = w.logistics.hoseHoldSpot(job, lx, lz);
        const dx = hold.x - wk.x, dz = hold.z - wk.z, dd = Math.hypot(dx, dz);
        if (dd > 0.01) { const s = Math.min(dd, dt * 1.55); wk.x += (dx / dd) * s; wk.z += (dz / dd) * s; }
        const atPipe = Math.hypot(lx - wk.x, lz - wk.z) <= 1.35;
        wk.anim = atPipe ? (ly - wk.y > 1.6 ? 'hoseHigh' : 'hose') : 'walk';
        wk.yaw = Math.atan2(lx - wk.x, lz - wk.z);
        wk.updateY(w, dt);
        break;
      }
      const p = w.logistics.crewSpot(job, t.d.k);
      const dx = p.x - wk.x, dz = p.z - wk.z, dd = Math.hypot(dx, dz);
      if (dd > 0.28) { const s = Math.min(dd, dt * 1.45); wk.x += (dx / dd) * s; wk.z += (dz / dd) * s; wk.anim = 'walk'; }
      else if (isOp) wk.anim = job.waitReason ? 'idle' : (pump!.ly! - wk.y > 1.6 ? 'hoseHigh' : 'hose');
      else wk.anim = job.waitReason ? 'idle' : (t.d.k === 2 ? 'screed' : 'vibrate');
      wk.yaw = Math.atan2(p.lookX - wk.x, p.lookZ - wk.z);
      wk.updateY(w, dt);
      break;
    }
  }
}

/** Where a hand carrier stands to pick up from (`pick`) or put down at a store: beside a yard pad, or on the floor
 *  next to a floor staging stack (reached through the hoist / stairs). */
function carrySpot(w: World, s: Store, wk: Worker, pick: boolean): Loc {
  if (s.kind === 'stage') {
    const p = floorStageSpot(w, s, wk);
    return { mode: 'b', b: s.b, level: s.level, x: p.x, z: p.z };
  }
  const a = (wk.id * (pick ? 1.7 : 2.4)) % 6.28;
  return { mode: 'g', x: s.x + Math.cos(a) * 2.2, z: s.z + 1.9 };
}

function carryTask(w: World, wk: Worker, t: Task, dt: number) {
  const d = t.d;
  const src = w.inv.stores[d.from], dst = w.inv.stores[d.to];
  if (!src || !dst) { w.tasks.cancel(w, t); wk.finishTask(w); return; }
  switch (wk.phase) {
    case 'start': {
      if (!wk.goTo(w, carrySpot(w, src, wk, true))) { w.tasks.release(w, t); wk.finishTask(w); return; }
      wk.phase = 'toSrc'; t.state = 'travelling';
      break;
    }
    case 'toSrc':
      if (wk.move(w, dt)) { wk.phase = 'pick'; wk.workT = 0; t.state = 'preparing'; }
      break;
    case 'pick':
      wk.yaw = Math.atan2(src.x - wk.x, src.z - wk.z);
      wk.anim = 'pick'; wk.workT += dt;
      if (wk.workT > 2) {
        w.inv.take(src, d.mat, d.units); src.reserved[d.mat as Material] = Math.max(0, src.reserved[d.mat as Material] - d.units); d.picked = true;
        wk.carry = d.mat; wk.carryAmt = d.units;
        wk.goTo(w, carrySpot(w, dst, wk, false));
        wk.phase = 'toDst'; t.state = 'executing';
      }
      break;
    case 'toDst':
      if (wk.move(w, dt)) {
        dst.inbound[d.mat as Material] = Math.max(0, dst.inbound[d.mat as Material] - d.units);
        w.inv.put(dst, d.mat, d.units);
        wk.carry = ''; t.state = 'completing';
        w.tasks.complete(w, t); wk.finishTask(w);
      }
      break;
  }
}

/** Installing timber lagging planks between two H-beam soldier piles as a deep pit deepens:
 *  pick timber planks from the pit-side staging stack, carry them to the pit edge behind the guardrail,
 *  then feed each discrete horizontal plank down the H-beam flange channels and hammer wooden wedges tight. */
function laggingTask(w: World, wk: Worker, t: Task, dt: number) {
  const pit = w.earth.pits[t.d.pit];
  const bay = pit?.bays[t.d.bay];
  if (!pit || !bay || bay.depth >= t.d.target - 0.01) { wk.carry = ''; w.tasks.complete(w, t); wk.finishTask(w); return; }
  switch (wk.phase) {
    case 'start': {
      const sp = laggingStackPickSpot(wk.id);
      const dest = w.nav.passable(sp.x, sp.z, 0) ? sp : w.nav.nearestPassable(sp.x, sp.z, 0, 4);
      if (!dest || !wk.goTo(w, { mode: 'g', x: dest.x, z: dest.z })) { w.tasks.cancel(w, t); wk.finishTask(w); return; }
      wk.phase = 'toStack'; t.state = 'travelling';
      break;
    }
    case 'toStack':
      if (wk.move(w, dt)) { wk.phase = 'pick'; wk.workT = 0; t.state = 'preparing'; }
      break;
    case 'pick': {
      wk.yaw = Math.atan2(LAG.stackX - wk.x, LAG.stackZ - wk.z);
      wk.anim = 'pick'; wk.workT += dt;
      if (wk.workT < 1.0) break;
      const dest = w.nav.passable(bay.wx, bay.wz, 0) ? { x: bay.wx, z: bay.wz } : w.nav.nearestPassable(bay.wx, bay.wz, 0, 4);
      if (!dest || !wk.goTo(w, { mode: 'g', x: dest.x, z: dest.z })) { w.tasks.cancel(w, t); wk.finishTask(w); return; }
      wk.carry = 'lagging'; wk.carryAmt = 1;
      wk.phase = 'go'; t.state = 'travelling';
      break;
    }
    case 'go':
      if (wk.move(w, dt)) { wk.phase = 'work'; wk.workT = 0; wk.carry = ''; t.state = 'executing'; }
      break;
    case 'work': {
      const spot = laggingWorkSpot(bay, bay.depth);
      const tx = w.nav.passable(spot.x, spot.z, 0) ? spot.x : bay.wx;
      const tz = w.nav.passable(spot.x, spot.z, 0) ? spot.z : bay.wz;
      const dx = tx - wk.x, dz = tz - wk.z, dd = Math.hypot(dx, dz);
      if (dd > 0.04) {
        const sp = MAT_WALK * w.workFactor(), st = Math.min(dd, sp * dt);
        wk.x += (dx / dd) * st; wk.z += (dz / dd) * st;
        wk.yaw = Math.atan2(bay.x - wk.x, bay.z - wk.z);
        wk.speed = sp; wk.anim = 'walk';
        wk.updateY(w, dt);
        break;
      }
      wk.speed = 0;
      wk.anim = spot.anim;
      wk.yaw = spot.yaw;
      const prevRow = Math.floor((bay.depth + 1e-4) / LAG.pitch);
      const next = Math.min(t.d.target, bay.depth + dt * 0.25 * w.workFactor() * wk.skill);
      if (next > bay.depth) {
        bay.depth = next;
        const nextRow = Math.floor((bay.depth + 1e-4) / LAG.pitch);
        if (nextRow !== prevRow) pit.wallVer++;
      }
      if (bay.depth >= t.d.target - 0.01) {
        bay.depth = t.d.target; pit.wallVer++;
        w.tasks.complete(w, t); wk.finishTask(w);
      }
      break;
    }
  }
}

