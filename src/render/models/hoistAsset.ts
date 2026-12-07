import * as THREE from 'three';
import { HOIST } from '../../sim/hoistGeometry.ts';
import { vehicleLods } from './vehicleAsset.ts';

export const HOIST_BRIDGE = 3.35;
export const HOIST_GATE = { setback: .14, half: 1.18 };
export const HOIST_LOD_SPAN = 2.4;
const { smoothstep } = THREE.MathUtils;
const sides = ['left', 'right'] as const;
const up = new THREE.Vector3(0, 1, 0);

export function hoistAngles(doors: number) {
  return { landing: Math.PI / 2 * smoothstep(doors, 0, .45), car: Math.PI / 2 * smoothstep(doors, .45, 1) };
}

export function bindHoistAsset(scene: THREE.Object3D) {
  const node = (name: string) => {
    const part = scene.getObjectByName(name);
    if (!part) throw new Error(`Hoist model is missing ${name}`);
    return part;
  };
  const root = node('hoist'), car = node('car'), sill = node('car_sill');
  const hinges = sides.map((side) => node(`car_${side}`));
  const templates = node('templates');
  const source = (name: string) => {
    const mesh = templates.getObjectByName(name);
    if (!(mesh instanceof THREE.Mesh) || Array.isArray(mesh.material)) throw new Error(`Invalid hoist module ${name}`);
    return mesh;
  };
  const segment = source('mast_segment'), platform = source('landing_platform'), tie = source('mast_tie');
  const gateSources = sides.map((side) => source(`landing_${side}`));
  templates.removeFromParent();
  root.traverse((o) => {
    if (o instanceof THREE.Mesh) { o.castShadow = true; o.receiveShadow = true; }
  });

  const matrix = new THREE.Matrix4(), rotation = new THREE.Quaternion();
  const position = new THREE.Vector3(), scale = new THREE.Vector3(1, 1, 1);
  const instance = (mesh: THREE.Mesh, count: number) => {
    const model = new THREE.InstancedMesh(mesh.geometry, mesh.material, Math.max(1, count));
    model.count = count;
    model.name = mesh.name;
    model.castShadow = true;
    model.receiveShadow = true;
    model.frustumCulled = false;
    return model;
  };
  let floors: readonly number[] = [];
  let modules: THREE.InstancedMesh[] = [];
  let gates: THREE.InstancedMesh[] = [];
  let lastFloor = -1, lastAngle = 0;
  const gateMatrix = (floor: number, angle: number) => {
    for (const [side, gate] of gates.entries()) {
      const sign = side === 0 ? -1 : 1;
      position.set(HOIST.landingEndX - HOIST_GATE.setback, floors[floor], sign * HOIST_GATE.half);
      rotation.setFromAxisAngle(up, sign * angle);
      scale.setScalar(1);
      gate.setMatrixAt(floor, matrix.compose(position, rotation, scale));
      gate.instanceMatrix.needsUpdate = true;
    }
  };

  return {
    root, car, sill, hinges,
    layout(levels: readonly number[], edge: number, mastSections?: number) {
      for (const m of modules) { m.removeFromParent(); m.dispose(); }
      floors = levels;
      lastFloor = -1;
      lastAngle = 0;
      const bottom = (floors[0] ?? HOIST.groundRise) - HOIST.groundRise, top = floors.at(-1) ?? bottom;
      const count = mastSections && mastSections > 0
        ? mastSections
        : Math.ceil((top - bottom + HOIST.headroom) / HOIST.sectionHeight);
      const tower = instance(segment, count), decks = instance(platform, floors.length);
      const ties = instance(tie, Math.floor((floors.length - 1) / 2));
      gates = gateSources.map((mesh) => instance(mesh, floors.length));
      modules = [tower, decks, ties, ...gates];
      for (const m of modules) m.userData.pickRoot = root.userData.pickRoot ?? root;

      for (let s = 0; s < count; s++) tower.setMatrixAt(s, matrix.makeTranslation(HOIST.mastX, bottom + s * HOIST.sectionHeight, 0));
      for (const [index, y] of floors.entries()) {
        // Start beyond the east edge beam's outer face, whose top is flush with the platform.
        const start = edge + (index === 0 ? .022 : .172);
        const length = HOIST.landingEndX - start;
        matrix.makeScale(length / HOIST_BRIDGE, 1, 1).setPosition(HOIST.landingEndX, y, 0);
        decks.setMatrixAt(index, matrix);
        gateMatrix(index, 0);
        if (index > 0 && index % 2 === 0) {
          matrix.makeScale((HOIST.mastX - edge) / 5.54, 1, 1).setPosition(edge, y, 0);
          ties.setMatrixAt(index / 2 - 1, matrix);
        }
      }
      for (const part of [tower, decks, ties]) part.instanceMatrix.needsUpdate = true;
      root.add(...modules);
    },
    pose(height: number, doors: number) {
      car.position.y = height;
      const floor = doors > 0 ? floors.findIndex((y) => Math.abs(y - height) < .004) : -1;
      const angle = hoistAngles(floor < 0 ? 0 : doors);
      hinges[0].rotation.y = -angle.car;
      hinges[1].rotation.y = angle.car;
      if (lastFloor >= 0 && floor !== lastFloor) gateMatrix(lastFloor, 0);
      if (floor >= 0 && (floor !== lastFloor || angle.landing !== lastAngle)) gateMatrix(floor, angle.landing);
      lastFloor = floor;
      lastAngle = angle.landing;
    },
  };
}

export const hoistAsset = vehicleLods('hoist', bindHoistAsset);
