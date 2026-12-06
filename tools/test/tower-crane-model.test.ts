import { strict as assert } from 'node:assert';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { Box3, InstancedMesh, Matrix4, Mesh, Object3D, ShaderMaterial, Vector3 } from 'three';
import { towerCraneModel } from '../../src/render/models/crane.ts';
import { TOWER_CONTACTS, TOWER_CRANE_LOD, TOWER_MAST, bindTowerCraneAsset } from '../../src/render/models/towerCraneAsset.ts';
import { chooseVehicleLod, type VehicleDetail, type VehicleLod } from '../../src/render/models/vehicleAsset.ts';
import { TowerCrane } from '../../src/sim/agents/cranes.ts';
import { ASM, ASM_ALL, CAGE, slewHeight } from '../../src/sim/craneGeometry.ts';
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
    const jibEnd = new Box3().setFromObject(rig.root.getObjectByName('jib_3')!).max.z;
    assert.ok(Math.abs(jibEnd - TOWER_CRANE.jib) < .05, 'the angled end of the last chord fits the span');
    assert.ok(rig.root.getObjectByName('jib_1') && rig.root.getObjectByName('jib_2'), 'jib split into 3 erection sections');
    assert.ok(rig.root.getObjectByName('ballast_1') && rig.root.getObjectByName('ballast_rest'), 'ballast split into first block and remainder');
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
    // a rigged load: material 1 x 2 units on the hook, slings on (progress 1, same load)
    crane.j = [yaw, radius, height, 1, 2, 0, 1, 1, 2];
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

test('tower crane mast shows the sections built so far and the top rides up the jacking cage with 3-tier LOD', async () => {
  const rigs = await Promise.all(levels.map(loadRig));
  let lod: VehicleDetail = 0;
  const model = towerCraneModel(() => lod, (level) => rigs[level]);
  const crane = new TowerCrane();
  model.root.position.set(crane.x, 0, crane.z);
  for (const [n, raise] of [[10, 0], [12, 1.1], [13, CAGE.raise], [18, 0]]) {
    crane.sections = n; crane.slewY = slewHeight(n) + raise; crane.cyl = Math.min(CAGE.stroke, raise);
    crane.syncJ(); crane.snapshot();
    model.update(crane, 1, 0, 0);
    const mast = model.root.getObjectByName('mast_segment') as InstancedMesh;
    assert.equal(mast.count, n);
    const matrix = new Matrix4();
    mast.getMatrixAt(n - 1, matrix);
    near(matrix.elements[13] + TOWER_MAST.section, slewHeight(n));
    near(rigs[0].slew.position.y, crane.slewY);
    // mast_segment in tower-crane.glb already includes the internal ladder; no duplicate mast_ladder mesh
    assert.equal(model.root.getObjectByName('mast_ladder'), undefined);
    // the cage rides with the top
    const cage = model.root.getObjectByName('jacking_cage')!;
    near(cage.getWorldPosition(new Vector3()).y, crane.slewY);
  }
  // cage geometry simplifies across LOD 0 -> 1 -> 2 and foundation ladder hides at LOD 2
  const triCount = (obj: Object3D) => {
    let n = 0;
    obj.traverseVisible((c) => { if (c instanceof Mesh) n += (c.geometry.index ? c.geometry.index.count : c.geometry.attributes.position.count) / 3; });
    return n;
  };
  const cage = model.root.getObjectByName('jacking_cage')!;
  const tris: number[] = [];
  for (const d of [0, 1, 2] as const) {
    lod = d;
    model.update(crane, 1, 0, 0);
    tris.push(triCount(cage));
  }
  assert.ok(tris[0] > tris[1] && tris[1] > tris[2], `cage triangles should decrease with LOD (${tris.join(' > ')})`);
  assert.equal(model.root.getObjectByName('foundation_ladder')!.visible, false, 'foundation ladder hidden at LOD2');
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

test('tower crane erection bits reveal each assembly part progressively across LODs', async () => {
  const rigs = await Promise.all(levels.map(loadRig));
  const model = towerCraneModel(() => 0, (level) => rigs[level]);
  const crane = new TowerCrane();
  crane.foundSt = 0; crane.foundP = 0; crane.sections = 0; crane.asm = 0; crane.slewY = crane.baseY;
  crane.syncJ(); crane.snapshot();
  model.update(crane, 1, 0, 0);
  const [hook, cables] = model.extra!;
  assert.equal(rigs[0].foundation!.visible, false, 'foundation hidden while still being built');
  assert.equal(rigs[0].mast.visible, false, 'mast hidden at 0 sections');
  assert.equal(rigs[0].slew.visible, false, 'slew hidden before erection');
  assert.equal(cables.getObjectByName('hoist_rope_0')!.visible, false, 'ropes hidden before hook installed');

  // progressive assembly sequence
  crane.foundSt = 5; crane.foundP = 1; crane.sections = 4; crane.slewY = slewHeight(4);
  crane.asm = ASM.base | ASM.cage | ASM.slew;
  crane.syncJ(); crane.snapshot();
  model.update(crane, 1, 0, 0);
  assert.equal(rigs[0].foundation!.visible, true);
  assert.equal(rigs[0].mast.visible, true);
  assert.equal(rigs[0].mast.count, 4);
  assert.equal(rigs[0].slew.visible, true);
  assert.equal(rigs[0].root.getObjectByName('slewing_platform')!.visible, true);
  assert.equal(rigs[0].root.getObjectByName('counter_jib')!.visible, false);
  assert.equal(rigs[0].root.getObjectByName('jib_1')!.visible, false);

  crane.asm |= ASM.cjib | ASM.ball1 | ASM.jib1;
  crane.syncJ(); crane.snapshot();
  model.update(crane, 1, 0, 0);
  assert.equal(rigs[0].root.getObjectByName('counter_jib')!.visible, true);
  assert.equal(rigs[0].root.getObjectByName('ballast_1')!.visible, true);
  assert.equal(rigs[0].root.getObjectByName('ballast_rest')!.visible, false);
  assert.equal(rigs[0].root.getObjectByName('jib_1')!.visible, true);
  assert.equal(rigs[0].root.getObjectByName('jib_2')!.visible, false);

  crane.asm = ASM_ALL;
  crane.syncJ(); crane.snapshot();
  model.update(crane, 1, 0, 0);
  assert.equal(rigs[0].root.getObjectByName('jib_3')!.visible, true);
  assert.equal(rigs[0].root.getObjectByName('ballast_rest')!.visible, true);
  assert.equal(hook.getObjectByName('hook')!.visible, true);
  assert.equal(cables.getObjectByName('hoist_rope_0')!.visible, true);
});
