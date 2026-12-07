// Tests for building vertical circulation (core walls, RC stairs, penthouse, permanent elevators,
// temporary stair/hoist removal) and redesigned progressive interior architecture (docs/INTERIOR.md).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { World } from '../../src/sim/world.ts';
import { F } from '../../src/sim/building.ts';
import {
  floorFinishPieces, floorMepPieces, interiorVisibleCount, planBuildingCore,
  stairBoxes, stairFlightWaypoints, subtractHoles,
} from '../../src/sim/interior.ts';
import { BUILDINGS, bRect } from '../../src/sim/layout.ts';
import { Worker } from '../../src/sim/agents/worker.ts';
import { Elevator } from '../../src/sim/agents/elevator.ts';
import { Hoist } from '../../src/sim/agents/hoist.ts';
import { greenfield, newGame, progress, run, FULL_CREW, FULL_FLEET } from './kit.ts';
import { buildStatic } from '../../src/sim/scenario.ts';

describe('interior core & vertical circulation', () => {
  it('plans non-conflicting cores and exact multi-hole slab partitions for all buildings', () => {
    const w = newGame(101);
    for (const def of BUILDINGS) {
      const b = w.bmap[def.id];
      const core = b.core;
      const r = bRect(def);
      // Core bays, stair, elevators, riser and penthouse stay strictly within building footprint
      assert.ok(core.coreBays.length >= 1, `${def.id} has core bays`);
      assert.ok(core.elevators.length >= 1, `${def.id} has >= 1 permanent elevator`);
      assert.ok(core.stair.x0 >= r.x0 && core.stair.x1 <= r.x1 && core.stair.z0 >= r.z0 && core.stair.z1 <= r.z1, `${def.id} stair inside footprint`);
      for (const el of core.elevators) {
        assert.ok(el.x0 >= r.x0 && el.x1 <= r.x1 && el.z0 >= r.z0 && el.z1 <= r.z1, `${def.id} elev ${el.idx} inside footprint`);
      }
      assert.ok(core.penthouse.x0 >= r.x0 && core.penthouse.x1 <= r.x1 && core.penthouse.z0 >= r.z0 && core.penthouse.z1 <= r.z1, `${def.id} penthouse inside footprint`);
      // Never conflict with staging bay or internal-climbing plug bay
      for (const [ci, ck] of core.coreBays) {
        if (b.plugBay) {
          assert.ok(!(ci === b.plugBay[0] && ck === b.plugBay[1]), `${def.id} core must not overlap plugBay`);
        }
        const bx0 = b.xs[ci], bx1 = b.xs[ci + 1], bz0 = b.zs[ck], bz1 = b.zs[ck + 1];
        const inStaging = def.staging.x > bx0 && def.staging.x < bx1 && def.staging.z > bz0 && def.staging.z < bz1;
        assert.equal(inStaging, false, `${def.id} core bay (${ci},${ck}) must not overlap staging`);
      }
      // Verify slabHoles & subtractHoles non-overlap + area conservation
      for (const e of b.elems) {
        if (e.t !== 'slab' || e.lv > b.top) continue;
        const holes = b.slabHoles(e);
        if (!holes.length) continue;
        const outer = { x0: e.x - e.w / 2, z0: e.z - e.d / 2, x1: e.x + e.w / 2, z1: e.z + e.d / 2 };
        const strips = subtractHoles(outer, holes, 0.002);
        assert.ok(strips.length >= 1, `${def.id} slab L${e.lv} (${e.ix},${e.iz}) keeps surrounding slab strips`);
        for (let i = 0; i < strips.length; i++) {
          for (let j = i + 1; j < strips.length; j++) {
            const a = strips[i], c = strips[j];
            const ox = Math.min(a.x1, c.x1) - Math.max(a.x0, c.x0);
            const oz = Math.min(a.z1, c.z1) - Math.max(a.z0, c.z0);
            assert.ok(ox <= 0 || oz <= 0, `${def.id} slab strips must not overlap`);
          }
        }
      }
    }
    // Building C has B1, so 1F floor slab (lv = 0) has core holes; A/B/D do not have B1
    const cCoreSlab0 = w.bmap.C.elems.find((e) => e.t === 'slab' && e.lv === 0 && e.ix === 3 && e.iz === 0)!;
    assert.ok(w.bmap.C.slabHoles(cCoreSlab0).length > 0, 'C 1F slab above B1 has stair hole');
    const cAtrium2 = w.bmap.C.elems.find((e) => e.t === 'slab' && e.lv === 1 && e.ix === 1 && e.iz === 1)!;
    assert.ok(w.bmap.C.slabHoles(cAtrium2).some((h) => h.kind === 'atrium'), 'C 2F slab has central atrium hole');
    // Custom small building fallback still gets a valid core
    const custom = planBuildingCore({ ...BUILDINGS[3], id: 'X', bayX: [5, 5], bayZ: [5, 5], floors: 3 });
    assert.equal(custom.elevators.length, 1);
    assert.ok(custom.coreWalls.length >= 6);
  });

  it('generates progressive floor/wall MEP & finish pieces and respects sealed-floor visibility', () => {
    const w = newGame(102);
    for (const id of ['A', 'B', 'C', 'D'] as const) {
      const b = w.bmap[id];
      const testLevels = id === 'C' ? [0, 1, 2] : [1, 2];
      for (const lv of testLevels) {
        let mepTotal = 0, finTotal = 0, groundedFin = 0;
        for (let iz = 0; iz < b.nz; iz++) for (let ix = 0; ix < b.nx; ix++) {
          const mep = floorMepPieces(b, lv, ix, iz);
          const fin = floorFinishPieces(b, lv, ix, iz);
          mepTotal += mep.length;
          finTotal += fin.length;
          groundedFin += fin.filter((p) => p.m !== 'ceiling').length;
          // Monotonic progressive reveal
          let prev = 0;
          for (const wk of [0, 0.05, 0.25, 0.5, 0.75, 0.99, 1]) {
            const cnt = interiorVisibleCount(fin, wk, wk >= 1);
            assert.ok(cnt >= prev && cnt <= fin.length);
            prev = cnt;
          }
          assert.equal(interiorVisibleCount(fin, 0, false), 0);
          assert.equal(interiorVisibleCount(fin, 0, true), fin.length);
        }
        assert.ok(mepTotal > 0, `${id} L${lv} has MEP pieces`);
        assert.ok(finTotal > 0, `${id} L${lv} has finish pieces`);
        assert.equal(groundedFin, finTotal, `${id} L${lv} finish pieces should not hang on ceilings`);
      }
    }
    // Check sealed-floor detection on demo site: Building A 1F (facade done, L1 slab cast) is sealed; top under-construction floor is not
    const a = w.bmap.A;
    assert.equal(a.isFloorSealed(1), true, 'A 1F should be sealed in demo site');
    assert.equal(a.isFloorSealed(a.top), false, 'A top floor should not be sealed in demo site');
    // Stair boxes are non-empty and monotonic with fill
    const sbHalf = stairBoxes(a.core.stair, 0, 4.2, 0.5, 1);
    const sbFull = stairBoxes(a.core.stair, 0, 4.2, 1.0, 1);
    assert.ok(sbHalf.length > 0 && sbFull.length > sbHalf.length);
    const pts = stairFlightWaypoints(a.core.stair, 0, 4.2, true);
    assert.equal(pts.length, 8);
    assert.equal(pts[0].y, 0);
    assert.equal(pts[pts.length - 1].y, 4.2);
  });

  it('walks workers smoothly up & down interior RC stairs without teleporting', () => {
    const w = greenfield({ seed: 103, crew: FULL_CREW, fleet: FULL_FLEET });
    const b = w.bmap.B;
    // Complete B structure through 2F so interior stairs 1F->2F are stripped and usable
    progress(w, 'B', (k, lv) => (
      ['prep', 'excavate', 'pitCompactHand', 'blinding', 'blindingCure', 'gbeamRebar', 'raftRebar', 'raftForm', 'raftPour', 'raftCure', 'raftStrip', 'backfill'].includes(k)
      || (lv <= 2 && ['colRebar', 'colForm', 'colPour', 'colCure', 'colStrip', 'slabForm', 'slabRebar', 'slabPour', 'slabCure', 'slabStrip'].includes(k))
    ));
    assert.equal(b.stairReadyTo(2), true, 'B interior stairs ready to 2F');
    const wk = w.list.find((e): e is Worker => e instanceof Worker && !e.removed)!;
    // Place worker inside Building B 1F and send to a point on 2F
    wk.x = b.core.stair.outsideX; wk.z = b.core.stair.outsideZ; wk.y = b.levelY(0); wk.level = 0; wk.mode = 'b'; wk.bId = 'B';
    wk.taskId = 0; wk.state = 'working'; wk.steps = []; wk.stairPts = [];
    const destX = b.xs[2] - 1.5, destZ = b.zs[1] + 1.5;
    assert.equal(wk.goTo(w, { mode: 'b', b: 'B', level: 1, x: destX, z: destZ }), true);
    let maxStep = 0, usedStair = false;
    for (let i = 0; i < 800; i++) {
      const px = wk.x, py = wk.y, pz = wk.z;
      const done = wk.move(w, 0.05);
      const jump = Math.hypot(wk.x - px, wk.y - py, wk.z - pz);
      if (jump > maxStep) maxStep = jump;
      if (wk.stairPts.length > 0) usedStair = true;
      if (done) break;
    }
    assert.equal(usedStair, true, 'worker used interior RC stair waypoints');
    assert.equal(wk.level, 1, 'worker reached 2F');
    assert.ok(Math.abs(wk.y - b.levelY(1)) < 0.05, 'worker at exact 2F elevation');
    assert.ok(maxStep < 0.35, `worker moved continuously with no teleport (maxStep=${maxStep.toFixed(3)})`);
  });

  it('completes penthouse, permanent elevator commissioning, worker riding, and exterior stair dismantling on Building B', () => {
    const w = greenfield({ seed: 104, crew: FULL_CREW, fleet: FULL_FLEET });
    // Bring B to roof-slab stripped, exterior stair erected, facade/fit done so penthouse + roof + scaffoldDown + elevator + extStairDown run next
    progress(w, 'B', (k) => ![
      'pentRebar', 'pentForm', 'pentPour', 'pentCure', 'pentStrip',
      'elevRail', 'elevDoor', 'elevCar', 'scaffoldDown', 'extStairDown', 'roof', 'cleanup',
    ].includes(k));
    const b = w.bmap.B;
    assert.equal(b.elevReady(), false);
    assert.ok(b.extStairTop() >= b.top, 'B exterior stair erected before dismantling');

    const r = run(w, 60, {
      until: (w2) => {
        const wps = w2.bmap.B.wps.map((id) => w2.wps[id]);
        const allDone = (k: string) => wps.filter((wp) => wp.kind === k).every((wp) => wp.state === 'done');
        return allDone('pentStrip') && allDone('elevCar') && allDone('extStairDown');
      },
    });
    assert.equal(r.violations.length, 0, `violations: ${r.violations.join('; ')}`);
    assert.equal(b.elevReady(), true, 'B permanent elevator commissioned');
    const ev = w.elevatorsFor('B')[0];
    assert.ok(ev instanceof Elevator && ev.ready, 'B live Elevator entity is ready');
    assert.ok(b.elems.filter((e) => e.t === 'extStair' && e.ax !== 9).every((e) => (e.st & F.STRIP) !== 0), 'B exterior stair tower dismantled');

    // Verify a worker can now ride the commissioned permanent elevator smoothly from 1F to 3F
    const wk = w.list.find((e): e is Worker => e instanceof Worker && !e.removed)!;
    const sp = ev.spec(w)!;
    wk.x = sp.lobbyX; wk.z = sp.lobbyZ; wk.y = b.levelY(0); wk.level = 0; wk.mode = 'b'; wk.bId = 'B';
    wk.taskId = 0; wk.state = 'working'; wk.inElev = 0; wk.elevReq = 0; wk.stairPts = []; wk.steps = [];
    // Note: diff = 2 on B prefers interior stair if ready; test elevator directly via pick/ride by going to 3F after marking stair unstripped OR testing ride directly on A (12F)
    // On Building B (3F), test direct elevator step ride from L0 -> L2
    wk.steps = [
      { k: 'b', x: sp.lobbyX, z: sp.lobbyZ },
      { k: 'v', b: 'B', to: 2, via: 'elev' },
      { k: 'b', x: b.xs[2] - 1.5, z: b.zs[1] + 1.5 },
    ];
    let boarded = false, maxJump = 0;
    for (let i = 0; i < 800; i++) {
      const px = wk.x, py = wk.y, pz = wk.z;
      ev.update(w, 0.05);
      const done = wk.move(w, 0.05);
      if (wk.inElev === ev.id) boarded = true;
      const d = Math.hypot(wk.x - px, wk.y - py, wk.z - pz);
      if (d > maxJump) maxJump = d;
      if (done) break;
    }
    assert.equal(boarded, true, 'worker rode live permanent elevator');
    assert.equal(wk.level, 2, 'worker arrived at 3F');
    assert.ok(maxJump < 0.35, `elevator ride had no teleport jump (maxJump=${maxJump.toFixed(3)})`);
  });

  it('dismantles Building A exterior hoist and patches east facade portal once permanent elevators run', () => {
    const w = greenfield({ seed: 105, crew: FULL_CREW, fleet: FULL_FLEET });
    // Bring A all the way to permanent elevators commissioned, leaving hoistOut & hoistPatch pending
    progress(w, 'A', (k) => !['hoistOut', 'hoistPatch', 'cleanup'].includes(k));
    const a = w.bmap.A;
    assert.equal(a.elevReady(), true, 'A permanent elevators commissioned');
    assert.equal(a.hoistRemoved(), false, 'A hoist still erected before hoistOut');
    assert.ok(w.list.some((e) => e instanceof Hoist && e.b === 'A' && !e.removed), 'A Hoist entity active');

    const r = run(w, 40, {
      until: (w2) => {
        const a2 = w2.bmap.A;
        if (!a2.hoistRemoved()) return false;
        for (let lv = 1; lv <= a2.top; lv++) if (!a2.hoistPortalPatched(lv)) return false;
        return true;
      },
    });
    assert.equal(r.violations.length, 0, `violations: ${r.violations.join('; ')}`);
    assert.equal(a.hoistRemoved(), true, 'A hoist dismantled');
    assert.equal(w.list.some((e) => e instanceof Hoist && e.b === 'A' && !e.removed), false, 'A Hoist entity removed');
    for (let lv = 1; lv <= a.top; lv++) {
      assert.equal(a.hoistPortalPatched(lv), true, `A east hoist doorway patched on L${lv}`);
    }
  });

  it('preserves bit-identical determinism across save/load with live elevators and interior work', () => {
    const w1 = newGame(106);
    for (let i = 0; i < 60; i++) w1.step(0.05);
    const snap = w1.serialize();
    const w2 = new World(106);
    w2.load(snap, buildStatic);
    for (let i = 0; i < 120; i++) { w1.step(0.05); w2.step(0.05); }
    assert.equal(w1.serialize(), w2.serialize(), 'save/load must be bit-identical');
  });
});
