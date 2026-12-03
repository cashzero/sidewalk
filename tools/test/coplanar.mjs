// Z-fighting audit: finds pairs of triangles in the rendered scene that face the same way, lie in the same plane
// (within 1 mm) and overlap with real area, coming from different objects / instances with a different colour.
// Those flicker as the camera moves (the depth test cannot decide between them). Pure geometry, so it runs headless.
//   node tools/test/coplanar.mjs [query] [hours]   (dev server on :5173)
//   audits the scene at load and then every 2 game hours for [hours] (default 6); exit 1 if anything is found
import { chromium } from 'playwright';
import { coplanarAudit } from './coplanar-audit.mjs';
const [, , query = '?hour=10&notilt=1', hours0 = '6'] = process.argv;
const hours = Number(hours0);
const browser = await chromium.launch({ executablePath: process.env.HOME + '/.cache/ms-playwright/chromium-1248/chrome-linux64/chrome', args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 900, height: 600 } });
page.on('pageerror', (e) => console.log('pageerror', e.message));
await page.goto('http://localhost:5173/' + query, { waitUntil: 'load', timeout: 180000 });
await page.waitForFunction(() => window.__cstr?.app, null, { timeout: 180000 });
await page.waitForTimeout(2000);
await page.evaluate(() => { window.__cstr.app.paused = true; });

const audit = () => page.evaluate(`(() => {
  const c = window.__cstr, R = c.renderer;
  // bring every view up to date with the world without advancing anything
  R.frame(c.world, 1, 0);
  return (${coplanarAudit})(R.scene, R.rig.cam);
})()`);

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
