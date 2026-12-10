// The browser loop's pacing (src/core/framePacer.ts, docs/PERFORMANCE.md L1), on a made-up clock: it keeps up where it
// can; where it cannot, each frame's simulation stays within its budget and the speed reached drops instead.
//   node --experimental-strip-types --no-warnings --test tools/test/framepacer.test.ts
import test from 'node:test';
import assert from 'node:assert/strict';
import { FramePacer, SIM_MS_MAX } from '../../src/core/framePacer.ts';
import { SIM_DT } from '../../src/sim/config.ts';

const VSYNC = 1000 / 60;
/** `frames` frames of a 60 Hz display, the scene taking `render` ms a frame and step k `stepMs(k)` ms: each frame's
 *  simulation time and length (ms), the steps run and the wall time. */
function play(speed: number, frames: number, stepMs: (k: number) => number, o: { render?: number; skip?: number; pacer?: FramePacer } = {}) {
  const pacer = o.pacer ?? new FramePacer(), render = o.render ?? 6;
  let clock = 0, k = 0, gap = 1 / 60, wall = 0;
  const sim: number[] = [], len: number[] = [], acc: number[] = [];
  for (let f = 0; f < frames; f++) {
    const t0 = clock;
    pacer.frame(gap, speed, o.skip ?? 1, () => { clock += stepMs(k++); }, () => clock);
    sim.push(clock - t0); acc.push(pacer.acc);
    const frame = Math.max(VSYNC, Math.ceil((clock - t0 + render) / VSYNC - 1e-9) * VSYNC);
    len.push(frame); wall += frame / 1000; gap = frame / 1000;
  }
  return { pacer, sim, len, acc, steps: k, wall };
}

test('cheap steps: every step owed is run, at the speed chosen, and no frame is cut short', () => {
  for (const speed of [1, 4, 16]) {
    const r = play(speed, 600, () => 0.3);
    const want = (r.wall * speed) / SIM_DT;
    // (what is owed short of a step waits for the next frame)
    assert.ok(r.steps <= want + 1e-6 && r.steps > want - 1 - 1e-6, `${speed}×: ${r.steps} steps, ${want.toFixed(3)} owed`);
    assert.ok(Math.abs(r.pacer.reached - speed) < speed * 0.02, `${speed}×: reached ${r.pacer.reached}`);
    assert.ok(r.len.every((l) => l <= VSYNC + 1e-6), `${speed}×: a frame over one refresh`);
  }
});

test('more than a frame can do: each frame stays within its budget, what is owed stays bounded, the speed reached says so', () => {
  const step = 2;
  const r = play(64, 900, () => step, { render: 10 });
  const tail = r.sim.slice(100);
  for (const s of tail) assert.ok(s <= SIM_MS_MAX + step + 1e-9, `a frame simulated ${s} ms`);
  // frames settle to one length (no frame slower than the one before it making the next slower still)
  const lens = new Set(r.len.slice(200).map((l) => Math.round(l)));
  assert.equal(lens.size, 1, `frame lengths ${[...lens].join(', ')}`);
  // owed time never more than a frame's worth and a step
  const owedMax = (Math.max(...r.len) / 1000) * 64 + SIM_DT;
  assert.ok(r.acc.every((a) => a <= owedMax + 1e-9), `owed up to ${Math.max(...r.acc)} s`);
  assert.ok(r.pacer.cut, 'the last frame was cut short');
  // the speed reached matches the steps run, and is well short of 64×
  const reached = (r.steps * SIM_DT) / r.wall;
  assert.ok(r.pacer.reached < 40 && Math.abs(r.pacer.reached - reached) < reached * 0.1, `reached ${r.pacer.reached} (overall ${reached})`);
});

test('one slow step: the frames after it do not try to make it all up at once', () => {
  // 16×, 1 ms steps, one of 40 ms
  const slowAt = 300;
  const r = play(16, 600, (k) => (k === slowAt ? 40 : 1));
  const f = r.sim.findIndex((s) => s >= 40);
  assert.ok(f > 0);
  // (the budget, half the frame interval, a little over 8 ms after the long frame; and the step it ends on)
  for (let g = f + 1; g < f + 10; g++) assert.ok(r.sim[g] <= 12 + 1e-9, `frame ${g - f} after the slow step simulated ${r.sim[g]} ms`);
  const long = r.len.filter((l) => l > 2 * VSYNC + 1e-6).length;
  assert.equal(long, 1, 'only the frame with the slow step is long');
});

test('paused: nothing is run and nothing owed builds up; a change of speed is measured afresh', () => {
  const pacer = new FramePacer();
  play(4, 120, () => 0.3, { pacer });
  assert.ok(Math.abs(pacer.reached - 4) < 0.1);
  const before = pacer.acc;
  const r = play(0, 120, () => 0.3, { pacer });
  assert.equal(r.steps, 0);
  assert.equal(pacer.acc, before);
  play(16, 10, () => 0.3, { pacer });
  assert.ok(Number.isNaN(pacer.reached), 'not yet measured at the new speed');
});

test('night skip: the speed reached is on the scale of the speed chosen', () => {
  const r = play(4, 600, () => 0.1, { skip: 8 });
  assert.ok(Math.abs(r.pacer.reached - 4) < 0.1, `reached ${r.pacer.reached}`);
  const want = (r.wall * 32) / SIM_DT;
  assert.ok(r.steps <= want + 1e-6 && r.steps > want - 1 - 1e-6, `${r.steps} steps, ${want.toFixed(3)} owed`);
});
