import { strict as assert } from 'node:assert';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { Matrix4, Mesh, MeshBasicMaterial, Vector3, type BufferAttribute } from 'three';
import { modelGltfLoader } from './model-gltf.ts';
import { newGame } from './kit.ts';
import { bindExcavatorAsset } from '../../src/render/models/excavatorAsset.ts';
import { BUCKET, BUCKET_MOUTH, BUCKET_SOIL, BucketSoil, MOUTH_NORMAL, bucketSection, bucketYZ, mouthDepth } from '../../src/render/models/excavatorBucket.ts';
import { EXCAVATOR, excavatorLevelCurl } from '../../src/sim/earthmoverGeometry.ts';
import type { Excavator } from '../../src/sim/agents/earthmovers.ts';

/** Bucket-frame (y, z) back to the bowl's (f, u) frame. */
const [oy, oz] = bucketYZ(0, 0), [fy, fz] = bucketYZ(1, 0), [uy, uz] = bucketYZ(0, 1);
const bowlFU = (y: number, z: number): [number, number] =>
  [(y - oy) * (fy - oy) + (z - oz) * (fz - oz), (y - oy) * (uy - oy) + (z - oz) * (uz - oz)];

/** On the inner side of every wrap plate segment of the convex bowl section (the mouth side is checked separately). */
function insideWrap(section: [number, number][], p: [number, number], tol = 1e-4) {
  const ref = bowlFU(...bucketYZ(-0.45, 0.5));
  for (let i = 0; i + 1 < section.length; i++) {
    const a = section[i], b = section[i + 1];
    const side = (q: [number, number]) => (b[0] - a[0]) * (q[1] - a[1]) - (b[1] - a[1]) * (q[0] - a[0]);
    if (side(p) * Math.sign(side(ref)) < -tol) return false;
  }
  return true;
}

test('excavator GLB bucket follows the shared bowl section and keeps the teeth on the simulated tooth point', async () => {
  const loader = modelGltfLoader();
  for (const file of ['excavator', 'excavator-lod1']) {
    const bytes = await readFile(new URL(`../../public/models/${file}.glb`, import.meta.url));
    const asset = bindExcavatorAsset((await loader.parseAsync(Uint8Array.from(bytes).buffer, '')).scene);
    asset.pose(0, 0, 0, 0, EXCAVATOR.bucketZero);   // bucket frame = stick frame
    asset.root.updateMatrixWorld(true);
    const toBucket = new Matrix4().copy(asset.bucket.matrixWorld).invert();
    const shell = asset.bucket.children.find((o): o is Mesh => o instanceof Mesh && o.name.startsWith('Open_bucket'));
    assert.ok(shell, `${file} has the bucket shell`);
    const pos = shell.geometry.attributes.position as BufferAttribute, v = new Vector3();
    const points: Vector3[] = [];
    for (let i = 0; i < pos.count; i++) points.push(v.fromBufferAttribute(pos, i).applyMatrix4(shell.matrixWorld).applyMatrix4(toBucket).clone());
    for (const [d, w] of [[0, BUCKET.inner], [BUCKET.shell, BUCKET.outer]] as const) {
      for (const [f, u] of bucketSection(d)) {
        const [y, z] = bucketYZ(f, u);
        for (const s of [-1, 1]) {
          const want = new Vector3(s * w, y, z);
          assert.ok(points.some((p) => p.distanceTo(want) < 1e-3), `${file}: section point ${want.toArray()} is on the shell`);
        }
      }
    }
    // tooth tips: the farthest points along the floor, spanning the simulated tooth point
    const fu = points.map((p) => ({ x: p.x, fu: bowlFU(p.y, p.z) }));
    const reach = Math.max(...fu.map((p) => p.fu[0]));
    assert.ok(Math.abs(reach - BUCKET.tooth) < 1e-3, `${file}: teeth reach ${reach}`);
    for (let k = 0; k < 5; k++) {
      const x = (k - 2) * EXCAVATOR.toothSpacing;
      const tip = fu.filter((p) => p.fu[0] > BUCKET.tooth - 1e-3 && Math.abs(p.x - x) < 0.05);
      assert.ok(tip.length >= 4, `${file}: tooth ${k} has a tip`);
      assert.ok(Math.min(...tip.map((p) => p.fu[1])) <= 0 && Math.max(...tip.map((p) => p.fu[1])) >= 0,
        `${file}: tooth ${k} tip spans the simulated tooth point`);
    }
    const mouth = asset.mouth.getWorldPosition(new Vector3()).applyMatrix4(toBucket);
    assert.ok(mouth.distanceTo(new Vector3(...BUCKET_MOUTH)) < 1e-4, `${file}: mouth pivot ${mouth.toArray()}`);
  }
});

test('bucket soil stays inside the bowl and rises from the back of the bowl to a heap above the mouth', () => {
  const soil = new BucketSoil(new MeshBasicMaterial());
  const outer = bucketSection(BUCKET.shell);
  const chord = bucketSection(0), C = chord[0], F = chord[chord.length - 1];
  const chordLen = Math.hypot(F[0] - C[0], F[1] - C[1]);
  soil.update(0.01);
  assert.equal(soil.mesh.visible, false, 'an empty bucket shows no soil');
  let previous = -Infinity;
  for (const fill of [0.04, 0.1, 0.25, 0.4, 0.55, 0.7, 0.8, 0.9, 1]) {
    soil.update(fill);
    assert.ok(soil.mesh.visible);
    const geo = soil.mesh.geometry, pos = geo.attributes.position as BufferAttribute, nrm = geo.attributes.normal as BufferAttribute;
    let top = -Infinity, facing = 0;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i), p = bowlFU(pos.getY(i), pos.getZ(i)), s = mouthDepth(p);
      top = Math.max(top, s);
      facing += nrm.getY(i) * MOUTH_NORMAL[0] + nrm.getZ(i) * MOUTH_NORMAL[1];
      assert.ok(Math.abs(x) <= BUCKET_SOIL.width + 1e-6 && Math.abs(x) < BUCKET.outer - 0.02, `fill ${fill}: soil within the cheeks (x ${x})`);
      if (s < 0) assert.ok(insideWrap(outer, p), `fill ${fill}: soil ${p} inside the bowl wall`);
      else {
        // above the mouth: the heap stands on the mouth opening and never overhangs the cutting edge or top plate
        const along = ((p[0] - C[0]) * (F[0] - C[0]) + (p[1] - C[1]) * (F[1] - C[1])) / chordLen;
        assert.ok(along > -0.03 && along < chordLen + 0.03, `fill ${fill}: heap over the mouth (${along})`);
        assert.ok(s <= BUCKET_SOIL.heap + 0.05);
      }
    }
    assert.ok(facing / pos.count > 0.5, `fill ${fill}: the soil surface faces out of the mouth`);
    assert.ok(top > previous, `fill ${fill}: soil rises with the fill`);
    previous = top;
    if (fill <= BUCKET_SOIL.struck - 0.05) assert.ok(top < 0, `fill ${fill}: below the mouth`);
    if (fill === 1) assert.ok(top > 0.2, `a full bucket heaps above the mouth (${top})`);
  }
});

test('excavator scoops toward the machine, carries its load mouth-up and dumps it mouth-down', () => {
  assert.ok(Math.abs(Math.atan2(MOUTH_NORMAL[0], MOUTH_NORMAL[1]) - EXCAVATOR.mouth) < 1e-3, 'sim mouth angle matches the bowl');
  const elevation = (boom: number, arm: number, curl: number) => boom + arm - (curl - EXCAVATOR.bucketZero) + EXCAVATOR.mouth;
  for (const [boom, arm] of [[0.9, -1.8], [0.2, -2.6], [1.1, -1.2]]) {
    const e = elevation(boom, arm, excavatorLevelCurl(boom, arm));
    assert.ok(Math.abs(Math.sin(e) - 1) < 1e-9, 'level curl turns the mouth straight up');
  }
  const w = newGame(20261130);
  const ex = w.list.find((e) => e.kind === 'excavator') as Excavator;
  const carry: number[] = [], scoop: number[] = [], emptied: number[] = [];
  let fill = 0;
  for (let i = 0; i < 20 * 60 * 6; i++) {
    w.step();
    if (!ex.active) continue;
    const up = Math.sin(elevation(ex.j[3], ex.j[4], ex.j[5]));
    if ((ex.phase === 'lift' || ex.phase === 'toDump') && ex.fill > 0.3) carry.push(up);
    if (ex.phase === 'drag' && ex.fill > 0.3) scoop.push(up);
    if (fill > 0 && ex.fill === 0 && ex.phase === 'select') emptied.push(up);
    fill = ex.fill;
  }
  assert.ok(carry.length > 500 && emptied.length >= 5, `cycles observed (${carry.length} carry steps, ${emptied.length} dumps)`);
  assert.ok(carry.every((u) => u > 0), 'a loaded bucket never tips its mouth below the horizon');
  assert.ok(carry.filter((u) => u > 0.5).length > carry.length * 0.9, 'a loaded bucket is carried mouth-up');
  assert.ok(scoop.filter((u) => u > 0).length > scoop.length * 0.9, 'the bucket fills with its mouth turned up toward the machine');
  assert.ok(emptied.every((u) => u < -0.5), 'the bucket empties mouth-down');
});
