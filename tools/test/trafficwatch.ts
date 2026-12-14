// Traffic watcher: steps a world and records, every quarter sim second, what docs/TRAFFIC.md forbids between the
// people and vehicles on site (shared by tools/test/traffic.test.ts and its probe mode):
//   ghosts      — a vehicle pushing through another, or through a person (Vehicle.drive's last resort, the
//                 'deadlock' stat): two of them stuck in each other's way;
//   standoffs   — a vehicle standing in traffic, held up by the same one, for over STANDOFF_S;
//   overlaps    — a person inside a vehicle's body (who moved into whom: a vehicle driving into someone, or someone
//                 walking into a vehicle);
//   idleInWay   — someone or something with nothing to do standing still on a road, in an area where machines are at
//                 work, or in a vehicle's way while it waits for them, for over IDLE_S; a roller or bulldozer anywhere but
//                 open ground (parkedInWay: on a bay or a way in, in a zone's area, by a pit or a building); a forklift
//                 anywhere but its parking places (layout.ts FORK_PARK);
//   waitOnRoad  — a vehicle waiting (for a lock, a stand, its next job, or nothing at all) with its body on a road for
//                 over WAIT_S. Held up in traffic is the standoff check's business; the gate check (a couple of seconds
//                 by design) is not waiting.
//   inWayOnRoad — one waiting on a road like that with someone held up behind it for over INWAY_S: queuing on a road is
//                 allowed while nobody needs past (a visitor then goes round the block, Vehicle.goRound).
//   overrun     — a vehicle standing still for a lock it queues for past the point on its way where it is to wait for
//                 it (run on too fast to stop short of it: docs/TRAFFIC.md T20).
//   node --experimental-strip-types --no-warnings tools/test/trafficwatch.ts [scene=green|backfill|demo] [hours=8]
import { pathToFileURL } from 'node:url';
import type { World } from '../../src/sim/world.ts';
import type { Entity } from '../../src/sim/entity.ts';
import { Vehicle } from '../../src/sim/vehicle.ts';
import { parkedInWay } from '../../src/sim/agents/earthmovers.ts';
import { FORK_PARK } from '../../src/sim/layout.ts';
import { greenfield, newGame, completeWP, STEPS_PER_HOUR } from './kit.ts';

export const STANDOFF_S = 60, IDLE_S = 30, WAIT_S = 30, INWAY_S = 20;
/** Workers' body radius (m) for the overlap check, less a few centimetres of tolerance. */
const PERSON_R = 0.2;
const NOT_TRAFFIC = new Set(['car', 'towerCrane', 'hoist']);

export interface TrafficReport {
  ghosts: string[]; standoffs: string[]; overlaps: string[]; idleInWay: string[]; waitOnRoad: string[]; inWayOnRoad: string[]; overrun: string[];
  /** Counts of each kind of finding (the lists above keep the first few of each, with where and when). */
  n: Record<'ghosts' | 'standoffs' | 'overlaps' | 'idleInWay' | 'waitOnRoad' | 'inWayOnRoad' | 'overrun', number>;
  /** Times a visitor went round the block to let someone by (the 'goRound' stat). */
  rounds: number;
}

const at = (e: Entity) => `(${e.x.toFixed(1)},${e.z.toFixed(1)})`;
const clock = (w: World) => `d${w.clock.day} ${String((w.clock.minOfDay / 60) | 0).padStart(2, '0')}:${String((w.clock.minOfDay % 60) | 0).padStart(2, '0')}`;
const vehicles = (w: World) => w.list.filter((e): e is Vehicle => e instanceof Vehicle && !e.removed && e.active && !e.offsite && !NOT_TRAFFIC.has(e.kind));
const people = (w: World) => w.list.filter((e) => e.kind === 'worker' && !e.removed && w.traffic.isBody(e));

/** Where (x, z) lies in vehicle `v`'s body (its local frame), or null if outside it grown by `r`. */
function inBody(v: Vehicle, x: number, z: number, r: number): boolean {
  const fx = Math.sin(v.yaw), fz = Math.cos(v.yaw), dx = x - v.x, dz = z - v.z;
  const f = dx * fx + dz * fz, l = dx * fz - dz * fx;
  return f > -v.rearExtent() - r && f < v.halfL + r && Math.abs(l) < v.halfW + r;
}

/** Whether a vehicle's body (corners and the middle of its sides) rests on a road, or a person stands on one. */
const onRoad = (w: World, e: Entity) => e instanceof Vehicle ? e.overlapsRoad(w) : w.isRoadAt(e.x, e.z);

export class TrafficWatch {
  r: TrafficReport = { ghosts: [], standoffs: [], overlaps: [], idleInWay: [], waitOnRoad: [], inWayOnRoad: [], overrun: [], n: { ghosts: 0, standoffs: 0, overlaps: 0, idleInWay: 0, waitOnRoad: 0, inWayOnRoad: 0, overrun: 0 }, rounds: 0 };
  private overran = new Set<string>();
  private idle = new Map<number, { t: number; why: string; told: boolean }>();
  private wait = new Map<number, { t: number; told: boolean }>();
  private inWay = new Map<number, { by: number; t: number; told: boolean }>();
  private rounds0: number;
  private stand = new Map<number, { by: number; t: number; told: boolean }>();
  private inside = new Set<string>();
  private last = new Map<number, { x: number; z: number }>();
  private restore: () => void;
  private w: World;
  private keep: number;
  constructor(w: World, keep = 12) {
    this.w = w; this.keep = keep; this.rounds0 = w.stats.n('goRound');
    const stats = w.stats as unknown as { count: (k: string, n?: number) => void };
    const count = stats.count;
    stats.count = (k: string, n?: number) => {
      if (k === 'deadlock') for (const e of w.list) {
        const v = e as Vehicle;
        // (city traffic among itself is not the site's: a motorbike past a car on the street)
        if (!(v instanceof Vehicle) || v.ghostT !== 3.5 || v.blockT !== 0 || (v.kind === 'car' && w.ent(v.blocker)?.kind === 'car')) continue;
        const b = w.ent(v.blocker);
        this.add('ghosts', `${clock(w)} ${v.name} through ${b?.name ?? '?'} at ${at(v)}${b ? ` / ${at(b)}` : ''}`);
      }
      return count.call(stats, k, n);
    };
    this.restore = () => { stats.count = count; };
  }
  private add(k: keyof TrafficReport['n'], s: string) { this.r.n[k]++; const l = this.r[k]; if (l.length < this.keep) l.push(s); }
  /** Look at the world as it stands (call every few steps; `dt`: sim seconds since the last look). */
  check(dt: number) {
    const w = this.w, vs = vehicles(w), ps = people(w);
    // people inside vehicle bodies
    const now = new Set<string>();
    for (const p of ps) for (const v of vs) {
      if (Math.abs(p.x - v.x) > 10 || Math.abs(p.z - v.z) > 10 || !inBody(v, p.x, p.z, PERSON_R)) continue;
      const key = `${p.id}:${v.id}`;
      now.add(key);
      if (this.inside.has(key)) continue;
      const lp = this.last.get(p.id), pm = lp ? Math.hypot(p.x - lp.x, p.z - lp.z) : 0;
      const who = Math.abs(v.speed) > 0.05 && Math.abs(v.speed) * dt >= pm ? `${v.name} drove into ${p.name}` : `${p.name} walked into ${v.name}`;
      this.add('overlaps', `${clock(w)} ${who} at ${at(p)} (${p.state}${(p as { moving?: boolean }).moving ? ', walking' : ''}; ${v.kind} ${v.state})`);
    }
    this.inside = now;
    for (const p of ps) this.last.set(p.id, { x: p.x, z: p.z });
    // who waits for whom (in traffic)
    const waitingFor = new Map<number, Vehicle>();
    for (const v of vs) if (v.lastWait === 'traffic' && v.blocker && Math.abs(v.speed) < 0.1) waitingFor.set(v.blocker, v);
    // standoffs
    for (const v of vs) {
      const s = this.stand.get(v.id);
      if (v.lastWait !== 'traffic' || Math.abs(v.speed) > 0.1 || !v.blocker) { this.stand.delete(v.id); continue; }
      if (!s || s.by !== v.blocker) { this.stand.set(v.id, { by: v.blocker, t: 0, told: false }); continue; }
      s.t += dt;
      if (s.t > STANDOFF_S && !s.told) { s.told = true; this.add('standoffs', `${clock(w)} ${v.name} held up by ${w.ent(v.blocker)?.name ?? '?'} for ${STANDOFF_S} s at ${at(v)}`); }
    }
    // idle and in the way: on a road, in a work area, or in a waiting vehicle's way
    const areas = w.earth.workAreas(w);
    const inArea = (e: Entity) => areas.some((r) => e.x >= r.x0 && e.x <= r.x1 && e.z >= r.z0 && e.z <= r.z1);
    const idle: Entity[] = [
      ...ps.filter((p) => p.state === 'idle' && !(p as { moving?: boolean }).moving),
      // (a mixer at the pump, a flatbed at its bay have no task either: only machines with nothing at all to do)
      ...vs.filter((v) => !v.taskId && v.arrived && !v.leaving && v.state === 'idle'),
    ];
    const seen = new Set<number>();
    for (const e of idle) {
      const blocking = waitingFor.get(e.id);
      // (a roller or bulldozer: on a bay, a way in, an area, by a pit — anywhere but open ground; the bulldozer's standby
      // on the stockpile's ground is the stockpile's business)
      const parked = (e.kind === 'roller' || (e.kind === 'bulldozer' && !(e.x > 52 && e.x < 64 && e.z > 7 && e.z < 44))) ? parkedInWay(w, e as Vehicle, e.x, e.z, 0, areas)
        // (a forklift: anywhere but its parking places — across the yard's aisle it shut the riggers out, T44)
        : e.kind === 'forklift' && !FORK_PARK.some((p) => Math.hypot(e.x - p.x, e.z - p.z) < 1) ? 'forklift' : '';
      const why = blocking ? `in ${blocking.name}'s way` : onRoad(w, e) ? 'on a road' : inArea(e) ? 'in a work area' : parked ? `parked in the way (${parked})` : '';
      if (!why) continue;
      seen.add(e.id);
      const s = this.idle.get(e.id);
      if (!s || s.why !== why) { this.idle.set(e.id, { t: 0, why, told: false }); continue; }
      s.t += dt;
      if (s.t > IDLE_S && !s.told) { s.told = true; this.add('idleInWay', `${clock(w)} idle ${e.name} ${why} at ${at(e)} for ${IDLE_S} s`); }
    }
    for (const id of [...this.idle.keys()]) if (!seen.has(id)) this.idle.delete(id);
    // waiting with its body on a road
    for (const v of vs) {
      const waiting = Math.abs(v.speed) < 0.1 && v.kind !== 'car' && ((v.wait !== '' && v.wait !== 'traffic' && v.wait !== 'gate' && v.wait !== 'gateway' && v.wait !== 'junction') || (!v.taskId && v.arrived));
      if (!waiting || !v.overlapsRoad(w)) { this.wait.delete(v.id); continue; }
      const s = this.wait.get(v.id);
      if (!s) { this.wait.set(v.id, { t: 0, told: false }); continue; }
      s.t += dt;
      if (s.t > WAIT_S && !s.told) { s.told = true; this.add('waitOnRoad', `${clock(w)} ${v.name} waiting (${v.wait || 'idle'}) on a road at ${at(v)} for ${WAIT_S} s`); }
    }
    // ... and someone held up behind it there
    for (const v of vs) {
      const behind = waitingFor.get(v.id);
      if (!behind || !this.wait.has(v.id)) { this.inWay.delete(v.id); continue; }
      const s = this.inWay.get(v.id);
      if (!s || s.by !== behind.id) { this.inWay.set(v.id, { by: behind.id, t: 0, told: false }); continue; }
      s.t += dt;
      if (s.t > INWAY_S && !s.told) { s.told = true; this.add('inWayOnRoad', `${clock(w)} ${v.name} waiting (${v.wait || 'idle'}) on a road at ${at(v)} holds ${behind.name} up for ${INWAY_S} s`); }
    }
    // standing past the point of a lock it waits for
    for (const v of vs) {
      const ch = v.route[v.ci];
      if (!ch || v.arrived || Math.abs(v.speed) > 0.05) continue;
      for (const ev of ch.ev) {
        if (!ev.acq || ev.done || v.held.includes(ev.acq) || !w.locks.m[ev.acq]?.queue.includes(v.id)) continue;
        const key = `${v.id}:${v.ci}:${ev.acq}`;
        if (v.cs > ev.s + 0.3 && !this.overran.has(key)) { this.overran.add(key); this.add('overrun', `${clock(w)} ${v.name} waits for ${ev.acq} ${(v.cs - ev.s).toFixed(1)} m past its point at ${at(v)}`); }
        break;
      }
    }
    this.r.rounds = w.stats.n('goRound') - this.rounds0;
  }
  /** Step `hours` game hours, looking every `every` steps. */
  run(hours: number, every = 5) {
    const n = Math.round(hours * STEPS_PER_HOUR);
    for (let s = 1; s <= n; s++) { this.w.step(); if (s % every === 0) this.check(every / 20); }
    return this.r;
  }
  done() { this.restore(); return this.r; }
}

/** The empty lot (greenfield) with tower A's foundation finished: its margin backfill under way while pits B and D
 *  are dug, D's plot graded and compacted, piles driven — every soil machine about at once. */
export function backfillSite(): World {
  const w = greenfield();
  const pit = w.earth.pits.A;
  pit.predig(w, 1); pit.done = true;
  const doneDeps = (id: number) => { for (const d of w.wps[id].deps) if (w.wps[d].state !== 'done') { doneDeps(d); completeWP(w, w.wps[d], 1, 3000); } };
  doneDeps(w.findWP('A', 'backfill')!.id);
  return w;
}

export const fmtTraffic = (r: TrafficReport) => (Object.keys(r.n) as (keyof TrafficReport['n'])[])
  .map((k) => `${k}: ${r.n[k]}${r[k].length ? '\n    ' + r[k].join('\n    ') : ''}`).join('\n') + `\nwent round the block: ${r.rounds}`;

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const scene = process.argv[2] ?? 'green', hours = Number(process.argv[3] ?? 8);
  const w = scene === 'demo' ? newGame() : scene === 'backfill' ? backfillSite() : greenfield();
  const t = new TrafficWatch(w, 40);
  t.run(hours);
  console.log(`${scene}, ${hours} h\n${fmtTraffic(t.done())}`);
}
