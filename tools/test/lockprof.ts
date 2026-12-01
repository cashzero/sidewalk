// Lock hold profiler: for a lock key, how long each holder keeps it and what it does meanwhile.
//   node --experimental-strip-types tools/test/lockprof.ts <lockKey> [hours]
import { newGame, greenfield, STEPS_PER_HOUR } from './kit.ts';
import type { Vehicle } from '../../src/sim/vehicle.ts';
const [, , key = 'z:pitC', hours = '24'] = process.argv;
const w = process.env.MODE === 'green' ? greenfield() : newGame();
const holds = new Map<number, { t0: number; parts: Map<string, number> }>();
const done: { who: string; dur: number; parts: Map<string, number> }[] = [];
for (let s = 0; s < Number(hours) * STEPS_PER_HOUR; s++) {
  w.step();
  const l = w.locks.m[key];
  if (!l) continue;
  for (const h of l.holders) {
    if (!holds.has(h)) holds.set(h, { t0: w.t, parts: new Map() });
    const v = w.ent(h) as Vehicle | undefined;
    const tag = v ? `${v.state}/${v.wait || '-'}${v.x < 16 || v.x > 44 || v.z < 3 || v.z > 26 ? ' (outside pit)' : ''}` : 'gone';
    const p = holds.get(h)!.parts; p.set(tag, (p.get(tag) ?? 0) + 1 / 20);
  }
  for (const [h, rec] of holds) if (!l.holders.includes(h)) { done.push({ who: w.ent(h)?.name ?? '#' + h, dur: w.t - rec.t0, parts: rec.parts }); holds.delete(h); }
}
const avg = done.reduce((a, d) => a + d.dur, 0) / Math.max(1, done.length);
console.log(`${key}: ${done.length} holds in ${hours} h, mean hold ${avg.toFixed(1)} game-min`);
const tot = new Map<string, number>();
for (const d of done) for (const [k, v] of d.parts) tot.set(k, (tot.get(k) ?? 0) + v);
for (const [k, v] of [...tot].sort((a, b) => b[1] - a[1]).slice(0, 12)) console.log(`  ${k.padEnd(34)} ${(v / Math.max(1, done.length)).toFixed(1)} min/hold`);
for (const d of done.slice(0, 6)) console.log(`  e.g. ${d.who}: ${d.dur.toFixed(1)} min — ${[...d.parts].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([k, v]) => `${k} ${v.toFixed(1)}`).join(', ')}`);
