// Exploratory long run: prints per-building progress, current phase and blockers each game day.
//   node --experimental-strip-types tools/test/explore.ts green|newgame <days> [seed]
import { greenfield, newGame, run, fmt, wpsOf } from './kit.ts';
import { WPS } from '../../src/sim/building.ts';
const [, , mode = 'green', days = '10', seed = '7'] = process.argv;
const w = mode === 'green' ? greenfield({ seed: Number(seed) }) : newGame(Number(seed));
const t0 = performance.now();
for (let d = 1; d <= Number(days); d++) {
  const r = run(w, 24, { stuckHours: 4 });
  const line = w.buildings.map((b) => {
    const act = wpsOf(w, b.id).filter((x) => x.state === 'active' || x.state === 'ready');
    const blk = [...new Set(act.map((x) => x.block).filter(Boolean))].join('/');
    return `${b.id} ${(w.construction.progress(w, b) * 100).toFixed(0).padStart(3)}% ${b.complete ? 'DONE' : (act[0] ? WPS[act[0].kind].label + (act[0].lv ? ' L' + act[0].lv : '') : '-')}${blk ? ' [' + blk + ']' : ''}`;
  }).join(' | ');
  const pits = Object.values(w.earth.pits).map((p) => `${p.b}:${(p.progress(w) * 100).toFixed(0)}%`).join(' ');
  const waits = Object.entries(w.stats.recentWaits()).sort((a, b) => b[1] - a[1]).slice(0, 4).map(([k, v]) => `${k} ${v.toFixed(0)}`).join(', ');
  console.log(`day ${String(d).padStart(2)}  ${line}  | pits ${pits} | cost $${(w.inv.cost / 1e6).toFixed(2)}M | waits: ${waits}`);
  const f = fmt(r); if (f) console.log(f.split('\n').map((x) => '        ' + x).join('\n'));
}
console.log(`(${((performance.now() - t0) / 1000).toFixed(0)} s)`);
