import * as THREE from 'three';
import { EXCAVATOR } from '../../sim/earthmoverGeometry.ts';

/**
 * Backhoe bucket section shared by the Blender asset (tools/blender/excavator.py) and the procedural fallback.
 *
 * Bucket frame: origin on the stick pin, +z along the stick and +y toward the link pin at zero curl.
 * The bowl is laid out in its own (f, u) frame: f runs along the floor out to the teeth, u rises from the floor
 * toward the top plate. The floor and teeth follow the tip's curling motion, so the mouth faces the stick underside:
 * the bucket scoops toward the machine, holds its load mouth-up while carrying and faces down at full dump.
 * The tooth tips stay on the simulated tooth point (`EXCAVATOR.toothY/toothZ`).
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
const TY = DIR_Y / DIR_L, TZ = DIR_Z / DIR_L;   // floor / tooth direction
const UY = -TZ, UZ = TY;                        // floor normal, into the bowl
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

/** Outward mouth normal in the (f, u) frame: perpendicular to the chord from the cutting edge to the top front edge. */
const MOUTH_L = Math.hypot(BUCKET.top, BUCKET.front);
export const MOUTH_F = BUCKET.top / MOUTH_L, MOUTH_U = BUCKET.front / MOUTH_L;
/** The same normal in the bucket frame (y, z). */
export const MOUTH_NORMAL: [number, number] = [MOUTH_F * TY + MOUTH_U * UY, MOUTH_F * TZ + MOUTH_U * UZ];
/** Where poured soil leaves the bucket: just inside the middle of the cutting edge. */
export const BUCKET_MOUTH: [number, number, number] = [0, ...bucketYZ(-0.02, 0.04)];

/** Depth of an (f, u) point along the mouth normal; 0 on the mouth plane, negative inside the bowl. */
export const mouthDepth = (p: readonly [number, number]) => p[0] * MOUTH_F + p[1] * MOUTH_U;

export const BUCKET_SOIL = {
  struck: 0.8,      // fill at which the soil is level with the mouth; above it the load heaps
  heap: 0.32,       // heap height above the mouth at a full bucket
  rim: -0.025,      // highest flat level, kept clear of the cheek front strips on the mouth plane
  width: (BUCKET.inner + BUCKET.outer) / 2,  // soil edges sit inside the cheek plates
  cols: 12, rows: 10,
} as const;

/**
 * Soil carried in the bucket. Its exposed surface is a cut through the bowl parallel to the mouth whose depth
 * follows the fill by volume; above the struck level it bulges out of the mouth as a lumpy heap. The surface rim
 * runs along the middle of the wrap plate and cheeks, so it meets the steel without gaps and never shows outside.
 */
export class BucketSoil {
  readonly mesh: THREE.Mesh;
  private readonly mid = bucketSection(BUCKET.shell / 2);
  private readonly levels: { s: number; area: number }[] = [];
  private readonly geometry = new THREE.BufferGeometry();
  private shown = -1;

  constructor(material: THREE.Material) {
    const { cols, rows } = BUCKET_SOIL;
    const n = (cols + 1) * (rows + 1);
    this.geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 3), 3));
    this.geometry.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(n * 3), 3));
    this.geometry.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(n * 2), 2));
    const index: number[] = [];
    for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
      const a = r * (cols + 1) + c, d = a + cols + 1;
      index.push(a, a + 1, d, a + 1, d + 1, d);
    }
    this.geometry.setIndex(index);
    const deepest = Math.min(...this.mid.map(mouthDepth));
    for (let k = 0; k <= 48; k++) {
      const s = deepest + ((BUCKET_SOIL.rim - deepest) * k) / 48;
      this.levels.push({ s, area: this.areaBelow(s) });
    }
    this.mesh = new THREE.Mesh(this.geometry, material);
    this.mesh.name = 'fill';
    this.mesh.castShadow = true; this.mesh.receiveShadow = true;
    this.mesh.raycast = () => {};
    this.mesh.visible = false;
  }

  /** Area of the bowl section below the level s (the section is convex, closed by the mouth chord). */
  private areaBelow(s: number) {
    const poly = this.mid, kept: [number, number][] = [];
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i], b = poly[(i + 1) % poly.length], da = mouthDepth(a) - s, db = mouthDepth(b) - s;
      if (da <= 0) kept.push(a);
      if (da * db < 0) { const t = da / (da - db); kept.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]); }
    }
    let area = 0;
    for (let i = 0; i < kept.length; i++) {
      const a = kept[i], b = kept[(i + 1) % kept.length];
      area += a[0] * b[1] - b[0] * a[1];
    }
    return Math.abs(area) / 2;
  }

  /** Level whose section area is the given share of the struck section. */
  private levelFor(share: number) {
    const lv = this.levels, target = share * lv[lv.length - 1].area;
    for (let k = 1; k < lv.length; k++) {
      if (lv[k].area >= target) {
        const t = (target - lv[k - 1].area) / Math.max(1e-9, lv[k].area - lv[k - 1].area);
        return lv[k - 1].s + (lv[k].s - lv[k - 1].s) * t;
      }
    }
    return BUCKET_SOIL.rim;
  }

  /** The two points where the level s crosses the bowl wall: the floor side first, then the top plate side. */
  private cut(s: number): [[number, number], [number, number]] {
    const hits: [number, number][] = [];
    const poly = this.mid;
    for (let i = 0; i + 1 < poly.length && hits.length < 2; i++) {
      const a = poly[i], b = poly[i + 1], da = mouthDepth(a) - s, db = mouthDepth(b) - s;
      if ((da > 0) !== (db > 0)) { const t = da / (da - db); hits.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]); }
    }
    if (hits.length < 2) return [poly[0], poly[poly.length - 1]];
    return [hits[0], hits[1]];
  }

  /** Shape the soil for a fill fraction (0..1). */
  update(fill: number) {
    const f = Math.min(1, Math.max(0, fill));
    this.mesh.visible = f > 0.02;
    if (!this.mesh.visible || Math.abs(f - this.shown) < 0.002) return;
    this.shown = f;
    const S = BUCKET_SOIL, { cols, rows, width } = S;
    const level = this.levelFor(Math.min(1, f / S.struck));
    const [a, b] = this.cut(level);
    const heap = S.heap * Math.min(1, Math.max(0, (f - S.struck) / (1 - S.struck)));
    const crown = 0.05 * Math.min(1, f / 0.3);
    const span = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const pos = this.geometry.attributes.position as THREE.BufferAttribute;
    const uv = this.geometry.attributes.uv as THREE.BufferAttribute;
    for (let r = 0; r <= rows; r++) {
      const x = -width + (2 * width * r) / rows, xs = x / width;
      const across = Math.pow(Math.max(0, 1 - xs * xs), 0.6);
      for (let c = 0; c <= cols; c++) {
        const p = c / cols, q = 1 - p;   // p from the floor side, q from the top plate side
        const along = Math.sin(Math.PI * p);
        // the heap peaks a little toward the cutting edge and stays low under the pins at the top plate edge
        const mound = (Math.pow(q, 1.3) * (1 - q)) / 0.2066;
        const lumps = 0.024 * along * (1 - xs * xs) *
          (Math.sin(x * 11.3 + p * 7.1) * Math.cos(p * 9.7 - x * 3.3) * 0.7 + 0.3 * Math.sin(x * 23 + p * 19));
        const h = (heap * mound + crown * along) * across + lumps;
        const sf = a[0] + (b[0] - a[0]) * p + MOUTH_F * h, su = a[1] + (b[1] - a[1]) * p + MOUTH_U * h;
        const [y, z] = bucketYZ(sf, su);
        const i = r * (cols + 1) + c;
        pos.setXYZ(i, x, y, z);
        uv.setXY(i, x * 1.4, p * span * 1.4);
      }
    }
    pos.needsUpdate = true; uv.needsUpdate = true;
    this.geometry.computeVertexNormals();
    this.geometry.computeBoundingSphere();
  }
}

type Quad = [THREE.Vector3, THREE.Vector3, THREE.Vector3, THREE.Vector3];
const at = (x: number, f: number, u: number) => { const [y, z] = bucketYZ(f, u); return new THREE.Vector3(x, y, z); };

/** Box in the bowl frame spanning [f0, f1] × [u0, u1] × [x0, x1]; the f1 end can taper (teeth). */
function bowlBox(f0: number, f1: number, u0: number, u1: number, x0: number, x1: number, tipScale = 1): Quad[] {
  const xm = (x0 + x1) / 2, xh = (x1 - x0) / 2, um = (u0 + u1) / 2, uh = (u1 - u0) / 2;
  const p = (fe: number, us: number, xsg: number) => {
    const s = fe === f1 ? tipScale : 1;
    return at(xm + xsg * xh * s, fe, um + us * uh * s);
  };
  const v = [p(f0, -1, -1), p(f0, -1, 1), p(f0, 1, 1), p(f0, 1, -1), p(f1, -1, -1), p(f1, -1, 1), p(f1, 1, 1), p(f1, 1, -1)];
  return [[0, 1, 2, 3], [4, 7, 6, 5], [0, 4, 5, 1], [3, 2, 6, 7], [0, 3, 7, 4], [1, 5, 6, 2]]
    .map((f) => f.map((i) => v[i]) as Quad);
}

/**
 * Procedural stand-in for the Blender bucket (shown until the GLB loads): the same bowl as a single plate with
 * cheeks, cutting edge, teeth and pin ears. Drawn double sided, so face winding does not matter.
 */
export function bucketShellGeometry() {
  const outer = bucketSection(BUCKET.shell), w = BUCKET.outer;
  const plates: Quad[] = [], steel: Quad[] = [];
  for (let i = 0; i + 1 < outer.length; i++) {
    const [f0, u0] = outer[i], [f1, u1] = outer[i + 1];
    plates.push([at(-w, f0, u0), at(w, f0, u0), at(w, f1, u1), at(-w, f1, u1)]);
  }
  const cheeks: THREE.Vector3[][] = [-1, 1].map((s) => outer.map(([f, u]) => at(s * w, f, u)));
  steel.push(...bowlBox(-0.16, 0.02, -0.07, 0.02, -w - 0.02, w + 0.02));
  for (let k = 0; k < 5; k++) {
    const x = (k - 2) * EXCAVATOR.toothSpacing;
    steel.push(...bowlBox(-0.05, BUCKET.tooth, -0.085, 0.035, x - 0.075, x + 0.075, 0.45));
  }
  for (const s of [-1, 1]) plates.push(...bowlBox(-0.86, -0.18, 1.07, 1.5, s * 0.176, s * 0.276));
  const build = (quads: Quad[], polys: THREE.Vector3[][] = []) => {
    const pts: number[] = [];
    const tri = (a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3) => pts.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
    for (const [a, b, c, d] of quads) { tri(a, b, c); tri(a, c, d); }
    for (const poly of polys) for (let i = 1; i + 1 < poly.length; i++) tri(poly[0], poly[i], poly[i + 1]);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
    g.computeVertexNormals();
    return g;
  };
  return { shell: build(plates, cheeks), steel: build(steel) };
}
