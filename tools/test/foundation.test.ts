// Foundation engineering regression tests (docs/FOUNDATION.md Stages 1-3):
//   - Building A shallow excavation (0.6 m) before raft rebar
//   - Pit-bottom compaction (hand plate compactor on shallow pits, roller via ramp on deep pit C)
//   - PC blinding concrete poured progressively (never appearing instantaneously on dig completion)
//   - Raft side formwork stays after pour and is stripped back to staging stock after curing
//   - First-storey column starter bars owned once per column grid node inside raft rebar
//   - Shallow pit 1 m margin backfill raising perimeter terrain back to grade
//   - Continuous worker standing height on pit floor / blinding / rebar and legacy-save compatibility
//   - Stage 2 ground beams (rebar cage, blinding & concrete)
//   - Stage 3 cast-in-place piles on tall buildings, pile-head chipping, pileRig pack-up on off-hire,
//     and dynamic C retaining soldier piles + progressive timber lagging
//   node --experimental-strip-types --no-warnings --test tools/test/foundation.test.ts
import test from 'node:test';
import assert from 'node:assert/strict';
import { greenfield, newGame, run, fmt, progress, roundTrip, STEPS_PER_HOUR } from './kit.ts';
import { F } from '../../src/sim/building.ts';
import { SURF } from '../../src/sim/terrain.ts';
import { SIM_DT } from '../../src/sim/config.ts';
import { bRect } from '../../src/sim/layout.ts';
import { rebarLayout, forEachRebarBox } from '../../src/sim/rebar.ts';
import { LAG, forEachLaggingBox, lagPlankY, type LagPlankBox } from '../../src/sim/lagging.ts';
import { World } from '../../src/sim/world.ts';
import { buildStatic } from '../../src/sim/scenario.ts';
import type { PileRig } from '../../src/sim/agents/pileRig.ts';

test('first-storey column starter bars: every grid node owned by exactly one raft bay and rises 1.2 m above raft', () => {
  const w = greenfield();
  for (const b of w.buildings) {
    const owned = new Set<string>();
    let totalStarters = 0;
    for (const e of b.elems.filter((x) => x.t === 'raft')) {
      const L = rebarLayout(b, e, 'raft');
      assert.ok(L.stages.some((s) => s.k === 'starter'), `${b.id} raft has starter stage`);
      for (const s of L.starters) {
        const key = `${Math.round((e.x + s.x) * 10)},${Math.round((e.z + s.z) * 10)}`;
        assert.ok(!owned.has(key), `${b.id}: duplicate starter column at ${key}`);
        owned.add(key);
        totalStarters++;
      }
      let maxY = -Infinity;
      forEachRebarBox(L, e, 1, (_k, _x, y, _z, _sx, sy) => { maxY = Math.max(maxY, y + sy / 2); });
      assert.ok(maxY >= b.levelY(b.base) + 1.15, `${b.id} raft starter bars rise above raft top (maxY=${maxY.toFixed(2)})`);
    }
    assert.equal(totalStarters, (b.nx + 1) * (b.nz + 1), `${b.id}: all ${(b.nx + 1) * (b.nz + 1)} column nodes have starter bars`);
  }
});

test('greenfield Stages 1-3: shallow pits, hand compact, progressive blinding, piling, pile-head chipping, ground beams & C retaining wall', () => {
  const w = greenfield();
  const A = w.bmap.A, B = w.bmap.B;
  assert.ok(w.earth.pits.A, 'Building A has a shallow pit');
  assert.ok(w.earth.pits.A.shallow, 'Building A pit is shallow');
  // initially zero blinding everywhere
  for (const e of [...A.elems, ...B.elems].filter((x) => x.t === 'raft')) {
    assert.equal(e.bFill, 0, 'no blinding before excavation');
  }
  // height-based piling rule: only tall building A (>= 20 m) has foundation piles
  assert.equal(A.elems.filter((e) => e.t === 'pile').length, 20, 'A (12F) has 20 column piles');
  assert.equal(B.elems.filter((e) => e.t === 'pile').length, 0, 'B (3F) has no piles');
  assert.equal(w.bmap.C.elems.filter((e) => e.t === 'pile').length, 0, 'C (4F) has no piles');
  assert.equal(w.bmap.D.elems.filter((e) => e.t === 'pile').length, 0, 'D (2F) has no piles');
  // all buildings have ground beams along column grid lines
  for (const b of w.buildings) {
    assert.ok(b.elems.filter((e) => e.t === 'gbeam').length > 0, `${b.id} has ground beams`);
  }
  // C retaining piles & lagging start at 0 in greenfield (no static pre-existing wall)
  const pitC = w.earth.pits.C;
  assert.ok(pitC.piles.length >= 25, 'C has perimeter soldier piles');
  assert.ok(pitC.piles.every((p) => p.driven === 0), 'C soldier piles start undriven in greenfield');
  assert.ok(pitC.bays.every((b) => b.depth === 0), 'C lagging starts uninstalled in greenfield');

  let sawBlindingGrowth = false;
  let sawHandCompact = false;
  let maxPitFloorDy = 0;
  let pitFloorY = 0;
  let blindingY = 0;
  let sawPileDrill = false, sawPileChip = false, sawGbeamRebar = false, sawRetainDrive = false, sawLagInstall = false;
  const prevY = new Map<number, number>();
  const aRafts = A.elems.filter((x) => x.t === 'raft');
  const bRafts = B.elems.filter((x) => x.t === 'raft');
  const prevBFillA = new Float64Array(aRafts.length);
  const prevBFillB = new Float64Array(bRafts.length);
  const hasActiveBlinding = (bId: string) => {
    for (const k in w.logistics.jobs) {
      const j = w.logistics.jobs[k];
      if (j.blinding && j.state === 'active' && j.b === bId) return true;
    }
    return false;
  };

  for (let h = 1; h <= 84; h++) {
    for (let s = 0; s < STEPS_PER_HOUR; s++) {
      const blindA = hasActiveBlinding('A'), blindB = hasActiveBlinding('B');
      w.step();
      // check bFill only increases when a blinding job is active for that building
      for (let i = 0; i < aRafts.length; i++) {
        const bf = aRafts[i].bFill;
        if (bf > prevBFillA[i] + 1e-6) {
          sawBlindingGrowth = true;
          assert.ok(blindA, 'A blinding increased only during an active blinding pour job');
          assert.ok(w.earth.pits.A.done, 'A pit finished before blinding');
        }
        prevBFillA[i] = bf;
      }
      for (let i = 0; i < bRafts.length; i++) {
        const bf = bRafts[i].bFill;
        if (bf > prevBFillB[i] + 1e-6) {
          sawBlindingGrowth = true;
          assert.ok(blindB, 'B blinding increased only during an active blinding pour job');
          assert.ok(w.earth.pits.B.done, 'B pit finished before blinding');
        }
        prevBFillB[i] = bf;
      }
      // track hand compactors and continuous standing height on pit floors
      const bwpDone = w.findWP('B', 'blinding')?.state === 'done';
      const rwpDone = w.findWP('B', 'raftPour')?.state === 'done';
      for (const wk of w.workers()) {
        if (wk.anim === 'compact') {
          sawHandCompact = true;
          pitFloorY = Math.min(pitFloorY, wk.y);
        }
        if (wk.anim === 'chip') sawPileChip = true;
        if (wk.mode === 'b' && wk.bId === 'B' && wk.level === B.base) {
          const py = prevY.get(wk.id);
          if (py !== undefined) maxPitFloorDy = Math.max(maxPitFloorDy, Math.abs(wk.y - py));
          if (bwpDone && !rwpDone && wk.anim === 'walk') blindingY = Math.min(blindingY, wk.y);
        }
        prevY.set(wk.id, wk.y);
      }
      if (s % 20 === 0) {
        if (!sawPileDrill && A.elems.some((e) => e.t === 'pile' && !(e.st & F.CONC) && e.wk > 0.2 && e.wk < 0.9)) sawPileDrill = true;
        if (!sawGbeamRebar && w.findWP('B', 'gbeamRebar')?.state === 'done') sawGbeamRebar = true;
        if (!sawRetainDrive && pitC.piles.some((p) => p.driven > 0 && p.driven < 1)) sawRetainDrive = true;
        if (!sawLagInstall && pitC.bays.some((b) => b.depth > 0.3)) sawLagInstall = true;
      }
    }
    const aRebar = w.findWP('A', 'raftRebar')!;
    const bRebar = w.findWP('B', 'raftRebar')!;
    if (aRebar.state !== 'locked' && bRebar.state !== 'locked') break;
  }

  assert.ok(sawHandCompact, 'hand plate compactor worked in shallow pits');
  assert.ok(sawBlindingGrowth, 'PC blinding grew progressively during pour');
  assert.ok(pitFloorY < -0.45, `compacting worker stood on pit floor (min y=${pitFloorY.toFixed(2)})`);
  assert.ok(blindingY < -0.35, `worker walked on blinding surface before raft pour (min y=${blindingY.toFixed(2)})`);
  assert.ok(maxPitFloorDy <= 1.2 * SIM_DT + 1e-6, `pit floor y stayed continuous (max dy=${maxPitFloorDy.toFixed(4)})`);

  // when A raft rebar unlocks, A's pit is dug to -0.6 m, compacted, and blinded
  assert.ok(w.earth.pits.A.done, 'pit A excavated before A raft rebar');
  const rA = bRect(A.def);
  const cx = (rA.x0 + rA.x1) / 2, cz = (rA.z0 + rA.z1) / 2;
  assert.ok(w.terrain.heightAt(cx, cz) <= -0.55, `pit A centre at design depth (${w.terrain.heightAt(cx, cz).toFixed(2)} m)`);
  assert.equal(w.terrain.surfAt(cx, cz), SURF.compacted, 'pit A floor is compacted');
  assert.ok(w.findWP('A', 'blinding')!.state === 'done', 'A blinding done');
  assert.ok(w.findWP('A', 'blindingCure')!.state === 'done', 'A blinding cured');

  // continue if Stage 2 & 3 milestones (C retaining piles + lagging, B ground beams, A pileChip) are not all done yet
  const stage3Done = (ww: World) => {
    if (!sawPileDrill && ww.bmap.A.elems.some((e) => e.t === 'pile' && !(e.st & F.CONC) && e.wk > 0.2 && e.wk < 0.9)) sawPileDrill = true;
    if (!sawPileChip && ww.workers().some((wk) => wk.anim === 'chip')) sawPileChip = true;
    if (!sawGbeamRebar && ww.findWP('B', 'gbeamRebar')?.state === 'done') sawGbeamRebar = true;
    if (!sawRetainDrive && pitC.piles.some((p) => p.driven > 0 && p.driven < 1)) sawRetainDrive = true;
    if (!sawLagInstall && pitC.bays.some((b) => b.depth > 0.3)) sawLagInstall = true;
    return ww.findWP('A', 'pileChip')!.state === 'done'
      && ww.findWP('C', 'retainingPile')!.state === 'done'
      && sawLagInstall && sawGbeamRebar;
  };
  if (!stage3Done(w)) {
    const r = run(w, 60, { until: stage3Done });
    assert.deepEqual(r.violations, [], fmt(r));
  }
  assert.ok(sawPileDrill, 'pileRig progressively drilled/cast A foundation piles');
  assert.equal(w.findWP('A', 'piling')!.state, 'done', 'A piling completed before excavation');
  assert.ok(sawPileChip, 'laborers chipped exposed pile heads on A after excavation');
  assert.equal(w.findWP('A', 'pileChip')!.state, 'done', 'A pile-head chipping completed');
  assert.ok(sawGbeamRebar, 'ground beam rebar completed');
  assert.ok(sawRetainDrive, 'C soldier piles were driven progressively');
  assert.equal(w.findWP('C', 'retainingPile')!.state, 'done', 'C retaining piles finished before C excavation');
  assert.ok(sawLagInstall, 'laborers installed timber lagging progressively as pit C deepened');
  assert.ok(roundTrip(w, 0.5), 'save/load with piles, blinding and dynamic retaining walls stays bit-identical');
});

test('raft side formwork persists after pour, is stripped back to staging, and shallow pit margin is backfilled', () => {
  const w = newGame();
  const B = w.bmap.B;
  let sawFormAfterPour = false;
  let sawStripping = false;
  const r = run(w, 48, {
    until: (ww) => {
      const pour = ww.findWP('B', 'raftPour')!;
      const strip = ww.findWP('B', 'raftStrip')!;
      const bf = ww.findWP('B', 'backfill')!;
      if (pour.state === 'done' && strip.state !== 'done') {
        const edge = B.elems.filter((e) => e.t === 'raft' && (e.ix === 0 || e.ix === B.nx - 1 || e.iz === 0 || e.iz === B.nz - 1));
        if (edge.some((e) => (e.st & F.CONC) && (e.st & F.FORM) && !(e.st & F.STRIP))) sawFormAfterPour = true;
      }
      if (strip.state === 'active') sawStripping = true;
      return bf.state === 'done';
    },
  });
  assert.deepEqual(r.violations, [], fmt(r));
  assert.ok(sawFormAfterPour, 'raft side formwork remained in place after concrete pour');
  assert.ok(sawStripping, 'raft side formwork stripping ran after cure');
  assert.equal(w.findWP('B', 'raftStrip')!.state, 'done', 'B raftStrip completed');
  assert.equal(w.findWP('B', 'backfill')!.state, 'done', 'B shallow pit margin backfill completed');
  // perimeter terrain of B should now be backfilled to ~0 (not left at -0.6 m, never above +0.02 m)
  const rB = bRect(B.def);
  for (const [x, z] of [[rB.x0, (rB.z0 + rB.z1) / 2], [rB.x1, (rB.z0 + rB.z1) / 2], [(rB.x0 + rB.x1) / 2, rB.z0], [(rB.x0 + rB.x1) / 2, rB.z1]]) {
    const h = w.terrain.heightAt(x, z);
    assert.ok(h >= -0.05 && h <= 0.02, `B perimeter (${x},${z}) backfilled cleanly to ${h.toFixed(2)} m`);
  }
});

test('deep pit C: roller enters via ramp to compact pit bottom, exits cleanly, and unlocks blinding', () => {
  const w = newGame();
  const pitC = w.earth.pits.C;
  pitC.predig(w, 1);
  pitC.done = true;
  progress(w, 'C', (k) => k === 'excavate');
  let rollerInPit = false;
  const r = run(w, 16, {
    until: (ww) => {
      const rr = ww.list.find((e) => e.kind === 'roller');
      if (rr && rr.x > pitC.rect.x0 && rr.x < pitC.rect.x1 && rr.z > pitC.rect.z0 && rr.z < pitC.rect.z1 && rr.y < -3.5) rollerInPit = true;
      return ww.findWP('C', 'pitCompact')!.state === 'done';
    },
  });
  assert.deepEqual(r.violations, [], fmt(r));
  assert.ok(rollerInPit, 'roller drove down the ramp onto pit C floor');
  assert.equal(w.findWP('C', 'pitCompact')!.state, 'done', 'pit C compaction finished');
  const rr = w.list.find((e) => e.kind === 'roller')!;
  const rC = bRect(w.bmap.C.def);
  assert.ok(rr.x < rC.x0 || rr.x > rC.x1 || rr.z < rC.z0 || rr.z > rC.z1, 'roller exited building C footprint before nav block');
  assert.notEqual(w.findWP('C', 'blinding')!.state, 'locked', 'C blinding unlocked after pitCompact');
});

test('legacy save without bFill/bPourT loads cleanly with defaults', () => {
  const w = newGame();
  const raw = JSON.parse(w.serialize());
  for (const bd of raw.buildings) for (const e of bd.elems) { delete e.bFill; delete e.bPourT; }
  const w2 = new World();
  w2.load(JSON.stringify(raw), buildStatic);
  for (const e of w2.bmap.A.elems.filter((x) => x.t === 'raft')) {
    assert.equal(e.bFill, 1, 'cast A raft gets bFill=1 on legacy load');
    assert.ok(e.st & F.BLIND, 'cast A raft gets F.BLIND on legacy load');
  }
  for (const e of w2.bmap.C.elems.filter((x) => x.t === 'raft')) {
    assert.equal(e.bFill, 0, 'unbuilt C raft gets bFill=0 on legacy load');
  }
});

test('pileRig off-hire mid-drilling folds mast to 0 before moving and exits smoothly', () => {
  const w = greenfield();
  const rig = w.list.find((e) => e.kind === 'pileRig') as PileRig;
  assert.ok(rig, 'greenfield starts with a pileRig');
  // advance until pileRig has raised its mast and is actively working on a pile
  const r1 = run(w, 10, { until: () => rig.mast >= 0.95 && rig.out > 0.5 });
  assert.deepEqual(r1.violations, [], fmt(r1));
  assert.ok(rig.mast >= 0.95, 'pileRig raised mast for work');
  const x0 = rig.x, z0 = rig.z;
  const ok = w.offHire(rig.id);
  assert.equal(ok, true, 'offHire accepted');
  let movedWhileMastUp = false;
  let sawMastFolding = false;
  const r2 = run(w, 6, {
    until: () => {
      if (rig.mast > 0.05 && rig.mast < 0.95) sawMastFolding = true;
      if (rig.mast > 0.02 && Math.hypot(rig.x - x0, rig.z - z0) > 0.05) movedWhileMastUp = true;
      return rig.removed;
    },
  });
  assert.deepEqual(r2.violations, [], fmt(r2));
  assert.ok(sawMastFolding, 'pileRig folded mast progressively');
  assert.equal(movedWhileMastUp, false, 'pileRig did not move while mast was still up');
  assert.equal(rig.removed, true, 'pileRig drove off-site and was removed');
});

test('timber lagging installs piece-by-piece: discrete planks, flange pocket clearance, sliding descent, carry and wedging', () => {
  const w = newGame();
  const pitC = w.earth.pits.C;
  const northBay = pitC.bays.find((b) => b.horiz)!;
  const westBay = pitC.bays.find((b) => !b.horiz)!;
  assert.ok(northBay && westBay, 'pit C has both N/S and E/W lagging bays');

  // 1. SSOT geometry: discrete 0.238 m planks with 2.2 cm gaps, N/S vs E/W corner stagger, and active sliding plank descent
  const probe = { ...northBay, depth: 0 };
  const collect = (d: number, active: boolean) => {
    probe.depth = d;
    const out: LagPlankBox[] = [];
    forEachLaggingBox(probe, pitC.depth, active, (b) => out.push(b));
    return out;
  };
  assert.equal(collect(0, false).length, 0, 'depth 0 emits no planks');
  const twoSeated = collect(LAG.pitch * 2, false);
  const seatedPlanks = twoSeated.filter((b) => b.kind === 'plank');
  assert.equal(seatedPlanks.length, 2, '2 * pitch emits exactly 2 seated planks');
  assert.ok(twoSeated.some((b) => b.kind === 'wedge'), 'seated planks emit wooden flange wedges');
  assert.ok(Math.abs(seatedPlanks[0].y - seatedPlanks[1].y - LAG.pitch) < 1e-6, 'planks spaced at exact pitch');
  assert.ok(Math.abs(lagPlankY(0, true) - lagPlankY(0, false)) >= 0.01, 'N/S and E/W planks staggered vertically at corners');

  // Active plank slides smoothly from entryY (+0.28) down toward row-2 ySeat during first 65% of plank progress
  const slideEarly = collect(LAG.pitch * 2 + LAG.pitch * 0.15, true).find((b) => b.kind === 'plank' && b.row === 2)!;
  const slideLate = collect(LAG.pitch * 2 + LAG.pitch * 0.55, true).find((b) => b.kind === 'plank' && b.row === 2)!;
  const wedging = collect(LAG.pitch * 2 + LAG.pitch * 0.85, true).find((b) => b.kind === 'plank' && b.row === 2)!;
  assert.ok(slideEarly && slideLate && wedging, 'active plank emitted across slide and wedge phases');
  assert.equal(slideEarly.sliding, true, 'early plank is sliding');
  assert.ok(slideEarly.y > slideLate.y && slideLate.y > wedging.y, 'active plank descends monotonically into H-beam slot');
  assert.equal(wedging.sliding, false, 'plank seated during wedging phase');
  assert.ok(Math.abs(wedging.y - lagPlankY(2, true)) < 1e-6, 'wedging plank rests at exact seated elevation');

  // 2. Live simulation: laborers carry timber planks from pit-side stack, slide planks in, and hammer wedges
  let sawCarry = false, sawInstall = false, sawHammer = false;
  const r = run(w, 24, {
    until: (ww) => {
      for (const wk of ww.workers()) {
        if (wk.carry === 'lagging') sawCarry = true;
        const t = wk.taskId ? ww.tasks.get(wk.taskId) : undefined;
        if (t?.type === 'lagging' && wk.phase === 'work') {
          if (wk.anim === 'install') sawInstall = true;
          if (wk.anim === 'hammer') sawHammer = true;
        }
      }
      return sawCarry && sawInstall && sawHammer;
    },
  });
  assert.deepEqual(r.violations, [], fmt(r));
  assert.ok(sawCarry, 'laborer carried timber lagging planks from pit-side staging stack');
  assert.ok(sawInstall, 'laborer guided sliding timber plank into H-beam channel');
  assert.ok(sawHammer, 'laborer hammered wooden retaining wedges tight');
  assert.ok(roundTrip(w, 1), 'save/load mid-lagging installation stays bit-identical');
});
