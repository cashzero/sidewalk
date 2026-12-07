// Rebar of a raft / slab bay, a column, a wall or a beam, put in piece by piece the way a fixer puts it in:
//   raft / slab: spacer blocks on the blinding / deck, bottom bars one direction then the other, chairs, top bars both ways
//   column:      main bars stood up one by one (lapped beside the starter bars), then hoops tied from the bottom up
//   wall:        vertical bars along the wall (both faces), then horizontal bars from the bottom up
//   beam:        bottom main bars laid in the form trough, stirrups along the beam, then the top main bars
// Every piece has a fixed place, a spot the fixer stands at to place it (on a step ladder for high hoops and wall
// bars) and a working pose. The simulation (where the fixer walks while working) and the renderer (which pieces are in)
// share this one definition, so they can never disagree.
//
// Progress of the element (`Elem.wk`, 0..1) maps onto the pieces in placing order, weighted by placing effort. The
// layout is a pure function of the element and its building: nothing here is cached or stored.
import type { Elem, Building } from './building.ts';
import { bRect } from './layout.ts';
import { hash2 } from '../core/rng.ts';
import { clamp, type Rect } from '../core/math.ts';
import { OPENING } from './craneGeometry.ts';
import { clipSegment1D, pointInHoles } from './interior.ts';

export type RebarKind = 'raft' | 'slab' | 'col' | 'wall' | 'beam' | 'gbeam';
export type PieceKind = 'spacer' | 'barX' | 'barZ' | 'chair' | 'starter' | 'main' | 'hoop' | 'wallV' | 'wallH' | 'bmBot' | 'stirrup' | 'bmTop';
/** barX: bars running along x, set out across z. barZ: bars running along z, set out across x. */
export interface RebarStage { k: PieceKind; top: boolean; n: number; cols: number; cost: number }

/**
 * Mat dimensions (m). depth: support surface (blinding / deck top) to the concrete top. A 50 cm raft gets bottom
 * and top mats at 30 cm; a 20 cm slab a bottom mat at 30 cm and a lighter top mat at 60 cm.
 */
export const MAT_SPEC = {
  raft: { depth: 0.51, bar: 0.032, cover: 0.05, sp: 0.3, spTop: 0.3, margin: 0.3 },
  // fixers on a slab keep 1.1 m off the beam lines: the beam fixers work along them, 0.65 m off the line
  slab: { depth: 0.205, bar: 0.028, cover: 0.02, sp: 0.3, spTop: 0.6, margin: 1.1 },
} as const;
/** Hoop / stirrup ring bar widths relative to the ring size: the renderer's ring geometries use the same numbers. */
export const HOOP_REL = 0.045;
export const STIRRUP = { w: 0.22, h: 0.42, relW: 0.073, relH: 0.038, t: 0.016 } as const;
const SPACER_GRID = 1.2, CHAIR_GRID = 1.5, HOOP_SP = 0.25, WALL_SP = 0.3, STIRRUP_SP = 0.25;
const COST = { spacer: 0.25, bar: 1, chair: 0.35, starter: 0.4, main: 1, hoop: 0.6, wallV: 0.8, wallH: 1, stirrup: 0.35 } as const;
const STARTER_OFF: readonly [number, number][] = [[-0.42, -0.42], [0.42, -0.42], [0.42, 0.42], [-0.42, 0.42], [0, -0.42], [0, 0.42], [-0.42, 0], [0.42, 0]];
const BACK = 0.4;          // mats: the fixer stands this far behind the piece, on the side already laid
const COL_R = 0.72;        // column: fixer this far from the column centre
const WALL_OFF = 0.9;      // wall: fixer this far in from the wall line
const BEAM_OFF = 0.65;     // beam: fixer on the deck this far from the beam line
const LINE_END = 1.2;      // wall / beam fixers keep this far from the grid nodes (column fixers work there)
const IN_RECT = 0.35;      // fixers stay this far inside the building outline
/** A piece shows once the fixer is this far into placing it (it is put in, then tied). */
export const PLACE_F = 0.3;
/** Step ladder rungs (m) and the highest hand height reached standing on the floor. */
export const RUNG = 0.3, RUNG_MAX = 1.8, REACH = 1.9;
const GAP = 0.003;

export interface RebarLayout {
  kind: RebarKind; id: number; x: number; z: number; w: number; d: number;
  /** world y of the box origin (support surface for mats, floor for columns / walls, slab top for beams) */
  y0: number;
  /** world y of the surface the fixer stands on */
  stand: number;
  /** mats: bottom barZ / barX counts, top likewise */
  nx: number; nz: number; tnx: number; tnz: number;
  /** columns / walls: clear height for hoops / horizontal bars, top of the main / vertical bars (above y0) */
  h: number; ext: number;
  /** column cage outer size; wall / beam: length along the line, unit vector along it, unit normal into the building */
  s: number; len: number; ax: number; az: number; nx2: number; nz2: number;
  /** building outline the fixer stays inside; half-size of internal-climbing opening (0 = solid slab); local slab openings */
  rx0: number; rz0: number; rx1: number; rz1: number; hole: number; holes: Rect[];
  /** raft: column positions (local to the bay centre) whose first-storey starter bars belong to this bay */
  starters: { x: number; z: number }[];
  stages: RebarStage[]; total: number;
}

/** Centre of the i-th of n evenly spaced pieces across length L (half a space in from each end: bays tile evenly). */
const at = (L: number, n: number, i: number) => -L / 2 + ((i + 0.5) * L) / n;
const count = (L: number, sp: number) => Math.max(2, Math.round(L / sp));

/** The rebar a work item puts in, if any: raft bays, slab panels, beams, columns, walls, core walls and stairs under rebar packages. */
export function rebarKindFor(wpKind: string, e: Elem): RebarKind | null {
  if (wpKind === 'gbeamRebar' && e.t === 'gbeam') return 'gbeam';
  if (wpKind === 'raftRebar' && e.t === 'raft') return 'raft';
  if ((wpKind === 'slabRebar' || wpKind === 'pentRebar') && (e.t === 'slab' || e.t === 'stair')) return 'slab';
  if (wpKind === 'plugRebar' && e.t === 'plug') return 'slab';
  if (wpKind === 'slabRebar' && e.t === 'beam') return 'beam';
  if (wpKind === 'colRebar' && e.t === 'col') return 'col';
  if ((wpKind === 'colRebar' || wpKind === 'pentRebar') && (e.t === 'wall' || e.t === 'coreWall')) return 'wall';
  return null;
}

export function rebarLayout(b: Building, e: Elem, kind: RebarKind): RebarLayout {
  const r = bRect(b.def), cx = (r.x0 + r.x1) / 2, cz = (r.z0 + r.z1) / 2;
  const L: RebarLayout = {
    kind, id: e.id, x: e.x, z: e.z, w: e.w, d: e.d, y0: 0, stand: 0, nx: 0, nz: 0, tnx: 0, tnz: 0, h: 0, ext: 0,
    s: 0, len: 0, ax: 1, az: 0, nx2: 0, nz2: 1, rx0: r.x0, rz0: r.z0, rx1: r.x1, rz1: r.z1, hole: 0, holes: [], starters: [], stages: [], total: 0,
  };
  const st = (k: PieceKind, n: number, cost: number, top = false, cols = 1) => L.stages.push({ k, top, n, cols, cost });
  if (kind === 'raft' || kind === 'slab') {
    const s = MAT_SPEC[kind];
    const clear = kind === 'raft' ? 0.66 : 0;
    L.y0 = L.stand = b.levelY(e.lv) - s.depth;
    L.hole = kind === 'slab' && e.t === 'slab' && b.hasOpening(e) ? OPENING.half : 0;
    L.holes = kind === 'slab' && e.t === 'slab'
      ? b.slabHoles(e).map((h) => ({ x0: h.x0 - e.x, z0: h.z0 - e.z, x1: h.x1 - e.x, z1: h.z1 - e.z }))
      : [];
    L.nx = count(Math.max(1, e.w - clear), s.sp); L.nz = count(Math.max(1, e.d - clear), s.sp);
    L.tnx = count(Math.max(1, e.w - clear), s.spTop); L.tnz = count(Math.max(1, e.d - clear), s.spTop);
    const sc = count(Math.max(1, e.w - clear), SPACER_GRID), sr = count(Math.max(1, e.d - clear), SPACER_GRID);
    const cc = count(Math.max(1, e.w - clear), CHAIR_GRID), cr = count(Math.max(1, e.d - clear), CHAIR_GRID);
    st('spacer', sc * sr, COST.spacer, false, sc);
    st('barX', L.nz, COST.bar); st('barZ', L.nx, COST.bar);
    st('chair', cc * cr, COST.chair, false, cc);
    st('barX', L.tnz, COST.bar, true); st('barZ', L.tnx, COST.bar, true);
    if (kind === 'raft') {
      // each column grid node's first-storey starter bars are placed once, by a single owning raft bay
      L.s = b.colSize * 0.8;
      const xLo = -e.w / 2, xHi = e.w / 2, zLo = -e.d / 2, zHi = e.d / 2;
      L.starters.push({ x: xLo, z: zLo });
      if (e.ix === b.nx - 1) L.starters.push({ x: xHi, z: zLo });
      if (e.iz === b.nz - 1) L.starters.push({ x: xLo, z: zHi });
      if (e.ix === b.nx - 1 && e.iz === b.nz - 1) L.starters.push({ x: xHi, z: zHi });
      st('starter', L.starters.length * 8, COST.starter, true);
    }
  } else if (kind === 'col' || kind === 'wall') {
    L.y0 = L.stand = b.levelY(e.lv - 1);
    const top = b.levelY(e.lv) - L.y0;
    if (kind === 'col') {
      // bars run through the beam-slab joint and stand 1.2 m above the next floor (lap for the storey above)
      L.s = e.w * 0.9; L.h = top - 0.7; L.ext = top + 1.2;
      st('main', 8, COST.main);
      st('hoop', Math.floor((L.h - 0.2) / HOOP_SP) + 1, COST.hoop);
    } else {
      L.h = top - 0.2; L.ext = L.h + 0.6;
      lineFrame(L, e, cx, cz);
      st('wallV', count(L.len - 0.7, WALL_SP), COST.wallV);
      st('wallH', Math.floor((L.h - 0.25) / WALL_SP) + 1, COST.wallH);
    }
  } else if (kind === 'gbeam') {
    L.y0 = b.levelY(e.lv); L.stand = L.y0 - MAT_SPEC.raft.depth;
    lineFrame(L, e, cx, cz);
    st('bmBot', 3, COST.main);
    st('stirrup', count(L.len - 0.8, 0.3), COST.stirrup);
    st('bmTop', 3, COST.main);
  } else {
    L.y0 = b.levelY(e.lv); L.stand = L.y0 - MAT_SPEC.slab.depth;
    lineFrame(L, e, cx, cz);
    st('bmBot', 3, COST.main);
    st('stirrup', count(L.len - 0.7, STIRRUP_SP), COST.stirrup);
    st('bmTop', 3, COST.main);
  }
  for (const s of L.stages) L.total += s.n * s.cost;
  return L;
}
/** Wall / beam: along-line axis and length, and the normal pointing into the building. */
function lineFrame(L: RebarLayout, e: Elem, cx: number, cz: number) {
  const alongX = e.t === 'wall' ? e.ax <= 1 : e.ax === 0;
  L.len = alongX ? e.w : e.d;
  L.ax = alongX ? 1 : 0; L.az = alongX ? 0 : 1;
  if (alongX) { L.nx2 = 0; L.nz2 = cz >= e.z ? 1 : -1; } else { L.nz2 = 0; L.nx2 = cx >= e.x ? 1 : -1; }
}

/** Mat heights (m) above the support surface. */
export function matLevels(kind: 'raft' | 'slab') {
  const s = MAT_SPEC[kind], B = s.bar;
  const botX = s.cover + B / 2, botZ = botX + B + GAP;
  const topZ = s.depth - s.cover - B / 2, topX = topZ - B - GAP;
  return { botX, botZ, topX, topZ, spacerH: s.cover - 0.002, chair0: botZ + B / 2 + 0.002, chair1: topX - B / 2 - 0.002 };
}
/** Beam cage heights (m) relative to the slab top: stirrups from the beam soffit cover to 4 cm under the beam top. */
function beamLevels() {
  const top = -0.18, y1 = top - 0.04, y0 = y1 - STIRRUP.h;
  return { y0, y1, bot: y0 + STIRRUP.t + 0.015 + 0.002, top: y1 - STIRRUP.t - 0.015 - 0.002, off: STIRRUP.w / 2 - STIRRUP.t - 0.015 - 0.002, sw: STIRRUP.w, sh: STIRRUP.h, st: STIRRUP.t };
}
/** Ground-beam cage heights (m) relative to raft top: sits in the ground-beam trench below the raft mat. */
function gbeamLevels() {
  const sw = 0.44, sh = 0.68, st = 0.018;
  const y1 = -0.10, y0 = y1 - sh; // -0.78 .. -0.10 (above -0.84 concrete soffit, below raft top 0)
  return { y0, y1, bot: y0 + 0.04, top: y1 - 0.04, off: sw / 2 - 0.045, sw, sh, st };
}
/** Column main bar positions (local), in order around the column starting from the building-inward side. */
function colBars(L: RebarLayout, e: Elem) {
  const q = L.s / 2 * (1 - HOOP_REL * 2) - 0.016 - 0.002;
  const a0 = Math.atan2(L.rx0 + L.rx1 - 2 * e.x, L.rz0 + L.rz1 - 2 * e.z);
  const pts: { x: number; z: number; a: number }[] = [];
  for (const [x, z] of [[q, q], [0, q], [-q, q], [-q, 0], [-q, -q], [0, -q], [q, -q], [q, 0]]) {
    let a = Math.atan2(x, z) - a0; a = ((a % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
    pts.push({ x, z, a });
  }
  return pts.sort((p, c) => p.a - c.a);
}

export interface RebarCursor { si: number; i: number; f: number; done: boolean }
/** The piece being placed at progress wk: stage, index in the stage, fraction of that piece done. */
export function rebarCursor(L: RebarLayout, wk: number): RebarCursor {
  let t = clamp(wk, 0, 1) * L.total;
  for (let si = 0; si < L.stages.length; si++) {
    const st = L.stages[si], sc = st.n * st.cost;
    if (t < sc) { const u = t / st.cost, i = Math.min(st.n - 1, Math.floor(u)); return { si, i, f: u - i, done: false }; }
    t -= sc;
  }
  const last = L.stages.length - 1;
  return { si: last, i: L.stages[last].n - 1, f: 1, done: true };
}

/** Grid piece i of a serpentine (row by row across z, alternating direction along x). */
function gridRC(st: RebarStage, i: number) {
  const r = Math.floor(i / st.cols), c = i % st.cols;
  return { r, c: r % 2 ? st.cols - 1 - c : c };
}
/** z of grid row r: on a bar of the layer it carries (spacers under bottom barX, chairs under top barX). */
function gridZ(L: RebarLayout, st: RebarStage, r: number) {
  const nb = st.k === 'spacer' ? L.nz : L.tnz;
  const spanD = L.kind === 'raft' ? Math.max(1, L.d - 0.66) : L.d;
  return at(spanD, nb, Math.floor(((r + 0.5) * nb) / (st.n / st.cols)));
}

/** Height (m above y0) of piece i of a stage that goes up level by level (hoops, wall horizontals). */
function pieceY(L: RebarLayout, st: RebarStage, i: number) {
  return st.k === 'hoop' ? 0.2 + i * HOOP_SP : 0.15 + i * WALL_SP;
}
/** Local position of piece i of stage si: along the line for walls / beams, in plan for mats / columns. */
function piecePos(L: RebarLayout, e: Elem, si: number, i: number): { x: number; z: number } {
  const st = L.stages[si];
  const spanW = L.kind === 'raft' ? Math.max(1, L.w - 0.66) : L.w;
  const spanD = L.kind === 'raft' ? Math.max(1, L.d - 0.66) : L.d;
  switch (st.k) {
    case 'barX': return { x: 0, z: at(spanD, st.top ? L.tnz : L.nz, i) };
    case 'barZ': return { x: at(spanW, st.top ? L.tnx : L.nx, i), z: 0 };
    case 'spacer': case 'chair': { const { r, c } = gridRC(st, i); return { x: at(spanW, st.cols, c), z: gridZ(L, st, r) }; }
    case 'starter': { const c = L.starters[Math.floor(i / 8)], [ox, oz] = STARTER_OFF[i % 8]; return { x: c.x + ox * L.s, z: c.z + oz * L.s }; }
    case 'main': { const p = colBars(L, e)[i]; return { x: p.x, z: p.z }; }
    case 'wallV': return { x: at(L.len - 0.7, st.n, i), z: 0 };
    case 'stirrup': return { x: at(L.len - 0.7, st.n, i), z: 0 };
    default: return { x: 0, z: 0 };
  }
}

export interface RebarSpot { x: number; z: number; yaw: number; y: number; rung: number; anim: string }
const inRect = (L: RebarLayout, x: number, z: number) => x > L.rx0 + IN_RECT && x < L.rx1 - IN_RECT && z > L.rz0 + IN_RECT && z < L.rz1 - IN_RECT;
/** Pose for tying at hand height hh above the surface stood on. */
const tiePose = (hh: number) => (hh < 0.6 ? 'tie' : hh < 1.5 ? 'tieMid' : 'install');
/** Step ladder rung needed to tie at height hh above the floor (0: from the floor). */
export const rungFor = (hh: number) => (hh <= REACH ? 0 : Math.min(RUNG_MAX, Math.ceil((hh - 1.5) / RUNG - 1e-6) * RUNG));

/**
 * Where the fixer stands to place piece i of stage si (world x/z/y), the way they face, the ladder rung they stand on
 * (0: none) and their pose. Mats: behind the piece on the side already laid, facing the way the work goes, wandering
 * a little along the bars. Columns: around the column at each main bar, then on the inward side for the hoops.
 * Walls / beams: on the inward side, along the line with the work, kept clear of the grid nodes.
 */
export function rebarSpot(L: RebarLayout, e: Elem, si: number, i: number): RebarSpot {
  const st = L.stages[si], p = piecePos(L, e, si, i);
  const wander = (len: number, seed: number, k = i) => (hash2(L.id, seed, 31) - 0.5) * len * 0.3 + Math.sin(k * 0.5 + seed) * 0.5;
  if (L.kind === 'raft' || L.kind === 'slab') {
    const m = MAT_SPEC[L.kind].margin, lv = matLevels(L.kind);
    if (st.k === 'starter') {
      const c = L.starters[Math.floor(i / 8)];
      // stay 0.55 m inside the bay edge so fixers on adjacent bays never come close at shared grid nodes
      const sx = clamp(c.x, -L.w / 2 + 0.55, L.w / 2 - 0.55);
      const sz = clamp(c.z, -L.d / 2 + 0.55, L.d / 2 - 0.55);
      return { x: L.x + sx, z: L.z + sz, yaw: Math.atan2(c.x - sx, c.z - sz), y: L.stand + lv.topZ + MAT_SPEC[L.kind].bar / 2, rung: 0, anim: 'install' };
    }
    let x: number, z: number, yaw: number;
    if (st.k === 'barZ') { x = p.x - BACK; z = wander(L.d, si + 1); yaw = Math.PI / 2; }
    else if (st.k === 'barX') { x = wander(L.w, si + 1); z = p.z - BACK; yaw = 0; }
    else { x = p.x; z = p.z - BACK; yaw = 0; }
    // the fixer stands on the layer being laid (on the side already laid), never down among the bars: feet inside the
    // bars would put boot faces in the bars' planes (z-fighting); only the spacers go down onto the bare blinding / deck
    const B = MAT_SPEC[L.kind].bar;
    const on = st.k === 'spacer' ? 0 : st.k === 'chair' ? lv.botZ + B / 2 : st.k === 'barX' ? (st.top ? lv.topX : lv.botX) + B / 2 : (st.top ? lv.topZ : lv.botZ) + B / 2;
    if (e.t === 'plug') {
      // stand on the solid slab around the perimeter of the closure opening, reaching in to tie
      const side = (si + i) % 4;
      const off = L.w / 2 + 0.48;
      const sx = side === 0 ? -off : side === 1 ? off : clamp(p.x, -L.w / 2 + 0.2, L.w / 2 - 0.2);
      const sz = side === 2 ? -off : side === 3 ? off : clamp(p.z, -L.d / 2 + 0.2, L.d / 2 - 0.2);
      return { x: L.x + sx, z: L.z + sz, yaw: Math.atan2(-sx, -sz), y: L.stand + MAT_SPEC.slab.depth, rung: 0, anim: 'tie' };
    }
    let fx = clamp(x, -L.w / 2 + m, L.w / 2 - m), fz = clamp(z, -L.d / 2 + m, L.d / 2 - m);
    for (const h of L.holes) {
      const pad = 0.50;
      if (fx > h.x0 - pad && fx < h.x1 + pad && fz > h.z0 - pad && fz < h.z1 + pad) {
        const dL = Math.abs(fx - (h.x0 - 0.58)), dR = Math.abs(fx - (h.x1 + 0.58));
        const dN = Math.abs(fz - (h.z0 - 0.58)), dS = Math.abs(fz - (h.z1 + 0.58));
        const md = Math.min(dL, dR, dN, dS);
        if (md === dL) fx = Math.max(-L.w / 2 + 0.45, h.x0 - 0.58);
        else if (md === dR) fx = Math.min(L.w / 2 - 0.45, h.x1 + 0.58);
        else if (md === dN) fz = Math.max(-L.d / 2 + 0.45, h.z0 - 0.58);
        else fz = Math.min(L.d / 2 - 0.45, h.z1 + 0.58);
      }
    }
    return { x: L.x + fx, z: L.z + fz, yaw, y: L.stand + on, rung: 0, anim: 'tie' };
  }
  if (L.kind === 'col') {
    let ux: number, uz: number;
    if (st.k === 'main') { const l = Math.hypot(p.x, p.z) || 1; ux = p.x / l; uz = p.z / l; }
    else { const dx = (L.rx0 + L.rx1) / 2 - L.x, dz = (L.rz0 + L.rz1) / 2 - L.z, l = Math.hypot(dx, dz); ux = l > 1e-6 ? dx / l : 0; uz = l > 1e-6 ? dz / l : 1; }
    // a bar on the building's outer side is reached from inside: try the bar's side, then round the column
    let sx = L.x + ux * COL_R, sz = L.z + uz * COL_R;
    for (const [cx, cz] of [[ux, uz], [-uz, ux], [uz, -ux], [-ux, -uz]]) {
      const x = L.x + cx * COL_R, z = L.z + cz * COL_R;
      if (inRect(L, x, z)) { sx = x; sz = z; break; }
    }
    const yaw = Math.atan2(L.x - sx, L.z - sz);
    if (st.k === 'main') return { x: sx, z: sz, yaw, y: L.stand, rung: 0, anim: 'install' };
    const hh = pieceY(L, st, i), rung = rungFor(hh);
    return { x: sx, z: sz, yaw, y: L.stand + rung, rung, anim: tiePose(hh - rung) };
  }
  // wall / beam / gbeam: along the line, on the inward side
  const half = Math.max(0, L.len / 2 - LINE_END);
  const off = L.kind === 'wall' ? WALL_OFF : L.kind === 'gbeam' ? 0.75 : BEAM_OFF;
  const yaw = Math.atan2(-L.nx2, -L.nz2);
  const spot = (along: number) => ({ x: L.x + L.ax * clamp(along, -half, half) + L.nx2 * off, z: L.z + L.az * clamp(along, -half, half) + L.nz2 * off });
  if (st.k === 'wallV') return { ...spot(p.x), yaw, y: L.stand, rung: 0, anim: 'install' };
  if (st.k === 'wallH') {
    const hh = pieceY(L, st, i), rung = rungFor(hh);
    return { ...spot(wander(L.len, 7, 0)), yaw, y: L.stand + rung, rung, anim: tiePose(hh - rung) };
  }
  if (st.k === 'stirrup') return { ...spot(p.x), yaw, y: L.stand, rung: 0, anim: 'tie' };
  return { ...spot(wander(L.len, si + 1)), yaw, y: L.stand, rung: 0, anim: 'tie' };
}

/** Seconds the fixer spends moving rather than placing: walking from spot to spot, climbing, setting / folding a ladder. */
export function rebarOverhead(L: RebarLayout, e: Elem, walkV: number, climbV: number, ladderT: number): number {
  let len = 0, climb = 0, ladder = false, px = NaN, pz = NaN, pr = 0;
  for (let si = 0; si < L.stages.length; si++) for (let i = 0; i < L.stages[si].n; i++) {
    const s = rebarSpot(L, e, si, i);
    if (px === px) len += Math.hypot(s.x - px, s.z - pz);
    climb += Math.abs(s.rung - pr);
    if (s.rung > 0) ladder = true;
    px = s.x; pz = s.z; pr = s.rung;
  }
  climb += pr;
  return len / walkV + climb / climbV + (ladder ? ladderT * 2 : 0);
}

export type BoxKind = 'bar' | 'spacer' | 'hoop' | 'stirrup';
/**
 * Every box of the pieces in at progress wk (all of them when wk >= 1), in world coordinates: kind 'bar' (bars,
 * chairs), 'spacer' (concrete blocks), 'hoop' (a column hoop: a ring in plan, sx/sz its outer size) or 'stirrup' (a
 * beam stirrup: a ring across the beam, ry turns it to a beam along x). Chair legs are thinner than the chair's top
 * bar so their faces are never coplanar with it.
 */
export function forEachRebarBox(L: RebarLayout, e: Elem, wk: number, cb: (k: BoxKind, x: number, y: number, z: number, sx: number, sy: number, sz: number, ry: number) => void) {
  const c = rebarCursor(L, wk);
  const put = (k: BoxKind, x: number, y: number, z: number, sx: number, sy: number, sz: number, ry = 0) => cb(k, L.x + x, L.y0 + y, L.z + z, sx, sy, sz, ry);
  // a piece along the wall / beam line: offset `a` along it, `n` across (into the building), sizes along / across
  const line = (k: BoxKind, a: number, n: number, y: number, la: number, sy: number, ln: number) =>
    put(k, L.ax * a + L.nx2 * n, y, L.az * a + L.nz2 * n, L.ax ? la : ln, sy, L.ax ? ln : la);
  const mat = L.kind === 'raft' || L.kind === 'slab' ? matLevels(L.kind) : null;
  const B = L.kind === 'raft' || L.kind === 'slab' ? MAT_SPEC[L.kind].bar : 0.032;
  // bars stop clear of bay edges (raft clears the 0.6 m ground-beam cages along grid lines; slab stops 1.5 cm inside)
  const inset = L.kind === 'raft' ? 0.66 : 0.03;
  const lx = L.w - inset, lz = L.d - inset;
  const bl = L.kind === 'gbeam' ? gbeamLevels() : beamLevels();
  for (let si = 0; si <= c.si; si++) {
    const st = L.stages[si];
    const n = c.done || si < c.si ? st.n : c.i + (c.f >= PLACE_F ? 1 : 0);
    for (let i = 0; i < n; i++) {
      const p = piecePos(L, e, si, i);
      const holes = L.holes;
      switch (st.k) {
        case 'spacer':
          if (holes.length && pointInHoles(p.x, p.z, holes, 0.08)) break;
          put('spacer', p.x, mat!.spacerH / 2, p.z, 0.05, mat!.spacerH, 0.05);
          break;
        case 'barX': {
          const y = st.top ? mat!.topX : mat!.botX;
          if (holes.length) {
            const cuts: [number, number][] = [];
            for (const h of holes) if (p.z > h.z0 - 0.06 && p.z < h.z1 + 0.06) cuts.push([h.x0 - 0.03, h.x1 + 0.03]);
            for (const [a, b2] of clipSegment1D(-lx / 2, lx / 2, cuts, 0.1)) put('bar', (a + b2) / 2, y, p.z, b2 - a, B, B);
          } else put('bar', 0, y, p.z, lx, B, B);
          break;
        }
        case 'barZ': {
          const y = st.top ? mat!.topZ : mat!.botZ;
          if (holes.length) {
            const cuts: [number, number][] = [];
            for (const h of holes) if (p.x > h.x0 - 0.06 && p.x < h.x1 + 0.06) cuts.push([h.z0 - 0.03, h.z1 + 0.03]);
            for (const [a, b2] of clipSegment1D(-lz / 2, lz / 2, cuts, 0.1)) put('bar', p.x, y, (a + b2) / 2, B, B, b2 - a);
          } else put('bar', p.x, y, 0, B, B, lz);
          break;
        }
        case 'chair': {
          if (holes.length && holes.some((h) => p.x > h.x0 - 0.08 && p.x < h.x1 + 0.08 && p.z > h.z0 - 0.18 && p.z < h.z1 + 0.18)) break;
          const t = 0.018, leg = 0.014, h = mat!.chair1 - t - mat!.chair0;
          put('bar', p.x, mat!.chair1 - t / 2, p.z, t, t, 0.32);
          for (const s of [-1, 1]) put('bar', p.x, mat!.chair0 + h / 2, p.z + s * 0.13, leg, h - 0.002, leg);
          break;
        }
        // first-storey column starter bars anchored into the raft mat and rising 1.2 m above the raft top
        case 'starter': {
          const yBot = mat!.botX, yTop = MAT_SPEC.raft.depth + 1.2;
          put('bar', p.x, (yBot + yTop) / 2, p.z, 0.032, yTop - yBot, 0.032);
          break;
        }
        // column main bars stand on the floor beside the starter bars they lap with (through the kicker)
        case 'main': put('bar', p.x, (0.02 + L.ext) / 2, p.z, 0.032, L.ext - 0.02, 0.032); break;
        case 'hoop': put('hoop', 0, pieceY(L, st, i), 0, L.s, 0.02, L.s); break;
        case 'wallV': for (const s of [-1, 1]) line('bar', p.x, s * 0.08, (0.02 + L.ext) / 2, 0.032, L.ext - 0.02, 0.032); break;
        case 'wallH': for (const s of [-1, 1]) line('bar', 0, s * 0.114, pieceY(L, st, i), L.len - 0.03, 0.028, 0.028); break;
        case 'bmBot': case 'bmTop': line('bar', 0, (i - 1) * bl.off, st.k === 'bmBot' ? bl.bot : bl.top, L.len - (L.kind === 'gbeam' ? 0.66 : 0.03), 0.03, 0.03); break;
        case 'stirrup': { const a = p.x; put('stirrup', L.ax * a, (bl.y0 + bl.y1) / 2, L.az * a, bl.sw, bl.sh, bl.st, L.ax ? Math.PI / 2 : 0); break; }
      }
    }
  }
}
