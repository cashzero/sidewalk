// Browser check of worker hover / click picking: pause the sim, put the cursor a few pixels off
// each worker's body, and require the hover tag to name that worker and a click to select it.
// Workers that walked far from where they started are included (instanced bounds go stale).
//   node tools/test/pickcheck.mjs        (dev server on :5173)
import { chromium } from 'playwright';
const browser = await chromium.launch({ headless: true, executablePath: process.env.HOME + '/.cache/ms-playwright/chromium-1248/chrome-linux64/chrome', args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
await page.goto('http://localhost:5173/?q=low&hour=10&notilt=1', { waitUntil: 'load', timeout: 180000 });
await page.waitForFunction(() => window.__cstr?.app, null, { timeout: 180000 });
await page.waitForTimeout(3000);
let ok = 0, bad = [];
for (const zoom of [44, 24]) {
  // let the crews walk around for a while, then freeze
  await page.evaluate((z) => { const c = window.__cstr; c.app.paused = false; c.app.setSpeed(8); c.renderer.rig.focus(-10, 0, z); }, zoom);
  await page.waitForTimeout(2500);
  await page.evaluate(() => { window.__cstr.app.paused = true; });
  // the camera eases toward the new zoom: wait until it has settled before measuring screen positions
  await page.waitForFunction((z) => { const r = window.__cstr?.renderer?.rig; if (!r) return false; return Math.abs(r.zoom - z) < 0.02 && Math.hypot(r.target.x + 10, r.target.z) < 0.01; }, zoom, { timeout: 30000 });
  await page.waitForTimeout(300);
  // on-screen workers that are not hidden behind anything near the cursor point
  const targets = await page.evaluate(() => {
    const { world, renderer } = window.__cstr;
    const c = renderer.renderer.domElement.getBoundingClientRect();
    const out = [];
    const wv = renderer.workers;
    for (let i = 0; i < wv.ids.length; i++) {
      const e = world.ent(wv.ids[i]);
      if (!e || e.inHoist) continue;
      // where the worker is drawn (interpolated between sim steps), which is what the player aims at
      const v = new renderer.rig.cam.position.constructor(wv.pos[i * 3], wv.pos[i * 3 + 1] + 1.0, wv.pos[i * 3 + 2]).project(renderer.rig.cam);
      const sx = c.left + ((v.x + 1) / 2) * c.width, sy = c.top + ((1 - v.y) / 2) * c.height;
      if (sx < 80 || sy < 80 || sx > c.width - 420 || sy > c.height - 200) continue; // clear of the panels
      out.push({ id: e.id, name: e.name, sx, sy });
    }
    return out;
  });
  // skip workers standing close to another worker (ambiguous on purpose)
  const lone = targets.filter((t) => !targets.some((u) => u !== t && Math.hypot(u.sx - t.sx, u.sy - t.sy) < 26));
  for (const t of lone.slice(0, 20)) {
    await page.mouse.move(t.sx + 6, t.sy + 4);
    await page.waitForTimeout(120);
    const tip = await page.evaluate(() => { const el = document.querySelector('#hovertip'); return el.style.display === 'block' ? el.textContent : ''; });
    await page.mouse.click(t.sx + 6, t.sy + 4);
    await page.waitForTimeout(120);
    const sel = await page.evaluate(() => window.__cstr.renderer.selected?.id ?? 0);
    if (tip.startsWith(t.name) && sel === t.id) ok++;
    else {
      const why = await page.evaluate(([x, y, id]) => { const { renderer } = window.__cstr; const wv = renderer.workers; const i = wv.ids.indexOf(id); const v = new renderer.rig.cam.position.constructor(wv.pos[i*3], wv.pos[i*3+1] + 1, wv.pos[i*3+2]).project(renderer.rig.cam); const c = renderer.renderer.domElement.getBoundingClientRect(); return `direct ${JSON.stringify(renderer.pick(x, y, false))} zoom ${renderer.rig.zoom.toFixed(2)} now@${(((v.x + 1) / 2) * c.width).toFixed(0)},${(((1 - v.y) / 2) * c.height).toFixed(0)}`; }, [t.sx + 6, t.sy + 4, t.id]);
      bad.push(`${t.name} @${t.sx.toFixed(0)},${t.sy.toFixed(0)} zoom ${zoom}: tip "${tip}" selected ${sel} (under cursor: ${why})`);
    }
  }
}
console.log(`picked ${ok} / ${ok + bad.length} workers`);
for (const b of bad) console.log('  MISS ' + b);
console.log(errors.length ? 'page errors:\n' + errors.join('\n') : 'no page errors');
await browser.close();
const pass = bad.length === 0 && errors.length === 0 && ok >= 10;
console.log(pass ? 'PASS' : 'FAIL');
process.exit(pass ? 0 : 1);
