// Formwork goes in and comes off piece by piece (src/sim/formwork.ts): full-size panels, clamps, walers, joists and
// props placed/stripped in physical order while carpenters walk and climb step ladders with the work.
import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { newGame, progress, roundTrip, STEPS_PER_HOUR } from './kit.ts';
import { F, type Elem, type ElemType } from '../../src/sim/building.ts';
import { formworkLayout, forEachFormBox, formworkKindFor, type FormKind, type FormBoxKind, type FormLod } from '../../src/sim/formwork.ts';
import { SIM_DT } from '../../src/sim/config.ts';
import type { World } from '../../src/sim/world.ts';
import type { Worker } from '../../src/sim/agents/worker.ts';

function basement(): World {
  const w = newGame();
  progress(w, 'C', (k) => k === 'retainingPile' || k === 'excavate' || k === 'pitCompact' || k.startsWith('blinding') || k === 'gbeamRebar' || k.startsWith('raft'));
  w.earth.pits.C.done = true;
  return w;
}

test('every kind of formwork erects and strips piece by piece at full size in physical order', () => {
  const w = basement();
  const cases: [FormKind, ElemType, string][] = [
    ['raft', 'raft', 'B'], ['col', 'col', 'A'], ['wall', 'wall', 'C'], ['beam', 'beam', 'A'], ['slab', 'slab', 'A'],
  ];
  for (const [kind, t, bid] of cases) {
    const b = w.bmap[bid];
    const elems = b.elems.filter((x) => x.t === t && (t !== 'raft' || x.ix === 0 || x.iz === 0)).slice(0, 4);
    assert.ok(elems.length > 0, `found ${kind} elements`);
    for (const e of elems) {
      const L = formworkLayout(b, e, kind);
      const boxes = (wk: number, strip: boolean) => {
        const out: { k: FormBoxKind; s: string }[] = [];
        forEachFormBox(L, e, wk, strip, (k, ...nums) => {
          for (const v of nums) assert.ok(Number.isFinite(v), `${kind} finite coords`);
          out.push({ k, s: `${k}:${nums.map((v) => v.toFixed(4)).join(',')}` });
        });
        return out;
      };
      const full = boxes(1, false);
      const fullSet = new Set(full.map((x) => x.s));
      assert.ok(full.length >= 6, `${kind} has multiple pieces (${full.length})`);
      assert.equal(boxes(0, false).length, 0, `${kind} starts empty`);
      // Erect: monotonically non-decreasing, always exact subset of full
      let prev = 0;
      for (let i = 0; i <= 200; i++) {
        const cur = boxes(i / 200, false);
        assert.ok(cur.length >= prev, `${kind} erect monotonic at ${i / 200}`);
        for (const x of cur) assert.ok(fullSet.has(x.s), `${kind} erect piece matches finished set`);
        prev = cur.length;
      }
      // Strip: starts identical to erect(1), monotonically non-increasing, ends empty
      const strip0 = boxes(0, true);
      assert.deepEqual(strip0.map((x) => x.s), full.map((x) => x.s), `${kind} strip(0) matches erect(1)`);
      prev = strip0.length;
      for (let i = 0; i <= 200; i++) {
        const cur = boxes(i / 200, true);
        assert.ok(cur.length <= prev, `${kind} strip monotonic at ${i / 200}`);
        for (const x of cur) assert.ok(fullSet.has(x.s), `${kind} strip piece matches finished set`);
        prev = cur.length;
      }
      assert.equal(boxes(1, true).length, 0, `${kind} strip(1) is empty`);
      // Verify physical strip order for slab (props come down before deck sheets)
      if (kind === 'slab') {
        let propsGone = false, deckSeenAfter = false;
        for (let i = 1; i < 200; i++) {
          const cur = boxes(i / 200, true);
          const nProp = cur.filter((x) => x.k === 'prop').length;
          const nDeck = cur.filter((x) => x.k === 'deck').length;
          if (nProp === 0) propsGone = true;
          if (propsGone && nDeck > 0) deckSeenAfter = true;
        }
        assert.ok(deckSeenAfter, 'slab strips props before prying plywood deck sheets');
      }
    }
  }
});

test('formwork 3-tier LOD adds backing ribs & tie hardware at LOD0 and culls fine joists at LOD2', () => {
  const w = basement();
  const countBoxes = (bid: string, t: ElemType, kind: FormKind, lod: FormLod) => {
    const b = w.bmap[bid];
    const e = b.elems.find((x) => x.t === t && (t !== 'raft' || x.ix === 0))!;
    const L = formworkLayout(b, e, kind);
    const out: FormBoxKind[] = [];
    forEachFormBox(L, e, 1, false, (k) => out.push(k), lod);
    return out;
  };
  for (const [bid, t, kind] of [['A', 'col', 'col'], ['C', 'wall', 'wall'], ['A', 'beam', 'beam'], ['B', 'raft', 'raft']] as [string, ElemType, FormKind][]) {
    const l0 = countBoxes(bid, t, kind, 0), l1 = countBoxes(bid, t, kind, 1);
    assert.ok(l0.length > l1.length, `${kind}: LOD0 (${l0.length}) has more detail pieces than LOD1 (${l1.length})`);
  }
  const wall0 = countBoxes('C', 'wall', 'wall', 0);
  assert.ok(wall0.includes('tie'), 'wall LOD0 includes form-tie wing-nut hardware');
  const slab1 = countBoxes('A', 'slab', 'slab', 1), slab2 = countBoxes('A', 'slab', 'slab', 2);
  assert.ok(slab2.length < slab1.length, `slab: LOD2 (${slab2.length}) culls secondary joists vs LOD1 (${slab1.length})`);
});

test('upper floor floorYAt transitions smoothly from formwork deck to rebar mat to cast concrete', () => {
  const w = newGame();
  const b = w.bmap.A;
  const sl = b.elems.find((e) => e.t === 'slab' && e.lv === 6)!;
  const top = b.levelY(6);
  sl.st = F.FORM; sl.fill = 0;
  assert.ok(Math.abs(b.floorYAt(6, sl.x, sl.z, 0) - (top - 0.205)) < 1e-6, 'stands on plywood deck before rebar');
  sl.st = F.FORM | F.REBAR;
  assert.ok(Math.abs(b.floorYAt(6, sl.x, sl.z, 0) - (top - 0.03)) < 1e-6, 'stands on top rebar mat before pour');
  sl.st = F.FORM | F.REBAR | F.CONC; sl.fill = 1;
  assert.ok(Math.abs(b.floorYAt(6, sl.x, sl.z, 0) - top) < 1e-6, 'stands on cast slab after pour');
});

function watchFormwork(w: World, hours: number) {
  const prev = new Map<number, { x: number; y: number; z: number }>();
  const wkPrev = new Map<string, number>();
  const seen = new Set<string>();
  let ladderSteps = 0, worked = 0, stripped = 0, returned = 0;
  for (let s = 0; s < hours * STEPS_PER_HOUR; s++) {
    w.step();
    const workers: Worker[] = [];
    for (const wk of w.workers()) {
      const t = wk.taskId ? w.tasks.get(wk.taskId) : undefined;
      const isForm = !!t && t.type === 'elem' && !!t.d.fk;
      const on = isForm && (wk.phase === 'work' || wk.phase === 'complete');
      const p = prev.get(wk.id);
      prev.set(wk.id, { x: wk.x, y: wk.y, z: wk.z });
      if (isForm && wk.phase === 'return' && wk.carry === 'formwork') returned++;
      if (!on) { if (wk.trade === 'carpenter') assert.equal(wk.lad, 0, `${wk.name} folds ladder before leaving`); continue; }
      const tag = `${t!.d.fk}:${t!.d.strip ? 'strip' : 'form'}`;
      seen.add(tag);
      if (wk.lad) ladderSteps++;
      if (p) {
        const dxz = Math.hypot(wk.x - p.x, wk.z - p.z), dy = Math.abs(wk.y - p.y);
        assert.ok(dxz <= 1.1 * SIM_DT + 1e-9, `${wk.name} walks smoothly (${dxz.toFixed(3)} m/step)`);
        assert.ok(dy <= 0.8 * SIM_DT + 1e-9, `${wk.name} climbs smoothly (${dy.toFixed(3)} m/step)`);
        const e: Elem = w.bmap[t!.b].elems[t!.d.el], key = `${t!.b}:${e.id}:${t!.d.strip}`;
        const before = wkPrev.get(key);
        if (before !== undefined && wk.phase === 'work' && e.wk > before) {
          worked++;
          if (t!.d.strip) stripped++;
          assert.ok(dxz < 1e-9 && dy < 1e-9, `${wk.name} advances ${tag} only while standing at piece`);
        }
        wkPrev.set(key, e.wk);
      }
      if (wk.phase === 'work') workers.push(wk);
    }
    for (let a = 0; a < workers.length; a++) for (let b = a + 1; b < workers.length; b++) {
      const A = workers[a], B = workers[b];
      if (A.mode === B.mode && A.bId === B.bId && A.level === B.level) {
        assert.ok(Math.hypot(A.x - B.x, A.z - B.z) >= 0.45, `${A.name} and ${B.name} stay clear during formwork`);
      }
    }
  }
  return { seen, ladderSteps, worked, stripped, returned };
}

test('carpenters walk and climb ladders while erecting and stripping raft, column, beam and slab formwork', () => {
  const w = newGame();
  const r = watchFormwork(w, 12);
  assert.ok(r.worked > 500, `formwork work steps observed (${r.worked})`);
  assert.ok(r.stripped > 100, `stripping steps observed (${r.stripped})`);
  assert.ok(r.returned > 0, 'stripped formwork is carried back to floor staging');
  assert.ok(r.ladderSteps > 0, 'column formwork uses step ladders');
  for (const tag of ['col:form', 'col:strip', 'beam:form', 'slab:form']) {
    assert.ok(r.seen.has(tag), `observed ${tag} (seen: ${[...r.seen].join(', ')})`);
  }
  for (const id in w.wps) {
    const wp = w.wps[id];
    if (wp.kind.endsWith('Form') || wp.kind.endsWith('Strip')) {
      for (const el of wp.items) assert.ok(formworkKindFor(wp.kind, w.bmap[wp.b].elems[el]));
    }
  }
});

test('basement wall formwork erects and strips with ladders and saves/loads identically mid-climb', () => {
  const w = basement();
  progress(w, 'C', (k, lv) => k === 'colRebar' && lv === 0);
  let foundLadder = false;
  for (let s = 0; s < 4 * STEPS_PER_HOUR && !foundLadder; s++) {
    w.step();
    foundLadder = w.workers().some((q) => q.trade === 'carpenter' && q.lad === 1);
  }
  assert.ok(foundLadder, 'carpenter climbs step ladder on C basement wall / column formwork');
  assert.ok(roundTrip(w, 0.2), 'mid-ladder formwork save/load is bit-identical');
});
