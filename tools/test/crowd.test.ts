// People walking among people (src/sim/crowd.ts, docs/ANIMATION.md 走路): nobody walks through anybody. Passing
// head-on both keep right; crossing, the one with the right of way goes first; behind someone slower they follow;
// someone standing about steps out of the way; up and down the stairs people pass on their own lanes and the
// exterior stair tower is single file; at lunch everyone sits on the ground in groups, and nobody walks through
// the groups to their place.
import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { greenfield, newGame } from './kit.ts';
import { walkOverlaps } from './walkprobe.ts';
import type { World } from '../../src/sim/world.ts';
import type { Worker, Loc } from '../../src/sim/agents/worker.ts';

/** Two workers out on the open ground by the rest area, standing at (x, z), sent walking to `to`. */
function send(w: World, p: Worker, x: number, z: number, to: Loc) {
  p.mode = 'g'; p.bId = ''; p.level = 0; p.x = x; p.z = z; p.onSite = true; p.active = true; p.carry = ''; p.spotK = '';
  p.updateY(w); p.snapshot();
  assert.ok(p.goTo(w, to), `${p.name} has a way to go`);
  p.setState('arrive');
}

/** Step until both have arrived (or `secs` pass): the nearest they came to each other, every step's jump, and the
 *  first time each passed `mark`. */
function watch(w: World, a: Worker, b: Worker, secs: number, mark?: (p: Worker) => boolean, d3 = false) {
  let near = Infinity, jump = 0;
  const first = new Map<number, number>();
  for (let t = 0; t < secs && (a.state === 'arrive' || b.state === 'arrive'); t += 0.05) {
    const pa = { x: a.x, y: a.y, z: a.z }, pb = { x: b.x, y: b.y, z: b.z };
    w.step();
    jump = Math.max(jump, Math.hypot(a.x - pa.x, a.y - pa.y, a.z - pa.z), Math.hypot(b.x - pb.x, b.y - pb.y, b.z - pb.z));
    if (a.mode === b.mode && a.bId === b.bId) near = Math.min(near, d3 ? Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) : Math.hypot(a.x - b.x, a.z - b.z));
    for (const p of [a, b]) if (mark?.(p) && !first.has(p.id)) first.set(p.id, t);
  }
  return { near, jump, first };
}

test('head-on on open ground: both keep right and pass each other, never inside each other', () => {
  const w = greenfield();
  const [a, b] = w.workers();
  send(w, a, 42, -27.5, { mode: 'g', x: 48, z: -27.5 });
  send(w, b, 48, -27.5, { mode: 'g', x: 42, z: -27.5 });
  let sides = 0;
  const r = watch(w, a, b, 20, (p) => { if (Math.abs(a.x - b.x) < 0.3 && p === a) sides = Math.sign(a.z - b.z); return false; });
  assert.ok(r.near >= 0.5, `they come ${r.near.toFixed(2)} m apart`);
  // (a walks +x: its right is +z; b walks -x: its right is -z)
  assert.equal(sides, 1, 'each passes on their own right');
  assert.equal(a.state, 'idle', `${a.name} gets there`); assert.equal(b.state, 'idle', `${b.name} gets there`);
  assert.equal(w.stats.n('crowdPush'), 0, 'nobody pushes through');
});

test('crossing at right angles: the one with the right of way (the lower id) crosses first, the other gives way', () => {
  const w = greenfield();
  const [a, b] = w.workers();
  send(w, a, 42, -27.5, { mode: 'g', x: 48, z: -27.5 });
  send(w, b, 45, -30.5, { mode: 'g', x: 45, z: -24.5 });
  const r = watch(w, a, b, 25, (p) => (p === a ? p.x > 45.6 : p.z > -26.9));
  assert.ok(r.near >= 0.47, `they come ${r.near.toFixed(2)} m apart`);
  const lo = a.id < b.id ? a : b, hi = lo === a ? b : a;
  assert.ok((r.first.get(lo.id) ?? 99) < (r.first.get(hi.id) ?? 99), `${lo.name} crosses before ${hi.name}`);
  assert.equal(a.state, 'idle'); assert.equal(b.state, 'idle');
  assert.equal(w.stats.n('crowdPush'), 0, 'nobody pushes through');
});

test('behind someone slower going the same way: follows at a step, no closer', () => {
  const w = greenfield();
  const [a, b] = w.workers();
  send(w, a, 42.4, -27.5, { mode: 'g', x: 51, z: -27.5 });
  a.carry = 'formwork';   // (carrying: 85 % of walking pace)
  send(w, b, 41.3, -27.5, { mode: 'g', x: 49.8, z: -27.5 });
  let behind = Infinity;
  const r = watch(w, a, b, 30, () => { if (a.state === 'arrive' && b.state === 'arrive') behind = Math.min(behind, a.x - b.x); return false; });
  assert.ok(r.near >= 0.55, `the follower comes within ${r.near.toFixed(2)} m`);
  assert.ok(behind > 0.6, `the follower stays behind (${behind.toFixed(2)} m), not overtaking through`);
  assert.equal(w.stats.n('crowdPush'), 0, 'nobody pushes through');
});

test('someone standing about in the way: the walker gets past without walking into them', () => {
  const w = greenfield();
  const [a, b] = w.workers();
  send(w, a, 42, -27.5, { mode: 'g', x: 48, z: -27.5 });
  // (b stands idle right on a's way)
  b.mode = 'g'; b.x = 45; b.z = -27.5; b.steps = []; b.setState('idle'); b.updateY(w); b.snapshot();
  let near = Infinity;
  for (let t = 0; t < 20 && a.state === 'arrive'; t += 0.05) { w.step(); near = Math.min(near, Math.hypot(a.x - b.x, a.z - b.z)); }
  assert.equal(a.state, 'idle', `${a.name} gets past`);
  assert.ok(near >= 0.47, `they come ${near.toFixed(2)} m apart`);
  assert.equal(w.stats.n('crowdPush'), 0, 'nobody pushes through');
});

test('up and down the interior stair at the same time: each keeps to their lane, they pass, nobody jumps', () => {
  const w = newGame();
  const A = w.bmap['A'], st = A.core.stair;
  assert.ok(A.stairReadyTo(2), 'tower A has its stair up to level 2');
  const [a, b] = w.workers().filter((p) => p.trade === 'laborer');
  for (const [p, lv] of [[a, 0], [b, 2]] as const) {
    p.mode = 'b'; p.bId = 'A'; p.level = lv; p.x = st.outsideX + 0.6; p.z = st.outsideZ - 0.8; p.carry = ''; p.onSite = true; p.updateY(w); p.snapshot();
  }
  assert.ok(a.goTo(w, { mode: 'b', b: 'A', level: 2, x: st.outsideX + 0.6, z: st.outsideZ - 0.8 }));
  assert.ok(b.goTo(w, { mode: 'b', b: 'A', level: 0, x: st.outsideX + 0.6, z: st.outsideZ - 0.8 }));
  a.setState('arrive'); b.setState('arrive');
  let met = false;
  const r = watch(w, a, b, 60, () => { if (a.climbing && b.climbing) met = true; return false; }, true);
  assert.ok(met, 'they were on the same stair at the same time');
  assert.ok(r.near >= 0.45, `they come ${r.near.toFixed(2)} m apart`);
  assert.ok(r.jump < 0.2, `nobody jumps (largest step ${r.jump.toFixed(2)} m)`);
  assert.equal(a.level, 2); assert.equal(b.level, 0);
});

test('several setting off up the interior stair from side by side: they go one after another, nobody waits for good', () => {
  // (two side by side each counted the other as in front of them at the foot of the flight, and stood there for good)
  const w = newGame();
  const A = w.bmap['A'], st = A.core.stair;
  const crew = w.workers().filter((p) => p.trade === 'laborer').slice(0, 4);
  crew.forEach((p, k) => {
    p.mode = 'b'; p.bId = 'A'; p.level = 0; p.x = st.outsideX - 0.4 - (k % 2) * 0.8; p.z = st.outsideZ - 0.2 + Math.floor(k / 2) * 0.8;
    p.carry = 'facade'; p.onSite = true; p.updateY(w); p.snapshot();
    p.steps = [{ k: 'v', b: 'A', to: 2, via: 'stair' }, { k: 'b', x: st.outsideX + 1.2 + k * 1.1, z: st.outsideZ - 1.5 }]; p.pi = 0; p.setState('arrive');
  });
  let near = Infinity, t = 0;
  for (; t < 240 && crew.some((p) => p.state === 'arrive'); t += 0.05) {
    w.step();
    for (const a of crew) for (const b of crew) if (a.id < b.id && a.level === b.level) near = Math.min(near, Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z));
  }
  for (const p of crew) assert.equal(p.level, 2, `${p.name} got up (still waiting after ${t.toFixed(0)} s: ${p.state})`);
  assert.ok(near >= 0.45, `they come ${near.toFixed(2)} m apart`);
});

test('the exterior stair tower is single file: one going up waits for one coming down, nobody jumps on or off', () => {
  const w = newGame();
  const B = w.bmap['B'], acc = B.def.access;
  const [a, b] = w.workers().filter((p) => p.trade === 'laborer');
  for (const [p, lv] of [[a, 0], [b, 3]] as const) {
    p.mode = 'b'; p.bId = 'B'; p.level = lv; p.x = acc.x; p.z = acc.z; p.carry = ''; p.onSite = true; p.updateY(w); p.snapshot();
    p.steps = [{ k: 'v', b: 'B', to: lv === 0 ? 3 : 0, via: 'extStair' }]; p.pi = 0; p.setState('arrive');
  }
  // (b sets off first: a, at the foot, waits until b is down)
  w.step();
  const r = watch(w, a, b, 120, undefined, true);
  assert.ok(r.near >= 0.45, `they come ${r.near.toFixed(2)} m apart`);
  assert.ok(r.jump < 0.2, `nobody jumps (largest step ${r.jump.toFixed(2)} m)`);
  assert.equal(a.level, 3); assert.equal(b.level, 0);
});

test('a day on the demo site: walking people hardly ever come inside each other; nobody holds up the work', () => {
  const w = newGame();
  const ov = walkOverlaps(w, 4).filter((o) => o.kind !== 'stand+stand');
  // (before people looked out for each other: 150-odd in these 4 hours)
  assert.ok(ov.length <= 30, `${ov.length} times walking into someone:\n${ov.slice(0, 12).map((o) => `${o.t} ${o.kind} ${o.where} ${o.a} × ${o.b}`).join('\n')}`);
  assert.ok(w.stats.n('crowdPush') <= 15, `${w.stats.n('crowdPush')} times someone pushed past after waiting`);
  assert.ok(w.stats.n('items') >= 50, `${w.stats.n('items')} pieces built (58 without the walking rules)`);
});

test('empty lot through lunch: everyone sits on the ground in groups, and gets to their place without walking through anyone', () => {
  const w = greenfield();
  const ov = walkOverlaps(w, 3.85).filter((o) => o.kind !== 'stand+stand');
  assert.ok(ov.length <= 8, `${ov.length} times walking into someone:\n${ov.slice(0, 12).map((o) => `${o.t} ${o.kind} ${o.where} ${o.a} × ${o.b}`).join('\n')}`);
  assert.ok(w.stats.n('crowdPush') <= 10, `${w.stats.n('crowdPush')} times someone pushed past after waiting`);
  assert.ok(w.isLunch(), 'it is lunch time');
  const sat = w.workers().filter((p) => p.onSite && p.state === 'lunch' && p.anim === 'sit');
  assert.ok(sat.length >= 25, `${sat.length} sat down to eat`);
  for (const p of sat) {
    assert.equal(p.spotK, 'rest', `${p.name} sits in a group`);
    assert.ok(Math.hypot(p.x - p.spotX, p.z - p.spotZ) < 0.1, `${p.name} sits at their place`);
    assert.ok(Math.abs(p.yaw - p.spotYaw) < 1e-6, `${p.name} faces the group`);
    for (const q of sat) if (q !== p) assert.ok(Math.hypot(p.x - q.x, p.z - q.z) >= 1.0, `${p.name} and ${q.name} sit apart`);
  }
});
