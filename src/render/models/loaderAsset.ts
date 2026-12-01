import * as THREE from 'three';
import { vehicleLods } from './vehicleAsset.ts';

export const LOADER_WHEEL_R = 0.78;
export const LOADER_SIM_WHEEL_R = 0.75;
export const LOADER_WHEELS = [
  { x: -1.06, y: LOADER_WHEEL_R, z: -1.75, front: false },
  { x: 1.06, y: LOADER_WHEEL_R, z: -1.75, front: false },
  { x: -1.06, y: LOADER_WHEEL_R, z: 1.18, front: true },
  { x: 1.06, y: LOADER_WHEEL_R, z: 1.18, front: true },
] as const;

const BUCKET_Z = 2.90;
const BELL_Y = 0.24, BELL_Z = 1.48;
const L_LOW = 0.54, L_UP = 0.48, L_LINK = 1.46;
const D_PIN_Y = 0.42, D_PIN_Z = -0.14;
const STEER_BARREL_NET = 0.62 - 0.06;
const LIFT_BARREL_NET = 1.08 - 0.06;
const TILT_BARREL_NET = 1.10 - 0.06;

export function bindLoaderAsset(scene: THREE.Object3D) {
  const node = (name: string) => {
    const object = scene.getObjectByName(name);
    if (!object) throw new Error(`Wheel loader asset is missing ${name}`);
    return object;
  };
  const root = node('carrier');
  const front = node('front'), arms = node('arms'), bucket = node('bucket');
  const bell = node('bellcrank'), zlink = node('zlink'), mouth = node('bucket_mouth');
  const wheel = node('wheel');
  if (!(wheel instanceof THREE.Mesh) || Array.isArray(wheel.material)) {
    throw new Error('Wheel loader wheel must be a mesh with one material');
  }
  node('wheel_prototype').removeFromParent();

  const cloneLamp = (name: string) => {
    const mesh = node(name);
    if (!(mesh instanceof THREE.Mesh) || !('emissiveIntensity' in mesh.material)) {
      throw new Error(`Wheel loader ${name} material is missing`);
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

  const wheels = new THREE.InstancedMesh(wheel.geometry, wheel.material, LOADER_WHEELS.length);
  wheels.name = 'wheels';
  wheels.castShadow = true;
  wheels.receiveShadow = true;
  wheels.frustumCulled = false;
  root.add(wheels);

  const steerRams = ['left', 'right'].map((side) => ({
    pin: node(`steer_pin_${side}`),
    barrel: node(`steer_barrel_${side}`),
    rod: node(`steer_rod_${side}`),
    piston: node(`steer_piston_${side}`),
  }));
  const liftRams = ['left', 'right'].map((side) => ({
    pin: node(`lift_pin_${side}`),
    barrel: node(`lift_barrel_${side}`),
    rod: node(`lift_rod_${side}`),
    piston: node(`lift_piston_${side}`),
  }));
  const tiltRam = {
    barrel: node('tilt_barrel'),
    rod: node('tilt_rod'),
    piston: node('tilt_piston'),
  };

  const wm = new THREE.Matrix4(), wq = new THREE.Quaternion(), we = new THREE.Euler(0, 0, 0, 'YXZ');
  const wv = new THREE.Vector3(), ws = new THREE.Vector3(1, 1, 1);
  const up = new THREE.Vector3(0, 1, 0), axis = new THREE.Vector3(), tmp = new THREE.Vector3();

  const aimRam = (barrel: THREE.Object3D, rod: THREE.Object3D, piston: THREE.Object3D, endPos: THREE.Vector3, netBarrel: number) => {
    rod.position.copy(endPos);
    axis.subVectors(rod.position, barrel.position);
    piston.scale.y = axis.length() - netBarrel;
    barrel.quaternion.setFromUnitVectors(up, axis.normalize());
    rod.quaternion.copy(barrel.quaternion);
  };

  const pose = (rot: number, steer: number, lift: number, tilt: number, night = 0, braking = false) => {
    front.rotation.y = steer * 0.9;
    front.updateMatrix();

    const roll = rot * (LOADER_SIM_WHEEL_R / LOADER_WHEEL_R);
    we.set(roll, 0, 0);
    wq.setFromEuler(we);
    for (let i = 0; i < LOADER_WHEELS.length; i++) {
      const slot = LOADER_WHEELS[i];
      wv.set(slot.x, slot.y, slot.z);
      wm.compose(wv, wq, ws);
      if (slot.front) wm.premultiply(front.matrix);
      wheels.setMatrixAt(i, wm);
    }
    wheels.instanceMatrix.needsUpdate = true;

    for (const { pin, barrel, rod, piston } of steerRams) {
      tmp.copy(pin.position).applyMatrix4(front.matrix);
      aimRam(barrel, rod, piston, tmp, STEER_BARREL_NET);
    }

    const armsRx = 0.45 - lift * 1.15;
    const bucketRx = -armsRx - tilt * 0.9 + 0.1;
    arms.rotation.x = armsRx;
    bucket.rotation.x = bucketRx;
    arms.updateMatrix();

    for (const { pin, barrel, rod, piston } of liftRams) {
      tmp.copy(pin.position).applyMatrix4(arms.matrix);
      aimRam(barrel, rod, piston, tmp, LIFT_BARREL_NET);
    }

    // Exact 2-circle Z-bar linkage in arms local plane
    const cosB = Math.cos(bucketRx), sinB = Math.sin(bucketRx);
    const Dy = D_PIN_Y * cosB - D_PIN_Z * sinB;
    const Dz = BUCKET_Z + D_PIN_Y * sinB + D_PIN_Z * cosB;
    const vy = Dy - BELL_Y, vz = Dz - BELL_Z;
    const d = Math.hypot(vy, vz);
    const a = (L_LOW * L_LOW - L_LINK * L_LINK + d * d) / (2 * d);
    const h = Math.sqrt(Math.max(0, L_LOW * L_LOW - a * a));
    const my = BELL_Y + (a * vy) / d, mz = BELL_Z + (a * vz) / d;
    const p1y = my - (h * vz) / d, p1z = mz + (h * vy) / d;
    const p2y = my + (h * vz) / d, p2z = mz - (h * vy) / d;
    const Ey = p1y < p2y ? p1y : p2y;
    const Ez = p1y < p2y ? p1z : p2z;

    const bellRx = Math.atan2(-(Ez - BELL_Z), -(Ey - BELL_Y));
    bell.rotation.x = bellRx;
    zlink.position.set(0, Ey, Ez);
    zlink.rotation.x = -Math.atan2(Dy - Ey, Dz - Ez);

    const Uy = BELL_Y + L_UP * Math.cos(bellRx);
    const Uz = BELL_Z + L_UP * Math.sin(bellRx);
    tmp.set(0, Uy, Uz).applyMatrix4(arms.matrix);
    aimRam(tiltRam.barrel, tiltRam.rod, tiltRam.piston, tmp, TILT_BARREL_NET);

    headlight.emissiveIntensity = night * 2.2;
    headlightCab.emissiveIntensity = night * 2.2;
    tail.emissiveIntensity = braking ? 1.6 : night * 0.9;
    beacon.emissiveIntensity = 0.6 + night;
  };
  pose(0, 0, 0.1, 0.2);

  return { root, front, arms, bucket, bell, zlink, mouth, wheel, wheels, pose };
}

export const loaderAsset = vehicleLods('loader', bindLoaderAsset);
