// Simulation performance probe (headless): what a sim step costs, where the time goes, and what that means for the
// browser's frame loop at each speed (docs/PERFORMANCE.md).
//
// Usage: node --experimental-strip-types --no-warnings tools/test/simprof.ts [demo|green|late] [hours=6] [top=12] [render ms=10]
//
// Reports
//  - scenario build time, split into the static build and the warm-up steps it runs;
//  - per-step time: mean, percentiles, max, and a histogram;
//  - time by subsystem (World.step phases), by entity kind, and in nested planners (Vehicle.plan, nav A*, road A*);
//  - the slowest steps with the entity updates that made them slow;
//  - V8 garbage-collection pauses;
//  - the browser loop (src/main.ts, its FramePacer) replayed over the measured step times at 1/4/16/32/64×: frame
//    times, frames over budget, frames cut short by the pacer's budget, and the speed actually reached (sim time /
//    wall time), with `render ms` standing in for the scene update and GPU submit of a frame.
//
// Instrumentation wraps methods from outside (no change to src/sim); its own overhead is about 1 µs per wrapped call.
import { PerformanceObserver } from 'node:perf_hooks';
import { greenfield, newGame, STEPS_PER_HOUR } from './kit.ts';
import { lateGame } from '../../src/sim/scenario.ts';
import { ENTITY_CLASSES, World } from '../../src/sim/world.ts';
import { Vehicle } from '../../src/sim/vehicle.ts';
import { GroundNav, RoadNet } from '../../src/sim/nav.ts';
import { SIM_DT } from '../../src/sim/config.ts';
import { FramePacer } from '../../src/core/framePacer.ts';
import type { Entity } from '../../src/sim/entity.ts';

const [scen = 'demo', hoursArg = '6', topArg = '12', renderArg = '10'] = process.argv.slice(2);
const hours = Number(hoursArg), TOP = Number(topArg), RENDER_MS = Number(renderArg);

// ------------------------------------------------------------------ instrumentation
type Acc = { n: number; ms: number; max: number };
const totals = new Map<string, Acc>();
/** Time of each label within the current step (top-level labels only sum to the step). */
let cur = new Map<string, number>();
/** The entity updates of the current step, slowest first after the step. */
let curEnt: { label: string; ms: number }[] = [];
const active = new Set<string>();
const NESTED = new Set(['plan', 'nav.find', 'road.find', 'offHire']);
const nested = (k: string) => NESTED.has(k) || k.startsWith('plan:');
let measuring = false;

function rec(label: string, ms: number) {
  const a = totals.get(label) ?? { n: 0, ms: 0, max: 0 };
  a.n++; a.ms += ms; if (ms > a.max) a.max = ms;
  totals.set(label, a);
  cur.set(label, (cur.get(label) ?? 0) + ms);
}
function wrap(obj: object, name: string, label: string | ((self: unknown) => string), group = typeof label === 'string' ? label : name) {
  const o = obj as Record<string, unknown>;
  const orig = o[name] as (...a: unknown[]) => unknown;
  if (typeof orig !== 'function') throw new Error(`no method ${name}`);
  o[name] = function (this: unknown, ...args: unknown[]) {
    if (!measuring || active.has(group)) return orig.apply(this, args);
    active.add(group);
    const t0 = performance.now();
    try { return orig.apply(this, args); } finally {
      const d = performance.now() - t0;
      active.delete(group);
      const l = typeof label === 'string' ? label : label(this);
      rec(l, d);
      if (group === 'ent') curEnt.push({ label: entLabel(this as Entity), ms: d });
    }
  };
}
function entLabel(e: Entity) {
  const v = e as Entity & { taskId?: number; zoneId?: string };
  return `${e.kind}#${e.id} ${e.name ?? ''} ${e.state}${e.wait ? '/' + e.wait : ''}${v.zoneId ? ' @' + v.zoneId : ''}`;
}

function instrument(w: World) {
  wrap(w.nav, 'syncTerrain', 'nav.syncTerrain');
  wrap(w.traffic, 'prepare', 'traffic.prepare');
  wrap(w.construction, 'update', 'construction.update');
  wrap(w.earth, 'update', 'earth.update');
  wrap(w.logistics, 'update', 'logistics.update');
  wrap(w.tasks, 'assignPass', 'tasks.assignPass');
  wrap(w.logistics, 'tickPours', 'logistics.tickPours');
  wrap(w.traffic, 'updateCity', 'traffic.updateCity');
  wrap(w.stats, 'accumulate', 'stats.accumulate');
}
// entity classes: one group so a subclass calling super.update is counted once
const protos = new Set<object>();
for (const C of Object.values(ENTITY_CLASSES)) protos.add(C.prototype);
for (const p of protos) if (Object.prototype.hasOwnProperty.call(p, 'update')) wrap(p, 'update', (self) => 'ent:' + (self as Entity).kind, 'ent');
// classes that inherit update from a parent: wrap on the parent once (covered above when the parent is registered)
wrap(Vehicle.prototype, 'offHireStep', 'offHire');
wrap(Vehicle.prototype, 'plan', (self) => 'plan:' + (self as Entity).kind, 'plan');
wrap(GroundNav.prototype, 'find', 'nav.find');
wrap(RoadNet.prototype, 'find', 'road.find');

// GC pauses
const gc: { t: number; ms: number; kind: number }[] = [];
new PerformanceObserver((list) => {
  for (const e of list.getEntries()) gc.push({ t: e.startTime, ms: e.duration, kind: (e as unknown as { detail?: { kind?: number } }).detail?.kind ?? 0 });
}).observe({ entryTypes: ['gc'] });

// ------------------------------------------------------------------ build
const tb0 = performance.now();
let warmSteps = 0, warmMs = 0;
// time the warm-up steps the scenario builders run (World.step before the world is handed back)
const origStep = World.prototype.step;
World.prototype.step = function (this: World, dt?: number) {
  if (measuring) return origStep.call(this, dt);
  const t0 = performance.now(); origStep.call(this, dt); warmMs += performance.now() - t0; warmSteps++;
};
const w = scen === 'green' ? greenfield() : scen === 'late' ? lateGame() : newGame();
World.prototype.step = origStep;
const buildMs = performance.now() - tb0;
instrument(w);

// ------------------------------------------------------------------ run
const N = Math.round(hours * STEPS_PER_HOUR);
const stepMs = new Float64Array(N), stepNight = new Uint8Array(N), stepEnts = new Uint16Array(N);
type Slow = { i: number; ms: number; when: string; parts: [string, number][]; ents: { label: string; ms: number }[] };
const slow: Slow[] = [];
const clock = () => `d${w.clock.day} ${String(Math.floor(w.clock.minOfDay / 60)).padStart(2, '0')}:${String(Math.floor(w.clock.minOfDay % 60)).padStart(2, '0')}`;
measuring = true;
const run0 = performance.now();
let entMax = 0;
for (let i = 0; i < N; i++) {
  cur = new Map(); curEnt = [];
  stepNight[i] = w.settings.nightSkip && !w.isWorkTime() ? 1 : 0;
  const t0 = performance.now();
  w.step();
  const d = performance.now() - t0;
  stepMs[i] = d; stepEnts[i] = w.list.length; entMax = Math.max(entMax, w.list.length);
  if (slow.length < TOP || d > slow[slow.length - 1].ms) {
    let top = 0; for (const [k, v] of cur) if (!nested(k)) top += v;
    const parts: [string, number][] = [...cur].sort((a, b) => b[1] - a[1]);
    parts.push(['(rest of step)', d - top]);
    slow.push({ i, ms: d, when: clock(), parts, ents: curEnt.sort((a, b) => b.ms - a.ms).slice(0, 4) });
    slow.sort((a, b) => b.ms - a.ms); if (slow.length > TOP) slow.pop();
  }
}
const runMs = performance.now() - run0;
measuring = false;

// ------------------------------------------------------------------ report
const f1 = (x: number) => x.toFixed(1), f2 = (x: number) => x.toFixed(2);
const sorted = Float64Array.from(stepMs).sort();
const pct = (p: number) => sorted[Math.min(N - 1, Math.floor(p * N))];
console.log(`# simprof ${scen}, ${hours} game h = ${N} steps, entities ${stepEnts[0]}→${w.list.length} (max ${entMax})`);
console.log(`build ${f1(buildMs)} ms (warm-up ${warmSteps} steps ${f1(warmMs)} ms = ${f2(warmMs / Math.max(1, warmSteps))} ms/step; static ${f1(buildMs - warmMs)} ms)`);
console.log(`run ${f1(runMs)} ms: ${f2(runMs / N)} ms/step, ${f1(N / runMs * 1000)} steps/s = ${f1(N * SIM_DT / (runMs / 1000))}× real time`);
console.log(`step ms: p50 ${f2(pct(0.5))} p90 ${f2(pct(0.9))} p99 ${f2(pct(0.99))} p99.9 ${f2(pct(0.999))} max ${f2(sorted[N - 1])}`);
const bins = [0.5, 1, 2, 5, 10, 20, 50, 100, 1e9];
let lo = 0; const hist: string[] = [];
for (const b of bins) {
  let n = 0, ms = 0; for (let i = 0; i < N; i++) if (stepMs[i] >= lo && stepMs[i] < b) { n++; ms += stepMs[i]; }
  hist.push(`  [${lo}, ${b === 1e9 ? '∞' : b}) ms: ${String(n).padStart(6)} steps ${f1(100 * n / N).padStart(5)}%  time ${f1(100 * ms / runMs).padStart(5)}%`);
  lo = b;
}
console.log('histogram (share of steps, share of run time):\n' + hist.join('\n'));

console.log('per game hour (ms/step mean / max, entities):');
const H = STEPS_PER_HOUR;
for (let h = 0; h * H < N; h++) {
  let s = 0, m = 0; const a = h * H, b = Math.min(N, a + H);
  for (let i = a; i < b; i++) { s += stepMs[i]; if (stepMs[i] > m) m = stepMs[i]; }
  console.log(`  h${h}${stepNight[a] ? ' (off hours)' : ''}: ${f2(s / (b - a))} / ${f1(m)} ms, ${stepEnts[a]} entities`);
}

const tops = [...totals].filter(([k]) => !nested(k)).sort((a, b) => b[1].ms - a[1].ms);
let topSum = 0; for (const [, a] of tops) topSum += a.ms;
console.log(`\ntime by part (top level; rest of step = snapshots, craneWorks, costs, cleanup, loop): total step time ${f1(runMs)} ms`);
for (const [k, a] of tops) console.log(`  ${k.padEnd(24)} ${f1(a.ms).padStart(9)} ms ${f1(100 * a.ms / runMs).padStart(5)}%  calls ${String(a.n).padStart(8)}  ${f2(a.ms / a.n * 1000)} µs/call  max ${f2(a.max)} ms`);
console.log(`  ${'(rest of step)'.padEnd(24)} ${f1(runMs - topSum).padStart(9)} ms ${f1(100 * (runMs - topSum) / runMs).padStart(5)}%`);
console.log('nested (inside the parts above):');
for (const [k, a] of [...totals].filter(([k]) => nested(k)).sort((x, y) => y[1].ms - x[1].ms)) { if (a) console.log(`  ${k.padEnd(24)} ${f1(a.ms).padStart(9)} ms ${f1(100 * a.ms / runMs).padStart(5)}%  calls ${String(a.n).padStart(8)}  ${f2(a.ms / a.n)} ms/call  max ${f2(a.max)} ms`); }

console.log(`\nslowest ${TOP} steps:`);
for (const s of slow) {
  console.log(`  step ${s.i} ${s.when}: ${f1(s.ms)} ms — ${s.parts.filter(([, v]) => v > 0.05 * s.ms).map(([k, v]) => `${k} ${f1(v)}`).join(', ')}`);
  for (const e of s.ents) if (e.ms > 0.05 * s.ms) console.log(`      ${f1(e.ms).padStart(7)} ms  ${e.label}`);
}

await new Promise((r) => setTimeout(r, 50));   // PerformanceObserver delivers asynchronously
const g = gc.filter((e) => e.t >= run0);
let gms = 0, gmax = 0, major = 0; for (const e of g) { gms += e.ms; gmax = Math.max(gmax, e.ms); if (e.kind !== 1) major++; }
console.log(`\nGC: ${g.length} pauses (${major} not minor), ${f1(gms)} ms = ${f1(100 * gms / runMs)}% of run, max ${f1(gmax)} ms`);

// ------------------------------------------------------------------ browser loop replay (src/main.ts loop())
console.log(`\nbrowser loop replay (60 Hz display, ${RENDER_MS} ms per frame for scene update + submit, night skip ×8 as in main.ts):`);
console.log('  speed  frames  sim ms/frame p50 / p95 / max   frames>33ms  frames>100ms  cut short  reached');
for (const speed of [1, 4, 16, 32, 64]) {
  // (the clock the pacer reads moves on by each step's measured time)
  const pacer = new FramePacer();
  let i = 0, clock = 0, gap = 1 / 60, wall = 0, frames = 0, over33 = 0, over100 = 0, cut = 0;
  const fsim: number[] = [];
  while (i < N) {
    const t0 = clock;
    pacer.frame(gap, speed, stepNight[i] ? 8 : 1, () => { if (i < N) clock += stepMs[i++]; }, () => clock);
    const sim = clock - t0;
    // (as the loop tells it: above 16× the simulation has the rest of a longer frame, docs/PERFORMANCE.md R1)
    pacer.spent(RENDER_MS);
    if (pacer.cut) cut++;
    const frame = Math.max(1000 / 60, Math.ceil((sim + RENDER_MS) / (1000 / 60)) * (1000 / 60));   // vsync: whole refresh periods
    wall += frame; frames++; fsim.push(sim);
    if (frame > 33.4) over33++;
    if (frame > 100) over100++;
    gap = frame / 1000;
  }
  fsim.sort((a, b) => a - b);
  const q = (p: number) => fsim[Math.min(fsim.length - 1, Math.floor(p * fsim.length))];
  const reached = (N * SIM_DT) / (wall / 1000);
  console.log(`  ${String(speed).padStart(4)}×  ${String(frames).padStart(6)}  ${f1(q(0.5)).padStart(8)} / ${f1(q(0.95)).padStart(6)} / ${f1(fsim[fsim.length - 1]).padStart(7)}   ${f1(100 * over33 / frames).padStart(9)}%  ${f1(100 * over100 / frames).padStart(10)}%  ${f1(100 * cut / frames).padStart(8)}%  ${f1(reached).padStart(6)}×`);
}
