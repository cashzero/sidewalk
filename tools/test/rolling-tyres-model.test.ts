import { strict as assert } from 'node:assert';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { Matrix4, MeshStandardMaterial, Vector3 } from 'three';
import { modelGltfLoader } from './model-gltf.ts';
import { bindForkliftAsset } from '../../src/render/models/forkliftAsset.ts';
import { bindLoaderAsset } from '../../src/render/models/loaderAsset.ts';
import { bindRollerAsset } from '../../src/render/models/rollerAsset.ts';

const models = [
  { name: 'forklift', bind: bindForkliftAsset, lift: .15, tilt: 0 },
  { name: 'roller', bind: bindRollerAsset, lift: 0, tilt: 0 },
  { name: 'loader', bind: bindLoaderAsset, lift: .10, tilt: .20 },
];

for (const { name, bind, lift, tilt } of models) {
  test(`${name} tyres preserve both maps and stay within 4 mm of the ground at LOD1`, async () => {
    const loader = modelGltfLoader();
    const [detailed, simple] = await Promise.all(['', '-lod1'].map(async (suffix) => {
      const bytes = await readFile(new URL(`../../public/models/${name}${suffix}.glb`, import.meta.url));
      return bind((await loader.parseAsync(Uint8Array.from(bytes).buffer, '')).scene);
    }));
    for (const asset of [detailed, simple]) {
      const { material, geometry } = asset.wheels;
      assert.ok(material instanceof MeshStandardMaterial && material.vertexColors);
      assert.ok(geometry.hasAttribute('uv') && geometry.hasAttribute('color'));
      for (const map of [material.map, material.normalMap]) {
        assert.ok(map, 'tyres retain their texture maps in both LODs');
        const image = map.image as { width: number; height: number };
        assert.equal(image.width, 512);
        assert.equal(image.height, 128);
        assert.ok(map.userData.pngBytes > 10_000, 'texture contains the baked tread detail');
      }
    }

    const { wheels, pose } = simple;
    const points = wheels.geometry.attributes.position;
    const matrix = new Matrix4(), vertex = new Vector3();
    let worst = 0;

    for (const steer of [-.6, 0, .6]) {
      for (let step = 0; step <= 360; step++) {
        pose(step * Math.PI / 144, steer, lift, tilt);
        for (let wheel = 0; wheel < wheels.count; wheel++) {
          wheels.getMatrixAt(wheel, matrix);
          let bottom = Infinity;
          for (let i = 0; i < points.count; i++) {
            bottom = Math.min(bottom, vertex.fromBufferAttribute(points, i).applyMatrix4(matrix).y);
          }
          worst = Math.max(worst, Math.abs(bottom));
        }
      }
    }

    assert.ok(worst <= .004, `Maximum flat-ground error is ${(worst * 1000).toFixed(2)} mm`);
  });
}
