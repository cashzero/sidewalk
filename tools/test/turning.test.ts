// Turning at a vehicle's own turning radius, planned on the way (docs/TRAFFIC.md, pose planning): in at the gate off
// the street and out onto it, at the junctions and corners of the site roads, the forklift squaring up to the stacks in
// the material yard, the roller onto its lanes.
//   node --experimental-strip-types --no-warnings --test tools/test/turning.test.ts
import test from 'node:test';
import assert from 'node:assert/strict';
import { newGame, run, fmt, cmd } from './kit.ts';
import { placeMachine } from '../../src/sim/scenario.ts';
import { MobileCrane } from '../../src/sim/agents/cranes.ts';
import { YARD_RECT, GATE_TILES, gatewayRect, tileCx, tileCz, zoneById } from '../../src/sim/layout.ts';
import type { World } from '../../src/sim/world.ts';
import { siteJunction, gatewayBusy, type Vehicle } from '../../src/sim/vehicle.ts';
import { CityCar } from '../../src/sim/agents/trucks.ts';
import type { Rect } from '../../src/core/math.ts';

const inside = (r: Rect, x: number, z: number, m = 0) => x >= r.x0 - m && x <= r.x1 + m && z >= r.z0 - m && z <= r.z1 + m;
/** Per vehicle: the heading it has turned through over the last 3 m driven, beyond what its turning radius allows
 *  there (a turn on the spot is all of it). */
class Sharp {
  private st = new Map<number, { x: number; z: number; yaw: number; s: number; acc: number; hist: { s: number; acc: number }[] }>();
  /** The worst excess (rad) at vehicle `v` now, its manoeuvres planned at radius `r`. */
  step(v: Vehicle, r: number): number {
    const p = this.st.get(v.id);
    if (!p) { this.st.set(v.id, { x: v.x, z: v.z, yaw: v.yaw, s: 0, acc: 0, hist: [] }); return 0; }
    const d = Math.hypot(v.x - p.x, v.z - p.z);
    p.s += d; p.acc += Math.atan2(Math.sin(v.yaw - p.yaw), Math.cos(v.yaw - p.yaw));
    p.hist.push({ s: p.s, acc: p.acc });
    while (p.hist.length > 2 && p.s - p.hist[1].s > 3) p.hist.shift();
    let worst = 0;
    for (const q of p.hist) worst = Math.max(worst, Math.abs(p.acc - q.acc) - (p.s - q.s) / r);
    p.x = v.x; p.z = v.z; p.yaw = v.yaw;
    return worst;
  }
  reset(v: Vehicle) { const p = this.st.get(v.id); if (p) p.hist = [{ s: p.s, acc: p.acc }]; }
}
const vehicles = (w: World, kinds: string[]) => w.list.filter((e) => kinds.includes(e.kind) && !e.removed) as Vehicle[];

test('gate: trucks turn in off the street and out onto it at their turning radius, one at a time, the street traffic holding back', () => {
  const w = newGame();
  const g = GATE_TILES[0], box = gatewayRect(g)!;
  const sharp = new Sharp();
  const tight: string[] = [], crowded: string[] = [], forced: string[] = [];
  const ghost = new Map<number, number>();
  const passed = new Set<string>();
  const side = new Map<number, number>();
  const r = run(w, 4, {
    until: (ww) => {
      const vs = vehicles(ww, ['dumpTruck', 'mixer', 'flatbed', 'pump']);
      let turning = 0;
      for (const v of vs) {
        const worst = sharp.step(v, v.poseR());
        const there = inside(box, v.x, v.z) || (Math.abs(v.x - 22) < 6 && v.z < -36 && v.z > box.z0);
        if (there && worst > 12 / 57.3) { tight.push(`${v.name} at (${v.x.toFixed(1)}, ${v.z.toFixed(1)}) ${(worst * 57.3).toFixed(0)}° too sharp`); sharp.reset(v); }
        if (v.held.includes(`gate:${g.i},${g.j}:turn`)) turning++;
        // (stuck nose to nose there, one let through the other at last: Vehicle.drive's ghostT)
        if (there && v.ghostT > 3.3 && !((ghost.get(v.id) ?? 0) > 0)) forced.push(`${v.name} at (${v.x.toFixed(1)}, ${v.z.toFixed(1)})`);
        ghost.set(v.id, v.ghostT);
        // (through the gate line, either way)
        const s = Math.sign(v.z - (-44));
        if (Math.abs(v.x - 22) < 6 && side.has(v.id) && side.get(v.id) !== s) passed.add(`${v.id}@${Math.floor(ww.gm)}`);
        side.set(v.id, s);
      }
      if (turning > 2) crowded.push(`${turning} vehicles turning at the gate at once`);
      return false;
    },
  });
  assert.deepEqual(r.violations, [], fmt(r));
  assert.ok(passed.size >= 20, `vehicles through the gate: ${passed.size}`);
  assert.equal(w.stats.n('gateTurnMiss'), 0, 'a turn in or out at the gate fell back to the lane points');
  assert.deepEqual(tight.slice(0, 10), [], 'a vehicle turned sharper than it steers at the gate');
  assert.deepEqual(crowded.slice(0, 3), [], 'two vehicles turned in the gateway at once');
  assert.deepEqual(forced.slice(0, 5), [], 'a vehicle forced its way through another in the gateway');
});

test('gate: a truck turning in off the far lane stays in its lane until near the gate instead of cutting across the oncoming lane', () => {
  const w = newGame();
  const g = GATE_TILES[0], gx = tileCx(g.i), zc = -54;
  // clear other street traffic and gate locks so the probe truck turns in unobstructed
  for (const e of w.list) if (e.kind === 'car') { e.x = 400; w.locks.releaseAll(e.id); }
  for (const k of [`gate:${g.i},${g.j}`, `gate:${g.i},${g.j}:turn`]) { const l = w.locks.m[k]; if (l) { l.holders = []; l.queue = []; } }
  const truck = vehicles(w, ['dumpTruck'])[0] as Vehicle & { spawnAt(w: World, port: string): void; drive(w: World, dt: number): boolean };
  truck.spawnAt(w, 'NE');
  assert.ok(truck.plan(w, { zone: 'park1' }), 'planned way in from NE');
  let crossX = NaN, prevZ = truck.z, prevX = truck.x;
  for (let i = 0; i < 20 * 80 && Number.isNaN(crossX); i++) {
    truck.drive(w, 0.05);
    if (prevZ <= zc && truck.z > zc) {
      const f = (zc - prevZ) / (truck.z - prevZ);
      crossX = prevX + (truck.x - prevX) * f;
    }
    prevX = truck.x; prevZ = truck.z;
  }
  assert.ok(!Number.isNaN(crossX), `truck crossed street centre line into the gate (ended at ${truck.x.toFixed(1)}, ${truck.z.toFixed(1)}, wait=${truck.wait})`);
  // (before tangentFirst it swung diagonally across the oncoming lane 6.9 m short of the gate axis)
  assert.ok(Math.abs(crossX - gx) <= 2.5, `crossed street centre at x=${crossX.toFixed(1)} (${(crossX - gx).toFixed(1)} m from gate axis x=${gx})`);
});

test('gate: non-crossing inbound (from west) and outbound (to east) right turns pass simultaneously without colliding (T26)', () => {
  const w = newGame();
  const g = GATE_TILES[0], key = `gate:${g.i},${g.j}:turn`;
  for (const e of w.list) if (e.kind === 'car' || (e.kind !== 'dumpTruck' && Math.abs(e.x - 22) < 12 && e.z < -20)) { e.x = 400; w.locks.releaseAll(e.id); }
  for (const k of [`gate:${g.i},${g.j}`, key]) { const l = w.locks.m[k]; if (l) { l.holders = []; l.queue = []; } }
  const vs = vehicles(w, ['dumpTruck']) as (Vehicle & { spawnAt(w: World, port: string): void; drive(w: World, dt: number): boolean })[];
  const inW = vs[0], outE = vs[1];
  inW.spawnAt(w, 'NW');
  assert.ok(inW.plan(w, { zone: 'park1' }));
  // bring inW close to the gate start so both arrive together
  for (let i = 0; i < 20 * 18 && inW.x < 4; i++) inW.drive(w, 0.05);
  Object.assign(outE, { x: 23.5, z: -26, yaw: Math.PI, speed: 0, active: true, arrived: true, rti: 31, rtj: 14, rdir: 3, zoneId: '' });
  assert.ok(outE.plan(w, { port: 'EN' }));
  let both = false, minGap = Infinity;
  for (let i = 0; i < 20 * 35; i++) {
    w.traffic.prepare(w);
    inW.drive(w, 0.05);
    outE.drive(w, 0.05);
    if (inW.held.includes(key) && outE.held.includes(key)) both = true;
    const d = Math.hypot(inW.x - outE.x, inW.z - outE.z);
    if (inW.z > -56 && inW.z < -40 && outE.z > -56 && outE.z < -40) minGap = Math.min(minGap, d);
    if (outE.offsite && inW.z > -38) break;
  }
  assert.ok(both, 'in-from-west and out-to-east right turns held gate:turn simultaneously');
  assert.ok(minGap > inW.halfW + outE.halfW + 0.1, `vehicles stayed clear of each other (min centre dist ${minGap.toFixed(2)} m)`);
});

test('gate: a truck waiting on the street to turn in is not held back by the car queued behind it, only by one ahead of it or still coming on', () => {
  const w = newGame();
  const g = GATE_TILES[0], r = gatewayRect(g)!, key = `gate:${g.i},${g.j}:turn`;
  for (const e of w.list) if (e.kind === 'car') e.x = 400;
  // (waiting at the start of its turn in, on the far side of the street, westbound; the car right behind it, standing
  // just outside the gateway: the two waited on each other until the car pushed through it)
  const truck = vehicles(w, ['dumpTruck'])[0];
  Object.assign(truck, { x: 30.6, z: -55.9, yaw: -Math.PI / 2, speed: 0 });
  const car = new CityCar();
  w.add(car);
  Object.assign(car, { x: r.x1 + 3, z: -55.9, yaw: -Math.PI / 2, speed: 0, active: true });
  assert.equal(gatewayBusy(w, key, truck), false, 'the car standing behind it, short of the gateway, holds the turn back');
  car.x = 33;
  assert.equal(gatewayBusy(w, key, truck), false, 'the car queued right behind it, in the gateway, holds the turn back');
  // (the truck behind the car instead, both standing: the truck taking the turn would hold the car back for good)
  Object.assign(truck, { x: 45.5 }); car.x = 37.8;
  assert.equal(gatewayBusy(w, key, truck), true, 'a car standing between it and the gate does not hold the turn back');
  Object.assign(truck, { x: 30.6 }); car.x = r.x1 + 3;
  // (the other way along the street, coming on)
  Object.assign(car, { x: r.x0 - 3, z: -52.1, yaw: Math.PI / 2, speed: 8 });
  assert.equal(gatewayBusy(w, key, truck), true, 'a car coming on too fast to stop short of the gateway does not');
});

test('site junctions: vehicles turn at their turning radius and through one at a time, never standing in one (T19)', () => {
  const w = newGame();
  const J: { x: number; z: number; key: string }[] = [];
  for (let i = 0; i < 64; i++) for (let j = 0; j < 64; j++) if (siteJunction(w, i, j)) J.push({ x: tileCx(i), z: tileCz(j), key: `junc:${i},${j}` });
  // (near: about a junction, its ways up to it and out of it; in: on its tile)
  const near = (x: number, z: number, m: number) => J.find((q) => Math.abs(x - q.x) < m && Math.abs(z - q.z) < m);
  const sharp = new Sharp();
  const tight: string[] = [], crowded: string[] = [], forced: string[] = [], stood: string[] = [];
  const ghost = new Map<number, number>(), still = new Map<number, number>();
  const r = run(w, 4, {
    until: (ww) => {
      for (const v of vehicles(ww, ['dumpTruck', 'mixer', 'flatbed', 'pump'])) {
        if (!v.active || v.offsite) continue;
        const worst = sharp.step(v, v.poseR());
        if (near(v.x, v.z, 9) && worst > 12 / 57.3) { tight.push(`${v.name} at (${v.x.toFixed(1)}, ${v.z.toFixed(1)}) ${(worst * 57.3).toFixed(0)}° too sharp`); sharp.reset(v); }
        if (near(v.x, v.z, 9) && v.ghostT > 3.3 && !((ghost.get(v.id) ?? 0) > 0)) forced.push(`${v.name} at (${v.x.toFixed(1)}, ${v.z.toFixed(1)})`);
        ghost.set(v.id, v.ghostT);
        // (standing on a junction's tile on its way, 20 s on end: in the way of all the others through it)
        const t = near(v.x, v.z, 2.5) && !v.arrived && Math.abs(v.speed) < 0.05 ? (still.get(v.id) ?? 0) + 1 : 0;
        if (t === 20) stood.push(`${v.name} at (${v.x.toFixed(1)}, ${v.z.toFixed(1)}) waiting ${v.wait || '-'}`);
        still.set(v.id, t);
      }
      for (const q of J) { const n = ww.locks.m[q.key]?.holders.length ?? 0; if (n > 1) crowded.push(`${n} through ${q.key} at once`); }
      return false;
    },
  });
  assert.deepEqual(r.violations, [], fmt(r));
  assert.ok(w.stats.n('juncTurn') >= 10, `turns planned at junctions: ${w.stats.n('juncTurn')}`);
  assert.equal(w.stats.n('juncTurnMiss'), 0, 'a turn at a junction fell back to the lane points');
  assert.deepEqual(tight.slice(0, 10), [], 'a vehicle turned sharper than it steers at a junction');
  assert.deepEqual(crowded.slice(0, 3), [], 'two vehicles through a junction at once');
  assert.deepEqual(forced.slice(0, 5), [], 'a vehicle forced its way through another at a junction');
  assert.deepEqual(stood.slice(0, 5), [], 'a vehicle stood in a junction');
});

test('forklift: comes to stand square in front of a stack lined up, not turned round to it on the spot; the roller turns onto its lanes', () => {
  const w = newGame();
  const sharp = new Sharp();
  const approaches: number[] = [];
  const spin = new Map<number, { ph: string; deg: number; x: number; z: number; yaw: number }>();
  const rollerTight: string[] = [];
  let rollerTurned = 0;
  // (watched every step: run() looks in once a second, and a forklift turns through a right angle in that)
  const step = w.step.bind(w);
  w.step = () => {
    step();
    for (const v of vehicles(w, ['forklift']) as (Vehicle & { phase: string })[]) {
      const p = spin.get(v.id) ?? { ph: '', deg: 0, x: v.x, z: v.z, yaw: v.yaw };
      // (what it turned on the spot coming up to a stack in the yard, from setting off for it to going in under it:
      // each step, its heading's change beyond what the distance driven allows at its turning radius)
      const d = Math.hypot(v.x - p.x, v.z - p.z), dy = Math.abs(Math.atan2(Math.sin(v.yaw - p.yaw), Math.cos(v.yaw - p.yaw)));
      if (v.phase === 'go' || v.phase === 'goDrop') p.deg = 0;
      if ((v.phase === 'toPick' || v.phase === 'toDrop') && inside(YARD_RECT, v.x, v.z, 3)) p.deg += Math.max(0, dy - d / v.poseR()) * 57.3;
      p.x = v.x; p.z = v.z; p.yaw = v.yaw;
      if ((v.phase === 'insert' || v.phase === 'insert2') && p.ph !== v.phase && inside(YARD_RECT, v.x, v.z, 3)) { approaches.push(p.deg); p.deg = 0; }
      p.ph = v.phase; spin.set(v.id, p);
    }
  };
  const r = run(w, 4, {
    until: (ww) => {
      for (const v of vehicles(ww, ['roller'])) {
        const worst = sharp.step(v, v.poseR());
        if (worst > 12 / 57.3) { rollerTight.push(`${v.name} at (${v.x.toFixed(1)}, ${v.z.toFixed(1)}) ${(worst * 57.3).toFixed(0)}° too sharp`); sharp.reset(v); }
        rollerTurned += Math.abs(v.steer) > 0.05 ? 1 : 0;
      }
      return false;
    },
  });
  assert.deepEqual(r.violations, [], fmt(r));
  assert.ok(approaches.length >= 10, `forklift picks and drops in the yard: ${approaches.length}`);
  // (lined up on the way, what it turns beyond its turning radius is only the odd degree of following its planned way;
  // one that got there the plain way turns a right angle or so on the spot)
  const square = approaches.filter((d) => d < 12).length;
  assert.ok(square >= approaches.length * 0.85, `came up square to the stack (under 12° turned on the spot): ${square} of ${approaches.length} — ${approaches.map((d) => d.toFixed(0)).join(' ')}`);
  assert.ok(rollerTurned > 0, 'the roller worked its lanes');
  assert.deepEqual(rollerTight.slice(0, 10), [], 'the roller turned sharper than it steers');
});

test('a vehicle cutting across a corner onto a road tile takes the way it is heading as its road direction (T24)', () => {
  const w = newGame();
  const truck = vehicles(w, ['dumpTruck'])[0] as Vehicle & { rti: number; rtj: number; rdir: number; drive(w: World, dt: number): boolean };
  // (on R2 heading west, last on the tile diagonally behind it — a junction rail cuts the corner; its road direction
  // still the way it came, north: a new way read the road behind it as ahead and turned round on the spot)
  const x = tileCx(29), z = tileCz(16) - 1.5;
  Object.assign(truck, { x, z, yaw: -Math.PI / 2, speed: 1, rti: 30, rtj: 15, rdir: 1, arrived: false, ci: 0, si: 0 });
  truck.route = [{ p: [x, z, x - 6, z], rev: false, vmax: 2, ev: [], len: 6 }];
  for (let k = 0; k < 3; k++) truck.drive(w, 0.05);
  assert.deepEqual([truck.rti, truck.rtj, truck.rdir], [29, 16, 2], 'road tile and direction: on (29,16) heading west');
});

test('mobile crane: backs onto stand B lined up, one crane to a stand — a second one waits off the road (T25)', () => {
  const w = newGame();
  const mc1 = placeMachine(w, new MobileCrane(), '移動式吊車 MC-1', 'mcB');
  mc1.state = 'ready'; mc1.out = 1; mc1.assignZone = 'B';
  const mc = cmd.rent(w, 'mobileCrane') as Vehicle & { assignZone: string; state: string };
  mc.assignZone = 'B';
  let ghosts = 0, onRoad = 0, gPrev = 0;
  for (let i = 0; i < 4800 * 1.5; i++) {
    w.step();
    if ((mc.ghostT ?? 0) > 3.4 && gPrev <= 0.05) ghosts++;
    gPrev = mc.ghostT ?? 0;
    // (on a road in the site — not at the map edge it came in at, off site)
    if (mc.wait === 'standTaken' && w.isRoadAt(mc.x, mc.z) && Math.abs(mc.x) < 70 && Math.abs(mc.z) < 70) onRoad++;
  }
  assert.equal(mc.wait, 'standTaken', `the second crane waits for stand B (${mc.state} ${mc.wait})`);
  assert.equal(ghosts, 0, 'it pushed through the crane on stand B');
  assert.equal(onRoad, 0, 'it waited on a site road');
  // MC-1 off-hired: the stand is free, the new crane goes onto it — backed on from past it, lined up
  w.offHire(mc1.id);
  const pose = zoneById.get('mcB')!.pose;
  let tight = 0, s = 0, acc = 0, px = mc.x, pz = mc.z, pyaw = mc.yaw; const h: { s: number; acc: number }[] = [];
  for (let i = 0; i < 4800 * 3 && !(mc.state === 'ready' && mc.zoneId === 'mcB'); i++) {
    w.step();
    const d = Math.hypot(mc.x - px, mc.z - pz); s += d; acc += Math.atan2(Math.sin(mc.yaw - pyaw), Math.cos(mc.yaw - pyaw));
    h.push({ s, acc }); while (h.length > 2 && s - h[1].s > 3) h.shift();
    let worst = 0; for (const q of h) worst = Math.max(worst, Math.abs(acc - q.acc) - (s - q.s) / mc.poseR());
    if (worst > 12 / 57.3 && d > 0 && Math.hypot(mc.x - pose.x, mc.z - pose.z) < 25) { tight++; h.splice(0, h.length, { s, acc }); }
    px = mc.x; pz = mc.z; pyaw = mc.yaw;
  }
  assert.equal(mc.zoneId, 'mcB', `on stand B (${mc.state} ${mc.wait})`);
  assert.ok(Math.hypot(mc.x - pose.x, mc.z - pose.z) < 0.3 && Math.abs(Math.atan2(Math.sin(mc.yaw - pose.yaw), Math.cos(mc.yaw - pose.yaw))) < 5 / 57.3,
    `lined up on stand B: (${mc.x.toFixed(2)}, ${mc.z.toFixed(2)}, ${(mc.yaw * 57.3).toFixed(0)}°)`);
  assert.equal(tight, 0, 'it turned sharper than it steers on its way onto stand B');
});

test('area-zone exits merge onto site roads at the vehicle turning radius (T21)', () => {
  const w = newGame();
  const dt = vehicles(w, ['dumpTruck'])[0];
  for (const [zone, port] of [['pitA', 'WN'], ['pitC', 'EN'], ['plotD', 'WN'], ['stockpile', 'WN']] as const) {
    const before = w.stats.n('exitTurn');
    dt.placeInZone(zone);
    assert.ok(dt.plan(w, { port }), `${zone} -> ${port} planned`);
    assert.ok(w.stats.n('exitTurn') > before, `${zone} -> ${port} planned an exit turn onto the site road`);
  }
});
