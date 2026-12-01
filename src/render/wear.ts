// Render-only tyre / track wear layer (not part of the simulation or save files).
import * as THREE from 'three';
import type { World } from '../sim/world.ts';
import { LOT } from '../sim/config.ts';

// Tyre / track wear: where machines actually drive, the ground gets darker and compacted-looking.
export const WR = 4;                                   // texels per metre
export const WW = (LOT.x1 - LOT.x0) * WR, WH = (LOT.z1 - LOT.z0) * WR;
/** half-gauge (m), contact half-width (m), wheelbase half-length (m) per machine */
export const GAUGE: Partial<Record<string, [number, number, number]>> = {
  dumpTruck: [0.95, 0.22, 2.2], mixer: [0.95, 0.22, 2.0], flatbed: [0.95, 0.22, 2.6], pump: [1.05, 0.22, 2.6], mobileCrane: [1.15, 0.24, 2.4],
  loader: [0.95, 0.26, 1.2], forklift: [0.6, 0.14, 0.7], roller: [0.0, 0.95, 1.0], excavator: [1.05, 0.32, 1.6], bulldozer: [0.95, 0.3, 1.4],
};
export class Wear {
  data = new Uint8Array(WW * WH);
  tex = new THREE.DataTexture(this.data, WW, WH, THREE.RedFormat, THREE.UnsignedByteType);
  private last = new Map<number, [number, number]>();
  private dirty = false;
  private tUp = 0;
  constructor() {
    this.tex.magFilter = THREE.LinearFilter; this.tex.minFilter = THREE.LinearFilter;
    this.tex.colorSpace = THREE.NoColorSpace; this.tex.needsUpdate = true;
  }
  private disc(x: number, z: number, r: number, add: number) {
    const cx = (x - LOT.x0) * WR, cz = (z - LOT.z0) * WR, rr = r * WR;
    const x0 = Math.max(0, Math.floor(cx - rr)), x1 = Math.min(WW - 1, Math.ceil(cx + rr));
    const z0 = Math.max(0, Math.floor(cz - rr)), z1 = Math.min(WH - 1, Math.ceil(cz + rr));
    for (let iz = z0; iz <= z1; iz++) for (let ix = x0; ix <= x1; ix++) {
      const d = Math.hypot(ix + 0.5 - cx, iz + 0.5 - cz) / Math.max(0.5, rr);
      if (d > 1) continue;
      const i = iz * WW + ix;
      this.data[i] = Math.min(255, this.data[i] + add * (1 - d * d));
    }
    this.dirty = true;
  }
  /** Clear wear under freshly cut / filled ground. */
  clear(x: number, z: number, r: number) {
    const cx = (x - LOT.x0) * WR, cz = (z - LOT.z0) * WR, rr = r * WR;
    for (let iz = Math.max(0, Math.floor(cz - rr)); iz <= Math.min(WH - 1, Math.ceil(cz + rr)); iz++)
      for (let ix = Math.max(0, Math.floor(cx - rr)); ix <= Math.min(WW - 1, Math.ceil(cx + rr)); ix++) this.data[iz * WW + ix] = 0;
    this.dirty = true;
  }
  update(w: World, dt: number) {
    for (const e of w.list) {
      const g = GAUGE[e.kind];
      if (!g || e.removed || !e.active) continue;
      if (e.x < LOT.x0 || e.x > LOT.x1 || e.z < LOT.z0 || e.z > LOT.z1) { this.last.delete(e.id); continue; }
      const prev = this.last.get(e.id);
      if (!prev) { this.last.set(e.id, [e.x, e.z]); continue; }
      const d = Math.hypot(e.x - prev[0], e.z - prev[1]);
      if (d < 0.3) continue;
      if (d > 6) { this.last.set(e.id, [e.x, e.z]); continue; } // teleport / load
      const [half, wid, base] = g;
      const fx = Math.sin(e.yaw), fz = Math.cos(e.yaw), rx = fz, rz = -fx;
      const steps = Math.ceil(d / 0.25);
      const add = e.kind === 'excavator' || e.kind === 'bulldozer' ? 26 : e.kind === 'roller' ? 14 : 18;
      for (let k = 1; k <= steps; k++) {
        const t = k / steps, x = prev[0] + (e.x - prev[0]) * t, z = prev[1] + (e.z - prev[1]) * t;
        for (const ax of [-base, base]) for (const s of half > 0 ? [-1, 1] : [0]) this.disc(x + fx * ax + rx * half * s, z + fz * ax + rz * half * s, wid, add * 0.8);
      }
      this.last.set(e.id, [e.x, e.z]);
    }
    this.tUp += dt;
    if (this.dirty && this.tUp > 0.25) { this.tUp = 0; this.dirty = false; this.tex.needsUpdate = true; }
  }
}

