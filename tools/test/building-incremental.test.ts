// The building view draws only the elements that changed (docs/RENDER.md 階段 3, E7). It must show exactly what a
// view built afresh from the same world shows: the same instances, in the same order, in every mesh. And the curing
// colour worked out in the concrete shader must be the colour that was computed on the CPU before.
//   node --experimental-strip-types --no-warnings --test tools/test/building-incremental.test.ts
import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import * as THREE from 'three';
import { stubCanvasDocument } from './envprobe.ts';
import { BuildingView, cureColor, cureShader } from '../../src/render/buildingView.ts';
import { F } from '../../src/sim/building.ts';
import { greenfield, lateGame, newGame } from '../../src/sim/scenario.ts';
import type { World } from '../../src/sim/world.ts';

stubCanvasDocument();

/** The first difference between what two views of one building draw, or '' if they draw the same. */
function difference(a: BuildingView, b: BuildingView): string {
  for (const name of Object.keys(b.m)) {
    const x = a.m[name], y = b.m[name];
    if (x.count !== y.count) return `${a.b.id}:${name}: ${x.count} instances, ${y.count} when built afresh`;
    if (x.visible !== y.visible) return `${a.b.id}:${name}: visible ${x.visible}, ${y.visible} when built afresh`;
    const xm = x.instanceMatrix.array, ym = y.instanceMatrix.array;
    for (let i = 0; i < x.count * 16; i++) if (xm[i] !== ym[i]) return `${a.b.id}:${name}: matrix of instance ${i >> 4} differs`;
    if (!x.instanceColor !== !y.instanceColor) return `${a.b.id}:${name}: colours on one side only`;
    if (x.instanceColor && y.instanceColor) {
      const xc = x.instanceColor.array, yc = y.instanceColor.array;
      for (let i = 0; i < x.count * 3; i++) if (xc[i] !== yc[i]) return `${a.b.id}:${name}: colour of instance ${Math.floor(i / 3)} differs`;
    }
  }
  return '';
}

/**
 * Run `w` for `steps`, updating one view per building every few steps (never drawing everything afresh on its own),
 * and compare with newly built views every `every` steps. `cut` gives the cutaway level at a step. Returns how many
 * passes the views made and how many instance slots they wrote, for the test to see that they did not redraw it all.
 */
function follow(w: World, steps: number, every: number, cut: (step: number) => number = () => 99) {
  const views = w.buildings.map((b) => { const v = new BuildingView(b); v.heal = 0; return v; });
  let compared = 0, written = 0, drawn = 0, passes = 0;
  const update = (s: number) => {
    for (const v of views) {
      v.update(w, cut(s), 0, 14, 'high');
      let any = false;
      for (const k in v.m) {
        const r = v.m[k].instanceMatrix.updateRanges;
        for (const u of r) { written += u.count / 16; any = true; }
        v.m[k].instanceMatrix.clearUpdateRanges(); v.m[k].instanceColor?.clearUpdateRanges();
      }
      if (any) { passes++; for (const k in v.m) drawn += v.m[k].count; }
    }
  };
  update(0);
  written = 0; drawn = 0; passes = 0;
  for (let s = 1; s <= steps; s++) {
    w.step();
    if (s % 3 === 0) update(s);
    if (s % every === 0) {
      // the simulation announces progress every 16 ticks (b.version), and the ground under a spoil heap not at all:
      // have the views look again now, as the new ones below do
      for (const v of views) v.ver = -1;
      update(s);
      for (const v of views) {
        const fresh = new BuildingView(v.b);
        fresh.update(w, cut(s), 0, 14, 'high');
        assert.equal(difference(v, fresh), '', `step ${s}, game minute ${w.gm.toFixed(1)}`);
        compared++;
      }
    }
  }
  return { compared, written, drawn, passes };
}

test('structure in progress (demo): the incremental view equals a view built afresh', () => {
  const r = follow(newGame(), 9600, 400);
  assert.ok(r.compared >= 24 * 4);
  // a pass writes a small part of what is drawn (it used to rewrite all of it)
  assert.ok(r.passes > 100 && r.written < r.drawn * 0.1, `${r.written} slots written in ${r.passes} passes, ${r.drawn} drawn`);
});

test('facade, fit-out and elevators (late), with the cutaway moving: equal to a view built afresh', () => {
  const r = follow(lateGame(), 7200, 400, (s) => (s < 2400 ? 99 : s < 4800 ? 3 : s < 6000 ? 8 : 99));
  assert.ok(r.compared >= 18 * 4);
});

test('piling and excavation (empty lot): equal to a view built afresh', () => {
  const r = follow(greenfield(), 9600, 800);
  assert.ok(r.compared >= 12 * 4);
});

test('an element that reads its neighbours is redrawn when they change, without a version bump of its own', () => {
  const w = newGame();
  const A = w.bmap.A;
  const v = new BuildingView(A); v.heal = 0;
  v.update(w, 99, 0);
  // cast the columns under an uncast floor, then (in a second pass) every slab of that floor: the columns' heads rise
  // through the joint only then (slabCast), though the columns themselves have not changed
  const lv = Math.min(...A.elems.filter((e) => e.t === 'slab' && e.lv >= 1 && !(e.st & F.CONC)).map((e) => e.lv));
  const cols = A.elems.filter((e) => e.t === 'col' && e.lv === lv);
  assert.ok(cols.length > 0, `columns under level ${lv}`);
  for (const c of cols) { c.st |= F.REBAR | F.FORM | F.CONC | F.CURED | F.STRIP; c.fill = 1; c.wk = 0; }
  A.version++;
  v.update(w, 99, 0);
  const before = v.m.conc.instanceMatrix.array.slice(0, v.m.conc.count * 16);
  for (const s of A.elems) if (s.t === 'slab' && s.lv === lv) { s.st |= F.CONC; s.fill = 1; s.pourT = w.gm; }
  A.version++;
  v.update(w, 99, 0);
  const fresh = new BuildingView(A);
  fresh.update(w, 99, 0);
  assert.equal(difference(v, fresh), '');
  assert.notDeepEqual(v.m.conc.instanceMatrix.array.slice(0, before.length), before, 'the columns were drawn again');
});

test('the concrete shader is patched, and its colour is the one computed on the CPU', () => {
  const sh = { uniforms: {} as Record<string, { value: unknown }>, vertexShader: THREE.ShaderLib.standard.vertexShader };
  cureShader(sh);
  assert.ok(sh.uniforms.uGm, 'game-minute uniform');
  assert.ok(sh.vertexShader.includes('uniform float uGm;') && sh.vertexShader.includes('instanceColor.x'), 'both replacements took');
  // the shader's arithmetic, transcribed: mix, then the lightness offset in closed form
  const wet = new THREE.Color(0x8f8b85), dry = new THREE.Color(0xdad6cf);
  const glsl = (t: number, j: number, gm: number) => {
    const cured = Math.min(1, Math.max(0, (gm - t) / 300));
    const c = [0, 1, 2].map((k) => wet.toArray()[k] + (dry.toArray()[k] - wet.toArray()[k]) * (0.15 + cured * 0.85));
    const l0 = 0.5 * (Math.max(...c) + Math.min(...c)), l1 = Math.min(1, Math.max(0, l0 + j));
    const chroma = (1 - Math.abs(2 * l1 - 1)) / Math.max(0.00001, 1 - Math.abs(2 * l0 - 1));
    return c.map((x) => l1 + (x - l0) * chroma);
  };
  for (const t of [-1e6, 1000, 1150, 1299.5]) for (const j of [-0.015, 0, 0.0149]) {
    const want = cureColor(t, j, 1300).toArray(), got = glsl(t, j, 1300);
    for (let k = 0; k < 3; k++) assert.ok(Math.abs(want[k] - got[k]) < 1e-6, `t ${t} jitter ${j}: ${got} vs ${want}`);
  }
});
