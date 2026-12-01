import * as THREE from 'three';
import { PILE_RIG, soldierPileTop } from '../../sim/pileRigGeometry.ts';
import { bindCrawlerTracks } from './crawlerTracks.ts';
import { vehicleLods } from './vehicleAsset.ts';

export const PILE_TRACK = { axle: 1.92, track: 1.24, centreY: 0.49, ground: 0.043, pitch: 0.245 };
const { pivotY, pivotZ, reach, fold, extension } = PILE_RIG;
const TOOL_Z = reach - pivotZ;
const BARREL = 1.18;
const up = new THREE.Vector3(0, 1, 0);
const lateral = new THREE.Vector3(1, 0, 0);
const { lerp, smoothstep } = THREE.MathUtils;
const ease = (a: number, b: number, f: number) => smoothstep(f, a, b);

export interface PileRigPose {
  distance: number;
  swing: number;
  mast: number;
  feed: number;
  spin: number;
  progress: number;
  hammer: boolean;
  night: number;
  aim?: { x: number; z: number; ground: number; weight: number };
}

export function bindPileRigAsset(scene: THREE.Object3D) {
  const node = (name: string) => {
    const o = scene.getObjectByName(name);
    if (!o) throw new Error(`Pile rig asset is missing ${name}`);
    return o;
  };
  const root = node('carrier'), house = node('house'), mast = node('mast');
  const inner = node('mast_extension'), rotary = node('rotary'), cross = node('cross_slide');
  const auger = node('auger'), kelly = node('kelly'), hammer = node('hammer'), sheave = node('hoist_sheave');
  const shoe = node('track_shoe'), beacon = node('beacon');
  if (!(shoe instanceof THREE.Mesh) || Array.isArray(shoe.material)) throw new Error('Invalid piling rig track shoe');
  if (!(beacon instanceof THREE.Mesh) || !('emissiveIntensity' in beacon.material)) throw new Error('Invalid piling rig beacon');
  const lamp = (beacon.material as THREE.MeshStandardMaterial).clone();
  beacon.material = lamp;
  node('track_prototype').removeFromParent();
  const gear = ['left', 'right'].flatMap((side) => [node(`sprocket_${side}`), node(`idler_${side}`)]);
  const rams = ['left', 'right'].map((side) => ({
    base: node(`ram_base_${side}`), rod: node(`ram_rod_${side}`), pin: node(`ram_pin_${side}`),
  }));
  root.traverse((o) => {
    if (o instanceof THREE.Mesh) {
      o.castShadow = !o.material.transparent;
      o.receiveShadow = !o.material.transparent;
    }
  });
  const tracks = bindCrawlerTracks(root, shoe, gear, PILE_TRACK);
  const inverse = new THREE.Quaternion(), plumb = new THREE.Quaternion();
  const localUp = new THREE.Vector3(), correction = new THREE.Vector3(), v = new THREE.Vector3();

  return {
    root, auger, hammer, sheave, pads: tracks.pads,
    pose(p: PileRigPose) {
      tracks.move(p.distance);
      house.rotation.y = p.swing;
      mast.position.set(0, pivotY, pivotZ);
      mast.quaternion.setFromAxisAngle(lateral, fold * (1 - ease(0, 0.78, p.mast)));
      inner.position.y = extension * ease(0.78, 1, p.mast);
      const { aim, progress } = p;
      const fit = ease(0.78, 1, p.mast) * (aim?.weight ?? 0);
      if (aim && fit > 0) {
        house.getWorldQuaternion(inverse).invert();
        plumb.setFromUnitVectors(up, localUp.copy(up).applyQuaternion(inverse));
        mast.quaternion.slerp(plumb, fit);
        correction.set(0, 0, TOOL_Z);
        mast.localToWorld(correction);
        v.set(aim.x - correction.x, 0, aim.z - correction.z).applyQuaternion(inverse).clampLength(0, .60);
        mast.position.addScaledVector(v, fit);
      }
      const parked = p.hammer ? 0 : ease(.50, .52, progress) * (1 - ease(.975, 1, progress));
      // Clear the casing before shifting the gearbox and auger aside for the winch.
      const parkX = -.84 * parked;
      let tip = lerp(.68, 0, ease(.78, 1, p.mast));
      if (aim && fit > 0) {
        let y: number;
        if (p.hammer) {
          y = soldierPileTop(progress) + .04 * (0.5 + 0.5 * Math.sin(p.spin * 12));
        } else if (progress < .12) {
          y = aim.ground + lerp(2.25, .12, ease(0, .12, progress));
        } else {
          const bore = lerp(.12, -.43 + 1.42 * ease(.15, .87, p.feed), ease(.12, .14, progress));
          y = aim.ground + lerp(bore, 2.25, ease(.45, .50, progress));
        }
        // Solve along the leader rather than moving the drill off its rails on sloped ground.
        const zero = mast.localToWorld(v.set(parkX, 0, TOOL_Z)).y;
        const rise = mast.localToWorld(v.set(parkX, 1, TOOL_Z)).y - zero;
        tip = lerp(tip, (y - zero) / Math.max(.65, rise), fit);
      }
      auger.visible = !p.hammer;
      hammer.visible = p.hammer;
      auger.position.set(parkX, tip, TOOL_Z);
      auger.rotation.y = p.spin;
      hammer.position.set(0, tip, TOOL_Z);
      const driveY = Math.max(-.15, tip + 1.97);
      rotary.position.set(parkX, driveY, 0);
      cross.position.y = driveY;
      cross.scale.x = -parkX + .07;
      cross.visible = parked > .01;
      kelly.position.set(parkX, tip + (p.hammer ? 1.05 : 1.31), TOOL_Z);
      kelly.rotation.y = p.hammer ? 0 : p.spin;
      kelly.scale.y = driveY - .16 - kelly.position.y;

      for (const { base, rod, pin } of rams) {
        house.worldToLocal(pin.getWorldPosition(rod.position));
        v.subVectors(rod.position, base.position);
        rod.scale.y = Math.max(.06, v.length() - BARREL + .03);
        base.quaternion.setFromUnitVectors(up, v.normalize());
        rod.quaternion.copy(base.quaternion);
      }
      lamp.emissiveIntensity = .55 + p.night;
    },
  };
}

export const pileRigAsset = vehicleLods('pile-rig', bindPileRigAsset);
