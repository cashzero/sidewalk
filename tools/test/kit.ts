// Scenario test kit: composable starting states, a stepping runner with invariant checks and
// stuck detection, and behaviour-coverage recording (what states / transitions / work packages
// the tests actually exercised).
import { mkdirSync, writeFileSync } from 'node:fs';
import { World } from '../../src/sim/world.ts';
import { newGame, baseSite, addInfrastructure, placeMachine, addWorker, fillPads, completeWP, buildStatic } from '../../src/sim/scenario.ts';
import { WPS, type WPKind } from '../../src/sim/building.ts';
import { ITEM_FLAG } from '../../src/sim/construction.ts';
import { MAP, SIM_DT, TS, type Trade } from '../../src/sim/config.ts';
import { zoneById } from '../../src/sim/layout.ts';
import type { Task } from '../../src/sim/tasks.ts';
import { Excavator, DumpTruck, Loader, Bulldozer, Roller } from '../../src/sim/agents/earthmovers.ts';
import { PumpTruck, Forklift } from '../../src/sim/agents/trucks.ts';
import { MobileCrane } from '../../src/sim/agents/cranes.ts';
import type { Vehicle } from '../../src/sim/vehicle.ts';
import { CAGE, TC, slewHeight } from '../../src/sim/craneGeometry.ts';
import { topTieY, towerCrane } from '../../src/sim/craneWorks.ts';
import { floorNeed } from '../../src/sim/craneSite.ts';

export const STEPS_PER_HOUR = 20 * 60 * TS;   // 20 Hz, TS sim seconds per game minute
export { newGame, completeWP };

// ------------------------------------------------------------------ scenario builders (in src/sim/scenario.ts)
export { greenfield, FULL_CREW, FULL_FLEET, type Crew, type Fleet, type GreenOpts } from '../../src/sim/scenario.ts';

/** Mark every work package of building `b` matching `pred` complete (optionally partially). */
export function progress(w: World, b: string, pred: (kind: WPKind, lv: number) => boolean, frac = 1) {
  for (const id of w.bmap[b].wps) { const wp = w.wps[id]; if (wp.state !== 'done' && pred(wp.kind, wp.lv)) completeWP(w, wp, frac, 3000); }
}
export const wpsOf = (w: World, b: string) => w.bmap[b].wps.map((id) => w.wps[id]);

// ------------------------------------------------------------------ behaviour coverage
export class Coverage {
  entityStates = new Map<string, number>();
  transitions = new Map<string, number>();
  taskTypes = new Map<string, number>();
  wpActive = new Set<string>(); wpDone = new Set<string>();
  events = new Map<string, number>();
  waits = new Map<string, number>();
  commands = new Map<string, number>();
  private inc(m: Map<string, number>, k: string, n = 1) { m.set(k, (m.get(k) ?? 0) + n); }
  sample(w: World) {
    for (const e of w.list) if (!e.removed) this.inc(this.entityStates, `${e.kind}:${e.state}`);
    for (const t of w.tasks.list()) this.inc(this.taskTypes, t.type);
    for (const id in w.wps) { const wp = w.wps[id]; if (wp.state === 'active') this.wpActive.add(`${wp.b}:${wp.kind}`); if (wp.state === 'done') this.wpDone.add(`${wp.b}:${wp.kind}`); }
    for (const [k, v] of Object.entries(w.stats.recentWaits())) if (v > 0) this.inc(this.waits, k);
  }
  transition(type: string, a: string, b: string) { this.inc(this.transitions, `${type}:${a}>${b}`); }
  event(kind: string) { this.inc(this.events, kind); }
  command(name: string) { this.inc(this.commands, name); }
  save(file: string) {
    mkdirSync(new URL('./.out/', import.meta.url), { recursive: true });
    const o = (m: Map<string, number>) => Object.fromEntries(m);
    writeFileSync(new URL(`./.out/${file}.json`, import.meta.url), JSON.stringify({
      entityStates: o(this.entityStates), transitions: o(this.transitions), taskTypes: o(this.taskTypes), wpActive: [...this.wpActive], wpDone: [...this.wpDone],
      events: o(this.events), waits: o(this.waits), commands: o(this.commands),
    }, null, 1));
  }
}
export const cov = new Coverage();

/** Player commands, recorded in coverage. */
export const cmd = {
  rent: (w: World, kind: string) => { cov.command('rent:' + kind); return w.deployMachine(kind); },
  offHire: (w: World, id: number) => { cov.command('offHire'); return w.offHire(id); },
  hire: (w: World, t: Trade) => { cov.command('hire:' + t); return w.hireWorker(t); },
  fire: (w: World, t: Trade) => { cov.command('fire:' + t); return w.dismissWorker(t); },
  pad: (w: World, m: Parameters<World['addPad']>[0], x: number, z: number) => { cov.command('pad'); return w.addPad(m, x, z); },
  road: (w: World, i: number, j: number) => { cov.command('road'); return w.earth.planRoad(w, i, j); },
  order: (w: World, m: Parameters<World['logistics']['order']>[1], units: number) => { cov.command('order:' + m); return w.logistics.order(w, m, units, false); },
  priority: (w: World, b: string, p: number) => { cov.command('priority'); w.bmap[b].priority = p; },
  zone: (w: World, id: number, z: string) => { cov.command('zone'); const e = w.ent(id); if (e) e.assignZone = z; },
  setting: <K extends keyof World['settings']>(w: World, k: K, v: World['settings'][K]) => { cov.command('setting:' + String(k)); w.settings[k] = v; },
};

// ------------------------------------------------------------------ invariants
// Task lifecycle (spec: Pending→Assigned→Travelling→Preparing→Executing→Completing→done).
// Several moves can happen inside one step, so states may be skipped; what must never happen is
// going backwards — except multi-leg tasks travelling again after preparing/executing, and
// release (→ pending) / cancel.
const RANK: Record<string, number> = { pending: 0, assigned: 1, travelling: 2, preparing: 3, executing: 4, completing: 5, done: 6 };
const BACK_OK = new Set(['preparing>travelling', 'executing>travelling']);
const legal = (a: string, b: string) => b === 'pending' || b === 'cancelled' || RANK[b] > RANK[a] || BACK_OK.has(`${a}>${b}`);
/** Tasks that legitimately run for many hours (continuous machine work, long pours). */
const LONG_TASKS = new Set(['dig', 'grade', 'pour', 'pourCrew', 'spread', 'backfill', 'compact', 'loadOut', 'pile', 'drivePile', 'crane']);

export interface RunReport { violations: string[]; stuck: string[]; hours: number }
export interface RunOpts { until?: (w: World) => boolean; checkEvery?: number; stuckHours?: number; onHour?: (w: World, h: number) => void }

const holdSeen = new WeakMap<World, { op: number; tasks: Set<number> }>();
/**
 * Task churn: how many tasks of a type each agent finished or dropped in each game hour, kept across run() calls (a
 * test stepping a quarter hour at a time must not split a loop into harmless-looking pieces). Normal work stays
 * under ~10 an hour for any one agent; an agent taking a task and finishing it straight away because it cannot do
 * it (the loader's backfill with no scoop point, 2026-12) does it hundreds of times an hour, silently.
 */
const churn = new WeakMap<World, Map<string, number>>();
const CHURN_PER_HOUR = 60;
function invariants(w: World, out: Set<string>) {
  const bad = (s: string) => { if (out.size < 200) out.add(s); };
  for (const e of w.list) {
    if (e.removed) continue;
    if (![e.x, e.y, e.z, e.yaw].every(Number.isFinite)) bad(`NaN pose: ${e.kind} #${e.id} ${e.name}`);
    if (e.x < MAP.x0 - 20 || e.x > MAP.x1 + 20 || e.z < MAP.z0 - 20 || e.z > MAP.z1 + 20) bad(`out of map: ${e.kind} #${e.id} (${e.x.toFixed(1)},${e.z.toFixed(1)})`);
    if (e.taskId) {
      const t = w.tasks.get(e.taskId);
      if (!t) bad(`${e.kind} #${e.id} holds missing task ${e.taskId}`);
      else if (t.agent !== e.id) bad(`task ${t.id} (${t.type}) agent ${t.agent} ≠ holder ${e.kind} #${e.id}`);
      else if (e.kind === 'dumpTruck' && (e as { phase?: string }).phase === 'loading' && t.d.src === 'pit') {
        const pit = w.earth.pits[t.d.pit];
        if (pit && zoneById.get(pit.zone)?.lane && !(e as { held?: string[] }).held?.includes('slot:' + t.d.exc))
          bad(`${e.name} loading at pit ${t.d.pit} without holding slot:${t.d.exc}`);
      }
    }
  }
  for (const t of w.tasks.list()) {
    if (t.state !== 'pending' && t.agent) { const a = w.ent(t.agent); if (!a || a.removed) bad(`task ${t.id} (${t.type}) assigned to missing agent ${t.agent}`); else if (a.taskId !== t.id) bad(`task ${t.id} (${t.type}) agent ${a.kind} #${a.id} works on ${a.taskId}`); }
  }
  for (const s of Object.values(w.inv.stores)) for (const m in s.stock) {
    const v = s.stock[m as keyof typeof s.stock];
    if (v < -1e-6) bad(`negative stock ${m} in ${s.id}: ${v}`);
    if (s.reserved[m as keyof typeof s.reserved] < -1e-6) bad(`negative reservation ${m} in ${s.id}`);
  }
  if (!Number.isFinite(w.inv.cost) || w.inv.cost < 0) bad('cost record not finite');
  // the tower crane (docs/TOWER_CRANE.md §9): the top rides only between its seat and one jacking raise above it,
  // never higher than the free-standing / above-the-top-tie limits, no other lifts while its own works hold it, and no
  // lift to a floor the crane is not yet tall enough for
  const tc = towerCrane(w);
  if (tc && tc.asm) {
    const seat = slewHeight(tc.sections, tc.baseY);
    if (tc.slewY < seat - 1e-6 || tc.slewY > seat + CAGE.raise + 1e-6) bad(`tower crane top ${tc.slewY.toFixed(2)} off its mast (${tc.sections} sections, seat ${seat.toFixed(2)})`);
    if (tc.ctype !== 'climb' && seat > TC.freeMax + 1e-6) {
      const ty = topTieY(w, tc);
      if (ty === null) bad(`tower crane at ${seat.toFixed(1)} m above the free-standing limit without a tie`);
      else if (seat - ty > TC.aboveTieMax + 1e-6) bad(`tower crane mast ${(seat - ty).toFixed(1)} m above its top tie`);
    }
    const t = tc.taskId ? w.tasks.get(tc.taskId) : undefined;
    // a lift already under way when the hold began is finished first; no new one is taken while held
    if (tc.op?.hold) {
      let h = holdSeen.get(w);
      if (!h || h.op !== tc.op.id) { h = { op: tc.op.id, tasks: new Set(tc.taskId ? [tc.taskId] : []) }; holdSeen.set(w, h); }
      if (t && t.d.op !== tc.op.id && !h.tasks.has(t.id)) bad(`tower crane took lift ${t.id} "${t.label}" while held by its ${tc.op.kind}`);
    } else holdSeen.delete(w);
    if (t && !t.d.op && tc.lift.phase === 'toPick') for (const end of [t.d.from, t.d.to]) {
      const st = end?.type === 'store' ? w.inv.stores[end.id] : undefined;
      if (st?.kind === 'stage' && floorNeed(w.bmap[st.b], st.level) > tc.slewY + 1e-6) bad(`tower crane took a lift to ${st.b} level ${st.level} below the height it needs`);
    }
  }
  for (const id in w.wps) {
    const wp = w.wps[id];
    if (wp.state === 'ready' || wp.state === 'active' || wp.state === 'done')
      for (const d of wp.deps) if (w.wps[d].state !== 'done') bad(`${wp.b} ${wp.kind} L${wp.lv} Z${wp.zn} is ${wp.state} before dependency ${w.wps[d].kind} L${w.wps[d].lv} is done`);
    if (wp.state === 'done') {
      const spec = WPS[wp.kind];
      const flag = ITEM_FLAG[wp.kind];
      if (spec.cat === 'worker' && flag) for (const i of wp.items) { const e = w.bmap[wp.b].elems[i]; if ((e.st & flag) !== flag) { bad(`${wp.b} ${wp.kind} L${wp.lv} done but element ${i} lacks its flag`); break; } }
      if (spec.cat === 'pour') for (const i of wp.items) { const e = w.bmap[wp.b].elems[i]; const f = wp.kind === 'blinding' ? e.bFill : e.fill; if (f < 0.99) { bad(`${wp.b} ${wp.kind} L${wp.lv} done but element ${i} only ${(f * 100).toFixed(0)}% poured`); break; } }
    }
  }
}

/** Step the world for `hours` game hours, checking invariants, task transitions and stuck agents. */
export function run(w: World, hours: number, o: RunOpts = {}): RunReport {
  const viol = new Set<string>(), stuck = new Set<string>();
  const every = o.checkEvery ?? 20;
  const last = new Map<number, { s: string; type: string; since: number; agent: number }>();
  const moved = new Map<number, { x: number; z: number; t: number; task: number; lockSig?: string }>();
  const stuckS = (o.stuckHours ?? 4) * 60 * TS;   // sim seconds
  let prog = w.overallProgress();
  const tb = w.tasks as unknown as { complete: (w: World, t: Task) => void; cancel: (w: World, t: Task) => void };
  const oc = tb.complete, oca = tb.cancel;
  let churnMap = churn.get(w);
  if (!churnMap) { churnMap = new Map(); churn.set(w, churnMap); }
  const note = (t: Task, to: string) => {
    const hour = Math.floor(w.gm / 60), key = `${hour}|${t.agent}|${t.type}`;
    const n = (churnMap.get(key) ?? 0) + 1;
    churnMap.set(key, n);
    if (n === CHURN_PER_HOUR) viol.add(`task churn: ${w.ent(t.agent)?.name ?? (t.agent ? 'agent ' + t.agent : 'unassigned')} finished or dropped ${n} ${t.type} tasks within game hour ${hour}`);
    if (churnMap.size > 4000) for (const k of churnMap.keys()) if (Number(k.slice(0, k.indexOf('|'))) < hour - 1) churnMap.delete(k);
    const l = last.get(t.id);
    if (l && l.s !== t.state) record(t.type, l.s, t.state);
    record(t.type, t.state, to); last.delete(t.id);
  };
  const record = (type: string, a: string, b: string) => {
    if (a === b) return;
    cov.transition(type, a, b);
    if (!legal(a, b)) viol.add(`task lifecycle went backwards ${type}: ${a} → ${b}`);
  };
  tb.complete = function (this: unknown, ww: World, t: Task) { note(t, 'done'); return oc.call(this, ww, t); };
  tb.cancel = function (this: unknown, ww: World, t: Task) { note(t, 'cancelled'); return oca.call(this, ww, t); };
  let lastEv = w.events[w.events.length - 1];
  try {
    const total = Math.round(hours * STEPS_PER_HOUR);
    for (let s = 1; s <= total; s++) {
      w.step();
      for (const t of w.tasks.list()) {
        const l = last.get(t.id);
        if (!l) { last.set(t.id, { s: t.state, type: t.type, since: 0, agent: t.agent }); if (t.state !== 'pending') record(t.type, 'pending', t.state); continue; }
        if (l.s !== t.state || l.agent !== t.agent) { record(t.type, l.s, t.state); l.s = t.state; l.since = 0; l.agent = t.agent; }
        else if (t.state !== 'pending' && w.isWorkTime()) {
          l.since += SIM_DT;   // work-time spent in this state (sim seconds)
          // (travelling machines are judged by the movement / lock-queue check below)
          if (!LONG_TASKS.has(t.type) && l.since > stuckS && !(t.state === 'travelling' && w.ent(t.agent)?.kind !== 'worker')) stuck.add(`${t.type} task ${t.id} "${t.label}" ${t.state} for >${o.stuckHours ?? 4} work-h (agent ${w.ent(t.agent)?.name ?? t.agent})`);
        }
      }
      if (s % every === 0) {
        invariants(w, viol);
        const p = w.overallProgress();
        if (p < prog - 1e-9) viol.add(`overall progress went backwards ${prog} → ${p}`);
        prog = p;
        for (const e of w.list) {
          if (e.removed || e.kind === 'worker' || e.kind === 'car' || e.kind === 'towerCrane' || e.kind === 'hoist') continue;
          const m = moved.get(e.id);
          const t = e.taskId ? w.tasks.get(e.taskId) : undefined;
          // stillness counts only while travelling on the same task, during work hours
          if (!m || !t || t.state !== 'travelling' || m.task !== e.taskId || Math.hypot(e.x - m.x, e.z - m.z) > 1) { moved.set(e.id, { x: e.x, z: e.z, t: 0, task: e.taskId }); continue; }
          // queuing for a lock whose holders keep changing is a (natural) queue, not a deadlock
          const q = Object.entries(w.locks.m).find(([, l]) => l.queue.includes(e.id));
          if (q) { const sig = q[0] + ':' + q[1].holders.join(','); if (sig !== m.lockSig) { m.lockSig = sig; m.t = 0; } }
          if (w.isWorkTime()) m.t += every * SIM_DT;
          if (m.t > stuckS) stuck.add(`${e.name} has not moved for >${o.stuckHours ?? 4} work-h while travelling (${t.type})${q ? ` — queued on ${q[0]} held by ${q[1].holders.map((h) => w.ent(h)?.name ?? h).join(', ')} the whole time` : ''}`);
        }
      }
      if (s % 600 === 0) cov.sample(w);
      if (w.events[w.events.length - 1] !== lastEv) { for (let i = w.events.indexOf(lastEv) + 1; i < w.events.length; i++) cov.event(w.events[i].kind); lastEv = w.events[w.events.length - 1]; }
      if (s % STEPS_PER_HOUR === 0) o.onHour?.(w, s / STEPS_PER_HOUR);
      if (o.until && s % 20 === 0 && o.until(w)) return { violations: [...viol], stuck: [...stuck], hours: s / STEPS_PER_HOUR };
    }
    return { violations: [...viol], stuck: [...stuck], hours };
  } finally { tb.complete = oc; tb.cancel = oca; }
}

/** Save/load round trip from the current state: both copies must stay bit-identical. */
export function roundTrip(w: World, hours: number): boolean {
  const c = new World(); c.load(w.serialize(), buildStatic);
  const n = Math.round(hours * STEPS_PER_HOUR);
  for (let i = 0; i < n; i++) { w.step(); c.step(); }
  return w.serialize() === c.serialize();
}

/** Deadlocks = machines waiting on a lock whose holder never changed, or not moving at all. */
export const deadlocks = (r: RunReport) => r.stuck.filter((s) => s.includes('has not moved'));

export const fmt = (r: RunReport) => [...r.violations.map((v) => 'VIOLATION ' + v), ...r.stuck.map((s) => 'STUCK ' + s)].slice(0, 25).join('\n');
