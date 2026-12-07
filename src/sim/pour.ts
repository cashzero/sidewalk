// Shared concrete paintbrush pouring paths & heightfield model (used by both simulation and rendering).
// Covers PC blinding, ground beams, raft foundations (2-layer), beams, and floor slabs.
import { clamp, type Rect } from '../core/math.ts';
import type { Building, Elem } from './building.ts';
import { OPENING } from './craneGeometry.ts';
import { zoneById } from './layout.ts';

export type PourElemKind = 'gbeam' | 'raft' | 'beam' | 'slab' | 'plug';

export interface PourPoint {
  x: number;
  z: number;
  /** Normalized cumulative arc length in [0, 1]. */
  s: number;
}

export interface PourSpec {
  kind: PourElemKind;
  blinding: boolean;
  cx: number;
  cz: number;
  /** Finished concrete box footprint (matches BuildingView). */
  w: number;
  d: number;
  /** Half-size of an internal-climbing opening left unpoured in the middle of the slab (0 = solid). */
  hole: number;
  /** Local rectangular openings (internal climbing, elevator shaft, stairwell, atrium) left unpoured. */
  holes: Rect[];
  /** Finished concrete bottom Y, top Y, and total thickness. */
  y0: number;
  y1: number;
  h: number;
  /** 2 layers for thick raft foundation (bottom half then top half); 1 for all others. */
  layers: 1 | 2;
  /** True for narrow 1D channel pours (beam, gbeam). */
  isLinear: boolean;
  /** Nominal circular brush radius (metres). */
  brushR: number;
  /** Width of the sloped wet-concrete slump edge (metres). */
  bevel: number;
  /** Height of the live wet mound directly under the hose nozzle (metres). */
  moundH: number;
  /** Normalized direction toward the pump station (unit vector in XZ). */
  toPumpX: number;
  toPumpZ: number;
  /** Arc-length parameterized layer-1 centerline path in local element coordinates. */
  path: PourPoint[];
  /** Total path length of one pass (metres). */
  totalLen: number;
}

export interface PourCursor {
  x: number;
  y: number;
  z: number;
  /** Unit tangent along the brush travel direction. */
  tx: number;
  tz: number;
  /** Current pass index (0 or 1). */
  layer: 0 | 1;
  /** Progress [0, 1] within the current pass. */
  layerFill: number;
  spec: PourSpec;
}

export function isPaintPourElem(t: string): t is PourElemKind {
  return t === 'gbeam' || t === 'raft' || t === 'beam' || t === 'slab' || t === 'plug';
}

export function smoothstep(edge0: number, edge1: number, x: number): number {
  const d = edge1 - edge0;
  if (Math.abs(d) < 1e-6) return x < edge0 ? 0 : 1;
  const t = clamp((x - edge0) / d, 0, 1);
  return t * t * (3 - 2 * t);
}

/** Deterministic pump reference point for a building (static layout pose, no World dependency). */
export function buildingPumpOrigin(b: Building): { x: number; z: number } {
  const z = zoneById.get(b.def.pumpStation);
  if (z) return { x: z.pose.x, z: z.pose.z };
  return { x: (b.rect.x0 + b.rect.x1) * 0.5, z: b.rect.z1 + 6 };
}

function parameterize(raw: Array<{ x: number; z: number }>): { path: PourPoint[]; totalLen: number } {
  if (raw.length === 0) return { path: [{ x: 0, z: 0, s: 0 }], totalLen: 0 };
  const cum = [0];
  for (let i = 1; i < raw.length; i++) {
    cum.push(cum[i - 1] + Math.hypot(raw[i].x - raw[i - 1].x, raw[i].z - raw[i - 1].z));
  }
  const totalLen = cum[cum.length - 1];
  const path: PourPoint[] = raw.map((p, i) => ({
    x: p.x,
    z: p.z,
    s: totalLen > 1e-6 ? cum[i] / totalLen : 0,
  }));
  return { path, totalLen };
}

/**
 * Deterministic concrete geometry + serpentine paintbrush path for a horizontal/linear element.
 * Exact dimensions match BuildingView so `fill = 1` hands off seamlessly to the static box.
 */
export function pourSpec(b: Building, e: Elem, blinding: boolean): PourSpec | null {
  if (!isPaintPourElem(e.t)) return null;
  const top = b.levelY(e.lv);
  const pump = buildingPumpOrigin(b);
  const dxP = pump.x - e.x, dzP = pump.z - e.z;
  const distP = Math.hypot(dxP, dzP) || 1;
  const toPumpX = dxP / distP, toPumpZ = dzP / distP;

  let w = e.w, d = e.d, yMid = top - 0.1, h = 0.2;
  let isLinear = false;
  let layers: 1 | 2 = 1;
  let stripTarget = 0.96;
  let moundH = 0.04;

  switch (e.t) {
    case 'gbeam': {
      const ax = e.ax === 0, len = ax ? e.w : e.d;
      if (blinding) {
        const full = ax ? len - 0.02 : Math.max(0.1, len - 0.64);
        w = ax ? full : 0.56; d = ax ? 0.58 : full;
        yMid = ax ? top - 0.88 : top - 0.882;
        h = ax ? 0.06 : 0.056;
        moundH = 0.018;
      } else {
        const full = ax ? len - 0.02 : Math.max(0.1, len - 0.62);
        w = ax ? full : 0.56; d = ax ? 0.58 : full;
        yMid = top - 0.671;
        h = ax ? 0.338 : 0.334;
        moundH = 0.038;
      }
      isLinear = true;
      break;
    }
    case 'raft': {
      if (blinding) {
        w = Math.max(0.2, e.w - 0.64); d = Math.max(0.2, e.d - 0.64);
        yMid = top - 0.55; h = 0.08;
        stripTarget = 1.12;
        moundH = 0.022;
      } else {
        w = e.w; d = e.d;
        yMid = top - 0.235; h = 0.53;
        layers = 2;
        stripTarget = 1.0;
        moundH = 0.048;
      }
      break;
    }
    case 'beam': {
      const ax = e.ax === 0, len = ax ? e.w : e.d;
      const lc = Math.max(0.1, len - 0.58);
      w = ax ? lc : 0.3; d = ax ? 0.3 : lc;
      yMid = top - 0.43; h = 0.5;
      isLinear = true;
      moundH = 0.04;
      break;
    }
    case 'slab': {
      w = e.w; d = e.d;
      yMid = top - 0.1; h = 0.2;
      stripTarget = 1.0;
      moundH = 0.038;
      break;
    }
    case 'plug': {
      w = e.w - 0.004; d = e.d - 0.004;
      yMid = top - 0.1; h = 0.2;
      stripTarget = 0.72;
      moundH = 0.032;
      break;
    }
  }

  const y0 = yMid - h / 2, y1 = yMid + h / 2;
  const raw: Array<{ x: number; z: number }> = [];
  let brushR = 0.55;
  let bevel = 0.22;

  if (isLinear) {
    const ax = e.ax === 0;
    const span = ax ? w : d, thick = ax ? d : w;
    // Start at the end farthest from the pump, retreating toward the pump
    const dir = (ax ? dxP : dzP) >= 0 ? 1 : -1;
    const inset = Math.min(0.24, span * 0.15);
    const half = Math.max(0.02, span / 2 - inset);
    const segs = 10;
    for (let i = 0; i <= segs; i++) {
      const along = dir * (-half + (2 * half * i) / segs);
      raw.push(ax ? { x: along, z: 0 } : { x: 0, z: along });
    }
    brushR = Math.max(thick * 0.68, 0.34);
    bevel = Math.min(0.24, brushR * 0.55);
  } else {
    // Planar boustrophedon (serpentine) paintbrush path retreating toward the pump station
    const progX = Math.abs(dxP) >= Math.abs(dzP);
    const progDir = (progX ? dxP : dzP) >= 0 ? 1 : -1;
    const progSpan = progX ? w : d;
    const sweepSpan = progX ? d : w;
    const strips = clamp(Math.round(progSpan / stripTarget), 3, 7);
    const stripStep = progSpan / strips;
    const inset = Math.min(0.45, stripStep * 0.46, sweepSpan * 0.25);
    const sweepHalf = Math.max(0.04, sweepSpan / 2 - inset);
    const sweepStartSign = ((progX ? dzP : dxP) >= 0 ? -1 : 1);
    const wobbleAmp = Math.min(0.075, stripStep * 0.085);

    const toXZ = (p: number, s: number) => (progX ? { x: p, z: s } : { x: s, z: p });

    for (let i = 0; i < strips; i++) {
      const pCoord = (-progSpan / 2 + (i + 0.5) * stripStep) * progDir;
      const dir = (i & 1) === 0 ? sweepStartSign : -sweepStartSign;
      const steps = 6;
      for (let j = 0; j <= steps; j++) {
        // Avoid duplicating the start point after the previous U-turn
        if (i > 0 && j === 0) continue;
        const u = j / steps;
        const sCoord = dir * (-sweepHalf + 2 * sweepHalf * u);
        const wobble = Math.sin(u * Math.PI * 3 + i * 1.9) * wobbleAmp * Math.sin(u * Math.PI);
        raw.push(toXZ(pCoord + wobble, sCoord));
      }
      if (i < strips - 1) {
        const nextP = (-progSpan / 2 + (i + 1.5) * stripStep) * progDir;
        const midP = (pCoord + nextP) * 0.5;
        const rad = Math.abs(nextP - pCoord) * 0.5;
        const endS = dir * sweepHalf;
        // Semicircular U-turn protruding slightly toward the strip end
        const out = Math.min(rad * 0.55, inset * 0.55);
        for (const a of [Math.PI * 0.25, Math.PI * 0.5, Math.PI * 0.75]) {
          const p = midP - Math.cos(a) * rad * progDir;
          const s = endS + dir * Math.sin(a) * out;
          raw.push(toXZ(p, s));
        }
        raw.push(toXZ(nextP, endS));
      }
    }
    brushR = Math.max(stripStep * 0.57, Math.min(0.72, Math.hypot(stripStep * 0.5, inset) * 0.94));
    bevel = Math.min(0.24, brushR * 0.36);
  }

  const hole = e.t === 'slab' && !blinding && b.hasOpening(e) ? OPENING.half : 0;
  const holes = e.t === 'slab' && !blinding
    ? b.slabHoles(e).map((h) => ({ x0: h.x0 - e.x, z0: h.z0 - e.z, x1: h.x1 - e.x, z1: h.z1 - e.z }))
    : [];
  const { path, totalLen } = parameterize(raw);
  return {
    kind: e.t,
    blinding,
    cx: e.x,
    cz: e.z,
    w,
    d,
    hole,
    holes,
    y0,
    y1,
    h,
    layers,
    isLinear,
    brushR,
    bevel,
    moundH,
    toPumpX,
    toPumpZ,
    path,
    totalLen,
  };
}

/** Sample local position and unit travel tangent at normalized arc length `s` in [0, 1]. */
export function samplePath(path: PourPoint[], s: number, reverse = false): { x: number; z: number; tx: number; tz: number } {
  const n = path.length;
  if (n === 0) return { x: 0, z: 0, tx: 1, tz: 0 };
  if (n === 1) return { x: path[0].x, z: path[0].z, tx: 1, tz: 0 };
  const u = reverse ? clamp(1 - s, 0, 1) : clamp(s, 0, 1);
  let lo = 0, hi = n - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (path[mid].s <= u) lo = mid; else hi = mid;
  }
  const a = path[lo], b = path[hi];
  const span = Math.max(1e-6, b.s - a.s);
  const f = clamp((u - a.s) / span, 0, 1);
  const x = a.x + (b.x - a.x) * f;
  const z = a.z + (b.z - a.z) * f;
  let dx = b.x - a.x, dz = b.z - a.z;
  if (reverse) { dx = -dx; dz = -dz; }
  const len = Math.hypot(dx, dz) || 1;
  return { x, z, tx: dx / len, tz: dz / len };
}

/** World-space hose target and travel tangent at progress `fill` in [0, 1]. */
export function pourCursor(b: Building, e: Elem, fill: number, blinding: boolean): PourCursor | null {
  const spec = pourSpec(b, e, blinding);
  if (!spec) return null;
  const f = clamp(fill, 0, 1);
  let layer: 0 | 1 = 0;
  let layerFill = f;
  let reverse = false;
  if (spec.layers === 2) {
    if (f <= 0.5) {
      layer = 0; layerFill = f * 2; reverse = false;
    } else {
      layer = 1; layerFill = (f - 0.5) * 2; reverse = true;
    }
  }
  const pt = samplePath(spec.path, layerFill, reverse);
  let px = pt.x, pz = pt.z;
  // keep the pump hose nozzle clear of slab openings (crane, shaft, stair, atrium)
  for (const h of spec.holes) {
    const pad = 0.28;
    if (px > h.x0 - pad && px < h.x1 + pad && pz > h.z0 - pad && pz < h.z1 + pad) {
      const dL = Math.abs(px - (h.x0 - 0.34)), dR = Math.abs(px - (h.x1 + 0.34));
      const dN = Math.abs(pz - (h.z0 - 0.34)), dS = Math.abs(pz - (h.z1 + 0.34));
      const md = Math.min(dL, dR, dN, dS);
      if (md === dL) px = Math.max(-spec.w * 0.48, h.x0 - 0.34);
      else if (md === dR) px = Math.min(spec.w * 0.48, h.x1 + 0.34);
      else if (md === dN) pz = Math.max(-spec.d * 0.48, h.z0 - 0.34);
      else pz = Math.min(spec.d * 0.48, h.z1 + 0.34);
    }
  }
  const y = spec.layers === 2 ? (layer === 0 ? spec.y0 + spec.h * 0.5 : spec.y1) : spec.y1;
  return {
    x: spec.cx + px,
    y,
    z: spec.cz + pz,
    tx: pt.tx,
    tz: pt.tz,
    layer,
    layerFill,
    spec,
  };
}

/**
 * Extract the painted polyline vertices (local XZ) for a layer pass of progress `layerFill` in [0, 1].
 * When `reverse` is true (raft layer 2), starts at path end and sweeps back to path start.
 */
export function activeStrokePoints(path: PourPoint[], layerFill: number, reverse = false): Array<{ x: number; z: number }> {
  const n = path.length;
  if (n === 0) return [];
  const f = clamp(layerFill, 0, 1);
  if (f <= 1e-5) {
    const p = reverse ? path[n - 1] : path[0];
    return [{ x: p.x, z: p.z }];
  }
  const out: Array<{ x: number; z: number }> = [];
  if (!reverse) {
    out.push({ x: path[0].x, z: path[0].z });
    for (let i = 1; i < n; i++) {
      if (path[i].s <= f) {
        out.push({ x: path[i].x, z: path[i].z });
      } else {
        const a = path[i - 1], b = path[i];
        const t = clamp((f - a.s) / Math.max(1e-6, b.s - a.s), 0, 1);
        out.push({ x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t });
        break;
      }
    }
  } else {
    const targetS = 1 - f;
    out.push({ x: path[n - 1].x, z: path[n - 1].z });
    for (let i = n - 2; i >= 0; i--) {
      if (path[i].s >= targetS) {
        out.push({ x: path[i].x, z: path[i].z });
      } else {
        const a = path[i + 1], b = path[i];
        const t = clamp((a.s - targetS) / Math.max(1e-6, a.s - b.s), 0, 1);
        out.push({ x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t });
        break;
      }
    }
  }
  return out;
}

/** Minimum squared distance from point (x, z) to polyline `pts`. */
export function polylineDistSq(pts: Array<{ x: number; z: number }>, x: number, z: number): number {
  const n = pts.length;
  if (n === 0) return 1e9;
  if (n === 1) {
    const dx = x - pts[0].x, dz = z - pts[0].z;
    return dx * dx + dz * dz;
  }
  let best = 1e9;
  for (let i = 1; i < n; i++) {
    const ax = pts[i - 1].x, az = pts[i - 1].z;
    const bx = pts[i].x, bz = pts[i].z;
    const vx = bx - ax, vz = bz - az;
    const l2 = vx * vx + vz * vz;
    let t = l2 > 1e-9 ? ((x - ax) * vx + (z - az) * vz) / l2 : 0;
    if (t < 0) t = 0; else if (t > 1) t = 1;
    const px = ax + vx * t - x, pz = az + vz * t - z;
    const d2 = px * px + pz * pz;
    if (d2 < best) best = d2;
  }
  return best;
}

/**
 * Evaluate wet concrete height (0..spec.h + moundH) and normalized coverage (0..1) at local (lx, lz).
 * `pts` must come from `activeStrokePoints(spec.path, layerFill, reverse)` for the active pass.
 */
export function evalPourHeight(
  spec: PourSpec,
  fill: number,
  pts: Array<{ x: number; z: number }>,
  lx: number,
  lz: number,
): { h: number; cov: number; wet: number } {
  const f = clamp(fill, 0, 1);
  const twoLayer = spec.layers === 2;
  const pass2 = twoLayer && f > 0.5;
  const layerFill = twoLayer ? (pass2 ? (f - 0.5) * 2 : f * 2) : f;
  const baseH = pass2 ? spec.h * 0.5 : 0;
  const layerH = twoLayer ? spec.h * 0.5 : spec.h;

  const d2 = polylineDistSq(pts, lx, lz);
  const dist = Math.sqrt(d2);
  const tip = pts[pts.length - 1];
  const dTip2 = tip ? (lx - tip.x) * (lx - tip.x) + (lz - tip.z) * (lz - tip.z) : 1e9;

  // Gentle organic slump edge ripple (fades out at the very end so fill=1 closes flush to the formwork)
  const finishFade = 1 - smoothstep(0.88, 0.995, layerFill);
  const ripple = 0.048 * Math.sin(lx * 4.7 + lz * 3.1) * Math.cos(lx * 2.3 - lz * 5.3) * finishFade;
  // Slight brush expansion in the final 10% so bay corners fill completely before handing off to the static box
  const cornerClose = smoothstep(0.88, 1.0, layerFill) * (spec.isLinear ? 0.35 : 0.55);
  const effR = spec.brushR + ripple + cornerClose;
  const bev = Math.max(0.06, spec.bevel * (1 - 0.4 * smoothstep(0.92, 1.0, layerFill)));

  const layerCov = smoothstep(effR + bev, effR - bev, dist);
  // Live splash mound right under the hose nozzle
  const mound = spec.moundH * Math.exp(-dTip2 / (0.28 * 0.28)) * (1 - smoothstep(0.94, 1.0, f));
  const h = baseH + layerCov * layerH + mound * Math.min(1, layerCov * 2.5);
  const cov = pass2 ? 1 : layerCov;
  // Freshness factor [0..1]: highest near the nozzle / active front edge for glossy wet concrete tint
  const wet = clamp(Math.exp(-dTip2 / (1.35 * 1.35)) * 0.75 + (layerCov > 0.05 && layerCov < 0.95 ? 0.45 : 0), 0, 1);
  return { h, cov, wet };
}

/**
 * Pour crew standing position around the active pour brush cursor:
 *   k=0: hose guide beside/ahead of the nozzle on the pump-retreat side
 *   k=1: vibrator operator trailing just behind the nozzle along the fresh edge
 *   k=2: screed finisher further behind the vibrator leveling the surface
 */
export function pourCrewSpot(
  b: Building,
  e: Elem,
  fill: number,
  blinding: boolean,
  k: number,
): { x: number; z: number; lookX: number; lookZ: number } | null {
  const cur = pourCursor(b, e, fill, blinding);
  if (!cur) return null;
  const { spec, tx, tz } = cur;
  // Side normal perpendicular to brush travel, biased toward the pump (unpoured retreat side)
  let nx = -tz, nz = tx;
  if (nx * spec.toPumpX + nz * spec.toPumpZ < 0) { nx = -nx; nz = -nz; }

  // Clamp neatly inside the building footprint and guarantee >= 0.85 m separation between crew members (never overlap at edges/corners)
  const r = b.rect;
  const xMin = r.x0 + 0.55, xMax = r.x1 - 0.55, zMin = r.z0 + 0.55, zMax = r.z1 - 0.55;
  const rawSpot = (idx: number) => {
    let sx = 0, sz = 0, lx = cur.x, lz = cur.z;
    if (spec.isLinear) {
      const side = (idx % 2 === 0 ? 1 : -1) * 0.82;
      const back = idx === 0 ? 0.3 : idx === 1 ? -0.75 : -1.65;
      sx = tx * back + nx * side;
      sz = tz * back + nz * side;
    } else if (idx === 0) {
      sx = tx * 0.35 + spec.toPumpX * 0.78;
      sz = tz * 0.35 + spec.toPumpZ * 0.78;
    } else if (idx === 1) {
      sx = -tx * 0.9 + nx * 0.78;
      sz = -tz * 0.9 + nz * 0.78;
      lx = cur.x - tx * 0.35; lz = cur.z - tz * 0.35;
    } else {
      sx = -tx * 1.65 - nx * 0.85;
      sz = -tz * 1.65 - nz * 0.85;
      lx = cur.x - tx * 0.9; lz = cur.z - tz * 0.9;
    }
    return { x: clamp(cur.x + sx, xMin, xMax), z: clamp(cur.z + sz, zMin, zMax), lookX: lx, lookZ: lz };
  };
  const placed: Array<{ x: number; z: number; lookX: number; lookZ: number }> = [];
  const cxB = (xMin + xMax) * 0.5, czB = (zMin + zMax) * 0.5;
  const minDistTo = (x: number, z: number) => {
    let m = Infinity;
    for (const prev of placed) m = Math.min(m, Math.hypot(x - prev.x, z - prev.z));
    return m;
  };
  for (let i = 0; i <= k; i++) {
    const p = rawSpot(i);
    if (placed.length && minDistTo(p.x, p.z) < 0.88) {
      let bestX = p.x, bestZ = p.z, bestScore = -Infinity;
      const baseAng = Math.atan2(czB - p.z, cxB - p.x);
      for (const rad of [0.95, 1.35]) {
        for (let a = 0; a < 12; a++) {
          const ang = baseAng + (a * Math.PI * 2) / 12;
          const cx = clamp(p.x + Math.cos(ang) * rad, xMin, xMax);
          const cz = clamp(p.z + Math.sin(ang) * rad, zMin, zMax);
          const md = minDistTo(cx, cz);
          const score = Math.min(md, 1.05) * 4 - Math.hypot(cx - p.x, cz - p.z) * 0.35;
          if (score > bestScore) { bestScore = score; bestX = cx; bestZ = cz; }
        }
      }
      p.x = bestX; p.z = bestZ;
    }
    placed.push(p);
  }
  return placed[k];
}
