import * as THREE from 'three';

interface CrawlerTrackLayout {
  axle: number;
  track: number;
  centreY: number;
  ground: number;
  pitch: number;
}

/** Both belts share one draw call. Distance is signed, so a reversing vehicle reverses the belt. */
export function bindCrawlerTracks(root: THREE.Object3D, shoe: THREE.Mesh, gear: THREE.Object3D[], layout: CrawlerTrackLayout) {
  const { axle, track, centreY, ground, pitch } = layout;
  const radius = centreY - ground, straight = 2 * axle, arc = Math.PI * radius;
  const belt = 2 * (straight + arc), count = Math.round(belt / pitch);
  const pads = new THREE.InstancedMesh(shoe.geometry, shoe.material, 2 * count);
  pads.name = 'track_shoes';
  pads.castShadow = true;
  pads.receiveShadow = true;
  pads.frustumCulled = false;
  root.add(pads);
  const lateral = new THREE.Vector3(1, 0, 0);
  const matrix = new THREE.Matrix4(), rotation = new THREE.Quaternion();
  const position = new THREE.Vector3(), scale = new THREE.Vector3(1, 1, 1);
  let lastDistance: number | undefined;
  return {
    pads,
    move(distance: number) {
      if (distance === lastDistance) return;
      lastDistance = distance;
      for (const part of gear) part.rotation.x = distance / radius;
      for (let i = 0; i < count; i++) {
        const d = THREE.MathUtils.euclideanModulo(i * belt / count - distance, belt);
        let angle = 0, y = ground, z: number;
        if (d < straight) {
          z = -axle + d;
        } else if (d < straight + arc) {
          angle = (d - straight) / radius;
          y = centreY - Math.cos(angle) * radius;
          z = axle + Math.sin(angle) * radius;
        } else if (d < 2 * straight + arc) {
          angle = Math.PI;
          y = centreY + radius;
          z = axle - (d - straight - arc);
        } else {
          angle = (d - 2 * straight) / radius;
          y = centreY - Math.cos(angle) * radius;
          z = -axle + Math.sin(angle) * radius;
        }
        rotation.setFromAxisAngle(lateral, -angle);
        for (let side = 0; side < 2; side++) {
          position.set(side === 0 ? -track : track, y, z);
          matrix.compose(position, rotation, scale);
          pads.setMatrixAt(i + side * count, matrix);
        }
      }
      pads.instanceMatrix.needsUpdate = true;
    },
  };
}
