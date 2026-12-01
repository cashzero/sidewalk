import { strict as assert } from 'node:assert';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { Box3, InstancedMesh, Matrix4, Mesh, ShaderMaterial, Vector3 } from 'three';
import { towerCraneModel } from '../../src/render/models/crane.ts';
import { TOWER_CONTACTS, TOWER_CRANE_LOD, TOWER_MAST, bindTowerCraneAsset } from '../../src/render/models/towerCraneAsset.ts';
import { chooseVehicleLod, type VehicleDetail, type VehicleLod } from '../../src/render/models/vehicleAsset.ts';
import { TowerCrane } from '../../src/sim/agents/cranes.ts';
import { TOWER_CRANE } from '../../src/sim/layout.ts';
import { modelGltfLoader } from './model-gltf.ts';

const levels = [0, 1, 2] as const;
const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < .002, `${a} vs ${b}`);
const samePoint = (a: Vector3, b: Vector3) => assert.ok(a.distanceTo(b) < .002, `${a.toArray()} vs ${b.toArray()}`);

async function loadRig(level: VehicleLod) {
  const name = level ? `tower-crane-lod${level}` : 'tower-crane';
  const bytes = await readFile(new URL(`../../public/models/${name}.glb`, import.meta.url));
  return bindTowerCraneAsset((await modelGltfLoader().parseAsync(Uint8Array.from(bytes).buffer, '')).scene);
}

test('tower crane LODs share working dimensions and meet the budget with all mast sections', async () => {
  const rigs = await Promise.all(levels.map(loadRig));
  for (const [level, rig] of rigs.entries()) {
    let triangles = 0;
    rig.root.traverse((o) => {
      if (o instanceof Mesh) triangles += (o.geometry.index?.count ?? o.geometry.attributes.position.count) / 3 *
        (o instanceof InstancedMesh ? o.count : 1);
    });
    assert.ok(triangles <= [15_000, 4_000, 1_500][level], `LOD${level} has ${triangles} triangles`);
    const mast = rig.root.getObjectByName('mast_segment');
    assert.ok(mast instanceof InstancedMesh);
    const count = 20;
    assert.equal(mast.count, count);
    const matrix = new Matrix4();
    mast.getMatrixAt(count - 1, matrix);
    near(matrix.elements[13] + TOWER_MAST.section, rig.slew.position.y);
    const jibEnd = new Box3().setFromObject(rig.root.getObjectByName('jib')!).max.z;
    assert.ok(Math.abs(jibEnd - TOWER_CRANE.jib) < .05, 'the angled end of the last chord fits the span');
    const counterEnd = new Box3().setFromObject(rig.root.getObjectByName('counter_jib')!).min.z;
    assert.ok(Math.abs(counterEnd + TOWER_CRANE.counterJib) < .13);
    near(rig.trolley.position.y, TOWER_CONTACTS.rail);
    for (const [i, sign] of [-1, 1].entries()) {
      samePoint(rig.trolleyRopes[i].position, new Vector3(sign * TOWER_CONTACTS.ropeX, TOWER_CONTACTS.trolleyRopeY, 0));
      samePoint(rig.hookRopes[i].position, new Vector3(sign * TOWER_CONTACTS.ropeX, TOWER_CONTACTS.hookRopeY, 0));
    }
    samePoint(rig.eye.position, new Vector3(0, TOWER_CONTACTS.eyeY, 0));
    assert.equal(Boolean(rig.root.getObjectByName('cab_glazing')), level < 2);
  }
});

test('tower crane keeps the hook, cargo and both cable ends in place while switching rigs', async () => {
  const rigs = await Promise.all(levels.map(loadRig));
  const ready = new Set<VehicleLod>();
  let wanted: VehicleDetail = false;
  const model = towerCraneModel(() => wanted, (level) => ready.has(level) ? rigs[level] : undefined);
  const crane = new TowerCrane();
  model.root.position.set(crane.x, 0, crane.z);
  const [hook, cables] = model.extra!;
  const cargo = hook.getObjectByName('suspended_cargo')!;
  for (const [yaw, radius, height] of [[-.65, 4, 7], [1.2, 26.2, 29], [-2.6, 54, 52]]) {
    crane.slew = yaw; crane.trolley = radius; crane.hookY = height;
    crane.j = [yaw, radius, height, 1, 2];
    crane.snapshot();
    const world = crane.hookWorld();
    const expected = new Vector3(world.x, world.y, world.z);
    for (const level of [false, 2, 1, 0, 1, 2] as const) {
      wanted = level;
      const previousRoot = model.root.children[0];
      model.update(crane, 1, 0, 0);
      if (level !== false) {
        if (!ready.has(level)) assert.equal(model.root.children[0], previousRoot);
        ready.add(level);
        model.update(crane, 1, 0, 0);
        assert.equal(model.root.children[0], rigs[level].root);
      }
      samePoint(model.hook!()!, expected);
      assert.equal(hook.getObjectByName('suspended_cargo'), cargo);
      assert.ok(cargo.children.length > 0);
      assert.equal(cables.getObjectByName('cargo_slings')!.visible, true);
      const trolley = model.root.getObjectByName('trolley')!;
      const block = hook.getObjectByName('hook')!;
      assert.equal(block.children[0].userData.pickRoot, model.root);
      assert.equal(cargo.children[0].userData.pickRoot, model.root);
      for (const [i, side] of ['left', 'right'].entries()) {
        const rope = cables.getObjectByName(`hoist_rope_${i}`) as Mesh;
        const { uA, uB } = (rope.material as ShaderMaterial).uniforms;
        samePoint(uA.value, trolley.getObjectByName(`trolley_rope_${side}`)!.getWorldPosition(new Vector3()));
        samePoint(uB.value, block.getObjectByName(`hook_rope_${side}`)!.getWorldPosition(new Vector3()));
      }
    }
  }
});

test('tower crane far detail uses hysteresis without changing LOD for existing two-level vehicles', () => {
  const { far } = TOWER_CRANE_LOD;
  assert.equal(chooseVehicleLod(31, 1, 'high', far), 2);
  assert.equal(chooseVehicleLod(36, 1, 'high', far), 1);
  assert.equal(chooseVehicleLod(36, 2, 'high', far), 2);
  assert.equal(chooseVehicleLod(44, 2, 'high', far), 1);
  assert.equal(chooseVehicleLod(125, 2, 'high', far), 0);
  assert.equal(chooseVehicleLod(41, 1, 'low', far), 2);
  assert.equal(chooseVehicleLod(31, 1, 'high'), 1);
});
