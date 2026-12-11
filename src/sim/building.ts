// Building model: modular construction components (columns, beams, slabs, walls,
// facade panels, fit-out) and the work-package dependency graph that builds them.
import type { BuildingDef } from './layout.ts';
import { bRect } from './layout.ts';
import type { Material, Trade } from './config.ts';
import { CURE_BLINDING, CURE_COLUMN, CURE_SLAB_SET, CURE_RAFT } from './config.ts';
import { CLIMB, OPENING } from './craneGeometry.ts';
import { planBuildingCore, type CoreSpec, type SlabHole } from './interior.ts';

export type ElemType = 'col' | 'beam' | 'slab' | 'raft' | 'gbeam' | 'pile' | 'wall' | 'coreWall' | 'stair' | 'elev' | 'extStair' | 'facade' | 'fit' | 'roof' | 'scaf' | 'plug';
/** ANCHOR: tie anchor plate cast into an edge beam; PATCH: facade hole of a tie rod made good after the crane left. */
export const F = { REBAR: 1, FORM: 2, CONC: 4, CURED: 8, STRIP: 16, DONE: 32, MEP: 64, COMPACT: 128, BLIND: 256, ANCHOR: 512, PATCH: 1024 } as const;
/**
 * Tower-crane features of a building (docs/TOWER_CRANE.md): tie levels with the edge beams that get anchor plates,
 * the bay whose slabs keep an opening for an internal climbing crane (a `plug` element per level fills it once the
 * crane has gone), and whether the building waits for the crane to leave before its last works (patching, closures).
 */
export interface CraneOpts { ties?: { lv: number; beams: number[]; facades: number[] }[]; plugBay?: [number, number]; host?: boolean; dismantle?: boolean }
/** Height-based piling criterion: tall buildings (>= 20 m above grade) get cast-in-place foundation piles. */
export const needsPiles = (def: BuildingDef) => def.floors * def.floorH >= 20;

export interface Elem {
  id: number; t: ElemType; lv: number; zn: number;
  ix: number; iz: number; ax: number;
  x: number; z: number; w: number; d: number; vol: number;
  st: number; fill: number; pourT: number; wk: number;
  /** PC blinding concrete fill (0..1) and completion game-minute (-1 = not done), used on raft bays and ground beams. */
  bFill: number; bPourT: number;
}

export type WPKind =
  | 'prep' | 'piling' | 'retainingPile' | 'excavate' | 'pileChip' | 'pitCompact' | 'pitCompactHand' | 'blinding' | 'blindingCure'
  | 'gbeamRebar' | 'raftRebar' | 'raftForm' | 'raftPour' | 'raftCure' | 'raftStrip'
  | 'colRebar' | 'colForm' | 'colPour' | 'colCure' | 'colStrip'
  | 'slabForm' | 'slabRebar' | 'slabPour' | 'slabSet' | 'slabStrip'
  | 'pentRebar' | 'pentForm' | 'pentPour' | 'pentCure' | 'pentStrip'
  | 'elevRail' | 'elevDoor' | 'elevCar'
  | 'extStairUp' | 'extStairDown' | 'hoistOut' | 'hoistPatch'
  | 'scaffold' | 'facade' | 'mep' | 'finish' | 'roof' | 'backfill' | 'scaffoldDown' | 'cleanup'
  | 'tieAnchor' | 'craneTie' | 'craneOut' | 'patch' | 'plugForm' | 'plugRebar' | 'plugPour' | 'plugCure' | 'plugStrip';
export type WPCat = 'worker' | 'pour' | 'cure' | 'machine';
export type WPState = 'locked' | 'ready' | 'active' | 'done';

export interface WP {
  id: number; b: string; kind: WPKind; lv: number; zn: number;
  items: number[]; claim: number[]; done: number;
  deps: number[]; state: WPState;
  t0: number; t1: number; cureEnd: number; minT: number;
  block: string;
}

export interface WPSpec {
  label: string; cat: WPCat; trade?: Trade; mat?: Material; returns?: Material;
  anim: string; flag: number;
  dur: (e: Elem) => number; amt: (e: Elem) => number;
  stand: (k: number, base: number, top: number) => number;
  crew: number;
}
const one = () => 1;
export const WPS: Record<WPKind, WPSpec> = {
  prep: { label: '整地與壓實', cat: 'machine', anim: '', flag: 0, dur: one, amt: () => 0, stand: (k) => k, crew: 0 },
  piling: { label: '基樁鑽掘', cat: 'machine', anim: '', flag: F.CONC, dur: one, amt: () => 0, stand: (_k, b) => b, crew: 0 },
  retainingPile: { label: '擋土樁打設', cat: 'machine', anim: '', flag: 0, dur: one, amt: () => 0, stand: (_k, b) => b, crew: 0 },
  excavate: { label: '土方開挖', cat: 'machine', anim: '', flag: 0, dur: one, amt: () => 0, stand: (k) => k, crew: 0 },
  pileChip: { label: '樁頭打除', cat: 'worker', trade: 'laborer', anim: 'chip', flag: F.DONE, dur: () => 8, amt: () => 0, stand: (_k, b) => b, crew: 6 },
  pitCompact: { label: '坑底壓實', cat: 'machine', anim: '', flag: 0, dur: one, amt: () => 0, stand: (_k, b) => b, crew: 0 },
  pitCompactHand: { label: '坑底夯實', cat: 'worker', trade: 'laborer', anim: 'compact', flag: F.COMPACT, dur: () => 12, amt: () => 0, stand: (_k, b) => b, crew: 4 },
  blinding: { label: 'PC 墊底澆置', cat: 'pour', anim: 'vibrate', flag: F.BLIND, dur: one, amt: () => 0, stand: (_k, b) => b, crew: 2 },
  blindingCure: { label: 'PC 墊底養護', cat: 'cure', anim: '', flag: 0, dur: one, amt: () => 0, stand: (_k, b) => b, crew: 0 },
  gbeamRebar: { label: '地梁鋼筋', cat: 'worker', trade: 'rebar', mat: 'rebar', anim: 'tie', flag: F.REBAR, dur: () => 12, amt: () => 0.22, stand: (_k, b) => b, crew: 6 },
  raftRebar: { label: '筏基鋼筋', cat: 'worker', trade: 'rebar', mat: 'rebar', anim: 'tie', flag: F.REBAR, dur: () => 34, amt: () => 0.7, stand: (_k, b) => b, crew: 6 },
  raftForm: { label: '筏基側模', cat: 'worker', trade: 'carpenter', mat: 'formwork', anim: 'hammer', flag: F.FORM, dur: () => 16, amt: () => 0.25, stand: (_k, b) => b, crew: 6 },
  raftPour: { label: '筏基澆置', cat: 'pour', anim: 'vibrate', flag: F.CONC, dur: one, amt: () => 0, stand: (_k, b) => b, crew: 3 },
  raftCure: { label: '筏基養護', cat: 'cure', anim: '', flag: F.CURED, dur: one, amt: () => 0, stand: (_k, b) => b, crew: 0 },
  raftStrip: { label: '筏基拆側模', cat: 'worker', trade: 'carpenter', returns: 'formwork', anim: 'pry', flag: F.STRIP, dur: () => 10, amt: () => 0.25, stand: (_k, b) => b, crew: 6 },
  colRebar: { label: '柱牆鋼筋', cat: 'worker', trade: 'rebar', mat: 'rebar', anim: 'tie', flag: F.REBAR, dur: (e) => (e.t === 'coreWall' ? 9 : e.t === 'wall' ? 30 : 24), amt: (e) => (e.t === 'coreWall' ? 0.10 : e.t === 'wall' ? 0.45 : 0.25), stand: (k) => k - 1, crew: 6 },
  colForm: { label: '柱牆模板', cat: 'worker', trade: 'carpenter', mat: 'formwork', anim: 'hammer', flag: F.FORM, dur: (e) => (e.t === 'coreWall' ? 8 : e.t === 'wall' ? 26 : 20), amt: (e) => (e.t === 'coreWall' ? 0.10 : e.t === 'wall' ? 0.4 : 0.25), stand: (k) => k - 1, crew: 6 },
  colPour: { label: '柱牆澆置', cat: 'pour', anim: 'vibrate', flag: F.CONC, dur: one, amt: () => 0, stand: (k) => k - 1, crew: 2 },
  colCure: { label: '柱牆養護', cat: 'cure', anim: '', flag: F.CURED, dur: one, amt: () => 0, stand: (k) => k - 1, crew: 0 },
  colStrip: { label: '柱牆拆模', cat: 'worker', trade: 'carpenter', returns: 'formwork', anim: 'pry', flag: F.STRIP, dur: (e) => (e.t === 'coreWall' ? 5 : 10), amt: (e) => (e.t === 'coreWall' ? 0.10 : e.t === 'wall' ? 0.4 : 0.25), stand: (k) => k - 1, crew: 6 },
  slabForm: { label: '樑板模板支撐', cat: 'worker', trade: 'carpenter', mat: 'formwork', anim: 'hammer', flag: F.FORM, dur: (e) => (e.t === 'slab' ? 30 : e.t === 'stair' ? 12 : 11), amt: (e) => (e.t === 'slab' ? 1.0 : e.t === 'stair' ? 0.25 : 0.2), stand: (k) => k - 1, crew: 6 },
  slabRebar: { label: '樑板鋼筋', cat: 'worker', trade: 'rebar', mat: 'rebar', anim: 'tie', flag: F.REBAR, dur: (e) => (e.t === 'slab' ? 30 : e.t === 'stair' ? 10 : 11), amt: (e) => (e.t === 'slab' ? 0.5 : e.t === 'stair' ? 0.18 : 0.15), stand: (k) => k, crew: 6 },
  slabPour: { label: '樑板澆置', cat: 'pour', anim: 'vibrate', flag: F.CONC, dur: one, amt: () => 0, stand: (k) => k, crew: 3 },
  slabSet: { label: '樓板養護', cat: 'cure', anim: '', flag: 0, dur: one, amt: () => 0, stand: (k) => k, crew: 0 },
  slabStrip: { label: '樓板拆模', cat: 'worker', trade: 'carpenter', returns: 'formwork', anim: 'pry', flag: F.STRIP | F.CURED, dur: (e) => (e.t === 'slab' ? 16 : 6), amt: (e) => (e.t === 'slab' ? 1.0 : e.t === 'stair' ? 0.25 : 0.2), stand: (k) => k - 1, crew: 6 },
  // rooftop penthouse (elevator machine room + stair roof exit, docs/INTERIOR.md §3.1)
  pentRebar: { label: '屋突鋼筋', cat: 'worker', trade: 'rebar', mat: 'rebar', anim: 'tie', flag: F.REBAR, dur: () => 12, amt: () => 0.15, stand: (_k, _b, t) => t, crew: 4 },
  pentForm: { label: '屋突模板', cat: 'worker', trade: 'carpenter', mat: 'formwork', anim: 'hammer', flag: F.FORM, dur: () => 12, amt: () => 0.2, stand: (_k, _b, t) => t, crew: 4 },
  pentPour: { label: '屋突澆置', cat: 'worker', trade: 'concrete', anim: 'vibrate', flag: F.CONC, dur: () => 14, amt: () => 0, stand: (_k, _b, t) => t, crew: 3 },
  pentCure: { label: '屋突養護', cat: 'cure', anim: '', flag: F.CURED, dur: one, amt: () => 0, stand: (_k, _b, t) => t, crew: 0 },
  pentStrip: { label: '屋突拆模', cat: 'worker', trade: 'carpenter', returns: 'formwork', anim: 'pry', flag: F.STRIP, dur: () => 8, amt: () => 0.2, stand: (_k, _b, t) => t, crew: 4 },
  // permanent elevator installation chain (docs/INTERIOR.md §5.2)
  elevRail: { label: '電梯導軌與主機', cat: 'worker', trade: 'mep', mat: 'mep', anim: 'install', flag: F.DONE, dur: () => 14, amt: () => 0.25, stand: (_k, _b, t) => t, crew: 2 },
  elevDoor: { label: '電梯乘場門安裝', cat: 'worker', trade: 'mep', mat: 'mep', anim: 'install', flag: F.DONE, dur: () => 9, amt: () => 0.12, stand: (k) => k - 1, crew: 3 },
  elevCar: { label: '電梯車廂與試車', cat: 'worker', trade: 'mep', mat: 'mep', anim: 'install', flag: F.DONE, dur: () => 16, amt: () => 0.25, stand: (_k, b) => b, crew: 2 },
  // exterior temporary stair tower (B/C/D) & construction hoist removal (A) (docs/INTERIOR.md §5.4)
  extStairUp: { label: '施工梯塔搭設', cat: 'worker', trade: 'laborer', anim: 'install', flag: F.DONE, dur: () => 7, amt: () => 0, stand: (k) => k - 1, crew: 2 },
  extStairDown: { label: '施工梯塔拆除', cat: 'worker', trade: 'laborer', anim: 'pry', flag: F.STRIP, dur: () => 6, amt: () => 0, stand: (k) => k - 1, crew: 2 },
  hoistOut: { label: '施工電梯拆除', cat: 'worker', trade: 'laborer', anim: 'pry', flag: F.STRIP, dur: () => 18, amt: () => 0, stand: () => 0, crew: 3 },
  hoistPatch: { label: '電梯口外牆封閉與大門', cat: 'worker', trade: 'facade', mat: 'facade', anim: 'install', flag: F.PATCH, dur: () => 10, amt: () => 0.2, stand: (k) => k - 1, crew: 3 },
  scaffold: { label: '外架搭設', cat: 'worker', trade: 'laborer', anim: 'install', flag: F.DONE, dur: () => 12, amt: () => 0, stand: (k) => k - 1, crew: 3 },
  facade: { label: '外牆板安裝', cat: 'worker', trade: 'facade', mat: 'facade', anim: 'install', flag: F.DONE, dur: () => 26, amt: () => 1, stand: (k) => k - 1, crew: 4 },
  mep: { label: '機電管線', cat: 'worker', trade: 'mep', mat: 'mep', anim: 'drill', flag: F.MEP, dur: () => 32, amt: () => 0.6, stand: (k) => k - 1, crew: 4 },
  finish: { label: '室內隔間裝修', cat: 'worker', trade: 'laborer', mat: 'blocks', anim: 'trowel', flag: F.DONE, dur: () => 30, amt: () => 0.6, stand: (k) => k - 1, crew: 4 },
  roof: { label: '屋頂女兒牆與設備', cat: 'worker', trade: 'laborer', mat: 'blocks', anim: 'trowel', flag: F.DONE, dur: () => 18, amt: () => 0.4, stand: (_k, _b, t) => t, crew: 3 },
  backfill: { label: '基礎回填', cat: 'machine', anim: '', flag: 0, dur: one, amt: () => 0, stand: (k) => k, crew: 0 },
  scaffoldDown: { label: '外架拆除', cat: 'worker', trade: 'laborer', anim: 'pry', flag: F.STRIP, dur: () => 7, amt: () => 0, stand: (k) => k - 1, crew: 3 },
  cleanup: { label: '場地清理', cat: 'worker', trade: 'laborer', anim: 'sweep', flag: F.DONE, dur: () => 16, amt: () => 0, stand: () => 0, crew: 4 },
  // tower crane (docs/TOWER_CRANE.md): anchor plates tied into the edge beam cage before the pour; the tie itself (done
  // by the crane's erection crew, src/sim/craneWorks.ts); the crane gone from site; then facade holes made good and
  // the climbing openings closed (form, bars, concrete, cure, strip)
  tieAnchor: { label: '附著預埋鋼板', cat: 'worker', trade: 'rebar', anim: 'weld', flag: F.ANCHOR, dur: () => 16, amt: () => 0, stand: (k) => k, crew: 2 },
  craneTie: { label: '塔吊附著', cat: 'machine', anim: '', flag: 0, dur: one, amt: () => 0, stand: (k) => k, crew: 0 },
  craneOut: { label: '塔吊拆除', cat: 'machine', anim: '', flag: 0, dur: one, amt: () => 0, stand: (k) => k, crew: 0 },
  patch: { label: '外牆附著孔修補', cat: 'worker', trade: 'facade', anim: 'install', flag: F.PATCH, dur: () => 18, amt: () => 0, stand: (k) => k - 1, crew: 2 },
  plugForm: { label: '樓板開口封模', cat: 'worker', trade: 'carpenter', mat: 'formwork', anim: 'hammer', flag: F.FORM, dur: () => 14, amt: () => 0.3, stand: (k) => k - 1, crew: 2 },
  plugRebar: { label: '樓板開口綁筋', cat: 'worker', trade: 'rebar', mat: 'rebar', anim: 'tie', flag: F.REBAR, dur: () => 12, amt: () => 0.1, stand: (k) => k, crew: 2 },
  plugPour: { label: '樓板開口澆置', cat: 'worker', trade: 'concrete', anim: 'vibrate', flag: F.CONC, dur: () => 22, amt: () => 0, stand: (k) => k, crew: 2 },
  plugCure: { label: '開口混凝土養護', cat: 'cure', anim: '', flag: F.CURED, dur: one, amt: () => 0, stand: (k) => k, crew: 0 },
  plugStrip: { label: '開口拆模', cat: 'worker', trade: 'carpenter', returns: 'formwork', anim: 'pry', flag: F.STRIP, dur: () => 8, amt: () => 0.3, stand: (k) => k - 1, crew: 2 },
};
export const CURE_TIME: Partial<Record<WPKind, number>> = { blindingCure: CURE_BLINDING, colCure: CURE_COLUMN, slabSet: CURE_SLAB_SET, raftCure: CURE_RAFT, plugCure: CURE_SLAB_SET, pentCure: CURE_COLUMN };
/** Size of an internal-climbing slab opening (the plug filling it later). */
export const PLUG = 2.6;

const NONE: Elem[] = [];

export class Building {
  def: BuildingDef;
  id: string;
  xs: number[] = []; zs: number[] = [];
  nx = 0; nz = 0;
  base = 0; top = 0;
  elems: Elem[] = [];
  wps: number[] = [];     // ids of work packages (stored in world.wps)
  priority = 1;
  version = 0;
  phase = '';
  complete = false;
  navBlocked = false;
  colSize = 0.6;
  /** Permanent vertical circulation core (stairwell, elevator shafts, riser, penthouse, atrium; docs/INTERIOR.md). */
  core: CoreSpec;

  constructor(def: BuildingDef) {
    this.def = def; this.id = def.id;
    let x = def.x0; this.xs.push(x); for (const b of def.bayX) { x += b; this.xs.push(x); }
    let z = def.z0; this.zs.push(z); for (const b of def.bayZ) { z += b; this.zs.push(z); }
    this.nx = def.bayX.length; this.nz = def.bayZ.length;
    this.base = -def.basements; this.top = def.floors;
    this.colSize = def.id === 'A' ? 0.6 : 0.5;
    this.core = planBuildingCore(def);
  }
  get rect() { return bRect(this.def); }
  /** Slabs and rafts of `elems`, in its order: `deck` by level (both kinds), `slab` by level, `raft` all of them;
   *  the basement walls and the facade panels by level too (isFloorSealed).
   *  Derived from `elems` (an element's kind and level never change) and built again when the array is another or
   *  longer (World load replaces it; generateElements adds to it). Not saved: nothing but `elems` decides it. */
  private ix: { of: Elem[]; n: number; deck: Map<number, Elem[]>; slab: Map<number, Elem[]>; raft: Elem[]; wall: Map<number, Elem[]>; facade: Map<number, Elem[]> } | null = null;
  private slabIndex() {
    const E = this.elems;
    if (this.ix && this.ix.of === E && this.ix.n === E.length) return this.ix;
    const deck = new Map<number, Elem[]>(), slab = new Map<number, Elem[]>(), raft: Elem[] = [];
    const wall = new Map<number, Elem[]>(), facade = new Map<number, Elem[]>();
    const put = (m: Map<number, Elem[]>, e: Elem) => { const a = m.get(e.lv); if (a) a.push(e); else m.set(e.lv, [e]); };
    for (const e of E) {
      if (e.t === 'slab') { put(deck, e); put(slab, e); }
      else if (e.t === 'raft') { put(deck, e); raft.push(e); }
      else if (e.t === 'wall') put(wall, e);
      else if (e.t === 'facade') put(facade, e);
    }
    return (this.ix = { of: E, n: E.length, deck, slab, raft, wall, facade });
  }
  /** Top-of-slab elevation for slab level k (levels above `top` rise by the rooftop penthouse height). */
  levelY(k: number): number {
    const d = this.def;
    if (k <= 0) return d.groundY + k * d.basementH;
    if (k > this.top) return d.groundY + this.top * d.floorH + (k - this.top) * this.core.penthouse.h;
    return d.groundY + k * d.floorH;
  }
  /** Actual walkable surface elevation at (x, z) on level k: pit floor → blinding → rebar mat → cast raft, or deck → rebar → cast slab. */
  floorYAt(k: number, x: number, z: number, groundY: number): number {
    const r = this.rect, lvY = this.levelY(k);
    if (x < r.x0 - 0.5 || x > r.x1 + 0.5 || z < r.z0 - 0.5 || z > r.z1 + 0.5) {
      return k === this.base ? (this.structureTop() >= this.base ? lvY : groundY) : lvY;
    }
    const ix = this.slabIndex();
    if (k === this.base) {
      let best: Elem | undefined, bd = Infinity;
      for (const e of ix.raft) {
        const d = Math.max(0, Math.abs(x - e.x) - e.w / 2) + Math.max(0, Math.abs(z - e.z) - e.d / 2);
        if (d < bd) { bd = d; best = e; if (d === 0) break; }
      }
      if (!best) return lvY;
      if ((best.st & F.CONC) || best.fill > 0.5) return lvY;
      if (best.st & F.REBAR) return lvY - 0.05;
      if ((best.st & F.BLIND) || best.bFill > 0.5) return lvY - 0.51;
      return groundY;
    }
    let best: Elem | undefined, bd = Infinity;
    for (const e of ix.slab.get(k) ?? NONE) {
      const d = Math.max(0, Math.abs(x - e.x) - e.w / 2) + Math.max(0, Math.abs(z - e.z) - e.d / 2);
      if (d < bd) { bd = d; best = e; if (d === 0) break; }
    }
    if (!best) return lvY;
    if ((best.st & F.CONC) || best.fill > 0.5) return lvY;
    if (best.st & F.REBAR) return lvY - 0.03;
    return lvY - 0.205;
  }
  storeyH(k: number) { return this.levelY(k) - this.levelY(k - 1); }
  zoneOf(x: number): number {
    const r = this.rect, Z = this.def.zones;
    return Math.max(0, Math.min(Z - 1, Math.floor(((x - 0.01) - r.x0) / ((r.x1 - r.x0) / Z))));
  }
  /** Highest slab level whose concrete is placed everywhere. */
  structureTop(): number {
    const deck = this.slabIndex().deck;
    let top = this.base - 1;
    for (let k = this.base; k <= this.top; k++) {
      const all = deck.get(k);
      if (!all) break;
      let cast = true;
      for (const e of all) if (!(e.st & F.CONC)) { cast = false; break; }
      if (cast) top = k; else break;
    }
    return top;
  }
  /** Highest structure point (for crane clearance). */
  heightNow(): number {
    let h = this.levelY(this.base);
    for (const e of this.elems) {
      if ((e.t === 'col' || e.t === 'wall' || e.t === 'coreWall') && e.st) h = Math.max(h, this.levelY(e.lv) + 1.2);
      if ((e.t === 'slab' || e.t === 'beam') && e.st) h = Math.max(h, this.levelY(e.lv) + 1.2);
    }
    return h;
  }

  /** Bay of the internal-climbing opening, if any (set by generateElements). */
  plugBay: [number, number] | null = null;
  /** True if `e` is a floor slab bay that holds an internal-climbing opening. */
  hasOpening(e: Elem): boolean {
    return !!this.plugBay && e.t === 'slab' && e.lv >= 1 && e.ix === this.plugBay[0] && e.iz === this.plugBay[1];
  }
  /** All rectangular openings (world XZ) cut through slab element `e`: internal climbing crane, elevator shafts, stairwell, mall atrium. */
  slabHoles(e: Elem): SlabHole[] {
    if (e.t !== 'slab' || e.lv > this.top) return [];
    const out: SlabHole[] = [];
    if (this.hasOpening(e)) {
      const H = OPENING.half;
      out.push({ x0: e.x - H, z0: e.z - H, x1: e.x + H, z1: e.z + H, kind: 'crane', guard: true });
    }
    if (e.lv >= this.base + 1 && e.lv <= this.top) {
      const st = this.core.stair;
      if (st.bay[0] === e.ix && st.bay[1] === e.iz) out.push(st.hole);
      for (const el of this.core.elevators) {
        if (el.bay[0] === e.ix && el.bay[1] === e.iz) out.push(el.hole);
      }
      if (this.core.atrium && e.lv >= this.core.atrium.fromLv && e.lv < this.top) {
        for (const ah of this.core.atrium.holes) {
          if (ah.bay[0] === e.ix && ah.bay[1] === e.iz) out.push(ah.hole);
        }
      }
    }
    return out;
  }
  /** True if storey `s` (standing on slab `s - 1`, capped by slab `s`) is completely enclosed by cast upper slab & finished outer walls. */
  isFloorSealed(s: number): boolean {
    if (s > this.top || s < this.base + 1) return false;
    const ix = this.slabIndex();
    const upperSlabs = ix.slab.get(s) ?? NONE;
    if (!upperSlabs.length || !upperSlabs.every((e) => (e.st & F.CONC) !== 0)) return false;
    if (s <= 0) {
      const walls = ix.wall.get(s) ?? NONE;
      return walls.length > 0 && walls.every((e) => (e.st & F.CONC) !== 0);
    }
    const facs = ix.facade.get(s) ?? NONE;
    return facs.length > 0 && facs.every((e) => (e.st & F.DONE) !== 0);
  }
  /** True when the permanent RC stair is cured & stripped continuously from `base` up to floor level `lv`. */
  stairReadyTo(lv: number): boolean {
    if (lv <= this.base) return true;
    for (let s = this.base + 1; s <= lv; s++) {
      const st = this.elems.find((e) => e.t === 'stair' && e.lv === s);
      if (!st || !(st.st & F.STRIP)) return false;
    }
    return true;
  }
  /** True when at least one permanent elevator has finished car assembly & commissioning. */
  elevReady(): boolean {
    return this.elems.some((e) => e.t === 'elev' && e.ax === 2 && (e.st & F.DONE) !== 0);
  }
  /** True once the exterior construction hoist (Building A) has been dismantled. */
  hoistRemoved(): boolean {
    const h = this.elems.find((e) => e.t === 'extStair' && e.ax === 9);
    return !!h && (h.st & F.STRIP) !== 0;
  }
  /** True once the hoist portal on east facade panel `e` has been closed (after hoist dismantling). */
  hoistPortalPatched(lv: number): boolean {
    const f = this.elems.find((e) => e.t === 'facade' && e.lv === lv && e.ax === 3 && Math.abs(e.z - this.def.access.z) < e.w * 0.55);
    return !!f && (f.st & F.PATCH) !== 0;
  }
  /** Highest floor reached by erected exterior temporary stair tower (B/C/D). */
  extStairTop(): number {
    const sts = this.elems.filter((e) => e.t === 'extStair' && e.ax !== 9);
    if (!sts.length) return this.structureTop();
    let top = this.base - 1;
    for (const e of sts) if ((e.st & F.DONE) && !(e.st & F.STRIP)) top = Math.max(top, e.lv);
    return top;
  }
  /** The plug element filling the internal-climbing opening on slab level `lv`, if any. */
  plugAt(lv: number): Elem | undefined {
    if (!this.plugBay || lv < 1) return undefined;
    return this.elems.find((e) => e.t === 'plug' && e.lv === lv);
  }
  /** Unclosed internal-climbing slab opening on level `lv` (for guardrails, worker clearance and fit-out). */
  openHoleAt(lv: number): { cx: number; cz: number; half: number } | null {
    const pl = this.plugAt(lv);
    if (!pl || (pl.st & F.CONC)) return null;
    return { cx: pl.x, cz: pl.z, half: OPENING.half };
  }
  /** Tower-crane features of this building (ties with their anchor beams and slit facade panels; set by buildStatic). */
  crane: CraneOpts = {};
  generateElements(o: CraneOpts = {}) {
    const E = this.elems;
    this.plugBay = o.plugBay ?? null;
    this.core = planBuildingCore(this.def, this.plugBay);
    const add = (t: ElemType, lv: number, ix: number, iz: number, ax: number, x: number, z: number, w: number, d: number, vol: number) => {
      E.push({ id: E.length, t, lv, zn: this.zoneOf(x), ix, iz, ax, x, z, w, d, vol, st: 0, fill: 0, pourT: -1, wk: 0, bFill: 0, bPourT: -1 });
    };
    const { xs, zs, nx, nz } = this;
    const perim = (fn: (side: number, idx: number, x: number, z: number, len: number) => void) => {
      for (let i = 0; i < nx; i++) fn(0, i, (xs[i] + xs[i + 1]) / 2, zs[0], xs[i + 1] - xs[i]);
      for (let i = 0; i < nx; i++) fn(1, i, (xs[i] + xs[i + 1]) / 2, zs[nz], xs[i + 1] - xs[i]);
      for (let k = 0; k < nz; k++) fn(2, k, xs[0], (zs[k] + zs[k + 1]) / 2, zs[k + 1] - zs[k]);
      for (let k = 0; k < nz; k++) fn(3, k, xs[nx], (zs[k] + zs[k + 1]) / 2, zs[k + 1] - zs[k]);
    };
    // foundation piles under every column grid node for tall buildings (>= 20 m)
    if (needsPiles(this.def)) {
      const pileVol = Math.PI * 0.4 * 0.4 * 22; // 0.8 m dia x 22 m deep cast-in-place shaft
      for (let k = 0; k <= nz; k++) for (let i = 0; i <= nx; i++) add('pile', this.base, i, k, 0, xs[i], zs[k], 0.8, 0.8, pileVol);
    }
    // raft + ground beams (along every column grid line, inset 0.3 m on perimeter edges so side forms stay outside)
    for (let k = 0; k < nz; k++) for (let i = 0; i < nx; i++) {
      const w = xs[i + 1] - xs[i], d = zs[k + 1] - zs[k];
      add('raft', this.base, i, k, 0, (xs[i] + xs[i + 1]) / 2, (zs[k] + zs[k + 1]) / 2, w, d, w * d * 0.5);
    }
    for (let k = 0; k <= nz; k++) for (let i = 0; i < nx; i++) {
      const len = xs[i + 1] - xs[i];
      const gz = k === 0 ? zs[0] + 0.3 : k === nz ? zs[nz] - 0.3 : zs[k];
      add('gbeam', this.base, i, k, 0, (xs[i] + xs[i + 1]) / 2, gz, len, 0.6, len * 0.6 * 0.34);
    }
    for (let i = 0; i <= nx; i++) for (let k = 0; k < nz; k++) {
      const len = zs[k + 1] - zs[k];
      const gx = i === 0 ? xs[0] + 0.3 : i === nx ? xs[nx] - 0.3 : xs[i];
      add('gbeam', this.base, i, k, 1, gx, (zs[k] + zs[k + 1]) / 2, 0.6, len, len * 0.6 * 0.34);
    }
    const cs = this.colSize;
    const core = this.core;
    for (let s = this.base + 1; s <= this.top; s++) {
      const h = this.storeyH(s) - 0.2;
      for (let k = 0; k <= nz; k++) for (let i = 0; i <= nx; i++) add('col', s, i, k, 0, xs[i], zs[k], cs, cs, cs * cs * h);
      if (s <= 0) perim((side, idx, x, z, len) => add('wall', s, idx, side, side, x, z, len, 0.3, len * 0.3 * h));
      // RC core shear walls (stairwell + elevator shafts, one grouped element per core bay per storey)
      for (const [ci, ck] of core.coreBays) {
        const segs = core.coreWalls.filter((w) => w.bay[0] === ci && w.bay[1] === ck);
        if (!segs.length) continue;
        const w = xs[ci + 1] - xs[ci], d = zs[ck + 1] - zs[ck];
        const totalLen = segs.reduce((a, sg) => a + sg.len, 0);
        add('coreWall', s, ci, ck, 0, (xs[ci] + xs[ci + 1]) / 2, (zs[ck] + zs[ck + 1]) / 2, w, d, totalLen * 0.18 * h * 0.55);
      }
      for (let k = 0; k <= nz; k++) for (let i = 0; i < nx; i++) {
        const len = xs[i + 1] - xs[i]; add('beam', s, i, k, 0, (xs[i] + xs[i + 1]) / 2, zs[k], len, 0.3, len * 0.3 * 0.35);
      }
      for (let i = 0; i <= nx; i++) for (let k = 0; k < nz; k++) {
        const len = zs[k + 1] - zs[k]; add('beam', s, i, k, 1, xs[i], (zs[k] + zs[k + 1]) / 2, 0.3, len, len * 0.3 * 0.35);
      }
      for (let k = 0; k < nz; k++) for (let i = 0; i < nx; i++) {
        const w = xs[i + 1] - xs[i], d = zs[k + 1] - zs[k];
        add('slab', s, i, k, 0, (xs[i] + xs[i + 1]) / 2, (zs[k] + zs[k + 1]) / 2, w, d, w * d * 0.18);
      }
      // Double-flight RC permanent staircase connecting (s - 1) -> s
      const st = core.stair;
      add('stair', s, st.bay[0], st.bay[1], st.axis === 'z' ? 1 : 0, (st.x0 + st.x1) / 2, (st.z0 + st.z1) / 2, st.x1 - st.x0, st.z1 - st.z0, 2.2);
      if (s >= 1) {
        perim((side, idx, x, z, len) => add('scaf', s, idx, side, side, x, z, len, 1.2, 0));
        perim((side, idx, x, z, len) => add('facade', s, idx, side, side, x, z, len, 0.25, 0));
      }
      // Exterior temporary stair tower section (B/C/D) built & dismantled floor-by-floor
      if (this.def.access.kind === 'stair' && s >= 1) {
        add('extStair', s, 0, 0, 0, this.def.access.x, this.def.access.z, 1.6, 3.1, 0);
      }
      for (let k = 0; k < nz; k++) for (let i = 0; i < nx; i++) {
        add('fit', s, i, k, 0, (xs[i] + xs[i + 1]) / 2, (zs[k] + zs[k + 1]) / 2, xs[i + 1] - xs[i], zs[k + 1] - zs[k], 0);
      }
      if (o.plugBay && s >= 1) {
        const [i, k] = o.plugBay;
        add('plug', s, i, k, 0, (xs[i] + xs[i + 1]) / 2, (zs[k] + zs[k + 1]) / 2, PLUG, PLUG, PLUG * PLUG * 0.18);
      }
    }
    // Rooftop penthouse (elevator machine room + stair roof exit) on lv = top + 1 over core bays
    const pent = core.penthouse;
    const pentH = this.storeyH(this.top + 1) - 0.2;
    for (const [ci, ck] of pent.bays) {
      const w = xs[ci + 1] - xs[ci], d = zs[ck + 1] - zs[ck];
      const cx = (xs[ci] + xs[ci + 1]) / 2, cz = (zs[ck] + zs[ck + 1]) / 2;
      add('coreWall', this.top + 1, ci, ck, 1, cx, cz, w, d, (w + d) * 2 * 0.18 * pentH * 0.5);
      add('slab', this.top + 1, ci, ck, 1, cx, cz, w, d, w * d * 0.18);
    }
    // Permanent elevator installation elements: ax=0 rail+machine (per shaft), ax=1 landing door (per shaft & floor), ax=2 car+commissioning (per shaft)
    for (const el of core.elevators) {
      const ecx = (el.x0 + el.x1) / 2, ecz = (el.z0 + el.z1) / 2;
      add('elev', this.top, el.idx, 0, 0, ecx, ecz, el.x1 - el.x0, el.z1 - el.z0, 0);
      for (let s = this.base + 1; s <= this.top; s++) {
        add('elev', s, el.idx, s, 1, el.doorX, el.doorZ, el.doorW, 0.25, 0);
      }
      add('elev', this.base + 1, el.idx, 0, 2, ecx, ecz, el.carW, el.carD, 0);
    }
    // Exterior construction hoist removal marker (Building A)
    if (this.def.access.kind === 'hoist') {
      add('extStair', 0, 0, 0, 9, this.def.access.x, this.def.access.z, 2.0, 2.4, 0);
    }
    perim((side, idx, x, z, len) => add('roof', this.top + 1, idx, side, side, x, z, len, 0.25, 0));
    add('roof', this.top + 1, -1, -1, 9, (pent.x0 + pent.x1) / 2, (pent.z0 + pent.z1) / 2, pent.x1 - pent.x0, pent.z1 - pent.z0, 0);
    // cleanup points (ground level, around the building)
    const r = this.rect;
    for (let k = 0; k < 6; k++) {
      const a = (k / 6) * Math.PI * 2;
      const cx = (r.x0 + r.x1) / 2 + Math.cos(a) * ((r.x1 - r.x0) / 2 + 3), cz = (r.z0 + r.z1) / 2 + Math.sin(a) * ((r.z1 - r.z0) / 2 + 3);
      E.push({ id: E.length, t: 'roof', lv: -99, zn: 0, ix: k, iz: 0, ax: 8, x: cx, z: cz, w: 1, d: 1, vol: 0, st: 0, fill: 0, pourT: -1, wk: 0, bFill: 0, bPourT: -1 });
    }
  }

  /** Generate work packages; `mk` allocates a WP in the world and returns its id. */
  generateWPs(mk: (kind: WPKind, lv: number, zn: number, items: number[], deps: number[]) => number, o: CraneOpts = {}) {
    const Z = this.def.zones, base = this.base, top = this.top;
    const tieAt = (lv: number) => o.ties?.find((t) => t.lv === lv);
    const tieWP: number[] = [];
    const E = this.elems;
    const sel = (pred: (e: Elem) => boolean) => E.filter(pred).map((e) => e.id);
    const zones = Array.from({ length: Z }, (_, i) => i);
    const hasPrep = this.def.startState === 'siteprep';
    const prep = hasPrep ? mk('prep', 0, 0, [], []) : -1;
    const preExc: number[] = [];
    if (prep >= 0) preExc.push(prep);
    if (needsPiles(this.def)) preExc.push(mk('piling', base, 0, sel((e) => e.t === 'pile'), []));
    if (this.def.pit?.ramp) preExc.push(mk('retainingPile', base, 0, [], []));
    const exc = this.def.pit ? mk('excavate', base, 0, [], preExc) : -1;
    let pre = exc >= 0 ? [exc] : preExc;
    if (needsPiles(this.def)) {
      const chip = mk('pileChip', base, 0, sel((e) => e.t === 'pile'), pre);
      pre = [chip];
    }
    if (this.def.pit) {
      const pc = this.def.pit.ramp
        ? mk('pitCompact', base, 0, [], pre)
        : mk('pitCompactHand', base, 0, sel((e) => e.t === 'raft'), pre);
      pre = [pc];
    }
    const raftCure: number[] = [];
    const raftStrip: number[] = [];
    for (const z of zones) {
      const items = sel((e) => e.t === 'raft' && e.zn === z);
      const gbItems = sel((e) => e.t === 'gbeam' && e.zn === z);
      const pourItems = [...gbItems, ...items];
      const edge = items.filter((id) => { const e = E[id]; return e.ix === 0 || e.ix === this.nx - 1 || e.iz === 0 || e.iz === this.nz - 1; });
      const formItems = edge.length ? edge : items;
      const bl = mk('blinding', base, z, pourItems, pre);
      const bc = mk('blindingCure', base, z, pourItems, [bl]);
      const gb = mk('gbeamRebar', base, z, gbItems, [bc]);
      const a = mk('raftRebar', base, z, items, [gb]);
      const b = mk('raftForm', base, z, formItems, [a]);
      const c = mk('raftPour', base, z, pourItems, [b]);
      const rc = mk('raftCure', base, z, pourItems, [c]);
      raftCure.push(rc);
      raftStrip.push(mk('raftStrip', base, z, formItems, [rc]));
    }
    const shallowBackfill = this.def.pit && this.def.basements === 0 ? mk('backfill', 0, 0, [], raftStrip) : -1;
    let prevSet = raftCure;
    const facades: number[] = [], finishes: number[] = [];
    let slabStripTop: number[] = [];
    let backfillDep: number[] = [];
    const scafIds: number[] = [];
    const setByLevel: number[][] = [];
    const stripByLevel: number[][] = [];
    const scafByLevel: number[] = [];
    const extStairUpByLv: number[] = [];
    for (let s = base + 1; s <= top; s++) {
      const set: number[] = [], strip: number[] = [];
      for (const z of zones) {
        const vert = sel((e) => (e.t === 'col' || e.t === 'wall' || e.t === 'coreWall') && e.lv === s && e.zn === z);
        const horiz = sel((e) => (e.t === 'slab' || e.t === 'beam' || e.t === 'stair') && e.lv === s && e.zn === z);
        const cr = mk('colRebar', s, z, vert, [prevSet[z]]);
        const cf = mk('colForm', s, z, vert, [cr]);
        const cp = mk('colPour', s, z, vert, [cf]);
        const cc = mk('colCure', s, z, vert, [cp]);
        const cs = mk('colStrip', s, z, vert, [cc]);
        const sf = mk('slabForm', s, z, horiz, [cs]);
        const sr = mk('slabRebar', s, z, horiz, [sf]);
        // anchor plates for a crane tie go into the edge beam cage before the pour
        const tie = tieAt(s), beams = tie ? tie.beams.filter((id) => E[id].zn === z) : [];
        const anc = beams.length ? mk('tieAnchor', s, z, beams, [sr]) : -1;
        const sp = mk('slabPour', s, z, horiz, anc >= 0 ? [sr, anc] : [sr]);
        const ss = mk('slabSet', s, z, horiz, [sp]);
        const st = mk('slabStrip', s, z, horiz, [ss]);
        set.push(ss); strip.push(st);
      }
      setByLevel[s] = set; stripByLevel[s] = strip;
      // the tie goes in once its slab has set (the crane's crew waits for the concrete strength itself); the scaffold
      // over it waits for the rods, which are lowered into place from above
      const tie = tieAt(s);
      if (tie) {
        const zs0 = [...new Set(tie.beams.map((id) => E[id].zn))];
        tieWP[s] = mk('craneTie', s, zs0[0] ?? 0, [], zs0.map((z) => set[z]));
      }
      if (s >= 1) {
        const scDeps = [...prevSet];
        if (s === 1 && shallowBackfill >= 0) scDeps.push(shallowBackfill);
        if (s > 1) scDeps.push(scafByLevel[s - 1]);
        if (tieWP[s - 1] !== undefined) scDeps.push(tieWP[s - 1]);
        const sc = mk('scaffold', s, 0, sel((e) => e.t === 'scaf' && e.lv === s), scDeps);
        scafByLevel[s] = sc; scafIds.push(sc);
        if (this.def.access.kind === 'stair') {
          const esItems = sel((e) => e.t === 'extStair' && e.lv === s && e.ax !== 9);
          if (esItems.length) {
            const esDeps = [...prevSet];
            if (s === 1 && shallowBackfill >= 0) esDeps.push(shallowBackfill);
            if (s > 1 && extStairUpByLv[s - 1] !== undefined) esDeps.push(extStairUpByLv[s - 1]);
            extStairUpByLv[s] = mk('extStairUp', s, 0, esItems, esDeps);
          }
        }
      }
      if (s === 0) backfillDep = set;
      prevSet = set;
      slabStripTop = strip;
    }
    for (let s = base + 1; s <= top; s++) {
      let fac = -1;
      if (s >= 1) {
        const deps = [...stripByLevel[s], scafByLevel[s]];
        if (s < top) deps.push(...setByLevel[s + 1]);
        fac = mk('facade', s, 0, sel((e) => e.t === 'facade' && e.lv === s), deps);
        facades.push(fac);
      }
      const mep = mk('mep', s, 0, sel((e) => e.t === 'fit' && e.lv === s), fac >= 0 ? [fac] : [...stripByLevel[s]]);
      finishes.push(mk('finish', s, 0, sel((e) => e.t === 'fit' && e.lv === s), [mep]));
    }
    // Rooftop penthouse (elevator machine room + stair roof exit)
    const pentItems = sel((e) => (e.t === 'coreWall' || e.t === 'slab') && e.lv === top + 1);
    let pentStrip = -1;
    if (pentItems.length) {
      const pr = mk('pentRebar', top + 1, 0, pentItems, [...setByLevel[top]]);
      const pf = mk('pentForm', top + 1, 0, pentItems, [pr]);
      const pp = mk('pentPour', top + 1, 0, pentItems, [pf]);
      const pc = mk('pentCure', top + 1, 0, pentItems, [pp]);
      pentStrip = mk('pentStrip', top + 1, 0, pentItems, [pc]);
    }
    const roof = mk('roof', top, 0, sel((e) => e.t === 'roof' && e.lv === top + 1), pentStrip >= 0 ? [...slabStripTop, pentStrip] : slabStripTop);
    // Permanent elevator installation (rails & machine -> landing doors -> car & commissioning)
    const elevFinal: number[] = [];
    const railItems = sel((e) => e.t === 'elev' && e.ax === 0);
    if (railItems.length) {
      const erDeps = pentStrip >= 0 ? [pentStrip] : [...slabStripTop];
      const er = mk('elevRail', top, 0, railItems, erDeps);
      const doorWPs: number[] = [];
      for (let s = base + 1; s <= top; s++) {
        const di = sel((e) => e.t === 'elev' && e.ax === 1 && e.lv === s);
        if (di.length) doorWPs.push(mk('elevDoor', s, 0, di, [er, ...stripByLevel[s]]));
      }
      const carItems = sel((e) => e.t === 'elev' && e.ax === 2);
      if (carItems.length) elevFinal.push(mk('elevCar', base + 1, 0, carItems, doorWPs.length ? doorWPs : [er]));
    }
    const bf = shallowBackfill >= 0 ? shallowBackfill : (this.def.basements > 0 ? mk('backfill', 0, 0, [], backfillDep) : -1);
    // the crane leaves once every structure on site is up (P4: src/sim/craneWorks.ts finishes craneOut); then the tie
    // holes in the facade are made good and the climbing openings are closed. Until P4 dismantling is enabled, do not
    // block building completion with an unfinishable craneOut package.
    const craneOut = o.host && o.dismantle ? mk('craneOut', top, 0, [], [...setByLevel[top]]) : -1;
    const patches: number[] = [];
    if (craneOut >= 0) for (const t of o.ties ?? []) if (t.facades.length) patches[t.lv] = mk('patch', t.lv, 0, t.facades, [craneOut, facades[t.lv - 1]]);
    const plugs: number[] = [];
    if (o.plugBay) {
      let maxClimbBase = 0;
      for (let lv = CLIMB.storeys; lv + CLIMB.ahead - CLIMB.storeys <= top; lv += CLIMB.storeys) maxClimbBase = lv;
      for (let s = 1; s <= top; s++) {
        const items = sel((e) => e.t === 'plug' && e.lv === s);
        if (!items.length) continue;
        // Openings below the crane's final base frame clear as the crane climbs up; upper ones wait for dismantling (P4).
        const pfDeps = [...stripByLevel[s], ...(craneOut >= 0 && s >= maxClimbBase ? [craneOut] : [])];
        const pf = mk('plugForm', s, 0, items, pfDeps);
        const pr = mk('plugRebar', s, 0, items, [pf]);
        const pp = mk('plugPour', s, 0, items, [pr]);
        const pc = mk('plugCure', s, 0, items, [pp]);
        const ps = mk('plugStrip', s, 0, items, [pc]);
        if (craneOut >= 0 || s < maxClimbBase) plugs.push(ps);
      }
    }
    // scaffolding is dismantled strictly top-down once the storey above is down and this storey's facade is closed;
    // per docs/TOWER_CRANE.md D6, holed tie facades count as complete and do not hold up scaffold dismantling
    const sds: number[] = [];
    for (let s = top; s >= 1; s--) {
      const fac = facades[s - 1];
      const deps = [fac];
      if (s === top) deps.push(roof);
      else deps.push(sds[sds.length - 1]);
      sds.push(mk('scaffoldDown', s, 0, sel((e) => e.t === 'scaf' && e.lv === s), deps));
    }
    // Exterior temporary stair tower dismantling (B/C/D): top-down once exterior scaffold is down and permanent stairs are stripped
    const extStairDowns: number[] = [];
    if (this.def.access.kind === 'stair') {
      for (let s = top; s >= 1; s--) {
        const items = sel((e) => e.t === 'extStair' && e.lv === s && e.ax !== 9);
        if (!items.length) continue;
        const deps: number[] = [...slabStripTop];
        if (extStairUpByLv[s] !== undefined) deps.push(extStairUpByLv[s]);
        if (s === top) deps.push(...sds);
        else deps.push(extStairDowns[extStairDowns.length - 1]);
        extStairDowns.push(mk('extStairDown', s, 0, items, deps));
      }
    }
    // Exterior construction hoist dismantling + east portal facade closing / 1F main entrance installation (Building A)
    const hoistFinal: number[] = [];
    if (this.def.access.kind === 'hoist') {
      const hm = sel((e) => e.t === 'extStair' && e.ax === 9);
      if (hm.length) {
        const hout = mk('hoistOut', 0, 0, hm, [...sds, roof, ...elevFinal]);
        for (let s = 1; s <= top; s++) {
          const portalFac = sel((e) => e.t === 'facade' && e.lv === s && e.ax === 3 && Math.abs(e.z - this.def.access.z) < e.w * 0.55);
          if (portalFac.length) hoistFinal.push(mk('hoistPatch', s, 0, portalFac, [hout, facades[s - 1]]));
        }
      }
    }
    const patchIds = patches.filter((x): x is number => x !== undefined);
    mk('cleanup', 0, 0, sel((e) => e.lv === -99), [...finishes, ...sds, roof, ...raftStrip, ...(bf >= 0 ? [bf] : []), ...(craneOut >= 0 ? [craneOut] : []), ...patchIds, ...plugs, ...elevFinal, ...extStairDowns, ...hoistFinal]);
    void scafIds;
  }
}
