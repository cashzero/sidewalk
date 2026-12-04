// Heightfield terrain with procedural modification (dig, deposit, grade, relax).
import { LOT } from './config.ts';
import { clamp } from '../core/math.ts';

export const TW = LOT.x1 - LOT.x0 + 1; // vertices along x
export const TH = LOT.z1 - LOT.z0 + 1; // vertices along z
export const CW = TW - 1, CH = TH - 1; // cells

export const SURF = { dirt: 0, gravel: 1, compacted: 2, concrete: 3, soil: 4 } as const;

export class Terrain {
  h = new Float32Array(TW * TH);
  /** Per-vertex excavation floor (NaN = not part of an excavation). */
  floor = new Float32Array(TW * TH).fill(NaN);
  surf = new Uint8Array(CW * CH);
  /** Per-cell compaction 0..1 (roller passes). */
  compact = new Float32Array(CW * CH);
  // dirty rect in vertex coords, for renderer & nav
  dx0 = 0; dz0 = 0; dx1 = TW - 1; dz1 = TH - 1; dirty = true;
  ndx0 = 0; ndz0 = 0; ndx1 = TW - 1; ndz1 = TH - 1; navDirty = true;
  version = 0;

  vi(vx: number, vz: number) { return vz * TW + vx; }
  vxOf(x: number) { return Math.round(x - LOT.x0); }
  vzOf(z: number) { return Math.round(z - LOT.z0); }
  inside(x: number, z: number) { return x >= LOT.x0 && x <= LOT.x1 && z >= LOT.z0 && z <= LOT.z1; }

  heightAt(x: number, z: number): number {
    if (!this.inside(x, z)) return 0;
    const fx = x - LOT.x0, fz = z - LOT.z0;
    let vx = Math.floor(fx), vz = Math.floor(fz);
    if (vx >= TW - 1) vx = TW - 2; if (vz >= TH - 1) vz = TH - 2;
    const tx = fx - vx, tz = fz - vz;
    const h = this.h, i = vz * TW + vx;
    const a = h[i], b = h[i + 1], c = h[i + TW], d = h[i + TW + 1];
    return (a * (1 - tx) + b * tx) * (1 - tz) + (c * (1 - tx) + d * tx) * tz;
  }
  /** Height range of the cell containing (x,z). */
  cellRange(cx: number, cz: number): number {
    const i = cz * TW + cx, h = this.h;
    const a = h[i], b = h[i + 1], c = h[i + TW], d = h[i + TW + 1];
    return Math.max(a, b, c, d) - Math.min(a, b, c, d);
  }
  surfAt(x: number, z: number): number {
    const cx = Math.floor(x - LOT.x0), cz = Math.floor(z - LOT.z0);
    if (cx < 0 || cz < 0 || cx >= CW || cz >= CH) return SURF.concrete;
    return this.surf[cz * CW + cx];
  }
  setSurfRect(x0: number, z0: number, x1: number, z1: number, s: number) {
    const cx0 = clamp(Math.floor(x0 - LOT.x0), 0, CW - 1), cx1 = clamp(Math.ceil(x1 - LOT.x0) - 1, 0, CW - 1);
    const cz0 = clamp(Math.floor(z0 - LOT.z0), 0, CH - 1), cz1 = clamp(Math.ceil(z1 - LOT.z0) - 1, 0, CH - 1);
    for (let cz = cz0; cz <= cz1; cz++) for (let cx = cx0; cx <= cx1; cx++) this.surf[cz * CW + cx] = s;
    this.markDirty(cx0, cz0, cx1 + 1, cz1 + 1);
  }

  markDirty(vx0: number, vz0: number, vx1: number, vz1: number) {
    vx0 = clamp(vx0, 0, TW - 1); vx1 = clamp(vx1, 0, TW - 1); vz0 = clamp(vz0, 0, TH - 1); vz1 = clamp(vz1, 0, TH - 1);
    if (!this.dirty) { this.dx0 = vx0; this.dz0 = vz0; this.dx1 = vx1; this.dz1 = vz1; this.dirty = true; }
    else { this.dx0 = Math.min(this.dx0, vx0); this.dz0 = Math.min(this.dz0, vz0); this.dx1 = Math.max(this.dx1, vx1); this.dz1 = Math.max(this.dz1, vz1); }
    if (!this.navDirty) { this.ndx0 = vx0; this.ndz0 = vz0; this.ndx1 = vx1; this.ndz1 = vz1; this.navDirty = true; }
    else { this.ndx0 = Math.min(this.ndx0, vx0); this.ndz0 = Math.min(this.ndz0, vz0); this.ndx1 = Math.max(this.ndx1, vx1); this.ndz1 = Math.max(this.ndz1, vz1); }
    this.version++;
  }

  /**
   * Excavate up to `vol` m3 around (x,z) using a soft kernel, never below the
   * per-vertex excavation floor. Returns the removed volume.
   */
  dig(x: number, z: number, vol: number, radius = 1.3): number {
    const vx0 = Math.max(1, Math.floor(x - radius - LOT.x0)), vx1 = Math.min(TW - 2, Math.ceil(x + radius - LOT.x0));
    const vz0 = Math.max(1, Math.floor(z - radius - LOT.z0)), vz1 = Math.min(TH - 2, Math.ceil(z + radius - LOT.z0));
    // weights
    let wsum = 0;
    const ws: number[] = [], idx: number[] = [];
    for (let vz = vz0; vz <= vz1; vz++) for (let vx = vx0; vx <= vx1; vx++) {
      const i = vz * TW + vx, f = this.floor[i];
      if (Number.isNaN(f) || this.h[i] <= f + 1e-3) continue;
      const d = Math.hypot(vx + LOT.x0 - x, vz + LOT.z0 - z);
      if (d > radius) continue;
      const w = 1 - d / (radius + 0.2);
      ws.push(w); idx.push(i); wsum += w;
    }
    if (wsum <= 0) return 0;
    let removed = 0;
    // two passes to redistribute what floors clipped
    let remaining = vol;
    for (let pass = 0; pass < 3 && remaining > 1e-4; pass++) {
      let wsum2 = 0;
      for (let k = 0; k < idx.length; k++) if (this.h[idx[k]] > this.floor[idx[k]] + 1e-3) wsum2 += ws[k];
      if (wsum2 <= 0) break;
      const per = remaining / wsum2;
      for (let k = 0; k < idx.length; k++) {
        const i = idx[k], f = this.floor[i];
        const avail = this.h[i] - f;
        if (avail <= 1e-3) continue;
        const take = Math.min(avail, per * ws[k]);
        this.h[i] -= take; removed += take; remaining -= take;
      }
    }
    this.markDirty(vx0 - 1, vz0 - 1, vx1 + 1, vz1 + 1);
    return removed;
  }

  /** Scratch a narrow furrow at a ripper tooth and turn the displaced soil onto its shoulder. */
  rip(x: number, z: number, sideX: number, sideZ: number, dt: number) {
    const vx = this.vxOf(x), vz = this.vzOf(z);
    const surf = this.surfAt(x, z);
    if (surf === SURF.concrete || surf === SURF.gravel || vx < 2 || vz < 2 || vx > TW - 3 || vz > TH - 3) return;
    const i = this.vi(vx, vz), j = this.vi(vx + sideX, vz + sideZ);
    const floor = this.floor[i], limit = Number.isFinite(floor) ? Math.max(0, this.h[i] - floor) : 1;
    const moved = Math.min(limit, dt * 0.035);
    this.h[i] -= moved; this.h[j] += moved;
    const c = Math.floor(z - LOT.z0) * CW + Math.floor(x - LOT.x0);
    this.compact[c] = Math.max(0, this.compact[c] - dt * 0.43);
    this.surf[c] = SURF.soil;
    this.markDirty(vx - 1, vz - 1, vx + 1, vz + 1);
  }

  /** Remove up to vol from a pile above `base` (no excavation floor needed). */
  scoop(x: number, z: number, vol: number, base = 0, radius = 1.6): number {
    const vx0 = Math.max(1, Math.floor(x - radius - LOT.x0)), vx1 = Math.min(TW - 2, Math.ceil(x + radius - LOT.x0));
    const vz0 = Math.max(1, Math.floor(z - radius - LOT.z0)), vz1 = Math.min(TH - 2, Math.ceil(z + radius - LOT.z0));
    let removed = 0, remaining = vol;
    for (let pass = 0; pass < 4 && remaining > 1e-4; pass++) {
      let wsum = 0;
      for (let vz = vz0; vz <= vz1; vz++) for (let vx = vx0; vx <= vx1; vx++) {
        const i = vz * TW + vx; if (this.h[i] <= base + 0.01) continue;
        const d = Math.hypot(vx + LOT.x0 - x, vz + LOT.z0 - z); if (d > radius) continue;
        wsum += (1 - d / (radius + 0.2)) * Math.min(1, this.h[i] - base);
      }
      if (wsum <= 0) break;
      const per = remaining / wsum;
      for (let vz = vz0; vz <= vz1; vz++) for (let vx = vx0; vx <= vx1; vx++) {
        const i = vz * TW + vx; if (this.h[i] <= base + 0.01) continue;
        const d = Math.hypot(vx + LOT.x0 - x, vz + LOT.z0 - z); if (d > radius) continue;
        const w = (1 - d / (radius + 0.2)) * Math.min(1, this.h[i] - base);
        const take = Math.min(this.h[i] - base, per * w);
        this.h[i] -= take; removed += take; remaining -= take;
      }
    }
    this.markDirty(vx0 - 1, vz0 - 1, vx1 + 1, vz1 + 1);
    return removed;
  }

  /** Deposit volume as a soft mound, then relax slopes to the angle of repose. */
  deposit(x: number, z: number, vol: number, radius = 2.2, talus = 0.8, bounds?: { x0: number; z0: number; x1: number; z1: number }) {
    if (bounds) {
      // material always lands inside the region that relaxes (and is measured): a pile dropped
      // just outside it could never slump and grew into a spike
      const m = Math.max(0, Math.min(radius, (bounds.x1 - bounds.x0) / 2 - 0.5, (bounds.z1 - bounds.z0) / 2 - 0.5));
      x = clamp(x, bounds.x0 + m, bounds.x1 - m); z = clamp(z, bounds.z0 + m, bounds.z1 - m);
    }
    const vx0 = Math.max(1, Math.floor(x - radius - LOT.x0)), vx1 = Math.min(TW - 2, Math.ceil(x + radius - LOT.x0));
    const vz0 = Math.max(1, Math.floor(z - radius - LOT.z0)), vz1 = Math.min(TH - 2, Math.ceil(z + radius - LOT.z0));
    let wsum = 0;
    for (let vz = vz0; vz <= vz1; vz++) for (let vx = vx0; vx <= vx1; vx++) {
      const d = Math.hypot(vx + LOT.x0 - x, vz + LOT.z0 - z); if (d > radius) continue;
      const t = d / radius; wsum += (1 - t * t);
    }
    if (wsum <= 0) return;
    for (let vz = vz0; vz <= vz1; vz++) for (let vx = vx0; vx <= vx1; vx++) {
      const d = Math.hypot(vx + LOT.x0 - x, vz + LOT.z0 - z); if (d > radius) continue;
      const t = d / radius; this.h[vz * TW + vx] += vol * (1 - t * t) / wsum;
    }
    this.markDirty(vx0 - 1, vz0 - 1, vx1 + 1, vz1 + 1);
    this.relax(x, z, radius + 4, talus, 6, bounds);
  }

  /**
   * Fill released backfill vertices (floor = NaN, h < maxY) around (x, z) up to `maxY`, never
   * raising above grade or spilling onto interior excavation floors still locked under a raft.
   */
  backfill(x: number, z: number, vol: number, radius = 2.4, maxY = 0): number {
    const vx0 = Math.max(1, Math.floor(x - radius - LOT.x0)), vx1 = Math.min(TW - 2, Math.ceil(x + radius - LOT.x0));
    const vz0 = Math.max(1, Math.floor(z - radius - LOT.z0)), vz1 = Math.min(TH - 2, Math.ceil(z + radius - LOT.z0));
    const idx: number[] = [], ws: number[] = [];
    for (let vz = vz0; vz <= vz1; vz++) for (let vx = vx0; vx <= vx1; vx++) {
      const i = vz * TW + vx;
      if (!Number.isNaN(this.floor[i]) || this.h[i] >= maxY - 1e-3) continue;
      const d = Math.hypot(vx + LOT.x0 - x, vz + LOT.z0 - z);
      if (d > radius) continue;
      idx.push(i); ws.push(1 - d / (radius + 0.3));
    }
    if (!idx.length) return 0;
    let placed = 0, rem = vol;
    for (let pass = 0; pass < 4 && rem > 1e-4; pass++) {
      let wsum = 0;
      for (let k = 0; k < idx.length; k++) if (this.h[idx[k]] < maxY - 1e-3) wsum += ws[k];
      if (wsum <= 0) break;
      const per = rem / wsum;
      for (let k = 0; k < idx.length; k++) {
        const i = idx[k], room = maxY - this.h[i];
        if (room <= 1e-3) continue;
        const add = Math.min(room, per * ws[k]);
        this.h[i] += add; placed += add; rem -= add;
      }
    }
    this.markDirty(vx0 - 1, vz0 - 1, vx1 + 1, vz1 + 1);
    return placed;
  }

  /** Thermal relaxation in a square neighbourhood: moves material downhill where slope > talus. */
  relax(x: number, z: number, r: number, talus = 0.8, iters = 4, bounds?: { x0: number; z0: number; x1: number; z1: number }) {
    let vx0 = Math.max(1, Math.floor(x - r - LOT.x0)), vx1 = Math.min(TW - 2, Math.ceil(x + r - LOT.x0));
    let vz0 = Math.max(1, Math.floor(z - r - LOT.z0)), vz1 = Math.min(TH - 2, Math.ceil(z + r - LOT.z0));
    if (bounds) {
      vx0 = Math.max(vx0, Math.ceil(bounds.x0 - LOT.x0)); vx1 = Math.min(vx1, Math.floor(bounds.x1 - LOT.x0));
      vz0 = Math.max(vz0, Math.ceil(bounds.z0 - LOT.z0)); vz1 = Math.min(vz1, Math.floor(bounds.z1 - LOT.z0));
    }
    const h = this.h;
    for (let it = 0; it < iters; it++) {
      for (let vz = vz0; vz <= vz1; vz++) for (let vx = vx0; vx <= vx1; vx++) {
        const i = vz * TW + vx;
        const nb = [i + 1, i - 1, i + TW, i - TW];
        for (let k = 0; k < 4; k++) {
          const n = nb[k];
          const nvx = n % TW, nvz = (n / TW) | 0;
          if (nvx < vx0 || nvx > vx1 || nvz < vz0 || nvz > vz1) continue;
          const diff = h[i] - h[n];
          if (diff > talus) {
            const f = this.floor[n];
            // never fill into an active excavation (retaining walls)
            if (!Number.isNaN(f) && f < -0.3) continue;
            const m = (diff - talus) * 0.25;
            h[i] -= m; h[n] += m;
          }
        }
      }
    }
    this.markDirty(vx0 - 1, vz0 - 1, vx1 + 1, vz1 + 1);
  }

  /**
   * Bulldozer blade: within an oriented rectangle, cut above target into `load`,
   * fill below target from load. Returns updated load. With `grade`, the target rises that much per metre forward
   * of (x, z): the blade's bottom tilted with the machine on a slope, not level. With `shape`, the height the ground
   * is meant to have at each point (a stockpile's): no cutting below it, no filling above it.
   */
  blade(x: number, z: number, yaw: number, halfW: number, depth: number, target: number, load: number, maxLoad: number, rate: number,
    grade = 0, shape?: (x: number, z: number) => number): number {
    const c = Math.cos(yaw), s = Math.sin(yaw);
    const r = halfW + depth;
    const vx0 = Math.max(1, Math.floor(x - r - LOT.x0)), vx1 = Math.min(TW - 2, Math.ceil(x + r - LOT.x0));
    const vz0 = Math.max(1, Math.floor(z - r - LOT.z0)), vz1 = Math.min(TH - 2, Math.ceil(z + r - LOT.z0));
    for (let vz = vz0; vz <= vz1; vz++) for (let vx = vx0; vx <= vx1; vx++) {
      const dx = vx + LOT.x0 - x, dz = vz + LOT.z0 - z;
      const fwd = dx * s + dz * c, lat = dx * c - dz * s;
      if (Math.abs(lat) > halfW || fwd < -depth || fwd > depth) continue;
      const i = vz * TW + vx, edge = target + grade * fwd, want = shape ? shape(vx + LOT.x0, vz + LOT.z0) : edge;
      const d = this.h[i] - (shape ? (this.h[i] > edge ? Math.max(edge, want) : Math.min(edge, want)) : edge);
      if (d > 0.01 && load < maxLoad) {
        const take = Math.min(d, rate, maxLoad - load); this.h[i] -= take; load += take;
      } else if (d < -0.01 && load > 0) {
        const put = Math.min(-d, rate, load); this.h[i] += put; load -= put;
      }
    }
    this.markDirty(vx0 - 1, vz0 - 1, vx1 + 1, vz1 + 1);
    return load;
  }

  volumeAbove(x0: number, z0: number, x1: number, z1: number, base: number): number {
    let v = 0;
    const a = clamp(Math.ceil(x0 - LOT.x0), 0, TW - 1), b = clamp(Math.floor(x1 - LOT.x0), 0, TW - 1);
    const c = clamp(Math.ceil(z0 - LOT.z0), 0, TH - 1), d = clamp(Math.floor(z1 - LOT.z0), 0, TH - 1);
    for (let vz = c; vz <= d; vz++) for (let vx = a; vx <= b; vx++) { const e = this.h[vz * TW + vx] - base; if (e > 0) v += e; }
    return v;
  }
  /** Max deviation from a target within rect. */
  deviation(x0: number, z0: number, x1: number, z1: number, target: number): number {
    let m = 0;
    const a = clamp(Math.ceil(x0 - LOT.x0), 0, TW - 1), b = clamp(Math.floor(x1 - LOT.x0), 0, TW - 1);
    const c = clamp(Math.ceil(z0 - LOT.z0), 0, TH - 1), d = clamp(Math.floor(z1 - LOT.z0), 0, TH - 1);
    for (let vz = c; vz <= d; vz++) for (let vx = a; vx <= b; vx++) m = Math.max(m, Math.abs(this.h[vz * TW + vx] - target));
    return m;
  }

  meanDeviation(x0: number, z0: number, x1: number, z1: number, target: number): number {
    let m = 0, n = 0;
    const a = clamp(Math.ceil(x0 - LOT.x0), 0, TW - 1), b = clamp(Math.floor(x1 - LOT.x0), 0, TW - 1);
    const c = clamp(Math.ceil(z0 - LOT.z0), 0, TH - 1), d = clamp(Math.floor(z1 - LOT.z0), 0, TH - 1);
    for (let vz = c; vz <= d; vz++) for (let vx = a; vx <= b; vx++) { m += Math.abs(this.h[vz * TW + vx] - target); n++; }
    return n ? m / n : 0;
  }

  toJSON() {
    return { h: Array.from(this.h), floor: Array.from(this.floor, (v) => (Number.isNaN(v) ? null : v)), surf: Array.from(this.surf), compact: Array.from(this.compact) };
  }
  load(d: { h: number[]; floor: (number | null)[]; surf: number[]; compact: number[] }) {
    this.h.set(d.h); this.floor.set(d.floor.map((v) => (v === null ? NaN : v))); this.surf.set(d.surf); this.compact.set(d.compact);
    this.markDirty(0, 0, TW - 1, TH - 1);
  }
}
