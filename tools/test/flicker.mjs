// Flicker check (z-fighting, per-frame noise): with the sim paused and the camera fixed, consecutive frames must
// be pixel-identical. Uses the real GPU through an off-screen WSLg window.
//   node tools/test/flicker.mjs            (dev server on :5173; checks three views, exit 1 on any change)
//   node tools/test/flicker.mjs <out> <query> <x,z,zoom> [js tweak]   (one view, writes <out>-diff.png)
import { chromium } from 'playwright';
import { writeFileSync } from 'node:fs';
const [, , out0, query = '?hour=10&notilt=1', focus = '', tweak = ''] = process.argv;
if (!out0) {
  const { execFileSync } = await import('node:child_process');
  let bad = 0;
  for (const [q, f] of [['?hour=10&notilt=1', '2,2,50'], ['?hour=10&notilt=1', '-38,-14,7'], ['?hour=10&notilt=1', '6,-30,14'], ['?scenario=late&hour=10&notilt=1', '-22,-6,20']]) {
    const outp = execFileSync(process.execPath, [new URL(import.meta.url).pathname, '/tmp/flicker-check', q, f], { encoding: 'utf8' });
    const n = outp.match(/changed px per frame: ([\d ]+)/)?.[1].trim().split(' ').map(Number) ?? [1];
    const total = n.reduce((a, b) => a + b, 0);
    console.log(`${q} @ ${f}: ${total ? 'FLICKER ' + total + ' px' : 'stable'}`);
    if (total) bad++;
  }
  console.log(bad ? 'FAIL' : 'PASS');
  process.exit(bad ? 1 : 0);
}
const out = out0;
const W = 1400, H = 900;
const browser = await chromium.launch({ headless: false, executablePath: process.env.HOME + '/.cache/ms-playwright/chromium-1248/chrome-linux64/chrome', args: ['--use-gl=angle', '--use-angle=gl', '--ignore-gpu-blocklist', '--window-position=-3200,-3200', `--window-size=${W},${H}`, '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '--disable-background-timer-throttling'] });
const page = await browser.newPage({ viewport: { width: W, height: H } });
await page.goto('http://localhost:5173/' + query, { waitUntil: 'load', timeout: 120000 });
await page.waitForTimeout(5000);
await page.evaluate((f) => { const c = window.__cstr; document.querySelector('#ui').style.display = 'none'; if (f) { const [x, z, zm] = f.split(',').map(Number); c.renderer.rig.focus(x, z, zm); } }, focus);
await page.waitForTimeout(3000);
await page.evaluate((tw) => { window.__cstr.app.paused = true; if (tw) eval(tw); }, tweak);
await page.waitForTimeout(1500);
// grab raw frames from the canvas (WebGL drawing buffer via screenshot)
const frames = [];
for (let i = 0; i < 8; i++) { frames.push(await page.screenshot({ type: 'png' })); await page.waitForTimeout(90); }
writeFileSync(`${out}-0.png`, frames[0]);
// pixel diff in the page: any change between frames of a paused, fixed-camera scene is flicker
const res = await page.evaluate(async (urls) => {
  const load = (u) => new Promise((r) => { const im = new Image(); im.onload = () => r(im); im.src = u; });
  const ims = await Promise.all(urls.map(load));
  const W = ims[0].width, H = ims[0].height;
  const cv = document.createElement('canvas'); cv.width = W; cv.height = H; const cx = cv.getContext('2d');
  const px = ims.map((im) => { cx.drawImage(im, 0, 0); return cx.getImageData(0, 0, W, H).data; });
  const mask = new Uint8Array(W * H); const per = [];
  for (let i = 1; i < px.length; i++) { let n = 0; for (let p = 0; p < W * H; p++) { const d = Math.abs(px[i][p*4] - px[i-1][p*4]) + Math.abs(px[i][p*4+1] - px[i-1][p*4+1]) + Math.abs(px[i][p*4+2] - px[i-1][p*4+2]); if (d > 30) { n++; mask[p] = 1; } } per.push(n); }
  const cells = {}; for (let p = 0; p < W * H; p++) if (mask[p]) { const k = (Math.floor((p % W) / 50) * 50) + ',' + (Math.floor(p / W / 50) * 50); cells[k] = (cells[k] || 0) + 1; }
  cx.drawImage(ims[0], 0, 0); const id = cx.getImageData(0, 0, W, H); for (let p = 0; p < W * H; p++) if (mask[p]) { id.data[p*4] = 255; id.data[p*4+1] = 0; id.data[p*4+2] = 255; } cx.putImageData(id, 0, 0);
  return { per, hot: Object.entries(cells).sort((a, b) => b[1] - a[1]).slice(0, 10), img: cv.toDataURL('image/png') };
}, frames.map((b) => 'data:image/png;base64,' + b.toString('base64')));
console.log('changed px per frame:', res.per.join(' '), '| hot cells:', JSON.stringify(res.hot));
writeFileSync(`${out}-diff.png`, Buffer.from(res.img.split(',')[1], 'base64'));
await browser.close();
