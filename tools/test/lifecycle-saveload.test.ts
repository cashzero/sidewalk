// Lifecycle: save / load in the middle of the empty-lot and prepared runs continues bit-identically, and the
// late-structure scenario runs two days clean (split from lifecycle.test.ts: docs/PERFORMANCE.md T3).
//   node --experimental-strip-types --no-warnings --test tools/test/lifecycle-saveload.test.ts
import test from 'node:test';
import assert from 'node:assert/strict';
import { greenfield, newGame, run, deadlocks } from './kit.ts';
import { lateGame } from '../../src/sim/scenario.ts';
import type { World } from '../../src/sim/world.ts';

test('save / load mid-excavation and mid-structure continues bit-identically', async () => {
  const { roundTrip } = await import('./kit.ts');
  const g = greenfield(); run(g, 60);                  // pit work in progress
  assert.ok(roundTrip(g, 8), 'empty-lot world after 60 h');
  const n: World = newGame(); run(n, 48);
  assert.ok(roundTrip(n, 8), 'prepared world after 48 h');
});

test('late-structure scenario: two days without violations or deadlocks, A and B moving on', () => {
  const w = lateGame();
  const a0 = w.construction.progress(w, w.bmap.A), b0 = w.construction.progress(w, w.bmap.B);
  const r = run(w, 48);
  assert.deepEqual([...new Set(r.violations)], [], 'invariant violations');
  assert.deepEqual([...new Set(deadlocks(r))], [], 'deadlocked machines');
  assert.ok(w.construction.progress(w, w.bmap.A) > a0 + 0.01, 'tower A advanced');
  assert.ok(w.construction.progress(w, w.bmap.B) > b0 + 0.01, 'building B advanced');
});
