import { chromium } from 'playwright';
const browser = await chromium.launch({ headless: false, executablePath: process.env.HOME + '/.cache/ms-playwright/chromium-1248/chrome-linux64/chrome', args: ['--use-gl=angle', '--use-angle=gl', '--ignore-gpu-blocklist', '--window-position=-3200,-3200'] });
const page = await browser.newPage({ viewport: { width: 1200, height: 700 } });
await page.goto('http://localhost:5173/?q=low', { waitUntil: 'load' });
await page.waitForTimeout(5000);
const r = await page.evaluate(() => {
  const R = window.__cstr.renderer;
  const count = (o) => { let n = 0; o.traverseVisible((c) => { if (c.isMesh || c.isPoints || c.isLineSegments) n++; }); return n; };
  const out = { env: count(R.env.group), terrain: 1, stores: count(R.stores.group), workers: count(R.workers.group), effects: count(R.effects.group), buildings: R.buildings.map((b) => count(b.group)) };
  const byKind = {};
  for (const [id, v] of R.views) { byKind[v.kind] = (byKind[v.kind] ?? 0) + count(v.model.root) + (v.model.extra ?? []).reduce((a, x) => a + count(x), 0); }
  out.vehicles = byKind;
  const nv = {}; for (const [id, v] of R.views) nv[v.kind] = (nv[v.kind] ?? 0) + 1;
  out.instances = nv;
  return out;
});
console.log(JSON.stringify(r, null, 0));
await browser.close();
