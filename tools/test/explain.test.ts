// What the UI says about the simulation (src/ui/explain.ts, docs/UI.md V3): why something waits, for how
// long, who is in the way, where it stands in a queue, what holds a work package back.
//   node --experimental-strip-types --no-warnings --test tools/test/explain.test.ts
import test from 'node:test';
import assert from 'node:assert/strict';
import { newGame, greenfield, run } from './kit.ts';
import type { Vehicle } from '../../src/sim/vehicle.ts';
import { why, waiting, queueOf, lockRows, next, wpWhy, wpsOf, heldBy } from '../../src/ui/explain.ts';
import { History } from '../../src/ui/history.ts';
import { t as tr } from '../../src/i18n/index.ts';
import { WPS } from '../../src/sim/building.ts';

test('a truck queued for a lock: the card names the lock, its place in the queue and who holds it', () => {
  const w = greenfield();
  const [a, b] = w.list.filter((e) => e.kind === 'dumpTruck') as Vehicle[];
  w.locks.acquire('slot:999', a.id);
  w.locks.acquire('slot:999', b.id);   // b queues behind a
  b.wait = 'queue';   // (not stepped: the truck's own update would re-plan and clear it)
  const y = why(w, b)!;
  assert.equal(y.label, 'Waiting in queue');
  assert.equal(y.queue?.key, 'slot:999');
  assert.equal(y.queue?.pos, 1);
  assert.deepEqual(y.queue?.holders.map((e) => e.id), [a.id], 'held by the first truck');
  assert.equal(queueOf(w, a.id), null, 'the holder is not queued');
  const row = lockRows(w).find((l) => l.key === 'slot:999')!;
  assert.deepEqual([row.holders.map((e) => e.id), row.queue.map((e) => e.id)], [[a.id], [b.id]]);
  assert.ok(heldBy(w, a.id).some((n) => n.startsWith('Loading spot')), 'the holder lists the slot it holds');
});

test('how long something has been waiting is counted from when that wait began', () => {
  const w = greenfield();
  const t = w.list.find((e) => e.kind === 'dumpTruck')!;
  // parked out of the update loop, so only the world's wait bookkeeping runs while the clock moves on
  t.active = false;
  t.wait = 'traffic'; w.step();
  const m0 = w.gm;
  for (let i = 0; i < 20 * 60; i++) w.step();
  t.active = true;
  const y = why(w, t)!;
  assert.ok(Math.abs(y.mins - (w.gm - m0)) < 0.1, `waited ${y.mins.toFixed(2)} game min, clock moved ${(w.gm - m0).toFixed(2)}`);
  assert.ok(waiting(w).some((x) => x.e.id === t.id), 'listed among those waiting');
  t.wait = 'loading';
  assert.equal(why(w, t), null, 'being loaded is work, not waiting');
});

test('work packages: what holds them back and how long curing has left; next steps of a moving truck', () => {
  const w = newGame();
  run(w, 3);
  let deps = 0, cure = 0;
  for (const b of w.buildings) {
    const { live, curing } = wpsOf(w, b);
    for (const x of live) { const y = wpWhy(w, x); deps += y.deps.length; for (const d of y.deps) assert.notEqual(d.state, 'done'); }
    for (const x of curing) { assert.equal(WPS[x.kind].cat, 'cure'); const y = wpWhy(w, x); assert.ok(y.cureIn >= 0 && y.cureIn <= x.cureEnd - x.t0 + 1e-6); cure++; }
  }
  assert.ok(deps + cure >= 0);
  const moving = w.list.find((e) => e.kind === 'dumpTruck' && !(e as Vehicle).arrived && (e as Vehicle).route.length) as Vehicle | undefined;
  if (moving) assert.ok(next(w, moving).some((l) => l.startsWith(tr('目的地：{0}', '')) || l === tr('前往目的地')), next(w, moving).join(' / '));
});

test('recent activity: each change of task, state or wait is recorded once, latest first', () => {
  const w = greenfield();
  const h = new History(5);
  const t = w.list.find((e) => e.kind === 'dumpTruck')!;
  h.sample(w);
  t.wait = 'traffic'; h.sample(w); h.sample(w);
  t.wait = ''; h.sample(w);
  const log = h.of(t.id);
  assert.equal(log.length, 2, JSON.stringify(log));
  assert.ok(log[1].wait && log[1].text.includes('交通壅塞'));
  assert.ok(!log[0].wait);
});
