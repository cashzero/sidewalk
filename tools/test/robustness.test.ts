// Recovery from starvation: an empty yard is restocked and work resumes. Randomised player behaviour across seeds is in
// robustness-random-1.test.ts and robustness-random-2.test.ts (tools/test/randomPlayer.ts; split so they run side by
// side: docs/PERFORMANCE.md T3).
import test from 'node:test';
import assert from 'node:assert/strict';
import { newGame, run } from './kit.ts';
import { MATERIALS, type Material } from '../../src/sim/config.ts';

test('material starvation: empty yard → auto-procurement refills it and structure work resumes', () => {
  const w = newGame();
  for (const s of Object.values(w.inv.stores)) if (s.kind !== 'stage') for (const m of MATERIALS) s.stock[m as Material] = 0;
  const a0 = w.construction.progress(w, w.bmap.A);
  run(w, 48, {
    until: (ww) =>
      (['rebar', 'formwork'] as Material[]).every((m) => ww.inv.yardStock(m) + ww.inv.inTransit(m) > 0) &&
      ww.construction.progress(ww, ww.bmap.A) > a0,
  });
  for (const m of ['rebar', 'formwork'] as Material[]) assert.ok(w.inv.yardStock(m) + w.inv.inTransit(m) > 0, `${m} restocked`);
  assert.ok(w.construction.progress(w, w.bmap.A) > a0, 'tower A advanced again');
});
