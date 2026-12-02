// Deep-pit soldier-pile timber lagging layout, discrete plank geometry, sliding insertion,
// flange wedges, and pit-side timber stack: shared by simulation (earthworks.ts / construction.ts)
// and rendering (environment.ts / workers.ts). Pure sim module — no Three.js imports, zero cache.
import type { LaggingBay } from './earthworks.ts';

export const LAG = {
  /** Center-to-center vertical pitch between horizontal timber lagging planks (m). */
  pitch: 0.26,
  /** Height of each individual timber lagging board (m), leaving a 2.2 cm drainage reveal gap. */
  plankH: 0.238,
  /** Thickness of each timber lagging board (m), seated inside the H-beam flange pocket (-0.109..+0.109). */
  plankT: 0.082,
  /** Center offset from pile centerline along bay.inward (m): tucked cleanly behind front flange. */
  inwardOff: -0.044,
  /** Clearance from each adjacent H-beam centerline (m); web is ±0.017, flange edge is ±0.14. */
  endClear: 0.032,
  /** Small vertical stagger on E/W bays (m) so orthogonal planks never share coplanar top/bottom faces at pit corners. */
  ewStagger: 0.012,
  /** Fraction of a single plank's install window spent sliding down the H-beam slot; remainder is hammer-wedging. */
  slideFrac: 0.65,
  /** Elevation where a plank enters the top of the H-beam channel (pile top is +0.20 m). */
  entryY: 0.28,
  /** Pit-side timber lagging staging stack center (north of Pit C, clear of roads, pits, and parking bays). */
  stackX: 28.0,
  stackZ: 0.2,
  stackW: 2.3,
  stackD: 1.05,
} as const;

export interface LagPlankBox {
  kind: 'plank' | 'wedge';
  x: number;
  y: number;
  z: number;
  sx: number;
  sy: number;
  sz: number;
  /** Plank row index from top (0..N), used for subtle deterministic timber shading. */
  row: number;
  /** True while this plank is actively sliding down into the H-beam channel. */
  sliding: boolean;
}

/** Snap an excavated depth (m) down to an integer number of horizontal lagging planks (capped at pitDepth). */
export function quantizeLagDepth(depth: number, pitDepth: number): number {
  const maxPlanks = Math.max(1, Math.floor((pitDepth - 0.04) / LAG.pitch));
  const n = Math.min(maxPlanks, Math.max(0, Math.floor(depth / LAG.pitch)));
  return n * LAG.pitch;
}

/** Seated vertical center elevation for plank row `row` (0 = topmost plank just below grade). */
export function lagPlankY(row: number, horiz: boolean): number {
  return -0.04 - (row + 0.5) * LAG.pitch - (horiz ? 0 : LAG.ewStagger);
}

/**
 * Emit all visible individual timber lagging planks and wooden flange wedges for one bay.
 * When `active` is true and `bay.depth` is mid-plank, the newest plank slides smoothly down
 * from `LAG.entryY` into its seated elevation before being wedged tight.
 */
export function forEachLaggingBox(
  bay: LaggingBay,
  pitDepth: number,
  active: boolean,
  emit: (box: LagPlankBox) => void,
): void {
  if (bay.depth <= 0.01) return;
  const maxPlanks = Math.max(1, Math.floor((pitDepth - 0.04) / LAG.pitch));
  const clamped = Math.min(maxPlanks * LAG.pitch, bay.depth);
  const full = Math.min(maxPlanks, Math.floor((clamped + 1e-4) / LAG.pitch));
  const rem = clamped - full * LAG.pitch;
  const frac = rem / LAG.pitch;
  const span = Math.max(0.24, bay.len - LAG.endClear * 2);
  const px = bay.x + (bay.horiz ? 0 : bay.inward * LAG.inwardOff);
  const pz = bay.z + (bay.horiz ? bay.inward * LAG.inwardOff : 0);
  const sx = bay.horiz ? span : LAG.plankT;
  const sz = bay.horiz ? LAG.plankT : span;

  // Wedge placement: tucked cleanly in front of the timber plank (+0.042 along inward), behind front H-beam flange (+0.109)
  const wxBase = bay.x + (bay.horiz ? 0 : bay.inward * 0.042);
  const wzBase = bay.z + (bay.horiz ? bay.inward * 0.042 : 0);
  const wedgeInset = Math.max(0.05, span / 2 - 0.09);

  const emitWedges = (y: number, row: number) => {
    for (const side of [-1, 1]) {
      emit({
        kind: 'wedge',
        x: wxBase + (bay.horiz ? side * wedgeInset : 0),
        y,
        z: wzBase + (bay.horiz ? 0 : side * wedgeInset),
        sx: bay.horiz ? 0.068 : 0.072,
        sy: 0.095,
        sz: bay.horiz ? 0.072 : 0.068,
        row,
        sliding: false,
      });
    }
  };

  // All fully seated planks from top down
  for (let row = 0; row < full; row++) {
    const y = lagPlankY(row, bay.horiz);
    emit({ kind: 'plank', x: px, y, z: pz, sx, sy: LAG.plankH, sz, row, sliding: false });
    // Wedges on every second plank (plus top & bottom) to keep draw weight crisp and authentic
    if (row % 2 === 0 || row === full - 1) emitWedges(y, row);
  }

  // Active plank currently being slid down & wedged by a laborer
  if (active && full < maxPlanks && frac > 0.02) {
    const ySeat = lagPlankY(full, bay.horiz);
    const sliding = frac < LAG.slideFrac;
    const u = sliding ? Math.min(1, frac / LAG.slideFrac) : 1;
    // Smooth ease-out descent from entryY above the H-beam top down to ySeat
    const ease = 1 - (1 - u) * (1 - u);
    const y = LAG.entryY + (ySeat - LAG.entryY) * ease;
    emit({ kind: 'plank', x: px, y, z: pz, sx, sy: LAG.plankH, sz, row: full, sliding });
    if (!sliding && frac > LAG.slideFrac + 0.15) emitWedges(ySeat, full);
  }
}

/** Worker standing spot & animation for installing the current plank on `bay` at `bay.depth`. */
export function laggingWorkSpot(bay: LaggingBay, depth: number): { x: number; z: number; yaw: number; anim: 'install' | 'hammer' } {
  const nFloat = Math.max(0, depth / LAG.pitch);
  const row = Math.floor(nFloat);
  const frac = nFloat - row;
  const sliding = frac < LAG.slideFrac;
  // Step slightly along the bay: center while feeding the plank down, then left / right ends while driving wedges
  let along = 0;
  if (!sliding) {
    const wf = (frac - LAG.slideFrac) / (1 - LAG.slideFrac);
    along = (wf < 0.5 ? -0.45 : 0.45) * (row % 2 === 0 ? 1 : -1);
  }
  const x = bay.wx + (bay.horiz ? along : 0);
  const z = bay.wz + (bay.horiz ? 0 : along);
  return {
    x,
    z,
    yaw: Math.atan2(bay.x - x, bay.z - z),
    anim: sliding ? 'install' : 'hammer',
  };
}

/** Standing spot outside the pit-side timber lagging stack for picking up planks (never inside the stack AABB). */
export function laggingStackPickSpot(workerId: number): { x: number; z: number } {
  const slots: [number, number][] = [
    [LAG.stackX - 0.85, LAG.stackZ - 0.95],
    [LAG.stackX, LAG.stackZ - 0.95],
    [LAG.stackX + 0.85, LAG.stackZ - 0.95],
    [LAG.stackX - 1.55, LAG.stackZ],
    [LAG.stackX + 1.55, LAG.stackZ],
  ];
  const [x, z] = slots[workerId % slots.length];
  return { x, z };
}
