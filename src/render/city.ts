// The neighbourhood round the site (docs/SCENE.md section 7): what CITY_PLAN puts in each block, built from plain
// parts with plain colours (merged with the rest of the scenery by flattenBaked, so they cost no draw call) and
// facade boxes (one mesh for the whole city, its windows, shops and arcades drawn by the facade shader).
// Render only: nothing here is read by the simulation.
import * as THREE from 'three';
import { M, mat, box, cyl, PAL, TEX } from './kit.ts';
import { FACADE_GROUND as GROUND, FACADE_PATTERN as PATTERN, type FacadeBox, type FacadeSide } from './facade.ts';
import { CITY_EDGE, type CityBlock, type CityPart } from '../sim/layout.ts';
import { hash2 } from '../core/rng.ts';

export interface Rect { x0: number; z0: number; x1: number; z1: number }

/** Pavement round a block, inside its kerb; buildings stand another metre in. */
const PAVE = 3.5;
const FLOOR = 3.2;
/** Heights of the layers laid on a block's pavement (top 0.16, kerb 0.17): each at least 2–3 cm above the one under it. */
const GROUND_BOTTOM = 0.17, GROUND_TOP = 0.2, PAINT = 0.225, PAINT_ON_PAINT = 0.25;
const SIGNS = [0xc8473a, 0x2f6fb0, 0x3b8a55, 0xe0a33a, 0xeae8e2, 0x2a9d8f, 0xe07a2a];
const SHOPS = [0x2a9d8f, 0xe07a2a, 0x3b8a55, 0x2f6fb0, 0xc8473a];
const HOUSE_WALLS = [0xd8cdb8, 0xc9c3b6, 0xe0d2c2, 0xbfc4bd, 0xd6c8c8, 0xcfd3d6, 0xe3dccd, 0xc8bba6];
const CARS = [0xeeeeec, 0xb8bcc0, 0x2b2d31, 0x9c2a26, 0x2c4f7c, 0x6b6e72, 0xd9d4c4, 0xeeeeec];
const OPPOSITE: Record<FacadeSide, FacadeSide> = { x0: 'x1', x1: 'x0', z0: 'z1', z1: 'z0' };
const pick = <T>(a: readonly T[], h: number) => a[Math.min(a.length - 1, Math.floor(h * a.length))];

/** A plot seen from the street it fronts: u runs along the frontage (from its x0 or z0 end), v from the front edge in. */
class Frame {
  readonly r: Rect; readonly front: FacadeSide;
  readonly U: number; readonly V: number;
  private readonly alongX: boolean;
  constructor(r: Rect, front: FacadeSide) {
    this.r = r; this.front = front;
    this.alongX = front === 'z0' || front === 'z1';
    this.U = this.alongX ? r.x1 - r.x0 : r.z1 - r.z0; this.V = this.alongX ? r.z1 - r.z0 : r.x1 - r.x0;
  }
  at(u: number, v: number): [number, number] {
    const r = this.r;
    switch (this.front) {
      case 'z0': return [r.x0 + u, r.z0 + v];
      case 'z1': return [r.x0 + u, r.z1 - v];
      case 'x0': return [r.x0 + v, r.z0 + u];
      default: return [r.x1 - v, r.z0 + u];
    }
  }
  rect(u0: number, u1: number, v0: number, v1: number): Rect {
    const [ax, az] = this.at(u0, v0), [bx, bz] = this.at(u1, v1);
    return { x0: Math.min(ax, bx), x1: Math.max(ax, bx), z0: Math.min(az, bz), z1: Math.max(az, bz) };
  }
  /** The world side of the plot's front, back, u = 0 end and u = U end. */
  side(s: 'front' | 'back' | 'uLo' | 'uHi'): FacadeSide {
    if (s === 'front') return this.front;
    if (s === 'back') return OPPOSITE[this.front];
    return this.alongX ? (s === 'uLo' ? 'x0' : 'x1') : (s === 'uLo' ? 'z0' : 'z1');
  }
  /** Yaw that turns an object's local +x out of the plot, towards the street (three.js: +x goes to (cos, 0, −sin)). */
  get outYaw() { return { z0: Math.PI / 2, z1: -Math.PI / 2, x0: Math.PI, x1: 0 }[this.front]; }
  /** Yaw that turns an object's local +x along +u. */
  get alongYaw() { return this.alongX ? 0 : -Math.PI / 2; }
}

export class CityBuilder {
  /** Static parts, to be merged with the scenery. */
  readonly group = new THREE.Group();
  /** The buildings' walls, for the one facade mesh. */
  readonly walls: FacadeBox[] = [];
  /** Trees in parks and the school grounds (drawn with the street trees). */
  readonly trees: [number, number][] = [];
  /** Driveways and gateways across the pavement: no street tree or lamp there. */
  readonly keepOut: Rect[] = [];
  private seed = 1;
  private readonly m = {
    roof: mat({ color: 0x5d6168, rough: 0.85, map: TEX.concrete() }),
    parapet: mat({ color: 0x8a8d92, rough: 0.8 }),
    ac: mat({ color: 0xd8d9d6, rough: 0.5, metal: 0.3 }),
    tank: mat({ color: 0x3a74c8, rough: 0.5 }),
    steelTank: mat({ color: 0xc8ccd0, rough: 0.4, metal: 0.6 }),
    grass: mat({ color: 0x7ea456, rough: 0.95 }),
    hedge: mat({ color: 0x4f7a3a, rough: 0.9 }),
    lot: mat({ color: 0x5f6368, rough: 0.92 }),
    paving: mat({ color: 0xc9c6bf, rough: 0.9 }),
    line: mat({ color: PAL.line, rough: 0.6 }),
    wood: mat({ color: PAL.wood, rough: 0.8 }),
    glass: mat({ color: 0x2a3038, rough: 0.2 }),
    tyre: mat({ color: 0x1d1f22, rough: 0.8 }),
  };
  private readonly colours = new Map<string, THREE.Material>();
  private c(hex: number, rough = 0.7, metal = 0) {
    const k = `${hex}|${rough}|${metal}`;
    let m = this.colours.get(k);
    if (!m) { m = mat({ color: hex, rough, metal }); this.colours.set(k, m); }
    return m;
  }

  build(blocks: CityBlock[], plan: CityPart[][]) {
    blocks.forEach((b, i) => this.block(b, plan[i] ?? [{ use: 'apartments' }]));
  }

  /** Cut a block (inside its pavement) into its parts along its long side; tell each which of its sides are on a street. */
  private block(b: CityBlock, parts: CityPart[]) {
    const R = { x0: b.x0 + PAVE, z0: b.z0 + PAVE, x1: b.x1 - PAVE, z1: b.z1 - PAVE };
    const alongX = b.x1 - b.x0 >= b.z1 - b.z0;
    // every side of a block is on a street but the ones at the edge of the city
    const street = { x0: b.x0 > -CITY_EDGE.x, x1: b.x1 < CITY_EDGE.x, z0: b.z0 > -CITY_EDGE.z, z1: b.z1 < CITY_EDGE.z };
    let a = alongX ? R.x0 : R.z0;
    const end = alongX ? R.x1 : R.z1;
    parts.forEach((p, k) => {
      const last = k === parts.length - 1, len = last ? end - a : Math.min(p.len ?? end - a, end - a);
      const r = alongX ? { x0: a, x1: a + len, z0: R.z0, z1: R.z1 } : { x0: R.x0, x1: R.x1, z0: a, z1: a + len };
      const onStreet: Record<FacadeSide, boolean> = alongX
        ? { x0: k === 0 && street.x0, x1: last && street.x1, z0: street.z0, z1: street.z1 }
        : { x0: street.x0, x1: street.x1, z0: k === 0 && street.z0, z1: last && street.z1 };
      a += len;
      if (len < 4) return;
      const front = p.front ?? towardsSite(r, onStreet);
      switch (p.use) {
        case 'apartments': return this.apartments(p, r, onStreet);
        case 'rowHouses': return this.rowHouses(p, r, onStreet, front);
        case 'cornerShop': return this.shop(r, onStreet);
        case 'supermarket': return this.shop(r, onStreet, front, 1);
        case 'offices': return this.offices(p, r);
        case 'park': return this.park(r);
        case 'parking': return this.parking(new Frame(r, front), onStreet, b);
        case 'school': return this.school(new Frame(r, front), b);
        case 'police': return this.police(p, new Frame(r, front), b);
        case 'fire': return this.fire(p, new Frame(r, front), b);
      }
    });
  }

  // ---------------------------------------------------------------- buildings
  private floors(p: CityPart, seed: number, dflt: [number, number] = [3, 11]) {
    const [lo, hi] = p.floors ?? dflt;
    return lo + Math.floor(hash2(seed, 1) * (hi - lo + 1));
  }

  /** Blocks of flats on lots of about 22 × 20 m (3.5 m pavement + 1 m), with shops under them if `shops`. */
  private apartments(p: CityPart, r: Rect, onStreet: Record<FacadeSide, boolean>) {
    const lotsX = Math.max(1, Math.round((r.x1 - r.x0) / 22)), lotsZ = Math.max(1, Math.round((r.z1 - r.z0) / 20));
    for (let i = 0; i < lotsX; i++) for (let k = 0; k < lotsZ; k++) {
      const seed = ++this.seed;
      const l = { x0: r.x0 + ((r.x1 - r.x0) / lotsX) * i + 1, x1: r.x0 + ((r.x1 - r.x0) / lotsX) * (i + 1) - 1, z0: r.z0 + ((r.z1 - r.z0) / lotsZ) * k + 1, z1: r.z0 + ((r.z1 - r.z0) / lotsZ) * (k + 1) - 1 };
      if (l.x1 - l.x0 < 6 || l.z1 - l.z0 < 6) continue;
      const floors = this.floors(p, seed), H = floors * FLOOR;
      const faces = { x0: i === 0 && onStreet.x0, x1: i === lotsX - 1 && onStreet.x1, z0: k === 0 && onStreet.z0, z1: k === lotsZ - 1 && onStreet.z1 };
      const sides: FacadeBox['sides'] = {};
      if (p.shops) for (const s of ['x0', 'x1', 'z0', 'z1'] as const) if (faces[s]) sides[s] = { ground: GROUND.shops };
      this.walls.push({ ...l, h: H, floors, style: Math.floor(hash2(seed, 2) * 6), seed, sides });
      this.roof(l, H, seed, { ac: [2, 6], tank: 'big' });
      // an awning over the shops on the street towards the site, at about half of them
      const s = towardsSite(l, faces);
      if (p.shops && faces[s] && hash2(seed, 5) > 0.5) this.awning(l, s, pick(SIGNS, hash2(seed, 6)));
    }
  }

  /**
   * Row houses: units 5–7 m wide side by side, each its own height, the street front an arcade under a sign with a
   * vertical sign over it at some. A part deep enough has a second row back to back.
   */
  private rowHouses(p: CityPart, r: Rect, onStreet: Record<FacadeSide, boolean>, front: FacadeSide) {
    const f = new Frame(r, front);
    const rows = f.V >= 34 ? 2 : 1, D = Math.min(15, rows === 2 ? (f.V - 8) / 2 : f.V - 2);
    for (let row = 0; row < rows; row++) {
      const fr = row === 0 ? f : new Frame(r, OPPOSITE[front]);
      // widths first, then heights: a unit's side walls and parapets depend on its neighbours'
      const units: { u0: number; u1: number; floors: number; seed: number }[] = [];
      for (let u = 1; u < fr.U - 1 - 0.01;) {
        const seed = ++this.seed;
        let w = 5 + 0.5 * Math.floor(hash2(seed, 7) * 5);
        if (fr.U - 1 - u < w + 4) w = fr.U - 1 - u;
        units.push({ u0: u, u1: u + w, floors: this.floors(p, seed, [3, 5]), seed });
        u += w;
      }
      units.forEach((n, k) => {
        const { seed, floors } = n, H = floors * FLOOR;
        const l = fr.rect(n.u0, n.u1, 1, 1 + D);
        const lo = units[k - 1], hi = units[k + 1];
        const fs = fr.side('front'), bs = fr.side('back'), ls = fr.side('uLo'), hs = fr.side('uHi');
        const sides: FacadeBox['sides'] = {};
        sides[fs] = { pattern: PATTERN.homes, ground: onStreet[fs] ? GROUND.arcade : GROUND.none };
        sides[bs] = { pattern: PATTERN.homes };
        sides[ls] = { pattern: lo ? PATTERN.blank : PATTERN.homes };
        sides[hs] = { pattern: hi ? PATTERN.blank : PATTERN.homes };
        this.walls.push({ ...l, h: H, floors, style: Math.floor(hash2(seed, 2) * 6), seed, wallColor: pick(HOUSE_WALLS, hash2(seed, 3)), accent: pick(SIGNS, hash2(seed, 4)), sides });
        const parapets: FacadeSide[] = [fs, bs];
        if (!lo || lo.floors < floors) parapets.push(ls);
        if (!hi || hi.floors < floors) parapets.push(hs);
        this.roof(l, H, seed, { parapets, ac: [0, 2], tank: 'small' });
        // a vertical sign at the frontage, from the second floor up to the fourth at most
        if (onStreet[fs] && floors >= 3 && hash2(seed, 9) > 0.45) {
          const top = Math.min(floors, 4) * FLOOR - 0.4, y0 = FLOOR + 0.3;
          const [x, z] = fr.at(n.u0 + 0.6, 1 - 0.47);
          const g = box(0.18, top - y0, 0.9, this.c(pick(SIGNS, hash2(seed, 10)), 0.6), { x, y: (top + y0) / 2, z, ry: fr.alongYaw });
          this.group.add(g);
        }
      });
    }
  }

  /**
   * A shop filling its plot: one or two floors (or `floors`), glass on its street sides (and on `front`, a supermarket's
   * side to its car park) under a band of its colour.
   */
  private shop(r: Rect, onStreet: Record<FacadeSide, boolean>, front?: FacadeSide, storeys?: number) {
    const seed = ++this.seed;
    const l = { x0: r.x0 + 1, x1: r.x1 - 1, z0: r.z0 + 1, z1: r.z1 - 1 };
    const floors = storeys ?? (hash2(seed, 1) > 0.5 ? 2 : 1), H = floors * (floors === 1 && storeys ? 4.5 : 3.6);
    const sides: FacadeBox['sides'] = {};
    for (const s of ['x0', 'x1', 'z0', 'z1'] as const) if (onStreet[s] || s === front) sides[s] = { ground: GROUND.shop };
    this.walls.push({ ...l, h: H, floors, style: 1, seed, wallColor: 0xeeeeea, accent: pick(SHOPS, hash2(seed, 4)), sides });
    this.roof(l, H, seed, { ac: [1, 3] });
  }

  /** Office towers in glass, one per 26 m of the part, on a glazed lobby, with a plant room on the roof. */
  private offices(p: CityPart, r: Rect) {
    const alongX = r.x1 - r.x0 >= r.z1 - r.z0, along = alongX ? r.x1 - r.x0 : r.z1 - r.z0, across = alongX ? r.z1 - r.z0 : r.x1 - r.x0;
    const n = Math.max(1, Math.round(along / 26)), slot = along / n, size = Math.min(24, slot - 4, across - 4);
    for (let k = 0; k < n; k++) {
      const seed = ++this.seed;
      const mid = (alongX ? r.x0 : r.z0) + slot * (k + 0.5), cross = alongX ? (r.z0 + r.z1) / 2 : (r.x0 + r.x1) / 2;
      const l = alongX ? { x0: mid - size / 2, x1: mid + size / 2, z0: cross - size / 2, z1: cross + size / 2 } : { x0: cross - size / 2, x1: cross + size / 2, z0: mid - size / 2, z1: mid + size / 2 };
      const floors = this.floors(p, seed, [14, 20]), H = floors * 3.6;
      const sides: FacadeBox['sides'] = {};
      for (const s of ['x0', 'x1', 'z0', 'z1'] as const) sides[s] = { ground: GROUND.lobby };
      this.walls.push({ ...l, h: H, floors, style: 3, seed, pattern: PATTERN.curtainWall, wallColor: 0x9aa0a6, sides });
      this.roof(l, H, seed, { ac: [0, 0] });
      const cx = (l.x0 + l.x1) / 2, cz = (l.z0 + l.z1) / 2;
      this.group.add(box(size * 0.45, 4, size * 0.4, this.m.parapet, { x: cx, y: H + 2, z: cz }));
      this.group.add(cyl(0.12, 0.12, 6, M().dark, { x: cx + size * 0.12, y: H + 4 + 3, z: cz, seg: 6 }));
    }
  }

  /** Flat roof, parapets on the given sides, air conditioners and a water tank. */
  private roof(l: Rect, H: number, seed: number, o: { parapets?: FacadeSide[]; ac?: [number, number]; tank?: 'big' | 'small' } = {}) {
    const w = l.x1 - l.x0, d = l.z1 - l.z0, mx = (l.x0 + l.x1) / 2, mz = (l.z0 + l.z1) / 2;
    const roof = new THREE.Mesh(new THREE.PlaneGeometry(w, d).rotateX(-Math.PI / 2), this.m.roof);
    roof.position.set(mx, H, mz); roof.receiveShadow = true;
    this.group.add(roof);
    const top = H;
    for (const s of o.parapets ?? ['x0', 'x1', 'z0', 'z1'] as FacadeSide[]) {
      if (s === 'z0' || s === 'z1') this.group.add(box(w, 0.6, 0.25, this.m.parapet, { x: mx, y: top + 0.3, z: s === 'z0' ? l.z0 + 0.12 : l.z1 - 0.12 }));
      else this.group.add(box(0.25, 0.6, d, this.m.parapet, { x: s === 'x0' ? l.x0 + 0.12 : l.x1 - 0.12, y: top + 0.3, z: mz }));
    }
    const [lo, hi] = o.ac ?? [2, 6];
    const nAc = lo + Math.floor(hash2(seed, 3) * (hi - lo + 1));
    if (w > 3 && d > 3) for (let a = 0; a < nAc; a++) {
      const ax = l.x0 + 1.5 + hash2(seed, a + 10) * (w - 3), az = l.z0 + 1.5 + hash2(seed, a + 20) * (d - 3);
      // a plain box: the 5 cm rounded edge it used to have is half a pixel at the default zoom and cost 192 triangles
      this.group.add(box(1.2, 0.8, 0.9, this.m.ac, { x: ax, y: top + 0.4, z: az }));
      // the fan: 60 cm across, 8 sides are round enough (16 cost 32 triangles more on each of ~300 units)
      this.group.add(cyl(0.3, 0.3, 0.05, M().dark, { x: ax, y: top + 0.83, z: az, seg: 8 }));
    }
    if (o.tank === 'big' && hash2(seed, 4) > 0.5) this.group.add(cyl(1.0, 1.0, 1.8, this.m.tank, { x: l.x1 - 2.5, y: top + 1.6, z: l.z1 - 2.5 }), box(2.2, 0.7, 2.2, M().dark, { x: l.x1 - 2.5, y: top + 0.35, z: l.z1 - 2.5 }));
    if (o.tank === 'small' && hash2(seed, 4) > 0.4 && w > 2.5 && d > 2.5) {
      const tx = l.x0 + 1.1, tz = l.z0 + 1.1;
      this.group.add(cyl(0.55, 0.55, 1.1, hash2(seed, 12) > 0.5 ? this.m.steelTank : this.m.tank, { x: tx, y: top + 0.5 + 0.55, z: tz, seg: 10 }), box(1.1, 0.5, 1.1, M().dark, { x: tx, y: top + 0.25, z: tz }));
    }
  }

  /** A shop awning over the ground floor of the given face, sloping away from the wall. */
  private awning(l: Rect, s: FacadeSide, colour: number) {
    const aw = this.c(colour, 0.7), wdt = l.x1 - l.x0, dep = l.z1 - l.z0, cx = (l.x0 + l.x1) / 2, cz = (l.z0 + l.z1) / 2;
    if (s === 'z0' || s === 'z1') this.group.add(box(wdt * 0.8, 0.12, 1.3, aw, { x: cx, y: 3.1, z: s === 'z1' ? l.z1 + 0.6 : l.z0 - 0.6, rx: s === 'z1' ? 0.25 : -0.25 }));
    else this.group.add(box(1.3, 0.12, dep * 0.8, aw, { x: s === 'x1' ? l.x1 + 0.6 : l.x0 - 0.6, y: 3.1, z: cz, rz: s === 'x1' ? -0.25 : 0.25 }));
  }

  // ---------------------------------------------------------------- open spaces
  /** A flat layer on the pavement (grass, paving, a car park's asphalt): its top at GROUND_TOP. */
  private pad(r: Rect, m: THREE.Material, bottom = GROUND_BOTTOM, top = GROUND_TOP) {
    this.group.add(box(r.x1 - r.x0, top - bottom, r.z1 - r.z0, m, { x: (r.x0 + r.x1) / 2, y: (top + bottom) / 2, z: (r.z0 + r.z1) / 2, shadow: false }));
  }
  /** A painted line (a flat strip): only its top shows. */
  private paint(x: number, z: number, w: number, d: number, y = PAINT, m = this.m.line) {
    const g = new THREE.Mesh(new THREE.PlaneGeometry(w, d).rotateX(-Math.PI / 2), m);
    g.position.set(x, y, z); g.receiveShadow = true;
    this.group.add(g);
  }
  private tree(x: number, z: number) { this.trees.push([x, z]); }

  /**
   * A neighbourhood park: grass in four beds round a cross of paths (the pavement shows through), trees, a pavilion
   * in one bed, a slide and a climbing frame in another, benches along the paths.
   */
  private park(r: Rect) {
    const cx = (r.x0 + r.x1) / 2, cz = (r.z0 + r.z1) / 2, half = 1.25;
    const beds: Rect[] = [
      { x0: r.x0, x1: cx - half, z0: r.z0, z1: cz - half }, { x0: cx + half, x1: r.x1, z0: r.z0, z1: cz - half },
      { x0: r.x0, x1: cx - half, z0: cz + half, z1: r.z1 }, { x0: cx + half, x1: r.x1, z0: cz + half, z1: r.z1 },
    ];
    beds.forEach((b, k) => {
      this.pad(b, this.m.grass);
      const bx = (b.x0 + b.x1) / 2, bz = (b.z0 + b.z1) / 2;
      if (k === 1) this.pavilion(bx, bz);
      else if (k === 2) this.playground(bx, bz);
      else {
        // trees on a 6 m grid, at least 2 m in from the bed's edge
        const nx = Math.max(1, Math.floor((b.x1 - b.x0 - 4) / 6) + 1), nz = Math.max(1, Math.floor((b.z1 - b.z0 - 4) / 6) + 1);
        for (let i = 0; i < nx; i++) for (let j = 0; j < nz; j++) {
          const x = nx === 1 ? bx : b.x0 + 2 + ((b.x1 - b.x0 - 4) * i) / (nx - 1), z = nz === 1 ? bz : b.z0 + 2 + ((b.z1 - b.z0 - 4) * j) / (nz - 1);
          this.tree(x, z);
        }
      }
    });
    // benches beside the paths, facing them
    const longX = r.x1 - r.x0 >= r.z1 - r.z0;
    for (const s of [-1, 1]) {
      if (longX) this.bench(cx + s * (r.x1 - r.x0) / 4, cz - half - 0.6, 0);
      else this.bench(cx - half - 0.6, cz + s * (r.z1 - r.z0) / 4, Math.PI / 2);
    }
  }
  private bench(x: number, z: number, yaw: number) {
    const g = new THREE.Group(); g.position.set(x, GROUND_TOP, z); g.rotation.y = yaw;
    g.add(box(1.8, 0.08, 0.45, this.m.wood, { y: 0.45 }), box(1.8, 0.4, 0.06, this.m.wood, { y: 0.72, z: 0.22 }));
    g.add(box(0.1, 0.41, 0.4, M().dark, { x: -0.75, y: 0.205 }), box(0.1, 0.41, 0.4, M().dark, { x: 0.75, y: 0.205 }));
    this.group.add(g);
  }
  /** A pavilion: a stone floor, four red posts and a pyramid roof. */
  private pavilion(x: number, z: number) {
    const g = new THREE.Group(); g.position.set(x, 0, z);
    g.add(box(4, 0.3, 4, this.c(0xb9b4aa, 0.85), { y: 0.18 + 0.15 }));
    for (const [px, pz] of [[-1.6, -1.6], [1.6, -1.6], [-1.6, 1.6], [1.6, 1.6]]) g.add(box(0.22, 2.6, 0.22, this.c(0x9a2f25, 0.6), { x: px, y: 0.48 + 1.3, z: pz }));
    const roof = new THREE.Mesh(new THREE.ConeGeometry(3.4, 1.4, 4).rotateY(Math.PI / 4), this.c(0x3f6a4a, 0.7));
    roof.position.y = 3.08 + 0.7; roof.castShadow = true; roof.receiveShadow = true;
    g.add(roof);
    this.group.add(g);
  }
  /** A playground: a soft surface, a slide off a platform with a ladder, and a climbing frame. */
  private playground(x: number, z: number) {
    const g = new THREE.Group(); g.position.set(x, 0, z);
    g.add(box(6, 0.06, 5, this.c(0xd0693a, 0.95), { y: 0.21 + 0.03, shadow: false }));
    const red = this.c(0xd2382f, 0.5), yellow = this.c(0xf2c22b, 0.5), blue = this.c(0x2f6fb0, 0.5);
    for (const [px, pz] of [[-2.2, -1.6], [-1.0, -1.6], [-2.2, -0.4], [-1.0, -0.4]]) g.add(box(0.14, 1.6, 0.14, blue, { x: px, y: 0.24 + 0.8, z: pz }));
    g.add(box(1.5, 0.1, 1.5, yellow, { x: -1.6, y: 1.5, z: -1.0 }));
    g.add(box(2.6, 0.08, 0.7, red, { x: 0.8, y: 0.95, z: -1.0, rz: -0.48 }));
    for (const px of [-1.5, 0, 1.5]) g.add(box(0.12, 1.8, 0.12, yellow, { x: px, y: 0.24 + 0.9, z: 1.4 }), box(0.12, 1.8, 0.12, yellow, { x: px, y: 0.24 + 0.9, z: 2.1 }));
    for (const py of [0.9, 1.5]) g.add(box(3.15, 0.1, 0.1, blue, { y: 0.24 + py, z: 1.4 }), box(3.15, 0.1, 0.1, blue, { y: 0.24 + py, z: 2.1 }));
    this.group.add(g);
  }

  /** A driveway across the pavement from the street to a plot (u0..u1 along its frontage): no street tree or lamp on it. */
  private driveway(f: Frame, b: CityBlock, u0: number, u1: number, m: THREE.Material = this.m.lot) {
    const r = f.rect(u0, u1, 0, 0);
    // from the kerb of the block to the front of the plot
    const d: Rect = { ...r };
    if (f.front === 'x0') d.x0 = b.x0; else if (f.front === 'x1') d.x1 = b.x1; else if (f.front === 'z0') d.z0 = b.z0; else d.z1 = b.z1;
    if (f.front === 'x0' || f.front === 'x1') { d.x0 = Math.min(d.x0, r.x0); d.x1 = Math.max(d.x1, r.x1); } else { d.z0 = Math.min(d.z0, r.z0); d.z1 = Math.max(d.z1, r.z1); }
    this.pad(d, m);
    this.keepOut.push({ x0: d.x0 - 1.5, x1: d.x1 + 1.5, z0: d.z0 - 1.5, z1: d.z1 + 1.5 });
  }

  /** A parked car (its nose along local +x), on a surface at height y. */
  private car(x: number, z: number, yaw: number, y: number, colour: number, police = false) {
    const g = new THREE.Group(); g.position.set(x, y, z); g.rotation.y = yaw;
    const body = this.c(colour, 0.4, 0.3);
    g.add(box(4.3, 0.7, 1.75, body, { y: 0.6 }), box(2.2, 0.55, 1.6, body, { x: -0.2, y: 1.225 }));
    g.add(box(2.22, 0.38, 1.62, this.m.glass, { x: -0.2, y: 1.2 }));
    if (police) {
      g.add(box(4.32, 0.18, 1.77, this.c(0x2f5fa8, 0.5), { y: 0.62 }));
      g.add(box(0.3, 0.12, 0.6, this.c(0xd2382f, 0.4), { x: -0.2, y: 1.56, z: -0.3 }), box(0.3, 0.12, 0.6, this.c(0x2f6fd0, 0.4), { x: -0.2, y: 1.56, z: 0.3 }));
    }
    for (const [wx, wz] of [[1.35, 0.79], [1.35, -0.79], [-1.35, 0.79], [-1.35, -0.79]]) g.add(cyl(0.32, 0.32, 0.22, this.m.tyre, { x: wx, y: 0.32, z: wz, rx: Math.PI / 2, seg: 6 }));
    this.group.add(g);
  }

  /**
   * A car park: asphalt behind a hedge, two rows of 2.5 m bays either side of a 5.5 m aisle, the entrance from the
   * front street halfway along with a pay booth and barrier, cars in about two bays of three.
   */
  private parking(f: Frame, onStreet: Record<FacadeSide, boolean>, b: CityBlock) {
    const { U, V } = f, seed = ++this.seed;
    const lot = f.rect(0.3, U - 0.3, 0, V - 0.3);
    this.pad(lot, this.m.lot);
    const gate0 = U / 2 - 3, gate1 = U / 2 + 3;
    this.driveway(f, b, gate0, gate1);
    // hedges along the street sides (not across the entrance), 5 cm inside the asphalt's edge (flush, their faces
    // would be coplanar with its sides)
    const hedge = (u0: number, u1: number, v0: number, v1: number) => { const h = f.rect(u0, u1, v0, v1); this.group.add(box(h.x1 - h.x0, 0.9, h.z1 - h.z0, this.m.hedge, { x: (h.x0 + h.x1) / 2, y: GROUND_TOP - 0.01 + 0.45, z: (h.z0 + h.z1) / 2 })); };
    hedge(0.35, gate0, 0.35, 0.95); hedge(gate1, U - 0.35, 0.35, 0.95);
    if (onStreet[f.side('back')]) hedge(0.35, U - 0.35, V - 0.95, V - 0.35);
    if (onStreet[f.side('uLo')]) hedge(0.35, 0.95, 0.95, V - 0.95);
    if (onStreet[f.side('uHi')]) hedge(U - 0.95, U - 0.35, 0.95, V - 0.95);
    // pay booth beside the entrance, its barrier across the way in
    const [bx, bz] = f.at(gate1 + 1.2, 2.2);
    const booth = new THREE.Group(); booth.position.set(bx, GROUND_TOP, bz); booth.rotation.y = f.alongYaw;
    booth.add(box(1.6, 2.3, 1.6, this.c(0xeeeeea, 0.6), { y: 1.15 }), box(2.0, 0.15, 2.0, this.c(0x2f6fb0, 0.5), { y: 2.38 }));
    booth.add(box(0.3, 1.0, 0.3, this.c(0xf2c22b, 0.5), { x: -1.2, y: 0.5 }), box(4.4, 0.1, 0.1, this.c(0xd2382f, 0.5), { x: -3.5, y: 1.05 }));
    this.group.add(booth);
    // bays: rows at v 1..6 and V−6..V−1, the aisle between
    const rowsV: [number, number, number][] = [[1.0, 6.0, 1], [V - 6.0, V - 1.0, -1]];
    const bay = 2.5, n = Math.floor((U - 2) / bay), u00 = (U - n * bay) / 2;
    for (const [v0, v1, dir] of rowsV) {
      for (let k = 0; k <= n; k++) {
        const u = u00 + k * bay;
        if (v0 < 2 && u > gate0 - 1.5 && u < gate1 + 3.5) continue; // the entrance and the booth
        const r = f.rect(u - 0.075, u + 0.075, v0, v1);
        this.paint((r.x0 + r.x1) / 2, (r.z0 + r.z1) / 2, r.x1 - r.x0, r.z1 - r.z0);
        if (k < n && hash2(seed, k * 2 + (dir > 0 ? 0 : 1)) < 0.65) {
          const [cx, cz] = f.at(u + bay / 2, (v0 + v1) / 2);
          // nose towards the aisle
          const yaw = f.outYaw + (dir > 0 ? Math.PI : 0);
          this.car(cx, cz, yaw, GROUND_TOP, pick(CARS, hash2(seed, k + 100 * (dir + 2))));
        }
      }
    }
  }

  /**
   * A school: a wall round the grounds with the gate on the front street, a U-shaped classroom block (open corridors
   * facing its courtyard) with a basketball court in the courtyard, and a red running track round a green pitch.
   */
  private school(f: Frame, b: CityBlock) {
    const { U, V } = f;
    const cream = this.c(0xe8dcc0, 0.8);
    // the wall, with the gate in front of the courtyard
    const gate0 = 30, gate1 = 38;
    const wall = (u0: number, u1: number, v0: number, v1: number) => { const r = f.rect(u0, u1, v0, v1); this.group.add(box(r.x1 - r.x0, 1.6, r.z1 - r.z0, cream, { x: (r.x0 + r.x1) / 2, y: 0.16 + 0.8, z: (r.z0 + r.z1) / 2 })); };
    wall(0, gate0, 0, 0.25); wall(gate1, U, 0, 0.25); wall(0, U, V - 0.25, V); wall(0, 0.25, 0.25, V - 0.25); wall(U - 0.25, U, 0.25, V - 0.25);
    // gate pillars straddle the wall's ends (whose faces end up inside them) and stand 10 cm proud of it
    for (const u of [gate0 - 0.2, gate1 + 0.2]) { const [x, z] = f.at(u, 0.3); this.group.add(box(0.8, 2.4, 0.8, this.c(0xb5453a, 0.7), { x, y: 0.16 + 1.2, z })); }
    this.driveway(f, b, gate0, gate1, this.m.paving);
    // classroom block: the long bar at the back, two wings forward of it
    const floors = 4, H = floors * 3.6, accent = 0x3b8a55;
    const block = (u0: number, u1: number, v0: number, v1: number, corridor: ('front' | 'uLo' | 'uHi')[]) => {
      const l = f.rect(u0, u1, v0, v1), s = ++this.seed;
      const sides: FacadeBox['sides'] = {};
      for (const c of corridor) sides[f.side(c)] = { pattern: PATTERN.corridor };
      this.walls.push({ ...l, h: H, floors, style: 2, seed: s, wallColor: 0xe8dcc0, accent, sides });
      this.roof(l, H, s, { ac: [0, 2] });
    };
    block(4, 60, V - 12, V - 2, ['front']);
    block(4, 14, V - 26, V - 12, ['uHi']);
    block(50, 60, V - 26, V - 12, ['uLo']);
    // basketball court in the courtyard
    const court = f.rect(20, 44, V - 25, V - 13);
    this.pad(court, this.c(0x3d6fa5, 0.85));
    const cw = court.x1 - court.x0, cd = court.z1 - court.z0, ccx = (court.x0 + court.x1) / 2, ccz = (court.z0 + court.z1) / 2, lw = 0.15;
    this.paint(ccx, court.z0 + 0.5, cw - 1, lw); this.paint(ccx, court.z1 - 0.5, cw - 1, lw);
    this.paint(court.x0 + 0.5, ccz, lw, cd - 1); this.paint(court.x1 - 0.5, ccz, lw, cd - 1);
    if (cw >= cd) this.paint(ccx, ccz, lw, cd - 1.15); else this.paint(ccx, ccz, cw - 1.15, lw);
    // trees along the front wall, either side of the gate, and in front of the wings
    for (const u of [3, 12, 21, 46]) { const [x, z] = f.at(u, 3); this.tree(x, z); }
    // the running track: a stadium round a pitch, on grass
    const cu = U - 34, cv = V / 2, straight = 16, rIn = 12.6, rOut = 17;
    this.pad(f.rect(cu - straight - rOut - 1, U - 0.6, 0.6, V - 0.6), this.m.grass);
    const [tx, tz] = f.at(cu, cv), yaw = f.alongYaw;
    const track = new THREE.Mesh(stadiumRing(straight, rIn, rOut, 24), this.c(0xb4523a, 0.9));
    track.position.set(tx, PAINT, tz); track.rotation.y = yaw; track.receiveShadow = true;
    this.group.add(track);
    for (const r of [14.05, 15.5]) {
      const lane = new THREE.Mesh(stadiumRing(straight, r, r + 0.15, 24), this.m.line);
      lane.position.set(tx, PAINT_ON_PAINT, tz); lane.rotation.y = yaw; lane.receiveShadow = true;
      this.group.add(lane);
    }
    // the pitch's markings: its outline and halfway line
    const pitch = new THREE.Group(); pitch.position.set(tx, PAINT, tz); pitch.rotation.y = yaw;
    for (const [x, z, w, d] of [[0, -11.4, 32, lw], [0, 11.4, 32, lw], [-16, 0, lw, 22.95], [16, 0, lw, 22.95], [0, 0, lw, 22.65]] as const) {
      const m = new THREE.Mesh(new THREE.PlaneGeometry(w, d).rotateX(-Math.PI / 2), this.m.line);
      m.position.set(x, 0, z); m.receiveShadow = true; pitch.add(m);
    }
    this.group.add(pitch);
  }

  /** A police station: white with blue bands, a glazed lobby on the street, two patrol cars on the forecourt. */
  private police(p: CityPart, f: Frame, b: CityBlock) {
    const seed = ++this.seed, floors = this.floors(p, seed, [3, 3]), H = floors * 3.4;
    const apron = 8, l = f.rect(1, f.U - 1, apron, Math.min(f.V - 1, apron + 16));
    const sides: FacadeBox['sides'] = {};
    sides[f.side('front')] = { ground: GROUND.lobby };
    this.walls.push({ ...l, h: H, floors, style: 1, seed, pattern: PATTERN.civic, wallColor: 0xeeeeea, accent: 0x2f5fa8, sides });
    this.roof(l, H, seed, { ac: [2, 4] });
    this.pad(f.rect(1, f.U - 1, 0, apron), this.m.paving);
    this.driveway(f, b, f.U / 2 - 3, f.U / 2 + 3, this.m.paving);
    // the canopy over the door
    const [cx, cz] = f.at(f.U / 2, apron - 1.2), cr = f.rect(f.U / 2 - 3, f.U / 2 + 3, apron - 2.4, apron - 0.02);
    this.group.add(box(cr.x1 - cr.x0, 0.25, cr.z1 - cr.z0, this.c(0xeeeeea, 0.6), { x: cx, y: 3.3, z: cz }));
    for (const u of [f.U / 2 - 8, f.U / 2 + 6]) { const [x, z] = f.at(u, 3.5); this.car(x, z, f.outYaw, GROUND_TOP, 0xf2f2ee, true); }
  }

  /** A fire station: red garage doors on a forecourt with two fire engines facing the street, a drill tower at the back. */
  private fire(p: CityPart, f: Frame, b: CityBlock) {
    const seed = ++this.seed, floors = this.floors(p, seed, [3, 3]), H = floors * 3.6;
    // the station 22 m wide at most, the 6 m drill tower beside it at the back
    const apron = 11, bw = Math.min(f.U - 9, 22), l = f.rect(1, 1 + bw, apron, Math.min(f.V - 1, apron + 15));
    const sides: FacadeBox['sides'] = {};
    sides[f.side('front')] = { ground: GROUND.garage };
    this.walls.push({ ...l, h: H, floors, style: 1, seed, pattern: PATTERN.civic, wallColor: 0xeeeeea, accent: 0xc8322a, sides });
    this.roof(l, H, seed, { ac: [1, 3] });
    // drill tower beside it, at the back
    const ts = ++this.seed, tl = f.rect(f.U - 7, f.U - 1, apron + 6, apron + 12);
    this.walls.push({ ...tl, h: 7 * FLOOR, floors: 7, style: 1, seed: ts, pattern: PATTERN.civic, wallColor: 0xd8d2c6, accent: 0xc8322a });
    this.roof(tl, 7 * FLOOR, ts, { ac: [0, 0] });
    this.pad(f.rect(1, f.U - 1, 0, apron), this.m.paving);
    this.driveway(f, b, 2, bw, this.m.paving);
    for (const u of [1 + bw * 0.28, 1 + bw * 0.72]) { const [x, z] = f.at(u, 5.2); this.fireEngine(x, z, f.outYaw); }
  }
  private fireEngine(x: number, z: number, yaw: number) {
    const g = new THREE.Group(); g.position.set(x, GROUND_TOP, z); g.rotation.y = yaw;
    const red = this.c(0xc8322a, 0.45, 0.2), white = this.c(0xeeeeea, 0.5);
    g.add(box(2.2, 2.1, 2.4, red, { x: 2.9, y: 0.45 + 1.05 }), box(2.22, 0.7, 2.42, this.m.glass, { x: 2.9, y: 2.0 }));
    g.add(box(5.6, 2.4, 2.4, red, { x: -1.0, y: 0.45 + 1.2 }), box(5.62, 0.22, 2.42, white, { x: -1.0, y: 1.4 }));
    g.add(box(5.4, 0.25, 0.8, this.c(0xb8bcc0, 0.4, 0.6), { x: -0.8, y: 3.0 }));
    for (const wx of [2.9, -1.4, -2.9]) for (const wz of [1.08, -1.08]) g.add(cyl(0.5, 0.5, 0.3, this.m.tyre, { x: wx, y: 0.5, z: wz, rx: Math.PI / 2, seg: 8 }));
    this.group.add(g);
  }
}

/** The side of a plot that looks most towards the site among its sides on a street (the first side if none is). */
function towardsSite(r: Rect, onStreet: Record<FacadeSide, boolean>): FacadeSide {
  const cx = (r.x0 + r.x1) / 2, cz = (r.z0 + r.z1) / 2;
  const zs: FacadeSide[] = [cz < 0 ? 'z1' : 'z0', cz < 0 ? 'z0' : 'z1'], xs: FacadeSide[] = [cx < 0 ? 'x1' : 'x0', cx < 0 ? 'x0' : 'x1'];
  // beside the site's east or west side rather than its north or south one: the x sides first
  const order = Math.abs(cx) - 64 > Math.abs(cz) - 44 ? [xs[0], zs[0], zs[1], xs[1]] : [zs[0], xs[0], xs[1], zs[1]];
  return order.find((s) => onStreet[s]) ?? order[0];
}

/**
 * A flat stadium-shaped ring (a running track) in the XZ plane, centred on the origin: straights of 2 × `straight`
 * along x, semicircles at the ends, between radius rIn and rOut; `segs` segments per semicircle. Faces up.
 */
export function stadiumRing(straight: number, rIn: number, rOut: number, segs: number): THREE.BufferGeometry {
  const outline = (r: number) => {
    const out: [number, number][] = [];
    for (let k = 0; k <= segs; k++) { const a = -Math.PI / 2 + (Math.PI * k) / segs; out.push([straight + Math.cos(a) * r, Math.sin(a) * r]); }
    for (let k = 0; k <= segs; k++) { const a = Math.PI / 2 + (Math.PI * k) / segs; out.push([-straight + Math.cos(a) * r, Math.sin(a) * r]); }
    return out;
  };
  const a = outline(rIn), b = outline(rOut), pos: number[] = [];
  for (let k = 0; k < a.length; k++) {
    const k1 = (k + 1) % a.length;
    const [ax, az] = a[k], [bx, bz] = b[k], [cx, cz] = a[k1], [dx, dz] = b[k1];
    // two triangles, wound to face +y (counter-clockwise seen from above, where +z points down the screen)
    pos.push(ax, 0, az, cx, 0, cz, bx, 0, bz, bx, 0, bz, cx, 0, cz, dx, 0, dz);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.computeVertexNormals();
  return g;
}
