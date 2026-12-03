// Environment render probe (Node, no WebGL): builds the static scenery of src/render/environment.ts for a world and
// reports its draw calls, shadow casters and triangles per mesh. Draw calls and triangles do not depend on the GPU,
// so this gives the same numbers as the `env` rows of tools/test/renderbudget.mjs without a browser.
//   node --experimental-strip-types --no-warnings tools/test/envprobe.ts            (table)
//   node --experimental-strip-types --no-warnings tools/test/envprobe.ts --sig out.json   (also dump every triangle)
// The triangle dump (position, facing, effective colour, surface class) is for comparing two versions of the scenery:
// a change that only regroups geometry must leave it identical.
import { writeFileSync } from 'node:fs';
import * as THREE from 'three';
import { Environment } from '../../src/render/environment.ts';
import { newGame } from '../../src/sim/scenario.ts';
import type { World } from '../../src/sim/world.ts';

/** A stand-in for the 2D canvas the procedural textures are painted on: every call is accepted and ignored. */
export function stubCanvasDocument(): () => void {
  const prev = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const ctx = new Proxy({}, {
    get: (_t, k) => k === 'createImageData' ? (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4), width: w, height: h }) : () => undefined,
    set: () => true,
  });
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { createElement: () => ({ width: 0, height: 0, getContext: () => ctx, style: {} }) } });
  return () => { if (prev) Object.defineProperty(globalThis, 'document', prev); else Reflect.deleteProperty(globalThis, 'document'); };
}

export function buildEnvironment(w: World = newGame()): Environment {
  const restore = stubCanvasDocument();
  try { const env = new Environment(); env.build(w); env.group.updateMatrixWorld(true); return env; } finally { restore(); }
}

export interface MeshRow { name: string; draws: number; tris: number; cast: boolean; instances: number; mat: string }
export interface EnvStats { draws: number; shadow: number; tris: number; shadowTris: number; materials: number; rows: MeshRow[] }

const matLabel = (m: THREE.Material) => {
  const s = m as THREE.MeshStandardMaterial;
  if (!s.isMeshStandardMaterial) return m.type;
  return [
    '#' + s.color.getHexString(), 'r' + s.roughness, 'm' + s.metalness, s.map ? 'map:' + (s.map.name || '?') : '', s.vertexColors ? 'vc' : '',
    s.emissive.getHex() ? 'em' : '', s.side === THREE.DoubleSide ? 'double' : s.side === THREE.BackSide ? 'back' : '', s.name,
  ].filter(Boolean).join(' ');
};

/** The same counting rules as renderbudget.mjs: one draw call per material group of every visible mesh. */
export function envStats(root: THREE.Object3D): EnvStats {
  const out: EnvStats = { draws: 0, shadow: 0, tris: 0, shadowTris: 0, materials: 0, rows: [] };
  const mats = new Set<string>();
  root.traverseVisible((c) => {
    const m = c as THREE.Mesh;
    if (!m.isMesh) return;
    const im = c as THREE.InstancedMesh;
    if (im.isInstancedMesh && im.count === 0) return;
    const ms = Array.isArray(m.material) ? m.material : [m.material];
    const g = m.geometry, idx = g.index ? g.index.count : g.attributes.position.count;
    const n = im.isInstancedMesh ? im.count : 1, tris = Math.round((idx / 3) * n);
    out.draws += ms.length; out.tris += tris;
    if (m.castShadow) { out.shadow += ms.length; out.shadowTris += tris; }
    for (const x of ms) mats.add(x.uuid);
    out.rows.push({ name: m.name, draws: ms.length, tris, cast: m.castShadow, instances: im.isInstancedMesh ? im.count : 0, mat: ms.map(matLabel).join(' / ') });
  });
  out.materials = mats.size;
  return out;
}

/**
 * One line per triangle of the scenery in world space: its corners (sorted, mm), the side it is seen from, whether it
 * casts a shadow, its diffuse colour (material colour × vertex colour × instance colour × (1 − metalness), at the
 * centroid) and its texture. Sorted, so two builds that draw the same surfaces give the same list however the
 * triangles are grouped into meshes. Meshes named in `skip` are left out.
 */
export function triangleSignature(root: THREE.Object3D, skip: (m: THREE.Mesh) => boolean = () => false): string[] {
  const out: string[] = [];
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), n = new THREE.Vector3(), e = new THREE.Vector3();
  const im4 = new THREE.Matrix4(), m4 = new THREE.Matrix4(), ic = new THREE.Color();
  const f = (v: number) => (Math.round(v * 1000) / 1000 + 0).toFixed(3);
  root.updateMatrixWorld(true);
  root.traverseVisible((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh || skip(mesh)) return;
    const inst = o as THREE.InstancedMesh;
    const g = mesh.geometry, pos = g.attributes.position, col = g.attributes.color, index = g.index;
    const count = index ? index.count : pos.count;
    const groups = Array.isArray(mesh.material) ? g.groups : [{ start: 0, count, materialIndex: 0 }];
    const copies = inst.isInstancedMesh ? inst.count : 1;
    for (let k = 0; k < copies; k++) {
      m4.copy(mesh.matrixWorld);
      if (inst.isInstancedMesh) { inst.getMatrixAt(k, im4); m4.multiply(im4); }
      const flip = m4.determinant() < 0;
      if (inst.isInstancedMesh && inst.instanceColor) inst.getColorAt(k, ic); else ic.setRGB(1, 1, 1);
      for (const grp of groups) {
        const mt = (Array.isArray(mesh.material) ? mesh.material[grp.materialIndex!] : mesh.material) as THREE.MeshStandardMaterial;
        if (!mt.isMeshStandardMaterial) { out.push(`other ${mt.type}`); continue; }
        const vc = mt.vertexColors && !!col;
        for (let i = grp.start; i < grp.start + grp.count; i += 3) {
          const ia = index ? index.getX(i) : i, ib = index ? index.getX(i + 1) : i + 1, id = index ? index.getX(i + 2) : i + 2;
          a.fromBufferAttribute(pos, ia).applyMatrix4(m4); b.fromBufferAttribute(pos, ib).applyMatrix4(m4); c.fromBufferAttribute(pos, id).applyMatrix4(m4);
          n.subVectors(b, a).cross(e.subVectors(c, a));
          if (n.lengthSq() < 1e-12) continue; // degenerate
          n.normalize();
          if (flip !== (mt.side === THREE.BackSide)) n.negate();
          const facing = mt.side === THREE.DoubleSide ? 'both' : `${f(n.x)},${f(n.y)},${f(n.z)}`;
          const k3 = (1 - mt.metalness) / 3;
          let r = mt.color.r * ic.r, gg = mt.color.g * ic.g, bb = mt.color.b * ic.b;
          if (vc) {
            r *= (col.getX(ia) + col.getX(ib) + col.getX(id)) / 3; gg *= (col.getY(ia) + col.getY(ib) + col.getY(id)) / 3; bb *= (col.getZ(ia) + col.getZ(ib) + col.getZ(id)) / 3;
          }
          const corners = [a, b, c].map((p) => `${f(p.x)},${f(p.y)},${f(p.z)}`).sort().join(' ');
          const em = mt.emissive.getHex() ? ` em#${mt.emissive.getHexString()}` : '';
          out.push(`${corners} | ${facing} | ${mesh.castShadow ? 'cast' : 'nocast'} | ${f(r * k3 * 3)},${f(gg * k3 * 3)},${f(bb * k3 * 3)} | ${mt.map?.name ?? ''}${em}`);
        }
      }
    }
  });
  return out.sort();
}

if (import.meta.main) {
  const env = buildEnvironment();
  const s = envStats(env.group);
  for (const r of [...s.rows].sort((x, y) => y.tris - x.tris)) {
    console.log(`${String(r.draws).padStart(3)} ${String(r.tris).padStart(7)} ${r.cast ? 'cast  ' : 'nocast'} ${r.instances ? ('x' + r.instances).padEnd(5) : '     '} ${r.name.padEnd(18)} ${r.mat}`);
  }
  console.log(`\nenv: ${s.draws} draw calls (${s.shadow} in the shadow pass), ${s.tris} triangles (${s.shadowTris} in the shadow pass), ${s.materials} materials`);
  const at = process.argv.indexOf('--sig');
  if (at > 0) { writeFileSync(process.argv[at + 1], JSON.stringify(triangleSignature(env.group))); console.log('triangles written to ' + process.argv[at + 1]); }
}
