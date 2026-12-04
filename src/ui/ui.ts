// DOM user interface — watching first (docs/UI.md). One thin top bar (menu, progress, clock and speed,
// camera, display options); on the right the legend of the drawn layers and a card for whatever is
// selected (now / why / next / held / recent); on the left a drawer with the information pages (看) and
// the sandbox controls (玩); a fading line with the latest event. H hides everything.
import * as THREE from 'three';
import type { World } from '../sim/world.ts';
import type { SceneRenderer, Selection } from '../render/renderer.ts';
import {
  TRADES, TRADE_LABEL, MATERIALS, MATERIAL_LABEL, MATERIAL_UNIT, MACHINE_LABEL, MACHINE_RENT, MACHINE_DEPLOY_FEE, WAGE_PER_DAY, RECRUIT_FEE,
  MIN_RENT_MIN, DELIVERY_SIZE, MATERIAL_COST, START_MIN, WIND_CRANE_LIMIT, WIND_JACK_LIMIT, type Trade, type Material, type MachineKind,
} from '../sim/config.ts';
import { TASK_STATE_LABEL } from '../sim/tasks.ts';
import { F, type Building } from '../sim/building.ts';
import { tileOf, zoneById, PAD_SIZE } from '../sim/layout.ts';
import { SCENARIOS, scenarioById } from '../sim/scenario.ts';
import { costDay } from '../sim/inventory.ts';
import type { Entity } from '../sim/entity.ts';
import type { Worker } from '../sim/agents/worker.ts';
import type { Vehicle } from '../sim/vehicle.ts';
import type { Hoist } from '../sim/agents/hoist.ts';
import { type MobileCrane, type TowerCrane } from '../sim/agents/cranes.ts';
import { CRANE_TYPE_LABEL, PART, liftWeight, mobileRated, towerRated, type PartKind } from '../sim/craneGeometry.ts';
import { CRANE_WAIT, TIE_DONE, jackTarget, needNow, nextNeed, opStatus } from '../sim/craneWorks.ts';
import { GRID_MODES, CELL, LEG, MARK_COLOR, legendFor, pathOf, zoneAt, type GridMode, type LegKind, type MarkKind as PathMarkKind } from '../render/navOverlay.ts';
import { MARK_KIND } from '../render/statusMarkers.ts';
import { VIEWS, type ViewId } from '../render/camera.ts';
import { WAIT_LABEL, LIFECYCLE, LIFECYCLE_LABEL, RENTABLE, COST_LABEL, COST_COLOR, EVENT_KIND, esc, money, pct, hm, dur } from './labels.ts';
import { doing, whereIs, why, waiting, next, heldBy, lockRows, lockName, wpWhy, wpName, wpsOf, craneHold, liftWait } from './explain.ts';
import { History } from './history.ts';

export { WAIT_LABEL };

const ICON: Record<string, string> = {
  menu: '<path d="M4 7h16M4 12h16M4 17h16"/>',
  camera: '<path d="M4 8h3l2-2h6l2 2h3v11H4z"/><circle cx="12" cy="13" r="3.5"/>',
  floors: '<rect x="5" y="3" width="14" height="18" rx="1"/><path d="M5 9h14M5 15h14"/>',
  grid: '<rect x="3" y="3" width="18" height="18" rx="1"/><path d="M9 3v18M15 3v18M3 9h18M3 15h18"/>',
  zones: '<rect x="4" y="6" width="10" height="12" rx="1" stroke-dasharray="2 2"/><path d="M14 12h7M18 9l3 3-3 3"/>',
  path: '<circle cx="5" cy="18" r="2"/><circle cx="19" cy="6" r="2"/><path d="M7 18h6a3 3 0 000-6h-2a3 3 0 010-6h6"/>',
  marks: '<circle cx="12" cy="10" r="6"/><path d="M12 16v5M12 7v3.5M12 13v.2"/>',
  progress: '<path d="M3 21h18M5 21V9l7-5 7 5v12M9 21v-6h6v6"/>',
  logistics: '<path d="M3 8l9-5 9 5-9 5z"/><path d="M3 8v8l9 5 9-5V8"/>',
  traffic: '<path d="M8 3L5 21M16 3l3 18M12 5v3M12 11v3M12 17v3"/>',
  fleet: '<path d="M3 17h12v-5H9l-2-4H3z"/><circle cx="6" cy="18" r="2"/><circle cx="13" cy="18" r="2"/><path d="M15 12l5-6 1 1-4 7"/>',
  waiting: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  cost: '<path d="M12 3v18M16 7.5c0-1.9-1.8-3-4-3s-4 1.1-4 3 1.8 2.6 4 3 4 1.1 4 3-1.8 3-4 3-4-1.1-4-3"/>',
  events: '<path d="M5 5h14M5 10h14M5 15h10M5 20h7"/>',
  machines: '<path d="M3 16h10v-5H8l-2-3H3z"/><circle cx="6" cy="18" r="2"/><circle cx="11.5" cy="18" r="2"/><path d="M13 12l5-6 3 2M18 11v6M15 14h6"/>',
  crew: '<circle cx="9" cy="8" r="3.5"/><path d="M3 20c0-3.5 2.7-5.5 6-5.5s6 2 6 5.5"/><path d="M16 11h6M19 8v6"/>',
  supply: '<path d="M3 7h11v9H3z"/><path d="M14 10h4l3 3v3h-7z"/><circle cx="7" cy="18" r="2"/><circle cx="17" cy="18" r="2"/>',
  plan: '<path d="M4 6h16M4 12h16M4 18h16"/><circle cx="9" cy="6" r="2" fill="currentColor"/><circle cx="15" cy="12" r="2" fill="currentColor"/><circle cx="11" cy="18" r="2" fill="currentColor"/>',
  save: '<path d="M5 4h11l3 3v13H5z"/><path d="M8 4v5h7V4M8 20v-6h8v6"/>',
  close: '<path d="M6 6l12 12M18 6L6 18"/>',
  up: '<path d="M6 15l6-6 6 6"/>', down: '<path d="M6 9l6 6 6-6"/>',
};
const svg = (k: string) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${ICON[k]}</svg>`;

type Page = 'progress' | 'logistics' | 'traffic' | 'fleet' | 'waiting' | 'cost' | 'events' | 'machines' | 'crew' | 'supply' | 'plan' | 'save';
const PAGES: { id: Page; label: string; title: string; play?: boolean }[] = [
  { id: 'progress', label: '進度', title: '施工進度' }, { id: 'logistics', label: '物流', title: '材料與物流' },
  { id: 'traffic', label: '交通', title: '交通：鎖與排隊' }, { id: 'fleet', label: '人機', title: '人與機具' },
  { id: 'waiting', label: '等待', title: '誰在等什麼' }, { id: 'cost', label: '成本', title: '成本紀錄' },
  { id: 'events', label: '事件', title: '事件' },
  { id: 'machines', label: '機具', title: '機具調派', play: true },
  { id: 'crew', label: '人力', title: '人力招募', play: true },
  { id: 'supply', label: '採購', title: '材料採購', play: true },
  { id: 'plan', label: '規劃', title: '場地與政策', play: true },
  { id: 'save', label: '存檔', title: '存檔與新工地', play: true },
];
/** Construction phases for the progress bars (work package kinds → phase, colour). */
const PHASES: [string, (k: string) => boolean, string][] = [
  ['整地開挖', (k) => k === 'prep' || k === 'retainingPile' || k === 'excavate' || k === 'pitCompact' || k === 'pitCompactHand' || k === 'backfill' || k === 'lagging', '#c99467'],
  ['基礎', (k) => k === 'piling' || k === 'pileChip' || k.startsWith('raft') || k.startsWith('blinding') || k === 'gbeamRebar', '#8f8b85'],
  ['結構', (k) => k.startsWith('col') || k.startsWith('slab') || k.startsWith('beam'), '#f2b11d'],
  ['外牆', (k) => k === 'facade' || k === 'scaffold', '#38d6ff'],
  ['機電裝修', (k) => k === 'mep' || k === 'finish' || k === 'roof', '#57c27a'],
  ['收尾', (k) => k === 'scaffoldDown' || k === 'cleanup', '#b48cf0'],
];
const ORDER_STATE: Record<string, string> = { scheduled: '待出貨', enroute: '運送中', unloading: '卸貨中', done: '已到' };
const CARRY_LABEL: Record<string, string> = { scaffold: '外架', lagging: '擋土橫板' };
const kindLabel = (e: Entity) => (e.kind === 'worker' ? TRADE_LABEL[(e as Worker).trade] : MACHINE_LABEL[e.kind as MachineKind] ?? e.kind);
const isRentable = (k: string) => (RENTABLE as readonly string[]).includes(k);

export interface AppCtl {
  speed: number; paused: boolean; setSpeed(s: number): void; togglePause(): void;
  save(): void; load(): void; reset(scenario: string): void;
}

export class UI {
  /** Scopes every DOM listener of this UI; aborted when the world is reloaded (otherwise the old
   *  UI kept handling keys too — after loading a save, Space toggled pause twice). */
  private ac = new AbortController();
  dispose() { this.ac.abort(); }
  root: HTMLElement;
  sel: Selection = null;
  /** Build tool in use: select (default), road planning or storage pads. */
  tool: 'select' | 'road' | 'pad' = 'select';
  padMat: Material = 'rebar';
  /** Open drawer page ('' closed) and the page reopened by the menu button / I. */
  page: Page | '' = '';
  private lastPage: Page = 'progress';
  /** Open top-bar popover. */
  pop: '' | 'camera' | 'floor' | 'grid' = '';
  collapsed = false;
  hidden = false;
  evFilter = '';
  rosterTrade = '';
  costRange: 'all' | 'today' = 'all';
  history = new History();
  private w: World; private r: SceneRenderer; private app: AppCtl;
  private label: HTMLElement; private tip: HTMLElement;
  private painting = false;
  /** Region a pointer is held down in: not redrawn until release (a slider being dragged would be replaced). */
  private busy = '';
  private cache: Record<string, string> = {};
  private lastEvent: unknown = null; private eventAt = -1e9;
  private hoverAt: [number, number] | null = null;
  private hoverQueued = false;

  constructor(root: HTMLElement, w: World, r: SceneRenderer, app: AppCtl) {
    this.root = root; this.w = w; this.r = r; this.app = app;
    this.autoplayCaptions();
    root.innerHTML = `
      <header id="top">
        <div class="tl"><button class="ib" data-act="drawer" title="工地資訊與調派（I）">${svg('menu')}</button><button class="progchip" data-page="progress" id="progchip" title="施工進度"></button></div>
        <div class="tc"><span id="clock"></span><span id="speeds" class="speeds"></span></div>
        <div class="tr" id="viewbar"></div>
      </header>
      <aside id="drawer"><nav id="tabs"></nav><div id="page"></div></aside>
      <aside id="side"><div id="legend"></div><div id="card"></div></aside>
      <div id="pop"></div>
      <div id="toolbar"></div>
      <div id="ticker" data-page="events"></div>
      <div id="toast"></div>
      <div id="label"></div>
      <div id="hovertip"></div>
      <div id="unhide" data-act="unhide">按 H 顯示介面</div>`;
    this.label = root.querySelector('#label')!;
    this.tip = root.querySelector('#hovertip')!;
    const sig = { signal: this.ac.signal };
    root.addEventListener('click', (e) => this.onClick(e), sig);
    root.addEventListener('change', (e) => this.onChange(e), sig);
    root.addEventListener('input', (e) => this.onInput(e), sig);
    root.addEventListener('wheel', (e) => {
      if (!(e.target as HTMLElement).closest('[data-wheel="floor"]')) return;
      e.preventDefault(); this.cutStep(e.deltaY < 0 ? 1 : -1);
    }, { signal: this.ac.signal, passive: false });
    root.addEventListener('pointerdown', (e) => {
      const t = e.target as HTMLElement;
      this.busy = t.closest('#drawer') ? 'drawer' : t.closest('#side') ? 'side' : '';
    }, sig);
    window.addEventListener('pointerup', () => { this.busy = ''; this.painting = false; }, sig);
    // a click anywhere outside an open popover (and its button) closes it
    window.addEventListener('pointerdown', (e) => {
      const t = e.target as HTMLElement;
      if (this.pop && !t.closest('#pop') && !t.closest('[data-act="pop"]')) { this.pop = ''; this.refresh(); }
    }, { signal: this.ac.signal, capture: true });
    window.addEventListener('keydown', (e) => this.onKey(e), sig);
    const canvas = r.renderer.domElement;
    r.rig.onClick = (x, y) => this.canvasClick(x, y);
    canvas.addEventListener('pointerdown', (e) => { if (this.tool === 'road' && e.button === 0) { this.painting = true; this.paintRoad(e.clientX, e.clientY); } }, sig);
    canvas.addEventListener('pointermove', (e) => { if (this.painting && this.tool === 'road' && (e.buttons & 1)) this.paintRoad(e.clientX, e.clientY); }, sig);
    // hover feedback (ring under a worker, pointer cursor, tooltip): one pick per animation frame at most
    canvas.addEventListener('pointermove', (e) => {
      this.hoverAt = e.buttons ? null : [e.clientX, e.clientY];
      if (!this.hoverQueued) { this.hoverQueued = true; requestAnimationFrame(() => { this.hoverQueued = false; this.refreshHover(); }); }
    }, sig);
    canvas.addEventListener('pointerleave', () => { this.hoverAt = null; this.refreshHover(); }, sig);
  }

  // ------------------------------------------------------------------ hover
  /** Re-pick under the last cursor position (also called periodically, since workers walk away). */
  private refreshHover() {
    const at = this.tool === 'select' && !this.hidden ? this.hoverAt : null;
    const s = this.r.hover(at ? at[0] : -1, at ? at[1] : -1);
    const e = s?.type === 'entity' ? this.w.ent(s.id) : undefined;
    this.r.renderer.domElement.style.cursor = e ? 'pointer' : '';
    if (!e || !at) { this.tip.style.display = 'none'; return; }
    const y = why(this.w, e);
    let h = `<b>${esc(e.name)}</b><br>${esc(doing(this.w, e))}`;
    if (y) {
      h += `<br><span class="bad">${esc(y.label)}</span>${y.mins >= 0 ? ` · ${dur(y.mins)}` : ''}`;
      if (y.blocker) h += ` · ${esc(y.blocker.name)} 擋住`;
      else if (y.queue?.holders.length) h += ` · ${esc(y.queue.holders.map((x) => x.name).join('、'))} 使用中`;
    }
    this.tip.innerHTML = h;
    this.tip.style.display = 'block';
    this.tip.style.left = `${at[0] + 16}px`; this.tip.style.top = `${at[1] + 14}px`;
  }

  toast(msg: string) {
    const t = this.root.querySelector('#toast') as HTMLElement;
    t.textContent = msg; t.classList.add('on');
    clearTimeout((t as any)._h); (t as any)._h = setTimeout(() => t.classList.remove('on'), 2400);
  }

  // ------------------------------------------------------------------ commands
  private refresh() { this.update(); }
  private select(s: Selection) { this.sel = s; this.r.select(s); this.collapsed = false; this.refresh(); }
  private openPage(p: Page | '') { this.page = p; if (p) this.lastPage = p; this.refresh(); }
  /** Hide every piece of UI (H): only the site is left, for watching and recording. */
  setHidden(on: boolean) { this.hidden = on; this.root.classList.toggle('hidden', on); this.tip.style.display = 'none'; }
  /** Kept for `?observer=1`: the default screen is already the watching one, so this just hides the UI. */
  setObserver(on: boolean) { this.setHidden(on); }
  private follow(id: number) { this.r.autoplay.stop(); this.r.rig.followHeight = 0.6; this.r.rig.follow = () => this.r.entityPos(id); this.toast('鏡頭跟隨中（拖曳畫面取消）'); }
  private followHook() {
    const tc = this.w.list.find((e) => e.kind === 'towerCrane');
    if (tc) { this.r.autoplay.stop(); this.r.rig.followHeight = 0.6; this.r.rig.follow = () => this.r.hookPos(tc.id); this.r.rig.focus(tc.x, tc.z, 26); this.toast('跟隨塔吊吊掛作業'); }
  }
  /** Autoplay's captions: what is shown and what it is doing, in the toast. */
  private autoplayCaptions() {
    const ap = this.r.autoplay;
    ap.onShot = (s) => {
      if (s === 'wide') return this.toast('自動播放 · 全景');
      if (s === 'idle') return this.toast('自動播放：目前沒有進行中的施工，停在全景');
      const e = this.w.ent(s.id);
      if (e) this.toast(`自動播放 · ${e.name}：${doing(this.w, e)}`);
    };
    ap.onStop = (byUser) => { if (byUser) this.toast('自動播放已停止（移動了鏡頭）'); this.refresh(); };
  }
  /** Select an entity and bring it into view. */
  private locate(id: number) {
    const p = this.r.entityPos(id);
    this.r.autoplay.stop();
    if (p) this.r.rig.focus(p.x, p.z, Math.max(14, Math.min(this.r.rig.zoom, 24)));
    this.select({ type: 'entity', id });
  }
  private locateBuilding(id: string) {
    const b = this.w.bmap[id]; if (!b) return;
    this.r.autoplay.stop();
    const r = b.rect; this.r.rig.focus((r.x0 + r.x1) / 2, (r.z0 + r.z1) / 2, 30);
    this.select({ type: 'building', id });
  }
  private locateZone(id: string) {
    const z = zoneById.get(id); if (!z) return;
    this.r.autoplay.stop();
    this.r.rig.focus(z.pose.x, z.pose.z, 22);
    this.select({ type: 'zone', id });
  }
  private setTool(t: 'select' | 'road' | 'pad') {
    this.tool = t;
    this.r.renderer.domElement.className = 'tool-' + t;
    if (t !== 'select') this.toast(t === 'road' ? '規劃道路：在場上點擊或拖曳（Esc 結束）' : `放${MATERIAL_LABEL[this.padMat]}堆置區：點擊平坦空地（Esc 結束）`);
    this.refresh();
  }
  private cutStep(d: number) {
    const r = this.r, top = 12;
    const cur = r.cutLevel >= 99 ? top + 1 : r.cutLevel;
    const nx = Math.max(0, Math.min(top + 1, cur + d));
    r.cutLevel = nx > top ? 99 : nx;
    this.refresh();
  }
  private cycleGrid() {
    const o = this.r.overlay;
    o.grid = ((o.grid + 1) % GRID_MODES.length) as GridMode;
    this.toast(o.grid ? `可通行網格：${GRID_MODES[o.grid].label}（G 切換）` : '關閉可通行網格');
  }

  // ------------------------------------------------------------------ input
  private onKey(e: KeyboardEvent) {
    const tg = (e.target as HTMLElement).tagName;
    if (tg === 'INPUT' || tg === 'SELECT' || tg === 'TEXTAREA') return;
    const k = e.key.toLowerCase(), o = this.r.overlay;
    if (k === ' ') { this.app.togglePause(); e.preventDefault(); }
    else if (k === 'h' || k === 'o') this.setHidden(!this.hidden);
    else if (k === 'i') this.openPage(this.page ? '' : this.lastPage);
    else if (k === '1') this.setTool('select');
    else if (k === '2') this.setTool('road');
    else if (k === '3') this.setTool('pad');
    else if (k === 'escape') {
      if (this.pop) this.pop = '';
      else if (this.tool !== 'select') this.setTool('select');
      else if (this.sel) this.select(null);
      else if (this.page) this.page = '';
    }
    else if (k === 'f') { if (this.sel?.type === 'entity') this.follow(this.sel.id); }
    else if (k === '[' || k === ']') { const sp = [1, 4, 16, 32, 64]; const i = sp.indexOf(this.app.speed); this.app.setSpeed(sp[Math.max(0, Math.min(sp.length - 1, i + (k === ']' ? 1 : -1)))]); }
    else if (k === ',' || k === '.') this.cutStep(k === '.' ? 1 : -1);
    else if (k === 'g') this.cycleGrid();
    else if (k === 'z') { o.zones = !o.zones; this.toast(o.zones ? '顯示區域（Z）' : '隱藏區域'); }
    else if (k === 'p') { o.path = !o.path; this.toast(o.path ? '顯示選取對象的路徑（P）' : '隱藏路徑'); }
    else if (k === 'm') { this.r.markers.on = !this.r.markers.on; this.toast(this.r.markers.on ? '顯示等待標示（M）' : '隱藏等待標示'); }
    else if (k === 'r' && !e.ctrlKey && !e.metaKey) { this.r.rig.resetAngle(); this.toast('視角回到東南方（R）'); }
    else return;
    this.refresh();
  }

  private canvasClick(x: number, y: number) {
    if (this.pop) { this.pop = ''; this.refresh(); }
    if (this.tool === 'pad') {
      const p = this.r.groundPoint(x, y);
      if (p) this.toast(this.w.addPad(this.padMat, Math.round(p.x * 2) / 2, Math.round(p.z * 2) / 2) ? `已放${MATERIAL_LABEL[this.padMat]}堆置區（$2.5k）` : '此處無法放置（需平坦空地、不壓道路）');
      return;
    }
    if (this.tool === 'road') return;
    let s = this.r.pick(x, y);
    if (!s) {
      const p = this.r.groundPoint(x, y);
      if (p) {
        const st = this.storeAt(p.x, p.z);
        if (st) s = { type: 'store', id: st };
        else if (this.r.overlay.zones) { const z = zoneAt(p.x, p.z); if (z) s = { type: 'zone', id: z }; }
      }
    }
    this.select(s);
  }
  /** Storage pad or laydown area under a ground point. */
  private storeAt(x: number, z: number): string | null {
    for (const s of Object.values(this.w.inv.stores)) {
      if (s.kind !== 'pad' && s.kind !== 'laydown') continue;
      const [pw, pd] = PAD_SIZE[s.material as Material] ?? [3, 3];
      const hw = (s.yaw ? pd : pw) / 2, hd = (s.yaw ? pw : pd) / 2;
      if (Math.abs(x - s.x) <= hw && Math.abs(z - s.z) <= hd) return s.id;
    }
    return null;
  }
  private paintRoad(x: number, y: number) {
    const p = this.r.groundPoint(x, y); if (!p) return;
    const [i, j] = tileOf(p.x, p.z);
    if (this.w.earth.planRoad(this.w, i, j)) this.toast('已規劃道路格（$1.4k，推土機整平 → 壓路機壓實後開放）');
  }

  private onClick(ev: Event) {
    const t = (ev.target as HTMLElement).closest('[data-act],[data-speed],[data-page]') as HTMLElement | null;
    if (!t) return;
    const w = this.w, r = this.r, o = r.overlay;
    if (t.dataset.speed) { const s = Number(t.dataset.speed); if (s === 0) this.app.togglePause(); else this.app.setSpeed(s); this.refresh(); return; }
    if (t.dataset.page && !t.dataset.act) { const p = t.dataset.page as Page; this.openPage(this.page === p && t.closest('#tabs') ? '' : p); return; }
    const a = t.dataset.act!, v = t.dataset.v ?? '';
    switch (a) {
      case 'drawer': this.openPage(this.page ? '' : this.lastPage); return;
      case 'closePage': this.openPage(''); return;
      case 'pop': this.pop = this.pop === v ? '' : (v as UI['pop']); break;
      case 'cut': r.cutLevel = Number(v) === r.cutLevel && t.closest('#card') ? 99 : Number(v); if (t.closest('#pop')) this.pop = ''; break;
      case 'grid': o.grid = Number(v) as GridMode; this.pop = ''; break;
      case 'vzones': o.zones = !o.zones; break;
      case 'vpath': o.path = !o.path; break;
      case 'vmarks': r.markers.on = !r.markers.on; break;
      // camera
      case 'followsel': if (this.sel?.type === 'entity') this.follow(this.sel.id); else this.toast('先點選一台機具或一位工人'); this.pop = ''; break;
      case 'hookcam': this.followHook(); this.pop = ''; break;
      case 'autoplay': if (r.autoplay.on) { r.autoplay.stop(); this.toast('自動播放已停止'); } else r.autoplay.start(); break;
      case 'timelapse': {
        const on = this.app.speed < 64; this.app.setSpeed(on ? 64 : 1);
        if (on) { r.autoplay.stop(); r.rig.follow = null; r.rig.focus(2, 2, 62); }
        this.toast(on ? '縮時攝影：64× 看全景' : '恢復 1×'); this.pop = ''; break;
      }
      case 'home': r.autoplay.stop(); r.rig.focus(2, 2, 62); r.rig.follow = null; this.pop = ''; break;
      case 'view': r.rig.setView(v as ViewId); break;
      case 'resetview': r.rig.resetAngle(); break;
      case 'city': r.env.setCityShown(!r.env.cityShown); break;
      case 'tilt': r.tiltOn = !r.tiltOn; break;
      case 'quality': r.setQuality(v as 'high' | 'medium' | 'low'); break;
      case 'unhide': this.setHidden(false); break;
      case 'hideall': this.pop = ''; this.setHidden(true); break;
      // selection
      case 'pick': this.locate(Number(v)); return;
      case 'pickb': this.locateBuilding(v); return;
      case 'pickz': this.locateZone(v); return;
      case 'pickevent': this.locateEvent(Number(v)); return;
      case 'close': this.select(null); return;
      case 'collapse': this.collapsed = !this.collapsed; break;
      case 'follow': if (this.sel?.type === 'entity') this.follow(this.sel.id); break;
      case 'offhire': if (this.sel?.type === 'entity') { const e2 = w.ent(this.sel.id); this.toast(e2 && w.offHire(e2.id) ? `${e2.name} 收機後駛離工地` : '無法退租'); } break;
      case 'dismiss': if (this.sel?.type === 'entity') { const e2 = w.ent(this.sel.id); this.toast(e2 && w.dismissWorkerId(e2.id) ? `${e2.name} 放下工作後離場` : '無法解僱'); } break;
      // sandbox
      case 'mach+': { const e2 = w.deployMachine(v); this.toast(e2 ? `${e2.name} 從路口開進來（進場 ${money(MACHINE_DEPLOY_FEE[v as MachineKind] ?? 0)}＋預付 ${money(((MACHINE_RENT[v as MachineKind] ?? 0) * MIN_RENT_MIN) / 60)}）` : '無法調派'); break; }
      case 'mach-': { const e2 = w.offHireKind(v); this.toast(e2 ? `${e2.name} 收機後駛離工地` : '沒有可退租的'); break; }
      case 'crew+': { const k2 = w.hireWorker(v as Trade); this.toast(k2 ? `招募 ${TRADE_LABEL[v as Trade]}：${k2.name}（下一班次進場，${money(RECRUIT_FEE)}）` : '無法招募'); break; }
      case 'crew-': this.toast(w.dismissWorker(v as Trade) ? `解僱 ${TRADE_LABEL[v as Trade]} 1 名（放下工作後離場）` : '沒有可解僱的'); break;
      case 'order': this.toast(w.logistics.order(w, v as Material, DELIVERY_SIZE[v as Material], false) ? `已訂購 ${MATERIAL_LABEL[v as Material]} 一車（${money(MATERIAL_COST[v as Material] * DELIVERY_SIZE[v as Material])}）` : '無法訂購'); break;
      case 'toggle': { const s = w.settings as unknown as Record<string, boolean>; s[v] = !s[v]; break; }
      case 'prio': { const [bid, p] = v.split(':'); w.bmap[bid].priority = Number(p); break; }
      case 'tool': this.setTool(this.tool === v ? 'select' : (v as UI['tool'])); return;
      case 'padmat': this.padMat = v as Material; break;
      case 'save': this.app.save(); break;
      case 'load': this.app.load(); break;
      case 'newSite': if (confirm(`以「${scenarioById(v).name}」開始新工地？目前進度將遺失（未存檔部分）。`)) this.app.reset(v); return;
      case 'evf': this.evFilter = v; break;
      case 'costr': this.costRange = v as UI['costRange']; break;
      case 'rosterTrade': this.rosterTrade = v; break;
      default: return;
    }
    this.refresh();
  }
  private onChange(e: Event) {
    const t = e.target as HTMLInputElement | HTMLSelectElement;
    if (t.dataset.assign && this.sel?.type === 'entity') { const ent = this.w.ent(this.sel.id); if (ent) { ent.assignZone = t.value; this.toast(t.value ? `指定到 ${t.value} 棟作業` : '自動調度'); } }
    this.onInput(e);
  }
  private onInput(e: Event) {
    const t = e.target as HTMLInputElement;
    if (t.dataset.mix !== undefined) this.w.settings.concreteInterval = Number(t.value);
    if (t.dataset.reorder) this.w.settings.reorder[t.dataset.reorder as Material] = Number(t.value) / 100;
    const out = t.parentElement?.querySelector('output');
    if (out) out.textContent = t.dataset.mix !== undefined ? `${t.value} 分` : `${t.value}%`;
  }
  private locateEvent(i: number) {
    const ev = this.w.events[i]; if (!ev) return;
    if (ev.e && this.w.ent(ev.e) && !this.w.ent(ev.e)!.removed) this.locate(ev.e);
    else if (ev.b) this.locateBuilding(ev.b);
    else if (ev.x !== undefined && ev.z !== undefined) { this.r.autoplay.stop(); this.r.rig.focus(ev.x, ev.z, 20); }
  }

  // ------------------------------------------------------------------ periodic render
  update() {
    this.history.sample(this.w);
    this.renderTop(); this.renderView(); this.renderPop();
    if (this.busy !== 'side') this.renderSide();
    if (this.busy !== 'drawer') this.renderDrawer();
    this.renderTicker(); this.renderLabel();
    const tb = this.tool === 'select' ? '' : this.toolbarHtml();
    this.put('toolbar', tb); (this.root.querySelector('#toolbar') as HTMLElement).style.display = tb ? 'flex' : 'none';
    if (this.hoverAt) this.refreshHover();
  }
  /** Write a region only when its markup changed (keeps hover states and avoids DOM churn). */
  private put(id: string, html: string) {
    if (this.cache[id] === html) return;
    const el = this.root.querySelector('#' + id) as HTMLElement | null;
    if (!el) return;
    el.innerHTML = html; this.cache[id] = html;
  }

  private renderTop() {
    const w = this.w, W = w.weather;
    const prog = w.overallProgress();
    this.put('progchip', `<span class="k">進度</span><b class="mono">${pct(prog)}</b><i class="pbar"><b style="width:${(prog * 100).toFixed(1)}%"></b></i>`);
    const wx = { clear: '☀ 晴', cloudy: '☁ 多雲', rain: '🌧 雨', windy: '🌬 強風' }[W.kind];
    const st = w.isWorkTime() ? (w.isLunch() ? '午休' : '施工中') : '收工';
    this.put('clock', `<b class="mono hm">${hm(w.clock.minOfDay)}</b><span class="d">第 ${w.clock.day} 天 · ${st}</span><span class="wx">${wx} ${W.temp.toFixed(0)}°C · 風 ${W.wind.toFixed(1)} m/s</span>${W.wind >= 13 ? '<span class="badge bad">塔吊停機</span>' : ''}${W.rain > 0.5 ? '<span class="badge warn">暫停澆置</span>' : ''}`);
    const sp = [1, 4, 16, 32, 64];
    this.put('speeds', `<button data-speed="0" class="${this.app.paused ? 'on' : ''}" title="暫停／繼續（空白鍵）">${this.app.paused ? '▶' : '❚❚'}</button>${sp.map((s) => `<button data-speed="${s}" class="${!this.app.paused && this.app.speed === s ? 'on' : ''}" title="速度（[ ]）">${s}×</button>`).join('')}`);
    const pg = this.root.querySelector('[data-act="drawer"]') as HTMLElement;
    pg.classList.toggle('on', !!this.page);
  }

  private renderView() {
    const r = this.r, o = r.overlay;
    const cut = r.cutLevel >= 99 ? '全部' : `${r.cutLevel + 1}F`;
    const b = (act: string, icon: string, text: string, on: boolean, title: string, key = '', extra = '') =>
      `<button class="vb ${on ? 'on' : ''}" data-act="${act}" ${extra} title="${title}">${svg(icon)}<span>${text}</span>${key ? `<kbd>${key}</kbd>` : ''}</button>`;
    this.put('viewbar', [
      b('pop', 'camera', '鏡頭', this.pop === 'camera', '鏡頭：跟隨、自動播放、縮時、四個角落的視角、周邊建物、畫面', '', 'data-v="camera"'),
      '<span class="vsep"></span>',
      b('pop', 'floors', `樓層 ${cut}`, r.cutLevel < 99 || this.pop === 'floor', '樓層剖視：隱藏上方樓層（, . 或滾輪）', ', .', 'data-v="floor" data-wheel="floor"'),
      b('pop', 'grid', o.grid ? GRID_MODES[o.grid].label : '可通行', !!o.grid || this.pop === 'grid', '可通行網格：1 m 導航格依可否通行與原因上色（G）', 'G', 'data-v="grid"'),
      b('vzones', 'zones', '區域', o.zones, '區域：進出路徑、等候位、佔用；開啟後可點選區域（Z）', 'Z'),
      b('vpath', 'path', '路徑', o.path, '路徑：選取的車輛或工人接下來的路徑點與要取得、交還的鎖（P）', 'P'),
      b('vmarks', 'marks', '標示', r.markers.on, '標示：在等待中的機具與工人頭上標出等待原因（M）', 'M'),
    ].join(''));
  }

  private renderPop() {
    const el = this.root.querySelector('#pop') as HTMLElement;
    if (!this.pop) { el.style.display = 'none'; this.cache.pop = ''; return; }
    const r = this.r, o = r.overlay;
    let h = '';
    if (this.pop === 'camera') {
      const view = r.rig.view;
      h = `<div class="pi ${this.sel?.type === 'entity' ? '' : 'dis'}" data-act="followsel">跟隨選取對象<kbd>F</kbd></div>
        <div class="pi" data-act="hookcam">跟隨塔吊吊掛</div>
        <div class="pi" data-act="autoplay">自動播放<small>全景與正在施工的地方、機具輪流播放</small><span class="switch ${r.autoplay.on ? 'on' : ''}"></span></div>
        <div class="pi" data-act="timelapse">${this.app.speed >= 64 ? '停止縮時攝影' : '縮時攝影（64× 全景）'}</div>
        <div class="pi" data-act="home">回到全景</div>
        <div class="psep"></div>
        <div class="pi row"><span>從哪個角落看</span><span class="seg compass">${(['nw', 'ne', 'sw', 'se'] as const).map((id) => `<button data-act="view" data-v="${id}" class="${view === id ? 'on' : ''}" title="從${VIEWS.find((x) => x.id === id)!.label}角看工地">${VIEWS.find((x) => x.id === id)!.label}</button>`).join('')}</span></div>
        <div class="pi ${view === 'se' ? 'dis' : ''}" data-act="resetview">重設角度<small>東南、俯角 35°</small><kbd>R</kbd></div>
        <div class="psep"></div>
        <div class="pi" data-act="city">周邊建物<span class="switch ${r.env.cityShown ? 'on' : ''}"></span></div>
        <div class="pi" data-act="tilt">微縮景深（移軸）<span class="switch ${r.tiltOn ? 'on' : ''}"></span></div>
        <div class="pi row"><span>畫質</span><span class="seg">${(['high', 'medium', 'low'] as const).map((q) => `<button data-act="quality" data-v="${q}" class="${r.quality === q ? 'on' : ''}">${{ high: '高', medium: '中', low: '低' }[q]}</button>`).join('')}</span></div>
        <div class="psep"></div><div class="pi" data-act="hideall">隱藏全部介面<kbd>H</kbd></div>`;
    } else if (this.pop === 'floor') {
      const cur = r.cutLevel >= 99 ? 99 : r.cutLevel;
      h = `<div class="pi ${cur === 99 ? 'cur' : ''}" data-act="cut" data-v="99">全部樓層</div>` +
        Array.from({ length: 13 }, (_, i) => 12 - i).map((k) => `<div class="pi ${cur === k ? 'cur' : ''}" data-act="cut" data-v="${k}">顯示到 ${k + 1}F</div>`).join('') +
        '<div class="ptip">滾輪停在「樓層」上或按 , . 逐層調整；建物卡片也可直接點樓層</div>';
    } else {
      const desc = ['', '砂石車、預拌車、泵浦車等：道路格加離路 1 m 格', '挖土機、推土機：可下坑、上緩坡', '工人步行'];
      h = GRID_MODES.map((m, i) => `<div class="pi ${o.grid === i ? 'cur' : ''}" data-act="grid" data-v="${i}"><span>${i ? m.label : '關閉'}</span>${desc[i] ? `<small>${desc[i]}</small>` : ''}</div>`).join('');
    }
    if (h !== this.cache.pop) { el.innerHTML = h; this.cache.pop = h; }
    const anchor = this.root.querySelector(`[data-act="pop"][data-v="${this.pop}"]`) as HTMLElement | null;
    if (anchor) {
      const a = anchor.getBoundingClientRect();
      el.style.display = 'block';
      el.style.top = `${a.bottom + 6}px`;
      el.style.left = `${Math.max(8, Math.min(window.innerWidth - el.offsetWidth - 8, a.left))}px`;
    }
  }

  // ------------------------------------------------------------------ right column: legend + card
  private renderSide() {
    const lg = this.legendHtml(), card = this.sel ? this.cardHtml() : '';
    this.put('legend', lg); this.put('card', card);
    (this.root.querySelector('#legend') as HTMLElement).style.display = lg ? 'block' : 'none';
    (this.root.querySelector('#card') as HTMLElement).style.display = card ? 'block' : 'none';
    (this.root.querySelector('#side') as HTMLElement).style.display = lg || card ? 'flex' : 'none';
  }
  private legendHtml(): string {
    const r = this.r, o = r.overlay, parts: string[] = [];
    const sw = (c: number[]) => `<i class="sw" style="background:rgba(${c[0]},${c[1]},${c[2]},${Math.min(1, (c[3] / 255) * 1.3).toFixed(2)})"></i>`;
    const ln = (hex: number | string) => `<i class="ln" style="background:${typeof hex === 'number' ? '#' + hex.toString(16).padStart(6, '0') : hex}"></i>`;
    const dot = (c: string) => `<i class="dt" style="background:${c}"></i>`;
    const li = (m: string, t: string) => `<span class="li">${m}${t}</span>`;
    if (o.grid) {
      const kinds = legendFor(o.grid).filter((k) => o.present.has(k));
      parts.push(`<div class="lg"><h5>可通行網格 · ${GRID_MODES[o.grid].label}</h5><div class="lis">${kinds.map((k) => li(sw(CELL[k].rgba), CELL[k].label)).join('')}</div></div>`);
    }
    if (o.zones) parts.push(`<div class="lg"><h5>區域</h5><div class="lis">${li(ln(0x34d399), '進場路徑')}${li(ln(0xf472b6), '出場路徑')}${li(dot('#facc15'), '等候位')}${li(dot('#fff'), '交還通道處')}${li(sw([248, 113, 113, 140]), '已佔用')}</div>${o.zoneTagsShown ? '' : '<div class="tip">拉近顯示區域名稱；點區域看佔用與排隊</div>'}</div>`);
    if (o.path) {
      const e = this.sel?.type === 'entity' ? this.w.ent(this.sel.id) : undefined;
      const pv = e ? pathOf(this.w, e) : null;
      let body = '<div class="tip">點選一台車輛或一位工人</div>';
      if (e && pv && pv.legs.length) {
        const legs = [...new Set(pv.legs.map((l) => l.kind))] as LegKind[], marks = [...new Set(pv.marks.map((m) => m.kind))] as PathMarkKind[];
        const ML: Record<PathMarkKind, string> = { acq: '取得鎖', rel: '交還鎖', gate: '門禁停等', level: '換樓層', end: '目的地' };
        body = `<div class="lis">${legs.map((k) => li(ln(LEG[k].color), LEG[k].label)).join('')}${marks.map((k) => li(dot('#' + MARK_COLOR[k].toString(16).padStart(6, '0')), ML[k])).join('')}</div>`;
      } else if (e) body = `<div class="tip">${esc(e.name)} 目前沒有要走的路徑</div>`;
      parts.push(`<div class="lg"><h5>路徑</h5>${body}</div>`);
    }
    if (r.markers.on) parts.push(`<div class="lg"><h5>等待標示</h5><div class="lis">${Object.values(MARK_KIND).map((m) => li(`<i class="gl" style="background:${m.color}">${m.glyph}</i>`, m.label.split('：')[0])).join('')}</div></div>`);
    return parts.join('');
  }

  private cardHtml(): string {
    const w = this.w, s = this.sel!;
    let head = '', sub = '', body = '';
    if (s.type === 'entity') {
      const e = w.ent(s.id);
      if (!e || e.removed) { this.sel = null; this.r.select(null); return ''; }
      head = esc(e.name); sub = esc(kindLabel(e)); body = this.entityCard(e);
    } else if (s.type === 'building') {
      const b = w.bmap[s.id]; if (!b) return '';
      head = esc(b.def.name); sub = `${b.def.floors} 層${b.def.basements ? ` · 地下 ${b.def.basements} 層` : ''}`; body = this.buildingCard(b);
    } else if (s.type === 'zone') {
      const z = zoneById.get(s.id); if (!z) return '';
      head = esc(z.label); sub = z.inner ? '作業區' : '車位／站位'; body = this.zoneCard(s.id);
    } else {
      const st = w.inv.stores[s.id]; if (!st) return '';
      head = st.kind === 'laydown' ? '轉運區' : `${MATERIAL_LABEL[st.material as Material] ?? ''}堆置區`; sub = '材料存放'; body = this.storeCard(s.id);
    }
    return `<div class="ch"><div><h3>${head}</h3><div class="sub">${sub}</div></div><div class="cb"><button class="ib sm" data-act="collapse" title="收合／展開">${svg(this.collapsed ? 'down' : 'up')}</button><button class="ib sm" data-act="close" title="取消選取（Esc）">${svg('close')}</button></div></div>${this.collapsed ? '' : body}`;
  }
  private link(e: Entity) { return `<a class="ln" data-act="pick" data-v="${e.id}">${esc(e.name)}</a>`; }
  private names(es: Entity[]) { return es.map((x) => this.link(x)).join('、'); }
  private row(k: string, v: string) { return `<div class="row"><span class="k">${k}</span><span class="v">${v}</span></div>`; }

  private entityCard(e: Entity): string {
    const w = this.w, t = e.taskId ? w.tasks.get(e.taskId) : undefined;
    // 現在
    let h = `<div class="sec"><h4>現在</h4><div class="now">${esc(doing(w, e))}</div>`;
    if (t) {
      const si = LIFECYCLE.indexOf(t.state);
      h += `<div class="lifecycle">${LIFECYCLE.map((_, i) => `<span class="${i < si ? 'on' : i === si ? 'cur' : ''}"></span>`).join('')}</div><div class="lc-labels">${LIFECYCLE_LABEL.map((l) => `<span>${l}</span>`).join('')}</div>`;
      h += this.row('任務階段', `<span class="badge info">${TASK_STATE_LABEL[t.state]}</span>`);
    }
    h += this.row('位置', esc(whereIs(w, e)));
    const a = e as Entity & Record<string, any>;
    if (e.kind === 'worker') {
      const k = e as Worker;
      if (k.carry) h += this.row('搬運', esc(CARRY_LABEL[k.carry] ?? MATERIAL_LABEL[k.carry as Material] ?? k.carry));
      h += this.row('熟練度', `<span class="mono">${(k.skill * 100).toFixed(0)}%</span>`)
        + this.row('日薪', k.trade === 'erector' ? '外包安裝隊（計入塔吊作業費）' : `<span class="mono">$${WAGE_PER_DAY[k.trade]}</span>`);
    } else if (e.kind !== 'towerCrane' && e.kind !== 'hoist') h += this.row('速度', `<span class="mono">${(e.speed * 3.6).toFixed(1)} km/h</span>`);
    if (e.kind === 'dumpTruck') h += this.row('載土量', `<span class="mono">${(a.load ?? 0).toFixed(1)} / 12 m³</span>`);
    if (e.kind === 'excavator') h += this.row('鏟斗', `<span class="mono">${((a.fill ?? 0) * 100).toFixed(0)}%</span>`);
    if (e.kind === 'flatbed') {
      const parts = (a.parts as { k: PartKind }[] | undefined) ?? [];
      if (parts.length) {
        const cnt: Record<string, number> = {};
        for (const p of parts) cnt[p.k] = (cnt[p.k] ?? 0) + 1;
        h += this.row('貨物', esc(Object.entries(cnt).map(([k, n]) => `${PART[k as PartKind]?.label ?? k} × ${n}`).join('、')));
      } else if (a.mat && (a.units ?? 0) > 0) {
        h += this.row('貨物', `${MATERIAL_LABEL[a.mat as Material] ?? a.mat} <span class="mono">${(a.units ?? 0).toFixed(0)} ${MATERIAL_UNIT[a.mat as Material] ?? ''}</span>`);
      }
    }
    if (e.kind === 'mixer' || e.kind === 'pump') {
      const job = e.kind === 'mixer' ? w.logistics.jobs[a.job] : Object.values(w.logistics.jobs).find((j) => j.pump === e.id && j.state !== 'done');
      if (e.kind === 'mixer') h += this.row('混凝土', `<span class="mono">${(a.load ?? 0).toFixed(1)} m³</span>`);
      if (job) h += this.row('這次澆置', `${job.b}棟 <span class="mono">${job.poured.toFixed(1)} / ${job.need.toFixed(1)} m³</span> · 已派 ${job.mixers.length} 車`);
    }
    if (e.kind === 'towerCrane') h += this.towerCraneRows(e as TowerCrane);
    if (e.kind === 'mobileCrane') {
      const mc = e as MobileCrane;
      if (mc.loadMat) {
        const r = Math.cos(mc.luff) * mc.boom;
        const wt = liftWeight(mc.loadMat, mc.loadUnits);
        h += this.row('吊物', `${esc(MATERIAL_LABEL[mc.loadMat as Material] ?? mc.loadMat)} · <span class="mono">${wt.toFixed(1)}</span> t／額定 <span class="mono">${mobileRated(r).toFixed(1)}</span> t（半徑 ${r.toFixed(0)} m）`);
      }
    }
    if (e.kind === 'hoist') {
      const ho = e as Hoist, byLv: Record<number, number> = {};
      for (const q of ho.reqs) byLv[q.from] = (byLv[q.from] ?? 0) + 1;
      const b = w.bmap[ho.b];
      h += this.row('乘員', `<span class="mono">${ho.riders.length}</span> 人`) + this.row('等候', ho.reqs.length ? Object.entries(byLv).map(([lv, n]) => `${b ? w.construction.levelName(b, Number(lv)) : lv} ${n} 人`).join('、') : '無');
    }
    h += '</div>';
    // 為什麼
    const y = why(w, e);
    h += '<div class="sec"><h4>為什麼</h4>';
    if (!y) h += '<div class="tip">沒有在等，正常作業中。</div>';
    else {
      h += `<div class="why"><span class="badge bad">${esc(y.label)}</span>${y.mins >= 0 ? ` 已等 <b class="mono">${dur(y.mins)}</b>` : '（任務層級的等待）'}</div>`;
      if (y.blocker) h += `<div class="wl">前方被 ${this.link(y.blocker)} 擋住</div>`;
      if (y.queue) h += `<div class="wl">排在「${esc(y.queue.label)}」第 <b>${y.queue.pos}</b>／${y.queue.of} 位${y.queue.holders.length ? `，使用中：${this.names(y.queue.holders)}` : ''}</div>`;
      if (y.hoist) h += `<div class="wl">施工電梯排隊第 <b>${y.hoist.pos}</b>／${y.hoist.of} 位</div>`;
    }
    h += '</div>';
    // 接下來
    const nx = next(w, e);
    const canPath = e.kind === 'worker' || Array.isArray((e as Vehicle).route);
    if (nx.length || canPath) {
      h += `<div class="sec"><h4>接下來</h4>${nx.map((l) => `<div class="wl">› ${esc(l)}</div>`).join('') || '<div class="tip">沒有排定的移動</div>'}`;
      if (canPath) h += `<div class="btns"><button class="btn sm ${this.r.overlay.path ? 'on' : ''}" data-act="vpath">在場上顯示路徑（P）</button></div>`;
      h += '</div>';
    }
    // 持有
    const held = heldBy(w, e.id);
    if (held.length) h += `<div class="sec"><h4>持有</h4><div class="wl">${held.map(esc).join('、')}</div></div>`;
    // 最近
    const hist = this.history.of(e.id);
    h += `<div class="sec"><h4>最近</h4>${hist.length ? hist.map((m) => `<div class="hist ${m.wait ? 'w' : ''}"><span class="mono">${this.dayTime(m.t)}</span><span>${esc(m.text)}</span></div>`).join('') : '<div class="tip">選取後開始記錄狀態變化</div>'}</div>`;
    // 動作
    let act = `<button class="btn sm" data-act="follow">跟隨（F）</button>`;
    if (isRentable(e.kind) && !(e as Vehicle).leaving) act += `<button class="btn sm" data-act="offhire" title="收機後駛離工地（最短租期已預付）">退租</button>`;
    if (e.kind === 'worker' && !(e as Worker).dismissed) act += `<button class="btn sm" data-act="dismiss" title="放下工作後走出工地">解僱</button>`;
    h += `<div class="sec"><div class="btns">${act}</div>`;
    if (isRentable(e.kind) || e.kind === 'towerCrane') {
      const opts = [['', '自動調度'], ...w.buildings.map((b) => [b.id, `${b.id}棟`])];
      h += this.row('作業區域', `<select data-assign="1">${opts.map(([v, l]) => `<option value="${v}" ${e.assignZone === v ? 'selected' : ''}>${l}</option>`).join('')}</select>`);
    }
    return h + '</div>';
  }

  /** Tower crane: type, mast and height against what the structure needs, ties, its own works, the load (docs/TOWER_CRANE.md §8). */
  private towerCraneRows(tc: TowerCrane): string {
    const w = this.w;
    const lifts = w.tasks.list().filter((x) => x.type === 'lift' && x.state === 'pending');
    let h = this.row('型式', esc(CRANE_TYPE_LABEL[tc.ctype]));
    h += this.row('塔身', `<span class="mono">${tc.sections}</span> 節 · 回轉面 <span class="mono">${tc.slewY.toFixed(1)}</span> m`);
    const need = needNow(w), next = nextNeed(w, 1);
    h += this.row('需求高度', `目前 <span class="mono">${need.toFixed(1)}</span> m · 下一層澆置後 <span class="mono">${next.toFixed(1)}</span> m`);
    if (tc.ctype === 'tied') {
      const host = w.bmap[w.site.crane.host];
      const done = tc.ties.filter((t) => t.st === TIE_DONE);
      const names = host ? done.map((t) => `${w.construction.levelName(host, t.lv)}樓板`).join('、') : '';
      const plan = w.site.crane.ties.length;
      h += this.row('附著', `<span class="mono">${done.length}</span>／${plan} 道${names ? `（${esc(names)}）` : ''}`);
    }
    if (tc.op) {
      const op = tc.op;
      h += this.row('塔吊作業', `${esc(opStatus(tc))} · 已進行 <span class="mono">${dur(w.gm - op.t0)}</span>`);
      if (CRANE_WAIT[op.wait] && !['jack', 'tie'].includes(op.wait)) h += this.row('作業等候', esc(CRANE_WAIT[op.wait]));
      if (op.hold) h += this.row('停吊', `<span class="badge bad">停吊中</span> 排隊 <span class="mono">${lifts.length}</span> 吊等候`);
    } else if (tc.operational()) {
      const j = jackTarget(w, tc);
      const nextJack = j.n > tc.sections ? `即將頂升到 ${j.n} 節`
        : j.blocked === 'needTie' ? '需要更高，但要先裝下一道附著'
        : j.blocked === 'final' ? '已達最終高度'
        : `下一層樓板若需超過 ${tc.slewY.toFixed(1)} m 時頂升`;
      h += this.row('下一次頂升', esc(nextJack));
    }
    const part = tc.loadPart ? PART[tc.loadPart].label : '';
    if (tc.loadMat || part) {
      const r = Math.hypot(Math.sin(tc.slew) * tc.trolley, Math.cos(tc.slew) * tc.trolley);
      const t = liftWeight(tc.loadMat, tc.loadUnits, tc.loadPart || undefined);
      h += this.row('吊物', `${esc(part || (MATERIAL_LABEL[tc.loadMat as Material] ?? tc.loadMat))} · <span class="mono">${t.toFixed(1)}</span> t／額定 <span class="mono">${towerRated(r).toFixed(1)}</span> t（半徑 ${r.toFixed(0)} m）`);
    }
    const reasons = lifts.map((x) => liftWait(w, x));
    const low = reasons.filter((r) => r === 'craneLow').length;
    const over = reasons.filter((r) => r === 'overload').length;
    const notes: string[] = [];
    if (low) notes.push(`${low} 吊等候頂升`);
    if (over) notes.push(`${over} 吊超出額定起重量`);
    h += this.row('排隊吊運', `<span class="mono">${lifts.length}</span> 吊${notes.length ? `（${notes.join('、')}）` : ''}`) + this.row('風速', `<span class="mono">${w.weather.wind.toFixed(1)}</span> m/s（≥ ${WIND_CRANE_LIMIT} 停吊，≥ ${WIND_JACK_LIMIT} 停止頂升與附著）`);
    return h;
  }

  private buildingCard(b: Building): string {
    const w = this.w, r = this.r;
    const p = w.construction.progress(w, b);
    let h = `<div class="sec"><div class="row"><span class="k">完成度</span><span class="v mono">${pct(p)}</span></div><div class="bar"><b style="width:${p * 100}%"></b></div>
      ${this.row('目前階段', esc(b.complete ? '已竣工' : b.phase || '—'))}
      ${this.row('施工優先', `<span class="seg">${['低', '中', '高'].map((l, i) => `<button data-act="prio" data-v="${b.id}:${i}" class="${b.priority === i ? 'on' : ''}">${l}</button>`).join('')}</span>`)}</div>`;
    // floors: click one to cut the view away above it
    const rows: string[] = [];
    for (let k = b.top; k >= b.base + 1; k--) {
      const els = b.elems.filter((e) => e.lv === k);
      const frac = (pred: (e: typeof els[0]) => boolean, f: number) => { const a = els.filter(pred); return a.length ? a.filter((e) => e.st & f).length / a.length : -1; };
      const st = frac((e) => e.t === 'col' || e.t === 'slab' || e.t === 'wall' || e.t === 'beam', F.CONC);
      const fa = frac((e) => e.t === 'facade', F.DONE), me = frac((e) => e.t === 'fit', F.MEP), fi = frac((e) => e.t === 'fit', F.DONE);
      const cell = (v: number, c: string) => (v < 0 ? '<td class="n dim">—</td>' : `<td><div class="bar ${c}"><b style="width:${v * 100}%"></b></div></td>`);
      rows.push(`<tr class="fl ${r.cutLevel === k ? 'cur' : ''}" data-act="cut" data-v="${k}"><td>${k <= 0 ? 'B' + (1 - k) : k + 'F'}</td>${cell(st, '')}${cell(fa, 'b')}${cell(me, 'g')}${cell(fi, 'g')}</tr>`);
    }
    h += `<div class="sec"><h4>各樓層（點一層即剖視到該層）</h4><table class="t fls"><tr><th>樓層</th><th>結構</th><th>外牆</th><th>機電</th><th>裝修</th></tr>${rows.join('')}</table></div>`;
    // work packages under way, what holds them back, curing countdowns
    const { live, upcoming } = wpsOf(w, b);
    const wpRow = (x: typeof live[0]) => {
      const y = wpWhy(w, x);
      const status = y.cureIn > 0 ? `<span class="badge info">養護剩 ${dur(y.cureIn)}</span>` : y.minIn > 0 ? `<span class="badge warn">${dur(y.minIn)} 後可開始</span>` : y.block ? `<span class="badge bad">${esc(y.block)}</span>` : '<span class="badge ok">進行</span>';
      const deps = y.deps.length ? `<div class="dep">等：${y.deps.slice(0, 2).map((d) => esc(wpName(w, d))).join('、')}${y.deps.length > 2 ? ` 等 ${y.deps.length} 項` : ''}</div>` : '';
      return `<div class="wp"><div class="row"><span class="k">${esc(wpName(w, x))}</span><span class="v">${x.items.length ? `<span class="mono">${x.done}/${x.items.length}</span> ` : ''}${status}</span></div>${deps}</div>`;
    };
    h += `<div class="sec"><h4>進行中的工作包</h4>${live.slice(0, 10).map(wpRow).join('') || '<div class="tip">無</div>'}</div>`;
    if (upcoming.length) h += `<div class="sec"><h4>即將開始</h4>${upcoming.map((x) => `<div class="wl">› ${esc(wpName(w, x))}</div>`).join('')}</div>`;
    // material staged on the floors
    const stages = Object.values(w.inv.stores).filter((s) => s.kind === 'stage' && s.b === b.id && MATERIALS.some((m) => s.stock[m] > 0.05));
    if (stages.length) h += `<div class="sec"><h4>樓層工作面材料</h4>${stages.sort((x, y2) => y2.level - x.level).slice(0, 8).map((s) => this.row(w.construction.levelName(b, s.level), MATERIALS.filter((m) => s.stock[m] > 0.05).map((m) => `${MATERIAL_LABEL[m]} <span class="mono">${s.stock[m].toFixed(1)}</span>`).join('、'))).join('')}</div>`;
    return h + `<div class="sec"><div class="btns"><button class="btn sm" data-act="pickb" data-v="${b.id}">鏡頭移到此棟</button></div></div>`;
  }

  private zoneCard(id: string): string {
    const w = this.w, z = zoneById.get(id)!;
    const row = (key: string, title: string) => {
      const l = w.locks.m[key];
      const ents = (ids: number[]) => ids.map((x) => w.ent(x)).filter((x): x is Entity => !!x && !x.removed);
      const hs = l ? ents(l.holders) : [], qs = l ? ents(l.queue) : [];
      return `<div class="sec"><h4>${title}</h4>${this.row('容量', `<span class="mono">${hs.length} / ${l?.cap ?? z.cap}</span>`)}${this.row('使用中', hs.length ? this.names(hs) : '無')}${this.row('排隊', qs.length ? qs.map((q, i) => `${i + 1}. ${this.link(q)}`).join('　') : '無')}</div>`;
    };
    let h = row('z:' + id, '佔用');
    if (z.lane) h += row(z.lane, `單車通道（${esc(lockName(w, z.lane))}）`);
    if (z.holdLock) h += row(z.holdLock, '等候位');
    h += `<div class="sec">${this.row('進場路徑', `${z.entries.length} 條`)}${this.row('出場路徑', `${z.exits.length} 條`)}<div class="tip">開啟「區域」可在場上看到進出路徑與等候位。</div></div>`;
    return h;
  }

  private storeCard(id: string): string {
    const s = this.w.inv.stores[id]!;
    const mats = MATERIALS.filter((m) => s.stock[m] > 0.05 || s.inbound[m] > 0.05 || m === s.material);
    return `<div class="sec">${this.row('容量', `<span class="mono">${(this.w.inv.total(s)).toFixed(0)} / ${s.cap}</span>`)}${mats.map((m) => this.row(MATERIAL_LABEL[m], `<span class="mono">${s.stock[m].toFixed(1)}</span> ${MATERIAL_UNIT[m]}${s.inbound[m] > 0.05 ? ` · 送來中 <span class="mono">${s.inbound[m].toFixed(1)}</span>` : ''}`)).join('')}</div>`;
  }

  // ------------------------------------------------------------------ left drawer
  private renderDrawer() {
    const d = this.root.querySelector('#drawer') as HTMLElement;
    d.style.display = this.page ? 'flex' : 'none';
    if (!this.page) return;
    const tab = (p: typeof PAGES[0]) => `<button data-page="${p.id}" class="${this.page === p.id ? 'on' : ''}" title="${p.title}">${svg(p.id)}<span>${p.label}</span></button>`;
    this.put('tabs', `<div class="tg">看</div>${PAGES.filter((p) => !p.play).map(tab).join('')}<div class="tg">玩</div>${PAGES.filter((p) => p.play).map(tab).join('')}`);
    const p = PAGES.find((x) => x.id === this.page)!;
    let body = '';
    switch (this.page) {
      case 'progress': body = this.progressPage(); break;
      case 'logistics': body = this.logisticsPage(); break;
      case 'traffic': body = this.trafficPage(); break;
      case 'fleet': body = this.fleetPage(); break;
      case 'waiting': body = this.waitingPage(); break;
      case 'cost': body = this.costPage(); break;
      case 'events': body = this.eventsPage(); break;
      case 'machines': body = this.machinesPage(); break;
      case 'crew': body = this.crewPage(); break;
      case 'supply': body = this.supplyPage(); break;
      case 'plan': body = this.planPage(); break;
      case 'save': body = this.savePage(); break;
    }
    this.put('page', `<div class="ph"><h3>${p.title}</h3><button class="ib sm" data-act="closePage" title="關閉（I）">${svg('close')}</button></div>${body}`);
  }
  private dayTime(gm: number) {
    const tm = START_MIN + gm;
    return `D${Math.floor(tm / 1440) + this.w.startDay} ${hm(tm % 1440)}`;
  }
  private phaseBar(b: Building) {
    const w = this.w;
    let tot = 0; const parts = PHASES.map(() => ({ done: 0, all: 0 }));
    for (const id of b.wps) { const wp = w.wps[id]; const n = Math.max(1, wp.items.length); const ci = PHASES.findIndex((c) => c[1](wp.kind)); if (ci < 0) continue; parts[ci].all += n; parts[ci].done += wp.state === 'done' ? n : wp.done; tot += n; }
    return `<div class="phasebar">${PHASES.map((c, i) => `<i style="width:${tot ? (parts[i].done / tot) * 100 : 0}%;background:${c[2]}" title="${c[0]}"></i>`).join('')}</div>`;
  }

  private progressPage(): string {
    const w = this.w, prog = w.overallProgress();
    let h = `<div class="sec"><div class="big mono">${pct(prog)}</div><div class="bar"><b style="width:${prog * 100}%"></b></div><div class="tip">第 ${w.clock.day} 天 · 本次已施工 ${costDay(w.gm) + 1} 天</div></div>`;
    h += `<div class="sec"><h4>各棟</h4>${w.buildings.map((b) => `<div class="bl" data-act="pickb" data-v="${b.id}"><div class="row"><span class="k"><a class="ln">${esc(b.def.name)}</a></span><span class="v mono">${pct(w.construction.progress(w, b))}</span></div>${this.phaseBar(b)}<div class="tip">${esc(b.complete ? '已竣工' : b.phase || '—')}</div></div>`).join('')}
      <div class="lis">${PHASES.map((c) => `<span class="li"><i class="sw" style="background:${c[2]}"></i>${c[0]}</span>`).join('')}</div></div>`;
    const curing: string[] = [], blocked: string[] = [], soon: string[] = [];
    for (const b of w.buildings) {
      const { live, upcoming, curing: cu } = wpsOf(w, b);
      for (const x of cu) curing.push(`<div class="row" data-act="pickb" data-v="${b.id}"><span class="k">${esc(wpName(w, x))}</span><span class="v"><span class="badge info">剩 ${dur(wpWhy(w, x).cureIn)}</span></span></div>`);
      for (const x of live) { const y = wpWhy(w, x); if (y.block && !y.cureIn) blocked.push(`<div class="row" data-act="pickb" data-v="${b.id}"><span class="k">${esc(wpName(w, x))}</span><span class="v"><span class="badge bad">${esc(y.block)}</span></span></div>`); }
      for (const x of upcoming.slice(0, 2)) soon.push(`<div class="wl">› ${esc(wpName(w, x))}</div>`);
    }
    h += `<div class="sec"><h4>養護中</h4>${curing.join('') || '<div class="tip">無</div>'}</div>`;
    h += `<div class="sec"><h4>受阻的工作包</h4>${blocked.slice(0, 12).join('') || '<div class="tip">無</div>'}</div>`;
    h += `<div class="sec"><h4>即將開始</h4>${soon.join('') || '<div class="tip">無</div>'}</div>`;
    return h;
  }

  private logisticsPage(): string {
    const w = this.w, inv = w.inv;
    const onFloors = (m: Material) => Object.values(inv.stores).filter((s) => s.kind === 'stage').reduce((a, s) => a + s.stock[m], 0);
    let h = `<div class="sec"><h4>材料在哪裡</h4><table class="t"><tr><th>材料</th><th class="n">材料場</th><th class="n">在途</th><th class="n">樓層</th></tr>${MATERIALS.map((m) => `<tr><td>${MATERIAL_LABEL[m]}</td><td class="n mono">${inv.yardStock(m).toFixed(0)}/${inv.yardCap(m)}</td><td class="n mono">${inv.inTransit(m).toFixed(0)}</td><td class="n mono">${onFloors(m).toFixed(1)}</td></tr>`).join('')}</table></div>`;
    const orders = inv.orders.filter((o) => o.state !== 'done');
    h += `<div class="sec"><h4>訂單</h4>${orders.map((o) => this.row(`${MATERIAL_LABEL[o.material]} ${o.units}${MATERIAL_UNIT[o.material]}${o.auto ? ' <span class="dim">自動</span>' : ''}`, `${ORDER_STATE[o.state] ?? o.state}${o.state === 'scheduled' && o.eta > w.gm ? ` · ${dur(o.eta - w.gm)} 後出貨` : ''}`)).join('') || '<div class="tip">沒有在途訂單</div>'}</div>`;
    const tc = w.list.find((e) => e.kind === 'towerCrane' && !e.removed);
    if (tc) {
      const lifts = w.tasks.list().filter((x) => x.type === 'lift' && x.state === 'pending');
      const hold = craneHold(w);
      const reasons = lifts.map((x) => liftWait(w, x));
      const notes: string[] = [];
      const low = reasons.filter((r) => r === 'craneLow').length;
      const over = reasons.filter((r) => r === 'overload').length;
      if (low) notes.push(`${low} 等候頂升`);
      if (over) notes.push(`${over} 超重`);
      h += `<div class="sec"><h4>塔吊</h4>${this.row(this.link(tc), esc(doing(w, tc)))}${hold ? this.row('狀態', `<span class="badge bad">${esc(hold)}</span>`) : ''}${this.row('排隊吊運', `<span class="mono">${lifts.length}</span> 吊${notes.length ? `（${notes.join('、')}）` : ''}`)}</div>`;
    }
    const hoists = w.list.filter((e) => e.kind === 'hoist' && !e.removed) as Hoist[];
    if (hoists.length) h += `<div class="sec"><h4>施工電梯</h4>${hoists.map((ho) => this.row(this.link(ho), `乘員 <span class="mono">${ho.riders.length}</span> · 等候 <span class="mono">${ho.reqs.length}</span>`)).join('')}</div>`;
    const jobs = Object.values(w.logistics.jobs).filter((j) => j.state !== 'done');
    h += `<div class="sec"><h4>混凝土澆置</h4>${jobs.map((j) => `<div class="wp">${this.row(`${j.b}棟 ${w.bmap[j.b] ? w.construction.levelName(w.bmap[j.b], j.lvl) : ''}`, `<span class="mono">${j.poured.toFixed(1)} / ${j.need.toFixed(1)} m³</span>`)}<div class="bar b"><b style="width:${j.need ? (j.poured / j.need) * 100 : 0}%"></b></div><div class="dep">已派 ${j.mixers.length} 車 · ${j.state === 'waitPump' ? '等泵浦車' : '澆置中'}${j.waitReason ? ` · ${esc(WAIT_LABEL[j.waitReason] ?? j.waitReason)}` : ''}</div></div>`).join('') || '<div class="tip">目前沒有澆置</div>'}</div>`;
    const pits = Object.entries(w.earth.pits);
    h += `<div class="sec"><h4>土方</h4>${pits.map(([id, p]) => this.row(`${id} 坑`, `<span class="mono">${pct(p.progress(w), 0)}</span>${p.done ? ' 完成' : ''}`)).join('')}${this.row('土方堆', `<span class="mono">${w.earth.stockVolume(w).toFixed(0)}</span> m³`)}${this.row('車次（場內／外運／購土）', `<span class="mono">${w.stats.n('loadsOn')} / ${w.stats.n('loadsOff')} / ${w.stats.n('loadsIn')}</span>`)}</div>`;
    return h;
  }

  private trafficPage(): string {
    const w = this.w, rows = lockRows(w);
    let h = `<div class="sec"><div class="tip">車輛先預約再出發：停車位、坑口、單車通道、裝載位、大門都是先到先得的鎖。這裡列出現在誰在用、誰在排。</div></div>`;
    h += `<div class="sec"><h4>鎖與排隊</h4>${rows.map((l) => `<div class="lk"><div class="row"><span class="k">${l.key.startsWith('z:') ? `<a class="ln" data-act="pickz" data-v="${l.key.slice(2)}">${esc(l.label)}</a>` : esc(l.label)}</span><span class="v mono">${l.holders.length}/${l.cap}</span></div>${l.holders.length ? `<div class="dep">使用中：${this.names(l.holders)}</div>` : ''}${l.queue.length ? `<div class="dep">排隊：${l.queue.map((q, i) => `${i + 1}. ${this.link(q)}`).join('　')}</div>` : ''}</div>`).join('') || '<div class="tip">沒有使用中的鎖</div>'}</div>`;
    const cars = w.list.filter((e) => e.kind !== 'worker' && e.kind !== 'car' && e.active && !e.removed && Array.isArray((e as Vehicle).route)).length;
    h += `<div class="sec"><h4>統計</h4>${this.row('場內車輛', `<span class="mono">${cars}</span>`)}${this.row('壅塞化解次數', `<span class="mono">${w.stats.n('deadlock')}</span>`)}</div>`;
    return h;
  }

  private fleetPage(): string {
    const w = this.w;
    const util = Object.entries(w.stats.util).filter(([, u]) => u.work + u.wait + u.idle > 0);
    let h = `<div class="sec"><h4>時間花在哪（作業／等待／閒置）</h4>${util.map(([k, u]) => {
      const t = u.work + u.wait + u.idle;
      return `<div class="ut"><span>${k === 'worker' ? '工人' : MACHINE_LABEL[k as MachineKind] ?? k}</span><div class="stack"><i style="width:${(u.work / t) * 100}%;background:var(--ok)"></i><i style="width:${(u.wait / t) * 100}%;background:var(--bad)"></i><i style="width:${(u.idle / t) * 100}%;background:rgba(255,255,255,0.18)"></i></div><span class="mono">${pct(u.work / t, 0)}</span></div>`;
    }).join('')}<div class="lis"><span class="li"><i class="sw" style="background:var(--ok)"></i>作業</span><span class="li"><i class="sw" style="background:var(--bad)"></i>等待</span><span class="li"><i class="sw" style="background:rgba(255,255,255,0.18)"></i>閒置</span></div></div>`;
    const machines = w.list.filter((e) => !e.removed && (isRentable(e.kind) || e.kind === 'towerCrane' || e.kind === 'hoist'));
    const rosterRow = (e: Entity, tag = '') => { const y = why(w, e); return `<div class="roster" data-act="pick" data-v="${e.id}"><div class="rn"><b>${esc(e.name)}</b><span class="sub">${esc(whereIs(w, e))}</span></div><div class="rd">${tag}${esc(doing(w, e))}${y ? ` · <span class="badge bad">${esc(y.label)}</span>` : ''}</div></div>`; };
    h += `<div class="sec"><h4>機具（${machines.length}）</h4>${machines.map((e) => rosterRow(e, (e as Vehicle).leaving ? '<span class="badge warn">離場中</span> ' : '')).join('')}</div>`;
    const all = w.workers().filter((x) => !this.rosterTrade || x.trade === this.rosterTrade);
    const chips = [['', '全部'], ...TRADES.map((t) => [t, TRADE_LABEL[t]])].map(([k, l]) => `<button data-act="rosterTrade" data-v="${k}" class="${this.rosterTrade === k ? 'on' : ''}">${l}</button>`).join('');
    h += `<div class="sec"><h4>人員（${all.length}）</h4><div class="seg wrap">${chips}</div>${all.sort((a, b) => a.trade.localeCompare(b.trade) || a.id - b.id).map((x) => rosterRow(x, x.dismissed ? '<span class="badge warn">離場中</span> ' : !x.onSite ? '<span class="badge">未到場</span> ' : '')).join('')}</div>`;
    return h;
  }

  private waitingPage(): string {
    const w = this.w, list = waiting(w);
    let h = `<div class="sec"><h4>現在（${list.length}）</h4>${list.slice(0, 40).map(({ e, why: y }) => `<div class="roster" data-act="pick" data-v="${e.id}"><div class="rn"><b>${esc(e.name)}</b><span class="sub mono">${y.mins >= 0 ? dur(y.mins) : ''}</span></div><div class="rd"><span class="badge bad">${esc(y.label)}</span>${y.blocker ? ` · 被 ${esc(y.blocker.name)} 擋住` : ''}${y.queue ? ` · ${esc(y.queue.label)} 第 ${y.queue.pos}/${y.queue.of} 位` : ''}${y.hoist ? ` · 電梯第 ${y.hoist.pos}/${y.hoist.of} 位` : ''}</div></div>`).join('') || '<div class="tip">沒有人在等</div>'}</div>`;
    const wt = Object.entries(w.stats.recentWaits()).filter(([k]) => k !== 'loading' && k !== 'unloading').sort((a, b) => b[1] - a[1]);
    const max = wt[0]?.[1] ?? 1;
    h += `<div class="sec"><h4>近 12 小時的等待（工時）</h4>${wt.slice(0, 10).map(([k, v]) => `<div class="wait-row"><span>${esc(WAIT_LABEL[k] ?? k)}</span><div class="bar r"><b style="width:${(v / max) * 100}%"></b></div><span class="mono">${(v / 60).toFixed(1)}</span></div>`).join('') || '<div class="tip">無</div>'}</div>`;
    return h;
  }

  private costPage(): string {
    const w = this.w, inv = w.inv, today = costDay(w.gm), days = today + 1;
    const todaySum = Object.values(inv.daily[String(today)] ?? {}).reduce((a, v) => a + v, 0);
    let h = `<div class="sec"><div class="big mono">${money(inv.cost)}</div><div class="tip">本次開工以來的累計成本。不設預算上限，所有支出只做紀錄。</div>
      ${this.row('今日', `<span class="mono">${money(todaySum)}</span>`)}${this.row('已施工', `<span class="mono">${days}</span> 天 · 平均每天 <span class="mono">${money(inv.cost / days)}</span>`)}${this.row('整體進度', `<span class="mono">${pct(w.overallProgress())}</span>`)}</div>`;
    const src = this.costRange === 'today' ? inv.daily[String(today)] ?? {} : inv.spent;
    const cats = Object.entries(src).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]), max = cats[0]?.[1] ?? 1;
    h += `<div class="sec"><h4>依分類 <span class="seg">${[['all', '全部'], ['today', '今日']].map(([k, l]) => `<button data-act="costr" data-v="${k}" class="${this.costRange === k ? 'on' : ''}">${l}</button>`).join('')}</span></h4>${cats.map(([k, v]) => `<div class="wait-row"><span>${COST_LABEL[k] ?? k}</span><div class="bar"><b style="width:${(v / max) * 100}%;background:${COST_COLOR[k] ?? 'var(--acc)'}"></b></div><span class="mono">${money(v)}</span></div>`).join('') || '<div class="tip">無</div>'}</div>`;
    const keys = Object.keys(inv.daily).map(Number).sort((a, b) => a - b).slice(-14);
    const tot = (d: number) => Object.values(inv.daily[String(d)]).reduce((a, v) => a + v, 0);
    const dmax = Math.max(1, ...keys.map(tot));
    h += `<div class="sec"><h4>每日支出</h4><div class="days">${keys.map((d) => `<div class="day" title="第 ${d + w.startDay} 天 ${money(tot(d))}"><div class="col" style="height:${(tot(d) / dmax) * 100}%">${Object.entries(inv.daily[String(d)]).filter(([, v]) => v > 0).map(([k, v]) => `<i style="flex:${v};background:${COST_COLOR[k] ?? 'var(--acc)'}"></i>`).join('')}</div><span>${d + w.startDay}</span></div>`).join('')}</div></div>`;
    h += `<div class="sec"><h4>大筆支出</h4>${[...inv.ledger].reverse().slice(0, 15).map((x) => `<div class="hist"><span class="mono">${this.dayTime(x.t)}</span><span>${x.what ? `${esc(x.what)} <span class="dim">${COST_LABEL[x.cat] ?? x.cat}</span>` : COST_LABEL[x.cat] ?? x.cat}</span><span class="mono">${money(x.amt)}</span></div>`).join('') || '<div class="tip">尚無</div>'}</div>`;
    return h;
  }

  private eventsPage(): string {
    const w = this.w;
    const chips = [['', '全部'], ...Object.entries(EVENT_KIND)].map(([k, l]) => `<button data-act="evf" data-v="${k}" class="${this.evFilter === k ? 'on' : ''}">${l}</button>`).join('');
    const rows: string[] = [];
    for (let i = w.events.length - 1; i >= 0 && rows.length < 80; i--) {
      const ev = w.events[i];
      if (this.evFilter && ev.kind !== this.evFilter) continue;
      const can = ev.e !== undefined || ev.b !== undefined || ev.x !== undefined;
      rows.push(`<div class="ev ${ev.kind} ${can ? 'can' : ''}" ${can ? `data-act="pickevent" data-v="${i}" title="定位"` : ''}><span class="mono">${this.dayTime(ev.t)}</span><span>${esc(ev.text)}</span></div>`);
    }
    return `<div class="sec"><div class="seg wrap">${chips}</div>${rows.join('') || '<div class="tip">無</div>'}</div>`;
  }

  private stepper(minus: string, plus: string, v: string, n: number, can: boolean): string {
    return `<span class="step"><button data-act="${minus}" data-v="${v}" ${can ? '' : 'disabled'} title="減少">−</button><b class="mono">${n}</b><button data-act="${plus}" data-v="${v}" title="增加">＋</button></span>`;
  }

  private machinesPage(): string {
    const w = this.w;
    let h = `<div class="sec"><div class="tip">按 ＋ 就有一台從路口開進來、按 − 就有一台閒置的收機離場。所有支出都記在成本頁，不設上限。</div></div>`;
    h += `<div class="sec"><h4>租用機具</h4>${RENTABLE.map((k) => {
      const here = w.list.filter((e) => e.kind === k && !e.removed && !(e as Vehicle).leaving).length;
      return `<div class="pl"><span class="nm">${MACHINE_LABEL[k]}<small>進場 ${money(MACHINE_DEPLOY_FEE[k] ?? 0)} · ${money(MACHINE_RENT[k] ?? 0)}/時</small></span>${this.stepper('mach-', 'mach+', k, here, here > 0)}</div>`;
    }).join('')}</div>`;
    return h;
  }

  private crewPage(): string {
    const w = this.w;
    let h = `<div class="sec"><div class="tip">按 ＋ 招募的工人會在下一班次進場、按 − 放下手邊工作後離場。工資依日薪計，不設上限。</div></div>`;
    h += `<div class="sec"><h4>各工種人數</h4>${TRADES.map((t) => {
      const n = w.workers().filter((x) => x.trade === t && !x.dismissed).length;
      return `<div class="pl"><span class="nm">${TRADE_LABEL[t]}<small>日薪 $${WAGE_PER_DAY[t]} · 招募 ${money(RECRUIT_FEE)}</small></span>${this.stepper('crew-', 'crew+', t, n, n > 0)}</div>`;
    }).join('')}</div>`;
    return h;
  }

  private supplyPage(): string {
    const w = this.w;
    let h = `<div class="sec"><div class="chk" data-act="toggle" data-v="autoProcure"><span>自動補貨</span><span class="switch ${w.settings.autoProcure ? 'on' : ''}"></span></div>
      <div class="tip">開啟時，場內存量低於補貨點就自動叫車送貨；隨時也可手動「訂一車」。</div></div>`;
    h += `<div class="sec"><h4>補貨點與叫貨</h4>${MATERIALS.map((m) => `<div class="pl"><span class="nm">${MATERIAL_LABEL[m]}<small>場內 ${w.inv.yardStock(m).toFixed(0)}/${w.inv.yardCap(m)}</small></span><span class="rg"><input type="range" min="0" max="90" step="5" value="${Math.round(w.settings.reorder[m] * 100)}" data-reorder="${m}" title="補貨點"><output class="mono">${Math.round(w.settings.reorder[m] * 100)}%</output></span><button class="btn sm" data-act="order" data-v="${m}" title="${DELIVERY_SIZE[m]}${MATERIAL_UNIT[m]} · ${money(MATERIAL_COST[m] * DELIVERY_SIZE[m])}">訂一車</button></div>`).join('')}</div>`;
    return h;
  }

  private planPage(): string {
    const w = this.w;
    let h = `<div class="sec"><h4>場地設施</h4><div class="btns"><button class="btn ${this.tool === 'road' ? 'pri' : ''}" data-act="tool" data-v="road">規劃道路（2）</button><button class="btn ${this.tool === 'pad' ? 'pri' : ''}" data-act="tool" data-v="pad">放堆置區（3）</button></div>
      ${this.tool === 'pad' ? `<div class="seg wrap" style="margin-top:6px">${MATERIALS.map((m) => `<button data-act="padmat" data-v="${m}" class="${this.padMat === m ? 'on' : ''}">${MATERIAL_LABEL[m]}</button>`).join('')}</div>` : ''}
      <div class="tip" style="margin-top:6px">道路每格 $1.4k，推土機整平、壓路機壓實後開放；堆置區每處 $2.5k，需平坦空地、不壓道路。</div></div>`;
    h += `<div class="sec"><h4>各棟優先順序</h4>${w.buildings.map((b) => this.row(esc(b.def.name), `<span class="seg">${['低', '中', '高'].map((l, i) => `<button data-act="prio" data-v="${b.id}:${i}" class="${b.priority === i ? 'on' : ''}">${l}</button>`).join('')}</span>`)).join('')}</div>`;
    h += `<div class="sec"><h4>作業政策</h4>
      <div class="chk" data-act="toggle" data-v="nightShift"><span>夜間施工（加班費 ×1.5）</span><span class="switch ${w.settings.nightShift ? 'on' : ''}"></span></div>
      <div class="chk" data-act="toggle" data-v="nightSkip"><span>收工時段自動快轉</span><span class="switch ${w.settings.nightSkip ? 'on' : ''}"></span></div>
      <div class="chk" data-act="toggle" data-v="haulOffsite"><span>開挖土方全部外運（回填時購土）</span><span class="switch ${w.settings.haulOffsite ? 'on' : ''}"></span></div>
      <div class="pl"><span class="nm">混凝土派車間隔</span><span class="rg"><input type="range" min="10" max="60" step="2" value="${w.settings.concreteInterval}" data-mix="1"><output class="mono">${w.settings.concreteInterval} 分</output></span></div></div>`;
    return h;
  }

  private savePage(): string {
    let has = false; try { has = !!localStorage.getItem('cstr-save'); } catch { /* storage blocked */ }
    let h = `<div class="sec"><h4>本機存檔</h4><div class="btns"><button class="btn pri" data-act="save">存檔</button><button class="btn" data-act="load" ${has ? '' : 'disabled'}>讀取存檔</button></div></div>`;
    h += `<div class="sec"><h4>開始新工地</h4>${SCENARIOS.map((s) => `<div class="pl"><span class="nm">${esc(s.name)}<small>${esc(s.desc)}</small></span><button class="btn sm" data-act="newSite" data-v="${s.id}">開工</button></div>`).join('')}</div>`;
    return h;
  }

  private toolbarHtml(): string {
    if (this.tool === 'road') return `<span>規劃道路：在場上點擊或拖曳 4 m 道路格（每格 $1.4k）</span><button class="btn sm pri" data-act="tool" data-v="road">完成</button>`;
    return `<span>放堆置區：點擊平坦空地（每處 $2.5k）</span><span class="seg">${MATERIALS.map((m) => `<button data-act="padmat" data-v="${m}" class="${this.padMat === m ? 'on' : ''}">${MATERIAL_LABEL[m]}</button>`).join('')}</span><button class="btn sm pri" data-act="tool" data-v="pad">完成</button>`;
  }

  // ------------------------------------------------------------------ event line, selection tag
  private renderTicker() {
    const el = this.root.querySelector('#ticker') as HTMLElement;
    const last = this.w.events[this.w.events.length - 1];
    if (last && last !== this.lastEvent) {
      const first = this.lastEvent === null;
      this.lastEvent = last;
      if (!first) {
        this.eventAt = performance.now();
        el.innerHTML = `<span class="mono">${this.dayTime(last.t)}</span>${esc(last.text)}`;
        el.className = `on ${last.kind}`;
      }
    }
    if (el.classList.contains('on') && performance.now() - this.eventAt > 7000) el.classList.remove('on');
  }
  private renderLabel() {
    const s = this.sel;
    if (!s || s.type !== 'entity' || this.hidden) { this.label.style.display = 'none'; return; }
    const e = this.w.ent(s.id); if (!e || !e.active) { this.label.style.display = 'none'; return; }
    const v = new THREE.Vector3(e.x, e.y + (e.kind === 'worker' ? 2.2 : e.kind === 'towerCrane' ? 62 : 4.5), e.z).project(this.r.rig.cam);
    const c = this.r.renderer.domElement;
    this.label.style.display = 'block';
    this.label.style.left = `${((v.x + 1) / 2) * c.clientWidth}px`; this.label.style.top = `${((1 - v.y) / 2) * c.clientHeight}px`;
    this.label.textContent = e.name;
  }
}
