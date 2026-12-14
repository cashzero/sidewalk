import type { BedPart } from '../craneWorks.ts';
import type { World } from '../world.ts';
import type { Task } from '../tasks.ts';
import { Vehicle, type CityLook } from '../vehicle.ts';
import { numSig, bodyFits, bodyRig, type PoseRig } from '../posePlan.ts';
import { NAV, NW, NH } from '../nav.ts';
import type { Entity } from '../entity.ts';
import { padRect } from '../layout.ts';
import { angleDiff, approach, clamp, inRect } from '../../core/math.ts';
import type { Material } from '../config.ts';
import { MAT_CODE } from './cranes.ts';
import type { Store } from '../inventory.ts';
import { craneJibCeiling, skylineProfile, skylineScope } from '../skyline.ts';
import { BED, FORK_CAP, FORK_LOAD_DY, FORK_REACH, bedUnit, padUnit, padSide, topOfLastStack, type UnitPos } from '../cargo.ts';
import { FORK_PARK, PAD_SIZE, zoneById } from '../layout.ts';

// ===================================================================== Concrete pump truck
export const PUMP_FOLDED_REAR = 8.03;
export const PUMP_L = [9.6, 8.6, 8.0, 7.2];
// Keep the fourth section above the chassis in the folded transport pose.
const FOLD = [0.045, -3.12, 3.135, -3.14];
const OLD_FOLD = [0.06, -2.95, 2.9, -2.85];
export const PUMP_OUTLET_DROP = 3.2;
const LIM = [[0.0, 1.45], [-2.95, 0.6], [-2.9, 2.9], [-2.85, 1.2]];
/** Boom stood up (sections near vertical): the pose used while slewing over the work. */
export const PUMP_HIGH = [1.4, 0.12, 0, 0];
const HIGH = PUMP_HIGH;
/** Transit poses staying strictly below a low tower-crane jib ceiling (38 / 29.5 / 20 m) while keeping a2 = 0 (same side as pouring IK, no 24 h ceiling stalls) and all joints inside LIM. */
export const PUMP_HIGH_LOW = [1.25, 0.0, 0.0, -2.6];
const HIGH_LOW = PUMP_HIGH_LOW;
const HIGH_MID = [1.10, -1.00, 0.0, -1.0];
const HIGH_UNDER = [0.85, -1.20, 0.0, -0.35];
/** Clearance kept between the boom centre line and anything built or the ground. */
const CLEAR = 0.9;
const PS0 = -14, PS1 = 34, PDS = 0.5;

/** Penetration of the boom chain below `prof` + CLEAR or above `ceil` - CLEAR (prof sampled along the boom plane from PS0). */
export function boomPen(a: number[], prof: Float64Array, ty: number, ceil = Infinity): { sum: number; max: number } {
  let r = 0, h = 0, ang = 0, sum = 0, max = 0;
  const n = prof.length;
  for (let k = 0; k < 4; k++) {
    ang += a[k];
    const c = Math.cos(ang), s = Math.sin(ang), L = PUMP_L[k], m = Math.ceil(L / PDS);
    for (let i = k === 0 ? 3 : 1; i <= m; i++) {
      const pr = r + (c * L * i) / m, ph = h + (s * L * i) / m;
      const j = Math.round((pr - PS0) / PDS);
      const y = ty + ph;
      const d = prof[j < 0 ? 0 : j >= n ? n - 1 : j] + CLEAR - y;
      if (d > 0) { sum += d * d; if (d > max) max = d; }
      const cd = y + 0.35 - ceil;
      if (cd > 0) { sum += cd * cd; if (cd > max) max = cd; }
    }
    r += c * L; h += s * L;
  }
  return { sum, max };
}

/**
 * Working pose for the end of the boom at (r, h) in the boom plane (relative to the turret). The first two
 * sections are searched on a grid; the last two close the chain analytically (two-link IK, both elbows).
 * Picks the pose with the least penetration, then the one closest to `ref`. Null when out of reach.
 */
export function solveBoom(r: number, h: number, prof: Float64Array, ty: number, ref: number[], localFirst = false, ceil = Infinity): { a: number[]; max: number } | null {
  const [, , L3, L4] = PUMP_L;
  let best: number[] | null = null, bestC = Infinity, bestMax = 0;
  const tryPose = (a0: number, a1: number) => {
    const th = a0 + a1;
    const jr = Math.cos(a0) * PUMP_L[0] + Math.cos(th) * PUMP_L[1], jh = Math.sin(a0) * PUMP_L[0] + Math.sin(th) * PUMP_L[1];
    const dr = r - jr, dh = h - jh, D2 = dr * dr + dh * dh;
    const cb = (D2 - L3 * L3 - L4 * L4) / (2 * L3 * L4);
    if (cb < -1 || cb > 1) return;
    for (const sgn of [1, -1]) {
      const a3 = sgn * Math.acos(cb);
      const a2 = angleDiff(th, Math.atan2(dh, dr) - Math.atan2(L4 * Math.sin(a3), L3 + L4 * Math.cos(a3)));
      if (a2 < LIM[2][0] || a2 > LIM[2][1] || a3 < LIM[3][0] || a3 > LIM[3][1]) continue;
      const a = [a0, a1, a2, a3];
      const p = boomPen(a, prof, ty, ceil);
      let c = 100 * p.sum;
      for (let k = 0; k < 4; k++) c += 0.05 * (a[k] - ref[k]) ** 2;
      if (c < bestC) { bestC = c; best = a; bestMax = p.max; }
    }
  };
  if (localFirst) {
    for (let i = -6; i <= 6; i++) for (let k = -6; k <= 6; k++) {
      const a0 = ref[0] + i * 0.025, a1 = ref[1] + k * 0.025;
      if (a0 >= LIM[0][0] && a0 <= LIM[0][1] && a1 >= LIM[1][0] && a1 <= LIM[1][1]) tryPose(a0, a1);
    }
    if (best && bestMax < 0.3) {
      const [c0, c1] = best as number[];
      for (let i = -3; i <= 3; i++) for (let k = -3; k <= 3; k++) {
        const a0 = c0 + i * 0.008, a1 = c1 + k * 0.008;
        if (a0 >= LIM[0][0] && a0 <= LIM[0][1] && a1 >= LIM[1][0] && a1 <= LIM[1][1]) tryPose(a0, a1);
      }
      return { a: best, max: bestMax };
    }
    best = null; bestC = Infinity; bestMax = 0;
  }
  for (let a0 = LIM[0][0]; a0 <= LIM[0][1] + 1e-9; a0 += 0.05) for (let a1 = LIM[1][0]; a1 <= LIM[1][1] + 1e-9; a1 += 0.05) tryPose(a0, a1);
  if (!best) return null;
  const [c0, c1] = best as number[];
  for (let i = -5; i <= 5; i++) for (let k = -5; k <= 5; k++) {
    const a0 = c0 + i * 0.01, a1 = c1 + k * 0.01;
    if (a0 >= LIM[0][0] && a0 <= LIM[0][1] && a1 >= LIM[1][0] && a1 <= LIM[1][1]) tryPose(a0, a1);
  }
  return { a: best, max: bestMax };
}
export class PumpTruck extends Vehicle {
  out = 0; slew = Math.PI; a = [...FOLD]; flow = 0; line = 0;
  /** Live nozzle position in stationary pipeline mode (`ly < -1e8` when inactive / uninitialized). */
  lx = 0; ly = -1e9; lz = 0;
  phase = '';
  constructor() {
    super();
    this.kind = 'pump'; this.halfL = 5.2; this.halfW = 1.25; this.maxV = 7; this.turnR = 8; this.wheelR = 0.55; this.wheelBase = 5.5;
    this.j = [0, 0, 0, Math.PI, ...FOLD, 0, 0, 0, -1e9, 0];
  }
  /** Its manoeuvres are planned at its own turning radius (src/sim/posePlan.ts). */
  override poseR(): number { return this.turnR; }
  override rearExtent(): number {
    // Reserve the projecting folding knuckle while the carrier drives or is parked for travel.
    return this.out < 0.03 ? PUMP_FOLDED_REAR : this.halfL;
  }
  restoreFoldedPose() {
    if (Math.abs(angleDiff(this.slew, Math.PI)) < 0.01 && OLD_FOLD.every((v, k) => Math.abs(this.a[k] - v) < 0.01)) {
      this.a = [...FOLD];
      this.syncJ();
      for (let k = 0; k < FOLD.length; k++) this.pj[4 + k] = this.a[k];
    }
  }
  turret() { return { x: this.x + Math.sin(this.yaw) * 1.9, y: this.y + 3.5, z: this.z + Math.cos(this.yaw) * 1.9 }; }
  tip() {
    const t = this.turret(); let r = 0, h = 0, ang = 0;
    for (let k = 0; k < 4; k++) { ang += this.a[k]; r += Math.cos(ang) * PUMP_L[k]; h += Math.sin(ang) * PUMP_L[k]; }
    const s = this.yaw + this.slew;
    return { x: t.x + Math.sin(s) * r, y: t.y + h, z: t.z + Math.cos(s) * r };
  }
  canReach(x: number, y: number, z: number) {
    const t = this.turret(); const r = Math.hypot(x - t.x, z - t.z); const h = y + 3 - t.y;
    return Math.hypot(r, h) < 31.5 && h < 28;
  }
  canTake(_w: World, t: Task) { return t.type === 'pour'; }
  onAssign(_w: World, t: Task) { this.phase = 'go'; t.state = 'assigned'; }
  override available(w: World) { return this.active && this.taskId === 0 && w !== null; }

  // ---- placing boom: obstacle-aware pose, raise → slew → lower motion
  /** Solved working pose (joint angles), the pour point it was solved for, and whether it clears the structure. */
  ik = [...FOLD]; ikS = Math.PI; ikP = [0, -1e9, 0]; ikT = -1e9; ikOk = false; stall = 0;
  /** 0 straight to the pose, 1 standing the boom up to get round an obstruction, 2 coming down from there, 3 unfolding in stages from the folded pack. */
  boomRoute = 0;
  /** True while any outer section is still tucked beyond the working joint range (in the folded transport pack). */
  private isFolded(): boolean {
    return this.a[1] < LIM[1][0] - 0.01 || this.a[2] > LIM[2][1] + 0.01 || this.a[3] < LIM[3][0] - 0.01;
  }
  /** Overhead clearance ceiling imposed by a low tower-crane jib over this pump's reach. */
  private ceiling(w: World): number { const t = this.turret(); return craneJibCeiling(w, t.x, t.z, 34); }
  /** Transit/unfold pose: keep folded under a low tower-crane jib when one sweeps overhead. */
  private highPose(w: World): number[] {
    const c = this.ceiling(w);
    return c < 20 ? HIGH_UNDER : c < 29.5 ? HIGH_MID : c < 38 ? HIGH_LOW : HIGH;
  }
  /** Unfold from the transport pack to the transit pose one section at a time (1 → 2 → 3 → 4) so the boom clears the truck. */
  private unfoldToHigh(w: World, dt: number): boolean {
    const hi = this.highPose(w);
    const k = hi.findIndex((v, i) => Math.abs(this.a[i] - v) > 0.03);
    if (k < 0) return true;
    const target = this.a.map((v, i) => (i <= k ? hi[i] : v));
    this.moveBoom(w, dt, target, this.slew, false);
    return hi.every((v, i) => Math.abs(this.a[i] - v) < 0.03);
  }
  /** Boom-plane obstacle profile (absolute heights) along an absolute heading from the turret. */
  private profile(w: World, heading: number) { const t = this.turret(); return skylineProfile(w, t.x, t.z, heading, PS0, PS1, PDS); }
  /** Sum of squared penetration of the boom below the clearance line or above the crane-jib ceiling (0 = clear). */
  penetration(w: World, a = this.a, slew = this.slew, prof?: (heading: number) => Float64Array): number {
    const h = this.yaw + slew;
    return boomPen(a, prof ? prof(h) : this.profile(w, h), this.turret().y, this.ceiling(w)).sum;
  }
  /** True when the placing boom (or stationary line) is positioned at the current pour target and ready to flow. */
  atPourTarget(p: { x: number; y: number; z: number } | null): boolean {
    if (!p) return false;
    if (this.line > 0) {
      if (this.ly < -1e8) return true;
      return Math.hypot(p.x - this.lx, p.y - this.ly, p.z - this.lz) < 0.35;
    }
    if (this.boomRoute !== 0) return false;
    if (Math.hypot(p.x - this.ikP[0], p.y - this.ikP[1], p.z - this.ikP[2]) > 0.85) return false;
    let err = 0;
    for (let k = 0; k < 4; k++) err = Math.max(err, Math.abs(this.ik[k] - this.a[k]));
    return err < 0.08 && Math.abs(angleDiff(this.slew, this.ikS)) < 0.06;
  }
  /** Snap the stationary pipeline nozzle on first setup (or when loading an older save without lx/ly/lz). */
  private setLinePos(p: { x: number; y: number; z: number }) {
    this.lx = p.x; this.ly = p.y; this.lz = p.z;
    this.j[10] = p.x; this.j[11] = p.y; this.j[12] = p.z;
    this.pj[10] = p.x; this.pj[11] = p.y; this.pj[12] = p.z;
  }
  /** Move the stationary pipeline nozzle smoothly toward the active pour target (carried by the hose operator). */
  private moveLineToward(p: { x: number; y: number; z: number }, dt: number) {
    if (this.ly < -1e8) { this.setLinePos(p); return; }
    const dx = p.x - this.lx, dy = p.y - this.ly, dz = p.z - this.lz;
    const d = Math.hypot(dx, dy, dz);
    if (d < 1e-4) { this.lx = p.x; this.ly = p.y; this.lz = p.z; return; }
    const step = Math.min(d, dt * 1.50);
    this.lx += (dx / d) * step;
    this.ly += (dy / d) * step;
    this.lz += (dz / d) * step;
  }
  /**
   * Solve a clear working pose with the boom tip one hose-and-stream length above pour point p. With `keep`, a point that cannot be
   * reached without passing through the structure leaves the boom on its last clear pose (the crew carries on
   * with hose / pipe extensions across the slab) as long as that pose is still clear.
   */
  solveFor(w: World, p: { x: number; y: number; z: number }, keep: boolean) {
    const t = this.turret();
    const head = Math.atan2(p.x - t.x, p.z - t.z);
    const ceil = this.ceiling(w);
    const ref = this.ikP[1] > -1e8 ? this.ik : this.highPose(w);
    const nearMove = keep && this.ikOk && Math.hypot(p.x - this.ikP[0], p.y - this.ikP[1], p.z - this.ikP[2]) < 1.2;
    const [s, oldClean] = skylineScope(() => [
      solveBoom(Math.hypot(p.x - t.x, p.z - t.z), p.y + PUMP_OUTLET_DROP - t.y, this.profile(w, head), t.y, ref, nearMove, ceil),
      keep && this.ikOk && boomPen(this.ik, this.profile(w, this.yaw + this.ikS), t.y, ceil).max < 0.3,
    ] as const);
    const clean = !!s && s.max < 0.3;
    if (clean || !oldClean) {
      if (s) { this.ik = s.a; this.ikS = angleDiff(this.yaw, head); }
      this.ikOk = clean;
    }
    this.ikP = [p.x, p.y, p.z]; this.ikT = w.tick;
  }
  /**
   * Move joints toward `target` and the turret toward `slewT`, never letting the boom sink further into
   * the structure. With `force`, a few seconds without any admissible move make it move anyway.
   */
  private moveBoom(w: World, dt: number, target: number[], slewT: number, sync: boolean, force = true, gate = true): boolean {
    const rate = dt * 0.32;
    let span = 0; for (let k = 0; k < 4; k++) span = Math.max(span, Math.abs(target[k] - this.a[k]));
    const cand = this.a.map((v, k) => approach(v, target[k], sync && span > 1e-9 ? (rate * Math.abs(target[k] - v)) / span : rate));
    const sCand = this.slew + clamp(angleDiff(this.slew, slewT), -dt * 0.22, dt * 0.22);
    const atRest = span < 0.004 && Math.abs(angleDiff(this.slew, slewT)) < 0.004;
    if (!atRest && !gate) { this.a = cand; this.slew = sCand; this.stall = 0; }
    else if (!atRest) skylineScope(() => {
      // (the obstacle profile of a heading, found once in here: nothing changes while the poses are tried)
      const seen: number[] = [], profs: Float64Array[] = [];
      const prof = (h: number) => { const i = seen.indexOf(h); if (i >= 0) return profs[i]; const p = this.profile(w, h); seen.push(h); profs.push(p); return p; };
      const p0 = this.penetration(w, this.a, this.slew, prof) + 1e-4;
      if (this.penetration(w, cand, sCand, prof) <= p0) { this.a = cand; this.slew = sCand; this.stall = 0; }
      else {
        let moved = false;
        for (let k = 0; k < 4; k++) {
          const tr = [...this.a]; tr[k] = cand[k];
          if (tr[k] !== this.a[k] && this.penetration(w, tr, this.slew, prof) <= p0) { this.a = tr; moved = true; }
        }
        if (sCand !== this.slew && this.penetration(w, this.a, sCand, prof) <= p0) { this.slew = sCand; moved = true; }
        this.stall = moved ? 0 : this.stall + dt;
        if (force && this.stall > 3) { this.a = cand; this.slew = sCand; this.stall = 0; }
      }
    });
    let err = 0; for (let k = 0; k < 4; k++) err = Math.max(err, Math.abs(target[k] - this.a[k]));
    return err < 0.01 && Math.abs(angleDiff(this.slew, slewT)) < 0.01;
  }
  /**
   * Deploy toward the solved pose: folded packs unfold in stages (1 → 2 → 3 → 4) to HIGH first;
   * big heading changes go boom-up first, then slew, then lower; a blocked direct move also goes
   * round by standing the boom up.
   */
  private deploy(w: World, dt: number, bigTurn: number): boolean {
    const near = (a: number[], b: number[], tol: number) => a.every((v, k) => Math.abs(v - b[k]) < tol);
    const hi = this.highPose(w);
    if (this.boomRoute === 3 || this.isFolded()) {
      this.boomRoute = 3;
      if (this.unfoldToHigh(w, dt)) this.boomRoute = 2;
      return false;
    }
    if (Math.abs(angleDiff(this.slew, this.ikS)) > bigTurn) {
      if (!near(this.a, hi, 0.03)) { this.moveBoom(w, dt, hi, this.slew, false); return false; }
      this.moveBoom(w, dt, hi, this.ikS, false); return false;
    }
    if (this.boomRoute === 1) {
      if (this.moveBoom(w, dt, hi, this.slew, true)) this.boomRoute = 2;
      return false;
    }
    const done = this.moveBoom(w, dt, this.ik, this.ikS, true, this.boomRoute === 2);
    if (done) this.boomRoute = 0;
    else if (this.boomRoute === 0 && this.stall > 1.5) { this.boomRoute = 1; this.stall = 0; }
    return done;
  }
  /** Fold for travel: stand the boom up, slew back over the cab, fold sections 4 → 3 → 2 in stages, lower the pack last. */
  private foldTo(w: World, dt: number): boolean {
    const near = (a: number[], b: number[], tol: number) => a.every((v, k) => Math.abs(v - b[k]) < tol);
    const hi = this.highPose(w);
    if (near(this.a, FOLD, 0.01) && Math.abs(angleDiff(this.slew, Math.PI)) < 0.01) return true;
    if (Math.abs(angleDiff(this.slew, Math.PI)) > 0.02) {
      if (!near(this.a, hi, 0.03)) {
        if (this.isFolded()) this.unfoldToHigh(w, dt);
        else this.moveBoom(w, dt, hi, this.slew, true);
      } else {
        this.moveBoom(w, dt, hi, Math.PI, false);
      }
      return false;
    }
    let k = -1;
    for (let i = 3; i >= 1; i--) if (Math.abs(this.a[i] - FOLD[i]) > 0.03) { k = i; break; }
    if (k < 0) {
      // the folded pack settles onto its rest on the truck: nothing to clear there
      this.moveBoom(w, dt, FOLD, Math.PI, false, true, false);
      return false;
    }
    const raise = hi.slice(0, k).findIndex((v, i) => Math.abs(this.a[i] - v) > 0.03);
    if (raise >= 0) {
      const standAll = k === 3 && !this.isFolded();
      const target = this.a.map((v, i) => (i <= raise ? hi[i] : i > k ? FOLD[i] : standAll ? hi[i] : v));
      this.moveBoom(w, dt, target, Math.PI, standAll);
      return false;
    }
    const target = this.a.map((_, i) => (i < k ? hi[i] : FOLD[i]));
    this.moveBoom(w, dt, target, Math.PI, false);
    return false;
  }
  override update(w: World, dt: number) {
    this.stateT += dt;
    const t = this.taskId ? w.tasks.get(this.taskId) : undefined;
    if (t) this.pour(w, t, dt);
    else { this.flow = 0; if (!this.arrived) this.drive(w, dt); else { this.idleT += dt; if (this.idleT > 20) { this.idleT = 0; w.logistics.parkPump(this); } } this.setState('idle'); this.wait = ''; }
    this.syncJ();
  }
  private syncJ() {
    this.j[2] = this.out; this.j[3] = this.slew; this.j[4] = this.a[0]; this.j[5] = this.a[1]; this.j[6] = this.a[2]; this.j[7] = this.a[3]; this.j[8] = this.flow; this.j[9] = this.line;
    this.j[10] = this.lx; this.j[11] = this.ly; this.j[12] = this.lz;
  }
  /** Off-hire: fold the boom (clear of the structure) and lift the outriggers before driving away. */
  override packUp(w: World, dt: number): boolean {
    this.flow = 0;
    if (this.out > 0 && this.foldTo(w, dt)) { this.line = 0; this.ly = -1e9; this.out = Math.max(0, this.out - dt / 6); }
    this.syncJ();
    return this.out <= 0;
  }
  idleT = 0;
  private pour(w: World, t: Task, dt: number): boolean {
    const job = w.logistics.jobs[t.d.job];
    if (!job && this.phase !== 'fold' && this.phase !== 'stow') { this.phase = 'fold'; }
    switch (this.phase) {
      case 'go':
        if (this.out > 0) { if (!this.foldTo(w, dt)) return false; this.out = Math.max(0, this.out - dt / 5); if (this.out > 0) return false; }
        if (this.zoneId === job.station && this.arrived) { this.phase = 'outriggers'; return false; }
        if (!this.plan(w, { zone: job.station })) { this.wait = 'route'; return false; }
        this.phase = 'travel'; t.state = 'travelling'; this.setState('travel');
        return false;
      case 'travel':
        if (this.drive(w, dt)) { this.phase = 'outriggers'; t.state = 'preparing'; this.setState('setup'); }
        return true;
      case 'outriggers':
        this.out = Math.min(1, this.out + dt / 7);
        if (this.out >= 1) {
          this.phase = 'unfold'; this.stateT = 0;
          // boom only if a pose exists that reaches the first pour point without passing through the structure;
          // otherwise a stationary pipeline is laid up the building
          const p = w.logistics.pourTarget(job);
          this.ikP = [0, -1e9, 0];
          this.boomRoute = 0;
          if (p && this.canReach(p.x, p.y, p.z)) this.solveFor(w, p, false); else this.ikOk = false;
          this.line = this.ikOk ? 0 : 1;
          if (this.line && p) this.setLinePos(p);
          else this.ly = -1e9;
        }
        return true;
      case 'unfold': {
        const p = w.logistics.pourTarget(job);
        if (!this.line && p) {
          if (this.deploy(w, dt, 0.03) || this.stateT > 120) { job.pumpReady = true; this.phase = 'serve'; t.state = 'executing'; }
        } else {
          // stationary pipeline mode (placing boom stays folded on the truck)
          this.line = 1; this.foldTo(w, dt);
          if (p && this.ly < -1e8) this.setLinePos(p);
          if (this.stateT > 6) { job.pumpReady = true; this.phase = 'serve'; t.state = 'executing'; }
        }
        this.setState('setup');
        return true;
      }
      case 'serve': {
        if (job.state === 'done') { this.phase = 'fold'; this.flow = 0; t.state = 'completing'; return true; }
        const p = w.logistics.pourTarget(job);
        if (p && !this.line) {
          // re-solve smoothly as the brush sweeps across the bay, and now and then as the structure grows
          if (Math.hypot(p.x - this.ikP[0], p.y - this.ikP[1], p.z - this.ikP[2]) > 0.25 || w.tick - this.ikT > 1200) this.solveFor(w, p, true);
          this.deploy(w, dt, 0.35);
        } else if (p && this.line) {
          if (this.ly < -1e8) this.setLinePos(p);
          else if (Math.hypot(p.x - this.lx, p.y - this.ly, p.z - this.lz) > 1e-4) {
            // Stationary pipe only moves while a pour-crew worker is physically at the nozzle operating it.
            const op = w.logistics.hoseOperator(w, job);
            if (op && Math.hypot(op.x - this.lx, op.z - this.lz) <= 1.35) {
              this.moveLineToward(p, dt);
            }
          }
        }
        this.setState(this.flow ? 'pumping' : !this.atPourTarget(p) && !job.waitReason ? 'setup' : 'waitMixer');
        this.wait = this.flow ? '' : job.waitReason;
        return true;
      }
      case 'fold':
        this.flow = 0;
        if (this.foldTo(w, dt)) { this.phase = 'stow'; this.line = 0; this.ly = -1e9; }
        this.setState('fold');
        return true;
      case 'stow':
        this.out = Math.max(0, this.out - dt / 6);
        if (this.out <= 0) { this.phase = ''; w.tasks.complete(w, t); this.setState('idle'); }
        return true;
    }
    return false;
  }
}

// ===================================================================== Mixer truck
export class Mixer extends Vehicle {
  drum = 0; drumV = 0.5; chute = 0; load = 0; job = 0; phase = 'toSite'; discharging = 0;
  constructor() {
    super();
    this.kind = 'mixer'; this.halfL = 4.4; this.halfW = 1.25; this.maxV = 7.5; this.turnR = 7.5; this.wheelR = 0.55; this.wheelBase = 4.8;
    this.j = [0, 0, 0, 0, 0, 0];
  }
  /** Its manoeuvres are planned at its own turning radius (src/sim/posePlan.ts). */
  override poseR(): number { return this.turnR; }
  override available() { return false; }
  override update(w: World, dt: number) {
    this.stateT += dt;
    const job = w.logistics.jobs[this.job];
    const tv = this.phase === 'wash' && this.stateT >= 3
      ? this.stateT < 4.75 ? 0.92 : this.stateT < 6.9 ? -0.94 : 0.27
      : this.discharging ? -2.6 : this.load > 0 ? 0.7 : 0.3;
    this.drumV = approach(this.drumV, tv, dt * 1.2);
    this.drum += this.drumV * dt;
    switch (this.phase) {
      case 'toSite': {
        if (!job) { this.offsite = false; this.active = true; this.phase = 'leave'; this.planPaced(w, { port: 'NE' }); break; }
        // its bay's holding bay booked before it drives in (docs/TRAFFIC.md P2): while the one before it still stands
        // there, it waits off site, out of sight, and never queues on a road
        const hb = zoneById.get(job.mixStation)?.holdLock;
        if (hb && !this.held.includes(hb) && this.route.length === 0 && this.arrived) {
          if (!w.locks.acquire(hb, this.id)) { this.offsite = true; this.active = false; this.wait = 'queue'; this.setState('offsiteWait'); break; }
          this.held.push(hb); this.offsite = false; this.active = true; this.wait = '';
        }
        if (this.route.length === 0 && this.arrived) { if (!this.plan(w, { zone: job.mixStation })) { this.wait = 'route'; break; } }
        this.setState('enRoute');
        if (this.drive(w, dt) && this.zoneId === job.mixStation) { this.phase = 'dock'; this.stateT = 0; const p = w.logistics.zonePose(job.mixStation); if (p) this.dock = p; }
        break;
      }
      case 'dock':
        this.drive(w, dt);
        this.chute = Math.min(1, this.chute + dt / 3);
        this.setState('docking');
        if (this.chute >= 1) { this.phase = 'ready'; this.setState('waitPour'); }
        break;
      case 'ready':
        this.drive(w, dt);
        this.setState(this.discharging ? 'discharging' : 'waitPour');
        this.wait = this.discharging ? '' : 'waitPump';
        if (this.load <= 0.01 || !job || job.state === 'done') { this.discharging = 0; this.phase = 'wash'; this.stateT = 0; }
        break;
      case 'wash':
        this.chute = Math.max(0, this.chute - dt / 3);
        this.setState('washout');
        if (this.chute <= 0 && this.stateT >= 8.1) { this.dock = null; this.phase = 'leave'; this.planPaced(w, { port: 'NE' }); }
        break;
      case 'leave':
        this.setState('leaving'); this.wait = '';
        // (its way out still being worked out, Vehicle.planPaced: it waits where it stands)
        if (this.planMemo && this.planPaced(w, { port: 'NE' }) === null) break;
        if (this.drive(w, dt) && this.offsite) { this.removed = true; }
        break;
    }
    this.j[2] = this.drum; this.j[3] = this.chute; this.j[4] = this.load;
    this.j[5] = this.phase === 'wash' ? this.stateT : 0;
  }
}

// ===================================================================== Flatbed / tanker
export class Flatbed extends Vehicle {
  mat: Material = 'rebar'; units = 0; order = 0; phase = 'toSite'; tanker = 0; bay = 'unload';
  gate = 0; strapRelease = 0;
  /** Tower-crane parts on the bed (ids in TowerCrane.parts, with kind, bed slot, length; docs/TOWER_CRANE.md). */
  parts: BedPart[] = [];
  /** Outbound crane-part haul-out mode (P4 dismantling): arrives empty, loads dismantled parts onto the bed, then leaves. */
  pickup = false;
  pickupDone = false;
  /** Room held on the yard pads for its load from the moment it set off ([pad id, units], for the units not yet given
   *  an unloading task): it never drives in to wait in a bay for room (Logistics.spawnDeliveries, planUnloads). */
  resv: [string, number][] = [];
  /** Game minute it first found no room on the yard for what is still on the bed (-1: there is room). */
  fullSince = -1;
  /** Taking what is left on the bed back (no room for it, from an older save): gates up, strapped down again, and it
   *  leaves with it; the rest comes on a later truck (Logistics.planUnloads). */
  back = 0;
  constructor() {
    super();
    this.kind = 'flatbed'; this.halfL = 5.0; this.halfW = 1.25; this.maxV = 7.5; this.turnR = 8; this.wheelR = 0.5; this.wheelBase = 5.4;
    this.j = [0, 0, 0, 0, 0, 0];
  }
  /** Its manoeuvres are planned at its own turning radius (src/sim/posePlan.ts). */
  override poseR(): number { return this.turnR; }
  override available() { return false; }
  restoreUnloadingGate() {
    this.gate = !this.tanker && this.phase === 'unloading' ? 1 : 0;
    this.j[4] = this.gate;
    if (this.pj.length >= 4) this.pj[4] = this.gate;
  }
  restoreTieDowns() {
    if (!this.tanker && this.phase === 'unloading' && this.gate >= 1) this.strapRelease = 1;
    this.j[5] = this.strapRelease;
    if (this.pj.length >= 4) this.pj[5] = this.strapRelease;
  }
  override update(w: World, dt: number) {
    this.stateT += dt;
    const dest = this.bay;
    switch (this.phase) {
      case 'toSite':
        if (this.route.length === 0 && this.arrived && this.zoneId !== dest) {
          // (worked out over several steps if it is a hard one, Vehicle.planPaced: it waits where it stands)
          const ok = this.planPaced(w, { zone: dest });
          if (ok === null) break;
          if (!ok) { this.wait = 'route'; break; }
        }
        this.setState('enRoute');
        if (this.drive(w, dt) && this.zoneId === dest) {
          this.phase = 'unloading'; this.stateT = 0;
          const p = w.logistics.zonePose(dest); if (p) this.dock = p;
          w.logistics.onFlatbedArrived(this);
        }
        break;
      case 'unloading': {
        this.drive(w, dt);
        this.setState(this.pickup ? 'loading' : 'unloading');
        this.wait = this.pickup ? 'loading' : w.logistics.flatbedWait(this);
        const unloadPending = this.pickup
          ? (!this.pickupDone || w.tasks.countBy((t) => t.type === 'lift' && t.d.to?.type === 'truck' && t.d.to.id === this.id) > 0)
          : ((this.units > 0.01 && !this.back) || this.parts.length > 0 || w.tasks.countBy((t) =>
            (t.type === 'unload' && t.d.truck === this.id) ||
            (t.type === 'lift' && t.d.from?.type === 'truck' && t.d.from.id === this.id)) > 0);
        if (!this.tanker && this.speed <= 0.05) this.gate = approach(this.gate, unloadPending ? 1 : 0, dt / 3);
        if (!this.tanker && unloadPending && this.gate >= 0.5 && this.speed <= 0.05) {
          this.strapRelease = Math.min(1, this.strapRelease + dt / 2.2);
        }
        // taking the load back: strapped down again before it leaves
        if (this.back && !unloadPending && this.speed <= 0.05) this.strapRelease = Math.max(0, this.strapRelease - dt / 2.2);
        if (!unloadPending && this.gate === 0 && (!this.back || this.strapRelease <= 0)) this.depart(w);
        break;
      }
      case 'leave':
        this.setState('leaving'); this.wait = '';
        if (this.planMemo && this.planPaced(w, { port: 'WN' }) === null) break;
        if (this.drive(w, dt) && this.offsite) this.removed = true;
        break;
    }
    this.j[2] = MAT_CODE(this.mat); this.j[3] = this.units; this.j[4] = this.gate; this.j[5] = this.strapRelease;
  }
  depart(w: World) {
    this.dock = null; this.phase = 'leave'; this.resv = [];
    const o = w.inv.orders.find((q) => q.id === this.order); if (o) o.state = 'done';
    this.planPaced(w, { port: 'WN' });
  }
}

// ===================================================================== Forklift
export class Forklift extends Vehicle {
  fork = 0.15; tilt = 0; loadMat: Material | '' = ''; loadUnits = 0; phase = '';
  constructor() {
    super(); this.zoneLocks = false;
    this.kind = 'forklift'; this.halfL = 1.9; this.halfW = 0.75; this.maxV = 3.2; this.turnR = 2.6; this.pivot = 0.25; this.wheelR = 0.33; this.wheelBase = 1.7;
    this.navCls = 0;
    this.j = [0, 0, 0.15, 0, 0, 0];
  }
  canTake(_w: World, t: Task) { return t.type === 'unload' || t.type === 'transfer'; }
  onAssign(_w: World, t: Task) { this.phase = 'go'; this.poseTries = 0; this.parkI = -1; t.state = 'assigned'; }
  override available(w: World) { return this.active && this.taskId === 0 && w.isWorkTime(); }
  /** Its manoeuvres are planned at a forklift's tight turning radius (src/sim/posePlan.ts): it comes to stand square in
   *  front of a load lined up, never turning on the spot there. */
  override poseR(): number { return FORK_R; }
  protected override poseSearch(): boolean { return true; }
  /** Round the vehicles standing about, but for the truck it unloads (it works right beside it); the storage pads by
   *  their own footprints and a hand's breadth (it works square up to them, between rows of them a few metres apart),
   *  not by the nav's metre cells round them. */
  protected override poseRig(w: World, ahead: boolean): PoseRig {
    const pads = Object.values(w.inv.stores).filter((s) => s.kind !== 'stage' && s.material).map((s) => padRect({ ...s, material: s.material as Material }, 0.1));
    // (and round the people standing about on the ground: its tight turns at the yard's ends swing out over where the
    // labourers wait — it plans round them rather than through them, they stepping aside only off its heading)
    const people = w.workers().filter((p) => p.onSite && p.mode === 'g' && p.speed < 0.05 && p.y < 1).map((p) => [p.x, p.z]);
    const clear = (x: number, z: number) => !people.some(([px, pz]) => (px - x) ** 2 + (pz - z) ** 2 < 0.75 * 0.75);
    // (a pose whose centre is further than its reach and the margin from everyone: clear of them all over)
    const far = (p: { x: number; z: number }, reach: number) => { const x = p.x, z = p.z, d = reach + 0.75 + 1e-6; return people.every(([px, pz]) => (px - x) ** 2 + (pz - z) ** 2 > d * d); };
    // (the ground beside the pads by nav cell, worked out once a cell; the pads asked of only in cells one comes
    // into)
    const bare = new Int8Array(NW * NH).fill(-1), padCell = new Uint8Array(NW * NH);
    for (const r of pads) {
      const i0 = Math.max(0, Math.floor(r.x0 - NAV.x0 - 0.01)), i1 = Math.min(NW - 1, Math.floor(r.x1 - NAV.x0 + 0.01));
      const j0 = Math.max(0, Math.floor(r.z0 - NAV.z0 - 0.01)), j1 = Math.min(NH - 1, Math.floor(r.z1 - NAV.z0 + 0.01));
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) padCell[j * NW + i] = 1;
    }
    const also = (x: number, z: number) => {
      const cx = Math.floor(x - NAV.x0), cz = Math.floor(z - NAV.z0);
      if (cx < 0 || cz < 0 || cx >= NW || cz >= NH) return false;
      const i = cz * NW + cx;
      if (bare[i] < 0) bare[i] = w.nav.passableBare(x, z, 1) ? 1 : 0;
      return bare[i] === 1 && !(padCell[i] && pads.some((r) => inRect(r, x, z)));
    };
    const f = bodyFits(w, this, ahead ? undefined : clear, also, ahead ? undefined : far);
    const rig = bodyRig(w, this, ahead, undefined, this.ignoreId);
    // (its checks depend on the pads' footprints and, unless planned ahead, on where the people stand: PoseRig.memo)
    const dyn: number[] = [];
    for (const r of pads) dyn.push(r.x0, r.z0, r.x1, r.z1);
    if (!ahead) for (const q of people) dyn.push(q[0], q[1]);
    return { ...rig, fits: (m, road) => f(m, road), memo: rig.memo && { ...rig.memo, tag: rig.memo.tag + (ahead ? '|fork' : '|fork+'), dyn: numSig(dyn) } };
  }
  /**
   * Where the forks must go for the next pick from / place onto `end` (src/sim/cargo.ts layout): the fork-centre
   * point (x, z), the unit bottom height (world y), the side the forklift works from (unit vector dir, pointing
   * from the load toward the forklift), and how many units move.
   */
  private forkTarget(w: World, end: { type: 'store' | 'truck'; id: string | number }, mode: 'pick' | 'drop', want: number) {
    if (end.type === 'truck') {
      const tr = w.ent(end.id as number) as Flatbed | undefined;
      if (!tr || !tr.mat) return null;
      const top = topOfLastStack((i) => bedUnit(tr.mat as Material, i), tr.units, want);
      if (!top) return null;
      const fx = Math.sin(tr.yaw), fz = Math.cos(tr.yaw), rx = -fz, rz = fx; // right side of the truck
      const lz = BED.z + top.bottom.a;
      return { x: tr.x + fx * lz, z: tr.z + fz * lz, y: tr.y + BED.y + top.bottom.y, dx: rx, dz: rz, n: top.n, zone: 'yard', ignore: tr.id, gap: 1.2 };
    }
    const s = w.inv.stores[end.id as string];
    if (!s) return null;
    const m = (s.material || 'mep') as Material;
    const [pw, pd] = PAD_SIZE[m];
    let p: UnitPos, n: number;
    if (mode === 'pick') {
      const top = topOfLastStack((i) => padUnit(m, i, pw, pd), s.stock[m], want);
      if (!top) return null;
      p = top.bottom; n = top.n;
    } else {
      const idx = Math.ceil(s.stock[m] - 1e-6);
      p = padUnit(m, idx, pw, pd);
      // Only place as many units as stay in this single vertical stack (avoid side-teleporting a wrapped top unit)
      let fit = 1;
      const wantN = Math.max(1, Math.ceil(want - 1e-6));
      while (fit < wantN && padUnit(m, idx + fit, pw, pd).stack === p.stack) fit++;
      n = Math.min(want, fit);
    }
    // pad-local (a, c) to world (three.js rotation.y convention)
    const cy = Math.cos(s.yaw), sy = Math.sin(s.yaw), side = padSide(m);
    return { x: s.x + cy * p.a + sy * p.c, z: s.z - sy * p.a + cy * p.c, y: s.y + 0.2 + p.y, dx: sy * side, dz: cy * side, n, zone: s.kind === 'laydown' ? 'laydownB' : 'yard', ignore: 0, gap: APPROACH_GAP };
  }
  /** Fork height (relative to the forklift's ground) that puts the load's bottom at world height y. */
  private forkFor(w: World, y: number) { return y - w.groundY(this.x, this.z) - FORK_LOAD_DY; }
  /** Roll smoothly forward/backward along the current heading to within 2 cm (below Vehicle.drive's 0.45 m cutoff). */
  private creepTo(w: World, tx: number, tz: number, dt: number, vmax = 0.6): boolean {
    const dx = tx - this.x, dz = tz - this.z, d = Math.hypot(dx, dz);
    if (d <= 0.02) { this.speed = 0; return true; }
    const dir = Math.atan2(dx, dz);
    const back = Math.cos(angleDiff(this.yaw, dir)) < 0;
    const wantH = back ? dir + Math.PI : dir;
    const err = angleDiff(this.yaw, wantH);
    if (Math.abs(err) > 0.05) {
      this.setState('forkAlign');
      this.yaw += clamp(err, -dt * 0.8, dt * 0.8);
      this.steer = approach(this.steer, clamp(err * 3.8, -0.6, 0.6), dt * 2.8);
      this.j[1] = this.steer;
      this.speed = 0;
      return false;
    }
    this.steer = approach(this.steer, 0, dt * 3);
    this.j[1] = this.steer;
    const step = Math.min(d, vmax * dt);
    this.x += (dx / d) * step;
    this.z += (dz / d) * step;
    this.y = w.groundY(this.x, this.z);
    this.speed = vmax;
    this.j[0] = (this.j[0] ?? 0) + (back ? -step : step) / this.wheelR;
    return d - step <= 0.02;
  }
  private straight(x: number, z: number, rev: boolean) {
    this.route = [{ p: [this.x, this.z, x, z], rev, vmax: 0.9, ev: [], len: Math.hypot(x - this.x, z - this.z) }];
    this.ci = 0; this.si = 0; this.arrived = false; this.destZone = this.zoneId; this.destPort = '';
  }
  override update(w: World, dt: number) {
    this.stateT += dt;
    const t = this.taskId ? w.tasks.get(this.taskId) : undefined;
    if (t) this.work(w, t, dt);
    else { this.ignoreId = 0; this.fork = approach(this.fork, 0.15, dt * 0.5); this.tilt = approach(this.tilt, 0, dt * 0.16); if (!this.arrived) this.drive(w, dt); else this.park(w); this.setState('idle'); this.wait = ''; }
    this.j[2] = this.fork; this.j[3] = this.tilt; this.j[4] = MAT_CODE(this.loadMat); this.j[5] = this.loadUnits;
  }
  /** The parking place it is on its way to or having its way worked out to (index in FORK_PARK; -1 none). */
  parkI = -1;
  /** Nothing to do, and standing where it finished its last job (backed out of a stack across the yard's aisle, beside
   *  a truck's bay): after a few seconds off to the first free parking place, out of everybody's way (docs/TRAFFIC.md,
   *  T44). No way to it: it looks again half a minute later. */
  private park(w: World) {
    if (this.leaving || this.stateT < 5) return;
    if (!this.planMemo) this.parkI = -1;   // (got there, or gone off on a job half way)
    if (this.parkI < 0) {
      if ((w.tick + this.id) % PARK_LOOK !== 0) return;
      const at = (v: { x: number; z: number }, p: { x: number; z: number }, d: number) => Math.hypot(v.x - p.x, v.z - p.z) < d;
      if (FORK_PARK.some((p) => at(this, p, 1))) return;
      // (free: no other vehicle's body near it, and no other forklift on its way there)
      const others = w.list.filter((e): e is Vehicle => e instanceof Vehicle && e !== this && !e.removed && e.active);
      this.parkI = FORK_PARK.findIndex((p, i) => !others.some((o) => at(o, p, this.halfL + o.halfL + 0.5) || (o instanceof Forklift && o.parkI === i)));
      if (this.parkI < 0) return;
    }
    const ok = this.planPaced(w, { zone: 'yard', target: { ...FORK_PARK[this.parkI] } });
    if (ok === null) return;
    if (ok) { w.stats.count('forkPark'); this.stateT = 0; } else { this.stateT = -25; this.parkI = -1; }
  }
  /** In the way of someone (a person on foot, another machine) with nothing to do: off to a parking place at once. */
  override makeWay(_w: World, _by: Entity) {
    if (this.taskId || !this.arrived || this.leaving || this.stateT < 0) return;
    this.stateT = Math.max(this.stateT, 5);
  }
  /** Stand-off point in front of a target: the forks clear of the load by APPROACH_GAP. */
  private standOff(p: { x: number; z: number; dx: number; dz: number }, extra: number) {
    return { x: p.x + p.dx * (FORK_REACH + extra), z: p.z + p.dz * (FORK_REACH + extra) };
  }
  private work(w: World, t: Task, dt: number): boolean {
    const src = t.type === 'unload' ? { type: 'truck' as const, id: t.d.truck } : { type: 'store' as const, id: t.d.from };
    const dst = { type: 'store' as const, id: t.d.to };
    const target = () => this.phase === 'go' || this.phase === 'toPick' || this.phase === 'insert' || this.phase === 'pick'
      ? this.forkTarget(w, src, 'pick', t.d.units ?? FORK_CAP)
      : this.forkTarget(w, dst, 'drop', this.loadUnits || (t.d.units ?? FORK_CAP));
    switch (this.phase) {
      case 'go': case 'goDrop': {
        const p = target();
        if (!p) { if (this.loadUnits) { this.wait = 'route'; return false; } w.tasks.cancel(w, t); return false; }
        // never yield to the truck being unloaded (we work right next to it), for the whole round trip
        if (p.ignore) this.ignoreId = p.ignore;
        // plan to open ground a little further out, facing the load (lined up on the way: Vehicle.poseLeg) — as far
        // back along its line as all of it fits there (its forks clear of the margin kept round the stack); the last
        // stretch is a straight creep (see toPick)
        const yaw = Math.atan2(-p.dx, -p.dz), fit = this.poseRig(w, true), ok = fit.fits(fit.veh, false, 'full', true);
        let e = 0;
        while (e < 3 && !ok({ ...this.standOff(p, p.gap + e), yaw })) e += 0.25;
        const a = this.standOff(p, p.gap + (e < 3 ? e : 0));
        // (worked out over several steps if it is a hard one, Vehicle.planPaced: it waits where it stands)
        const planned = this.planPaced(w, { zone: p.zone, target: { ...a, yaw } });
        if (planned === null) return false;
        if (!planned) {
          // (lining up again from right in front of the stacks, with no way found — its forks just out of one, still
          // in the margin kept round it: the odd short shuffle across to the next, see toPick)
          if (this.poseTries > 0 && this.arrived) { this.poseTries = 3; this.wait = ''; this.phase = this.phase === 'go' ? 'toPick' : 'toDrop'; return false; }
          this.wait = 'route'; return false;
        }
        this.wait = '';
        this.phase = this.phase === 'go' ? 'toPick' : 'toDrop';
        if (this.phase === 'toPick') t.state = 'travelling';
        return false;
      }
      case 'toPick': case 'toDrop': {
        this.setState(this.phase === 'toPick' ? 'travel' : 'carrying');
        const p = target();
        if (!p) { this.phase = this.phase === 'toPick' ? 'go' : 'goDrop'; return false; }
        if (!this.drive(w, dt)) return true;
        // the planner stops at the nearest open ground; the last few metres onto the pad are a straight creep
        const a = this.standOff(p, p.gap);
        const off = Math.hypot(a.x - this.x, a.z - this.z);
        if (off > 0.55) {
          // off its line to it (the stack's slot moved on, or it was brought up short): lined up on the way there
          // again (go: Vehicle.poseLeg), not turned round to it on the spot — but for the odd one with no way found
          const ly = Math.atan2(-p.dx, -p.dz), lat = Math.abs((this.x - a.x) * Math.cos(ly) - (this.z - a.z) * Math.sin(ly));
          if ((lat > 0.1 || Math.abs(angleDiff(this.yaw, ly)) > 0.05) && this.poseTries < 3) {
            this.poseTries++; this.phase = this.phase === 'toPick' ? 'go' : 'goDrop'; return true;
          }
          if (off > 12 || this.alignTries > 5) { this.alignTries = 0; this.phase = this.phase === 'toPick' ? 'go' : 'goDrop'; return true; }
          const dir = Math.atan2(a.x - this.x, a.z - this.z);
          const back = Math.cos(angleDiff(this.yaw, dir)) < -0.15;
          const wantH = back ? dir + Math.PI : dir;
          const hErr = angleDiff(this.yaw, wantH);
          if (Math.abs(hErr) > 0.12) {
            this.setState('forkAlign');
            this.yaw += clamp(hErr, -dt * 0.8, dt * 0.8);
            this.steer = approach(this.steer, clamp(hErr * 3.8, -0.6, 0.6), dt * 2.8);
            this.j[1] = this.steer;
            return true;
          }
          this.alignTries++;
          this.straight(a.x, a.z, back);
          return true;
        }
        // (come in lined up: square in front of it, only a few centimetres off — no creeping round to it on the spot)
        if (off > 0.02 && !(off < 0.12 && Math.abs(angleDiff(this.yaw, Math.atan2(-p.dx, -p.dz))) < 0.05)) {
          this.creepTo(w, a.x, a.z, dt, 0.65);
          return true;
        }
        this.alignTries = 0; this.poseTries = 0;
        // square up to the load and set the forks to its height (a little above it when placing), then go in
        const yaw = Math.atan2(-p.dx, -p.dz);
        const error = angleDiff(this.yaw, yaw);
        const tilt = this.phase === 'toPick' ? -0.016 : 0;
        const h = this.forkFor(w, p.y) + (this.phase === 'toDrop' ? 0.1 : -1.53 * Math.sin(tilt));
        this.setState('forkAlign');
        this.yaw += clamp(error, -dt * 0.8, dt * 0.8);
        this.steer = approach(this.steer, clamp(error * 3.8, -0.6, 0.6), dt * 2.8);
        this.j[1] = this.steer;
        this.tilt = approach(this.tilt, tilt, dt * 0.3);
        this.fork = approach(this.fork, h, dt * 0.6);
        if (Math.abs(angleDiff(this.yaw, yaw)) < 0.01 && Math.abs(this.fork - h) < 0.01 && Math.abs(this.tilt - tilt) < 0.002) {
          const f = this.standOff(p, 0);
          this.straight(f.x, f.z, false);
          this.phase = this.phase === 'toPick' ? 'insert' : 'insert2'; t.state = this.phase === 'insert' ? 'preparing' : 'executing';
        }
        return true;
      }
      case 'insert': case 'insert2': {
        const p = target();
        if (this.phase === 'insert') {
          const remaining = (this.route[this.ci]?.len ?? 0) - this.cs;
          if (remaining < 0.95) this.tilt = approach(this.tilt, 0, dt * 0.14);
          if (p) this.fork = approach(this.fork, this.forkFor(w, p.y) - 1.53 * Math.sin(this.tilt), dt * 0.25);
        } else {
          this.tilt = approach(this.tilt, 0, dt * 0.25);
        }
        if (this.drive(w, dt)) {
          if (p) {
            const f = this.standOff(p, 0);
            if (!this.creepTo(w, f.x, f.z, dt, 0.55)) return true;
          }
          this.phase = this.phase === 'insert' ? 'pick' : 'place'; this.stateT = 0;
        }
        return true;
      }
      case 'pick': {
        // Require squared-up heading before lifting so cargo never snaps onto crooked forks
        if (!this.loadUnits) {
          const p = target();
          if (p) {
            const yaw = Math.atan2(-p.dx, -p.dz);
            const err = angleDiff(this.yaw, yaw);
            if (Math.abs(err) > 0.015 || Math.abs(this.tilt) > 0.005) {
              this.setState('forkAlign');
              this.yaw += clamp(err, -dt * 0.8, dt * 0.8);
              this.steer = approach(this.steer, clamp(err * 3.8, -0.6, 0.6), dt * 2.8);
              this.j[1] = this.steer;
              this.tilt = approach(this.tilt, 0, dt * 0.3);
              return true;
            }
          }
          const n = p ? p.n : 0;
          this.loadUnits = n ? w.logistics.forkPick(t, n) : 0; this.loadMat = t.d.mat;
          if (!this.loadUnits) { this.phase = 'withdraw'; this.backOut(w, src); return true; }
          this.liftTo = this.fork + 0.15;
        }
        this.fork = approach(this.fork, this.liftTo, dt * 0.25);
        if (this.fork > this.liftTo - 0.05) this.tilt = approach(this.tilt, 0.08, dt * 0.48);
        if (this.fork >= this.liftTo - 1e-3 && this.tilt === 0.08) {
          this.phase = 'withdraw'; this.backOut(w, src);
        }
        return true;
      }
      case 'withdraw':
        if (this.drive(w, dt)) {
          if (!this.loadUnits) { this.phase = ''; this.ignoreId = 0; w.tasks.complete(w, t); return true; }
          this.fork = approach(this.fork, 0.3, dt * 0.6);
          if (Math.abs(this.fork - 0.3) < 0.01) this.phase = 'goDrop';
        }
        return true;
      case 'place': {
        // Must be squared up, level, and directly over the target stack slot before setting cargo down
        const p = target();
        if (p) {
          const yaw = Math.atan2(-p.dx, -p.dz);
          const err = angleDiff(this.yaw, yaw);
          if (Math.abs(err) > 0.015 || Math.abs(this.tilt) > 0.005) {
            this.setState('forkAlign');
            this.yaw += clamp(err, -dt * 0.8, dt * 0.8);
            this.steer = approach(this.steer, clamp(err * 3.8, -0.6, 0.6), dt * 2.8);
            this.j[1] = this.steer;
            this.tilt = approach(this.tilt, 0, dt * 0.3);
            return true;
          }
          const fx = this.x + Math.sin(this.yaw) * FORK_REACH, fz = this.z + Math.cos(this.yaw) * FORK_REACH;
          if (Math.hypot(fx - p.x, fz - p.z) > 0.25) {
            // Target slot shifted while approaching: back out and re-align cleanly instead of teleporting cargo
            this.phase = 'withdraw2'; this.backOut(w, dst); return true;
          }
        }
        const down = p ? this.forkFor(w, p.y) - 0.02 : this.fork - 0.13;
        this.fork = approach(this.fork, down, dt * 0.25);
        if (this.fork <= down + 1e-3) {
          const dropN = p ? Math.min(this.loadUnits, p.n) : this.loadUnits;
          const rem = Math.max(0, this.loadUnits - dropN);
          w.logistics.forkPlace(t, dropN, rem < 1e-6);
          this.loadUnits = rem;
          if (rem < 1e-6) { this.loadMat = ''; this.loadUnits = 0; t.state = 'completing'; }
          this.tilt = 0;
          this.phase = 'withdraw2'; this.backOut(w, dst);
        }
        return true;
      }
      case 'withdraw2':
        if (this.drive(w, dt)) {
          if (this.loadUnits > 1e-6) {
            this.fork = approach(this.fork, 0.3, dt * 0.6);
            if (Math.abs(this.fork - 0.3) < 0.01) { this.phase = 'toDrop'; this.arrived = true; }
          } else {
            this.phase = ''; this.ignoreId = 0; w.tasks.complete(w, t);
          }
        }
        return true;
    }
    return false;
  }
  liftTo = 0; alignTries = 0; poseTries = 0;
  /** Reverse straight out to the stand-off point. */
  private backOut(w: World, end: { type: 'store' | 'truck'; id: string | number }) {
    void w; void end;
    const fx = Math.sin(this.yaw), fz = Math.cos(this.yaw);
    this.straight(this.x - fx * (APPROACH_GAP + 0.4), this.z - fz * (APPROACH_GAP + 0.4), true);
  }
}

/** Gap between the fork tips and the load when squaring up before going in. */
const APPROACH_GAP = 1.5;
/** A forklift's turning radius, at its centre (m), its manoeuvres planned at this (src/sim/posePlan.ts): it steers
 *  its rear wheels, its drive axle only a hand's breadth ahead of its centre (forkliftAsset.ts), and at full lock it
 *  turns about a point beside that axle, its tail swinging round — about 0.4 m at its centre; a little wider here
 *  (wide enough to swing round in one go from beside a truck into an aisle between the stacks). */
const FORK_R = 0.8;
/** A forklift with nothing to do looks into whether it is parked out of the way every this many steps (1 s). */
const PARK_LOOK = 20;
/** Height of a carried load's bottom above the fork height value (mast base + fork thickness). */

// ===================================================================== City car (ambient traffic)
export class CityCar extends Vehicle {
  variant = 0; color = 0; dest = '';
  /** What it saw at its last look about it (Vehicle.driveCity). */
  look: CityLook = { stop: -1, why: '', x: 0, z: 0, t: 0 };
  constructor() { super(); this.kind = 'car'; this.halfL = 2.3; this.halfW = 0.95; this.maxV = 10.5; this.accel = 2; this.decel = 4; this.turnR = 6; this.wheelR = 0.33; this.wheelBase = 2.7; this.j = [0, 0, 0, 0, 0]; }
  override available() { return false; }
  override update(w: World, dt: number) {
    const speed = this.speed;
    if (this.driveCity(w, dt, this.look) && this.offsite) this.removed = true;
    this.j[2] = this.variant; this.j[3] = this.color;
    this.j[4] = Number(this.speed < speed - 1e-4 || (this.speed < .05 && this.wait === 'traffic'));
  }
}
export type { Store };
