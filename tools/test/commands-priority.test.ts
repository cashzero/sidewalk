// Manager controls: building priority (split from commands.test.ts, its longest test: two 72-hour runs, so it runs beside
// the rest: docs/PERFORMANCE.md T3).
import test from 'node:test';
import assert from 'node:assert/strict';
import { newGame, run, cmd } from './kit.ts';

test('building priority shifts labour toward the prioritised building', () => {
  // measured as worker-hours spent on B's tasks: progress alone is dominated by curing / pours. With half the rebar
  // fixers and carpenters let go, so that A and B want the same hands: with the full crews they stand idle four
  // hours in five, B's work gets done either way and what is left to measure is what holds low-priority B up
  // otherwise (2026-12-05: 145 vs 91 worker-hours while mixers slid into bay B, 136 vs 126 once they backed in)
  const labourOnB = (p: number) => {
    const w = newGame();
    for (const tr of ['rebar', 'carpenter'] as const) {
      const n = w.workers().filter((x) => x.trade === tr).length;
      for (let k = 0; k < Math.floor(n / 2); k++) cmd.fire(w, tr);
    }
    cmd.priority(w, 'B', p); cmd.priority(w, 'A', 1);
    let n = 0;
    run(w, 72, { onHour: () => { for (const x of w.workers()) { const t = x.taskId ? w.tasks.get(x.taskId) : undefined; if (t?.b === 'B') n++; } } });
    return n;
  };
  const lo = labourOnB(0), hi = labourOnB(2);
  assert.ok(hi > lo * 1.1, `worker-hours on B: high priority ${hi} vs low ${lo}`);
});
