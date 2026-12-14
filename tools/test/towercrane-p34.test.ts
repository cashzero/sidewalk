// Tower crane P3 & P4 (docs/TOWER_CRANE.md §9): internal climbing, reach checks, tied & internal-climbing dismantling,
// and hoist mast extension (split from towercrane.test.ts so P1-P2 and P3-P4 run in parallel).
import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { World } from '../../src/sim/world.ts';
import { buildStatic, completeWP, lateGame, newGame } from '../../src/sim/scenario.ts';
import { SIM_DT } from '../../src/sim/config.ts';
import { ASM, CLIMB, CLIMB_DONE, JACK_V, OPENING, TC, TIE_DONE, slewHeight } from '../../src/sim/craneGeometry.ts';
import { checkCraneReach, defaultSite } from '../../src/sim/craneSite.ts';
import { BUILDINGS } from '../../src/sim/layout.ts';
import { F } from '../../src/sim/building.ts';
import { formworkLayout, forEachFormBox, formworkSpot } from '../../src/sim/formwork.ts';
import { rebarLayout, forEachRebarBox, rebarSpot } from '../../src/sim/rebar.ts';
import { craneReadyToLeave, towerCrane } from '../../src/sim/craneWorks.ts';
import type { Hoist } from '../../src/sim/agents/hoist.ts';
import { hoistSectionsFor } from '../../src/sim/hoistGeometry.ts';
import type { Flatbed } from '../../src/sim/agents/trucks.ts';
import { run, fmt, STEPS_PER_HOUR } from './kit.ts';

/** Step until `done`, checking every step that the crane's top and hook move continuously. */
function watch(w: World, hours: number, done: (w: World) => boolean, each?: (w: World) => void) {
  const tc = towerCrane(w)!;
  let s = tc.slewY, hy = tc.hookY;
  const vmax = Math.max(JACK_V.cyl, JACK_V.lower) * SIM_DT + 1e-9;
  for (let i = 0; i < hours * STEPS_PER_HOUR; i++) {
    w.step();
    if (tc.asm & ASM.slew) assert.ok(Math.abs(tc.slewY - s) <= vmax, `top jumped ${s.toFixed(3)} → ${tc.slewY.toFixed(3)}`);
    assert.ok(Math.abs(tc.hookY - hy) < 0.5, `hook jumped ${hy.toFixed(2)} → ${tc.hookY.toFixed(2)}`);
    s = tc.slewY; hy = tc.hookY;
    each?.(w);
    if (done(w)) return true;
  }
  return false;
}

/** Lockstep bit-identical save/load probe: clones `w` on trigger and steps the copy alongside the live world. */
function saveProbe(targetSteps = STEPS_PER_HOUR / 2) {
  let copy: World | null = null;
  let steps = 0;
  let verified = false;
  return {
    get verified() { return verified; },
    step(w: World, trigger: boolean, label: string, stride = 1) {
      if (verified) return;
      if (!copy) {
        if (!trigger) return;
        copy = new World();
        copy.load(w.serialize(), buildStatic);
        return;
      }
      for (let k = 0; k < stride; k++) copy.step();
      steps += stride;
      if (steps >= targetSteps) {
        assert.equal(copy.serialize(), w.serialize(), `${label}: save/load continuation diverged`);
        copy = null;
        verified = true;
      }
    },
    finish(w: World, label: string) {
      if (verified || !copy) return;
      while (steps < targetSteps) { w.step(); copy.step(); steps++; }
      assert.equal(copy.serialize(), w.serialize(), `${label}: save/load continuation diverged`);
      copy = null;
      verified = true;
    },
  };
}

test('P3 reach check (D3): tied covers full site, internal climbing lists out-of-range C corners, free warns on 40 m limit', () => {
  const tied = checkCraneReach(defaultSite(BUILDINGS, { type: 'tied' }).crane, BUILDINGS);
  assert.equal(tied.ok, true, `tied site covers all points: ${JSON.stringify(tied.outOfRange)}`);
  assert.equal(tied.playable, true);

  const climb = checkCraneReach(defaultSite(BUILDINGS, { type: 'climb' }).crane, BUILDINGS);
  assert.equal(climb.ok, false, 'internal climbing in A NE bay flags C far corners');
  assert.equal(climb.playable, true, 'all floor landings, yard and unload bays stay within 54 m');
  assert.ok(climb.outOfRange.some((i) => i.label.includes('C棟最遠角') && i.dist > 54), `lists C far corner: ${JSON.stringify(climb.outOfRange)}`);
  assert.ok(climb.outOfRange.some((i) => i.label.includes('C棟最遠外架') && i.dist > 54), `lists C scaffold: ${JSON.stringify(climb.outOfRange)}`);

  const free = checkCraneReach(defaultSite(BUILDINGS, { type: 'free' }).crane, BUILDINGS);
  assert.equal(free.playable, true);
  assert.ok(free.heightWarning.includes('40'), `free-standing warns on 40 m limit: ${free.heightWarning}`);
});

test('P3 internal climbing: slab opening clearances, frame/beam turnover, continuous hydraulic climb and plug closure', () => {
  const w = newGame(20261130, 'climb');
  const tc = towerCrane(w)!;
  const A = w.bmap.A;
  assert.equal(tc.ctype, 'climb');
  assert.equal(tc.sections, CLIMB.sections);
  assert.equal(tc.climbLv, 0);
  assert.equal(tc.baseY, 0);
  assert.ok(Math.abs(tc.slewY - slewHeight(CLIMB.sections, 0)) < 1e-6);
  assert.deepEqual(A.plugBay, [3, 0]);

  // Verify slab opening geometry: formwork, rebar and worker spots on the opening bay never penetrate the mast (±1.10 m)
  const openSlab = A.elems.find((e) => e.t === 'slab' && e.lv === 6 && e.ix === 3 && e.iz === 0)!;
  assert.ok(A.hasOpening(openSlab));
  const fL = formworkLayout(A, openSlab, 'slab');
  assert.equal(fL.hole, OPENING.half);
  forEachFormBox(fL, openSlab, 1, false, (k, x, _y, z, sx, _sy, sz) => {
    if (k === 'form') return; // perimeter curb forms sit at ±OPENING.half (±1.30 m), clear of ±1.10 m mast
    const dx = Math.abs(x - openSlab.x) - sx / 2;
    const dz = Math.abs(z - openSlab.z) - sz / 2;
    assert.ok(dx >= TC.chord || dz >= TC.chord, `formwork ${k} penetrated mast opening at (${x.toFixed(2)}, ${z.toFixed(2)}) size (${sx.toFixed(2)}, ${sz.toFixed(2)})`);
  }, 0);
  for (let si = 0; si < fL.stages.length; si++) for (let i = 0; i < fL.stages[si].n; i++) {
    const sp = formworkSpot(fL, openSlab, si, i, false);
    assert.ok(Math.abs(sp.x - openSlab.x) >= OPENING.half || Math.abs(sp.z - openSlab.z) >= OPENING.half, 'carpenter stays outside opening');
  }
  const rL = rebarLayout(A, openSlab, 'slab');
  assert.equal(rL.hole, OPENING.half);
  forEachRebarBox(rL, openSlab, 1, (k, x, _y, z, sx, _sy, sz) => {
    const dx = Math.abs(x - openSlab.x) - sx / 2;
    const dz = Math.abs(z - openSlab.z) - sz / 2;
    assert.ok(dx >= TC.chord || dz >= TC.chord, `rebar ${k} penetrated mast opening at (${x.toFixed(2)}, ${z.toFixed(2)})`);
  });
  for (let si = 0; si < rL.stages.length; si++) for (let i = 0; i < rL.stages[si].n; i++) {
    const sp = rebarSpot(rL, openSlab, si, i);
    assert.ok(Math.abs(sp.x - openSlab.x) >= OPENING.half || Math.abs(sp.z - openSlab.z) >= OPENING.half, 'rebar fixer stays outside opening');
  }

  // Run through the first internal climb (0 -> 2, collar at 4) checking continuous baseY/slewY/hookY every step
  let started = -1, held = 0, maxCyl = 0;
  let bPrev = tc.baseY;
  const vmax = Math.max(JACK_V.cyl, JACK_V.lower) * SIM_DT + 1e-9;
  const probe = saveProbe();
  const ok = watch(w, 36, () => started >= 0 && !tc.op && tc.climbLv >= 2, (ww) => {
    assert.ok(Math.abs(tc.baseY - bPrev) <= vmax, `baseY jumped ${bPrev.toFixed(3)} -> ${tc.baseY.toFixed(3)}`);
    assert.ok(Math.abs((tc.slewY - tc.baseY) - CLIMB.sections * TC.section) < 1e-6, 'mast length stays constant during climb');
    bPrev = tc.baseY;
    if (tc.op?.kind === 'climb' && started < 0) started = ww.gm;
    if (tc.op?.hold) held++;
    if (tc.cyl > maxCyl) maxCyl = tc.cyl;
    probe.step(ww, tc.op?.kind === 'climb' && tc.op.steps[tc.op.i]?.k === 'climbStroke' && tc.cyl > 0.4, 'mid-climb');
  });
  assert.ok(ok, `internal climb did not finish (started=${started}, op=${tc.op?.kind}:${tc.op?.steps[tc.op.i]?.k}, wait=${tc.op?.wait}, climbLv=${tc.climbLv})`);
  probe.finish(w, 'mid-climb');
  assert.ok(probe.verified, 'save/load verified mid-climb hydraulic stroke');
  assert.equal(tc.climbLv, 2);
  assert.ok(Math.abs(tc.baseY - A.levelY(2)) < 1e-6);
  assert.ok(Math.abs(tc.slewY - slewHeight(CLIMB.sections, A.levelY(2))) < 1e-6);
  assert.ok(maxCyl > 1.0, `hydraulic jack visibly extended (${maxCyl.toFixed(2)} m)`);
  assert.ok(held > 0, 'tower crane held external lifts while climbing');
  assert.ok(tc.climbs.some((c) => c.lv === 2 && c.st === CLIMB_DONE), 'new base frame at 3F installed');
  assert.ok(tc.climbs.some((c) => c.lv === 4 && c.st === CLIMB_DONE), 'new upper collar frame at 5F installed');
  assert.equal(tc.climbs.some((c) => c.lv === 0), false, 'old 1F base frame stripped');
  // Stripped climbing gear returned to crane pad for reuse on the next climb
  assert.equal(tc.parts.filter((p) => p.k === 'climb' && p.st === 'pad').length, 1, '1 climbing frame returned to pad');
  assert.equal(tc.parts.filter((p) => p.k === 'cbeam' && p.st === 'pad').length, 2, '2 climbing beams returned to pad');

  // Opening at 2F (lv=1) is now below baseY (6.8 m): plug closure WPs unlock and complete cleanly
  const plug1 = A.plugAt(1)!;
  const rClose = run(w, 24, { until: () => !!(plug1.st & F.CONC) });
  assert.equal(rClose.violations.length, 0, fmt(rClose));
  assert.ok(plug1.st & F.FORM, '2F opening closure formwork erected');
  assert.ok(plug1.st & F.REBAR, '2F opening closure rebar tied');
  assert.ok(plug1.st & F.CONC, '2F opening closure poured');
});

/** Prepare a late-stage world where every building's structure, facade, roof & exterior scaffold are done so the crane leaves. */
function readyForDismantle(craneType: 'tied' | 'climb') {
  const w = lateGame(20261130, craneType);
  const doneKinds = new Set([
    'prep', 'piling', 'retainingPile', 'excavate', 'pileChip', 'pitCompact', 'pitCompactHand',
    'blinding', 'blindingCure', 'gbeamRebar', 'raftRebar', 'raftForm', 'raftPour', 'raftCure', 'raftStrip',
    'colRebar', 'colForm', 'colPour', 'colCure', 'colStrip',
    'slabForm', 'slabRebar', 'tieAnchor', 'slabPour', 'slabSet', 'slabStrip',
    'pentRebar', 'pentForm', 'pentPour', 'pentCure', 'pentStrip', 'extStairUp',
    'craneTie', 'scaffold', 'facade', 'roof', 'backfill', 'scaffoldDown',
  ]);
  for (const b of w.buildings) {
    for (const id of b.wps) {
      const wp = w.wps[id];
      if (doneKinds.has(wp.kind) && wp.state !== 'done') completeWP(w, wp, 1, 2000);
    }
    for (const id of b.wps) {
      const wp = w.wps[id];
      if (wp.state === 'locked' && wp.deps.every((d) => w.wps[d].state === 'done')) wp.state = 'ready';
    }
  }
  // clear any remaining exterior lift tasks / scaffold bundles / leftover warm-up delivery trucks & orders
  w.logistics.scafBundles = [];
  w.inv.orders = [];
  for (const t of [...w.tasks.list()]) if (t.type === 'lift' && !t.d.op) w.logistics.liftFailed(t);
  for (const e of [...w.list]) {
    if (e.kind === 'flatbed' && !e.removed) { w.locks.releaseAll(e.id); e.removed = true; }
    if (e.kind === 'hoist' && !e.removed) {
      const ho = e as Hoist;
      const hb = w.bmap[ho.b];
      if (hb) { ho.mastSections = hoistSectionsFor(hb, hb.top); ho.j[2] = ho.mastSections; }
    }
  }
  const tc = towerCrane(w)!;
  tc.op = null; tc.taskId = 0; tc.loadMat = ''; tc.loadUnits = 0; tc.loadPart = ''; tc.parts = [];
  if (craneType === 'tied') {
    tc.sections = 16; tc.slewY = slewHeight(16, tc.baseY);
    if (!tc.ties.some((x) => x.lv === 7 && x.st === TIE_DONE)) tc.ties = [{ lv: 7, st: TIE_DONE }];
  }
  tc.syncJ(); tc.snapshot();
  return w;
}

test('P4 tied dismantling: reverse jacking, untie 8F, mobile crane reverse dismantle, flatbed haul-out, foundation break & facade patch', () => {
  const w = readyForDismantle('tied');
  const tc = towerCrane(w)!;
  assert.equal(craneReadyToLeave(w), true, 'departure trigger activates once all crane-needed WPs are done');
  const seenOps = new Set<string>();
  let seenPickupTruck = false, seenBreak = false;
  const ok = watch(w, 72, () => tc.dismantled && tc.foundSt === 0, (ww) => {
    if (tc.op) seenOps.add(tc.op.kind);
    if (tc.foundSt === 6) seenBreak = true;
    if (ww.list.some((e) => e.kind === 'flatbed' && (e as Flatbed).pickup && (e as Flatbed).parts.length > 0)) seenPickupTruck = true;
  });
  assert.ok(ok, `tied dismantle did not finish (dismantled=${tc.dismantled}, sec=${tc.sections}, asm=${tc.asm}, fst=${tc.foundSt}, op=${tc.op?.kind}:${tc.op?.steps[tc.op.i]?.k}, wait=${tc.op?.wait})`);
  assert.ok(seenOps.has('lower'), 'reverse jacking ran');
  assert.ok(seenOps.has('untie'), '8F tie removal ran');
  assert.ok(seenOps.has('dismantle'), 'mobile crane reverse dismantling ran');
  assert.ok(seenPickupTruck, 'outbound flatbed visibly carried dismantled parts off site');
  assert.ok(seenBreak, 'foundation break-out stage observed');
  assert.equal(tc.sections, 0);
  assert.equal(tc.asm, 0);
  assert.equal(tc.ties.length, 0);
  assert.equal(tc.foundSt, 0);
  // craneOut WP finished and unlocked 8F facade hole patching
  const A = w.bmap.A;
  const outWp = A.wps.map((id) => w.wps[id]).find((wp) => wp.kind === 'craneOut')!;
  assert.equal(outWp.state, 'done', 'craneOut WP completed');
  const patchWp = A.wps.map((id) => w.wps[id]).find((wp) => wp.kind === 'patch' && wp.lv === 7)!;
  assert.ok(patchWp && patchWp.state !== 'locked', `8F facade patch unlocked (state=${patchWp?.state})`);
  const rP = run(w, 12, { until: () => patchWp.state === 'done' });
  assert.equal(rP.violations.length, 0, fmt(rP));
  assert.equal(patchWp.state, 'done', '8F facade tie holes patched after crane departure');
});

test('P4 internal-climbing dismantling: roof derrick assembly, tower strip, hoist carry-down, upper slab plug closure, save/load exact', () => {
  const w = readyForDismantle('climb');
  const tc = towerCrane(w)!;
  assert.equal(craneReadyToLeave(w), true);
  let maxRcSt = 0, seenRcPart = false, seenCarryDown = false;
  const probe = saveProbe();
  const r = run(w, 72, {
    until: (ww) => {
      maxRcSt = Math.max(maxRcSt, tc.rcSt);
      if (tc.rcPart) seenRcPart = true;
      if (tc.op?.steps[tc.op.i]?.k === 'rcCarryDown') seenCarryDown = true;
      probe.step(ww, tc.rcSt === 2 && tc.rcPart !== '', 'mid-dismantle', 20);
      return tc.dismantled;
    },
  });
  assert.equal(r.violations.length, 0, fmt(r));
  probe.finish(w, 'mid-dismantle');
  assert.ok(probe.verified, 'save/load verified mid roof-derrick strip');
  assert.ok(tc.dismantled, `internal-climbing dismantle finished (rcSt=${tc.rcSt}, sec=${tc.sections}, asm=${tc.asm}, op=${tc.op?.kind}:${tc.op?.steps[tc.op.i]?.k})`);
  assert.equal(maxRcSt, 2, 'roof derrick assembled on A roof');
  assert.ok(seenRcPart, 'roof derrick visibly lowered dismantled tower crane parts');
  assert.ok(seenCarryDown, 'disassembled roof derrick pieces carried down via construction hoist');
  assert.equal(tc.rcSt, 0, 'roof derrick fully disassembled and removed');
  assert.equal(tc.sections, 0);
  assert.equal(tc.climbs.length, 0);
  // craneOut done -> upper slab opening (e.g. lv=12 roof) plug closure unlocks and starts
  const A = w.bmap.A;
  const topPlugForm = A.wps.map((id) => w.wps[id]).find((wp) => wp.kind === 'plugForm' && wp.lv === A.top)!;
  assert.ok(topPlugForm && topPlugForm.state !== 'locked', `roof slab opening closure unlocked (state=${topPlugForm?.state})`);
});

test('P4 hoist mast extension: sections hoisted one by one and bolted instead of jumping', () => {
  const w = newGame();
  const tc = towerCrane(w)!;
  const ho = w.list.find((e) => e.kind === 'hoist' && !e.removed) as Hoist;
  // complete initial tower crane jacking first or start with tall enough crane and 2 missing hoist sections
  tc.op = null; tc.sections = 13; tc.slewY = slewHeight(13, tc.baseY); tc.syncJ();
  const targetSecs = ho.mastSections;
  ho.mastSections = targetSecs - 2;
  ho.j[2] = ho.mastSections;
  const seenSecs = new Set<number>([ho.mastSections]);
  let prev = ho.mastSections;
  const r = run(w, 16, {
    until: () => {
      assert.ok(ho.mastSections - prev <= 1, `hoist mast jumped ${prev} -> ${ho.mastSections}`);
      prev = ho.mastSections;
      seenSecs.add(ho.mastSections);
      return ho.mastSections === targetSecs && !tc.op;
    },
  });
  assert.equal(r.violations.length, 0, fmt(r));
  assert.equal(ho.mastSections, targetSecs, `hoist extended to ${targetSecs} sections`);
  assert.ok(seenSecs.has(targetSecs - 1), 'hoist grew strictly one section at a time');
});
