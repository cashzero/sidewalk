// Formwork of a raft perimeter, column, basement wall, beam or slab bay, erected and stripped piece by piece:
//   raft:   perimeter side panels -> horizontal walers -> outward diagonal kickers (strip in reverse)
//   column: 4 side panels in two tiers (inward face last) -> steel column clamps bottom-up -> inward raking shores (strip in reverse)
//   wall:   modular outer/inner panels in two tiers -> inner horizontal walers -> inward raking shores (strip in reverse)
//   beam:   shoring props -> soffit panels -> side panels forming an open U-trough (strip: sides -> props -> soffit)
//   slab:   steel props -> primary bearers -> secondary joists -> modular plywood sheets (strip: props -> bearers -> joists -> sheets)
// Every piece has a fixed world pose, a carpenter stand spot (using a step ladder for high column / wall work) and a
// working pose. Simulation (construction.ts) and renderer (buildingView.ts) share this single source of truth.
import type { Elem, Building } from './building.ts';
import { bRect } from './layout.ts';
import { hash2 } from '../core/rng.ts';
import { clamp, type Rect } from '../core/math.ts';
import { RUNG, RUNG_MAX, REACH, rungFor } from './rebar.ts';
import { OPENING } from './craneGeometry.ts';
import { clipSegment1D, pointInHoles, subtractHoles } from './interior.ts';

export type FormKind = 'raft' | 'col' | 'wall' | 'beam' | 'slab';
export type FormStageKind = 'panel' | 'waler' | 'clamp' | 'brace' | 'prop' | 'soffit' | 'side' | 'bearer' | 'joist' | 'deck';
export type FormBoxKind = 'form' | 'deck' | 'waler' | 'clamp' | 'prop' | 'tie';
export type FormLod = 0 | 1 | 2;

export interface FormStage { k: FormStageKind; n: number; cols: number; cost: number }
export interface StripStep { si: number; rev: boolean }

/** Fraction of a piece's work time at which an erected piece appears (or a stripped piece detaches at 1 - FORM_PLACE_F). */
export const FORM_PLACE_F = 0.3;
/** Column clamp ring bar thickness relative to clamp outer size (matches clampGeo in buildingView.ts). */
export const FORM_CLAMP_REL = 0.052;

const COST: Record<FormStageKind, number> = {
  panel: 1.0, waler: 0.7, clamp: 0.55, brace: 0.65, prop: 0.5, soffit: 0.85, side: 0.8, bearer: 0.6, joist: 0.45, deck: 0.9,
};
const COL_R = 0.82;
const WALL_OFF = 0.95;
const BEAM_OFF = 0.65;
const LINE_END = 1.20;
const IN_RECT = 0.35;

/** Outer edge descriptor for a perimeter raft bay. */
export interface RaftEdge { side: 0 | 1 | 2 | 3; len: number; nPanels: number; nBraces: number }

export interface FormLayout {
  kind: FormKind; id: number; x: number; z: number; w: number; d: number;
  /** World y origin: lower floor for col/wall/beam/slab, raft top for raft. */
  y0: number;
  /** World y of floor the carpenter stands on (for raft, strip=false uses -0.05 on top mat, strip=true uses 0). */
  stand: number;
  /** Clear height (col/wall: form height; beam/slab: storey height). */
  h: number;
  /** Column size (for col/beam clearance). */
  colSize: number;
  /** Wall / beam axis & inward normal. */
  len: number; span: number; ax: number; az: number; nx2: number; nz2: number;
  /** Column / wall tiers & face ordering. */
  tiers: number; colFaces: number[];
  /** Wall panel columns, slab prop/deck grids. */
  nCol: number; pnx: number; pnz: number; dnx: number; dnz: number;
  /** Slab clear bay inside beam side forms; half-size of internal-climbing opening (0 = solid slab); local slab openings. */
  clearW: number; clearD: number; hole: number; holes: Rect[];
  /** Building outline for clamping carpenter spots inside. */
  rx0: number; rz0: number; rx1: number; rz1: number;
  /** Raft perimeter outer edges. */
  edges: RaftEdge[];
  /** Column inward diagonal brace unit directions (1 or 2). */
  braceDirs: [number, number][];
  stages: FormStage[];
  stripOrder: StripStep[];
  total: number;
}

const at = (L: number, n: number, i: number) => -L / 2 + ((i + 0.5) * L) / n;
const count = (L: number, sp: number, min = 2) => Math.max(min, Math.round(L / sp));
const inRect = (L: FormLayout, x: number, z: number) => x > L.rx0 + IN_RECT && x < L.rx1 - IN_RECT && z > L.rz0 + IN_RECT && z < L.rz1 - IN_RECT;

/** Map a work-package kind + element to its formwork layout kind, if any. */
export function formworkKindFor(wpKind: string, e: Elem): FormKind | null {
  if ((wpKind === 'raftForm' || wpKind === 'raftStrip') && e.t === 'raft') return 'raft';
  if ((wpKind === 'colForm' || wpKind === 'colStrip') && e.t === 'col') return 'col';
  if ((wpKind === 'colForm' || wpKind === 'colStrip' || wpKind === 'pentForm' || wpKind === 'pentStrip') && (e.t === 'wall' || e.t === 'coreWall')) return 'wall';
  if ((wpKind === 'slabForm' || wpKind === 'slabStrip') && e.t === 'beam') return 'beam';
  if ((wpKind === 'slabForm' || wpKind === 'slabStrip' || wpKind === 'pentForm' || wpKind === 'pentStrip') && (e.t === 'slab' || e.t === 'stair')) return 'slab';
  if ((wpKind === 'plugForm' || wpKind === 'plugStrip') && e.t === 'plug') return 'slab';
  return null;
}

function lineFrame(L: FormLayout, e: Elem, cx: number, cz: number) {
  const alongX = e.t === 'wall' ? e.ax <= 1 : e.ax === 0;
  L.len = alongX ? e.w : e.d;
  L.ax = alongX ? 1 : 0; L.az = alongX ? 0 : 1;
  if (alongX) { L.nx2 = 0; L.nz2 = cz >= e.z ? 1 : -1; } else { L.nz2 = 0; L.nx2 = cx >= e.x ? 1 : -1; }
}

export function formworkLayout(b: Building, e: Elem, kind: FormKind): FormLayout {
  const r = bRect(b.def), cx = (r.x0 + r.x1) / 2, cz = (r.z0 + r.z1) / 2;
  const L: FormLayout = {
    kind, id: e.id, x: e.x, z: e.z, w: e.w, d: e.d, y0: 0, stand: 0, h: 0, colSize: b.colSize,
    len: 0, span: 0, ax: 1, az: 0, nx2: 0, nz2: 1, tiers: 1, colFaces: [0, 1, 2, 3],
    nCol: 0, pnx: 0, pnz: 0, dnx: 0, dnz: 0, clearW: 0, clearD: 0, hole: 0, holes: [],
    rx0: r.x0, rz0: r.z0, rx1: r.x1, rz1: r.z1, edges: [], braceDirs: [], stages: [], stripOrder: [], total: 0,
  };
  const st = (k: FormStageKind, n: number, cols = 1) => { if (n > 0) L.stages.push({ k, n, cols, cost: COST[k] }); };

  if (kind === 'raft') {
    L.y0 = b.levelY(e.lv);
    L.stand = L.y0;
    L.h = 0.86;
    const addEdge = (side: 0 | 1 | 2 | 3, len: number) => {
      L.edges.push({ side, len, nPanels: count(len, 1.25, 2), nBraces: count(len, 2.4, 2) });
    };
    if (e.ix === 0) addEdge(2, e.d);
    if (e.ix === b.nx - 1) addEdge(3, e.d);
    if (e.iz === 0) addEdge(0, e.w);
    if (e.iz === b.nz - 1) addEdge(1, e.w);
    const totalPanels = L.edges.reduce((a, ed) => a + ed.nPanels, 0);
    const totalWalers = L.edges.length * 2;
    const totalBraces = L.edges.reduce((a, ed) => a + ed.nBraces, 0);
    st('panel', totalPanels);
    st('waler', totalWalers);
    st('brace', totalBraces);
    L.stripOrder = L.stages.map((_, si) => ({ si, rev: true })).reverse();
  } else if (kind === 'col') {
    L.y0 = L.stand = b.levelY(e.lv - 1);
    L.h = b.levelY(e.lv) - L.y0 - 0.7;
    L.tiers = L.h > 1.8 ? 2 : 1;
    // Order 4 faces: 0=-Z, 1=+Z, 2=-X, 3=+X, putting building-inward face last so rebar cage stays visible longest
    const ix = cx - e.x, iz = cz - e.z;
    const normals: [number, number][] = [[0, -1], [0, 1], [-1, 0], [1, 0]];
    L.colFaces = [0, 1, 2, 3].sort((a, c) => (normals[a][0] * ix + normals[a][1] * iz) - (normals[c][0] * ix + normals[c][1] * iz));
    // Two orthogonal inward brace directions staying inside the building footprint
    const sx = ix >= 0 ? 1 : -1, sz = iz >= 0 ? 1 : -1;
    if (inRect(L, e.x + sx * 1.15, e.z)) L.braceDirs.push([sx, 0]);
    if (inRect(L, e.x, e.z + sz * 1.15)) L.braceDirs.push([0, sz]);
    if (!L.braceDirs.length) L.braceDirs.push([sx, 0]);
    const nClamps = Math.max(3, Math.floor((L.h - 0.45) / 0.55) + 1);
    st('panel', L.tiers * 4);
    st('clamp', nClamps);
    st('brace', L.braceDirs.length);
    L.stripOrder = [{ si: 2, rev: true }, { si: 1, rev: true }, { si: 0, rev: true }];
  } else if (kind === 'wall') {
    L.y0 = L.stand = b.levelY(e.lv - 1);
    L.h = b.levelY(e.lv) - L.y0 - 0.2;
    L.tiers = L.h > 1.8 ? 2 : 1;
    lineFrame(L, e, cx, cz);
    L.span = Math.max(0.8, L.len - b.colSize - 0.14);
    L.nCol = count(L.span, 1.3, 2);
    const nWalers = Math.max(3, Math.floor((L.h - 0.5) / 0.72) + 1);
    const nBraces = count(L.span, 2.5, 2);
    st('panel', L.tiers * 2 * L.nCol);
    st('waler', nWalers);
    st('brace', nBraces);
    L.stripOrder = [{ si: 2, rev: true }, { si: 1, rev: true }, { si: 0, rev: true }];
  } else if (kind === 'beam') {
    L.y0 = L.stand = b.levelY(e.lv - 1);
    L.h = b.levelY(e.lv) - L.y0;
    lineFrame(L, e, cx, cz);
    L.span = Math.max(0.5, L.len - b.colSize - 0.04);
    const nProp = count(L.span, 1.6, 2);
    const nSeg = count(L.span, 1.5, 2);
    st('prop', nProp);
    st('soffit', nSeg);
    st('side', nSeg * 2);
    // Strip order: beam side forms -> shoring props -> beam soffit panels
    L.stripOrder = [{ si: 2, rev: true }, { si: 0, rev: true }, { si: 1, rev: true }];
  } else {
    L.y0 = L.stand = b.levelY(e.lv - 1);
    L.h = b.levelY(e.lv) - L.y0;
    const isPlug = e.t === 'plug';
    L.clearW = isPlug ? Math.max(0.6, e.w - 0.04) : Math.max(0.6, e.w - 0.50);
    L.clearD = isPlug ? Math.max(0.6, e.d - 0.04) : Math.max(0.6, e.d - 0.50);
    L.hole = !isPlug && b.hasOpening(e) ? OPENING.half : 0;
    L.holes = !isPlug
      ? b.slabHoles(e).map((h) => ({ x0: h.x0 - e.x, z0: h.z0 - e.z, x1: h.x1 - e.x, z1: h.z1 - e.z }))
      : [];
    L.pnx = count(L.clearW, 2.0, 2);
    L.pnz = count(L.clearD, 2.0, 2);
    L.dnx = count(L.clearW, 1.4, 2);
    L.dnz = count(L.clearD, 2.0, 2);
    const nJoist = count(L.clearW, 0.95, isPlug ? 2 : 4);
    st('prop', L.pnx * L.pnz, L.pnx);
    st('bearer', L.pnz);
    st('joist', nJoist);
    st('deck', L.dnx * L.dnz, L.dnx);
    // Realistic slab stripping: drop props -> pull primary bearers -> pull secondary joists -> pry deck sheets off cured ceiling
    L.stripOrder = [{ si: 0, rev: true }, { si: 1, rev: true }, { si: 2, rev: true }, { si: 3, rev: true }];
  }
  for (const s of L.stages) L.total += s.n * s.cost;
  return L;
}

export interface FormCursor { step: number; si: number; i: number; f: number; done: boolean }

/** Current stage & piece index at progress wk (0..1) for erection (strip=false) or stripping (strip=true). */
export function formworkCursor(L: FormLayout, wk: number, strip: boolean): FormCursor {
  if (!L.stages.length || L.total <= 0) return { step: 0, si: 0, i: 0, f: 1, done: true };
  const order: StripStep[] = strip ? L.stripOrder : L.stages.map((_, si) => ({ si, rev: false }));
  let t = clamp(wk, 0, 1) * L.total;
  for (let step = 0; step < order.length; step++) {
    const { si, rev } = order[step], st = L.stages[si], sc = st.n * st.cost;
    if (t < sc) {
      const u = t / st.cost, k = Math.min(st.n - 1, Math.floor(u));
      const i = rev ? st.n - 1 - k : k;
      return { step, si, i, f: u - k, done: false };
    }
    t -= sc;
  }
  const lastStep = order.length - 1, { si, rev } = order[lastStep];
  return { step: lastStep, si, i: rev ? 0 : L.stages[si].n - 1, f: 1, done: true };
}

function gridRC(cols: number, i: number) {
  const r = Math.floor(i / cols), c = i % cols;
  return { r, c: r % 2 ? cols - 1 - c : c };
}

function clampY(L: FormLayout, st: FormStage, i: number) {
  if (st.n <= 1) return L.h * 0.5;
  return 0.30 + (i / (st.n - 1)) * Math.max(0.2, L.h - 0.50);
}

function wallWalerY(L: FormLayout, st: FormStage, i: number) {
  if (st.n <= 1) return L.h * 0.5;
  return 0.35 + (i / (st.n - 1)) * Math.max(0.2, L.h - 0.70);
}

/** Resolve a raft edge + local index from a flat panel/waler/brace index. */
function raftItem(L: FormLayout, kind: FormStageKind, i: number): { edge: RaftEdge; k: number } {
  let rem = i;
  for (const edge of L.edges) {
    const n = kind === 'panel' ? edge.nPanels : kind === 'waler' ? 2 : edge.nBraces;
    if (rem < n) return { edge, k: rem };
    rem -= n;
  }
  const last = L.edges[L.edges.length - 1];
  return { edge: last, k: 0 };
}

export interface FormSpot { x: number; z: number; yaw: number; y: number; rung: number; anim: string }

/** Where the carpenter stands to erect or strip piece i of stage si. */
export function formworkSpot(L: FormLayout, e: Elem, si: number, i: number, strip: boolean): FormSpot {
  const act = (high: boolean) => (strip ? (high ? 'pryHigh' : 'pry') : (high ? 'hammerHigh' : 'hammer'));
  if (!L.stages.length) return { x: L.x, z: L.z, yaw: 0, y: L.stand, rung: 0, anim: act(false) };
  const st = L.stages[si];
  const wander = (len: number, seed: number, k = i) => (hash2(L.id, seed, 43) - 0.5) * len * 0.25 + Math.sin(k * 0.6 + seed) * 0.45;

  if (L.kind === 'raft') {
    const standY = L.y0 - (strip ? 0 : 0.05);
    const { edge, k } = raftItem(L, st.k, i);
    const along = st.k === 'waler'
      ? wander(edge.len - 0.8, k + 1, i)
      : at(edge.len - 0.4, st.k === 'panel' ? edge.nPanels : edge.nBraces, k);
    const inset = 0.62;
    let sx = L.x, sz = L.z, yaw = 0;
    if (edge.side === 2) { sx = L.x - L.w / 2 + inset; sz = L.z + clamp(along, -L.d / 2 + 0.55, L.d / 2 - 0.55); yaw = -Math.PI / 2; }
    else if (edge.side === 3) { sx = L.x + L.w / 2 - inset; sz = L.z + clamp(along, -L.d / 2 + 0.55, L.d / 2 - 0.55); yaw = Math.PI / 2; }
    else if (edge.side === 0) { sx = L.x + clamp(along, -L.w / 2 + 0.55, L.w / 2 - 0.55); sz = L.z - L.d / 2 + inset; yaw = Math.PI; }
    else { sx = L.x + clamp(along, -L.w / 2 + 0.55, L.w / 2 - 0.55); sz = L.z + L.d / 2 - inset; yaw = 0; }
    return { x: sx, z: sz, yaw, y: standY, rung: 0, anim: act(false) };
  }

  if (L.kind === 'col') {
    const dx = (L.rx0 + L.rx1) / 2 - L.x, dz = (L.rz0 + L.rz1) / 2 - L.z;
    const dl = Math.hypot(dx, dz), inUx = dl > 1e-6 ? dx / dl : 0, inUz = dl > 1e-6 ? dz / dl : 1;
    const pickColSpot = (ux: number, uz: number) => {
      for (const [cx2, cz2] of [[ux, uz], [-uz, ux], [uz, -ux], [-ux, -uz], [inUx, inUz]]) {
        const x = L.x + cx2 * COL_R, z = L.z + cz2 * COL_R;
        if (inRect(L, x, z)) return { x, z };
      }
      return { x: L.x + inUx * COL_R, z: L.z + inUz * COL_R };
    };
    if (st.k === 'panel') {
      const tier = Math.floor(i / 4), face = L.colFaces[i % 4];
      const fNorms: [number, number][] = [[0, -1], [0, 1], [-1, 0], [1, 0]];
      const hh = (tier + 0.55) * (L.h / L.tiers);
      const rung = rungFor(hh);
      // Upper-tier panels and clamps share the single inward ladder spot so the ladder goes up once per column
      const sp = rung > 0 ? pickColSpot(inUx, inUz) : pickColSpot(fNorms[face][0], fNorms[face][1]);
      return { x: sp.x, z: sp.z, yaw: Math.atan2(L.x - sp.x, L.z - sp.z), y: L.stand + rung, rung, anim: act(hh - rung > 1.45) };
    }
    if (st.k === 'clamp') {
      const hh = clampY(L, st, i), rung = rungFor(hh);
      const sp = pickColSpot(inUx, inUz);
      return { x: sp.x, z: sp.z, yaw: Math.atan2(L.x - sp.x, L.z - sp.z), y: L.stand + rung, rung, anim: act(hh - rung > 1.45) };
    }
    // brace
    const [bx, bz] = L.braceDirs[Math.min(i, L.braceDirs.length - 1)];
    const sp = pickColSpot(bx, bz);
    return { x: sp.x, z: sp.z, yaw: Math.atan2(L.x - sp.x, L.z - sp.z), y: L.stand, rung: 0, anim: act(false) };
  }

  if (L.kind === 'wall') {
    const half = Math.max(0, L.len / 2 - LINE_END);
    const yaw = Math.atan2(-L.nx2, -L.nz2);
    const spot = (along: number) => ({
      x: L.x + L.ax * clamp(along, -half, half) + L.nx2 * WALL_OFF,
      z: L.z + L.az * clamp(along, -half, half) + L.nz2 * WALL_OFF,
    });
    if (st.k === 'panel') {
      const perTier = 2 * L.nCol;
      const tier = Math.floor(i / perTier), col = (i % perTier) % L.nCol;
      const along = at(L.span, L.nCol, col);
      const hh = (tier + 0.55) * (L.h / L.tiers);
      return { ...spot(along), yaw, y: L.stand, rung: 0, anim: act(hh > 1.5) };
    }
    if (st.k === 'waler') {
      const hh = wallWalerY(L, st, i), rung = rungFor(hh);
      // Walers share one spot along the wall so the step ladder sets up once and climbs smoothly
      return { ...spot(wander(L.span, 9, 0)), yaw, y: L.stand + rung, rung, anim: act(hh - rung > 1.45) };
    }
    const along = at(L.span - 0.5, st.n, i);
    return { ...spot(along), yaw, y: L.stand, rung: 0, anim: act(false) };
  }

  if (L.kind === 'beam') {
    const half = Math.max(0, L.len / 2 - LINE_END);
    const yaw = Math.atan2(-L.nx2, -L.nz2);
    const spot = (along: number) => ({
      x: L.x + L.ax * clamp(along, -half, half) + L.nx2 * BEAM_OFF,
      z: L.z + L.az * clamp(along, -half, half) + L.nz2 * BEAM_OFF,
    });
    const segIdx = st.k === 'side' ? Math.floor(i / 2) : i;
    const segCnt = st.k === 'side' ? st.n / 2 : st.n;
    const along = at(L.span, segCnt, segIdx);
    return { ...spot(along), yaw, y: L.stand, rung: 0, anim: act(st.k !== 'prop') };
  }

  // slab: lower floor under the bay, margin 1.15 m off beam lines so clear of beam carpenters (0.65 m)
  const isPlug = e.t === 'plug';
  const m = isPlug ? 0.35 : 1.15;
  let lx = 0, lz = 0, yaw = 0;
  if (st.k === 'prop') {
    const { r, c } = gridRC(L.pnx, i);
    lx = at(L.clearW - 0.6, L.pnx, c); lz = at(L.clearD - 0.6, L.pnz, r);
    yaw = r % 2 ? -Math.PI / 2 : Math.PI / 2;
  } else if (st.k === 'bearer') {
    lx = wander(L.clearW, 3, i); lz = at(L.clearD - 0.6, L.pnz, i);
    yaw = 0;
  } else if (st.k === 'joist') {
    lx = at(L.clearW - 0.3, st.n, i); lz = wander(L.clearD, 5, i);
    yaw = Math.PI / 2;
  } else {
    const { r, c } = gridRC(L.dnx, i);
    lx = at(L.clearW, L.dnx, c); lz = at(L.clearD, L.dnz, r);
    yaw = r % 2 ? -Math.PI / 2 : Math.PI / 2;
  }
  lx = clamp(lx, -L.w / 2 + m, L.w / 2 - m);
  lz = clamp(lz, -L.d / 2 + m, L.d / 2 - m);
  // keep carpenters outside any slab opening on the floor below
  for (const h of L.holes) {
    const pad = 0.55;
    if (lx > h.x0 - pad && lx < h.x1 + pad && lz > h.z0 - pad && lz < h.z1 + pad) {
      const dL = Math.abs(lx - (h.x0 - 0.65)), dR = Math.abs(lx - (h.x1 + 0.65));
      const dN = Math.abs(lz - (h.z0 - 0.65)), dS = Math.abs(lz - (h.z1 + 0.65));
      const md = Math.min(dL, dR, dN, dS);
      if (md === dL) lx = Math.max(-L.w / 2 + 0.5, h.x0 - 0.65);
      else if (md === dR) lx = Math.min(L.w / 2 - 0.5, h.x1 + 0.65);
      else if (md === dN) lz = Math.max(-L.d / 2 + 0.5, h.z0 - 0.65);
      else lz = Math.min(L.d / 2 - 0.5, h.z1 + 0.65);
    }
  }
  return { x: L.x + lx, z: L.z + lz, yaw, y: L.stand, rung: 0, anim: act(st.k !== 'prop') };
}

/** Seconds the carpenter spends walking, climbing and setting/folding a step ladder during this item. */
export function formworkOverhead(L: FormLayout, e: Elem, strip: boolean, walkV: number, climbV: number, ladderT: number): number {
  if (!L.stages.length) return 0;
  const order: StripStep[] = strip ? L.stripOrder : L.stages.map((_, si) => ({ si, rev: false }));
  let len = 0, climb = 0, ladders = 0, px = NaN, pz = NaN, pr = 0, lx = NaN, lz = NaN, ladUp = false;
  for (const { si, rev } of order) {
    const n = L.stages[si].n;
    for (let k = 0; k < n; k++) {
      const i = rev ? n - 1 - k : k;
      const s = formworkSpot(L, e, si, i, strip);
      if (ladUp && Math.hypot(lx - s.x, lz - s.z) > 0.01) { climb += pr; pr = 0; ladUp = false; }
      if (px === px) len += Math.hypot(s.x - px, s.z - pz);
      if (s.rung > 0 && !ladUp) { ladders++; ladUp = true; lx = s.x; lz = s.z; }
      climb += Math.abs(s.rung - pr);
      px = s.x; pz = s.z; pr = s.rung;
    }
  }
  climb += pr;
  return len / walkV + climb / climbV + ladders * ladderT * 2;
}

export type FormBoxEmit = (k: FormBoxKind, x: number, y: number, z: number, sx: number, sy: number, sz: number, ry: number, rx: number) => void;

/** Emit a tilted prop / diagonal shore from world point (x0,y0,z0) to (x1,y1,z1). */
function emitStrut(cb: FormBoxEmit, x0: number, y0: number, z0: number, x1: number, y1: number, z1: number) {
  const dx = x1 - x0, dy = y1 - y0, dz = z1 - z0;
  const len = Math.hypot(dx, dy, dz);
  if (len < 0.05) return;
  const horiz = Math.hypot(dx, dz);
  const ry = horiz > 1e-6 ? Math.atan2(dx, dz) : 0;
  const rx = Math.atan2(horiz, dy);
  cb('prop', x0, y0, z0, 1, len, 1, ry, rx);
}

/**
 * Emit every formwork box/strut currently standing at progress `wk` (0..1):
 * - strip=false: pieces added progressively (wk=0 -> empty, wk=1 -> complete)
 * - strip=true:  pieces removed progressively in `stripOrder` (wk=0 -> complete, wk=1 -> empty)
 * - lod: 0 = close-up (adds vertical backing ribs & form-tie hardware), 1 = mid-range, 2 = far (skips fine joists)
 */
export function forEachFormBox(L: FormLayout, e: Elem, wk: number, strip: boolean, cb: FormBoxEmit, lod: FormLod = 1) {
  if (!L.stages.length) return;
  const c = formworkCursor(L, wk, strip);
  // Precompute which pieces of each stage are currently standing
  const present = (si: number, i: number): boolean => {
    if (!strip) {
      if (c.done || si < c.si) return true;
      if (si > c.si) return false;
      return i < c.i || (i === c.i && c.f >= FORM_PLACE_F);
    }
    if (c.done) return false;
    const step = L.stripOrder.findIndex((o) => o.si === si);
    if (step < c.step) return false;
    if (step > c.step) return true;
    const { rev } = L.stripOrder[step], st = L.stages[si];
    const k = rev ? st.n - 1 - i : i;
    const ck = rev ? st.n - 1 - c.i : c.i;
    return k > ck || (k === ck && c.f < 1 - FORM_PLACE_F);
  };

  const put = (k: FormBoxKind, x: number, y: number, z: number, sx: number, sy: number, sz: number, ry = 0, rx = 0) =>
    cb(k, L.x + x, L.y0 + y, L.z + z, sx, sy, sz, ry, rx);
  const line = (k: FormBoxKind, a: number, n: number, y: number, la: number, sy: number, ln: number) =>
    put(k, L.ax * a + L.nx2 * n, y, L.az * a + L.nz2 * n, L.ax ? la : ln, sy, L.ax ? ln : la);

  for (let si = 0; si < L.stages.length; si++) {
    const st = L.stages[si];
    for (let i = 0; i < st.n; i++) {
      if (!present(si, i)) continue;
      if (L.kind === 'raft') {
        const { edge, k } = raftItem(L, st.k, i);
        const horiz = edge.side <= 1; // 0=-Z, 1=+Z run along X; 2=-X, 3=+X run along Z
        const sign = edge.side === 0 || edge.side === 2 ? -1 : 1;
        const halfOut = horiz ? L.d / 2 : L.w / 2;
        const span = edge.len - 0.02;
        if (st.k === 'panel') {
          const pw = span / edge.nPanels - 0.008;
          const a = at(span, edge.nPanels, k);
          const off = sign * (halfOut + 0.055);
          put('form', horiz ? a : off, -0.43, horiz ? off : a, horiz ? pw : 0.055, L.h, horiz ? 0.055 : pw);
          if (lod === 0) {
            const roff = sign * (halfOut + 0.098);
            for (const s of [-0.28, 0.28]) {
              const ra = a + s * pw;
              put('waler', horiz ? ra : roff, -0.43, horiz ? roff : ra, horiz ? 0.042 : 0.026, L.h - 0.06, horiz ? 0.026 : 0.042);
            }
          }
        } else if (st.k === 'waler') {
          const y = k === 0 ? -0.64 : -0.22;
          const off = sign * (halfOut + 0.140);
          put('waler', horiz ? 0 : off, y, horiz ? off : 0, horiz ? span - 0.04 : 0.05, 0.06, horiz ? 0.05 : span - 0.04);
          if (lod === 0) {
            const toff = sign * (halfOut + 0.180);
            const ry = horiz ? (sign > 0 ? 0 : Math.PI) : (sign > 0 ? Math.PI / 2 : -Math.PI / 2);
            for (let ti = 0; ti < edge.nPanels; ti++) {
              const ta = at(span, edge.nPanels, ti);
              put('tie', horiz ? ta : toff, y, horiz ? toff : ta, 1, 1, 1, ry);
            }
          }
        } else {
          const a = at(span - 0.4, edge.nBraces, k);
          const o0 = sign * (halfOut + 0.72), o1 = sign * (halfOut + 0.168);
          emitStrut(cb, L.x + (horiz ? a : o0), L.y0 - 0.84, L.z + (horiz ? o0 : a), L.x + (horiz ? a : o1), L.y0 - 0.20, L.z + (horiz ? o1 : a));
        }
      } else if (L.kind === 'col') {
        const w2 = e.w, d2 = e.d;
        if (st.k === 'panel') {
          const tier = Math.floor(i / 4), face = L.colFaces[i % 4];
          const th = (L.h - 0.02 - (L.tiers - 1) * 0.008) / L.tiers;
          const y = 0.01 + tier * (th + 0.008) + th / 2;
          // N/S panels wrap corners (w2 + 0.13); E/W panels stop 5 mm clear of N/S inner faces -> zero coplanar overlap
          if (face === 0) put('form', 0, y, -(d2 / 2 + 0.035), w2 + 0.13, th, 0.05);
          else if (face === 1) put('form', 0, y, d2 / 2 + 0.035, w2 + 0.13, th, 0.05);
          else if (face === 2) put('form', -(w2 / 2 + 0.035), y, 0, 0.05, th, d2 + 0.01);
          else put('form', w2 / 2 + 0.035, y, 0, 0.05, th, d2 + 0.01);
          // LOD0: vertical timber backing studs sitting cleanly between panel outer face (+0.060) and clamp inner face (+0.085)
          if (lod === 0) {
            const rh = th - 0.05;
            if (face <= 1) {
              const z = (face === 0 ? -1 : 1) * (d2 / 2 + 0.072);
              for (const s of [-0.32, 0.32]) put('waler', s * w2, y, z, 0.042, rh, 0.020);
            } else {
              const x = (face === 2 ? -1 : 1) * (w2 / 2 + 0.072);
              for (const s of [-0.32, 0.32]) put('waler', x, y, s * d2, 0.020, rh, 0.042);
            }
          }
        } else if (st.k === 'clamp') {
          put('clamp', 0, clampY(L, st, i), 0, w2 + 0.26, 0.068, d2 + 0.26);
        } else {
          const [bx, bz] = L.braceDirs[Math.min(i, L.braceDirs.length - 1)];
          emitStrut(
            cb,
            L.x + bx * 1.18, L.y0 + 0.015, L.z + bz * 1.18,
            L.x + bx * (w2 / 2 + 0.115), L.y0 + L.h * 0.72, L.z + bz * (d2 / 2 + 0.115),
          );
        }
      } else if (L.kind === 'wall') {
        if (st.k === 'panel') {
          const perTier = 2 * L.nCol;
          const tier = Math.floor(i / perTier), rem = i % perTier;
          const inner = rem >= L.nCol, col = rem % L.nCol;
          const pw = L.span / L.nCol - 0.008;
          const th = (L.h - 0.02 - (L.tiers - 1) * 0.008) / L.tiers;
          const y = 0.01 + tier * (th + 0.008) + th / 2;
          const a = at(L.span, L.nCol, col);
          line('form', a, inner ? 0.19 : -0.19, y, pw, th, 0.05);
          if (lod === 0) {
            for (const s of [-0.28, 0.28]) line('waler', a + s * pw, inner ? 0.230 : -0.230, y, 0.044, th - 0.06, 0.026);
          }
        } else if (st.k === 'waler') {
          const wy = wallWalerY(L, st, i);
          line('waler', 0, 0.276, wy, L.span - 0.04, 0.06, 0.058);
          if (lod === 0) {
            const ryIn = Math.atan2(L.nx2, L.nz2);
            const ryOut = ryIn + Math.PI;
            for (let ci = 0; ci < L.nCol; ci++) {
              const a = at(L.span, L.nCol, ci);
              put('tie', L.ax * a + L.nx2 * 0.318, wy, L.az * a + L.nz2 * 0.318, 1, 1, 1, ryIn);
              put('tie', L.ax * a - L.nx2 * 0.256, wy, L.az * a - L.nz2 * 0.256, 1, 1, 1, ryOut);
            }
          }
        } else {
          const a = at(L.span - 0.5, st.n, i);
          emitStrut(
            cb,
            L.x + L.ax * a + L.nx2 * 1.38, L.y0 + 0.015, L.z + L.az * a + L.nz2 * 1.38,
            L.x + L.ax * a + L.nx2 * 0.305, L.y0 + L.h * 0.70, L.z + L.az * a + L.nz2 * 0.305,
          );
        }
      } else if (L.kind === 'beam') {
        const top = L.h - 0.18;
        if (st.k === 'prop') {
          const ph = top - 0.575 - 0.005;
          if (ph > 0.3) {
            const a = at(L.span - 0.3, st.n, i);
            put('prop', L.ax * a, 0.005, L.az * a, 1, ph, 1);
          }
        } else if (st.k === 'soffit') {
          const sw = L.span / st.n - 0.008;
          line('form', at(L.span, st.n, i), 0, top - 0.55, sw, 0.04, 0.42);
        } else {
          const segCnt = st.n / 2, segIdx = Math.floor(i / 2), side = i % 2 === 0 ? -1 : 1;
          const sw = L.span / segCnt - 0.008;
          const a = at(L.span, segCnt, segIdx);
          // Starts 5 mm above soffit top (top - 0.53) and stops 4 cm below slab top (top - 0.04)
          line('form', a, side * 0.205, top - 0.2825, sw, 0.485, 0.05);
          // LOD0: vertical timber stiffener cleats on outer side face (0.231..0.249, stopping below slab deck at top - 0.07)
          if (lod === 0) {
            for (const s of [-0.28, 0.28]) line('waler', a + s * sw, side * 0.240, top - 0.295, 0.042, 0.43, 0.018);
          }
        }
      } else {
        // slab: vertical layers stacked with >= 2.5 mm clearances so zero faces are ever coplanar
        const bot = L.h - 0.20, holes = L.holes;
        if (st.k === 'prop') {
          const ph = bot - 0.165 - 0.005;
          if (ph > 0.3) {
            const { r, c } = gridRC(L.pnx, i);
            const px = at(L.clearW - 0.6, L.pnx, c), pz = at(L.clearD - 0.6, L.pnz, r);
            if (!(holes.length && pointInHoles(px, pz, holes, 0.16))) {
              put('prop', px, 0.005, pz, 1, ph, 1);
            }
          }
        } else if (st.k === 'bearer') {
          const bz = at(L.clearD - 0.6, L.pnz, i);
          const half = (L.clearW - 0.04) / 2;
          if (holes.length) {
            const cuts: [number, number][] = [];
            for (const h of holes) if (bz > h.z0 - 0.12 && bz < h.z1 + 0.12) cuts.push([h.x0 - 0.08, h.x1 + 0.08]);
            for (const [a, b2] of clipSegment1D(-half, half, cuts, 0.15)) {
              put('waler', (a + b2) / 2, bot - 0.135, bz, b2 - a, 0.055, 0.055);
            }
          } else {
            put('waler', 0, bot - 0.135, bz, L.clearW - 0.04, 0.055, 0.055);
          }
        } else if (st.k === 'joist') {
          if (lod < 2) {
            const jx = at(L.clearW - 0.3, st.n, i);
            const half = (L.clearD - 0.04) / 2;
            if (holes.length) {
              const cuts: [number, number][] = [];
              for (const h of holes) if (jx > h.x0 - 0.12 && jx < h.x1 + 0.12) cuts.push([h.z0 - 0.08, h.z1 + 0.08]);
              for (const [a, b2] of clipSegment1D(-half, half, cuts, 0.15)) {
                put('waler', jx, bot - 0.075, (a + b2) / 2, 0.045, 0.055, b2 - a);
              }
            } else {
              put('waler', jx, bot - 0.075, 0, 0.045, 0.055, L.clearD - 0.04);
            }
          }
        } else {
          const { r, c } = gridRC(L.dnx, i);
          const sw = L.clearW / L.dnx - 0.008, sd = L.clearD / L.dnz - 0.008;
          const dx = at(L.clearW, L.dnx, c), dz = at(L.clearD, L.dnz, r);
          if (holes.length) {
            const sheet: Rect = { x0: dx - sw / 2, z0: dz - sd / 2, x1: dx + sw / 2, z1: dz + sd / 2 };
            for (const s2 of subtractHoles(sheet, holes, 0.002, 0.05)) {
              put('deck', (s2.x0 + s2.x1) / 2, bot - 0.025, (s2.z0 + s2.z1) / 2, s2.x1 - s2.x0, 0.036, s2.z1 - s2.z0);
            }
            // emit perimeter timber curb forms around each opening once the last deck sheet is laid
            if (i === st.n - 1) {
              const ch = 0.195, cy = L.h - ch / 2 - 0.002, t = 0.04;
              for (const h of holes) {
                const hx = (h.x0 + h.x1) / 2, hz = (h.z0 + h.z1) / 2;
                const hw = Math.max(0.2, (h.x1 - h.x0) - 0.006), hd = Math.max(0.2, (h.z1 - h.z0) - 0.006);
                put('form', hx, cy, h.z0 + t / 2 + 0.003, hw, ch, t);
                put('form', hx, cy, h.z1 - t / 2 - 0.003, hw, ch, t);
                if (hd - 2 * t - 0.006 > 0.05) {
                  put('form', h.x0 + t / 2 + 0.003, cy, hz, t, ch, hd - 2 * t - 0.006);
                  put('form', h.x1 - t / 2 - 0.003, cy, hz, t, ch, hd - 2 * t - 0.006);
                }
              }
            }
          } else {
            put('deck', dx, bot - 0.025, dz, sw, 0.036, sd);
          }
        }
      }
    }
  }
}

export { RUNG, RUNG_MAX, REACH };
