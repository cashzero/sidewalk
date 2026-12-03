// Autoplay (src/render/autoplay.ts): the camera takes turns between the whole site and close-ups of what is under
// way, machines at work included; it does not change the simulation.
//   node --experimental-strip-types --no-warnings --test tools/test/autoplay.test.ts
import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import * as THREE from 'three';
import { newGame, baseSite } from '../../src/sim/scenario.ts';
import { SIM_DT } from '../../src/sim/config.ts';
import type { World } from '../../src/sim/world.ts';
import { AutoPlay, CLOSE_PER_WIDE, MIN_S, WIDE, WIDE_S, interest, scenes, type Scene } from '../../src/render/autoplay.ts';
import { CameraRig, VIEWS } from '../../src/render/camera.ts';
import { builtTop } from '../../src/sim/skyline.ts';

const listen = { addEventListener() {} };
Object.defineProperty(globalThis, 'window', { configurable: true, value: listen });
const rig = () => new CameraRig({ ...listen, clientHeight: 800 } as unknown as HTMLElement);
const posOf = (w: World) => (id: number) => { const e = w.ent(id); return e ? new THREE.Vector3(e.x, e.y, e.z) : null; };
/** A morning of work under way: the Demo site an hour after it opens. */
function morning(): World {
  const w = newGame();
  for (let i = 0; i < 20 * 4 * 60; i++) w.step(SIM_DT); // an hour: 20 steps a sim second, 4 sim seconds a game minute
  assert.ok(w.isWorkTime() && !w.isLunch(), `work time: ${w.clock.minOfDay}`);
  return w;
}
const wrap = (a: number) => a - 2 * Math.PI * Math.round(a / (2 * Math.PI));

test('what is under way: machines at work and crews, each really at work and in view from above', () => {
  const w = morning();
  const s = scenes(w);
  assert.ok(s.length >= 3, `scenes: ${s.length}`);
  assert.ok(s.some((x) => x.kind !== 'worker'), `a machine at work among ${s.map((x) => x.kind).join(', ')}`);
  for (const x of s) {
    const e = w.ent(x.id)!;
    assert.ok(interest(w, e) > 0 && ['', 'loading', 'unloading'].includes(e.wait), `${e.name} (${e.state}, wait ${e.wait}) is at work`);
    assert.ok([x.x, x.y, x.z, x.zoom].every(Number.isFinite));
    if (e.kind === 'worker') assert.equal(w.tasks.get(e.taskId)?.state, 'executing');
    if (e.kind === 'worker') assert.ok(!(builtTop(w, x.x, x.z) > x.y + 2.2 && builtTop(w, x.x + 1.5, x.z) > x.y + 2.2 && builtTop(w, x.x - 1.5, x.z) > x.y + 2.2), `${e.name} is not under a slab`);
    // driving about is not work to watch
    assert.ok(!['travel', 'enRoute', 'leaving', 'offsite', 'idle', 'arrive'].includes(e.state), `${e.name}: ${e.state}`);
  }
});

test('autoplay takes turns: the whole site first and after every few close-ups, different subjects, the camera on them', () => {
  const w = morning(), r = rig(), ap = new AutoPlay();
  const shots: { s: Scene | 'wide' | 'idle'; t: number }[] = [];
  let t = 0, off = 0, checked = 0, wideOff = 0;
  ap.onShot = (s) => shots.push({ s, t });
  ap.start();
  const follow = posOf(w);
  // four minutes at 1x: the simulation and the camera both on real time
  for (let i = 0; i < 20 * 240; i++) {
    w.step(SIM_DT);
    ap.update(w, SIM_DT, r, follow);
    r.update(SIM_DT);
    t += SIM_DT;
    // a shot under way for a few seconds: the camera looks at its subject, or at the whole site
    const last = shots[shots.length - 1];
    if (!last || t - last.t < 3) continue;
    if (ap.showing === 'close' && ap.shot && last.s === ap.shot) {
      const p = follow(ap.shot.id)!;
      off = Math.max(off, Math.hypot(r.target.x - p.x, r.target.z - p.z), Math.abs(r.target.y - p.y));
      checked++;
    } else if (ap.showing === 'wide') wideOff = Math.max(wideOff, Math.hypot(r.target.x - WIDE.x, r.target.z - WIDE.z), Math.abs(r.zoom - WIDE.zoom));
  }
  const seq = shots.map((x) => (typeof x.s === 'string' ? x.s : `${x.s.kind}#${x.s.id}`));
  assert.equal(shots[0].s, 'wide', `starts on the whole site: ${seq.join(' ')}`);
  assert.ok(!seq.includes('idle'), 'something under way all along');
  // the whole site after every CLOSE_PER_WIDE close-ups
  const runs = seq.join(' ').split('wide').slice(1, -1).map((x) => x.trim().split(' ').filter(Boolean).length);
  assert.ok(runs.length >= 3 && runs.every((n) => n === CLOSE_PER_WIDE), `close-ups between looks at the whole site: ${runs.join(', ')}`);
  const close = shots.filter((x): x is { s: Scene; t: number } => typeof x.s !== 'string');
  assert.ok(new Set(close.map((x) => x.s.id)).size >= 5, `subjects: ${new Set(close.map((x) => x.s.id)).size}`);
  const kinds = new Set(close.map((x) => x.s.kind));
  assert.ok(kinds.size >= 2 && [...kinds].some((k) => k !== 'worker'), `kinds: ${[...kinds].join(', ')}`);
  for (let i = 1; i < shots.length; i++) {
    const a = shots[i - 1], b = shots[i], len = b.t - a.t;
    if (typeof a.s !== 'string' && typeof b.s !== 'string') assert.notEqual(a.s.id, b.s.id, 'a new close-up is a new subject');
    if (a.s === 'wide') assert.ok(Math.abs(len - WIDE_S) < 0.1, `the whole site for ${len.toFixed(1)} s`);
    else assert.ok(len >= MIN_S - 1e-6, `shot ${i - 1} lasted ${len.toFixed(1)} s`);
  }
  assert.ok(checked > 100 && off < 1.5, `camera within ${off.toFixed(2)} m of its subject`);
  assert.ok(wideOff < 0.5, `camera on the whole site (${wideOff.toFixed(2)})`);
  // when it turns the camera, it turns to one of the four corners
  assert.ok(VIEWS.some((v) => Math.abs(wrap(r.heading - v.az)) < 1e-6));
  ap.stop();
  assert.equal(ap.on, false);
  assert.equal(ap.shot, null);
});

test('with nothing under way it stays on the whole site and says so once', () => {
  const w = baseSite(), r = rig(), ap = new AutoPlay();
  const said: string[] = [];
  ap.onShot = (s) => said.push(typeof s === 'string' ? s : 'close');
  ap.start();
  for (let i = 0; i < 20 * 40; i++) { w.step(SIM_DT); ap.update(w, SIM_DT, r, posOf(w)); r.update(SIM_DT); }
  assert.deepEqual(said, ['wide', 'idle']);
  assert.equal(r.follow, null);
  assert.ok(Math.hypot(r.target.x - WIDE.x, r.target.z - WIDE.z) < 0.5 && Math.abs(r.zoom - WIDE.zoom) < 0.5, 'the whole site');
});

test('watching does not change the simulation', () => {
  const a = morning(), b = morning();
  const ap = new AutoPlay(), r = rig();
  ap.start();
  for (let i = 0; i < 20 * 60; i++) { a.step(SIM_DT); b.step(SIM_DT); ap.update(a, SIM_DT, r, posOf(a)); r.update(SIM_DT); }
  assert.equal(a.serialize(), b.serialize());
});
