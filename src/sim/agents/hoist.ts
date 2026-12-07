import { HOIST, hoistSectionsFor, hoistStopY } from '../hoistGeometry.ts';
import { Entity } from '../entity.ts';
import type { World } from '../world.ts';
import type { Worker } from './worker.ts';

interface Req { w: number; from: number; to: number }

// Fill from the back on either side of the central aisle. Spacing fits the workers' standing width.
const RIDER_SLOTS = [.54, 0, -.54].flatMap((dx) => [-HOIST.queueLane, HOIST.queueLane].map((z) => ({ x: HOIST.carX + dx, z })));

/** Rack-and-pinion construction hoist serving a building's floors. */
export class Hoist extends Entity {
  b = 'A';
  carLevel = 0;      // fractional level position (for display)
  carY = HOIST.groundRise;
  target = 0;
  riders: number[] = [];
  exiting: number[] = [];
  reqs: Req[] = [];
  doors = 0;         // 0 closed, 1 open
  dir = 0;
  cap = RIDER_SLOTS.length;
  riderSlots: Record<number, number> = {};
  boarding = 0;
  boardingIds: number[] = [];
  clearing = 0;
  dwell = 0;       // 0 before unloading, 1 unloading / boarding, 2 ready to close
  topLevel = 0;
  /** Installed mast sections (1.5 m each); grows one by one as sections are hoisted and bolted (P4). */
  mastSections = 0;
  /** True while `hoistOut` is dismantling the exterior construction hoist after permanent elevators are commissioned. */
  dismantling = false;
  sweep = 0;         // travel direction of the current sweep (collective control)

  constructor() { super(); this.kind = 'hoist'; this.j = [this.carY, 0, 0]; }
  override available() { return false; }

  cancel(wid: number) {
    this.reqs = this.reqs.filter((r) => r.w !== wid);
    this.exiting = this.exiting.filter((id) => id !== wid);
    this.boardingIds = this.boardingIds.filter((id) => id !== wid);
    if (this.riders.includes(wid)) this.riders.splice(this.riders.indexOf(wid), 1);
    delete this.riderSlots[wid];
    if (this.boarding === wid) this.boarding = this.boardingIds[0] ?? 0;
  }
  request(wid: number, from: number, to: number) {
    if (from === to) return;
    if (!this.reqs.find((r) => r.w === wid)) this.reqs.push({ w: wid, from, to });
  }

  override update(w: World, dt: number) {
    const b = w.bmap[this.b];
    if (this.dismantling) {
      // Lower car to ground during dismantling (hoistOut drives mastSections down)
      const gY = hoistStopY(b, 0);
      this.doors = Math.max(0, this.doors - dt);
      if (this.carY > gY) this.carY = Math.max(gY, this.carY - 1.8 * dt);
      this.j[0] = this.carY; this.j[1] = this.doors; this.j[2] = this.mastSections;
      return;
    }
    this.topLevel = Math.max(0, b.structureTop());
    if (this.mastSections <= 0) this.mastSections = hoistSectionsFor(b, this.topLevel);
    const ty = hoistStopY(b, this.target);
    // drop requests from workers that no longer exist or left
    this.reqs = this.reqs.filter((r) => {
      const e = w.ent(r.w) as Worker | undefined;
      if (!e || !e.onSite || e.removed) return false;
      if (this.riders.includes(r.w)) return true;
      const st = e.steps[0] as { k: string; b?: string; to?: number } | undefined;
      return e.mode === 'b' && e.bId === this.b && !!st && st.k === 'v' && st.to === r.to && e.level === r.from;
    });
    for (const id of this.riders.slice()) if (!(w.ent(id) as Worker | undefined)?.inHoist) this.cancel(id);
    this.exiting = this.exiting.filter((id) => this.riders.includes(id));
    if (this.boarding && !this.boardingIds.includes(this.boarding)) this.boardingIds.push(this.boarding);
    this.boardingIds = this.boardingIds.filter((id) => this.riders.includes(id));
    this.boarding = this.boardingIds[0] ?? 0;
    switch (this.state) {
      case 'idle': {
        this.doors = Math.max(0, this.doors - dt);
        if (this.doors > 0) break;
        const next = this.pickNext(w, b);
        if (next !== null) {
          if (next === this.target && Math.abs(this.carY - ty) < 1e-5) this.open();
          else { this.target = next; this.setState('move'); }
        }
        break;
      }
      case 'move': {
        // Older saves can contain a departure with the door still closing.
        if (this.doors > 0) { this.doors = Math.max(0, this.doors - dt); break; }
        const d = ty - this.carY;
        const v = Math.sign(d) * Math.min(Math.abs(d) * 1.2 + 0.2, 1.8);
        this.dir = Math.sign(d);
        if (Math.abs(d) <= Math.abs(v) * dt) { this.carY = ty; this.open(); this.dir = 0; this.speed = 0; }
        else this.carY += v * dt;
        if (this.state === 'move') this.speed = Math.abs(v);
        break;
      }
      case 'doors': {
        this.stateT += dt;
        this.doors = Math.min(1, this.doors + dt);
        if (this.doors === 1 && this.dwell === 0) {
          this.exiting = this.riders.filter((id) => this.reqs.some((r) => r.w === id && r.to === this.target));
          this.dwell = 1;
        }
        if (this.dwell === 1 && !this.exiting.length) {
          this.board(w);
          if (!this.boardingIds.length) this.dwell = 2;
        }
        if (this.stateT > 1.2 && this.dwell === 2 && this.riders.every((id) => (w.ent(id)?.x ?? this.x) >= this.x + HOIST.carClearX)) {
          this.setState('idle');
        }
        break;
      }
    }
    this.carLevel = this.target;
    for (const id of this.riders) (w.ent(id) as Worker).y = this.carY;
    if (this.state === 'doors' && this.doors === 1) this.moveRiders(w, dt);
    this.j[0] = this.carY; this.j[1] = this.doors; this.j[2] = this.mastSections;
  }

  private moveRiders(w: World, dt: number) {
    this.clearing = 0;
    if (this.exiting.length) {
      // Everyone alighting at this floor steps straight out together along their own lane.
      for (const id of this.exiting.slice()) {
        const r = w.ent(id) as Worker | undefined;
        if (!r) { this.cancel(id); continue; }
        if (this.walk(r, this.x + HOIST.exitX, r.z, dt)) {
          r.inHoist = false;
          r.level = this.target;
          this.cancel(r.id);
        }
      }
    } else if (this.boardingIds.length) {
      // Waiting workers walk into their assigned car slots simultaneously instead of one by one.
      for (const id of this.boardingIds.slice()) {
        const r = w.ent(id) as Worker | undefined;
        const slotIdx = this.riderSlots[id];
        if (!r || slotIdx === undefined) { this.boardingIds = this.boardingIds.filter((x) => x !== id); continue; }
        const slot = RIDER_SLOTS[slotIdx];
        if (this.walk(r, this.x + slot.x, this.z + slot.z, dt)) {
          r.yaw = -Math.PI / 2;
          r.anim = 'idle';
          this.boardingIds = this.boardingIds.filter((x) => x !== id);
        }
      }
      this.boarding = this.boardingIds[0] ?? 0;
    } else if (this.dwell === 2) {
      // A save made with the old cage layout can have riders still crossing the threshold.
      for (const id of this.riders) {
        const r = w.ent(id) as Worker;
        if (this.riderSlots[id] === undefined && r.x < this.x + HOIST.carClearX) this.walk(r, this.x + HOIST.carX, r.z, dt);
      }
    }
  }

  private walk(r: Worker, x: number, z: number, dt: number) {
    const dx = x - r.x, dz = z - r.z, d = Math.hypot(dx, dz);
    const step = 1.35 * dt;
    if (d <= step) { r.x = x; r.z = z; return true; }
    r.x += dx * step / d; r.z += dz * step / d;
    r.yaw = Math.atan2(dx, dz);
    r.anim = 'walk';
    return false;
  }

  private open() {
    this.dwell = 0;
    this.setState('doors');
  }

  /** A requester queued on or right behind the landing deck ready to board together. */
  private atLanding(w: World, r: Req): boolean {
    const e = w.ent(r.w) as Worker | undefined;
    if (!e || e.level !== r.from) return false;
    const dx = e.x - (this.x + HOIST.exitX);
    return dx >= -HOIST.queuePitch * 4 - 0.3 && dx <= 0.3 && Math.abs(e.z - this.z) <= HOIST.landingHalf + 0.25;
  }
  private hasRoom() {
    return this.riders.length < Math.min(this.cap, RIDER_SLOTS.length) && this.riders.every((id) => this.riderSlots[id] !== undefined);
  }
  /** Collective control: serve riders' destinations and pick up people already waiting on the
   *  way (same direction), sweeping in one direction before reversing. Floors where the caller is
   *  still walking to the landing are only visited when nobody is waiting anywhere — otherwise one
   *  slow (or stuck) caller kept the car cycling its doors on that floor. */
  private pickNext(w: World, b: { levelY(k: number): number }): number | null {
    const stops = new Set<number>();
    for (const id of this.riders) { const rq = this.reqs.find((r) => r.w === id); if (rq) stops.add(rq.to); }
    if (this.hasRoom()) {
      for (const r of this.reqs) {
        if (this.riders.includes(r.w) || !this.atLanding(w, r)) continue;
        const rd = Math.sign(r.to - r.from);
        if (!this.riders.length || rd === this.sweep) stops.add(r.from);
      }
    }
    if (!stops.size) for (const r of this.reqs) if (!this.riders.includes(r.w)) stops.add(r.from);
    if (!stops.size) return null;
    // don't reopen on this floor when nobody here boards or alights and there is somewhere else to go
    if (stops.size > 1 && Math.abs(hoistStopY(b, this.target) - this.carY) < 0.05 && !this.busyHere(w)) stops.delete(this.target);
    let best: number | null = null, bd = Infinity;
    for (const s of stops) {
      const dy = hoistStopY(b, s) - this.carY;
      const ahead = this.sweep === 0 || Math.sign(dy) === this.sweep || Math.abs(dy) < 0.05;
      const d = Math.abs(dy) + (ahead ? 0 : 1000);
      if (d < bd) { bd = d; best = s; }
    }
    if (best !== null) { const dy = hoistStopY(b, best) - this.carY; if (Math.abs(dy) > 0.05) this.sweep = Math.sign(dy); }
    return best;
  }
  private busyHere(w: World): boolean {
    const lvl = this.target;
    return this.riders.some((id) => this.reqs.find((r) => r.w === id)?.to === lvl) || this.reqs.some((r) => r.from === lvl && !this.riders.includes(r.w) && this.atLanding(w, r));
  }
  private board(w: World) {
    if (!this.hasRoom()) return false;
    const waiting = this.reqs
      .filter((r) => r.from === this.target && !this.riders.includes(r.w) && this.atLanding(w, r))
      .map((r) => ({ r, e: w.ent(r.w) as Worker }))
      .sort((a, b) => b.e.x - a.e.x || a.r.w - b.r.w);
    let admitted = 0;
    for (const { r: rq, e } of waiting) {
      if (!this.hasRoom()) break;
      const occupied = Object.values(this.riderSlots);
      const laneSign = e.z >= this.z ? 1 : -1;
      // Prefer a slot on the worker's own queue lane (back-to-front) so both lanes walk straight in together.
      let slot = RIDER_SLOTS.findIndex((s, i) => !occupied.includes(i) && Math.sign(s.z) === laneSign);
      if (slot < 0) slot = RIDER_SLOTS.findIndex((_, i) => !occupied.includes(i));
      if (slot < 0) break;
      e.inHoist = true;
      this.riders.push(rq.w);
      this.riderSlots[rq.w] = slot;
      this.boardingIds.push(rq.w);
      admitted++;
    }
    this.boarding = this.boardingIds[0] ?? 0;
    return admitted > 0;
  }
}
