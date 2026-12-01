import * as THREE from 'three';
import { bedUnit, UNIT_GEOM } from '../../sim/cargo.ts';
import type { Material } from '../../sim/config.ts';
import { box, mat } from '../kit.ts';

export function truckTieDowns() {
  const root = new THREE.Group();
  root.name = 'transport_tie_downs';
  const webbing = mat({ color: 0xd7a844, rough: 0.82 });
  const steel = mat({ color: 0x56534b, rough: 0.6, metal: 0.4 });
  const strip = new THREE.BoxGeometry(0.026, 1, 0.069);
  const bands: { parts: THREE.Mesh[]; handle: THREE.Group; x: number; y: number; z: number }[] = [];
  const up = new THREE.Vector3(0, 1, 0), axis = new THREE.Vector3();
  const path = Array.from({ length: 4 }, () => new THREE.Vector3());
  const a = new THREE.Vector3();

  return {
    root,
    setCargo(m: Material | undefined, units: number) {
      root.clear(); bands.length = 0;
      if (!m) return;
      const top = new Map<number, ReturnType<typeof bedUnit>>();
      for (let i = 0; i < units; i++) {
        const p = bedUnit(m, i);
        top.set(p.stack, p);
      }
      const u = UNIT_GEOM[m];
      for (const p of top.values()) for (const side of [-1, 1]) {
        const z = p.a + side * u.len * 0.34;
        const handle = new THREE.Group();
        handle.name = 'tie_down_ratchet';
        handle.position.set(1.178, 0.065, z);
        handle.add(box(0.052, 0.18, 0.095, steel, { y: 0.063 }));
        root.add(box(0.097, 0.087, 0.113, steel, { x: 1.16, y: 0.024, z }), handle);
        const parts = Array.from({ length: 3 }, () => new THREE.Mesh(strip, webbing));
        for (const part of parts) {
          part.raycast = () => {};
          part.castShadow = true;
        }
        root.add(...parts);
        bands.push({ parts, handle, x: u.wid / 2 + 0.035, y: p.y + u.h + 0.031, z });
      }
    },
    pose(release: number) {
      const ramp = THREE.MathUtils.smoothstep;
      const unlock = ramp(release, 0, 0.23);
      const retract = ramp(release, 0.26, 0.98) * 3;
      const slack = 0.16 * ramp(release, 0.13, 0.35) * (1 - ramp(release, 0.57, 1));
      for (const { parts, handle, x, y, z } of bands) {
        handle.rotation.z = -1.5 * unlock * (1 - ramp(release, 0.84, 1));
        path[0].set(-1.17, 0.066 + 0.17 * unlock, z);
        path[1].set(-x, y + slack, z);
        path[2].set(x, y + slack * 0.65, z);
        path[3].set(1.174, 0.077, z);
        parts.forEach((part, i) => {
          const progress = THREE.MathUtils.clamp(retract - i, 0, 1);
          part.visible = progress < 0.99;
          if (!part.visible) return;
          const b = path[i + 1];
          a.copy(path[i]).lerp(b, progress);
          axis.subVectors(b, a);
          part.position.copy(a).lerp(b, 0.5);
          part.scale.y = axis.length() + 0.018;
          part.quaternion.setFromUnitVectors(up, axis.normalize());
        });
      }
    },
  };
}
