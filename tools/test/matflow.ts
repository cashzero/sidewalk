// Material flow snapshot: where is material X, what is demanded, what is moving it.
//   node --experimental-strip-types tools/test/matflow.ts <material> <hour> [building]   (MODE=green)
import { newGame, greenfield, STEPS_PER_HOUR } from './kit.ts';
import type { Material } from '../../src/sim/config.ts';
const [, , mat = 'rebar', hour = '130', bId = 'B'] = process.argv;
const m = mat as Material;
const w = process.env.MODE === 'green' ? greenfield() : newGame();
for (let s = 0; s < Number(hour) * STEPS_PER_HOUR; s++) w.step();
const L = w.logistics as any;
console.log(`t=${hour}h  ${mat}: yard ${w.inv.yardStock(m).toFixed(1)}/${w.inv.yardCap(m)} in transit ${w.inv.inTransit(m).toFixed(1)} autoProcure ${w.settings.autoProcure} reorder ${w.settings.reorder[m]}`);
console.log('orders:', w.inv.orders.filter((o) => o.material === m && o.state !== 'done').map((o) => `#${o.id} ${o.units}u ${o.state} eta ${o.eta.toFixed(0)}`).join(', ') || '-');
for (const s of Object.values(w.inv.stores)) {
  if (s.stock[m] + s.reserved[m] + s.inbound[m] < 0.01 && !(s.kind === 'stage' && s.b === bId)) continue;
  console.log(`  ${s.id.padEnd(10)} ${s.kind.padEnd(7)} b=${s.b || '-'} L${s.level} stock ${s.stock[m].toFixed(1)} reserved ${s.reserved[m].toFixed(1)} inbound ${s.inbound[m].toFixed(1)} cap ${s.cap} at (${s.x.toFixed(0)},${s.z.toFixed(0)})`);
}
for (const s of Object.values(w.inv.stores)) if (s.kind === 'stage' && s.b === bId) console.log(`  ${s.id} totals: ${Object.entries(s.stock).filter(([, v]) => v > 0.01).map(([k, v]) => `${k} ${v.toFixed(1)}`).join(', ') || 'empty'} | total ${w.inv.total(s).toFixed(1)} + inbound ${w.inv.totalIn(s).toFixed(1)} / cap ${s.cap}`);
console.log('all demands:', (L.demands ?? []).map((d: any) => `${d.store}:${d.mat} ${d.units.toFixed(1)}`).join(', ') || '-');
console.log('demands:', (L.demands ?? []).filter((d: any) => d.mat === m).map((d: any) => `${d.store} ${d.units.toFixed(1)}u`).join(', ') || '-');
const lifts = w.tasks.list().filter((t) => t.type === 'lift');
console.log(`open lift tasks: ${lifts.length} (planner stops above 10, excluding unloads: ${lifts.filter((t) => !t.d.unload).length})`);
for (const t of lifts) console.log(`  lift ${t.state} "${t.label}" agent ${w.ent(t.agent)?.name ?? '-'} age ${((w.t - t.created) / 60 / 4).toFixed(1)} h`);
for (const t of w.tasks.list()) if (t.type !== 'lift' && (t.d?.mat === m || (t.type === 'elem' && t.b === bId))) console.log(`  task ${t.type} ${t.state} "${t.label}" agent ${w.ent(t.agent)?.name ?? '-'} wait ${t.wait || '-'}`);
const wps = w.bmap[bId].wps.map((id) => w.wps[id]).filter((x) => x.state === 'active' || x.state === 'ready');
for (const wp of wps) console.log(`  WP ${wp.kind} L${wp.lv} Z${wp.zn} ${wp.state} ${wp.done}/${wp.items.length} block=${wp.block || '-'}`);
