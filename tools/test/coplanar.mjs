// Z-fighting audit: finds pairs of triangles in the rendered scene that face the same way, lie in the same plane
// (within 1 mm) and overlap with real area, coming from different objects / instances with a different colour.
// Those flicker as the camera moves (the depth test cannot decide between them). Pure geometry, so it runs headless.
//   node tools/test/coplanar.mjs [query] [hours]   (dev server on :5173)
//   audits the scene at load and then every 2 game hours for [hours] (default 6); exit 1 if anything is found
import { chromium } from 'playwright';
const [, , query = '?hour=10&notilt=1', hours0 = '6'] = process.argv;
const hours = Number(hours0);
const browser = await chromium.launch({ executablePath: process.env.HOME + '/.cache/ms-playwright/chromium-1248/chrome-linux64/chrome', args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 900, height: 600 } });
page.on('pageerror', (e) => console.log('pageerror', e.message));
await page.goto('http://localhost:5173/' + query, { waitUntil: 'load', timeout: 180000 });
await page.waitForFunction(() => window.__cstr?.app, null, { timeout: 180000 });
await page.waitForTimeout(2000);
await page.evaluate(() => { window.__cstr.app.paused = true; });

const audit = () => page.evaluate(() => {
  const c = window.__cstr, R = c.renderer, scene = R.scene;
  // bring every view up to date with the world without advancing anything
  R.frame(c.world, 1, 0);
  const EPS_D = 0.001, SHRINK = 0.003, MIN_AREA = 4e-4; // 1 mm plane tolerance, 3 mm edge slack, 2 x 2 cm overlap
  const tris = []; // {k (bucket key), n, d, src, col, name, p:[x,y,z]x3}
  const m4 = new (R.rig.cam.matrixWorld.constructor)(), mi = new (R.rig.cam.matrixWorld.constructor)();
  const V = R.rig.cam.position.constructor;
  const a = new V(), b = new V(), cc = new V(), e1 = new V(), e2 = new V(), nn = new V();
  const colOf = (o, i) => {
    const m = Array.isArray(o.material) ? o.material[0] : o.material;
    let r = m?.color ? m.color.r : 1, g = m?.color ? m.color.g : 1, bl = m?.color ? m.color.b : 1;
    if (o.isInstancedMesh && o.instanceColor) { const ic = o.instanceColor.array; r *= ic[i * 3]; g *= ic[i * 3 + 1]; bl *= ic[i * 3 + 2]; }
    return `${m?.uuid ?? ''}:${r.toFixed(2)},${g.toFixed(2)},${bl.toFixed(2)}`;
  };
  const visibleChain = (o) => { for (let q = o; q; q = q.parent) if (!q.visible) return false; return true; };
  scene.updateMatrixWorld(true);
  scene.traverse((o) => {
    if (!o.isMesh || !visibleChain(o) || !o.layers.test(R.rig.cam.layers)) return;
    const mat = Array.isArray(o.material) ? o.material[0] : o.material;
    if (!mat || mat.visible === false || (mat.transparent && mat.opacity < 0.99) || mat.depthTest === false || mat.depthWrite === false) return;
    const g = o.geometry, pos = g.attributes.position; if (!pos) return;
    const idx = g.index ? g.index.array : null;
    const nTri = (idx ? idx.length : pos.count) / 3;
    const cnt = o.isInstancedMesh ? o.count : 1;
    for (let i = 0; i < cnt; i++) {
      if (o.isInstancedMesh) { mi.fromArray(o.instanceMatrix.array, i * 16); m4.multiplyMatrices(o.matrixWorld, mi); } else m4.copy(o.matrixWorld);
      if (Math.abs(m4.determinant()) < 1e-12) continue;
      const src = o.id * 100000 + i, col = colOf(o, i);
      const chain = []; for (let q = o; q && q !== scene && chain.length < 3; q = q.parent) if (q.name) chain.push(q.name);
      const name = chain.join('<') || o.type;
      for (let t = 0; t < nTri; t++) {
        const i0 = idx ? idx[t * 3] : t * 3, i1 = idx ? idx[t * 3 + 1] : t * 3 + 1, i2 = idx ? idx[t * 3 + 2] : t * 3 + 2;
        a.fromBufferAttribute(pos, i0).applyMatrix4(m4); b.fromBufferAttribute(pos, i1).applyMatrix4(m4); cc.fromBufferAttribute(pos, i2).applyMatrix4(m4);
        e1.subVectors(b, a); e2.subVectors(cc, a); nn.crossVectors(e1, e2);
        const area2 = nn.length(); if (area2 < 2 * MIN_AREA) continue;
        nn.divideScalar(area2);
        if (m4.determinant() < 0) nn.negate();
        // the camera always looks down at 0.25..1.35 rad elevation: a face that can never turn towards it is culled
        const hz = Math.hypot(nn.x, nn.z);
        if (Math.max(hz * Math.cos(0.25) + nn.y * Math.sin(0.25), hz * Math.cos(1.35) + nn.y * Math.sin(1.35)) <= 0.02) continue;
        const d = nn.dot(a);
        tris.push({ nk: `${Math.round(nn.x * 200)},${Math.round(nn.y * 200)},${Math.round(nn.z * 200)}`, n: [nn.x, nn.y, nn.z], d, src, col, name, p: [a.x, a.y, a.z, b.x, b.y, b.z, cc.x, cc.y, cc.z] });
      }
    }
  });
  // bucket by facing + plane offset
  const buckets = new Map();
  for (const t of tris) { const k = t.nk + '|' + Math.floor(t.d / 0.004); let l = buckets.get(k); if (!l) buckets.set(k, (l = [])); l.push(t); }
  // 2D overlap of two coplanar triangles (separating axis on the projected triangles, shrunk by SHRINK)
  const proj = (t) => { const ax = Math.abs(t.n[0]), ay = Math.abs(t.n[1]), az = Math.abs(t.n[2]); const [u, v] = ax >= ay && ax >= az ? [1, 2] : ay >= az ? [0, 2] : [0, 1]; return [[t.p[u], t.p[v]], [t.p[3 + u], t.p[3 + v]], [t.p[6 + u], t.p[6 + v]]]; };
  const shrink = (P) => { const cx = (P[0][0] + P[1][0] + P[2][0]) / 3, cy = (P[0][1] + P[1][1] + P[2][1]) / 3; return P.map(([x, y]) => { const dx = cx - x, dy = cy - y, l = Math.hypot(dx, dy) || 1; return [x + (dx / l) * SHRINK, y + (dy / l) * SHRINK]; }); };
  const sep = (A, B) => {
    for (const P of [A, B]) for (let i = 0; i < 3; i++) {
      const [x0, y0] = P[i], [x1, y1] = P[(i + 1) % 3]; const nx = y1 - y0, ny = x0 - x1;
      let amin = Infinity, amax = -Infinity, bmin = Infinity, bmax = -Infinity;
      for (const [x, y] of A) { const s = x * nx + y * ny; amin = Math.min(amin, s); amax = Math.max(amax, s); }
      for (const [x, y] of B) { const s = x * nx + y * ny; bmin = Math.min(bmin, s); bmax = Math.max(bmax, s); }
      if (amax <= bmin || bmax <= amin) return true;
    }
    return false;
  };
  const found = new Map();
  // within one plane, only triangles sharing a 2 m grid cell (in the plane's projection) are compared
  const CELL = 2;
  const done = new Set();
  for (const [k, l] of buckets) {
    const [nk, di] = k.split('|');
    const near = [...l, ...(buckets.get(nk + '|' + (Number(di) + 1)) ?? [])];
    if (near.length < 2 || new Set(near.map((t) => t.col)).size < 2) continue;
    const P = near.map(proj);
    const grid = new Map(), big = [];
    P.forEach((q, i) => {
      const x0 = Math.floor(Math.min(q[0][0], q[1][0], q[2][0]) / CELL), x1 = Math.floor(Math.max(q[0][0], q[1][0], q[2][0]) / CELL);
      const y0 = Math.floor(Math.min(q[0][1], q[1][1], q[2][1]) / CELL), y1 = Math.floor(Math.max(q[0][1], q[1][1], q[2][1]) / CELL);
      if ((x1 - x0 + 1) * (y1 - y0 + 1) > 400) { big.push(i); return; }
      for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) { const c = x + ',' + y; let g = grid.get(c); if (!g) grid.set(c, (g = [])); g.push(i); }
    });
    const test = (i, j) => {
      if (i === j) return;
      if (i > j) [i, j] = [j, i];
      const A = near[i], B = near[j];
      if (A.src === B.src || A.col === B.col || Math.abs(A.d - B.d) > EPS_D) return;
      // same plane: every vertex of each triangle within 1 mm of the other's plane (d alone is not enough when the
      // quantised normals match but one triangle is slightly tilted, e.g. terrain)
      for (const [S, T] of [[A, B], [B, A]]) for (let v = 0; v < 3; v++) if (Math.abs(S.n[0] * T.p[v * 3] + S.n[1] * T.p[v * 3 + 1] + S.n[2] * T.p[v * 3 + 2] - S.d) > EPS_D) return;
      const key = A.src + ':' + B.src + ':' + i + ':' + j + ':' + k;
      if (done.has(key)) return; done.add(key);
      if (sep(shrink(P[i]), shrink(P[j]))) return;
      const nm = [`${A.name}(${A.col.split(':')[1]})`, `${B.name}(${B.col.split(':')[1]})`].sort().join(' × ');
      const f = found.get(nm) ?? { n: 0, at: [] };
      const fmt = (T) => `[${T.p.map((x) => x.toFixed(2)).join(',')}] ${T.col.split(':')[1]}`;
      f.n++; if (f.at.length < 1) f.at.push(`n=${A.nk}\n      A ${fmt(A)}\n      B ${fmt(B)}`);
      found.set(nm, f);
    };
    for (const g of grid.values()) for (let a2 = 0; a2 < g.length; a2++) for (let b2 = a2 + 1; b2 < g.length; b2++) test(g[a2], g[b2]);
    for (const i of big) for (let j = 0; j < near.length; j++) test(i, j);
  }
  return { tris: tris.length, found: [...found.entries()].sort((x, y) => y[1].n - x[1].n) };
});

let bad = 0;
const step = (h) => page.evaluate((h) => { const w = window.__cstr.world; const n = Math.round(h * 20 * 60 * 4); for (let i = 0; i < n; i++) w.step(); }, h);
for (let t = 0; t <= hours; t += 2) {
  if (t > 0) await step(2);
  const r = await audit();
  const day = await page.evaluate(() => { const c = window.__cstr.world.clock; return `day ${c.day} ${String(Math.floor(c.minOfDay / 60)).padStart(2, '0')}:${String(Math.floor(c.minOfDay % 60)).padStart(2, '0')}`; });
  console.log(`${day}: ${r.tris} triangles, ${r.found.length ? r.found.length + ' coplanar overlaps' : 'no coplanar overlaps'}`);
  for (const [k, f] of r.found) console.log(`  ${k}: ${f.n} tri pairs, e.g. ${f.at.join('\n    ')}`);
  if (r.found.length) bad++;
}
console.log(bad ? 'FAIL' : 'PASS');
await browser.close();
process.exit(bad ? 1 : 0);
