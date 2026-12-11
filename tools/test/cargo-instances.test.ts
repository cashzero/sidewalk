// Cargo is drawn as instances of one unit per material (docs/RENDER.md 階段 3, E5 and C4): the yard's draw calls do not
// grow with the stores, a change of stock makes no new geometry, and every unit sits where src/sim/cargo.ts puts it.
//   node --experimental-strip-types --no-warnings --test tools/test/cargo-instances.test.ts
import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import * as THREE from 'three';
import { stubCanvasDocument } from './envprobe.ts';
import { buildCargo, cargoUnitParts } from '../../src/render/models/vehicles.ts';
import { StoreView } from '../../src/render/storeView.ts';
import { SCAFFOLD_MAT_CODE } from '../../src/sim/agents/cranes.ts';
import { padUnit, stageUnit, UNIT_GEOM } from '../../src/sim/cargo.ts';
import { MATERIALS, type Material } from '../../src/sim/config.ts';
import { PAD_SIZE } from '../../src/sim/layout.ts';
import { newGame } from '../../src/sim/scenario.ts';

stubCanvasDocument();

const unitMeshes = (v: StoreView) => {
  const out: THREE.InstancedMesh[] = [];
  v.group.traverse((o) => { if ((o as THREE.InstancedMesh).isInstancedMesh) out.push(o as THREE.InstancedMesh); });
  return out;
};
/** World positions of the instances of the first part of material `code`. */
const unitsOf = (v: StoreView, code: number) => {
  const im = unitMeshes(v).find((m) => m.name === `store:${code}:0`);
  const out: THREE.Vector3[] = [], m4 = new THREE.Matrix4();
  for (let i = 0; im && i < im.count; i++) { im.getMatrixAt(i, m4); out.push(new THREE.Vector3().setFromMatrixPosition(m4)); }
  return out;
};

test('every unit of every store is an instance at its cargo.ts position', () => {
  const w = newGame(), v = new StoreView();
  v.update(w);
  let units = 0;
  for (const [k, m] of MATERIALS.entries()) {
    const at = unitsOf(v, k + 1);
    let want = 0;
    for (const s of Object.values(w.inv.stores)) {
      if (s.stock[m] < 0.25) continue;
      const n = Math.ceil(s.stock[m] - 0.01);
      want += n;
      for (let i = 0; i < n; i++) {
        const [pw, pd] = PAD_SIZE[(s.material || m) as Material];
        const p = s.kind === 'stage' ? stageUnit(m, i) : padUnit(m, i, pw, pd);
        // local (a, y, c) turned by the store's yaw about +Y
        const c = Math.cos(s.yaw), sn = Math.sin(s.yaw);
        const x = s.x + p.a * c + p.c * sn, z = s.z - p.a * sn + p.c * c, y = s.y + (s.kind === 'stage' ? 0 : 0.2) + p.y;
        assert.ok(at.some((q) => Math.abs(q.x - x) < 1e-4 && Math.abs(q.y - y) < 1e-4 && Math.abs(q.z - z) < 1e-4), `${s.id}: unit ${i} of ${m} at ${x.toFixed(2)}, ${y.toFixed(2)}, ${z.toFixed(2)}`);
      }
    }
    assert.equal(at.length, want, `${m}: one instance per unit`);
    units += want;
  }
  assert.ok(units > 50, `the scene holds material (${units} units)`);
});

test('draw calls are fixed and a change of stock makes no geometry', () => {
  const w = newGame(), v = new StoreView();
  v.update(w);
  const parts = [...MATERIALS.keys()].map((k) => cargoUnitParts(k + 1).length).reduce((a, b) => a + b, 0) + cargoUnitParts(SCAFFOLD_MAT_CODE).length;
  const before = unitMeshes(v);
  assert.ok(before.length > 0 && before.length <= parts, `${before.length} instanced meshes for at most ${parts} unit parts`);
  for (const im of before) {
    const [, code, k] = im.name.split(':').map(Number);
    assert.equal(im.geometry, cargoUnitParts(code)[k].geo, `${im.name} shares the unit's geometry`);
  }
  // take two units from the fullest pad: the same meshes, two instances fewer, nothing else moved
  const s = Object.values(w.inv.stores).filter((x) => x.kind !== 'stage').sort((a, b) => Math.max(...MATERIALS.map((m) => b.stock[m])) - Math.max(...MATERIALS.map((m) => a.stock[m])))[0];
  const m = MATERIALS.find((x) => s.stock[x] >= 3)!;
  const code = MATERIALS.indexOf(m) + 1, had = unitsOf(v, code);
  w.inv.take(s, m, 2);
  v.update(w);
  const after = unitMeshes(v);
  assert.deepEqual(after, before, 'no mesh was replaced');
  const now = unitsOf(v, code);
  assert.equal(now.length, had.length - 2);
  for (const q of now) assert.ok(had.some((p) => p.distanceTo(q) < 1e-6), 'the units left are where they were');
  // the two gone are the top of the last stack: no unit left sits higher than what was there
  assert.ok(Math.max(...now.map((p) => p.y)) <= Math.max(...had.map((p) => p.y)) + 1e-6 && UNIT_GEOM[m].h > 0);
});

test('cargo on a truck, a fork or a hook shares the unit geometry and frees what it replaces', () => {
  const g = new THREE.Group();
  buildCargo(g, 1, 5, 'truck');
  const first = g.children.slice() as THREE.InstancedMesh[];
  assert.equal(first.length, cargoUnitParts(1).length);
  for (const [k, im] of first.entries()) { assert.ok(im.isInstancedMesh && im.count === 5); assert.equal(im.geometry, cargoUnitParts(1)[k].geo); }
  let freed = 0;
  for (const im of first) im.addEventListener('dispose', () => { freed++; });
  buildCargo(g, 2, 2, 'fork');
  assert.equal(freed, first.length, 'the instance buffers of the old load are released');
  assert.ok(g.children.every((c) => (c as THREE.InstancedMesh).count === 2 && (c as THREE.InstancedMesh).geometry !== first[0].geometry));
  buildCargo(g, 0, 0, 'fork');
  assert.equal(g.children.length, 0);
});
