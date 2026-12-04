// Core lifecycle scenarios: the site must build autonomously from an empty lot and keep the
// prepared scenario moving, without invariant violations or deadlocks.
//   npm test   (runs every tools/test/*.test.ts in parallel)
import test from 'node:test';
import assert from 'node:assert/strict';
import { greenfield, newGame, run, fmt, cov, type RunReport } from './kit.ts';
import { lateGame } from '../../src/sim/scenario.ts';
import type { World } from '../../src/sim/world.ts';

/** Deadlocks = machines waiting on a lock whose holder never changed, or not moving at all. */
const deadlocks = (r: RunReport) => r.stuck.filter((s) => s.includes('has not moved'));
/** How far up tower A's structure is on day 12 of the empty-lot run, at least (level of its top slab set). */
const A_TOP_SLAB = 4;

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

void fmt;
