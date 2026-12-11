// Soil on site: the stockpile, the backfill it feeds, and how the soil itself decides where machines can drive.
//   - the loader can always get at the stockpile, whatever shape the bulldozer and earlier scooping left it in
//     (recorded from a real run), from ground it can actually drive to, its tail never over the road or the fence;
//   - with nothing it can scoop it waits, saying why (noSoil), while soil is bought in, instead of dropping the
//     backfill task and taking it again every step (kit.run also flags any such task churn);
//   - no straight-line fallback through soil it cannot drive over, no machine pushing through another at the pile,
//     never a trip with an empty bucket (held up short of the face, it scoops again; a parked bulldozer moves off);
//   - the loader is lined up on the way (docs/EARTHWORK.md, pose planning): square to the face as it crowds in, square
//     to the truck's bed or the pit edge as it tips, never turning while it stands still nor tighter than it can steer;
//   - random sequences of tipping, pushing up and scooping (the same terrain operations the machines use) keep the
//     way in and the loader's bay open and every scoop stand reachable;
//   - save / load while waiting for soil and while scooping continues bit-identically.
//   node --experimental-strip-types --no-warnings --test tools/test/backfill.test.ts
import test from 'node:test';
import assert from 'node:assert/strict';
import { greenfield, run, fmt, completeWP, roundTrip, STEPS_PER_HOUR } from './kit.ts';
import { TW } from '../../src/sim/terrain.ts';
import { LOT, LOADER_BUCKET, TRUCK_SOIL_CAP } from '../../src/sim/config.ts';
import { spoilStrip, PIT_RING } from '../../src/sim/earthworks.ts';
import { LOADER_WAIT, SCOOP_MIN_H, CROWD_IN, REPOSE, PILE_BASE, PILE_MID, RAMP_TOP, BENCH_END, PUSH_HALF, STOCK_FACE, pileEnvelope } from '../../src/sim/earthworks.ts';
import { zoneById, ZONES, PLOT_D_ROUGH, BUILDINGS } from '../../src/sim/layout.ts';
import { Loader } from '../../src/sim/agents/earthmovers.ts';
import { angleDiff } from '../../src/core/math.ts';
import type { World } from '../../src/sim/world.ts';
import type { Task } from '../../src/sim/tasks.ts';
import { onRoad, type Vehicle } from '../../src/sim/vehicle.ts';

/**
 * The stockpile as the bulldozer's spreading and the loader's scooping had left it on day 4 of the empty-lot run
 * (`greenfield()`, seed 7, 97 game hours), when the loader found no place to scoop from and tower A's margin
 * backfill stalled for the rest of the run: ground heights in cm, rows z = 15..43, columns x = 53..63.
 */
const PILE_DAY4 =
  '1,1,1,1,1,0,-1,-1,-1,-2,-2/1,1,1,1,0,0,-1,-1,-1,-1,-1/1,1,1,1,0,0,0,-1,0,-1,-1/0,1,1,1,0,0,0,0,0,0,0/' +
  '1,0,0,0,0,0,0,0,0,0,0/1,1,0,0,1,1,1,0,1,1,0/0,0,0,0,0,1,1,1,1,1,0/0,1,1,0,0,1,1,1,1,1,0/1,1,1,0,0,1,1,1,1,1,1/' +
  '1,1,1,1,1,1,1,2,1,1,1/0,1,1,1,1,0,9,1,2,1,1/0,0,1,1,1,1,0,8,1,2,1/0,0,0,5,0,0,10,7,42,2,1/' +
  '0,0,1,1,11,23,10,9,34,28,1/0,12,4,7,2,3,27,11,24,13,13/0,25,25,8,1,1,8,14,6,6,16/0,60,10,15,2,4,39,29,15,9,62/' +
  '0,26,5,4,18,58,48,28,31,27,46/0,70,15,19,73,113,103,83,81,57,83/0,45,29,60,115,168,158,125,150,135,80/' +
  '-1,60,57,112,167,222,213,163,178,123,68/0,39,94,149,204,259,261,206,151,96,41/' +
  '0,11,66,121,176,231,232,177,122,67,12/-1,-1,29,84,139,192,190,135,80,25,0/0,0,-1,37,92,137,139,92,37,-1,0/' +
  '0,0,-1,-1,38,82,84,46,-1,0,0/0,0,0,-1,-1,-1,-2,-2,-1,-1,-1/0,0,0,-1,-1,-1,-1,-2,-1,-1,-1/' +
  '0,0,-1,-1,-1,-1,-1,-1,-1,-2,-2/';

/**
 * The empty lot with only the soil machines on it: the loader, the bulldozer and the dump trucks (buying soil in,
 * taking it off site), no crews and no other machines. Nothing else goes on, so a test here fails only on the
 * earthwork itself: no pours (mixers, the pump), piling, digging of the other pits or people about to get in the
 * way. How the soil machines get on with the rest of the site's traffic is docs/TRAFFIC.md's business (the
 * empty-lot run in lifecycle.test.ts has them all together).
 */
function soilSite(): World {
  return greenfield({
    crew: { rebar: 0, carpenter: 0, concrete: 0, laborer: 0, facade: 0, mep: 0 },
    fleet: { excavator: 0, roller: 0, pileRig: 0, pump: 0, mobileCrane: 0, forklift: 0 },
  });
}
/** The soil machines' site (soilSite) with tower A's foundation finished, so its 0.6 m margin backfill is the job
 *  at hand. */
function aBackfillReady(): World {
  const w = soilSite();
  const pit = w.earth.pits.A;
  pit.predig(w, 1); pit.done = true;
  const doneDeps = (id: number) => { for (const d of w.wps[id].deps) if (w.wps[d].state !== 'done') { doneDeps(d); completeWP(w, w.wps[d], 1, 3000); } };
  doneDeps(w.findWP('A', 'backfill')!.id);
  return w;
}
/** Set the ground over the stockpile area, x = 53..63, z = 15..43 (lot vertices), to `f(x, z)` metres. */
function shapePile(w: World, f: (x: number, z: number) => number) {
  for (let z = 15; z <= 43; z++) for (let x = 53; x <= 63; x++) w.terrain.h[(z - LOT.z0) * TW + (x - LOT.x0)] = f(x, z);
  w.terrain.markDirty(53 - LOT.x0 - 1, 15 - LOT.z0 - 1, 63 - LOT.x0 + 1, 43 - LOT.z0 + 1);
}
const day4 = PILE_DAY4.split('/').filter(Boolean).map((r) => r.split(',').map((v) => Number(v) / 100));
const recordedPile = (x: number, z: number) => day4[z - 15][x - 53];

/**
 * Watch the soil machines while a test runs:
 *   straight — the loader set off on a straight line because no path existed (its route planning falls back to one:
 *              that drives through soil it cannot cross, or through whatever else stands in the way);
 *   ghosts   — anyone through anyone at the stockpile, or off the road (neither of them on one) the loader
 *              through another vehicle or one through it, after being blocked too long (Vehicle.drive's last
 *              resort, counted as the 'deadlock' stat): they got in each other's way at the pile, the pit edge or a
 *              bay. Held up on a road, or merging onto one, is the traffic rules' business (docs/TRAFFIC.md).
 */
function watchSoilMachines(w: World) {
  const straight: string[] = [], ghosts: string[] = [], empty: string[] = [], askew: string[] = [], spun: string[] = [];
  type Hooks = {
    pathTo: (w: World, fx: number, fz: number, x: number, z: number, ...a: unknown[]) => unknown; toTip: (w: World, ...a: unknown[]) => void; toTruck: (w: World, ...a: unknown[]) => void;
    update: (w: World, dt: number) => void;
  };
  const proto = Loader.prototype as unknown as Hooks;
  const { pathTo, toTip, toTruck, update } = proto;
  proto.pathTo = function (this: Loader, ww: World, fx: number, fz: number, x: number, z: number, ...a: unknown[]) {
    const r = pathTo.call(this, ww, fx, fz, x, z, ...a);
    if (!r) straight.push(`${this.name} (${fx.toFixed(1)},${fz.toFixed(1)}) → (${x.toFixed(1)},${z.toFixed(1)})`);
    return r;
  };
  // lined up on the way: square to the face when it starts crowding in, to the bed's middle or where it tips over the
  // pit edge when it starts to tip (within 5°); turning only as it moves, no tighter than it steers (3.9 m)
  proto.update = function (this: Loader, ww: World, dt: number) {
    const x0 = this.x, z0 = this.z, y0 = this.yaw, ph = this.phase;
    update.call(this, ww, dt);
    const moved = Math.hypot(this.x - x0, this.z - z0), turned = Math.abs(angleDiff(y0, this.yaw));
    if (turned > (moved / 3.9) * 1.05 + 1e-6) spun.push(`${this.name} turned ${(turned * 57.3).toFixed(2)}° over ${moved.toFixed(3)} m (${ph}) at (${this.x.toFixed(1)},${this.z.toFixed(1)})`);
    let want: number | null = null;
    if (ph === 'toPile' && this.phase === 'crowd' && this.tgt) want = Math.atan2(this.tgt.tx - this.tgt.x, this.tgt.tz - this.tgt.z);
    if (ph === 'toDump' && this.phase === 'dump') {
      const truck = this.truckId ? ww.ent(this.truckId) : undefined;
      if (truck && ww.tasks.get(this.taskId)?.type === 'loadOut') want = Math.atan2(truck.x - Math.sin(truck.yaw) * 1.6 - this.x, truck.z - Math.cos(truck.yaw) * 1.6 - this.z);
      else if (this.bf) want = Math.atan2(this.bf.dx - this.x, this.bf.dz - this.z);
    }
    if (want !== null && Math.abs(angleDiff(this.yaw, want)) > 5 / 57.3) askew.push(`${this.name} ${(Math.abs(angleDiff(this.yaw, want)) * 57.3).toFixed(0)}° off as it ${this.phase === 'crowd' ? 'crowds in' : 'tips'} at (${this.x.toFixed(1)},${this.z.toFixed(1)})`);
  };
  // off to tip (into the pit, onto a truck) with next to nothing in the bucket: a trip that carries nothing
  for (const k of ['toTip', 'toTruck'] as const) {
    const f = proto[k];
    proto[k] = function (this: Loader, ww: World, ...a: unknown[]) {
      if (this.fill < 0.3) empty.push(`${this.name} off to tip with the bucket ${(this.fill * 100).toFixed(0)}% full at (${this.x.toFixed(1)},${this.z.toFixed(1)})`);
      return f.call(this, ww, ...a);
    };
  }
  const plans: [Vehicle, Vehicle['plan']][] = [];
  for (const e of w.list) {
    if (e.kind !== 'loader') continue;
    const v = e as Vehicle, plan = v.plan;
    plans.push([v, plan]);
    v.plan = function (this: Vehicle, ww: World, dest: Parameters<Vehicle['plan']>[1]) {
      const ok = plan.call(this, ww, dest);
      const tg = 'target' in dest ? dest.target : undefined;
      if (!ok && tg) straight.push(`${this.name} (${this.x.toFixed(1)},${this.z.toFixed(1)}) → stand (${tg.x.toFixed(1)},${tg.z.toFixed(1)})`);
      return ok;
    };
  }
  const stats = w.stats as unknown as { count: (k: string, n?: number) => void };
  const count = stats.count;
  stats.count = function (this: unknown, k: string, n?: number) {
    if (k === 'deadlock') {
      for (const e of w.list) {
        const v = e as Vehicle;
        // off the road only: at the pile, the pit edge, the bays; nose to tail on a road is the traffic rules'
        // business (docs/TRAFFIC.md baseline)
        if (v.ghostT !== 3.5 || v.blockT !== 0) continue;
        const b = w.ent(v.blocker) as Vehicle | undefined;
        // the soil chain: the loader on either side, or anyone at the stockpile (the pits' own digging traffic is
        // the haul's business: tools/test/haulprobe.ts)
        const atPile = v.x > 52 && v.x < 64 && v.z > 8 && v.z < 44;
        const offRoad = !onRoad(v) && !(b?.route && onRoad(b));
        if (atPile || (offRoad && (v.kind === 'loader' || b?.kind === 'loader'))) ghosts.push(`${v.name} through ${b?.name ?? '?'} at (${v.x.toFixed(1)},${v.z.toFixed(1)})`);
      }
    }
    return count.call(this, k, n);
  };
  return {
    straight, ghosts, empty, askew, spun,
    restore() { Object.assign(proto, { pathTo, toTip, toTruck, update }); for (const [v] of plans) delete (v as Partial<Vehicle>).plan; stats.count = count; },
  };
}

interface BackfillRun {
  done: boolean; hours: number; bfTasksDone: number; waitedNoSoil: boolean; report: string; violations: string[]; straight: string[]; ghosts: string[]; empty: string[];
  askew: string[]; spun: string[];
}
/** Run until tower A's backfill is done (or `maxH` game hours), counting backfill tasks finished and whether the
 *  loader was seen holding a backfill task while waiting for soil it can scoop. */
function fillA(w: World, maxH: number): BackfillRun {
  const tb = w.tasks as unknown as { complete: (w: World, t: Task) => void };
  const oc = tb.complete;
  let bfTasksDone = 0, waitedNoSoil = false;
  tb.complete = function (this: unknown, ww: World, t: Task) { if (t.type === 'backfill') bfTasksDone++; return oc.call(this, ww, t); };
  const watch = watchSoilMachines(w);
  const loader = w.list.find((e) => e.kind === 'loader') as Loader;
  const viol: string[] = [];
  let report = '', h = 0;
  try {
    for (; h < maxH && w.findWP('A', 'backfill')!.state !== 'done'; h += 0.25) {
      const r = run(w, 0.25);
      viol.push(...r.violations); report = fmt(r) || report;
      const t = loader.taskId ? w.tasks.get(loader.taskId) : undefined;
      if (t?.type === 'backfill' && loader.wait === 'noSoil') waitedNoSoil = true;
    }
  } finally { tb.complete = oc; watch.restore(); }
  return {
    done: w.findWP('A', 'backfill')!.state === 'done', hours: h, bfTasksDone, waitedNoSoil, report, violations: [...new Set(viol)],
    straight: [...new Set(watch.straight)], ghosts: [...new Set(watch.ghosts)], empty: watch.empty, askew: watch.askew, spun: watch.spun,
  };
}
/** The machines got to every place they set off for, and none pushed through another at the pile. */
function assertClean(r: BackfillRun) {
  assert.deepEqual(r.violations, [], r.report);
  assert.deepEqual(r.straight, [], 'loader routes that fell back to a straight line (no drivable path)');
  assert.deepEqual(r.ghosts, [], 'loader / dump trucks pushing through another vehicle');
  assert.deepEqual(r.empty.slice(0, 5), [], `loader setting off to tip with an empty bucket (${r.empty.length} times)`);
  assert.deepEqual(r.askew.slice(0, 5), [], `loader not lined up where it works (${r.askew.length} times)`);
  assert.deepEqual(r.spun.slice(0, 5), [], `loader turning on the spot or tighter than it steers (${r.spun.length} steps)`);
}

test('stockpile left by the bulldozer on day 4 of the empty-lot run: the loader still finds a face to scoop', () => {
  const w = aBackfillReady();
  shapePile(w, recordedPile);
  run(w, 0.02);
  const stock = w.earth.stockVolume(w);
  assert.ok(stock > 80, `recorded pile holds ${stock.toFixed(0)} m³`);
  assert.ok(w.earth.scoopPoint(w), 'a stand from which the loader can scoop the recorded pile');
  const r = fillA(w, 30);
  assertClean(r);
  assert.ok(r.done, `A's margin backfill finished within 30 h (deficit left ${w.earth.backfillDeficit(w, 'A').toFixed(1)} m³)`);
  // one backfill task carries the loader from load to load: not taken and dropped again every step
  assert.ok(r.bfTasksDone <= 3, `backfill tasks finished: ${r.bfTasksDone}`);
});

test('a pile spread thin (0.28 m all over) is still scooped: no fixed minimum heap height', () => {
  const w = aBackfillReady();
  shapePile(w, () => 0.28);
  run(w, 0.02);
  assert.ok(w.earth.scoopPoint(w), `a stand from which the loader can scoop a ${w.earth.stockVolume(w).toFixed(0)} m³ layer`);
  const r = fillA(w, 30);
  assertClean(r);
  assert.ok(r.done, `A's margin backfill finished within 30 h (deficit left ${w.earth.backfillDeficit(w, 'A').toFixed(1)} m³)`);
  assert.ok(r.bfTasksDone <= 3, `backfill tasks finished: ${r.bfTasksDone}`);
});

test('the face taken as the loader comes back from the pit edge: it queues for it in its bay, not from across the site, and takes it once it is free', () => {
  // (2026-12-11: booked from the pit edge with a truck tipping at the face, it drove back queued at the head of the
  // face's queue; the truck done, the face stood free with nobody at it while everyone queued behind it waited on it)
  const w = aBackfillReady();
  const ld = w.list.find((e) => e.kind === 'loader') as Loader;
  for (let s = 0; s < 3 * STEPS_PER_HOUR && ld.phase !== 'dump'; s++) w.step();
  assert.equal(ld.phase, 'dump', 'the loader never tipped a bucket over the pit edge within 3 hours');
  // a truck (nothing on site: only its hold on the face) tipping at the face from now on, until the loader waits in its bay
  const TRUCK = 999999;
  assert.ok(w.locks.acquire(STOCK_FACE, TRUCK), 'the face is held by someone else as the loader tips over the pit edge');
  const away: string[] = [];
  let freed = -1, took = -1;
  for (let i = 0; i < 0.5 * STEPS_PER_HOUR && took < 0; i++) {
    w.step();
    const queued = w.locks.queuePos(STOCK_FACE, ld.id) >= 0;
    if (queued && ld.x < 52 && away.length < 3) away.push(`(${ld.x.toFixed(1)}, ${ld.z.toFixed(1)}) ${ld.phase}`);
    if (freed < 0 && queued && ld.wait === 'standTaken' && ld.arrived) { w.locks.release(STOCK_FACE, TRUCK); freed = i; }
    if (freed >= 0 && ld.held.includes(STOCK_FACE)) took = i;
  }
  assert.deepEqual(away, [], 'queued for the face while away from the stockpile');
  assert.ok(freed >= 0, 'the loader never waited in its bay for the face');
  assert.ok(took >= 0 && took - freed < 20 * 5, `the face free, the loader took it ${took < 0 ? 'never' : ((took - freed) / 20).toFixed(1) + ' s later'}`);
});

test('a film too thin to scoop: the loader waits for soil with a reason, soil is bought in, the backfill finishes', () => {
  const w = aBackfillReady();
  shapePile(w, (x, z) => (x >= 54 && x <= 62 && z >= 23 && z <= 42 ? 0.06 : 0));
  run(w, 0.02);
  assert.ok(w.earth.stockVolume(w) > 4, `film holds ${w.earth.stockVolume(w).toFixed(0)} m³ on paper`);
  assert.equal(w.earth.scoopPoint(w), null, 'nothing a bucket can pick up');
  const r = fillA(w, 40);
  assertClean(r);
  assert.ok(w.stats.n('loadsIn') >= 1, `loads bought in: ${w.stats.n('loadsIn')}`);
  assert.ok(r.done, `A's margin backfill finished within 40 h (deficit left ${w.earth.backfillDeficit(w, 'A').toFixed(1)} m³)`);
  assert.ok(r.bfTasksDone <= 3, `backfill tasks finished: ${r.bfTasksDone} (dropped and retaken instead of waiting)`);
});

test('the bulldozer parked on the pile where the loader has to work: it moves out of the way, no empty trips', () => {
  // the south half of the pile already taken; the dozer parked where it used to wait after spreading, on what is
  // left, right where the loader must crowd in next (on day 2.5 of the empty-lot run the loader was held up short of
  // the face by it, curled an empty bucket and drove it to the pit and back for days)
  const w = aBackfillReady();
  const ramp = (d: number) => Math.min(2.2, 0.2 + d * 0.7);
  shapePile(w, (x, z) => (x >= 54 && x <= 62 && z >= 27 && z <= 42 ? ramp(Math.min(z - 27, 42 - z, x - 54, 62 - x)) : 0));
  const dozer = w.list.find((e) => e.kind === 'bulldozer') as Vehicle;
  assert.ok(dozer, 'a bulldozer on site');
  Object.assign(dozer, { x: 60.5, z: 32, px: 60.5, pz: 32, yaw: Math.PI / 2, route: [], arrived: true, speed: 0, zoneId: 'stockpile' });
  run(w, 0.02);
  const r = fillA(w, 30);
  assertClean(r);
  assert.ok(r.done, `A's margin backfill finished within 30 h (deficit left ${w.earth.backfillDeficit(w, 'A').toFixed(1)} m³)`);
});

test('nothing to scoop and nothing coming: the loader holds the backfill and says it is waiting for soil', () => {
  const w = aBackfillReady();
  shapePile(w, (x, z) => (x >= 54 && x <= 62 && z >= 23 && z <= 42 ? 0.06 : 0));
  // soil is bought in by dump truck: with none on site the purchase cannot arrive, so the wait is visible
  for (const e of w.list) if (e.kind === 'dumpTruck') w.offHire(e.id);
  run(w, 0.02);
  const r = fillA(w, 6);
  assertClean(r);
  assert.ok(r.waitedNoSoil, 'the loader held the backfill task waiting for soil (wait = noSoil)');
  assert.ok(r.bfTasksDone <= 1, `backfill tasks finished: ${r.bfTasksDone}`);
  assert.equal(w.findWP('A', 'backfill')!.block, 'noSoil', 'the backfill package says why it is not moving');
});

// ---------------------------------------------------------------- the pile and where machines can drive
/** Small deterministic PRNG (mulberry32) for the stockpile sequences: the test does not depend on Math.random. */
const prng = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
type PileOp = 'tip' | 'push' | 'scoop' | 'lump';
/** A truckload tipped behind a truck backed up to the dump stand (DumpTruck.tipStep). False with no stand. */
function tipLoad(w: World): boolean {
  const st = w.earth.dumpStand(w);
  if (!st) return false;
  for (let k = 0; k < 4; k++) w.terrain.deposit(st.x, st.z + 5.3, TRUCK_SOIL_CAP / 4, 2.4, REPOSE, w.earth.stockRect);
  w.nav.syncTerrain();
  return true;
}
/**
 * A bulldozer push-up session (Bulldozer.pushWork) with the terrain operations it uses: pass after pass while there
 * is tipped soil to push and the last pass got some up, from south of the soil up its lane, over to the middle up the
 * ramp and along the bench, the blade's edge kept on the pile's shape (riding over the soil once full), cutting what
 * stands above the shape and laying it where the pile is short of it, the soil slumping to its angle of repose. The
 * blade of the real machine follows the ground as the machine rides it; here it is wherever it should be.
 */
function pushSession(w: World): number {
  const ea = w.earth, T = w.terrain;
  let n = 0;
  for (; n < 12; n++) {
    const p = ea.pushPlan(w);
    if (!p) break;
    const most = Math.min(4, Math.max(0.5, p.room)), way = [p.x, p.z + 3, p.x, PILE_BASE.z0, PILE_MID, RAMP_TOP + 1.5, PILE_MID, BENCH_END];
    let load = 0, carry = false, bx = 0, bz = 0, yaw = 0;
    walk: for (let k = 0; k + 3 < way.length; k += 2) {
      const ax = way[k], az = way[k + 1], len = Math.hypot(way[k + 2] - ax, way[k + 3] - az);
      yaw = Math.atan2(way[k + 2] - ax, way[k + 3] - az);
      const fx = Math.sin(yaw), fz = Math.cos(yaw);
      for (let d = 0; d <= len; d += 0.1) {
        bx = ax + fx * d; bz = az + fz * d;
        const full = load >= most - 0.05, edge = full ? Math.max(pileEnvelope(bx, bz), T.heightAt(bx, bz)) : pileEnvelope(bx, bz);
        load = T.blade(bx + fx * 0.25, bz + fz * 0.25, yaw, PUSH_HALF, 0.35, edge, load, most, 0.15, 0, pileEnvelope);
        T.relax(bx, bz, 4.5, REPOSE, 1, ea.stockRect);
        if (load >= Math.min(1, most * 0.5)) carry = true;
        if ((carry || bz > PILE_BASE.z0 + 1) && load < 0.05 && ea.benchOver(w, bz) < 0.3) break walk;
      }
    }
    if (load > 0.05) load = ea.spillOver(w, bx, bz, load, load);
    if (load > 0.05) T.deposit(bx + Math.sin(yaw) * 0.8, bz + Math.cos(yaw) * 0.8, load, 1.6, REPOSE, ea.stockRect);
    const next = ea.pushPlan(w);
    if (!next || next.total > p.total - 0.3) { n++; break; }
  }
  w.nav.syncTerrain();
  return n;
}
/** Soil above the pile's shape (pileEnvelope) beyond the ramp (on the bench, its sides and the north end), and at the
 *  stockpile area's edge (the limit it is held at: fence, R3 kerb, never meant to be reached), in metres. */
function outOfShape(w: World): { bench: number; edge: number; at: string } {
  const r = w.earth.stockRect, h = (x: number, z: number) => w.terrain.h[(z - LOT.z0) * TW + (x - LOT.x0)];
  let bench = 0, edge = 0, at = '';
  for (let z = Math.ceil(r.z0); z <= Math.floor(r.z1); z++) for (let x = Math.ceil(r.x0); x <= Math.floor(r.x1); x++) {
    if (z > RAMP_TOP + 1) { const d = h(x, z) - pileEnvelope(x, z); if (d > bench) { bench = d; at = `(${x}, ${z})`; } }
    if (x === Math.ceil(r.x0) || x === Math.floor(r.x1) || z === Math.floor(r.z1)) edge = Math.max(edge, h(x, z));
  }
  return { bench, edge, at };
}
/**
 * One thing done to the pile, with the terrain operations the machines themselves use: a truckload tipped behind a
 * truck backed up to the dump stand (tipLoad), a bulldozer push-up session (pushSession), a loader bucket from the
 * scoop point (Loader 'crowd'), or a lump dropped at random on the back half.
 */
function pileOp(w: World, op: PileOp, rnd: () => number) {
  const ea = w.earth, T = w.terrain, r = ea.stockRect;
  switch (op) {
    case 'tip': if (ea.stockVolume(w) < 0.8 * ea.stockCap) tipLoad(w); break;
    case 'push': pushSession(w); break;
    case 'scoop': {
      // the bucket edge goes in from the toe to CROWD_IN past it, filling as it goes, the rest on the curl
      const s = ea.scoopPoint(w);
      if (!s) break;
      const d = Math.hypot(s.tx - s.x, s.tz - s.z), ux = (s.tx - s.x) / d, uz = (s.tz - s.z) / d;
      let got = 0;
      for (let k = 0; k <= 4; k++) { const e = (k / 4) * CROWD_IN; got += ea.cutFace(w, s.tx + ux * e, s.tz + uz * e, ux, uz, (LOADER_BUCKET - got) / (5 - k)); }
      break;
    }
    case 'lump': T.deposit(PILE_BASE.x0 + 1 + rnd() * (PILE_BASE.x1 - PILE_BASE.x0 - 2), 30 + rnd() * (PILE_BASE.z1 - 31), 2 + rnd() * 8, 1.5, 0.8, r); break;
  }
  w.nav.syncTerrain();
}
/** Pits in the stockpile area: ground points lower than all four neighbours by more than the angle of repose, a pit
 *  wall loose spoil cannot hold (a bucket digging down into the top of the pile leaves these; one working the face
 *  at its toe lets the face slump into the cut instead). A shallower groove (a cut between two heaps, down to the
 *  level ground) is no pit. */
function hollows(w: World): string[] {
  const out: string[] = [], h = (x: number, z: number) => w.terrain.h[(z - LOT.z0) * TW + (x - LOT.x0)];
  for (let z = 16; z <= 42; z++) for (let x = 54; x <= 62; x++) {
    const c = h(x, z);
    if (Math.min(h(x + 1, z), h(x - 1, z), h(x, z + 1), h(x, z - 1)) - c > REPOSE) out.push(`(${x}, ${z})`);
  }
  return out;
}
/** Soil a bucket could still pick up (above SCOOP_MIN_H) over the stockpile area, m³. */
function scoopable(w: World): number {
  const r = w.earth.stockRect; let v = 0;
  for (let z = Math.ceil(r.z0); z <= Math.floor(r.z1); z++) for (let x = Math.ceil(r.x0); x <= Math.floor(r.x1); x++) v += Math.max(0, w.terrain.h[(z - LOT.z0) * TW + (x - LOT.x0)] - SCOOP_MIN_H);
  return v;
}
const PILE_OPS: PileOp[] = ['tip', 'tip', 'tip', 'push', 'scoop', 'scoop', 'lump'];

test('random tipping, pushing up and scooping: the way in and the bay stay open, every scoop stand can be driven to', () => {
  const w = soilSite();
  const ea = w.earth, pose = zoneById.get('stockpile')!.pose;
  const bad: string[] = [];
  let states = 0, withStand = 0;
  for (const seed of [1, 2, 3, 4, 5, 6]) {
    const rnd = prng(seed);
    shapePile(w, () => 0); w.nav.syncTerrain();
    for (let k = 0; k < 250; k++) {
      const op = PILE_OPS[Math.floor(rnd() * PILE_OPS.length)];
      const holesBefore = new Set(hollows(w));
      pileOp(w, op, rnd);
      states++;
      const at = `seed ${seed} step ${k} (${op}, ${ea.stockVolume(w).toFixed(0)} m³)`;
      if (!w.nav.passable(LOADER_WAIT.x, LOADER_WAIT.z, 1)) bad.push(`${at}: the loader's bay is not drivable`);
      if (!w.nav.passable(pose.x, pose.z, 1)) bad.push(`${at}: the way in is not drivable`);
      const s = ea.scoopPoint(w);
      if (s) {
        withStand++;
        if (!w.nav.find(LOADER_WAIT.x, LOADER_WAIT.z, s.x, s.z, 1)) bad.push(`${at}: no path from the bay to the stand (${s.x}, ${s.z})`);
        if (!w.nav.find(pose.x, pose.z, s.x, s.z, 1)) bad.push(`${at}: no path from the way in to the stand (${s.x}, ${s.z})`);
        if (w.terrain.heightAt(s.x, s.z) >= 0.5) bad.push(`${at}: the stand (${s.x}, ${s.z}) is up on the pile`);
        {
          // soil where the bucket goes in: from the toe to CROWD_IN past it
          const d = Math.hypot(s.tx - s.x, s.tz - s.z);
          let top = 0;
          for (let e = 0.25; e <= CROWD_IN + 0.6; e += 0.25) top = Math.max(top, w.terrain.heightAt(s.tx + ((s.tx - s.x) / d) * e, s.tz + ((s.tz - s.z) / d) * e));
          if (top <= SCOOP_MIN_H) bad.push(`${at}: no face where the bucket goes in at (${s.tx}, ${s.tz})`);
        }
      } else if (scoopable(w) > 15) bad.push(`${at}: ${scoopable(w).toFixed(0)} m³ a bucket could pick up, but no scoop point`);
      // (heaps tipped side by side leave low ground between them: only what a bucket leaves counts)
      const dug = op === 'scoop' ? hollows(w).filter((p) => !holesBefore.has(p)) : [];
      if (dug.length) bad.push(`${at}: the bucket dug pits into the pile at ${dug.slice(0, 3).join(' ')}`);
    }
  }
  assert.deepEqual(bad.slice(0, 8), [], `${bad.length} bad states of ${states}`);
  assert.ok(withStand > states / 2, `a scoop stand in ${withStand} of ${states} states`);
});

// Trucks back up to the toe of the pile and tip there; the bulldozer pushes the tipped soil up the ramp onto the
// bench (docs/EARTHWORK.md §2), so the toe goes back and the next truck has its stand again, until the pile is full:
// tipped and pushed up, a load at a time, it fills its whole shape, and none of it goes past that shape to the
// stockpile area's edge (no wall holds it there).
test('dump stand: loads pushed up the pile keep a stand clear of it until the pile is full, the pile inside its shape', () => {
  const w = soilSite();
  const ea = w.earth, bad: string[] = [], filled: string[] = [];
  for (const seed of [1, 2, 3]) {
    const rnd = prng(seed);
    shapePile(w, () => 0); w.nav.syncTerrain();
    let loads = 0, vol = 0;
    for (let k = 0; k < 120; k++) {
      // a truckload whenever the pile takes one (Earthworks.stockFull, as the pit's trucks decide); the bulldozer
      // when it is due (Earthworks.pushDue); a bucket now and then
      if (ea.pushDue(w)) pushSession(w);
      else if (rnd() < 0.1) pileOp(w, 'scoop', rnd);
      else if (!ea.stockFull(w) && tipLoad(w)) loads++;
      else if (ea.stockVolume(w) > ea.stockCap) break;
      vol = ea.stockVolume(w);
      const st = ea.dumpStand(w), at = `seed ${seed} step ${k} (${vol.toFixed(0)} m³)`;
      const o = outOfShape(w);
      if (o.edge > 0.3) bad.push(`${at}: ${o.edge.toFixed(2)} m of soil at the edge of the stockpile area`);
      if (o.bench > 0.3) bad.push(`${at}: ${o.bench.toFixed(2)} m above the pile's shape at ${o.at}`);
      if (!st) {
        if (!ea.pushDue(w)) { if (vol < 0.9 * ea.stockCap) bad.push(`${at}: no dump stand, nothing for the bulldozer to push`); break; }
        continue;
      }
      let top = 0;
      for (let x = st.x - 1.2; x <= st.x + 1.21; x += 0.6) for (let z = st.z - 4.2; z <= st.z + 4.21; z += 0.6) top = Math.max(top, w.terrain.heightAt(x, z));
      if (top >= 0.5) bad.push(`${at}: a truck at the dump stand (${st.x}, ${st.z.toFixed(1)}) stands on ${top.toFixed(2)} m of pile`);
    }
    filled.push(`seed ${seed}: ${loads} loads, ${vol.toFixed(0)} m³`);
    if (vol < 0.9 * ea.stockCap) bad.push(`seed ${seed}: the pile stopped at ${vol.toFixed(0)} m³ of ${ea.stockCap}`);
  }
  assert.deepEqual(bad.slice(0, 6), [], `${bad.length} bad states (${filled.join('; ')})`);
});

/**
 * The bulldozer itself, on the pile pushed up as far north as z = 34 with two truckloads tipped at its foot: it
 * pushes them up (soil seen on its blade), leaving the foot clear and the stand back, the pile in its shape and no
 * soil lost; a truck bringing soil in meanwhile waits for the face, gets it between two passes (first come, first
 * served) and tips, and the bulldozer pushes that up too, from the bench where it waited out of the way.
 */
test('the bulldozer pushes tipped loads up the pile, handing the face to a truck between passes', () => {
  const w = soilSite();
  const ea = w.earth;
  shapePile(w, (x, z) => Math.max(0, Math.min(pileEnvelope(x, z), REPOSE * (34 - z))));
  // (two trucks sent to the same stand, the second before the first had tipped: the pile's ramp is complete, so a
  // load at its foot takes the stand away until it is pushed up)
  const st0 = ea.dumpStand(w);
  assert.ok(st0, 'a dump stand');
  for (let n = 0; n < 8; n++) w.terrain.deposit(st0.x, st0.z + 5.3, TRUCK_SOIL_CAP / 4, 2.4, REPOSE, ea.stockRect);
  w.nav.syncTerrain();
  assert.ok(ea.pushDue(w), 'a push is due');
  const v0 = ea.stockVolume(w);
  const dozer = w.list.find((e) => e.kind === 'bulldozer') as Vehicle & { bladeLoad: number; phase: string };
  const truck = () => w.list.find((e) => e.kind === 'dumpTruck' && e.taskId && w.tasks.get(e.taskId)?.d.src === 'import') as (Vehicle & { phase: string }) | undefined;
  let maxLoad = 0, queued = false, tipped = false, sessions = 0, lastTask = 0, added = false, worst = { bench: 0, edge: 0, at: '' };
  const both: string[] = [], viol: string[] = [];
  let report = '';
  for (let k = 0; k < 4 * 20 * 60 && !(tipped && k > 20 * 60 * 2 && !dozer.taskId && !ea.pushDue(w)); k++) {
    const r = run(w, 0.25 / 60);
    viol.push(...r.violations); report = fmt(r) || report;
    const t = dozer.taskId ? w.tasks.get(dozer.taskId) : undefined;
    const pushing = t?.type === 'spread' && (dozer.phase === 'push' || dozer.phase === 'back');
    if (t?.type === 'spread' && t.id !== lastTask) { sessions++; lastTask = t.id; }
    if (pushing) maxLoad = Math.max(maxLoad, dozer.bladeLoad);
    // the truck bringing soil in sets off as the bulldozer is sent to push: back from buying soil off site well after
    // it has started (it has a way to go to the pile first), well before it is done — whatever the traffic on the way
    if (t?.type === 'spread' && !added) { added = true; w.tasks.add(w, { type: 'haul', prio: 3, kinds: ['dumpTruck'], x: 56, z: 19, zone: '', b: 'A', label: '回填購土', d: { src: 'import', b: 'A' } }); }
    const tr = truck();
    if (tr && w.locks.queuePos(STOCK_FACE, tr.id) >= 0) queued = true;
    const tipping = tr && (tr.phase === 'toDump' || tr.phase === 'tip' || tr.phase === 'lower');
    if (tr?.phase === 'tip') tipped = true;
    if (tipping && pushing) both.push(`${(w.gm / 60).toFixed(2)} h: ${tr.name} ${tr.phase} while the bulldozer is at ${dozer.phase} (${dozer.x.toFixed(1)}, ${dozer.z.toFixed(1)})`);
    if (k % 20 === 0) { const o = outOfShape(w); if (o.edge > worst.edge) worst.edge = o.edge; if (o.bench > worst.bench) worst = { ...worst, bench: o.bench, at: o.at }; }
  }
  assert.deepEqual([...new Set(viol)], [], report);
  assert.ok(maxLoad > 2, `soil seen on the blade as it pushes (at most ${maxLoad.toFixed(2)} m³)`);
  assert.ok(queued, 'the truck bringing soil in waited for the face');
  assert.ok(tipped, 'the truck tipped its load');
  assert.deepEqual(both.slice(0, 3), [], 'a truck backing up to the pile or tipping while the bulldozer pushes');
  assert.ok(sessions >= 2, `the bulldozer handed the face over and pushed again (${sessions} sessions)`);
  const p = ea.pushPlan(w), st = ea.dumpStand(w);
  assert.ok(!p || p.total < 3, `the foot of the pile cleared (${p?.total.toFixed(1)} m³ left)`);
  assert.ok(st && st.z >= 19, `a dump stand again (${st ? st.z.toFixed(1) : 'none'})`);
  assert.ok(worst.edge < 0.3, `no soil at the edge of the stockpile area (${worst.edge.toFixed(2)} m)`);
  assert.ok(worst.bench < 0.3, `the pile in its shape (${worst.bench.toFixed(2)} m above it at ${worst.at})`);
  const v1 = ea.stockVolume(w);
  assert.ok(Math.abs(v1 - (v0 + TRUCK_SOIL_CAP)) < 1.5, `no soil lost or made (${v0.toFixed(1)} + ${TRUCK_SOIL_CAP} → ${v1.toFixed(1)} m³)`);
  assert.ok(Math.hypot(dozer.x - PILE_MID, dozer.z - 36) < 2.5, `the bulldozer back on the bench (${dozer.x.toFixed(1)}, ${dozer.z.toFixed(1)})`);
});

test('save / load while the loader waits for soil and while it works the pile continues bit-identically', () => {
  // waiting: nothing scoopable and the trucks gone
  const a = aBackfillReady();
  shapePile(a, (x, z) => (x >= 54 && x <= 62 && z >= 23 && z <= 42 ? 0.06 : 0));
  for (const e of a.list) if (e.kind === 'dumpTruck') a.offHire(e.id);
  run(a, 1.5);
  const la = a.list.find((e) => e.kind === 'loader') as Loader;
  assert.equal(la.wait, 'noSoil', `loader waiting for soil before the save (wait: ${la.wait || '-'}, state ${la.state})`);
  assert.ok(roundTrip(a, 1), 'save / load while waiting for soil');
  // working the recorded day-4 pile at its face
  const b = aBackfillReady();
  shapePile(b, recordedPile);
  run(b, 0.6);
  const lb = b.list.find((e) => e.kind === 'loader') as Loader;
  assert.ok(lb.taskId && b.tasks.get(lb.taskId)?.type === 'backfill', 'loader on the backfill before the save');
  assert.ok(roundTrip(b, 1), 'save / load while scooping the recorded pile');
});

test('load-out: a stockpile past 85% is loaded into trucks and taken off site, the loader then back in its bay', () => {
  const w = soilSite();
  // the pile pushed up to its shape as far south as it takes to be just past the load-out mark
  const cap = w.earth.stockCap;
  let foot = PILE_BASE.z1;
  do { foot -= 0.25; shapePile(w, (x, z) => pileEnvelope(x, z, foot)); } while (w.earth.stockVolume(w) < 0.87 * cap);
  const v0 = w.earth.stockVolume(w);
  assert.ok(v0 > 0.85 * cap, `pile over the load-out mark (${v0.toFixed(0)} of ${cap} m³)`);
  const tb = w.tasks as unknown as { complete: (w: World, t: Task) => void };
  const oc = tb.complete;
  let trucksOut = 0;
  tb.complete = function (this: unknown, ww: World, t: Task) { if (t.type === 'haul' && t.d.src === 'stock') trucksOut++; return oc.call(this, ww, t); };
  const watch = watchSoilMachines(w);
  const viol: string[] = [];
  let report = '', h = 0;
  try {
    for (; h < 10 && (h < 0.5 || w.tasks.countBy((t) => t.type === 'loadOut') > 0); h += 0.25) {
      const rep = run(w, 0.25);
      viol.push(...rep.violations); report = fmt(rep) || report;
    }
    run(w, 0.5);
  } finally { tb.complete = oc; watch.restore(); }
  const loader = w.list.find((e) => e.kind === 'loader') as Loader;
  assert.deepEqual([...new Set(viol)], [], report);
  assert.equal(w.tasks.countBy((t) => t.type === 'loadOut'), 0, `load-out finished within 10 h (pile ${w.earth.stockVolume(w).toFixed(0)} m³)`);
  assert.ok(w.earth.stockVolume(w) < 0.56 * cap, `pile down to about 55% (${w.earth.stockVolume(w).toFixed(0)} m³)`);
  assert.ok(trucksOut >= 3, `trucks loaded and gone (${trucksOut})`);
  assert.deepEqual([...new Set(watch.straight)], [], 'loader routes that fell back to a straight line');
  assert.deepEqual([...new Set(watch.ghosts)], [], 'pushing through another vehicle at the pile');
  assert.deepEqual(watch.empty.slice(0, 5), [], `loader setting off to the truck with an empty bucket (${watch.empty.length} times)`);
  assert.deepEqual(watch.askew.slice(0, 5), [], `loader not lined up at the face or over the truck's bed (${watch.askew.length} times)`);
  assert.deepEqual(watch.spun.slice(0, 5), [], `loader turning on the spot or tighter than it steers (${watch.spun.length} steps)`);
  assert.ok(Math.hypot(loader.x - LOADER_WAIT.x, loader.z - LOADER_WAIT.z) < 1.6, `loader back in its bay (at ${loader.x.toFixed(1)}, ${loader.z.toFixed(1)})`);
  assert.ok(Math.abs(Math.cos(loader.yaw)) > 0.9, `standing lengthwise in the bay (yaw ${(loader.yaw * 57.3).toFixed(0)}°)`);
});

test('grading spoil: the strip the bulldozer pushes the cut soil to is clear of the roads, every bay and its ways in and out, and the ring round every other pit', () => {
  const w = greenfield();
  // (west of plot D it buried mixer bay B's holding bay and the way back from it into the bay: every mixer after
  // 2.3 h slid into the bay, 2026-12-05)
  const sp = spoilStrip(w, PLOT_D_ROUGH, 'plotD'), q = sp.rect;
  const inQ = (x: number, z: number, m: number) => x >= q.x0 - m && x <= q.x1 + m && z >= q.z0 - m && z <= q.z1 + m;
  const hits: string[] = [];
  for (let x = q.x0; x <= q.x1; x += 0.5) for (let z = q.z0; z <= q.z1; z += 0.5) if (w.isRoadAt(x, z)) { hits.push(`road at (${x}, ${z})`); break; }
  for (const zn of ZONES) {
    if (zn.id === 'plotD') continue;
    if (inQ(zn.pose.x, zn.pose.z, 5)) hits.push(`${zn.id} bay`);
    for (const e of [...zn.entries, ...zn.exits]) if (e.pts.some((p) => inQ(p.x, p.z, 2.5))) { hits.push(`${zn.id} way`); break; }
  }
  // (south of plot D it buried the corner of tower A's pit where the loader stands to backfill it: it tipped 38° askew)
  for (const b of BUILDINGS) {
    const p = b.pit;
    if (!p || !(p.x1 < PLOT_D_ROUGH.x0 || p.x0 > PLOT_D_ROUGH.x1 || p.z1 < PLOT_D_ROUGH.z0 || p.z0 > PLOT_D_ROUGH.z1)) continue;
    if (!(p.x1 + PIT_RING < q.x0 || p.x0 - PIT_RING > q.x1 || p.z1 + PIT_RING < q.z0 || p.z0 - PIT_RING > q.z1)) hits.push(`pit ${b.id}'s ring`);
  }
  assert.deepEqual(hits, [], `spoil strip ${sp.side} ${JSON.stringify(q)}`);
  assert.ok(q.x1 - q.x0 >= 3 && q.z1 - q.z0 >= 3, `a strip to lay it in: ${JSON.stringify(q)}`);
});
