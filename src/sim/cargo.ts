// Where each unit of material physically sits on a truck bed or a storage pad. The simulation (forklift
// pick / place poses) and the renderer (cargo drawn on beds, pads and forks) use the same layout, so a
// pallet lifted off a truck is drawn exactly where the forks went in — nothing jumps.
import type { Material } from './config.ts';

/** Unit (pallet / bundle / stillage) geometry: long axis `len`, across `wid`, height per layer, max layers. */
export const UNIT_GEOM: Record<Material, { len: number; wid: number; h: number; layers: number }> = {
  rebar: { len: 6.0, wid: 0.9, h: 0.3, layers: 8 },
  formwork: { len: 2.4, wid: 1.25, h: 0.45, layers: 4 },
  facade: { len: 3.0, wid: 1.2, h: 0.4, layers: 2 },
  mep: { len: 1.1, wid: 1.1, h: 0.95, layers: 2 },
  blocks: { len: 1.1, wid: 1.1, h: 0.85, layers: 2 },
};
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

/** The units a forklift takes next from a stack of `units` (the top of the last stack, up to FORK_CAP). */
export function topOfLastStack(pos: (i: number) => UnitPos, units: number, want: number): { n: number; bottom: UnitPos } | null {
  const total = Math.ceil(units - 1e-6);
  if (total <= 0) return null;
  const last = pos(total - 1);
  let n = 1;
  while (n < Math.min(FORK_CAP, want) && total - 1 - n >= 0 && pos(total - 1 - n).stack === last.stack) n++;
  return { n, bottom: pos(total - n) };
}
