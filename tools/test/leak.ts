// Find zone-lock leaks: report when a vehicle replaces its route while the old route still had
// pending lock releases, and when a vehicle holds a zone lock for a zone it is no longer in.
//   node --experimental-strip-types tools/test/leak.ts [hours]
import { newGame, STEPS_PER_HOUR } from './kit.ts';
import { Vehicle } from '../../src/sim/vehicle.ts';
const [, , hours = '96'] = process.argv;
const w = newGame();
const proto = Vehicle.prototype as any;
const orig = proto.plan;
let dropped = 0;
proto.plan = function (this: Vehicle, ww: unknown, dest: unknown) {
  const pend: string[] = [];
  for (let c = this.ci; c < this.route.length; c++) for (const ev of this.route[c].ev) if (ev.rel && !ev.done && this.held.includes(ev.rel)) pend.push(ev.rel);
  const r = orig.call(this, ww, dest);
  if (pend.length && r) {
    const still: string[] = [];
    for (const k of pend) if (!this.route.some((ch) => ch.ev.some((e) => e.rel === k))) still.push(k);
    if (still.length && dropped++ < 12) console.log(`[t=${(w.gm / 60).toFixed(1)}h] ${this.name} re-planned to ${JSON.stringify(dest)} from zone ${this.zoneId} — dropped pending release of [${still.join(', ')}] (task ${this.taskId ? w.tasks.get(this.taskId)?.type : '-'})\n   ${new Error().stack!.split('\n').slice(2, 6).map((s) => s.trim()).join('\n   ')}`);
  }
  return r;
};
for (let s = 0; s < Number(hours) * STEPS_PER_HOUR; s++) w.step();
console.log(`dropped-release re-plans: ${dropped}`);
for (const [k, l] of Object.entries(w.locks.m)) if (k.startsWith('z:')) for (const h of l.holders) { const e = w.ent(h) as Vehicle | undefined; if (e && 'zoneId' in e && 'z:' + e.zoneId !== k && e.destZone !== k.slice(2)) console.log(`holder mismatch: ${e.name} holds ${k} but is in zone '${e.zoneId}' heading '${e.destZone}'`); }
