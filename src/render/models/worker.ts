import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

export type WorkerLod = 0 | 1 | 2;
export type WorkerGeometries = readonly [THREE.BufferGeometry, THREE.BufferGeometry, THREE.BufferGeometry];

export const WORKER_JOINTS = {
  hipY: .95, torsoY: .05, neckY: .58,
  shoulderX: .22, shoulderY: .50, elbow: .30, wrist: .276,
  thighX: .10, thighY: -.05, knee: .44, ankle: .40, sole: .081,
} as const;

/** Project a standing worker's height and depth onto the orthographic screen's vertical axis. */
export function workerScreenHeight(pxPerMetre: number, elevation: number) {
  const height = 1.89, depth = .5;
  return pxPerMetre * (height * Math.cos(elevation) + depth * Math.sin(elevation));
}

export function workerLod(heightPx: number, previous: WorkerLod, quality: 'high' | 'medium' | 'low'): WorkerLod {
  const scale = quality === 'high' ? 1 : quality === 'medium' ? 1.1 : 1.25;
  if (heightPx >= (previous === 0 ? 64 : 76) * scale) return 0;
  return heightPx >= (previous === 2 ? 36 : 30) * scale ? 1 : 2;
}

function extruded(points: [number, number][], depth: number, bevel: number) {
  const shape = new THREE.Shape(points.map(([x, y]) => new THREE.Vector2(x, y)));
  return new THREE.ExtrudeGeometry(shape, {
    depth, bevelEnabled: bevel > 0, bevelThickness: bevel, bevelSize: bevel, bevelSegments: 1,
  });
}

function vest(lod: WorkerLod) {
  if (lod === 2) return new THREE.BoxGeometry(.4, .56, .24).translate(0, .28, 0);
  return extruded([[-.15, .02], [.15, .02], [.18, .47], [.142, .54], [-.142, .54], [-.18, .47]], .194, lod === 0 ? .02 : .008)
    .translate(0, 0, -.097);
}

/** Reflective tape on the close vest's front and back, painted into the existing surface. */
let vestMap: THREE.DataTexture | undefined;
export function workerVestMap() {
  if (vestMap) return vestMap;
  const size = 64;
  const pixels = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const shoulder = Math.abs(Math.abs(x - 31.5) - 14);
    const tape = y >= 12 && y <= 17 || y >= 18 && y <= 58 && shoulder <= 2.5;
    const edge = y >= 11 && y <= 18 || y >= 18 && y <= 59 && shoulder <= 4;
    const offset = (y * size + x) * 4;
    const value = tape ? 255 : edge ? 132 : 218;
    pixels.fill(value, offset, offset + 3);
    pixels[offset + 3] = 255;
  }
  const map = new THREE.DataTexture(pixels, size, size);
  map.colorSpace = THREE.SRGBColorSpace;
  map.magFilter = THREE.LinearFilter;
  map.minFilter = THREE.LinearMipmapLinearFilter;
  map.generateMipmaps = true;
  map.needsUpdate = true;
  return vestMap = map;
}

function vestClose() {
  const g = vest(0);
  const pos = g.attributes.position, norm = g.attributes.normal, uv = g.attributes.uv;
  for (let i = 0; i < pos.count; i++) {
    // Keep the side panels solid. Use mirrored placement on the two broad faces.
    const u = Math.abs(norm.getZ(i)) > .5 ? pos.getX(i) / .4 + .5 : 0;
    uv.setXY(i, u, pos.getY(i) / .56);
  }
  return g;
}

function head(lod: WorkerLod) {
  // The low-poly face reaches the collar so the far figure needs no separate neck surface.
  if (lod === 2) return new THREE.SphereGeometry(.115, 6, 3).scale(1, 1.13, 1).translate(0, .098, 0);
  const pieces: THREE.BufferGeometry[] = [
    new THREE.SphereGeometry(.115, 10, lod === 0 ? 6 : 5).translate(0, .12, 0),
    new THREE.CylinderGeometry(.052, .055, .084, lod === 0 ? 8 : 6, 1, true),
  ];
  if (lod === 0) for (const x of [-.038, .038]) {
    pieces.push(new THREE.OctahedronGeometry(.016).scale(.85, 1, .55).translate(x, .118, .106));
  }
  return mergeGeometries(pieces.map((piece, i) => {
    const flat = piece.index ? piece.toNonIndexed() : piece;
    if (lod === 0) {
      const color = new Float32Array(flat.attributes.position.count * 3).fill(i < 2 ? 1 : .045);
      flat.setAttribute('color', new THREE.BufferAttribute(color, 3));
    }
    return flat;
  }))!;
}

/** Revolved primitives also index triangles at the collapsed ends of their profiles. */
function removePoleTriangles(geo: THREE.BufferGeometry) {
  const index = geo.index!, positions = geo.attributes.position;
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  const faces: number[] = [];
  for (let i = 0; i < index.count; i += 3) {
    const ia = index.getX(i), ib = index.getX(i + 1), ic = index.getX(i + 2);
    a.fromBufferAttribute(positions, ia);
    b.fromBufferAttribute(positions, ib).sub(a);
    c.fromBufferAttribute(positions, ic).sub(a);
    if (b.cross(c).lengthSq() > 1e-16) faces.push(ia, ib, ic);
  }
  geo.setIndex(faces);
  return geo;
}

function hardHat(lod: WorkerLod) {
  // One continuous shell, including the brim. Give the front a short peak and the crown a molded ridge.
  const silhouette = lod === 0
    ? [[0, .157], [.127, .157], [.153, .160], [.155, .173], [.133, .179], [.125, .214], [.091, .254], [0, .283]]
    : lod === 1
      ? [[0, .155], [.153, .162], [.154, .176], [.123, .192], [.096, .248], [0, .281]]
      : [[0, .148], [.155, .173], [.104, .240], [0, .279]];
  const geo = new THREE.LatheGeometry(silhouette.map(([r, y]) => new THREE.Vector2(r, y)), [12, 10, 8][lod]);
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    const peak = y < .178 ? Math.max(0, (z - .055) / .1) ** 2 * .047 : 0;
    const ridge = lod === 0 && y > .21 ? Math.max(0, 1 - Math.abs(x) / .045) * .008 : 0;
    pos.setXYZ(i, x, y + ridge, z * 1.04 + peak);
  }
  removePoleTriangles(geo).computeVertexNormals();
  return geo;
}

function limb(lod: WorkerLod, radius: number, reach: number, jointOverlap: number) {
  const length = reach + jointOverlap, center = (jointOverlap - reach) / 2;
  if (lod === 2) {
    const width = radius * 1.65;
    const g = new THREE.BoxGeometry(width, length, width);
    const pos = g.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      if (pos.getY(i) < 0) pos.setXYZ(i, pos.getX(i) * .76, pos.getY(i), pos.getZ(i) * .76);
    }
    g.computeVertexNormals();
    return g.translate(0, center, 0);
  }
  const [caps, sides] = lod === 0 ? [2, 8] : [1, 6];
  return removePoleTriangles(new THREE.CapsuleGeometry(radius, length - 2 * radius, caps, sides))
    .translate(0, center, 0);
}

function pelvis(lod: WorkerLod) {
  // Round the waist in all tiers so it has no broad horizontal lid at hip height.
  return new THREE.SphereGeometry(1, [10, 8, 6][lod], [5, 4, 2][lod]).scale(.182, .116, .117).translate(0, -.043, 0);
}

function boot(lod: WorkerLod) {
  // Slope the instep toward the toe while keeping every LOD's sole on the same plane.
  const g = lod === 2 ? new THREE.BoxGeometry(.12, .081, .218).translate(0, -.0405, .035)
    : extruded([[-.046, -.070], [.046, -.070], [.056, .107], [.035, .145], [-.035, .145], [-.056, .107]],
      lod === 0 ? .059 : .081, lod === 0 ? .011 : 0).rotateX(Math.PI / 2).translate(0, lod === 0 ? -.011 : 0, 0);
  const pos = g.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const y = pos.getY(i);
    pos.setY(i, y - .024 * ((pos.getZ(i) + .081) / .237) * ((y + .081) / .081));
  }
  g.computeVertexNormals();
  return g;
}

function makeWorkerBodyGeometries() {
  const tiers = (make: (lod: WorkerLod) => THREE.BufferGeometry): WorkerGeometries => [make(0), make(1), make(2)];
  return {
    torso: [vestClose(), vest(1), vest(2)] as WorkerGeometries,
    pelvis: tiers(pelvis),
    head: tiers(head),
    hat: tiers(hardHat),
    upperArm: tiers((lod) => limb(lod, .061, .325, .038)),
    forearm: tiers((lod) => limb(lod, .049, WORKER_JOINTS.wrist, .032)),
    thigh: tiers((lod) => limb(lod, .072, .457, .02)),
    shin: tiers((lod) => limb(lod, .062, .435, .03)),
    boot: tiers(boot),
  };
}

let bodyGeometries: ReturnType<typeof makeWorkerBodyGeometries> | undefined;
export function workerBodyGeometries() {
  return bodyGeometries ??= makeWorkerBodyGeometries();
}
