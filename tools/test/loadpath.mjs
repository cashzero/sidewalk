// Browser check of the save → load → reset path: after reloading the world, every input must be
// handled exactly once (pause toggles, panning moves the camera by the same amount as before).
//   node tools/test/loadpath.mjs        (dev server on :5173)
import { chromium } from 'playwright';
const browser = await chromium.launch({ headless: true, executablePath: process.env.HOME + '/.cache/ms-playwright/chromium-1248/chrome-linux64/chrome', args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 960, height: 540 } });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
await page.goto('http://localhost:5173/?q=low', { waitUntil: 'load' });
await page.waitForTimeout(3000);
const probe = async (label) => {
  const p0 = await page.evaluate(() => window.__cstr.app.paused);
  await page.keyboard.press('Space'); await page.waitForTimeout(300);
  const p1 = await page.evaluate(() => window.__cstr.app.paused);
  await page.keyboard.press('Space'); await page.waitForTimeout(300);
  const t0 = await page.evaluate(() => ({ x: window.__cstr.renderer.rig.target.x, z: window.__cstr.renderer.rig.target.z }));
  await page.mouse.move(480, 270); await page.mouse.down(); await page.mouse.move(380, 270, { steps: 5 }); await page.mouse.up();
  await page.waitForTimeout(600);
  const t1 = await page.evaluate(() => ({ x: window.__cstr.renderer.rig.target.x, z: window.__cstr.renderer.rig.target.z }));
  const pan = Math.hypot(t1.x - t0.x, t1.z - t0.z);
  console.log(`${label}: space toggles pause ${p0} → ${p1} ${p1 !== p0 ? 'OK' : 'BROKEN'} | drag pans ${pan.toFixed(2)} m`);
  return { toggled: p1 !== p0, pan };
};
const a = await probe('fresh game');
await page.evaluate(() => { window.__cstr.app.save(); window.__cstr.app.load(); });
await page.waitForTimeout(1500);
const b = await probe('after load');
await page.evaluate(() => window.__cstr.app.reset());
await page.waitForTimeout(1500);
const c = await probe('after reset');
const ok = a.toggled && b.toggled && c.toggled && Math.abs(b.pan - a.pan) < a.pan * 0.25 && Math.abs(c.pan - a.pan) < a.pan * 0.25 && errors.length === 0;
console.log(errors.length ? `page errors: ${errors.slice(0, 5).join(' | ')}` : 'no page errors');
console.log(ok ? 'PASS' : 'FAIL');
await browser.close();
process.exitCode = ok ? 0 : 1;
