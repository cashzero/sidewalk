import * as THREE from 'three';
import { PUMP_L } from '../../sim/agents/trucks.ts';
import { vehicleLods } from './vehicleAsset.ts';

const STABILIZERS = ['front_left', 'front_right', 'rear_left', 'rear_right'];

export function pumpSupportPose(out: number) {
  return { extend: 2.18 * Math.min(1, out / 0.6), lower: Math.max(0, (out - 0.6) / 0.4) };
}

/** Blend factor (0 = stowed along section 4, 1 = hanging under gravity) for the end delivery hose. */
export function pumpHoseExtend(slew: number, angles: readonly number[]) {
  const away = Math.abs(Math.atan2(Math.sin(slew - Math.PI), Math.cos(slew - Math.PI)));
  return Math.max(
    THREE.MathUtils.smoothstep(angles[3], -1.2, -0.2),
    THREE.MathUtils.smoothstep(-angles[2], 0.1, 0.5),
    THREE.MathUtils.smoothstep(away, 0.04, 0.13),
  );
}

export function bindConcretePumpAsset(scene: THREE.Object3D) {
  const node = (name: string) => {
    const object = scene.getObjectByName(name);
    if (!object) throw new Error(`Concrete pump asset is missing ${name}`);
    return object;
  };
  const root = node('carrier'), turret = node('turret'), tip = node('boom_tip');
  const agitator = node('hopper_agitator');
  const joints = PUMP_L.map((_, k) => {
    const i = k + 1;
    return {
      boom: node(`boom_${i}`),
      barrel: node(`ram_barrel_${i}`),
      anchor: node(`ram_anchor_${i}`),
      rod: node(`ram_rod_${i}`),
      piston: node(`ram_piston_${i}`),
    };
  });
  const supports = STABILIZERS.map((name) => {
    const guide = node(`guide_${name}`), beam = node(`beam_${name}`);
    const foot = node(`foot_${name}`), jack = node(`jack_rod_${name}`);
    return { beam, foot, jack, travel: guide.position.y - 0.32 };
  });
  const wheel = node('wheel');
  if (!(wheel instanceof THREE.Mesh) || Array.isArray(wheel.material)) {
    throw new Error('Concrete pump wheel must be a mesh with one material');
  }
  node('wheel_prototype').removeFromParent();
  root.traverse((o) => {
    if (o instanceof THREE.Mesh) {
      o.castShadow = !o.material.transparent;
      o.receiveShadow = !o.material.transparent;
    }
  });

  const axis = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0);
  return {
    root, tip, wheel, agitator,
    pose(out: number, slew: number, angles: readonly number[]) {
      const { extend, lower } = pumpSupportPose(out);
      for (const { beam, foot, jack, travel } of supports) {
        beam.position.z = extend;
        foot.position.y = -0.27 - travel * lower;
        jack.scale.y = 0.27 + travel * lower;
      }
      turret.rotation.y = slew;
      for (let k = 0; k < joints.length; k++) {
        const { boom, barrel, anchor, rod, piston } = joints[k];
        boom.rotation.x = -angles[k];
        boom.updateMatrix();
        rod.position.copy(anchor.position).applyMatrix4(boom.matrix);
        axis.subVectors(rod.position, barrel.position);
        piston.scale.y = axis.length() - 0.77;
        barrel.quaternion.setFromUnitVectors(up, axis.normalize());
        rod.quaternion.copy(barrel.quaternion);
      }
    },
  };
}

export const concretePumpAsset = vehicleLods('concrete-pump', bindConcretePumpAsset);
