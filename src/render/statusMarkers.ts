// Wait markers (display option 標示): a small round badge over every machine and worker that is waiting,
// one character and a colour for the kind of wait. Display only: reads the simulation, never changes it.
import * as THREE from 'three';
import type { World } from '../sim/world.ts';
import type { Worker } from '../sim/agents/worker.ts';
import { getLanguage, t } from '../i18n/index.ts';

/** Kinds of wait shown by a marker: glyph, colour (CSS) and legend text. */
export const MARK_KIND = {
  traffic: { glyph: '車', color: '#60a5fa', label: '交通：排隊、讓車、門禁、路線受阻' },
  material: { glyph: '料', color: '#f59e0b', label: '材料：缺料、堆置區滿、模板不足、等吊料口、等回填土' },
  crane: { glyph: '吊', color: '#a78bfa', label: '吊運：等吊車、等吊掛手' },
  hoist: { glyph: '梯', color: '#f472b6', label: '施工電梯' },
  partner: { glyph: '配', color: '#34d399', label: '配合：等砂石車、泵浦車、預拌車、挖土機或人力' },
  weather: { glyph: '天', color: '#94a3b8', label: '天候、夜間停工' },
  curing: { glyph: '養', color: '#e2e8f0', label: '混凝土養護' },
} as const;
export type MarkKind = keyof typeof MARK_KIND;

const KIND_OF: Record<string, MarkKind> = {
  traffic: 'traffic', queue: 'traffic', route: 'traffic', plan: 'traffic', gate: 'traffic',
  noMaterial: 'material', yardEmpty: 'material', yardFull: 'material', formwork: 'material', landing: 'material', craneParts: 'material', noSoil: 'material',
  craneBusy: 'crane', noRigger: 'crane', craneOp: 'crane', craneLow: 'crane', craneDown: 'crane', overload: 'crane',
  hoist: 'hoist',
  noTruck: 'partner', noPump: 'partner', noMixer: 'partner', noCrew: 'partner', waitPump: 'partner', excavator: 'partner', craneCrew: 'partner', craneBreak: 'partner', lagging: 'partner',
  weather: 'weather', night: 'weather',
  curing: 'curing',
};
/** Wait reasons that are part of the work itself (a truck being loaded), not waiting: no marker. */
const NOT_WAITING = new Set(['', 'loading', 'unloading']);
/** The marker kind of a wait reason (null: no marker). */
export const markKind = (wait: string): MarkKind | null => (NOT_WAITING.has(wait) ? null : KIND_OF[wait] ?? 'traffic');

export class StatusMarkers {
  group = new THREE.Group();
  on = false;
  private tex = new Map<MarkKind, THREE.CanvasTexture>();
  private mats = new Map<MarkKind, THREE.SpriteMaterial>();
  private pool: THREE.Sprite[] = [];
  private language = getLanguage();

  constructor() { this.group.name = 'statusMarkers'; }

  private material(k: MarkKind): THREE.SpriteMaterial | null {
    if (typeof document === 'undefined') return null;
    let m = this.mats.get(k);
    if (!m) {
      const S = 64, cv = document.createElement('canvas'); cv.width = S; cv.height = S;
      const g = cv.getContext('2d')!;
      g.fillStyle = 'rgba(11,18,32,0.85)'; g.beginPath(); g.arc(S / 2, S / 2, S / 2 - 1, 0, Math.PI * 2); g.fill();
      g.fillStyle = MARK_KIND[k].color; g.beginPath(); g.arc(S / 2, S / 2, S / 2 - 7, 0, Math.PI * 2); g.fill();
      g.fillStyle = '#0b1220'; g.font = `700 ${S * 0.5}px "Noto Sans TC", system-ui, sans-serif`;
      const glyph = t(MARK_KIND[k].glyph);
      g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(glyph, S / 2, S / 2 + 2);
      const texture = new THREE.CanvasTexture(cv); texture.colorSpace = THREE.SRGBColorSpace;
      const material = new THREE.SpriteMaterial({ map: texture, depthTest: false, depthWrite: false, transparent: true, toneMapped: false });
      // drawn again once the web font is in (the fallback face may lack the glyph)
      if (document.fonts && !document.fonts.check(g.font, glyph)) document.fonts.load(g.font, glyph).then(() => {
        if (this.mats.get(k) !== material) return;
        material.dispose(); texture.dispose();
        this.mats.delete(k); this.tex.delete(k);
      }).catch(() => {});
      this.tex.set(k, texture); this.mats.set(k, material);
      m = material;
    }
    return m;
  }

  /** `a`: interpolation between the last two sim steps; `mPerCss`: metres per CSS pixel (constant on-screen size). */
  update(w: World, a: number, mPerCss: number, cutLevel = 99) {
    const language = getLanguage();
    if (language !== this.language) { this.dispose(); this.language = language; }
    let n = 0;
    if (this.on) for (const e of w.list) {
      if (e.removed || !e.active || e.kind === 'car' || e.kind === 'towerCrane' || e.kind === 'hoist') continue;
      const k = markKind(e.wait);
      if (!k) continue;
      if (e.kind === 'worker' && (e as Worker).mode === 'b' && (e as Worker).level > cutLevel) continue;
      const m = this.material(k);
      if (!m) continue;
      let s = this.pool[n];
      if (!s) { s = new THREE.Sprite(m); s.renderOrder = 1003; s.center.set(0.5, 0); this.pool.push(s); this.group.add(s); }
      s.material = m;
      const x = e.px + (e.x - e.px) * a, z = e.pz + (e.z - e.pz) * a, y = e.py + (e.y - e.py) * a;
      s.position.set(x, y + (e.kind === 'worker' ? 2.1 : 4.2), z);
      const size = 18 * mPerCss;
      s.scale.set(size, size, 1);
      s.visible = true;
      n++;
    }
    for (let i = n; i < this.pool.length; i++) this.pool[i].visible = false;
  }

  dispose() {
    for (const m of this.mats.values()) m.dispose();
    for (const texture of this.tex.values()) texture.dispose();
    this.mats.clear(); this.tex.clear();
  }
}
