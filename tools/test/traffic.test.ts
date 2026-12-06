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
import { SIM_DT } from '../../src/sim/config.ts';
import { DumpTruck } from '../../src/sim/agents/earthmovers.ts';
import { TrafficWatch, backfillSite, type TrafficReport } from './trafficwatch.ts';
import { zoneById } from '../../src/sim/layout.ts';
import type { World } from '../../src/sim/world.ts';
import { V_FREE, V_REV, type Vehicle } from '../../src/sim/vehicle.ts';
import { Flatbed, Forklift, Mixer } from '../../src/sim/agents/trucks.ts';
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
  test(`${s.name}: no vehicle pushes through another or through a person`, { todo: 'wide machines (excavator, bulldozer) meeting a truck head on on a site road: neither can pass nor give way (docs/TRAFFIC.md T6)' }, () => {
    const r = report(s.name);
    assert.deepEqual(r.ghosts, []);
    assert.deepEqual(r.standoffs, []);
  });
  test(`${s.name}: no person inside a vehicle`, { todo: 'people walk without looking out for vehicles (docs/TRAFFIC.md T7)' }, () => {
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
        held = w.gm; const q = why(w, m)?.queue; said = q ? `${q.label} ${q.pos}/${q.of} ${q.holders.map((h) => h.name).join(' ')}` : '';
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
    assert.ok(said.includes(z.label) && said.includes(first.name), `the card says what it queues for and who is in the bay: "${said}"`);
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
    if (third.offsite) { offT++; if (!said) { const q = why(w, third)?.queue; said = q ? `${q.label} ${q.holders.map((h) => h.name).join(' ')}` : ''; } }
    if (third.active && !third.offsite) seen = true;
    if (third.lastWait === 'queue' && third.active && Math.abs(third.speed) < 0.05) { const [cx, cz] = w.nav.cellOf(third.x, third.z); if (w.nav.road[w.nav.ci(cx, cz)]) onRoadWait++; }
    // once the second stands in the holding bay, the first is emptied and leaves: the second backs in, the third comes
    if (!freed && Math.hypot(second.x - H.x, second.z - H.z) < 1.2 && Math.abs(second.speed) < 0.05) { first.load = 0; freed = true; }
  }
  assert.ok(third && offT > 0, 'the third mixer waited off site');
  assert.ok(said.includes(z.label) && said.includes(second.name), `its card says it waits for the holding bay, and for whom: "${said}"`);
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
    // a flatbed for B's laydown area on the far side of the queue: its way runs west along R2, past the queue
    if (s === Math.round(0.3 * STEPS_PER_HOUR)) { f = new Flatbed(); f.bay = 'laydownB'; f.name = '材料車 #9'; w.add(f); f.spawnAt(w, 'NE'); }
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
  assert.ok(said.includes('場外繞行') && !!forName && said.includes(forName), `the card says what it does and for whom (${forName}): "${said}"`);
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
