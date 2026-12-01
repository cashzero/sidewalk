import { MathUtils, Mesh, type Object3D } from 'three';
import { BED } from '../../sim/cargo.ts';
import { vehicleLods } from './vehicleAsset.ts';

export const FLATBED_GATE_NAMES = ['left_rear', 'left_front', 'right_rear', 'right_front'];

export function flatbedGateAngle(open: number, x: number) {
  return -Math.sign(x) * (165 * Math.PI / 180) * MathUtils.smoothstep(open, 0, 1);
}

export function bindFlatbedAsset(scene: Object3D) {
  const root = scene.getObjectByName('carrier');
  const mount = root?.getObjectByName('wheel_prototype');
  const wheel = mount?.getObjectByName('wheel');
  const deck = root?.getObjectByName('deck_cargo');
  if (!root || !mount || !(wheel instanceof Mesh) || Array.isArray(wheel.material)) {
    throw new Error('Flatbed asset is missing its carrier or instanced wheel');
  }
  if (deck?.parent !== root || Math.abs(deck.position.x) > 1e-4 ||
      Math.abs(deck.position.y - BED.y) > 1e-4 || Math.abs(deck.position.z - BED.z) > 1e-4) {
    throw new Error('Flatbed deck does not match the simulation cargo origin');
  }
  const gates = FLATBED_GATE_NAMES.map((name) => {
    const gate = root.getObjectByName(`gate_${name}`);
    if (!gate) throw new Error(`Flatbed asset is missing gate ${name}`);
    return gate;
  });
  mount.removeFromParent();
  root.traverse((o) => {
    if (o instanceof Mesh) {
      o.castShadow = !o.material.transparent;
      o.receiveShadow = !o.material.transparent;
    }
  });
  return {
    root, wheel,
    poseGate(open: number) {
      for (const gate of gates) gate.rotation.z = flatbedGateAngle(open, gate.position.x);
    },
  };
}

export const flatbedAsset = vehicleLods('flatbed', bindFlatbedAsset);
