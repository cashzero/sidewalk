import { Entity } from '../entity.ts';
import type { World } from '../world.ts';
import type { Task } from '../tasks.ts';
import { Vehicle } from '../vehicle.ts';
import { TOWER_CRANE, PAD_SIZE, zoneById } from '../layout.ts';
import { TC, CAGE, HANDOVER_BOTTOM, LOAD_SLACK, ASM, ASM_ALL, slewHeight, partCode, mobileRated, liftWeight, type CraneType, type PartKind } from '../craneGeometry.ts';
import { liftRefusal, partById, partLiftEnds, runOp, towerCrane, type ClimbRec, type CraneOp, type PartRec, type TieRec } from '../craneWorks.ts';
import { angleDiff, approach, clamp, wrapAngle } from '../../core/math.ts';
import { MATERIALS, type Material, WIND_CRANE_LIMIT, TS } from '../config.ts';
import { BED, CRANE_HOOK, STAGE_SLOTS, UNIT_GEOM, bedUnit, craneLoadDrop, padUnit, stageUnit, topOfLastStack } from '../cargo.ts';
import { craneJibTop, skylineProfile, skylineScope, structTop } from '../skyline.ts';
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

/**
 * Both ends of a lift and the hook drop: pick-up and set-down poses of the load's bottom centre, and the height of the
 * hook origin above that bottom. Material lifts come from src/sim/cargo.ts; crane parts (docs/TOWER_CRANE.md) from the
 * part registry (truck bed, crane pad, or an explicit pose for parts going onto / coming off the crane).
 */
export function liftEnds(w: World, t: Task, units: number, hook: 'tower' | 'mobile') {
  if (t.d.part) {
    const pe = partLiftEnds(w, t);
    return pe ? { from: pe.from, to: pe.to, drop: pe.drop } : null;
  }
  const mat = t.d.mat as CraneLoadMat;
  const from = liftPoint(w, t.d.from, mat, units, 'pick'), to = liftPoint(w, t.d.to, mat, units, 'drop');
  if (!from || !to) return null;
  const h = CRANE_HOOK[hook];
  return { from, to, drop: craneLoadDrop(mat, units, h.eyeY, h.minDrop) };
}

export class TowerCrane extends Entity {
  jib = TC.jib;
  slew = -1.2; trolley = 26; hookY = 30;
  slewV = 0; trolV = 0; hookV = 0;
  lift: LiftState & { v?: number } = { phase: '', t: 0 };
  loadMat: CraneLoadMat | '' = '';
  loadUnits = 0;
  /** Crane part on the hook (docs/TOWER_CRANE.md), drawn from the part code instead of a material. */
  loadPart: PartKind | '' = '';
  loadYaw = 0;
  slingT = 0;
  slingMat: CraneLoadMat | '' = '';
  slingUnits = 0;
  slingPart: PartKind | '' = '';
  /** Length of the part in the slings / on the hook (tie rods are made to measure; 0 = the kind's length). */
  slingLen = 0; loadLen = 0;
  holdX = 0; holdY = 0; holdZ = 0; holdYaw = 0;
  /** Type, top of the foundation (or climbing base frame) the mast stands on, mast sections (the base section counted). */
  ctype: CraneType = 'tied';
  baseY: number = TC.base;
  sections = 10;
  /** Slewing-support height: the top of the mast, rising continuously while the cage is jacked up. */
  slewY = slewHeight(10);
  /** Heading of the jacking side (introduction rails); the jib is locked this way while jacking. */
  jackDir = 0;
  /** Jacking cylinder extension (m) — its foot rests on a mast step, its head carries the cage. */
  cyl = 0;
  /** Section on the introduction trolley: part code (0 none), radius from the mast axis, bottom below the slewing support. */
  insK = 0; insR: number = CAGE.introR; insD: number = HANDOVER_BOTTOM;
  /** Load on the hook drawn in towards its fixing (collar halves, tie rods): offset (m) and its heading. */
  pull = 0; pullYaw = 0;
  /** Shortest trolley radius for the current lift (assembly lifts beside the mast go closer in). */
  rMin: number = TC.trolleyMin;
  /** Ties in place (slab level of the host edge beam, installed parts as TIE bits). */
  ties: TieRec[] = [];
  /** Internal climbing (P3): slab level of the base climbing frame, and installed climbing frames / beams. */
  climbLv = 0;
  climbs: ClimbRec[] = [];
  /** Dismantled and off-site (P4). */
  dismantled = false;
  /** Roof derrick on the host roof slab (P4 internal-climbing dismantling): 0 none, 1 base, 2 full boom; pose & load. */
  rcSt = 0;
  rcSlew = 0;
  rcBoom = 0.65;
  rcHookY = 0;
  rcPart: PartKind | '' = '';
  rcLen = 0;
  /** Erection state (ASM bits): what of the crane stands; 0 before erection begins, ASM_ALL when it works. */
  asm: number = ASM_ALL;
  /** Foundation build stage (0 none, 1 dug, 2 PC, 3 rebar + anchors, 4 poured, 5 cured) and progress within the stage (0..1). */
  foundSt = 5;
  foundP = 1;
  foundCureEnd = 0;
  /** Loose crane parts: on trucks, on the crane pad, on a hook (docs/TOWER_CRANE.md §5). */
  parts: PartRec[] = [];
  nextPart = 1;
  /** The operation under way (jacking, tying, erection, climbing, dismantling), or null. */
  op: CraneOp | null = null;
  /** Why no jacking starts although the structure needs more height ('needTie', 'final'; set by the planner). */
  block = '';
  nextOp = 1;
  constructor() {
    super();
    this.kind = 'towerCrane'; this.name = '塔式起重機 TC-1';
    this.x = TOWER_CRANE.x; this.z = TOWER_CRANE.z; this.rented = true;
    this.halfL = 3; this.halfW = 3;
    this.j = [this.slew, this.trolley, this.hookY, 0, 0, 0, 0, 0, 0, this.slewY, this.sections, 0, this.insR, this.insD, 0, 0, 0, this.asm, this.baseY, 0, this.foundSt, this.foundP, 0, 0.65, 0, 0];
  }
  /** Saves from before the crane could grow: a free-standing crane at its old full height. */
  restoreLegacy() {
    this.ctype = 'free'; this.baseY = TC.base; this.sections = 20; this.slewY = slewHeight(20); this.asm = ASM_ALL;
    this.foundSt = 5; this.foundP = 1; this.foundCureEnd = 0;
    this.ties = []; this.climbLv = 0; this.climbs = []; this.dismantled = false;
    this.rcSt = 0; this.rcSlew = 0; this.rcBoom = 0.65; this.rcHookY = 0; this.rcPart = ''; this.rcLen = 0;
    this.parts = []; this.op = null; this.jackDir = 0; this.cyl = 0; this.insK = 0; this.loadPart = ''; this.slingPart = '';
    delete (this as { height?: number }).height;     // old saves stored a fixed overall height
    this.syncJ(); this.snapshot();
  }
  /** Erected and working (not being erected or taken down past its working state). */
  operational() { return (this.asm & ASM_ALL) === ASM_ALL && !this.removed && !this.dismantled; }
  reach(p: { x: number; z: number }, rMin: number = TC.trolleyMin) { const d = Math.hypot(p.x - this.x, p.z - this.z); return d >= rMin && d <= this.jib - 1; }
  override available(w: World) { return this.operational() && this.taskId === 0 && w.isWorkTime() && w.weather.wind < WIND_CRANE_LIMIT; }
  canTake(w: World, t: Task) {
    if (t.type !== 'lift') return false;
    if (t.d.op) { if (!this.op || this.op.id !== t.d.op) return false; }
    else if (!liftLandingsOpen(w, t)) return false;
    const ends = liftEnds(w, t, t.d.units || 1, 'tower');
    if (!ends) return false;
    const rMin = t.d.op ? TC.trolleyAsm : TC.trolleyMin;
    if (!this.reach(ends.from, rMin) || !this.reach(ends.to, rMin)) return false;
    return !liftRefusal(w, this, t, ends);
  }
  onAssign(w: World, t: Task) {
    this.lift = { phase: 'toPick', t: 0 }; this.slingT = 0; this.slingMat = ''; this.slingUnits = 0; this.slingPart = '';
    t.state = 'travelling'; w.logistics.onLiftAssigned(t);
  }
  hookWorld() { return { x: this.x + Math.sin(this.slew) * this.trolley, y: this.hookY, z: this.z + Math.cos(this.slew) * this.trolley }; }

  /** Drive joints toward a hook target. Returns true when within tolerance. */
  clearY = 10;
  private swivelTo(dt: number, yaw: number): boolean {
    const e = angleDiff(this.loadYaw, yaw);
    this.loadYaw = wrapAngle(this.loadYaw + clamp(e, -SWIVEL_V * dt, SWIVEL_V * dt));
    return Math.abs(angleDiff(this.loadYaw, yaw)) < 0.015;
  }
  drive(dt: number, tx: number, ty: number, tz: number, hoistFirst: boolean): boolean {
    const dx = tx - this.x, dz = tz - this.z;
    const tSlew = Math.atan2(dx, dz);
    let tR = clamp(Math.hypot(dx, dz), this.rMin, this.jib - 1);
    const eS = angleDiff(this.slew, tSlew);
    const eY = Math.min(ty, this.slewY - TC.hookTop) - this.hookY;
    const canTravel = !hoistFirst || this.hookY > Math.min(ty, this.clearY) - 1.0 || eY < 0;
    // the hoist rope must never sweep into the introduction rails under the jib on the jacking side (mast-local
    // |x| = railX, out to beamEnd): close in, slew towards or across them only once the trolley is out past their end
    let slewOk = canTravel;
    if (this.ctype !== 'climb' && (this.asm & ASM.cage) && Math.abs(eS) > 0.02) {
      const off = angleDiff(this.jackDir, this.slew), lx = this.trolley * Math.sin(off), lz = this.trolley * Math.cos(off);
      // look ahead by the stopping distance of the slew
      const ahead = (this.slewV * this.slewV) / (2 * 0.16) + 0.03;
      const lx2 = this.trolley * Math.sin(off + Math.sign(eS) * ahead);
      const inside = lz > -0.5 && lz < CAGE.beamEnd + 0.4;
      const between = Math.abs(lx) < CAGE.railX;
      if (inside && (between || (Math.abs(lx2) < CAGE.railX + 0.25 && Math.abs(lx2) < Math.abs(lx)))) {
        slewOk = false;
        tR = Math.max(tR, CAGE.beamEnd + 0.8);
      }
    }
    const eR = tR - this.trolley;
    // velocity profiles with acceleration limits
    const prof = (e: number, vmax: number, a: number) => Math.sign(e) * Math.min(vmax, Math.sqrt(2 * a * 0.8 * Math.abs(e)));
    const vS = slewOk ? prof(eS, 0.4, 0.16) : 0;
    this.slewV = approach(this.slewV, vS, 0.16 * dt);
    if (!slewOk && Math.abs(this.slewV) < 0.002) this.slewV = 0;
    const vR = canTravel ? prof(eR, 3.0, 1.3) : 0;
    this.trolV = approach(this.trolV, vR, 1.3 * dt);
    const vY = prof(eY, 4.8, 2.4);
    this.hookV = approach(this.hookV, vY, 2.4 * dt);
    this.slew = wrapAngle(this.slew + this.slewV * dt);
    this.trolley = Math.max(this.rMin - 0.05, this.trolley + this.trolV * dt);
    this.hookY = Math.min(this.slewY - TC.hookTop, this.hookY + this.hookV * dt);
    return Math.abs(eS) < 0.008 && Math.abs(eR) < 0.10 && Math.abs(eY) < 0.08;
  }
  /** Travel height for the hook: clear of the structure, never above the top of its travel under the jib. */
  safeY(w: World) {
    const top = this.slewY - TC.hookTop;
    this.clearY = Math.min(top - 1, Math.max(8, w.maxStructureY() + 2.5));
    return Math.min(top, Math.max(14, w.maxStructureY() + 6.5));
  }

  override update(w: World, dt: number) {
    const t = this.taskId ? w.tasks.get(this.taskId) : undefined;
    const drove = this.op ? runOp(w, this, dt) : false;
    if (!this.operational()) {
      // being erected or taken down: no lifts; the hook stays where the erection / dismantling left it
      this.wait = '';
      this.setState(this.op ? 'craneOp' : 'idle');
    } else if (!t) {
      // idle: park hook high, slow drift to rest (held by its own operation: stays parked in balance)
      if (this.op?.hold && !drove) { this.slewV = 0; this.trolV = 0; this.hookV = 0; }
      else if (!drove) {
        this.slingT = 0; this.slingMat = ''; this.slingUnits = 0; this.slingPart = '';
        this.rMin = TC.trolleyMin;
        this.drive(dt, this.x + Math.sin(this.slew) * this.trolley, this.safeY(w), this.z + Math.cos(this.slew) * this.trolley, false);
      }
      this.wait = w.weather.wind >= WIND_CRANE_LIMIT ? 'weather' : '';
      this.setState(this.wait ? 'windHold' : this.op?.hold ? 'craneOp' : 'idle');
    } else {
      this.runLift(w, t, dt);
      this.hoursWorked += dt / 60 / TS;
    }
    // the crane's own works waiting (parts on the way, the crew, a break, wind): the crane waits with them
    if (this.op && !this.taskId) {
      const ow = this.op.wait;
      if (ow === 'parts' || ow === 'crew' || ow === 'break') this.wait = ow === 'parts' ? 'craneParts' : ow === 'crew' ? 'craneCrew' : 'craneBreak';
      else if (ow === 'weather' || ow === 'curing' || ow === 'erectMc' || ow === 'noCrew') this.wait = ow;
    }
    this.syncJ();
  }
  syncJ() {
    this.j[0] = this.slew; this.j[1] = this.trolley; this.j[2] = this.hookY;
    this.j[3] = this.loadPart ? partCode(this.loadPart) : MAT_CODE(this.loadMat); this.j[4] = this.loadPart ? 1 : this.loadUnits;
    this.j[5] = this.loadYaw; this.j[6] = this.slingT;
    this.j[7] = this.slingPart ? partCode(this.slingPart) : MAT_CODE(this.slingMat); this.j[8] = this.slingPart ? 1 : this.slingUnits;
    this.j[9] = this.slewY; this.j[10] = this.sections; this.j[11] = this.cyl;
    this.j[12] = this.insR; this.j[13] = this.insD; this.j[14] = this.insK;
    this.j[15] = this.pull; this.j[16] = this.pullYaw; this.j[17] = this.asm; this.j[18] = this.baseY;
    this.j[19] = this.loadPart ? this.loadLen : this.slingLen;
    this.j[20] = this.foundSt; this.j[21] = this.foundP;
    this.j[22] = this.rcSlew; this.j[23] = this.rcBoom; this.j[24] = this.rcHookY; this.j[25] = this.rcSt;
  }
  private clearSling() { this.slingT = 0; this.slingMat = ''; this.slingUnits = 0; this.slingPart = ''; this.slingLen = 0; }
  runLift(w: World, t: Task, dt: number) {
    const L = this.lift; L.t += dt;
    const mat = (t.d.mat || '') as CraneLoadMat;
    const part = t.d.part ? (partById(this, t.d.part)?.k ?? t.d.pk ?? '') : '';
    const units = this.loadUnits || t.d.units || 1;
    const ends = liftEnds(w, t, units, 'tower');
    if (!ends) { this.clearSling(); this.loadPart = ''; w.logistics.liftFailed(t); return; }
    const { from, to, drop } = ends;
    const safe = this.safeY(w);
    this.rMin = t.d.op ? TC.trolleyAsm : TC.trolleyMin;
    const via = t.d.via as { x: number; y: number; z: number } | undefined;
    this.setState(L.phase === 'held' ? 'craneOp' : L.phase);
    switch (L.phase) {
      case 'toPick':
        this.clearSling();
        this.swivelTo(dt, from.yaw);
        if (this.drive(dt, from.x, Math.max(safe, Math.min(from.y + drop + 2.5, this.slewY - TC.hookTop)), from.z, true)) { L.phase = 'lowerPick'; L.t = 0; }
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
        if (part) { this.slingPart = part; this.slingLen = partById(this, t.d.part)?.len ?? 0; } else { this.slingMat = mat; this.slingUnits = units; }
        this.slingT = Math.min(1, L.t / 2.6);
        if (L.t >= 2.8 && atPick && aligned) {
          this.slingT = 1;
          this.holdX = from.x; this.holdY = from.y + drop; this.holdZ = from.z; this.holdYaw = from.yaw;
          const got = w.logistics.pickLoad(t);
          if (part) { this.loadPart = part; this.loadLen = this.slingLen; }
          else { this.loadMat = mat; this.loadUnits = got; this.slingUnits = got; }
          L.phase = 'hoist'; L.t = 0; t.state = 'executing';
          w.logistics.riggerDone(t);
        }
        break;
      }
      case 'hoist': {
        this.slingT = 1;
        // Hold pick-up heading while hoisting clear of adjacent stacks / structure; align to to.yaw only at travel height.
        this.swivelTo(dt, this.holdYaw);
        const hoistY = Math.max(safe, Math.min(Math.max(this.holdY, to.y + drop) + 3.5, this.slewY - TC.hookTop));
        if (this.drive(dt, this.holdX, hoistY, this.holdZ, false) || this.hookY > hoistY - 0.5) { L.phase = via ? 'toVia' : 'toDrop'; L.t = 0; }
        break;
      }
      case 'toVia': {
        this.slingT = 1;
        const aligned = this.swivelTo(dt, to.yaw);
        if (this.drive(dt, via!.x, Math.max(safe, via!.y), via!.z, true) && aligned) { L.phase = 'downVia'; L.t = 0; }
        break;
      }
      case 'downVia':
        this.slingT = 1;
        this.swivelTo(dt, to.yaw);
        if (this.drive(dt, via!.x, via!.y, via!.z, false)) { L.phase = 'acrossVia'; L.t = 0; }
        break;
      case 'acrossVia':
        this.slingT = 1;
        this.swivelTo(dt, to.yaw);
        if (this.drive(dt, to.x, via!.y, to.z, false)) { L.phase = 'lowerDrop'; L.t = 0; }
        break;
      case 'toDrop': {
        this.slingT = 1;
        const aligned = this.swivelTo(dt, to.yaw);
        const approachY = Math.max(safe, Math.min(to.y + drop + 3.5, this.slewY - TC.hookTop));
        if (this.drive(dt, to.x, approachY, to.z, true) && aligned) { L.phase = 'lowerDrop'; L.t = 0; }
        break;
      }
      case 'lowerDrop': {
        this.slingT = 1;
        const aligned = this.swivelTo(dt, to.yaw);
        const atDrop = this.drive(dt, to.x, to.y + drop, to.z, false);
        if (atDrop && aligned) {
          // Hand off at exact aligned landing pose (0 m / 0° jump), then unwrap slings during release
          this.holdX = to.x; this.holdY = to.y + drop; this.holdZ = to.z; this.holdYaw = to.yaw;
          if (t.d.hold) { L.phase = 'held'; L.t = 0; t.state = 'completing'; break; }
          w.logistics.dropLoad(t, this.loadUnits);
          this.loadMat = ''; this.loadUnits = 0; this.loadPart = '';
          L.phase = 'release'; L.t = 0; t.state = 'completing';
        }
        break;
      }
      case 'held':
        // an assembly lift: the crane holds the part in place while the crew takes it over (introduction trolley,
        // collar halves and rods drawn in and pinned); the operation lets go by setting t.d.rel
        this.swivelTo(dt, this.holdYaw);
        this.drive(dt, this.holdX, this.holdY, this.holdZ, false);
        if (t.d.rel) {
          w.logistics.dropLoad(t, 1);
          this.loadMat = ''; this.loadUnits = 0; this.loadPart = '';
          L.phase = 'release'; L.t = 0;
        }
        break;
      case 'release':
        this.swivelTo(dt, this.holdYaw);
        this.drive(dt, this.holdX, this.holdY, this.holdZ, false);
        this.slingT = Math.max(0, 1 - L.t / 1.5);
        if (L.t >= 1.7) {
          this.clearSling(); this.pull = 0;
          L.phase = 'clear'; L.t = 0;
        }
        break;
      case 'clear': {
        // assembly lifts may first draw the hook out (radially, at its height) away from what it just placed
        if (t.d.clearR && !L.v) {
          const a = Math.atan2(this.holdX - this.x, this.holdZ - this.z);
          if (this.drive(dt, this.x + Math.sin(a) * t.d.clearR, this.holdY, this.z + Math.cos(a) * t.d.clearR, false)) { L.v = 1; L.t = 0; }
          break;
        }
        const cx = t.d.clearR ? this.hookWorld().x : this.holdX, cz = t.d.clearR ? this.hookWorld().z : this.holdZ;
        if (this.drive(dt, cx, Math.min(this.holdY + 3.5, this.slewY - TC.hookTop), cz, false) || L.t > 3) { L.phase = ''; w.tasks.complete(w, t); this.setState('idle'); }
        break;
      }
    }
  }
}

/** Available mobile-crane stands across the site, in priority order for tie-breaking. */
export const MC_STANDS = ['mcCrane', 'mcYard', 'mcB'] as const;

/** Telescopic mobile crane (truck-mounted). */
export class MobileCrane extends Vehicle {
  out = 0; slew = 0; luff = 0.15; boom = 11; hookY = 3;
  slewV = 0; boomV = 0; luffV = 0; hookV = 0;
  lift: LiftState = { phase: '', t: 0 };
  loadMat: CraneLoadMat | '' = ''; loadUnits = 0;
  /** Crane part on the hook (docs/TOWER_CRANE.md §5.1 erection / part unloads). */
  loadPart: PartKind | '' = '';
  loadYaw = 0; slingT = 0; slingMat: CraneLoadMat | '' = ''; slingUnits = 0;
  slingPart: PartKind | '' = '';
  loadLen = 0; slingLen = 0;
  holdX = 0; holdY = 0; holdZ = 0; holdYaw = 0;
  home = 'mcCrane';
  /** Tower-crane operation id when hired specifically for erection / dismantling (0 = general sandbox rental). */
  erectFor = 0;
  idleFor = 0;
  reachMax = 30;
  constructor() {
    super(); this.zoneLocks = false;
    this.kind = 'mobileCrane'; this.halfL = 6; this.halfW = 1.3; this.maxV = 5; this.turnR = 9; this.wheelR = 0.6; this.wheelBase = 7;
    this.j = [0, 0, 0, 0, 0.15, 11, 3, 0, 0, 0, 0, 0, 0, 0];
  }
  /** Its manoeuvres are planned at its own turning radius (src/sim/posePlan.ts). */
  override poseR(): number { return this.turnR; }
  private swivelTo(dt: number, yaw: number): boolean {
    const e = angleDiff(this.loadYaw, yaw);
    this.loadYaw = wrapAngle(this.loadYaw + clamp(e, -SWIVEL_V * dt, SWIVEL_V * dt));
    return Math.abs(angleDiff(this.loadYaw, yaw)) < 0.015;
  }
  pivot3() { return { x: this.x - Math.sin(this.yaw) * 2.2, y: this.y + 2.6, z: this.z - Math.cos(this.yaw) * 2.2 }; }
  private standPivot(w: World, zone: string) {
    const p = zoneById.get(zone)?.pose;
    if (!p) return null;
    return { x: p.x - Math.sin(p.yaw) * 2.2, y: w.groundY(p.x, p.z) + 2.6, z: p.z - Math.cos(p.yaw) * 2.2 };
  }
  private standFree(w: World, zone: string): boolean {
    const l = w.locks.m['stand:' + zone];
    return !l || l.holders.length === 0 || l.holders.includes(this.id);
  }
  /** Pending lift tasks reachable from stand `zone` (used for automatic stand selection, D4). */
  private standScore(w: World, zone: string): number {
    const c = this.standPivot(w, zone);
    if (!c) return 0;
    let n = 0;
    for (const t of w.tasks.list()) {
      if (t.type !== 'lift' || t.state !== 'pending' || !t.kinds.includes('mobileCrane')) continue;
      if (t.fixed && t.fixed !== this.id) continue;
      if (!t.d.op && !liftLandingsOpen(w, t)) continue;
      const ends = liftEnds(w, t, t.d.units || 1, 'mobile');
      if (!ends) continue;
      const rA = Math.hypot(ends.from.x - c.x, ends.from.z - c.z), rB = Math.hypot(ends.to.x - c.x, ends.to.z - c.z);
      if (rA < 3.5 || rA > this.reachMax || rB < 3.5 || rB > this.reachMax) continue;
      n++;
    }
    return n;
  }
  /** Pick the best stand: explicit assignment, erection stand, or the free stand with the most pending reachable lifts. */
  homeZone(w?: World): string {
    if (this.erectFor) return 'mcCrane';
    if (this.assignZone === 'B') return 'mcB';
    if (this.assignZone && zoneById.has(this.assignZone)) return this.assignZone;
    if (!w) return this.home || 'mcCrane';
    const tc = towerCrane(w);
    const tcDown = !tc || !tc.operational();
    const order: readonly string[] = tcDown ? ['mcCrane', 'mcYard', 'mcB'] : ['mcYard', 'mcCrane', 'mcB'];
    // when idle or newly arrived, pick the free stand with the most reachable pending lifts
    if (this.state === 'idle') {
      let best = '', bestScore = -1;
      for (const z of order) {
        if (!this.standFree(w, z)) continue;
        const sc = this.standScore(w, z);
        if (sc > bestScore) { bestScore = sc; best = z; }
      }
      if (best) this.home = best;
      return this.home || order[0];
    }
    // once set up and idle for a while with nothing reachable here, relocate if another free stand has pending work
    if (this.state === 'ready' && !this.taskId && this.idleFor > 45 && this.standScore(w, this.zoneId) === 0) {
      let best = '', bestScore = tcDown ? 0 : 1;
      for (const z of order) {
        if (z === this.zoneId || !this.standFree(w, z)) continue;
        const sc = this.standScore(w, z);
        if (sc > bestScore) { bestScore = sc; best = z; }
      }
      if (best) this.home = best;
    }
    return this.home || this.zoneId || order[0];
  }
  override available(w: World) { return this.active && this.taskId === 0 && this.state === 'ready' && w.isWorkTime() && w.weather.wind < WIND_CRANE_LIMIT; }
  reach(p: { x: number; z: number }) { const c = this.pivot3(); const d = Math.hypot(p.x - c.x, p.z - c.z); return d >= 3.5 && d <= this.reachMax; }
  canTake(w: World, t: Task) {
    if (t.type !== 'lift') return false;
    if (t.d.part && !t.kinds.includes('mobileCrane')) return false;
    if (t.d.op) { if (t.fixed && t.fixed !== this.id) return false; }
    else if (!liftLandingsOpen(w, t)) return false;
    const ends = liftEnds(w, t, t.d.units || 1, 'mobile');
    if (!ends || !this.reach(ends.from) || !this.reach(ends.to)) return false;
    const tc = t.d.part ? towerCrane(w) : undefined;
    const partKind = t.d.part ? (tc ? partById(tc, t.d.part)?.k : undefined) ?? (t.d.pk as PartKind | undefined) : undefined;
    const c = this.pivot3();
    const maxR = Math.max(Math.hypot(ends.from.x - c.x, ends.from.z - c.z), Math.hypot(ends.to.x - c.x, ends.to.z - c.z));
    if (liftWeight(t.d.mat, t.d.units || 1, partKind) > mobileRated(maxR) * LOAD_SLACK.factor) return false;
    // the boom must pass over whatever stands between the crane and each end
    const ok = (p: { x: number; y: number; z: number }) => {
      const r = Math.hypot(p.x - c.x, p.z - c.z);
      const minTip = t.d.part ? p.y + ends.drop + 3.8 : p.y + 6;
      const tip = Math.max(minTip, c.y + 6, this.clearTip(w, Math.atan2(p.x - c.x, p.z - c.z), r));
      return Math.hypot(r, tip - c.y) + 0.5 <= MC_BOOM_MAX;
    };
    return ok(ends.from) && ok(ends.to);
  }
  onAssign(w: World, t: Task) { this.lift = { phase: 'toPick', t: 0 }; this.clearSling(); t.state = 'travelling'; w.logistics.onLiftAssigned(t); }
  private clearSling() { this.slingT = 0; this.slingMat = ''; this.slingUnits = 0; this.slingPart = ''; this.slingLen = 0; }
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
    const sx = Math.sin(heading), sz = Math.cos(heading);
    let need = -Infinity;
    for (let k = 0; k < prof.length; k++) {
      const s = 1.5 + k * 0.5;
      const jt = craneJibTop(w, c.x + sx * s, c.z + sz * s);
      const h = Math.max(prof[k], jt);
      const rise = h + (jt > prof[k] ? 1.5 : 1.0) - c.y;
      if (rise > 0) need = Math.max(need, c.y + (rise * r) / s);
    }
    return need;
  }
  /** Highest reachable hook elevation above ground point `p` within `MC_BOOM_MAX`. */
  private maxHookY(p: { x: number; z: number }): number {
    const c = this.pivot3();
    const r = Math.max(3.5, Math.hypot(p.x - c.x, p.z - c.z));
    const maxTip = c.y + Math.sqrt(Math.max(0, (MC_BOOM_MAX - 0.5) ** 2 - r * r));
    return maxTip - 1.7;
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
    let eS = angleDiff(this.slew, tS);
    let holdSlew = false;
    let holdHook = false;
    let minHy = -Infinity;
    if (w) skylineScope(() => {
      // clearance at the destination and along the slewing arc: raise the boom (and hook) first, then slew over
      tipH = Math.max(tipH, this.clearTip(w, this.yaw + tS, r) - c.y);
      const h0 = this.hookWorld();
      let arcHook = structTop(w, h0.x, h0.z);
      if (Math.abs(eS) > 0.02) {
        const r0 = Math.cos(this.luff) * this.boom;
        const evalArc = (sweep: number, useR0: boolean) => {
          let arc = -Infinity, hookMax = arcHook;
          const steps = Math.max(8, Math.ceil(Math.abs(sweep) * Math.max(r0, r) / 1.5));
          for (let k = 1; k <= steps; k++) {
            const f = k / (steps + 1);
            const ang = this.yaw + this.slew + sweep * f, rk = r0 + (r - r0) * f;
            arc = Math.max(arc, this.clearTip(w, ang, rk), useR0 ? this.clearTip(w, ang, r0) : -Infinity);
            // check both current radius r0 (boom retracts slower than slew) and interpolated radius rk
            hookMax = Math.max(
              hookMax,
              structTop(w, c.x + Math.sin(ang) * rk, c.z + Math.cos(ang) * rk),
              useR0 ? structTop(w, c.x + Math.sin(ang) * r0, c.z + Math.cos(ang) * r0) : -Infinity,
            );
          }
          return { arc, hookMax };
        };
        let best = evalArc(eS, true);
        // when a slew would cross a tall building or locked crane jib, slew the other way around open space
        if (Math.abs(eS) > 0.8 && (best.arc > c.y + 14 || best.hookMax > c.y + 14)) {
          const altSweep = eS - Math.sign(eS) * Math.PI * 2;
          const curRk = evalArc(eS, false), altRk = evalArc(altSweep, false);
          if (altRk.hookMax + 5 < curRk.hookMax || (altRk.hookMax <= curRk.hookMax + 5 && altRk.arc + 3 < curRk.arc)) {
            eS = altSweep; best = evalArc(altSweep, true);
          }
        }
        arcHook = best.hookMax;
        tipH = Math.max(tipH, best.arc - c.y, arcHook > -1e6 ? arcHook + 3.0 - c.y : -Infinity);
        holdSlew = this.tipY() < best.arc - 0.05;
        if (arcHook > -1e6 && this.hookY < arcHook + 1.2) holdHook = true;
      }
      const overTarget = Math.abs(eS) <= 0.02 && Math.hypot(h0.x - tx, h0.z - tz) < 0.5;
      if (arcHook > -1e6) minHy = arcHook + (overTarget ? 0.2 : Math.abs(eS) > 0.02 ? 1.5 : 1.0);
    });
    const r0 = Math.cos(this.luff) * this.boom;
    const rEff = holdSlew ? Math.min(r0, r) : r;
    const len = clamp(Math.hypot(rEff, tipH) + 0.5, 11, MC_BOOM_MAX);
    const tL = Math.acos(clamp(rEff / len, 0.05, 0.99));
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
  /** Stand `zone`'s lock (`stand:<zone>`, one crane to it), any other stand's handed back once it has it. */
  private takeStand(w: World, zone: string): boolean {
    const key = 'stand:' + zone;
    if (!w.locks.acquire(key, this.id)) return false;
    if (!this.held.includes(key)) this.held.push(key);
    for (const h of [...this.held]) if (h.startsWith('stand:') && h !== key) this.releaseLock(w, h);
    return true;
  }
  override update(w: World, dt: number) {
    this.stateT += dt;
    const home = this.homeZone(w);
    // (set up on a stand — the one standing there at the start: it holds that stand)
    if ((this.state === 'setup' || this.state === 'ready') && this.zoneId && !this.held.includes('stand:' + this.zoneId)) this.takeStand(w, this.zoneId);
    switch (this.state) {
      case 'idle': case 'travel':
        if (this.state === 'idle') {
          if (this.zoneId === home && this.arrived) { this.setState('setup'); break; }
          // one crane to a stand (docs/TRAFFIC.md T25): its stand taken before it sets off; another crane on it or on
          // its way there, it waits where it is, packed up — at the map edge, newly hired; on the stand it stands on
          // (not on the road). Taken before planning: a plan drops its queue places (Locks.dequeueAll)
          if (!this.takeStand(w, home)) { this.wait = 'standTaken'; break; }
          // (worked out over several steps if it is a hard one: it waits packed up meanwhile, Vehicle.planPaced)
          const ok = this.planPaced(w, { zone: home });
          if (ok === null) break;
          if (!ok) { this.wait = 'route'; break; }
          this.setState('travel');
        }
        if (this.drive(w, dt)) this.setState('setup');
        break;
      case 'setup':
        this.out = Math.min(1, this.out + dt / 7);
        if (this.out >= 1) {
          // hold the hook where it is (at least 6 m up): a target relative to the tip (tipY() - 3) asked for a tip
          // 0.8 m above the current one every step, so the boom kept growing while it set up
          const h = this.hookWorld();
          this.driveBoom(dt, h.x, Math.max(this.hookY, 6), h.z, w);
          if (this.stateT > 10) this.setState('ready');
        }
        break;
      case 'ready': {
        if (this.homeZone(w) !== this.zoneId && !this.taskId) { this.setState('stow'); break; }
        const t = this.taskId ? w.tasks.get(this.taskId) : undefined;
        if (t) { this.idleFor = 0; this.runLift(w, t, dt); }
        else {
          // between lifts hold the hook where it is; after a while park the boom forward over the carrier,
          // clear of the structure that keeps growing next to it
          this.idleFor += dt;
          const h = this.hookWorld(), c = this.pivot3();
          if (this.idleFor > (this.erectFor ? 0.5 : 20)) this.driveBoom(dt, c.x + Math.sin(this.yaw) * 9, this.y + 3, c.z + Math.cos(this.yaw) * 9, w);
          else this.driveBoom(dt, h.x, Math.max(this.hookY, 6), h.z, w);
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
    this.j[7] = this.loadPart ? partCode(this.loadPart) : MAT_CODE(this.loadMat); this.j[8] = this.loadPart ? 1 : this.loadUnits;
    this.j[9] = this.loadYaw; this.j[10] = this.slingT;
    this.j[11] = this.slingPart ? partCode(this.slingPart) : MAT_CODE(this.slingMat); this.j[12] = this.slingPart ? 1 : this.slingUnits;
    this.j[13] = this.loadPart ? this.loadLen : this.slingLen;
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
    this.loadMat = ''; this.loadUnits = 0; this.loadPart = ''; this.loadLen = 0; this.clearSling(); this.lift = { phase: '', t: 0 };
    const done = this.out <= 0 || this.stowStep(w, dt);
    this.syncJ();
    return done;
  }
  runLift(w: World, t: Task, dt: number) {
    const L = this.lift; L.t += dt;
    const mat = (t.d.mat || '') as CraneLoadMat;
    const tc = t.d.part ? towerCrane(w) : undefined;
    const part = (t.d.part ? ((tc ? partById(tc, t.d.part)?.k : undefined) ?? t.d.pk ?? '') : '') as PartKind | '';
    const units = this.loadUnits || t.d.units || 1;
    const ends = liftEnds(w, t, units, 'mobile');
    if (!ends) { this.clearSling(); this.loadPart = ''; this.loadLen = 0; w.logistics.liftFailed(t); return; }
    const { from, to, drop } = ends;
    switch (L.phase) {
      case 'toPick':
        this.clearSling();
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
        if (part) { this.slingPart = part; this.slingLen = (tc ? partById(tc, t.d.part)?.len : 0) ?? 0; }
        else { this.slingMat = mat; this.slingUnits = units; }
        this.slingT = Math.min(1, L.t / 3.0);
        if (L.t >= 3.2 && atPick && aligned) {
          this.slingT = 1;
          this.holdX = from.x; this.holdY = from.y + drop; this.holdZ = from.z; this.holdYaw = from.yaw;
          const got = w.logistics.pickLoad(t);
          if (part) { this.loadPart = part; this.loadLen = this.slingLen; }
          else { this.loadUnits = got; this.loadMat = mat; this.slingUnits = got; }
          L.phase = 'hoist'; L.t = 0; t.state = 'executing'; w.logistics.riggerDone(t);
        }
        break;
      }
      // carry the load over anything built between the two ends
      case 'hoist': {
        this.slingT = 1;
        // Hold pick-up heading while hoisting clear of adjacent stacks / structure; align to to.yaw only at travel height.
        this.swivelTo(dt, this.holdYaw);
        const pick = { x: this.holdX, z: this.holdZ };
        const baseY = Math.max(Math.max(this.holdY, to.y + drop) + 2.0, this.topAlong(w, pick, to) + drop + 1.5);
        const wantY = Math.max(Math.max(this.holdY, to.y + drop) + 3.2, this.topAlong(w, pick, to) + drop + 1.5);
        const hoistY = Math.max(baseY, Math.min(wantY, this.maxHookY(pick)));
        if (this.driveBoom(dt, this.holdX, hoistY, this.holdZ, w) || L.t > 8) { L.phase = 'toDrop'; L.t = 0; }
        break;
      }
      case 'toDrop': {
        this.slingT = 1;
        const aligned = this.swivelTo(dt, to.yaw);
        const pick = { x: this.holdX, z: this.holdZ };
        const baseY = Math.max(Math.max(this.holdY, to.y + drop) + 2.0, this.topAlong(w, pick, to) + drop + 1.5);
        const wantY = Math.max(Math.max(this.holdY, to.y + drop) + 3.2, this.topAlong(w, pick, to) + drop + 1.5);
        const approachY = Math.max(baseY, Math.min(wantY, this.maxHookY(to)));
        if (this.driveBoom(dt, to.x, approachY, to.z, w) && aligned) { L.phase = 'lowerDrop'; L.t = 0; }
        break;
      }
      case 'lowerDrop': {
        this.slingT = 1;
        const aligned = this.swivelTo(dt, to.yaw);
        const atDrop = this.driveBoom(dt, to.x, to.y + drop, to.z, w);
        if (atDrop && aligned) {
          this.holdX = to.x; this.holdY = to.y + drop; this.holdZ = to.z; this.holdYaw = to.yaw;
          if (t.d.hold) { L.phase = 'held'; L.t = 0; t.state = 'completing'; break; }
          w.logistics.dropLoad(t, this.loadUnits); this.loadMat = ''; this.loadUnits = 0; this.loadPart = ''; this.loadLen = 0;
          L.phase = 'release'; L.t = 0; t.state = 'completing';
        }
        break;
      }
      case 'held':
        this.swivelTo(dt, this.holdYaw);
        this.driveBoom(dt, this.holdX, this.holdY, this.holdZ, w);
        if (t.d.rel) {
          w.logistics.dropLoad(t, 1);
          this.loadMat = ''; this.loadUnits = 0; this.loadPart = ''; this.loadLen = 0;
          L.phase = 'release'; L.t = 0;
        }
        break;
      case 'release':
        this.swivelTo(dt, this.holdYaw);
        this.driveBoom(dt, this.holdX, this.holdY, this.holdZ, w);
        this.slingT = Math.max(0, 1 - L.t / 1.7);
        if (L.t >= 1.9) { this.clearSling(); L.phase = 'clear'; L.t = 0; }
        break;
      case 'clear':
        if (this.driveBoom(dt, this.holdX, this.holdY + 3.5, this.holdZ, w) || L.t > 5) { L.phase = ''; w.tasks.complete(w, t); }
        break;
    }
  }
}
void zoneById;
