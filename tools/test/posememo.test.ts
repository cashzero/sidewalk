// Manoeuvre searches remembered (src/sim/posePlan.ts, PoseMemo; docs/PERFORMANCE.md P7): the same search as one made
// before is not made again — the way found then is driven again while every pose of it is clear, and a search that
// found nothing is not repeated while the ground about it is as it was. What is remembered is saved with the world.
import test from 'node:test';
import assert from 'node:assert/strict';
import { greenfield, newGame, roundTrip, STEPS_PER_HOUR } from './kit.ts';
import { planPose, type PoseRig } from '../../src/sim/posePlan.ts';
import { NW, NH } from '../../src/sim/nav.ts';
import type { Pose } from '../../src/sim/reedsShepp.ts';

/** A rig whose body is a point kept out of the boxes `walls` ([x0, z0, x1, z1]): whatever the ground. */
function rig(walls: number[][], dyn = 0): PoseRig {
  const ok = (p: Pose) => !walls.some((b) => p.x >= b[0] && p.x <= b[2] && p.z >= b[1] && p.z <= b[3]);
  return {
    r: 4, veh: new Uint8Array(NW * NH), work: [], back: false, backOut: 0, straightBack: [], vFwd: 3, vRev: 2, expand: 1500,
    fits: () => ok, memo: { tag: 'test', dyn, cls: 1, reach: 1 },
  };
}
const A: Pose = { x: 0, z: 0, yaw: 0 }, B: Pose = { x: 0, z: 14, yaw: 0 };
/** A wall across the straight way from A to B: round its end, which no single manoeuvre does. */
const WALL = [-7, 6, 7, 8];
const count = (w: { stats: { counters: Record<string, number> } }) => w.stats.counters.planRecall ?? 0;
const onWay = (legs: { p: number[] }[], b: number[]) => legs.some((l) => { for (let k = 0; k < l.p.length; k += 2) if (l.p[k] >= b[0] && l.p[k] <= b[2] && l.p[k + 1] >= b[1] && l.p[k + 1] <= b[3]) return true; return false; });

test('a way searched for is driven again the next time, and searched for afresh once something stands in it', () => {
  const w = greenfield();
  const first = planPose(w, A, [B], rig([WALL]), { direct: true });
  assert.ok(first?.exact, 'a way round the wall is found');
  assert.equal(w.poseMemo.length, 1, 'the search is remembered');
  assert.ok(w.poseMemo[0].m, 'with the way it found');
  assert.equal(count(w), 0);
  const again = planPose(w, A, [B], rig([WALL]), { direct: true });
  assert.equal(count(w), 1, 'asked again, it is not searched for again');
  assert.deepEqual(again, first, 'and the way is the same one');
  // something now stands where the way went (the middle of its longest leg): the way remembered is no good
  const leg = first.legs.reduce((a, b) => (b.p.length > a.p.length ? b : a)), mid = (leg.p.length >> 2) * 2;
  const block = [leg.p[mid] - 0.4, leg.p[mid + 1] - 0.4, leg.p[mid] + 0.4, leg.p[mid + 1] + 0.4];
  assert.ok(onWay(first.legs, block));
  const other = planPose(w, A, [B], rig([WALL, block]), { direct: true });
  assert.equal(count(w), 1, 'it is searched for afresh');
  assert.ok(!other || !onWay(other.legs, block), 'and what is found keeps clear of it');
});

test('a search that found nothing is not made again while nothing has changed, and is once something has', () => {
  const w = greenfield();
  // walled in on every side: nowhere to go
  const pen = [[-9, 5, 9, 6], [-9, -6, 9, -5], [-9, -6, -8, 6], [8, -6, 9, 6]];
  assert.equal(planPose(w, A, [B], rig(pen), { direct: true }), null);
  assert.equal(w.poseMemo.length, 1);
  assert.equal(w.poseMemo[0].m, null, 'remembered as having found nothing');
  assert.equal(planPose(w, A, [B], rig(pen), { direct: true }), null);
  assert.equal(count(w), 1, 'asked again, it is not searched for again');
  // what the rig's checks depend on has changed (PoseRig.memo.dyn): it has to be searched for again
  assert.equal(planPose(w, A, [B], rig(pen, 7), { direct: true }), null);
  assert.equal(count(w), 1, 'searched for again');
  // and a search between other poses is another search
  planPose(w, A, [{ x: 0, z: 14, yaw: 1 }], rig(pen, 7), { direct: true });
  assert.equal(count(w), 1);
  assert.equal(w.poseMemo.length, 2);
});

test('on the demo site searches are remembered, no more than a few dozen, and a world saved and loaded goes on the same', () => {
  const w = newGame();
  for (let s = 0; s < 3 * STEPS_PER_HOUR; s++) w.step();
  assert.ok(count(w) > 10, `searches made before are not made again (${count(w)})`);
  assert.ok(w.poseMemo.length > 0 && w.poseMemo.length <= 48, `${w.poseMemo.length} remembered`);
  for (const e of w.poseMemo) assert.ok(!e.m || e.m.every(Number.isFinite), 'only finite numbers are saved');
  assert.ok(Number.isFinite(w.poseMemo[0].sig));
  // (loaded, it remembers the same searches: a plan worked out afresh there would take more steps than one remembered)
  assert.ok(roundTrip(w, 3), 'saved and loaded, it goes on as the world it was saved from');
});
