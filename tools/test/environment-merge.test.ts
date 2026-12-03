// The static scenery (src/render/environment.ts) after merging: few draw calls, colours baked into the vertices
// without changing what is drawn, the city facades in one procedural mesh, and no coplanar faces. Runs in Node:
// draw calls, triangles and geometry do not depend on the GPU (tools/test/envprobe.ts prints the same numbers).
//   node --experimental-strip-types --no-warnings --test tools/test/environment-merge.test.ts
import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import * as THREE from 'three';
import { bakeMetal, bakeRough, box, flattenBaked, mat } from '../../src/render/kit.ts';
import { facadeCols, facadeGeometry, facadeMaterial, patchFacadeShader } from '../../src/render/facade.ts';
import { buildEnvironment, envStats } from './envprobe.ts';
import { coplanarAudit } from './coplanar-audit.mjs';

const tri = (g: THREE.BufferGeometry, t: number) => [0, 1, 2].map((k) => new THREE.Vector3().fromBufferAttribute(g.attributes.position, g.index ? g.index.getX(t * 3 + k) : t * 3 + k));
const facing = (g: THREE.BufferGeometry, t: number) => { const [a, b, c] = tri(g, t); return b.sub(a).cross(c.sub(a)).normalize(); };

test('scenery budget: draw calls and triangles of the environment', () => {
  const env = buildEnvironment();
  const s = envStats(env.group);
  // 232 draw calls and 130,142 triangles before the merge (2026-12-03); the gate guard alone is 17 of what is left
  assert.ok(s.draws <= 42, `environment draw calls ${s.draws} (ceiling 42)`);
  assert.ok(s.shadow <= 35, `environment shadow casters ${s.shadow} (ceiling 35)`);
  // 100,718 after the merge; 143,922 with the outer ring of the city (2026-12-03: 72 more buildings, 160 more trees,
  // 12 more junctions); about 150,000 with the neighbourhood's row houses, shops, supermarket, parks, school, police
  // and fire stations (docs/SCENE.md section 7), inside the scenery's 200,000 of docs/RENDER.md
  assert.ok(s.tris <= 156_000, `environment triangles ${s.tris} (ceiling 156,000)`);
  assert.ok(s.materials <= 40, `environment materials ${s.materials} (ceiling 40)`);
  assert.equal(s.rows.filter((r) => r.draws > 1).length, 0, 'no multi-material mesh is left (one draw call per group)');
});

test('every vertex-coloured mesh of the scenery has its colours, and they are finite', () => {
  const env = buildEnvironment();
  let checked = 0;
  env.group.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh || Array.isArray(m.material) || !(m.material as THREE.MeshStandardMaterial).vertexColors) return;
    const col = m.geometry.attributes.color;
    assert.ok(col, `a mesh with a vertex-coloured material has no colours (it would be drawn black): ${m.name || (m.material as THREE.Material).name || m.uuid}`);
    assert.equal(col.count, m.geometry.attributes.position.count);
    for (let i = 0; i < col.array.length; i++) assert.ok(Number.isFinite(col.array[i]) && col.array[i] >= 0, 'colour component');
    checked++;
  });
  assert.ok(checked >= 8, `vertex-coloured meshes checked: ${checked}`);
});

test('no coplanar overlapping faces of different colours in the scenery (z-fighting)', () => {
  const env = buildEnvironment();
  // the audit still tells merged parts apart
  const merged = env.group.children.filter((c) => (c as THREE.Mesh).geometry?.userData.parts) as THREE.Mesh[];
  assert.ok(merged.length >= 8, `merged scenery meshes: ${merged.length}`);
  for (const m of merged) {
    const parts = m.geometry.userData.parts as { tris: number; col: string }[];
    assert.equal(parts.reduce((n, p) => n + p.tris, 0), m.geometry.attributes.position.count / 3, 'the parts list covers every triangle');
  }
  const cam = new THREE.OrthographicCamera();
  const r = coplanarAudit(env.group, cam);
  assert.ok(r.tris > 20_000, `triangles audited: ${r.tris}`);
  assert.deepEqual(r.found.map(([k, f]) => `${k}: ${f.n} pairs, e.g. ${f.at[0]}`), []);
});

test('the audit does find a coplanar overlap inside one merged mesh', () => {
  const root = new THREE.Group();
  root.add(box(2, 1, 2, mat({ color: 0xff0000 }), { y: 0.5 }), box(1, 1, 1, mat({ color: 0x00ff00 }), { x: 0.2, y: 0.5 })); // same top plane
  flattenBaked(root);
  assert.equal(root.children.length, 1, 'both boxes are in one mesh');
  const r = coplanarAudit(root, new THREE.OrthographicCamera());
  assert.ok(r.found.length > 0, 'the two tops at y = 1 overlap');
});

test('baking: colour × grime goes into the vertices, shininess is rounded, shadows and sides are kept', () => {
  const root = new THREE.Group();
  const red = mat({ color: 0xc03020, rough: 0.6 }), blue = mat({ color: 0x2040c0, rough: 0.45 });
  const steel = mat({ color: 0x8d939a, rough: 0.45, metal: 0.6 }), brushed = mat({ color: 0xd8d8d4, rough: 0.6, metal: 0.4 });
  const tinted = mat({ color: 0x808080, rough: 0.5, vc: true });
  const inside = mat({ color: 0x8f8b84, rough: 0.9, side: THREE.BackSide });
  const lamp = mat({ color: 0xeeeeee, emissive: 0xfff3dc, ei: 0, rough: 0.3 });
  const a = box(1, 1, 1, red, { x: 0 }), b = box(1, 1, 1, blue, { x: 3 }), c = box(1, 1, 1, steel, { x: 6 }), d = box(1, 1, 1, brushed, { x: 9 });
  const e = box(1, 1, 1, tinted, { x: 12 });
  e.geometry = e.geometry.clone().setAttribute('color', new THREE.BufferAttribute(new Float32Array(e.geometry.attributes.position.count * 3).fill(0.5), 3));
  const f = box(1, 1, 1, inside, { x: 15 }), g = box(1, 1, 1, lamp, { x: 18 }), h = box(1, 1, 1, red, { x: 21, shadow: false });
  const named = box(1, 1, 1, red, { x: 24, name: 'keep-me' }), moving = box(1, 1, 1, red, { x: 27 });
  moving.userData.dyn = true;
  root.add(a, b, c, d, e, f, g, h, named, moving);
  flattenBaked(root);

  const meshes = root.children as THREE.Mesh[];
  assert.ok(meshes.includes(named) && meshes.includes(moving), 'named and dynamic meshes keep their identity');
  const merged = meshes.filter((m) => m !== named && m !== moving);
  // the merged mesh that holds the box standing at x
  const of = (x: number) => merged.find((m) => { const pos = m.geometry.attributes.position; for (let i = 0; i < pos.count; i++) if (Math.abs(pos.getX(i) - x) <= 0.5) return true; return false; })!;
  // a, b and the vertex-coloured e share the plain satin class; f (rough, turned over) is another; h does not cast
  assert.equal(of(0), of(3)); assert.equal(of(0), of(12));
  assert.notEqual(of(0), of(15)); assert.notEqual(of(0), of(21));
  assert.equal(of(0).castShadow, true); assert.equal(of(21).castShadow, false);
  assert.equal(of(6), of(9), 'both metals share the metal class');
  // (kept as it is, or as an identical material met earlier: materials with the same parameters are shared)
  const lampMesh = of(18), kept = lampMesh.material as THREE.MeshStandardMaterial;
  assert.ok(kept.emissive.getHex() === 0xfff3dc && kept.color.getHex() === 0xeeeeee && !kept.vertexColors, 'an emissive material is kept as it is');
  for (const m of merged.filter((x) => x !== lampMesh)) {
    const s = m.material as THREE.MeshStandardMaterial;
    assert.equal(s.color.getHex(), 0xffffff); assert.equal(s.vertexColors, true); assert.equal(s.side, THREE.FrontSide);
    assert.ok([0.5, 0.9].includes(s.roughness) && [0, 0.6].includes(s.metalness));
  }
  // the colour seen at a point: vertex colour × (1 − metalness) must equal the original colour × (1 − metalness)
  const diffuseAt = (x: number) => {
    const m = of(x), col = m.geometry.attributes.color, pos = m.geometry.attributes.position, k = 1 - (m.material as THREE.MeshStandardMaterial).metalness;
    for (let i = 0; i < pos.count; i++) if (Math.abs(pos.getX(i) - x) <= 0.5) return [col.getX(i) * k, col.getY(i) * k, col.getZ(i) * k];
    throw new Error('no vertex at ' + x);
  };
  const want = (s: THREE.MeshStandardMaterial, grime = 1) => [s.color.r, s.color.g, s.color.b].map((v) => v * grime * (1 - s.metalness));
  const close = (got: number[], exp: number[], what: string) => got.forEach((v, i) => assert.ok(Math.abs(v - exp[i]) < 1e-6, `${what}: ${got} vs ${exp}`));
  close(diffuseAt(0), want(red), 'red'); close(diffuseAt(3), want(blue), 'blue');
  close(diffuseAt(6), want(steel), 'steel'); close(diffuseAt(9), want(brushed), 'metal 0.4 drawn at 0.6');
  close(diffuseAt(12), want(tinted, 0.5), 'grime × colour');
  assert.equal(bakeRough(0.74), 0.5); assert.equal(bakeRough(0.75), 0.9); assert.equal(bakeMetal(0.3), 0); assert.equal(bakeMetal(0.4), 0.6);
  // the back-sided box is turned over: its faces now wind and point inwards
  const fm = of(15), centre = new THREE.Vector3(15, 0, 0);
  for (let t = 0; t < fm.geometry.attributes.position.count / 3; t++) {
    const [p] = tri(fm.geometry, t), n = facing(fm.geometry, t);
    if (Math.abs(p.x - 15) > 0.5) continue;
    assert.ok(n.dot(p.clone().sub(centre)) < 0, 'triangle of the inside box faces the centre');
    assert.ok(n.dot(new THREE.Vector3().fromBufferAttribute(fm.geometry.attributes.normal, t * 3)) > 0.99, 'normal follows the winding');
  }
});

test('city facades: one quad per wall, facing out, with the window grid the walls used to have', () => {
  const b = { x0: 10, x1: 30.4, z0: -5, z1: 5, h: 16, floors: 5, style: 3, seed: 7 };
  const g = facadeGeometry([b, { ...b, x0: 50, x1: 60, seed: 8 }]);
  assert.equal(g.index!.count / 3, 16, 'two triangles per wall, no roof and no floor');
  for (const name of ['position', 'normal', 'uv', 'facade', 'wall']) assert.equal(g.attributes[name].count, 32, name);
  const centre = new THREE.Vector3(20.2, 8, 0);
  for (let t = 0; t < 8; t++) {
    const n = facing(g, t), [p] = tri(g, t), i = g.index!.getX(t * 3);
    assert.ok(n.dot(p.clone().sub(centre)) > 0, 'wall faces outwards');
    assert.ok(n.distanceTo(new THREE.Vector3().fromBufferAttribute(g.attributes.normal, i)) < 1e-6, 'normal matches the winding');
    assert.ok(Math.abs(n.y) < 1e-9);
    const alongX = Math.abs(n.z) > 0.5;
    assert.deepEqual([0, 1, 2, 3].map((k) => g.attributes.facade.getComponent(i, k)), [facadeCols(alongX ? 20.4 : 10), 5, 3, alongX ? 7 : 507]);
  }
  assert.equal(facadeCols(20.4), 6); assert.equal(facadeCols(3), 2);
  // uv: u to the right and v up as seen from outside (right × up = outward normal)
  for (let q = 0; q < 4; q++) {
    const at = (k: number) => new THREE.Vector3().fromBufferAttribute(g.attributes.position, q * 4 + k);
    const right = at(1).sub(at(0)).normalize(), up = at(3).sub(at(0)).normalize();
    assert.ok(right.cross(up).distanceTo(new THREE.Vector3().fromBufferAttribute(g.attributes.normal, q * 4)) < 1e-6);
    assert.deepEqual([0, 1, 2, 3].map((k) => [g.attributes.uv.getX(q * 4 + k), g.attributes.uv.getY(q * 4 + k)]), [[0, 0], [1, 0], [1, 1], [0, 1]]);
  }
  const bb = new THREE.Box3().setFromBufferAttribute(g.attributes.position as THREE.BufferAttribute);
  assert.deepEqual([bb.min.x, bb.max.x, bb.min.y, bb.max.y, bb.min.z, bb.max.z].map((v) => Math.round(v * 10) / 10), [10, 60, 0, 16, -5, 5]);
});

test('the facade shader patches the standard material of the installed three.js', () => {
  const lib = THREE.ShaderLib.standard;
  const shader = { vertexShader: lib.vertexShader, fragmentShader: lib.fragmentShader };
  patchFacadeShader(shader); // throws when an anchor is missing or ambiguous
  assert.ok(!shader.fragmentShader.includes('#include <map_fragment>') && !shader.fragmentShader.includes('#include <emissivemap_fragment>'));
  for (const name of ['vFacade', 'vWall', 'vFacUv']) {
    assert.ok(shader.vertexShader.includes(`varying ${name.startsWith('vFacUv') ? 'vec2' : name === 'vWall' ? 'vec3' : 'vec4'} ${name};`), `${name} declared in the vertex shader`);
    assert.ok(shader.vertexShader.includes(`${name} = `), `${name} written`);
    assert.ok(shader.fragmentShader.includes(`${name};`), `${name} declared in the fragment shader`);
  }
  // the patch is in the right places: declarations before main(), colour before the lighting, emissive after it is set up
  const fs = shader.fragmentShader, main = fs.indexOf('void main()');
  assert.ok(fs.indexOf('float facHash(') < main && fs.indexOf('float facRect(') < main && fs.indexOf('vec3 facLinear(') < main);
  const lit = fs.indexOf('vec3 facLit = vec3( 0.0 );'), em = fs.indexOf('totalEmissiveRadiance *= facLit;');
  assert.ok(main < fs.indexOf('vec4 diffuseColor') && fs.indexOf('vec4 diffuseColor') < lit && fs.indexOf('vec3 totalEmissiveRadiance = emissive;') < lit);
  assert.ok(lit < em && em < fs.indexOf('#include <lights_physical_fragment>'));
  const vs = shader.vertexShader;
  assert.ok(vs.indexOf('attribute vec4 facade;') < vs.indexOf('void main()') && vs.indexOf('void main()') < vs.indexOf('vFacUv = uv;'));
  // every include that is left exists, and the brackets of the added code balance
  for (const src of [vs, fs]) {
    for (const m of src.matchAll(/#include <(\w+)>/g)) assert.ok(m[1] in THREE.ShaderChunk, `chunk ${m[1]}`);
    for (const [open, shut] of ['()', '{}']) assert.equal(src.split(open).length, src.split(shut).length, `balanced ${open}${shut}`);
  }
  const m = facadeMaterial();
  assert.equal(m.emissiveIntensity, 0, 'dark by day');
  assert.equal(m.customProgramCacheKey(), 'city-facade');
});

test('the scenery has one facade mesh, lit at night through the night materials', () => {
  const env = buildEnvironment();
  const f = env.group.getObjectByName('city-facades') as THREE.Mesh;
  assert.ok(f?.isMesh && f.castShadow && f.receiveShadow);
  assert.equal(f.geometry.index!.count / 3 % 8, 0);
  assert.ok(f.geometry.index!.count / 3 >= 8 * 20, 'at least twenty buildings');
  assert.ok(env.nightMats.some((n) => n.m === f.material), 'the facade material follows the night level');
  // every wall has a roof slab at its top (the roofs are in the merged scenery)
  const pos = f.geometry.attributes.position;
  let top = 0; for (let i = 0; i < pos.count; i++) top = Math.max(top, pos.getY(i));
  // the office towers in the far corner are the tallest: 20 storeys of 3.6 m
  assert.ok(top > 9 && top < 80, `tallest neighbour ${top} m`);
});

test('the blocks round the site can be hidden: the streets stay, no draw call is added, and they come back', () => {
  const env = buildEnvironment();
  const meshes: THREE.Mesh[] = [];
  env.group.traverse((o) => { if ((o as THREE.Mesh).isMesh) meshes.push(o as THREE.Mesh); });
  // what is drawn: meshes and triangles (the draw range of a merged mesh, the instance count of an instanced one)
  const drawn = () => {
    let draws = 0, tris = 0;
    for (const m of meshes) {
      if (!m.visible || !m.parent?.visible && m.parent !== env.group) continue;
      const g = m.geometry, n = Math.min(g.drawRange.count, g.index ? g.index.count : g.attributes.position.count) / 3;
      const inst = (m as THREE.InstancedMesh).isInstancedMesh ? (m as THREE.InstancedMesh).count : 1;
      if (n > 0 && inst > 0) { draws++; tris += n * inst; }
    }
    return { draws, tris };
  };
  const all = drawn();
  // the parts left out are all outside the site and its streets' near kerbs: nothing on the site is tagged
  const tailed = meshes.filter((m) => m.geometry.userData.tailStart !== undefined);
  assert.ok(tailed.length >= 4, `merged meshes with neighbourhood parts: ${tailed.length}`);
  for (const m of tailed) {
    const pos = m.geometry.attributes.position, start = m.geometry.userData.tailStart as number;
    for (let i = start; i < pos.count; i++) {
      const x = pos.getX(i), z = pos.getZ(i);
      assert.ok(Math.abs(x) > 69 || Math.abs(z) > 49, `a hidden vertex at (${x.toFixed(1)}, ${z.toFixed(1)}) is on the site`);
    }
  }
  assert.equal(env.cityShown, true);
  env.setCityShown(false);
  const none = drawn();
  assert.equal(env.cityShown, false);
  assert.equal((env.group.getObjectByName('city-facades') as THREE.Mesh).visible, false, 'facades hidden');
  assert.ok(none.draws <= all.draws, `draw calls ${all.draws} -> ${none.draws}`);
  // 149,421 -> 115,981 (2026-12-03): the blocks' contents are about 33,000 triangles; most of what stays is the
  // street trees (about 68,000), with the roads, kerbs, lamps and the site itself
  assert.ok(all.tris - none.tris > 25_000, `triangles drawn ${all.tris} -> ${none.tris}`);
  assert.ok(none.tris > 80_000, `triangles left: ${none.tris}`);
  env.setCityShown(true);
  assert.deepEqual(drawn(), all, 'shown again, exactly as before');
});
