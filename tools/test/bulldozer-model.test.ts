import { strict as assert } from 'node:assert';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { Box3, InstancedMesh, Matrix4, Mesh, Vector3 } from 'three';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { bindBulldozerAsset } from '../../src/render/models/bulldozerAsset.ts';
import { bulldozerModel } from '../../src/render/models/machines.ts';
import { Bulldozer } from '../../src/sim/agents/earthmovers.ts';

test('bulldozer detail levels match the cutting edge, push-arm pins, cylinder pins and forward or reverse travel', async () => {
  const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
  const models = await Promise.all(['bulldozer', 'bulldozer-lod1'].map(async (file) => {
    const bytes = await readFile(new URL(`../../public/models/${file}.glb`, import.meta.url));
    const { scene } = await loader.parseAsync(Uint8Array.from(bytes).buffer, '');
    return bindBulldozerAsset(scene);
  }));
  const matrix = new Matrix4(), v = new Vector3();
  const position = (o: Mesh | ReturnType<typeof bindBulldozerAsset>['edge']) => o.getWorldPosition(new Vector3());
  const near = (a: Vector3, b: Vector3) => assert.ok(a.distanceTo(b) < 1e-4, `${a.toArray()} differs from ${b.toArray()}`);
  for (const [i, asset] of models.entries()) {
    let faces = 0;
    asset.root.traverse((o) => {
      if (o instanceof Mesh) {
        faces += (o.geometry.index?.count ?? o.geometry.attributes.position.count) / 3 * (o instanceof InstancedMesh ? o.count : 1);
      }
    });
    assert.ok(faces <= [15_000, 4_000][i], `LOD${i} triangle budget exceeded (${faces})`);
    assert.equal(asset.pads.count, 76);
    asset.pose(0, 0);
    const edge = position(asset.edge);
    assert.ok(Math.abs(edge.y - 0.045) < 0.0001);
    assert.ok(Math.abs(edge.z - 3) < 0.04, 'cutting edge matches the simulation grading reach');
    asset.pads.getMatrixAt(5, matrix);
    const onGround = v.setFromMatrixPosition(matrix).clone();
    asset.pads.geometry.computeBoundingBox();
    assert.ok(Math.abs(onGround.y + asset.pads.geometry.boundingBox!.min.y) < 0.003, 'lower tread touches the ground');
    for (const travel of [0.2, -0.2]) {
      asset.pose(travel, 0);
      asset.pads.getMatrixAt(5, matrix);
      assert.ok(Math.abs(v.setFromMatrixPosition(matrix).z - onGround.z + travel) < 1e-5);
    }

    const name = (id: string) => asset.root.getObjectByName(id)!;
    const extent = new Box3().setFromObject(name('ripper'), true);
    assert.ok(extent.min.y > 0.5, 'stowed ripper stays above the ground');
    asset.pose(0, 0.6, 0, 1);
    const lowered = new Box3().setFromObject(name('ripper'), true);
    assert.ok(lowered.min.y < -0.12 && lowered.min.y > -0.25, 'deployed teeth reach below the track plane');
    asset.pose(0, 0.6);
    for (const lift of [0, 0.15, 0.35, 0.6, 1]) {
      asset.pose(0, lift);
      for (const side of ['left', 'right']) {
        const arm = name(`push_arm_${side}`);
        const art = name(`push_beam_${side}`) as Mesh;
        art.geometry.computeBoundingBox();
        const end = art.geometry.boundingBox!.max.z;
        assert.ok(arm.localToWorld(new Vector3(0, 0, end)).distanceTo(position(name(`push_pin_${side}`))) < 0.005,
          'rigid push arms stay on their blade pins');
        near(position(name(`lift_pin_${side}`)), position(name(`lift_rod_${side}`)));
        assert.ok(name(`piston_${side}`).scale.y > 0.12);
      }
    }
  }
  for (const lift of [0, 0.6, 1]) {
    for (const asset of models) asset.pose(0, lift);
    near(position(models[0].edge), position(models[1].edge));
  }
});

test('the model grows and spreads the soil ridge in front of the blade, then clears it on release', (t) => {
  // Node supplies just the canvas API used to initialize procedural materials.
  const original = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', { configurable: true, value: {
    createElement: () => ({ getContext: () => ({
      createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }),
      putImageData() {}, fillRect() {}, beginPath() {}, arc() {}, fill() {},
    }) }),
  } });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'document', original);
    else Reflect.deleteProperty(globalThis, 'document');
  });
  const dozer = new Bulldozer(), model = bulldozerModel(() => false);
  const heap = model.root.getObjectByName('blade_soil')!;
  dozer.j = [0, 0, 0, 1];
  dozer.pj = [0, 0, 0, 0];
  model.update(dozer, .5, 0, 0);
  assert.ok(heap.visible && heap.position.z > 3);
  const small = heap.scale.clone();
  dozer.j[3] = 4;
  model.update(dozer, 1, 0.1, 0);
  assert.ok(heap.scale.x > small.x && heap.scale.y > small.y && heap.scale.z > small.z);
  assert.ok(heap.position.y < 0.04, 'soil ridge remains at the ground plane');
  dozer.j[3] = 0;
  model.update(dozer, 1, 0.2, 0);
  assert.ok(!heap.visible);
});
