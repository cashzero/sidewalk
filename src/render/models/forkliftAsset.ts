import * as THREE from 'three';
import { vehicleLods } from './vehicleAsset.ts';

export const FORKLIFT_WHEEL_R = 0.33;
export const FORKLIFT_FRONT_R = 0.35;
export const FORKLIFT_REAR_R = 0.27;
export const FORKLIFT_WHEELS = [
  { x: -0.58, y: FORKLIFT_FRONT_R, z: 0.18, r: FORKLIFT_FRONT_R, sx: 1, sy: 1, sz: 1, steer: false },
  { x: 0.58, y: FORKLIFT_FRONT_R, z: 0.18, r: FORKLIFT_FRONT_R, sx: 1, sy: 1, sz: 1, steer: false },
  { x: -0.53, y: FORKLIFT_REAR_R, z: -0.96, r: FORKLIFT_REAR_R, sx: 0.79, sy: FORKLIFT_REAR_R / FORKLIFT_FRONT_R, sz: FORKLIFT_REAR_R / FORKLIFT_FRONT_R, steer: true },
  { x: 0.53, y: FORKLIFT_REAR_R, z: -0.96, r: FORKLIFT_REAR_R, sx: 0.79, sy: FORKLIFT_REAR_R / FORKLIFT_FRONT_R, sz: FORKLIFT_REAR_R / FORKLIFT_FRONT_R, steer: true },
] as const;

const TILT_BARREL_NET = 0.42 - 0.04;

export function forkliftInnerMastLift(fork: number) {
  return Math.max(0, (fork - 0.15) * 0.5);
}

export function bindForkliftAsset(scene: THREE.Object3D) {
  const node = (name: string) => {
    const object = scene.getObjectByName(name);
    if (!object) throw new Error(`Forklift asset is missing ${name}`);
    return object;
  };
  const root = node('carrier');
  const mast = node('mast'), innerMast = node('inner_mast'), carriage = node('carriage');
  const tines = node('fork_tines'), load = node('fork_load');
  const wheel = node('wheel');
  if (!(wheel instanceof THREE.Mesh) || Array.isArray(wheel.material)) {
    throw new Error('Forklift wheel must be a mesh with one material');
  }
  node('wheel_prototype').removeFromParent();

  const cloneLamp = (name: string) => {
    const mesh = node(name);
    if (!(mesh instanceof THREE.Mesh) || !('emissiveIntensity' in mesh.material)) {
      throw new Error(`Forklift ${name} material is missing`);
    }
    const mat = (mesh.material as THREE.MeshStandardMaterial).clone();
    mesh.material = mat;
    return mat;
  };
  const headlight = cloneLamp('headlight');
  const tail = cloneLamp('tail');
  const beacon = cloneLamp('beacon');

  root.traverse((o) => {
    if (o instanceof THREE.Mesh) {
      o.castShadow = !o.material.transparent;
      o.receiveShadow = !o.material.transparent;
    }
  });

  const wheels = new THREE.InstancedMesh(wheel.geometry, wheel.material, FORKLIFT_WHEELS.length);
  wheels.name = 'wheels';
  wheels.castShadow = true;
  wheels.receiveShadow = true;
  wheels.frustumCulled = false;
  root.add(wheels);

  const rams = ['left', 'right'].map((side) => ({
    pin: node(`tilt_pin_${side}`),
    barrel: node(`tilt_barrel_${side}`),
    rod: node(`tilt_rod_${side}`),
    piston: node(`tilt_piston_${side}`),
  }));

  const wm = new THREE.Matrix4(), wq = new THREE.Quaternion(), we = new THREE.Euler(0, 0, 0, 'YXZ');
  const wv = new THREE.Vector3(), ws = new THREE.Vector3();
  const up = new THREE.Vector3(0, 1, 0), axis = new THREE.Vector3();

  const pose = (rot: number, steer: number, fork: number, tilt: number, night = 0, braking = false) => {
    for (let i = 0; i < FORKLIFT_WHEELS.length; i++) {
      const slot = FORKLIFT_WHEELS[i];
      // Rear wheels steer opposite to vehicle yaw rate; each axle rolls at true ground speed.
      we.set(rot * (FORKLIFT_WHEEL_R / slot.r), slot.steer ? -steer : 0, 0);
      wq.setFromEuler(we);
      wv.set(slot.x, slot.y, slot.z);
      ws.set(slot.sx, slot.sy, slot.sz);
      wm.compose(wv, wq, ws);
      wheels.setMatrixAt(i, wm);
    }
    wheels.instanceMatrix.needsUpdate = true;

    mast.rotation.x = -tilt;
    innerMast.position.y = forkliftInnerMastLift(fork);
    carriage.position.y = fork;
    mast.updateMatrix();
    for (const { pin, barrel, rod, piston } of rams) {
      rod.position.copy(pin.position).applyMatrix4(mast.matrix);
      axis.subVectors(rod.position, barrel.position);
      piston.scale.y = axis.length() - TILT_BARREL_NET;
      barrel.quaternion.setFromUnitVectors(up, axis.normalize());
      rod.quaternion.copy(barrel.quaternion);
    }

    headlight.emissiveIntensity = night * 2.2;
    tail.emissiveIntensity = braking ? 1.6 : night * 0.9;
    beacon.emissiveIntensity = 0.6 + night;
  };
  pose(0, 0, 0.15, 0);

  return { root, mast, innerMast, carriage, tines, load, wheel, wheels, pose };
}

export const forkliftAsset = vehicleLods('forklift', bindForkliftAsset);
