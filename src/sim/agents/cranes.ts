import { Entity } from '../entity.ts';
import type { World } from '../world.ts';
import type { Task } from '../tasks.ts';
import { Vehicle } from '../vehicle.ts';
import { TOWER_CRANE, PAD_SIZE, zoneById } from '../layout.ts';
import { angleDiff, approach, clamp, wrapAngle } from '../../core/math.ts';
import { MATERIALS, type Material, WIND_CRANE_LIMIT, TS } from '../config.ts';
import { BED, CRANE_HOOK, STAGE_SLOTS, UNIT_GEOM, bedUnit, craneLoadDrop, padUnit, stageUnit, topOfLastStack } from '../cargo.ts';
import { skylineProfile, structTop } from '../skyline.ts';
import { liftLandingsOpen } from '../landing.ts';

/** Longest telescopic boom extension (m). */
const MC_BOOM_MAX = 38;
/** Swivel speed (rad/s) for turning the hanging load square to its pick-up / set-down stack. */
const SWIVEL_V = 1.05;

export type CraneLoadMat = Material | 'scaffold';
export const SCAFFOLD_MAT_CODE = MATERIALS.length + 1;
export const MAT_CODE = (m: CraneLoadMat | ''): number => (m === 'scaffold' ? SCAFFOLD_MAT_CODE : m ? MATERIALS.indexOf(m) + 1 : 0);

/** Point helpers for lift endpoints (stores, trucks, or exterior world points such as scaffold bundles). */
export interface LiftEnd {
  type: 'store' | 'truck' | 'point';
  id?: string | number;
  x?: number; y?: number; z?: number;
  b?: string; lv?: number; bundleId?: number; yaw?: number;
}
/**
 * Exact world-space bottom center (x, y, z) and orientation (yaw) of the cargo stack being picked up or set down,
 * derived directly from src/sim/cargo.ts so the hook load lines up with truck beds, pads, and floor stages.
 */
export function liftPoint(
  w: World,
  end: LiftEnd,
  mat?: CraneLoadMat | '',
  units = 1,
  mode: 'pick' | 'drop' = 'pick',
): { x: number; y: number; z: number; yaw: number } | null {
  if (end.type === 'point') {
    return end.x !== undefined && end.y !== undefined && end.z !== undefined
      ? { x: end.x, y: end.y, z: end.z, yaw: end.yaw ?? 0 }
      : null;
  }
  if (end.type === 'store') {
    const s = w.inv.stores[end.id as string]; if (!s) return null;
    const m = (mat && mat !== 'scaffold' ? mat : s.material || 'mep') as Material;
    if (s.kind === 'stage') {
      const p = mode === 'pick'
        ? (topOfLastStack((i) => stageUnit(m, i), s.stock[m], units, STAGE_SLOTS[m].layers)?.bottom ?? stageUnit(m, 0))
        : stageUnit(m, Math.ceil(s.stock[m] - 1e-6));
      return { x: s.x + p.a, y: s.y + p.y, z: s.z + p.c, yaw: 0 };
    }
    const [pw, pd] = PAD_SIZE[(s.material || m) as Material];
    const p = mode === 'pick'
      ? (topOfLastStack((i) => padUnit(m, i, pw, pd), s.stock[m], units, UNIT_GEOM[m].layers)?.bottom ?? padUnit(m, 0, pw, pd))
      : padUnit(m, Math.ceil(s.stock[m] - 1e-6), pw, pd);
    const cy = Math.cos(s.yaw), sy = Math.sin(s.yaw);
    return { x: s.x + cy * p.a + sy * p.c, y: s.y + 0.2 + p.y, z: s.z - sy * p.a + cy * p.c, yaw: s.yaw };
  }
  const t = w.ent(end.id as number) as (Vehicle & { mat?: Material | ''; units?: number }) | undefined;
  if (!t || !t.active) return null;
  const m = ((mat && mat !== 'scaffold' ? mat : t.mat) || 'rebar') as Material;
  const top = topOfLastStack((i) => bedUnit(m, i), t.units ?? units, units, UNIT_GEOM[m].layers);
  const p = top ? top.bottom : bedUnit(m, 0);
  const lz = BED.z + p.a;
  return {
    x: t.x + Math.sin(t.yaw) * lz,
    y: t.y + BED.y + p.y,
    z: t.z + Math.cos(t.yaw) * lz,
    yaw: wrapAngle(t.yaw + Math.PI / 2),
  };
}

interface LiftState { phase: string; t: number }

/** Shared lift sequencing for both crane types. Returns hook target and progress. */
abstract class LiftLogic {
  abstract hookPos(): { x: number; y: number; z: number };
}
void LiftLogic;

export class TowerCrane extends Entity {
  height = TOWER_CRANE.height;
  jib = TOWER_CRANE.jib;
  slew = -1.2; trolley = 26; hookY = 30;
  slewV = 0; trolV = 0; hookV = 0;
  lift: LiftState = { phase: '', t: 0 };
  loadMat: CraneLoadMat | '' = '';
  loadUnits = 0;
  loadYaw = 0;
  slingT = 0;
  slingMat: CraneLoadMat | '' = '';
  slingUnits = 0;
  holdX = 0; holdY = 0; holdZ = 0; holdYaw = 0;
  constructor() {
    super();
    this.kind = 'towerCrane'; this.name = '塔式起重機 TC-1';
    this.x = TOWER_CRANE.x; this.z = TOWER_CRANE.z; this.rented = true;
    this.halfL = 3; this.halfW = 3;
    this.j = [this.slew, this.trolley, this.hookY, 0, 0, 0, 0, 0, 0];
  }
  reach(p: { x: number; z: number }) { const d = Math.hypot(p.x - this.x, p.z - this.z); return d >= 4 && d <= this.jib - 1; }
  override available(w: World) { return this.taskId === 0 && w.isWorkTime() && w.weather.wind < WIND_CRANE_LIMIT; }
  canTake(w: World, t: Task) {
    if (t.type !== 'lift' || !liftLandingsOpen(w, t)) return false;
    const a = liftPoint(w, t.d.from, t.d.mat, t.d.units, 'pick'), b = liftPoint(w, t.d.to, t.d.mat, t.d.units, 'drop');
    return !!a && !!b && this.reach(a) && this.reach(b);
  }
  onAssign(w: World, t: Task) { this.lift = { phase: 'toPick', t: 0 }; this.slingT = 0; this.slingMat = ''; this.slingUnits = 0; t.state = 'travelling'; w.logistics.onLiftAssigned(t); }
  hookWorld() { return { x: this.x + Math.sin(this.slew) * this.trolley, y: this.hookY, z: this.z + Math.cos(this.slew) * this.trolley }; }

  /** Drive joints toward a hook target. Returns true when within tolerance. */
  clearY = 10;
  private swivelTo(dt: number, yaw: number): boolean {
    const e = angleDiff(this.loadYaw, yaw);
    this.loadYaw = wrapAngle(this.loadYaw + clamp(e, -SWIVEL_V * dt, SWIVEL_V * dt));
    return Math.abs(angleDiff(this.loadYaw, yaw)) < 0.015;
  }
  private drive(dt: number, tx: number, ty: number, tz: number, hoistFirst: boolean): boolean {
    const dx = tx - this.x, dz = tz - this.z;
    const tSlew = Math.atan2(dx, dz), tR = clamp(Math.hypot(dx, dz), 4, this.jib - 1);
    const eS = angleDiff(this.slew, tSlew), eR = tR - this.trolley, eY = ty - this.hookY;
    const canTravel = !hoistFirst || this.hookY > Math.min(ty, this.clearY) - 1.0 || eY < 0;
    // velocity profiles with acceleration limits
    const prof = (e: number, vmax: number, a: number) => Math.sign(e) * Math.min(vmax, Math.sqrt(2 * a * 0.8 * Math.abs(e)));
    const vS = canTravel ? prof(eS, 0.4, 0.16) : 0;
    this.slewV = approach(this.slewV, vS, 0.16 * dt);
    const vR = canTravel ? prof(eR, 3.0, 1.3) : 0;
    this.trolV = approach(this.trolV, vR, 1.3 * dt);
    const vY = prof(eY, 4.8, 2.4);
    this.hookV = approach(this.hookV, vY, 2.4 * dt);
    this.slew = wrapAngle(this.slew + this.slewV * dt);
    this.trolley += this.trolV * dt;
    this.hookY += this.hookV * dt;
    return Math.abs(eS) < 0.008 && Math.abs(eR) < 0.10 && Math.abs(eY) < 0.08;
  }
  safeY(w: World) { this.clearY = Math.max(8, w.maxStructureY() + 2.5); return Math.max(14, w.maxStructureY() + 6.5); }

  override update(w: World, dt: number) {
    const t = this.taskId ? w.tasks.get(this.taskId) : undefined;
    if (!t) {
      // idle: park hook high, slow drift to rest
      this.slingT = 0; this.slingMat = ''; this.slingUnits = 0;
      this.drive(dt, this.x + Math.sin(this.slew) * this.trolley, this.safeY(w), this.z + Math.cos(this.slew) * this.trolley, false);
      this.wait = w.weather.wind >= WIND_CRANE_LIMIT ? 'weather' : '';
      this.setState(this.wait ? 'windHold' : 'idle');
    } else {
      this.runLift(w, t, dt);
      this.hoursWorked += dt / 60 / TS;
    }
    this.j[0] = this.slew; this.j[1] = this.trolley; this.j[2] = this.hookY;
    this.j[3] = MAT_CODE(this.loadMat); this.j[4] = this.loadUnits;
    this.j[5] = this.loadYaw; this.j[6] = this.slingT;
    this.j[7] = MAT_CODE(this.slingMat); this.j[8] = this.slingUnits;
  }
  runLift(w: World, t: Task, dt: number) {
    const L = this.lift; L.t += dt;
    const mat = t.d.mat as CraneLoadMat;
    const units = this.loadUnits || t.d.units || 1;
    const from = liftPoint(w, t.d.from, mat, units, 'pick'), to = liftPoint(w, t.d.to, mat, units, 'drop');
    if (!from || !to) { this.slingT = 0; this.slingMat = ''; this.slingUnits = 0; w.logistics.liftFailed(t); return; }
    const drop = craneLoadDrop(mat, units, CRANE_HOOK.tower.eyeY, CRANE_HOOK.tower.minDrop);
    const safe = this.safeY(w);
    this.setState(L.phase);
    switch (L.phase) {
      case 'toPick':
        this.slingT = 0; this.slingMat = ''; this.slingUnits = 0;
        this.swivelTo(dt, from.yaw);
        if (this.drive(dt, from.x, Math.max(safe, from.y + drop + 2.5), from.z, true)) { L.phase = 'lowerPick'; L.t = 0; }
        break;
      case 'lowerPick':
        this.swivelTo(dt, from.yaw);
        if (this.drive(dt, from.x, from.y + drop + 0.7, from.z, false)) { L.phase = 'rigWait'; L.t = 0; t.state = 'preparing'; }
        break;
      case 'rigWait': {
        this.swivelTo(dt, from.yaw);
        this.drive(dt, from.x, from.y + drop + 0.4, from.z, false);
        if (w.logistics.riggerReady(t)) { L.phase = 'rigging'; L.t = 0; this.wait = ''; }
        else this.wait = 'noRigger';
        break;
      }
      case 'rigging': {
        const aligned = this.swivelTo(dt, from.yaw);
        const atPick = this.drive(dt, from.x, from.y + drop, from.z, false);
        this.slingMat = mat; this.slingUnits = units;
        this.slingT = Math.min(1, L.t / 2.6);
        if (L.t >= 2.8 && atPick && aligned) {
          this.slingT = 1;
          const got = w.logistics.pickLoad(t);
          this.loadMat = mat; this.loadUnits = got; this.slingUnits = got;
          L.phase = 'hoist'; L.t = 0; t.state = 'executing';
          w.logistics.riggerDone(t);
        }
        break;
      }
      case 'hoist':
        this.slingT = 1;
        this.swivelTo(dt, to.yaw);
        if (this.drive(dt, from.x, Math.max(safe, to.y + drop + 2.5), from.z, false) || this.hookY > safe - 0.5) { L.phase = 'toDrop'; L.t = 0; }
        break;
      case 'toDrop':
        this.slingT = 1;
        this.swivelTo(dt, to.yaw);
        if (this.drive(dt, to.x, Math.max(safe, to.y + drop + 2.5), to.z, true)) { L.phase = 'lowerDrop'; L.t = 0; }
        break;
      case 'lowerDrop': {
        this.slingT = 1;
        const aligned = this.swivelTo(dt, to.yaw);
        const atDrop = this.drive(dt, to.x, to.y + drop, to.z, false);
        if (atDrop && aligned) {
          // Hand off at exact aligned landing pose (0 m / 0° jump), then unwrap slings during release
          this.holdX = to.x; this.holdY = to.y + drop; this.holdZ = to.z; this.holdYaw = to.yaw;
          w.logistics.dropLoad(t, this.loadUnits);
          this.loadMat = ''; this.loadUnits = 0;
          L.phase = 'release'; L.t = 0; t.state = 'completing';
        }
        break;
      }
      case 'release':
        this.swivelTo(dt, this.holdYaw);
        this.drive(dt, this.holdX, this.holdY, this.holdZ, false);
        this.slingT = Math.max(0, 1 - L.t / 1.5);
        if (L.t >= 1.7) {
          this.slingT = 0; this.slingMat = ''; this.slingUnits = 0;
          L.phase = 'clear'; L.t = 0;
        }
        break;
      case 'clear':
        if (this.drive(dt, this.holdX, this.holdY + 3.5, this.holdZ, false) || L.t > 3) { L.phase = ''; w.tasks.complete(w, t); this.setState('idle'); }
        break;
    }
  }
}

/** Telescopic mobile crane (truck-mounted). */
export class MobileCrane extends Vehicle {
  out = 0; slew = 0; luff = 0.15; boom = 11; hookY = 3;
  slewV = 0; boomV = 0; luffV = 0; hookV = 0;
  lift: LiftState = { phase: '', t: 0 };
  loadMat: CraneLoadMat | '' = ''; loadUnits = 0;
  loadYaw = 0; slingT = 0; slingMat: CraneLoadMat | '' = ''; slingUnits = 0;
  holdX = 0; holdY = 0; holdZ = 0; holdYaw = 0;
  home = 'mcYard';
  idleFor = 0;
  reachMax = 30;
  constructor() {
    super(); this.zoneLocks = false;
    this.kind = 'mobileCrane'; this.halfL = 6; this.halfW = 1.3; this.maxV = 5; this.turnR = 9; this.wheelR = 0.6; this.wheelBase = 7;
    this.j = [0, 0, 0, 0, 0.15, 11, 3, 0, 0, 0, 0, 0, 0];
  }
  private swivelTo(dt: number, yaw: number): boolean {
    const e = angleDiff(this.loadYaw, yaw);
    this.loadYaw = wrapAngle(this.loadYaw + clamp(e, -SWIVEL_V * dt, SWIVEL_V * dt));
    return Math.abs(angleDiff(this.loadYaw, yaw)) < 0.015;
  }
  pivot3() { return { x: this.x - Math.sin(this.yaw) * 2.2, y: this.y + 2.6, z: this.z - Math.cos(this.yaw) * 2.2 }; }
  homeZone() { return this.assignZone === 'B' ? 'mcB' : 'mcYard'; }
  override available(w: World) { return this.active && this.taskId === 0 && this.state === 'ready' && w.isWorkTime() && w.weather.wind < WIND_CRANE_LIMIT; }
  reach(p: { x: number; z: number }) { const c = this.pivot3(); const d = Math.hypot(p.x - c.x, p.z - c.z); return d >= 3.5 && d <= this.reachMax; }
  canTake(w: World, t: Task) {
    if (t.type !== 'lift' || !liftLandingsOpen(w, t)) return false;
    const a = liftPoint(w, t.d.from, t.d.mat, t.d.units, 'pick'), b = liftPoint(w, t.d.to, t.d.mat, t.d.units, 'drop');
    if (!a || !b || !this.reach(a) || !this.reach(b)) return false;
    // the boom must pass over whatever stands between the crane and each end
    const ok = (p: { x: number; y: number; z: number }) => {
      const c = this.pivot3(), r = Math.hypot(p.x - c.x, p.z - c.z);
      const tip = Math.max(p.y + 6, c.y + 6, this.clearTip(w, Math.atan2(p.x - c.x, p.z - c.z), r));
      return Math.hypot(r, tip - c.y) + 0.5 <= MC_BOOM_MAX;
    };
    return ok(a) && ok(b);
  }
  onAssign(w: World, t: Task) { this.lift = { phase: 'toPick', t: 0 }; this.slingT = 0; this.slingMat = ''; this.slingUnits = 0; t.state = 'travelling'; w.logistics.onLiftAssigned(t); }
  hookWorld() {
    const c = this.pivot3(); const a = this.yaw + this.slew; const r = Math.cos(this.luff) * this.boom;
    return { x: c.x + Math.sin(a) * r, y: this.hookY, z: c.z + Math.cos(a) * r };
  }
  tipY() { return this.pivot3().y + Math.sin(this.luff) * this.boom; }
  /** Lowest tip elevation at which a straight boom to radius r on `heading` stays clear of the structure. */
  clearTip(w: World, heading: number, r: number): number {
    const c = this.pivot3();
    if (r < 2) return -Infinity;
    const prof = skylineProfile(w, c.x, c.z, heading, 1.5, r, 0.5);
    let need = -Infinity;
    for (let k = 0; k < prof.length; k++) {
      const s = 1.5 + k * 0.5, rise = prof[k] + 1.0 - c.y;
      if (rise > 0) need = Math.max(need, c.y + (rise * r) / s);
    }
    return need;
  }
  /** Highest structure under the straight line between two points (for the carry height of the load). */
  private topAlong(w: World, a: { x: number; z: number }, b: { x: number; z: number }): number {
    const n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.z - a.z)));
    let top = -Infinity;
    for (let k = 0; k <= n; k++) top = Math.max(top, structTop(w, a.x + ((b.x - a.x) * k) / n, a.z + ((b.z - a.z) * k) / n));
    return top;
  }
  private driveBoom(dt: number, tx: number, ty: number, tz: number, w?: World): boolean {
    const c = this.pivot3();
    const dx = tx - c.x, dz = tz - c.z;
    const tS = angleDiff(this.yaw, Math.atan2(dx, dz));
    const r = Math.max(3.5, Math.hypot(dx, dz));
    let tipH = Math.max(ty + 3.8, c.y + 6) - c.y;
    const eS = angleDiff(this.slew, tS);
    let holdSlew = false;
    let holdHook = false;
    let minHy = -Infinity;
    if (w) {
      // clearance at the destination and along the slewing arc: raise the boom (and hook) first, then slew over
      tipH = Math.max(tipH, this.clearTip(w, this.yaw + tS, r) - c.y);
      const h0 = this.hookWorld();
      let arcHook = structTop(w, h0.x, h0.z);
      if (Math.abs(eS) > 0.02) {
        const r0 = Math.cos(this.luff) * this.boom;
        let arc = -Infinity;
        const steps = Math.max(8, Math.ceil(Math.abs(eS) * Math.max(r0, r) / 1.5));
        for (let k = 1; k <= steps; k++) {
          const f = k / (steps + 1);
          const ang = this.yaw + this.slew + eS * f, rk = r0 + (r - r0) * f;
          if (k % Math.max(1, Math.floor(steps / 4)) === 0 || k === steps) arc = Math.max(arc, this.clearTip(w, ang, rk), this.clearTip(w, ang, r0));
          // check both current radius r0 (boom retracts slower than slew) and interpolated radius rk
          arcHook = Math.max(
            arcHook,
            structTop(w, c.x + Math.sin(ang) * rk, c.z + Math.cos(ang) * rk),
            structTop(w, c.x + Math.sin(ang) * r0, c.z + Math.cos(ang) * r0),
          );
        }
        tipH = Math.max(tipH, arc - c.y, arcHook > -1e6 ? arcHook + 3.0 - c.y : -Infinity);
        holdSlew = this.tipY() < arc - 0.3;
        if (arcHook > -1e6 && this.hookY < arcHook + 1.2) holdHook = true;
      }
      const overTarget = Math.abs(eS) <= 0.02 && Math.hypot(h0.x - tx, h0.z - tz) < 0.5;
      if (arcHook > -1e6) minHy = arcHook + (overTarget ? 0.2 : Math.abs(eS) > 0.02 ? 1.5 : 1.0);
    }
    const len = clamp(Math.hypot(r, tipH) + 0.5, 11, MC_BOOM_MAX);
    const tL = Math.acos(clamp(r / len, 0.05, 0.99));
    // waiting to clear: hold the slew unless the boom (and hook) has already reached its limit
    const canWaitBoom = this.boom < MC_BOOM_MAX - 0.2 || Math.abs(this.luff - tL) > 0.02;
    const canWaitHook = holdHook && this.hookY < this.tipY() - 1.7;
    if ((holdSlew && canWaitBoom) || canWaitHook) this.slewV = approach(this.slewV, 0, 0.12 * dt);
    else this.slewV = approach(this.slewV, Math.sign(eS) * Math.min(0.24, Math.sqrt(2 * 0.1 * Math.abs(eS))), 0.12 * dt);
    this.slew = wrapAngle(this.slew + this.slewV * dt);
    this.boomV = approach(this.boomV, clamp((len - this.boom) * 0.6, -1.4, 1.4), 0.8 * dt);
    this.boom += this.boomV * dt;
    this.luffV = approach(this.luffV, clamp((tL - this.luff) * 0.8, -0.12, 0.12), 0.08 * dt);
    this.luff += this.luffV * dt;
    const hy = Math.min(Math.max(ty, minHy), this.tipY() - 1.5);
    this.hookV = approach(this.hookV, Math.sign(hy - this.hookY) * Math.min(1.8, Math.sqrt(1.6 * Math.abs(hy - this.hookY))), 1 * dt);
    this.hookY += this.hookV * dt;
    const h = this.hookWorld();
    return Math.abs(eS) < 0.012 && Math.hypot(h.x - tx, h.z - tz) < 0.35 && Math.abs(this.hookY - ty) < 0.15;
  }
  override update(w: World, dt: number) {
    this.stateT += dt;
    const home = this.homeZone();
    switch (this.state) {
      case 'idle': case 'travel':
        if (this.state === 'idle') {
          if (this.zoneId === home && this.arrived) { this.setState('setup'); break; }
          if (!this.plan(w, { zone: home })) { this.wait = 'route'; break; }
          this.setState('travel');
        }
        if (this.drive(w, dt)) this.setState('setup');
        break;
      case 'setup':
        this.out = Math.min(1, this.out + dt / 7);
        if (this.out >= 1) { this.driveBoom(dt, this.hookWorld().x, this.tipY() - 3, this.hookWorld().z, w); if (this.stateT > 10) this.setState('ready'); }
        break;
      case 'ready': {
        if (this.homeZone() !== this.zoneId && !this.taskId) { this.setState('stow'); break; }
        const t = this.taskId ? w.tasks.get(this.taskId) : undefined;
        if (t) { this.idleFor = 0; this.runLift(w, t, dt); }
        else {
          // between lifts hold the hook where it is; after a while park the boom forward over the carrier,
          // clear of the structure that keeps growing next to it
          this.idleFor += dt;
          const h = this.hookWorld(), c = this.pivot3();
          if (this.idleFor > 20) this.driveBoom(dt, c.x + Math.sin(this.yaw) * 9, this.y + 3, c.z + Math.cos(this.yaw) * 9, w);
          else this.driveBoom(dt, h.x, Math.max(this.tipY() - 3, 6), h.z, w);
          this.wait = '';
        }
        break;
      }
      case 'stow':
        if (this.stowStep(w, dt)) this.setState('idle');
        break;
    }
    this.syncJ();
  }
  private syncJ() {
    this.j[2] = this.out; this.j[3] = this.slew; this.j[4] = this.luff; this.j[5] = this.boom; this.j[6] = this.hookY;
    this.j[7] = MAT_CODE(this.loadMat); this.j[8] = this.loadUnits;
    this.j[9] = this.loadYaw; this.j[10] = this.slingT;
    this.j[11] = MAT_CODE(this.slingMat); this.j[12] = this.slingUnits;
  }
  /**
   * Stow for travel: swing the boom forward over the carrier (raised clear of the structure), lower and
   * retract it, then lift the outriggers. Returns true once road-ready.
   */
  private stowStep(w: World, dt: number): boolean {
    const c = this.pivot3();
    if (Math.abs(angleDiff(this.slew, 0)) > 0.03) { this.driveBoom(dt, c.x + Math.sin(this.yaw) * 9, this.y + 3, c.z + Math.cos(this.yaw) * 9, w); return false; }
    this.slewV = 0; this.boomV = 0; this.luffV = 0; this.hookV = 0;
    this.slew = approach(this.slew, 0, 0.24 * dt);
    this.boom = approach(this.boom, 11, 1.4 * dt);
    this.luff = approach(this.luff, 0.08, 0.12 * dt);
    this.hookY = Math.min(this.tipY() - 1.5, approach(this.hookY, this.tipY() - 1.5, 1.8 * dt));
    if (this.slew !== 0 || this.boom !== 11 || this.luff !== 0.08) return false;
    this.out = Math.max(0, this.out - dt / 6);
    return this.out <= 0;
  }
  /** Off-hire: put down any load, stow the boom and lift the outriggers before driving away. */
  override packUp(w: World, dt: number): boolean {
    this.loadMat = ''; this.loadUnits = 0; this.slingT = 0; this.slingMat = ''; this.slingUnits = 0; this.lift = { phase: '', t: 0 };
    const done = this.out <= 0 || this.stowStep(w, dt);
    this.syncJ();
    return done;
  }
  runLift(w: World, t: Task, dt: number) {
    const L = this.lift; L.t += dt;
    const mat = t.d.mat as CraneLoadMat;
    const units = this.loadUnits || t.d.units || 1;
    const from = liftPoint(w, t.d.from, mat, units, 'pick'), to = liftPoint(w, t.d.to, mat, units, 'drop');
    if (!from || !to) { this.slingT = 0; this.slingMat = ''; this.slingUnits = 0; w.logistics.liftFailed(t); return; }
    const drop = craneLoadDrop(mat, units, CRANE_HOOK.mobile.eyeY, CRANE_HOOK.mobile.minDrop);
    switch (L.phase) {
      case 'toPick':
        this.slingT = 0; this.slingMat = ''; this.slingUnits = 0;
        this.swivelTo(dt, from.yaw);
        if (this.driveBoom(dt, from.x, from.y + drop + 0.6, from.z, w)) { L.phase = 'rigWait'; L.t = 0; t.state = 'preparing'; }
        break;
      case 'rigWait':
        this.swivelTo(dt, from.yaw);
        this.driveBoom(dt, from.x, from.y + drop + 0.4, from.z, w);
        if (w.logistics.riggerReady(t)) { L.phase = 'rigging'; L.t = 0; this.wait = ''; } else this.wait = 'noRigger';
        break;
      case 'rigging': {
        const aligned = this.swivelTo(dt, from.yaw);
        const atPick = this.driveBoom(dt, from.x, from.y + drop, from.z, w);
        this.slingMat = mat; this.slingUnits = units;
        this.slingT = Math.min(1, L.t / 3.0);
        if (L.t >= 3.2 && atPick && aligned) {
          this.slingT = 1;
          this.loadUnits = w.logistics.pickLoad(t); this.loadMat = mat; this.slingUnits = this.loadUnits;
          L.phase = 'hoist'; L.t = 0; t.state = 'executing'; w.logistics.riggerDone(t);
        }
        break;
      }
      // carry the load over anything built between the two ends
      case 'hoist':
        this.slingT = 1;
        this.swivelTo(dt, to.yaw);
        if (this.driveBoom(dt, from.x, Math.max(Math.max(from.y, to.y) + drop + 2.5, this.topAlong(w, from, to) + drop + 1.5), from.z, w) || L.t > 8) { L.phase = 'toDrop'; L.t = 0; }
        break;
      case 'toDrop':
        this.slingT = 1;
        this.swivelTo(dt, to.yaw);
        if (this.driveBoom(dt, to.x, Math.max(Math.max(from.y, to.y) + drop + 2.5, this.topAlong(w, from, to) + drop + 1.5), to.z, w)) { L.phase = 'lowerDrop'; L.t = 0; }
        break;
      case 'lowerDrop': {
        this.slingT = 1;
        const aligned = this.swivelTo(dt, to.yaw);
        const atDrop = this.driveBoom(dt, to.x, to.y + drop, to.z, w);
        if (atDrop && aligned) {
          this.holdX = to.x; this.holdY = to.y + drop; this.holdZ = to.z; this.holdYaw = to.yaw;
          w.logistics.dropLoad(t, this.loadUnits); this.loadMat = ''; this.loadUnits = 0;
          L.phase = 'release'; L.t = 0; t.state = 'completing';
        }
        break;
      }
      case 'release':
        this.swivelTo(dt, this.holdYaw);
        this.driveBoom(dt, this.holdX, this.holdY, this.holdZ, w);
        this.slingT = Math.max(0, 1 - L.t / 1.7);
        if (L.t >= 1.9) { this.slingT = 0; this.slingMat = ''; this.slingUnits = 0; L.phase = 'clear'; L.t = 0; }
        break;
      case 'clear':
        if (this.driveBoom(dt, this.holdX, this.holdY + 3.5, this.holdZ, w) || L.t > 5) { L.phase = ''; w.tasks.complete(w, t); }
        break;
    }
  }
}
void zoneById;
