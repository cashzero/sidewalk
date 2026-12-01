// Seamless (periodic) procedural textures. Values are linear multipliers around ~0.87
// (shaders scale by ~1.15), so they modulate vertex/base colours without shifting hue.
import * as THREE from 'three';
import { hash2 } from '../core/rng.ts';

function pnoise(x: number, y: number, period: number, seed: number): number {
  const xi = Math.floor(x), yi = Math.floor(y);
  const xf = x - xi, yf = y - yi;
  const w = (v: number) => ((v % period) + period) % period;
  const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
  const a = hash2(w(xi), w(yi), seed), b = hash2(w(xi + 1), w(yi), seed);
  const c = hash2(w(xi), w(yi + 1), seed), d = hash2(w(xi + 1), w(yi + 1), seed);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}
/** Tileable fbm over the unit square (u,v in [0,1)). */
export function pfbm(u: number, v: number, freq: number, oct: number, seed: number): number {
  let s = 0, amp = 0.5, n = 0, f = freq;
  for (let o = 0; o < oct; o++) { s += amp * pnoise(u * f, v * f, f, seed + o * 31); n += amp; amp *= 0.5; f *= 2; }
  return s / n;
}

function makeTex(size: number, fill: (img: Float32Array, s: number) => void, post?: (g: CanvasRenderingContext2D, s: number) => void): THREE.Texture {
  const c = document.createElement('canvas'); c.width = c.height = size;
  const g = c.getContext('2d')!;
  const f = new Float32Array(size * size);
  fill(f, size);
  const img = g.createImageData(size, size);
  for (let i = 0; i < f.length; i++) { const v = Math.max(0, Math.min(255, f[i] * 255)); img.data[i * 4] = v; img.data[i * 4 + 1] = v; img.data[i * 4 + 2] = v; img.data[i * 4 + 3] = 255; }
  g.putImageData(img, 0, 0);
  post?.(g, size);
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.NoColorSpace;
  t.anisotropy = 8;
  t.generateMipmaps = true; t.minFilter = THREE.LinearMipmapLinearFilter;
  return t;
}
/** Draw speckles that wrap around the texture edges. */
function speck(g: CanvasRenderingContext2D, s: number, n: number, seed: number, rMin: number, rMax: number, vMin: number, vMax: number, alpha: number, pebble = false) {
  for (let k = 0; k < n; k++) {
    const x = hash2(k, 1, seed) * s, y = hash2(k, 2, seed) * s;
    const r = rMin + hash2(k, 3, seed) * (rMax - rMin);
    const v = Math.round((vMin + hash2(k, 4, seed) * (vMax - vMin)) * 255);
    const rot = hash2(k, 5, seed) * Math.PI;
    const ry = r * (0.55 + hash2(k, 6, seed) * 0.45);
    for (const ox of [-s, 0, s]) for (const oy of [-s, 0, s]) {
      if (x + ox < -rMax - 2 || x + ox > s + rMax + 2 || y + oy < -rMax - 2 || y + oy > s + rMax + 2) continue;
      if (pebble) { // contact shadow below-right, then the stone, then a lit top-left rim
        const d = Math.round(v * 0.62);
        g.fillStyle = `rgba(${d},${d},${d},${alpha * 0.8})`; g.beginPath(); g.ellipse(x + ox + r * 0.3, y + oy + r * 0.35, r, ry, rot, 0, Math.PI * 2); g.fill();
      }
      g.fillStyle = `rgba(${v},${v},${v},${alpha})`;
      g.beginPath(); g.ellipse(x + ox, y + oy, r, ry, rot, 0, Math.PI * 2); g.fill();
      if (pebble) {
        const l = Math.min(255, Math.round(v * 1.12));
        g.fillStyle = `rgba(${l},${l},${l},${alpha * 0.7})`; g.beginPath(); g.ellipse(x + ox - r * 0.25, y + oy - r * 0.25, r * 0.5, ry * 0.5, rot, 0, Math.PI * 2); g.fill();
      }
    }
  }
}

let cache: Record<string, THREE.Texture> | null = null;
export function terrainTextures() {
  if (cache) return cache;
  const soil = makeTex(512, (f, s) => {
    for (let y = 0; y < s; y++) for (let x = 0; x < s; x++) {
      const u = x / s, v = y / s;
      f[y * s + x] = 0.84 + (pfbm(u, v, 4, 4, 11) - 0.5) * 0.14 + (pfbm(u, v, 32, 2, 12) - 0.5) * 0.08 + (hash2(x, y, 13) - 0.5) * 0.04;
    }
  }, (g, s) => { speck(g, s, 1100, 21, 1.4, 3.2, 0.58, 0.74, 0.55); speck(g, s, 700, 22, 1.0, 2.2, 0.96, 1.0, 0.45); speck(g, s, 140, 23, 3.5, 7.5, 0.66, 0.9, 0.75, true); });
  const gravel = makeTex(512, (f, s) => {
    for (let y = 0; y < s; y++) for (let x = 0; x < s; x++) {
      const u = x / s, v = y / s;
      f[y * s + x] = 0.8 + (pfbm(u, v, 8, 3, 31) - 0.5) * 0.1 + (hash2(x, y, 32) - 0.5) * 0.05;
    }
  }, (g, s) => { speck(g, s, 700, 34, 2.5, 5, 0.5, 0.62, 0.45); speck(g, s, 1300, 33, 3, 6.5, 0.64, 0.98, 0.85, true); });
  const macro = makeTex(256, (f, s) => {
    for (let y = 0; y < s; y++) for (let x = 0; x < s; x++) f[y * s + x] = pfbm(x / s, y / s, 3, 5, 51);
  });
  const strata = makeTex(256, (f, s) => {
    for (let y = 0; y < s; y++) for (let x = 0; x < s; x++) {
      const u = x / s, v = y / s;
      const warp = (pfbm(u, v, 3, 3, 61) - 0.5) * 0.35;
      const band = Math.sin((v + warp) * Math.PI * 2 * 4) * 0.06 + Math.sin((v + warp * 0.6) * Math.PI * 2 * 11) * 0.03;
      const streak = (pfbm(u * 1, v, 16, 2, 62) - 0.5) * 0.08; // vertical scrape marks
      f[y * s + x] = 0.8 + band + streak + (hash2(x, y, 63) - 0.5) * 0.05;
    }
  }, (g, s) => speck(g, s, 500, 64, 0.8, 2.5, 0.55, 0.75, 0.4));
  cache = { soil, gravel, macro, strata };
  return cache;
}
