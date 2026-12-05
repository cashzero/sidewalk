import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isTvMode, directionalIndex } from '../../src/ui/tv.ts';

test('TV UA detection and explicit overrides', () => {
  const tvUas = [
    'Mozilla/5.0 (Linux; Android 12; Chromecast GoogleTV) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36',
    'Mozilla/5.0 (Linux; Android TV 11; BRAVIA 4K) AppleWebKit/537.36',
    'Mozilla/5.0 (Linux; AndroidTV) Smart-TV',
    'Mozilla/5.0 (X11; Linux armv7l) HbbTV/1.5.1',
  ];
  for (const ua of tvUas) {
    assert.equal(isTvMode(new URLSearchParams(), ua), true, ua);
    assert.equal(isTvMode(new URLSearchParams('tv=0'), ua), false);
  }
  const desktop = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/140.0.0.0';
  const phone = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) Chrome/140.0.0.0 Mobile Safari/537.36';
  for (const ua of [desktop, phone, '']) {
    assert.equal(isTvMode(new URLSearchParams(), ua), false);
    assert.equal(isTvMode(new URLSearchParams('tv=1'), ua), true);
  }
});

test('D-pad follows rows/columns, reaches scroll content, and stops at edges', () => {
  const box = (x: number, y: number) => ({ left: x, right: x + 48, top: y, bottom: y + 48 });
  const from = box(100, 100);
  assert.equal(directionalIndex(from, [box(160, 160), box(260, 100)], 'ArrowRight'), 1);
  assert.equal(directionalIndex(from, [box(100, 700), box(40, 40)], 'ArrowDown'), 0);
  assert.equal(directionalIndex(from, [box(40, 100), box(100, 40)], 'ArrowLeft'), 0);
  assert.equal(directionalIndex(from, [box(40, 100), box(100, 40)], 'ArrowUp'), 1);
  assert.equal(directionalIndex(from, [from, box(40, 100)], 'ArrowRight'), -1);
});
