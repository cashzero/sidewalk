// Floor landings: a crane only sets loads down on (or picks them up from) a floor with a floor under it and open sky
// above it. What a floor needs after the deck above has closed is craned in beforehand; the landing bay (吊料口) is the
// last part of the deck to be formed; anything else reaches a closed floor by hand through the hoist / stairs.
//   node --experimental-strip-types --no-warnings --test tools/test/landing.test.ts
import test from 'node:test';
import assert from 'node:assert/strict';
import { newGame, run } from './kit.ts';
import { lateGame } from '../../src/sim/scenario.ts';
import { F, WPS } from '../../src/sim/building.ts';
import { landingElems, landingState } from '../../src/sim/landing.ts';
import { structTop } from '../../src/sim/skyline.ts';
import type { World } from '../../src/sim/world.ts';
import type { Store } from '../../src/sim/inventory.ts';

/** Phases in which the hook (with or without its load) is down at the pick-up / set-down end of a lift. */
const AT_FROM: Record<string, string[]> = { towerCrane: ['lowerPick', 'rigWait', 'rigging'], mobileCrane: ['rigWait', 'rigging'] };
const AT_TO: Record<string, string[]> = { towerCrane: ['lowerDrop', 'release'], mobileCrane: ['lowerDrop', 'release'] };

/** The landing as built right now (element state only, independent of the planner's view). */
function physical(w: World, s: Store): 'none' | 'covered' | 'open' {
  const b = w.bmap[s.b], ix = landingElems(b, s.level);
  if (s.level > b.base && !ix.under.every((id) => b.elems[id].st & (F.FORM | F.CONC))) return 'none';
  return ix.over.some((id) => b.elems[id].st !== 0 || b.elems[id].wk > 0.02) ? 'covered' : 'open';
}

interface Watch { bad: Set<string>; floorLifts: Record<string, number> }

function watch(w: World, hours: number): Watch {
  const o: Watch = { bad: new Set(), floorLifts: {} };
  const seen = new Set<number>();
  const r = run(w, hours, { until: (ww) => { check(ww, o, seen); return false; } });
  for (const v of r.violations) o.bad.add('invariant: ' + v);
  return o;
}

function check(w: World, o: Watch, seen: Set<number>) {
  for (const e of w.list) {
    if (e.removed || (e.kind !== 'towerCrane' && e.kind !== 'mobileCrane') || !e.taskId) continue;
    const t = w.tasks.get(e.taskId); if (!t || t.type !== 'lift') continue;
    const phase = (e as unknown as { lift: { phase: string } }).lift.phase;
    for (const [end, phases] of [[t.d.from, AT_FROM[e.kind]], [t.d.to, AT_TO[e.kind]]] as const) {
      if (end.type !== 'store' || !phases.includes(phase)) continue;
      const s = w.inv.stores[end.id as string];
      if (s?.kind !== 'stage') continue;
      const p = physical(w, s);
      if (p !== 'open') o.bad.add(`${e.name} ${phase} at ${s.id} whose landing is ${p} (${t.label})`);
    }
    // the hook never goes down inside built structure
    const h = (e as unknown as { hookWorld(): { x: number; y: number; z: number } }).hookWorld();
    const top = structTop(w, h.x, h.z);
    if (top > h.y + 0.3) o.bad.add(`${e.name} hook at y ${h.y.toFixed(1)} under structure top ${top.toFixed(1)} (${phase}, ${t.label})`);
    if (!seen.has(t.id) && phase === 'release') {
      seen.add(t.id);
      const to = w.inv.stores[t.d.to.id];
      if (to?.kind === 'stage') o.floorLifts[t.d.mat] = (o.floorLifts[t.d.mat] ?? 0) + 1;
    }
  }
  // the landing bay of a deck is formed only after the rest of that deck has been taken on
  for (const b of w.buildings) for (const id of b.wps) {
    const wp = w.wps[id];
    if (wp.kind !== 'slabForm' || wp.state !== 'active') continue;
    const lid = landingElems(b, WPS.slabForm.stand(wp.lv, b.base, b.top)).over;
    const started = wp.items.some((el, k) => lid.includes(el) && (wp.claim[k] !== 0 || b.elems[el].wk > 0));
    const rest = wp.items.some((el, k) => !lid.includes(el) && wp.claim[k] === 0);
    if (started && rest) o.bad.add(`${b.id} slabForm L${wp.lv} Z${wp.zn}: landing bay started before the rest of the deck`);
  }
}

test('cranes only land on / pick from open floor landings; the landing bay closes last (prepared site, 40 h)', () => {
  const w = newGame();
  const o = watch(w, 40);
  assert.deepEqual([...o.bad].slice(0, 12), [], 'crane / landing violations');
  // the facade of the storeys above is craned in while the floor below is still open (preloaded)
  assert.ok((o.floorLifts.facade ?? 0) > 0, `facade panels craned onto floors before their ceiling closed (${JSON.stringify(o.floorLifts)})`);
  // stripped formwork is turned over by hand from the closed floors
  assert.ok((o.floorLifts.formwork ?? 0) > 0, 'formwork still craned onto the working deck');
});

test('late structure: no crane lifts into closed floors (30 h)', () => {
  const w = lateGame();
  const o = watch(w, 30);
  assert.deepEqual([...o.bad].slice(0, 12), [], 'crane / landing violations');
});

test('scenario start: closed floors already hold the facade panels craned in before their ceiling closed', () => {
  for (const w of [newGame(), lateGame()]) for (const b of [w.bmap.A, w.bmap.B]) {
    for (const id of b.wps) {
      const wp = w.wps[id];
      if (wp.kind !== 'facade' || wp.state === 'done') continue;
      const st = w.inv.stores[`stg:${b.id}:${WPS.facade.stand(wp.lv, b.base, b.top)}`];
      if (!st || landingState(w, st) !== 'covered') continue;
      // panels for the items nobody has taken on yet (the warm-up already started a few) are lying on that floor
      const left = wp.items.reduce((a, el, k) => a + (wp.claim[k] === 0 ? WPS.facade.amt(b.elems[el]) : 0), 0);
      const room = st.cap - (w.inv.total(st) - st.stock.facade);
      assert.ok(w.inv.available(st, 'facade') + 1e-6 >= Math.min(left, room), `${b.id} facade L${wp.lv}: ${left} units to go but only ${w.inv.available(st, 'facade')} on ${st.id}`);
    }
  }
});

test('every landing is an opening in the deck above, clear of columns', () => {
  const w = newGame();
  for (const b of w.buildings) {
    const s = w.construction.stageFor(w, b, Math.max(b.base, 0));
    // no column of any storey inside the landing area
    const cols = b.elems.filter((e) => e.t === 'col' && Math.abs(e.x - s.x) < 3 && Math.abs(e.z - s.z) < 1.9);
    assert.deepEqual(cols.map((e) => `${e.x},${e.z}`), [], `${b.id}: columns inside the landing area`);
    // a deck above the landing exists in the model (something to close over it)
    if (b.top > b.base + 1) assert.ok(landingElems(b, Math.max(b.base, 0)).over.length > 0, `${b.id}: landing has a deck above`);
  }
});
