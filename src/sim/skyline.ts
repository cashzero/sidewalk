// Structure "skyline": the top of whatever has been built at a ground point, derived live from element
// state (no cached heights, so it is identical after save/load). Used for boom clearance of the
// concrete pump and the mobile crane.
import type { World } from './world.ts';
import { type Building, type Elem, F } from './building.ts';
import { scaffoldElemTop } from './scaffold.ts';
import type { TowerCrane } from './agents/cranes.ts';
import { TC, CAGE, TIE, ASM, rodDistance, tieGeom, unrot } from './craneGeometry.ts';
import { pointInHoles } from './interior.ts';

const PAD = 2;           // index margin around the footprint (scaffold sits ~1 m outside)
const NONE = -Infinity;

/** `seen`/`top`: a cell's highest point as last found and in which skylineProfile call (see `query`). */
interface Index { x0: number; z0: number; nx: number; nz: number; cells: number[][]; seen: Float64Array; top: Float64Array }
const indexes = new WeakMap<Building, Index>();

/** Plan-view footprint of an element (x0, z0, x1, z1), or null for elements that never obstruct. */
function footprint(b: Building, e: Elem): [number, number, number, number] | null {
  const box = (cx: number, cz: number, w: number, d: number): [number, number, number, number] => [cx - w / 2, cz - d / 2, cx + w / 2, cz + d / 2];
  switch (e.t) {
    case 'col': return box(e.x, e.z, e.w + 0.15, e.d + 0.15);
    case 'slab': case 'raft': case 'beam': case 'plug': case 'coreWall': case 'stair': return box(e.x, e.z, e.w, e.d);
    case 'wall': return e.ax <= 1 ? box(e.x, e.z, e.w, 0.3) : box(e.x, e.z, 0.3, e.w);
    case 'scaf': case 'facade': {
      // perimeter strips; scaffold stands 0.35..1.55 m outside the edge (center 0.95 m, depth 1.2 m)
      const off = e.t === 'scaf' ? 0.95 : 0.12, dep = e.t === 'scaf' ? 1.2 : 0.25;
      return e.ax === 0 ? box(e.x, e.z - off, e.w, dep) : e.ax === 1 ? box(e.x, e.z + off, e.w, dep)
        : e.ax === 2 ? box(e.x - off, e.z, dep, e.w) : box(e.x + off, e.z, dep, e.w);
    }
    case 'roof': {
      if (e.lv < b.base - 5) return null; // ground-level cleanup markers
      if (e.ax === 9) return box(e.x, e.z, e.w, e.d);
      return e.ax <= 1 ? box(e.x, e.z, e.w, 0.25) : box(e.x, e.z, 0.25, e.w);
    }
    default: return null; // fit-out is inside the envelope
  }
}

/** Current top elevation of an element as drawn, or -Infinity while nothing of it exists. */
export function elemTop(b: Building, e: Elem): number {
  const started = e.st !== 0 || e.wk > 0.02;
  switch (e.t) {
    case 'col': case 'wall': case 'coreWall': return started ? b.levelY(e.lv) + (e.t === 'col' && e.st & F.CONC ? 0.9 : 0.2) : NONE;
    case 'slab': case 'beam': case 'raft': case 'plug': case 'stair': return started ? b.levelY(e.lv) : NONE;
    case 'scaf':
      return scaffoldElemTop(b, e);
    case 'facade': return e.st & F.DONE || e.wk >= 0.5 ? b.levelY(e.lv) : NONE;
    case 'roof': return started ? b.levelY(b.top) + 1.2 : NONE;
    default: return NONE;
  }
}

function indexOf(b: Building): Index {
  let ix = indexes.get(b);
  if (ix) return ix;
  const r = b.rect;
  const x0 = Math.floor(r.x0 - PAD), z0 = Math.floor(r.z0 - PAD);
  const nx = Math.ceil(r.x1 + PAD) - x0, nz = Math.ceil(r.z1 + PAD) - z0;
  const cells: number[][] = Array.from({ length: nx * nz }, () => []);
  for (const e of b.elems) {
    const f = footprint(b, e); if (!f) continue;
    const i0 = Math.max(0, Math.floor(f[0] - x0)), i1 = Math.min(nx - 1, Math.floor(f[2] - x0 - 1e-6));
    const k0 = Math.max(0, Math.floor(f[1] - z0)), k1 = Math.min(nz - 1, Math.floor(f[3] - z0 - 1e-6));
    for (let k = k0; k <= k1; k++) for (let i = i0; i <= i1; i++) cells[k * nx + i].push(e.id);
  }
  ix = { x0, z0, nx, nz, cells, seen: new Float64Array(nx * nz), top: new Float64Array(nx * nz) };
  indexes.set(b, ix);
  return ix;
}

/** The site's tower crane while any of it stands (docs/TOWER_CRANE.md §8). */
function standingCrane(w: World): TowerCrane | undefined {
  for (const e of w.list) if (e.kind === 'towerCrane' && !e.removed) return (e as TowerCrane).asm ? e as TowerCrane : undefined;
  return undefined;
}
/**
 * Top of the tower crane over ground point (x, z): its mast with the jacking cage up to the top of the slewing parts,
 * its foundation block, and the tie rods in place (docs/TOWER_CRANE.md §8). Booms keep above or away from them.
 */
export function craneTop(w: World, x: number, z: number, tc = standingCrane(w)): number {
  if (!tc) return NONE;
  let top = NONE;
  const m = Math.max(Math.abs(x - tc.x), Math.abs(z - tc.z));
  const mastR = tc.ctype !== 'climb' && (tc.asm & ASM.cage) ? CAGE.deckOut + 0.25 : TC.chord + 0.25;
  const mastH = (tc.asm & ASM.slew) ? tc.slewY + 3.2 : tc.slewY;
  if (tc.sections > 0 && m < mastR) top = mastH;
  else if (tc.ctype !== 'climb' && (tc.asm || tc.foundSt >= 4) && m < TC.foot + 0.1) top = tc.baseY;
  // introduction rails projecting out on the jacking side under the slewing support (open centre slot for the hoist rope)
  if (tc.ctype !== 'climb' && (tc.asm & ASM.cage)) {
    const loc = unrot(tc.jackDir, x - tc.x, z - tc.z);
    if (loc.z >= -CAGE.post && loc.z <= CAGE.beamEnd + 0.25 && Math.abs(Math.abs(loc.x) - CAGE.railX) <= 0.22) {
      top = Math.max(top, tc.slewY + 0.3);
    }
  }
  const host = tc.ties.length ? w.bmap[w.site.crane.host] : undefined;
  if (host) for (const t of tc.ties) {
    const bits = [TIE.rod0, TIE.rod1, TIE.rod2];
    if (!(t.st & (bits[0] | bits[1] | bits[2] | TIE.collarA | TIE.collarB))) continue;
    const g = tieGeom(host, t.lv, tc.x, tc.z);
    for (const [i, r] of g.rods.entries()) if (t.st & bits[i] && rodDistance(r, x, z) < 0.3) top = Math.max(top, g.y + 0.15);
  }
  return top;
}

/**
 * Depth (m) by which 3D point (x, y, z) enters the tower crane's overhead jib / counter-jib sweep band (≤ 0 = clear).
 * Booms working below the jib are unaffected; booms rising into the jib height while the crane is still low clip here.
 */
export function craneJibDepth(w: World, x: number, y: number, z: number, tc = standingCrane(w)): number {
  if (!tc || !(tc.asm & (ASM.jib1 | ASM.cjib))) return -Infinity;
  const dx = x - tc.x, dz = z - tc.z;
  const r = Math.hypot(dx, dz);
  if (r <= CAGE.deckOut + 0.25 || r > tc.jib + 0.3) return -Infinity;
  // while being erected or taken down the jib is locked on its heading (not sweeping 360°), so only the installed beam matters
  if (!tc.operational() || tc.op?.kind === 'dismantle') {
    const c = Math.cos(tc.slew), s = Math.sin(tc.slew);
    const along = dx * s + dz * c, across = Math.abs(dx * c - dz * s);
    if (across > 1.25) return -Infinity;
    const jibMax = (tc.asm & ASM.jib3) ? tc.jib : (tc.asm & ASM.jib2) ? 37.2 : (tc.asm & ASM.jib1) ? 19.3 : 0;
    const cjibMin = (tc.asm & ASM.cjib) ? -TC.counterJib : 0;
    if (along > jibMax + 0.3 || along < cjibMin - 0.3) return -Infinity;
  }
  const yLo = tc.slewY + 0.55;
  const yHi = tc.slewY + 0.93 + 2.63 - Math.min(1, r / tc.jib) * 1.71 + 0.2;
  if (y <= yLo || y >= yHi) return -Infinity;
  return Math.min(y - yLo, yHi - y);
}
/** Top elevation of the tower crane's locked jib/counter-jib beam at (x, z) during erection/dismantling, or -Infinity. */
export function craneJibTop(w: World, x: number, z: number, tc = standingCrane(w)): number {
  if (!tc || (tc.operational() && tc.op?.kind !== 'dismantle') || !(tc.asm & (ASM.jib1 | ASM.cjib))) return NONE;
  const dx = x - tc.x, dz = z - tc.z;
  const r = Math.hypot(dx, dz);
  if (r <= CAGE.deckOut + 0.25 || r > tc.jib + 0.3) return NONE;
  const c = Math.cos(tc.slew), s = Math.sin(tc.slew);
  const along = dx * s + dz * c, across = Math.abs(dx * c - dz * s);
  if (across > 1.35) return NONE;
  const jibMax = (tc.asm & ASM.jib3) ? tc.jib : (tc.asm & ASM.jib2) ? 37.2 : (tc.asm & ASM.jib1) ? 19.3 : 0;
  const cjibMin = (tc.asm & ASM.cjib) ? -TC.counterJib : 0;
  if (along > jibMax + 0.3 || along < cjibMin - 0.3) return NONE;
  return tc.slewY + 0.93 + 2.63 - Math.min(1, r / tc.jib) * 1.71 + 0.2;
}
/** Underside elevation of the tower crane's jib sweep if a circle of `margin` around (x, z) overlaps it; else Infinity. */
export function craneJibCeiling(w: World, x: number, z: number, margin = 0, tc = standingCrane(w)): number {
  if (!tc || !(tc.asm & (ASM.jib1 | ASM.cjib))) return Infinity;
  return Math.hypot(x - tc.x, z - tc.z) <= tc.jib + margin ? tc.slewY + 0.55 : Infinity;
}

/** Highest built point over ground point (x, z) across all buildings and the tower crane; -Infinity where nothing stands. */
export function structTop(w: World, x: number, z: number, tc = standingCrane(w)): number {
  return Math.max(craneTop(w, x, z, tc), builtTop(w, x, z));
}

/** Number of the skylineScope under way: a building cell's top found in it holds for the rest of it; 0 outside one. */
let query = 0, queries = 0;
/** Run `fn`, in which buildings do not change (a boom's clearance being worked out, its profiles taken), with each
 *  building cell's highest point found once (builtTop). Inside another, it is part of that one. */
export function skylineScope<T>(fn: () => T): T {
  if (query) return fn();
  query = ++queries;
  try { return fn(); } finally { query = 0; }
}

/** Highest built point over ground point (x, z) across all buildings (no crane); -Infinity where nothing stands. */
export function builtTop(w: World, x: number, z: number): number {
  let top = NONE;
  for (const b of w.buildings) {
    const ix = indexOf(b);
    const i = Math.floor(x - ix.x0), k = Math.floor(z - ix.z0);
    if (i < 0 || k < 0 || i >= ix.nx || k >= ix.nz) continue;
    const c = k * ix.nx + i;
    let t: number;
    if (query && ix.seen[c] === query) t = ix.top[c];
    else {
      t = NONE;
      for (const id of ix.cells[c]) { const e = elemTop(b, b.elems[id]); if (e > t) t = e; }
      if (query) { ix.seen[c] = query; ix.top[c] = t; }
    }
    // (the highest of each building's cell, then of them all: the same highest point)
    if (t > top) top = t;
  }
  return top;
}

/** Obstacle heights (structure, else terrain) sampled every `ds` along a ray from (ox, oz) on `heading`, from s0 to s1. */
export function skylineProfile(w: World, ox: number, oz: number, heading: number, s0: number, s1: number, ds: number): Float64Array {
  const n = Math.max(1, Math.round((s1 - s0) / ds) + 1);
  const out = new Float64Array(n);
  const sx = Math.sin(heading), sz = Math.cos(heading);
  const tc = standingCrane(w);
  skylineScope(() => {
    for (let k = 0; k < n; k++) {
      const s = s0 + k * ds, x = ox + sx * s, z = oz + sz * s;
      // the boom is ~0.5 m wide: take the higher of the two edges
      const t = Math.max(structTop(w, x + sz * 0.3, z - sx * 0.3, tc), structTop(w, x - sz * 0.3, z + sx * 0.3, tc));
      out[k] = Math.max(t, w.terrain.heightAt(x, z));
    }
  });
  return out;
}

/** Built geometry at a pipe's height. A slab below the hose does not obstruct it. */
export function pipeObstructed(w: World, x: number, y: number, z: number, radius = 0.13): boolean {
  // the tower crane's foundation block, mast, jacking cage, rails and tie rods
  const tc = standingCrane(w);
  if (tc) {
    const m = Math.max(Math.abs(x - tc.x), Math.abs(z - tc.z)) - radius;
    if (tc.ctype !== 'climb' && m < TC.foot + 0.05 && y - radius < tc.baseY) return true;
    if (m < TC.chord + 0.05 && y + radius > tc.baseY - (tc.ctype === 'climb' ? 0 : TC.base) && y - radius < tc.slewY) return true;
    if (tc.ctype !== 'climb' && (tc.asm & ASM.cage) && y + radius > tc.slewY - CAGE.height && y - radius < tc.slewY + 0.3) {
      if (m < CAGE.deckOut + 0.1) return true;
      const loc = unrot(tc.jackDir, x - tc.x, z - tc.z);
      if (loc.z >= -CAGE.post - radius && loc.z <= CAGE.beamEnd + 0.2 + radius && Math.abs(loc.x) <= CAGE.railX + 0.2 + radius && y + radius > tc.slewY - CAGE.railBot - 0.15) return true;
    }
    const host = tc.ties.length ? w.bmap[w.site.crane.host] : undefined;
    if (host) for (const t of tc.ties) {
      const bits = [TIE.rod0, TIE.rod1, TIE.rod2];
      if (!(t.st & (bits[0] | bits[1] | bits[2]))) continue;
      const g = tieGeom(host, t.lv, tc.x, tc.z);
      if (Math.abs(y - g.y) > 0.25 + radius) continue;
      for (const [i, r] of g.rods.entries()) if (t.st & bits[i] && rodDistance(r, x, z) < 0.2 + radius) return true;
    }
  }
  for (const b of w.buildings) {
    const ix = indexOf(b);
    const x0 = Math.max(0, Math.floor(x - radius - ix.x0)), x1 = Math.min(ix.nx - 1, Math.floor(x + radius - ix.x0));
    const z0 = Math.max(0, Math.floor(z - radius - ix.z0)), z1 = Math.min(ix.nz - 1, Math.floor(z + radius - ix.z0));
    for (let j = z0; j <= z1; j++) for (let i = x0; i <= x1; i++) for (const id of ix.cells[j * ix.nx + i]) {
      const e = b.elems[id], top = elemTop(b, e);
      if (top < y - radius) continue;
      const bottom = e.t === 'raft' ? top - 0.60 : e.t === 'slab' ? top - 0.23
        : e.t === 'beam' ? top - 0.65 : b.levelY(e.lv - 1);
      if (bottom > y + radius) continue;
      const f = footprint(b, e);
      if (f && x + radius >= f[0] && x - radius <= f[2] && z + radius >= f[1] && z - radius <= f[3]) {
        // slab openings (internal-climbing crane, elevator shafts, stairwell, atrium) are real holes in the slab
        if (e.t === 'slab') {
          const holes = b.slabHoles(e);
          if (holes.length && pointInHoles(x, z, holes, -radius)) continue;
        }
        return true;
      }
    }
  }
  return false;
}
