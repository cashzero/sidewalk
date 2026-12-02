import { strict as assert } from 'node:assert';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { Box3, Mesh, Vector3, type Object3D } from 'three';
import { workerBodyGeometries, workerLod, workerScreenHeight } from '../../src/render/models/worker.ts';
import { gateGuard, mountVehicleCrew } from '../../src/render/models/workerCrew.ts';
import { modelGltfLoader } from './model-gltf.ts';

test('projected standing height keeps overview workers in LOD2 and close workers in LOD0', () => {
  const elevation = 35 * Math.PI / 180;
  const px = (viewportHeight: number, zoom: number) => workerScreenHeight(viewportHeight / (2 * zoom), elevation);
  assert.ok(px(1080, 44) > 20 && px(1080, 44) < 25);
  assert.equal(workerLod(px(1080, 44), 1, 'high'), 2);
  assert.equal(workerLod(px(1080, 24), 2, 'high'), 1);
  assert.equal(workerLod(px(800, 8), 1, 'high'), 0);
  const overhead = workerScreenHeight(800 / 16, 1.35);
  assert.ok(overhead > 36 && overhead < 64, 'near-vertical view retains the projected body depth');
  assert.equal(workerLod(overhead, 0, 'high'), 1);
});

test('worker LODs use pixel thresholds with hysteresis in all three quality settings', () => {
  for (const [quality, scale] of [['high', 1], ['medium', 1.1], ['low', 1.25]] as const) {
    assert.equal(workerLod(78 * scale, 2, quality), 0);
    assert.equal(workerLod(70 * scale, 0, quality), 0);
    assert.equal(workerLod(70 * scale, 1, quality), 1);
    assert.equal(workerLod(62 * scale, 0, quality), 1);
    assert.equal(workerLod(34 * scale, 1, quality), 1);
    assert.equal(workerLod(34 * scale, 2, quality), 2);
    assert.equal(workerLod(28 * scale, 0, quality), 2);
  }
});

test('worker body tiers have descending triangle budgets, level boot soles and rounded hips', () => {
  const { torso, pelvis, head, hat, ...limbs } = workerBodyGeometries();
  const totals: number[] = [];
  for (const lod of [0, 1, 2] as const) {
    const triangles = (g: typeof torso[0]) => (g.index?.count ?? g.attributes.position.count) / 3;
    let total = [torso, pelvis, head, hat].reduce((n, g) => n + triangles(g[lod]), 0);
    for (const g of Object.values(limbs)) total += 2 * triangles(g[lod]);
    totals.push(total);
    assert.ok(total <= [1000, 500, 200][lod], `LOD${lod} uses ${total} triangles`);

    const boot = limbs.boot[lod];
    boot.computeBoundingBox();
    assert.ok(Math.abs(boot.boundingBox!.min.y + .081) < 1e-6, `LOD${lod} changes sole height`);

    const hip = pelvis[lod].toNonIndexed().attributes.position;
    for (let i = 0; i < hip.count; i += 3) {
      const y = [hip.getY(i), hip.getY(i + 1), hip.getY(i + 2)];
      assert.ok(Math.max(...y) - Math.min(...y) > .001, `LOD${lod} has a flat hip lid`);
    }
  }
  assert.ok(totals[0] > totals[1] && totals[1] > totals[2]);
});

test('the gate guard shares the worker geometry and stands on level ground', () => {
  const { root, shoulder, elbow } = gateGuard();
  const body = workerBodyGeometries();
  assert.equal((root.getObjectByName('torso') as Mesh).geometry, body.torso[0]);
  assert.equal((root.getObjectByName('head') as Mesh).geometry, body.head[0]);
  assert.equal(shoulder.geometry, body.upperArm[0]);
  assert.equal(elbow.geometry, body.forearm[0]);
  assert.equal(elbow.parent, shoulder);
  assert.ok(Math.abs(new Box3().setFromObject(root, true).min.y) < 1e-6);
});

test('vehicle crew stay at their controls across GLB detail levels and fit the vehicle budgets', async () => {
  const heavy = [15_000, 4_000], truck = [10_000, 3_000], compact = [6_000, 2_000], city = [3_000, 1_650, 900];
  const models = [
    ['excavator', heavy, 'track_shoe', 84], ['bulldozer', heavy, 'track_shoe', 76],
    ['pile-rig', heavy, 'track_shoe', 86], ['loader', heavy, 'wheel', 4],
    ['tower-crane', [...heavy, 1_500], 'mast_segment', 20], ['mobile-crane', heavy, 'wheel', 8],
    ['concrete-pump', truck, 'wheel', 8], ['flatbed', truck, 'wheel', 6],
    ['dump-truck', truck, 'wheel', 10], ['mixer', [10_000, 2_850], 'wheel', 6],
    ['forklift', compact, 'wheel', 4], ['roller', compact, 'wheel', 2],
    ['city-taxi', city, 'wheel', 4], ['city-bus', city, 'wheel', 6], ['city-motorcycle', city, 'wheel', 2],
  ] as const;
  const loader = modelGltfLoader();
  const vertex = new Vector3();
  for (const [name, budgets, prototype, repeats] of models) {
    const seatPositions: number[][] = [];
    for (const lod of [0, 1, 2] as const) {
      const budget = budgets[lod];
      if (budget === undefined) continue;
      const file = `${name}${lod === 0 ? '' : `-lod${lod}`}`;
      const bytes = await readFile(new URL(`../../public/models/${file}.glb`, import.meta.url));
      const { scene } = await loader.parseAsync(Uint8Array.from(bytes).buffer, '');
      mountVehicleCrew(scene, lod);
      let faces = 0;
      const crew: Object3D[] = [];
      scene.traverse((part) => {
        if (!(part instanceof Mesh)) return;
        const pos = part.geometry.attributes.position;
        faces += (part.geometry.index?.count ?? pos.count) / 3 * (part.name === prototype ? repeats : 1);
        if (part.name !== 'vehicle-worker') return;
        const { grips } = JSON.parse(part.parent!.userData.workerSeat) as { grips: [number, number, number][] };
        for (const grip of grips) {
          const target = new Vector3(...grip);
          let distance = Infinity;
          for (let i = 0; i < pos.count; i++) {
            vertex.fromBufferAttribute(pos, i).multiply(part.scale).add(part.position);
            distance = Math.min(distance, vertex.distanceTo(target));
          }
          assert.ok(distance < .055, `${file} has a hand ${distance.toFixed(3)} m from its control`);
        }
        crew.push(part);
      });
      const opaqueCab = lod === 2 && name === 'tower-crane' || lod > 0 && (name === 'city-bus' || name === 'city-taxi');
      assert.equal(crew.length, opaqueCab ? 0 : name === 'mobile-crane' ? 2 : 1, file);
      const positions = crew.map((part) => part.getWorldPosition(new Vector3()).toArray());
      if (lod === 0) seatPositions.push(...positions);
      else if (!opaqueCab) assert.deepEqual(positions, seatPositions, file);
      assert.ok(faces <= budget, `${file} uses ${faces} triangles for a budget of ${budget}`);
    }
  }
});
