// Initial playable scenario: an urban residential project already in full swing.
import { World } from './world.ts';
import { BUILDINGS, initialRoads, initialPads, staticBlockers, bRect, PLOT_D_ROUGH, ZONES, YARD_RECT } from './layout.ts';
import { Building, F, WPS, type WP, type WPKind } from './building.ts';
import { SURF } from './terrain.ts';
import { fbm } from '../core/rng.ts';
import { type Trade, LOT, TRADE_LABEL, MACHINE_LABEL } from './config.ts';
import { Worker } from './agents/worker.ts';
import { Hoist } from './agents/hoist.ts';
import { Elevator } from './agents/elevator.ts';
import { HOIST, hoistSectionsFor, hoistStopY } from './hoistGeometry.ts';
import { TowerCrane, MobileCrane } from './agents/cranes.ts';
import { Excavator, DumpTruck, Loader, Bulldozer, Roller } from './agents/earthmovers.ts';
import { pileEnvelope } from './earthworks.ts';
import { PileRig } from './agents/pileRig.ts';
import { PumpTruck, Forklift, Flatbed } from './agents/trucks.ts';
import type { Vehicle } from './vehicle.ts';
import { tileCx, tileCz } from './layout.ts';
import { landingState } from './landing.ts';
import { craneBlockers, craneOptsFor, defaultSite, type SiteConfig } from './craneSite.ts';
import { OPENING, type CraneType } from './craneGeometry.ts';
import { settleCrane } from './craneWorks.ts';

const SURNAMES = '陳林黃張李王吳劉蔡楊許鄭謝郭洪曾邱廖賴周葉蘇莊呂江何蕭羅高潘簡朱鍾彭游詹胡施沈余盧梁趙顏柯翁魏孫戴'.split('');
const GIVEN = '志明建宏俊傑家豪冠宇承恩柏翰宗翰彥廷哲瑋信宏文彬國華正雄國明世昌振宇嘉偉育誠子豪明哲耀文振輝'.match(/../g)!;

/** Static setup shared by new games and loading. */
export function buildStatic(w: World) {
  w.buildings = []; w.bmap = {}; w.wps = {}; w.nextWP = 1;
  w.roads.kind.fill(0);
  for (const r of initialRoads()) w.roads.set(r.i, r.j, r.kind);
  const c = w.site.crane;
  for (const def of BUILDINGS) {
    const b = new Building(def);
    b.generateElements({ plugBay: c.host === def.id && c.type === 'climb' ? c.bay : undefined });
    b.crane = craneOptsFor(w.site, b);
    w.buildings.push(b); w.bmap[def.id] = b;
    b.generateWPs((kind, lv, zn, items, deps) => {
      const id = w.nextWP++;
      w.wps[id] = { id, b: def.id, kind, lv, zn, items, claim: items.map(() => 0), done: 0, deps, state: 'locked', t0: -1, t1: -1, cureEnd: 0, minT: 0, block: '' };
      b.wps.push(id);
      return id;
    }, b.crane);
  }
  w.earth.pits = {};
  w.earth.init(w, BUILDINGS);
  w.nav.buildStatic([...staticBlockers(), ...craneBlockers(w.site)]);
  w.nav.setRoadCells((x, z) => w.isRoadAt(x, z));
  for (const z of ZONES) w.locks.setCap('z:' + z.id, z.cap);
}

export function completeWP(w: World, wp: WP, frac = 1, pourAgo = 2000) {
  const b = w.bmap[wp.b];
  const spec = WPS[wp.kind];
  const n = Math.round(wp.items.length * frac);
  const flag: Partial<Record<WPKind, number>> = {
    piling: F.CONC, pileChip: F.DONE, pitCompactHand: F.COMPACT, gbeamRebar: F.REBAR, raftRebar: F.REBAR, colRebar: F.REBAR, slabRebar: F.REBAR, raftForm: F.FORM, colForm: F.FORM, slabForm: F.FORM,
    raftStrip: F.STRIP, colStrip: F.STRIP, slabStrip: F.STRIP,
    pentRebar: F.REBAR, pentForm: F.FORM, pentPour: F.CONC, pentStrip: F.STRIP,
    elevRail: F.DONE, elevDoor: F.DONE, elevCar: F.DONE,
    extStairUp: F.DONE, extStairDown: F.STRIP, hoistOut: F.STRIP, hoistPatch: F.PATCH,
    scaffold: F.DONE, facade: F.DONE, mep: F.MEP, finish: F.DONE, roof: F.DONE, scaffoldDown: F.STRIP,
    tieAnchor: F.ANCHOR, patch: F.PATCH, plugForm: F.FORM, plugRebar: F.REBAR, plugPour: F.CONC, plugStrip: F.STRIP,
  };
  for (let k = 0; k < n; k++) {
    const e = b.elems[wp.items[k]];
    if (spec.cat === 'pour' || wp.kind === 'piling' || wp.kind === 'plugPour' || wp.kind === 'pentPour') {
      if (wp.kind === 'blinding') { e.st |= F.BLIND; e.bFill = 1; e.bPourT = w.gm - pourAgo; }
      else { e.st |= F.CONC; e.fill = 1; e.pourT = w.gm - pourAgo; }
    } else if (spec.cat === 'cure') {
      if (wp.kind !== 'blindingCure') e.st |= F.CURED;
    } else e.st |= flag[wp.kind] ?? 0;
    wp.claim[k] = -1;
  }
  wp.done = n;
  if (n >= wp.items.length) { wp.state = 'done'; wp.t0 = w.gm - pourAgo - 100; wp.t1 = w.gm - pourAgo; }
  else if (n > 0) { wp.state = 'active'; wp.t0 = w.gm - 60; }
  b.version++;
}

/**
 * Floors already closed over by the deck above hold the facade panels for the storey above them: they were craned in
 * through the floor's landing before it closed (Construction.preloadFor), not lifted in afterwards.
 */
function preloadedFacade(w: World, b: Building) {
  for (const id of b.wps) {
    const wp = w.wps[id];
    if (wp.kind !== 'facade' || wp.state === 'done') continue;
    const st = w.construction.stageFor(w, b, WPS.facade.stand(wp.lv, b.base, b.top));
    if (landingState(w, st) !== 'covered') continue;
    let units = 0;
    for (let k = 0; k < wp.items.length; k++) if (wp.claim[k] === 0) units += WPS.facade.amt(b.elems[wp.items[k]]);
    st.stock.facade += Math.max(0, Math.min(units - st.stock.facade, w.inv.space(st, 'facade')));
  }
}

export interface SiteOpts { roughD?: boolean; stockpile?: boolean; predig?: Partial<Record<string, number>>; site?: SiteConfig }
/** Lot terrain, surfaces, storage pads — no construction progress, machines or crews. */
export function baseSite(seed = 20261130, o: SiteOpts = {}): World {
  const { roughD = true, stockpile = true, predig = {} } = o;
  const w = new World(seed);
  if (o.site) w.site = o.site;
  buildStatic(w);
  const T = w.terrain;
  // ---- terrain: base, rough plot, stockpile, surfaces
  for (let vz = 0; vz < 89; vz++) for (let vx = 0; vx < 129; vx++) {
    const x = vx + LOT.x0, z = vz + LOT.z0;
    let h = (fbm(x * 0.15, z * 0.15, 3, 3) - 0.5) * 0.06;
    const r = PLOT_D_ROUGH;
    if (roughD && x > r.x0 && x < r.x1 && z > r.z0 && z < r.z1) {
      const ex = Math.min(x - r.x0, r.x1 - x, z - r.z0, r.z1 - z);
      const fade = Math.min(1, ex / 3);
      h += (fbm(x * 0.09, z * 0.11, 4, 9) - 0.42) * 2.6 * fade;
    }
    // stockpile: built up by the bulldozer to its shape (src/sim/earthworks.ts pileEnvelope) as far south as z 28.5,
    // a little uneven on top (never steeper than it stands, never past its foot)
    const m = stockpile ? pileEnvelope(x, z, 28.5) : 0;
    if (m > 0) h += m * (0.97 + (fbm(x * 0.4, z * 0.4, 2, 5) - 0.5) * 0.06);
    T.h[vz * 129 + vx] = h;
  }
  for (const pit of Object.values(w.earth.pits)) {
    // pit floors that cut through the rough plot keep their target
    const f = predig[pit.b];
    if (f) pit.predig(w, f);
  }
  T.surf.fill(SURF.dirt);
  // road surfaces
  for (let j = 0; j < 42; j++) for (let i = 0; i < 52; i++) {
    if (w.roads.at(i, j) === 2) { const x = tileCx(i), z = tileCz(j); T.setSurfRect(x - 3, z - 3, x + 3, z + 3, SURF.gravel); }
  }
  T.setSurfRect(YARD_RECT.x0, YARD_RECT.z0, YARD_RECT.x1, YARD_RECT.z1 + 3, SURF.compacted);
  T.setSurfRect(38, -44, 64, -22, SURF.compacted);
  T.setSurfRect(-30, -42, -10, -26, SURF.compacted);
  T.setSurfRect(53, 14, 64, 44, SURF.soil);
  T.setSurfRect(-58, 9, -36, 17, SURF.compacted);
  T.markDirty(0, 0, 128, 88);
  w.nav.recomputeAll();

  for (const p of initialPads()) w.inv.addPad(p);
  return w;
}

/** Fill yard pads of one material with up to `units`. */
export function fillPads(w: World, m: 'rebar' | 'formwork' | 'facade' | 'mep' | 'blocks', units: number) {
  for (const p of w.inv.pads(m)) { const u = Math.min(p.cap, units); p.stock[m] = u; units -= u; if (units <= 0) break; }
}
/** Put a machine directly into a zone (already set up on site). */
export function placeMachine<T extends Vehicle>(w: World, v: T, name: string, zone: string, x?: number, z?: number, yaw?: number): T {
  v.name = name; w.add(v); v.placeInZone(zone, x, z, yaw); v.y = w.groundY(v.x, v.z);
  if (v.zoneLocks) { w.locks.acquire('z:' + zone, v.id, 99); v.held.push('z:' + zone); }
  v.rti = 38; v.rtj = 24; v.rdir = 1;
  return v;
}
/** Static site infrastructure every scenario has. */
export function addInfrastructure(w: World) {
  const tc = new TowerCrane(); w.add(tc); tc.y = 0;
  settleCrane(w, tc);
  const access = w.bmap.A.def.access;
  const hoist = new Hoist(); hoist.b = 'A'; hoist.name = '施工電梯 A';
  hoist.x = access.x - HOIST.exitX; hoist.z = access.z;
  hoist.topLevel = Math.max(0, w.bmap.A.structureTop());
  hoist.mastSections = hoistSectionsFor(w.bmap.A, hoist.topLevel);
  hoist.carY = hoist.j[0] = hoistStopY(w.bmap.A, 0);
  hoist.j[2] = hoist.mastSections;
  hoist.snapshot();
  w.add(hoist);
}
/** Permanent building elevators (initially uninstalled; activated when `elevCar` completes). */
export function addElevators(w: World) {
  for (const b of w.buildings) {
    for (const el of b.core.elevators) {
      const ev = new Elevator();
      ev.b = b.id; ev.shaftIdx = el.idx;
      ev.name = `${b.id}棟 電梯 #${el.idx + 1}`;
      ev.x = (el.x0 + el.x1) * 0.5; ev.z = (el.z0 + el.z1) * 0.5;
      ev.cap = b.core.elevators.length >= 2 ? 6 : 4;
      ev.carY = ev.j[0] = b.levelY(b.base);
      ev.target = b.base;
      ev.ready = b.elems.some((e) => e.t === 'elev' && e.ax === 2 && e.ix === el.idx && (e.st & F.DONE) !== 0);
      ev.snapshot();
      w.add(ev);
    }
  }
}
/** A worker already on site, idle at (x, z). */
export function addWorker(w: World, trade: Trade, x: number, z: number): Worker {
  const wk = new Worker();
  wk.trade = trade;
  wk.name = `${SURNAMES[w.rng.int(0, SURNAMES.length - 1)]}${GIVEN[w.rng.int(0, GIVEN.length - 1)]}（${TRADE_LABEL[trade]}）`;
  wk.arriveOffset = w.rng.range(0, 18);
  wk.skill = w.rng.range(0.9, 1.15);
  w.add(wk);
  wk.onSite = true; wk.active = true; wk.state = 'idle';
  wk.x = x; wk.z = z;
  return wk;
}

/** Default start: tower A at its 6th storey, B's raft under way, C half dug, D being graded. */
export function newGame(seed = 20261130, craneType: CraneType = 'tied'): World { return progressedSite(seed, { aTop: 5, bDone: false, startDay: 124, craneType }); }
/** A's structure cast to slab `aTop` (tests: e.g. right before the tower crane's first tie). */
export function structureAt(aTop: number, seed = 20261130, craneType: CraneType = 'tied'): World { return progressedSite(seed, { aTop, bDone: false, startDay: 124 + (aTop - 5) * 9, craneType }); }
/** Late structure: A topped out to its 10th floor with facade and fit-out climbing behind, B's frame done. */
export function lateGame(seed = 20261130, craneType: CraneType = 'tied'): World { return progressedSite(seed, { aTop: 10, bDone: true, startDay: 236, craneType }); }

export interface ScenarioDef { id: string; name: string; desc: string; make: (seed: number, craneType?: CraneType) => World }
export const SCENARIOS: ScenarioDef[] = [
  { id: 'active', name: 'Demo 場景：進行中工地', desc: 'A 棟結構第 6 層施工中、B 棟筏基鋼筋綁紮、C 棟地下室開挖約一半、D 棟基地整地。', make: (s, ct) => newGame(s, ct) },
  { id: 'greenfield', name: '空地開工', desc: '四棟全部從零開始：開挖、整地、筏基到各層結構。機具與班組已進場。', make: (s, ct) => greenfield({ seed: s, craneType: ct }) },
  { id: 'late', name: '主結構後期', desc: 'A 棟結構升到第 11 層，外牆、機電與裝修逐層跟進、外架待頂層完工後由上往下拆除；B 棟結構完成進入外牆；C、D 開挖整地中。', make: (s, ct) => lateGame(s, ct) },
];
export const scenarioById = (id: string) => SCENARIOS.find((s) => s.id === id) ?? SCENARIOS[0];

interface ProgressOpts { aTop: number; bDone: boolean; startDay: number; craneType?: CraneType }
/** A site where A's structure stands to slab `aTop` (finishing trades following a few floors below). */
function progressedSite(seed: number, o: ProgressOpts): World {
  const top = o.aTop;
  const craneType = o.craneType ?? 'tied';
  const w = baseSite(seed, { predig: { A: 1, B: 1, C: 0.56 }, site: defaultSite(BUILDINGS, { type: craneType }) });
  w.startDay = o.startDay;
  // ---- inventory
  fillPads(w, 'rebar', 9); fillPads(w, 'formwork', 16); fillPads(w, 'facade', 7); fillPads(w, 'mep', 7); fillPads(w, 'blocks', 5);

  // ---- construction progress
  const A = w.bmap.A, B = w.bmap.B;
  const wpsOf = (b: Building) => b.wps.map((id) => w.wps[id]);
  for (const wp of wpsOf(A)) {
    const s = wp.lv;
    if (['piling', 'excavate', 'pileChip', 'pitCompactHand', 'blinding', 'blindingCure', 'gbeamRebar', 'backfill'].includes(wp.kind) || wp.kind.startsWith('raft')) completeWP(w, wp, 1, 9000);
    else if (['colRebar', 'colForm', 'colPour', 'colCure', 'colStrip', 'slabForm', 'slabRebar', 'tieAnchor', 'slabPour', 'slabSet', 'slabStrip'].includes(wp.kind)) {
      if (s <= top - 1) completeWP(w, wp, 1, 9000 - (s - top + 5) * 1200);
      else if (s === top && wp.kind !== 'slabStrip') completeWP(w, wp, 1, 260);
      else if (s === top && wp.kind === 'slabStrip') { wp.minT = w.gm + 300; }
      else if (s === top + 1) {
        if (wp.kind === 'colRebar') completeWP(w, wp, wp.zn === 0 ? 1 : 0.6);
        if (wp.kind === 'colForm' && wp.zn === 0) completeWP(w, wp, 1);
      }
    } else if (wp.kind === 'craneTie' && s <= top - 1) {
      // completed before scaffold (s + 1) is evaluated so the storey above an installed tie gets its scaffold too
      completeWP(w, wp, 1, 3000);
    } else if (wp.kind === 'scaffold' && s <= top + 1) {
      // (the storey over a tie that is not in yet waits for it: its rods are lowered in from above)
      if (!wp.deps.some((d) => w.wps[d].kind === 'craneTie' && w.wps[d].state !== 'done')) completeWP(w, wp, 1, 3000);
    }
    else if (wp.kind === 'facade') { if (s <= top - 2) completeWP(w, wp, 1, 1500); else if (s === top - 1) completeWP(w, wp, 0.4); }
    else if (wp.kind === 'mep') { if (s <= top - 4) completeWP(w, wp, 1, 800); else if (s === top - 3) completeWP(w, wp, 0.35); }
    else if (wp.kind === 'finish') { if (s <= top - 5) completeWP(w, wp, 1, 600); else if (s === top - 4) completeWP(w, wp, 0.3); }
    else if (['plugForm', 'plugRebar', 'plugPour', 'plugCure', 'plugStrip'].includes(wp.kind) && top >= 9 && s <= 3) {
      // on late-stage internal-climbing starts, the lowest cleared openings (2F–4F) are already closed, leaving 5F–6F active
      completeWP(w, wp, 1, 1200);
    }
  }
  for (const wp of wpsOf(B)) {
    if (['excavate', 'pitCompactHand', 'blinding', 'blindingCure', 'gbeamRebar'].includes(wp.kind)) completeWP(w, wp, 1, 4000);
    if (!o.bDone) { if (wp.kind === 'raftRebar') completeWP(w, wp, 0.5); continue; }
    // B's frame is complete: everything structural done, facade going up from the ground floor
    if (wp.kind.startsWith('raft') || ['colRebar', 'colForm', 'colPour', 'colCure', 'colStrip', 'slabForm', 'slabRebar', 'slabPour', 'slabSet', 'slabStrip', 'scaffold', 'extStairUp', 'backfill'].includes(wp.kind)) completeWP(w, wp, 1, 2000);
    else if (wp.kind === 'facade' && wp.lv === 1) completeWP(w, wp, 0.5);
  }
  w.earth.pits.A.done = true;
  w.earth.pits.A.backfillNow(w, bRect(A.def));
  const rA = bRect(A.def); w.terrain.setSurfRect(rA.x0 - 2, rA.z0 - 2, rA.x1 + 2, rA.z1 + 2, SURF.concrete);
  w.earth.pits.B.done = true;
  const rB = bRect(B.def);
  w.terrain.setSurfRect(rB.x0, rB.z0, rB.x1, rB.z1, SURF.compacted);
  if (o.bDone) { w.earth.pits.B.backfillNow(w, rB); w.terrain.setSurfRect(rB.x0 - 1, rB.z0 - 1, rB.x1 + 1, rB.z1 + 1, SURF.compacted); }
  // C is mid-excavation: soldier piles already driven, lagging matches pre-dug depth
  const cRet = w.findWP('C', 'retainingPile');
  if (cRet) completeWP(w, cRet, 1, 6000);
  w.earth.pits.C.syncWalls(w, true);
  w.nav.recomputeAll();
  // stage stocks to keep crews busy right away
  const stg = (b: Building, lv: number) => w.construction.stageFor(w, b, lv);
  stg(A, top).stock.rebar = 2.5; stg(A, top).stock.formwork = 4;
  stg(A, top - 4).stock.mep = 2; stg(A, Math.max(0, top - 5)).stock.blocks = 2;
  stg(A, top - 1).stock.formwork = 3;
  if (!o.bDone) stg(B, 0).stock.rebar = 3;
  preloadedFacade(w, A); preloadedFacade(w, B);

  // ---- machines
  const put = <T extends Vehicle>(v: T, name: string, zone: string, x?: number, z?: number, yaw?: number): T => placeMachine(w, v, name, zone, x, z, yaw);
  addInfrastructure(w);
  const ex = new Excavator(); put(ex, `${MACHINE_LABEL.excavator} EX-1`, 'pitC', 24.5, 12.5, Math.PI * 0.75); ex.y = w.groundY(ex.x, ex.z);
  const stand = w.earth.pits.C.bestStand(w, 25, 14);
  if (stand) { ex.x = stand.x; ex.z = stand.z; ex.y = w.groundY(ex.x, ex.z); ex.snapshot(); }
  const t1 = new DumpTruck(); w.add(t1); t1.name = '砂石車 DT-1'; t1.placeInZone('park1'); w.locks.acquire('z:park1', t1.id); t1.held.push('z:park1');
  const t2 = new DumpTruck(); w.add(t2); t2.name = '砂石車 DT-2'; t2.placeInZone('park2'); w.locks.acquire('z:park2', t2.id); t2.held.push('z:park2');
  const t3 = new DumpTruck(); w.add(t3); t3.name = '砂石車 DT-3'; t3.placeInZone('stockpile', 60, 18, Math.PI); t3.rti = 38; t3.rtj = 24;
  for (const t of [t1, t2]) { t.rti = 38; t.rtj = 21; t.rdir = 3; }
  put(new Loader(), `${MACHINE_LABEL.loader} WL-1`, 'stockpile', 61.5, 18, Math.PI);
  put(new Bulldozer(), `${MACHINE_LABEL.bulldozer} DZ-1`, 'plotD', -10, 21, Math.PI / 2);
  put(new Roller(), `${MACHINE_LABEL.roller} RR-1`, 'plotD', 3, 33, -Math.PI / 2);
  const pump = put(new PumpTruck(), `${MACHINE_LABEL.pump} PT-1`, 'pumpA');
  pump.rti = 22; pump.rtj = 16; pump.rdir = 0;
  const fl = put(new Forklift(), `${MACHINE_LABEL.forklift} FL-1`, 'yard', 8, -30, 0);
  fl.rti = 31; fl.rtj = 15; fl.rdir = 1;
  // a rebar delivery is being unloaded
  const fb = new Flatbed(); fb.mat = 'rebar'; fb.units = 4; fb.name = '平板貨車（鋼筋）'; w.add(fb);
  fb.placeInZone('unload'); fb.y = 0; fb.phase = 'unloading'; fb.dock = { ...ZONES.find((z) => z.id === 'unload')!.pose };
  w.locks.acquire('z:unload', fb.id); fb.held.push('z:unload'); fb.rti = 31; fb.rtj = 11; fb.rdir = 1;
  w.inv.orders.push({ id: 0, material: 'rebar', units: 4, eta: 0, truck: fb.id, state: 'unloading', auto: true });

  // ---- workers
  const crews: [Trade, number][] = [['rebar', 7], ['carpenter', 7], ['concrete', 4], ['laborer', 10], ['facade', 4], ['mep', 3]];
  let n = 0;
  for (const [trade, count] of crews) {
    for (let k = 0; k < count; k++) {
      const wk = new Worker();
      wk.trade = trade;
      wk.name = `${SURNAMES[w.rng.int(0, SURNAMES.length - 1)]}${GIVEN[w.rng.int(0, GIVEN.length - 1)]}（${TRADE_LABEL[trade]}）`;
      wk.arriveOffset = w.rng.range(0, 18);
      wk.skill = w.rng.range(0.9, 1.15);
      w.add(wk);
      wk.onSite = true; wk.active = true; wk.state = 'idle';
      // start near their likely work front
      const spots: Record<Trade, () => void> = {
        rebar: () => k < 4 || o.bDone ? inB(wk, A, top, k) : inB(wk, B, 0, k),
        carpenter: () => inB(wk, A, k < 5 ? top : top - 1, k),
        concrete: () => inB(wk, A, top, k + 3),
        laborer: () => { wk.x = 6 + (k % 4) * 1.5; wk.z = -24 - (k >> 2) * 1.3; },
        facade: () => inB(wk, A, top - 2, k),
        mep: () => inB(wk, A, top - 4, k),
        erector: () => {},
      };
      spots[trade]();
      wk.updateY(w);
      wk.snapshot();
      n++;
    }
  }
  function inB(wk: Worker, b: Building, lv: number, k: number) {
    const r = bRect(b.def);
    wk.mode = 'b'; wk.bId = b.id; wk.level = lv;
    let x = r.x0 + 2 + ((k * 5.3) % (r.x1 - r.x0 - 4));
    let z = r.z0 + 2 + ((k * 3.7) % (r.z1 - r.z0 - 4));
    const hole = b.openHoleAt(lv);
    if (hole) {
      const lim = hole.half + OPENING.rail + 0.4;
      if (Math.abs(x - hole.cx) < lim && Math.abs(z - hole.cz) < lim) {
        x = Math.max(r.x0 + 1.5, hole.cx - lim - 0.5);
      }
    }
    wk.x = x; wk.z = z;
  }
  void n;
  addElevators(w);
  // ---- start the column pour on A 6F zone 1 right away
  const colPour = wpsOf(A).find((x) => x.kind === 'colPour' && x.lv === top + 1 && x.zn === 0)!;
  colPour.state = 'ready';
  w.log(`工地開工：A棟結構第 ${top + 1} 層施工中、${o.bDone ? 'B棟外牆施作' : 'B棟筏基鋼筋綁紮'}、C棟地下室開挖、D棟基地整地`, 'milestone');
  // warm up so everything is already in motion
  for (let i = 0; i < 20 * 25; i++) w.step();
  return w;
}

// ------------------------------------------------------------------ empty-lot start (also the test kit's composable base)
export interface Crew { rebar?: number; carpenter?: number; concrete?: number; laborer?: number; facade?: number; mep?: number }
export interface Fleet { excavator?: number; dumpTruck?: number; loader?: number; bulldozer?: number; roller?: number; pileRig?: number; pump?: number; mobileCrane?: number; forklift?: number }
export interface GreenOpts { seed?: number; crew?: Crew; fleet?: Fleet; stock?: number; roughD?: boolean; craneType?: CraneType }
export const FULL_CREW: Crew = { rebar: 7, carpenter: 7, concrete: 4, laborer: 10, facade: 4, mep: 3 };
export const FULL_FLEET: Fleet = { excavator: 1, dumpTruck: 3, loader: 1, bulldozer: 1, roller: 1, pileRig: 1, pump: 1, mobileCrane: 0, forklift: 1 };

/** Empty lot: no construction progress; crews and machines already on site and set up. */
export function greenfield(o: GreenOpts = {}): World {
  const ctype = o.craneType ?? 'tied';
  const w = baseSite(o.seed ?? 7, { roughD: o.roughD ?? true, site: defaultSite(BUILDINGS, { type: ctype, erect: ctype !== 'climb' }) });
  addInfrastructure(w);
  const stock = o.stock ?? 1;
  fillPads(w, 'rebar', 9 * stock); fillPads(w, 'formwork', 16 * stock); fillPads(w, 'facade', 7 * stock); fillPads(w, 'mep', 7 * stock); fillPads(w, 'blocks', 5 * stock);
  const fl = { ...FULL_FLEET, ...(o.fleet ?? {}) };
  const make: Record<keyof Fleet, (k: number) => Vehicle> = {
    excavator: (k) => placeMachine(w, new Excavator(), `${MACHINE_LABEL.excavator} EX-${k + 1}`, 'pitC', 24.5 - k * 6, 12.5, Math.PI * 0.75),
    dumpTruck: (k) => {
      const t = new DumpTruck(); t.name = `${MACHINE_LABEL.dumpTruck} DT-${k + 1}`; w.add(t);
      const zone = ['park1', 'park2', 'park3'][k];
      if (zone) { t.placeInZone(zone); w.locks.acquire('z:' + zone, t.id); t.held.push('z:' + zone); }
      else t.placeInZone('stockpile', 59 + (k % 3) * 1.5, 38 - k * 4, Math.PI);
      t.rti = 38; t.rtj = 21; t.rdir = 3; t.y = w.groundY(t.x, t.z); t.snapshot();
      return t;
    },
    loader: (k) => placeMachine(w, new Loader(), `${MACHINE_LABEL.loader} WL-${k + 1}`, 'stockpile', 61.5, 18 - k * 5, Math.PI),
    bulldozer: (k) => placeMachine(w, new Bulldozer(), `${MACHINE_LABEL.bulldozer} DZ-${k + 1}`, 'plotD', -10 + k * 5, 21, Math.PI / 2),
    roller: (k) => placeMachine(w, new Roller(), `${MACHINE_LABEL.roller} RR-${k + 1}`, 'plotD', 3 - k * 4, 33, -Math.PI / 2),
    pileRig: (k) => placeMachine(w, new PileRig(), `${MACHINE_LABEL.pileRig} PR-${k + 1}`, 'pitA', -43 - k * 5, 2, Math.PI / 2),
    pump: (k) => { const p = placeMachine(w, new PumpTruck(), `${MACHINE_LABEL.pump} PT-${k + 1}`, ['pumpA', 'pumpD', 'pumpC'][k] ?? 'pumpA'); p.rti = 22; p.rtj = 16; p.rdir = 0; return p; },
    mobileCrane: (k) => { const z = ['mcCrane', 'mcYard', 'mcB'][k] ?? 'mcCrane'; const mc = placeMachine(w, new MobileCrane(), `${MACHINE_LABEL.mobileCrane} MC-${k + 1}`, z); mc.home = z; mc.state = 'ready'; mc.out = 1; return mc; },
    forklift: (k) => placeMachine(w, new Forklift(), `${MACHINE_LABEL.forklift} FL-${k + 1}`, 'yard', 8 - k * 4, -30, 0),
  };
  for (const k of Object.keys(make) as (keyof Fleet)[]) for (let i = 0; i < (fl[k] ?? 0); i++) make[k](i);
  w.traffic.prepare(w);
  const crew = { ...FULL_CREW, ...(o.crew ?? {}) };
  for (const [trade, count] of Object.entries(crew) as [Trade, number][]) for (let k = 0; k < count; k++) {
    const wk = addWorker(w, trade, 33, -38);
    const p = wk.claimSpot(w, 'muster', { x: 33, z: -38 }, 1.2);
    wk.x = p.x; wk.z = p.z;
    wk.updateY(w); wk.snapshot();
  }
  addElevators(w);
  return w;
}
