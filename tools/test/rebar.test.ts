// Rebar goes in piece by piece (src/sim/rebar.ts): the drawn pieces are the finished cage / mat's own pieces at full
// size, and the fixer walks (and climbs a step ladder) with the work instead of standing at one spot while it grows.
import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { newGame, progress, roundTrip, STEPS_PER_HOUR } from './kit.ts';
import { type Elem, type ElemType } from '../../src/sim/building.ts';
import { rebarLayout, forEachRebarBox, rebarKindFor, type RebarKind } from '../../src/sim/rebar.ts';
import { SIM_DT } from '../../src/sim/config.ts';
import type { World } from '../../src/sim/world.ts';
import type { Worker } from '../../src/sim/agents/worker.ts';

/** The demo site with C's basement excavated and its raft cast, so its walls and columns get their bars too. */
function basement(): World {
  const w = newGame();
  progress(w, 'C', (k) => k === 'retainingPile' || k === 'excavate' || k === 'pitCompact' || k.startsWith('blinding') || k === 'gbeamRebar' || k.startsWith('raft'));
  w.earth.pits.C.done = true;
  return w;
}

test('every kind of rebar goes in piece by piece at full size: what is drawn is always the start of the finished set', () => {
  const w = basement();
  const kinds: [RebarKind, ElemType, string][] = [['gbeam', 'gbeam', 'B'], ['raft', 'raft', 'B'], ['slab', 'slab', 'A'], ['col', 'col', 'A'], ['wall', 'wall', 'C'], ['beam', 'beam', 'A']];
  for (const [kind, t, bid] of kinds) {
    const b = w.bmap[bid];
    for (const e of b.elems.filter((x) => x.t === t).slice(0, 4)) {
      const L = rebarLayout(b, e, kind);
      const boxes = (wk: number) => { const out: string[] = []; forEachRebarBox(L, e, wk, (...a) => { for (const v of a.slice(1) as number[]) assert.ok(Number.isFinite(v)); out.push(a.join()); }); return out; };
      const full = boxes(1);
      assert.ok(full.length > 10, `${kind} has its pieces`);
      let prev = 0;
      for (let i = 0; i <= 400; i++) {
        const cur = boxes(i / 400);
        assert.ok(cur.length >= prev, `${kind}: pieces only ever get added`);
        assert.deepEqual(cur, full.slice(0, cur.length), `${kind} at ${i / 400}: the pieces in are the finished ones, not scaled`);
        prev = cur.length;
      }
      assert.equal(boxes(0).length, 0);
    }
  }
});

/**
 * Step the world `hours`, checking every fixer putting rebar in: moves at most a shuffle / step / climb per step,
 * puts pieces in only while standing still, keeps clear of the other fixers and folds the ladder before leaving.
 */
function watch(w: World, hours: number) {
  const prev = new Map<number, { x: number; y: number; z: number }>();
  const wkPrev = new Map<string, number>();
  const seen = new Set<string>();
  let ladderSteps = 0, worked = 0;
  for (let s = 0; s < hours * STEPS_PER_HOUR; s++) {
    w.step();
    const fixers: Worker[] = [];
    for (const wk of w.workers()) {
      const t = wk.taskId ? w.tasks.get(wk.taskId) : undefined;
      const on = !!t && t.type === 'elem' && !!t.d.mk && (wk.phase === 'work' || wk.phase === 'complete');
      const p = prev.get(wk.id);
      prev.set(wk.id, { x: wk.x, y: wk.y, z: wk.z });
      if (!on) { if (wk.trade === 'rebar') assert.equal(wk.lad, 0, `${wk.name} folds the ladder before leaving the work`); continue; }
      seen.add(t!.d.mk);
      if (wk.lad) ladderSteps++;
      if (p) {
        const dxz = Math.hypot(wk.x - p.x, wk.z - p.z), dy = Math.abs(wk.y - p.y);
        assert.ok(dxz <= 1.1 * SIM_DT + 1e-9, `${wk.name} walks with the work (moved ${dxz.toFixed(3)} m in one step)`);
        assert.ok(dy <= 0.8 * SIM_DT + 1e-9, `${wk.name} steps / climbs up and down (moved ${dy.toFixed(3)} m in one step)`);
        // the work only advances while the fixer stands at the piece
        const e: Elem = w.bmap[t!.b].elems[t!.d.el], key = `${t!.b}:${e.id}`;
        const before = wkPrev.get(key);
        if (before !== undefined && wk.phase === 'work' && e.wk > before) { worked++; assert.ok(dxz < 1e-9 && dy < 1e-9, `${wk.name} puts a ${t!.d.mk} piece in only while standing at it (moved ${dxz.toFixed(3)} m)`); }
        wkPrev.set(key, e.wk);
      }
      if (wk.phase === 'work') fixers.push(wk);
    }
    for (let a = 0; a < fixers.length; a++) for (let b = a + 1; b < fixers.length; b++) {
      const A = fixers[a], B = fixers[b];
      if (A.mode === B.mode && A.bId === B.bId && A.level === B.level) assert.ok(Math.hypot(A.x - B.x, A.z - B.z) >= 0.45, `${A.name} and ${B.name} stand clear of each other`);
    }
  }
  return { seen, ladderSteps, worked };
}

test('fixers walk with the raft mat, column cages, beam cages and slab mats they put in, and never stand inside each other', () => {
  const w = newGame();
  const r = watch(w, 12);
  assert.ok(r.worked > 1000);
  for (const k of ['raft', 'col', 'beam', 'slab']) assert.ok(r.seen.has(k), `${k} rebar was put in during the run`);
  const done = (kind: string, b: string) => Object.values(w.wps).filter((p) => p.b === b && p.kind === kind && p.state === 'done').length;
  assert.equal(done('raftRebar', 'B'), 1, 'the raft rebar still finishes');
  for (const id in w.wps) { const wp = w.wps[id]; if (wp.kind.endsWith('Rebar')) for (const el of wp.items) assert.ok(rebarKindFor(wp.kind, w.bmap[wp.b].elems[el])); }
});

test('basement walls and columns: fixers walk along the wall and tie the high bars from a step ladder', () => {
  const w = basement();
  // the demo opens with the tower crane jacking itself up three sections (docs/TOWER_CRANE.md): held off other lifts
  // while it climbs, it brings C's bars down between strokes, and the storey's columns finish about 1.5 h after (≈ 8.6 h)
  const r = watch(w, 10);
  for (const k of ['wall', 'col']) assert.ok(r.seen.has(k), `${k} rebar was put in during the run`);
  assert.ok(r.ladderSteps > 0, 'high hoops / wall bars are tied from a step ladder');
  assert.ok(Object.values(w.wps).some((p) => p.b === 'C' && p.kind === 'colRebar' && p.state === 'done'), 'the basement storey\'s rebar finishes');
});

test('a fixer up a step ladder saves and loads mid-climb and carries on identically', () => {
  const w = basement();
  let found = false;
  for (let s = 0; s < 3 * STEPS_PER_HOUR && !found; s++) { w.step(); found = w.workers().some((q) => q.lad === 1); }
  assert.ok(found, 'a ladder goes up');
  assert.ok(roundTrip(w, 0.2));
});
