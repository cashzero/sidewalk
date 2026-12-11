// The browser loop's pacing (src/core/framePacer.ts, docs/PERFORMANCE.md L1), on a made-up clock: it keeps up where it
// can; where it cannot, each frame's simulation stays within its budget and the speed reached drops instead.
//   node --experimental-strip-types --no-warnings --test tools/test/framepacer.test.ts
import test from 'node:test';
import assert from 'node:assert/strict';
import { FramePacer, SIM_MS_MAX, FAST_CARRY, frameMax } from '../../src/core/framePacer.ts';
import { SIM_DT } from '../../src/sim/config.ts';

const VSYNC = 1000 / 60;
/** `frames` frames of a 60 Hz display, the scene taking `render` ms a frame and step k `stepMs(k)` ms: each frame's
 *  simulation time and length (ms), the steps run and the wall time. */
function play(speed: number, frames: number, stepMs: (k: number) => number, o: { render?: number; skip?: number; pacer?: FramePacer; told?: boolean; present?: number } = {}) {
  const pacer = o.pacer ?? new FramePacer(), render = o.render ?? 6;
  let clock = 0, k = 0, gap = 1 / 60, wall = 0;
  const sim: number[] = [], len: number[] = [], acc: number[] = [];
  for (let f = 0; f < frames; f++) {
    const t0 = clock;
    pacer.frame(gap, speed, o.skip ?? 1, () => { clock += stepMs(k++); }, () => clock);
    sim.push(clock - t0); acc.push(pacer.acc);
    // (the loop tells the pacer what the frame took besides the simulation: src/main.ts)
    if (o.told) pacer.spent(render);
    // (`present`: the graphics card shows a frame no sooner than this after the last, whatever the page does)
    const frame = Math.max(VSYNC, o.present ?? 0, Math.ceil((clock - t0 + render) / VSYNC - 1e-9) * VSYNC);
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

// ---- fast forward (docs/PERFORMANCE.md R1): above 16× the simulation has the rest of a longer frame
test('fast forward: 64× is reached at 30 frames a second where the steps fit a frame of that length', () => {
  // 0.5 ms steps, the scene 8 ms: 64× is 42.7 steps a 33 ms frame, 21 ms of them
  const r = play(64, 900, () => 0.5, { render: 8, told: true });
  assert.ok(Math.abs(r.pacer.reached - 64) < 64 * 0.03, `reached ${r.pacer.reached}`);
  const tail = r.len.slice(120);
  assert.ok(tail.every((l) => l <= 1000 / 30 + 1e-6), `a frame of ${Math.max(...tail)} ms`);
  // (without the loop telling what the rest of the frame takes, it stays at half the frame as before)
  const old = play(64, 900, () => 0.5, { render: 8 });
  assert.ok(old.pacer.reached < 56, `reached ${old.pacer.reached} at half the frame`);
});

test('fast forward: steps too dear for 30 frames a second take a frame of 1000/15 ms at 64×, never more; 32× keeps to 33 ms', () => {
  // 0.7 ms steps, the scene 8 ms: 64× is 85 steps a 66.7 ms frame (60 ms), more than the 56.7 ms a frame has left
  const r = play(64, 900, () => 0.7, { render: 8, told: true });
  const tail = r.len.slice(120);
  assert.ok(tail.every((l) => l <= frameMax(64) + 1e-6), `a frame of ${Math.max(...tail)} ms`);
  assert.ok(r.pacer.reached > 52 && r.pacer.reached < 64, `reached ${r.pacer.reached}`);
  for (const s of r.sim.slice(120)) assert.ok(s <= frameMax(64) - 8 - 2 + 0.7 + 1e-9, `a frame simulated ${s} ms`);
  // 32×: 21.3 steps a 33 ms frame; at 1.5 ms a step that is 32 ms, more than the 23 ms a frame has left
  const q = play(32, 900, () => 1.5, { render: 8, told: true });
  const qt = q.len.slice(120);
  assert.ok(qt.every((l) => l <= frameMax(32) + 1e-6), `32×: a frame of ${Math.max(...qt)} ms`);
  assert.ok(q.pacer.reached > 18 && q.pacer.reached < 32, `32×: reached ${q.pacer.reached}`);
});

test('fast forward changes nothing up to 16×, and a heavy scene never leaves the simulation less than before', () => {
  for (const speed of [1, 4, 16]) {
    const a = play(speed, 600, () => 1.2, { render: 9 }), b = play(speed, 600, () => 1.2, { render: 9, told: true });
    assert.deepEqual(b.sim, a.sim, `${speed}×`);
    assert.deepEqual(b.len, a.len, `${speed}×`);
  }
  // the scene alone takes 62 ms a frame: the 66.7 ms frame of 64× has 3 ms left, half the time between frames is more
  const a = play(64, 600, () => 1, { render: 62 }), b = play(64, 600, () => 1, { render: 62, told: true });
  assert.ok(b.steps >= a.steps, `${b.steps} steps against ${a.steps}`);
});

test('fast forward through a skipped night: the steps owed a frame are run while they fit it', () => {
  // 64× with the night skipped is 683 steps a 66.7 ms frame; at 0.06 ms a step they fit a frame of 33 ms (341, 20 ms)
  const r = play(64, 600, () => 0.06, { render: 8, skip: 8, told: true });
  assert.ok(Math.abs(r.pacer.reached - 64) < 64 * 0.03, `reached ${r.pacer.reached}`);
});

test('fast forward where the graphics card is the limit: the simulation has the time the page would stand idle', () => {
  // a frame every 100 ms whatever the page does, 15 ms of it the scene's: 64× is 128 steps a frame, 58 ms at 0.45 ms
  const r = play(64, 400, () => 0.45, { render: 15, told: true, present: 100 });
  assert.ok(Math.abs(r.pacer.reached - 64) < 64 * 0.04, `reached ${r.pacer.reached}`);
  assert.ok(r.len.every((l) => l <= 100 + 1e-6), `a frame of ${Math.max(...r.len)} ms`);
});

test('fast forward: one slow step does not leave the frames after it longer', () => {
  // 64×, 0.7 ms steps (more than a 66.7 ms frame can do), one step of 150 ms
  const r = play(64, 900, (k) => (k === 20000 ? 150 : 0.7), { render: 8, told: true });
  const f = r.sim.findIndex((s) => s >= 150);
  assert.ok(f > 0, 'the slow step was run');
  const after = r.len.slice(f + 1);
  assert.ok(after.length > 100 && after.every((l) => l <= frameMax(64) + 1e-6), `frames of up to ${Math.max(...after)} ms after it`);
});

test('fast forward: a dear stretch is made up for over the cheap steps after it, the frames no longer for it', () => {
  // of every 1600 steps, 400 at 1.5 ms (a plan being worked out, a dozen frames of them) and 1200 at 0.3 ms: 0.6 ms a
  // step on average, which 64× has the time for — but not while the dear ones last
  const cost = (k: number) => (k % 1600 < 400 ? 1.5 : 0.3);
  const over = (r: { steps: number; wall: number }) => (r.steps * SIM_DT) / r.wall;
  const r = play(64, 3000, cost, { render: 8, told: true });
  assert.ok(over(r) > 62.5, `${over(r)}× over the whole run`);
  assert.ok(r.len.slice(120).every((l) => l <= frameMax(64) + 1e-6), `a frame of ${Math.max(...r.len.slice(120))} ms`);
  // what is owed stays bounded: FAST_CARRY frames' worth and a step
  const owedMax = (frameMax(64) / 1000) * 64 * FAST_CARRY + SIM_DT;
  assert.ok(r.acc.every((a) => a <= owedMax + 1e-9), `owed up to ${Math.max(...r.acc)} s`);
  // (kept for one frame only, as at the lower speeds, what the dear stretches could not run is lost)
  const one = new FramePacer(); one.carry = 1;
  const q = play(64, 3000, cost, { render: 8, told: true, pacer: one });
  assert.ok(over(q) < 56, `${over(q)}× keeping one frame's worth`);
});
