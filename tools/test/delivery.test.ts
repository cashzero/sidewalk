// Material deliveries and the two unloading bays (docs/TRAFFIC.md T30): a load sets off only with room on the yard
// held for all of it, so no truck stands in a bay waiting for room and keeps the other materials out.
//   node --experimental-strip-types --no-warnings --test tools/test/delivery.test.ts
import test from 'node:test';
import assert from 'node:assert/strict';
import { greenfield, roundTrip, STEPS_PER_HOUR } from './kit.ts';
import { DELIVERY_SIZE, MATERIALS, type Material } from '../../src/sim/config.ts';
import { Flatbed } from '../../src/sim/agents/trucks.ts';
import { World } from '../../src/sim/world.ts';
import { buildStatic } from '../../src/sim/scenario.ts';

/** An empty lot (nothing on site uses the yard's stock) with automatic ordering off. */
function lot(): World {
  const w = greenfield();
  w.settings.autoProcure = false;
  return w;
}
const fill = (w: World, m: Material, full: boolean) => { for (const p of w.inv.pads(m)) p.stock[m] = full ? p.cap : 0; };
const order = (w: World, m: Material) => { w.logistics.order(w, m, DELIVERY_SIZE[m], false); return w.inv.orders[w.inv.orders.length - 1]; };

test('a load with no room on the yard waits at the supplier: it never holds a bay, and other materials still come in', () => {
  const w = lot();
  fill(w, 'mep', true); fill(w, 'facade', true); fill(w, 'blocks', false);
  // ordered first: two loads with nowhere to go, enough to take both bays if they drove in
  const mep = order(w, 'mep'), facade = order(w, 'facade'), blocks = order(w, 'blocks');
  let inBayNoRoom = 0, blocksIn = -1;
  for (let k = 0; k < 6 * STEPS_PER_HOUR; k++) {
    w.step();
    for (const e of w.list) if (e instanceof Flatbed && !e.removed && e.phase === 'unloading' && e.fullSince >= 0) inBayNoRoom++;
    if (blocksIn < 0 && w.inv.yardStock('blocks') >= DELIVERY_SIZE.blocks - 1e-6) blocksIn = w.gm;
  }
  assert.equal(inBayNoRoom, 0, 'no truck stood in a bay waiting for room');
  assert.ok(blocksIn >= 0, `the blocks came in although mep and facade had no room (blocks on the yard: ${w.inv.yardStock('blocks')})`);
  assert.equal(blocks.state, 'done', 'the blocks truck unloaded and left');
  for (const o of [mep, facade]) {
    assert.equal(o.state, 'scheduled', `${o.material} held back at the supplier`);
    assert.equal(w.logistics.orderHold(w, o), 'yardFull', `${o.material}: the order says why it has not set off`);
  }
  // room made on the mep pads: that load sets off, with the room held for it
  for (const p of w.inv.pads('mep')) p.stock.mep = 0;
  let held = 0;
  for (let k = 0; k < 2 * STEPS_PER_HOUR && mep.state === 'scheduled'; k++) w.step();
  assert.equal(mep.state, 'enroute', 'the mep load set off once there was room');
  for (const p of w.inv.pads('mep')) held += w.inv.held[p.id] ?? 0;
  assert.ok(Math.abs(held - DELIVERY_SIZE.mep) < 1e-6, `room held for the whole mep load on its way in (${held})`);
});

test('a truck in with no room held for its load (an older save) takes it back rather than keep the bay', () => {
  const w = lot();
  fill(w, 'mep', false);
  const o = order(w, 'mep');
  for (let k = 0; k < 3 * STEPS_PER_HOUR && o.state === 'scheduled'; k++) w.step();
  assert.equal(o.state, 'enroute');
  const f = w.ent(o.truck) as Flatbed;
  // as read from a save from before trucks held their room, and the yard filled up meanwhile
  f.resv = []; w.logistics.holdRoom(w); fill(w, 'mep', true);
  const material = w.inv.spent.material ?? 0, n = w.inv.orders.length;
  let inBay = -1, left = -1, unitsOut = -1;
  for (let k = 0; k < 3 * STEPS_PER_HOUR && !f.removed; k++) {
    w.step();
    if (inBay < 0 && f.phase === 'unloading') inBay = w.gm;
    if (left < 0 && f.phase === 'leave') { left = w.gm; unitsOut = f.units; }
  }
  assert.ok(inBay >= 0 && left >= 0, 'it came into the bay and left again');
  assert.ok(left - inBay < 25, `it kept the bay ${(left - inBay).toFixed(0)} game minutes (not for good)`);
  assert.ok(Math.abs(unitsOut - DELIVERY_SIZE.mep) < 1e-6, `it left with the load still on the bed (${unitsOut})`);
  assert.equal(f.strapRelease, 0, 'strapped down again before it left');
  const again = w.inv.orders.slice(n);
  assert.equal(again.length, 1, 'the load is ordered to come again');
  assert.equal(again[0].material, 'mep'); assert.ok(Math.abs(again[0].units - DELIVERY_SIZE.mep) < 1e-6);
  assert.equal(w.inv.spent.material ?? 0, material, 'not paid for twice');
  assert.ok(!(w.locks.m['z:' + f.bay]?.holders ?? []).includes(f.id), 'the bay is free again');
});

test('every material\'s yard holds two truckloads: two loads of blocks go onto the two blocks pads (T31)', () => {
  const w = lot();
  for (const m of MATERIALS) assert.ok(w.inv.yardCap(m) >= 2 * DELIVERY_SIZE[m], `${m}: yard ${w.inv.yardCap(m)} for loads of ${DELIVERY_SIZE[m]}`);
  fill(w, 'blocks', false);
  const a = order(w, 'blocks'), b = order(w, 'blocks');
  for (let k = 0; k < 6 * STEPS_PER_HOUR && (a.state !== 'done' || b.state !== 'done'); k++) w.step();
  assert.equal(a.state, 'done'); assert.equal(b.state, 'done');
  for (const p of w.inv.pads('blocks')) assert.ok(Math.abs(p.stock.blocks - p.cap) < 1e-6, `${p.id} at (${p.x}, ${p.z}) full: ${p.stock.blocks}/${p.cap}`);
});

test('a save from before the second blocks pad gets it, empty, the first one moved off the facade pad, and save / load stays exact', () => {
  const w = lot();
  const pads = w.inv.pads('blocks').map((p) => p.id), added = pads[pads.length - 1];
  const d = JSON.parse(w.serialize());
  delete d.inv.stores[added];
  d.inv.stores[pads[0]].x = -6.6;   // where the first blocks pad stood, butting onto the first facade pad
  const old = new World(); old.load(JSON.stringify(d), buildStatic);
  assert.deepEqual(old.inv.pads('blocks').map((p) => p.id), pads, 'the pad is there');
  assert.equal(old.inv.stores[pads[0]].x, w.inv.stores[pads[0]].x, 'and the first one where the layout has it now');
  assert.equal(old.inv.stores[added].stock.blocks, 0, 'and empty');
  assert.deepEqual(old.inv.stores, w.inv.stores, 'the same yard as a world that had it all along');
  assert.ok(roundTrip(old, 0.5), 'and from there save / load carries on bit for bit');
});

test('orders are for whole loads: with room for 6 blocks none is ordered, with room for 8 a full load comes in', () => {
  for (const [stock, want] of [[10, 0], [8, 8]] as const) {
    const w = greenfield();
    w.settings.reorder.blocks = 0.95;   // wanting more than the yard holds, whatever is on it
    let left = stock;
    for (const p of w.inv.pads('blocks')) { p.stock.blocks = Math.min(p.cap, left); left -= p.stock.blocks; }
    const n = w.inv.orders.length;
    for (let k = 0; k < 2 * STEPS_PER_HOUR; k++) w.step();
    const blocks = w.inv.orders.slice(n).filter((o) => o.material === 'blocks');
    if (!want) { assert.equal(blocks.length, 0, `room for ${16 - stock}: no order (${JSON.stringify(blocks)})`); continue; }
    assert.equal(blocks.length, 1, `room for ${16 - stock}: one order`);
    assert.equal(blocks[0].units, want, `room for ${16 - stock}: a whole load of ${want}`);
    for (let k = 0; k < 4 * STEPS_PER_HOUR && blocks[0].state !== 'done'; k++) w.step();
    assert.equal(blocks[0].state, 'done', 'unloaded and gone');
    assert.ok(Math.abs(w.inv.yardStock('blocks') - 16) < 1e-6, `the blocks yard is full: ${w.inv.yardStock('blocks')}`);
  }
});
