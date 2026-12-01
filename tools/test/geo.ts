// Print site geometry around a building: footprint, pit, zones and road tiles (for layout work).
//   node --experimental-strip-types tools/test/geo.ts B
import { BUILDINGS, ZONES, bRect, initialRoads, tileCx, tileCz } from '../../src/sim/layout.ts';
const id = process.argv[2] ?? 'B';
const def = BUILDINGS.find((b) => b.id === id)!;
const r = bRect(def);
console.log(`${id} footprint x ${r.x0.toFixed(1)}..${r.x1.toFixed(1)} z ${r.z0.toFixed(1)}..${r.z1.toFixed(1)}; pit ${JSON.stringify(def.pit)}`);
const box = { x0: r.x0 - 16, x1: r.x1 + 16, z0: r.z0 - 16, z1: r.z1 + 16 };
for (const z of ZONES) {
  const p = z.pose;
  if (p.x > box.x0 && p.x < box.x1 && p.z > box.z0 && p.z < box.z1) console.log(`zone ${z.id} pose (${p.x.toFixed(1)}, ${p.z.toFixed(1)}) inner ${JSON.stringify(z.inner ?? null)}`);
}
const roads = initialRoads().filter((t) => { const x = tileCx(t.i), z = tileCz(t.j); return x > box.x0 && x < box.x1 && z > box.z0 && z < box.z1; });
console.log('road tiles nearby (i,j → centre):', roads.map((t) => `(${t.i},${t.j})→(${tileCx(t.i)},${tileCz(t.j)}) k${t.kind}`).join(' '));
for (const b of BUILDINGS) if (b.id !== id) { const q = bRect(b); console.log(`other ${b.id} x ${q.x0.toFixed(0)}..${q.x1.toFixed(0)} z ${q.z0.toFixed(0)}..${q.z1.toFixed(0)}`); }
