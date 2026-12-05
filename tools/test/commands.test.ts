// Manager controls: every player command must have its intended, observable effect.
import test from 'node:test';
import assert from 'node:assert/strict';
import { newGame, run, cmd, cov, progress, STEPS_PER_HOUR } from './kit.ts';
import { TRADES, type MachineKind } from '../../src/sim/config.ts';
import type { Vehicle } from '../../src/sim/vehicle.ts';
import type { Worker } from '../../src/sim/agents/worker.ts';

const RENTABLE: MachineKind[] = ['excavator', 'dumpTruck', 'bulldozer', 'loader', 'roller', 'pileRig', 'pump', 'mobileCrane', 'forklift'];

test('rent every machine type: it drives in, reaches its station and goes to work', () => {
  const w = newGame();
  // (one pour at a time in these hours: with the site's own pump free to take it, a second one would stand idle)
  assert.ok(cmd.offHire(w, w.list.find((e) => e.kind === 'pump')!.id));
  const rented = RENTABLE.map((k) => cmd.rent(w, k) as Vehicle);
  const worked = new Set<number>();
  run(w, 10, { onHour: () => { for (const v of rented) if (v.taskId) worked.add(v.id); } });
  for (const v of rented) {
    assert.ok(!v.removed, `${v.kind} still on site`);
    // (a dump truck out on a haul to the tip off site, there or back, is at work, not lost)
    const hauling = v.offsite || (!!v.lastDest && 'port' in v.lastDest && !v.leaving);
    assert.ok(hauling || (v.x > -66 && v.x < 66 && v.z > -46 && v.z < 46), `${v.kind} inside the lot (at ${v.x.toFixed(0)},${v.z.toFixed(0)})`);
  }
  // machines that always have work in this scenario
  for (const k of ['excavator', 'dumpTruck', 'pump', 'forklift'] as const) {
    const v = rented.find((r) => r.kind === k)!;
    assert.ok(worked.has(v.id), `rented ${k} took a task within 10 h`);
  }
  cov.save('commands-rent');
});

test('off-hire: the machine leaves the site, releases its task and stops costing rent', () => {
  const w = newGame();
  const truck = w.list.find((e) => e.kind === 'dumpTruck')!;
  run(w, 1);
  assert.ok(cmd.offHire(w, truck.id));
  run(w, 4);
  assert.ok(truck.removed, 'truck gone after 4 h');
  assert.ok(!w.tasks.list().some((t) => t.agent === truck.id), 'no task left assigned to it');
  assert.ok(!Object.values(w.locks.m).some((l) => l.holders.includes(truck.id) || l.queue.includes(truck.id)), 'no lock held or queued');
});

test('hire / dismiss every trade', () => {
  const w = newGame();
  const hired = TRADES.map((t) => cmd.hire(w, t) as Worker);
  // through the next shift start: every hire turns up, and none stands idle while work for its trade waits
  // (whether a trade has work at all depends on the schedule, so taking a task is not required)
  const arrived = new Set<number>(), idleWithWork = new Map<number, number>();
  run(w, 26, { onHour: () => {
    for (const h of hired) {
      if (!h.onSite) continue;
      arrived.add(h.id);
      const waiting = w.tasks.list().some((t) => t.state === 'pending' && t.trade === h.trade && w.t - t.created > 30);
      if (!h.taskId && h.state === 'idle' && waiting) idleWithWork.set(h.id, (idleWithWork.get(h.id) ?? 0) + 1);
    }
  } });
  for (const h of hired) assert.ok(arrived.has(h.id), `new ${h.trade} worker arrived on site`);
  for (const h of hired) assert.ok((idleWithWork.get(h.id) ?? 0) <= 1, `new ${h.trade} worker idle for ${idleWithWork.get(h.id)} h while ${h.trade} work waited`);
  const before = w.workers().length;
  for (const t of TRADES) assert.ok(cmd.fire(w, t), `dismiss ${t}`);
  const fired = w.workers().filter((x) => x.dismissed);
  assert.equal(fired.length, TRADES.length, 'one worker of each trade dismissed');
  run(w, 0.05);
  assert.ok(fired.every((x) => !x.taskId), 'dismissed workers put their work down');
  assert.ok(!w.tasks.list().some((t) => t.agent && fired.some((x) => x.id === t.agent)), 'no task assigned to a dismissed worker');
  // they walk off site through the worker gate and only then disappear
  run(w, 3);
  for (const x of fired) assert.ok(x.removed, `${x.name} has left the site`);
  assert.equal(w.workers().length, before - TRADES.length);
});

test('storage pad: valid spot accepted and used, invalid spots rejected', () => {
  const w = newGame();
  assert.equal(cmd.pad(w, 'formwork', 50, 0), false, 'pad on the x=50 site road is rejected');
  assert.equal(cmd.pad(w, 'formwork', 27, 15), false, 'pad inside the dug pit C is rejected');
  const n = Object.keys(w.inv.stores).length;
  assert.ok(cmd.pad(w, 'formwork', 30, -31), 'pad on open ground accepted');
  assert.equal(Object.keys(w.inv.stores).length, n + 1);
});

test('road planning: the bulldozer and roller build the planned tiles', () => {
  const w = newGame();
  let planned = 0;
  for (let i = 33; i <= 36; i++) if (cmd.road(w, i, 13)) planned++;
  assert.equal(planned, 4);
  run(w, 40);
  const built = [33, 34, 35, 36].filter((i) => w.roads.at(i, 13) === 2).length;
  assert.equal(built, 4, `built ${built}/4 tiles`);
});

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

test('work-zone assignment: an excavator assigned to D digs D once D is ready', () => {
  const w = newGame();
  progress(w, 'D', (k) => k === 'prep');        // D site prep done → D excavation released
  w.earth.prepStage.D = 'done';
  const ex = cmd.rent(w, 'excavator')!;
  cmd.zone(w, ex.id, 'D');
  let dugD = false;
  run(w, 16, { onHour: () => { const t = ex.taskId ? w.tasks.get(ex.taskId) : undefined; if (t?.type === 'dig' && t.d.pit === 'D') dugD = true; } });
  assert.ok(dugD, 'assigned excavator worked on pit D');
});

test('manual order is delivered; auto-procurement off places no orders by itself', () => {
  const w = newGame();
  cmd.setting(w, 'autoProcure', false);
  const n0 = w.inv.orders.length;
  run(w, 30);
  assert.equal(w.inv.orders.filter((o) => o.auto).length, w.inv.orders.slice(0, n0).filter((o) => o.auto).length, 'no automatic orders');
  const yard0 = w.inv.yardStock('blocks');
  assert.ok(cmd.order(w, 'blocks', 4));
  run(w, 24);
  assert.ok(w.inv.orders.some((o) => !o.auto && o.material === 'blocks' && o.state === 'done'), 'manual order delivered');
  void yard0;
});

test('night shift on: crews keep working at night; off: site empties after hours', () => {
  const on = newGame(), off = newGame();
  cmd.setting(on, 'nightShift', true);
  const to23 = (w: typeof on) => { while (Math.abs(w.clock.minOfDay - 23 * 60) > 1) w.step(); };
  to23(on); to23(off);
  run(on, 0.5); run(off, 0.5);
  const building = (w: typeof on) => w.workers().filter((x) => { const t = x.onSite && x.taskId ? w.tasks.get(x.taskId) : undefined; return t && (t.type === 'elem' || t.type === 'pourCrew' || t.type === 'rig'); }).length;
  // night shift on: the crews are still on site and any work there is gets picked up (how much work exists at
  // 23:30 depends on curing / pours, so the count of busy workers is not the measure)
  const onSite = on.workers().filter((x) => x.onSite).length;
  assert.ok(onSite > 25, `night shift: crews still on site at 23:30 (${onSite})`);
  const idleTrades = new Set(on.workers().filter((x) => x.onSite && !x.taskId).map((x) => x.trade));
  const neglected = on.tasks.list().filter((t) => t.state === 'pending' && t.kinds.includes('worker') && t.trade && idleTrades.has(t.trade) && on.t - t.created > 30);
  assert.deepEqual(neglected.map((t) => t.label), [], 'night shift: no work left waiting while its trade stands idle');
  void building;
  assert.equal(building(off), 0, 'no night shift: nobody still building at 23:30');
  // walking down and out at physical speed takes a couple of game hours (1 sim s = 1 game min)
  run(off, 2);
  assert.equal(off.workers().filter((x) => x.onSite).length, 0, 'no night shift: everybody has left by 01:30');
});

test('haul off-site: excavated soil leaves the site instead of growing the stockpile', () => {
  const w = newGame();
  cmd.setting(w, 'haulOffsite', true);
  const v0 = w.earth.stockVolume(w);
  run(w, 24);
  assert.ok(w.earth.stockVolume(w) <= v0 + 5, `stockpile ${v0.toFixed(0)} → ${w.earth.stockVolume(w).toFixed(0)} m³`);
});

void STEPS_PER_HOUR;
