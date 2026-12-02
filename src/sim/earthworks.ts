// Earthworks: excavation pits (dig ordering, excavator stands, truck spots),
// soil stockpile, site preparation, backfill and player-planned road building.
import type { World } from './world.ts';
import { LOT, TRUCK_SOIL_CAP, DUMP_FEE } from './config.ts';
import { TW, TH, SURF } from './terrain.ts';
import type { BuildingDef } from './layout.ts';
import { bRect, PLOT_D_ROUGH, tileCx, tileCz, zoneById } from './layout.ts';
import type { Task } from './tasks.ts';
import type { Rect } from '../core/math.ts';
import { F } from './building.ts';
import { LAG, quantizeLagDepth } from './lagging.ts';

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
  spots: Record<number, { x: number; z: number; yaw: number }> = {};
  loading: Record<number, number> = {};
  totalVol = 0;
  done = false;
  anchor: { x: number; z: number };
  entry: { x: number; z: number };
  retX = 1;
  retZ = 0;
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
        if (this.shallow) {
          // retreat excavation in serpentine bands (~2.5 m wide) from the far side back toward the
          // entrance: keeps undug ground one connected region (no islands) without crawling back
          // across the full pit width on every 1 m slice
          const along = (x - this.anchor.x) * this.retX + (z - this.anchor.z) * this.retZ;
          const perp = -(x - this.anchor.x) * this.retZ + (z - this.anchor.z) * this.retX;
          const band = Math.floor(along / 2.5);
          r = -band * 100 + ((band & 1) ? -perp : perp);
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
  /** Lowest-rank undug vertex within reach annulus of (x,z), avoiding own footprint and walls awaiting lagging. */
  digTarget(w: World, x: number, z: number, rMin = 3.2, rMax = 7.2): number {
    const T = w.terrain;
    const standAlong = this.shallow ? (x - this.anchor.x) * this.retX + (z - this.anchor.z) * this.retZ : -Infinity;
    let fallback = -1;
    for (let k = 0; k < this.verts.length; k++) {
      const i = this.verts[k];
      if (T.h[i] - T.floor[i] <= 0.03) continue;
      const vx = (i % TW) + LOT.x0, vz = ((i / TW) | 0) + LOT.z0;
      const d = Math.hypot(vx - x, vz - z);
      if (d < rMin || d > rMax) continue;
      if (this.laggingBlocks(w, vx, vz, Math.max(0, -T.h[i]))) continue;
      if (!this.shallow) return i;
      // in shallow pits dig ahead of the stand (farther from the entrance), never carving a trench behind us
      const vAlong = (vx - this.anchor.x) * this.retX + (vz - this.anchor.z) * this.retZ;
      if (vAlong >= standAlong - 1.5) return i;
      if (fallback < 0) fallback = i;
    }
    return fallback;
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
    const f0Along = this.shallow ? (((f0 % TW) + LOT.x0 - this.anchor.x) * this.retX + (((f0 / TW) | 0) + LOT.z0 - this.anchor.z) * this.retZ) : 0;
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
      const pastFront = this.shallow && ((x - this.anchor.x) * this.retX + (z - this.anchor.z) * this.retZ) > frontAlong + 0.5;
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
  /** A loading spot stays usable only while the ground under the whole truck is open (and finished). */
  spotValid(w: World, s: { x: number; z: number; yaw: number }): boolean {
    const fx = Math.sin(s.yaw), fz = Math.cos(s.yaw);
    for (const k of [-3.6, 0, 3.4]) {
      const x = s.x + fx * k, z = s.z + fz * k;
      if (!w.nav.passable(x, z, 1) || (!this.shallow && !this.onDesign(w, x, z, 0.3))) return false;
    }
    return true;
  }
  /** Truck loading spot near an excavator, reachable from the zone anchor. */
  truckSpot(w: World, ex: number, ez: number): { x: number; z: number; yaw: number } | null {
    const preHold: { x: number; z: number }[] = [];
    for (const en of zoneById.get(this.zone)?.entries ?? []) {
      if (en.hold !== undefined) for (let k = 0; k <= en.hold; k++) preHold.push(en.pts[k]);
    }
    const cands: { x: number; z: number; yaw: number; d: number }[] = [];
    for (const R of [4.8, 5.6, 6.4]) for (let a = 0; a < 16; a++) {
      const ang = (a / 16) * Math.PI * 2;
      const x = ex + Math.sin(ang) * R, z = ez + Math.cos(ang) * R;
      if (!this.shallow && !this.onDesign(w, x, z, 0.3)) continue;
      // penalise spots lying on the approach before the holding bay (avoid folding back past hold)
      const nearApproach = preHold.some((p) => Math.hypot(x - p.x, z - p.z) < 4.5);
      for (let o = 0; o < 8; o++) {
        const yaw = (o / 8) * Math.PI * 2;
        const fx = Math.sin(yaw), fz = Math.cos(yaw);
        const bedX = x - fx * 1.6, bedZ = z - fz * 1.6;
        const bd = Math.hypot(bedX - ex, bedZ - ez);
        if (bd > 6.8 || bd < 3.6) continue;
        let ok = true;
        for (const s of [-3.6, 0, 3.4]) if (!w.nav.passable(x + fx * s, z + fz * s, 1) || (!this.shallow && !this.onDesign(w, x + fx * s, z + fz * s, 0.3))) { ok = false; break; }
        if (!ok) continue;
        // prefer spots whose nose points back toward the way in (easy exit) and that are close to it
        const toA = Math.atan2(this.entry.x - x, this.entry.z - z);
        const align = Math.abs(Math.atan2(Math.sin(toA - yaw), Math.cos(toA - yaw)));
        cands.push({ x, z, yaw, d: Math.hypot(x - this.entry.x, z - this.entry.z) * 0.5 + align * 3 + (nearApproach ? 25 : 0) });
      }
    }
    cands.sort((a, b) => a.d - b.d);
    const from = this.shallow ? this.anchor : this.entry;
    for (const c of cands.slice(0, 10)) {
      if (w.nav.find(from.x, from.z, c.x, c.z, 1, 6000)) return { x: c.x, z: c.z, yaw: c.yaw };
    }
    return null;
  }

}

export class Earthworks {
  pits: Record<string, Pit> = {};
  stockRect: Rect = { x0: 53.5, z0: 22, x1: 63, z1: 43 };
  stockCap = 700;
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
   *  toe of the pile, so the load runs out of the back onto the pile. Null when the pile has grown
   *  so far toward the entrance that no truck can back up to it any more. */
  dumpStand(w: World): { x: number; z: number } | null {
    const x = 57.8, r = this.stockRect;
    let toe = r.z1 - 2;
    for (let z = 18; z < r.z1 - 2; z += 0.5) if (w.terrain.heightAt(x, z) > 0.35) { toe = z; break; }
    const z = Math.min(toe - 5.0, 30);
    return z >= 18.6 ? { x, z } : null;
  }
  /** Highest accessible pile face for loader scooping, staying clear of R3 and the R3/R4 corner. */
  scoopPoint(w: World): { x: number; z: number; tx: number; tz: number } | null {
    const r = this.stockRect; let best: { x: number; z: number; tx: number; tz: number } | null = null, bh = 0.4;
    const clear = (sx: number, sz: number) => sx >= 53.8 && sx <= 62.5 && !(sx < 56.8 && sz > 34.5) && w.terrain.heightAt(sx, sz) < 0.5 && w.nav.passable(sx, sz, 1);
    for (let z = r.z0 + 2; z <= r.z1 - 2; z += 2) for (let x = r.x0 + 2; x <= r.x1 - 1; x += 2) {
      const h = w.terrain.heightAt(x, z);
      if (h > bh) {
        // prefer standing on low ground west of the pile (clear of R3/R4 corner), else south or east
        if (clear(x - 3.6, z)) { bh = h; best = { x: x - 3.6, z, tx: x, tz: z }; }
        else if (z - 3.6 >= 18 && clear(x, z - 3.6)) { bh = h; best = { x, z: z - 3.6, tx: x, tz: z }; }
        else if (clear(x + 3.6, z)) { bh = h; best = { x: x + 3.6, z, tx: x, tz: z }; }
      }
    }
    return best;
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
        if (md < 0.1 || (this.gradePasses[b.id] ?? 0) >= 6) {
          this.prepStage[b.id] = 'compact';
          w.log(`${b.def.name} 整地完成，開始壓實`, 'info', { b: b.id });
        } else if (!w.tasks.countBy((t) => t.type === 'grade' && t.b === b.id)) {
          this.gradePasses[b.id] = (this.gradePasses[b.id] ?? 0) + 1;
          w.tasks.add(w, { type: 'grade', prio: 3, kinds: ['bulldozer'], x: area.x0, z: area.z1, zone: b.id, b: b.id, label: `${b.id}棟整地`, d: { rect: area, target: 0, zone: 'plotD' } });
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
        if (!w.tasks.countBy((t) => t.type === 'backfill' && t.b === b.id) && this.stockVolume(w) > (pit.shallow ? 4 : 10)) {
          w.tasks.add(w, { type: 'backfill', prio: 4 + (pit.shallow ? 0.5 : 0), kinds: ['loader'], x: 50, z: 22, zone: '', b: b.id, label: `${b.id}棟回填`, d: { b: b.id } });
        }
        // what the stockpile cannot cover is bought in, a truckload at a time (two on the way at most)
        const coming = w.tasks.countBy((t) => t.type === 'haul' && t.d.src === 'import');
        if (coming < 2 && def - this.stockVolume(w) - coming * TRUCK_SOIL_CAP > (pit.shallow ? 1 : 4)) {
          w.tasks.add(w, { type: 'haul', prio: 3, kinds: ['dumpTruck'], x: 56, z: 19, zone: '', b: b.id, label: '回填購土', d: { src: 'import', b: b.id } });
        }
      }
    }
    // stockpile maintenance: spread fresh dumps, load out when nearly full
    const vol = this.stockVolume(w);
    const prepping = Object.values(this.prepStage).some((s) => s === 'grade');
    if (vol > 40 && !prepping && !w.tasks.countBy((t) => t.type === 'spread') && w.list.some((e) => e.kind === 'bulldozer' && e.available(w))) {
      if (w.gm - this.backfillT > 240) {
        this.backfillT = w.gm;
        w.tasks.add(w, { type: 'spread', prio: 1, kinds: ['bulldozer'], x: 56, z: 30, zone: '', b: '', label: '土方堆整理', d: { rect: this.stockRect } });
      }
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
  /** Backfill dump points along the pit perimeter. */
  backfillPoint(w: World, b: string): { x: number; z: number; dx: number; dz: number; bound: Rect } | null {
    const pit = this.pits[b]; const br = bRect(w.bmap[b].def); const r = pit.rect;
    if (pit.shallow) {
      const T = w.terrain;
      let best: { x: number; z: number; dx: number; dz: number; bound: Rect } | null = null, bd = -1;
      for (const i of pit.verts) {
        if (!Number.isNaN(T.floor[i])) continue;
        const h = T.h[i];
        if (-h <= bd || -h <= 0.08) continue;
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
          if (dd < cd && dd <= 9.5 && w.nav.passable(q.x, q.z, 1)) { cd = dd; c = q; }
        }
        if (!c) continue;
        bd = -h; best = { x: c.x, z: c.z, dx: x, dz: z, bound: r };
      }
      return best;
    }
    const strips: Rect[] = [
      { x0: r.x0 + 0.5, z0: r.z0 + 0.5, x1: br.x0 - 0.4, z1: r.z1 - 0.5 },
      { x0: br.x1 + 0.4, z0: r.z0 + 0.5, x1: r.x1 - 0.5, z1: r.z1 - 0.5 },
      { x0: br.x0 - 0.4, z0: br.z1 + 0.4, x1: br.x1 + 0.4, z1: r.z1 - 0.5 },
      { x0: br.x0 - 0.4, z0: r.z0 + 0.5, x1: br.x1 + 0.4, z1: br.z0 - 0.4 },
    ];
    let best: { x: number; z: number; dx: number; dz: number; bound: Rect } | null = null, bd = -1;
    for (const s of strips) {
      if (s.x1 - s.x0 < 0.5 || s.z1 - s.z0 < 0.5) continue;
      for (let x = s.x0 + 0.5; x <= s.x1; x += 2) for (let z = s.z0 + 0.5; z <= s.z1; z += 2) {
        const h = w.terrain.heightAt(x, z);
        if (-h > bd) {
          // the loader stands outside the pit edge nearest to this point
          const cands = [{ x: r.x0 - 3.2, z }, { x: r.x1 + 3.2, z }, { x, z: r.z1 + 3.2 }, { x, z: r.z0 - 3.2 }];
          let c = cands[0], cd = Infinity;
          for (const q of cands) { const dd = Math.hypot(q.x - x, q.z - z); if (dd < cd && w.nav.passable(q.x, q.z, 1)) { cd = dd; c = q; } }
          if (cd > 9) continue;
          bd = -h; best = { x: c.x, z: c.z, dx: x, dz: z, bound: s };
        }
      }
    }
    return bd > 0.15 ? best : null;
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
