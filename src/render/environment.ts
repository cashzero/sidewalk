import * as THREE from 'three';
import { M, mat, box, cyl, PAL, TEX, bakeGrime, merge, tint, flattenBaked, showMergeTail } from './kit.ts';
import { facadeGeometry, facadeMaterial } from './facade.ts';
import { CityBuilder } from './city.ts';
import { CITY_BLOCKS, CITY_EDGE, CITY_PLAN, CITY_STREETS_X, CITY_STREETS_Z, CITY_STREET_HALF, PROPS, GATE_TILES, DRIVEWAY_HALF, tileCx, tileCz, type PropDef } from '../sim/layout.ts';
import { LOT } from '../sim/config.ts';
import { hash2, Rng } from '../core/rng.ts';
import { soldierPileTop } from '../sim/pileRigGeometry.ts';
import { LAG, forEachLaggingBox } from '../sim/lagging.ts';
import { WORKER_JOINTS } from './models/worker.ts';
import { gateGuard } from './models/workerCrew.ts';
import type { World } from '../sim/world.ts';

function soldierPileGeometry() {
  const h = .14, flange = .109, web = .017;
  const outline = new THREE.Shape([
    [-h, -h], [h, -h], [h, -flange], [web, -flange], [web, flange], [h, flange],
    [h, h], [-h, h], [-h, flange], [-web, flange], [-web, -flange], [-h, -flange],
  ].map(([x, z]) => new THREE.Vector2(x, z)));
  return new THREE.ExtrudeGeometry(outline, { depth: 1, bevelEnabled: false }).rotateX(Math.PI / 2);
}
let soldierPile: THREE.BufferGeometry | undefined;

/**
 * A street tree's canopy: four overlapping icospheres (subdivided once). The faces of one that lie inside another are
 * never seen, nor do they change the shadow, so they are left out: about a quarter of the triangles. A face is
 * inside when all three corners are within the sphere inscribed in the other icosphere (0.934 of its radius).
 */
export function canopyGeometry(): THREE.BufferGeometry {
  const blobs = [0, 1, 2, 3].map((k) => ({ r: 1.4 - k * 0.15, c: new THREE.Vector3(Math.cos(k * 2.1) * 0.7, 3.4 + k * 0.35, Math.sin(k * 2.1) * 0.7) }));
  const v = new THREE.Vector3();
  return merge(blobs.map(({ r, c }, i) => {
    const s = new THREE.IcosahedronGeometry(r, 1).translate(c.x, c.y, c.z); // not indexed: three vertices per face
    const p = s.attributes.position, faces: number[] = [];
    for (let f = 0; f < p.count / 3; f++) {
      const buried = blobs.some((o, j) => j !== i && [0, 1, 2].every((n) => v.fromBufferAttribute(p, f * 3 + n).distanceTo(o.c) < o.r * 0.93));
      if (!buried) faces.push(f);
    }
    const out = new THREE.BufferGeometry();
    for (const [name, a] of Object.entries(s.attributes) as [string, THREE.BufferAttribute][]) {
      const arr = new Float32Array(faces.length * 3 * a.itemSize);
      faces.forEach((f, n) => arr.set((a.array as Float32Array).subarray(f * 3 * a.itemSize, (f + 1) * 3 * a.itemSize), n * 3 * a.itemSize));
      out.setAttribute(name, new THREE.BufferAttribute(arr, a.itemSize));
    }
    return out;
  }));
}
/** Timber lagging comes in two shades (alternate planks); the pit-edge rail is red and white. */
const LAG_A = 0x9c7750, LAG_B = 0x846240, RAIL_RED = 0xd2382f, RAIL_WHITE = 0xf2f2ee;

export class Environment {
  group = new THREE.Group();
  nightMats: { m: THREE.MeshStandardMaterial; k: number }[] = [];
  lampLights: THREE.SpotLight[] = [];
  barriers: { arm: THREE.Object3D; gate: { i: number; j: number }; gx: number; gz: number }[] = [];
  /** Gate guards standing at the guard houses: they turn to the lane and signal with the wand while the barrier is up. */
  guards: (ReturnType<typeof gateGuard> & { barrier: number; yaw: number })[] = [];
  /** Dynamic deep-pit soldier piles, lagging planks and edge guardrails (rebuilt when Pit.wallVer changes). */
  private pitWallGroup = new THREE.Group();
  private pitWallVer = '';
  private pitWallMats?: { pile: THREE.Material; lag: THREE.Material; lagActive: THREE.Material; wedge: THREE.Material; rail: THREE.Material };
  /** Actively sliding timber lagging planks (updated per-frame without rebuilding merged pit geometry). */
  private activeLagMesh?: THREE.InstancedMesh;
  private activeLagM4 = new THREE.Matrix4();
  private activeLagQ = new THREE.Quaternion();
  private activeLagV = new THREE.Vector3();
  private activeLagS = new THREE.Vector3();
  private rng = new Rng(77);

  build(w: World) {
    const g = this.group;
    // ---------------------------------------------------------- ground & roads
    // city ground, 40 m past the edge of the city, with the construction lot cut out (excavations must stay visible)
    const W = CITY_EDGE.x + 40, H = CITY_EDGE.z + 40;
    const shape = new THREE.Shape([new THREE.Vector2(-W, -H), new THREE.Vector2(W, -H), new THREE.Vector2(W, H), new THREE.Vector2(-W, H)]);
    shape.holes.push(new THREE.Path([new THREE.Vector2(LOT.x0, -LOT.z0), new THREE.Vector2(LOT.x0, -LOT.z1), new THREE.Vector2(LOT.x1, -LOT.z1), new THREE.Vector2(LOT.x1, -LOT.z0)]));
    const gg = new THREE.ShapeGeometry(shape);
    const guv = gg.attributes.uv, gp = gg.attributes.position;
    for (let i = 0; i < guv.count; i++) guv.setXY(i, gp.getX(i) / 6, gp.getY(i) / 6);
    const gm = mat({ color: 0xbdb8b0, rough: 0.95, map: TEX.paver() });
    const ground = new THREE.Mesh(gg, gm);
    ground.rotation.x = -Math.PI / 2; ground.position.y = -0.05; ground.receiveShadow = true;
    g.add(ground);
    const asphalt = mat({ color: 0xffffff, rough: 0.92, map: TEX.asphalt() });
    // The streets are cut at every crossing into pieces that meet edge to edge, corner on corner: the crossings
    // belong to the east-west streets and the north-south ones stop at them (two strips laid across each other
    // would be coplanar there, and a strip edge ending part-way along another leaves pixel cracks). The texture
    // is mapped in world space (one tile per 14 m), so it runs on unbroken across the cuts.
    const road = (x0: number, z0: number, x1: number, z1: number) => {
      const geo = new THREE.PlaneGeometry(x1 - x0, z1 - z0).rotateX(-Math.PI / 2).translate((x0 + x1) / 2, 0, (z0 + z1) / 2);
      const p = geo.attributes.position, uv = geo.attributes.uv;
      for (let i = 0; i < uv.count; i++) uv.setXY(i, p.getX(i) / 14, -p.getZ(i) / 14);
      const m = new THREE.Mesh(geo, asphalt); m.receiveShadow = true; g.add(m);
    };
    const cuts = (streets: number[], edge: number) => [-edge, ...streets.flatMap((c) => [c - CITY_STREET_HALF, c + CITY_STREET_HALF]), edge];
    const cx = cuts(CITY_STREETS_X, CITY_EDGE.x), cz = cuts(CITY_STREETS_Z, CITY_EDGE.z);
    for (const zc of CITY_STREETS_Z) for (let k = 0; k + 1 < cx.length; k++) road(cx[k], zc - CITY_STREET_HALF, cx[k + 1], zc + CITY_STREET_HALF);
    for (const xc of CITY_STREETS_X) for (let k = 0; k + 1 < cz.length; k += 2) road(xc - CITY_STREET_HALF, cz[k], xc + CITY_STREET_HALF, cz[k + 1]);
    // driveways to gates
    for (const gt of GATE_TILES) {
      const x = tileCx(gt.i), z = tileCz(gt.j);
      const horiz = gt.inDir[0] !== 0;
      const geo = new THREE.PlaneGeometry(horiz ? 12 : DRIVEWAY_HALF * 2, horiz ? DRIVEWAY_HALF * 2 : 12); geo.rotateX(-Math.PI / 2);
      const m = new THREE.Mesh(geo, asphalt); m.position.set(horiz ? x + 2 : x, 0.02, horiz ? z : z - 2); m.receiveShadow = true; g.add(m);
    }
    this.markings();
    this.sidewalks();
    this.cityBuildings();
    this.streetFurniture();
    this.hoarding();
    for (const p of PROPS) this.prop(p);
    // collapse thousands of static parts into one mesh per surface class (colours go into the vertices)
    flattenBaked(this.group);
    // dynamic deep-pit retaining walls stay separate so driven piles & lagging update live
    this.pitWallGroup.userData.dyn = true;
    this.group.add(this.pitWallGroup);
    this.rebuildPitWalls(w);
  }

  private markings() {
    const white = mat({ color: PAL.line, rough: 0.6 }), yellow = mat({ color: PAL.lineYellow, rough: 0.6 });
    const geos: THREE.BufferGeometry[] = [], ygeos: THREE.BufferGeometry[] = [];
    // Painted lines are flat strips 3 cm above the asphalt (only their top ever shows: as 2 cm boxes they cost six
    // times the triangles). Yellow lines sit 4 mm above the white ones: where a centre line runs into a zebra
    // crossing they would be coplanar.
    const add = (arr: THREE.BufferGeometry[], x: number, z: number, w: number, d: number) => arr.push(new THREE.PlaneGeometry(w, d).rotateX(-Math.PI / 2).translate(x, arr === ygeos ? 0.034 : 0.03, z));
    // each street is painted in runs between its crossings (and the edge of the city), stopping clear of the zebras:
    // solid white lane edges, the double yellow centre line in 3 m dashes every 6 m
    const runs = (crossings: number[], edge: number) => {
      const c = [-edge + 1, ...crossings.flatMap((v) => [v - 9, v + 9]), edge - 1];
      return Array.from({ length: c.length / 2 }, (_, k) => [c[2 * k], c[2 * k + 1]] as const);
    };
    for (const zc of CITY_STREETS_Z) for (const [a, b] of runs(CITY_STREETS_X, CITY_EDGE.x)) {
      add(geos, (a + b) / 2, zc - 4.4, b - a, 0.15); add(geos, (a + b) / 2, zc + 4.4, b - a, 0.15);
      for (let x = a; x + 3 <= b; x += 6) { add(ygeos, x + 1.5, zc - 0.12, 3, 0.12); add(ygeos, x + 1.5, zc + 0.12, 3, 0.12); }
    }
    for (const xc of CITY_STREETS_X) for (const [a, b] of runs(CITY_STREETS_Z, CITY_EDGE.z)) {
      add(geos, xc - 4.4, (a + b) / 2, 0.15, b - a); add(geos, xc + 4.4, (a + b) / 2, 0.15, b - a);
      for (let z = a; z + 3 <= b; z += 6) { add(ygeos, xc - 0.12, z + 1.5, 0.12, 3); add(ygeos, xc + 0.12, z + 1.5, 0.12, 3); }
    }
    // zebra crossings on every arm of every junction
    for (const cz of CITY_STREETS_Z) for (const cx of CITY_STREETS_X) {
      for (let k = -4; k <= 4; k++) {
        add(geos, cx + k * 1.0, cz - 7.2, 0.55, 2.6); add(geos, cx + k * 1.0, cz + 7.2, 0.55, 2.6);
        add(geos, cx - 7.2, cz + k * 1.0, 2.6, 0.55); add(geos, cx + 7.2, cz + k * 1.0, 2.6, 0.55);
      }
    }
    const a = new THREE.Mesh(merge(geos), white), b = new THREE.Mesh(merge(ygeos), yellow);
    a.receiveShadow = b.receiveShadow = true;
    this.group.add(a, b);
  }

  private sidewalks() {
    const sw = mat({ color: PAL.sidewalk, rough: 0.9, map: TEX.paver() });
    const curbM = mat({ color: PAL.curb, rough: 0.85 });
    const add = (x0: number, z0: number, x1: number, z1: number) => {
      const geo = new THREE.BoxGeometry(x1 - x0, 0.16, z1 - z0);
      const uv = geo.attributes.uv; for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * (x1 - x0) / 4, uv.getY(i) * (z1 - z0) / 4);
      const m = new THREE.Mesh(geo, sw); m.position.set((x0 + x1) / 2, 0.08, (z0 + z1) / 2); m.receiveShadow = true; this.group.add(m);
      const c = new THREE.Mesh(new THREE.BoxGeometry(x1 - x0 + 0.1, 0.2, z1 - z0 + 0.1), curbM); c.position.copy(m.position); c.position.y = 0.07; c.receiveShadow = true; this.group.add(c);
    };
    // around the site (outside hoarding) — leave the driveway of the one gate
    add(-69, -49, 18.5, -44); add(25.5, -49, 69, -44);
    add(-69, 44, 69, 49); add(-69, -44, -64, 44);
    add(64, -44, 69, 44);
    // around city blocks
    for (const b of CITY_BLOCKS) add(b.x0, b.z0, b.x1, b.z1);
  }

  /** What the neighbourhood's builder left for the street furniture: park and school trees, driveways to keep clear. */
  private city?: CityBuilder;
  private facades?: THREE.Mesh;
  /** Street trees' canopies, the trees of the parks and school grounds last: [street trees, all]. */
  private canopy?: THREE.InstancedMesh;
  private canopyCount: [number, number] = [0, 0];
  /** Whether the contents of the blocks round the site are drawn (`setCityShown`). */
  cityShown = true;
  /**
   * Draw or leave out the contents of the blocks round the site: buildings, parks, the school, car parks and their
   * trees. The streets stay, with their trees, lamps and lights. Their parts are merged with the rest of the scenery
   * (no draw calls of their own), as its last parts, so this only shortens the draw (`showMergeTail`).
   */
  setCityShown(on: boolean) {
    this.cityShown = on;
    showMergeTail(this.group, on);
    if (this.facades) this.facades.visible = on;
    if (this.city) this.city.group.visible = on; // anything of it left unmerged
    if (this.canopy) this.canopy.count = this.canopyCount[on ? 1 : 0];
  }
  private cityBuildings() {
    const city = new CityBuilder();
    city.build(CITY_BLOCKS, CITY_PLAN);
    city.group.userData.mergeTail = true;
    this.group.add(city.group);
    const fm = facadeMaterial();
    this.nightMats.push({ m: fm, k: 1.3 });
    const facades = new THREE.Mesh(facadeGeometry(city.walls), fm);
    facades.name = 'city-facades'; // named: stays out of the per-class merge
    facades.castShadow = true; facades.receiveShadow = true;
    this.group.add(facades);
    this.city = city; this.facades = facades;
  }

  private streetFurniture() {
    // trees: open-ended trunks (the foot is under the pavement, the top inside the canopy)
    const trunkG = new THREE.CylinderGeometry(0.15, 0.22, 2.6, 6, 1, true); trunkG.translate(0, 1.3, 0);
    const canopyG = canopyGeometry();
    // rows 7.5 m either side of a street's centre line: on the site's pavement, or 1.5 m inside the kerb of a block.
    // The two streets round the site have one every 9 m (listed first and in this order: each tree's size, turn and
    // shade follow its index).
    const pos: [number, number][] = [];
    for (let x = -100; x <= 100; x += 9) { if (Math.abs(x - 22) < 6 || Math.abs(x + 74) < 8 || Math.abs(x - 74) < 8) continue; pos.push([x, -46.5], [x, 46.5], [x, -61.5], [x, 61.5]); }
    for (let z = -80; z <= 80; z += 9) { if (Math.abs(z + 54) < 8 || Math.abs(z - 54) < 8) continue; pos.push([-66.5, z], [66.5, z], [-81.5, z], [81.5, z]); }
    const filtered = pos.filter(([x, z]) => !(x > -64 && x < 64 && z > -44 && z < 44));
    // The outer ring, and those two streets where they run on past it to the edge of the city: one every 18 m (a
    // tree is about 300 triangles, and a row every 9 m out there would take the scenery past its budget).
    const clear = (v: number, crossings: number[]) => crossings.every((c) => Math.abs(v - c) >= 8);
    const every18 = (edge: number) => { const out: number[] = []; for (let v = 9; v <= edge - 2; v += 18) out.push(-v, v); return out; };
    const ringX = Math.max(...CITY_STREETS_X), ringZ = Math.max(...CITY_STREETS_Z);
    for (const zc of CITY_STREETS_Z) for (const x of every18(CITY_EDGE.x)) {
      if (clear(x, CITY_STREETS_X) && !(Math.abs(zc) < ringZ && Math.abs(x) < ringX)) filtered.push([x, zc - 7.5], [x, zc + 7.5]);
    }
    for (const xc of CITY_STREETS_X) for (const z of every18(CITY_EDGE.z)) {
      if (clear(z, CITY_STREETS_Z) && !(Math.abs(xc) < ringX && Math.abs(z) < ringZ)) filtered.push([xc - 7.5, z], [xc + 7.5, z]);
    }
    // none on a driveway or in front of a gateway; then the trees of the parks and the school grounds
    const keepOut = this.city?.keepOut ?? [];
    const free = ([x, z]: [number, number]) => !keepOut.some((r) => x > r.x0 && x < r.x1 && z > r.z0 && z < r.z1);
    const street = filtered.filter(free);
    filtered.splice(0, filtered.length, ...street, ...(this.city?.trees ?? []));
    // canopies are instanced (one colour per tree); trunks and lamp posts are plain static parts and end up in the
    // merged scenery, where they cost no draw call of their own
    const trunkM = mat({ color: 0x6b4f3a, rough: 0.9 });
    const canopy = new THREE.InstancedMesh(canopyG, mat({ color: PAL.tree, rough: 0.85 }), filtered.length);
    const m4 = new THREE.Matrix4(), col = new THREE.Color();
    filtered.forEach(([x, z], i) => {
      const s = 0.8 + hash2(i, 3) * 0.45, yaw = hash2(i, 4) * 6;
      m4.makeRotationY(yaw).scale(new THREE.Vector3(s, s, s)).setPosition(x, 0.1, z);
      canopy.setMatrixAt(i, m4);
      canopy.setColorAt(i, col.setHSL(0.25 + hash2(i, 5) * 0.06, 0.38, 0.36 + hash2(i, 6) * 0.1));
      const trunk = new THREE.Mesh(trunkG, trunkM);
      trunk.position.set(x, 0.1, z); trunk.rotation.y = yaw; trunk.scale.setScalar(s); trunk.castShadow = true;
      trunk.userData.mergeTail = i >= street.length; // a park's or the school's: hidden with the blocks
      this.group.add(trunk);
    });
    canopy.castShadow = true; canopy.receiveShadow = true;
    this.group.add(canopy);
    this.canopy = canopy; this.canopyCount = [street.length, filtered.length];
    // street lamps 20 cm outside both edges of every street, the arm out over it: every 24 m on the site's side, the
    // far side staggered by 12 m; none at a junction, nor at the site gate's driveway
    const lampPos: [number, number, number][] = [];
    const every24 = (first: number, edge: number) => { const out: number[] = []; for (let v = first - 24 * Math.floor((first + edge - 4) / 24); v <= edge - 4; v += 24) out.push(v); return out; };
    for (const zc of CITY_STREETS_Z) {
      const toSite = -Math.sign(zc);
      for (const [first, s] of [[-96, toSite], [-84, -toSite]]) for (const x of every24(first, CITY_EDGE.x)) {
        const z = zc + s * (CITY_STREET_HALF + 0.2);
        if (clear(x, CITY_STREETS_X) && free([x, z]) && !(Math.abs(x - 22) < 6 && Math.abs(z + 48.8) < 0.1)) lampPos.push([x, z, s > 0 ? Math.PI : 0]);
      }
    }
    for (const xc of CITY_STREETS_X) {
      const toSite = -Math.sign(xc);
      for (const [first, s] of [[-72, toSite], [-60, -toSite]]) for (const z of every24(first, CITY_EDGE.z)) {
        const x = xc + s * (CITY_STREET_HALF + 0.2);
        if (clear(z, CITY_STREETS_Z) && free([x, z])) lampPos.push([x, z, s > 0 ? -Math.PI / 2 : Math.PI / 2]);
      }
    }
    const poleG = merge([new THREE.CylinderGeometry(0.08, 0.11, 7, 6).translate(0, 3.5, 0), new THREE.BoxGeometry(0.1, 0.1, 1.6).translate(0, 6.95, 0.75)]);
    const headG = new THREE.BoxGeometry(0.35, 0.14, 0.6).translate(0, 6.85, 1.5);
    const poleM = mat({ color: 0x5b6067, rough: 0.5, metal: 0.6 });
    const headMat = mat({ color: 0xdddddd, emissive: 0xffd9a0, ei: 0, rough: 0.3 });
    this.nightMats.push({ m: headMat, k: 3 });
    const head = new THREE.InstancedMesh(headG, headMat, lampPos.length);
    lampPos.forEach(([x, z, r], i) => {
      m4.makeRotationY(r).setPosition(x, 0.1, z); head.setMatrixAt(i, m4);
      const pole = new THREE.Mesh(poleG, poleM);
      pole.position.set(x, 0.1, z); pole.rotation.y = r; pole.castShadow = true;
      this.group.add(pole);
    });
    this.group.add(head);
    // traffic lights on two corners of every junction
    for (const cz of CITY_STREETS_Z) for (const cx of CITY_STREETS_X) for (const [dx, dz] of [[-6, -6], [6, 6]]) {
      const tl = new THREE.Group(); tl.position.set(cx + dx, 0.1, cz + dz);
      tl.add(cyl(0.1, 0.1, 4.5, M().dark, { y: 2.25 }), box(0.35, 1.0, 0.3, M().dark, { y: 4.2 }));
      tl.add(box(0.2, 0.2, 0.05, mat({ color: 0x20c040, emissive: 0x20ff40, ei: 0.8 }), { y: 3.95, z: 0.16 }));
      this.group.add(tl);
    }
  }

  private hoarding() {
    // site boundary hoarding panels (white with a blue band), closed but for the one gate (vehicle + pedestrian)
    const panelG = merge([new THREE.BoxGeometry(2.38, 2.4, 0.06).translate(0, 1.2, 0)]);
    const bandG = new THREE.BoxGeometry(2.4, 0.35, 0.08).translate(0, 2.05, 0);
    const postG = new THREE.BoxGeometry(0.1, 2.63, 0.1).translate(1.195, 1.315, -0.08); // tops clear of the 2.6 m container roofs; the corner post's face off the kerb line
    // each run is filled end to end: a whole number of panels, stretched slightly to fit, so no corner is left
    // open (the 2.4 m module used to leave 0.4–1.6 m gaps at three corners: openings besides the gate)
    const spots: [number, number, number, number][] = []; // x, z, yaw, stretch along the run
    const run = (x0: number, z0: number, x1: number, z1: number, yaw: number) => {
      const len = Math.hypot(x1 - x0, z1 - z0), n = Math.max(1, Math.round(len / 2.4));
      for (let k = 0; k < n; k++) spots.push([x0 + ((x1 - x0) * (k + 0.5)) / n, z0 + ((z1 - z0) * (k + 0.5)) / n, yaw, len / n / 2.4]);
    };
    // the gate opening is 9.6 m (two 3 m site lanes plus room for long vehicles swinging in from the street);
    // the pedestrian gate (turnstile booth) is the 2.2 m west of it
    run(LOT.x0, LOT.z0, 15.2, LOT.z0, 0); run(26.8, LOT.z0, LOT.x1, LOT.z0, 0);
    run(LOT.x0, LOT.z1, LOT.x1, LOT.z1, 0);
    run(LOT.x0, LOT.z0, LOT.x0, LOT.z1, Math.PI / 2);
    // (15 cm short of both corners: clear of the end posts of the north and south runs)
    run(LOT.x1, LOT.z0 + 0.15, LOT.x1, LOT.z1 - 0.15, Math.PI / 2);
    // plain static parts: they are merged with the rest of the scenery (the posts throw no shadow, as before)
    const panelM = mat({ color: 0xeeeeea, rough: 0.6, map: TEX.detail() }), bandM = mat({ color: 0x2f6fb0, rough: 0.5 });
    for (const [x, z, r, s] of spots) {
      for (const [geo, m, cast] of [[panelG, panelM, true], [bandG, bandM, true], [postG, M().dark, false]] as const) {
        const part = new THREE.Mesh(geo, m);
        part.position.set(x, 0, z); part.rotation.y = r; part.scale.set(s, 1, 1); part.castShadow = cast; part.receiveShadow = true;
        this.group.add(part);
      }
    }
    // gates: open sliding panels + barrier arms
    for (const gt of GATE_TILES) {
      const x = tileCx(gt.i), z = tileCz(gt.j);
      const horiz = gt.inDir[0] !== 0; // a gate in an east or west side would be travelled along x
      const gx = horiz ? LOT.x1 : x, gz = horiz ? z : LOT.z0;
      const gate = new THREE.Group(); gate.position.set(gx, 0, gz); gate.rotation.y = horiz ? Math.PI / 2 : 0;
      // posts clear of both lanes (lane centres ±1.5 m, widest vehicles ±1.3 m), header above the tallest
      // load (folded pump boom ~4.1 m)
      gate.add(box(0.35, 5.0, 0.35, M().dark, { x: -4.6, y: 2.5 }), box(0.35, 5.0, 0.35, M().dark, { x: 4.6, y: 2.5 }));
      gate.add(box(9.6, 0.5, 0.37, mat({ color: 0x2f6fb0, rough: 0.5 }), { y: 4.85 })); // 1 cm proud of the posts
      gate.add(box(6.6, 2.3, 0.08, mat({ color: 0xd8d8d4, rough: 0.6, metal: 0.4 }), { x: -8.1, y: 1.2, z: 0.25 })); // slid open
      const armPivot = new THREE.Group(); armPivot.position.set(-4.0, 1.0, -1.5);
      armPivot.add(box(0.4, 1.0, 0.4, mat({ color: 0xf2c22b, rough: 0.5 }), { y: -0.5 }));
      const arm = new THREE.Group(); arm.position.y = 0.05; arm.userData.dyn = true; armPivot.add(arm);
      // eight red and white lengths in one mesh (it swings, so it stays out of the merged scenery)
      const stripes = new THREE.Mesh(
        merge(Array.from({ length: 8 }, (_, k) => tint(new THREE.BoxGeometry(0.9, 0.1, 0.1).translate(0.45 + k * 0.9, 0, 0), k % 2 ? 0xd2382f : 0xf5f5f2)), true),
        mat({ color: 0xffffff, rough: 0.5, vc: true }));
      stripes.castShadow = true; stripes.receiveShadow = true;
      arm.add(stripes);
      gate.add(armPivot);
      this.barriers.push({ arm, gate: { i: gt.i, j: gt.j }, gx, gz });
      this.group.add(gate);
    }
    // pedestrian gate turnstile booth
    this.group.add(box(1.4, 2.4, 1.2, mat({ color: 0x2f6fb0, rough: 0.5 }), { x: 15.6, y: 1.2, z: -44.66 })); // outside the hoarding plane
  }

  /** A gate guard on the side of the guard house facing its gate, clear of the lanes. */
  private addGuard(hx: number, hz: number) {
    if (!this.barriers.length) return;
    let bi = 0, bd = Infinity;
    this.barriers.forEach((b, i) => { const d = Math.hypot(b.gx - hx, b.gz - hz); if (d < bd) { bd = d; bi = i; } });
    const b = this.barriers[bi];
    const dx = b.gx - hx, dz = b.gz - hz;
    // at the house corner nearest the gate, on the side the default camera (from +x/+z) sees, 1.5 m+ clear of the lanes
    const alongX = Math.abs(dx) > Math.abs(dz);
    const x = alongX ? hx + Math.sign(dx) * 1.0 : hx + 1.70, z = alongX ? hz + 1.70 : hz + Math.sign(dz) * 1.0;
    const yaw = Math.atan2(b.gx - x, b.gz - z);
    const guard = gateGuard();
    const { root, elbow } = guard;
    root.name = 'gate-guard';
    root.position.set(x, 0, z);
    root.rotation.y = yaw;
    root.userData.dyn = true;
    const grip = new THREE.Mesh(new THREE.SphereGeometry(.044, 8, 5), mat({ color: 0xd6a882, rough: .7 }));
    grip.position.y = -WORKER_JOINTS.wrist + .025;
    elbow.add(grip, cyl(.025, .025, .5, mat({ color: 0x701010, emissive: 0xff3010, ei: 0.6 }), {
      y: grip.position.y - .245, seg: 8, name: 'traffic-wand',
    }));
    this.group.add(root);
    this.guards.push({ ...guard, barrier: bi, yaw });
  }

  private prop(p: PropDef) {
    const mm = M();
    const g = new THREE.Group(); g.position.set(p.x, 0, p.z); g.rotation.y = p.yaw;
    switch (p.type) {
      case 'container': {
        const lvl = p.v ?? 0; const y0 = lvl * 2.62;
        const body = mat({ color: lvl ? 0xf4f4f0 : 0x2f6fd0, rough: 0.5, metal: 0.2, vc: true, map: TEX.detail() });
        g.add(box(p.w!, 2.6, p.d!, body, { y: y0 + 1.3, r: 0.04 }));
        for (let k = 0; k < 9; k++) g.add(box(p.w! + 0.04, 2.4, 0.05, body, { y: y0 + 1.3, z: -p.d! / 2 + 0.3 + k * ((p.d! - 0.6) / 8) }));
        g.add(box(0.06, 1.0, 1.4, mm.glass, { x: p.w! / 2 + 0.01, y: y0 + 1.5, z: -1.2 }), box(0.06, 1.0, 1.4, mm.glass, { x: p.w! / 2 + 0.01, y: y0 + 1.5, z: 1.5 }));
        g.add(box(0.06, 2.0, 0.9, mat({ color: 0x9aa0a6, rough: 0.5 }), { x: p.w! / 2 + 0.01, y: y0 + 1.0, z: 0.15 }));
        g.add(box(0.5, 0.45, 0.7, mat({ color: 0xdcdcd8, rough: 0.5 }), { x: p.w! / 2 + 0.3, y: y0 + 2.2, z: -2.4 })); // AC unit
        const win = mat({ color: 0x223, emissive: 0xffe0b0, ei: 0 }); this.nightMats.push({ m: win, k: 0.8 });
        g.add(box(0.05, 0.9, 1.3, win, { x: p.w! / 2 + 0.02, y: y0 + 1.5, z: -1.2 }));
        break;
      }
      case 'officeStair': {
        for (let k = 0; k < 8; k++) g.add(box(1.1, 0.08, 0.35, mm.steel, { y: 0.33 * (k + 1), z: -1.5 + k * 0.38 }));
        g.add(box(0.05, 3.2, 3.2, mm.steel, { x: 0.55, y: 1.8, rx: -0.75 }), box(1.4, 0.1, 1.2, mm.steel, { y: 2.6, z: 1.7 }));
        break;
      }
      case 'toilet': g.add(box(1.15, 2.3, 1.15, mat({ color: 0x2f6fd0, rough: 0.5, vc: true }), { y: 1.15, r: 0.05 }), box(1.2, 0.12, 1.2, mat({ color: 0xeeeeee, rough: 0.5 }), { y: 2.34 })); break;
      case 'canteen': {
        const body = mat({ color: 0xf4f4f0, rough: 0.5, vc: true });
        g.add(box(p.w!, 2.6, p.d!, body, { y: 1.3, r: 0.04 }), box(p.w! + 0.1, 0.2, p.d! + 0.1, mat({ color: 0x2f6fd0, rough: 0.5 }), { y: 2.65 }));
        for (let k = 0; k < 4; k++) g.add(box(0.05, 1.0, 1.3, mm.glass, { x: -p.w! / 2 - 0.01, y: 1.5, z: -3 + k * 2 }));
        break;
      }
      case 'waterTank': g.add(cyl(1.0, 1.0, 1.8, mat({ color: 0x2f6fd0, rough: 0.4, vc: true }), { y: 3.2 }), box(1.8, 2.3, 1.8, mm.steel, { y: 1.15 }).translateY(0)); g.children[1].scale.set(1, 1, 1); break;
      case 'generator': g.add(box(2.8, 1.6, 1.2, mat({ color: 0xf2b11d, rough: 0.5, vc: true }), { y: 0.9, r: 0.08 }), cyl(0.06, 0.06, 0.6, mm.dark, { x: 1.0, y: 1.9 })); break;
      case 'rebarShed': {
        const W = p.w!, D = p.d!, H = p.h!;
        for (const sx of [-1, 1]) for (let k = 0; k <= 3; k++) g.add(box(0.25, H, 0.25, mm.steel, { x: (sx * W) / 2, y: H / 2, z: -D / 2 + k * (D / 3) }));
        const roof = mat({ color: 0x9fb4c4, rough: 0.5, metal: 0.4 });
        g.add(box(W + 1, 0.12, D + 1, roof, { y: H + 0.3, rz: 0.06 }));
        g.add(box(5, 0.9, 1.2, mm.steel, { x: -3, y: 0.45, z: 1 }), box(1.2, 1.0, 1.0, mat({ color: 0x3a74c8, rough: 0.5 }), { x: 2, y: 0.5, z: 1 }));
        for (let k = 0; k < 6; k++) g.add(cyl(0.04, 0.04, 9, mat({ color: PAL.rebar, rough: 0.7, metal: 0.4 }), { rz: Math.PI / 2, x: 0, y: 0.95 + (k % 2) * 0.06, z: -2.5 + k * 0.08, seg: 4 }));
        break;
      }
      case 'pipeStack': {
        const pm = mat({ color: 0xd9d6cf, rough: 0.85, map: TEX.concrete() });
        const r = 0.6, L = 2.4;
        let k = 0;
        for (let row = 0; row < 3; row++) for (let i = 0; i < 3 - row; i++) {
          const pipe = new THREE.Mesh(new THREE.CylinderGeometry(r, r, L, 18, 1, true), pm);
          pipe.rotation.x = Math.PI / 2; pipe.position.set((i - (2 - row) / 2) * r * 2.05, r + row * r * 1.75, 0);
          pipe.castShadow = true; pipe.receiveShadow = true; g.add(pipe);
          const inner = new THREE.Mesh(new THREE.CylinderGeometry(r * 0.8, r * 0.8, L, 18, 1, true), mat({ color: 0x8f8b84, rough: 0.9, side: THREE.BackSide }));
          inner.rotation.x = Math.PI / 2; inner.position.copy(pipe.position); g.add(inner); k++;
        }
        g.add(box(4.2, 0.2, 0.3, mm.dark, { y: 0.1, z: 1.0 }), box(4.2, 0.2, 0.3, mm.dark, { y: 0.1, z: -1.0 }));
        break;
      }
      case 'pallets': for (let k = 0; k < 4; k++) g.add(box(1.2, 0.14, 1.0, mat({ color: PAL.wood, rough: 0.9 }), { y: 0.07 + k * 0.15, ry: k * 0.05 })); g.add(box(1.0, 0.6, 0.8, mat({ color: 0xb9b5ae, rough: 0.9 }), { x: 1.4, y: 0.3 })); break;
      case 'skip': {
        const sm = mat({ color: PAL.green, rough: 0.55, vc: true });
        g.add(box(2.0, 0.15, 3.6, sm, { y: 0.3 }));
        for (const s of [-1, 1]) g.add(box(0.1, 1.3, 4.2, sm, { x: s * 1.05, y: 0.95, rx: 0 }));
        g.add(box(2.2, 1.3, 0.1, sm, { y: 0.95, z: 2.1, rx: 0.25 }), box(2.2, 1.3, 0.1, sm, { y: 0.95, z: -2.1, rx: -0.25 }));
        g.add(box(1.8, 0.6, 3.2, mat({ color: 0x8a7a66, rough: 1 }), { y: 1.0 }));
        break;
      }
      case 'sandPile': { const s = new THREE.Mesh(new THREE.ConeGeometry(2.6, 1.6, 16), mat({ color: 0xe6c79a, rough: 1, map: TEX.soil() })); s.position.y = 0.8; s.castShadow = true; s.receiveShadow = true; g.add(s); break; }
      case 'cableReel': g.add(cyl(0.8, 0.8, 0.12, mat({ color: PAL.wood, rough: 0.9 }), { rx: Math.PI / 2, y: 0.8, z: 0.35 }), cyl(0.8, 0.8, 0.12, mat({ color: PAL.wood, rough: 0.9 }), { rx: Math.PI / 2, y: 0.8, z: -0.35 }), cyl(0.5, 0.5, 0.6, mat({ color: 0x1d1f22, rough: 0.7 }), { rx: Math.PI / 2, y: 0.8 })); break;
      case 'formStack': for (let k = 0; k < 7; k++) g.add(box(2.4, 0.08, 1.2, k % 2 ? mat({ color: PAL.formwork, rough: 0.6 }) : mat({ color: PAL.plywood, rough: 0.8 }), { y: 0.1 + k * 0.09 })); break;
      case 'lightTower': {
        g.add(box(1.4, 1.0, 2.2, mat({ color: 0xf2b11d, rough: 0.5, vc: true }), { y: 0.7, r: 0.06 }), box(0.15, 8, 0.15, mm.steel, { y: 5 }));
        const lm = mat({ color: 0xeeeeee, emissive: 0xfff3dc, ei: 0, rough: 0.3 }); this.nightMats.push({ m: lm, k: 3 });
        for (let k = 0; k < 4; k++) g.add(box(0.5, 0.4, 0.15, lm, { x: (k % 2 - 0.5) * 0.6, y: 9 + Math.floor(k / 2) * 0.45, z: 0.15 }));
        const sl = new THREE.SpotLight(0xffeed2, 0, 70, 1.1, 1.0, 1.3); // full penumbra: soft pool, no hard crescent
        sl.position.set(0, 9.2, 0.3); const tgt = new THREE.Object3D(); tgt.position.set(0, 0, 12); g.add(tgt); sl.target = tgt;
        g.add(sl); this.lampLights.push(sl);   // (its yaw, facing the middle of the site, comes from layout.ts)
        break;
      }
      case 'guardHouse': {
        g.add(box(2.4, 2.6, 2.4, mat({ color: 0xf4f4f0, rough: 0.5, vc: true }), { y: 1.3, r: 0.05 }), box(2.7, 0.15, 2.7, mat({ color: 0x2f6fd0, rough: 0.5 }), { y: 2.68 }));
        for (const s of [-1, 1]) g.add(box(0.05, 1.0, 1.6, mm.glass, { x: s * 1.21, y: 1.6 }));
        this.addGuard(p.x, p.z);
        break;
      }
      case 'wheelWash': {
        // flush grating across both lanes (vehicles drive over it), spray frames outside the lanes
        g.add(box(9.0, 0.04, 6, mm.steel, { y: 0.02, shadow: false }));
        for (let k = 0; k < 12; k++) g.add(box(8.98, 0.02, 0.06, mm.dark, { y: 0.045, z: -2.75 + k * 0.5, shadow: false })); // ends inside the grating's
        for (const s of [-1, 1]) g.add(box(0.3, 1.0, 6, mm.dark, { x: s * 4.9, y: 0.5 }), box(0.12, 0.12, 5.6, mat({ color: 0x3b7fd6, rough: 0.5 }), { x: s * 4.7, y: 0.6 }));
        break;
      }
      case 'jersey': for (let k = 0; k < 3; k++) g.add(box(1.9, 0.8, 0.6, mat({ color: k % 2 ? 0xd2382f : 0xf4f4f0, rough: 0.6 }), { x: (k - 1) * 2.0, y: 0.4, r: 0.1 })); break;
      case 'cones': for (let k = 0; k < 5; k++) { const c = new THREE.Mesh(new THREE.ConeGeometry(0.2, 0.7, 10), mat({ color: 0xef6a1a, rough: 0.5 })); c.position.set(k * 1.2 - 2.4, 0.35, 0); c.castShadow = true; g.add(c); } break;
      case 'signBoard': g.add(box(3.2, 1.8, 0.1, mat({ color: 0x2f6fb0, rough: 0.5 }), { y: 2.0 }), box(0.1, 2.2, 0.1, mm.dark, { x: -1.4, y: 1.1, z: -0.105 }), box(0.1, 2.2, 0.1, mm.dark, { x: 1.4, y: 1.1, z: -0.105 }), /* posts behind the board */ box(2.8, 0.3, 0.12, mat({ color: 0xf4f4f0, rough: 0.5 }), { y: 2.5 }), box(2.8, 0.18, 0.12, mat({ color: 0xf2c22b, rough: 0.5 }), { y: 1.8 })); break;
      case 'bench': g.add(box(2.0, 0.08, 0.5, mat({ color: PAL.wood, rough: 0.8 }), { y: 0.45 }), box(0.1, 0.45, 0.4, mm.dark, { x: -0.8, y: 0.22 }), box(0.1, 0.45, 0.4, mm.dark, { x: 0.8, y: 0.22 })); break;
      case 'meetingArea': g.add(box(4, 0.08, 3, mat({ color: 0x2f6fd0, rough: 0.6 }), { y: 2.6 })); for (const [x, z] of [[-1.9, -1.4], [1.9, -1.4], [-1.9, 1.4], [1.9, 1.4]]) g.add(box(0.08, 2.6, 0.08, mm.steel, { x, y: 1.3, z })); break;
    }
    bakeGrime(g, 1.5, 0.22, Math.floor(p.x * 7 + p.z));
    g.traverse((o) => { if (o instanceof THREE.Mesh) { o.castShadow = true; o.receiveShadow = true; } });
    this.group.add(g);
  }

  /** Dynamic soldier-pile & lagging retaining walls plus edge protection around deep pits. */
  private rebuildPitWalls(w: World) {
    const key = Object.values(w.earth.pits).filter((p) => !p.shallow).map((p) => `${p.b}:${p.wallVer}:${w.findWP(p.b, 'backfill')?.state === 'done' ? 1 : 0}`).join('|');
    if (key === this.pitWallVer) return;
    this.pitWallVer = key;
    while (this.pitWallGroup.children.length) {
      const ch = this.pitWallGroup.children[0] as THREE.Mesh;
      this.pitWallGroup.remove(ch);
      ch.geometry?.dispose();
    }
    if (!this.pitWallMats) {
      const lagTex = TEX.timberLagging();
      this.pitWallMats = {
        pile: mat({ color: 0x5b6168, rough: 0.5, metal: 0.6 }),
        // the two shades of timber (LAG_A, LAG_B) and the red and white rails are vertex colours on one material each
        lag: mat({ color: 0xffffff, rough: 0.89, map: lagTex, vc: true }),
        lagActive: mat({ color: LAG_A, rough: 0.88, map: lagTex }),
        wedge: mat({ color: 0xc8a36e, rough: 0.85, map: TEX.plywood() }),
        rail: mat({ color: 0xffffff, rough: 0.6, vc: true }),
      };
      this.activeLagMesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), this.pitWallMats.lagActive, 8);
      this.activeLagMesh.castShadow = true; this.activeLagMesh.receiveShadow = true;
      this.activeLagMesh.count = 0; this.activeLagMesh.frustumCulled = false;
      this.activeLagMesh.name = 'pit:activeLagging';
      this.group.add(this.activeLagMesh);
    }
    const { pile: pileM, lag: lagM, wedge: wedgeM, rail: railM } = this.pitWallMats;
    const pg: THREE.BufferGeometry[] = [], lgA: THREE.BufferGeometry[] = [], lgB: THREE.BufferGeometry[] = [], wgWedge: THREE.BufferGeometry[] = [], rg: THREE.BufferGeometry[] = [], wg: THREE.BufferGeometry[] = [];
    for (const pit of Object.values(w.earth.pits)) {
      if (pit.shallow) continue;
      const D = pit.depth + 0.4;
      const backfilled = w.findWP(pit.b, 'backfill')?.state === 'done';
      // Lower each H-beam on the same stroke as the hammer.
      for (const p of pit.piles) {
        if (p.driven <= 0.01) continue;
        const yTop = soldierPileTop(p.driven) - (backfilled ? 0.35 : 0);
        const beam = (soldierPile ??= soldierPileGeometry()).clone().scale(1, D, 1);
        if (!p.horiz) beam.rotateY(Math.PI / 2);
        pg.push(beam.translate(p.x, yTop, p.z));
        if (!backfilled && p.driven >= 0.99) {
          const ex = p.horiz ? p.x : p.x - p.inward * 1.25;
          const ez = p.horiz ? p.z - p.inward * 1.25 : p.z;
          rg.push(new THREE.BoxGeometry(0.08, 1.1, 0.08).translate(ex, 0.55, ez));
        }
      }
      // Individual seated horizontal timber lagging planks slotted inside H-beam flanges + wooden wedges
      let totDepth = 0, maxDepth = 0;
      for (let bi = 0; bi < pit.bays.length; bi++) {
        const bay = pit.bays[bi];
        totDepth += bay.depth; maxDepth += pit.depth;
        forEachLaggingBox(bay, pit.depth, false, (b) => {
          const boxG = new THREE.BoxGeometry(b.sx, b.sy, b.sz).translate(b.x, b.y, b.z);
          if (b.kind === 'wedge') wgWedge.push(boxG);
          else ((b.row + bi) % 2 === 0 ? lgA : lgB).push(boxG);
        });
        // edge guardrail appears once the bay's piles are driven, and is removed after backfill completes
        if (!backfilled && pit.piles.some((p) => p.driven >= 0.99 && Math.hypot(p.x - bay.x, p.z - bay.z) < bay.len)) {
          const span = Math.max(0.2, bay.len - 0.10);
          const rx = bay.horiz ? bay.x : bay.x - bay.inward * 1.25;
          const rz = bay.horiz ? bay.z - bay.inward * 1.25 : bay.z;
          (bi % 2 ? wg : rg).push(new THREE.BoxGeometry(bay.horiz ? span : 0.05, 0.09, bay.horiz ? 0.05 : span).translate(rx, 1.0, rz));
          (bi % 2 ? rg : wg).push(new THREE.BoxGeometry(bay.horiz ? span : 0.05, 0.09, bay.horiz ? 0.05 : span).translate(rx, 0.55, rz));
        }
      }
      // Pit-side timber lagging plank staging stack (shrinks as lagging planks get installed, clears on backfill)
      if (!backfilled && pit.bays.length > 0) {
        const remFrac = Math.max(0, 1 - (maxDepth > 0 ? totDepth / maxDepth : 1));
        const layers = Math.max(1, Math.ceil(remFrac * 7));
        const baseY = w.groundY(LAG.stackX, LAG.stackZ);
        // Two timber dunnage skids clear of ground
        for (const sx of [-0.76, 0.76]) {
          wgWedge.push(new THREE.BoxGeometry(0.11, 0.075, 0.96).translate(LAG.stackX + sx, baseY + 0.042, LAG.stackZ));
        }
        // Stacked courses of rough timber lagging planks (3 boards wide with 2.4 cm gaps, 4 mm vertical gap)
        for (let ly = 0; ly < layers; ly++) {
          const y = baseY + 0.084 + (ly + 0.5) * 0.086;
          for (let col = 0; col < 3; col++) {
            const z = LAG.stackZ + (col - 1) * 0.30;
            const g = new THREE.BoxGeometry(2.12, 0.080, 0.27).translate(LAG.stackX, y, z);
            ((ly + col) % 2 === 0 ? lgA : lgB).push(g);
          }
        }
      }
    }
    const add = (gs: THREE.BufferGeometry[], m: THREE.Material, colours = false) => {
      if (!gs.length) return;
      const mesh = new THREE.Mesh(merge(gs, colours), m);
      mesh.castShadow = true; mesh.receiveShadow = true;
      this.pitWallGroup.add(mesh);
    };
    add(pg, pileM); add(wgWedge, wedgeM);
    add([...lgA.map((g) => tint(g, LAG_A)), ...lgB.map((g) => tint(g, LAG_B))], lagM, true);
    add([...rg.map((g) => tint(g, RAIL_RED)), ...wg.map((g) => tint(g, RAIL_WHITE))], railM, true);
  }

  /** Update smoothly descending in-progress timber lagging planks every frame. */
  private updateActiveLagging(w: World) {
    const im = this.activeLagMesh;
    if (!im) return;
    let n = 0;
    for (const t of w.tasks.list()) {
      if (t.type !== 'lagging' || t.state !== 'executing') continue;
      const pit = w.earth.pits[t.d.pit];
      const bay = pit?.bays[t.d.bay];
      if (!pit || !bay) continue;
      const full = Math.floor((Math.min(pit.depth, bay.depth) + 1e-4) / LAG.pitch);
      forEachLaggingBox(bay, pit.depth, true, (b) => {
        if (b.kind !== 'plank' || b.row !== full || n >= im.instanceMatrix.count) return;
        this.activeLagV.set(b.x, b.y, b.z);
        this.activeLagS.set(b.sx, b.sy, b.sz);
        this.activeLagM4.compose(this.activeLagV, this.activeLagQ, this.activeLagS);
        im.setMatrixAt(n++, this.activeLagM4);
      });
    }
    im.count = n;
    im.instanceMatrix.needsUpdate = true;
  }

  update(w: World, night: number) {
    this.rebuildPitWalls(w);
    this.updateActiveLagging(w);
    for (const n of this.nightMats) n.m.emissiveIntensity = night * n.k;
    for (const l of this.lampLights) l.intensity = night * 460;
    // gate barriers: open when a vehicle holds/approaches the gate
    for (const b of this.barriers) {
      const key = `gate:${b.gate.i},${b.gate.j}`;
      const l = w.locks.m[key];
      let open = !!l && (l.holders.length > 0);
      if (!open) {
        const gx = tileCx(b.gate.i), gz = tileCz(b.gate.j);
        for (const e of w.list) if (e.kind !== 'worker' && e.kind !== 'car' && e.active && Math.hypot(e.x - gx, e.z - gz) < 7 && e.speed > 0.2) { open = true; break; }
      }
      const target = open ? 1.45 : 0;
      b.arm.rotation.z += (target - b.arm.rotation.z) * 0.08;
    }
    // guards: wand raised and waving while their barrier is up, turned a little towards the lane
    for (const g of this.guards) {
      const k = Math.max(0, Math.min(1, this.barriers[g.barrier].arm.rotation.z / 1.45));
      g.shoulder.rotation.x = -k * 2.2;
      g.shoulder.rotation.z = .12 + Math.max(0, (k - .8) / .2) * Math.sin(w.t * 3) * .35;
      g.elbow.rotation.x = -k * .3;
      g.root.rotation.y = g.yaw + k * 0.35;
    }
  }
}
