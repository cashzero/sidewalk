import { loadLanguage, t as tr } from './i18n/index.ts';
import { buildStatic, scenarioById } from './sim/scenario.ts';
import type { CraneType } from './sim/craneGeometry.ts';
import { World } from './sim/world.ts';
import { SIM_DT } from './sim/config.ts';
import { FramePacer } from './core/framePacer.ts';
import { SceneRenderer } from './render/renderer.ts';
import { UI, type AppCtl } from './ui/ui.ts';
import { isTvMode } from './ui/tv.ts';

const canvas = document.getElementById('view') as HTMLCanvasElement;
const uiRoot = document.getElementById('ui') as HTMLElement;
const params = new URLSearchParams(location.search);
loadLanguage();
document.title = tr('看工地');
document.querySelector('#loading .ld-title')!.textContent = document.title;
document.querySelector('#loading .ld-sub')!.textContent = tr('正在建立工地世界…');
const tv = isTvMode(params, navigator.userAgent);
document.documentElement.classList.toggle('tv', tv);

let world!: World;
let renderer!: SceneRenderer;
let ui!: UI;

const app: AppCtl = {
  speed: Number(params.get('speed') ?? 1),
  reached: NaN,
  paused: false,
  setSpeed(s) { this.speed = s; this.paused = false; },
  togglePause() { this.paused = !this.paused; },
  save() {
    try { localStorage.setItem('cstr-save', world.serialize()); ui.toast(tr('已存檔')); } catch { ui.toast(tr('存檔失敗（瀏覽器儲存空間不可用）')); }
  },
  load() {
    let json: string | null = null;
    try { json = localStorage.getItem('cstr-save'); } catch { /* ignore */ }
    if (!json) { ui.toast(tr('沒有存檔')); return; }
    const w = new World();
    w.load(json, buildStatic);
    start(w);
    ui.toast(tr('已讀取存檔'));
  },
  reset(id, craneType) { start(scenarioById(id).make(Math.floor(Math.random() * 1e9), craneType)); },
};

function start(w: World) {
  world = w;
  // tear down the previous world's UI / camera / renderer listeners before building new ones
  if (ui) ui.dispose();
  if (renderer) renderer.dispose();
  const mobile = !tv && Math.min(window.innerWidth, window.innerHeight) <= 768 && !!window.matchMedia?.('(pointer: coarse)').matches;
  const quality = renderer?.quality ?? (['high', 'medium', 'low'].includes(params.get('q') ?? '') ? params.get('q') as 'high' | 'medium' | 'low' : tv ? 'low' : mobile ? 'medium' : 'high');
  renderer = new SceneRenderer(canvas, world, tv);
  renderer.setQuality(quality);
  if (tv || params.get('notilt')) renderer.tiltOn = false;
  ui = new UI(uiRoot, world, renderer, app, tv);
  ui.update();
  (window as any).__cstr = { world, renderer, ui, app };
}

try {
  const ctParam = params.get('crane');
  const craneType: CraneType | undefined = ctParam === 'free' || ctParam === 'tied' || ctParam === 'climb' ? ctParam : undefined;
  start(scenarioById(params.get('scenario') ?? 'active').make(20261130, craneType));
} catch (error) {
  const loading = document.getElementById('loading')!;
  loading.innerHTML = `<div class="ld-title">${tr('無法顯示工地')}</div><p>${tr('需要支援 WebGL 2 的瀏覽器與圖形加速。請更新電視瀏覽器後重試。')}</p><button class="btn pri" id="retry">${tr('重新載入')}</button>`;
  const ac = new AbortController();
  loading.querySelector('#retry')!.addEventListener('click', () => location.reload(), { signal: ac.signal });
  window.addEventListener('pagehide', () => ac.abort(), { once: true, signal: ac.signal });
  (loading.querySelector('#retry') as HTMLElement).focus();
  throw error;
}
if (params.get('observer')) ui.setObserver(true);
if (params.get('notilt')) renderer.tiltOn = false;
ui.update();
const hh = params.get('hour');
if (hh) {
  // on to that time of day, today only: a time already past leaves the clock where it is (it used to run on to the same
  // time the next day, close to 24 game hours stepped through while loading)
  const target = Number(hh) * 60, day = world.clock.day;
  if (Number.isFinite(target) && world.clock.minOfDay >= target) console.info(`?hour=${hh}: the site is already past that time of day; not run on`);
  else if (Number.isFinite(target)) while (world.clock.day === day && world.clock.minOfDay < target - 1) world.step();
}

let last = performance.now();
// steps per frame within a share of the frame time (docs/PERFORMANCE.md L1): a slow frame never makes the next run more;
// above 16× within what a frame of 1000/30 ms (32×) or 1000/15 ms (64×) has left (R1)
const pacer = new FramePacer();
(window as any).__pacer = pacer;
let uiT = 0;
// lightweight profiler (exponential moving averages, ms)
const perf = { frame: 0, sim: 0, update: 0, submit: 0, ui: 0, calls: 0, tris: 0, steps: 0 };
(window as any).__perf = perf;
const peak: Record<string, number> = {};
(window as any).__peak = peak;
const ema = (k: keyof typeof perf, v: number) => { perf[k] = perf[k] * 0.9 + v * 0.1; if (v > (peak[k] ?? 0)) peak[k] = v; };
function loop(now: number) {
  // rAF timestamps can predate `last` after a long synchronous task (fast-forward, load): never let dt go negative
  const wall = Math.max(0, (now - last) / 1000), dt = Math.min(0.1, wall);
  ema('frame', now - last);
  last = now;
  let t0 = performance.now();
  const tA = t0;
  const skip = world.settings.nightSkip && !world.isWorkTime() ? 8 : 1;
  const n = pacer.frame(wall, app.paused ? 0 : app.speed, skip, () => world.step(), () => performance.now());
  if (!app.paused) ema('steps', n);
  app.reached = pacer.reached;
  let t1 = performance.now(); ema('sim', t1 - t0);
  const simMs = t1 - t0;
  renderer.paused = app.paused;
  renderer.frame(world, Math.min(1, pacer.acc / SIM_DT), dt);
  ema('update', renderer.timings.update); ema('submit', renderer.timings.submit);
  ema('calls', renderer.timings.calls); ema('tris', renderer.timings.tris);
  uiT += dt;
  t0 = performance.now();
  if (uiT > 0.25) { uiT = 0; ui.update(); }
  t1 = performance.now(); ema('ui', t1 - t0);
  // (what the frame took besides the simulation: fast forward gives the simulation the rest of a longer frame, R1)
  pacer.spent(t1 - tA - simMs);
  requestAnimationFrame(loop);
}
requestAnimationFrame(loop);
setTimeout(() => document.getElementById('loading')?.classList.add('done'), 200);
