import * as THREE from 'three';
import { vehicleLods } from './vehicleAsset.ts';

export const ROLLER_DRUM_Y = 0.75;
export const ROLLER_WHEEL_R = 0.75;
export const ROLLER_REAR_R = 0.72;
export const ROLLER_REAR_WHEELS = [
  { x: -0.82, y: ROLLER_REAR_R, z: -1.30 },
  { x: 0.82, y: ROLLER_REAR_R, z: -1.30 },
] as const;

const STEER_BARREL_NET = 0.50 - 0.05;

export function bindRollerAsset(scene: THREE.Object3D) {
  const node = (name: string) => {
    const object = scene.getObjectByName(name);
    if (!object) throw new Error(`Roller asset is missing ${name}`);
    return object;
  };
  const root = node('carrier');
  const front = node('front'), drum = node('drum');
  const wheel = node('wheel');
  if (!(wheel instanceof THREE.Mesh) || Array.isArray(wheel.material)) {
    throw new Error('Roller wheel must be a mesh with one material');
  }
  node('wheel_prototype').removeFromParent();

  const cloneLamp = (name: string) => {
    const mesh = node(name);
    if (!(mesh instanceof THREE.Mesh) || !('emissiveIntensity' in mesh.material)) {
      throw new Error(`Roller ${name} material is missing`);
    }
    const mat = (mesh.material as THREE.MeshStandardMaterial).clone();
    mesh.material = mat;
    return mat;
  };
  const headlight = cloneLamp('headlight');
  const headlightCab = cloneLamp('headlight_cab');
  const tail = cloneLamp('tail');
  const beacon = cloneLamp('beacon');

  root.traverse((o) => {
    if (o instanceof THREE.Mesh) {
      o.castShadow = !o.material.transparent;
      o.receiveShadow = !o.material.transparent;
    }
  });

  const wheels = new THREE.InstancedMesh(wheel.geometry, wheel.material, ROLLER_REAR_WHEELS.length);
  wheels.name = 'wheels';
  wheels.castShadow = true;
  wheels.receiveShadow = true;
  wheels.frustumCulled = false;
  root.add(wheels);

  const rams = ['left', 'right'].map((side) => ({
    pin: node(`steer_pin_${side}`),
    barrel: node(`steer_barrel_${side}`),
    rod: node(`steer_rod_${side}`),
    piston: node(`steer_piston_${side}`),
  }));

  const wm = new THREE.Matrix4(), wq = new THREE.Quaternion(), we = new THREE.Euler(0, 0, 0, 'YXZ');
  const wv = new THREE.Vector3(), ws = new THREE.Vector3(1, 1, 1);
  const up = new THREE.Vector3(0, 1, 0), axis = new THREE.Vector3();

  const pose = (rot: number, steer: number, vib: number, time = 0, night = 0, braking = false) => {
    const rearRot = rot * (ROLLER_WHEEL_R / ROLLER_REAR_R);
    for (let i = 0; i < ROLLER_REAR_WHEELS.length; i++) {
      const slot = ROLLER_REAR_WHEELS[i];
      we.set(rearRot, 0, 0);
      wq.setFromEuler(we);
      wv.set(slot.x, slot.y, slot.z);
      wm.compose(wv, wq, ws);
      wheels.setMatrixAt(i, wm);
    }
    wheels.instanceMatrix.needsUpdate = true;

    front.rotation.y = steer * 0.75;
    drum.rotation.x = rot;
    drum.position.y = ROLLER_DRUM_Y + (vib > 0.5 ? Math.sin(time * 90) * 0.012 : 0);

    front.updateMatrix();
    for (const { pin, barrel, rod, piston } of rams) {
      rod.position.copy(pin.position).applyMatrix4(front.matrix);
      axis.subVectors(rod.position, barrel.position);
      piston.scale.y = axis.length() - STEER_BARREL_NET;
      barrel.quaternion.setFromUnitVectors(up, axis.normalize());
      rod.quaternion.copy(barrel.quaternion);
    }

    headlight.emissiveIntensity = night * 2.2;
    headlightCab.emissiveIntensity = night * 2.2;
    tail.emissiveIntensity = braking ? 1.6 : night * 0.9;
    beacon.emissiveIntensity = 0.6 + night;
  };
  pose(0, 0, 0);

  return { root, front, drum, wheel, wheels, pose };
}

export const rollerAsset = vehicleLods('roller', bindRollerAsset);
