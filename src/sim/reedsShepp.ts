/**
 * Reeds–Shepp curves: the shortest ways for a car that can drive forward and backward with a minimum turning radius
 * from one pose to another, made of circular arcs at that radius and straights, with cusps where it changes
 * direction (Reeds & Shepp 1990, "Optimal paths for a car that goes both forwards and backwards"; the formulas follow
 * OMPL's ReedsSheppStateSpace, the five families CSC, CCC, CCCC, CCSC and CCSCC with their time-flipped and reflected
 * forms). All candidates are returned, shortest first, so a caller can take the shortest one that is clear of
 * obstacles; each is checked by integrating it back to the goal, so a family that does not land there is dropped.
 *
 * Poses are in world coordinates: yaw 0 faces +z, increasing yaw turns towards +x (the heading is (sin yaw, cos yaw)).
 */

export interface Pose { x: number; z: number; yaw: number }
/** One piece of a path: `k` 0 a left arc (yaw increasing), 1 a straight, 2 a right arc; `t` its signed length in
 *  turning radii (an arc's angle in radians), negative when driven backwards. */
export interface RSSeg { k: 0 | 1 | 2; t: number }
export interface RSPath { segs: RSSeg[]; len: number }
/** A pose along a path, with the way it is being driven there (`rev`: backwards). */
export interface RSPose { x: number; z: number; yaw: number; rev: boolean }

const PI = Math.PI, TWO_PI = Math.PI * 2, ZERO = 1e-10;
const L = 0, S = 1, R = 2;
type K = 0 | 1 | 2;

function mod2pi(x: number): number {
  let v = x % TWO_PI;
  if (v < -PI) v += TWO_PI; else if (v > PI) v -= TWO_PI;
  return v;
}
function polar(x: number, y: number): [number, number] { return [Math.sqrt(x * x + y * y), Math.atan2(y, x)]; }
function tauOmega(u: number, v: number, xi: number, eta: number, phi: number): [number, number] {
  const delta = mod2pi(u - v), A = Math.sin(u) - Math.sin(delta), B = Math.cos(u) - Math.cos(delta) - 1;
  const t1 = Math.atan2(eta * A - xi * B, xi * A + eta * B), t2 = 2 * (Math.cos(delta) - Math.cos(v) - Math.cos(u)) + 3;
  const tau = t2 < 0 ? mod2pi(t1 + PI) : mod2pi(t1);
  return [tau, mod2pi(tau - u + v - phi)];
}

// The base words (each returns [t, u, v] or null), in a unit-radius frame with the start at the origin facing +x.
function LpSpLp(x: number, y: number, phi: number): number[] | null {
  const [u, t] = polar(x - Math.sin(phi), y - 1 + Math.cos(phi));
  if (t >= -ZERO) { const v = mod2pi(phi - t); if (v >= -ZERO) return [t, u, v]; }
  return null;
}
function LpSpRp(x: number, y: number, phi: number): number[] | null {
  const [u1r, t1] = polar(x + Math.sin(phi), y - 1 - Math.cos(phi));
  const u1 = u1r * u1r;
  if (u1 >= 4) {
    const u = Math.sqrt(u1 - 4), theta = Math.atan2(2, u), t = mod2pi(t1 + theta), v = mod2pi(t - phi);
    if (t >= -ZERO && v >= -ZERO) return [t, u, v];
  }
  return null;
}
function LpRmL(x: number, y: number, phi: number): number[] | null {
  const [u1, theta] = polar(x - Math.sin(phi), y - 1 + Math.cos(phi));
  if (u1 <= 4) {
    const u = -2 * Math.asin(0.25 * u1), t = mod2pi(theta + 0.5 * u + PI), v = mod2pi(phi - t + u);
    if (t >= -ZERO && u <= ZERO) return [t, u, v];
  }
  return null;
}
function LpRupLumRm(x: number, y: number, phi: number): number[] | null {
  const xi = x + Math.sin(phi), eta = y - 1 - Math.cos(phi), rho = 0.25 * (2 + Math.sqrt(xi * xi + eta * eta));
  if (rho <= 1) {
    const u = Math.acos(rho), [t, v] = tauOmega(u, -u, xi, eta, phi);
    if (t >= -ZERO && v <= ZERO) return [t, u, v];
  }
  return null;
}
function LpRumLumRp(x: number, y: number, phi: number): number[] | null {
  const xi = x + Math.sin(phi), eta = y - 1 - Math.cos(phi), rho = (20 - xi * xi - eta * eta) / 16;
  if (rho >= 0 && rho <= 1) {
    const u = -Math.acos(rho);
    if (u >= -0.5 * PI) { const [t, v] = tauOmega(u, u, xi, eta, phi); if (t >= -ZERO && v >= -ZERO) return [t, u, v]; }
  }
  return null;
}
function LpRmSmLm(x: number, y: number, phi: number): number[] | null {
  const [rho, theta] = polar(x - Math.sin(phi), y - 1 + Math.cos(phi));
  if (rho >= 2) {
    const r = Math.sqrt(rho * rho - 4), u = 2 - r, t = mod2pi(theta + Math.atan2(r, -2)), v = mod2pi(phi - 0.5 * PI - t);
    if (t >= -ZERO && u <= ZERO && v <= ZERO) return [t, u, v];
  }
  return null;
}
function LpRmSmRm(x: number, y: number, phi: number): number[] | null {
  const xi = x + Math.sin(phi), eta = y - 1 - Math.cos(phi), [rho, theta] = polar(-eta, xi);
  if (rho >= 2) {
    const t = theta, u = 2 - rho, v = mod2pi(t + 0.5 * PI - phi);
    if (t >= -ZERO && u <= ZERO && v <= ZERO) return [t, u, v];
  }
  return null;
}
function LpRmSLmRp(x: number, y: number, phi: number): number[] | null {
  const xi = x + Math.sin(phi), eta = y - 1 - Math.cos(phi), [rho] = polar(xi, eta);
  if (rho >= 2) {
    const u = 4 - Math.sqrt(rho * rho - 4);
    if (u <= ZERO) {
      const t = mod2pi(Math.atan2((4 - u) * xi - 2 * eta, -2 * xi + (u - 4) * eta)), v = mod2pi(t - phi);
      if (t >= -ZERO && v >= -ZERO) return [t, u, v];
    }
  }
  return null;
}

const flip = (k: K): K => (k === L ? R : k === R ? L : S);

/** Every Reeds–Shepp candidate from the origin (facing +x) to (x, y, phi), unit turning radius. */
function candidates(x: number, y: number, phi: number): RSPath[] {
  const out: RSPath[] = [];
  const add = (types: K[], ts: number[]) => {
    const segs: RSSeg[] = [];
    let len = 0;
    for (let i = 0; i < types.length; i++) if (Math.abs(ts[i]) > ZERO) { segs.push({ k: types[i], t: ts[i] }); len += Math.abs(ts[i]); }
    out.push({ segs, len });
  };
  // each base word in its four forms: as is, time-flipped (driven the other way), reflected (left and right
  // swapped), and both; `fit` maps the word's [t, u, v] onto the segment lengths of the path
  const four = (fn: (x: number, y: number, phi: number) => number[] | null, types: K[], fit: (r: number[]) => number[], xx = x, yy = y) => {
    let r = fn(xx, yy, phi); if (r) add(types, fit(r));
    r = fn(-xx, yy, -phi); if (r) add(types, fit(r).map((v) => -v));
    r = fn(xx, -yy, -phi); if (r) add(types.map(flip), fit(r));
    r = fn(-xx, -yy, phi); if (r) add(types.map(flip), fit(r).map((v) => -v));
  };
  const h = 0.5 * PI;
  // CSC
  four(LpSpLp, [L, S, L], (r) => r);
  four(LpSpRp, [L, S, R], (r) => r);
  // CCC, forwards and backwards (the goal's frame)
  four(LpRmL, [L, R, L], (r) => r);
  const xb = x * Math.cos(phi) + y * Math.sin(phi), yb = x * Math.sin(phi) - y * Math.cos(phi);
  four(LpRmL, [L, R, L], (r) => [r[2], r[1], r[0]], xb, yb);
  // CCCC
  four(LpRupLumRm, [L, R, L, R], (r) => [r[0], r[1], -r[1], r[2]]);
  four(LpRumLumRp, [L, R, L, R], (r) => [r[0], r[1], r[1], r[2]]);
  // CCSC, forwards and backwards
  four(LpRmSmLm, [L, R, S, L], (r) => [r[0], -h, r[1], r[2]]);
  four(LpRmSmRm, [L, R, S, R], (r) => [r[0], -h, r[1], r[2]]);
  four(LpRmSmLm, [L, S, R, L], (r) => [r[2], r[1], -h, r[0]], xb, yb);
  four(LpRmSmRm, [R, S, R, L], (r) => [r[2], r[1], -h, r[0]], xb, yb);
  // CCSCC
  four(LpRmSLmRp, [L, R, S, L, R], (r) => [r[0], -h, r[1], -h, r[2]]);
  return out;
}

/** Integrate one segment from a pose (unit radius, standard frame: heading (cos th, sin th)). */
function step(X: number, Y: number, th: number, k: K, v: number): [number, number, number] {
  if (k === L) return [X + Math.sin(th + v) - Math.sin(th), Y - Math.cos(th + v) + Math.cos(th), th + v];
  if (k === R) return [X - Math.sin(th - v) + Math.sin(th), Y + Math.cos(th - v) - Math.cos(th), th - v];
  return [X + v * Math.cos(th), Y + v * Math.sin(th), th];
}

/**
 * All Reeds–Shepp paths from `a` to `b` at turning radius `r` (m), shortest first; `len` in metres. A candidate that
 * does not end on `b` (to a centimetre and a fraction of a degree) is left out.
 */
export function rsPaths(a: Pose, b: Pose, r: number): RSPath[] {
  const fr = rsFrame(a, b, r), out: RSPath[] = [];
  for (const p of candidates(fr.x, fr.y, fr.phi)) if (rsEnds(p, fr)) out.push({ segs: p.segs, len: p.len * r });
  // shortest first; ties by fewer pieces (a stable sort keeps the family order otherwise)
  out.sort((p, q) => p.len - q.len || p.segs.length - q.segs.length);
  return out;
}

/** Pose `b` seen from `a` in the standard frame at unit turning radius (`r`: the radius, m). */
export interface RSFrame { x: number; y: number; phi: number; r: number }
export function rsFrame(a: Pose, b: Pose, r: number): RSFrame {
  // world (x, z, yaw) -> standard frame (X = z, Y = x, th = yaw): the heading (sin yaw, cos yaw) is (cos th, sin th)
  const dX = b.z - a.z, dY = b.x - a.x, c = Math.cos(a.yaw), s = Math.sin(a.yaw);
  return { x: (c * dX + s * dY) / r, y: (-s * dX + c * dY) / r, phi: mod2pi(b.yaw - a.yaw), r };
}
/** Every candidate of rsPaths, at unit radius, before those not ending on the goal are left out (rsEnds). */
export function rsCandidates(fr: RSFrame): RSPath[] { return candidates(fr.x, fr.y, fr.phi); }
/** Whether candidate `p` (unit radius) ends on the goal of frame `fr`: to a centimetre and a fraction of a degree. */
export function rsEnds(p: RSPath, fr: RSFrame): boolean {
  let X = 0, Y = 0, th = 0;
  for (const sg of p.segs) [X, Y, th] = step(X, Y, th, sg.k as K, sg.t);
  return !(Math.hypot(X - fr.x, Y - fr.y) * fr.r > 0.01 || Math.abs(mod2pi(th - fr.phi)) > 0.002);
}

/**
 * The length of the shortest Reeds–Shepp path from `a` to `b` (the first of rsPaths), or -1 if there is none: the
 * candidates are checked shortest first, and only until one ends on `b` (a search's heuristic, every pose it reaches).
 */
export function rsShortest(a: Pose, b: Pose, r: number): number {
  const dX = b.z - a.z, dY = b.x - a.x, c = Math.cos(a.yaw), s = Math.sin(a.yaw);
  const x = (c * dX + s * dY) / r, y = (-s * dX + c * dY) / r, phi = mod2pi(b.yaw - a.yaw);
  const cands = candidates(x, y, phi);
  cands.sort((p, q) => p.len - q.len);
  for (const p of cands) {
    let X = 0, Y = 0, th = 0;
    for (const sg of p.segs) [X, Y, th] = step(X, Y, th, sg.k as K, sg.t);
    if (Math.hypot(X - x, Y - y) * r > 0.01 || Math.abs(mod2pi(th - phi)) > 0.002) continue;
    return p.len * r;
  }
  return -1;
}

/** Number of changes of direction (cusps) along a path. */
export function rsCusps(p: RSPath): number {
  let n = 0;
  for (let i = 1; i < p.segs.length; i++) if ((p.segs[i].t < 0) !== (p.segs[i - 1].t < 0)) n++;
  return n;
}

/** Poses along path `p` from `a` (turning radius `r`), about `stepM` metres apart, the first `a` itself and the last
 *  the path's end; each with the direction it is driven in towards it. `check`: each asked of as it is sampled (its
 *  index), null at the first it turns down. */
export function rsSample(a: Pose, p: RSPath, r: number, stepM: number): RSPose[];
export function rsSample(a: Pose, p: RSPath, r: number, stepM: number, check: (q: RSPose, i: number) => boolean): RSPose[] | null;
export function rsSample(a: Pose, p: RSPath, r: number, stepM: number, check?: (q: RSPose, i: number) => boolean): RSPose[] | null {
  const c = Math.cos(a.yaw), s = Math.sin(a.yaw);
  const toWorld = (X: number, Y: number, th: number, rev: boolean): RSPose => {
    // local (unit radius) -> standard frame at a -> world
    const gx = (c * X - s * Y) * r, gy = (s * X + c * Y) * r;
    return { x: a.x + gy, z: a.z + gx, yaw: mod2pi(a.yaw + th), rev };
  };
  const out: RSPose[] = [toWorld(0, 0, 0, p.segs.length ? p.segs[0].t < 0 : false)];
  if (check && !check(out[0], 0)) return null;
  let X = 0, Y = 0, th = 0;
  for (const sg of p.segs) {
    const n = Math.max(1, Math.ceil((Math.abs(sg.t) * r) / stepM)), rev = sg.t < 0;
    for (let i = 1; i <= n; i++) {
      const [x1, y1, t1] = step(X, Y, th, sg.k as K, (sg.t * i) / n);
      const q = toWorld(x1, y1, t1, rev);
      if (check && !check(q, out.length)) return null;
      out.push(q);
    }
    [X, Y, th] = step(X, Y, th, sg.k as K, sg.t);
  }
  return out;
}
