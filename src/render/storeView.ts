import * as THREE from 'three';
import type { World } from '../sim/world.ts';
import { MATERIALS, type Material } from '../sim/config.ts';
import { SCAFFOLD_MAT_CODE } from '../sim/agents/cranes.ts';
import { PAD_SIZE } from '../sim/layout.ts';
import { buildCargo } from './models/vehicles.ts';
import { mat, flattenStatic } from './kit.ts';

/**
 * Material stacks with real counts at their storage positions.
 * Each store is cached and flattened independently so stock changes (crane/forklift handoff)
 * update on the exact same frame with zero flicker and minimal per-frame rebuild cost.
 */
export class StoreView {
  group = new THREE.Group();
  private padMat = mat({ color: 0x8b7a62, rough: 0.95 });
  private keys = new Map<string, string>();
  private padsBuilt = new Set<string>();
  private padGroup = new THREE.Group();
  private stackGroup = new THREE.Group();
  private storeGroups = new Map<string, THREE.Group>();
  private scafGroup: THREE.Group | null = null;
  constructor() { this.group.add(this.padGroup, this.stackGroup); }

  private disposeGroup(g: THREE.Group) {
    this.stackGroup.remove(g);
    g.traverse((o) => { if ((o as THREE.Mesh).isMesh) (o as THREE.Mesh).geometry.dispose(); });
  }

  private cut = 99;
  update(w: World, _dt = 0.016, cutLevel = 99) {
    const cutChanged = cutLevel !== this.cut;
    this.cut = cutLevel;
    let newPads = false;
    const seen = new Set<string>();

    for (const id in w.inv.stores) {
      seen.add(id);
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
      const kinds = hidden ? [] : MATERIALS.filter((m) => s.stock[m] >= 0.25);
      const key = hidden ? 'H' : `${s.y.toFixed(2)}:` + kinds.map((m) => m + Math.ceil(s.stock[m] - 0.01)).join(',');
      if (!cutChanged && this.keys.get(id) === key) continue;
      this.keys.set(id, key);
      const prev = this.storeGroups.get(id);
      if (prev) { this.disposeGroup(prev); this.storeGroups.delete(id); }
      if (!kinds.length) continue;
      const g = new THREE.Group();
      g.position.set(s.x, s.y + (s.kind === 'stage' ? 0 : 0.2), s.z);
      g.rotation.y = s.yaw;
      for (const m of kinds) {
        const sub = new THREE.Group();
        const code = MATERIALS.indexOf(m) + 1;
        const cnt = Math.ceil(s.stock[m] - 0.01);
        if (s.kind === 'stage') buildCargo(sub, code, cnt, 'stack');
        else buildCargo(sub, code, cnt, 'pad', PAD_SIZE[(s.material || m) as Material]);
        g.add(sub);
      }
      flattenStatic(g);
      this.storeGroups.set(id, g);
      this.stackGroup.add(g);
    }
    for (const [id, g] of this.storeGroups) {
      if (!seen.has(id)) { this.disposeGroup(g); this.storeGroups.delete(id); this.keys.delete(id); }
    }
    if (newPads) flattenStatic(this.padGroup);

    const visibleBundles = w.logistics.scafBundles.filter((sb) => sb.state !== 'lifting' && !(sb.state === 'wait' && sb.lv - 1 > this.cut));
    const sbKey = visibleBundles.map((sb) => `${sb.id}:${sb.state}:${sb.x.toFixed(1)},${sb.y.toFixed(2)},${sb.z.toFixed(1)}`).join(';');
    if (cutChanged || this.keys.get('__scafBundles') !== sbKey) {
      this.keys.set('__scafBundles', sbKey);
      if (this.scafGroup) { this.disposeGroup(this.scafGroup); this.scafGroup = null; }
      if (visibleBundles.length) {
        const sg = new THREE.Group();
        for (const sb of visibleBundles) {
          const g = new THREE.Group();
          g.position.set(sb.x, sb.y, sb.z);
          g.rotation.y = sb.yaw;
          buildCargo(g, SCAFFOLD_MAT_CODE, 1, 'hook');
          sg.add(g);
        }
        flattenStatic(sg);
        this.scafGroup = sg;
        this.stackGroup.add(sg);
      }
    }
  }
}
