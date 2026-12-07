// Permanent building elevator entity (docs/INTERIOR.md §3.1, §5.2).
// Commissioned when `elevCar` completes; uses collective control to carry workers smoothly
// inside the RC elevator shaft with synchronized sliding doors.
import { Entity } from '../entity.ts';
import type { World } from '../world.ts';
import type { Worker } from './worker.ts';
import type { ElevSpec } from '../interior.ts';

interface ElevReq { w: number; from: number; to: number }

export class Elevator extends Entity {
  b = 'A';
  shaftIdx = 0;
  ready = false;
  carLevel = 0;
  carY = 0;
  target = 0;
  doors = 0; // 0 closed, 1 open
  dir = 0;
  cap = 6;
  riders: number[] = [];
  exiting: number[] = [];
  boardingIds: number[] = [];
  reqs: ElevReq[] = [];
  riderSlots: Record<number, number> = {};
  dwell = 0;
  sweep = 0;

  constructor() { super(); this.kind = 'elevator'; this.j = [0, 0, 0]; }
  override available() { return false; }

  spec(w: World): ElevSpec | undefined {
    return w.bmap[this.b]?.core.elevators[this.shaftIdx];
  }

  private slotPos(el: ElevSpec, idx: number): { x: number; z: number } {
    const cx = (el.x0 + el.x1) * 0.5, cz = (el.z0 + el.z1) * 0.5;
    const tx = -el.dirZ, tz = el.dirX; // lateral axis along door width
    const lat = (idx % 2 === 0 ? -0.32 : 0.32) * Math.min(1, el.carW / 1.5);
    const dep = (Math.floor(idx / 2) - 0.5) * -0.42 * Math.min(1, el.carD / 1.4);
    return { x: cx + el.dirX * dep + tx * lat, z: cz + el.dirZ * dep + tz * lat };
  }

  cancel(wid: number) {
    this.reqs = this.reqs.filter((r) => r.w !== wid);
    this.exiting = this.exiting.filter((id) => id !== wid);
    this.boardingIds = this.boardingIds.filter((id) => id !== wid);
    const ri = this.riders.indexOf(wid);
    if (ri >= 0) this.riders.splice(ri, 1);
    delete this.riderSlots[wid];
  }

  request(wid: number, from: number, to: number) {
    if (!this.ready || from === to) return;
    if (!this.reqs.find((r) => r.w === wid)) this.reqs.push({ w: wid, from, to });
  }

  override update(w: World, dt: number) {
    const b = w.bmap[this.b];
    const el = this.spec(w);
    if (!b || !el) return;
    if (!this.ready) {
      this.carY = b.levelY(b.base);
      this.j[0] = this.carY; this.j[1] = 0; this.j[2] = 0;
      return;
    }
    const ty = b.levelY(this.target);
    // Drop stale requests
    this.reqs = this.reqs.filter((r) => {
      const e = w.ent(r.w) as Worker | undefined;
      if (!e || !e.onSite || e.removed) return false;
      if (this.riders.includes(r.w)) return true;
      const st = e.steps[0] as { k: string; b?: string; to?: number } | undefined;
      return e.mode === 'b' && e.bId === this.b && !!st && st.k === 'v' && st.to === r.to && e.level === r.from;
    });
    for (const id of this.riders.slice()) {
      const wk = w.ent(id) as Worker | undefined;
      if (!wk || wk.inElev !== this.id) this.cancel(id);
    }
    this.exiting = this.exiting.filter((id) => this.riders.includes(id));
    this.boardingIds = this.boardingIds.filter((id) => this.riders.includes(id));

    switch (this.state) {
      case 'idle': {
        this.doors = Math.max(0, this.doors - dt * 1.4);
        if (this.doors > 0) break;
        const next = this.pickNext(w, b);
        if (next !== null) {
          if (next === this.target && Math.abs(this.carY - ty) < 1e-4) this.open();
          else { this.target = next; this.setState('move'); }
        }
        break;
      }
      case 'move': {
        if (this.doors > 0) { this.doors = Math.max(0, this.doors - dt * 1.4); break; }
        const d = ty - this.carY;
        const maxV = b.top >= 8 ? 2.4 : 1.7;
        const v = Math.sign(d) * Math.min(Math.abs(d) * 1.6 + 0.25, maxV);
        this.dir = Math.sign(d);
        if (Math.abs(d) <= Math.abs(v) * dt) { this.carY = ty; this.open(); this.dir = 0; this.speed = 0; }
        else { this.carY += v * dt; this.speed = Math.abs(v); }
        break;
      }
      case 'doors': {
        this.stateT += dt;
        this.doors = Math.min(1, this.doors + dt * 1.4);
        if (this.doors === 1 && this.dwell === 0) {
          this.exiting = this.riders.filter((id) => this.reqs.some((r) => r.w === id && r.to === this.target));
          this.dwell = 1;
        }
        if (this.dwell === 1 && !this.exiting.length) {
          this.board(w, el);
          if (!this.boardingIds.length) this.dwell = 2;
        }
        if (this.stateT > 1.0 && this.dwell === 2) this.setState('idle');
        break;
      }
    }
    this.carLevel = this.target;
    for (const id of this.riders) (w.ent(id) as Worker).y = this.carY;
    if (this.state === 'doors' && this.doors === 1) this.moveRiders(w, el, dt);
    this.j[0] = this.carY; this.j[1] = this.doors; this.j[2] = 1;
  }

  private moveRiders(w: World, el: ElevSpec, dt: number) {
    if (this.exiting.length) {
      for (const id of this.exiting.slice()) {
        const r = w.ent(id) as Worker | undefined;
        if (!r) { this.cancel(id); continue; }
        if (this.walk(r, el.lobbyX, el.lobbyZ, dt)) {
          r.inElev = 0;
          r.elevReq = 0;
          r.level = this.target;
          this.cancel(r.id);
        }
      }
    } else if (this.boardingIds.length) {
      for (const id of this.boardingIds.slice()) {
        const r = w.ent(id) as Worker | undefined;
        const si = this.riderSlots[id];
        if (!r || si === undefined) { this.boardingIds = this.boardingIds.filter((x) => x !== id); continue; }
        const sp = this.slotPos(el, si);
        if (this.walk(r, sp.x, sp.z, dt)) {
          r.yaw = Math.atan2(el.dirX, el.dirZ);
          r.anim = 'idle';
          this.boardingIds = this.boardingIds.filter((x) => x !== id);
        }
      }
    }
  }

  private walk(r: Worker, x: number, z: number, dt: number) {
    const dx = x - r.x, dz = z - r.z, d = Math.hypot(dx, dz);
    const step = 1.45 * dt;
    if (d <= step) { r.x = x; r.z = z; return true; }
    r.x += (dx / d) * step; r.z += (dz / d) * step;
    r.yaw = Math.atan2(dx, dz); r.anim = 'walk';
    return false;
  }

  private open() { this.dwell = 0; this.setState('doors'); }

  private atLobby(w: World, el: ElevSpec, r: ElevReq): boolean {
    const e = w.ent(r.w) as Worker | undefined;
    if (!e || e.level !== r.from) return false;
    return Math.hypot(e.x - el.lobbyX, e.z - el.lobbyZ) < 2.2;
  }

  private pickNext(w: World, b: { levelY(k: number): number }): number | null {
    const el = this.spec(w)!;
    const stops = new Set<number>();
    for (const id of this.riders) { const rq = this.reqs.find((r) => r.w === id); if (rq) stops.add(rq.to); }
    if (this.riders.length < this.cap) {
      for (const r of this.reqs) {
        if (this.riders.includes(r.w) || !this.atLobby(w, el, r)) continue;
        const rd = Math.sign(r.to - r.from);
        if (!this.riders.length || rd === this.sweep) stops.add(r.from);
      }
    }
    if (!stops.size) for (const r of this.reqs) if (!this.riders.includes(r.w)) stops.add(r.from);
    if (!stops.size) return null;
    let best: number | null = null, bd = Infinity;
    for (const s of stops) {
      const dy = b.levelY(s) - this.carY;
      const ahead = this.sweep === 0 || Math.sign(dy) === this.sweep || Math.abs(dy) < 0.05;
      const d = Math.abs(dy) + (ahead ? 0 : 1000);
      if (d < bd) { bd = d; best = s; }
    }
    if (best !== null) { const dy = b.levelY(best) - this.carY; if (Math.abs(dy) > 0.05) this.sweep = Math.sign(dy); }
    return best;
  }

  private board(w: World, el: ElevSpec) {
    if (this.riders.length >= this.cap) return;
    const waiting = this.reqs
      .filter((r) => r.from === this.target && !this.riders.includes(r.w) && this.atLobby(w, el, r))
      .map((r) => ({ r, e: w.ent(r.w) as Worker }))
      .sort((a, b) => a.r.w - b.r.w);
    for (const { r: rq, e } of waiting) {
      if (this.riders.length >= this.cap) break;
      const used = Object.values(this.riderSlots);
      let slot = -1;
      for (let i = 0; i < this.cap; i++) if (!used.includes(i)) { slot = i; break; }
      if (slot < 0) break;
      e.inElev = this.id;
      this.riders.push(rq.w);
      this.riderSlots[rq.w] = slot;
      this.boardingIds.push(rq.w);
    }
  }
}
