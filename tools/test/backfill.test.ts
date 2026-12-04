// Soil on site: the stockpile, the backfill it feeds, and how the soil itself decides where machines can drive.
//   - the loader can always get at the stockpile, whatever shape the bulldozer and earlier scooping left it in
//     (recorded from a real run), from ground it can actually drive to, its tail never over the road or the fence;
//   - with nothing it can scoop it waits, saying why (noSoil), while soil is bought in, instead of dropping the
//     backfill task and taking it again every step (kit.run also flags any such task churn);
//   - no straight-line fallback through soil it cannot drive over, no machine pushing through another at the pile,
//     never a trip with an empty bucket (held up short of the face, it scoops again; a parked bulldozer moves off);
//   - the loader is lined up on the way (docs/EARTHWORK.md, pose planning): square to the face as it crowds in, square
//     to the truck's bed or the pit edge as it tips, never turning while it stands still nor tighter than it can steer;
//   - random sequences of tipping, spreading and scooping (the same terrain operations the machines use) keep the
//     way in and the loader's bay open and every scoop stand reachable;
//   - save / load while waiting for soil and while scooping continues bit-identically.
//   node --experimental-strip-types --no-warnings --test tools/test/backfill.test.ts
import test from 'node:test';
import assert from 'node:assert/strict';
import { greenfield, run, fmt, completeWP, roundTrip } from './kit.ts';
import { TW } from '../../src/sim/terrain.ts';
import { LOT, LOADER_BUCKET } from '../../src/sim/config.ts';
import { LOADER_WAIT, SCOOP_MIN_H, CROWD_IN, REPOSE } from '../../src/sim/earthworks.ts';
import { zoneById } from '../../src/sim/layout.ts';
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
type PileOp = 'tip' | 'spread' | 'scoop' | 'lump';
/**
 * One thing done to the pile, with the terrain operations the machines themselves use: a truckload tipped behind a
 * truck backed up to the dump stand (DumpTruck.tipStep), a bulldozer spreading pass along its lanes (Bulldozer
 * 'spread'), a loader bucket from the scoop point (Loader 'crowd'), or a lump dropped at random on the back half.
 */
function pileOp(w: World, op: PileOp, rnd: () => number) {
  const ea = w.earth, T = w.terrain, r = ea.stockRect;
  switch (op) {
    case 'tip': {
      const st = ea.dumpStand(w);
      if (st && ea.stockVolume(w) < 0.8 * ea.stockCap) for (let k = 0; k < 4; k++) T.deposit(st.x, st.z + 5.3, 3, 2.4, 0.75, r);
      break;
    }
    case 'spread': {
      const x0 = Math.max(r.x0 + 2.5, 56.2);
      for (let z = r.z0 + 2.5; z <= Math.min(r.z1 - 3.0, 35.5); z += 3.2) for (let x = x0; x <= r.x1 - 1; x += 0.3) T.relax(x + 3.0, z, 2.2, 0.55, 1, r);
      break;
    }
    case 'scoop': {
      // the bucket edge goes in from the toe to CROWD_IN past it, filling as it goes, the rest on the curl
      const s = ea.scoopPoint(w);
      if (!s) break;
      const d = Math.hypot(s.tx - s.x, s.tz - s.z), ux = (s.tx - s.x) / d, uz = (s.tz - s.z) / d;
      let got = 0;
      for (let k = 0; k <= 4; k++) { const e = (k / 4) * CROWD_IN; got += ea.cutFace(w, s.tx + ux * e, s.tz + uz * e, ux, uz, (LOADER_BUCKET - got) / (5 - k)); }
      break;
    }
    case 'lump': T.deposit(r.x0 + 1 + rnd() * (r.x1 - r.x0 - 2), 30 + rnd() * (r.z1 - 31), 2 + rnd() * 8, 1.5, 0.8, r); break;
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
const PILE_OPS: PileOp[] = ['tip', 'tip', 'tip', 'spread', 'scoop', 'scoop', 'lump'];

test('random tipping, spreading and scooping: the way in and the bay stay open, every scoop stand can be driven to', () => {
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

// Known gap (docs/TRAFFIC.md): trucks back up to the toe of the pile and tip there, so each load moves the toe
// towards the way in, and nothing pushes it back (the bulldozer spreads along x). After a few loads there is no
// dump stand left (stockFull with the pile far below stockCap) and a truck bringing soil in backs onto the pile.
test('dump stand: trucks can keep tipping until the pile is well filled, on flat ground clear of the pile', { todo: 'bulldozer push-up of tipped loads (proposal)' }, () => {
  const w = soilSite();
  const ea = w.earth, bad: string[] = [];
  for (const seed of [1, 2, 3]) {
    const rnd = prng(seed);
    shapePile(w, () => 0); w.nav.syncTerrain();
    for (let k = 0; k < 200; k++) {
      pileOp(w, PILE_OPS[Math.floor(rnd() * PILE_OPS.length)], rnd);
      const vol = ea.stockVolume(w), st = ea.dumpStand(w), at = `seed ${seed} step ${k} (${vol.toFixed(0)} m³)`;
      if (!st) { if (vol < 0.5 * ea.stockCap) bad.push(`${at}: no dump stand`); continue; }
      let top = 0;
      for (let x = 56.6; x <= 59.01; x += 0.6) for (let z = st.z - 4.2; z <= st.z + 4.21; z += 0.6) top = Math.max(top, w.terrain.heightAt(x, z));
      if (top >= 0.5) bad.push(`${at}: a truck at the dump stand (${st.x}, ${st.z.toFixed(1)}) stands on ${top.toFixed(2)} m of pile`);
    }
  }
  assert.deepEqual(bad.slice(0, 6), [], `${bad.length} bad states`);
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
  const r = w.earth.stockRect;
  // a pile over the whole area, 2.6 m at most, slopes at the angle of repose; capacity lowered so it is "full"
  shapePile(w, (x, z) => { const d = Math.min(x - r.x0, r.x1 - x, z - r.z0, r.z1 - z); return d <= 0 ? 0 : Math.min(2.6, d * 0.6); });
  w.earth.stockCap = 260;
  const v0 = w.earth.stockVolume(w);
  assert.ok(v0 > 0.85 * 260, `pile over the load-out mark (${v0.toFixed(0)} m³)`);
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
  assert.ok(w.earth.stockVolume(w) < 0.56 * 260, `pile down to about 55% (${w.earth.stockVolume(w).toFixed(0)} m³)`);
  assert.ok(trucksOut >= 3, `trucks loaded and gone (${trucksOut})`);
  assert.deepEqual([...new Set(watch.straight)], [], 'loader routes that fell back to a straight line');
  assert.deepEqual([...new Set(watch.ghosts)], [], 'pushing through another vehicle at the pile');
  assert.deepEqual(watch.empty.slice(0, 5), [], `loader setting off to the truck with an empty bucket (${watch.empty.length} times)`);
  assert.deepEqual(watch.askew.slice(0, 5), [], `loader not lined up at the face or over the truck's bed (${watch.askew.length} times)`);
  assert.deepEqual(watch.spun.slice(0, 5), [], `loader turning on the spot or tighter than it steers (${watch.spun.length} steps)`);
  assert.ok(Math.hypot(loader.x - LOADER_WAIT.x, loader.z - LOADER_WAIT.z) < 1.6, `loader back in its bay (at ${loader.x.toFixed(1)}, ${loader.z.toFixed(1)})`);
  assert.ok(Math.abs(Math.cos(loader.yaw)) > 0.9, `standing lengthwise in the bay (yaw ${(loader.yaw * 57.3).toFixed(0)}°)`);
});
