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
// Nothing here makes an object or hands a number to a function that is not inlined (a number passed or returned that
// way is put on the heap): a search asks for the candidates at every pose it reaches, forty-four words each time.
/** What the candidates are asked for (rsQuery): [0..2] the goal (x, y, phi) from the origin facing +x at unit turning
 *  radius, [3..4] the origin seen from the goal (xb, yb), [8] the radius (m); [5..7] the (x, y, phi) the base word
 *  being worked out is asked for (one of the four forms of the goal, or of the origin seen from it). */
const Q = new Float64Array(9);
/** The base word just worked out, [t, u, v] (written by each of them: no array made for every one tried). */
const W = new Float64Array(3);
/** tauOmega's [tau, omega]. */
const TO = new Float64Array(2);
function tauOmega(u: number, v: number, xi: number, eta: number, phi: number): void {
  const delta = mod2pi(u - v), A = Math.sin(u) - Math.sin(delta), B = Math.cos(u) - Math.cos(delta) - 1;
  const t1 = Math.atan2(eta * A - xi * B, xi * A + eta * B), t2 = 2 * (Math.cos(delta) - Math.cos(v) - Math.cos(u)) + 3;
  const tau = t2 < 0 ? mod2pi(t1 + PI) : mod2pi(t1);
  TO[0] = tau; TO[1] = mod2pi(tau - u + v - phi);
}

// The base words (each asked for Q[5..7], leaves [t, u, v] in W or returns false), in a unit-radius frame with the
// start at the origin facing +x.
function LpSpLp(): boolean {
  const x = Q[5], y = Q[6], phi = Q[7];
  const px = x - Math.sin(phi), py = y - 1 + Math.cos(phi), u = Math.sqrt(px * px + py * py), t = Math.atan2(py, px);
  if (t >= -ZERO) { const v = mod2pi(phi - t); if (v >= -ZERO) { W[0] = t; W[1] = u; W[2] = v; return true; } }
  return false;
}
function LpSpRp(): boolean {
  const x = Q[5], y = Q[6], phi = Q[7];
  const px = x + Math.sin(phi), py = y - 1 - Math.cos(phi), u1r = Math.sqrt(px * px + py * py), t1 = Math.atan2(py, px);
  const u1 = u1r * u1r;
  if (u1 >= 4) {
    const u = Math.sqrt(u1 - 4), theta = Math.atan2(2, u), t = mod2pi(t1 + theta), v = mod2pi(t - phi);
    if (t >= -ZERO && v >= -ZERO) { W[0] = t; W[1] = u; W[2] = v; return true; }
  }
  return false;
}
function LpRmL(): boolean {
  const x = Q[5], y = Q[6], phi = Q[7];
  const px = x - Math.sin(phi), py = y - 1 + Math.cos(phi), u1 = Math.sqrt(px * px + py * py), theta = Math.atan2(py, px);
  if (u1 <= 4) {
    const u = -2 * Math.asin(0.25 * u1), t = mod2pi(theta + 0.5 * u + PI), v = mod2pi(phi - t + u);
    if (t >= -ZERO && u <= ZERO) { W[0] = t; W[1] = u; W[2] = v; return true; }
  }
  return false;
}
function LpRupLumRm(): boolean {
  const x = Q[5], y = Q[6], phi = Q[7];
  const xi = x + Math.sin(phi), eta = y - 1 - Math.cos(phi), rho = 0.25 * (2 + Math.sqrt(xi * xi + eta * eta));
  if (rho <= 1) {
    const u = Math.acos(rho);
    tauOmega(u, -u, xi, eta, phi);
    const t = TO[0], v = TO[1];
    if (t >= -ZERO && v <= ZERO) { W[0] = t; W[1] = u; W[2] = v; return true; }
  }
  return false;
}
function LpRumLumRp(): boolean {
  const x = Q[5], y = Q[6], phi = Q[7];
  const xi = x + Math.sin(phi), eta = y - 1 - Math.cos(phi), rho = (20 - xi * xi - eta * eta) / 16;
  if (rho >= 0 && rho <= 1) {
    const u = -Math.acos(rho);
    if (u >= -0.5 * PI) {
      tauOmega(u, u, xi, eta, phi);
      const t = TO[0], v = TO[1];
      if (t >= -ZERO && v >= -ZERO) { W[0] = t; W[1] = u; W[2] = v; return true; }
    }
  }
  return false;
}
function LpRmSmLm(): boolean {
  const x = Q[5], y = Q[6], phi = Q[7];
  const px = x - Math.sin(phi), py = y - 1 + Math.cos(phi), rho = Math.sqrt(px * px + py * py), theta = Math.atan2(py, px);
  if (rho >= 2) {
    const r = Math.sqrt(rho * rho - 4), u = 2 - r, t = mod2pi(theta + Math.atan2(r, -2)), v = mod2pi(phi - 0.5 * PI - t);
    if (t >= -ZERO && u <= ZERO && v <= ZERO) { W[0] = t; W[1] = u; W[2] = v; return true; }
  }
  return false;
}
function LpRmSmRm(): boolean {
  const x = Q[5], y = Q[6], phi = Q[7];
  const xi = x + Math.sin(phi), eta = y - 1 - Math.cos(phi), px = -eta, rho = Math.sqrt(px * px + xi * xi), theta = Math.atan2(xi, px);
  if (rho >= 2) {
    const t = theta, u = 2 - rho, v = mod2pi(t + 0.5 * PI - phi);
    if (t >= -ZERO && u <= ZERO && v <= ZERO) { W[0] = t; W[1] = u; W[2] = v; return true; }
  }
  return false;
}
function LpRmSLmRp(): boolean {
  const x = Q[5], y = Q[6], phi = Q[7];
  const xi = x + Math.sin(phi), eta = y - 1 - Math.cos(phi), rho = Math.sqrt(xi * xi + eta * eta);
  if (rho >= 2) {
    const u = 4 - Math.sqrt(rho * rho - 4);
    if (u <= ZERO) {
      const t = mod2pi(Math.atan2((4 - u) * xi - 2 * eta, -2 * xi + (u - 4) * eta)), v = mod2pi(t - phi);
      if (t >= -ZERO && v >= -ZERO) { W[0] = t; W[1] = u; W[2] = v; return true; }
    }
  }
  return false;
}

const flip = (k: K): K => (k === L ? R : k === R ? L : S);

// The candidates: eleven families (a base word, the pieces it stands for, how its [t, u, v] map onto their lengths,
// and whether it is worked out in the goal's frame — the word driven backwards), each in four forms: as is,
// time-flipped (driven the other way), reflected (left and right swapped), and both.
//   0 CSC  LpSpLp     [L, S, L]        [t, u, v]
//   1 CSC  LpSpRp     [L, S, R]        [t, u, v]
//   2 CCC  LpRmL      [L, R, L]        [t, u, v]
//   3 CCC  LpRmL      [L, R, L]        [v, u, t]             goal's frame
//   4 CCCC LpRupLumRm [L, R, L, R]     [t, u, -u, v]
//   5 CCCC LpRumLumRp [L, R, L, R]     [t, u, u, v]
//   6 CCSC LpRmSmLm   [L, R, S, L]     [t, -π/2, u, v]
//   7 CCSC LpRmSmRm   [L, R, S, R]     [t, -π/2, u, v]
//   8 CCSC LpRmSmLm   [L, S, R, L]     [v, u, -π/2, t]       goal's frame
//   9 CCSC LpRmSmRm   [R, S, R, L]     [v, u, -π/2, t]       goal's frame
//  10 CCSCC LpRmSLmRp [L, R, S, L, R]  [t, -π/2, u, -π/2, v]
const TYPES: K[][] = [[L, S, L], [L, S, R], [L, R, L], [L, R, L], [L, R, L, R], [L, R, L, R], [L, R, S, L], [L, R, S, R], [L, S, R, L], [R, S, R, L], [L, R, S, L, R]];
const FLIPPED: K[][] = TYPES.map((t) => t.map(flip));
/** How many candidates there are to try (rsCand's `i`: family × 4 + form, the order `rsPaths` lists them in). */
export const RS_CANDS = TYPES.length * 4;
/** The candidate rsCand worked out last: its pieces' kinds and signed lengths (turning radii), those of no length left
 *  out; RS_K[5] how many pieces, RS_T[5] its length. Overwritten by the next. */
export const RS_K = new Uint8Array(6), RS_T = new Float64Array(6);
const FIT = new Float64Array(5), H = 0.5 * PI;

/** The goal the candidates are asked for from here on: (x, y, phi) from the origin (facing +x) at unit turning radius,
 *  `r` the radius (m). */
function rsQuery(x: number, y: number, phi: number, r: number): void {
  Q[0] = x; Q[1] = y; Q[2] = phi; Q[8] = r;
  // (the origin seen from the goal: for the words worked out backwards, in the goal's frame)
  Q[3] = x * Math.cos(phi) + y * Math.sin(phi); Q[4] = x * Math.sin(phi) - y * Math.cos(phi);
}
/** The goal of frame `fr` (rsFrame), for rsCand / rsCandEnds. */
export function rsAsk(fr: RSFrame): void { rsQuery(fr.x, fr.y, fr.phi, fr.r); }
/**
 * Candidate `i` (0 … RS_CANDS − 1) to the goal asked for (rsAsk): left in RS_K / RS_T, false if its word has no
 * solution. Nothing is allocated.
 */
export function rsCand(i: number): boolean {
  const f = i >> 2, form = i & 3, back = f === 3 || f === 8 || f === 9;
  const x0 = back ? Q[3] : Q[0], y0 = back ? Q[4] : Q[1], phi = Q[2];
  Q[5] = form & 1 ? -x0 : x0; Q[6] = form & 2 ? -y0 : y0; Q[7] = form === 1 || form === 2 ? -phi : phi;
  let ok: boolean;
  switch (f) {
    case 0: ok = LpSpLp(); break;
    case 1: ok = LpSpRp(); break;
    case 2: case 3: ok = LpRmL(); break;
    case 4: ok = LpRupLumRm(); break;
    case 5: ok = LpRumLumRp(); break;
    case 6: case 8: ok = LpRmSmLm(); break;
    case 7: case 9: ok = LpRmSmRm(); break;
    default: ok = LpRmSLmRp();
  }
  if (!ok) return false;
  const t = W[0], u = W[1], v = W[2];
  let n = 3;
  switch (f) {
    case 0: case 1: case 2: FIT[0] = t; FIT[1] = u; FIT[2] = v; break;
    case 3: FIT[0] = v; FIT[1] = u; FIT[2] = t; break;
    case 4: FIT[0] = t; FIT[1] = u; FIT[2] = -u; FIT[3] = v; n = 4; break;
    case 5: FIT[0] = t; FIT[1] = u; FIT[2] = u; FIT[3] = v; n = 4; break;
    case 6: case 7: FIT[0] = t; FIT[1] = -H; FIT[2] = u; FIT[3] = v; n = 4; break;
    case 8: case 9: FIT[0] = v; FIT[1] = u; FIT[2] = -H; FIT[3] = t; n = 4; break;
    default: FIT[0] = t; FIT[1] = -H; FIT[2] = u; FIT[3] = -H; FIT[4] = v; n = 5;
  }
  const types = form < 2 ? TYPES[f] : FLIPPED[f], neg = (form & 1) === 1;
  let m = 0, len = 0;
  for (let j = 0; j < n; j++) {
    const tj = neg ? -FIT[j] : FIT[j];
    if (Math.abs(tj) > ZERO) { RS_K[m] = types[j]; RS_T[m] = tj; m++; len += Math.abs(tj); }
  }
  RS_K[5] = m; RS_T[5] = len;
  return true;
}
/** Whether the candidate in RS_K / RS_T ends on the goal asked for (rsAsk): to a centimetre and a fraction of a degree
 *  (integrated piece by piece, as rsSample drives it). */
export function rsCandEnds(): boolean {
  let X = 0, Y = 0, th = 0;
  for (let j = 0, n = RS_K[5]; j < n; j++) {
    const k = RS_K[j], v = RS_T[j];
    if (k === L) { const X1 = X + Math.sin(th + v) - Math.sin(th), Y1 = Y - Math.cos(th + v) + Math.cos(th); X = X1; Y = Y1; th = th + v; }
    else if (k === R) { const X1 = X - Math.sin(th - v) + Math.sin(th), Y1 = Y + Math.cos(th - v) - Math.cos(th); X = X1; Y = Y1; th = th - v; }
    else { const X1 = X + v * Math.cos(th), Y1 = Y + v * Math.sin(th); X = X1; Y = Y1; }
  }
  return !(Math.hypot(X - Q[0], Y - Q[1]) * Q[8] > 0.01 || Math.abs(mod2pi(th - Q[2])) > 0.002);
}
/** The candidate in RS_K / RS_T as a path of its own (`scale`: its length times this). */
export function rsCandPath(scale = 1): RSPath {
  const segs: RSSeg[] = [];
  for (let j = 0, n = RS_K[5]; j < n; j++) segs.push({ k: RS_K[j] as K, t: RS_T[j] });
  return { segs, len: RS_T[5] * scale };
}

/**
 * All Reeds–Shepp paths from `a` to `b` at turning radius `r` (m), shortest first; `len` in metres. A candidate that
 * does not end on `b` (to a centimetre and a fraction of a degree) is left out.
 */
export function rsPaths(a: Pose, b: Pose, r: number): RSPath[] {
  const fr = rsFrame(a, b, r), out: RSPath[] = [];
  rsAsk(fr);
  for (let i = 0; i < RS_CANDS; i++) if (rsCand(i) && rsCandEnds()) out.push(rsCandPath(r));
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

/**
 * The length of the shortest Reeds–Shepp path from (ax, az, ayaw) to `b` (the first of rsPaths), or -1 if there is
 * none (a search's heuristic, every pose it reaches). The shortest of the candidates that end on `b`: each shorter
 * than the best so far is checked, so none is listed or sorted.
 */
export function rsShortestAt(ax: number, az: number, ayaw: number, b: Pose, r: number): number {
  const dX = b.z - az, dY = b.x - ax, c = Math.cos(ayaw), s = Math.sin(ayaw);
  rsQuery((c * dX + s * dY) / r, (-s * dX + c * dY) / r, mod2pi(b.yaw - ayaw), r);
  let best = -1;
  for (let i = 0; i < RS_CANDS; i++) {
    if (!rsCand(i)) continue;
    const len = RS_T[5];
    if (best >= 0 && !(len < best)) continue;
    if (rsCandEnds()) best = len;
  }
  return best < 0 ? -1 : best * r;
}
export function rsShortest(a: Pose, b: Pose, r: number): number { return rsShortestAt(a.x, a.z, a.yaw, b, r); }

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
  // (a point of the path, local at unit radius -> standard frame at a -> world: (c X − s Y) r along z, (s X + c Y) r
  // along x)
  const out: RSPose[] = [{ x: a.x + (s * 0 + c * 0) * r, z: a.z + (c * 0 - s * 0) * r, yaw: mod2pi(a.yaw + 0), rev: p.segs.length ? p.segs[0].t < 0 : false }];
  if (check && !check(out[0], 0)) return null;
  let X = 0, Y = 0, th = 0;
  for (let j = 0; j < p.segs.length; j++) {
    const sg = p.segs[j], k = sg.k;
    const n = Math.max(1, Math.ceil((Math.abs(sg.t) * r) / stepM)), rev = sg.t < 0;
    let x1 = X, y1 = Y, t1 = th;
    for (let i = 1; i <= n; i++) {
      // (one piece integrated from the pose it starts at: unit radius, standard frame, heading (cos th, sin th))
      const v = (sg.t * i) / n;
      if (k === L) { x1 = X + Math.sin(th + v) - Math.sin(th); y1 = Y - Math.cos(th + v) + Math.cos(th); t1 = th + v; }
      else if (k === R) { x1 = X - Math.sin(th - v) + Math.sin(th); y1 = Y + Math.cos(th - v) - Math.cos(th); t1 = th - v; }
      else { x1 = X + v * Math.cos(th); y1 = Y + v * Math.sin(th); t1 = th; }
      const gx = (c * x1 - s * y1) * r, gy = (s * x1 + c * y1) * r;
      const q = { x: a.x + gy, z: a.z + gx, yaw: mod2pi(a.yaw + t1), rev };
      if (check && !check(q, out.length)) return null;
      out.push(q);
    }
    // (the piece's end, from its whole length: sg.t * n / n need not be sg.t to the last bit)
    const v = sg.t;
    if (k === L) { x1 = X + Math.sin(th + v) - Math.sin(th); y1 = Y - Math.cos(th + v) + Math.cos(th); t1 = th + v; }
    else if (k === R) { x1 = X - Math.sin(th - v) + Math.sin(th); y1 = Y + Math.cos(th - v) - Math.cos(th); t1 = th - v; }
    else { x1 = X + v * Math.cos(th); y1 = Y + v * Math.sin(th); t1 = th; }
    X = x1; Y = y1; th = t1;
  }
  return out;
}
