// Vehicle base: path following (pure pursuit, forward & reverse), lock events,
// route planning over road tiles + zone entries/exits + off-road A*.
import { Entity } from './entity.ts';
import type { World } from './world.ts';
import { angleDiff, clamp, wrapAngle, type V2 } from '../core/math.ts';
import { ZONES, zoneById, EDGE_PORTS, GATE_TILES, ROUND_THE_BLOCK, tileCx, tileCz, tileOf, laneOffsetFor, washingOut, onStreet, gatewayRect, type ZoneDef } from './layout.ts';
import { DX, DZ, dirOf } from './nav.ts';
import type { Pose } from './reedsShepp.ts';
import { planPose, bodyRig, streetRig, type PoseRig } from './posePlan.ts';
import { paced, runPaced, type PlanMemo } from './maneuver.ts';

/** A lock taken or handed back at `s` along a chunk. `clr`: a junction's way out, to be clear before the junction is
 *  taken (boxBusy). `out`, `od`: the site-road stretch a wheeled vehicle drives into out of a junction (or in at the
 *  gate) and its road direction there, not reserved by a wide machine going the other way when it is taken
 *  (wideAgainst). `seg`: all the stretches a wide machine reserves at once, `acq` the first (takeWide; docs/TRAFFIC.md
 *  T28). */
export interface LockEv { s: number; acq?: string; cap?: number; rel?: string; hold?: number; done?: boolean; clr?: number[]; clr2?: number[]; out?: string; od?: number; seg?: WideSeg[] }
/** A site-road stretch a wide machine reserves (LockEv.seg): its lock, the road direction it goes along it in, and the
 *  junction it comes into it through ('' for none: it sets off on it, or comes onto it off a zone). */
export interface WideSeg { key: string; dir: number; via: string }
/** A plan worked out over several steps (Vehicle.planPaced) is let go if not asked for again within this many ticks;
 *  one not worked out within PACE_MAX ticks of the vehicle starting to wait is worked out at once. */
const PACE_GAP = 40, PACE_MAX = 200;
/** A leg of a route driven one way. `yaw` (with a heading for each point) marks a planned manoeuvre
 *  (src/sim/maneuver.ts): it is driven along exactly, `s` its progress (m) and `off` how far the vehicle stood off
 *  its start when it began it ([dx, dz, dyaw], faded out over the first metres). `goal`: the pose the manoeuvre ends
 *  at and how it gets there ([x, z, yaw, arriving 1 backing / 0 forwards / -1 either, 1 forwards all the way / 0]), the
 *  same on each of its legs, for
 *  Vehicle.poseLeg to plan it again from where the vehicle stands when it gets to it off its start. `ahead`: its first
 *  leg, planned before the way was clear (the vehicles about not looked at): looked at again as it gets to it, once
 *  the locks it waits for there are its own, and planned again if a vehicle stands in its way. */
export interface Chunk { p: number[]; rev: boolean; vmax: number; ev: LockEv[]; len: number; san?: boolean; yaw?: number[]; s?: number; off?: number[]; goal?: number[]; ahead?: boolean }

/** Remove short stubs that reverse direction (cusps) — they make pursuit controllers orbit. */
/** Vehicle.pointAt(ch, s) of a chunk's points `P` (no next chunk), written to out[0], out[1], its walk along the
 *  segments taken up at segment `cur[c]` with arc length `cur[c + 1]` up to it: where the walk for a smaller `s` of
 *  the same points stopped, or a segment pointAt starts from (0, 0, or the vehicle's own with the length up to it,
 *  for an `s` past that). The same sums in the same order, so the same point. Leaves the cursor where it stopped. */
function walkAt(P: number[], s: number, cur: number[], c: number, out: number[]) {
  let acc = cur[c + 1], k = cur[c];
  for (; k < P.length / 2 - 1; k++) {
    const ax = P[k * 2], az = P[k * 2 + 1], bx = P[k * 2 + 2], bz = P[k * 2 + 3];
    const l = Math.hypot(bx - ax, bz - az);
    if (acc + l >= s) { const t = l > 0 ? (s - acc) / l : 0; cur[c] = k; cur[c + 1] = acc; out[0] = ax + (bx - ax) * t; out[1] = az + (bz - az) * t; return; }
    acc += l;
  }
  cur[c] = k; cur[c + 1] = acc;
  const m = P.length;
  const ex = P[m - 2], ez = P[m - 1], fx = P[m - 4] ?? ex, fz = P[m - 3] ?? ez;
  const l = Math.hypot(ex - fx, ez - fz) || 1;
  const over = Math.min(2, s - acc);
  out[0] = ex + ((ex - fx) / l) * over; out[1] = ez + ((ez - fz) / l) * over;
}
/** walkAt's cursors and point (Vehicle.samples and drive: one at a time, nothing in between calls them). */
const WALK = [0, 0, 0, 0, 0, 0], PT = [0, 0];
/** City traffic looks about it once every CITY_LOOK steps (Vehicle.driveCity, docs/PERFORMANCE.md S5). */
export const CITY_LOOK = 4;
/** What a city car saw at its last look (Vehicle.driveCity): how far on it must have stopped at the latest, less the
 *  way driven since (-1: nothing yet, look this step), and why if that is a lock it was not given; the point it
 *  steers for; the time since. */
export interface CityLook { stop: number; why: string; x: number; z: number; t: number }
/** Vehicle.project's arc length up to the segment it found, and that segment's length. */
const PROJ = [0, 0];
/** Arc length up to each point of a chunk's points (keyed by the array): cum[k] = segments 0 … k−1 summed one by one
 *  from the first, as Vehicle.drive summed them every step. Points are changed in place only by sanitizeChunk, which
 *  drops the entry; other changes add points (a longer array: the sums so far still hold). */
const CUM = new WeakMap<number[], number[]>();
function cumTo(P: number[], k: number): number {
  let c = CUM.get(P);
  if (!c) { c = [0]; CUM.set(P, c); }
  for (let i = c.length - 1; i < k; i++) c.push(c[i] + Math.hypot(P[i * 2 + 2] - P[i * 2], P[i * 2 + 3] - P[i * 2 + 1]));
  return c[k];
}
/** The livelock guard's key (Vehicle.orbKey) of a vehicle's last step and what it was made of: the same parts, the
 *  same string, not formatted again. */
const ORB = new WeakMap<object, { ci: number; n: number; len: number; key: string }>();

export function sanitizeChunk(ch: Chunk, x: number, z: number) {
  const P = ch.p;
  CUM.delete(P);
  if (P.length < 6) { ch.san = true; return; }
  let changed = true;
  while (changed && P.length >= 6) {
    changed = false;
    for (let k = 1; k < P.length / 2 - 1; k++) {
      const ax = k === 1 ? x : P[(k - 1) * 2], az = k === 1 ? z : P[(k - 1) * 2 + 1];
      const bx = P[k * 2], bz = P[k * 2 + 1], cx = P[k * 2 + 2], cz = P[k * 2 + 3];
      const l1 = Math.hypot(bx - ax, bz - az), l2 = Math.hypot(cx - bx, cz - bz);
      if (l1 < 0.01 || l2 < 0.01) { P.splice(k * 2, 2); changed = true; break; }
      const dot = ((bx - ax) * (cx - bx) + (bz - az) * (cz - bz)) / (l1 * l2);
      if (dot < -0.35 && l1 < 3.5) { P.splice(k * 2, 2); changed = true; break; }
    }
  }
  P[0] = x; P[1] = z;
  let len = 0; for (let k = 2; k < P.length; k += 2) len += Math.hypot(P[k] - P[k - 2], P[k + 1] - P[k - 1]);
  ch.len = len; ch.san = true;
}

/** A vehicle goes round the same one in its way (blockedBy) at most REROUTE_MAX times before it has got REROUTE_CLEAR
 *  metres clear of where it was first held up by it. */
const REROUTE_MAX = 3, REROUTE_CLEAR = 8;
/** Further off the start of a planned manoeuvre than this (m) when it gets to it, a vehicle plans it again. */
const RAIL_REPLAN = 0.3;
/** From how many of the points of a zone's way in nearest a pose (the nearest first) a vehicle tries to plan its way
 *  onto it lined up in one go (Vehicle.plan, poseLeg); for a `down` target it then searches for one from the holding
 *  bay. */
const POSE_FROM = 3;
/** Onto how many of the first points of a zone's way out a vehicle leaving it tries to drive lined up in one go. */
const EXIT_FROM = 3;
/** What a vehicle stands off a planned manoeuvre's start fades out over this many metres of it. */
const RAIL_FADE = 2.5;
/** The pose at arc length `s` along a planned manoeuvre (between its points, the heading turned the short way). */
function railAt(ch: Chunk, s: number): { x: number; z: number; yaw: number } {
  const P = ch.p, Y = ch.yaw!;
  let acc = 0;
  for (let k = 0; k < P.length / 2 - 1; k++) {
    const l = Math.hypot(P[k * 2 + 2] - P[k * 2], P[k * 2 + 3] - P[k * 2 + 1]);
    if (acc + l >= s && l > 0) {
      const t = (s - acc) / l;
      return { x: P[k * 2] + (P[k * 2 + 2] - P[k * 2]) * t, z: P[k * 2 + 1] + (P[k * 2 + 3] - P[k * 2 + 1]) * t, yaw: Y[k] + angleDiff(Y[k], Y[k + 1]) * t };
    }
    acc += l;
  }
  const m = P.length;
  return { x: P[m - 2], z: P[m - 1], yaw: Y[Y.length - 1] };
}

/** How far off the start of its manoeuvre a vehicle planning them (Vehicle.poseR) may stand and still drive it as
 *  planned (m, rad: ≈ 14°; Vehicle.railTolerance). */
const RAIL_TOL = 0.6, RAIL_TOL_A = 0.25;
/** What turning round costs a vehicle planning its manoeuvres (Vehicle.poseR), against driving on (road tiles: as the
 *  road net's own turn in the road, RoadNet.find). */
const U_TURN = 25;
/** Whether a way along the road tiles `tiles`, set off on heading `dir`, turns straight back somewhere: at its start
 *  (its first step behind it) or in the road. */
const uTurns = (tiles: [number, number][], dir: number) => {
  if (tiles.length > 1 && dirOf(tiles[1][0] - tiles[0][0], tiles[1][1] - tiles[0][1]) === ((dir + 2) & 3)) return true;
  for (let k = 1; k + 1 < tiles.length; k++) if (tiles[k - 1][0] === tiles[k + 1][0] && tiles[k - 1][1] === tiles[k + 1][1]) return true;
  return false;
};
/**
 * A vehicle's way round a corner from pose A to pose B (rig: PoseRig), forwards, at its turning radius: one curve if
 * one will do; else straight on along A's line to where its turn begins (R·tan(θ/2) short of where A's line and B's
 * meet, θ the turn) and one curve from there — straight on, round the corner and straight on again is none of the
 * curves (src/sim/reedsShepp.ts); else searched for. Null if none.
 */
function turnLeg(w: World, A: Pose, B: Pose, rig: PoseRig, tangentFirst = false): Chunk[] | null {
  const o = { lastRev: false, firstRev: false, maxCusps: 0 };
  // (straight on along A's line to the tangent point, then the one curve)
  const tangent = () => {
    const ax = Math.sin(A.yaw), az = Math.cos(A.yaw), bx = Math.sin(B.yaw), bz = Math.cos(B.yaw);
    const cr = ax * bz - az * bx, th = Math.abs(angleDiff(A.yaw, B.yaw));
    if (Math.abs(cr) <= 0.05) return null;
    // (how far along A's line it meets B's)
    const t = ((B.x - A.x) * bz - (B.z - A.z) * bx) / cr, start = t - rig.r * Math.tan(th / 2);
    for (const e of [0, -0.5, 0.5, -1, 1, -2]) {
      const d = start + e;
      if (d < 0.6 || d > t) continue;
      const S = { x: A.x + ax * d, z: A.z + az * d, yaw: A.yaw };
      if (!rig.fits(rig.veh, true, 'full', false)(S)) continue;
      const p = planPose(w, S, [B], rig, { ...o, quick: true });
      if (p?.exact) { p.legs.unshift({ p: [A.x, A.z, S.x, S.z], yaw: [A.yaw, A.yaw], rev: false, vmax: rig.vFwd, ev: [], len: d, san: true }); return p.legs; }
    }
    return null;
  };
  // reject 360°+ loop-the-loop detours (e.g. a tight corner turn swinging out into an adjacent pit)
  const sane = (legs: Chunk[] | undefined) => {
    if (!legs?.length) return null;
    let L = 0; for (const c of legs) L += c.len;
    return L <= Math.hypot(B.x - A.x, B.z - A.z) * 1.9 + 6 ? legs : null;
  };
  // (a turn at a junction: in its lane as long as it can, the shortest way swinging out early across the others)
  if (tangentFirst) { const l = sane(tangent() ?? undefined); if (l) return l; }
  const one = planPose(w, A, [B], rig, { ...o, quick: true });
  if (one?.exact) { const l = sane(one.legs); if (l) return l; }
  if (!tangentFirst) { const l = sane(tangent() ?? undefined); if (l) return l; }
  const p = planPose(w, A, [B], rig, { ...o, direct: true });
  return p?.exact ? sane(p.legs) : null;
}
/** How far car `v` on the street has to go before its front reaches a gateway where another vehicle turns (holds the
 *  gate's turn lock, gatewayRect), if it is heading for it along the street and not in it already; 99 if none. */
function gatewayGap(w: World, v: Vehicle): number {
  let gap = 99;
  for (const g of GATE_TILES) {
    const r = gatewayRect(g), l = r && w.locks.m[`gate:${g.i},${g.j}:turn`];
    if (!r || !l || !l.holders.length || l.holders.includes(v.id) || v.z < r.z0 || v.z > r.z1) continue;
    const hx = Math.sin(v.yaw);
    const d = hx > 0.7 ? r.x0 - v.x - v.halfL : hx < -0.7 ? v.x - r.x1 - v.halfL : 99;
    // (one already nosing in goes on through: it was there before the turn was begun, gatewayBusy)
    if (d >= -0.5) gap = Math.min(gap, Math.max(0, d));
  }
  return gap;
}
/** Oriented-box overlap check between vehicle A at pose `a` and vehicle B at pose `b`, grown by `m` m. */
export function boxesOverlap(a: Pose, aL: number, aR: number, aW: number, b: Pose, bL: number, bR: number, bW: number, m: number): boolean {
  const maxR = Math.max(aL, aR) + Math.max(bL, bR) + aW + bW + m * 2;
  if (Math.hypot(a.x - b.x, a.z - b.z) > maxR) return false;
  const afx = Math.sin(a.yaw), afz = Math.cos(a.yaw), bfx = Math.sin(b.yaw), bfz = Math.cos(b.yaw);
  const aOff = (aL - aR) / 2, aHL = (aL + aR) / 2 + m, aHW = aW + m;
  const bOff = (bL - bR) / 2, bHL = (bL + bR) / 2 + m, bHW = bW + m;
  const ax = a.x + afx * aOff, az = a.z + afz * aOff, bx = b.x + bfx * bOff, bz = b.z + bfz * bOff;
  const dx = bx - ax, dz = bz - az;
  const axes: [number, number][] = [[afx, afz], [afz, -afx], [bfx, bfz], [bfz, -bfx]];
  for (const [ux, uz] of axes) {
    const dist = Math.abs(dx * ux + dz * uz);
    const rA = aHL * Math.abs(afx * ux + afz * uz) + aHW * Math.abs(afz * ux - afx * uz);
    const rB = bHL * Math.abs(bfx * ux + bfz * uz) + bHW * Math.abs(bfz * ux - bfx * uz);
    if (dist > rA + rB) return false;
  }
  return true;
}
/** Sample poses along vehicle `v`'s route from chunk `c0` / arc `s0` until it releases lock `key` (or leaves gateway). */
function turnSweep(v: Vehicle, key: string, fromNow: boolean): Pose[] {
  const out: Pose[] = [];
  let ci = fromNow ? v.ci : Math.max(0, v.ci);
  let started = fromNow;
  for (; ci < v.route.length; ci++) {
    const ch = v.route[ci];
    if (!started) {
      if (ch.ev.some((e) => e.acq === key && !e.done) || ch.ev.some((e) => e.rel === key && !e.done)) started = true;
      else continue;
    }
    const P = ch.p, n = P.length / 2;
    let sStart = fromNow && ci === v.ci ? Math.max(0, (ch.yaw ? ch.s : v.cs) ?? 0) : 0;
    if (!fromNow) { const ae = ch.ev.find((e) => e.acq === key && !e.done); if (ae) sStart = Math.max(sStart, ae.s); }
    const re = ch.ev.find((e) => e.rel === key && !e.done);
    const sEnd = re ? re.s : ch.len;
    let acc = 0, lastS = -99;
    for (let k = 0; k < n; k++) {
      if (k > 0) acc += Math.hypot(P[k * 2] - P[(k - 1) * 2], P[k * 2 + 1] - P[(k - 1) * 2 + 1]);
      if (acc + 0.01 < sStart || acc - 0.01 > sEnd) continue;
      if (acc - lastS < 1.4 && k < n - 1) continue;
      lastS = acc;
      let yaw = ch.yaw ? ch.yaw[k] : 0;
      if (!ch.yaw) {
        const k1 = k + 1 < n ? k + 1 : Math.max(0, k - 1), k0 = k + 1 < n ? k : Math.max(0, k - 1);
        const dx = P[k1 * 2] - P[k0 * 2], dz = P[k1 * 2 + 1] - P[k0 * 2 + 1];
        yaw = dx || dz ? Math.atan2(dx, dz) : v.yaw;
      }
      out.push({ x: P[k * 2], z: P[k * 2 + 1], yaw });
    }
    if (re) break;
  }
  if (!out.length && fromNow) out.push({ x: v.x, z: v.z, yaw: v.yaw });
  return out;
}
/** Whether vehicle `v`'s planned turn through gate `key` overlaps any current holder's remaining sweep (T26). */
function gateTurnConflict(w: World, key: string, v: Vehicle): boolean {
  const l = w.locks.m[key];
  if (!l || !l.holders.length) return false;
  const mine = turnSweep(v, key, false);
  if (!mine.length) return true;
  const vR = v.rearExtent();
  for (const hid of l.holders) {
    if (hid === v.id) continue;
    const h = w.ent(hid);
    if (!(h instanceof Vehicle) || h.removed) continue;
    const theirs = turnSweep(h, key, true);
    const hR = h.rearExtent();
    for (const a of mine) for (const b of theirs) {
      if (boxesOverlap(a, v.halfL, vR, v.halfW, b, h.halfL, hR, h.halfW, 0.1)) return true;
    }
  }
  return false;
}
/** Whether a car is in gateway `key` (a gate's turn lock, gatewayRect) or heading for it too close to pull up short. */
export function gatewayBusy(w: World, key: string, v: Vehicle): boolean {
  const g = GATE_TILES.find((q) => key === `gate:${q.i},${q.j}:turn`), r = g && gatewayRect(g);
  if (!r) return false;
  const hv = Math.sin(v.yaw);
  for (const e of w.list) {
    if (e.kind !== 'car' || e.removed || e === v || e.z < r.z0 || e.z > r.z1) continue;
    const c = e as Vehicle, hx = Math.sin(c.yaw), stop = (c.speed * c.speed) / (2 * c.decel) + 2 + c.halfL;
    // a car queued behind it in its own lane never holds it back: that car waits for it (the two would wait on each
    // other, docs/TRAFFIC.md P6); one ahead of it, between it and the gate, does — it is behind that one anyway
    if (Math.abs(c.z - v.z) < 1.5 && hx * hv > 0.7 && (v.x - c.x) * hx > 0) continue;
    if (c.x >= r.x0 - c.halfL && c.x <= r.x1 + c.halfL) return true;
    // (one outside it on its way to it, too close to stop short)
    if ((hx > 0.7 && c.x < r.x0 && r.x0 - c.x < stop) || (hx < -0.7 && c.x > r.x1 && c.x - r.x1 < stop)) return true;
  }
  return false;
}
/** A turn in at a gate or out of it (Vehicle.gateTurn), or at a junction or corner of the site roads (juncTurn): over
 *  road tiles k0..k1, its legs; `wait`: how far along them it waits for the gateway (its lock), going out; < 0: at
 *  their start. `junc`: the junction's tile index along the way (a turn at a junction). */
interface GateTurn { k0: number; k1: number; legs: Chunk[]; wait: number; junc?: number }
/** The way out of a bay beside the road (Zone exit), for addRoad to lay down ahead of the road's: its points after the
 *  one it stands at, and the locks to hand back at the `clear`th (as it is clear of the way in: the lane, its loading
 *  slot, the zone's place). */
interface RoadExit { pts: V2[]; clear: number; rels: string[]; inner?: boolean }
/** The zone at the end of the road's way, for addRoad: the locks to take on the way into it (its place there, or its
 *  holding bay's) — at the end of the road, or, its way in setting off just past a junction, short of the junction
 *  (never waited for standing in it); and, a bay beside the road (`pose`), to drive straight into from a junction it
 *  turns at just before its way in. */
interface RoadEntry { zone: string; pose?: Pose; ev: Omit<LockEv, 's'>[] }
/** Half the length and width of a bay beside the road (a zone with no area of its own, about its ZoneDef.pose): the
 *  longest vehicle standing in one (a flatbed, 10 m) and a little. */
const BAY_HL = 5.4, BAY_HW = 1.45;
/** Rig `rig` with vehicle `v`'s body kept off the bays beside the road (where vehicles stand to work) other than those
 *  of zones `own` (where it is going, or leaving): a turn at a junction swept over one is no way to go. */
function offBays(rig: PoseRig, v: Vehicle, own: string[]): PoseRig {
  const bays: { x: number; z: number; bx: number; bz: number; hl: number }[] = [];
  for (const z of ZONES) {
    if (z.inner || own.includes(z.id)) continue;
    bays.push({ x: z.pose.x, z: z.pose.z, bx: Math.sin(z.pose.yaw), bz: Math.cos(z.pose.yaw), hl: BAY_HL });
    const e0 = z.entries[0];
    if (z.holdLock && e0?.hold !== undefined && e0.hold > 0) {
      const hp = e0.pts[e0.hold], prev = e0.pts[e0.hold - 1];
      const dx = hp.x - prev.x, dz = hp.z - prev.z, L = Math.hypot(dx, dz) || 1;
      // mixer holding bays hold 8.8 m mixers (halfL 4.4), not 10 m flatbeds
      bays.push({ x: hp.x, z: hp.z, bx: dx / L, bz: dz / L, hl: 4.5 });
    }
  }
  const rear = v.rearExtent() - 0.2, front = v.halfL - 0.2, n = Math.ceil((rear + front) / 0.5), hw = v.halfW - 0.1;
  const keep = (p: Pose) => {
    const fx = Math.sin(p.yaw), fz = Math.cos(p.yaw);
    for (let bi = 0; bi < bays.length; bi++) {
      const b = bays[bi];
      if (Math.abs(p.x - b.x) + Math.abs(p.z - b.z) > rear + front + b.hl + BAY_HW + 2) continue;
      for (let k = 0; k <= n; k++) for (let qi = 0; qi < 3; qi++) {
        // (across the body: −hw, 0, hw, in that order)
        const q = qi === 0 ? -hw : qi === 1 ? 0 : hw;
        const sa = -rear + ((rear + front) * k) / n, dx = p.x + fx * sa + fz * q - b.x, dz = p.z + fz * sa - fx * q - b.z;
        if (Math.abs(dx * b.bx + dz * b.bz) < b.hl && Math.abs(dx * b.bz - dz * b.bx) < BAY_HW) return false;
      }
    }
    return true;
  };
  // (the bays never move: which it keeps off names all this adds to its checks, PoseRig.memo)
  return { ...rig, fits: (m, road, nose, goal) => { const f = rig.fits(m, road, nose, goal); return (p) => f(p) && keep(p); }, memo: rig.memo && { ...rig.memo, tag: `${rig.memo.tag}|off:${own.join(',')}` } };
}
/** Where along legs `legs` a vehicle reaching `out` metres past the middle of road tile (i, j) along heading `d` is (all of
 *  it out of the tile's junction, `out` its rear's reach and a margin): the leg and how far along it; the end of the
 *  last if never. Its lock is handed back there, not at the end of a turn running on a few tiles: one queued on there
 *  would hold it — the junction's way through shut by one standing clear of it (docs/TRAFFIC.md T19). */
function pastJunction(legs: Chunk[], i: number, j: number, d: number, out: number): { li: number; s: number } {
  const cx = tileCx(i), cz = tileCz(j);
  for (let q = 0; q < legs.length; q++) {
    const P = legs[q].p; let acc = 0;
    for (let m = 0; m < P.length / 2; m++) {
      if (m > 0) acc += Math.hypot(P[m * 2] - P[m * 2 - 2], P[m * 2 + 1] - P[m * 2 - 1]);
      if ((P[m * 2] - cx) * DX[d] + (P[m * 2 + 1] - cz) * DZ[d] >= out) return { li: q, s: acc };
    }
  }
  return { li: legs.length - 1, s: legs[legs.length - 1].len };
}
/** Legs of a turn along the road (Chunk.yaw) split where they run straight (2 m or more) from where they curve, the
 *  straight at the site roads' speed: slowing for the curve only (Vehicle.drive slows down to a leg's speed by its
 *  start). */
function roadPace(legs: Chunk[]): Chunk[] {
  const out: Chunk[] = [];
  for (const c of legs) {
    const n = c.yaw ? c.yaw.length : 0;
    if (c.rev || n < 3) { out.push(c); continue; }
    // (runs of points, each straight on from the one before or not)
    const cuts: { a: number; b: number; straight: boolean }[] = [];
    for (let i = 1; i < n; i++) {
      const st = Math.abs(angleDiff(c.yaw![i], c.yaw![i - 1])) < 1e-3, last = cuts[cuts.length - 1];
      if (last && last.straight === st) last.b = i; else cuts.push({ a: i - 1, b: i, straight: st });
    }
    const len = (a: number, b: number) => { let L = 0; for (let i = a + 1; i <= b; i++) L += Math.hypot(c.p[i * 2] - c.p[i * 2 - 2], c.p[i * 2 + 1] - c.p[i * 2 - 1]); return L; };
    // (short straight runs go with the curve about them)
    const runs: { a: number; b: number; fast: boolean }[] = [];
    for (const r of cuts) {
      const fast = r.straight && len(r.a, r.b) >= 2, last = runs[runs.length - 1];
      if (last && last.fast === fast) last.b = r.b; else runs.push({ a: r.a, b: r.b, fast });
    }
    if (runs.length === 1 && !runs[0].fast) { out.push(c); continue; }
    let evs = c.ev;
    for (const r of runs) {
      const L = len(r.a, r.b);
      // (looked at again as it gets to it, Chunk.ahead: the manoeuvre's start only)
      out.push({ ...c, p: c.p.slice(r.a * 2, r.b * 2 + 2), yaw: c.yaw!.slice(r.a, r.b + 1), vmax: r.fast ? V_SITE : c.vmax, len: L, ev: evs.filter((e) => e.s <= L).map((e) => ({ ...e })), ahead: r.a === 0 ? c.ahead : undefined });
      evs = evs.filter((e) => e.s > L).map((e) => ({ ...e, s: e.s - L }));
    }
    out[out.length - 1].ev.push(...evs);
  }
  return out;
}
/** Whether vehicle `v` driving `legs` (Chunk.yaw) keeps `m` metres clear of every other vehicle standing still about it,
 *  their bodies as they stand (vehicleMask's capsules, checked against its middle line, are rounder and wider) — or,
 *  of one it stands closer to than that already (the forklift that unloaded it, at its side), no closer. */
function clearOfStill(w: World, v: Vehicle, legs: Chunk[], m: number): boolean {
  const others = w.list.filter((e) => e instanceof Vehicle && e !== v && !e.removed && e.active && !e.offsite && (e.arrived || Math.abs(e.speed) <= 0.3) && Math.hypot(e.x - v.x, e.z - v.z) < 40) as Vehicle[];
  const rear = v.rearExtent(), n = Math.ceil((rear + v.halfL) / 0.5);
  // (how near all of it at pose (x, z, yaw) comes to vehicle o's body)
  const gap = (o: Vehicle, x: number, z: number, yaw: number) => {
    const fx = Math.sin(yaw), fz = Math.cos(yaw), ox = Math.sin(o.yaw), oz = Math.cos(o.yaw);
    let g = Infinity;
    for (let k = 0; k <= n; k++) for (const q of [-v.halfW, 0, v.halfW]) {
      const sa = -rear + ((rear + v.halfL) * k) / n, dx = x + fx * sa + fz * q - o.x, dz = z + fz * sa - fx * q - o.z;
      const a = dx * ox + dz * oz, b = Math.abs(dx * oz - dz * ox);
      g = Math.min(g, Math.hypot(Math.max(0, -o.rearExtent() - a, a - o.halfL), Math.max(0, b - o.halfW)));
    }
    return g;
  };
  const need = others.map((o) => Math.min(m, gap(o, v.x, v.z, v.yaw) - 0.05));
  for (const c of legs) {
    if (!c.yaw) return false;
    for (let i = 0; i < c.yaw.length; i++) for (let k = 0; k < others.length; k++) if (gap(others[k], c.p[i * 2], c.p[i * 2 + 1], c.yaw[i]) < need[k]) return false;
  }
  return true;
}
/** The waits of a vehicle stopped on its route for a lock (lockWait) or a gate check: queuing, not stuck. */
const QUEUE_WAITS = new Set(['gateway', 'junction', 'queue', 'gate']);
/** A lock of the way itself (a junction, a street corner, the turn at the gate, a wide machine's stretch): held only
 *  while passing, so a long wait for one is a deadlock (DEADLOCK_FORCE). */
const wayLock = (key: string) => key.startsWith('junc:') || key.startsWith('cjunc:') || key.startsWith('wide:') || (key.startsWith('gate:') && key.endsWith(':turn'));
/** Sim seconds stopped for a lock of the way (or for a wide machine) before it goes through anyway (Vehicle.lockT), and
 *  stopped behind one queuing for a lock before it goes through that one: the last resort, never a deadlock for good
 *  (user 2026-12-11; docs/TRAFFIC.md P6, T28). 60 s is a quarter of a game hour. */
export const DEADLOCK_FORCE = 60, QUEUED_FORCE = 120;
/** What a vehicle waiting for lock `key` waits for (Entity.wait): the gateway at a gate, a junction, or its turn. */
const lockWait = (key: string) => key.endsWith(':turn') ? 'gateway' : (key.startsWith('junc:') || key.startsWith('cjunc:')) ? 'junction' : 'queue';
/** A junction or corner of the site roads at road tile (i, j): a site road tile with roads on three or four sides, or
 *  on two at right angles. One vehicle passes through it at a time (its lock `junc:i,j`, docs/TRAFFIC.md T19). */
export function siteJunction(w: World, i: number, j: number): boolean {
  if (w.roads.at(i, j) !== 2) return false;
  const n = [0, 1, 2, 3].filter((d) => w.roads.at(i + DX[d], j + DZ[d]));
  return n.length >= 3 || (n.length === 2 && ((n[0] + 2) & 3) !== n[1]);
}
/** A 4-way (or 3-way) intersection of city streets (excluding the gate driveway junction, which uses gate:turn):
 *  one vehicle passes through at a time (`cjunc:i,j`, docs/TRAFFIC.md T22). */
export function cityJunction(w: World, i: number, j: number): boolean {
  if (w.roads.at(i, j) !== 1) return false;
  const cityN = [0, 1, 2, 3].filter((d) => w.roads.at(i + DX[d], j + DZ[d]) === 1);
  return cityN.length >= 3 && !GATE_TILES.some((g) => Math.abs(g.i - i) + Math.abs(g.j - j) <= 2);
}
/** Straight site-road stretch between junctions that tile (i, j) belongs to (e.g. 'wide:12,30,x' for R4), or '' if
 *  not on a straight site-road tile. Wide tracked machines (halfW >= 1.55) reserve the stretch (docs/TRAFFIC.md T6). */
export function siteRoadSeg(w: World, i: number, j: number): string {
  if (w.roads.at(i, j) !== 2 || siteJunction(w, i, j)) return '';
  const hor = w.roads.at(i - 1, j) > 0 || w.roads.at(i + 1, j) > 0;
  let a = i, b = j;
  if (hor) { while (w.roads.at(a - 1, b) === 2 && !siteJunction(w, a - 1, b)) a--; return `wide:${a},${b},x`; }
  while (w.roads.at(a, b - 1) === 2 && !siteJunction(w, a, b - 1)) b--;
  return `wide:${a},${b},z`;
}
/** Whether a wide-machine lock `key` ('wide:i,j,x|z') has oncoming wheeled traffic already on that stretch, or one
 *  that has taken a junction (or the gate) to drive into it (LockEv.out) other than `via`, the one `v` comes into it
 *  through: it goes through first, the wide machine waits (docs/TRAFFIC.md T28). `dir`: the road direction `v` goes
 *  along it in (-1: its heading now). */
function wideSegBusy(w: World, key: string, v: Vehicle, dir = -1, via = v.nextJunc()): boolean {
  const fx = dir >= 0 ? DX[dir] : Math.sin(v.yaw), fz = dir >= 0 ? DZ[dir] : Math.cos(v.yaw);
  for (const e of w.list) {
    if (!(e instanceof Vehicle) || e === v || e.removed || !e.active || e.offsite || e.kind === 'car' || e.kind === 'towerCrane' || e.kind === 'hoist') continue;
    for (const h of e.held) if (h !== via && e.route.some((c) => c.ev.some((ev) => ev.acq === h && ev.out === key))) return true;
    const [ti, tj] = tileOf(e.x, e.z);
    if (siteRoadSeg(w, ti, tj) !== key) continue;
    // (not one held up by this wide machine itself, standing in its way on the road: that one waits for it, and gets
    // out of its way once the two hold each other up, the wheeled one aside or back — Vehicle.drive, T6)
    if (e.blocker === v.id && e.lastWait === 'traffic') continue;
    // oncoming (or stopped) vehicle on the stretch: wait for it to clear before entering wide
    const dot = Math.sin(e.yaw) * fx + Math.cos(e.yaw) * fz;
    if (dot < 0.2 || Math.abs(e.speed) < 0.1) return true;
  }
  return false;
}
/** A wide machine takes all the stretches of `ev.seg` at once, or none: each free of other wide machines and of
 *  oncoming traffic (wideSegBusy). Nothing is queued for: it waits where it is, holding none of them. (Not shared
 *  with one going the same way either: tried, two following each other closely ended in more pushing through.) */
function takeWide(w: World, ev: LockEv, v: Vehicle): boolean {
  const seg = ev.seg ?? [];
  for (const x of seg) {
    const l = w.locks.m[x.key];
    if (l && l.holders.some((id) => id !== v.id)) return false;
    if (wideSegBusy(w, x.key, v, x.dir, x.via)) return false;
  }
  for (const x of seg) { w.locks.acquire(x.key, v.id, 1); if (!v.held.includes(x.key)) v.held.push(x.key); }
  return true;
}
/** The road direction wide machine `h` goes along stretch `key` in (its reservation, LockEv.seg), or -1. */
function wideDir(h: Vehicle, key: string): number {
  for (const c of h.route) for (const ev of c.ev) for (const x of ev.seg ?? []) if (x.key === key) return x.dir;
  return -1;
}
/** Whether a wide machine holds stretch `key` going against road direction `d` (-1: heading fx, fz). */
function wideHeld(w: World, key: string, v: Vehicle, d: number, fx = 0, fz = 0): boolean {
  const l = w.locks.m[key];
  if (!l) return false;
  for (const id of l.holders) {
    const h = w.ent(id);
    if (id === v.id || !(h instanceof Vehicle)) continue;
    const hd = wideDir(h, key);
    if (hd >= 0) { if (d >= 0 ? hd !== d : DX[hd] * fx + DZ[hd] * fz < 0.3) return true; continue; }
    // (a reservation from before LockEv.seg: by its heading now)
    const ax = d >= 0 ? DX[d] : fx, az = d >= 0 ? DZ[d] : fz;
    if (Math.sin(h.yaw) * ax + Math.cos(h.yaw) * az < 0.3) return true;
  }
  return false;
}
/** Whether lock event `ev` (a junction, or the turn in at the gate) leads `v` into a site-road stretch (LockEv.out)
 *  that a wide machine has reserved to go along it the other way: it waits short of it, holding nothing the wide
 *  machine needs, rather than taking it and stopping in the junction (docs/TRAFFIC.md T28). */
function wideAgainst(w: World, ev: LockEv, v: Vehicle): boolean {
  return !!ev.out && wideHeld(w, ev.out, v, ev.od ?? 0);
}
/** Whether a wheeled vehicle heading along `v`'s next stretch would meet a wide machine that holds `wide:*` there. Not
 *  one that holds a junction: it took it with its way out not held against it (wideAgainst) and drives on out of it. */
function heldByWide(w: World, v: Vehicle): boolean {
  if (v.halfW >= 1.55 || v.tracked || v.kind === 'car') return false;
  if (v.held.some((k) => k.startsWith('junc:'))) return false;
  const ch = v.route[v.ci];
  if (!ch || ch.rev) return false;
  const fx = Math.sin(v.yaw), fz = Math.cos(v.yaw);
  // look 5 m ahead along our heading for a site-road stretch held by an oncoming wide machine
  const [ti, tj] = tileOf(v.x + fx * 5, v.z + fz * 5);
  const seg = siteRoadSeg(w, ti, tj);
  if (!seg) return false;
  // if we are already on that stretch, keep going (so we clear it rather than stopping inside)
  const [ci, cj] = tileOf(v.x, v.z);
  if (siteRoadSeg(w, ci, cj) === seg) return false;
  // only hold back if the wide machine goes along it toward us (or crosses our way)
  return wideHeld(w, seg, v, -1, fx, fz);
}
/** Whether a vehicle other than `v` stands (or creeps) in rect `r` ([x0, z0, x1, z1]: the way out of a junction it is
 *  to pass through, as far as it needs to stand clear of it, LockEv.clr): it would stop in the junction behind it.
 *  When `allSpeeds` is true (LockEv.clr2: the approach lane in front of a bay exiting into a junction), moving vehicles
 *  approaching along that lane also count so the exiting vehicle yields instead of stealing the junction ahead of them. */
function boxBusy(w: World, r: number[], v: Vehicle, allSpeeds = false): boolean {
  for (const e of w.list) {
    if (!(e instanceof Vehicle) || e === v || e.removed || !e.active || e.kind === 'car') continue;
    if (!allSpeeds && Math.abs(e.speed) > 1) continue;
    const fx = Math.sin(e.yaw), fz = Math.cos(e.yaw);
    if (allSpeeds && r.length >= 5 && Math.abs(e.speed) > 1) {
      const d = r[4];
      if (fx * DX[d] + fz * DZ[d] < 0.5) continue;
    }
    for (const a of [-e.rearExtent(), 0, e.halfL]) {
      const x = e.x + fx * a, z = e.z + fz * a;
      if (x >= r[0] && x <= r[2] && z >= r[1] && z <= r[3]) return true;
    }
  }
  return false;
}
/** Two legs belong to the same planned manoeuvre (Chunk.goal). */
const sameGoal = (a: number[] | undefined, b: number[]) => !!a && a.length === b.length && a.every((v, i) => v === b[i]);

/** `wait`: extra locks to take at the zone's hold point before its single-lane access (e.g. the
 *  excavator's loading slot, so a truck never goes down the ramp to queue behind another one). A target with a `yaw`
 *  is a pose, which a vehicle planning its poses in that zone (Vehicle.posesIn) arrives at lined up, backing in with
 *  `rev` (a dump truck to its loading spot); `down`: backing all the way down the zone's way in, turned round above
 *  (its way searched for from the holding bay). */
export type Dest = { zone: string; target?: { x: number; z: number; yaw?: number; rev?: boolean; down?: boolean }; wait?: string[] } | { port: string };

/** How Vehicle.poseLeg plans: arriving backing (`lastRev` true), forwards (false) or either; `fwd`: forwards all the
 *  way, never backing (a truck with a load on); `rev`: backing all the way, never turning round (a truck backing down
 *  a pit's ramp); `direct`: only in one go from where it starts; `quick`: so, and only in one of the shapes worked out
 *  at once, not searched for (a cheap first try); `ahead`: before the way is clear (vehicles about not looked at;
 *  Chunk.ahead). */
export interface PoseLegOpts { lastRev?: boolean; fwd?: boolean; rev?: boolean; direct?: boolean; quick?: boolean; ahead?: boolean; bays?: string[] }

/** Speed limits (m/s): city streets, site roads, off-road legs (a zone's way in or out, a site machine's way across the
 *  site: driving at it forward is what `merging` recognises as coming off the site onto a road), reversing. */
export const V_CITY = 10.5, V_SITE = 6.5, V_FREE = 3.2, V_REV = 1.7;
/** Driving forward on an off-road leg (a zone's way in or out), or along a road. */
/** Visitors that drive round the block to let someone by (Vehicle.goRound): they come and go, site machines stay. */
const ROUNDERS = new Set(['mixer', 'dumpTruck', 'flatbed']);
/** Seconds the one behind has been held up before a visitor queuing in its way goes round the block (after its own
 *  blockedBy chance at 4 s). */
const GO_ROUND_AFTER = 6;
const merging = (v: { route: Chunk[]; ci: number; held: string[] }) => {
  const c = v.route[v.ci];
  return !!c && !c.rev && (Math.abs(c.vmax - V_FREE) < 0.01 || (!!c.yaw && c.vmax < V_SITE - 0.01 && !v.held.some((k) => k.startsWith('junc:') || k.endsWith(':turn'))));
};
export const onRoad = (v: { route: Chunk[]; ci: number }) => { const c = v.route[v.ci]; return !!c && c.vmax >= V_SITE - 0.01; };

/** Over this many metres a way across the site eases into (and out of) the right-hand lane of a road it follows. */
const LANE_EASE = 3;
/**
 * A way across the site (`P`: Nav.find's points, its start first) kept to the right-hand lane where it runs along a
 * road (right-hand traffic, as Roads.toPoints lays out the trucks' routes): Nav.find's grid way knows no lanes, and a
 * site machine driving down the middle of a road, or on the left, meets the trucks nose to nose (docs/TRAFFIC.md).
 * Resampled every metre; where it follows a road tile's axis it moves across to that road's lane offset to the right
 * of the way it goes, easing in and out over LANE_EASE metres (none at either end). Where that would leave the ground
 * `ok` allows, less (half), or none.
 */
export function keepRight(w: World, P: V2[], ok: (x: number, z: number) => boolean): V2[] {
  const cum = [0];
  for (let k = 1; k < P.length; k++) cum.push(cum[k - 1] + Math.hypot(P[k].x - P[k - 1].x, P[k].z - P[k - 1].z));
  const L = cum[cum.length - 1];
  if (P.length < 2 || L < 2 * LANE_EASE) return P;
  const n = Math.ceil(L), S: { x: number; z: number; tx: number; tz: number }[] = [];
  for (let m = 0, k = 1; m <= n; m++) {
    const s = (m / n) * L;
    while (k < P.length - 1 && cum[k] < s) k++;
    const l = cum[k] - cum[k - 1] || 1, f = (s - cum[k - 1]) / l;
    const tx = (P[k].x - P[k - 1].x) / l, tz = (P[k].z - P[k - 1].z) / l;
    S.push({ x: P[k - 1].x + (P[k].x - P[k - 1].x) * f, z: P[k - 1].z + (P[k].z - P[k - 1].z) * f, tx, tz });
  }
  // how far across to the lane, at each sample: along a road tile's axis (within ~30°) to its lane offset off the
  // tile's centre line, to the right of the way it goes; elsewhere nothing
  const dx: number[] = [], dz: number[] = [];
  for (const p of S) {
    const [i, j] = tileOf(p.x, p.z), kind = w.roads.at(i, j);
    let ex = 0, ez = 0;
    if (kind) {
      const off = laneOffsetFor(kind);
      const ew = !!(w.roads.at(i - 1, j) || w.roads.at(i + 1, j)), ns = !!(w.roads.at(i, j - 1) || w.roads.at(i, j + 1));
      if (ew && Math.abs(p.tx) > 1.7 * Math.abs(p.tz)) ez = tileCz(j) + Math.sign(p.tx) * off - p.z;
      else if (ns && Math.abs(p.tz) > 1.7 * Math.abs(p.tx)) ex = tileCx(i) - Math.sign(p.tz) * off - p.x;
    }
    dx.push(ex); dz.push(ez);
  }
  const out: V2[] = [];
  for (let m = 0; m <= n; m++) {
    let sx = 0, sz = 0, c = 0;
    for (let q = Math.max(0, m - LANE_EASE); q <= Math.min(n, m + LANE_EASE); q++) { sx += dx[q]; sz += dz[q]; c++; }
    const s = (m / n) * L, ease = Math.min(1, s / LANE_EASE, (L - s) / LANE_EASE);
    const p = S[m];
    let q = p as V2;
    for (const f of [1, 0.5]) {
      const x = p.x + (sx / c) * ease * f, z = p.z + (sz / c) * ease * f;
      if (ok(x, z)) { q = { x, z }; break; }
    }
    out.push({ x: q.x, z: q.z });
  }
  return out;
}

/** On a single off-road leg (a bulldozer's or roller's way across the site) held up by a vehicle: the same way to its
 *  end planned again round the vehicles about, if there is one (`go`: that machine's own offroad). */
export function rerouteOffroad(w: World, self: Vehicle, cls: 1 | 2, go: (x: number, z: number) => void): boolean {
  const ch = self.route[self.ci];
  if (!ch || ch.rev || self.route.length !== self.ci + 1) return false;
  const x = ch.p[ch.p.length - 2], z = ch.p[ch.p.length - 1], m = vehicleMask(w, self, false, 60);
  if (!m || !w.nav.find(self.x, self.z, x, z, cls, 14000, m)) return false;
  // (still bound for the zone it set off for: the way round ends where this leg did)
  const dz = self.destZone;
  go(x, z);
  self.destZone = dz;
  w.stats.count('machineReroute');
  return true;
}
/** The other vehicles on site within `r` m of `self` (with `still`, only those standing still: arrived, or stopped), as
 *  Nav.bodyMask cells for `self` to route round, all but `except`; undefined if there are none. */
export function vehicleMask(w: World, self: Vehicle, still: boolean, r: number, except = 0): Uint8Array | undefined {
  const bodies: { ax: number; az: number; bx: number; bz: number; r: number }[] = [];
  for (const e of w.list) {
    if (!(e instanceof Vehicle) || e === self || (except && e.id === except) || e.removed || !e.active || e.offsite || Math.hypot(e.x - self.x, e.z - self.z) > r) continue;
    if (still && !e.arrived && Math.abs(e.speed) > 0.3) continue;
    const fx = Math.sin(e.yaw), fz = Math.cos(e.yaw), hl = Math.max(0, e.halfL - e.halfW), rear = Math.max(0, e.rearExtent() - e.halfW);
    bodies.push({ ax: e.x - fx * rear, az: e.z - fz * rear, bx: e.x + fx * hl, bz: e.z + fz * hl, r: e.halfW });
  }
  return bodies.length ? w.nav.bodyMask(bodies, self.halfW) : undefined;
}

class RouteBuilder {
  chunks: Chunk[] = [];
  cur: Chunk | null = null;
  lastX: number; lastZ: number;
  constructor(x: number, z: number) { this.lastX = x; this.lastZ = z; }
  private open(rev: boolean, vmax: number) {
    if (this.cur && !this.cur.yaw && this.cur.rev === rev && this.cur.vmax === vmax) return;
    this.cur = { p: [this.lastX, this.lastZ], rev, vmax, ev: [], len: 0 };
    this.chunks.push(this.cur);
  }
  /** A planned manoeuvre's legs (Chunk.yaw), from where the route has got to. Events waiting at a leg not yet driven
   *  (a lock to take before setting off) go to the start of the first; events after it, to the end of the last. */
  addRail(legs: Chunk[]) {
    if (!legs.length) return;
    if (this.cur && !this.cur.yaw && this.cur.p.length === 2 && this.chunks[this.chunks.length - 1] === this.cur) {
      for (const ev of this.cur.ev) legs[0].ev.push({ ...ev, s: 0 });
      this.chunks.pop();
    }
    for (const c of legs) this.chunks.push(c);
    const last = legs[legs.length - 1];
    this.cur = last; this.lastX = last.p[last.p.length - 2]; this.lastZ = last.p[last.p.length - 1];
  }
  add(x: number, z: number, rev: boolean, vmax: number) {
    if (Math.hypot(x - this.lastX, z - this.lastZ) < 0.6) return;
    this.open(rev, vmax);
    const c = this.cur!;
    c.len += Math.hypot(x - this.lastX, z - this.lastZ);
    c.p.push(x, z);
    this.lastX = x; this.lastZ = z;
  }
  addPts(pts: V2[], rev: boolean, vmax: number) { for (const p of pts) this.add(p.x, p.z, rev, vmax); }
  /** Event at the current end of the route (offset may be negative). */
  event(ev: Omit<LockEv, 's'>, offset = 0, rev = false, vmax = V_FREE) {
    if (!this.cur) this.open(rev, vmax);
    this.cur!.ev.push({ ...ev, s: Math.max(0, this.cur!.len + offset) });
  }
}

export class Vehicle extends Entity {
  route: Chunk[] = [];
  ci = 0; si = 0; cs = 0;
  arrived = true;
  zoneId = '';
  rti = 0; rtj = 0; rdir = 0;
  maxV = 7; accel = 1.3; decel = 3; turnR = 6.5; pivot = 0.06; wheelR = 0.5; wheelBase = 4;
  held: string[] = [];
  holdT = 0;
  blockT = 0; blocker = 0; ghostT = 0;
  /** Sim seconds stopped for a lock of the way, or for a wide machine (DEADLOCK_FORCE). */
  lockT = 0;
  /** Gone round `rrBy` (blockedBy) `rrN` times since it was held up by it at (rrX, rrZ). */
  rrBy = 0; rrN = 0; rrX = 0; rrZ = 0;
  ignoreId = 0;
  dock: { x: number; z: number; yaw: number } | null = null;
  destZone = '';
  destPort = '';
  /** Where its last Vehicle.plan was for (to plan the same trip again round something that stopped in its way). */
  lastDest: Dest | null = null;
  /** Going round the block (goRound) to let this vehicle by, since game minute roundSince; 0 once back in at the gate. */
  roundFor = 0; roundSince = 0;
  offsite = false; offT = 0;
  tracked = false;
  navCls: 0 | 1 | 2 = 1;
  /** Visiting vehicles (trucks) respect zone capacity; resident machines don't. */
  zoneLocks = true;
  moveDir = 1;
  steer = 0;
  /** Tightest turning radius it steers at (m, at its centre), at any speed, never turning while standing still: a
   *  wheeled machine whose manoeuvres are planned as such (src/sim/maneuver.ts). 0: the older allowance of a
   *  tighter radius off the road plus some turning on the spot. */
  steerR = 0;
  lastWait = '';
  kturn = 0; kcool = 0; kax = 0; kaz = 0;
  leaving = false; departT = 0;
  /** Hourly rent runs from this sim time (the minimum rental before it is prepaid on hire). */
  rentFrom = 0;
  orbKey = ''; orbBest = -1e9; orbSpin = 0;   // livelock (orbiting) guard

  /**
   * Someone has been held up behind it for a couple of seconds while it stands still (Vehicle.drive). A visitor queuing
   * on a site road for its place (a mixer for the pump's mixer bay, a truck for the stockpile) drives on, out of the
   * gate and once round the block, and comes back to queue again (goRound) — unless the one behind is queuing for the
   * same place, when it only waits its turn. It goes only once the one behind has had its own chance to get round it
   * (Vehicle.blockedBy, at 4 s) and is still held up: a lap takes the best part of half an hour, a pour waits for it.
   */
  override makeWay(w: World, by: Entity) {
    if (!ROUNDERS.has(this.kind) || this.roundFor || this.offsite || !this.active || this.leaving || this.lastWait !== 'queue' || Math.abs(this.speed) > 0.05) return;
    // (not for someone on foot: they go round it)
    if (!(by instanceof Vehicle) || by.blockT < GO_ROUND_AFTER) return;
    // (queuing on the road part of its route: one waiting in a holding bay, off the road on its way into a zone, is
    // where it should wait — even if a corner of it is over the road while it settles there)
    const mine = this.pendingAcq();
    if (!mine || by.pendingAcq() === mine || !onRoad(this) || !this.overlapsRoad(w)) return;
    this.goRound(w, by);
  }
  /** The next lock its route still has to take (the one it queues for when held at it), or ''. */
  pendingAcq(): string {
    return this.pendingEv()?.acq ?? '';
  }
  /** The next lock event on the route not yet done. */
  pendingEv(): LockEv | null {
    for (let c = this.ci; c < this.route.length; c++) for (const ev of this.route[c].ev) if (ev.acq && !ev.done) return ev;
    return null;
  }
  /** Whether what this vehicle waits for at lock event `ev` (or, `ev` null, the wide machine it stopped short of the
   *  stretch ahead for, heldByWide) stands still: every other holder of the lock (of a wide machine's stretches, and
   *  whatever is on them), the wide machine with its way out reserved against it, whatever stands in its way out. Only
   *  then is the wait counted toward the last resort (lockT): waiting for a slow machine to go its way is no deadlock,
   *  and going on anyway would only meet it head on. Counted always on a city street. */
  private wayStill(w: World, ev: LockEv | null): boolean {
    // (on a street, though, it holds up the city's traffic behind it: counted all the same)
    { const [ti, tj] = tileOf(this.x, this.z); if (w.roads.at(ti, tj) === 1) return true; }
    const moving = (id: number) => { const e = w.ent(id); return e instanceof Vehicle && !e.removed && Math.abs(e.speed) > 0.3; };
    const heldBy = (key: string) => w.locks.m[key]?.holders.some((id) => id !== this.id && moving(id)) ?? false;
    if (!ev) {
      const [ti, tj] = tileOf(this.x + Math.sin(this.yaw) * 5, this.z + Math.cos(this.yaw) * 5);
      const seg = siteRoadSeg(w, ti, tj);
      return !seg || !heldBy(seg);
    }
    for (const k of ev.seg ? ev.seg.map((x) => x.key) : [ev.acq!]) if (heldBy(k)) return false;
    if (ev.out && heldBy(ev.out)) return false;
    for (const e of w.list) {
      if (!(e instanceof Vehicle) || e === this || e.removed || !e.active || e.kind === 'car' || !moving(e.id)) continue;
      const [ti, tj] = tileOf(e.x, e.z);
      if (ev.seg && ev.seg.some((x) => x.key === siteRoadSeg(w, ti, tj))) return false;
    }
    return true;
  }
  /**
   * Take lock event `ev`'s lock (or, a wide machine's stretches, all of them: takeWide) if it may be taken now: a turn
   * in at the gate or out of it only with no street traffic in the gateway or too close to stop short; into a junction
   * only with room to stand clear of it on the far side (LockEv.clr) and its way out not reserved by a wide machine
   * coming the other way (wideAgainst). One that may not take a junction for its own reasons leaves its queue, so as
   * not to hold up one behind it whose way is clear. Waited for too long (lockT, DEADLOCK_FORCE), a lock of the way is
   * taken regardless, and it goes through whatever stands in its way. `checks`: false for a leg planned ahead, whose
   * start takes its locks as they stand.
   */
  private takeLock(w: World, ev: LockEv, checks = true): boolean {
    const key = ev.acq!;
    if (this.lockT > DEADLOCK_FORCE && wayLock(key)) {
      for (const k of ev.seg ? ev.seg.map((x) => x.key) : [key]) { w.locks.force(k, this.id); if (!this.held.includes(k)) this.held.push(k); }
      this.ghostT = 3.5; this.lockT = 0; w.stats.count('deadlock'); w.stats.count('forceWay');
      return true;
    }
    if (ev.seg) return takeWide(w, ev, this);
    const may = !checks ? !wideAgainst(w, ev, this) : (!key.endsWith(':turn') || (!gatewayBusy(w, key, this) && !gateTurnConflict(w, key, this)))
      && (!key.startsWith('wide:') || !wideSegBusy(w, key, this))
      && (!ev.clr || !boxBusy(w, ev.clr, this)) && (!ev.clr2 || !boxBusy(w, ev.clr2, this, true)) && !wideAgainst(w, ev, this);
    if (!may) { if (key.startsWith('junc:')) w.locks.unqueue(key, this.id); return false; }
    return w.locks.acquire(key, this.id, ev.cap ?? 1);
  }
  /** A short leg `leg` to drive first, aside or back out of another's way. Partway along a planned manoeuvre, that
   *  manoeuvre starts afresh from wherever the leg leaves it (Chunk.s cleared: looked at again, and planned again from
   *  there if it stands off its start, as on starting one), not on along it from where it was (docs/TRAFFIC.md T28). */
  protected makeRoom(leg: Chunk) {
    const cur = this.route[this.ci];
    if (cur?.yaw && cur.s !== undefined) { delete cur.s; delete cur.off; }
    this.route.splice(this.ci, 0, leg);
  }
  /** The next site junction lock its route still has to take, or ''. */
  nextJunc(): string {
    for (let c = this.ci; c < this.route.length; c++) for (const ev of this.route[c].ev) if (ev.acq && !ev.done && ev.acq.startsWith('junc:')) return ev.acq;
    return '';
  }
  /**
   * Off the site and once round the streets outside it (layout ROUND_THE_BLOCK: clockwise, right turns only), then
   * back in at the gate for the same trip (docs/TRAFFIC.md 場外繞行). It drives on along the site roads to the gate,
   * never turning round in the road. Returns false (and changes nothing) when there is no such way.
   */
  goRound(w: World, by: Entity): boolean {
    const dest = this.lastDest;
    if (!dest || !('zone' in dest) || this.zoneId) return false;
    if (!this.roadVia(w, this.rti, this.rtj, this.rdir, ROUND_THE_BLOCK, ROUND_THE_BLOCK[3][0], ROUND_THE_BLOCK[3][1], -1)) return false;
    if (!this.plan(w, JSON.parse(JSON.stringify(dest)) as Dest, ROUND_THE_BLOCK)) return false;
    this.roundFor = by.id; this.roundSince = w.gm; this.blockT = 0;
    w.stats.count('goRound');
    return true;
  }
  /**
   * Road tiles from (si, sj) heading sdir, through each `via` tile (entered on its heading) to (gi, gj) entered on gd
   * (-1: any); with via points it never turns round in the road. Null if there is no such way.
   */
  private roadVia(w: World, si: number, sj: number, sdir: number, via: readonly (readonly [number, number, number])[], gi: number, gj: number, gd: number, noUturn = false): [number, number][] | null {
    if (!via.length) return (noUturn ? w.roads.find(si, sj, sdir, gi, gj, gd, false, true) : null) ?? w.roads.find(si, sj, sdir, gi, gj, gd);
    let out: [number, number][] = [], ci = si, cj = sj, cd = sdir;
    for (const [vi, vj, vd] of [...via, [gi, gj, gd] as const]) {
      const seg = w.roads.find(ci, cj, cd, vi, vj, vd, false, true);
      if (!seg) return null;
      out = out.length ? out.concat(seg.slice(1)) : seg;
      ci = vi; cj = vj; cd = vd >= 0 ? vd : (seg.length > 1 ? dirOf(vi - seg[seg.length - 2][0], vj - seg[seg.length - 2][1]) : cd);
    }
    return out;
  }

  /** Off-hire: get ready to drive away (fold booms, lift outriggers). Returns true once road-ready. */
  packUp(_w: World, _dt: number): boolean { return true; }
  /** Off-hire lifecycle: pack up on the spot, then drive out to the edge of the map (removed there). */
  offHireStep(w: World, dt: number) {
    this.taskId = 0;
    if (!this.packUp(w, dt)) { this.setState('packing'); this.wait = ''; return; }
    if (!this.destPort) {
      this.departT -= dt;
      if (this.departT > 0) return;
      if (!this.plan(w, { port: 'WN' })) { this.wait = 'route'; this.departT = 2; return; }
      this.setState('leaving'); this.wait = '';
    }
    this.drive(w, dt);
  }

  /** Ground height for wheels. */
  groundY(w: World, x: number, z: number) { return w.groundY(x, z); }

  // ------------------------------------------------------------ driving
  /** Advance along the route. Returns true once arrived. */
  drive(w: World, dt: number): boolean {
    if (this.arrived) {
      this.lastWait = ''; this.blockT = 0;
      this.speed = Math.max(0, this.speed - this.decel * 2 * dt);
      if (this.dock) this.settleDock(dt);
      return true;
    }
    const ch = this.route[this.ci];
    if (!ch) { this.finishRoute(w); return true; }
    if (!ch.san && this.si === 0 && ch.ev.length === 0) sanitizeChunk(ch, this.x, this.z);
    if (ch.yaw && ch.s === undefined) {
      if (ch.ahead) {
        // a manoeuvre planned ahead (Chunk.ahead): once the locks it waits for at its start are its own (it stands
        // still for them here), looked at again against the vehicles about now (the one it waited for gone), and
        // planned again from here only if one stands in its way (railClear)
        for (const ev of ch.ev) {
          if (!ev.acq || ev.done || ev.s > 0.5) continue;
          if (!this.takeLock(w, ev, false)) { this.speed = 0; this.wait = this.lastWait = 'queue'; if (wayLock(ev.acq) && this.wayStill(w, ev)) this.lockT += dt; return false; }
          if (!this.held.includes(ev.acq)) this.held.push(ev.acq);
          if (!ev.rel) ev.done = true;
        }
        ch.ahead = false;
        if (!this.railClear(w, this.goalLegs()) && this.replanManeuver(w)) return false;
      }
      // starting a planned manoeuvre: from where it stands now (normally its very start; pushed off it, the
      // vehicle may plan it again from here)
      const off = [this.x - ch.p[0], this.z - ch.p[1], angleDiff(ch.yaw[0], this.yaw)], [tolD, tolA] = this.railTolerance();
      if ((Math.hypot(off[0], off[1]) > tolD || Math.abs(off[2]) > tolA) && this.replanManeuver(w)) return false;
      ch.s = 0; ch.off = off;
    }
    const P = ch.p, n = P.length / 2;
    let acqS = Infinity;
    for (const ev of ch.ev) if (ev.acq && !ev.done && ev.s < acqS) acqS = ev.s;
    const hasPendingAcq = acqS < Infinity;
    const sCur = this.project(ch, acqS), cum = PROJ[0], segLen = PROJ[1];
    const remaining = ch.yaw ? ch.len - (ch.s ?? 0) : ch.len - sCur;
    const next = this.route[this.ci + 1];
    const stopAtEnd = !next || next.rev !== ch.rev;
    // lookahead target
    let Ld = clamp(Math.abs(this.speed) * 0.85 + 2.2, 2.2, 7.5);
    // pure pursuit: first path point ahead of the projection that is at least Ld away from us
    // (path lookups start at the current segment: walking the whole chunk from its first point for
    // every probe made path following the single most expensive part of a simulation step)
    let maxS = hasPendingAcq ? Math.max(sCur, acqS) : ch.len + (next && !stopAtEnd ? next.len : 0);
    // off-road pure pursuit corner guard (docs/TRAFFIC.md T16): clamp lookahead and decelerate before sharp
    // corners so fast off-road machines (wheel loader) stay on walkable cells instead of cutting inside across pit edges
    let cornerV = 99;
    if (!ch.yaw && !ch.rev && ch.vmax <= V_FREE + 0.01 && n >= 3) {
      let vs = cum + segLen;
      for (let k = this.si + 1; k < n - 1 && vs <= sCur + Ld + 5; k++) {
        const ax = P[(k - 1) * 2], az = P[(k - 1) * 2 + 1];
        const bx = P[k * 2], bz = P[k * 2 + 1];
        const cx = P[(k + 1) * 2], cz = P[(k + 1) * 2 + 1];
        const l1 = Math.hypot(bx - ax, bz - az), l2 = Math.hypot(cx - bx, cz - bz);
        if (l1 > 0.05 && l2 > 0.05) {
          let bend = Math.abs(angleDiff(Math.atan2(bx - ax, bz - az), Math.atan2(cx - bx, cz - bz)));
          if (bend > 0.35) {
            if (k + 2 < n && l2 < 3.0) {
              const dx = P[(k + 2) * 2], dz = P[(k + 2) * 2 + 1];
              if (Math.hypot(dx - cx, dz - cz) > 0.05) {
                bend += Math.abs(angleDiff(Math.atan2(cx - bx, cz - bz), Math.atan2(dx - cx, dz - cz)));
              }
            }
            const dist = Math.max(0, vs - sCur);
            const vc = clamp(2.1 - bend * 0.8, 0.85, 2.0);
            cornerV = Math.min(cornerV, Math.sqrt(vc * vc + 2 * this.decel * 0.6 * Math.max(0, dist - 0.8)));
            if (dist < Ld + 1.5) {
              maxS = Math.min(maxS, vs + 0.4);
              Ld = Math.min(Ld, Math.max(1.6, dist + 0.4));
            }
            break;
          }
        }
        vs += l2;
      }
    }
    const nxt = !hasPendingAcq && next && !stopAtEnd ? next : undefined;
    const tp = this.aimAt(ch, sCur, cum, Ld, maxS, nxt);
    const rev = ch.rev;
    const desired = rev ? Math.atan2(this.x - tp.x, this.z - tp.z) : Math.atan2(tp.x - this.x, tp.z - this.z);
    const err = angleDiff(this.yaw, desired);
    const ae = Math.abs(err);
    // speed target
    let vT = Math.min(ch.vmax, this.maxV, rev ? V_REV : 99, cornerV);
    const stopDist = stopAtEnd ? remaining : remaining + 12;
    vT = Math.min(vT, Math.sqrt(2 * this.decel * 0.6 * Math.max(0, stopDist - (ch.yaw ? 0.02 : 0.25))) + (stopAtEnd ? 0.15 : 0));
    // (down to the next leg's speed by its start, where that is a planned manoeuvre's — driven along exactly, a turn is
    // not to be come into at the road's speed)
    if (next?.yaw && !stopAtEnd && next.vmax < vT) vT = Math.min(vT, Math.sqrt(next.vmax * next.vmax + 2 * this.decel * 0.6 * Math.max(0, remaining)));
    if (ae > 0.5) vT = Math.min(vT, Math.max(1.1, 4.2 - ae * 2.6));
    if (ae > 1.4) vT = Math.min(vT, ch.vmax <= V_FREE + 0.01 ? 0.9 : 0.7);
    if (this.tracked && ae > 0.9) vT = Math.min(vT, 0.2); // crawlers pivot in place
    if (washingOut(this.x, this.z, this.yaw, rev ? -1 : 1)) vT = Math.min(vT, 1.4); // leaving: through the wheel wash at walking pace
    // three-point turn: target is behind us and we are slow -> back up while turning toward a fixed aim point
    if (false && !rev && !this.tracked && ae > 1.75 && this.kturn <= 0 && this.kcool <= 0 && this.speed < 1.6 && remaining > 3) {
      const aim = this.pointAt(ch, sCur + 7, next && !stopAtEnd ? next : undefined, this.si, cum);
      this.kturn = 8; this.kax = aim.x; this.kaz = aim.z;
    }
    let kt = false;
    let kerr = err;
    if (this.kturn > 0) {
      kerr = angleDiff(this.yaw, Math.atan2(this.kax - this.x, this.kaz - this.z));
      kt = true;
      if (Math.abs(kerr) < 0.5) { this.kturn = 0; this.kcool = 3; kt = false; }
    }
    let waitReason = '';
    // lock events
    for (const ev of ch.ev) {
      if (ev.done) continue;
      const d = ev.s - sCur;
      if (ev.rel && d <= 0) { this.releaseLock(w, ev.rel); if (!ev.acq) { ev.done = true; continue; } }
      if (ev.acq) {
        const look = Math.max(3.5, (this.speed * this.speed) / (2 * this.decel) + 2.5);
        if (d > look) continue;
        const ok = this.takeLock(w, ev);
        if (ok) {
          if (!this.held.includes(ev.acq)) this.held.push(ev.acq);
          if (ev.hold && ev.hold > 0) {
            vT = Math.min(vT, Math.sqrt(2 * this.decel * Math.max(0, d - 0.3)));
            if (d < 1.2 && this.speed < 0.4) { this.holdT += dt; waitReason = 'gate'; if (this.holdT >= ev.hold) { ev.done = true; this.holdT = 0; } }
          } else if (!ev.rel || d <= 0) ev.done = true;
        } else {
          vT = Math.min(vT, Math.sqrt(2 * this.decel * Math.max(0, d - 0.6)));
          waitReason = lockWait(ev.acq);
          break; // later locks must not be claimed before this one is granted
        }
      }
    }
    // (and the locks a little way into the next leg, when it runs on from this one with all of this one's taken: seen
    // and waited for from here, too late once on it to stop short of one at speed (docs/TRAFFIC.md T20) — in order,
    // as on this one; not a gate check, nor a lock handed over for another, nor those of a leg planned ahead, which
    // takes its own standing at its start)
    if (!waitReason && next && !stopAtEnd && !next.ahead && !ch.ev.some((ev) => ev.acq && !ev.done)) {
      const look = Math.max(3.5, (this.speed * this.speed) / (2 * this.decel) + 2.5);
      for (const ev of [...next.ev].sort((a, b) => a.s - b.s)) {
        if (ev.done || !ev.acq) continue;
        const d = remaining + ev.s;
        if (ev.rel || ev.hold || d > look) break;
        if (this.takeLock(w, ev)) {
          if (!this.held.includes(ev.acq)) this.held.push(ev.acq);
          ev.done = true;
        } else {
          vT = Math.min(vT, Math.sqrt(2 * this.decel * Math.max(0, d - 0.6)));
          waitReason = lockWait(ev.acq);
          break;
        }
      }
    }
    // the street's traffic: short of a gateway where one turns (gatewayRect)
    if (this.kind === 'car') {
      const d = gatewayGap(w, this);
      if (d < 40) { const lim = Math.sqrt(2 * this.decel * Math.max(0, d - 0.5)); if (lim < vT) { vT = lim; if (vT < 0.4 && !waitReason) waitReason = 'traffic'; } }
    }
    // yield short of a site-road stretch reserved by an oncoming wide machine (docs/TRAFFIC.md T6)
    let byWide = false;
    if (!waitReason && this.ghostT <= 0 && heldByWide(w, this)) { vT = 0; waitReason = 'traffic'; byWide = true; }
    // (stopped this long at a junction, the gate or for a wide machine, it is part of a deadlock no rule has broken:
    // the last resort, through — the next lock taken whatever stands in the way, a wide machine's stretch entered
    // anyway; docs/TRAFFIC.md T28)
    // (counted only while what it waits for stands still too, wayStill)
    if (Math.abs(this.speed) < 0.05 && (byWide || ((waitReason === 'junction' || waitReason === 'gateway' || waitReason === 'queue') && wayLock(this.pendingAcq())))) {
      if (this.wayStill(w, byWide ? null : this.pendingEv())) this.lockT += dt;
      if (byWide && this.lockT > DEADLOCK_FORCE) { this.ghostT = 3.5; this.lockT = 0; w.stats.count('deadlock'); w.stats.count('forceWay'); }
    } else this.lockT = 0;
    // traffic conflicts
    if (this.ghostT > 0) this.ghostT -= dt;
    else {
      const gap = w.traffic.gapAhead(w, this);
      if (gap < 40) {
        const lim = Math.sqrt(2 * this.decel * Math.max(0, gap - 1.0));
        if (lim < vT) { vT = lim; if (vT < 0.4 && !waitReason) waitReason = 'traffic'; }
      }
    }
    if (waitReason === 'traffic' && this.speed < 0.3) { if (this.heldUp(w, dt)) return false; }
    else if (waitReason !== 'traffic') this.blockT = 0;
    this.lastWait = waitReason;
    if (waitReason) this.wait = waitReason; else if (this.wait === 'traffic' || this.wait === 'queue' || this.wait === 'gate' || this.wait === 'gateway' || this.wait === 'junction') this.wait = '';
    // integrate speed
    if (this.speed < vT) this.speed = Math.min(vT, this.speed + this.accel * dt);
    else this.speed = Math.max(vT, this.speed - this.decel * 1.6 * dt);
    if (kt) { vT = Math.min(Math.max(vT, 1.2), 1.5); this.kturn -= this.speed * dt; if (this.kturn <= 0) this.kcool = 3; }
    else if (this.kcool > 0) this.kcool -= this.speed * dt;
    // steering
    let rate: number;
    const moveRev = rev || kt;
    const sgn = moveRev ? -1 : 1;
    if (ch.yaw) {
      // a planned manoeuvre: along it exactly at the speed set above (what it stood off its start fading out over
      // the first RAIL_FADE metres), steering as its arcs turn
      const s1 = Math.min(ch.len, (ch.s ?? 0) + this.speed * dt);
      ch.s = s1;
      const q = railAt(ch, s1), off = ch.off ?? [0, 0, 0], k = Math.max(0, 1 - s1 / RAIL_FADE);
      const yaw1 = wrapAngle(q.yaw + off[2] * k);
      rate = dt > 0 ? angleDiff(this.yaw, yaw1) / dt : 0;
      this.x = q.x + off[0] * k; this.z = q.z + off[1] * k; this.yaw = yaw1;
    } else {
      const offroad = ch.vmax <= V_FREE + 0.01 || rev;
      const maxRate = this.steerR > 0 ? Math.abs(this.speed) / this.steerR
        : Math.abs(this.speed) / (offroad ? Math.min(this.turnR, 2.6) : this.turnR) + (offroad ? Math.max(this.pivot, 0.22) : this.pivot);
      rate = clamp((kt ? kerr : err) * 2.4, -maxRate, maxRate);
      this.yaw = wrapAngle(this.yaw + rate * dt);
      this.x += Math.sin(this.yaw) * this.speed * sgn * dt;
      this.z += Math.cos(this.yaw) * this.speed * sgn * dt;
    }
    this.steer = clamp(Math.atan2(rate * this.wheelBase, Math.max(Math.abs(this.speed), 0.8)) * (moveRev ? -1 : 1), -0.6, 0.6);
    this.moveDir = sgn;
    this.y = this.groundY(w, this.x, this.z);
    if (this.j.length < 2) { this.j[0] = 0; this.j[1] = 0; }
    this.j[0] += (this.speed * sgn * dt) / this.wheelR;
    this.j[1] = this.steer;
    this.onTile(w);
    // livelock guard: a full turn of steering without advancing along the chunk means we are
    // orbiting a target inside our turning circle. Close to the end: accept it. Otherwise back
    // off a few metres (opposite to the current direction) and approach again.
    let forced = false;
    let orb = ORB.get(this);
    if (!orb || orb.ci !== this.ci || orb.n !== this.route.length || orb.len !== ch.len) {
      orb = { ci: this.ci, n: this.route.length, len: ch.len, key: `${this.ci}:${this.route.length}:${ch.len.toFixed(2)}` };
      ORB.set(this, orb);
    }
    const key = orb.key;
    if (key !== this.orbKey) { this.orbKey = key; this.orbBest = -1e9; this.orbSpin = 0; }
    if (sCur > this.orbBest + 0.5) { this.orbBest = sCur; this.orbSpin = 0; }
    else if (Math.abs(this.speed) > 0.2) this.orbSpin += Math.abs(rate) * dt;
    if (this.orbSpin > Math.PI * 2 && !kt) {
      this.orbSpin = 0; this.orbBest = -1e9;
      w.stats.count('orbit');
      const dEnd = Math.hypot(P[P.length - 2] - this.x, P[P.length - 1] - this.z);
      const badPark = this.destZone.startsWith('park') && (this.overlapsRoad(w) || Math.abs(angleDiff(this.yaw, zoneById.get(this.destZone)?.pose.yaw ?? this.yaw)) > 0.35);
      if (dEnd < Math.max(2.5, this.turnR * 1.6) && !hasPendingAcq && !badPark) forced = true; // circling just past the end: take it as reached
      else {
        const bx = this.x - Math.sin(this.yaw) * 4 * sgn, bz = this.z - Math.cos(this.yaw) * 4 * sgn;
        this.makeRoom({ p: [this.x, this.z, bx, bz], rev: !moveRev, vmax: V_FREE, ev: [], len: 4, san: true });
        this.si = 0;
        return false;
      }
    }
    // chunk end
    if (!hasPendingAcq && (remaining < (ch.yaw ? 1e-6 : 0.45) || forced) && !kt && (Math.abs(this.speed) < 0.3 || !stopAtEnd || forced)) {
      for (const ev of ch.ev) { if (ev.rel && !ev.done) this.releaseLock(w, ev.rel); }
      this.ci++; this.si = 0;
      if (this.ci >= this.route.length) { this.finishRoute(w); return true; }
    }
    return false;
  }

  /** City traffic (CityCar): `drive` cut down to what a car on the street does — along its leg at the road's speed,
   *  through the street junctions one at a time (`cjunc:`), short of a gateway where a site vehicle turns, behind the
   *  traffic ahead — looking about it only every CITY_LOOK steps, alternate cars on alternate steps
   *  (docs/PERFORMANCE.md S5). A look (cityLook) finds the point to steer for and how far on it must have stopped at
   *  the latest; in between, it steers for that point and brakes for that stop, less the way it has driven since. A
   *  manoeuvre or a reverse leg (a way round something in its way) is driven by `drive`. Returns true once arrived. */
  driveCity(w: World, dt: number, L: CityLook): boolean {
    const ch = this.route[this.ci];
    if (this.arrived || !ch || ch.yaw || ch.rev) { L.stop = -1; L.t = 0; return this.drive(w, dt); }
    if (!ch.san && this.si === 0 && ch.ev.length === 0) sanitizeChunk(ch, this.x, this.z);
    const next = this.route[this.ci + 1];
    const stopAtEnd = !next || next.rev !== ch.rev;
    L.t += dt;
    // (held short of a junction, it looks every step: the lock is taken as soon as it is free)
    const looks = L.stop < 0 || L.why !== '' || (w.tick + this.id) % CITY_LOOK === 0;
    if (looks) this.cityLook(w, ch, next, stopAtEnd, dt, L);
    else {
      const ds = this.speed * dt; this.cs += ds; L.stop = Math.max(0, L.stop - ds);
      // a junction's lock handed back as soon as it is through
      for (const ev of ch.ev) if (!ev.done && ev.rel && !ev.acq && ev.s <= this.cs) { this.releaseLock(w, ev.rel); ev.done = true; }
    }
    // speed target: drive's along a road leg, and the stop it saw (a junction, the gateway, the traffic ahead)
    const remaining = ch.len - this.cs;
    let vT = Math.min(ch.vmax, this.maxV);
    vT = Math.min(vT, Math.sqrt(2 * this.decel * 0.6 * Math.max(0, (stopAtEnd ? remaining : remaining + 12) - 0.25)) + (stopAtEnd ? 0.15 : 0));
    const err = angleDiff(this.yaw, Math.atan2(L.x - this.x, L.z - this.z)), ae = Math.abs(err);
    if (ae > 0.5) vT = Math.min(vT, Math.max(1.1, 4.2 - ae * 2.6));
    if (ae > 1.4) vT = Math.min(vT, ch.vmax <= V_FREE + 0.01 ? 0.9 : 0.7);
    let waitReason = L.why;
    const lim = Math.sqrt(2 * this.decel * L.stop);
    if (lim < vT) { vT = lim; if (vT < 0.4 && !waitReason) waitReason = 'traffic'; }
    if (looks) {
      if (waitReason === 'traffic' && this.speed < 0.3) { if (this.heldUp(w, L.t)) { L.stop = -1; L.t = 0; return false; } }
      else if (waitReason !== 'traffic') this.blockT = 0;
      L.t = 0;
    }
    this.lastWait = waitReason;
    if (waitReason) this.wait = waitReason; else if (this.wait === 'traffic' || this.wait === 'queue' || this.wait === 'gate' || this.wait === 'gateway' || this.wait === 'junction') this.wait = '';
    // speed and steering, as drive's along a road leg
    if (this.speed < vT) this.speed = Math.min(vT, this.speed + this.accel * dt);
    else this.speed = Math.max(vT, this.speed - this.decel * 1.6 * dt);
    const offroad = ch.vmax <= V_FREE + 0.01;
    const maxRate = this.steerR > 0 ? Math.abs(this.speed) / this.steerR
      : Math.abs(this.speed) / (offroad ? Math.min(this.turnR, 2.6) : this.turnR) + (offroad ? Math.max(this.pivot, 0.22) : this.pivot);
    const rate = clamp(err * 2.4, -maxRate, maxRate);
    this.yaw = wrapAngle(this.yaw + rate * dt);
    this.x += Math.sin(this.yaw) * this.speed * dt;
    this.z += Math.cos(this.yaw) * this.speed * dt;
    this.steer = clamp(Math.atan2(rate * this.wheelBase, Math.max(Math.abs(this.speed), 0.8)), -0.6, 0.6);
    this.moveDir = 1;
    this.y = this.groundY(w, this.x, this.z);
    if (this.j.length < 2) { this.j[0] = 0; this.j[1] = 0; }
    this.j[0] += (this.speed * dt) / this.wheelR;
    this.j[1] = this.steer;
    this.onTile(w);
    // the leg's end, as drive's
    if (remaining < 0.45 && (Math.abs(this.speed) < 0.3 || !stopAtEnd) && !ch.ev.some((ev) => ev.acq && !ev.done)) {
      for (const ev of ch.ev) { if (ev.rel && !ev.done) this.releaseLock(w, ev.rel); }
      this.ci++; this.si = 0; L.stop = -1;
      if (this.ci >= this.route.length) { this.finishRoute(w); return true; }
    }
    return false;
  }
  /** A city car's look about it (driveCity): where it is along its leg, the point to steer for (`L.x`, `L.z`), the
   *  street junctions' locks taken and handed back, and the nearest place it must stop short of (`L.stop`; `L.why`, a
   *  lock it was not given). Something new in its way is seen up to CITY_LOOK - 1 steps late: so much more room is
   *  kept, at the speed it goes (none standing). */
  private cityLook(w: World, ch: Chunk, next: Chunk | undefined, stopAtEnd: boolean, dt: number, L: CityLook) {
    let acqS = Infinity;
    for (const ev of ch.ev) if (ev.acq && !ev.done && ev.s < acqS) acqS = ev.s;
    const hasPendingAcq = acqS < Infinity;
    const sCur = this.project(ch, acqS), cum = PROJ[0];
    const remaining = ch.len - sCur;
    const Ld = clamp(Math.abs(this.speed) * 0.85 + 2.2, 2.2, 7.5);
    const maxS = hasPendingAcq ? Math.max(sCur, acqS) : ch.len + (next && !stopAtEnd ? next.len : 0);
    const tp = this.aimAt(ch, sCur, cum, Ld, maxS, !hasPendingAcq && next && !stopAtEnd ? next : undefined);
    L.x = tp.x; L.z = tp.z;
    const late = (CITY_LOOK - 1) * Math.abs(this.speed) * dt;
    const look = Math.max(3.5, (this.speed * this.speed) / (2 * this.decel) + 2.5) + late;
    const mayTake = (ev: LockEv) => (!ev.acq!.endsWith(':turn') || (!gatewayBusy(w, ev.acq!, this) && !gateTurnConflict(w, ev.acq!, this)))
      && (!ev.acq!.startsWith('wide:') || !wideSegBusy(w, ev.acq!, this))
      && (!ev.clr || !boxBusy(w, ev.clr, this)) && (!ev.clr2 || !boxBusy(w, ev.clr2, this, true))
      && w.locks.acquire(ev.acq!, this.id, ev.cap ?? 1);
    let stop = 99, why = '';
    // the junctions' locks, as drive's (a street leg has none to be held at, like a gate's)
    for (const ev of ch.ev) {
      if (ev.done) continue;
      const d = ev.s - sCur;
      if (ev.rel && d <= 0) { this.releaseLock(w, ev.rel); if (!ev.acq) { ev.done = true; continue; } }
      if (!ev.acq || d > look) continue;
      if (mayTake(ev)) { if (!this.held.includes(ev.acq)) this.held.push(ev.acq); if (!ev.rel || d <= 0) ev.done = true; }
      else { stop = d - 0.6; why = lockWait(ev.acq); break; }
    }
    if (!why && next && !stopAtEnd && !next.ahead && !ch.ev.some((ev) => ev.acq && !ev.done)) {
      for (const ev of [...next.ev].sort((a, b) => a.s - b.s)) {
        if (ev.done || !ev.acq) continue;
        const d = remaining + ev.s;
        if (ev.rel || ev.hold || d > look) break;
        if (mayTake(ev)) { if (!this.held.includes(ev.acq)) this.held.push(ev.acq); ev.done = true; }
        else { stop = d - 0.6; why = lockWait(ev.acq); break; }
      }
    }
    // short of a gateway where one turns; the traffic ahead
    const g = gatewayGap(w, this);
    if (g < 40) stop = Math.min(stop, g - 0.5 - late);
    if (this.ghostT > 0) this.ghostT -= L.t;
    else { const gap = w.traffic.gapAhead(w, this); if (gap < 40) stop = Math.min(stop, gap - 1.0 - late); }
    L.stop = Math.max(0, stop); L.why = why;
  }
  /** Where along `ch` it is (drive, driveCity): the nearest segment within a small look-ahead window (robust to stubs
   *  and cusps, and never jumping past an undone lock acquisition at `acqS` on a fold-back). Sets `si` and `cs`, and
   *  PROJ to the arc length up to that segment and its length; returns the arc length it is at. */
  private project(ch: Chunk, acqS: number): number {
    const P = ch.p, n = P.length / 2;
    const s0 = this.si > 0 ? cumTo(P, this.si) : 0;
    let t = 0, segLen = 0, cum = s0;
    {
      let bestK = this.si, bestD = Infinity, bestT = 0, bestL = 1, bestCum = s0;
      let segCum = s0;
      for (let k = this.si; k <= Math.min(n - 2, this.si + 4); k++) {
        if (k > this.si && segCum >= acqS - 0.05) break;
        const ax = P[k * 2], az = P[k * 2 + 1], bx = P[k * 2 + 2], bz = P[k * 2 + 3];
        const vx = bx - ax, vz = bz - az; const L = Math.hypot(vx, vz) || 1e-6;
        const tt = ((this.x - ax) * vx + (this.z - az) * vz) / (L * L);
        const tc = Math.max(0, Math.min(1, tt));
        const d = Math.hypot(this.x - (ax + vx * tc), this.z - (az + vz * tc));
        if (d <= bestD + 0.05) { bestD = d; bestK = k; bestT = tt; bestL = L; bestCum = segCum; }
        segCum += L;
      }
      this.si = bestK; t = bestT; segLen = bestL; cum = bestCum;
      if (t >= 1 && this.si < n - 2 && cum + segLen < acqS - 0.05) {
        cum += segLen; this.si++;
        const ax = P[this.si * 2], az = P[this.si * 2 + 1], bx = P[this.si * 2 + 2], bz = P[this.si * 2 + 3];
        segLen = Math.hypot(bx - ax, bz - az) || 1e-6;
        t = ((this.x - ax) * (bx - ax) + (this.z - az) * (bz - az)) / (segLen * segLen);
      }
    }
    const sCur = cum + clamp(t, -0.5, 1.5) * segLen;
    this.cs = sCur; PROJ[0] = cum; PROJ[1] = segLen;
    return sCur;
  }
  /** The point to steer for (pure pursuit; drive, driveCity): the first path point past `sCur` (on the segment
   *  starting at arc length `cum`) at least `Ld` away, going no further than `maxS` (on into `nxt`). */
  private aimAt(ch: Chunk, sCur: number, cum: number, Ld: number, maxS: number, nxt: Chunk | undefined): V2 {
    const P = ch.p;
    let tp = this.pointAt(ch, Math.min(sCur + Ld, maxS), nxt, this.si, cum);
    // (pointAt(ch, s, nxt, si, cum) of growing s: three walks, each going on from where it stopped — along the next
    // chunk, along this one from its first point (s not past cum), along it from the vehicle's own segment)
    const cur = WALK, q = PT;
    cur[0] = this.si; cur[1] = cum; cur[2] = 0; cur[3] = 0; cur[4] = 0; cur[5] = 0;
    for (let s2 = Math.max(0, sCur) + 0.5; s2 < sCur + Ld + 14; s2 += 0.5) {
      const s = Math.min(s2, maxS);
      if (s >= ch.len && nxt) walkAt(nxt.p, s - ch.len, cur, 4, q);
      else walkAt(P, s, cur, s > cum ? 0 : 2, q);
      if (Math.hypot(q[0] - this.x, q[1] - this.z) >= Ld || s2 >= maxS) { tp = { x: q[0], z: q[1] }; break; }
    }
    return tp;
  }
  /** Held up in traffic, standing (drive, driveCity; `dt`: the time since it was last asked): the one in the way asked
   *  to make way, backing off or pulling aside, going round it, or at the last through it. True if it set off some
   *  other way (a leg put in front of its route, a new route): it drives no further this step. */
  private heldUp(w: World, dt: number): boolean {
    this.blockT += dt;
    const b: Entity | undefined = this.blocker ? w.ent(this.blocker) : undefined;
    const bv = b instanceof Vehicle ? b : undefined;
    // mutual wait: direct nose-to-nose (b blocked by this) or a genuine wait cycle (this -> b -> ... -> this, lowest id
    // breaks a 3+ cycle); never a plain rear-end queue where b is blocked by someone else ahead
    let mutual = false;
    if (bv && bv.blockT > 6) {
      if (bv.blocker === this.id) mutual = true;
      else {
        let cur: Vehicle | undefined = bv, minId = this.id;
        for (let hop = 0; hop < 8 && cur && cur.blockT > 6; hop++) {
          if (cur.id < minId) minId = cur.id;
          if (cur.blocker === this.id) { mutual = this.id === minId; break; }
          const nxt: Entity | undefined = cur.blocker ? w.ent(cur.blocker) : undefined;
          cur = nxt instanceof Vehicle ? nxt : undefined;
        }
      }
    }
    // standing still: a vehicle at the end of its route (whatever its speed field last said: one that has arrived no
    // longer drives, so it keeps the last speed it had), or one not moving that is not itself held up in traffic; a
    // person standing about
    const parked = !!b && (bv ? bv.arrived || (bv.speed < 0.05 && bv.lastWait !== 'traffic') : b.speed < 0.05);
    // lock-inversion yield (P6): if our blocker is waiting for a junction lock that we already hold while we are still
    // well clear of that junction (e.g. took it leaving a bay, and a road truck arrived ahead of us), hand the lock back
    // so the vehicle in front of us clears the junction first, then re-acquire it
    if (bv && this.blockT > 2) {
      const want = bv.pendingAcq();
      if (want.startsWith('junc:') && this.held.includes(want)) {
        const [ji, jj] = want.slice(5).split(',').map(Number);
        if (Math.hypot(this.x - tileCx(ji), this.z - tileCz(jj)) > 10) {
          this.releaseLock(w, want);
          // re-arm the acquisition event on our current chunk so we wait cleanly and re-acquire once bv passes
          let ev: LockEv | undefined;
          for (const c of this.route) { const f = c.ev.find((e) => e.acq === want); if (f) { ev = f; break; } }
          const cur = this.route[this.ci];
          if (cur) {
            const sAt = cur.yaw ? (cur.s ?? 0) : this.cs;
            if (ev) {
              ev.done = false;
              if (!cur.ev.includes(ev)) cur.ev.push({ ...ev, s: sAt });
              else ev.s = Math.max(ev.s, sAt);
            } else cur.ev.push({ acq: want, s: sAt });
          }
          this.blockT = 0;
          return true;
        }
      }
    }
    // nosing out of a site area onto a road and stuck nose to nose with road traffic (including a vehicle finishing a
    // road junction turn), OR meeting a wide tracked machine head on on a site road (T6): pull aside or back off
    const bvOnRoad = !!bv && (onRoad(bv) || (!!bv.route[bv.ci]?.yaw && w.isRoadAt(bv.x, bv.z) && !merging(bv)));
    const meOnRoad = onRoad(this) || (!!this.route[this.ci]?.yaw && w.isRoadAt(this.x, this.z) && !merging(this));
    if (mutual && bv && !this.tracked && ((this.blockT > 8 && merging(this) && bvOnRoad) || (this.blockT > 5 && bv.halfW >= 1.55))) {
      const fx = Math.sin(this.yaw), fz = Math.cos(this.yaw);
      if (bv.halfW >= 1.55) {
        // try pulling 1.8 m to the right onto passable shoulder so the wide machine passes cleanly
        const sx = this.x + fz * 1.8, sz = this.z - fx * 1.8;
        if (w.nav.passable(sx, sz, 1) && w.nav.passable(sx + fx * 2, sz + fz * 2, 1)) {
          this.makeRoom({ p: [this.x, this.z, sx, sz], rev: false, vmax: V_FREE, ev: [], len: 1.8, san: true });
          this.si = 0; this.blockT = 0; w.stats.count('yieldBack');
          return true;
        }
      }
      const dist = bv.halfW >= 1.55 ? 6 : 3;
      const bx = this.x - fx * dist, bz = this.z - fz * dist;
      this.makeRoom({ p: [this.x, this.z, bx, bz], rev: true, vmax: V_FREE, ev: [], len: dist, san: true });
      this.si = 0; this.blockT = 0; w.stats.count('yieldBack');
      return true;
    }
    // held up by something standing still: the vehicle may know a way round (or somewhere else to go). Nose to nose
    // with another vehicle waiting for it, neither on a road (so neither backs off above): from the 6th second on,
    // once a second, it may know a way round that one too (a vehicle that cannot plan its own way keeps waiting)
    const sec = (k: number) => this.blockT > k && Math.floor(this.blockT) !== Math.floor(this.blockT - dt);
    // someone or something standing still in the way: workers step aside after 1 s, parked machines after 2 s
    if (b && parked && sec(b.kind === 'worker' ? 1 : 2)) b.makeWay(w, this);
    // (gone round the same one three times without getting clear of where it first was: no more of that, it waits —
    // a new way that only leads back up to it would hold the clock back for ever)
    if (this.rrBy !== b?.id || Math.hypot(this.x - this.rrX, this.z - this.rrZ) > REROUTE_CLEAR) { this.rrBy = 0; this.rrN = 0; }
    if (b && this.rrN < REROUTE_MAX && ((parked && sec(4)) || (mutual && !parked && sec(6))) && this.blockedBy(w, b)) {
      if (!this.rrN) { this.rrBy = b.id; this.rrX = this.x; this.rrZ = this.z; }
      this.rrN++; this.blockT = 0;
      return true;
    }
    const theyBackOff = mutual && bv && !bv.tracked && ((merging(bv) && meOnRoad) || this.halfW >= 1.55);
    // the last resort: through it. Nose to nose, after 10 s; anything else (a vehicle standing still is often only
    // stopped for a while: a truck being loaded, an excavator between stands), after 28 s. Behind one waiting its
    // turn for a lock this one does not hold (or queued behind such a vehicle), it is queuing behind it and waits its
    // own turn: through it only as late as QUEUED_FORCE, well after the one ahead, stuck, has gone on through
    // (DEADLOCK_FORCE; docs/TRAFFIC.md T28). One waiting for a lock this one holds is waiting for it, a mutual wait yet
    // to be ruled on: as before.
    let queued = false;
    if (bv && !bv.arrived) {
      let cur: Vehicle | undefined = bv;
      for (let hop = 0; hop < 8 && cur && !cur.arrived; hop++) {
        if (cur.wait === cur.lastWait && QUEUE_WAITS.has(cur.lastWait)) {
          queued = !this.held.includes(cur.pendingAcq());
          break;
        }
        if (cur.wait !== 'traffic' || !cur.blocker || cur.blocker === this.id) break;
        const nxt: Entity | undefined = w.ent(cur.blocker);
        cur = nxt instanceof Vehicle ? nxt : undefined;
      }
    }
    // when the vehicle ahead just got its lock after we waited >28 s behind it in queue, give it time to pull away
    // instead of ghosting through it on the very step its wait clears (T35)
    if (!queued && !mutual && this.blockT - dt > 28) this.blockT = 20;
    else if (!queued && !mutual && bv && !bv.arrived && !bv.wait && !bv.blocker && Math.abs(bv.speed) > 0.05
      && (this.moveDir * bv.moveDir * (Math.sin(this.yaw) * Math.sin(bv.yaw) + Math.cos(this.yaw) * Math.cos(bv.yaw)) > 0.3)
      && this.blockT > 24) this.blockT = 24;
    if (queued ? this.blockT > QUEUED_FORCE : ((this.blockT > 10 && mutual && !theyBackOff) || this.blockT > 28)) { this.ghostT = 3.5; this.blockT = 0; w.stats.count('deadlock'); }
    return false;
  }
  /** The road tile it is on (rti, rtj) and the way it came onto it (rdir), for congestion and for setting off again
   *  (drive, driveCity). */
  private onTile(w: World) {
    const [ti, tj] = [Math.floor((this.x + 104) / 4), Math.floor((this.z + 84) / 4)];
    if (w.roads.at(ti, tj) && (ti !== this.rti || tj !== this.rtj)) {
      const d = dirOf(ti - this.rti, tj - this.rtj);
      if (Math.abs(ti - this.rti) + Math.abs(tj - this.rtj) === 1) this.rdir = d;
      else {
        // (onto it across a corner — a turn planned at its turning radius cuts it, Vehicle.juncTurn: the way it is
        // going. Left as it was, the road behind it read as ahead: a new way set off back along it, turning round on
        // the spot, docs/TRAFFIC.md T24)
        const h = this.yaw + (this.moveDir < 0 ? Math.PI : 0), sx = Math.sin(h), sz = Math.cos(h);
        this.rdir = Math.abs(sx) > Math.abs(sz) ? dirOf(Math.sign(sx), 0) : dirOf(0, Math.sign(sz));
      }
      this.rti = ti; this.rtj = tj;
      // back in at the gate from going round the block (on the gate's tile or the one inside it, heading in: one that
      // turned in off the street came onto the gate's from the side)
      if (this.roundFor && GATE_TILES.some((g) => DX[this.rdir] === g.inDir[0] && DZ[this.rdir] === g.inDir[1]
        && ((g.i === ti && g.j === tj) || (g.i + g.inDir[0] === ti && g.j + g.inDir[1] === tj)))) this.roundFor = 0;
    }
  }

  /** Point at arc length `s` along the chunk. `k0`/`acc0`: a segment known to start at or before
   *  `s` and the arc length up to it (summed exactly as below, so the result is bit-identical). */
  private pointAt(ch: Chunk, s: number, next?: Chunk, k0 = 0, acc0 = 0): V2 {
    const P = ch.p;
    if (s >= ch.len && next) return this.pointAt(next, s - ch.len);
    if (!(s > acc0)) { k0 = 0; acc0 = 0; }
    let acc = acc0;
    for (let k = k0; k < P.length / 2 - 1; k++) {
      const ax = P[k * 2], az = P[k * 2 + 1], bx = P[k * 2 + 2], bz = P[k * 2 + 3];
      const l = Math.hypot(bx - ax, bz - az);
      if (acc + l >= s) { const t = l > 0 ? (s - acc) / l : 0; return { x: ax + (bx - ax) * t, z: az + (bz - az) * t }; }
      acc += l;
    }
    const m = P.length;
    // extend past the end along the last segment direction for stable steering
    const ex = P[m - 2], ez = P[m - 1], fx = P[m - 4] ?? ex, fz = P[m - 3] ?? ez;
    const l = Math.hypot(ex - fx, ez - fz) || 1;
    const over = Math.min(2, s - acc);
    return { x: ex + ((ex - fx) / l) * over, z: ez + ((ez - fz) / l) * over };
  }

  rearExtent(): number { return this.halfL; }

  /** True if any corner of the vehicle body rests on a road tile. */
  overlapsRoad(w: World): boolean {
    const fx = Math.sin(this.yaw), fz = Math.cos(this.yaw), rx = fz, rz = -fx;
    for (const s of [-this.rearExtent(), this.halfL]) for (const l of [-this.halfW, this.halfW]) {
      if (w.isRoadAt(this.x + fx * s + rx * l, this.z + fz * s + rz * l)) return true;
    }
    return false;
  }

  /** Its way on from where it stands, about `look` m of it: [x, z, …] from its own position (just that, arrived). */
  wayAhead(look = 40): number[] {
    const out = [this.x, this.z];
    if (this.arrived) return out;
    let d = 0;
    for (let c = this.ci; c < this.route.length && d < look; c++) {
      const P = this.route[c].p;
      for (let k = c === this.ci ? (this.si + 1) * 2 : 0; k + 1 < P.length && d < look; k += 2) {
        d += Math.hypot(P[k] - out[out.length - 2], P[k + 1] - out[out.length - 1]);
        out.push(P[k], P[k + 1]);
      }
    }
    return out;
  }
  /** Leading-bumper samples along the route ahead: [x,z,dist] triples. */
  samples(out: number[], look: number, step = 1.6): number {
    // (written over from the start and cut to length at the end: emptied first, an array gives up its storage and
    // grows it again point by point, every vehicle under way, every step)
    if (this.arrived || !this.route[this.ci]) { out.length = 0; return 0; }
    let ch = this.route[this.ci];
    let s = (ch.yaw ? (ch.s ?? 0) : this.cs) + (ch.rev ? this.rearExtent() : this.halfL);
    let ci = this.ci, n = 0, d = 0, m = 0;
    const stopOf = (c: Chunk) => { let lim = c.len; for (const ev of c.ev) if (ev.acq && !ev.done && ev.s < lim) lim = ev.s; return lim; };
    let lim = stopOf(ch);
    // (the arc lengths asked of one chunk only grow: each walk goes on from the segment the last one stopped at. The
    // first from the vehicle's own segment when it starts past that: a walk from the first point would go by all the
    // ones before it, summing them as cumTo did)
    const cur = WALK, q = PT; cur[0] = 0; cur[1] = 0;
    if (this.si > 0) { const c0 = cumTo(ch.p, this.si); if (c0 < s) { cur[0] = this.si; cur[1] = c0; } }
    while (d <= look && n < 12) {
      if (s > lim) {
        if (lim < ch.len) { walkAt(ch.p, lim, cur, 0, q); out[m++] = q[0]; out[m++] = q[1]; out[m++] = d; n++; break; }
        const nx = this.route[ci + 1];
        if (!nx || nx.rev !== ch.rev) { walkAt(ch.p, ch.len, cur, 0, q); out[m++] = q[0]; out[m++] = q[1]; out[m++] = d; n++; break; }
        s -= ch.len; ci++; ch = nx; lim = stopOf(ch); cur[0] = 0; cur[1] = 0;
        if (s > lim) { walkAt(ch.p, lim, cur, 0, q); out[m++] = q[0]; out[m++] = q[1]; out[m++] = d; n++; break; }
      }
      walkAt(ch.p, s, cur, 0, q); out[m++] = q[0]; out[m++] = q[1]; out[m++] = d; n++;
      s += step; d += step;
    }
    out.length = m;
    return n;
  }

  /** Exact planned poses [x, z, yaw, dist] along consecutive rail chunks (Chunk.yaw) of the same direction up to `look` m,
   *  returning the arc distance covered by the rail (0 if not on a rail). Used by Traffic.gapAhead (T23). */
  railPoses(out: number[], look: number, step = 0.6): number {
    out.length = 0;
    if (this.arrived) return 0;
    let ch = this.route[this.ci];
    if (!ch || !ch.yaw) return 0;
    const stopOf = (c: Chunk) => { let lim = c.len; for (const ev of c.ev) if (ev.acq && !ev.done && ev.s < lim) lim = ev.s; return lim; };
    let s = (ch.s ?? 0) + 0.3, ci = this.ci, d = 0.3, lim = stopOf(ch);
    const pushAt = (c: Chunk, idx: number, ss: number, dd: number) => {
      const q = railAt(c, ss);
      if (idx === this.ci && c.off) {
        const k = Math.max(0, 1 - ss / RAIL_FADE);
        out.push(q.x + c.off[0] * k, q.z + c.off[1] * k, wrapAngle(q.yaw + c.off[2] * k), dd);
      } else out.push(q.x, q.z, q.yaw, dd);
    };
    while (d <= look) {
      if (s > lim) {
        const dEnd = Math.max(0, d - (s - lim));
        if (lim < ch.len) { pushAt(ch, ci, lim, dEnd); return dEnd; }
        const nx = this.route[ci + 1];
        if (!nx || !nx.yaw || nx.rev !== ch.rev) { pushAt(ch, ci, ch.len, dEnd); return dEnd; }
        s -= ch.len; ci++; ch = nx; lim = stopOf(ch);
        if (s > lim) { const dEnd2 = Math.max(0, d - (s - lim)); pushAt(ch, ci, lim, dEnd2); return dEnd2; }
      }
      pushAt(ch, ci, s, d);
      s += step; d += step;
    }
    return d;
  }

  private settleDock(dt: number) {
    const k = Math.min(1, dt * 1.5);
    const d = this.dock!;
    this.x += (d.x - this.x) * k; this.z += (d.z - this.z) * k;
    this.yaw = wrapAngle(this.yaw + angleDiff(this.yaw, d.yaw) * k);
  }

  private finishRoute(w: World) {
    for (const ch of this.route) for (const ev of ch.ev) if (ev.rel && !ev.done) { this.releaseLock(w, ev.rel); ev.done = true; }
    this.arrived = true;
    this.route = []; this.ci = 0; this.si = 0;
    if (this.destPort) { this.offsite = true; this.active = false; this.zoneId = ''; for (const h of [...this.held]) this.releaseLock(w, h); }
    else this.zoneId = this.destZone;
  }

  releaseLock(w: World, key: string) {
    w.locks.release(key, this.id);
    const i = this.held.indexOf(key); if (i >= 0) this.held.splice(i, 1);
    // handing back the zone on the way out means we have left it: a new plan starts from the road
    if (this.zoneId && key === 'z:' + this.zoneId && !this.arrived) this.zoneId = '';
  }

  // ------------------------------------------------------------ planning
  /** A plan being worked out over several steps (planPaced), if any: saved with the vehicle. */
  planMemo: PlanMemo | null = null;
  /** The point of a pit's way in it last turned round above to back all the way down from (Vehicle.plan, a `down`
   *  target): tried first the next time. */
  downAt: { zone: string; k: number } | null = null;
  /**
   * `plan`, worked out over as many steps as it takes (docs/PERFORMANCE.md P6): each step it searches for manoeuvres
   * only as far as the world's share for the step allows (World.planLeft, in poses checked: the same every run), and
   * carries on from there the next — the vehicle meanwhile waits where it stands (wait 'plan'). True or false as
   * `plan` returns, once worked out; null while it is still being worked out (call it again next step, as asked now).
   * A plan still not worked out PACE_MAX ticks on is worked out at once (its searches changing as the world does).
   */
  planPaced(w: World, dest: Dest, via: readonly (readonly [number, number, number])[] = []): boolean | null {
    const key = JSON.stringify([dest, via]);
    let m = this.planMemo;
    // (one let go — not asked for for a while — begun again; one for something else begun again, still counted from
    // when the vehicle began to wait)
    if (m && m.last < w.tick - PACE_GAP) m = null;
    if (!m) m = { key, since: w.tick, last: w.tick, done: [], cur: null };
    else if (m.key !== key) m = { key, since: m.since, last: w.tick, done: [], cur: null };
    m.last = w.tick;
    this.planMemo = m;
    const all = w.tick - m.since >= PACE_MAX;
    if (!all && w.planLeft <= 0) { this.wait = 'plan'; return null; }
    // (what a step left off counts nothing: the plan counts its misses and the like once, on the step it is done)
    const counters = { ...w.stats.counters };
    const r = runPaced(m, all ? Number.MAX_SAFE_INTEGER : w.planLeft, () => this.plan(w, dest, via));
    if (!r) { w.stats.counters = counters; w.planLeft = 0; this.wait = 'plan'; return null; }
    w.planLeft = all ? w.planLeft : w.planLeft - r.spent;
    this.planMemo = null;
    if (this.wait === 'plan') this.wait = '';
    return r.v;
  }
  /** Start position on the road network from the current zone (or road state); by way of the `via` road tiles (each
   *  entered on its heading, see roadVia) if given. */
  plan(w: World, dest: Dest, via: readonly (readonly [number, number, number])[] = []): boolean {
    w.locks.dequeueAll(this.id);   // a new plan re-requests what it needs; never leave a stale queue entry
    // turning away from a zone we had reserved (parking bay or pit): hand back any z:* lock that is
    // neither the zone we are still standing in nor our new destination
    for (const h of [...this.held]) {
      if (h.startsWith('z:') && h !== 'z:' + this.zoneId && !('zone' in dest && h === 'z:' + dest.zone)) this.releaseLock(w, h);
      // (and a holding bay, kept only on the way into its zone)
      if (h.startsWith('hold:') && !('zone' in dest && h === zoneById.get(dest.zone)?.holdLock)) this.releaseLock(w, h);
    }
    // a single-lane way in and the loading slot taken with it are only ours while in that zone (the
    // way out hands them back): any others are left over from a trip given up on the way, and two
    // trucks each holding what the other waited for deadlocked a pit
    const zl = this.zoneId ? zoneById.get(this.zoneId)?.lane : undefined;
    // (a gate's, junction's or wide-road stretch's, likewise: a way through one starting where it stands takes it again at once, Vehicle.addRoad)
    for (const h of [...this.held]) if (h.startsWith('gate:') || h.startsWith('junc:') || h.startsWith('cjunc:') || h.startsWith('wide:') || (h.startsWith('slot:') && !zl) || ((h.startsWith('lane:') || h.startsWith('ramp:')) && h !== zl)) this.releaseLock(w, h);
    const rb = new RouteBuilder(this.x, this.z);
    let si = this.rti, sj = this.rtj, sdir = this.rdir, exit: RoadExit | undefined;
    const destAccess = this.destAccessHint(dest);
    if (this.zoneId) {
      const z = zoneById.get(this.zoneId);
      if (z) {
        // same zone, just move inside
        if ('zone' in dest && dest.zone === this.zoneId) {
          if (dest.target) {
            const lane = this.zoneLocks ? z.lane : undefined;
            if (this.zoneLocks) for (const key of dest.wait ?? []) rb.event({ acq: key }, 0);
            if (lane) rb.event({ acq: lane }, 0);
            // (to a pose: lined up on the way, if it plans its poses here)
            const tg = dest.target;
            // (round the vehicles about now: it sets off at once, its locks taken here)
            // (a `down` target — backed onto down a pit's ramp — backing on from here if it can: not turning round on the
            // ramp, 2026-12-05)
            const here = { x: this.x, z: this.z, yaw: this.yaw }, to = { x: tg.x, z: tg.z, yaw: tg.yaw ?? 0 };
            const legs = tg.yaw !== undefined && this.posesIn(w, z.id) ? (tg.down ? this.poseLeg(w, here, to, { rev: true }) : null) ?? this.poseLeg(w, here, to, { lastRev: tg.rev }) : null;
            if (legs) rb.addRail(legs);
            else if (!this.innerLeg(w, rb, tg.x, tg.z, !!tg.down)) return false;
            if (lane) rb.event({ rel: lane });
          }
          this.commit(w, rb, dest);
          return true;
        }
        // (a vehicle planning its manoeuvres never turns round in the road, poseR: it leaves by the way out that sets
        // it off the way it is going; from a bay beside the road, if the way it goes lies behind it, turning round on
        // the ground about the bay and the road — a three-point turn — onto the road facing that way, `turn`)
        const turns = this.poseR() > 0;
        let best = z.exits[0], bc = Infinity, turn: { d: number; c: number } | null = null;
        for (const ex of z.exits) {
          const d = dirOf(ex.exitTile[0] - ex.exitFromTile[0], ex.exitTile[1] - ex.exitFromTile[1]);
          const path = (turns ? w.roads.find(ex.exitTile[0], ex.exitTile[1], d, destAccess[0], destAccess[1], -1, false, true) : null)
            ?? w.roads.find(ex.exitTile[0], ex.exitTile[1], d, destAccess[0], destAccess[1], -1);
          const c = path ? path.length + (turns && uTurns(path, d) ? U_TURN : 0) : 999;
          if (c < bc) { bc = c; best = ex; turn = null; }
          if (turns && !z.inner) {
            const back = (d + 2) & 3, rp = w.roads.find(ex.exitTile[0], ex.exitTile[1], back, destAccess[0], destAccess[1], -1, false, true);
            if (rp && rp.length + U_TURN < bc) { bc = rp.length + U_TURN; best = ex; turn = { d: back, c: bc }; }
          }
        }
        let turnLegs: Chunk[] | null = null;
        if (turn) {
          // (onto the lane the other way at the way out's road end, or one road tile on along it)
          const [ti, tj] = best.exitTile;
          for (const k of [0, 1]) {
            const i = ti + DX[turn.d] * k, j = tj + DZ[turn.d] * k;
            if (!w.roads.at(i, j)) break;
            const q = w.roads.toPoints([[i, j]], turn.d)[0];
            turnLegs = this.poseLeg(w, { x: this.x, z: this.z, yaw: this.yaw }, { x: q.x, z: q.z, yaw: Math.atan2(DX[turn.d], DZ[turn.d]) }, { lastRev: false, direct: true });
            if (turnLegs) { si = i; sj = j; sdir = turn.d; break; }
          }
          if (!turnLegs) w.stats.count('turnRoundMiss');
        }
        // claim the single-lane ramp before moving off, so we never wait at its foot. Trucks only:
        // resident machines never take part in the lane protocol (an excavator queuing behind a
        // truck that waits to be loaded by it deadlocked)
        const lane = this.zoneLocks ? z.lane : undefined;
        if (lane) rb.event({ acq: lane }, 0);
        if (turnLegs) {
          // (turning round: off the bay and onto the road, handing the bay back once on it)
          rb.addRail(turnLegs);
          if (lane) rb.event({ rel: lane });
          for (const h of this.held) if (h.startsWith('slot:')) rb.event({ rel: h });
          if (this.zoneLocks) rb.event({ rel: 'z:' + this.zoneId });
          w.stats.count('turnRound');
        } else {
        // already outside the zone's area (e.g. loaded at the very mouth of a pit): join the way out
        // at its nearest point instead of driving back in to where it starts
        let k0 = 0;
        const r = z.inner;
        if (r && !(this.x > r.x0 && this.x < r.x1 && this.z > r.z0 && this.z < r.z1)) {
          let bd = Infinity;
          for (let k = 0; k < best.pts.length - 1; k++) { const d = Math.hypot(best.pts[k].x - this.x, best.pts[k].z - this.z); if (d < bd) { bd = d; k0 = k; } }
        }
        if (z.inner) {
          // (planning its poses here: onto the way out lined up with it, onto the first of its first few points it
          // gets to so in one go: forwards all the way if it can — a truck loaded at a pit drives out nose first — else
          // turning round on the way; round the vehicles standing about now, setting off at once. Not searched for)
          let legs: Chunk[] | null = null;
          if (this.posesIn(w, z.id)) {
            const tries: { k: number; fwd: boolean }[] = [];
            for (const fwd of [true, false]) for (let k = k0; k < Math.min(best.pts.length - 1, k0 + EXIT_FROM); k++) tries.push({ k, fwd });
            for (const t of tries) {
              const p = best.pts[t.k], q = best.pts[t.k + 1];
              if (q.x === p.x && q.z === p.z) continue;
              legs = this.poseLeg(w, { x: this.x, z: this.z, yaw: this.yaw }, { x: p.x, z: p.z, yaw: Math.atan2(q.x - p.x, q.z - p.z) }, { lastRev: false, fwd: t.fwd, quick: true });
              if (legs) { k0 = t.k; break; }
            }
            if (!legs) w.stats.count('poseExitMiss');
          }
          const p = best.pts[k0];
          if (legs) rb.addRail(legs);
          else if (!this.innerLeg(w, rb, p.x, p.z)) rb.add(p.x, p.z, false, V_FREE);
        }
        // clear of the way in (by default: back on the road): hand back the lane, loading slot and
        // zone place — only now may the next truck leave the holding bay, and any re-plan past
        // Exit.clear starts from the exit road tile instead of re-claiming the single-lane exit
        const clear = Math.max(k0, Math.min(best.clear ?? best.pts.length - 1, best.pts.length - 1));
        const rels = [...(lane ? [lane] : []), ...this.held.filter((h) => h.startsWith('slot:')), ...(this.zoneLocks ? ['z:' + this.zoneId] : [])];
        // (from a bay beside the road, a vehicle planning its turns: its way out is laid down with the road's, which
        // turns at a junction just by it in one go from the bay, if it can — addRoad's RoadExit; for an area zone
        // whose exit meets a site road from the side, plan the final merge onto the road at its turning radius, T21)
        if (turns && !z.inner) exit = { pts: best.pts.slice(k0 + 1), clear: clear - k0 - 1, rels };
        else if (turns && z.inner && best.pts.length - k0 >= 2) {
          exit = { pts: best.pts.slice(k0), clear: clear - k0, rels, inner: true };
        } else {
          if (clear === k0) for (const k of rels) rb.event({ rel: k });
          for (let k = k0 + 1; k < best.pts.length; k++) { rb.add(best.pts[k].x, best.pts[k].z, false, V_FREE); if (k === clear) for (const q of rels) rb.event({ rel: q }); }
        }
        si = best.exitTile[0]; sj = best.exitTile[1];
        sdir = dirOf(best.exitTile[0] - best.exitFromTile[0], best.exitTile[1] - best.exitFromTile[1]);
        }
      }
    }
    const syncExitRoad = () => { if (this.zoneId) { this.rti = si; this.rtj = sj; this.rdir = sdir; } };
    if ('port' in dest) {
      const port = EDGE_PORTS.find((p) => p.id === dest.port)!;
      const tiles = this.roadVia(w, si, sj, sdir, via, port.i, port.j, -1, this.poseR() > 0);
      if (!tiles) return false;
      this.addRoad(w, rb, tiles, sdir, true, exit);
      syncExitRoad();
      this.commit(w, rb, dest);
      return true;
    }
    const z = zoneById.get(dest.zone);
    if (!z) return false;
    let bestE = z.entries[0], bestTiles: [number, number][] | null = null, bc = Infinity;
    for (const en of z.entries) {
      const gd = dirOf(en.accessTile[0] - en.fromTile[0], en.accessTile[1] - en.fromTile[1]);
      const tiles = this.roadVia(w, si, sj, sdir, via, en.accessTile[0], en.accessTile[1], gd, this.poseR() > 0);
      const c = tiles ? tiles.length + (this.poseR() > 0 && uTurns(tiles, sdir) ? U_TURN : 0) : Infinity;
      if (tiles && c < bc) { bc = c; bestE = en; bestTiles = tiles; }
    }
    if (!bestTiles) return false;
    // a zone with a holding bay of its own (mixer bays): on the road only the holding bay is waited for; its place
    // is waited for there, off the road and clear of the way out of the one in it
    const hb = this.zoneLocks && z.holdLock && bestE.hold !== undefined ? z.holdLock : '';
    const rf = bestE.revFrom ?? 999;
    // (a plain bay beside the road, driven into: straight off a turn at a junction just short of its way in, if it is
    // there — addRoad's RoadEntry)
    const plainBay = !dest.target && !z.inner && !hb && rf >= 999 && bestE.hold === undefined && this.posesIn(w, z.id);
    const zev = this.zoneLocks ? [hb ? { acq: hb } : { acq: 'z:' + z.id, cap: z.cap }] : [];
    if (this.addRoad(w, rb, bestTiles, sdir, false, exit, { zone: z.id, pose: plainBay ? { ...z.pose } : undefined, ev: zev })) {
      if (z.lane) rb.event({ rel: z.lane });
      syncExitRoad();
      this.commit(w, rb, dest);
      return true;
    }
    // area zones with a target: follow the entry only as far as the point nearest the target from
    // which the target can actually be reached (e.g. stop at the top of a ramp that is still being
    // cut, or on the undug side of a shallow pit, instead of driving into a hole first)
    let last = bestE.pts.length - 1;
    let poseLegs: Chunk[] | null = null;
    let backFloor = false;
    if (dest.target && z.inner && rf >= 999) {
      const tg = dest.target, cls = this.tracked ? 2 : this.navCls;
      // (never short of the hold point: the lane locks are taken there)
      const k0 = Math.max(1, bestE.hold ?? 1);
      const order = bestE.pts.map((p, k) => ({ k, d: Math.hypot(p.x - tg.x, p.z - tg.z) })).filter((o) => o.k >= k0).sort((a, b) => a.d - b.d || b.k - a.k);
      // (round the vehicles standing in the zone if it can, legAvoid: off the way in short of one standing on it, the
      // excavator at a stand by it, and on round it)
      const av = this.legAvoid(w);
      const clearTo = (k: number) => { for (let q = k0; q <= k; q++) if (w.nav.masked(av!, bestE.pts[q].x, bestE.pts[q].z)) return false; return true; };
      let found = false;
      // a pose, for a vehicle planning its poses here: from the nearest of the first few points of the way in from
      // which it gets to it lined up in one go (backing in, if it is to: turning round on the floor of a pit with room
      // for it), facing along the way in there; or (`down`: a pit too tight to turn round in) from the holding bay,
      // the way searched for: turning round above, and backing all the way down
      if (tg.yaw !== undefined && this.posesIn(w, z.id) && tg.down && k0 > 0) {
        // `down` (a pit's one-lane ramp): turned round above it and backed all the way down, never down it nose first
        // to turn round on the ramp or the floor (it did, a loading spot on the ramp facing down it: down nose first,
        // loaded, round 190° on the ramp, 2026-12-05) — from the holding bay onto the first point of the way in past
        // it it gets onto backing, facing back up the way in (on and round up there, then back onto it), and from
        // there backing all the way onto the target
        const h = bestE.pts[k0], hq = bestE.pts[k0 - 1], hold = { x: h.x, z: h.z, yaw: Math.atan2(h.x - hq.x, h.z - hq.z) };
        // (the point it turned round above this pit at the last time tried first: those short of it would not do then,
        // and backing down from them is a long search that comes to nothing — docs/PERFORMANCE.md P5. Then the rest, in
        // order, as before)
        const ks: number[] = [];
        const was = this.downAt && this.downAt.zone === z.id ? this.downAt.k : -1;
        if (was > k0 && was < bestE.pts.length && (!av || clearTo(was))) ks.push(was);
        for (let k = k0 + 1; k < bestE.pts.length; k++) { if (av && !clearTo(k)) break; if (k !== was) ks.push(k); }
        for (const k of ks) {
          if (found) break;
          const p = bestE.pts[k], q = bestE.pts[k - 1];
          if (p.x === q.x && p.z === q.z) continue;
          const top = { x: p.x, z: p.z, yaw: Math.atan2(q.x - p.x, q.z - p.z) };
          const round = this.poseLeg(w, hold, top, { lastRev: true, ahead: true });
          const back = round && this.poseLeg(w, top, { x: tg.x, z: tg.z, yaw: tg.yaw }, { rev: true, ahead: true });
          if (round && back) { poseLegs = [...round, ...back]; last = k0; found = true; this.downAt = { zone: z.id, k }; w.stats.count('backedDown'); }
        }
      }
      if (!found && tg.down && k0 > 0 && bestE.pts.length > k0 + 2 && this.posesIn(w, z.id)) {
        // spot deep on the pit floor behind the ramp cliff where no 0-cusp reverse curve reaches it directly: still
        // turn round above the ramp and back all the way down to the ramp bottom, then back across the floor to it
        // (nose stays aimed toward the ramp exit, so loaded it pulls out forwards)
        const h = bestE.pts[k0], hq = bestE.pts[k0 - 1], hold = { x: h.x, z: h.z, yaw: Math.atan2(h.x - hq.x, h.z - hq.z) };
        const b = bestE.pts[bestE.pts.length - 1], bq = bestE.pts[bestE.pts.length - 2];
        const bot = { x: b.x, z: b.z, yaw: Math.atan2(bq.x - b.x, bq.z - b.z) };
        if (w.nav.find(bot.x, bot.z, tg.x, tg.z, cls, 4000)) {
          for (let k = k0 + 1; k < bestE.pts.length - 1 && !found; k++) {
            const p = bestE.pts[k], q = bestE.pts[k - 1];
            if (p.x === q.x && p.z === q.z) continue;
            if (av && !clearTo(k)) break;
            const top = { x: p.x, z: p.z, yaw: Math.atan2(q.x - p.x, q.z - p.z) };
            const round = this.poseLeg(w, hold, top, { lastRev: true, ahead: true });
            const down = round && this.poseLeg(w, top, bot, { rev: true, ahead: true });
            if (round && down) { poseLegs = [...round, ...down]; last = k0; found = true; backFloor = true; w.stats.count('backedDown'); }
          }
        }
      }
      if (!found && tg.yaw !== undefined && this.posesIn(w, z.id)) {
        const tries = order.slice(0, POSE_FROM).map((o) => ({ k: o.k, quick: true }));
        if (tg.down) tries.push({ k: k0, quick: false });
        else if (this.poseSearch() && order.length) tries.push({ k: order[0].k, quick: false });
        for (const t of tries) {
          if (av && !clearTo(t.k)) continue;
          const p = bestE.pts[t.k], q = bestE.pts[t.k - 1];
          poseLegs = this.poseLeg(w, { x: p.x, z: p.z, yaw: Math.atan2(p.x - q.x, p.z - q.z) }, { x: tg.x, z: tg.z, yaw: tg.yaw }, { lastRev: tg.rev, ahead: true, quick: t.quick });
          if (poseLegs) { last = t.k; found = true; break; }
        }
      }
      if (av && !found) for (const o of order) { if (clearTo(o.k) && w.nav.find(bestE.pts[o.k].x, bestE.pts[o.k].z, tg.x, tg.z, cls, 4000, av)) { last = o.k; found = true; break; } }
      if (!found) for (const o of order) { if (w.nav.find(bestE.pts[o.k].x, bestE.pts[o.k].z, tg.x, tg.z, cls, 4000)) { last = o.k; break; } }
    } else if (!dest.target && !z.inner && this.posesIn(w, z.id)) {
      // a bay beside the road, for a vehicle planning its poses: from where the way in sets off (on the road), or where
      // it starts backing (the holding bay; past the bay), onto the bay's pose lined up, as it is to go in — backing,
      // from there; planned ahead (Chunk.ahead), the bay waited for there
      const k = rf < 999 ? rf : 0, p = bestE.pts[k], q = k > 0 ? bestE.pts[k - 1] : null;
      const gd = dirOf(bestE.accessTile[0] - bestE.fromTile[0], bestE.accessTile[1] - bestE.fromTile[1]);
      const yaw = q ? Math.atan2(p.x - q.x, p.z - q.z) : Math.atan2(DX[gd], DZ[gd]);
      poseLegs = this.poseLeg(w, { x: p.x, z: p.z, yaw }, { ...z.pose }, { lastRev: rf < 999, ahead: true });
      if (poseLegs) last = k;
    }
    // off the road into the holding bay of a zone it plans its poses in (pit C's, on the strip beside the ramp): along
    // a way planned at its turning radius from where the way in leaves the road, lined up with the way on from there,
    // not the way in's points (a bend too tight for it: in off the far lane, all but a U-turn) — turning round on
    // the strip if it has to; the points if it plans none
    const hk = bestE.hold;
    let holdRail: Chunk[] | null = null;
    if (hk !== undefined && hk > 0 && hk <= last && rf >= 999 && dest.target && z.inner && this.posesIn(w, z.id)) {
      // (from where the road's way ends, as it heads there: the way in's first point can be short of it — back the
      // way it came)
      const gd = dirOf(bestE.accessTile[0] - bestE.fromTile[0], bestE.accessTile[1] - bestE.fromTile[1]);
      const c = rb.cur, n = c && !c.yaw ? c.p.length / 2 : 0;
      const yaw = n >= 2 ? Math.atan2(c!.p[n * 2 - 2] - c!.p[n * 2 - 4], c!.p[n * 2 - 1] - c!.p[n * 2 - 3]) : c?.yaw ? c.yaw[c.yaw.length - 1] : Math.atan2(DX[gd], DZ[gd]);
      const ph = bestE.pts[hk], pq = bestE.pts[hk - 1];
      holdRail = this.poseLeg(w, { x: rb.lastX, z: rb.lastZ, yaw }, { x: ph.x, z: ph.z, yaw: Math.atan2(ph.x - pq.x, ph.z - pq.z) }, { lastRev: false, ahead: true });
      if (holdRail) w.stats.count('holdRail');
    }
    for (let k = 0; k <= last; k++) {
      const p = bestE.pts[k];
      if (holdRail && k < hk!) continue;
      if (holdRail && k === hk) rb.addRail(holdRail);
      else rb.add(p.x, p.z, k > rf, k > rf ? V_REV : V_FREE);
      // holding bay: wait here (off the road, beside the way out) for the slot and the free lane
      if (k === bestE.hold && z.lane && this.zoneLocks) {
        for (const key of dest.wait ?? []) rb.event({ acq: key });
        rb.event({ acq: z.lane });
      }
      if (hb && k === bestE.hold) rb.event({ acq: 'z:' + z.id, cap: z.cap });
    }
    // in its bay: the next one may come into the holding bay
    if (hb && !poseLegs) rb.event({ rel: hb });
    if (poseLegs) { rb.addRail(poseLegs); if (hb) rb.event({ rel: hb }); }
    if (backFloor && dest.target) this.innerLeg(w, rb, dest.target.x, dest.target.z, true);
    else if (!poseLegs && dest.target && z.inner) {
      // unreachable targets end at the zone anchor (safe) instead of a straight line through obstacles
      this.innerLeg(w, rb, dest.target.x, dest.target.z);
    }
    // inside the pit a truck keeps the lane lock until it is parked
    if (z.lane) rb.event({ rel: z.lane });
    syncExitRoad();
    this.commit(w, rb, dest);
    return true;
  }

  /** Extend the planned route with a manoeuvre leg through `pts` (forward, or reversing). */
  appendLeg(pts: { x: number; z: number }[], rev: boolean) {
    const last = this.route[this.route.length - 1];
    const rb = new RouteBuilder(last ? last.p[last.p.length - 2] : this.x, last ? last.p[last.p.length - 1] : this.z);
    rb.addPts(pts, rev, rev ? V_REV : V_FREE);
    for (const c of rb.chunks) { c.san = true; this.route.push(c); }
    if (rb.chunks.length && this.arrived) { this.arrived = false; this.ci = this.route.length - rb.chunks.length; this.si = 0; }
  }

  private destAccessHint(dest: Dest): [number, number] {
    if ('port' in dest) { const p = EDGE_PORTS.find((q) => q.id === dest.port)!; return [p.i, p.j]; }
    const z = zoneById.get(dest.zone);
    return z ? z.entries[0].accessTile : [this.rti, this.rtj];
  }

  /** Cells this vehicle's off-road legs inside a zone should go round (Nav.bodyMask), if any: a resident machine
   *  working among parked trucks and machines (the loader) routes round them rather than up to them. */
  protected legAvoid(_w: World): Uint8Array | undefined { return undefined; }
  /** About to drive a planned manoeuvre (Chunk.yaw) from somewhere off its start (it came along a way it does not
   *  follow exactly, or backed off to let someone by): plan it again from here, returning true if it did. By
   *  default, a manoeuvre planned by poseLeg (Chunk.goal) is planned again by it, in one go, its lock events kept
   *  (those at its start at the start of the new one, the rest at its end); otherwise, or if it cannot be done in one
   *  go from here, it blends in from where it stands. */
  /** The legs of the planned manoeuvre it is on (from the current one on, those with its Chunk.goal). */
  private goalLegs(): Chunk[] {
    const g = this.route[this.ci]?.goal;
    if (!g) return [];
    let j = this.ci;
    while (j + 1 < this.route.length && sameGoal(this.route[j + 1].goal, g)) j++;
    return this.route.slice(this.ci, j + 1);
  }
  protected replanManeuver(w: World): boolean {
    const g = this.route[this.ci]?.goal;
    if (!g) return false;
    const j = this.ci + this.goalLegs().length - 1;
    // (one of the shapes worked out at once only, not searched for: pushed a little off its way it gets back onto it
    // so; a vehicle standing across it is not got round by searching — it waits for it on the way it has — and a
    // search, failing, cost a step a third of a second)
    const legs = this.poseLeg(w, { x: this.x, z: this.z, yaw: this.yaw }, { x: g[0], z: g[1], yaw: g[2] }, { lastRev: g[3] < 0 ? undefined : g[3] > 0, fwd: g[4] === 1, rev: g[4] === 2, quick: true });
    if (!legs || !legs.length) return false;
    const first = legs[0], last = legs[legs.length - 1];
    for (let k = this.ci; k <= j; k++) for (const ev of this.route[k].ev) {
      if (ev.done) continue;
      if (k === this.ci && ev.s <= 0.5) first.ev.push({ ...ev, s: 0 }); else last.ev.push({ ...ev, s: last.len });
    }
    this.route.splice(this.ci, j - this.ci + 1, ...legs);
    this.si = 0;
    w.stats.count('poseReplan');
    return true;
  }
  /** The turning radius its manoeuvres are planned at (m, at its centre: poseLeg, src/sim/posePlan.ts); 0: none are
   *  (the plain way, pure pursuit, docs/TRAFFIC.md). */
  poseR(): number { return 0; }
  /** Whether, coming into a zone to a target with a heading, it searches for its way onto it from the nearest point of
   *  the way in when no single curve from the nearest few does (poseLeg), rather than going the plain way: a machine
   *  working about the site (forklift, roller), not a visitor (a dump truck: only to a `down` spot). */
  protected poseSearch(): boolean { return false; }
  /** Whether its legs inside zone `zone` to a target with a heading are planned as poses (poseLeg): wherever it plans
   *  its manoeuvres, by default. */
  protected posesIn(_w: World, _zone: string): boolean { return this.poseR() > 0; }
  /** How far off the start of a planned manoeuvre it may stand when it gets to it, and still drive it as planned (m,
   *  rad; what it stands off fades out over RAIL_FADE metres): further off, it plans it again from there. A vehicle
   *  coming to one along the plain way (stopped a little short of it, its nose not yet round: a truck coming off a curve
   *  into a holding bay) more; a machine steering as planned throughout (steerR, the loader) less. */
  protected railTolerance(): [number, number] { return this.poseR() > 0 && !this.steerR ? [RAIL_TOL, RAIL_TOL_A] : [RAIL_REPLAN, 0.1]; }
  /** What its manoeuvres are planned with (src/sim/posePlan.ts): round the vehicles standing still about now unless
   *  `ahead` (Chunk.ahead). */
  protected poseRig(w: World, ahead: boolean): PoseRig { return bodyRig(w, this, ahead); }
  /** Whether a manoeuvre planned ahead (Chunk.ahead) is still clear of the vehicles about now, all the way (roads as
   *  planned): then it is driven as planned, not planned again. Never for a vehicle not planning its manoeuvres. */
  protected railClear(w: World, legs: Chunk[]): boolean {
    if (!this.poseR()) return false;
    const rig = this.poseRig(w, false), f = rig.fits(rig.veh, true, 'full', true);
    for (const c of legs) {
      if (!c.yaw) return false;
      for (let i = 0; i < c.yaw.length; i++) if (!f({ x: c.p[i * 2], z: c.p[i * 2 + 1], yaw: c.yaw[i] })) return false;
    }
    return legs.length > 0;
  }
  /** A manoeuvre (legs to drive along exactly, Chunk.yaw, each with its Chunk.goal) from `from` to `to` (PoseLegOpts),
   *  at its turning radius (poseR). Null where it has none, or plans none (it then drives the plain way, Nav.find's). */
  protected poseLeg(w: World, from: Pose, to: Pose, o: PoseLegOpts = {}): Chunk[] | null {
    if (!this.poseR()) return null;
    // (a manoeuvre planned ahead looks past the vehicles about: Chunk.ahead. In a plan worked out over several steps,
    // planPaced: as worked out on an earlier step of it, if it was)
    const pl = paced('pose', JSON.stringify([from, to, o]), () => {
      const rig = o.bays ? offBays(this.poseRig(w, !!o.ahead), this, o.bays) : this.poseRig(w, !!o.ahead);
      return planPose(w, from, [to], rig, { ...(o.fwd ? { lastRev: false, firstRev: false, maxCusps: 0 } : o.rev ? { lastRev: true, firstRev: true, maxCusps: 0 } : { lastRev: o.lastRev }), direct: o.direct, quick: o.quick });
    });
    if (!pl || !pl.exact) {
      // (a cheap first try failing is no miss: Vehicle.plan tries on)
      if (!o.quick) w.stats.count(this.kind === 'dumpTruck' ? 'truckPoseMiss' : 'poseMiss');
      return null;
    }
    const goal = [to.x, to.z, to.yaw, o.rev ? 1 : o.lastRev === undefined ? -1 : o.lastRev ? 1 : 0, o.fwd ? 1 : o.rev ? 2 : 0];
    for (const c of pl.legs) if (c.yaw) c.goal = goal;
    const first = pl.legs.find((c) => c.yaw);
    if (o.ahead && first) first.ahead = true;
    return pl.legs;
  }
  /** Held up for a few seconds by `b` in the way (a vehicle standing still, or nose to nose with one waiting for it;
   *  a person standing about): re-route round it (or give up the trip), returning true if it did. By default it
   *  waits, and pushes through as a last resort (see drive). */
  protected blockedBy(_w: World, _b: Entity): boolean { return false; }
  private innerLeg(w: World, rb: RouteBuilder, tx: number, tz: number, rev = false): boolean {
    const cls = this.tracked ? 2 : this.navCls;
    const av = this.legAvoid(w);
    const path = (av && w.nav.find(rb.lastX, rb.lastZ, tx, tz, cls, 14000, av)) || w.nav.find(rb.lastX, rb.lastZ, tx, tz, cls);
    if (!path) return false;
    for (const p of path) rb.add(p.x, p.z, rev, rev ? V_REV : V_FREE);
    return true;
  }

  /**
   * For a vehicle planning its manoeuvres (poseR): its turn in at a gate off the street, or out of it onto the street,
   * along road tiles `tiles` (their lane points `pts`, the first of tile k at `pi[k]`, heading `dirs[k]` into it), as a
   * manoeuvre at its turning radius, forwards, over the street's carriageway and the driveway (streetRig) — a long
   * vehicle swings across the street to turn in, as it must — not round the gate's corner at the lane points. In: from
   * three tiles short of the street's corner to the first tile inside the gate, the gate's check (its lock, held for
   * `hold` s at the stop short of it) on the way; out: from two tiles before the gate (one, if it turns there) to
   * three tiles past the corner.
   * The tiles it covers [k0, k1] (driven from the point of k0 to that of k1) and its legs; null if none.
   */
  private gateTurn(w: World, tiles: [number, number][], pts: V2[], pi: number[], dirs: number[], k: number): GateTurn | null {
    const g = GATE_TILES.find((q) => q.i === tiles[k][0] && q.j === tiles[k][1]);
    if (!g || !this.poseR()) return null;
    const din = dirs[k], gin = dirOf(g.inDir[0], g.inDir[1]);
    const turnAt = (q: number) => q > 0 && q + 1 < tiles.length && dirs[q] !== dirs[q + 1];
    let k0: number, k1: number, wait = -1;
    if (din === gin) {
      // (the street's corner the last turn before the gate, three straight tiles before it; on to the first inside)
      let kc = k - 1; while (kc > 0 && !turnAt(kc)) kc--;
      if (!turnAt(kc) || k - kc > 3) return null;
      // (or from the first tile ahead if it sets off closer than that: planned again on the street, waiting there)
      k0 = Math.max(1, kc - 3);
      k1 = this.poseR() > 8 && k + 2 < tiles.length && dirs[k + 2] === din ? k + 2 : k + 1;
      if (k0 >= kc || k1 >= tiles.length) return null;
      for (let q = k0 + 1; q <= kc; q++) if (dirs[q] !== dirs[k0 + 1]) return null;
    } else if (din === ((gin + 2) & 3)) {
      let kc = k; while (kc + 1 < tiles.length && !turnAt(kc)) kc++;
      if (!turnAt(kc) || kc - k > 3) return null;
      // (waiting for the gateway two tiles short of the gate if it comes straight down to it — all of it inside the
      // gate, clear of one turning in — on its way already from the tile before that, so that it stands there square
      // in its lane, not still swung out off the last bend across the way in)
      const kw = k >= 3 && dirs[k - 1] === din ? k - 2 : k - 1;
      k0 = kw >= 2 && dirs[kw] === din ? kw - 1 : kw;
      k1 = this.poseR() > 8 && kc + 4 < tiles.length ? kc + 4 : kc + 3;
      if (k0 < 1 || k1 >= tiles.length) return null;
      for (let q = kc + 1; q <= k1; q++) if (dirs[q] !== dirs[kc + 1]) return null;
      wait = kw;
    } else return null;
    const at = (q: number): Pose => { const p = pts[pi[q]], d = q + 1 < tiles.length ? dirs[q + 1] : dirs[q]; return { x: p.x, z: p.z, yaw: Math.atan2(DX[d], DZ[d]) }; };
    // try widened gate throat lanes (±1.95 m, strictly inside gate tile [20, 24]) first so non-crossing right turns
    // pass simultaneously (T26); long-radius vehicles fall back to standard ±1.5 m lanes when their sweep needs room
    const rig = streetRig(w, this, onStreet, 'street');
    for (const extra of [0.45, 0]) {
      const widen = (P: Pose, dir: number): Pose => { const rx = -DZ[dir], rz = DX[dir]; return { x: P.x + rx * extra, z: P.z + rz * extra, yaw: P.yaw }; };
      const A = din === gin ? at(k0) : widen(at(k0), din);
      const W = wait > k0 ? widen(at(wait), din) : A;
      const B = din === gin ? widen(at(k1), din) : at(k1);
      const L = Math.hypot(W.x - A.x, W.z - A.z);
      const straight = L > 0.5 && Math.abs(angleDiff(A.yaw, W.yaw)) < 0.01 && Math.abs((W.x - A.x) * Math.cos(A.yaw) - (W.z - A.z) * Math.sin(A.yaw)) < 0.05;
      const legs = turnLeg(w, straight ? W : A, B, rig, true);
      if (legs) {
        if (straight) legs.unshift({ p: [A.x, A.z, W.x, W.z], yaw: [A.yaw, A.yaw], rev: false, vmax: legs[0].vmax, ev: [], len: L, san: true });
        return { k0, k1, legs, wait: straight ? L : -1 };
      }
    }
    w.stats.count('gateTurnMiss');
    return null;
  }

  /** A turn at a junction or corner of the site roads (siteJunction) at road tile `kc` along `tiles`: planned at its
   *  turning radius from up to three straight tiles before it to up to three after (turnLeg), so that it swings no wider
   *  than it must and comes out of it square in its lane. Null: not a turn there, or none planned. */
  private juncTurn(w: World, tiles: [number, number][], pts: V2[], pi: number[], dirs: number[], kc: number, minK0 = 1): GateTurn | null {
    if (kc + 1 >= tiles.length) return null;
    const din = dirs[kc], dout = dirs[kc + 1];
    if (din === dout || ((din + 2) & 3) === dout) return null;
    let k0 = kc;
    while (k0 - 1 >= minK0 && kc - (k0 - 1) <= 3 && dirs[k0 - 1] === din) k0--;
    let k1 = kc;
    for (let c = kc + 1; c <= Math.min(kc + 3, tiles.length - 2) && dirs[c] === dout && dirs[c + 1] === dout; c++) k1 = c;
    if (k0 === kc || k1 === kc) return null;
    const at = (q: number): Pose => { const p = pts[pi[q]], d = dirs[q + 1]; return { x: p.x, z: p.z, yaw: Math.atan2(DX[d], DZ[d]) }; };
    // (planned before it gets there, the vehicles about not looked at: kept off the bays beside the road, where they
    // stand, if it can — some lie so near a junction that no turn there at its radius keeps off them)
    const rig = streetRig(w, this, (x, z) => w.isRoadAt(x, z), 'road');
    let legs = turnLeg(w, at(k0), at(k1), offBays(rig, this, []), true);
    if (!legs) { legs = turnLeg(w, at(k0), at(k1), rig, true); if (legs) w.stats.count('juncTurnOverBay'); }
    if (!legs) { w.stats.count('juncTurnMiss'); return null; }
    w.stats.count('juncTurn');
    return { k0, k1, legs: roadPace(legs), wait: -1, junc: kc };
  }
  /** The way out of the junction at road tile `kc` along `tiles` it is to stand clear of the junction on, its own lane
   *  beyond it as far as all of it then reaches, with a margin ([x0, z0, x1, z1], LockEv.clr). */
  private juncClear(tiles: [number, number][], pts: V2[], pi: number[], dirs: number[], kc: number): number[] {
    const [i, j] = tiles[kc], d = kc + 1 < tiles.length ? dirs[kc + 1] : dirs[kc];
    const cx = tileCx(i), cz = tileCz(j), px = -DZ[d], pz = DX[d];
    const P = kc + 1 < tiles.length ? pts[pi[kc + 1]] : { x: cx, z: cz };
    const lat = (P.x - cx) * px + (P.z - cz) * pz, a0 = 2, a1 = 2 + this.rearExtent() + this.halfL + 1.5;
    const xs = [cx + DX[d] * a0 + px * (lat - 1.3), cx + DX[d] * a1 + px * (lat + 1.3)];
    const zs = [cz + DZ[d] * a0 + pz * (lat - 1.3), cz + DZ[d] * a1 + pz * (lat + 1.3)];
    return [Math.min(...xs), Math.min(...zs), Math.max(...xs), Math.max(...zs)];
  }

  /** The site-road stretch a wheeled vehicle not wide itself drives into out of the junction at road tile `kc` along
   *  `tiles`, and its road direction there (LockEv.out, od): none for a wide machine, nor past the route's end. */
  private juncOut(w: World, tiles: [number, number][], dirs: number[], kc: number): { out?: string; od?: number } {
    if (this.halfW >= 1.55 || this.tracked || kc + 1 >= tiles.length) return {};
    const out = siteRoadSeg(w, tiles[kc + 1][0], tiles[kc + 1][1]);
    return out ? { out, od: dirs[kc + 1] } : {};
  }

  private addRoad(w: World, rb: RouteBuilder, tiles: [number, number][], sdir: number, toPort: boolean, exit?: RoadExit, entry?: RoadEntry): boolean {
    const pts = w.roads.toPoints(tiles, sdir);
    // the first lane point of each tile and the heading into it (a U-turn gives a tile two points)
    const tp: number[] = [], dirs: number[] = [];
    for (let k = 0, q = 0; k < tiles.length; k++) {
      const din = k > 0 ? dirOf(tiles[k][0] - tiles[k - 1][0], tiles[k][1] - tiles[k - 1][1]) : sdir;
      const dout = k < tiles.length - 1 ? dirOf(tiles[k + 1][0] - tiles[k][0], tiles[k + 1][1] - tiles[k][1]) : din;
      tp.push(q); dirs.push(din); q += ((din + 2) & 3) === dout ? 2 : 1;
    }
    // turning in at a gate or out of it: a manoeuvre (gateTurn) in place of the lane points it covers, from its first
    // tile's on
    const turns = new Map<number, GateTurn>();
    if (this.poseR()) for (let q = 1; q < tiles.length; q++) {
      if (!GATE_TILES.some((g) => g.i === tiles[q][0] && g.j === tiles[q][1])) continue;
      const t = this.gateTurn(w, tiles, pts, tp, dirs, q);
      if (t) turns.set(t.k0, t);
    }
    // through a junction or corner of the site roads (a vehicle planning its turns): turning there, likewise
    // (juncTurn), where no turn at a gate covers it; turning or not, one at a time (docs/TRAFFIC.md T19): its lock
    // taken two tiles short of it — at the start of the turn planned there — only with room to stand clear of it on the
    // far side (LockEv.clr, boxBusy: never stopping in it behind one standing there), handed back as all of it is out
    // of it, at the end of the turn or two tiles past it
    const planned = this.poseR() > 0 && !this.tracked, juncs: number[] = [];
    if (planned) for (let q = 0; q < tiles.length; q++) if (siteJunction(w, tiles[q][0], tiles[q][1])) juncs.push(q);
    const acqAt = new Map<number, Omit<LockEv, 's'>[]>(), relAt = new Map<number, string[]>(), start: Omit<LockEv, 's'>[] = [];
    const sched = <T,>(m: Map<number, T[]>, k: number, x: T) => { const l = m.get(k); if (l) l.push(x); else m.set(k, [x]); };
    // (setting off from a zone onto the road at or just by a junction: its way off the bay or out of the zone sweeps
    // it — its lock taken before it moves off, Vehicle.plan's start)
    const fromZone = planned && !!this.zoneId;
    // (off a bay beside the road, RoadExit, to turn at a junction just by its way out — its way out ending in the
    // junction, square to the road it turns along: one manoeuvre straight from the bay onto its lane past the
    // junction, lined up; its locks handed back as far along it as on the way out)
    let exitTurn: GateTurn | null = null;
    if (exit) {
      if (exit.inner) {
        // area-zone exit meeting a site road from the side: walk back from the last off-road point of the exit polyline
        // until a smooth forward curve at turning radius onto the lane ahead succeeds (T21)
        let m0 = exit.pts.length - 1;
        while (m0 > 0 && w.isRoadAt(exit.pts[m0].x, exit.pts[m0].z)) m0--;
        let k1 = 0, pickM = -1, legs: Chunk[] | null = null;
        const kc0 = juncs.find((q) => q <= 1);
        const c0 = kc0 !== undefined ? kc0 + 1 : 1;
        for (let m = m0; !legs && m >= 0; m--) {
          const p = exit.pts[m];
          const a = m > 0 ? exit.pts[m - 1] : p, b = m > 0 ? p : exit.pts[1];
          if (!b || (a.x === b.x && a.z === b.z)) continue;
          const from: Pose = { x: p.x, z: p.z, yaw: Math.atan2(b.x - a.x, b.z - a.z) };
          for (let c = c0; !legs && c <= Math.min(c0 + 4, tiles.length - 1); c++) {
            if (c > c0 && dirs[c] !== dirs[c0]) break;
            const tpC = pts[tp[c]], dout = c + 1 < tiles.length ? dirs[c + 1] : dirs[c];
            if (dout !== dirs[c0]) break;
            legs = this.poseLeg(w, from, { x: tpC.x, z: tpC.z, yaw: Math.atan2(DX[dout], DZ[dout]) }, { fwd: true, direct: true, quick: true, ahead: true });
            if (legs) { k1 = c; pickM = m; }
          }
        }
        if (legs && pickM >= 0) {
          if (exit.clear === 0) for (const k of exit.rels) rb.event({ rel: k });
          for (let k = 1; k <= pickM; k++) {
            rb.add(exit.pts[k].x, exit.pts[k].z, false, V_FREE);
            if (k === exit.clear) for (const r of exit.rels) rb.event({ rel: r });
          }
          legs = roadPace(legs);
          if (exit.clear > pickM && exit.rels.length) {
            let s = 0, prev: V2 = exit.pts[pickM];
            for (let k = pickM + 1; k <= Math.min(exit.clear, exit.pts.length - 1); k++) {
              s += Math.hypot(exit.pts[k].x - prev.x, exit.pts[k].z - prev.z);
              prev = exit.pts[k];
            }
            let li = 0;
            while (li < legs.length - 1 && s > legs[li].len) { s -= legs[li].len; li++; }
            for (const k of exit.rels) legs[li].ev.push({ rel: k, s: Math.min(s, legs[li].len) });
          }
          exitTurn = { k0: 0, k1, legs, wait: -1, ...(kc0 !== undefined && kc0 < k1 ? { junc: kc0 } : {}) };
          turns.set(0, exitTurn);
          w.stats.count('exitTurn');
        }
      }
      const kc = !exit.inner ? juncs.find((q) => q <= 1) : undefined, din = kc !== undefined ? dirs[kc] : -1, dout = kc !== undefined && kc + 1 < tiles.length ? dirs[kc + 1] : -1;
      if (kc !== undefined && dout >= 0 && din !== dout && ((din + 2) & 3) !== dout) {
        // (onto the nearest of the next few tiles' lane points it gets to so — the bay may stand too near the junction to
        // turn onto the first — round the vehicles standing about: by their bodies as they are, if not by the rounder,
        // wider shapes it plans round, the forklift that unloaded it standing by its side clear of its way out)
        let k1 = kc, legs: Chunk[] | null = null;
        for (const ahead of [false, true]) for (let c = kc + 1; !legs && c <= Math.min(kc + 5, tiles.length - 2) && dirs[c] === dout && dirs[c + 1] === dout; c++) {
          const p = pts[tp[c]];
          legs = this.poseLeg(w, { x: this.x, z: this.z, yaw: this.yaw }, { x: p.x, z: p.z, yaw: Math.atan2(DX[dout], DZ[dout]) }, { fwd: true, direct: true, quick: true, ahead });
          if (legs && ahead) { if (clearOfStill(w, this, legs, 0.5)) for (const l of legs) l.ahead = false; else legs = null; }
          k1 = c;
        }
        if (legs) {
          legs = roadPace(legs);
          let s = 0, prev = { x: this.x, z: this.z };
          for (const q of exit.pts.slice(0, exit.clear + 1)) { s += Math.hypot(q.x - prev.x, q.z - prev.z); prev = q; }
          let li = 0;
          while (li < legs.length - 1 && s > legs[li].len) { s -= legs[li].len; li++; }
          for (const k of exit.rels) legs[li].ev.push({ rel: k, s: Math.min(s, legs[li].len) });
          exitTurn = { k0: 0, k1, legs, wait: -1, junc: kc };
          turns.set(0, exitTurn);
          w.stats.count('exitTurn');
        } else w.stats.count('exitTurnMiss');
      }
      if (!exitTurn) {
        if (exit.inner) {
          if (exit.clear === 0) for (const k of exit.rels) rb.event({ rel: k });
          for (let k = 1; k < exit.pts.length; k++) { rb.add(exit.pts[k].x, exit.pts[k].z, false, V_FREE); if (k === exit.clear) for (const r of exit.rels) rb.event({ rel: r }); }
        } else {
          if (exit.clear < 0) for (const k of exit.rels) rb.event({ rel: k });
          exit.pts.forEach((q, k) => { rb.add(q.x, q.z, false, V_FREE); if (k === exit.clear) for (const r of exit.rels) rb.event({ rel: r }); });
        }
      }
    }
    // (into a bay beside the road, RoadEntry, its way in setting off just past a junction it turns at: one manoeuvre
    // from the way up to the junction straight into the bay, lined up — its place in the bay waited for before the
    // junction's; the junction handed back as all of it is out of it)
    let entryTurn: GateTurn | null = null;
    const kl = juncs.length ? juncs[juncs.length - 1] : -1;
    if (entry?.pose && !toPort && kl >= 2 && kl >= tiles.length - 2 && kl + 1 < tiles.length) {
      const din = dirs[kl], dout = dirs[kl + 1];
      let k0 = kl;
      while (k0 - 1 >= 1 && kl - (k0 - 1) <= 3 && dirs[k0 - 1] === din) k0--;
      if (din !== dout && ((din + 2) & 3) !== dout && k0 < kl && ![...turns.values()].some((o) => k0 <= o.k1 && o.k0 <= tiles.length - 1)) {
        const p = pts[tp[k0]], planned = this.poseLeg(w, { x: p.x, z: p.z, yaw: Math.atan2(DX[din], DZ[din]) }, entry.pose, { fwd: true, direct: true, ahead: true, bays: [entry.zone] });
        if (planned) {
          const legs = roadPace(planned);
          const { li, s } = pastJunction(legs, tiles[kl][0], tiles[kl][1], dout, 2 + this.rearExtent() + 0.5);
          legs[li].ev.push({ rel: `junc:${tiles[kl][0]},${tiles[kl][1]}`, s });
          entryTurn = { k0, k1: tiles.length - 1, legs, wait: -1, junc: kl };
          turns.set(k0, entryTurn);
          w.stats.count('entryTurn');
        } else w.stats.count('entryTurnMiss');
      }
    }
    if (fromZone) for (let d = 0; d < 4; d++) {
      const i = tiles[0][0] + DX[d], j = tiles[0][1] + DZ[d];
      if (!siteJunction(w, i, j) || tiles.slice(0, 4).some(([a, b]) => a === i && b === j)) continue;
      start.push({ acq: `junc:${i},${j}` });
      sched(relAt, Math.min(2, tiles.length - 1), `junc:${i},${j}`);
    }
    let zoneEv = entry?.ev ?? [];
    const safeHold = (k: number, skip?: GateTurn) => {
      if (k > 1 && dirs[k - 1] === dirs[k]
        && !siteJunction(w, tiles[k - 1][0], tiles[k - 1][1])
        && !GATE_TILES.some((g) => Math.abs(g.i - tiles[k - 1][0]) + Math.abs(g.j - tiles[k - 1][1]) <= 3)
        && ![...turns.values()].some((o) => o !== skip && k - 1 > o.k0 && k - 1 <= o.k1)) return k - 1;
      return k;
    };
    for (const kc of juncs) {
      const key = `junc:${tiles[kc][0]},${tiles[kc][1]}`;
      const early = fromZone && kc <= 3;
      // for a bay exiting into a junction's approach (kc >= 1), also check the approach lane between the exit merge
      // and the junction so an exiting vehicle does not steal the junction lock over a vehicle ahead of it on the road
      let clr2: number[] | undefined;
      if (early && exit && !exit.inner && kc >= 1) {
        const d = dirs[kc], px = -DZ[d], pz = DX[d];
        const pe = exit.pts[exit.pts.length - 1];
        const jx = tileCx(tiles[kc][0]) - DX[d] * 2, jz = tileCz(tiles[kc][1]) - DZ[d] * 2;
        const xs = [pe.x - DX[d] * 24 + px * -1.3, pe.x - DX[d] * 24 + px * 1.3, jx + px * -1.3, jx + px * 1.3];
        const zs = [pe.z - DZ[d] * 24 + pz * -1.3, pe.z - DZ[d] * 24 + pz * 1.3, jz + pz * -1.3, jz + pz * 1.3];
        clr2 = [Math.min(...xs), Math.min(...zs), Math.max(...xs), Math.max(...zs), d];
      }
      const ev: Omit<LockEv, 's'> = { acq: key, clr: this.juncClear(tiles, pts, tp, dirs, kc), ...(clr2 ? { clr2 } : {}), ...this.juncOut(w, tiles, dirs, kc) };
      if (exitTurn && kc === exitTurn.junc) {
        if (exit?.inner) sched(acqAt, 0, ev); else start.push(ev);
        const { li, s } = pastJunction(exitTurn.legs, tiles[kc][0], tiles[kc][1], dirs[kc + 1], 2 + this.rearExtent() + 0.5);
        exitTurn.legs[li].ev.push({ rel: key, s });
        continue;
      }
      // (the zone's locks first, where its way in sets off just past this junction)
      const evs = entry && !toPort && kc === kl && kl >= tiles.length - 2 ? (zoneEv = [], [...entry.ev, ev]) : [ev];
      if (entryTurn && kc === entryTurn.junc) {
        if (early) start.push(...evs); else for (const e of evs) sched(acqAt, safeHold(entryTurn.k0, entryTurn), e);
        continue;
      }
      const t = this.juncTurn(w, tiles, pts, tp, dirs, kc, fromZone && !exit?.inner && kc <= 2 ? 0 : 1);
      if (t && ![...turns.values()].some((o) => t.k0 <= o.k1 && o.k0 <= t.k1)) {
        turns.set(t.k0, t);
        // hold short of the junction turn's sweep by one tile when straight approach room exists, so a waiting
        // vehicle's front bumper stays clear of an oncoming vehicle finishing its turn out of the junction (T38)
        if (early) start.push(...evs); else for (const e of evs) sched(acqAt, safeHold(t.k0, t), e);
        const { li, s } = pastJunction(t.legs, tiles[kc][0], tiles[kc][1], dirs[kc + 1], 2 + this.rearExtent() + 0.5);
        t.legs[li].ev.push({ rel: key, s });
      } else {
        // straight through a junction: also hold back up to 3–4 tiles short of the junction when straight approach room
        // exists, so a long vehicle waiting to cross does not poke its nose into another vehicle's junction turn (T38)
        let ak = Math.max(0, kc - 2);
        ak = safeHold(safeHold(ak));
        if (early) start.push(...evs); else for (const e of evs) sched(acqAt, ak, e);
        sched(relAt, Math.min(kc + 2, tiles.length - 1), key);
      }
    }
    // (a machine not planning its turns, tracked or wheeled: through a junction one at a time all the same, its lock
    // taken two tiles short of it with room to stand clear of it on the far side, handed back two tiles past it —
    // never standing in one another vehicle has taken, docs/TRAFFIC.md T28)
    if (!planned && this.kind !== 'car') for (let kc = 0; kc < tiles.length; kc++) {
      if (!siteJunction(w, tiles[kc][0], tiles[kc][1])) continue;
      const key = `junc:${tiles[kc][0]},${tiles[kc][1]}`, ev = { acq: key, clr: this.juncClear(tiles, pts, tp, dirs, kc), ...this.juncOut(w, tiles, dirs, kc) };
      if (kc <= 1) start.push(ev); else sched(acqAt, kc - 2, ev);
      sched(relAt, Math.min(kc + 2, tiles.length - 1), key);
    }
    // city street intersections: one vehicle passes through at a time so turning cars never cut across oncoming traffic (T22)
    for (let q = 1; q < tiles.length; q++) {
      if (!cityJunction(w, tiles[q][0], tiles[q][1])) continue;
      const key = `cjunc:${tiles[q][0]},${tiles[q][1]}`;
      sched(acqAt, Math.max(0, q - 2), { acq: key });
      sched(relAt, Math.min(q + 2, tiles.length - 1), key);
    }
    if (this.halfW >= 1.55) {
      // wide machines (excavator, bulldozer, pile rig) reserve every straight site-road stretch of their way along the
      // roads, all at once before they set off (LockEv.seg, takeWide): oncoming trucks wait short of the junction into
      // one, or on the street short of the gate, instead of meeting one head on (docs/TRAFFIC.md T6) — and never stand
      // in a stretch it has yet to go along, waiting for one to come out of the stretch it is on (T28). Each is handed
      // back as it drives off it.
      const seg: WideSeg[] = [];
      let curSeg = '';
      for (let q = 0; q < tiles.length; q++) {
        const k = siteRoadSeg(w, tiles[q][0], tiles[q][1]);
        if (k === curSeg) continue;
        if (curSeg) sched(relAt, q, curSeg);
        if (k && !seg.some((x) => x.key === k)) {
          const via = q >= 1 && siteJunction(w, tiles[q - 1][0], tiles[q - 1][1]) ? `junc:${tiles[q - 1][0]},${tiles[q - 1][1]}` : '';
          seg.push({ key: k, dir: dirs[q], via });
        }
        curSeg = k;
      }
      if (curSeg) sched(relAt, tiles.length, curSeg);
      // (where it sets off, even from the edge of the map: tried at the gate instead, it waited in the gateway for
      // the trucks going out, and stood in their way)
      if (seg.length) start.unshift({ acq: seg[0].key, seg });
    }
    if (start.length) {
      if (rb.chunks.length) rb.chunks[0].ev.push(...start.map((e) => ({ ...e, s: 0 })));
      else for (const e of start) rb.event(e);
    }
    // (events due at a tile's lane point: at the first one driven over from there on)
    let due = 0;
    const emit = (k: number) => {
      for (; due <= k; due++) {
        for (const key of relAt.get(due) ?? []) rb.event({ rel: key });
        for (const ev of acqAt.get(due) ?? []) rb.event(ev);
      }
    };
    let turn: GateTurn | null = null;
    // map points back to tiles (U-turns produce 2 points)
    let pi0 = 0;
    for (let k = 0; k < tiles.length; k++) {
      if (!turn) turn = turns.get(k) ?? null;
      if (turn && k > turn.k0 && k <= turn.k1) {
        if (k === turn.k1) {
          // (the turn ends at this tile's lane point: on from there)
          pi0 = k + 1 < tp.length ? tp[k + 1] : pts.length;
          turn = null;
        }
        continue;
      }
      let pi = pi0;
      const [i, j] = tiles[k];
      const kind = w.roads.at(i, j);
      const din = k > 0 ? dirOf(i - tiles[k - 1][0], j - tiles[k - 1][1]) : sdir;
      const dout = k < tiles.length - 1 ? dirOf(tiles[k + 1][0] - i, tiles[k + 1][1] - j) : din;
      const count = ((din + 2) & 3) === dout ? 2 : 1;
      const skip = k === 0 || (!toPort && k === tiles.length - 1);
      const gate = GATE_TILES.find((g) => g.i === i && g.j === j);
      const vmax = gate ? 3 : kind === 1 ? V_CITY : V_SITE;
      if (gate && !skip && DX[din] === gate.inDir[0] && DZ[din] === gate.inDir[1]) {
        // stop for gate check before entering the gate tile
        const gx = tileCx(i) - DX[din] * 1.6, gz = tileCz(j) - DZ[din] * 1.6;
        const p = pts[pi];
        rb.add(gx + (p.x - tileCx(i)) * (DX[din] ? 0 : 1), gz + (p.z - tileCz(j)) * (DZ[din] ? 0 : 1), false, 3);
        rb.event({ acq: `gate:${i},${j}`, hold: 2.2 }, 0, false, 3);
        rb.event({ rel: `gate:${i},${j}` }, 7, false, 3);
      }
      for (let c = 0; c < count; c++) {
        if (!skip || (turn && k === turn.k0 && c === 0)) rb.add(pts[pi].x, pts[pi].z, false, vmax);
        pi++;
      }
      pi0 = pi;
      emit(k);
      if (turn && k === turn.k0) {
        // (the turn from here, the gate's check on it: its lock taken and held at the stop short of the gate, handed
        // back 7 m on, as on the lane points)
        const legs = turn.legs;
        for (let q = turn.k0 + 1; q <= turn.k1; q++) {
          const g = GATE_TILES.find((t) => t.i === tiles[q][0] && t.j === tiles[q][1]);
          if (!g || dirs[q] !== dirOf(g.inDir[0], g.inDir[1])) continue;
          // gate check stop inside the gate line, clear of outbound right-turning rear swing (T26)
          const sx = tileCx(g.i) + g.inDir[0] * 0.8, sz = tileCz(g.j) + g.inDir[1] * 0.8;
          let best = { li: 0, s: 0, d: Infinity };
          for (let li = 0; li < legs.length; li++) {
            const P = legs[li].p; let acc = 0;
            for (let m = 0; m < P.length / 2; m++) {
              if (m > 0) acc += Math.hypot(P[m * 2] - P[m * 2 - 2], P[m * 2 + 1] - P[m * 2 - 1]);
              const d = Math.abs((P[m * 2] - sx) * g.inDir[0] + (P[m * 2 + 1] - sz) * g.inDir[1]);
              if (d < best.d) best = { li, s: acc, d };
            }
          }
          const key = `gate:${g.i},${g.j}`, L = legs[best.li];
          L.ev.push({ acq: key, hold: 2.2, s: best.s }, { rel: key, s: Math.min(L.len, best.s + 7) });
        }
        // (the gateway, the driveway and the gate, one vehicle turning at a time, in or out: one turning in from the
        // far lane sweeps across the way out, one turning out across the way in — the other waits where its own turn
        // begins, on the street or a tile short of the gate inside, not nose to nose with it in the driveway)
        const gt = tiles.slice(turn.k0, turn.k1 + 1).find(([i, j]) => GATE_TILES.some((g) => g.i === i && g.j === j));
        // (taken at the end of the way up to it, so that it pulls up there for it; going out, at its waiting place on
        // its way, GateTurn.wait)
        // (two-way gate passage, T26: cap 2 with remaining-sweep overlap check `gateTurnConflict` — non-crossing
        // right-turns pass side by side on the ±2.1 m gate lanes while crossing turns yield FIFO)
        const key = gt ? `gate:${gt[0]},${gt[1]}:turn` : '', last = legs[legs.length - 1];
        if (key) {
          if (turn.wait < 0.3) {
            // inbound through the gate: do not take the gate turn lock while the inbound lane just inside the gate has
            // no room for this vehicle — stopping in the gateway still holding the turn lock blocks outbound traffic
            // and deadlocks R1/R2 (docs/TRAFFIC.md T27)
            const g = GATE_TILES.find((q) => q.i === gt![0] && q.j === gt![1])!;
            const dx = g.inDir[0], dz = g.inDir[1], px = -dz, pz = dx;
            const cx = tileCx(g.i), cz = tileCz(g.j), lat = laneOffsetFor(2);
            const a0 = 2, a1 = 2 + this.halfL + 2.0;
            const xs = [cx + dx * a0 + px * (lat - 1.3), cx + dx * a1 + px * (lat + 1.3)];
            const zs = [cz + dz * a0 + pz * (lat - 1.3), cz + dz * a1 + pz * (lat + 1.3)];
            // (and not while a wide machine has the road in from the gate to go out along it: it waits on the street,
            // wideAgainst, docs/TRAFFIC.md T28)
            const gi = tiles.findIndex(([i, j], k) => k >= turn!.k0 && k <= turn!.k1 && i === gt![0] && j === gt![1]);
            rb.event({ acq: key, cap: 2, clr: [Math.min(...xs), Math.min(...zs), Math.max(...xs), Math.max(...zs)], ...this.juncOut(w, tiles, dirs, gi) });
          } else {
            let s = turn.wait, li = 0;
            while (li < legs.length - 1 && s > legs[li].len) { s -= legs[li].len; li++; }
            legs[li].ev.push({ acq: key, cap: 2, s: Math.min(s, legs[li].len) });
          }
          last.ev.push({ rel: key, s: last.len });
        }
        rb.addRail(legs);
      }
    }
    emit(tiles.length);
    if (!entryTurn) for (const e of zoneEv) rb.event(e, 0, false, V_SITE);
    return !!entryTurn;
  }

  private commit(w: World, rb: RouteBuilder, dest: Dest) {
    for (const c of rb.chunks) c.ev.sort((a, b) => a.s - b.s || (a.rel ? -1 : 1));
    this.route = rb.chunks;
    this.ci = 0; this.si = 0; this.cs = 0; this.lockT = 0;
    this.arrived = this.route.length === 0;
    this.dock = null;
    this.lastDest = JSON.parse(JSON.stringify(dest)) as Dest;
    if ('port' in dest) {
      this.destPort = dest.port; this.destZone = '';
      if (this.arrived) this.finishRoute(w);
    } else {
      this.destPort = ''; this.destZone = dest.zone;
      if (this.arrived) this.zoneId = dest.zone;
    }
  }

  /** Enter the map at a port, heading inward. */
  spawnAt(w: World, portId: string) {
    const p = EDGE_PORTS.find((q) => q.id === portId)!;
    const inward = p.i === 0 ? 0 : p.i === 51 ? 2 : p.j === 0 ? 1 : 3;
    const off = 1.9;
    const rx = -DZ[inward], rz = DX[inward];
    this.x = tileCx(p.i) + rx * off - DX[inward] * 1.5; this.z = tileCz(p.j) + rz * off - DZ[inward] * 1.5;
    this.yaw = Math.atan2(DX[inward], DZ[inward]);
    this.y = 0;
    this.rti = p.i; this.rtj = p.j; this.rdir = inward;
    this.zoneId = ''; this.offsite = false; this.active = true; this.arrived = true; this.route = [];
    this.speed = 0;
    this.snapshot();
    void w;
  }

  /** Teleport-free placement into a zone pose (used for initial scenario). */
  placeInZone(zoneId: string, x?: number, z?: number, yaw?: number) {
    const zd: ZoneDef | undefined = zoneById.get(zoneId);
    if (!zd) return;
    this.x = x ?? zd.pose.x; this.z = z ?? zd.pose.z; this.yaw = yaw ?? zd.pose.yaw;
    this.zoneId = zoneId; this.arrived = true; this.route = [];
    this.snapshot();
  }

}
