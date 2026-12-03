// Render budget check: draw calls per subsystem, shadow casters, materials and shader programs must stay within the
// ceilings below, and the anti-flicker shader patches (three's PCF noise, N8AO's noise) must still apply. The frame
// rate is bound by the number of draw calls, not by triangles or pixels (docs/RENDER.md), so this is the number to
// watch. Counts do not depend on the GPU: runs headless on SwiftShader.
//   node tools/test/renderbudget.mjs            (dev server on :5173; exit 1 over budget or with a patch missing)
//   node tools/test/renderbudget.mjs --json     (also print the raw numbers, for the baseline table in docs/RENDER.md)
import { chromium } from 'playwright';

// Ceilings: the baseline of 2026-12-02 plus headroom for the fleet and the stock on site changing a little. They are
// a ratchet: when a phase of docs/RENDER.md lands, lower them to the new numbers; never raise one without a reason.
const BUDGET = {
  env: 250, buildings: 45, workers: 30, stores: 85, vehicles: 400, other: 8,
  total: 800, shadow: 750, materials: 310, programs: 62,
};
/** Draw calls of one vehicle with its load and slings, by kind (every instance of the kind must be within it). */
const PER_VEHICLE = {
  towerCrane: 30, hoist: 12, excavator: 30, dumpTruck: 17, loader: 31, bulldozer: 27, roller: 17, pump: 58,
  mobileCrane: 36, forklift: 20, flatbed: 28, mixer: 21, car: 7, pileRig: 40,
};

const W = 1280, H = 800;
const browser = await chromium.launch({ headless: true, executablePath: process.env.HOME + '/.cache/ms-playwright/chromium-1248/chrome-linux64/chrome', args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: W, height: H } });
const errors = [], warnings = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => { if (m.type() === 'warning') warnings.push(m.text()); });
await page.goto('http://localhost:5173/?q=high&hour=10&notilt=1', { waitUntil: 'load', timeout: 180000 });
await page.waitForFunction(() => window.__cstr?.app, null, { timeout: 180000 });
await page.evaluate(() => { window.__cstr.app.paused = true; });

const stats = () => page.evaluate(() => {
  const R = window.__cstr.renderer;
  // one draw call per material group of every visible mesh; an instanced mesh with nothing in it draws nothing
  const st = (roots) => {
    const o = { draws: 0, shadow: 0, tris: 0 };
    for (const r of roots) r.traverseVisible((c) => {
      if (!(c.isMesh || c.isPoints || c.isLineSegments)) return;
      if (c.isInstancedMesh && c.count === 0) return;
      const n = Array.isArray(c.material) ? c.material.length : 1;
      o.draws += n; if (c.castShadow) o.shadow += n;
      const g = c.geometry, idx = g.index ? g.index.count : (g.attributes.position?.count ?? 0);
      if (c.isMesh) o.tris += Math.round((idx / 3) * (c.isInstancedMesh ? c.count : 1));
    });
    return o;
  };
  const out = {
    env: st([R.env.group]), buildings: st(R.buildings.map((b) => b.group)), workers: st([R.workers.group]), stores: st([R.stores.group]),
    other: st([R.terrain.mesh, R.effects.group]), vehicles: { draws: 0, shadow: 0, tris: 0 }, perVehicle: {}, fleet: {},
  };
  for (const [, v] of R.views) {
    if (!v.model.root.visible) continue;
    const s = st([v.model.root, ...(v.model.extra ?? [])]);
    for (const k of ['draws', 'shadow', 'tris']) out.vehicles[k] += s[k];
    out.perVehicle[v.kind] = Math.max(out.perVehicle[v.kind] ?? 0, s.draws);
    out.fleet[v.kind] = (out.fleet[v.kind] ?? 0) + 1;
  }
  const all = st([R.scene]);
  out.total = all.draws; out.shadow = all.shadow; out.tris = all.tris;
  const mats = new Set();
  R.scene.traverseVisible((c) => { if (c.material) for (const m of [c.material].flat()) mats.add(m.uuid); });
  out.materials = mats.size;
  out.programs = R.renderer.info.programs.length;
  out.textures = R.renderer.info.memory.textures;
  out.glCallsLastFrame = R.timings.calls; // main pass + shadow pass (every other frame) + post-processing quads
  return out;
});
// vehicle models load in the background: wait until the counts stop changing
let s = await stats();
for (let k = 0; k < 40; k++) {
  await page.waitForTimeout(1500);
  const n = await stats();
  const same = n.total === s.total && n.programs === s.programs;
  s = n;
  if (same && k >= 2) break;
}

// ---------------------------------------------------------------- anti-flicker patches (src/render/renderer.ts)
const patches = await page.evaluate(() => {
  const R = window.__cstr.renderer, gl = R.renderer.getContext();
  // three's PCF shadow noise is re-seeded from the shadow-map texel: the patched line is in every compiled program
  // that receives shadows (the point-light variant further down the chunk keeps the screen-space seed; unused here)
  let withShadow = 0, patched = 0;
  for (const p of R.renderer.info.programs) {
    const src = gl.getShaderSource(p.fragmentShader) ?? '';
    if (!src.includes('interleavedGradientNoise(')) continue;
    withShadow++;
    if (src.includes('floor( shadowCoord.xy * shadowMapSize * 2.0 )')) patched++;
  }
  // N8AO: the 'time' uniform of its quads is pinned and its blue-noise lookup follows the camera pan
  let quads = 0, frozen = 0, anchored = 0, rawNoise = 0;
  for (const k of Object.keys(R.ao).filter((n) => n.endsWith('Quad'))) {
    const mat = R.ao[k]?.material; if (!mat) continue;
    quads++;
    if (mat.uniforms?.time?.frozen) frozen++;
    if (mat.userData.noiseAnchored) anchored++;
    if (mat.fragmentShader?.includes('gl_FragCoord.xy / 128.0')) rawNoise++;
  }
  return { withShadow, patched, quads, frozen, anchored, rawNoise, aoOn: R.ao.enabled };
});
await browser.close();

// ---------------------------------------------------------------- report
let failed = 0;
const row = (name, v, max) => { const ok = v <= max; if (!ok) failed++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(22)} ${String(v).padStart(5)} / ${String(max).padStart(5)}`); };
const check = (name, ok, detail = '') => { if (!ok) failed++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`); };
console.log('draw calls (main pass)   now / budget');
for (const k of ['env', 'buildings', 'workers', 'stores', 'vehicles', 'other']) row(k, s[k].draws, BUDGET[k]);
row('total', s.total, BUDGET.total);
row('shadow pass', s.shadow, BUDGET.shadow);
row('materials', s.materials, BUDGET.materials);
row('shader programs', s.programs, BUDGET.programs);
console.log('draw calls per vehicle');
for (const k of Object.keys(s.perVehicle).sort()) {
  if (PER_VEHICLE[k] === undefined) { check(`${k} has a budget`, false, `add ${k} to PER_VEHICLE (now ${s.perVehicle[k]})`); continue; }
  row(`${k} (x${s.fleet[k]})`, s.perVehicle[k], PER_VEHICLE[k]);
}
console.log(`triangles ${s.tris}, textures ${s.textures}, GL draw calls in the last frame ${s.glCallsLastFrame}`);
check('shadow PCF noise patch applied', patches.withShadow > 0 && patches.patched === patches.withShadow && !warnings.some((w) => w.includes('shadow PCF noise patch')), `${patches.patched} of ${patches.withShadow} shadow programs`);
check('N8AO time uniform frozen', patches.aoOn && patches.frozen > 0, `${patches.frozen} of ${patches.quads} quads`);
check('N8AO noise anchored to the scene', patches.anchored > 0 && patches.rawNoise === 0, `${patches.anchored} anchored, ${patches.rawNoise} still reading screen-space noise`);
check('no page errors', errors.length === 0, errors.slice(0, 3).join(' | '));
if (process.argv.includes('--json')) console.log(JSON.stringify(s));
console.log(failed ? 'FAIL' : 'PASS');
process.exit(failed ? 1 : 0);
