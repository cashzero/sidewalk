import * as THREE from 'three';
import { bedUnit, UNIT_GEOM } from '../../sim/cargo.ts';
import type { Material } from '../../sim/config.ts';
import { mat } from '../kit.ts';

// One band over each stack end: a ratchet (a base on the bed's edge and a handle that swings open) and the webbing in
// three straight runs (up the near side, over the top, down the far side). Whatever the number of bands, the webbing
// is one instanced mesh and the ratchets another: two draw calls a truck.
const RUNS = 3;
const BASE = { w: 0.097, h: 0.087, d: 0.113, x: 1.16, y: 0.024 };
const HANDLE = { w: 0.052, h: 0.18, d: 0.095, x: 1.178, y: 0.065, up: 0.063 };
let _strip: THREE.BufferGeometry | null = null, _block: THREE.BufferGeometry | null = null;
/** Bounds that hold any load's bands (bed frame), so they are not worked out again as the bands move. */
const BOUNDS = new THREE.Sphere(new THREE.Vector3(0, 1, 0), 8);

export function truckTieDowns() {
  const root = new THREE.Group();
  root.name = 'transport_tie_downs';
  const webbingMat = mat({ color: 0xd7a844, rough: 0.82 });
  const steel = mat({ color: 0x56534b, rough: 0.6, metal: 0.4 });
  _strip ??= new THREE.BoxGeometry(0.026, 1, 0.069);
  _block ??= new THREE.BoxGeometry(1, 1, 1);
  let webbing: THREE.InstancedMesh | null = null, ratchets: THREE.InstancedMesh | null = null, cap = 0;
  const bands: { x: number; y: number; z: number }[] = [];
  let posed = NaN;
  const up = new THREE.Vector3(0, 1, 0), axis = new THREE.Vector3();
  const path = Array.from({ length: RUNS + 1 }, () => new THREE.Vector3());
  const a = new THREE.Vector3(), pos = new THREE.Vector3(), scl = new THREE.Vector3(), q = new THREE.Quaternion();
  const m4 = new THREE.Matrix4(), rot = new THREE.Matrix4(), IDENT = new THREE.Quaternion();

  /** Room for `n` bands: the two instanced meshes are made again when a load needs more than the last one did. */
  const reserve = (n: number) => {
    if (n <= cap && webbing && ratchets) return;
    for (const im of [webbing, ratchets]) if (im) { root.remove(im); im.dispose(); }
    cap = n;
    webbing = new THREE.InstancedMesh(_strip!, webbingMat, cap * RUNS);
    webbing.name = 'tie_down_webbing';
    webbing.castShadow = true;
    webbing.raycast = () => {};
    ratchets = new THREE.InstancedMesh(_block!, steel, cap * 2); // base, handle, base, handle, ...
    ratchets.name = 'tie_down_ratchets';
    ratchets.castShadow = true; ratchets.receiveShadow = true;
    for (const im of [webbing, ratchets]) { im.instanceMatrix.setUsage(THREE.DynamicDrawUsage); im.boundingSphere = BOUNDS; im.count = 0; im.visible = false; }
    root.add(ratchets, webbing);
  };

  return {
    root,
    setCargo(m: Material | undefined, units: number) {
      bands.length = 0; posed = NaN;
      if (m) {
        const top = new Map<number, ReturnType<typeof bedUnit>>();
        for (let i = 0; i < units; i++) {
          const p = bedUnit(m, i);
          top.set(p.stack, p);
        }
        const u = UNIT_GEOM[m];
        for (const p of top.values()) for (const side of [-1, 1]) bands.push({ x: u.wid / 2 + 0.035, y: p.y + u.h + 0.031, z: p.a + side * u.len * 0.34 });
      }
      if (bands.length) reserve(bands.length);
      if (!webbing || !ratchets) return;
      // the bases stay where they are; the handles and the webbing are placed by pose()
      for (const [i, b] of bands.entries()) ratchets.setMatrixAt(i * 2, m4.compose(pos.set(BASE.x, BASE.y, b.z), IDENT, scl.set(BASE.w, BASE.h, BASE.d)));
      ratchets.count = bands.length * 2; ratchets.visible = bands.length > 0;
      webbing.count = 0; webbing.visible = false;
      this.pose(0);
    },
    /** 0: strapped down; towards 1 the ratchet handles swing open, the webbing slackens and is reeled in run by run. */
    pose(release: number) {
      if (!webbing || !ratchets || !bands.length || release === posed) return;
      posed = release;
      const ramp = THREE.MathUtils.smoothstep;
      const unlock = ramp(release, 0, 0.23);
      const retract = ramp(release, 0.26, 0.98) * RUNS;
      const slack = 0.16 * ramp(release, 0.13, 0.35) * (1 - ramp(release, 0.57, 1));
      const swing = -1.5 * unlock * (1 - ramp(release, 0.84, 1));
      let n = 0;
      for (const [i, { x, y, z }] of bands.entries()) {
        // the handle: a block standing on its pivot, swung about the pivot
        m4.makeTranslation(HANDLE.x, HANDLE.y, z).multiply(rot.makeRotationZ(swing)).multiply(rot.makeTranslation(0, HANDLE.up, 0)).multiply(rot.makeScale(HANDLE.w, HANDLE.h, HANDLE.d));
        ratchets.setMatrixAt(i * 2 + 1, m4);
        path[0].set(-1.17, 0.066 + 0.17 * unlock, z);
        path[1].set(-x, y + slack, z);
        path[2].set(x, y + slack * 0.65, z);
        path[3].set(1.174, 0.077, z);
        for (let k = 0; k < RUNS; k++) {
          const progress = THREE.MathUtils.clamp(retract - k, 0, 1);
          if (progress >= 0.99) continue; // this run is reeled in
          const b = path[k + 1];
          a.copy(path[k]).lerp(b, progress);
          axis.subVectors(b, a);
          pos.copy(a).lerp(b, 0.5);
          scl.set(1, axis.length() + 0.018, 1);
          q.setFromUnitVectors(up, axis.normalize());
          webbing.setMatrixAt(n++, m4.compose(pos, q, scl));
        }
      }
      webbing.count = n; webbing.visible = n > 0;
      webbing.instanceMatrix.needsUpdate = true; ratchets.instanceMatrix.needsUpdate = true;
    },
  };
}
