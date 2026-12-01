import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { Flatbed } from '../../src/sim/agents/trucks.ts';
import { SIM_DT } from '../../src/sim/config.ts';
import { buildStatic, newGame } from '../../src/sim/scenario.ts';
import type { World } from '../../src/sim/world.ts';

function parkedFlatbed(world: World) {
  const truck = new Flatbed();
  truck.phase = 'unloading';
  truck.bay = 'unload2';
  truck.mat = 'blocks';
  truck.units = 2;
  world.add(truck);
  truck.placeInZone(truck.bay);
  return truck;
}

test('materials are unloaded with the side gates open, and the truck leaves with them raised', () => {
  const world = newGame();
  const truck = parkedFlatbed(world);
  const tasks = () => world.tasks.list().filter((t) => t.type === 'unload' && t.d.truck === truck.id);
  const step = () => {
    truck.snapshot();
    truck.update(world, SIM_DT);
    assert.ok(Math.abs(truck.j[4] - truck.pj[4]) <= SIM_DT / 3 + 1e-9);
    world.logistics.planUnloads(world);
  };

  truck.speed = 1;
  step();
  assert.equal(truck.gate, 0, 'the truck brakes before lowering the gates');
  for (let i = 0; i < 110 && (truck.gate < 1 || truck.strapRelease < 1); i++) {
    step();
    if (truck.gate < 1 || truck.strapRelease < 1) assert.equal(tasks().length, 0, 'forklift waits for the opening');
  }
  assert.equal(truck.gate, 1);
  assert.equal(truck.strapRelease, 1);
  assert.equal(tasks().length, 1);
  const [task] = tasks();
  assert.equal(world.logistics.forkPick(task, 2), 2);
  step();
  assert.equal(truck.phase, 'unloading');
  assert.equal(truck.gate, 1, 'the gate stays down while the forklift finishes the task');

  world.tasks.complete(world, task);
  for (let i = 0; i < 70 && truck.gate > 0; i++) {
    step();
    if (truck.gate > 0) assert.equal(truck.phase, 'unloading');
  }
  assert.equal(truck.gate, 0);
  assert.equal(truck.phase, 'leave');
});

test('reading a legacy unloading save keeps the entry side open for existing workers', () => {
  const world = newGame(), truck = parkedFlatbed(world);
  const saved = JSON.parse(world.serialize());
  const { d } = saved.ents.find((entry: { d: { id: number } }) => entry.d.id === truck.id);
  delete d.gate;
  delete d.strapRelease;
  d.pj = [...d.j];
  world.load(JSON.stringify(saved), buildStatic);
  const restored = world.ent(truck.id) as Flatbed;
  assert.equal(restored.gate, 1);
  assert.equal(restored.j[4], 1);
  assert.equal(restored.pj[4], 1);
  assert.equal(restored.j[5], 1);
});
