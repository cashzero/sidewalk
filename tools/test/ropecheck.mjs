// Rope width stability: pans the camera in 0.2 px steps and measures how much "ink" (darkening of the background)
// the tower crane's hoist rope leaves per screen row around its middle. A rope drawn as a thin solid cylinder jumps
// between 1 and 2 pixel columns as it moves (looks thick / thin); an anti-aliased ribbon keeps the ink constant.
//   node tools/test/ropecheck.mjs [zoom]     (dev server on :5173, real GPU)
import { chromium } from 'playwright';
const zoom = Number(process.argv[2] ?? 44);
const browser = await chromium.launch({ headless: false, executablePath: process.env.HOME + '/.cache/ms-playwright/chromium-1248/chrome-linux64/chrome', args: ['--use-gl=angle', '--use-angle=gl', '--ignore-gpu-blocklist', '--window-position=-3200,-3200', '--window-size=1400,900'] });
const page = await browser.newPage({ viewport: { width: 1400, height: 900 }, deviceScaleFactor: 1 });
await page.goto('http://localhost:5173/?hour=10&notilt=1', { waitUntil: 'load', timeout: 180000 });
await page.waitForFunction(() => window.__cstr?.app, null, { timeout: 180000 });
await page.waitForTimeout(2000);
await page.evaluate((z) => { const c = window.__cstr; document.querySelector('#ui').style.display = 'none'; c.app.paused = true; c.renderer.rig.focus(2, 6, z); }, zoom);
await page.waitForTimeout(4000);
// MODE=old: draw the ropes the previous way (solid 4-sided cylinders kept >= 1.3 px wide) for comparison
if (process.env.MODE === 'old') await page.evaluate(async () => {
  const T = await import('/node_modules/three/build/three.module.js');
  const R = window.__cstr.renderer, ropes = [];
  R.scene.traverse((o) => { if (o.material?.uniforms?.uA && o.visible) ropes.push(o); });
  const mPerPx = 2 * R.rig.zoom / R.renderer.domElement.height, k = Math.max(1, mPerPx * 1.3 / 0.05);
  for (const o of ropes) {
    const a = o.material.uniforms.uA.value, b = o.material.uniforms.uB.value;
    const g = new T.CylinderGeometry(0.025, 0.025, 1, 4); g.translate(0, 0.5, 0);
    const m = new T.Mesh(g, new T.MeshStandardMaterial({ color: 0x202226, roughness: 0.6, metalness: 0.4 }));
    const d = new T.Vector3(b.x - a.x, b.y - a.y, b.z - a.z);
    m.position.set(a.x, a.y, a.z); m.scale.set(k, d.length(), k); m.quaternion.setFromUnitVectors(new T.Vector3(0, 1, 0), d.normalize());
    o.material.visible = false; m.userData.rope = true; R.scene.add(m);
  }
});
await page.waitForTimeout(500);
// rope mid point on screen
const at = await page.evaluate(() => {
  const R = window.__cstr.renderer; let mid = null;
  R.scene.traverse((o) => { if (!mid && o.material?.uniforms?.uA) { const a = o.material.uniforms.uA.value, b = o.material.uniforms.uB.value; mid = a.clone().add(b).multiplyScalar(0.5); } });
  if (!mid) return null;
  const p = mid.clone().project(R.rig.cam);
  return { x: (p.x + 1) / 2 * 1400, y: (1 - p.y) / 2 * 900 };
});
if (!at) { console.log('no rope found'); process.exit(1); }
// rope pixels only: each step is shot with the ropes shown and hidden; the difference is the rope's own ink per row
const show = (on) => page.evaluate(({ on, old }) => { window.__cstr.renderer.scene.traverse((o) => { if (old ? o.userData.rope : o.material?.uniforms?.uA) { if (old) o.visible = on; else o.material.visible = on; } }); }, { on, old: process.env.MODE === 'old' });
const rowsOf = (png) => page.evaluate(async (u) => {
  const im = new Image(); await new Promise((r) => { im.onload = r; im.src = u; });
  const c = document.createElement('canvas'); c.width = im.width; c.height = im.height; const x = c.getContext('2d'); x.drawImage(im, 0, 0);
  const d = x.getImageData(0, 0, c.width, c.height).data; const rows = [];
  for (let y = 0; y < c.height; y++) { let s = 0; for (let i = 0; i < c.width; i++) { const p = (y * c.width + i) * 4; s += 0.3 * d[p] + 0.59 * d[p + 1] + 0.11 * d[p + 2]; } rows.push(s); }
  return rows;
}, 'data:image/png;base64,' + png.toString('base64'));
const clip = { x: Math.round(at.x) - 15, y: Math.round(at.y) - 30, width: 30, height: 60 };
const all = [];
for (let k = 0; k < 6; k++) {
  await page.evaluate((k) => { const r = window.__cstr.renderer.rig; const b = window.__rb ??= { x: r.target.x, z: r.target.z }; const s = 2 * r.zoom / 900 * 0.2 * k; r.target.set(b.x + Math.cos(r.az) * s, 0, b.z - Math.sin(r.az) * s); r.goalTarget.copy(r.target); }, k);
  await show(true); await page.waitForTimeout(300); const a = await rowsOf(await page.screenshot({ clip }));
  await show(false); await page.waitForTimeout(300); const b = await rowsOf(await page.screenshot({ clip }));
  await show(true);
  all.push(a.map((v, i) => b[i] - v));
}
const flat = all.flat(), mean = flat.reduce((s, x) => s + x, 0) / flat.length;
const sd = Math.sqrt(flat.reduce((s, x) => s + (x - mean) ** 2, 0) / flat.length);
const stepMeans = all.map((r) => r.reduce((s, x) => s + x, 0) / r.length);
console.log(`rope ink per row: mean ${mean.toFixed(0)}, row-to-row / step-to-step variation ${(sd / mean * 100).toFixed(0)} % | per step ${stepMeans.map((x) => x.toFixed(0)).join(' ')}`);
// what the eye sees as "thick / thin": how much each row's ink changes from one step to the next
let dsum = 0, dn = 0;
for (let k = 1; k < all.length; k++) for (let i = 0; i < all[k].length; i++) { dsum += Math.abs(all[k][i] - all[k - 1][i]); dn++; }
const flick = dsum / dn / mean;
console.log(`frame-to-frame change per row: ${(flick * 100).toFixed(0)} % of the rope's ink`);
const ok = flick < 0.15;
console.log(ok ? 'PASS' : 'FAIL');
await browser.close();
process.exit(ok ? 0 : 1);
