// Core lifecycle scenario: the site must build autonomously from an empty lot, without invariant violations or
// deadlocks. The other lifecycle scenarios are in lifecycle-prepared.test.ts and lifecycle-saveload.test.ts (one file
// each, so the test runner runs them side by side: docs/PERFORMANCE.md T3).
//   node --experimental-strip-types --no-warnings --test tools/test/lifecycle.test.ts
import test from 'node:test';
import assert from 'node:assert/strict';
import { greenfield, run, cov, deadlocks } from './kit.ts';

/** How far up tower A's structure is on day 12 of the empty-lot run, at least (level of its top slab set). Wide on
 *  purpose: in 8 runs (2be5563 and a9c56d0, seeds default, 1, 2, 3) level 2 was set by about day 8 and level 4 only on
 *  day 12 itself in 6 of them, so at 4 a schedule shifted by a few hours failed it. This catches A not rising at all;
 *  its backfill being late is the day-6.5 deadline in the test (docs/EARTHWORK.md section 9). */
const A_TOP_SLAB = 2;

test('empty lot: excavation, full lifecycle of building B, other buildings advancing, A backfilled and rising (12 days)', () => {
  const w = greenfield();
  const viol: string[] = [], dead: string[] = [];
  const day: Record<number, { B: number; pits: Record<string, number> }> = {};
  for (let d = 1; d <= 12; d++) {
    const r = run(w, 24);
    viol.push(...r.violations); dead.push(...deadlocks(r));
    // a pit counts as finished once declared done (a last < 0.6 m³ of trimming is ignored)
    day[d] = { B: w.construction.progress(w, w.bmap.B), pits: Object.fromEntries(Object.values(w.earth.pits).map((p) => [p.b, p.done ? 1 : p.progress(w)])) };
  }
  cov.save('lifecycle-green');
  assert.deepEqual([...new Set(viol)], [], 'invariant violations');
  assert.deepEqual([...new Set(dead)], [], 'deadlocked machines');
  assert.equal(day[4].pits.B, 1, 'pit B excavated within 4 days');
  assert.ok(w.bmap.B.complete, `building B complete within 12 days (at ${(day[12].B * 100).toFixed(0)}%)`);
  // one excavator serves C (deep, ramp cut first) and D (shallow) one after the other
  const cd = day[12].pits.C + day[12].pits.D;
  assert.ok(cd > 1.9, `pits C and D dug out within 12 days (C ${(day[12].pits.C * 100).toFixed(0)}%, D ${(day[12].pits.D * 100).toFixed(0)}%)`);
  for (const d of [4, 8]) assert.ok(day[d].pits.C + day[d].pits.D > (day[d - 3]?.pits.C ?? 0) + (day[d - 3]?.pits.D ?? 0), `excavation advanced in the days before day ${d}`);
  // tower A (the tallest, piled, last pit's soil backfilled round it): its margin backfilled from the stockpile in
  // good time (the loader working the pile: tools/test/backfill.test.ts), the scaffold going up and the structure
  // several floors up. (Overall progress is no measure: it hangs on when the facade and fit-out start.)
  const aw = Object.values(w.wps).filter((p) => p.b === 'A');
  const aBack = w.findWP('A', 'backfill')!;
  assert.equal(aBack.state, 'done', `A's margin backfilled (${aBack.state}, deficit ${w.earth.backfillDeficit(w, 'A').toFixed(1)} m³)`);
  assert.ok(aBack.t1 <= 6.5 * 1440, `A's margin backfilled by day 6.5 (day ${(aBack.t1 / 1440).toFixed(1)})`);
  const scaf = aw.filter((p) => p.kind === 'scaffold');
  assert.ok(scaf.some((p) => p.state === 'active' || p.state === 'done'), `A's scaffold going up (${scaf.map((p) => p.state).join(' ')})`);
  const topSlab = Math.max(-9, ...aw.filter((p) => p.kind === 'slabSet' && p.state === 'done').map((p) => p.lv));
  assert.ok(topSlab >= A_TOP_SLAB, `A's slabs set up to level ${A_TOP_SLAB} or more (level ${topSlab})`);
});
