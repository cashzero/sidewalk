// Render budget check: draw calls per subsystem, shadow casters, materials, shader programs and triangles must stay
// within the ceilings below, and the anti-flicker shader patches (three's PCF noise, N8AO's noise) must still apply.
// Submitting draw calls is the largest single cost of a frame (docs/RENDER.md), so that is the number to watch; the
// triangle ceilings keep the scene from growing past what the frame has room for as the buildings rise. Every view
// of VIEWS is checked against the same ceilings. Counts do not depend on the GPU: runs headless on SwiftShader.
//   node tools/test/renderbudget.mjs            (dev server on :5173; exit 1 over budget or with a patch missing)
//   node tools/test/renderbudget.mjs --json     (also print the raw numbers, for the baseline table in docs/RENDER.md)
import { chromium } from 'playwright';

// Ceilings: the baseline of 2026-12-02 plus headroom for the fleet and the stock on site changing a little. They are
// a ratchet: when a phase of docs/RENDER.md lands, lower them to the new numbers; never raise one without a reason.
// Phase 1 (2026-12-03, scenery merged): env 250 -> 45 (39 measured with tools/test/envprobe.ts, which counts the same
// way without a browser); total, shadow and materials lowered by what the scenery gave up (193, 191 and about 100).
// Phase 3 (2026-12-11, cargo instanced): stores 85 -> 22, total 610 -> 540, shadow 560 -> 500. The yard is one
// instanced mesh per material of each cargo unit (17) and the pads, whatever the number of stores: 15 in both
// scenes. Measured: total 478 (demo) and 525 (late), shadow 438 and 482.
// Tie-downs and slings batched (2026-12-11): vehicles 400 -> 385, total 540 -> 500, shadow 500 -> 460. A truck's
// tie-down bands are two instanced meshes (were 5 meshes a band), a sling's ropes one draw call (were one a rope).
// Measured: vehicles 356 (demo) and 371 (late), total 464 and 483, shadow 427 and 443.
const BUDGET = {
  env: 45, buildings: 45, workers: 30, stores: 22, vehicles: 385, other: 8,
  total: 500, shadow: 460, materials: 225, programs: 62,
};
/**
 * Triangles (main pass, by subsystem; `shadowTris` is what the shadow pass draws again). Unlike the draw-call
 * ceilings these are the design budget of docs/RENDER.md, not a ratchet: about 1 M visible triangles and 1.6 M
 * submitted per frame is what a GTX 1050 Ti class GPU has room for at 60 fps next to everything else.
 */
// 2026-12-03: 50,000 moved from the buildings to the scenery for the neighbourhood's variety (docs/SCENE.md section 7)
const TRIS = { buildings: 450e3, env: 200e3, vehicles: 150e3, workers: 50e3, stores: 30e3, other: 25e3, total: 1000e3, shadowTris: 600e3 };
/** Views: the scenes that are measured, at the default camera. */
const VIEWS = [
  { name: 'demo', query: '?q=high&hour=10&notilt=1' },
  { name: 'late', query: '?scenario=late&q=high&hour=10&notilt=1' },
];
/**
 * Draw calls of one vehicle with its load and slings, by kind (every instance of the kind must be within it). The
 * flatbed's covers a full bed: 19 with the strapped-down load it carries in the late scene (14 the truck, 3 the load,
 * 2 the tie-downs), 20 with the crane parts it carries in the demo scene.
 */
const PER_VEHICLE = {
  towerCrane: 30, hoist: 12, excavator: 30, dumpTruck: 17, loader: 31, bulldozer: 27, roller: 17, pump: 58,
  mobileCrane: 36, forklift: 20, flatbed: 24, mixer: 21, car: 7, pileRig: 40,
};

const W = 1280, H = 800;
const browser = await chromium.launch({ headless: true, executablePath: process.env.HOME + '/.cache/ms-playwright/chromium-1248/chrome-linux64/chrome', args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: W, height: H } });
const errors = [], warnings = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => { if (m.type() === 'warning') warnings.push(m.text()); });
// vehicle models (models/*.glb) still on their way: the counts are not read while any is, or has just arrived
let modelsPending = 0, modelsMoved = 0;
const isModel = (r) => /\/models\/[^?]+\.glb/.test(r.url());
page.on('request', (r) => { if (isModel(r)) { modelsPending++; modelsMoved++; } });
for (const ev of ['requestfinished', 'requestfailed']) page.on(ev, (r) => { if (isModel(r)) { modelsPending--; modelsMoved++; } });

const stats = () => page.evaluate(() => {
  const R = window.__cstr.renderer;
  // one draw call per material group of every visible mesh; an instanced mesh with nothing in it draws nothing
  const st = (roots) => {
    const o = { draws: 0, shadow: 0, tris: 0, shadowTris: 0 };
    for (const r of roots) r.traverseVisible((c) => {
      if (!(c.isMesh || c.isPoints || c.isLineSegments)) return;
      if (c.isInstancedMesh && c.count === 0) return;
      const n = Array.isArray(c.material) ? c.material.length : 1;
      o.draws += n; if (c.castShadow) o.shadow += n;
      if (!c.isMesh) return;
      const g = c.geometry, idx = g.index ? g.index.count : (g.attributes.position?.count ?? 0);
      const t = Math.round((idx / 3) * (c.isInstancedMesh ? c.count : 1));
      o.tris += t; if (c.castShadow) o.shadowTris += t;
    });
    return o;
  };
  const out = {
    env: st([R.env.group]), buildings: st(R.buildings.map((b) => b.group)), workers: st([R.workers.group]), stores: st([R.stores.group]),
    other: st([R.terrain.mesh, R.effects.group]), vehicles: { draws: 0, shadow: 0, tris: 0, shadowTris: 0 }, perVehicle: {}, fleet: {},
  };
  for (const [, v] of R.views) {
    if (!v.model.root.visible) continue;
    const s = st([v.model.root, ...(v.model.extra ?? [])]);
    for (const k of ['draws', 'shadow', 'tris', 'shadowTris']) out.vehicles[k] += s[k];
    out.perVehicle[v.kind] = Math.max(out.perVehicle[v.kind] ?? 0, s.draws);
    out.fleet[v.kind] = (out.fleet[v.kind] ?? 0) + 1;
  }
  const all = st([R.scene]);
  out.total = all.draws; out.shadow = all.shadow; out.tris = all.tris; out.shadowTris = all.shadowTris;
  const mats = new Set();
  R.scene.traverseVisible((c) => { if (c.material) for (const m of [c.material].flat()) mats.add(m.uuid); });
  out.materials = mats.size;
  out.programs = R.renderer.info.programs.length;
  out.textures = R.renderer.info.memory.textures;
  out.frame = R.renderer.info.render.frame; // counts every render call: several a frame
  out.glCallsLastFrame = R.timings.calls; // main pass + shadow pass (every other frame) + post-processing quads
  return out;
});

// ---------------------------------------------------------------- anti-flicker patches (src/render/renderer.ts)
const patchState = () => page.evaluate(() => {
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

// ---------------------------------------------------------------- measure every view
const results = [];
let patches = null, loaded = '';
for (const view of VIEWS) {
  if (view.query !== loaded) {
    await page.goto('http://localhost:5173/' + view.query, { waitUntil: 'load', timeout: 180000 });
    await page.waitForFunction(() => window.__cstr?.app, null, { timeout: 180000 });
    await page.evaluate(() => { window.__cstr.app.paused = true; });
    loaded = view.query;
  }
  // vehicle models load in the background: wait until none is being fetched and the counts have stopped changing
  // since, over three readings in a row with frames drawn between them. On a busy machine a frame can take longer
  // than the 1.5 s between readings: a model that has arrived is only put in place of its stand-in (which draws
  // more) by a later frame, so a reading with no frames since the last one says nothing.
  let s = await stats(), quiet = 0, moved = modelsMoved;
  for (let k = 0; k < 120 && quiet < 3; k++) {
    await page.waitForTimeout(1500);
    const n = await stats();
    if (n.frame - s.frame < 24) { n.frame = s.frame; if (n.total !== s.total) quiet = 0; s = n; continue; }
    const same = n.total === s.total && n.programs === s.programs && n.tris === s.tris && modelsPending === 0 && modelsMoved === moved;
    s = n; moved = modelsMoved;
    quiet = same ? quiet + 1 : 0;
  }
  results.push({ view, s });
  patches ??= await patchState();
}
await browser.close();

// ---------------------------------------------------------------- report
let failed = 0;
const row = (name, v, max) => { const ok = v <= max; if (!ok) failed++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(22)} ${String(v).padStart(8)} / ${String(max).padStart(8)}`); };
const check = (name, ok, detail = '') => { if (!ok) failed++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`); };
const GROUPS = ['env', 'buildings', 'workers', 'stores', 'vehicles', 'other'];
for (const { view, s } of results) {
  console.log(`\n=== ${view.name}  (${view.query})`);
  console.log('draw calls (main pass)      now /   budget');
  for (const k of GROUPS) row(k, s[k].draws, BUDGET[k]);
  row('total', s.total, BUDGET.total);
  row('shadow pass', s.shadow, BUDGET.shadow);
  row('materials', s.materials, BUDGET.materials);
  row('shader programs', s.programs, BUDGET.programs);
  console.log('draw calls per vehicle');
  for (const k of Object.keys(s.perVehicle).sort()) {
    if (PER_VEHICLE[k] === undefined) { check(`${k} has a budget`, false, `add ${k} to PER_VEHICLE (now ${s.perVehicle[k]})`); continue; }
    row(`${k} (x${s.fleet[k]})`, s.perVehicle[k], PER_VEHICLE[k]);
  }
  console.log('triangles');
  for (const k of GROUPS) row(k, s[k].tris, TRIS[k]);
  row('total', s.tris, TRIS.total);
  row('shadow pass', s.shadowTris, TRIS.shadowTris);
  console.log(`textures ${s.textures}, GL draw calls in the last frame ${s.glCallsLastFrame}`);
  if (process.argv.includes('--json')) console.log(JSON.stringify(s));
}
console.log('\nanti-flicker patches');
check('shadow PCF noise patch applied', patches.withShadow > 0 && patches.patched === patches.withShadow && !warnings.some((w) => w.includes('shadow PCF noise patch')), `${patches.patched} of ${patches.withShadow} shadow programs`);
check('N8AO time uniform frozen', patches.aoOn && patches.frozen > 0, `${patches.frozen} of ${patches.quads} quads`);
check('N8AO noise anchored to the scene', patches.anchored > 0 && patches.rawNoise === 0, `${patches.anchored} anchored, ${patches.rawNoise} still reading screen-space noise`);
check('no page errors', errors.length === 0, errors.slice(0, 3).join(' | '));
console.log(failed ? 'FAIL' : 'PASS');
process.exit(failed ? 1 : 0);
