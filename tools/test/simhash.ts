// Hash of World.serialize() every game hour: two copies of the source run through the same scenario give the same
// lines exactly if a change left every result as it was (docs/PERFORMANCE.md, changes marked 結果不變).
//
// Usage: node --experimental-strip-types --no-warnings tools/test/simhash.ts <demo|green|late|rand<seed>> [hours=6] [root=.]
//   root: the copy to run (a directory with src/ and tools/test/, e.g. `git worktree add ../base HEAD`); this one if left out
//   rand<seed>: the random player of robustness-random-*.test.ts (a command every 2 game hours)
// Compare: simhash.ts demo 24 ../base > a.txt; simhash.ts demo 24 > b.txt; diff a.txt b.txt
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import type { World } from '../../src/sim/world.ts';

const [scen = 'demo', hoursArg = '6', rootArg = ''] = process.argv.slice(2);
const root = rootArg ? resolve(rootArg) : resolve(import.meta.dirname, '../..');
const kit = await import(`${root}/tools/test/kit.ts`) as typeof import('./kit.ts');
const scn = await import(`${root}/src/sim/scenario.ts`) as typeof import('../../src/sim/scenario.ts');
let w: World, act: (() => void) | undefined;
if (scen === 'demo') w = kit.newGame();
else if (scen === 'green') w = kit.greenfield();
else if (scen === 'late') w = scn.lateGame();
else if (/^rand\d+$/.test(scen)) {
  const seed = Number(scen.slice(4)), rp = await import(`${root}/tools/test/randomPlayer.ts`) as typeof import('./randomPlayer.ts');
  w = seed % 2 ? kit.newGame(seed) : kit.greenfield({ seed });
  act = rp.randomPlayer(w, seed);
} else throw new Error(`unknown scenario ${scen}`);
const hours = Number(hoursArg), t0 = performance.now();
for (let h = 1; h <= hours; h++) {
  if (act && h % 2 === 1) act();
  for (let s = 0; s < kit.STEPS_PER_HOUR; s++) w.step();
  console.log(scen, h, createHash('sha1').update(w.serialize()).digest('hex').slice(0, 16));
}
console.error(`${scen} ${hours} h: ${((performance.now() - t0) / (hours * kit.STEPS_PER_HOUR)).toFixed(3)} ms/step`);
