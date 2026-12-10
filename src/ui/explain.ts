// Read-only explanations of what the simulation is doing, why it waits and what comes next.
import { display, t as tr } from '../i18n/index.ts';
import type { World } from '../sim/world.ts';
import type { Entity } from '../sim/entity.ts';
import type { Vehicle } from '../sim/vehicle.ts';
import type { Worker } from '../sim/agents/worker.ts';
import type { Hoist } from '../sim/agents/hoist.ts';
import { WPS, type WP, type Building } from '../sim/building.ts';
import { lockLabel } from '../sim/locks.ts';
import { zoneById } from '../sim/layout.ts';
import { pathOf } from '../render/navOverlay.ts';
import { WAIT_LABEL, STATE_LABEL } from './labels.ts';
import type { Task } from '../sim/tasks.ts';
import { liftEnds, type MobileCrane, type TowerCrane } from '../sim/agents/cranes.ts';
import { OP_LABEL, liftRefusal, opStatus, towerCrane } from '../sim/craneWorks.ts';

export const lockName = (w: World, key: string) => lockLabel(key, (id) => w.ent(id)?.name, tr, display);
const live = (w: World, id: number) => { const e = w.ent(id); return e && !e.removed ? e : undefined; };
/** Wait reasons that are part of the work (a truck being loaded), not waiting. */
export const NOT_WAITING = new Set(['', 'loading', 'unloading']);

/** What an entity is doing, in words (its task, else its state). */
export function activityText(w: World, e: Entity): string {
  const t = e.taskId ? w.tasks.get(e.taskId) : undefined;
  if (!t && e.kind === 'towerCrane' && (e as TowerCrane).op) return opStatus(e as TowerCrane);
  return t ? t.label : STATE_LABEL[e.state] ?? e.state;
}

export const doing = (w: World, e: Entity) => display(activityText(w, e));

/**
 * The tower crane's own works holding its lifts (docs/TOWER_CRANE.md §5.2), e.g. 「塔吊頂升加節中（第 2/3 節），停吊」;
 * '' while it takes lifts.
 */
export function craneHold(w: World): string {
  const tc = towerCrane(w);
  if (!tc) return '';
  if (tc.dismantled) return tr('塔吊已拆除退場');
  if (!tc.operational()) return tc.asm ? tr('塔吊{0}中，尚不能吊運', tc.op ? display(OP_LABEL[tc.op.kind]) : tr('組立')) : tr('塔吊尚未組立');
  const op = tc.op;
  if (!op?.hold) return '';
  const sec = op.kind === 'jack' || op.kind === 'lower' || op.kind === 'hoist' ? tr('（第 {0}/{1} 節）', Math.min(op.n, op.done + 1), op.n) : '';
  return tr('塔吊{0}中{1}，停吊', display(OP_LABEL[op.kind]), sec);
}

/**
 * Why a pending lift task is not being dispatched right now (read-only derivation, docs/TOWER_CRANE.md §8):
 * 'craneOp', 'craneLow', 'craneDown', 'overload', or 'craneBusy'.
 */
export function liftWait(w: World, t: Task): string {
  const tc = towerCrane(w);
  const ends = liftEnds(w, t, t.d.units || 1, 'tower');
  const tcReason = tc ? liftRefusal(w, tc, t, ends) : 'craneDown';
  if (!tcReason) return 'craneBusy';
  // if a mobile crane on site can take this lift instead, it is only queued for a crane
  if (!t.d.op && t.kinds.includes('mobileCrane')) {
    for (const e of w.list) {
      if (e.kind === 'mobileCrane' && !e.removed && (e as MobileCrane).canTake(w, t)) return 'craneBusy';
    }
  }
  return tcReason;
}

/** Where an entity is, in words. */
export function whereIs(w: World, e: Entity): string {
  if (e.kind === 'worker') {
    const k = e as Worker;
    if (!k.onSite) return tr('未到場');
    if (k.mode === 'c') return tr('塔吊上（高 {0} m）', k.y.toFixed(1));
    return k.mode === 'b' && w.bmap[k.bId] ? tr('{0}棟 {1}', k.bId, display(w.construction.levelName(w.bmap[k.bId], k.level))) : tr('地面');
  }
  const v = e as Vehicle;
  if (v.offsite) return tr('場外');
  if (e.kind === 'towerCrane' || e.kind === 'hoist') return tr('固定設備');
  return v.zoneId ? display(zoneById.get(v.zoneId)?.label ?? v.zoneId) : tr('行駛中');
}

export interface QueueSpot { key: string; label: string; pos: number; of: number; holders: Entity[] }
/** The first FIFO lock `id` is queued for: which, its place in the queue, who holds the lock now. */
export function queueOf(w: World, id: number): QueueSpot | null {
  for (const key in w.locks.m) {
    const l = w.locks.m[key], i = l.queue.indexOf(id);
    if (i >= 0) return { key, label: lockName(w, key), pos: i + 1, of: l.queue.length, holders: l.holders.map((h) => live(w, h)).filter((x): x is Entity => !!x) };
  }
  return null;
}
/** Locks an entity holds (readable names). */
export const heldBy = (w: World, id: number) => Object.keys(w.locks.m).filter((k) => w.locks.m[k].holders.includes(id)).map((k) => lockName(w, k));

export interface Why {
  reason: string; label: string;
  /** Game minutes spent in this wait so far (-1 unknown: a task's wait, not the entity's own). */
  mins: number;
  /** The vehicle in the way (traffic). */
  blocker?: Entity;
  /** The lock it queues for. */
  queue?: QueueSpot | null;
  /** Its place among the people waiting for the hoist. */
  hoist?: { pos: number; of: number };
}
/** Why an entity is waiting (null when it is not). */
export function why(w: World, e: Entity): Why | null {
  const t = e.taskId ? w.tasks.get(e.taskId) : undefined;
  // waiting for a crane while the tower crane is held by its own works: say so
  const label = (r: string) => (r === 'craneBusy' || r === 'craneOp' ? craneHold(w) : '') || (display(WAIT_LABEL[r] ?? r));
  // going round the block to let someone by (Vehicle.goRound): for whom, and since when
  const rf = (e as Vehicle).roundFor;
  if (typeof rf === 'number' && rf) {
    const by = live(w, rf);
    return { reason: 'goRound', label: `${display(WAIT_LABEL.goRound)}${by ? tr('（讓 {0} 通過）', display(by.name)) : ''}`, mins: w.gm - (e as Vehicle).roundSince };
  }
  if (NOT_WAITING.has(e.wait)) {
    if (t?.wait && !NOT_WAITING.has(t.wait)) return { reason: t.wait, label: label(t.wait), mins: -1 };
    if (e.kind === 'flatbed' && e.wait === 'unloading') {
      const lt = w.tasks.list().find((x) => x.type === 'lift' && x.state === 'pending' && x.d.from?.type === 'truck' && x.d.from.id === e.id);
      if (lt) {
        const lw = liftWait(w, lt);
        if (lw !== 'craneBusy') return { reason: lw, label: label(lw), mins: e.waitOf === e.wait ? w.gm - e.waitSince : 0 };
      }
    }
    return null;
  }
  const out: Why = { reason: e.wait, label: label(e.wait), mins: e.waitOf === e.wait ? w.gm - e.waitSince : 0 };
  out.queue = queueOf(w, e.id);
  const v = e as Vehicle;
  if (typeof v.blocker === 'number' && v.blocker && v.blocker !== e.id && (v.blockT ?? 0) > 0.3) out.blocker = live(w, v.blocker);
  // a machine waiting for the vehicle standing where it would work (Loader.waitFor)
  const holder = (e as { waitFor?: number }).waitFor;
  if (!out.blocker && typeof holder === 'number' && holder) out.blocker = live(w, holder);
  if (e.kind === 'worker' && e.wait === 'hoist') {
    const h = w.hoistFor((e as Worker).bId) as Hoist | undefined, i = h ? h.reqs.findIndex((r) => r.w === e.id) : -1;
    if (h && i >= 0) out.hoist = { pos: i + 1, of: h.reqs.length };
  }
  if (e.kind === 'worker' && e.wait === 'elevator') {
    const ev = w.elevatorsFor((e as Worker).bId).find((el) => el.reqs.some((r) => r.w === e.id));
    const i = ev ? ev.reqs.findIndex((r) => r.w === e.id) : -1;
    if (ev && i >= 0) out.hoist = { pos: i + 1, of: ev.reqs.length };
  }
  return out;
}

/** Everyone waiting right now, longest first. */
export function waiting(w: World): { e: Entity; why: Why }[] {
  const out: { e: Entity; why: Why }[] = [];
  for (const e of w.list) {
    if (e.removed || !e.active || e.kind === 'car' || NOT_WAITING.has(e.wait)) continue;
    const y = why(w, e);
    if (y) out.push({ e, why: y });
  }
  return out.sort((a, b) => b.why.mins - a.why.mins || a.e.id - b.e.id);
}

/** What comes next for an entity, as a few short lines. */
export function next(w: World, e: Entity, showLocks = false): string[] {
  if (e.kind === 'worker') {
    const k = e as Worker, out: string[] = [];
    if (k.mode === 'c') {
      if (k.cpath.length) out.push(tr('沿塔身爬梯／平台移動'));
      else if (e.taskId) out.push(tr('塔吊作業：{0}', doing(w, e)));
      return out;
    }
    let b = k.mode === 'b' ? k.bId : '';
    for (const st of k.steps) {
      if (out.length >= 3) break;
      if (st.k === 'g') out.push(b ? tr('走到出入口') : tr('地面步行'));
      else if (st.k === 'b') out.push(tr('樓層內走到工作點'));
      else if (st.k === 'enter') { b = st.b; out.push(tr('進入 {0} 棟', st.b)); }
      else if (st.k === 'exit') { out.push(tr('走出建物')); b = ''; }
      else if (st.k === 'v') out.push(tr('{0}到 {1}', w.bmap[st.b]?.def.access.kind === 'hoist' ? tr('搭施工電梯') : tr('走樓梯'), display(w.construction.levelName(w.bmap[st.b], st.to))));
    }
    if (!out.length && e.taskId) out.push(tr('在工作點：{0}', doing(w, e)));
    return out;
  }
  const pv = pathOf(w, e);
  if (pv && pv.legs.length) {
    const out = pv.marks
      .filter((m) => m.kind !== 'end' && (showLocks || (m.kind !== 'acq' && m.kind !== 'rel')) && m.text)
      .slice(0, 3)
      .map((m) => m.text);
    const end = pv.marks.find((m) => m.kind === 'end');
    out.push(end?.text ? tr('目的地：{0}', end.text) : tr('前往目的地'));
    return out;
  }
  const v = e as Vehicle;
  if (v.zoneId) return [tr('停在 {0}', display(zoneById.get(v.zoneId)?.label ?? v.zoneId))];
  return [];
}

// ------------------------------------------------------------------ work packages
export interface WpWhy { deps: WP[]; block: string; minIn: number; cureIn: number }
/** What holds a work package back: unfinished prerequisites, its block reason, an earliest start still
 *  ahead (formwork stripping after curing), or the time left on a curing package. */
export function wpWhy(w: World, wp: WP): WpWhy {
  const deps = wp.deps.map((d) => w.wps[d]).filter((d) => d && d.state !== 'done');
  const cure = WPS[wp.kind].cat === 'cure' && wp.state === 'active' ? Math.max(0, wp.cureEnd - w.gm) : 0;
  return { deps, block: wp.block ? display(WAIT_LABEL[wp.block] ?? wp.block) : '', minIn: Math.max(0, wp.minT - w.gm), cureIn: cure };
}
/** Readable name of a work package: "柱模組立 6F 2區". */
export function wpName(w: World, wp: WP): string {
  const b = w.bmap[wp.b], spec = WPS[wp.kind];
  return `${display(spec.label)} ${display(w.construction.levelName(b, spec.stand(wp.lv, b.base, b.top)))}${b.def.zones > 1 ? ` ${tr('{0}區', wp.zn + 1)}` : ''}`;
}
/** A building's work packages under way or ready, and the ones that can start next. */
export function wpsOf(w: World, b: Building) {
  const all = b.wps.map((id) => w.wps[id]);
  const live = all.filter((x) => x.state === 'active' || x.state === 'ready');
  const upcoming = all.filter((x) => x.state === 'locked' && x.deps.every((d) => w.wps[d].state !== 'locked')).slice(0, 4);
  const curing = all.filter((x) => WPS[x.kind].cat === 'cure' && x.state === 'active');
  return { live, upcoming, curing };
}

// ------------------------------------------------------------------ locks
export interface LockRow { key: string; label: string; cap: number; holders: Entity[]; queue: Entity[] }
/** Every lock in use (held or queued for), zones first, then single-lane accesses, loading slots, the gate. */
export function lockRows(w: World): LockRow[] {
  const order = (k: string) => ['z', 'hold', 'lane', 'ramp', 'slot', 'junc', 'gate'].indexOf(k.split(':')[0]) + 1 || 9;
  return Object.keys(w.locks.m)
    .filter((k) => w.locks.m[k].holders.length || w.locks.m[k].queue.length)
    .sort((a, b) => order(a) - order(b) || a.localeCompare(b))
    .map((k) => {
      const l = w.locks.m[k];
      const ents = (ids: number[]) => ids.map((id) => live(w, id)).filter((x): x is Entity => !!x);
      return { key: k, label: lockName(w, k), cap: l.cap, holders: ents(l.holders), queue: ents(l.queue) };
    });
}
