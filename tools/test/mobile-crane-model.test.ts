import { strict as assert } from 'node:assert';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { Box3, Mesh, Vector3 } from 'three';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { bindMobileCraneAsset } from '../../src/render/models/mobileCraneAsset.ts';
import { MobileCrane } from '../../src/sim/agents/cranes.ts';

const position = (x: number, y: number, z: number) => new Vector3(x, y, z);
const near = (actual: Vector3, expected: Vector3) => {
  assert.ok(actual.distanceTo(expected) < 0.0001, `${actual.toArray()} is not at ${expected.toArray()}`);
};

test('mobile crane GLB preserves the simulated boom axis and articulated pins', async () => {
  const file = await readFile(new URL('../../public/models/mobile-crane.glb', import.meta.url));
  const buffer = Uint8Array.from(file).buffer;
  const { scene } = await new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).parseAsync(buffer, '');
  const asset = bindMobileCraneAsset(scene);
  const triangles = (mesh: Mesh) => (mesh.geometry.index?.count ?? mesh.geometry.attributes.position.count) / 3;
  let total = 8 * triangles(asset.wheel);
  for (const part of [asset.root, asset.hook]) {
    part.traverse((o) => { if (o instanceof Mesh) total += triangles(o); });
  }
  assert.ok(total <= 15_000, `detailed crane triangle budget exceeded (${total})`);
  const crane = new MobileCrane();
  crane.x = 2;
  crane.y = 0.3;
  crane.z = 7;
  crane.yaw = -0.7;
  crane.slew = 0.38;
  crane.luff = 0.54;
  crane.boom = 38;
  asset.root.position.set(crane.x, crane.y, crane.z);
  asset.root.rotation.y = crane.yaw;
  asset.pose(1, crane.slew, crane.luff, crane.boom);
  asset.root.updateMatrixWorld(true);

  const target = crane.hookWorld();
  near(asset.head.getWorldPosition(new Vector3()), position(target.x, crane.tipY(), target.z));
  const node = (name: string) => asset.root.getObjectByName(name)!;
  near(node('luff_anchor').getWorldPosition(new Vector3()), node('luff_rod').getWorldPosition(new Vector3()));

  for (let i = 2; i <= 5; i++) {
    const child = node(`boom_${i}`), previous = node(`boom_${i - 1}`);
    assert.ok(child.position.z - previous.position.z > 6.7);
    assert.ok(child.position.z < previous.position.z + 9, 'each section overlaps its outer section');
  }
  for (const name of ['front_left', 'front_right', 'rear_left', 'rear_right']) {
    const pad = new Box3().setFromObject(node(`${name}_pad`));
    assert.ok(Math.abs(pad.min.y - crane.y) < 0.0001, 'deployed pad touches level ground');
  }

  asset.pose(0.6, 0, 0.08, 11);
  assert.ok(Math.abs(node('beam_front_left').position.x + 2.60) < 0.0001);
  assert.ok(Math.abs(node('foot_front_left').position.y + 0.23) < 0.0001, 'beam extends before foot lowers');
  asset.pose(0, 0, 0.08, 11);
  assert.ok(Math.abs(node('beam_front_left').position.x + 0.95) < 0.0001);
  assert.equal(asset.head.position.z, 11);
  assert.ok(!asset.root.getObjectByName('wheel_prototype'), 'renderer supplies instanced wheels');
});
