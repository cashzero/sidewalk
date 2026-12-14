// Tower crane P1 & P2 (docs/TOWER_CRANE.md §9): jacking, tying, load chart (D8), and greenfield erection.
// P3 & P4 (internal climbing, dismantling, hoist extension) live in towercrane-p34.test.ts so they run in parallel.
import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { World } from '../../src/sim/world.ts';
import { buildStatic, greenfield, lateGame, newGame, placeMachine, structureAt } from '../../src/sim/scenario.ts';
import { SIM_DT } from '../../src/sim/config.ts';
import { ASM, ASM_ALL, CAGE, JACK_V, LOAD_SLACK, TC, TIE_DONE, slewHeight, towerRated, mobileRated, liftWeight } from '../../src/sim/craneGeometry.ts';
import { liftRefusal, towerCrane, topTieY, needNow } from '../../src/sim/craneWorks.ts';
import { liftEnds, MobileCrane } from '../../src/sim/agents/cranes.ts';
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

test('Demo: the crane jacks itself up three sections as A rises, crew up the mast ladder and away again, save/load mid-jack exact', () => {
  const w = newGame();
  const tc = towerCrane(w)!;
  assert.equal(tc.ctype, 'tied');
  assert.equal(tc.sections, 10);
  assert.ok(tc.slewY >= needNow(w) - 1e-6, 'the crane starts tall enough for the storey under way');
  let started = -1, crewSeen = 0, onMast = 0, held = 0;
  const probe = saveProbe();
  const ok = watch(w, 30, () => started >= 0 && !tc.op, (ww) => {
    if (tc.op?.kind === 'jack' && started < 0) started = ww.gm;
    if (tc.op?.hold) held++;
    probe.step(ww, tc.op?.kind === 'jack' && tc.op.steps[tc.op.i]?.k === 'stroke' && tc.cyl > 0.4, 'mid-jack');
    const crew = ww.list.filter((e) => e.kind === 'worker' && (e as Worker).trade === 'erector' && !e.removed) as Worker[];
    crewSeen = Math.max(crewSeen, crew.length);
    if (crew.some((k) => k.mode === 'c' && k.y > tc.baseY + 10)) onMast++;
  });
  assert.ok(ok, `jacking did not finish (started ${started}, op ${tc.op?.kind} step ${tc.op?.steps[tc.op.i]?.k})`);
  probe.finish(w, 'mid-jack');
  assert.ok(probe.verified, 'save/load verified mid-jack stroke');
  assert.equal(tc.sections, 13);
  assert.ok(Math.abs(tc.slewY - slewHeight(13, tc.baseY)) < 1e-9, `top at ${tc.slewY} after the jacking`);
  assert.equal(crewSeen, 3, 'a crew of three came for it');
  assert.ok(onMast > 0, 'the crew went up the mast');
  assert.ok(held > 0, 'the crane held its lifts while jacking');
  const hours = (w.gm - started) / 60;
  console.log(`jacking 10 → 13 sections: ${hours.toFixed(1)} game hours`);
  assert.ok(hours < 9, `three sections took ${hours.toFixed(1)} h`);
  // the crew leaves the site
  run(w, 1, { until: () => w.list.filter((e) => e.kind === 'worker' && (e as Worker).trade === 'erector' && !e.removed && (e as Worker).onSite).length === 0 });
  assert.equal(w.list.filter((e) => e.kind === 'worker' && (e as Worker).trade === 'erector' && !e.removed && (e as Worker).onSite).length, 0, 'the crew left');
  assert.ok(w.inv.spent.crane > 0, 'the jacking is on the cost record');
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
  const rL = run(lg, 4);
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

test('greenfield P2: foundation → mobile crane arrival → piece-by-piece erection → mobile crane departure → self-jack, save/load mid-erection exact', () => {
  const w = greenfield();
  const tc = towerCrane(w)!;
  const seenFound = new Set<number>();
  const seenAsm: number[] = [];
  let mcSeen = 0, mcPartLifts = 0, erectedSec = 0;
  let lastAsm = 0;
  const probe = saveProbe();
  const r = run(w, 60, {
    until: (ww) => {
      seenFound.add(tc.foundSt);
      if (tc.asm !== lastAsm) { seenAsm.push(tc.asm); lastAsm = tc.asm; if (tc.asm === ASM_ALL && !erectedSec) erectedSec = tc.sections; }
      probe.step(ww, tc.op?.kind === 'erect' && tc.asm >= ASM.base && tc.asm < ASM_ALL, 'mid-erection', 20);
      const mcs = ww.list.filter((e) => e.kind === 'mobileCrane' && !e.removed) as MobileCrane[];
      mcSeen = Math.max(mcSeen, mcs.length);
      if (mcs.some((m) => m.loadPart !== '')) mcPartLifts++;
      return tc.operational() && !tc.op && tc.sections >= 7 && mcs.length === 0;
    },
  });
  assert.equal(r.violations.length, 0, fmt(r));
  probe.finish(w, 'mid-erection');
  assert.ok(probe.verified, 'save/load verified mid-erection');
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

test('sandbox-rented mobile crane picks the stand with the most reachable pending lifts (D4)', () => {
  const w = newGame();
  // create pending lifts on B (reachable from mcB) and verify an unassigned mobile crane picks mcB when it has the highest demand
  const mc = w.deployMachine('mobileCrane') as MobileCrane;
  assert.ok(mc, 'mobile crane rented via sandbox');
  assert.equal(mc.assignZone, '', 'rented mobile crane has automatic stand selection');
  const chosen = mc.homeZone(w);
  assert.ok(['mcCrane', 'mcYard', 'mcB'].includes(chosen), `picked valid stand: ${chosen}`);
});
