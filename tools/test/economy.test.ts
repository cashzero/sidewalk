// Cost-only economy (docs/UI.md §6): no budget limit, every payment recorded by category and by day,
// no progress-payment income.
//   node --experimental-strip-types --no-warnings --test tools/test/economy.test.ts
import test from 'node:test';
import assert from 'node:assert/strict';
import { newGame, greenfield, run, fmt, completeWP } from './kit.ts';
import { buildStatic } from '../../src/sim/scenario.ts';
import { World } from '../../src/sim/world.ts';
import { MACHINE_DEPLOY_FEE, MACHINE_RENT, MIN_RENT_MIN, RECRUIT_FEE } from '../../src/sim/config.ts';
import { BIG_EXPENSE, costDay } from '../../src/sim/inventory.ts';

test('nothing is ever refused for money: hiring, renting, ordering and pads all go through and are recorded', () => {
  const w = greenfield();
  w.inv.cost = 9e12;   // spending is only a record: however much has gone out, the next order still goes through
  const c0 = w.inv.cost, rent0 = w.inv.spent.rent ?? 0;
  const ex = w.deployMachine('excavator');
  assert.ok(ex, 'excavator hired');
  const fee = MACHINE_DEPLOY_FEE.excavator!, pre = (MACHINE_RENT.excavator! * MIN_RENT_MIN) / 60;
  assert.equal(w.inv.cost - c0, fee + pre, 'entry fee + prepaid half day recorded');
  assert.equal((w.inv.spent.rent ?? 0) - rent0, pre);
  assert.ok(w.hireWorker('rebar'), 'worker recruited');
  assert.ok(w.logistics.order(w, 'rebar', 6, false), 'material ordered');
  assert.ok(w.inv.cost - c0 >= fee + pre + RECRUIT_FEE, 'recruit fee and material recorded');
  // the day's record holds the same amounts by category
  const day = w.inv.daily[String(costDay(w.gm))];
  assert.equal(day.deploy, fee);
  assert.equal(day.recruit, RECRUIT_FEE);
  assert.ok(day.material > 0);
  // big payments are listed with what they bought
  const big = w.inv.ledger.filter((x) => x.amt >= BIG_EXPENSE);
  assert.ok(big.some((x) => x.cat === 'deploy' && x.what === '挖土機'), `ledger: ${JSON.stringify(big)}`);
});

test('no income: finishing work packages never lowers the cost record, and spending adds up by category and day', () => {
  const w = newGame();
  const r = run(w, 6);
  assert.deepEqual(r.violations, [], fmt(r));
  const byCat = Object.values(w.inv.spent).reduce((a, v) => a + v, 0);
  const byDay = Object.values(w.inv.daily).reduce((a, d) => a + Object.values(d).reduce((x, v) => x + v, 0), 0);
  assert.ok(Math.abs(byCat - w.inv.cost) < 1e-6, `categories ${byCat} vs total ${w.inv.cost}`);
  assert.ok(Math.abs(byDay - w.inv.cost) < 1e-6, `days ${byDay} vs total ${w.inv.cost}`);
  const c0 = w.inv.cost;
  const wp = Object.values(w.wps).find((x) => x.state === 'active' || x.state === 'ready');
  if (wp) completeWP(w, wp, 1, 3000);
  assert.ok(w.inv.cost >= c0, 'completing work never pays anything back');
  assert.ok(!('budget' in w.inv) && !('earned' in w.inv), 'no budget or income left on the inventory');
});

test('saves keep the cost record; saves from the budget era load as a cost record', () => {
  const w = newGame();
  run(w, 2);
  const json = w.serialize();
  const w2 = new World(); w2.load(json, buildStatic);
  assert.equal(w2.inv.cost, w.inv.cost);
  assert.deepEqual(w2.inv.daily, w.inv.daily);
  assert.deepEqual(w2.inv.ledger, w.inv.ledger);
  // an old save: a budget and income, no cost total, no daily record, ledger entries without `what`
  const d = JSON.parse(json);
  const spentSum = Object.values(d.inv.spent as Record<string, number>).reduce((a, v) => a + v, 0);
  d.inv.budget = 2_500_000; d.inv.earned = 71_200;
  delete d.inv.cost; delete d.inv.daily; d.inv.ledger = [{ t: 1, amt: -1500, cat: 'rent' }];
  const w3 = new World(); w3.load(JSON.stringify(d), buildStatic);
  assert.equal(w3.inv.cost, spentSum, 'total rebuilt from the categories');
  assert.deepEqual(w3.inv.daily, {});
  assert.ok(!('budget' in w3.inv) && !('earned' in w3.inv), 'old budget and income dropped');
  assert.equal(w3.inv.ledger.length, 0, 'old signed ledger entries dropped');
});
