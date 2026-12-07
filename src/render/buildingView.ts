// Building component rendering driven entirely by element state.
import { hoistWallSpans } from '../sim/hoistGeometry.ts';
import * as THREE from 'three';
import type { World } from '../sim/world.ts';
import { F, type Building, type Elem } from '../sim/building.ts';
import { bRect } from '../sim/layout.ts';
import { mat, PAL, TEX, merge, M, box } from './kit.ts';
import { hash2 } from '../core/rng.ts';
import { rebarLayout, forEachRebarBox, HOOP_REL, STIRRUP, type RebarKind } from '../sim/rebar.ts';
import { formworkLayout, forEachFormBox, FORM_CLAMP_REL, type FormKind, type FormLod } from '../sim/formwork.ts';
import { forEachScaffoldPiece, SCAF } from '../sim/scaffold.ts';
import { OPENING, PLATE, tieGeom, type TieGeom } from '../sim/craneGeometry.ts';
import { PILE_RIG } from '../sim/pileRigGeometry.ts';
import { ActivePourView } from './pourMesh.ts';

const B3 = (w: number, h: number, d: number, x = 0, y = 0, z = 0) => new THREE.BoxGeometry(w, h, d).translate(x, y, z);

// ---------------------------------------------------------------- unit geometries
/**
 * A column hoop: a square ring in plan, outer size 1 x 1, height 1 (instances scale it to the cage size and the bar
 * thickness). The side bars are a little thinner and stop short of the end bars: no two faces of the ring are coplanar
 * and overlapping.
 */
function hoopGeo() {
  const r = HOOP_REL;
  const g: THREE.BufferGeometry[] = [];
  for (const s of [-1, 1]) g.push(B3(1, 1, r, 0, 0, s * (0.5 - r / 2)), B3(r * 0.8, 1, 1 - 2 * r - 0.004, s * (0.5 - r / 2), 0, 0));
  return merge(g);
}
/** Column formwork clamp / yoke ring LODs (outer 1 x 1 in plan, height 1): LOD0 adds corner wedge pins & bolt lugs. */
function clampGeoLod0() {
  const r = FORM_CLAMP_REL;
  const g: THREE.BufferGeometry[] = [];
  for (const s of [-1, 1]) {
    g.push(B3(1.22, 1.0, r, 0, 0, s * (0.5 - r / 2)));
    g.push(B3(r * 0.85, 0.84, 1 - 2 * r - 0.012, s * (0.5 - r / 2), 0, 0));
    // Mid-rail tie-bolt nut proud of outer Z face
    g.push(B3(0.08, 0.62, 0.036, 0, 0, s * (0.5 + 0.022)));
    // Vertical locking wedge pins through the protruding yoke ears
    for (const sx of [-1, 1]) g.push(B3(0.028, 1.85, 0.028, sx * 0.545, 0, s * (0.5 - r / 2)));
  }
  return merge(g);
}
function clampGeoLod1() {
  const r = FORM_CLAMP_REL;
  const g: THREE.BufferGeometry[] = [];
  for (const s of [-1, 1]) {
    g.push(B3(1.18, 1, r, 0, 0, s * (0.5 - r / 2)));
    g.push(B3(r * 0.85, 0.86, 1 - 2 * r - 0.01, s * (0.5 - r / 2), 0, 0));
  }
  return merge(g);
}
function clampGeoLod2() {
  const r = FORM_CLAMP_REL;
  const g: THREE.BufferGeometry[] = [];
  for (const s of [-1, 1]) {
    g.push(B3(1.06, 1, r, 0, 0, s * (0.5 - r / 2)));
    g.push(B3(r * 0.85, 0.86, 1 - 2 * r - 0.01, s * (0.5 - r / 2), 0, 0));
  }
  return merge(g);
}
/** Adjustable steel shoring prop LODs (unit height 0..1 along +Y, radii in metres). */
function propGeoLod0() {
  const g: THREE.BufferGeometry[] = [];
  g.push(B3(0.135, 0.008, 0.135, 0, 0.004, 0));                                       // base footplate
  g.push(new THREE.CylinderGeometry(0.035, 0.035, 0.545, 8).translate(0, 0.2815, 0));  // outer steel tube
  g.push(new THREE.CylinderGeometry(0.049, 0.049, 0.044, 8).translate(0, 0.562, 0));   // threaded adjustment collar
  g.push(B3(0.16, 0.007, 0.014, 0, 0.562, 0));                                         // wing turning handle
  g.push(new THREE.CylinderGeometry(0.024, 0.024, 0.402, 8).translate(0, 0.788, 0));   // telescopic inner tube
  g.push(B3(0.135, 0.008, 0.135, 0, 0.996, 0));                                        // top U-head plate
  return merge(g);
}
function propGeoLod1() {
  const g: THREE.BufferGeometry[] = [];
  g.push(B3(0.12, 0.008, 0.12, 0, 0.004, 0));
  g.push(new THREE.CylinderGeometry(0.036, 0.036, 0.55, 6).translate(0, 0.284, 0));
  g.push(new THREE.CylinderGeometry(0.048, 0.048, 0.036, 6).translate(0, 0.566, 0));
  g.push(new THREE.CylinderGeometry(0.025, 0.025, 0.402, 6).translate(0, 0.788, 0));
  g.push(B3(0.12, 0.008, 0.12, 0, 0.996, 0));
  return merge(g);
}
function propGeoLod2() {
  return new THREE.CylinderGeometry(0.042, 0.042, 1, 6).translate(0, 0.5, 0);
}
/** Steel form-tie washer plate + threaded rod stub + butterfly wing-nut (facing +Z, LOD0 only). */
function tieGeo() {
  const g: THREE.BufferGeometry[] = [];
  g.push(B3(0.088, 0.088, 0.012, 0, 0, 0.006));   // square steel washer plate
  g.push(B3(0.022, 0.022, 0.032, 0, 0, 0.029));   // tie-rod stub
  g.push(B3(0.115, 0.022, 0.016, 0, 0, 0.032));   // butterfly wing-nut ears
  return merge(g);
}
/** Orthographic screen-scale LOD selector for formwork detail (with hysteresis to avoid flicker while zooming). */
export function chooseFormLod(pxPerMetre: number, prev: FormLod, quality: 'high' | 'medium' | 'low'): FormLod {
  const scale = quality === 'high' ? 1 : 1.35;
  if (pxPerMetre < (prev === 2 ? 12 : 9.5) * scale) return 2;
  if (quality === 'low') return 1;
  return pxPerMetre >= (prev === 0 ? 19 : 24) * scale ? 0 : 1;
}
/**
 * Whether the scaffold frames use their LOD2 geometry. That is a change of geometry only (no piece is left out), so
 * it starts well before the rest of LOD2, which also drops the guard rails, the toe boards and every other brace:
 * at the default zoom of a 900 or 1080 px high view a 4.4 cm tube is already about half a pixel wide.
 */
export function chooseScafFrameSlim(pxPerMetre: number, prev: boolean, quality: 'high' | 'medium' | 'low'): boolean {
  return pxPerMetre < (prev ? 15.5 : 13) * (quality === 'high' ? 1 : 1.35);
}
/** A beam stirrup: a ring across a beam along z, outer 1 x 1 in x / y, depth 1 along the beam (same construction). */
function stirrupGeo() {
  const rw = STIRRUP.relW, rh = STIRRUP.relH;
  const g: THREE.BufferGeometry[] = [];
  for (const s of [-1, 1]) g.push(B3(1, rh, 1, 0, s * (0.5 - rh / 2), 0), B3(rw * 0.8, 1 - 2 * rh - 0.004, 1, s * (0.5 - rw / 2), 0, 0));
  return merge(g);
}
/** Column starter bars: vertical bars standing out of the slab (open at the top), two low ties. */
function starterGeo() {
  const g: THREE.BufferGeometry[] = [];
  for (const [x, z] of [[-0.42, -0.42], [0.42, -0.42], [0.42, 0.42], [-0.42, 0.42], [0, -0.42], [0, 0.42], [-0.42, 0], [0.42, 0]]) g.push(B3(0.07, 1, 0.07, x, 0.5, z));
  for (const y of [0.12, 0.32]) g.push(B3(0.9, 0.03, 0.04, 0, y, -0.43), B3(0.9, 0.03, 0.04, 0, y, 0.43), B3(0.04, 0.03, 0.9, -0.43, y, 0), B3(0.04, 0.03, 0.9, 0.43, y, 0));
  return merge(g);
}
/** Modular exterior scaffold H-frame bay (normalized x ∈ [-0.5,0.5], y ∈ [0,1], z in real metres outward from wall). */
/**
 * Scaffold frame of one bay (unit bay width and tier height). LOD2 is drawn where a tube is about half a pixel wide:
 * triangular tubes, and only the four standards and the two outer ledgers. The transoms lie in the plank's thickness
 * and the inner ledgers against the building, so neither shows at that scale. Triangles: 264 / 144 / 36.
 */
export function scafFrameGeo(lod: FormLod) {
  const g: THREE.BufferGeometry[] = [];
  const seg = lod === 2 ? 3 : 6;
  const rZ = 0.022, rX = rZ / SCAF.bayTarget;
  const vTube = (r: number, len: number) => new THREE.CylinderGeometry(r, r, len, seg, 1, true).scale(1 / SCAF.bayTarget, 1, 1);
  const hLedger = (r: number, len: number) => new THREE.CylinderGeometry(r, r, len, seg, 1, true, Math.PI / 2).rotateZ(Math.PI / 2).scale(1, 0.85, 1);
  const hTransom = (r: number, len: number) => new THREE.CylinderGeometry(r, r, len, seg, 1, true, Math.PI / 2).rotateX(Math.PI / 2).scale(1 / SCAF.bayTarget, 0.85, 1);
  // 4 vertical standards inset slightly from bay ends & tier caps (zero coplanar overlap between adjacent bays/tiers)
  for (const x of [-0.48, 0.48]) for (const z of [SCAF.offIn, SCAF.offOut]) {
    g.push(vTube(rZ, 0.985).translate(x, 0.5, z));
    if (lod === 0) {
      // Steel spigot / coupler collars at bottom & top joints
      for (const y of [0.032, 0.968]) g.push(vTube(0.029, 0.036).translate(x, y, z));
    }
  }
  // Horizontal inner & outer ledgers trimmed short of standard centers
  for (const y of [0.032, 0.968]) for (const z of lod === 2 ? [SCAF.offOut] : [SCAF.offIn, SCAF.offOut]) {
    g.push(hLedger(0.016, 0.90).translate(0, y, z));
  }
  // Transoms connecting inner & outer standards
  const spanZ = SCAF.offOut - SCAF.offIn - 0.06;
  const midZ = (SCAF.offIn + SCAF.offOut) / 2;
  const tYs = lod === 0 ? [0.032, 0.50, 0.968] : lod === 1 ? [0.032, 0.968] : [];
  for (const x of [-0.48, 0.48]) for (const y of tYs) {
    g.push(hTransom(0.016, spanZ).translate(x, y, midZ));
  }
  void rX;
  return merge(g);
}
/** 1F screw-jack base plates and timber sole boards under each standard (LOD0 only). */
function scafJackGeo() {
  const g: THREE.BufferGeometry[] = [];
  for (const x of [-0.48, 0.48]) for (const z of [SCAF.offIn, SCAF.offOut]) {
    g.push(B3(0.14 / SCAF.bayTarget, 0.024, 0.18, x, 0.015, z));
    g.push(B3(0.10 / SCAF.bayTarget, 0.012, 0.12, x, 0.035, z));
    g.push(new THREE.CylinderGeometry(0.032, 0.032, 0.032, 6).scale(1 / SCAF.bayTarget, 1, 1).translate(x, 0.058, z));
  }
  return merge(g);
}
/** Outer scissor X-brace (LOD0/1: twin depth-staggered crossing tubes; LOD2: single diagonal). */
function scafBraceGeo(lod: FormLod) {
  const g: THREE.BufferGeometry[] = [];
  const seg = lod === 2 ? 4 : 6;
  const addBar = (x0: number, x1: number, z: number) => {
    const a = new THREE.Vector3(x0, 0.06, z), b = new THREE.Vector3(x1, 0.94, z);
    const dir = b.clone().sub(a), len = dir.length();
    const bar = new THREE.CylinderGeometry(0.011, 0.011, len, seg, 1, true);
    bar.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize()));
    bar.translate((x0 + x1) / 2, 0.5, z);
    g.push(bar);
  };
  addBar(-0.45, 0.45, SCAF.offBraceA);
  if (lod <= 1) addBar(0.45, -0.45, SCAF.offBraceB);
  return merge(g);
}
/** Perforated steel scaffold catwalk plank (z ∈ [0.58, 1.40], y ∈ [0.030, 0.070], clear of balconies & standards). */
function scafPlankGeo() {
  return B3(0.984, SCAF.plankThick, SCAF.plankD, 0, SCAF.plankTop - SCAF.plankThick / 2, SCAF.offMid);
}
/** Yellow safety toe board along the outer edge of a scaffold plank. */
function scafToeGeo() {
  return B3(0.94, 0.14, 0.020, 0, SCAF.plankTop + 0.072, SCAF.offToe);
}
/** Double outer safety guardrails at mid & upper heights. */
function scafRailGeo() {
  const g: THREE.BufferGeometry[] = [];
  for (const y of [0.34, 0.64]) {
    g.push(new THREE.CylinderGeometry(0.014, 0.014, 0.90, 6, 1, true, Math.PI / 2).rotateZ(Math.PI / 2).scale(1, 0.85, 1).translate(0, y, SCAF.offOut));
  }
  return merge(g);
}
/** Wall-tie anchor struts tying inner standards back to the building edge (LOD0 only). */
function scafTieGeo() {
  const g: THREE.BufferGeometry[] = [];
  for (const x of [-0.48, 0.48]) {
    g.push(new THREE.CylinderGeometry(0.015, 0.015, SCAF.tieLen, 6, 1, true).rotateX(Math.PI / 2).scale(1 / SCAF.bayTarget, 1, 1).translate(x, 0, SCAF.offTieMid));
    g.push(B3(0.08 / SCAF.bayTarget, 0.08, 0.014, x, 0, SCAF.offTieMid - SCAF.tieLen / 2 + 0.008));
  }
  return merge(g);
}
function facadeGeos(style: string) {
  const wall: THREE.BufferGeometry[] = [], glass: THREE.BufferGeometry[] = [], frame: THREE.BufferGeometry[] = [];
  const D = 0.22;
  if (style === 'podium') {
    wall.push(B3(1, 0.12, D, 0, 0.06, 0), B3(1, 0.1, D, 0, 0.95, 0));
    for (const x of [-0.5, -0.25, 0, 0.25, 0.5]) frame.push(B3(0.025, 0.8, D + 0.04, x, 0.5, 0.02));
    frame.push(B3(1, 0.02, D, 0, 0.55, 0.03));
    glass.push(B3(1, 0.8, 0.04, 0, 0.5, 0.02));
  } else {
    const open = style === 'residential' ? [[-0.38, -0.08], [0.08, 0.38]] : [[-0.45, 0.45]];
    const y0 = style === 'residential' ? 0.3 : 0.32, y1 = style === 'residential' ? 0.82 : 0.78;
    wall.push(B3(1, y0, D, 0, y0 / 2, 0), B3(1, 1 - y1, D, 0, (1 + y1) / 2, 0));
    let px = -0.5;
    for (const [a, b] of open) { if (a > px) wall.push(B3(a - px, y1 - y0, D, (a + px) / 2, (y0 + y1) / 2, 0)); px = b; glass.push(B3(b - a, y1 - y0 - 0.006, 0.03, (a + b) / 2, (y0 + y1) / 2, -0.03)); frame.push(B3(b - a + 0.02, 0.02, D * 0.6, (a + b) / 2, y0, 0.03), B3(b - a + 0.02, 0.02, D * 0.6, (a + b) / 2, y1, 0.03), B3(0.015, y1 - y0, D * 0.5, (a + b) / 2, (y0 + y1) / 2, 0.02)); }
    if (px < 0.5) wall.push(B3(0.5 - px, y1 - y0, D, (0.5 + px) / 2, (y0 + y1) / 2, 0));
    if (style === 'residential') {
      // balcony slab + glass railing in the middle
      wall.push(B3(0.34, 0.05, 1.1, 0.23, 0.0, 0.6));
      wall.push(B3(0.34, 0.32, 0.04, 0.23, 0.18, 1.13));
    } else frame.push(B3(0.996, 0.04, 0.3, 0, y1 + 0.03, 0.12)); // ends short of the panel edge (flush with the wall ends they z-fight)
  }
  return { wall: merge(wall), glass: merge(glass), frame: merge(frame) };
}
function debrisGeo() {
  const g: THREE.BufferGeometry[] = [];
  for (let k = 0; k < 6; k++) g.push(B3(0.3 + hash2(k, 1) * 0.7, 0.1 + hash2(k, 2) * 0.3, 0.3 + hash2(k, 3) * 0.6, (hash2(k, 4) - 0.5) * 1.6, 0.1, (hash2(k, 5) - 0.5) * 1.6));
  return merge(g);
}
function rooftopGeo() {
  return merge([B3(2.4, 1.0, 1.6, -1, 0.5, 0), B3(1.2, 0.8, 1.2, 1.4, 0.4, -0.6), B3(1.2, 0.8, 1.2, 1.4, 0.4, 0.8), new THREE.CylinderGeometry(0.9, 0.9, 1.8, 14).translate(-1.5, 2.0, 1.6)]);
}

let _G: ReturnType<typeof buildGeos> | null = null;
function buildGeos() {
  const unit = new THREE.BoxGeometry(1, 1, 1);
  return {
    unit, hoop: hoopGeo(), stirrup: stirrupGeo(), starter: starterGeo(), debris: debrisGeo(), rooftop: rooftopGeo(),
    scafFrame: [scafFrameGeo(0), scafFrameGeo(1), scafFrameGeo(2)] as [THREE.BufferGeometry, THREE.BufferGeometry, THREE.BufferGeometry],
    scafJack: scafJackGeo(),
    scafBrace: [scafBraceGeo(0), scafBraceGeo(1), scafBraceGeo(2)] as [THREE.BufferGeometry, THREE.BufferGeometry, THREE.BufferGeometry],
    scafPlank: scafPlankGeo(),
    scafToe: scafToeGeo(),
    scafRail: scafRailGeo(),
    scafTie: scafTieGeo(),
    clamp: [clampGeoLod0(), clampGeoLod1(), clampGeoLod2()] as [THREE.BufferGeometry, THREE.BufferGeometry, THREE.BufferGeometry],
    prop: [propGeoLod0(), propGeoLod1(), propGeoLod2()] as [THREE.BufferGeometry, THREE.BufferGeometry, THREE.BufferGeometry],
    tie: tieGeo(),
    cyl: new THREE.CylinderGeometry(0.5, 0.5, 1, 14).translate(0, 0.5, 0),
    cone: new THREE.ConeGeometry(0.55, 1, 12).translate(0, 0.5, 0),
    fac: { residential: facadeGeos('residential'), office: facadeGeos('office'), podium: facadeGeos('podium') } as Record<string, ReturnType<typeof facadeGeos>>,
  };
}
let _BM: ReturnType<typeof buildMats> | null = null;
function buildMats() {
  const conc = mat({ color: 0xffffff, rough: 0.88, map: TEX.concrete() });
  return {
    conc, rebar: mat({ color: PAL.rebar, rough: 0.6, metal: 0.45 }),
    form: mat({ color: PAL.formwork, rough: 0.68, map: TEX.formwork() }),
    deck: mat({ color: PAL.plywood, rough: 0.78, map: TEX.deckPlywood() }),
    waler: mat({ color: 0x8f6b47, rough: 0.85, map: TEX.plywood() }),
    clamp: mat({ color: 0x4b5560, rough: 0.45, metal: 0.65 }),
    prop: mat({ color: 0x6f8fb0, rough: 0.45, metal: 0.6 }),
    scaf: mat({ color: PAL.scaffold, rough: 0.46, metal: 0.52 }),
    scafJack: mat({ color: 0xb6894b, rough: 0.72, metal: 0.25 }),
    plank: mat({ color: 0xadb4ba, rough: 0.58, metal: 0.48, map: TEX.scafPlank() }),
    scafToe: mat({ color: 0xe3a82b, rough: 0.65 }),
    facWall: mat({ color: 0xebe7e0, rough: 0.7, map: TEX.concrete() }), facGlass: new THREE.MeshStandardMaterial({ color: 0x6f8ea3, roughness: 0.18, metalness: 0.35, envMapIntensity: 1.1 }),
    facFrame: mat({ color: 0x4a4f56, rough: 0.5, metal: 0.4 }),
    blinding: mat({ color: 0xa9a49b, rough: 0.95, map: TEX.concrete() }),
    partition: mat({ color: 0xf1eee8, rough: 0.9 }),
    light: mat({ color: 0xffffff, emissive: 0xfff1d6, ei: 0, rough: 0.4 }),
    duct: mat({ color: 0xc8ccd0, rough: 0.4, metal: 0.7 }),
    debris: mat({ color: 0x9a8f80, rough: 0.95 }),
    parapet: mat({ color: 0xd9d5ce, rough: 0.85, map: TEX.concrete() }),
    roofTop: mat({ color: 0xcfd2d4, rough: 0.5, metal: 0.4 }),
    stair: mat({ color: PAL.scaffold, rough: 0.5, metal: 0.3 }),
  };
}

type IM = THREE.InstancedMesh;
/** Instanced meshes that grow on demand (rebar & formwork pieces: how many are out at once depends on the work). */
const GROW = new Set(['bar', 'spacer', 'hoop', 'stirrup', 'form', 'deck', 'waler', 'clamp', 'prop', 'tie', 'scafFrame', 'scafJack', 'scafBrace', 'scafPlank', 'scafToe', 'scafRail', 'scafTie']);
export class BuildingView {
  group = new THREE.Group();
  b: Building;
  ver = -1; cut = 99; lastT = -99;
  formLod: FormLod = 1;
  /** Level of detail of the scaffold frame geometry (2 from further in than `formLod`, see chooseScafFrameSlim). */
  frameLod: FormLod = 1;
  m: Record<string, IM> = {};
  stair = new THREE.Group();
  stairH = -1;
  activePours: ActivePourView;

  constructor(b: Building) {
    this.b = b;
    this.activePours = new ActivePourView(b);
    const G = _G ?? (_G = buildGeos()), BM = _BM ?? (_BM = buildMats());
    const E = b.elems;
    const cnt = (t: string) => E.filter((e) => e.t === t).length;
    const nC = cnt('col') + cnt('wall'), nB = cnt('beam') + cnt('gbeam'), nS = cnt('slab') + cnt('raft'), nF = cnt('facade'), nSc = cnt('scaf'), nFit = cnt('fit');
    const portal = b.def.access.kind === 'hoist' && b.def.access.side === 'e' ? b.def.floors : 0;
    const mk = (name: string, geo: THREE.BufferGeometry, m: THREE.Material, n: number, cast = true, color = false) => {
      const im = new THREE.InstancedMesh(geo, m, Math.max(1, n));
      im.count = 0; im.castShadow = cast; im.receiveShadow = true; im.name = 'bld:' + b.id + ':' + name;
      im.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      if (color) im.setColorAt(0, new THREE.Color(1, 1, 1));
      this.m[name] = im; this.group.add(im);
    };
    mk('conc', G.unit, BM.conc, nC * 2 + nB + nS + cnt('plug') * 5 + 40, true, true); // columns may also show a starter kicker
    // rebar bars are 3-7 cm thick, below one shadow-map texel: their shadows break up into dots that twinkle as the
    // sun moves, so they cast none (AO still darkens around them)
    mk('starter', G.starter, BM.rebar, nC, false);
    // rebar is drawn piece by piece (src/sim/rebar.ts); these grow when more of it is out at once
    mk('bar', G.unit, BM.rebar, 2048, false);
    mk('spacer', G.unit, BM.blinding, 256, false);
    mk('hoop', G.hoop, BM.rebar, 256, false);
    mk('stirrup', G.stirrup, BM.rebar, 512, false);
    mk('form', G.unit, BM.form, Math.max(256, nC * 8 + nB * 8));
    mk('deck', G.unit, BM.deck, Math.max(128, nS * 12));
    mk('waler', G.unit, BM.waler, Math.max(256, nS * 10 + nC * 12));
    mk('clamp', G.clamp[1], BM.clamp, Math.max(128, nC * 6));
    mk('prop', G.prop[1], BM.prop, Math.max(256, nS * 12 + nB * 4 + nC * 2));
    mk('tie', G.tie, BM.clamp, Math.max(128, nC * 8), false);
    const scCap = Math.max(64, (nSc + portal) * 6);
    mk('scafFrame', G.scafFrame[1], BM.scaf, scCap);
    mk('scafJack', G.scafJack, BM.scafJack, Math.max(32, nSc), false);
    mk('scafBrace', G.scafBrace[1], BM.scaf, scCap, false);
    mk('scafPlank', G.scafPlank, BM.plank, scCap);
    mk('scafToe', G.scafToe, BM.scafToe, scCap, false);
    mk('scafRail', G.scafRail, BM.scaf, scCap, false);
    mk('scafTie', G.scafTie, BM.clamp, scCap, false);
    const nTie = (b.crane.ties ?? []).length;
    const fs = G.fac[b.def.facadeStyle] ?? G.fac.office;
    const nFacCap = nF + portal + nTie * 2;
    mk('facWall', fs.wall, BM.facWall, nFacCap); mk('facGlass', fs.glass, BM.facGlass, nFacCap, false); mk('facFrame', fs.frame, BM.facFrame, nFacCap);
    mk('blind', G.unit, BM.blinding, nS + cnt('gbeam'));
    // tower-crane ties (docs/TOWER_CRANE.md §5.3): anchor plates with their pin lugs, the strips that close the facade
    // holes once the crane has gone; internal-climbing opening safety guardrails (P3)
    mk('anchor', G.unit, BM.clamp, Math.max(1, nTie * 5), false);
    mk('facPatch', G.unit, BM.facWall, Math.max(1, nTie * 4));
    mk('openRail', G.unit, BM.scafToe, Math.max(1, cnt('plug') * 16), false);
    mk('part', G.unit, BM.partition, nFit * 2);
    mk('light', G.unit, BM.light, nFit, false);
    mk('duct', G.unit, BM.duct, nFit);
    mk('parapet', G.unit, BM.parapet, 40);
    mk('rooftop', G.rooftop, BM.roofTop, 2);
    mk('debris', G.debris, BM.debris, 8);
    const nP = Math.max(1, cnt('pile'));
    mk('pileHead', G.cyl, BM.conc, nP, true, true);
    mk('pileSpoil', G.cone, BM.debris, nP);
    this.group.add(this.stair, this.activePours.group);
  }

  update(w: World, cutLevel: number, night: number, pxPerMetre = 14, quality: 'high' | 'medium' | 'low' = 'high') {
    const b = this.b;
    // Update live 3D paintbrush pour meshes independently of full static building rebuilds
    this.activePours.update(cutLevel);
    (_BM!.light as THREE.MeshStandardMaterial).emissiveIntensity = night * 1.6;
    const nextLod = chooseFormLod(pxPerMetre, this.formLod, quality);
    const lodChanged = nextLod !== this.formLod;
    if (lodChanged) {
      this.formLod = nextLod;
      const G = _G!;
      this.m.prop.geometry = G.prop[nextLod];
      this.m.clamp.geometry = G.clamp[nextLod];
      this.m.scafBrace.geometry = G.scafBrace[nextLod];
    }
    // the same frames in another geometry: nothing to rebuild, only the bounds to refresh
    const frameLod: FormLod = nextLod === 2 || chooseScafFrameSlim(pxPerMetre, this.frameLod === 2, quality) ? 2 : nextLod;
    if (frameLod !== this.frameLod) {
      this.frameLod = frameLod;
      this.m.scafFrame.geometry = _G!.scafFrame[frameLod];
      this.m.scafFrame.boundingSphere = null;
    }
    const wetRefresh = w.t - this.lastT > 4;
    if (b.version === this.ver && cutLevel === this.cut && !wetRefresh && !lodChanged) return;
    this.ver = b.version; this.cut = cutLevel; this.lastT = w.t;
    this.rebuild(w, cutLevel);
  }

  /** Double an instanced mesh's capacity (keeping what is drawn so far). */
  private grow(name: string): IM {
    const old = this.m[name];
    const im = new THREE.InstancedMesh(old.geometry, old.material, old.instanceMatrix.count * 2);
    im.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    (im.instanceMatrix.array as Float32Array).set(old.instanceMatrix.array as Float32Array);
    im.count = old.count; im.castShadow = old.castShadow; im.receiveShadow = old.receiveShadow; im.name = old.name;
    this.group.remove(old); old.dispose(); this.group.add(im);
    this.m[name] = im;
    return im;
  }

  private rebuild(w: World, cut: number) {
    const b = this.b, E = b.elems;
    const n: Record<string, number> = {};
    for (const k in this.m) n[k] = 0;
    const M4 = new THREE.Matrix4(), q = new THREE.Quaternion(), eul = new THREE.Euler(0, 0, 0, 'YXZ'), v = new THREE.Vector3(), s = new THREE.Vector3(), col = new THREE.Color();
    const yAxis = new THREE.Vector3(0, 1, 0);
    const put = (name: string, x: number, y: number, z: number, sx: number, sy: number, sz: number, ry = 0, c?: THREE.Color, rx = 0) => {
      let im = this.m[name]; const i = n[name]++;
      if (i >= im.instanceMatrix.count) {
        if (!GROW.has(name)) { n[name]--; return; }
        im = this.grow(name);
      }
      if (rx !== 0) q.setFromEuler(eul.set(rx, ry, 0, 'YXZ'));
      else q.setFromAxisAngle(yAxis, ry);
      v.set(x, y, z); s.set(sx, sy, sz);
      M4.compose(v, q, s); im.setMatrixAt(i, M4);
      if (c && im.instanceColor) im.setColorAt(i, c);
    };
    // the rebar & formwork pieces of an element put in so far (all of them at wk = 1)
    const drawRebar = (e: Elem, kind: RebarKind, wk: number) => {
      forEachRebarBox(rebarLayout(b, e, kind), e, wk, (k, x, y, z, sx, sy, sz, ry) => put(k, x, y, z, sx, sy, sz, ry));
    };
    const drawForm = (e: Elem, kind: FormKind, wk: number, strip: boolean) => {
      forEachFormBox(formworkLayout(b, e, kind), e, wk, strip, (k, x, y, z, sx, sy, sz, ry, rx) => put(k, x, y, z, sx, sy, sz, ry, undefined, rx), this.formLod);
    };
    const concCol = (e: Elem) => {
      const age = e.pourT < 0 ? 9999 : w.gm - e.pourT;
      const cured = e.st & F.CURED ? 1 : Math.min(1, age / 300);
      return col.setHex(PAL.concreteWet).lerp(new THREE.Color(PAL.concrete), 0.15 + cured * 0.85).offsetHSL(0, 0, (hash2(e.id, 1) - 0.5) * 0.03);
    };
    const L = (k: number) => b.levelY(k);
    const visibleLv = (lv: number) => lv <= cut;
    const eastHoist = b.def.access.kind === 'hoist' && b.def.access.side === 'e';
    const wallSpans = (e: Elem, z: number): [number, number][] => eastHoist && e.ax === 3
      ? hoistWallSpans(b.def.access.z, z, e.w) : [[z, e.w]];
    const rafts = E.filter((e) => e.t === 'raft');
    // tower-crane ties on this building: plates on the edge beams, holes in the facade and gaps in the scaffold braces
    const site = w.site.crane;
    const ties: TieGeom[] = site.host === b.id && site.type === 'tied' ? (b.crane.ties ?? []).map((t) => tieGeom(b, t.lv, site.x, site.z)) : [];
    const faceU = (g: TieGeom, x: number, z: number) => (g.ax <= 1 ? x : z);
    const faceP = (g: TieGeom, u: number, o: number) => {
      const wall = g.face - (g.nx + g.nz) * 0.15;
      return g.ax <= 1 ? { x: u, z: wall + (g.nx + g.nz) * o } : { x: wall + (g.nx + g.nz) * o, z: u };
    };
    /** Where along the face each rod crosses offset o (m outside the grid line). */
    const rodAt = (g: TieGeom, o: number) => g.rods.map((r) => {
      const wall = g.face - (g.nx + g.nz) * 0.15, sg = g.nx + g.nz;
      const oa = ((g.ax <= 1 ? r.a.z : r.a.x) - wall) * sg, ob = ((g.ax <= 1 ? r.b.z : r.b.x) - wall) * sg;
      const t = Math.max(0, Math.min(1, (o - ob) / (oa - ob)));
      return faceU(g, r.b.x, r.b.z) + (faceU(g, r.a.x, r.a.z) - faceU(g, r.b.x, r.b.z)) * t;
    });
    /** Cut the facade spans [centre, width] around the tie holes. */
    const cutSpans = (spans: [number, number][], holes: { u: number; half: number }[]) => {
      let out = spans;
      for (const h of holes) {
        const next: [number, number][] = [];
        for (const [c, wd] of out) {
          const lo = c - wd / 2, hi = c + wd / 2, a = h.u - h.half, z2 = h.u + h.half;
          if (hi <= a || lo >= z2) { next.push([c, wd]); continue; }
          if (a > lo) next.push([(lo + a) / 2, a - lo]);
          if (z2 < hi) next.push([(z2 + hi) / 2, hi - z2]);
        }
        out = next;
      }
      return out;
    };
    // starter bars: columns completed whose storey above has not started
    const colAt = new Map<string, Elem>();
    for (const e of E) if (e.t === 'col') colAt.set(`${e.lv}:${e.ix}:${e.iz}`, e);
    // the floor slab around a column head is cast (every slab panel touching the grid node fully poured)
    const slabsAt = new Map<number, Elem[]>();
    for (const e of E) if (e.t === 'slab') { let l = slabsAt.get(e.lv); if (!l) slabsAt.set(e.lv, (l = [])); l.push(e); }
    const slabCast = (lv: number, x: number, z: number) => {
      const ss = (slabsAt.get(lv) ?? []).filter((s2) => Math.abs(s2.x - x) <= s2.w / 2 + 0.01 && Math.abs(s2.z - z) <= s2.d / 2 + 0.01);
      return ss.length > 0 && ss.every((s2) => (s2.st & F.CONC) && s2.fill >= 1);
    };
    for (const e of E) {
      if (e.lv !== -99 && !visibleLv(e.t === 'slab' || e.t === 'beam' || e.t === 'raft' || e.t === 'gbeam' || e.t === 'pile' || e.t === 'plug' ? e.lv : e.lv - 1)) continue;
      switch (e.t) {
        case 'pile': {
          const top = L(e.lv);
          if (!(e.st & F.CONC)) {
            if (e.wk <= 0) break;
            const gy = w.groundY(e.x, e.z);
            // drill spoil mound growing beside the hole
            if (e.wk >= 0.12 && e.wk < 0.95) {
              const s = Math.min(1, (e.wk - 0.12) / 0.40);
              put('pileSpoil', e.x + 1.1, gy - 0.02, e.z + 0.9, 0.5 + s * 0.9, 0.18 + s * 0.55, 0.5 + s * 0.9);
            }
            break;
          }
          // cast pile: visible protruding slightly above grade right after casting, exposed deeper by excavation,
          // then chipped down during pileChip to reveal anchor dowels until enclosed by the raft pour
          const raftCast = rafts.some((r2) => Math.abs(r2.x - e.x) <= r2.w / 2 + 0.01 && Math.abs(r2.z - e.z) <= r2.d / 2 + 0.01 && (r2.st & F.CONC));
          if (!raftCast) {
            const cutY = top - 0.52;
            const fullCapH = (top + PILE_RIG.castTop) - cutY;
            const capH = (e.st & F.DONE) ? 0.04 : Math.max(0.04, fullCapH * (1 - e.wk));
            put('pileHead', e.x, cutY - 0.45, e.z, 0.8, 0.45 + capH, 0.8, 0, concCol(e));
            if (!(e.st & F.DONE) && e.wk > 0.05) {
              const gy = w.groundY(e.x, e.z);
              put('pileSpoil', e.x + 0.75, gy - 0.02, e.z + 0.65, 0.45 + e.wk * 0.55, 0.12 + e.wk * 0.28, 0.45 + e.wk * 0.55);
            }
            if ((e.st & F.DONE) || e.wk > 0.35) {
              put('starter', e.x, cutY + capH - 0.02, e.z, 0.54, 0.45, 0.54);
            }
          }
          break;
        }
        case 'gbeam': {
          const top = L(e.lv), ax = e.ax === 0, len = ax ? e.w : e.d;
          if ((e.st & F.BLIND) || e.bFill >= 1) {
            const full = ax ? len - 0.02 : Math.max(0.1, len - 0.64);
            put('blind', e.x, ax ? top - 0.88 : top - 0.882, e.z, ax ? full : 0.56, ax ? 0.06 : 0.056, ax ? 0.58 : full);
          }
          if ((e.st & F.CONC) === 0 && (e.st & F.REBAR || ((e.st & F.BLIND) && e.wk > 0))) drawRebar(e, 'gbeam', e.st & F.REBAR ? 1 : e.wk);
          if ((e.st & F.CONC) || e.fill >= 1) {
            const full = ax ? len - 0.02 : Math.max(0.1, len - 0.62);
            put('conc', e.x, top - 0.671, e.z, ax ? full : 0.56, ax ? 0.338 : 0.334, ax ? 0.58 : full, 0, concCol(e));
          }
          break;
        }
        case 'raft': {
          const top = L(e.lv);
          if ((e.st & F.BLIND) || e.bFill >= 1) {
            const bw = Math.max(0.2, e.w - 0.64), bd = Math.max(0.2, e.d - 0.64);
            put('blind', e.x, top - 0.55, e.z, bw, 0.08, bd);
          }
          if ((e.st & F.CONC) === 0 && (e.st & F.REBAR || ((e.st & F.BLIND) && e.wk > 0))) drawRebar(e, 'raft', e.st & F.REBAR ? 1 : e.wk);
          const formOn = !!(e.st & F.FORM) && !(e.st & F.STRIP);
          const formStage = !(e.st & F.FORM) && !!(e.st & F.REBAR) && e.wk > 0;
          const stripping = formOn && !!(e.st & F.CURED) && e.wk > 0;
          if (stripping) drawForm(e, 'raft', e.wk, true);
          else if (formOn) drawForm(e, 'raft', 1, false);
          else if (formStage) drawForm(e, 'raft', e.wk, false);
          // top 3 cm above the floor level: a ground-floor raft at grade would be coplanar with the terrain
          if ((e.st & F.CONC) || e.fill >= 1) put('conc', e.x, top - 0.235, e.z, e.w, 0.53, e.d, 0, concCol(e));
          break;
        }
        case 'col': case 'wall': {
          const y0 = L(e.lv - 1), h = L(e.lv) - y0 - (e.t === 'col' ? 0.7 : 0.2);
          const w2 = e.t === 'col' ? e.w : e.ax <= 1 ? e.w : 0.3, d2 = e.t === 'col' ? e.d : e.ax <= 1 ? 0.3 : e.d;
          const formOn = !!(e.st & F.FORM) && !(e.st & F.STRIP);
          const rebarStage = !(e.st & F.REBAR) && e.wk > 0;
          // Keep column/wall rebar visible after formwork closes (bars project above the form top) until concrete is cast.
          if ((e.st & F.REBAR || rebarStage) && !(e.st & F.CONC)) drawRebar(e, e.t === 'col' ? 'col' : 'wall', e.st & F.REBAR ? 1 : e.wk);
          const formStage = !(e.st & F.FORM) && !!(e.st & F.REBAR) && e.wk > 0;
          const stripping = formOn && !!(e.st & F.CURED) && e.wk > 0;
          const fKind: FormKind = e.t === 'col' ? 'col' : 'wall';
          if (stripping) drawForm(e, fKind, e.wk, true);
          else if (formOn) drawForm(e, fKind, 1, false);
          else if (formStage) drawForm(e, fKind, e.wk, false);
          // Concrete rises strictly inside the formwork (stopping 3 cm below h, 2 cm below the panel rim).
          // For columns, the 0.5 m beam-column joint above h is only cast once the floor slab/beams above are poured.
          const castH = e.t === 'col' && slabCast(e.lv, e.x, e.z) ? h + 0.5 : (formOn ? h - 0.03 : h);
          if (e.st & F.CONC) {
            put('conc', e.x, y0 + castH / 2, e.z, w2, castH, d2, 0, concCol(e));
          } else if (e.fill > 0) {
            const ch = (h - 0.03) * e.fill;
            put('conc', e.x, y0 + ch / 2, e.z, w2, ch, d2, 0, concCol(e));
          }
          // first-storey column starter bars rising out of the cast raft (placed during raftRebar)
          if (e.t === 'col' && e.lv === b.base + 1 && !(e.st & F.CONC)) {
            const rf = rafts.find((r2) => Math.abs(r2.x - e.x) <= r2.w / 2 + 0.01 && Math.abs(r2.z - e.z) <= r2.d / 2 + 0.01 && (r2.st & F.CONC) && r2.fill >= 1);
            if (rf) {
              const slab = L(b.base);
              put('conc', e.x, slab + 0.075, e.z, w2, 0.09, d2, 0, concCol(rf));
              put('starter', e.x, slab + 0.1, e.z, w2 * 0.8, 1.1, d2 * 0.8);
            }
          }
          if (e.t === 'col' && e.st & F.CONC && e.lv < b.top) {
            const above = colAt.get(`${e.lv + 1}:${e.ix}:${e.iz}`);
            const slab = L(e.lv);
            // the column's bars stand out of its head for the lap with the next storey. Before the floor is cast they rise
            // out of the column (formwork) top through the beam-slab joint; once the slab around the head is poured, a
            // short concrete kicker sits on the slab with the bars standing out of it. Nothing is drawn at floor level
            // before that floor exists. The next column's bars are stood up beside them (lapped), so both stay until
            // that column is cast around them.
            if (above && !(above.st & F.CONC) && visibleLv(e.lv)) {
              if (slabCast(e.lv, e.x, e.z)) {
                put('conc', e.x, slab + 0.06, e.z, w2, 0.12, d2, 0, concCol(e));
                put('starter', e.x, slab + 0.1, e.z, w2 * 0.8, 1.1, d2 * 0.8);
              } else put('starter', e.x, slab - 0.75, e.z, w2 * 0.8, 1.95, d2 * 0.8);
            }
          }
          break;
        }
        case 'beam': {
          const top = L(e.lv) - 0.18;
          const len = e.ax === 0 ? e.w : e.d;
          const formOn = !!(e.st & F.FORM) && !(e.st & F.STRIP);
          const formStage = !(e.st & F.FORM) && e.wk > 0;
          const stripping = formOn && !!(e.st & F.CURED) && e.wk > 0;
          if (stripping) drawForm(e, 'beam', e.wk, true);
          else if (formOn) drawForm(e, 'beam', 1, false);
          else if (formStage) drawForm(e, 'beam', e.wk, false);
          if ((e.st & F.REBAR || (e.st & F.FORM && e.wk > 0)) && !(e.st & F.CONC)) drawRebar(e, 'beam', e.st & F.REBAR ? 1 : e.wk);
          const lc = Math.max(0.1, len - 0.58);
          if ((e.st & F.CONC) || e.fill >= 1) {
            put('conc', e.x, top - 0.25, e.z, e.ax === 0 ? lc : 0.3, 0.5, e.ax === 0 ? 0.3 : lc, 0, concCol(e));
          }
          // tie anchor plates set into the cage before the pour: the plate 1.5 cm proud of the beam face (behind the side
          // form while it is on), a pin lug for each rod end standing out through the form and the facade hole
          if (e.st & F.ANCHOR) for (const g of ties) {
            if (g.lv !== e.lv) continue;
            const ry = g.ax <= 1 ? 0 : Math.PI / 2;
            for (const pl of g.plates) {
              const u = faceU(g, pl.x, pl.z);
              if (Math.abs(u - faceU(g, e.x, e.z)) > len / 2) continue;
              const c = faceP(g, u, 0.145);
              put('anchor', c.x, g.y, c.z, PLATE.w, PLATE.h, 0.04, ry);
              for (const r of g.rods) {
                const ru = faceU(g, r.b.x, r.b.z);
                if (Math.abs(ru - u) > PLATE.w / 2) continue;
                const l = faceP(g, ru, 0.2325);
                put('anchor', l.x, g.y, l.z, 0.03, 0.14, 0.135, ry);
              }
            }
          }
          break;
        }
        case 'slab': {
          const top = L(e.lv);
          const formOn = !!(e.st & F.FORM) && !(e.st & F.STRIP);
          const formStage = !(e.st & F.FORM) && e.wk > 0;
          const stripping = formOn && !!(e.st & F.CURED) && e.wk > 0;
          if (stripping) drawForm(e, 'slab', e.wk, true);
          else if (formOn) drawForm(e, 'slab', 1, false);
          else if (formStage) drawForm(e, 'slab', e.wk, false);
          if ((e.st & F.REBAR || (e.st & F.FORM && e.wk > 0 && !(e.st & F.CONC))) && !(e.st & F.CONC && e.fill >= 1)) {
            drawRebar(e, 'slab', e.st & F.REBAR ? 1 : e.wk);
          }
          if ((e.st & F.CONC) || e.fill >= 1) {
            if (b.hasOpening(e)) {
              // four non-overlapping strips around the 2.6 x 2.6 m internal-climbing opening (zero z-fighting)
              const H = OPENING.half, c = concCol(e);
              const dN = e.d / 2 - H, dS = e.d / 2 - H, wW = e.w / 2 - H, wE = e.w / 2 - H;
              if (dN > 0.02) put('conc', e.x, top - 0.1, e.z - H - dN / 2, e.w, 0.2, dN, 0, c);
              if (dS > 0.02) put('conc', e.x, top - 0.1, e.z + H + dS / 2, e.w, 0.2, dS, 0, c);
              const midD = 2 * H - 0.004;
              if (wW > 0.02) put('conc', e.x - H - wW / 2, top - 0.1, e.z, wW, 0.2, midD, 0, c);
              if (wE > 0.02) put('conc', e.x + H + wE / 2, top - 0.1, e.z, wE, 0.2, midD, 0, c);
              // safety guardrail around the opening until the closure plug is poured (stands at R = 1.74 m, clear of climbing beams)
              const pl = b.plugAt(e.lv);
              if (!pl || !(pl.st & F.CONC)) {
                const R = H + OPENING.rail, rh = OPENING.railH, span = 2 * R - 0.06;
                for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
                  put('openRail', e.x + sx * R, top + rh / 2 + 0.004, e.z + sz * R, 0.05, rh, 0.05);
                }
                for (const ry of [0.56, rh - 0.02]) {
                  put('openRail', e.x, top + ry, e.z - R, span, 0.042, 0.042);
                  put('openRail', e.x, top + ry, e.z + R, span, 0.042, 0.042);
                  put('openRail', e.x - R, top + ry, e.z, 0.042, 0.042, span);
                  put('openRail', e.x + R, top + ry, e.z, 0.042, 0.042, span);
                }
                put('openRail', e.x, top + 0.08, e.z - R, span, 0.14, 0.024);
                put('openRail', e.x, top + 0.08, e.z + R, span, 0.14, 0.024);
                put('openRail', e.x - R, top + 0.08, e.z, 0.024, 0.14, span);
                put('openRail', e.x + R, top + 0.08, e.z, 0.024, 0.14, span);
              }
            } else {
              put('conc', e.x, top - 0.1, e.z, e.w, 0.2, e.d, 0, concCol(e));
            }
          }
          break;
        }
        case 'plug': {
          const top = L(e.lv);
          const formOn = !!(e.st & F.FORM) && !(e.st & F.STRIP);
          const formStage = !(e.st & F.FORM) && e.wk > 0;
          const stripping = formOn && !!(e.st & F.CURED) && e.wk > 0;
          if (stripping) drawForm(e, 'slab', e.wk, true);
          else if (formOn) drawForm(e, 'slab', 1, false);
          else if (formStage) drawForm(e, 'slab', e.wk, false);
          if ((e.st & F.REBAR || (e.st & F.FORM && e.wk > 0 && !(e.st & F.CONC))) && !(e.st & F.CONC && e.fill >= 1)) {
            drawRebar(e, 'slab', e.st & F.REBAR ? 1 : e.wk);
          }
          // 2 mm inset on every edge so the closure concrete never shares a coplanar face with the surrounding slab strips
          if ((e.st & F.CONC) || e.fill >= 1) put('conc', e.x, top - 0.1, e.z, e.w - 0.004, 0.2, e.d - 0.004, 0, concCol(e));
          break;
        }
        case 'scaf': {
          if (e.st & F.STRIP) break;
          const done = !!(e.st & F.DONE);
          if (!done && e.wk <= 0) break;
          const strip = done && e.wk > 0;
          const wk = done ? (strip ? e.wk : 1) : e.wk;
          // a tie's rods pass the upper tier of the storey under its edge beam: the cross braces they would hit are left out
          const g = ties.find((t) => t.lv === e.lv && t.ax === e.ax);
          const cross = g ? rodAt(g, (SCAF.offBraceA + SCAF.offBraceB) / 2) : [];
          const y1 = L(e.lv - 1) + 0.1;
          forEachScaffoldPiece(b, e, wk, strip, this.formLod, (p) => {
            if (g && p.kind === 'brace' && p.y > y1) {
              const u = faceU(g, p.x, p.z);
              if (cross.some((cu) => Math.abs(cu - u) < p.sx / 2 + 0.12)) return;
            }
            const nm = p.kind === 'frame' ? 'scafFrame' : p.kind === 'jack' ? 'scafJack' : p.kind === 'brace' ? 'scafBrace' : p.kind === 'plank' ? 'scafPlank' : p.kind === 'toe' ? 'scafToe' : p.kind === 'rail' ? 'scafRail' : 'scafTie';
            put(nm, p.x, p.y, p.z, p.sx, p.sy, p.sz, p.ry);
          });
          break;
        }
        case 'facade': {
          // the panel is lowered into place over the installation (crew guiding it in), not popped in half-way
          if (!(e.st & F.DONE) && e.wk < 0.04) break;
          const y0 = L(e.lv - 1), h = b.storeyH(e.lv);
          const lift = e.st & F.DONE ? 0 : (1 - e.wk) * 2.2;
          // a panel still being lowered hangs a little proud of the wall: never coplanar with the installed panel
          // above it (coplanar faces z-fight and flicker)
          const o = 0.12 + (lift > 0 ? 0.06 + lift * 0.04 : 0);
          const [px, pz, ry] = e.ax === 0 ? [e.x, e.z - o, Math.PI] : e.ax === 1 ? [e.x, e.z + o, 0] : e.ax === 2 ? [e.x - o, e.z, -Math.PI / 2] : [e.x + o, e.z, Math.PI / 2];
          const alongX = e.ax <= 1;
          let spans: [number, number][] = alongX ? [[px, e.w]] : wallSpans(e, pz);
          // a tie's rods pass the panel: it is made with a slit at each anchor (D6), closed by a strip once the crane
          // has gone (patch work, rising from the floor as it is fitted)
          const g = ties.find((t) => t.lv === e.lv && t.ax === e.ax);
          const holes = g ? g.holes.filter((hl) => Math.abs(hl.u - (alongX ? e.x : e.z)) < e.w / 2 + hl.half) : [];
          if (holes.length) spans = cutSpans(spans, holes);
          for (const [u, width] of spans) for (const nm of ['facWall', 'facGlass', 'facFrame']) {
            put(nm, alongX ? u : px, y0 + lift, alongX ? pz : u, width, h, 1, ry);
          }
          const patched = e.st & F.PATCH ? 1 : e.st & F.DONE ? e.wk : 0;
          if (holes.length && patched > 0.01) for (const hl of holes) {
            // the strip sits 2 cm back from the panel face and stops 2 mm short of the cut ends
            const lo = Math.max(hl.u - hl.half, (alongX ? e.x : e.z) - e.w / 2), hi = Math.min(hl.u + hl.half, (alongX ? e.x : e.z) + e.w / 2);
            if (hi - lo < 0.01) continue;
            const ph = h * patched - 0.004, oo = o - 0.02, uc = (lo + hi) / 2;
            const c = e.ax === 0 ? { x: uc, z: e.z - oo } : e.ax === 1 ? { x: uc, z: e.z + oo } : e.ax === 2 ? { x: e.x - oo, z: uc } : { x: e.x + oo, z: uc };
            put('facPatch', c.x, y0 + 0.002 + ph / 2, c.z, alongX ? hi - lo - 0.004 : 0.18, ph, alongX ? 0.18 : hi - lo - 0.004);
          }
          break;
        }
        case 'fit': {
          const y0 = L(e.lv - 1), h = b.storeyH(e.lv);
          // keep interior fit-out (ducts, lights, partitions) out of an unclosed internal-climbing opening bay
          const isOpenBay = !!b.plugBay && e.ix === b.plugBay[0] && e.iz === b.plugBay[1]
            && !!(b.openHoleAt(e.lv) || b.openHoleAt(e.lv - 1));
          if (isOpenBay) break;
          if (e.st & F.MEP || e.wk > 0.3) {
            put('duct', e.x, y0 + h - 0.55, e.z, e.w * 0.85, 0.3, 0.4);
            put('light', e.x, y0 + h - 0.32, e.z, e.w * 0.5, 0.05, e.d * 0.3);
          }
          if (e.st & F.DONE) {
            put('part', e.x - e.w * 0.25, y0 + (h - 0.43) / 2, e.z, 0.12, h - 0.43, e.d * 0.6);
            put('part', e.x + e.w * 0.1, y0 + (h - 0.43) / 2, e.z + e.d * 0.2, e.w * 0.45, h - 0.43, 0.12);
          }
          break;
        }
        case 'roof': {
          if (e.lv === -99) { if (!(e.st & F.DONE)) put('debris', e.x, w.groundY(e.x, e.z), e.z, 1, 1, 1, hash2(e.id, 3) * 6); break; }
          if (!(e.st & F.DONE)) break;
          const top = L(b.top);
          if (e.ax === 9) { put('rooftop', e.x, top, e.z, 1, 1, 1); break; }
          if (eastHoist && e.ax === 3) {
            for (const [z, width] of wallSpans(e, e.z)) put('parapet', e.x, top + .5, z, .25, 1, width);
            break;
          }
          const horiz = e.ax <= 1;
          put('parapet', e.x, top + 0.5, e.z, horiz ? e.w : 0.25, 1.0, horiz ? 0.25 : e.d);
          break;
        }
      }
    }
    for (const k in this.m) {
      const im = this.m[k]; im.count = n[k]; im.visible = n[k] > 0; im.instanceMatrix.needsUpdate = true; if (im.instanceColor) im.instanceColor.needsUpdate = true;
      im.computeBoundingSphere();
    }
    this.updateStair(Math.min(cut, b.structureTop()));
  }

  /** Scaffold stair tower (B, C, D) at the access point, following the structure. */
  private updateStair(topLv: number) {
    const b = this.b;
    if (b.def.access.kind !== 'stair') return;
    const h = Math.max(0, b.levelY(Math.max(b.base, topLv)) - b.levelY(b.base) + 1.2);
    if (Math.abs(h - this.stairH) < 0.2) return;
    this.stairH = h;
    while (this.stair.children.length) this.stair.remove(this.stair.children[0]);
    if (h < 0.5) return;
    const BM = _BM!;
    const a = b.def.access;
    const base = b.levelY(b.base);
    const g = new THREE.Group(); g.position.set(a.x, base, a.z);
    const alongX = !(a.side === 'e' || a.side === 'w');
    g.rotation.y = alongX ? Math.PI / 2 : 0;
    const parts: THREE.BufferGeometry[] = [];
    for (const [x, z] of [[-0.75, -1.5], [0.75, -1.5], [-0.75, 1.5], [0.75, 1.5]]) parts.push(B3(0.06, h, 0.06, x, h / 2, z));
    for (let y = 1.8; y < h; y += 1.8) parts.push(B3(1.6, 0.05, 3.1, 0, y, 0));
    const flights = Math.floor(h / 1.8);
    for (let f = 0; f < flights; f++) {
      const geo = new THREE.BoxGeometry(0.7, 0.06, 3.2);
      geo.rotateX((f % 2 ? 1 : -1) * Math.atan2(1.8, 2.6)); geo.translate((f % 2 ? 0.35 : -0.35), f * 1.8 + 0.9, 0);
      parts.push(geo);
    }
    const mesh = new THREE.Mesh(merge(parts), BM.stair); mesh.castShadow = true; mesh.receiveShadow = true;
    g.add(mesh);
    this.stair.add(g);
    void M; void box;
  }
}
