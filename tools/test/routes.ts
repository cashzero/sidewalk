// Who is waiting for a route, and where are they trying to go?
//   node --experimental-strip-types tools/test/routes.ts green|newgame [hours]
import { greenfield, newGame, STEPS_PER_HOUR } from './kit.ts';
import { Vehicle } from '../../src/sim/vehicle.ts';
const [, , mode = 'green', hours = '2'] = process.argv;
const w = mode === 'green' ? greenfield() : newGame();
const proto = Vehicle.prototype as any;
const orig = proto.plan;
const fails = new Map<string, number>();
proto.plan = function (this: Vehicle, ww: unknown, dest: any) {
  const r = orig.call(this, ww, dest);
  if (!r) { const k = `${this.name} @(${this.x.toFixed(1)},${this.z.toFixed(1)}) zone '${this.zoneId}' → ${JSON.stringify(dest)}`; fails.set(k, (fails.get(k) ?? 0) + 1); }
  return r;
};
const t0 = performance.now();
for (let s = 0; s < Number(hours) * STEPS_PER_HOUR; s++) w.step();
console.log(`${hours} h in ${((performance.now() - t0) / 1000).toFixed(1)} s; failed plan() calls:`);
for (const [k, n] of [...fails].sort((a, b) => b[1] - a[1]).slice(0, 15)) console.log(`  ${String(n).padStart(6)}×  ${k}`);
for (const e of w.list) if (!e.removed && e.wait === 'route') console.log(`  waiting for route now: ${e.name} task ${e.taskId ? w.tasks.get(e.taskId)?.type : '-'}`);
