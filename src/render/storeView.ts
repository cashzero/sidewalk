import * as THREE from 'three';
import type { World } from '../sim/world.ts';
import { MATERIALS, type Material } from '../sim/config.ts';
import { SCAFFOLD_MAT_CODE } from '../sim/agents/cranes.ts';
import { PAD_SIZE } from '../sim/layout.ts';
import { buildCargo } from './models/vehicles.ts';
import { mat, flattenStatic } from './kit.ts';

/** Material stacks with real counts at their storage positions (merged into few draw calls). */
export class StoreView {
  group = new THREE.Group();
  private padMat = mat({ color: 0x8b7a62, rough: 0.95 });
  private keys = new Map<string, string>();
  private padsBuilt = new Set<string>();
  private padGroup = new THREE.Group();
  private stackGroup = new THREE.Group();
  private t = 0;
  constructor() { this.group.add(this.padGroup, this.stackGroup); }

  private cut = 99;
  update(w: World, dt = 0.016, cutLevel = 99) {
    // floor staging above the cutaway is hidden with its floor
    const cutChanged = cutLevel !== this.cut; this.cut = cutLevel;
    this.t += dt;
    let changed = false, newPads = false;
    for (const id in w.inv.stores) {
      const s = w.inv.stores[id];
      if (s.kind !== 'stage' && !this.padsBuilt.has(id)) {
        this.padsBuilt.add(id); newPads = true;
        const [pw, pd] = PAD_SIZE[(s.material || 'mep') as Material];
        const g = new THREE.Group(); g.position.set(s.x, s.y, s.z); g.rotation.y = s.yaw;
        const pad = new THREE.Mesh(new THREE.BoxGeometry(pw, 0.08, pd), this.padMat); pad.position.y = 0.04; pad.receiveShadow = true; g.add(pad);
        for (const z of [-pd / 3, pd / 3]) { const d = new THREE.Mesh(new THREE.BoxGeometry(pw * 0.95, 0.12, 0.15), this.padMat); d.position.set(0, 0.14, z); d.castShadow = true; g.add(d); }
        this.padGroup.add(g);
      }
      const kinds = MATERIALS.filter((m) => s.stock[m] >= 0.25);
      const key = `${s.y.toFixed(2)}:` + kinds.map((m) => m + Math.ceil(s.stock[m] - 0.01)).join(',');
      if (this.keys.get(id) !== key) { this.keys.set(id, key); changed = true; }
    }
    const sbKey = w.logistics.scafBundles.filter((sb) => sb.state !== 'lifting')
      .map((sb) => `${sb.id}:${sb.state}:${sb.x.toFixed(1)},${sb.y.toFixed(2)},${sb.z.toFixed(1)}`).join(';');
    if (this.keys.get('__scafBundles') !== sbKey) { this.keys.set('__scafBundles', sbKey); changed = true; }
    if (newPads) flattenStatic(this.padGroup);
    // rebuilding merges every stack; throttle to keep frames smooth
    if (cutChanged) changed = true;
    if (!changed || (!cutChanged && this.t < 0.5 && this.stackGroup.children.length)) { if (changed) this.keys.clear(); return; }
    this.t = 0;
    const fresh = new THREE.Group();
    for (const id in w.inv.stores) {
      const s = w.inv.stores[id];
      if (s.kind === 'stage' && s.level > this.cut) continue;
      const kinds = MATERIALS.filter((m) => s.stock[m] >= 0.25);
      const g = new THREE.Group(); g.position.set(s.x, s.y + (s.kind === 'stage' ? 0 : 0.2), s.z); g.rotation.y = s.yaw;
      kinds.forEach((m, i) => {
        const sub = new THREE.Group();
        // pads: the shared cargo layout (the same positions forklifts pick from / place to)
        if (s.kind === 'stage') buildCargo(sub, MATERIALS.indexOf(m) + 1, Math.ceil(s.stock[m] - 0.01), 'stack');
        else buildCargo(sub, MATERIALS.indexOf(m) + 1, Math.ceil(s.stock[m] - 0.01), 'pad', PAD_SIZE[(s.material || m) as Material]);
        sub.position.x = s.kind === 'stage' ? (i - (kinds.length - 1) / 2) * 1.6 : 0;
        g.add(sub);
      });
      fresh.add(g);
    }
    for (const sb of w.logistics.scafBundles) {
      if (sb.state === 'lifting') continue;
      if (sb.state === 'wait' && sb.lv - 1 > this.cut) continue;
      const g = new THREE.Group();
      g.position.set(sb.x, sb.y, sb.z);
      g.rotation.y = sb.yaw;
      buildCargo(g, SCAFFOLD_MAT_CODE, 1, 'hook');
      fresh.add(g);
    }
    flattenStatic(fresh);
    this.group.remove(this.stackGroup);
    this.stackGroup.traverse((o) => { if ((o as THREE.Mesh).isMesh) (o as THREE.Mesh).geometry.dispose(); });
    this.stackGroup = fresh;
    this.group.add(fresh);
  }
}
