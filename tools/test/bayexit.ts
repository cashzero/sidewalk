// Parking-bay departures (see docs/SCENE.md): a truck and a pump leave each parking bay — the
// other bays occupied — for the site gate, every pit and the stockpile, moving only that vehicle, and
// the probe reports circling in place (an orbit: turning round on a road too narrow for it) and body
// overlaps with the vehicles parked in the other bays. The traffic gap check does not see these
// overlaps, so they never show up as ghost passes in haulprobe.ts.
//   node --experimental-strip-types tools/test/bayexit.ts
import { greenfield } from './kit.ts';
import { SIM_DT } from '../../src/sim/config.ts';
import { ZONES, zoneById } from '../../src/sim/layout.ts';
import { PumpTruck } from '../../src/sim/agents/trucks.ts';
import type { Vehicle } from '../../src/sim/vehicle.ts';
import type { World } from '../../src/sim/world.ts';

const BAYS = ZONES.filter((z) => z.id.startsWith('park')).map((z) => z.id);
const DESTS = ['gate', 'pitA', 'pitB', 'pitC', 'plotD', 'stockpile'];
/** Points spread over a vehicle's body (chassis), for overlap tests against parked vehicles. */
const bodyPts = (v: Vehicle) => {
  const fx = Math.sin(v.yaw), fz = Math.cos(v.yaw), out: [number, number][] = [];
  for (const a of [-1, -0.5, 0, 0.5, 1]) for (const b of [-1, 0, 1]) {
    const l = a * v.halfL, c = b * v.halfW;
    out.push([v.x + fx * l + fz * c, v.z + fz * l - fx * c]);
  }
  return out;
};
const inside = (v: Vehicle, x: number, z: number) => {
  const fx = Math.sin(v.yaw), fz = Math.cos(v.yaw), dx = x - v.x, dz = z - v.z;
  return Math.abs(dx * fx + dz * fz) < v.halfL && Math.abs(dx * fz - dz * fx) < v.halfW;
};
let orbits = 0, overlaps = 0, runs = 0;
for (const kind of ['dumpTruck', 'pump'] as const) for (const bay of BAYS) for (const dest of DESTS) {
  const w: World = greenfield();
  let v = w.list.find((e) => e.kind === 'dumpTruck' && (e as Vehicle).zoneId === bay) as Vehicle | undefined;
  if (!v) { console.log(`${bay}: no truck parked there at the start`); continue; }
  if (kind === 'pump') {
    // a pump stands in the bay instead (its truck taken off site)
    const p = new PumpTruck(); p.name = '混凝土泵浦車 (probe)'; w.add(p);
    v.active = false; v.offsite = true; v.x = 999; v.z = 999;
    w.locks.m['z:' + bay].holders = [p.id]; p.held.push('z:' + bay); p.placeInZone(bay);
    v = p;
  }
  const parked = w.list.filter((e) => e !== v && !e.removed && (e as Vehicle).active && /^park/.test((e as Vehicle).zoneId ?? '')) as Vehicle[];
  const o0 = w.stats.n('orbit');
  const ok = dest === 'gate' ? v.plan(w, { port: 'WN' }) : v.plan(w, { zone: dest });
  runs++;
  if (!ok) { console.log(`${kind} ${bay} -> ${dest}: no route`); continue; }
  const pose = zoneById.get(bay)!.pose;
  let hit = 0, first = '';
  for (let i = 0; i < 20 * 120 && !v.offsite && Math.hypot(v.x - pose.x, v.z - pose.z) < 40; i++) {
    v.update(w, SIM_DT);
    for (const o of parked) for (const [x, z] of bodyPts(v)) if (inside(o, x, z)) { hit++; if (!first) first = `${o.name} in ${o.zoneId}, ${v.name} at (${v.x.toFixed(1)}, ${v.z.toFixed(1)})`; }
  }
  const orb = w.stats.n('orbit') - o0;
  orbits += orb ? 1 : 0; overlaps += hit ? 1 : 0;
  if (orb || hit) console.log(`${kind.padEnd(9)} ${bay} -> ${dest.padEnd(9)} ${orb ? 'circled to turn round' : ''}${orb && hit ? '; ' : ''}${hit ? `ran through ${first} (${hit} point-steps)` : ''}`);
}
console.log(`${runs} departures: ${orbits} circled to turn round, ${overlaps} ran through a vehicle parked in another bay`);
