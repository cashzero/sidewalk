import * as THREE from 'three';
import { TOWER_CRANE } from '../../sim/layout.ts';
import { vehicleLods } from './vehicleAsset.ts';

export const TOWER_CRANE_LOD = { span: 8, far: { enter: 32, leave: 44 } };
export const TOWER_MAST = { base: 1.2, section: 2.8, slewY: TOWER_CRANE.height - .8 };
export const TOWER_CONTACTS = { rail: .93, ropeX: .22, trolleyRopeY: -.43, hookRopeY: .79, eyeY: -.30 };
const sides = ['left', 'right'] as const;

export function bindTowerCraneAsset(scene: THREE.Object3D) {
  const node = (name: string) => {
    const part = scene.getObjectByName(name);
    if (!part) throw new Error(`Tower crane model is missing ${name}`);
    return part;
  };
  const root = node('tower_crane'), slew = node('slew'), trolley = node('trolley'), hook = node('hook');
  const trolleyRopes = sides.map((side) => node(`trolley_rope_${side}`));
  const hookRopes = sides.map((side) => node(`hook_rope_${side}`));
  const eye = node('hook_eye'), source = node('mast_segment');
  const beacon = node('beacons');
  if (!(source instanceof THREE.Mesh) || Array.isArray(source.material) ||
      !(beacon instanceof THREE.Mesh) || !(beacon.material instanceof THREE.MeshStandardMaterial)) {
    throw new Error('Tower crane model has invalid mast or beacon meshes');
  }
  node('templates').removeFromParent();
  const count = Math.round((TOWER_MAST.slewY - TOWER_MAST.base) / TOWER_MAST.section);
  const mast = new THREE.InstancedMesh(source.geometry, source.material, count);
  mast.name = source.name;
  const matrix = new THREE.Matrix4();
  for (let i = 0; i < count; i++) mast.setMatrixAt(i, matrix.makeTranslation(0, TOWER_MAST.base + TOWER_MAST.section * i, 0));
  mast.instanceMatrix.needsUpdate = true;
  root.add(mast);
  root.traverse((o) => {
    if (!(o instanceof THREE.Mesh)) return;
    o.castShadow = o.name !== 'cab_glazing' && o !== beacon;
    o.receiveShadow = o.castShadow;
  });
  const lamp = beacon.material.clone();
  beacon.material = lamp;
  return { root, slew, trolley, trolleyRopes, hook, hookRopes, eye, lamp };
}

export const towerCraneAsset = vehicleLods('tower-crane', bindTowerCraneAsset, true);
