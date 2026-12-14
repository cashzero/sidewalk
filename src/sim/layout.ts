// Static site layout: roads, buildings, stations/zones, storage pads and props.
// Rendering reads this too, but the simulation never depends on rendering.
import { TILE, MAP, LANE_OFFSET_SITE, LANE_OFFSET_CITY, LOT, type Material } from './config.ts';
const LOT_Z0 = LOT.z0;
import type { V2, Rect } from '../core/math.ts';

export const tileCx = (i: number) => MAP.x0 + TILE * i + TILE / 2;
export const tileCz = (j: number) => MAP.z0 + TILE * j + TILE / 2;
export const tileOf = (x: number, z: number): [number, number] => [Math.floor((x - MAP.x0) / TILE), Math.floor((z - MAP.z0) / TILE)];

export type RoadKind = 0 | 1 | 2 | 3; // none, city, site, gate
export interface RoadSeed { i: number; j: number; kind: RoadKind }

/** The city streets round the site (road tiles): columns i0 and i1, rows j0 and j1, each running out to the map edge. */
export const CITY_RING = { i0: 7, i1: 44, j0: 7, j1: 34 } as const;
/**
 * Once round the site on the streets outside it, from the gate's junction on the north street: the corners of the
 * city ring with the heading each is entered on (0 +x, 1 +z, 2 −x, 3 −z), driven clockwise (east, south, west, north)
 * so that every turn is a right turn (right-hand traffic) — out of the gate, round, and back in at the gate
 * (docs/TRAFFIC.md 場外繞行).
 */
export const ROUND_THE_BLOCK: [number, number, number][] = [
  [CITY_RING.i1, CITY_RING.j0, 0], [CITY_RING.i1, CITY_RING.j1, 1], [CITY_RING.i0, CITY_RING.j1, 2], [CITY_RING.i0, CITY_RING.j0, 3],
];

export function initialRoads(): RoadSeed[] {
  const out: RoadSeed[] = [];
  const add = (i: number, j: number, kind: RoadKind) => out.push({ i, j, kind });
  // City ring (single tile rows, rendered wide)
  const { i0, i1, j0, j1 } = CITY_RING;
  for (let i = 0; i < 52; i++) { add(i, j0, 1); add(i, j1, 1); }
  for (let j = 0; j < 42; j++) { if (j !== j0 && j !== j1) { add(i0, j, 1); add(i1, j, 1); } }
  // The one site gate (north), with its connector to the city road: every vehicle comes in and goes
  // out here, past the single guard house and through the wheel wash
  add(31, 8, 1); add(31, 9, 3);
  // Site roads
  for (let j = 10; j <= 16; j++) add(31, j, 2);            // R1
  for (let i = 11; i <= 38; i++) { if (i !== 31) add(i, 16, 2); } // R2 (31,16 already)
  for (let j = 17; j <= 30; j++) add(38, j, 2);            // R3
  for (let i = 11; i <= 37; i++) add(i, 30, 2);            // R4
  for (let j = 17; j <= 29; j++) add(11, j, 2);            // R5
  return out;
}
/** Road tiles of the retired east gate (gate, city connector, site spur), still in saves made before
 *  the site was given a single gate: `World.load` removes them when it finds that gate. */
export const RETIRED_EAST_GATE = { gate: [42, 23] as [number, number], tiles: [[43, 23], [42, 23], [41, 23], [40, 23], [39, 23]] as [number, number][] };
export const laneOffsetFor = (kind: RoadKind) => (kind === 1 ? LANE_OFFSET_CITY : kind === 3 ? 1.9 : LANE_OFFSET_SITE);

/** Map-edge tiles where off-site vehicles appear/disappear. */
export const EDGE_PORTS = [
  { id: 'NE', i: 51, j: 7 }, { id: 'NW', i: 0, j: 7 },
  { id: 'SE', i: 51, j: 34 }, { id: 'SW', i: 0, j: 34 },
  { id: 'EN', i: 44, j: 0 }, { id: 'ES', i: 44, j: 41 },
  { id: 'WN', i: 7, j: 0 }, { id: 'WS', i: 7, j: 41 },
];
/** The site has one gate (one guard house): vehicles in and out, with the pedestrian gate beside it. */
export const GATE_TILES = [{ i: 31, j: 9, inDir: [0, 1] as [number, number] }];
/** Half the clear width of the gate opening between its posts (m; posts 0.35 m square at ±4.6 m from its centre line:
 *  the opening drawn 9.6 m, two site lanes plus room for a long vehicle swinging in from the street; the hoarding in
 *  src/render/environment.ts). */
export const GATE_HALF = 4.4;
/** Half the width of the driveway from the street's kerb across the sidewalk to the gate (m: drawn 10 m wide). */
export const DRIVEWAY_HALF = 5;

// ---------------------------------------------------------------- Buildings
export interface BuildingDef {
  id: string; name: string;
  x0: number; z0: number; bayX: number[]; bayZ: number[];
  floors: number; basements: number; floorH: number; basementH: number;
  groundY: number; zones: number;
  access: { x: number; z: number; kind: 'hoist' | 'stair'; side: 'n' | 's' | 'e' | 'w' };
  pumpStation: string; mixerStation: string;
  // ground-plan position of the floor staging area: the middle of a bay clear of columns (or of two bays with no
  // column between them), so the crane's landing area there (src/sim/landing.ts) is one opening in the deck above
  staging: { x: number; z: number };
  startState: 'structure5' | 'foundation' | 'excavation' | 'siteprep';
  pit?: { x0: number; z0: number; x1: number; z1: number; depth: number; ramp?: { z0: number; z1: number; xTop: number; xBottom: number } };
  roof: 'flat';
  facadeStyle: 'residential' | 'podium' | 'office';
}

export const BUILDINGS: BuildingDef[] = [
  {
    id: 'A', name: 'A棟 住宅大樓', x0: -38, z0: -8, bayX: [6, 6, 6, 6], bayZ: [6, 6, 6],
    floors: 12, basements: 0, floorH: 3.4, basementH: 0, groundY: 0, zones: 2,
    access: { x: -12.18, z: 1.0, kind: 'hoist', side: 'e' },
    pumpStation: 'pumpA', mixerStation: 'mixA', staging: { x: -17, z: 7 },
    startState: 'structure5', roof: 'flat', facadeStyle: 'residential',
    pit: { x0: -39, z0: -9, x1: -13, z1: 11, depth: 0.6 },
  },
  {
    id: 'B', name: 'B棟 附屬建築', x0: -49, z0: 17, bayX: [6, 6, 6], bayZ: [6, 6],
    floors: 3, basements: 0, floorH: 3.6, basementH: 0, groundY: 0, zones: 1,
    access: { x: -28.9, z: 19.6, kind: 'stair', side: 'e' },
    pumpStation: 'pumpB', mixerStation: 'mixB', staging: { x: -34, z: 20 },
    startState: 'foundation', roof: 'flat', facadeStyle: 'office',
    pit: { x0: -50, z0: 16, x1: -30, z1: 30, depth: 0.6 },
  },
  {
    id: 'C', name: 'C棟 商場（含地下室）', x0: 19, z0: 5, bayX: [5, 5, 5, 5], bayZ: [4.5, 4.5, 4.5],
    floors: 4, basements: 1, floorH: 3.6, basementH: 4.0, groundY: 0, zones: 2,
    access: { x: 17.1, z: 6.4, kind: 'stair', side: 'w' },
    pumpStation: 'pumpC', mixerStation: 'mixC', staging: { x: 24, z: 7.25 },
    startState: 'excavation', roof: 'flat', facadeStyle: 'podium',
    pit: { x0: 16, z0: 3.5, x1: 42, z1: 24, depth: 4.6, ramp: { z0: 18.6, z1: 24, xTop: 42, xBottom: 26 } },
  },
  {
    id: 'D', name: 'D棟 社區會館', x0: -12, z0: 22, bayX: [5, 5, 5], bayZ: [5, 5],
    floors: 2, basements: 0, floorH: 3.6, basementH: 0, groundY: 0, zones: 1,
    access: { x: 5.0, z: 23.5, kind: 'stair', side: 'e' },
    pumpStation: 'pumpD', mixerStation: 'mixD', staging: { x: 0, z: 24.5 },
    startState: 'siteprep', roof: 'flat', facadeStyle: 'office',
    pit: { x0: -13, z0: 21, x1: 4, z1: 33, depth: 0.6 },
  },
];
export const bRect = (b: BuildingDef): Rect => ({
  x0: b.x0, z0: b.z0, x1: b.x0 + b.bayX.reduce((a, c) => a + c, 0), z1: b.z0 + b.bayZ.reduce((a, c) => a + c, 0),
});

export const TOWER_CRANE = { x: 2, z: 6, height: 58, jib: 55, counterJib: 16 };
export const PLOT_D_ROUGH = { x0: -15, z0: 19, x1: 6, z1: 35 };

// ---------------------------------------------------------------- Zones / stations
/** `hold`: index of the point where a vehicle waits (off the road and off the way out) until the
 *  zone's single-lane access is free. */
export interface Entry { fromTile: [number, number]; accessTile: [number, number]; pts: V2[]; revFrom?: number; hold?: number }
/** `clear`: index of the point from which a vehicle leaving through a single-lane way in no longer
 *  stands in the way of the next one coming in from the holding bay (default: the last point). */
export interface Exit { pts: V2[]; exitTile: [number, number]; exitFromTile: [number, number]; revUntil?: number; clear?: number }
export interface ZoneDef {
  id: string; label: string;
  pose: { x: number; z: number; yaw: number };    // anchor / final pose
  entries: Entry[]; exits: Exit[];
  inner?: Rect;                                    // free navigation area (A*)
  cap: number;
  /** Lock key of a single-lane access (pit ramp): taken at the entry's hold point, kept down the
   *  lane, and on the way out until the vehicle is back on the road clear of the lane mouth. */
  lane?: string;
  /** Lock key of the zone's holding bay (one vehicle, off the road and clear of the way out), for a bay of its own
   *  (mixer bays): a visiting vehicle takes it at the road end instead of the zone's place, takes the place at the
   *  entry's hold point, waiting there for the vehicle in the bay to leave, and hands the holding bay back once in. */
  holdLock?: string;
}

const yawFor = (dx: number, dz: number) => Math.atan2(dx, dz);

interface LayByOpts { pre?: number; post?: number; over?: number; hold?: 'ahead' | 'side'; holdAt?: number; holdOff?: number }
/** Turning radius the mixer holding bays' ways in and out are laid out at (the mixer's own is 7.5 m). */
const HOLD_R = 8;
/** Points every ~2 m along an arc round (cs, co) from angle a0 to a1 (radians; s = cs + r cos a, o = co + r sin a). */
const arcPts = (cs: number, co: number, r: number, a0: number, a1: number): [number, number][] => {
  const n = Math.max(2, Math.ceil(Math.abs(a1 - a0) * r / 2));
  return Array.from({ length: n }, (_, k) => { const a = a0 + (a1 - a0) * (k + 1) / n; return [cs + r * Math.cos(a), co + r * Math.sin(a)]; });
};
/**
 * Lay-by alongside a straight road. `dir` is the travel direction (and final heading)
 * along `axis`; `bayOff` is the lateral offset of the bay from the road centre,
 * positive = right of travel. With `over` the vehicle passes the bay, then reverses in
 * (used by mixer trucks docking tail-to-tail with a pump). With `hold` (instead of `over`) the way in leads past the
 * bay to a holding bay for the next vehicle (ZoneDef.holdLock), where every vehicle stops and from which it reverses
 * into the bay: 'ahead' `holdAt` (16) m on, on the bay's line or `holdOff` m further off the road, so it reverses straight in; 'side' nose in on open ground to the
 * bay's side of the road (off it by a turn's radius), reached by a left turn off the road, so it reverses round a
 * quarter turn into the bay. Either stands clear of the way out, so the one in the bay drives off past it.
 */
function layBy(id: string, label: string, axis: 'x' | 'z', roadLine: number, along: number, dir: 1 | -1, bayOff: number, o: LayByOpts = {}): ZoneDef {
  const pre = o.pre ?? 14, post = o.post ?? 14;
  const dx = axis === 'x' ? dir : 0, dz = axis === 'z' ? dir : 0;
  const rx = -dz, rz = dx;
  const L = LANE_OFFSET_SITE;
  const P = (s: number, off: number): V2 => axis === 'x'
    ? { x: along + s * dir, z: roadLine + rz * off }
    : { x: roadLine + rx * off, z: along + s * dir };
  const pose = P(0, bayOff);
  const a = P(-pre, L);
  let pts: V2[]; let revFrom: number | undefined; let hold: number | undefined;
  const Q = ([s, off]: [number, number]) => P(s, off);
  if (o.hold === 'ahead') {
    // past the bay on the lane, an S-bend (two arcs) across to the holding bay's line, 3 m straight on to it (to stand
    // square to it, not with its tail still swung out)
    const sh = o.holdAt ?? 16, s2 = sh - 3, oh = bayOff + Math.sign(bayOff) * (o.holdOff ?? 0), d = oh - L, sg = Math.sign(d);
    const th = Math.acos(1 - Math.abs(d) / 2 / HOLD_R), half = HOLD_R * Math.sin(th), s1 = s2 - 2 * half;
    const c1o = L + sg * HOLD_R, c2o = oh - sg * HOLD_R;
    const bend = [
      ...arcPts(s1, c1o, HOLD_R, -sg * Math.PI / 2, -sg * Math.PI / 2 + sg * th),
      ...arcPts(s2, c2o, HOLD_R, sg * (Math.PI / 2 + th), sg * Math.PI / 2),
    ];
    pts = [a, P((s1 - pre) * 0.5, L), P(s1, L), ...bend.map(Q), P(sh, oh)];
    hold = revFrom = pts.length - 1;
    pts.push(P(sh * 0.5, (oh + bayOff) * 0.5), pose);
  } else if (o.hold === 'side') {
    // past the bay, a left turn off the lane onto the open ground beside it, nose in to the holding bay; from there
    // back round a quarter turn onto the bay's line and on into the bay
    const se = 2, sh = se + HOLD_R, oh = bayOff - HOLD_R;
    pts = [a, P((se - pre) * 0.5, L), P(se, L), ...arcPts(se, L - HOLD_R, HOLD_R, Math.PI / 2, 0).map(Q), P(sh, oh)];
    hold = revFrom = pts.length - 1;
    pts.push(...arcPts(se, oh, HOLD_R, 0, Math.PI / 2).map(Q), pose);
  } else if (o.over) {
    const m = P(o.over, L);
    pts = [a, P((o.over - pre) * 0.5, L), m, P(o.over * 0.55, (L + bayOff) * 0.5), P(2.2, bayOff), pose];
    revFrom = 2;
  } else {
    pts = [a, P(-pre * 0.45, L * 0.35 + bayOff * 0.65), P(-2.5, bayOff), pose];
  }
  const e3 = P(post, L);
  const exitPts = [pose, P(3.5, bayOff), P(post * 0.55, bayOff * 0.6 + L * 0.4), e3];
  const tA = tileOf(a.x, a.z), tE = tileOf(e3.x, e3.z);
  const from: [number, number] = axis === 'x' ? [tA[0] - dir, tA[1]] : [tA[0], tA[1] - dir];
  const eFrom: [number, number] = axis === 'x' ? [tE[0] - dir, tE[1]] : [tE[0], tE[1] - dir];
  return {
    id, label, pose: { x: pose.x, z: pose.z, yaw: yawFor(dx, dz) }, cap: 1,
    entries: [{ fromTile: from, accessTile: tA, pts, revFrom, hold }],
    exits: [{ pts: exitPts, exitTile: tE, exitFromTile: eFrom }],
    ...(o.hold ? { holdLock: 'hold:' + id } : {}),
  };
}

interface Link { from: [number, number]; access: [number, number]; pts: V2[]; hold?: number }
interface XLink { pts: V2[]; exitTile: [number, number]; exitFrom: [number, number]; clear?: number }
/** An area reached from road tiles, with free (A*) navigation inside `inner`. */
function areaZone(id: string, label: string, inner: Rect, pose: { x: number; z: number; yaw: number }, links: Link[], xlinks: XLink[], cap = 8, lane?: string): ZoneDef {
  return {
    id, label, pose, inner, cap, lane,
    entries: links.map((l) => ({ fromTile: l.from, accessTile: l.access, pts: l.pts, hold: l.hold })),
    exits: xlinks.map((l) => ({ pts: l.pts, exitTile: l.exitTile, exitFromTile: l.exitFrom, clear: l.clear })),
  };
}

const L = LANE_OFFSET_SITE;
const v = (x: number, z: number): V2 => ({ x, z });
/** Pit C way in from its holding bay (first point: where the truck waits, nose north) down the ramp. */
/** Shallow pits A and D: from the holding bay (first point) into the pit. */
const PIT_A_IN = [v(-49.5, 6.6), v(-46.5, 6.0), v(-44.0, 4.2), v(-42.2, 2.6), v(-41, 2)];
const PLOT_D_IN = [v(12.6, 30.0), v(12.4, 27.8), v(10.8, 26.4), v(7.5, 26.3), v(5.0, 26.8), v(3, 27)];
const PIT_C_HOLD = v(44.0, 14.6);
const PIT_C_IN = [PIT_C_HOLD, v(44.0, 16.8), v(43.6, 19.0), v(42.6, 20.7), v(40.5, 21.2), v(36, 21.2), v(25.5, 21.2)];
export const ZONES: ZoneDef[] = [
  layBy('unload', '卸貨區', 'z', 22, -30, 1, 4.6, { pre: 10, post: 10 }),
  layBy('unload2', '卸貨區 2', 'x', -18, 4, -1, 4.6),
  layBy('mcYard', '吊車站（材料場）', 'z', 22, -29, 1, -4.8, { pre: 10, post: 10 }),
  layBy('mcCrane', '吊車站（塔吊旁）', 'x', -18, 2, 1, 6.2, { pre: 12, post: 12 }),
  layBy('pumpA', '泵浦站 A', 'x', -18, -22, 1, 5.2),
  // (its holding bay 1 m further off R2 than the bay: clear of the tail of a mixer turning round on R2 beside it on its
  // way out; pumpA/mixA sit at -22/-32.1 so the holding bay at -49.1 stays clear of R5 southbound turning into R2)
  layBy('mixA', '混凝土車位 A', 'x', -18, -32.1, -1, -5.2, { hold: 'ahead', holdAt: 17, holdOff: 1 }),
  layBy('pumpB', '泵浦站 B', 'x', 38, -42, -1, 4.4),
  layBy('mixB', '混凝土車位 B', 'x', 38, -31.9, 1, -4.4, { hold: 'side' }),
  layBy('pumpC', '泵浦站 C', 'z', 50, 14, 1, 5.0),
  layBy('mixC', '混凝土車位 C', 'z', 50, 3.9, -1, -5.0, { hold: 'side' }),
  layBy('pumpD', '泵浦站 D', 'x', 38, 8, -1, 4.6),
  layBy('mixD', '混凝土車位 D', 'x', 38, 18.1, 1, -4.6, { hold: 'ahead', holdAt: 18 }),
  // (5 m off the road centre: at 4.6 m an excavator travelling along the road could not pass it;
  // the approach starts on the road — a 14 m one began off it, so no route led to the stand)
  // (backed in from past it, `over`: a mobile crane — 9 m turning radius — needs three straight tiles south of the
  // R4/R5 corner (11,30) for juncTurn to clear its 9 m radius before mcB's entry starts on tile (11,26); it cannot
  // stand further south, its 12 m body clear of laydownB's area. docs/SCENE.md 6.4)
  layBy('mcB', '吊車站 B', 'z', -58, 23, -1, 5.0, { pre: 0, over: 13 }),
  // three non-overlapping parking bays around R2/R3, each with >= 11 m approach/exit (longer than
  // truck turnR) and 5.4 m lateral offset so parked bodies sit well clear of the road tiles and off R4
  layBy('park1', '停車位 1', 'z', 50, -5, -1, 5.4, { pre: 12, post: 11 }),
  layBy('park2', '停車位 2', 'x', -18, 36, 1, 5.4, { pre: 12, post: 11 }),
  layBy('park3', '停車位 3', 'x', -18, 35, -1, 5.4, { pre: 12, post: 11 }),
  // pit C has a one-lane ramp. Every way in passes the holding bay on the strip between the x=50
  // road and the ramp mouth (off the road and beside the way out), where a truck waits until the
  // ramp is clear; the way out keeps the ramp until the truck is back on the road past the bay.
  areaZone('pitC', '基坑 C', { x0: 16.5, z0: 4, x1: 41.5, z1: 23.6 }, { x: 25.5, z: 21.2, yaw: -Math.PI / 2 }, [
    { from: [38, 22], access: [38, 23], pts: [v(50 - L, 8.4), v(47.0, 9.6), v(44.9, 11.0), v(44.0, 12.6), ...PIT_C_IN], hold: 4 },
    { from: [38, 24], access: [38, 23], pts: [v(50 + L, 11.4), v(50.0, 9.3), v(47.9, 8.7), v(46.0, 9.3), v(44.5, 10.9), v(44.0, 12.6), ...PIT_C_IN], hold: 6 },
  ], [
    { pts: [v(25.5, 21.2), v(36, 21.2), v(42, 21.2), v(46.6, 20.9), v(50 + L, 18.4), v(50 + L, 15.2)], exitTile: [38, 24], exitFrom: [38, 25] },
    { pts: [v(25.5, 21.2), v(36, 21.2), v(42, 21.2), v(46.6, 21.6), v(50 - L, 24.4), v(50 - L, 27.6)], exitTile: [38, 27], exitFrom: [38, 26] },
  ], 1, 'ramp:C'),
  areaZone('stockpile', '土方堆置區', { x0: 53, z0: 15, x1: 63, z1: 43 }, { x: 56, z: 19, yaw: Math.PI / 2 }, [
    { from: [38, 23], access: [38, 24], pts: [v(50 - L, 12.5), v(51.5, 15.5), v(54, 18.6), v(56, 19)] },
    { from: [38, 25], access: [38, 24], pts: [v(50 + L, 17), v(53.5, 18.4), v(56, 19)] },
  ], [
    { pts: [v(56, 19), v(53, 17.5), v(50 + L, 13.5), v(50 + L, 11.5)], exitTile: [38, 23], exitFrom: [38, 24] },
    { pts: [v(56, 19), v(52, 19.8), v(50 - L, 21.5), v(50 - L, 22.5)], exitTile: [38, 26], exitFrom: [38, 25] },
  ], 5),
  // plot D (shallow pit D): in from R4 to the holding bay on the open ground east of the plot (nose
  // south; the pump/mixer bays D there are only used once the pit is dug), then into the pit from its
  // east side; out north-west onto R4 westbound, away from the bay (the strip between the pit and R4
  // is too narrow to wait on, and the ground west of the plot is still being rolled meanwhile)
  areaZone('plotD', '整地區 D', { x0: -14, z0: 18, x1: 6, z1: 34.5 }, { x: 3, z: 27, yaw: -Math.PI / 2 }, [
    { from: [30, 30], access: [29, 30], pts: [v(15.5, 38 - L), v(14.2, 35.0), v(13.0, 32.8), ...PLOT_D_IN], hold: 3 },
    { from: [28, 30], access: [29, 30], pts: [v(12.5, 38 + L), v(14.2, 38.2), v(14.4, 35.4), v(13.2, 32.8), ...PLOT_D_IN], hold: 4 },
  ], [
    { pts: [v(3, 27), v(2.0, 30.0), v(0.6, 33.2), v(-1.8, 35.4), v(-4.5, 38 - L)], exitTile: [24, 30], exitFrom: [25, 30], clear: 3 },
  ], 3, 'lane:D'),
  areaZone('yard', '材料場', { x0: -7, z0: -41, x1: 16, z1: -21 }, { x: 13.5, z: -23, yaw: -Math.PI / 2 }, [
    { from: [31, 14], access: [31, 15], pts: [v(22 - L, -24), v(18.5, -23), v(13.5, -23)] },
    { from: [31, 16], access: [31, 15], pts: [v(22 + L, -21.5), v(20, -22.8), v(13.5, -23)] },
  ], [
    { pts: [v(13.5, -23), v(18.5, -22.5), v(22 - L, -19.5), v(22 - L, -17.5)], exitTile: [31, 16], exitFrom: [31, 15] },
    { pts: [v(13.5, -23), v(19.5, -23.5), v(22 + L, -25.5)], exitTile: [31, 14], exitFrom: [31, 15] },
  ], 3),
  // shallow pit A: reached from the x=-58 site road across the open ground west of the pit. Like
  // every pit, one truck per excavator goes in; the next waits in the holding bay on that ground
  // (nose east, north of the way out) until the loading slot and the entrance are free
  areaZone('pitA', '基坑 A', { x0: -52, z0: -9.5, x1: -13.5, z1: 10.5 }, { x: -41, z: 2, yaw: Math.PI / 2 }, [
    { from: [11, 20], access: [11, 21], pts: [v(-58 - L, 1.0), v(-58.2, 4.4), v(-55.6, 6.2), v(-52.0, 6.6), ...PIT_A_IN], hold: 4 },
    { from: [11, 23], access: [11, 22], pts: [v(-58 + L, 7.6), v(-55.0, 6.7), v(-52.0, 6.6), ...PIT_A_IN], hold: 3 },
  ], [
    { pts: [v(-41, 2), v(-47, 2), v(-53.5, 1.6), v(-56.5, 0.5), v(-56.5, -1.2)], exitTile: [11, 20], exitFrom: [11, 21], clear: 2 },
    { pts: [v(-41, 2), v(-47, 2), v(-53.5, 2.2), v(-57, 3.6), v(-59.5, 5.4)], exitTile: [11, 22], exitFrom: [11, 21], clear: 2 },
  ], 1, 'lane:A'),
  // shallow pit B: one way in, from R4 westbound into the holding bay on the open strip north of
  // the pit (nose west, east of the pit's north-west corner), then into that corner; the way out runs
  // west along the strip, round the north end of the mobile-crane stand B, to the x=-58 road (the
  // old way in, between laydown B and the crane's tail, was narrower than a truck)
  areaZone('pitB', '基坑 B', { x0: -49.5, z0: 16.5, x1: -30.5, z1: 29.5 }, { x: -44, z: 28.4, yaw: Math.PI }, [
    { from: [19, 30], access: [18, 30], pts: [v(-29.5, 38 - L), v(-31.5, 35.0), v(-33.5, 33.4), v(-35.5, 32.9), v(-39.5, 32.8), v(-42.2, 32.3), v(-44.0, 30.6), v(-44, 28.4)], hold: 3 },
  ], [
    { pts: [v(-44, 28.4), v(-44.5, 30.5), v(-46, 32.4), v(-50, 33.0), v(-55, 34.4), v(-58 - L, 37)], exitTile: [11, 30], exitFrom: [11, 29], clear: 4 },
    { pts: [v(-44, 28.4), v(-44.5, 30.5), v(-46, 32.4), v(-50, 33.0), v(-54.6, 33.4), v(-58 + L, 31.0)], exitTile: [11, 28], exitFrom: [11, 29], clear: 4 },
  ], 1, 'lane:B'),
];
export const zoneById = new Map(ZONES.map((z) => [z.id, z] as const));

// ---------------------------------------------------------------- Storage
export interface PadDef { id: string; material: Material; x: number; z: number; yaw: number; cap: number; kind: 'yard' | 'laydown' }
export function initialPads(): PadDef[] {
  const pads: PadDef[] = [];
  let n = 0;
  const add = (material: Material, x: number, z: number, cap: number, yaw = 0, kind: 'yard' | 'laydown' = 'yard') =>
    pads.push({ id: `pad${n++}`, material, x, z, yaw, cap, kind });
  for (const x of [-2.4, 4.6, 11.6]) add('rebar', x, -38.8, 6);
  // two rows facing a shared 4.6 m forklift aisle (formwork worked from the north, the rest from the south);
  // room is left for forklifts working beside trucks in both delivery bays (east of x 12, north of z -27.6)
  for (const x of [-4.4, -1.3, 1.8, 4.9, 8.0, 11.1]) add('formwork', x, -35.9, 5);
  // (each pad stands 0.4 m or more off the next: the blocks pad used to butt onto the first facade pad, x -5.4)
  add('blocks', -7.0, -28.8, 8);
  for (const x of [-3.8, -0.2, 3.4]) add('facade', x, -28.8, 4);
  for (const x of [6.8, 9.6]) add('mep', x, -28.8, 6);
  // a second blocks pad, west of the first (2026-12-10): one held a single truckload, and the blocks ran out on the
  // floors while the next was on its way (docs/TRAFFIC.md T31); every material's yard now holds two loads or more.
  // Last in the list, so the pads above keep the ids saves know them by (World.load adds it to older saves); pad17,
  // as saves from before 2026-12-07 have pad15 and pad16 for the two pads of laydown B (since taken out)
  n = 17;
  add('blocks', -9.8, -28.8, 8);
  return pads;
}
export const PAD_SIZE: Record<Material, [number, number]> = {
  rebar: [6.4, 2.2], formwork: [2.6, 2.6], facade: [3.2, 2.2], mep: [2.4, 2.4], blocks: [2.4, 2.4],
};
export const YARD_RECT: Rect = { x0: -6, z0: -40, x1: 15, z1: -24.5 };
/**
 * Where forklifts with nothing to do park (Forklift.park), in order of choice: the open ground between the rebar shed
 * and the stacks, against the shed, so that the way round to the rebar stacks stays open beside them; more of them,
 * south of the shed. Never in the aisle between the stacks: the riggers stand there at the loads, and one left across
 * it, where it backed out of a stack, closed it — no rigger got to the stacks beyond, and the tower crane waited for
 * good (docs/TRAFFIC.md T44).
 */
export const FORK_PARK: readonly (V2 & { yaw: number })[] = [
  { x: -10.6, z: -36.8, yaw: 0 }, { x: -10.6, z: -41.2, yaw: 0 },
  { x: -22.5, z: -27, yaw: Math.PI / 2 }, { x: -22.5, z: -24.4, yaw: Math.PI / 2 },
];

// ---------------------------------------------------------------- Static obstacles & props
export interface PropDef { type: string; x: number; z: number; yaw: number; w?: number; d?: number; h?: number; v?: number }
/** Wheel wash inside the site gate (the north one, the only one); (outX, outZ) points out through the gate. */
export const WHEEL_WASH = { x: 22, z: -40.5, hw: 4.5, hd: 3, outX: 0, outZ: -1 };
export const onWheelWash = (x: number, z: number) => Math.abs(x - WHEEL_WASH.x) < WHEEL_WASH.hw && Math.abs(z - WHEEL_WASH.z) < WHEEL_WASH.hd;
/**
 * A vehicle on the wheel wash travelling out of the site (heading `yaw`, `dir` +1 forward / -1 reversing): only
 * leaving vehicles get their wheels washed (so they do not track mud onto the street); arrivals drive straight over.
 */
export const washingOut = (x: number, z: number, yaw: number, dir: number) =>
  onWheelWash(x, z) && (Math.sin(yaw) * WHEEL_WASH.outX + Math.cos(yaw) * WHEEL_WASH.outZ) * dir > 0.3;
export const PROPS: PropDef[] = [];
const P = (type: string, x: number, z: number, yaw = 0, w?: number, d?: number, h?: number, v?: number) => PROPS.push({ type, x, z, yaw, w, d, h, v });
// Site office: stacked containers (NE corner)
for (let k = 0; k < 4; k++) { P('container', 43 + k * 4.8, -40, 0, 2.44, 6.06, 2.6, 0); P('container', 43 + k * 4.8, -40, 0, 2.44, 6.06, 2.6, 1); }
P('container', 43, -33.5, Math.PI / 2, 2.44, 6.06, 2.6, 0); P('container', 50, -33.5, Math.PI / 2, 2.44, 6.06, 2.6, 0);
P('officeStair', 61.3, -38.5, 0);
P('toilet', 57, -33, 0); P('toilet', 58.3, -33, 0); P('toilet', 59.6, -33, 0);
P('waterTank', 62, -33.5, 0);
P('generator', 33, -40.5, 0);
// Rebar workshop
P('rebarShed', -21, -34, 0, 16, 10, 5.5);
// Pipe stacks / misc materials
// (stacks squared to the site and in line, each clear of the next: the two cable reels used to stand inside each other)
P('pipeStack', -40, -38, 0); P('pipeStack', -45, -38, 0); P('pipeStack', -50, -38, 0);
// (props stand off the roads and clear of every vehicle's way, tools/test/props.test.ts: the second skip used to stand
// in R4's eastbound lane, where every mixer bound for pump B drove through it; the open ground north of R2 west of the
// rebar shed is where mixers turn round)
P('pallets', -55, -38, 0); P('pallets', -58, -34, 0); P('skip', -60, -40, Math.PI / 2); P('skip', -33.5, -31, 0);   // beside the rebar shed (offcuts)
P('sandPile', -40, -31, 0); P('cableReel', -46, -31, 0); P('cableReel', -48.2, -31, 0);
P('formStack', -56, -29, 0); P('formStack', -56, -25, 0);
// light towers face the middle of the site; each stands clear of the roads' corner sweeps, of where trucks turn round
// and of the ways in and out of the bays and work areas (at (-62, -12) mixers turning off R2 onto R5 clipped one, at
// (-8, -21.5) R2's westbound lane and unload bay 2's way out, at (10, 27.5) plot D's ripping and its way in, at
// (-62, 41) vehicles turning from R5 onto R4)
for (const [x, z] of [[-62.5, -27], [62.5, 6], [-17, -26], [11, 17], [24, -5]]) P('lightTower', x, z, Math.atan2(-x, -z));
P('guardHouse', 28.9, -42, 0); // the one guard house, at the one gate
P('wheelWash', WHEEL_WASH.x, WHEEL_WASH.z, 0);
// (the west barrier stops short of the wheel wash's spray rail, the sign board stands clear east of the east barrier:
// they used to stand inside each other)
P('jersey', 33.8, -44 + 0.6, 0); P('jersey', 13.8, -44 + 0.6, 0);
// Cones only mark parking bays 1–3: a row along each bay's far side (away from the road), clear of
// the approach and exit sweeps and of a pump's tail swing pulling out. Derived from the bay
// definitions, so the markers follow the bays. (Loose rows at the road edge used to stand where
// trucks pass: one at the pit C ramp mouth, one where bay 3's exit now runs.)
export const BAY_MARK_OFF = 3.2;
for (const id of ['park1', 'park2', 'park3']) {
  const z = ZONES.find((q) => q.id === id)!, p = z.pose, a = z.entries[0].pts[0];
  const rx = -Math.cos(p.yaw), rz = Math.sin(p.yaw);   // across the road, at right angles to the bay
  const side = Math.sign((p.x - a.x) * rx + (p.z - a.z) * rz) || 1;   // the bay's side of the road
  P('cones', p.x + rx * side * BAY_MARK_OFF, p.z + rz * side * BAY_MARK_OFF, p.yaw - Math.PI / 2);
}
P('signBoard', 38.7, -43.3, 0);
P('canteen', 60.5, -27, Math.PI / 2, 2.44, 9.1, 2.6);
P('meetingArea', 54, -27, 0);
export const REST_POINT: V2 = { x: 55, z: -28.5 };

/**
 * Ground footprint of each kind of prop, as rectangles in the prop's own frame (x across, z along, before its yaw):
 * the solid parts people and machines must go round, from the prop's model (src/render/environment.ts). A prop
 * kind missing here has nothing standing on the ground (the wheel wash's grating is driven over: only its spray
 * frames are solid; the meeting area's canopy is stood under: only its posts are).
 */
type LocalRect = [x0: number, z0: number, x1: number, z1: number];
const sym = (hx: number, hz: number, ox = 0, oz = 0): LocalRect => [ox - hx, oz - hz, ox + hx, oz + hz];
const PROP_FOOT: Record<string, (p: PropDef) => LocalRect[]> = {
  container: (p) => [sym(p.w! / 2, p.d! / 2)],
  canteen: (p) => [sym(p.w! / 2, p.d! / 2)],
  rebarShed: (p) => [sym(p.w! / 2, p.d! / 2)],
  officeStair: () => [sym(0.7, 2.0, 0, 0.3)],
  toilet: () => [sym(0.6, 0.6)],
  waterTank: () => [sym(1.0, 1.0)],
  generator: () => [sym(1.4, 0.6)],
  guardHouse: () => [sym(1.35, 1.35)],
  pipeStack: () => [sym(2.1, 1.2)],
  pallets: () => [sym(1.3, 0.55, 0.65)],
  skip: () => [sym(1.1, 2.3)],
  sandPile: () => [sym(2.6, 2.6)],
  cableReel: () => [sym(0.8, 0.42)],
  formStack: () => [sym(1.2, 0.6)],
  lightTower: () => [sym(0.7, 1.1)],
  jersey: () => [sym(2.95, 0.3)],
  cones: () => [sym(2.6, 0.2)],
  signBoard: () => [sym(1.6, 0.2)],
  bench: () => [sym(1.0, 0.25)],
  wheelWash: () => [sym(0.15, 3, -4.9), sym(0.15, 3, 4.9)],
  meetingArea: () => [[-1.9, -1.4], [1.9, -1.4], [-1.9, 1.4], [1.9, 1.4]].map(([x, z]) => sym(0.04, 0.04, x, z)),
};
/** World-axis-aligned rectangles round the solid parts of a prop (rotated by its yaw, like its model). */
export function propFootprint(p: PropDef): Rect[] {
  const f = PROP_FOOT[p.type];
  if (!f) return [];
  const c = Math.cos(p.yaw), s = Math.sin(p.yaw);
  return f(p).map(([x0, z0, x1, z1]) => {
    // three.js rotation.y: x' = x cos + z sin, z' = -x sin + z cos
    const xs: number[] = [], zs: number[] = [];
    for (const [x, z] of [[x0, z0], [x1, z0], [x0, z1], [x1, z1]]) { xs.push(p.x + x * c + z * s); zs.push(p.z - x * s + z * c); }
    return { x0: Math.min(...xs), z0: Math.min(...zs), x1: Math.max(...xs), z1: Math.max(...zs) };
  });
}
export const MUSTER_POINT: V2 = { x: 30, z: -38 };
export const WORKER_GATE: V2 = { x: 15.5, z: -46.5 }; // pedestrian gate on the sidewalk
export const WORKER_SPAWN: V2[] = [{ x: -10, z: -46.5 }, { x: 40, z: -46.5 }];

/** Clearance kept round a prop's footprint (like the storage pads' 0.2 m). */
export const PROP_MARGIN = 0.2;
/** Rectangles that block ground navigation. mask: 1 workers, 2 vehicles. */
/** A rect blocked to workers (mask bit 0) and vehicles (bit 1); `pad`: a storage pad (GroundNav.passableBare). */
export interface Blocker { r: Rect; mask: number; pad?: boolean }
/** Storage pad `s`'s own footprint (by PAD_SIZE and its yaw, a multiple of a right angle), `m` m wider all round. */
export function padRect(s: { material: Material; x: number; z: number; yaw: number }, m: number): Rect {
  const q = Math.abs(Math.sin(s.yaw)) > 0.5, [w, d] = PAD_SIZE[s.material], hw = (q ? d : w) / 2 + m, hd = (q ? w : d) / 2 + m;
  return { x0: s.x - hw, z0: s.z - hd, x1: s.x + hw, z1: s.z + hd };
}
export function staticBlockers(): Blocker[] {
  const out: Blocker[] = [];
  const B = (x0: number, z0: number, x1: number, z1: number, mask = 3) => out.push({ r: { x0, z0, x1, z1 }, mask });
  B(40.8, -43.6, 62.5, -36.8); // containers row
  B(41.5, -36.8, 52.5, -30.2);
  B(56, -34, 61, -32); // toilets
  B(-29, -39, -13, -29); // rebar shed
  for (const p of initialPads()) out.push({ r: padRect(p, 0.2), mask: 3, pad: true });
  B(31.5, -41.6, 34.8, -39.4); // generator
  B(27.4, -43.5, 30.4, -40.5); // guard house
  B(59.2, -32, 62.5, -22); // canteen
  B(-43, -40, -37, -36); B(-48, -40, -42, -36); B(-53, -40.5, -47, -36.5);
  // Pit C timber lagging staging stack (north of pit C, clear of roads and parking bays)
  B(26.7, -0.5, 29.3, 0.9);
  // every prop standing on the ground (skips, sand pile, cable reels, form stacks, pallets, light towers, ...)
  for (const p of PROPS) for (const r of propFootprint(p)) B(r.x0 - PROP_MARGIN, r.z0 - PROP_MARGIN, r.x1 + PROP_MARGIN, r.z1 + PROP_MARGIN);
  return out;
}

// ---------------------------------------------------------------- Neighbourhood (render only)
export interface CityBlock { x0: number; z0: number; x1: number; z1: number }
/**
 * Centre lines of the city streets (10 m carriageways): the two streets round the site (x = ±74, z = ±54, the ones
 * vehicles drive on, inside MAP) and the outer ring one block further out (x = ±110, z = ±90), whose crossings with
 * them are the map-edge junctions the off-site vehicles come in at.
 */
export const CITY_STREETS_X = [-110, -74, 74, 110];
export const CITY_STREETS_Z = [-90, -54, 54, 90];
/** Half width of a street's carriageway, and the 1 m verge between it and the kerb of a block. */
export const CITY_STREET_HALF = 5;
const CITY_VERGE = 1;
/** Outer edge of the neighbourhood: every street runs out to it and the blocks of the outer ring end at it. */
export const CITY_EDGE = { x: 164, z: 144 };
/** The spans between the streets (and the edge) along one axis: the blocks' extent on it. */
const citySpans = (streets: number[], edge: number) => {
  const cuts = [-edge, ...streets.flatMap((c) => [c - CITY_STREET_HALF - CITY_VERGE, c + CITY_STREET_HALF + CITY_VERGE]), edge];
  return Array.from({ length: cuts.length / 2 }, (_, k) => [cuts[2 * k], cuts[2 * k + 1]] as const);
};
const OUTER_RING: CityBlock[] = (() => {
  const xs = citySpans(CITY_STREETS_X, CITY_EDGE.x), zs = citySpans(CITY_STREETS_Z, CITY_EDGE.z);
  const out: CityBlock[] = [];
  zs.forEach(([z0, z1], j) => xs.forEach(([x0, x1], i) => {
    if (i === 0 || i === xs.length - 1 || j === 0 || j === zs.length - 1) out.push({ x0, z0, x1, z1 });
  }));
  return out;
})();
/** The blocks round the site, then the outer ring (in that order: the buildings' heights and styles follow it). */
export const CITY_BLOCKS: CityBlock[] = [
  { x0: -104, z0: -84, x1: -80, z1: -60 }, { x0: -68, z0: -84, x1: 68, z1: -60 }, { x0: 80, z0: -84, x1: 104, z1: -60 },
  { x0: -104, z0: -48, x1: -80, z1: 48 }, { x0: 80, z0: -48, x1: 104, z1: 48 },
  { x0: -104, z0: 60, x1: -80, z1: 84 }, { x0: -68, z0: 60, x1: 68, z1: 84 }, { x0: 80, z0: 60, x1: 104, z1: 84 },
  ...OUTER_RING,
];
/**
 * Whether (x, z) is on a street's carriageway (CITY_STREETS_*, ±CITY_STREET_HALF) or on the driveway in from it
 * across the sidewalk (DRIVEWAY_HALF) and through the gate between its posts (GATE_HALF), to the first row inside the
 * hoarding: where a
 * vehicle's body may be as it turns in at the gate or out of it onto the street (the nav grid knows only the lot).
 */
export function onStreet(x: number, z: number): boolean {
  for (const zc of CITY_STREETS_Z) if (Math.abs(z - zc) <= CITY_STREET_HALF && Math.abs(x) <= CITY_EDGE.x) return true;
  for (const xc of CITY_STREETS_X) if (Math.abs(x - xc) <= CITY_STREET_HALF && Math.abs(z) <= CITY_EDGE.z) return true;
  for (const g of GATE_TILES) {
    // (a gate in the lot's south side: in along +z from the street below it)
    if (g.inDir[1] !== 1) continue;
    const gx = tileCx(g.i), kerb = Math.max(...CITY_STREETS_Z.filter((c) => c < LOT_Z0)) + CITY_STREET_HALF;
    if (z >= kerb && z <= LOT_Z0 + 1 && Math.abs(x - gx) <= (z <= LOT_Z0 ? DRIVEWAY_HALF : GATE_HALF)) return true;
  }
  return false;
}
/**
 * The gateway at gate `g`: the stretch of street in front of it, kerb to kerb, and the driveway — where a vehicle turning
 * in at the gate or out of it onto the street sweeps (Vehicle.gateTurn, from three tiles short of the street's corner):
 * the street's traffic holds back short of it while one turns there (its `gate:i,j:turn` lock), and one only sets off
 * on its turn with none in it (Vehicle.drive).
 */
export function gatewayRect(g: { i: number; j: number; inDir: [number, number] }): Rect | null {
  if (g.inDir[1] !== 1) return null;
  const gx = tileCx(g.i), zc = Math.max(...CITY_STREETS_Z.filter((c) => c < LOT_Z0));
  return { x0: gx - 13, z0: zc - CITY_STREET_HALF - 1, x1: gx + 13, z1: LOT_Z0 };
}
/** Whether a block of CITY_BLOCKS is in the outer ring. */
export const isOuterBlock = (b: CityBlock) => OUTER_RING.includes(b);

/** A side of a block or a lot: its west (x0), east (x1), north (z0) or south (z1) edge. */
export type CitySide = 'x0' | 'x1' | 'z0' | 'z1';
export type CityUse = 'apartments' | 'rowHouses' | 'cornerShop' | 'supermarket' | 'offices' | 'park' | 'parking' | 'school' | 'police' | 'fire';
/**
 * One stretch of a block, along its long side (x when the block is at least as wide as it is deep): `len` metres of
 * the block inside its 3.5 m pavement (the last part takes what is left), `floors` the range of storeys, `front` the
 * street the row houses' arcades, the shops or the main door face, `shops` shopfronts on the apartments' street faces.
 */
export interface CityPart { use: CityUse; len?: number; floors?: [number, number]; front?: CitySide; shops?: boolean }
/**
 * What each block of CITY_BLOCKS holds (same order), as laid out in docs/SCENE.md section 7: low row houses, a car
 * park and parks on the south and east, where the default camera looks across them at the site; taller buildings,
 * the offices and the school to the north and west and in the outer ring.
 */
export const CITY_PLAN: CityPart[][] = [
  // the blocks round the site
  [{ use: 'apartments', floors: [9, 12], shops: true }],
  [{ use: 'cornerShop', len: 9 }, { use: 'rowHouses', len: 48, floors: [4, 6], front: 'z1' }, { use: 'apartments', len: 22, floors: [8, 11], shops: true },
    { use: 'rowHouses', floors: [4, 6], front: 'z1' }, { use: 'cornerShop', len: 9 }],
  [{ use: 'cornerShop', len: 9 }, { use: 'rowHouses', floors: [3, 5], front: 'z1' }],
  [{ use: 'cornerShop', len: 9 }, { use: 'rowHouses', len: 36, floors: [4, 6], front: 'x1' }, { use: 'apartments', floors: [7, 10], shops: true }],
  [{ use: 'rowHouses', len: 40, floors: [3, 4], front: 'x0' }, { use: 'parking' }],
  [{ use: 'apartments', floors: [5, 7], shops: true }],
  [{ use: 'cornerShop', len: 9 }, { use: 'rowHouses', len: 74, floors: [3, 4], front: 'z0' }, { use: 'park' }],
  [{ use: 'park' }],
  // the outer ring
  [{ use: 'offices', floors: [16, 20] }],
  [{ use: 'apartments', floors: [8, 12] }],
  [{ use: 'school', front: 'z1' }],
  [{ use: 'apartments', floors: [6, 10] }],
  [{ use: 'apartments', floors: [5, 11] }],
  [{ use: 'offices', len: 22, floors: [14, 18] }, { use: 'apartments', floors: [6, 9] }],
  [{ use: 'apartments', floors: [4, 8], shops: true }],
  [{ use: 'apartments', len: 30, floors: [6, 10] }, { use: 'police', len: 26, floors: [3, 3], front: 'x1' }, { use: 'apartments', floors: [5, 9] }],
  [{ use: 'apartments', len: 30, floors: [5, 9] }, { use: 'fire', len: 28, floors: [3, 3], front: 'x0' }, { use: 'rowHouses', floors: [3, 5], front: 'x0' }],
  [{ use: 'apartments', floors: [5, 9] }],
  [{ use: 'rowHouses', floors: [3, 5], front: 'z0' }],
  [{ use: 'apartments', floors: [4, 9] }],
  [{ use: 'apartments', floors: [4, 8] }],
  [{ use: 'cornerShop', len: 9 }, { use: 'rowHouses', len: 60, floors: [3, 5], front: 'z0' }, { use: 'apartments', floors: [4, 8] }],
  [{ use: 'parking', len: 18, front: 'z0' }, { use: 'supermarket', front: 'z0' }],
  [{ use: 'apartments', floors: [3, 6] }],
];
