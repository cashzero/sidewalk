// Exterior scaffolding: strict bottom-up erection, strict top-down dismantling, piece-by-piece SSOT
// monotonicity + 3-tier LOD, zero floating workers, and crane-assisted scaffold bundle hoisting.
//   node --experimental-strip-types --no-warnings --test tools/test/scaffold.test.ts
import test from 'node:test';
import assert from 'node:assert/strict';
import { newGame, run, roundTrip } from './kit.ts';
import { lateGame } from '../../src/sim/scenario.ts';
import { F } from '../../src/sim/building.ts';
import { HOIST } from '../../src/sim/hoistGeometry.ts';
import { forEachScaffoldPiece, scaffoldLayout, scaffoldCursor, scaffoldSpot, type ScafEmit } from '../../src/sim/scaffold.ts';
import type { Worker } from '../../src/sim/agents/worker.ts';
import type { FormLod } from '../../src/sim/formwork.ts';

function collectPieces(b: ReturnType<typeof newGame>['buildings'][number], e: ReturnType<typeof newGame>['buildings'][number]['elems'][number], wk: number, strip: boolean, lod: FormLod): ScafEmit[] {
  const out: ScafEmit[] = [];
  forEachScaffoldPiece(b, e, wk, strip, lod, (p) => out.push(p));
  return out;
}

test('SSOT piece-by-piece monotonicity, exact strip(0) === erect(1), LOD reduction, and hoist doorway clearance', () => {
  const w = newGame();
  const A = w.bmap.A;
  const f1 = A.elems.find((e) => e.t === 'scaf' && e.lv === 1 && e.ax === 1)!;
  const f2 = A.elems.find((e) => e.t === 'scaf' && e.lv === 2 && e.ax === 1)!;
  assert.ok(f1 && f2, 'A has 1F and 2F scaffold elements');

  for (const e of [f1, f2]) {
    for (const lod of [0, 1, 2] as const) {
      assert.equal(collectPieces(A, e, 0, false, lod).length, 0, `L${e.lv} LOD${lod} erect(0) is empty`);
      assert.equal(collectPieces(A, e, 1, true, lod).length, 0, `L${e.lv} LOD${lod} strip(1) is empty`);
      const fullErect = collectPieces(A, e, 1, false, lod);
      const startStrip = collectPieces(A, e, 0, true, lod);
      assert.ok(fullErect.length > 0, `L${e.lv} LOD${lod} erect(1) non-empty`);
      assert.deepEqual(startStrip, fullErect, `L${e.lv} LOD${lod} strip(0) matches erect(1) exactly`);

      let prevE = 0;
      let prevS = startStrip.length;
      for (let k = 1; k <= 25; k++) {
        const wk = k / 25;
        const ec = collectPieces(A, e, wk, false, lod).length;
        const sc = collectPieces(A, e, wk, true, lod).length;
        assert.ok(ec >= prevE, `L${e.lv} LOD${lod} erect count monotonic at wk=${wk}`);
        assert.ok(sc <= prevS, `L${e.lv} LOD${lod} strip count monotonic at wk=${wk}`);
        prevE = ec; prevS = sc;
      }
    }
    const c0 = collectPieces(A, e, 1, false, 0).length;
    const c1 = collectPieces(A, e, 1, false, 1).length;
    const c2 = collectPieces(A, e, 1, false, 2).length;
    assert.ok(c0 > c1 && c1 > c2, `L${e.lv} LOD0 (${c0}) > LOD1 (${c1}) > LOD2 (${c2})`);
  }

  // 1F LOD0 includes screw-jack base plates; 2F does not
  assert.ok(collectPieces(A, f1, 1, false, 0).some((p) => p.kind === 'jack'), '1F LOD0 has base jacks');
  assert.ok(!collectPieces(A, f2, 1, false, 0).some((p) => p.kind === 'jack'), '2F LOD0 has no ground jacks');

  // Building A east wall respects hoist doorway opening
  const doorZ = A.def.access.z;
  const east = A.elems.filter((e) => e.t === 'scaf' && e.lv === 2 && e.ax === 3);
  for (const e of east) {
    const L = scaffoldLayout(A, e);
    for (const bay of L.bays) {
      const z0 = bay.u - bay.w / 2, z1 = bay.u + bay.w / 2;
      const overlapsDoor = z1 > doorZ - HOIST.portalHalf + 1e-4 && z0 < doorZ + HOIST.portalHalf - 1e-4;
      assert.equal(overlapsDoor, false, `East bay [${z0.toFixed(2)}, ${z1.toFixed(2)}] clears hoist doorway`);
    }
  }
});

test('scenario starts never leave upper-storey scaffolding floating over stripped lower storeys', () => {
  for (const [name, w] of [['newGame', newGame()], ['lateGame', lateGame()]] as const) {
    for (const b of w.buildings) {
      for (let s = 2; s <= b.top; s++) {
        const up = b.elems.filter((e) => e.t === 'scaf' && e.lv === s);
        const dn = b.elems.filter((e) => e.t === 'scaf' && e.lv === s - 1);
        const anyUpStanding = up.some((e) => (e.st & F.DONE) && !(e.st & F.STRIP));
        const anyDnStripped = dn.some((e) => !!(e.st & F.STRIP));
        assert.equal(anyUpStanding && anyDnStripped, false, `${name} ${b.id} L${s} scaffold stands over stripped L${s - 1}`);
      }
    }
  }
});

test('strict top-down dismantling, crane bundle hoisting, zero floating workers, and continuous climbing (lateGame B)', () => {
  const w = lateGame();
  const B = w.bmap.B;
  const badOrder: string[] = [];
  const floatingIdle: string[] = [];
  const bigJumps: string[] = [];
  let sawCarryScaf = false;
  let sawScafBundleWait = false;
  let sawScafBundleLift = false;
  let sawScafBundleGround = false;
  let sawClimbOnScaf = false;
  let sawMidStrip = false;
  const outIdleT = new Map<number, number>();

  const r = run(w, 72, {
    until: (ww) => {
      // 1. Check strict top-down dismantling & bottom-up erection invariants on every building
      for (const b of ww.buildings) {
        const scafWPs = b.wps.map((id) => ww.wps[id]).filter((wp) => wp.kind === 'scaffold');
        const downWPs = b.wps.map((id) => ww.wps[id]).filter((wp) => wp.kind === 'scaffoldDown');
        for (const wp of scafWPs) {
          if (wp.lv > 1 && (wp.state === 'active' || wp.state === 'done')) {
            const below = scafWPs.find((x) => x.lv === wp.lv - 1);
            if (below && below.state !== 'done') badOrder.push(`${b.id} scaffold L${wp.lv} started before L${wp.lv - 1} done`);
          }
        }
        for (const wp of downWPs) {
          if (wp.lv < b.top && (wp.state === 'active' || wp.state === 'done')) {
            const above = downWPs.find((x) => x.lv === wp.lv + 1);
            if (above && above.state !== 'done') badOrder.push(`${b.id} scaffoldDown L${wp.lv} started before L${wp.lv + 1} done`);
          }
        }
        // Check no waiting scaffold bundle sits over an already-stripped lower storey
        for (const sb of ww.logistics.scafBundles) {
          if (sb.state === 'wait') {
            sawScafBundleWait = true;
            const lower = ww.bmap[sb.b].elems.filter((e) => e.t === 'scaf' && e.lv === sb.lv - 1);
            if (lower.some((e) => !!(e.st & F.STRIP))) badOrder.push(`bundle #${sb.id} on ${sb.b} L${sb.lv - 1} over stripped scaffold`);
          } else if (sb.state === 'lifting') sawScafBundleLift = true;
          else if (sb.state === 'ground') sawScafBundleGround = true;
        }
      }

      // 2. Check workers: carry, climbing smoothness, never idling outside bRect, standing on real scaffold
      for (const e of ww.list) {
        if (e.kind !== 'worker') continue;
        const wk = e as Worker;
        if (wk.carry === 'scaffold') sawCarryScaf = true;
        if (wk.mode === 'b' && wk.bId) {
          const b = ww.bmap[wk.bId];
          const rect = b.rect;
          const outside = wk.x < rect.x0 - 0.05 || wk.x > rect.x1 + 0.05 || wk.z < rect.z0 - 0.05 || wk.z > rect.z1 + 0.05;
          if (wk.state === 'idle' && !wk.moving && outside) {
            const acc = (outIdleT.get(wk.id) ?? 0) + 1;
            outIdleT.set(wk.id, acc);
            if (acc > 2) floatingIdle.push(`${wk.name} idled outside ${b.id} at (${wk.x.toFixed(1)},${wk.y.toFixed(1)},${wk.z.toFixed(1)})`);
          } else outIdleT.set(wk.id, 0);

          const t = wk.taskId ? ww.tasks.get(wk.taskId) : undefined;
          if (t?.type === 'elem' && t.d.sk && wk.phase === 'work') {
            if (wk.anim === 'climb') sawClimbOnScaf = true;
            const el = b.elems[t.d.el];
            if (t.d.strip && el.wk > 0.15 && el.wk < 0.85) sawMidStrip = true;
            // Single-tick continuity check (wk.py is previous tick's y; max step at 20 Hz is 0.04 m)
            if (Math.abs(wk.y - wk.py) > 0.08) {
              bigJumps.push(`${wk.name} y jumped ${wk.py.toFixed(2)} -> ${wk.y.toFixed(2)}`);
            }
          }
        } else {
          outIdleT.set(wk.id, 0);
        }
      }
      const bDown1 = B.wps.map((id) => ww.wps[id]).find((wp) => wp.kind === 'scaffoldDown' && wp.lv === 1);
      return bDown1?.state === 'done' && sawScafBundleGround;
    },
  });

  assert.deepEqual([...new Set(r.violations)], [], 'sim invariant violations');
  assert.deepEqual([...new Set(badOrder)], [], 'erection / dismantling order violations');
  assert.deepEqual([...new Set(floatingIdle)], [], 'workers idling outside building');
  assert.deepEqual([...new Set(bigJumps)], [], 'worker vertical teleports on scaffold');
  assert.ok(sawMidStrip, 'observed piece-by-piece scaffold dismantling');
  assert.ok(sawClimbOnScaf, 'observed worker smoothly climbing between scaffold tiers');
  assert.ok(sawCarryScaf, 'observed worker carrying scaffold frame bundle');
  assert.ok(sawScafBundleWait, 'observed dismantled scaffold bundle waiting on lower platform');
  assert.ok(sawScafBundleLift, 'observed crane hoisting dismantled scaffold bundle');
  assert.ok(sawScafBundleGround, 'observed crane landing dismantled scaffold bundle on ground');
});

test('scaffoldCursor and scaffoldSpot keep worker on physically existing surfaces across all stages', () => {
  const w = newGame();
  const A = w.bmap.A;
  for (const lv of [1, 2]) {
    const e = A.elems.find((x) => x.t === 'scaf' && x.lv === lv && x.ax === 1)!;
    const L = scaffoldLayout(A, e);
    for (const strip of [false, true]) {
      for (let k = 0; k <= 40; k++) {
        const c = scaffoldCursor(L, k / 40, strip);
        const s = scaffoldSpot(L, c.si, c.i, strip);
        assert.ok(Number.isFinite(s.x) && Number.isFinite(s.y) && Number.isFinite(s.z), 'finite spot');
        // Never below ground (1F ground = 0, 2F can step down to 1F mid-tier > 0)
        assert.ok(s.y >= 0, `L${lv} strip=${strip} spot y=${s.y} >= 0`);
      }
    }
  }
});

test('save / load mid-scaffoldDown with active scaffold bundles continues bit-identically', () => {
  const w = lateGame();
  run(w, 48, {
    until: (ww) => ww.logistics.scafBundles.some((sb) => sb.state === 'wait' || sb.state === 'lifting'),
  });
  assert.ok(w.logistics.scafBundles.length > 0, 'reached active scaffold bundle state');
  assert.ok(roundTrip(w, 6), 'save/load round-trip bit-identical');
});
