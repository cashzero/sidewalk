export interface V2 { x: number; z: number }
export const v2 = (x: number, z: number): V2 => ({ x, z });
export const clamp = (v: number, a: number, b: number) => (v < a ? a : v > b ? b : v);
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
export const smoothstep = (a: number, b: number, v: number) => { const t = clamp((v - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
export const dist = (ax: number, az: number, bx: number, bz: number) => Math.hypot(bx - ax, bz - az);
export const TAU = Math.PI * 2;
/** Wrap angle to (-PI, PI]. */
export function wrapAngle(a: number): number {
  a = (a + Math.PI) % TAU;
  if (a < 0) a += TAU;
  return a - Math.PI;
}
export const angleDiff = (from: number, to: number) => wrapAngle(to - from);
export function lerpAngle(a: number, b: number, t: number) { return a + angleDiff(a, b) * t; }
/** Move value toward target by at most maxStep. Returns new value. */
export function approach(v: number, target: number, maxStep: number): number {
  const d = target - v;
  if (Math.abs(d) <= maxStep) return target;
  return v + Math.sign(d) * maxStep;
}
export function approachAngle(v: number, target: number, maxStep: number): number {
  const d = angleDiff(v, target);
  if (Math.abs(d) <= maxStep) return wrapAngle(target);
  return wrapAngle(v + Math.sign(d) * maxStep);
}
/** Heading convention: yaw = atan2(dx, dz)  (yaw 0 faces +z / south). */
export const yawOf = (dx: number, dz: number) => Math.atan2(dx, dz);
export const fwdX = (yaw: number) => Math.sin(yaw);
export const fwdZ = (yaw: number) => Math.cos(yaw);
export interface Rect { x0: number; z0: number; x1: number; z1: number }
export const inRect = (r: Rect, x: number, z: number, m = 0) => x >= r.x0 - m && x <= r.x1 + m && z >= r.z0 - m && z <= r.z1 + m;
export const rectCx = (r: Rect) => (r.x0 + r.x1) / 2;
export const rectCz = (r: Rect) => (r.z0 + r.z1) / 2;
export function polylineLength(pts: V2[]): number {
  let L = 0;
  for (let i = 1; i < pts.length; i++) L += dist(pts[i - 1].x, pts[i - 1].z, pts[i].x, pts[i].z);
  return L;
}
