// Site props (skips, sand pile, cable reels, form stacks, pallets, light towers, ...) are solid: people and machines go
// round them, and none stands where vehicles drive.
//   node --experimental-strip-types --no-warnings --test tools/test/props.test.ts
import test from 'node:test';
import assert from 'node:assert/strict';
import { newGame, greenfield, STEPS_PER_HOUR } from './kit.ts';
import { PROPS, propFootprint, initialRoads, initialPads, padRect, tileCx, tileCz, ZONES, type PropDef } from '../../src/sim/layout.ts';
import { TILE } from '../../src/sim/config.ts';
import type { Rect, V2 } from '../../src/core/math.ts';
import { Vehicle } from '../../src/sim/vehicle.ts';

const name = (p: PropDef) => `${p.type} (${p.x}, ${p.z})`;
const solid = PROPS.filter((p) => propFootprint(p).length);
/** Points every 0.25 m over a rectangle. */
function grid(r: Rect): V2[] {
  const out: V2[] = [];
  for (let x = r.x0; x <= r.x1 + 1e-6; x += 0.25) for (let z = r.z0; z <= r.z1 + 1e-6; z += 0.25) out.push({ x: Math.min(x, r.x1), z: Math.min(z, r.z1) });
  return out;
}
const rectDist = (a: Rect, b: Rect) => Math.hypot(Math.max(a.x0 - b.x1, 0, b.x0 - a.x1), Math.max(a.z0 - b.z1, 0, b.z0 - a.z1));
/** Distance from a rectangle to a segment (sampled along it every 0.1 m). */
function segDist(r: Rect, a: V2, b: V2): number {
  const n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.z - a.z) / 0.1));
  let d = Infinity;
  for (let k = 0; k <= n; k++) {
    const x = a.x + (b.x - a.x) * k / n, z = a.z + (b.z - a.z) * k / n;
    d = Math.min(d, Math.hypot(Math.max(r.x0 - x, 0, x - r.x1), Math.max(r.z0 - z, 0, z - r.z1)));
  }
  return d;
}
/** The gate's wheel wash frames and the jersey barriers beside it: they stand by the road through the gate, as a
 *  wheel wash must (not kept off the road tiles). Vehicles turning in and out at the gate keep clear of them (planned
 *  turns, docs/TRAFFIC.md 轉彎規劃; T15). */
const GATE_PROPS = new Set(['wheelWash', 'jersey']);

test('props: every solid prop is a nav blocker for people and vehicles', () => {
  const w = newGame();
  const open: string[] = [];
  for (const p of solid) for (const r of propFootprint(p)) {
    for (const q of grid(r)) for (const cls of [0, 1, 2] as const) {
      if (w.nav.passable(q.x, q.z, cls)) { open.push(`${name(p)} at (${q.x.toFixed(2)}, ${q.z.toFixed(2)}) for class ${cls}`); break; }
    }
  }
  assert.deepEqual(open.slice(0, 10), [], 'prop ground left passable');
});

test('props and yard pads: none stands inside another; the yard pads stand 0.4 m apart, squared to the site', () => {
  // (stacked containers stand on one another on purpose: level v > 0)
  const ground = solid.filter((p) => !p.v);
  const bad: string[] = [];
  for (let i = 0; i < ground.length; i++) for (let j = i + 1; j < ground.length; j++) {
    const d = Math.min(...propFootprint(ground[i]).flatMap((a) => propFootprint(ground[j]).map((b) => rectDist(a, b))));
    const overlap = propFootprint(ground[i]).some((a) => propFootprint(ground[j]).some((b) => a.x0 < b.x1 && b.x0 < a.x1 && a.z0 < b.z1 && b.z0 < a.z1));
    if (overlap) bad.push(`${name(ground[i])} inside ${name(ground[j])} (${d.toFixed(2)})`);
  }
  // loose stacks of stuff (pipes, pallets, form stacks) are laid square to the site, not at odd angles
  for (const p of PROPS) if (['pipeStack', 'pallets', 'formStack', 'cableReel', 'sandPile'].includes(p.type) && Math.abs(Math.sin(2 * p.yaw)) > 1e-6) bad.push(`${name(p)} at an odd angle (${p.yaw})`);
  const pads = initialPads();
  for (const p of pads) if (Math.abs(Math.sin(2 * p.yaw)) > 1e-6) bad.push(`${p.id} at an odd angle (${p.yaw})`);
  for (let i = 0; i < pads.length; i++) for (let j = i + 1; j < pads.length; j++) {
    const d = rectDist(padRect(pads[i], 0), padRect(pads[j], 0));
    if (d < 0.4 - 1e-6) bad.push(`${pads[i].id} ${pads[i].material} (${pads[i].x}) and ${pads[j].id} ${pads[j].material} (${pads[j].x}) ${d.toFixed(2)} m apart`);
  }
  assert.deepEqual(bad, []);
});

test('no machine starts on a yard pad or a prop (demo and empty lot)', () => {
  const bad: string[] = [];
  for (const [label, w] of [['demo', newGame()], ['empty lot', greenfield()]] as const) {
    const rects = [
      ...Object.values(w.inv.stores).filter((s) => s.kind !== 'stage').map((s) => ({ name: s.id, r: padRect(s as never, 0) })),
      ...solid.flatMap((p) => propFootprint(p).map((r) => ({ name: name(p), r }))),
    ];
    for (const v of w.list) {
      if (!(v instanceof Vehicle) || v.removed || !v.active || v.offsite) continue;
      // (its body, sampled every 0.25 m: half length along its heading, half width across)
      const fx = Math.sin(v.yaw), fz = Math.cos(v.yaw);
      const hit = new Set<string>();
      for (let a = -v.rearExtent(); a <= v.halfL + 1e-6; a += 0.25) for (let c = -v.halfW; c <= v.halfW + 1e-6; c += 0.25) {
        const x = v.x + fx * a + fz * c, z = v.z + fz * a - fx * c;
        for (const q of rects) if (x > q.r.x0 && x < q.r.x1 && z > q.r.z0 && z < q.r.z1) hit.add(q.name);
      }
      if (hit.size) bad.push(`${label}: ${v.name} at (${v.x.toFixed(1)}, ${v.z.toFixed(1)}) on ${[...hit].join(', ')}`);
    }
  }
  assert.deepEqual(bad, []);
});

test('props: none stands on a road or in a way into or out of a bay or work area', () => {
  const roads = initialRoads().map((t) => ({ x0: tileCx(t.i) - TILE / 2, z0: tileCz(t.j) - TILE / 2, x1: tileCx(t.i) + TILE / 2, z1: tileCz(t.j) + TILE / 2 }));
  // the widest road vehicle (a mobile crane, 1.3 m half width) beside the way's centre line, and half a metre to spare
  const WAY_CLEAR = 1.3 + 0.5, ROAD_CLEAR = 1.0;
  const bad: string[] = [];
  for (const p of solid) {
    if (GATE_PROPS.has(p.type)) continue;
    for (const r of propFootprint(p)) {
      const dr = Math.min(...roads.map((t) => rectDist(r, t)));
      if (dr < ROAD_CLEAR) bad.push(`${name(p)}: ${dr.toFixed(2)} m from a road tile`);
      for (const z of ZONES) for (const way of [...z.entries, ...z.exits]) for (let k = 1; k < way.pts.length; k++) {
        const d = segDist(r, way.pts[k - 1], way.pts[k]);
        if (d < WAY_CLEAR) { bad.push(`${name(p)}: ${d.toFixed(2)} m from the way in / out of ${z.id}`); break; }
      }
    }
  }
  assert.deepEqual(bad, [], 'props in the way');
});

for (const [scene, make] of [['demo site, B raft pour day', () => newGame()], ['empty lot, site prep and digging', () => greenfield()]] as const)
test(`props: no vehicle drives through one and nobody walks through one (${scene})`, () => {
  const w = make();
  const props = solid.map((p) => ({ p, rs: propFootprint(p) }));
  const inside = (x: number, z: number, m = 0) => props.find((q) => q.rs.some((r) => x > r.x0 - m && x < r.x1 + m && z > r.z0 - m && z < r.z1 + m));
  const hits = new Map<string, string>();
  for (let k = 0; k < 6 * STEPS_PER_HOUR; k++) {
    w.step();
    if (k % 4) continue;
    for (const e of w.list) {
      if (e.removed) continue;
      if (e.kind === 'worker') {
        if (!(e as any).onSite) continue;
        const q = inside(e.x, e.z, 0.15);
        if (q && !hits.has(`${e.kind}#${e.id}`)) hits.set(`${e.kind}#${e.id}`, `${name(q.p)} at (${e.x.toFixed(1)}, ${e.z.toFixed(1)})`);
        continue;
      }
      if (!(e instanceof Vehicle) || !e.active || e.offsite || e.kind === 'towerCrane' || e.kind === 'hoist' || e.kind === 'car') continue;
      const fx = Math.sin(e.yaw), fz = Math.cos(e.yaw);
      for (let f = -e.rearExtent(); f <= e.halfL + 1e-6; f += 0.25) for (let l = -e.halfW; l <= e.halfW + 1e-6; l += 0.25) {
        const q = inside(e.x + fx * f + fz * l, e.z + fz * f - fx * l);
        if (q && !hits.has(`${e.kind}#${e.id}`)) hits.set(`${e.kind}#${e.id}`, `${name(q.p)} at (${e.x.toFixed(1)}, ${e.z.toFixed(1)})`);
      }
    }
  }
  assert.deepEqual([...hits].map(([k, v]) => `${k} through ${v}`).slice(0, 12), [], 'bodies inside props');
});
