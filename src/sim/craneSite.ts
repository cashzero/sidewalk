// Where the one tower crane of a site stands, of which type, and the plans that follow from it: tie levels,
// required slewing heights, the crane pad, internal-climbing openings (docs/TOWER_CRANE.md §3, §6).
// The site config is plain data saved with the world (World.site) and read by buildStatic before entities load.
import type { BuildingDef } from './layout.ts';
import { BUILDINGS, YARD_RECT, bRect, zoneById } from './layout.ts';
import { type CraneType, TC, CLIMB, slewHeight, sectionsFor, tieGeom, tieFace } from './craneGeometry.ts';
import type { Building, CraneOpts } from './building.ts';
import { HOIST } from './hoistGeometry.ts';

export interface CraneSite {
  type: CraneType;
  /** Mast axis. */
  x: number; z: number;
  /** Heading of the jacking side (introduction rails); the jib is locked this way while the crane jacks. */
  jackDir: number;
  /** Building the crane is tied to or climbs inside ('' for a freestanding crane). */
  host: string;
  /** Slab levels of the host whose edge beams carry a tie (tied cranes). */
  ties: number[];
  /** Erected during play by a mobile crane (empty-lot start): no crane stands at the start. */
  erect: boolean;
  /** Internal climbing: host bay (ix, iz) whose slabs keep the opening the mast climbs through. */
  bay: [number, number];
  /** Crane pad (parts laydown) centre and yaw; null where the site has none (saves from before cranes were built). */
  pad: { x: number; z: number; yaw: number } | null;
}
export interface SiteConfig { v: number; crane: CraneSite }

/** Demo position: outside A's east face, south of hoist A (docs/TOWER_CRANE.md D2, §6.3). */
export const TIED_A = { x: -9.0, z: 6.0 } as const;
/** Internal climbing in A's north-east bay (§6.4). */
export const CLIMB_A = { ix: 3, iz: 0 } as const;

const levelY = (d: BuildingDef, k: number) => (k <= 0 ? d.groundY + k * d.basementH : d.groundY + k * d.floorH);

/** Required slewing height once everything is built: roof structures of every building, the hoist masts. */
export function finalNeed(defs: BuildingDef[]): number {
  let h = 0;
  for (const d of defs) {
    h = Math.max(h, levelY(d, d.floors) + TC.roofExtra + TC.jibClear);
    if (d.access.kind === 'hoist') h = Math.max(h, hoistTopFor(levelY(d, d.floors)) + TC.hoistClear);
  }
  return h;
}
/** Top of a hoist mast serving a top stop at height y (sections of HOIST.sectionHeight with headroom). */
export function hoistTopFor(y: number) { return Math.ceil((y + HOIST.headroom) / HOIST.sectionHeight) * HOIST.sectionHeight; }

/**
 * Tie levels for a tied crane at (x, z) on host `d` (lowest first): the top tie keeps the final mast within
 * TC.aboveTieMax above it; each lower tie has to carry the crane tall enough for the structure while the tie above it
 * cannot be fitted yet (its slab cast, cured and two storeys more built over it).
 */
export function planTies(defs: BuildingDef[], d: BuildingDef, base: number = TC.base): number[] {
  const sF = slewHeight(sectionsFor(finalNeed(defs), base), base);
  if (sF <= TC.freeMax + 1e-6) return [];
  const tieY = (lv: number) => levelY(d, lv) - 0.43;
  const out: number[] = [];
  let need = sF;
  for (let guard = 0; guard < 8 && need > TC.freeMax + 1e-6; guard++) {
    let lv = 1;
    while (lv < d.floors && tieY(lv) < need - TC.aboveTieMax - 1e-6) lv++;
    if (out.includes(lv)) break;
    out.unshift(lv);
    // while that tie is curing and going in, the crane must already serve the storey above its slab (the next
    // storey waits for the jacking that follows the tie: a natural hold-up, docs/TOWER_CRANE.md §6.3)
    need = slewHeight(sectionsFor(levelY(d, lv + 1) + TC.jibClear, base), base);
  }
  return out;
}

export function defaultSite(defs: BuildingDef[], o: { type?: CraneType; erect?: boolean } = {}): SiteConfig {
  const type = o.type ?? 'tied';
  const A = defs.find((d) => d.id === 'A')!;
  if (type === 'climb') {
    const xs = [A.x0]; for (const w of A.bayX) xs.push(xs[xs.length - 1] + w);
    const zs = [A.z0]; for (const w of A.bayZ) zs.push(zs[zs.length - 1] + w);
    const x = (xs[CLIMB_A.ix] + xs[CLIMB_A.ix + 1]) / 2, z = (zs[CLIMB_A.iz] + zs[CLIMB_A.iz + 1]) / 2;
    return { v: 1, crane: { type, x, z, jackDir: 0, host: 'A', ties: [], erect: !!o.erect, bay: [CLIMB_A.ix, CLIMB_A.iz], pad: { x: 0, z: 6, yaw: 0 } } };
  }
  const host = type === 'tied' ? 'A' : '';
  const ties = type === 'tied' ? planTies(defs, A) : [];
  return { v: 1, crane: { type, x: TIED_A.x, z: TIED_A.z, jackDir: 0, host, ties, erect: !!o.erect, bay: [0, 0], pad: { x: 0, z: 6, yaw: 0 } } };
}

/** Foundation block rectangle of a crane standing on its own foundation. */
export function footRect(c: CraneSite) {
  return { x0: c.x - TC.foot, z0: c.z - TC.foot, x1: c.x + TC.foot, z1: c.z + TC.foot };
}
/** Crane pad rectangle (a point east of the mast when the site has no pad). */
export function padRect(c: CraneSite) {
  const hw = 10.6 / 2, hd = 7.6 / 2;
  const p = c.pad ?? { x: c.x + 8, z: c.z, yaw: 0 };
  return p.yaw ? { x0: p.x - hd, z0: p.z - hw, x1: p.x + hd, z1: p.z + hw } : { x0: p.x - hw, z0: p.z - hd, x1: p.x + hw, z1: p.z + hd };
}
/** The site of a save from before the crane could be built, tied or climb: a free-standing crane at full height. */
export function legacySite(defs: BuildingDef[]): SiteConfig {
  void defs;
  return { v: 0, crane: { type: 'free', x: 2, z: 6, jackDir: 0, host: '', ties: [], erect: false, bay: [0, 0], pad: null } };
}
/**
 * Crane features of one building from the site setup (for Building.generateElements / generateWPs): the bay holding
 * the climbing opening, the tie levels with the edge beams getting anchor plates and the facade panels left with
 * slits, and whether the building hosts the crane (its last works wait for the crane to leave).
 */
export function craneOptsFor(site: SiteConfig, b: Building): CraneOpts {
  const c = site.crane;
  if (c.host !== b.id) return {};
  const o: CraneOpts = { host: true, dismantle: site.v > 0 };
  if (c.type === 'climb') o.plugBay = c.bay;
  if (c.type === 'tied') {
    const ax = tieFace(b, c.x, c.z);
    o.ties = c.ties.map((lv) => {
      const g = tieGeom(b, lv, c.x, c.z);
      // facade / scaffold elements carry their length along the face in w
      const facades = b.elems.filter((e) => e.t === 'facade' && e.lv === lv && e.ax === ax && g.holes.some((h) => Math.abs((ax <= 1 ? e.x : e.z) - h.u) < e.w / 2 + h.half)).map((e) => e.id);
      return { lv, beams: anchorBeams(b, c, lv), facades };
    });
  }
  return o;
}

/** Required slewing height for the floor at slab level k of building b: the storey above it is under construction. */
export function floorNeed(b: Building, k: number): number {
  return (k < b.top ? b.levelY(k + 1) : b.levelY(b.top) + TC.roofExtra) + TC.jibClear;
}
/** Required slewing height for building b with its structure cast to slab `st` (§6.2). */
export function buildingNeed(b: Building, st: number): number {
  const top = st >= b.top ? b.levelY(b.top) + TC.roofExtra : b.levelY(Math.max(st + 1, b.base)) ;
  let h = top + TC.jibClear;
  if (b.def.access.kind === 'hoist') h = Math.max(h, hoistTopFor(b.levelY(Math.max(0, Math.min(st, b.top)))) + TC.hoistClear);
  return h;
}

/** Tie geometry of the site crane at slab level lv (tied cranes). */
export function siteTie(b: Building, c: CraneSite, lv: number) { return tieGeom(b, lv, c.x, c.z); }

/**
 * The edge beams of the host that receive the anchor plates of the tie at slab level lv: [beam element id per plate].
 * (Beams along the tie face whose span contains the plate.)
 */
export function anchorBeams(b: Building, c: CraneSite, lv: number): number[] {
  const g = tieGeom(b, lv, c.x, c.z);
  const ax = tieFace(b, c.x, c.z);
  const r = bRect(b.def);
  const onFace = (e: Building['elems'][number]) => {
    if (e.t !== 'beam' || e.lv !== lv) return false;
    if (ax <= 1) return e.ax === 0 && Math.abs(e.z - (ax === 0 ? r.z0 : r.z1)) < 0.01;
    return e.ax === 1 && Math.abs(e.x - (ax === 2 ? r.x0 : r.x1)) < 0.01;
  };
  const out: number[] = [];
  for (const p of g.plates) {
    const u = ax <= 1 ? p.x : p.z;
    const e = b.elems.find((q) => onFace(q) && Math.abs(u - (ax <= 1 ? q.x : q.z)) <= (ax <= 1 ? q.w : q.d) / 2);
    if (e && !out.includes(e.id)) out.push(e.id);
  }
  return out;
}

/** Internal climbing: slab elements of the host that hold the opening (one per level). */
export function openingSlab(b: Building, c: CraneSite, lv: number) {
  return b.elems.find((e) => e.t === 'slab' && e.lv === lv && e.ix === c.bay[0] && e.iz === c.bay[1]);
}
/** Internal climbing: base-frame slab levels the crane stands on, in climbing order. */
export function climbLevels(b: Building): number[] {
  const out: number[] = [0];
  for (let lv = CLIMB.storeys; lv + CLIMB.ahead - CLIMB.storeys <= b.top; lv += CLIMB.storeys) out.push(lv);
  return out;
}
/** Highest base-frame slab level an internal-climbing crane reaches on host `b` (openings below it close during play). */
export function maxClimbBaseLv(b: Building): number {
  const lvs = climbLevels(b);
  return lvs[lvs.length - 1] ?? 0;
}

export interface ReachIssue {
  label: string;
  dist: number;
  min: number;
  max: number;
  /** True when a required staging / yard / unloading point cannot be reached at all. */
  critical: boolean;
}
export interface ReachReport {
  /** True when every critical and perimeter lift point is within reach. */
  ok: boolean;
  /** True when all critical lift points (floor landings, yard, unload bays, crane pad) are within reach. */
  playable: boolean;
  outOfRange: ReachIssue[];
  /** Present when a free-standing crane cannot reach the site's final required slewing height. */
  heightWarning: string;
}

/**
 * Check whether one tower crane at `site` covers every lift point on the site (docs/TOWER_CRANE.md D1, D3, §6.4).
 * Lists every out-of-range point with its distance so the new-site UI can show it clearly without adding a second crane.
 */
export function checkCraneReach(site: CraneSite, defs: BuildingDef[] = BUILDINGS): ReachReport {
  const rMin = TC.trolleyMin, rMax = TC.jib - 1;
  const out: ReachIssue[] = [];
  const check = (label: string, x: number, z: number, critical: boolean) => {
    const dist = Math.hypot(x - site.x, z - site.z);
    if (dist < rMin || dist > rMax) out.push({ label, dist, min: rMin, max: rMax, critical });
  };
  // Material yard farthest corner
  const yardCorners: [number, number][] = [
    [YARD_RECT.x0, YARD_RECT.z0], [YARD_RECT.x1, YARD_RECT.z0],
    [YARD_RECT.x0, YARD_RECT.z1], [YARD_RECT.x1, YARD_RECT.z1],
  ];
  let fy = yardCorners[0], fyd = -1;
  for (const [x, z] of yardCorners) { const d = Math.hypot(x - site.x, z - site.z); if (d > fyd) { fyd = d; fy = [x, z]; } }
  check('材料場最遠角', fy[0], fy[1], true);
  // Truck unloading bays
  for (const [id, label] of [['unload', '卸貨車位 1'], ['unload2', '卸貨車位 2']] as const) {
    const z = zoneById.get(id)?.pose;
    if (z) check(label, z.x, z.z, true);
  }
  if (site.pad) check('塔吊材料堆置墊', site.pad.x, site.pad.z, true);
  // Every building: staging landing (critical), farthest structural corner, and farthest exterior scaffold corner
  for (const d of defs) {
    check(`${d.id}棟吊料口`, d.staging.x, d.staging.z, true);
    const r = bRect(d);
    const corners: [number, number][] = [[r.x0, r.z0], [r.x1, r.z0], [r.x0, r.z1], [r.x1, r.z1]];
    let fc = corners[0], fcd = -1;
    for (const [x, z] of corners) { const dd = Math.hypot(x - site.x, z - site.z); if (dd > fcd) { fcd = dd; fc = [x, z]; } }
    check(`${d.id}棟最遠角`, fc[0], fc[1], false);
    const scCorners: [number, number][] = [[r.x0 - 1.6, r.z0 - 1.6], [r.x1 + 1.6, r.z0 - 1.6], [r.x0 - 1.6, r.z1 + 1.6], [r.x1 + 1.6, r.z1 + 1.6]];
    let fs = scCorners[0], fsd = -1;
    for (const [x, z] of scCorners) { const dd = Math.hypot(x - site.x, z - site.z); if (dd > fsd) { fsd = dd; fs = [x, z]; } }
    check(`${d.id}棟最遠外架`, fs[0], fs[1], false);
  }
  let heightWarning = '';
  if (site.type === 'free') {
    const need = finalNeed(defs);
    if (need > TC.freeMax + 1e-6) {
      heightWarning = `最高建物最終需求高度 ${need.toFixed(1)} m，超過獨立式上限 ${TC.freeMax.toFixed(0)} m（高樓層吊運將受限）`;
    }
  }
  return {
    ok: out.length === 0 && !heightWarning,
    playable: out.every((i) => !i.critical),
    outOfRange: out,
    heightWarning,
  };
}

/** Navigation blockers of the crane: its foundation block (everyone) and the crane pad (vehicles keep off it). */
export function craneBlockers(site: SiteConfig): { r: { x0: number; z0: number; x1: number; z1: number }; mask: number }[] {
  const c = site.crane, out: { r: { x0: number; z0: number; x1: number; z1: number }; mask: number }[] = [];
  if (c.type !== 'climb') { const f = footRect(c); out.push({ r: { x0: f.x0 - 0.1, z0: f.z0 - 0.1, x1: f.x1 + 0.1, z1: f.z1 + 0.1 }, mask: 3 }); }
  if (c.pad) out.push({ r: padRect(c), mask: 2 });
  return out;
}
