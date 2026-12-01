// People waiting for the construction hoist stand in rows on the landing deck, never inside each other.
import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { newGame } from './kit.ts';

test('the lunch-end rush waits for the hoist in rows on the landing: nobody stands inside anybody, nobody jumps', () => {
  const w = newGame();
  while (w.clock.minOfDay < 12 * 60 + 50) w.step();
  const prev = new Map<number, { x: number; z: number }>();
  let crowded = 0;
  for (let s = 0; s < 20 * 60 * 4 * 0.7; s++) {
    w.step();
    const waiting = w.workers().filter((q) => q.onSite && q.hoistReq && !q.inHoist);
    for (const q of waiting) {
      const p = prev.get(q.id);
      if (p) assert.ok(Math.hypot(q.x - p.x, q.z - p.z) <= 0.05 + 1e-9, `${q.name} walks to their place on the landing`);
    }
    prev.clear();
    for (const q of waiting) prev.set(q.id, { x: q.x, z: q.z });
    for (let a = 0; a < waiting.length; a++) for (let b = a + 1; b < waiting.length; b++) {
      const A = waiting[a], B = waiting[b];
      if (A.mode !== B.mode || A.bId !== B.bId || A.level !== B.level) continue;
      crowded++;
      // still walking up to their places they may pass close; standing in place they keep 0.6 m apart
      if (A.anim === 'idle' && B.anim === 'idle') assert.ok(Math.hypot(A.x - B.x, A.z - B.z) >= 0.55, `${A.name} and ${B.name} wait side by side, not inside each other`);
    }
  }
  assert.ok(crowded > 0, 'several people waited at one landing together');
});
