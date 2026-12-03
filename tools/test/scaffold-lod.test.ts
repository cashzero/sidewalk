// Scaffold frame levels of detail: the far model is much lighter, sits inside the near one (so swapping geometry
// needs no rebuild), and takes over before the rest of LOD2 starts leaving pieces out.
//   node --experimental-strip-types --no-warnings --test tools/test/scaffold-lod.test.ts
import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { Box3, type BufferGeometry } from 'three';
import { chooseFormLod, chooseScafFrameSlim, scafFrameGeo } from '../../src/render/buildingView.ts';

const tris = (g: BufferGeometry) => (g.index ? g.index.count : g.attributes.position.count) / 3;
const bounds = (g: BufferGeometry) => new Box3().setFromBufferAttribute(g.attributes.position as never);

test('scaffold frame triangles per bay: 264 / 144 / 36', () => {
  assert.deepEqual([0, 1, 2].map((lod) => tris(scafFrameGeo(lod as 0 | 1 | 2))), [264, 144, 36]);
});

test('the LOD2 frame stays inside the LOD1 frame', () => {
  const near = bounds(scafFrameGeo(1)).expandByScalar(1e-6), far = bounds(scafFrameGeo(2));
  assert.ok(near.containsBox(far), 'far frame within the bounds of the near frame');
  // the four standards still reach the full tier height and the full depth of the bay
  const n = bounds(scafFrameGeo(1)), f = far;
  assert.ok(Math.abs(f.min.y - n.min.y) < 1e-6 && Math.abs(f.max.y - n.max.y) < 1e-6, 'same height');
  assert.ok(f.max.x - f.min.x > 0.95 * (n.max.x - n.min.x) && f.max.z - f.min.z > 0.95 * (n.max.z - n.min.z), 'same footprint');
});

test('frames switch to the far model with hysteresis, before LOD2 leaves pieces out', () => {
  assert.equal(chooseScafFrameSlim(12.9, false, 'high'), true);
  assert.equal(chooseScafFrameSlim(13.1, false, 'high'), false);
  assert.equal(chooseScafFrameSlim(15.4, true, 'high'), true, 'stays far until 15.5 px/m');
  assert.equal(chooseScafFrameSlim(15.6, true, 'high'), false);
  assert.equal(chooseScafFrameSlim(17, false, 'medium'), true, 'medium and low switch 35% earlier');
  // default zoom (44 m half height) in a 900 px and a 1080 px high view: the frames are far, the pieces are all there
  for (const px of [900 / 88, 1080 / 88]) {
    assert.equal(chooseScafFrameSlim(px, false, 'high'), true);
    assert.equal(chooseFormLod(px, 1, 'high'), 1, 'guard rails, toe boards and braces are still drawn');
  }
});
