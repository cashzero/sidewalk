import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { Group, Object3D, Vector3 } from 'three';
import { cargoSlingPoints, cargoSlings } from '../../src/render/models/cargoSling.ts';
import { mixerWashPose } from '../../src/render/models/mixerWash.ts';
import { pourPipelineRoute } from '../../src/render/models/pumpPipeline.ts';
import { truckTieDowns } from '../../src/render/models/truckTieDowns.ts';
import { poseMixerChute } from '../../src/render/models/mixerAsset.ts';
import { BED, FORK_REACH, UNIT_GEOM } from '../../src/sim/cargo.ts';
import { LOT, MATERIALS, SIM_DT } from '../../src/sim/config.ts';
import { EXCAVATOR, excavatorIk, excavatorTooth, excavatorToothLink } from '../../src/sim/earthmoverGeometry.ts';
import { Flatbed, Forklift, Mixer } from '../../src/sim/agents/trucks.ts';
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
      lines.update();
      assert.ok(load.position.y + points[0].y < -1);
      assert.ok(lines.group.visible);
      lines.setLoad(undefined, 0);
      assert.ok(!lines.group.visible);
    }
  }
});

test('two tie-down ratchets release then reel their visible bands clear of the bed', () => {
  const straps = truckTieDowns();
  straps.setCargo('formwork', 3);
  const ratchet = straps.root.getObjectByName('tie_down_ratchet')!;
  straps.pose(0);
  assert.ok(Math.abs(ratchet.rotation.z) < 1e-6);
  const all = straps.root.children.filter((o) => o.visible).length;
  straps.pose(0.23);
  assert.ok(ratchet.rotation.z < -1.2);
  straps.pose(0.60);
  const part = straps.root.children.filter((o) => o.visible).length;
  straps.pose(1);
  const stowed = straps.root.children.filter((o) => o.visible).length;
  assert.ok(stowed < part && part < all);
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
