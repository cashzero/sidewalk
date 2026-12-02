import * as THREE from 'three';
import { vehicleLods, type VehicleLod } from './vehicleAsset.ts';

export const CITY_TRAFFIC_LOD = { enter: 36, leave: 48 };
export const CITY_TRAFFIC_TYPES = ['sedan', 'suv', 'taxi', 'van', 'bus', 'motorcycle'] as const;
export const CITY_TRAFFIC_LENGTHS = [4.57, 4.60, 4.57, 4.98, 10.54, 2.08] as const;

export function bindCityTrafficAsset(scene: THREE.Object3D) {
  const node = (name: string) => {
    const part = scene.getObjectByName(name);
    if (!part) throw new Error(`City traffic asset is missing ${name}`);
    return part;
  };
  const mesh = (name: string) => {
    const part = node(name);
    if (!(part instanceof THREE.Mesh) || !(part.material instanceof THREE.MeshStandardMaterial)) {
      throw new Error(`City traffic asset has an invalid ${name} mesh`);
    }
    return part as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
  };

  const root = node('vehicle');
  const wheel = mesh('wheel');
  node('templates').removeFromParent();
  const axleSlots = root.children.filter((part) => /^(front|rear)_\d+$/.test(part.name)).sort((a, b) => a.name.localeCompare(b.name));
  if (!axleSlots.length) throw new Error('City traffic asset is missing wheel pivots');
  const slots = axleSlots.map(({ name, position: { x, y, z } }) => ({
    x, y, z, sx: 1, steer: name.startsWith('front_'), flipped: x < 0,
  }));
  const steering = root.getObjectByName('steering');
  const [paint, head, tail] = ['paint', 'headlight', 'tail'].map((name) => {
    const part = mesh(name);
    part.material = part.material.clone();
    return part.material;
  });

  root.traverse((part) => {
    if (!(part instanceof THREE.Mesh)) return;
    const opaque = !part.material.transparent;
    part.castShadow = opaque;
    part.receiveShadow = opaque;
  });
  const glazing = root.getObjectByName('glass');
  if (glazing instanceof THREE.Mesh && glazing.material.transparent) glazing.material.depthWrite = false;

  return {
    root, wheel, slots, paint,
    dispose() { paint.dispose(); head.dispose(); tail.dispose(); },
    pose(steer: number, night: number, braking: boolean) {
      if (steering) steering.rotation.y = steer;
      head.emissiveIntensity = night * 2.2;
      tail.emissiveIntensity = braking ? 2.8 : night * 0.85;
    },
  };
}

const loaders = CITY_TRAFFIC_TYPES.map((style) => vehicleLods(`city-${style}`, bindCityTrafficAsset, true));
export const cityTrafficAsset = (variant: number, level: VehicleLod) => (loaders[variant] ?? loaders[0])(level);
