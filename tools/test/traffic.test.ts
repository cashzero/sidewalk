// Site traffic between people and vehicles (docs/TRAFFIC.md "人車與機具互動"):
//   1. nothing idle stands about on a road, in an area where machines are at work, or in a waiting vehicle's way
//      (an idle machine parked in someone's way moves off: Entity.makeWay; idle machines leave work areas);
//   2. no two vehicles stuck in each other's way to the point where one pushes through the other (Vehicle.drive's
//      last resort): one goes round (Vehicle.blockedBy), backs off, or gets out of the way;
//   3. no person inside a vehicle's body, whoever moved: a vehicle driving into someone, someone walking into one;
//   4. a vehicle waiting on a road (for a lock, a stand, its next job) holds nobody up there: a visitor queuing on a
//      site road goes round the block when someone needs past (Vehicle.goRound) and comes back to queue;
//   5. the next mixer for a pour waits in its bay's holding bay, off the road and clear of the way out, and backs into
//      the bay once the one in it has left (ZoneDef.holdLock); one more waits off site until the holding bay is free.
// Each check runs on three sites (the empty lot digging its pits, the same with tower A's backfill under way, the demo
// site in its structure phase) watched every quarter sim second (tools/test/trafficwatch.ts), plus staged cases.
// Checks marked todo are the targets still not met (the gaps docs/TRAFFIC.md lists): they run and report, without
// failing the suite.
//   node --experimental-strip-types --no-warnings --test tools/test/traffic.test.ts
//   node --experimental-strip-types --no-warnings tools/test/trafficwatch.ts [green|backfill|demo] [hours]   (probe)
import test from 'node:test';
import assert from 'node:assert/strict';
import { greenfield, newGame, STEPS_PER_HOUR } from './kit.ts';
import { lateGame } from '../../src/sim/scenario.ts';
import { SIM_DT } from '../../src/sim/config.ts';
import { display } from '../../src/i18n/index.ts';
import { WAIT_LABEL } from '../../src/ui/labels.ts';
import { DumpTruck, Loader } from '../../src/sim/agents/earthmovers.ts';
import { CityCar, Flatbed, Forklift, Mixer, PumpTruck } from '../../src/sim/agents/trucks.ts';
import { TrafficWatch, backfillSite, type TrafficReport } from './trafficwatch.ts';
import { FORK_PARK, zoneById } from '../../src/sim/layout.ts';
import type { World } from '../../src/sim/world.ts';
import { V_FREE, V_REV, DEADLOCK_FORCE, type Chunk, type Vehicle } from '../../src/sim/vehicle.ts';
import type { PourJob } from '../../src/sim/logistics.ts';
import { why } from '../../src/ui/explain.ts';

const scenes: { name: string; make: () => World; hours: number }[] = [
  { name: 'empty lot (pits B, D, A dug; D graded)', make: () => greenfield(), hours: 8 },
  { name: "empty lot with tower A's backfill under way", make: backfillSite, hours: 8 },
  { name: 'demo site, structure phase', make: () => newGame(), hours: 6 },
];
const reports = new Map<string, TrafficReport>();
const report = (name: string) => {
  let r = reports.get(name);
  if (!r) { const s = scenes.find((x) => x.name === name)!; const t = new TrafficWatch(s.make()); t.run(s.hours); r = t.done(); reports.set(name, r); }
  return r;
};

for (const s of scenes) {
  test(`${s.name}: nothing idle stands on a road, in a work area or in a waiting vehicle's way`, () => {
    assert.deepEqual(report(s.name).idleInWay, []);
  });
  test(`${s.name}: no vehicle pushes through another or through a person`, () => {
    const r = report(s.name);
    assert.deepEqual(r.ghosts, []);
    assert.deepEqual(r.standoffs, []);
  });
  test(`${s.name}: no person inside a vehicle`, { todo: 'occasional moving-vehicle side sweep vs walking worker (~3/0/5 in 6-8 h, down from 7/38/63; docs/TRAFFIC.md T7)' }, () => {
    assert.deepEqual(report(s.name).overlaps, []);
  });
  test(`${s.name}: a vehicle waiting on a road holds nobody up there`, () => {
    assert.deepEqual(report(s.name).inWayOnRoad, []);
  });
  test(`${s.name}: a vehicle waiting for a lock stands short of where it is to wait for it, not run on past (T20)`, () => {
    assert.deepEqual(report(s.name).overrun, []);
  });
}

test('a machine left idle in the holding bay of pit B gets out of the trucks\' way; nobody pushes through it', () => {
  const w = greenfield({ crew: { rebar: 0, carpenter: 0, concrete: 0, laborer: 0, facade: 0, mep: 0 }, fleet: { pileRig: 0, pump: 0, mobileCrane: 0, forklift: 0, loader: 0 } });
  // the roller, with nothing it will do, parked across the holding bay of pit B (its way in from R4)
  const rr = w.list.find((e) => e.kind === 'roller') as Vehicle;
  rr.available = () => false;
  const hold = zoneById.get(w.earth.pits.B.zone)!.entries[0];
  const p = hold.pts[hold.hold!];
  rr.x = p.x; rr.z = p.z; rr.yaw = Math.PI / 2; rr.arrived = true; rr.route = []; rr.zoneId = ''; rr.snapshot();
  const t = new TrafficWatch(w);
  const loads0 = w.stats.n('loadsOff');
  t.run(1.5);
  const r = t.done();
  assert.ok(Math.hypot(rr.x - p.x, rr.z - p.z) > 4, `the roller still stands in the holding bay at (${rr.x.toFixed(1)},${rr.z.toFixed(1)})`);
  assert.deepEqual(r.ghosts, [], 'pushed through');
  assert.deepEqual(r.idleInWay, [], 'idle in the way');
  assert.ok(w.stats.n('loadsOff') > loads0, 'no loads hauled off from pit B');
});

/** A pour at building `b` that stands still (no pump), with its mixer bay taken by a mixer before ('ready'). */
function stalledPour(w: World, b: string): { job: PourJob; first: Mixer } {
  const job = { id: 999, wp: 0, b, station: 'pump' + b, mixStation: 'mix' + b, elems: [], cur: 0, need: 10, ordered: 10, poured: 0, pump: 0, pumpReady: false, mixers: [], crewTasks: [], state: 'active', lastDispatch: 0, waitReason: '', lvl: 0 } as unknown as PourJob;
  w.logistics.jobs[job.id] = job;
  const first = new Mixer(); first.job = job.id; first.load = 5; first.name = '預拌車 #1'; w.add(first);
  first.placeInZone(job.mixStation); first.phase = 'ready'; w.locks.acquire('z:' + job.mixStation, first.id, 1); first.held.push('z:' + job.mixStation);
  return { job, first };
}
const sendMixer = (w: World, job: PourJob, name: string) => { const m = new Mixer(); m.job = job.id; m.load = 5; m.name = name; w.add(m); m.spawnAt(w, 'NE'); return m; };
/** Least distance between two vehicles' bodies (m; 0 if they touch or overlap). */
function bodyGap(a: Vehicle, b: Vehicle): number {
  const pts = (e: Vehicle) => {
    const o: [number, number][] = [], fx = Math.sin(e.yaw), fz = Math.cos(e.yaw);
    for (let u = -e.halfL; u <= e.halfL + 1e-6; u += 0.5) for (const v of [-e.halfW, e.halfW]) o.push([e.x + fx * u + fz * v, e.z + fz * u - fx * v]);
    for (const u of [-e.halfL, e.halfL]) for (let v = -e.halfW; v <= e.halfW + 1e-6; v += 0.5) o.push([e.x + fx * u + fz * v, e.z + fz * u - fx * v]);
    return o;
  };
  const to = (p: [number, number], e: Vehicle) => {
    const dx = p[0] - e.x, dz = p[1] - e.z, fx = Math.sin(e.yaw), fz = Math.cos(e.yaw);
    return Math.hypot(Math.max(0, Math.abs(dx * fx + dz * fz) - e.halfL), Math.max(0, Math.abs(dx * fz - dz * fx) - e.halfW));
  };
  let d = Infinity;
  for (const p of pts(a)) d = Math.min(d, to(p, b));
  for (const p of pts(b)) d = Math.min(d, to(p, a));
  return d;
}

for (const b of ['A', 'B', 'C', 'D']) {
  test(`mixer bay ${b}: the next mixer waits in the holding bay off the road, clear of the way out, and backs in once the bay is free`, () => {
    const w = greenfield({ crew: { rebar: 0, carpenter: 0, concrete: 0, laborer: 0, facade: 0, mep: 0 }, fleet: { excavator: 0, dumpTruck: 0, pileRig: 0, pump: 0, mobileCrane: 0, forklift: 0, loader: 0, roller: 0, bulldozer: 0 } });
    const { job, first } = stalledPour(w, b);
    const m = sendMixer(w, job, '預拌車 #2');
    const z = zoneById.get(job.mixStation)!, H = z.entries[0].pts[z.entries[0].hold!];
    const t = new TrafficWatch(w);
    let held = -1, freed = -1, docked = false, inWay = false, said = '', roadCells = -1, onRoadWait = 0, gap = Infinity, maxStep = 0, px = m.x, pz = m.z;
    for (let s = 1; s <= 0.8 * STEPS_PER_HOUR && !docked; s++) {
      w.step();
      if (s % 5 === 0) t.check(0.25);
      maxStep = Math.max(maxStep, Math.hypot(m.x - px, m.z - pz)); px = m.x; pz = m.z;
      if (held < 0 && Math.hypot(m.x - H.x, m.z - H.z) < 1.2 && Math.abs(m.speed) < 0.05 && m.pendingAcq() === 'z:' + job.mixStation) {
        held = w.gm; const q = why(w, m)?.queue; said = q ? `${q.label} ${q.pos}/${q.of} ${q.holders.map((h) => display(h.name)).join(' ')}` : '';
        roadCells = 0;
        const fx = Math.sin(m.yaw), fz = Math.cos(m.yaw);
        for (let u = -m.halfL; u <= m.halfL; u += 0.5) for (let v = -m.halfW; v <= m.halfW; v += 0.5) { const [cx, cz] = w.nav.cellOf(m.x + fx * u + fz * v, m.z + fz * u - fx * v); roadCells += w.nav.road[w.nav.ci(cx, cz)]; }
      }
      // a few minutes on, the one in the bay is emptied: it washes out and drives off past the holding bay
      if (held >= 0 && freed < 0 && w.gm - held > 5) { first.load = 0; freed = w.gm; }
      // (from its way in on: on its way round to it, it may pass the bay on the far lane of the road, which the bay
      // leaves ~0.4 m short of a truck's width at C, docs/TRAFFIC.md T12)
      const c = m.route[m.ci]; if (c && (c.vmax === V_FREE || c.vmax === V_REV)) inWay = true;
      if (!first.removed && inWay) gap = Math.min(gap, bodyGap(first, m));
      if (m.lastWait === 'queue' && Math.abs(m.speed) < 0.05) { const [cx, cz] = w.nav.cellOf(m.x, m.z); if (w.nav.road[w.nav.ci(cx, cz)]) onRoadWait++; }
      docked = m.phase === 'dock';
    }
    const r = t.done();
    assert.ok(held >= 0, `the second mixer never stood in the holding bay at (${H.x.toFixed(1)},${H.z.toFixed(1)}): at (${m.x.toFixed(1)},${m.z.toFixed(1)}) ${m.state} ${m.lastWait} ${m.pendingAcq()}`);
    assert.equal(roadCells, 0, 'its body is off the road while it waits');
    assert.equal(onRoadWait, 0, 'it never waited on a road');
    // (in whatever language the interface is in: names shown as the UI shows them, Zone labels through display())
    assert.ok(said.includes(display(z.label)) && said.includes(display(first.name)), `the card says what it queues for and who is in the bay: "${said}"`);
    assert.ok(docked && Math.hypot(m.x - z.pose.x, m.z - z.pose.z) < 1, `backed into the bay once it was free (at (${m.x.toFixed(1)},${m.z.toFixed(1)}), ${m.phase})`);
    assert.ok(gap > 0.6, `the two mixers kept apart, coming in and going out past each other (closest ${gap.toFixed(2)} m)`);
    assert.ok(maxStep < m.maxV * (1 / 20) * 1.5, `no jump: ${maxStep.toFixed(2)} m in one step`);
    assert.deepEqual(r.ghosts, [], 'pushed through');
    assert.deepEqual(r.inWayOnRoad, [], 'held up behind a vehicle waiting on the road');
  });
}

test('a third mixer for a pour waits off site while the bay and its holding bay are taken, then drives in to the holding bay', () => {
  const w = greenfield({ crew: { rebar: 0, carpenter: 0, concrete: 0, laborer: 0, facade: 0, mep: 0 }, fleet: { excavator: 0, dumpTruck: 0, pileRig: 0, pump: 0, mobileCrane: 0, forklift: 0, loader: 0, roller: 0, bulldozer: 0 } });
  const { job, first } = stalledPour(w, 'A');
  const second = sendMixer(w, job, '預拌車 #2');
  let third: Mixer | undefined, offT = 0, onRoadWait = 0, seen = false, said = '', freed = false;
  const z = zoneById.get('mixA')!, H = z.entries[0].pts[z.entries[0].hold!];
  for (let s = 1; s <= 1.2 * STEPS_PER_HOUR; s++) {
    if (s === Math.round(0.05 * STEPS_PER_HOUR)) third = sendMixer(w, job, '預拌車 #3');
    w.step();
    if (!third) continue;
    if (third.offsite) { offT++; if (!said) { const q = why(w, third)?.queue; said = q ? `${q.label} ${q.holders.map((h) => display(h.name)).join(' ')}` : ''; } }
    if (third.active && !third.offsite) seen = true;
    if (third.lastWait === 'queue' && third.active && Math.abs(third.speed) < 0.05) { const [cx, cz] = w.nav.cellOf(third.x, third.z); if (w.nav.road[w.nav.ci(cx, cz)]) onRoadWait++; }
    // once the second stands in the holding bay, the first is emptied and leaves: the second backs in, the third comes
    if (!freed && Math.hypot(second.x - H.x, second.z - H.z) < 1.2 && Math.abs(second.speed) < 0.05) { first.load = 0; freed = true; }
  }
  assert.ok(third && offT > 0, 'the third mixer waited off site');
  assert.ok(said.includes(display(z.label)) && said.includes(display(second.name)), `its card says it waits for the holding bay, and for whom: "${said}"`);
  assert.equal(onRoadWait, 0, 'it never waited on a road');
  assert.ok(seen && Math.hypot(third!.x - H.x, third!.z - H.z) < 1.2, `it drove in to the holding bay once the second had backed into the bay (at (${third!.x.toFixed(1)},${third!.z.toFixed(1)}) ${third!.state})`);
});

test('a truck queuing on a site road for its bay goes round the block when another needs past, then queues again', () => {
  const w = greenfield({ crew: { rebar: 0, carpenter: 0, concrete: 0, laborer: 0, facade: 0, mep: 0 }, fleet: { pileRig: 0, pump: 0, mobileCrane: 0, forklift: 0, loader: 0, roller: 0, bulldozer: 0 } });
  // delivery bay 2 on R2 (x = 4, north side) taken by a flatbed standing still, and the next flatbed for it on its way
  // in: it queues on R2, westbound, short of the bay
  const occ = new Flatbed(); occ.bay = 'unload2'; occ.name = '材料車 #1'; w.add(occ);
  occ.placeInZone('unload2'); occ.phase = 'staged'; w.locks.acquire('z:unload2', occ.id, 1); occ.held.push('z:unload2');
  const m = new Flatbed(); m.bay = 'unload2'; m.name = '材料車 #2'; w.add(m); m.spawnAt(w, 'NE');
  const t = new TrafficWatch(w);
  let f: Flatbed | undefined, roundFor = 0, forName = '', outside = false, said = '', maxStep = 0, px = m.x, pz = m.z, fPast = false, back = false;
  for (let s = 1; s <= 2.5 * STEPS_PER_HOUR && !back; s++) {
    // a flatbed heading for B's side on the far side of the queue: its way runs west along R2, past the queue
    if (s === Math.round(0.3 * STEPS_PER_HOUR)) { f = new Flatbed(); f.bay = 'pumpB'; f.name = '材料車 #9'; w.add(f); f.spawnAt(w, 'NE'); }
    w.step();
    if (s % 5 === 0) t.check(0.25);
    maxStep = Math.max(maxStep, Math.hypot(m.x - px, m.z - pz)); px = m.x; pz = m.z;
    if (m.roundFor) { if (!roundFor) { roundFor = m.roundFor; forName = w.ent(roundFor)?.name ?? ''; said = why(w, m)?.label ?? ''; } if (m.x > 70) outside = true; }
    if (f && f.phase !== 'toSite') fPast = true;
    back = !!roundFor && fPast && !m.roundFor && m.pendingAcq() === 'z:unload2' && m.lastWait === 'queue';
  }
  const r = t.done();
  // (whoever needs past first: the flatbed after it, or an earthworks truck on R2)
  assert.ok(roundFor, 'the queuing flatbed went round the block for a vehicle that needed past');
  assert.ok(outside, 'out of the gate and round on the streets outside the site (east street, x = 72)');
  assert.ok(said.startsWith(display(WAIT_LABEL.goRound)) && !!forName && said.includes(display(forName)), `the card says what it does and for whom (${forName}): "${said}"`);
  assert.ok(fPast, 'the flatbed behind it got past and on to its bay');
  assert.ok(!m.roundFor && m.pendingAcq() === 'z:unload2' && m.lastWait === 'queue', `back in at the gate and queuing for its bay again (${m.state} ${m.lastWait} ${m.pendingAcq()})`);
  assert.ok(maxStep < m.maxV * (1 / 20) * 1.5, `no jump: ${maxStep.toFixed(2)} m in one step`);
  assert.deepEqual(r.ghosts, [], 'pushed through');
  assert.deepEqual(r.inWayOnRoad, [], 'held up behind a vehicle waiting on the road');
});


test("a worker standing on a vehicle's way steps clear of all the way it has still to go, not only aside of its heading (T18)", () => {
  const w = greenfield();
  // a forklift heading north whose way bends round to the east; a worker stands on the eastward stretch, to its right
  const v = new Forklift(); w.add(v);
  // (on the open ground of pit A's plot, not yet dug)
  v.x = -50; v.z = -6; v.yaw = 0; v.arrived = false; v.active = true;
  const p = [-50, -6, -50, -4];
  for (let k = 1; k <= 6; k++) { const t = (k / 6) * Math.PI / 2; p.push(-48 - 2 * Math.cos(t), -4 + 2 * Math.sin(t)); }
  p.push(-40, -2);
  let len = 0;
  for (let k = 2; k < p.length; k += 2) len += Math.hypot(p[k] - p[k - 2], p[k + 1] - p[k - 1]);
  v.route = [{ p, rev: false, vmax: 1.5, ev: [], len, san: true }]; v.ci = 0; v.si = 0;
  const wk = w.workers()[0];
  wk.onSite = true; wk.active = true; wk.mode = 'g'; wk.x = -45; wk.z = -2; wk.steps = []; wk.taskId = 0; wk.setState('idle');
  wk.makeWay(w, v);
  const last = wk.steps[wk.steps.length - 1] as { pts?: number[] } | undefined, q = last?.pts;
  assert.ok(q && q.length >= 2, 'the worker set off out of the way');
  const to = { x: q[q.length - 2], z: q[q.length - 1] };
  // (how near the spot it went to comes to the way the forklift still has to go)
  let near = Infinity;
  for (let k = 0; k + 3 < p.length; k += 2) {
    const ax = p[k], az = p[k + 1], bx = p[k + 2], bz = p[k + 3], L2 = (bx - ax) ** 2 + (bz - az) ** 2;
    const t = Math.max(0, Math.min(1, ((to.x - ax) * (bx - ax) + (to.z - az) * (bz - az)) / L2));
    near = Math.min(near, Math.hypot(to.x - ax - t * (bx - ax), to.z - az - t * (bz - az)));
  }
  assert.ok(near >= v.halfW + 0.6, `stepped to (${to.x.toFixed(1)}, ${to.z.toFixed(1)}), ${near.toFixed(2)} m from the forklift's way`);
});

test('a worker held up by a stopped vehicle goes round its corners only over open ground: never through the hoarding beside it (T33)', () => {
  const w = greenfield();
  // a dump truck standing in the gateway across the pavement, a worker on the pavement west of it bound east along it
  const v = new DumpTruck(); w.add(v);
  v.x = 20; v.z = -45.3; v.yaw = 0; v.arrived = true; v.active = true; v.speed = 0;
  const wk = w.workers()[0];
  wk.onSite = true; wk.active = true; wk.mode = 'g'; wk.x = 17.9; wk.z = -44.4; wk.y = 0; wk.taskId = 0; wk.setState('idle');
  wk.steps = [{ k: 'g', pts: [40, -46.5] }]; wk.pi = 0; wk.pauseT = 0; wk.evadeT = 0;
  // (the worker alone, the truck standing: 0.6 m round a fence post or a stack is not ground to walk on)
  const bad: string[] = [];
  const walk = (secs: number) => {
    for (let s = 0; s < secs / SIM_DT && wk.steps.length; s++) {
      w.traffic.prepare(w);
      wk.move(w, SIM_DT);
      if (!w.nav.passable(wk.x, wk.z, 0) && bad.length < 5) bad.push(`(${wk.x.toFixed(1)}, ${wk.z.toFixed(1)})`);
    }
  };
  walk(40);
  assert.deepEqual(bad, [], 'walked where there is no ground to walk on');
  assert.ok(wk.steps.length > 0 && wk.x < v.x - v.halfW, `waits west of the truck while it stands across the pavement (at ${wk.x.toFixed(1)}, ${wk.z.toFixed(1)})`);
  // the truck gone, it walks on along the pavement
  v.active = false; v.removed = true;
  walk(40);
  assert.deepEqual(bad, [], 'walked where there is no ground to walk on');
  assert.ok(!wk.steps.length && Math.hypot(wk.x - 40, wk.z + 46.5) < 0.3, `walked on to (40, -46.5) once the truck had gone (at ${wk.x.toFixed(1)}, ${wk.z.toFixed(1)})`);
});

test('a lock just into the next stretch of its way is seen from the one before: it stops short of it at speed, not past it (T20)', () => {
  const w = greenfield();
  // a dump truck at 5 m/s heading north over open ground; its way runs on into a second stretch with a lock 1 m in,
  // held by someone else
  const v = new DumpTruck(); w.add(v);
  v.x = -50; v.z = -9; v.yaw = 0; v.speed = 5; v.arrived = false; v.active = true;
  v.route = [
    { p: [-50, -9, -50, 1], rev: false, vmax: 6, ev: [], len: 10, san: true },
    { p: [-50, 1, -50, 11], rev: false, vmax: 6, ev: [{ acq: 'test:t20', s: 1 }], len: 10, san: true },
  ];
  v.ci = 0; v.si = 0;
  w.locks.acquire('test:t20', 999999);
  for (let i = 0; i < 20 * 20; i++) v.drive(w, SIM_DT);
  assert.ok(Math.abs(v.speed) < 0.05, `stopped (${v.speed.toFixed(2)} m/s)`);
  assert.ok(v.z <= 2 - 0.2, `stopped short of the lock's point (z 2): at z ${v.z.toFixed(2)}`);
  assert.equal(v.wait, 'queue');
});

test('an idle machine leaving a work area goes to ground clear of every area at work, not into the one next to it and back', () => {
  const w = greenfield();
  const dz = w.list.find((e) => e.kind === 'bulldozer') as Vehicle & { offroad(w: World, x: number, z: number): void };
  // (two areas side by side: plot D being compacted and pit C's way in being dug from, where an idle bulldozer went
  // to and fro between them 341 times in 36 h of the empty lot, 2026-12-05)
  const areas = [{ x0: -17, z0: 17, x1: 8, z1: 37 }, { x0: 10, z0: 25, x1: 17, z1: 38 }];
  w.earth.workAreas = () => areas;
  // (nothing else on the move to ask it out of the way: the roller, parked in the plot too, taken off the site)
  dz.available = () => false;
  for (const v of w.list) if (v.kind === 'roller') v.removed = true;
  Object.assign(dz, { x: 6.2, z: 31.4, yaw: Math.PI / 2, route: [], ci: 0, si: 0, arrived: true, speed: 0, taskId: 0 });
  const trips: string[] = [];
  const go = dz.offroad.bind(dz);
  dz.offroad = (ww: World, x: number, z: number) => { trips.push(`(${x.toFixed(1)}, ${z.toFixed(1)})`); go(ww, x, z); };
  for (let i = 0; i < 600 / SIM_DT; i++) w.step();
  const inside = areas.filter((r) => dz.x >= r.x0 - dz.halfL && dz.x <= r.x1 + dz.halfL && dz.z >= r.z0 - dz.halfL && dz.z <= r.z1 + dz.halfL);
  assert.equal(trips.length, 1, `set off once: ${trips.join(' ')}`);
  assert.deepEqual(inside, [], `stands clear of both at (${dz.x.toFixed(1)}, ${dz.z.toFixed(1)})`);
});

test('inbound vehicle does not take the gate turn lock while the inbound lane inside the gate is blocked, letting outbound traffic leave (T27)', () => {
  const w = greenfield();
  for (const e of w.list) if (e.kind === 'car') e.x = 400;
  // a stopped truck blocking the inbound lane just inside the gate (R1 inbound x=20.5, z=-38)
  const blk = new DumpTruck(); blk.name = '阻擋車'; w.add(blk);
  Object.assign(blk, { x: 20.5, z: -38, yaw: 0, speed: 0, active: true, arrived: true, route: [] });
  // an inbound truck approaching from NE, and an outbound truck leaving from park1
  const inT = new DumpTruck(); inT.name = '進場車'; w.add(inT);
  inT.spawnAt(w, 'NE');
  assert.ok(inT.plan(w, { zone: 'park2' }));
  const outT = new DumpTruck(); outT.name = '出場車'; w.add(outT);
  outT.placeInZone('park1');
  assert.ok(outT.plan(w, { port: 'WN' }));
  // advance: inbound truck must wait outside gate:31,9:turn while outbound truck takes the turn and gets out onto the street
  for (let i = 0; i < 20 * 60; i++) { inT.drive(w, SIM_DT); outT.drive(w, SIM_DT); }
  assert.ok(outT.z < -50 || outT.offsite, `outbound truck left through the gate (z=${outT.z.toFixed(1)}, wait=${outT.wait})`);
  assert.ok(inT.z < -48, `inbound truck waited outside the gate while inbound lane was blocked (z=${inT.z.toFixed(1)})`);
  assert.ok(!inT.held.includes('gate:31,9:turn'), 'inbound truck did not hold the gate turn lock while blocked');
});

test('a wide excavator on a site road reserves its stretch so an oncoming truck waits or yields without pushing through (T6)', () => {
  const w = greenfield({ crew: { rebar: 0, carpenter: 0, concrete: 0, laborer: 0, facade: 0, mep: 0 }, fleet: { pileRig: 0, pump: 0, mobileCrane: 0, forklift: 0, loader: 0, roller: 0, bulldozer: 0, dumpTruck: 0 } });
  const exc = w.list.find((e) => e.kind === 'excavator')! as Vehicle;
  const dt = new DumpTruck(); dt.name = '對向砂石車'; w.add(dt);
  // excavator exits pit B heading east along R4 (j=30); oncoming dump truck heads south on R3 -> west on R4
  exc.placeInZone('pitB', -44, 28.4, 0); exc.rti = 18; exc.rtj = 30; exc.rdir = 0;
  assert.ok(exc.plan(w, { zone: 'pitC' }));
  Object.assign(dt, { x: 48.5, z: 12, yaw: 0, speed: 0, active: true, arrived: true, rti: 38, rtj: 23, rdir: 1, zoneId: '' });
  assert.ok(dt.plan(w, { zone: 'pitB' }));
  let ghosts = 0, gPrevE = 0, gPrevD = 0, sawWide = false;
  for (let i = 0; i < 20 * 140; i++) {
    w.traffic.prepare(w);
    exc.drive(w, SIM_DT);
    dt.drive(w, SIM_DT);
    if (exc.held.some((k) => k.startsWith('wide:'))) sawWide = true;
    if ((exc.ghostT ?? 0) > 3.3 && gPrevE <= 0.05) ghosts++;
    if ((dt.ghostT ?? 0) > 3.3 && gPrevD <= 0.05) ghosts++;
    gPrevE = exc.ghostT ?? 0; gPrevD = dt.ghostT ?? 0;
    if (exc.arrived && dt.arrived) break;
  }
  assert.ok(sawWide, 'excavator acquired wide-road stretch lock');
  assert.equal(ghosts, 0, 'wide excavator and dump truck pushed through each other on R4');
});

// T28: the bulldozer going out along R2 and down the road to the gate, the flatbed coming up that road to turn into
// R2 and back into unloading bay 2 — the very way it goes, the other way — and a truck behind the flatbed for the same
// junction. Before, the three stood waiting on one another for good: the flatbed in the junction, held back by the
// bulldozer's stretch; the bulldozer at the junction for the road to the gate, with the truck standing on it; the
// truck for the junction, the flatbed's.
test('a wide machine and a truck coming the other way along its road: the wide machine books its whole way or none of it, nobody is stuck (T28)', () => {
  const none = { pileRig: 0, pump: 0, mobileCrane: 0, forklift: 0, loader: 0, roller: 0, dumpTruck: 0, excavator: 0 };
  const w = greenfield({ crew: { rebar: 0, carpenter: 0, concrete: 0, laborer: 0, facade: 0, mep: 0 }, fleet: none });
  for (const e of w.list) if (e.kind === 'car') e.x = 400;
  const dz = w.list.find((e) => e.kind === 'bulldozer')! as Vehicle;
  Object.assign(dz, { x: -20, z: -16.5, yaw: Math.PI / 2, speed: 0, active: true, arrived: true, route: [], rti: 21, rtj: 16, rdir: 0, zoneId: '' });
  const fb = new Flatbed(); fb.name = '進場平板車'; w.add(fb);
  Object.assign(fb, { x: 20.5, z: -34, yaw: 0, speed: 0, active: true, arrived: true, route: [], rti: 31, rtj: 12, rdir: 1, zoneId: '' });
  // and a truck behind it on the road up from the gate, for the same junction, on to parking bay 1 (as mixer #3 was)
  const dt = new DumpTruck(); dt.name = '後方砂石車'; w.add(dt);
  Object.assign(dt, { x: 20.5, z: -40, yaw: 0, speed: 0, active: true, arrived: true, route: [], rti: 31, rtj: 11, rdir: 1, zoneId: '' });
  assert.ok(fb.plan(w, { zone: 'unload2' }), 'flatbed plans its way into unloading bay 2');
  assert.ok(dt.plan(w, { zone: 'park1' }), 'truck plans its way to parking bay 1');
  assert.ok(dz.plan(w, { port: 'WN' }), 'bulldozer plans its way out');
  const forced0 = w.stats.counters.deadlock ?? 0;
  let ghosts = 0, gPrevF = 0, gPrevD = 0, bothAgainst = 0, i = 0;
  for (; i < 20 * 240; i++) {
    w.traffic.prepare(w);
    fb.drive(w, SIM_DT);
    dt.drive(w, SIM_DT);
    dz.drive(w, SIM_DT);
    if (fb.ghostT > 3.3 && gPrevF <= 0.05) ghosts++;
    if (dz.ghostT > 3.3 && gPrevD <= 0.05) ghosts++;
    gPrevF = fb.ghostT; gPrevD = dz.ghostT;
    // (never the two of them each holding what the other waits for: the bulldozer R2 and the flatbed the junction)
    if (dz.held.includes('wide:12,16,x') && fb.held.includes('junc:31,16') && Math.abs(fb.speed) < 0.05 && Math.abs(dz.speed) < 0.05) bothAgainst++;
    if (fb.arrived && dt.arrived && (dz.offsite || dz.removed || dz.z < -48)) break;
  }
  assert.ok(fb.arrived && fb.zoneId === 'unload2', `flatbed got into unloading bay 2 (${fb.x.toFixed(1)}, ${fb.z.toFixed(1)} ${fb.wait})`);
  assert.ok(dt.arrived && dt.zoneId === 'park1', `truck got to parking bay 1 (${dt.x.toFixed(1)}, ${dt.z.toFixed(1)} ${dt.wait})`);
  assert.ok(dz.offsite || dz.removed || dz.z < -48, `bulldozer got out of the gate (${dz.x.toFixed(1)}, ${dz.z.toFixed(1)} ${dz.wait}, held ${dz.held.join(' ')})`);
  assert.equal(bothAgainst, 0, 'bulldozer and flatbed stood each holding what the other waited for');
  assert.equal(ghosts, 0, 'bulldozer and flatbed pushed through each other');
  assert.equal((w.stats.counters.deadlock ?? 0) - forced0, 0, 'the last resort (through) was needed');
});

// The last resort (user 2026-12-11): a deadlock no rule breaks is never for good. A junction lock held by something
// that never hands it back: the flatbed waits for it DEADLOCK_FORCE seconds, then goes on through.
test('a vehicle held at a junction by a lock never handed back goes on through after DEADLOCK_FORCE: never stuck for good (T28)', () => {
  const none = { pileRig: 0, pump: 0, mobileCrane: 0, forklift: 0, loader: 0, roller: 0, dumpTruck: 0, excavator: 0, bulldozer: 0 };
  const w = greenfield({ crew: { rebar: 0, carpenter: 0, concrete: 0, laborer: 0, facade: 0, mep: 0 }, fleet: none });
  for (const e of w.list) if (e.kind === 'car') e.x = 400;
  w.locks.force('junc:31,16', 987654);
  const fb = new Flatbed(); fb.name = '進場平板車'; w.add(fb);
  Object.assign(fb, { x: 20.5, z: -34, yaw: 0, speed: 0, active: true, arrived: true, route: [], rti: 31, rtj: 12, rdir: 1, zoneId: '' });
  assert.ok(fb.plan(w, { zone: 'unload2' }));
  const forced0 = w.stats.counters.deadlock ?? 0;
  let waited = 0, took = -1, i = 0;
  for (; i < 20 * 200 && !fb.arrived; i++) {
    w.traffic.prepare(w);
    fb.drive(w, SIM_DT);
    if (fb.wait === 'junction' && Math.abs(fb.speed) < 0.05) waited += SIM_DT;
    if (took < 0 && fb.held.includes('junc:31,16')) took = i;
  }
  assert.ok(took >= 0, 'it took the junction in the end');
  assert.ok(waited > DEADLOCK_FORCE - 1 && waited < DEADLOCK_FORCE + 5, `it waited about DEADLOCK_FORCE s for it first (${waited.toFixed(1)} s)`);
  assert.ok((w.stats.counters.deadlock ?? 0) > forced0, 'counted as a deadlock broken');
  assert.ok(fb.arrived && fb.zoneId === 'unload2', `and drove on into unloading bay 2 (${fb.x.toFixed(1)}, ${fb.z.toFixed(1)} ${fb.wait})`);
});

test('city street intersection lock prevents a left-turning car from cutting across an oncoming truck (T22)', () => {
  const w = newGame();
  for (const e of w.list) if (e.kind === 'car') e.x = 400;
  const dt = new DumpTruck(); dt.name = '離場砂石車'; w.add(dt);
  Object.assign(dt, { x: 54, z: -52.1, yaw: Math.PI / 2, speed: 6, active: true, arrived: true, rti: 39, rtj: 7, rdir: 0, zoneId: '' });
  assert.ok(dt.plan(w, { port: 'EN' }));
  const car = new CityCar(); car.name = '左轉小客車'; w.add(car);
  Object.assign(car, { x: 92, z: -55.9, yaw: -Math.PI / 2, speed: 6, active: true, arrived: true, rti: 49, rtj: 7, rdir: 2, zoneId: '' });
  assert.ok(car.plan(w, { port: 'NE' }));
  let sawCjunc = false, both = false, ghosts = 0;
  for (let i = 0; i < 20 * 25; i++) {
    w.traffic.prepare(w);
    dt.drive(w, SIM_DT);
    car.drive(w, SIM_DT);
    if (dt.held.includes('cjunc:44,7') || car.held.includes('cjunc:44,7')) sawCjunc = true;
    if (dt.held.includes('cjunc:44,7') && car.held.includes('cjunc:44,7')) both = true;
    if (dt.ghostT > 0 || car.ghostT > 0) ghosts++;
    if (dt.offsite && car.offsite) break;
  }
  assert.ok(sawCjunc, 'vehicles acquired the city junction lock');
  assert.equal(both, false, 'two vehicles did not hold the city junction lock simultaneously');
  assert.equal(ghosts, 0, 'vehicles did not ghost through each other at the city corner');
});

test('forklift on a planned turning rail beside a parked flatbed checks its swept rail, not a coarse forward circle (T23)', () => {
  const w = newGame();
  for (const e of w.list) if (e.kind === 'worker' || e.kind === 'forklift' || e.kind === 'flatbed') e.x = 400;
  const fb = new Flatbed(); fb.name = '卸貨材料車'; w.add(fb);
  fb.placeInZone('unload');
  const fl = new Forklift(); fl.name = '轉向堆高機'; w.add(fl);
  const R = 0.8, N = 12, p: number[] = [], yaw: number[] = [];
  for (let i = 0; i <= N; i++) {
    const th = (Math.PI / 2) * (i / N);
    p.push(13.6 + R * Math.sin(th), -30.3 - R * (1 - Math.cos(th)));
    yaw.push(Math.PI / 2 + th);
  }
  const ch: Chunk = { p, yaw, rev: false, vmax: 2.0, ev: [], len: R * Math.PI / 2, s: 0, san: true };
  Object.assign(fl, { x: 13.6, z: -30.3, yaw: Math.PI / 2, speed: 1.0, active: true, arrived: false, route: [ch], ci: 0, si: 0 });
  w.traffic.prepare(w);
  assert.equal(w.traffic.gapAhead(w, fl), 99, 'clear turning rail is not blocked by flatbed parked beside it');
  fb.x -= 1.5;
  w.traffic.prepare(w);
  assert.ok(w.traffic.gapAhead(w, fl) < 1, 'flatbed moved into the rail sweep is still detected');
});

test('wheel loader slows and clamps lookahead around sharp off-road corners instead of cutting into pit C (T16)', () => {
  const w = newGame();
  w.earth.pits['C'].predig(w, 1);
  for (const e of w.list) if (e.kind !== 'loader') e.x = 400;
  const ld = w.list.find((e) => e.kind === 'loader') as Loader;
  const pts = [24, 25.5, 14.5, 25.5, 14.5, 34];
  Object.assign(ld, { x: 24, z: 25.5, yaw: -Math.PI / 2, speed: V_FREE, active: true, arrived: false, ci: 0, si: 0,
    route: [{ p: pts, rev: false, vmax: V_FREE, ev: [], len: 18, san: true }] });
  let minZ = 99, unpassable = 0;
  for (let i = 0; i < 20 * 15 && !ld.arrived; i++) {
    w.traffic.prepare(w);
    ld.drive(w, SIM_DT);
    if (ld.x > 13 && ld.x < 19) minZ = Math.min(minZ, ld.z);
    if (!w.nav.passable(ld.x, ld.z, 1)) unpassable++;
  }
  assert.ok(ld.arrived, 'loader completed the corner');
  assert.ok(minZ >= 25.0, `loader stayed on the path instead of cutting toward pit C (minZ=${minZ.toFixed(2)})`);
  assert.equal(unpassable, 0, 'loader stayed on passable cells');
});

test('mixC and pumpC stand at least 0.9 m clear of R3 southbound trucks (T12) and idle pump avoids pumpB before B backfill (T9)', () => {
  const mixC = zoneById.get('mixC')!, pumpC = zoneById.get('pumpC')!;
  const r3South = 50 - 1.5;
  assert.ok((r3South - 1.25) - (mixC.pose.x + 1.25) >= 0.9, `mixC body gap to R3 southbound >= 0.9 m (x=${mixC.pose.x})`);
  assert.ok((r3South - 1.25) - (pumpC.pose.x + 1.25) >= 0.9, `pumpC body gap to R3 southbound >= 0.9 m (x=${pumpC.pose.x})`);
  const w = greenfield();
  w.earth.pits['B'].done = true;
  const pt = w.list.find((e) => e.kind === 'pump') as PumpTruck;
  pt.releaseLock(w, 'z:pumpA');
  pt.placeInZone('pumpB');
  assert.ok(w.logistics.parkPump(pt), 'idle pump plans away from pumpB');
  assert.notEqual(pt.destZone, 'pumpB', 'idle pump does not stay parked on pumpB before B backfill is done');
});

/** The yard with one labourer sent to rig a load at the formwork stack pad5, and a forklift left with nothing to do
 *  right across the aisle on the way there, as it backed out of a stack (T44). */
function riggerBehindForklift() {
  const w = greenfield({ crew: { rebar: 0, carpenter: 0, concrete: 0, laborer: 1, facade: 0, mep: 0 }, fleet: { excavator: 0, dumpTruck: 0, pileRig: 0, pump: 0, mobileCrane: 0, forklift: 1, loader: 0, bulldozer: 0, roller: 0 } });
  const fl = w.list.find((e) => e.kind === 'forklift') as Forklift, wk = w.workers()[0];
  Object.assign(fl, { x: 4.9, z: -32.3, yaw: Math.PI, arrived: true, route: [] }); fl.snapshot();
  Object.assign(wk, { x: 9, z: -32.9, mode: 'g', steps: [], state: 'idle', taskId: 0 }); wk.snapshot();
  // (a lift nobody takes — marked as one off a truck, or it would be called off with no crane about: the rigger goes
  // to its load and waits for the hook there)
  const lift = w.tasks.add(w, { type: 'lift', prio: 0, kinds: [], x: 1.8, z: -35.9, zone: '', b: '', label: 'test', d: { from: { type: 'store', id: 'pad5' }, to: { type: 'store', id: 'pad5' }, mat: 'formwork', units: 1, unload: true } });
  w.logistics.onLiftAssigned(lift);
  const rig = w.tasks.list().find((t) => t.type === 'rig')!;
  return { w, fl, wk, rig };
}

test('a forklift with nothing to do does not stay across the yard aisle: it parks clear of it and the rigger gets to the load (T44)', () => {
  const { w, fl, wk, rig } = riggerBehindForklift();
  let t = 0;
  for (; t < 45 && rig.state !== 'executing'; t += SIM_DT) w.step();
  assert.equal(rig.state, 'executing', `the rigger is at the load within 45 s (the rigger is at ${wk.x.toFixed(1)}, ${wk.z.toFixed(1)}; the forklift at ${fl.x.toFixed(1)}, ${fl.z.toFixed(1)})`);
  assert.equal(w.stats.n('walkForce'), 0, 'without going through it');
  for (; t < 60 && !fl.arrived; t += SIM_DT) w.step();
  assert.ok(FORK_PARK.some((p) => Math.hypot(fl.x - p.x, fl.z - p.z) < 1), `parked at one of its places (${fl.x.toFixed(1)}, ${fl.z.toFixed(1)})`);
  // ... and stays there
  const at = [fl.x, fl.z];
  for (let k = 0; k < 20 * 30; k++) w.step();
  assert.deepEqual([fl.x, fl.z], at);
});

test('someone on foot held up for good by a vehicle that does not move gets past it in the end (T44)', () => {
  const { w, fl, wk, rig } = riggerBehindForklift();
  fl.update = () => { fl.setState('idle'); };   // (broken down there)
  for (let t = 0; t < 50; t += SIM_DT) {
    w.step();
    assert.ok(!w.traffic.inVehicle(wk.x, wk.z, 0), 'not through it while it may yet move');
  }
  for (let t = 0; t < 40 && rig.state !== 'executing'; t += SIM_DT) w.step();
  assert.equal(rig.state, 'executing', `at the load in the end (the rigger is at ${wk.x.toFixed(1)}, ${wk.z.toFixed(1)})`);
});

test('the mask of stopped vehicles people go round is made with the margin asked for, whatever was asked for before it in the same step', () => {
  const { w } = riggerBehindForklift();
  w.step();
  const n = (m: Uint8Array) => m.reduce((s, v) => s + v, 0);
  const wide = n(w.traffic.workerMask(w, 0.7)), narrow = n(w.traffic.workerMask(w, 0.35));
  assert.ok(narrow < wide, `${narrow} cells against ${wide}`);
  assert.equal(n(w.traffic.workerMask(w, 0.7)), wide);
});

test('the tower crane is not kept waiting for its rigger: late structure phase, 6 h (T44)', () => {
  const w = lateGame();
  const tc = w.list.find((e) => e.kind === 'towerCrane')!;
  let since = 0, worst = 0;
  for (let s = 0; s < 6 * STEPS_PER_HOUR; s++) {
    w.step();
    since = tc.wait === 'noRigger' && w.isWorkTime() && !w.isLunch() ? since + SIM_DT : 0;
    worst = Math.max(worst, since);
  }
  assert.ok(worst < 180, `longest wait for a rigger ${worst.toFixed(0)} s`);
  assert.ok(w.stats.n('lifts') >= 3, `${w.stats.n('lifts')} lifts`);
});

test('a worker walking off out of a vehicle\'s way goes round what stands between, not through it (T46)', () => {
  const { w, wk } = riggerBehindForklift();
  // (on the way in past the wheel wash; the spot clear of the truck lies beyond the wash's spray frame)
  Object.assign(wk, { x: 20.76, z: -38.43, steps: [{ k: 'g', pts: [30, -35.8] }], pi: 0 });
  (wk as unknown as { stepOffTo(w: World, x: number, z: number, keepTrip: boolean): void }).stepOffTo(w, 28.3, -38.43, true);
  const st = wk.steps[0] as { k: string; pts: number[] };
  let x = wk.x, z = wk.z;
  for (let k = 0; k < st.pts.length; k += 2) {
    assert.ok(w.nav.los(x, z, st.pts[k], st.pts[k + 1], 0), `(${x.toFixed(1)}, ${z.toFixed(1)}) to (${st.pts[k].toFixed(1)}, ${st.pts[k + 1].toFixed(1)}) is open to walk on`);
    x = st.pts[k]; z = st.pts[k + 1];
  }
  assert.deepEqual([x, z], [30, -35.8], 'and on to where the worker was going');
});
