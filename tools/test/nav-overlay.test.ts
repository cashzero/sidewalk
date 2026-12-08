// Display overlays (top bar): the passability grid, site zones and the selected entity's waypoints.
//   node --experimental-strip-types --no-warnings --test tools/test/nav-overlay.test.ts
import test from 'node:test';
import assert from 'node:assert/strict';
import { greenfield } from './kit.ts';
import { SIM_DT } from '../../src/sim/config.ts';
import { NW, NH, type NavClass } from '../../src/sim/nav.ts';
import type { Vehicle } from '../../src/sim/vehicle.ts';
import type { Worker } from '../../src/sim/agents/worker.ts';
import { NavOverlay, cellKind, fillCells, pathOf, CELL, type GridMode } from '../../src/render/navOverlay.ts';

test('nav.why: says passable exactly where the ground navigation is, and tells blockers, margins and cut faces apart', () => {
  const w = greenfield();
  for (const cls of [0, 1, 2] as NavClass[]) {
    let bad = 0;
    for (let i = 0; i < NW * NH; i++) if ((w.nav.why(i, cls) === 0) !== (w.nav.pass[cls][i] === 1)) bad++;
    assert.equal(bad, 0, `class ${cls}: cells where why() and passable() disagree`);
  }
  const at = (x: number, z: number, cls: NavClass) => { const [cx, cz] = w.nav.cellOf(x, z); return w.nav.why(w.nav.ci(cx, cz), cls); };
  const tc = w.list.find((e) => e.kind === 'towerCrane')!;
  const beside = tc.x - tc.halfL - 1.5;     // west of the base (the crane pad lies to the east)
  assert.equal(at(tc.x, tc.z, 1), 1, 'tower crane base: a blocker for vehicles');
  assert.equal(at(tc.x, tc.z, 0), 1, 'tower crane base: a blocker for people');
  assert.equal(at(beside, tc.z, 1), 3, 'next to the crane base: inside a vehicle\'s margin');
  assert.equal(at(beside, tc.z, 0), 0, 'next to the crane base: people can walk there');
  const pad = w.site.crane.pad!;
  assert.equal(at(pad.x, pad.z, 1), 1, 'crane pad: vehicles keep off the laid-down parts');
  assert.equal(at(pad.x, pad.z, 0), 0, 'crane pad: people walk on it');
  // digging pit C turns its edges into cut faces nobody drives or walks across
  const inPitC = () => { let n = 0; for (let x = 15; x < 43; x++) for (let z = 3; z < 25; z++) if (at(x + 0.5, z + 0.5, 1) === 2) n++; return n; };
  const before = inPitC();
  w.earth.pits.C.predig(w, 1); w.nav.syncTerrain();
  assert.ok(inPitC() > before + 50, `cut-face cells around pit C: ${before} → ${inPitC()}`);
});

test('grid cells: roads, the gate, city streets, blockers, margins and free ground each get their colour', () => {
  const w = greenfield();
  const k = (mode: GridMode, x: number, z: number) => cellKind(w, mode, x, z);
  const tc = w.list.find((e) => e.kind === 'towerCrane')!;
  const beside = tc.x - tc.halfL - 1.5;
  assert.equal(k(1, 22, -46), 'gate', 'site gate');
  assert.equal(k(1, 22, -18), 'road', 'site road R1 / R2');
  assert.equal(k(1, 0, -54), 'city', 'street outside the fence (vehicles)');
  assert.equal(k(3, 0, -54), 'none', 'street outside the fence (people: not part of their grid)');
  assert.equal(k(1, tc.x, tc.z), 'blocked', 'tower crane base');
  assert.equal(k(1, beside, tc.z), 'margin', 'beside the crane base, for a truck');
  assert.equal(k(3, beside, tc.z), 'free', 'beside the crane base, for a worker');
  assert.equal(k(0, 22, -18), 'none', 'grid off');
  // texels carry the colour of their cell kind
  const px = fillCells(w, 1), MW = 208, o = (Math.floor(tc.x - -104) + Math.floor(tc.z - -84) * MW) * 4;
  assert.deepEqual([...px.slice(o, o + 4)], CELL.blocked.rgba, 'crane base texel');
});

test('waypoints of a selected truck: from where it is, along its route, with the locks still to come', () => {
  const w = greenfield();
  const t = w.list.find((e) => e.kind === 'dumpTruck' && (e as Vehicle).zoneId === 'park1') as Vehicle;
  assert.ok(t.plan(w, { zone: 'pitB' }), 'route to pit B');
  const pv = pathOf(w, t)!;
  assert.ok(pv.legs.length >= 2, `legs: ${pv.legs.map((l) => l.kind).join(', ')}`);
  const kinds = new Set(pv.legs.map((l) => l.kind));
  assert.ok(kinds.has('free') && kinds.has('road'), `leaves the bay off the road, then drives the site roads (${[...kinds]})`);
  const first = pv.legs[0].pts, lastLeg = pv.legs[pv.legs.length - 1].pts;
  assert.deepEqual([first[0], first[2]], [t.x, t.z], 'starts at the truck');
  const P = t.route[t.route.length - 1].p;
  assert.deepEqual([lastLeg[lastLeg.length - 3], lastLeg[lastLeg.length - 1]], [P[P.length - 2], P[P.length - 1]], 'ends where the route ends');
  const pending = t.route.flatMap((c) => c.ev).filter((e) => !e.done);
  assert.equal(pv.marks.filter((m) => m.kind === 'acq' || m.kind === 'gate').length, pending.filter((e) => e.acq).length, 'a mark for each lock still to take');
  assert.equal(pv.marks.filter((m) => m.kind === 'rel').length, pending.filter((e) => e.rel).length, 'a mark for each lock still to give back');
  assert.equal(pv.marks.at(-1)!.kind, 'end');
  assert.equal(pv.marks.at(-1)!.text, 'Excavation pit B', 'destination named');
  // driving on: the path shrinks and still starts at the truck
  const len = (v: typeof pv) => { let s = 0; for (const l of v.legs) for (let k = 3; k < l.pts.length; k += 3) s += Math.hypot(l.pts[k] - l.pts[k - 3], l.pts[k + 2] - l.pts[k - 1]); return s; };
  const l0 = len(pv);
  for (let i = 0; i < 20 * 30; i++) t.update(w, SIM_DT);
  const pv2 = pathOf(w, t)!;
  assert.ok(len(pv2) < l0 - 10, `remaining path ${l0.toFixed(0)} → ${len(pv2).toFixed(0)} m`);
  assert.deepEqual([pv2.legs[0].pts[0], pv2.legs[0].pts[2]], [t.x, t.z], 'still starts at the truck');
});

test('waypoints of a selected worker: the walk to the building, the climb and the walk on the floor', () => {
  const w = greenfield();
  const k = w.workers()[0] as Worker;
  const b = w.bmap.A, acc = b.def.access;
  k.mode = 'g'; k.x = 20; k.z = -30; k.active = true;
  assert.ok(k.goTo(w, { mode: 'b', b: 'A', level: b.base + 2, x: acc.x + 3, z: acc.z + 2 }), 'route found');
  const pv = pathOf(w, k)!;
  assert.deepEqual(pv.legs.map((l) => l.kind), ['walk', 'climb', 'floor']);
  const c = pv.legs[1].pts;
  assert.deepEqual([c[0], c[2]], [c[3], c[5]], 'the climb goes straight up');
  assert.ok(Math.abs(c[4] - c[1] - (b.levelY(b.base + 2) - b.levelY(b.base))) < 1e-9, 'by the height of two storeys');
  const lv = pv.marks.find((m) => m.kind === 'level');
  assert.ok(lv && lv.text.endsWith(w.construction.levelName(b, b.base + 2)), `level change marked (${lv?.text})`);
});

test('overlays only read the world: drawing every layer leaves the simulation state untouched', () => {
  const w = greenfield();
  const t = w.list.find((e) => e.kind === 'dumpTruck') as Vehicle;
  t.plan(w, { zone: 'stockpile' });
  const before = w.serialize();
  const o = new NavOverlay();
  o.zones = true; o.path = true;
  for (const g of [1, 2, 3] as GridMode[]) { o.grid = g; o.update(w, t.id, 3, 1); }
  const [grid, zoneLines, , pathLines] = o.group.children;
  assert.ok(grid.visible && zoneLines.visible && pathLines.visible, 'grid, zones and the truck\'s path are drawn');
  assert.equal(w.serialize(), before, 'world state changed by drawing the overlays');
  o.dispose();
});
