// Excavation haulage: pit C's single-lane ramp, where trucks wait, and where the soil goes.
//   node --experimental-strip-types --no-warnings --test tools/test/haul.test.ts
import test from 'node:test';
import assert from 'node:assert/strict';
import { newGame, greenfield, cmd, run, fmt, completeWP, STEPS_PER_HOUR } from './kit.ts';
import { ZONES, EDGE_PORTS, PROPS, zoneById } from '../../src/sim/layout.ts';
import { SIM_DT } from '../../src/sim/config.ts';
import { PumpTruck } from '../../src/sim/agents/trucks.ts';
import { DumpTruck } from '../../src/sim/agents/earthmovers.ts';
import { PILE_H, STOCK_FACE } from '../../src/sim/earthworks.ts';
import type { World } from '../../src/sim/world.ts';
import type { Vehicle } from '../../src/sim/vehicle.ts';

const RAMP = { x0: 26, z0: 18.6, x1: 42.5, z1: 24 };            // pit C ramp (single lane)
const PIT_C_AREA = { x0: 14, z0: 0, x1: 53, z1: 27 };            // pit, ramp mouth, holding bay
const inside = (r: typeof RAMP, x: number, z: number) => x >= r.x0 && x <= r.x1 && z >= r.z0 && z <= r.z1;
const trucks = (w: World) => w.list.filter((e) => e.kind === 'dumpTruck' && !e.removed && e.active) as Vehicle[];

test('pit C ramp: one truck at a time, the next one waits off the road, nobody pushes through', () => {
  const w = newGame();
  const p0 = w.earth.pits.C.progress(w);
  let twoOnRamp = 0, roadWait = 0;
  const ghosts: string[] = [];
  const ghostPrev = new Map<number, number>();
  const r = run(w, 10, {
    until: (ww) => {
      const ts = trucks(ww);
      const on = ts.filter((t) => inside(RAMP, t.x, t.z));
      if (on.length > 1) twoOnRamp++;
      for (const t of ts) {
        if (t.wait === 'queue' && Math.abs(t.speed) < 0.1 && ww.isRoadAt(t.x, t.z)) roadWait++;
        const g = t.ghostT;
        if (g > 3.3 && !((ghostPrev.get(t.id) ?? 0) > 0) && inside(PIT_C_AREA, t.x, t.z)) {
          const b = t.blocker ? ww.ent(t.blocker) : undefined;
          ghosts.push(`${t.name} at (${t.x.toFixed(1)}, ${t.z.toFixed(1)}) through ${b?.name ?? '?'} at (${b?.x.toFixed(1)}, ${b?.z.toFixed(1)})`);
        }
        ghostPrev.set(t.id, g);
      }
      return false;
    },
  });
  assert.deepEqual(r.violations, [], fmt(r));
  assert.equal(twoOnRamp, 0, `seconds with two trucks on the ramp: ${twoOnRamp}`);
  assert.equal(roadWait, 0, `seconds a truck stood on the road waiting for a lock: ${roadWait}`);
  assert.deepEqual(ghosts, [], 'trucks forced their way through another vehicle around pit C');
  const p1 = w.earth.pits.C.progress(w);
  assert.ok(p1 > p0 + 0.06, `excavation went on (${(p0 * 100).toFixed(0)}% → ${(p1 * 100).toFixed(0)}%)`);
});

test('pit C: an empty truck backs onto its loading spot lined up (turned round above the pit, too tight to turn in); loaded, it drives out nose first', () => {
  // pit C is too tight for a truck's 7 m turning circle: it turns round above (the holding bay, the site road) and
  // backs all the way down the ramp to the excavator; loaded, straight up the ramp — no turning on the pit floor
  const w = newGame();
  const PIT = { x0: 16, z0: 3.5, x1: 42, z1: 24 };
  const st = new Map<number, { x: number; z: number; yaw: number; phase: string; back: number; whole: boolean; hist: { s: number; yaw: number }[]; s: number; yawAcc: number }>();
  const arrivals: string[] = [], askew: string[] = [], loadedBack: string[] = [], spun: string[] = [];
  let backedIn = 0, whole = 0;
  const r = run(w, 4, {
    until: (ww) => {
      for (const t of trucks(ww) as (Vehicle & { phase: string; loaded: boolean; dock: unknown })[]) {
        const p = st.get(t.id);
        if (!p) { st.set(t.id, { x: t.x, z: t.z, yaw: t.yaw, phase: t.phase, back: 0, whole: false, hist: [], s: 0, yawAcc: t.yaw }); continue; }
        const d = Math.hypot(t.x - p.x, t.z - p.z), inPit = inside(PIT, t.x, t.z);
        // (a trip watched from its start: not one already on its way when the run began)
        if (t.phase === 'toLoad' && p.phase !== 'toLoad') { p.back = 0; p.whole = true; }
        if (t.phase === 'toLoad' && t.moveDir < 0) p.back += d;
        if (t.phase === 'toDump' && t.loaded && inPit && t.moveDir < 0 && d > 0.05) loadedBack.push(`${t.name} backed ${d.toFixed(1)} m at (${t.x.toFixed(1)}, ${t.z.toFixed(1)})`);
        if (p.phase === 'toLoad' && t.phase === 'loading') {
          const tk = t.taskId ? ww.tasks.get(t.taskId) : undefined, sp = tk?.d.pit === 'C' ? ww.earth.pits.C.spots[tk.d.exc] : undefined;
          if (sp) {
            const off = Math.hypot(sp.x - t.x, sp.z - t.z), a = Math.abs(Math.atan2(Math.sin(t.yaw - sp.yaw), Math.cos(t.yaw - sp.yaw)));
            arrivals.push(t.name);
            if (!sp.lined || off > 0.3 || a > 5 / 57.3 || t.dock) askew.push(`${t.name} ${off.toFixed(2)} m, ${(a * 57.3).toFixed(0)}° off its spot${sp.lined ? '' : ' (not one to get onto lined up)'}${t.dock ? ', settling onto it' : ''}`);
            if (p.whole) { whole++; if (p.back > 8) backedIn++; }
          }
          p.back = 0; p.whole = false;
        }
        // turning on the pit floor sharper than its turning circle: heading change beyond what the distance driven allows
        p.s += d; p.yawAcc += Math.atan2(Math.sin(t.yaw - p.yaw), Math.cos(t.yaw - p.yaw));
        p.hist.push({ s: p.s, yaw: p.yawAcc });
        while (p.hist.length > 2 && p.s - p.hist[1].s > 3) p.hist.shift();
        let worst = 0;
        for (const q of p.hist) worst = Math.max(worst, Math.abs(p.yawAcc - q.yaw) - (p.s - q.s) / t.turnR);
        if (inPit && worst > 12 / 57.3) { spun.push(`${t.name} at (${t.x.toFixed(1)}, ${t.z.toFixed(1)}) ${(worst * 57.3).toFixed(0)}° too sharp`); p.hist = [{ s: p.s, yaw: p.yawAcc }]; }
        p.x = t.x; p.z = t.z; p.yaw = t.yaw; p.phase = t.phase;
      }
      return false;
    },
  });
  assert.deepEqual(r.violations, [], fmt(r));
  assert.ok(arrivals.length >= 4, `trucks loaded at pit C: ${arrivals.length}`);
  assert.deepEqual(askew, [], 'a truck got to its loading spot not lined up with it');
  assert.ok(whole >= 3 && backedIn === whole, `trucks that backed down onto their spot: ${backedIn} of ${whole} watched from the start of their trip`);
  assert.deepEqual(loadedBack, [], 'a loaded truck backed in the pit');
  assert.deepEqual(spun, [], 'a truck turned sharper than it steers in the pit');
});

test('pit B: trucks and the excavator get in and out without passing through the parked mobile crane', () => {
  const w = greenfield();
  const AREA = { x0: -62, z0: 6, x1: -26, z1: 36 };
  const ghosts: string[] = [];
  const prev = new Map<number, number>();
  const r = run(w, 24, {
    until: (ww) => {
      for (const e of ww.list) {
        if (e.removed || !(e.kind === 'dumpTruck' || e.kind === 'excavator')) continue;
        const v = e as Vehicle, g = v.ghostT;
        const b = v.blocker ? ww.ent(v.blocker) : undefined;
        if (g > 3.3 && !((prev.get(v.id) ?? 0) > 0) && inside(AREA, v.x, v.z) && b?.kind === 'mobileCrane') {
          ghosts.push(`${v.name} at (${v.x.toFixed(1)}, ${v.z.toFixed(1)}) through ${b?.name ?? '?'} at (${b?.x.toFixed(1)}, ${b?.z.toFixed(1)})`);
        }
        prev.set(v.id, g);
      }
      return ww.earth.pits.B.done;
    },
  });
  assert.deepEqual(r.violations, [], fmt(r));
  assert.ok(w.earth.pits.B.done, `pit B dug out within a day (at ${(w.earth.pits.B.progress(w) * 100).toFixed(0)}%)`);
  assert.deepEqual(ghosts, [], 'vehicles forced their way through the mobile crane parked at stand B');
});

test('excavated soil is hauled off site by default (the stockpile does not grow)', () => {
  const w = newGame();
  const v0 = w.earth.stockVolume(w);
  const r = run(w, 8);
  assert.deepEqual(r.violations, [], fmt(r));
  assert.equal(w.stats.n('loadsOn'), 0, 'no loads tipped on site');
  assert.ok(w.stats.n('loadsOff') >= 3, `loads hauled away: ${w.stats.n('loadsOff')}`);
  assert.ok(w.earth.stockVolume(w) <= v0 + 2, `stockpile ${v0.toFixed(0)} → ${w.earth.stockVolume(w).toFixed(0)} m³`);
});

test('keeping backfill soil: the stockpile takes loads only up to what the backfills still need', () => {
  const w = newGame();
  w.settings.haulOffsite = false;
  const reserve = w.earth.backfillReserve(w);
  // a pile already close to the reserve: a load or two more, then everything leaves the site
  const r0 = w.earth.stockRect;
  for (let k = 0; w.earth.stockVolume(w) < reserve - 18 && k < 400; k++) w.terrain.deposit(r0.x0 + 4 + (k % 3) * 2, r0.z1 - 3 - ((k / 3) | 0) % 8, 4, 3, 0.8, r0);
  // (the backfills need more than the pile holds: as much as 80% of what it takes is kept)
  assert.ok(reserve >= 0.8 * w.earth.stockCap - 1, `backfill reserve ${reserve.toFixed(0)} m³ of ${w.earth.stockCap} m³`);
  const r = run(w, 8);
  assert.deepEqual(r.violations, [], fmt(r));
  assert.ok(w.stats.n('loadsOn') >= 1, 'loads tipped on site while short of the reserve');
  assert.ok(w.stats.n('loadsOff') >= 2, `the rest hauled away (${w.stats.n('loadsOff')} loads)`);
  assert.ok(w.earth.stockVolume(w) <= reserve + 13, `stockpile ${w.earth.stockVolume(w).toFixed(0)} m³ vs reserve ${reserve.toFixed(0)} m³`);
});

test('backfill short of soil: trucks bring soil in, tip it on the stockpile as it has room, the loader fills the pit', () => {
  const w = newGame();
  const pit = w.earth.pits.C;
  pit.predig(w, 1); pit.done = true;
  // the basement is built: every prerequisite of the backfill done, deepest first
  const doneDeps = (id: number) => { for (const d of w.wps[id].deps) { if (w.wps[d].state !== 'done') { doneDeps(d); completeWP(w, w.wps[d], 1, 3000); } } };
  doneDeps(w.findWP('C', 'backfill')!.id);
  run(w, 0.1);
  assert.equal(w.findWP('C', 'backfill')!.state, 'active', 'backfill under way');
  const d0 = w.earth.backfillDeficit(w, 'C'), s0 = w.earth.stockVolume(w);
  assert.ok(d0 > s0 + 200, `backfill needs ${d0.toFixed(0)} m³, stockpile holds ${s0.toFixed(0)} m³`);
  // the pile all the while: how much, and how high anywhere in the stockpile area
  const sr = w.earth.stockRect;
  let most = 0, tallest = 0, tallAt = '';
  // (each load tipped from the stand lined up: nose to the gate road, its tail to the toe — the load runs out where its
  // tail points; 2026-12-05 one backed straight round a quarter turn tipped 36° askew, onto the pile)
  const askew: string[] = [], phase = new Map<number, string>();
  // (the face, one machine's at a time: never left with nobody at it while one queues for it — 2026-12-10 a truck
  // queued at its head while it waited off site for room on the pile, the loader that would make it room behind it)
  let idleFace = 0, idleFaceMost = 0;
  const watch = (ww: World) => {
    const fl = ww.locks.m[STOCK_FACE];
    idleFace = fl && !fl.holders.length && fl.queue.length ? idleFace + 20 : 0;  // (looked at every 20 steps)
    idleFaceMost = Math.max(idleFaceMost, idleFace);
    for (const e of ww.list) if (e instanceof DumpTruck && !e.removed) {
      if (e.phase === 'tip' && phase.get(e.id) !== 'tip' && Math.abs(Math.atan2(Math.sin(e.yaw - Math.PI), Math.cos(e.yaw - Math.PI))) > 5 / 57.3) askew.push(`${e.name} ${(e.yaw * 57.3).toFixed(0)}° at (${e.x.toFixed(1)}, ${e.z.toFixed(1)})`);
      phase.set(e.id, e.phase);
    }
    most = Math.max(most, ww.earth.stockVolume(ww));
    for (let z = Math.ceil(sr.z0); z <= sr.z1; z++) for (let x = Math.ceil(sr.x0); x <= sr.x1; x++) {
      const h = ww.terrain.heightAt(x, z);
      if (h > tallest) { tallest = h; tallAt = `(${x}, ${z}) at ${(ww.gm / 60).toFixed(1)} h`; }
    }
    return false;
  };
  const r = run(w, 12, { until: watch });
  assert.deepEqual(r.violations, [], fmt(r));
  // bought in no faster than the pile takes it (2026-12-04: ordered against the deficit alone, loads went on being
  // tipped on a full pile, at a fixed spot once there was no stand, into a 5.5 m cone that buried the loader's bay)
  assert.ok(most <= w.earth.stockCap + 1, `stockpile at most ${most.toFixed(0)} m³ (holds ${w.earth.stockCap})`);
  assert.ok(tallest <= PILE_H + 0.3, `stockpile at most ${tallest.toFixed(2)} m high at ${tallAt} (its shape: ${PILE_H.toFixed(2)} m)`);
  assert.deepEqual(askew, [], 'a truck tipped onto the stockpile not lined up with its stand');
  assert.ok(idleFaceMost < STEPS_PER_HOUR / 60, `the stockpile face left with nobody at it while one queued for it for ${(idleFaceMost / STEPS_PER_HOUR * 60).toFixed(0)} game min`);
  const d1 = w.earth.backfillDeficit(w, 'C'), s1 = w.earth.stockVolume(w);
  assert.ok(w.stats.n('loadsIn') >= 2, `loads bought in: ${w.stats.n('loadsIn')}`);
  assert.ok((w.inv.spent.soil ?? 0) > 0, 'bought-in soil is paid for');
  assert.ok(d0 - d1 > 20, `the loader is filling the pit (${(d0 - d1).toFixed(0)} m³ placed)`);
  // soil on site (placed + still on the pile) grew: it came in by truck
  assert.ok(d0 - d1 + s1 > s0 + 20, `placed ${(d0 - d1).toFixed(0)} m³ + pile ${s1.toFixed(0)} m³ vs ${s0.toFixed(0)} m³ on the pile at the start`);
});

test('every zone in ZONES is reachable from at least one map-edge port and can exit back to one', () => {
  for (const [label, mk] of [['greenfield', greenfield], ['newGame', newGame]] as const) {
    const w = mk();
    const v = new DumpTruck();
    v.name = 'probe';
    w.add(v);
    for (const z of ZONES) {
      const reached = EDGE_PORTS.some((p) => { v.spawnAt(w, p.id); return v.plan(w, { zone: z.id }); });
      assert.ok(reached, `${label}: zone '${z.id}' is not reachable from any edge port`);
      v.placeInZone(z.id);
      const exited = EDGE_PORTS.some((p) => { v.placeInZone(z.id); return v.plan(w, { port: p.id }); });
      assert.ok(exited, `${label}: zone '${z.id}' cannot route out to any edge port`);
    }
  }
});

test('planning to the port a vehicle is already at sends it off site immediately', () => {
  const w = greenfield();
  const v = new DumpTruck();
  v.name = 'probe';
  w.add(v);
  v.spawnAt(w, 'EN');
  assert.equal(v.offsite, false);
  assert.equal(v.plan(w, { port: 'EN' }), true);
  assert.equal(v.offsite, true, 'vehicle at EN planning to EN should transition off site immediately');
  assert.equal(v.active, false);
  assert.equal(v.route.length, 0);
});

test('parked vehicles in park1-park3 do not overlap any road tile', () => {
  const w = greenfield();
  const bad: string[] = [];
  const r = run(w, 16, {
    until: (ww) => {
      for (const e of ww.list) {
        if (e.removed || !(e instanceof DumpTruck)) continue;
        if (e.zoneId.startsWith('park') && e.arrived && Math.abs(e.speed) < 0.05 && e.overlapsRoad(ww)) {
          bad.push(`${e.name} in ${e.zoneId} at (${e.x.toFixed(1)}, ${e.z.toFixed(1)}) yaw=${e.yaw.toFixed(2)}`);
        }
      }
      return false;
    },
  });
  assert.deepEqual(r.violations, [], fmt(r));
  assert.deepEqual(bad, [], 'parked truck overlapped a road tile');
});

test('six dump trucks: renting extra trucks triggers off-site waiting without road queues', () => {
  const w = greenfield();
  for (let k = 0; k < 3; k++) assert.ok(cmd.rent(w, 'dumpTruck'), `rent extra dump truck #${k + 1}`);
  let offsiteWait = 0, roadWait = 0, idleRoad = 0, twoInPit = 0;
  const r = run(w, 24, {
    until: (ww) => {
      const ts = ww.list.filter((e) => !e.removed && e.kind === 'dumpTruck') as Vehicle[];
      for (const id of ['A', 'B', 'D']) {
        const rect = ww.earth.pits[id].rect;
        if (ts.filter((t) => t.active && inside(rect, t.x, t.z)).length > 1) twoInPit++;
      }
      for (const v of ts) {
        if (v.offsite && v.wait === 'queue') offsiteWait++;
        if (v.active && !v.taskId && v.arrived && Math.abs(v.speed) < 0.1 && ww.isRoadAt(v.x, v.z)) idleRoad++;
        if (v.active && v.wait === 'queue' && Math.abs(v.speed) < 0.1 && ww.isRoadAt(v.x, v.z)) {
          const q = Object.entries(ww.locks.m).filter(([, l]) => l.queue.includes(v.id)).map(([k]) => k);
          if (!q.every((k) => k.startsWith('gate:'))) roadWait++;
        }
      }
      return false;
    },
  });
  assert.deepEqual(r.violations, [], fmt(r));
  assert.ok(offsiteWait > 1000, `excess trucks waited off site (${offsiteWait} s)`);
  assert.equal(twoInPit, 0, `seconds with two trucks inside one shallow pit: ${twoInPit}`);
  assert.equal(roadWait, 0, `trucks waited on road for a zone/pit lock: ${roadWait} s`);
  assert.equal(idleRoad, 0, `idle trucks stood on a road: ${idleRoad} s`);
  assert.ok(w.earth.pits.B.done, 'pit B finished with 6 dump trucks');
});

test('parking bays: the cone rows marking them stay clear of trucks and pumps driving in and out', () => {
  // every cone on site (5 per row, 1.2 m apart, 0.2 m base radius), bay markers and the others
  const cones = PROPS.filter((p) => p.type === 'cones').flatMap((p) => [0, 1, 2, 3, 4].map((k) => ({ x: p.x + Math.cos(p.yaw) * (k * 1.2 - 2.4), z: p.z - Math.sin(p.yaw) * (k * 1.2 - 2.4) })));
  const w = greenfield();
  const pump = new PumpTruck(); pump.name = 'probe pump'; w.add(pump);
  const close: string[] = [];
  /** Body-to-cone clearance, checked every step while only `v` moves (no dispatching). */
  const drive = (v: Vehicle, what: string, done: () => boolean) => {
    let min = Infinity, at = '';
    for (let i = 0; i < 20 * 300 && !done(); i++) {
      v.update(w, SIM_DT);
      const fx = Math.sin(v.yaw), fz = Math.cos(v.yaw);
      for (const c of cones) {
        const dx = c.x - v.x, dz = c.z - v.z, al = dx * fx + dz * fz, ac = Math.abs(dx * fz - dz * fx) - v.halfW;
        // (chassis only: a pump's folded boom knuckle projects behind it at boom height, far above a cone)
        const aa = Math.abs(al) - v.halfL;
        const gap = (aa > 0 && ac > 0 ? Math.hypot(aa, ac) : Math.max(aa, ac)) - 0.2;
        if (gap < min) { min = gap; at = `cone (${c.x.toFixed(1)}, ${c.z.toFixed(1)}), ${v.name} at (${v.x.toFixed(1)}, ${v.z.toFixed(1)}) yaw ${v.yaw.toFixed(2)}`; }
      }
    }
    if (min < 0.2) close.push(`${what}: ${min.toFixed(2)} m from ${at}`);
  };
  for (const bay of ['park1', 'park2', 'park3']) {
    const occ = trucks(w).find((t) => t.zoneId === bay)!, pose = zoneById.get(bay)!.pose;
    const away = (v: Vehicle) => () => v.offsite || Math.hypot(v.x - pose.x, v.z - pose.z) > 45 || (v.arrived && v.zoneId !== bay);
    const into = (v: Vehicle, from: string) => {
      v.spawnAt(w, from); w.locks.dequeueAll(v.id); for (const h of [...v.held]) v.releaseLock(w, h);
      w.locks.acquire('z:' + bay, v.id); v.held.push('z:' + bay);
      assert.ok(v.plan(w, { zone: bay }), `${v.name}: no way into ${bay}`);
      drive(v, `${v.name} into ${bay} from ${from}`, () => v.arrived && v.zoneId === bay);
      assert.equal(v.zoneId, bay, `${v.name} did not reach ${bay}`);
    };
    // out to the gate, west (pit B) and east (stockpile) — the last two turn round on the way — and back in
    const out = (v: Vehicle, to: string) => {
      assert.ok(to === 'gate' ? v.plan(w, { port: 'WN' }) : v.plan(w, { zone: to }), `${v.name}: no way from ${bay} to ${to}`);
      drive(v, `${v.name} out of ${bay} to ${to}`, away(v));
      // (no longer driven here: what it holds on its way on — the turn out at the gate — let go, as it would further on)
      w.locks.dequeueAll(v.id); for (const h of [...v.held]) v.releaseLock(w, h);
    };
    for (const to of ['gate', 'pitB', 'stockpile']) { out(occ, to); into(occ, 'EN'); }
    out(occ, 'gate');
    for (const to of ['gate', 'pitB', 'stockpile']) { into(pump, 'EN'); out(pump, to); }
    into(occ, 'WN');
  }
  assert.deepEqual(close, [], 'vehicles came within 0.2 m of (or ran over) a cone');
});

test('pit C: trucks turn off the road into the holding bay at their turning radius', () => {
  const w = newGame();
  // (the strip between the x=50 road and the ramp: in off the far lane it was all but a U-turn on fixed points)
  const STRIP = { x0: 42, z0: 5, x1: 53, z1: 16 };
  const st = new Map<number, { x: number; z: number; yaw: number; s: number; acc: number; h: { s: number; acc: number }[] }>();
  const tight: string[] = [];
  const r = run(w, 3, {
    until: (ww: World) => {
      for (const t of ww.list) {
        if (!(t instanceof DumpTruck) || t.removed || !t.active || t.offsite) continue;
        const p = st.get(t.id) ?? { x: t.x, z: t.z, yaw: t.yaw, s: 0, acc: 0, h: [] };
        const d = Math.hypot(t.x - p.x, t.z - p.z); p.s += d; p.acc += Math.atan2(Math.sin(t.yaw - p.yaw), Math.cos(t.yaw - p.yaw));
        p.h.push({ s: p.s, acc: p.acc }); while (p.h.length > 2 && p.s - p.h[1].s > 3) p.h.shift();
        let worst = 0; for (const q of p.h) worst = Math.max(worst, Math.abs(p.acc - q.acc) - (p.s - q.s) / t.poseR());
        if (worst > 12 / 57.3 && d > 0 && t.x >= STRIP.x0 && t.x <= STRIP.x1 && t.z >= STRIP.z0 && t.z <= STRIP.z1) { tight.push(`${t.name} at (${t.x.toFixed(1)}, ${t.z.toFixed(1)}) ${(worst * 57.3).toFixed(0)}° too sharp`); p.h = [{ s: p.s, acc: p.acc }]; }
        p.x = t.x; p.z = t.z; p.yaw = t.yaw; st.set(t.id, p);
      }
      return false;
    },
  });
  assert.deepEqual(r.violations, [], fmt(r));
  assert.ok(w.stats.n('holdRail') >= 3, `ways into the holding bay planned: ${w.stats.n('holdRail')}`);
  assert.deepEqual(tight.slice(0, 8), [], 'a truck turned sharper than it steers between the road and the holding bay');
});

test('pit C: when the excavator works beside the ramp or deep in the SE corner, trucks still back down the ramp and leave nose first', () => {
  const RAMP_DOWN = { x0: 26, z0: 18.6, x1: 41, z1: 24 };
  const RAMP_SLOPE = { x0: 28, z0: 18.6, x1: 41, z1: 24 };
  const runCase = (label: string, predigFrac: number, excX: number, excZ: number, expectLined: boolean) => {
    const w = newGame();
    const pit = w.earth.pits.C;
    pit.predig(w, predigFrac);
    w.step();
    const exc = w.list.find((e) => e.kind === 'excavator')! as Vehicle & { phase: string };
    exc.x = excX; exc.z = excZ; exc.y = w.groundY(excX, excZ);
    exc.zoneId = pit.zone; exc.arrived = true; exc.route = []; exc.phase = 'select';
    delete pit.spots[exc.id];
    // clear trucks out of pit C and bring one fresh truck from park1
    for (const t of trucks(w) as (Vehicle & { phase: string; loaded: boolean })[]) {
      if (inside(PIT_C_AREA, t.x, t.z)) { t.placeInZone('park1'); t.phase = ''; t.loaded = false; }
    }
    for (const k of ['ramp:C', 'z:pitC', 'slot:' + exc.id]) { const l = w.locks.m[k]; if (l) { l.holders = []; l.queue = []; } }
    pit.loading[exc.id] = 0;

    let noseDown = 0, loadedBack = 0, rampSpin = 0, completed = 0;
    const prev = new Map<number, { x: number; z: number; yaw: number; phase: string; run: number }>();
    for (let i = 0; i < 4800 * 2.5 && completed < 1; i++) {
      w.step();
      if (i % 2) continue;
      for (const t of trucks(w) as (Vehicle & { phase: string; loaded: boolean })[]) {
        const p = prev.get(t.id);
        if (!p) { prev.set(t.id, { x: t.x, z: t.z, yaw: t.yaw, phase: t.phase, run: 0 }); continue; }
        const d = Math.hypot(t.x - p.x, t.z - p.z);
        const dy = Math.atan2(Math.sin(t.yaw - p.yaw), Math.cos(t.yaw - p.yaw));
        if (t.phase === 'toLoad' && t.moveDir > 0 && inside(RAMP_DOWN, t.x, t.z) && Math.cos(t.yaw + Math.PI / 2) > 0.5) noseDown += d;
        if (t.phase === 'toDump' && t.loaded && inside(PIT_C_AREA, t.x, t.z) && t.moveDir < 0) loadedBack += d;
        if (t.phase === 'toDump' && inside(RAMP_SLOPE, t.x, t.z)) {
          p.run = Math.sign(dy) === Math.sign(p.run) ? p.run + dy : dy;
          rampSpin = Math.max(rampSpin, Math.abs(p.run) * 57.3);
        } else p.run = 0;
        if (p.phase === 'toDump' && t.phase === 'toDump' && p.x <= 44 && t.x > 44 && t.loaded) completed++;
        p.x = t.x; p.z = t.z; p.yaw = t.yaw; p.phase = t.phase;
      }
    }
    const sp = pit.spots[exc.id];
    assert.ok(sp, `${label}: excavator chose a loading spot`);
    assert.equal(!!sp.down, true, `${label}: spot marked down so trucks back down the ramp (${JSON.stringify(sp)})`);
    if (expectLined) {
      assert.equal(!!sp.lined, true, `${label}: ramp spot is lined up (${JSON.stringify(sp)})`);
      assert.ok(Math.abs(Math.atan2(Math.sin(sp.yaw - Math.PI / 2), Math.cos(sp.yaw - Math.PI / 2))) < 0.1, `${label}: ramp spot faces east up the ramp`);
    }
    assert.ok(completed >= 1, `${label}: at least one truck completed a loading cycle`);
    assert.ok(noseDown < 1, `${label}: drove nose-first down the ramp (${noseDown.toFixed(1)} m)`);
    assert.ok(loadedBack < 0.5, `${label}: reversed while loaded in pit C (${loadedBack.toFixed(1)} m)`);
    assert.ok(rampSpin < 90, `${label}: U-turned on the ramp (${rampSpin.toFixed(0)}°)`);
  };
  runCase('beside ramp (72% dug)', 0.72, 32.1, 13.8, true);
  runCase('SE corner (85% dug)', 0.85, 35.3, 12.6, false);
});

test('a truck still holding the way into a pit it gave up a haul in takes no new job until it is out and has handed it back', () => {
  // (dropHaul keeps the pit's zone, its lane and the loading slot until the truck is out of the pit: handed another
  // haul there before that, it planned, failed and gave it up again, holding them all along — EARTHWORK.md §9)
  const w = greenfield();
  const tr = w.list.find((e) => e instanceof DumpTruck && !e.removed) as DumpTruck;
  for (let s = 0; s < STEPS_PER_HOUR && !(tr.taskId === 0 && tr.available(w)); s++) w.step();
  assert.ok(tr.taskId === 0 && tr.available(w), 'no idle truck free for work to start from');
  const pit = w.earth.pits.B, lane = zoneById.get(pit.zone)!.lane!;
  for (const way of ['z:' + pit.zone, lane, 'slot:1']) {
    assert.ok(w.locks.acquire(way, tr.id), `${way} taken`); tr.held.push(way);
    assert.equal(tr.available(w), false, `free for work while holding ${way}`);
    w.locks.release(way, tr.id); tr.held.splice(tr.held.indexOf(way), 1);
    assert.equal(tr.available(w), true, `not free for work once ${way} is handed back`);
  }
});
