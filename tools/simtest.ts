// Headless simulation smoke test: runs the world for N game hours and reports.
declare const process: { argv: string[] };
import { newGame } from '../src/sim/scenario.ts';

const hours = Number(process.argv[2] ?? 4);
const t0 = performance.now();
const w = newGame();
console.log('init ms', (performance.now() - t0).toFixed(0), 'entities', w.list.length);
const steps = hours * 60 * 20 * 4;
const t1 = performance.now();
for (let i = 0; i < steps; i++) {
  w.step();
  if (i % (20 * 60 * 4 * 24) === 0) {
    const h = (w.clock.minOfDay / 60).toFixed(2);
    const busy = w.workers().filter((x) => x.taskId).length;
    const onsite = w.workers().filter((x) => x.onSite).length;
    const waits = Object.entries(w.stats.cur).sort((a, b) => b[1] - a[1]).slice(0, 6).map(([k, v]) => `${k}:${v.toFixed(0)}`).join(' ');
    console.log(`D${w.clock.day} ${h}h prog ${(w.overallProgress() * 100).toFixed(2)}% cost $${(w.inv.cost / 1000).toFixed(0)}k tasks ${w.tasks.list().length} wk ${busy}/${onsite} ents ${w.list.length} pitC ${(w.earth.pits.C.progress(w) * 100).toFixed(1)}% stock ${w.earth.stockVolume(w).toFixed(0)} | ${waits}`);
  }
}
const ms = performance.now() - t1;
console.log(`sim ${hours}h in ${ms.toFixed(0)} ms (${(steps / ms).toFixed(1)} steps/ms)`);
for (const b of w.buildings) {
  const act = b.wps.map((id) => w.wps[id]).filter((x) => x.state === 'active' || x.state === 'ready').map((x) => `${x.kind}[${x.lv}/${x.zn}] ${x.done}/${x.items.length} ${x.block}`);
  console.log(b.id, (w.construction.progress(w, b) * 100).toFixed(1) + '%', 'top', b.structureTop(), act.slice(0, 8).join(' | '));
}
console.log('counters', JSON.stringify(w.stats.counters));
console.log('events\n' + w.events.slice(-15).map((e) => e.text).join('\n'));
const byState: Record<string, number> = {};
for (const e of w.list) { const k = e.kind + ':' + e.state + (e.wait ? '/' + e.wait : ''); byState[k] = (byState[k] ?? 0) + 1; }
console.log(JSON.stringify(byState));
