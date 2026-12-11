// Scene update cost on the CPU (Node, no WebGL): runs a scenario and calls the terrain, building and material-yard
// views once per simulation step, as the renderer does once per frame, timing each call (docs/RENDER.md, 階段 3).
// Only the JavaScript side is measured: the buffer uploads these calls ask for are reported as bytes, not as time.
//   node --experimental-strip-types --no-warnings tools/test/viewprof.ts <demo|late|green> [hours=1]
import * as THREE from 'three';
import { stubCanvasDocument } from './envprobe.ts';
import { STEPS_PER_HOUR } from './kit.ts';
import { greenfield, lateGame, newGame } from '../../src/sim/scenario.ts';
import { BuildingView } from '../../src/render/buildingView.ts';
import { StoreView } from '../../src/render/storeView.ts';
import { TerrainView } from '../../src/render/terrainView.ts';

const [scen = 'demo', hoursArg = '1'] = process.argv.slice(2);
const w = scen === 'late' ? lateGame() : scen === 'green' ? greenfield() : newGame();
stubCanvasDocument();
const terrain = new TerrainView(), stores = new StoreView(), buildings = w.buildings.map((b) => new BuildingView(b));

/** Bytes the renderer would send to the GPU for the attributes marked for update since the last call. */
const seen = new WeakMap<THREE.BufferAttribute, number>();
function uploads(root: THREE.Object3D): number {
  let bytes = 0;
  const one = (a: THREE.BufferAttribute | null | undefined) => {
    if (!a || seen.get(a) === a.version) return;
    seen.set(a, a.version);
    const per = (a.array as Float32Array).BYTES_PER_ELEMENT;
    bytes += a.updateRanges.length ? a.updateRanges.reduce((s, r) => s + r.count, 0) * per : a.array.byteLength;
    a.clearUpdateRanges();
  };
  root.traverse((o) => {
    const m = o as THREE.InstancedMesh;
    if (!m.isMesh) return;
    for (const k in m.geometry.attributes) one(m.geometry.attributes[k] as THREE.BufferAttribute);
    if (m.isInstancedMesh) { one(m.instanceMatrix); one(m.instanceColor); }
  });
  return bytes;
}

interface Row { ms: number; work: number; calls: number; worked: number; max: number; bytes: number }
const rows: Record<string, Row> = {};
const time = (name: string, root: THREE.Object3D | THREE.Object3D[], f: () => void) => {
  const r = rows[name] ?? (rows[name] = { ms: 0, work: 0, calls: 0, worked: 0, max: 0, bytes: 0 });
  const t0 = performance.now(); f(); const dt = performance.now() - t0;
  let b = 0; for (const o of [root].flat()) b += uploads(o);
  r.ms += dt; r.calls++; r.bytes += b; if (b > 0) { r.worked++; r.work += dt; } if (dt > r.max) r.max = dt;
};
const frame = () => {
  time('terrain', terrain.mesh, () => terrain.update(w, 0.05));
  time('buildings', buildings.map((v) => v.group), () => { for (const v of buildings) v.update(w, 99, 0, 14, 'high'); });
  time('stores', stores.group, () => stores.update(w, 0.05, 99));
};
frame();
for (const k in rows) rows[k] = { ms: 0, work: 0, calls: 0, worked: 0, max: 0, bytes: 0 }; // the first frame builds everything
const steps = Math.round(Number(hoursArg) * STEPS_PER_HOUR);
for (let s = 0; s < steps; s++) { w.step(); frame(); }

const secs = steps / 20;
console.log(`${scen}: ${hoursArg} game hours, ${steps} steps (${secs} sim seconds), one view update per step`);
// an update: a frame in which the view changed a buffer; ms/update is the time of those frames alone
console.log('view       ms/update  updates/s  ms/frame   max ms  upload KB/s');
for (const [k, r] of Object.entries(rows)) {
  console.log(`${k.padEnd(10)} ${(r.worked ? r.work / r.worked : 0).toFixed(3).padStart(9)} ${(r.worked / secs).toFixed(1).padStart(10)} ${(r.ms / r.calls).toFixed(4).padStart(9)} ${r.max.toFixed(2).padStart(8)} ${(r.bytes / 1024 / secs).toFixed(0).padStart(12)}`);
}
