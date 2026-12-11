// Rendering kit: palette, procedural textures, materials and geometry helpers.
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { fbm, hash2 } from '../core/rng.ts';
import { pfbm } from './textures.ts';

export const PAL = {
  soil: 0xe9b383, soilDark: 0xd39a68, soilDeep: 0xb8804f, compacted: 0xdcc09a, gravel: 0xd8ccb8,
  asphalt: 0x55595f, sidewalk: 0xcfccc5, curb: 0xb8b4ad, line: 0xf3f2ec, lineYellow: 0xe9c24c,
  concrete: 0xdad6cf, concreteWet: 0x8f8b85, concreteDark: 0xb9b4ac,
  formwork: 0xcf5a30, plywood: 0xcf9f62, rebar: 0x8a4f32, scaffold: 0xd8662d, plank: 0xb8a07e, net: 0x3d7a52,
  yellow: 0xf2b11d, yellowDark: 0xd99a12, dark: 0x2b2e33, steel: 0x8d939a, chrome: 0xc8ccd0, rubber: 0x1d1f22,
  glass: 0x26343e, glassBlue: 0x6f9fc4, white: 0xf2f2ee, red: 0xd2482f, coral: 0xe0663f, blue: 0x2f6fd0, green: 0x3b9a55,
  orange: 0xef7d2a, wood: 0xa97b4f, grass: 0x8cb365, tree: 0x5b9a4a,
};

// ------------------------------------------------------------------ textures
const texCache = new Map<string, THREE.Texture>();
function canvasTex(key: string, size: number, draw: (g: CanvasRenderingContext2D, s: number) => void, srgb = true, repeat = 1): THREE.Texture {
  const k = key + size;
  const hit = texCache.get(k);
  if (hit) return hit;
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d')!;
  draw(g, size);
  const t = new THREE.CanvasTexture(c);
  t.name = key;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(repeat, repeat);
  t.anisotropy = 8;
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  texCache.set(k, t);
  return t;
}
function noiseFill(g: CanvasRenderingContext2D, s: number, base: number, amp: number, freq: number, seed: number, tint: [number, number, number] = [1, 1, 1]) {
  const img = g.createImageData(s, s);
  for (let y = 0; y < s; y++) for (let x = 0; x < s; x++) {
    // periodic value noise (tiles seamlessly without the ring artefacts of a torus mapping)
    const u = x / s, v = y / s;
    const n = pfbm(u, v, freq, 4, seed) * 0.6 + pfbm(u, v, freq * 2, 3, seed + 3) * 0.4;
    const speck = hash2(x, y, seed) > 0.985 ? -0.12 : hash2(x, y, seed + 1) > 0.99 ? 0.08 : 0;
    const val = Math.max(0, Math.min(255, (base + (n - 0.5) * amp + speck) * 255));
    const i = (y * s + x) * 4;
    img.data[i] = val * tint[0]; img.data[i + 1] = val * tint[1]; img.data[i + 2] = val * tint[2]; img.data[i + 3] = 255;
  }
  g.putImageData(img, 0, 0);
}
export const TEX = {
  detail: () => canvasTex('detail', 256, (g, s) => noiseFill(g, s, 0.92, 0.22, 3, 11), true),
  rough: () => canvasTex('rough', 256, (g, s) => noiseFill(g, s, 0.75, 0.4, 5, 13), false),
  asphalt: () => canvasTex('asphalt', 512, (g, s) => {
    noiseFill(g, s, 0.88, 0.16, 6, 21);
    for (let k = 0; k < 900; k++) { g.fillStyle = `rgba(${hash2(k, 1) > 0.5 ? '255,255,255' : '0,0,0'},${0.05 + hash2(k, 2) * 0.07})`; g.fillRect(hash2(k, 3) * s, hash2(k, 4) * s, 1 + hash2(k, 5) * 2, 1 + hash2(k, 6) * 2); }
    // a few repair patches & cracks
    g.strokeStyle = 'rgba(20,20,20,0.18)'; g.lineWidth = 1.2;
    for (let k = 0; k < 6; k++) { g.beginPath(); let x = hash2(k, 7) * s, y = hash2(k, 8) * s; g.moveTo(x, y); for (let q = 0; q < 8; q++) { x += (hash2(k, q + 9) - 0.5) * 30; y += (hash2(k, q + 19) - 0.3) * 20; g.lineTo(x, y); } g.stroke(); }
  }),
  paver: () => canvasTex('paver', 256, (g, s) => {
    noiseFill(g, s, 0.93, 0.08, 4, 31);
    g.strokeStyle = 'rgba(90,85,78,0.35)'; g.lineWidth = 2;
    const n = 8;
    for (let i = 0; i <= n; i++) { g.beginPath(); g.moveTo(0, (i * s) / n); g.lineTo(s, (i * s) / n); g.stroke(); g.beginPath(); g.moveTo((i * s) / n, 0); g.lineTo((i * s) / n, s); g.stroke(); }
  }),
  plywood: () => canvasTex('plywood', 256, (g, s) => {
    noiseFill(g, s, 0.9, 0.12, 2, 41);
    g.globalAlpha = 0.12;
    for (let y = 0; y < s; y += 3) { g.fillStyle = hash2(y, 2) > 0.5 ? '#5a3a1a' : '#ffffff'; g.fillRect(0, y, s, 1); }
    g.globalAlpha = 1;
  }),
  /** Close-up recognizable plywood shuttering panel: wood grain, perimeter frame shadow, cross-rib lines, tie holes & light mortar wear. */
  formwork: () => canvasTex('formwork', 512, (g, s) => {
    noiseFill(g, s, 0.90, 0.14, 3, 43);
    // Longitudinal wood grain streaks
    for (let x = 0; x < s; x += 2) {
      const a = 0.04 + hash2(x, 11, 44) * 0.10;
      g.fillStyle = hash2(x, 12, 44) > 0.45 ? `rgba(72,38,16,${a})` : `rgba(255,235,210,${a * 0.6})`;
      g.fillRect(x, 0, 1 + (hash2(x, 13, 44) > 0.7 ? 1 : 0), s);
    }
    // Subtle cement-slurry scuffs near edges (reused site shuttering look)
    for (let k = 0; k < 48; k++) {
      const rx = hash2(k, 1, 45) * s, ry = hash2(k, 2, 45) * s;
      const r = 14 + hash2(k, 3, 45) * 32;
      g.fillStyle = `rgba(215,212,205,${0.04 + hash2(k, 5, 45) * 0.07})`;
      g.beginPath(); g.arc(rx, ry, r, 0, Math.PI * 2); g.fill();
    }
    // Perimeter panel framing border + inner stiffener band shadows (fillRect-only for headless canvas compatibility)
    const bw = Math.round(s * 0.045);
    const frameRect = (pad: number, t: number, style: string) => {
      g.fillStyle = style;
      g.fillRect(pad, pad, s - 2 * pad, t);
      g.fillRect(pad, s - pad - t, s - 2 * pad, t);
      g.fillRect(pad, pad + t, t, s - 2 * (pad + t));
      g.fillRect(s - pad - t, pad + t, t, s - 2 * (pad + t));
    };
    frameRect(0, bw, 'rgba(55,26,10,0.48)');
    frameRect(bw, 3, 'rgba(255,220,185,0.22)');
    // Internal horizontal cross-rib seam hints + nail dot rows
    g.fillStyle = 'rgba(65,32,12,0.16)';
    for (const fy of [0.33, 0.67]) g.fillRect(bw, Math.round(s * fy) - 4, s - 2 * bw, 8);
    g.fillStyle = 'rgba(42,24,14,0.55)';
    for (const fx of [0.10, 0.50, 0.90]) for (const fy of [0.16, 0.33, 0.50, 0.67, 0.84]) {
      g.beginPath(); g.arc(s * fx, s * fy, 3.2, 0, Math.PI * 2); g.fill();
    }
    // Two form-tie grommet holes with light outer rings (fill-only for headless canvas compatibility)
    for (const fx of [0.28, 0.72]) for (const fy of [0.28, 0.72]) {
      g.fillStyle = 'rgba(225,220,210,0.45)'; g.beginPath(); g.arc(s * fx, s * fy, 9, 0, Math.PI * 2); g.fill();
      g.fillStyle = 'rgba(35,28,24,0.72)'; g.beginPath(); g.arc(s * fx, s * fy, 6.5, 0, Math.PI * 2); g.fill();
    }
  }),
  /** Modular yellow-tan plywood deck sheet texture: wood grain, dark edge sealing, joist nail rows. */
  deckPlywood: () => canvasTex('deckPlywood', 512, (g, s) => {
    noiseFill(g, s, 0.91, 0.13, 3, 47);
    for (let y = 0; y < s; y += 2) {
      const a = 0.04 + hash2(y, 21, 48) * 0.09;
      g.fillStyle = hash2(y, 22, 48) > 0.45 ? `rgba(92,58,24,${a})` : `rgba(255,246,225,${a * 0.65})`;
      g.fillRect(0, y, s, 1 + (hash2(y, 23, 48) > 0.75 ? 1 : 0));
    }
    for (let k = 0; k < 32; k++) {
      g.fillStyle = `rgba(218,215,208,${0.04 + hash2(k, 5, 49) * 0.06})`;
      g.beginPath(); g.arc(hash2(k, 1, 49) * s, hash2(k, 2, 49) * s, 16 + hash2(k, 3, 49) * 28, 0, Math.PI * 2); g.fill();
    }
    // Sealed sheet edge trim
    const bw = Math.round(s * 0.032);
    g.fillStyle = 'rgba(84,48,18,0.45)';
    g.fillRect(0, 0, s, bw); g.fillRect(0, s - bw, s, bw);
    g.fillRect(0, bw, bw, s - 2 * bw); g.fillRect(s - bw, bw, bw, s - 2 * bw);
    // Joist nail-line markings across sheet
    g.fillStyle = 'rgba(65,38,16,0.42)';
    for (const fx of [0.08, 0.36, 0.64, 0.92]) for (let k = 1; k <= 7; k++) {
      g.beginPath(); g.arc(s * fx, (s * k) / 8, 2.5, 0, Math.PI * 2); g.fill();
    }
  }),
  /** Galvanized perforated anti-slip steel scaffold catwalk plank (fill-only 2D calls for headless compatibility). */
  scafPlank: () => canvasTex('scafPlank', 512, (g, s) => {
    noiseFill(g, s, 0.84, 0.10, 3, 61);
    // 3 side-by-side steel plank strips separated by dark seam gaps
    g.fillStyle = 'rgba(28,32,36,0.62)';
    for (const fy of [0.33, 0.67]) g.fillRect(0, Math.round(s * fy) - 4, s, 8);
    // Bright galvanized highlight edges beside seams
    g.fillStyle = 'rgba(245,248,252,0.28)';
    for (const fy of [0.02, 0.35, 0.69]) g.fillRect(0, Math.round(s * fy), s, 5);
    // Staggered anti-slip dimple perforations along each plank strip
    for (let row = 0; row < 9; row++) {
      const y = s * ((row + 0.5) / 9);
      const off = (row % 2) * 16;
      for (let x = 14 + off; x < s - 10; x += 32) {
        g.fillStyle = 'rgba(240,245,250,0.34)';
        g.beginPath(); g.arc(x - 1, y - 1, 5.2, 0, Math.PI * 2); g.fill();
        g.fillStyle = 'rgba(32,36,42,0.68)';
        g.beginPath(); g.arc(x, y, 4.0, 0, Math.PI * 2); g.fill();
      }
    }
    // End hook clamp bars
    g.fillStyle = 'rgba(55,62,68,0.45)';
    g.fillRect(0, 0, 14, s); g.fillRect(s - 14, 0, 14, s);
  }),
  /** Rough-sawn heavy timber lagging plank with horizontal grain, knots, and earthy lower grime (fill-only). */
  timberLagging: () => canvasTex('timberLagging', 512, (g, s) => {
    noiseFill(g, s, 0.88, 0.16, 3, 73);
    // Horizontal rough-sawn grain bands
    for (let y = 0; y < s; y += 2) {
      const a = 0.05 + hash2(y, 17, 74) * 0.12;
      g.fillStyle = hash2(y, 19, 74) > 0.42 ? `rgba(54,32,14,${a})` : `rgba(235,208,172,${a * 0.55})`;
      g.fillRect(0, y, s, 1 + (hash2(y, 23, 74) > 0.65 ? 1 : 0));
    }
    // Natural wood knots
    for (let k = 0; k < 10; k++) {
      const kx = hash2(k, 1, 75) * s, ky = hash2(k, 2, 75) * s, r = 6 + hash2(k, 3, 75) * 11;
      g.fillStyle = 'rgba(42,24,10,0.42)'; g.beginPath(); g.arc(kx, ky, r, 0, Math.PI * 2); g.fill();
      g.fillStyle = 'rgba(68,42,20,0.35)'; g.beginPath(); g.arc(kx, ky, r * 0.55, 0, Math.PI * 2); g.fill();
    }
    // Subtle soil / mud dust scuffs
    for (let k = 0; k < 28; k++) {
      g.fillStyle = `rgba(110,82,52,${0.05 + hash2(k, 4, 76) * 0.08})`;
      g.beginPath(); g.arc(hash2(k, 5, 76) * s, hash2(k, 6, 76) * s, 14 + hash2(k, 7, 76) * 26, 0, Math.PI * 2); g.fill();
    }
    // Darkened top/bottom saw-cut bevel edges
    g.fillStyle = 'rgba(34,20,8,0.45)';
    g.fillRect(0, 0, s, 10); g.fillRect(0, s - 10, s, 10);
  }),
  concrete: () => canvasTex('concrete', 256, (g, s) => {
    noiseFill(g, s, 0.93, 0.14, 5, 51);
    for (let k = 0; k < 140; k++) { g.fillStyle = `rgba(80,80,80,${0.06 + hash2(k, 1) * 0.08})`; g.beginPath(); g.arc(hash2(k, 2) * s, hash2(k, 3) * s, 0.6 + hash2(k, 4) * 1.4, 0, 6.3); g.fill(); }
  }),
  soil: () => canvasTex('soil', 512, (g, s) => {
    noiseFill(g, s, 0.92, 0.2, 7, 61);
    for (let k = 0; k < 2200; k++) { const b = hash2(k, 1); g.fillStyle = `rgba(${b > 0.5 ? '255,245,230' : '90,60,40'},${0.08 + hash2(k, 2) * 0.12})`; g.fillRect(hash2(k, 3) * s, hash2(k, 4) * s, 1 + hash2(k, 5) * 2.2, 1 + hash2(k, 6) * 2.2); }
  }),
  metal: () => canvasTex('metal', 128, (g, s) => noiseFill(g, s, 0.95, 0.1, 6, 71), true),
};

// ------------------------------------------------------------------ materials
type MatOpts = { color: number; rough?: number; metal?: number; map?: THREE.Texture | null; vc?: boolean; emissive?: number; ei?: number; transparent?: boolean; opacity?: number; side?: THREE.Side };
export function mat(o: MatOpts) {
  return new THREE.MeshStandardMaterial({
    color: o.color, roughness: o.rough ?? 0.75, metalness: o.metal ?? 0, map: o.map ?? null, vertexColors: o.vc ?? false,
    emissive: o.emissive ?? 0x000000, emissiveIntensity: o.ei ?? 1, transparent: o.transparent ?? false, opacity: o.opacity ?? 1, side: o.side ?? THREE.FrontSide,
  });
}
let _M: ReturnType<typeof buildMaterials> | null = null;
function buildMaterials() {
  const det = TEX.detail();
  return {
    yellow: mat({ color: PAL.yellow, rough: 0.42, metal: 0.15, vc: true, map: det }),
    yellowDark: mat({ color: PAL.yellowDark, rough: 0.5, metal: 0.15, vc: true }),
    dark: mat({ color: PAL.dark, rough: 0.6, metal: 0.25, vc: true }),
    steel: mat({ color: PAL.steel, rough: 0.45, metal: 0.6, vc: true }),
    chrome: mat({ color: PAL.chrome, rough: 0.2, metal: 0.9 }),
    rubber: mat({ color: PAL.rubber, rough: 0.92, vc: true }),
    glass: new THREE.MeshStandardMaterial({ color: PAL.glass, roughness: 0.08, metalness: 0.3, envMapIntensity: 1.4 }),
    white: mat({ color: PAL.white, rough: 0.45, metal: 0.05, vc: true, map: det }),
    red: mat({ color: PAL.red, rough: 0.5, metal: 0.1, vc: true, map: det }),
    coral: mat({ color: PAL.coral, rough: 0.5, metal: 0.1, vc: true, map: det }),
    blue: mat({ color: PAL.blue, rough: 0.5, metal: 0.1, vc: true, map: det }),
    green: mat({ color: PAL.green, rough: 0.55, metal: 0.05, vc: true, map: det }),
    orange: mat({ color: PAL.orange, rough: 0.5, vc: true }),
    concrete: mat({ color: PAL.concrete, rough: 0.9, map: TEX.concrete() }),
    soilHeap: mat({ color: PAL.soilDark, rough: 1, map: TEX.soil() }),
    lightOn: mat({ color: 0xffffff, emissive: 0xfff2d6, ei: 0, rough: 0.3 }),
    tail: mat({ color: 0x8a1a12, emissive: 0xff2a10, ei: 0, rough: 0.4 }),
    beacon: mat({ color: 0xff9a1a, emissive: 0xff8a00, ei: 0.4, rough: 0.3 }),
  };
}
export function M() { if (!_M) _M = buildMaterials(); return _M; }

/** World metres per screen (drawing-buffer) pixel and the drawing-buffer size; the renderer sets them every frame. */
export const VIEW = { mPerPx: 0.05, w: 1600, h: 900 };
/**
 * Cross-section scale that keeps a thin part (real thickness `real` m) at least `px` pixels wide on screen. Ropes and
 * slings are a few cm thick: zoomed out they are thinner than a pixel, so they break up into dashes and flicker as
 * they move. Zoomed in they keep their real thickness.
 */
export const minWidth = (real: number, px = 1.3) => Math.max(1, (VIEW.mPerPx * px) / real);

let _ropeGeo: THREE.BufferGeometry | null = null;
/** The ribbon every rope is drawn with: four corners, told apart by which end and which side they are on. */
function ropeGeo() {
  if (!_ropeGeo) {
    _ropeGeo = new THREE.BufferGeometry();
    _ropeGeo.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(12), 3));
    _ropeGeo.setAttribute('aEnd', new THREE.Float32BufferAttribute([0, 0, 1, 1], 1));
    _ropeGeo.setAttribute('aSide', new THREE.Float32BufferAttribute([-1, 1, -1, 1], 1));
    _ropeGeo.setIndex([0, 2, 1, 1, 2, 3]);
  }
  return _ropeGeo;
}
const ROPE_VS = `
uniform float uHalf; uniform vec2 uRes;
#ifdef ROPE_SET
attribute vec3 iA; attribute vec3 iB;
#else
uniform vec3 uA; uniform vec3 uB;
#endif
attribute float aEnd; attribute float aSide;
varying float vD;
void main() {
#ifdef ROPE_SET
  vec3 uA = iA, uB = iB;
#endif
  vec4 ca = projectionMatrix * viewMatrix * vec4(uA, 1.0), cb = projectionMatrix * viewMatrix * vec4(uB, 1.0);
  vec2 d = (cb.xy / cb.w - ca.xy / ca.w) * uRes;
  float l = length(d);
  vec2 dir = l > 1e-4 ? d / l : vec2(1.0, 0.0);
  float ext = uHalf + 1.0; // one extra pixel for the anti-aliased fringe
  vec4 c = mix(ca, cb, aEnd);
  c.xy += vec2(-dir.y, dir.x) * aSide * ext * 2.0 / uRes * c.w;
  vD = aSide * ext;
  gl_Position = c;
}`;
const ROPE_FS = `
uniform vec3 uColor; uniform float uHalf; uniform float uFade;
varying float vD;
void main() {
  float cov = clamp(uHalf + 0.5 - abs(vD), 0.0, 1.0);
  if (cov <= 0.003) discard;
  // blending happens in linear light but is seen in sRGB: a half-covered pixel of a dark rope would look much less
  // than half as dark, so a rope straddling two pixels looked thinner than one centred on a pixel. Map coverage so
  // the perceived darkening is proportional to it.
  float a = 1.0 - pow(1.0 - cov * uFade, 2.2);
  gl_FragColor = vec4(uColor, a);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;
/**
 * A rope / sling drawn as a screen-space ribbon of constant pixel width with anti-aliased edges. A thin cylinder
 * covers 1 or 2 pixel columns depending on where it falls between pixels, so a swinging rope looked alternately
 * thick and thin (and broke up when thinner than a pixel). The ribbon keeps its real thickness when that is wider
 * than ~1.4 px and blends its edges by coverage, so its apparent width stays constant as it moves.
 */
export class ScreenRope {
  readonly mesh: THREE.Mesh;
  private u: { uA: { value: THREE.Vector3 }; uB: { value: THREE.Vector3 }; uHalf: { value: number }; uFade: { value: number }; uRes: { value: THREE.Vector2 }; uColor: { value: THREE.Color } };
  private real: number;
  constructor(color: number, real: number) {
    this.real = real;
    this.u = { uA: { value: new THREE.Vector3() }, uB: { value: new THREE.Vector3() }, uHalf: { value: 0.5 }, uFade: { value: 1 }, uRes: { value: new THREE.Vector2(1, 1) }, uColor: { value: new THREE.Color(color) } };
    const m = new THREE.ShaderMaterial({ uniforms: this.u, vertexShader: ROPE_VS, fragmentShader: ROPE_FS, transparent: true, depthWrite: false, side: THREE.DoubleSide });
    this.mesh = new THREE.Mesh(ropeGeo(), m);
    this.mesh.frustumCulled = false; this.mesh.castShadow = false; this.mesh.receiveShadow = false;
    this.mesh.raycast = () => {};
  }
  /** Span the rope between two world points (call every frame: the pixel width follows the zoom). */
  set(a: THREE.Vector3, b: THREE.Vector3) {
    this.u.uA.value.copy(a); this.u.uB.value.copy(b);
    // never narrower than 1 px (thinner ribbons alias); a rope thinner than that is drawn 1 px wide but fainter, so
    // its darkness stays proportional to its real thickness when zoomed out
    const px = this.real / VIEW.mPerPx;
    this.u.uHalf.value = Math.max(0.5, px / 2);
    this.u.uFade.value = Math.min(1, px);
    this.u.uRes.value.set(VIEW.w, VIEW.h);
    this.mesh.position.copy(a).add(b).multiplyScalar(0.5); // for transparent sorting only
  }
}

/**
 * Several ropes of one colour and thickness in one draw call: the legs of a sling, the straps of a basket hitch.
 * Each is drawn as a `ScreenRope` is. A rope has a slot: `set()` shows it between two points, `hide()` takes it away,
 * and `commit()`, once every slot is told for the frame, sends the shown ones.
 */
export class ScreenRopes {
  readonly mesh: THREE.Mesh;
  private u: { uHalf: { value: number }; uFade: { value: number }; uRes: { value: THREE.Vector2 }; uColor: { value: THREE.Color } };
  private real: number;
  private ends: Float32Array;
  private on: Uint8Array;
  private iA: THREE.InstancedBufferAttribute;
  private iB: THREE.InstancedBufferAttribute;
  private geo: THREE.InstancedBufferGeometry;
  constructor(color: number, real: number, slots: number) {
    this.real = real;
    const base = ropeGeo();
    const g = this.geo = new THREE.InstancedBufferGeometry();
    g.setAttribute('position', base.attributes.position); g.setAttribute('aEnd', base.attributes.aEnd); g.setAttribute('aSide', base.attributes.aSide);
    g.setIndex(base.index);
    this.iA = new THREE.InstancedBufferAttribute(new Float32Array(slots * 3), 3); this.iB = new THREE.InstancedBufferAttribute(new Float32Array(slots * 3), 3);
    this.iA.setUsage(THREE.DynamicDrawUsage); this.iB.setUsage(THREE.DynamicDrawUsage);
    g.setAttribute('iA', this.iA); g.setAttribute('iB', this.iB);
    g.instanceCount = 0;
    this.ends = new Float32Array(slots * 6); this.on = new Uint8Array(slots);
    this.u = { uHalf: { value: 0.5 }, uFade: { value: 1 }, uRes: { value: new THREE.Vector2(1, 1) }, uColor: { value: new THREE.Color(color) } };
    const m = new THREE.ShaderMaterial({ uniforms: this.u, defines: { ROPE_SET: '' }, vertexShader: ROPE_VS, fragmentShader: ROPE_FS, transparent: true, depthWrite: false, side: THREE.DoubleSide });
    this.mesh = new THREE.Mesh(g, m);
    this.mesh.frustumCulled = false; this.mesh.castShadow = false; this.mesh.receiveShadow = false; this.mesh.visible = false;
    this.mesh.raycast = () => {};
  }
  get slots() { return this.on.length; }
  /** Whether rope `i` is shown. */
  shown(i: number) { return this.on[i] === 1; }
  /** The two ends of rope `i` (world), as last set. */
  end(i: number, which: 0 | 1, out: THREE.Vector3) { return out.fromArray(this.ends, i * 6 + which * 3); }
  /** Span rope `i` between two world points and show it. */
  set(i: number, a: THREE.Vector3, b: THREE.Vector3) { a.toArray(this.ends, i * 6); b.toArray(this.ends, i * 6 + 3); this.on[i] = 1; }
  hide(i: number) { this.on[i] = 0; }
  hideAll() { this.on.fill(0); }
  /** Send the shown ropes (call every frame they are in view: the pixel width follows the zoom). */
  commit() {
    const A = this.iA.array as Float32Array, B = this.iB.array as Float32Array, E = this.ends;
    let n = 0, mx = 0, my = 0, mz = 0;
    for (let i = 0; i < this.on.length; i++) {
      if (!this.on[i]) continue;
      const e = i * 6, o = n++ * 3;
      A[o] = E[e]; A[o + 1] = E[e + 1]; A[o + 2] = E[e + 2]; B[o] = E[e + 3]; B[o + 1] = E[e + 4]; B[o + 2] = E[e + 5];
      mx += E[e] + E[e + 3]; my += E[e + 1] + E[e + 4]; mz += E[e + 2] + E[e + 5];
    }
    this.geo.instanceCount = n; this.mesh.visible = n > 0;
    if (!n) return;
    markRange(this.iA, 0, n * 3); markRange(this.iB, 0, n * 3);
    const px = this.real / VIEW.mPerPx; // as ScreenRope.set()
    this.u.uHalf.value = Math.max(0.5, px / 2);
    this.u.uFade.value = Math.min(1, px);
    this.u.uRes.value.set(VIEW.w, VIEW.h);
    this.mesh.position.set(mx / (2 * n), my / (2 * n), mz / (2 * n)); // for transparent sorting only
  }
}

// ------------------------------------------------------------------ geometry helpers
export interface PartOpts { x?: number; y?: number; z?: number; rx?: number; ry?: number; rz?: number; r?: number; name?: string; shadow?: boolean }
function place(m: THREE.Object3D, o: PartOpts) {
  m.position.set(o.x ?? 0, o.y ?? 0, o.z ?? 0);
  m.rotation.set(o.rx ?? 0, o.ry ?? 0, o.rz ?? 0);
  if (o.name) m.name = o.name;
  if (m instanceof THREE.Mesh) { m.castShadow = o.shadow ?? true; m.receiveShadow = true; }
  return m;
}
const geoCache = new Map<string, THREE.BufferGeometry>();
export function boxGeo(w: number, h: number, d: number, r = 0) {
  const k = `b${w.toFixed(3)}_${h.toFixed(3)}_${d.toFixed(3)}_${r.toFixed(3)}`;
  let g = geoCache.get(k);
  if (!g) { g = r > 0 ? new RoundedBoxGeometry(w, h, d, 2, Math.min(r, w / 2 - 0.001, h / 2 - 0.001, d / 2 - 0.001)) : new THREE.BoxGeometry(w, h, d); geoCache.set(k, g); }
  return g;
}
export function box(w: number, h: number, d: number, m: THREE.Material, o: PartOpts = {}) {
  return place(new THREE.Mesh(boxGeo(w, h, d, o.r ?? 0), m), o) as THREE.Mesh;
}
export function cyl(rt: number, rb: number, h: number, m: THREE.Material, o: PartOpts & { seg?: number } = {}) {
  const k = `c${rt}_${rb}_${h}_${o.seg ?? 16}`;
  let g = geoCache.get(k);
  if (!g) { g = new THREE.CylinderGeometry(rt, rb, h, o.seg ?? 16); geoCache.set(k, g); }
  return place(new THREE.Mesh(g, m), o) as THREE.Mesh;
}
export function grp(name: string, ...kids: THREE.Object3D[]) {
  const g = new THREE.Group(); g.name = name; for (const k of kids) g.add(k); return g;
}
/** Cylinder geometry between two points (for lattice members, cables). */
export function beamBetween(a: THREE.Vector3, b: THREE.Vector3, r: number, seg = 5): THREE.BufferGeometry {
  const d = new THREE.Vector3().subVectors(b, a);
  const L = d.length();
  const g = new THREE.CylinderGeometry(r, r, L, seg, 1, true);
  g.translate(0, L / 2, 0);
  const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.normalize());
  g.applyQuaternion(q);
  g.translate(a.x, a.y, a.z);
  return g;
}
export function boxBetween(a: THREE.Vector3, b: THREE.Vector3, s: number): THREE.BufferGeometry {
  const d = new THREE.Vector3().subVectors(b, a);
  const L = d.length();
  const g = new THREE.BoxGeometry(s, L, s);
  g.translate(0, L / 2, 0);
  g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.normalize()));
  g.translate(a.x, a.y, a.z);
  return g;
}
export function merge(geos: THREE.BufferGeometry[], keepColor = false): THREE.BufferGeometry {
  const norm = geos.map((g) => { const n = g.index ? g.toNonIndexed() : g; for (const k of Object.keys(n.attributes)) if (k !== 'position' && k !== 'normal' && k !== 'uv' && !(keepColor && k === 'color')) n.deleteAttribute(k); if (!n.attributes.uv) n.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(n.attributes.position.count * 2), 2)); return n; });
  return mergeGeometries(norm, false)!;
}
/**
 * Give every vertex of a geometry one colour (in place; returns it). For parts that differ only in colour and are
 * merged into one mesh with a white vertex-coloured material: `merge(parts.map(...tint), true)`.
 */
export function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex), n = g.attributes.position.count, col = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b; }
  return g.setAttribute('color', new THREE.BufferAttribute(col, 3));
}
/** Extruded profile in the YZ plane (x = thickness), e.g. buckets, dump bodies. */
export function profileGeo(pts: [number, number][], width: number, bevel = 0.03): THREE.BufferGeometry {
  const sh = new THREE.Shape(pts.map(([z, y]) => new THREE.Vector2(z, y)));
  const g = new THREE.ExtrudeGeometry(sh, { depth: width, bevelEnabled: bevel > 0, bevelThickness: bevel, bevelSize: bevel, bevelSegments: 1 });
  g.translate(0, 0, -width / 2);
  g.rotateY(-Math.PI / 2); // shape x->z, extrude along x
  return g;
}

/**
 * Bake grime / ambient darkening into vertex colours: lower parts dirtier, slight
 * per-vertex variation. Geometry is cloned so shared caches are untouched.
 */
export function bakeGrime(root: THREE.Object3D, h = 2.5, strength = 0.35, seed = 1) {
  root.updateMatrixWorld(true);
  const inv = new THREE.Matrix4().copy(root.matrixWorld).invert();
  const v = new THREE.Vector3();
  root.traverse((o) => {
    if (!(o instanceof THREE.Mesh) || o.userData.noGrime) return;
    const m = o.material as THREE.MeshStandardMaterial;
    if (!m || !(m as any).vertexColors) return;
    const g = o.geometry.clone();
    const pos = g.attributes.position;
    const col = new Float32Array(pos.count * 3);
    const mw = new THREE.Matrix4().multiplyMatrices(inv, o.matrixWorld);
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i).applyMatrix4(mw);
      const t = Math.min(1, Math.max(0, v.y / h));
      const dirt = (1 - t * t) * strength;
      const n = fbm(v.x * 1.7 + seed, v.z * 1.7 + v.y * 0.9, 2, seed) - 0.5;
      const c = Math.max(0.35, 1 - dirt + n * 0.12);
      // dirt is warm brown, not grey
      col[i * 3] = c * (1 - dirt * 0.05); col[i * 3 + 1] = c * (1 - dirt * 0.12); col[i * 3 + 2] = c * (1 - dirt * 0.22);
    }
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    o.geometry = g;
  });
}
export function shadowAll(o: THREE.Object3D, cast = true, receive = true) {
  o.traverse((c) => { if (c instanceof THREE.Mesh) { c.castShadow = cast; c.receiveShadow = receive; } });
}

/** Hydraulic cylinder that stretches between two anchor objects. */
export class Piston {
  body: THREE.Mesh; rod: THREE.Mesh; root = new THREE.Group();
  private a: THREE.Object3D; private b: THREE.Object3D;
  private va = new THREE.Vector3(); private vb = new THREE.Vector3();
  constructor(parent: THREE.Object3D, a: THREE.Object3D, b: THREE.Object3D, r = 0.09, bodyLen = 1.3) {
    this.a = a; this.b = b;
    const mm = M();
    this.body = new THREE.Mesh(boxGeo(r * 2, bodyLen, r * 2, r * 0.9), mm.yellowDark); this.body.position.y = bodyLen / 2;
    this.rod = new THREE.Mesh(new THREE.CylinderGeometry(r * 0.45, r * 0.45, 1, 8), mm.chrome); this.rod.position.y = 0.5;
    const rodG = new THREE.Group(); rodG.name = 'rod'; rodG.add(this.rod);
    this.root.add(this.body, rodG);
    this.body.castShadow = true; this.rod.castShadow = true; this.rod.userData.dyn = true; this.body.userData.dyn = true;
    parent.add(this.root);
    (this as any).bodyLen = bodyLen;
  }
  update(parent: THREE.Object3D) {
    parent.updateMatrixWorld(true);
    this.a.getWorldPosition(this.va); this.b.getWorldPosition(this.vb);
    parent.worldToLocal(this.va); parent.worldToLocal(this.vb);
    const d = new THREE.Vector3().subVectors(this.vb, this.va);
    const L = d.length();
    this.root.position.copy(this.va);
    this.root.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.normalize());
    const bl = (this as any).bodyLen as number;
    const rodG = this.root.getObjectByName('rod')!;
    const rl = Math.max(0.1, L - bl * 0.6);
    rodG.position.y = L - rl;
    this.rod.scale.y = rl; this.rod.position.y = rl / 2;
  }
}

// ------------------------------------------------------------------ draw-call reduction
const matCache = new Map<string, THREE.Material>();
function matKey(m: THREE.Material): string {
  const s = m as THREE.MeshStandardMaterial;
  if (!(s as any).isMeshStandardMaterial) return 'u' + m.uuid;
  return [s.color.getHex(), s.roughness, s.metalness, s.map?.uuid ?? '', s.emissive.getHex(), s.emissiveIntensity, s.emissiveMap?.uuid ?? '', s.vertexColors, s.transparent, s.opacity, s.side, s.envMapIntensity].join('|');
}
/** Share materials with identical parameters (lets more meshes merge). */
export function dedupeMaterial(m: THREE.Material): THREE.Material {
  const k = matKey(m);
  const hit = matCache.get(k);
  if (hit) return hit;
  matCache.set(k, m);
  return m;
}
function mergeable(o: THREE.Object3D): o is THREE.Mesh {
  const m = o as THREE.Mesh;
  return !!m.isMesh && !(m as any).isInstancedMesh && !m.name && !m.userData.dyn && m.children.length === 0 && !Array.isArray(m.material);
}
function mergeInto(node: THREE.Object3D, items: { geo: THREE.BufferGeometry; mat: THREE.Material; cast: boolean }[]) {
  const by = new Map<THREE.Material, { geos: THREE.BufferGeometry[]; cast: boolean }>();
  for (const it of items) { let g = by.get(it.mat); if (!g) { g = { geos: [], cast: false }; by.set(it.mat, g); } g.geos.push(it.geo); g.cast ||= it.cast; }
  for (const [mt, g] of by) {
    const vc = !!(mt as any).vertexColors;
    const norm = g.geos.map((x) => plainGeo(x, vc));
    const merged = norm.length === 1 ? norm[0] : mergeGeometries(norm, false);
    if (!merged) continue;
    const mesh = new THREE.Mesh(merged, mt);
    mesh.castShadow = g.cast; mesh.receiveShadow = true;
    node.add(mesh);
  }
}
/**
 * Merge static meshes per material inside every group of a model hierarchy. Named meshes,
 * meshes flagged userData.dyn and groups (moving joints) keep their identity.
 */
export function freeze(root: THREE.Object3D) {
  const visit = (node: THREE.Object3D) => {
    for (const c of [...node.children]) if (!(c as THREE.Mesh).isMesh && c.children.length && !c.userData.noFreeze) visit(c);
    const items: { geo: THREE.BufferGeometry; mat: THREE.Material; cast: boolean }[] = [];
    for (const c of [...node.children]) {
      if (!mergeable(c)) continue;
      c.updateMatrix();
      const geo = c.geometry.clone().applyMatrix4(c.matrix);
      items.push({ geo, mat: dedupeMaterial(c.material as THREE.Material), cast: c.castShadow });
      node.remove(c);
    }
    if (items.length) mergeInto(node, items);
    // named light meshes (headlights, tail lights) that share a name & material
    const named = new Map<string, THREE.Mesh[]>();
    for (const c of node.children) {
      const m = c as THREE.Mesh;
      if (!m.isMesh || !m.name || m.userData.dyn || m.children.length || Array.isArray(m.material) || !['headlight', 'tail'].includes(m.name)) continue;
      const k = m.name + '|' + m.material.uuid; const arr = named.get(k) ?? []; arr.push(m); named.set(k, arr);
    }
    for (const [, arr] of named) {
      if (arr.length < 2) continue;
      const geos = arr.map((m) => { m.updateMatrix(); const g = m.geometry.clone().applyMatrix4(m.matrix); return g.index ? g.toNonIndexed() : g; });
      for (const g of geos) for (const k2 of Object.keys(g.attributes)) if (k2 !== 'position' && k2 !== 'normal' && k2 !== 'uv') g.deleteAttribute(k2);
      const merged = mergeGeometries(geos, false); if (!merged) continue;
      const nm = new THREE.Mesh(merged, arr[0].material); nm.name = arr[0].name; nm.castShadow = false;
      for (const m of arr) node.remove(m);
      node.add(nm);
    }
  };
  visit(root);
  return root;
}
/** Flatten a static subtree into its root's space and merge everything by material. */
export function flattenStatic(root: THREE.Object3D) {
  root.updateMatrixWorld(true);
  const inv = new THREE.Matrix4().copy(root.matrixWorld).invert();
  const items: { geo: THREE.BufferGeometry; mat: THREE.Material; cast: boolean }[] = [];
  const kill: THREE.Object3D[] = [];
  const walk = (node: THREE.Object3D) => {
    for (const c of [...node.children]) {
      if (c.userData.dyn || c.userData.noFreeze) continue;
      if (mergeable(c)) {
        const m = new THREE.Matrix4().multiplyMatrices(inv, c.matrixWorld);
        items.push({ geo: c.geometry.clone().applyMatrix4(m), mat: dedupeMaterial(c.material as THREE.Material), cast: c.castShadow });
        kill.push(c);
      } else if (!(c as THREE.Mesh).isMesh) walk(c);
    }
  };
  walk(root);
  for (const k of kill) k.parent?.remove(k);
  // drop now-empty groups (lights and joints are kept)
  const prune = (node: THREE.Object3D) => { for (const c of [...node.children]) { prune(c); if (c.type === 'Group' && c.children.length === 0 && !c.userData.dyn) c.parent?.remove(c); } };
  prune(root);
  mergeInto(root, items);
  return root;
}

// ------------------------------------------------------------------ static scenery: colour baked into the vertices
/**
 * Draw or leave out the parts that `flattenBaked` merged from under a `userData.mergeTail` node (everywhere below
 * `root`). A mesh made of nothing else is hidden; the rest draw their leading parts only.
 */
export function showMergeTail(root: THREE.Object3D, on: boolean) {
  root.traverse((o) => {
    const m = o as THREE.Mesh, start = m.isMesh ? (m.geometry.userData.tailStart as number | undefined) : undefined;
    if (start === undefined) return;
    m.geometry.setDrawRange(0, on ? Infinity : start);
    m.visible = on || start > 0;
  });
}

/**
 * Surface classes of baked scenery. Parts that differ only in colour share one white vertex-coloured material; what
 * is left to tell materials apart is how shiny they are, which is rounded to two levels of roughness and two of
 * metalness. (Hundreds of `mat({ color })` that differ only in colour otherwise cost one draw call each.)
 */
export const bakeRough = (r: number) => (r < 0.75 ? 0.5 : 0.9);
export const bakeMetal = (m: number) => (m < 0.35 ? 0 : 0.6);
const bakedMats = new Map<string, THREE.MeshStandardMaterial>();
/** Whether a material is nothing but colour, roughness, metalness, an optional colour map and a side. */
function bakeable(m: THREE.Material): m is THREE.MeshStandardMaterial {
  const s = m as THREE.MeshStandardMaterial;
  return !!s.isMeshStandardMaterial && s.emissive.getHex() === 0 && !s.emissiveMap && !s.transparent && s.opacity === 1 && s.envMapIntensity === 1
    && !s.normalMap && !s.roughnessMap && !s.metalnessMap && !s.alphaMap && !s.aoMap && !s.userData.noBake;
}
/** The shared material of a bakeable material's class (a back-sided one is drawn front-sided: `bakedGeo` turns it over). */
function bakedMaterial(s: THREE.MeshStandardMaterial): THREE.MeshStandardMaterial {
  const rough = bakeRough(s.roughness), metal = bakeMetal(s.metalness), side = s.side === THREE.DoubleSide ? THREE.DoubleSide : THREE.FrontSide;
  const k = `${rough}|${metal}|${s.map?.uuid ?? ''}|${side}`;
  let m = bakedMats.get(k);
  if (!m) { m = mat({ color: 0xffffff, rough, metal, map: s.map, vc: true, side }); bakedMats.set(k, m); }
  return m;
}
/** Position, normal and uv (and colour when the material reads it) of a part, non-indexed, ready to merge. */
function plainGeo(x: THREE.BufferGeometry, vc: boolean): THREE.BufferGeometry {
  const n = x.index ? x.toNonIndexed() : x;
  for (const k of Object.keys(n.attributes)) if (k !== 'position' && k !== 'normal' && k !== 'uv' && !(k === 'color' && vc)) n.deleteAttribute(k);
  if (!n.attributes.normal) n.computeVertexNormals();
  if (!n.attributes.uv) n.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(n.attributes.position.count * 2), 2));
  if (vc && !n.attributes.color) n.setAttribute('color', new THREE.BufferAttribute(new Float32Array(n.attributes.position.count * 3).fill(1), 3));
  return n;
}
/**
 * A part's geometry with its material's colour multiplied into the vertex colours (on top of baked grime, if the
 * material read vertex colours). The diffuse term is kept exact when the metalness is rounded: diffuse light is
 * colour × (1 − metalness), so the colour takes up the difference. A back-sided part is turned over (winding and
 * normals), which draws the same faces with the same lighting from a front-sided material.
 */
function bakedGeo(src: THREE.BufferGeometry, s: THREE.MeshStandardMaterial): THREE.BufferGeometry {
  const g = plainGeo(src, s.vertexColors);
  const n = g.attributes.position.count, old = s.vertexColors ? g.attributes.color : undefined, col = new Float32Array(n * 3);
  const k = (1 - s.metalness) / (1 - bakeMetal(s.metalness));
  const r = s.color.r * k, gr = s.color.g * k, b = s.color.b * k;
  for (let i = 0; i < n; i++) {
    col[i * 3] = r * (old ? old.getX(i) : 1); col[i * 3 + 1] = gr * (old ? old.getY(i) : 1); col[i * 3 + 2] = b * (old ? old.getZ(i) : 1);
  }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  if (s.side === THREE.BackSide) {
    for (const a of Object.values(g.attributes)) {
      const arr = a.array, sz = a.itemSize;
      for (let i = 0; i + 2 < n; i += 3) for (let q = 0; q < sz; q++) { const t = arr[(i + 1) * sz + q]; arr[(i + 1) * sz + q] = arr[(i + 2) * sz + q]; arr[(i + 2) * sz + q] = t; }
    }
    const nm = g.attributes.normal.array;
    for (let i = 0; i < nm.length; i++) nm[i] = -nm[i];
  }
  return g;
}
/**
 * `flattenStatic` for scenery: flatten a static subtree into its root's space, bake every plain material's colour into
 * vertex colours and merge by surface class (see `bakeRough`), so the draw calls no longer grow with the number of
 * colours. Materials that are more than a colour (emissive, transparent, glass, custom shaders) are merged per
 * material as before. Parts that cast a shadow and parts that do not are kept in separate meshes. Named meshes,
 * instanced meshes, anything flagged `userData.dyn` or `noFreeze`, lights and joints keep their identity.
 *
 * Each merged geometry lists what it was merged from in `userData.parts` (triangles and original colour of every
 * part, in order): the z-fighting audit (tools/test/coplanar-audit.mjs) compares triangles of different colours, and
 * inside a merged mesh that is no longer a matter of comparing materials.
 */
export function flattenBaked(root: THREE.Object3D) {
  root.updateMatrixWorld(true);
  const inv = new THREE.Matrix4().copy(root.matrixWorld).invert();
  const by = new Map<string, { geos: THREE.BufferGeometry[]; parts: { tris: number; col: string }[]; tail: boolean[]; mat: THREE.Material; cast: boolean }>();
  const kill: THREE.Object3D[] = [];
  const walk = (node: THREE.Object3D, inTail: boolean) => {
    for (const c of [...node.children]) {
      if (c.userData.dyn || c.userData.noFreeze) continue;
      const tail = inTail || !!c.userData.mergeTail;
      if (mergeable(c)) {
        const geo = c.geometry.clone().applyMatrix4(new THREE.Matrix4().multiplyMatrices(inv, c.matrixWorld));
        const src = c.material as THREE.Material, own = dedupeMaterial(src);
        const baked = bakeable(src);
        const m = baked ? bakedMaterial(src) : own;
        const k = m.uuid + (c.castShadow ? '|cast' : '');
        let g = by.get(k);
        if (!g) { g = { geos: [], parts: [], tail: [], mat: m, cast: c.castShadow }; by.set(k, g); }
        const part = baked ? bakedGeo(geo, src) : plainGeo(geo, !!(src as THREE.MeshStandardMaterial).vertexColors);
        const pc = (own as THREE.MeshStandardMaterial).color;
        g.geos.push(part);
        g.parts.push({ tris: part.attributes.position.count / 3, col: `${own.uuid}:${pc ? [pc.r, pc.g, pc.b].map((v) => v.toFixed(2)).join(',') : ''}` });
        g.tail.push(tail);
        kill.push(c);
      } else if (!(c as THREE.Mesh).isMesh) walk(c, tail);
    }
  };
  walk(root, false);
  for (const k of kill) k.parent?.remove(k);
  const prune = (node: THREE.Object3D) => { for (const c of [...node.children]) { prune(c); if (c.type === 'Group' && c.children.length === 0 && !c.userData.dyn) c.parent?.remove(c); } };
  prune(root);
  for (const g of by.values()) {
    // parts under a `mergeTail` node go last, from `userData.tailStart` (in vertices: the parts are not indexed), so
    // that `showMergeTail` can leave them out of the draw without a mesh (and a draw call) of their own
    const order = [...g.geos.keys()].sort((a, b) => Number(g.tail[a]) - Number(g.tail[b]));
    const geos = order.map((i) => g.geos[i]);
    const merged = geos.length === 1 ? geos[0] : mergeGeometries(geos, false);
    if (!merged) continue;
    merged.userData.parts = order.map((i) => g.parts[i]);
    if (g.tail.some(Boolean)) merged.userData.tailStart = order.filter((i) => !g.tail[i]).reduce((n, i) => n + g.geos[i].attributes.position.count, 0);
    const mesh = new THREE.Mesh(merged, g.mat);
    mesh.castShadow = g.cast; mesh.receiveShadow = true;
    root.add(mesh);
  }
  return root;
}

/**
 * Mark elements [start, start + count) of a buffer attribute as changed: only that part is sent to the GPU. A part
 * marked earlier and not sent yet (the mesh was hidden or out of view) is widened to hold both, so the list of parts
 * waiting never grows.
 */
export function markRange(a: THREE.BufferAttribute, start: number, count: number) {
  if (count <= 0) return;
  const r = a.updateRanges[0];
  if (r) {
    const end = Math.max(r.start + r.count, start + count);
    r.start = Math.min(r.start, start); r.count = end - r.start;
  } else a.addUpdateRange(start, count);
  a.needsUpdate = true;
}
