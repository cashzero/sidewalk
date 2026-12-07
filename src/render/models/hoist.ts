import * as THREE from 'three';
import type { Building } from '../../sim/building.ts';
import type { Hoist } from '../../sim/agents/hoist.ts';
import { HOIST, hoistStopY } from '../../sim/hoistGeometry.ts';
import { box, boxBetween, merge, mat } from '../kit.ts';
import { bindHoistAsset, hoistAsset, HOIST_BRIDGE, HOIST_GATE } from './hoistAsset.ts';
import { vehicleLodInstance, type VehicleDetail } from './vehicleAsset.ts';
import { lj, type Model } from './vehicles.ts';

function fallbackHoist() {
  const root = new THREE.Group();
  root.name = 'hoist';
  const group = (parent: THREE.Object3D, name: string) => {
    const child = new THREE.Group();
    child.name = name;
    parent.add(child);
    return child;
  };
  const steel = mat({ color: 0x9ca2a0, rough: .68, metal: .22 });
  const orange = mat({ color: 0xd16c38, rough: .62 });
  const dark = mat({ color: 0x454b4f, rough: .73 });
  const car = group(root, 'car'), sill = group(car, 'car_sill'), templates = group(root, 'templates');
  sill.position.x = HOIST.sillX;
  car.add(box(HOIST.carWidth, .176, HOIST.carDepth, dark, { x: HOIST.carX, y: -.088 }));
  car.add(box(1.64, .12, 2.26, orange, { x: HOIST.carX, y: 2.21 }));
  for (const z of [-1.078, 1.078]) {
    car.add(box(1.43, .55, .045, orange, { x: .2, y: .32, z }));
    for (const x of [-.53, .94]) car.add(box(.082, 2.16, .082, orange, { x, y: 1.10, z }));
    for (let i = 0; i < 7; i++) car.add(box(1.43, .026, .025, steel, { x: .2, y: .68 + i * .23, z }));
  }
  car.add(box(.12, 2.57, .60, dark, { x: 1.042, y: 1.19 }));
  const geometry = (w: number, h: number, d: number, x: number, y: number, z: number) =>
    new THREE.BoxGeometry(w, h, d).translate(x, y, z);
  const template = (parts: THREE.BufferGeometry[], name: string) => {
    const mesh = new THREE.Mesh(merge(parts), steel);
    mesh.name = name;
    templates.add(mesh);
  };
  const mast: THREE.BufferGeometry[] = [], deck: THREE.BufferGeometry[] = [];
  const vector = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
  for (const x of [-.317, .317]) for (const z of [-.317, .317]) mast.push(geometry(.09, 1.486, .09, x, .75, z));
  for (const side of [-1, 1]) {
    const p = side * .317;
    mast.push(geometry(.64, .054, .054, 0, .12, p), geometry(.054, .054, .64, p, .12, 0));
    mast.push(boxBetween(vector(-.29, .12, p), vector(.29, 1.42, p), .054),
      boxBetween(vector(p, .12, -.29), vector(p, 1.42, .29), .054));
    const z = side * HOIST.landingHalf;
    deck.push(geometry(HOIST_BRIDGE - .1, .059, .045, -HOIST_BRIDGE / 2, 1.11, z),
      geometry(.075, 2.1, .074, -HOIST_GATE.setback, 1.05, side * HOIST_GATE.half));
    for (const x of [-HOIST_BRIDGE + .10, -1.8]) deck.push(geometry(.059, 1.11, .055, x, .54, z));
  }
  mast.push(geometry(.076, 1.49, .10, -.394, .75, 0));
  deck.push(geometry(HOIST_BRIDGE, .13, 2.43, -HOIST_BRIDGE / 2, -.065, 0));
  template(mast, 'mast_segment');
  template(deck, 'landing_platform');
  template([-1, 1].map((s) => geometry(5.3, .083, .09, 2.65, -.18, s * 1.52)), 'mast_tie');
  for (const [side, sign] of [['left', -1], ['right', 1]] as const) {
    const panel = (width: number, height: number) => [
      geometry(.047, .22, width - .06, 0, .16, -sign * width / 2),
      geometry(.051, height, .044, 0, height / 2, -sign * (width - .026)),
      ...[.65, .96, 1.27, 1.58, height - .06].map((y) => geometry(.033, .03, width - .04, 0, y, -sign * width / 2)),
    ];
    const hinge = group(car, `car_${side}`);
    hinge.position.set(-.55, 0, sign * 1.04);
    hinge.add(new THREE.Mesh(merge(panel(1.024, 2.10)), orange));
    template(panel(1.16, 1.95), `landing_${side}`);
  }
  return bindHoistAsset(root);
}

export function hoistModel(b: Building, detail: () => VehicleDetail, getCutLevel: () => number = () => 99): Model {
  const root = new THREE.Group();
  const fallback = fallbackHoist();
  const load = vehicleLodInstance(hoistAsset, (asset) => {
    asset.root.traverse((o) => { o.userData.pickRoot = root; });
  });
  let mounted = fallback, top = -1, edge = 0, secs = -1, lastCut = 99;
  root.add(fallback.root);
  return {
    root,
    update(e, a) {
      const desired = detail();
      const asset = load(desired) ?? (desired === false ? fallback : mounted);
      const ho = e as Hoist;
      const cut = getCutLevel();
      const rawLevel = ho.topLevel;
      const level = cut < 99 ? Math.min(rawLevel, Math.max(0, cut)) : rawLevel;
      const rawSecs = Math.round(e.j[2] ?? ho.mastSections ?? 0);
      const mastSecs = cut < 99
        ? Math.min(rawSecs > 0 ? rawSecs : 999, Math.max(2, Math.ceil((hoistStopY(b, level) - b.levelY(0) + 2.4) / HOIST.sectionHeight)))
        : rawSecs;
      const x = b.rect.x1 - e.x;
      const swapped = mounted !== asset;
      if (swapped) {
        mounted.root.removeFromParent();
        mounted = asset;
        root.add(mounted.root);
      }
      if (swapped || top !== level || edge !== x || secs !== mastSecs || lastCut !== cut) {
        top = level; edge = x; secs = mastSecs; lastCut = cut;
        mounted.layout(Array.from({ length: top + 1 }, (_, i) => hoistStopY(b, i)), edge, mastSecs > 0 ? mastSecs : undefined);
      }
      const carY = lj(e, 0, a);
      mounted.car.visible = cut >= 99 || carY <= hoistStopY(b, level) + 0.5;
      mounted.pose(carY, lj(e, 1, a));
    },
  };
}
