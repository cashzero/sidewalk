// Loose tower-crane parts as drawn on a truck bed, on the crane pad, on a hook and (collars, rods, climbing gear) once
// fitted (docs/TOWER_CRANE.md §5). One geometry per kind (and per rod length), in the part frame of
// src/sim/craneGeometry.ts: origin at the bottom centre, length along +z, width along x.
import * as THREE from 'three';
import { mat, boxBetween, merge, PAL, ScreenRopes } from '../kit.ts';
import { PART, TC, COLLAR, ROD_R, CLIMB, partSlingRise, partDrop, partOfCode, type PartKind } from '../../sim/craneGeometry.ts';

const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
const B = (w: number, h: number, d: number, x: number, y: number, z: number) => new THREE.BoxGeometry(w, h, d).translate(x, y, z);

let _mats: ReturnType<typeof buildMats> | null = null;
function buildMats() {
  return {
    paint: mat({ color: PAL.yellow, rough: 0.53, metal: 0.22, vc: false }),
    steel: mat({ color: 0x414a4d, rough: 0.5, metal: 0.43, vc: false }),
    galv: mat({ color: 0x9aa2a6, rough: 0.42, metal: 0.55, vc: false }),
    concrete: mat({ color: 0x9f9b8c, rough: 0.88, vc: false }),
    timber: mat({ color: PAL.wood, rough: 0.9, vc: false }),
    ivory: mat({ color: 0xe7e4d8, rough: 0.48, vc: false }),
  };
}
export const CRANE_PART_MATS = () => (_mats ??= buildMats());

/** Lattice mast section (2.8 m, chords 1.02 m off the axis): four chords, a horizontal and a diagonal per face. */
export function mastSectionGeo(h: number = TC.section, half: number = TC.half, chord = 0.16): THREE.BufferGeometry {
  const g: THREE.BufferGeometry[] = [];
  const c = [V(-half, 0, -half), V(half, 0, -half), V(half, 0, half), V(-half, 0, half)];
  for (const [i, a] of c.entries()) {
    const b = c[(i + 1) % 4];
    // chords stop 8 mm short of the joints: stacked sections never share a face
    g.push(boxBetween(a.clone().setY(0.008), a.clone().setY(h - 0.008), chord),
      boxBetween(a.clone().setY(0.16), b.clone().setY(0.16), chord * 0.7),
      boxBetween(a.clone().setY(h - 0.23), b.clone().setY(0.24), chord * 0.65));
  }
  return merge(g);
}
/** The ladder inside a loose mast section (on the mast-local +z side, matching tools/blender/tower-crane.py). */
export function mastLadderGeo(h: number = TC.section): THREE.BufferGeometry {
  const g: THREE.BufferGeometry[] = [];
  const z = 0.704;
  for (const x of [-0.279, 0.279]) g.push(B(0.04, h - 0.02, 0.04, x, h / 2, z));
  for (let y = 0.19; y < h - 0.05; y += 0.293) g.push(B(0.504, 0.03, 0.03, 0, y, z + 0.029));
  return merge(g);
}

type Piece = { geo: THREE.BufferGeometry; m: THREE.Material };
const cache = new Map<string, Piece[]>();

/** Geometry pieces (by material) of one part; rods take their length. */
export function partPieces(k: PartKind, len = 0): Piece[] {
  const L = (k === 'rod' || k === 'jib' || k === 'cjib') && len > 0.5 ? Math.round(len * 100) / 100 : PART[k].len;
  const key = `${k}:${L}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const M = CRANE_PART_MATS();
  const d = PART[k];
  let out: Piece[];
  switch (k) {
    case 'mast': case 'base': case 'hmast': {
      const h = d.h, half = k === 'hmast' ? 0.3 : TC.half;
      const parts: Piece[] = [{ geo: mastSectionGeo(h, half, k === 'hmast' ? 0.06 : 0.16), m: M.paint }];
      if (k === 'base') parts.push({ geo: merge([-1, 1].flatMap((sx) => [-1, 1].map((sz) => B(0.42, 0.05, 0.42, sx * half, 0.025, sz * half)))), m: M.steel });
      if (k === 'mast') parts.push({ geo: mastLadderGeo(h), m: M.steel });
      // four top lugs (hung from the introduction trolley, see CAGE)
      if (k === 'mast') parts.push({ geo: merge([-1, 1].flatMap((sx) => [-1, 1].map((sz) => B(0.04, 0.16, 0.14, sx * 0.62, h - 0.09, sz * 0.7)))), m: M.steel });
      out = parts;
      break;
    }
    case 'collar': {
      // half collar: back bar at local -x, two arms reaching to the mast centre line at +x (bolted to the other half),
      // rod lugs on the back bar's outer face
      const hw = d.wid / 2, H = COLLAR.h, arm = COLLAR.half - COLLAR.inner;
      out = [
        { geo: merge([
          B(0.3, H, d.len, -hw + 0.15, H / 2, 0),
          B(d.wid - 0.3, H, arm, 0.15, H / 2, COLLAR.half - arm / 2),
          B(d.wid - 0.3, H, arm, 0.15, H / 2, -(COLLAR.half - arm / 2)),
        ]), m: M.paint },
        { geo: merge([
          // end flanges and the rod lugs
          // end flanges set 3 cm back from the arm ends (the halves' arm ends meet on the mast centre line)
          B(0.03, H + 0.06, arm + 0.04, hw - 0.045, H / 2, COLLAR.half - arm / 2),
          B(0.03, H + 0.06, arm + 0.04, hw - 0.045, H / 2, -(COLLAR.half - arm / 2)),
          B(0.12, 0.16, 0.04, -hw - 0.06, H / 2, 1.15), B(0.12, 0.16, 0.04, -hw - 0.06, H / 2, -1.15),
        ]), m: M.steel },
      ];
      break;
    }
    case 'rod': {
      const r = ROD_R, y = d.h / 2, e = 0.16;
      out = [
        { geo: new THREE.CylinderGeometry(r, r, L - 2 * e, 10).rotateX(Math.PI / 2).translate(0, y, 0), m: M.galv },
        { geo: merge([B(0.08, d.h, e + 0.02, 0, y, L / 2 - e / 2), B(0.08, d.h, e + 0.02, 0, y, -L / 2 + e / 2),
          new THREE.CylinderGeometry(0.11, 0.11, 0.5, 8).rotateX(Math.PI / 2).translate(0, y, 0)]), m: M.steel },
      ];
      break;
    }
    case 'climb': {
      // internal-climbing steel ring frame: box beams around the mast (zero coplanar corners), inner guide rollers / wedges,
      // corner gussets and top lifting lugs
      const o = CLIMB.frame, i = CLIMB.frameIn, H = CLIMB.frameH, bw = o - i;
      const paint = [
        B(bw, H, 2 * o, -(i + bw / 2), H / 2, 0),
        B(bw, H, 2 * o, i + bw / 2, H / 2, 0),
        B(2 * i - 0.004, H, bw, 0, H / 2, -(i + bw / 2)),
        B(2 * i - 0.004, H, bw, 0, H / 2, i + bw / 2),
      ];
      const steel: THREE.BufferGeometry[] = [];
      for (const s of [-1, 1]) {
        // top lifting ears & seating brackets
        steel.push(B(0.18, 0.10, 0.44, s * (i + bw / 2), H + 0.052, 0));
        steel.push(B(0.44, 0.10, 0.18, 0, H + 0.052, s * (i + bw / 2)));
        // inward steel locking wedges gripping the mast chords (stopping at ±1.115 m, clear of ±1.10 chords)
        for (const t of [-0.72, 0.72]) {
          steel.push(B(0.045, H * 0.65, 0.22, s * (i - 0.024), H * 0.5, t));
          steel.push(B(0.22, H * 0.65, 0.045, t, H * 0.5, s * (i - 0.024)));
        }
      }
      // corner tie pins & stiffening plates
      const galv = [-1, 1].flatMap((sx) => [-1, 1].map((sz) =>
        new THREE.CylinderGeometry(0.042, 0.042, H + 0.10, 8).translate(sx * (i + bw * 0.5), H / 2, sz * (i + bw * 0.5)),
      ));
      out = [
        { geo: merge(paint), m: M.paint },
        { geo: merge(steel), m: M.steel },
        { geo: merge(galv), m: M.galv },
      ];
      break;
    }
    case 'cbeam': {
      // heavy I-beam spanning the slab opening: top/bottom flanges, central web, web stiffeners, end bearing plates & lifting lugs
      const H = d.h, W = d.wid, t = 0.03, webT = 0.036;
      const paint = [
        B(W, t, L, 0, t / 2, 0),
        B(W, t, L, 0, H - t / 2, 0),
        B(webT, H - 2 * t - 0.004, L - 0.004, 0, H / 2, 0),
      ];
      // web stiffener ribs on both sides of the web (stop clear of flanges & web faces)
      const stW = (W - webT) / 2 - 0.012, stH = H - 2 * t - 0.008;
      for (const z of [-L * 0.44, -L * 0.22, 0, L * 0.22, L * 0.44]) {
        for (const sx of [-1, 1]) {
          paint.push(B(stW, stH, 0.022, sx * (webT / 2 + stW / 2 + 0.004), H / 2, z));
        }
      }
      const steel = [
        // end seating pads & lifting lugs
        B(W + 0.04, 0.024, 0.36, 0, 0.012 + t, -L / 2 + 0.22),
        B(W + 0.04, 0.024, 0.36, 0, 0.012 + t, L / 2 - 0.22),
        B(0.06, 0.11, 0.16, 0, H + 0.056, -L * 0.3),
        B(0.06, 0.11, 0.16, 0, H + 0.056, L * 0.3),
      ];
      out = [
        { geo: merge(paint), m: M.paint },
        { geo: merge(steel), m: M.steel },
      ];
      break;
    }
    case 'ballast':
      out = [{ geo: B(d.wid, d.h, d.len, 0, d.h / 2, 0), m: M.concrete }, { geo: merge([B(0.12, 0.1, 0.06, 0, d.h + 0.05, -0.6), B(0.12, 0.1, 0.06, 0, d.h + 0.05, 0.6)]), m: M.steel }];
      break;
    case 'jib': case 'cjib': case 'rcBoom': {
      // a triangular lattice segment lying on its bottom chords
      const hw = d.wid / 2 - 0.08, H = d.h - 0.08, g: THREE.BufferGeometry[] = [];
      const s = 0.12 * (k === 'rcBoom' ? 0.5 : 1);
      g.push(boxBetween(V(-hw, s / 2, -L / 2), V(-hw, s / 2, L / 2), s), boxBetween(V(hw, s / 2, -L / 2), V(hw, s / 2, L / 2), s),
        boxBetween(V(0, H, -L / 2), V(0, H, L / 2), s));
      const step = k === 'rcBoom' ? 1.0 : 2.0;
      for (let z = -L / 2; z < L / 2 - 1e-6; z += step) {
        const z2 = Math.min(L / 2, z + step);
        for (const x of [-hw, hw]) g.push(boxBetween(V(x, s / 2, z), V(0, H, (z + z2) / 2), s * 0.6), boxBetween(V(0, H, (z + z2) / 2), V(x, s / 2, z2), s * 0.6));
        g.push(boxBetween(V(-hw, s / 2, z), V(hw, s / 2, z), s * 0.6));
      }
      out = [{ geo: merge(g), m: M.paint }];
      break;
    }
    case 'cage': {
      // the jacking cage upright (4 corner posts + top/mid/bottom ring beams), matching CAGE.height = 6.6
      const p = 1.3, H = d.h, s = 0.12, g: THREE.BufferGeometry[] = [];
      for (const x of [-p, p]) for (const z of [-p, p]) g.push(B(s, H, s, x, H / 2, z));
      for (const y of [s / 2, H / 2, H - s / 2]) {
        const span = 2 * p - s;
        g.push(B(span, s, s, 0, y, -p), B(s, s, span, p, y, 0), B(s, s, span, -p, y, 0));
        if (y < H / 2) g.push(B(span, s, s, 0, y, p));
      }
      out = [{ geo: merge(g), m: M.paint }];
      break;
    }
    case 'slew':
      out = [
        { geo: merge([new THREE.CylinderGeometry(1.25, 1.25, 0.45, 18).translate(0, 0.225, 0), B(2.4, 0.9, 2.5, 0, 0.9, 0)]), m: M.paint },
        { geo: B(1.4, 1.4, 1.9, 0.5, 2.1, 0.2), m: M.ivory },
      ];
      break;
    case 'hook':
      out = [{ geo: merge([B(1.6, 0.25, 1.3, 0, 1.2, 0), B(0.78, 0.64, 0.57, 0, 0.42, 0)]), m: M.paint },
        { geo: merge([B(0.1, 0.55, 0.1, -0.45, 0.85, 0), B(0.1, 0.55, 0.1, 0.45, 0.85, 0)]), m: M.steel }];
      break;
    case 'rcBase':
      out = [{ geo: merge([B(d.wid, 0.2, d.len, 0, 0.1, 0), B(0.5, d.h - 0.2, 0.5, 0, 0.2 + (d.h - 0.2) / 2, 0.5)]), m: M.paint }];
      break;
    case 'rcPiece':
      out = [{ geo: B(d.wid, d.h, d.len, 0, d.h / 2, 0), m: M.paint }];
      break;
  }
  for (const p of out) { p.geo.computeBoundingSphere(); }
  cache.set(key, out);
  return out;
}

/** A part as a scene object (meshes share the cached geometry). */
export function partObject(k: PartKind, len = 0): THREE.Group {
  const g = new THREE.Group();
  for (const p of partPieces(k, len)) {
    const m = new THREE.Mesh(p.geo, p.m);
    m.castShadow = true; m.receiveShadow = true;
    g.add(m);
  }
  g.userData.part = k;
  return g;
}

/**
 * Lifting points of a part (part frame) for its sling legs: four on its top (two on slender parts), where the
 * legs from the hook eye reach `partSlingRise` above the top.
 */
export function partLugs(k: PartKind, len = 0): THREE.Vector3[] {
  const d = PART[k], L = (k === 'rod' || k === 'jib' || k === 'cjib') && len > 0.5 ? len : d.len;
  const top = k === 'rod' ? d.h : d.h;
  if (k === 'rod' || k === 'cbeam' || k === 'rcBoom' || k === 'jib' || k === 'cjib') return [V(0, top, -L * 0.3), V(0, top, L * 0.3)];
  if (k === 'mast' || k === 'base') return [V(-0.62, top, -0.7), V(0.62, top, -0.7), V(0.62, top, 0.7), V(-0.62, top, 0.7)];
  const a = Math.max(0.15, d.wid / 2 - 0.15), b = Math.max(0.15, L / 2 - 0.15);
  return [V(-a, top, -b), V(a, top, -b), V(a, top, b), V(-a, top, b)];
}
export { partSlingRise };

/**
 * A crane part hanging from a hook, with its sling legs (2 or 4) from the hook eye to the part's lugs. The part hangs
 * `partDrop` below the hook origin, turned to the load yaw and drawn aside by `pull` (tie parts drawn in to their
 * fixing). While the slings go on (rigging) the part is still on its truck or the pad, right below the hook: the legs
 * reach down to where it lies.
 */
export function partHookRig(hook: THREE.Group, cables: THREE.Group, ropeColor = 0xe0bd48) {
  const cargo = new THREE.Group(); cargo.name = 'part_cargo'; hook.add(cargo);
  const legs = new ScreenRopes(ropeColor, 0.044, 4); // one draw call
  legs.mesh.name = 'part_sling'; cables.add(legs.mesh);
  let key = '';
  const eye = new THREE.Vector3(), p = new THREE.Vector3(), slack = new THREE.Vector3();
  const smooth = (t: number) => t * t * (3 - 2 * t);
  return {
    cargo,
    /** The sling legs (2 or 4): which are shown, and between which points. */
    legs,
    /** Part code on the hook (0 = none), in the slings, their length, sling progress, load yaw, pull (m, heading). */
    update(code: number, slingCode: number, len: number, slingT: number, loadYaw: number, pull: number, pullYaw: number, eyeWorld: THREE.Vector3) {
      const k = partOfCode(code), sk = partOfCode(slingCode);
      const kk = `${k ?? ''}:${len.toFixed(2)}`;
      if (kk !== key) {
        key = kk;
        while (cargo.children.length) cargo.remove(cargo.children[0]);
        if (k) cargo.add(partObject(k, len));
      }
      const kind = k ?? sk;
      const drop = kind ? partDrop(kind) : 0;
      const ox = Math.sin(pullYaw) * pull, oz = Math.cos(pullYaw) * pull;
      cargo.visible = !!k;
      cargo.position.set(ox, -drop, oz);
      cargo.rotation.y = loadYaw;
      const on = !!sk && slingT > 0.01;
      eye.copy(eyeWorld);
      const lugs = sk ? partLugs(sk, len) : [];
      for (let i = 0; i < legs.slots; i++) {
        if (!(on && i < lugs.length)) { legs.hide(i); continue; }
        // lug in world: hook origin + pull offset + part frame (yaw) at -drop
        const lg = lugs[i];
        const c = Math.cos(loadYaw), s = Math.sin(loadYaw);
        p.set(hook.position.x + ox + lg.x * c + lg.z * s, hook.position.y - drop + lg.y + 0.02, hook.position.z + oz - lg.x * s + lg.z * c);
        const u = smooth(Math.min(1, Math.max(0, (slingT - i * 0.08) / 0.7)));
        slack.set(eye.x + (p.x - eye.x) * 0.15, eye.y - 0.9, eye.z + (p.z - eye.z) * 0.15);
        legs.set(i, eye, slack.lerp(p, u));
      }
      legs.commit();
    },
  };
}
