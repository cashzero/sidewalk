import { strict as assert } from 'node:assert';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { Box3, Mesh, Quaternion, Vector3 } from 'three';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { bindConcretePumpAsset, pumpHoseExtend } from '../../src/render/models/concretePumpAsset.ts';
import { PumpTruck, PUMP_L, PUMP_OUTLET_DROP, PUMP_FOLDED_REAR, PUMP_HIGH, PUMP_HIGH_LOW, solveBoom } from '../../src/sim/agents/trucks.ts';
import type { TowerCrane } from '../../src/sim/agents/cranes.ts';
import { ASM_ALL, slewHeight } from '../../src/sim/craneGeometry.ts';
import { SIM_DT } from '../../src/sim/config.ts';
import { buildStatic, greenfield, newGame } from '../../src/sim/scenario.ts';

const near = (actual: Vector3, expected: Vector3) => {
  assert.ok(actual.distanceTo(expected) < 0.0001, `${actual.toArray()} is not at ${expected.toArray()}`);
};

test('concrete pump GLB matches its simulated tip, folded chassis clearance and stabilizers', async () => {
  const file = await readFile(new URL('../../public/models/concrete-pump.glb', import.meta.url));
  const { scene } = await new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).parseAsync(Uint8Array.from(file).buffer, '');
  const asset = bindConcretePumpAsset(scene);
  const node = (name: string) => {
    const result = asset.root.getObjectByName(name);
    assert.ok(result, `Missing pump node ${name}`);
    return result;
  };
  const pos = (name: string) => node(name).getWorldPosition(new Vector3());
  const triangles = (mesh: Mesh) => (mesh.geometry.index?.count ?? mesh.geometry.attributes.position.count) / 3;
  let total = 8 * triangles(asset.wheel);
  asset.root.traverse((o) => { if (o instanceof Mesh) total += triangles(o); });
  assert.ok(total <= 10_000, `Pump triangle budget exceeded (${total})`);

  const pump = new PumpTruck();
  const solve = solveBoom(16, 0.55, new Float64Array(97).fill(-20), 3.5, [1.4, 0.12, 0, 0]);
  assert.ok(solve, 'clear operating pose is reachable');
  for (const angles of [pump.a, solve.a]) {
    pump.x = -2; pump.y = 0.3; pump.z = 3; pump.yaw = 0.65;
    pump.slew = angles === solve.a ? 1.15 : Math.PI;
    pump.a = angles;
    asset.root.position.set(pump.x, pump.y, pump.z);
    asset.root.rotation.y = pump.yaw;
    asset.pose(1, pump.slew, pump.a);
    near(asset.tip.getWorldPosition(new Vector3()), new Vector3().copy(pump.tip()));
    for (let i = 1; i <= PUMP_L.length; i++) {
      near(pos(`ram_rod_${i}`), pos(`ram_anchor_${i}`));
      assert.ok(node(`ram_piston_${i}`).scale.y > 0, 'piston stays exposed at both extremes');
    }
  }
  for (const section of [1, 2, 3, 4]) assert.equal(node(`boom_${section}`).position.z.toFixed(3), (PUMP_L[section - 2] ?? 0).toFixed(3));

  const pads = ['front_left', 'front_right', 'rear_left', 'rear_right'];
  asset.root.updateMatrixWorld(true);
  for (const side of pads) {
    const pad = new Box3().setFromObject(node(`Pad_${side}`));
    assert.ok(Math.abs(pad.min.y - pump.y) < 0.0001, 'deployed pad touches level ground');
  }
  const road = new PumpTruck();
  asset.root.position.set(0, 0, 0); asset.root.rotation.y = 0;
  asset.pose(0.6, road.slew, road.a);
  for (const side of pads) {
    const foot = pos(`foot_${side}`);
    assert.ok(Math.abs(foot.x) > 2.8 && foot.y > 0.8, 'diagonal beam extends before lowering its pad');
    assert.ok(side.startsWith('front') ? foot.z > 3 : foot.z < -4);
  }
  asset.pose(0, road.slew, road.a);
  const folded = new Box3().setFromObject(node('boom_4'), true);
  assert.ok(folded.min.y > 2.7, 'folded fourth section clears the carrier deck');
  asset.root.updateMatrixWorld(true);
  const envelope = new Box3().setFromObject(node('boom_1'), true);
  assert.ok(PUMP_FOLDED_REAR + envelope.min.z > 0.10, 'traffic envelope clears the aft folding joint');
  assert.ok(road.rearExtent() > road.halfL + 2.5, 'the overhang is part of the road clearance');
  assert.ok(!asset.root.getObjectByName('wheel_prototype'), 'vehicle supplies instanced wheels');
});

test('legacy stowed pump loads above the road and preserves deployed pump angles', () => {
  const world = newGame();
  const road = world.list.find((entity) => entity instanceof PumpTruck)!;
  const working = new PumpTruck();
  working.a = [0.8, -0.6, 0.7, -0.9]; working.slew = 1.9; working.out = 1;
  world.add(working);
  const saved = JSON.parse(world.serialize());
  saved.v = 1;
  const old = saved.ents.find(({ d }: { d: { id: number } }) => d.id === road.id).d;
  old.out = 0; old.slew = Math.PI; old.phase = '';
  old.a = [0.06, -2.95, 2.9, -2.85];
  old.j[2] = 0; old.j[3] = Math.PI;
  old.j.splice(4, 4, ...old.a);
  old.pj = [...old.j];
  world.load(JSON.stringify(saved), buildStatic);

  const restored = world.ent(road.id) as PumpTruck;
  assert.deepEqual(restored.a, new PumpTruck().a);
  assert.deepEqual(restored.j.slice(4, 8), restored.a);
  assert.deepEqual(restored.pj.slice(4, 8), restored.a);
  assert.deepEqual((world.ent(working.id) as PumpTruck).a, working.a);
});

test('pump boom unfolds and folds in stages without clipping the carrier or ground', async () => {
  const file = await readFile(new URL('../../public/models/concrete-pump.glb', import.meta.url));
  const { scene } = await new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).parseAsync(Uint8Array.from(file).buffer, '');
  const asset = bindConcretePumpAsset(scene);
  asset.root.position.set(0, 0, 0);
  asset.root.rotation.set(0, 0, 0);

  const fold = [...new PumpTruck().a];
  const deckBox = new Box3(new Vector3(-1.25, 0.0, -5.3), new Vector3(1.25, 2.05, 5.15));
  const cabBox = new Box3(new Vector3(-1.2, 1.1, 3.05), new Vector3(1.2, 3.12, 5.15));
  const restBox = new Box3(new Vector3(-0.76, 2.0, -3.65), new Vector3(0.76, 3.35, -3.39));
  const pedestalBox = new Box3(new Vector3(-0.55, 2.15, 1.44), new Vector3(0.55, 3.25, 2.36));

  const checkClearance = (pump: PumpTruck, label: string) => {
    asset.pose(pump.out, pump.slew, pump.a);
    asset.root.updateMatrixWorld(true);
    const lanes = [-0.57, -0.18, 0.23, 0.60];
    const halfX = [0.18, 0.16, 0.15, 0.14];
    const halfY = [0.22, 0.18, 0.15, 0.13];
    const sx = Math.sin(pump.slew), sz = Math.cos(pump.slew);
    let r = 0, h = 0, ang = 0;
    for (let k = 0; k < 4; k++) {
      const i = k + 1;
      const box = new Box3().setFromObject(asset.root.getObjectByName(`Section_${i}_and_delivery_pipe`)!, true);
      assert.ok(box.min.y > 2.5, `${label}: section ${i} dipped to y=${box.min.y.toFixed(2)} at a=[${pump.a.map((v) => v.toFixed(2))}]`);
      assert.ok(asset.root.getObjectByName(`ram_piston_${i}`)!.scale.y > 0.1, `${label}: piston ${i} collapsed`);
      ang += pump.a[k];
      const L = PUMP_L[k], c = Math.cos(ang), s = Math.sin(ang);
      for (let m = k === 0 ? 2 : 0; m <= 20; m++) {
        const pr = r + (c * L * m) / 20, ph = h + (s * L * m) / 20;
        const p = new Vector3(sx * pr + sz * lanes[k], 3.5 + ph, 1.9 + sz * pr - sx * lanes[k]);
        const sb = new Box3(
          new Vector3(p.x - halfX[k], p.y - halfY[k], p.z - 0.15),
          new Vector3(p.x + halfX[k], p.y + halfY[k], p.z + 0.15),
        );
        assert.ok(!sb.intersectsBox(deckBox), `${label}: section ${i} clipped deck at a=[${pump.a.map((v) => v.toFixed(2))}]`);
        assert.ok(!sb.intersectsBox(cabBox), `${label}: section ${i} clipped cab at a=[${pump.a.map((v) => v.toFixed(2))}]`);
        assert.ok(!sb.intersectsBox(pedestalBox), `${label}: section ${i} clipped pedestal`);
        if (pump.a[0] > 0.12) {
          assert.ok(!sb.intersectsBox(restBox), `${label}: section ${i} clipped boom rest at a=[${pump.a.map((v) => v.toFixed(2))}]`);
        }
      }
      r += c * L; h += s * L;
    }
    // Check delivery hose along its stowed->hanging blend
    const extendHose = pumpHoseExtend(pump.slew, pump.a);
    const tipPos = asset.tip.getWorldPosition(new Vector3());
    const tipQuat = asset.tip.getWorldQuaternion(new Quaternion());
    const down = new Vector3(0, -1, 0);
    const stowed = new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), Math.PI / 2);
    const localDown = down.clone().applyQuaternion(tipQuat.clone().invert());
    const hanging = new Quaternion().setFromUnitVectors(down, localDown);
    const hoseDir = down.clone().applyQuaternion(stowed.clone().slerp(hanging, extendHose)).applyQuaternion(tipQuat);
    const hoseLen = PUMP_OUTLET_DROP - 0.28;
    for (let s = 1; s <= 8; s++) {
      const p = tipPos.clone().addScaledVector(hoseDir, (hoseLen * s) / 8);
      const hb = new Box3(p.clone().addScalar(-0.08), p.clone().addScalar(0.08));
      assert.ok(p.y > 0.5, `${label}: hose dipped to y=${p.y.toFixed(2)}`);
      assert.ok(!hb.intersectsBox(deckBox), `${label}: hose clipped deck`);
      assert.ok(!hb.intersectsBox(pedestalBox), `${label}: hose clipped pedestal`);
    }
  };

  // Run an actual pour unfold -> fold cycle on an open lot (both lateral and rear targets), under the greenfield
  // crane's low jib (the boom keeps section 4 tucked: HIGH_LOW) and with the crane jacked up out of the way (HIGH)
  const cases = [
    ['low jib lateral', { dx: 0, dz: 16 }, 10, PUMP_HIGH_LOW], ['low jib rear', { dx: -16, dz: 0 }, 10, PUMP_HIGH_LOW],
    ['open sky lateral', { dx: 0, dz: 16 }, 20, PUMP_HIGH], ['open sky rear', { dx: -16, dz: 0 }, 20, PUMP_HIGH],
  ] as const;
  for (const [name, offset, sections, high] of cases) {
    const w = greenfield();
    const tc = w.list.find((e) => e.kind === 'towerCrane') as TowerCrane;
    tc.sections = sections; tc.slewY = slewHeight(sections, tc.baseY); tc.asm = ASM_ALL;
    const pump = w.list.find((e) => e instanceof PumpTruck)!;
    // Place pump in open yard, facing +X (yaw = pi/2), so rear is -X and lateral is +Z
    pump.x = -24; pump.z = -14; pump.y = 0; pump.yaw = Math.PI / 2; pump.out = 1;
    pump.slew = Math.PI; pump.a = [...fold];
    const target = { x: pump.x + offset.dx, y: 4, z: pump.z + offset.dz };
    const job = {
      id: 999, wp: 0, b: 'A', station: 'pumpA', mixStation: 'mixA', elems: [], cur: 0,
      need: 10, ordered: 0, poured: 0, pump: pump.id, pumpReady: false, mixers: [],
      crewTasks: [], state: 'active' as 'active' | 'done', lastDispatch: 0, waitReason: '', lvl: 0,
    };
    w.logistics.jobs[job.id] = job;
    w.logistics.pourTarget = () => target;
    const task = w.tasks.add(w, { type: 'pour', prio: 9, kinds: ['pump'], x: pump.x, z: pump.z, zone: 'A', b: 'A', label: 'test pour', d: { job: job.id } });
    pump.taskId = task.id; task.agent = pump.id;
    pump.phase = 'outriggers'; pump.out = 0.99;

    // Unfold
    let unfolded = false;
    let reachedHigh = false;
    for (let step = 0; step < 2500; step++) {
      pump.update(w, SIM_DT);
      if (pump.phase === 'unfold') {
        checkClearance(pump, `${name} unfold step ${step}`);
        if (high.every((v, k) => Math.abs(pump.a[k] - v) < 0.03)) reachedHigh = true;
        // Staged order checks while unfolding from FOLD to HIGH before slewing / lowering
        if (!reachedHigh) {
          assert.ok(Math.abs(Math.atan2(Math.sin(pump.slew - Math.PI), Math.cos(pump.slew - Math.PI))) < 0.02, `${name}: turret slewed before boom finished unfolding`);
          if (Math.abs(pump.a[0] - high[0]) > 0.04) {
            assert.ok(Math.abs(pump.a[1] - fold[1]) < 0.02, `${name}: section 2 moved before section 1 stood up`);
          } else if (Math.abs(pump.a[1] - high[1]) > 0.04) {
            assert.ok(Math.abs(pump.a[2] - fold[2]) < 0.02, `${name}: section 3 moved before section 2 unfolded`);
          } else if (Math.abs(pump.a[2] - high[2]) > 0.04) {
            assert.ok(Math.abs(pump.a[3] - fold[3]) < 0.02, `${name}: section 4 moved before section 3 unfolded`);
          }
        }
      }
      if (pump.phase === 'serve') { unfolded = true; break; }
    }
    assert.ok(reachedHigh, `${name}: pump reached HIGH pose during unfold`);
    assert.ok(unfolded, `${name}: pump completed unfold`);

    // Fold back
    job.state = 'done';
    let folded = false;
    let reachedHighFold = false;
    for (let step = 0; step < 2500; step++) {
      pump.update(w, SIM_DT);
      if (pump.phase === 'fold') {
        checkClearance(pump, `${name} fold step ${step}`);
        const aligned = Math.abs(Math.atan2(Math.sin(pump.slew - Math.PI), Math.cos(pump.slew - Math.PI))) < 0.02;
        if (aligned && high.every((v, k) => Math.abs(pump.a[k] - v) < 0.03)) reachedHighFold = true;
        if (aligned && reachedHighFold) {
          if (Math.abs(pump.a[3] - fold[3]) > 0.04) {
            assert.ok(Math.abs(pump.a[2] - high[2]) < 0.04, `${name}: section 3 folded before section 4`);
          } else if (Math.abs(pump.a[2] - fold[2]) > 0.04) {
            assert.ok(Math.abs(pump.a[1] - high[1]) < 0.04, `${name}: section 2 folded before section 3`);
          }
          if ([1, 2, 3].some((k) => Math.abs(pump.a[k] - fold[k]) > 0.04)) {
            assert.ok(pump.a[0] >= high[0] - 0.04, `${name}: section 1 lowered before outer sections folded`);
          }
        }
      }
      if (pump.phase === 'stow') { folded = true; break; }
    }
    assert.ok(reachedHighFold, `${name}: pump reached aligned HIGH pose during fold`);
    assert.ok(folded, `${name}: pump completed fold`);
  }

  // Mid-unfold off-hire (packUp while stage 2 is halfway open) must reverse cleanly without clipping
  const w = greenfield();
  const pump = w.list.find((e) => e instanceof PumpTruck)!;
  pump.x = -24; pump.z = -14; pump.y = 0; pump.yaw = Math.PI / 2; pump.out = 1;
  pump.slew = Math.PI; pump.a = [1.4, -1.6, fold[2], fold[3]];
  let packed = false;
  for (let step = 0; step < 1500; step++) {
    packed = pump.packUp(w, SIM_DT);
    checkClearance(pump, `mid-unfold packUp step ${step}`);
    if (packed) break;
  }
  assert.ok(packed, 'mid-unfold packUp completed');
});
