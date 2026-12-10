import { HOIST, hoistSectionsFor, hoistStopY } from '../hoistGeometry.ts';
import { Entity } from '../entity.ts';
import type { World } from '../world.ts';
import type { Worker } from './worker.ts';

/** How long (sim s) a caller waits before an empty car goes to them first (Hoist.pickNext). */
const HOIST_AGE = 90;
/** A call: who, from and to which floor, and when (sim s; older saves have none). */
interface Req { w: number; from: number; to: number; t?: number }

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
  request(wid: number, from: number, to: number, t = 0) {
    if (from === to) return;
    if (!this.reqs.find((r) => r.w === wid)) this.reqs.push({ w: wid, from, to, t });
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
      // Everyone alighting at this floor steps out through the middle of the doorway, between the two rows of people
      // waiting at the sides (Worker.rideHoist), one after another: nobody steps on while someone in front of them
      // — getting off before them or already out on the landing — is within a step.
      const ex = this.x + HOIST.exitX, ez = this.z;
      const order = this.exiting.slice().sort((a, b) => (w.ent(a)?.x ?? 0) - (w.ent(b)?.x ?? 0) || a - b);
      for (const id of order) {
        const r = w.ent(id) as Worker | undefined;
        if (!r) { this.cancel(id); continue; }
        const dx = ex - r.x, dz = ez - r.z, d = Math.hypot(dx, dz) || 1, before = order.slice(0, order.indexOf(id));
        // (or whom the next step would close in on: two side by side both making for the middle of the doorway)
        const k = Math.min(1, (1.35 * dt) / d), nx = r.x + dx * k, nz = r.z + dz * k;
        const blocked = w.workers().some((o) => {
          if (o === r || !o.onSite || o.mode !== r.mode || o.bId !== r.bId || Math.abs(o.y - r.y) >= 1) return false;
          if (this.exiting.includes(o.id) && !before.includes(o.id)) return false;
          const od = Math.hypot(o.x - r.x, o.z - r.z), nd = Math.hypot(o.x - nx, o.z - nz);
          if (nd < 0.55 && nd < od) return true;
          return od < 0.62 && ((o.x - r.x) * dx + (o.z - r.z) * dz) / d > 0.05 && Math.abs(((o.x - r.x) * dz - (o.z - r.z) * dx) / d) < 0.45;
        });
        // (someone who will not move off the landing: step past them after a while)
        if (blocked && (r.crowdT += dt) < 4) continue;
        if (blocked && r.crowdT - dt < 4) w.stats.count('hoistExitPush');
        if (this.walk(r, ex, ez, dt)) {
          r.inHoist = false; r.crowdT = 0;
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
    const stops = new Set<number>(), old = this.aged(w);
    for (const id of this.riders) { const rq = this.reqs.find((r) => r.w === id); if (rq) stops.add(rq.to); }
    if (this.hasRoom()) {
      for (const r of this.reqs) {
        if (this.riders.includes(r.w) || !this.atLanding(w, r)) continue;
        const rd = Math.sign(r.to - r.from);
        if ((!this.riders.length || rd === this.sweep) && this.onTheWay(r, old)) stops.add(r.from);
      }
    }
    if (!stops.size) for (const r of this.reqs) if (!this.riders.includes(r.w)) stops.add(r.from);
    if (!stops.size) return null;
    // an empty car goes first to whoever has waited longest, once that is over HOIST_AGE: nearest-first alone left the
    // top floor waiting for good while the floors below kept calling
    if (old && !this.riders.length) {
      const dy = hoistStopY(b, old.from) - this.carY;
      if (Math.abs(dy) > 0.05) this.sweep = Math.sign(dy);
      return old.from;
    }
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
  /** The call waiting longest, once that is over HOIST_AGE, with its caller at the landing (not yet riding). */
  private aged(w: World): Req | null {
    let old: Req | null = null;
    for (const r of this.reqs) {
      if (this.riders.includes(r.w) || w.t - (r.t ?? 0) <= HOIST_AGE || !this.atLanding(w, r)) continue;
      if (!old || (r.t ?? 0) < (old.t ?? 0)) old = r;
    }
    return old;
  }
  /** With `old` waiting (aged), only riders getting off on the way to its floor get on: otherwise, with someone
   *  getting on wherever someone got off, the car never came empty and never went to it. */
  private onTheWay(r: Req, old: Req | null): boolean {
    if (!old || r.from === old.from) return true;
    return (r.to - r.from) * (old.from - r.from) > 0 && Math.abs(r.to - r.from) <= Math.abs(old.from - r.from);
  }
  private busyHere(w: World): boolean {
    const lvl = this.target;
    const old = this.aged(w);
    return this.riders.some((id) => this.reqs.find((r) => r.w === id)?.to === lvl) || this.reqs.some((r) => r.from === lvl && !this.riders.includes(r.w) && this.atLanding(w, r) && this.onTheWay(r, old));
  }
  private board(w: World) {
    if (!this.hasRoom()) return false;
    const old = this.aged(w);
    const waiting = this.reqs
      .filter((r) => r.from === this.target && !this.riders.includes(r.w) && this.atLanding(w, r) && this.onTheWay(r, old))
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
