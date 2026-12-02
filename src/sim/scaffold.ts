// Exterior scaffolding layout, piece-by-piece erection / dismantling sequence, and worker standing spots:
// shared by the simulation (src/sim/construction.ts) and the renderer (src/render/buildingView.ts).
// Pure simulation code — no Three.js imports, deterministic, zero unserialized cache.
//
// Envelope matches src/sim/skyline.ts (0.35 .. 1.55 m outside the building wall):
//   - Wall tie:       0.26 .. 0.50 m
//   - Inner standard: 0.53 m (r = 0.022)
//   - Steel plank:    0.58 .. 1.40 m (center 0.99 m, depth 0.82 m, y = deck + 0.028..0.070)
//   - Safety toe:     1.425 m (depth 0.020 m, y = deck + 0.072..0.212)
//   - Outer standard: 1.46 m (r = 0.022)
//   - Guardrails:     1.46 m (r = 0.015, trimmed short of standard centers)
//   - X-brace bars:   1.500 m & 1.528 m (r = 0.012, staggered so crossing bars never z-fight)
import type { Building, Elem, WPKind } from './building.ts';
import { hoistWallSpans } from './hoistGeometry.ts';
import type { FormLod } from './formwork.ts';

export type ScafPieceKind = 'frame' | 'brace' | 'plank' | 'rail' | 'tie';
export type ScafEmitKind = 'frame' | 'jack' | 'brace' | 'plank' | 'toe' | 'rail' | 'tie';

/** Radial offsets (m) outward from the building wall face. */
export const SCAF = {
  offIn: 0.53,
  offOut: 1.46,
  offMid: 0.99,
  plankD: 0.82,
  plankThick: 0.042,
  plankTop: 0.070,
  offToe: 1.425,
  offBraceA: 1.500,
  offBraceB: 1.528,
  offTieMid: 0.38,
  tieLen: 0.24,
  bayTarget: 1.9,
  endInset: 0.05,
} as const;

/** Fraction through a piece's work window when it locks in (erect) or comes off (1 - f on strip). */
export const SCAF_PLACE_F = 0.55;

export interface ScafBay {
  /** Center along the wall axis (X for ax 0/1, Z for ax 2/3). */
  u: number;
  /** Modular bay width (m), already inset from adjacent elements. */
  w: number;
}

export interface ScafStage {
  kind: ScafPieceKind;
  tier: 0 | 1;
  /** Number of pieces in this stage (= bays.length). */
  n: number;
  /** Relative work weight of each piece. */
  weight: number;
}

export interface ScafLayout {
  lv: number;
  ax: number;
  y0: number;
  h: number;
  th: number;
  /** Height of the storey directly below (used for s >= 2 base-plank stripping from s - 1 mid-tier). */
  prevH: number;
  /** Wall face world coordinate along the outward axis (z for ax 0/1, x for ax 2/3). */
  wallPos: number;
  /** Outward unit vector (nx, nz) and Y rotation matching buildingView local +Z = outward. */
  nx: number;
  nz: number;
  ry: number;
  bays: ScafBay[];
  stages: ScafStage[];
  totalWeight: number;
}

export interface ScafCursor {
  /** Index into the active order (erect: 0..stages-1, strip: 0..stages-1 mapped from reverse). */
  step: number;
  /** Index into layout.stages. */
  si: number;
  /** Piece index inside stages[si] (0..n-1). */
  i: number;
  /** Progress 0..1 within the current piece. */
  f: number;
}

export interface ScafSpot {
  x: number;
  y: number;
  z: number;
  yaw: number;
  anim: string;
}

export interface ScafEmit {
  kind: ScafEmitKind;
  x: number;
  y: number;
  z: number;
  /** Scale along wall (width), height (tier height or 1), depth (1). */
  sx: number;
  sy: number;
  sz: number;
  ry: number;
}

export function isScaffoldWork(kind: WPKind, e: Elem): boolean {
  return (kind === 'scaffold' || kind === 'scaffoldDown') && e.t === 'scaf';
}

/** Outward normal and local-to-world Y rotation (local +Z points outward from the building). */
export function scafFrame(ax: number): { nx: number; nz: number; ry: number } {
  if (ax === 0) return { nx: 0, nz: -1, ry: Math.PI };
  if (ax === 1) return { nx: 0, nz: 1, ry: 0 };
  if (ax === 2) return { nx: -1, nz: 0, ry: -Math.PI / 2 };
  return { nx: 1, nz: 0, ry: Math.PI / 2 };
}

/** Convert wall-local (along u, outward o) to world (x, z). */
function worldXZ(ax: number, wallPos: number, nx: number, nz: number, u: number, o: number): { x: number; z: number } {
  if (ax <= 1) return { x: u, z: wallPos + nz * o };
  return { x: wallPos + nx * o, z: u };
}

/**
 * Deterministic modular bay & stage layout for one `scaf` element.
 * Respects Building A's east-wall hoist doorway via hoistWallSpans.
 */
export function scaffoldLayout(b: Building, e: Elem): ScafLayout {
  const y0 = b.levelY(e.lv - 1);
  const h = b.storeyH(e.lv);
  const th = h / 2;
  const prevH = e.lv > 1 ? b.storeyH(e.lv - 1) : h;
  const { nx, nz, ry } = scafFrame(e.ax);
  const wallPos = e.ax <= 1 ? e.z : e.x;
  const centerU = e.ax <= 1 ? e.x : e.z;
  const eastHoist = b.def.access.kind === 'hoist' && e.ax === 3;
  const spans: [number, number][] = eastHoist ? hoistWallSpans(b.def.access.z, centerU, e.w) : [[centerU, e.w]];

  const bays: ScafBay[] = [];
  for (const [sc, sw] of spans) {
    // Inset slightly from element ends so adjacent scaf elements never share coplanar posts.
    const usable = Math.max(0.4, sw - SCAF.endInset * 2);
    const n = Math.max(1, Math.round(usable / SCAF.bayTarget));
    const bw = usable / n;
    const u0 = sc - usable / 2;
    for (let k = 0; k < n; k++) bays.push({ u: u0 + (k + 0.5) * bw, w: bw });
  }

  const n = bays.length;
  const stages: ScafStage[] = [];
  const add = (kind: ScafPieceKind, tier: 0 | 1, weight: number) => {
    if (n > 0) stages.push({ kind, tier, n, weight });
  };

  if (e.lv === 1) {
    // 1F sits on ground (y0 = 0): erect Tier 0 from ground, lay mid-tier plank from below, then climb to erect Tier 1.
    add('frame', 0, 1.3);
    add('brace', 0, 0.7);
    add('tie', 0, 0.45);
    add('rail', 0, 0.65);
    add('plank', 1, 0.9);
    add('frame', 1, 1.2);
    add('brace', 1, 0.7);
    add('rail', 1, 0.65);
    add('tie', 1, 0.45);
  } else {
    // Upper storeys sit on the completed (lv - 1) scaffold top: lay base plank first so the worker has a solid deck.
    add('plank', 0, 0.9);
    add('frame', 0, 1.2);
    add('brace', 0, 0.7);
    add('rail', 0, 0.65);
    add('tie', 0, 0.45);
    add('plank', 1, 0.9);
    add('frame', 1, 1.2);
    add('brace', 1, 0.7);
    add('rail', 1, 0.65);
    add('tie', 1, 0.45);
  }

  const totalWeight = stages.reduce((a, s) => a + s.n * s.weight, 0);
  return { lv: e.lv, ax: e.ax, y0, h, th, prevH, wallPos, nx, nz, ry, bays, stages, totalWeight };
}

/** Map work progress wk ∈ [0, 1] to the active stage and bay index (exact reverse order for strip). */
export function scaffoldCursor(L: ScafLayout, wk: number, strip: boolean): ScafCursor {
  const S = L.stages.length;
  if (!S || L.totalWeight <= 0) return { step: 0, si: 0, i: 0, f: 1 };
  const clamped = Math.max(0, Math.min(1, wk));
  let rem = clamped * L.totalWeight;
  for (let step = 0; step < S; step++) {
    const si = strip ? S - 1 - step : step;
    const st = L.stages[si];
    const sw = st.n * st.weight;
    if (rem < sw || step === S - 1) {
      const local = Math.min(st.n - 1e-6, Math.max(0, rem / st.weight));
      const idx = Math.floor(local);
      const f = local - idx;
      // Reverse bay sweep on strip so the worker retreats backwards along intact planks
      const i = strip ? st.n - 1 - idx : idx;
      return { step, si, i, f };
    }
    rem -= sw;
  }
  const lastSi = strip ? 0 : S - 1;
  return { step: S - 1, si: lastSi, i: strip ? 0 : L.stages[lastSi].n - 1, f: 1 };
}

/**
 * Standing spot & animation for a worker placing (strip=false) or removing (strip=true) stages[si] at bay i.
 * Guaranteed: the surface directly beneath the worker's feet physically exists at this stage!
 */
export function scaffoldSpot(L: ScafLayout, si: number, i: number, strip: boolean): ScafSpot {
  const st = L.stages[si];
  const bay = L.bays[Math.max(0, Math.min(L.bays.length - 1, i))];
  const u = bay ? bay.u : 0;
  // Default: stand centered on the steel plank, facing the building wall (or outward for outer rails/braces)
  let o: number = SCAF.offMid;
  let y = L.y0;
  let faceOut = false;
  let anim = strip ? 'pry' : 'install';

  if (L.lv === 1) {
    if (st.tier === 0) {
      // Standing on ground (y0 = 0)
      y = L.y0;
      o = st.kind === 'brace' || st.kind === 'rail' ? SCAF.offMid + 0.12 : SCAF.offMid;
      faceOut = st.kind === 'brace' || st.kind === 'rail';
    } else if (st.kind === 'plank') {
      // Mid-tier plank at y0 + th: placed/removed from ground below so worker never stands on air
      y = L.y0;
      o = SCAF.offMid;
      anim = strip ? 'pryHigh' : 'hammerHigh';
    } else {
      // Tier 1 frame/brace/rail/tie: mid-tier plank is already installed (and not yet stripped)
      y = L.y0 + L.th + SCAF.plankTop;
      o = SCAF.offMid;
      faceOut = st.kind === 'brace' || st.kind === 'rail';
    }
  } else {
    if (st.tier === 0 && st.kind === 'plank') {
      if (!strip) {
        // Erection: facade is not installed yet — stand just inside the open floor slab edge, facing out
        y = L.y0;
        o = -0.32;
        faceOut = true;
        anim = 'install';
      } else {
        // Dismantling: facade is closed — stand on the intact (lv - 1) mid-tier plank reaching up
        y = L.y0 - L.prevH / 2 + SCAF.plankTop;
        o = SCAF.offMid;
        anim = 'pryHigh';
      }
    } else if (st.tier === 0) {
      // Base plank at y0 is installed (supported by intact lv - 1 scaffold below)
      y = L.y0 + SCAF.plankTop;
      o = SCAF.offMid;
      faceOut = st.kind === 'brace' || st.kind === 'rail';
    } else if (st.kind === 'plank') {
      // Mid-tier plank at y0 + th: placed/removed from the base plank below
      y = L.y0 + SCAF.plankTop;
      o = SCAF.offMid;
      anim = strip ? 'pryHigh' : 'hammerHigh';
    } else {
      // Tier 1 frame/brace/rail/tie: stand on intact mid-tier plank
      y = L.y0 + L.th + SCAF.plankTop;
      o = SCAF.offMid;
      faceOut = st.kind === 'brace' || st.kind === 'rail';
    }
  }

  const p = worldXZ(L.ax, L.wallPos, L.nx, L.nz, u, o);
  const dx = faceOut ? L.nx : -L.nx;
  const dz = faceOut ? L.nz : -L.nz;
  return { x: p.x, y, z: p.z, yaw: Math.atan2(dx, dz), anim };
}

/** Safe retreat spot inside the building footprint (used after finishing scaffold / scaffoldDown / facade). */
export function scaffoldRetreatSpot(b: Building, e: Elem): { x: number; z: number } {
  const { nx, nz } = scafFrame(e.ax);
  const wallPos = e.ax <= 1 ? e.z : e.x;
  const u = e.ax <= 1 ? e.x : e.z;
  const r = b.rect;
  const p = worldXZ(e.ax, wallPos, nx, nz, u, -0.65);
  return {
    x: Math.max(r.x0 + 0.45, Math.min(r.x1 - 0.45, p.x)),
    z: Math.max(r.z0 + 0.45, Math.min(r.z1 - 0.45, p.z)),
  };
}

/** Estimate walking + climbing overhead (sim seconds) so total work duration stays balanced. */
export function scaffoldOverhead(L: ScafLayout, strip: boolean, walkV: number, climbV: number): number {
  let tot = 0;
  let prev: ScafSpot | null = null;
  const S = L.stages.length;
  for (let step = 0; step < S; step++) {
    const si = strip ? S - 1 - step : step;
    const st = L.stages[si];
    for (let k = 0; k < st.n; k++) {
      const i = strip ? st.n - 1 - k : k;
      const s = scaffoldSpot(L, si, i, strip);
      if (prev) {
        tot += Math.hypot(s.x - prev.x, s.z - prev.z) / walkV;
        tot += Math.abs(s.y - prev.y) / climbV;
      }
      prev = s;
    }
  }
  return tot;
}

/** Is bay `i` of stage `si` currently physically present at progress `wk`? */
export function scaffoldPieceVisible(L: ScafLayout, wk: number, strip: boolean, si: number, i: number): boolean {
  if (!strip) {
    if (wk >= 1) return true;
    if (wk <= 0) return false;
    const c = scaffoldCursor(L, wk, false);
    if (si < c.si) return true;
    if (si > c.si) return false;
    if (i < c.i) return true;
    if (i > c.i) return false;
    return c.f >= SCAF_PLACE_F;
  } else {
    if (wk <= 0) return true;
    if (wk >= 1) return false;
    const c = scaffoldCursor(L, wk, true);
    // Strip runs stages in reverse: stages > c.si are already gone, stages < c.si are still intact
    if (si > c.si) return false;
    if (si < c.si) return true;
    // Within c.si, bays are stripped from n-1 down to 0
    if (i > c.i) return false;
    if (i < c.i) return true;
    return c.f < 1 - SCAF_PLACE_F;
  }
}

/**
 * Emit all visible scaffold pieces for one `scaf` element at progress `wk` and distance LOD `lod`.
 * Guarantee: strip(0) === erect(1) and strip(1) === erect(0).
 */
export function forEachScaffoldPiece(
  b: Building,
  e: Elem,
  wk: number,
  strip: boolean,
  lod: FormLod,
  emit: (p: ScafEmit) => void,
): void {
  if (strip ? wk >= 1 : wk <= 0) return;
  const L = scaffoldLayout(b, e);
  for (let si = 0; si < L.stages.length; si++) {
    const st = L.stages[si];
    // LOD2 culls fine rails and ties; LOD1 culls wall ties
    if (lod === 2 && (st.kind === 'rail' || st.kind === 'tie')) continue;
    if (lod === 1 && st.kind === 'tie') continue;
    const ty = L.y0 + st.tier * L.th;
    for (let i = 0; i < st.n; i++) {
      if (!scaffoldPieceVisible(L, wk, strip, si, i)) continue;
      const bay = L.bays[i];
      // Origin for every piece sits on the wall line at bay center u (local +Z points outward from wall)
      const p = worldXZ(L.ax, L.wallPos, L.nx, L.nz, bay.u, 0);
      switch (st.kind) {
        case 'frame':
          emit({ kind: 'frame', x: p.x, y: ty, z: p.z, sx: bay.w, sy: L.th, sz: 1, ry: L.ry });
          if (L.lv === 1 && st.tier === 0 && lod === 0) {
            emit({ kind: 'jack', x: p.x, y: L.y0, z: p.z, sx: bay.w, sy: 1, sz: 1, ry: L.ry });
          }
          break;
        case 'brace':
          // At LOD2 draw alternating bays for a clean, low-poly silhouette
          if (lod === 2 && (i & 1) === 1) break;
          emit({ kind: 'brace', x: p.x, y: ty, z: p.z, sx: bay.w, sy: L.th, sz: 1, ry: L.ry });
          break;
        case 'plank':
          emit({ kind: 'plank', x: p.x, y: ty, z: p.z, sx: bay.w, sy: 1, sz: 1, ry: L.ry });
          if (lod <= 1) emit({ kind: 'toe', x: p.x, y: ty, z: p.z, sx: bay.w, sy: 1, sz: 1, ry: L.ry });
          break;
        case 'rail':
          emit({ kind: 'rail', x: p.x, y: ty, z: p.z, sx: bay.w, sy: L.th, sz: 1, ry: L.ry });
          break;
        case 'tie':
          emit({ kind: 'tie', x: p.x, y: ty + L.th - 0.16, z: p.z, sx: bay.w, sy: 1, sz: 1, ry: L.ry });
          break;
      }
    }
  }
}

/** World position on the intact (lv - 1) scaffold platform where a dismantled scaffold bundle is placed for crane pickup. */
export function scaffoldBundleSpot(b: Building, e: Elem): { x: number; y: number; z: number; yaw: number } {
  const L = scaffoldLayout(b, e);
  const mid = L.bays[Math.floor(L.bays.length / 2)];
  const u = mid ? mid.u : (e.ax <= 1 ? e.x : e.z);
  // Placed at o = 1.15 m (outer half of the 0.53..1.46 m scaffold deck, strictly outside facade's 1x1 m skyline cell)
  const p = worldXZ(L.ax, L.wallPos, L.nx, L.nz, u, 1.15);
  return { x: p.x, y: L.y0 + SCAF.plankTop, z: p.z, yaw: L.ry };
}

/** Compute the current highest elevation of a `scaf` element (for src/sim/skyline.ts). */
export function scaffoldElemTop(b: Building, e: Elem): number {
  const y0 = b.levelY(e.lv - 1);
  const h = b.storeyH(e.lv);
  const done = !!(e.st & 32);   // F.DONE
  const stripped = !!(e.st & 16); // F.STRIP
  if (stripped) return -Infinity;
  if (done && e.wk <= 0) return y0 + h;
  if (!done && e.wk <= 0) return -Infinity;
  const strip = done && e.wk > 0;
  const L = scaffoldLayout(b, e);
  let top = -Infinity;
  for (let si = 0; si < L.stages.length; si++) {
    const st = L.stages[si];
    let any = false;
    for (let i = 0; i < st.n; i++) {
      if (scaffoldPieceVisible(L, e.wk, strip, si, i)) { any = true; break; }
    }
    if (!any) continue;
    const t = st.kind === 'plank' ? y0 + st.tier * L.th + SCAF.plankTop : y0 + (st.tier + 1) * L.th;
    if (t > top) top = t;
  }
  return top;
}
