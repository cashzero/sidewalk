// Render-logic tests that run headless in Node (no WebGL): procedural noise tiling and the
// tyre-wear layer, including a cross-check against vehicle motion in a real simulation run.
//   npm run rendertest
import { pfbm } from '../src/render/textures.ts';
import { Wear, WR, WW, WH, GAUGE } from '../src/render/wear.ts';
import { LOT } from '../src/sim/config.ts';
import { newGame } from '../src/sim/scenario.ts';
import type { World } from '../src/sim/world.ts';

let failed = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (!ok) failed++;
}
const texel = (wr: Wear, x: number, z: number) => wr.data[Math.floor((z - LOT.z0) * WR) * WW + Math.floor((x - LOT.x0) * WR)];

// ---------------------------------------------------------------- noise tiling
{
  let worst = 0, seam = 0;
  for (let k = 0; k < 2000; k++) {
    const u = (k * 0.6180339) % 1, v = (k * 0.4142135) % 1, f = [2, 3, 4, 8, 16][k % 5];
    const a = pfbm(u, v, f, 4, 11);
    worst = Math.max(worst, Math.abs(a - pfbm(u + 1, v, f, 4, 11)), Math.abs(a - pfbm(u, v + 1, f, 4, 11)));
    seam = Math.max(seam, Math.abs(pfbm(1 - 1e-7, v, f, 4, 11) - pfbm(0, v, f, 4, 11)), Math.abs(pfbm(u, 1 - 1e-7, f, 4, 11) - pfbm(u, 0, f, 4, 11)));
  }
  check('pfbm is periodic over the unit square', worst < 1e-9, `max |f(u)-f(u+1)| = ${worst.toExponential(1)}`);
  check('pfbm has no seam at the texture edge', seam < 1e-4, `max edge jump = ${seam.toExponential(1)}`);
  let lo = 1, hi = 0;
  for (let k = 0; k < 5000; k++) { const n = pfbm((k * 0.137) % 1, (k * 0.291) % 1, 4, 4, 3); lo = Math.min(lo, n); hi = Math.max(hi, n); }
  check('pfbm stays in [0,1] with useful range', lo >= 0 && hi <= 1 && hi - lo > 0.4, `range ${lo.toFixed(2)}..${hi.toFixed(2)}`);
}

// ---------------------------------------------------------------- wear geometry (synthetic vehicle)
type Fake = { id: number; kind: string; x: number; z: number; yaw: number; removed: boolean; active: boolean };
const fakeWorld = (list: Fake[]) => ({ list } as unknown as World);
{
  const wr = new Wear();
  const truck: Fake = { id: 1, kind: 'dumpTruck', x: -30, z: 0, yaw: Math.PI / 2, removed: false, active: true }; // heading +x
  const W = fakeWorld([truck]);
  for (let x = -30; x <= 0; x += 0.25) { truck.x = x; wr.update(W, 0.016); }
  const [half] = GAUGE.dumpTruck!;
  const onTrack = Math.min(texel(wr, -15, half), texel(wr, -15, -half));
  const between = texel(wr, -15, 0), outside = Math.max(texel(wr, -15, half + 1.2), texel(wr, -15, -half - 1.2));
  check('truck leaves two ruts at ±half-gauge', onTrack > 20, `rut value ${onTrack}`);
  check('nothing between or outside the ruts', between === 0 && outside === 0, `between ${between}, outside ${outside}`);
  check('ruts run along the direction of travel', texel(wr, -25, half) > 20 && texel(wr, -5, half) > 20 && texel(wr, -15, 10) === 0);

  const before = wr.data.reduce((s, v) => s + v, 0);
  truck.x = 20; truck.z = 20; wr.update(W, 0.016);           // jump of > 6 m (spawn / teleport)
  check('teleports do not paint a streak', wr.data.reduce((s, v) => s + v, 0) === before && texel(wr, 10, 10) === 0);
  truck.x += 0.1; wr.update(W, 0.016);
  check('standing still / creeping < 0.3 m paints nothing', wr.data.reduce((s, v) => s + v, 0) === before);

  for (let pass = 0; pass < 200; pass++) for (let x = -30; x <= -20; x += 0.25) { truck.x = x; truck.z = 0; wr.update(W, 0.016); }
  check('repeated passes saturate without overflow', wr.data.reduce((m, v) => Math.max(m, v), 0) === 255 && texel(wr, -25, half) === 255);

  wr.clear(-15, half, 1);
  check('clear() wipes wear under cut / filled ground', texel(wr, -15, half) === 0 && texel(wr, -5, half) > 0);

  const out: Fake = { id: 2, kind: 'dumpTruck', x: LOT.x1 + 5, z: 0, yaw: 0, removed: false, active: true };
  const W2 = fakeWorld([out]); const w2 = new Wear();
  for (let z = -10; z < 10; z += 0.25) { out.z = z; w2.update(W2, 0.016); }
  check('vehicles off the lot (city traffic) leave no wear', w2.data.every((v) => v === 0));
}

// ---------------------------------------------------------------- cross-check with a real simulation run
{
  const w = newGame();
  const wr = new Wear();
  const trail: { x: number; z: number }[] = [];
  let moving = 0, aligned = 0;
  const prev = new Map<number, [number, number]>();
  for (let s = 0; s < 20 * 60 * 3; s++) {   // 3 sim minutes of vehicle traffic
    w.step();
    wr.update(w, 0.05);
    for (const e of w.list) {
      if (!GAUGE[e.kind] || e.removed || !e.active) continue;
      if (s % 4 === 0) trail.push({ x: e.x, z: e.z });
      const p = prev.get(e.id);
      if (p) {
        const dx = e.x - p[0], dz = e.z - p[1], d = Math.hypot(dx, dz);
        if (d > 0.05 && d < 2) { moving++; if (Math.abs(dx * Math.cos(e.yaw) - dz * Math.sin(e.yaw)) / d < 0.25) aligned++; }
      }
      prev.set(e.id, [e.x, e.z]);
    }
  }
  check('sim vehicles move along their yaw axis (wear assumes forward = (sin yaw, cos yaw))', aligned / moving > 0.95, `${(100 * aligned / moving).toFixed(1)}% of ${moving} moving samples aligned`);

  // every worn texel must lie near a place a machine actually was
  const grid = new Map<string, boolean>();
  for (const p of trail) grid.set(`${Math.floor(p.x / 2)},${Math.floor(p.z / 2)}`, true);
  const near = (x: number, z: number) => { const gx = Math.floor(x / 2), gz = Math.floor(z / 2); for (let a = -3; a <= 3; a++) for (let b = -3; b <= 3; b++) if (grid.has(`${gx + a},${gz + b}`)) return true; return false; };
  let worn = 0, stray = 0;
  for (let iz = 0; iz < WH; iz++) for (let ix = 0; ix < WW; ix++) {
    if (wr.data[iz * WW + ix] < 30) continue;
    worn++;
    if (!near(LOT.x0 + (ix + 0.5) / WR, LOT.z0 + (iz + 0.5) / WR)) stray++;
  }
  check('real run produces visible wear', worn > 2000, `${worn} worn texels (${(worn / (WR * WR)).toFixed(0)} m²)`);
  check('no wear where no machine has been', stray === 0, `${stray} stray texels`);
}

console.log(failed ? `\n${failed} check(s) FAILED` : '\nall render-logic checks passed');
process.exit(failed ? 1 : 0);
