// Display overlays (off by default, switched from the top bar):
//  - passability grid: the 1 m ground-navigation cells for wheeled vehicles, tracked machines or people,
//    coloured by why a cell can or cannot be used, over the 4 m road tiles;
//  - site zones: each zone's footprint and how many of its places are taken; the ways in (green) and out (pink),
//    holding and clear points of the zone under the pointer or selected (or of all, when asked for);
//  - the waypoints still ahead of the selected vehicle or worker, with the locks it will take and give back.
// Display only: reads the simulation and never changes it.
import * as THREE from 'three';
import type { World } from '../sim/world.ts';
import type { Entity } from '../sim/entity.ts';
import type { Vehicle } from '../sim/vehicle.ts';
import type { Worker } from '../sim/agents/worker.ts';
import { MAP, ROAD_W, ROAD_H, LOT } from '../sim/config.ts';
import { NAV, NW, NH, type NavClass } from '../sim/nav.ts';
import { ZONES, zoneById, tileOf } from '../sim/layout.ts';
import { lockLabel as lockName } from '../sim/locks.ts';
import { display, t } from '../i18n/index.ts';
import { VIEW } from './kit.ts';

// ------------------------------------------------------------------ passability cells
export type GridMode = 0 | 1 | 2 | 3;
export const GRID_MODES: { label: string; cls: NavClass }[] = [
  { label: '關', cls: 1 }, { label: '輪式車輛', cls: 1 }, { label: '履帶機具', cls: 2 }, { label: '人員', cls: 0 },
];
export type CellKind = 'none' | 'free' | 'road' | 'city' | 'gate' | 'planned' | 'margin' | 'ground' | 'blocked';
/** Tint of each cell kind (sRGB; alpha 0–255 = strength) and its legend text. The ground is multiplied by the
 *  tint, so its shading and detail stay visible (a plain alpha blend of green over the orange soil came out olive). */
export const CELL: Record<CellKind, { rgba: [number, number, number, number]; label: string }> = {
  none: { rgba: [255, 255, 255, 0], label: '' },
  free: { rgba: [120, 235, 140, 190], label: '可通行空地' },
  road: { rgba: [90, 140, 255, 235], label: '工地道路格（4 m）' },
  city: { rgba: [150, 170, 230, 180], label: '城市道路格' },
  gate: { rgba: [200, 120, 255, 255], label: '大門' },
  planned: { rgba: [80, 235, 245, 230], label: '規劃中道路' },
  margin: { rgba: [255, 230, 40, 255], label: '車身邊界（距障礙 1 m 內）' },
  ground: { rgba: [255, 140, 40, 255], label: '地面起伏過大（坑壁、土堆）' },
  blocked: { rgba: [255, 60, 60, 255], label: '障礙物（圍籬、設施、堆置區、站位）' },
};
/** Cell kinds that can show up in a grid mode, in legend order. */
export function legendFor(mode: GridMode): CellKind[] {
  if (mode === 0) return [];
  if (mode === 3) return ['free', 'road', 'gate', 'ground', 'blocked'];
  return ['road', 'city', 'gate', 'planned', 'free', 'margin', 'ground', 'blocked'];
}

/**
 * What the overlay shows for the 1 m cell around (x, z). Vehicles drive the road tiles whatever the 1 m margin
 * says, so a road tile shows as road unless something actually stands on it (a blocker) or the ground under it
 * is gone (a cut face); off the roads the cell shows why the ground navigation can or cannot use it.
 */
export function cellKind(w: World, mode: GridMode, x: number, z: number): CellKind {
  if (mode === 0) return 'none';
  const cls = GRID_MODES[mode].cls;
  const [ti, tj] = tileOf(x, z);
  const rk = w.roads.at(ti, tj);
  const planned = !rk && ti >= 0 && tj >= 0 && ti < ROAD_W && tj < ROAD_H && w.roads.plan[tj * ROAD_W + ti] > 0;
  const road: CellKind = rk === 1 ? 'city' : rk === 2 ? 'road' : rk === 3 ? 'gate' : planned ? 'planned' : 'none';
  const cx = Math.floor(x - NAV.x0), cz = Math.floor(z - NAV.z0);
  if (cx < 0 || cz < 0 || cx >= NW || cz >= NH) return mode === 3 || road === 'planned' ? 'none' : road;
  const why = w.nav.why(w.nav.ci(cx, cz), cls);
  if (why === 1) return 'blocked';
  if (why === 2) return 'ground';
  if (road !== 'none' && road !== 'city' && !(mode === 3 && road === 'planned')) return road;
  return why === 3 ? 'margin' : 'free';
}

const MW = MAP.x1 - MAP.x0, MH = MAP.z1 - MAP.z0;
/** RGBA texels, one per 1 m cell over the whole map (row = z), for a grid mode; `seen` collects the cell
 *  kinds that occur (the legend lists only those). */
export function fillCells(w: World, mode: GridMode, out = new Uint8Array(MW * MH * 4), seen?: Set<CellKind>): Uint8Array {
  for (let gz = 0; gz < MH; gz++) for (let gx = 0; gx < MW; gx++) {
    const kind = cellKind(w, mode, MAP.x0 + gx + 0.5, MAP.z0 + gz + 0.5);
    seen?.add(kind);
    const c = CELL[kind].rgba, o = (gz * MW + gx) * 4;
    out[o] = c[0]; out[o + 1] = c[1]; out[o + 2] = c[2]; out[o + 3] = c[3];
  }
  return out;
}

// ------------------------------------------------------------------ waypoints of the selected entity
export type LegKind = 'city' | 'road' | 'free' | 'rev' | 'walk' | 'floor' | 'climb';
export const LEG: Record<LegKind, { color: number; label: string }> = {
  city: { color: 0xe2e8f0, label: '城市道路' },
  road: { color: 0x38d6ff, label: '工地道路' },
  free: { color: 0x4ade80, label: '離開道路（進出區域、場內自由行駛）' },
  rev: { color: 0xfb923c, label: '倒車' },
  walk: { color: 0x38d6ff, label: '地面步行' },
  floor: { color: 0xa78bfa, label: '樓層內移動' },
  climb: { color: 0xf472b6, label: '樓梯 / 施工電梯' },
};
export interface PathLeg { kind: LegKind; pts: number[] }   // x, y, z triples
export type MarkKind = 'acq' | 'rel' | 'gate' | 'level' | 'end';
export interface PathMark { kind: MarkKind; x: number; y: number; z: number; text: string }
export interface PathView { legs: PathLeg[]; marks: PathMark[] }
export const MARK_COLOR: Record<MarkKind, number> = { acq: 0xf87171, rel: 0x2dd4bf, gate: 0xfacc15, level: 0xf472b6, end: 0xffffff };

const PATH_LIFT = 0.3;
/** Point at arc length `s` along a flat [x0, z0, x1, z1, …] polyline (clamped to its ends). */
function alongChunk(P: number[], s: number): [number, number] {
  const n = P.length / 2;
  for (let k = 0; k < n - 1; k++) {
    const dx = P[k * 2 + 2] - P[k * 2], dz = P[k * 2 + 3] - P[k * 2 + 1], l = Math.hypot(dx, dz);
    if (s <= l || k === n - 2) { const t = l > 1e-6 ? Math.max(0, Math.min(1, s / l)) : 0; return [P[k * 2] + dx * t, P[k * 2 + 1] + dz * t]; }
    s -= l;
  }
  return [P[0], P[1]];
}
/** Readable name of a lock key in this world (entity names filled in). */
export const lockLabel = (w: World, key: string) => lockName(key, (id) => w.ent(id)?.name, t, display);

/** Footprint drawn for a parking / station bay (half length, half width), also used to pick it. */
export const BAY_HALF = { l: 4.5, w: 1.3 };
/** The zone under ground point (x, z): a bay's footprint first (bays are small and lie inside or beside
 *  larger areas), else an area zone's free-navigation rectangle. */
export function zoneAt(x: number, z: number): string | null {
  for (const q of ZONES) {
    if (q.inner) continue;
    const p = q.pose, fx = Math.sin(p.yaw), fz = Math.cos(p.yaw), dx = x - p.x, dz = z - p.z;
    if (Math.abs(dx * fx + dz * fz) <= BAY_HALF.l && Math.abs(dx * fz - dz * fx) <= BAY_HALF.w + 0.4) return q.id;
  }
  for (const q of ZONES) { const r = q.inner; if (r && x >= r.x0 && x <= r.x1 && z >= r.z0 && z <= r.z1) return q.id; }
  return null;
}

/** Where the selected vehicle or worker is still going: its legs from where it stands now, and the lock
 *  events (vehicles) or level changes (workers) along them. Null when the entity has no route of its own. */
export function pathOf(w: World, e: Entity): PathView | null {
  const out: PathView = { legs: [], marks: [] };
  if (e.kind === 'worker') {
    const k = e as Worker;
    let x = k.x, z = k.z, inB = k.mode === 'b' ? k.bId : '', lv = k.level;
    const y = () => (inB ? w.bmap[inB].levelY(lv) + 0.25 : w.groundY(x, z) + PATH_LIFT);
    for (let s = 0; s < k.steps.length; s++) {
      const st = k.steps[s];
      if (st.k === 'g') {
        const pts = [x, y(), z];
        for (let q = s === 0 ? k.pi : 0; q < st.pts.length / 2; q++) { x = st.pts[q * 2]; z = st.pts[q * 2 + 1]; pts.push(x, y(), z); }
        out.legs.push({ kind: 'walk', pts });
      } else if (st.k === 'b') {
        const pts = [x, y(), z]; x = st.x; z = st.z; pts.push(x, y(), z);
        out.legs.push({ kind: inB ? 'floor' : 'walk', pts });
      } else if (st.k === 'v') {
        const b = w.bmap[st.b], y0 = y();
        lv = st.to;
        out.legs.push({ kind: 'climb', pts: [x, y0, z, x, y(), z] });
        out.marks.push({ kind: 'level', x, y: y(), z, text: `${t(b.def.access.kind === 'hoist' ? '電梯' : '樓梯')} → ${display(w.construction.levelName(b, lv))}` });
      } else if (st.k === 'enter') { inB = st.b; lv = w.bmap[st.b].base; }
      else if (st.k === 'exit') { inB = ''; lv = 0; }
    }
    if (out.legs.length) { const l = out.legs[out.legs.length - 1].pts; out.marks.push({ kind: 'end', x: l[l.length - 3], y: l[l.length - 2], z: l[l.length - 1], text: '' }); }
    return out;
  }
  const v = e as Vehicle;
  if (!Array.isArray(v.route)) return null;
  if (v.arrived) return out;
  const gy = (x: number, z: number) => w.groundY(x, z) + PATH_LIFT;
  for (let c = v.ci; c < v.route.length; c++) {
    const ch = v.route[c], P = ch.p, n = P.length / 2;
    const kind: LegKind = ch.rev ? 'rev' : ch.vmax >= 10 ? 'city' : ch.vmax >= 6 ? 'road' : 'free';
    const pts: number[] = [];
    if (c === v.ci) { pts.push(v.x, gy(v.x, v.z), v.z); for (let k = v.si + 1; k < n; k++) pts.push(P[k * 2], gy(P[k * 2], P[k * 2 + 1]), P[k * 2 + 1]); }
    else for (let k = 0; k < n; k++) pts.push(P[k * 2], gy(P[k * 2], P[k * 2 + 1]), P[k * 2 + 1]);
    if (pts.length >= 6) out.legs.push({ kind, pts });
    // lock events still to come, at their arc length along the chunk
    for (const ev of ch.ev) {
      if (ev.done) continue;
      const [x, z] = alongChunk(P, ev.s);
      if (ev.acq) out.marks.push({ kind: ev.hold ? 'gate' : 'acq', x, y: gy(x, z), z, text: ev.hold ? t('{0} 停 {1} s', lockLabel(w, ev.acq), ev.hold) : t('取 {0}', lockLabel(w, ev.acq)) });
      if (ev.rel) out.marks.push({ kind: 'rel', x, y: gy(x, z), z, text: t('還 {0}', lockLabel(w, ev.rel)) });
    }
  }
  if (out.legs.length) {
    const l = out.legs[out.legs.length - 1].pts;
    out.marks.push({ kind: 'end', x: l[l.length - 3], y: l[l.length - 2], z: l[l.length - 1], text: v.destZone ? display(zoneById.get(v.destZone)?.label ?? v.destZone) : '' });
  }
  return out;
}

// ------------------------------------------------------------------ drawing helpers
const lin = (hex: number) => new THREE.Color(hex);
/** Flat ribbons, dots and arrows built into one growing vertex buffer (RGBA vertex colours), redrawn in place. */
class Strokes {
  mesh: THREE.Mesh;
  private geo = new THREE.BufferGeometry();
  private pos = new Float32Array(0); private col = new Float32Array(0);
  private n = 0;
  constructor(order: number, depthTest: boolean) {
    const m = new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, depthTest, depthWrite: false, side: THREE.DoubleSide, toneMapped: false });
    this.mesh = new THREE.Mesh(this.geo, m);
    this.mesh.renderOrder = order; this.mesh.frustumCulled = false;
  }
  begin() { this.n = 0; }
  private vert(x: number, y: number, z: number, c: THREE.Color, a: number) {
    if (this.n * 3 + 3 > this.pos.length) {
      const cap = Math.max(1024, this.pos.length / 3 * 2);
      const p = new Float32Array(cap * 3), q = new Float32Array(cap * 4);
      p.set(this.pos); q.set(this.col); this.pos = p; this.col = q;
      this.geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3));
      this.geo.setAttribute('color', new THREE.BufferAttribute(this.col, 4));
    }
    const i = this.n * 3, j = this.n * 4;
    this.pos[i] = x; this.pos[i + 1] = y; this.pos[i + 2] = z;
    this.col[j] = c.r; this.col[j + 1] = c.g; this.col[j + 2] = c.b; this.col[j + 3] = a;
    this.n++;
  }
  tri(ax: number, ay: number, az: number, bx: number, by: number, bz: number, cx: number, cy: number, cz: number, c: THREE.Color, a: number) {
    this.vert(ax, ay, az, c, a); this.vert(bx, by, bz, c, a); this.vert(cx, cy, cz, c, a);
  }
  /** Segment of width w: flat for ground runs, two crossed upright strips for climbs. */
  seg(ax: number, ay: number, az: number, bx: number, by: number, bz: number, w: number, c: THREE.Color, a: number) {
    const dx = bx - ax, dz = bz - az, l = Math.hypot(dx, dz);
    if (l < 1e-4) {
      for (const [ox, oz] of [[w / 2, 0], [0, w / 2]]) {
        this.tri(ax - ox, ay, az - oz, ax + ox, ay, az + oz, bx + ox, by, bz + oz, c, a);
        this.tri(ax - ox, ay, az - oz, bx + ox, by, bz + oz, bx - ox, by, bz - oz, c, a);
      }
      return;
    }
    const px = (-dz / l) * w / 2, pz = (dx / l) * w / 2;
    this.tri(ax - px, ay, az - pz, ax + px, ay, az + pz, bx + px, by, bz + pz, c, a);
    this.tri(ax - px, ay, az - pz, bx + px, by, bz + pz, bx - px, by, bz - pz, c, a);
  }
  dot(x: number, y: number, z: number, r: number, c: THREE.Color, a: number, sides = 10) {
    for (let k = 0; k < sides; k++) {
      const t0 = (k / sides) * Math.PI * 2, t1 = ((k + 1) / sides) * Math.PI * 2;
      this.tri(x, y, z, x + Math.cos(t0) * r, y, z + Math.sin(t0) * r, x + Math.cos(t1) * r, y, z + Math.sin(t1) * r, c, a);
    }
  }
  arrow(x: number, y: number, z: number, dx: number, dz: number, s: number, c: THREE.Color, a: number) {
    const l = Math.hypot(dx, dz); if (l < 1e-6) return;
    const fx = dx / l, fz = dz / l;
    this.tri(x + fx * s, y, z + fz * s, x - fx * s * 0.6 - fz * s * 0.75, y, z - fz * s * 0.6 + fx * s * 0.75, x - fx * s * 0.6 + fz * s * 0.75, y, z - fz * s * 0.6 - fx * s * 0.75, c, a);
  }
  /** Polyline with a dark casing under it (readable on any ground), arrows every `every` metres. */
  line(pts: number[], w: number, c: THREE.Color, a: number, every = 0, casing = true) {
    const dark = DARK;
    for (const [ww, cc, aa] of (casing ? [[w * 1.9, dark, 0.55], [w, c, a]] : [[w, c, a]]) as [number, THREE.Color, number][]) {
      for (let k = 0; k + 5 < pts.length; k += 3) this.seg(pts[k], pts[k + 1], pts[k + 2], pts[k + 3], pts[k + 4], pts[k + 5], ww, cc, aa);
    }
    if (!every) return;
    let acc = every * 0.5;
    for (let k = 0; k + 5 < pts.length; k += 3) {
      const dx = pts[k + 3] - pts[k], dz = pts[k + 5] - pts[k + 2], l = Math.hypot(dx, dz);
      while (acc < l) { const t = acc / l; this.arrow(pts[k] + dx * t, pts[k + 1], pts[k + 2] + dz * t, dx, dz, w * 1.8, c, Math.min(1, a + 0.2)); acc += every; }
      acc -= l;
    }
  }
  rect(x: number, y: number, z: number, yaw: number, hl: number, hw: number, w: number, c: THREE.Color, a: number, fill = 0) {
    const fx = Math.sin(yaw), fz = Math.cos(yaw), p: number[] = [];
    for (const [s, t] of [[1, 1], [1, -1], [-1, -1], [-1, 1], [1, 1]]) p.push(x + fx * hl * s + fz * hw * t, y, z + fz * hl * s - fx * hw * t);
    if (fill > 0) { this.tri(p[0], y, p[2], p[3], y, p[5], p[6], y, p[8], c, fill); this.tri(p[0], y, p[2], p[6], y, p[8], p[9], y, p[11], c, fill); }
    for (let k = 0; k + 5 < p.length; k += 3) this.seg(p[k], y, p[k + 2], p[k + 3], y, p[k + 5], w, c, a);
  }
  end() {
    this.geo.setDrawRange(0, this.n);
    const p = this.geo.getAttribute('position') as THREE.BufferAttribute | undefined, q = this.geo.getAttribute('color') as THREE.BufferAttribute | undefined;
    if (p) { p.needsUpdate = true; p.clearUpdateRanges(); p.addUpdateRange(0, this.n * 3); }
    if (q) { q.needsUpdate = true; q.clearUpdateRanges(); q.addUpdateRange(0, this.n * 4); }
    this.mesh.visible = this.n > 0;
  }
  dispose() { this.geo.dispose(); (this.mesh.material as THREE.Material).dispose(); }
}
const DARK = lin(0x0b1220);

/** Text tags (canvas sprites) kept at a fixed size on screen. Inert without a DOM (Node tests). */
class Tags {
  group = new THREE.Group();
  private pool: { sprite: THREE.Sprite; text: string; color: string; tex: THREE.CanvasTexture; cv: HTMLCanvasElement; w: number; h: number }[] = [];
  private used = 0;
  begin() { this.used = 0; }
  add(x: number, y: number, z: number, text: string, color: string, mPerCss: number) {
    if (typeof document === 'undefined' || !text) return;
    let t = this.pool[this.used];
    if (!t) {
      const cv = document.createElement('canvas'), tex = new THREE.CanvasTexture(cv);
      tex.colorSpace = THREE.SRGBColorSpace; tex.minFilter = THREE.LinearFilter; tex.generateMipmaps = false;
      const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false, depthWrite: false, transparent: true, toneMapped: false }));
      sprite.renderOrder = 1002; sprite.center.set(0.5, -0.35);
      t = { sprite, text: '', color: '', tex, cv, w: 1, h: 1 };
      this.pool.push(t); this.group.add(sprite);
    }
    this.used++;
    if (t.text !== text || t.color !== color) {
      // the UI's web font (system fonts here may lack glyphs such as 泵); until it has loaded, draw with a
      // fallback and leave the tag marked stale so it is drawn again
      const S = 2, lines = text.split('\n'), font = `600 ${12 * S}px "Noto Sans TC", system-ui, sans-serif`;
      const fontReady = !document.fonts || document.fonts.check(font, text);
      let ctx = t.cv.getContext('2d')!; ctx.font = font;
      const tw = Math.ceil(Math.max(...lines.map((l) => ctx.measureText(l).width))) + 12 * S, th = lines.length * 15 * S + 6 * S;
      if (t.cv.width !== tw || t.cv.height !== th) { t.cv.width = tw; t.cv.height = th; t.tex.dispose(); }
      ctx = t.cv.getContext('2d')!; ctx.font = font;
      ctx.clearRect(0, 0, tw, th);
      ctx.fillStyle = 'rgba(11,18,32,0.82)'; ctx.beginPath(); ctx.roundRect(0, 0, tw, th, 5 * S); ctx.fill();
      ctx.fillStyle = color; ctx.fillRect(0, 0, 3 * S, th);
      ctx.fillStyle = '#f1f5f9'; ctx.textBaseline = 'top';
      lines.forEach((l, i) => ctx.fillText(l, 7 * S, 3 * S + i * 15 * S + 1 * S));
      t.tex.needsUpdate = true; t.text = fontReady ? text : ''; t.color = color; t.w = tw / S; t.h = th / S;
    }
    t.sprite.position.set(x, y, z);
    t.sprite.scale.set(t.w * mPerCss, t.h * mPerCss, 1);
    t.sprite.visible = true;
  }
  end() { for (let k = this.used; k < this.pool.length; k++) this.pool[k].sprite.visible = false; }
  /** Keep the tags drawn last at their on-screen size after a zoom. */
  rescale(mPerCss: number) { for (let k = 0; k < this.used; k++) { const t = this.pool[k]; t.sprite.scale.set(t.w * mPerCss, t.h * mPerCss, 1); } }
  dispose() { for (const t of this.pool) { t.tex.dispose(); t.sprite.material.dispose(); } }
}
const css = (hex: number) => `#${hex.toString(16).padStart(6, '0')}`;

// ------------------------------------------------------------------ the overlay
const LIFT = 0.12;
const LEG_C = Object.fromEntries(Object.entries(LEG).map(([k, v]) => [k, lin(v.color)])) as Record<LegKind, THREE.Color>;
const MARK_C = Object.fromEntries(Object.entries(MARK_COLOR).map(([k, v]) => [k, lin(v)])) as Record<MarkKind, THREE.Color>;
/** Zone names are drawn only below this many metres per CSS pixel (about a 45 m half-height view at 900 px). */
export const ZONE_TAG_M_PER_PX = 0.1;
const SEL = lin(0x38d6ff);
const ENTRY = lin(0x34d399), EXIT = lin(0xf472b6), HOLD = lin(0xfacc15), WHITE = lin(0xffffff), TAKEN = lin(0xf87171);

export class NavOverlay {
  group = new THREE.Group();
  grid: GridMode = 0;
  zones = false;
  path = false;
  /** Draw internal lock acquire/release markers on the selected route (debug mode). */
  showLocks = false;
  /** Cell kinds present in the grid as last drawn (for the legend). */
  present = new Set<CellKind>();
  /** Zone to highlight (selected in the UI), '' none. */
  selZone = '';
  /** Zone under the pointer, '' none: its ways in and out are drawn. */
  hoverZone = '';
  /** Draw every zone's ways in and out, not just the hovered or selected zone's (all 22 at once are a tangle). */
  allRoutes = false;
  /** Whether zone names are drawn (only when zoomed in far enough to read them). */
  zoneTagsShown = false;
  private data = new Uint8Array(MW * MH * 4);
  private tex = new THREE.DataTexture(this.data, MW, MH, THREE.RGBAFormat, THREE.UnsignedByteType);
  private gridGeo = new THREE.BufferGeometry();
  private gridMesh: THREE.Mesh;
  private gridKey = ''; private gridT = 99; private hVer = -1; private hT = 99;
  private zoneLines = new Strokes(1000, false);
  private zoneTags = new Tags();
  private zoneT = 99; private zoneScale = 0; private drawnSel = '';
  private pathLines = new Strokes(1001, false);
  private pathTags = new Tags();

  constructor() {
    this.tex.magFilter = THREE.NearestFilter; this.tex.minFilter = THREE.NearestFilter; this.tex.generateMipmaps = false;
    this.tex.colorSpace = THREE.SRGBColorSpace;
    // one vertex per metre over the whole map, split like the terrain mesh so the overlay follows its slopes
    const pos = new Float32Array((MW + 1) * (MH + 1) * 3), uv = new Float32Array((MW + 1) * (MH + 1) * 2);
    for (let gz = 0; gz <= MH; gz++) for (let gx = 0; gx <= MW; gx++) {
      const i = gz * (MW + 1) + gx;
      pos[i * 3] = MAP.x0 + gx; pos[i * 3 + 1] = LIFT; pos[i * 3 + 2] = MAP.z0 + gz;
      uv[i * 2] = gx / MW; uv[i * 2 + 1] = gz / MH;
    }
    const idx: number[] = [];
    for (let gz = 0; gz < MH; gz++) for (let gx = 0; gx < MW; gx++) {
      const a = gz * (MW + 1) + gx, b = a + 1, c = a + MW + 1, d = c + 1;
      if ((gx + gz) & 1) idx.push(a, c, b, b, c, d); else idx.push(a, c, d, a, d, b);
    }
    this.gridGeo.setIndex(idx);
    this.gridGeo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    this.gridGeo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    // multiply blending: what is under the overlay times the cell tint (white = unchanged)
    const m = new THREE.MeshBasicMaterial({
      map: this.tex, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2, toneMapped: false,
      blending: THREE.CustomBlending, blendEquation: THREE.AddEquation, blendSrc: THREE.DstColorFactor, blendDst: THREE.ZeroFactor,
      blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor,
    });
    // cell borders (1 m, faded out when cells get small on screen) and road-tile borders (4 m)
    m.onBeforeCompile = (sh) => {
      sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec2 vGp;')
        .replace('#include <project_vertex>', '#include <project_vertex>\nvGp = (modelMatrix * vec4(transformed, 1.0)).xz;');
      sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec2 vGp;')
        .replace('#include <map_fragment>', `#include <map_fragment>
        {
          float on = step(0.004, diffuseColor.a);
          vec2 fw = max(fwidth(vGp), vec2(1e-4));
          vec2 d1 = abs(fract(vGp - 0.5) - 0.5) / fw;
          float l1 = (1.0 - min(min(d1.x, d1.y), 1.0)) * (1.0 - smoothstep(0.1, 0.22, max(fw.x, fw.y)));
          vec2 d4 = abs(fract(vGp / 4.0 - 0.5) - 0.5) / (fw / 4.0);
          float l4 = 1.0 - min(min(d4.x, d4.y) / 1.6, 1.0);
          float a = max(l1 * 0.3, l4 * 0.6) * on;
          diffuseColor.rgb = mix(mix(vec3(1.0), diffuseColor.rgb, diffuseColor.a), vec3(0.05, 0.08, 0.16), a);
          diffuseColor.a = 1.0;
        }`).replace('#include <opaque_fragment>', '#include <opaque_fragment>\ngl_FragColor = vec4(gl_FragColor.rgb, 1.0);');
    };
    m.customProgramCacheKey = () => 'nav-overlay-v2';
    this.gridMesh = new THREE.Mesh(this.gridGeo, m);
    this.gridMesh.renderOrder = 5; this.gridMesh.frustumCulled = false; this.gridMesh.visible = false;
    this.group.add(this.gridMesh, this.zoneLines.mesh, this.zoneTags.group, this.pathLines.mesh, this.pathTags.group);
    this.group.name = 'navOverlay';
  }

  /** `selId`: selected entity (0 none); `pixelRatio` turns VIEW's metres per device pixel into per CSS pixel. */
  update(w: World, selId: number, dt: number, pixelRatio = 1) {
    const mPerCss = VIEW.mPerPx * pixelRatio;
    // grid
    this.gridMesh.visible = this.grid !== 0;
    if (this.grid) {
      this.gridT += dt; this.hT += dt;
      const key = `${this.grid}:${w.nav.version}:${w.roads.version}`;
      const modeChanged = !this.gridKey.startsWith(`${this.grid}:`);
      if (modeChanged || (key !== this.gridKey && this.gridT > 0.25) || this.gridT > 2) { this.present.clear(); fillCells(w, this.grid, this.data, this.present); this.tex.needsUpdate = true; this.gridKey = key; this.gridT = 0; }
      if (this.hVer !== w.terrain.version && this.hT > 0.5) { this.heights(w); this.hVer = w.terrain.version; this.hT = 0; }
    }
    // zones
    this.zoneT += dt;
    if (!this.zones) { this.zoneLines.begin(); this.zoneLines.end(); this.zoneTags.begin(); this.zoneTags.end(); }
    else if (this.zoneT > 0.5 || Math.abs(mPerCss / this.zoneScale - 1) > 0.12 || this.drawnSel !== this.routeKey()) { this.drawZones(w, mPerCss); this.zoneT = 0; this.zoneScale = mPerCss; this.drawnSel = this.routeKey(); }
    else this.zoneTags.rescale(mPerCss);
    // waypoints of the selected vehicle / worker
    this.pathLines.begin(); this.pathTags.begin();
    const e = this.path && selId ? w.ent(selId) : undefined;
    const pv = e && e.active && !e.removed ? pathOf(w, e) : null;
    if (pv) this.drawPath(pv, mPerCss);
    this.pathLines.end(); this.pathTags.end();
  }

  private heights(w: World) {
    const p = this.gridGeo.getAttribute('position') as THREE.BufferAttribute, a = p.array as Float32Array;
    const gx0 = LOT.x0 - MAP.x0, gz0 = LOT.z0 - MAP.z0;
    for (let gz = gz0; gz <= gz0 + (LOT.z1 - LOT.z0); gz++) for (let gx = gx0; gx <= gx0 + (LOT.x1 - LOT.x0); gx++) {
      const i = gz * (MW + 1) + gx;
      a[i * 3 + 1] = w.groundY(MAP.x0 + gx, MAP.z0 + gz) + LIFT;
    }
    p.needsUpdate = true;
  }

  private routeKey() { return `${this.selZone}|${this.hoverZone}|${this.allRoutes}`; }

  private drawZones(w: World, mPerCss: number) {
    const L = this.zoneLines, T = this.zoneTags, lw = Math.max(0.16, 3 * mPerCss), y = (x: number, z: number) => w.groundY(x, z) + 0.22;
    this.zoneTagsShown = mPerCss <= ZONE_TAG_M_PER_PX;
    L.begin(); T.begin();
    const poly = (pts: { x: number; z: number }[]) => { const o: number[] = []; for (const p of pts) o.push(p.x, y(p.x, p.z), p.z); return o; };
    for (const z of ZONES) {
      const held = w.locks.m['z:' + z.id]?.holders.length ?? 0;
      const lane = z.lane ? w.locks.m[z.lane]?.holders.length ?? 0 : 0;
      // ways in and out: the hovered or selected zone's only, unless all are asked for
      const routes = this.allRoutes || z.id === this.selZone || z.id === this.hoverZone;
      if (routes) for (const ex of z.exits) {
        L.line(poly(ex.pts), lw, EXIT, 0.85, Math.max(3, 40 * mPerCss));
        const c = ex.pts[ex.clear ?? ex.pts.length - 1]; L.dot(c.x, y(c.x, c.z), c.z, lw * 1.2, WHITE, 0.9, 8);
      }
      if (routes) for (const en of z.entries) {
        L.line(poly(en.pts), lw, ENTRY, 0.85, Math.max(3, 40 * mPerCss));
        if (en.hold !== undefined) { const h = en.pts[en.hold]; L.dot(h.x, y(h.x, h.z), h.z, lw * 2.2, DARK, 0.6); L.dot(h.x, y(h.x, h.z), h.z, lw * 1.6, HOLD, 0.95); }
      }
      const p = z.pose, py = y(p.x, p.z);
      if (z.inner) {
        const r = z.inner;
        L.line([r.x0, py, r.z0, r.x1, py, r.z0, r.x1, py, r.z1, r.x0, py, r.z1, r.x0, py, r.z0], lw * 0.6, held ? TAKEN : WHITE, 0.55, 0, false);
      } else L.rect(p.x, py, p.z, p.yaw, BAY_HALF.l, BAY_HALF.w, lw * 0.8, held ? TAKEN : WHITE, 0.8, held ? 0.28 : 0.08);
      if (z.id === this.selZone) {
        if (z.inner) { const r = z.inner; L.line([r.x0, py, r.z0, r.x1, py, r.z0, r.x1, py, r.z1, r.x0, py, r.z1, r.x0, py, r.z0], lw * 1.6, SEL, 0.95, 0, false); }
        else L.rect(p.x, py, p.z, p.yaw, BAY_HALF.l + 0.3, BAY_HALF.w + 0.3, lw * 1.6, SEL, 0.95);
      }
      // names only when they can be read (zoomed out, 22 tags pile up on each other); the outline colour
      // still tells taken from free
      if (this.zoneTagsShown || z.id === this.selZone) T.add(p.x, py, p.z, `${display(z.label)} ${held}/${z.cap}${lane ? ` ${t('· 通道使用中')}` : ''}`, held >= z.cap ? '#f87171' : held ? '#facc15' : '#34d399', mPerCss);
    }
    L.end(); T.end();
  }

  private drawPath(pv: PathView, mPerCss: number) {
    const L = this.pathLines, T = this.pathTags, lw = Math.max(0.2, 4 * mPerCss);
    for (const leg of pv.legs) L.line(leg.pts, lw, LEG_C[leg.kind], 0.95, leg.kind === 'climb' ? 0 : Math.max(3, 44 * mPerCss));
    // waypoints: a dot on every point the vehicle steers for (the first one is where it is now)
    for (const leg of pv.legs) for (let k = 3; k < leg.pts.length; k += 3) {
      L.dot(leg.pts[k], leg.pts[k + 1], leg.pts[k + 2], lw * 1.25, DARK, 0.7, 8);
      L.dot(leg.pts[k], leg.pts[k + 1], leg.pts[k + 2], lw * 0.8, WHITE, 0.95, 8);
    }
    // tags: merge the events that fall on the same spot
    const spots: { x: number; y: number; z: number; lines: string[]; kind: MarkKind }[] = [];
    for (const m of pv.marks) {
      if (!this.showLocks && (m.kind === 'acq' || m.kind === 'rel')) continue;
      L.dot(m.x, m.y, m.z, lw * 2.1, DARK, 0.7, 12); L.dot(m.x, m.y, m.z, lw * 1.5, MARK_C[m.kind], 1, 12);
      const s = spots.find((q) => Math.hypot(q.x - m.x, q.z - m.z) < 12 * mPerCss);
      if (s) { if (m.text) s.lines.push(m.text); } else spots.push({ x: m.x, y: m.y, z: m.z, lines: m.text ? [m.text] : [], kind: m.kind });
    }
    for (const s of spots) T.add(s.x, s.y, s.z, s.lines.join('\n'), css(MARK_COLOR[s.kind]), mPerCss);
  }

  dispose() {
    this.gridGeo.dispose(); (this.gridMesh.material as THREE.Material).dispose(); this.tex.dispose();
    this.zoneLines.dispose(); this.pathLines.dispose(); this.zoneTags.dispose(); this.pathTags.dispose();
  }
}
