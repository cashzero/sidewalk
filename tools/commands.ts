// Player-command smoke test (quick). The thorough per-command suite is tools/test/commands.test.ts.
import { newGame } from '../src/sim/scenario.ts';
import { TS } from '../src/sim/config.ts';
const w = newGame();
const ex = w.deployMachine('excavator')!; ex.assignZone = 'D';
const dt = w.deployMachine('dumpTruck')!;
const wk = w.hireWorker('rebar')!;
const pad = w.addPad('formwork', 30, -31);
let roads = 0; for (let i = 26; i <= 29; i++) if (w.earth.planRoad(w, i, 13)) roads++;
w.bmap.B.priority = 2;
let truckWorked = false, workerArrived = false, workerWorked = false;
for (let i = 0; i < 20 * 60 * TS * 40; i++) {   // 40 game hours (the dozer grades D before the road)
  w.step();
  if (dt.taskId) truckWorked = true;
  if (wk.onSite) workerArrived = true;
  if (wk.taskId) workerWorked = true;
}
const built = [26, 27, 28, 29].filter((i) => w.roads.at(i, 13) === 2).length;
const fails: string[] = [];
if (ex.assignZone !== 'D') fails.push('excavator lost its zone assignment');
if (!truckWorked) fails.push('rented dump truck never got a task');
if (!workerArrived || !workerWorked) fails.push('hired worker never arrived / worked');
if (!pad) fails.push('storage pad was not placed');
if (roads !== 4 || built !== 4) fails.push(`roads: planned ${roads}/4, built ${built}/4`);
console.log(`truck worked ${truckWorked} | worker arrived ${workerArrived} worked ${workerWorked} | pad ${pad} | roads ${built}/4 | D pit ${(w.earth.pits.D.progress(w) * 100).toFixed(1)}%`);
console.log(fails.length ? 'FAIL:\n  ' + fails.join('\n  ') : 'PASS');
if (fails.length) process.exitCode = 1;
