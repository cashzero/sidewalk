// Lifecycle: the prepared (demo) site keeps moving for 8 days, without invariant violations or deadlocks
// (split from lifecycle.test.ts so it runs beside it: docs/PERFORMANCE.md T3).
//   node --experimental-strip-types --no-warnings --test tools/test/lifecycle-prepared.test.ts
import test from 'node:test';
import assert from 'node:assert/strict';
import { newGame, run, cov, deadlocks } from './kit.ts';

test('prepared site: all pits finished and every building advancing (8 days)', () => {
  const w = newGame();
  const p0 = Object.fromEntries(w.buildings.map((b) => [b.id, w.construction.progress(w, b)]));
  const viol: string[] = [], dead: string[] = [];
  for (let d = 1; d <= 8; d++) { const r = run(w, 24); viol.push(...r.violations); dead.push(...deadlocks(r)); }
  cov.save('lifecycle-newgame');
  assert.deepEqual([...new Set(viol)], [], 'invariant violations');
  assert.deepEqual([...new Set(dead)], [], 'deadlocked machines');
  for (const p of Object.values(w.earth.pits)) assert.ok(p.done || p.progress(w) >= 0.999, `pit ${p.b} finished (at ${(p.progress(w) * 100).toFixed(0)}%)`);
  for (const b of w.buildings) assert.ok(w.construction.progress(w, b) > p0[b.id] + 0.01, `building ${b.id} advanced from ${(p0[b.id] * 100).toFixed(0)}% (now ${(w.construction.progress(w, b) * 100).toFixed(0)}%)`);
});
