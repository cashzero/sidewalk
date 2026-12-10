// People walking among people (AGENTS.md rules 3 and 9: two people are never inside each other).
//
// Every step a walker looks at the people near them on the same surface and picks the first of a few headings —
// straight on, then turning a little to the right, then to the left, further and further (keep right) — along which
// nobody comes nearer than PASS in the next moment, given where each is walking. Behind someone walking the same
// way they follow at FOLLOW. When no heading clears, a fixed right of way decides at once who gives way (no mutual
// waiting, docs/TRAFFIC.md P6): the one carrying something, then the one coming off a stair, then the lower id goes
// on; the other steps aside off their line and waits there until they are past. Someone standing about with nothing
// to do steps out of a walker's way; someone at work is walked round. On stair flights people keep to the right-hand
// lane of the flight and follow, so people going up and down pass each other.
import type { World } from './world.ts';
import type { Worker } from './agents/worker.ts';
import type { Building } from './building.ts';
import { bRect } from './layout.ts';
import { HOIST } from './hoistGeometry.ts';

/** Centre distance kept when walking past someone walking (m): bodies are about 0.5 m wide. */
export const PASS = 0.56;
/** ... and past someone standing or sitting still (m): between two people sitting 1.1 m apart. */
export const PASS_STILL = 0.5;
/** Gap kept behind someone walking the same way (m). */
export const FOLLOW = 0.9;
/** Offset of the walking line to the right of the way of travel on a stair flight (m): two people pass on a 0.9 m
 *  flight. */
export const STAIR_LANE = 0.24;
/** People further than this are not looked at (m). */
const LOOK = 2.4;
/** How far ahead (s) a walker looks for someone they would walk into. */
const HORIZON = 1.2;
/** Headings tried, as turns from straight on (rad; positive turns right, so people pass keeping right). */
const TURNS = [0, 0.3, -0.3, 0.6, -0.6, 0.95, -0.95, 1.35, -1.35];
/** Distance to the side of someone's line a person giving way steps to (m). */
const ASIDE = PASS + 0.14;

/** Right of way between two people walking into each other: the one carrying something, then the one coming off
 *  a stair, then the lower id. */
export function outranks(a: Worker, b: Worker): boolean {
  const ca = a.carry ? 1 : 0, cb = b.carry ? 1 : 0;
  if (ca !== cb) return ca > cb;
  const sa = a.climbing ? 1 : 0, sb = b.climbing ? 1 : 0;
  if (sa !== sb) return sa > sb;
  return a.id < b.id;
}

/** Whether `o` is around for `p` to walk into: on site, on the same surface and not riding the hoist / elevator. */
function around(p: Worker, o: Worker): boolean {
  return o !== p && o.onSite && o.active && o.mode !== 'c' && !o.inHoist && !o.inElev
    && o.mode === p.mode && o.bId === p.bId && o.level === p.level && Math.abs(o.y - p.y) < 1;
}

/** Whether `o` is on their way somewhere on foot (walking, or held up while walking) rather than standing about,
 *  at work, queuing or giving way at the side: the right of way is between such people. */
export function walker(o: Worker): boolean {
  if (!o.moving || o.yieldTo || o.hoistReq || o.elevReq) return false;
  const st = o.steps[0];
  return !!st && (st.k === 'g' || st.k === 'b' || (st.k === 'v' && o.climbing));
}
/** Whether `o` is walking along right now. */
export function walking(o: Worker): boolean { return walker(o) && o.speed >= 0.05; }

/** The point `o` is walking to next (their own position if none). */
function nextPoint(o: Worker): { x: number; z: number } {
  const st = o.steps[0];
  if (st?.k === 'g') return { x: st.pts[o.pi * 2], z: st.pts[o.pi * 2 + 1] };
  if (st?.k === 'b') return { x: st.x, z: st.z };
  return { x: o.x, z: o.z };
}

/** Where a person's body can stand while walking past someone: on the ground off blockers and vehicles; on a floor
 *  0.1 m inside the slab edge and off its openings, or on the hoist landing deck; on the scaffold (outside the
 *  footprint) only along the line walked. */
export function standable(w: World, p: Worker, x: number, z: number): boolean {
  if (p.mode === 'g') return w.nav.passable(x, z, 0) && !w.traffic.inVehicle(x, z, 0.15);
  const b = w.bmap[p.bId];
  if (!b) return false;
  const r = bRect(b.def), acc = b.def.access;
  const inside = (u: number, v: number, m: number) => u >= r.x0 + m && u <= r.x1 - m && v >= r.z0 + m && v <= r.z1 - m;
  // (the construction hoist's landing deck beside the slab edge, short of the cage sill)
  const deck = (u: number, v: number) => acc.kind === 'hoist' && u > r.x1 - 0.3 && u <= acc.x - HOIST.exitX + HOIST.landingEndX - 0.25
    && Math.abs(v - acc.z) <= HOIST.landingHalf - 0.25;
  // (to a point on the floor clear of the slab edge or on the landing deck: never out along the scaffold)
  if (!(inside(x, z, 0.1) || deck(x, z))) return false;
  return deck(x, z) || !inOpening(b, p.level, x, z);
}

/** True if (x, z) falls in an opening (stairwell, shaft, crane opening, atrium) of the slab people on level `lv`
 *  walk on, with a margin for the body. */
function inOpening(b: Building, lv: number, x: number, z: number): boolean {
  if (lv <= b.base) return false;
  for (const e of b.elems) {
    if (e.t !== 'slab' || e.lv !== lv || Math.abs(x - e.x) > e.w / 2 || Math.abs(z - e.z) > e.d / 2) continue;
    return b.slabHoles(e).some((h) => x > h.x0 - 0.3 && x < h.x1 + 0.3 && z > h.z0 - 0.3 && z < h.z1 + 0.3);
  }
  return false;
}

export type Steer = { ux: number; uz: number; sp: number; turned: boolean; blk: number; follow: boolean };

type Near = { o: Worker; rx: number; rz: number; vx: number; vz: number; d: number; need: number };

/**
 * Heading and speed for the next step of `p`, walking at `sp` (m/s) along (ux, uz) toward a point `dist` away, the
 * end of this leg at (gx, gz). `sp` 0 means wait this step, for `blk` (follow: walking ahead the same way).
 */
export function steer(w: World, p: Worker, ux: number, uz: number, sp: number, dist: number, gx: number, gz: number): Steer {
  const out: Steer = { ux, uz, sp, turned: false, blk: 0, follow: false };
  const near: Near[] = [];
  for (const o of w.workers()) {
    if (!around(p, o) || o.id === p.passBy) continue;
    const rx = o.x - p.x, rz = o.z - p.z, d = Math.hypot(rx, rz);
    if (d > LOOK) continue;
    const mv = walking(o);
    const vx = mv ? Math.sin(o.yaw) * o.speed : 0, vz = mv ? Math.cos(o.yaw) * o.speed : 0;
    const ahead = rx * ux + rz * uz, same = mv && (vx * ux + vz * uz) > 0.7 * o.speed;
    // (someone behind walking the same way: theirs to keep back)
    if (same && ahead <= 0) continue;
    // (someone ahead walking the same way: follow them)
    if (same && Math.abs(rx * uz - rz * ux) < PASS) {
      if (ahead < 0.62) { out.sp = 0; out.blk = o.id; out.follow = true; return out; }
      if (ahead < FOLLOW) out.sp = Math.min(out.sp, o.speed);
      continue;
    }
    // (the goal right beside them: as near as the goal is, and never inside them)
    const g = Math.hypot(gx - o.x, gz - o.z);
    near.push({ o, rx, rz, vx, vz, d, need: Math.min(mv ? PASS : PASS_STILL, Math.max(0.47, g), d - 1e-3) });
  }
  if (!near.length) return out;
  // (looking no further than the end of the leg: they stop there)
  const s = out.sp, H = Math.min(HORIZON, dist / Math.max(s, 0.1));
  const rgtX = -uz, rgtZ = ux;
  let worst: Near | null = null, worstGap = Infinity;
  for (const th of TURNS) {
    const c = Math.cos(th), sn = Math.sin(th), cx = ux * c + rgtX * sn, cz = uz * c + rgtZ * sn;
    if (th !== 0 && !standable(w, p, p.x + cx * 0.35, p.z + cz * 0.35)) continue;
    let ok = true;
    for (const n of near) {
      const vrx = n.vx - cx * s, vrz = n.vz - cz * s, v2 = vrx * vrx + vrz * vrz;
      const t = v2 > 1e-9 ? Math.min(H, Math.max(0, -(n.rx * vrx + n.rz * vrz) / v2)) : 0;
      const gap = Math.hypot(n.rx + vrx * t, n.rz + vrz * t) - n.need;
      if (gap >= 0) continue;
      ok = false;
      if (th === 0 && gap < worstGap) { worstGap = gap; worst = n; }
      break;
    }
    if (!ok) continue;
    out.ux = cx; out.uz = cz; out.turned = th !== 0;
    return out;
  }
  out.sp = 0; out.blk = (worst ?? near[0]).o.id;
  return out;
}

/** A spot near `p`, off the way `o` is about to walk (from where they are to their next point, and on a little),
 *  to stand at while `o` goes past: to the side first, staying on `p`'s side of it, then any way round; the
 *  shortest step that clears. Null if there is no room. */
export function asideSpot(w: World, p: Worker, o: Worker): { x: number; z: number } | null {
  const n = nextPoint(o);
  let fx = n.x - o.x, fz = n.z - o.z, L = Math.hypot(fx, fz);
  if (L < 0.05) { fx = p.x - o.x; fz = p.z - o.z; L = Math.hypot(fx, fz) || 1; }
  fx /= L; fz /= L;
  const len = Math.max(L, Math.hypot(p.x - o.x, p.z - o.z)) + 0.6;
  // (distance from (x, z) to the way o walks)
  const off = (x: number, z: number) => {
    const t = Math.max(0, Math.min(len, (x - o.x) * fx + (z - o.z) * fz));
    return Math.hypot(x - o.x - fx * t, z - o.z - fz * t);
  };
  const rx = -fz, rz = fx, lat = (p.x - o.x) * rx + (p.z - o.z) * rz;
  const side = Math.abs(lat) > 0.05 ? Math.sign(lat) : -1;
  const cands: [number, number][] = [];
  for (const [sd, d] of [[side, ASIDE], [side, ASIDE + 0.35], [-side, ASIDE]] as const) cands.push([p.x + rx * (sd * d - lat), p.z + rz * (sd * d - lat)]);
  for (const r of [0.75, 1.1]) for (let k = 0; k < 8; k++) { const a = (k * Math.PI) / 4; cands.push([p.x + Math.sin(a) * r, p.z + Math.cos(a) * r]); }
  let best: { x: number; z: number } | null = null, bd = Infinity;
  for (const [x, z] of cands) {
    const m = Math.hypot(x - p.x, z - p.z);
    if (m > 1.3 || m >= bd || off(x, z) < ASIDE - 0.01 || Math.hypot(x - o.x, z - o.z) < PASS) continue;
    const mx = (x + p.x) / 2, mz = (z + p.z) / 2;
    if (Math.hypot(mx - o.x, mz - o.z) < 0.45 || !standable(w, p, x, z) || !standable(w, p, mx, mz)) continue;
    best = { x, z }; bd = m;
  }
  return best;
}

/** A point beside `o` (standing still in the way of `p`, who is headed for (tx, tz) past them) to walk round them
 *  by: both legs on standable ground and PASS_STILL clear of everyone standing about; null if there is none. */
export function detourPast(w: World, p: Worker, o: Worker, tx: number, tz: number): { x: number; z: number } | null {
  let ux = tx - p.x, uz = tz - p.z;
  const l = Math.hypot(ux, uz) || 1; ux /= l; uz /= l;
  const still = w.workers().filter((q) => around(p, q) && !walking(q) && Math.hypot(q.x - p.x, q.z - p.z) < LOOK + 3);
  const clear = (ax: number, az: number, bx: number, bz: number) => {
    const n = Math.max(1, Math.ceil(Math.hypot(bx - ax, bz - az) / 0.2));
    for (let i = 1; i <= n; i++) {
      const x = ax + ((bx - ax) * i) / n, z = az + ((bz - az) * i) / n;
      if (!standable(w, p, x, z) || still.some((q) => Math.hypot(q.x - x, q.z - z) < PASS_STILL + 0.02)) return false;
    }
    return true;
  };
  for (const off of [0.8, -0.8, 1.1, -1.1, 1.5, -1.5]) {
    const x = o.x - uz * off, z = o.z + ux * off;
    if (clear(p.x, p.z, x, z) && clear(x, z, tx, tz)) return { x, z };
  }
  return null;
}

/** Whether `p`, giving way to `o`, may go on: `o` has gone past, stopped, left or the wait has lasted long enough. */
export function passed(w: World, p: Worker, o: Worker | undefined): boolean {
  if (!o || !around(p, o) || p.yieldT > 8) return true;
  const d = Math.hypot(o.x - p.x, o.z - p.z);
  if (d > 2.2) return true;
  if (!walker(o)) return p.yieldT > 1.5;
  // (beyond us along their way)
  return (p.x - o.x) * Math.sin(o.yaw) + (p.z - o.z) * Math.cos(o.yaw) < -0.35;
}

/** Stair flight waypoints [x, y, z, ...] moved STAIR_LANE to the right of the way walked: each leg keeps STAIR_LANE
 *  from its centre line, a corner on the mitre between the leg in and the leg out (end points by their one leg). */
export function keepRightOnStair(pts: number[]): number[] {
  const out = pts.slice(), n = pts.length / 3;
  // (direction of the horizontal leg from point a to the next point that is not straight above / below it)
  const leg = (a: number, step: number): [number, number] | null => {
    for (let b = a + step; b >= 0 && b < n; b += step) {
      const dx = (pts[b * 3] - pts[a * 3]) * step, dz = (pts[b * 3 + 2] - pts[a * 3 + 2]) * step, l = Math.hypot(dx, dz);
      if (l > 1e-3) return [dx / l, dz / l];
    }
    return null;
  };
  for (let i = 0; i < n; i++) {
    const a = leg(i, -1), b = leg(i, 1);
    const u = a && b ? [a[0] + b[0], a[1] + b[1]] : a ?? b;
    if (!u) continue;
    const l = Math.hypot(u[0], u[1]);
    if (l < 1e-6) continue;
    // (perpendicular to the mitre, as far out as keeps STAIR_LANE from both legs)
    const nx = -u[1] / l, nz = u[0] / l, k = a && b ? Math.max(0.5, nx * -b[1] + nz * b[0]) : 1;
    out[i * 3] += (nx * STAIR_LANE) / k; out[i * 3 + 2] += (nz * STAIR_LANE) / k;
  }
  return out;
}

/** Which way `p` is climbing: 1 up, -1 down, 0 not on a stair. */
export function climbDir(p: Worker): number {
  const st = p.steps[0];
  return p.climbing && st?.k === 'v' ? Math.sign(st.to - p.level) : 0;
}

/** Which way `o` is going on the level: towards the next point of their stair route, the same way stairAhead is
 *  asked for the one waiting (their facing only off the interior stair, or with the next point straight above). */
function heading(o: Worker): [number, number] {
  const i = o.stairIdx * 3;
  if (o.stairPts.length > i + 2) {
    const hx = o.stairPts[i] - o.x, hz = o.stairPts[i + 2] - o.z, l = Math.hypot(hx, hz);
    if (l > 1e-3) return [hx / l, hz / l];
  }
  return [Math.sin(o.yaw), Math.cos(o.yaw)];
}

/** Someone on the same stair ahead of `p` going the same way, nearer than FOLLOW (3-D), whom `p` waits for. Ahead
 *  is further on the way: higher going up, lower going down; on a landing (level with each other) in front along
 *  the way walked, the lower id first when each is in front of the other (turning across the landing). */
export function stairAhead(w: World, p: Worker, dx: number, dy: number, dz: number): Worker | undefined {
  const dir = climbDir(p), l = Math.hypot(dx, dz);
  for (const o of w.workers()) {
    if (o === p || o.bId !== p.bId || !o.onSite || climbDir(o) !== dir || (o.stairPts.length > 0) !== (p.stairPts.length > 0)) continue;
    const rx = o.x - p.x, ry = o.y - p.y, rz = o.z - p.z;
    if (Math.hypot(rx, ry, rz) > FOLLOW) continue;
    const up = ry * dir;
    if (up < -0.02) continue;
    if (up > 0.02) return o;
    // (on the level, only someone in my own lane: two side by side, each turning off towards the flight, are not in
    // each other's way — counting them made two wait on each other for good)
    if (l > 1e-6 && Math.abs(rx * dz - rz * dx) / l > 0.45) continue;
    const [hx, hz] = heading(o);
    const mine = l > 1e-6 ? (rx * dx + rz * dz) / l : 0, theirs = -(rx * hx + rz * hz);
    if (mine > 0.02 && (theirs <= 0.02 || o.id < p.id)) return o;
    if (Math.abs(mine) <= 0.02 && Math.abs(theirs) <= 0.02 && o.id < p.id) return o;
  }
  void dy;
  return undefined;
}
