// People walking through people: counts the times two workers on the same surface come inside each other (centres
// closer than `NEAR`), by what they were doing (walking / standing / on a stair), where and when.
// Usage: node --experimental-strip-types tools/test/walkprobe.ts [hours=8] [demo|green] [examples=12]
import { greenfield, newGame, STEPS_PER_HOUR } from './kit.ts';
import type { Worker } from '../../src/sim/agents/worker.ts';
import type { World } from '../../src/sim/world.ts';

/** Centre distance below which two bodies (0.5 m wide) are inside each other (m). */
export const NEAR = 0.45;

export type Overlap = { t: string; a: string; b: string; kind: string; where: string; d: number };

/** What a worker is doing for the overlap statistics. */
function doing(p: Worker): string {
  if (p.climbing || p.anim === 'climb') return 'stair';
  return p.moving && p.speed > 0.05 ? 'walk' : 'stand';
}

/** Episodes of two workers inside each other over `hours` (one per pair from when they come within NEAR until they part). */
export function walkOverlaps(w: World, hours: number): Overlap[] {
  const inside = new Set<string>(), out: Overlap[] = [];
  for (let i = 0; i < hours * STEPS_PER_HOUR; i++) {
    w.step();
    const ws = w.workers().filter((p) => p.onSite && p.active && p.mode !== 'c' && !p.inHoist && !p.inElev);
    const now = new Set<string>();
    for (let a = 0; a < ws.length; a++) for (let b = a + 1; b < ws.length; b++) {
      const A = ws[a], B = ws[b];
      if (A.mode !== B.mode || A.bId !== B.bId || Math.abs(A.y - B.y) > 1) continue;
      const d = Math.hypot(A.x - B.x, A.z - B.z);
      if (d >= NEAR) continue;
      const k = `${A.id}:${B.id}`;
      now.add(k);
      if (inside.has(k)) continue;
      const kinds = [doing(A), doing(B)].sort().join('+');
      const c = w.clock;
      out.push({ t: `d${c.day} ${String(Math.floor(c.minOfDay / 60)).padStart(2, '0')}:${String(Math.floor(c.minOfDay % 60)).padStart(2, '0')}`,
        a: `${A.name} ${A.state}/${A.phase || A.anim}`, b: `${B.name} ${B.state}/${B.phase || B.anim}`, kind: kinds,
        where: `${A.mode === 'b' ? `${A.bId}${A.level}F` : 'ground'} (${A.x.toFixed(1)}, ${A.z.toFixed(1)})`, d });
    }
    inside.clear(); for (const k of now) inside.add(k);
  }
  return out;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const hours = Number(process.argv[2] ?? 8), scene = process.argv[3] ?? 'demo', nEx = Number(process.argv[4] ?? 12);
  const w = scene === 'green' ? greenfield() : newGame();
  const ov = walkOverlaps(w, hours);
  const by = new Map<string, number>();
  for (const o of ov) by.set(o.kind, (by.get(o.kind) ?? 0) + 1);
  console.log(`${scene} ${hours} h: ${ov.length} overlaps`, Object.fromEntries([...by].sort()), 'crowdPush', w.stats.n('crowdPush'), 'hoistExitPush', w.stats.n('hoistExitPush'), 'items', w.stats.n('items'));
  for (const o of ov.slice(0, nEx)) console.log(`  ${o.t} ${o.kind.padEnd(11)} ${o.where}  ${o.a} × ${o.b}  d ${o.d.toFixed(2)}`);
}
