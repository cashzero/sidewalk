// Building vertical circulation & interior architecture (docs/INTERIOR.md).
// Single source of truth shared by simulation (slab openings, core walls, RC stairs, permanent elevators,
// progressive MEP/finish worker cursors, stair walking) and rendering (BuildingView).
// Pure TypeScript, deterministic, zero Three.js imports.
import type { BuildingDef } from './layout.ts';
import { bRect } from './layout.ts';
import type { Rect } from '../core/math.ts';
import { clamp } from '../core/math.ts';

export type BuildingUsage = 'residential' | 'office' | 'mall' | 'clubhouse';
export type HoleKind = 'crane' | 'elevator' | 'stair' | 'atrium';
export type Side4 = 'n' | 's' | 'w' | 'e';

export interface SlabHole extends Rect {
  kind: HoleKind;
  /** True when a safety guardrail is drawn around this opening until enclosed / permanent rails installed. */
  guard?: boolean;
}

export interface StairSpec {
  bay: [number, number];
  /** Outer stairwell box in world XZ. */
  x0: number; z0: number; x1: number; z1: number;
  /** Primary run axis ('z' = flights run N-S; 'x' = flights run W-E). */
  axis: 'x' | 'z';
  /** Which end holds the floor-level landing ('high' = +axis end, 'low' = -axis end). */
  landEnd: 'low' | 'high';
  /** Depth of each landing along `axis` (m). */
  landD: number;
  /** Door opening side and world centre for entering the floor-level landing. */
  doorSide: Side4;
  doorX: number; doorZ: number; doorW: number;
  /** Lobby side point just outside the stairwell door (m). */
  outsideX: number; outsideZ: number;
  /** Permanent slab opening in upper slabs (leaves the floor-level landing solid). */
  hole: SlabHole;
}

export interface ElevSpec {
  idx: number;
  bay: [number, number];
  /** Outer shaft box (including 0.20 m RC walls) in world XZ. */
  x0: number; z0: number; x1: number; z1: number;
  /** Door face side and world centre of the landing doorway. */
  doorSide: Side4;
  doorX: number; doorZ: number; doorW: number;
  /** Outward unit vector from shaft into lobby. */
  dirX: number; dirZ: number;
  /** Standing point in lobby outside the elevator doors. */
  lobbyX: number; lobbyZ: number;
  /** Clear car dimensions (width along door, depth perpendicular to door). */
  carW: number; carD: number;
  /** Permanent slab opening (interior clear shaft). */
  hole: SlabHole;
}

export interface CoreWallSpec {
  id: number;
  bay: [number, number];
  /** Segment centre and length/thickness in world XZ. */
  x: number; z: number;
  /** 0 = runs along X (w = length, d = thick); 1 = runs along Z (w = thick, d = length). */
  ax: 0 | 1;
  len: number; thick: number;
  /** Optional doorway cut along the wall (offset from wall centre, width, height). */
  door?: { off: number; w: number; h: number; kind: 'elev' | 'stair' };
}

export interface AtriumSpec {
  /** Lowest floor slab level `lv` that has the atrium opening (e.g. 1 = 2F floor slab above 1F). */
  fromLv: number;
  holes: { bay: [number, number]; hole: SlabHole }[];
}

export interface PenthouseSpec {
  x0: number; z0: number; x1: number; z1: number;
  h: number;
  bays: [number, number][];
  doorSide: Side4;
  doorX: number; doorZ: number;
}

export interface EntranceSpec {
  side: Side4;
  /** Perimeter bay index (0..nx-1 for n/s, 0..nz-1 for w/e). */
  bayIdx: number;
  /** Axis matching Building.elems facade `ax` (0=-Z, 1=+Z, 2=-X, 3=+X). */
  ax: 0 | 1 | 2 | 3;
  x: number; z: number;
}

export interface CoreSpec {
  usage: BuildingUsage;
  coreBays: [number, number][];
  stair: StairSpec;
  elevators: ElevSpec[];
  riser: Rect & { bay: [number, number] };
  coreWalls: CoreWallSpec[];
  penthouse: PenthouseSpec;
  atrium: AtriumSpec | null;
  entrance: EntranceSpec;
}

// ------------------------------------------------------------------ 1D & 2D hole geometry helpers

/** Subtract sorted or unsorted 1D cut intervals from [lo, hi], returning solid segments >= minLen. */
export function clipSegment1D(lo: number, hi: number, cuts: [number, number][], minLen = 0.04): [number, number][] {
  let segs: [number, number][] = [[lo, hi]];
  for (const [c0, c1] of cuts) {
    const next: [number, number][] = [];
    for (const [a, b] of segs) {
      if (c1 <= a || c0 >= b) { next.push([a, b]); continue; }
      if (c0 > a + minLen) next.push([a, c0]);
      if (c1 < b - minLen) next.push([c1, b]);
    }
    segs = next;
  }
  return segs.filter(([a, b]) => b - a >= minLen);
}

/** True if world point (x, z) falls inside any hole expanded by `pad` (m). */
export function pointInHoles(x: number, z: number, holes: readonly Rect[], pad = 0): boolean {
  for (const h of holes) {
    if (x > h.x0 - pad && x < h.x1 + pad && z > h.z0 - pad && z < h.z1 + pad) return true;
  }
  return false;
}

/**
 * Exact non-overlapping rectilinear partition of `outer` minus `holes`.
 * Every internal cut edge is inset by `gap` (default 1.5 mm) so adjacent solid strips never share
 * a coplanar overlapping face (AGENTS.md rule 9 / coplanar.mjs).
 */
export function subtractHoles(outer: Rect, holes: readonly Rect[], gap = 0.0015, minSize = 0.03): Rect[] {
  const active = holes
    .map((h) => ({
      x0: Math.max(outer.x0, h.x0), z0: Math.max(outer.z0, h.z0),
      x1: Math.min(outer.x1, h.x1), z1: Math.min(outer.z1, h.z1),
    }))
    .filter((h) => h.x1 - h.x0 > 1e-4 && h.z1 - h.z0 > 1e-4);
  if (!active.length) return [{ ...outer }];
  const uniq = (vals: number[]) => {
    vals.sort((a, b) => a - b);
    const out: number[] = [];
    for (const v of vals) if (!out.length || v - out[out.length - 1] > 1e-4) out.push(v);
    return out;
  };
  const xs = uniq([outer.x0, outer.x1, ...active.flatMap((h) => [h.x0, h.x1])]);
  const zs = uniq([outer.z0, outer.z1, ...active.flatMap((h) => [h.z0, h.z1])]);
  const out: Rect[] = [];
  for (let kz = 0; kz < zs.length - 1; kz++) {
    const zb0 = zs[kz], zb1 = zs[kz + 1], zm = (zb0 + zb1) * 0.5;
    if (zb1 - zb0 < minSize) continue;
    // collect contiguous uncovered X runs across this Z band
    let runStart: number | null = null;
    const flush = (rx0: number, rx1: number) => {
      const x0 = rx0 > outer.x0 + 1e-4 ? rx0 + gap : rx0;
      const x1 = rx1 < outer.x1 - 1e-4 ? rx1 - gap : rx1;
      const z0 = zb0 > outer.z0 + 1e-4 ? zb0 + gap : zb0;
      const z1 = zb1 < outer.z1 - 1e-4 ? zb1 - gap : zb1;
      if (x1 - x0 >= minSize && z1 - z0 >= minSize) out.push({ x0, z0, x1, z1 });
    };
    for (let ix = 0; ix < xs.length - 1; ix++) {
      const xm = (xs[ix] + xs[ix + 1]) * 0.5;
      const covered = active.some((h) => xm > h.x0 && xm < h.x1 && zm > h.z0 && zm < h.z1);
      if (!covered) {
        if (runStart === null) runStart = xs[ix];
      } else if (runStart !== null) {
        flush(runStart, xs[ix]);
        runStart = null;
      }
    }
    if (runStart !== null) flush(runStart, xs[xs.length - 1]);
  }
  return out;
}

// ------------------------------------------------------------------ Core planning

export function usageOf(def: BuildingDef): BuildingUsage {
  if (def.facadeStyle === 'residential') return 'residential';
  if (def.facadeStyle === 'podium') return 'mall';
  return def.floors <= 2 ? 'clubhouse' : 'office';
}

const sideNormal = (s: Side4): [number, number] =>
  s === 'e' ? [1, 0] : s === 'w' ? [-1, 0] : s === 's' ? [0, 1] : [0, -1];

/** Build RC shear wall segments around stair and elevator shafts with doorways cut cleanly. */
function buildCoreWalls(stair: StairSpec, elevators: ElevSpec[]): CoreWallSpec[] {
  const walls: CoreWallSpec[] = [];
  const T = 0.18;
  const DH = 2.10;
  let wid = 0;
  const push = (bay: [number, number], x0: number, z0: number, x1: number, z1: number, door?: CoreWallSpec['door']) => {
    const dx = x1 - x0, dz = z1 - z0;
    const ax: 0 | 1 = dx >= dz ? 0 : 1;
    const len = ax === 0 ? dx : dz;
    if (len < 0.25) return;
    walls.push({ id: wid++, bay, x: (x0 + x1) * 0.5, z: (z0 + z1) * 0.5, ax, len, thick: T, door });
  };
  // Stairwell perimeter walls (inset T/2 from outer stair box; E/W walls stop short of N/S walls so corners never overlap)
  const st = stair;
  const stDoor = (side: Side4): CoreWallSpec['door'] | undefined => {
    if (st.doorSide !== side) return undefined;
    const along = side === 'n' || side === 's' ? st.doorX - (st.x0 + st.x1) * 0.5 : st.doorZ - (st.z0 + st.z1) * 0.5;
    return { off: along, w: st.doorW, h: DH, kind: 'stair' };
  };
  push(st.bay, st.x0, st.z0 + T / 2, st.x1, st.z0 + T / 2, stDoor('n'));
  push(st.bay, st.x0, st.z1 - T / 2, st.x1, st.z1 - T / 2, stDoor('s'));
  push(st.bay, st.x0 + T / 2, st.z0 + T + 0.005, st.x0 + T / 2, st.z1 - T - 0.005, stDoor('w'));
  push(st.bay, st.x1 - T / 2, st.z0 + T + 0.005, st.x1 - T / 2, st.z1 - T - 0.005, stDoor('e'));

  // Elevator shaft walls
  for (const el of elevators) {
    const elDoor = (side: Side4): CoreWallSpec['door'] | undefined => {
      if (el.doorSide !== side) return undefined;
      const along = side === 'n' || side === 's' ? el.doorX - (el.x0 + el.x1) * 0.5 : el.doorZ - (el.z0 + el.z1) * 0.5;
      return { off: along, w: el.doorW, h: DH, kind: 'elev' };
    };
    // Skip duplicate shared wall between twin shafts touching along Z
    const sharedN = elevators.some((o) => o.idx < el.idx && Math.abs(o.z1 - el.z0) < 0.05 && Math.abs(o.x0 - el.x0) < 0.05);
    if (!sharedN) push(el.bay, el.x0, el.z0 + T / 2, el.x1, el.z0 + T / 2, elDoor('n'));
    push(el.bay, el.x0, el.z1 - T / 2, el.x1, el.z1 - T / 2, elDoor('s'));
    const zIn0 = sharedN ? el.z0 + 0.005 : el.z0 + T + 0.005;
    push(el.bay, el.x0 + T / 2, zIn0, el.x0 + T / 2, el.z1 - T - 0.005, elDoor('w'));
    push(el.bay, el.x1 - T / 2, zIn0, el.x1 - T / 2, el.z1 - T - 0.005, elDoor('e'));
  }
  return walls;
}

/** Deterministic core plan for any BuildingDef (handles A, B, C, D and arbitrary custom rectangular grids). */
export function planBuildingCore(def: BuildingDef, plugBay?: [number, number] | null): CoreSpec {
  const xs: number[] = [def.x0];
  for (const w of def.bayX) xs.push(xs[xs.length - 1] + w);
  const zs: number[] = [def.z0];
  for (const d of def.bayZ) zs.push(zs[zs.length - 1] + d);
  const nx = def.bayX.length, nz = def.bayZ.length;
  const cs = def.id === 'A' ? 0.6 : 0.5;
  const clr = cs / 2 + 0.03; // clear of columns & grid beams
  const usage = usageOf(def);
  const bayRect = (ix: number, iz: number): Rect => ({ x0: xs[ix], z0: zs[iz], x1: xs[ix + 1], z1: zs[iz + 1] });
  const bayClear = (ix: number, iz: number): Rect => ({ x0: xs[ix] + clr, z0: zs[iz] + clr, x1: xs[ix + 1] - clr, z1: zs[iz + 1] - clr });
  const isBlocked = (ix: number, iz: number) => {
    if (plugBay && plugBay[0] === ix && plugBay[1] === iz) return true;
    const br = bayRect(ix, iz);
    if (Math.abs((br.x0 + br.x1) * 0.5 - def.staging.x) < (br.x1 - br.x0) * 0.55 && Math.abs((br.z0 + br.z1) * 0.5 - def.staging.z) < (br.z1 - br.z0) * 0.55) return true;
    return false;
  };
  const mkElev = (idx: number, bay: [number, number], x0: number, z0: number, x1: number, z1: number, doorSide: Side4, doorW: number): ElevSpec => {
    const [dirX, dirZ] = sideNormal(doorSide);
    const cx = (x0 + x1) * 0.5, cz = (z0 + z1) * 0.5;
    const doorX = doorSide === 'e' ? x1 : doorSide === 'w' ? x0 : cx;
    const doorZ = doorSide === 's' ? z1 : doorSide === 'n' ? z0 : cz;
    const T = 0.20;
    const alongX = doorSide === 'n' || doorSide === 's';
    const clearX = (x1 - x0) - 2 * T, clearZ = (z1 - z0) - 2 * T;
    return {
      idx, bay, x0, z0, x1, z1, doorSide, doorX, doorZ, doorW, dirX, dirZ,
      lobbyX: doorX + dirX * 0.85, lobbyZ: doorZ + dirZ * 0.85,
      carW: Math.max(1.1, (alongX ? clearX : clearZ) - 0.16),
      carD: Math.max(1.1, (alongX ? clearZ : clearX) - 0.16),
      hole: { x0: x0 + T, z0: z0 + T, x1: x1 - T, z1: z1 - T, kind: 'elevator', guard: true },
    };
  };

  // --- Building A (and generic large residential/tower with interior bay >= 5.5 m)
  if (def.id === 'A' || (usage === 'residential' && nx >= 4 && nz >= 3 && def.bayX[1] >= 5.5 && def.bayZ[1] >= 5.5)) {
    const ix = 1, iz = 1;
    const c = bayClear(ix, iz);
    const stair: StairSpec = {
      bay: [ix, iz],
      x0: c.x0, z0: c.z0, x1: c.x0 + 2.60, z1: c.z1,
      axis: 'z', landEnd: 'high', landD: 1.28,
      doorSide: 'e', doorX: c.x0 + 2.60, doorZ: c.z1 - 0.62, doorW: 0.95,
      outsideX: c.x0 + 3.25, outsideZ: c.z1 - 0.62,
      hole: { x0: c.x0 + 0.18, z0: c.z0 + 0.18, x1: c.x0 + 2.42, z1: c.z1 - 1.28, kind: 'stair', guard: true },
    };
    const ex0 = c.x0 + 2.82, ex1 = c.x1;
    const eMid = c.z0 + 2.10;
    const eEnd = c.z0 + 4.20;
    const elevators = [
      mkElev(0, [ix, iz], ex0, c.z0, ex1, eMid, 'e', 1.00),
      mkElev(1, [ix, iz], ex0, eMid, ex1, eEnd, 'e', 1.00),
    ];
    // Riser tucked in NW corner of (2,1) right against the core wall
    const c2 = bayClear(2, 1);
    const riser = { bay: [2, 1] as [number, number], x0: c2.x0 + 0.04, z0: c2.z0 + 0.04, x1: c2.x0 + 1.04, z1: c2.z0 + 0.80 };
    const coreWalls = buildCoreWalls(stair, elevators);
    const br = bayRect(ix, iz);
    const penthouse: PenthouseSpec = {
      x0: br.x0, z0: br.z0, x1: br.x1, z1: br.z1, h: 3.4, bays: [[ix, iz]],
      doorSide: 'e', doorX: br.x1, doorZ: c.z1 - 0.62,
    };
    const entrance: EntranceSpec = { side: 'e', bayIdx: 1, ax: 3, x: xs[nx], z: (zs[1] + zs[2]) * 0.5 };
    return { usage, coreBays: [[ix, iz]], stair, elevators, riser, coreWalls, penthouse, atrium: null, entrance };
  }

  // --- Building C (and generic mall with compact bays <= 5.5 m)
  if (def.id === 'C' || (usage === 'mall' && nx >= 4 && nz >= 3)) {
    const sx = nx - 1, sz = 0, ex = nx - 1, ez = 1;
    const cs0 = bayClear(sx, sz);
    const ce0 = bayClear(ex, ez);
    const stair: StairSpec = {
      bay: [sx, sz],
      x0: cs0.x0, z0: cs0.z0, x1: cs0.x1, z1: cs0.z0 + 2.32,
      axis: 'x', landEnd: 'low', landD: 1.06,
      doorSide: 'w', doorX: cs0.x0, doorZ: cs0.z0 + 1.16, doorW: 0.95,
      outsideX: cs0.x0 - 0.70, outsideZ: cs0.z0 + 1.16,
      hole: { x0: cs0.x0 + 1.06, z0: cs0.z0 + 0.18, x1: cs0.x1 - 0.18, z1: cs0.z0 + 2.14, kind: 'stair', guard: true },
    };
    const emZ = (ce0.z0 + ce0.z1) * 0.5;
    const elevators = [
      mkElev(0, [ex, ez], ce0.x0, ce0.z0, ce0.x0 + 2.24, emZ, 'w', 0.92),
      mkElev(1, [ex, ez], ce0.x0, emZ, ce0.x0 + 2.24, ce0.z1, 'w', 0.92),
    ];
    const riser = { bay: [ex, ez] as [number, number], x0: ce0.x1 - 1.10, z0: ce0.z0 + 0.08, x1: ce0.x1 - 0.08, z1: ce0.z0 + 1.08 };
    const coreWalls = buildCoreWalls(stair, elevators);
    const r0 = bayRect(sx, sz), r1 = bayRect(ex, ez);
    const penthouse: PenthouseSpec = {
      x0: Math.min(r0.x0, r1.x0), z0: Math.min(r0.z0, r1.z0), x1: Math.max(r0.x1, r1.x1), z1: Math.max(r0.z1, r1.z1),
      h: 3.4, bays: [[sx, sz], [ex, ez]],
      doorSide: 'w', doorX: r0.x0, doorZ: cs0.z0 + 1.16,
    };
    // Central mall atrium openings on 2F..top floor slabs (lv = 1..top-1) in bays (1,1) and (2,1)
    const atriumHoles: { bay: [number, number]; hole: SlabHole }[] = [];
    for (const ax of [1, 2]) {
      const ca = bayClear(ax, 1);
      atriumHoles.push({
        bay: [ax, 1],
        hole: { x0: ca.x0 + 0.65, z0: ca.z0 + 0.72, x1: ca.x1 - 0.65, z1: ca.z1 - 0.72, kind: 'atrium', guard: true },
      });
    }
    const atrium: AtriumSpec | null = def.floors >= 2 ? { fromLv: 1, holes: atriumHoles } : null;
    const entrance: EntranceSpec = { side: 'w', bayIdx: 1, ax: 2, x: xs[0], z: (zs[1] + zs[2]) * 0.5 };
    return { usage, coreBays: [[sx, sz], [ex, ez]], stair, elevators, riser, coreWalls, penthouse, atrium, entrance };
  }

  // --- Building B (3x2 office, 6x6 m bays) & general single-bay core fallback
  let cIx = Math.floor(nx / 2), cIz = 0;
  if (def.id === 'D') { cIx = 0; cIz = 0; }
  else if (isBlocked(cIx, cIz)) {
    outer: for (let iz = 0; iz < nz; iz++) for (let ix = 0; ix < nx; ix++) {
      if (!isBlocked(ix, iz)) { cIx = ix; cIz = iz; break outer; }
    }
  }
  const c = bayClear(cIx, cIz);
  const cw = c.x1 - c.x0, cd = c.z1 - c.z0;
  if (cw >= 5.1 && cd >= 5.1) {
    // Spacious 6x6 bay (Building B): stair on west half (N-S), elevator on east-north opening south
    const stair: StairSpec = {
      bay: [cIx, cIz],
      x0: c.x0, z0: c.z0, x1: c.x0 + 2.48, z1: c.z1,
      axis: 'z', landEnd: 'high', landD: 1.28,
      doorSide: 's', doorX: c.x0 + 1.24, doorZ: c.z1, doorW: 0.95,
      outsideX: c.x0 + 1.24, outsideZ: c.z1 + 0.75,
      hole: { x0: c.x0 + 0.18, z0: c.z0 + 0.18, x1: c.x0 + 2.30, z1: c.z1 - 1.28, kind: 'stair', guard: true },
    };
    const elevators = [
      mkElev(0, [cIx, cIz], c.x0 + 2.74, c.z0, c.x1 - 0.10, c.z0 + 2.36, 's', 0.90),
    ];
    const riser = { bay: [cIx, cIz] as [number, number], x0: c.x1 - 0.90, z0: c.z0 + 2.65, x1: c.x1 - 0.08, z1: c.z0 + 3.65 };
    const coreWalls = buildCoreWalls(stair, elevators);
    const br = bayRect(cIx, cIz);
    const penthouse: PenthouseSpec = {
      x0: br.x0, z0: br.z0, x1: br.x1, z1: br.z1, h: 3.4, bays: [[cIx, cIz]],
      doorSide: 's', doorX: c.x0 + 1.24, doorZ: br.z1,
    };
    const entSide: Side4 = def.access.side === 'w' ? 'w' : 'e';
    const entrance: EntranceSpec = {
      side: entSide, bayIdx: 0, ax: entSide === 'w' ? 2 : 3,
      x: entSide === 'w' ? xs[0] : xs[nx], z: (zs[0] + zs[1]) * 0.5,
    };
    return { usage, coreBays: [[cIx, cIz]], stair, elevators, riser, coreWalls, penthouse, atrium: null, entrance };
  }

  // Compact 5x5 bay (Building D & small buildings): stair on north half (W-E), accessible lift on south-west opening east
  const stair: StairSpec = {
    bay: [cIx, cIz],
    x0: c.x0, z0: c.z0, x1: c.x1, z1: c.z0 + 2.24,
    axis: 'x', landEnd: 'high', landD: 1.06,
    doorSide: 'e', doorX: c.x1, doorZ: c.z0 + 1.12, doorW: 0.92,
    outsideX: c.x1 + 0.72, outsideZ: c.z0 + 1.12,
    hole: { x0: c.x0 + 0.18, z0: c.z0 + 0.18, x1: c.x1 - 1.06, z1: c.z0 + 2.06, kind: 'stair', guard: true },
  };
  const elevators = def.floors >= 2 || def.basements > 0
    ? [mkElev(0, [cIx, cIz], c.x0, c.z0 + 2.38, c.x0 + 2.08, c.z1, 'e', 0.88)]
    : [];
  const riser = { bay: [cIx, cIz] as [number, number], x0: c.x1 - 0.82, z0: c.z1 - 0.82, x1: c.x1 - 0.06, z1: c.z1 - 0.06 };
  const coreWalls = buildCoreWalls(stair, elevators);
  const br = bayRect(cIx, cIz);
  const penthouse: PenthouseSpec = {
    x0: br.x0, z0: br.z0, x1: br.x1, z1: br.z1, h: 3.4, bays: [[cIx, cIz]],
    doorSide: 'e', doorX: br.x1, doorZ: c.z0 + 1.12,
  };
  const entrance: EntranceSpec = { side: 'e', bayIdx: 0, ax: 3, x: xs[nx], z: (zs[0] + zs[1]) * 0.5 };
  return { usage, coreBays: [[cIx, cIz]], stair, elevators, riser, coreWalls, penthouse, atrium: null, entrance };
}

// ------------------------------------------------------------------ RC Stair geometry & walking path

export interface StairBox { x: number; y: number; z: number; sx: number; sy: number; sz: number; isRail?: boolean }

/**
 * Exact 3D boxes of one storey of double-flight RC stairs from `y0` (level `lv - 1`) to `y1` (level `lv`).
 * `fill` in [0, 1] grows the concrete progressively bottom-up; `lod = 2` simplifies steps into two smooth ramps.
 */
export function stairBoxes(st: StairSpec, y0: number, y1: number, fill = 1, lod: 0 | 1 | 2 = 1): StairBox[] {
  const out: StairBox[] = [];
  const H = y1 - y0;
  if (H <= 0.2 || fill <= 0.01) return out;
  const T = 0.20; // inside wall clearance
  const ix0 = st.x0 + T, ix1 = st.x1 - T, iz0 = st.z0 + T, iz1 = st.z1 - T;
  const alongZ = st.axis === 'z';
  const a0 = alongZ ? iz0 : ix0, a1 = alongZ ? iz1 : ix1;
  const b0 = alongZ ? ix0 : iz0, b1 = alongZ ? ix1 : iz1;
  const bW = b1 - b0, gap = 0.12, fW = (bW - gap) * 0.5;
  const f1B = b0 + fW * 0.5, f2B = b1 - fW * 0.5;
  const landD = Math.min(st.landD - T, (a1 - a0) * 0.30);
  // Floor-level landing is at `landEnd`; half-landing is at the opposite end
  const highLand = st.landEnd === 'high';
  const halfA0 = highLand ? a0 : a1 - landD;
  const halfA1 = highLand ? a0 + landD : a1;
  const runA0 = highLand ? halfA1 + 0.004 : a0 + landD + 0.004;
  const runA1 = highLand ? a1 - landD - 0.004 : halfA0 - 0.004;
  const runLen = Math.max(0.6, runA1 - runA0);
  // Flight 1 goes from floor-landing end toward half-landing; Flight 2 returns from half-landing to upper floor landing
  const f1Start = highLand ? runA1 : runA0, f1End = highLand ? runA0 : runA1;
  const f2Start = f1End, f2End = f1Start;

  const pushAB = (ac: number, bc: number, yc: number, sa: number, sb: number, sy: number, isRail = false) => {
    out.push(alongZ ? { x: bc, y: yc, z: ac, sx: sb, sy, sz: sa, isRail } : { x: ac, y: yc, z: bc, sx: sa, sy, sz: sb, isRail });
  };

  const nHalf = H > 3.8 ? 11 : 10;
  const totalSteps = nHalf * 2;
  const visibleSteps = Math.max(1, Math.ceil(fill * (totalSteps + 1)));
  const rH = H / totalSteps;
  const stepD = runLen / nHalf;

  // Flight 1 (lower half: steps 0..nHalf-1)
  const n1 = Math.min(nHalf, visibleSteps);
  if (lod === 2) {
    for (let k = 0; k < Math.ceil(n1 / 2); k++) {
      const s0 = k * 2, s1 = Math.min(n1, s0 + 2);
      const frac = ((s0 + s1) * 0.5) / nHalf;
      const ac = f1Start + (f1End - f1Start) * frac;
      const hStep = rH * s1;
      pushAB(ac, f1B, y0 + hStep - rH * 0.75, stepD * (s1 - s0) - 0.006, fW - 0.008, Math.min(hStep, rH * 1.5));
    }
  } else {
    for (let k = 0; k < n1; k++) {
      const ac = f1Start + (f1End - f1Start) * ((k + 0.5) / nHalf);
      const topY = y0 + (k + 1) * rH;
      const thick = Math.min(topY - y0 - 0.004, rH + 0.16);
      pushAB(ac, f1B, topY - thick * 0.5, stepD - 0.005, fW - 0.008, thick);
    }
  }
  // Half-landing at y0 + H/2
  if (visibleSteps > nHalf) {
    const midY = y0 + H * 0.5;
    pushAB((halfA0 + halfA1) * 0.5, (b0 + b1) * 0.5, midY - 0.09, halfA1 - halfA0 - 0.006, bW - 0.008, 0.18);
  }
  // Flight 2 (upper half: steps 0..nHalf-1)
  const n2 = Math.max(0, Math.min(nHalf, visibleSteps - nHalf - 1));
  if (lod === 2) {
    for (let k = 0; k < Math.ceil(n2 / 2); k++) {
      const s0 = k * 2, s1 = Math.min(n2, s0 + 2);
      const frac = ((s0 + s1) * 0.5) / nHalf;
      const ac = f2Start + (f2End - f2Start) * frac;
      const topY = y0 + H * 0.5 + rH * s1;
      pushAB(ac, f2B, topY - rH * 0.75, stepD * (s1 - s0) - 0.006, fW - 0.008, rH * 1.5);
    }
  } else {
    for (let k = 0; k < n2; k++) {
      const ac = f2Start + (f2End - f2Start) * ((k + 0.5) / nHalf);
      const topY = y0 + H * 0.5 + (k + 1) * rH;
      const thick = rH + 0.16;
      pushAB(ac, f2B, topY - thick * 0.5, stepD - 0.005, fW - 0.008, thick);
    }
  }
  return out;
}

/** 3D continuous walking waypoints for one storey climb (up: dir=+1 from y0 to y1; down: dir=-1 from y1 to y0). */
export function stairFlightWaypoints(st: StairSpec, y0: number, y1: number, up: boolean): { x: number; y: number; z: number }[] {
  const T = 0.20;
  const ix0 = st.x0 + T, ix1 = st.x1 - T, iz0 = st.z0 + T, iz1 = st.z1 - T;
  const alongZ = st.axis === 'z';
  const a0 = alongZ ? iz0 : ix0, a1 = alongZ ? iz1 : ix1;
  const b0 = alongZ ? ix0 : iz0, b1 = alongZ ? ix1 : iz1;
  const bW = b1 - b0, gap = 0.12, fW = (bW - gap) * 0.5;
  const f1B = b0 + fW * 0.5, f2B = b1 - fW * 0.5;
  const landD = Math.min(st.landD - T, (a1 - a0) * 0.30);
  const highLand = st.landEnd === 'high';
  const floorA = highLand ? a1 - landD * 0.5 : a0 + landD * 0.5;
  const halfA = highLand ? a0 + landD * 0.5 : a1 - landD * 0.5;
  const runNear = highLand ? a1 - landD : a0 + landD;
  const runFar = highLand ? a0 + landD : a1 - landD;
  const pt = (a: number, b: number, y: number) => (alongZ ? { x: b, y, z: a } : { x: a, y, z: b });
  const midY = (y0 + y1) * 0.5;
  const pts = [
    pt(floorA, f1B, y0),
    pt(runNear, f1B, y0),
    pt(runFar, f1B, midY),
    pt(halfA, f1B, midY),
    pt(halfA, f2B, midY),
    pt(runFar, f2B, midY),
    pt(runNear, f2B, y1),
    pt(floorA, f2B, y1),
  ];
  return up ? pts : pts.reverse();
}

// ------------------------------------------------------------------ Interior pieces (MEP & Finish)

export type IntBucket = 'matte' | 'metal' | 'light' | 'glass';
export type IntMount = 'floor' | 'wall' | 'ceiling';

export interface IntBox {
  b: IntBucket;
  m: IntMount;
  /** Maximum LOD level at which this box is drawn (2 = always, 1 = LOD0/1, 0 = LOD0 only). */
  lod: 0 | 1 | 2;
  x: number; y: number; z: number;
  sx: number; sy: number; sz: number;
  ry?: number;
  c: number;
  /** Worker position & pose while installing this piece. */
  wx: number; wz: number; wyaw: number; anim: string;
}

const IC = {
  wall: 0xf0ede6,
  wallCap: 0x3b4048,
  tileLobby: 0xe0d9cc,
  wood: 0xc9a87c,
  carpet: 0x8a97a6,
  bathTile: 0xd0d5d8,
  epoxyB1: 0x626970,
  parkingLine: 0xf0eee8,
  doorFrame: 0x5c4a3a,
  doorLeaf: 0x9b7653,
  fireDoor: 0x7a828a,
  counter: 0x735b46,
  counterTop: 0xeae5dc,
  cabinet: 0xdcd7ce,
  desk: 0xcab394,
  deskScreen: 0x5f7489,
  shopIsland: 0x867262,
  glassTint: 0x8db3c9,
  pipeAir: 0xb6bcc2,
  pipeFire: 0xc93b2e,
  pipeWater: 0x3278b8,
  pipeDrain: 0x535a62,
  tray: 0x6c737c,
  panel: 0x5b646e,
  plant: 0x456b7a,
  steel: 0xbec5cc,
  exitGreen: 0x44e07a,
  warmLight: 0xfff0d4,
  baseboard: 0x6e6256,
  hazardY: 0xe6b422,
} as const;

export interface FloorGeomContext {
  def: BuildingDef;
  core: CoreSpec;
  xs: number[];
  zs: number[];
  nx: number;
  nz: number;
  colSize: number;
  base: number;
  top: number;
  levelY(k: number): number;
  storeyH(k: number): number;
}

/**
 * Emit all MEP pieces owned by fit bay `(ix, iz)` on storey `lv` (standing on `lv - 1`).
 * Primary visible work is grounded / wall-mounted (`floor` / `wall`) so cutaway views show clean,
 * realistic MEP installation with zero floating ceiling clutter (docs/INTERIOR.md §4.3, D5).
 */
export function floorMepPieces(ctx: FloorGeomContext, lv: number, ix: number, iz: number): readonly IntBox[] { return bayPieces(ctx, 0, lv, ix, iz); }
function mepPieces(ctx: FloorGeomContext, lv: number, ix: number, iz: number): IntBox[] {
  const out: IntBox[] = [];
  const y0 = ctx.levelY(lv - 1), h = ctx.storeyH(lv);
  const bx0 = ctx.xs[ix], bx1 = ctx.xs[ix + 1], bz0 = ctx.zs[iz], bz1 = ctx.zs[iz + 1];
  const cx = (bx0 + bx1) * 0.5, cz = (bz0 + bz1) * 0.5;
  const cs = ctx.colSize, clr = cs / 2 + 0.05;
  const x0 = bx0 + clr, x1 = bx1 - clr, z0 = bz0 + clr, z1 = bz1 - clr;
  const core = ctx.core;
  const isB1 = lv <= 0;
  const isCore = core.coreBays.some(([a, b]) => a === ix && b === iz);
  const hasAtrium = !!core.atrium && lv - 1 >= core.atrium.fromLv && core.atrium.holes.some((ah) => ah.bay[0] === ix && ah.bay[1] === iz);

  const add = (
    b: IntBucket, m: IntMount, lod: 0 | 1 | 2,
    x: number, y: number, z: number, sx: number, sy: number, sz: number, c: number,
    wx: number, wz: number, anim = 'drill', ry = 0,
  ) => {
    out.push({ b, m, lod, x, y, z, sx, sy, sz, ry, c, wx: clamp(wx, x0 + 0.3, x1 - 0.3), wz: clamp(wz, z0 + 0.3, z1 - 0.3), wyaw: Math.atan2(x - wx, z - wz), anim });
  };

  // 1. Main MEP Riser Shaft: 4 colored vertical risers (air, fire, water, drain)
  if (core.riser.bay[0] === ix && core.riser.bay[1] === iz) {
    const r = core.riser;
    const rx = (r.x0 + r.x1) * 0.5, rz = (r.z0 + r.z1) * 0.5;
    const rh = h - 0.24;
    const ry = y0 + 0.03 + rh * 0.5;
    const wx = rx + (rx > cx ? -0.75 : 0.75), wz = rz + (rz > cz ? -0.75 : 0.75);
    add('metal', 'floor', 2, r.x0 + 0.20, ry, r.z0 + 0.20, 0.22, rh, 0.20, IC.pipeAir, wx, wz, 'install');
    add('metal', 'floor', 1, r.x1 - 0.16, ry, r.z0 + 0.18, 0.10, rh, 0.10, IC.pipeFire, wx, wz, 'install');
    add('metal', 'floor', 1, r.x0 + 0.18, ry, r.z1 - 0.16, 0.09, rh, 0.09, IC.pipeWater, wx, wz, 'install');
    add('metal', 'floor', 1, r.x1 - 0.18, ry, r.z1 - 0.18, 0.12, rh, 0.12, IC.pipeDrain, wx, wz, 'install');
    // Riser enclosure cabinet front panel (low-height inspection door trim)
    add('matte', 'wall', 1, rx, y0 + 1.15, rz > cz ? r.z0 - 0.02 : r.z1 + 0.02, Math.max(0.4, r.x1 - r.x0 - 0.1), 1.9, 0.04, IC.panel, wx, wz, 'drill');
  }

  // 2. Core lobby: fire hose cabinet, electrical distribution box, green exit sign above stair door
  if (isCore) {
    const st = core.stair;
    if (st.bay[0] === ix && st.bay[1] === iz) {
      const [nx2, nz2] = sideNormal(st.doorSide);
      // Green emergency exit sign mounted just above the stairwell fire door
      add('light', 'wall', 1, st.doorX + nx2 * 0.03, y0 + 2.22, st.doorZ + nz2 * 0.03,
        st.doorSide === 'n' || st.doorSide === 's' ? 0.36 : 0.05, 0.15,
        st.doorSide === 'n' || st.doorSide === 's' ? 0.05 : 0.36,
        IC.exitGreen, st.outsideX, st.outsideZ, 'install');
      // Wall-mounted fire hose cabinet beside the stair door
      const tx = -nz2, tz = nx2;
      const fx = st.doorX + nx2 * 0.09 + tx * 0.72, fz = st.doorZ + nz2 * 0.09 + tz * 0.72;
      if (fx > x0 && fx < x1 && fz > z0 && fz < z1) {
        add('metal', 'wall', 1, fx, y0 + 1.25, fz,
          st.doorSide === 'n' || st.doorSide === 's' ? 0.48 : 0.14, 0.72,
          st.doorSide === 'n' || st.doorSide === 's' ? 0.14 : 0.48,
          IC.pipeFire, st.outsideX, st.outsideZ, 'drill');
      }
    }
    return out;
  }

  // 3. B1 Basement plant room (C棟 NW bays) & basement wall-mounted services
  if (isB1) {
    if (ix === 0 && iz === 0) {
      // Main switchgear & HVAC chiller plant on concrete housekeeping pads
      add('matte', 'floor', 1, cx - 0.9, y0 + 0.07, cz - 0.7, 1.5, 0.09, 1.1, IC.wallCap, cx, cz + 0.6, 'install');
      add('metal', 'floor', 2, cx - 0.9, y0 + 0.78, cz - 0.7, 1.35, 1.30, 0.95, IC.plant, cx, cz + 0.6, 'install');
      add('metal', 'floor', 1, cx + 0.9, y0 + 0.95, cz - 0.85, 1.20, 1.82, 0.42, IC.panel, cx + 0.6, cz + 0.4, 'drill');
      add('metal', 'wall', 0, cx, y0 + 1.55, z0 + 0.12, x1 - x0 - 0.5, 0.14, 0.14, IC.pipeWater, cx, z0 + 0.8, 'drill');
    } else if (ix === 1 && iz === 0) {
      // Fire pump skid + red header manifold
      add('metal', 'floor', 2, cx, y0 + 0.62, cz - 0.6, 1.55, 1.12, 0.75, IC.pipeFire, cx, cz + 0.5, 'install');
      add('metal', 'wall', 1, cx, y0 + 1.45, z0 + 0.14, x1 - x0 - 0.4, 0.12, 0.12, IC.pipeFire, cx, z0 + 0.8, 'drill');
    } else {
      // Parking bay: wall-mounted fire pipe / cable tray along perimeter wall (never floating in center)
      const nearNorth = iz === 0, nearSouth = iz === ctx.nz - 1;
      const wallZ = nearNorth ? z0 + 0.10 : nearSouth ? z1 - 0.10 : z0 + 0.10;
      add('metal', 'wall', 1, cx, y0 + 2.05, wallZ, x1 - x0 - 0.4, 0.08, 0.10, IC.tray, cx, cz, 'drill');
      add('metal', 'wall', 0, cx, y0 + 2.20, wallZ, x1 - x0 - 0.4, 0.07, 0.08, IC.pipeFire, cx, cz, 'drill');
      add('light', 'wall', 1, cx, y0 + 2.34, wallZ, 0.95, 0.07, 0.08, IC.warmLight, cx, cz, 'install');
    }
    return out;
  }

  // 4. Atrium bay: skip ceiling clutter, put wall/perimeter sconce only if needed
  if (hasAtrium) {
    add('light', 'wall', 1, cx, y0 + 1.85, z0 + 0.08, 0.45, 0.12, 0.07, IC.warmLight, cx, z0 + 0.65, 'install');
    return out;
  }

  // 5. Standard above-ground bay: wall-mounted sub-panel, wall cable tray / conduit along corridor/perimeter wall, wall sconce
  const onNorth = iz === 0, onSouth = iz === ctx.nz - 1, onWest = ix === 0, onEast = ix === ctx.nx - 1;
  // Mount along an actual wall face (perimeter or inner corridor edge), never floating in bay center
  const useXWall = onNorth || onSouth;
  const wz = onNorth ? z0 + 0.08 : onSouth ? z1 - 0.08 : cz;
  const wx = !useXWall ? (onWest ? x0 + 0.08 : onEast ? x1 - 0.08 : x0 + 0.08) : cx;
  const standX = !useXWall ? (wx < cx ? wx + 0.72 : wx - 0.72) : cx;
  const standZ = useXWall ? (wz < cz ? wz + 0.72 : wz - 0.72) : cz;

  // Electrical sub-panel / switch box on wall
  add('metal', 'wall', 1,
    useXWall ? cx - 0.85 : wx, y0 + 1.38, useXWall ? wz : cz - 0.65,
    useXWall ? 0.42 : 0.11, 0.56, useXWall ? 0.11 : 0.42,
    IC.panel, standX, standZ, 'drill');
  // Wall-mounted horizontal cable tray + fire branch conduit at y = 2.08..2.20 m
  const span = Math.max(1.2, (useXWall ? x1 - x0 : z1 - z0) - 0.6);
  add('metal', 'wall', 0,
    useXWall ? cx : wx, y0 + 2.08, useXWall ? wz : cz,
    useXWall ? span : 0.08, 0.07, useXWall ? 0.08 : span,
    IC.tray, standX, standZ, 'drill');
  add('metal', 'wall', 0,
    useXWall ? cx : wx, y0 + 2.20, useXWall ? wz : cz,
    useXWall ? span : 0.06, 0.06, useXWall ? 0.06 : span,
    IC.pipeFire, standX, standZ, 'drill');
  // Sleek wall sconce (grounded on wall, warm glow at night)
  add('light', 'wall', 1,
    useXWall ? cx + 0.55 : wx, y0 + 2.16, useXWall ? wz : cz + 0.55,
    useXWall ? 0.46 : 0.06, 0.10, useXWall ? 0.06 : 0.46,
    IC.warmLight, standX, standZ, 'install');

  return out;
}

/**
 * A bay's MEP (`which` 0) or finish (1) pieces, worked out once: they follow from the building's fixed geometry alone
 * (its bays, storey heights, column size and core), and a worker at work in the bay asks for them every step, the
 * view every time it rebuilds. Kept by building and its core (the core is planned again once the tower crane's bay is
 * known, Building.core); not saved — worked out again when first asked for after a load. Not to be written to.
 */
const BAY_PIECES = new WeakMap<FloorGeomContext, { core: CoreSpec; m: Map<number, readonly IntBox[]> }>();
function bayPieces(ctx: FloorGeomContext, which: 0 | 1, lv: number, ix: number, iz: number): readonly IntBox[] {
  let c = BAY_PIECES.get(ctx);
  if (!c || c.core !== ctx.core) { c = { core: ctx.core, m: new Map() }; BAY_PIECES.set(ctx, c); }
  // (storeys from −8 up, bays under 64 each way)
  const k = (((lv + 8) * 64 + ix) * 64 + iz) * 2 + which;
  let p = c.m.get(k);
  if (!p) { p = which ? finishPieces(ctx, lv, ix, iz) : mepPieces(ctx, lv, ix, iz); c.m.set(k, p); }
  return p;
}

/**
 * Emit all architectural interior finish pieces owned by fit bay `(ix, iz)` on storey `lv`.
 * Produces coherent, building-type-specific floor finishes, beam-aligned partition walls with doorways
 * & ajar doors, stair/atrium handrails, and built-in fixtures (zero floating L-slabs!).
 */
export function floorFinishPieces(ctx: FloorGeomContext, lv: number, ix: number, iz: number): readonly IntBox[] { return bayPieces(ctx, 1, lv, ix, iz); }
function finishPieces(ctx: FloorGeomContext, lv: number, ix: number, iz: number): IntBox[] {
  const out: IntBox[] = [];
  const y0 = ctx.levelY(lv - 1), h = ctx.storeyH(lv);
  const bx0 = ctx.xs[ix], bx1 = ctx.xs[ix + 1], bz0 = ctx.zs[iz], bz1 = ctx.zs[iz + 1];
  const cx = (bx0 + bx1) * 0.5, cz = (bz0 + bz1) * 0.5;
  const cs = ctx.colSize, clr = cs / 2 + 0.03;
  const x0 = bx0 + clr, x1 = bx1 - clr, z0 = bz0 + clr, z1 = bz1 - clr;
  const wTop = h - 0.70; // cleanly below beam soffit (h - 0.68): never intersects beams, looks crisp in cutaway
  const wallH = Math.max(1.8, Math.min(2.45, wTop - 0.026));
  const wallYc = y0 + 0.026 + wallH * 0.5;
  const capY = y0 + 0.026 + wallH + 0.012;
  const core = ctx.core;
  const isB1 = lv <= 0;
  const is1F = lv === 1;
  const isCore = core.coreBays.some(([a, b]) => a === ix && b === iz);
  const atriumEntry = core.atrium && lv - 1 >= core.atrium.fromLv
    ? core.atrium.holes.find((ah) => ah.bay[0] === ix && ah.bay[1] === iz)
    : undefined;

  const add = (
    b: IntBucket, m: IntMount, lod: 0 | 1 | 2,
    x: number, y: number, z: number, sx: number, sy: number, sz: number, c: number,
    wx: number, wz: number, anim = 'trowel', ry = 0,
  ) => {
    if (sx <= 0.01 || sy <= 0.01 || sz <= 0.01) return;
    out.push({ b, m, lod, x, y, z, sx, sy, sz, ry, c, wx: clamp(wx, x0 + 0.3, x1 - 0.3), wz: clamp(wz, z0 + 0.3, z1 - 0.3), wyaw: Math.atan2(x - wx, z - wz), anim });
  };

  /** Add a 2 cm thick floor finish tile sitting 5 mm above the structural slab (zero z-fighting). */
  const floorTile = (fx0: number, fz0: number, fx1: number, fz1: number, c: number) => {
    const pad = 0.012;
    const rx0 = fx0 + pad, rz0 = fz0 + pad, rx1 = fx1 - pad, rz1 = fz1 - pad;
    if (rx1 - rx0 < 0.25 || rz1 - rz0 < 0.25) return;
    add('matte', 'floor', 2, (rx0 + rx1) * 0.5, y0 + 0.015, (rz0 + rz1) * 0.5, rx1 - rx0, 0.020, rz1 - rz0, c, (rx0 + rx1) * 0.5, (rz0 + rz1) * 0.5, 'trowel');
  };

  /** Add a partition wall along X or Z with optional doorway (frame + ajar leaf + section cut cap). */
  const partWall = (
    ax: 0 | 1, posFixed: number, a0: number, a1: number,
    door?: { at: number; w: number; glass?: boolean },
    isGlass = false,
  ) => {
    const T = isGlass ? 0.06 : 0.12;
    const cuts: [number, number][] = door ? [[door.at - door.w * 0.5, door.at + door.w * 0.5]] : [];
    const segs = clipSegment1D(a0, a1, cuts, 0.08);
    for (const [s0, s1] of segs) {
      const sc = (s0 + s1) * 0.5, sl = s1 - s0;
      const px = ax === 0 ? sc : posFixed, pz = ax === 0 ? posFixed : sc;
      const sx = ax === 0 ? sl : T, sz = ax === 0 ? T : sl;
      const standX = ax === 0 ? sc : posFixed + (posFixed > cx ? -0.65 : 0.65);
      const standZ = ax === 0 ? posFixed + (posFixed > cz ? -0.65 : 0.65) : sc;
      if (isGlass) {
        // Low solid knee wall + aluminum frame + tinted glass pane
        add('matte', 'wall', 1, px, y0 + 0.026 + 0.22, pz, ax === 0 ? sl : 0.10, 0.44, ax === 0 ? 0.10 : sl, IC.wall, standX, standZ, 'install');
        add('glass', 'wall', 2, px, y0 + 0.026 + 0.44 + (wallH - 0.50) * 0.5, pz, sx, wallH - 0.50, sz, IC.glassTint, standX, standZ, 'install');
        add('metal', 'wall', 1, px, capY - 0.02, pz, ax === 0 ? sl : 0.09, 0.05, ax === 0 ? 0.09 : sl, IC.panel, standX, standZ, 'install');
      } else {
        add('matte', 'wall', 2, px, wallYc, pz, sx, wallH, sz, IC.wall, standX, standZ, 'trowel');
        // Dark architectural section-cut cap strip along wall top
        add('matte', 'wall', 1, px, capY, pz, ax === 0 ? sl - 0.004 : T + 0.004, 0.022, ax === 0 ? T + 0.004 : sl - 0.004, IC.wallCap, standX, standZ, 'trowel');
      }
    }
    if (door) {
      const dc = door.at, dw = door.w, dh = Math.min(2.08, wallH - 0.06);
      const standX = ax === 0 ? dc : posFixed + (posFixed > cx ? -0.65 : 0.65);
      const standZ = ax === 0 ? posFixed + (posFixed > cz ? -0.65 : 0.65) : dc;
      // Door jambs
      for (const s of [-1, 1]) {
        const ja = dc + s * (dw * 0.5 - 0.025);
        add('matte', 'wall', 1, ax === 0 ? ja : posFixed, y0 + 0.026 + dh * 0.5, ax === 0 ? posFixed : ja,
          ax === 0 ? 0.045 : 0.13, dh, ax === 0 ? 0.13 : 0.045, IC.doorFrame, standX, standZ, 'hammer');
      }
      // Door lintel head
      if (wallH - dh > 0.12) {
        const lh = wallH - dh - 0.006;
        add('matte', 'wall', 1, ax === 0 ? dc : posFixed, y0 + 0.026 + dh + lh * 0.5 + 0.003, ax === 0 ? posFixed : dc,
          ax === 0 ? dw - 0.006 : T, lh, ax === 0 ? T : dw - 0.006, IC.wall, standX, standZ, 'trowel');
      }
      // Slightly ajar door leaf (22 deg) so doorways read vividly from top-down isometric view
      const leafW = dw - 0.10, ang = 0.38;
      const hingeA = dc - dw * 0.5 + 0.05;
      const lx = ax === 0 ? hingeA + Math.cos(ang) * leafW * 0.5 : posFixed + Math.sin(ang) * leafW * 0.5;
      const lz = ax === 0 ? posFixed + Math.sin(ang) * leafW * 0.5 : hingeA + Math.cos(ang) * leafW * 0.5;
      add(door.glass ? 'glass' : 'matte', 'wall', 1, lx, y0 + 0.026 + (dh - 0.03) * 0.5, lz,
        ax === 0 ? leafW : 0.045, dh - 0.03, ax === 0 ? 0.045 : leafW,
        door.glass ? IC.glassTint : IC.doorLeaf, standX, standZ, 'hammer', ax === 0 ? -ang : ang);
    }
  };

  /** Add stainless steel + glass balustrade around a rectangular opening (atrium / stairwell). */
  const balustrade = (r: Rect, glass = true) => {
    const pad = 0.06, rh = 1.02;
    const rx0 = r.x0 - pad, rx1 = r.x1 + pad, rz0 = r.z0 - pad, rz1 = r.z1 + pad;
    const sides: [number, number, number, number, boolean][] = [
      [(rx0 + rx1) * 0.5, rz0, rx1 - rx0, 0.04, true],
      [(rx0 + rx1) * 0.5, rz1, rx1 - rx0, 0.04, true],
      [rx0, (rz0 + rz1) * 0.5, 0.04, rz1 - rz0 - 0.09, false],
      [rx1, (rz0 + rz1) * 0.5, 0.04, rz1 - rz0 - 0.09, false],
    ];
    for (const [px, pz, sx, sz] of sides) {
      add('metal', 'floor', 2, px, y0 + rh, pz, sx, 0.045, sz, IC.steel, cx, cz, 'install');
      if (glass) add('glass', 'floor', 1, px, y0 + 0.04 + (rh - 0.10) * 0.5, pz, sx > sz ? sx - 0.02 : 0.025, rh - 0.10, sz > sx ? sz - 0.02 : 0.025, IC.glassTint, cx, cz, 'install');
    }
  };

  // ==================== 1. CORE BAY (stairwell fire door, stair rails, lobby tile) ====================
  if (isCore) {
    const holes: Rect[] = [];
    if (core.stair.bay[0] === ix && core.stair.bay[1] === iz) holes.push(core.stair.hole);
    for (const el of core.elevators) if (el.bay[0] === ix && el.bay[1] === iz) holes.push({ x0: el.x0, z0: el.z0, x1: el.x1, z1: el.z1 });
    for (const strip of subtractHoles({ x0, z0, x1, z1 }, holes, 0.02, 0.35)) {
      floorTile(strip.x0, strip.z0, strip.x1, strip.z1, isB1 ? IC.epoxyB1 : IC.tileLobby);
    }
    // Stairwell fire door leaf & handrail
    if (core.stair.bay[0] === ix && core.stair.bay[1] === iz) {
      const st = core.stair;
      const alongX = st.doorSide === 'n' || st.doorSide === 's';
      const [nx2, nz2] = sideNormal(st.doorSide);
      add('matte', 'wall', 1, st.doorX + nx2 * 0.03, y0 + 1.06, st.doorZ + nz2 * 0.03,
        alongX ? st.doorW - 0.06 : 0.055, 2.06, alongX ? 0.055 : st.doorW - 0.06,
        IC.fireDoor, st.outsideX, st.outsideZ, 'hammer');
      // Center stainless handrail along the stairwell gap
      const scx = (st.x0 + st.x1) * 0.5, scz = (st.z0 + st.z1) * 0.5;
      const rLen = Math.max(0.8, (st.axis === 'z' ? st.z1 - st.z0 : st.x1 - st.x0) - st.landD * 2 - 0.2);
      add('metal', 'floor', 1, scx, y0 + h * 0.45, scz,
        st.axis === 'z' ? 0.04 : rLen, 0.04, st.axis === 'z' ? rLen : 0.04,
        IC.steel, st.outsideX, st.outsideZ, 'install');
    }
    return out;
  }

  // ==================== 2. BASEMENT B1 (C棟地下停車場與機房) ====================
  if (isB1) {
    floorTile(bx0 + 0.08, bz0 + 0.08, bx1 - 0.08, bz1 - 0.08, IC.epoxyB1);
    if (ix <= 1 && iz === 0) {
      // Enclosed mechanical / electrical plant room wall separating plant from parking driveway
      partWall(0, z1 - 0.12, x0 + 0.04, x1 - 0.04, ix === 0 ? { at: cx + 0.6, w: 1.0 } : undefined);
      if (ix === 1) partWall(1, x1 - 0.12, z0 + 0.04, z1 - 0.18);
    } else if (iz === 2) {
      // Two neat parking stalls with white lines and wheel stops
      for (const ox of [-1.15, 1.15]) {
        add('matte', 'floor', 1, cx + ox, y0 + 0.030, cz, 0.07, 0.008, (z1 - z0) * 0.80, IC.parkingLine, cx, cz, 'trowel');
      }
      add('matte', 'floor', 1, cx, y0 + 0.030, z1 - 0.25, (x1 - x0) * 0.85, 0.008, 0.07, IC.parkingLine, cx, cz, 'trowel');
      add('matte', 'floor', 1, cx, y0 + 0.07, z1 - 0.62, (x1 - x0) * 0.62, 0.08, 0.14, IC.hazardY, cx, cz, 'install');
    } else {
      // Central driveway lane markings
      add('matte', 'floor', 1, cx, y0 + 0.030, cz, (x1 - x0) * 0.55, 0.008, 0.10, IC.hazardY, cx, cz, 'trowel');
    }
    return out;
  }

  // ==================== 3. MALL ATRIUM BAY (C棟 2F–4F 挑空中庭) ====================
  if (atriumEntry) {
    for (const strip of subtractHoles({ x0: bx0 + 0.08, z0: bz0 + 0.08, x1: bx1 - 0.08, z1: bz1 - 0.08 }, [atriumEntry.hole], 0.02, 0.25)) {
      floorTile(strip.x0, strip.z0, strip.x1, strip.z1, IC.tileLobby);
    }
    balustrade(atriumEntry.hole, true);
    return out;
  }

  // ==================== 4. BUILDING-USAGE SPECIFIC FLOOR PLANS ====================
  switch (core.usage) {
    case 'residential': {
      // Building A: 1F grand lobby + amenity lounges; 2F-12F 4 clean corner units around central lobby/corridor
      if (is1F) {
        if (iz === 1 && ix >= 2) {
          // 1F Main Entrance & Elevator Lobby
          floorTile(bx0 + 0.08, bz0 + 0.08, bx1 - 0.08, bz1 - 0.08, IC.tileLobby);
          if (ix === 2) {
            // Reception counter facing east entrance
            add('matte', 'floor', 2, cx + 0.2, y0 + 0.52, z0 + 0.85, 2.6, 1.00, 0.65, IC.counter, cx, cz, 'install');
            add('matte', 'floor', 1, cx + 0.2, y0 + 1.04, z0 + 0.85, 2.68, 0.05, 0.72, IC.counterTop, cx, cz, 'install');
            // Mailbox wall on south edge of lobby
            add('metal', 'wall', 1, cx, y0 + 1.15, z1 - 0.28, 2.8, 1.45, 0.28, IC.steel, cx, cz, 'install');
          } else {
            // Entrance vestibule mat & decorative feature benches
            add('matte', 'floor', 1, x1 - 0.95, y0 + 0.030, cz, 1.4, 0.012, 2.2, IC.wallCap, cx, cz, 'install');
            add('matte', 'floor', 1, cx - 0.4, y0 + 0.26, z0 + 0.75, 2.0, 0.45, 0.55, IC.counter, cx, cz, 'install');
            add('matte', 'floor', 1, cx - 0.4, y0 + 0.26, z1 - 0.75, 2.0, 0.45, 0.55, IC.counter, cx, cz, 'install');
          }
          // Partition walls separating lobby from N/S amenity rooms with glass doors
          partWall(0, bz0 + 0.14, x0 + 0.04, x1 - 0.04, ix === 2 ? { at: cx, w: 1.4, glass: true } : undefined, ix === 3);
          partWall(0, bz1 - 0.14, x0 + 0.04, x1 - 0.04, ix === 2 ? { at: cx, w: 1.4, glass: true } : undefined, ix === 3);
        } else {
          // 1F Amenity rooms (lounge, reading, gym, management office)
          floorTile(bx0 + 0.10, bz0 + 0.10, bx1 - 0.10, bz1 - 0.10, IC.wood);
          if (ix === 1 || ix === 2) {
            add('matte', 'floor', 1, cx, y0 + 0.40, cz, 2.2, 0.74, 1.05, IC.desk, cx, cz + 0.9, 'install');
          } else {
            add('matte', 'floor', 1, cx, y0 + 0.95, iz === 0 ? z0 + 0.35 : z1 - 0.35, 3.2, 1.80, 0.42, IC.cabinet, cx, cz, 'install');
          }
        }
        break;
      }
      // Typical residential floor (2F..12F):
      if (iz === 1 && ix === 2) {
        // Central elevator lobby + corridor giving access to all 4 units
        floorTile(bx0 + 0.06, bz0 + 0.06, bx1 - 0.06, bz1 - 0.06, IC.tileLobby);
        // Unit entry walls (North & South unit front doors)
        partWall(0, bz0 + 0.14, x0 + 0.04, x1 - 0.04, { at: cx + 0.7, w: 1.0 });
        partWall(0, bz1 - 0.14, x0 + 0.04, x1 - 0.04, { at: cx + 0.7, w: 1.0 });
      } else if (iz === 1 && ix === 3) {
        // East residential corridor + east utility/study room split
        floorTile(bx0 + 0.06, bz0 + 0.06, bx1 - 0.06, bz1 - 0.06, IC.wood);
        partWall(1, bx0 + 0.14, z0 + 0.04, z1 - 0.04, { at: cz, w: 0.95 });
        partWall(0, cz, x0 + 0.08, x1 - 0.08);
      } else if (iz === 1 && ix === 0) {
        // West units shared demising wall along Z center
        floorTile(bx0 + 0.08, bz0 + 0.08, bx1 - 0.08, bz1 - 0.08, IC.wood);
        partWall(0, cz, x0 + 0.04, x1 - 0.04);
        // Built-in wardrobes back-to-back on demising wall
        add('matte', 'floor', 1, cx - 0.4, y0 + 1.02, cz - 0.38, 2.2, 1.98, 0.52, IC.cabinet, cx, cz - 1.2, 'install');
        add('matte', 'floor', 1, cx - 0.4, y0 + 1.02, cz + 0.38, 2.2, 1.98, 0.52, IC.cabinet, cx, cz + 1.2, 'install');
      } else {
        // 4 residential units in N (iz=0) and S (iz=2) rows
        const northUnit = iz === 0;
        const innerBay = ix === 1 || ix === 2;
        if (innerBay) {
          // Living room + compact kitchen/bath wet zone against core side
          const wetZ0 = northUnit ? z1 - 1.95 : z0 + 0.05;
          const wetZ1 = northUnit ? z1 - 0.05 : z0 + 1.95;
          const livZ0 = northUnit ? z0 + 0.05 : z0 + 2.02;
          const livZ1 = northUnit ? z1 - 2.02 : z1 - 0.05;
          floorTile(x0, livZ0, x1, livZ1, IC.wood);
          floorTile(x0, wetZ0, x1, wetZ1, IC.bathTile);
          // Demising wall between West and East units along grid line ix=1|2
          if (ix === 1) partWall(1, bx1 - 0.14, z0 + 0.04, z1 - 0.04);
          // Wet-zone bathroom/kitchen divider with door
          const divZ = northUnit ? wetZ0 : wetZ1;
          partWall(0, divZ, x0 + 0.06, x1 - 0.18, { at: cx + (ix === 1 ? -0.9 : 0.9), w: 0.85 });
          // Kitchen counter against core-side wall
          const kZ = northUnit ? wetZ1 - 0.36 : wetZ0 + 0.36;
          add('matte', 'floor', 1, cx, y0 + 0.46, kZ, 2.5, 0.86, 0.60, IC.cabinet, cx, (livZ0 + livZ1) * 0.5, 'install');
          add('matte', 'floor', 1, cx, y0 + 0.91, kZ, 2.54, 0.04, 0.64, IC.counterTop, cx, (livZ0 + livZ1) * 0.5, 'install');
        } else {
          // Corner bedrooms (ix = 0 or 3)
          floorTile(bx0 + 0.08, bz0 + 0.08, bx1 - 0.08, bz1 - 0.08, IC.wood);
          // Bedroom wall separating from living room with bedroom door
          const wallX = ix === 0 ? bx1 - 0.14 : bx0 + 0.14;
          partWall(1, wallX, z0 + 0.06, z1 - 0.06, { at: northUnit ? z1 - 1.15 : z0 + 1.15, w: 0.90 });
          // Built-in wardrobe along bedroom partition
          const cabX = ix === 0 ? wallX - 0.38 : wallX + 0.38;
          add('matte', 'floor', 1, cabX, y0 + 1.02, northUnit ? z0 + 1.35 : z1 - 1.35, 0.54, 1.98, 2.1, IC.cabinet, cx, cz, 'install');
        }
      }
      break;
    }

    case 'office': {
      // Building B: 1F reception + open office; 2F-3F open office + glass conference room
      if (is1F && ix === ctx.nx - 1 && iz === 0) {
        // 1F Reception Lobby
        floorTile(bx0 + 0.08, bz0 + 0.08, bx1 - 0.08, bz1 - 0.08, IC.tileLobby);
        add('matte', 'floor', 2, cx - 0.4, y0 + 0.52, cz - 0.5, 2.4, 1.00, 0.68, IC.counter, cx + 0.6, cz, 'install');
        add('matte', 'floor', 1, cx - 0.4, y0 + 1.04, cz - 0.5, 2.48, 0.05, 0.74, IC.counterTop, cx + 0.6, cz, 'install');
      } else if (ix === 0 && iz === 0) {
        // Glass-walled conference room
        floorTile(bx0 + 0.08, bz0 + 0.08, bx1 - 0.08, bz1 - 0.08, IC.carpet);
        partWall(0, bz1 - 0.14, x0 + 0.04, x1 - 0.04, { at: cx + 0.8, w: 1.05, glass: true }, true);
        partWall(1, bx1 - 0.14, z0 + 0.04, z1 - 0.18, undefined, true);
        // Conference table
        add('matte', 'floor', 2, cx - 0.2, y0 + 0.40, cz, 2.8, 0.74, 1.25, IC.counter, cx, cz + 1.1, 'install');
      } else {
        // Open-plan office floor with neat workstation clusters (carpet + low screen desks)
        floorTile(bx0 + 0.08, bz0 + 0.08, bx1 - 0.08, bz1 - 0.08, IC.carpet);
        for (const dz of [-1.15, 1.15]) {
          add('matte', 'floor', 1, cx, y0 + 0.39, cz + dz, 2.8, 0.72, 1.10, IC.desk, cx, cz, 'install');
          add('matte', 'floor', 0, cx, y0 + 0.94, cz + dz, 2.75, 0.38, 0.05, IC.deskScreen, cx, cz, 'install');
        }
      }
      break;
    }

    case 'mall': {
      // Building C: 1F plaza + entrance + boutiques; 2F-4F perimeter glass-front boutiques around central atrium
      if (iz === 1 && ix === 0) {
        // West entrance lobby (1F) / main walkway (2F-4F)
        floorTile(bx0 + 0.08, bz0 + 0.08, bx1 - 0.08, bz1 - 0.08, IC.tileLobby);
        if (is1F) {
          add('matte', 'floor', 1, x0 + 0.75, y0 + 0.030, cz, 1.2, 0.012, 2.0, IC.wallCap, cx, cz, 'install');
        }
      } else if (is1F && iz === 1 && (ix === 1 || ix === 2)) {
        // 1F Central Atrium Plaza + Info Kiosk
        floorTile(bx0 + 0.06, bz0 + 0.06, bx1 - 0.06, bz1 - 0.06, IC.tileLobby);
        if (ix === 1) {
          add('matte', 'floor', 2, cx + 0.4, y0 + 0.50, cz, 2.2, 0.95, 1.25, IC.counter, cx - 0.8, cz, 'install');
          add('matte', 'floor', 1, cx + 0.4, y0 + 1.00, cz, 2.3, 0.05, 1.32, IC.counterTop, cx - 0.8, cz, 'install');
        } else {
          // Plaza seating islands
          add('matte', 'floor', 1, cx, y0 + 0.26, cz - 0.8, 1.8, 0.45, 0.6, IC.shopIsland, cx, cz, 'install');
          add('matte', 'floor', 1, cx, y0 + 0.26, cz + 0.8, 1.8, 0.45, 0.6, IC.shopIsland, cx, cz, 'install');
        }
      } else {
        // Perimeter retail boutiques (N row iz=0 & S row iz=2) with glass storefronts facing central walkway
        floorTile(bx0 + 0.08, bz0 + 0.08, bx1 - 0.08, bz1 - 0.08, IC.wood);
        const frontZ = iz === 0 ? bz1 - 0.14 : bz0 + 0.14;
        partWall(0, frontZ, x0 + 0.04, x1 - 0.04, { at: cx, w: 1.5, glass: true }, true);
        if (ix > 0 && ix < ctx.nx - 1) partWall(1, bx0 + 0.14, z0 + 0.06, z1 - 0.06);
        // Retail display island + back counter
        const backZ = iz === 0 ? z0 + 0.48 : z1 - 0.48;
        add('matte', 'floor', 1, cx, y0 + 0.48, backZ, 2.2, 0.90, 0.55, IC.shopIsland, cx, cz, 'install');
        add('matte', 'floor', 1, cx, y0 + 0.44, cz, 1.5, 0.82, 0.78, IC.cabinet, cx, cz, 'install');
      }
      break;
    }

    case 'clubhouse': {
      // Building D: 1F community reception + reading lounge; 2F open multi-purpose hall + meeting room
      if (is1F) {
        if (ix === ctx.nx - 1 && iz === 0) {
          floorTile(bx0 + 0.08, bz0 + 0.08, bx1 - 0.08, bz1 - 0.08, IC.tileLobby);
          add('matte', 'floor', 2, cx - 0.3, y0 + 0.50, cz - 0.4, 2.0, 0.96, 0.62, IC.counter, cx + 0.5, cz, 'install');
          add('matte', 'floor', 1, cx - 0.3, y0 + 1.00, cz - 0.4, 2.08, 0.05, 0.68, IC.counterTop, cx + 0.5, cz, 'install');
        } else if (ix === 0 && iz === 1) {
          // Restroom & pantry adjacent to core
          floorTile(bx0 + 0.08, bz0 + 0.08, bx1 - 0.08, bz1 - 0.08, IC.bathTile);
          partWall(1, bx1 - 0.14, z0 + 0.06, z1 - 0.06, { at: cz, w: 0.92 });
          add('matte', 'floor', 1, cx - 0.6, y0 + 0.46, z0 + 0.42, 1.9, 0.86, 0.56, IC.cabinet, cx, cz, 'install');
        } else {
          // Warm oak community reading & social lounge
          floorTile(bx0 + 0.08, bz0 + 0.08, bx1 - 0.08, bz1 - 0.08, IC.wood);
          add('matte', 'floor', 1, cx, y0 + 0.40, cz, 2.1, 0.74, 0.95, IC.desk, cx, cz + 0.8, 'install');
          if (iz === 0) add('matte', 'floor', 1, cx, y0 + 0.95, z0 + 0.30, 2.6, 1.80, 0.38, IC.cabinet, cx, cz, 'install');
        }
      } else {
        // 2F Multi-purpose activity hall & meeting room
        floorTile(bx0 + 0.08, bz0 + 0.08, bx1 - 0.08, bz1 - 0.08, ix === 0 ? IC.carpet : IC.wood);
        if (ix === 0 && iz === 1) {
          partWall(1, bx1 - 0.14, z0 + 0.06, z1 - 0.06, { at: cz, w: 1.0, glass: true }, true);
          add('matte', 'floor', 1, cx, y0 + 0.40, cz, 2.0, 0.74, 1.05, IC.counter, cx, cz + 0.7, 'install');
        } else if (ix === 2 && iz === 1) {
          add('matte', 'floor', 1, cx, y0 + 0.45, z1 - 0.42, 2.6, 0.84, 0.55, IC.cabinet, cx, cz, 'install');
        }
      }
      break;
    }
  }
  return out;
}

/** Return the active worker cursor spot inside a bay's MEP or finish layout at progress `wk` in [0, 1]. */
export function interiorSpot(pieces: readonly IntBox[], wk: number, fallback: { x: number; z: number; yaw: number }): { x: number; z: number; yaw: number; anim: string } {
  if (!pieces.length) return { ...fallback, anim: 'trowel' };
  const idx = Math.min(pieces.length - 1, Math.floor(clamp(wk, 0, 0.9999) * pieces.length));
  const p = pieces[idx];
  return { x: p.wx, z: p.wz, yaw: p.wyaw, anim: p.anim };
}

/** How many pieces of `pieces` are visible at progress `wk` (0..1), with smooth monotonic reveal. */
export function interiorVisibleCount(pieces: readonly IntBox[], wk: number, done: boolean): number {
  if (done) return pieces.length;
  if (wk <= 0.01 || !pieces.length) return 0;
  return Math.min(pieces.length, Math.max(1, Math.ceil(wk * pieces.length)));
}
