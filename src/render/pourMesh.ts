// Live 3D paintbrush heightfield renderer for actively pouring concrete elements
// (PC blinding, ground beams, raft foundations, beams, and floor slabs).
// Reads the exact same path & heightfield math from `src/sim/pour.ts`.
import * as THREE from 'three';
import { F, type Building, type Elem } from '../sim/building.ts';
import { activeStrokePoints, evalPourHeight, isPaintPourElem, pourSpec, type PourSpec } from '../sim/pour.ts';
import { pointInHoles } from '../sim/interior.ts';
import { TEX } from './kit.ts';

interface PourSlot {
  mesh: THREE.Mesh;
  geo: THREE.BufferGeometry;
  nx: number;
  nz: number;
  lastFill: number;
  pos: Float32Array;
  uv: Float32Array;
  col: Float32Array;
  idx: Uint16Array;
  cov: Float32Array;
}

let _wetMat: THREE.MeshStandardMaterial | null = null;
function wetPourMaterial(): THREE.MeshStandardMaterial {
  if (!_wetMat) {
    _wetMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      vertexColors: true,
      roughness: 0.52,
      metalness: 0.04,
      map: TEX.concrete(),
    });
  }
  return _wetMat;
}

const EDGE_PAD = 0.003;   // 3 mm inset from bay borders: never coplanar with adjacent cast slabs or side forms
const SKIRT_LIFT = 0.006; // 6 mm above formwork plywood top: never coplanar with horizontal deck / blinding

function createSlot(name: string, nx: number, nz: number): PourSlot {
  const topVerts = (nx + 1) * (nz + 1);
  // Extra bottom-ring vertices for the 4 outer side skirts (2 * (nx + 1) + 2 * (nz + 1))
  const edgeVerts = 2 * (nx + 1) + 2 * (nz + 1);
  const maxVerts = topVerts + edgeVerts;
  const maxTris = nx * nz * 2 + (nx + nz) * 4;

  const pos = new Float32Array(maxVerts * 3);
  const uv = new Float32Array(maxVerts * 2);
  const col = new Float32Array(maxVerts * 3);
  const idx = new Uint16Array(maxTris * 3);
  const cov = new Float32Array(topVerts);

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3).setUsage(THREE.DynamicDrawUsage));
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2).setUsage(THREE.DynamicDrawUsage));
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3).setUsage(THREE.DynamicDrawUsage));
  geo.setIndex(new THREE.BufferAttribute(idx, 1).setUsage(THREE.DynamicDrawUsage));

  const mesh = new THREE.Mesh(geo, wetPourMaterial());
  mesh.name = name;
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  mesh.frustumCulled = false;

  return { mesh, geo, nx, nz, lastFill: -1, pos, uv, col, idx, cov };
}

function updateSlot(slot: PourSlot, spec: PourSpec, fill: number) {
  const { nx, nz, pos, uv, col, idx, cov } = slot;
  const twoLayer = spec.layers === 2;
  const pass2 = twoLayer && fill > 0.5;
  const layerFill = twoLayer ? (pass2 ? (fill - 0.5) * 2 : fill * 2) : fill;
  const strokePts = activeStrokePoints(spec.path, layerFill, pass2);

  const hw = Math.max(0.02, spec.w * 0.5 - EDGE_PAD);
  const hd = Math.max(0.02, spec.d * 0.5 - EDGE_PAD);
  const ySkirt = spec.y0 + SKIRT_LIFT;

  // Base wet concrete color (linear RGB): blinding is warm sandy-grey, structural concrete is cool wet grey
  const baseR = spec.blinding ? 0.36 : 0.165;
  const baseG = spec.blinding ? 0.34 : 0.175;
  const baseB = spec.blinding ? 0.30 : 0.188;

  const stride = nx + 1;
  // 1. Evaluate top heightfield grid
  for (let iz = 0; iz <= nz; iz++) {
    const vz = iz / nz;
    const lz = -hd + vz * hd * 2;
    for (let ix = 0; ix <= nx; ix++) {
      const vx = ix / nx;
      const lx = -hw + vx * hw * 2;
      const vi = iz * stride + ix;
      const res = evalPourHeight(spec, fill, strokePts, lx, lz);
      cov[vi] = res.cov;
      const y = res.cov > 0.004 ? spec.y0 + Math.max(SKIRT_LIFT, res.h) : ySkirt;

      const p3 = vi * 3;
      pos[p3] = spec.cx + lx;
      pos[p3 + 1] = y;
      pos[p3 + 2] = spec.cz + lz;

      const u2 = vi * 2;
      uv[u2] = (spec.cx + lx) * 0.35;
      uv[u2 + 1] = (spec.cz + lz) * 0.35;

      // Fresh wet sheen near the hose nozzle & active slump lip is noticeably darker/richer
      const shade = 1 - res.wet * 0.19;
      col[p3] = baseR * shade;
      col[p3 + 1] = baseG * shade;
      col[p3 + 2] = baseB * shade;
    }
  }

  let ic = 0;
  // 2. Emit top surface triangles only for painted quads (unpainted cells and slab openings stay clear)
  const holes = spec.holes;
  for (let iz = 0; iz < nz; iz++) {
    const qz = -hd + ((iz + 0.5) / nz) * hd * 2;
    for (let ix = 0; ix < nx; ix++) {
      if (holes.length) {
        const qx = -hw + ((ix + 0.5) / nx) * hw * 2;
        if (pointInHoles(qx, qz, holes)) continue;
      }
      const a = iz * stride + ix;
      const b = a + 1;
      const c = a + stride;
      const d = c + 1;
      if (cov[a] <= 0.005 && cov[b] <= 0.005 && cov[c] <= 0.005 && cov[d] <= 0.005) continue;
      // CCW facing +Y: (a, c, b) and (b, c, d)
      idx[ic++] = a; idx[ic++] = c; idx[ic++] = b;
      idx[ic++] = b; idx[ic++] = c; idx[ic++] = d;
    }
  }

  // 3. Emit outward-facing outer bay skirts wherever painted concrete touches the bay perimeter
  let nextVert = (nx + 1) * (nz + 1);
  const emitEdge = (count: number, topAt: (k: number) => number, flip: boolean) => {
    const botStart = nextVert;
    for (let k = 0; k <= count; k++) {
      const tv = topAt(k);
      const bv = nextVert++;
      const tp = tv * 3, bp = bv * 3;
      pos[bp] = pos[tp];
      pos[bp + 1] = ySkirt;
      pos[bp + 2] = pos[tp + 2];
      uv[bv * 2] = uv[tv * 2];
      uv[bv * 2 + 1] = uv[tv * 2 + 1] + 0.15;
      col[bp] = col[tp] * 0.88;
      col[bp + 1] = col[tp + 1] * 0.88;
      col[bp + 2] = col[tp + 2] * 0.88;
    }
    for (let k = 0; k < count; k++) {
      const t0 = topAt(k), t1 = topAt(k + 1);
      if (cov[t0] <= 0.005 && cov[t1] <= 0.005) continue;
      if (pos[t0 * 3 + 1] <= ySkirt + 0.003 && pos[t1 * 3 + 1] <= ySkirt + 0.003) continue;
      const b0 = botStart + k, b1 = botStart + k + 1;
      if (!flip) {
        idx[ic++] = t0; idx[ic++] = t1; idx[ic++] = b0;
        idx[ic++] = t1; idx[ic++] = b1; idx[ic++] = b0;
      } else {
        idx[ic++] = t0; idx[ic++] = b0; idx[ic++] = t1;
        idx[ic++] = t1; idx[ic++] = b0; idx[ic++] = b1;
      }
    }
  };

  // North (iz=0, -Z): (t0, t1, b0)
  emitEdge(nx, (k) => k, false);
  // South (iz=nz, +Z): (t0, b0, t1)
  emitEdge(nx, (k) => nz * stride + k, true);
  // West (ix=0, -X): (t0, b0, t1)
  emitEdge(nz, (k) => k * stride, true);
  // East (ix=nx, +X): (t0, t1, b0)
  emitEdge(nz, (k) => k * stride + nx, false);

  slot.geo.setDrawRange(0, ic);
  (slot.geo.attributes.position as THREE.BufferAttribute).needsUpdate = true;
  (slot.geo.attributes.uv as THREE.BufferAttribute).needsUpdate = true;
  (slot.geo.attributes.color as THREE.BufferAttribute).needsUpdate = true;
  slot.geo.index!.needsUpdate = true;
  slot.geo.computeVertexNormals();
  slot.geo.computeBoundingSphere();
  slot.lastFill = fill;
}

/** Manages live 3D paintbrush meshes for all currently pouring horizontal/linear elements of one building. */
export class ActivePourView {
  group = new THREE.Group();
  private b: Building;
  private slots = new Map<string, PourSlot>();

  constructor(b: Building) {
    this.b = b;
    this.group.name = 'bld:' + b.id + ':activePours';
  }

  private syncElem(e: Elem, blinding: boolean, fill: number, seen: Set<string>) {
    const key = `${e.id}:${blinding ? 'b' : 'c'}`;
    seen.add(key);
    let slot = this.slots.get(key);
    if (slot && Math.abs(slot.lastFill - fill) < 1e-4) return;
    const spec = pourSpec(this.b, e, blinding);
    if (!spec) return;
    if (!slot) {
      let nx = 22, nz = 22;
      if (spec.isLinear) {
        const ax = e.ax === 0;
        nx = ax ? 20 : 4;
        nz = ax ? 4 : 20;
      }
      slot = createSlot(`bld:${this.b.id}:pour:${key}`, nx, nz);
      this.slots.set(key, slot);
      this.group.add(slot.mesh);
    }
    updateSlot(slot, spec, fill);
  }

  update(cutLevel: number) {
    const b = this.b;
    const seen = new Set<string>();
    for (const e of b.elems) {
      if (!isPaintPourElem(e.t)) continue;
      if (e.lv > cutLevel) continue;
      if (e.bFill > 0 && e.bFill < 1 && !(e.st & F.BLIND)) {
        this.syncElem(e, true, e.bFill, seen);
      }
      if (e.fill > 0 && e.fill < 1 && !(e.st & F.CONC)) {
        this.syncElem(e, false, e.fill, seen);
      }
    }
    for (const [key, slot] of this.slots) {
      if (!seen.has(key)) {
        this.group.remove(slot.mesh);
        slot.geo.dispose();
        this.slots.delete(key);
      }
    }
  }

  dispose() {
    for (const slot of this.slots.values()) {
      this.group.remove(slot.mesh);
      slot.geo.dispose();
    }
    this.slots.clear();
  }
}
