// The excavator's front attachment never goes through the ground: the boom and stick stay out of it, the bucket goes
// into it only where it digs (the teeth into the layer being cut, the bowl scooping it up) and comes straight up out
// of it. Before the clearance checks the bowl and stick went up to 6 m into the bank in almost every drag.
import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { greenfield, newGame, STEPS_PER_HOUR } from './kit.ts';
import type { World } from '../../src/sim/world.ts';
import type { Excavator } from '../../src/sim/agents/earthmovers.ts';
import { excavatorFront } from '../../src/sim/earthmoverGeometry.ts';

/** How deep each part of the front sinks into the terrain (m, over its width): boom, stick, bucket. */
function depths(w: World, ex: Excavator) {
  const at = ex.houseToWorld(w), d = [-Infinity, -Infinity, -Infinity];
  excavatorFront(ex.boom, ex.arm, ex.bucket, (r, h, part, half) => {
    const k = Math.min(part, 2);
    for (const s of [-half, 0, half]) { const p = at(r, h, s); d[k] = Math.max(d[k], w.groundY(p.x, p.z) - p.h); }
  });
  return d;
}

/** Bucket depth allowed per phase (m): sample spacing out of the ground; in the cut the teeth's layer and the bowl
 *  scooping it up below that. */
const BUCKET_IN: Record<string, number> = { penetrate: 0.5, drag: 0.5 };
const OUT = 0.1;

function watch(w: World, hours: number) {
  const bad: string[] = [];
  const lift = new Map<number, number>();
  for (let i = 0; i < hours * STEPS_PER_HOUR; i++) {
    w.step();
    for (const e of w.list) {
      if (e.kind !== 'excavator' || !e.active || !e.taskId) continue;
      const ex = e as Excavator, [boom, stick, bucket] = depths(w, ex);
      const where = `t ${w.t.toFixed(1)} ex${ex.id} ${ex.phase}`;
      if (boom > 0.05 || stick > 0.05) bad.push(`${where}: boom ${boom.toFixed(2)} stick ${stick.toFixed(2)} m into the ground`);
      if (ex.phase === 'lift') {
        // coming up out of the cut: never deeper than the step before
        const before = lift.get(ex.id) ?? BUCKET_IN.drag;
        if (bucket > OUT && bucket > before + 0.01) bad.push(`${where}: bucket sinks back in (${before.toFixed(2)} -> ${bucket.toFixed(2)} m)`);
        lift.set(ex.id, bucket);
      } else {
        lift.delete(ex.id);
        const allow = BUCKET_IN[ex.phase] ?? OUT;
        if (bucket > allow) bad.push(`${where}: bucket ${bucket.toFixed(2)} m into the ground (allowed ${allow})`);
      }
    }
  }
  return bad;
}

test('demo site, deep pit: the excavator digs without its boom, stick or bucket going through the ground', () => {
  const w = newGame(20261130);
  const bad = watch(w, 1);
  assert.equal(bad.length, 0, `${bad.length} steps through the ground:\n${bad.slice(0, 12).join('\n')}`);
  const dug = w.stats.sums.dug ?? 0;
  assert.ok(dug > 18, `the clearance checks leave it digging at its pace (${dug.toFixed(1)} m³ in an hour)`);
});

test('empty lot, shallow pits: clear of the ground, and it keeps digging to the last of the soil it can reach', () => {
  const w = greenfield();
  const bad = watch(w, 8);
  assert.equal(bad.length, 0, `${bad.length} steps through the ground:\n${bad.slice(0, 12).join('\n')}`);
  const dug = w.stats.sums.dug ?? 0;
  assert.ok(dug > 90, `no dig point left out of reach stalls it (${dug.toFixed(1)} m³ in 8 hours)`);
});
