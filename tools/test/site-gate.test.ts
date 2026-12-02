// The site has one gate (one guard house): every vehicle and every worker comes in and goes out there.
//   node --experimental-strip-types --no-warnings --test tools/test/site-gate.test.ts
import test from 'node:test';
import assert from 'node:assert/strict';
import { newGame, run, fmt } from './kit.ts';
import { LOT, ROAD_W, ROAD_H } from '../../src/sim/config.ts';
import { GATE_TILES, RETIRED_EAST_GATE, tileCx, tileCz, washingOut } from '../../src/sim/layout.ts';
import { World } from '../../src/sim/world.ts';
import { buildStatic } from '../../src/sim/scenario.ts';

const inLot = (x: number, z: number) => x > LOT.x0 && x < LOT.x1 && z > LOT.z0 && z < LOT.z1;
// the opening in the hoarding (posts at ±4.6 m from the gate tile centre); workers may also use the
// pedestrian gate just west of it
const GATE_X = tileCx(GATE_TILES[0].i);
const VEHICLE_OPENING = { x0: GATE_X - 4.6, x1: GATE_X + 4.6 };
const PEDESTRIAN_OPENING = { x0: 14, x1: 17.5 };

test('one gate: the road network leaves the lot only through it', () => {
  assert.equal(GATE_TILES.length, 1, 'one vehicle gate');
  const w = newGame();
  const crossings: string[] = [];
  for (let j = 0; j < ROAD_H; j++) for (let i = 0; i < ROAD_W; i++) {
    if (!w.roads.at(i, j) || !inLot(tileCx(i), tileCz(j))) continue;
    for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const ni = i + di, nj = j + dj;
      if (w.roads.at(ni, nj) && !inLot(tileCx(ni), tileCz(nj))) crossings.push(`[${i},${j}] → [${ni},${nj}]`);
    }
  }
  const g = GATE_TILES[0];
  assert.deepEqual(crossings, [`[${g.i},${g.j + 1}] → [${g.i},${g.j}]`], 'road tiles crossing the site boundary');
});

test('one gate: people and vehicles cross the hoarding only at the gate, and everything leaving is washed', () => {
  const w = newGame();
  const prev = new Map<number, { x: number; z: number; ins: boolean }>();
  const bad: string[] = [];
  const washed = new Set<number>();
  let vIn = 0, vOut = 0, wIn = 0, wOut = 0, unwashed = 0;
  const step = w.step.bind(w);
  w.step = () => {
    step();
    for (const e of w.list) {
      if (e.removed || !e.active || e.kind === 'car' || e.kind === 'towerCrane' || e.kind === 'hoist') { prev.delete(e.id); continue; }
      const worker = e.kind === 'worker';
      if (!worker && washingOut(e.x, e.z, e.yaw, (e as { moveDir?: number }).moveDir ?? 1)) washed.add(e.id);
      const ins = inLot(e.x, e.z), p = prev.get(e.id);
      prev.set(e.id, { x: e.x, z: e.z, ins });
      if (!p || p.ins === ins) continue;
      const x = (p.x + e.x) / 2, z = (p.z + e.z) / 2;
      const atGate = Math.abs(z - LOT.z0) < 1.5 && ((x > VEHICLE_OPENING.x0 && x < VEHICLE_OPENING.x1) || (worker && x > PEDESTRIAN_OPENING.x0 && x < PEDESTRIAN_OPENING.x1));
      if (!atGate && bad.length < 20) bad.push(`${e.name || e.kind} #${e.id} ${ins ? 'entered' : 'left'} the site at (${x.toFixed(1)}, ${z.toFixed(1)})`);
      if (worker) { if (ins) wIn++; else wOut++; }
      else if (ins) { vIn++; washed.delete(e.id); }
      else { vOut++; if (!washed.has(e.id)) unwashed++; washed.delete(e.id); }
    }
  };
  const r = run(w, 14);
  assert.deepEqual(r.violations, [], fmt(r));
  assert.deepEqual(bad, [], 'crossings away from the gate');
  // the run really sees the gate used both ways (deliveries, soil haulage, the shift change)
  assert.ok(vIn >= 5 && vOut >= 5, `vehicles in ${vIn}, out ${vOut}`);
  assert.ok(wIn + wOut >= 5, `workers in ${wIn}, out ${wOut}`);
  assert.equal(unwashed, 0, 'vehicles that left without crossing the wheel wash');
});

test('one gate: an old save with the east gate loads with that gate removed', () => {
  const w = newGame();
  const saved = JSON.parse(w.serialize());
  const at = (i: number, j: number) => j * ROAD_W + i;
  // the layout before the single gate: east gate, its connector to the city road and the site spur
  const [gi, gj] = RETIRED_EAST_GATE.gate;
  for (const [i, j] of RETIRED_EAST_GATE.tiles) saved.roads.kind[at(i, j)] = i === gi && j === gj ? 3 : i === 43 ? 1 : 2;
  const c = new World();
  c.load(JSON.stringify(saved), buildStatic);
  for (const [i, j] of RETIRED_EAST_GATE.tiles) assert.equal(c.roads.at(i, j), 0, `tile [${i},${j}]`);
  assert.equal(c.serialize(), w.serialize(), 'otherwise the same world');
});
