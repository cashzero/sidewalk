import * as THREE from 'three';
import { mat, box, cyl, boxBetween, merge, PAL, freeze, ScreenRope } from '../kit.ts';
import { lj, lja, buildCargo, type Model } from './vehicles.ts';
import { cargoSlings } from './cargoSling.ts';
import { MATERIALS } from '../../sim/config.ts';
import { SCAFFOLD_MAT_CODE, type CraneLoadMat } from '../../sim/agents/cranes.ts';
import { TOWER_CRANE } from '../../sim/layout.ts';
import { MAX_SECTIONS, TOWER_CONTACTS, TOWER_MAST, bindTowerCraneAsset, towerCraneAsset } from './towerCraneAsset.ts';
import { vehicleLodInstance, type VehicleDetail } from './vehicleAsset.ts';
import type { World } from '../../sim/world.ts';
import type { TowerCrane } from '../../sim/agents/cranes.ts';
import { ASM, ASM_ALL, PART_CODE0, TC } from '../../sim/craneGeometry.ts';
import { craneRig } from './craneRig.ts';
import { partHookRig } from './craneParts.ts';

const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
const Y_AXIS = new THREE.Vector3(0, 1, 0);

function towerCraneFallback() {
  const paint = mat({ color: PAL.yellow, rough: .53, metal: .22, vc: false });
  const ivory = mat({ color: 0xe7e4d8, rough: .48, vc: false });
  const concrete = mat({ color: 0x9f9b8c, rough: .88, vc: false });
  const steel = mat({ color: 0x414a4d, rough: .50, metal: .43, vc: false });
  const lamp = mat({ color: 0xa72719, emissive: 0xa72719, ei: .4, vc: false });
  const root = new THREE.Group();
  root.name = 'tower_crane';
  const group = (parent: THREE.Object3D, name: string, x: number, y: number, z: number) => {
    const node = new THREE.Group();
    node.name = name;
    node.position.set(x, y, z);
    parent.add(node);
    return node;
  };
  const top = group(root, 'slew', 0, TOWER_MAST.slewY, 0);
  const trolley = group(top, 'trolley', 0, TOWER_CONTACTS.rail, 0);
  const hook = group(root, 'hook', 0, 0, 0);
  const templates = group(root, 'templates', 0, 0, 0);
  const y = TOWER_CONTACTS.rail, end = TOWER_CRANE.jib;
  root.add(box(6.15, 1.2, 6.15, concrete, { y: .6, name: 'foundation' }));
  const lattice: THREE.BufferGeometry[] = [];
  const corners = [V(-1.02, 0, -1.02), V(1.02, 0, -1.02), V(1.02, 0, 1.02), V(-1.02, 0, 1.02)];
  for (const [i, a] of corners.entries()) {
    const b = corners[(i + 1) % 4];
    lattice.push(boxBetween(a.clone().setY(.008), a.clone().setY(TOWER_MAST.section - .008), .16),
      boxBetween(a.clone().setY(.16), b.clone().setY(.16), .113),
      boxBetween(a.clone().setY(2.57), b.clone().setY(.24), .104));
  }
  const mast = new THREE.Mesh(merge(lattice), paint);
  mast.name = 'mast_segment';
  templates.add(mast);
  const slewPlat = group(top, 'slewing_platform', 0, 0, 0);
  slewPlat.add(cyl(1.32, 1.32, .47, steel, { y: .235, seg: 10 }),
    box(2.53, .38, 2.64, paint, { y: .66 }),
    box(1.93, 1.7, 2.64, paint, { y: 1.85 }),
    box(.10, .33, .10, steel, { x: -.71, y: 2.86, z: .6 }));
  top.add(box(1.48, 1.51, 2.05, ivory, { x: 2.04, y: 1.42, z: 1.12, name: 'cab_structure' }),
    box(2.14, .24, 14.76, paint, { y: 1.08, z: -8.61, name: 'counter_jib' }),
    box(1.87, 1.61, .59, concrete, { y: 1.43, z: -15.3, name: 'ballast_1' }),
    box(1.87, 1.61, 1.93, concrete, { y: 1.43, z: -13.96, name: 'ballast_rest' }));
  const makeJibSeg = (name: string, z0: number, z1: number, tipEnd: boolean) => {
    const hAt = (z: number) => 2.63 - (z - 1.32) / (end - 1.32) * 1.71;
    const truss = [boxBetween(V(0, y + hAt(z0), z0), V(0, y + hAt(z1), z1), .14)];
    for (const x of [-.835, .835]) {
      truss.push(boxBetween(V(x, y, z0), V(x, y, z1), .15));
      for (let z = z0; z < z1 - 1e-6; z += 4.2) {
        const next = Math.min(z1, z + 4.2), height = hAt(z);
        truss.push(boxBetween(V(x, y, z), V(0, y + height, z), .08),
          boxBetween(V(0, y + height, z), V(x, y, next), .08));
      }
    }
    const seg = new THREE.Mesh(merge(truss), paint);
    seg.name = name;
    if (tipEnd) seg.add(box(.10, .26, .10, steel, { y: 2.0, z: end - .24 }));
    top.add(seg);
  };
  makeJibSeg('jib_1', 1.32, 18.4, false);
  makeJibSeg('jib_2', 18.4, 39.4, false);
  makeJibSeg('jib_3', 39.4, end, true);
  const lights = new THREE.Mesh(merge([
    new THREE.BoxGeometry(.18, .16, .18).translate(-.71, 3.10, .6),
    new THREE.BoxGeometry(.18, .16, .18).translate(0, 2.20, end - .24),
  ]), lamp);
  lights.name = 'beacons';
  top.add(lights);
  trolley.add(box(1.62, .22, 1.3, paint, { y: -.30 }), cyl(.19, .19, .76, steel, { y: -.43, rz: Math.PI / 2, seg: 6 }));
  hook.add(box(.78, .64, .57, paint, { y: .52 }));
  const curve = new THREE.Mesh(new THREE.TorusGeometry(.187, .048, 6, 10, Math.PI * 1.55), steel);
  curve.rotation.z = Math.PI * .95;
  curve.position.set(0, -.16, 0);
  hook.add(curve);
  for (const [sign, label] of [[-1, 'left'], [1, 'right']] as const) {
    group(trolley, `trolley_rope_${label}`, sign * TOWER_CONTACTS.ropeX, TOWER_CONTACTS.trolleyRopeY, 0);
    group(hook, `hook_rope_${label}`, sign * TOWER_CONTACTS.ropeX, TOWER_CONTACTS.hookRopeY, 0);
  }
  group(hook, 'hook_eye', 0, TOWER_CONTACTS.eyeY, 0);
  freeze(root);
  return bindTowerCraneAsset(root);
}

export function towerCraneModel(detail: () => VehicleDetail, load = towerCraneAsset, w?: World): Model {
  const root = new THREE.Group(), hook = new THREE.Group(), cables = new THREE.Group();
  const cargo = new THREE.Group();
  cargo.name = 'suspended_cargo';
  hook.add(cargo);
  const slings = cargoSlings(cargo, TOWER_CONTACTS.eyeY, 2.1);
  const parts = partHookRig(hook, cables);
  const eyeWorld = new THREE.Vector3();
  // the works: jacking cage, ties, parts on the pad (docs/TOWER_CRANE.md); mast_segment in tower-crane.glb already carries the internal ladder
  const works = craneRig(w, (o) => { o.userData.pickRoot = root; });
  root.add(works.group);
  const im = new THREE.Matrix4(), iq = new THREE.Quaternion(), ip = new THREE.Vector3(), one = new THREE.Vector3(1, 1, 1);
  const ropes = [new ScreenRope(0x202226, .05), new ScreenRope(0x202226, .05)];
  for (const [i, rope] of ropes.entries()) rope.mesh.name = `hoist_rope_${i}`;
  cables.add(...ropes.map((r) => r.mesh), slings.group);
  const mark = (o: THREE.Object3D) => { o.userData.pickRoot = root; };
  const loadRig = vehicleLodInstance(load);
  let fallback: ReturnType<typeof towerCraneFallback> | undefined, mounted: ReturnType<typeof bindTowerCraneAsset> | undefined;
  const sway = { x: 0, z: 0, vx: 0, vz: 0, px: 0, pz: 0, pvx: 0, pvz: 0, init: false, t: 0 };
  const trolleyPosition = new THREE.Vector3(), from = new THREE.Vector3(), to = new THREE.Vector3();
  let lastKey = '', lastSlingKey = '';
  return {
    root, extra: [hook, cables],
    update(e, a, t, night) {
      const det = detail();
      const rig = loadRig(det) ?? (fallback ??= towerCraneFallback());
      if (mounted !== rig) {
        mounted?.root.removeFromParent();
        mounted?.hook.removeFromParent();
        root.add(rig.root);
        // the asset stays the model's first child (the works and the mast ladder follow it)
        root.children.splice(root.children.indexOf(rig.root), 1);
        root.children.unshift(rig.root);
        hook.add(rig.hook);
        rig.root.traverse(mark);
        rig.hook.traverse(mark);
        mounted = rig;
      }
      const tc = e as TowerCrane;
      const angle = lja(e, 0, a), hy = lj(e, 2, a);
      // the mast as built so far and the top riding on it (or up the jacking cage)
      const S = e.j[9] !== undefined ? lj(e, 9, a) : TOWER_MAST.slewY;
      const n = Math.max(0, Math.min(MAX_SECTIONS, Math.round(e.j[10] ?? 20))), base = e.j[18] !== undefined ? lj(e, 18, a) : TOWER_MAST.base;
      const dir = tc.jackDir ?? 0;
      const mk = `${n}:${base.toFixed(3)}:${dir.toFixed(3)}`;
      if (rig.mastKey.v !== mk) {
        rig.mastKey.v = mk;
        iq.setFromAxisAngle(Y_AXIS, dir);
        for (let i = 0; i < n; i++) rig.mast.setMatrixAt(i, im.compose(ip.set(0, base + TC.section * i, 0), iq, one));
        rig.mast.count = n; rig.mast.instanceMatrix.needsUpdate = true;
        rig.mast.computeBoundingSphere();
      }
      rig.mast.visible = n > 0 && !tc.dismantled;
      const asm = Math.round(e.j[17] ?? tc.asm ?? ASM_ALL);
      rig.slew.position.y = S;
      rig.slew.visible = !tc.dismantled && !!(asm & (ASM.slew | ASM.cjib | ASM.ball1 | ASM.ball | ASM.jib1 | ASM.jib2 | ASM.jib3 | ASM.hook));
      for (const o of rig.asmParts.slew) o.visible = !!(asm & ASM.slew);
      for (const o of rig.asmParts.cjib) o.visible = !!(asm & ASM.cjib);
      for (const o of rig.asmParts.ball1) o.visible = !!(asm & ASM.ball1);
      for (const o of rig.asmParts.ball) o.visible = !!(asm & ASM.ball);
      for (const o of rig.asmParts.jib1) o.visible = !!(asm & ASM.jib1);
      for (const o of rig.asmParts.jib2) o.visible = !!(asm & ASM.jib2);
      for (const o of rig.asmParts.jib3) o.visible = !!(asm & ASM.jib3);
      const hasHook = !tc.dismantled && !!(asm & ASM.hook);
      for (const o of rig.asmParts.hook) o.visible = hasHook;
      const fst = Math.round(e.j[20] ?? tc.foundSt ?? 5);
      if (rig.foundation) rig.foundation.visible = tc.ctype !== 'climb' && fst === 5;
      works.update(tc, a, det);
      rig.slew.rotation.y = angle;
      rig.trolley.position.z = lj(e, 1, a);
      rig.trolley.getWorldPosition(trolleyPosition);

      // Keep the same render-side pendulum when switching mesh detail.
      const dt = sway.init ? Math.min(1 / 20, Math.max(0, t - sway.t)) : 0;
      sway.t = t;
      const { x, y, z } = trolleyPosition;
      if (!sway.init) { sway.px = x; sway.pz = z; sway.init = true; }
      const length = Math.max(2, y - hy);
      const { clamp } = THREE.MathUtils;
      if (dt > 0) {
        const vx = (x - sway.px) / dt, vz = (z - sway.pz) / dt;
        const ax = (vx - sway.pvx) / dt, az = (vz - sway.pvz) / dt;
        sway.px = x; sway.pz = z; sway.pvx = vx; sway.pvz = vz;
        const k = 9.81 / length;
        sway.vx += (-k * sway.x - clamp(ax, -6, 6) * .08 - .9 * sway.vx) * dt;
        sway.vz += (-k * sway.z - clamp(az, -6, 6) * .08 - .9 * sway.vz) * dt;
        sway.x = clamp(sway.x + sway.vx * dt, -.12, .12);
        sway.z = clamp(sway.z + sway.vz * dt, -.12, .12);
      }
      const code = Math.round(e.j[3] ?? 0), units = e.j[4] ?? 0;
      const count = Math.ceil(units - 1e-6);
      const loadYaw = lja(e, 5, a);
      const slingT = lj(e, 6, a);
      const sCode = Math.round(e.j[7] ?? 0), sUnits = e.j[8] ?? 0;
      const sCount = Math.ceil(sUnits - 1e-6);
      // Damp sway cleanly while hooking/unhooking so slings align squarely with the resting cargo
      const damp = sCode > 0 && code === 0 ? 0.15 : 1;
      hook.position.set(x + sway.x * length * damp, hy, z + sway.z * length * damp);
      rig.hook.rotation.y = angle;
      cargo.rotation.y = loadYaw;
      for (const [i, rope] of ropes.entries()) {
        rope.mesh.visible = hasHook;
        if (!hasHook) continue;
        rig.trolleyRopes[i].getWorldPosition(from);
        rig.hookRopes[i].getWorldPosition(to);
        rope.set(from, to);
      }
      // a crane part (docs/TOWER_CRANE.md) hangs on its own slings; materials on basket slings
      const isPart = code >= PART_CODE0, sIsPart = sCode >= PART_CODE0;
      const key = isPart ? '' : `${code}:${count}`;
      if (key !== lastKey) {
        lastKey = key;
        buildCargo(cargo, isPart ? 0 : code, units, 'hook');
        cargo.traverse(mark);
      }
      const slingKey = sIsPart ? '' : `${sCode}:${sCount}`;
      if (slingKey !== lastSlingKey) {
        lastSlingKey = slingKey;
        const m: CraneLoadMat | undefined = sIsPart ? undefined : sCode === SCAFFOLD_MAT_CODE ? 'scaffold' : MATERIALS[sCode - 1];
        slings.setLoad(m, sCount);
      }
      slings.setProgress(sIsPart ? 0 : slingT);
      slings.update();
      rig.eye.getWorldPosition(eyeWorld);
      parts.update(isPart ? code : 0, sIsPart ? sCode : 0, e.j[19] ?? 0, slingT, loadYaw, lj(e, 15, a), lja(e, 16, a), eyeWorld);
      parts.cargo.traverse(mark);
      rig.lamp.emissiveIntensity = (Math.sin(t * 3) > 0 ? 1 : .15) * (.3 + night * 2);
    },
    hook: () => hook.position.clone(),
  };
}
