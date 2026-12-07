// Tower-crane works as drawn (docs/TOWER_CRANE.md §5): the jacking cage with its platforms, guardrails, introduction
// rails, trolley and hydraulic cylinder, a section hung on the trolley, the ties (collar halves, rods), the parts lying
// on the crane pad and the ladder up the foundation. Read-only view of TowerCrane state; positions come from
// src/sim/craneGeometry.ts so the crew (simulated) stands exactly on these platforms.
// Same-material geometries are merged (and ties / pad parts rebuilt into one mesh per material with proper disposal)
// to stay well within tools/test/renderbudget.mjs, with 3-tier LOD matching the crane asset.
import * as THREE from 'three';
import type { TowerCrane } from '../../sim/agents/cranes.ts';
import type { World } from '../../sim/world.ts';
import { CAGE, CLIMB, CLIMB_BIT, TC, COLLAR, PART, PAD_DUNNAGE, padSlot, tieGeom, isUpright, rot, type PartKind } from '../../sim/craneGeometry.ts';
import { TIE, ASM } from '../../sim/craneGeometry.ts';
import { mat, merge, ScreenRope } from '../kit.ts';
import { lj } from './vehicles.ts';
import { CRANE_PART_MATS, partObject, partPieces } from './craneParts.ts';
import type { VehicleDetail } from './vehicleAsset.ts';

const B = (w: number, h: number, d: number, x: number, y: number, z: number) => new THREE.BoxGeometry(w, h, d).translate(x, y, z);

/** Static cage geometry in its own frame (mast-local axes, y = 0 at the slewing support), merged into 2 materials per LOD. */
function cageGeos(lod: 0 | 1 | 2) {
  const P = CAGE.post, H = CAGE.height, s = 0.12;
  const paint: THREE.BufferGeometry[] = [], steel: THREE.BufferGeometry[] = [];
  // corner posts up to the top ring beams; on the open +z face up to the rail top, carrying the rail brackets
  for (const x of [-P, P]) for (const z of [-P, P]) {
    const top = z > 0 ? CAGE.railTop : CAGE.postTop, h = H - top;
    paint.push(B(s, h, s, x, -top - h / 2, z));
  }
  const ring = (y: number, faces: string) => {
    const L = 2 * P - s;
    if (faces.includes('-z')) paint.push(B(L, s, s, 0, y, -P));
    if (faces.includes('+z')) paint.push(B(L, s, s, 0, y, P));
    if (faces.includes('+x')) paint.push(B(s, s, L, P, y, 0));
    if (faces.includes('-x')) paint.push(B(s, s, L, -P, y, 0));
  };
  // the +z face stays open for the section rolled in; the -z mid ring would meet the cylinder rod
  ring(-CAGE.postTop - s / 2, '-z +x -x');
  if (lod < 2) ring(-3.4, '+x -x');
  ring(-H + s / 2 + 0.02, '-z +z +x -x');
  // platforms (+x and -z, L-shaped, meeting without overlap) and their guardrails (culled at LOD2, single rail at LOD1)
  for (const fl of [CAGE.upper, CAGE.lower]) {
    const y = -fl - 0.025;
    steel.push(B(CAGE.deckOut - CAGE.deckIn, 0.05, 2 * CAGE.deckIn, (CAGE.deckIn + CAGE.deckOut) / 2, y, 0));
    steel.push(B(CAGE.deckOut + CAGE.deckIn, 0.05, CAGE.deckOut - CAGE.deckIn, (CAGE.deckOut - CAGE.deckIn) / 2, y, -(CAGE.deckIn + CAGE.deckOut) / 2));
    if (lod < 2) {
      const o = CAGE.deckOut - 0.02, r = 0.04;
      const hs = lod === 0 ? [0.55, CAGE.rail] : [CAGE.rail];
      for (const h of hs) {
        const yy = -fl + h;
        paint.push(B(r, r, CAGE.deckIn + o, o, yy, (CAGE.deckIn - o) / 2));                 // +x outer, along z
        paint.push(B(CAGE.deckOut - CAGE.deckIn - r, r, r, (CAGE.deckIn + o - r) / 2 + 0.01, yy, CAGE.deckIn - 0.02));   // +x deck, +z end
        paint.push(B(CAGE.deckIn + o - r / 2, r, r, (o - r / 2 - CAGE.deckIn) / 2, yy, -o)); // -z outer, along x
        paint.push(B(r, r, o - CAGE.deckIn - r, -CAGE.deckIn + 0.02, yy, -(CAGE.deckIn + o - r) / 2 - 0.01)); // -z deck, -x end
      }
      for (const [x, z] of [[o, CAGE.deckIn - 0.02], [o, 0], [o, -o], [0.4, -o], [-CAGE.deckIn + 0.02, -o]]) {
        paint.push(B(r * 0.9, CAGE.rail, r * 0.9, x, -fl + CAGE.rail / 2, z));
      }
    }
  }
  // introduction rails (resting on the -z top ring), their brackets to the side rings at the open face, end stops
  const rl = CAGE.beamEnd + CAGE.post + 0.06, rz = (CAGE.beamEnd - CAGE.post - 0.06) / 2, rh = CAGE.railBot - CAGE.railTop;
  for (const sx of [-1, 1]) {
    paint.push(B(0.1, rh, rl, sx * CAGE.railX, -(CAGE.railTop + CAGE.railBot) / 2, rz));
    // bracket from the rail's outer web to the +z post, the rail's full height (the bogies run below the rails)
    const bl = P - s / 2 - CAGE.railX - 0.05;
    paint.push(B(bl, rh, 0.1, sx * (CAGE.railX + 0.05 + bl / 2), -(CAGE.railTop + CAGE.railBot) / 2, P));
    if (lod === 0) steel.push(B(0.12, 0.08, 0.06, sx * CAGE.railX, -CAGE.railTop + 0.04, CAGE.beamEnd - 0.03));
  }
  // hydraulic pump unit on the upper -z platform and fixed cylinder barrel
  if (lod < 2) steel.push(B(0.6, 0.5, 0.45, -0.9, -CAGE.upper + 0.25, -1.85));
  steel.push(new THREE.CylinderGeometry(0.075, 0.075, CAGE.cylLen, lod === 2 ? 6 : 10).translate(0, -CAGE.cylTop - CAGE.cylLen / 2, CAGE.cylZ - 0.04));
  return { paint: merge(paint), steel: merge(steel) };
}
let _cages: [ReturnType<typeof cageGeos>, ReturnType<typeof cageGeos>, ReturnType<typeof cageGeos>] | null = null;
let _bogiesGeo: THREE.BufferGeometry | null = null;
let _footLadderGeo: THREE.BufferGeometry | null = null;

function bogiesGeo() {
  return merge([-1, 1].map((sx) => B(0.1, 0.12, 1.6, sx * CAGE.railX, -CAGE.railBot - 0.06, 0)));
}

/** The foundation's access ladder (mast-local +z face). */
function footLadderGeo() {
  const g: THREE.BufferGeometry[] = [], z = TC.foot + 0.13;
  for (const x of [-0.22, 0.22]) g.push(B(0.04, TC.footH + 0.9, 0.04, x, (TC.footH + 0.9) / 2, z), B(0.04, 0.04, 0.11, x, TC.footH - 0.1, TC.foot + 0.055));
  for (let y = 0.25; y < TC.footH + 0.05; y += 0.3) g.push(B(0.44, 0.03, 0.03, 0, y, z));
  return merge(g);
}

/** Dispose all dynamically merged child meshes in `g` and rebuild one merged mesh per material. */
function rebuildMerged(
  g: THREE.Group,
  buckets: Map<THREE.Material, THREE.BufferGeometry[]>,
  mark: (o: THREE.Object3D) => void,
) {
  while (g.children.length) {
    const ch = g.children[0];
    g.remove(ch);
    if (ch instanceof THREE.Mesh) ch.geometry.dispose();
  }
  for (const [m, geos] of buckets) {
    if (!geos.length) continue;
    const merged = merge(geos);
    for (const src of geos) src.dispose();
    const o = new THREE.Mesh(merged, m);
    o.castShadow = true; o.receiveShadow = true;
    g.add(o);
  }
  g.traverse(mark);
}

type Sig = { key: string };

export interface CraneRig {
  group: THREE.Group;
  update(e: TowerCrane, a: number, detail?: VehicleDetail): void;
}

/** Progressive foundation geometry (stages 1..4): PC blinding, rebar cage + embedded anchor feet, timber side formwork,
 *  and rising concrete block. Zero coplanar faces with one another or with the ground/GLB foundation. */
function buildFoundStage(st: number, p: number, M: ReturnType<typeof CRANE_PART_MATS>, pcMat: THREE.Material, wetMat: THREE.Material) {
  const buckets = new Map<THREE.Material, THREE.BufferGeometry[]>();
  const add = (m: THREE.Material, g: THREE.BufferGeometry) => {
    let list = buckets.get(m);
    if (!list) { list = []; buckets.set(m, list); }
    list.push(g);
  };
  const half = TC.foot; // 3.075 m
  // stage 1 (dig): low excavated spoil rim along the pit border (outside 6.15 m, raised 0.12 m)
  // stage 2 (PC): lean concrete blinding slab inside the pit (y = -0.34 .. -0.22)
  const pcFrac = st > 2 ? 1 : st === 2 ? Math.max(0.08, p) : 0;
  if (pcFrac > 0) {
    const w = 5.90 * pcFrac;
    add(pcMat, B(w, 0.12, 5.90, -2.95 + w / 2, -0.28, 0));
  }
  // stage 3 (rebar + formwork + embedded anchor feet) and stage 4 (pour/cure, still enclosed by side formwork)
  if (st >= 3) {
    const rFrac = st > 3 ? 1 : p;
    // bottom rebar mat (y = -0.14 x-bars, y = -0.10 z-bars)
    const nBot = Math.round(9 * Math.min(1, rFrac / 0.35));
    for (let i = 0; i < nBot; i++) {
      const u = -2.6 + (i / 8) * 5.2;
      add(M.steel, B(5.4, 0.032, 0.032, 0, -0.14, u));
      add(M.steel, B(0.032, 0.032, 5.4, u, -0.10, 0));
    }
    // vertical stirrups + side formwork (offset 2.5 cm outside the 6.15 m concrete faces so zero z-fighting)
    if (rFrac > 0.3) {
      const fFrac = Math.min(1, (rFrac - 0.3) / 0.35);
      const nSide = Math.ceil(4 * fFrac);
      const fh = 1.44, fy = -0.20 + fh / 2, off = half + 0.055;
      if (nSide >= 1) add(M.timber, B(6.28, fh, 0.06, 0, fy, off));
      if (nSide >= 2) add(M.timber, B(6.28, fh, 0.06, 0, fy, -off));
      if (nSide >= 3) add(M.timber, B(0.06, fh, 6.16, off, fy, 0));
      if (nSide >= 4) add(M.timber, B(0.06, fh, 6.16, -off, fy, 0));
      for (const sx of [-2.55, 0, 2.55]) for (const sz of [-2.55, 0, 2.55]) {
        if (sx === 0 && sz === 0) continue;
        add(M.steel, B(0.035, 1.12, 0.035, sx, 0.44, sz));
      }
    }
    // top rebar mat (y = +1.01 x-bars, y = +1.05 z-bars)
    if (rFrac > 0.55) {
      const nTop = Math.round(9 * Math.min(1, (rFrac - 0.55) / 0.30));
      for (let i = 0; i < nTop; i++) {
        const u = -2.6 + (i / 8) * 5.2;
        add(M.steel, B(5.4, 0.032, 0.032, 0, 1.01, u));
        add(M.steel, B(0.032, 0.032, 5.4, u, 1.05, 0));
      }
    }
    // 4 embedded anchor feet at (±TC.half, ±TC.half) protruding above y = 1.20 for the base section
    if (rFrac > 0.80) {
      const nAnc = Math.min(4, Math.ceil(((rFrac - 0.80) / 0.20) * 4));
      const corners: [number, number][] = [[-TC.half, -TC.half], [TC.half, -TC.half], [TC.half, TC.half], [-TC.half, TC.half]];
      for (let i = 0; i < nAnc; i++) {
        const [cx, cz] = corners[i];
        add(M.galv, B(0.42, 0.04, 0.42, cx, 1.22, cz));
        for (const bx of [-0.14, 0.14]) for (const bz of [-0.14, 0.14]) {
          add(M.galv, B(0.035, 1.24, 0.035, cx + bx, 0.76, cz + bz));
        }
      }
    }
  }
  // stage 4 (pour & cure): concrete rises from y = -0.20 to y = 1.20 (TC.footH)
  if (st === 4) {
    const h = Math.max(0.08, 1.40 * Math.min(1, p));
    add(wetMat, B(6.15, h, 6.15, 0, -0.20 + h / 2, 0));
  }
  return buckets;
}

/** Works view for one tower crane; `w` gives the host building for the tie geometry. */
export function craneRig(w: World | undefined, mark: (o: THREE.Object3D) => void): CraneRig {
  const M = CRANE_PART_MATS();
  const pcMat = mat({ color: 0xb7b3a8, rough: 0.92, vc: false });
  const wetMat = mat({ color: 0x7a7872, rough: 0.65, vc: false });
  const group = new THREE.Group(); group.name = 'crane_works';
  const frame = new THREE.Group(); frame.name = 'mast_frame'; group.add(frame);
  const foundGroup = new THREE.Group(); foundGroup.name = 'crane_foundation_work'; frame.add(foundGroup);
  _cages ??= [cageGeos(0), cageGeos(1), cageGeos(2)];
  _bogiesGeo ??= bogiesGeo();
  _footLadderGeo ??= footLadderGeo();
  const cage = new THREE.Group(); cage.name = 'jacking_cage'; frame.add(cage);
  const meshOf = (g: THREE.BufferGeometry, m: THREE.Material) => { const o = new THREE.Mesh(g, m); o.castShadow = true; o.receiveShadow = true; return o; };
  const cagePaint = meshOf(_cages[0].paint, M.paint);
  const cageSteel = meshOf(_cages[0].steel, M.steel);
  cage.add(cagePaint, cageSteel);
  // cylinder rod and climbing shoe below the fixed barrel
  const rod = meshOf(new THREE.CylinderGeometry(0.04, 0.04, 1, 8).translate(0, -0.5, 0), M.galv);
  rod.position.set(0, -CAGE.cylTop - CAGE.cylLen, CAGE.cylZ - 0.04);
  const shoe = meshOf(new THREE.BoxGeometry(0.34, 0.1, 0.14), M.steel);
  cage.add(rod, shoe);
  // introduction trolley: both bogies merged into one mesh, plus four chain falls (shown only while carrying a section)
  const bogies = meshOf(_bogiesGeo, M.steel); bogies.name = 'intro_trolley'; cage.add(bogies);
  const chains = Array.from({ length: 4 }, () => new ScreenRope(0x3a3a3a, 0.025));
  for (const c of chains) group.add(c.mesh);
  const hung = partObject('mast'); hung.name = 'hung_section'; cage.add(hung);
  // foundation ladder (hidden at far LOD2 and until the foundation is cured)
  const footLadder = meshOf(_footLadderGeo, M.steel); footLadder.name = 'foundation_ladder'; frame.add(footLadder);
  // ties, internal-climbing supports and pad parts are rebuilt into merged per-material meshes when their state changes
  const ties = new THREE.Group(); ties.name = 'ties'; group.add(ties);
  const climbs = new THREE.Group(); climbs.name = 'climbing_frames'; group.add(climbs);
  // internal-climbing hydraulic jack assembly inside the mast foot (x = ±0.62, z = -0.35: clear of ±0.94 chords,
  // +0.704 internal ladder, ±1.17 climbing beams and ±1.16 climbing frame)
  const climbJack = new THREE.Group(); climbJack.name = 'climb_jack'; frame.add(climbJack);
  const cjBeam = meshOf(B(1.76, 0.22, 0.24, 0, 0.20, -0.35), M.paint);
  const cjBarrels = meshOf(merge([
    new THREE.CylinderGeometry(0.08, 0.08, 1.8, 10).translate(-0.62, 1.22, -0.35),
    new THREE.CylinderGeometry(0.08, 0.08, 1.8, 10).translate(0.62, 1.22, -0.35),
  ]), M.steel);
  const cjRods = meshOf(merge([
    new THREE.CylinderGeometry(0.045, 0.045, 1, 8).translate(-0.62, -0.5, -0.35),
    new THREE.CylinderGeometry(0.045, 0.045, 1, 8).translate(0.62, -0.5, -0.35),
  ]), M.galv);
  cjRods.position.y = 0.20;
  const cjShoes = meshOf(merge([
    B(0.28, 0.09, 0.32, -0.62, -0.045, -0.35),
    B(0.28, 0.09, 0.32, 0.62, -0.045, -0.35),
  ]), M.steel);
  climbJack.add(cjBeam, cjBarrels, cjRods, cjShoes);
  climbJack.traverse(mark);
  const pad = new THREE.Group(); pad.name = 'pad_parts'; group.add(pad);
  const tieSig: Sig = { key: '' }, climbSig: Sig = { key: '' }, padSig: Sig = { key: '' }, foundSig: Sig = { key: '' };
  const va = new THREE.Vector3(), vb = new THREE.Vector3();
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), pos = new THREE.Vector3(), one = new THREE.Vector3(1, 1, 1), yAxis = new THREE.Vector3(0, 1, 0);
  let curLod: 0 | 1 | 2 = 0;

  const pushPieces = (buckets: Map<THREE.Material, THREE.BufferGeometry[]>, k: PartKind, len: number, x: number, y: number, z: number, yaw: number) => {
    m4.compose(pos.set(x, y, z), q.setFromAxisAngle(yAxis, yaw), one);
    for (const pc of partPieces(k, len)) {
      const g = pc.geo.clone();
      g.applyMatrix4(m4);
      let list = buckets.get(pc.m);
      if (!list) { list = []; buckets.set(pc.m, list); }
      list.push(g);
    }
  };

  const buildTies = (e: TowerCrane) => {
    const buckets = new Map<THREE.Material, THREE.BufferGeometry[]>();
    const host = w?.bmap[w.site.crane.host];
    if (host) for (const rec of e.ties) {
      const g = tieGeom(host, rec.lv, e.x, e.z);
      const toward = Math.atan2(-g.nx, -g.nz);
      for (const [bit, sgn] of [[TIE.collarA, 1], [TIE.collarB, -1]] as const) {
        if (!(rec.st & bit)) continue;
        pushPieces(buckets, 'collar', 0, -g.nx * sgn * COLLAR.half / 2, g.y - COLLAR.h / 2, -g.nz * sgn * COLLAR.half / 2, toward + (sgn > 0 ? Math.PI / 2 : -Math.PI / 2));
      }
      for (const [i, r] of g.rods.entries()) {
        if (!(rec.st & [TIE.rod0, TIE.rod1, TIE.rod2][i])) continue;
        const len = Math.hypot(r.b.x - r.a.x, r.b.z - r.a.z);
        pushPieces(buckets, 'rod', len, (r.a.x + r.b.x) / 2 - e.x, r.a.y - PART.rod.h / 2, (r.a.z + r.b.z) / 2 - e.z, Math.atan2(r.b.x - r.a.x, r.b.z - r.a.z));
      }
    }
    rebuildMerged(ties, buckets, mark);
  };

  const buildClimbs = (e: TowerCrane) => {
    const buckets = new Map<THREE.Material, THREE.BufferGeometry[]>();
    const host = w?.bmap[w.site.crane.host];
    if (host && e.ctype === 'climb') for (const rec of e.climbs) {
      const lvY = host.levelY(rec.lv);
      // climbing beams sit 6 mm above the slab top at z = ±CLIMB.beamOff (clear of ±1.10 mast chords)
      if (rec.st & CLIMB_BIT.beamA) pushPieces(buckets, 'cbeam', 0, 0, lvY + 0.006, -CLIMB.beamOff, Math.PI / 2);
      if (rec.st & CLIMB_BIT.beamB) pushPieces(buckets, 'cbeam', 0, 0, lvY + 0.006, CLIMB.beamOff, Math.PI / 2);
      // climbing frame rests 8 mm above the beams' top face
      if (rec.st & CLIMB_BIT.frame) pushPieces(buckets, 'climb', 0, 0, lvY + CLIMB.beamH + 0.008, 0, 0);
    }
    rebuildMerged(climbs, buckets, mark);
  };

  const buildPad = (e: TowerCrane) => {
    const buckets = new Map<THREE.Material, THREE.BufferGeometry[]>();
    for (const p of e.parts) {
      if (p.st !== 'pad') continue;
      const k = p.k as PartKind;
      pushPieces(buckets, k, p.len, p.x - e.x, p.y, p.z - e.z, p.yaw);
      // timber dunnage under the bottom layer (merged into the shared timber bucket)
      if (padSlot(k, p.slot).y > 1e-6) continue;
      const d = PART[k], L = p.len || d.len;
      const up = isUpright(k);
      m4.compose(pos.set(p.x - e.x, p.y, p.z - e.z), q.setFromAxisAngle(yAxis, p.yaw), one);
      let timber = buckets.get(M.timber);
      if (!timber) { timber = []; buckets.set(M.timber, timber); }
      for (const s of [-1, 1]) {
        const tg = B(up ? d.wid + 0.5 : d.wid + 0.3, PAD_DUNNAGE, 0.12, 0, -PAD_DUNNAGE / 2, s * (up ? 0.7 : L / 3));
        tg.applyMatrix4(m4);
        timber.push(tg);
      }
    }
    rebuildMerged(pad, buckets, mark);
  };

  return {
    group,
    update(e, a, detail = 0) {
      const lod: 0 | 1 | 2 = detail === 2 ? 2 : detail === 1 ? 1 : 0;
      if (lod !== curLod) {
        curLod = lod;
        cagePaint.geometry = _cages![lod].paint;
        cageSteel.geometry = _cages![lod].steel;
      }
      const S = lj(e, 9, a);
      group.position.set(0, 0, 0);
      frame.rotation.y = e.jackDir;
      const climb = e.ctype === 'climb';
      const fst = Math.round(e.j[20] ?? e.foundSt ?? 5), fp = e.j[21] !== undefined ? lj(e, 21, a) : (e.foundP ?? 1);
      cage.visible = !climb && !!(e.asm & ASM.cage);
      footLadder.visible = !climb && fst >= 5 && lod < 2;
      foundGroup.visible = !climb && fst > 0 && fst < 5;
      if (foundGroup.visible) {
        const qStep = Math.round(fp * 20);
        const fk = `${fst}:${qStep}`;
        if (fk !== foundSig.key) {
          foundSig.key = fk;
          rebuildMerged(foundGroup, buildFoundStage(fst, qStep / 20, M, pcMat, wetMat), mark);
        }
      }
      cage.position.y = S;
      const cyl = Math.max(0, lj(e, 11, a));
      rod.visible = !climb && cyl > 0.001;
      if (rod.visible) rod.scale.y = cyl + 0.02;
      shoe.visible = !climb && (lod < 2 || cyl > 0.001);
      shoe.position.set(0, -CAGE.cylTop - CAGE.cylLen - cyl - 0.05, CAGE.cylZ - 0.04);
      // internal-climbing hydraulic jack assembly follows the mast base as it climbs continuously
      const base = e.j[18] !== undefined ? lj(e, 18, a) : e.baseY;
      climbJack.visible = climb && !!(e.asm & ASM.base);
      if (climbJack.visible) {
        climbJack.position.y = base + 0.008;
        cjRods.visible = cyl > 0.005;
        if (cjRods.visible) cjRods.scale.y = cyl + 0.04;
        cjShoes.visible = cyl > 0.005 || lod < 2;
        cjShoes.position.y = 0.22 - cyl;
      }
      const insK = Math.round(e.j[14] ?? 0), insR = lj(e, 12, a), insD = lj(e, 13, a);
      hung.visible = cage.visible && insK > 0;
      const zt = insK > 0 ? insR : CAGE.park;
      bogies.position.z = zt;
      hung.position.set(0, -insD, insR);
      // chain falls from the bogies to the lugs on the hung section's top (hidden when no section is hung)
      const showChains = cage.visible && insK > 0 && lod < 2;
      const top = -insD + TC.section - 0.02;
      let i = 0;
      for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
        const c = chains[i++];
        c.mesh.visible = showChains;
        if (!showChains) continue;
        const r = rot(e.jackDir, sx * CAGE.railX, zt + sz * 0.7);
        va.set(e.x + r.x, S - CAGE.railBot - 0.12, e.z + r.z);
        vb.set(e.x + r.x, S + top, e.z + r.z);
        c.set(va, vb);
      }
      const tk = e.ties.map((t) => `${t.lv}:${t.st}`).join(',') + `@${e.x},${e.z}`;
      if (tk !== tieSig.key) { tieSig.key = tk; buildTies(e); }
      const ck = e.climbs.map((c) => `${c.lv}:${c.st}`).join(',') + `@${e.ctype}:${e.x},${e.z}`;
      if (ck !== climbSig.key) { climbSig.key = ck; buildClimbs(e); }
      const pk = e.parts.filter((p) => p.st === 'pad').map((p) => `${p.id}:${p.slot}:${p.x.toFixed(2)},${p.z.toFixed(2)}`).join(',');
      if (pk !== padSig.key) { padSig.key = pk; buildPad(e); }
    },
  };
}
