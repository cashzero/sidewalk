import { strict as assert } from 'node:assert';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { Box3, Matrix4, Mesh, Vector3, type InstancedMesh } from 'three';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { bindDumpTruckAsset, DUMP_BED, dumpBedSurface, poseDumpBody } from '../../src/render/models/dumpTruckAsset.ts';
import { dumpTruckModel } from '../../src/render/models/vehicles.ts';
import { DumpTruck } from '../../src/sim/agents/earthmovers.ts';

const bytesFor = (file: string) => readFile(new URL(`../../public/models/${file}`, import.meta.url));
const pos = new Vector3();
const samePoint = (a: Vector3, b: Vector3) => assert.ok(a.distanceTo(b) < 1e-5, `${a.toArray()} differs from ${b.toArray()}`);

test('dump truck GLBs preserve the tailgate, rear lip, telescoping pins and visible payload across LODs', async () => {
  const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
  const models = await Promise.all(['dump-truck.glb', 'dump-truck-lod1.glb'].map(async (file) => {
    const bytes = await bytesFor(file);
    return bindDumpTruckAsset((await loader.parseAsync(Uint8Array.from(bytes).buffer, '')).scene);
  }));
  const [high, low] = models;
  for (const [i, asset] of models.entries()) {
    const triangles = (mesh: Mesh) => (mesh.geometry.index?.count ?? mesh.geometry.attributes.position.count) / 3;
    let count = 10 * triangles(asset.wheel);
    asset.root.traverse((o) => { if (o instanceof Mesh) count += triangles(o); });
    assert.ok(count <= [10_000, 3_000][i], `LOD${i} has ${count} triangles`);
    asset.wheel.geometry.computeBoundingBox();
    assert.ok(Math.abs(asset.wheel.geometry.boundingBox!.min.y + 0.55) < 0.010);
    const { body } = asset;
    poseDumpBody(body, 0, 0);
    assert.ok(new Box3().setFromObject(asset.root, true).max.z < 4.30, 'cab front fits the simulation length');
    assert.equal(body.gate.rotation.x, 0);
    assert.equal(body.soil.visible, false);
    const payloadCenter = DUMP_BED.hinge[2] + DUMP_BED.soilCenter;
    assert.equal(dumpBedSurface(0, payloadCenter, 0), DUMP_BED.floorHeight);
    assert.ok(dumpBedSurface(0, payloadCenter, 12) > dumpBedSurface(0, payloadCenter, 4));
    poseDumpBody(body, 0, 4);
    const small = body.soil.morphTargetInfluences![0], width = body.soil.scale.x, length = body.soil.scale.z;
    poseDumpBody(body, 0, 12);
    assert.ok(body.soil.visible && body.soil.morphTargetInfluences![0] > small);
    assert.ok(body.soil.scale.x > width && body.soil.scale.z > length);
    assert.equal(body.soil.morphTargetDictionary!.Loaded, 0);
    let stroke = 0;
    for (const tip of [0, 0.28, 0.45, 0.67, 0.85, 1]) {
      poseDumpBody(body, tip, 5);
      const reach = body.stages.at(-1)!.position.y;
      assert.ok(reach > stroke);
      stroke = reach;
      samePoint(body.pin.getWorldPosition(new Vector3()), body.stages.at(-1)!.getWorldPosition(new Vector3()));
      for (let stage = 1; stage < body.stages.length; stage++) {
        assert.ok(body.stages[stage].position.y - body.stages[stage - 1].position.y < 1.02,
          'each cylinder stage keeps overlap at full lift');
      }
      if (tip >= 0.45) {
        const edge = body.gate.localToWorld(pos.set(0, -1.27, -0.045));
        assert.ok(body.bed.worldToLocal(edge).z < DUMP_BED.outlet[2] - 0.5, 'gate is clear before soil discharges');
      }
    }
    assert.ok(body.soil.position.z < 0, 'the remaining load has slid toward the rear lip');
    const gateBottom = body.gate.localToWorld(pos.set(0, -1.32, -0.144));
    assert.ok(gateBottom.y > 2.05, 'the fully open gate stays raised above the spoil');
    poseDumpBody(body, 1, 0);
    assert.equal(body.soil.visible, false);
    poseDumpBody(body, 0, 0);
    assert.equal(body.gate.rotation.x, 0);
  }

  for (const tip of [0, 0.45, 0.8, 1]) {
    for (const { body } of models) poseDumpBody(body, tip, 6);
    samePoint(high.outlet.getWorldPosition(new Vector3()), low.outlet.getWorldPosition(new Vector3()));
  }
});

test('the running dump truck keeps its ten tyres, payload and outlet aligned when changing LOD', async (t) => {
  t.mock.method(globalThis, 'fetch', async (request: Request) => {
    const bytes = await bytesFor(new URL(request.url).pathname.split('/').at(-1)!);
    return new Response(Uint8Array.from(bytes));
  });
  const documentDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', { configurable: true, value: {
    baseURI: 'https://local.test/',
    createElement: () => ({ getContext: () => ({
      createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }),
      putImageData() {}, fillRect() {}, beginPath() {}, arc() {}, fill() {},
    }) }),
  } });
  const progressDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'ProgressEvent');
  if (!progressDescriptor) Object.defineProperty(globalThis, 'ProgressEvent', { configurable: true, value: class extends Event {} });
  t.after(() => {
    if (documentDescriptor) Object.defineProperty(globalThis, 'document', documentDescriptor);
    else Reflect.deleteProperty(globalThis, 'document');
    if (!progressDescriptor) Reflect.deleteProperty(globalThis, 'ProgressEvent');
  });

  const e = new DumpTruck();
  e.j = [0.5, 0.3, 0.68, 5];
  e.pj = [...e.j];
  let detail: 0 | 1 = 1;
  const model = dumpTruckModel(() => detail);
  model.root.position.set(3, 2, 7);
  model.root.rotation.y = 0.87;
  const update = () => model.update(e, 1, 0, 0);
  update();
  const fallback = model.soilOutlet!().clone();
  const wheels = model.root.getObjectByName('wheels') as InstancedMesh;
  assert.equal(wheels.count, 10);
  for (const [index, offset, steered] of [[0, -0.98, true], [2, -0.616, false], [3, -1.035, false]] as const) {
    const matrix = new Matrix4();
    wheels.getMatrixAt(index, matrix);
    assert.ok(Math.abs(pos.setFromMatrixPosition(matrix).x - offset) < 1e-5);
    const turned = Math.abs(new Vector3(1, 0, 0).transformDirection(matrix).z) > 0.2;
    assert.equal(turned, steered);
  }
  const carrier = () => model.root.getObjectByName('carrier');
  async function waitFor(which: ReturnType<typeof carrier>) {
    for (let i = 0; i < 100; i++) {
      update();
      if (carrier() && carrier() !== which) return;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.fail('GLB did not finish loading');
  }
  await waitFor(undefined);
  samePoint(fallback, model.soilOutlet!());
  const low = carrier();
  const lowTire = wheels.geometry;
  const lowSoil = (model.root.getObjectByName('bed_soil') as Mesh).morphTargetInfluences![0];
  detail = 0;
  update();
  assert.equal(carrier(), low);
  await waitFor(low);
  samePoint(fallback, model.soilOutlet!());
  assert.equal((model.root.getObjectByName('bed_soil') as Mesh).morphTargetInfluences![0], lowSoil);
  assert.equal(carrier()!.userData.pickRoot, model.root);
  assert.notEqual(wheels.geometry, lowTire);
  detail = 1;
  update();
  assert.equal(carrier(), low);
});
