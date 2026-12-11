import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { M, mat, box, cyl, grp, bakeGrime, PAL, TEX, profileGeo, boxGeo, freeze, flattenStatic, ScreenRope, dedupeMaterial } from '../kit.ts';
import { partObject, partHookRig } from './craneParts.ts';
import { bedPartSlot, PART_CODE0, type PartKind } from '../../sim/craneGeometry.ts';
import type { World } from '../../sim/world.ts';
import type { CityCar, PumpTruck } from '../../sim/agents/trucks.ts';
import { pumpPipeline } from './pumpPipeline.ts';
import type { Entity } from '../../sim/entity.ts';
import { PUMP_L, PUMP_OUTLET_DROP, type Mixer } from '../../sim/agents/trucks.ts';
import { MATERIALS, type Material } from '../../sim/config.ts';
import { SCAFFOLD_MAT_CODE, type CraneLoadMat } from '../../sim/agents/cranes.ts';
import { BED, UNIT_GEOM, bedUnit, padUnit, stageUnit } from '../../sim/cargo.ts';
import { mobileCraneAsset, mobileCraneOutriggers } from './mobileCraneAsset.ts';
import { concretePumpAsset, pumpHoseExtend, pumpSupportPose } from './concretePumpAsset.ts';
import { flatbedAsset, flatbedGateAngle } from './flatbedAsset.ts';
import { vehicleLodInstance, type VehicleDetail, type VehicleLod } from './vehicleAsset.ts';
import { mixerWash } from './mixerWash.ts';
import { MIXER_CHUTE, mixerAsset, poseMixerChute } from './mixerAsset.ts';
import { truckTieDowns } from './truckTieDowns.ts';
import { cargoSlings } from './cargoSling.ts';
import { DUMP_BED, DUMP_WHEELS, dumpTruckAsset, poseDumpBody, type DumpBodyRig } from './dumpTruckAsset.ts';
import { cityTrafficAsset } from './cityTrafficAsset.ts';
import { seatedWorker } from './workerCrew.ts';

export interface Model {
  root: THREE.Group;
  update(e: Entity, a: number, time: number, night: number): void;
  dispose?: () => void;
  hook?: () => THREE.Vector3 | null;
  /** World position of a bucket's mouth (where poured material leaves it). */
  mouth?: () => THREE.Vector3;
  bucketTooth?: (i: number, position: THREE.Vector3) => THREE.Vector3;
  /** World position where a tipping truck discharges soil. */
  soilOutlet?: () => THREE.Vector3;
  pipeline?: (w: World, e: PumpTruck, a: number, time: number) => void;
  extra?: THREE.Object3D[];
}
export const lj = (e: Entity, i: number, a: number) => (e.pj[i] ?? e.j[i] ?? 0) + ((e.j[i] ?? 0) - (e.pj[i] ?? e.j[i] ?? 0)) * a;
export const lja = (e: Entity, i: number, a: number) => {
  const p = e.pj[i] ?? e.j[i] ?? 0, c = e.j[i] ?? 0;
  let d = c - p; d = Math.atan2(Math.sin(d), Math.cos(d));
  return p + d * a;
};

// ------------------------------------------------------------------ wheels & cabs
const wheelCache = new Map<string, THREE.BufferGeometry>();
let wheelMat: THREE.MeshStandardMaterial | null = null;
/** Wheel as ONE mesh (tyre, tread blocks, rim, hub, lugs coloured per vertex). */
export function wheel(r: number, w: number, rimColor = PAL.steel): THREE.Group {
  const key = `${r}_${w}_${rimColor}`;
  let geo = wheelCache.get(key);
  if (!geo) {
    const parts: [THREE.BufferGeometry, number][] = [];
    const cylX = (rad: number, len: number, seg: number) => new THREE.CylinderGeometry(rad, rad, len, seg).rotateZ(Math.PI / 2);
    parts.push([cylX(r, w, 22), 0x1d1f22]);
    for (let k = 0; k < 12; k++) { const a = (k / 12) * Math.PI * 2; parts.push([new THREE.BoxGeometry(w * 0.98, r * 0.11, r * 0.17).rotateX(-a).translate(0, Math.cos(a) * r, Math.sin(a) * r), 0x17181a]); }
    parts.push([cylX(r * 0.58, w + 0.02, 14), rimColor]);
    parts.push([cylX(r * 0.2, w + 0.06, 8), 0x2b2e33]);
    for (let k = 0; k < 5; k++) { const a = (k / 5) * Math.PI * 2; parts.push([new THREE.BoxGeometry(w + 0.04, 0.06, 0.06).translate(0, Math.cos(a) * r * 0.38, Math.sin(a) * r * 0.38), 0x2b2e33]); }
    const geos = parts.map(([g, c]) => {
      const n = g.toNonIndexed(); const col = new THREE.Color(c).convertSRGBToLinear();
      const arr = new Float32Array(n.attributes.position.count * 3);
      for (let q = 0; q < arr.length; q += 3) { arr[q] = col.r; arr[q + 1] = col.g; arr[q + 2] = col.b; }
      n.setAttribute('color', new THREE.BufferAttribute(arr, 3));
      return n;
    });
    geo = mergeGeometries(geos, false)!;
    wheelCache.set(key, geo);
  }
  wheelMat ??= new THREE.MeshStandardMaterial({ color: 0xffffff, vertexColors: true, roughness: 0.75, metalness: 0.25 });
  const g = new THREE.Group();
  const m = new THREE.Mesh(geo, wheelMat); m.castShadow = true; m.receiveShadow = true; m.name = 'wheelMesh';
  g.add(m);
  return g;
}
/** The procedural cab uses the same seated worker while its GLB loads. */
export function operator(hat = 0xf2f2ee, scale = .83) {
  return seatedWorker({ at: [0, 0, 0], scale, grips: [[-.14, .28, .41], [.14, .28, .41]], hat }, 1);
}
let _glassT: THREE.Material | null = null;
/** See-through cab glass (the operator inside is visible). */
export const glassT = () => _glassT ?? (_glassT = new THREE.MeshStandardMaterial({ color: 0x3a4e5c, roughness: 0.05, metalness: 0.2, transparent: true, opacity: 0.38, depthWrite: false }));

export function cab(w: number, h: number, l: number, paint: THREE.Material, opts: { roofLight?: boolean; z: number; y: number }) {
  const mm = M();
  const g = new THREE.Group(); g.position.set(0, opts.y, opts.z);
  // hollow cab: lower body, rear wall, roof and corner pillars around a window band, a driver inside
  const sill = h * 0.52, roofT = 0.14, band = h - sill - roofT;
  g.add(box(w, sill, l, paint, { y: sill / 2, r: 0.1 }));
  g.add(box(w, roofT, l, paint, { y: h - roofT / 2, r: 0.06 }));
  g.add(box(w, band, 0.12, paint, { y: sill + band / 2, z: -l / 2 + 0.06 }));
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) g.add(box(0.1, band, 0.1, paint, { x: sx * (w / 2 - 0.05), y: sill + band / 2, z: sz * (l / 2 - 0.05) }));
  g.add(box(w * 0.9, 0.12, 0.3, mm.dark, { y: sill + 0.05, z: l / 2 - 0.25 }));          // dashboard
  g.add(box(0.5, 0.12, 0.45, mm.dark, { x: -w * 0.24, y: sill - 0.24, z: -l * 0.08 }));  // seat
  const driver = operator(undefined, Math.min(.83, (band + .15) / .995));
  driver.position.set(-w * 0.24, sill - 0.18, -l * 0.08); g.add(driver);
  const gl = glassT();
  g.add(box(w - 0.12, band, 0.03, gl, { y: sill + band / 2, z: l / 2 - 0.02, shadow: false }));
  for (const s of [-1, 1]) g.add(box(0.03, band, l - 0.12, gl, { x: s * (w / 2 - 0.02), y: sill + band / 2, shadow: false }));
  // grille, bumper, lights
  g.add(box(w * 0.7, h * 0.22, 0.05, mm.dark, { y: h * 0.28, z: l / 2 + 0.02 }));
  g.add(box(w * 1.02, 0.22, 0.3, mm.dark, { y: 0.1, z: l / 2 + 0.05, r: 0.05 }));
  for (const s of [-1, 1]) {
    const hl = box(0.34, 0.16, 0.06, mm.lightOn, { x: s * (w / 2 - 0.3), y: h * 0.3, z: l / 2 + 0.03, name: 'headlight' });
    g.add(hl);
    g.add(box(0.06, 0.32, 0.18, mm.dark, { x: s * (w / 2 + 0.18), y: h * 0.72, z: l / 2 - 0.1 })); // mirrors
  }
  g.add(box(w * 0.96, 0.08, l * 0.9, mm.dark, { y: h + 0.04, r: 0.03 }));
  if (opts.roofLight) g.add(box(0.5, 0.12, 0.18, mm.beacon, { y: h + 0.14, z: 0.1, name: 'beacon' }));
  return g;
}
function chassis(len: number, w: number, y: number) {
  const mm = M();
  const g = new THREE.Group();
  for (const s of [-1, 1]) g.add(box(0.18, 0.28, len, mm.dark, { x: s * w * 0.3, y, z: 0 }));
  // fuel tank + side guards
  g.add(cyl(0.3, 0.3, 1.1, mm.steel, { rz: Math.PI / 2, x: w * 0.42, y: y - 0.05, z: 0.6 }));
  g.add(box(0.05, 0.3, len * 0.35, mm.dark, { x: -w * 0.48, y: y - 0.05, z: -0.4 }));
  return g;
}
function tailLights(g: THREE.Object3D, w: number, y: number, z: number) {
  for (const s of [-1, 1]) g.add(box(0.28, 0.14, 0.05, M().tail, { x: s * (w / 2 - 0.25), y, z, name: 'tail' }));
}
interface WheelSlot { x: number; y: number; z: number; steer: boolean; sx: number; flipped?: boolean }
interface TruckRig { root: THREE.Group; wheels: THREE.Object3D[]; steer: THREE.Object3D[]; inst?: THREE.InstancedMesh; slots?: WheelSlot[] }
/** All wheels of a vehicle are one InstancedMesh (one draw call), posed per frame. */
function truckRig(axles: readonly { z: number; steer?: boolean; dual?: boolean; tyreOffsets?: readonly number[] }[], r: number, track: number, width = 0.38): TruckRig {
  const root = new THREE.Group();
  const slots: WheelSlot[] = [];
  for (const ax of axles) for (const s of track ? [-1, 1] : [1]) for (const x of ax.tyreOffsets ?? [track]) {
    slots.push({ x: s * x, y: r, z: ax.z, steer: !!ax.steer, sx: ax.dual ? 0.55 / 0.38 : 1 });
  }
  const proto = wheel(r, width).children[0] as THREE.Mesh;
  const inst = new THREE.InstancedMesh(proto.geometry, proto.material, slots.length);
  inst.castShadow = true; inst.receiveShadow = true; inst.frustumCulled = false; inst.name = 'wheels';
  root.add(inst);
  const rig: TruckRig = { root, wheels: [], steer: [], inst, slots };
  poseWheels(rig, 0, 0);
  return rig;
}
const _wm = new THREE.Matrix4(), _wq = new THREE.Quaternion(), _we = new THREE.Euler(0, 0, 0, 'YXZ'), _wv = new THREE.Vector3(), _ws = new THREE.Vector3();
function poseWheels(rig: TruckRig, rot: number, steer: number) {
  if (!rig.inst || !rig.slots) return;
  rig.slots.forEach((sl, i) => {
    const turn = sl.steer ? steer : 0;
    _we.set(sl.flipped ? -rot : rot, turn + (sl.flipped ? Math.PI : 0), 0);
    _wq.setFromEuler(_we);
    _wv.set(sl.x, sl.y, sl.z); _ws.set(sl.sx, 1, 1);
    _wm.compose(_wv, _wq, _ws); rig.inst!.setMatrixAt(i, _wm);
  });
  rig.inst.instanceMatrix.needsUpdate = true;
}
function applyWheels(rig: TruckRig, e: Entity, a: number) {
  const rot = lj(e, 0, a), st = lj(e, 1, a);
  for (const w of rig.wheels) w.rotation.x = rot;
  for (const s of rig.steer) s.rotation.y = st;
  poseWheels(rig, rot, st);
}
function lights(root: THREE.Object3D, night: number, braking: boolean) {
  root.traverse((o) => {
    if (o.name === 'headlight' || o.name === 'tail' || o.name === 'beacon') {
      const m = (o as THREE.Mesh);
      if (!m.userData.own) { m.material = (m.material as THREE.Material).clone(); m.userData.own = true; }
      const mm = m.material as THREE.MeshStandardMaterial;
      mm.emissiveIntensity = o.name === 'headlight' ? night * 2.2 : o.name === 'tail' ? (braking ? 1.6 : night * 0.9) : 0.6 + night;
    }
  });
}

// ================================================================== dump truck
export function dumpTruckModel(detail: () => VehicleDetail = () => 0): Model {
  const mm = M();
  const rig = truckRig(DUMP_WHEELS, 0.55, 0.98);
  const fallback = rig.root, wheels = rig.inst!, root = new THREE.Group();
  const proceduralWheel = { geometry: wheels.geometry, material: wheels.material };
  root.add(fallback, wheels);
  fallback.add(chassis(8.1, 2.4, 1.0));
  fallback.add(cab(2.34, 2.08, 1.93, mm.coral, { z: 3.22, y: 1.17 }));

  const bed = new THREE.Group();
  bed.name = 'dump_bed'; bed.position.set(...DUMP_BED.hinge); fallback.add(bed);
  const bodyMat = mat({ color: 0xd98a3a, rough: 0.55, metal: 0.15, vc: true });
  bed.add(box(2.18, 0.12, 5.66, bodyMat, { y: 0.045, z: 2.545 }));
  for (const s of [-1, 1]) {
    bed.add(box(0.10, 1.31, 5.66, bodyMat, { x: s * 1.15, y: 0.72, z: 2.545 }));
    for (const z of [0.6, 1.6, 2.6, 3.6, 4.6]) bed.add(box(0.08, 0.96, 0.11, bodyMat, { x: s * 1.22, y: 0.84, z }));
  }
  bed.add(box(2.22, 1.57, 0.12, bodyMat, { y: 0.81, z: 5.38 }));
  bed.add(box(2.46, 0.16, 0.58, bodyMat, { y: 1.58, z: 5.60 }));
  const gate = new THREE.Group(), outlet = new THREE.Object3D(), pin = new THREE.Object3D();
  gate.name = 'tailgate'; outlet.name = 'soil_outlet';
  gate.position.set(...DUMP_BED.gate); outlet.position.set(...DUMP_BED.outlet); pin.position.set(...DUMP_BED.hoistPin);
  gate.add(box(2.21, 1.275, 0.095, bodyMat, { y: -0.666, z: -0.042 }));
  bed.add(gate, pin, outlet);
  const soilGeo = new THREE.SphereGeometry(1, 12, 6, 0, Math.PI * 2, 0, Math.PI / 2);
  soilGeo.scale(0.92, 0.99, 2.74).translate(0, 0, 2.485);
  const soil = new THREE.Mesh(soilGeo, mm.soilHeap);
  soil.name = 'bed_soil'; soil.position.y = 0.125; soil.castShadow = true; soil.raycast = () => {};
  bed.add(soil);
  const hoist = new THREE.Group();
  hoist.position.set(...DUMP_BED.hoistBase);
  hoist.add(cyl(0.201, 0.201, 1.05, mm.dark, { y: 0.525 }));
  const stages = [0.163, 0.135, 0.105, 0.074].map((r) => {
    const stage = new THREE.Group();
    stage.add(cyl(r, r, 1.19, mm.chrome, { y: -0.595 }));
    hoist.add(stage);
    return stage;
  });
  fallback.add(hoist);
  tailLights(fallback, 2.4, 1.04, -4.09);
  bakeGrime(fallback, 2.2, 0.4, 3); freeze(fallback);
  const fallbackBody: DumpBodyRig = { bed, gate, pin, hoist, stages, soil };
  const loadLod = vehicleLodInstance(dumpTruckAsset, (asset) => {
    asset.root.traverse((o) => { o.userData.pickRoot = root; });
  });
  let mounted: ReturnType<typeof dumpTruckAsset>;
  const out = new THREE.Vector3();
  return {
    root,
    soilOutlet: () => (mounted?.outlet ?? outlet).getWorldPosition(out),
    update(e, a, _t, night) {
      const asset = loadLod(detail());
      if (asset !== mounted) {
        (mounted?.root ?? fallback).removeFromParent();
        root.add(asset?.root ?? fallback);
        mounted = asset;
        const wheel = asset?.wheel ?? proceduralWheel;
        wheels.geometry = wheel.geometry; wheels.material = wheel.material;
        wheels.boundingSphere = null;
      }
      applyWheels(rig, e, a);
      poseDumpBody(asset?.body ?? fallbackBody, lj(e, 2, a), lj(e, 3, a));
      lights(asset?.root ?? fallback, night, e.speed < 0.2 && !(e as { arrived?: boolean }).arrived);
    },
  };
}

// ================================================================== mixer truck
export function mixerModel(detail: () => VehicleDetail = () => 0): Model {
  const mm = M();
  const rig = truckRig([{ z: 3.1, steer: true }, { z: -1.2, dual: true }, { z: -2.6, dual: true }], 0.55, 0.98);
  const fallback = rig.root, wheels = rig.inst!, root = new THREE.Group();
  const proceduralWheel = { geometry: wheels.geometry, material: wheels.material };
  root.add(fallback, wheels);
  fallback.add(chassis(7.8, 2.4, 0.95));
  fallback.add(cab(2.45, 2.05, 1.85, mm.white, { z: 3.4, y: 1.0 }));
  const drumPivot = new THREE.Group();
  drumPivot.position.set(0, 2.61, -0.83);
  drumPivot.rotation.x = 0.255;
  const drum = new THREE.Group();
  drum.name = 'drum';
  const profile = [[0.414, -2.48], [0.445, -2.22], [0.559, -1.78], [0.948, -1.16], [1.24, 0.17],
    [1.17, 1.21], [0.91, 1.74], [0.44, 2.37], [0, 2.37]];
  const lathe = new THREE.LatheGeometry(profile.map(([r, z]) => new THREE.Vector2(r, z)), 20).rotateX(Math.PI / 2);
  const drumSurface = new THREE.Mesh(lathe, mat({ color: 0xe0dfcf, rough: 0.48, metal: 0.12, side: THREE.DoubleSide }));
  drumSurface.castShadow = true; drumSurface.receiveShadow = true;
  drum.add(drumSurface);
  const rim = new THREE.Mesh(new THREE.TorusGeometry(0.384, 0.026, 5, 16), mm.dark);
  rim.position.z = -2.47; drum.add(rim);
  drum.add(box(0.065, 0.70, 0.18, mm.steel, { y: 0, z: -2.35, rz: 0.3 }));
  drumPivot.add(drum); fallback.add(drumPivot);
  fallback.add(box(1.52, 0.85, 0.49, mm.dark, { y: 1.82, z: 1.35, r: 0.04 }));
  fallback.add(box(1.44, 1.23, 0.33, mm.dark, { y: 1.91, z: -3.43, r: 0.05 }));
  fallback.add(box(0.54, 0.08, 0.59, mm.steel, { y: 2.925, z: -3.58, rx: -0.20 }));
  fallback.add(box(0.94, 0.18, 0.48, mm.steel, { y: 3.42, z: -3.52, r: 0.045 }));

  const { hinge, inlet: intake, hingeHeight, mainLength, extensionLength, outletDrop } = MIXER_CHUTE;
  const chute = new THREE.Group(), extension = new THREE.Group();
  chute.position.set(...hinge); chute.name = 'chute'; fallback.add(chute);
  extension.position.set(0, hingeHeight, -mainLength);
  extension.name = 'chute_extension'; chute.add(extension);
  for (const [body, height, length, width] of [[chute, 0, mainLength, 0.54], [extension, -hingeHeight, extensionLength, 0.46]] as const) {
    body.add(box(width, 0.055, length, mm.steel, { y: height - 0.025, z: -length / 2 }));
    for (const side of [-1, 1]) {
      body.add(box(0.034, 0.145, length, mm.steel, { x: width * 0.5 * side, y: height + 0.06, z: -length / 2 }));
    }
  }
  const inlet = new THREE.Object3D(), feed = new THREE.Object3D(), joint = new THREE.Object3D(), outlet = new THREE.Object3D();
  inlet.position.set(...intake); fallback.add(inlet);
  feed.position.set(0, 0.06, -0.016); chute.add(feed);
  joint.position.set(0, 0.06 - hingeHeight, -0.006); extension.add(joint);
  outlet.position.set(0, 0.048 - hingeHeight, -extensionLength); outlet.name = 'chute_outlet'; extension.add(outlet);
  tailLights(fallback, 2.3, 1.12, -4.17);
  bakeGrime(fallback, 2.4, 0.38, 5); freeze(fallback);

  // The liquid path stays attached to the rotating rig through each LOD switch.
  const rinse = mixerWash(), washLip = new THREE.Vector3(); root.add(rinse.root);
  const flow = new THREE.Group(); flow.name = 'mixer_concrete'; flow.visible = false; root.add(flow);
  const mixMaterial = mat({ color: 0x8e8a84, rough: 0.76 });
  const section = new THREE.CylinderGeometry(0.071, 0.093, 1, 8);
  const segments = Array.from({ length: 4 }, () => {
    const segment = new THREE.Mesh(section, mixMaterial);
    segment.raycast = () => {};
    return segment;
  });
  flow.add(...segments);
  const fallbackDelivery = { inlet, feed, joint, outlet };
  const worldToLocal = new THREE.Matrix4();
  const points = Array.from({ length: 5 }, () => new THREE.Vector3());
  const segmentAxis = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0);
  const loadLod = vehicleLodInstance(mixerAsset, (asset) => {
    asset.root.traverse((o) => { o.userData.pickRoot = root; });
  });
  let mounted: ReturnType<typeof mixerAsset>;
  return {
    root,
    update(e, a, t, night) {
      const asset = loadLod(detail());
      if (asset !== mounted) {
        (mounted?.root ?? fallback).removeFromParent();
        root.add(asset?.root ?? fallback);
        mounted = asset;
        const wheel = asset?.wheel ?? proceduralWheel;
        wheels.geometry = wheel.geometry; wheels.material = wheel.material;
        wheels.boundingSphere = null;
      }
      applyWheels(rig, e, a);
      const spin = lj(e, 2, a), open = lj(e, 3, a), washTime = lj(e, 5, a);
      if (asset) {
        asset.pose(spin, open, washTime);
      } else {
        drum.rotation.z = spin;
        poseMixerChute(chute, extension, open, washTime);
      }
      flow.visible = (e as Mixer).discharging > 0 && open >= 0.99;
      if (washTime > 3.05) {
        const delivery = asset ?? fallbackDelivery;
        root.updateWorldMatrix(true, false);
        worldToLocal.copy(root.matrixWorld).invert();
        for (const [i, marker] of [delivery.inlet, delivery.feed].entries()) {
          marker.getWorldPosition(points[i]).applyMatrix4(worldToLocal);
        }
        (asset?.chute ?? chute).localToWorld(washLip.set(0, 0.048, -mainLength)).applyMatrix4(worldToLocal);
      }
      rinse.update(washTime, t, points[0], points[1], washLip);
      if (flow.visible) {
        const delivery = asset ?? fallbackDelivery;
        root.updateWorldMatrix(true, false);
        worldToLocal.copy(root.matrixWorld).invert();
        for (const [i, marker] of [delivery.inlet, delivery.feed, delivery.joint, delivery.outlet].entries()) {
          marker.getWorldPosition(points[i]).applyMatrix4(worldToLocal);
        }
        points[4].setFromMatrixPosition(delivery.outlet.matrixWorld);
        points[4].y -= outletDrop;
        points[4].applyMatrix4(worldToLocal);
        segments.forEach((mesh, i) => {
          const start = points[i], end = points[i + 1];
          const length = segmentAxis.subVectors(end, start).length();
          const pulse = 0.91 + 0.08 * Math.sin(16 * t - 1.7 * i);
          mesh.position.copy(start).lerp(end, 0.5);
          mesh.quaternion.setFromUnitVectors(up, segmentAxis.normalize());
          mesh.scale.set(pulse, length + 0.017, pulse);
        });
      }
      lights(root, night, false);
    },
  };
}

// ================================================================== flatbed (and tanker)
export function flatbedModel(tanker: boolean, detail: () => VehicleDetail = () => 0): Model {
  const mm = M();
  const rig = truckRig([{ z: 3.5, steer: true }, { z: -1.8, dual: true }, { z: -3.2, dual: true }], 0.5, tanker ? 1.0 : 0.98);
  const fallback = rig.root, wheels = rig.inst!, root = new THREE.Group();
  const proceduralWheel = { geometry: wheels.geometry, material: wheels.material };
  const gates: THREE.Group[] = [];
  root.add(fallback, wheels);
  fallback.add(chassis(8.6, 2.4, 0.9));
  fallback.add(cab(2.45, 2.0, 1.9, tanker ? mm.white : mm.blue, { z: 3.95, y: 0.95 }));
  if (tanker) {
    const tank = cyl(1.05, 1.05, 6.4, mat({ color: 0xe8e8e4, rough: 0.25, metal: 0.4, vc: true }), { rx: Math.PI / 2, y: 2.15, z: -0.9, seg: 24 });
    fallback.add(tank);
    for (const z of [-3.8, -0.9, 2.0]) fallback.add(cyl(1.08, 1.08, 0.12, mm.steel, { rx: Math.PI / 2, y: 2.15, z, seg: 24 }));
    fallback.add(box(2.2, 0.16, 0.1, mat({ color: 0xd2482f, rough: 0.5 }), { y: 2.2, z: -4.15 }));
  } else {
    fallback.add(box(2.42, 0.61, 0.36, mm.dark, { y: 0.85, z: 4.80, r: 0.06 }));
    fallback.add(box(2.44, 0.18, BED.len, mat({ color: 0x6d6a66, rough: 0.7, metal: 0.2, vc: true }),
      { y: BED.y - 0.09, z: BED.z }));
    for (const side of [-1, 1]) for (const z of [-2.56, 0.66]) {
      const gate = new THREE.Group(); gate.position.set(side * 1.283, 1.27, z);
      gate.add(box(0.065, 0.19, 3.12, mm.blue, { y: 0.148 }));
      gate.add(box(0.067, 0.065, 3.12, mm.dark, { y: 0.475 }));
      for (const at of [-1.48, -0.48, 0.48, 1.48]) gate.add(box(0.055, 0.25, 0.056, mm.dark, { y: 0.335, z: at }));
      fallback.add(gate); gates.push(gate);
    }
    fallback.add(box(2.4, 1.1, 0.12, mm.dark, { y: 1.9, z: 2.45 }));
  }
  const cargo = new THREE.Group(); cargo.name = 'cargo'; cargo.position.set(0, BED.y, BED.z); root.add(cargo);
  // tower-crane parts on the bed (docs/TOWER_CRANE.md), in their bed slots — sibling of `cargo` so buildCargo never clears it
  const craneLoad = new THREE.Group(); craneLoad.name = 'crane_parts'; craneLoad.position.copy(cargo.position); root.add(craneLoad);
  let craneKey = '';
  const tieDowns = tanker ? undefined : truckTieDowns();
  if (tieDowns) { tieDowns.root.position.copy(cargo.position); root.add(tieDowns.root); }
  tailLights(fallback, 2.4, 0.9, -4.4);
  bakeGrime(fallback, 2.2, 0.32, 7); freeze(fallback);
  const markPickRoot = (o: THREE.Object3D) => { o.userData.pickRoot = root; };
  const loadLod = vehicleLodInstance(flatbedAsset, (asset) => asset.root.traverse(markPickRoot));
  let mounted: ReturnType<typeof flatbedAsset>;
  let lastKey = '';
  return {
    root,
    update(e, a, _t, night) {
      const activeAsset = tanker ? undefined : loadLod(detail());
      if (activeAsset !== mounted) {
        (mounted?.root ?? fallback).removeFromParent();
        root.add(activeAsset?.root ?? fallback);
        mounted = activeAsset;
        const wheel = activeAsset?.wheel ?? proceduralWheel;
        wheels.geometry = wheel.geometry; wheels.material = wheel.material;
        wheels.boundingSphere = null;
      }
      applyWheels(rig, e, a);
      const open = lj(e, 4, a);
      if (activeAsset) activeAsset.poseGate(open);
      else for (const gate of gates) gate.rotation.z = flatbedGateAngle(open, gate.position.x);
      const code = Math.round(e.j[2] ?? 0), units = Math.ceil((e.j[3] ?? 0) - 0.01);
      const key = code + ':' + units;
      if (!tanker && key !== lastKey) {
        lastKey = key;
        buildCargo(cargo, code, units, 'truck');
        cargo.traverse(markPickRoot);
        tieDowns?.setCargo(MATERIALS[code - 1], units);
        tieDowns?.root.traverse(markPickRoot);
      }
      tieDowns?.pose(lj(e, 5, a));
      const bed = (e as { parts?: { id: number; k: PartKind; bed: number; len: number }[] }).parts ?? [];
      const ck = bed.map((p) => `${p.id}:${p.k}:${p.bed}:${p.len}`).join(',');
      if (ck !== craneKey) {
        craneKey = ck;
        while (craneLoad.children.length) craneLoad.remove(craneLoad.children[0]);
        for (const p of bed) {
          const o = partObject(p.k, p.len), sl = bedPartSlot(p.k, p.bed);
          o.position.set(sl.c, sl.y, sl.a);
          craneLoad.add(o);
        }
        craneLoad.traverse(markPickRoot);
      }
      lights(root, night, false);
    },
  };
}

/** Material loads (used on trucks, forklift forks, crane hooks, stacks). */
export function loadMesh(code: number, units: number): THREE.Group {
  const g = new THREE.Group();
  buildCargo(g, code, units, 'hook');
  return g;
}
const cargoMats = () => ({
  rebar: mat({ color: PAL.rebar, rough: 0.7, metal: 0.4 }),
  form: mat({ color: PAL.formwork, rough: 0.65, map: typeof document !== 'undefined' ? TEX.formwork() : null }),
  ply: mat({ color: PAL.plywood, rough: 0.78, map: typeof document !== 'undefined' ? TEX.deckPlywood() : null }),
  facade: mat({ color: 0xe9e6df, rough: 0.6 }),
  crate: mat({ color: 0x3a74c8, rough: 0.6 }),
  block: mat({ color: 0xb9b5ae, rough: 0.9 }),
  pallet: mat({ color: PAL.wood, rough: 0.9 }),
  strap: mat({ color: 0xf0d04a, rough: 0.6 }),
  steel: mat({ color: PAL.scaffold, rough: 0.48, metal: 0.52 }),
});
let _cm: ReturnType<typeof cargoMats> | null = null;
export function CM() { if (!_cm) _cm = cargoMats(); return _cm; }

function pallet(g: THREE.Group, len: number, width: number, top: number, wood: THREE.Material) {
  const pocket = 0.067, runner = 0.10;
  g.add(box(len, top - pocket, width, wood, { y: (top + pocket) / 2 }));
  for (const x of [-len / 2 + runner / 2, 0, len / 2 - runner / 2]) {
    g.add(box(runner, pocket, width, wood, { x, y: pocket / 2 }));
  }
}

/** One unit of material (pallet / bundle / stillage), long axis along local x, sitting on y = 0 (UNIT_GEOM sizes). */
function cargoUnit(m: Material, cm: ReturnType<typeof cargoMats>): THREE.Group {
  const g = new THREE.Group(), u = UNIT_GEOM[m];
  switch (m) {
    case 'rebar':
      for (let i = 0; i < 9; i++) g.add(cyl(0.039, 0.039, u.len, cm.rebar,
        { rz: Math.PI / 2, y: 0.108 + Math.floor(i / 3) * 0.075, z: ((i % 3) - 1) * 0.28, seg: 5 }));
      for (const x of [-u.len * 0.3, u.len * 0.3]) {
        g.add(box(0.14, 0.072, u.wid, cm.pallet, { x, y: 0.036 }));
        g.add(box(0.06, 0.024, 0.662, cm.strap, { x, y: 0.288 }));
        for (const side of [-1, 1]) g.add(box(0.06, 0.208, 0.018, cm.strap, { x, y: 0.172, z: side * 0.324 }));
      }
      break;
    case 'formwork':
      pallet(g, u.len, u.wid, 0.12, cm.pallet);
      for (let i = 0; i < 4; i++) g.add(box(u.len, 0.075, u.wid - 0.05, i % 2 ? cm.ply : cm.form, { y: 0.16 + i * 0.075 }));
      break;
    case 'facade':
      pallet(g, u.len, u.wid, 0.10, cm.pallet);
      for (let i = 0; i < 3; i++) g.add(box(u.len - 0.1, 0.08, u.wid - 0.1, cm.facade, { y: 0.15 + i * 0.09 }));
      // straps wrap 1 cm proud of the pallet sides (flush faces z-fight)
      g.add(box(0.06, 0.32, u.wid + 0.02, cm.strap, { x: -u.len * 0.3, y: 0.2 }), box(0.06, 0.32, u.wid + 0.02, cm.strap, { x: u.len * 0.3, y: 0.2 }));
      break;
    case 'mep':
      pallet(g, u.len, u.wid, 0.12, cm.pallet);
      g.add(box(u.len - 0.1, 0.8, u.wid - 0.1, cm.crate, { y: 0.52, r: 0.03 }));
      break;
    case 'blocks':
      pallet(g, u.len, u.wid, 0.12, cm.pallet);
      g.add(box(u.len - 0.1, 0.7, u.wid - 0.1, cm.block, { y: 0.47 }));
      g.add(box(u.len - 0.08, 0.05, u.wid - 0.08, cm.strap, { y: 0.6 }));
      break;
  }
  return g;
}
/** Tied steel scaffold frame + catwalk plank bundle (long axis along local x, sitting on y = 0). */
function scaffoldBundleUnit(cm: ReturnType<typeof cargoMats>): THREE.Group {
  const g = new THREE.Group();
  const len = 1.9, wid = 0.90;
  for (const x of [-0.62, 0.62]) {
    g.add(box(0.10, 0.072, wid, cm.pallet, { x, y: 0.036 }));
    g.add(box(0.05, 0.022, 0.84, cm.strap, { x, y: 0.342 }));
    for (const side of [-1, 1]) g.add(box(0.05, 0.258, 0.018, cm.strap, { x, y: 0.205, z: side * 0.422 }));
  }
  for (let row = 0; row < 2; row++) for (const z of [-0.34, -0.17, 0, 0.17, 0.34]) {
    g.add(cyl(0.028, 0.028, len, cm.steel, { rz: Math.PI / 2, y: 0.106 + row * 0.068, z, seg: 6 }));
  }
  for (const z of [-0.21, 0.21]) g.add(box(len - 0.08, 0.042, 0.36, cm.steel, { y: 0.252, z }));
  return g;
}
/** One material of a cargo unit: every unit drawn anywhere is an instance of these (docs/RENDER.md E5, C4). */
export interface CargoPart { geo: THREE.BufferGeometry; mat: THREE.Material; cast: boolean }
const _unitParts = new Map<number, CargoPart[]>();
/** The parts of one unit of material `code` (SCAFFOLD_MAT_CODE: a scaffold bundle), merged per material; built once. */
export function cargoUnitParts(code: number): CargoPart[] {
  let parts = _unitParts.get(code);
  if (!parts) {
    const g = code === SCAFFOLD_MAT_CODE ? scaffoldBundleUnit(CM()) : cargoUnit(MATERIALS[code - 1], CM());
    g.traverse((o) => { if (o instanceof THREE.Mesh) { o.castShadow = true; o.receiveShadow = true; } });
    flattenStatic(g);
    parts = g.children.filter((c): c is THREE.Mesh => (c as THREE.Mesh).isMesh).map((m) => ({ geo: m.geometry, mat: m.material as THREE.Material, cast: m.castShadow }));
    _unitParts.set(code, parts);
  }
  return parts;
}
export type CargoWhere = 'truck' | 'hook' | 'stack' | 'pad' | 'fork';
/** How many units are drawn for `units` of material `code`. */
export function cargoUnitCount(code: number, units: number): number {
  if (!code || units <= 0) return 0;
  return code === SCAFFOLD_MAT_CODE ? Math.max(1, Math.ceil(units - 1e-6)) : Math.ceil(units - 1e-6);
}
const _up = new THREE.Vector3(), _uq = new THREE.Quaternion(), _us = new THREE.Vector3(1, 1, 1), _uy = new THREE.Vector3(0, 1, 0);
/**
 * Where unit i of material `code` sits in the frame of what holds it. 'truck': on a flatbed bed (bedUnit layout),
 * 'pad': on a storage pad of size `pad` (padUnit layout), 'fork' / 'hook': one stack at the origin, 'stack': floor
 * staging. Truck, pad and fork use src/sim/cargo.ts, the same layout the forklift picks from and places to.
 */
export function cargoUnitMatrix(code: number, i: number, where: CargoWhere, pad: [number, number] | undefined, out: THREE.Matrix4): THREE.Matrix4 {
  _uq.identity();
  if (code === SCAFFOLD_MAT_CODE) _up.set(0, i * 0.36, 0);
  else {
    const m = MATERIALS[code - 1];
    if (where === 'truck') { const p = bedUnit(m, i); _uq.setFromAxisAngle(_uy, Math.PI / 2); _up.set(p.c, p.y, p.a); }
    else if (where === 'pad' && pad) { const p = padUnit(m, i, pad[0], pad[1]); _up.set(p.a, p.y, p.c); }
    else if (where === 'stack') { const p = stageUnit(m, i); _up.set(p.a, p.y, p.c); }
    else _up.set(0, i * UNIT_GEOM[m].h, 0);
  }
  return out.compose(_up, _uq, _us);
}
const _um = new THREE.Matrix4();
/**
 * Put the cargo of `units` of material `code` into g (in place of what was there): one instanced mesh per material of
 * the unit, sharing the unit's geometry. Nothing is merged and nothing but the instance buffers is made anew.
 */
export function buildCargo(g: THREE.Group, code: number, units: number, where: CargoWhere, pad?: [number, number]) {
  while (g.children.length) {
    const c = g.children[0];
    g.remove(c);
    if ((c as THREE.InstancedMesh).isInstancedMesh) (c as THREE.InstancedMesh).dispose();
  }
  const n = cargoUnitCount(code, units);
  if (!n) return;
  for (const part of cargoUnitParts(code)) {
    const im = new THREE.InstancedMesh(part.geo, part.mat, n);
    for (let i = 0; i < n; i++) im.setMatrixAt(i, cargoUnitMatrix(code, i, where, pad, _um));
    im.castShadow = part.cast; im.receiveShadow = true;
    im.computeBoundingSphere();
    g.add(im);
  }
}

// ================================================================== concrete pump truck
export function pumpModel(detail: () => VehicleDetail = () => 0): Model {
  const mm = M();
  const rig = truckRig([{ z: 3.6, steer: true }, { z: 2.2, steer: true }, { z: -2.2, dual: true }, { z: -3.6, dual: true }], 0.55, 0.98);
  const wheels = rig.inst!, fallback = rig.root, root = new THREE.Group();
  const proceduralWheel = { geometry: wheels.geometry, material: wheels.material };
  root.add(fallback, wheels);
  fallback.add(chassis(9.8, 2.4, 0.95));
  fallback.add(cab(2.45, 1.75, 1.82, mm.white, { z: 4.23, y: 1.0 }));
  fallback.add(box(2.4, 0.9, 6.3, mm.white, { y: 1.55, z: -1.02, r: 0.08 }));
  fallback.add(box(1.63, 0.66, 1.23, mm.dark, { y: 1.59, z: -4.6, r: 0.07 }));
  for (let i = 0; i < 8; i++) {
    fallback.add(box(0.06, 0.047, 1.24, mm.steel, { x: (i - 3.5) * 0.22, y: 1.99, z: -4.6 }));
  }
  fallback.add(cyl(0.14, 0.14, 0.85, mm.steel, { x: 0.72, y: 0.83, z: -5.08, rz: Math.PI / 2, seg: 8 }));
  const supports: { beam: THREE.Group; foot: THREE.Group; jack: THREE.Mesh; travel: number }[] = [];
  for (const end of [-1, 1]) for (const side of [-1, 1]) {
    const guide = new THREE.Group();
    guide.position.set(side * 1.01, 2.02 + side * 0.135, end === 1 ? 1.83 : -2.95);
    guide.rotation.y = Math.atan2(side * 0.84, end * 0.54);
    guide.add(box(0.32, 0.26, 1.54, mm.dark, { z: -0.85 }));
    const beam = new THREE.Group(), foot = new THREE.Group();
    beam.add(box(0.218, 0.171, 2.55, mm.yellow, { z: -1.34 }));
    beam.add(cyl(0.12, 0.12, 0.64, mm.yellow, { y: 0.02 }));
    const jack = new THREE.Mesh(new THREE.CylinderGeometry(0.062, 0.062, 1, 8).translate(0, 0.5, 0), mm.chrome);
    jack.castShadow = true; jack.userData.dyn = true;
    foot.add(box(0.57, 0.10, 0.56, mm.dark), jack);
    beam.add(foot); guide.add(beam); fallback.add(guide);
    supports.push({ beam, foot, jack, travel: guide.position.y - 0.32 });
  }
  const turret = new THREE.Group(); turret.name = 'turret'; turret.position.set(0, 3.5, 1.9);
  turret.add(cyl(0.68, 0.70, 0.25, mm.dark, { y: -1.28 }));
  turret.add(box(1.02, 1.10, 0.90, mm.yellow, { y: -0.59, r: 0.06 }));
  fallback.add(turret);
  let parent = turret;
  const lanes = [-0.57, -0.18, 0.23, 0.60];
  const sections = PUMP_L.map((length, k) => {
    const joint = new THREE.Group();
    joint.position.z = k ? PUMP_L[k - 1] : 0;
    const x = lanes[k], depth = 0.43 - k * 0.06;
    joint.add(box(0.27 - k * 0.022, depth, length - 0.10, mm.yellow, { x, z: length / 2, r: 0.04 }));
    joint.add(cyl(0.055, 0.055, length, mm.steel, { rx: Math.PI / 2, x: x + 0.153, y: -depth * 0.29, z: length / 2, seg: 6 }));
    const previous = k ? lanes[k - 1] : 0;
    joint.add(cyl(0.12, 0.12, Math.abs(previous - x) + 0.22, mm.dark, { rz: Math.PI / 2, x: (previous + x) / 2, seg: 8 }));
    parent.add(joint); parent = joint;
    return joint;
  });
  const fallbackTip = new THREE.Group();
  fallbackTip.name = 'boom_tip';
  fallbackTip.position.z = PUMP_L[3];
  fallbackTip.add(cyl(0.071, 0.071, 0.76, mm.steel, { rz: Math.PI / 2, x: 0.38, seg: 8 }));
  sections[3].add(fallbackTip);
  bakeGrime(fallback, 2.4, 0.35, 9); freeze(fallback);

  // The same gravity-aligned hose, stream and line connection follow either arm model.
  const hang = new THREE.Group(); hang.name = 'delivery_hose';
  const hoseLength = PUMP_OUTLET_DROP - 0.28;
  hang.add(cyl(0.079, 0.074, hoseLength - 0.085, mm.rubber, { y: -(hoseLength + 0.035) / 2, seg: 10 }));
  hang.add(cyl(0.103, 0.098, 0.14, mm.steel, { y: -0.075, seg: 10 }));
  const mouth = new THREE.Mesh(new THREE.TorusGeometry(0.066, 0.014, 5, 10).rotateX(Math.PI / 2), mm.rubber);
  mouth.position.y = -hoseLength + 0.018; hang.add(mouth);
  const flow = new THREE.Mesh(new THREE.CylinderGeometry(0.062, 0.082, 1, 8), mat({ color: 0x8e8a84, rough: 0.72 }));
  flow.name = 'concrete_stream';
  flow.position.y = -hoseLength - 0.14; flow.scale.set(1, 0.28, 1); flow.visible = false; hang.add(flow);
  const pipeline = pumpPipeline(), pipeStart = new THREE.Vector3();
  const line = new THREE.Group(); line.name = 'line_connection'; line.visible = false; root.add(line);
  const route = new THREE.CatmullRomCurve3([
    new THREE.Vector3(1.12, 0.83, -5.08), new THREE.Vector3(1.62, 0.83, -5.08),
    new THREE.Vector3(2.13, 0.21, -5.08), new THREE.Vector3(3.68, 0.15, -5.10),
    new THREE.Vector3(4.45, 0.15, -4.58),
  ], false, 'centripetal');
  const pipe = new THREE.Mesh(new THREE.TubeGeometry(route, 22, 0.09, 8, false), mm.steel);
  pipe.castShadow = true; pipe.receiveShadow = true; line.add(pipe);
  freeze(hang); freeze(line);
  fallbackTip.add(hang);

  let mounted: ReturnType<typeof concretePumpAsset>;
  let tip = fallbackTip as THREE.Object3D;
  let lastTime: number | undefined;
  let agitation = 0;
  const angles = PUMP_L.map(() => 0);
  const loadLod = vehicleLodInstance(concretePumpAsset, (asset) => {
    asset.root.traverse((o) => { o.userData.pickRoot = root; });
  });
  const down = new THREE.Vector3(0, -1, 0), localDown = new THREE.Vector3(), tipPos = new THREE.Vector3();
  const stowed = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI / 2);
  const rotation = new THREE.Quaternion(), hanging = new THREE.Quaternion();
  let streamDrop = 0.28;
  return {
    root, extra: [pipeline.root],
    pipeline(w, e, a, time) {
      const task = e.taskId ? w.tasks.get(e.taskId) : undefined;
      const job = task && w.logistics.jobs[task.d.job];
      const pourTgt = job ? w.logistics.pourTarget(job) : null;
      const hasLinePos = (e.j[11] ?? -1e9) > -1e8 && (e.pj[11] ?? e.j[11] ?? -1e9) > -1e8;
      const target = line.visible ? (hasLinePos ? { x: lj(e, 10, a), y: lj(e, 11, a), z: lj(e, 12, a) } : pourTgt) : null;
      if (pourTgt && !line.visible) {
        tip.getWorldPosition(tipPos);
        const mouthY = tipPos.y - hoseLength;
        streamDrop = THREE.MathUtils.clamp(mouthY - pourTgt.y + 0.04, 0.28, 2.4);
      } else {
        streamDrop = 0.28;
      }
      root.localToWorld(pipeStart.set(4.45, 0.15, -4.58));
      const progress = e.phase === 'unfold' ? THREE.MathUtils.clamp((e.stateT - 0.9) / 4.7, 0, 1) : 1;
      pipeline.update(w, job?.b ?? '', pipeStart, target, progress, lj(e, 8, a), time);
    },
    update(e, a, t, night) {
      const active = loadLod(detail());
      const nextTip = active?.tip ?? fallbackTip;
      if (tip !== nextTip) {
        (mounted?.root ?? fallback).removeFromParent();
        root.add(active?.root ?? fallback);
        mounted = active;
        const wheel = active?.wheel ?? proceduralWheel;
        wheels.geometry = wheel.geometry; wheels.material = wheel.material;
        wheels.boundingSphere = null;
        tip = nextTip; tip.add(hang);
      }
      applyWheels(rig, e, a);
      const out = lj(e, 2, a), slew = lja(e, 3, a);
      for (let k = 0; k < angles.length; k++) angles[k] = lj(e, k + 4, a);
      if (active) {
        active.pose(out, slew, angles);
      } else {
        const { extend, lower } = pumpSupportPose(out);
        for (const { beam, foot, jack, travel } of supports) {
          beam.position.z = extend;
          foot.position.y = -0.27 - travel * lower;
          jack.scale.y = 0.27 + travel * lower;
        }
        turret.rotation.y = slew;
        sections.forEach((joint, k) => { joint.rotation.x = -angles[k]; });
      }

      tip.getWorldQuaternion(rotation);
      localDown.copy(down).applyQuaternion(rotation.invert());
      hanging.setFromUnitVectors(down, localDown);
      hang.quaternion.copy(stowed).slerp(hanging, pumpHoseExtend(slew, angles));
      line.visible = (e.j[9] ?? 0) > 0.5;
      const rate = lj(e, 8, a);
      flow.visible = !line.visible && rate > 0.01;
      const pulse = (0.94 + 0.06 * Math.sin(t * 22)) * Math.sqrt(Math.max(0, rate));
      flow.position.y = -hoseLength - streamDrop * 0.5;
      flow.scale.set(pulse, streamDrop, pulse);
      if (lastTime !== undefined) agitation += 3.3 * rate * Math.min(t - lastTime, 0.1);
      if (active) active.agitator.rotation.x = agitation;
      lastTime = t;
      lights(root, night, false);
    },
    hook: () => tip.getWorldPosition(new THREE.Vector3()),
  };
}

// ================================================================== mobile crane
export function mobileCraneModel(detail: () => VehicleDetail = () => 0): Model {
  const mm = M();
  const rig = truckRig([{ z: 4.2, steer: true }, { z: 2.8, steer: true }, { z: -2.4 }, { z: -3.8 }], 0.603, 1.02);
  const wheels = rig.inst!;
  const proceduralWheel = { geometry: wheels.geometry, material: wheels.material };
  const fallback = rig.root, root = new THREE.Group();
  root.add(fallback, wheels);
  fallback.add(chassis(11, 2.5, 1.0));
  fallback.add(box(2.5, 0.8, 11.2, mm.yellow, { y: 1.55, z: 0, r: 0.06 }));
  fallback.add(cab(1.2, 1.5, 1.6, mm.yellow, { z: 5.0, y: 1.0 }).translateX(-0.6));
  const outriggers: { beam: THREE.Group; foot: THREE.Group; jack: THREE.Mesh; side: number }[] = [];
  for (const [z, side] of [[3.5, 1], [3.5, -1], [-4.68, 1], [-4.68, -1]] as const) {
    const beam = new THREE.Group(); beam.position.set(side * 0.95, 1.46, z + side * 0.13);
    beam.add(box(1.96, 0.17, 0.22, mm.yellowDark, { x: -side * 0.98 }));
    beam.add(cyl(0.13, 0.13, 0.42, mm.yellowDark, { y: -0.035 }));
    const foot = new THREE.Group(); foot.position.y = -0.23;
    foot.add(box(0.63, 0.10, 0.57, mm.dark));
    const jack = cyl(0.064, 0.064, 1, mm.chrome, { name: 'jack' });
    jack.geometry = jack.geometry.clone().translate(0, 0.5, 0);
    foot.add(jack); beam.add(foot); fallback.add(beam);
    outriggers.push({ beam, foot, jack, side });
  }
  const turret = new THREE.Group(); turret.name = 'turret'; turret.position.set(0, 2.6, -2.2);
  turret.add(box(2.4, 0.62, 3.6, mm.yellow, { y: -0.37, z: -0.6, r: 0.08 }));
  turret.add(box(2.2, 0.75, 1.0, mm.dark, { y: -0.15, z: -2.6 })); // counterweight
  turret.add(box(0.83, 1.4, 1.5, mm.yellow, { x: 0.87, y: 0.25, z: 0.9, r: 0.08 })); // operator cab
  turret.add(box(0.05, 0.8, 1.1, mm.glass, { x: 1.31, y: 0.45, z: 0.9 }));
  fallback.add(turret);
  const boom = new THREE.Group(); boom.name = 'boom'; turret.add(boom);
  const tele: THREE.Mesh[] = [];
  for (let k = 0; k < 4; k++) {
    const t = box(0.8 - k * 0.12, 0.85 - k * 0.12, 11, mm.yellow, { z: 5.5, r: 0.05 });
    t.userData.dyn = true; tele.push(t); boom.add(t);
  }
  const head = new THREE.Group(); boom.add(head);
  head.add(cyl(0.35, 0.35, 0.5, mm.dark, { rz: Math.PI / 2 }));
  const ram = cyl(0.16, 0.16, 1, mm.chrome, { name: 'mram' }); turret.add(ram);
  const hookG = new THREE.Group(); hookG.name = 'hook';
  const fallbackHook = new THREE.Group(); hookG.add(fallbackHook);
  fallbackHook.add(box(0.5, 0.6, 0.3, mm.yellow, { y: 0.3 }), cyl(0.06, 0.06, 0.4, mm.dark, { y: -0.1 }));
  // hoist rope and slings: anti-aliased screen-space ribbons (thin cylinders flickered thick / thin as they moved)
  const cable = new ScreenRope(0x202226, 0.05);
  freeze(hookG);
  const load = new THREE.Group(); hookG.add(load);
  const slings = cargoSlings(load, -0.33, 1.60);
  const partCables = new THREE.Group();
  const parts = partHookRig(hookG, partCables);
  const eyeW = new THREE.Vector3();
  const rA = new THREE.Vector3(), rB = new THREE.Vector3();
  const extra: THREE.Object3D[] = [hookG, cable.mesh, slings.group, partCables];
  bakeGrime(fallback, 2.6, 0.3, 11); freeze(fallback);
  let mounted: ReturnType<typeof mobileCraneAsset>;
  let lastKey = '', lastSlingKey = '';
  const tipW = new THREE.Vector3();
  const ramBase = new THREE.Vector3(0, -0.72, 1.47), ramEnd = new THREE.Vector3(), axle = new THREE.Vector3(1, 0, 0);
  const markPickRoot = (o: THREE.Object3D) => { o.userData.pickRoot = root; };
  const loadLod = vehicleLodInstance(mobileCraneAsset, (asset) => {
    asset.root.traverse(markPickRoot);
    asset.hook.traverse(markPickRoot);
  });
  return {
    root, extra,
    update(e, a, _t, night) {
      const activeAsset = loadLod(detail());
      if (activeAsset !== mounted) {
        (mounted?.root ?? fallback).removeFromParent();
        (mounted?.hook ?? fallbackHook).removeFromParent();
        root.add(activeAsset?.root ?? fallback);
        hookG.add(activeAsset?.hook ?? fallbackHook);
        mounted = activeAsset;
        const wheel = activeAsset?.wheel ?? proceduralWheel;
        wheels.geometry = wheel.geometry; wheels.material = wheel.material;
        wheels.boundingSphere = null;
      }
      applyWheels(rig, e, a);
      const out = lj(e, 2, a), slew = lja(e, 3, a);
      const luff = lj(e, 4, a), len = lj(e, 5, a);
      if (activeAsset) {
        activeAsset.pose(out, slew, luff, len);
      } else {
        const { reach, drop } = mobileCraneOutriggers(out);
        for (const { beam, foot, jack, side } of outriggers) {
          beam.position.x = side * (0.95 + reach);
          foot.position.y = -0.23 - drop;
          jack.scale.y = 0.22 + drop;
        }
        turret.rotation.y = slew;
        boom.rotation.x = -luff;
        const ext = (len - 11) / (tele.length - 1);
        tele.forEach((t, k) => { t.position.z = 5.5 + ext * k; });
        head.position.z = len;
        ramEnd.set(0, -0.4, 3.75).applyAxisAngle(axle, -luff);
        ram.position.copy(ramBase).lerp(ramEnd, 0.5); ram.scale.y = ramBase.distanceTo(ramEnd);
        ram.rotation.x = Math.atan2(ramEnd.z - ramBase.z, ramEnd.y - ramBase.y);
      }
      (activeAsset?.head ?? head).getWorldPosition(tipW);
      const hy = lj(e, 6, a);
      hookG.position.set(tipW.x, hy, tipW.z);
      cable.set(rA.set(tipW.x, tipW.y, tipW.z), rB.set(tipW.x, Math.min(tipW.y - 0.1, hy + 0.6), tipW.z));
      const code = Math.round(e.j[7] ?? 0), units = e.j[8] ?? 0;
      const count = Math.ceil(units - 1e-6);
      const loadYaw = lja(e, 9, a);
      const slingT = lj(e, 10, a);
      const sCode = Math.round(e.j[11] ?? 0), sUnits = e.j[12] ?? 0;
      const sCount = Math.ceil(sUnits - 1e-6);
      const isPart = code >= PART_CODE0, sIsPart = sCode >= PART_CODE0;
      load.rotation.y = loadYaw;
      const key = isPart ? '' : code + ':' + count;
      if (key !== lastKey) {
        lastKey = key;
        buildCargo(load, isPart ? 0 : code, units, 'hook'); load.traverse(markPickRoot);
      }
      const slingKey = sIsPart ? '' : sCode + ':' + sCount;
      if (slingKey !== lastSlingKey) {
        lastSlingKey = slingKey;
        const lm: CraneLoadMat | undefined = sIsPart ? undefined : sCode === SCAFFOLD_MAT_CODE ? 'scaffold' : MATERIALS[sCode - 1];
        slings.setLoad(lm, sCount);
      }
      slings.setProgress(sIsPart ? 0 : slingT);
      slings.update();
      eyeW.set(hookG.position.x, hookG.position.y - 0.33, hookG.position.z);
      parts.update(isPart ? code : 0, sIsPart ? sCode : 0, e.j[13] ?? 0, slingT, loadYaw, 0, 0, eyeW);
      parts.cargo.traverse(markPickRoot);
      lights(root, night, false);
    },
    hook: () => hookG.position.clone(),
  };
}

// ================================================================== city cars
const CAR_COLORS = [0xe9e9e6, 0x2b2d31, 0x9aa3ad, 0xb8342b, 0x2e5fa8, 0xd8c9a3, 0x4b6b4a, 0xf0c419];
const CITY_FALLBACK = {
  dark: mat({ color: PAL.dark }),
  glass: mat({ color: PAL.glass, rough: .17 }),
  white: mat({ color: PAL.white }),
  steel: mat({ color: PAL.steel }),
  lightOn: mat({ color: 0xfff8e0, emissive: 0xffeed3, ei: 0 }),
  tail: mat({ color: 0xA22424, emissive: 0xe12725, ei: 0 }),
};

export function carModel(variant: number, color: number, detail: () => VehicleDetail = () => 0,
  load: (level: VehicleLod) => ReturnType<typeof cityTrafficAsset> = (level) => cityTrafficAsset(variant, level)): Model {
  const mm = CITY_FALLBACK;
  const tint = variant === 2 ? 0xf2c218 : variant === 4 ? 0x4c947a : (CAR_COLORS[color % CAR_COLORS.length] ?? CAR_COLORS[0]);
  const paint = dedupeMaterial(mat({ color: tint, rough: 0.3, metal: 0.35 }));
  let rig: TruckRig;
  const root = new THREE.Group();
  if (variant === 4) { // bus
    rig = truckRig([{ z: 3.6, steer: true }, { z: -3.0, tyreOffsets: [0.79, 1.08] }], 0.5, 1.08, 0.245);
    rig.root.add(box(2.5, 2.7, 10.5, paint, { y: 1.85, r: 0.15 }));
    rig.root.add(box(2.52, 1.0, 9.6, mm.glass, { y: 2.35, z: -0.2 }));
    rig.root.add(box(2.3, 1.2, 0.05, mm.glass, { y: 2.2, z: 5.26 }));
    rig.root.add(box(2.4, 0.1, 6, mm.white, { y: 3.25, z: 0 }));
  } else if (variant === 3) { // van
    rig = truckRig([{ z: 1.6, steer: true }, { z: -1.58 }], 0.36, 0.79, 0.23);
    rig.root.add(box(1.9, 1.9, 4.9, paint, { y: 1.25, r: 0.18 }));
    rig.root.add(box(1.7, 0.6, 0.05, mm.glass, { y: 1.65, z: 2.44, rx: -0.25 }));
    for (const s of [-1, 1]) rig.root.add(box(0.04, 0.55, 1.2, mm.glass, { x: s * 0.96, y: 1.6, z: 1.5 }));
  } else if (variant === 5) { // motorcycle
    rig = truckRig([{ z: .74, steer: true }, { z: -.74 }], .30, 0, .145);
    rig.root.add(box(.39, .34, 1.20, paint, { y: .7, r: .08 }));
    rig.root.add(box(.32, .13, .62, mm.dark, { y: .95, z: -.29 }));
    rig.root.add(seatedWorker({
      at: [0, 1.015, -.29], scale: .90, role: 'rider', lean: .80,
      grips: [[-.27, 1.12, .43], [.27, 1.12, .43]],
      feet: [[-.19, .59, -.19], [.19, .59, -.19]],
    }, 2));
    rig.root.add(box(.25, .12, .08, mm.lightOn, { y: 1.03, z: .57, name: 'headlight' }));
    rig.root.add(box(.24, .07, .035, mm.tail, { y: .8, z: -.70, name: 'tail' }));
    for (const x of [-.11, .11]) rig.root.add(box(.06, .64, .07, mm.steel, { x, y: .62, z: .61, rx: -.43 }));
  } else {
    const tall = variant === 1;
    rig = truckRig([{ z: tall ? 1.37 : 1.35, steer: true }, { z: tall ? -1.34 : -1.35 }],
      tall ? .36 : .33, tall ? .79 : .77, tall ? .248 : .215);
    rig.root.add(box(1.85, tall ? 0.85 : 0.7, 4.4, paint, { y: tall ? 0.85 : 0.72, r: 0.2 }));
    rig.root.add(box(1.6, tall ? 0.7 : 0.55, tall ? 2.6 : 2.2, paint, { y: tall ? 1.6 : 1.33, z: -0.25, r: 0.18 }));
    rig.root.add(box(1.62, tall ? 0.55 : 0.45, tall ? 2.3 : 1.9, mm.glass, { y: tall ? 1.6 : 1.34, z: -0.25 }));
    if (variant === 2) rig.root.add(box(0.5, 0.18, 0.25, mm.white, { y: 1.68, z: -0.2, name: 'beacon' }));
  }
  if (variant !== 5) {
    const end = variant === 4 ? 5.27 : variant === 3 ? 2.46 : 2.21;
    for (const s of [-1, 1]) {
      rig.root.add(box(.30, .12, .05, mm.lightOn, { x: s * .6, y: .75, z: end, name: 'headlight' }));
      rig.root.add(box(.28, .14, .05, mm.tail, { x: s * (variant === 4 ? .9 : .6), y: .85, z: -end, name: 'tail' }));
    }
  }
  const fallback = rig.root, wheels = rig.inst!;
  const original = { wheel: { geometry: wheels.geometry, material: wheels.material }, slots: rig.slots! };
  root.add(fallback, wheels);
  const loaded = new Set<NonNullable<ReturnType<typeof cityTrafficAsset>>>();
  const next = vehicleLodInstance(load, (asset) => {
    loaded.add(asset);
    asset.paint.color.setHex(tint);
    asset.root.traverse((part) => { part.userData.pickRoot = root; });
  });
  let mounted: ReturnType<typeof cityTrafficAsset>;
  return { root, update(e, a, _t, night) {
    const asset = next(detail());
    if (asset !== mounted) {
      (mounted?.root ?? fallback).removeFromParent();
      root.add(asset?.root ?? fallback);
      mounted = asset;
      const current = asset ?? original;
      wheels.geometry = current.wheel.geometry;
      wheels.material = current.wheel.material;
      wheels.boundingBox = null;
      wheels.boundingSphere = null;
      rig.slots = current.slots;
    }
    const steer = lj(e, 1, a);
    const radius = rig.slots![0].y;
    poseWheels(rig, lj(e, 0, a) * (((e as CityCar).wheelR ?? .33) / radius), steer);
    const braking = lj(e, 4, a) >= .5;
    if (asset) asset.pose(steer, night, braking);
    else lights(fallback, night, braking);
  }, dispose() {
    for (const asset of loaded) asset.dispose();
    fallback.traverse((part) => {
      if (part instanceof THREE.Mesh && part.userData.own) (part.material as THREE.Material).dispose();
    });
    wheels.dispose();
  } };
}
export { boxGeo, grp, profileGeo };
