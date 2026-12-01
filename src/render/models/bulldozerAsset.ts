import * as THREE from 'three';
import { bindCrawlerTracks } from './crawlerTracks.ts';
import { DOZER_RIPPER } from '../../sim/earthmoverGeometry.ts';
import { vehicleLods } from './vehicleAsset.ts';

const BLADE_Y = 0.045, PUSH_Z = -1.25, PUSH_Y = 0.56;
const LUG_Y = 0.38, LUG_Z = -0.21;
const PUSH_LENGTH = Math.hypot(BLADE_Y + LUG_Y - PUSH_Y, 3 + LUG_Z - PUSH_Z);
const RAM_LENGTH = 0.90;

/** Keep the push-arm hinge spacing fixed as the blade raises and pitches. */
export function poseBulldozerBlade(blade: THREE.Object3D, lift: number) {
  const pitch = -0.12 * lift, c = Math.cos(pitch), s = Math.sin(pitch);
  const y = BLADE_Y + 0.75 * lift;
  const dy = y + c * LUG_Y - s * LUG_Z - PUSH_Y;
  const dz = Math.sqrt(PUSH_LENGTH * PUSH_LENGTH - dy * dy);
  blade.position.set(0, y, PUSH_Z + dz - (s * LUG_Y + c * LUG_Z));
  blade.rotation.x = pitch;
}

export function bindBulldozerAsset(scene: THREE.Object3D) {
  const node = (name: string) => {
    const object = scene.getObjectByName(name);
    if (!object) throw new Error(`Bulldozer asset is missing ${name}`);
    return object;
  };
  const root = node('carrier'), blade = node('blade'), edge = node('blade_edge');
  const ripper = node('ripper');
  const ripperRods = ['left', 'right'].map((side) => scene.getObjectByName(`ripper_rod_${side}`));
  const shoe = node('track_shoe'), beacon = node('beacon');
  if (!(shoe instanceof THREE.Mesh) || Array.isArray(shoe.material)) {
    throw new Error('Bulldozer shoe must be a mesh with one material');
  }
  if (!(beacon instanceof THREE.Mesh) || !('emissiveIntensity' in beacon.material)) {
    throw new Error('Bulldozer beacon material is missing');
  }
  const lamp = (beacon.material as THREE.MeshStandardMaterial).clone();
  beacon.material = lamp;
  node('track_prototype').removeFromParent();
  root.traverse((o) => {
    if (o instanceof THREE.Mesh) {
      o.castShadow = !o.material.transparent;
      o.receiveShadow = !o.material.transparent;
    }
  });
  const gear = ['left', 'right'].flatMap((side) => [node(`sprocket_${side}`), node(`idler_${side}`)]);
  const tracks = bindCrawlerTracks(root, shoe, gear, {
    axle: 1.64, track: 1.20, centreY: 0.47, ground: 0.043, pitch: 0.245,
  });
  const connections = ['left', 'right'].map((side) => ({
    arm: node(`push_arm_${side}`),
    pushPin: node(`push_pin_${side}`),
    liftPin: node(`lift_pin_${side}`),
    barrel: node(`lift_barrel_${side}`),
    rod: node(`lift_rod_${side}`),
    piston: node(`piston_${side}`),
  }));
  const forward = new THREE.Vector3(0, 0, 1), up = new THREE.Vector3(0, 1, 0);
  const end = new THREE.Vector3(), axis = new THREE.Vector3();
  return {
    root, blade, edge, pads: tracks.pads,
    pose(distance: number, lift: number, night = 0, rip = 0) {
      tracks.move(distance);
      ripper.position.y = -DOZER_RIPPER.travel * rip;
      for (const rod of ripperRods) if (rod) rod.scale.y = 0.34 + DOZER_RIPPER.travel * rip;
      poseBulldozerBlade(blade, lift);
      blade.updateMatrix();
      for (const { arm, pushPin, liftPin, barrel, rod, piston } of connections) {
        end.copy(pushPin.position).applyMatrix4(blade.matrix);
        arm.quaternion.setFromUnitVectors(forward, axis.subVectors(end, arm.position).normalize());
        rod.position.copy(liftPin.position).applyMatrix4(blade.matrix);
        axis.subVectors(rod.position, barrel.position);
        piston.scale.y = axis.length() - RAM_LENGTH + 0.053;
        barrel.quaternion.setFromUnitVectors(up, axis.normalize());
        rod.quaternion.copy(barrel.quaternion);
      }
      lamp.emissiveIntensity = 0.6 + night;
    },
  };
}

export const bulldozerAsset = vehicleLods('bulldozer', bindBulldozerAsset);
