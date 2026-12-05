// One browser/page at a time. Requires npm run dev on :5173.
// GPU=1 uses the native Windows GPU (Edge), or Chromium on other platforms.
import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';

const gpu = process.env.GPU === '1';
const browser = await chromium.launch({
  headless: true,
  ...(process.env.PLAYWRIGHT_EXECUTABLE_PATH ? { executablePath: process.env.PLAYWRIGHT_EXECUTABLE_PATH }
    : process.platform === 'win32' ? { channel: 'msedge' } : {}),
  args: gpu ? ['--use-gl=angle', ...(process.platform === 'win32' ? ['--use-angle=d3d11'] : []), '--ignore-gpu-blocklist']
    : ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
});
const tvUA = 'Mozilla/5.0 (Linux; Android 12; Chromecast GoogleTV) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
const errors = [];
const out = '.work/tv';
const base = process.env.TV_TEST_URL ?? 'http://127.0.0.1:5173';
await mkdir(out, { recursive: true });
let checks = 0;
const check = (value, label) => { assert.ok(value, label); checks++; };
try {
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, userAgent: tvUA });
  const page = await context.newPage();
  page.on('pageerror', (e) => { errors.push(e.message); console.error('pageerror:', e.message); });
  page.setDefaultTimeout(30000);
  const ready = async (query) => {
    await page.goto(base + '/' + query, { timeout: 120000 });
    await page.waitForFunction(() => window.__cstr?.ui && document.querySelector('#loading.done'), null, { timeout: 120000 });
    await page.evaluate(() => { window.__cstr.app.paused = true; });
  };
  const state = () => page.evaluate(() => {
    const { ui, renderer, app } = window.__cstr;
    return { active: document.activeElement?.outerHTML, page: ui.page, pop: ui.pop, sel: ui.sel, hidden: ui.hidden, tool: ui.tool,
      paused: app.paused, quality: renderer.quality, tilt: renderer.tiltOn, x: renderer.rig.target.x, z: renderer.rig.target.z };
  });
  const activeMatches = (selector) => page.evaluate((s) => document.activeElement?.matches(s), selector);
  const top = async (selector) => {
    for (let n = 0; n < 6; n++) { const s = await state(); if (!s.page && !s.pop && !s.sel && !s.hidden && s.tool === 'select' && !await activeMatches('#view')) break; await page.keyboard.press('Escape'); }
    // Return to the left edge using only the remote, then move right.
    for (let n = 0; n < 10 && !await activeMatches('[data-act="drawer"]'); n++) await page.keyboard.press('ArrowLeft');
    for (let n = 0; n < 12 && !await activeMatches(selector); n++) await page.keyboard.press('ArrowRight');
    assert.ok(await activeMatches(selector), `remote reaches ${selector}: ${JSON.stringify(await state())}`);
  };

  await ready('?hour=10'); // UA alone must enable TV mode.
  check(await page.locator('html').evaluate((el) => el.classList.contains('tv')), 'TV UA automatically activates TV mode');
  check((await state()).quality === 'low' && !(await state()).tilt, 'TV defaults to low quality without tilt');
  check(await activeMatches('[data-act="drawer"]'), 'initial focus is visible on menu');
  await page.screenshot({ path: out + '/720-home.png' });
  const stationary = await state();
  await page.keyboard.down('ArrowRight'); await page.waitForTimeout(400); await page.keyboard.up('ArrowRight');
  const afterMenu = await state();
  check(Math.hypot(afterMenu.x - stationary.x, afterMenu.z - stationary.z) < 0.01, 'menu navigation never pans camera');

  await top('[data-speed="0"]');
  await page.keyboard.press('Enter'); check(!(await state()).paused, 'OK toggles pause once');
  await page.waitForTimeout(650);
  check(await activeMatches('[data-speed="0"]'), 'focus survives live clock/button rerenders');
  await page.keyboard.press('Enter'); check((await state()).paused, 'second OK pauses once');

  await top('[data-act="drawer"]'); await page.keyboard.press('Enter');
  check((await state()).page === 'progress' && await activeMatches('#page *'), 'drawer receives focus');
  await page.screenshot({ path: out + '/720-drawer.png' });
  await page.keyboard.press('Escape'); check(!(await state()).page && await activeMatches('[data-act="drawer"]'), 'Back closes drawer and restores menu');

  await top('[data-v="camera"]'); await page.keyboard.press('Enter');
  check(await activeMatches('[data-act="zoom"]'), 'camera popover focuses zoom controls');
  const zoom = await page.evaluate(() => window.__cstr.renderer.rig.zoom);
  await page.keyboard.press('Enter'); await page.waitForTimeout(700);
  check(await page.evaluate((z) => window.__cstr.renderer.rig.zoom < z - 1, zoom), 'remote zoom works');
  await page.keyboard.press('Escape'); check(await activeMatches('#top [data-v="camera"]'), 'Back restores popover opener');

  await top('[data-v="display"]'); await page.keyboard.press('Enter'); await page.keyboard.press('Enter');
  check((await state()).pop === 'floor', 'remote opens floor selection');
  for (let i = 0; i < 12; i++) await page.keyboard.press('ArrowDown');
  check(await page.locator('#pop').evaluate((el) => el.scrollTop > 0), 'D-pad scrolls long floor list');
  await page.keyboard.press('Enter');
  check(await page.evaluate(() => window.__cstr.renderer.cutLevel < 99), 'OK applies selected floor');
  check(await activeMatches('#top [data-v="display"]'), 'floor action restores display opener');
  await page.evaluate(() => { window.__cstr.renderer.cutLevel = 99; });

  await top('[data-act="explore"]'); await page.keyboard.press('Enter');
  check(await activeMatches('#view'), 'Explore gives scene focus');
  const beforePan = await state();
  await page.keyboard.down('ArrowRight'); await page.waitForTimeout(500); await page.keyboard.up('ArrowRight');
  await page.waitForTimeout(500);
  const afterPan = await state();
  check(Math.hypot(afterPan.x - beforePan.x, afterPan.z - beforePan.z) > 1, 'D-pad pans scene in Explore');
  await page.keyboard.press('Escape'); check(await activeMatches('[data-act="drawer"]'), 'Back exits Explore');

  // Center the camera on a real pad, then use the remote's OK to pick at the reticle.
  await top('[data-act="explore"]'); await page.keyboard.press('Enter');
  const store = await page.evaluate(() => {
    const { world, renderer } = window.__cstr;
    const st = Object.values(world.inv.stores).find((s) => s.kind === 'pad');
    renderer.rig.focus(st.x, st.z, 14); return { x: st.x, z: st.z };
  });
  await page.waitForFunction((s) => { const r = window.__cstr.renderer.rig; return Math.hypot(r.target.x - s.x, r.target.z - s.z) < 0.02; }, store);
  await page.keyboard.press('Enter');
  check(!!(await state()).sel && await activeMatches('#card *'), 'OK picks scene object and focuses inspection card');
  await page.screenshot({ path: out + '/720-card.png' });
  await page.keyboard.press('Escape');

  await top('[data-act="drawer"]'); await page.keyboard.press('Enter');
  await page.locator('#tabs [data-page="supply"]').click();
  const slider = page.locator('input[data-reorder]').first();
  await slider.focus();
  const material = await slider.getAttribute('data-reorder');
  const value = Number(await slider.inputValue());
  await page.keyboard.press(value >= 90 ? 'ArrowLeft' : 'ArrowRight');
  const adjusted = Number(await slider.inputValue());
  check(adjusted !== value && await page.evaluate(([m, v]) => Math.abs(window.__cstr.world.settings.reorder[m] * 100 - v) < 0.01, [material, adjusted]), 'D-pad adjusts slider and simulation setting');
  await page.waitForTimeout(400); check(await activeMatches('input[data-reorder]'), 'slider focus survives periodic redraw');
  await page.keyboard.press('ArrowDown'); check(!await activeMatches(`input[data-reorder="${material}"]`), 'Down leaves slider');
  await page.locator('#page [data-tv-scroll="down"]').click();
  check(await page.locator('#page').evaluate((el) => el.scrollTop > 0), 'sticky scroll buttons reach read-only content');

  await page.locator('#tabs [data-page="plan"]').click();
  await page.locator('[data-act="tool"][data-v="road"]').click();
  check((await state()).tool === 'road' && await activeMatches('#view') && !(await state()).page, 'road tool enters reticle mode');
  await page.keyboard.press('Enter');
  check(!(await state()).sel && (await state()).tool === 'road', 'OK applies road tool without accidental selection');
  await page.keyboard.press('Escape');
  check((await state()).tool === 'select' && await activeMatches('[data-act="drawer"]'), 'Back ends construction tool');

  // Reload rebuilds all listeners; media key and OK must still act exactly once.
  await page.evaluate(() => { const { app } = window.__cstr; app.save(); app.load(); app.paused = true; });
  await top('[data-speed="0"]'); await page.keyboard.press('Enter');
  check(!(await state()).paused, 'OK toggles once after loading');
  await page.keyboard.press('MediaPlayPause'); check((await state()).paused, 'media key toggles once after loading');
  check((await state()).quality === 'low', 'TV quality survives loading');
  await page.evaluate(() => window.__cstr.ui.setHidden(true));
  await page.keyboard.press('Enter');
  check(!(await state()).hidden && await activeMatches('[data-act="drawer"]'), 'OK restores hidden UI');
  await page.evaluate(() => { window.__cstr.ui.setHidden(true); window.__cstr.app.load(); });
  check(!await page.locator('#ui').evaluate((el) => el.classList.contains('hidden')) && await activeMatches('[data-act="drawer"]'), 'reload clears stale hidden UI class');

  const consumed = await page.evaluate(() => {
    const e = new KeyboardEvent('keydown', { key: 'BrowserBack', bubbles: true, cancelable: true });
    window.dispatchEvent(e); return e.defaultPrevented;
  });
  check(!consumed, 'root Back remains available to browser');

  for (const viewport of [{ width: 1920, height: 1080 }, { width: 3840, height: 2160 }]) {
    await page.setViewportSize(viewport); await page.waitForTimeout(300);
    const bounds = await page.evaluate(() => {
      const r = document.querySelector('#top').getBoundingClientRect(), c = document.querySelector('#view');
      const controls = [...document.querySelectorAll('#top button')].filter((el) => el.getClientRects().length).map((el) => el.getBoundingClientRect());
      return { safe: r.left >= innerWidth * 0.049 && r.right <= innerWidth * 0.951, fit: controls.every((b) => b.left >= r.left && b.right <= r.right), w: c.width, h: c.height };
    });
    check(bounds.safe && bounds.fit, `${viewport.width}: controls fit overscan-safe area`);
    check(bounds.w <= 1280 && bounds.h <= 720, `${viewport.width}: 3D buffer stays bounded`);
    await page.screenshot({ path: `${out}/${viewport.height}-home.png` });
  }
  const gl = await page.evaluate(() => { const g = window.__cstr.renderer.renderer.getContext(); const e = g.getExtension('WEBGL_debug_renderer_info'); return e ? g.getParameter(e.UNMASKED_RENDERER_WEBGL) : 'unavailable'; });
  console.log('GPU:', gl);

  await page.setViewportSize({ width: 1280, height: 720 });
  await ready('?tv=0&q=low&hour=10');
  check(!await page.locator('html').evaluate((el) => el.classList.contains('tv')), 'tv=0 overrides TV UA');
  check(await page.locator('#speeds button').count() === 6, 'desktop speed controls preserved');
  await page.keyboard.press('Space'); check(!(await state()).paused, 'desktop Space still toggles once');
  await context.close();

  const desktop = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const desktopPage = await desktop.newPage();
  desktopPage.on('pageerror', (e) => errors.push(e.message));
  await desktopPage.goto(base + '/?tv=1&q=low', { timeout: 120000 });
  await desktopPage.waitForFunction(() => window.__cstr?.ui, null, { timeout: 120000 });
  check(await desktopPage.locator('html').evaluate((el) => el.classList.contains('tv')), 'tv=1 works with desktop UA');
  await desktop.close();
  const noGpu = await browser.newContext();
  await noGpu.addInitScript(() => {
    const original = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function(type, ...args) {
      return type === 'webgl2' ? null : original.call(this, type, ...args);
    };
  });
  const unsupported = await noGpu.newPage();
  await unsupported.goto(base + '/?tv=1', { timeout: 120000 });
  await unsupported.locator('#retry').waitFor({ state: 'visible' });
  check(await unsupported.locator('#retry').evaluate((el) => el === document.activeElement), 'unsupported WebGL shows focused retry action');
  await noGpu.close();
  check(errors.length === 0, 'no page errors: ' + errors.join('\n'));
  console.log(`PASS: ${checks} TV/browser checks; screenshots in ${out}`);
} finally { await browser.close(); }
