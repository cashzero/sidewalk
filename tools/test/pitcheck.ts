// Excavator / truck-spot geometry for a pit at a given time.
//   MODE=green node --experimental-strip-types tools/test/pitcheck.ts <pit> <hour>
import { greenfield, newGame, STEPS_PER_HOUR } from './kit.ts';
import type { Vehicle } from '../../src/sim/vehicle.ts';
const [, , pitId = 'C', hour = '80'] = process.argv;
const w = process.env.MODE === 'green' ? greenfield() : newGame();
for (let s = 0; s < Number(hour) * STEPS_PER_HOUR; s++) w.step();
const pit = w.earth.pits[pitId];
console.log(`pit ${pitId} progress ${(pit.progress(w) * 100).toFixed(1)}% done=${pit.done} anchor (${pit.anchor.x}, ${pit.anchor.z}) zone ${pit.zone}`);
for (const e of w.list) {
  if (e.removed || (e.kind !== 'excavator' && e.kind !== 'dumpTruck')) continue;
  const v = e as unknown as Vehicle & { phase?: string; retries?: number };
  const t = e.taskId ? w.tasks.get(e.taskId) : undefined;
  const spot = t?.d.exc ? pit.spots[t.d.exc] : pit.spots[e.id];
  console.log(`${e.name.padEnd(6)} at (${e.x.toFixed(1)}, ${e.z.toFixed(1)}) y ${e.y.toFixed(2)} zone ${v.zoneId} task ${t ? `${t.type}:${t.d.pit} ${t.state}` : '-'} phase ${v.phase ?? '-'} retries ${v.retries ?? 0} wait ${e.wait || '-'}${spot ? ` | spot (${spot.x.toFixed(1)}, ${spot.z.toFixed(1)}) ground ${w.groundY(spot.x, spot.z).toFixed(2)} passable ${w.nav.passable(spot.x, spot.z, 1)}` : ''}`);
}
