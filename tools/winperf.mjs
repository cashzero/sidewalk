// Measure in the Windows-side Edge (native D3D11 ANGLE) via CDP. Isolated temp profile, off-screen window.
// usage: node tools/winperf.mjs '<WindowsTempDir>\\cstr-edge-perf' '?q=high,?q=low' 1600 900
// UNLIMITED=1 lifts the 60 Hz cap (no vsync, no frame-rate limit): the frame rate then shows the real headroom.
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
const edge = '/mnt/c/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const [, , profileDir, queries = '?q=high,?q=medium,?q=low', W = '1600', H = '900'] = process.argv;
const proc = spawn(edge, ['--remote-debugging-port=9333', `--user-data-dir=${profileDir}`, '--no-first-run', '--no-default-browser-check', '--window-position=-3200,-3200', `--window-size=${W},${H}`,
  '--disable-features=CalculateNativeWinOcclusion', '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding',
  ...(process.env.UNLIMITED === '1' ? ['--disable-frame-rate-limit', '--disable-gpu-vsync'] : []), 'about:blank'], { stdio: 'ignore', detached: true });
let browser;
for (let i = 0; i < 40 && !browser; i++) { try { browser = await chromium.connectOverCDP('http://localhost:9333'); } catch { await new Promise((r) => setTimeout(r, 500)); } }
if (!browser) { console.log('could not connect'); process.exit(1); }
const ctx = browser.contexts()[0];
const page = ctx.pages()[0] ?? await ctx.newPage();
await page.setViewportSize({ width: Number(W), height: Number(H) });
for (const q of queries.split(',')) {
  await page.goto(`http://localhost:5173/${q}`, { waitUntil: 'load' });
  await page.waitForTimeout(7000);
  const info = await page.evaluate(() => new Promise((res) => {
    const gl = document.createElement('canvas').getContext('webgl2'); const e = gl?.getExtension('WEBGL_debug_renderer_info');
    const renderer = e ? gl.getParameter(e.UNMASKED_RENDERER_WEBGL) : '?';
    const times = []; let last = performance.now(); const t0 = last;
    const f = () => { const now = performance.now(); times.push(now - last); last = now; if (now - t0 < 5000) { requestAnimationFrame(f); return; }
      times.sort((a, b) => a - b); const avg = times.reduce((a, b) => a + b, 0) / times.length; const p = window.__perf ?? {};
      res({ renderer, fps: +(1000 / avg).toFixed(1), p95ms: +times[Math.floor(times.length * 0.95)].toFixed(1), sim: +(p.sim ?? 0).toFixed(1), update: +(p.update ?? 0).toFixed(1), submit: +(p.submit ?? 0).toFixed(1), calls: Math.round(p.calls ?? 0) }); };
    requestAnimationFrame(f);
  }));
  console.log(q.padEnd(16), JSON.stringify(info));
}
// connectOverCDP's close() only disconnects; ask this (test-only) instance to quit
const cdp = await browser.newBrowserCDPSession();
await cdp.send('Browser.close').catch(() => {});
try { process.kill(-proc.pid); } catch {}
