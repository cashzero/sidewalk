// The core test suite (npm test): every tools/test/*.test.ts, or the files given, several at a time, the longest
// first (docs/PERFORMANCE.md T3), then how long each file took (T2).
//   node --experimental-strip-types --no-warnings tools/test/run.ts [files...] [--test-name-pattern=...]
// TEST_CONCURRENCY: how many files run at once (default 6).
//
// The order comes from how long each file took last time: tools/test/.out/durations.json (this machine's last runs,
// not in git), else tools/test/durations.json (in git, from a full run). A file neither knows runs first, as if it
// were the longest. (`node --test` itself starts files in name order, whatever order they are given in: the run()
// API keeps the order.)
import { run } from 'node:test';
import { spec } from 'node:test/reporters';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = path.dirname(fileURLToPath(import.meta.url));
const SEED = path.join(dir, 'durations.json');
const LAST = path.join(dir, '.out', 'durations.json');
type Durations = { files: Record<string, number> };
const read = (f: string): Durations | null => (existsSync(f) ? (JSON.parse(readFileSync(f, 'utf8')) as Durations) : null);
const rel = (f: string) => path.relative(dir, f);

const args = process.argv.slice(2);
const patterns = args.filter((a) => a.startsWith('--test-name-pattern=')).map((a) => a.slice('--test-name-pattern='.length));
const named = args.filter((a) => !a.startsWith('--'));
const files = named.length
  ? named.map((f) => path.resolve(f))
  : readdirSync(dir).filter((f) => f.endsWith('.test.ts')).map((f) => path.join(dir, f));

const last = read(LAST), known: Record<string, number> = { ...read(SEED)?.files, ...last?.files };
const took = (f: string) => known[rel(f)] ?? Infinity;
files.sort((a, b) => took(b) - took(a) || a.localeCompare(b));

const concurrency = Number(process.env.TEST_CONCURRENCY) || 6;
const t0 = performance.now();
const per: Record<string, number> = {};
let ok: boolean | null = null;
const stream = run({ files, concurrency, ...(patterns.length ? { testNamePatterns: patterns } : {}) });
stream.on('test:summary', (d: { file?: string; duration_ms: number; success: boolean }) => {
  if (d.file) per[rel(d.file)] = Math.round(d.duration_ms / 100) / 10;
  else ok = d.success;
});
const out = stream.compose(spec);
out.pipe(process.stdout);
out.on('end', () => {
  const wall = (performance.now() - t0) / 1000;
  const rows = Object.entries(per).sort((a, b) => b[1] - a[1]);
  const total = rows.reduce((s, [, t]) => s + t, 0);
  const m = (s: number) => { const r = Math.round(s); return `${Math.floor(r / 60)}:${String(r % 60).padStart(2, '0')}`; };
  console.log(`\ntime per file, longest first (${rows.length} files, ${concurrency} at a time; ${m(total)} in all, ${m(wall)} wall):`);
  for (const [f, t] of rows.slice(0, 15)) console.log(`  ${m(t).padStart(6)}  ${f}`);
  if (rows.length > 15) console.log(`  … ${rows.length - 15} more under ${m(rows[15][1])}`);
  // (only a run of whole files says how long a file takes: a name pattern runs part of it)
  if (!patterns.length) {
    mkdirSync(path.dirname(LAST), { recursive: true });
    writeFileSync(LAST, JSON.stringify({ at: new Date().toISOString(), files: { ...last?.files, ...per } }, null, 1) + '\n');
  }
  process.exitCode = ok ? 0 : 1;
});
