import * as THREE from 'three';
import { M, mat, box, cyl, bakeGrime, profileGeo, Piston, PAL, freeze } from '../kit.ts';
import { lj, lja, wheel, buildCargo, operator, type Model } from './vehicles.ts';
import type { Entity } from '../../sim/entity.ts';
import { DOZER_RIPPER, EXCAVATOR } from '../../sim/earthmoverGeometry.ts';
import { FORK_LOAD_DY, FORK_REACH } from '../../sim/cargo.ts';
import { excavatorAsset } from './excavatorAsset.ts';
import { bulldozerAsset, poseBulldozerBlade } from './bulldozerAsset.ts';
import { forkliftAsset, forkliftInnerMastLift } from './forkliftAsset.ts';
import { loaderAsset } from './loaderAsset.ts';
import { rollerAsset } from './rollerAsset.ts';
import { vehicleLodInstance, type VehicleDetail } from './vehicleAsset.ts';

/** Crawler track assembly with moving pads. */
function track(len: number, h: number, w: number) {
  const mm = M();
  const g = new THREE.Group();
  g.add(box(w * 0.7, h * 0.55, len - h * 0.6, mm.dark, { y: h / 2 }));
  const sprocket = cyl(h / 2, h / 2, w * 0.8, mm.dark, { rz: Math.PI / 2, y: h / 2, z: -len / 2 + h / 2, seg: 12, name: 'sprocket' });
  const idler = cyl(h / 2 - 0.02, h / 2 - 0.02, w * 0.8, mm.steel, { rz: Math.PI / 2, y: h / 2, z: len / 2 - h / 2, seg: 12 });
  g.add(sprocket, idler);
  for (let k = 0; k < 5; k++) g.add(cyl(0.13, 0.13, w * 0.85, mm.steel, { rz: Math.PI / 2, y: 0.18, z: -len / 2 + h * 0.9 + k * ((len - h * 1.8) / 4), seg: 8 }));
  const n = Math.round(len * 3.2);
  const padMesh = new THREE.InstancedMesh(new THREE.BoxGeometry(w, 0.07, 0.24), mat({ color: 0x1d1f22, rough: 0.85, metal: 0.3 }), n);
  padMesh.castShadow = true; padMesh.receiveShadow = true; padMesh.frustumCulled = false;
  g.add(padMesh);
  const pm = new THREE.Matrix4(), pq = new THREE.Quaternion(), pv = new THREE.Vector3(), ps = new THREE.Vector3(1, 1, 1), ax = new THREE.Vector3(1, 0, 0);
  const perim = 2 * (len - h) + Math.PI * h;
  const place = (phase: number) => {
    for (let k = 0; k < n; k++) {
      let s = ((k / n) * perim + phase) % perim; if (s < 0) s += perim;
      const straight = len - h;
      let y: number, z: number, a = 0;
      if (s < straight) { y = 0.035; z = -straight / 2 + s; }
      else if (s < straight + (Math.PI * h) / 2) { const t = (s - straight) / (h / 2); a = t; y = h / 2 - Math.cos(t) * (h / 2 - 0.035); z = straight / 2 + Math.sin(t) * (h / 2 - 0.035); }
      else if (s < 2 * straight + (Math.PI * h) / 2) { y = h - 0.035; z = straight / 2 - (s - straight - (Math.PI * h) / 2); a = Math.PI; }
      else { const t = (s - 2 * straight - (Math.PI * h) / 2) / (h / 2); a = Math.PI + t; y = h / 2 + Math.cos(t) * (h / 2 - 0.035); z = -straight / 2 - Math.sin(t) * (h / 2 - 0.035); }
      pq.setFromAxisAngle(ax, a); pv.set(0, y, z); pm.compose(pv, pq, ps); padMesh.setMatrixAt(k, pm);
    }
    padMesh.instanceMatrix.needsUpdate = true;
  };
  place(0);
  return { g, place, sprocket };
}

// ================================================================== excavator
const BX = EXCAVATOR.baseZ, BY = EXCAVATOR.baseY;
export function excavatorModel(detail: () => VehicleDetail = () => 0): Model {
  const mm = M();
  const root = new THREE.Group(), fallback = new THREE.Group();
  root.add(fallback);
  const tl = track(4.7, 0.95, 0.65), tr = track(4.7, 0.95, 0.65);
  tl.g.position.x = 1.25; tr.g.position.x = -1.25; fallback.add(tl.g, tr.g);
  fallback.add(box(1.9, 0.5, 2.6, mm.dark, { y: 0.7 }));
  fallback.add(cyl(0.9, 0.9, 0.25, mm.dark, { y: 1.05, seg: 20 }));
  const house = new THREE.Group(); house.name = 'house'; house.position.y = 1.1; fallback.add(house);
  house.add(box(2.7, 1.05, 3.2, mm.yellow, { y: 0.6, z: -0.5, r: 0.12 }));
  house.add(box(2.6, 0.95, 0.9, mat({ color: 0x55585e, rough: 0.6, metal: 0.3, vc: true }), { y: 0.62, z: -2.2, r: 0.2 })); // counterweight
  house.add(box(1.0, 0.45, 1.6, mm.yellow, { x: -0.75, y: 1.3, z: -1.1, r: 0.08 })); // engine hood
  house.add(cyl(0.06, 0.06, 0.6, mm.dark, { x: -0.9, y: 1.7, z: -1.3 }));
  // cab (left side = +x)
  const cabG = new THREE.Group(); cabG.position.set(0.72, 1.05, 0.55); house.add(cabG);
  cabG.add(box(1.0, 1.6, 1.55, mm.yellow, { y: 0.8, r: 0.07 }));
  cabG.add(box(0.86, 1.05, 0.04, mm.glass, { y: 0.95, z: 0.78, rx: -0.08 }));
  cabG.add(box(0.04, 1.0, 1.25, mm.glass, { x: 0.51, y: 0.95 }));
  cabG.add(box(0.04, 1.0, 1.25, mm.glass, { x: -0.51, y: 0.95 }));
  cabG.add(box(1.04, 0.06, 1.6, mm.dark, { y: 1.62 }));
  house.add(box(0.05, 0.6, 1.4, mm.dark, { x: 1.36, y: 1.3, z: -1.0 })); // handrail
  house.add(box(0.2, 0.12, 0.12, mm.beacon, { x: -0.5, y: 1.62, z: -1.6, name: 'beacon' }));
  // boom
  const boom = new THREE.Group(); boom.name = 'boom'; boom.position.set(-0.15, BY - 1.1, BX); house.add(boom);
  const boomGeo = profileGeo([[-0.35, -0.3], [0.3, 0.25], [2.6, 0.95], [3.2, 0.95], [5.95, 0.2], [5.95, -0.2], [3.0, 0.42], [2.5, 0.42], [0.2, -0.5]], 0.62, 0.04);
  const boomMesh = new THREE.Mesh(boomGeo, mm.yellow); boomMesh.castShadow = true; boomMesh.receiveShadow = true; boom.add(boomMesh);
  const bAnchor1 = new THREE.Object3D(); bAnchor1.position.set(0, -0.35, 2.4); boom.add(bAnchor1);
  const bAnchor2 = new THREE.Object3D(); bAnchor2.position.set(0, 1.05, 3.0); boom.add(bAnchor2);
  const hAnchor = new THREE.Object3D(); hAnchor.position.set(-0.15, 0.35, 1.6); house.add(hAnchor);
  // arm
  const arm = new THREE.Group(); arm.name = 'arm'; arm.position.set(0, 0, 5.7); boom.add(arm);
  const armGeo = profileGeo([[-0.75, 0.25], [-0.6, 0.55], [0.4, 0.3], [3.0, 0.12], [3.0, -0.18], [0.2, -0.35], [-0.6, -0.3]], 0.42, 0.03);
  const armMesh = new THREE.Mesh(armGeo, mm.yellow); armMesh.castShadow = true; arm.add(armMesh);
  const aAnchor1 = new THREE.Object3D(); aAnchor1.position.set(0, 0.55, -0.65); arm.add(aAnchor1);
  const aAnchor2 = new THREE.Object3D(); aAnchor2.position.set(0, 0.32, 2.2); arm.add(aAnchor2);
  // bucket
  const bucket = new THREE.Group(); bucket.name = 'bucket'; bucket.position.set(0, 0, 2.9); arm.add(bucket);
  const bk = new THREE.Group(); bk.rotation.x = 0; bucket.add(bk);
  const shellMat = mat({ color: 0x4b4d52, rough: 0.55, metal: 0.5, vc: true });
  bk.add(box(1.15, 0.08, 1.1, shellMat, { y: -0.95, z: 0.3, rx: 0.5 }));
  bk.add(box(1.15, 0.9, 0.08, shellMat, { y: -0.45, z: -0.12 }));
  bk.add(box(1.15, 0.08, 0.5, shellMat, { y: -0.05, z: 0.1 }));
  for (const s of [-1, 1]) bk.add(box(0.06, 1.05, 1.05, shellMat, { x: s * 0.58, y: -0.5, z: 0.3 }));
  for (let k = 0; k < 5; k++) bk.add(box(0.12, 0.08, 0.28, M().steel, { x: -0.46 + k * 0.23, y: -1.08, z: 0.68 }));
  // soil load: a lumpy heap sitting in the bowl and bulging out of the opening (which faces +z / -y)
  const heapG = new THREE.SphereGeometry(0.55, 14, 7, 0, Math.PI * 2, 0, Math.PI / 2);
  const hp = heapG.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < hp.count; i++) {
    const x = hp.getX(i), y = hp.getY(i), z = hp.getZ(i);
    const n = 1 + 0.13 * Math.sin(x * 11.3 + z * 7.1) * Math.cos(z * 9.7 - x * 3.3) + 0.06 * Math.sin(x * 23 + z * 19);
    hp.setXYZ(i, x * (y > 0.02 ? n : 1), y * n, z * (y > 0.02 ? n : 1));
  }
  heapG.computeVertexNormals();
  const fill = new THREE.Mesh(heapG, mm.soilHeap);
  fill.name = 'fill'; fill.position.set(0, -0.59, 0.15); fill.rotation.x = 2.09; fill.scale.set(1, 0.01, 1); fill.castShadow = true; bk.add(fill);
  const mouth = new THREE.Object3D(); mouth.position.set(0, -1.05, 0.62); bk.add(mouth);
  const kAnchor = new THREE.Object3D(); kAnchor.position.set(0, 0.25, -0.2); bucket.add(kAnchor);
  bakeGrime(fallback, 1.8, 0.42, 17); freeze(fallback);
  const p1 = new Piston(house, hAnchor, bAnchor1, 0.13, 1.6);
  const p2 = new Piston(boom, bAnchor2, aAnchor1, 0.11, 1.5);
  const p3 = new Piston(arm, aAnchor2, kAnchor, 0.09, 0.9);
  const mp = new THREE.Vector3();
  const loadLod = vehicleLodInstance(excavatorAsset, (asset) => {
    asset.root.traverse((o) => { o.userData.pickRoot = root; });
  });
  let mounted: ReturnType<typeof excavatorAsset>;
  return {
    root,
    mouth: () => (mounted?.mouth ?? mouth).getWorldPosition(mp),
    bucketTooth: (i, position) => (mounted?.bucket ?? bk).localToWorld(position.set(
      (i - 2) * EXCAVATOR.toothSpacing, EXCAVATOR.toothY, EXCAVATOR.toothZ,
    )),
    update(e, a, _time, night) {
      const active = loadLod(detail());
      if (active !== mounted) {
        (mounted?.root ?? fallback).removeFromParent();
        root.add(active?.root ?? fallback);
        (active?.bucket ?? bk).add(fill);
        mounted = active;
      }
      const distance = lj(e, 0, a) * 0.35;
      const slew = lja(e, 2, a), lift = lj(e, 3, a), reach = lj(e, 4, a), curl = lj(e, 5, a);
      if (active) {
        active.pose(distance, slew, lift, reach, curl, night);
      } else {
        tl.place(-distance); tr.place(-distance);
        tl.sprocket.rotation.x = tr.sprocket.rotation.x = distance / 0.475;
        house.rotation.y = slew;
        boom.rotation.x = -lift;
        arm.rotation.x = -reach;
        bucket.rotation.x = curl - 0.6;
        p1.update(house); p2.update(boom); p3.update(arm);
      }
      const f = lj(e, 6, a);
      const width = 0.55 + 0.45 * Math.min(1, f * 1.6);
      fill.scale.set(width, Math.max(0.01, f * 1.15), 0.86 * width);
      fill.visible = f > 0.02;
    },
  };
}

// ================================================================== bulldozer
function bulldozerSoil() {
  const cross = 12, length = 7;
  const vertices: number[] = [], indices: number[] = [];
  const uv: number[] = [];
  for (let j = 0; j <= length; j++) {
    const z = j / length;
    for (let i = 0; i <= cross; i++) {
      const x = 2 * i / cross - 1;
      const side = Math.max(0, 1 - x * x) ** 0.72;
      const ridge = (1 - z) ** 1.25;
      const noise = 0.92 + 0.06 * Math.sin(i * 2.92 + j * 0.87) + 0.035 * Math.cos(i * 1.8 - j * 2.8);
      vertices.push(x * (1 - z * 0.32), side * ridge * noise, z * 1.62 + 0.095 * x * x);
      uv.push(i / cross, z);
      if (i !== cross && j !== length) {
        const a = j * (cross + 1) + i, b = a + cross + 1;
        indices.push(a, b, a + 1, a + 1, b, b + 1);
      }
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

export function bulldozerModel(detail: () => VehicleDetail = () => 0): Model {
  const mm = M();
  const root = new THREE.Group(), fallback = new THREE.Group();
  root.add(fallback);
  const tl = track(4.23, 0.94, 0.64), tr = track(4.23, 0.94, 0.64);
  tl.g.position.x = 1.20; tr.g.position.x = -1.20; fallback.add(tl.g, tr.g);
  fallback.add(box(2.20, 0.46, 4.02, mm.dark, { y: 1.02, r: 0.08 }));
  fallback.add(box(1.60, 0.72, 2.06, mm.yellow, { y: 1.65, z: 0.83, r: 0.08 }));
  fallback.add(box(1.33, 0.48, 0.064, mm.dark, { y: 1.62, z: 1.9, r: 0.02 }));
  fallback.add(cyl(0.06, 0.06, 0.56, mm.dark, { x: 0.5, y: 2.34, z: 1.1 }));
  const cabG = new THREE.Group();
  cabG.position.set(0, 1.41, -0.81); fallback.add(cabG);
  cabG.add(box(1.71, 0.49, 1.56, mm.yellow, { y: 0.25, r: 0.05 }));
  cabG.add(box(1.82, 0.16, 1.63, mm.yellow, { y: 1.54, z: -0.06, r: 0.06 }));
  for (const x of [-0.80, 0.80]) for (const z of [-0.73, 0.72]) {
    cabG.add(box(0.065, 1.1, 0.065, mm.dark, { x, y: 1.0, z }));
  }
  const driver = operator();
  driver.position.set(0, 0.36, -0.16); cabG.add(driver);
  const windows = mat({ color: 0x8da4ac, transparent: true, opacity: 0.3, rough: 0.17 });
  windows.depthWrite = false;
  for (const x of [-0.81, 0.81]) cabG.add(box(0.025, 0.95, 1.42, windows, { x, y: 0.99, shadow: false }));
  cabG.add(box(1.55, 0.95, 0.025, windows, { y: 0.99, z: 0.73, shadow: false }));
  const blade = new THREE.Group();
  blade.name = 'blade'; fallback.add(blade);
  const bladeGeo = profileGeo([[0.03, 0], [-0.20, 0.38], [-0.23, 0.67],
    [-0.14, 0.94], [0.191, 1.27], [0.10, 1.27], [-0.32, 0.67], [-0.275, 0.38], [-0.06, 0]], 3.6, 0.012);
  const board = new THREE.Mesh(bladeGeo, mm.yellowDark);
  board.castShadow = true; blade.add(board);
  blade.add(box(3.55, 0.12, 0.052, mm.steel, { y: 0.066, z: 0.014, r: 0.015 }));
  const bars = [-1, 1].map((s) => {
    const arm = new THREE.Group(); arm.position.set(s * 1.647, 0.56, -1.25);
    arm.add(box(0.135, 0.226, 4.042, mm.yellowDark, { z: 2.021 }));
    fallback.add(arm);
    const lug = new THREE.Object3D(); lug.position.set(s * 1.647, 0.38, -0.21);
    blade.add(lug);
    return { arm, lug };
  });
  const ripper = new THREE.Group(); ripper.name = 'ripper'; fallback.add(ripper);
  ripper.add(box(1.94, 0.238, 0.33, mm.yellowDark, { y: 1.01, z: -2.37, r: 0.05 }));
  for (const x of [-DOZER_RIPPER.side, 0, DOZER_RIPPER.side]) {
    ripper.add(box(0.115, 0.57, 0.18, mm.steel, { x, y: 0.83, z: -2.49, rx: 0.36 }));
  }
  bakeGrime(fallback, 1.8, 0.45, 19); freeze(fallback);

  // The ridge follows the cutting edge horizontally, with its toe on the same ground plane as the tracks.
  const heap = new THREE.Mesh(bulldozerSoil(), mm.soilHeap);
  heap.name = 'blade_soil'; heap.visible = false; heap.castShadow = true; heap.receiveShadow = true;
  heap.raycast = () => {};
  root.add(heap);
  const loadLod = vehicleLodInstance(bulldozerAsset, (asset) => {
    asset.root.traverse((o) => { o.userData.pickRoot = root; });
  });
  let mounted: ReturnType<typeof bulldozerAsset>;
  const direction = new THREE.Vector3(), forward = new THREE.Vector3(0, 0, 1);
  return {
    root,
    update(e, a, _time, night) {
      const active = loadLod(detail());
      if (active !== mounted) {
        (mounted?.root ?? fallback).removeFromParent();
        root.add(active?.root ?? fallback);
        mounted = active;
      }
      const lift = lj(e, 2, a), distance = lj(e, 0, a) * 0.4, rip = lj(e, 4, a);
      if (active) {
        active.pose(distance, lift, night, rip);
      } else {
        tl.place(-distance); tr.place(-distance);
        tl.sprocket.rotation.x = tr.sprocket.rotation.x = distance / 0.427;
        poseBulldozerBlade(blade, lift);
        ripper.position.y = -DOZER_RIPPER.travel * rip;
        blade.updateMatrix();
        for (const { arm, lug } of bars) {
          direction.copy(lug.position).applyMatrix4(blade.matrix).sub(arm.position).normalize();
          arm.quaternion.setFromUnitVectors(forward, direction);
        }
      }
      const fill = THREE.MathUtils.clamp(lj(e, 3, a) / 4, 0, 1);
      const spread = Math.sqrt(fill);
      heap.visible = fill > 0.008;
      heap.position.set(0, 0.029, (active?.blade ?? blade).position.z + 0.055);
      heap.scale.set(0.72 + 0.94 * spread, 0.88 * spread, 0.31 + 0.61 * spread);
    },
  };
}

// ================================================================== wheel loader
export function loaderModel(detail: () => VehicleDetail = () => 0): Model {
  const mm = M();
  const root = new THREE.Group(), fallback = new THREE.Group();
  root.add(fallback);
  const rear = new THREE.Group(); rear.position.z = -0.9; fallback.add(rear);
  const front = new THREE.Group(); front.name = 'front'; front.position.z = 0.3; fallback.add(front);
  const wr: THREE.Object3D[] = [];
  for (const s of [-1, 1]) {
    const w1 = wheel(0.78, 0.6); w1.position.set(s * 1.15, 0.78, -0.9); rear.add(w1); wr.push(w1);
    const w2 = wheel(0.78, 0.6); w2.position.set(s * 1.15, 0.78, 1.2); front.add(w2); wr.push(w2);
  }
  rear.add(box(1.8, 1.2, 3.0, mm.yellow, { y: 1.5, z: -1.0, r: 0.12 }));
  rear.add(box(2.0, 0.8, 0.5, mm.dark, { y: 1.2, z: -2.6, r: 0.1 }));
  const cabG = new THREE.Group(); cabG.position.set(0, 2.05, 0.1); rear.add(cabG);
  cabG.add(box(1.5, 1.6, 1.5, mm.yellow, { y: 0.8, r: 0.07 }));
  cabG.add(box(1.3, 1.1, 0.04, mm.glass, { y: 0.9, z: 0.76 }), box(0.04, 1.1, 1.2, mm.glass, { x: 0.76, y: 0.9 }), box(0.04, 1.1, 1.2, mm.glass, { x: -0.76, y: 0.9 }));
  cabG.add(box(1.6, 0.08, 1.6, mm.dark, { y: 1.62 }));
  rear.add(box(0.2, 0.12, 0.12, mm.beacon, { y: 3.8, z: 0.1, name: 'beacon' }));
  front.add(box(1.4, 0.8, 1.8, mm.yellow, { y: 1.2, z: 0.9, r: 0.1 }));
  const arms = new THREE.Group(); arms.position.set(0, 1.7, 0.5); front.add(arms);
  for (const s of [-1, 1]) arms.add(box(0.2, 0.35, 2.9, mm.yellow, { x: s * 0.75, z: 1.45, r: 0.05 }));
  const bucket = new THREE.Group(); bucket.position.set(0, 0, 2.9); arms.add(bucket);
  const bmat = mat({ color: 0x4b4d52, rough: 0.55, metal: 0.4, vc: true });
  bucket.add(box(2.6, 0.08, 1.2, bmat, { y: -0.7, z: 0.45 }), box(2.6, 1.0, 0.08, bmat, { y: -0.2, z: -0.1 }), box(2.6, 0.08, 0.6, bmat, { y: 0.3, z: 0.15, rx: -0.4 }));
  for (const s of [-1, 1]) bucket.add(box(0.08, 1.0, 1.2, bmat, { x: s * 1.3, y: -0.2, z: 0.45 }));
  const fill = new THREE.Mesh(new THREE.SphereGeometry(1, 10, 6, 0, Math.PI * 2, 0, Math.PI / 2), mm.soilHeap);
  fill.name = 'lfill'; fill.scale.set(1.2, 0.01, 0.55); fill.position.set(0, -0.6, 0.45); bucket.add(fill);
  const lmouth = new THREE.Object3D(); lmouth.position.set(0, -0.7, 1.0); bucket.add(lmouth);
  bakeGrime(fallback, 2.0, 0.4, 23); freeze(fallback);
  const lmp = new THREE.Vector3();
  const loadLod = vehicleLodInstance(loaderAsset, (asset) => {
    asset.root.traverse((o) => { o.userData.pickRoot = root; });
  });
  let mounted: ReturnType<typeof loaderAsset>;
  return {
    root,
    mouth: () => (mounted?.mouth ?? lmouth).getWorldPosition(lmp),
    update(e, a, _time, night) {
      const active = loadLod(detail());
      if (active !== mounted) {
        (mounted?.root ?? fallback).removeFromParent();
        root.add(active?.root ?? fallback);
        (active?.bucket ?? bucket).add(fill);
        mounted = active;
      }
      const rot = lj(e, 0, a), steer = lj(e, 1, a), lift = lj(e, 2, a), tilt = lj(e, 3, a), f = lj(e, 4, a);
      if (active) {
        active.pose(rot, steer, lift, tilt, night, e.speed < 0.2 && !(e as { arrived?: boolean }).arrived);
      } else {
        for (const w of wr) w.rotation.x = rot;
        front.rotation.y = steer * 0.9;
        arms.rotation.x = 0.45 - lift * 1.15;
        bucket.rotation.x = -arms.rotation.x - tilt * 0.9 + 0.1;
      }
      fill.scale.y = Math.max(0.01, f * 0.7); fill.visible = f > 0.03;
    },
  };
}

// ================================================================== road roller
export function rollerModel(detail: () => VehicleDetail = () => 0): Model {
  const mm = M();
  const root = new THREE.Group(), fallback = new THREE.Group();
  root.add(fallback);
  const drumG = new THREE.Group(); drumG.position.set(0, 0.78, 1.55); fallback.add(drumG);
  const drum = cyl(0.78, 0.78, 2.1, mat({ color: 0x9a9fa6, rough: 0.35, metal: 0.7, vc: true }), { rz: Math.PI / 2, seg: 24 });
  drumG.add(drum);
  for (let k = 0; k < 6; k++) { const a = (k / 6) * Math.PI * 2; drumG.add(box(2.12, 0.04, 0.04, mm.dark, { y: Math.cos(a) * 0.79, z: Math.sin(a) * 0.79 })); }
  fallback.add(box(2.4, 0.9, 0.5, mm.yellow, { y: 1.25, z: 1.55 }));
  for (const s of [-1, 1]) fallback.add(box(0.15, 1.0, 1.6, mm.yellow, { x: s * 1.15, y: 1.0, z: 1.55 }));
  const rw: THREE.Object3D[] = [];
  for (const s of [-1, 1]) { const w = wheel(0.72, 0.65); w.position.set(s * 0.85, 0.72, -1.3); fallback.add(w); rw.push(w); }
  fallback.add(box(1.8, 1.0, 2.4, mm.yellow, { y: 1.45, z: -1.0, r: 0.1 }));
  fallback.add(box(1.4, 0.12, 1.4, mm.dark, { y: 2.0, z: -0.2 }));
  for (const [x, z] of [[-0.65, 0.4], [0.65, 0.4], [-0.65, -0.75], [0.65, -0.75]]) fallback.add(box(0.08, 1.4, 0.08, mm.dark, { x, y: 2.7, z }));
  fallback.add(box(1.5, 0.08, 1.4, mm.yellow, { y: 3.42, z: -0.18 }));
  fallback.add(box(0.2, 0.12, 0.12, mm.beacon, { y: 3.55, z: -0.2, name: 'beacon' }));
  fallback.add(box(0.45, 0.25, 0.45, mm.dark, { y: 2.19, z: -0.4 }), box(0.45, 0.5, 0.08, mm.dark, { y: 2.55, z: -0.62 }));
  fallback.add(box(0.08, 0.5, 0.08, mm.dark, { y: 2.3, z: 0.2, rx: -0.4 }), cyl(0.16, 0.16, 0.04, mm.dark, { y: 2.55, z: 0.12, rx: -0.9, seg: 12 }));
  const op = operator(); op.position.set(0, 2.32, -0.42); fallback.add(op);
  bakeGrime(fallback, 1.6, 0.32, 29); freeze(fallback);
  const loadLod = vehicleLodInstance(rollerAsset, (asset) => {
    asset.root.traverse((o) => { o.userData.pickRoot = root; });
  });
  let mounted: ReturnType<typeof rollerAsset>;
  return {
    root,
    update(e, a, t, night) {
      const active = loadLod(detail());
      if (active !== mounted) {
        (mounted?.root ?? fallback).removeFromParent();
        root.add(active?.root ?? fallback);
        mounted = active;
      }
      const rot = lj(e, 0, a), steer = lj(e, 1, a), vib = e.j[2] ?? 0;
      if (active) {
        active.pose(rot, steer, vib, t, night, e.speed < 0.2 && !(e as { arrived?: boolean }).arrived);
      } else {
        drumG.rotation.x = rot * 0.95;
        for (const w of rw) w.rotation.x = rot;
        drumG.position.y = 0.78 + (vib > 0.5 ? Math.sin(t * 90) * 0.012 : 0);
      }
    },
  };
}

// ================================================================== forklift
export function forkliftModel(detail: () => VehicleDetail = () => 0): Model {
  const mm = M();
  const root = new THREE.Group(), fallback = new THREE.Group();
  root.add(fallback);
  const wr: THREE.Object3D[] = [];
  for (const [x, z, r] of [[-0.62, 0.25, 0.36], [0.62, 0.25, 0.36], [-0.55, -0.75, 0.3], [0.55, -0.75, 0.3]] as const) {
    const w = wheel(r, 0.3); w.position.set(x, r, z); fallback.add(w); wr.push(w);
  }
  fallback.add(box(1.25, 0.65, 1.64, mm.yellow, { y: 0.75, z: -0.42, r: 0.1 }));
  fallback.add(box(1.3, 0.75, 0.6, mat({ color: 0x3b3e44, rough: 0.6, metal: 0.4, vc: true }), { y: 0.85, z: -1.0, r: 0.15 }));
  for (const [x, z] of [[-0.55, 0.22], [0.55, 0.22], [-0.55, -0.6], [0.55, -0.6]]) fallback.add(box(0.07, 1.25, 0.07, mm.dark, { x, y: 1.7, z }));
  fallback.add(box(1.2, 0.06, 0.96, mm.dark, { y: 2.33, z: -0.19 }));
  fallback.add(box(0.5, 0.3, 0.45, mm.dark, { y: 1.22, z: -0.15 })); // seat
  fallback.add(box(0.5, 0.55, 0.1, mm.dark, { y: 1.62, z: -0.4 }));   // backrest
  const op = operator(0xf2c22b); op.position.set(0, 1.37, -0.18); fallback.add(op);
  const mastY = 0.10, mastZ = 0.39;
  const loadY = FORK_LOAD_DY - mastY, loadZ = FORK_REACH - mastZ;
  const mast = new THREE.Group(); mast.name = 'mast'; mast.position.set(0, mastY, mastZ); fallback.add(mast);
  for (const s of [-1, 1]) mast.add(box(0.1, 2.2, 0.12, mm.dark, { x: s * 0.42, y: 1.1 }));
  mast.add(box(0.95, 0.08, 0.1, mm.dark, { y: 2.15 }));
  const innerMast = new THREE.Group(); innerMast.name = 'inner_mast'; mast.add(innerMast);
  for (const s of [-1, 1]) innerMast.add(box(0.06, 2.0, 0.09, mm.dark, { x: s * 0.31, y: 1.05 }));
  innerMast.add(box(0.68, 0.08, 0.08, mm.dark, { y: 2.02 }));
  const carriage = new THREE.Group(); carriage.name = 'carriage'; mast.add(carriage);
  carriage.add(box(1.0, 0.5, 0.08, mm.dark, { y: 0.3, z: 0.12 }));
  const tines = new THREE.Group(); tines.name = 'fork_tines'; carriage.add(tines);
  const bladeStart = 0.14, bladeEnd = loadZ + 0.60;
  for (const s of [-1, 1]) tines.add(box(0.12, 0.040, bladeEnd - bladeStart, mm.steel,
    { x: s * 0.33, y: loadY + 0.044, z: (bladeStart + bladeEnd) / 2 }));
  const fallbackLoad = new THREE.Group(); fallbackLoad.name = 'fork_load'; fallbackLoad.position.set(0, loadY, loadZ); carriage.add(fallbackLoad);
  bakeGrime(fallback, 1.4, 0.35, 31); freeze(fallback);

  const cargo = new THREE.Group();
  fallbackLoad.add(cargo);
  const loadLod = vehicleLodInstance(forkliftAsset, (asset) => {
    asset.root.traverse((o) => { o.userData.pickRoot = root; });
  });
  let mounted: ReturnType<typeof forkliftAsset>;
  let lastKey = '';
  return {
    root,
    update(e, a, _time, night) {
      const active = loadLod(detail());
      if (active !== mounted) {
        (mounted?.root ?? fallback).removeFromParent();
        root.add(active?.root ?? fallback);
        (active?.load ?? fallbackLoad).add(cargo);
        mounted = active;
      }
      const rot = lj(e, 0, a), steer = lj(e, 1, a), fork = lj(e, 2, a), tilt = lj(e, 3, a);
      if (active) {
        active.pose(rot, steer, fork, tilt, night, e.speed < 0.2 && !(e as { arrived?: boolean }).arrived);
      } else {
        for (const w of wr) w.rotation.x = rot;
        wr[2].rotation.y = wr[3].rotation.y = -steer;
        innerMast.position.y = forkliftInnerMastLift(fork);
        carriage.position.y = fork;
        mast.rotation.x = -tilt;
      }
      const code = Math.round(e.j[4] ?? 0), units = e.j[5] ?? 0;
      const key = code + ':' + Math.ceil(units);
      if (key !== lastKey) {
        lastKey = key;
        buildCargo(cargo, code, units, 'fork');
        cargo.traverse((o) => { o.userData.pickRoot = root; });
      }
    },
  };
}
export { PAL };
export type { Entity };
