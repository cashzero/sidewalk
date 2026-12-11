// Shallow pits: the excavator's dig order never leaves it, or the trucks, without ground (docs/EARTHWORK.md §1):
//   - pit A (its trucks turn round outside it and back straight in): lane retreat. Lane by lane, the trucks' own lane
//     last; along each lane from its far end back to the edge they come in over, the excavator on the lane's undug
//     ground, moving back; the trucks lined up on it;
//   - pit B (its trucks drive in to it to turn round): bands across it from the far side back, and only ahead of the
//     stand: every stand still has a way off to the pit's entry;
//   - boxed in anyway (cuts too steep for it all round): it keeps the job with a reason, and after a minute climbs down
//     a cut of up to 1.5 m, once, as tracked machines do.
//   node --experimental-strip-types --no-warnings --test tools/test/shallow-dig.test.ts
import test from 'node:test';
import assert from 'node:assert/strict';
import { greenfield, STEPS_PER_HOUR } from './kit.ts';
import type { World } from '../../src/sim/world.ts';
import { LOT } from '../../src/sim/config.ts';
import { TW } from '../../src/sim/terrain.ts';
import type { Excavator, DumpTruck } from '../../src/sim/agents/earthmovers.ts';
import type { Pit } from '../../src/sim/earthworks.ts';

const NO_CREW = { crew: { rebar: 0, carpenter: 0, concrete: 0, laborer: 0, facade: 0, mep: 0 } };

const cellXZ = (i: number) => ({ x: (i % TW) + LOT.x0, z: ((i / TW) | 0) + LOT.z0 });
const soil = (w: World, i: number) => Math.max(0, w.terrain.h[i] - w.terrain.floor[i]);
const inRect = (p: Pit, x: number, z: number) => x > p.rect.x0 && x < p.rect.x1 && z > p.rect.z0 && z < p.rect.z1;

/** Dig pits `ids` out at once (the ground at its finished level), so the excavator goes on to the next. */
function digOut(w: World, ids: string[]) {
  for (const id of ids) for (const i of w.earth.pits[id].verts) w.terrain.h[i] = w.terrain.floor[i];
  w.terrain.markDirty(0, 0, TW - 1, w.terrain.h.length / TW - 1);
  w.nav.syncTerrain();
}

function excavator(w: World) { return w.list.find((e) => e.kind === 'excavator') as Excavator; }
function digging(w: World, ex: Excavator, pit: string) { const t = ex.taskId ? w.tasks.get(ex.taskId) : undefined; return t?.type === 'dig' && t.d.pit === pit; }

test('pit A, trucks turning round outside it: lane by lane, each from its far end back, the trucks lined up on undug ground', () => {
  const w = greenfield(NO_CREW);
  digOut(w, ['B', 'D']);
  const pit = w.earth.pits.A, ex = excavator(w);
  assert.ok(pit.lanes && pit.laneN === 2, `pit A is dug in two lanes (lanes ${pit.lanes}, ${pit.laneN})`);
  const own = pit.laneOrder.indexOf(pit.laneN - 1), first = pit.laneOrder.indexOf(0);
  // (a lane's soil away from its sides: along the line between two lanes the bucket's width takes a little of both)
  const laneVol = (lane: number) => pit.verts.reduce((s, i) => {
    const c = cellXZ(i), q = pit.perpOf(c.x, c.z);
    return s + (pit.laneAt(q) === lane && Math.abs(q - pit.laneMid(lane)) <= pit.laneW / 2 - 1.5 ? soil(w, i) : 0);
  }, 0);
  const own0 = laneVol(own);
  const stands: { x: number; z: number; a: number; lane: number; inLane: boolean }[] = [];
  let last = '', loads = 0, lined = 0, started = false;
  const seen = new Set<number>();
  for (let s = 0; s < 24 * STEPS_PER_HOUR; s++) {
    w.step();
    if (!digging(w, ex, 'A')) continue;
    started = true;
    if (ex.phase === 'select' && last === 'travel') {
      const a = pit.alongOf(ex.x, ex.z), q = pit.perpOf(ex.x, ex.z), lane = pit.laneAt(q);
      const inLane = Math.abs(q - pit.laneMid(lane)) <= pit.laneW / 2;
      stands.push({ x: ex.x, z: ex.z, a, lane, inLane });
      // never on ground it has dug out of the pit, and never cut off from the trucks' side
      assert.ok(!inRect(pit, ex.x, ex.z) || w.groundY(ex.x, ex.z) > -0.15, `stand (${ex.x.toFixed(1)}, ${ex.z.toFixed(1)}) on the dug floor`);
      assert.ok(w.nav.find(ex.x, ex.z, pit.anchor.x, pit.anchor.z, 2, 14000, undefined, false), `stand (${ex.x.toFixed(1)}, ${ex.z.toFixed(1)}) cut off from the trucks' side of the pit`);
    }
    last = ex.phase;
    for (const e of w.list) {
      if (e.kind !== 'dumpTruck' || seen.has(e.id) && e.state === 'loading') continue;
      const tr = e as DumpTruck;
      if (tr.state !== 'loading') { seen.delete(tr.id); continue; }
      seen.add(tr.id); loads++;
      if (pit.spots[ex.id]?.lined) lined++;
    }
    // the trucks' own lane is still their ground while the first is dug
    if (laneVol(first) > 1) assert.ok(laneVol(own) > own0 - 0.5, `the trucks' lane dug (${(own0 - laneVol(own)).toFixed(1)} m³) before the first lane is done`);
  }
  assert.ok(started, 'pit A never started');
  assert.ok(stands.length >= 8, `only ${stands.length} stands in 24 hours`);
  // along its lane it only moves back toward the edge the trucks come in over
  const onFirst = stands.filter((s) => s.lane === first && s.inLane);
  for (let k = 1; k < onFirst.length; k++) assert.ok(onFirst[k].a <= onFirst[k - 1].a + 0.6, `moved on into the lane, not back: ${onFirst.map((s) => s.a.toFixed(1)).join(' -> ')}`);
  assert.ok(loads >= 15, `only ${loads} trucks loaded`);
  assert.ok(lined >= loads * 0.85, `${loads - lined} of ${loads} trucks loaded at a spot not lined up`);
});

test('pit B, trucks turning round in it: bands from the far side back, never dug behind the stand; every stand has a way off', () => {
  const w = greenfield(NO_CREW);
  const pit = w.earth.pits.B, ex = excavator(w);
  assert.ok(pit.shallow && !pit.lanes, 'pit B is dug in bands');
  // (how far in from the entrance, along the pit's dig axis)
  const along = (x: number, z: number) => x * pit.retX + z * pit.retZ;
  let last = '', stands = 0, boxed = false, lastDv = -1, buckets = 0, sa = 0;
  for (let s = 0; s < 8 * STEPS_PER_HOUR; s++) {
    w.step();
    if (!digging(w, ex, 'B')) continue;
    if (ex.wait === 'boxed') boxed = true;
    // each bucket from ahead of the stand (farther from the entrance), never from behind it
    if (ex.phase === 'select' || last === 'select') sa = along(ex.x, ex.z);
    if (ex.dv >= 0 && ex.dv !== lastDv && ex.phase !== 'select') {
      const c = cellXZ(ex.dv), a = along(c.x, c.z);
      assert.ok(a >= sa - 1.6, `bucket ${buckets} at (${c.x}, ${c.z}) behind the stand (${ex.x.toFixed(1)}, ${ex.z.toFixed(1)}): ${(sa - a).toFixed(1)} m back`);
      buckets++;
    }
    lastDv = ex.dv;
    if (ex.phase === 'select' && last === 'travel') {
      stands++;
      assert.ok(w.nav.find(ex.x, ex.z, pit.entry.x, pit.entry.z, 2, 14000), `stand (${ex.x.toFixed(1)}, ${ex.z.toFixed(1)}) with no way off to the pit entry (an island of its own digging)`);
    }
    last = ex.phase;
  }
  assert.ok(stands >= 3, `only ${stands} stands in 8 hours`);
  assert.ok(buckets >= 40, `only ${buckets} buckets in 8 hours`);
  assert.ok(!boxed, 'the excavator boxed itself in');
});

test('boxed in by cuts too steep all round: it keeps the job, waits with a reason, then climbs down once and digs on', () => {
  const w = greenfield(NO_CREW);
  const ex = excavator(w);
  for (let s = 0; s < STEPS_PER_HOUR && !(digging(w, ex, 'B') && ex.phase === 'toDig'); s++) w.step();
  assert.ok(digging(w, ex, 'B'), 'the excavator never started on pit B');
  // everything within reach of anywhere it can get to dug out, and round the floor it stands on a cut 2 m deep all the
  // way round (1.1–1.4 m across a cell: too steep for it, not too steep to climb down)
  const pit = w.earth.pits.B, cx = ex.x, cz = ex.z, T = w.terrain;
  for (const i of pit.verts) {
    const c = cellXZ(i), d = Math.max(Math.abs(c.x - cx), Math.abs(c.z - cz));
    if (d > 3 && d <= 4) T.h[i] = -2.0;
    else if (d <= 3 || Math.hypot(c.x - cx, c.z - cz) < 12) T.h[i] = T.floor[i];
  }
  T.markDirty(Math.floor(cx - 14 - LOT.x0), Math.floor(cz - 14 - LOT.z0), Math.ceil(cx + 14 - LOT.x0), Math.ceil(cz + 14 - LOT.z0));
  w.nav.syncTerrain();
  assert.equal(w.nav.find(cx, cz, pit.entry.x, pit.entry.z, 2), null, 'not boxed in: the test ground leaves it a way off');
  const task = ex.taskId;
  let boxedAt = -1, climbedAt = -1;
  for (let s = 0; s < 20 * 60 * 20 && climbedAt < 0; s++) {
    w.step();
    assert.equal(ex.taskId, task, 'it dropped its dig task while boxed in');
    if (ex.wait === 'boxed' && boxedAt < 0) boxedAt = w.t;
    if ((w.stats.n('excClimb') ?? 0) > 0) climbedAt = w.t;
  }
  assert.ok(boxedAt >= 0, 'it never waited as boxed in');
  assert.ok(climbedAt >= 0, 'it never climbed out');
  assert.ok(climbedAt - boxedAt >= 59 && climbedAt - boxedAt < 75, `climbed out ${(climbedAt - boxedAt).toFixed(1)} s after it was boxed in (60 s)`);
  assert.equal(w.nav.climb, false, 'the climbing search was left on');
  for (let s = 0; s < 60 * 20 && Math.max(Math.abs(ex.x - cx), Math.abs(ex.z - cz)) < 4.5; s++) w.step();
  assert.ok(Math.max(Math.abs(ex.x - cx), Math.abs(ex.z - cz)) >= 4.5, `still on the ground it was boxed in on: (${ex.x.toFixed(1)}, ${ex.z.toFixed(1)})`);
  assert.equal(w.stats.n('excClimb'), 1, 'it climbed more than once');
  assert.equal(ex.taskId, task, 'it lost its dig task climbing out');
});
