import { strict as assert } from 'node:assert';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { Box3, Group, InstancedMesh, Matrix4, Mesh, Triangle, Vector3, type Object3D } from 'three';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { bindFlatbedAsset, FLATBED_GATE_NAMES } from '../../src/render/models/flatbedAsset.ts';
import { forkliftModel } from '../../src/render/models/machines.ts';
import { buildCargo, flatbedModel } from '../../src/render/models/vehicles.ts';
import { BED, FORK_LOAD_DY, FORK_REACH, bedUnit, topOfLastStack } from '../../src/sim/cargo.ts';
import { DELIVERY_SIZE, MATERIALS } from '../../src/sim/config.ts';
import { Flatbed, Forklift } from '../../src/sim/agents/trucks.ts';

function crossesMesh(root: Object3D, regions: Box3[]) {
  const triangle = new Triangle(), inst = new Matrix4(), world = new Matrix4();
  let collision = false;
  root.updateWorldMatrix(true, true);
  root.traverse((object) => {
    if (!(object instanceof Mesh) || collision) return;
    const { index, attributes: { position } } = object.geometry;
    const vertices = index?.count ?? position.count;
    // cargo is drawn as instances of one unit: every instance is tested where it sits
    const copies = object instanceof InstancedMesh ? object.count : 1;
    for (let k = 0; k < copies; k++) {
      world.copy(object.matrixWorld);
      if (object instanceof InstancedMesh) { object.getMatrixAt(k, inst); world.multiply(inst); }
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

test('flatbed deck fits the shared cargo layout and leaves both fork paths open', async (t) => {
  const file = await readFile(new URL('../../public/models/flatbed.glb', import.meta.url));
  const { scene } = await new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).parseAsync(Uint8Array.from(file).buffer, '');
  const asset = bindFlatbedAsset(scene);
  const bed = asset.root.getObjectByName('Deck_boards');
  assert.ok(bed, 'GLB has a visible deck');
  const deck = new Box3().setFromObject(bed, true);
  // Meshopt export rounds vertex positions to within a couple of millimetres.
  assert.ok(Math.abs(deck.max.y - BED.y) < 0.002);
  assert.ok(Math.abs(deck.max.z - deck.min.z - BED.len) < 0.002);
  const apron = asset.root.getObjectByName('Wraparound_bumper_and_wheel_arches');
  assert.ok(apron, 'lower front body wraps into both wheel arches');
  const apronBounds = new Box3().setFromObject(apron, true);
  assert.ok(apronBounds.min.y > 0.50 && apronBounds.min.y < 0.60);
  assert.ok(apronBounds.max.x - apronBounds.min.x > 2.45);
  const triangles = (mesh: Mesh) => (mesh.geometry.index?.count ?? mesh.geometry.attributes.position.count) / 3;
  let total = 6 * triangles(asset.wheel);
  asset.root.traverse((o) => { if (o instanceof Mesh) total += triangles(o); });
  assert.ok(total < 10_000, `Flatbed triangle budget exceeded (${total})`);
  const gates = FLATBED_GATE_NAMES.map((name) => asset.root.getObjectByName(`gate_${name}`)!);
  asset.root.updateMatrixWorld(true);
  for (const gate of gates) assert.ok(new Box3().setFromObject(gate, true).max.y > BED.y + 0.35);
  asset.poseGate(0.5);
  assert.ok(Math.abs(gates[0].rotation.z) > 1, 'hinge moves between its two stops');
  asset.poseGate(1);
  asset.root.updateMatrixWorld(true);
  for (const gate of gates) assert.ok(new Box3().setFromObject(gate, true).max.y < BED.y - 0.02);
  const openPanels = gates.filter((gate) => gate.position.x < 0).map((gate) => new Box3().setFromObject(gate, true));

  // The factory only needs a canvas to initialize its procedural materials.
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

  const fork = new Forklift(), model = forkliftModel();
  const loads = new Group();
  loads.position.set(0, BED.y, BED.z);
  const modelLoad = model.root.getObjectByName('fork_load')!;
  const tines = model.root.getObjectByName('fork_tines')!.children[0];
  assert.ok(tines instanceof Mesh);
  const vertices = tines.geometry.getAttribute('position');
  const point = new Vector3();

  for (const [code, mat] of MATERIALS.entries()) {
    for (let units = DELIVERY_SIZE[mat]; units > 0;) {
      const pick = topOfLastStack((i) => bedUnit(mat, i), units, 2)!;
      const { a, c, y } = pick.bottom;
      const z = BED.z + a;
      buildCargo(loads, code + 1, units, 'truck');
      fork.j[2] = BED.y + y - FORK_LOAD_DY;
      model.root.position.set(c - FORK_REACH, 0, z);
      model.root.rotation.y = Math.PI / 2;
      model.update(fork, 1, 0, 0);
      const center = modelLoad.getWorldPosition(point);
      assert.ok(center.distanceTo(new Vector3(c, BED.y + y, z)) < 0.0001, 'truck and fork share the handoff point');

      tines.updateWorldMatrix(true, false);
      const regions = [new Box3(), new Box3()];
      for (let i = 0; i < vertices.count; i++) {
        point.fromBufferAttribute(vertices, i);
        const index = point.x < 0 ? 0 : 1;
        regions[index].expandByPoint(point.applyMatrix4(tines.matrixWorld));
      }
      assert.ok(!crossesMesh(asset.root, regions), `${mat} stack ${pick.bottom.stack} has clear access from the unloading side`);
      assert.ok(!crossesMesh(loads, regions), `${mat} stack ${pick.bottom.stack} has space for both tines inside its pallet`);
      assert.ok(!crossesMesh(model.root, openPanels), 'the forklift body and mast clear the lowered panels');
      units -= pick.n;
    }
  }

  // Crane parts on a flatbed must survive buildCargo(cargo, 0, 0, 'truck') clearing regular cargo
  const fbModel = flatbedModel(false);
  const fb = new Flatbed();
  fb.units = 0;
  fb.parts = [
    { id: 1, k: 'mast', bed: 0, len: 0 },
    { id: 2, k: 'mast', bed: 1, len: 0 },
    { id: 3, k: 'mast', bed: 2, len: 0 },
  ];
  fb.snapshot();
  fbModel.update(fb, 1, 0, 0);
  const craneParts = fbModel.root.getObjectByName('crane_parts');
  assert.ok(craneParts, 'crane_parts group stays mounted on flatbed root');
  assert.equal(craneParts.children.length, 3, 'all 3 mast sections rendered on flatbed');
  fb.parts = fb.parts.slice(1);
  fbModel.update(fb, 1, 0, 0);
  assert.equal(craneParts.children.length, 2, '2 mast sections remain after unloading 1');
});
