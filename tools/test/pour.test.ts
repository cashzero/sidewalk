// Tests for paintbrush concrete pouring (src/sim/pour.ts + pump tracking + flow gating + crew following).
import test from 'node:test';
import assert from 'node:assert/strict';
import { newGame, progress, run } from './kit.ts';
import { F } from '../../src/sim/building.ts';
import { activeStrokePoints, evalPourHeight, pourCrewSpot, pourCursor, pourSpec } from '../../src/sim/pour.ts';
import { PumpTruck } from '../../src/sim/agents/trucks.ts';

test('planar pours sweep continuously in 2D serpentine, raft pours in 2 continuous layers, and all close to 100% at fill=1', () => {
  const w = newGame(20261202);
  const bA = w.bmap['A'];
  const slab = bA.elems.find((e) => e.t === 'slab')!;
  const raft = bA.elems.find((e) => e.t === 'raft')!;
  const beam = bA.elems.find((e) => e.t === 'beam')!;
  const gbeam = bA.elems.find((e) => e.t === 'gbeam')!;
  assert.ok(slab && raft && beam && gbeam, 'building A has slab, raft, beam, gbeam');

  // 1. Slab single-layer serpentine: continuous cursor + 2D X/Z sweep + partial at 0.25 + full at 1.0
  const sSpec = pourSpec(bA, slab, false)!;
  assert.equal(sSpec.layers, 1);
  assert.equal(sSpec.isLinear, false);
  let prev = pourCursor(bA, slab, 0, false)!;
  let minX = prev.x, maxX = prev.x, minZ = prev.z, maxZ = prev.z;
  let maxStep = 0;
  for (let i = 1; i <= 200; i++) {
    const c = pourCursor(bA, slab, i / 200, false)!;
    const step = Math.hypot(c.x - prev.x, c.y - prev.y, c.z - prev.z);
    if (step > maxStep) maxStep = step;
    minX = Math.min(minX, c.x); maxX = Math.max(maxX, c.x);
    minZ = Math.min(minZ, c.z); maxZ = Math.max(maxZ, c.z);
    prev = c;
  }
  assert.ok(maxStep < 0.35, `slab brush cursor moves smoothly without jumps (maxStep=${maxStep.toFixed(3)})`);
  assert.ok(maxX - minX > 3.5 && maxZ - minZ > 3.5, `slab brush sweeps both X (${(maxX - minX).toFixed(2)}) and Z (${(maxZ - minZ).toFixed(2)})`);

  // Heightfield coverage check on slab
  const covAt = (spec: NonNullable<typeof sSpec>, fill: number) => {
    const two = spec.layers === 2, pass2 = two && fill > 0.5;
    const lf = two ? (pass2 ? (fill - 0.5) * 2 : fill * 2) : fill;
    const pts = activeStrokePoints(spec.path, lf, pass2);
    let painted = 0, full = 0, halfOrMore = 0, total = 0;
    for (let iz = 0; iz <= 16; iz++) for (let ix = 0; ix <= 16; ix++) {
      const lx = -spec.w / 2 + (spec.w * ix) / 16;
      const lz = -spec.d / 2 + (spec.d * iz) / 16;
      const r = evalPourHeight(spec, fill, pts, lx, lz);
      total++;
      if (r.cov > 0.5) painted++;
      if (r.h >= spec.h * 0.48) halfOrMore++;
      if (r.h >= spec.h * 0.96) full++;
    }
    return { painted: painted / total, halfOrMore: halfOrMore / total, full: full / total };
  };

  const s25 = covAt(sSpec, 0.25);
  assert.ok(s25.painted > 0.15 && s25.painted < 0.55, `slab at 25% is partially painted (${(s25.painted * 100).toFixed(0)}%)`);
  const s100 = covAt(sSpec, 1.0);
  assert.equal(s100.full, 1, 'slab at 100% reaches full height across 100% of bay');

  // 2. Raft two-layer serpentine: zero jump at fill=0.5 handoff, half height at 0.5, full at 1.0
  const rSpec = pourSpec(bA, raft, false)!;
  assert.equal(rSpec.layers, 2);
  const beforeHalf = pourCursor(bA, raft, 0.495, false)!;
  const afterHalf = pourCursor(bA, raft, 0.505, false)!;
  const handoffXZ = Math.hypot(afterHalf.x - beforeHalf.x, afterHalf.z - beforeHalf.z);
  assert.ok(handoffXZ < 0.45, `raft layer 1→2 handoff is continuous in XZ (d=${handoffXZ.toFixed(3)})`);
  assert.ok(afterHalf.y > beforeHalf.y + 0.2, 'raft hose rises from layer 1 to layer 2');
  const r50 = covAt(rSpec, 0.5);
  assert.equal(r50.halfOrMore, 1, 'raft at 50% covers 100% of bay to at least bottom-half thickness');
  assert.equal(r50.full, 0, 'raft at 50% is not yet full thickness');
  const r75 = covAt(rSpec, 0.75);
  assert.ok(r75.full > 0.2 && r75.full < 0.8, `raft at 75% has partial top layer (${(r75.full * 100).toFixed(0)}%)`);
  const r100 = covAt(rSpec, 1.0);
  assert.equal(r100.full, 1, 'raft at 100% reaches full thickness across 100% of bay');

  // 3. Blinding, beam, and ground beam close to 100% cleanly
  for (const [el, bl, label] of [[raft, true, 'raft blinding'], [beam, false, 'beam'], [gbeam, false, 'gbeam'], [gbeam, true, 'gbeam blinding']] as const) {
    const sp = pourSpec(bA, el, bl)!;
    const c100 = covAt(sp, 1.0);
    assert.equal(c100.full, 1, `${label} at 100% reaches full thickness everywhere`);
  }
});

test('live pour pauses flow while boom transitions, sweeps across bays, and pour crew tracks the brush cursor', () => {
  const w = newGame(20261202);
  // Advance Building B right up to raftPour so the boom-mode 2-layer raft pour begins immediately
  progress(w, 'B', (k) => k === 'raftRebar' || k === 'raftForm');
  let sawBoomPour = false;
  let sawTransitionPause = false;
  let maxSpanX = 0, maxSpanZ = 0;
  let crewChecks = 0;
  const bayRanges = new Map<string, { minX: number; maxX: number; minZ: number; maxZ: number }>();

  const rep = run(w, 36, {
    until: () => {
      for (const k in w.logistics.jobs) {
        const job = w.logistics.jobs[k];
        if (job.state !== 'active') continue;
        const pump = job.pump ? (w.ent(job.pump) as PumpTruck | undefined) : undefined;
        if (!pump || !job.pumpReady) continue;
        const tgt = w.logistics.pourTarget(job);
        if (!tgt) continue;

        // Hard invariant: boom-mode pump only flows when positioned at the current pour target
        if (pump.line === 0) {
          if (pump.flow > 0) {
            sawBoomPour = true;
            assert.ok(pump.atPourTarget(tgt), `pump flowed while not at target (boomRoute=${pump.boomRoute})`);
          } else if (job.waitReason === '' && !pump.atPourTarget(tgt)) {
            sawTransitionPause = true;
          }
        }

        const b = w.bmap[job.b];
        const e = b.elems[job.elems[Math.min(job.cur, job.elems.length - 1)]];
        if (e && (e.t === 'raft' || e.t === 'slab') && pump.flow > 0) {
          const bk = `${job.id}:${e.id}:${job.blinding ? 'b' : 'c'}`;
          const rec = bayRanges.get(bk) ?? { minX: tgt.x, maxX: tgt.x, minZ: tgt.z, maxZ: tgt.z };
          rec.minX = Math.min(rec.minX, tgt.x); rec.maxX = Math.max(rec.maxX, tgt.x);
          rec.minZ = Math.min(rec.minZ, tgt.z); rec.maxZ = Math.max(rec.maxZ, tgt.z);
          bayRanges.set(bk, rec);
          maxSpanX = Math.max(maxSpanX, rec.maxX - rec.minX);
          maxSpanZ = Math.max(maxSpanZ, rec.maxZ - rec.minZ);

          // Crew target stays inside building footprint, separated (>= 0.8 m), and near active brush cursor
          const spots: Array<{ x: number; z: number }> = [];
          for (let ci = 0; ci < 3; ci++) {
            const spot = pourCrewSpot(b, e, job.blinding ? e.bFill : e.fill, !!job.blinding, ci);
            if (spot) {
              assert.ok(spot.x >= b.rect.x0 + 0.5 && spot.x <= b.rect.x1 - 0.5, 'crew X inside building');
              assert.ok(spot.z >= b.rect.z0 + 0.5 && spot.z <= b.rect.z1 - 0.5, 'crew Z inside building');
              assert.ok(Math.hypot(spot.x - tgt.x, spot.z - tgt.z) < 3.4, 'crew tracks near brush nozzle');
              for (const prevSpot of spots) {
                assert.ok(Math.hypot(spot.x - prevSpot.x, spot.z - prevSpot.z) >= 0.75, 'pour crew members stay separated');
              }
              spots.push(spot);
              crewChecks++;
            }
          }
        }
      }
      // Verify finished paint-pour elements have F.CONC / F.BLIND cleanly set
      for (const b of w.buildings) {
        for (const e of b.elems) {
          if (e.t === 'raft' || e.t === 'slab') {
            if (e.st & F.CONC) assert.ok(e.fill >= 0.999, 'F.CONC implies full fill');
          }
        }
      }
      return w.findWP('B', 'raftPour')?.state === 'done';
    },
  });

  assert.equal(rep.violations.length, 0, `no invariant violations: ${rep.violations.join('; ')}`);
  assert.equal(rep.stuck.length, 0, `no deadlocks: ${rep.stuck.join('; ')}`);
  assert.ok(sawBoomPour, 'observed boom-mode concrete pouring');
  assert.ok(sawTransitionPause, 'observed flow pausing cleanly while boom transitioned between elements');
  assert.ok(maxSpanX > 2.5 && maxSpanZ > 2.5, `live hose swept across 2D bay (spanX=${maxSpanX.toFixed(2)}, spanZ=${maxSpanZ.toFixed(2)})`);
  assert.ok(crewChecks > 20, `verified pour crew tracking cursor (${crewChecks} samples)`);
});
