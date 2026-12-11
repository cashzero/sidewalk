/**
 * The way a wheeled machine gets to a pose — where it has to stand and the way it has to face there — lined up on the
 * way, never squared up on the spot when it gets there (docs/EARTHWORK.md, pose planning; docs/TRAFFIC.md for the
 * trucks): close by in one manoeuvre (src/sim/maneuver.ts: arcs at its turning radius and straights, backing where it
 * has to), or one searched for round what stands in the way; further off along Nav.find's way across the site, with a
 * manoeuvre from where it stands onto that way and one from it onto the pose.
 *
 * What the machine is (its turning radius, where it may stand, how it backs out of where it worked) comes in a
 * PoseRig, so the loader and the dump trucks plan the same way.
 *
 * A manoeuvre searched for is remembered (PoseMemo, World.poseMemo): the same machine between the same two poses
 * drives the way it found before, as long as that is still clear, and does not search again where it found none
 * while the ground about is as it was (docs/PERFORMANCE.md P7).
 */
import type { World } from './world.ts';
import { V_FREE, V_REV, keepRight, vehicleMask, type Chunk, type Vehicle } from './vehicle.ts';
import { maneuver, maneuverLegs, searchManeuver, paced, ROAD, type Maneuver } from './maneuver.ts';
import type { Pose } from './reedsShepp.ts';
import { angleDiff, clamp, type Rect } from '../core/math.ts';
import { NAV, NW, NH, type RoadNet } from './nav.ts';
import { MAP, TILE } from './config.ts';

/** How much of its front a pose check looks at: all of it; 'edge' — up to its front axle on ground it can drive itself
 *  (its front wheels go up to the toe of a face or a pit edge); 'out' — not its front half, nor the nav's vehicle
 *  margin (backing out of where it worked, its nose is still there). */
export type Nose = 'full' | 'edge' | 'out';

/** What a machine's way to a pose is planned with. */
export interface PoseRig {
  /** The turning radius its manoeuvres are planned at (m, at its centre). */
  r: number;
  /** Whether it may stand at a pose: clear of the cells in `mask`, on a road only with `road`, its front checked as
   *  `nose` says; `goal`: near where it is going, so also clear of what it works at there (the truck a loader tips
   *  into). A pose turned down for a road (and nothing before it) counts in ROAD.rejects (search: the second pass). */
  fits: (mask: Uint8Array, road: boolean, nose: Nose, goal: boolean) => (p: Pose) => boolean;
  /** The other vehicles, as Nav.bodyMask cells to keep clear of. */
  veh: Uint8Array;
  /** Areas where machines are at work: kept out of where it can, unless it is in one or going into one. */
  work: Rect[];
  /** Its nose is where it worked (in the face, over a truck, over the pit edge): it sets off backing out, its nose not
   *  checked for the first `backOut` m, backing straight out first by one of `straightBack` (m) if that is cheaper. */
  back: boolean;
  backOut: number;
  straightBack: number[];
  /** The speeds its manoeuvres are driven at, forwards and backing (m/s). */
  vFwd: number;
  vRev: number;
  /** How many poses a manoeuvre search may look at (searchManeuver). */
  expand: number;
  /** Set where its searches may be remembered (PoseMemo): `tag` names everything about its checks that never changes
   *  (its body, and what kind of rig it is), `dyn` stands for whatever they depend on besides the ground, the roads
   *  and the masks it is given (numSig: the excavator beside it, the people about; 0 if nothing), `cls` and `reach`
   *  are the nav class its body is checked on and how far from its centre any point checked lies (m). Two rigs alike
   *  in `tag` and `dyn`, over the same ground and masks, turn down the same poses. Unset: nothing is remembered. */
  memo?: { tag: string; dyn: number; cls: 0 | 1 | 2; reach: number };
}
/**
 * A manoeuvre search remembered (docs/PERFORMANCE.md P7; World.poseMemo, saved with the world): the search (`k`: the
 * rig's tag, the two poses and how it was to set off and arrive), the ground it was made over (`sig`, groundSig) and
 * what it found (`m`: packed, [len, cusps, cost, then x, z, yaw, backing for each pose]; null: nothing).
 */
export interface PoseMemo { k: string; sig: number; m: number[] | null }
/** How many searches are remembered at a time (the one asked for longest ago is dropped). */
const MEMO_MAX = 48;
const SIG_F = new Float64Array(1), SIG_U = new Uint32Array(SIG_F.buffer);
/** A number standing for the numbers `a`, in order (a 32-bit hash of their bits). */
export function numSig(a: readonly number[]): number {
  let h = 2166136261;
  for (let i = 0; i < a.length; i++) { SIG_F[0] = a[i]; h = Math.imul(h ^ SIG_U[0], 16777619); h = Math.imul(h ^ SIG_U[1], 16777619); }
  return h >>> 0;
}
export interface PoseOpts {
  /** Arrive backing (true) or forwards (false); either if unset. */
  lastRev?: boolean;
  /** Set off backing (true) or forwards (false); either if unset (backing, if it is to back out of where it worked). */
  firstRev?: boolean;
  /** At most this many changes of direction (unset: two, three if nothing simpler will do; four searching). */
  maxCusps?: number;
  /** How much of its front is checked at the goal (see Nose). */
  nose?: 'full' | 'edge';
  /** Only in one manoeuvre from where it stands (null if there is none). */
  direct?: boolean;
  /** As `direct`, and only one of the shapes worked out at once (Reeds–Shepp), not searched for: a cheap first try. */
  quick?: boolean;
}
export interface PosePlan { legs: Chunk[]; goal: Pose; exact: boolean }

const inRect = (r: Rect, x: number, z: number) => x >= r.x0 && x <= r.x1 && z >= r.z0 && z <= r.z1;

/** A vehicle's body is checked at points this far apart along it (m): within a nav cell. */
const BODY_STEP = 1.0;
/** A wheeled vehicle's manoeuvres are driven forwards at no more than this (m/s; a little under V_FREE: driving one is
 *  not coming off the site onto a road, see Vehicle.drive's `merging`), backing at V_REV. */
export const MAN_V = 3.0;
/** How many poses a wheeled vehicle's manoeuvre search may look at (maneuver.ts, searchManeuver). */
const BODY_SEARCH = 1500;

/**
 * Whether a wheeled vehicle (`v`: its size) may stand at a pose, for its manoeuvres: its whole body (its outline and
 * centre line, every BODY_STEP or so) on ground fit to drive on (Nav.passableRaw for its nav class: a cut face, a pit
 * edge, a prop or a fence is not; no further margin, the outline being its body), its centre line clear of the vehicles in `mask`
 * (Nav.bodyMask, with a passing vehicle's margin), off the roads unless `road`; and wherever `extra` says of each point
 * of it (the dump truck's: clear of the excavator loading it). `also`: ground beyond the nav grid it may drive on too
 * (the street's carriageway, turning in at the gate). `extraFar(p, reach)`: true where every point within `reach` m
 * of pose `p` satisfies `extra`, so it need not be asked point by point (the same answer, sooner).
 */
export function bodyFits(w: World, v: { halfL: number; halfW: number; rearExtent(): number; navCls?: 0 | 1 | 2 }, extra?: (x: number, z: number) => boolean, also?: (x: number, z: number) => boolean, extraFar?: (p: Pose, reach: number) => boolean) {
  const cls = v.navCls ?? 1, rear = v.rearExtent() - 0.2, front = v.halfL - 0.2, n = Math.max(1, Math.ceil((rear + front) / BODY_STEP));
  const along = Array.from({ length: n + 1 }, (_, k) => -rear + ((rear + front) * k) / n);
  const across = [0, -(v.halfW - 0.1), v.halfW - 0.1];
  // (every point checked lies within this of the centre)
  const reach = Math.hypot(Math.max(rear, front), v.halfW - 0.1);
  // (Nav.passableRaw, Nav.masked and World.isRoadAt written out on one cell index: every point of every pose a search
  // checks. A cell no road tile comes near is off the roads; for one that one does, World.isRoadAt is asked)
  const raw = w.nav.rawCells(cls), near = roadNearCells(w.roads), na = along.length;
  return (mask: Uint8Array, road: boolean) => (p: Pose) => {
    const fx = Math.sin(p.yaw), fz = Math.cos(p.yaw);
    // (the pose itself handed over, not its coordinates: a number passed to a function that is not inlined is put on
    // the heap, twice for every pose a search checks)
    const ex = extra && !(extraFar && extraFar(p, reach)) ? extra : undefined;
    for (let a = 0; a < na; a++) {
      const s = along[a];
      for (let b = 0; b < 3; b++) {
        const q = across[b];
        const x = p.x + fx * s + fz * q, z = p.z + fz * s - fx * q;
        const cx = Math.floor(x - NAV.x0), cz = Math.floor(z - NAV.z0), inside = cx >= 0 && cz >= 0 && cx < NW && cz < NH, i = cz * NW + cx;
        if (!((inside && raw[i] === 1) || (also && also(x, z)))) return false;
        if (!road && (!inside || near[i] === 1) && w.isRoadAt(x, z)) { ROAD.rejects++; return false; }
        if (q === 0 && inside && mask[i] === 1) return false;
        if (ex && !ex(x, z)) return false;
      }
    }
    return true;
  };
}
/** Per nav cell, 1 where a road tile comes within a centimetre of it (World.isRoadAt may be true somewhere in it): for
 *  each version of the roads (RoadNet.version), worked out once. */
const roadNear = new WeakMap<RoadNet, { v: number; m: Uint8Array }>();
function roadNearCells(roads: RoadNet): Uint8Array {
  const c = roadNear.get(roads);
  if (c && c.v === roads.version) return c.m;
  const m = new Uint8Array(NW * NH), E = 0.01;
  for (let cz = 0; cz < NH; cz++) {
    const j0 = Math.floor((NAV.z0 + cz - E - MAP.z0) / TILE), j1 = Math.floor((NAV.z0 + cz + 1 + E - MAP.z0) / TILE);
    for (let cx = 0; cx < NW; cx++) {
      const i0 = Math.floor((NAV.x0 + cx - E - MAP.x0) / TILE), i1 = Math.floor((NAV.x0 + cx + 1 + E - MAP.x0) / TILE);
      let hit = 0;
      for (let j = j0; j <= j1 && !hit; j++) for (let i = i0; i <= i1; i++) if (roads.at(i, j) !== 0) { hit = 1; break; }
      m[cz * NW + cx] = hit;
    }
  }
  roadNear.set(roads, { v: roads.version, m });
  return m;
}
/** How wheeled vehicle `v` turns in at the gate off the street or out onto it (Vehicle.addRoad): at its turning
 *  radius, forwards, its body on the street's carriageway or the driveway (`street`, layout.ts onStreet) or ground in
 *  the lot it can drive; not round other vehicles (the street's traffic holds back for it, Vehicle.drive). */
export function streetRig(w: World, v: Vehicle, street: (x: number, z: number) => boolean, tag?: string): PoseRig {
  const f = bodyFits(w, v, undefined, street), bare = w.nav.bodyMask([], v.halfW), rig = bodyRig(w, v, true);
  // (`tag`: which `street` it is, for its searches to be remembered — PoseRig.memo; none, none are)
  return { ...rig, veh: bare, fits: (m, road) => f(m, road), memo: tag && rig.memo ? { ...rig.memo, tag: rig.memo.tag + '|' + tag } : undefined };
}
/** How wheeled vehicle `v` plans its manoeuvres: at its turning radius (Vehicle.poseR), round the vehicles standing still
 *  nearby (none `ahead`: planned before its way is clear, Chunk.ahead), its body on ground it can drive (bodyFits, with
 *  `extra`); no work areas. */
export function bodyRig(w: World, v: Vehicle, ahead: boolean, extra?: (x: number, z: number) => boolean, except = 0): PoseRig {
  const veh = (ahead ? undefined : vehicleMask(w, v, true, 40, except)) ?? w.nav.bodyMask([], v.halfW);
  const f = bodyFits(w, v, extra), rear = v.rearExtent(), cls = v.navCls ?? 1;
  return {
    r: v.poseR(), veh, work: [], back: false, backOut: 0, straightBack: [], vFwd: Math.min(MAN_V, v.maxV * 0.9), vRev: Math.min(V_REV, v.maxV * 0.6),
    expand: BODY_SEARCH, fits: (m, road) => f(m, road),
    // (with `extra` its checks depend on something this cannot name: whoever passes one sets `memo` itself, or leaves
    // its searches unremembered)
    memo: extra ? undefined : { tag: `${v.halfL},${v.halfW},${rear},${cls}`, dyn: 0, cls, reach: Math.hypot(Math.max(rear, v.halfL), v.halfW) },
  };
}

/** The manoeuvre as legs to drive along exactly (Chunk.yaw). */
export function legsOf(m: Maneuver, rig: PoseRig): Chunk[] {
  return maneuverLegs(m).map((l) => {
    let len = 0; for (let k = 2; k < l.p.length; k += 2) len += Math.hypot(l.p[k] - l.p[k - 2], l.p[k + 1] - l.p[k - 1]);
    return { p: l.p, yaw: l.yaw, rev: l.rev, vmax: l.rev ? rig.vRev : rig.vFwd, ev: [], len, san: true };
  });
}

/**
 * The way from `from` to one of the poses `alts` (the first it can manage, in that order), lined up on the way: close
 * by in one manoeuvre (backing straight out first from where it worked); further off across the site along Nav.find's
 * way, with a manoeuvre from where it stands onto that way and one from it onto the pose (out of a cut in the face,
 * backing straight out of it first). Round the areas where machines are at work and the vehicles standing in the way
 * if it can; through a work area only when there is no other way (as a way out); the plain way as a last resort, the
 * traffic rules then holding it back. It keeps to the roads where they serve on a long way (Nav.find prefers them),
 * never standing on one at the end. `exact` false: it gets near the pose but not lined up on it (no manoeuvre onto it
 * found); null only for `direct` without a manoeuvre.
 */
export function planPose(w: World, start: Pose, alts: Pose[], rig: PoseRig, o: PoseOpts = {}): PosePlan | null {
  const g0 = alts[0];
  const veh = rig.veh;
  const work = rig.work.filter((r) => !inRect(r, start.x, start.z) && !inRect(r, g0.x, g0.z));
  const both = work.length ? w.nav.rectMask(work, veh.slice()) : veh;
  const masks = work.length ? [both, veh] : [veh];
  const back = rig.back, nose = o.nose ?? 'full';
  // (backing out of where it worked, its nose is not checked for the first backOut metres, nor while it backs
  // straight out along the way it came in)
  const mo = (m: Uint8Array, road: boolean, maxCusps: number) => ({
    firstRev: back ? true : o.firstRev, lastRev: o.lastRev, skip: back ? rig.backOut : 0.6, okNear: back ? rig.fits(m, road, 'out', false) : undefined,
    straightBack: back ? rig.straightBack : undefined, maxCusps,
  });
  const near = Math.hypot(g0.x - start.x, g0.z - start.z) < 30;
  // close by: one manoeuvre all the way, off the roads if it can (a three-point turn only if nothing simpler will do)
  const cuspSteps = o.maxCusps === undefined ? [2, 3] : [o.maxCusps];
  if (near) for (const maxC of cuspSteps) for (const road of [false, true]) for (const m of masks) for (const g of alts) {
    const man = maneuver(start, g, rig.r, rig.fits(m, road, nose, true), { ...mo(m, road, maxC), maxLen: Math.hypot(g.x - start.x, g.z - start.z) * 2.5 + 25 });
    if (man) return { legs: legsOf(man, rig), goal: g, exact: true };
  }
  // nothing in one go close by: searched for (a turn somewhere with room first, then on to it)
  if (o.quick) return null;
  if (near) {
    const man = search(w, start, alts, masks, rig, o, true, back, nose);
    if (man) return { legs: legsOf(man.m, rig), goal: man.g, exact: true };
  }
  if (o.direct) return null;
  const legs: Chunk[] = [];
  // further off (or nothing in one go). Out of a cut in the face first: straight back until all of it is clear
  let from = start;
  if (back) {
    const f = rig.fits(veh, true, 'full', false), fx = Math.sin(start.yaw), fz = Math.cos(start.yaw);
    for (let d = 1; d <= 16; d++) {
      const p = { x: start.x - fx * d, z: start.z - fz * d, yaw: start.yaw };
      if (!rig.fits(veh, true, 'out', false)(p)) break;
      if (!f(p)) continue;
      from = p;
      legs.push({ p: [start.x, start.z, p.x, p.z], yaw: [start.yaw, start.yaw], rev: true, vmax: rig.vRev, ev: [], len: d, san: true });
      break;
    }
  }
  // then Nav.find's way across, round work areas and vehicles where it can, in the right-hand lane where it runs
  // along a road (keepRight)
  const found = pathTo(w, from.x, from.z, g0.x, g0.z, both, work.length > 0, veh);
  const mask = found?.mask ?? veh;
  const way = found ? keepRight(w, [{ x: from.x, z: from.z }, ...found.path], (x, z) => w.nav.passable(x, z, 1) && !w.nav.masked(mask, x, z)).slice(1) : [{ x: g0.x, z: g0.z }];
  const P = [from.x, from.z];
  for (const q of way) P.push(q.x, q.z);
  const cum = [0];
  for (let k = 2; k < P.length; k += 2) cum.push(cum[cum.length - 1] + Math.hypot(P[k] - P[k - 2], P[k + 1] - P[k - 1]));
  const L = cum[cum.length - 1];
  const at = (s: number): Pose => {
    const pt = (u: number) => {
      u = clamp(u, 0, L);
      let k = 1; while (k < cum.length - 1 && cum[k] < u) k++;
      const l = cum[k] - cum[k - 1] || 1, f = (u - cum[k - 1]) / l;
      return { x: P[k * 2 - 2] + (P[k * 2] - P[k * 2 - 2]) * f, z: P[k * 2 - 1] + (P[k * 2 + 1] - P[k * 2 - 1]) * f };
    };
    const p = pt(s), a = pt(s - 1.5), b = pt(s + 1.5);
    return { x: p.x, z: p.z, yaw: Math.atan2(b.x - a.x, b.z - a.z) };
  };
  const backPre = back && from === start;
  // onto the way a few metres along it, unless it already faces along it
  let sA = 0, pre: Maneuver | null = null, ok = true;
  if (L > 1 && (backPre || Math.abs(angleDiff(from.yaw, at(Math.min(3, L)).yaw)) > 0.35)) {
    for (const s of [4, 6, 9, 12, 16]) {
      if (s > L - 4) break;
      const A = at(s);
      for (const maxC of cuspSteps) for (const road of [false, true]) {
        if (pre) break;
        const f = rig.fits(mask, road, 'full', false);
        if (!f(A)) continue;
        const opt = backPre ? mo(mask, road, maxC) : { maxCusps: maxC, skip: 0.6, firstRev: o.firstRev };
        pre = maneuver(from, A, rig.r, f, { ...opt, lastRev: false, maxLen: s * 2.5 + 25 });
      }
      if (pre) { sA = s; break; }
    }
    if (!pre && L > 13) {
      const s = Math.min(9, L - 4), m = search(w, from, [at(s)], [mask], rig, { lastRev: false, firstRev: o.firstRev, maxCusps: o.maxCusps }, false, backPre, 'full');
      if (m) { pre = m.m; sA = s; }
    }
    if (!pre) ok = false;
  }
  // and off it onto the pose, from a few metres short of its end
  let sB = L, post: Maneuver | null = null, goal = g0;
  for (const b of [6, 9, 12, 15, 19]) {
    const s = L - b;
    if (s < sA + 1) break;
    const B = at(s);
    for (const road of [false, true]) {
      const f = rig.fits(mask, road, nose, true);
      if (!f(B)) continue;
      for (const maxC of cuspSteps) for (const g of alts) {
        if (post) break;
        post = maneuver(B, g, rig.r, f, { firstRev: false, lastRev: o.lastRev, maxLen: b * 2.5 + 20, maxCusps: maxC });
        if (post) goal = g;
      }
      if (post) break;
    }
    if (post) { sB = s; break; }
  }
  if (!post && L - 12 > sA + 1) {
    const s = L - 12, m = search(w, at(s), alts, [mask], rig, { lastRev: o.lastRev, maxCusps: o.maxCusps }, true, false, nose);
    if (m) { post = m.m; goal = m.g; sB = s; }
  }
  if (pre) legs.push(...legsOf(pre, rig));
  // the way between (from where the manoeuvre onto it ends to where the one off it starts)
  const mid = pre ? [at(sA).x, at(sA).z] : [from.x, from.z];
  for (let k = 1; k < cum.length; k++) if (cum[k] > sA + 0.3 && cum[k] < sB - 0.3) mid.push(P[k * 2], P[k * 2 + 1]);
  const end = post ? at(sB) : { x: P[P.length - 2], z: P[P.length - 1] };
  mid.push(end.x, end.z);
  let len = 0; for (let k = 2; k < mid.length; k += 2) len += Math.hypot(mid[k] - mid[k - 2], mid[k + 1] - mid[k - 1]);
  // (at V_FREE, as any vehicle driving off-road: nosing out onto a road it is one coming off the site, and backs off
  // for the road's traffic, see Vehicle.drive)
  if (len > 0.05) legs.push({ p: mid, rev: false, vmax: V_FREE, ev: [], len, san: !!pre || legs.length > 0 });
  if (post) legs.push(...legsOf(post, rig));
  return { legs, goal, exact: ok && !!post };
}

/** A manoeuvre from `from` to one of `alts` searched for (maneuver.ts, searchManeuver) round what stands in the way,
 *  in the ground round both (keeping clear of the cells in the first of `masks` it can, off the roads if it can);
 *  `goal`: checked against what it works at there too (PoseRig.fits). */
function search(w: World, from: Pose, alts: Pose[], masks: Uint8Array[], rig: PoseRig, o: PoseOpts, goal: boolean, back: boolean, nose: 'full' | 'edge'): { m: Maneuver; g: Pose } | null {
  const g = alts[0], M = SEARCH_M, mm = rig.memo;
  const bounds = { x0: Math.min(from.x, g.x) - M, z0: Math.min(from.z, g.z) - M, x1: Math.max(from.x, g.x) + M, z1: Math.max(from.z, g.z) + M };
  // (a machine backing out of where it worked — the loader — starts from wherever it stopped: never the same search twice)
  if (!mm || back) return searchNow(from, g, bounds, masks, rig, o, goal, back, nose);
  // The same search as one made before (docs/PERFORMANCE.md P7): the way found then is driven again as long as every
  // pose of it is still clear — the same way every trip, not one a little different as the ground changes about it;
  // one that found nothing is not made again while the ground, the roads and the vehicles about the two poses are as
  // they were, when it would find nothing again.
  const m0 = masks[0], m1 = masks[masks.length - 1];
  // (the poses to the thousandth of a millimetre: where it stopped after the same drive differs in the last bits)
  const k = `${mm.tag}|${rig.r},${rig.expand}|${from.x.toFixed(6)},${from.z.toFixed(6)},${from.yaw.toFixed(6)}|${g.x.toFixed(6)},${g.z.toFixed(6)},${g.yaw.toFixed(6)}|${o.lastRev},${o.firstRev},${o.maxCusps}|${goal ? 1 : 0}${nose}${masks.length}`;
  const sig = groundSig(w, mm.cls, bounds, mm.reach + 1, m0, m1, mm.dyn);
  // (looked up once for a plan worked out over several steps, Vehicle.planPaced: on the steps after, as it was then)
  const first = paced('memo', k, () => ({ sig, hit: recall(w, k, sig, (m) => clearStill(m, rig.fits(m0, false, nose, goal)) || clearStill(m, rig.fits(m1, true, nose, goal))) }));
  if (first.hit) { w.stats.count('planRecall'); return first.hit.m ? { m: first.hit.m, g } : null; }
  const r = searchNow(from, g, bounds, masks, rig, o, goal, back, nose);
  // (nothing found counts only if the ground was the same from the search's first step to its last)
  if (r || first.sig === sig) remember(w, k, sig, r ? r.m : null);
  return r;
}
/** How far round the two poses a manoeuvre is searched for (m). */
const SEARCH_M = 12;
/** A number standing for the ground a search over `b` looks at — what a body of nav class `cls` may drive on, where a
 *  road runs and the cells of masks `m0` and `m1`, out to `reach` m beyond `b` — and for `dyn` (PoseRig.memo): the
 *  same number, the same ground (two 32-bit hashes of the cells, in one number). */
function groundSig(w: World, cls: 0 | 1 | 2, b: { x0: number; z0: number; x1: number; z1: number }, reach: number, m0: Uint8Array, m1: Uint8Array, dyn: number): number {
  const raw = w.nav.rawCells(cls), near = roadNearCells(w.roads);
  const i0 = clamp(Math.floor(b.x0 - reach - NAV.x0), 0, NW - 1), i1 = clamp(Math.floor(b.x1 + reach - NAV.x0), 0, NW - 1);
  const j0 = clamp(Math.floor(b.z0 - reach - NAV.z0), 0, NH - 1), j1 = clamp(Math.floor(b.z1 + reach - NAV.z0), 0, NH - 1);
  let h1 = 2166136261 ^ dyn, h2 = 5381;
  for (let j = j0; j <= j1; j++) for (let i = i0, c = j * NW + i0; i <= i1; i++, c++) {
    const v = raw[c] | (near[c] << 1) | (m0[c] << 2) | (m1[c] << 3);
    h1 = Math.imul(h1 ^ v, 16777619); h2 = (Math.imul(h2, 33) + v + (v ? c : 0)) | 0;
  }
  return (h1 >>> 0) * 2097152 + ((h2 >>> 0) >>> 11);
}
/** Whether every pose of manoeuvre `m` past its first 0.6 m (as a search checks one: its start is where it stands) is
 *  one `ok` allows. */
function clearStill(m: Maneuver, ok: (p: Pose) => boolean): boolean {
  const P = m.poses;
  let s = 0;
  for (let i = 1; i < P.length; i++) {
    s += Math.hypot(P[i].x - P[i - 1].x, P[i].z - P[i - 1].z);
    if (s > 0.6 && !ok(P[i])) return false;
  }
  return true;
}
/** What search `k` came to the last time, if it still holds (search): its way, if `clear` of it now; nothing, if the
 *  ground is as it was then (`sig`). Null if it is not remembered or holds no longer (then forgotten). */
function recall(w: World, k: string, sig: number, clear: (m: Maneuver) => boolean): { m: Maneuver | null } | null {
  const L = w.poseMemo, i = L.findIndex((e) => e.k === k);
  if (i < 0) return null;
  const e = L[i];
  L.splice(i, 1);
  if (!e.m) { if (e.sig !== sig) return null; L.push(e); return { m: null }; }
  const q = e.m, m: Maneuver = { poses: [], len: q[0], cusps: q[1], cost: q[2] };
  for (let j = 3; j < q.length; j += 4) m.poses.push({ x: q[j], z: q[j + 1], yaw: q[j + 2], rev: q[j + 3] === 1 });
  if (!clear(m)) return null;
  L.push(e);
  return { m };
}
function remember(w: World, k: string, sig: number, m: Maneuver | null) {
  const L = w.poseMemo, i = L.findIndex((e) => e.k === k);
  if (i >= 0) L.splice(i, 1);
  let q: number[] | null = null;
  if (m) { q = [m.len, m.cusps, m.cost]; for (const p of m.poses) q.push(p.x, p.z, p.yaw, p.rev ? 1 : 0); }
  L.push({ k, sig, m: q });
  if (L.length > MEMO_MAX) L.shift();
}
function searchNow(from: Pose, g: Pose, bounds: { x0: number; z0: number; x1: number; z1: number }, masks: Uint8Array[], rig: PoseRig, o: PoseOpts, goal: boolean, back: boolean, nose: 'full' | 'edge'): { m: Maneuver; g: Pose } | null {
  let r0 = 0;
  for (const [m, road] of [[masks[0], false], [masks[masks.length - 1], true]] as [Uint8Array, boolean][]) {
    // (the second pass, roads allowed, with the same mask: the same search over again, and no more found, if the first
    // turned no pose down for a road)
    if (road && m === masks[0] && ROAD.rejects === r0) return null;
    r0 = ROAD.rejects;
    const man = searchManeuver(from, g, rig.r, rig.fits(m, road, nose, goal), {
      bounds, lastRev: o.lastRev, firstRev: back ? true : o.firstRev, skip: back ? rig.backOut : 0.6,
      okNear: back ? rig.fits(m, road, 'out', false) : undefined, maxCusps: o.maxCusps ?? 4, maxExpand: rig.expand,
    });
    if (man) return { m: man, g };
  }
  return null;
}

/** Nav.find's way across the site from (fx, fz) to (x, z): round the work areas and the vehicles (`both`), else
 *  round the vehicles (`veh`), else the plain way (with the mask it kept clear of); null when there is none. */
function pathTo(w: World, fx: number, fz: number, x: number, z: number, both: Uint8Array, hasWork: boolean, veh: Uint8Array): { path: { x: number; z: number }[]; mask: Uint8Array } | null {
  let p = w.nav.find(fx, fz, x, z, 1, 14000, both);
  if (p) return { path: p, mask: both };
  p = hasWork ? w.nav.find(fx, fz, x, z, 1, 14000, veh) : null;
  if (p) return { path: p, mask: veh };
  p = w.nav.find(fx, fz, x, z, 1);
  return p ? { path: p, mask: new Uint8Array(veh.length) } : null;
}
