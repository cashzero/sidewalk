/**
 * Manoeuvres for wheeled machines that cannot turn on the spot (docs/EARTHWORK.md, pose planning): from where a
 * machine stands and the way it faces to where it has to stand and the way it has to face there, along arcs no
 * tighter than its turning radius and straights, backing where it has to (Reeds–Shepp paths, src/sim/reedsShepp.ts).
 * The machine is lined up on the way, never squared up on the spot when it gets there.
 *
 * The candidates are taken cheapest first (length, with each change of direction and every metre driven backwards
 * counting extra), and the first one whose every pose the caller's check accepts (the ground under the machine, the
 * other vehicles, the pile) is the manoeuvre.
 */
import { rsCusps, rsPaths, rsSample, type Pose, type RSPose } from './reedsShepp.ts';

export interface ManeuverOpts {
  /** It has to set off backwards (true: it stands nose into a face) or forwards (false); either if unset. */
  firstRev?: boolean;
  /** It has to arrive backwards (true) or forwards (false: bucket first, to a face or over a truck); either if unset. */
  lastRev?: boolean;
  /** At most this many changes of direction (default 2). */
  maxCusps?: number;
  /** For the first `skip` metres of the way, poses are checked with `okNear` instead (it starts with its bucket in
   *  the face, or its nose over a truck or the pit edge, and backs out of there: its nose need not be clear yet). */
  skip?: number;
  okNear?: (p: RSPose) => boolean;
  /** No longer than this (m). */
  maxLen?: number;
  /** Lengths it may first back straight out by (m), before turning (out of a cut in the face, with the pile on both
   *  sides of it): back along the way it drove in, checked with `okNear` all the way; the cheapest manoeuvre of all
   *  is taken. Only setting off backwards. */
  straightBack?: number[];
}
export interface Maneuver { poses: RSPose[]; len: number; cusps: number; cost: number }

/** A change of direction counts as this many metres more, each metre backwards as this much more, and each radian
 *  turned as this many metres (no going round three quarters of a circle forwards to save backing a few metres). */
const CUSP_COST = 3, REV_COST = 0.3, TURN_COST = 2;
/** No leg between changes of direction shorter than this (m): no nudging forwards half a metre to back out again. */
const MIN_RUN = 0.8;
/** Poses checked along the way this far apart (m). */
export const MANEUVER_STEP = 0.5;

export function maneuver(a: Pose, b: Pose, r: number, ok: (p: RSPose) => boolean, o: ManeuverOpts = {}): Maneuver | null {
  const maxC = o.maxCusps ?? 2, skip = o.skip ?? 0;
  let best: Maneuver | null = null;
  for (const d of o.straightBack ?? [0]) {
    if (d <= 0) { const m = rsManeuver(a, b, r, ok, o); if (m && (!best || m.cost < best.cost)) best = m; continue; }
    // straight back out by d first, then on from there (backing on, or forwards after a change of direction)
    const fx = Math.sin(a.yaw), fz = Math.cos(a.yaw), n = Math.ceil(d / MANEUVER_STEP);
    const pre: RSPose[] = [{ x: a.x, z: a.z, yaw: a.yaw, rev: true }];
    let clear = true;
    for (let i = 1; i <= n && clear; i++) {
      const s = (d * i) / n, p = { x: a.x - fx * s, z: a.z - fz * s, yaw: a.yaw, rev: true };
      if (o.okNear ? !o.okNear(p) : s > skip && !ok(p)) clear = false;
      pre.push(p);
    }
    // (no further back either)
    if (!clear) break;
    const m = rsManeuver(pre[n], b, r, ok, { ...o, firstRev: undefined, skip: 0, maxLen: o.maxLen === undefined ? undefined : o.maxLen - d });
    if (!m) continue;
    const fwd = m.poses.length > 1 && !m.poses[1].rev, cusps = m.cusps + (fwd ? 1 : 0);
    if (cusps > maxC) continue;
    const cost = m.cost + d * (1 + REV_COST) + (fwd ? CUSP_COST : 0);
    if (!best || cost < best.cost) best = { poses: [...pre, ...m.poses.slice(1)], len: m.len + d, cusps, cost };
  }
  return best;
}

function rsManeuver(a: Pose, b: Pose, r: number, ok: (p: RSPose) => boolean, o: ManeuverOpts): Maneuver | null {
  const maxC = o.maxCusps ?? 2;
  const cands: { segs: ReturnType<typeof rsPaths>[number]; cost: number; cusps: number }[] = [];
  for (const p of rsPaths(a, b, r)) {
    if (!p.segs.length) { cands.push({ segs: p, cost: 0, cusps: 0 }); continue; }
    const cusps = rsCusps(p);
    if (cusps > maxC || (o.maxLen !== undefined && p.len > o.maxLen)) continue;
    if (o.firstRev !== undefined && (p.segs[0].t < 0) !== o.firstRev) continue;
    if (o.lastRev !== undefined && (p.segs[p.segs.length - 1].t < 0) !== o.lastRev) continue;
    // runs between changes of direction
    let run = 0, short = false, rev = 0, turn = 0;
    for (let i = 0; i < p.segs.length; i++) {
      const sg = p.segs[i], l = Math.abs(sg.t) * r;
      if (sg.t < 0) rev += l;
      if (sg.k !== 1) turn += Math.abs(sg.t);
      if (i > 0 && (sg.t < 0) !== (p.segs[i - 1].t < 0)) { if (run < MIN_RUN) short = true; run = 0; }
      run += l;
    }
    if (cusps > 0 && run < MIN_RUN) short = true;
    if (short) continue;
    cands.push({ segs: p, cost: p.len + cusps * CUSP_COST + rev * REV_COST + turn * TURN_COST, cusps });
  }
  cands.sort((p, q) => p.cost - q.cost);
  const skip = o.skip ?? 0;
  for (const c of cands) {
    const poses = rsSample(a, c.segs, r, MANEUVER_STEP);
    let s = 0, clear = true;
    for (let i = 1; i < poses.length && clear; i++) {
      s += Math.hypot(poses[i].x - poses[i - 1].x, poses[i].z - poses[i - 1].z);
      if (s > skip ? !ok(poses[i]) : o.okNear ? !o.okNear(poses[i]) : false) clear = false;
    }
    if (clear) return { poses, len: c.segs.len, cusps: c.cusps, cost: c.cost };
  }
  return null;
}

/** The manoeuvre as legs driven one way: [x0, z0, x1, z1, ...] points, the heading at each and whether backwards;
 *  a change of direction ends one leg and starts the next at the same pose. */
export function maneuverLegs(m: Maneuver): { p: number[]; yaw: number[]; rev: boolean }[] {
  const out: { p: number[]; yaw: number[]; rev: boolean }[] = [];
  const P = m.poses;
  if (P.length < 2) return out;
  let cur = { p: [P[0].x, P[0].z], yaw: [P[0].yaw], rev: P[1].rev };
  for (let i = 1; i < P.length; i++) {
    if (P[i].rev !== cur.rev) { out.push(cur); cur = { p: [P[i - 1].x, P[i - 1].z], yaw: [P[i - 1].yaw], rev: P[i].rev }; }
    cur.p.push(P[i].x, P[i].z); cur.yaw.push(P[i].yaw);
  }
  out.push(cur);
  return out;
}

export interface SearchOpts extends ManeuverOpts {
  /** The area searched (m). */
  bounds: { x0: number; z0: number; x1: number; z1: number };
  /** At most this many poses expanded. */
  maxExpand?: number;
}

/** A node of the search: pose, cost so far, metres driven so far, the poses of the step that led here. */
interface HNode { x: number; z: number; yaw: number; rev: boolean; g: number; s: number; f: number; parent: number; poses: RSPose[]; first: number }

/**
 * Where no single Reeds–Shepp path is clear (a three-point turn first and then a long way backing, round the pile or a
 * parked machine): Hybrid A* (Dolgov et al. 2008, "Practical search techniques in path planning for autonomous
 * driving"). It searches poses (position and heading, in cells of HA_CELL m and HA_YAWS headings), each step an arc at
 * the turning radius or a straight, forwards or backing, costed as `maneuver` costs them, towards the goal by the
 * length of the shortest Reeds–Shepp path to it (ignoring obstacles); from every few poses it tries a Reeds–Shepp
 * path straight to the goal, and takes the first that is clear. Deterministic: ties go to the pose reached first.
 */
export function searchManeuver(a: Pose, b: Pose, r: number, ok: (p: RSPose) => boolean, o: SearchOpts): Maneuver | null {
  // (every way found ends with a Reeds–Shepp shot checked all along, up to the goal: none reaches a goal it cannot
  // stand at, so it is not searched for until the expansions run out)
  if (!ok({ x: b.x, z: b.z, yaw: b.yaw, rev: o.lastRev ?? false })) return null;
  const maxExp = o.maxExpand ?? 3000, skip = o.skip ?? 0, B = o.bounds;
  const nodes: HNode[] = [];
  const heap: number[] = [];
  const better = (i: number, j: number) => nodes[i].f < nodes[j].f || (nodes[i].f === nodes[j].f && i < j);
  const push = (i: number) => {
    heap.push(i);
    let k = heap.length - 1;
    while (k > 0) { const p = (k - 1) >> 1; if (!better(heap[k], heap[p])) break; [heap[k], heap[p]] = [heap[p], heap[k]]; k = p; }
  };
  const pop = (): number => {
    const top = heap[0], last = heap.pop()!;
    if (heap.length) {
      heap[0] = last;
      let k = 0;
      for (;;) {
        const l = k * 2 + 1, rr = l + 1;
        let m = k;
        if (l < heap.length && better(heap[l], heap[m])) m = l;
        if (rr < heap.length && better(heap[rr], heap[m])) m = rr;
        if (m === k) break;
        [heap[k], heap[m]] = [heap[m], heap[k]]; k = m;
      }
    }
    return top;
  };
  const h = (x: number, z: number, yaw: number) => { const p = rsPaths({ x, z, yaw }, b, r); return p.length ? p[0].len : Math.hypot(b.x - x, b.z - z); };
  const key = (x: number, z: number, yaw: number, rev: boolean) => {
    const ix = Math.floor((x - B.x0) / HA_CELL), iz = Math.floor((z - B.z0) / HA_CELL);
    let iy = Math.round((yaw / (Math.PI * 2)) * HA_YAWS) % HA_YAWS; if (iy < 0) iy += HA_YAWS;
    return ((iz * 4096 + ix) * HA_YAWS + iy) * 2 + (rev ? 1 : 0);
  };
  const best = new Map<number, number>();
  nodes.push({ x: a.x, z: a.z, yaw: a.yaw, rev: o.firstRev ?? false, g: 0, s: 0, f: h(a.x, a.z, a.yaw), parent: -1, poses: [], first: 0 });
  push(0);
  const okAt = (p: RSPose, s: number) => (s > skip ? ok(p) : o.okNear ? o.okNear(p) : true);
  // the steps: arcs either way and a straight, forwards and backing
  const STEP = 1.5, curv = [1 / r, 0, -1 / r];
  let expanded = 0;
  while (heap.length && expanded < maxExp) {
    const ni = pop(), n = nodes[ni];
    const k0 = key(n.x, n.z, n.yaw, n.rev);
    if ((best.get(k0) ?? Infinity) < n.g - 1e-9) continue;
    expanded++;
    // a Reeds–Shepp path from here to the goal, if it is clear (from the start: that was tried before searching)
    if (ni > 0 && (expanded % 3 === 1 || h(n.x, n.z, n.yaw) < 10)) {
      const cusps = countCusps(nodes, ni);
      const shot = rsManeuver({ x: n.x, z: n.z, yaw: n.yaw }, b, r, ok, { lastRev: o.lastRev, maxCusps: Math.max(0, (o.maxCusps ?? 4) - cusps), skip: 0 });
      if (shot) {
        const turn = shot.poses.length > 1 && shot.poses[1].rev !== n.rev ? 1 : 0;
        if (cusps + shot.cusps + turn <= (o.maxCusps ?? 4)) {
          const poses: RSPose[] = [];
          const chain: number[] = [];
          for (let i = ni; i > 0; i = nodes[i].parent) chain.push(i);
          poses.push({ x: a.x, z: a.z, yaw: a.yaw, rev: nodes[chain[chain.length - 1]].rev });
          for (let c = chain.length - 1; c >= 0; c--) poses.push(...nodes[chain[c]].poses);
          poses.push(...shot.poses.slice(1));
          let len = 0; for (let i = 1; i < poses.length; i++) len += Math.hypot(poses[i].x - poses[i - 1].x, poses[i].z - poses[i - 1].z);
          return { poses, len, cusps: cusps + shot.cusps + turn, cost: n.g + shot.cost + turn * CUSP_COST };
        }
      }
    }
    for (const rev of [false, true]) {
      if (ni === 0 && o.firstRev !== undefined && rev !== o.firstRev) continue;
      for (const c of curv) {
        // along an arc of curvature c (0: straight), STEP metres, sampled at MANEUVER_STEP
        const steps = Math.ceil(STEP / MANEUVER_STEP), poses: RSPose[] = [];
        let x = n.x, z = n.z, yaw = n.yaw, clear = true;
        const sg = rev ? -1 : 1;
        for (let i = 1; i <= steps && clear; i++) {
          const ds = (STEP / steps) * sg;
          if (c === 0) { x += Math.sin(yaw) * ds; z += Math.cos(yaw) * ds; }
          else {
            const dy = ds * c, rr = 1 / c;
            x += rr * (Math.cos(yaw) - Math.cos(yaw + dy)); z += rr * (Math.sin(yaw + dy) - Math.sin(yaw));
            yaw = wrap(yaw + dy);
          }
          if (x < B.x0 || x > B.x1 || z < B.z0 || z > B.z1) clear = false;
          else { const p = { x, z, yaw, rev }; if (!okAt(p, n.s + (STEP * i) / steps)) clear = false; poses.push(p); }
        }
        if (!clear) continue;
        const cusp = ni > 0 && rev !== n.rev;
        // (no change of direction after less than MIN_RUN)
        if (cusp && runLen(nodes, ni) < MIN_RUN) continue;
        const g = n.g + STEP * (rev ? 1 + REV_COST : 1) + (cusp ? CUSP_COST : 0) + Math.abs(c) * STEP * TURN_COST;
        if (cusp && countCusps(nodes, ni) + 1 > (o.maxCusps ?? 4)) continue;
        const k = key(x, z, yaw, rev);
        if ((best.get(k) ?? Infinity) <= g) continue;
        best.set(k, g);
        nodes.push({ x, z, yaw, rev, g, s: n.s + STEP, f: g + h(x, z, yaw), parent: ni, poses, first: n.first });
        push(nodes.length - 1);
      }
    }
  }
  return null;
}
/** The search's cells (m) and headings. */
const HA_CELL = 0.75, HA_YAWS = 72;
function wrap(a: number) { let v = a % (Math.PI * 2); if (v > Math.PI) v -= Math.PI * 2; else if (v < -Math.PI) v += Math.PI * 2; return v; }
function countCusps(nodes: HNode[], i: number): number {
  let n = 0;
  for (let k = i; nodes[k].parent > 0; k = nodes[k].parent) if (nodes[k].rev !== nodes[nodes[k].parent].rev) n++;
  return n;
}
function runLen(nodes: HNode[], i: number): number {
  let l = 0;
  for (let k = i; k > 0; k = nodes[k].parent) { l += nodes[k].poses.length * MANEUVER_STEP; const p = nodes[k].parent; if (p <= 0 || nodes[p].rev !== nodes[k].rev) break; }
  return l;
}
