// Camera-motion flicker check. Z-fighting and shadow-map shimmer are stable while the camera is still and only show
// when it moves, so a fixed-camera frame diff cannot see them. Here the (orthographic) camera is panned sideways by
// whole pixels: an artefact-free image then just slides by that many pixels, so every pixel that differs from the
// shifted first frame is view-dependent flicker (shadow edges crawling, coplanar faces swapping, AO noise swimming).
//   node tools/test/panflicker.mjs                         (dev server on :5173; checks the standard views, exit 1 on flicker)
//   node tools/test/panflicker.mjs <out> <query> <x,z,zoom> [js tweak]   (one view, writes <out>-0.png and <out>-diff.png)
import { chromium } from 'playwright';
import { writeFileSync } from 'node:fs';
const [, , out0, query = '?hour=10&notilt=1', focus = '', tweak = ''] = process.argv;
// changed pixels allowed per pan step: workers / effects are frozen while paused, so this only absorbs rounding at
// silhouette edges
const LIMIT = 40;
if (!out0) {
  const { execFileSync } = await import('node:child_process');
  let bad = 0;
  const views = [
    ['?hour=10&notilt=1', '-24,12,9'],      // A: south face scaffold lifts at the top slab
    ['?hour=10&notilt=1', '-14,0,9'],       // A: east face, hoist landings
    ['?hour=10&notilt=1', '2,2,50'],        // whole site
    ['?hour=10&notilt=1', '6,-30,14'],      // material yard
    ['?scenario=late&hour=10&notilt=1', '-22,-6,20'],
  ];
  for (const [q, f] of views) {
    const outp = execFileSync(process.execPath, [new URL(import.meta.url).pathname, '/tmp/panflicker-check', q, f], { encoding: 'utf8' });
    const n = outp.match(/changed px per step: ([\d ]+)/)?.[1].trim().split(' ').map(Number) ?? [1e9];
    const worst = Math.max(...n);
    console.log(`${q} @ ${f}: ${worst > LIMIT ? 'FLICKER ' + n.join('/') + ' px' : 'stable (' + n.join('/') + ')'}`);
    if (worst > LIMIT) bad++;
  }
  console.log(bad ? 'FAIL' : 'PASS');
  process.exit(bad ? 1 : 0);
}
const out = out0;
const W = 1400, H = 900;
const browser = await chromium.launch({ headless: false, executablePath: process.env.HOME + '/.cache/ms-playwright/chromium-1248/chrome-linux64/chrome', args: ['--use-gl=angle', '--use-angle=gl', '--ignore-gpu-blocklist', '--window-position=-3200,-3200', `--window-size=${W},${H}`, '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '--disable-background-timer-throttling'] });
const page = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: 1 });
await page.goto('http://localhost:5173/' + query, { waitUntil: 'load', timeout: 120000 });
await page.waitForTimeout(5000);
await page.evaluate((f) => {
  const c = window.__cstr; document.querySelector('#ui').style.display = 'none';
  c.app.paused = true;
  if (f) { const [x, z, zm] = f.split(',').map(Number); c.renderer.rig.focus(x, z, zm); }
}, focus);
await page.evaluate((tw) => { if (tw) eval(tw); }, tweak);
await page.waitForTimeout(4000);
// pin the camera exactly where it eased to, then pan by whole screen pixels along the camera's right vector
const shot = () => page.screenshot({ type: 'png' });
const setPan = (k) => page.evaluate((k) => {
  const r = window.__cstr.renderer.rig;
  const b = window.__pan0 ??= { x: r.target.x, z: r.target.z, zoom: r.zoom, az: r.az, el: r.el };
  const s = (2 * b.zoom) / document.querySelector("canvas").clientHeight;
  const x = b.x + Math.cos(b.az) * k * s, z = b.z - Math.sin(b.az) * k * s;
  r.target.set(x, 0, z); r.goalTarget.set(x, 0, z);
  r.zoom = r.goalZoom = b.zoom; r.az = r.goalAz = b.az; r.el = r.goalEl = b.el;
}, k);
// MODE=sun: camera fixed, the clock advances k sim seconds per step (the sun turns as it does while the sim runs at
// 64x) — only the light moves, so any pixel change is shadow shimmer
const SUN = process.env.MODE === 'sun';
// one step = one frame at 16x (0.067 game minutes); frames are compared with the previous one
const setSun = (k) => page.evaluate((k) => { const w = window.__cstr.world; window.__m0 ??= w.clock.minOfDay; w.clock.minOfDay = window.__m0 + k * 0.067; }, k);
// MODE=zoom: zoom in by 0.2 % per step and compare each frame with the previous one inside the central
// 400 x 300 px, where that zoom moves the geometry by under 0.3 px: what changes there is flicker, not motion
const ZOOM = process.env.MODE === 'zoom';
const setZoom = (k) => page.evaluate((k) => { const r = window.__cstr.renderer.rig; window.__z0 ??= r.zoom; r.zoom = r.goalZoom = window.__z0 / (1 + 0.002 * k); }, k);
const STEPS = SUN || ZOOM ? [0, 1, 2, 3, 4, 5] : [0, 1, 2, 3, 5, 8];
const frames = [];
for (const k of STEPS) { await (SUN ? setSun(k) : ZOOM ? (k === 0 ? setPan(0) : setZoom(k)) : setPan(k)); await page.waitForTimeout(400); frames.push(await shot()); }
writeFileSync(`${out}-0.png`, frames[0]);
const res = await page.evaluate(async ({ urls, steps: steps0, sun, zoom }) => {
  const steps = sun || zoom ? steps0.map(() => 0) : steps0;
  const ref = (i) => (sun || zoom ? i - 1 : 0);
  const load = (u) => new Promise((r) => { const im = new Image(); im.onload = () => r(im); im.src = u; });
  const ims = await Promise.all(urls.map(load));
  const W = ims[0].width, H = ims[0].height;
  const cv = document.createElement('canvas'); cv.width = W; cv.height = H; const cx = cv.getContext('2d');
  const px = ims.map((im) => { cx.drawImage(im, 0, 0); return cx.getImageData(0, 0, W, H).data; });
  const mask = new Uint8Array(W * H); const per = [];
  // camera moved right by k px → the scene slid left: frame k at x equals frame 0 at x + k
  for (let i = 1; i < px.length; i++) {
    const k = steps[i]; let n = 0;
    const [x0, x1, y0, y1] = zoom ? [W / 2 - 200, W / 2 + 200, H / 2 - 150, H / 2 + 150] : [0, W, 0, H];
    for (let y = y0; y < y1; y++) for (let x = x0; x + k < x1; x++) {
      const p = y * W + x, q = p + k;
      const r = px[ref(i)];
      const d = Math.abs(px[i][p*4] - r[q*4]) + Math.abs(px[i][p*4+1] - r[q*4+1]) + Math.abs(px[i][p*4+2] - r[q*4+2]);
      if (d > 30) { n++; mask[q] = 1; }
    }
    per.push(n);
  }
  const cells = {}; for (let p = 0; p < W * H; p++) if (mask[p]) { const k = (Math.floor((p % W) / 50) * 50) + ',' + (Math.floor(p / W / 50) * 50); cells[k] = (cells[k] || 0) + 1; }
  cx.drawImage(ims[0], 0, 0); const id = cx.getImageData(0, 0, W, H); for (let p = 0; p < W * H; p++) if (mask[p]) { id.data[p*4] = 255; id.data[p*4+1] = 0; id.data[p*4+2] = 255; } cx.putImageData(id, 0, 0);
  return { per, hot: Object.entries(cells).sort((a, b) => b[1] - a[1]).slice(0, 10), img: cv.toDataURL('image/png') };
}, { urls: frames.map((b) => 'data:image/png;base64,' + b.toString('base64')), steps: STEPS, sun: SUN, zoom: ZOOM });
console.log('changed px per step:', res.per.join(' '), '| hot cells:', JSON.stringify(res.hot));
writeFileSync(`${out}-diff.png`, Buffer.from(res.img.split(',')[1], 'base64'));
await browser.close();
