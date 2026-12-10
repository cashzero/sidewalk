import { clamp } from '../core/math.ts';

export const DOZER_RIPPER = { rear: 2.60, travel: 0.71, side: 0.68 };
export const EXCAVATOR = {
  boom: 5.7, stick: 2.9, x: -0.15, baseY: 1.75, baseZ: 0.9,
  toothY: -1.12, toothZ: 0.82, toothSpacing: 0.245, bucketZero: 0.6,
  // Angle of the bucket mouth's outward normal in the bucket frame (rad, from +z toward +y), set by the bowl
  // in src/render/models/excavatorBucket.ts: the mouth faces the stick underside.
  mouth: -2.367,
} as const;

/** Curl that turns the bucket mouth straight up for the given boom and stick angles (the branch nearest the working range). */
export function excavatorLevelCurl(boom: number, arm: number) {
  const curl = boom + arm + EXCAVATOR.bucketZero + EXCAVATOR.mouth - Math.PI / 2;
  return curl + 2 * Math.PI * Math.round((1.3 - curl) / (2 * Math.PI));
}

export function excavatorIk(r: number, h: number, secondR: number, secondH = 0) {
  const l = EXCAVATOR.boom, second = Math.hypot(secondR, secondH);
  const dx = r - EXCAVATOR.baseZ, dy = h - EXCAVATOR.baseY;
  const d = clamp(Math.hypot(dx, dy), Math.abs(l - second) + 0.3, l + second - 0.05);
  const boom = Math.atan2(dy, dx) + Math.acos(clamp((l * l + d * d - second * second) / (2 * l * d), -1, 1));
  const elbow = Math.PI - Math.acos(clamp((l * l + second * second - d * d) / (2 * l * second), -1, 1));
  return { boom, arm: -elbow - Math.atan2(secondH, secondR) };
}

/** Maximum horizontal distance from the excavator centre to a truck bed it can dump into (m), at the arm's actual
 *  reach at dump height (`truckY - excY + 4.1`, with 0.3 m margin inside full stretch), capped at 7.6 m. */
export function excavatorDumpReach(excY: number, truckY: number): number {
  const maxD = EXCAVATOR.boom + EXCAVATOR.stick - 0.3;
  const dy = truckY - excY + 4.1 - EXCAVATOR.baseY;
  if (Math.abs(dy) >= maxD) return 0;
  return Math.min(7.6, EXCAVATOR.baseZ + Math.sqrt(maxD * maxD - dy * dy));
}

export function excavatorArmTip(boom: number, arm: number) {
  const g = EXCAVATOR;
  return { r: g.baseZ + g.boom * Math.cos(boom) + g.stick * Math.cos(boom + arm),
           h: g.baseY + g.boom * Math.sin(boom) + g.stick * Math.sin(boom + arm) };
}

export function excavatorToothLink(curl: number) {
  const g = EXCAVATOR, pitch = curl - g.bucketZero;
  const c = Math.cos(pitch), s = Math.sin(pitch);
  return { r: g.stick + g.toothZ * c + g.toothY * s, h: g.toothY * c - g.toothZ * s };
}

export function excavatorTooth(boom: number, arm: number, curl: number) {
  const g = EXCAVATOR, second = excavatorToothLink(curl), angle = boom + arm;
  return { r: g.baseZ + g.boom * Math.cos(boom) + second.r * Math.cos(angle) - second.h * Math.sin(angle),
           h: g.baseY + g.boom * Math.sin(boom) + second.r * Math.sin(angle) + second.h * Math.cos(angle) };
}

/**
 * Backhoe bucket section, shared by the Blender asset (tools/blender/excavator.py), the rendered bowl
 * (src/render/models/excavatorBucket.ts) and the terrain-clearance check below.
 *
 * Bucket frame: origin on the stick pin, +z along the stick and +y toward the link pin at zero curl. The bowl is laid
 * out in its own (f, u) frame: f runs along the floor out to the teeth, u rises from the floor toward the top plate.
 */
export const BUCKET = {
  tooth: 0.26,                 // tooth length beyond the cutting edge
  shell: 0.05,                 // wrap plate thickness
  inner: 0.60, outer: 0.66,    // cheek half widths (inside / outside faces)
  floor: 0.38, heel: 0.48,     // flat floor length, heel radius
  back: 0.86, corner: 0.14,    // back plate distance from the cutting edge, top corner radius
  top: 1.0, front: 0.30,       // top plate height above the floor, its front edge behind the cutting edge
} as const;
const DIR_Y = -0.877, DIR_Z = -0.485, DIR_L = Math.hypot(DIR_Y, DIR_Z);
/** Bucket-frame (y, z) of the floor / tooth direction (f) and of the floor normal into the bowl (u). */
export const TY = DIR_Y / DIR_L, TZ = DIR_Z / DIR_L, UY = -TZ, UZ = TY;
const EDGE_Y = EXCAVATOR.toothY - BUCKET.tooth * TY, EDGE_Z = EXCAVATOR.toothZ - BUCKET.tooth * TZ;

/** Bucket-frame (y, z) of a point given in the bowl's own (f, u) frame. */
export function bucketYZ(f: number, u: number): [number, number] {
  return [EDGE_Y + f * TY + u * UY, EDGE_Z + f * TZ + u * UZ];
}

/** Bowl section (f, u) from the cutting edge round the heel and back plate to the top front edge, offset d outward. */
export function bucketSection(d: number): [number, number][] {
  const b = BUCKET, out: [number, number][] = [[0, -d], [-b.floor, -d]];
  for (let k = 1; k <= 5; k++) {
    const a = ((-90 - 18 * k) * Math.PI) / 180;
    out.push([-b.floor + (b.heel + d) * Math.cos(a), b.heel + (b.heel + d) * Math.sin(a)]);
  }
  const cf = -b.back + b.corner, cu = b.top - b.corner;
  for (let k = 0; k <= 3; k++) {
    const a = ((180 - 30 * k) * Math.PI) / 180;
    out.push([cf + (b.corner + d) * Math.cos(a), cu + (b.corner + d) * Math.sin(a)]);
  }
  out.push([-b.front, b.top + d]);
  return out;
}

/**
 * Curl that points the bucket floor out to the teeth at `floor` (rad in the house plane, from +r toward +h; its
 * direction is boom + arm - (curl - bucketZero) + atan2(TY, TZ)) with the teeth at (r, h): the digging
 * angle. The stick angle that puts the teeth there depends on the curl in turn, so a few rounds settle it; the
 * branch nearest `near` is taken.
 */
export function excavatorCurlFor(r: number, h: number, floor: number, near: number) {
  let curl = near;
  for (let k = 0; k < 4; k++) {
    const link = excavatorToothLink(curl), { boom, arm } = excavatorIk(r, h, link.r, link.h);
    const c = boom + arm + Math.atan2(TY, TZ) - floor + EXCAVATOR.bucketZero;
    curl = c + 2 * Math.PI * Math.round((near - c) / (2 * Math.PI));
  }
  return curl;
}

/** Where on the front attachment a clearance sample sits: 0 boom, 1 stick, 2 bucket bowl, 3 cutting edge / teeth. */
export type ExcavatorPart = 0 | 1 | 2 | 3;
/**
 * Outline of the front attachment as clearance samples (frame, y, z, half width): the boom's lower edge with its
 * rams (boom frame: origin on the foot pin, +z toward the stick pin), the stick's underside and top with the bucket
 * ram (stick frame: origin on the boom pin, +z toward the bucket pin), as measured from public/models/excavator.glb,
 * and the outside of the bowl round from the cutting edge (bucket frame). Each is checked across its width.
 */
const FRONT: { part: ExcavatorPart; y: number; z: number; half: number }[] = (() => {
  const out: { part: ExcavatorPart; y: number; z: number; half: number }[] = [];
  for (const [z, y] of [[0.4, -0.29], [1.5, -0.21], [2.5, -0.32], [3.2, -0.1], [4.0, 0.5], [4.8, 0.3], [5.5, -0.18]]) out.push({ part: 0, y, z, half: 0.3 });
  for (const z of [-0.6, 0, 0.6, 1.2, 1.8, 2.4, 2.9]) { out.push({ part: 1, y: -0.28, z, half: 0.22 }); out.push({ part: 1, y: z > 1.6 ? 0.8 : 0.42, z, half: 0.22 }); }
  for (const [f, u] of bucketSection(BUCKET.shell)) { const [y, z] = bucketYZ(f, u); out.push({ part: f > -0.12 && u < 0.12 ? 3 : 2, y, z, half: BUCKET.outer - 0.04 }); }
  const [y, z] = bucketYZ(BUCKET.tooth, 0);
  out.push({ part: 3, y, z, half: BUCKET.outer - 0.06 });
  return out;
})();

/**
 * Clearance samples of the front attachment in the house plane at these joint angles: reach r (from the slew
 * centre) and height h (above the slew base) of each, the part it is on and how far it spans to either side of the
 * boom's plane. Return true from the callback to stop early.
 */
export function excavatorFront(boom: number, arm: number, curl: number,
                               cb: (r: number, h: number, part: ExcavatorPart, half: number) => boolean | void): boolean {
  const g = EXCAVATOR, A = boom + arm, pitch = curl - g.bucketZero;
  const cb0 = Math.cos(boom), sb0 = Math.sin(boom), ca = Math.cos(A), sa = Math.sin(A), cp = Math.cos(pitch), sp = Math.sin(pitch);
  const jr = g.baseZ + g.boom * cb0, jh = g.baseY + g.boom * sb0;
  for (const p of FRONT) {
    let r: number, h: number;
    if (p.part === 0) { r = g.baseZ + p.z * cb0 - p.y * sb0; h = g.baseY + p.z * sb0 + p.y * cb0; }
    else {
      // stick frame (along, up); a bucket point first turns with the curl about the bucket pin
      const along = p.part === 1 ? p.z : g.stick + p.z * cp + p.y * sp, up = p.part === 1 ? p.y : p.y * cp - p.z * sp;
      r = jr + along * ca - up * sa; h = jh + along * sa + up * ca;
    }
    if (cb(r, h, p.part, p.half)) return true;
  }
  return false;
}
export function vehicleGroundFrame(ground: (x: number, z: number) => number, x: number, z: number,
                                   yaw: number, halfL: number, halfW: number) {
  const fx = Math.sin(yaw), fz = Math.cos(yaw), hl = Math.max(0.6, halfL * 0.8), hw = Math.max(0.5, halfW * 0.8);
  const f = ground(x + fx * hl, z + fz * hl), b = ground(x - fx * hl, z - fz * hl);
  const r = ground(x - fz * hw, z + fx * hw), l = ground(x + fz * hw, z - fx * hw);
  return { y: (f + b + r + l) / 4, pitch: Math.atan2(f - b, 2 * hl), roll: Math.atan2(r - l, 2 * hw) };
}
