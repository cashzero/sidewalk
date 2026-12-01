import { strict as assert } from 'node:assert';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { Box3, InstancedMesh, Matrix4, Mesh, Vector3, type Object3D } from 'three';
import { modelGltfLoader } from './model-gltf.ts';
import { bindRollerAsset, ROLLER_DRUM_Y } from '../../src/render/models/rollerAsset.ts';

test('roller LODs meet budgets, ground drum and tyres, vibrate and keep articulation rams pinned', async () => {
  const loader = modelGltfLoader();
  const models = await Promise.all(['roller', 'roller-lod1'].map(async (file) => {
    const bytes = await readFile(new URL(`../../public/models/${file}.glb`, import.meta.url));
    const { scene } = await loader.parseAsync(Uint8Array.from(bytes).buffer, '');
    return bindRollerAsset(scene);
  }));
  const position = (o: Object3D) => o.getWorldPosition(new Vector3());
  const near = (a: Vector3, b: Vector3) => assert.ok(a.distanceTo(b) < 1e-4, `${a.toArray()} differs from ${b.toArray()}`);
  const matrix = new Matrix4(), pos = new Vector3();

  for (const [i, asset] of models.entries()) {
    let faces = 0;
    asset.root.traverse((o) => {
      if (o instanceof Mesh) {
        faces += (o.geometry.index?.count ?? o.geometry.attributes.position.count) / 3 * (o instanceof InstancedMesh ? o.count : 1);
      }
    });
    assert.ok(faces <= [6_000, 2_000][i], `LOD${i} triangle budget exceeded (${faces})`);
    assert.equal(asset.wheels.count, 2);
    assert.ok(!asset.root.getObjectByName('wheel_prototype'));

    asset.pose(0, 0, 0, 0);
    asset.root.updateMatrixWorld(true);
    const drumBox = new Box3().setFromObject(asset.drum, true);
    assert.ok(Math.abs(drumBox.min.y) < 0.015, `LOD${i} drum rests on ground (minY=${drumBox.min.y})`);

    asset.wheels.geometry.computeBoundingBox();
    const minY = asset.wheels.geometry.boundingBox!.min.y;
    for (let w = 0; w < 2; w++) {
      asset.wheels.getMatrixAt(w, matrix);
      pos.setFromMatrixPosition(matrix);
      assert.ok(Math.abs(pos.y + minY) < 0.005, `LOD${i} rear wheel ${w} touches ground`);
    }

    // Vibration offsets the drum vertically
    asset.pose(1.0, 0, 1, Math.PI / (2 * 90));
    assert.ok(Math.abs(asset.drum.position.y - (ROLLER_DRUM_Y + 0.012)) < 1e-5);

    const part = (name: string) => asset.root.getObjectByName(name)!;
    for (const steer of [-0.6, -0.3, 0, 0.3, 0.6]) {
      asset.pose(0.5, steer, 0, 0);
      asset.root.updateMatrixWorld(true);
      for (const side of ['left', 'right']) {
        near(position(part(`steer_rod_${side}`)), position(part(`steer_pin_${side}`)));
        assert.ok(part(`steer_piston_${side}`).scale.y > 0.12, `LOD${i} steer piston ${side} exposed at steer=${steer}`);
      }
    }
  }

  for (const steer of [-0.45, 0, 0.45]) {
    for (const asset of models) {
      asset.pose(0.5, steer, 0, 0);
      asset.root.updateMatrixWorld(true);
    }
    near(position(models[0].drum), position(models[1].drum));
  }
});
