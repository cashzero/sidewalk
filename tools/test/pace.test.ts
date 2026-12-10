// Plans worked out over several steps (docs/PERFORMANCE.md P6, Vehicle.planPaced): a hard manoeuvre search never
// stalls one step — each step it checks only so many poses (PLAN_BUDGET, all such plans together) and carries on the
// next, the vehicle waiting where it stands meanwhile (wait 'plan', shown as such); and a save taken with a search
// left off loads and runs on exactly as the original (its tree worked out again from the save).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { newGame, roundTrip, STEPS_PER_HOUR } from './kit.ts';
import type { World } from '../../src/sim/world.ts';
import { Vehicle } from '../../src/sim/vehicle.ts';
import { PLAN_BUDGET } from '../../src/sim/config.ts';
import { WAIT_LABEL } from '../../src/ui/labels.ts';
import { runPaced, searchManeuver, type PlanMemo } from '../../src/sim/maneuver.ts';
import type { RSPose } from '../../src/sim/reedsShepp.ts';

const pending = (w: World) => w.list.filter((e): e is Vehicle => e instanceof Vehicle && !e.removed && !!e.planMemo);

test('a hard plan is worked out over several steps, the vehicle waiting where it stands', () => {
  const w = newGame();
  // (one search expanded past the step's share at most: its arcs and one Reeds–Shepp shot)
  const OVER = 1500;
  let spread = 0, waits = 0, longest = 0, minLeft = Infinity;
  const since = new Map<number, number>();
  for (let s = 0; s < 2 * STEPS_PER_HOUR && spread < 4; s++) {
    const before = new Map(pending(w).map((v) => [v.id, { x: v.x, z: v.z, yaw: v.yaw }]));
    w.step();
    minLeft = Math.min(minLeft, w.planLeft);
    for (const v of pending(w)) {
      if (!since.has(v.id)) since.set(v.id, w.tick);
      assert.equal(v.wait, 'plan', `${v.kind}#${v.id} waits for its plan as 'plan', not '${v.wait}'`);
      const p = before.get(v.id);
      if (p) { assert.ok(p.x === v.x && p.z === v.z && p.yaw === v.yaw, `${v.kind}#${v.id} stands still while its plan is worked out`); waits++; }
    }
    for (const [id, t0] of since) {
      const v = w.ent(id) as Vehicle | undefined;
      if (v && v.planMemo && !v.removed) continue;
      longest = Math.max(longest, w.tick - t0); since.delete(id); spread++;
    }
  }
  assert.ok(spread >= 1, 'some plan was worked out over several steps in two game hours of the Demo site');
  assert.ok(waits > 0, 'a vehicle waited for its plan');
  assert.ok(longest < 200, `every plan worked out within PACE_MAX ticks (longest ${longest})`);
  assert.ok(minLeft > -OVER, `no step checked more than PLAN_BUDGET (${PLAN_BUDGET}) poses and one expansion (${-minLeft} over)`);
  assert.ok(WAIT_LABEL.plan, 'the wait has a label');
});

test('a save taken with a search left off runs on exactly as the original', () => {
  const w = newGame();
  let found = false;
  for (let s = 0; s < 2 * STEPS_PER_HOUR && !found; s++) { w.step(); found = pending(w).some((v) => !!v.planMemo?.cur); }
  assert.ok(found, 'a search was left off between steps');
  assert.ok(roundTrip(w, 0.25), 'saved and loaded mid-search, both copies stay bit-identical');
});

test('a search left off and carried on — or saved, loaded and carried on — finds just what it finds in one go', () => {
  // (round a wall across the way, to a pose facing back: hundreds of poses expanded before a way is found)
  const ok = (p: RSPose) => Math.abs(p.x) < 14 && Math.abs(p.z) < 16 && !(p.x > -6 && p.x < 3 && p.z > -1.5 && p.z < 1.5);
  const a = { x: 0, z: -8, yaw: 0 }, b = { x: -1, z: 8, yaw: Math.PI };
  const o = { bounds: { x0: -14, z0: -16, x1: 14, z1: 16 }, maxCusps: 4, maxExpand: 4000 };
  let expanded = 0;
  const count = (p: RSPose) => { expanded++; return ok(p); };
  const one = searchManeuver(a, b, 4, count, o);
  assert.ok(one, 'there is a way round the wall');
  assert.ok(expanded > 500, `a hard search (${expanded} poses checked)`);
  for (const save of [false, true]) {
    let memo: PlanMemo = { key: 'k', since: 0, last: 0, done: [], cur: null }, r: { v: unknown } | null = null, steps = 0;
    for (; steps < 10000 && !r; steps++) {
      r = runPaced(memo, 37, () => searchManeuver(a, b, 4, ok, o));
      if (!r && save) memo = JSON.parse(JSON.stringify(memo)) as PlanMemo;
    }
    assert.ok(steps > 10, `left off and carried on over ${steps} steps`);
    assert.deepStrictEqual(r!.v, one, save ? 'saved and loaded between steps: the same way' : 'carried on between steps: the same way');
  }
});
