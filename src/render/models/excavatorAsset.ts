import * as THREE from 'three';
import { vehicleLods } from './vehicleAsset.ts';

import { bindCrawlerTracks } from './crawlerTracks.ts';

const ROCKER = 0.51, TIE = 0.64;

export function bindExcavatorAsset(scene: THREE.Object3D) {
  const node = (name: string) => {
    const object = scene.getObjectByName(name);
    if (!object) throw new Error(`Excavator asset is missing ${name}`);
    return object;
  };
  const root = node('carrier'), house = node('house'), boom = node('boom');
  const stick = node('stick'), bucket = node('bucket'), mouth = node('mouth');
  const rocker = node('bucket_rocker'), rockerPin = node('rocker_pin');
  const link = node('bucket_link'), bucketPin = node('bucket_link_pin');
  const beacon = node('beacon');
  const shoe = node('track_shoe');
  if (!(shoe instanceof THREE.Mesh) || Array.isArray(shoe.material)) throw new Error('Excavator shoe has an unsupported mesh');
  node('track_prototype').removeFromParent();
  root.traverse((o) => {
    if (o instanceof THREE.Mesh) {
      o.castShadow = !o.material.transparent;
      o.receiveShadow = !o.material.transparent;
    }
  });
  if (!(beacon instanceof THREE.Mesh) || !('emissiveIntensity' in beacon.material)) {
    throw new Error('Excavator asset is missing the beacon material');
  }
  const lamp = (beacon.material as THREE.MeshStandardMaterial).clone();
  beacon.material = lamp;
  const runningGear = ['left', 'right'].flatMap((side) => [node(`sprocket_${side}`), node(`idler_${side}`)]);
  const tracks = bindCrawlerTracks(root, shoe, runningGear, {
    axle: 1.875, track: 1.25, centreY: 0.475, ground: 0.043, pitch: 0.245,
  });

  const rams = ['boom_left', 'boom_right', 'stick', 'bucket'].map((name) => {
    const barrel = node(`barrel_${name}`), rod = node(`rod_${name}`), piston = node(`piston_${name}`);
    const length = barrel.userData.length;
    if (typeof length !== 'number' || !Number.isFinite(length)) throw new Error(`Excavator ram length is missing for ${name}`);
    return { barrel, rod, piston, length, anchor: name === 'bucket' ? undefined : node(`anchor_${name}`) };
  });
  const up = new THREE.Vector3(0, 1, 0);
  const p = rockerPin.position, q = new THREE.Vector3(), c = new THREE.Vector3();
  const offset = new THREE.Vector3(), end = new THREE.Vector3(), axis = new THREE.Vector3();
  function aim(part: THREE.Object3D, start: THREE.Vector3, finish: THREE.Vector3) {
    part.position.copy(start);
    axis.subVectors(finish, start);
    const length = axis.length();
    part.quaternion.setFromUnitVectors(up, axis.normalize());
    return length;
  }

  return {
    root, bucket, mouth, pads: tracks.pads,
    pose(distance: number, slew: number, lift: number, reach: number, curl: number, night = 0) {
      tracks.move(distance);
      house.rotation.y = slew;
      boom.rotation.x = -lift;
      stick.rotation.x = -reach;
      bucket.rotation.x = curl - 0.6;
      boom.updateMatrix();
      stick.updateMatrix();
      bucket.updateMatrix();
      lamp.emissiveIntensity = 0.6 + night;

      // The rocker is the upper intersection of the two fixed-length links.
      q.copy(bucketPin.position).applyMatrix4(bucket.matrix);
      offset.subVectors(q, p);
      const d = offset.length();
      const along = (ROCKER * ROCKER - TIE * TIE + d * d) / (2 * d);
      const height = Math.sqrt(Math.max(0, ROCKER * ROCKER - along * along));
      c.copy(p).addScaledVector(offset, along / d);
      c.y += offset.z * height / d;
      c.z -= offset.y * height / d;
      aim(rocker, p, c);
      aim(link, c, q);
      for (const { barrel, rod, piston, length, anchor } of rams) {
        if (anchor) end.copy(anchor.position).applyMatrix4(anchor.parent!.matrix);
        else end.copy(c);
        const travel = aim(barrel, barrel.position, end);
        rod.position.copy(end);
        rod.quaternion.copy(barrel.quaternion);
        piston.scale.y = Math.max(0.05, travel - length + 0.06);
      }
    },
  };
}

export const excavatorAsset = vehicleLods('excavator', bindExcavatorAsset);
