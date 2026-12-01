import * as THREE from 'three';
import { box, cyl, mat } from '../kit.ts';

export function mixerWashPose(seconds: number) {
  const r = THREE.MathUtils.smoothstep;
  return {
    deployment: r(seconds, 3.05, 3.8) * (1 - r(seconds, 7, 7.9)),
    spray: r(seconds, 3.7, 4.1) * (1 - r(seconds, 5.55, 5.92)),
    drain: r(seconds, 4.75, 5.18) * (1 - r(seconds, 6.65, 7)),
  };
}

/** Rinse jet into the drum, followed by slurry returning to a tray on the truck. */
export function mixerWash() {
  const root = new THREE.Group();
  root.name = 'mixer_drum_wash';
  const washWater = mat({ color: 0x80bfd9, rough: 0.24 });
  const slurryMat = mat({ color: 0x9ca395, rough: 0.53 });
  const grey = mat({ color: 0x606e67, rough: 0.62, metal: 0.28 });
  const pan = new THREE.Group();
  const centre = -4.17, y = 1.72;
  pan.add(box(0.64, 0.12, 0.34, grey, { y, z: centre }));
  for (const side of [-1, 1]) {
    pan.add(box(0.055, 0.16, 0.36, grey, { x: side * 0.34, y: y + 0.11, z: centre }));
    pan.add(box(0.62, 0.16, 0.035, grey, { y: y + 0.11, z: centre + side * 0.185 }));
  }
  const pool = box(0.60, 0.024, 0.326, slurryMat, { y: y + 0.084, z: centre });
  pan.add(pool);
  const sprayer = cyl(0.048, 0.048, 0.37, grey, { x: -0.41, y: 3.16, z: -3.61, rx: 0.48, seg: 7 });
  const geometry = new THREE.CylinderGeometry(0.058, 0.076, 1, 8);
  const jets = [new THREE.Mesh(geometry, washWater), new THREE.Mesh(geometry, slurryMat),
                new THREE.Mesh(geometry, slurryMat), new THREE.Mesh(geometry, slurryMat)];
  root.add(pan, sprayer, ...jets);
  root.traverse((o) => o.raycast = () => {});
  const up = new THREE.Vector3(0, 1, 0), axis = new THREE.Vector3();
  const nozzle = new THREE.Vector3(-0.37, 3.30, -3.57), receiver = new THREE.Vector3(0, y + 0.13, centre);
  return {
    root,
    update(seconds: number, time: number, inlet: THREE.Vector3, feed: THREE.Vector3, lip: THREE.Vector3) {
      const { deployment, spray, drain } = mixerWashPose(seconds);
      pan.position.y = (deployment - 1) * 0.14;
      sprayer.rotation.z = (1 - deployment) * 1.04;
      pool.visible = seconds > 5.1 && deployment > 0;
      pool.position.y = y + 0.082 + 0.056 * THREE.MathUtils.smoothstep(seconds, 5.1, 6.8);
      const paths = [[nozzle, inlet, spray], [inlet, feed, drain], [feed, lip, drain], [lip, receiver, drain]] as const;
      for (const [i, [a, b, rate]] of paths.entries()) {
        const m = jets[i];
        m.visible = rate > 0.02;
        if (!m.visible) continue;
        const d = axis.subVectors(b, a).length();
        const pulse = Math.sqrt(rate) * (0.66 + 0.12 * Math.sin(time * 24 - i));
        m.position.copy(a).lerp(b, 0.5);
        m.quaternion.setFromUnitVectors(up, axis.normalize());
        m.scale.set(pulse, d + 0.010, pulse);
      }
    },
  };
}
