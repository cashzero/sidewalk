// Determinism + save/load round-trip check.
import { newGame, buildStatic } from '../src/sim/scenario.ts';
import { World } from '../src/sim/world.ts';
const N = 20 * 60 * 3, M = 20 * 60 * 4;
const a = newGame(); const b = newGame();
for (let i = 0; i < N; i++) { a.step(); b.step(); }
const same = a.serialize() === b.serialize();
console.log('same-seed identical after', N, 'steps:', same);
const json = a.serialize();
const c = new World(); c.load(json, buildStatic);
for (let i = 0; i < M; i++) { a.step(); c.step(); }
const pa = a.overallProgress(), pc = c.overallProgress();
console.log('save/load continued run: progress', (pa * 100).toFixed(3), 'vs', (pc * 100).toFixed(3), '| entities', a.list.length, c.list.length, '| identical:', a.serialize() === c.serialize());
console.log('save size', (json.length / 1024).toFixed(0), 'KB');
const cont = a.serialize() === c.serialize();
if (!same || !cont) { console.log('FAIL: determinism broken'); process.exit(1); }
console.log('PASS');
