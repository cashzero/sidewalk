// Reeds–Shepp candidates (src/sim/reedsShepp.ts): worked out in scratch arrays, one at a time, with no path object made
// until one is to be tried (docs/PERFORMANCE.md M1). What a caller sees must not depend on that: every path listed
// ends on the goal, the list is in order, the shortest length is the first path's, and asking for one pair of poses
// leaves nothing behind for the next.
import test from 'node:test';
import assert from 'node:assert/strict';
import { rsPaths, rsSample, rsShortest, rsCusps, type Pose } from '../../src/sim/reedsShepp.ts';
import { maneuver, searchManeuver } from '../../src/sim/maneuver.ts';
import { Rng } from '../../src/core/rng.ts';

const angle = (a: number) => { let v = a % (Math.PI * 2); if (v > Math.PI) v -= Math.PI * 2; else if (v < -Math.PI) v += Math.PI * 2; return v; };
function poses(n: number, seed: number): [Pose, Pose, number][] {
  const rng = new Rng(seed), r = () => rng.next(), out: [Pose, Pose, number][] = [];
  for (let i = 0; i < n; i++) {
    const R = [3, 4.5, 6, 7.5][Math.floor(r() * 4)], span = i % 3 === 0 ? 4 : i % 3 === 1 ? 15 : 45;
    const a = { x: (r() - 0.5) * 80, z: (r() - 0.5) * 80, yaw: (r() - 0.5) * 6.2 };
    out.push([a, { x: a.x + (r() - 0.5) * span, z: a.z + (r() - 0.5) * span, yaw: (r() - 0.5) * 6.2 }, R]);
  }
  return out;
}

test('Reeds–Shepp: every path listed ends on the goal, shortest first, and the shortest length is the first one\'s', () => {
  let paths = 0;
  for (const [a, b, R] of poses(4000, 7)) {
    const ps = rsPaths(a, b, R);
    assert.ok(ps.length > 0, `no path from ${JSON.stringify(a)} to ${JSON.stringify(b)} at radius ${R}`);
    for (let i = 0; i < ps.length; i++) {
      const p = ps[i], S = rsSample(a, p, R, 0.5), e = S[S.length - 1];
      assert.ok(Math.hypot(e.x - b.x, e.z - b.z) < 0.011 && Math.abs(angle(e.yaw - b.yaw)) < 0.0021, `path ${i} ends ${Math.hypot(e.x - b.x, e.z - b.z).toFixed(4)} m off the goal`);
      // its length is the sum of its pieces, and the samples are no further apart than asked
      assert.ok(Math.abs(p.segs.reduce((s, g) => s + Math.abs(g.t), 0) * R - p.len) < 1e-9);
      for (let k = 1; k < S.length; k++) assert.ok(Math.hypot(S[k].x - S[k - 1].x, S[k].z - S[k - 1].z) <= 0.5 + 1e-9);
      if (i > 0) assert.ok(ps[i - 1].len <= p.len, 'not in order of length');
      assert.ok(rsCusps(p) <= 4);
    }
    assert.equal(rsShortest(a, b, R), ps[0].len);
    paths += ps.length;
  }
  assert.ok(paths > 20000);
});

test('Reeds–Shepp: straight ahead and straight back are driven straight; asking again gives the same answer', () => {
  const a = { x: 3, z: -2, yaw: 0.7 }, fx = Math.sin(a.yaw), fz = Math.cos(a.yaw);
  for (const d of [1, 5, 12.5]) {
    assert.ok(Math.abs(rsShortest(a, { x: a.x + fx * d, z: a.z + fz * d, yaw: a.yaw }, 6) - d) < 1e-9);
    const back = rsPaths(a, { x: a.x - fx * d, z: a.z - fz * d, yaw: a.yaw }, 6)[0];
    assert.ok(Math.abs(back.len - d) < 1e-9 && back.segs.length === 1 && back.segs[0].k === 1 && back.segs[0].t < 0, 'backing straight');
  }
  // (the candidates are worked out in arrays shared by every call: an answer must not depend on what was asked before)
  const qs = poses(300, 21), first = qs.map(([p, q, R]) => JSON.stringify(rsPaths(p, q, R)));
  for (let i = qs.length - 1; i >= 0; i--) {
    rsShortest(qs[(i * 7) % qs.length][0], qs[(i * 13) % qs.length][1], 4.5);
    assert.equal(JSON.stringify(rsPaths(qs[i][0], qs[i][1], qs[i][2])), first[i]);
  }
});

test('manoeuvres: the one found is clear at every pose, and a search inside a check leaves the outer one as it was', () => {
  let found = 0, searched = 0;
  for (const [a, b, R] of poses(600, 33)) {
    const ox = (a.x + b.x) / 2 + 1.5, oz = (a.z + b.z) / 2 - 1, or = 2.5;
    const clear = (p: Pose) => (p.x - ox) ** 2 + (p.z - oz) ** 2 > or * or;
    const m = maneuver(a, b, R, clear);
    // (a check that itself asks for paths — as a rig's does for a vehicle's way out — must not disturb the candidates
    // being gone through)
    const nested = maneuver(a, b, R, (p) => { rsShortest(p, a, R); return clear(p); });
    assert.deepEqual(nested, m);
    if (m) {
      found++;
      for (let i = 1; i < m.poses.length; i++) assert.ok(clear(m.poses[i]), 'a pose of the manoeuvre is not clear');
      const e = m.poses[m.poses.length - 1];
      assert.ok(Math.hypot(e.x - b.x, e.z - b.z) < 0.011);
    } else if (clear(a) && clear(b) && searched < 40) {
      searched++;
      const s = searchManeuver(a, b, R, clear, { bounds: { x0: Math.min(a.x, b.x) - 15, z0: Math.min(a.z, b.z) - 15, x1: Math.max(a.x, b.x) + 15, z1: Math.max(a.z, b.z) + 15 }, maxExpand: 600 });
      if (s) { for (let i = 1; i < s.poses.length; i++) assert.ok(clear(s.poses[i])); const e = s.poses[s.poses.length - 1]; assert.ok(Math.hypot(e.x - b.x, e.z - b.z) < 0.011); }
    }
  }
  assert.ok(found > 200 && searched > 5, `${found} manoeuvres, ${searched} searches`);
});
