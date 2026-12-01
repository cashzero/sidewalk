import { MathUtils, Mesh, type Object3D } from 'three';
import { mixerWashPose } from './mixerWash.ts';
import { vehicleLods } from './vehicleAsset.ts';

export const MIXER_CHUTE = {
  hinge: [0, 2.88, -3.88],
  inlet: [0, 3.053, -3.302],
  hingeHeight: 0.15,
  mainLength: 0.90,
  extensionLength: 0.76,
  outletDrop: 0.53,
} as const;

export function poseMixerChute(chute: Object3D, extension: Object3D, progress: number, washTime = 0) {
  const wash = mixerWashPose(washTime).deployment;
  chute.rotation.x = MathUtils.lerp(-1.38, -0.27, MathUtils.smoothstep(progress, 0, 0.58)) + 0.28 * wash;
  extension.rotation.x = Math.PI * (1 - MathUtils.smoothstep(progress, 0.58, 1));
}

export function bindMixerAsset(scene: Object3D) {
  const node = (name: string) => {
    const object = scene.getObjectByName(name);
    if (!object) throw new Error(`Mixer asset is missing ${name}`);
    return object;
  };
  const root = node('carrier'), drum = node('drum');
  const chute = node('chute'), extension = node('chute_extension');
  const inlet = node('concrete_inlet'), feed = node('chute_feed');
  const joint = node('chute_joint'), outlet = node('chute_outlet');
  const wheel = node('wheel');
  if (!(wheel instanceof Mesh) || Array.isArray(wheel.material)) {
    throw new Error('Mixer wheel must be a mesh with one material');
  }
  node('wheel_prototype').removeFromParent();
  root.traverse((o) => {
    if (o instanceof Mesh) {
      o.castShadow = !o.material.transparent;
      o.receiveShadow = !o.material.transparent;
    }
  });
  return {
    root, wheel, inlet, feed, joint, outlet, chute,
    pose(spin: number, progress: number, washTime = 0) {
      drum.rotation.z = spin;
      poseMixerChute(chute, extension, progress, washTime);
    },
  };
}

export const mixerAsset = vehicleLods('mixer', bindMixerAsset);
