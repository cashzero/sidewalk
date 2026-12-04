// Tests for paintbrush concrete pouring (src/sim/pour.ts + pump tracking + flow gating + crew following).
import test from 'node:test';
import assert from 'node:assert/strict';
import { newGame, progress, run, fmt } from './kit.ts';
import { F, WPS } from '../../src/sim/building.ts';
import { DECK_EMPTY, deckHold, deckLoad, landingElems } from '../../src/sim/landing.ts';
import { activeStrokePoints, evalPourHeight, pourCrewSpot, pourCursor, pourSpec } from '../../src/sim/pour.ts';
import { SIM_DT } from '../../src/sim/config.ts';
import { PumpTruck } from '../../src/sim/agents/trucks.ts';
import { Worker } from '../../src/sim/agents/worker.ts';
import { pourPipelineRoute } from '../../src/render/models/pumpPipeline.ts';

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

test('stationary pipeline only moves when operated by a pour worker, stays continuous, and keeps a fixed riser', () => {
  const w = newGame(20261202);
  const b = w.bmap['A'];
  const cols = b.elems.filter((e) => e.t === 'col' && e.lv === 6).slice(0, 3);
  assert.ok(cols.length >= 2, 'building A has multiple columns on level 6');
  const pump = w.list.find((e) => e instanceof PumpTruck)!;
  const pose = w.logistics.zonePose(b.def.pumpStation)!;
  pump.x = pose.x; pump.z = pose.z; pump.yaw = pose.yaw; pump.out = 1; pump.line = 1; pump.ly = -1e9;
  pump.phase = 'serve';
  const job = {
    id: 998, wp: 0, b: 'A', station: b.def.pumpStation, mixStation: b.def.mixerStation,
    elems: cols.map((c) => c.id), cur: 0, need: 10, ordered: 10, poured: 0,
    pump: pump.id, pumpReady: true, mixers: [], crewTasks: [] as number[],
    state: 'active' as 'active' | 'done', lastDispatch: 0, waitReason: '', lvl: 5,
  };
  w.logistics.jobs[job.id] = job;
  const task = w.tasks.add(w, { type: 'pour', prio: 9, kinds: ['pump'], x: pose.x, z: pose.z, zone: 'A', b: 'A', label: 'col pour', d: { job: job.id } });
  pump.taskId = task.id; task.agent = pump.id;

  // Initialize on column 0
  const p0 = w.logistics.pourTarget(job)!;
  pump.update(w, SIM_DT);
  assert.ok(pump.atPourTarget(p0), 'nozzle starts positioned on column 0');
  assert.ok(Math.hypot(pump.lx - p0.x, pump.ly - p0.y, pump.lz - p0.z) < 0.01);

  // Advance to column 1 with NO worker operating the pipe: nozzle must NOT move on its own
  job.cur = 1;
  const p1 = w.logistics.pourTarget(job)!;
  const sep = Math.hypot(p1.x - p0.x, p1.y - p0.y, p1.z - p0.z);
  assert.ok(sep > 2, `columns are separated (d=${sep.toFixed(2)})`);
  assert.equal(pump.atPourTarget(p1), false, 'atPourTarget is false immediately after advancing to next column');
  for (let i = 0; i < 20; i++) pump.update(w, SIM_DT);
  assert.ok(Math.hypot(pump.lx - p0.x, pump.ly - p0.y, pump.lz - p0.z) < 1e-6, 'pipe does not move without an operator');

  // Place a pour-crew worker on the floor 3 m away: worker walks to grab the pipe, then carries it to column 1
  const op = new Worker();
  op.trade = 'concrete';
  w.add(op);
  op.onSite = true; op.mode = 'b'; op.bId = 'A'; op.level = 5;
  op.x = Math.min(b.rect.x1 - 1, Math.max(b.rect.x0 + 1, p0.x + 2.5));
  op.z = Math.min(b.rect.z1 - 1, Math.max(b.rect.z0 + 1, p0.z - 2.5));
  op.updateY(w);
  const ct = w.tasks.add(w, { type: 'pourCrew', prio: 9, kinds: ['worker'], trade: 'concrete', x: op.x, z: op.z, zone: 'A', b: 'A', label: '混凝土澆置作業', d: { job: job.id, k: 0 } });
  ct.agent = op.id; ct.state = 'executing'; op.taskId = ct.id; op.state = 'task'; op.phase = 'pour';
  job.crewTasks.push(ct.id);

  let prev = { x: pump.lx, y: pump.ly, z: pump.lz };
  let steps = 0;
  let movedSteps = 0;
  let maxStep = 0;
  let sawHosePose = false;
  while (!pump.atPourTarget(p1) && steps < 400) {
    op.update(w, SIM_DT);
    pump.update(w, SIM_DT);
    const step = Math.hypot(pump.lx - prev.x, pump.ly - prev.y, pump.lz - prev.z);
    if (step > 1e-5) {
      movedSteps++;
      const dOp = Math.hypot(op.x - pump.lx, op.z - pump.lz);
      assert.ok(dOp <= 1.45, `operator stays beside moving pipe (d=${dOp.toFixed(2)})`);
      if (op.anim === 'hose' || op.anim === 'hoseHigh') sawHosePose = true;
    }
    if (step > maxStep) maxStep = step;
    prev = { x: pump.lx, y: pump.ly, z: pump.lz };
    steps++;
  }
  assert.ok(pump.atPourTarget(p1), 'nozzle arrived at column 1 with operator');
  assert.ok(movedSteps > 15, `relocation took multiple ticks instead of teleporting (movedSteps=${movedSteps})`);
  assert.ok(maxStep <= 1.50 * SIM_DT + 1e-4, `nozzle moved continuously without jumping (maxStep=${maxStep.toFixed(4)})`);
  assert.ok(sawHosePose, 'operator displayed hose-handling pose while moving the pipe');

  // Vertical riser anchor stays fixed across different columns on the same floor
  const start = {
    x: pose.x + 4.45 * Math.cos(pose.yaw) - 4.58 * Math.sin(pose.yaw),
    y: w.groundY(pose.x, pose.z) + 0.15,
    z: pose.z - 4.45 * Math.sin(pose.yaw) - 4.58 * Math.cos(pose.yaw),
  };
  const r0 = pourPipelineRoute(w, 'A', start, p0)!;
  const r1 = pourPipelineRoute(w, 'A', start, p1)!;
  assert.ok(r0 && r1, 'routes exist for both columns');
  const riserOf = (pts: typeof r0) => pts.find((p, i) => i > 0 && p.x === pts[i - 1].x && p.z === pts[i - 1].z && Math.abs(p.y - pts[i - 1].y) > 2)!;
  const s0 = riserOf(r0), s1 = riserOf(r1);
  assert.ok(s0 && s1, 'both routes include an exterior vertical riser');
  assert.equal(s0.x, s1.x, 'riser X stays fixed across columns');
  assert.equal(s0.z, s1.z, 'riser Z stays fixed across columns');
  assert.equal(s0.y, s1.y, 'riser top Y stays fixed across columns');
});

test('a flat pour starts only on a cleared deck, and nothing is landed on the deck until its concrete has set', () => {
  // the demo site's B raft: the raft rebar crew leaves bars over on the landing on the raft (stg:B:0); they used to be
  // poured round (the bundle then lay on top of the fresh concrete)
  const w = newGame();
  const FLAT = new Set(['blinding', 'raftPour', 'slabPour']);
  const bad: string[] = [];
  const started = new Set<number>(), clearing = new Set<string>();
  let raftCured = false;
  const rep = run(w, 14, {
    until: () => {
      for (const t of w.tasks.list()) if (t.label.startsWith('清空澆置面')) clearing.add(t.label);
      for (const b of w.buildings) for (const id of b.wps) {
        const wp = w.wps[id];
        if (!FLAT.has(wp.kind)) continue;
        const st = w.inv.stores[`stg:${b.id}:${WPS[wp.kind].stand(wp.lv, b.base, b.top)}`];
        if (!st || !landingElems(b, st.level).deck.some((i) => wp.items.includes(i))) continue;
        const hold = deckHold(w, st);
        if (wp.state === 'active' && !started.has(id)) started.add(id);
        if ((wp.state === 'active' || hold === 'setting') && deckLoad(w, st) > DECK_EMPTY && bad.length < 5)
          bad.push(`${b.id} ${wp.kind} lv${wp.lv} z${wp.zn} (${wp.state}, ${hold}): ${deckLoad(w, st).toFixed(2)} on the landing`);
      }
      raftCured = w.findWP('B', 'raftCure')?.state === 'done';
      return raftCured;
    },
  });
  assert.equal(fmt(rep), '');
  assert.deepEqual(bad, [], 'material on a deck being poured or setting');
  assert.ok(raftCured, 'B raft poured and cured within the run');
  assert.ok([...clearing].some((l) => l.includes('鋼筋')), `the rebar left over on B's raft was taken off first (${[...clearing].join(', ') || 'no clearing'})`);
});
