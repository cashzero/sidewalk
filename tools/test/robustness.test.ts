// Recovery from starvation, and randomised player behaviour across seeds: whatever the player
// does, invariants hold, nothing deadlocks and save/load stays exact.
import test from 'node:test';
import assert from 'node:assert/strict';
import { newGame, greenfield, run, cmd, roundTrip, cov } from './kit.ts';
import { TRADES, MATERIALS, type Material } from '../../src/sim/config.ts';
import type { World } from '../../src/sim/world.ts';
import { Rng } from '../../src/core/rng.ts';

test('material starvation: empty yard → auto-procurement refills it and structure work resumes', () => {
  const w = newGame();
  for (const s of Object.values(w.inv.stores)) if (s.kind !== 'stage') for (const m of MATERIALS) s.stock[m as Material] = 0;
  const a0 = w.construction.progress(w, w.bmap.A);
  run(w, 48);
  for (const m of ['rebar', 'formwork'] as Material[]) assert.ok(w.inv.yardStock(m) + w.inv.inTransit(m) > 0, `${m} restocked`);
  assert.ok(w.construction.progress(w, w.bmap.A) > a0, 'tower A advanced again');
});

/** Random but reproducible player: one command every couple of hours. */
function randomPlayer(w: World, seed: number) {
  const rng = new Rng(seed); const r = () => rng.next();
  const pick = <T,>(a: readonly T[]) => a[Math.floor(r() * a.length)];
  return () => {
    const k = Math.floor(r() * 10);
    switch (k) {
      case 0: cmd.rent(w, pick(['excavator', 'dumpTruck', 'pump', 'forklift', 'loader'] as const)); break;
      case 1: { const ms = w.list.filter((e) => !e.removed && ['dumpTruck', 'pump', 'loader', 'excavator'].includes(e.kind)); if (ms.length > 1) cmd.offHire(w, pick(ms).id); break; }
      case 2: cmd.hire(w, pick(TRADES)); break;
      case 3: cmd.fire(w, pick(TRADES)); break;
      case 4: cmd.priority(w, pick(['A', 'B', 'C', 'D']), Math.floor(r() * 3)); break;
      case 5: cmd.order(w, pick(['rebar', 'formwork', 'facade', 'mep', 'blocks'] as const), 4); break;
      case 6: cmd.pad(w, pick(['rebar', 'formwork', 'blocks'] as const), -60 + r() * 120, -40 + r() * 80); break;
      case 7: cmd.road(w, 12 + Math.floor(r() * 30), 10 + Math.floor(r() * 22)); break;
      case 8: cmd.setting(w, pick(['nightShift', 'haulOffsite', 'autoProcure'] as const), r() < 0.5); if (!w.settings.autoProcure && r() < 0.7) w.settings.autoProcure = true; break;
      default: { const ex = w.list.find((e) => e.kind === 'excavator' && !e.removed); if (ex) cmd.zone(w, ex.id, pick(['', 'B', 'C', 'D'])); }
    }
  };
}

for (const seed of [11, 23, 37, 41]) {
  test(`random player, seed ${seed}: 3 days without violations or deadlocks, save/load exact`, () => {
    const w = seed % 2 ? newGame(seed) : greenfield({ seed });
    const act = randomPlayer(w, seed);
    const viol = new Set<string>(), dead = new Set<string>();
    const p0 = w.overallProgress();
    for (let h = 0; h < 72; h += 2) {
      act();
      const r = run(w, 2);
      r.violations.forEach((v) => viol.add(v));
      r.stuck.filter((s) => s.includes('has not moved')).forEach((s) => dead.add(s));
    }
    cov.save(`random-${seed}`);
    assert.deepEqual([...viol], [], 'invariant violations');
    assert.deepEqual([...dead], [], 'deadlocked machines');
    assert.ok(w.overallProgress() > p0, 'project advanced');
    assert.ok(roundTrip(w, 4), 'save/load continuation identical');
  });
}
