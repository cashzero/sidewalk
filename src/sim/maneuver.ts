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
import { RS_CANDS, RS_K, RS_T, rsAsk, rsCand, rsCandEnds, rsCandPath, rsFrame, rsSample, rsShortestAt, type Pose, type RSPath, type RSPose } from './reedsShepp.ts';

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
  const cands: { segs: RSPath; cost: number; cusps: number }[] = [];
  // (rsPaths' candidates, those it would leave out — not ending on `b` — checked for only after the cheaper reasons
  // to leave one out: the same ones, in the same order, sooner)
  rsAsk(rsFrame(a, b, r));
  for (let ci = 0; ci < RS_CANDS; ci++) {
    // (the candidate in RS_K / RS_T, no path made of it unless it is one to try)
    if (!rsCand(ci)) continue;
    const n = RS_K[5], len = RS_T[5] * r;
    if (!n) { if (rsCandEnds()) cands.push({ segs: rsCandPath(r), cost: 0, cusps: 0 }); continue; }
    let cusps = 0;
    for (let i = 1; i < n; i++) if ((RS_T[i] < 0) !== (RS_T[i - 1] < 0)) cusps++;
    if (cusps > maxC || (o.maxLen !== undefined && len > o.maxLen)) continue;
    if (o.firstRev !== undefined && (RS_T[0] < 0) !== o.firstRev) continue;
    if (o.lastRev !== undefined && (RS_T[n - 1] < 0) !== o.lastRev) continue;
    // runs between changes of direction
    let run = 0, short = false, rev = 0, turn = 0;
    for (let i = 0; i < n; i++) {
      const t = RS_T[i], l = Math.abs(t) * r;
      if (t < 0) rev += l;
      if (RS_K[i] !== 1) turn += Math.abs(t);
      if (i > 0 && (t < 0) !== (RS_T[i - 1] < 0)) { if (run < MIN_RUN) short = true; run = 0; }
      run += l;
    }
    if (cusps > 0 && run < MIN_RUN) short = true;
    if (short || !rsCandEnds()) continue;
    cands.push({ segs: rsCandPath(r), cost: len + cusps * CUSP_COST + rev * REV_COST + turn * TURN_COST, cusps });
  }
  // (cheapest first; ties as rsPaths orders them: shortest, fewest pieces, the family order)
  cands.sort((p, q) => p.cost - q.cost || p.segs.len - q.segs.len || p.segs.segs.length - q.segs.segs.length);
  const skip = o.skip ?? 0;
  // (each pose checked as it is sampled: a way blocked a few metres on is not sampled to its end)
  let s = 0, px = a.x, pz = a.z;
  const check = (q: RSPose, i: number) => {
    if (i > 0) s += Math.hypot(q.x - px, q.z - pz);
    px = q.x; pz = q.z;
    if (i === 0) return true;
    return !(s > skip ? !ok(q) : o.okNear ? !o.okNear(q) : false);
  };
  for (const c of cands) {
    s = 0; px = a.x; pz = a.z;
    const poses = rsSample(a, c.segs, r, MANEUVER_STEP, check);
    if (poses) return { poses, len: c.segs.len, cusps: c.cusps, cost: c.cost };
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
interface HNode {
  x: number; z: number; yaw: number; rev: boolean; g: number; s: number; f: number; parent: number; poses: RSPose[]; first: number;
  /** Its heuristic (h: f less g), the changes of direction on the way here and the metres driven since the last one
   *  (countCusps, runLen: kept on the node, not counted back along the way every time). */
  h: number; cu: number; run: number;
  /** The step that led here: 3 if backing, plus the arc's index (left, straight, right); -1 for the start. */
  mv: number;
}

/**
 * Where no single Reeds–Shepp path is clear (a three-point turn first and then a long way backing, round the pile or a
 * parked machine): Hybrid A* (Dolgov et al. 2008, "Practical search techniques in path planning for autonomous
 * driving"). It searches poses (position and heading, in cells of HA_CELL m and HA_YAWS headings), each step an arc at
 * the turning radius or a straight, forwards or backing, costed as `maneuver` costs them, towards the goal by the
 * length of the shortest Reeds–Shepp path to it (ignoring obstacles); from every few poses it tries a Reeds–Shepp
 * path straight to the goal, and takes the first that is clear. Deterministic: ties go to the pose reached first.
 */
export function searchManeuver(a: Pose, b: Pose, r: number, ok: (p: RSPose) => boolean, o: SearchOpts): Maneuver | null {
  // (in a plan worked out over several steps, Vehicle.planPaced: found on an earlier step, or left off there)
  const P = pace;
  const k = P ? paceKey(P, 's', `${a.x},${a.z},${a.yaw},${b.x},${b.z},${b.yaw},${r},${o.firstRev},${o.lastRev},${o.maxCusps},${o.skip},${o.maxExpand},${!!o.okNear},${o.bounds.x0},${o.bounds.z0},${o.bounds.x1},${o.bounds.z1}`) : '';
  // (a pose turned down for a road on the steps before counts again now: posePlan's search reads ROAD.rejects)
  if (P) { const d = P.memo.done.find((e) => e.k === k); if (d) { if (d.rr) ROAD.rejects++; return structuredClone(d.v) as Maneuver | null; } }
  const rr0 = ROAD.rejects;
  if (P && P.memo.cur?.k === k && P.memo.cur.rr) ROAD.rejects++;
  const m = searchRun(a, b, r, ok, o, P, k);
  if (P) { if (P.memo.cur?.k === k) P.memo.cur = null; P.memo.done.push({ k, v: structuredClone(m), rr: ROAD.rejects !== rr0 }); }
  return m;
}
function searchRun(a: Pose, b: Pose, r: number, ok: (p: RSPose) => boolean, o: SearchOpts, P: Pace | null, k: string): Maneuver | null {
  const rr0 = ROAD.rejects;
  // (every way found ends with a Reeds–Shepp shot checked all along, up to the goal: none reaches a goal it cannot
  // stand at, so it is not searched for until the expansions run out)
  if (!ok({ x: b.x, z: b.z, yaw: b.yaw, rev: o.lastRev ?? false })) return null;
  // (setting off one way and arriving the other takes a change of direction: with none allowed there is no way, and
  // the search would only run out its expansions)
  if ((o.maxCusps ?? 4) === 0 && o.firstRev !== undefined && o.lastRev !== undefined && o.firstRev !== o.lastRev) return null;
  const maxExp = o.maxExpand ?? 3000, skip = o.skip ?? 0, B = o.bounds, maxC = o.maxCusps ?? 4;
  const h = (x: number, z: number, yaw: number) => { const l = rsShortestAt(x, z, yaw, b, r); return l >= 0 ? l : Math.hypot(b.x - x, b.z - z); };
  const key = (x: number, z: number, yaw: number, rev: boolean) => {
    const ix = Math.floor((x - B.x0) / HA_CELL), iz = Math.floor((z - B.z0) / HA_CELL);
    let iy = Math.round((yaw / (Math.PI * 2)) * HA_YAWS) % HA_YAWS; if (iy < 0) iy += HA_YAWS;
    return ((iz * 4096 + ix) * HA_YAWS + iy) * 2 + (rev ? 1 : 0);
  };
  // (a plan worked out over several steps has so many poses checked a step: World.planLeft)
  const okc = P ? (p: RSPose) => { P.left--; return ok(p); } : ok, near = P && o.okNear ? (p: RSPose) => { P.left--; return o.okNear!(p); } : o.okNear;
  const okAt = (p: RSPose, s: number) => (s > skip ? okc(p) : near ? near(p) : true);
  // the steps: arcs either way and a straight, forwards and backing
  const curv = [1 / r, 0, -1 / r];
  // (the step from node `n` backing or not along curv[ci], sampled at MANEUVER_STEP: each pose checked, null at the
  // first that is not clear — or, rebuilding a search left off, `check` null, not checked again)
  const sweep = (n: HNode, rev: boolean, c: number, check: ((p: RSPose, s: number) => boolean) | null): RSPose[] | null => {
    const steps = Math.ceil(STEP / MANEUVER_STEP), poses: RSPose[] = [];
    let x = n.x, z = n.z, yaw = n.yaw;
    const sg = rev ? -1 : 1;
    for (let i = 1; i <= steps; i++) {
      const ds = (STEP / steps) * sg;
      if (c === 0) { x += Math.sin(yaw) * ds; z += Math.cos(yaw) * ds; }
      else {
        const dy = ds * c, rr = 1 / c;
        x += rr * (Math.cos(yaw) - Math.cos(yaw + dy)); z += rr * (Math.sin(yaw + dy) - Math.sin(yaw));
        yaw = wrap(yaw + dy);
      }
      if (check && (x < B.x0 || x > B.x1 || z < B.z0 || z > B.z1)) return null;
      const p = { x, z, yaw, rev };
      if (check && !check(p, n.s + (STEP * i) / steps)) return null;
      poses.push(p);
    }
    return poses;
  };
  // (the node the step from node `ni` along move `mv` (3 if backing, plus curv's index) with poses `poses` reaches)
  const child = (nodes: HNode[], ni: number, mv: number, poses: RSPose[]): HNode => {
    const n = nodes[ni], rev = mv >= 3, c = curv[mv % 3], cusp = ni > 0 && rev !== n.rev, e = poses[poses.length - 1];
    const g = n.g + STEP * (rev ? 1 + REV_COST : 1) + (cusp ? CUSP_COST : 0) + Math.abs(c) * STEP * TURN_COST;
    const hv = h(e.x, e.z, e.yaw), run = poses.length * MANEUVER_STEP + (ni > 0 && !cusp ? n.run : 0);
    return { x: e.x, z: e.z, yaw: e.yaw, rev, g, s: n.s + STEP, f: g + hv, parent: ni, poses, first: n.first, h: hv, cu: n.cu + (cusp ? 1 : 0), run, mv };
  };
  let nodes: HNode[], heap: number[], best: Map<number, number>, expanded: number;
  const saved = P && P.memo.cur?.k === k ? P.memo.cur : null;
  const lv = saved ? live.get(saved) : undefined;
  if (saved && lv) { nodes = lv.nodes; heap = lv.heap; best = lv.best; expanded = saved.e; }
  else {
    const h0 = h(a.x, a.z, a.yaw);
    nodes = [{ x: a.x, z: a.z, yaw: a.yaw, rev: o.firstRev ?? false, g: 0, s: 0, f: h0, parent: -1, poses: [], first: 0, h: h0, cu: 0, run: 0, mv: -1 }];
    heap = [0]; best = new Map(); expanded = 0;
    if (saved) {
      // (left off on a step before a save: the poses it reached worked out again, as they were, from its tree)
      for (let i = 0; i < saved.t.length; i += 2) {
        const ni = saved.t[i], mv = saved.t[i + 1];
        const n = child(nodes, ni, mv, sweep(nodes[ni], mv >= 3, curv[mv % 3], null)!);
        nodes.push(n); best.set(key(n.x, n.z, n.yaw, n.rev), n.g);
      }
      heap = saved.hp.slice(); expanded = saved.e;
    }
  }
  const better = (i: number, j: number) => nodes[i].f < nodes[j].f || (nodes[i].f === nodes[j].f && i < j);
  const push = (i: number) => {
    heap.push(i);
    let q = heap.length - 1;
    while (q > 0) { const p = (q - 1) >> 1; if (!better(heap[q], heap[p])) break; [heap[q], heap[p]] = [heap[p], heap[q]]; q = p; }
  };
  const pop = (): number => {
    const top = heap[0], last = heap.pop()!;
    if (heap.length) {
      heap[0] = last;
      let q = 0;
      for (;;) {
        const l = q * 2 + 1, rr = l + 1;
        let m = q;
        if (l < heap.length && better(heap[l], heap[m])) m = l;
        if (rr < heap.length && better(heap[rr], heap[m])) m = rr;
        if (m === q) break;
        [heap[q], heap[m]] = [heap[m], heap[q]]; q = m;
      }
    }
    return top;
  };
  while (heap.length && expanded < maxExp) {
    // (out of this step's share of the planning: left off here, on with it next step)
    if (P && P.left <= 0) {
      const sv = saved ?? { k, e: 0, t: [], hp: [], rr: false };
      sv.rr = sv.rr || ROAD.rejects !== rr0;
      for (let i = sv.t.length / 2 + 1; i < nodes.length; i++) sv.t.push(nodes[i].parent, nodes[i].mv);
      sv.e = expanded; sv.hp = heap.slice();
      P.memo.cur = sv; live.set(sv, { nodes, heap, best });
      throw SUSPEND;
    }
    const ni = pop(), n = nodes[ni];
    const k0 = key(n.x, n.z, n.yaw, n.rev);
    if ((best.get(k0) ?? Infinity) < n.g - 1e-9) continue;
    expanded++;
    // a Reeds–Shepp path from here to the goal, if it is clear (from the start: that was tried before searching)
    if (ni > 0 && (expanded % 3 === 1 || n.h < 10)) {
      const cusps = n.cu;
      const shot = rsManeuver({ x: n.x, z: n.z, yaw: n.yaw }, b, r, okc, { lastRev: o.lastRev, maxCusps: Math.max(0, maxC - cusps), skip: 0 });
      if (shot) {
        const turn = shot.poses.length > 1 && shot.poses[1].rev !== n.rev ? 1 : 0;
        if (cusps + shot.cusps + turn <= maxC) {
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
    for (let ri = 0; ri < 2; ri++) {
      const rev = ri === 1;
      if (ni === 0 && o.firstRev !== undefined && rev !== o.firstRev) continue;
      const cusp = ni > 0 && rev !== n.rev;
      // (no change of direction after less than MIN_RUN, nor past maxCusps: before the arcs are swept, not after)
      if (cusp && (n.run < MIN_RUN || n.cu + 1 > maxC)) continue;
      for (let ci = 0; ci < 3; ci++) {
        const poses = sweep(n, rev, curv[ci], okAt);
        if (!poses) continue;
        const e = poses[poses.length - 1];
        const g = n.g + STEP * (rev ? 1 + REV_COST : 1) + (cusp ? CUSP_COST : 0) + Math.abs(curv[ci]) * STEP * TURN_COST;
        const kk = key(e.x, e.z, e.yaw, rev);
        if ((best.get(kk) ?? Infinity) <= g) continue;
        best.set(kk, g);
        nodes.push(child(nodes, ni, (rev ? 3 : 0) + ci, poses));
        push(nodes.length - 1);
      }
    }
  }
  return null;
}
/** A search's step (m). */
const STEP = 1.5;
/** The search's cells (m) and headings. */
const HA_CELL = 0.75, HA_YAWS = 72;
function wrap(a: number) { let v = a % (Math.PI * 2); if (v > Math.PI) v -= Math.PI * 2; else if (v < -Math.PI) v += Math.PI * 2; return v; }


/** Poses turned down only for standing on a road (PoseRig.fits, road false), counted: a search that turned none down
 *  would find no more with roads allowed (posePlan's search, its second pass). */
export const ROAD = { rejects: 0 };

// ------------------------------------------------------------ planning over several steps (docs/PERFORMANCE.md P6)
/** A search left off between steps: which search it is (paceKey), how many poses it has expanded, the poses it reached
 *  after the first as [parent, move] pairs (HNode.mv: worked out again from these, exactly, after a load), its open
 *  list (node indices, as the heap holds them) and whether it turned a pose down for a road (ROAD) so far. */
export interface SearchSave { k: string; e: number; t: number[]; hp: number[]; rr: boolean }
/**
 * A plan being worked out over several steps (Vehicle.planPaced), kept on the vehicle (saved with it): the request it
 * is for, the tick it started on and the tick it was last worked on, what was worked out on the steps before
 * (searches and manoeuvres, by paceKey) and the search left off.
 */
export interface PlanMemo { key: string; since: number; last: number; done: { k: string; v: unknown; rr?: boolean }[]; cur: SearchSave | null }
/** The plan being worked out now, if over several steps: its memo, the poses it may still check this step, how often
 *  each key came up so far this step (two searches alike in all but what they check get their turn: #0, #1) and the
 *  keys looked up (those not are dropped when it is left off). */
interface Pace { memo: PlanMemo; left: number; seen: Map<string, number>; used: Set<string> }
let pace: Pace | null = null;
const SUSPEND = { suspended: true };
/** The search trees left off on an earlier step of this run (not saved: rebuilt from SearchSave after a load). */
const live = new WeakMap<SearchSave, { nodes: HNode[]; heap: number[]; best: Map<number, number> }>();
function paceKey(P: Pace, tag: string, inputs: string): string {
  const base = tag + '|' + inputs, c = P.seen.get(base) ?? 0;
  P.seen.set(base, c + 1);
  const k = base + '|' + c;
  P.used.add(k);
  return k;
}
/**
 * Run `f` (a plan) with its searches checking about `budget` poses at most this step, carrying on from what `memo` kept of the steps
 * before: its value and the checks spent, or null if it is left off (on with it next step, memo updated).
 */
export function runPaced<T>(memo: PlanMemo, budget: number, f: () => T): { v: T; spent: number } | null {
  const prev = pace, P: Pace = { memo, left: budget, seen: new Map(), used: new Set() };
  pace = P;
  try { const v = f(); return { v, spent: budget - P.left }; }
  catch (e) {
    if (e !== SUSPEND) throw e;
    memo.done = memo.done.filter((d) => P.used.has(d.k));
    return null;
  } finally { pace = prev; }
}
/** Within a plan worked out over several steps (runPaced): `f`'s value for `inputs`, as worked out on an earlier step,
 *  or now (and kept). Outside one, just `f`'s. */
export function paced<T>(tag: string, inputs: string, f: () => T): T {
  const P = pace;
  if (!P) return f();
  const k = paceKey(P, tag, inputs), d = P.memo.done.find((e) => e.k === k);
  if (d) return structuredClone(d.v) as T;
  const v = f();
  P.memo.done.push({ k, v: structuredClone(v) });
  return v;
}
