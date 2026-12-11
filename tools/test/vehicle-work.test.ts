import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { Euler, Group, Matrix4, Object3D, Quaternion, Vector3, type InstancedBufferGeometry, type InstancedMesh, type Mesh } from 'three';
import { cargoSlingPoints, cargoSlings } from '../../src/render/models/cargoSling.ts';
import { mixerWashPose } from '../../src/render/models/mixerWash.ts';
import { pourPipelineRoute } from '../../src/render/models/pumpPipeline.ts';
import { truckTieDowns } from '../../src/render/models/truckTieDowns.ts';
import { poseMixerChute } from '../../src/render/models/mixerAsset.ts';
import { BED, CRANE_HOOK, FORK_REACH, STAGE_SLOTS, UNIT_GEOM, craneLoadDrop, padUnit } from '../../src/sim/cargo.ts';
import { LOT, MATERIALS, SIM_DT } from '../../src/sim/config.ts';
import { angleDiff } from '../../src/core/math.ts';
import { EXCAVATOR, excavatorIk, excavatorTooth, excavatorToothLink } from '../../src/sim/earthmoverGeometry.ts';
import { Flatbed, Forklift, Mixer } from '../../src/sim/agents/trucks.ts';
import { MobileCrane, TowerCrane, liftPoint } from '../../src/sim/agents/cranes.ts';
import { LANDING_HX, LANDING_HZ } from '../../src/sim/landing.ts';
import { PAD_SIZE } from '../../src/sim/layout.ts';
import { newGame } from '../../src/sim/scenario.ts';
import { pipeObstructed } from '../../src/sim/skyline.ts';
import { CW, Terrain } from '../../src/sim/terrain.ts';

test('each material is held by two continuous basket slings with overhead clearance', () => {
  for (const material of MATERIALS) {
    for (const count of [1, UNIT_GEOM[material].layers]) {
      const points = cargoSlingPoints(material, count);
      assert.equal(points.length, 12);
      for (const start of [0, 6]) {
        assert.ok(Math.abs(points[start].x) < UNIT_GEOM[material].len / 2);
        assert.equal(points[start + 2].y, points[start + 5].y);
        assert.ok(points[start + 2].y < 0 && points[start + 2].z < 0 && points[start + 5].z > 0);
        assert.equal(points[start].z, -points[start + 3].z);
      }
      const parent = new Group(), load = new Group(); parent.add(load);
      const lines = cargoSlings(load, -0.32, 1.6);
      lines.setLoad(material, count);
      lines.setProgress(0.20);
      lines.update();
      const shown = () => Array.from({ length: lines.ropes.slots }, (_, i) => lines.ropes.shown(i));
      assert.equal(lines.ropes.slots, 14);
      const visAt20 = shown();
      assert.ok(visAt20.slice(1, 6).some(Boolean), 'sling 1 begins wrapping around the cargo first');
      assert.ok(!visAt20[0] && !visAt20[6], 'sling 1 upper legs stay unhooked until the cradle is wrapped');
      assert.ok(visAt20.slice(7).every((v) => !v), 'sling 2 waits before wrapping');
      lines.setProgress(1);
      lines.update();
      assert.ok(load.position.y + points[0].y < -1);
      assert.ok(lines.group.visible && shown().filter(Boolean).length >= 10);
      assert.ok(lines.ropes.shown(0) && lines.ropes.shown(6) && lines.ropes.shown(7) && lines.ropes.shown(13), 'all 4 upper legs hooked at progress=1');
      // the 14 ropes are one draw call, with as many instances as are shown
      const drawn = lines.group.children.filter((c) => c.visible) as Mesh[];
      assert.equal(drawn.length, 1);
      assert.equal((drawn[0].geometry as InstancedBufferGeometry).instanceCount, shown().filter(Boolean).length);
      lines.setLoad(undefined, 0);
      assert.ok(!lines.group.visible);
    }
  }
});

test('two tie-down ratchets release then reel their visible bands clear of the bed', () => {
  const straps = truckTieDowns();
  straps.setCargo('formwork', 3);
  // the webbing and the ratchets are one instanced mesh each, whatever the number of bands
  const webbing = straps.root.getObjectByName('tie_down_webbing') as InstancedMesh, ratchets = straps.root.getObjectByName('tie_down_ratchets') as InstancedMesh;
  assert.deepEqual(straps.root.children.map((c) => c.name).sort(), ['tie_down_ratchets', 'tie_down_webbing']);
  const m = new Matrix4(), p = new Vector3(), q = new Quaternion(), sc = new Vector3();
  /** How far the first band's ratchet handle is swung (instance 1: the handle of band 0). */
  const swing = () => { ratchets.getMatrixAt(1, m); m.decompose(p, q, sc); return new Euler().setFromQuaternion(q).z; };
  straps.pose(0);
  assert.ok(Math.abs(swing()) < 1e-6);
  const all = webbing.count;
  assert.equal(all, 6, 'two bands of three runs over the one stack');
  assert.equal(ratchets.count, 4, 'a base and a handle a band');
  // strapped down, a band goes from the bed's one edge over the load to the other
  const ends: Vector3[] = [];
  for (let i = 0; i < 3; i++) { webbing.getMatrixAt(i, m); m.decompose(p, q, sc); const half = new Vector3(0, sc.y / 2, 0).applyQuaternion(q); ends.push(p.clone().sub(half), p.clone().add(half)); }
  assert.ok(Math.min(...ends.map((e) => e.x)) < -1.15 && Math.max(...ends.map((e) => e.x)) > 1.15, 'edge to edge');
  assert.ok(Math.max(...ends.map((e) => e.y)) > UNIT_GEOM.formwork.h, 'over the top of the load');
  straps.pose(0.23);
  assert.ok(swing() < -1.2);
  straps.pose(0.60);
  const part = webbing.count;
  straps.pose(1);
  const stowed = webbing.count;
  assert.ok(stowed < part && part < all);
  assert.ok(!webbing.visible, 'nothing is drawn once the webbing is reeled in');
  // a longer load takes more bands: still two meshes
  straps.setCargo('formwork', UNIT_GEOM.formwork.layers * 3);
  assert.equal(straps.root.children.length, 2);
  assert.ok((straps.root.getObjectByName('tie_down_webbing') as InstancedMesh).count >= 6);
  straps.setCargo(undefined, 0);
  assert.ok(straps.root.children.every((c) => !c.visible), 'no load, no bands');
});

test('stationary pump line extends from the truck, rises outside the building and ends at the active pour', () => {
  const w = newGame(), b = w.bmap.B;
  const station = w.logistics.zonePose(b.def.pumpStation)!;
  const start = { x: station.x + 4.45 * Math.cos(station.yaw) - 4.58 * Math.sin(station.yaw), y: 0.15,
                  z: station.z - 4.45 * Math.sin(station.yaw) - 4.58 * Math.cos(station.yaw) };
  const p = b.elems.find((e) => e.t === 'slab' && e.lv === 3)!;
  const target = { x: p.x, y: b.levelY(p.lv), z: p.z };
  const route = pourPipelineRoute(w, b.id, start, target);
  assert.ok(route && route.length > 8);
  assert.deepEqual(route[0], start);
  assert.deepEqual(route.at(-1), { ...target, y: target.y + 0.12 });
  assert.ok(route.some((p, i) => i > 0 && p.x === route[i - 1].x && p.z === route[i - 1].z
    && Math.abs(p.y - route[i - 1].y) > 2 &&
    (p.x < b.rect.x0 || p.x > b.rect.x1 || p.z < b.rect.z0 || p.z > b.rect.z1)));
  for (const [id, floor] of [['A', 6], ['B', 1], ['C', 0], ['D', 1]] as const) {
    const building = w.bmap[id], pose = w.logistics.zonePose(building.def.pumpStation)!;
    const feed = { x: pose.x + 4.45 * Math.cos(pose.yaw) - 4.58 * Math.sin(pose.yaw),
                   y: w.groundY(pose.x, pose.z) + 0.15,
                   z: pose.z - 4.45 * Math.sin(pose.yaw) - 4.58 * Math.cos(pose.yaw) };
    const slab = building.elems.find((e) => e.lv === floor && e.t === 'slab')!;
    const pipe = pourPipelineRoute(w, id, feed, { x: slab.x, y: building.levelY(floor), z: slab.z });
    assert.ok(pipe, `${id} can install a pipe to the work face`);
    for (let i = 2; i < pipe.length - 1; i++) {
      const a = pipe[i - 1], b = pipe[i];
      const n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z) / 0.13));
      for (let j = 0; j <= n; j++) {
        const t = j / n;
        assert.ok(!pipeObstructed(w, a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t, a.z + (b.z - a.z) * t, 0.088));
      }
    }
  }
});

test('mixer secures the delivery chute, rinses and reverses the drum before leaving', () => {
  const w = newGame(), mixer = new Mixer();
  mixer.phase = 'wash'; mixer.state = 'washout'; mixer.chute = 1;
  const phases = new Set<string>();
  let forward = 0, reverse = 0;
  for (let i = 0; i < 173 && mixer.phase === 'wash'; i++) {
    mixer.update(w, SIM_DT);
    const rinse = mixerWashPose(mixer.j[5]);
    if (rinse.spray > 0.5) {
      assert.equal(mixer.chute, 0);
      const chute = new Object3D(), extension = new Object3D();
      poseMixerChute(chute, extension, mixer.chute, mixer.j[5]);
      assert.ok(chute.rotation.x > -1.3 && extension.rotation.x > 3);
      phases.add('spray'); forward = Math.max(forward, mixer.drumV);
    }
    if (rinse.drain > 0.5) { phases.add('drain'); reverse = Math.min(reverse, mixer.drumV); }
  }
  assert.deepEqual([...phases], ['spray', 'drain']);
  assert.ok(forward > 0.5 && reverse < -0.5);
  assert.equal(mixer.phase, 'leave');
  assert.equal(mixer.j[5], 0);
});

test('ripper changes actual terrain conservatively and releases compaction', () => {
  const soil = new Terrain(), x = 15.2, z = 23.2;
  const vx = soil.vxOf(x), vz = soil.vzOf(z);
  const c = Math.floor(z - LOT.z0) * CW + Math.floor(x - LOT.x0);
  soil.compact[c] = 0.9;
  for (let i = 0; i < 22; i++) soil.rip(x, z, 1, 0, SIM_DT);
  const a = soil.h[soil.vi(vx, vz)], b = soil.h[soil.vi(vx + 1, vz)];
  assert.ok(a < -0.03 && b > 0.03 && Math.abs(a + b) < 1e-7);
  assert.ok(soil.compact[c] < 0.5 && soil.version > 0);
});

test('forklift turns continuously at stand-off and tips slightly before entering a pallet', () => {
  const w = newGame(), truck = new Flatbed(), fork = new Forklift();
  w.add(truck); w.add(fork);
  truck.placeInZone('unload2'); truck.mat = 'blocks'; truck.units = 2;
  const p = w.inv.pads('blocks')[0];
  const t = w.tasks.add(w, { type: 'unload', kinds: ['forklift'], prio: 1, x: truck.x, z: truck.z, zone: 'yard',
    b: '', label: 'test', d: { truck: truck.id, to: p.id, mat: 'blocks', units: 2 } });
  fork.taskId = t.id; fork.phase = 'toPick'; fork.arrived = true;
  const fx = Math.sin(truck.yaw), fz = Math.cos(truck.yaw), dx = -fz, dz = fx;
  fork.x = truck.x + (BED.z - BED.len * 0.4) * fx + dx * (FORK_REACH + 1.2);
  fork.z = truck.z + (BED.z - BED.len * 0.4) * fz + dz * (FORK_REACH + 1.2);
  // The first stack is centred at the first shared bed slot.
  fork.yaw = Math.atan2(-dx, -dz) - 0.65;
  let steer = 0, tilt = 0;
  for (let i = 0; i < 100 && fork.phase === 'toPick'; i++) {
    const yaw = fork.yaw;
    fork.update(w, SIM_DT);
    assert.ok(Math.abs(fork.yaw - yaw) <= 0.8 * SIM_DT + 1e-8);
    steer = Math.max(steer, Math.abs(fork.j[1]));
    tilt = Math.min(tilt, fork.j[3]);
  }
  assert.ok(steer >= 0.4 && tilt <= -0.015, `steer ${steer}, tilt ${tilt}`);
  assert.equal(fork.phase, 'insert');
});

test('forklift squares up and levels forks before dropping, and splits across stacks without teleporting', () => {
  const w = newGame(), fork = new Forklift();
  w.add(fork);
  const pad = w.inv.pads('blocks')[0]; // blocks: 2x2 stacks of 2 layers each
  pad.stock.blocks = 1; // 1 unit already on stack 0 -> only 1 slot left on stack 0 before stack 1
  pad.inbound.blocks = 2;
  const t = w.tasks.add(w, {
    type: 'unload', kinds: ['forklift'], prio: 1, x: pad.x, z: pad.z, zone: 'yard', b: '', label: 'test',
    d: { truck: 0, to: pad.id, mat: 'blocks', units: 2 },
  });
  const [pw, pd] = PAD_SIZE.blocks;
  const slot0 = padUnit('blocks', 1, pw, pd);
  const fx = pad.x + slot0.a, fz = pad.z + slot0.c;
  const dx = 0, dz = -1; // blocks padSide = -1
  const wantYaw = Math.atan2(-dx, -dz);
  fork.taskId = t.id; fork.phase = 'place'; fork.arrived = true;
  fork.loadMat = 'blocks'; fork.loadUnits = 2;
  fork.x = fx + dx * FORK_REACH; fork.z = fz + dz * FORK_REACH;
  fork.yaw = wantYaw + 0.35; // deliberately crooked!
  fork.tilt = 0.08;          // deliberately tilted back!
  fork.fork = 0.7;
  let prevStock = pad.stock.blocks;
  let droppedFirst = false;
  for (let i = 0; i < 1200 && t.state !== 'done'; i++) {
    fork.update(w, SIM_DT);
    if (pad.stock.blocks > prevStock) {
      // Every drop must occur squared-up and level!
      assert.ok(Math.abs(angleDiff(fork.yaw, wantYaw)) <= 0.02, `forklift dropped crooked: err=${Math.abs(angleDiff(fork.yaw, wantYaw)).toFixed(3)}`);
      assert.ok(Math.abs(fork.tilt) <= 0.006, `forklift dropped tilted: tilt=${fork.tilt.toFixed(4)}`);
      if (!droppedFirst) {
        assert.equal(pad.stock.blocks, 2, 'first drop places only the 1 unit that fits stack 0');
        assert.equal(fork.loadUnits, 1, 'remaining 1 unit stays on forks for stack 1');
        droppedFirst = true;
      }
      prevStock = pad.stock.blocks;
    }
  }
  assert.ok(droppedFirst, 'split drop occurred on stack 0');
  assert.equal(pad.stock.blocks, 3, 'both units placed cleanly across stack 0 and stack 1');
  assert.equal(fork.loadUnits, 0, 'forks empty after completion');
});

test('floor staging slots stay non-overlapping inside landing bounds and crane aligns swivel & slings on pick/drop', () => {
  // 1. All 5 material stage slots sit cleanly inside LANDING_HX x LANDING_HZ without overlap
  const rects: { m: string; x0: number; x1: number; z0: number; z1: number }[] = [];
  for (const m of MATERIALS) {
    const g = UNIT_GEOM[m], cfg = STAGE_SLOTS[m];
    assert.ok(cfg.layers * g.h <= 3.1, `${m} stage stack fits under ceiling`);
    for (const [cx, cz] of cfg.stacks) {
      const r = { m, x0: cx - g.len / 2, x1: cx + g.len / 2, z0: cz - g.wid / 2, z1: cz + g.wid / 2 };
      assert.ok(r.x0 >= -LANDING_HX - 1e-6 && r.x1 <= LANDING_HX + 1e-6, `${m} within LANDING_HX`);
      assert.ok(r.z0 >= -LANDING_HZ - 1e-6 && r.z1 <= LANDING_HZ + 1e-6, `${m} within LANDING_HZ`);
      for (const o of rects) {
        const sep = r.x1 <= o.x0 - 0.02 || o.x1 <= r.x0 - 0.02 || r.z1 <= o.z0 - 0.02 || o.z1 <= r.z0 - 0.02;
        assert.ok(sep, `${m} stage slot overlaps ${o.m}`);
      }
      rects.push(r);
    }
  }

  // 2. Basket slings animate smoothly from 0 -> 1 -> 0
  const parent = new Group(), load = new Group(); parent.add(load);
  const lines = cargoSlings(load, CRANE_HOOK.tower.eyeY, CRANE_HOOK.tower.minDrop);
  lines.setLoad('formwork', 2);
  lines.setProgress(0);
  assert.equal(lines.group.visible, false, 'slings hidden at progress 0');
  lines.setProgress(0.5); lines.update();
  assert.equal(lines.group.visible, true, 'slings visible mid-rigging');
  lines.setProgress(1); lines.update();
  assert.equal(lines.group.visible, true, 'slings visible when taut');

  // 3. Real TowerCrane lift: exact pick/drop coordinates, aligned loadYaw, and sling attach/detach cycle
  const w = newGame();
  const tc = w.list.find((e) => e.kind === 'towerCrane') as TowerCrane;
  assert.ok(tc, 'tower crane exists');
  let sawRigRamp = false, sawPickAligned = false, sawDropAligned = false, sawReleaseRamp = false;
  let prevPhase = '';
  for (let s = 0; s < 14000 && !(sawRigRamp && sawPickAligned && sawDropAligned && sawReleaseRamp); s++) {
    const tBefore = tc.taskId ? w.tasks.get(tc.taskId) : undefined;
    const beforePhase = tc.lift.phase;
    const fromBefore = tBefore?.type === 'lift' ? liftPoint(w, tBefore.d.from, tBefore.d.mat, tc.loadUnits || tBefore.d.units, 'pick') : null;
    const toBefore = tBefore?.type === 'lift' ? liftPoint(w, tBefore.d.to, tBefore.d.mat, tc.loadUnits || tBefore.d.units, 'drop') : null;
    const dropBefore = tBefore?.type === 'lift' ? craneLoadDrop(tBefore.d.mat, tc.loadUnits || tBefore.d.units, CRANE_HOOK.tower.eyeY, CRANE_HOOK.tower.minDrop) : 0;
    w.step();
    const afterPhase = tc.lift.phase;
    if (afterPhase === 'rigging' && tc.slingT > 0.1 && tc.slingT < 0.9) sawRigRamp = true;
    if (afterPhase === 'release' && tc.slingT > 0.1 && tc.slingT < 0.9) sawReleaseRamp = true;
    if (beforePhase === 'rigging' && afterPhase === 'hoist' && fromBefore) {
      const h = tc.hookWorld();
      assert.ok(Math.hypot(h.x - fromBefore.x, h.z - fromBefore.z) < 0.18, 'hook centered over pick stack');
      assert.ok(Math.abs(h.y - (fromBefore.y + dropBefore)) < 0.12, 'hook at exact sling drop above pick stack');
      assert.ok(Math.abs(angleDiff(tc.loadYaw, fromBefore.yaw)) < 0.025, 'loadYaw aligned to pick stack');
      sawPickAligned = true;
    }
    if (beforePhase === 'lowerDrop' && afterPhase === 'release' && toBefore) {
      const h = tc.hookWorld();
      assert.ok(Math.hypot(h.x - toBefore.x, h.z - toBefore.z) < 0.18, 'hook centered over drop stack');
      assert.ok(Math.abs(h.y - (toBefore.y + dropBefore)) < 0.12, 'hook at exact sling drop above drop stack');
      assert.ok(Math.abs(angleDiff(tc.loadYaw, toBefore.yaw)) < 0.025, 'loadYaw squared up before release');
      sawDropAligned = true;
    }
    prevPhase = afterPhase;
  }
  void prevPhase;
  assert.ok(sawRigRamp, 'observed slings wrapping onto cargo during rigging');
  assert.ok(sawPickAligned, 'observed aligned crane pickup at exact stack coordinates');
  assert.ok(sawDropAligned, 'observed aligned crane dropoff at exact stack coordinates');
  assert.ok(sawReleaseRamp, 'observed slings unwrapping off cargo during release');
});

test('cranes hoist vertically without rotating near adjacent cargo, then align at travel height before lowering', () => {
  const verifyCrane = (kind: 'tower' | 'mobile') => {
    const w = newGame();
    // Clear other cranes / pending tasks so our synthetic 90-degree lift runs directly
    for (const t of w.tasks.list()) w.tasks.cancel(w, t);
    let crane: TowerCrane | MobileCrane;
    let fromX: number, fromZ: number, toX: number, toZ: number;
    if (kind === 'tower') {
      crane = w.list.find((e) => e.kind === 'towerCrane') as TowerCrane;
      assert.ok(crane, 'tower crane exists');
      crane.taskId = 0; crane.lift = { phase: '', t: 0 };
      fromX = 11.6; fromZ = -38.8;
      toX = 4.6; toZ = -38.8;
    } else {
      crane = new MobileCrane();
      crane.name = '測試吊車';
      crane.x = 18; crane.z = -31; crane.yaw = 0; crane.y = w.groundY(crane.x, crane.z);
      crane.out = 1; crane.state = 'ready'; crane.zoneId = 'mcYard'; crane.home = 'mcYard';
      crane.hookY = 8; crane.boom = 18; crane.luff = 0.7;
      w.add(crane);
      fromX = 11.6; fromZ = -38.8;
      toX = 4.6; toZ = -38.8;
    }
    const padFrom = Object.values(w.inv.stores).find((s) => s.material === 'rebar' && Math.hypot(s.x - fromX, s.z - fromZ) < 1)!;
    const padTo = Object.values(w.inv.stores).find((s) => s.material === 'rebar' && Math.hypot(s.x - toX, s.z - toZ) < 1)!;
    assert.ok(padFrom && padTo);
    // Give padFrom a multi-stack load (9 units = stack 0 full 8 + stack 1 layer 0) and rotate padFrom 90° vs padTo
    padFrom.stock.rebar = 9;
    padFrom.yaw = Math.PI / 2;
    padTo.stock.rebar = 1;
    padTo.inbound.rebar = 1;
    padTo.yaw = 0;

    const fromYaw = padFrom.yaw;
    const toYaw = padTo.yaw;
    const pickPose = liftPoint(w, { type: 'store', id: padFrom.id }, 'rebar', 1, 'pick')!;
    const drop = craneLoadDrop('rebar', 1, CRANE_HOOK[kind].eyeY, CRANE_HOOK[kind].minDrop);
    const task = w.tasks.add(w, {
      type: 'lift', prio: 99, kinds: [kind === 'tower' ? 'towerCrane' : 'mobileCrane'], fixed: crane.id,
      x: pickPose.x, z: pickPose.z, zone: 'yard', b: '', label: 'yaw-clearance-test',
      d: { mat: 'rebar', units: 1, from: { type: 'store', id: padFrom.id }, to: { type: 'store', id: padTo.id } },
    });
    // Force immediate rigger readiness so the test focuses on the lift trajectory
    w.logistics.riggerReady = () => true;
    task.agent = crane.id;
    crane.taskId = task.id;
    crane.onAssign(w, task);

    let sawHoist = false, sawToDrop = false, sawLowerDrop = false, sawRelease = false;
    let hoistExitHeight = 0;
    let maxHoistYawErr = 0;
    let maxHoistHorizDrift = 0;
    let lowerStartYawErr = Infinity;
    let maxLowerYawErr = 0;
    for (let s = 0; s < 1600 && !sawRelease; s++) {
      const prevPhase = crane.lift.phase;
      w.step();
      const phase = crane.lift.phase;
      const h = crane.hookWorld();
      if (phase === 'hoist') {
        sawHoist = true;
        maxHoistYawErr = Math.max(maxHoistYawErr, Math.abs(angleDiff(crane.loadYaw, fromYaw)));
        maxHoistHorizDrift = Math.max(maxHoistHorizDrift, Math.hypot(h.x - pickPose.x, h.z - pickPose.z));
      }
      if (prevPhase === 'hoist' && phase === 'toDrop') {
        hoistExitHeight = h.y - (pickPose.y + drop);
      }
      if (phase === 'toDrop') sawToDrop = true;
      if (prevPhase === 'toDrop' && phase === 'lowerDrop') {
        lowerStartYawErr = Math.abs(angleDiff(crane.loadYaw, toYaw));
      }
      if (phase === 'lowerDrop') {
        sawLowerDrop = true;
        maxLowerYawErr = Math.max(maxLowerYawErr, Math.abs(angleDiff(crane.loadYaw, toYaw)));
      }
      if (phase === 'release') sawRelease = true;
    }
    assert.ok(sawHoist && sawToDrop && sawLowerDrop && sawRelease, `${kind}: completed hoist -> toDrop -> lowerDrop -> release`);
    assert.ok(maxHoistYawErr < 0.025, `${kind}: loadYaw must stay aligned to pick heading during hoist, got err=${maxHoistYawErr.toFixed(4)}`);
    assert.ok(maxHoistHorizDrift < 0.35, `${kind}: hoist must lift straight up over pre-pick stack, drift=${maxHoistHorizDrift.toFixed(3)} m`);
    assert.ok(hoistExitHeight >= 3.0, `${kind}: must hoist >= 3.0 m clear before rotating in toDrop, got ${hoistExitHeight.toFixed(2)} m`);
    assert.ok(lowerStartYawErr < 0.025, `${kind}: must finish aligning to to.yaw before starting lowerDrop, got err=${lowerStartYawErr.toFixed(4)}`);
    assert.ok(maxLowerYawErr < 0.025, `${kind}: loadYaw must stay aligned throughout lowerDrop, got err=${maxLowerYawErr.toFixed(4)}`);
  };
  verifyCrane('tower');
  verifyCrane('mobile');
});

test('tooth IK reaches a known cutting point with several bucket angles', () => {
  for (const curl of [-0.5, -0.2, 0.5, 1.24]) {
    const link = excavatorToothLink(curl);
    const { boom, arm } = excavatorIk(5.7, -0.07, link.r, link.h);
    const at = excavatorTooth(boom, arm, curl);
    assert.ok(Math.abs(at.r - 5.7) < 1e-6);
    assert.ok(Math.abs(at.h + 0.07) < 1e-6);
    assert.ok(EXCAVATOR.toothY < -1);
  }
});
