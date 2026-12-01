// Building component rendering driven entirely by element state.
import { hoistWallSpans } from '../sim/hoistGeometry.ts';
import * as THREE from 'three';
import type { World } from '../sim/world.ts';
import { F, type Building, type Elem } from '../sim/building.ts';
import { bRect } from '../sim/layout.ts';
import { mat, PAL, TEX, merge, M, box } from './kit.ts';
import { hash2 } from '../core/rng.ts';
import { rebarLayout, forEachRebarBox, HOOP_REL, STIRRUP, type RebarKind } from '../sim/rebar.ts';

const B3 = (w: number, h: number, d: number, x = 0, y = 0, z = 0) => new THREE.BoxGeometry(w, h, d).translate(x, y, z);

// ---------------------------------------------------------------- unit geometries
/**
 * A column hoop: a square ring in plan, outer size 1 x 1, height 1 (instances scale it to the cage size and the bar
 * thickness). The side bars are a little thinner and stop short of the end bars: no two faces of the ring are coplanar
 * and overlapping.
 */
function hoopGeo() {
  const r = HOOP_REL;
  const g: THREE.BufferGeometry[] = [];
  for (const s of [-1, 1]) g.push(B3(1, 1, r, 0, 0, s * (0.5 - r / 2)), B3(r * 0.8, 1, 1 - 2 * r - 0.004, s * (0.5 - r / 2), 0, 0));
  return merge(g);
}
/** A beam stirrup: a ring across a beam along z, outer 1 x 1 in x / y, depth 1 along the beam (same construction). */
function stirrupGeo() {
  const rw = STIRRUP.relW, rh = STIRRUP.relH;
  const g: THREE.BufferGeometry[] = [];
  for (const s of [-1, 1]) g.push(B3(1, rh, 1, 0, s * (0.5 - rh / 2), 0), B3(rw * 0.8, 1 - 2 * rh - 0.004, 1, s * (0.5 - rw / 2), 0, 0));
  return merge(g);
}
/** Column starter bars: vertical bars standing out of the slab (open at the top), two low ties. */
function starterGeo() {
  const g: THREE.BufferGeometry[] = [];
  for (const [x, z] of [[-0.42, -0.42], [0.42, -0.42], [0.42, 0.42], [-0.42, 0.42], [0, -0.42], [0, 0.42], [-0.42, 0], [0.42, 0]]) g.push(B3(0.07, 1, 0.07, x, 0.5, z));
  for (const y of [0.12, 0.32]) g.push(B3(0.9, 0.03, 0.04, 0, y, -0.43), B3(0.9, 0.03, 0.04, 0, y, 0.43), B3(0.04, 0.03, 0.9, -0.43, y, 0), B3(0.04, 0.03, 0.9, 0.43, y, 0));
  return merge(g);
}
function scafGeo() { // unit bay: x [-0.5,0.5], y [0,1], z [0, 1] (outward = +z)
  const g: THREE.BufferGeometry[] = [];
  const t = 0.045;
  for (const x of [-0.5, 0.5]) for (const z of [0.15, 0.95]) g.push(B3(t, 1, t, x, 0.5, z));
  for (const y of [0.02, 0.5, 0.98]) for (const z of [0.15, 0.95]) g.push(B3(1, t * 0.8, t, 0, y, z));
  for (const x of [-0.5, 0.5]) for (const y of [0.02, 0.98]) g.push(B3(t, t * 0.8, 0.8, x, y, 0.55));
  // guard rails on the outside at mid height
  g.push(B3(1, 0.03, 0.03, 0, 0.32, 0.95), B3(1, 0.03, 0.03, 0, 0.7, 0.95));
  return merge(g);
}
function scafDiagGeo() {
  const d = new THREE.Vector3(1 / 3, 1, 0);
  const L = d.length();
  const g = new THREE.BoxGeometry(0.04, L, 0.04).translate(0, L / 2, 0);
  g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.normalize()));
  return merge([g.clone().translate(-0.5, 0, 0.99)]); // outside the toe board / guard rail faces (coplanar faces flicker)
}
function plankGeo() { return merge([B3(0.996, 0.04, 0.78, 0, 0.0, 0.55), B3(0.996, 0.12, 0.02, 0, 0.06, 0.95)]); } // ends 1 cm short of the bay: not coplanar with the ledger ends
function facadeGeos(style: string) {
  const wall: THREE.BufferGeometry[] = [], glass: THREE.BufferGeometry[] = [], frame: THREE.BufferGeometry[] = [];
  const D = 0.22;
  if (style === 'podium') {
    wall.push(B3(1, 0.12, D, 0, 0.06, 0), B3(1, 0.1, D, 0, 0.95, 0));
    for (const x of [-0.5, -0.25, 0, 0.25, 0.5]) frame.push(B3(0.025, 0.8, D + 0.04, x, 0.5, 0.02));
    frame.push(B3(1, 0.02, D, 0, 0.55, 0.03));
    glass.push(B3(1, 0.8, 0.04, 0, 0.5, 0.02));
  } else {
    const open = style === 'residential' ? [[-0.38, -0.08], [0.08, 0.38]] : [[-0.45, 0.45]];
    const y0 = style === 'residential' ? 0.3 : 0.32, y1 = style === 'residential' ? 0.82 : 0.78;
    wall.push(B3(1, y0, D, 0, y0 / 2, 0), B3(1, 1 - y1, D, 0, (1 + y1) / 2, 0));
    let px = -0.5;
    for (const [a, b] of open) { if (a > px) wall.push(B3(a - px, y1 - y0, D, (a + px) / 2, (y0 + y1) / 2, 0)); px = b; glass.push(B3(b - a, y1 - y0 - 0.006, 0.03, (a + b) / 2, (y0 + y1) / 2, -0.03)); frame.push(B3(b - a + 0.02, 0.02, D * 0.6, (a + b) / 2, y0, 0.03), B3(b - a + 0.02, 0.02, D * 0.6, (a + b) / 2, y1, 0.03), B3(0.015, y1 - y0, D * 0.5, (a + b) / 2, (y0 + y1) / 2, 0.02)); }
    if (px < 0.5) wall.push(B3(0.5 - px, y1 - y0, D, (0.5 + px) / 2, (y0 + y1) / 2, 0));
    if (style === 'residential') {
      // balcony slab + glass railing in the middle
      wall.push(B3(0.34, 0.05, 1.1, 0.23, 0.0, 0.6));
      wall.push(B3(0.34, 0.32, 0.04, 0.23, 0.18, 1.13));
    } else frame.push(B3(0.996, 0.04, 0.3, 0, y1 + 0.03, 0.12)); // ends short of the panel edge (flush with the wall ends they z-fight)
  }
  return { wall: merge(wall), glass: merge(glass), frame: merge(frame) };
}
function debrisGeo() {
  const g: THREE.BufferGeometry[] = [];
  for (let k = 0; k < 6; k++) g.push(B3(0.3 + hash2(k, 1) * 0.7, 0.1 + hash2(k, 2) * 0.3, 0.3 + hash2(k, 3) * 0.6, (hash2(k, 4) - 0.5) * 1.6, 0.1, (hash2(k, 5) - 0.5) * 1.6));
  return merge(g);
}
function rooftopGeo() {
  return merge([B3(2.4, 1.0, 1.6, -1, 0.5, 0), B3(1.2, 0.8, 1.2, 1.4, 0.4, -0.6), B3(1.2, 0.8, 1.2, 1.4, 0.4, 0.8), new THREE.CylinderGeometry(0.9, 0.9, 1.8, 14).translate(-1.5, 2.0, 1.6)]);
}

let _G: ReturnType<typeof buildGeos> | null = null;
function buildGeos() {
  const unit = new THREE.BoxGeometry(1, 1, 1);
  return {
    unit, hoop: hoopGeo(), stirrup: stirrupGeo(), starter: starterGeo(), scaf: scafGeo(), diag: scafDiagGeo(), plank: plankGeo(), debris: debrisGeo(), rooftop: rooftopGeo(),
    prop: new THREE.CylinderGeometry(0.045, 0.045, 1, 6).translate(0, 0.5, 0),
    cyl: new THREE.CylinderGeometry(0.5, 0.5, 1, 14).translate(0, 0.5, 0),
    cone: new THREE.ConeGeometry(0.55, 1, 12).translate(0, 0.5, 0),
    fac: { residential: facadeGeos('residential'), office: facadeGeos('office'), podium: facadeGeos('podium') } as Record<string, ReturnType<typeof facadeGeos>>,
  };
}
let _BM: ReturnType<typeof buildMats> | null = null;
function buildMats() {
  const conc = mat({ color: 0xffffff, rough: 0.88, map: TEX.concrete() });
  return {
    conc, rebar: mat({ color: PAL.rebar, rough: 0.6, metal: 0.45 }),
    form: mat({ color: PAL.formwork, rough: 0.65, map: TEX.plywood() }),
    deck: mat({ color: PAL.plywood, rough: 0.8, map: TEX.plywood() }),
    prop: mat({ color: 0x6f8fb0, rough: 0.45, metal: 0.6 }),
    scaf: mat({ color: PAL.scaffold, rough: 0.5, metal: 0.3 }), plank: mat({ color: PAL.plank, rough: 0.9 }),
    facWall: mat({ color: 0xebe7e0, rough: 0.7, map: TEX.concrete() }), facGlass: new THREE.MeshStandardMaterial({ color: 0x6f8ea3, roughness: 0.18, metalness: 0.35, envMapIntensity: 1.1 }),
    facFrame: mat({ color: 0x4a4f56, rough: 0.5, metal: 0.4 }),
    blinding: mat({ color: 0xa9a49b, rough: 0.95, map: TEX.concrete() }),
    partition: mat({ color: 0xf1eee8, rough: 0.9 }),
    light: mat({ color: 0xffffff, emissive: 0xfff1d6, ei: 0, rough: 0.4 }),
    duct: mat({ color: 0xc8ccd0, rough: 0.4, metal: 0.7 }),
    debris: mat({ color: 0x9a8f80, rough: 0.95 }),
    parapet: mat({ color: 0xd9d5ce, rough: 0.85, map: TEX.concrete() }),
    roofTop: mat({ color: 0xcfd2d4, rough: 0.5, metal: 0.4 }),
    stair: mat({ color: PAL.scaffold, rough: 0.5, metal: 0.3 }),
  };
}

type IM = THREE.InstancedMesh;
/** Instanced meshes that grow on demand (rebar pieces: how many are out at once depends on the work). */
const GROW = new Set(['bar', 'spacer', 'hoop', 'stirrup']);
export class BuildingView {
  group = new THREE.Group();
  b: Building;
  ver = -1; cut = 99; lastT = -99;
  m: Record<string, IM> = {};
  stair = new THREE.Group();
  stairH = -1;

  constructor(b: Building) {
    this.b = b;
    const G = _G ?? (_G = buildGeos()), BM = _BM ?? (_BM = buildMats());
    const E = b.elems;
    const cnt = (t: string) => E.filter((e) => e.t === t).length;
    const nC = cnt('col') + cnt('wall'), nB = cnt('beam') + cnt('gbeam'), nS = cnt('slab') + cnt('raft'), nF = cnt('facade'), nSc = cnt('scaf'), nFit = cnt('fit');
    const portal = b.def.access.kind === 'hoist' && b.def.access.side === 'e' ? b.def.floors : 0;
    const mk = (name: string, geo: THREE.BufferGeometry, m: THREE.Material, n: number, cast = true, color = false) => {
      const im = new THREE.InstancedMesh(geo, m, Math.max(1, n));
      im.count = 0; im.castShadow = cast; im.receiveShadow = true; im.name = 'bld:' + b.id + ':' + name;
      im.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      if (color) im.setColorAt(0, new THREE.Color(1, 1, 1));
      this.m[name] = im; this.group.add(im);
    };
    mk('conc', G.unit, BM.conc, nC * 2 + nB + nS + 40, true, true); // columns may also show a starter kicker
    // rebar bars are 3-7 cm thick, below one shadow-map texel: their shadows break up into dots that twinkle as the
    // sun moves, so they cast none (AO still darkens around them)
    mk('starter', G.starter, BM.rebar, nC, false);
    // rebar is drawn piece by piece (src/sim/rebar.ts); these grow when more of it is out at once
    mk('bar', G.unit, BM.rebar, 2048, false);
    mk('spacer', G.unit, BM.blinding, 256, false);
    mk('hoop', G.hoop, BM.rebar, 256, false);
    mk('stirrup', G.stirrup, BM.rebar, 512, false);
    mk('form', G.unit, BM.form, nC + nB + 60);
    mk('deck', G.unit, BM.deck, nS);
    mk('prop', G.prop, BM.prop, nS * 9);
    mk('scaf', G.scaf, BM.scaf, nSc + portal); mk('diag', G.diag, BM.scaf, nSc + portal); mk('plank', G.plank, BM.plank, nSc + portal);
    const fs = G.fac[b.def.facadeStyle] ?? G.fac.office;
    mk('facWall', fs.wall, BM.facWall, nF + portal); mk('facGlass', fs.glass, BM.facGlass, nF + portal, false); mk('facFrame', fs.frame, BM.facFrame, nF + portal);
    mk('blind', G.unit, BM.blinding, nS + cnt('gbeam'));
    mk('part', G.unit, BM.partition, nFit * 2);
    mk('light', G.unit, BM.light, nFit, false);
    mk('duct', G.unit, BM.duct, nFit);
    mk('parapet', G.unit, BM.parapet, 40);
    mk('rooftop', G.rooftop, BM.roofTop, 2);
    mk('debris', G.debris, BM.debris, 8);
    const nP = Math.max(1, cnt('pile'));
    mk('pileHead', G.cyl, BM.conc, nP, true, true);
    mk('pileSpoil', G.cone, BM.debris, nP);
    this.group.add(this.stair);
  }

  update(w: World, cutLevel: number, night: number) {
    const b = this.b;
    (_BM!.light as THREE.MeshStandardMaterial).emissiveIntensity = night * 1.6;
    const wetRefresh = w.t - this.lastT > 4;
    if (b.version === this.ver && cutLevel === this.cut && !wetRefresh) return;
    this.ver = b.version; this.cut = cutLevel; this.lastT = w.t;
    this.rebuild(w, cutLevel);
  }

  /** Double an instanced mesh's capacity (keeping what is drawn so far). */
  private grow(name: string): IM {
    const old = this.m[name];
    const im = new THREE.InstancedMesh(old.geometry, old.material, old.instanceMatrix.count * 2);
    im.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    (im.instanceMatrix.array as Float32Array).set(old.instanceMatrix.array as Float32Array);
    im.count = old.count; im.castShadow = old.castShadow; im.receiveShadow = old.receiveShadow; im.name = old.name;
    this.group.remove(old); old.dispose(); this.group.add(im);
    this.m[name] = im;
    return im;
  }

  private rebuild(w: World, cut: number) {
    const b = this.b, E = b.elems;
    const n: Record<string, number> = {};
    for (const k in this.m) n[k] = 0;
    const M4 = new THREE.Matrix4(), q = new THREE.Quaternion(), v = new THREE.Vector3(), s = new THREE.Vector3(), col = new THREE.Color();
    const yAxis = new THREE.Vector3(0, 1, 0);
    const put = (name: string, x: number, y: number, z: number, sx: number, sy: number, sz: number, ry = 0, c?: THREE.Color) => {
      let im = this.m[name]; const i = n[name]++;
      if (i >= im.instanceMatrix.count) {
        if (!GROW.has(name)) { n[name]--; return; }
        im = this.grow(name);
      }
      q.setFromAxisAngle(yAxis, ry); v.set(x, y, z); s.set(sx, sy, sz);
      M4.compose(v, q, s); im.setMatrixAt(i, M4);
      if (c && im.instanceColor) im.setColorAt(i, c);
    };
    // the rebar pieces of an element put in so far (all of them at wk = 1)
    const drawRebar = (e: Elem, kind: RebarKind, wk: number) => {
      forEachRebarBox(rebarLayout(b, e, kind), e, wk, (k, x, y, z, sx, sy, sz, ry) => put(k, x, y, z, sx, sy, sz, ry));
    };
    const concCol = (e: Elem) => {
      const age = e.pourT < 0 ? 9999 : w.gm - e.pourT;
      const cured = e.st & F.CURED ? 1 : Math.min(1, age / 300);
      return col.setHex(PAL.concreteWet).lerp(new THREE.Color(PAL.concrete), 0.15 + cured * 0.85).offsetHSL(0, 0, (hash2(e.id, 1) - 0.5) * 0.03);
    };
    const L = (k: number) => b.levelY(k);
    const visibleLv = (lv: number) => lv <= cut;
    const eastHoist = b.def.access.kind === 'hoist' && b.def.access.side === 'e';
    const wallSpans = (e: Elem, z: number): [number, number][] => eastHoist && e.ax === 3
      ? hoistWallSpans(b.def.access.z, z, e.w) : [[z, e.w]];
    const rafts = E.filter((e) => e.t === 'raft');
    // starter bars: columns completed whose storey above has not started
    const colAt = new Map<string, Elem>();
    for (const e of E) if (e.t === 'col') colAt.set(`${e.lv}:${e.ix}:${e.iz}`, e);
    // the floor slab around a column head is cast (every slab panel touching the grid node fully poured)
    const slabsAt = new Map<number, Elem[]>();
    for (const e of E) if (e.t === 'slab') { let l = slabsAt.get(e.lv); if (!l) slabsAt.set(e.lv, (l = [])); l.push(e); }
    const slabCast = (lv: number, x: number, z: number) => {
      const ss = (slabsAt.get(lv) ?? []).filter((s2) => Math.abs(s2.x - x) <= s2.w / 2 + 0.01 && Math.abs(s2.z - z) <= s2.d / 2 + 0.01);
      return ss.length > 0 && ss.every((s2) => (s2.st & F.CONC) && s2.fill >= 1);
    };
    for (const e of E) {
      if (e.lv !== -99 && !visibleLv(e.t === 'slab' || e.t === 'beam' || e.t === 'raft' || e.t === 'gbeam' || e.t === 'pile' ? e.lv : e.lv - 1)) continue;
      switch (e.t) {
        case 'pile': {
          const top = L(e.lv);
          if (!(e.st & F.CONC)) {
            if (e.wk <= 0) break;
            const gy = w.groundY(e.x, e.z);
            // drill spoil mound growing beside the hole
            if (e.wk >= 0.12 && e.wk < 0.95) {
              const s = Math.min(1, (e.wk - 0.12) / 0.40);
              put('pileSpoil', e.x + 1.1, gy - 0.02, e.z + 0.9, 0.5 + s * 0.9, 0.18 + s * 0.55, 0.5 + s * 0.9);
            }
            break;
          }
          // cast pile: once excavation exposes the pile head, show over-pour cap shrinking during pileChip and exposed anchor dowels
          const gy = w.groundY(e.x, e.z);
          const raftCast = rafts.some((r2) => Math.abs(r2.x - e.x) <= r2.w / 2 + 0.01 && Math.abs(r2.z - e.z) <= r2.d / 2 + 0.01 && (r2.st & F.CONC));
          if (gy < top - 0.25 && !raftCast) {
            const cutY = top - 0.52;
            const capH = (e.st & F.DONE) ? 0.04 : Math.max(0.04, 0.58 * (1 - e.wk));
            put('pileHead', e.x, cutY - 0.45, e.z, 0.8, 0.45 + capH, 0.8, 0, concCol(e));
            if (!(e.st & F.DONE) && e.wk > 0.05) {
              put('pileSpoil', e.x + 0.75, gy - 0.02, e.z + 0.65, 0.45 + e.wk * 0.55, 0.12 + e.wk * 0.28, 0.45 + e.wk * 0.55);
            }
            if ((e.st & F.DONE) || e.wk > 0.35) {
              put('starter', e.x, cutY + capH - 0.02, e.z, 0.54, 0.45, 0.54);
            }
          }
          break;
        }
        case 'gbeam': {
          const top = L(e.lv), ax = e.ax === 0, len = ax ? e.w : e.d;
          if (e.bFill > 0) {
            const full = ax ? len - 0.02 : Math.max(0.1, len - 0.64), l = full * e.bFill;
            put('blind', ax ? e.x - (full - l) / 2 : e.x, ax ? top - 0.88 : top - 0.882, ax ? e.z : e.z - (full - l) / 2, ax ? l : 0.56, ax ? 0.06 : 0.056, ax ? 0.58 : l);
          }
          if ((e.st & F.CONC) === 0 && (e.st & F.REBAR || ((e.st & F.BLIND) && e.wk > 0))) drawRebar(e, 'gbeam', e.st & F.REBAR ? 1 : e.wk);
          if (e.fill > 0) {
            const full = ax ? len - 0.02 : Math.max(0.1, len - 0.62), l = full * e.fill;
            put('conc', ax ? e.x - (full - l) / 2 : e.x, top - 0.671, ax ? e.z : e.z - (full - l) / 2, ax ? l : 0.56, ax ? 0.338 : 0.334, ax ? 0.58 : l, 0, concCol(e));
          }
          break;
        }
        case 'raft': {
          const top = L(e.lv);
          if (e.bFill > 0) {
            const bw = Math.max(0.2, e.w - 0.64), bd = Math.max(0.2, e.d - 0.64);
            put('blind', e.x - (bw * (1 - e.bFill)) / 2, top - 0.55, e.z, bw * e.bFill, 0.08, bd);
          }
          if ((e.st & F.CONC) === 0 && (e.st & F.REBAR || ((e.st & F.BLIND) && e.wk > 0))) drawRebar(e, 'raft', e.st & F.REBAR ? 1 : e.wk);
          const formOn = (e.st & F.FORM) && !(e.st & F.STRIP);
          const formStage = !(e.st & F.FORM) && (e.st & F.REBAR) && e.wk > 0.02;
          const stripping = formOn && (e.st & F.CURED) && e.wk > 0.02;
          if (formOn || formStage) {
            const k = formOn ? (stripping ? 1 - e.wk : 1) : e.wk;
            if (k > 0.02) {
              if (e.ix === 0) put('form', e.x - e.w / 2 - 0.05, top - 0.42, e.z - (e.d * (1 - k)) / 2, 0.06, 0.88, e.d * k);
              if (e.ix === b.nx - 1) put('form', e.x + e.w / 2 + 0.05, top - 0.42, e.z - (e.d * (1 - k)) / 2, 0.06, 0.88, e.d * k);
              if (e.iz === 0) put('form', e.x - (e.w * (1 - k)) / 2, top - 0.42, e.z - e.d / 2 - 0.05, e.w * k, 0.88, 0.06);
              if (e.iz === b.nz - 1) put('form', e.x - (e.w * (1 - k)) / 2, top - 0.42, e.z + e.d / 2 + 0.05, e.w * k, 0.88, 0.06);
            }
          }
          // top 3 cm above the floor level: a ground-floor raft at grade would be coplanar with the terrain
          if (e.fill > 0) put('conc', e.x - (e.w * (1 - e.fill)) / 2, top - 0.235, e.z, e.w * e.fill, 0.53, e.d, 0, concCol(e));
          break;
        }
        case 'col': case 'wall': {
          const y0 = L(e.lv - 1), h = L(e.lv) - y0 - (e.t === 'col' ? 0.7 : 0.2);
          const w2 = e.t === 'col' ? e.w : e.ax <= 1 ? e.w : 0.3, d2 = e.t === 'col' ? e.d : e.ax <= 1 ? 0.3 : e.d;
          const formOn = (e.st & F.FORM) && !(e.st & F.STRIP);
          const rebarStage = !(e.st & F.REBAR) && e.wk > 0;
          if ((e.st & F.REBAR || rebarStage) && !(e.st & F.CONC) && !formOn) drawRebar(e, e.t === 'col' ? 'col' : 'wall', e.st & F.REBAR ? 1 : e.wk);
          const formStage = !(e.st & F.FORM) && (e.st & F.REBAR) && e.wk > 0.02;
          if (formOn || formStage) {
            const k = formOn ? 1 : e.wk;
            put('form', e.x, y0 + (h * k) / 2, e.z, w2 + 0.12, h * k, d2 + 0.12);
          }
          if (e.st & F.CONC && !formOn) put('conc', e.x, y0 + (h + 0.5) / 2, e.z, w2, h + 0.5, d2, 0, concCol(e));
          // stripping in progress: concrete appears as forms come off
          if (e.st & F.CONC && formOn && e.wk > 0.5) put('conc', e.x, y0 + (h + 0.5) / 2, e.z, w2, h + 0.5, d2, 0, concCol(e));
          // first-storey column starter bars rising out of the cast raft (placed during raftRebar)
          if (e.t === 'col' && e.lv === b.base + 1 && !(e.st & F.CONC)) {
            const rf = rafts.find((r2) => Math.abs(r2.x - e.x) <= r2.w / 2 + 0.01 && Math.abs(r2.z - e.z) <= r2.d / 2 + 0.01 && (r2.st & F.CONC) && r2.fill >= 1);
            if (rf) {
              const slab = L(b.base);
              put('conc', e.x, slab + 0.075, e.z, w2, 0.09, d2, 0, concCol(rf));
              put('starter', e.x, slab + 0.1, e.z, w2 * 0.8, 1.1, d2 * 0.8);
            }
          }
          if (e.t === 'col' && e.st & F.CONC && e.lv < b.top) {
            const above = colAt.get(`${e.lv + 1}:${e.ix}:${e.iz}`);
            const slab = L(e.lv);
            // the column's bars stand out of its head for the lap with the next storey. Before the floor is cast they rise
            // out of the column (formwork) top through the beam-slab joint; once the slab around the head is poured, a
            // short concrete kicker sits on the slab with the bars standing out of it. Nothing is drawn at floor level
            // before that floor exists. The next column's bars are stood up beside them (lapped), so both stay until
            // that column is cast around them.
            if (above && !(above.st & F.CONC) && visibleLv(e.lv)) {
              if (slabCast(e.lv, e.x, e.z)) {
                put('conc', e.x, slab + 0.06, e.z, w2, 0.12, d2, 0, concCol(e));
                put('starter', e.x, slab + 0.1, e.z, w2 * 0.8, 1.1, d2 * 0.8);
              } else put('starter', e.x, slab - 0.7, e.z, w2 * 0.8, 1.9, d2 * 0.8);
            }
          }
          break;
        }
        case 'beam': {
          const top = L(e.lv) - 0.18;
          const len = e.ax === 0 ? e.w : e.d;
          const formOn = (e.st & F.FORM) && !(e.st & F.STRIP);
          // the form is an open trough (soffit + two sides) so the cage inside shows; the sides stop 4 cm below the
          // beam's concrete top (flush tops are coplanar and z-fight where the edge beam stands out past the slab
          // edge), and the soffit is 1 cm narrower than the sides' outer faces (never coplanar with them)
          // the form runs 1 cm past the grid node (forms of the next bay overlap it in the same material); the concrete
          // frames into the columns and stops 1 cm inside them: concrete ends flush with a node made the crossing beams'
          // tops, the deck ends and the facade ends coplanar with it
          const lf = (len + 0.02) * (formOn ? 1 : e.wk), lc = Math.max(0.1, len - 0.58);
          if (formOn || (!(e.st & F.FORM) && e.wk > 0.02)) {
            const ax = e.ax === 0;
            put('form', e.x, top - 0.55, e.z, ax ? lf : 0.44, 0.04, ax ? 0.44 : lf);
            for (const s of [-1, 1]) put('form', e.x + (ax ? 0 : s * 0.2), top - 0.285, e.z + (ax ? s * 0.2 : 0), ax ? lf : 0.06, 0.49, ax ? 0.06 : lf);
          }
          if ((e.st & F.REBAR || (e.st & F.FORM && e.wk > 0)) && !(e.st & F.CONC)) drawRebar(e, 'beam', e.st & F.REBAR ? 1 : e.wk);
          if (e.st & F.CONC && (!formOn || e.fill > 0)) put('conc', e.x, top - 0.25, e.z, e.ax === 0 ? lc : 0.3, 0.5, e.ax === 0 ? 0.3 : lc, 0, concCol(e));
          break;
        }
        case 'slab': {
          const top = L(e.lv), bot = top - 0.2;
          const formOn = (e.st & F.FORM) && !(e.st & F.STRIP);
          const formStage = !(e.st & F.FORM) && e.wk > 0.02;
          const stripping = formOn && e.st & F.CURED && e.wk > 0.02;
          if (formOn || formStage) {
            const k = formOn ? (stripping ? 1 - e.wk : 1) : e.wk;
            // the deck stops 5 mm short of the beam troughs' sides (0.23 m off the grid lines): the beams are open from above
            put('deck', e.x, bot - 0.03, e.z - ((e.d - 0.47) * (1 - k)) / 2, e.w - 0.47, 0.05, (e.d - 0.47) * k);
            const yb = L(e.lv - 1), ph = bot - 0.06 - yb;
            if (ph > 0.5) for (let a = 0; a < 3; a++) for (let c = 0; c < 3; c++) {
              if ((a * 3 + c) / 9 > k) continue;
              put('prop', e.x - e.w / 3 + (a * e.w) / 3, yb, e.z - e.d / 3 + (c * e.d) / 3, 1, ph, 1);
            }
          }
          if ((e.st & F.REBAR || (e.st & F.FORM && e.wk > 0 && !(e.st & F.CONC))) && !(e.st & F.CONC && e.fill >= 1)) {
            drawRebar(e, 'slab', e.st & F.REBAR ? 1 : e.wk);
          }
          if (e.fill > 0) put('conc', e.x - (e.w * (1 - e.fill)) / 2, top - 0.1, e.z, e.w * e.fill, 0.2, e.d, 0, concCol(e));
          break;
        }
        case 'scaf': {
          if (!(e.st & F.DONE) && e.wk < 0.05) break;
          if (e.st & F.STRIP) break;
          // erected bottom-up with the work; dismantled top-down (wk restarts at 0 for the strip work)
          const y0 = L(e.lv - 1), h = b.storeyH(e.lv) * (e.st & F.DONE ? 1 - e.wk : e.wk);
          if (h < 0.05) break;
          const off = 0.35;
          const [px, pz, ry] = e.ax === 0 ? [e.x, e.z - off, Math.PI] : e.ax === 1 ? [e.x, e.z + off, 0] : e.ax === 2 ? [e.x - off, e.z, -Math.PI / 2] : [e.x + off, e.z, Math.PI / 2];
          for (const [z, width] of wallSpans(e, pz)) for (const nm of ['scaf', 'diag', 'plank']) {
            put(nm, px, y0, z, width, nm === 'plank' ? 1 : h, 1.2, ry);
          }
          break;
        }
        case 'facade': {
          // the panel is lowered into place over the installation (crew guiding it in), not popped in half-way
          if (!(e.st & F.DONE) && e.wk < 0.04) break;
          const y0 = L(e.lv - 1), h = b.storeyH(e.lv);
          const lift = e.st & F.DONE ? 0 : (1 - e.wk) * 2.2;
          // a panel still being lowered hangs a little proud of the wall: never coplanar with the installed panel
          // above it (coplanar faces z-fight and flicker)
          const o = 0.12 + (lift > 0 ? 0.06 + lift * 0.04 : 0);
          const [px, pz, ry] = e.ax === 0 ? [e.x, e.z - o, Math.PI] : e.ax === 1 ? [e.x, e.z + o, 0] : e.ax === 2 ? [e.x - o, e.z, -Math.PI / 2] : [e.x + o, e.z, Math.PI / 2];
          for (const [z, width] of wallSpans(e, pz)) for (const nm of ['facWall', 'facGlass', 'facFrame']) {
            put(nm, px, y0 + lift, z, width, h, 1, ry);
          }
          break;
        }
        case 'fit': {
          const y0 = L(e.lv - 1), h = b.storeyH(e.lv);
          if (e.st & F.MEP || e.wk > 0.3) {
            put('duct', e.x, y0 + h - 0.55, e.z, e.w * 0.85, 0.3, 0.4);
            put('light', e.x, y0 + h - 0.32, e.z, e.w * 0.5, 0.05, e.d * 0.3);
          }
          if (e.st & F.DONE) {
            put('part', e.x - e.w * 0.25, y0 + (h - 0.43) / 2, e.z, 0.12, h - 0.43, e.d * 0.6);
            put('part', e.x + e.w * 0.1, y0 + (h - 0.43) / 2, e.z + e.d * 0.2, e.w * 0.45, h - 0.43, 0.12);
          }
          break;
        }
        case 'roof': {
          if (e.lv === -99) { if (!(e.st & F.DONE)) put('debris', e.x, w.groundY(e.x, e.z), e.z, 1, 1, 1, hash2(e.id, 3) * 6); break; }
          if (!(e.st & F.DONE)) break;
          const top = L(b.top);
          if (e.ax === 9) { put('rooftop', e.x, top, e.z, 1, 1, 1); break; }
          if (eastHoist && e.ax === 3) {
            for (const [z, width] of wallSpans(e, e.z)) put('parapet', e.x, top + .5, z, .25, 1, width);
            break;
          }
          const horiz = e.ax <= 1;
          put('parapet', e.x, top + 0.5, e.z, horiz ? e.w : 0.25, 1.0, horiz ? 0.25 : e.d);
          break;
        }
      }
    }
    for (const k in this.m) {
      const im = this.m[k]; im.count = n[k]; im.visible = n[k] > 0; im.instanceMatrix.needsUpdate = true; if (im.instanceColor) im.instanceColor.needsUpdate = true;
      im.computeBoundingSphere();
    }
    this.updateStair(Math.min(cut, b.structureTop()));
  }

  /** Scaffold stair tower (B, C, D) at the access point, following the structure. */
  private updateStair(topLv: number) {
    const b = this.b;
    if (b.def.access.kind !== 'stair') return;
    const h = Math.max(0, b.levelY(Math.max(b.base, topLv)) - b.levelY(b.base) + 1.2);
    if (Math.abs(h - this.stairH) < 0.2) return;
    this.stairH = h;
    while (this.stair.children.length) this.stair.remove(this.stair.children[0]);
    if (h < 0.5) return;
    const BM = _BM!;
    const a = b.def.access;
    const base = b.levelY(b.base);
    const g = new THREE.Group(); g.position.set(a.x, base, a.z);
    const alongX = !(a.side === 'e' || a.side === 'w');
    g.rotation.y = alongX ? Math.PI / 2 : 0;
    const parts: THREE.BufferGeometry[] = [];
    for (const [x, z] of [[-0.75, -1.5], [0.75, -1.5], [-0.75, 1.5], [0.75, 1.5]]) parts.push(B3(0.06, h, 0.06, x, h / 2, z));
    for (let y = 1.8; y < h; y += 1.8) parts.push(B3(1.6, 0.05, 3.1, 0, y, 0));
    const flights = Math.floor(h / 1.8);
    for (let f = 0; f < flights; f++) {
      const geo = new THREE.BoxGeometry(0.7, 0.06, 3.2);
      geo.rotateX((f % 2 ? 1 : -1) * Math.atan2(1.8, 2.6)); geo.translate((f % 2 ? 0.35 : -0.35), f * 1.8 + 0.9, 0);
      parts.push(geo);
    }
    const mesh = new THREE.Mesh(merge(parts), BM.stair); mesh.castShadow = true; mesh.receiveShadow = true;
    g.add(mesh);
    this.stair.add(g);
    void M; void box;
  }
}
