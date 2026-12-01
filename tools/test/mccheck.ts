// Mobile crane lift state: phase, hook vs target, boom joint values.
//   node --experimental-strip-types tools/test/mccheck.ts <hour>   (MODE=green for the empty lot)
import { newGame, greenfield, STEPS_PER_HOUR } from './kit.ts';
import { liftPoint } from '../../src/sim/agents/cranes.ts';
const w = process.env.MODE === 'green' ? greenfield() : newGame();
const hour = Number(process.argv[2] ?? 130);
for (let s = 0; s < hour * STEPS_PER_HOUR; s++) w.step();
const mc = w.list.find((e) => e.kind === 'mobileCrane') as any;
const t = mc.taskId ? w.tasks.get(mc.taskId) : undefined;
console.log(`MC state ${mc.state} at (${mc.x.toFixed(1)}, ${mc.z.toFixed(1)}) yaw ${(mc.yaw * 57.3).toFixed(0)} pivot ${JSON.stringify(mc.pivot3())} out ${mc.out} slew ${mc.slew?.toFixed(2)} luff ${mc.luff?.toFixed(2)} boom ${mc.boom?.toFixed(1)} hookY ${mc.hookY?.toFixed(1)} tipY ${mc.tipY().toFixed(1)}`);
if (t) {
  const a = liftPoint(w, t.d.from), b = liftPoint(w, t.d.to), h = mc.hookWorld();
  console.log(`lift ${t.label} phase ${mc.lift?.phase} t=${mc.lift?.t?.toFixed(0)} | from ${JSON.stringify(a)} reach ${a ? mc.reach(a) : '-'} | to ${JSON.stringify(b)} reach ${b ? mc.reach(b) : '-'}`);
  console.log(`hook (${h.x.toFixed(1)}, ${mc.hookY.toFixed(1)}, ${h.z.toFixed(1)})  dist to from: ${a ? Math.hypot(h.x - a.x, h.z - a.z).toFixed(2) : '-'}`);
  for (let k = 0; k < 200; k++) w.step();
  const h2 = mc.hookWorld();
  console.log(`after 10 s: phase ${mc.lift?.phase} hook (${h2.x.toFixed(1)}, ${mc.hookY.toFixed(1)}, ${h2.z.toFixed(1)}) slew ${mc.slew.toFixed(2)} luff ${mc.luff.toFixed(2)} boom ${mc.boom.toFixed(1)}`);
}
