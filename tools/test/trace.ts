// Trace one vehicle's controller state step by step.
//   node --experimental-strip-types tools/test/trace.ts <name-substring> <startHour> [seconds]
import { newGame, greenfield, STEPS_PER_HOUR } from './kit.ts';
import type { Vehicle } from '../../src/sim/vehicle.ts';
const [, , name = 'FL-1', start = '10', secs = '20'] = process.argv;
const w = process.env.MODE === 'green' ? greenfield() : newGame();
for (let s = 0; s < Number(start) * STEPS_PER_HOUR; s++) w.step();
const v = w.list.find((e) => e.name.includes(name)) as unknown as Vehicle;
const tk = v.taskId ? w.tasks.get(v.taskId) : undefined;
if (tk) {
  const src = tk.d.truck ? w.ent(tk.d.truck) : undefined;
  console.log(`task ${tk.type} ${tk.state} "${tk.label}" d=${JSON.stringify(tk.d)} phase=${(v as any).phase} | source truck ${tk.d.truck ? (src ? `${src.name} removed=${src.removed} state=${src.state} at (${src.x.toFixed(1)},${src.z.toFixed(1)})` : 'MISSING') : '-'}`);
}
const ch = v.route[v.ci];
if (ch) {
  const pts: string[] = []; for (let k = 0; k < ch.p.length; k += 2) pts.push(`(${ch.p[k].toFixed(1)},${ch.p[k + 1].toFixed(1)})`);
  console.log(`${v.name} chunk ${v.ci}/${v.route.length} rev=${ch.rev} len=${ch.len.toFixed(1)} vmax=${ch.vmax} pts ${pts.join(' ')}`);
}
const proto = Object.getPrototypeOf(Object.getPrototypeOf(v)) as any;
const orig = proto.plan;
proto.plan = function (this: Vehicle, ww: unknown, dest: any) {
  const r = orig.call(this, ww, dest);
  if (this === v) { const end = this.route[this.route.length - 1]; const p = end?.p; console.log(`   plan(${JSON.stringify(dest)}) from (${this.x.toFixed(1)},${this.z.toFixed(1)}) zone ${this.zoneId} → ${r} chunks ${this.route.length} ends (${p ? p[p.length - 2].toFixed(1) : '-'}, ${p ? p[p.length - 1].toFixed(1) : '-'})`); }
  return r;
};
for (let s = 0; s < Number(secs) * 20; s++) {
  w.step();
  if (s % 10 === 0) console.log(`t+${(s / 20).toFixed(1)}s  pos (${v.x.toFixed(2)}, ${v.z.toFixed(2)}) yaw ${(v.yaw * 57.3).toFixed(0)}° v ${v.speed.toFixed(2)} dir ${v.moveDir} si ${v.si} cs ${v.cs.toFixed(2)} ci ${v.ci}/${v.route.length} wait ${v.wait || '-'} arrived ${v.arrived}`);
}
