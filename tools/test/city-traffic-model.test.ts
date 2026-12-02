import { strict as assert } from 'node:assert';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { Box3, InstancedMesh, Matrix4, Mesh, MeshStandardMaterial, Raycaster, Vector3, type Object3D } from 'three';
import { bindCityTrafficAsset, CITY_TRAFFIC_LENGTHS, CITY_TRAFFIC_LOD, CITY_TRAFFIC_TYPES } from '../../src/render/models/cityTrafficAsset.ts';
import { chooseVehicleLod, type VehicleLod } from '../../src/render/models/vehicleAsset.ts';
import { carModel } from '../../src/render/models/vehicles.ts';
import { CityCar } from '../../src/sim/agents/trucks.ts';
import { World } from '../../src/sim/world.ts';
import { modelGltfLoader } from './model-gltf.ts';

async function loadRig(style: string, lod: VehicleLod) {
  const suffix = lod ? `-lod${lod}` : '';
  const bytes = await readFile(new URL(`../../public/models/city-${style}${suffix}.glb`, import.meta.url));
  return bindCityTrafficAsset((await modelGltfLoader().parseAsync(Uint8Array.from(bytes).buffer, '')).scene);
}
const levels = [0, 1, 2] as const;
const triangles = (mesh: Mesh) => (mesh.geometry.index?.count ?? mesh.geometry.attributes.position.count) / 3;
const near = (a: number, b: number, tolerance = 1e-4) => assert.ok(Math.abs(a - b) < tolerance, `${a} vs ${b}`);
const lamp = (root: Object3D, name: string) => (root.getObjectByName(name) as Mesh).material as MeshStandardMaterial;

test('all six city vehicle types fit their three budgets and keep their stance while driving', async () => {
  for (const [variant, style] of CITY_TRAFFIC_TYPES.entries()) {
    const rigs = await Promise.all(levels.map((lod) => loadRig(style, lod)));
    let detail: VehicleLod = 0;
    const model = carModel(variant, 3, () => detail, (lod) => rigs[lod]);
    const car = new CityCar();
    const wheels = model.root.getObjectByName('wheels') as InstancedMesh;
    const matrix = new Matrix4();
    const tyrePoint = new Vector3();
    const precisions = [3000, 1650, 900];
    for (const [lod, rig] of rigs.entries()) {
      detail = lod as VehicleLod;
      model.update(car, 1, 0, 0);
      assert.equal(wheels.count, style === 'bus' ? 6 : style === 'motorcycle' ? 2 : 4);
      assert.deepEqual(rig.slots, rigs[0].slots);
      const glazing = rig.root.getObjectByName('glass');
      assert.equal(Boolean(glazing), lod === 0 && style !== 'motorcycle');
      if (glazing) {
        const material = (glazing as Mesh).material as MeshStandardMaterial;
        assert.equal(material.transparent, style === 'taxi' || style === 'bus');
        assert.equal(material.depthWrite, !material.transparent);
      }
      assert.equal(triangles(wheels), triangles(rig.wheel));
      let count = triangles(wheels) * wheels.count;
      rig.root.traverse((part) => { if (part instanceof Mesh) count += triangles(part); });
      assert.ok(count <= precisions[lod], `${style} LOD${lod} has ${count} triangles`);
      const { min, max } = new Box3().setFromObject(model.root, true);
      near(max.z - min.z, CITY_TRAFFIC_LENGTHS[variant], .06);
      assert.ok(min.y >= -.002, `${style} LOD${lod}: mesh protrudes under the road`);

      // Sweep a full revolution while turning. The finite tyre silhouette stays within 7 mm of the road.
      const tyre = wheels.geometry.attributes.position;
      const slot = rig.slots[0];
      assert.equal(slot.steer, true);
      car.j[1] = .55;
      for (let i = 0; i < 90; i++) {
        car.j[0] = i * Math.PI * 2 / 90 * slot.y / car.wheelR;
        model.update(car, 1, 0, 0);
        wheels.getMatrixAt(0, matrix);
        let clearance = Infinity;
        for (let v = 0; v < tyre.count; v++) {
          clearance = Math.min(clearance, tyrePoint.fromBufferAttribute(tyre, v).applyMatrix4(matrix).y);
        }
        assert.ok(clearance >= -.0003 && clearance < .007, `${style} LOD${lod}: ${clearance} m clearance`);
      }
      car.j[0] = car.j[1] = 0;
    }
    model.dispose?.();
  }
});

test('sedan, SUV and van keep closed roofs and distinct silhouettes at every zoom', async () => {
  const profiles = [
    { style: 'sedan', roofY: [1.43, 1.57], rearY: [.86, .99], hoodY: [.81, .96] },
    { style: 'suv', roofY: [1.69, 1.82], rearY: [1.63, 1.81], hoodY: [1.03, 1.17] },
    { style: 'van', roofY: [1.98, 2.11], rearY: [1.99, 2.11], hoodY: [1.18, 1.30] },
  ] as const;
  const down = new Vector3(0, -1, 0);
  const ray = new Raycaster();
  for (const { style, roofY, rearY, hoodY } of profiles) {
    const rigs = await Promise.all(levels.map((lod) => loadRig(style, lod)));
    for (const [lod, { root }] of rigs.entries()) {
      const paint = root.getObjectByName('paint')!;
      root.updateMatrixWorld(true);
      const heightAt = (x: number, z: number, surface: Object3D) => {
        ray.set(new Vector3(x, 3, z), down);
        return ray.intersectObject(surface, surface === root)[0]?.point.y ?? 0;
      };
      const within = (label: string, actual: number, [lo, hi]: readonly [number, number]) => {
        assert.ok(actual >= lo && actual <= hi, `${style} LOD${lod} ${label}: ${actual} m`);
      };
      for (const x of [-.42, 0, .42]) for (const z of [-.67, -.29, .075]) {
        within('roof', heightAt(x, z, paint), roofY);
      }
      within('rear deck or cargo roof', heightAt(0, -1.77, root), rearY);
      within('hood above the wheel', heightAt(0, 1.92, paint), hoodY);
    }
  }
});

test('city traffic keeps its selected root and steering pose during asynchronous LOD swaps', async () => {
  const rigs = await Promise.all(levels.map((lod) => loadRig('motorcycle', lod)));
  const ready = new Set<VehicleLod>();
  let wanted: VehicleLod = 2;
  const model = carModel(5, 3, () => wanted, (lod) => ready.has(lod) ? rigs[lod] : undefined);
  const car = new CityCar();
  car.j = [1.8, -.45, 5, 3, 1];
  car.pj = [1.4, -.25, 5, 3, 1];
  model.root.traverse((o) => { o.userData.pickRoot = model.root; });
  const wheels = model.root.getObjectByName('wheels') as InstancedMesh;
  let mounted = model.root.children[0];
  let previousWheelPose: Matrix4 | undefined;
  for (const level of [2, 1, 0, 1, 2] as const) {
    wanted = level;
    model.update(car, .5, 0, .8);
    if (!ready.has(level)) assert.ok(mounted.parent === model.root, 'keep drawing the current level while loading');
    ready.add(level);
    model.update(car, .5, 0, .8);
    mounted = rigs[level].root;
    assert.equal(mounted.parent, model.root);
    assert.equal(wheels.parent, model.root);
    assert.equal(wheels.userData.pickRoot, model.root);
    const steering = mounted.getObjectByName('steering')!;
    near(steering.rotation.y, -.35);
    assert.equal(steering.getObjectByName('headlight')?.userData.pickRoot, model.root);
    near(lamp(mounted, 'headlight').emissiveIntensity, .8 * 2.2);
    near(lamp(mounted, 'tail').emissiveIntensity, 2.8);
    assert.equal(rigs[level].paint.color.getHex(), 0xb8342b);
    const wheelPose = new Matrix4();
    wheels.getMatrixAt(0, wheelPose);
    previousWheelPose?.elements.forEach((x, i) => near(x, wheelPose.elements[i]));
    previousWheelPose = wheelPose;
  }
  let disposed = false;
  wheels.addEventListener('dispose', () => { disposed = true; });
  model.dispose?.();
  assert.equal(disposed, true);
});

test('city vehicle LOD hysteresis and brake light state follow zoom and deceleration', () => {
  const { enter, leave } = CITY_TRAFFIC_LOD;
  assert.equal(chooseVehicleLod(enter - 1, 1, 'high', CITY_TRAFFIC_LOD), 2);
  assert.equal(chooseVehicleLod(leave - 1, 2, 'high', CITY_TRAFFIC_LOD), 2);
  assert.equal(chooseVehicleLod(leave, 2, 'high', CITY_TRAFFIC_LOD), 1);

  const car = new CityCar();
  const world = new World();
  car.j = [0, 0, 0, 0]; // Save before the brake lamp joint existed.
  car.speed = 8;
  car.drive = () => { car.speed = 6; return false; };
  car.update(world, .05);
  assert.equal(car.j[4], 1);
  car.update(world, .05);
  assert.equal(car.j[4], 0);
  car.drive = () => { car.speed = 0; car.wait = 'traffic'; return false; };
  car.update(world, .05);
  car.update(world, .05);
  assert.equal(car.j[4], 1);
});
