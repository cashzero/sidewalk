// Navigation: 1 m ground grid (A*) for workers & off-road machines, and a
// directional road-tile graph for vehicles.
import { ROAD_W, ROAD_H, LOT } from './config.ts';
import type { V2 } from '../core/math.ts';
import { Terrain, TW } from './terrain.ts';
import { tileCx, tileCz, laneOffsetFor, GATE_TILES, GATE_HALF, DRIVEWAY_HALF, type RoadKind, type Blocker } from './layout.ts';

export const NAV = { x0: LOT.x0, z0: LOT.z0 - 4, x1: LOT.x1, z1: LOT.z1 };
export const NW = NAV.x1 - NAV.x0, NH = NAV.z1 - NAV.z0;
export type NavClass = 0 | 1 | 2; // worker, wheeled vehicle, tracked vehicle

class Heap {
  idx: Int32Array; f: Float32Array; n = 0;
  constructor(cap: number) { this.idx = new Int32Array(cap); this.f = new Float32Array(cap); }
  clear() { this.n = 0; }
  push(i: number, f: number) {
    let k = this.n++;
    this.idx[k] = i; this.f[k] = f;
    while (k > 0) {
      const p = (k - 1) >> 1;
      if (this.f[p] <= this.f[k]) break;
      this.swap(p, k); k = p;
    }
  }
  pop(): number {
    const top = this.idx[0];
    this.n--;
    if (this.n > 0) {
      this.idx[0] = this.idx[this.n]; this.f[0] = this.f[this.n];
      let k = 0;
      for (;;) {
        const l = 2 * k + 1, r = l + 1; let m = k;
        if (l < this.n && this.f[l] < this.f[m]) m = l;
        if (r < this.n && this.f[r] < this.f[m]) m = r;
        if (m === k) break;
        this.swap(m, k); k = m;
      }
    }
    return top;
  }
  private swap(a: number, b: number) {
    const ti = this.idx[a]; this.idx[a] = this.idx[b]; this.idx[b] = ti;
    const tf = this.f[a]; this.f[a] = this.f[b]; this.f[b] = tf;
  }
}

/** A search that runs out within this many cells stands in a pocket (GroundNav.find), left over at most POCKET_OUT
 *  cells of ground fit to drive on (pocketExit). */
const POCKET_CELLS = 16, POCKET_OUT = 8;
/** The steepest cut (m across a cell) a tracked machine boxed in by cuts climbs over, once it has waited, and how far
 *  (cells) its way out may run (GroundNav.climb). */
const CLIMB_MAX = 1.5, CLIMB_OUT = 30;
export class GroundNav {
  stat = new Uint8Array(NW * NH);     // bit0 worker block, bit1 vehicle block
  /** `stat` but for the storage pads (Blocker.pad): see passableBare. */
  private hard = new Uint8Array(NW * NH);
  road = new Uint8Array(NW * NH);     // 1 if road tile under cell
  pass: Uint8Array[] = [new Uint8Array(NW * NH), new Uint8Array(NW * NH), new Uint8Array(NW * NH)];
  private raw: Uint8Array[] = [new Uint8Array(NW * NH), new Uint8Array(NW * NH), new Uint8Array(NW * NH)];
  private g = new Float32Array(NW * NH);
  private par = new Int32Array(NW * NH);
  private gen = new Uint32Array(NW * NH);
  private closed = new Uint32Array(NW * NH);
  private curGen = 1;
  private heap = new Heap(NW * NH * 4);
  version = 0;
  terrain: Terrain;
  /** Set for one search only, by a tracked machine boxed in by cuts too steep for it all round (Excavator, wait 'boxed'):
   *  its way out of the pocket (pocketExit) may then go down or up a cut of up to CLIMB_MAX, as tracked machines do. Never
   *  left set: not saved, not read by anything else. */
  climb = false;

  constructor(terrain: Terrain) { this.terrain = terrain; }

  ci(cx: number, cz: number) { return cz * NW + cx; }
  cellOf(x: number, z: number): [number, number] { return [Math.floor(x - NAV.x0), Math.floor(z - NAV.z0)]; }
  center(i: number): V2 { return { x: NAV.x0 + (i % NW) + 0.5, z: NAV.z0 + ((i / NW) | 0) + 0.5 }; }

  buildStatic(blockers: Blocker[]) {
    this.stat.fill(0);
    this.hard.fill(0);
    // perimeter fence (north) with gates, at the first lot row: the vehicle gate as wide as its opening between the
    // posts (GATE_HALF), the pedestrian gate beside it
    const fenceRow = LOT.z0 - NAV.z0; // cell row whose z is [-44,-43]
    const gx = tileCx(GATE_TILES[0].i), inGate = (x: number) => Math.abs(x - gx) < GATE_HALF, inDrive = (x: number) => Math.abs(x - gx) < DRIVEWAY_HALF;
    for (let cx = 0; cx < NW; cx++) {
      const x = NAV.x0 + cx + 0.5;
      const gate = (x > 14 && x < 17.5) || inGate(x);
      if (!gate) this.stat[this.ci(cx, fenceRow)] |= 3;
      else if (x < 17.5) this.stat[this.ci(cx, fenceRow)] |= 2; // pedestrian gate blocks vehicles
      this.hard[this.ci(cx, fenceRow)] = this.stat[this.ci(cx, fenceRow)];
    }
    // sidewalk is pedestrian only, but for the driveway in through the gate
    for (let cz = 0; cz < fenceRow; cz++) for (let cx = 0; cx < NW; cx++) {
      const x = NAV.x0 + cx + 0.5;
      if (!inDrive(x)) { this.stat[this.ci(cx, cz)] |= 2; this.hard[this.ci(cx, cz)] |= 2; }
    }
    for (const b of blockers) this.addBlocker(b, false);
    this.recomputeAll();
  }
  addBlocker(b: Blocker, recompute = true) {
    const cx0 = Math.max(0, Math.floor(b.r.x0 - NAV.x0)), cx1 = Math.min(NW - 1, Math.ceil(b.r.x1 - NAV.x0) - 1);
    const cz0 = Math.max(0, Math.floor(b.r.z0 - NAV.z0)), cz1 = Math.min(NH - 1, Math.ceil(b.r.z1 - NAV.z0) - 1);
    for (let cz = cz0; cz <= cz1; cz++) for (let cx = cx0; cx <= cx1; cx++) { this.stat[this.ci(cx, cz)] |= b.mask; if (!b.pad) this.hard[this.ci(cx, cz)] |= b.mask; }
    if (recompute) this.recompute(cx0 - 2, cz0 - 2, cx1 + 2, cz1 + 2);
  }
  clearBlocker(b: Blocker) {
    const cx0 = Math.max(0, Math.floor(b.r.x0 - NAV.x0)), cx1 = Math.min(NW - 1, Math.ceil(b.r.x1 - NAV.x0) - 1);
    const cz0 = Math.max(0, Math.floor(b.r.z0 - NAV.z0)), cz1 = Math.min(NH - 1, Math.ceil(b.r.z1 - NAV.z0) - 1);
    for (let cz = cz0; cz <= cz1; cz++) for (let cx = cx0; cx <= cx1; cx++) { this.stat[this.ci(cx, cz)] &= ~b.mask; if (!b.pad) this.hard[this.ci(cx, cz)] &= ~b.mask; }
    this.recompute(cx0 - 2, cz0 - 2, cx1 + 2, cz1 + 2);
  }
  setRoadCells(isRoad: (x: number, z: number) => boolean) {
    for (let cz = 0; cz < NH; cz++) for (let cx = 0; cx < NW; cx++) this.road[this.ci(cx, cz)] = isRoad(NAV.x0 + cx + 0.5, NAV.z0 + cz + 0.5) ? 1 : 0;
  }
  recomputeAll() { this.recompute(0, 0, NW - 1, NH - 1); }
  /** Recompute passability (slope + static) for a cell rect, plus vehicle inflation. */
  recompute(cx0: number, cz0: number, cx1: number, cz1: number) {
    cx0 = Math.max(0, cx0); cz0 = Math.max(0, cz0); cx1 = Math.min(NW - 1, cx1); cz1 = Math.min(NH - 1, cz1);
    const t = this.terrain;
    const off = LOT.z0 - NAV.z0;
    for (let cz = cz0; cz <= cz1; cz++) for (let cx = cx0; cx <= cx1; cx++) {
      const i = this.ci(cx, cz);
      const tz = cz - off;
      let range = 0;
      if (tz >= 0 && tz < TW && cx < TW - 1 && tz < 88) range = t.cellRange(cx, tz);
      const s = this.stat[i];
      this.raw[0][i] = !(s & 1) && range < 0.95 ? 1 : 0;
      this.raw[1][i] = !(s & 2) && range < 0.5 ? 1 : 0;
      this.raw[2][i] = !(s & 2) && range < 1.0 ? 1 : 0;
    }
    // inflate vehicles by 1 cell
    const ex0 = Math.max(0, cx0 - 1), ez0 = Math.max(0, cz0 - 1), ex1 = Math.min(NW - 1, cx1 + 1), ez1 = Math.min(NH - 1, cz1 + 1);
    for (let cz = ez0; cz <= ez1; cz++) for (let cx = ex0; cx <= ex1; cx++) {
      const i = this.ci(cx, cz);
      this.pass[0][i] = this.raw[0][i];
      for (let c = 1; c <= 2; c++) {
        let ok = this.raw[c][i];
        if (ok) {
          for (let dz = -1; dz <= 1 && ok; dz++) for (let dx = -1; dx <= 1; dx++) {
            const nx = cx + dx, nz = cz + dz;
            if (nx < 0 || nz < 0 || nx >= NW || nz >= NH || !this.raw[c][this.ci(nx, nz)]) { ok = 0; break; }
          }
        }
        this.pass[c][i] = ok;
      }
    }
    this.version++;
  }
  syncTerrain() {
    const t = this.terrain;
    if (!t.navDirty) return;
    const off = LOT.z0 - NAV.z0;
    this.recompute(t.ndx0 - 1, t.ndz0 + off - 1, t.ndx1 + 1, t.ndz1 + off + 1);
    t.navDirty = false;
  }
  passable(x: number, z: number, cls: NavClass): boolean {
    // (cellOf and ci written out: these run for every point of every pose a manoeuvre search checks, no tuple each)
    const cx = Math.floor(x - NAV.x0), cz = Math.floor(z - NAV.z0);
    if (cx < 0 || cz < 0 || cx >= NW || cz >= NH) return false;
    return this.pass[cls][cz * NW + cx] === 1;
  }
  /** Like `passable`, without the vehicle classes' one-cell margin: the ground under (x, z) itself is fit to drive on
   *  (a machine working at the foot of a slope stands closer to it than the margin keeps vehicle centres). */
  passableRaw(x: number, z: number, cls: NavClass): boolean {
    const cx = Math.floor(x - NAV.x0), cz = Math.floor(z - NAV.z0);
    if (cx < 0 || cz < 0 || cx >= NW || cz >= NH) return false;
    return this.raw[cls][cz * NW + cx] === 1;
  }
  /** The cells `passableRaw` reads (1: fit to drive on), for a class: read only, for a manoeuvre's body checks
   *  (posePlan.ts bodyFits). */
  rawCells(cls: NavClass): Uint8Array { return this.raw[cls]; }
  /** Like `passableRaw`, but for the storage pads: the ground under (x, z) is fit to drive on, if not for a pad's
   *  cells round it (the nav's metre cells take in up to a metre more than the pad and its margin). A machine
   *  working at the pads checks it against their own footprints instead (Forklift.poseRig). */
  passableBare(x: number, z: number, cls: NavClass): boolean {
    const [cx, cz] = this.cellOf(x, z);
    if (cx < 0 || cz < 0 || cx >= NW || cz >= NH) return false;
    const i = this.ci(cx, cz);
    if (this.raw[cls][i]) return true;
    if (this.hard[i] & (cls === 0 ? 1 : 2)) return false;
    const tz = cz - (LOT.z0 - NAV.z0), t = this.terrain;
    const range = tz >= 0 && tz < TW && cx < TW - 1 && tz < 88 ? t.cellRange(cx, tz) : 0;
    return range < (cls === 0 ? 0.95 : cls === 1 ? 0.5 : 1.0);
  }
  /** Why cell `i` is or is not passable for a class (read-only; for the passability overlay and probes):
   *  0 passable, 1 static blocker (fence, sheds, pads, crane base, stands), 2 ground too uneven (cut faces,
   *  pit edges, spoil piles), 3 free itself but within a vehicle's one-cell margin of a 1 or 2. */
  why(i: number, cls: NavClass): 0 | 1 | 2 | 3 {
    if (this.pass[cls][i]) return 0;
    if (this.stat[i] & (cls === 0 ? 1 : 2)) return 1;
    return this.raw[cls][i] ? 3 : 2;
  }
  /** The way out of the pocket `start` stands in (the cells the last search closed, generation `gen`) over ground fit to
   *  drive on (raw), to the nearest passable cell beyond it, as cell centres; or null. Only through the margin of
   *  ground too steep (its cells away from anything static: the margin round a prop or a wall stays), at most
   *  POCKET_OUT cells, never into `avoid` nor across its corners. Vehicles only: people have no margin. Climbing
   *  (`climb`, a tracked machine boxed in): down or up a cut of up to CLIMB_MAX too, from anywhere in its pocket
   *  however big, at most CLIMB_OUT cells. */
  private pocketExit(start: number, cls: NavClass, gen: number, avoid?: Uint8Array): V2[] | null {
    const raw0 = this.raw[cls], p = this.pass[cls], bit = cls === 0 ? 1 : 2, t = this.terrain;
    // (climbing: a cut up to CLIMB_MAX across is ground to go down too, nothing static ever)
    const climb = this.climb && cls === 2;
    const raw = (i: number) => {
      if (raw0[i]) return true;
      if (!climb || (this.hard[i] & 2)) return false;
      const cx = i % NW, tz = ((i / NW) | 0) - (LOT.z0 - NAV.z0);
      return (tz >= 0 && tz < TW && cx < TW - 1 && tz < 88 ? t.cellRange(cx, tz) : 0) < CLIMB_MAX;
    };
    const clearOfStatic = (cx: number, cz: number) => {
      for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) {
        const nx = cx + dx, nz = cz + dz;
        if (nx >= 0 && nz >= 0 && nx < NW && nz < NH && (this.stat[nz * NW + nx] & bit)) return false;
      }
      return true;
    };
    const from = new Map<number, number>([[start, -1]]);
    let ring = [start];
    for (let d = 0; d < (climb ? CLIMB_OUT : POCKET_OUT) && ring.length; d++) {
      const next: number[] = [];
      for (const cur of ring) {
        const cx = cur % NW, cz = (cur / NW) | 0;
        for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) {
          if (!dx && !dz) continue;
          const nx = cx + dx, nz = cz + dz;
          if (nx < 0 || nz < 0 || nx >= NW || nz >= NH) continue;
          const ni = nz * NW + nx;
          if (from.has(ni) || !raw(ni) || (avoid && avoid[ni])) continue;
          const sa = cz * NW + nx, sb = nz * NW + cx;
          if (dx && dz && (!raw(sa) || !raw(sb) || (avoid && (avoid[sa] || avoid[sb])))) continue;   // no corner cutting
          if (p[ni] && this.closed[ni] !== gen) {
            const way: V2[] = [this.center(ni)];
            for (let c = cur; c !== start; c = from.get(c)!) way.unshift(this.center(c));
            return way;
          }
          if ((p[ni] && !climb) || !clearOfStatic(nx, nz)) continue;
          from.set(ni, cur); next.push(ni);
        }
      }
      ring = next;
    }
    return null;
  }
  nearestPassable(x: number, z: number, cls: NavClass, maxR = 6): V2 | null {
    const [cx, cz] = this.cellOf(x, z);
    for (let r = 0; r <= maxR; r++) {
      let best = -1, bd = 1e9;
      for (let dz = -r; dz <= r; dz++) for (let dx = -r; dx <= r; dx++) {
        if (Math.max(Math.abs(dx), Math.abs(dz)) !== r) continue;
        const nx = cx + dx, nz = cz + dz;
        if (nx < 0 || nz < 0 || nx >= NW || nz >= NH) continue;
        const i = this.ci(nx, nz);
        if (!this.pass[cls][i]) continue;
        const c = this.center(i); const d = Math.hypot(c.x - x, c.z - z);
        if (d < bd) { bd = d; best = i; }
      }
      if (best >= 0) return this.center(best);
    }
    return null;
  }

  los(ax: number, az: number, bx: number, bz: number, cls: NavClass, avoid?: Uint8Array): boolean {
    const d = Math.hypot(bx - ax, bz - az);
    const n = Math.ceil(d / 0.35);
    const p = this.pass[cls];
    for (let k = 1; k < n; k++) {
      const t = k / n;
      const [cx, cz] = this.cellOf(ax + (bx - ax) * t, az + (bz - az) * t);
      if (cx < 0 || cz < 0 || cx >= NW || cz >= NH) return false;
      const i = this.ci(cx, cz);
      if (!p[i] || (avoid && avoid[i])) return false;
    }
    return true;
  }

  /**
   * Cells a vehicle `halfW` wide cannot drive through without its path coming as close to one of `bodies` (other
   * vehicles, each its body axis from rear to front and its own half width) as Traffic.gapAhead stops for, plus half
   * a cell for a path that runs between cell centres: for routing round machines standing in the way. Built per
   * request from where they stand now; nothing is kept.
   */
  bodyMask(bodies: { ax: number; az: number; bx: number; bz: number; r: number }[], halfW: number): Uint8Array {
    const m = new Uint8Array(NW * NH);
    for (const b of bodies) {
      const R = halfW + b.r + 0.25 + 0.75;
      const cx0 = Math.max(0, Math.floor(Math.min(b.ax, b.bx) - R - NAV.x0)), cx1 = Math.min(NW - 1, Math.floor(Math.max(b.ax, b.bx) + R - NAV.x0));
      const cz0 = Math.max(0, Math.floor(Math.min(b.az, b.bz) - R - NAV.z0)), cz1 = Math.min(NH - 1, Math.floor(Math.max(b.az, b.bz) + R - NAV.z0));
      const ux = b.bx - b.ax, uz = b.bz - b.az, uu = ux * ux + uz * uz;
      for (let cz = cz0; cz <= cz1; cz++) for (let cx = cx0; cx <= cx1; cx++) {
        const px = NAV.x0 + cx + 0.5 - b.ax, pz = NAV.z0 + cz + 0.5 - b.az;
        const t = uu > 1e-9 ? Math.max(0, Math.min(1, (px * ux + pz * uz) / uu)) : 0;
        if (Math.hypot(px - ux * t, pz - uz * t) < R) m[this.ci(cx, cz)] = 1;
      }
    }
    return m;
  }

  /** Cells within any of `rects` (world rects), added to `m` if given: areas to route round. */
  rectMask(rects: { x0: number; z0: number; x1: number; z1: number }[], m = new Uint8Array(NW * NH)): Uint8Array {
    for (const r of rects) {
      const cx0 = Math.max(0, Math.floor(r.x0 - NAV.x0)), cx1 = Math.min(NW - 1, Math.ceil(r.x1 - NAV.x0) - 1);
      const cz0 = Math.max(0, Math.floor(r.z0 - NAV.z0)), cz1 = Math.min(NH - 1, Math.ceil(r.z1 - NAV.z0) - 1);
      for (let cz = cz0; cz <= cz1; cz++) for (let cx = cx0; cx <= cx1; cx++) m[this.ci(cx, cz)] = 1;
    }
    return m;
  }
  /** The whole grid, as a world rect (for a region with no bound). */
  get bounds() { return { x0: NAV.x0, z0: NAV.z0, x1: NAV.x1, z1: NAV.z1 }; }
  /** Whether (x,z) lies in a bodyMask. */
  masked(m: Uint8Array, x: number, z: number): boolean {
    const cx = Math.floor(x - NAV.x0), cz = Math.floor(z - NAV.z0);
    return cx >= 0 && cz >= 0 && cx < NW && cz < NH && m[cz * NW + cx] === 1;
  }

  /**
   * The cells a vehicle of class `cls` can reach from any of `seeds` without leaving `bound` (world rect): a
   * 4-connected flood fill over passable cells, for choosing a goal that can actually be driven to (ground the
   * terrain has made passable can still be cut off: a spoil pile spreading round it) instead of finding out from a
   * failed path search. Seeds that are not passable themselves start nothing; `avoid` (bodyMask) closes more cells.
   * Read-only; nothing is kept.
   */
  region(seeds: V2[], cls: NavClass, bound: { x0: number; z0: number; x1: number; z1: number }, avoid?: Uint8Array): (x: number, z: number) => boolean {
    const p = this.pass[cls];
    const cx0 = Math.max(0, Math.floor(bound.x0 - NAV.x0)), cx1 = Math.min(NW - 1, Math.floor(bound.x1 - NAV.x0) - 1);
    const cz0 = Math.max(0, Math.floor(bound.z0 - NAV.z0)), cz1 = Math.min(NH - 1, Math.floor(bound.z1 - NAV.z0) - 1);
    const bw = cx1 - cx0 + 1, bh = cz1 - cz0 + 1;
    if (bw <= 0 || bh <= 0) return () => false;
    const seen = new Uint8Array(bw * bh), q: number[] = [];
    const visit = (cx: number, cz: number) => {
      if (cx < cx0 || cx > cx1 || cz < cz0 || cz > cz1) return;
      const k = (cz - cz0) * bw + (cx - cx0);
      const i = this.ci(cx, cz);
      if (seen[k] || !p[i] || (avoid && avoid[i])) return;
      seen[k] = 1; q.push(cx, cz);
    };
    for (const s of seeds) { const [cx, cz] = this.cellOf(s.x, s.z); visit(cx, cz); }
    for (let k = 0; k < q.length; k += 2) {
      const cx = q[k], cz = q[k + 1];
      visit(cx + 1, cz); visit(cx - 1, cz); visit(cx, cz + 1); visit(cx, cz - 1);
    }
    return (x, z) => {
      const [cx, cz] = this.cellOf(x, z);
      return cx >= cx0 && cx <= cx1 && cz >= cz0 && cz <= cz1 && seen[(cz - cz0) * bw + (cx - cx0)] === 1;
    };
  }

  /** A* from (sx,sz) to (gx,gz). Returns smoothed waypoint list (excluding start) or null. `avoid` (bodyMask) closes
   *  more cells (the start excepted: a vehicle may begin next to another); a goal inside it has no path. `pocket`:
   *  whether a vehicle boxed in a pocket of a few cells may leave it over the ground itself (pocketExit). */
  find(sx: number, sz: number, gx: number, gz: number, cls: NavClass, maxExpand = 14000, avoid?: Uint8Array, pocket = true): V2[] | null {
    const p = this.pass[cls];
    let [scx, scz] = this.cellOf(sx, sz);
    let [gcx, gcz] = this.cellOf(gx, gz);
    scx = Math.max(0, Math.min(NW - 1, scx)); scz = Math.max(0, Math.min(NH - 1, scz));
    gcx = Math.max(0, Math.min(NW - 1, gcx)); gcz = Math.max(0, Math.min(NH - 1, gcz));
    let goal = this.ci(gcx, gcz);
    let goalPt: V2 = { x: gx, z: gz };
    if (!p[goal]) {
      const np = this.nearestPassable(gx, gz, cls, 5);
      if (!np) return null;
      const [a, b] = this.cellOf(np.x, np.z); goal = this.ci(a, b); goalPt = np;
    }
    let start = this.ci(scx, scz);
    let lead: V2 | null = null;
    if (!p[start]) {
      // standing inside an obstacle margin: begin from the nearest free cell
      const ns = this.nearestPassable(sx, sz, cls, 4);
      if (ns) { const [a, b] = this.cellOf(ns.x, ns.z); start = this.ci(a, b); lead = ns; sx = ns.x; sz = ns.z; }
    }
    if (avoid && avoid[goal]) return null;
    if (start === goal) return lead ? [lead, goalPt] : [goalPt];
    const gen = ++this.curGen;
    const heap = this.heap; heap.clear();
    this.g[start] = 0; this.gen[start] = gen; this.par[start] = -1;
    const hx = goal % NW, hz = (goal / NW) | 0;
    const H = (i: number) => { const dx = Math.abs((i % NW) - hx), dz = Math.abs(((i / NW) | 0) - hz); return dx + dz - 0.586 * Math.min(dx, dz); };
    heap.push(start, H(start));
    let expanded = 0, found = false;
    const roadCost = cls === 0 ? 1.5 : 0.85;
    while (heap.n > 0) {
      const cur = heap.pop();
      if (this.closed[cur] === gen) continue;
      this.closed[cur] = gen;
      if (cur === goal) { found = true; break; }
      if (++expanded > maxExpand) break;
      const cx = cur % NW, cz = (cur / NW) | 0;
      for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) {
        if (!dx && !dz) continue;
        const nx = cx + dx, nz = cz + dz;
        if (nx < 0 || nz < 0 || nx >= NW || nz >= NH) continue;
        const ni = nz * NW + nx;
        if ((!p[ni] || (avoid && avoid[ni])) && ni !== goal) continue;
        if (dx && dz && (!p[cz * NW + nx] || !p[nz * NW + cx] || (avoid && (avoid[cz * NW + nx] || avoid[nz * NW + cx])))) continue; // no corner cutting
        const step = (dx && dz ? 1.4142 : 1) * (this.road[ni] ? roadCost : 1);
        const ng = this.g[cur] + step;
        if (this.gen[ni] !== gen || ng < this.g[ni]) {
          this.gen[ni] = gen; this.g[ni] = ng; this.par[ni] = cur;
          heap.push(ni, ng + H(ni));
        }
      }
    }
    if (!found) {
      // (the search ran out within a few cells: it stands in a pocket the margin closes all round — a machine on a mound
      // of the soil it dug from round itself. Out of it over the ground itself to the nearest cell beyond, and on)
      if (!pocket || cls === 0 || (expanded > POCKET_CELLS && !(this.climb && cls === 2))) return null;
      const out = this.pocketExit(start, cls, gen, avoid);
      const last = out && out[out.length - 1];
      const rest = last && this.find(last.x, last.z, gx, gz, cls, maxExpand, avoid, false);
      return rest ? [...(lead ? [lead] : []), ...out!, ...rest] : null;
    }
    const cells: number[] = [];
    for (let c = goal; c !== -1; c = this.par[c]) cells.push(c);
    cells.reverse();
    const raw = cells.map((c) => this.center(c));
    raw[raw.length - 1] = goalPt;
    // string pulling
    const out: V2[] = [];
    let ax = sx, az = sz, k = 0;
    while (k < raw.length - 1) {
      let far = k + 1;
      for (let m = raw.length - 1; m > k + 1; m--) {
        if (this.los(ax, az, raw[m].x, raw[m].z, cls, avoid)) { far = m; break; }
      }
      out.push(raw[far]); ax = raw[far].x; az = raw[far].z; k = far;
    }
    if (!out.length) out.push(goalPt);
    if (lead) out.unshift(lead);
    return out;
  }
}

// ------------------------------------------------------------------ Road tiles
export const DX = [1, 0, -1, 0], DZ = [0, 1, 0, -1];
export const dirOf = (dx: number, dz: number) => (dx > 0 ? 0 : dz > 0 ? 1 : dx < 0 ? 2 : 3);

export class RoadNet {
  kind = new Uint8Array(ROAD_W * ROAD_H);
  /** Planned (under construction) tiles: 1 planned, 2 graded, 3 compacted. */
  plan = new Uint8Array(ROAD_W * ROAD_H);
  load = new Float32Array(ROAD_W * ROAD_H); // congestion estimate (stopped vehicles)
  version = 0;
  private g = new Float32Array(ROAD_W * ROAD_H * 4);
  private par = new Int32Array(ROAD_W * ROAD_H * 4);
  private gen = new Uint32Array(ROAD_W * ROAD_H * 4);
  private closed = new Uint32Array(ROAD_W * ROAD_H * 4);
  private curGen = 1;
  private heap = new Heap(ROAD_W * ROAD_H * 16);

  ti(i: number, j: number) { return j * ROAD_W + i; }
  at(i: number, j: number): RoadKind { return i < 0 || j < 0 || i >= ROAD_W || j >= ROAD_H ? 0 : (this.kind[j * ROAD_W + i] as RoadKind); }
  set(i: number, j: number, k: RoadKind) { this.kind[this.ti(i, j)] = k; this.version++; }

  /**
   * Directional A*: start at tile s moving in sDir, end at goal entering with gDir (or any).
   * cityOnly restricts to city tiles (ambient traffic); noUturn never turns round in the road (driving on instead).
   */
  find(si: number, sj: number, sDir: number, gi: number, gj: number, gDir: number, cityOnly = false, noUturn = false): [number, number][] | null {
    if (!this.at(si, sj) || !this.at(gi, gj)) return null;
    const gen = ++this.curGen;
    const heap = this.heap; heap.clear();
    const S = (this.ti(si, sj) << 2) | sDir;
    this.g[S] = 0; this.gen[S] = gen; this.par[S] = -1;
    const H = (t: number) => (Math.abs((t % ROAD_W) - gi) + Math.abs(((t / ROAD_W) | 0) - gj)) * 0.8;
    heap.push(S, H(this.ti(si, sj)));
    let goalState = -1, n = 0;
    while (heap.n > 0) {
      const st = heap.pop();
      if (this.closed[st] === gen) continue;
      this.closed[st] = gen;
      const t = st >> 2, d = st & 3;
      const ti = t % ROAD_W, tj = (t / ROAD_W) | 0;
      if (ti === gi && tj === gj && (gDir < 0 || d === gDir) && st !== S) { goalState = st; break; }
      if (ti === gi && tj === gj && (gDir < 0 || d === gDir) && st === S) { goalState = st; break; }
      if (++n > 9000) break;
      for (let k = 0; k < 4; k++) {
        const nd = (d + [0, 1, 3, 2][k]) & 3;
        const ni = ti + DX[nd], nj = tj + DZ[nd];
        const kind = this.at(ni, nj);
        if (!kind) continue;
        if (cityOnly && kind !== 1) continue;
        const nt = this.ti(ni, nj);
        let c = kind === 1 ? 0.8 : kind === 3 ? 1.3 : 1.0;
        c += this.load[nt] * 1.2;
        if (k === 1 || k === 2) c += 0.35;
        if (k === 3) { if (noUturn) continue; c += 25; }
        const ns = (nt << 2) | nd;
        const ng = this.g[st] + c;
        if (this.gen[ns] !== gen || ng < this.g[ns]) {
          this.gen[ns] = gen; this.g[ns] = ng; this.par[ns] = st;
          heap.push(ns, ng + H(nt));
        }
      }
    }
    if (goalState < 0) return null;
    const out: [number, number][] = [];
    for (let s = goalState; s !== -1; s = this.par[s]) { const t = s >> 2; out.push([t % ROAD_W, (t / ROAD_W) | 0]); }
    out.reverse();
    return out;
  }

  /** Convert a tile path to lane-offset waypoints (right-hand traffic). */
  toPoints(tiles: [number, number][], startDir: number): V2[] {
    const pts: V2[] = [];
    for (let k = 0; k < tiles.length; k++) {
      const [i, j] = tiles[k];
      const din = k > 0 ? dirOf(i - tiles[k - 1][0], j - tiles[k - 1][1]) : startDir;
      const dout = k < tiles.length - 1 ? dirOf(tiles[k + 1][0] - i, tiles[k + 1][1] - j) : din;
      const off = laneOffsetFor(this.at(i, j));
      const cx = tileCx(i), cz = tileCz(j);
      // right vector of direction d: (-dz, dx)
      const rIn = { x: -DZ[din], z: DX[din] }, rOut = { x: -DZ[dout], z: DX[dout] };
      if (din === dout) pts.push({ x: cx + rIn.x * off, z: cz + rIn.z * off });
      else if (((din + 2) & 3) === dout) { // U-turn
        pts.push({ x: cx + rIn.x * off + DX[din] * 1.5, z: cz + rIn.z * off + DZ[din] * 1.5 });
        pts.push({ x: cx + rOut.x * off + DX[din] * 1.5, z: cz + rOut.z * off + DZ[din] * 1.5 });
      } else pts.push({ x: cx + (rIn.x + rOut.x) * off, z: cz + (rIn.z + rOut.z) * off });
    }
    return pts;
  }
  toJSON() { return { kind: Array.from(this.kind), plan: Array.from(this.plan) }; }
  loadJSON(d: { kind: number[]; plan: number[] }) { this.kind.set(d.kind); this.plan.set(d.plan); this.version++; }
}
