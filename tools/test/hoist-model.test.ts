import { strict as assert } from 'node:assert';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { Box3, InstancedMesh, Matrix4, Mesh, Vector3 } from 'three';
import { bindHoistAsset } from '../../src/render/models/hoistAsset.ts';
import { hoistModel } from '../../src/render/models/hoist.ts';
import { HOIST, hoistStopY, hoistWallSpans } from '../../src/sim/hoistGeometry.ts';
import { SIM_DT } from '../../src/sim/config.ts';
import { Worker } from '../../src/sim/agents/worker.ts';
import { greenfield } from './kit.ts';
import { modelGltfLoader } from './model-gltf.ts';

const point = new Vector3();
const matrix = new Matrix4();
const near = (a: number, b: number, tolerance = .002) => assert.ok(Math.abs(a - b) < tolerance, `${a} vs ${b}`);

test('both hoist LODs share door pivots and level thresholds within the full-height instance budgets', async () => {
  const loader = modelGltfLoader();
  const rigs = await Promise.all(['hoist', 'hoist-lod1'].map(async (file) => {
    const bytes = await readFile(new URL(`../../public/models/${file}.glb`, import.meta.url));
    return bindHoistAsset((await loader.parseAsync(Uint8Array.from(bytes).buffer, '')).scene);
  }));
  const { bmap: { A: b } } = greenfield();
  const levels = Array.from({ length: b.top + 1 }, (_, i) => hoistStopY(b, i));
  for (const [lod, asset] of rigs.entries()) {
    asset.layout(levels, -4);
    let faces = 0;
    asset.root.traverse((o) => {
      if (o instanceof Mesh) faces += (o.geometry.index?.count ?? o.geometry.attributes.position.count) / 3 *
        (o instanceof InstancedMesh ? o.count : 1);
    });
    assert.ok(faces <= [15_000, 4_000][lod], `LOD${lod} has ${faces} triangles`);
    const modules = (name: string) => {
      const o = asset.root.getObjectByName(name);
      assert.ok(o instanceof InstancedMesh);
      o.geometry.computeBoundingBox();
      return o;
    };
    const deck = modules('landing_platform'), mast = modules('mast_segment');
    const left = modules('landing_left'), right = modules('landing_right');
    assert.equal(deck.count, levels.length);
    assert.equal(mast.count, Math.ceil((levels.at(-1)! + HOIST.headroom) / HOIST.sectionHeight));
    assert.equal(modules('mast_tie').count, Math.floor((levels.length - 1) / 2));
    const floor = 2, y = levels[floor];
    deck.getMatrixAt(floor, matrix);
    near(point.setFromMatrixPosition(matrix).y, y);
    near(point.set(deck.geometry.boundingBox!.max.x, 0, 0).applyMatrix4(matrix).x, HOIST.landingEndX);
    near(point.set(deck.geometry.boundingBox!.min.x, 0, 0).applyMatrix4(matrix).x, -4 + .172);

    const sweepCheck = (frame: number) => {
      asset.pose(y, frame / 100);
      near(asset.sill.getWorldPosition(point).y, y);
      near(point.x, HOIST.sillX);
      for (const [side, gate] of [left, right].entries()) {
        gate.getMatrixAt(floor, matrix);
        const landing = gate.geometry.boundingBox!.clone().applyMatrix4(matrix);
        const door = new Box3().setFromObject(asset.hinges[side], true);
        assert.ok(!landing.intersectsBox(door), `LOD${lod} doors collide at ${frame}%`);
        const clearance = .16;
        assert.ok(Math.min(landing.min.x, door.min.x) > HOIST.exitX + clearance, 'the queue and disembarking position stay behind the doors');
        gate.getMatrixAt(floor - 1, matrix);
        near(matrix.elements[0], 1);
        if (frame === 100) {
          assert.ok(side === 0 ? door.max.z <= -HOIST.doorClearHalf : door.min.z >= HOIST.doorClearHalf);
          assert.ok(Math.max(Math.abs(landing.min.z), Math.abs(landing.max.z)) <= HOIST.landingHalf);
        }
      }
    };
    for (let i = 0; i <= 100; i++) sweepCheck(i);
    for (let i = 100; i >= 0; i--) sweepCheck(i);
    asset.pose(y + .15, 1); // interpolated or legacy off-level state must never show an open gate
    near(asset.hinges[0].rotation.y, 0);
    left.getMatrixAt(floor, matrix);
    near(matrix.elements[0], 1);
    asset.layout(levels.slice(0, 2), -4);
    assert.equal(modules('landing_platform').count, 2);
  }
  for (const doors of [0, .30, .52, .75, 1]) {
    for (const rig of rigs) {
      rig.layout(levels.slice(0, 3), -4);
      rig.pose(levels[1], doors);
    }
    near(rigs[0].hinges[0].rotation.y, rigs[1].hinges[0].rotation.y);
    assert.ok(rigs[0].hinges[0].getWorldPosition(new Vector3()).distanceTo(rigs[1].hinges[0].getWorldPosition(new Vector3())) < .002);
  }
});

test('a real boarding cycle holds the car level and the doors open until the threshold is clear', () => {
  const w = greenfield();
  const lift = w.hoistFor('A')!;
  const b = w.bmap.A;
  const rider = new Worker();
  w.add(rider);
  rider.onSite = true;
  rider.mode = 'b'; rider.bId = 'A';
  rider.steps = [{ k: 'v', b: 'A', to: 1 }];
  rider.x = lift.x + HOIST.exitX;
  rider.z = lift.z + HOIST.queueLane;
  lift.request(rider.id, 0, 1);
  rider.updateY(w);
  near(rider.y, hoistStopY(b, 0));
  near(lift.carY, rider.y);
  const model = hoistModel(b, () => false);
  const car = model.root.getObjectByName('car')!;
  let entered = false, departed = false, exited = false;
  for (let tick = 0; tick < 300; tick++) {
    const x = rider.x, z = rider.z, y = lift.carY;
    lift.snapshot();
    lift.update(w, SIM_DT);
    model.update(lift, 1, 0, 0);
    near(car.position.y, lift.carY);
    assert.ok(Math.hypot(rider.x - x, rider.z - z) <= 1.35 * SIM_DT + 1e-6);
    if (rider.inHoist) {
      entered = true;
      near(rider.y, lift.carY);
      if (rider.x < lift.x + HOIST.carClearX && !departed) assert.equal(lift.doors, 1);
    }
    if (lift.carY !== y) {
      departed = true;
      assert.equal(lift.doors, 0);
      assert.ok(rider.x >= lift.x + HOIST.carClearX);
    }
    if (rider.level === 1 && !rider.inHoist) {
      near(lift.carY, b.levelY(1));
      near(rider.y, b.levelY(1));
      near(rider.x, lift.x + HOIST.exitX, .022);
      assert.equal(lift.doors, 1);
      exited = true;
      break;
    }
  }
  assert.ok(entered && departed && exited);
});

test('the east access span leaves room for the hoist landing rails and doorway', () => {
  const spans = hoistWallSpans(1, 1, 6);
  assert.equal(spans.length, 2);
  near(spans[0][0] + spans[0][1] / 2, 1 - HOIST.portalHalf);
  near(spans[1][0] - spans[1][1] / 2, 1 + HOIST.portalHalf);
  assert.deepEqual(hoistWallSpans(1, -5, 6), [[-5, 6]]);
});

test('workers boarding together keep their bodies apart from boarding through to disembarking', () => {
  const w = greenfield();
  const lift = w.hoistFor('A')!;
  const riders = [-HOIST.queueLane, HOIST.queueLane].map((lane) => {
    const worker = new Worker();
    w.add(worker);
    worker.onSite = true;
    worker.mode = 'b'; worker.bId = 'A';
    worker.steps = [{ k: 'v', b: 'A', to: 1 }, { k: 'b', x: lift.x + HOIST.exitX - 1.2, z: lift.z }];
    worker.x = lift.x + HOIST.exitX;
    worker.z = lift.z + lane;
    worker.updateY(w);
    lift.request(worker.id, 0, 1);
    return worker;
  });
  let sharedRide = false, finished = false;
  for (let tick = 0; tick < 520; tick++) {
    lift.update(w, SIM_DT);
    assert.ok(Math.hypot(riders[0].x - riders[1].x, riders[0].z - riders[1].z) >= .5, 'workers share the same standing space');
    if (lift.carY > hoistStopY(w.bmap.A, 0) && riders.every((rider) => rider.inHoist)) sharedRide = true;
    for (const rider of riders) if (rider.level === 1 && !rider.inHoist) rider.move(w, SIM_DT);
    if (riders.every((rider) => rider.level === 1 && !rider.inHoist)) { finished = true; break; }
  }
  assert.ok(sharedRide && finished, 'the car carries both workers and lets them step onto the landing');
});

test('up to six queued workers board and disembark together in one wave instead of one by one', () => {
  const w = greenfield();
  const lift = w.hoistFor('A')!;
  const riders: Worker[] = [];
  for (let row = 0; row < 3; row++) {
    for (const lane of [-HOIST.queueLane, HOIST.queueLane]) {
      const worker = new Worker();
      w.add(worker);
      worker.onSite = true;
      worker.mode = 'b'; worker.bId = 'A';
      worker.steps = [{ k: 'v', b: 'A', to: 1 }];
      worker.x = lift.x + HOIST.exitX - row * HOIST.queuePitch;
      worker.z = lift.z + lane;
      worker.updateY(w);
      lift.request(worker.id, 0, 1);
      riders.push(worker);
    }
  }
  let maxSimultaneousBoarding = 0, departed = false, finished = false;
  for (let tick = 0; tick < 360; tick++) {
    lift.update(w, SIM_DT);
    if (lift.boardingIds.length > maxSimultaneousBoarding) maxSimultaneousBoarding = lift.boardingIds.length;
    if (!departed && lift.carY > hoistStopY(w.bmap.A, 0)) {
      departed = true;
      assert.equal(lift.riders.length, 6, 'all 6 queued workers boarded in the same trip');
    }
    if (riders.every((r) => r.level === 1 && !r.inHoist)) { finished = true; break; }
  }
  assert.ok(maxSimultaneousBoarding >= 4, `workers boarded simultaneously (peak=${maxSimultaneousBoarding})`);
  assert.ok(departed && finished, 'all 6 workers rode up and disembarked together quickly');
});
