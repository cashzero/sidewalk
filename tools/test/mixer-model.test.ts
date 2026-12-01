import { strict as assert } from 'node:assert';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { Box3, Mesh, Vector3 } from 'three';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { bindMixerAsset, MIXER_CHUTE } from '../../src/render/models/mixerAsset.ts';
import { bindConcretePumpAsset } from '../../src/render/models/concretePumpAsset.ts';
import { BUILDINGS, ZONES } from '../../src/sim/layout.ts';

const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
async function load(file: string) {
  const bytes = await readFile(new URL(`../../public/models/${file}.glb`, import.meta.url));
  return (await loader.parseAsync(Uint8Array.from(bytes).buffer, '')).scene;
}

const triangles = (mesh: Mesh) => (mesh.geometry.index?.count ?? mesh.geometry.attributes.position.count) / 3;

test('mixer LODs keep a two-stage chute, downhill flow and pump alignment at all four stations', async () => {
  const [detail, low, pump] = await Promise.all([
    load('mixer').then(bindMixerAsset), load('mixer-lod1').then(bindMixerAsset),
    load('concrete-pump').then(bindConcretePumpAsset),
  ]);
  const pumpHopper = pump.root.getObjectByName('Open_receiving_hopper')!;
  assert.ok(pumpHopper);
  for (const [i, asset] of [detail, low].entries()) {
    const { root, wheel, inlet, feed, joint, outlet } = asset;
    let faces = 6 * triangles(wheel);
    root.traverse((o) => { if (o instanceof Mesh) faces += triangles(o); });
    assert.ok(faces <= [10_000, 2_850][i], `Mixer LOD${i} exceeds its triangle budget (${faces})`);
    const drum = root.getObjectByName('drum')!;
    const chute = root.getObjectByName('chute')!;
    const extension = root.getObjectByName('chute_extension')!;
    assert.equal(extension.parent, chute);
    assert.equal(outlet.parent, extension);

    asset.pose(1.5, 0);
    root.updateMatrixWorld(true);
    assert.ok(new Box3().setFromObject(chute, true).min.z > -4.4, 'stowed chute fits the road envelope');
    assert.equal(drum.rotation.z, 1.5);
    assert.equal(extension.rotation.x, Math.PI);
    asset.pose(2, 0.4);
    assert.ok(chute.rotation.x > -1.38 && chute.rotation.x < -0.27);
    assert.equal(extension.rotation.x, Math.PI, 'extension remains folded while the main chute moves');
    asset.pose(-1.4, 0.8);
    assert.equal(chute.rotation.x, -0.27);
    assert.ok(extension.rotation.x > 0 && extension.rotation.x < Math.PI);
    asset.pose(-2.0, 1);
    assert.equal(extension.rotation.x, 0);
    assert.equal(drum.rotation.z, -2);

    const path = [inlet, feed, joint, outlet].map((marker) => marker.getWorldPosition(new Vector3()));
    for (let k = 1; k < path.length; k++) {
      assert.ok(path[k].y < path[k - 1].y, 'concrete can flow downhill along each chute section');
    }
    for (const b of BUILDINGS) {
      const a = ZONES.find((zone) => zone.id === b.mixerStation)!.pose;
      const p = ZONES.find((zone) => zone.id === b.pumpStation)!.pose;
      root.position.set(a.x, 0, a.z);
      root.rotation.y = a.yaw;
      pump.root.position.set(p.x, 0, p.z);
      pump.root.rotation.y = p.yaw;
      pump.root.updateMatrixWorld(true);
      const box = new Box3().setFromObject(pumpHopper, true);
      const falling = outlet.getWorldPosition(new Vector3());
      assert.ok(falling.y > box.max.y + 0.2, `mixer clears the hopper at ${b.id}`);
      falling.y -= MIXER_CHUTE.outletDrop;
      assert.ok(box.containsPoint(falling), `stream enters the receiving hopper at ${b.id}`);
    }
  }
  for (const key of ['inlet', 'feed', 'joint', 'outlet'] as const) {
    assert.ok(detail[key].getWorldPosition(new Vector3()).distanceTo(low[key].getWorldPosition(new Vector3())) < 1e-5,
      `same ${key} after switching LOD`);
  }
});
