// Why is it stuck? Runs a scenario and, for every machine that has not moved for a while,
// prints its wait reason, the locks it holds / queues for (and who holds them), and its blocker.
//   node --experimental-strip-types tools/test/diag.ts green|newgame <hours> [minStuckHours] [seed]
import { greenfield, newGame, STEPS_PER_HOUR } from './kit.ts';
import { TS } from '../../src/sim/config.ts';
import type { Vehicle } from '../../src/sim/vehicle.ts';
import type { World } from '../../src/sim/world.ts';
const [, , mode = 'newgame', hours = '24', minH = '2', seed = '7'] = process.argv;
const w: World = mode === 'green' ? greenfield({ seed: Number(seed) }) : newGame(mode === 'newgame' && seed === '7' ? undefined : Number(seed));
const still = new Map<number, { x: number; z: number; t: number; task: number }>();
const total = Number(hours) * STEPS_PER_HOUR;
const reported = new Set<number>();
const who = (id: number) => { const e = w.ent(id); return e ? `${e.name}#${id}` : `#${id}`; };
for (let s = 0; s < total; s++) {
  w.step();
  if (s % 20) continue;
  for (const e of w.list) {
    if (e.removed || !('route' in e) || e.kind === 'car' || e.kind === 'towerCrane') continue;
    const m = still.get(e.id);
    const t = e.taskId ? w.tasks.get(e.taskId) : undefined;
    if (!m || !t || t.state !== 'travelling' || m.task !== e.taskId || Math.hypot(e.x - m.x, e.z - m.z) > 1) { still.set(e.id, { x: e.x, z: e.z, t: 0, task: e.taskId }); reported.delete(e.id); continue; }
    if (w.isWorkTime()) m.t += 1;   // work-time minutes spent still on this task
    if (m.t < Number(minH) * 60 * TS || reported.has(e.id)) continue;
    const v = e as unknown as Vehicle;
    reported.add(e.id);
    const day = w.clock.day, hh = Math.floor(w.clock.minOfDay / 60);
    console.log(`\n[day ${day} ~${String(hh).padStart(2, '0')}h] ${v.name} stuck ${(m.t / 60 / TS).toFixed(1)} work-h at (${v.x.toFixed(1)}, ${v.z.toFixed(1)}) task ${t.type} "${t.label}" state=${v.state} wait=${v.wait || '-'} arrived=${v.arrived} zone=${v.zoneId || '-'} dest=${v.destZone || v.destPort || '-'} speed=${v.speed.toFixed(2)}`);
    console.log(`   route: chunk ${v.ci}/${v.route.length} seg ${v.si}  held: [${v.held.join(', ')}]  blocker: ${v.blocker ? who(v.blocker) : '-'} blockT=${v.blockT.toFixed(1)}`);
    for (const [k, l] of Object.entries(w.locks.m)) if (l.queue.includes(v.id)) console.log(`   queued on ${k} (cap ${l.cap}) holders: ${l.holders.map((h) => { const x = w.ent(h) as Vehicle | undefined; return x ? `${who(h)} [${x.state}/${x.wait || '-'} task ${x.taskId ? w.tasks.get(x.taskId)?.type : '-'} at ${x.x.toFixed(0)},${x.z.toFixed(0)}]` : `#${h} (gone)`; }).join('; ')} queue: ${l.queue.map(who).join(', ')}`);
    if (v.blocker) { const b = w.ent(v.blocker) as Vehicle | undefined; if (b) console.log(`   blocker ${b.name}: state=${b.state} wait=${b.wait || '-'} speed=${b.speed.toFixed(2)} at (${b.x.toFixed(1)}, ${b.z.toFixed(1)}) task ${b.taskId ? w.tasks.get(b.taskId)?.type : '-'}`); }
  }
}
