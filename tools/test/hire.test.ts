// Machines come and go physically: hired machines drive in from the map edge, off-hired ones pack up
// where they stand (booms folded, outriggers up) and drive out — no position ever jumps.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { newGame, cmd, STEPS_PER_HOUR } from './kit.ts';
import type { World } from '../../src/sim/world.ts';
import { Vehicle } from '../../src/sim/vehicle.ts';
import { PumpTruck } from '../../src/sim/agents/trucks.ts';
import { MobileCrane } from '../../src/sim/agents/cranes.ts';
import { EDGE_PORTS, tileCx, tileCz } from '../../src/sim/layout.ts';
import { SIM_DT } from '../../src/sim/config.ts';

const KINDS = ['excavator', 'dumpTruck', 'bulldozer', 'loader', 'roller', 'pileRig', 'pump', 'mobileCrane', 'forklift'];
const WN = EDGE_PORTS.find((p) => p.id === 'WN')!;

/** Step the world, recording any per-step jump of a watched vehicle, and where each one disappeared. */
function watch(w: World, ids: Set<number>, steps: number, until?: () => boolean) {
  const jumps: string[] = [], gone = new Map<number, { x: number; z: number; out: number }>();
  const last = new Map<number, { x: number; z: number; seen: boolean }>();
  const moved = new Map<number, number>(); // id -> step at which it first moved while still deployed
  for (let s = 0; s < steps; s++) {
    for (const id of ids) { const e = w.ent(id) as Vehicle | undefined; if (e && !e.removed) last.set(id, { x: e.x, z: e.z, seen: e.active }); }
    w.step();
    for (const id of ids) {
      const e = w.ent(id) as Vehicle | undefined, p = last.get(id);
      if (!p) continue;
      if (!e || e.removed) { if (!gone.has(id)) gone.set(id, { ...p, out: 0 }); continue; }
      const d = Math.hypot(e.x - p.x, e.z - p.z);
      // (not one back from off the map, out of sight there: a truck from tipping off site comes in at the port where it
      // left, on the lane in — DumpTruck.onAssign)
      if (p.seen && d > Math.max(e.maxV, 8) * SIM_DT * 1.6 + 0.05) jumps.push(`${e.name} jumped ${d.toFixed(2)} m at ${w.clock.day}d ${w.clock.minOfDay | 0}min (${e.state})`);
      const out = (e as PumpTruck | MobileCrane).out ?? 0;
      if (e.leaving && out > 0 && d > 0.01 && !moved.has(id)) moved.set(id, s);
    }
    if (until && until()) break;
  }
  return { jumps, gone, movedDeployed: moved };
}

test('hire and off-hire every machine kind: drive in, pack up, drive out, never teleport', () => {
  const w = newGame();
  // work hours, a pour under way so the pump is deployed, the resident mobile crane set up at B
  const ids = new Set<number>();
  for (const k of KINDS) { const e = cmd.rent(w, k); assert.ok(e, `rent ${k}`); ids.add(e!.id); }
  // arrival: every hired machine enters at the map edge and reaches the site without jumping
  const start = new Map([...ids].map((id) => { const e = w.ent(id) as Vehicle; return [id, Math.hypot(e.x - tileCx(WN.i), e.z - tileCz(WN.j))]; }));
  for (const [id, d] of start) assert.ok(d < 8, `${w.ent(id)!.name} spawned ${d.toFixed(1)} m from the gate`);
  const arrive = watch(w, ids, 3 * STEPS_PER_HOUR);
  assert.deepEqual(arrive.jumps, [], 'arrival jumps');
  for (const id of ids) {
    const e = w.ent(id) as Vehicle;
    assert.ok(Math.hypot(e.x - tileCx(WN.i), e.z - tileCz(WN.j)) > 25, `${e.name} still at the gate after 3 h (${e.state} ${e.wait})`);
  }

  // off-hire everything rentable that is on site, including the machines from the starting scenario
  // (deployed pump / mobile crane must fold and lift outriggers before they move)
  const pump = w.list.find((e) => e instanceof PumpTruck && e.out > 0 && !ids.has(e.id));
  const mc = w.list.find((e) => e instanceof MobileCrane && e.out > 0) as MobileCrane | undefined;
  assert.ok(mc, 'a deployed mobile crane to off-hire');
  const all = new Set<number>();
  for (const e of w.list) if (e instanceof Vehicle && KINDS.includes(e.kind) && !e.removed) all.add(e.id);
  const departurePorts = new Map<number, typeof WN>();
  for (const id of all) {
    const e = w.ent(id) as Vehicle;
    const port = e.offsite ? EDGE_PORTS.find((p) => p.id === e.destPort) : WN;
    assert.ok(port, `offsite vehicle ${e.name} has an exit port`);
    departurePorts.set(id, port);
  }
  for (const id of all) assert.ok(cmd.offHire(w, id), `off-hire ${w.ent(id)!.name}`);
  const r = watch(w, all, 6 * STEPS_PER_HOUR, () => [...all].every((id) => w.ent(id)?.removed !== false));
  assert.deepEqual(r.jumps, [], 'departure jumps');
  assert.deepEqual([...r.movedDeployed.keys()].map((id) => w.ent(id)?.name ?? id), [], 'moved before stowing');
  const left = [...all].filter((id) => w.ent(id) && !w.ent(id)!.removed).map((id) => { const e = w.ent(id) as Vehicle; return `${e.name} ${e.state} ${e.wait}`; });
  assert.deepEqual(left, [], 'all off-hired machines gone within 6 h (tracked machines crawl round the perimeter road)');
  for (const [id, p] of r.gone) {
    const port = departurePorts.get(id)!;
    const d = Math.hypot(p.x - tileCx(port.i), p.z - tileCz(port.j));
    assert.ok(d < 10, `${id} vanished ${d.toFixed(1)} m from ${port.id}`);
  }
  if (pump) assert.ok(r.gone.has(pump.id), 'deployed pump left');
  // the site has no machines of these kinds left, and their tasks went back to the board
  for (const t of Object.values(w.tasks.tasks)) if (t.agent) assert.ok(!all.has(t.agent) || t.state === 'done', `task ${t.id} still held by an off-hired machine`);
});
