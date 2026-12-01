import { MathUtils, Mesh, Vector3, type Object3D } from 'three';
import { TRUCK_SOIL_CAP } from '../../sim/config.ts';
import { vehicleLods } from './vehicleAsset.ts';

export const DUMP_BED = {
  hinge: [0, 1.54, -3.77],
  gate: [0, 1.39, -0.34],
  gateRelease: [0.20, 0.61],
  gateSwing: 2.40,
  outlet: [0, 0.15, -0.29],
  hoistBase: [0, 0.64, 1.94],
  hoistPin: [0, -0.27, 4.70],
  floorHeight: 1.645,
  front: 1.60,
  rear: -4.06,
  soilRear: -0.257,
  soilCenter: 2.487,
} as const;

export const DUMP_WHEELS = [
  { z: 2.79, steer: true },
  { z: -1.40, tyreOffsets: [0.616, 1.035] },
  { z: -2.75, tyreOffsets: [0.616, 1.035] },
] as const;

export type DumpBodyRig = {
  bed: Object3D;
  gate: Object3D;
  hoist: Object3D;
  pin: Object3D;
  stages: Object3D[];
  soil: Mesh;
};

const ramRest = 1.05;
const up = new Vector3(0, 1, 0), axis = new Vector3();
const dumpLoadFraction = (payload: number) => MathUtils.clamp(payload / TRUCK_SOIL_CAP, 0, 1);
const soilWidth = (spread: number) => 0.66 + 0.34 * spread;
const roadSoilLength = (spread: number) => 0.48 + 0.52 * spread;

/** Visible surface below a bucket in the loading position, in truck-local metres. */
export function dumpBedSurface(side: number, along: number, payload: number) {
  const fill = dumpLoadFraction(payload), spread = Math.sqrt(fill);
  const x = side / (0.97 * soilWidth(spread));
  const z = (along - DUMP_BED.hinge[2] - DUMP_BED.soilCenter) / (2.745 * roadSoilLength(spread));
  if (payload <= 0.02 || Math.abs(x) >= 1 || Math.abs(z) >= 1) return DUMP_BED.floorHeight;
  const profile = (0.23 + Math.sqrt(1 - x * x)) * Math.cos(z * Math.PI / 2) ** 0.32;
  return DUMP_BED.floorHeight + 0.02 + 1.12 * fill ** 0.59 * profile;
}

export function poseDumpBody(rig: DumpBodyRig, tip: number, payload: number) {
  const { bed, gate, hoist, pin, stages, soil } = rig;
  bed.rotation.x = -0.85 * tip;
  // Swing the tailgate high enough to clear the stockpile as the truck finishes tipping.
  gate.rotation.x = DUMP_BED.gateSwing * MathUtils.smoothstep(tip, ...DUMP_BED.gateRelease);
  bed.updateMatrix();
  axis.copy(pin.position).applyMatrix4(bed.matrix).sub(hoist.position);
  const release = (axis.length() - ramRest) / stages.length;
  hoist.quaternion.setFromUnitVectors(up, axis.normalize());
  for (const [i, stage] of stages.entries()) stage.position.y = ramRest + (i + 1) * release;

  const fill = dumpLoadFraction(payload);
  const height = fill ** 0.59;
  const flow = MathUtils.smoothstep(tip, 0.32, 0.75), spread = Math.sqrt(fill);
  const length = MathUtils.lerp(roadSoilLength(spread), 0.28 + 0.72 * fill, flow);
  const origin = MathUtils.lerp(DUMP_BED.soilCenter, DUMP_BED.soilRear, flow);
  soil.visible = payload > 0.02;
  soil.position.z = (1 - length) * origin;
  soil.scale.x = soilWidth(spread);
  soil.scale.z = length;
  if (soil.morphTargetInfluences) soil.morphTargetInfluences[0] = height;
  else soil.scale.y = height;
}

export function bindDumpTruckAsset(scene: Object3D) {
  const node = (name: string) => {
    const object = scene.getObjectByName(name);
    if (!object) throw new Error(`Dump truck asset is missing ${name}`);
    return object;
  };
  const root = node('carrier'), wheel = node('wheel'), outlet = node('soil_outlet'), soil = node('bed_soil');
  if (!(wheel instanceof Mesh) || Array.isArray(wheel.material)) throw new Error('Dump truck wheel must use one material');
  if (!(soil instanceof Mesh) || !soil.morphTargetInfluences?.length) throw new Error('Dump truck soil mesh is missing its load shape');
  node('wheel_prototype').removeFromParent();
  root.traverse((o) => {
    if (o instanceof Mesh) {
      o.castShadow = !o.material.transparent;
      o.receiveShadow = !o.material.transparent;
    }
  });
  soil.raycast = () => {};
  const body: DumpBodyRig = {
    bed: node('dump_bed'), gate: node('tailgate'), hoist: node('hoist'), pin: node('hoist_pin'),
    stages: [1, 2, 3, 4].map((i) => node(`hoist_stage_${i}`)), soil,
  };
  return { root, wheel, outlet, body };
}

export const dumpTruckAsset = vehicleLods('dump-truck', bindDumpTruckAsset);
