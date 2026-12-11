import * as THREE from 'three';
import type { World } from '../sim/world.ts';
import { MATERIALS, type Material } from '../sim/config.ts';
import { SCAFFOLD_MAT_CODE } from '../sim/agents/cranes.ts';
import { PAD_SIZE } from '../sim/layout.ts';
import { cargoUnitCount, cargoUnitMatrix, cargoUnitParts, type CargoWhere } from './models/vehicles.ts';
import { mat, flattenStatic } from './kit.ts';

/** Every unit of one material in the yard and on the floors: one instanced mesh per material of the unit. */
interface UnitBatch { ims: THREE.InstancedMesh[]; n: number; cap: number }

/**
 * Material stacks with real counts at their storage positions. Every unit (pallet, bundle, stillage) is an instance
 * of its material's unit geometry, placed by src/sim/cargo.ts: the draw calls do not grow with the number of stores,
 * and a change of stock rewrites instance matrices instead of merging geometry (docs/RENDER.md E5). The change shows
 * on the frame of the crane / forklift handoff.
 */
export class StoreView {
  group = new THREE.Group();
  private padMat = mat({ color: 0x8b7a62, rough: 0.95 });
  private keys = new Map<string, string>();
  private padsBuilt = new Set<string>();
  private padGroup = new THREE.Group();
  private stackGroup = new THREE.Group();
  private batches = new Map<number, UnitBatch>();
  constructor() { this.group.add(this.padGroup, this.stackGroup); }

  private batch(code: number): UnitBatch {
    let B = this.batches.get(code);
    if (!B) this.batches.set(code, (B = { ims: [], n: 0, cap: 0 }));
    return B;
  }
  /** Room for `need` units of a material (keeping the matrices written so far). */
  private reserve(code: number, B: UnitBatch, need: number) {
    let cap = Math.max(32, B.cap);
    while (cap < need) cap *= 2;
    const parts = cargoUnitParts(code), old = B.ims;
    B.ims = parts.map((part, k) => {
      const im = new THREE.InstancedMesh(part.geo, part.mat, cap);
      im.name = `store:${code}:${k}`;
      im.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      im.castShadow = part.cast; im.receiveShadow = true;
      if (old[k]) { (im.instanceMatrix.array as Float32Array).set(old[k].instanceMatrix.array as Float32Array); this.stackGroup.remove(old[k]); old[k].dispose(); }
      this.stackGroup.add(im);
      return im;
    });
    B.cap = cap;
  }

  private cut = 99;
  update(w: World, _dt = 0.016, cutLevel = 99) {
    let changed = cutLevel !== this.cut;
    this.cut = cutLevel;
    let newPads = false;
    let seen = 0;

    for (const id in w.inv.stores) {
      seen++;
      const s = w.inv.stores[id];
      if (s.kind !== 'stage' && !this.padsBuilt.has(id)) {
        this.padsBuilt.add(id); newPads = true;
        const [pw, pd] = PAD_SIZE[(s.material || 'mep') as Material];
        const g = new THREE.Group(); g.position.set(s.x, s.y, s.z); g.rotation.y = s.yaw;
        const pad = new THREE.Mesh(new THREE.BoxGeometry(pw, 0.08, pd), this.padMat); pad.position.y = 0.04; pad.receiveShadow = true; g.add(pad);
        for (const z of [-pd / 3, pd / 3]) { const d = new THREE.Mesh(new THREE.BoxGeometry(pw * 0.95, 0.12, 0.15), this.padMat); d.position.set(0, 0.14, z); d.castShadow = true; g.add(d); }
        this.padGroup.add(g);
      }
      const hidden = s.kind === 'stage' && s.level > this.cut;
      let key = hidden ? 'H' : `${s.x},${s.y.toFixed(2)},${s.z},${s.yaw}:`;
      if (!hidden) for (const m of MATERIALS) if (s.stock[m] >= 0.25) key += m + Math.ceil(s.stock[m] - 0.01) + ',';
      if (this.keys.get(id) !== key) { this.keys.set(id, key); changed = true; }
    }
    // a store that has gone: its key goes too
    if (this.keys.size - (this.keys.has('__scafBundles') ? 1 : 0) !== seen) {
      for (const id of this.keys.keys()) if (id !== '__scafBundles' && !(id in w.inv.stores)) this.keys.delete(id);
      changed = true;
    }
    if (newPads) flattenStatic(this.padGroup);

    let sbKey = '';
    for (const sb of w.logistics.scafBundles) if (this.bundleShown(sb)) sbKey += `${sb.id}:${sb.state}:${sb.x.toFixed(1)},${sb.y.toFixed(2)},${sb.z.toFixed(1)};`;
    if (this.keys.get('__scafBundles') !== sbKey) { this.keys.set('__scafBundles', sbKey); changed = true; }
    if (changed) this.place(w);
  }
  private bundleShown(sb: World['logistics']['scafBundles'][number]) {
    return sb.state !== 'lifting' && !(sb.state === 'wait' && sb.lv - 1 > this.cut);
  }

  /** Write every unit's matrix afresh, in the order of the stores: what a change of stock costs. */
  private place(w: World) {
    for (const B of this.batches.values()) B.n = 0;
    const put = (code: number, units: number, where: CargoWhere, pad: [number, number] | undefined) => {
      const n = cargoUnitCount(code, units);
      if (!n) return;
      const B = this.batch(code);
      if (B.n + n > B.cap) this.reserve(code, B, B.n + n);
      for (let i = 0; i < n; i++, B.n++) {
        _m.multiplyMatrices(_base, cargoUnitMatrix(code, i, where, pad, _unit));
        for (const im of B.ims) _m.toArray(im.instanceMatrix.array, B.n * 16);
      }
    };
    for (const id in w.inv.stores) {
      const s = w.inv.stores[id];
      if (s.kind === 'stage' && s.level > this.cut) continue;
      _base.compose(_p.set(s.x, s.y + (s.kind === 'stage' ? 0 : 0.2), s.z), _q.setFromAxisAngle(_y, s.yaw), _one);
      for (const m of MATERIALS) {
        if (s.stock[m] < 0.25) continue;
        const code = MATERIALS.indexOf(m) + 1, cnt = Math.ceil(s.stock[m] - 0.01);
        if (s.kind === 'stage') put(code, cnt, 'stack', undefined);
        else put(code, cnt, 'pad', PAD_SIZE[(s.material || m) as Material]);
      }
    }
    for (const sb of w.logistics.scafBundles) {
      if (!this.bundleShown(sb)) continue;
      _base.compose(_p.set(sb.x, sb.y, sb.z), _q.setFromAxisAngle(_y, sb.yaw), _one);
      put(SCAFFOLD_MAT_CODE, 1, 'hook', undefined);
    }
    for (const B of this.batches.values()) for (const im of B.ims) {
      im.count = B.n; im.visible = B.n > 0;
      im.instanceMatrix.needsUpdate = true;
      im.computeBoundingSphere();
    }
  }
}
const _m = new THREE.Matrix4(), _base = new THREE.Matrix4(), _unit = new THREE.Matrix4();
const _p = new THREE.Vector3(), _q = new THREE.Quaternion(), _y = new THREE.Vector3(0, 1, 0), _one = new THREE.Vector3(1, 1, 1);
