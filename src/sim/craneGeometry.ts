// Tower crane geometry shared by the simulation and the renderer: mast sections and the slewing height, the jacking
// cage, its platforms, cylinder and introduction rails, the ladder inside the mast, tie collars / rods / anchor plates,
// internal-climbing frames, and the loose crane parts that are trucked in, stacked on the crane pad, hoisted and bolted
// on (docs/TOWER_CRANE.md §5, §6). Pure data and functions, no Three.js; nothing here is cached outside the world state.
import type { Building } from './building.ts';
import { bRect } from './layout.ts';

export type CraneType = 'free' | 'tied' | 'climb';
export const CRANE_TYPE_LABEL: Record<CraneType, string> = { free: '獨立式', tied: '外附著式', climb: '內爬式' };

/** Mast, height and tie rules (docs/TOWER_CRANE.md §6.1, D5 — all adjustable). */
export const TC = {
  /** Standard mast section height (m). */
  section: 2.8,
  /** Top of the foundation: the base section stands on it. */
  base: 1.2,
  /** Chord centre-line half width and the outer face of the chords (with their joint plates). */
  half: 1.02, chord: 1.10,
  jib: 55, counterJib: 16,
  /** Highest slewing height without a tie. */
  freeMax: 40,
  /** Longest mast above the top tie. */
  aboveTieMax: 30,
  /** The jib stays this far above the column tops of the storey under construction. */
  jibClear: 8,
  /** ... and this far above the top of the hoist mast. */
  hoistClear: 3,
  /** Sections added per jacking. */
  jackMin: 3, jackMax: 5,
  /** Roof structures (parapet / equipment) above the roof slab once it is cast (jibClear = 8 m already clears the 3.4 m penthouse by > 6 m). */
  roofExtra: 1.5,
  /** Highest hook block (hook origin) below the slewing support: the trolley and the block under the jib. */
  hookTop: 0.7,
  /** Working trolley radius (lifts), and the shortest one (assembly lifts beside the mast: collar halves). */
  trolleyMin: 4, trolleyAsm: 2.3,
  /** Foundation half size and height (the concrete block the mast stands on). */
  foot: 6.15 / 2, footH: 1.2,
  /** Concrete age (game minutes since the slab pour) before a tie may load the edge beam. */
  tieCure: 520,
} as const;

/** Slewing-support height (top of the mast) for a mast of `sections` standard sections. */
export const slewHeight = (sections: number, baseY: number = TC.base) => baseY + TC.section * sections;
/** Fewest sections whose slewing height reaches `y`. */
export const sectionsFor = (y: number, baseY: number = TC.base) => Math.max(1, Math.ceil((y - baseY) / TC.section - 1e-6));

/**
 * Jacking cage (頂升套架): a frame round the top of the mast, hung under the slewing support, with an upper and a lower
 * working platform on the mast-local +x and -z sides (the +z side — `jackDir` — stays open: a new section is rolled in
 * through it), a hydraulic cylinder on the -z side that pushes the cage and everything above it up the mast, and the
 * introduction rails on which a new section is rolled into the gap. Heights are below the slewing support (S, the
 * underside of the turntable); radii from the mast axis.
 *
 * Section under the rails: two side bogies of the introduction trolley run on the rails' bottom flanges and hang the
 * section from four lugs on its top; the crane's hoist rope comes down between the rails (|x| < railX - 0.05). The
 * jacking opens a gap of `raise` (a section plus 0.6 m) so the hung section passes under the rails and the bogies; once
 * it stands on the mast the top comes down onto it.
 */
export const CAGE = {
  /** Corner posts (centre-lines), and the top of the posts (top ring beams on the -z, +x, -x faces). */
  post: 1.30, postTop: 0.36,
  deckIn: 1.36, deckOut: 2.16,
  /** Where people stand on a platform. */
  stand: 1.76,
  /** Frame height below S. */
  height: 6.6,
  /** Platform floors below S: at section-local 0.82 m whenever the cage sits on a section (see LADDER). */
  upper: 1.98, lower: 4.78,
  rail: 1.1,
  /** Introduction rails: half spacing of their centre-lines, top and bottom below S, outer end along jackDir. */
  railX: 0.62, railTop: 0.12, railBot: 0.36, beamEnd: 5.2,
  /** Radius where the crane hands a new section to the introduction trolley; where the trolley parks. */
  introR: 4.0, park: 4.75,
  /** Cylinder stroke, and the full raise per section (a section plus 0.6 m). */
  stroke: 1.7, raise: 3.4,
  /** Cylinder: mast-local z of its axis, top below S (under the -z top ring beam), closed length. */
  cylZ: -1.2, cylTop: 0.55, cylLen: 2.2,
} as const;

/** Bottom of a section hung on the introduction trolley, below the slewing support (3 cm above the mast top). */
export const HUNG_BOTTOM = CAGE.raise - 0.03;
/** Bottom of a section where the crane hands it to (or takes it from) the introduction trolley, below S. */
export const HANDOVER_BOTTOM = 6.3;
/** Speeds (m/s): cylinder extending / retracting, rolling a section in or out, the introduction hoist, the section
 *  set down on the mast, the top lowered onto the new section. Tuned so one section takes ~35–42 game minutes
 *  (docs/TOWER_CRANE.md §5.6) while staying visibly smooth at 1x speed. */
export const JACK_V = { cyl: 0.22, retract: 0.42, roll: 0.42, hoist: 0.50, seat: 0.04, lower: 0.14 } as const;

/**
 * The ladder inside the mast (rails on the mast-local +z face). People climb it facing +z with their body `z` from the
 * axis; at a platform they step through the +x face (or the -z face) `step` metres off the mast axis line, with their
 * feet at section-local height `enter` (above the face diagonal, under the top chord). They get onto the foundation by
 * its own short ladder against its +z face (`footZ`, body clear of the face at TC.foot), stepping off on top at `topZ`;
 * on the ground they walk in from `approachZ` (outside the foundation's navigation blocker, whole 1 m cells) and wait
 * at `waitZ`.
 */
export const LADDER = { z: 0.4, enter: 0.82, step: 0.74, inZ: 1.87, topZ: 2.75, footZ: 3.4, approachZ: 4.7, waitZ: 5.0 } as const;
/** Climbing speed on the mast ladder (m/s). */
export const LADDER_V = 1.5;

/** Section-local feet height for a world height y on a mast based at `baseY`. */
export const sectionLocal = (y: number, baseY: number = TC.base) => {
  const s = (y - baseY) / TC.section;
  return (s - Math.floor(s)) * TC.section;
};
/** World height of the nearest step-through level (section-local `LADDER.enter`) at or below y. */
export const stepLevelBelow = (y: number, baseY: number = TC.base) =>
  baseY + TC.section * Math.floor((y - baseY - LADDER.enter) / TC.section + 1e-6) + LADDER.enter;

/** Mast-local (heading 0 = +z) offset rotated to heading `dir`. */
export function rot(dir: number, lx: number, lz: number): { x: number; z: number } {
  const c = Math.cos(dir), s = Math.sin(dir);
  // heading convention: yaw = atan2(dx, dz), matching Three.js rotation.y (local +z forward, +x left when facing +z)
  return { x: lx * c + lz * s, z: -lx * s + lz * c };
}
/** World offset to mast-local (inverse of rot). */
export function unrot(dir: number, dx: number, dz: number): { x: number; z: number } {
  const c = Math.cos(dir), s = Math.sin(dir);
  return { x: dx * c - dz * s, z: dx * s + dz * c };
}

// ------------------------------------------------------------------ ties
/** Tie collar (two halves clamped round the chords), rods and anchor plates. */
export const COLLAR = { half: 1.45, inner: 1.15, h: 0.4 } as const;
export const ROD_R = 0.07;
/** Anchor plate (預埋鋼板) on the edge beam's outer face: along, height, thickness. */
export const PLATE = { w: 0.5, h: 0.4, t: 0.03 } as const;

export interface P3 { x: number; y: number; z: number }
export interface TieGeom {
  /** Building, slab level the edge beam belongs to, face (element side 0..3), and the rod height. */
  b: string; lv: number; ax: number; y: number;
  /** Outward normal of the face, and the beam's outer face coordinate along it. */
  nx: number; nz: number; face: number;
  /** Anchor plates (centre on the beam face). */
  plates: P3[];
  /** Rods: collar end `a`, anchor end `b`. */
  rods: { a: P3; b: P3 }[];
  /** Holes left in the facade and the scaffold where the rods pass the wall line: centre along the wall, half width. */
  holes: { u: number; half: number }[];
}

/** The building face a tie from a crane at (cx, cz) reaches: the one whose outward side the crane stands on. */
export function tieFace(b: Building, cx: number, cz: number): number {
  const r = bRect(b.def);
  const d = [r.z0 - cz, cz - r.z1, r.x0 - cx, cx - r.x1];   // positive = crane outside that face
  let best = 0;
  for (let i = 1; i < 4; i++) if (d[i] > d[best]) best = i;
  return best;
}

/**
 * Tie geometry for a crane at (cx, cz) tied to the edge beam of slab level `lv` of building `b`: three rods from two
 * lugs on the collar's building side to two anchor plates on the beam (one rod to each plate, the third one diagonal),
 * at the beam's mid-depth. Plates sit 3.0 m and 2.8 m to either side of the crane along the face, between the columns
 * and clear of the scaffold standards (checked in tools/test/towercrane.test.ts).
 */
export function tieGeom(b: Building, lv: number, cx: number, cz: number): TieGeom {
  const ax = tieFace(b, cx, cz);
  const r = bRect(b.def);
  const nx = ax === 2 ? -1 : ax === 3 ? 1 : 0, nz = ax === 0 ? -1 : ax === 1 ? 1 : 0;
  const wall = ax === 0 ? r.z0 : ax === 1 ? r.z1 : ax === 2 ? r.x0 : r.x1;
  const face = wall + (nx + nz) * 0.15;              // the 0.3 m edge beam is centred on the grid line
  const y = b.levelY(lv) - 0.43;                     // beam mid-depth (beams are 0.5 deep, 0.18 under the slab top)
  const along = ax <= 1 ? cx : cz;                   // crane position along the face
  const s = nx + nz;                                 // +1 / -1: outward along the normal axis
  const P = (u: number, o: number, yy = y): P3 => ax <= 1 ? { x: u, y: yy, z: wall + s * o } : { x: wall + s * o, y: yy, z: u };
  const dist = (ax <= 1 ? cz - wall : cx - wall) * s;   // crane axis to the grid line
  const lugO = dist - COLLAR.half - 0.05;
  const u1 = along - 3.0, u2 = along + 2.8;
  const lug1 = P(along - 1.15, lugO), lug2 = P(along + 1.15, lugO);
  const plates = [P(u1, 0.15 + PLATE.t / 2 + 0.003), P(u2, 0.15 + PLATE.t / 2 + 0.003)];
  const endO = 0.15 + PLATE.t + 0.05;
  const rods = [
    { a: lug1, b: P(u1, endO) },
    { a: lug2, b: P(u2 + 0.1, endO) },
    { a: lug1, b: P(u2 - 0.12, endO) },
  ];
  return { b: b.id, lv, ax, y, nx, nz, face, plates, rods, holes: [{ u: u1, half: 0.26 }, { u: u2, half: 0.3 }] };
}

/** A tie's installed parts (TieRec.st bits) and all of them bolted. */
export const TIE = { collarA: 1, collarB: 2, rod0: 4, rod1: 8, rod2: 16, bolted: 32 } as const;
export const TIE_DONE = 63;
/** Erection state bits (TowerCrane.asm, P2): what of the crane stands. */
export const ASM = { base: 1, cage: 2, slew: 4, cjib: 8, ball1: 16, jib1: 32, jib2: 64, jib3: 128, ball: 256, hook: 512 } as const;
export const ASM_ALL = 1023;

/** Points along a rod (for the skyline / clearance checks). */
export function rodPoint(rod: { a: P3; b: P3 }, t: number): P3 {
  return { x: rod.a.x + (rod.b.x - rod.a.x) * t, y: rod.a.y + (rod.b.y - rod.a.y) * t, z: rod.a.z + (rod.b.z - rod.a.z) * t };
}

/** Shortest distance in plan from (x, z) to a rod. */
export function rodDistance(rod: { a: P3; b: P3 }, x: number, z: number): number {
  const dx = rod.b.x - rod.a.x, dz = rod.b.z - rod.a.z, L2 = dx * dx + dz * dz;
  const t = L2 > 0 ? Math.max(0, Math.min(1, ((x - rod.a.x) * dx + (z - rod.a.z) * dz) / L2)) : 0;
  return Math.hypot(rod.a.x + dx * t - x, rod.a.z + dz * t - z);
}

// ------------------------------------------------------------------ internal climbing (P3)
/**
 * Internal climbing: the mast stands in a slab opening of the host building, carried by a climbing frame and two
 * climbing beams on the slab of level `lv` (base frame), and held by a second frame two storeys up (collar frame). The
 * opening is `OPENING.half` either side of the mast axis; a guardrail stands `OPENING.rail` back from its edge
 * (1.30 + 0.44 = 1.74 m from the axis, 4 cm clear of the 3.4 m climbing beams' ends at ±1.70 m).
 */
export const OPENING = { half: 1.3, rail: 0.44, railH: 1.1 } as const;
/**
 * Climbing frame (爬升框) and climbing beams (爬升梁): the two I-beams span the opening along local X at ±`beamOff`
 * (z ∈ ±[1.17, 1.47], 7 cm clear of the mast chords at ±1.10), each resting 0.40 m on the solid slab at both ends;
 * the steel ring frame sits on top of the beams (`beamH` + 6 mm clearance) and wedges around the mast.
 */
export const CLIMB = {
  frame: 1.5, frameIn: 1.16, frameH: 0.35,
  beamLen: 3.4, beamH: 0.5, beamW: 0.3, beamOff: 1.32,
  /** Hydraulic jack stroke per step during internal climbing (4 strokes × 1.7 m = 6.8 m = 2 storeys). */
  stroke: 1.7,
  /** Storeys per climb; a climb needs the slab `ahead` storeys above the base frame poured and cured. */
  storeys: 2, ahead: 4,
  /** Mast sections of a climbing crane (fixed: 11 × 2.8 = 30.8 m). */
  sections: 11,
} as const;
/** Installed parts of one climbing support level (ClimbRec.st bits) and bolted state. */
export const CLIMB_BIT = { beamA: 1, beamB: 2, frame: 4, bolted: 8 } as const;
export const CLIMB_DONE = 15;

// ------------------------------------------------------------------ loose parts
/**
 * Crane parts that travel as cargo. Local frame: origin at the bottom centre, `len` along local z (along a truck bed),
 * `wid` across, `h` up; `t` is the weight in tonnes (起重量, D8).
 */
export type PartKind =
  | 'mast' | 'collar' | 'rod'
  | 'base' | 'cage' | 'slew' | 'cjib' | 'ballast' | 'jib' | 'hook'
  | 'climb' | 'cbeam' | 'rcBase' | 'rcBoom' | 'rcPiece' | 'hmast';
export interface PartDef { len: number; wid: number; h: number; t: number; label: string }
export const PART: Record<PartKind, PartDef> = {
  mast: { len: 2.04, wid: 2.04, h: 2.8, t: 1.6, label: '標準節' },
  collar: { len: 2.9, wid: 1.45, h: 0.4, t: 0.6, label: '附著框' },
  rod: { len: 4.4, wid: 0.18, h: 0.18, t: 0.35, label: '附著桿' },
  base: { len: 2.04, wid: 2.04, h: 2.8, t: 2.1, label: '基礎節' },
  cage: { len: 2.7, wid: 2.7, h: 6.6, t: 4.2, label: '頂升套架' },
  slew: { len: 2.64, wid: 2.53, h: 2.6, t: 6.5, label: '迴轉台與駕駛室' },
  cjib: { len: 6.0, wid: 2.14, h: 1.3, t: 3.4, label: '平衡臂' },
  ballast: { len: 1.87, wid: 0.62, h: 1.61, t: 3.5, label: '配重塊' },
  jib: { len: 6.0, wid: 1.9, h: 2.4, t: 1.9, label: '吊臂段' },
  hook: { len: 1.62, wid: 1.62, h: 1.4, t: 0.9, label: '小車與吊鉤' },
  climb: { len: 3.0, wid: 3.0, h: 0.35, t: 1.6, label: '爬升框' },
  cbeam: { len: 3.4, wid: 0.3, h: 0.5, t: 0.8, label: '爬升梁' },
  rcBase: { len: 2.2, wid: 1.6, h: 1.2, t: 1.2, label: '屋面吊底座' },
  rcBoom: { len: 6.0, wid: 0.4, h: 0.4, t: 0.5, label: '屋面吊吊桿' },
  rcPiece: { len: 1.2, wid: 0.5, h: 0.35, t: 0.05, label: '屋面吊零件' },
  hmast: { len: 1.5, wid: 0.65, h: 0.65, t: 0.15, label: '電梯標準節' },
};
export const PART_KINDS = Object.keys(PART) as PartKind[];
/** Load codes on crane hooks (the renderer's cargo code space): materials use 1..6, parts start here. */
export const PART_CODE0 = 64;
export const partCode = (k: PartKind) => PART_CODE0 + PART_KINDS.indexOf(k);
export const partOfCode = (code: number): PartKind | undefined => code >= PART_CODE0 ? PART_KINDS[code - PART_CODE0] : undefined;

/** Hook-eye height above the top of a part on a 4-leg sling (2-leg for slender parts). */
export const partSlingRise = (k: PartKind) => k === 'rod' || k === 'cbeam' || k === 'rcBoom' ? 1.3 : k === 'jib' || k === 'cjib' ? 2.6 : 1.6;
/** Hook origin above the bottom of a hanging part (the tower and mobile crane hook eyes sit ~0.3 m under the origin). */
export const partDrop = (k: PartKind) => PART[k].h + partSlingRise(k) + 0.3;

/**
 * Crane pad (塔吊材料區) beside the foundation: mast sections stand upright in a 2 x 3 grid at the near end, the loose
 * parts that lie flat (collars, rods, climbing gear) at the far end, their length along the pad. Pad-local x runs along
 * the pad (its 10.6 m side), z across it; parts rest on timber dunnage `PAD_DUNNAGE` high.
 */
export const CRANE_PAD = {
  w: 10.6, d: 7.6,
  upright: [[-4.0, -2.4], [-4.0, 0], [-4.0, 2.4], [-1.6, -2.4], [-1.6, 0], [-1.6, 2.4]] as [number, number][],
} as const;
export const PAD_DUNNAGE = 0.1;
/** Parts that stand upright on the pad and on truck beds. */
export const isUpright = (k: PartKind) => k === 'mast' || k === 'base' || k === 'hmast';
/**
 * Pad-local slot of the i-th part of a kind: centre (x, z), bottom height above the pad, and whether the part lies with
 * its length along the pad (yaw +90 deg from the pad's heading). Kinds that share an operation never share space.
 */
export function padSlot(k: PartKind, i: number): { x: number; z: number; y: number; along: boolean } {
  if (isUpright(k)) { const [x, z] = CRANE_PAD.upright[i % 6]; return { x, z, y: Math.floor(i / 6) * PART[k].h, along: false }; }
  if (k === 'cage') return { x: 1.8, z: 1.8, y: 0, along: false };
  if (k === 'slew') return { x: 1.8, z: -1.7, y: 0, along: false };
  if (k === 'cjib') return { x: -1.8, z: -2.4, y: 0, along: true };
  if (k === 'jib') return i < 2 ? { x: -1.8, z: 0.0, y: i * (PART.jib.h + 0.04), along: true } : { x: -1.8, z: 2.4, y: (i - 2) * (PART.jib.h + 0.04), along: true };
  if (k === 'ballast') return { x: 3.2 + (i % 2) * 1.1, z: -2.2 + Math.floor(i / 2) * 2.3, y: 0, along: false };
  if (k === 'hook') return { x: 3.6, z: 2.5, y: 0, along: false };
  if (k === 'collar') return { x: 2.0, z: -1.0 + (i >> 1) * 1.8, y: (i & 1) * (PART.collar.h + 0.04), along: true };
  if (k === 'rod') return { x: 2.7, z: -3.25 + (i % 3) * 0.42, y: Math.floor(i / 3) * 0.22, along: true };
  if (k === 'climb') return { x: 3.4, z: 1.9, y: i * (PART.climb.h + 0.04), along: true };
  if (k === 'cbeam') return { x: 3.4, z: -0.7 + (i % 4) * 0.42, y: Math.floor(i / 4) * 0.54, along: true };
  return { x: 3.4, z: 2.2, y: i * 0.5, along: true };
}

/** Flatbed slots for crane parts (truck-local: `a` along the bed from BED.z, `c` across, `y` above the bed). */
export function bedPartSlot(k: PartKind, i: number): { a: number; c: number; y: number } {
  if (isUpright(k)) return { a: 2.1 - i * 2.12, c: 0, y: 0 };
  if (k === 'ballast') return { a: 1.3 - i * 2.6, c: 0, y: 0 };
  if (k === 'jib') return { a: 0, c: 0, y: i * (PART.jib.h + 0.04) };
  if (k === 'collar') return { a: 1.6, c: 0, y: i * (PART.collar.h + 0.04) };
  if (k === 'rod') return { a: -0.2, c: i % 2 ? 0.95 : -0.95, y: Math.floor(i / 2) * 0.2 };
  if (k === 'climb') return { a: 1.4, c: 0, y: i * (PART.climb.h + 0.04) };
  if (k === 'cbeam') return { a: -1.9, c: -0.45 + (i % 4) * 0.3, y: Math.floor(i / 4) * 0.54 };
  if (k === 'rcPiece') return { a: 1.5 - i * 1.5, c: 0, y: 0 };
  return { a: 0, c: 0, y: 0 };
}
/** How many parts of a kind one flatbed carries. */
export const BED_CAP: Partial<Record<PartKind, number>> = { mast: 3, base: 3, hmast: 3, ballast: 2, jib: 2, collar: 2, rod: 3, climb: 2, cbeam: 4, rcPiece: 3 };

// ------------------------------------------------------------------ load capacity (D8)
/** Weight of one unit of each material on a crane hook (t). */
export const UNIT_T: Record<string, number> = { rebar: 1.2, formwork: 0.8, facade: 1.1, mep: 0.5, blocks: 1.0, scaffold: 0.6 };
/** Rated load (t) of the tower crane at radius r: the maximum up to r0, then falling with the radius to the tip load. */
export const TOWER_CHART = { max: 8, r0: 15, tip: 1.8 } as const;
export function towerRated(r: number): number {
  const c = TOWER_CHART;
  return r <= c.r0 ? c.max : Math.max(c.tip, (c.max * c.r0) / r);
}
/** Rated load (t) of the mobile crane at radius r (outriggers out, boom length to suit). */
export const MOBILE_CHART = { max: 25, r0: 3.5, min: 1.6 } as const;
export function mobileRated(r: number): number {
  const c = MOBILE_CHART;
  return r <= c.r0 ? c.max : Math.max(c.min, (c.max * c.r0) / r);
}
/**
 * Slack on every rated load: with the default nothing is ever refused for its weight (D8 — the limit is modelled but
 * kept wide open until the sandbox wants it); 1 applies the charts as they are.
 */
export const LOAD_SLACK = { factor: 100 };
/** Weight (t) of a lift: material units or a crane part. */
export function liftWeight(mat: string, units: number, part?: PartKind): number {
  if (part) return PART[part].t;
  return (UNIT_T[mat] ?? 1) * Math.max(1, units);
}
