// Earthworks: excavation pits (dig ordering, excavator stands, truck spots),
// soil stockpile, site preparation, backfill and player-planned road building.
import type { World } from './world.ts';
import { LOT, TRUCK_SOIL_CAP, DUMP_FEE } from './config.ts';
import { TW, TH, SURF } from './terrain.ts';
import type { BuildingDef } from './layout.ts';
import { bRect, BUILDINGS, PLOT_D_ROUGH, tileCx, tileCz, zoneById, ZONES } from './layout.ts';
import type { Task } from './tasks.ts';
import type { Rect } from '../core/math.ts';
import { F } from './building.ts';
import { LAG, quantizeLagDepth } from './lagging.ts';
import { excavatorDumpReach } from './earthmoverGeometry.ts';

/** Thinnest part of the stockpile still worth a bucket (m): a film thinner than this stays on the ground. */
export const SCOOP_MIN_H = 0.12;
/** From the loader's centre to the middle of its bucket's cutting edge, bucket down on the ground (m). */
export const LOADER_REACH = 3.4;
/** How far the bucket is pushed into the face past its toe (m). */
export const CROWD_IN = 1.4;
/** Room between the bucket and the toe when the loader lines up square to the face (m), nearest first: further
 *  back when something stands right in front of the face. */
const SCOOP_APPROACH = [1.0, 2.0, 3.0];
/** Where the loader may stand to work the stockpile: its area plus the open ground south of it, between R3 and the
 *  fence (x 52–62, z 8–15: nothing else uses it). The area is narrower than a loader working a face needs (stand,
 *  body and tail come to some 8 m in front of the toe), so in practice it works the pile's south face from there. */
const STOCK_WORK = { x0: 53, z0: 8, x1: 63, z1: 43 };
/** Angle of repose of loose spoil, as the height difference between neighbouring 1 m grid points (≈ 37°): what
 *  the face slumps back to as its toe is cut away. */
export const REPOSE = 0.75;
/** Shallow pits, lane retreat (Pit.setLanes, laneStand): the widest lane (m); how far behind the farthest soil left in
 *  its lane the excavator stands, and at least how far back it moves each time along a lane; how far outside the edge
 *  the trucks come in over it goes to dig the last strip along it; how far ahead of its stand soil must lie for it to
 *  dig it (never behind it: that is what cut it off on islands of its own making), and the nearest it digs (lifting
 *  out of a ground-beam trench closer than that, the stick grazed the edge: excavator-clip.test.ts). */
const LANE_MAX = 10, STAND_BACK = 4.6, STAND_STEP = 4.0, OUT_MAX = 4.5, AHEAD_MIN = 0.8, LANE_RMIN = 3.6;
/** Soil thinner than this the loader drives on (m): the stand and the way in to the face may be on it. */
export const DRIVE_ON = 0.3;
/**
 * The stockpile as the bulldozer builds it up (docs/EARTHWORK.md §2): on PILE_BASE, from 1 m off R3's edge to the east
 * fence and from z 24 to the north fence, without retaining walls, so standing at REPOSE on the west, east and north;
 * on the south, where trucks tip, a ramp the bulldozer pushes the tipped soil up (PUSH_SLOPE, ≈ 29°: steeper than it
 * climbs, loose spoil slumps back to); on top a level bench PILE_TOP_W wide, the bulldozer's working width (its blade
 * is 3.55 m). Its height and capacity follow from that.
 */
export const PILE_BASE: Rect = { x0: 53, z0: 24, x1: 63, z1: 43 };
export const PUSH_SLOPE = 0.55;
const PILE_TOP_W = 3.8;
export const PILE_H = ((PILE_BASE.x1 - PILE_BASE.x0 - PILE_TOP_W) / 2) * REPOSE;
/** The middle of the bench (x), the line the bulldozer drives along on top. */
export const PILE_MID = (PILE_BASE.x0 + PILE_BASE.x1) / 2;
/** Height of the full stockpile at (x, z) (m): the most soil stands there once the bulldozer has pushed it up. With
 *  `foot`, of one built up as far south as that (the foot of its ramp there): the site's pile at the start. */
export function pileEnvelope(x: number, z: number, foot = PILE_BASE.z0): number {
  const b = PILE_BASE;
  return Math.max(0, Math.min(PILE_H, REPOSE * (x - b.x0), REPOSE * (b.x1 - x), PUSH_SLOPE * (z - foot), REPOSE * (b.z1 - z)));
}
/** The top of the ramp (z): the bench starts there. Soil trucks have tipped lies south of it, at the ramp's foot. */
export const RAMP_TOP = PILE_BASE.z0 + PILE_H / PUSH_SLOPE;
/** How far north along the bench the bulldozer's blade goes (z): to just short of the north end, where the pile
 *  falls away to the fence at its angle of repose (the soil it lays there slumping down that slope). */
export const BENCH_END = PILE_BASE.z1 - PILE_H / REPOSE - 0.4;
/** Half the width of ground the bulldozer's blade works pushing the pile up (m): its 3.55 m blade and what spills
 *  off its ends. Over the bench's top, so the pile's sides slump from its edges to their angle of repose. */
export const PUSH_HALF = 2.05;
/** What the full stockpile holds (m³), measured the way stockVolume measures it (grid points, 1 m apart). */
export const PILE_VOLUME = (() => {
  let v = 0;
  for (let z = Math.ceil(PILE_BASE.z0); z <= PILE_BASE.z1; z++) for (let x = PILE_BASE.x0; x <= PILE_BASE.x1; x++) v += pileEnvelope(x, z);
  return v;
})();
/** Where trucks back up to the pile to tip (x): its middle, where the bulldozer pushes it up. One lane only: the pile
 *  is 10 m wide, east of its middle is the loader's bay (LOADER_WAIT), and a load tipped west of it spreads to the
 *  edge of the stockpile area (the R3 side) before the bulldozer can get it up. */
export const DUMP_LANES = [57.8];
/** Lanes the bulldozer pushes tipped soil up the ramp along (x), the blade 3.55 m wide: over the dump lane and
 *  west of it (where the tipped soil spreads), clear of the loader's bay. */
export const PUSH_LANES = [57.8, 56.7, 55.6];
/** How far past the toe the bucket may be pushed along the ground scraping up a thin layer (m), the front wheels
 *  staying off the pile. */
export const SCRAPE_MAX = 4.0;
/**
 * The stockpile's working face is one machine's at a time (docs/TRAFFIC.md P4): a truck backing up to tip, or the
 * loader driving in to scoop (the area is about a loader's length wide, and both work its south face). Trucks
 * book it before setting off for the stockpile (P2), the loader before driving in.
 */
export const STOCK_FACE = 'stand:stock';
/** Book the stockpile face for `v` (queuing for it if `queue`), keeping it in its held locks. True when held. */
export function takeStockFace(w: World, v: { id: number; held: string[] }, queue = true): boolean {
  const l = w.locks.get(STOCK_FACE, 1);
  if (!queue && !l.holders.includes(v.id) && (l.holders.length || (l.queue.length && l.queue[0] !== v.id))) return false;
  if (!w.locks.acquire(STOCK_FACE, v.id)) return false;
  if (!v.held.includes(STOCK_FACE)) v.held.push(STOCK_FACE);
  return true;
}
/** Whether `v` holds the stockpile face or is queued for it. */
export function onStockFace(w: World, v: { id: number; held: string[] }): boolean {
  return v.held.includes(STOCK_FACE) || w.locks.queuePos(STOCK_FACE, v.id) >= 0;
}
/** Hand the stockpile face back (and leave its queue). */
export function freeStockFace(w: World, v: { id: number; held: string[] }) {
  w.locks.release(STOCK_FACE, v.id);
  const i = v.held.indexOf(STOCK_FACE); if (i >= 0) v.held.splice(i, 1);
}
/** Where the loader waits at the stockpile for soil to arrive (its home bay): east of the dump trucks' way in and
 *  of their reversing lane to the dump stand (x ≈ 57.8), and south of the bulldozer's spreading lanes. */
export const LOADER_WAIT = { x: 61.5, z: 18 };
/** How far behind its stand the loader's tail reaches (m), checked on drivable ground with the nav's one-cell
 *  vehicle margin on top (half the loader's 7.2 m length). */
const LOADER_TAIL = 2.6;
/** A dump truck's body axis, either side of its centre (m: its half length less its half width, as Traffic.gapAhead
 *  models it), and how far a loading truck's axis keeps from the way in to the holding bay (two half widths, the
 *  0.25 m Traffic.gapAhead allows and as much again): the next truck gets to the bay past it. */
const SPOT_AXIS = 3.05, SPOT_CLEAR = 3.0;
/** A dump truck's half length (m): none of its body (corners at ±SPOT_LEN, ±its half width) on a road. */
const SPOT_LEN = 4.3;
/** How far past the holding point a truck waiting there reaches (m: its nose, stopped some 0.6 m short of it). */
const HOLD_NOSE = 3.0;
/** What a truck's way onto a loading spot and off it costs (Pit.truckSpot): null where it has none; `down`: backed all
 *  the way down to it. */
type SpotCost = (s: { x: number; z: number; yaw: number }) => { cost: number; down: boolean } | null;
/** How many of the loading spots a truck fits on Pit.truckSpot weighs by a truck's way onto and off each. */
const SPOT_TRIES = 32;
function segDist(px: number, pz: number, ax: number, az: number, bx: number, bz: number): number {
  const vx = bx - ax, vz = bz - az, l2 = vx * vx + vz * vz;
  const t = l2 > 0 ? Math.max(0, Math.min(1, ((px - ax) * vx + (pz - az) * vz) / l2)) : 0;
  return Math.hypot(px - ax - vx * t, pz - az - vz * t);
}

export interface RetainingPile { x: number; z: number; horiz: boolean; inward: number; driven: number }
export interface LaggingBay { x: number; z: number; horiz: boolean; inward: number; len: number; depth: number; wx: number; wz: number }

export class Pit {
  b: string;
  rect: Rect;
  depth: number;
  shallow: boolean;
  zone: string;
  verts: number[] = [];
  rank: number[] = [];
  /** Each excavator's trucks' loading spot; `lined`: a truck backs onto it and drives off it lined up (truckSpot);
   *  `down`: backing onto it all the way down the way in, turned round above it (a pit too tight to turn round in). */
  spots: Record<number, { x: number; z: number; yaw: number; lined?: boolean; down?: boolean }> = {};
  loading: Record<number, number> = {};
  totalVol = 0;
  done = false;
  anchor: { x: number; z: number };
  entry: { x: number; z: number };
  retX = 1;
  retZ = 0;
  /** Shallow pits, lane retreat (all set up from the layout, not saved): `along` is measured from the edge the
   *  trucks come in over (`edgeA`, in metres along `retX`/`retZ`), into the pit; the lanes run along it, `laneN`
   *  of them `laneW` wide from `laneP0` across it; `laneOrder[lane]` is the order they are dug in. */
  edgeA = 0;
  laneN = 1;
  laneW = 1;
  laneP0 = 0;
  laneOrder: number[] = [0];
  /** Shallow pit dug in lanes (lane retreat, setLanes): its trucks turn round outside it and back straight in. False:
   *  a pit the trucks drive into to turn round in, dug in bands across it from the far side back to where they come
   *  in (lanes beside the one they come in on leave them no room to turn: docs/EARTHWORK.md §1). */
  lanes = false;
  rampZ = 0;   // centre line of the access ramp (0 = no ramp)
  /** Deep-pit soldier piles and timber lagging bays (empty for shallow pits). */
  piles: RetainingPile[] = [];
  bays: LaggingBay[] = [];
  wallVer = 0;

  constructor(w: World, def: BuildingDef) {
    const p = def.pit!;
    this.b = def.id;
    this.rect = { x0: p.x0, z0: p.z0, x1: p.x1, z1: p.z1 };
    this.depth = p.depth;
    this.shallow = !p.ramp;
    this.zone = def.id === 'C' ? 'pitC' : def.id === 'D' ? 'plotD' : 'pit' + def.id;
    // ramp pits: bottom of the ramp; shallow pits: where their zone is entered (dig outward from it)
    const zp = zoneById.get(this.zone)?.pose;
    this.anchor = p.ramp ? { x: p.ramp.xBottom - 0.5, z: (p.ramp.z0 + p.ramp.z1) / 2 } : zp ? { x: zp.x, z: zp.z } : { x: (p.x0 + p.x1) / 2, z: p.z1 + 2.5 };
    // where vehicles arrive: the top of the ramp (reachable even before the ramp is cut), or the
    // first point of the zone's way in that lies outside the pit
    const zEntry = zoneById.get(this.zone)?.entries[0]?.pts.find((q) => q.x < p.x0 || q.x > p.x1 || q.z < p.z0 || q.z > p.z1);
    this.entry = p.ramp ? { x: p.ramp.xTop + 1.5, z: (p.ramp.z0 + p.ramp.z1) / 2 } : zEntry ? { x: zEntry.x, z: zEntry.z } : this.anchor;
    if (p.ramp) this.rampZ = (p.ramp.z0 + p.ramp.z1) / 2;
    // retreat axis: unit vector from entrance anchor toward pit centre (far side -> entrance)
    {
      const cx = (p.x0 + p.x1) / 2, cz = (p.z0 + p.z1) / 2;
      const dx = cx - this.anchor.x, dz = cz - this.anchor.z, len = Math.hypot(dx, dz) || 1;
      this.retX = dx / len; this.retZ = dz / len;
    }
    if (this.shallow) {
      // (lanes where the trucks stop outside the pit, at its anchor; bands where they drive in to it to turn round)
      const a = this.anchor;
      this.lanes = !(a.x > p.x0 && a.x < p.x1 && a.z > p.z0 && a.z < p.z1);
      if (this.lanes) this.setLanes(p);
      else this.edgeA = a.x * this.retX + a.z * this.retZ;
    }
    const T = w.terrain;
    const br = bRect(def);
    const xs: number[] = [def.x0]; for (const bx of def.bayX) xs.push(xs[xs.length - 1] + bx);
    const zs: number[] = [def.z0]; for (const bz of def.bayZ) zs.push(zs[zs.length - 1] + bz);
    for (let vz = 0; vz < TH; vz++) for (let vx = 0; vx < TW; vx++) {
      const x = vx + LOT.x0, z = vz + LOT.z0;
      if (x <= p.x0 || x >= p.x1 || z <= p.z0 || z >= p.z1) continue;
      const i = vz * TW + vx;
      let f = def.groundY - p.depth;
      let r: number;
      if (p.ramp && z >= p.ramp.z0 && z <= p.ramp.z1 && x >= p.ramp.xBottom) {
        f = def.groundY - p.depth * Math.min(1, (p.ramp.xTop - x) / (p.ramp.xTop - p.ramp.xBottom));
        r = -1000 + (p.ramp.xTop - x);
      } else {
        // ground-beam trenches along interior column grid lines (0.32 m deeper than pit floor: < 0.5 m so vehicles can cross)
        const inB = x >= br.x0 + 0.4 && x <= br.x1 - 0.4 && z >= br.z0 + 0.4 && z <= br.z1 - 0.4;
        if (inB) {
          const onX = xs.slice(1, -1).some((gx) => Math.abs(x - gx) <= 0.51);
          const onZ = zs.slice(1, -1).some((gz) => Math.abs(z - gz) <= 0.51);
          if (onX || onZ) f -= 0.32;
        }
        if (this.shallow && !this.lanes) {
          // bands (~2.5 m) across the pit from the far side back toward the entrance, serpentine: undug ground stays one
          // connected region without crawling back across the full width on every 1 m slice
          const along = this.alongOf(x, z), perp = this.perpOf(x, z), band = Math.floor(along / 2.5);
          r = -band * 100 + ((band & 1) ? -perp : perp);
        } else if (this.shallow) {
          // lane retreat: lane by lane (the trucks' own lane last), each from its far end back to the edge the
          // trucks come in over; across a lane, its middle first
          const lane = this.laneAt(this.perpOf(x, z));
          r = this.groupOf(x, z) * 10000 - this.alongOf(x, z) * 10 + Math.abs(this.perpOf(x, z) - this.laneMid(lane)) * 0.01;
        } else r = Math.hypot(x - this.anchor.x, z - this.anchor.z);
      }
      T.floor[i] = f;
      this.verts.push(i); this.rank.push(r);
      this.totalVol += Math.max(0, T.h[i] - f);
    }
    // sort by rank (dig order)
    const order = this.verts.map((v, k) => k).sort((a, b) => this.rank[a] - this.rank[b]);
    this.verts = order.map((k) => this.verts[k]);
    this.rank = order.map((k) => this.rank[k]);
    // deep pits get perimeter H-beam soldier piles + lagging bays (skipping the ramp opening)
    if (!this.shallow) {
      const r = this.rect;
      const sides: [number, number, number, number][] = [[r.x0, r.z0, r.x1, r.z0], [r.x0, r.z1, r.x1, r.z1], [r.x0, r.z0, r.x0, r.z1], [r.x1, r.z0, r.x1, r.z1]];
      for (const [x0, z0, x1, z1] of sides) {
        const L = Math.hypot(x1 - x0, z1 - z0), n = Math.round(L / 2);
        const horiz = z0 === z1;
        const inward = horiz ? (z0 === r.z0 ? 1 : -1) : (x0 === r.x0 ? 1 : -1);
        for (let k = 0; k <= n; k++) {
          const t = k / n, x = x0 + (x1 - x0) * t, z = z0 + (z1 - z0) * t;
          if (this.zone === 'pitC' && !horiz && x0 === r.x1 && z > 18.4) continue;
          const px = horiz ? x : x + inward * 0.95, pz = horiz ? z + inward * 0.95 : z;
          this.piles.push({ x: px, z: pz, horiz, inward, driven: 0 });
          if (k < n) {
            const nx = x0 + (x1 - x0) * ((k + 1) / n), nz = z0 + (z1 - z0) * ((k + 1) / n);
            if (this.zone === 'pitC' && !horiz && x0 === r.x1 && nz > 18.4) continue;
            const mx = horiz ? (x + nx) / 2 : px, mz = horiz ? pz : (z + nz) / 2;
            const len = horiz ? Math.abs(nx - x) : Math.abs(nz - z);
            // worker stands outside the pit edge just behind the guard rail to slide lagging planks down
            const wx = horiz ? mx : x - inward * 1.1, wz = horiz ? z - inward * 1.1 : mz;
            this.bays.push({ x: mx, z: mz, horiz, inward, len, depth: 0, wx, wz });
          }
        }
      }
    }
  }
  /** Current excavated depth (m below grade) right beside lagging bay `bay`. */
  bayExcDepth(w: World, bay: LaggingBay): number {
    const sx = bay.horiz ? bay.x : bay.x + bay.inward * 1.5;
    const sz = bay.horiz ? bay.z + bay.inward * 1.5 : bay.z;
    return Math.max(0, Math.min(this.depth, -w.terrain.heightAt(sx, sz)));
  }
  /** Match all soldier piles & lagging depths to the current (pre-dug) terrain (scenario setup / legacy load). */
  syncWalls(w: World, pilesDone = true) {
    for (const p of this.piles) p.driven = pilesDone ? 1 : 0;
    for (const bay of this.bays) bay.depth = pilesDone ? quantizeLagDepth(this.bayExcDepth(w, bay), this.depth) : 0;
    this.wallVer++;
  }
  /** True when a vertex near a retaining wall is already >1.6 m deeper than the installed lagging there (natural bottleneck). */
  laggingBlocks(w: World, vx: number, vz: number, depthNow: number): boolean {
    if (this.shallow || !this.bays.length || depthNow < 1.6) return false;
    for (const bay of this.bays) {
      if (bay.depth + 1.6 >= depthNow) continue;
      const dist = bay.horiz
        ? (Math.abs(vx - bay.x) <= bay.len / 2 + 0.6 ? Math.abs(vz - bay.z) : 99)
        : (Math.abs(vz - bay.z) <= bay.len / 2 + 0.6 ? Math.abs(vx - bay.x) : 99);
      if (dist <= 2.6) return true;
    }
    return false;
  }
  /** Is any soil left in the pit that may not be dug yet, the lagging boards not down far enough beside it
   *  (laggingBlocks)? The excavator then waits for the laborers to set them (docs/FOUNDATION.md). */
  laggingHolds(w: World): boolean {
    const T = w.terrain;
    for (const i of this.verts) {
      if (T.h[i] - T.floor[i] <= 0.03) continue;
      if (this.laggingBlocks(w, (i % TW) + LOT.x0, ((i / TW) | 0) + LOT.z0, Math.max(0, -T.h[i]))) return true;
    }
    return false;
  }
  remaining(w: World): number {
    let v = 0; const T = w.terrain;
    for (const i of this.verts) { const e = T.h[i] - T.floor[i]; if (e > 0.02) v += e; }
    return v;
  }
  progress(w: World) { return this.totalVol > 0 ? Math.max(0, Math.min(1, 1 - this.remaining(w) / this.totalVol)) : 1; }
  /** Pre-excavate a fraction of the pit (scenario setup). */
  predig(w: World, frac: number) {
    const T = w.terrain;
    const n = Math.floor(this.verts.length * frac);
    for (let k = 0; k < n; k++) { const i = this.verts[k]; T.h[i] = T.floor[i]; }
    T.markDirty(0, 0, TW - 1, TH - 1);
  }
  /** True for vertices belonging to the backfill margin around building rect `br`. */
  isMargin(br: Rect, x: number, z: number): boolean {
    if (this.shallow) return x <= br.x0 + 0.1 || x >= br.x1 - 0.1 || z <= br.z0 + 0.1 || z >= br.z1 - 0.1;
    return x < br.x0 - 0.4 || x > br.x1 + 0.4 || z < br.z0 - 0.4 || z > br.z1 + 0.4;
  }
  /** Pre-backfill the margin around the building (scenario setup for completed foundations). */
  backfillNow(w: World, br: Rect) {
    const T = w.terrain;
    for (const i of this.verts) {
      const x = (i % TW) + LOT.x0, z = ((i / TW) | 0) + LOT.z0;
      if (this.isMargin(br, x, z)) { T.floor[i] = NaN; T.h[i] = 0; }
    }
    T.markDirty(0, 0, TW - 1, TH - 1);
  }
  /** Lowest-rank undug vertex within reach annulus of (x,z), avoiding own footprint and walls awaiting lagging, and
   *  (`reach`) those the excavator's bucket does not get to cleanly from there (see Excavator.digAngle). */
  digTarget(w: World, x: number, z: number, rMin = 3.2, rMax = 7.2, reach?: (vx: number, vz: number) => boolean): number {
    const T = w.terrain;
    if (this.shallow && !this.lanes) {
      // (bands: only ahead of the stand, farther from the entrance, never behind it: digging round itself, from a
      // stand with nothing left ahead, left it on an island it then could not get off, docs/EARTHWORK.md §9)
      const sa = this.alongOf(x, z);
      for (let k = 0; k < this.verts.length; k++) {
        const i = this.verts[k];
        if (T.h[i] - T.floor[i] <= 0.03) continue;
        const vx = (i % TW) + LOT.x0, vz = ((i / TW) | 0) + LOT.z0, d = Math.hypot(vx - x, vz - z);
        if (d < rMin || d > rMax || (reach && !reach(vx, vz))) continue;
        if (this.alongOf(vx, vz) >= sa - 1.5) return i;
      }
      return -1;
    }
    const standAlong = this.shallow ? this.alongOf(x, z) : 0, cur = this.shallow ? this.curLane(w) : 0;
    if (this.shallow) rMin = Math.max(rMin, LANE_RMIN);
    // (standing on the lane being dug: only ahead of it; beside it, on another lane, anything in reach)
    const sp = this.shallow ? this.perpOf(x, z) : 0;
    const onCur = this.shallow && sp > this.laneP0 && sp < this.laneP0 + this.laneN * this.laneW && this.laneOrder[this.laneAt(sp)] === cur;
    // (and only from a stand next to the farthest soil left in it: from farther back it goes there first, see laneStand)
    const near = !onCur || standAlong >= this.laneFront(w, cur) - STAND_BACK - STAND_STEP - 0.5;
    for (let k = 0; k < this.verts.length; k++) {
      const i = this.verts[k];
      if (T.h[i] - T.floor[i] <= 0.03) continue;
      const vx = (i % TW) + LOT.x0, vz = ((i / TW) | 0) + LOT.z0;
      const d = Math.hypot(vx - x, vz - z);
      if (d < rMin || d > rMax) continue;
      if (this.laggingBlocks(w, vx, vz, Math.max(0, -T.h[i]))) continue;
      if (reach && !reach(vx, vz)) continue;
      if (!this.shallow) return i;
      // shallow pit, lane retreat: crumbs left in a lane already dug from wherever they are in reach; none of a lane
      // still to come (the trucks' ground); in the lane being dug, from a stand on it only what lies ahead of the
      // stand, never behind it
      const o = this.groupOf(vx, vz);
      if (o < cur) return i;
      if (o === cur && (!onCur || (near && this.alongOf(vx, vz) >= standAlong + AHEAD_MIN))) return i;
    }
    return -1;
  }
  /** Shallow pit: the lanes it is dug in (lane retreat). The retreat axis is square to the pit edge the trucks come in
   *  over (the edge nearest the anchor), pointing into the pit; across it the pit is cut into lanes at most LANE_MAX
   *  wide. The lane the trucks' way in and out runs on (its points inside the pit, else the anchor) is dug last, the
   *  others farthest from it first: until then it is the ground they come in and load on. */
  private setLanes(p: { x0: number; z0: number; x1: number; z1: number }) {
    const a = this.anchor;
    const d = [Math.abs(a.x - p.x0), Math.abs(p.x1 - a.x), Math.abs(a.z - p.z0), Math.abs(p.z1 - a.z)];
    const m = d.indexOf(Math.min(...d));
    [this.retX, this.retZ, this.edgeA] = m === 0 ? [1, 0, p.x0] : m === 1 ? [-1, 0, -p.x1] : m === 2 ? [0, 1, p.z0] : [0, -1, -p.z1];
    const ps = [this.perpOf(p.x0, p.z0), this.perpOf(p.x1, p.z1)];
    this.laneP0 = Math.min(...ps);
    const W = Math.max(...ps) - this.laneP0;
    this.laneN = Math.max(1, Math.ceil(W / LANE_MAX - 1e-6));
    this.laneW = W / this.laneN;
    const zd = zoneById.get(this.zone);
    let sp = 0, n = 0;
    for (const l of [...(zd?.entries ?? []), ...(zd?.exits ?? [])]) for (const q of l.pts) {
      if (q.x > p.x0 && q.x < p.x1 && q.z > p.z0 && q.z < p.z1) { sp += this.perpOf(q.x, q.z); n++; }
    }
    const own = this.laneAt(n ? sp / n : this.perpOf(a.x, a.z));
    const lanes = Array.from({ length: this.laneN }, (_, k) => k).sort((u, v) => Math.abs(v - own) - Math.abs(u - own) || u - v);
    this.laneOrder = new Array(this.laneN).fill(0);
    lanes.forEach((l, k) => { this.laneOrder[l] = k; });
  }
  /** Shallow pit dug in lanes: the order its lane of (x, z) is dug in. */
  groupOf(x: number, z: number): number { return this.laneOrder[this.laneAt(this.perpOf(x, z))]; }
  /** Shallow pit: how far (x, z) is into the pit from the edge the trucks come in over (negative: outside it). */
  alongOf(x: number, z: number): number { return x * this.retX + z * this.retZ - this.edgeA; }
  /** Shallow pit: where (x, z) is across the retreat axis. */
  perpOf(x: number, z: number): number { return -x * this.retZ + z * this.retX; }
  laneAt(perp: number): number { return Math.max(0, Math.min(this.laneN - 1, Math.floor((perp - this.laneP0) / this.laneW))); }
  laneMid(lane: number): number { return this.laneP0 + (lane + 0.5) * this.laneW; }
  /** The point `along` into the pit and `perp` across it. */
  atAP(along: number, perp: number): { x: number; z: number } {
    const s = along + this.edgeA;
    return { x: s * this.retX - perp * this.retZ, z: s * this.retZ + perp * this.retX };
  }
  /** Shallow pit: the dig group (groupOf) being dug: the first with soil left to speak of. Crumbs left in a
   *  lane already dug do not hold the work there: they are taken from wherever they are in reach (digTarget). -1: all dug. */
  curLane(w: World): number {
    const T = w.terrain, vol = new Array(this.laneN).fill(0);
    let first = -1;
    for (const i of this.verts) {
      const h = T.h[i] - T.floor[i];
      if (h <= 0.03) continue;
      const o = this.groupOf((i % TW) + LOT.x0, ((i / TW) | 0) + LOT.z0);
      vol[o] += h;
      if (first < 0 || o < first) first = o;
    }
    for (let o = 0; o < vol.length; o++) if (vol[o] > 0.3) return o;
    return first;
  }
  /** Shallow pit: how far into the pit the farthest soil left in dig group `group` (groupOf) lies; -1e9: none. */
  laneFront(w: World, group: number): number {
    const T = w.terrain;
    let maxA = -1e9;
    for (const i of this.verts) {
      if (T.h[i] - T.floor[i] <= 0.03) continue;
      const vx = (i % TW) + LOT.x0, vz = ((i / TW) | 0) + LOT.z0;
      if (this.groupOf(vx, vz) === group) maxA = Math.max(maxA, this.alongOf(vx, vz));
    }
    return maxA;
  }
  /** Shallow pit, lane retreat: where the excavator stands next. On the middle of the lane being dug, on ground not yet
   *  dug, STAND_BACK behind the farthest soil left in that lane, and when it already works that lane at least
   *  STAND_STEP back from where it is. It digs only what lies ahead of it (digTarget), so the ground behind it, out to
   *  the edge the trucks come in over, stays one piece: its way out and the trucks' ground. The last strip along that
   *  edge is dug from outside the pit. Where its own lane has no stand (the trucks' holding bay beside that strip), it
   *  stands beside it on a lane still to be dug and reaches across. Null: no stand at all; bestStand looks anywhere. */
  private laneStand(w: World, fromX: number, fromZ: number, exclude: { x: number; z: number }[], holdPts: { x: number; z: number; r: number }[]): { x: number; z: number } | null {
    const cur = this.curLane(w);
    if (cur < 0) return null;
    const lane = this.laneOrder.indexOf(cur), T = w.terrain;
    const maxA = this.laneFront(w, cur);
    if (maxA < -1e8) return null;
    const mid = this.laneMid(lane), ca = this.alongOf(fromX, fromZ);
    const onLane = Math.abs(this.perpOf(fromX, fromZ) - mid) < 2.5;
    let a = maxA - STAND_BACK;
    if (onLane && ca >= a && ca - a < STAND_STEP) a = ca - STAND_STEP;
    a = Math.max(a, -OUT_MAX);
    const r = this.rect, cands: { x: number; z: number; s: number }[] = [], half = this.laneW / 2;
    const add = (ap: number, pp: number, s: number, side: boolean) => {
      const { x, z } = this.atAP(ap, pp);
      if (exclude.some((e) => Math.hypot(e.x - x, e.z - z) < 6)) return;
      if (holdPts.some((h) => Math.hypot(h.x - x, h.z - z) < h.r)) return;
      if (!w.nav.passable(x, z, 2)) return;
      let hmin = 1e9, hmax = -1e9, dug = false;
      for (let k = 0; k < 8; k++) {
        const px = x + Math.cos(k * Math.PI / 4) * 1.5, pz = z + Math.sin(k * Math.PI / 4) * 1.5;
        const h = T.heightAt(px, pz);
        hmin = Math.min(hmin, h); hmax = Math.max(hmax, h);
        if (h < -0.15 && px > r.x0 && px < r.x1 && pz > r.z0 && pz < r.z1) dug = true;
      }
      if (hmax - hmin > 1.05 || (side && dug)) return;
      cands.push({ x, z, s: s + (dug ? 50 : 0) });
    };
    // on its lane: about `a` along it (moving back along it: at least 1 m back from where it stands)
    for (const da of [0, -0.75, 0.5, -1.5, 1.0, -2.25, -3]) for (const dp of [0, 1, -1, 2, -2, 3, -3]) {
      const ap = a + da;
      if (ap < -OUT_MAX - 0.01 || Math.abs(dp) > half + 0.5) continue;
      if (onLane && ca >= a && ap > ca - 1.0) continue;
      add(ap, mid + dp, Math.abs(da) * 2 + Math.abs(dp) * 1.5, false);
    }
    // beside it, level with the soil left: on a lane still to be dug (not at the edge the trucks come in over), or
    // outside the pit's side
    const far = Math.max(this.alongOf(r.x0, r.z0), this.alongOf(r.x1, r.z1));
    for (const da of [0, -1, 1, -2, 2, -3, 3]) for (const sgn of [1, -1]) for (const off of [1.5, 3, 4.5, 6]) {
      const ap = maxA + da, pp = mid + sgn * (half + off);
      const inPit = pp > this.laneP0 && pp < this.laneP0 + this.laneN * this.laneW;
      if (ap < -OUT_MAX - 0.01 || ap > far - 1 || (inPit && ap < 1.5)) continue;
      add(ap, pp, 10 + off + Math.abs(da) * 2, true);
    }
    cands.sort((u, v) => u.s - v.s);
    let tries = 0;
    for (const c of cands) {
      if (this.digTarget(w, c.x, c.z) < 0) continue;
      if (w.nav.find(fromX, fromZ, c.x, c.z, 2, 8000)) return c;
      if (++tries >= 8) break;
    }
    return null;
  }
  firstUndug(w: World): number {
    const T = w.terrain;
    for (let k = 0; k < this.verts.length; k++) { const i = this.verts[k]; if (T.h[i] - T.floor[i] > 0.03) return k; }
    return -1;
  }
  /** Is (x,z) at its finished design level? (pit floor / ramp surface inside the pit; any
   *  ground outside it). Machines may only stand and trucks only load on finished surfaces. */
  onDesign(w: World, x: number, z: number, tol: number): boolean {
    const vx = Math.round(x - LOT.x0), vz = Math.round(z - LOT.z0);
    if (vx < 0 || vz < 0 || vx >= TW || vz >= TH) return true;
    const f = w.terrain.floor[vz * TW + vx];
    if (Number.isNaN(f)) return true;
    return Math.abs(w.terrain.heightAt(x, z) - f) <= tol;
  }
  /** Still cutting the access ramp? Only the ramp's driving core counts: a few cells along its edges
   *  that are hard to reach must not keep the pit in "ramp mode" (that let the excavator work from
   *  outside the pit and carve a moat around an unreachable island). */
  rampPhase(w: World): boolean {
    if (this.shallow || !this.rampZ) return false;
    const T = w.terrain;
    for (let k = 0; k < this.verts.length && this.rank[k] < -500; k++) {
      const i = this.verts[k];
      if (T.h[i] - T.floor[i] > 0.03 && Math.abs(((i / TW) | 0) + LOT.z0 - this.rampZ) <= 1.6) return true;
    }
    return false;
  }

  /** Choose a standing position for an excavator that reaches the next frontier. */
  bestStand(w: World, fromX: number, fromZ: number, exclude: { x: number; z: number }[] = []): { x: number; z: number } | null {
    const k0 = this.firstUndug(w);
    if (k0 < 0) return null;
    const T = w.terrain;
    const cands: { x: number; z: number; s: number }[] = [];
    const r = this.rect;
    const ramp = this.rampPhase(w);
    const f0 = this.verts[k0];
    const f0Along = this.shallow ? this.alongOf((f0 % TW) + LOT.x0, ((f0 / TW) | 0) + LOT.z0) : 0;
    const frontAlong = this.shallow ? (Math.floor(f0Along / 2.5) + 1) * 2.5 : 0;
    // keep excavator stands clear of this pit's truck holding bay(s) and immediate ramp approach
    const holdPts: { x: number; z: number; r: number }[] = [];
    for (const en of zoneById.get(this.zone)?.entries ?? []) {
      if (en.hold === undefined) continue;
      holdPts.push({ x: en.pts[en.hold].x, z: en.pts[en.hold].z, r: this.shallow ? 4.5 : 5.8 });
      if (!this.shallow) {
        if (en.hold > 0) holdPts.push({ x: en.pts[en.hold - 1].x, z: en.pts[en.hold - 1].z, r: 5.0 });
        for (let k = en.hold + 1; k <= Math.min(en.hold + 3, en.pts.length - 1); k++) holdPts.push({ x: en.pts[k].x, z: en.pts[k].z, r: 3.6 });
      }
    }
    if (this.shallow && this.lanes) {
      const s = this.laneStand(w, fromX, fromZ, exclude, holdPts);
      if (s) return s;
      w.stats.count('laneStandMiss');
    }
    for (let x = r.x0 - 3; x <= r.x1 + 3; x += 1.5) for (let z = r.z0 - 3; z <= r.z1 + 3; z += 1.5) {
      if (exclude.some((e) => Math.hypot(e.x - x, e.z - z) < 6)) continue;
      if (holdPts.some((h) => Math.hypot(h.x - x, h.z - z) < h.r)) continue;
      // passability: the stand itself must be on the (already inflated) nav grid — on the 5.4 m
      // access ramp only a ~2 m strip survives the inflation next to fresh cut faces, so requiring
      // the whole footprint to be passable ruled out every stand there. The footprint is instead
      // checked for flatness and for lying on finished ground (no cliff under the tracks).
      if (!w.nav.passable(x, z, 2)) continue;
      let hmin = 1e9, hmax = -1e9, ok = true, design = true;
      for (let a = 0; a < 8; a++) {
        const px = x + Math.cos(a * Math.PI / 4) * 1.5, pz = z + Math.sin(a * Math.PI / 4) * 1.5;
        const h = T.heightAt(px, pz); hmin = Math.min(hmin, h); hmax = Math.max(hmax, h);
        if (!this.onDesign(w, px, pz, 0.5)) design = false;
      }
      if (!ok) continue;
      if (this.shallow) { if (hmax - hmin > 1.05) continue; }   // prefer the undug side (penalise standing down in the pit below)
      else {
        // deep pit: stand on a finished surface (floor, cut ramp, or the ground at the ramp top
        // while the ramp is being cut), never on a half-dug step
        if (!design || hmax - hmin > 1.2 || !this.onDesign(w, x, z, 0.35)) continue;
        const inside = x >= r.x0 + 1.5 && x <= r.x1 - 1.5 && z >= r.z0 + 1.5 && z <= r.z1 - 1.5;
        // outside the pit only at the top of the ramp while the ramp is being cut
        if (!inside && !(ramp && Math.hypot(x - this.entry.x, z - this.entry.z) < 9)) continue;
      }
      // coverage
      let best = 1e9, count = 0;
      for (let k = k0; k < Math.min(this.verts.length, k0 + 400); k++) {
        const i = this.verts[k];
        if (T.h[i] - T.floor[i] <= 0.03) continue;
        const vx = (i % TW) + LOT.x0, vz = ((i / TW) | 0) + LOT.z0;
        const d = Math.hypot(vx - x, vz - z);
        if (d >= 3.4 && d <= 7.0) { count++; if (k < best) best = k; }
      }
      if (!count) continue;
      const inPit = x > r.x0 && x < r.x1 && z > r.z0 && z < r.z1;
      const high = !this.shallow && !ramp && inPit && T.heightAt(x, z) > -this.depth + 0.6;
      const dugShallow = this.shallow && T.heightAt(x, z) < -0.15;
      const pastFront = this.shallow && this.alongOf(x, z) > frontAlong + 0.5;
      cands.push({ x, z, s: (best - k0) * 4 - count * 0.6 + Math.hypot(x - fromX, z - fromZ) * 0.15 + (high ? 60 : 0) + (dugShallow ? 120 : 0) + (pastFront ? 80 : 0) });
    }
    cands.sort((a, b) => a.s - b.s);
    for (const c of cands.slice(0, 8)) {
      if (w.nav.find(fromX, fromZ, c.x, c.z, 2, 8000) && (this.shallow || w.nav.find(this.entry.x, this.entry.z, c.x, c.z, 2, 8000))) return c;
    }
    return null;
  }
  /** Place for a second truck to wait out of the way while another loads: inside the pit area,
   *  on a finished surface and reachable from the way in — otherwise at the entrance. */
  waitPoint(w: World, ex: number, ez: number): { x: number; z: number } {
    const spot = Object.values(this.spots)[0];
    const r = this.rect;
    const cands: { x: number; z: number; s: number }[] = [];
    for (let a = 0; a < 16; a++) for (const R of [9.5, 11.5]) {
      const ang = (a / 16) * Math.PI * 2;
      const x = ex + Math.sin(ang) * R, z = ez + Math.cos(ang) * R;
      if (x < r.x0 - 1 || x > r.x1 + 1 || z < r.z0 - 1 || z > r.z1 + 1) continue;
      if (!w.nav.passable(x, z, 1) || !w.nav.passable(x + 2.5, z, 1) || !w.nav.passable(x - 2.5, z, 1)) continue;
      if (!this.shallow && !this.onDesign(w, x, z, 0.3)) continue;
      const dSpot = spot ? Math.hypot(x - spot.x, z - spot.z) : 10;
      const dA = Math.hypot(x - this.anchor.x, z - this.anchor.z);
      if (dA < 6 || dSpot < 7) continue;
      cands.push({ x, z, s: Math.min(dSpot, 10) - dA * 0.3 });
    }
    cands.sort((a, b) => b.s - a.s);
    for (const c of cands.slice(0, 4)) if (w.nav.find(this.entry.x, this.entry.z, c.x, c.z, 1, 3000)) return { x: c.x, z: c.z };
    return this.entry;
  }
  /**
   * Where its trucks come in from: the holding bay on the way in (else the entrance; a shallow pit's anchor). A loading
   * spot is one only if a truck gets to it from there — not from inside the pit, whose way in the excavator may have
   * cut off (digging the ground beside it last, from a stand inside).
   */
  truckFrom(): { x: number; z: number } {
    for (const en of zoneById.get(this.zone)?.entries ?? []) if (en.hold !== undefined) return en.pts[en.hold];
    return this.shallow ? this.anchor : this.entry;
  }
  /** Is a loading spot still within the excavator's dumping reach from (ex, ez)? */
  spotInReach(w: World, ex: number, ez: number, s: { x: number; z: number; yaw: number; lined?: boolean }): boolean {
    if (!s.lined) return Math.hypot(s.x - ex, s.z - ez) <= 7.5;
    const fx = Math.sin(s.yaw), fz = Math.cos(s.yaw);
    const bd = Math.hypot(s.x - fx * 1.6 - ex, s.z - fz * 1.6 - ez);
    return bd >= 3.4 && bd <= excavatorDumpReach(w.groundY(ex, ez), w.groundY(s.x, s.z)) + 0.25;
  }
  /** A loading spot stays usable only while the ground under the whole truck is open (and finished). */
  spotValid(w: World, s: { x: number; z: number; yaw: number }): boolean {
    const fx = Math.sin(s.yaw), fz = Math.cos(s.yaw);
    for (const k of [-3.6, 0, 3.4]) {
      const x = s.x + fx * k, z = s.z + fz * k;
      if (!w.nav.passable(x, z, 1) || (!this.shallow && !this.onDesign(w, x, z, 0.3))) return false;
    }
    return true;
  }
  /**
   * Truck loading spot near an excavator. With `way` (whether a truck's body fits on the spot, and what its way onto
   * it and off it again costs, lined up: null if it cannot back onto it and drive off it so, docs/EARTHWORK.md §6
   * 砂石車的裝載位), the cheapest of the first SPOT_TRIES it fits on (those nearest the way in and facing its way out
   * first), a truck standing on it the way the spot faces; without, or with none it gets onto lined up, the nearest
   * it gets to at all from where its trucks come in (truckFrom: it then stands the way it drove in).
   */
  truckSpot(w: World, ex: number, ez: number, way?: { fits: (s: { x: number; z: number; yaw: number }) => boolean; cost: SpotCost; relaxed?: SpotCost }): { x: number; z: number; yaw: number; lined?: boolean; down?: boolean } | null {
    const preHold: { x: number; z: number }[] = [];
    // the way in up to the holding bay, and on past it as far as the nose of a truck waiting there: a truck loading
    // must stand clear of both with all of its body, or the next one cannot get to the bay (docs/TRAFFIC.md P5)
    const keep: number[][] = [], past: { x: number; z: number }[] = [];
    for (const en of zoneById.get(this.zone)?.entries ?? []) {
      if (en.hold === undefined) continue;
      for (let k = 0; k <= en.hold; k++) preHold.push(en.pts[k]);
      for (let k = en.hold; k < en.pts.length; k++) past.push(en.pts[k]);
      const line = en.pts.slice(0, en.hold + 1).flatMap((p) => [p.x, p.z]);
      const h = en.pts[en.hold], q = en.pts[Math.max(0, en.hold - 1)], l = Math.hypot(h.x - q.x, h.z - q.z) || 1;
      line.push(h.x + ((h.x - q.x) / l) * HOLD_NOSE, h.z + ((h.z - q.z) / l) * HOLD_NOSE);
      keep.push(line);
    }
    // (the truck stands there the way it drove in: Vehicle.plan leaves the way in at its point nearest the spot, from
    // the holding bay on, and drives across to it, so it faces away from that point, whatever the spot's yaw)
    // (standing the way `yaw` says, given: lined up with the spot)
    const clearOfWayIn = (x: number, z: number, yaw?: number) => {
      if (!keep.length) return true;
      let d = past[0];
      for (const p of past) if (Math.hypot(p.x - x, p.z - z) < Math.hypot(d.x - x, d.z - z)) d = p;
      const l = Math.hypot(x - d.x, z - d.z) || 1, fx = yaw === undefined ? (x - d.x) / l : Math.sin(yaw), fz = yaw === undefined ? (z - d.z) / l : Math.cos(yaw);
      // (nor any of it on a road: P5)
      for (const s of [-SPOT_LEN, 0, SPOT_LEN]) for (const q of [-1, 1]) if (w.isRoadAt(x + fx * s + fz * q * 1.25, z + fz * s - fx * q * 1.25)) return false;
      for (let s = -SPOT_AXIS; s <= SPOT_AXIS + 1e-6; s += 0.5) {
        const px = x + fx * s, pz = z + fz * s;
        for (const L of keep) for (let k = 0; k + 3 < L.length; k += 2) if (segDist(px, pz, L[k], L[k + 1], L[k + 2], L[k + 3]) < SPOT_CLEAR) return false;
      }
      return true;
    };
    const cands: { x: number; z: number; yaw: number; d: number; clear: boolean; clearYaw: boolean }[] = [];
    const excY = w.groundY(ex, ez);
    const pushCand = (x: number, z: number, yaw: number, clear: boolean, nearApproach: boolean) => {
      const fx = Math.sin(yaw), fz = Math.cos(yaw);
      const bedX = x - fx * 1.6, bedZ = z - fz * 1.6;
      const bd = Math.hypot(bedX - ex, bedZ - ez);
      if (bd < 3.6 || bd > excavatorDumpReach(excY, w.groundY(x, z))) return;
      for (const s of [-3.6, 0, 3.4]) if (!w.nav.passable(x + fx * s, z + fz * s, 1) || (!this.shallow && !this.onDesign(w, x + fx * s, z + fz * s, 0.3))) return;
      // prefer spots whose nose points back toward the way in (easy exit) and that are close to it
      const toA = Math.atan2(this.entry.x - x, this.entry.z - z);
      const align = Math.abs(Math.atan2(Math.sin(toA - yaw), Math.cos(toA - yaw)));
      const d = Math.hypot(x - this.entry.x, z - this.entry.z) * 0.5 + align * 3 + (nearApproach ? 25 : 0);
      cands.push({ x, z, yaw, d, clear, clearYaw: !!way && clearOfWayIn(x, z, yaw) });
    };
    // deep pit with a ramp: sample right along the exit/ramp centre line (facing up the ramp), so when the excavator
    // works beside the ramp a truck backs straight down the ramp and pulls straight out forwards — a coarse polar grid
    // around the excavator missed the narrow ramp strip (2026-12-05)
    if (!this.shallow) {
      const out = zoneById.get(this.zone)?.exits[0]?.pts;
      if (out) for (let k = 0; k + 1 < out.length; k++) {
        const p = out[k], q = out[k + 1], len = Math.hypot(q.x - p.x, q.z - p.z);
        if (len < 0.5) continue;
        const yaw = Math.atan2(q.x - p.x, q.z - p.z);
        const steps = Math.max(1, Math.round(len / 1.5));
        for (let i = 0; i <= steps; i++) {
          const t = i / steps, x = p.x + (q.x - p.x) * t, z = p.z + (q.z - p.z) * t;
          if (Math.hypot(x - ex, z - ez) > 9.5 || !this.onDesign(w, x, z, 0.3)) continue;
          const nearApproach = preHold.some((h) => Math.hypot(x - h.x, z - h.z) < 4.5);
          pushCand(x, z, yaw, clearOfWayIn(x, z), nearApproach);
        }
      }
    }
    for (const R of [4.8, 5.6, 6.4, 7.2]) for (let a = 0; a < 16; a++) {
      const ang = (a / 16) * Math.PI * 2;
      const x = ex + Math.sin(ang) * R, z = ez + Math.cos(ang) * R;
      if (!this.shallow && !this.onDesign(w, x, z, 0.3)) continue;
      // penalise spots lying on the approach before the holding bay (avoid folding back past hold)
      const nearApproach = preHold.some((p) => Math.hypot(x - p.x, z - p.z) < 4.5);
      const clear = clearOfWayIn(x, z);
      for (let o = 0; o < 8; o++) pushCand(x, z, (o / 8) * Math.PI * 2, clear, nearApproach);
    }
    if (way) {
      // lined up: of the first it fits on, the one a truck's way onto and off costs least (clear of the way in first)
      const fit = cands.filter((c) => way.fits(c)).sort((a, b) => a.d - b.d);
      // (a pit with a ramp: backed down it and off forwards, `cost`; only where no spot lets a truck, `relaxed` — turning
      // round in the pit, truckSpotTurnRound)
      for (const cost of way.relaxed ? [way.cost, way.relaxed] : [way.cost]) for (const list of [fit.filter((c) => c.clearYaw), fit.filter((c) => !c.clearYaw)]) {
        let best: (typeof cands)[number] | null = null, bc = Infinity, down = false;
        for (const c of list.slice(0, SPOT_TRIES)) { const k = cost(c); if (k && k.cost < bc) { bc = k.cost; best = c; down = k.down; } }
        if (best) {
          if (cost !== way.cost) w.stats.count('truckSpotTurnRound');
          return { x: best.x, z: best.z, yaw: best.yaw, lined: true, ...(down ? { down } : {}) };
        }
      }
      w.stats.count('truckSpotNotLined');
    }
    cands.sort((a, b) => a.d - b.d);
    const from = this.truckFrom();
    // clear of the way in first; only where none is (the excavator digging right by it), the best of the rest
    // (a deep pit with a ramp: still `down`, so trucks turn round above the ramp and back down it rather than driving
    // down nose first and turning round on the ramp or floor)
    for (const list of [cands.filter((c) => c.clear), cands.filter((c) => !c.clear)]) for (const c of list.slice(0, 10)) {
      if (w.nav.find(from.x, from.z, c.x, c.z, 1, 6000)) return { x: c.x, z: c.z, yaw: c.yaw, ...(!this.shallow ? { down: true } : {}) };
    }
    return null;
  }

}

/** A zone's ways in and out as boxes, 2.5 m round each leg (Earthworks.workAreas: the trucks' way between the road and
 *  a pit being dug). The zones are the site's fixed layout, so worked out once for each; not to be written to. */
const WAY_RECTS = new WeakMap<object, Rect[]>();
function wayRects(zone: (typeof ZONES)[number]): Rect[] {
  let out = WAY_RECTS.get(zone);
  if (out) return out;
  out = [];
  for (const path of [...zone.entries, ...zone.exits]) for (let k = 1; k < path.pts.length; k++) {
    const a = path.pts[k - 1], b = path.pts[k];
    out.push({ x0: Math.min(a.x, b.x) - 2.5, z0: Math.min(a.z, b.z) - 2.5, x1: Math.max(a.x, b.x) + 2.5, z1: Math.max(a.z, b.z) + 2.5 });
  }
  WAY_RECTS.set(zone, out);
  return out;
}
export class Earthworks {
  pits: Record<string, Pit> = {};
  /** Where the stockpile's soil may lie: between R3 (half a metre off its edge) and the east fence, from the strip
   *  south of the pile, where trucks tip and the loader scoops, to the north fence. Soil tipped, pushed, scooped or
   *  slumping stays inside it (it never runs onto the road or through the fence); a pile kept to PILE_BASE's shape
   *  stands clear of its edges, so it is a limit and no wall: nothing stands up against it. */
  stockRect: Rect = { x0: 52.5, z0: 8, x1: 63.5, z1: 43.5 };
  /** Soil the stockpile takes (m³): the full pile, less room for the last truckload tipped at its foot to be pushed
   *  up and a load's worth of slack (corners of the ramp's sides the blade does not get to). */
  stockCap = Math.floor(PILE_VOLUME - 2 * TRUCK_SOIL_CAP);
  prepStage: Record<string, string> = {};
  gradePasses: Record<string, number> = {};
  roadQueue: number[] = []; // tile indices planned by player
  backfillT = 0;

  init(w: World, defs: BuildingDef[]) {
    for (const d of defs) if (d.pit) this.pits[d.id] = new Pit(w, d);
  }
  stockVolume(w: World) { const r = this.stockRect; return w.terrain.volumeAbove(r.x0, r.z0, r.x1, r.z1, 0); }
  stockFull(w: World) { return this.stockVolume(w) > this.stockCap || !this.dumpStand(w); }

  /** Where a truck stands to tip onto the stockpile: nose toward the gate road, tail against the
   *  toe of the pile, so the load runs out of the back onto the pile. In whichever dump lane (DUMP_LANES) the toe is
   *  furthest from the entrance, across the truck's width (its corners, not only its middle, clear of the pile). Null
   *  when the pile has grown so far toward the entrance in every lane that no truck can back up to it any more
   *  (until the bulldozer has pushed the tipped soil up: pushDue). */
  dumpStand(w: World): { x: number; z: number } | null {
    let best: { x: number; z: number } | null = null;
    for (const x of DUMP_LANES) {
      let toe = PILE_BASE.z1 - 2;
      for (let z = 18; z < PILE_BASE.z1 - 2 && z < toe; z += 0.5) {
        for (const dx of [-1.2, 0, 1.2]) if (w.terrain.heightAt(x + dx, z) > 0.35) { toe = z; break; }
      }
      const z = Math.min(toe - 5.0, 30);
      if (z >= 18.6 && (!best || z > best.z + 0.25)) best = { x, z };
    }
    return best;
  }
  /** Soil standing above the bench (pileEnvelope) along the blade's way on it, from z0 to its far end (m³): what the
   *  bulldozer, pushing on along the bench, cuts and carries on to where the bench is still low. */
  benchOver(w: World, z0: number): number {
    const h = w.terrain.h;
    let v = 0;
    for (let z = Math.ceil(z0); z <= Math.floor(BENCH_END + 0.6); z++) for (let x = Math.ceil(PILE_MID - PUSH_HALF); x <= Math.floor(PILE_MID + PUSH_HALF); x++) {
      v += Math.max(0, h[(z - LOT.z0) * TW + (x - LOT.x0)] - pileEnvelope(x, z) - 0.1);
    }
    return v;
  }
  /** The bulldozer at the far end of the bench (x, z: its blade) pushing what is left on its blade on over the end:
   *  it runs down the pile's north slope, filling it to the pile's shape from the top down, at most `most` m³ of it
   *  (a blade's pace). Returns what is still on the blade. */
  spillOver(w: World, x: number, z: number, load: number, most: number): number {
    const T = w.terrain, h = T.h, n = Math.min(load, most);
    let put = 0;
    for (let vz = Math.ceil(z); vz <= PILE_BASE.z1 && put < n; vz++) {
      for (let vx = Math.ceil(x - PUSH_HALF); vx <= Math.floor(x + PUSH_HALF) && put < n; vx++) {
        const i = (vz - LOT.z0) * TW + (vx - LOT.x0), room = pileEnvelope(vx, vz) - h[i];
        if (room > 0.01) { const v = Math.min(room, n - put); h[i] += v; put += v; }
      }
    }
    T.relax(x, z + 1.5, 4.5, REPOSE, 1, this.stockRect);
    return load - put;
  }
  /** Whether the bulldozer should push the stockpile up now (pushPlan): a load's worth tipped at its foot (about
   *  two thirds of a truckload: not the odd bit a blade leaves at its ends), or any, once trucks have nowhere left to
   *  tip (dumpStand). */
  pushDue(w: World): boolean {
    const p = this.pushPlan(w, 2);
    return !!p && (p.over >= TRUCK_SOIL_CAP * 0.65 || !this.dumpStand(w));
  }
  /**
   * The bulldozer's next push (docs/EARTHWORK.md §2): in the push lane with the most soil tipped at the foot of the
   * pile (outside its shape, south of the top of the ramp, under the blade's width), from short of the southmost of
   * it by the blade's reach, nose north; `over` is that soil (m³; `total`, in all the lanes), `room` what the bench can
   * still take along the blade's way up it (m³). Null when there is less than `min` m³ to push, or nowhere to put it
   * (the pile is full).
   */
  pushPlan(w: World, min = 0.6): { x: number; z: number; over: number; total: number; room: number } | null {
    const h = w.terrain.h, at = (x: number, z: number) => h[(z - LOT.z0) * TW + (x - LOT.x0)];
    let room = 0;
    for (let z = Math.ceil(PILE_BASE.z0); z <= PILE_BASE.z1; z++) for (let x = Math.ceil(PILE_MID - PUSH_HALF); x <= Math.floor(PILE_MID + PUSH_HALF); x++) {
      room += Math.max(0, pileEnvelope(x, z) - at(x, z));
    }
    if (room < min) return null;
    let total = 0;
    for (let z = 16; z <= Math.floor(RAMP_TOP); z++) for (let x = Math.ceil(PUSH_LANES[2] - PUSH_HALF); x <= Math.floor(PUSH_LANES[0] + PUSH_HALF); x++) {
      total += Math.max(0, at(x, z) - pileEnvelope(x, z) - 0.05);
    }
    let best: { x: number; z: number; over: number; total: number; room: number } | null = null;
    for (const lx of PUSH_LANES) {
      let v = 0, south = Infinity;
      for (let z = 16; z <= Math.floor(RAMP_TOP); z++) for (let x = Math.ceil(lx - PUSH_HALF); x <= Math.floor(lx + PUSH_HALF); x++) {
        const d = at(x, z) - pileEnvelope(x, z);
        if (d > 0.05) { v += d; south = Math.min(south, z); }
      }
      if (v >= min && (!best || v > best.over + 1e-6)) best = { x: lx, z: Math.max(14.5, Math.min(south, PILE_BASE.z0) - 4.4), over: v, total, room };
    }
    return best;
  }
  /**
   * Where the loader works the stockpile: the toe of a face (tx, tz), where its bucket goes in at ground level, and
   * where it lines up square to that face to drive in from (x, z). As loaders work a stockpile: from firm level
   * ground, into the face at its foot, never up onto the pile; the face slumps into the cut (cutFace) and keeps
   * standing at its angle of repose, the ground in front of it stays level. The face chosen is the one in front of
   * the tallest part of the pile it can get at (a full bucket each time), approached from the west, south, east or
   * north (straight in along the grid), staying clear of R3 and the R3/R4 corner. Any part of the pile a bucket
   * still fills from counts (SCOOP_MIN_H), not only a tall heap: a pile spread thin is scraped up, not left on the
   * ground. Null when there is nothing a bucket can pick up there (the loader then waits for the soil being bought
   * in: see the backfill in `update`). With `accept`, only a stand it accepts (the loader: one it can drive to lined
   * up square to the face), trying at most a dozen.
   */
  scoopPoint(w: World, avoid?: Uint8Array, from?: { x: number; z: number }, accept?: (s: { x: number; z: number; tx: number; tz: number }) => boolean): { x: number; z: number; tx: number; tz: number } | null {
    const r = this.stockRect, T = w.terrain;
    // ground the loader can drive to from the way in, its bay or where it is, without leaving the stockpile area:
    // the pile itself decides that (its slopes are impassable), so a stand ringed by spoil is no stand; with `avoid`
    // (Nav.bodyMask of the machines and trucks standing there now) neither is one behind them
    const zone = zoneById.get('stockpile')!;
    const reach = w.nav.region(from ? [zone.pose, LOADER_WAIT, from] : [zone.pose, LOADER_WAIT], 1, STOCK_WORK, avoid);
    const cells: { x: number; z: number; h: number }[] = [];
    for (let z = r.z0 + 1; z <= r.z1 - 1; z += 1) for (let x = r.x0 + 1; x <= r.x1 - 1; x += 1) {
      const h = T.heightAt(x, z);
      if (h > SCOOP_MIN_H) cells.push({ x, z, h });
    }
    // highest first (ties in scan order: Array.prototype.sort is stable)
    cells.sort((a, b) => b.h - a.h);
    const tried = new Set<string>();
    let asked = 0;
    for (const c of cells) {
      // west (low ground away from the dump stand), south, east, north of it: (ox, oz) points out of the pile
      for (const [ox, oz] of [[-1, 0], [0, -1], [1, 0], [0, 1]]) {
        // out of the pile to its toe, where the ground is low enough to drive on again (a layer spread thinner
        // than that is its own toe: the loader drives onto it and scrapes it up)
        let tx = c.x, tz = c.z, k = 0;
        while (T.heightAt(tx, tz) >= DRIVE_ON && k < 60) { tx += ox * 0.5; tz += oz * 0.5; k++; }
        if (k >= 60) continue;
        const key = `${tx},${tz},${ox},${oz}`;
        if (tried.has(key)) continue;
        tried.add(key);
        for (const gap of SCOOP_APPROACH) {
          const back = LOADER_REACH + gap, sx = tx + ox * back, sz = tz + oz * back;
          if (sx < 56.8 && sz > 34.5) continue;
          // the stand, its tail (behind it, facing the face: never over R3, the R3/R4 corner or the fence) and the
          // way in to the toe all on level ground it can get to
          if (!reach(sx, sz) || !reach(sx + ox * LOADER_TAIL, sz + oz * LOADER_TAIL)) continue;
          let level = true;
          for (let d = 0.5; d < back && level; d += 0.5) if (T.heightAt(tx + ox * d, tz + oz * d) >= DRIVE_ON) level = false;
          // and nothing standing in the way of it crowding in, as far as its bucket goes (SCRAPE_MAX past the toe)
          if (level && avoid) for (let d = back; d >= -SCRAPE_MAX && level; d -= 0.5) if (w.nav.masked(avoid, tx + ox * d, tz + oz * d)) level = false;
          if (!level) continue;
          const st = { x: sx, z: sz, tx, tz };
          if (!accept) return st;
          if (accept(st)) return st;
          if (++asked >= 12) return null;
          break;
        }
      }
    }
    return null;
  }
  /**
   * Where machines are at work now (docs/EARTHWORK.md, routing): a pit being dug (with the trucks' way in and out
   * of it), piled or rolled, ground being graded or rolled, the stockpile being spread, a pump and its mixers at a
   * pour. Vehicles crossing the site keep out of these if there is any other way, even where the ground would
   * carry them; the loader tips no backfill inside one. (The boxes are to read, not to write to: a zone's ways are the
   * same boxes every time, wayRects.)
   */
  workAreas(w: World): Rect[] {
    const out: Rect[] = [];
    const grow = (r: Rect, m: number): Rect => ({ x0: r.x0 - m, z0: r.z0 - m, x1: r.x1 + m, z1: r.z1 + m });
    for (const t of w.tasks.list()) {
      if (t.state === 'pending' || t.state === 'done' || !t.agent) continue;
      if (t.type === 'spread') { out.push(this.stockRect); continue; }
      if ((t.type === 'grade' || t.type === 'compact') && t.d.rect && !t.d.road) { out.push(grow(t.d.rect as Rect, 2)); continue; }
      const id = t.type === 'haul' ? (t.d.src === 'pit' ? t.d.pit : '') : t.type === 'dig' || t.type === 'drivePile' || t.type === 'pile' || t.type === 'compact' ? (t.d.pit ?? t.b) : '';
      const pit = id ? this.pits[id] : undefined;
      if (!pit) continue;
      // (piles are driven round the pit's edge, outside its area)
      const zone = zoneById.get(pit.zone), inner = zone?.inner;
      // (with 2 m round it: a truck loading at the edge stands out of it)
      out.push(grow(inner ?? pit.rect, t.type === 'drivePile' || t.type === 'pile' ? 3 : inner ? 2 : 3));
      // being dug: the trucks' way in and out between the road and the pit too (lane, ramp, holding bay)
      if (zone && (t.type === 'dig' || t.type === 'haul')) { const ways = wayRects(zone); for (let k = 0; k < ways.length; k++) out.push(ways[k]); }
    }
    // a pour going on: the pump's station (outriggers out, boom up) and the mixers' bay
    for (const k in w.logistics.jobs) {
      const job = w.logistics.jobs[k];
      const ps = zoneById.get(job.station)?.pose, pm = zoneById.get(job.mixStation)?.pose;
      if (ps) out.push({ x0: ps.x - 6, z0: ps.z - 6, x1: ps.x + 6, z1: ps.z + 6 });
      if (pm) out.push({ x0: pm.x - 5, z0: pm.z - 5, x1: pm.x + 5, z1: pm.z + 5 });
      // and the holding bay beside it, where the next mixer stands (ZoneDef.holdLock)
      const en = zoneById.get(job.mixStation)?.entries[0], h = en?.hold !== undefined ? en.pts[en.hold] : undefined;
      if (h && zoneById.get(job.mixStation)?.holdLock) out.push({ x0: h.x - 5, z0: h.z - 5, x1: h.x + 5, z1: h.z + 5 });
    }
    return out;
  }
  /**
   * The loader's bucket, cutting edge at (x, z) heading (dx, dz), pushed into the face: takes up to `vol` m³ of soil
   * from just inside the bucket's mouth, down to the level ground and no deeper, then lets the face above slump into
   * the cut (to REPOSE). Returns the volume taken. The loader and the tests both work the pile through this.
   */
  cutFace(w: World, x: number, z: number, dx: number, dz: number, vol: number): number {
    const T = w.terrain;
    const got = vol > 1e-4 ? T.scoop(x + dx * 0.6, z + dz * 0.6, vol, 0, 1.4) : 0;
    T.relax(x + dx * 1.5, z + dz * 1.5, 3.5, REPOSE, 3, this.stockRect);
    return got;
  }

  update(w: World) {
    // cast-in-place foundation piles (tall buildings, before excavation)
    for (const b of w.buildings) {
      const wp = w.findWP(b.id, 'piling');
      if (!wp || wp.state === 'done' || wp.state === 'locked') continue;
      if (wp.state === 'ready') { wp.state = 'active'; wp.t0 = w.gm; }
      const rem = b.elems.filter((e) => e.t === 'pile' && !(e.st & F.CONC)).length;
      if (rem === 0) {
        w.construction.finishWP(w, wp);
        w.log(`${b.def.name} 基樁鑽掘完成`, 'milestone', { b: b.id });
        for (const t of w.tasks.list()) if (t.type === 'pile' && t.b === b.id) w.tasks.complete(w, t);
      } else if (!w.tasks.countBy((t) => t.type === 'pile' && t.b === b.id)) {
        const br = bRect(b.def);
        w.tasks.add(w, { type: 'pile', prio: 6 + b.priority, kinds: ['pileRig'], x: (br.x0 + br.x1) / 2, z: (br.z0 + br.z1) / 2, zone: b.id, b: b.id, label: `${b.id}棟基樁鑽掘`, d: { b: b.id } });
      }
    }
    // deep-pit retaining soldier piles (before excavation)
    for (const id in this.pits) {
      const pit = this.pits[id];
      const wp = w.findWP(id, 'retainingPile');
      if (!wp || wp.state === 'done' || wp.state === 'locked') continue;
      if (wp.state === 'ready') { wp.state = 'active'; wp.t0 = w.gm; }
      const rem = pit.piles.filter((p) => p.driven < 0.999).length;
      if (rem === 0) {
        w.construction.finishWP(w, wp);
        w.log(`${w.bmap[id].def.name} 擋土樁打設完成`, 'milestone', { b: id });
        for (const t of w.tasks.list()) if (t.type === 'drivePile' && t.b === id) w.tasks.complete(w, t);
      } else if (!w.tasks.countBy((t) => t.type === 'drivePile' && t.b === id)) {
        w.tasks.add(w, { type: 'drivePile', prio: 5.5 + w.bmap[id].priority, kinds: ['pileRig'], x: pit.entry.x, z: pit.entry.z, zone: id, b: id, label: `${id}棟擋土樁打設`, d: { pit: id } });
      }
    }
    // excavation work
    for (const id in this.pits) {
      const pit = this.pits[id];
      const wp = w.findWP(id, 'excavate');
      // deep pit lagging: as excavation deepens by ~1 m along any wall bay, dispatch laborers to insert timber lagging
      if (!pit.shallow && pit.bays.length && (!wp || wp.state === 'active' || wp.state === 'done')) {
        const activeLag = w.tasks.list().filter((t) => t.type === 'lagging' && t.d.pit === id);
        if (activeLag.length < 4) {
          const claimed = new Set(activeLag.map((t) => t.d.bay as number));
          for (let bi = 0; bi < pit.bays.length && activeLag.length + claimed.size < 8; bi++) {
            if (claimed.has(bi)) continue;
            const bay = pit.bays[bi];
            const excD = pit.bayExcDepth(w, bay);
            const excQ = quantizeLagDepth(excD, pit.depth);
            const need = pit.done ? excQ - bay.depth >= LAG.pitch - 0.01 : excQ >= bay.depth + LAG.pitch * 3 - 0.01;
            if (!need) continue;
            const target = pit.done ? excQ : Math.min(excQ, Math.round((bay.depth + LAG.pitch * 4) / LAG.pitch) * LAG.pitch);
            if (target <= bay.depth + 0.01) continue;
            w.tasks.add(w, { type: 'lagging', prio: 6, kinds: ['worker'], trade: 'laborer', x: bay.wx, z: bay.wz, zone: id, b: id, label: `${id}棟擋土橫板安裝`, d: { pit: id, bay: bi, target } });
            claimed.add(bi);
            if (w.tasks.countBy((t) => t.type === 'lagging' && t.d.pit === id) >= 4) break;
          }
        }
      }
      if (!wp || wp.state === 'done' || wp.state === 'locked') continue;
      if (wp.state === 'ready') { wp.state = 'active'; wp.t0 = w.gm; }
      if (!pit.done && pit.remaining(w) < Math.max(0.6, pit.totalVol * 0.003)) {
        // final grade trim (< 0.3% remaining)
        for (const i of pit.verts) if (w.terrain.h[i] > w.terrain.floor[i]) w.terrain.h[i] = w.terrain.floor[i];
        w.terrain.markDirty(0, 0, TW - 1, TH - 1);
        pit.done = true;
        w.construction.finishWP(w, wp);
        w.log(`${w.bmap[id].def.name} 開挖完成`, 'milestone', { b: id });
        for (const t of w.tasks.list()) if ((t.type === 'dig' && t.d.pit === id)) w.tasks.complete(w, t);
        continue;
      }
      const excCount = w.tasks.countBy((t) => t.type === 'dig' && t.d.pit === id);
      // dig slots: excavators assigned to this pit plus the ones on automatic (a second rented
      // excavator used to sit idle because only explicit assignments counted)
      const exs = w.list.filter((e) => e.kind === 'excavator' && !e.removed && (e.assignZone === id || !e.assignZone));
      const want = Math.max(1, Math.min(2, exs.length));
      // finish smaller shallow pits ahead of deep basements so crews get on foundations quickly
      const digPrio = 5 + w.bmap[id].priority + (pit.shallow ? 0.6 - pit.totalVol * 1e-4 : 0);
      if (excCount < want) w.tasks.add(w, { type: 'dig', prio: digPrio, kinds: ['excavator'], x: pit.anchor.x, z: pit.anchor.z, zone: id, b: id, label: `${id}棟開挖`, d: { pit: id } });
      // trucks in the pit zone: one loading per excavator + one in the holding bay outside the
      // single-lane way in (a pit without one: a second truck waits inside)
      const digTasks = w.tasks.list().filter((t) => t.type === 'dig' && t.d.pit === id && t.agent);
      const activeDigs = digTasks.filter((t) => t.state === 'executing' || (w.ent(t.agent) as { zoneId?: string } | undefined)?.zoneId === pit.zone).sort((a, b) => a.agent - b.agent);
      const zk = 'z:' + pit.zone;
      const cap = zoneById.get(pit.zone)?.lane ? Math.max(1, excCount) + 1 : Math.max(1, excCount) * 2;
      w.locks.setCap(zk, cap);
      const lock = w.locks.get(zk, cap);
      const activeExcIds = new Set(activeDigs.map((t) => t.agent));
      // pit-called dispatch: only keep as many pending haul tasks as there are free pit zone slots,
      // and only while an excavator is actually digging here (the truck takes z:<pit> on assignment)
      const pendHauls = w.tasks.list()
        .filter((h) => h.type === 'haul' && h.d.src === 'pit' && h.d.pit === id && h.state === 'pending')
        .sort((a, b) => a.id - b.id);
      const validPend: Task[] = [];
      for (const h of pendHauls) {
        if (!activeExcIds.has(h.d.exc)) w.tasks.cancel(w, h);
        else validPend.push(h);
      }
      const free = Math.max(0, lock.cap - lock.holders.length);
      while (validPend.length > free) w.tasks.cancel(w, validPend.pop()!);
      let need = free - validPend.length;
      if (need > 0 && activeDigs.length > 0) {
        const loadOf = (excId: number) => w.tasks.countBy((h) => h.type === 'haul' && h.d.src === 'pit' && h.d.exc === excId && (h.state === 'pending' || (h.agent ? lock.holders.includes(h.agent) : false)));
        while (need > 0) {
          activeDigs.sort((a, b) => loadOf(a.agent) - loadOf(b.agent) || a.agent - b.agent);
          const exc = activeDigs[0].agent;
          w.tasks.add(w, { type: 'haul', prio: 4 + w.bmap[id].priority, kinds: ['dumpTruck'], x: pit.anchor.x, z: pit.anchor.z, zone: id, b: id, label: '土方運輸', d: { pit: id, exc, src: 'pit' } });
          need--;
        }
      }
    }
    // pit bottom compaction (deep pits with access ramp: roller drives in, compacts, drives back out)
    for (const b of w.buildings) {
      const wp = w.findWP(b.id, 'pitCompact');
      if (!wp || wp.state === 'done' || wp.state === 'locked') continue;
      const pit = this.pits[b.id]; if (!pit) continue;
      if (wp.state === 'ready') { wp.state = 'active'; wp.t0 = w.gm; }
      const br = bRect(b.def);
      const area: Rect = { x0: br.x0 + 0.5, z0: br.z0 + 0.5, x1: br.x1 - 0.5, z1: br.z1 - 0.5 };
      if (!w.tasks.countBy((t) => t.type === 'compact' && t.b === b.id)) {
        if (this.areaCompacted(w, area) > 0.85) {
          w.terrain.setSurfRect(br.x0, br.z0, br.x1, br.z1, SURF.compacted);
          w.construction.finishWP(w, wp);
          w.log(`${b.def.name} 坑底壓實完成`, 'milestone', { b: b.id });
        } else {
          w.tasks.add(w, { type: 'compact', prio: 4 + b.priority, kinds: ['roller'], x: pit.anchor.x, z: pit.anchor.z, zone: b.id, b: b.id, label: `${b.id}棟坑底壓實`, d: { rect: area, zone: pit.zone, passes: 2, exitAfter: true } });
        }
      }
    }
    // site preparation
    for (const b of w.buildings) {
      const wp = w.findWP(b.id, 'prep');
      if (!wp || wp.state === 'done' || wp.state === 'locked') continue;
      if (wp.state === 'ready') { wp.state = 'active'; wp.t0 = w.gm; this.prepStage[b.id] = 'grade'; }
      const stage = this.prepStage[b.id] ?? 'grade';
      const area = PLOT_D_ROUGH;
      if (stage === 'grade') {
        const md = w.terrain.meanDeviation(area.x0 + 1, area.z0 + 1, area.x1 - 1, area.z1 - 1, 0);
        // (a pass under way: the bulldozer finishes it before the roller comes on — it had the roller on the plot while it
        // still pushed its lanes, the two head on in a lane, 2026-12-05)
        if (w.tasks.countBy((t) => t.type === 'grade' && t.b === b.id)) { /* the pass goes on */ }
        else if (md < 0.1 || (this.gradePasses[b.id] ?? 0) >= 6) {
          this.prepStage[b.id] = 'compact';
          w.log(`${b.def.name} 整地完成，開始壓實`, 'info', { b: b.id });
        } else {
          this.gradePasses[b.id] = (this.gradePasses[b.id] ?? 0) + 1;
          w.tasks.add(w, { type: 'grade', prio: 3, kinds: ['bulldozer'], x: area.x0, z: area.z1, zone: b.id, b: b.id, label: `${b.id}棟整地`, d: { rect: area, target: 0, zone: 'plotD', spoil: spoilStrip(w, area, 'plotD') } });
        }
      } else if (stage === 'compact') {
        if (!w.tasks.countBy((t) => t.type === 'compact' && t.b === b.id)) {
          if (this.areaCompacted(w, area) > 0.92) {
            w.terrain.setSurfRect(area.x0, area.z0, area.x1, area.z1, SURF.compacted);
            this.prepStage[b.id] = 'done';
            w.construction.finishWP(w, wp);
            w.log(`${b.def.name} 基地整備完成`, 'milestone', { b: b.id });
          } else w.tasks.add(w, { type: 'compact', prio: 3, kinds: ['roller'], x: area.x0, z: area.z1, zone: b.id, b: b.id, label: `${b.id}棟壓實`, d: { rect: area, zone: 'plotD', passes: 2 } });
        }
      }
    }
    // backfill
    for (const b of w.buildings) {
      const wp = w.findWP(b.id, 'backfill');
      if (!wp || wp.state === 'done' || wp.state === 'locked') continue;
      const pit = this.pits[b.id];
      const br = bRect(b.def);
      if (wp.state === 'ready') {
        wp.state = 'active'; wp.t0 = w.gm;
        // release excavation floors in the margin so soil can be placed
        for (const i of pit.verts) {
          const x = (i % TW) + LOT.x0, z = ((i / TW) | 0) + LOT.z0;
          if (pit.isMargin(br, x, z)) w.terrain.floor[i] = NaN;
        }
      }
      const def = this.backfillDeficit(w, b.id);
      const doneThresh = pit.shallow ? 2 : 25;
      if (def < doneThresh || (pit.shallow && !this.backfillPoint(w, b.id))) {
        if (pit.shallow) {
          pit.backfillNow(w, br);
          w.terrain.setSurfRect(pit.rect.x0, pit.rect.z0, pit.rect.x1, pit.rect.z1, SURF.compacted);
        }
        w.construction.finishWP(w, wp);
        w.log(`${b.def.name} ${pit.shallow ? '基礎餘寬' : '地下室'}回填完成`, 'milestone', { b: b.id });
        for (const t of w.tasks.list()) if (t.type === 'backfill' && t.b === b.id) w.tasks.complete(w, t);
      } else {
        // the loader takes the backfill whether or not there is soil to scoop yet: with none it waits at the
        // stockpile, saying so, for the trucks bringing soil in (src/sim/agents/earthmovers.ts Loader)
        if (!w.tasks.countBy((t) => t.type === 'backfill' && t.b === b.id)) {
          w.tasks.add(w, { type: 'backfill', prio: 4 + (pit.shallow ? 0.5 : 0), kinds: ['loader'], x: 50, z: 22, zone: '', b: b.id, label: `${b.id}棟回填`, d: { b: b.id } });
        }
        // what the stockpile cannot cover is bought in, a truckload at a time (two on the way at most), and no more
        // than the pile has room for (stockCap): a basement short of hundreds of m³ gets its soil as the loader
        // takes it away, not all at once onto a pile already full; soil the loader cannot get at (a film too thin
        // for a bucket) covers nothing, however much it adds up to
        const stock = this.stockVolume(w);
        const reach = stock > 0.5 && this.scoopPoint(w) ? stock : 0;
        wp.block = reach > 0 ? '' : 'noSoil';
        const coming = w.tasks.countBy((t) => t.type === 'haul' && t.d.src === 'import');
        const room = this.stockCap - stock - coming * TRUCK_SOIL_CAP;
        if (coming < 2 && room >= TRUCK_SOIL_CAP && def - reach - coming * TRUCK_SOIL_CAP > (pit.shallow ? 1 : 4)) {
          w.tasks.add(w, { type: 'haul', prio: 3, kinds: ['dumpTruck'], x: 56, z: 19, zone: '', b: b.id, label: '回填購土', d: { src: 'import', b: b.id } });
        }
      }
    }
    // stockpile upkeep: the soil trucks have tipped at the foot of the pile pushed up onto it (docs/EARTHWORK.md §2),
    // so the next ones have somewhere to tip; a load-out when it is nearly full
    const vol = this.stockVolume(w);
    const prepping = Object.values(this.prepStage).some((s) => s === 'grade');
    // not while the loader works the pile (or waits there for soil): it takes the tipped soil from the foot of the
    // pile as it is, and the two would only get in each other's way
    const loaderOn = w.list.some((e) => e.kind === 'loader' && e.taskId !== 0);
    if (!prepping && !loaderOn && w.gm - this.backfillT > 20 && !w.tasks.countBy((t) => t.type === 'spread') &&
      w.list.some((e) => e.kind === 'bulldozer' && e.available(w)) && this.pushDue(w)) {
      this.backfillT = w.gm;
      w.tasks.add(w, { type: 'spread', prio: 1, kinds: ['bulldozer'], x: PILE_MID, z: PILE_BASE.z0, zone: '', b: '', label: '推土上堆', d: { rect: this.stockRect } });
    }
    if (vol > this.stockCap * 0.85 && !w.tasks.countBy((t) => t.type === 'loadOut')) {
      w.tasks.add(w, { type: 'loadOut', prio: 2, kinds: ['loader'], x: 56, z: 26, zone: '', b: '', label: '土方外運裝載', d: {} });
    }
    this.updateRoads(w);
  }
  areaCompacted(w: World, r: Rect): number {
    let n = 0, c = 0;
    for (let z = Math.ceil(r.z0); z < Math.floor(r.z1); z++) for (let x = Math.ceil(r.x0); x < Math.floor(r.x1); x++) {
      const cx = x - LOT.x0, cz = z - LOT.z0; n++; if (w.terrain.compact[cz * (TW - 1) + cx] >= 1) c++;
    }
    return n ? c / n : 1;
  }
  /** Soil worth keeping on site for the backfills still to come (when the player keeps excavated
   *  soil instead of hauling all of it away), up to what the stockpile area holds. */
  backfillReserve(w: World): number {
    let need = 0;
    for (const id in this.pits) {
      const wp = w.findWP(id, 'backfill');
      if (!wp || wp.state === 'done') continue;
      if (wp.state === 'active') { need += this.backfillDeficit(w, id); continue; }
      // not started yet: the pit's margin around the building, from its design floor up to grade
      const br = bRect(w.bmap[id].def), T = w.terrain, pit = this.pits[id];
      for (const i of pit.verts) {
        const x = (i % TW) + LOT.x0, z = ((i / TW) | 0) + LOT.z0;
        if (pit.isMargin(br, x, z)) need += Math.max(0, -(Number.isNaN(T.floor[i]) ? T.h[i] : T.floor[i]));
      }
    }
    return Math.min(need, this.stockCap * 0.8);
  }
  backfillDeficit(w: World, b: string): number {
    const pit = this.pits[b]; const T = w.terrain; let d = 0;
    for (const i of pit.verts) if (Number.isNaN(T.floor[i])) d += Math.max(0, -T.h[i]);
    return d;
  }
  /** Backfill dump points along the pit perimeter. With `avoid` (Nav.bodyMask of the vehicles standing there now)
   *  only stands clear of them: a pump at its station on the pit edge holds the stands behind it. */
  backfillPoint(w: World, b: string, avoid?: Uint8Array, from?: { x: number; z: number }, accept?: (s: { x: number; z: number; dx: number; dz: number }) => boolean): { x: number; z: number; dx: number; dz: number; bound: Rect } | null {
    // (with `accept`: the deepest stand it accepts, trying at most eight: the loader, one it can drive to lined up
    // square to where it tips)
    type Stand = { x: number; z: number; dx: number; dz: number; bound: Rect };
    const choose = (list: { st: Stand; d: number }[]): Stand | null => {
      list.sort((p, q) => q.d - p.d);
      if (!accept) return list.length ? list[0].st : null;
      for (let k = 0; k < list.length && k < 8; k++) if (accept(list[k].st)) return list[k].st;
      return null;
    };
    const pit = this.pits[b]; const br = bRect(w.bmap[b].def); const r = pit.rect;
    // with `avoid` and where the loader is (`from`): a stand it can also drive to from there without passing those
    // vehicles (a pump at its station closes off the stands beyond it along the pit edge, not only its own; a
    // crane parked across the way round the building another)
    const reach = avoid && from ? w.nav.region([from], 1, w.nav.bounds, avoid) : null;
    const free = (x: number, z: number) => w.nav.passable(x, z, 1) && !(avoid && w.nav.masked(avoid, x, z)) && (!reach || reach(x, z));
    if (pit.shallow) {
      const T = w.terrain;
      const list: { st: Stand; d: number }[] = [];
      for (const i of pit.verts) {
        if (!Number.isNaN(T.floor[i])) continue;
        const h = T.h[i];
        if (-h <= 0.08) continue;
        const x = (i % TW) + LOT.x0, z = ((i / TW) | 0) + LOT.z0;
        // try loader stands outside the nearest pit edge (stepping sideways if a pad/hoist blocks the direct spot)
        const cands: { x: number; z: number }[] = [];
        for (const off of [3.2, 4.5]) {
          for (const s of [0, 3, -3, 6, -6]) {
            cands.push({ x: r.x0 - off, z: z + s }, { x: r.x1 + off, z: z + s }, { x: x + s, z: r.z1 + off }, { x: x + s, z: r.z0 - off });
          }
        }
        let c: { x: number; z: number } | null = null, cd = Infinity;
        for (const q of cands) {
          const dd = Math.hypot(q.x - x, q.z - z);
          if (dd < cd && dd <= 9.5 && free(q.x, q.z)) { cd = dd; c = q; }
        }
        if (!c) continue;
        list.push({ st: { x: c.x, z: c.z, dx: x, dz: z, bound: r }, d: -h });
      }
      return choose(list);
    }
    const strips: Rect[] = [
      { x0: r.x0 + 0.5, z0: r.z0 + 0.5, x1: br.x0 - 0.4, z1: r.z1 - 0.5 },
      { x0: br.x1 + 0.4, z0: r.z0 + 0.5, x1: r.x1 - 0.5, z1: r.z1 - 0.5 },
      { x0: br.x0 - 0.4, z0: br.z1 + 0.4, x1: br.x1 + 0.4, z1: r.z1 - 0.5 },
      { x0: br.x0 - 0.4, z0: r.z0 + 0.5, x1: br.x1 + 0.4, z1: br.z0 - 0.4 },
    ];
    const list: { st: Stand; d: number }[] = [];
    for (const s of strips) {
      if (s.x1 - s.x0 < 0.5 || s.z1 - s.z0 < 0.5) continue;
      for (let x = s.x0 + 0.5; x <= s.x1; x += 2) for (let z = s.z0 + 0.5; z <= s.z1; z += 2) {
        const h = w.terrain.heightAt(x, z);
        if (-h <= 0.15) continue;
        // the loader stands outside the pit edge nearest to this point
        const cands = [{ x: r.x0 - 3.2, z }, { x: r.x1 + 3.2, z }, { x, z: r.z1 + 3.2 }, { x, z: r.z0 - 3.2 }];
        let c = cands[0], cd = Infinity;
        for (const q of cands) { const dd = Math.hypot(q.x - x, q.z - z); if (dd < cd && free(q.x, q.z)) { cd = dd; c = q; } }
        if (cd > 9) continue;
        list.push({ st: { x: c.x, z: c.z, dx: x, dz: z, bound: s }, d: -h });
      }
    }
    return choose(list);
  }

  // --------------------------------------------------------- road building
  planRoad(w: World, i: number, j: number): boolean {
    const r = w.roads;
    if (r.at(i, j) || r.plan[j * 52 + i]) return false;
    const x = tileCx(i), z = tileCz(j);
    if (x < LOT.x0 + 2 || x > LOT.x1 - 2 || z < LOT.z0 + 2 || z > LOT.z1 - 2) return false;
    // must not overlap buildings, pits or blockers
    for (const b of w.buildings) { const br = bRect(b.def); if (x > br.x0 - 3 && x < br.x1 + 3 && z > br.z0 - 3 && z < br.z1 + 3) return false; }
    for (const id in this.pits) { const p = this.pits[id].rect; if (x > p.x0 - 2 && x < p.x1 + 2 && z > p.z0 - 2 && z < p.z1 + 2) return false; }
    if (!w.nav.passable(x, z, 0)) return false;
    r.plan[j * 52 + i] = 1; r.version++;
    this.roadQueue.push(j * 52 + i);
    w.inv.pay(w.gm, 1400, 'road');
    return true;
  }
  updateRoads(w: World) {
    if (!this.roadQueue.length) return;
    const r = w.roads;
    const graded = this.roadQueue.filter((t) => r.plan[t] === 1);
    const compacted = this.roadQueue.filter((t) => r.plan[t] === 2);
    if (graded.length && !w.tasks.countBy((t) => t.type === 'grade' && t.d.road)) {
      const t0 = graded[0];
      w.tasks.add(w, { type: 'grade', prio: 3, kinds: ['bulldozer'], x: tileCx(t0 % 52), z: tileCz((t0 / 52) | 0), zone: '', b: '', label: '道路路基整平', d: { road: true, tiles: graded.slice(0, 6) } });
    }
    if (compacted.length && !w.tasks.countBy((t) => t.type === 'compact' && t.d.road)) {
      const t0 = compacted[0];
      w.tasks.add(w, { type: 'compact', prio: 3, kinds: ['roller'], x: tileCx(t0 % 52), z: tileCz((t0 / 52) | 0), zone: '', b: '', label: '道路壓實', d: { road: true, tiles: compacted.slice(0, 6), passes: 2 } });
    }
    for (const t of [...this.roadQueue]) {
      if (r.plan[t] === 3) {
        r.plan[t] = 0; r.set(t % 52, (t / 52) | 0, 2);
        this.roadQueue.splice(this.roadQueue.indexOf(t), 1);
        const x = tileCx(t % 52), z = tileCz((t / 52) | 0);
        w.terrain.setSurfRect(x - 2.5, z - 2.5, x + 2.5, z + 2.5, SURF.gravel);
        w.nav.setRoadCells((px, pz) => w.isRoadAt(px, pz));
        w.log('新施工道路完工並開放通行', 'info');
      }
    }
  }

  onHaulDumped(w: World, t: Task, offsite: boolean) {
    if (offsite) w.inv.pay(w.gm, DUMP_FEE, 'dump');
    w.stats.count(offsite ? 'loadsOff' : t.d.src === 'import' ? 'loadsIn' : 'loadsOn');
    void t; void TRUCK_SOIL_CAP;
  }
}

/** The side of plot `r` its grading pushes the soil it cuts off to, and the strip there it is laid in (Bulldozer: its
 *  lanes run across the plot towards it, the spoil laid at their far end). The first side — west, south, east, north —
 *  whose strip is clear of the roads, of every zone's bay and its ways in and out and of every other zone's area (a
 *  vehicle's way is no place for a spoil berm, docs/TRAFFIC.md P5: west of plot D it buried mixer bay B's holding bay
 *  and the way back from it, 2026-12-05); as deep as the ground there lets it be (6.5 m, down to 3 m, short of a
 *  static blocker); west if none is. */
/** Ring round another building's pit kept clear of grading spoil (m): its backfill and digging work stands there. */
export const PIT_RING = 7;
export function spoilStrip(w: World, r: Rect, own: string): { side: 'W' | 'S' | 'E' | 'N'; rect: Rect } {
  const strip = (side: 'W' | 'S' | 'E' | 'N', d: number): Rect =>
    side === 'W' ? { x0: r.x0 - d, z0: r.z0, x1: r.x0 - 0.5, z1: r.z1 } : side === 'E' ? { x0: r.x1 + 0.5, z0: r.z0, x1: r.x1 + d, z1: r.z1 }
      : side === 'S' ? { x0: r.x0, z0: r.z0 - d, x1: r.x1, z1: r.z0 - 0.5 } : { x0: r.x0, z0: r.z1 + 0.5, x1: r.x1, z1: r.z1 + d };
  const near = (q: Rect, x: number, z: number, m: number) => x >= q.x0 - m && x <= q.x1 + m && z >= q.z0 - m && z <= q.z1 + m;
  // (a static blocker — fence, shed, pad: not the soil on the ground, its own berm from the pass before among it, so
  // every pass at a plot picks the same side)
  const fixed = (x: number, z: number) => { const [cx, cz] = w.nav.cellOf(x, z), i = w.nav.ci(cx, cz); return cx < 0 || cz < 0 || i >= w.nav.stat.length || w.nav.why(i, 2) === 1; };
  const cells = (q: Rect, f: (x: number, z: number) => boolean) => { for (let x = q.x0; x <= q.x1; x += 0.5) for (let z = q.z0; z <= q.z1; z += 0.5) if (f(x, z)) return true; return false; };
  const meets = (a: Rect, q: Rect, m: number) => !(a.x1 + m < q.x0 || a.x0 - m > q.x1 || a.z1 + m < q.z0 || a.z0 - m > q.z1);
  // (another building's pit with the ring round it where the loader stands to backfill it, the pile rig drives its
  // retaining piles and the trucks load: the berm there had the loader tip into tower A's pit 38° askew, 2026-12-05)
  const pits = BUILDINGS.flatMap((b) => b.pit && !meets(b.pit, r, 0) ? [b.pit] : []);
  const clear = (q: Rect) => !cells(q, (x, z) => fixed(x, z) || w.isRoadAt(x, z))
    // (a bay's body round its pose, its ways in and out with a body's half width either side, another zone's area)
    && !ZONES.some((z) => z.id !== own && (near(q, z.pose.x, z.pose.z, 5)
      || [...z.entries, ...z.exits].some((e) => e.pts.some((p) => near(q, p.x, p.z, 2.5)))
      || (z.inner && meets(z.inner, q, 0))))
    && !pits.some((p) => meets(p, q, PIT_RING));
  // the first side (west, south, east, north) with a strip clear of all of it, as deep as it is clear up to 6.5 m and
  // no less than 3 m (a narrower strip a higher berm)
  for (const side of ['W', 'S', 'E', 'N'] as const) {
    let d = 7;
    while (d > 3.5 && !clear(strip(side, d))) d -= 0.5;
    if (clear(strip(side, d))) return { side, rect: strip(side, d) };
  }
  return { side: 'W', rect: strip('W', 7) };
}
