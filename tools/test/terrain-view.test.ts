// Terrain mesh updates (docs/RENDER.md 階段 3, E6): after the ground changes, only the changed rows are rewritten and
// sent, and the mesh is what a mesh built afresh from the same ground is (heights, normals, colours).
//   node --experimental-strip-types --no-warnings --test tools/test/terrain-view.test.ts
import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import type * as THREE from 'three';
import { BufferGeometry } from 'three';
import { stubCanvasDocument } from './envprobe.ts';
import { TerrainView } from '../../src/render/terrainView.ts';
import { newGame } from '../../src/sim/scenario.ts';
import { TW, TH } from '../../src/sim/terrain.ts';

stubCanvasDocument();
const attr = (v: TerrainView, k: string) => v.geo.attributes[k] as THREE.BufferAttribute;

test('normals are what computeVertexNormals() gives for the same mesh, to the bit', () => {
  const w = newGame(), T = w.terrain, v = new TerrainView();
  // a flat patch with a step up along +x, a pit and a heap, and a change on the lot's edge
  for (let z = 16; z <= 24; z++) for (let x = 16; x <= 24; x++) T.h[z * TW + x] = x > 20 ? 1 : 0;
  T.markDirty(16, 16, 24, 24);
  for (let z = 40; z <= 46; z++) for (let x = 30; x <= 37; x++) T.h[z * TW + x] += Math.sin(x * 1.7) * Math.cos(z * 2.3) * 3.1;
  T.markDirty(30, 40, 37, 46);
  for (let z = 0; z <= 2; z++) for (let x = TW - 3; x < TW; x++) T.h[z * TW + x] -= 0.7 * (x + z);
  T.markDirty(TW - 3, 0, TW - 1, 2);
  v.update(w, 1);
  const n = attr(v, 'normal'), at = (x: number, z: number) => [n.getX(z * TW + x), n.getY(z * TW + x), n.getZ(z * TW + x)];
  assert.deepEqual(at(18, 20), [0, 1, 0]);
  assert.ok(at(20, 20)[0] < -0.3 && at(20, 20)[1] > 0.5, `at the foot of the step the normal leans away from it: ${at(20, 20)}`);
  const ref = new BufferGeometry();
  ref.setIndex(v.geo.index);
  ref.setAttribute('position', v.geo.attributes.position.clone());
  ref.computeVertexNormals();
  assert.deepEqual(n.array, ref.attributes.normal.array);
});

test('a dig rewrites and sends only the rows it changed, and leaves the mesh as one built afresh', () => {
  const w = newGame(), T = w.terrain, v = new TerrainView();
  v.update(w, 1);
  for (const k of ['position', 'normal', 'color', 'tw']) attr(v, k).clearUpdateRanges();
  // a pit 5 x 4 vertices, marked as the terrain's own operations mark what they change (one vertex round it)
  for (let z = 40; z <= 43; z++) for (let x = 30; x <= 34; x++) T.h[z * TW + x] -= 1.2;
  T.markDirty(29, 39, 35, 44);
  const rows = T.dz1 - T.dz0 + 3; // one vertex round the changed rectangle
  v.update(w, 1);
  for (const [k, size] of [['position', 3], ['normal', 3], ['color', 3], ['tw', 1]] as const) {
    const r = attr(v, k).updateRanges;
    assert.equal(r.length, 1, `${k}: one range`);
    assert.ok(r[0].count <= rows * TW * size && r[0].count < TW * TH * size / 10, `${k}: ${r[0].count / size} of ${TW * TH} vertices sent`);
  }
  const fresh = new TerrainView();
  fresh.update(w, 1);
  for (const k of ['position', 'normal', 'color', 'tw']) assert.deepEqual(attr(v, k).array, attr(fresh, k).array, k);
});
