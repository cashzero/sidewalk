// Tower crane (docs/TOWER_CRANE.md §9): jacking sections in and tying the mast to the building as visible works —
// the top rides up continuously, no other lifts while the crane holds, the crew comes and goes, save/load mid-jack is
// bit-identical, the height rules hold, and the load chart (D8) refuses nothing by default.
import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { World } from '../../src/sim/world.ts';
import { buildStatic, greenfield, lateGame, newGame, structureAt } from '../../src/sim/scenario.ts';
import { SIM_DT } from '../../src/sim/config.ts';
import { CAGE, JACK_V, LOAD_SLACK, TC, TIE_DONE, slewHeight, towerRated, mobileRated, liftWeight } from '../../src/sim/craneGeometry.ts';
import { liftRefusal, towerCrane, topTieY, needNow } from '../../src/sim/craneWorks.ts';
import { liftEnds, type MobileCrane } from '../../src/sim/agents/cranes.ts';
import { liftWait, whereIs } from '../../src/ui/explain.ts';
import type { Worker } from '../../src/sim/agents/worker.ts';
import { run, fmt, STEPS_PER_HOUR } from './kit.ts';

/** Step until `done`, checking every step that the crane's top and hook move continuously. */
function watch(w: World, hours: number, done: (w: World) => boolean, each?: (w: World) => void) {
  const tc = towerCrane(w)!;
  let s = tc.slewY, hy = tc.hookY;
  const vmax = Math.max(JACK_V.cyl, JACK_V.lower) * SIM_DT + 1e-9;
  for (let i = 0; i < hours * STEPS_PER_HOUR; i++) {
    w.step();
    assert.ok(Math.abs(tc.slewY - s) <= vmax, `top jumped ${s.toFixed(3)} → ${tc.slewY.toFixed(3)}`);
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
    const mc = w.list.find((e) => e.kind === 'mobileCrane') as MobileCrane;
    assert.ok(mc, 'Demo has a mobile crane');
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
  // D6: no unfinishable craneOut WP blocking A's scaffoldDown or cleanup in P1
  const aWPs = lg.bmap.A.wps.map((id) => lg.wps[id]);
  assert.equal(aWPs.some((wp) => wp.kind === 'craneOut'), false, 'P1 does not block building completion with craneOut');
  for (const sd of aWPs.filter((wp) => wp.kind === 'scaffoldDown')) {
    assert.equal(sd.deps.some((d) => lg.wps[d].kind === 'patch'), false, `scaffoldDown L${sd.lv} does not wait on patch (D6)`);
  }
  const rL = run(lg, 12);
  assert.equal(rL.violations.length, 0, fmt(rL));

  const gf = greenfield();
  const tcG = towerCrane(gf)!;
  assert.equal(tcG.sections, 10, 'greenfield P1 starts at 10 sections');
  assert.equal(tcG.ties.length, 0);
  const rG = run(gf, 12);
  assert.equal(rG.violations.length, 0, fmt(rG));

  // whereIs reports erector height on the crane (mode 'c')
  const wk = lg.workers()[0];
  wk.mode = 'c'; wk.y = 32.4;
  assert.ok(whereIs(lg, wk).includes('塔吊上'), `whereIs on crane: ${whereIs(lg, wk)}`);
});
