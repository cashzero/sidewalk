import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { WORKER_JOINTS as J, workerBodyGeometries, workerVestMap, type WorkerLod } from './worker.ts';

type Point = [number, number, number];
type Pair = [Point, Point];
type CrewRole = 'operator' | 'driver' | 'rider';

interface WorkerSeat {
  at: Point;
  scale: number;
  grips: Pair;
  role?: CrewRole;
  feet?: Pair;
  hat?: number;
  lean?: number;
  nearLod?: WorkerLod;
}

const skin = 0xd6a882;
const uniform = 0x263751;
const workerColors = { torso: 0xf3e33a, sleeves: 0xf3e33a, arms: skin, head: skin, pants: 0x2c3440, boot: 0x3a2a1c, hat: 0xf2f2ee };
const roadColors = { ...workerColors, torso: 0x57677c, sleeves: 0x57677c, boot: 0x282626, hat: 0 };

function workerRig(lod: WorkerLod, colors: typeof workerColors, reflective: boolean) {
  const root = new THREE.Group();
  const parts = workerBodyGeometries();
  const part = (key: keyof typeof parts, parent: THREE.Object3D, color: number, x = 0, y = 0) => {
    const mesh = new THREE.Mesh(parts[key][lod], new THREE.MeshStandardMaterial({
      color, roughness: key === 'hat' ? .35 : .75,
      vertexColors: key === 'head' && lod === 0,
      map: key === 'torso' && reflective && lod === 0 ? workerVestMap() : null,
    }));
    mesh.name = key;
    mesh.position.set(x, y, 0);
    mesh.castShadow = mesh.receiveShadow = true;
    parent.add(mesh);
    return mesh;
  };
  const hip = part('pelvis', root, colors.pants, 0, J.hipY);
  const torso = part('torso', hip, colors.torso, 0, J.torsoY);
  const head = part('head', torso, colors.head, 0, J.neckY);
  if (colors.hat) part('hat', head, colors.hat);
  const limbs = [-1, 1].map((side) => {
    const shoulder = part('upperArm', torso, colors.sleeves, side * J.shoulderX, J.shoulderY);
    const elbow = part('forearm', shoulder, colors.arms, 0, -J.elbow);
    const thigh = part('thigh', hip, colors.pants, side * J.thighX, J.thighY);
    const knee = part('shin', thigh, colors.pants, 0, -J.knee);
    const boot = part('boot', knee, colors.boot, 0, -J.ankle);
    return { shoulder, elbow, thigh, knee, boot };
  });
  return { root, hip, torso, head, limbs };
}

export function gateGuard() {
  const rig = workerRig(0, { ...workerColors, torso: 0xc8e03a, sleeves: uniform, arms: uniform, pants: uniform, hat: uniform }, true);
  const { shoulder, elbow } = rig.limbs[1];
  rig.hip.position.y = J.knee + J.ankle + J.sole - J.thighY;
  for (const [i, arm] of rig.limbs.entries()) arm.shoulder.rotation.z = i === 0 ? -.12 : .12;
  return { root: rig.root, shoulder, elbow };
}

/** Bend the joint towards the given pole, with the end of the limb reaching the control or footrest. */
function reach(first: THREE.Object3D, second: THREE.Object3D, target: THREE.Vector3, pole: THREE.Vector3, a: number, b: number) {
  const axis = target.sub(first.position);
  const d = THREE.MathUtils.clamp(axis.length(), Math.abs(a - b) + .001, a + b - .001);
  axis.normalize();
  const along = (a * a - b * b + d * d) / (2 * d);
  pole.addScaledVector(axis, -pole.dot(axis)).normalize();
  const bend = axis.clone().multiplyScalar(along).addScaledVector(pole, Math.sqrt(a * a - along * along));
  const down = new THREE.Vector3(0, -1, 0);
  first.quaternion.setFromUnitVectors(down, bend.clone().normalize());
  const lower = axis.multiplyScalar(d).sub(bend).normalize().applyQuaternion(first.quaternion.clone().invert());
  second.quaternion.setFromUnitVectors(down, lower);
}

const crewMaterial = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: .72 });
const reflectiveMaterial = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: .72, map: workerVestMap() });

export function seatedWorker(seat: WorkerSeat, lod: WorkerLod) {
  const role = seat.role ?? 'operator';
  const protective = role === 'operator';
  const colors = protective ? { ...workerColors, hat: seat.hat ?? workerColors.hat } : roadColors;
  const rig = workerRig(lod, colors, protective);
  rig.hip.position.y = .115;
  rig.torso.rotation.x = seat.lean ?? (role === 'rider' ? .42 : role === 'driver' ? .12 : .04);
  rig.head.rotation.x = -rig.torso.rotation.x;
  if (role === 'rider') {
    const helmet = new THREE.Mesh(new THREE.SphereGeometry(.139, lod === 2 ? 7 : 10, lod === 2 ? 4 : 6).scale(1, 1.12, 1.05),
      new THREE.MeshStandardMaterial({ color: 0xe7e1d2 }));
    helmet.position.set(0, .137, .007);
    const visor = new THREE.Mesh(new THREE.SphereGeometry(.139, lod === 2 ? 5 : 8, 2, Math.PI * .19, Math.PI * .62, 1.27, .62).scale(1, 1.12, 1.05),
      new THREE.MeshStandardMaterial({ color: 0x253341 }));
    visor.position.set(0, .137, .028);
    rig.head.add(helmet, visor);
  }
  rig.root.updateMatrixWorld(true);
  const local = (point: Point) => new THREE.Vector3(...point).sub(new THREE.Vector3(...seat.at)).divideScalar(seat.scale);
  for (const [i, { shoulder, elbow, thigh, knee, boot }] of rig.limbs.entries()) {
    const side = i === 0 ? -1 : 1;
    reach(shoulder, elbow, rig.torso.worldToLocal(local(seat.grips[i])), new THREE.Vector3(side * .56, -1, 0), J.elbow, J.wrist);
    const foot = seat.feet ? local(seat.feet[i]) : new THREE.Vector3(side * .11, -.35, .48);
    reach(thigh, knee, rig.hip.worldToLocal(foot), new THREE.Vector3(side * .10, 0, 1), J.knee, J.ankle);
    boot.quaternion.copy(thigh.quaternion).multiply(knee.quaternion).invert();
  }
  rig.root.updateMatrixWorld(true);

  // Drivers stay seated, so bake their pose into one shared mesh per vehicle template.
  const geometries: THREE.BufferGeometry[] = [];
  rig.root.traverse((part) => {
    if (!(part instanceof THREE.Mesh)) return;
    const geometry = (part.geometry.index ? part.geometry.toNonIndexed() : part.geometry.clone()).applyMatrix4(part.matrixWorld);
    const count = geometry.attributes.position.count;
    const tint = part.material.color as THREE.Color;
    const color = geometry.attributes.color;
    const colors = new Float32Array(count * 3);
    const uv = geometry.attributes.uv;
    for (let i = 0; i < count; i++) {
      colors[i * 3] = tint.r * (color?.getX(i) ?? 1);
      colors[i * 3 + 1] = tint.g * (color?.getY(i) ?? 1);
      colors[i * 3 + 2] = tint.b * (color?.getZ(i) ?? 1);
      // Sample the white centre of the tape for parts without a vest texture.
      if (!part.material.map) uv.setXY(i, .5, 14.5 / 64);
    }
    geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geometries.push(geometry);
    part.material.dispose();
  });
  const result = new THREE.Mesh(mergeGeometries(geometries)!, protective && lod === 0 ? reflectiveMaterial : crewMaterial);
  result.name = 'vehicle-worker';
  result.userData.noGrime = true;
  result.position.set(...seat.at);
  result.scale.setScalar(seat.scale);
  result.castShadow = result.receiveShadow = true;
  return result;
}

export function mountVehicleCrew(scene: THREE.Object3D, level: WorkerLod) {
  scene.traverse((part) => {
    const raw = part.userData.workerSeat;
    if (typeof raw !== 'string') return;
    const seat = JSON.parse(raw) as WorkerSeat;
    if (level === 2 && seat.role !== 'rider') return;
    const lod = level === 0 ? seat.nearLod ?? (seat.role === 'driver' || seat.role === 'rider' ? 1 : 0) : 2;
    part.add(seatedWorker(seat, lod));
  });
}
