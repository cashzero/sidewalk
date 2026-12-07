// Unit tests for multi-touch mobile gestures on CameraRig (tap, 1-finger pan, pinch zoom, twist rotate, 2-finger tilt, road-paint pan lock).
import test from 'node:test';
import assert from 'node:assert/strict';
import { CameraRig, TOP_EL, VIEW_EL } from '../../src/render/camera.ts';

if (typeof (globalThis as Record<string, unknown>).window === 'undefined') {
  (globalThis as Record<string, unknown>).window = new EventTarget();
}

class MockCanvas extends EventTarget {
  clientWidth = 390;
  clientHeight = 844;
  setPointerCapture(_id: number) {}
}

function pe(type: string, opts: { id: number; x: number; y: number; pointerType?: string; button?: number; shiftKey?: boolean }) {
  const ev = new Event(type, { cancelable: true }) as unknown as PointerEvent;
  Object.assign(ev, {
    pointerId: opts.id,
    clientX: opts.x,
    clientY: opts.y,
    pointerType: opts.pointerType ?? 'touch',
    button: opts.button ?? 0,
    shiftKey: opts.shiftKey ?? false,
  });
  return ev;
}

test('touch tap within 10 px slop selects without panning, while drag pans without selecting', () => {
  const el = new MockCanvas();
  const rig = new CameraRig(el as unknown as HTMLElement);
  const clicks: [number, number][] = [];
  rig.onClick = (x, y) => clicks.push([x, y]);

  // Slight finger jitter (7 px) still registers as a tap
  el.dispatchEvent(pe('pointerdown', { id: 1, x: 180, y: 400 }));
  el.dispatchEvent(pe('pointermove', { id: 1, x: 185, y: 405 }));
  el.dispatchEvent(pe('pointerup', { id: 1, x: 185, y: 405 }));
  assert.equal(clicks.length, 1, 'touch jitter within 10 px triggers tap');
  assert.deepEqual(clicks[0], [185, 405]);

  // Real drag (50 px) pans the camera and does NOT trigger tap
  const x0 = rig.target.x, z0 = rig.target.z;
  el.dispatchEvent(pe('pointerdown', { id: 2, x: 200, y: 400 }));
  el.dispatchEvent(pe('pointermove', { id: 2, x: 250, y: 420 }));
  el.dispatchEvent(pe('pointerup', { id: 2, x: 250, y: 420 }));
  rig.update(1);
  assert.equal(clicks.length, 1, 'drag does not trigger click');
  assert.ok(Math.hypot(rig.target.x - x0, rig.target.z - z0) > 1, 'drag moved camera target');
  rig.dispose();
});

test('two-finger pinch zooms, twist rotates, parallel vertical drag tilts, and lifting one finger never taps', () => {
  const el = new MockCanvas();
  const rig = new CameraRig(el as unknown as HTMLElement);
  let clicks = 0;
  rig.onClick = () => clicks++;

  // Pinch outward (spread fingers apart -> zoom in, smaller goalZoom)
  const zoom0 = rig.zoom;
  el.dispatchEvent(pe('pointerdown', { id: 1, x: 150, y: 400 }));
  el.dispatchEvent(pe('pointerdown', { id: 2, x: 250, y: 400 }));
  el.dispatchEvent(pe('pointermove', { id: 1, x: 100, y: 400 }));
  el.dispatchEvent(pe('pointermove', { id: 2, x: 300, y: 400 }));
  rig.update(1);
  assert.ok(rig.zoom < zoom0 * 0.75, `pinch out zoomed in (${rig.zoom.toFixed(1)} vs ${zoom0})`);

  // Twist fingers clockwise -> heading increases
  const az0 = rig.heading;
  el.dispatchEvent(pe('pointermove', { id: 1, x: 110, y: 360 }));
  el.dispatchEvent(pe('pointermove', { id: 2, x: 290, y: 440 }));
  assert.ok(rig.heading > az0 + 0.15, `clockwise twist rotated azimuth (${rig.heading.toFixed(2)} vs ${az0.toFixed(2)})`);

  // Lift fingers one by one -> must NOT trigger a stray tap
  el.dispatchEvent(pe('pointerup', { id: 2, x: 290, y: 440 }));
  el.dispatchEvent(pe('pointerup', { id: 1, x: 110, y: 360 }));
  assert.equal(clicks, 0, 'lifting fingers after pinch never triggers click');

  // Two-finger parallel vertical drag -> tilts pitch
  const el0 = rig.pitch;
  el.dispatchEvent(pe('pointerdown', { id: 3, x: 150, y: 400 }));
  el.dispatchEvent(pe('pointerdown', { id: 4, x: 250, y: 400 }));
  el.dispatchEvent(pe('pointermove', { id: 3, x: 150, y: 440 }));
  el.dispatchEvent(pe('pointermove', { id: 4, x: 250, y: 440 }));
  el.dispatchEvent(pe('pointercancel', { id: 3, x: 150, y: 440 }));
  el.dispatchEvent(pe('pointercancel', { id: 4, x: 250, y: 440 }));
  assert.ok(rig.pitch > el0 + 0.1, `parallel vertical drag tilted pitch (${rig.pitch.toFixed(2)} vs ${el0.toFixed(2)})`);
  rig.dispose();
});

test('lockSinglePan suppresses 1-finger pan during road painting while keeping 2-finger pan active', () => {
  const el = new MockCanvas();
  const rig = new CameraRig(el as unknown as HTMLElement);
  rig.lockSinglePan = true;

  const x0 = rig.target.x, z0 = rig.target.z;
  el.dispatchEvent(pe('pointerdown', { id: 1, x: 100, y: 400 }));
  el.dispatchEvent(pe('pointermove', { id: 1, x: 220, y: 400 }));
  el.dispatchEvent(pe('pointerup', { id: 1, x: 220, y: 400 }));
  rig.update(1);
  assert.ok(Math.hypot(rig.target.x - x0, rig.target.z - z0) < 1e-6, '1-finger drag did not pan when locked');

  // Two-finger horizontal pan still works
  el.dispatchEvent(pe('pointerdown', { id: 2, x: 120, y: 400 }));
  el.dispatchEvent(pe('pointerdown', { id: 3, x: 220, y: 400 }));
  el.dispatchEvent(pe('pointermove', { id: 2, x: 200, y: 400 }));
  el.dispatchEvent(pe('pointermove', { id: 3, x: 300, y: 400 }));
  el.dispatchEvent(pe('pointerup', { id: 2, x: 200, y: 400 }));
  el.dispatchEvent(pe('pointerup', { id: 3, x: 300, y: 400 }));
  rig.update(1);
  assert.ok(Math.hypot(rig.target.x - x0, rig.target.z - z0) > 1, '2-finger drag still pans when 1-finger pan is locked');
  rig.dispose();
});

test('topView toggles north-up orthographic plan view and restores prior 3D angle', () => {
  const el = new MockCanvas();
  const rig = new CameraRig(el as unknown as HTMLElement);
  rig.turnTo(-Math.PI / 4, 0.72);
  assert.equal(rig.topView, false);

  assert.equal(rig.toggleTopView(), true);
  assert.equal(rig.topView, true);
  assert.ok(Math.abs(rig.heading) < 1e-6, 'topView orients north-up (az = 0)');
  assert.ok(Math.abs(rig.pitch - TOP_EL) < 1e-6, 'topView reaches TOP_EL');

  // Horizontal right-drag rotates top view without snapping out of TOP_EL
  el.dispatchEvent(pe('pointerdown', { id: 1, x: 200, y: 200, pointerType: 'mouse', button: 2 }));
  el.dispatchEvent(pe('pointermove', { id: 1, x: 260, y: 200, pointerType: 'mouse', button: 2 }));
  el.dispatchEvent(pe('pointerup', { id: 1, x: 260, y: 200, pointerType: 'mouse', button: 2 }));
  assert.equal(rig.topView, true, 'pure horizontal rotate keeps topView active');

  // Toggling off restores the prior 3D heading & pitch
  assert.equal(rig.toggleTopView(), false);
  assert.equal(rig.topView, false);
  assert.ok(Math.abs(rig.pitch - 0.72) < 1e-6, 'toggling off restores previous elevation');
  assert.ok(Math.abs(rig.heading - (-Math.PI / 4)) < 1e-6, 'toggling off restores previous azimuth');

  // Standard corner view cleanly exits topView
  rig.setTopView(true);
  assert.equal(rig.topView, true);
  rig.setView('se');
  assert.equal(rig.topView, false);
  assert.ok(Math.abs(rig.pitch - VIEW_EL) < 1e-6);
  rig.dispose();
});
