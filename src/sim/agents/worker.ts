import { Entity } from '../entity.ts';
import type { World } from '../world.ts';
import type { Trade, Material } from '../config.ts';
import { WORK_START_MIN, WORK_END_MIN, LUNCH_START_MIN, LUNCH_END_MIN, WAGE_PER_DAY, TS, TRADE_LABEL } from '../config.ts';
import type { Task } from '../tasks.ts';
import { MUSTER_POINT, REST_POINT, WORKER_GATE, WORKER_SPAWN, YARD_RECT, bRect } from '../layout.ts';
import type { Building } from '../building.ts';
import { approach, clamp } from '../../core/math.ts';
import { HOIST, hoistStopY } from '../hoistGeometry.ts';
import { stairFlightWaypoints } from '../interior.ts';
import type { Elevator } from './elevator.ts';

export type Loc = { mode: 'g'; x: number; z: number } | { mode: 'b'; b: string; level: number; x: number; z: number };
type Step =
  | { k: 'g'; pts: number[] }
  | { k: 'b'; x: number; z: number }
  | { k: 'enter'; b: string }
  | { k: 'exit' }
  | { k: 'v'; b: string; to: number; via?: 'hoist' | 'extStair' | 'stair' | 'elev' };

const FIRST_NAMES = [
  'Mike', 'Dave', 'Chris', 'Dan', 'Matt', 'Jake', 'Ryan', 'Nick', 'Tom', 'Sam',
  'Joe', 'Ben', 'Alex', 'Mark', 'Luke', 'Eric', 'Kyle', 'Greg', 'Brad', 'Josh',
  'Carlos', 'Luis', 'Marco', 'Tony', 'Ray', 'Frank', 'Scott', 'Kevin', 'Brian', 'Paul',
  'Sean', 'Owen', 'Cole', 'Sarah', 'Rachel', 'Megan', 'Elena', 'Hannah', 'Lauren', 'Maya',
];
const LAST_NAMES = [
  'Miller', 'Johnson', 'Davis', 'Wilson', 'Clark', 'Lewis', 'Walker', 'Hall', 'Allen', 'Young',
  'King', 'Wright', 'Scott', 'Green', 'Baker', 'Adams', 'Nelson', 'Hill', 'Carter', 'Turner',
  'Parker', 'Collins', 'Murphy', 'Cooper', 'Reed', 'Bailey', 'Brooks', 'Kelly', 'Ward', 'Cox',
  'Howard', 'Rivera', 'Gomez', 'Torres', 'Morales', 'Ortiz', 'Kowalski', 'Novak', 'Russo', 'Conti',
  'Sullivan', 'Walsh', 'Doyle', 'Olsen', 'Jensen', 'Weber', 'Keller', 'Vargas',
];
/** Deterministic American-style worker name paired with the canonical trade label (translated at display time). */
export function pickWorkerName(rng: { int(a: number, b: number): number }, trade: Trade): string {
  const first = FIRST_NAMES[rng.int(0, FIRST_NAMES.length - 1)];
  const last = LAST_NAMES[rng.int(0, LAST_NAMES.length - 1)];
  return `${first} ${last}（${TRADE_LABEL[trade]}）`;
}

const WALK = 1.35;
const LABOR_WAIT = { x: -12.5, z: -24 };
/** True if (x, z) is on a road tile or within `m` m of one (inside vehicle lateral overhang). */
function nearRoad(w: World, x: number, z: number, m = 1.5): boolean {
  return w.isRoadAt(x, z) || w.isRoadAt(x + m, z) || w.isRoadAt(x - m, z) || w.isRoadAt(x, z + m) || w.isRoadAt(x, z - m);
}

export class Worker extends Entity {
  trade: Trade = 'laborer';
  onSite = false;
  /** On the ground, in a building, or on the tower crane (erectors: positions from src/sim/craneWorks.ts). */
  mode: 'g' | 'b' | 'c' = 'g';
  /** On the crane: mast-local position, height above the mast base ('m') or relative to the slewing support ('s'),
   *  and the waypoints still to go (x, y, z, ref as 0 / 1). */
  cx = 0; cy = 0; cz = 0; cref: 'm' | 's' = 'm';
  cpath: number[] = [];
  bId = '';
  level = 0;
  steps: Step[] = [];
  pi = 0;
  anim = 'idle';
  animT = 0;
  carry: Material | 'scaffold' | 'lagging' | '' = '';
  carryAmt = 0;
  phase = '';
  workT = 0;
  arriveOffset = 0;
  inHoist = false;
  hoistReq = false;
  /** Entity id of permanent building Elevator currently ridden (0 = none). */
  inElev = 0;
  /** Entity id of permanent building Elevator currently requested (0 = none). */
  elevReq = 0;
  /** Flattened [x, y, z, ...] waypoints for continuous interior RC stair walking. */
  stairPts: number[] = [];
  stairIdx = 0;
  vT = 0;            // vertical progress (stairs)
  climbing = false;
  vY0 = 0;
  idleT = 0;
  skill = 1;
  pauseT = 0;
  evadeT = 0;
  constructor() { super(); this.kind = 'worker'; this.halfL = 0.3; this.halfW = 0.3; }

  /** Dismissed: finishing up and walking off site for good. */
  dismissed = false;
  /** Last day / night whose wage has been paid. */
  paidDay = -1; paidNight = -1;
  /** Standing spot claimed at a waiting / rest area ('' = none), so crews there never stand inside each other. */
  spotK = ''; spotX = 0; spotZ = 0;
  /** Step ladder set up for high rebar work: 1 while it stands at ladX / ladY (floor) / ladZ facing ladYaw; ladT times
   *  setting it up / folding it. */
  lad = 0; ladX = 0; ladY = 0; ladZ = 0; ladYaw = 0; ladT = 0;
  override available(w: World): boolean {
    return this.onSite && !this.dismissed && this.taskId === 0 && this.state === 'idle' && w.isWorkTime() && !w.isLunch();
  }
  override label() { return this.name; }

  // ------------------------------------------------------------------ movement
  locNow(): Loc {
    return this.mode !== 'b' ? { mode: 'g', x: this.x, z: this.z } : { mode: 'b', b: this.bId, level: this.level, x: this.x, z: this.z };
  }
  /** Pick the best vertical route between `from` and `to` inside building `b` (interior stair -> permanent elevator -> exterior hoist/stair). */
  private pickVertical(w: World, b: Building, from: number, to: number): { via: 'hoist' | 'extStair' | 'stair' | 'elev'; x: number; z: number } {
    const hi = Math.max(from, to), diff = Math.abs(to - from);
    const stairOk = b.stairReadyTo(hi);
    const elev = w.elevatorFor(b.id);
    const hoist = b.def.access.kind === 'hoist' ? w.hoistFor(b.id) : undefined;
    const hoistOk = !!hoist && !hoist.dismantling;
    // Prefer permanent interior RC stair for short 1-2 storey hops or on low-rise buildings once ready
    if (stairOk && (diff <= 2 || (!hoistOk && !elev) || (b.def.access.kind === 'stair' && !elev))) {
      return { via: 'stair', x: b.core.stair.outsideX, z: b.core.stair.outsideZ };
    }
    // Prefer commissioned permanent elevator once hoist is dismantled or on buildings without a hoist
    if (elev && (!hoistOk || b.def.access.kind !== 'hoist')) {
      const sp = elev.spec(w)!;
      return { via: 'elev', x: sp.lobbyX, z: sp.lobbyZ };
    }
    if (hoistOk) return { via: 'hoist', x: b.def.access.x, z: b.def.access.z };
    if (stairOk) return { via: 'stair', x: b.core.stair.outsideX, z: b.core.stair.outsideZ };
    return { via: b.def.access.kind === 'hoist' ? 'hoist' : 'extStair', x: b.def.access.x, z: b.def.access.z };
  }
  goTo(w: World, dest: Loc): boolean {
    const steps: Step[] = [];
    let cx = this.x, cz = this.z;
    let inB = this.mode === 'b' ? this.bId : '';
    let lvl = this.level;
    if (inB) {
      const b = w.bmap[inB];
      const acc = b.def.access;
      if (dest.mode === 'b' && dest.b === inB) {
        if (dest.level !== lvl) {
          const v = this.pickVertical(w, b, lvl, dest.level);
          steps.push({ k: 'b', x: v.x, z: v.z });
          steps.push({ k: 'v', b: inB, to: dest.level, via: v.via });
        }
        steps.push({ k: 'b', x: dest.x, z: dest.z });
        this.steps = steps; this.pi = 0; return true;
      }
      if (lvl !== b.base) {
        const v = this.pickVertical(w, b, lvl, b.base);
        steps.push({ k: 'b', x: v.x, z: v.z });
        steps.push({ k: 'v', b: inB, to: b.base, via: v.via });
      }
      steps.push({ k: 'b', x: acc.x, z: acc.z });
      steps.push({ k: 'exit' });
      cx = acc.x; cz = acc.z; inB = ''; lvl = 0;
    }
    let gx: number, gz: number;
    if (dest.mode === 'g') { gx = dest.x; gz = dest.z; }
    else { const acc = w.bmap[dest.b].def.access; gx = acc.x; gz = acc.z; }
    if (Math.hypot(gx - cx, gz - cz) > 0.3) {
      const av = w.traffic.workerMask(w);
      const path = w.nav.find(cx, cz, gx, gz, 0, 14000, av) || w.nav.find(cx, cz, gx, gz, 0);
      if (!path) return false;
      const flat: number[] = [];
      for (const p of path) flat.push(p.x, p.z);
      steps.push({ k: 'g', pts: flat });
    }
    if (dest.mode === 'b') {
      const b = w.bmap[dest.b];
      steps.push({ k: 'enter', b: dest.b });
      if (dest.level !== b.base) {
        const v = this.pickVertical(w, b, b.base, dest.level);
        if (Math.hypot(v.x - b.def.access.x, v.z - b.def.access.z) > 0.4) steps.push({ k: 'b', x: v.x, z: v.z });
        steps.push({ k: 'v', b: dest.b, to: dest.level, via: v.via });
      }
      steps.push({ k: 'b', x: dest.x, z: dest.z });
    }
    this.steps = steps; this.pi = 0;
    return true;
  }
  get moving() { return this.steps.length > 0; }

  /** Execute movement steps; returns true when done. */
  move(w: World, dt: number): boolean {
    const st = this.steps[0];
    // A reassigned worker may be walking a new route after giving up a hoist or elevator request.
    if (!this.inHoist && st?.k !== 'v') this.hoistReq = false;
    if (!this.inElev && st?.k !== 'v') this.elevReq = 0;
    if (!st) return true;
    const sp = WALK * w.workFactor() * (this.carry ? 0.85 : 1);
    if (st.k === 'g' || st.k === 'b') {
      let tx: number, tz: number;
      if (st.k === 'g') { tx = st.pts[this.pi * 2]; tz = st.pts[this.pi * 2 + 1]; }
      else { tx = st.x; tz = st.z; }
      const dx = tx - this.x, dz = tz - this.z, d = Math.hypot(dx, dz);
      if (d > 0.02) {
        const yaw = Math.atan2(dx, dz);
        this.yaw = yaw;
        const ns = Math.min(d, sp * dt);
        const nx = this.x + (dx / d) * ns, nz = this.z + (dz / d) * ns;
        if (this.evadeT > 0) this.evadeT = Math.max(0, this.evadeT - dt);
        const blk = st.k === 'g'
          ? (this.evadeT > 0 ? w.traffic.inVehicle(nx, nz, 0.12) : w.traffic.pedestrianCheck(this.x, this.z, yaw, this.id))
          : null;
        if (blk) {
          const prevP = this.pauseT;
          this.pauseT += dt; this.speed = 0; this.anim = 'idle';
          // if we are standing on/beside a road in front of a moving vehicle, or the vehicle is waiting for us, step off
          // its way rather than freezing (for a parked/unloading vehicle that is not waiting on us, re-route around it)
          const stopped = Math.abs(blk.speed) < 0.3;
          const wantEvade = (blk.blocker === this.id || (!stopped && nearRoad(w, this.x, this.z, 1.4)))
            && ((prevP < 0.2 && this.pauseT >= 0.2) || Math.floor(this.pauseT / 1.8) !== Math.floor(prevP / 1.8));
          if (wantEvade) {
            this.makeWay(w, blk);
            return false;
          }
          // blocked by a stopped vehicle (or waited long enough): re-route around vehicles rather than walking through
          if (st.k === 'g' && (stopped ? (prevP < 0.1 && this.pauseT >= 0.1 || Math.floor(this.pauseT / 1.5) !== Math.floor(prevP / 1.5)) : (this.pauseT >= 2.5 && Math.floor(this.pauseT / 2) !== Math.floor(prevP / 2)))) {
            const gx = st.pts[st.pts.length - 2], gz = st.pts[st.pts.length - 1];
            const path = w.nav.find(this.x, this.z, gx, gz, 0, 14000, w.traffic.workerMask(w, 0.7))
              || w.nav.find(this.x, this.z, gx, gz, 0, 14000, w.traffic.workerMask(w, 0.35));
            if (path && path.length) {
              const flat: number[] = [];
              for (const p of path) flat.push(p.x, p.z);
              st.pts = flat; this.pi = 0;
              return false;
            }
            // If the goal sits right beside a stopped vehicle (e.g. rigging a flatbed or pad beside a parked forklift),
            // detour cleanly around its corners, alternating ends on retry if one end is blocked.
            if (stopped && this.pauseT >= 3 && this.evadeT <= 0 && Math.hypot(gx - this.x, gz - this.z) > 1.2) {
              const sY = Math.sin(blk.yaw), cY = Math.cos(blk.yaw);
              const side1 = (this.x - blk.x) * cY - (this.z - blk.z) * sY >= 0 ? 1 : -1;
              const side2 = (gx - blk.x) * cY - (gz - blk.z) * sY >= 0 ? 1 : -1;
              const end0 = (this.x - blk.x) * sY + (this.z - blk.z) * cY >= 0 ? 1 : -1;
              const flip = Math.floor(this.pauseT / 3) % 2 === 0 ? -1 : 1;
              const corner = (eS: number, sS: number): [number, number] => [
                blk.x + cY * sS * (blk.halfW + 1.05) + sY * eS * (blk.halfL + 1.05),
                blk.z - sY * sS * (blk.halfW + 1.05) + cY * eS * (blk.halfL + 1.05),
              ];
              for (const eS of [end0 * flip, -end0 * flip]) {
                const [c1x, c1z] = corner(eS, side1);
                if (w.traffic.inVehicle(c1x, c1z, 0.25)) continue;
                const pts = [c1x, c1z];
                let dLen = Math.hypot(c1x - this.x, c1z - this.z);
                if (side2 !== side1) {
                  const [c2x, c2z] = corner(eS, side2);
                  if (w.traffic.inVehicle(c2x, c2z, 0.25)) continue;
                  dLen += Math.hypot(c2x - c1x, c2z - c1z) + Math.hypot(gx - c2x, gz - c2z);
                  pts.push(c2x, c2z);
                } else {
                  dLen += Math.hypot(gx - c1x, gz - c1z);
                }
                pts.push(gx, gz);
                st.pts = pts; this.pi = 0; this.evadeT = Math.min(12, dLen / WALK + 0.8);
                return false;
              }
            }
          }
          // If already standing right beside a stopped vehicle that occupies the exact goal point (e.g. rigging a pad
          // beside a parked forklift), complete the walk step from here rather than deadlocking the crane forever.
          if (stopped && this.pauseT >= 10 && st.k === 'g') {
            const gx = st.pts[st.pts.length - 2], gz = st.pts[st.pts.length - 1];
            if (Math.hypot(gx - this.x, gz - this.z) <= 2.2) {
              this.pauseT = 0; this.steps.shift(); this.pi = 0; this.updateY(w, dt);
              return false;
            }
          }
          // never step directly into a vehicle's body even after waiting
          if (this.pauseT < 10 || w.traffic.inVehicle(nx, nz, stopped ? 0.08 : 0.35)) return false;
        } else this.pauseT = 0;
        const s = ns;
        this.x += (dx / d) * s; this.z += (dz / d) * s;
        this.speed = sp;
        this.anim = this.carry ? 'carry' : 'walk';
      }
      if (d <= sp * dt + 0.02) {
        if (st.k === 'g' && this.pi < st.pts.length / 2 - 1) this.pi++;
        else { this.steps.shift(); this.pi = 0; }
      }
      this.updateY(w, dt);
      return false;
    }
    if (st.k === 'enter') {
      const b = w.bmap[st.b];
      this.mode = 'b'; this.bId = st.b; this.level = b.base; this.steps.shift(); this.updateY(w, dt); return false;
    }
    if (st.k === 'exit') { this.mode = 'g'; this.bId = ''; this.level = 0; this.steps.shift(); this.updateY(w, dt); return false; }
    if (st.k === 'v') {
      const b = w.bmap[st.b];
      if (st.via === 'stair') return this.climbInterior(w, b, st.to, dt);
      if (st.via === 'elev') return this.rideElevator(w, b, st.to, dt);
      if (st.via === 'hoist' || (!st.via && b.def.access.kind === 'hoist')) return this.rideHoist(w, b, st.to, dt);
      return this.climb(w, b, st.to, dt);
    }
    return true;
  }
  /** Walk continuously along the building's permanent double-flight RC stairwell (AGENTS.md rule 2). */
  private climbInterior(w: World, b: Building, to: number, dt: number): boolean {
    const st = b.core.stair;
    if (!this.climbing || !this.stairPts.length) {
      const dir = Math.sign(to - this.level);
      if (dir === 0) { this.climbing = false; this.stairPts = []; this.steps.shift(); this.updateY(w); return false; }
      const flat: number[] = [];
      for (let lv = this.level; lv !== to; lv += dir) {
        const yLo = b.levelY(dir > 0 ? lv : lv - 1);
        const yHi = b.levelY(dir > 0 ? lv + 1 : lv);
        const pts = stairFlightWaypoints(st, yLo, yHi, dir > 0);
        for (const p of pts) flat.push(p.x, p.y, p.z);
      }
      flat.push(st.outsideX, b.levelY(to), st.outsideZ);
      this.stairPts = flat;
      this.stairIdx = 0;
      this.climbing = true;
    }
    const tx = this.stairPts[this.stairIdx * 3];
    const ty = this.stairPts[this.stairIdx * 3 + 1];
    const tz = this.stairPts[this.stairIdx * 3 + 2];
    const dx = tx - this.x, dy = ty - this.y, dz = tz - this.z;
    const d = Math.hypot(dx, dy, dz);
    const sp = 1.05 * w.workFactor() * (this.carry ? 0.85 : 1);
    if (d <= sp * dt + 0.02) {
      this.x = tx; this.y = ty; this.z = tz;
      this.stairIdx++;
      if (this.stairIdx * 3 >= this.stairPts.length) {
        this.level = to; this.climbing = false; this.stairPts = []; this.stairIdx = 0;
        this.steps.shift(); this.updateY(w);
        return false;
      }
    } else {
      const f = (sp * dt) / d;
      this.x += dx * f; this.y += dy * f; this.z += dz * f;
      if (Math.hypot(dx, dz) > 0.01) this.yaw = Math.atan2(dx, dz);
      this.speed = sp;
      this.anim = Math.abs(dy) > 0.01 ? 'climb' : (this.carry ? 'carry' : 'walk');
    }
    return false;
  }
  /** Ride a commissioned permanent building elevator between floors. */
  private rideElevator(w: World, b: Building, to: number, dt: number): boolean {
    let elev = (this.inElev || this.elevReq) ? (w.ent(this.inElev || this.elevReq) as Elevator | undefined) : undefined;
    if (!elev || !elev.ready) elev = w.elevatorFor(b.id);
    if (!elev) {
      // Fallback smoothly to interior stairs if elevator not yet ready
      return this.climbInterior(w, b, to, dt);
    }
    if (this.level === to && !this.inElev) {
      elev.cancel(this.id);
      this.elevReq = 0; this.steps.shift(); this.wait = ''; this.updateY(w);
      return false;
    }
    if (this.inElev) { this.anim = 'idle'; this.wait = ''; return false; }
    if (!elev.reqs.some((r) => r.w === this.id && r.to === to)) {
      elev.cancel(this.id);
      elev.request(this.id, this.level, to);
    }
    this.elevReq = elev.id;
    const sp = elev.spec(w)!;
    const tx = -sp.dirZ, tz = sp.dirX;
    const side = (this.id % 2 === 0 ? -1 : 1) * 0.45;
    const qx = sp.lobbyX + tx * side, qz = sp.lobbyZ + tz * side;
    const d = Math.hypot(qx - this.x, qz - this.z);
    this.anim = 'idle';
    if (d > 0.02) {
      const step = Math.min(d, 0.06);
      this.x += ((qx - this.x) / d) * step; this.z += ((qz - this.z) / d) * step;
      if (d > 0.1) { this.yaw = Math.atan2(qx - this.x, qz - this.z); this.anim = 'walk'; }
    } else {
      this.yaw = Math.atan2(-sp.dirX, -sp.dirZ);
    }
    this.wait = 'elevator';
    this.updateY(w, dt);
    return false;
  }
  private climb(w: World, b: Building, to: number, dt: number): boolean {
    const y0 = b.levelY(this.level), y1 = b.levelY(to);
    if (!this.climbing) { this.climbing = true; this.vY0 = y0; this.vT = 0; }
    const dir = Math.sign(y1 - y0);
    this.vT += dt * 0.42 * w.workFactor();
    const total = Math.abs(y1 - y0);
    const p = Math.min(this.vT, total);
    this.y = y0 + dir * p;
    // zig-zag along the stair flights
    const flightH = 1.8;
    const f = Math.floor(p / flightH), fr = (p / flightH) - f;
    const acc = b.def.access;
    const along = ((f % 2 === 0) ? fr : 1 - fr) * 2.6 - 1.3;
    const lat = (f % 2 === 0 ? -0.45 : 0.45);
    const alongX = acc.side === 'e' || acc.side === 'w' ? 0 : 1;
    this.x = acc.x + (alongX ? along : lat); this.z = acc.z + (alongX ? lat : along);
    this.yaw = alongX ? (((f % 2 === 0) === dir > 0) ? Math.PI / 2 : -Math.PI / 2) : (((f % 2 === 0) === dir > 0) ? 0 : Math.PI);
    this.anim = 'climb';
    if (this.vT >= total) {
      this.level = to; this.climbing = false; this.steps.shift();
      this.x = acc.x; this.z = acc.z; this.updateY(w);
      return false;
    }
    return false;
  }
  private rideHoist(w: World, b: Building, to: number, dt: number): boolean {
    const hoist = w.hoistFor(b.id);
    if (!hoist || hoist.dismantling) {
      this.hoistReq = false;
      const elev = w.elevatorFor(b.id);
      if (elev) return this.rideElevator(w, b, to, dt);
      if (b.stairReadyTo(Math.max(this.level, to))) return this.climbInterior(w, b, to, dt);
      this.level = to; this.steps.shift(); this.updateY(w); return false;
    }
    if (this.level === to && !this.inHoist) {
      hoist.cancel(this.id);
      this.hoistReq = false; this.steps.shift(); this.wait = ''; this.updateY(w);
      return false;
    }
    if (this.inHoist) { this.anim = 'idle'; this.wait = ''; return false; }
    if (!hoist.reqs.some((r) => r.w === this.id && r.to === to)) {
      hoist.cancel(this.id);
      hoist.request(this.id, this.level, to);
    }
    this.hoistReq = true;
    // Queue to either side of the doors, keeping the middle of the landing clear for exiting riders.
    const side = this.id % 2;
    const q = w.workers().filter((o) => o.hoistReq && !o.inHoist && o.mode === this.mode && o.bId === this.bId && o.level === this.level && o.id % 2 === side).sort((a, c) => a.id - c.id);
    const k = Math.max(0, q.indexOf(this));
    const lx = hoist.x + HOIST.exitX - k * HOIST.queuePitch, lz = hoist.z + (side ? HOIST.queueLane : -HOIST.queueLane);
    const d = Math.hypot(lx - this.x, lz - this.z);
    this.anim = 'idle';
    if (d > 0.02) {
      const st = Math.min(d, 0.05);
      this.x += ((lx - this.x) / d) * st; this.z += ((lz - this.z) / d) * st;
      if (d > 0.1) this.anim = 'walk';
    }
    this.wait = 'hoist';
    this.updateY(w, dt);
    return false;
  }
  updateY(w: World, dt = 0) {
    if (this.mode === 'c') return;   // the crane works place erectors on the crane
    const b = this.mode === 'b' ? w.bmap[this.bId] : undefined;
    const ground = w.groundY(this.x, this.z);
    let ty = b ? b.floorYAt(this.level, this.x, this.z, ground) : ground;
    if (b?.def.access.kind === 'hoist' && this.level === 0) {
      const access = b.def.access, sill = access.x - HOIST.exitX + HOIST.landingEndX;
      if (this.x >= b.rect.x1 + .022 && this.x <= sill && Math.abs(this.z - access.z) < HOIST.landingHalf) ty = hoistStopY(b, 0);
    }
    this.y = dt > 0 ? approach(this.y, ty, 1.2 * dt) : ty;
  }

  // ------------------------------------------------------------------ lifecycle
  override update(w: World, dt: number) {
    this.stateT += dt;
    this.animT += dt;
    const min = w.clock.minOfDay;
    const work = w.isWorkTime();
    if (!this.onSite) {
      const arrive = WORK_START_MIN - 25 + this.arriveOffset;
      if ((work || (min >= arrive && min < WORK_END_MIN)) && !w.isLunch()) this.arrive(w);
      return;
    }
    if (this.inHoist || this.inElev) return; // hoist or permanent elevator carries us
    switch (this.state) {
      case 'arrive':
        if (this.move(w, dt)) { this.setState('idle'); this.anim = 'idle'; }
        break;
      case 'idle': {
        this.wait = '';
        if (!work || this.dismissed) { this.startLeave(w); break; }
        if (w.isLunch()) { this.startLunch(w); break; }
        if (this.moving) { this.move(w, dt); break; }
        // Safety net: never linger idle outside a building's slab footprint (e.g. after task interrupt)
        if (this.mode === 'b' && this.bId) {
          const b = w.bmap[this.bId];
          if (b) {
            const r = b.rect;
            if (this.x < r.x0 || this.x > r.x1 || this.z < r.z0 || this.z > r.z1) {
              const ix = Math.max(r.x0 + 0.6, Math.min(r.x1 - 0.6, this.x));
              const iz = Math.max(r.z0 + 0.6, Math.min(r.z1 - 0.6, this.z));
              this.goTo(w, { mode: 'b', b: this.bId, level: this.level, x: ix, z: iz });
              break;
            }
          }
        }
        this.anim = 'idle'; this.speed = 0;
        // step out of the path of an oncoming vehicle before it reaches us
        if (this.mode === 'g') {
          const oncoming = w.traffic.approachingVehicle(this.x, this.z);
          if (oncoming) { this.makeWay(w, oncoming); break; }
        }
        // never stand inside another person or a parked vehicle: step aside if someone or a vehicle is here
        if (this.idleT < dt * 1.5 || this.idleT % 3 < dt) this.stepAside(w);
        this.idleT += dt;
        // standing in the material yard (forklift aisle) is cleared quickly; elsewhere crews linger a while first
        const inYard = this.mode !== 'b' && this.x > YARD_RECT.x0 - 1 && this.x < YARD_RECT.x1 + 1 && this.z > YARD_RECT.z0 - 1 && this.z < YARD_RECT.z1 + 1;
        if (this.idleT > (this.mode === 'b' ? 150 : inYard ? 2 : 25)) {
          this.idleT = 0;
          // go to a waiting spot so idle crews don't stand inside work areas
          const wb = this.waitBase(w);
          if (this.mode === 'b' || inYard || Math.hypot(this.x - wb.x, this.z - wb.z) > 14) {
            const p = this.waitSpot(w);
            this.goTo(w, { mode: 'g', x: p.x, z: p.z });
          }
        }
        break;
      }
      case 'task': {
        const t = w.tasks.get(this.taskId);
        if (!t) { this.setState('idle'); this.carry = ''; break; }
        // shift over: interruptible work stops (pours pause overnight, items in hand are finished; crane foundation tasks follow regular shifts)
        if ((!work || (w.isLunch() && t.type === 'crane' && t.d.found)) && t.type !== 'carry' && !(t.type === 'crane' && !t.d.found) && !(t.type === 'elem' && (this.phase === 'work' || this.phase === 'complete' || this.phase === 'return'))) {
          w.tasks.release(w, t); this.finishTask(w); this.steps = []; this.hoistReq = false; this.inHoist = false; this.elevReq = 0; this.inElev = 0; this.climbing = false; this.stairPts = [];
          break;
        }
        w.workerTask(this, t, dt);
        break;
      }
      case 'lunch':
        if (this.moving) { this.move(w, dt); break; }
        this.anim = 'sit';
        if (!w.isLunch()) { this.setState('idle'); this.idleT = 30; this.spotK = ''; }
        break;
      case 'leave':
        if (this.move(w, dt)) {
          if (Math.hypot(this.x - WORKER_GATE.x, this.z - WORKER_GATE.z) < 1.5) {
            const sp = WORKER_SPAWN[this.id % WORKER_SPAWN.length];
            this.goTo(w, { mode: 'g', x: sp.x, z: sp.z });
          } else { this.onSite = false; this.active = false; this.setState('off'); if (this.dismissed) this.removed = true; }
        }
        break;
      default:
        this.setState('idle');
    }
  }
  arrive(w: World) {
    // day wage: paid once for every day the worker turns up
    if (this.paidDay !== w.clock.day) { this.paidDay = w.clock.day; w.inv.pay(w.gm, WAGE_PER_DAY[this.trade], 'wage'); }
    const sp = WORKER_SPAWN[this.id % WORKER_SPAWN.length];
    this.x = sp.x + ((this.id * 7) % 5) - 2; this.z = sp.z + ((this.id % 3) * 0.6 - 0.6);
    this.mode = 'g'; this.bId = ''; this.level = 0; this.onSite = true; this.active = true;
    this.updateY(w);
    this.snapshot();
    const m = this.waitSpot(w);
    this.goTo(w, { mode: 'g', x: m.x, z: m.z });
    this.setState('arrive');
    this.anim = 'walk';
  }
  /** Where idle crews stand: laborers just west of the yard, clear of the forklift aisle and delivery bays. */
  /** If another standing worker occupies this spot, take a step (0.8 m) away from them, staying on the same surface. */
  stepAside(w: World) {
    if (this.mode === 'c') return;
    if (this.mode === 'g') {
      const v = w.traffic.inVehicle(this.x, this.z, 0.45);
      if (v) { this.makeWay(w, v); return; }
    }
    const o = w.workers().find((q) => q !== this && q.onSite && !q.moving && q.mode === this.mode && q.bId === this.bId && q.level === this.level && Math.hypot(q.x - this.x, q.z - this.z) < 0.45);
    if (!o) return;
    const d0 = Math.hypot(this.x - o.x, this.z - o.z);
    const a0 = d0 > 0.02 ? Math.atan2(this.x - o.x, this.z - o.z) : (this.id * 2.39996) % (Math.PI * 2);
    for (const da of [0, Math.PI / 2, -Math.PI / 2, Math.PI]) {
      let x = this.x + Math.sin(a0 + da) * 0.8, z = this.z + Math.cos(a0 + da) * 0.8;
      if (this.mode === 'b') {
        const r = bRect(w.bmap[this.bId].def);
        const outX = this.x < r.x0 || this.x > r.x1, outZ = this.z < r.z0 || this.z > r.z1;
        // on the floor: stay inside the slab; on the scaffold (outside the footprint): only along the run, not past
        // the building corner
        x = outX ? this.x : clamp(x, r.x0 + 0.3, r.x1 - 0.3);
        z = outZ ? this.z : clamp(z, r.z0 + 0.3, r.z1 - 0.3);
      } else if (!w.nav.passable(x, z, 0)) continue;
      if (Math.hypot(x - o.x, z - o.z) < 0.45) continue;
      this.goTo(w, this.mode === 'b' ? { mode: 'b', b: this.bId, level: this.level, x, z } : { mode: 'g', x, z });
      return;
    }
  }
  /** Standing about on the ground with nothing to do in the way of vehicle `by` that waits for them: step out of its
   *  way — to the side of the stretch of its way they stand by (the other side only from close to it), clear of all
   *  the way it still has to go (a planned turn bends back across where it is heading now) — keeping off the roads. */
  override makeWay(w: World, by: Entity) {
    if (this.mode !== 'g' || !this.onSite) return;
    // idle standing workers always step aside; walking workers step aside when blocked by or holding up a vehicle
    const walking = this.moving;
    const holdingUp = (by as { blocker?: number }).blocker === this.id;
    const onRd = nearRoad(w, this.x, this.z, 1.5);
    if (walking && !holdingUp && this.pauseT <= 0.15 && !onRd) return;
    if (this.state !== 'idle' && !walking) return;
    const md = (by as { moveDir?: number }).moveDir ?? 1;
    const way = (by as { wayAhead?: (look: number) => number[] }).wayAhead?.(40) ?? [by.x, by.z];
    // (how near (x, z) comes to its way, and the stretch of it nearest: where and which way it runs there)
    const near = (x: number, z: number) => {
      let best = Math.hypot(x - way[0], z - way[1]), k0 = -1, t0 = 0;
      for (let k = 0; k + 3 < way.length; k += 2) {
        const ax = way[k], az = way[k + 1], bx = way[k + 2], bz = way[k + 3], L2 = (bx - ax) ** 2 + (bz - az) ** 2;
        if (L2 < 1e-6) continue;
        const t = clamp(((x - ax) * (bx - ax) + (z - az) * (bz - az)) / L2, 0, 1), d = Math.hypot(x - ax - t * (bx - ax), z - az - t * (bz - az));
        if (d < best) { best = d; k0 = k; t0 = t; }
      }
      return { d: best, k: k0, t: t0 };
    };
    const n0 = near(this.x, this.z);
    let fx = Math.sin(by.yaw) * md, fz = Math.cos(by.yaw) * md, ox = by.x, oz = by.z;
    if (n0.k >= 0) {
      const ax = way[n0.k], az = way[n0.k + 1], dx = way[n0.k + 2] - ax, dz = way[n0.k + 3] - az, L = Math.hypot(dx, dz);
      fx = dx / L; fz = dz / L; ox = ax + dx * n0.t; oz = az + dz * n0.t;
    }
    const clear = by.halfW + 1.1, keep = by.halfW + 0.6;
    const lat = (this.x - ox) * fz - (this.z - oz) * fx, side = lat >= 0 ? 1 : -1;
    // (none clear of all of it: the one furthest from it, if further than here)
    let fb: { x: number; z: number; d: number } | null = null;
    for (const roadPad of [1.4, 0]) {
      for (const sd of [side, -side]) for (const extra of [0, 0.6, 1.2, 2, 3, 4.5]) {
        const d = sd * (clear + extra) - lat;
        if (sd !== side && !onRd && Math.abs(d) > clear + 0.5) continue;   // (to the far side only from close to its line, or when trapped on a road)
        const x = this.x + fz * d, z = this.z - fx * d;
        const badRd = roadPad > 0 ? nearRoad(w, x, z, roadPad) : w.isRoadAt(x, z);
        if (!w.nav.passable(x, z, 0) || badRd || w.traffic.inVehicle(x, z, 0.55)) continue;
        const off = near(x, z).d;
        if (off < keep) { if (off > n0.d + 0.3 && (!fb || off > fb.d)) fb = { x, z, d: off }; continue; }
        this.stepOffTo(w, x, z, walking);
        return;
      }
      if (fb) break;
    }
    // last resort when trapped on/beside a road or beside a parked bay: step diagonally clear
    if (!fb && (onRd || holdingUp)) for (const r of [2.5, 4, 6]) for (let a = 0; a < 8; a++) {
      const ang = (a / 8) * Math.PI * 2, x = this.x + Math.sin(ang) * r, z = this.z + Math.cos(ang) * r;
      if (!w.nav.passable(x, z, 0) || nearRoad(w, x, z, 1.3) || w.traffic.inVehicle(x, z, 0.55)) continue;
      const off = near(x, z).d;
      if (!fb || off > fb.d) fb = { x, z, d: off };
    }
    if (fb) this.stepOffTo(w, fb.x, fb.z, walking);
  }
  /** Step aside to (x, z); if already walking toward a destination, prepend the sidestep and keep the rest of the trip. */
  private stepOffTo(w: World, x: number, z: number, keepTrip: boolean) {
    this.evadeT = Math.min(2.2, Math.hypot(x - this.x, z - this.z) / WALK + 0.3);
    if (keepTrip && this.steps.length && this.steps[0].k === 'g') {
      const cur = this.steps[0];
      const gx = cur.pts[cur.pts.length - 2], gz = cur.pts[cur.pts.length - 1];
      const tail = this.steps.slice(1);
      const leg2 = w.nav.find(x, z, gx, gz, 0, 14000, w.traffic.workerMask(w)) ?? w.nav.find(x, z, gx, gz, 0) ?? [{ x: gx, z: gz }];
      const pts: number[] = [x, z];
      for (const p of leg2) pts.push(p.x, p.z);
      this.steps = [{ k: 'g', pts }, ...tail];
      this.pi = 0;
      return;
    }
    this.idleT = 0;
    this.goTo(w, { mode: 'g', x, z });
  }
  waitBase(w: World) { return w.isLunch() ? REST_POINT : this.trade === 'laborer' ? LABOR_WAIT : MUSTER_POINT; }
  waitSpot(w: World) {
    return this.claimSpot(w, w.isLunch() ? 'rest' : this.trade === 'laborer' ? 'labor' : 'muster', this.waitBase(w), 1.1);
  }
  /**
   * A free standing spot near `base`: grid points ring by ring, skipping walls / blockers, the material yard and
   * spots other workers have claimed there. Bodies are ~0.5 m wide, so a shared spot would put two people inside
   * each other.
   */
  claimSpot(w: World, key: string, base: { x: number; z: number }, step: number) {
    const taken = w.workers().filter((o) => o !== this && o.onSite && o.spotK === key);
    for (let r = 0; r <= 7; r++) for (let dz = -r; dz <= r; dz++) for (let dx = -r; dx <= r; dx++) {
      if (Math.max(Math.abs(dx), Math.abs(dz)) !== r) continue;
      const x = base.x + dx * step, z = base.z + dz * step;
      if (!w.nav.passable(x, z, 0) || nearRoad(w, x, z, 1.6) || w.traffic.inVehicle(x, z, 0.7)) continue;
      if (x > YARD_RECT.x0 - 1 && x < YARD_RECT.x1 + 1 && z > YARD_RECT.z0 - 1 && z < YARD_RECT.z1 + 1) continue;
      if (taken.some((o) => Math.hypot(o.spotX - x, o.spotZ - z) < step * 0.6)) continue;
      this.spotK = key; this.spotX = x; this.spotZ = z;
      return { x, z };
    }
    this.spotK = key; this.spotX = base.x; this.spotZ = base.z;
    return { x: base.x, z: base.z };
  }
  startLunch(w: World) {
    const p = this.claimSpot(w, 'rest', REST_POINT, 1.1);
    this.goTo(w, { mode: 'g', x: p.x, z: p.z });
    this.setState('lunch');
  }
  startLeave(w: World) {
    this.spotK = '';
    this.goTo(w, { mode: 'g', x: WORKER_GATE.x, z: WORKER_GATE.z + 1.5 });
    this.steps.push({ k: 'g', pts: [WORKER_GATE.x, WORKER_GATE.z] });
    this.setState('leave');
  }
  onAssign(w: World, t: Task) {
    this.spotK = '';
    this.setState('task');
    this.phase = 'start';
    this.idleT = 0;
    void w; void t;
  }
  onCancel() { this.setState('idle'); this.carry = ''; this.phase = ''; this.lad = 0; this.ladT = 0; }
  /** Called by task executors when done. */
  finishTask(w: World) {
    this.setState('idle'); this.phase = ''; this.anim = 'idle'; this.carry = ''; this.carryAmt = 0;
    void w;
  }
  /** Progress of a work item whose duration `dur` is in game minutes. */
  workProgress(dt: number, dur: number, w: World) {
    this.workT += dt * w.workFactor() * this.skill;
    return clamp(this.workT / (dur * TS), 0, 1);
  }
}

export { WORK_START_MIN, LUNCH_START_MIN, LUNCH_END_MIN };
