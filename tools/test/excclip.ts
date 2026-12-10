// Excavator front-attachment terrain clearance probe: how deep the boom, stick and bucket sink into the ground
// while digging, per phase and part. Usage: node --experimental-strip-types tools/test/excclip.ts [hours] [demo|green]
import { newGame, greenfield, STEPS_PER_HOUR } from './kit.ts';
import type { Excavator } from '../../src/sim/agents/earthmovers.ts';
import { excavatorFront } from '../../src/sim/earthmoverGeometry.ts';

const hours = Number(process.argv[2] ?? 1), scen = process.argv[3] ?? 'demo';
const w = scen === 'green' ? greenfield() : newGame();
const PART = ['boom', 'stick', 'bowl', 'edge'];
type S = { n: number; bad: number; max: number; at: string; parts: number[] };
const stat = new Map<string, S>();
const N = Math.round(hours * STEPS_PER_HOUR);
let dug = 0;
for (let i = 0; i < N; i++) {
  w.step();
  for (const e of w.list) {
    if (e.kind !== 'excavator' || !e.active || !e.taskId) continue;
    const ex = e as Excavator;
    const cut = ex.phase === 'penetrate' ? 0.08 : ex.phase === 'drag' ? 0.105 : 0;
    const at = ex.houseToWorld(w);
    const worst = [-Infinity, -Infinity, -Infinity, -Infinity];
    excavatorFront(ex.boom, ex.arm, ex.bucket, (r, h, part, half) => {
      const allow = part === 3 ? cut + 0.06 : part === 2 ? (cut > 0 ? cut + 0.36 : 0.06) : 0.03;
      for (const s of [-half, 0, half]) { const p = at(r, h, s); worst[part] = Math.max(worst[part], w.groundY(p.x, p.z) - p.h - allow); }
    });
    const c = Math.max(...worst);
    const s = stat.get(ex.phase) ?? { n: 0, bad: 0, max: -Infinity, at: '', parts: [0, 0, 0, 0] };
    s.n++;
    if (c > 0.05) { s.bad++; for (let k = 0; k < 4; k++) if (worst[k] > 0.05) s.parts[k]++; }
    if (c > s.max) { s.max = c; s.at = `d${w.clock.day} ${w.clock.minOfDay.toFixed(0)}m ex${ex.id} boom ${ex.boom.toFixed(2)} arm ${ex.arm.toFixed(2)} curl ${ex.bucket.toFixed(2)}`; }
    stat.set(ex.phase, s);
  }
}
dug = w.stats.sums.dug ?? 0;
for (const [k, s] of stat) console.log(k.padEnd(10), `steps ${s.n}`.padEnd(12), `clip>5cm ${(100 * s.bad / s.n).toFixed(1)}%`.padEnd(17),
  s.parts.map((p, i) => `${PART[i]} ${p}`).join(' ').padEnd(36), `max ${s.max.toFixed(2)} m @ ${s.at}`);
console.log('dug m3', JSON.stringify(dug));
