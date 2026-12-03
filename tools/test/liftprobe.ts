// Which crane does which lift: counts per crane kind and label, busy share, and lifts only one kind can reach.
//   node --experimental-strip-types tools/test/liftprobe.ts <scenario: new|green|late> <hours>
import { newGame, greenfield, STEPS_PER_HOUR } from './kit.ts';
import { lateGame } from '../../src/sim/scenario.ts';
import { TowerCrane, MobileCrane, liftPoint } from '../../src/sim/agents/cranes.ts';

const mode = process.argv[2] ?? 'new', hours = Number(process.argv[3] ?? 48);
const w = mode === 'green' ? greenfield() : mode === 'late' ? lateGame() : newGame();
const counts = new Map<string, number>();
const only = new Map<string, number>();
const bump = (m: Map<string, number>, k: string) => m.set(k, (m.get(k) ?? 0) + 1);
const tc = w.list.find((e) => e.kind === 'towerCrane') as TowerCrane;
for (const C of [TowerCrane, MobileCrane] as any[]) {
  const orig = C.prototype.onAssign;
  C.prototype.onAssign = function (this: any, ww: any, t: any) {
    const label = String(t.label).replace(/\d+F|\d+/g, '#');
    bump(counts, `${this.kind}\t${label}`);
    if (this.kind === 'mobileCrane') {
      const a = liftPoint(ww, t.d.from, t.d.mat, t.d.units, 'pick'), b = liftPoint(ww, t.d.to, t.d.mat, t.d.units, 'drop');
      const tcOk = !!a && !!b && tc.reach(a) && tc.reach(b);
      bump(only, `${tcOk ? '塔吊也吊得到' : '塔吊吊不到'}\t${label}`);
    }
    return orig.call(this, ww, t);
  };
}
const busy = new Map<string, number>(), work = new Map<string, number>();
let pendSum = 0, pendN = 0;
const steps = hours * STEPS_PER_HOUR;
for (let s = 0; s < steps; s++) {
  w.step();
  if (s % 20) continue;
  if (!w.isWorkTime()) continue;
  for (const e of w.list) {
    if (e.removed || (e.kind !== 'towerCrane' && e.kind !== 'mobileCrane')) continue;
    const k = `${e.kind} ${e.name}`;
    bump(work, k);
    if (e.taskId) bump(busy, k);
  }
  pendSum += w.tasks.countBy((t: any) => t.type === 'lift' && t.state === 'pending'); pendN++;
}
console.log(`== ${mode} ${hours} h`);
for (const [k, n] of [...counts].sort()) console.log(`${String(n).padStart(4)}  ${k}`);
console.log('-- mobile crane lifts vs tower reach');
for (const [k, n] of [...only].sort()) console.log(`${String(n).padStart(4)}  ${k}`);
console.log('-- busy share during work time');
for (const [k, n] of work) console.log(`${k}: ${((busy.get(k) ?? 0) / n * 100).toFixed(0)}%`);
console.log(`avg pending lift tasks (work time): ${(pendSum / Math.max(1, pendN)).toFixed(2)}`);
