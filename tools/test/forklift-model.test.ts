import { strict as assert } from 'node:assert';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { Box3, Euler, Group, InstancedMesh, Matrix4, Mesh, Quaternion, Triangle, Vector3, type Object3D } from 'three';
import { modelGltfLoader } from './model-gltf.ts';
import { bindFlatbedAsset, FLATBED_GATE_NAMES } from '../../src/render/models/flatbedAsset.ts';
import { bindForkliftAsset, FORKLIFT_WHEELS, forkliftInnerMastLift } from '../../src/render/models/forkliftAsset.ts';
import { buildCargo } from '../../src/render/models/vehicles.ts';
import { BED, FORK_LOAD_DY, FORK_REACH, bedUnit, topOfLastStack } from '../../src/sim/cargo.ts';
import { DELIVERY_SIZE, MATERIALS } from '../../src/sim/config.ts';

function crossesMesh(root: Object3D, regions: Box3[], skip?: (o: Object3D) => boolean) {
  const triangle = new Triangle();
  let collision = false;
  root.updateWorldMatrix(true, true);
  root.traverse((object) => {
    if (collision || (skip && skip(object))) return;
    if (!(object instanceof Mesh)) return;
    const { index, attributes: { position } } = object.geometry;
    const vertices = index?.count ?? position.count;
    const count = object instanceof InstancedMesh ? object.count : 1;
    const inst = new Matrix4(), world = new Matrix4();
    for (let k = 0; k < count && !collision; k++) {
      if (object instanceof InstancedMesh) {
        object.getMatrixAt(k, inst);
        world.multiplyMatrices(object.matrixWorld, inst);
      } else {
        world.copy(object.matrixWorld);
      }
      for (let i = 0; i < vertices; i += 3) {
        for (const [offset, point] of [triangle.a, triangle.b, triangle.c].entries()) {
          point.fromBufferAttribute(position, index?.getX(i + offset) ?? i + offset).applyMatrix4(world);
        }
        if (regions.some((region) => region.intersectsTriangle(triangle))) { collision = true; return; }
      }
    }
  });
  return collision;
}

test('forklift LODs meet triangle budgets, wheel grounding, rear steering, telescoping mast and tilt pins', async () => {
  const loader = modelGltfLoader();
  const models = await Promise.all(['forklift', 'forklift-lod1'].map(async (file) => {
    const bytes = await readFile(new URL(`../../public/models/${file}.glb`, import.meta.url));
    const { scene } = await loader.parseAsync(Uint8Array.from(bytes).buffer, '');
    return bindForkliftAsset(scene);
  }));
  const position = (o: Object3D) => o.getWorldPosition(new Vector3());
  const near = (a: Vector3, b: Vector3) => assert.ok(a.distanceTo(b) < 1e-4, `${a.toArray()} differs from ${b.toArray()}`);

  const matrix = new Matrix4(), pos = new Vector3(), quat = new Quaternion(), scale = new Vector3(), euler = new Euler(0, 0, 0, 'YXZ');
  for (const [i, asset] of models.entries()) {
    let faces = 0;
    asset.root.traverse((o) => {
      if (o instanceof Mesh) {
        faces += (o.geometry.index?.count ?? o.geometry.attributes.position.count) / 3 * (o instanceof InstancedMesh ? o.count : 1);
      }
    });
    assert.ok(faces <= [6_000, 2_000][i], `LOD${i} triangle budget exceeded (${faces})`);
    assert.equal(asset.wheels.count, 4);
    assert.ok(!asset.root.getObjectByName('wheel_prototype'), 'wheel prototype removed after instancing');

    // Wheel grounding and rear-wheel steering
    asset.pose(0, 0.45, 0.15, 0);
    asset.wheels.geometry.computeBoundingBox();
    const minY = asset.wheels.geometry.boundingBox!.min.y;
    for (let w = 0; w < 4; w++) {
      asset.wheels.getMatrixAt(w, matrix);
      matrix.decompose(pos, quat, scale);
      euler.setFromQuaternion(quat, 'YXZ');
      assert.ok(Math.abs(pos.y + minY * scale.y) < 0.004, `LOD${i} wheel ${w} touches ground`);
      if (FORKLIFT_WHEELS[w].steer) {
        assert.ok(Math.abs(euler.y + 0.45) < 1e-4, `LOD${i} rear wheel ${w} steers opposite to yaw rate`);
      } else {
        assert.ok(Math.abs(euler.y) < 1e-4, `LOD${i} front drive wheel ${w} stays straight`);
      }
    }

    // Two-stage mast telescoping, tilt cylinder pins and fork handoff point
    const part = (name: string) => asset.root.getObjectByName(name)!;
    for (const [forkH, tilt] of [[0.15, 0], [0.30, 0.08], [1.4, 0], [2.8, 0.06], [2.2, -0.05]] as const) {
      asset.pose(1.2, -0.3, forkH, tilt);
      asset.root.updateMatrixWorld(true);
      assert.ok(Math.abs(asset.innerMast.position.y - forkliftInnerMastLift(forkH)) < 1e-5);
      assert.ok(Math.abs(asset.carriage.position.y - forkH) < 1e-5);
      if (tilt === 0) {
        near(position(asset.load), new Vector3(0, forkH + FORK_LOAD_DY, FORK_REACH));
      }
      for (const side of ['left', 'right']) {
        near(position(part(`tilt_rod_${side}`)), position(part(`tilt_pin_${side}`)));
        assert.ok(part(`tilt_piston_${side}`).scale.y > 0.15, `LOD${i} tilt piston ${side} stays exposed`);
      }
    }
  }

  for (const [forkH, tilt] of [[0.15, 0], [1.35, 0.08], [2.6, 0.04]] as const) {
    for (const asset of models) {
      asset.pose(0, 0, forkH, tilt);
      asset.root.updateMatrixWorld(true);
    }
    near(position(models[0].load), position(models[1].load));
  }
});

test('forklift GLB tines clear flatbed deck, lowered panels and all five pallet types', async (t) => {
  const loader = modelGltfLoader();
  const loadGlb = async (name: string) => {
    const bytes = await readFile(new URL(`../../public/models/${name}.glb`, import.meta.url));
    return (await loader.parseAsync(Uint8Array.from(bytes).buffer, '')).scene;
  };
  const flatbed = bindFlatbedAsset(await loadGlb('flatbed'));
  flatbed.poseGate(1);
  flatbed.root.updateMatrixWorld(true);
  const gates = FLATBED_GATE_NAMES.map((name) => flatbed.root.getObjectByName(`gate_${name}`)!);
  const openPanels = gates.filter((gate) => gate.position.x < 0).map((gate) => new Box3().setFromObject(gate, true));

  const document = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', { configurable: true, value: {
    createElement: () => ({ getContext: () => ({
      createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }),
      putImageData() {}, fillRect() {}, beginPath() {}, arc() {}, fill() {},
    }) }),
  } });
  t.after(() => {
    if (document) Object.defineProperty(globalThis, 'document', document);
    else Reflect.deleteProperty(globalThis, 'document');
  });

  const loads = new Group();
  loads.position.set(0, BED.y, BED.z);
  const point = new Vector3();

  for (const name of ['forklift', 'forklift-lod1'] as const) {
    const asset = bindForkliftAsset(await loadGlb(name));
    const blades = asset.tines.children[0];
    assert.ok(blades instanceof Mesh);
    const vertices = blades.geometry.getAttribute('position');

    for (const [code, mat] of MATERIALS.entries()) {
      for (let units = DELIVERY_SIZE[mat]; units > 0;) {
        const pick = topOfLastStack((i) => bedUnit(mat, i), units, 2)!;
        const { a, c, y } = pick.bottom;
        const z = BED.z + a;
        buildCargo(loads, code + 1, units, 'truck');
        asset.root.position.set(c - FORK_REACH, 0, z);
        asset.root.rotation.y = Math.PI / 2;
        asset.pose(0, 0, BED.y + y - FORK_LOAD_DY, 0);
        asset.root.updateMatrixWorld(true);

        const center = asset.load.getWorldPosition(point);
        assert.ok(center.distanceTo(new Vector3(c, BED.y + y, z)) < 0.0005, `${name}: handoff mismatch on ${mat}`);

        blades.updateWorldMatrix(true, false);
        const regions = [new Box3(), new Box3()];
        for (let i = 0; i < vertices.count; i++) {
          point.fromBufferAttribute(vertices, i);
          const index = point.x < 0 ? 0 : 1;
          regions[index].expandByPoint(point.applyMatrix4(blades.matrixWorld));
        }
        assert.ok(!crossesMesh(flatbed.root, regions), `${name}: ${mat} stack ${pick.bottom.stack} clears flatbed`);
        assert.ok(!crossesMesh(loads, regions), `${name}: ${mat} stack ${pick.bottom.stack} fits pallet fork pockets`);
        assert.ok(!crossesMesh(asset.root, openPanels, (o) => o === blades), `${name}: body and mast clear lowered flatbed panels`);
        units -= pick.n;
      }
    }
  }
});
