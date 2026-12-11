// The excavator never stalls on what its own digging left round it (docs/EARTHWORK.md §9):
//   - on a mound of the soil it dug from round itself in a shallow pit (pit D, recorded from a real run), it still
//     finds a stand and a way to it: down off the mound over ground it can drive on, never over a cut too steep for
//     it, rather than dropping its dig task and taking it straight back every step (kit.run flags that churn);
//   - the pit's wall beside the truck holding its bucket from opening, or from getting over the bed: it pours from as
//     near as it gets (drawing back clear of the wall first if the bucket is not yet open enough to pour), every bit
//     of the soil into the truck, the front never into the wall, and goes on with the next bucket.
//   node --experimental-strip-types --no-warnings --test tools/test/excavator-stuck.test.ts
import test from 'node:test';
import assert from 'node:assert/strict';
import { greenfield, STEPS_PER_HOUR } from './kit.ts';
import { World } from '../../src/sim/world.ts';
import { buildStatic } from '../../src/sim/scenario.ts';
import { LOT, BUCKET_VOL } from '../../src/sim/config.ts';
import { TW } from '../../src/sim/terrain.ts';
import { angleDiff, type V2 } from '../../src/core/math.ts';
import { excavatorFront } from '../../src/sim/earthmoverGeometry.ts';
import type { Excavator, DumpTruck } from '../../src/sim/agents/earthmovers.ts';

const NO_CREW = { crew: { rebar: 0, carpenter: 0, concrete: 0, laborer: 0, facade: 0, mep: 0 } };

/**
 * Pit D as the excavator had dug it round itself in the demo run (`newGame()`, game hour 78.684), when it found no
 * stand it could get to and dropped its dig task 60 times within the hour: ground heights in cm, rows z = 20..34,
 * columns x = -14..5. It stood on the mound in the middle at MOUND.
 */
const PIT_D_STALL =
  '0,0,0,0,0,0,0,0,0,0,0,0,0,0,1,0,0,0,13,9/0,0,0,0,0,0,0,0,0,1,1,0,1,1,0,0,1,0,29,10/' +
  '0,0,-1,0,0,0,-60,-60,-60,-60,-60,-60,-60,-1,0,1,0,48,32,15/0,0,0,-1,-22,-60,-60,-92,-60,-60,-60,-60,-92,-60,-7,0,0,0,36,12/' +
  '0,-1,0,-26,-60,-60,-60,-92,-60,-60,-60,-60,-92,-60,-60,-12,0,0,31,13/0,0,-54,-60,-60,-60,-60,-92,-60,-60,-60,-60,-92,-60,-60,-60,0,0,0,25/' +
  '0,0,-60,-60,-60,-60,-60,-92,-35,-30,-60,-60,-92,-60,-60,-60,-60,0,0,0/0,0,-60,-92,-92,-92,-80,-35,35,55,50,-92,-92,-92,-92,-92,-3,0,8,0/' +
  '-1,0,-60,-60,-60,-60,-32,22,46,47,30,-33,-92,-60,-60,-60,-13,0,0,28/0,0,-60,-60,-60,-60,-34,7,34,33,11,-60,-92,-60,-60,-60,-2,0,0,1/' +
  '0,0,-60,-60,-60,-60,-54,7,27,24,0,-60,-92,-60,-60,-60,-12,0,0,0/0,0,-36,-60,-60,-60,-60,-82,-60,-60,-60,-60,-92,-60,-60,-60,-2,1,0,13/' +
  '0,-1,-13,-60,-60,-60,-60,-60,-60,-60,-60,-60,-60,-60,-60,-60,-11,1,0,1/-1,0,0,-1,-1,0,0,0,0,0,1,1,0,0,1,0,0,0,0,0/' +
  '-1,0,0,0,0,0,0,0,0,0,0,0,0,0,0,1,0,0,0,2';
const MOUND = { x: -5.26, z: 28.46 };

type NavPeek = { raw: Uint8Array[]; cellOf(x: number, z: number): [number, number]; ci(cx: number, cz: number): number };

/** The first spot along the way where the ground is too steep for a tracked machine (nav class 2 before its margin),
 *  looked at every 0.25 m; or ''. */
function steepOnWay(w: World, from: V2, way: V2[]) {
  const nav = w.nav as unknown as NavPeek;
  let a = from;
  for (const b of way) {
    const n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.z - a.z) / 0.25));
    for (let i = 0; i <= n; i++) {
      const x = a.x + ((b.x - a.x) * i) / n, z = a.z + ((b.z - a.z) * i) / n;
      const [cx, cz] = nav.cellOf(x, z);
      if (!nav.raw[2][nav.ci(cx, cz)]) return `(${x.toFixed(2)}, ${z.toFixed(2)})`;
    }
    a = b;
  }
  return '';
}

test('pit D: on the mound it dug round itself, the excavator still finds a stand and drives down off it over ground it can take', () => {
  const w = greenfield(NO_CREW);
  PIT_D_STALL.split('/').forEach((row, j) => row.split(',').forEach((cm, i) => {
    w.terrain.h[(20 + j - LOT.z0) * TW + (-14 + i - LOT.x0)] = Number(cm) / 100;
  }));
  w.terrain.markDirty(-14 - LOT.x0, 20 - LOT.z0, 5 - LOT.x0, 34 - LOT.z0);
  w.nav.syncTerrain();
  const pit = w.earth.pits.D;
  // the margin round the cuts closes the mound in all round: no search from it gets anywhere ...
  assert.equal(w.nav.find(MOUND.x, MOUND.z, pit.entry.x, pit.entry.z, 2, 14000, undefined, false), null, 'the recorded mound no longer boxes the excavator in');
  // ... but down off it over the ground itself it does, never over a cut too steep for it
  const way = w.nav.find(MOUND.x, MOUND.z, pit.entry.x, pit.entry.z, 2);
  assert.ok(way, 'no way down off the mound to the pit entry');
  assert.equal(steepOnWay(w, MOUND, way), '', 'the way down off the mound goes over a cut too steep for it');
  const stand = pit.bestStand(w, MOUND.x, MOUND.z, []);
  assert.ok(stand, 'no stand found from the mound with soil still left in pit D (the excavator drops its dig task and takes it back every step)');
});

test('a pocket closed all round by cuts too steep: no way out over them; opened on one side, out through that side only', () => {
  const ring = (open: boolean) => {
    const w = greenfield(NO_CREW);
    const vx0 = 10 - LOT.x0, vz0 = -8 - LOT.z0;   // round the cell (10..11, -8..-7), open ground on the empty lot
    for (let a = -2; a <= 3; a++) for (let b = -2; b <= 3; b++) {
      if (Math.max(Math.abs(a - 0.5), Math.abs(b - 0.5)) !== 2.5 || (open && a === 3 && b >= 0 && b <= 1)) continue;
      w.terrain.h[(vz0 + b) * TW + vx0 + a] -= 1.2;
    }
    w.terrain.markDirty(vx0 - 4, vz0 - 4, vx0 + 5, vz0 + 5);
    w.nav.syncTerrain();
    return w;
  };
  const from = { x: 10.5, z: -7.5 }, to = { x: 25.5, z: -7.5 };
  assert.equal(ring(false).nav.find(from.x, from.z, to.x, to.z, 2), null, 'out of a pocket closed all round, over a cut too steep for it');
  const w = ring(true), way = w.nav.find(from.x, from.z, to.x, to.z, 2);
  assert.ok(way, 'no way out through the open side');
  assert.equal(steepOnWay(w, from, way), '', 'out of the pocket over a cut too steep for it');
  assert.ok(way[0].x > from.x + 0.5 && Math.abs(way[0].z - from.z) < 1.1, `not out through the open (east) side: first way point (${way[0].x}, ${way[0].z})`);
});

/** An empty-lot world at the moment the excavator has a loaded bucket on its way to the truck (toDump), or has just
 *  begun to tip it out over the bed (dump). */
function loaded(phase: 'toDump' | 'dump') {
  const w = greenfield(NO_CREW);
  const ex = w.list.find((e) => e.kind === 'excavator') as Excavator;
  for (let s = 0; s < 2 * STEPS_PER_HOUR && !(ex.phase === phase && ex.fill > 0.3 && ex.state === 'loading'); s++) w.step();
  assert.equal(ex.phase, phase, `the excavator never got a loaded bucket to ${phase} within 2 hours`);
  const truck = w.ent(w.earth.pits[(w.tasks.get(ex.taskId)!).d.pit].loading[ex.id]) as DumpTruck | undefined;
  assert.ok(truck, 'no truck under the excavator');
  return { w, ex, truck };
}

/** Raise the ground out of reach beyond `near` (m from the excavator, toward `dir` within ±`half` rad) — but only for
 *  its front's clearance checks: a bank the bucket meets and nothing else does. */
function bank(w: World, ex: Excavator, near: number, dir: number, half: number, top: number) {
  const g0 = w.groundY.bind(w), fc = ex.frontClip.bind(ex);
  let front = false;
  w.groundY = (x: number, z: number) =>
    front && Math.hypot(x - ex.x, z - ex.z) > near && Math.abs(angleDiff(Math.atan2(x - ex.x, z - ex.z), dir)) < half ? top : g0(x, z);
  ex.frontClip = (...a: Parameters<Excavator['frontClip']>) => { front = true; try { return fc(...a); } finally { front = false; } };
}

/** Step until the excavator is back to choosing its next cut, at most `s` seconds; how it went. */
function untilNext(w: World, ex: Excavator, truck: DumpTruck, s: number) {
  const fill0 = ex.fill, load0 = truck.load;
  let t = 0, clip = -Infinity;
  for (; t < s * 20 && ex.phase !== 'select'; t++) { w.step(); clip = Math.max(clip, ex.frontClip(w)); }
  return { secs: t / 20, phase: ex.phase, left: ex.fill, poured: truck.load - load0, of: fill0 * BUCKET_VOL, clip };
}

test('the pit wall beside the truck holding the bucket from opening: it pours every bit into the truck from as far open as it gets, and goes on', () => {
  const at = loaded('dump');
  const json = at.w.serialize();
  // the wall just past the furthest the front reaches as it begins to open: met after a few steps, past the angle the
  // soil pours from (0.1 m: it pours as it is held), or before it (0.02 m: it draws back clear of the wall first)
  for (const gap of [0.1, 0.02]) {
    const w = new World(); w.load(json, buildStatic);
    const ex = w.ent(at.ex.id) as Excavator, truck = w.ent(at.truck.id) as DumpTruck;
    const house = ex.houseToWorld(w), dir = ex.yaw + ex.swing, fx = Math.sin(dir), fz = Math.cos(dir);
    let reach = -Infinity;
    excavatorFront(ex.boom, ex.arm, ex.bucket, (r, h, _part, half) => {
      for (const s of [-half, 0, half]) { const p = house(r, h, s); reach = Math.max(reach, (p.x - ex.x) * fx + (p.z - ex.z) * fz); }
    });
    bank(w, ex, reach + gap, dir, 0.6, house(ex.pr, ex.ph).h + 5);
    const r = untilNext(w, ex, truck, 20);
    assert.equal(r.phase, 'select', `gap ${gap} m: still ${r.phase} after ${r.secs} s, ${r.left.toFixed(2)} of the bucket left in it`);
    assert.ok(Math.abs(r.poured - r.of) < 1e-6, `gap ${gap} m: ${r.poured.toFixed(2)} of ${r.of.toFixed(2)} m³ into the truck`);
    assert.ok(r.clip <= 0.1, `gap ${gap} m: the front ${r.clip.toFixed(2)} m into the wall`);
  }
});

test('a bank keeping the bucket short of the truck bed: it tips out from as near as it gets, and goes on', () => {
  const { w, ex, truck } = loaded('toDump');
  const bx = truck.x - Math.sin(truck.yaw) * 1.6, bz = truck.z - Math.cos(truck.yaw) * 1.6;
  bank(w, ex, Math.hypot(bx - ex.x, bz - ex.z) - 1.5, Math.atan2(bx - ex.x, bz - ex.z), 0.5, truck.y + 8);
  const r = untilNext(w, ex, truck, 30);
  assert.equal(r.phase, 'select', `still ${r.phase} after ${r.secs} s, ${r.left.toFixed(2)} of the bucket left in it`);
  assert.ok(Math.abs(r.poured - r.of) < 1e-6, `${r.poured.toFixed(2)} of ${r.of.toFixed(2)} m³ into the truck`);
  assert.ok(r.clip <= 0.1, `the front ${r.clip.toFixed(2)} m into the bank`);
});
