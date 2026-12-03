// The camera's four standard views and the reset (tools/test/autoplay.test.ts for autoplay): absolute angles (not a turn from where the camera is), reached the
// shorter way round, at the default elevation, keeping what it looks at.
//   node --experimental-strip-types --no-warnings --test tools/test/camera-view.test.ts
import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { CameraRig, VIEWS, VIEW_EL } from '../../src/render/camera.ts';

const listen = { addEventListener() {} };
Object.defineProperty(globalThis, 'window', { configurable: true, value: listen });
const rig = () => new CameraRig({ ...listen, clientHeight: 800 } as unknown as HTMLElement);
const settle = (r: CameraRig) => { for (let i = 0; i < 200; i++) r.update(0.05); };
const wrap = (a: number) => a - 2 * Math.PI * Math.round(a / (2 * Math.PI));

test('the default view is the first standard view (from the south-east, 35°)', () => {
  const r = rig();
  assert.equal(r.view, 'se');
  assert.equal(VIEWS[0].id, 'se');
  assert.ok(Math.abs(r.az - Math.PI / 4) < 1e-9 && Math.abs(r.el - VIEW_EL) < 1e-9);
});

test('each standard view looks from its corner, whatever the camera was turned to', () => {
  // camera position relative to what it looks at: (sin az, cos az) in x / z; north is -z, east +x
  const corner = { se: [1, 1], sw: [-1, 1], nw: [-1, -1], ne: [1, -1] } as const;
  for (const start of [0, 0.3, 2.9, -7.5, 40]) for (const v of VIEWS) {
    const r = rig();
    r.focus(10, -20, 30);
    (r as unknown as { goalAz: number }).goalAz = start; (r as unknown as { goalEl: number }).goalEl = 1.1;
    settle(r);
    const before = r.az;
    r.setView(v.id);
    assert.equal(r.view, v.id);
    settle(r);
    assert.ok(Math.sign(Math.sin(r.az)) === corner[v.id][0] && Math.sign(Math.cos(r.az)) === corner[v.id][1], `${v.id} from ${start}`);
    assert.ok(Math.abs(wrap(r.az - v.az)) < 1e-3 && Math.abs(r.el - VIEW_EL) < 1e-3, 'exact angle and elevation');
    assert.ok(Math.abs(r.az - before) <= Math.PI + 1e-6, 'turns the shorter way round');
    assert.ok(Math.abs(r.target.x - 10) < 1e-3 && Math.abs(r.target.z + 20) < 1e-3 && Math.abs(r.zoom - 30) < 1e-3, 'same place and zoom');
  }
});

test('reset goes back to the default angle from anywhere', () => {
  const r = rig();
  r.turnTo(2.2, 0.9); settle(r);
  assert.equal(r.view, null, 'turned away from the standard views');
  r.resetAngle();
  settle(r);
  assert.equal(r.view, 'se');
  assert.ok(Math.abs(wrap(r.az - Math.PI / 4)) < 1e-3 && Math.abs(r.el - VIEW_EL) < 1e-3);
});
