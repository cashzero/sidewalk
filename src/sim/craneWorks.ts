// Tower-crane works (docs/TOWER_CRANE.md §5, §6): the operations that change the crane itself — jacking sections in,
// tying the mast to the building, erection by a mobile crane, climbing inside the building, dismantling. An operation
// is a list of plain steps on the crane (TowerCrane.op) advanced every simulation step; the crane's own parts travel as
// registered cargo (TowerCrane.parts): trucked in, lifted off onto the crane pad, hoisted into place, bolted on by an
// erection crew that climbs the mast. All of it is plain JSON on the world, saved and restored with it.
import type { World } from './world.ts';
import type { Task } from './tasks.ts';
import type { MobileCrane, TowerCrane } from './agents/cranes.ts';
import type { Building, WP } from './building.ts';
import { Worker } from './agents/worker.ts';
import { Flatbed } from './agents/trucks.ts';
import type { Hoist } from './agents/hoist.ts';
import { HOIST, hoistSectionsFor } from './hoistGeometry.ts';
import { BED } from './cargo.ts';
import { bRect, zoneById } from './layout.ts';
import { CRANE_FEE, CURE_RAFT, LOT, LUNCH_START_MIN, WORK_END_MIN, WIND_JACK_LIMIT, type Trade } from './config.ts';
import { SURF } from './terrain.ts';
import {
  TC, CAGE, CLIMB, CLIMB_BIT, CLIMB_DONE, OPENING, HUNG_BOTTOM, HANDOVER_BOTTOM, JACK_V, LADDER, LADDER_V, COLLAR, PART, BED_CAP, CRANE_PAD, PAD_DUNNAGE,
  type PartKind, type P3, rot, unrot, slewHeight, sectionsFor, tieGeom, partDrop, padSlot, bedPartSlot, isUpright,
  liftWeight, towerRated, LOAD_SLACK, partCode, TIE, TIE_DONE, ASM, ASM_ALL,
} from './craneGeometry.ts';
import { buildingNeed, climbLevels, finalNeed, floorNeed, maxClimbBaseLv, padRect } from './craneSite.ts';
import { angleDiff, approach, wrapAngle } from '../core/math.ts';

// ------------------------------------------------------------------ state types
/** Where a loose part is: on order, on a truck, on the crane pad, on a hook, on the introduction trolley, held in the air. */
export type PartSt = 'order' | 'truck' | 'pad' | 'hook' | 'hung' | 'air';
export interface PartRec {
  id: number; k: PartKind; st: PartSt;
  /** World pose of the part's bottom centre (pad, air) and the heading of its length axis. */
  x: number; y: number; z: number; yaw: number;
  /** Truck carrying it, its slot on the bed; its slot on the crane pad. */
  truck: number; bed: number; slot: number;
  /** Operation it belongs to; tie rods: index in the tie; length (tie rods are made to measure, others PART len). */
  op: number; ix: number; len: number;
}
/** A part on a truck bed: its id, kind, bed slot and length (for drawing the load). */
export interface BedPart { id: number; k: PartKind; bed: number; len: number }
/** A tie: slab level of the host's edge beam, installed parts (TIE bits). */
export interface TieRec { lv: number; st: number }
/** One internal-climbing support level: slab level, installed parts (CLIMB_BIT bits). */
export interface ClimbRec { lv: number; st: number }
export { TIE, TIE_DONE, CLIMB_BIT, CLIMB_DONE };

export type OpKind = 'jack' | 'tie' | 'erect' | 'climb' | 'lower' | 'untie' | 'dismantle' | 'hoist';
export const OP_LABEL: Record<OpKind, string> = {
  jack: '頂升加節', tie: '安裝附著', erect: '塔吊組立', climb: '塔吊爬升',
  lower: '降節拆除', untie: '拆除附著', dismantle: '塔吊拆除', hoist: '施工電梯加節',
};
/** One step of an operation (plain JSON; steps keep their own progress fields). */
export type OpStep = { k: string } & Record<string, any>;
export interface CraneOp {
  id: number; kind: OpKind; steps: OpStep[]; i: number;
  /** Time in the current step (sim s) and its sub-phase. */
  t: number; ph: number;
  /** Holding the crane: no other lifts while set. */
  hold: boolean;
  /** Sections this jacking adds and how many are in; tie level. */
  n: number; done: number; lv: number;
  /** Erection crew (worker ids; index = role: 0 A on the cage / in the mast, 1 B, 2 G rigger on the ground). */
  crew: number[];
  /** Current lift task of the operation. */
  lift: number;
  /** Part delivery time (game minutes), started (game minutes), what it waits for. */
  eta: number; t0: number; wait: string;
  /** Building and slab level involved (tie). */
  b: string;
  /** Mobile crane entity id assigned to erection / dismantling (0 = none). */
  mc?: number;
}
/** A crew order: where an erector goes and what they do there. */
export type Station =
  | { s: 'wait' }
  | { s: 'g'; x: number; z: number; yaw: number }
  | { s: 'c'; x: number; y: number; z: number; ref: 'm' | 's'; fx: number; fz: number }
  | { s: 'b'; b: string; lv: number; x: number; z: number; yaw: number }
  | { s: 'off' };

export const ROLE = { A: 0, B: 1, G: 2 } as const;
const CREW_N = 3;

// ------------------------------------------------------------------ accessors
export const towerCrane = (w: World) => w.list.find((e) => e.kind === 'towerCrane' && !e.removed) as TowerCrane | undefined;
export const partById = (tc: TowerCrane, id: number) => tc.parts.find((p) => p.id === id);
/** World point of a mast-local offset. */
export function L2W(tc: TowerCrane, lx: number, lz: number) { const r = rot(tc.jackDir, lx, lz); return { x: tc.x + r.x, z: tc.z + r.z }; }
/** World y of a crane-local height (ref 'm': above the mast base; 's': below / above the slewing support). */
export const refY = (tc: TowerCrane, y: number, ref: 'm' | 's') => (ref === 's' ? tc.slewY + y : tc.baseY + y);

// ------------------------------------------------------------------ height rules (§6.2)
/** Required slewing height now: every building with its current structure, and the hoist masts. */
export function needNow(w: World): number {
  let h = 0;
  for (const b of w.buildings) h = Math.max(h, buildingNeed(b, b.structureTop()));
  return h;
}
/** Required slewing height once the next slab of each building is cast. */
export function nextNeed(w: World, ahead = 1): number {
  let h = 0;
  for (const b of w.buildings) if (b.structureTop() < b.top || ahead === 0) h = Math.max(h, buildingNeed(b, Math.min(b.top, b.structureTop() + ahead)));
  return h;
}
/** Highest tie in place (complete) — its rod height — or null. */
export function topTieY(w: World, tc: TowerCrane): number | null {
  const host = w.site.crane.host ? w.bmap[w.site.crane.host] : undefined;
  let y: number | null = null;
  for (const t of tc.ties) if (t.st === TIE_DONE && host) y = Math.max(y ?? -Infinity, host.levelY(t.lv) - 0.43);
  return y;
}
/** Most sections the mast may have now: the free-standing limit, or the limit above the top tie. */
export function sectionLimit(w: World, tc: TowerCrane): number {
  const ty = topTieY(w, tc);
  const lim = ty === null ? TC.freeMax : Math.max(TC.freeMax, ty + TC.aboveTieMax);
  return Math.floor((lim - tc.baseY) / TC.section + 1e-6);
}
/** Sections the crane ends with on this site. */
export function finalSections(w: World, tc: TowerCrane) { return sectionsFor(finalNeed(w.buildings.map((b) => b.def)), tc.baseY); }
/**
 * Sections to jack to now (0: no jacking due): when the slab next cast would need more height than the crane has,
 * enough to cover two more storeys after it, 3–5 sections at a time, never past the final height or the tie limit.
 */
export function jackTarget(w: World, tc: TowerCrane): { n: number; need: number; blocked: string } {
  if (tc.ctype === 'climb') return { n: 0, need: nextNeed(w, 1), blocked: '' };
  // after initial 4-section erection, self-jack immediately to working height (7 sections / 20.8 m, §5.1.5) so the jib clears pumps
  const need = Math.max(nextNeed(w, 1), slewHeight(7, tc.baseY));
  if (need <= tc.slewY + 1e-6) return { n: 0, need, blocked: '' };
  const min = sectionsFor(need, tc.baseY), fin = finalSections(w, tc), lim = sectionLimit(w, tc);
  let n = Math.max(sectionsFor(nextNeed(w, 3), tc.baseY), tc.sections + TC.jackMin);
  n = Math.min(n, tc.sections + TC.jackMax, fin, lim);
  if (n < min) return { n: 0, need, blocked: lim < min ? 'needTie' : 'final' };
  return { n, need, blocked: '' };
}
/**
 * Next internal-climbing step (P3, §5.4): when the next cast slab would need more height than the crane has,
 * climb `CLIMB.storeys` floors once the new upper collar-frame slab (`topLv`) is cast and cured.
 */
export function climbTarget(w: World, tc: TowerCrane): { nextLv: number; topLv: number; need: number; blocked: string; needLv: number } {
  const need = nextNeed(w, 1);
  if (tc.ctype !== 'climb') return { nextLv: -1, topLv: -1, need, blocked: '', needLv: -1 };
  const host = w.site.crane.host ? w.bmap[w.site.crane.host] : undefined;
  if (!host) return { nextLv: -1, topLv: -1, need, blocked: 'final', needLv: -1 };
  if (need <= tc.slewY + 1e-6) return { nextLv: -1, topLv: -1, need, blocked: '', needLv: -1 };
  const maxBase = maxClimbBaseLv(host);
  const nextLv = tc.climbLv + CLIMB.storeys;
  if (nextLv > maxBase) return { nextLv: -1, topLv: -1, need, blocked: 'final', needLv: -1 };
  const topLv = Math.min(host.top, nextLv + CLIMB.storeys);
  // both the new base slab and the upper collar slab must be cast and cured to tie-strength before taking crane loads
  if (slabAge(w, host, nextLv) < TC.tieCure) return { nextLv: -1, topLv, need, blocked: 'needSlab', needLv: nextLv };
  if (slabAge(w, host, topLv) < TC.tieCure) return { nextLv: -1, topLv, need, blocked: 'needSlab', needLv: topLv };
  return { nextLv, topLv, need, blocked: '', needLv: -1 };
}

// ------------------------------------------------------------------ lifts: refusal and part ends
/**
 * Why the tower crane will not take a lift now ('' = it can): being erected / taken down, held by its own operation
 * (停吊), too low for the floor it serves or the height of an end, or a load over its rated capacity (D8).
 */
export function liftRefusal(w: World, tc: TowerCrane, t: Task, ends?: { from: P3; to: P3; drop: number } | null): string {
  if (!tc.operational()) return 'craneDown';
  if (tc.op?.hold && t.d.op !== tc.op.id) return 'craneOp';
  if (t.d.op) return '';
  for (const end of [t.d.from, t.d.to]) {
    if (end?.type !== 'store') continue;
    const s = w.inv.stores[end.id];
    if (s?.kind === 'stage' && floorNeed(w.bmap[s.b], s.level) > tc.slewY + 1e-6) return 'craneLow';
  }
  const e = ends === undefined ? null : ends;
  if (e) {
    if (Math.max(e.from.y, e.to.y) + e.drop + 0.3 > tc.slewY - TC.hookTop) return 'craneLow';
    const r = Math.max(Math.hypot(e.from.x - tc.x, e.from.z - tc.z), Math.hypot(e.to.x - tc.x, e.to.z - tc.z));
    const p = t.d.part ? partById(tc, t.d.part) : undefined;
    if (liftWeight(t.d.mat, t.d.units || 1, p?.k) > towerRated(r) * LOAD_SLACK.factor) return 'overload';
  }
  return '';
}

/** Pose of a part sitting on a truck bed (bottom centre, heading of its length axis). */
export function bedPose(f: { x: number; y: number; z: number; yaw: number }, k: PartKind, bed: number): { x: number; y: number; z: number; yaw: number } {
  const s = bedPartSlot(k, bed), lz = BED.z + s.a, c = s.c;
  return {
    x: f.x + Math.sin(f.yaw) * lz + Math.cos(f.yaw) * c,
    y: f.y + BED.y + s.y,
    z: f.z + Math.cos(f.yaw) * lz - Math.sin(f.yaw) * c,
    yaw: f.yaw,
  };
}
/** Pose of a part in its slot on the crane pad. */
export function padPose(w: World, k: PartKind, slot: number): { x: number; y: number; z: number; yaw: number } {
  const c = w.site.crane, pad = c.pad ?? { x: c.x + 8, z: c.z, yaw: 0 }, s = padSlot(k, slot);
  const cy = Math.cos(pad.yaw), sy = Math.sin(pad.yaw);
  const x = pad.x + cy * s.x + sy * s.z, z = pad.z - sy * s.x + cy * s.z;
  return { x, y: w.groundY(pad.x, pad.z) + PAD_DUNNAGE + s.y, z, yaw: wrapAngle(pad.yaw + (s.along ? Math.PI / 2 : 0)) };
}
/** Length of a part (tie rods are made to measure). */
export const partLen = (p: PartRec) => p.len || PART[p.k].len;
/** Length of tie rod `ix` of the site crane's tie at slab level lv of its host. */
export function rodLen(w: World, tc: TowerCrane, lv: number, ix: number): number {
  const host = w.bmap[w.site.crane.host];
  const r = host ? tieGeom(host, lv, tc.x, tc.z).rods[ix] : undefined;
  return r ? Math.hypot(r.b.x - r.a.x, r.b.z - r.a.z) : PART.rod.len;
}
/** Ends of a part lift: from its truck / pad / hook pose to the target pose of the task. */
export function partLiftEnds(w: World, t: Task): { from: P3 & { yaw: number }; to: P3 & { yaw: number }; drop: number } | null {
  const tc = towerCrane(w); if (!tc) return null;
  // the part record goes once the hook lets go of it (installed, handed over): the task keeps its kind for the rest
  const p = partById(tc, t.d.part);
  const k = (p?.k ?? t.d.pk) as PartKind | undefined;
  if (!k) return null;
  let from: P3 & { yaw: number };
  if (t.d.from.type === 'truck') {
    const f = w.ent(t.d.from.id) as Flatbed | undefined;
    if (!f || !f.active || !p) return null;
    from = bedPose(f, p.k, p.bed);
  } else from = { x: t.d.from.x, y: t.d.from.y, z: t.d.from.z, yaw: t.d.from.yaw ?? 0 };
  let to: P3 & { yaw: number };
  if (t.d.to.type === 'truck') {
    const f = w.ent(t.d.to.id) as Flatbed | undefined;
    if (!f || !f.active) return null;
    to = bedPose(f, k, (t.d.bed as number | undefined) ?? p?.bed ?? 0);
  } else to = { x: t.d.to.x, y: t.d.to.y, z: t.d.to.z, yaw: t.d.to.yaw ?? 0 };
  return { from, to, drop: partDrop(k) };
}

// ------------------------------------------------------------------ part registry and deliveries
function newPart(tc: TowerCrane, k: PartKind, op: number, ix = 0, len = 0): PartRec {
  const used = new Set(tc.parts.filter((q) => q.k === k).map((q) => q.slot));
  let slot = 0; while (used.has(slot)) slot++;
  const p: PartRec = { id: tc.nextPart++, k, st: 'order', x: 0, y: 0, z: 0, yaw: 0, truck: 0, bed: 0, slot, op, ix, len };
  tc.parts.push(p);
  return p;
}
const GROUP = (k: PartKind) => (isUpright(k) ? 'u' : k === 'collar' || k === 'rod' ? 't' : k === 'climb' || k === 'cbeam' ? 'c' : k);
/** Send the trucks for the parts on order once they are due (a free unloading bay, delivery hours). */
function deliverParts(w: World, tc: TowerCrane) {
  const op = tc.op;
  if (!op || w.gm < op.eta || !w.isDeliveryTime()) return;
  const wait = tc.parts.filter((p) => p.st === 'order' && p.op === op.id);
  if (!wait.length) return;
  if (w.list.some((e) => e instanceof Flatbed && e.parts.length && e.phase === 'toSite')) return;   // one at a time
  const ql = (k: string) => { const l = w.locks.get('z:' + k, 1); return l.holders.length + l.queue.length + w.list.filter((e) => e instanceof Flatbed && e.bay === k && e.phase === 'toSite').length; };
  // during erection (before TC-1 works), crane parts unload at unload2 right across from the erection stand mcCrane
  const erectBay = !tc.operational();
  if (erectBay ? ql('unload2') > 0 : Math.min(ql('unload'), ql('unload2')) > 0) return;
  const g = GROUP(wait[0].k);
  const load: PartRec[] = [];
  const n: Partial<Record<PartKind, number>> = {};
  for (const p of wait) {
    if (GROUP(p.k) !== g) continue;
    const have = isUpright(p.k) ? load.length : n[p.k] ?? 0;
    if (have >= (BED_CAP[p.k] ?? 1)) continue;
    p.bed = isUpright(p.k) ? load.length : n[p.k] ?? 0;
    n[p.k] = (n[p.k] ?? 0) + 1;
    load.push(p);
  }
  const f = new Flatbed();
  f.units = 0; f.order = -1; f.parts = load.map((p) => ({ id: p.id, k: p.k, bed: p.bed, len: p.len }));
  f.bay = erectBay ? 'unload2' : ql('unload') <= ql('unload2') ? 'unload' : 'unload2';
  f.name = `平板貨車（${PART[load[0].k].label}）`;
  w.add(f);
  f.spawnAt(w, 'WN');
  for (const p of load) { p.st = 'truck'; p.truck = f.id; }
  w.inv.pay(w.gm, CRANE_FEE.truck, 'crane', '塔吊零件運輸');
}
/** Lift each part off a truck standing in its bay onto its slot on the crane pad (top of a stack first). */
function planPartUnloads(w: World, tc: TowerCrane) {
  const byMobile = !tc.operational();
  for (const e of w.list) {
    if (!(e instanceof Flatbed) || e.pickup || !e.parts.length || e.phase !== 'unloading' || e.gate < 1 || e.strapRelease < 1) continue;
    if (w.tasks.list().some((t) => t.type === 'lift' && t.d.from?.type === 'truck' && t.d.from.id === e.id)) continue;
    const on = e.parts.map((b) => partById(tc, b.id)).filter((p): p is PartRec => !!p && p.st === 'truck');
    if (!on.length) { e.parts = []; continue; }
    // the top of whatever is stacked comes off first
    const top = on.reduce((a, p) => (bedPartSlot(p.k, p.bed).y > bedPartSlot(a.k, a.bed).y ? p : a), on[0]);
    const to = padPose(w, top.k, top.slot);
    w.tasks.add(w, {
      type: 'lift', prio: byMobile ? 12 : 7, kinds: byMobile ? ['mobileCrane'] : ['towerCrane'], x: e.x, z: e.z, zone: 'yard', b: '',
      label: `卸塔吊零件 ${PART[top.k].label}`,
      d: { from: { type: 'truck', id: e.id }, to: { type: 'point', ...to }, mat: '', part: top.id, pk: top.k, units: 1, unload: true },
    });
  }
}
/** A part leaves its truck (lift picked it). */
export function partPicked(w: World, t: Task) {
  const tc = towerCrane(w); if (!tc) return;
  const p = partById(tc, t.d.part); if (!p) return;
  if (p.truck) {
    const f = w.ent(p.truck) as Flatbed | undefined;
    if (f) {
      // from here on the pick-up is just a point (the truck may leave once the hook has the last part)
      const b = bedPose(f, p.k, p.bed);
      t.d.from = { type: 'point', ...b };
      f.parts = f.parts.filter((b) => b.id !== p.id);
    }
  }
  p.st = 'hook'; p.truck = 0;
  // removing a climbing frame / beam from an old lower floor: detach its installed bit right as the hook picks it up
  if (t.d.rmBit && t.d.rmLv !== undefined) {
    const rec = tc.climbs.find((c) => c.lv === t.d.rmLv);
    if (rec) rec.st &= ~(t.d.rmBit as number);
  }
  // removing a tie rod / collar half (P4 untie): detach its TIE bit as the hook takes the weight
  if (t.d.rmTieBit && t.d.rmTieLv !== undefined) {
    const rec = tc.ties.find((x) => x.lv === t.d.rmTieLv);
    if (rec) rec.st &= ~(t.d.rmTieBit as number);
  }
  // dismantling a standing crane part by mobile crane (P4): clear its ASM bit / decrement mast section right on pick
  if (t.d.rmAsm) tc.asm &= ~(t.d.rmAsm as number);
  if (t.d.rmSec) {
    tc.sections = Math.max(0, (t.d.rmSec as number) - 1);
    tc.slewY = tc.sections > 0 ? slewHeight(tc.sections, tc.baseY) : tc.baseY;
  }
  if (t.d.clearIns) tc.insK = 0;
}
/** A part set down (lift released it): on the pad, loaded onto an outbound truck, or installed. */
export function partDropped(w: World, t: Task) {
  const tc = towerCrane(w); if (!tc) return;
  const p = partById(tc, t.d.part); if (!p) return;
  // outbound haul-out truck (P4): part sits visibly on the flatbed bed and leaves the site with it
  if (t.d.to?.type === 'truck') {
    const f = w.ent(t.d.to.id) as Flatbed | undefined;
    const bed = (t.d.bed as number | undefined) ?? 0;
    const len = p.k === 'jib' || p.k === 'cjib' ? PART[p.k].len : p.len;
    if (f && !f.removed) f.parts.push({ id: p.id, k: p.k, bed, len });
    tc.parts = tc.parts.filter((q) => q !== p);
    return;
  }
  // dismantled gear returned to the crane pad stays there for reuse or flatbed haul-out
  if (t.d.toPad) {
    if (p.k === 'jib' || p.k === 'cjib') p.len = 0; // folded to transport length on the pad
    p.st = 'pad'; p.op = 0; p.x = t.d.to.x; p.y = t.d.to.y; p.z = t.d.to.z; p.yaw = t.d.to.yaw ?? 0;
    return;
  }
  // an operation's part has been taken over (installed in the tie, on the introduction trolley...): no longer a part
  if (t.d.op) { tc.parts = tc.parts.filter((q) => q !== p); return; }
  p.st = 'pad'; p.x = t.d.to.x; p.y = t.d.to.y; p.z = t.d.to.z; p.yaw = t.d.to.yaw ?? 0;
}

// ------------------------------------------------------------------ crew
function crewTaskOf(w: World, wid: number): Task | undefined {
  return w.tasks.list().find((t) => t.type === 'crane' && t.fixed === wid);
}
/** Hire the erection crew for an operation: contract workers who walk in through the gate. */
function hireCrew(w: World, op: CraneOp) {
  while (op.crew.length < CREW_N) {
    const wk = new Worker();
    wk.trade = 'erector'; wk.skill = 1; wk.arriveOffset = 0;
    wk.name = `塔吊安裝工 ${['甲', '乙', '丙'][op.crew.length]}`;
    w.add(wk); wk.active = false; wk.onSite = false; wk.setState('off');
    op.crew.push(wk.id);
  }
}
/** Give each crew member on site their crane task (re-issued after breaks). */
function crewOnDuty(w: World, op: CraneOp): boolean {
  let all = true;
  for (const [role, id] of op.crew.entries()) {
    const wk = w.ent(id) as Worker | undefined;
    if (!wk || wk.removed) { all = false; continue; }
    if (!wk.onSite) { all = false; continue; }
    let t = crewTaskOf(w, id);
    if (!t) t = w.tasks.add(w, { type: 'crane', prio: 20, kinds: ['worker'], trade: 'erector', fixed: id, x: wk.x, z: wk.z, zone: '', b: '', label: `${OP_LABEL[op.kind]}作業`, d: { op: op.id, role, go: { s: 'wait' }, act: 'idle', at: 0 } });
    if (t.state === 'pending' || wk.taskId !== t.id) all = false;
  }
  return all;
}
function order(w: World, op: CraneOp, role: number, go: Station, act = 'idle') {
  const t = crewTaskOf(w, op.crew[role]); if (!t) return;
  if (JSON.stringify(t.d.go) !== JSON.stringify(go)) { t.d.go = go; t.d.at = 0; }
  t.d.act = act;
}
/** Send `role` to a spot on the ground; another of the crew still standing there (or sent there) from the step
 *  before goes back to their waiting spot: two people never share a spot. (The rigger slinging a part where an erector
 *  pinned the jib sections; the second erector carrying a piece down to where the first put theirs.) */
function orderClear(w: World, op: CraneOp, role: number, at: { x: number; z: number; yaw: number }, act = 'idle') {
  order(w, op, role, { s: 'g', x: at.x, z: at.z, yaw: at.yaw }, act);
  for (const r of [ROLE.A, ROLE.B, ROLE.G]) {
    if (r === role) continue;
    const t = crewTaskOf(w, op.crew[r]), go = t?.d.go as Station | undefined;
    if (go?.s === 'g' && Math.hypot(go.x - at.x, go.z - at.z) < 0.8) order(w, op, r, { s: 'wait' }, 'idle');
  }
}
function arrived(w: World, op: CraneOp, role: number) { const t = crewTaskOf(w, op.crew[role]); return !!t && t.d.at === 1; }
function act(w: World, op: CraneOp, role: number, a: string) { const t = crewTaskOf(w, op.crew[role]); if (t) t.d.act = a; }

/** Ground spot where the crew waits (role-staggered; beside the crane pad for internal-climbing cranes inside a building). */
function waitSpot(w: World, tc: TowerCrane, role: number) {
  if (tc.ctype === 'climb') {
    const pad = w.site.crane.pad ?? { x: 0, z: 6, yaw: 0 };
    return { x: pad.x - 1.3 + role * 1.3, z: pad.z + CRANE_PAD.d / 2 + 0.8 };
  }
  return L2W(tc, -1.3 + role * 1.3, LADDER.waitZ);
}
/** Ground level in mast terms (the foundation top is 0). */
const GROUND = -TC.base;
/** Where an erector stands to sling a part on the pad: beside it, clear of the other parts. */
function rigSpot(w: World, tc: TowerCrane, p: PartRec): { x: number; z: number; yaw: number } {
  const L = PART[p.k].len, W = PART[p.k].wid;
  const c = Math.cos(p.yaw), s = Math.sin(p.yaw);
  const cand: [number, number][] = [[0, -(L / 2 + 0.45)], [0, L / 2 + 0.45], [W / 2 + 0.45, 0], [-(W / 2 + 0.45), 0]];
  const pr = padRect(w.site.crane);
  const blocked = (x: number, z: number) => tc.parts.some((q) => {
    if (q === p || q.st !== 'pad') return false;
    const dx = x - q.x, dz = z - q.z, qc = Math.cos(q.yaw), qs = Math.sin(q.yaw);
    const along = dx * qs + dz * qc, across = dx * qc - dz * qs;
    return Math.abs(along) < PART[q.k].len / 2 + 0.3 && Math.abs(across) < PART[q.k].wid / 2 + 0.3;
  });
  for (const [ax, az] of cand) {
    // part-local: z along its length (heading yaw), x across
    const x = p.x + ax * c + az * s, z = p.z - ax * s + az * c;
    if (x < pr.x0 - 0.7 || x > pr.x1 + 0.7 || z < pr.z0 - 0.7 || z > pr.z1 + 0.7) continue;
    if (!w.nav.passable(x, z, 0) || blocked(x, z)) continue;
    return { x, z, yaw: Math.atan2(p.x - x, p.z - z) };
  }
  return { x: Math.max(pr.x0 + 0.8, p.x), z: pr.z1 + 0.5, yaw: 0 };
}
/** Rigging of an operation's lift is done by its own crew member at the pick-up. */
export function opRigReady(w: World, t: Task): boolean {
  const tc = towerCrane(w); const op = tc?.op;
  if (!tc || !op || t.d.op !== op.id) return false;
  const role = t.d.rig ?? ROLE.G;
  if (!arrived(w, op, role)) return false;
  act(w, op, role, 'rig');
  return true;
}
export function opRigDone(w: World, t: Task) {
  const tc = towerCrane(w); const op = tc?.op;
  if (op && t.d.op === op.id) act(w, op, t.d.rig ?? ROLE.G, 'signal');
}

/** Crew stations on the crane (mast-local; decks at the cage, the ladder inside the mast). */
const ST = {
  deckX: (u: number, lower = false): Station => ({ s: 'c', x: CAGE.stand, y: -(lower ? CAGE.lower : CAGE.upper), z: u, ref: 's', fx: 1.02, fz: u }),
  deckZ: (u: number, lower = false): Station => ({ s: 'c', x: u, y: -(lower ? CAGE.lower : CAGE.upper), z: -CAGE.stand, ref: 's', fx: u, fz: -1.02 }),
  /** At a joint: corner (sx, sz) of the mast, from the deck beside it or from inside the mast. */
  corner: (sx: number, sz: number, lower: boolean): Station => {
    const y = -(lower ? CAGE.lower : CAGE.upper);
    if (sx > 0) return { s: 'c', x: CAGE.stand, y, z: sz * 0.85, ref: 's', fx: 1.02, fz: sz * 1.02 };
    if (sz < 0) return { s: 'c', x: -0.85, y, z: -CAGE.stand, ref: 's', fx: -1.02, fz: -1.02 };
    return { s: 'c', x: -0.5, y, z: 0.6, ref: 's', fx: -1.02, fz: 1.02 };
  },
  mast: (y: number, fx: number, fz: number): Station => ({ s: 'c', x: 0, y, z: LADDER.z, ref: 'm', fx, fz }),
};

// ------------------------------------------------------------------ operations: building the step lists
function newOp(tc: TowerCrane, w: World, kind: OpKind, steps: OpStep[], o: Partial<CraneOp> = {}): CraneOp {
  const op: CraneOp = { id: tc.nextOp++, kind, steps, i: 0, t: 0, ph: 0, hold: false, n: 0, done: 0, lv: 0, crew: [], lift: 0, eta: 0, t0: w.gm, wait: '', b: '', ...o };
  tc.op = op;
  return op;
}
/** Jacking (§5.2): sections trucked in, then per section: hoisted onto the introduction trolley, the top jacked up, the section rolled in and bolted. */
function startJack(w: World, tc: TowerCrane, n: number) {
  const add = n - tc.sections;
  const steps: OpStep[] = [{ k: 'order', parts: Array(add).fill('mast') }, { k: 'crew' }];
  for (let i = 0; i < add; i++) {
    steps.push({ k: 'chk' }, { k: 'hold' }, { k: 'up' }, { k: 'liftSec', i }, { k: 'handover' }, { k: 'ihoist' }, { k: 'balance' },
      { k: 'bolt', set: 'up', undo: 1 }, { k: 'stroke' }, { k: 'retract' }, { k: 'stroke' }, { k: 'insert' }, { k: 'seat' },
      { k: 'bolt', set: 'both' }, { k: 'retract' }, { k: 'addSec' });
  }
  steps.push({ k: 'down' }, { k: 'unhold' }, { k: 'leave' }, { k: 'end' });
  const op = newOp(tc, w, 'jack', steps, { n: add });
  w.inv.pay(w.gm, CRANE_FEE.jackSection * add + CRANE_FEE.sectionRent * add, 'crane', `塔吊頂升 ${add} 節`);
  w.log(`塔吊安排頂升加節：${tc.sections} → ${n} 節（回轉面 ${slewHeight(n, tc.baseY).toFixed(1)} m）`, 'order', { e: tc.id });
  return op;
}
/** Tying (§5.3): collar halves round the mast, three rods to the anchor plates on the edge beam, bolted and pinned. */
function startTie(w: World, tc: TowerCrane, b: Building, lv: number) {
  const steps: OpStep[] = [
    { k: 'order', parts: ['collar', 'collar', 'rod', 'rod', 'rod'] }, { k: 'crew' },
    { k: 'chk' }, { k: 'hold' }, { k: 'tieUp' },
    { k: 'liftTie', part: 'collarA' }, { k: 'pull' }, { k: 'install' },
    { k: 'liftTie', part: 'collarB' }, { k: 'pull' }, { k: 'install' },
    { k: 'chk' }, { k: 'hold' }, { k: 'tieUp' },
    { k: 'liftTie', part: 'rod0' }, { k: 'pull' }, { k: 'install' },
    { k: 'liftTie', part: 'rod1' }, { k: 'pull' }, { k: 'install' },
    { k: 'liftTie', part: 'rod2' }, { k: 'pull' }, { k: 'install' },
    { k: 'tieBolt' }, { k: 'down' }, { k: 'unhold' }, { k: 'leave' }, { k: 'end' },
  ];
  const op = newOp(tc, w, 'tie', steps, { lv, b: b.id });
  if (!tc.ties.some((t) => t.lv === lv)) tc.ties.push({ lv, st: 0 });
  w.inv.pay(w.gm, CRANE_FEE.tie + CRANE_FEE.tieRent, 'crane', `塔吊附著（${w.construction.levelName(b, lv)}）`);
  w.log(`塔吊安排附著：${b.def.name} ${w.construction.levelName(b, lv)}樓板邊梁`, 'order', { e: tc.id });
  return op;
}

/** Erection (§5.1): foundation (dig → PC → rebar + anchor feet → pour → cure), mobile crane arrival, batched part
 *  delivery, piece-by-piece hoisting & bolting (base + 3 mast → cage → slew → cjib + ballast 1 → jib 1–3 → ballast → hook),
 *  then mobile crane packs up & leaves and TC-1 self-jacks to working height. */
function startErect(w: World, tc: TowerCrane) {
  const steps: OpStep[] = [];
  if (tc.foundSt < 5) {
    steps.push(
      { k: 'fDig' }, { k: 'fPc' }, { k: 'fRebar' }, { k: 'fPour' }, { k: 'fCure' },
    );
  }
  steps.push(
    { k: 'mcIn' },
    { k: 'order', parts: ['base', 'mast', 'mast', 'mast', 'cage', 'slew'], lead: 15 },
    { k: 'crew' }, { k: 'chk' },
    { k: 'erectPart', part: 'base', sec: 1 }, { k: 'erectBolt', at: 'base', sec: 1, bit: ASM.base },
    { k: 'erectPart', part: 'mast', sec: 2 }, { k: 'erectBolt', at: 'mast', sec: 2 },
    { k: 'erectPart', part: 'mast', sec: 3 }, { k: 'erectBolt', at: 'mast', sec: 3 },
    { k: 'erectPart', part: 'mast', sec: 4 }, { k: 'erectBolt', at: 'mast', sec: 4 },
    { k: 'erectPart', part: 'cage' }, { k: 'erectBolt', at: 'cage', bit: ASM.cage },
    { k: 'erectPart', part: 'slew' }, { k: 'erectBolt', at: 'slew', bit: ASM.slew },
    { k: 'chk' },
    { k: 'order', parts: ['cjib', 'ballast', 'ballast', 'ballast', 'ballast', 'jib', 'jib', 'jib', 'hook'], lead: 15 },
    { k: 'chk' },
    { k: 'slewTo', dir: 'cjib' },
    { k: 'erectPart', part: 'cjib', len: 14.8 }, { k: 'erectBolt', at: 'top', bit: ASM.cjib },
    { k: 'erectPart', part: 'ballast', ix: 0 }, { k: 'erectBolt', at: 'top', bit: ASM.ball1 },
    { k: 'slewTo', dir: 'jib' },
    { k: 'pinJib' },
    { k: 'erectPart', part: 'jib', ix: 0, len: 17.0 }, { k: 'erectBolt', at: 'top', bit: ASM.jib1 },
    { k: 'erectPart', part: 'jib', ix: 1, len: 20.8 }, { k: 'erectBolt', at: 'top', bit: ASM.jib2 },
    { k: 'erectPart', part: 'jib', ix: 2, len: 15.6 }, { k: 'erectBolt', at: 'top', bit: ASM.jib3 },
    { k: 'slewTo', dir: 'cjib' },
    { k: 'erectPart', part: 'ballast', ix: 1 }, { k: 'erectBolt', at: 'top', bit: 0 },
    { k: 'erectPart', part: 'ballast', ix: 2 }, { k: 'erectBolt', at: 'top', bit: 0 },
    { k: 'erectPart', part: 'ballast', ix: 3 }, { k: 'erectBolt', at: 'top', bit: ASM.ball },
    { k: 'slewTo', dir: 'jib' },
    { k: 'erectPart', part: 'hook' }, { k: 'erectBolt', at: 'hook', bit: ASM.hook },
    { k: 'down' }, { k: 'mcOut' }, { k: 'leave' }, { k: 'end' },
  );
  const op = newOp(tc, w, 'erect', steps, { n: 4, mc: 0 });
  if (tc.foundSt < 5) w.inv.pay(w.gm, CRANE_FEE.found, 'crane', '塔吊基礎工程');
  w.inv.pay(w.gm, CRANE_FEE.erect + CRANE_FEE.sectionRent * 4, 'crane', '塔吊組立工程');
  w.log(tc.foundSt < 5 ? '開始施作塔吊基礎（開挖 → PC → 鋼筋與預埋支腳 → 澆置養護）' : '開始組立塔吊 TC-1', 'order', { e: tc.id });
  return op;
}

/**
 * Internal climbing (P3, §5.4): fit climbing beams + climbing frame on the upper floor (reusing gear already on the
 * crane pad from the previous climb, or ordering the first turnover set), hydraulically climb the whole mast up
 * `CLIMB.storeys` floors in continuous strokes, lock onto the new base frame, then strip the old lowest frame & beams
 * and hoist them back to the pad for the next climb.
 */
function startClimb(w: World, tc: TowerCrane, host: Building, nextLv: number, topLv: number) {
  const curLv = tc.climbLv;
  const fitLevels: number[] = [];
  if (!tc.climbs.some((c) => c.lv === nextLv && c.st === CLIMB_DONE)) fitLevels.push(nextLv);
  if (!tc.climbs.some((c) => c.lv === topLv && c.st === CLIMB_DONE)) fitLevels.push(topLv);
  const needFrames = fitLevels.length, needBeams = fitLevels.length * 2;
  const reuseFrames = tc.parts.filter((p) => p.k === 'climb' && p.st === 'pad' && p.op === 0).slice(0, needFrames);
  const reuseBeams = tc.parts.filter((p) => p.k === 'cbeam' && p.st === 'pad' && p.op === 0).slice(0, needBeams);
  const missing: PartKind[] = [
    ...Array(Math.max(0, needBeams - reuseBeams.length)).fill('cbeam'),
    ...Array(Math.max(0, needFrames - reuseFrames.length)).fill('climb'),
  ];
  const steps: OpStep[] = [];
  if (missing.length) steps.push({ k: 'order', parts: missing, lead: 25 });
  steps.push({ k: 'crew' });
  for (const lv of fitLevels) {
    steps.push(
      { k: 'chk' }, { k: 'hold' }, { k: 'climbCrew', lv },
      { k: 'liftClimb', part: 'cbeam0', lv }, { k: 'pull' }, { k: 'installClimb', lv, bit: CLIMB_BIT.beamA },
      { k: 'liftClimb', part: 'cbeam1', lv }, { k: 'pull' }, { k: 'installClimb', lv, bit: CLIMB_BIT.beamB },
      { k: 'liftClimb', part: 'climb', lv }, { k: 'pull' }, { k: 'installClimb', lv, bit: CLIMB_BIT.frame },
      { k: 'climbBolt', lv },
    );
  }
  const delta = host.levelY(nextLv) - tc.baseY;
  const nStrokes = Math.max(1, Math.ceil(delta / CLIMB.stroke - 1e-6));
  steps.push({ k: 'chk' }, { k: 'hold' }, { k: 'climbCrew', lv: nextLv }, { k: 'climbBalance' });
  for (let i = 0; i < nStrokes; i++) {
    const stepH = Math.min(CLIMB.stroke, delta - i * CLIMB.stroke);
    steps.push({ k: 'climbStroke', stepH, ix: i + 1, tot: nStrokes }, { k: 'climbRetract' });
  }
  steps.push({ k: 'climbLock', lv: nextLv });
  // strip and recover the old lowest support set back to the crane pad so the next climb reuses it
  if (tc.climbs.some((c) => c.lv === curLv && c.st !== 0)) {
    steps.push(
      { k: 'chk' }, { k: 'hold' }, { k: 'climbCrew', lv: curLv },
      { k: 'unboltClimb', lv: curLv },
      { k: 'removeClimb', part: 'climb', lv: curLv, bit: CLIMB_BIT.frame },
      { k: 'removeClimb', part: 'cbeam0', lv: curLv, bit: CLIMB_BIT.beamA },
      { k: 'removeClimb', part: 'cbeam1', lv: curLv, bit: CLIMB_BIT.beamB },
      { k: 'clearClimbRec', lv: curLv },
    );
  }
  steps.push({ k: 'down' }, { k: 'unhold' }, { k: 'leave' }, { k: 'end' });
  const op = newOp(tc, w, 'climb', steps, { n: nStrokes, lv: nextLv, b: host.id });
  for (const p of [...reuseFrames, ...reuseBeams]) p.op = op.id;
  for (const lv of fitLevels) if (!tc.climbs.some((c) => c.lv === lv)) tc.climbs.push({ lv, st: 0 });
  w.inv.pay(w.gm, CRANE_FEE.climb + (missing.length ? CRANE_FEE.climbGear : 0), 'crane', `塔吊內爬（${w.construction.levelName(host, curLv)} → ${w.construction.levelName(host, nextLv)}）`);
  w.log(`塔吊安排內爬：${host.def.name} ${w.construction.levelName(host, curLv)} → ${w.construction.levelName(host, nextLv)}（回轉面 ${slewHeight(tc.sections, host.levelY(nextLv)).toFixed(1)} m）`, 'order', { e: tc.id, b: host.id });
  return op;
}

// ------------------------------------------------------------------ P4: dismantling & hoist mast extension builders
const CRANE_NEEDED_WPS = new Set(['slabStrip', 'colStrip', 'raftStrip', 'pentStrip', 'facade', 'roof', 'scaffold', 'scaffoldDown']);
/**
 * Departure trigger (P4, docs/TOWER_CRANE.md §10): true once every building's structure, facade, roof and exterior
 * scaffold dismantling are complete and no external lifts or waiting scaffold bundles remain — remaining interior
 * MEP / fit-out / patching / opening closures are handled via the hoist / stairs.
 */
export function craneReadyToLeave(w: World): boolean {
  if (w.site.v <= 0) return false;
  const tc = towerCrane(w);
  if (!tc || tc.dismantled) return false;
  for (const b of w.buildings) {
    if (b.structureTop() < b.top) return false;
    for (const id of b.wps) {
      const wp = w.wps[id];
      if (CRANE_NEEDED_WPS.has(wp.kind) && wp.state !== 'done') return false;
    }
  }
  if (w.logistics.scafBundles.some((sb) => sb.state !== 'ground')) return false;
  if (w.tasks.list().some((t) => t.type === 'lift' && !t.d.op && (t.d.mat === 'facade' || t.d.bundleId))) return false;
  return true;
}

/** Reverse jacking (P4, §5.5): unbolt and roll out sections one by one, lowering the top continuously, and crane each section to the pad. */
function startLower(w: World, tc: TowerCrane, targetSec: number) {
  const rem = Math.max(1, tc.sections - targetSec);
  const steps: OpStep[] = [{ k: 'crew' }];
  for (let i = 0; i < rem; i++) {
    steps.push(
      { k: 'chk' }, { k: 'hold' }, { k: 'up' }, { k: 'balance' },
      { k: 'bolt', set: 'up', undo: 1 }, { k: 'raiseDown' }, { k: 'bolt', set: 'down', undo: 1 },
      { k: 'eject' }, { k: 'lowerTop' }, { k: 'bolt', set: 'up' },
      { k: 'lowerHoist' }, { k: 'dropSec' },
    );
    if ((i + 1) % 6 === 0 || i === rem - 1) steps.push({ k: 'haulPad', kind: 'mast' });
  }
  steps.push({ k: 'down' }, { k: 'unhold' }, { k: 'leave' }, { k: 'end' });
  const op = newOp(tc, w, 'lower', steps, { n: rem });
  w.inv.pay(w.gm, CRANE_FEE.jackSection * rem, 'crane', `塔吊降節 ${rem} 節`);
  w.log(`塔吊安排反向頂升降節：${tc.sections} → ${targetSec} 節`, 'order', { e: tc.id });
  return op;
}

/** Remove one tie (P4, §5.5): unbolt and hoist rods + collar halves down to the crane pad before lowering past it. */
function startUntie(w: World, tc: TowerCrane, host: Building, lv: number) {
  const steps: OpStep[] = [
    { k: 'crew' }, { k: 'chk' }, { k: 'hold' }, { k: 'tieUp' }, { k: 'untieBolt' },
    { k: 'removeTie', part: 'rod2' }, { k: 'removeTie', part: 'rod1' }, { k: 'removeTie', part: 'rod0' },
    { k: 'removeTie', part: 'collarB' }, { k: 'removeTie', part: 'collarA' },
    { k: 'clearTieRec', lv }, { k: 'haulPad', kind: 'tie' },
    { k: 'down' }, { k: 'unhold' }, { k: 'leave' }, { k: 'end' },
  ];
  const op = newOp(tc, w, 'untie', steps, { lv, b: host.id });
  w.inv.pay(w.gm, CRANE_FEE.untie, 'crane', `拆除塔吊附著（${w.construction.levelName(host, lv)}）`);
  w.log(`塔吊開始拆除附著：${host.def.name} ${w.construction.levelName(host, lv)}樓板邊梁`, 'order', { e: tc.id, b: host.id });
  return op;
}

/**
 * External / free-standing crane dismantling once lowered to 4 sections (P4, §5.5):
 * mobile crane arrives at mcCrane → reverse piece-by-piece unbolting & lowering to pad (hook → ballast → jib →
 * counter-jib → slew → cage → mast → base) → flatbeds haul all parts off site → mobile crane packs up & leaves →
 * foundation concrete block broken out and ground restored → craneOut WP completes (unlocking facade patching).
 */
function startDismantle(w: World, tc: TowerCrane, host?: Building) {
  const steps: OpStep[] = [
    { k: 'mcIn' }, { k: 'crew' }, { k: 'chk' }, { k: 'hold' },
    { k: 'slewTo', dir: 'jib' },
    { k: 'dismantleUnbolt', at: 'hook' }, { k: 'dismantlePart', part: 'hook', bit: ASM.hook },
    { k: 'slewTo', dir: 'cjib' },
    { k: 'dismantleUnbolt', at: 'top' }, { k: 'dismantlePart', part: 'ballast', ix: 3 },
    { k: 'dismantlePart', part: 'ballast', ix: 2 },
    { k: 'dismantlePart', part: 'ballast', ix: 1, bit: ASM.ball },
    { k: 'slewTo', dir: 'jib' },
    { k: 'dismantleUnbolt', at: 'top' },
    { k: 'dismantlePart', part: 'jib', ix: 2, bit: ASM.jib3, len: 15.6 },
    { k: 'dismantlePart', part: 'jib', ix: 1, bit: ASM.jib2, len: 20.8 },
    { k: 'dismantlePart', part: 'jib', ix: 0, bit: ASM.jib1, len: 17.0 },
    { k: 'slewTo', dir: 'cjib' },
    { k: 'dismantlePart', part: 'ballast', ix: 0, bit: ASM.ball1 },
    { k: 'dismantlePart', part: 'cjib', bit: ASM.cjib, len: 14.8 },
    { k: 'haulPad', kind: 'all' },
    { k: 'chk' },
    { k: 'dismantleUnbolt', at: 'slew' }, { k: 'dismantlePart', part: 'slew', bit: ASM.slew },
    { k: 'dismantleUnbolt', at: 'cage' }, { k: 'dismantlePart', part: 'cage', bit: ASM.cage },
  ];
  for (let sec = tc.sections; sec >= 2; sec--) {
    steps.push({ k: 'dismantleUnbolt', at: 'mast', sec }, { k: 'dismantlePart', part: 'mast', sec });
  }
  steps.push(
    { k: 'dismantleUnbolt', at: 'base' }, { k: 'dismantlePart', part: 'base', sec: 1, bit: ASM.base },
    { k: 'haulPad', kind: 'all' },
    { k: 'down' }, { k: 'mcOut' }, { k: 'leave' },
    { k: 'fBreak' }, { k: 'end' },
  );
  const op = newOp(tc, w, 'dismantle', steps, { b: host?.id ?? '', mc: 0 });
  w.inv.pay(w.gm, CRANE_FEE.dismantle, 'crane', '塔吊拆除工程');
  w.log('開始拆除塔吊 TC-1（移動式吊車進場反序拆解並清運離場）', 'order', { e: tc.id });
  return op;
}

/**
 * Internal-climbing crane dismantling (P4, §5.5):
 * truck in & hoist roof derrick (rcBase + rcBoom) onto host roof → derrick strips tower crane piece-by-piece to ground →
 * crew disassembles roof derrick into man-portable pieces (rcPiece) carried down via the construction hoist →
 * flatbeds haul out remaining parts → craneOut completes (unlocking upper slab opening closures).
 */
function startClimbDismantle(w: World, tc: TowerCrane, host: Building) {
  const steps: OpStep[] = [
    { k: 'order', parts: ['rcBase', 'rcBoom'], lead: 15 },
    { k: 'crew' }, { k: 'chk' }, { k: 'hold' },
    { k: 'climbCrew', lv: host.top },
    { k: 'liftRoofCrane', part: 'rcBase' }, { k: 'installRoofCrane', st: 1 },
    { k: 'liftRoofCrane', part: 'rcBoom' }, { k: 'installRoofCrane', st: 2 },
    // roof derrick strips the tower crane piece-by-piece and lowers each part clear of the north facade to the ground
    { k: 'rcStrip', part: 'hook', bit: ASM.hook },
    { k: 'rcStrip', part: 'ballast', bit: ASM.ball },
    { k: 'rcStrip', part: 'jib', bit: ASM.jib3 },
    { k: 'rcStrip', part: 'jib', bit: ASM.jib2 },
    { k: 'rcStrip', part: 'jib', bit: ASM.jib1 },
    { k: 'rcStrip', part: 'ballast', bit: ASM.ball1 },
    { k: 'rcStrip', part: 'cjib', bit: ASM.cjib },
    { k: 'rcStrip', part: 'slew', bit: ASM.slew | ASM.cage },
  ];
  for (let sec = tc.sections; sec >= 1; sec--) {
    steps.push({ k: 'rcStrip', part: 'mast', sec, bit: sec === 1 ? ASM.base : 0 });
  }
  const remClimbs = [...tc.climbs].sort((a, b) => b.lv - a.lv);
  for (const c of remClimbs) {
    steps.push({ k: 'rcStrip', part: 'climb', clv: c.lv }, { k: 'rcStrip', part: 'cbeam', clv: c.lv });
  }
  // disassemble roof derrick into 3 man-portable pieces and ride the construction hoist down to ground
  steps.push(
    { k: 'rcDisassemble', st: 1 },
    { k: 'rcCarryDown', ix: 1, tot: 3 },
    { k: 'rcDisassemble', st: 0 },
    { k: 'rcCarryDown', ix: 2, tot: 3 },
    { k: 'rcCarryDown', ix: 3, tot: 3 },
    { k: 'mcIn' }, { k: 'haulPad', kind: 'all' }, { k: 'mcOut' },
    { k: 'down' }, { k: 'leave' }, { k: 'end' },
  );
  const op = newOp(tc, w, 'dismantle', steps, { b: host.id, lv: host.top, mc: 0 });
  w.inv.pay(w.gm, CRANE_FEE.dismantle, 'crane', '內爬塔吊屋面吊拆除工程');
  w.log(`開始拆除內爬塔吊 TC-1：於 ${host.def.name} 屋頂組裝屋面吊逐件拆解`, 'order', { e: tc.id, b: host.id });
  return op;
}

/** Hoist mast extension (P4, docs/ANIMATION.md): truck in `hmast` sections, hoist each onto the hoist mast top and bolt. */
function startHoistJack(w: World, tc: TowerCrane, hoist: Hoist, add: number) {
  const host = w.bmap[hoist.b];
  const steps: OpStep[] = [
    { k: 'order', parts: Array(add).fill('hmast'), lead: 10 },
    { k: 'crew' }, { k: 'chk' }, { k: 'hold' },
    { k: 'hoistCrew', b: hoist.b, lv: Math.max(0, host.structureTop()) },
  ];
  for (let i = 0; i < add; i++) {
    steps.push({ k: 'liftHmast', b: hoist.b, ix: i + 1 }, { k: 'boltHmast', b: hoist.b });
  }
  steps.push({ k: 'down' }, { k: 'unhold' }, { k: 'leave' }, { k: 'end' });
  const op = newOp(tc, w, 'hoist', steps, { n: add, b: hoist.b });
  w.inv.pay(w.gm, 1200 * add, 'crane', `施工電梯加節 ${add} 節`);
  w.log(`施工電梯 ${hoist.b} 安排吊裝標準節加高（+${add} 節，目標 ${hoist.mastSections + add} 節）`, 'order', { e: hoist.id, b: hoist.b });
  return op;
}

// ------------------------------------------------------------------ planner (2 Hz)
export function craneWP(w: World, b: Building, kind: WP['kind'], lv: number): WP | undefined {
  for (const id of b.wps) { const wp = w.wps[id]; if (wp.kind === kind && wp.lv === lv) return wp; }
  return undefined;
}
/** Concrete age (game minutes) of a slab level: since its last element was cast. */
function slabAge(w: World, b: Building, lv: number): number {
  let t = -Infinity;
  for (const e of b.elems) if ((e.t === 'slab' || e.t === 'beam') && e.lv === lv) { if (!(e.st & 4)) return -1; t = Math.max(t, e.pourT); }
  return t === -Infinity ? -1 : w.gm - t;
}
/** Why the crane is not jacking although the structure needs it (for the UI), set by the planner. */
export function updateCraneWorks(w: World) {
  const tc = towerCrane(w);
  if (!tc) return;
  deliverParts(w, tc);
  planPartUnloads(w, tc);
  if (tc.op) return;
  if (tc.dismantled) return;
  if (!tc.operational()) {
    if (w.site.crane.erect && (tc.foundSt >= 5 || w.workers().some((k) => !k.removed && !k.dismissed))) startErect(w, tc);
    return;
  }
  const c = w.site.crane;
  const host = c.host ? w.bmap[c.host] : undefined;
  // P4 dismantling: once every structure, facade, roof & exterior scaffold is complete and no external lifts remain
  if (craneReadyToLeave(w)) {
    const outWp = host ? craneWP(w, host, 'craneOut', host.top) : undefined;
    if (outWp && outWp.state === 'ready') { outWp.state = 'active'; outWp.t0 = w.gm; }
    if (c.type === 'climb' && host) { startClimbDismantle(w, tc, host); return; }
    const freeMaxSec = Math.floor((TC.freeMax - tc.baseY) / TC.section + 1e-6);
    const topTie = tc.ties.filter((t) => t.st === TIE_DONE).sort((a, b) => b.lv - a.lv)[0];
    if (topTie && host && tc.sections <= freeMaxSec) { startUntie(w, tc, host, topTie.lv); return; }
    if (tc.sections > 4) {
      const floorSec = topTie ? freeMaxSec : 4;
      const target = Math.max(floorSec, tc.sections - 6);
      startLower(w, tc, target);
      return;
    }
    startDismantle(w, tc, host);
    return;
  }
  // ties first: as soon as the slab has set and its concrete is strong enough (the scaffold above waits for it)
  if (host && c.type === 'tied') {
    for (const lv of c.ties) {
      const rec = tc.ties.find((t) => t.lv === lv);
      if (rec?.st === TIE_DONE) continue;
      const wp = craneWP(w, host, 'craneTie', lv);
      if (!wp || wp.state === 'locked' || wp.state === 'done') break;
      const age = slabAge(w, host, lv);
      if (age < TC.tieCure) { wp.block = 'curing'; break; }
      wp.state = 'active'; wp.t0 = w.gm; wp.block = '';
      startTie(w, tc, host, lv);
      return;
    }
  }
  if (c.type === 'climb') {
    const ct = climbTarget(w, tc);
    tc.block = ct.blocked;
    if (host && ct.nextLv >= 0) { startClimb(w, tc, host, ct.nextLv, ct.topLv); return; }
  } else {
    const j = jackTarget(w, tc);
    tc.block = j.blocked;
    if (j.n > tc.sections) { startJack(w, tc, j.n); return; }
  }
  // P4 hoist mast extension: hoist `hmast` sections one by one when a building's structure has outgrown its hoist mast
  for (const e of w.list) {
    if (e.kind !== 'hoist' || e.removed) continue;
    const ho = e as Hoist;
    const hb = w.bmap[ho.b];
    if (!hb) continue;
    const needSec = hoistSectionsFor(hb, Math.max(0, hb.structureTop()));
    if (ho.mastSections > 0 && needSec > ho.mastSections) {
      const topY = hb.levelY(0) + needSec * HOIST.sectionHeight;
      if (tc.slewY >= topY + TC.hoistClear - 1.5) {
        startHoistJack(w, tc, ho, needSec - ho.mastSections);
        return;
      }
    }
  }
}

// ------------------------------------------------------------------ operation engine
/** Is a break due (lunch, end of the day)? Work stops only with the mast bolted (at a `chk` step). */
function breakDue(w: World) {
  if (w.isLunch() || !w.isWorkTime()) return true;
  const m = w.clock.minOfDay;
  if (m < LUNCH_START_MIN && m > LUNCH_START_MIN - 30) return true;
  if (!w.settings.nightShift && m > WORK_END_MIN - 45) return true;
  return false;
}
/** The operation's lift task, if it is still on the board. */
const opLift = (w: World, op: CraneOp) => (op.lift ? w.tasks.get(op.lift) : undefined);

/** Advance the crane's operation by one step's worth of time. Returns true when it drove the crane's joints. */
export function runOp(w: World, tc: TowerCrane, dt: number): boolean {
  const op = tc.op!;
  const s = op.steps[op.i];
  if (!s) { tc.op = null; return false; }
  op.t += dt;
  const r = stepOp(w, tc, op, s, dt);
  if (r.done) { op.i++; op.t = 0; op.ph = 0; op.wait = ''; if (op.i >= op.steps.length) tc.op = null; }
  return r.drove;
}
const R = (done: boolean, drove = false) => ({ done, drove });

function stepOp(w: World, tc: TowerCrane, op: CraneOp, s: OpStep, dt: number): { done: boolean; drove: boolean } {
  switch (s.k) {
    case 'order': {
      if (op.ph === 0) {
        let rodIdx = 0;
        for (const k of s.parts as PartKind[]) {
          const ri = k === 'rod' ? rodIdx++ : 0;
          newPart(tc, k, op.id, ri, k === 'rod' ? rodLen(w, tc, op.lv, ri) : 0);
        }
        const lead = (s.lead as number | undefined) ?? 35;
        op.eta = w.gm + lead + w.rng.range(0, lead > 20 ? 40 : 15);
        op.ph = 1;
      }
      const mine = tc.parts.filter((p) => p.op === op.id);
      op.wait = 'parts';
      return R(mine.every((p) => p.st === 'pad'));
    }
    case 'crew':
      hireCrew(w, op);
      op.wait = 'crew';
      return R(crewOnDuty(w, op));
    case 'chk': {
      // a break (or wind over the erection limit): everyone down to the ground and off duty until work can go on
      const stop = () => breakDue(w) || w.weather.wind >= WIND_JACK_LIMIT;
      if (op.ph === 0) {
        if (!stop()) return R(crewOnDuty(w, op));
        op.ph = 1; op.hold = false;
      }
      const why = w.weather.wind >= WIND_JACK_LIMIT && !breakDue(w) ? 'weather' : 'break';
      if (op.ph === 1) {
        op.wait = why;
        for (let r = 0; r < op.crew.length; r++) order(w, op, r, { s: 'wait' });
        if (!op.crew.every((_, r) => arrived(w, op, r))) return R(false);
        for (const id of op.crew) { const t = crewTaskOf(w, id); const wk = w.ent(id) as Worker | undefined; if (t) { w.tasks.complete(w, t); wk?.finishTask(w); } }
        op.ph = 2;
      }
      op.wait = why;
      if (stop()) return R(false);
      return R(crewOnDuty(w, op));
    }
    case 'hold':
      // stop taking lifts and wait for the one under way to finish
      if (windRewind(w, tc, op)) return R(false);
      op.hold = true;
      op.wait = 'craneBusy';
      return R(tc.taskId === 0 || opLift(w, op) !== undefined);
    case 'unhold':
      op.hold = false;
      return R(true);
    case 'up':
      // A to the +x deck by the introduction rails, B to the -z deck by the hydraulic pump, G to the pad
      if (windRewind(w, tc, op)) return R(false);
      order(w, op, ROLE.A, ST.deckX(1.0), 'idle');
      order(w, op, ROLE.B, ST.deckZ(0.4), 'idle');
      order(w, op, ROLE.G, { s: 'wait' }, 'idle');
      op.wait = 'crewMove';
      return R(arrived(w, op, ROLE.A) && arrived(w, op, ROLE.B));
    case 'down':
      for (let r = 0; r < op.crew.length; r++) order(w, op, r, { s: 'wait' });
      op.wait = 'crewMove';
      return R(op.crew.every((_, r) => arrived(w, op, r)));
    case 'leave': {
      for (let r = 0; r < op.crew.length; r++) order(w, op, r, { s: 'off' });
      const gone = op.crew.every((id) => { const wk = w.ent(id) as Worker | undefined; return !wk || wk.removed || !crewTaskOf(w, id); });
      return R(gone);
    }
    case 'end':
      return R(endOp(w, tc, op));
    case 'liftSec': return liftSection(w, tc, op, s);
    case 'handover': return handover(w, tc, op);
    case 'ihoist': {
      // the chain hoist on the introduction trolley raises the section up under the rails
      act(w, op, ROLE.A, 'signal');
      tc.insD = approach(tc.insD, HUNG_BOTTOM, JACK_V.hoist * dt);
      op.wait = 'jack';
      return R(Math.abs(tc.insD - HUNG_BOTTOM) < 1e-9);
    }
    case 'balance': {
      // jib locked over the introduction side, trolley out to the balance radius (the hung section on the other side)
      if (tc.taskId) return R(false);
      tc.rMin = TC.trolleyMin;
      const p = L2W(tc, 0, 14);
      const ok = tc.drive(dt, p.x, tc.slewY - TC.hookTop - 1.2, p.z, false);
      op.wait = 'jack';
      return R(ok, true);
    }
    case 'bolt': return bolt(w, tc, op, s, dt);
    case 'stroke': {
      // the cylinder pushes the cage and everything above it up the mast (a section once started is finished)
      s.p = s.p ?? 0;
      act(w, op, ROLE.B, 'pry'); act(w, op, ROLE.A, 'signal');
      const d = Math.min(CAGE.stroke - s.p, JACK_V.cyl * dt);
      s.p += d; tc.cyl += d; tc.slewY += d; tc.hookY += d;
      op.wait = 'jack';
      return R(s.p >= CAGE.stroke - 1e-9);
    }
    case 'retract': {
      // the cage rests on its pawls; the cylinder draws its foot up to the next step
      act(w, op, ROLE.B, 'pry');
      tc.cyl = approach(tc.cyl, 0, JACK_V.retract * dt);
      op.wait = 'jack';
      return R(tc.cyl === 0);
    }
    case 'insert': {
      // the section rolls along the rails into the gap
      if (op.ph === 0) { order(w, op, ROLE.A, ST.deckX(0.74), 'pry'); if (!arrived(w, op, ROLE.A)) return R(false); op.ph = 1; }
      tc.insR = approach(tc.insR, 0, JACK_V.roll * dt);
      op.wait = 'jack';
      return R(tc.insR === 0);
    }
    case 'seat': {
      // the section down onto the mast (3 cm), the hanger off, then the top down onto the section (60 cm)
      s.p = s.p ?? 0;
      if (s.p < 0.03) { const d = Math.min(0.03 - s.p, JACK_V.seat * dt); s.p += d; tc.insD += d; return R(false); }
      const target = slewHeight(tc.sections + 1, tc.baseY);
      const d = Math.min(tc.slewY - target, JACK_V.lower * dt);
      // the section now stands on the mast: it stays put while the top comes down onto it
      tc.slewY -= d; tc.insD -= d; tc.cyl = Math.max(0, tc.cyl - d); tc.hookY -= d;
      op.wait = 'jack';
      return R(tc.slewY - target < 1e-9);
    }
    case 'addSec':
      tc.sections++; tc.insK = 0; tc.insR = CAGE.introR; tc.insD = HANDOVER_BOTTOM;
      tc.slewY = slewHeight(tc.sections, tc.baseY);
      op.done++;
      return R(true);
    case 'tieUp': {
      if (windRewind(w, tc, op)) return R(false);
      const host = w.bmap[op.b], g = tieGeom(host, op.lv, tc.x, tc.z);
      order(w, op, ROLE.A, ST.mast(g.y - 1.3 - tc.baseY, -1, LADDER.z), 'idle');
      const r = bRect(host.def), pl = g.plates[0];
      order(w, op, ROLE.B, tieFloorSpot(host, g, r, pl), 'idle');
      order(w, op, ROLE.G, { s: 'wait' }, 'idle');
      op.wait = 'crewMove';
      return R(arrived(w, op, ROLE.A) && arrived(w, op, ROLE.B));
    }
    case 'liftTie': return liftTiePart(w, tc, op, s);
    case 'pull': {
      // drawn in to its fixing while the hook holds it (the slings lean)
      const L = opLift(w, op); if (!L) return R(true);
      act(w, op, ROLE.A, 'pry'); act(w, op, ROLE.B, 'pry');
      const d = L.d.pullTo as number;
      tc.pull = approach(tc.pull, d, 0.12 * dt);
      op.wait = op.kind === 'climb' ? 'climb' : 'tie';
      return R(Math.abs(tc.pull - d) < 1e-9);
    }
    case 'install': return install(w, tc, op);
    case 'tieBolt': {
      // collar bolts by A from inside the mast; rod pins and turnbuckles by B at the plates
      const host = w.bmap[op.b], g = tieGeom(host, op.lv, tc.x, tc.z), r = bRect(host.def);
      s.p = s.p ?? 0;
      act(w, op, ROLE.A, 'drill');
      if (s.p === 0) { order(w, op, ROLE.B, tieFloorSpot(host, g, r, g.plates[0]), 'drill'); if (arrived(w, op, ROLE.B)) { s.tt = (s.tt ?? 0) + dt; if (s.tt > 36) { s.p = 1; s.tt = 0; } } }
      else { order(w, op, ROLE.B, tieFloorSpot(host, g, r, g.plates[1]), 'drill'); if (arrived(w, op, ROLE.B)) { s.tt = (s.tt ?? 0) + dt; if (s.tt > 48) s.p = 2; } }
      op.wait = 'tie';
      if (s.p < 2) return R(false);
      const rec = tc.ties.find((t) => t.lv === op.lv); if (rec) rec.st |= TIE.bolted;
      return R(true);
    }
    // ---------------------------------------------------------------- P2: foundation & mobile crane erection
    case 'fDig': return foundStep(w, tc, op, s, dt, 1, 'laborer', 'dig', '塔吊基礎開挖', 60);
    case 'fPc': return foundStep(w, tc, op, s, dt, 2, 'concrete', 'pour', '塔吊基礎 PC 墊層', 40);
    case 'fRebar': return foundStep(w, tc, op, s, dt, 3, 'rebar', 'tie', '塔吊基礎鋼筋與預埋支腳', 100);
    case 'fPour': return foundStep(w, tc, op, s, dt, 4, 'concrete', 'pour', '塔吊基礎混凝土澆置', 80);
    case 'fCure': {
      if (op.ph === 0) {
        tc.foundSt = 4; tc.foundP = 1;
        tc.foundCureEnd = w.gm + CURE_RAFT;
        s.t0 = w.gm;
        w.log('塔吊基礎澆置完成，進入混凝土養護', 'info', { e: tc.id });
        op.ph = 1;
      }
      op.wait = 'curing';
      if (w.gm < tc.foundCureEnd) return R(false);
      tc.foundSt = 5; tc.foundP = 1;
      setFoundPit(w, tc, 0, SURF.concrete);
      w.log('塔吊基礎養護完成，準備組立塔吊', 'milestone', { e: tc.id });
      return R(true);
    }
    case 'mcIn': return erectMcIn(w, op);
    case 'slewTo': {
      // let the mobile crane finish parking its boom forward over its carrier before slewing the tower crane jib across
      const mc = op.mc ? w.ent(op.mc) as MobileCrane | undefined : undefined;
      if (mc && !mc.removed && mc.state === 'ready' && !mc.taskId && Math.abs(mc.slew) > 0.25) { op.wait = 'erect'; return R(false); }
      const target = erectSlew(tc, s.dir as 'jib' | 'cjib');
      const d = angleDiff(tc.slew, target);
      tc.slew = wrapAngle(tc.slew + Math.sign(d) * Math.min(Math.abs(d), 0.35 * dt));
      op.wait = 'erect';
      return R(Math.abs(angleDiff(tc.slew, target)) < 0.01, true);
    }
    case 'pinJib': return pinJibStep(w, tc, op, s, dt);
    case 'erectPart': return erectPartStep(w, tc, op, s);
    case 'erectBolt': return erectBoltStep(w, tc, op, s, dt);
    case 'mcOut': {
      const mc = op.mc ? w.ent(op.mc) as MobileCrane | undefined : undefined;
      if (mc && !mc.removed) {
        if (mc.taskId) { op.wait = 'erect'; return R(false); }
        mc.erectFor = 0;
        if (!mc.leaving) w.offHire(mc.id);
      }
      op.mc = 0;
      return R(true);
    }
    // ---------------------------------------------------------------- P3: internal climbing
    case 'climbCrew': return climbCrewStep(w, tc, op, s.lv as number);
    case 'liftClimb': return liftClimbPart(w, tc, op, s);
    case 'installClimb': return installClimbStep(w, tc, op, s);
    case 'climbBolt': {
      const host = w.bmap[op.b], lv = s.lv as number;
      const [spA, spB] = climbFloorSpots(host, tc, lv);
      order(w, op, ROLE.A, spA, 'drill'); order(w, op, ROLE.B, spB, 'drill');
      order(w, op, ROLE.G, { s: 'wait' }, 'idle');
      op.wait = 'climb';
      if (!arrived(w, op, ROLE.A) || !arrived(w, op, ROLE.B)) return R(false);
      s.tt = (s.tt ?? 0) + dt * w.workFactor();
      if (s.tt < 18) return R(false);
      const rec = tc.climbs.find((c) => c.lv === lv);
      if (rec) rec.st |= CLIMB_BIT.bolted;
      act(w, op, ROLE.A, 'idle'); act(w, op, ROLE.B, 'idle');
      return R(true);
    }
    case 'climbBalance': {
      if (tc.taskId) return R(false);
      tc.rMin = TC.trolleyMin;
      const p = L2W(tc, 0, 12);
      const ok = tc.drive(dt, p.x, tc.slewY - TC.hookTop - 1.0, p.z, false);
      op.wait = 'climb';
      return R(ok, true);
    }
    case 'climbStroke': {
      s.p = s.p ?? 0;
      const goal = (s.stepH as number) ?? CLIMB.stroke;
      act(w, op, ROLE.A, 'pry'); act(w, op, ROLE.B, 'signal');
      const d = Math.min(goal - s.p, JACK_V.cyl * dt);
      s.p += d; tc.cyl += d; tc.baseY += d; tc.slewY += d; tc.hookY += d;
      op.wait = 'climb';
      return R(s.p >= goal - 1e-9);
    }
    case 'climbRetract': {
      act(w, op, ROLE.A, 'pry'); act(w, op, ROLE.B, 'idle');
      tc.cyl = approach(tc.cyl, 0, JACK_V.retract * dt);
      op.wait = 'climb';
      return R(tc.cyl === 0);
    }
    case 'climbLock': {
      const host = w.bmap[op.b], lv = s.lv as number;
      act(w, op, ROLE.A, 'drill'); act(w, op, ROLE.B, 'drill');
      s.tt = (s.tt ?? 0) + dt * w.workFactor();
      op.wait = 'climb';
      if (s.tt < 14) return R(false);
      tc.climbLv = lv;
      tc.baseY = host.levelY(lv);
      tc.slewY = slewHeight(tc.sections, tc.baseY);
      tc.cyl = 0;
      op.done++;
      act(w, op, ROLE.A, 'idle'); act(w, op, ROLE.B, 'idle');
      return R(true);
    }
    case 'unboltClimb': {
      const host = w.bmap[op.b], lv = s.lv as number;
      const [spA, spB] = climbFloorSpots(host, tc, lv);
      order(w, op, ROLE.A, spA, 'drill'); order(w, op, ROLE.B, spB, 'drill');
      order(w, op, ROLE.G, { s: 'wait' }, 'idle');
      op.wait = 'climb';
      if (!arrived(w, op, ROLE.A) || !arrived(w, op, ROLE.B)) return R(false);
      s.tt = (s.tt ?? 0) + dt * w.workFactor();
      if (s.tt < 12) return R(false);
      const rec = tc.climbs.find((c) => c.lv === lv);
      if (rec) rec.st &= ~CLIMB_BIT.bolted;
      act(w, op, ROLE.A, 'idle'); act(w, op, ROLE.B, 'idle');
      return R(true);
    }
    case 'removeClimb': return removeClimbPart(w, tc, op, s);
    case 'clearClimbRec': {
      const lv = s.lv as number;
      tc.climbs = tc.climbs.filter((c) => c.lv !== lv);
      return R(true);
    }
    // ---------------------------------------------------------------- P4: reverse jacking, untie, dismantling, roof derrick & hoist mast
    case 'raiseDown': {
      // slight hydraulic lift (0.6 m) to clear the top section's joint spigots before rolling it out
      s.p = s.p ?? 0;
      act(w, op, ROLE.B, 'pry'); act(w, op, ROLE.A, 'signal');
      const goal = 0.6;
      const d = Math.min(goal - s.p, JACK_V.cyl * dt);
      s.p += d; tc.cyl += d; tc.slewY += d; tc.hookY += d;
      op.wait = 'lower';
      return R(s.p >= goal - 1e-9);
    }
    case 'eject': {
      if (op.ph === 0) {
        tc.sections = Math.max(1, tc.sections - 1);
        tc.insK = partCode('mast'); tc.insR = 0; tc.insD = HUNG_BOTTOM;
        op.ph = 1;
      }
      act(w, op, ROLE.A, 'pry');
      tc.insR = approach(tc.insR, CAGE.introR, JACK_V.roll * dt);
      op.wait = 'lower';
      return R(Math.abs(tc.insR - CAGE.introR) < 1e-9);
    }
    case 'lowerTop': {
      const target = slewHeight(tc.sections, tc.baseY);
      act(w, op, ROLE.B, 'pry'); act(w, op, ROLE.A, 'signal');
      const d = Math.min(tc.slewY - target, JACK_V.lower * dt);
      tc.slewY -= d; tc.hookY -= d; tc.cyl = Math.max(0, tc.cyl - d);
      op.wait = 'lower';
      return R(tc.slewY - target < 1e-9);
    }
    case 'lowerHoist': {
      act(w, op, ROLE.A, 'signal');
      tc.insD = approach(tc.insD, HANDOVER_BOTTOM, JACK_V.hoist * dt);
      op.wait = 'lower';
      return R(Math.abs(tc.insD - HANDOVER_BOTTOM) < 1e-9);
    }
    case 'dropSec': return dropSectionStep(w, tc, op);
    case 'untieBolt': {
      const host = w.bmap[op.b], g = tieGeom(host, op.lv, tc.x, tc.z), r = bRect(host.def);
      act(w, op, ROLE.A, 'drill');
      order(w, op, ROLE.B, tieFloorSpot(host, g, r, g.plates[0]), 'drill');
      op.wait = 'untie';
      if (!arrived(w, op, ROLE.B)) return R(false);
      s.tt = (s.tt ?? 0) + dt * w.workFactor();
      if (s.tt < 16) return R(false);
      const rec = tc.ties.find((t) => t.lv === op.lv);
      if (rec) rec.st &= ~TIE.bolted;
      return R(true);
    }
    case 'removeTie': return removeTiePartStep(w, tc, op, s);
    case 'clearTieRec': {
      const lv = s.lv as number;
      tc.ties = tc.ties.filter((t) => t.lv !== lv);
      return R(true);
    }
    case 'dismantleUnbolt': return dismantleUnboltStep(w, tc, op, s, dt);
    case 'dismantlePart': return dismantlePartStep(w, tc, op, s);
    case 'haulPad': return haulPadStep(w, tc, op, s);
    case 'fBreak': return breakFoundStep(w, tc, op, s, dt);
    case 'liftRoofCrane': return liftRoofCraneStep(w, tc, op, s);
    case 'installRoofCrane': return installRoofCraneStep(w, tc, op, s);
    case 'rcStrip': return rcStripStep(w, tc, op, s, dt);
    case 'rcDisassemble': return rcDisassembleStep(w, tc, op, s, dt);
    case 'rcCarryDown': return rcCarryDownStep(w, tc, op, s);
    case 'hoistCrew': return hoistCrewStep(w, tc, op, s);
    case 'liftHmast': return liftHmastStep(w, tc, op, s);
    case 'boltHmast': return boltHmastStep(w, tc, op, s, dt);
    default:
      return R(true);
  }
}

/** On the host's slab at the tie: inside the edge, opposite an anchor plate, facing out. */
function tieFloorSpot(b: Building, g: ReturnType<typeof tieGeom>, r: { x0: number; z0: number; x1: number; z1: number }, pl: P3): Station {
  const inset = 0.45;
  const x = g.ax === 2 ? r.x0 + inset : g.ax === 3 ? r.x1 - inset : pl.x;
  const z = g.ax === 0 ? r.z0 + inset : g.ax === 1 ? r.z1 - inset : pl.z;
  return { s: 'b', b: b.id, lv: g.lv, x, z, yaw: Math.atan2(g.nx, g.nz) };
}

/**
 * Wind over the erection limit before anything is on the hook: drop the lift and go back to the last safe point (the
 * `chk` before it), where the crew comes down and waits. Returns true when it rewound.
 */
function windRewind(w: World, tc: TowerCrane, op: CraneOp): boolean {
  if (w.weather.wind < WIND_JACK_LIMIT) return false;
  const L = opLift(w, op);
  const lifter = op.kind === 'erect' && op.mc ? (w.ent(op.mc) as MobileCrane | undefined) : tc;
  if (L && lifter && lifter.taskId === L.id && !['toPick', 'lowerPick', 'rigWait', ''].includes(lifter.lift.phase)) return false;
  let j = op.i; while (j > 0 && op.steps[j].k !== 'chk') j--;
  if (op.steps[j].k !== 'chk') return false;
  if (L) {
    const mine = lifter && lifter.taskId === L.id;
    // discard temporary air-spawned climbing part if wind aborted before pick-up
    if (L.d.toPad && L.d.part) tc.parts = tc.parts.filter((q) => !(q.id === L.d.part && q.st === 'air'));
    w.tasks.cancel(w, L);
    if (mine && lifter) { lifter.lift = { phase: '', t: 0 }; lifter.slingT = 0; lifter.slingPart = ''; lifter.slingLen = 0; }
  }
  op.lift = 0; op.hold = false;
  op.i = j; op.ph = 0; op.t = 0; op.wait = 'weather';
  for (let k = j; k < op.steps.length; k++) { delete op.steps[k].p; delete op.steps[k].tt; }
  return true;
}
/** Lift the next section from the pad to the handover point under the introduction rails (via straight in along them). */
function liftSection(w: World, tc: TowerCrane, op: CraneOp, s: OpStep): { done: boolean; drove: boolean } {
  op.wait = 'jack';
  if (windRewind(w, tc, op)) return R(false);
  if (op.ph === 0) {
    const p = tc.parts.find((q) => q.op === op.id && q.k === 'mast' && q.st === 'pad');
    if (!p) return R(true);
    const h = L2W(tc, 0, CAGE.introR), v = L2W(tc, 0, CAGE.beamEnd + 1.0);
    const bottom = tc.slewY - HANDOVER_BOTTOM;
    const t = w.tasks.add(w, {
      type: 'lift', prio: 30, kinds: ['towerCrane'], fixed: tc.id, x: p.x, z: p.z, zone: '', b: '', label: `吊標準節上頂升套架（第 ${op.done + 1}/${op.n} 節）`,
      d: { op: op.id, part: p.id, from: { type: 'point', x: p.x, y: p.y, z: p.z, yaw: p.yaw }, to: { type: 'point', x: h.x, y: bottom, z: h.z, yaw: wrapAngle(tc.jackDir) },
        via: { x: v.x, y: tc.slewY - TC.hookTop, z: v.z }, clearR: CAGE.beamEnd + 1.2, hold: 1, rig: ROLE.G, mat: '', units: 1, pk: p.k },
    });
    op.lift = t.id; op.ph = 1;
    const rs = rigSpot(w, tc, p);
    orderClear(w, op, ROLE.G, rs);
    void s;
  }
  const L = opLift(w, op);
  return R(!!L && tc.taskId === L.id && tc.lift.phase === 'held');
}
/** The crew hooks the section onto the introduction trolley; the crane lets go and clears. */
function handover(w: World, tc: TowerCrane, op: CraneOp): { done: boolean; drove: boolean } {
  op.wait = 'jack';
  const L = opLift(w, op);
  order(w, op, ROLE.G, { s: 'wait' }, 'idle');
  if (op.ph === 0) {
    act(w, op, ROLE.A, 'install');
    if (op.t < 3.0) return R(false);
    tc.insK = partCode('mast'); tc.insR = CAGE.introR; tc.insD = HANDOVER_BOTTOM;
    tc.loadPart = '';
    if (L) L.d.rel = 1;     // the crane lets go: its part record ends there (partDropped)
    op.ph = 1;
  }
  act(w, op, ROLE.A, 'idle');
  return R(!L);
}

/** Joints of one bolting round: per crew member, the corners in order (upper set, lower set). */
function boltPlan(set: string): { role: number; st: Station }[][] {
  const up = set !== 'low', low = set === 'both' || set === 'low';
  const a: { role: number; st: Station }[] = [], b: { role: number; st: Station }[] = [];
  if (low) { a.push({ role: 0, st: ST.corner(1, 1, true) }, { role: 0, st: ST.corner(1, -1, true) }); b.push({ role: 1, st: ST.corner(-1, -1, true) }, { role: 1, st: ST.corner(-1, 1, true) }); }
  if (up) { a.push({ role: 0, st: ST.corner(1, 1, false) }, { role: 0, st: ST.corner(1, -1, false) }); b.push({ role: 1, st: ST.corner(-1, -1, false) }, { role: 1, st: ST.corner(-1, 1, false) }); }
  return [a, b];
}
/** Bolting (or unbolting) a set of mast joints, each crew member going corner to corner with the impact wrench. */
function bolt(w: World, tc: TowerCrane, op: CraneOp, s: OpStep, dt: number): { done: boolean; drove: boolean } {
  op.wait = 'jack';
  const plan = boltPlan(s.set);
  s.p = s.p ?? plan.map(() => 0);
  s.tt = s.tt ?? plan.map(() => 0);
  const per = s.undo ? 2.2 : 3.2;     // s per joint
  let all = true;
  for (let r = 0; r < plan.length; r++) {
    const list = plan[r];
    if (s.p[r] >= list.length) { act(w, op, r, 'idle'); continue; }
    all = false;
    const j = list[s.p[r]];
    order(w, op, j.role, j.st, 'idle');
    if (!arrived(w, op, j.role)) continue;
    act(w, op, j.role, j.st.s === 'c' && j.st.x < 0 && j.st.z > 0 ? 'install' : 'drill');
    s.tt[r] += dt * w.workFactor();
    if (s.tt[r] >= per) { s.tt[r] = 0; s.p[r]++; }
  }
  return R(all);
}

/** Target pose (load bottom) for each tie part, its hanging offset and the pull that brings it home. */
function tieTarget(w: World, tc: TowerCrane, op: CraneOp, which: string) {
  const host = w.bmap[op.b], g = tieGeom(host, op.lv, tc.x, tc.z);
  // the building side of the mast is the collar's "A" half (mast-local -x when jackDir faces along the face)
  const toward = Math.atan2(-g.nx, -g.nz);              // heading from the crane toward the building
  const loc = unrot(tc.jackDir, -g.nx, -g.nz);           // building direction, mast-local
  const bottomC = g.y - COLLAR.h / 2;
  if (which === 'collarA' || which === 'collarB') {
    const sgn = which === 'collarA' ? 1 : -1;            // A: building side
    const fin = { x: loc.x * sgn * (COLLAR.half / 2), z: loc.z * sgn * (COLLAR.half / 2) };
    const hang = { x: loc.x * sgn * TC.trolleyAsm, z: loc.z * sgn * TC.trolleyAsm };
    const hw = L2W(tc, hang.x, hang.z);
    // the half's length runs across the tie direction, its open side (part-local +x) toward the mast axis
    const yaw = wrapAngle(toward + (sgn > 0 ? Math.PI / 2 : -Math.PI / 2));
    const pullYaw = wrapAngle(sgn > 0 ? toward + Math.PI : toward);
    const pullTo = TC.trolleyAsm - COLLAR.half / 2;
    let via: { x: number; y: number; z: number } | undefined;
    if (sgn < 0) {
      // the crane-side half passes the cage platforms further out, then comes in under them
      const vw = L2W(tc, loc.x * sgn * 3.4, loc.z * sgn * 3.4);
      via = { x: vw.x, y: tc.slewY - CAGE.height - 1.0, z: vw.z };
    }
    void fin;
    return { to: { x: hw.x, y: bottomC, z: hw.z, yaw }, via, pullTo, pullYaw, bit: which === 'collarA' ? TIE.collarA : TIE.collarB, kind: 'collar' as PartKind, ix: 0 };
  }
  const ix = Number(which.slice(3));
  const rod = g.rods[ix];
  const cx = (rod.a.x + rod.b.x) / 2, cz = (rod.a.z + rod.b.z) / 2;
  const yaw = Math.atan2(rod.b.x - rod.a.x, rod.b.z - rod.a.z);
  // lowered straight into place between the lug and the plate: its mast end passes outside the cage's corner post
  return {
    to: { x: cx, y: g.y - PART.rod.h / 2, z: cz, yaw }, via: undefined, pullTo: 0,
    pullYaw: Math.atan2(-g.nx, -g.nz), bit: [TIE.rod0, TIE.rod1, TIE.rod2][ix], kind: 'rod' as PartKind, ix,
  };
}
function liftTiePart(w: World, tc: TowerCrane, op: CraneOp, s: OpStep): { done: boolean; drove: boolean } {
  op.wait = 'tie';
  if (windRewind(w, tc, op)) return R(false);
  if (op.ph === 0) {
    const tg = tieTarget(w, tc, op, s.part);
    const p = tc.parts.find((q) => q.op === op.id && q.k === tg.kind && q.st === 'pad' && (tg.kind !== 'rod' || q.ix === tg.ix))
      ?? tc.parts.find((q) => q.op === op.id && q.k === tg.kind && q.st === 'pad');
    if (!p) return R(true);
    p.ix = tg.ix;
    const t = w.tasks.add(w, {
      type: 'lift', prio: 30, kinds: ['towerCrane'], fixed: tc.id, x: p.x, z: p.z, zone: '', b: op.b, label: `吊附著件 ${PART[p.k].label}`,
      d: { op: op.id, part: p.id, pk: p.k, from: { type: 'point', x: p.x, y: p.y, z: p.z, yaw: p.yaw }, to: { type: 'point', ...tg.to }, via: tg.via, hold: 1, rig: ROLE.G, mat: '', units: 1, pullTo: tg.pullTo, pullYaw: tg.pullYaw, bit: tg.bit },
    });
    op.lift = t.id; op.ph = 1;
    const rs = rigSpot(w, tc, p);
    orderClear(w, op, ROLE.G, rs);
  }
  const L = opLift(w, op);
  if (L && tc.taskId === L.id && tc.lift.phase === 'held') { tc.pullYaw = L.d.pullYaw; return R(true); }
  return R(!L);
}
/** The part is in place: it becomes part of the tie, the crane lets go. */
function install(w: World, tc: TowerCrane, op: CraneOp): { done: boolean; drove: boolean } {
  const L = opLift(w, op);
  if (op.ph === 0) {
    if (L) {
      act(w, op, ROLE.A, 'drill'); act(w, op, ROLE.B, 'drill');
      if (op.t < 5) return R(false);
      const rec = tc.ties.find((t) => t.lv === op.lv);
      if (rec) rec.st |= L.d.bit;
      tc.loadPart = '';
      L.d.rel = 1;
    }
    order(w, op, ROLE.G, { s: 'wait' }, 'idle');
    op.ph = 1;
  }
  act(w, op, ROLE.A, 'idle'); act(w, op, ROLE.B, 'idle');
  return R(!L);
}

// ------------------------------------------------------------------ P2: foundation & mobile crane erection helpers
/** Lower (or restore) the terrain vertices inside the tower crane foundation footprint as it is dug / cured. */
function setFoundPit(w: World, tc: TowerCrane, depth: number, surf: number) {
  const T = w.terrain;
  const x0 = tc.x - 2.6, x1 = tc.x + 2.6, z0 = tc.z - 2.6, z1 = tc.z + 2.6;
  const vx0 = Math.max(1, Math.ceil(x0 - LOT.x0)), vx1 = Math.min(127, Math.floor(x1 - LOT.x0));
  const vz0 = Math.max(1, Math.ceil(z0 - LOT.z0)), vz1 = Math.min(87, Math.floor(z1 - LOT.z0));
  for (let vz = vz0; vz <= vz1; vz++) for (let vx = vx0; vx <= vx1; vx++) T.h[vz * 129 + vx] = -depth;
  T.setSurfRect(tc.x - 3, tc.z - 3, tc.x + 3, tc.z + 3, surf);
  T.markDirty(vx0 - 1, vz0 - 1, vx1 + 1, vz1 + 1);
}
/** Two staggered ground spots along the south edge of the foundation pit, outside the foundation nav blocker. */
function foundSpots(tc: TowerCrane): { x: number; z: number; yaw: number }[] {
  return [
    { x: tc.x - 1.4, z: tc.z + 4.3, yaw: Math.atan2(1.4, -4.3) },
    { x: tc.x + 1.4, z: tc.z + 4.3, yaw: Math.atan2(-1.4, -4.3) },
  ];
}
/** Run one foundation build stage with up to 2 site workers of the matching trade standing around the pit. */
function foundStep(
  w: World, tc: TowerCrane, op: CraneOp, s: OpStep, dt: number,
  stage: number, trade: Trade, anim: string, label: string, workSec: number,
): { done: boolean; drove: boolean } {
  const spots = foundSpots(tc);
  if (op.ph === 0) {
    tc.foundSt = stage; tc.foundP = 0; s.p = 0; s.tasks = [];
    for (let k = 0; k < spots.length; k++) {
      const sp = spots[k];
      const t = w.tasks.add(w, {
        type: 'crane', prio: 14, kinds: ['worker'], trade, x: sp.x, z: sp.z, zone: '', b: '', label,
        d: { op: op.id, found: 1, go: { s: 'g', x: sp.x, z: sp.z, yaw: sp.yaw }, act: anim, at: 0 },
      });
      s.tasks.push(t.id);
    }
    op.ph = 1;
  }
  let working = 0;
  const ids = (s.tasks as number[]) ?? [];
  for (let k = 0; k < ids.length; k++) {
    let t = w.tasks.get(ids[k]);
    if (!t) {
      const sp = spots[k];
      t = w.tasks.add(w, {
        type: 'crane', prio: 14, kinds: ['worker'], trade, x: sp.x, z: sp.z, zone: '', b: '', label,
        d: { op: op.id, found: 1, go: { s: 'g', x: sp.x, z: sp.z, yaw: sp.yaw }, act: anim, at: 0 },
      });
      ids[k] = t.id;
    }
    if (t.state === 'assigned' || t.state === 'executing') {
      if (t.d.at === 1) working++;
    }
  }
  if (working > 0 && w.isWorkTime()) {
    s.p = Math.min(1, (s.p ?? 0) + (working * dt * w.workFactor()) / workSec);
    tc.foundP = s.p;
    if (stage === 1) setFoundPit(w, tc, 0.35 * tc.foundP, SURF.soil);
    op.wait = 'found';
  } else {
    op.wait = w.isWorkTime() ? 'noCrew' : 'break';
  }
  if ((s.p ?? 0) < 1) return R(false);
  for (const id of ids) {
    const t = w.tasks.get(id);
    if (t) {
      const wk = t.agent ? w.ent(t.agent) as Worker | undefined : undefined;
      w.tasks.complete(w, t);
      wk?.finishTask(w);
    }
  }
  tc.foundP = 1;
  return R(true);
}

/** Find or rent a mobile crane for erection and hold it on the erection stand `mcCrane`. */
function ensureErectMc(w: World, op: CraneOp): MobileCrane | undefined {
  if (op.mc) {
    const cur = w.ent(op.mc) as MobileCrane | undefined;
    if (cur && !cur.removed && !cur.leaving) { cur.erectFor = op.id; return cur; }
    op.mc = 0;
  }
  const existing = w.list.find((e) => e.kind === 'mobileCrane' && !e.removed && !(e as MobileCrane).leaving && !(e as MobileCrane).erectFor) as MobileCrane | undefined;
  const mc = existing ?? (w.deployMachine('mobileCrane') as MobileCrane | null) ?? undefined;
  if (mc) { mc.erectFor = op.id; mc.assignZone = ''; mc.home = 'mcCrane'; op.mc = mc.id; }
  return mc;
}
function erectMcIn(w: World, op: CraneOp): { done: boolean; drove: boolean } {
  const mc = ensureErectMc(w, op);
  op.wait = 'erectMc';
  return R(!!mc && mc.state === 'ready' && mc.zoneId === 'mcCrane');
}
/** Slewing angle during erection: 0.25 rad off the line from TC-1 to mcCrane so the jib/counter-jib passes ~4.9 m
 *  beside the mobile crane (all jib & ballast sections within 30 m reach and boom stays completely clear of the jib). */
function erectSlew(tc: TowerCrane, dir: 'jib' | 'cjib'): number {
  const z = zoneById.get('mcCrane')!.pose;
  const cx = z.x - Math.sin(z.yaw) * 2.2, cz = z.z - Math.cos(z.yaw) * 2.2;
  const th = Math.atan2(cx - tc.x, cz - tc.z);
  return wrapAngle(dir === 'jib' ? th + 0.35 : th + Math.PI + 0.35);
}
/** Ground jib pinning step (§5.1.4 step 5): erectors walk to the jib stack on the pad and pin the sections together. */
function pinJibStep(w: World, tc: TowerCrane, op: CraneOp, s: OpStep, dt: number): { done: boolean; drove: boolean } {
  op.wait = 'erect';
  const jibs = tc.parts.filter((q) => q.op === op.id && q.k === 'jib' && q.st === 'pad');
  const p = jibs[0];
  if (!p) return R(true);
  const spA = rigSpot(w, tc, p);
  const pr = padRect(w.site.crane);
  const candB: [number, number][] = [[p.x + 1.4, pr.z1 + 0.45], [p.x - 1.0, pr.z1 + 0.45], [spA.x, spA.z + 1.2], [spA.x + 1.2, spA.z]];
  const hitB = candB.find(([x, z]) => w.nav.passable(x, z, 0) && Math.hypot(x - spA.x, z - spA.z) > 0.8) ?? [spA.x + 1.0, spA.z];
  const spB = { x: hitB[0], z: hitB[1], yaw: Math.atan2(p.x - hitB[0], p.z - hitB[1]) };
  order(w, op, ROLE.A, { s: 'g', x: spA.x, z: spA.z, yaw: spA.yaw }, 'idle');
  order(w, op, ROLE.B, { s: 'g', x: spB.x, z: spB.z, yaw: spB.yaw }, 'idle');
  order(w, op, ROLE.G, { s: 'wait' }, 'idle');
  if (!arrived(w, op, ROLE.A) || !arrived(w, op, ROLE.B)) return R(false);
  act(w, op, ROLE.A, 'drill'); act(w, op, ROLE.B, 'drill');
  s.tt = (s.tt ?? 0) + dt * w.workFactor();
  if (s.tt < 16) return R(false);
  act(w, op, ROLE.A, 'idle'); act(w, op, ROLE.B, 'idle');
  return R(true);
}
/** Exact target world pose (bottom centre, yaw) where the mobile crane holds an erection part for bolting. */
function erectTarget(tc: TowerCrane, s: OpStep): { x: number; y: number; z: number; yaw: number } {
  const S = tc.slewY, sl = tc.slew;
  const along = (r: number) => ({ x: tc.x + Math.sin(sl) * r, z: tc.z + Math.cos(sl) * r });
  switch (s.part as PartKind) {
    case 'base': return { x: tc.x, y: tc.baseY, z: tc.z, yaw: tc.jackDir };
    case 'mast': return { x: tc.x, y: slewHeight(((s.sec as number) ?? tc.sections + 1) - 1, tc.baseY), z: tc.z, yaw: tc.jackDir };
    case 'cage': return { x: tc.x, y: S - CAGE.height, z: tc.z, yaw: tc.jackDir };
    case 'slew': return { x: tc.x, y: S, z: tc.z, yaw: sl };
    case 'cjib': return { ...along(-8.61), y: S + 0.70, yaw: sl };
    case 'ballast': {
      const rs = [-15.3, -14.63, -13.96, -13.29];
      return { ...along(rs[(s.ix as number) ?? 0] ?? -14.63), y: S + 0.625, yaw: wrapAngle(sl + Math.PI / 2) };
    }
    case 'jib': {
      const rs = [9.86, 28.9, 47.2];
      return { ...along(rs[(s.ix as number) ?? 0] ?? 9.86), y: S + 0.93, yaw: sl };
    }
    case 'hook': return { ...along(6.0), y: S - 0.47, yaw: sl };
    default: return { x: tc.x, y: S, z: tc.z, yaw: tc.jackDir };
  }
}
/** Mobile crane lifts the next erection part from the crane pad and holds it at the exact bolted pose. */
function erectPartStep(w: World, tc: TowerCrane, op: CraneOp, s: OpStep): { done: boolean; drove: boolean } {
  op.wait = 'erect';
  if (windRewind(w, tc, op)) return R(false);
  const mc = ensureErectMc(w, op);
  if (!mc || mc.state !== 'ready' || mc.zoneId !== 'mcCrane') { op.wait = 'erectMc'; return R(false); }
  if (op.ph === 0) {
    const k = s.part as PartKind;
    // pick the highest stacked part of this kind on the pad so we never pull a bottom jib out from under a top one
    const cands = tc.parts.filter((q) => q.op === op.id && q.k === k && q.st === 'pad');
    if (!cands.length) return R(true);
    const p = cands.reduce((a, b) => (b.y > a.y ? b : a), cands[0]);
    if (s.len) p.len = s.len as number;
    const to = erectTarget(tc, s);
    const t = w.tasks.add(w, {
      type: 'lift', prio: 30, kinds: ['mobileCrane'], fixed: mc.id, x: p.x, z: p.z, zone: '', b: '',
      label: `吊裝塔吊${PART[k].label}`,
      d: { op: op.id, part: p.id, pk: k, from: { type: 'point', x: p.x, y: p.y, z: p.z, yaw: p.yaw }, to: { type: 'point', ...to }, hold: 1, rig: ROLE.G, mat: '', units: 1 },
    });
    op.lift = t.id; op.ph = 1;
    const rs = rigSpot(w, tc, p);
    orderClear(w, op, ROLE.G, rs);
  }
  const L = opLift(w, op);
  return R(!!L && mc.taskId === L.id && mc.lift.phase === 'held');
}
/** Crew bolts the held erection part into place, reveals its ASM bit / mast section, and releases the mobile crane hook. */
function erectBoltStep(w: World, tc: TowerCrane, op: CraneOp, s: OpStep, dt: number): { done: boolean; drove: boolean } {
  op.wait = 'erect';
  const L = opLift(w, op);
  const mc = op.mc ? w.ent(op.mc) as MobileCrane | undefined : undefined;
  order(w, op, ROLE.G, { s: 'wait' }, 'idle');
  if (op.ph === 0) {
    const at = s.at as string;
    const fA: Station = { s: 'c', x: -0.65, y: 0, z: LADDER.topZ, ref: 'm', fx: 0, fz: 0 };
    const fB: Station = { s: 'c', x: 0.65, y: 0, z: LADDER.topZ, ref: 'm', fx: 0, fz: 0 };
    if (at === 'base') {
      order(w, op, ROLE.A, fA, 'idle'); order(w, op, ROLE.B, fB, 'idle');
    } else if (at === 'mast') {
      const y = Math.max(0.8, (((s.sec as number) ?? 2) - 1) * TC.section - 1.2);
      order(w, op, ROLE.A, ST.mast(y, 1, 0), 'idle'); order(w, op, ROLE.B, fB, 'idle');
    } else if (at === 'cage') {
      order(w, op, ROLE.A, ST.mast(Math.max(0.8, tc.sections * TC.section - 1.4), 1, 0), 'idle'); order(w, op, ROLE.B, fB, 'idle');
    } else {
      order(w, op, ROLE.A, ST.deckX(0.8), 'idle'); order(w, op, ROLE.B, ST.deckZ(0.4), 'idle');
    }
    if (!arrived(w, op, ROLE.A) || !arrived(w, op, ROLE.B)) return R(false);
    act(w, op, ROLE.A, 'drill'); act(w, op, ROLE.B, 'drill');
    s.tt = (s.tt ?? 0) + dt * w.workFactor();
    if (s.tt < 5) return R(false);
    if (s.sec) {
      tc.sections = Math.max(tc.sections, s.sec as number);
      tc.slewY = slewHeight(tc.sections, tc.baseY);
    }
    if (s.bit) tc.asm |= s.bit as number;
    if (at === 'hook') { tc.trolley = 6; tc.hookY = tc.slewY - 3; }
    if (mc) mc.loadPart = '';
    if (L) L.d.rel = 1;
    op.ph = 1;
  }
  act(w, op, ROLE.A, 'idle'); act(w, op, ROLE.B, 'idle');
  return R(!L);
}

// ------------------------------------------------------------------ P3: internal climbing helpers
/** Two staggered floor spots outside the opening guardrails on level `lv` of the host building. */
function climbFloorSpots(host: Building, tc: TowerCrane, lv: number): [Station, Station] {
  const r = bRect(host.def);
  const off = OPENING.half + OPENING.rail + 0.35; // 2.09 m from mast axis (outside guardrail, inside 3 m bay half-width)
  const xA = Math.max(r.x0 + 0.45, tc.x - off);
  const xB = Math.min(r.x1 - 0.45, tc.x + off);
  const z = Math.min(r.z1 - 0.45, Math.max(r.z0 + 0.45, tc.z));
  return [
    { s: 'b', b: host.id, lv, x: xA, z, yaw: Math.PI / 2 },
    { s: 'b', b: host.id, lv, x: xB, z, yaw: -Math.PI / 2 },
  ];
}
/** Clear exterior hoisting point north of the host building's climbing bay (r = 6.4 m from mast, clear of scaffold). */
function climbEdgePoint(host: Building, tc: TowerCrane, lv: number, k: PartKind): { x: number; y: number; z: number; yaw: number } {
  const r = bRect(host.def);
  const yOff = k === 'climb' ? CLIMB.beamH + 0.006 : 0.006;
  return { x: tc.x, y: host.levelY(lv) + yOff, z: r.z0 - 3.4, yaw: k === 'cbeam' ? Math.PI / 2 : 0 };
}
function climbCrewStep(w: World, tc: TowerCrane, op: CraneOp, lv: number): { done: boolean; drove: boolean } {
  if (windRewind(w, tc, op)) return R(false);
  const host = w.bmap[op.b];
  const [spA, spB] = climbFloorSpots(host, tc, lv);
  order(w, op, ROLE.A, spA, 'idle');
  order(w, op, ROLE.B, spB, 'idle');
  order(w, op, ROLE.G, { s: 'wait' }, 'idle');
  op.wait = 'crewMove';
  return R(arrived(w, op, ROLE.A) && arrived(w, op, ROLE.B));
}
function liftClimbPart(w: World, tc: TowerCrane, op: CraneOp, s: OpStep): { done: boolean; drove: boolean } {
  op.wait = 'climb';
  if (windRewind(w, tc, op)) return R(false);
  if (op.ph === 0) {
    const k: PartKind = s.part === 'climb' ? 'climb' : 'cbeam';
    const p = tc.parts.find((q) => q.op === op.id && q.k === k && q.st === 'pad')
      ?? tc.parts.find((q) => q.k === k && q.st === 'pad');
    if (!p) return R(true);
    p.op = op.id;
    const host = w.bmap[op.b], lv = s.lv as number;
    const edge = climbEdgePoint(host, tc, lv, k);
    const t = w.tasks.add(w, {
      type: 'lift', prio: 30, kinds: ['towerCrane'], fixed: tc.id, x: p.x, z: p.z, zone: '', b: op.b,
      label: `吊內爬件 ${PART[k].label}（${w.construction.levelName(host, lv)}）`,
      d: {
        op: op.id, part: p.id, pk: k,
        from: { type: 'point', x: p.x, y: p.y, z: p.z, yaw: p.yaw },
        to: { type: 'point', ...edge },
        hold: 1, rig: ROLE.G, mat: '', units: 1, pullTo: 2.0, pullYaw: 0,
      },
    });
    op.lift = t.id; op.ph = 1;
    const rs = rigSpot(w, tc, p);
    orderClear(w, op, ROLE.G, rs);
  }
  const L = opLift(w, op);
  if (L && tc.taskId === L.id && tc.lift.phase === 'held') { tc.pullYaw = L.d.pullYaw; return R(true); }
  return R(!L);
}
function installClimbStep(w: World, tc: TowerCrane, op: CraneOp, s: OpStep): { done: boolean; drove: boolean } {
  op.wait = 'climb';
  const L = opLift(w, op);
  if (op.ph === 0) {
    if (L) {
      act(w, op, ROLE.A, 'drill'); act(w, op, ROLE.B, 'drill');
      if (op.t < 4) return R(false);
      const lv = s.lv as number;
      let rec = tc.climbs.find((c) => c.lv === lv);
      if (!rec) { rec = { lv, st: 0 }; tc.climbs.push(rec); }
      rec.st |= s.bit as number;
      tc.loadPart = '';
      L.d.rel = 1;
    }
    order(w, op, ROLE.G, { s: 'wait' }, 'idle');
    op.ph = 1;
  }
  act(w, op, ROLE.A, 'idle'); act(w, op, ROLE.B, 'idle');
  return R(!L);
}
function removeClimbPart(w: World, tc: TowerCrane, op: CraneOp, s: OpStep): { done: boolean; drove: boolean } {
  op.wait = 'climb';
  if (windRewind(w, tc, op)) return R(false);
  const lv = s.lv as number, bit = s.bit as number;
  if (op.ph === 0) {
    const rec = tc.climbs.find((c) => c.lv === lv);
    if (!rec || !(rec.st & bit)) return R(true);
    const k: PartKind = s.part === 'climb' ? 'climb' : 'cbeam';
    const host = w.bmap[op.b];
    const edge = climbEdgePoint(host, tc, lv, k);
    const p = newPart(tc, k, op.id, 0, 0);
    p.st = 'air'; p.x = edge.x; p.y = edge.y; p.z = edge.z; p.yaw = edge.yaw;
    const to = padPose(w, k, p.slot);
    const t = w.tasks.add(w, {
      type: 'lift', prio: 30, kinds: ['towerCrane'], fixed: tc.id, x: edge.x, z: edge.z, zone: '', b: op.b,
      label: `拆運內爬件 ${PART[k].label}（${w.construction.levelName(host, lv)} → 堆置墊）`,
      d: {
        op: op.id, part: p.id, pk: k, toPad: 1, rmLv: lv, rmBit: bit,
        from: { type: 'point', ...edge },
        to: { type: 'point', ...to },
        rig: ROLE.A, mat: '', units: 1,
      },
    });
    op.lift = t.id; op.ph = 1;
  }
  const L = opLift(w, op);
  return R(!L);
}

// ------------------------------------------------------------------ P4: dismantling, roof derrick, haul-out & hoist mast helpers
/** Tower crane takes the ejected section off the introduction trolley and lowers it onto the crane pad. */
function dropSectionStep(w: World, tc: TowerCrane, op: CraneOp): { done: boolean; drove: boolean } {
  op.wait = 'lower';
  if (windRewind(w, tc, op)) return R(false);
  if (op.ph === 0) {
    const h = L2W(tc, 0, CAGE.introR);
    const bottom = tc.slewY - HANDOVER_BOTTOM;
    const p = newPart(tc, 'mast', op.id, 0, 0);
    p.st = 'air'; p.x = h.x; p.y = bottom; p.z = h.z; p.yaw = wrapAngle(tc.jackDir);
    const to = padPose(w, 'mast', p.slot);
    const t = w.tasks.add(w, {
      type: 'lift', prio: 30, kinds: ['towerCrane'], fixed: tc.id, x: h.x, z: h.z, zone: '', b: '',
      label: `吊下標準節至堆置墊（第 ${op.done + 1}/${op.n} 節）`,
      d: { op: op.id, part: p.id, pk: 'mast', toPad: 1, clearIns: 1, from: { type: 'point', x: h.x, y: bottom, z: h.z, yaw: p.yaw }, to: { type: 'point', ...to }, rig: ROLE.A, mat: '', units: 1 },
    });
    op.lift = t.id; op.ph = 1;
  }
  const L = opLift(w, op);
  if (L && tc.taskId === L.id && tc.lift.phase === 'hoist') tc.insK = 0;
  if (!L) { tc.insK = 0; op.done++; return R(true); }
  return R(false);
}

/** Tower crane removes one tie rod or collar half and sets it onto the crane pad. */
function removeTiePartStep(w: World, tc: TowerCrane, op: CraneOp, s: OpStep): { done: boolean; drove: boolean } {
  op.wait = 'untie';
  if (windRewind(w, tc, op)) return R(false);
  const tg = tieTarget(w, tc, op, s.part);
  if (op.ph === 0) {
    const rec = tc.ties.find((t) => t.lv === op.lv);
    if (!rec || !(rec.st & tg.bit)) return R(true);
    const p = newPart(tc, tg.kind, op.id, tg.ix, tg.kind === 'rod' ? rodLen(w, tc, op.lv, tg.ix) : 0);
    p.st = 'air'; p.x = tg.to.x; p.y = tg.to.y; p.z = tg.to.z; p.yaw = tg.to.yaw;
    const to = padPose(w, p.k, p.slot);
    const t = w.tasks.add(w, {
      type: 'lift', prio: 30, kinds: ['towerCrane'], fixed: tc.id, x: tg.to.x, z: tg.to.z, zone: '', b: op.b,
      label: `拆除附著件 ${PART[p.k].label}`,
      d: { op: op.id, part: p.id, pk: p.k, toPad: 1, rmTieLv: op.lv, rmTieBit: tg.bit, from: { type: 'point', ...tg.to }, to: { type: 'point', ...to }, rig: ROLE.A, mat: '', units: 1 },
    });
    op.lift = t.id; op.ph = 1;
  }
  return R(!opLift(w, op));
}

/** Crew unbolts the next dismantling part before the mobile crane lifts it down. */
function dismantleUnboltStep(w: World, tc: TowerCrane, op: CraneOp, s: OpStep, dt: number): { done: boolean; drove: boolean } {
  op.wait = 'dismantle';
  const at = s.at as string;
  const fA: Station = { s: 'c', x: -0.65, y: 0, z: LADDER.topZ, ref: 'm', fx: 0, fz: 0 };
  const fB: Station = { s: 'c', x: 0.65, y: 0, z: LADDER.topZ, ref: 'm', fx: 0, fz: 0 };
  if (at === 'base') { order(w, op, ROLE.A, fA, 'idle'); order(w, op, ROLE.B, fB, 'idle'); }
  else if (at === 'mast') {
    const y = Math.max(0.8, (((s.sec as number) ?? 2) - 1) * TC.section - 1.2);
    order(w, op, ROLE.A, ST.mast(y, 1, 0), 'idle'); order(w, op, ROLE.B, fB, 'idle');
  } else if (at === 'cage') {
    order(w, op, ROLE.A, ST.mast(Math.max(0.8, tc.sections * TC.section - 1.4), 1, 0), 'idle'); order(w, op, ROLE.B, fB, 'idle');
  } else {
    order(w, op, ROLE.A, ST.deckX(0.8), 'idle'); order(w, op, ROLE.B, ST.deckZ(0.4), 'idle');
  }
  order(w, op, ROLE.G, { s: 'wait' }, 'idle');
  if (!arrived(w, op, ROLE.A) || !arrived(w, op, ROLE.B)) return R(false);
  act(w, op, ROLE.A, 'drill'); act(w, op, ROLE.B, 'drill');
  s.tt = (s.tt ?? 0) + dt * w.workFactor();
  if (s.tt < 4) return R(false);
  act(w, op, ROLE.A, 'idle'); act(w, op, ROLE.B, 'idle');
  return R(true);
}

/** Mobile crane lifts one dismantled part from the standing crane down onto the crane pad. */
function dismantlePartStep(w: World, tc: TowerCrane, op: CraneOp, s: OpStep): { done: boolean; drove: boolean } {
  op.wait = 'dismantle';
  if (windRewind(w, tc, op)) return R(false);
  const mc = ensureErectMc(w, op);
  if (!mc || mc.state !== 'ready' || mc.zoneId !== 'mcCrane') { op.wait = 'erectMc'; return R(false); }
  if (op.ph === 0) {
    const k = s.part as PartKind;
    const from = erectTarget(tc, s);
    const p = newPart(tc, k, op.id, (s.ix as number) ?? 0, (s.len as number) ?? 0);
    p.st = 'air'; p.x = from.x; p.y = from.y; p.z = from.z; p.yaw = from.yaw;
    const to = padPose(w, k, p.slot);
    const t = w.tasks.add(w, {
      type: 'lift', prio: 30, kinds: ['mobileCrane'], fixed: mc.id, x: from.x, z: from.z, zone: '', b: '',
      label: `拆除吊下塔吊${PART[k].label}`,
      d: {
        op: op.id, part: p.id, pk: k, toPad: 1, rmAsm: (s.bit as number) ?? 0, rmSec: (s.sec as number) ?? 0,
        from: { type: 'point', ...from }, to: { type: 'point', ...to }, rig: ROLE.A, mat: '', units: 1,
      },
    });
    op.lift = t.id; op.ph = 1;
  }
  return R(!opLift(w, op));
}

/** Summon empty flatbed trucks to haul dismantled parts off the crane pad and out of the site (P4). */
function haulPadStep(w: World, tc: TowerCrane, op: CraneOp, s: OpStep): { done: boolean; drove: boolean } {
  op.wait = 'haul';
  const kindFilter = (s.kind as string) ?? 'all';
  const match = (p: PartRec) => p.st === 'pad' && (kindFilter === 'all' || (kindFilter === 'tie' ? (p.k === 'collar' || p.k === 'rod') : p.k === kindFilter));
  const pending = tc.parts.filter(match);
  const byMobile = !tc.operational();
  const mc = byMobile ? ensureErectMc(w, op) : undefined;
  const activeTruck = w.list.find((e) => e instanceof Flatbed && e.pickup && !e.pickupDone && !e.removed && e.phase !== 'leave') as Flatbed | undefined;
  if (!pending.length) {
    if (activeTruck) activeTruck.pickupDone = true;
    return R(true);
  }
  if (!activeTruck) {
    const ql = (k: string) => {
      const l = w.locks.get('z:' + k, 1);
      return l.holders.length + l.queue.length + w.list.filter((e) => e instanceof Flatbed && e.bay === k && e.phase === 'toSite').length;
    };
    const bay = byMobile ? 'unload2' : ql('unload') <= ql('unload2') ? 'unload' : 'unload2';
    if (ql(bay) > 0) return R(false);
    const f = new Flatbed();
    f.pickup = true; f.pickupDone = false; f.units = 0; f.order = -1; f.parts = []; f.bay = bay;
    f.name = `平板貨車（${PART[pending[0].k].label}）`;
    w.add(f); f.spawnAt(w, 'WN');
    w.inv.pay(w.gm, CRANE_FEE.truck, 'crane', '塔吊零件清運');
    s.loaded = 0; s.grp = '';
    return R(false);
  }
  if (activeTruck.phase !== 'unloading' || activeTruck.gate < 1) return R(false);
  if (opLift(w, op)) return R(false);
  if (byMobile && (!mc || mc.state !== 'ready' || mc.zoneId !== 'mcCrane')) { op.wait = 'erectMc'; return R(false); }
  // load one compatible batch onto this flatbed (up to BED_CAP[k] or 2 mixed small parts), then release it to depart
  const g0 = (s.grp as string) || GROUP(pending[0].k);
  const same = pending.filter((p) => GROUP(p.k) === g0);
  const loaded = (s.loaded as number) ?? 0;
  const cap = same.length ? (isUpright(same[0].k) ? 3 : BED_CAP[same[0].k] ?? 1) : 0;
  if (!same.length || loaded >= cap) {
    activeTruck.pickupDone = true;
    s.loaded = 0; s.grp = '';
    return R(false);
  }
  const p = same.reduce((a, b) => (b.y > a.y ? b : a), same[0]);
  p.op = op.id; p.bed = loaded;
  s.grp = g0; s.loaded = loaded + 1;
  const rs = rigSpot(w, tc, p);
  orderClear(w, op, ROLE.G, rs);
  const t = w.tasks.add(w, {
    type: 'lift', prio: 30, kinds: byMobile ? ['mobileCrane'] : ['towerCrane'], fixed: byMobile ? mc!.id : tc.id,
    x: p.x, z: p.z, zone: '', b: '', label: `裝車清運 ${PART[p.k].label}`,
    d: {
      op: op.id, part: p.id, pk: p.k, bed: p.bed,
      from: { type: 'point', x: p.x, y: p.y, z: p.z, yaw: p.yaw },
      to: { type: 'truck', id: activeTruck.id }, rig: ROLE.G, mat: '', units: 1,
    },
  });
  op.lift = t.id;
  return R(false);
}

/** Break out and clear the tower crane concrete foundation block after external/free-standing dismantling (P4). */
function breakFoundStep(w: World, tc: TowerCrane, op: CraneOp, s: OpStep, dt: number): { done: boolean; drove: boolean } {
  if (tc.foundSt <= 0) return R(true);
  const spots = foundSpots(tc);
  if (op.ph === 0) {
    tc.foundSt = 6; tc.foundP = 1; s.p = 0; s.tasks = [];
    for (const sp of spots) {
      const t = w.tasks.add(w, {
        type: 'crane', prio: 14, kinds: ['worker'], trade: 'laborer', x: sp.x, z: sp.z, zone: '', b: '', label: '塔吊基礎打除清運',
        d: { op: op.id, found: 1, go: { s: 'g', x: sp.x, z: sp.z, yaw: sp.yaw }, act: 'chip', at: 0 },
      });
      s.tasks.push(t.id);
    }
    op.ph = 1;
  }
  let working = 0;
  const ids = (s.tasks as number[]) ?? [];
  for (let k = 0; k < ids.length; k++) {
    let t = w.tasks.get(ids[k]);
    if (!t) {
      const sp = spots[k];
      t = w.tasks.add(w, {
        type: 'crane', prio: 14, kinds: ['worker'], trade: 'laborer', x: sp.x, z: sp.z, zone: '', b: '', label: '塔吊基礎打除清運',
        d: { op: op.id, found: 1, go: { s: 'g', x: sp.x, z: sp.z, yaw: sp.yaw }, act: 'chip', at: 0 },
      });
      ids[k] = t.id;
    }
    if ((t.state === 'assigned' || t.state === 'executing') && t.d.at === 1) working++;
  }
  if (working > 0 && w.isWorkTime()) {
    s.p = Math.min(1, (s.p ?? 0) + (working * dt * w.workFactor()) / 60);
    tc.foundP = Math.max(0.05, 1 - s.p);
    op.wait = 'dismantle';
  } else op.wait = w.isWorkTime() ? 'noCrew' : 'break';
  if ((s.p ?? 0) < 1) return R(false);
  for (const id of ids) {
    const t = w.tasks.get(id);
    if (t) { const wk = t.agent ? w.ent(t.agent) as Worker | undefined : undefined; w.tasks.complete(w, t); wk?.finishTask(w); }
  }
  tc.foundSt = 0; tc.foundP = 0;
  setFoundPit(w, tc, 0, SURF.dirt);
  return R(true);
}

/** Roof derrick base centre on the host building's roof slab (4.2 m west of the climbing opening). */
export function roofDerrickPos(host: Building, tc: TowerCrane): P3 {
  return { x: tc.x - 4.2, y: host.levelY(host.top), z: tc.z };
}
function liftRoofCraneStep(w: World, tc: TowerCrane, op: CraneOp, s: OpStep): { done: boolean; drove: boolean } {
  op.wait = 'dismantle';
  if (windRewind(w, tc, op)) return R(false);
  if (op.ph === 0) {
    const k = s.part as PartKind;
    const p = tc.parts.find((q) => q.op === op.id && q.k === k && q.st === 'pad');
    if (!p) return R(true);
    const host = w.bmap[op.b], rc = roofDerrickPos(host, tc);
    const to = { x: rc.x, y: rc.y + (k === 'rcBoom' ? 1.1 : 0.01), z: rc.z, yaw: Math.PI / 2 };
    const t = w.tasks.add(w, {
      type: 'lift', prio: 30, kinds: ['towerCrane'], fixed: tc.id, x: p.x, z: p.z, zone: '', b: op.b,
      label: `吊上屋面吊${PART[k].label}`,
      d: { op: op.id, part: p.id, pk: k, from: { type: 'point', x: p.x, y: p.y, z: p.z, yaw: p.yaw }, to: { type: 'point', ...to }, hold: 1, rig: ROLE.G, mat: '', units: 1 },
    });
    op.lift = t.id; op.ph = 1;
    const rs = rigSpot(w, tc, p);
    orderClear(w, op, ROLE.G, rs);
  }
  const L = opLift(w, op);
  return R(!!L && tc.taskId === L.id && tc.lift.phase === 'held');
}
function installRoofCraneStep(w: World, tc: TowerCrane, op: CraneOp, s: OpStep): { done: boolean; drove: boolean } {
  op.wait = 'dismantle';
  const L = opLift(w, op);
  if (op.ph === 0) {
    if (L) {
      act(w, op, ROLE.A, 'drill'); act(w, op, ROLE.B, 'drill');
      if (op.t < 4) return R(false);
      tc.rcSt = s.st as number;
      const host = w.bmap[op.b];
      tc.rcHookY = host.levelY(host.top) + 4.0;
      tc.rcSlew = Math.PI / 2;
      tc.loadPart = '';
      L.d.rel = 1;
    }
    order(w, op, ROLE.G, { s: 'wait' }, 'idle');
    op.ph = 1;
  }
  act(w, op, ROLE.A, 'idle'); act(w, op, ROLE.B, 'idle');
  return R(!L);
}
/** Roof derrick slews to the tower crane, detaches one part, slews north over the clear exterior drop zone and lowers it to the crane pad. */
function rcStripStep(w: World, tc: TowerCrane, op: CraneOp, s: OpStep, dt: number): { done: boolean; drove: boolean } {
  op.wait = 'dismantle';
  const host = w.bmap[op.b], roofY = host.levelY(host.top);
  const k = s.part as PartKind;
  const pickAz = Math.PI / 2;   // east toward mast from roof derrick at (tc.x - 4.2, tc.z)
  const dropAz = Math.PI;       // north over clear space outside A's north facade
  if (op.ph === 0) {
    const d = angleDiff(tc.rcSlew, pickAz);
    tc.rcSlew = wrapAngle(tc.rcSlew + Math.sign(d) * Math.min(Math.abs(d), 0.7 * dt));
    tc.rcHookY = approach(tc.rcHookY, roofY + 3.6, 3.5 * dt);
    if (Math.abs(angleDiff(tc.rcSlew, pickAz)) < 0.02 && Math.abs(tc.rcHookY - (roofY + 3.6)) < 0.08) op.ph = 1;
    return R(false, true);
  }
  if (op.ph === 1) {
    act(w, op, ROLE.A, 'drill'); act(w, op, ROLE.B, 'drill');
    s.tt = (s.tt ?? 0) + dt * w.workFactor();
    if (s.tt < 3.5) return R(false, true);
    if (s.bit) tc.asm &= ~(s.bit as number);
    if (s.sec) { tc.sections = Math.max(0, (s.sec as number) - 1); tc.slewY = tc.sections > 0 ? slewHeight(tc.sections, tc.baseY) : tc.baseY; }
    if (s.clv !== undefined) tc.climbs = tc.climbs.filter((c) => c.lv !== (s.clv as number));
    tc.rcPart = k; tc.rcLen = PART[k].len;
    act(w, op, ROLE.A, 'signal'); act(w, op, ROLE.B, 'idle');
    op.ph = 2;
    return R(false, true);
  }
  if (op.ph === 2) {
    const d = angleDiff(tc.rcSlew, dropAz);
    tc.rcSlew = wrapAngle(tc.rcSlew + Math.sign(d) * Math.min(Math.abs(d), 0.7 * dt));
    if (Math.abs(angleDiff(tc.rcSlew, dropAz)) < 0.02) op.ph = 3;
    return R(false, true);
  }
  if (op.ph === 3) {
    tc.rcHookY = approach(tc.rcHookY, 2.0, 5.5 * dt);
    if (tc.rcHookY <= 2.05) {
      tc.rcPart = ''; tc.rcLen = 0;
      const p = newPart(tc, k, op.id, 0, 0);
      const pos = padPose(w, k, p.slot);
      p.st = 'pad'; p.op = 0; p.x = pos.x; p.y = pos.y; p.z = pos.z; p.yaw = pos.yaw;
      op.ph = 4;
    }
    return R(false, true);
  }
  tc.rcHookY = approach(tc.rcHookY, roofY + 3.6, 5.5 * dt);
  if (Math.abs(tc.rcHookY - (roofY + 3.6)) < 0.08) { act(w, op, ROLE.A, 'idle'); return R(true, true); }
  return R(false, true);
}
function rcDisassembleStep(w: World, tc: TowerCrane, op: CraneOp, s: OpStep, dt: number): { done: boolean; drove: boolean } {
  op.wait = 'dismantle';
  act(w, op, ROLE.A, 'drill'); act(w, op, ROLE.B, 'drill');
  s.tt = (s.tt ?? 0) + dt * w.workFactor();
  if (s.tt < 8) return R(false);
  tc.rcSt = s.st as number;
  act(w, op, ROLE.A, 'idle'); act(w, op, ROLE.B, 'idle');
  return R(true);
}
/** Erector carries a disassembled roof-derrick piece from the roof down the construction hoist to the crane pad (P4 §5.5). */
function rcCarryDownStep(w: World, tc: TowerCrane, op: CraneOp, s: OpStep): { done: boolean; drove: boolean } {
  op.wait = 'dismantle';
  const host = w.bmap[op.b], role = ((s.ix as number) ?? 1) % 2 ? ROLE.A : ROLE.B;
  const wk = w.ent(op.crew[role]) as Worker | undefined;
  const pad = w.site.crane.pad ?? { x: 0, z: 6, yaw: 0 };
  if (op.ph === 0) {
    const [spA, spB] = climbFloorSpots(host, tc, host.top);
    order(w, op, role, role === ROLE.A ? spA : spB, 'pick');
    if (!arrived(w, op, role)) return R(false);
    if (wk) { wk.carry = 'scaffold'; wk.carryAmt = 1; }
    op.ph = 1;
    // (put down past the end of the row the crew waits in beside the pad, waitSpot: in the middle of it the carrier
    // had to stand where the second erector waits)
    orderClear(w, op, role, { x: pad.x + 2.6, z: pad.z + CRANE_PAD.d / 2 + 0.6, yaw: Math.PI });
    return R(false);
  }
  if (!arrived(w, op, role)) return R(false);
  if (wk) { wk.carry = ''; wk.carryAmt = 0; }
  const p = newPart(tc, 'rcPiece', op.id, 0, 0);
  const pos = padPose(w, 'rcPiece', p.slot);
  p.st = 'pad'; p.op = 0; p.x = pos.x; p.y = pos.y; p.z = pos.z; p.yaw = pos.yaw;
  return R(true);
}

/** Hoist mast extension steps (P4): crew to top floor, tower crane hoists `hmast` to mast top, crew bolts and extends. */
function hoistCrewStep(w: World, tc: TowerCrane, op: CraneOp, s: OpStep): { done: boolean; drove: boolean } {
  if (windRewind(w, tc, op)) return R(false);
  const host = w.bmap[s.b as string], r = bRect(host.def), acc = host.def.access;
  const lv = s.lv as number;
  order(w, op, ROLE.A, { s: 'b', b: host.id, lv, x: r.x1 - 0.55, z: acc.z - 0.6, yaw: Math.PI / 2 }, 'idle');
  order(w, op, ROLE.B, { s: 'b', b: host.id, lv, x: r.x1 - 0.55, z: acc.z + 0.6, yaw: Math.PI / 2 }, 'idle');
  order(w, op, ROLE.G, { s: 'wait' }, 'idle');
  op.wait = 'crewMove';
  return R(arrived(w, op, ROLE.A) && arrived(w, op, ROLE.B));
}
function liftHmastStep(w: World, tc: TowerCrane, op: CraneOp, s: OpStep): { done: boolean; drove: boolean } {
  op.wait = 'hoist';
  if (windRewind(w, tc, op)) return R(false);
  const ho = w.list.find((e) => e.kind === 'hoist' && !e.removed && (e as Hoist).b === s.b) as Hoist | undefined;
  if (!ho) return R(true);
  if (op.ph === 0) {
    const p = tc.parts.find((q) => q.op === op.id && q.k === 'hmast' && q.st === 'pad');
    if (!p) return R(true);
    const host = w.bmap[ho.b];
    const topY = host.levelY(0) + ho.mastSections * HOIST.sectionHeight;
    const to = { x: ho.x + HOIST.mastX, y: topY, z: ho.z, yaw: 0 };
    const t = w.tasks.add(w, {
      type: 'lift', prio: 30, kinds: ['towerCrane'], fixed: tc.id, x: p.x, z: p.z, zone: '', b: ho.b,
      label: `吊裝電梯標準節（第 ${op.done + 1}/${op.n} 節）`,
      d: { op: op.id, part: p.id, pk: 'hmast', from: { type: 'point', x: p.x, y: p.y, z: p.z, yaw: p.yaw }, to: { type: 'point', ...to }, hold: 1, rig: ROLE.G, mat: '', units: 1 },
    });
    op.lift = t.id; op.ph = 1;
    const rs = rigSpot(w, tc, p);
    orderClear(w, op, ROLE.G, rs);
  }
  const L = opLift(w, op);
  return R(!!L && tc.taskId === L.id && tc.lift.phase === 'held');
}
function boltHmastStep(w: World, tc: TowerCrane, op: CraneOp, s: OpStep, dt: number): { done: boolean; drove: boolean } {
  op.wait = 'hoist';
  const L = opLift(w, op);
  const ho = w.list.find((e) => e.kind === 'hoist' && !e.removed && (e as Hoist).b === s.b) as Hoist | undefined;
  order(w, op, ROLE.G, { s: 'wait' }, 'idle');
  if (op.ph === 0) {
    act(w, op, ROLE.A, 'drill'); act(w, op, ROLE.B, 'drill');
    s.tt = (s.tt ?? 0) + dt * w.workFactor();
    if (s.tt < 5) return R(false);
    if (ho) { ho.mastSections++; ho.j[2] = ho.mastSections; }
    tc.loadPart = '';
    if (L) L.d.rel = 1;
    op.done++;
    op.ph = 1;
  }
  act(w, op, ROLE.A, 'idle'); act(w, op, ROLE.B, 'idle');
  return R(!L);
}

function endOp(w: World, tc: TowerCrane, op: CraneOp): boolean {
  if (op.kind === 'jack') {
    w.log(`塔吊頂升完成：${tc.sections} 節，回轉面 ${tc.slewY.toFixed(1)} m`, 'milestone', { e: tc.id });
  } else if (op.kind === 'tie') {
    const host = w.bmap[op.b];
    const wp = craneWP(w, host, 'craneTie', op.lv);
    if (wp) w.construction.finishWP(w, wp);
    w.log(`塔吊附著完成：${host.def.name} ${w.construction.levelName(host, op.lv)}樓板邊梁`, 'milestone', { e: tc.id, b: host.id });
  } else if (op.kind === 'erect') {
    w.log(`塔吊組立完成：${tc.sections} 節，回轉面 ${tc.slewY.toFixed(1)} m，開始接手場內吊運並自升至工作高度`, 'milestone', { e: tc.id });
  } else if (op.kind === 'climb') {
    const host = w.bmap[op.b];
    w.log(`塔吊內爬完成：底座升至 ${host.def.name} ${w.construction.levelName(host, tc.climbLv)}，回轉面 ${tc.slewY.toFixed(1)} m`, 'milestone', { e: tc.id, b: host.id });
  } else if (op.kind === 'lower') {
    w.log(`塔吊降節完成：剩餘 ${tc.sections} 節（回轉面 ${tc.slewY.toFixed(1)} m）`, 'milestone', { e: tc.id });
  } else if (op.kind === 'untie') {
    const host = w.bmap[op.b];
    w.log(`塔吊附著拆除完成：${host.def.name} ${w.construction.levelName(host, op.lv)}樓板邊梁`, 'milestone', { e: tc.id, b: host.id });
  } else if (op.kind === 'dismantle') {
    tc.dismantled = true; tc.asm = 0; tc.sections = 0; tc.rcSt = 0; tc.rcPart = ''; tc.climbs = []; tc.ties = [];
    const host = op.b ? w.bmap[op.b] : undefined;
    const wp = host ? craneWP(w, host, 'craneOut', host.top) : undefined;
    if (wp) w.construction.finishWP(w, wp);
    w.log(`塔吊拆除與清運完成，已退場${host ? `（解鎖${host.def.name}收尾補孔／封口工項）` : ''}`, 'milestone', { e: tc.id, b: host?.id });
  } else if (op.kind === 'hoist') {
    const ho = w.list.find((e) => e.kind === 'hoist' && !e.removed && (e as Hoist).b === op.b) as Hoist | undefined;
    w.log(`施工電梯 ${op.b} 加節完成${ho ? `（共 ${ho.mastSections} 節）` : ''}`, 'milestone', { e: ho?.id ?? tc.id, b: op.b });
  }
  for (const id of op.crew) { const wk = w.ent(id) as Worker | undefined; if (wk && !wk.removed) { wk.dismissed = true; if (!wk.onSite) wk.removed = true; } }
  return true;
}

// ------------------------------------------------------------------ erector movement (worker mode 'c')
/** Zone of a crane-local position: +x deck, -z deck, inside the mast at the cage, the mast ladder / foundation. */
function zoneOf(x: number, z: number, ref: 'm' | 's'): 'x' | 'z' | 'i' | 'l' | 'f' {
  if (ref === 's') return x > 1.3 ? 'x' : z < -1.3 ? 'z' : 'i';
  return z > 1.2 ? 'f' : 'l';
}
type WPt = [number, number, number, number];   // x, y, z, ref (0 'm', 1 's')
/** Waypoints from a zone's position to the ladder line (same height), and back. */
function toLadder(x: number, y: number, z: number, ref: 'm' | 's'): WPt[] {
  const r = ref === 's' ? 1 : 0;
  switch (zoneOf(x, z, ref)) {
    case 'x': return [[CAGE.stand, y, LADDER.step, r], [0.55, y, LADDER.step, r], [0, y, LADDER.z, r]];
    case 'z': return [[LADDER.step, y, -CAGE.stand, r], [LADDER.step, y, -0.55, r], [0, y, LADDER.z, r]];
    case 'i': return [[0, y, LADDER.z, r]];
    case 'f': return [[0, 0, LADDER.topZ, 0], [0, 0, LADDER.inZ, 0], [0, 0, LADDER.z, 0]];
    default: return [[0, y, LADDER.z, r]];
  }
}
/** Path for an erector in the crane from where they are to a station (all crane-local). */
function cranePath(tc: TowerCrane, wk: Worker, go: Extract<Station, { s: 'c' }> | null): number[] {
  const cur = { x: wk.cx, y: wk.cy, z: wk.cz, ref: wk.cref };
  const out: WPt[] = [];
  const zc = zoneOf(cur.x, cur.z, cur.ref);
  const zt = go ? zoneOf(go.x, go.z, go.ref) : 'f';
  const sameLevel = go && cur.ref === go.ref && Math.abs(refY(tc, cur.y, cur.ref) - refY(tc, go.y, go.ref)) < 0.05;
  if (go && zc === zt && sameLevel && zc !== 'l') { out.push([go.x, go.y, go.z, go.ref === 's' ? 1 : 0]); return out.flat(); }
  // out to the ladder line (from the ground: in to the foundation ladder and up it first)
  if (zc === 'f' && cur.y < -0.01) out.push([0, GROUND, LADDER.footZ, 0], [0, 0, LADDER.footZ, 0]);
  if (go && zt === 'f') {
    // destination is on top of the foundation slab (e.g. bolting the base section before a mast exists)
    if (zc !== 'f') out.push(...toLadder(cur.x, cur.y, cur.z, cur.ref), [0, 0, LADDER.z, 0], [0, 0, LADDER.inZ, 0]);
    out.push([0, 0, LADDER.topZ, 0], [go.x, 0, go.z, 0]);
    return out.flat();
  }
  out.push(...toLadder(cur.x, cur.y, cur.z, cur.ref));
  // up / down the ladder to the target level (in mast terms)
  const yT = go ? refY(tc, go.y, go.ref) - tc.baseY : 0;
  out.push([0, yT, LADDER.z, 0]);
  if (!go) {
    // down at the foundation: out of the mast, across the top, down its ladder to the ground and out
    out.push([0, 0, LADDER.inZ, 0], [0, 0, LADDER.topZ, 0], [0, 0, LADDER.footZ, 0], [0, GROUND, LADDER.footZ, 0], [0, GROUND, LADDER.approachZ, 0]);
    return out.flat();
  }
  if (zt === 'l') { out.push([go.x, go.y, go.z, 0]); return out.flat(); }
  // into the target zone at that level (as positions relative to the slewing support)
  const yS = go.ref === 's' ? go.y : refY(tc, go.y, go.ref) - tc.slewY;
  const back = toLadder(go.x, yS, go.z, 's').reverse().slice(1).map(([x, y, z]) => [x, y, z, 1] as WPt);
  out.push([0, yS, LADDER.z, 1], ...back, [go.x, go.y, go.z, go.ref === 's' ? 1 : 0]);
  return out.flat();
}
/** World pose of an erector on the crane. */
export function crewPose(tc: TowerCrane, wk: Worker) {
  const p = L2W(tc, wk.cx, wk.cz);
  return { x: p.x, y: refY(tc, wk.cy, wk.cref), z: p.z };
}
/** Move along the crane path; returns true once there. */
function crewMove(w: World, tc: TowerCrane, wk: Worker, dt: number): boolean {
  while (wk.cpath.length) {
    const [x, y, z, rf] = wk.cpath;
    const ref = rf ? 's' : 'm';
    if (wk.cref !== ref) { wk.cy = refY(tc, wk.cy, wk.cref) - (ref === 's' ? tc.slewY : tc.baseY); wk.cref = ref; }
    const dx = x - wk.cx, dy = y - wk.cy, dz = z - wk.cz;
    const d = Math.hypot(dx, dy, dz);
    const vertical = Math.abs(dy) > Math.hypot(dx, dz);
    const v = (vertical ? LADDER_V : 1.6) * w.workFactor();
    const step = v * dt;
    if (d > step) {
      wk.cx += (dx / d) * step; wk.cy += (dy / d) * step; wk.cz += (dz / d) * step;
      wk.anim = vertical ? 'ladder' : 'walk';
      wk.speed = v;
      // on ladders face the rungs (the mast ladder on the +z face, the foundation ladder from outside), otherwise
      // the way they walk
      wk.yaw = vertical ? wrapAngle(tc.jackDir + (wk.cz > 1.5 ? Math.PI : 0)) : wrapAngle(tc.jackDir + Math.atan2(dx, dz));
      break;
    }
    wk.cx = x; wk.cy = y; wk.cz = z;
    wk.cpath = wk.cpath.slice(4);
    if (!wk.cpath.length) { wk.speed = 0; return true; }
  }
  const p = crewPose(tc, wk);
  wk.x = p.x; wk.y = p.y; wk.z = p.z;
  return wk.cpath.length === 0;
}
const atC = (wk: Worker, go: Extract<Station, { s: 'c' }>) => wk.mode === 'c' && wk.cref === go.ref && Math.hypot(wk.cx - go.x, wk.cy - go.y, wk.cz - go.z) < 0.01;

/** Walk on the ground to (x, z) exactly (Worker.goTo treats anything within 0.3 m as there already). */
function walkTo(w: World, wk: Worker, x: number, z: number): boolean {
  if (wk.mode === 'g' && Math.hypot(wk.x - x, wk.z - z) <= 0.3) { wk.steps = [{ k: 'g', pts: [x, z] }]; wk.pi = 0; return true; }
  return wk.goTo(w, { mode: 'g', x, z });
}
/** Worker executor for an erector's crane task (runWorkerTask 'crane'). */
export function crewTask(w: World, wk: Worker, t: Task, dt: number) {
  const tc = towerCrane(w);
  if (!tc) { w.tasks.complete(w, t); wk.finishTask(w); return; }
  const go = t.d.go as Station;
  if (wk.mode === 'c') {
    if (wk.cpath.length) { crewMove(w, tc, wk, dt); t.d.at = 0; return; }
    if (go.s === 'c') {
      if (atC(wk, go)) {
        const p = crewPose(tc, wk); wk.x = p.x; wk.y = p.y; wk.z = p.z;
        const f = L2W(tc, go.fx, go.fz);
        wk.yaw = Math.atan2(f.x - wk.x, f.z - wk.z);
        wk.anim = t.d.act || 'idle'; wk.speed = 0;
        t.d.at = 1;
        return;
      }
      t.d.at = 0;
      wk.cpath = cranePath(tc, wk, go);
      crewMove(w, tc, wk, dt);
      return;
    }
    // leaving the crane: down the foundation ladder and out to the approach point, then on the ground
    t.d.at = 0;
    const out = Math.abs(wk.cz - LADDER.approachZ) < 0.01 && Math.abs(wk.cx) < 0.01 && wk.cref === 'm' && wk.cy <= GROUND + 0.01;
    if (!out) { wk.cpath = cranePath(tc, wk, null); crewMove(w, tc, wk, dt); return; }
    const p = crewPose(tc, wk);
    wk.mode = 'g'; wk.x = p.x; wk.z = p.z; wk.updateY(w);
    return;
  }
  // a new station while walking on the ground: give up the old route (not a hoist ride or stairs under way)
  const gk = JSON.stringify(go);
  if (wk.moving && t.d.gk !== gk && wk.steps[0]?.k === 'g' && wk.mode === 'g') wk.steps = [];
  // held up by a machine within a few cm of where it stands by: it stands by there (the arrival check below; a
  // slow dozer pushing soil beyond the spot kept resetting the walker's own give-up time, Worker.move pauseT)
  if (wk.moving && go.s === 'wait' && wk.mode === 'g' && wk.pauseT > 1 && wk.steps.length === 1 && wk.steps[0].k === 'g') {
    const p = waitSpot(w, tc, (t.d.role as number) ?? 0);
    if (Math.hypot(wk.x - p.x, wk.z - p.z) < 0.35) { wk.steps = []; wk.pauseT = 0; }
  }
  if (wk.moving) { wk.move(w, dt); t.d.at = 0; return; }
  t.d.gk = gk;
  const ap = L2W(tc, 0, LADDER.approachZ);
  switch (go.s) {
    case 'c': {
      t.d.at = 0;
      if (wk.mode === 'b' || Math.hypot(wk.x - ap.x, wk.z - ap.z) > 0.05) {
        if (!walkTo(w, wk, ap.x, ap.z)) wk.anim = 'idle';
        return;
      }
      // in to the foundation ladder and up
      wk.mode = 'c'; wk.cx = 0; wk.cz = LADDER.approachZ; wk.cref = 'm'; wk.cy = GROUND;
      wk.cpath = cranePath(tc, wk, go);
      return;
    }
    case 'b':
      if (wk.mode === 'b' && wk.bId === go.b && wk.level === go.lv && Math.hypot(wk.x - go.x, wk.z - go.z) < 0.05) {
        wk.yaw = go.yaw; wk.anim = t.d.act || 'idle'; wk.speed = 0; t.d.at = 1; return;
      }
      t.d.at = 0;
      wk.goTo(w, { mode: 'b', b: go.b, level: go.lv, x: go.x, z: go.z });
      return;
    case 'g': case 'wait': {
      const p = go.s === 'g' ? go : { ...waitSpot(w, tc, (t.d.role as number) ?? 0), yaw: tc.jackDir + Math.PI };
      // (standing by needs no exact spot: the last few cm there could be held up for hours by a machine working
      // beyond it, src/sim/traffic.ts pedestrianCheck; a spot to work from does)
      if (wk.mode !== 'b' && Math.hypot(wk.x - p.x, wk.z - p.z) < (go.s === 'wait' ? 0.35 : 0.05)) {
        wk.yaw = p.yaw; wk.anim = t.d.act || 'idle'; wk.speed = 0; t.d.at = 1; return;
      }
      t.d.at = 0;
      walkTo(w, wk, p.x, p.z);
      return;
    }
    case 'off':
      w.tasks.complete(w, t); wk.finishTask(w);
      wk.dismissed = true;
      return;
  }
}

// ------------------------------------------------------------------ setup for scenarios
/** Put the crane into the state a site at this stage of construction has (scenario start). */
export function settleCrane(w: World, tc: TowerCrane) {
  const c = w.site.crane;
  tc.x = c.x; tc.z = c.z; tc.jackDir = c.jackDir; tc.ctype = c.type;
  tc.baseY = c.type === 'climb' ? tc.baseY : w.groundY(c.x, c.z) + TC.base;
  if (c.erect && c.type !== 'climb') {
    tc.foundSt = 0; tc.foundP = 0; tc.foundCureEnd = 0;
    tc.asm = 0; tc.sections = 0; tc.slewY = tc.baseY; tc.hookY = tc.baseY; tc.slew = erectSlew(tc, 'jib');
    tc.syncJ(); tc.snapshot();
    return;
  }
  tc.foundSt = 5; tc.foundP = 1; tc.foundCureEnd = 0; tc.asm = ASM_ALL;
  const host = c.host ? w.bmap[c.host] : undefined;
  if (host && c.type === 'climb') {
    tc.sections = CLIMB.sections;
    const need = needNow(w), stTop = host.structureTop();
    const lvs = climbLevels(host);
    let baseLv = 0;
    for (const lv of lvs) {
      if (lv > Math.max(0, stTop - CLIMB.storeys)) break;
      baseLv = lv;
      if (slewHeight(CLIMB.sections, host.levelY(lv)) >= need - 1e-6) break;
    }
    tc.climbLv = baseLv;
    tc.baseY = host.levelY(baseLv);
    tc.slewY = slewHeight(CLIMB.sections, tc.baseY);
    tc.climbs = [{ lv: baseLv, st: CLIMB_DONE }];
    if (baseLv + CLIMB.storeys <= stTop) tc.climbs.push({ lv: baseLv + CLIMB.storeys, st: CLIMB_DONE });
    tc.hookY = Math.min(tc.hookY, tc.slewY - TC.hookTop - 2);
    tc.syncJ();
    tc.snapshot();
    return;
  }
  if (host && c.type === 'tied') {
    for (const lv of c.ties) {
      if (lv > host.structureTop() - 1) continue;
      tc.ties.push({ lv, st: TIE_DONE });
      for (const k of ['tieAnchor', 'craneTie'] as const) for (const id of host.wps) {
        const wp = w.wps[id];
        if (wp.kind === k && wp.lv === lv && wp.state !== 'done') { wp.state = 'done'; wp.done = wp.items.length; wp.claim = wp.items.map(() => -1); wp.t0 = w.gm - 3000; wp.t1 = w.gm - 2900; for (const it of wp.items) host.elems[it].st |= 512; }
      }
    }
  }
  tc.sections = Math.max(10, Math.min(sectionLimit(w, tc), sectionsFor(needNow(w), tc.baseY)));
  tc.slewY = slewHeight(tc.sections, tc.baseY);
  tc.hookY = Math.min(tc.hookY, tc.slewY - TC.hookTop - 2);
  tc.syncJ();
  tc.snapshot();
}

// ------------------------------------------------------------------ explanations (read-only, for the UI)
/** What the crane's operation is doing now, in words (UI). */
export function opStatus(tc: TowerCrane): string {
  const op = tc.op; if (!op) return '';
  const s = op.steps[op.i];
  const sec = op.kind === 'jack' || op.kind === 'lower' || op.kind === 'hoist'
    ? `（第 ${Math.min(op.n, op.done + 1)}/${op.n} 節）`
    : op.kind === 'climb' && s?.k === 'climbStroke' ? `（衝程 ${s.ix}/${s.tot}）` : '';
  const what: Record<string, string> = {
    order: '等候零件運到', crew: '等候安裝隊進場', chk: '休息中（作業暫停）', hold: '等候目前吊運完成', up: '安裝隊爬上塔身',
    down: '安裝隊下塔', leave: '安裝隊離場', end: '收尾', liftSec: '吊標準節上引進軌道', handover: '標準節掛上引進小車',
    ihoist: '引進小車吊起標準節', balance: '迴轉鎖定、小車到平衡位置', bolt: s?.undo ? '拆接頭螺栓' : '鎖接頭螺栓',
    stroke: '油缸頂升', retract: '油缸收回、爬爪換位', insert: '標準節推入缺口', seat: '標準節落座', addSec: '標準節鎖固',
    tieUp: '安裝隊就位', liftTie: '吊附著件', pull: '附著件拉入定位', install: '附著件固定', tieBolt: '鎖附著框螺栓、附著桿插銷',
    fDig: '塔吊基礎開挖', fPc: '塔吊基礎 PC 墊層', fRebar: '塔吊基礎鋼筋籠與預埋支腳', fPour: '塔吊基礎混凝土澆置', fCure: '塔吊基礎養護中',
    mcIn: '等候移動式吊車就位', slewTo: '迴轉對位', pinJib: '地面插銷組裝吊臂段',
    erectPart: `吊裝${PART[s?.part as PartKind]?.label ?? '組立件'}`, erectBolt: '高空鎖固組立件', mcOut: '移動式吊車收機離場',
    climbCrew: '安裝隊前往爬升樓層', liftClimb: '吊裝爬升框／爬升梁', installClimb: '定位安裝爬升框／爬升梁',
    climbBolt: '楔緊爬升框與固定銷軸', climbBalance: '迴轉鎖定與平衡對位', climbStroke: '液壓缸頂升塔身',
    climbRetract: '油缸收回換步', climbLock: '新樓層承重鎖固', unboltClimb: '拆下層爬升框螺栓',
    removeClimb: '拆運下層爬升框／梁回堆置墊周轉', clearClimbRec: '下層開口淨空完成',
    raiseDown: '油缸微頂鬆脫頂節', eject: '標準節沿軌道推出', lowerTop: '油缸連續降低塔頂', lowerHoist: '引進小車下放標準節',
    dropSec: '吊下標準節至堆置墊', untieBolt: '拆除附著框與附著桿螺栓', removeTie: '吊下附著件至堆置墊', clearTieRec: '附著拆除完成',
    dismantleUnbolt: '高空拆解組立件螺栓', dismantlePart: `吊下${PART[s?.part as PartKind]?.label ?? '拆解件'}`,
    haulPad: '板車進場清運拆下零件', fBreak: '塔吊基礎打除與復原',
    liftRoofCrane: `吊上屋面吊${PART[s?.part as PartKind]?.label ?? '零件'}`, installRoofCrane: '屋頂組裝屋面吊',
    rcStrip: `屋面吊拆解${PART[s?.part as PartKind]?.label ?? '部件'}吊下地面`, rcDisassemble: '拆解屋面吊為人力搬運件',
    rcCarryDown: '拆解件經施工電梯運下', hoistCrew: '安裝隊就位電梯頂層', liftHmast: '吊裝施工電梯標準節', boltHmast: '鎖固電梯標準節',
  };
  return `${OP_LABEL[op.kind]}${sec}：${what[s?.k ?? ''] ?? s?.k ?? ''}`;
}
/** Wait reason labels used by the UI (kept here next to the rules that produce them). */
export const CRANE_WAIT: Record<string, string> = {
  craneOp: '塔吊作業中停吊', craneLow: '塔吊高度不足（等候頂升）', craneDown: '塔吊未組立', overload: '超出額定起重量',
  needTie: '需先安裝附著才能再頂升', needSlab: '需等上層樓板澆置並養護達標才能內爬',
  parts: '等候塔吊零件運到', crew: '等候塔吊安裝隊', break: '安裝隊休息中', craneBusy: '等候目前吊運完成',
  crewMove: '安裝隊移動中', jack: '頂升中', tie: '附著安裝中', climb: '內爬作業中',
  lower: '塔吊降節中', untie: '附著拆除中', dismantle: '塔吊拆除中', haul: '等候零件清運板車', hoist: '施工電梯加節中',
  found: '塔吊基礎施工中', erectMc: '等候移動式吊車進場就位', erect: '塔吊組立吊裝中',
};
export { CLIMB };
