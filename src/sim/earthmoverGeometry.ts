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
export function vehicleGroundFrame(ground: (x: number, z: number) => number, x: number, z: number,
                                   yaw: number, halfL: number, halfW: number) {
  const fx = Math.sin(yaw), fz = Math.cos(yaw), hl = Math.max(0.6, halfL * 0.8), hw = Math.max(0.5, halfW * 0.8);
  const f = ground(x + fx * hl, z + fz * hl), b = ground(x - fx * hl, z - fz * hl);
  const r = ground(x - fz * hw, z + fx * hw), l = ground(x + fz * hw, z - fx * hw);
  return { y: (f + b + r + l) / 4, pitch: Math.atan2(f - b, 2 * hl), roll: Math.atan2(r - l, 2 * hw) };
}
