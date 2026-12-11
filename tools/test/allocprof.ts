// Where a simulation step allocates memory (docs/PERFORMANCE.md, M1–M5): V8's sampling heap profiler with the objects
// already collected counted too, so it is the volume allocated, not what is still alive. A step's garbage costs little
// to collect (about 2% of the run) but it is memory traffic, and several runs at once share that.
//
// Usage: node --experimental-strip-types --no-warnings tools/test/allocprof.ts [demo|green|late] [hours=2] [top=40]
//   add --no-turbo-inlining --no-maglev-inlining (before the script) to see a function's own share instead of its
//   caller's: an allocation in an inlined function is counted against the function it was inlined into. The total is
//   then higher than a normal run's (numbers that would have stayed in registers are put on the heap).
// Reading it: `next` is an iterator (for…of over a Map, a Set or their values()); a function that makes no object of
// its own yet is high on the list is passing numbers to, or taking them back from, a function that is not inlined
// (each one a 12-byte heap number).
import inspector from 'node:inspector';
import { greenfield, newGame, STEPS_PER_HOUR } from './kit.ts';
import { lateGame } from '../../src/sim/scenario.ts';

const [scen = 'demo', hoursArg = '2', topArg = '40'] = process.argv.slice(2);
const w = scen === 'green' ? greenfield() : scen === 'late' ? lateGame() : newGame();
interface Node { callFrame: { functionName: string; url: string; lineNumber: number }; selfSize: number; children?: Node[] }
const ses = new inspector.Session(); ses.connect();
const post = <T,>(method: string, params?: object) => new Promise<T>((res, rej) => (ses.post as (m: string, p: object | undefined, cb: (e: Error | null, r: T) => void) => void)(method, params, (e, r) => (e ? rej(e) : res(r))));
await post('HeapProfiler.startSampling', { samplingInterval: 16384, includeObjectsCollectedByMajorGC: true, includeObjectsCollectedByMinorGC: true });
const N = Number(hoursArg) * STEPS_PER_HOUR;
for (let s = 0; s < N; s++) w.step();
const { profile } = await post<{ profile: { head: Node } }>('HeapProfiler.stopSampling');
const self = new Map<string, number>(), incl = new Map<string, number>();
let total = 0;
const walk = (n: Node, stack: string[]) => {
  const k = `${n.callFrame.functionName || '(anon)'} ${n.callFrame.url.split('/').pop()}:${n.callFrame.lineNumber + 1}`;
  const st = stack.includes(k) ? stack : [...stack, k];
  if (n.selfSize) { total += n.selfSize; self.set(k, (self.get(k) ?? 0) + n.selfSize); for (const a of st) incl.set(a, (incl.get(a) ?? 0) + n.selfSize); }
  for (const c of n.children ?? []) walk(c, st);
};
walk(profile.head, []);
const show = (m: Map<string, number>, title: string) => {
  console.log(`\n${title}`);
  for (const [k, v] of [...m].sort((a, b) => b[1] - a[1]).slice(0, Number(topArg))) console.log(`${((v / total) * 100).toFixed(1).padStart(5)}%  ${(v / 1024 / N).toFixed(1).padStart(6)} KB/step  ${k}`);
};
console.log(`# allocprof ${scen}, ${hoursArg} game h = ${N} steps: ${(total / 1048576).toFixed(0)} MB allocated = ${(total / 1024 / N).toFixed(0)} KB/step (sampled every 16 KB)`);
show(self, 'by the function allocating (an inlined function counts as its caller)');
show(incl, 'by the function and everything it calls');
