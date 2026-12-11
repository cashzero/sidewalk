// Building component rendering driven entirely by element state.
import { hoistWallSpans } from '../sim/hoistGeometry.ts';
import * as THREE from 'three';
import type { World } from '../sim/world.ts';
import { F, type Building, type Elem } from '../sim/building.ts';
import { bRect } from '../sim/layout.ts';
import { mat, PAL, TEX, merge, M, box, markRange } from './kit.ts';
import { hash2 } from '../core/rng.ts';
import { rebarLayout, forEachRebarBox, HOOP_REL, STIRRUP, type RebarKind } from '../sim/rebar.ts';
import { formworkLayout, forEachFormBox, FORM_CLAMP_REL, type FormKind, type FormLod } from '../sim/formwork.ts';
import { forEachScaffoldPiece, SCAF } from '../sim/scaffold.ts';
import { OPENING, PLATE, tieGeom, type TieGeom } from '../sim/craneGeometry.ts';
import { PILE_RIG } from '../sim/pileRigGeometry.ts';
import { ActivePourView } from './pourMesh.ts';
import {
  clipSegment1D, floorFinishPieces, floorMepPieces, interiorVisibleCount, stairBoxes, subtractHoles,
  type IntBox,
} from '../sim/interior.ts';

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
      // Balconies are emitted per-storey for 2F+ in rebuild() so 1F never sprouts ground-level balconies (docs/INTERIOR.md §4.4)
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
/** Game minutes from the pour to the colour of cured concrete. */
const CURE_MIN = 300;
/** Pour time given to concrete that is cured (or was never poured wet): far enough back to read as cured. */
const CURED_T = -1e6;
/** The game minute the curing colours are drawn for: one uniform for every building's concrete, set each frame. */
const CURE_GM = { value: 0 };
/** What the concrete shader is given per instance in place of a colour: (game minute of the pour, lightness offset). */
export function cureT(e: Elem): number { return (e.st & F.CURED) || e.pourT < 0 ? CURED_T : e.pourT; }
export const cureJitter = (e: Elem) => (hash2(e.id, 1) - 0.5) * 0.03;
/** The colour the shader below gives concrete poured at game minute `t` (CURED_T: cured), seen at game minute `gm`. */
export function cureColor(t: number, jitter: number, gm: number, out = new THREE.Color()): THREE.Color {
  const cured = Math.min(1, Math.max(0, (gm - t) / CURE_MIN));
  return out.setHex(PAL.concreteWet).lerp(_dry ?? (_dry = new THREE.Color(PAL.concrete)), 0.15 + cured * 0.85).offsetHSL(0, 0, jitter);
}
let _dry: THREE.Color | null = null;
/**
 * Concrete lightens as it cures. The colour is worked out in the vertex shader from the pour time of each instance
 * and the game clock, so nothing is rewritten as time passes (docs/RENDER.md E7). The instance colour attribute holds
 * (pour time, lightness offset, 0) instead of a colour; the lightness offset is Color.offsetHSL's, in closed form.
 */
export function cureShader(sh: { uniforms: Record<string, { value: unknown }>; vertexShader: string }) {
  const wet = new THREE.Color(PAL.concreteWet), dry = new THREE.Color(PAL.concrete);
  const v3 = (c: THREE.Color) => `vec3( ${c.r.toFixed(6)}, ${c.g.toFixed(6)}, ${c.b.toFixed(6)} )`;
  sh.uniforms.uGm = CURE_GM;
  sh.vertexShader = sh.vertexShader
    .replace('#include <common>', '#include <common>\nuniform float uGm;')
    .replace('#include <color_vertex>', `#include <color_vertex>
#ifdef USE_INSTANCING_COLOR
	{
		float cured = clamp( ( uGm - instanceColor.x ) / ${CURE_MIN.toFixed(1)}, 0.0, 1.0 );
		vec3 cc = mix( ${v3(wet)}, ${v3(dry)}, 0.15 + cured * 0.85 );
		float l0 = 0.5 * ( max( cc.r, max( cc.g, cc.b ) ) + min( cc.r, min( cc.g, cc.b ) ) );
		float l1 = clamp( l0 + instanceColor.y, 0.0, 1.0 );
		float chroma = ( 1.0 - abs( 2.0 * l1 - 1.0 ) ) / max( 0.00001, 1.0 - abs( 2.0 * l0 - 1.0 ) );
		vColor.rgb = vec3( l1 ) + ( cc - vec3( l0 ) ) * chroma;
	}
#endif`);
}
let _BM: ReturnType<typeof buildMats> | null = null;
function buildMats() {
  const conc = mat({ color: 0xffffff, rough: 0.88, map: TEX.concrete() });
  conc.onBeforeCompile = cureShader;
  conc.customProgramCacheKey = () => 'conc-cure';
  // for tools that read instance colours (tools/test/coplanar-audit.mjs): what this material's stand for
  conc.userData.cure = { gm: CURE_GM, minutes: CURE_MIN, wet: new THREE.Color(PAL.concreteWet).toArray(), dry: new THREE.Color(PAL.concrete).toArray() };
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
    partition: mat({ color: 0xffffff, rough: 0.86 }),
    light: mat({ color: 0xffffff, emissive: 0xfff1d6, ei: 0, rough: 0.4 }),
    duct: mat({ color: 0xffffff, rough: 0.42, metal: 0.65 }),
    intGlass: new THREE.MeshStandardMaterial({ color: 0x8db3c9, roughness: 0.15, metalness: 0.25, transparent: true, opacity: 0.36, depthWrite: false }),
    debris: mat({ color: 0x9a8f80, rough: 0.95 }),
    parapet: mat({ color: 0xd9d5ce, rough: 0.85, map: TEX.concrete() }),
    roofTop: mat({ color: 0xcfd2d4, rough: 0.5, metal: 0.4 }),
    stair: mat({ color: PAL.scaffold, rough: 0.5, metal: 0.3 }),
  };
}

type IM = THREE.InstancedMesh;
/**
 * One instanced mesh and where the pass over the elements stands in it (see BuildingView.sync). The instances lie in
 * element order: `rd` walks the layout of the last pass, `n` the one being written.
 */
interface Batch {
  idx: number; name: string; im: IM;
  /** Instances of the last pass's layout, of them read so far, and written so far in the new layout. */
  old: number; rd: number; n: number;
  /** Old instances from `snapAt` on, set aside when a longer element was about to be written over them (-1: none). */
  snapAt: number; snapM: Float32Array | null; snapC: Float32Array | null;
  /** Slots written in this pass: [lo, hi). */
  lo: number; hi: number;
  /** Instances the element being drawn has put in so far. */
  ecnt: number;
}
/**
 * What an element's drawing reads besides its own state: each is asked through BuildingView.q(), which notes the
 * answer, and the element is drawn again when an answer changes. Reading another element's state (or the ground, or an
 * elevator) any other way leaves the drawing stale until that element itself changes.
 */
const D = {
  /** Ground height at element a. */
  ground: 0,
  /** Flags `b` of element a's state (0 where a is -1). */
  st: 1,
  /** Pour time of element a as the concrete shader takes it (cureT). */
  cure: 2,
  /** Every slab panel touching the head of column a is cast full. */
  slabCast: 3,
  /** A raft bay under element a is cast. */
  raftCast: 4,
  /** Index of the raft bay under element a that is cast full, or -1. */
  raftFull: 5,
  /** Element a (a column or wall, -1: none) has no concrete in it yet. */
  open: 6,
  /** Element a (a core wall, -1: none) has not been started. */
  idle: 7,
  /** The interior of storey a is drawn (not sealed, or shown by the cutaway). */
  intVis: 8,
  /** Storey a is sealed. */
  sealed: 9,
  /** The elevator of shaft a is running. */
  elevReady: 10,
  /** The internal-climbing opening in slab level a is still open. */
  holeOpen: 11,
  /** The penthouse roof has concrete in it. */
  pentRoofCast: 12,
} as const;
const EMPTY: number[] = [];
/** Scratch for Batch.snapM / snapC, handed out afresh in every pass. */
let _arena = new Float32Array(1 << 16), _arenaAt = 0;
function scratch(len: number): Float32Array {
  if (_arenaAt + len > _arena.length) { _arena = new Float32Array(Math.max(len, _arena.length * 2)); _arenaAt = 0; }
  const v = _arena.subarray(_arenaAt, _arenaAt + len);
  _arenaAt += len;
  return v;
}
/** Elements a pass draws again in turn though nothing says they changed (see BuildingView.heal). */
const HEAL_STEP = 8;

const _v = new THREE.Vector3();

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
  /**
   * Elements every pass draws again in turn, changed or not (0: none; the test of the incremental pass turns it off).
   * A drawing that read something without asking through q() (see D) is put right within some hundred passes, at
   * no more than a few elements' cost a pass.
   */
  heal = HEAL_STEP;
  private healAt = 0;
  /** What every element's drawing depends on: a change draws them all again. */
  private key = '';
  private bat: Record<string, Batch> = {};
  private bats: Batch[] = [];
  /** Sphere holding everything the building ever draws: the meshes' bounds, never recomputed. */
  private bounds = new THREE.Sphere();
  // ---- per element, as drawn by the last pass: its own state, the answers it was given (kind, a, b, answer) and its
  // instances (batch index, count)
  private elemsOf: Elem[] | null = null;
  private sSt = new Int32Array(0);
  private sWk = new Float64Array(0); private sFill = new Float64Array(0); private sBFill = new Float64Array(0); private sPourT = new Float64Array(0);
  private deps: number[][] = [];
  private runs: number[][] = [];
  // ---- what never changes: where the elements a drawing asks about are
  private colAt = new Map<string, number>();
  private coreWallAt = new Map<string, number>();
  private pentSlabAt = new Map<string, number>();
  private slabsAt = new Map<number, number[]>();
  private plugIdx = new Map<number, number>();
  private rafts: number[] = [];
  private pentSlabs: number[] = [];
  private hoistIdx = -1; private portalTopIdx = -1;
  private touching = new Map<number, number[]>();
  private under = new Map<number, number[]>();
  // ---- answers worked out once per pass
  private w!: World;
  private sealedMemo = new Map<number, boolean>();
  private elevMemo: ReturnType<World['elevatorsFor']> | null = null;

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
      if (color) { im.setColorAt(0, new THREE.Color(1, 1, 1)); im.instanceColor!.setUsage(THREE.DynamicDrawUsage); }
      im.boundingSphere = this.bounds;
      this.m[name] = im; this.group.add(im);
      // the elevator cars are redrawn every frame by updateElevators, not by the pass over the elements
      if (name !== 'elevDyn') {
        const B: Batch = { idx: this.bats.length, name, im, old: 0, rd: 0, n: 0, snapAt: -1, snapM: null, snapC: null, lo: 0, hi: 0, ecnt: 0 };
        this.bat[name] = B; this.bats.push(B);
      }
    };
    // everything drawn lies over the elements or by the access (stair tower, hoist), within the scaffold's reach, and
    // between the pile heads and the roof plant
    const box3 = new THREE.Box3();
    for (const e of E) box3.expandByPoint(_v.set(e.x - e.w / 2, 0, e.z - e.d / 2)).expandByPoint(_v.set(e.x + e.w / 2, 0, e.z + e.d / 2));
    box3.expandByPoint(_v.set(b.def.access.x, 0, b.def.access.z));
    box3.expandByScalar(6);
    box3.min.y = Math.min(b.levelY(b.base), b.def.groundY) - 12; box3.max.y = b.levelY(b.top + 1) + 8;
    box3.getBoundingSphere(this.bounds);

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
    mk('openRail', G.unit, BM.scafToe, Math.max(16, cnt('plug') * 16 + 32), false);
    mk('part', G.unit, BM.partition, Math.max(32, nFit * 4), true, true);
    mk('light', G.unit, BM.light, Math.max(16, nFit * 2), false, true);
    mk('duct', G.unit, BM.duct, Math.max(32, nFit * 4), true, true);
    mk('intGlass', G.unit, BM.intGlass, Math.max(8, nFit), false);
    mk('elevDyn', G.unit, BM.duct, Math.max(8, b.core.elevators.length * 8), true, true);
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
    CURE_GM.value = w.gm;
    const nextLod = chooseFormLod(pxPerMetre, this.formLod, quality);
    const lodChanged = nextLod !== this.formLod;
    if (lodChanged) {
      this.formLod = nextLod;
      const G = _G!;
      this.m.prop.geometry = G.prop[nextLod];
      this.m.clamp.geometry = G.clamp[nextLod];
      this.m.scafBrace.geometry = G.scafBrace[nextLod];
    }
    // the same frames in another geometry: nothing to rebuild
    const frameLod: FormLod = nextLod === 2 || chooseScafFrameSlim(pxPerMetre, this.frameLod === 2, quality) ? 2 : nextLod;
    if (frameLod !== this.frameLod) {
      this.frameLod = frameLod;
      this.m.scafFrame.geometry = _G!.scafFrame[frameLod];
    }
    // The cutaway level, the level of detail and the crane's ties change what many elements draw: all are drawn
    // again. Otherwise a pass looks at every element and draws only those that changed. b.version tells of the
    // elements; the ground under the spoil heaps and the elevators change without it, so a pass is made every 4
    // simulated seconds too.
    const site = w.site.crane;
    const key = `${cutLevel}:${this.formLod}:${site.host}:${site.type}:${site.x}:${site.z}:${b.crane.ties?.length ?? 0}`;
    const all = key !== this.key;
    if (all || b.version !== this.ver || Math.abs(w.t - this.lastT) > 4) {
      this.ver = b.version; this.cut = cutLevel; this.lastT = w.t; this.key = key;
      this.sync(w, cutLevel, all);
    }
    this.updateElevators(w, cutLevel);
  }

  /** Smooth 60 fps update of live permanent elevator cars & sliding landing doors (only drawn when exposed in cutaway). */
  private updateElevators(w: World, cutLevel: number) {
    const im = this.m.elevDyn;
    if (!im) return;
    const b = this.b;
    const elevs = w.elevatorsFor(b.id);
    if (cutLevel >= 99 || !elevs.some((e) => e.ready)) {
      if (im.count !== 0) { im.count = 0; im.visible = false; }
      return;
    }
    const M4 = new THREE.Matrix4(), q = new THREE.Quaternion(), v = new THREE.Vector3(), s = new THREE.Vector3(), c = new THREE.Color();
    let idx = 0;
    const emit = (x: number, y: number, z: number, sx: number, sy: number, sz: number, hex: number) => {
      if (idx >= im.instanceMatrix.count) return;
      v.set(x, y, z); s.set(sx, sy, sz);
      M4.compose(v, q, s);
      im.setMatrixAt(idx, M4);
      if (im.instanceColor) im.setColorAt(idx, c.setHex(hex));
      idx++;
    };
    const cutY = b.levelY(cutLevel) + b.storeyH(cutLevel + 1);
    for (const ev of elevs) {
      if (!ev.ready) continue;
      const sp = ev.spec(w);
      if (!sp) continue;
      const cx = (sp.x0 + sp.x1) * 0.5, cz = (sp.z0 + sp.z1) * 0.5;
      const alongX = sp.doorSide === 'n' || sp.doorSide === 's';
      const cw = alongX ? sp.carW : sp.carD, cd = alongX ? sp.carD : sp.carW;
      // Draw moving elevator car if within visible vertical range
      if (ev.carY <= cutY - 0.1) {
        const ch = Math.min(2.25, Math.max(0.25, cutY - ev.carY - 0.08));
        // Floor platform + back/side cab shell (open top in cutaway so riders inside are clearly visible!)
        emit(cx, ev.carY + 0.05, cz, cw, 0.09, cd, 0x454c54);
        const wallT = 0.06;
        // Back wall opposite door
        emit(cx - sp.dirX * (sp.carD * 0.5 - wallT * 0.5), ev.carY + 0.095 + ch * 0.5, cz - sp.dirZ * (sp.carD * 0.5 - wallT * 0.5),
          alongX ? cw : wallT, ch, alongX ? wallT : cd, 0xcfd4da);
        // Side walls (shortened clear of back wall to prevent corner coplanar overlap)
        const tx = -sp.dirZ, tz = sp.dirX;
        const sideLen = sp.carD - wallT - 0.008;
        const sideShift = sp.dirX * (wallT * 0.5 + 0.004);
        const sideShiftZ = sp.dirZ * (wallT * 0.5 + 0.004);
        for (const sg of [-1, 1]) {
          emit(cx + tx * sg * (sp.carW * 0.5 - wallT * 0.5) + sideShift, ev.carY + 0.095 + ch * 0.5, cz + tz * sg * (sp.carW * 0.5 - wallT * 0.5) + sideShiftZ,
            alongX ? wallT : sideLen, ch, alongX ? sideLen : wallT, 0xbec5cc);
        }
      }
      // Bi-parting stainless landing doors on the exposed cutaway floor
      if (cutLevel >= b.base && cutLevel < b.top) {
        const expY = b.levelY(cutLevel);
        const atFloor = Math.abs(ev.carY - expY) < 0.08;
        const openFrac = atFloor ? ev.doors : 0;
        const leafW = sp.doorW * 0.48 * (1 - openFrac * 0.85);
        if (leafW > 0.04) {
          const tx = -sp.dirZ, tz = sp.dirX;
          for (const sg of [-1, 1]) {
            const off = sg * (sp.doorW * 0.5 - leafW * 0.5 - 0.01);
            emit(sp.doorX + tx * off, expY + 1.06, sp.doorZ + tz * off,
              alongX ? leafW : 0.05, 2.06, alongX ? 0.05 : leafW, 0xa8b1ba);
          }
        }
      }
    }
    im.count = idx;
    im.visible = idx > 0;
    im.instanceMatrix.needsUpdate = true;
    if (im.instanceColor) im.instanceColor.needsUpdate = true;
  }

  /** Give an instanced mesh room for `need` instances (keeping the matrices & colours in it). */
  private grow(B: Batch, need: number): IM {
    const old = B.im;
    let cap = old.instanceMatrix.count * 2;
    while (cap < need) cap *= 2;
    const im = new THREE.InstancedMesh(old.geometry, old.material, cap);
    im.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    (im.instanceMatrix.array as Float32Array).set(old.instanceMatrix.array as Float32Array);
    if (old.instanceColor) {
      im.setColorAt(0, new THREE.Color(1, 1, 1));
      im.instanceColor!.setUsage(THREE.DynamicDrawUsage);
      (im.instanceColor!.array as Float32Array).set(old.instanceColor.array as Float32Array);
    }
    im.count = old.count; im.castShadow = old.castShadow; im.receiveShadow = old.receiveShadow; im.name = old.name;
    im.boundingSphere = this.bounds;
    this.group.remove(old); old.dispose(); this.group.add(im);
    this.m[B.name] = im; B.im = im;
    return im;
  }

  /** Where the elements a drawing asks about are (their kind, level and place never change). */
  private index(E: Elem[]) {
    const b = this.b, n = E.length;
    this.elemsOf = E;
    this.sSt = new Int32Array(n);
    this.sWk = new Float64Array(n); this.sFill = new Float64Array(n); this.sBFill = new Float64Array(n); this.sPourT = new Float64Array(n);
    this.deps = new Array<number[]>(n).fill(EMPTY); this.runs = new Array<number[]>(n).fill(EMPTY);
    for (const m of [this.colAt, this.coreWallAt, this.pentSlabAt, this.slabsAt, this.plugIdx, this.touching, this.under]) m.clear();
    this.rafts = []; this.pentSlabs = []; this.hoistIdx = -1; this.portalTopIdx = -1;
    const first = <K>(m: Map<K, number>, k: K, i: number) => { if (!m.has(k)) m.set(k, i); };
    for (let i = 0; i < n; i++) {
      const e = E[i];
      if (e.t === 'col') this.colAt.set(`${e.lv}:${e.ix}:${e.iz}`, i);
      else if (e.t === 'coreWall') first(this.coreWallAt, `${e.lv}:${e.ix}:${e.iz}`, i);
      else if (e.t === 'raft') this.rafts.push(i);
      else if (e.t === 'plug') { if (b.plugBay && e.lv >= 1) first(this.plugIdx, e.lv, i); }
      else if (e.t === 'extStair') { if (e.ax === 9 && this.hoistIdx < 0) this.hoistIdx = i; }
      else if (e.t === 'facade') {
        if (this.portalTopIdx < 0 && e.lv === b.top && e.ax === 3 && Math.abs(e.z - b.def.access.z) < e.w * 0.55) this.portalTopIdx = i;
      } else if (e.t === 'slab') {
        const l = this.slabsAt.get(e.lv); if (l) l.push(i); else this.slabsAt.set(e.lv, [i]);
        if (e.lv === b.top + 1) { this.pentSlabs.push(i); first(this.pentSlabAt, `${e.ix}:${e.iz}`, i); }
      }
    }
  }
  /** The slab panels of column i's level that touch its head. */
  private slabsTouching(i: number): number[] {
    let l = this.touching.get(i);
    if (!l) {
      const E = this.elemsOf!, e = E[i];
      l = (this.slabsAt.get(e.lv) ?? EMPTY).filter((k) => Math.abs(E[k].x - e.x) <= E[k].w / 2 + 0.01 && Math.abs(E[k].z - e.z) <= E[k].d / 2 + 0.01);
      this.touching.set(i, l);
    }
    return l;
  }
  /** The raft bays element i stands over. */
  private raftsUnder(i: number): number[] {
    let l = this.under.get(i);
    if (!l) {
      const E = this.elemsOf!, e = E[i];
      l = this.rafts.filter((k) => Math.abs(E[k].x - e.x) <= E[k].w / 2 + 0.01 && Math.abs(E[k].z - e.z) <= E[k].d / 2 + 0.01);
      this.under.set(i, l);
    }
    return l;
  }
  /** Sealed-floor interior culling (docs/INTERIOR.md §8): the interior of an enclosed storey is drawn only where the
   *  cutaway exposes it (or shows it through an open mall atrium void). */
  private interiorVisible(s: number): boolean {
    const b = this.b, cut = this.cut;
    if (s > b.top) return true;
    if (!this.sealed(s)) return true;
    if (cut >= 99) return false;
    if (s === cut + 1) return true;
    const atrium = b.core.atrium;
    return !!atrium && cut >= atrium.fromLv && s === atrium.fromLv;
  }
  private sealed(s: number): boolean {
    let v = this.sealedMemo.get(s);
    if (v === undefined) this.sealedMemo.set(s, (v = this.b.isFloorSealed(s)));
    return v;
  }
  /** The answer to question `k` about `a` (and `b2`): see D. Everything a drawing reads beyond its element goes here. */
  private q(k: number, a: number, b2: number): number {
    const E = this.elemsOf!;
    switch (k) {
      case D.ground: return this.w.groundY(E[a].x, E[a].z);
      case D.st: return a < 0 ? 0 : E[a].st & b2;
      case D.cure: return cureT(E[a]);
      case D.slabCast: {
        const ss = this.slabsTouching(a);
        if (!ss.length) return 0;
        for (const i of ss) if (!(E[i].st & F.CONC) || E[i].fill < 1) return 0;
        return 1;
      }
      case D.raftCast: { for (const i of this.raftsUnder(a)) if (E[i].st & F.CONC) return 1; return 0; }
      case D.raftFull: { for (const i of this.raftsUnder(a)) if ((E[i].st & F.CONC) && E[i].fill >= 1) return i; return -1; }
      case D.open: return a >= 0 && !(E[a].st & F.CONC) && E[a].fill <= 0 ? 1 : 0;
      case D.idle: return a >= 0 && !(E[a].st & F.REBAR) && E[a].wk <= 0.01 ? 1 : 0;
      case D.intVis: return this.interiorVisible(a) ? 1 : 0;
      case D.sealed: return this.sealed(a) ? 1 : 0;
      case D.elevReady: {
        const evs = this.elevMemo ?? (this.elevMemo = this.w.elevatorsFor(this.b.id));
        for (const ev of evs) if (ev.shaftIdx === a) return ev.ready ? 1 : 0;
        return 0;
      }
      case D.holeOpen: { const p = this.plugIdx.get(a); return p !== undefined && !(E[p].st & F.CONC) ? 1 : 0; }
      case D.pentRoofCast: { for (const i of this.pentSlabs) if (E[i].st & F.CONC) return 1; return 0; }
    }
    return 0;
  }
  /** Set aside the old instances of B not read yet: the element being drawn is about to write over them. */
  private snapshot(B: Batch) {
    const len = B.old - B.rd, im = B.im;
    B.snapM = scratch(len * 16);
    B.snapM.set((im.instanceMatrix.array as Float32Array).subarray(B.rd * 16, B.old * 16));
    if (im.instanceColor) {
      B.snapC = scratch(len * 3);
      B.snapC.set((im.instanceColor.array as Float32Array).subarray(B.rd * 3, B.old * 3));
    }
    B.snapAt = B.rd;
  }
  /** Carry the next `c` old instances of B (an element that has not changed) to where the new layout has them. */
  private carry(B: Batch, c: number) {
    if (B.snapAt >= 0 || B.rd !== B.n) {
      let im = B.im;
      if (B.n + c > im.instanceMatrix.count) im = this.grow(B, B.n + c);
      const M = im.instanceMatrix.array as Float32Array, C = im.instanceColor ? im.instanceColor.array as Float32Array : null;
      if (B.snapAt >= 0) {
        const o = B.rd - B.snapAt;
        M.set(B.snapM!.subarray(o * 16, (o + c) * 16), B.n * 16);
        if (C) C.set(B.snapC!.subarray(o * 3, (o + c) * 3), B.n * 3);
      } else {
        M.copyWithin(B.n * 16, B.rd * 16, (B.rd + c) * 16);
        if (C) C.copyWithin(B.n * 3, B.rd * 3, (B.rd + c) * 3);
      }
      if (B.n < B.lo) B.lo = B.n;
      if (B.n + c > B.hi) B.hi = B.n + c;
    }
    B.rd += c; B.n += c;
  }

  /**
   * Bring the instances up to the elements' state. Each mesh holds its instances in element order, the same layout
   * whatever the history (a pass that draws every element gives the same buffers, which is how it is tested). An
   * element is drawn again when its own state or an answer it was given (D) has changed; the instances of the others
   * stay as they are, moved along where an earlier element now takes more or fewer slots. Only the slots written are
   * sent to the GPU (docs/RENDER.md E7).
   */
  private sync(w: World, cut: number, all: boolean) {
    const b = this.b, E = b.elems;
    this.w = w;
    if (E !== this.elemsOf || E.length !== this.sSt.length) { this.index(E); all = true; }
    this.sealedMemo.clear(); this.elevMemo = null;
    _arenaAt = 0;
    const bats = this.bats;
    for (const B of bats) { B.old = all ? 0 : B.im.count; B.rd = 0; B.n = 0; B.snapAt = -1; B.snapM = B.snapC = null; B.lo = 1e9; B.hi = 0; B.ecnt = 0; }
    const touched: Batch[] = [];
    const asked: number[] = [];
    /** Ask about something other than the element being drawn, and note the answer. */
    const dep = (k: number, a: number, b2 = 0): number => { const v = this.q(k, a, b2); asked.push(k, a, b2, v); return v; };
    const M4 = new THREE.Matrix4(), q = new THREE.Quaternion(), eul = new THREE.Euler(0, 0, 0, 'YXZ'), v = new THREE.Vector3(), s = new THREE.Vector3(), col = new THREE.Color();
    const yAxis = new THREE.Vector3(0, 1, 0);
    const put = (name: string, x: number, y: number, z: number, sx: number, sy: number, sz: number, ry = 0, c?: THREE.Color, rx = 0) => {
      const B = this.bat[name], i = B.n;
      let im = B.im;
      if (B.snapAt < 0 && i >= B.rd && B.rd < B.old) this.snapshot(B);
      if (i >= im.instanceMatrix.count) im = this.grow(B, i + 1);
      if (rx !== 0) q.setFromEuler(eul.set(rx, ry, 0, 'YXZ'));
      else q.setFromAxisAngle(yAxis, ry);
      v.set(x, y, z); s.set(sx, sy, sz);
      M4.compose(v, q, s).toArray(im.instanceMatrix.array, i * 16);
      if (im.instanceColor) {
        const C = im.instanceColor.array;
        if (c) { C[i * 3] = c.r; C[i * 3 + 1] = c.g; C[i * 3 + 2] = c.b; } else C[i * 3] = C[i * 3 + 1] = C[i * 3 + 2] = 1;
      }
      B.n = i + 1;
      if (B.ecnt++ === 0) touched.push(B);
      if (i < B.lo) B.lo = i;
      if (i >= B.hi) B.hi = i + 1;
    };
    // the rebar & formwork pieces of an element put in so far (all of them at wk = 1)
    const drawRebar = (e: Elem, kind: RebarKind, wk: number) => {
      forEachRebarBox(rebarLayout(b, e, kind), e, wk, (k, x, y, z, sx, sy, sz, ry) => put(k, x, y, z, sx, sy, sz, ry));
    };
    const drawForm = (e: Elem, kind: FormKind, wk: number, strip: boolean) => {
      forEachFormBox(formworkLayout(b, e, kind), e, wk, strip, (k, x, y, z, sx, sy, sz, ry, rx) => put(k, x, y, z, sx, sy, sz, ry, undefined, rx), this.formLod);
    };
    // what the concrete meshes take in place of a colour (see cureShader): the pour time and the lightness offset
    const concCol = (e: Elem) => col.setRGB(cureT(e), cureJitter(e), 0);
    /** The same for another element than the one being drawn (index i). */
    const concColOf = (i: number) => col.setRGB(dep(D.cure, i), cureJitter(E[i]), 0);
    const L = (k: number) => b.levelY(k);
    const visibleLv = (lv: number) => lv <= cut;
    const isCut = cut < 99;
    const exposedStorey = isCut ? cut + 1 : -999;
    const storeyInteriorVisible = (s: number) => dep(D.intVis, s) === 1;
    const isExposedCut = (s: number) => isCut && s === exposedStorey;
    const pentClr = b.colSize / 2 + 0.03;
    const eastHoist = b.def.access.kind === 'hoist' && b.def.access.side === 'e';
    const wallSpans = (e: Elem, z: number): [number, number][] => eastHoist && e.ax === 3 && !(e.st & F.PATCH)
      ? hoistWallSpans(b.def.access.z, z, e.w) : [[z, e.w]];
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
    /** Draw element e (index ei): everything it reads besides its own state goes through dep(). */
    const draw = (e: Elem, ei: number) => {
      const checkLv = e.t === 'elev' && e.ax === 0
        ? b.base
        : (e.t === 'slab' || e.t === 'beam' || e.t === 'raft' || e.t === 'gbeam' || e.t === 'pile' || e.t === 'plug' ? e.lv : e.lv - 1);
      if (e.lv !== -99 && !visibleLv(checkLv)) return;
      switch (e.t) {
        case 'pile': {
          const top = L(e.lv);
          if (!(e.st & F.CONC)) {
            if (e.wk <= 0) break;
            const gy = dep(D.ground, ei);
            // drill spoil mound growing beside the hole
            if (e.wk >= 0.12 && e.wk < 0.95) {
              const s = Math.min(1, (e.wk - 0.12) / 0.40);
              put('pileSpoil', e.x + 1.1, gy - 0.02, e.z + 0.9, 0.5 + s * 0.9, 0.18 + s * 0.55, 0.5 + s * 0.9);
            }
            break;
          }
          // cast pile: visible protruding slightly above grade right after casting, exposed deeper by excavation,
          // then chipped down during pileChip to reveal anchor dowels until enclosed by the raft pour
          if (!dep(D.raftCast, ei)) {
            const cutY = top - 0.52;
            const fullCapH = (top + PILE_RIG.castTop) - cutY;
            const capH = (e.st & F.DONE) ? 0.04 : Math.max(0.04, fullCapH * (1 - e.wk));
            put('pileHead', e.x, cutY - 0.45, e.z, 0.8, 0.45 + capH, 0.8, 0, concCol(e));
            if (!(e.st & F.DONE) && e.wk > 0.05) {
              const gy = dep(D.ground, ei);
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
          const castH = e.t === 'col' && dep(D.slabCast, ei) ? h + 0.5 : (formOn ? h - 0.03 : h);
          if (e.st & F.CONC) {
            put('conc', e.x, y0 + castH / 2, e.z, w2, castH, d2, 0, concCol(e));
          } else if (e.fill > 0) {
            const ch = (h - 0.03) * e.fill;
            put('conc', e.x, y0 + ch / 2, e.z, w2, ch, d2, 0, concCol(e));
          }
          // first-storey column starter bars rising out of the cast raft (placed during raftRebar)
          if (e.t === 'col' && e.lv === b.base + 1 && !(e.st & F.CONC)) {
            const rf = dep(D.raftFull, ei);
            if (rf >= 0) {
              const slab = L(b.base);
              put('conc', e.x, slab + 0.075, e.z, w2, 0.09, d2, 0, concColOf(rf));
              put('starter', e.x, slab + 0.1, e.z, w2 * 0.8, 1.1, d2 * 0.8);
            }
          }
          if (e.t === 'col' && e.st & F.CONC && e.lv < b.top) {
            const above = this.colAt.get(`${e.lv + 1}:${e.ix}:${e.iz}`);
            const slab = L(e.lv);
            // the column's bars stand out of its head for the lap with the next storey. Before the floor is cast they rise
            // out of the column (formwork) top through the beam-slab joint; once the slab around the head is poured, a
            // short concrete kicker sits on the slab with the bars standing out of it. Nothing is drawn at floor level
            // before that floor exists. The next column's bars are stood up beside them (lapped), so both stay until
            // that column is cast around them.
            if (above !== undefined && visibleLv(e.lv) && dep(D.open, above)) {
              if (dep(D.slabCast, ei)) {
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
          const isPent = e.lv === b.top + 1;
          const formOn = !!(e.st & F.FORM) && !(e.st & F.STRIP);
          const formStage = !(e.st & F.FORM) && e.wk > 0;
          const stripping = formOn && !!(e.st & F.CURED) && e.wk > 0;
          if (isPent) {
            // Penthouse roof slab aligned cleanly over inset penthouse walls (zero parapet overlap)
            const pent = b.core.penthouse;
            const px0 = Math.max(e.x - e.w / 2, pent.x0 + pentClr - 0.06);
            const px1 = Math.min(e.x + e.w / 2, pent.x1 - pentClr + 0.06);
            const pz0 = Math.max(e.z - e.d / 2, pent.z0 + pentClr - 0.06);
            const pz1 = Math.min(e.z + e.d / 2, pent.z1 - pentClr + 0.06);
            const pw = px1 - px0, pd = pz1 - pz0, pcx = (px0 + px1) / 2, pcz = (pz0 + pz1) / 2;
            const fVis = stripping ? 1 - e.wk : formOn ? 1 : formStage ? e.wk : 0;
            if (fVis > 0.02) put('deck', pcx, top - 0.22, pcz, pw * fVis, 0.04, pd);
            if ((e.st & F.REBAR || (e.st & F.FORM && e.wk > 0)) && !(e.st & F.CONC)) {
              const rFrac = e.st & F.REBAR ? 1 : e.wk;
              const nxB = Math.max(2, Math.floor(pw / 0.55));
              for (let i = 0; i < Math.ceil(nxB * rFrac); i++) {
                const bx = px0 + 0.15 + (i / Math.max(1, nxB - 1)) * (pw - 0.3);
                put('bar', bx, top - 0.12, pcz, 0.03, 0.03, pd - 0.2);
              }
            }
            if ((e.st & F.CONC) || e.fill >= 1) {
              put('conc', pcx, top - 0.1, pcz, pw - 0.004, 0.2, pd - 0.004, 0, concCol(e));
            }
            break;
          }
          if (stripping) drawForm(e, 'slab', e.wk, true);
          else if (formOn) drawForm(e, 'slab', 1, false);
          else if (formStage) drawForm(e, 'slab', e.wk, false);
          if ((e.st & F.REBAR || (e.st & F.FORM && e.wk > 0 && !(e.st & F.CONC))) && !(e.st & F.CONC && e.fill >= 1)) {
            drawRebar(e, 'slab', e.st & F.REBAR ? 1 : e.wk);
          }
          if ((e.st & F.CONC) || e.fill >= 1) {
            const holes = b.slabHoles(e);
            if (holes.length) {
              const c = concCol(e).clone();
              const outer = { x0: e.x - e.w / 2, z0: e.z - e.d / 2, x1: e.x + e.w / 2, z1: e.z + e.d / 2 };
              for (const r of subtractHoles(outer, holes, 0.002)) {
                put('conc', (r.x0 + r.x1) / 2, top - 0.1, (r.z0 + r.z1) / 2, r.x1 - r.x0, 0.2, r.z1 - r.z0, 0, c);
              }
              const showGuard = storeyInteriorVisible(e.lv + 1);
              if (showGuard) {
                for (const hl of holes) {
                  if (hl.kind === 'crane') {
                    if (dep(D.st, this.plugIdx.get(e.lv) ?? -1, F.CONC)) continue;
                    const R = OPENING.half + OPENING.rail, rh = OPENING.railH, span = 2 * R - 0.06;
                    const hx = (hl.x0 + hl.x1) / 2, hz = (hl.z0 + hl.z1) / 2;
                    for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
                      put('openRail', hx + sx * R, top + rh / 2 + 0.004, hz + sz * R, 0.05, rh, 0.05);
                    }
                    for (const ry of [0.56, rh - 0.02]) {
                      put('openRail', hx, top + ry, hz - R, span, 0.042, 0.042);
                      put('openRail', hx, top + ry, hz + R, span, 0.042, 0.042);
                      put('openRail', hx - R, top + ry, hz, 0.042, 0.042, span);
                      put('openRail', hx + R, top + ry, hz, 0.042, 0.042, span);
                    }
                    put('openRail', hx, top + 0.08, hz - R, span, 0.14, 0.024);
                    put('openRail', hx, top + 0.08, hz + R, span, 0.14, 0.024);
                    put('openRail', hx - R, top + 0.08, hz, 0.024, 0.14, span);
                    put('openRail', hx + R, top + 0.08, hz, 0.024, 0.14, span);
                  } else if (hl.kind === 'atrium') {
                    // Glass & brushed-steel atrium balustrade around mall floor void
                    const rx0 = hl.x0 - 0.06, rx1 = hl.x1 + 0.06, rz0 = hl.z0 - 0.06, rz1 = hl.z1 + 0.06;
                    const hx = (rx0 + rx1) / 2, hz = (rz0 + rz1) / 2;
                    const sw = rx1 - rx0 - 0.06, sd = rz1 - rz0 - 0.06;
                    for (const px of [rx0, rx1]) for (const pz of [rz0, rz1]) {
                      put('duct', px, top + 0.52, pz, 0.05, 1.02, 0.05, 0, col.setHex(0x8e98a2));
                    }
                    put('duct', hx, top + 1.045, rz0, sw + 0.02, 0.036, 0.045, 0, col.setHex(0xb8c0c8));
                    put('duct', hx, top + 1.045, rz1, sw + 0.02, 0.036, 0.045, 0, col.setHex(0xb8c0c8));
                    put('duct', rx0, top + 1.045, hz, 0.045, 0.036, sd + 0.02, 0, col.setHex(0xb8c0c8));
                    put('duct', rx1, top + 1.045, hz, 0.045, 0.036, sd + 0.02, 0, col.setHex(0xb8c0c8));
                    put('intGlass', hx, top + 0.52, rz0, sw - 0.02, 0.94, 0.024);
                    put('intGlass', hx, top + 0.52, rz1, sw - 0.02, 0.94, 0.024);
                    put('intGlass', rx0, top + 0.52, hz, 0.024, 0.94, sd - 0.02);
                    put('intGlass', rx1, top + 0.52, hz, 0.024, 0.94, sd - 0.02);
                  } else if (hl.kind === 'elevator' || hl.kind === 'stair') {
                    // Temporary opening guardrail while shaft walls on storey above have not started rebar yet
                    if (dep(D.idle, this.coreWallAt.get(`${e.lv + 1}:${e.ix}:${e.iz}`) ?? -1)) {
                      const rx0 = hl.x0 + 0.06, rx1 = hl.x1 - 0.06, rz0 = hl.z0 + 0.06, rz1 = hl.z1 - 0.06;
                      if (rx1 - rx0 > 0.3 && rz1 - rz0 > 0.3) {
                        const hx = (rx0 + rx1) / 2, hz = (rz0 + rz1) / 2;
                        const sw = rx1 - rx0 - 0.06, sd = rz1 - rz0 - 0.06;
                        for (const ry of [0.52, 1.02]) {
                          put('openRail', hx, top + ry, rz0, sw, 0.036, 0.036);
                          put('openRail', hx, top + ry, rz1, sw, 0.036, 0.036);
                          put('openRail', rx0, top + ry, hz, 0.036, 0.036, sd);
                          put('openRail', rx1, top + ry, hz, 0.036, 0.036, sd);
                        }
                      }
                    }
                  }
                }
              }
            } else {
              put('conc', e.x, top - 0.1, e.z, e.w, 0.2, e.d, 0, concCol(e));
            }
          }
          break;
        }
        case 'coreWall': {
          const isPent = e.lv === b.top + 1;
          if (!isPent && !storeyInteriorVisible(e.lv)) break;
          const y0 = L(e.lv - 1), h = b.storeyH(e.lv) - 0.2;
          const formOn = !!(e.st & F.FORM) && !(e.st & F.STRIP);
          const rebarStage = !(e.st & F.REBAR) && e.wk > 0;
          const formStage = !(e.st & F.FORM) && !!(e.st & F.REBAR) && e.wk > 0;
          const stripping = formOn && !!(e.st & F.CURED) && e.wk > 0;
          const rebarVis = !(e.st & F.CONC) ? (e.st & F.REBAR ? 1 : rebarStage ? e.wk : 0) : 0;
          const formVis = stripping ? 1 - e.wk : formOn ? 1 : formStage ? e.wk : 0;
          const concH = (e.st & F.CONC) ? (formOn ? h - 0.03 : h) : (e.fill > 0 ? (h - 0.03) * e.fill : 0);
          type WallSeg = { x: number; z: number; ax: 0 | 1; len: number; thick: number; door?: { off: number; w: number; h: number; kind: 'elev' | 'stair' | 'roof' } };
          let segs: WallSeg[];
          if (isPent) {
            const pent = b.core.penthouse, T = 0.20;
            const px0 = pent.x0 + pentClr, px1 = pent.x1 - pentClr;
            const pz0 = pent.z0 + pentClr, pz1 = pent.z1 - pentClr;
            const bw0 = e.x - e.w / 2, bw1 = e.x + e.w / 2, bd0 = e.z - e.d / 2, bd1 = e.z + e.d / 2;
            const x0 = Math.max(px0, bw0 + 0.004), x1 = Math.min(px1, bw1 - 0.004);
            const z0 = Math.max(pz0, bd0 + 0.004), z1 = Math.min(pz1, bd1 - 0.004);
            segs = [];
            const roofDoor = (side: 'n' | 's' | 'w' | 'e', cU: number, lenU: number): WallSeg['door'] => {
              if (pent.doorSide !== side) return undefined;
              const u = side === 'n' || side === 's' ? pent.doorX : pent.doorZ;
              if (Math.abs(u - cU) > lenU * 0.5 - 0.35) return undefined;
              return { off: u - cU, w: 1.05, h: 2.15, kind: 'roof' };
            };
            // North & South outer walls of penthouse
            if (Math.abs(z0 - pz0) < 0.05) segs.push({ x: (x0 + x1) / 2, z: z0 + T / 2, ax: 0, len: x1 - x0, thick: T, door: roofDoor('n', (x0 + x1) / 2, x1 - x0) });
            if (Math.abs(z1 - pz1) < 0.05) segs.push({ x: (x0 + x1) / 2, z: z1 - T / 2, ax: 0, len: x1 - x0, thick: T, door: roofDoor('s', (x0 + x1) / 2, x1 - x0) });
            // West & East outer walls shortened clear of N/S corners
            const ez0 = Math.abs(z0 - pz0) < 0.05 ? z0 + T + 0.005 : z0;
            const ez1 = Math.abs(z1 - pz1) < 0.05 ? z1 - T - 0.005 : z1;
            if (ez1 - ez0 > 0.25) {
              if (Math.abs(x0 - px0) < 0.05) segs.push({ x: x0 + T / 2, z: (ez0 + ez1) / 2, ax: 1, len: ez1 - ez0, thick: T, door: roofDoor('w', (ez0 + ez1) / 2, ez1 - ez0) });
              if (Math.abs(x1 - px1) < 0.05) segs.push({ x: x1 - T / 2, z: (ez0 + ez1) / 2, ax: 1, len: ez1 - ez0, thick: T, door: roofDoor('e', (ez0 + ez1) / 2, ez1 - ez0) });
            }
          } else {
            segs = b.core.coreWalls.filter((cw) => cw.bay[0] === e.ix && cw.bay[1] === e.iz);
          }
          const cCol = concCol(e).clone();
          const capOn = !isPent && isExposedCut(e.lv) && (e.st & F.CONC);
          for (const sg of segs) {
            const alongX = sg.ax === 0;
            const half = sg.len * 0.5;
            const cuts: [number, number][] = sg.door ? [[sg.door.off - sg.door.w * 0.5, sg.door.off + sg.door.w * 0.5]] : [];
            const spans = clipSegment1D(-half, half, cuts, 0.06);
            if (rebarVis > 0.02) {
              for (const [a, z2] of spans) {
                const nb = Math.max(2, Math.floor((z2 - a) / 0.48));
                const show = Math.max(1, Math.ceil(nb * rebarVis));
                for (let i = 0; i < show; i++) {
                  const u = a + 0.08 + (i / Math.max(1, nb - 1)) * Math.max(0.05, z2 - a - 0.16);
                  put('bar', alongX ? sg.x + u : sg.x, y0 + h * 0.5, alongX ? sg.z : sg.z + u, 0.028, h, 0.028);
                }
                for (const ry of [0.35, h * 0.5, h - 0.25]) {
                  put('bar', alongX ? sg.x + (a + z2) * 0.5 : sg.x, y0 + ry, alongX ? sg.z : sg.z + (a + z2) * 0.5,
                    alongX ? (z2 - a - 0.08) * rebarVis : 0.026, 0.026, alongX ? 0.026 : (z2 - a - 0.08) * rebarVis);
                }
              }
            }
            if (formVis > 0.02) {
              const fh = (h - 0.04) * formVis;
              for (const [a, z2] of spans) {
                const sl = z2 - a - 0.012, sc = (a + z2) * 0.5;
                if (sl < 0.06) continue;
                for (const sd of [-1, 1]) {
                  const off = sd * (sg.thick * 0.5 + 0.026);
                  put('form', alongX ? sg.x + sc : sg.x + off, y0 + 0.02 + fh * 0.5, alongX ? sg.z + off : sg.z + sc,
                    alongX ? sl : 0.036, fh, alongX ? 0.036 : sl);
                }
              }
            }
            if (concH > 0.02) {
              for (const [a, z2] of spans) {
                const sl = z2 - a, sc = (a + z2) * 0.5;
                const cx = alongX ? sg.x + sc : sg.x, cz = alongX ? sg.z : sg.z + sc;
                put('conc', cx, y0 + concH * 0.5, cz, alongX ? sl : sg.thick, concH, alongX ? sg.thick : sl, 0, cCol);
                if (capOn) {
                  put('part', cx, y0 + concH + 0.012, cz, alongX ? sl - 0.008 : sg.thick - 0.008, 0.02, alongX ? sg.thick - 0.008 : sl - 0.008, 0, col.setHex(0x3b4048));
                }
              }
              if (sg.door && concH > sg.door.h + 0.04) {
                const lh = concH - sg.door.h - 0.004;
                const lx = alongX ? sg.x + sg.door.off : sg.x, lz = alongX ? sg.z : sg.z + sg.door.off;
                put('conc', lx, y0 + sg.door.h + 0.002 + lh * 0.5, lz, alongX ? sg.door.w - 0.004 : sg.thick, lh, alongX ? sg.thick : sg.door.w - 0.004, 0, cCol);
                if (capOn) {
                  put('part', lx, y0 + concH + 0.012, lz, alongX ? sg.door.w - 0.012 : sg.thick - 0.008, 0.02, alongX ? sg.thick - 0.008 : sg.door.w - 0.012, 0, col.setHex(0x3b4048));
                }
              }
              // Steel roof-access fire door on finished penthouse
              if (sg.door && sg.door.kind === 'roof' && (e.st & F.CONC)) {
                const dx = alongX ? sg.x + sg.door.off : sg.x, dz = alongX ? sg.z : sg.z + sg.door.off;
                put('duct', dx, y0 + sg.door.h * 0.5, dz, alongX ? sg.door.w - 0.04 : 0.06, sg.door.h - 0.04, alongX ? 0.06 : sg.door.w - 0.04, 0, col.setHex(0x6d757e));
              }
            }
          }
          break;
        }
        case 'stair': {
          if (!storeyInteriorVisible(e.lv)) break;
          const y0 = L(e.lv - 1), y1 = L(e.lv), H = y1 - y0;
          const st = b.core.stair;
          const formOn = !!(e.st & F.FORM) && !(e.st & F.STRIP);
          const formStage = !(e.st & F.FORM) && e.wk > 0;
          const stripping = formOn && !!(e.st & F.CURED) && e.wk > 0;
          const formVis = stripping ? 1 - e.wk : formOn ? 1 : formStage ? e.wk : 0;
          if (formVis > 0.04) {
            const alongZ = st.axis === 'z';
            const cx = (st.x0 + st.x1) * 0.5, cz = (st.z0 + st.z1) * 0.5;
            const sw = (st.x1 - st.x0) - 0.44, sd = (st.z1 - st.z0) - 0.44;
            put('deck', cx, y0 + H * 0.42, cz, (alongZ ? sw : sd * 0.65) * formVis, 0.04, alongZ ? sd * 0.65 : sw);
          }
          if ((e.st & F.REBAR || (e.st & F.FORM && e.wk > 0)) && !(e.st & F.CONC)) {
            const rFrac = e.st & F.REBAR ? 1 : e.wk;
            const alongZ = st.axis === 'z';
            const cx = (st.x0 + st.x1) * 0.5, cz = (st.z0 + st.z1) * 0.5;
            for (let i = 0; i < Math.ceil(6 * rFrac); i++) {
              const t = (i + 0.5) / 6;
              const u = ((alongZ ? st.z1 - st.z0 : st.x1 - st.x0) - 0.9) * (t - 0.5);
              put('bar', alongZ ? cx : cx + u, y0 + H * (0.18 + t * 0.64), alongZ ? cz + u : cz, alongZ ? (st.x1 - st.x0) - 0.5 : 0.03, 0.03, alongZ ? 0.03 : (st.z1 - st.z0) - 0.5);
            }
          }
          if ((e.st & F.CONC) || e.fill > 0.02) {
            const c = concCol(e).clone();
            const boxes = stairBoxes(st, y0, y1, (e.st & F.CONC) ? 1 : e.fill, this.formLod);
            for (const bx of boxes) put('conc', bx.x, bx.y, bx.z, bx.sx, bx.sy, bx.sz, 0, c);
            if ((e.st & F.CONC) && this.formLod <= 1) {
              // Central stairwell stainless safety handrail along the flight well gap
              const alongZ = st.axis === 'z';
              const cx = (st.x0 + st.x1) * 0.5, cz = (st.z0 + st.z1) * 0.5;
              const runL = Math.max(0.6, (alongZ ? st.z1 - st.z0 : st.x1 - st.x0) - st.landD * 2 - 0.2);
              put('duct', cx, y0 + H * 0.5 + 0.92, cz, alongZ ? 0.04 : runL * 0.7, 0.04, alongZ ? runL * 0.7 : 0.04, 0, col.setHex(0xb8c0c8));
            }
          }
          break;
        }
        case 'elev': {
          const el = b.core.elevators[e.ix];
          if (!el) break;
          const evReady = () => dep(D.elevReady, e.ix) === 1;
          const alongX = el.doorSide === 'n' || el.doorSide === 's';
          const tx = -el.dirZ, tz = el.dirX;
          if (e.ax === 0) {
            // Guide rails along full shaft + rooftop traction machine inside penthouse
            if (!(e.st & F.DONE) && e.wk <= 0.02) break;
            const frac = (e.st & F.DONE) ? 1 : e.wk;
            const minY = L(b.base) + 0.06;
            const maxY = isCut ? Math.min(L(b.top), L(cut) + b.storeyH(cut + 1) - 0.16) : L(b.top);
            const showRails = isCut ? maxY > minY + 0.3 : !dep(D.sealed, b.top);
            if (showRails) {
              const rH = (maxY - minY) * frac;
              const cx = (el.x0 + el.x1) * 0.5, cz = (el.z0 + el.z1) * 0.5;
              for (const sg of [-1, 1]) {
                const off = sg * (el.carW * 0.5 + 0.05);
                put('duct', cx + tx * off, minY + rH * 0.5, cz + tz * off, 0.055, rH, 0.055, 0, col.setHex(0x69727c));
              }
            }
            // Rooftop traction machine visible when roof/penthouse is open or sliced at top floor
            const pentOpen = cut === b.top || !dep(D.st, this.pentSlabAt.get(`${el.bay[0]}:${el.bay[1]}`) ?? -1, F.CONC);
            if (cut >= b.top && pentOpen && frac > 0.65) {
              const cx = (el.x0 + el.x1) * 0.5, cz = (el.z0 + el.z1) * 0.5;
              const ry = L(b.top) + 0.02;
              put('duct', cx, ry + 0.38, cz, 0.92, 0.72, 0.78, 0, col.setHex(0x475563));
              put('duct', cx - el.dirX * 0.55, ry + 0.85, cz - el.dirZ * 0.55, 0.35, 1.65, 0.55, 0, col.setHex(0x3a434d));
            }
          } else if (e.ax === 1) {
            // Stainless landing door surround + doors on storey e.lv
            if (!storeyInteriorVisible(e.lv)) break;
            if (!(e.st & F.DONE) && e.wk <= 0.02) break;
            const y0 = L(e.lv - 1);
            const dx = el.doorX + el.dirX * 0.032, dz = el.doorZ + el.dirZ * 0.032;
            const dh = 2.12, dw = el.doorW;
            // Side jambs + transom header
            for (const sg of [-1, 1]) {
              const off = sg * (dw * 0.5 + 0.045);
              put('duct', dx + tx * off, y0 + dh * 0.5, dz + tz * off, alongX ? 0.08 : 0.06, dh, alongX ? 0.06 : 0.08, 0, col.setHex(0x8c96a0));
            }
            put('duct', dx, y0 + dh + 0.06, dz, alongX ? dw + 0.18 : 0.06, 0.11, alongX ? 0.06 : dw + 0.18, 0, col.setHex(0x8c96a0));
            if (this.formLod <= 1) {
              const btnOff = dw * 0.5 + 0.18;
              put('duct', dx + tx * btnOff, y0 + 1.15, dz + tz * btnOff, alongX ? 0.09 : 0.03, 0.24, alongX ? 0.03 : 0.09, 0, col.setHex(0x363d45));
            }
            // Static closed doors (on exposed cutaway floor when live, updateElevators() animates them)
            const animHere = isExposedCut(e.lv) && evReady();
            if (!animHere) {
              const leafFrac = (e.st & F.DONE) ? 1 : e.wk;
              const leafH = 2.06 * leafFrac;
              const leafW = dw * 0.48;
              for (const sg of [-1, 1]) {
                const off = sg * (leafW * 0.5 + 0.008);
                put('duct', el.doorX + tx * off, y0 + 0.02 + leafH * 0.5, el.doorZ + tz * off,
                  alongX ? leafW : 0.05, leafH, alongX ? 0.05 : leafW, 0, col.setHex(0xa8b1ba));
              }
            }
          } else if (e.ax === 2) {
            // Elevator car assembly before commissioning (once ready, updateElevators() takes over)
            if (evReady()) break;
            if (!storeyInteriorVisible(b.base + 1)) break;
            if (!(e.st & F.DONE) && e.wk <= 0.02) break;
            const y0 = L(b.base);
            const cx = (el.x0 + el.x1) * 0.5, cz = (el.z0 + el.z1) * 0.5;
            const cw = alongX ? el.carW : el.carD, cd = alongX ? el.carD : el.carW;
            const ch = 2.15 * ((e.st & F.DONE) ? 1 : e.wk);
            put('duct', cx, y0 + 0.05, cz, cw, 0.09, cd, 0, col.setHex(0x454c54));
            if (ch > 0.12) {
              put('duct', cx - el.dirX * (el.carD * 0.5 - 0.03), y0 + 0.095 + ch * 0.5, cz - el.dirZ * (el.carD * 0.5 - 0.03),
                alongX ? cw : 0.06, ch, alongX ? 0.06 : cd, 0, col.setHex(0xcfd4da));
            }
          }
          break;
        }
        case 'extStair': {
          if (e.ax === 9 || (e.st & F.STRIP)) break;
          const done = !!(e.st & F.DONE);
          if (!done && e.wk <= 0.02) break;
          const strip = done && e.wk > 0;
          const frac = strip ? 1 - e.wk : done ? 1 : e.wk;
          if (frac <= 0.02) break;
          const a = b.def.access;
          const y0 = L(e.lv - 1), h = b.storeyH(e.lv);
          const alongX = !(a.side === 'e' || a.side === 'w');
          const ry = alongX ? Math.PI / 2 : 0;
          const emitLoc = (lx: number, ly: number, lz: number, sx: number, sy: number, sz: number, hex: number, rx = 0) => {
            const wx = alongX ? a.x + lz : a.x + lx;
            const wz = alongX ? a.z - lx : a.z + lz;
            put('duct', wx, y0 + ly, wz, sx, sy, sz, ry, col.setHex(hex), rx);
          };
          const postH = h * frac;
          for (const [px, pz] of [[-0.75, -1.5], [0.75, -1.5], [-0.75, 1.5], [0.75, 1.5]]) {
            emitLoc(px, postH * 0.5, pz, 0.065, postH, 0.065, PAL.scaffold);
          }
          const halfH = h * 0.5;
          const slopeLen = Math.hypot(halfH, 2.5);
          const ang = Math.atan2(halfH, 2.5);
          if (frac > 0.25) {
            emitLoc(-0.36, halfH * 0.5, 0, 0.68, 0.06, slopeLen, 0x9aa3ac, -ang);
          }
          if (frac > 0.45) {
            emitLoc(0, halfH, 0, 1.56, 0.055, 3.06, 0xadb4ba);
          }
          if (frac > 0.65) {
            emitLoc(0.36, halfH + halfH * 0.5, 0, 0.68, 0.06, slopeLen, 0x9aa3ac, ang);
          }
          if (frac > 0.85) {
            emitLoc(0, h - 0.02, 0, 1.56, 0.055, 3.06, 0xadb4ba);
            for (const sx of [-0.75, 0.75]) {
              emitLoc(sx, halfH + 0.92, 0, 0.036, 0.036, 2.94, PAL.scaffold);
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
          const [px, pz, ry, nx, nz] = e.ax === 0
            ? [e.x, e.z - o, Math.PI, 0, -1]
            : e.ax === 1 ? [e.x, e.z + o, 0, 0, 1]
            : e.ax === 2 ? [e.x - o, e.z, -Math.PI / 2, -1, 0]
            : [e.x + o, e.z, Math.PI / 2, 1, 0];
          const alongX = e.ax <= 1;
          const hoistPortal = eastHoist && e.ax === 3 && Math.abs(e.z - b.def.access.z) < e.w * 0.55;
          let spans: [number, number][] = alongX ? [[px, e.w]] : wallSpans(e, pz);
          // a tie's rods pass the panel: it is made with a slit at each anchor (D6), closed by a strip once the crane
          // has gone (patch work, rising from the floor as it is fitted)
          const g = ties.find((t) => t.lv === e.lv && t.ax === e.ax);
          const holes = g ? g.holes.filter((hl) => Math.abs(hl.u - (alongX ? e.x : e.z)) < e.w / 2 + hl.half) : [];
          if (holes.length) spans = cutSpans(spans, holes);
          for (const [u, width] of spans) {
            for (const nm of ['facWall', 'facGlass', 'facFrame']) {
              put(nm, alongX ? u : px, y0 + lift, alongX ? pz : u, width, h, 1, ry);
            }
            // 2F+ residential balconies (1F never sprouts ground-level balconies: docs/INTERIOR.md §4.4)
            if (b.def.facadeStyle === 'residential' && e.lv >= 2 && width >= 1.8) {
              const bw = width * 0.62;
              const bx = (alongX ? u : px) + nx * 0.30;
              const bz = (alongX ? pz : u) + nz * 0.30;
              put('facPatch', bx, y0 + lift + 0.08, bz, alongX ? bw : 0.36, 0.075, alongX ? 0.36 : bw);
              // Sleek balcony handrail along outer edge
              const rx = (alongX ? u : px) + nx * 0.46;
              const rz = (alongX ? pz : u) + nz * 0.46;
              put('duct', rx, y0 + lift + 0.98, rz, alongX ? bw : 0.04, 0.04, alongX ? 0.04 : bw, 0, col.setHex(0x4a4f56));
              put('intGlass', rx, y0 + lift + 0.54, rz, alongX ? bw - 0.04 : 0.025, 0.84, alongX ? 0.025 : bw - 0.04);
            }
          }
          // Progressive closing of Building A east hoist doorway during hoistPatch
          if (hoistPortal && !(e.st & F.PATCH) && (e.st & F.DONE) && e.wk > 0.01 && dep(D.st, this.hoistIdx, F.STRIP)) {
            const ph = h * e.wk - 0.004;
            put('facPatch', e.x + o - 0.02, y0 + 0.002 + ph / 2, b.def.access.z, 0.18, ph, 2.36);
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
          // 1F architectural main entrance canopy + double glass doors (for A, shown once east hoist portal is patched)
          const ent = b.core.entrance;
          if (e.lv === 1 && e.ax === ent.ax && e.ix === ent.bayIdx && (e.st & F.DONE) && (!hoistPortal || (e.st & F.PATCH))) {
            const dw = Math.min(2.3, e.w * 0.45);
            const faceOff = o + 0.125; // strictly outside outer face of facWall (o + 0.11) -> zero z-fighting
            const ex = alongX ? e.x : e.x + nx * faceOff;
            const ez = alongX ? e.z + nz * faceOff : e.z;
            // Double glass entrance doors + dark anodized frame
            put('duct', ex, y0 + 2.36, ez, alongX ? dw + 0.16 : 0.07, 0.10, alongX ? 0.07 : dw + 0.16, 0, col.setHex(0x3a4048));
            for (const sg of [-1, 1]) {
              put('duct', alongX ? ex + sg * (dw * 0.5 + 0.04) : ex, y0 + 1.18, alongX ? ez : ez + sg * (dw * 0.5 + 0.04),
                alongX ? 0.07 : 0.07, 2.32, alongX ? 0.07 : 0.07, 0, col.setHex(0x3a4048));
            }
            put('intGlass', ex + nx * 0.01, y0 + 1.16, ez + nz * 0.01, alongX ? dw - 0.04 : 0.03, 2.26, alongX ? 0.03 : dw - 0.04);
            // Architectural steel & glass rain canopy
            const canDepth = 1.25;
            const cx = (alongX ? e.x : e.x + nx * (faceOff + canDepth * 0.5));
            const cz = (alongX ? e.z + nz * (faceOff + canDepth * 0.5) : e.z);
            put('duct', cx, y0 + 2.74, cz, alongX ? dw + 0.9 : canDepth, 0.09, alongX ? canDepth : dw + 0.9, 0, col.setHex(0x464e57));
          }
          break;
        }
        case 'fit': {
          // Performance culling: never emit interior geometry for enclosed storeys hidden from the camera (docs/INTERIOR.md §8)
          if (!storeyInteriorVisible(e.lv)) break;
          // Keep interior fit-out out of an unclosed internal-climbing opening bay
          const isOpenBay = !!b.plugBay && e.ix === b.plugBay[0] && e.iz === b.plugBay[1]
            && !!(dep(D.holeOpen, e.lv) || dep(D.holeOpen, e.lv - 1));
          if (isOpenBay) break;
          const mepDone = !!(e.st & F.MEP);
          const finDone = !!(e.st & F.DONE);
          const mepWk = mepDone || finDone ? 1 : e.wk;
          const finWk = finDone ? 1 : mepDone ? e.wk : 0;
          const cutFloor = isExposedCut(e.lv);
          const emitInt = (p: IntBox) => {
            // Cutaway clarity: never draw ceiling-mounted pieces floating over the exposed floor
            if (cutFloor && p.m === 'ceiling') return;
            if (this.formLod > p.lod) return;
            const nm = p.b === 'matte' ? 'part' : p.b === 'metal' ? 'duct' : p.b === 'light' ? 'light' : 'intGlass';
            put(nm, p.x, p.y, p.z, p.sx, p.sy, p.sz, p.ry ?? 0, nm === 'intGlass' ? undefined : col.setHex(p.c));
          };
          if (mepDone || mepWk > 0.01) {
            const pieces = floorMepPieces(b, e.lv, e.ix, e.iz);
            const cnt = interiorVisibleCount(pieces, mepWk, mepDone);
            for (let i = 0; i < cnt; i++) emitInt(pieces[i]);
          }
          if (finDone || finWk > 0.01) {
            const pieces = floorFinishPieces(b, e.lv, e.ix, e.iz);
            const cnt = interiorVisibleCount(pieces, finWk, finDone);
            for (let i = 0; i < cnt; i++) emitInt(pieces[i]);
          }
          break;
        }
        case 'roof': {
          if (e.lv === -99) { if (!(e.st & F.DONE)) put('debris', e.x, dep(D.ground, ei), e.z, 1, 1, 1, hash2(e.id, 3) * 6); break; }
          if (!(e.st & F.DONE)) break;
          const top = L(b.top);
          if (e.ax === 9) {
            // Sit rooftop water tank & HVAC chillers cleanly on top of the RC penthouse roof (only when penthouse roof is visible)
            if (cut <= b.top) break;
            const pent = b.core.penthouse;
            const pw = (pent.x1 - pent.x0) - 2 * pentClr, pd = (pent.z1 - pent.z0) - 2 * pentClr;
            const sc = Math.min(0.85, Math.min(pw, pd) / 4.8);
            const rot = pd > pw * 1.3 ? Math.PI / 2 : 0;
            const ry = dep(D.pentRoofCast, 0) ? L(b.top + 1) + 0.005 : top + 0.005;
            put('rooftop', e.x, ry, e.z, sc, sc, sc, rot);
            break;
          }
          if (eastHoist && e.ax === 3 && !dep(D.st, this.portalTopIdx, F.PATCH)) {
            for (const [z, width] of hoistWallSpans(b.def.access.z, e.z, e.w)) put('parapet', e.x, top + .5, z, .25, 1, width);
            break;
          }
          const horiz = e.ax <= 1;
          put('parapet', e.x, top + 0.5, e.z, horiz ? e.w : 0.25, 1.0, horiz ? 0.25 : e.d);
          break;
        }
      }
    };
    const sSt = this.sSt, sWk = this.sWk, sFill = this.sFill, sBFill = this.sBFill, sPourT = this.sPourT;
    const heal0 = this.healAt, heal1 = heal0 + this.heal;
    this.healAt = heal1 >= E.length ? 0 : heal1;
    for (let i = 0; i < E.length; i++) {
      const e = E[i], runs = this.runs[i];
      if (!all && (i < heal0 || i >= heal1) && sSt[i] === e.st && sWk[i] === e.wk && sFill[i] === e.fill && sBFill[i] === e.bFill && sPourT[i] === e.pourT) {
        const d = this.deps[i];
        let same = true;
        for (let k = 0; k < d.length; k += 4) if (this.q(d[k], d[k + 1], d[k + 2]) !== d[k + 3]) { same = false; break; }
        if (same) {
          for (let k = 0; k < runs.length; k += 2) this.carry(bats[runs[k]], runs[k + 1]);
          continue;
        }
      }
      if (!all) for (let k = 0; k < runs.length; k += 2) bats[runs[k]].rd += runs[k + 1];
      sSt[i] = e.st; sWk[i] = e.wk; sFill[i] = e.fill; sBFill[i] = e.bFill; sPourT[i] = e.pourT;
      asked.length = 0; touched.length = 0;
      draw(e, i);
      this.deps[i] = asked.length ? asked.slice() : EMPTY;
      if (touched.length) {
        const r: number[] = [];
        for (const B of touched) { r.push(B.idx, B.ecnt); B.ecnt = 0; }
        this.runs[i] = r;
      } else this.runs[i] = EMPTY;
    }
    for (const B of bats) {
      const im = B.im;
      im.count = B.n; im.visible = B.n > 0;
      if (B.hi > B.lo) {
        markRange(im.instanceMatrix, B.lo * 16, (B.hi - B.lo) * 16);
        if (im.instanceColor) markRange(im.instanceColor, B.lo * 3, (B.hi - B.lo) * 3);
      }
    }
    this.updateStair(Math.min(cut, b.structureTop()));
  }

  /** Legacy fallback scaffold stair tower for old saves without `extStair` elements. */
  private updateStair(topLv: number) {
    const b = this.b;
    if (b.def.access.kind !== 'stair') return;
    if (b.elems.some((e) => e.t === 'extStair' && e.ax !== 9)) {
      if (this.stair.children.length) {
        while (this.stair.children.length) this.stair.remove(this.stair.children[0]);
        this.stairH = -1;
      }
      return;
    }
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
