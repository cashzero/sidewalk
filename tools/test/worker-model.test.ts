import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { workerBodyGeometries, workerLod, workerScreenHeight } from '../../src/render/models/worker.ts';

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
