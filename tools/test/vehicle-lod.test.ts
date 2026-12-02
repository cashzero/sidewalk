import { strict as assert } from 'node:assert';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { Box3, InstancedMesh, Matrix4, Mesh, Vector3, type Object3D } from 'three';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { chooseVehicleLod } from '../../src/render/models/vehicleAsset.ts';
import { bindExcavatorAsset } from '../../src/render/models/excavatorAsset.ts';
import { BUCKET_MOUTH } from '../../src/render/models/excavatorBucket.ts';
import { bindFlatbedAsset, FLATBED_GATE_NAMES } from '../../src/render/models/flatbedAsset.ts';
import { bindConcretePumpAsset } from '../../src/render/models/concretePumpAsset.ts';
import { bindMobileCraneAsset } from '../../src/render/models/mobileCraneAsset.ts';
import { BED } from '../../src/sim/cargo.ts';

const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
async function scene(name: string, lod: 0 | 1) {
  const path = new URL(`../../public/models/${name}${lod === 1 ? '-lod1' : ''}.glb`, import.meta.url);
  const data = await readFile(path);
  return (await loader.parseAsync(Uint8Array.from(data).buffer, '')).scene;
}

const triangles = (mesh: Mesh) => (mesh.geometry.index?.count ?? mesh.geometry.attributes.position.count) / 3;
function triangleCount(roots: Object3D[], wheel?: Mesh, wheels = 0) {
  let total = wheel ? triangles(wheel) * wheels : 0;
  for (const root of roots) root.traverse((part) => {
    if (part instanceof Mesh) total += triangles(part) * (part instanceof InstancedMesh ? part.count : 1);
  });
  return total;
}
const position = (part: Object3D) => part.getWorldPosition(new Vector3());
const near = (a: Vector3, b: Vector3) => assert.ok(a.distanceTo(b) < 1e-4, `${a.toArray()} differs from ${b.toArray()}`);

test('vehicle LOD uses projected size and resists toggling near the thresholds', () => {
  assert.equal(chooseVehicleLod(105, 1, 'high'), 1);
  assert.equal(chooseVehicleLod(105, 0, 'high'), 0);
  assert.equal(chooseVehicleLod(90, 0, 'high'), 1);
  assert.equal(chooseVehicleLod(121, 1, 'high'), 0);
  assert.equal(chooseVehicleLod(130, 1, 'medium'), 1);
  assert.equal(chooseVehicleLod(170, 1, 'medium'), 0);
  assert.equal(chooseVehicleLod(900, 0, 'low'), 1);
});

test('excavator LODs share simulated mouth, linkage, track contact and movement', async () => {
  const models = await Promise.all(([0, 1] as const).map(async (lod) => bindExcavatorAsset(await scene('excavator', lod))));
  const [detail, simple] = models;
  const budgets = [15_000, 4_000];
  for (const [i, asset] of models.entries()) {
    assert.equal(asset.pads.count, 84);
    assert.ok(triangleCount([asset.root]) <= budgets[i]);
    asset.pose(0, 0.65, 0.72, -1.59, 1.35);
    const matrix = new Matrix4();
    asset.pads.getMatrixAt(4, matrix);
    const onGround = new Vector3().setFromMatrixPosition(matrix);
    asset.pads.geometry.computeBoundingBox();
    assert.ok(Math.abs(onGround.y + asset.pads.geometry.boundingBox!.min.y) < 0.003);
    asset.pose(0.2, 0.65, 0.72, -1.59, 1.35);
    asset.pads.getMatrixAt(4, matrix);
    assert.ok(Math.abs(new Vector3().setFromMatrixPosition(matrix).z - onGround.z + 0.2) < 1e-5,
      'track pads move backward against forward motion');
  }

  for (const [boom, stick, curl] of [[0.50, -1.70, -0.90], [0.37, -1.4, -0.20], [0.96, -1.83, 1.85]]) {
    for (const asset of models) {
      const slew = 0.65;
      asset.pose(0, slew, boom, stick, curl);
      const local = new Vector3(...BUCKET_MOUTH).applyAxisAngle(new Vector3(1, 0, 0), curl - 0.60);
      local.z += 2.9;
      local.applyAxisAngle(new Vector3(1, 0, 0), -stick).add(new Vector3(0, 0, 5.7));
      local.applyAxisAngle(new Vector3(1, 0, 0), -boom).add(new Vector3(-0.15, 0.65, 0.9));
      local.applyAxisAngle(new Vector3(0, 1, 0), slew).add(new Vector3(0, 1.1, 0));
      near(position(asset.mouth), local);
      const part = (id: string) => asset.root.getObjectByName(id)!;
      for (const id of ['boom_left', 'boom_right', 'stick']) near(position(part(`rod_${id}`)), position(part(`anchor_${id}`)));
      const rocker = part('bucket_rocker'), link = part('bucket_link');
      near(rocker.localToWorld(new Vector3(0, 0.51, 0)), position(link));
      near(link.localToWorld(new Vector3(0, 0.64, 0)), position(part('bucket_link_pin')));
      near(position(part('rod_bucket')), position(link));
    }
    near(position(detail.mouth), position(simple.mouth));
  }
});

test('mobile crane, concrete pump and flatbed LOD1 meet budgets and preserve working contacts', async () => {
  const [crane, pump, flatbed] = await Promise.all([
    Promise.all(([0, 1] as const).map(async (lod) => bindMobileCraneAsset(await scene('mobile-crane', lod)))),
    Promise.all(([0, 1] as const).map(async (lod) => bindConcretePumpAsset(await scene('concrete-pump', lod)))),
    Promise.all(([0, 1] as const).map(async (lod) => bindFlatbedAsset(await scene('flatbed', lod)))),
  ]);
  for (const [i, budget] of [15_000, 4_000].entries()) {
    const asset = crane[i];
    assert.ok(triangleCount([asset.root, asset.hook], asset.wheel, 8) <= budget);
    asset.pose(1, 0.38, 0.54, 38);
  }
  near(position(crane[0].head), position(crane[1].head));
  for (const [i, budget] of [10_000, 3_000].entries()) {
    for (const [asset, count] of [[pump[i], 8], [flatbed[i], 6]] as const) {
      assert.ok(triangleCount([asset.root], asset.wheel, count) <= budget);
    }
    pump[i].pose(1, 1.15, [1.33, -0.83, -1.29, -0.70]);
    flatbed[i].poseGate(1);
    const deck = flatbed[i].root.getObjectByName('Deck_boards')!;
    assert.ok(Math.abs(new Box3().setFromObject(deck, true).max.y - BED.y) < 0.002);
  }
  near(position(pump[0].tip), position(pump[1].tip));
  for (const name of FLATBED_GATE_NAMES) {
    const a = flatbed[0].root.getObjectByName(`gate_${name}`)!;
    const b = flatbed[1].root.getObjectByName(`gate_${name}`)!;
    near(position(a), position(b));
    assert.equal(a.rotation.z, b.rotation.z);
  }
});
