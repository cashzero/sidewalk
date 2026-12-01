import * as THREE from 'three';
import { vehicleLods } from './vehicleAsset.ts';

const REST_LENGTH = 11;
const STAGE_NAMES = ['boom_1', 'boom_2', 'boom_3', 'boom_4', 'boom_5'];
const OUTRIGGERS = ['front_left', 'front_right', 'rear_left', 'rear_right'];

/** Extend the beams before lowering the jacks. Reverse the order to retract them. */
export function mobileCraneOutriggers(out: number) {
  return { reach: 1.65 * Math.min(1, out / 0.6), drop: 1.18 * Math.max(0, (out - 0.6) / 0.4) };
}

export function bindMobileCraneAsset(scene: THREE.Object3D) {
  const node = (name: string) => {
    const object = scene.getObjectByName(name);
    if (!object) throw new Error(`Mobile crane asset is missing ${name}`);
    return object;
  };
  const root = node('carrier'), turret = node('turret'), boom = node('boom'), head = node('boom_head');
  const barrel = node('luff_barrel'), rod = node('luff_rod'), anchor = node('luff_anchor');
  const piston = node('luff_piston');
  const stages = STAGE_NAMES.map((name) => {
    const section = node(name);
    return { section, rest: section.position.z };
  });
  const stabilizers = OUTRIGGERS.map((name) => {
    const beam = node(`beam_${name}`), foot = node(`foot_${name}`), jack = node(`jack_rod_${name}`);
    return { beam, foot, jack, restX: beam.position.x, restY: foot.position.y };
  });
  const wheel = node('wheel');
  if (!(wheel instanceof THREE.Mesh) || Array.isArray(wheel.material)) {
    throw new Error('Mobile crane wheel must be a mesh with one material');
  }
  const hook = node('hook_block');
  root.traverse((o) => {
    if (o instanceof THREE.Mesh) {
      o.castShadow = !o.material.transparent;
      o.receiveShadow = !o.material.transparent;
    }
  });
  node('wheel_prototype').removeFromParent();
  hook.removeFromParent();
  hook.position.set(0, 0, 0);

  const up = new THREE.Vector3(0, 1, 0);
  const axis = new THREE.Vector3();
  return {
    root, head, hook, wheel,
    pose(out: number, slew: number, luff: number, length: number) {
      const { reach, drop } = mobileCraneOutriggers(out);
      for (const { beam, foot, jack, restX, restY } of stabilizers) {
        beam.position.x = restX + Math.sign(restX) * reach;
        foot.position.y = restY - drop;
        jack.scale.y = 0.22 + drop;
      }
      turret.rotation.y = slew;
      boom.rotation.x = -luff;
      const travel = (length - REST_LENGTH) / (stages.length - 1);
      stages.forEach(({ section, rest }, i) => { section.position.z = rest + i * travel; });
      head.position.z = length;

      // Both cylinder pieces stay on their pins as the upper pin swings with the boom.
      boom.updateMatrix();
      rod.position.copy(anchor.position).applyMatrix4(boom.matrix);
      axis.subVectors(rod.position, barrel.position);
      piston.scale.y = Math.max(0.12, axis.length() - 1.98);
      barrel.quaternion.setFromUnitVectors(up, axis.normalize());
      rod.quaternion.copy(barrel.quaternion);
    },
  };
}

export const mobileCraneAsset = vehicleLods('mobile-crane', bindMobileCraneAsset);
