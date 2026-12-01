import { strict as assert } from 'node:assert';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { InstancedMesh, Matrix4, Mesh, Vector3, type Object3D } from 'three';
import { modelGltfLoader } from './model-gltf.ts';
import { bindLoaderAsset } from '../../src/render/models/loaderAsset.ts';

test('wheel loader LODs meet budgets, ground tyres, articulate and keep Z-bar and cylinders pinned', async () => {
  const loader = modelGltfLoader();
  const models = await Promise.all(['loader', 'loader-lod1'].map(async (file) => {
    const bytes = await readFile(new URL(`../../public/models/${file}.glb`, import.meta.url));
    const { scene } = await loader.parseAsync(Uint8Array.from(bytes).buffer, '');
    return bindLoaderAsset(scene);
  }));
  const position = (o: Object3D) => o.getWorldPosition(new Vector3());
  const near = (a: Vector3, b: Vector3) => assert.ok(a.distanceTo(b) < 1e-3, `${a.toArray()} differs from ${b.toArray()}`);
  const matrix = new Matrix4(), pos = new Vector3();

  for (const [i, asset] of models.entries()) {
    let faces = 0;
    asset.root.traverse((o) => {
      if (o instanceof Mesh) {
        faces += (o.geometry.index?.count ?? o.geometry.attributes.position.count) / 3 * (o instanceof InstancedMesh ? o.count : 1);
      }
    });
    assert.ok(faces <= [15_000, 4_000][i], `LOD${i} triangle budget exceeded (${faces})`);
    assert.equal(asset.wheels.count, 4);
    assert.ok(!asset.root.getObjectByName('wheel_prototype'));
    assert.ok(asset.root.getObjectByName('Cab_glazing'), `LOD${i} preserves transparent cab glazing`);

    asset.pose(0, 0.45, 0.1, 0.2);
    asset.wheels.geometry.computeBoundingBox();
    const minY = asset.wheels.geometry.boundingBox!.min.y;
    for (let w = 0; w < 4; w++) {
      asset.wheels.getMatrixAt(w, matrix);
      pos.setFromMatrixPosition(matrix);
      assert.ok(Math.abs(pos.y + minY) < 0.005, `LOD${i} wheel ${w} touches ground`);
    }

    const part = (name: string) => asset.root.getObjectByName(name)!;
    const poses = [
      [0.0, 0.10, 0.20],   // idle
      [0.45, 0.05, -0.10], // scoop
      [-0.45, 0.30, 0.90], // carry curled
      [0.30, 1.00, -0.70], // high dump
      [0.0, 0.60, 0.40],   // mid lift
    ] as const;
    for (const [steer, lift, tilt] of poses) {
      asset.pose(1.0, steer, lift, tilt);
      asset.root.updateMatrixWorld(true);

      // Verify exact simulated mouth() world coordinates
      const armsRx = 0.45 - lift * 1.15;
      const bucketRx = -armsRx - tilt * 0.9 + 0.1;
      const expected = new Vector3(0, -0.7, 1.0)
        .applyAxisAngle(new Vector3(1, 0, 0), bucketRx)
        .add(new Vector3(0, 0, 2.9))
        .applyAxisAngle(new Vector3(1, 0, 0), armsRx)
        .add(new Vector3(0, 1.7, 0.5))
        .applyAxisAngle(new Vector3(0, 1, 0), steer * 0.9)
        .add(new Vector3(0, 0, 0.3));
      near(position(asset.mouth), expected);

      // Steering, lift, and Z-bar tilt cylinders + Z-bar connecting link pin continuity
      for (const side of ['left', 'right']) {
        near(position(part(`steer_rod_${side}`)), position(part(`steer_pin_${side}`)));
        assert.ok(part(`steer_piston_${side}`).scale.y > 0.12);
        near(position(part(`lift_rod_${side}`)), position(part(`lift_pin_${side}`)));
        assert.ok(part(`lift_piston_${side}`).scale.y > 0.15);
      }
      near(position(part('tilt_rod')), position(part('tilt_pin')));
      assert.ok(part('tilt_piston').scale.y > 0.12);
      near(position(asset.zlink), position(part('zlink_joint')));
      near(asset.zlink.localToWorld(new Vector3(0, 0, 1.46)), position(part('zlink_pin')));
    }
  }

  for (const [steer, lift, tilt] of [[0.3, 0.05, -0.1], [-0.2, 1.0, -0.7]] as const) {
    for (const asset of models) {
      asset.pose(0, steer, lift, tilt);
      asset.root.updateMatrixWorld(true);
    }
    near(position(models[0].mouth), position(models[1].mouth));
  }
});
