// Where each unit of material physically sits on a truck bed, a storage pad, or a floor staging area.
// The simulation (forklift & crane pick / place poses, worker staging spots) and the renderer (cargo
// drawn on beds, pads, floor stages, forks, and crane hooks) use the exact same layout and sling drop,
// so cargo handed off between trucks, pads, stages, forks, and crane hooks never jumps or snaps.
import type { Material } from './config.ts';

/** Unit (pallet / bundle / stillage) geometry: long axis `len`, across `wid`, height per layer, max layers. */
export const UNIT_GEOM: Record<Material, { len: number; wid: number; h: number; layers: number }> = {
  rebar: { len: 6.0, wid: 0.9, h: 0.3, layers: 8 },
  formwork: { len: 2.4, wid: 1.25, h: 0.45, layers: 4 },
  facade: { len: 3.0, wid: 1.2, h: 0.4, layers: 2 },
  mep: { len: 1.1, wid: 1.1, h: 0.95, layers: 2 },
  blocks: { len: 1.1, wid: 1.1, h: 0.85, layers: 2 },
};
/** Geometry of a bundled exterior scaffold lift unit (used on crane hooks and scaffold drop stacks). */
export const SCAF_UNIT_GEOM = { len: 1.9, wid: 0.92, h: 0.36, layers: 4 } as const;

/** Sling attachment geometry (shared by crane simulation drop height and 3D basket-sling renderer). */
export const SLING_FITTINGS: Record<Material | 'scaffold', { along: number; shoulder: number; across: number; cradle: number }> = {
  rebar: { along: 0.30, shoulder: 0.300, across: 0.351, cradle: 0.458 },
  formwork: { along: 0.33, shoulder: 0.423, across: 0.625, cradle: 0.641 },
  facade: { along: 0.30, shoulder: 0.373, across: 0.618, cradle: 0.618 },
  mep: { along: 0.32, shoulder: 0.922, across: 0.522, cradle: 0.568 },
  blocks: { along: 0.30, shoulder: 0.822, across: 0.522, cradle: 0.568 },
  scaffold: { along: 0.31, shoulder: 0.34, across: 0.44, cradle: 0.47 },
};

/** Crane hook eye offset (local Y relative to hook origin) and minimum sling drop below hook origin. */
export const CRANE_HOOK = {
  tower: { eyeY: -0.30, minDrop: 2.10 },
  mobile: { eyeY: -0.33, minDrop: 1.60 },
} as const;

/** Exact vertical distance (m) from crane hook origin down to the bottom of a hanging load of `count` units. */
export function craneLoadDrop(material: Material | 'scaffold', count: number, eyeY: number, minDrop: number): number {
  const g = material === 'scaffold' ? SCAF_UNIT_GEOM : UNIT_GEOM[material];
  const f = SLING_FITTINGS[material];
  const n = Math.max(1, Math.ceil(count - 1e-6));
  const top = (n - 1) * g.h + f.shoulder + 0.028;
  return Math.max(minDrop, top - eyeY + 0.80);
}

/** Most units a forklift carries per trip (a double-stacked pair). */
export const FORK_CAP = 2;

/** Flatbed cargo frame in truck-local coordinates: bed top, centred; units lie with their long axis along the truck. */
export const BED = { y: 1.37, z: -0.95, len: 6.4 };
/** Distance from a forklift's origin to the centre of its forks (mast z + fork centre). */
export const FORK_REACH = 1.92;
/** Base height of the carried load above the simulated fork lift coordinate. */
export const FORK_LOAD_DY = 0.18;

export interface UnitPos { a: number; c: number; y: number; stack: number; layer: number }

/** Unit i on a flatbed: `a` along the bed (truck-local z offset from BED.z), `c` across (always centred). */
export function bedUnit(m: Material, i: number): UnitPos {
  const g = UNIT_GEOM[m];
  const n = Math.max(1, Math.floor((BED.len + 0.2) / (g.len + 0.2)));
  let slot = Math.floor(i / g.layers), layer = i - slot * g.layers;
  if (slot >= n) { layer += (slot - n + 1) * g.layers; slot = n - 1; }
  return { a: -BED.len / 2 + (BED.len / n) * (slot + 0.5), c: 0, y: layer * g.h, stack: slot, layer };
}

/** Which side of a pad forklifts work from (pad-local z sign). */
export const padSide = (m: Material) => (m === 'formwork' || m === 'rebar' ? 1 : -1);

/**
 * Unit i on a storage pad of size pw (local x) × pd (local z): long axis along x, rows across z filled from
 * the far side (seen from the forklift side) so the near rows never block the far ones; `a` = local x, `c` = local z.
 */
export function padUnit(m: Material, i: number, pw: number, pd: number): UnitPos {
  const g = UNIT_GEOM[m], side = padSide(m);
  const nx = Math.max(1, Math.floor((pw + 0.1) / (g.len + 0.1)));
  const nz = Math.max(1, Math.floor((pd + 0.1) / (g.wid + 0.15)));
  const per = nx * g.layers;
  let row = Math.floor(i / per);
  const rem = i - row * per;
  const col = Math.floor(rem / g.layers);
  let layer = rem - col * g.layers;
  if (row >= nz) { layer += (row - nz + 1) * g.layers; row = nz - 1; }
  const pitchZ = pd / nz;
  const far = -side * (pd / 2 - pitchZ / 2);
  return { a: -pw / 2 + (pw / nx) * (col + 0.5), c: far + side * pitchZ * row, y: layer * g.h, stack: row * nx + col, layer };
}

/**
 * Fixed, non-overlapping floor staging slots inside the 6.0 × 3.8 m landing area (LANDING_HX = 3.0, LANDING_HZ = 1.9).
 * Adding or removing one material never shifts any other material on the floor, and every material fits under a 3.2 m soffit.
 */
export const STAGE_SLOTS: Record<Material, { stacks: [number, number][]; layers: number }> = {
  rebar: { stacks: [[0, -1.40]], layers: 8 },
  formwork: { stacks: [[-1.60, -0.30]], layers: 6 },
  facade: { stacks: [[1.20, -0.32], [1.20, 0.96]], layers: 6 },
  mep: { stacks: [[-2.15, 0.98]], layers: 3 },
  blocks: { stacks: [[-0.95, 0.98]], layers: 3 },
};

/** Unit i of material `m` on a floor staging area: `a` = local X, `c` = local Z, long axis along X (yaw = 0). */
export function stageUnit(m: Material, i: number): UnitPos {
  const g = UNIT_GEOM[m], cfg = STAGE_SLOTS[m];
  let stack = Math.floor(i / cfg.layers);
  let layer = i - stack * cfg.layers;
  if (stack >= cfg.stacks.length) {
    layer += (stack - cfg.stacks.length + 1) * cfg.layers;
    stack = cfg.stacks.length - 1;
  }
  const [a, c] = cfg.stacks[stack];
  return { a, c, y: layer * g.h, stack, layer };
}

/** The units taken next from the top of the last stack (contiguous within one stack, up to `maxTake`). */
export function topOfLastStack(pos: (i: number) => UnitPos, units: number, want: number, maxTake = FORK_CAP): { n: number; bottom: UnitPos } | null {
  const total = Math.ceil(units - 1e-6);
  if (total <= 0) return null;
  const last = pos(total - 1);
  let n = 1;
  const cap = Math.min(maxTake, Math.ceil(want - 1e-6));
  while (n < cap && total - 1 - n >= 0 && pos(total - 1 - n).stack === last.stack) n++;
  return { n, bottom: pos(total - n) };
}
