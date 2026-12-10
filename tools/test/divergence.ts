// Save/load divergence finder: reproduce a random-player run, save at the end, then step the
// original and the loaded copy side by side and print the first differing JSON paths.
//   node --experimental-strip-types tools/test/divergence.ts <seed> [hours]
import { newGame, greenfield, run, cmd } from './kit.ts';
import { World } from '../../src/sim/world.ts';
import { buildStatic } from '../../src/sim/scenario.ts';
import { TRADES } from '../../src/sim/config.ts';
import { Rng } from '../../src/core/rng.ts';
const seed = Number(process.argv[2] ?? 11), hours = Number(process.argv[3] ?? 72);
const w = seed % 2 ? newGame(seed) : greenfield({ seed });
const rng = new Rng(seed); const r = () => rng.next();
const pick = <T,>(a: readonly T[]) => a[Math.floor(r() * a.length)];
// same command stream as tools/test/randomPlayer.ts (robustness-random-*.test.ts)
const act = () => {
  const k = Math.floor(r() * 10);
  switch (k) {
    case 0: cmd.rent(w, pick(['excavator', 'dumpTruck', 'pump', 'forklift', 'loader'] as const)); break;
    case 1: { const ms = w.list.filter((e) => !e.removed && ['dumpTruck', 'pump', 'loader', 'excavator'].includes(e.kind)); if (ms.length > 1) cmd.offHire(w, pick(ms).id); break; }
    case 2: cmd.hire(w, pick(TRADES)); break;
    case 3: cmd.fire(w, pick(TRADES)); break;
    case 4: cmd.priority(w, pick(['A', 'B', 'C', 'D']), Math.floor(r() * 3)); break;
    case 5: cmd.order(w, pick(['rebar', 'formwork', 'facade', 'mep', 'blocks'] as const), 4); break;
    case 6: cmd.pad(w, pick(['rebar', 'formwork', 'blocks'] as const), -60 + r() * 120, -40 + r() * 80); break;
    case 7: cmd.road(w, 12 + Math.floor(r() * 30), 10 + Math.floor(r() * 22)); break;
    case 8: cmd.setting(w, pick(['nightShift', 'haulOffsite', 'autoProcure'] as const), r() < 0.5); if (!w.settings.autoProcure && r() < 0.7) w.settings.autoProcure = true; break;
    default: { const ex = w.list.find((e) => e.kind === 'excavator' && !e.removed); if (ex) cmd.zone(w, ex.id, pick(['', 'B', 'C', 'D'])); }
  }
};
for (let h = 0; h < hours; h += 2) { act(); run(w, 2); }
const c = new World(); c.load(w.serialize(), buildStatic);
const diff = (a: any, b: any, path: string, out: string[]) => {
  if (out.length > 12) return;
  if (typeof a !== typeof b || a === null || b === null || typeof a !== 'object') { if (a !== b && !(Number.isNaN(a) && Number.isNaN(b))) out.push(`${path}: ${JSON.stringify(a)?.slice(0, 80)} ≠ ${JSON.stringify(b)?.slice(0, 80)}`); return; }
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const k of keys) diff(a[k], b[k], `${path}.${k}`, out);
};
const s0a = JSON.parse(w.serialize()), s0c = JSON.parse(c.serialize());
const d0: string[] = []; diff(s0a, s0c, '', d0);
console.log(d0.length ? `differs right after load:\n  ${d0.join('\n  ')}` : 'identical right after load');
for (let s = 1; s <= 4800; s++) {
  w.step(); c.step();
  if (s % 5 && s > 40) continue;
  const A = w.serialize(), C = c.serialize();
  if (A !== C) {
    const out: string[] = []; diff(JSON.parse(A), JSON.parse(C), '', out);
    console.log(`first divergence by step ${s}:\n  ${out.join('\n  ')}`);
    process.exit(1);
  }
}
console.log('no divergence in 4 h');
