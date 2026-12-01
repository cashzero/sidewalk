// Screenshot / perf helper.
//   node tools/shot.mjs <url-query> <out.png> [waitMs] [w] [h] [evalJs]
// GPU=1 uses the real GPU through WSLg (an off-screen headed window); otherwise SwiftShader.
import { chromium } from 'playwright';
const [, , query = '', out = 'shot.png', wait = '6000', W = '1600', H = '900', evalJs = ''] = process.argv;
const gpu = process.env.GPU === '1';
const args = gpu
  ? ['--use-gl=angle', '--use-angle=gl', '--ignore-gpu-blocklist', '--window-position=-3200,-3200', `--window-size=${W},${H}`, '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '--disable-background-timer-throttling', ...(process.env.UNLIMITED === '1' ? ['--disable-frame-rate-limit', '--disable-gpu-vsync'] : [])]
  : ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'];
const browser = await chromium.launch({ headless: !gpu, executablePath: process.env.HOME + '/.cache/ms-playwright/chromium-1248/chrome-linux64/chrome', args });
const page = await browser.newPage({ viewport: { width: Number(W), height: Number(H) } });
const logs = [];
page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') logs.push(`[${m.type()}] ${m.text()}`); });
page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}\n${e.stack}`));
await page.goto(`http://localhost:5173/${query}`, { waitUntil: 'load', timeout: 120000 });
await page.waitForTimeout(Number(wait));
if (evalJs) { await page.evaluate(evalJs); await page.waitForTimeout(2500); }
const info = await page.evaluate(() => new Promise((res) => {
  const gl = document.createElement('canvas').getContext('webgl2');
  const e = gl && gl.getExtension('WEBGL_debug_renderer_info');
  const renderer = e ? gl.getParameter(e.UNMASKED_RENDERER_WEBGL) : '?';
  const times = []; let last = performance.now(); const t0 = last;
  window.__peakParts = {}; for (const k in (window.__peak ?? {})) window.__peak[k] = 0;
  const f = () => {
    const now = performance.now(); times.push(now - last); last = now;
    if (now - t0 < 5000) { requestAnimationFrame(f); return; }
    times.sort((a, b) => a - b);
    const avg = times.reduce((a, b) => a + b, 0) / times.length;
    const ri = window.__cstr?.renderer.renderer.info.render;
    const p = window.__perf ?? {};
    res({ peak: Object.fromEntries(Object.entries(window.__peak ?? {}).map(([k, v]) => [k, +v.toFixed(1)])), parts: Object.fromEntries(Object.entries(window.__peakParts ?? {}).map(([k, v]) => [k, +v.toFixed(1)])), renderer, fps: +(1000 / avg).toFixed(1), p95ms: +times[Math.floor(times.length * 0.95)].toFixed(1), sim: +p.sim?.toFixed(2), update: +p.update?.toFixed(2), submit: +p.submit?.toFixed(2), ui: +p.ui?.toFixed(2), calls: Math.round(p.calls), tris: Math.round(p.tris) });
  };
  requestAnimationFrame(f);
}));
console.log(JSON.stringify(info));
await page.screenshot({ path: out, timeout: 180000 });
console.log(logs.slice(0, 30).join('\n'));
await browser.close();
