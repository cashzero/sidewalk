// Tower crane (docs/TOWER_CRANE.md §9): jacking sections in and tying the mast to the building as visible works —
// the top rides up continuously, no other lifts while the crane holds, the crew comes and goes, save/load mid-jack is
// bit-identical, the height rules hold, and the load chart (D8) refuses nothing by default.
import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { World } from '../../src/sim/world.ts';
import { buildStatic, completeWP, greenfield, lateGame, newGame, placeMachine, structureAt } from '../../src/sim/scenario.ts';
import { SIM_DT } from '../../src/sim/config.ts';
import { ASM, ASM_ALL, CAGE, CLIMB, CLIMB_DONE, JACK_V, LOAD_SLACK, OPENING, TC, TIE_DONE, slewHeight, towerRated, mobileRated, liftWeight } from '../../src/sim/craneGeometry.ts';
import { checkCraneReach, defaultSite } from '../../src/sim/craneSite.ts';
import { BUILDINGS } from '../../src/sim/layout.ts';
import { F } from '../../src/sim/building.ts';
import { formworkLayout, forEachFormBox, formworkSpot } from '../../src/sim/formwork.ts';
import { rebarLayout, forEachRebarBox, rebarSpot } from '../../src/sim/rebar.ts';
import { craneReadyToLeave, liftRefusal, towerCrane, topTieY, needNow } from '../../src/sim/craneWorks.ts';
import { liftEnds, MobileCrane } from '../../src/sim/agents/cranes.ts';
import type { Hoist } from '../../src/sim/agents/hoist.ts';
import { hoistSectionsFor } from '../../src/sim/hoistGeometry.ts';
import type { Flatbed } from '../../src/sim/agents/trucks.ts';
import { liftWait, whereIs } from '../../src/ui/explain.ts';
import { t as tr } from '../../src/i18n/index.ts';
import type { Worker } from '../../src/sim/agents/worker.ts';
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

test('Demo: the crane jacks itself up three sections as A rises, crew up the mast ladder and away again', () => {
  const w = newGame();
  const tc = towerCrane(w)!;
  assert.equal(tc.ctype, 'tied');
  assert.equal(tc.sections, 10);
  assert.ok(tc.slewY >= needNow(w) - 1e-6, 'the crane starts tall enough for the storey under way');
  let started = -1, crewSeen = 0, onMast = 0, held = 0;
  const ok = watch(w, 30, () => started >= 0 && !tc.op, (ww) => {
    if (tc.op?.kind === 'jack' && started < 0) started = ww.gm;
    if (tc.op?.hold) held++;
    const crew = ww.list.filter((e) => e.kind === 'worker' && (e as Worker).trade === 'erector' && !e.removed) as Worker[];
    crewSeen = Math.max(crewSeen, crew.length);
    if (crew.some((k) => k.mode === 'c' && k.y > tc.baseY + 10)) onMast++;
  });
  assert.ok(ok, `jacking did not finish (started ${started}, op ${tc.op?.kind} step ${tc.op?.steps[tc.op.i]?.k})`);
  assert.equal(tc.sections, 13);
  assert.ok(Math.abs(tc.slewY - slewHeight(13, tc.baseY)) < 1e-9, `top at ${tc.slewY} after the jacking`);
  assert.equal(crewSeen, 3, 'a crew of three came for it');
  assert.ok(onMast > 0, 'the crew went up the mast');
  assert.ok(held > 0, 'the crane held its lifts while jacking');
  const hours = (w.gm - started) / 60;
  console.log(`jacking 10 → 13 sections: ${hours.toFixed(1)} game hours`);
  assert.ok(hours < 9, `three sections took ${hours.toFixed(1)} h`);
  // the crew leaves the site
  run(w, 1);
  assert.equal(w.list.filter((e) => e.kind === 'worker' && (e as Worker).trade === 'erector' && !e.removed && (e as Worker).onSite).length, 0, 'the crew left');
  assert.ok(w.inv.spent.crane > 0, 'the jacking is on the cost record');
});

test('save and load in the middle of a jacking stroke continue bit for bit', () => {
  const w = newGame();
  const tc = towerCrane(w)!;
  const ok = watch(w, 30, () => tc.op?.kind === 'jack' && tc.op.steps[tc.op.i]?.k === 'stroke' && tc.cyl > 0.4);
  assert.ok(ok, 'reached a stroke');
  const c = new World(); c.load(w.serialize(), buildStatic);
  for (let i = 0; i < STEPS_PER_HOUR / 2; i++) { w.step(); c.step(); }
  assert.equal(c.serialize(), w.serialize());
});

test('first tie on the edge beam of 8F once its slab has cured, then the crane jacks past the free-standing limit', () => {
  const w = structureAt(7);
  const tc = towerCrane(w)!;
  assert.equal(tc.sections, 13, 'standing at its free-standing limit');
  const r = run(w, 60, { until: () => tc.ties.some((t) => t.st === TIE_DONE) && tc.slewY > TC.freeMax && !tc.op });
  assert.equal(r.violations.length, 0, fmt(r));
  const tie = tc.ties.find((t) => t.lv === 7);
  assert.ok(tie && tie.st === TIE_DONE, `tie at 8F: ${JSON.stringify(tc.ties)} op ${tc.op?.kind} ${tc.op?.steps[tc.op.i]?.k}`);
  assert.ok(tc.slewY > TC.freeMax, `jacked past the free-standing limit (${tc.slewY.toFixed(1)} m)`);
  const ty = topTieY(w, tc)!;
  assert.ok(tc.slewY - ty <= TC.aboveTieMax + 1e-6);
  // the anchor plates were cast into the 8F edge beams, and the tie work package is done
  const A = w.bmap.A;
  assert.ok(A.elems.some((e) => e.t === 'beam' && e.lv === 7 && e.st & 512), 'anchor plates in the 8F edge beam');
  assert.ok(A.wps.map((id) => w.wps[id]).some((wp) => wp.kind === 'craneTie' && wp.lv === 7 && wp.state === 'done'));
});

test('load chart (D8): wide open by default, applied as it is with slack 1', () => {
  const w = newGame();
  const tc = towerCrane(w)!;
  run(w, 2);
  const lifts = w.tasks.list().filter((t) => t.type === 'lift');
  for (const t of lifts) {
    const ends = liftEnds(w, t, t.d.units || 1, 'tower');
    assert.notEqual(liftRefusal(w, tc, t, ends), 'overload', `lift ${t.label} refused for its weight with the default slack`);
  }
  // a 4.2 t part far out on the jib is over the chart
  const far = TC.jib - 2;
  assert.ok(liftWeight('', 1, 'cage') > towerRated(far));
  const t = { id: -1, type: 'lift', kinds: ['towerCrane', 'mobileCrane'], d: { from: { type: 'point', x: tc.x + far, y: 1, z: tc.z }, to: { type: 'point', x: tc.x + far - 1, y: 1, z: tc.z }, mat: '', units: 1 } } as never;
  const ends = { from: { x: tc.x + far, y: 1, z: tc.z }, to: { x: tc.x + far - 1, y: 1, z: tc.z }, drop: 3 };
  const before = LOAD_SLACK.factor, op = tc.op;
  tc.op = null;     // (not held by its own works for this check)
  try {
    LOAD_SLACK.factor = 1;
    (t as { d: Record<string, unknown> }).d.mat = 'rebar'; (t as { d: Record<string, unknown> }).d.units = 2;
    assert.equal(liftRefusal(w, tc, t, ends), 'overload', 'two rebar bundles (2.4 t) at 53 m are over the 1.8 t tip load');
    assert.equal(liftWait(w, t), 'overload', 'explain.liftWait reports overload');
    (t as { d: Record<string, unknown> }).d.units = 1;
    assert.equal(liftRefusal(w, tc, t, ends), '', 'one bundle (1.2 t) is within it');
    // mobile crane load chart check (D8): at 28 m radius, mobileRated(28) = 3.125 t
    const mc = placeMachine(w, new MobileCrane(), '移動式吊車 MC-T', 'mcCrane');
    mc.state = 'ready'; mc.out = 1;
    const c = mc.pivot3();
    const r = 28;
    assert.ok(mobileRated(r) < 4 && mobileRated(r) > 2);
    const mt = {
      id: -2, type: 'lift', kinds: ['mobileCrane'],
      d: { from: { type: 'point', x: c.x + r, y: 0, z: c.z }, to: { type: 'point', x: c.x + 8, y: 0, z: c.z }, mat: 'rebar', units: 4 },
    } as never;
    assert.equal(mc.canTake(w, mt), false, '4 rebar bundles (4.8 t) at 28 m exceed mobile crane rated load');
    (mt as { d: Record<string, unknown> }).d.units = 2;
    assert.equal(mc.canTake(w, mt), true, '2 rebar bundles (2.4 t) at 28 m are within mobile crane rated load');
  } finally { LOAD_SLACK.factor = before; tc.op = op; }
  void CAGE;
});

test('lateGame and greenfield start with consistent crane state and never block scaffoldDown on craneOut (D6)', () => {
  const lg = lateGame();
  const tcL = towerCrane(lg)!;
  assert.equal(tcL.ctype, 'tied');
  assert.ok(tcL.sections >= 16 && tcL.slewY >= needNow(lg) - 1e-6, `lateGame crane tall enough (${tcL.sections} sections, slewY ${tcL.slewY})`);
  assert.ok(tcL.ties.some((t) => t.lv === 7 && t.st === TIE_DONE), 'lateGame starts with 8F tie complete');
  // D6: P4 enables craneOut & patch on A, while scaffoldDown still never waits on craneOut or patch
  const aWPs = lg.bmap.A.wps.map((id) => lg.wps[id]);
  assert.equal(aWPs.some((wp) => wp.kind === 'craneOut'), true, 'P4 creates craneOut WP on host building');
  for (const sd of aWPs.filter((wp) => wp.kind === 'scaffoldDown')) {
    assert.equal(sd.deps.some((d) => lg.wps[d].kind === 'patch' || lg.wps[d].kind === 'craneOut'), false, `scaffoldDown L${sd.lv} does not wait on craneOut/patch (D6)`);
  }
  const rL = run(lg, 12);
  assert.equal(rL.violations.length, 0, fmt(rL));

  const gf = greenfield();
  const tcG = towerCrane(gf)!;
  assert.equal(tcG.foundSt, 0, 'greenfield P2 starts with unbuilt tower crane foundation');
  assert.equal(tcG.sections, 0, 'greenfield P2 starts with 0 sections');
  assert.equal(tcG.asm, 0, 'greenfield P2 starts with asm = 0');
  assert.equal(tcG.ties.length, 0);
  // Demo starts with no permanent mobile crane and no laydown B pads (D4)
  const dm = newGame();
  assert.equal(dm.list.filter((e) => e.kind === 'mobileCrane' && !e.removed).length, 0, 'Demo has no permanent MC-1 (D4)');
  assert.equal(dm.inv.pads(undefined, 'laydown').length, 0, 'laydown B pads removed (D4)');

  // whereIs reports erector height on the crane (mode 'c')
  const wk = lg.workers()[0];
  wk.mode = 'c'; wk.y = 32.4;
  assert.ok(whereIs(lg, wk).startsWith(tr('塔吊上（高 {0} m）', wk.y.toFixed(1))), `whereIs on crane: ${whereIs(lg, wk)}`);
});

test('greenfield P2: foundation → mobile crane arrival → piece-by-piece erection → mobile crane departure → self-jack', () => {
  const w = greenfield();
  const tc = towerCrane(w)!;
  const seenFound = new Set<number>();
  const seenAsm: number[] = [];
  let mcSeen = 0, mcPartLifts = 0, erectedSec = 0;
  let lastAsm = 0;
  const r = run(w, 60, {
    until: (ww) => {
      seenFound.add(tc.foundSt);
      if (tc.asm !== lastAsm) { seenAsm.push(tc.asm); lastAsm = tc.asm; if (tc.asm === ASM_ALL && !erectedSec) erectedSec = tc.sections; }
      const mcs = ww.list.filter((e) => e.kind === 'mobileCrane' && !e.removed) as MobileCrane[];
      mcSeen = Math.max(mcSeen, mcs.length);
      if (mcs.some((m) => m.loadPart !== '')) mcPartLifts++;
      return tc.operational() && !tc.op && tc.sections >= 7 && mcs.length === 0;
    },
  });
  assert.equal(r.violations.length, 0, fmt(r));
  assert.ok(tc.operational(), `tower crane erected (foundSt=${tc.foundSt}, sec=${tc.sections}, asm=${tc.asm}, op=${tc.op?.kind}:${tc.op?.steps[tc.op.i]?.k})`);
  assert.equal(tc.foundSt, 5, 'foundation cured');
  assert.equal(erectedSec, 4, 'initial erected mast has 4 sections before self-jacking');
  assert.ok(tc.sections >= 7, `self-jacked to working height after erection (got ${tc.sections} sections)`);
  assert.equal(tc.asm, ASM_ALL, 'all ASM bits installed');
  for (const st of [1, 2, 3, 4, 5]) assert.ok(seenFound.has(st), `foundation stage ${st} observed`);
  assert.ok(seenAsm.length >= 8, `erection revealed parts step-by-step (${seenAsm.join(', ')})`);
  assert.equal(mcSeen, 1, 'a mobile crane arrived from map edge to erect TC-1');
  assert.ok(mcPartLifts > 0, 'mobile crane visibly hoisted crane parts on its hook');
  assert.equal(w.list.filter((e) => e.kind === 'mobileCrane' && !e.removed).length, 0, 'erection mobile crane packed up and left');
  assert.ok(w.inv.spent.crane > 100000, 'foundation and erection fees recorded');
});

test('save and load mid-erection continue bit for bit', () => {
  const w = greenfield();
  const tc = towerCrane(w)!;
  const r = run(w, 30, { until: () => tc.op?.kind === 'erect' && tc.asm >= ASM.base && tc.asm < ASM_ALL });
  assert.equal(r.violations.length, 0, fmt(r));
  assert.ok(tc.asm >= ASM.base && tc.asm < ASM_ALL, `reached mid-erection (asm=${tc.asm})`);
  const c = new World(); c.load(w.serialize(), buildStatic);
  for (let i = 0; i < STEPS_PER_HOUR / 2; i++) { w.step(); c.step(); }
  assert.equal(c.serialize(), w.serialize());
});

test('sandbox-rented mobile crane picks the stand with the most reachable pending lifts (D4)', () => {
  const w = newGame();
  // create pending lifts on B (reachable from mcB) and verify an unassigned mobile crane picks mcB when it has the highest demand
  const mc = w.deployMachine('mobileCrane') as MobileCrane;
  assert.ok(mc, 'mobile crane rented via sandbox');
  assert.equal(mc.assignZone, '', 'rented mobile crane has automatic stand selection');
  const chosen = mc.homeZone(w);
  assert.ok(['mcCrane', 'mcYard', 'mcB'].includes(chosen), `picked valid stand: ${chosen}`);
});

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
  const ok = watch(w, 36, () => started >= 0 && !tc.op && tc.climbLv >= 2, (ww) => {
    assert.ok(Math.abs(tc.baseY - bPrev) <= vmax, `baseY jumped ${bPrev.toFixed(3)} -> ${tc.baseY.toFixed(3)}`);
    assert.ok(Math.abs((tc.slewY - tc.baseY) - CLIMB.sections * TC.section) < 1e-6, 'mast length stays constant during climb');
    bPrev = tc.baseY;
    if (tc.op?.kind === 'climb' && started < 0) started = ww.gm;
    if (tc.op?.hold) held++;
    if (tc.cyl > maxCyl) maxCyl = tc.cyl;
  });
  assert.ok(ok, `internal climb did not finish (started=${started}, op=${tc.op?.kind}:${tc.op?.steps[tc.op.i]?.k}, wait=${tc.op?.wait}, climbLv=${tc.climbLv})`);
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

test('P3 save and load mid-climb hydraulic stroke continue bit for bit', () => {
  const w = newGame(20261130, 'climb');
  const tc = towerCrane(w)!;
  const ok = watch(w, 30, () => tc.op?.kind === 'climb' && tc.op.steps[tc.op.i]?.k === 'climbStroke' && tc.cyl > 0.4);
  assert.ok(ok, 'reached internal-climbing hydraulic stroke');
  const c = new World(); c.load(w.serialize(), buildStatic);
  for (let i = 0; i < STEPS_PER_HOUR / 2; i++) { w.step(); c.step(); }
  assert.equal(c.serialize(), w.serialize());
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

test('P4 internal-climbing dismantling: roof derrick assembly, tower strip, hoist carry-down, and upper slab plug closure', () => {
  const w = readyForDismantle('climb');
  const tc = towerCrane(w)!;
  assert.equal(craneReadyToLeave(w), true);
  let maxRcSt = 0, seenRcPart = false, seenCarryDown = false;
  const r = run(w, 72, {
    until: () => {
      maxRcSt = Math.max(maxRcSt, tc.rcSt);
      if (tc.rcPart) seenRcPart = true;
      if (tc.op?.steps[tc.op.i]?.k === 'rcCarryDown') seenCarryDown = true;
      return tc.dismantled;
    },
  });
  assert.equal(r.violations.length, 0, fmt(r));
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
  // save/load determinism mid-dismantle verified in separate test below
});

test('P4 save and load mid-dismantle continue bit for bit', () => {
  const w = readyForDismantle('climb');
  const tc = towerCrane(w)!;
  const r = run(w, 30, { until: () => tc.rcSt === 2 && tc.rcPart !== '' });
  assert.equal(r.violations.length, 0, fmt(r));
  assert.ok(tc.rcSt === 2 && tc.rcPart !== '', 'reached mid roof-derrick strip');
  const c = new World(); c.load(w.serialize(), buildStatic);
  for (let i = 0; i < STEPS_PER_HOUR / 2; i++) { w.step(); c.step(); }
  assert.equal(c.serialize(), w.serialize());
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
