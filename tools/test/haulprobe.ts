// Haul-traffic probe: run the empty-lot scenario and measure how excavation trucks queue around the
// pits (see docs/TRAFFIC.md).
//   node --experimental-strip-types tools/test/haulprobe.ts [hours=55] [--log]
// Prints when pits A/B/D finish, every ghost pass (a vehicle forced through another one) that
// involves an earthmoving machine, grouped by where it happened, seconds with two trucks inside one
// shallow pit, seconds a truck was loaded without holding its loading-slot lock, seconds waiting off
// site, where trucks stood on a road waiting for a lock, and where idle trucks stood on a road (the
// city street at a gate included). --log also prints each episode with the phase, locks and position
// of every vehicle involved.
import { greenfield, STEPS_PER_HOUR } from './kit.ts';
import { zoneById } from '../../src/sim/layout.ts';
import type { Vehicle } from '../../src/sim/vehicle.ts';
import type { World } from '../../src/sim/world.ts';

const H = Number(process.argv.find((a) => /^\d+(\.\d+)?$/.test(a)) ?? 55);
const LOG = process.argv.includes('--log');
const trucksArg = process.argv.find((a) => a.startsWith('--trucks='));
const N_TRUCKS = trucksArg ? Math.max(1, Number(trucksArg.slice('--trucks='.length))) : undefined;
const w = greenfield(N_TRUCKS ? { fleet: { dumpTruck: N_TRUCKS } } : {});
type R = { x0: number; z0: number; x1: number; z1: number };
const ins = (r: R, x: number, z: number, m = 0) => x >= r.x0 - m && x <= r.x1 + m && z >= r.z0 - m && z <= r.z1 + m;
const EARTH = new Set(['dumpTruck', 'excavator', 'bulldozer', 'loader', 'roller']);
const clock = () => `day ${w.clock.day} ${String((w.clock.minOfDay / 60) | 0).padStart(2, '0')}:${String((w.clock.minOfDay % 60) | 0).padStart(2, '0')} (t=${w.t.toFixed(0)})`;
type V = Vehicle & { phase?: string; spotKey?: string };
const queued = (wd: World, id: number) => Object.entries(wd.locks.m).filter(([, l]) => l.queue.includes(id)).map(([k]) => k);
const desc = (v: V) => {
  const t = v.taskId ? w.tasks.get(v.taskId) : undefined;
  return `${v.name} phase=${v.phase || '-'} state=${v.state} wait=${v.wait || '-'} task=${t ? `${t.type}:${t.d.pit ?? t.d.src ?? ''}` : '-'} zone=${v.zoneId || '-'} dest=${v.destZone || v.destPort || '-'} held=[${v.held.join(',')}] queued=[${queued(w, v.id).join(',')}] at (${v.x.toFixed(1)}, ${v.z.toFixed(1)}) yaw=${v.yaw.toFixed(2)} arrived=${v.arrived}`;
};
/** Where a ghost pass happened: near a pit (rect + 6 m: its holding bay and entrance), a parking
 *  bay, the stockpile, or elsewhere on the roads. */
const where = (x: number, z: number) => {
  for (const id of ['park1', 'park2', 'park3']) { const p = zoneById.get(id)!.pose; if (Math.hypot(p.x - x, p.z - z) < 10) return 'parking'; }
  if (ins({ x0: 46, z0: 14, x1: 64, z1: 44 }, x, z)) return 'stockpile';
  for (const id of ['A', 'B', 'C', 'D']) if (w.earth.pits[id] && ins(w.earth.pits[id].rect, x, z, 6)) return `pit ${id}`;
  return 'road';
};
const prevG = new Map<number, number>();
const ghosts: Record<string, string[]> = {}, pairs: Record<string, number> = {}, roadWaits: Record<string, number> = {}, idleRoad: Record<string, number> = {};
const pitOpen: Record<string, number> = {}, roadOpen = new Map<number, number>();
let twoInPit = 0, offsiteWait = 0, noSlot = 0, nGhost = 0;
const done: Record<string, number> = {};
for (let i = 1; i <= STEPS_PER_HOUR * H; i++) {
  w.step();
  if (i % STEPS_PER_HOUR === 0) for (const id of ['A', 'B', 'D']) if (w.earth.pits[id]?.done && done[id] === undefined) done[id] = i / STEPS_PER_HOUR;
  if (i % 20) continue;   // once a sim second
  const trucks = w.list.filter((e) => e.kind === 'dumpTruck' && !e.removed) as V[];
  for (const id of ['A', 'B', 'D']) {
    const r = w.earth.pits[id].rect, inn = trucks.filter((t) => t.active && ins(r, t.x, t.z));
    if (inn.length > 1) twoInPit++;
    if (LOG && inn.length > 1 && pitOpen[id] === undefined) { pitOpen[id] = w.t; console.log(`[two in pit ${id}] ${clock()}\n  ${inn.map(desc).join('\n  ')}`); }
    if (LOG && inn.length <= 1 && pitOpen[id] !== undefined) { console.log(`[two in pit ${id}] ended after ${(w.t - pitOpen[id]).toFixed(0)} s`); delete pitOpen[id]; }
  }
  for (const t of trucks) {
    if (t.offsite && t.wait === 'queue') offsiteWait++;
    // loading at a pit with a single-lane way in must mean holding that excavator's slot
    const task = t.taskId ? w.tasks.get(t.taskId) : undefined;
    if (t.phase === 'loading' && task?.d.src === 'pit' && zoneById.get(w.earth.pits[task.d.pit]?.zone)?.lane && !t.held.includes('slot:' + task.d.exc)) noSlot++;
    const on = t.active && t.wait === 'queue' && Math.abs(t.speed) < 0.1 && w.isRoadAt(t.x, t.z);
    if (t.active && !t.taskId && t.arrived && Math.abs(t.speed) < 0.1 && w.isRoadAt(t.x, t.z)) { const k = `(${Math.round(t.x)},${Math.round(t.z)})`; idleRoad[k] = (idleRoad[k] ?? 0) + 1; }
    if (on) {
      const k = `(${Math.round(t.x)},${Math.round(t.z)}) waiting for ${queued(w, t.id)[0] ?? '?'}`;
      roadWaits[k] = (roadWaits[k] ?? 0) + 1;
      if (LOG && !roadOpen.has(t.id)) { roadOpen.set(t.id, w.t); console.log(`[road wait] ${clock()}\n  ${desc(t)}`); }
    } else if (LOG && roadOpen.has(t.id)) { console.log(`[road wait] ${t.name} moved on after ${(w.t - roadOpen.get(t.id)!).toFixed(0)} s: ${desc(t)}`); roadOpen.delete(t.id); }
  }
  for (const e of w.list) {
    if (!('ghostT' in e) || e.removed) continue;
    const v = e as V;
    if (v.ghostT > 3.3 && !((prevG.get(v.id) ?? 0) > 0)) {
      const b = v.blocker ? w.ent(v.blocker) as V | undefined : undefined;
      if (EARTH.has(v.kind) || (b && EARTH.has(b.kind))) {
        const a = where(v.x, v.z); nGhost++;
        const pk = `${a}: ${v.kind} through ${b?.kind ?? '?'} at (${Math.round(b?.x ?? v.x)},${Math.round(b?.z ?? v.z)})`; pairs[pk] = (pairs[pk] ?? 0) + 1;
        (ghosts[a] ??= []).push(`${clock()}: ${v.name} at (${v.x.toFixed(1)}, ${v.z.toFixed(1)}) through ${b?.name ?? '?'} at (${b?.x.toFixed(1)}, ${b?.z.toFixed(1)})`);
        if (LOG) console.log(`[ghost] ${clock()} ${a}\n  ${desc(v)}\n  through ${b ? desc(b) : '?'}`);
      }
    }
    prevG.set(v.id, v.ghostT);
  }
}
console.log(`pits done at hour ${JSON.stringify(done)} | loads hauled off ${w.stats.n('loadsOff')}`);
console.log(`ghost passes involving earthmoving machines: ${nGhost}`);
for (const [a, l] of Object.entries(ghosts).sort((x, y) => y[1].length - x[1].length)) {
  console.log(`  ${a}: ${l.length}`);
  for (const [k, n] of Object.entries(pairs).filter(([k]) => k.startsWith(a + ':')).sort((x, y) => y[1] - x[1])) console.log(`    ${n} x ${k.slice(a.length + 2)}`);
  for (const g of l.slice(0, LOG ? l.length : 3)) console.log('      e.g. ' + g);
}
console.log(`seconds with two trucks inside one shallow pit: ${twoInPit}`);
console.log(`seconds a truck was loaded without holding its loading-slot lock: ${noSlot}`);
console.log(`seconds a truck waited off site for room: ${offsiteWait}`);
console.log(`seconds trucks stood on a road waiting for a lock: ${Object.values(roadWaits).reduce((a, b) => a + b, 0)}`);
for (const [k, v] of Object.entries(roadWaits).sort((a, b) => b[1] - a[1]).slice(0, 8)) console.log(`  ${v} s ${k}`);
console.log(`seconds idle trucks stood on a road: ${Object.values(idleRoad).reduce((a, b) => a + b, 0)}`);
for (const [k, v] of Object.entries(idleRoad).sort((a, b) => b[1] - a[1]).slice(0, 8)) console.log(`  ${v} s at ${k}`);
