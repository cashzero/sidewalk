// Watching-first DOM interface: a slim top bar, on-demand information and direct sandbox controls.
import { display, getLanguage, LANGUAGES, preferredLanguage, saveLanguage, t as tr } from '../i18n/index.ts';
import * as THREE from 'three';
import type { World } from '../sim/world.ts';
import type { SceneRenderer, Selection } from '../render/renderer.ts';
import {
  TRADES, TRADE_LABEL, MATERIALS, MATERIAL_LABEL, MATERIAL_UNIT, MACHINE_LABEL, MACHINE_RENT, MACHINE_DEPLOY_FEE, WAGE_PER_DAY, RECRUIT_FEE,
  MIN_RENT_MIN, DELIVERY_SIZE, MATERIAL_COST, START_MIN, WIND_CRANE_LIMIT, WIND_JACK_LIMIT, type Trade, type Material, type MachineKind,
} from '../sim/config.ts';
import { TASK_STATE_LABEL } from '../sim/tasks.ts';
import { F, type Building } from '../sim/building.ts';
import { BUILDINGS, tileOf, zoneById, PAD_SIZE } from '../sim/layout.ts';
import { SCENARIOS, scenarioById } from '../sim/scenario.ts';
import { costDay } from '../sim/inventory.ts';
import type { Entity } from '../sim/entity.ts';
import type { Worker } from '../sim/agents/worker.ts';
import type { Vehicle } from '../sim/vehicle.ts';
import type { Hoist } from '../sim/agents/hoist.ts';
import { type MobileCrane, type TowerCrane } from '../sim/agents/cranes.ts';
import { CRANE_TYPE_LABEL, PART, liftWeight, mobileRated, towerRated, type CraneType, type PartKind } from '../sim/craneGeometry.ts';
import { checkCraneReach, defaultSite } from '../sim/craneSite.ts';
import { CLIMB_DONE, CRANE_WAIT, TIE_DONE, climbTarget, jackTarget, needNow, nextNeed, opStatus } from '../sim/craneWorks.ts';
import { GRID_MODES, CELL, LEG, MARK_COLOR, legendFor, pathOf, zoneAt, type LegKind, type MarkKind as PathMarkKind } from '../render/navOverlay.ts';
import { MARK_KIND } from '../render/statusMarkers.ts';
import { VIEWS, type ViewId } from '../render/camera.ts';
import { WAIT_LABEL, LIFECYCLE, LIFECYCLE_LABEL, RENTABLE, COST_LABEL, COST_COLOR, EVENT_KIND, esc, money, pct, hm, dur } from './labels.ts';
import { doing, whereIs, why, waiting, next, heldBy, lockRows, lockName, wpWhy, wpName, wpsOf, craneHold, liftWait } from './explain.ts';
import { History } from './history.ts';
import { TvNavigation } from './tv.ts';

export { WAIT_LABEL };

const ICON: Record<string, string> = {
  menu: '<path d="M4 7h16M4 12h16M4 17h16"/>',
  camera: '<rect x="3" y="6.5" width="12.5" height="11" rx="2"/><path d="M15.5 10.5l5.5-3v9l-5.5-3z"/>',
  floors: '<rect x="5" y="3" width="14" height="18" rx="1"/><path d="M5 9h14M5 15h14"/>',
  layers: '<path d="M12 3l9 4.5-9 4.5-9-4.5z"/><path d="M3 12l9 4.5 9-4.5"/><path d="M3 16.5L12 21l9-4.5"/>',
  city: '<path d="M3 20h18M5 20V10h5v10M10 20V5h9v15M13 9h3M13 13h3"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 00.33 1.82l.06.06a2 2 0 01-2.83 2.83l-.06-.06a1.65 1.65 0 00-1.82-.33 1.65 1.65 0 00-1 1.51V21a2 2 0 01-4 0v-.09a1.65 1.65 0 00-1-1.51 1.65 1.65 0 00-1.82.33l-.06.06a2 2 0 01-2.83-2.83l.06-.06a1.65 1.65 0 00.33-1.82 1.65 1.65 0 00-1.51-1H3a2 2 0 010-4h.09a1.65 1.65 0 001.51-1 1.65 1.65 0 00-.33-1.82l-.06-.06a2 2 0 012.83-2.83l.06.06a1.65 1.65 0 001.82.33H9a1.65 1.65 0 001-1.51V3a2 2 0 014 0v.09a1.65 1.65 0 001 1.51 1.65 1.65 0 001.82-.33l.06-.06a2 2 0 012.83 2.83l-.06.06a1.65 1.65 0 00-.33 1.82V9c.26.6.85 1 1.51 1H21a2 2 0 010 4h-.09c-.66 0-1.25.4-1.51 1z"/>',
  grid: '<rect x="3" y="3" width="18" height="18" rx="1"/><path d="M9 3v18M15 3v18M3 9h18M3 15h18"/>',
  zones: '<rect x="4" y="6" width="10" height="12" rx="1" stroke-dasharray="2 2"/><path d="M14 12h7M18 9l3 3-3 3"/>',
  path: '<circle cx="5" cy="18" r="2"/><circle cx="19" cy="6" r="2"/><path d="M7 18h6a3 3 0 000-6h-2a3 3 0 010-6h6"/>',
  marks: '<circle cx="12" cy="10" r="6"/><path d="M12 16v5M12 7v3.5M12 13v.2"/>',
  topview: '<rect x="4" y="4" width="16" height="16" rx="2"/><path d="M12 7.5l3.2 8.5-3.2-2.2-3.2 2.2z"/>',
  progress: '<path d="M3 21h18M5 21V9l7-5 7 5v12M9 21v-6h6v6"/>',
  logistics: '<path d="M3 8l9-5 9 5-9 5z"/><path d="M3 8v8l9 5 9-5V8"/>',
  traffic: '<path d="M8 3L5 21M16 3l3 18M12 5v3M12 11v3M12 17v3"/>',
  fleet: '<path d="M3 17h12v-5H9l-2-4H3z"/><circle cx="6" cy="18" r="2"/><circle cx="13" cy="18" r="2"/><path d="M15 12l5-6 1 1-4 7"/>',
  cost: '<path d="M12 3v18M16 7.5c0-1.9-1.8-3-4-3s-4 1.1-4 3 1.8 2.6 4 3 4 1.1 4 3-1.8 3-4 3-4-1.1-4-3"/>',
  events: '<path d="M5 5h14M5 10h14M5 15h10M5 20h7"/>',
  machines: '<path d="M3 16h10v-5H8l-2-3H3z"/><circle cx="6" cy="18" r="2"/><circle cx="11.5" cy="18" r="2"/><path d="M13 12l5-6 3 2M18 11v6M15 14h6"/>',
  crew: '<circle cx="9" cy="8" r="3.5"/><path d="M3 20c0-3.5 2.7-5.5 6-5.5s6 2 6 5.5"/><path d="M16 11h6M19 8v6"/>',
  supply: '<path d="M3 7h11v9H3z"/><path d="M14 10h4l3 3v3h-7z"/><circle cx="7" cy="18" r="2"/><circle cx="17" cy="18" r="2"/>',
  plan: '<path d="M4 6h16M4 12h16M4 18h16"/><circle cx="9" cy="6" r="2" fill="currentColor"/><circle cx="15" cy="12" r="2" fill="currentColor"/><circle cx="11" cy="18" r="2" fill="currentColor"/>',
  save: '<path d="M3 6.5l6-2.5 6 2.5 6-2.5v13.5l-6 2.5-6-2.5-6 2.5z"/><path d="M9 4v13.5M15 6.5V20"/>',
  language: '<circle cx="12" cy="12" r="9"/><ellipse cx="12" cy="12" rx="4" ry="9"/><path d="M3 12h18"/>',
  close: '<path d="M6 6l12 12M18 6L6 18"/>',
  up: '<path d="M6 15l6-6 6 6"/>', down: '<path d="M6 9l6 6 6-6"/>',
};
const svg = (k: string) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${ICON[k]}</svg>`;

type Page = 'progress' | 'logistics' | 'traffic' | 'fleet' | 'cost' | 'events' | 'machines' | 'crew' | 'supply' | 'plan' | 'save';
const PAGES: { id: Page; label: string; title: string; play?: boolean }[] = [
  { id: 'progress', label: '進度', title: '施工進度' }, { id: 'logistics', label: '物流', title: '材料與物流' },
  { id: 'traffic', label: '交通', title: '交通與等待' }, { id: 'fleet', label: '人機', title: '人與機具' },
  { id: 'cost', label: '成本', title: '成本紀錄' }, { id: 'events', label: '事件', title: '事件' },
  { id: 'machines', label: '機具', title: '機具調派', play: true },
  { id: 'crew', label: '人力', title: '人力招募', play: true },
  { id: 'supply', label: '採購', title: '材料採購', play: true },
  { id: 'plan', label: '規劃', title: '場地與政策', play: true },
  { id: 'save', label: '場景', title: '場景與存檔', play: true },
];
/** Construction phases for the progress bars (work package kinds → phase, colour). */
const PHASES: [string, (k: string) => boolean, string][] = [
  ['整地開挖', (k) => k === 'prep' || k === 'retainingPile' || k === 'excavate' || k === 'pitCompact' || k === 'pitCompactHand' || k === 'backfill' || k === 'lagging', '#c99467'],
  ['基礎', (k) => k === 'piling' || k === 'pileChip' || k.startsWith('raft') || k.startsWith('blinding') || k === 'gbeamRebar', '#8f8b85'],
  ['結構', (k) => k.startsWith('col') || k.startsWith('slab') || k.startsWith('beam') || k.startsWith('plug') || k === 'tieAnchor' || k === 'craneTie', '#f2b11d'],
  ['外牆', (k) => k === 'facade' || k === 'scaffold', '#38d6ff'],
  ['機電裝修', (k) => k === 'mep' || k === 'finish' || k === 'roof', '#57c27a'],
  ['收尾', (k) => k === 'scaffoldDown' || k === 'cleanup', '#b48cf0'],
];
const ORDER_STATE: Record<string, string> = { scheduled: '待出貨', enroute: '運送中', unloading: '卸貨中', done: '已到' };
/** Why an order that is due has not set off yet (Logistics.orderHold). */
const ORDER_HOLD: Record<string, string> = { yardFull: '· 材料場沒有空位，暫緩出車', bayFull: '· 卸貨區已滿，暫緩出車' };
const CARRY_LABEL: Record<string, string> = { scaffold: '外架', lagging: '擋土橫板' };
const kindLabel = (e: Entity) => (e.kind === 'worker' ? display(TRADE_LABEL[(e as Worker).trade]) : display(MACHINE_LABEL[e.kind as MachineKind] ?? e.kind));
const isRentable = (k: string) => (RENTABLE as readonly string[]).includes(k);

export interface AppCtl {
  speed: number; paused: boolean; setSpeed(s: number): void; togglePause(): void;
  /** The speed actually reached lately (src/core/framePacer.ts), on the scale of `speed`; NaN until measured. */
  reached: number;
  save(): void; load(): void; reset(scenario: string, craneType?: CraneType): void;
}

export class UI {
  /** Scopes every DOM listener of this UI; aborted when the world is reloaded (otherwise the old
   *  UI kept handling keys too — after loading a save, Space toggled pause twice). */
  private ac = new AbortController();
  dispose() { this.ac.abort(); this.remote?.dispose(); }
  private remote?: TvNavigation;
  private tv: boolean;
  root: HTMLElement;
  sel: Selection = null;
  /** Build tool in use: select (default), road planning or storage pads. */
  tool: 'select' | 'road' | 'pad' = 'select';
  padMat: Material = 'rebar';
  /** Open drawer page ('' closed) and the page reopened by the menu button / I. */
  page: Page | '' = '';
  private lastPage: Page = 'progress';
  /** Open top-bar popover. */
  pop: '' | 'camera' | 'floor' | 'display' | 'settings' | 'language' = '';
  /** Last selected passability grid mode (1 wheeled, 2 tracked, 3 pedestrian) restored on toggle-on. */
  private gridType: 1 | 2 | 3 = 1;
  collapsed = false;
  hidden = false;
  /** Show internal simulation lock details (acquire/release markers, held locks, micro-locks). */
  debug = false;
  evFilter = '';
  rosterTrade = '';
  fleetTab: 'machines' | 'workers' | 'util' = 'machines';
  trafficTab: 'locks' | 'waiting' = 'locks';
  costRange: 'all' | 'today' = 'all';
  private newCraneType: CraneType = 'tied';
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
  private compact = false;

  private isCompact() { return !this.tv && window.innerWidth <= 760; }
  private isNarrow() { return !this.tv && window.innerWidth <= 900; }
  private isCoarse() { return typeof window !== 'undefined' && !!window.matchMedia?.('(pointer: coarse)').matches; }

  constructor(root: HTMLElement, w: World, r: SceneRenderer, app: AppCtl, tv = false) {
    this.root = root; this.w = w; this.r = r; this.app = app;
    this.tv = tv;
    this.compact = this.isCompact();
    this.newCraneType = w.site.crane.type;
    root.classList.remove('hidden', 'exploring');
    this.autoplayCaptions();
    const touchUi = tv || this.isCoarse() || this.compact;
    root.innerHTML = `
      <header id="top">
        <div class="tl"><button class="ib" data-act="drawer" title="${tr('工地資訊與調派（I）')}">${svg('menu')}</button><button class="progchip" data-page="progress" id="progchip" title="${tr('施工進度')}"></button></div>
        <div class="tc"><span id="clock"></span><span id="speeds" class="speeds"></span></div>
        <div class="tr" id="viewbar"></div>
      </header>
      <aside id="drawer"><nav id="tabs"></nav><div id="page"></div></aside>
      <aside id="side"><div id="legend"></div><div id="card"></div></aside>
      <div id="pop"></div>
      <div id="toolbar"></div>
      <div id="ticker" data-page="events"></div>
      <div id="toast" role="status" aria-live="polite"></div>
      <div id="label"></div>
      <div id="hovertip"></div>
      <div id="unhide" data-act="unhide">${touchUi ? tr('顯示操作列') : tr('按 H 顯示介面')}</div>
      ${tv ? '<div id="tv-aim" aria-hidden="true"><i></i></div>' : ''}`;
    this.label = root.querySelector('#label')!;
    this.tip = root.querySelector('#hovertip')!;
    const sig = { signal: this.ac.signal };
    root.addEventListener('click', (e) => {
      const pop = this.pop, page = this.page, sel = this.sel, tool = this.tool;
      this.onClick(e);
      if (!this.remote || this.ac.signal.aborted) return;
      if (this.tool !== tool && this.tool !== 'select') this.explore();
      else if (document.activeElement === this.r.renderer.domElement) return;
      else if (this.pop !== pop) {
        if (this.pop) this.remote.focusFirst('pop'); else this.focusPopAnchor(pop);
      } else if (this.page !== page) {
        if (this.page) this.remote.focusFirst('page'); else this.remote.focusMenu();
      } else if (this.sel !== sel && this.sel) this.remote.focusFirst('card');
    }, sig);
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
    window.addEventListener('pointercancel', () => { this.busy = ''; this.painting = false; }, sig);
    window.addEventListener('resize', () => {
      const next = this.isCompact();
      if (next !== this.compact || this.pop) {
        this.compact = next;
        const uh = this.root.querySelector('#unhide');
        if (uh) uh.textContent = this.tv || this.isCoarse() || this.compact ? tr('顯示操作列') : tr('按 H 顯示介面');
        this.refresh();
      }
    }, sig);
    // a click anywhere outside an open popover (and its button) closes it
    window.addEventListener('pointerdown', (e) => {
      const t = e.target as HTMLElement;
      if (this.pop && !t.closest('#pop') && !t.closest('[data-act="pop"]')) { this.pop = ''; this.refresh(); }
    }, { signal: this.ac.signal, capture: true });
    window.addEventListener('keydown', (e) => this.onKey(e), sig);
    const canvas = r.renderer.domElement;
    if (tv) {
      this.remote = new TvNavigation(root, canvas, {
        back: () => this.tvBack(),
        select: () => {
          if (this.hidden) { this.setHidden(false); return; }
          const rect = canvas.getBoundingClientRect();
          const x = rect.left + rect.width / 2, y = rect.top + rect.height / 2;
          if (this.tool === 'road') this.paintRoad(x, y); else this.canvasClick(x, y);
          if (this.sel && this.tool === 'select') this.remote?.focusFirst('card');
        },
        media: () => { this.app.togglePause(); this.refresh(); },
      });
      this.remote.focusMenu();
    }
    r.rig.onClick = (x, y) => this.canvasClick(x, y);
    const touchIds = new Set<number>();
    let paintPtr = -1;
    canvas.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'touch') {
        touchIds.add(e.pointerId);
        // Never leave a sticky hover tooltip on touch devices
        this.hoverAt = null; this.tip.style.display = 'none';
        if (touchIds.size >= 2) { this.painting = false; paintPtr = -1; return; }
      }
      if (this.tool === 'road' && e.button === 0) {
        this.painting = true; paintPtr = e.pointerId; this.paintRoad(e.clientX, e.clientY);
      }
    }, sig);
    canvas.addEventListener('pointermove', (e) => {
      if (this.painting && this.tool === 'road' && e.pointerId === paintPtr && (e.pointerType === 'touch' || (e.buttons & 1))) {
        this.paintRoad(e.clientX, e.clientY);
      }
    }, sig);
    const endTouch = (e: PointerEvent) => {
      touchIds.delete(e.pointerId);
      if (e.pointerId === paintPtr) { this.painting = false; paintPtr = -1; }
    };
    canvas.addEventListener('pointerup', endTouch, sig);
    canvas.addEventListener('pointercancel', endTouch, sig);
    // hover feedback (ring under a worker, pointer cursor, tooltip): mouse / pen only, one pick per animation frame
    canvas.addEventListener('pointermove', (e) => {
      if (e.pointerType === 'touch') return;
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
    // with the zones layer on, the zone under the pointer shows its ways in and out
    const o = this.r.overlay, g = !e && at && o.zones ? this.r.groundPoint(at[0], at[1]) : null;
    const zn = g ? zoneById.get(zoneAt(g.x, g.z) ?? '') : undefined;
    o.hoverZone = zn?.id ?? '';
    this.r.renderer.domElement.style.cursor = e || zn ? 'pointer' : '';
    if (zn && at) {
      const held = this.w.locks.m['z:' + zn.id]?.holders.length ?? 0;
      this.tip.innerHTML = `<b>${esc(display(zn.label))}</b> ${held}/${zn.cap}`;
      this.tip.style.display = 'block';
      this.tip.style.left = `${at[0] + 16}px`; this.tip.style.top = `${at[1] + 14}px`;
      return;
    }
    if (!e || !at) { this.tip.style.display = 'none'; return; }
    const y = why(this.w, e);
    let h = `<b>${esc(display(e.name))}</b><br>${esc(doing(this.w, e))}`;
    if (y) {
      h += `<br><span class="bad">${esc(y.label)}</span>${y.mins >= 0 ? ` · ${dur(y.mins)}` : ''}`;
      if (y.blocker) h += ` ${tr('· {0} 擋住', esc(display(y.blocker.name)))}`;
      else if (y.queue?.holders.length) h += ` ${tr('· {0} 使用中', esc(y.queue.holders.map((x) => display(x.name)).join('、')))}`;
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
  private select(s: Selection) {
    this.sel = s; this.r.select(s); this.collapsed = false;
    if (s && this.isNarrow()) { this.page = ''; this.pop = ''; }
    this.refresh();
  }
  private openPage(p: Page | '') {
    this.page = p;
    if (p) { this.lastPage = p; if (this.isNarrow()) this.pop = ''; }
    this.refresh();
  }
  private popAnchor(pop: UI['pop']) {
    return this.root.querySelector<HTMLElement>(`#top [data-act="pop"][data-v="${pop}"]`)
      ?? this.root.querySelector<HTMLElement>(`#top [data-act="pop"][data-v="${pop === 'language' ? 'settings' : 'display'}"]`);
  }
  private focusPopAnchor(pop: UI['pop']) {
    this.remote?.focus(this.popAnchor(pop));
  }
  private explore() {
    this.page = ''; this.pop = ''; this.select(null);
    this.r.rig.follow = null; this.r.autoplay.stop();
    this.remote?.focusScene();
    this.toast(this.tool === 'select' ? tr('方向鍵移動 · 確認選取準星處 · 返回操作列') : tr('方向鍵移動 · 確認在準星處施作 · 返回結束'));
  }
  private tvBack(): boolean {
    if (this.hidden) { this.setHidden(false); return true; }
    if (this.pop) { const pop = this.pop; this.pop = ''; this.refresh(); this.focusPopAnchor(pop); return true; }
    if (this.tool !== 'select') { this.setTool('select'); this.remote?.focusMenu(); return true; }
    if (this.sel) { this.select(null); this.remote?.focusMenu(); return true; }
    if (this.page) { this.openPage(''); this.remote?.focusMenu(); return true; }
    if (document.activeElement === this.r.renderer.domElement) { this.remote?.focusMenu(); return true; }
    return false; // At the root let the browser handle Back and exit normally.
  }
  /** Hide every piece of UI (H): only the site is left, for watching and recording. */
  setHidden(on: boolean) {
    this.hidden = on; this.root.classList.toggle('hidden', on); this.tip.style.display = 'none';
    if (on) this.remote?.focusScene(); else this.remote?.focusMenu();
  }
  /** Kept for `?observer=1`: the default screen is already the watching one, so this just hides the UI. */
  setObserver(on: boolean) { this.setHidden(on); }
  private follow(id: number) { this.r.autoplay.stop(); this.r.rig.followHeight = 0.6; this.r.rig.follow = () => this.r.entityPos(id); this.toast(tr('鏡頭跟隨中（拖曳畫面取消）')); }
  private followHook() {
    const tc = this.w.list.find((e) => e.kind === 'towerCrane');
    if (tc) { this.r.autoplay.stop(); this.r.rig.followHeight = 0.6; this.r.rig.follow = () => this.r.hookPos(tc.id); this.r.rig.focus(tc.x, tc.z, 26); this.toast(tr('跟隨塔吊吊掛作業')); }
  }
  /** Autoplay's captions: what is shown and what it is doing, in the toast. */
  private autoplayCaptions() {
    const ap = this.r.autoplay;
    ap.onShot = (s) => {
      if (s === 'wide') return this.toast(tr('自動播放 · 全景'));
      if (s === 'idle') return this.toast(tr('自動播放：目前沒有進行中的施工，停在全景'));
      const e = this.w.ent(s.id);
      if (e) this.toast(tr('自動播放 · {0}：{1}', display(e.name), doing(this.w, e)));
    };
    ap.onStop = (byUser) => { if (byUser) this.toast(tr('自動播放已停止（移動了鏡頭）')); this.refresh(); };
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
    this.r.rig.lockSinglePan = t === 'road';
    this.r.renderer.domElement.className = 'tool-' + t;
    if (t !== 'select') {
      if (this.isNarrow()) { this.page = ''; this.pop = ''; }
      this.toast(t === 'road' ? tr('規劃道路：在場上點擊或拖曳（Esc 結束）') : tr('放{0}堆置區：點擊平坦空地（Esc 結束）', display(MATERIAL_LABEL[this.padMat])));
    }
    this.refresh();
  }
  private cutStep(d: number) {
    const r = this.r, top = 12;
    const minCut = this.w.buildings.some((b) => b.base < 0) ? -1 : 0;
    const cur = r.cutLevel >= 99 ? top + 1 : r.cutLevel;
    const nx = Math.max(minCut, Math.min(top + 1, cur + d));
    r.cutLevel = nx > top ? 99 : nx;
    this.refresh();
  }
  private toggleGrid() {
    const o = this.r.overlay;
    o.grid = o.grid ? 0 : this.gridType;
    this.toast(o.grid ? tr('可通行網格：{0}（G 切換）', display(GRID_MODES[o.grid].label)) : tr('關閉可通行網格'));
  }

  // ------------------------------------------------------------------ input
  private onKey(e: KeyboardEvent) {
    if (e.defaultPrevented) return;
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
    else if (k === 'g') this.toggleGrid();
    else if (k === 'z') { o.zones = !o.zones; this.toast(o.zones ? tr('顯示區域（Z）') : tr('隱藏區域')); }
    else if (k === 'p') { o.path = !o.path; this.toast(o.path ? tr('顯示選取對象的路徑（P）') : tr('隱藏路徑')); }
    else if (k === 'm') { this.r.markers.on = !this.r.markers.on; this.toast(this.r.markers.on ? tr('顯示等待標示（M）') : tr('隱藏等待標示')); }
    else if (k === 't') { const on = this.r.rig.toggleTopView(); this.toast(on ? tr('俯視視角（T）') : tr('恢復立體視角')); }
    else if (k === 'r' && !e.ctrlKey && !e.metaKey) { this.r.rig.resetAngle(); this.toast(tr('視角回到東南方（R）')); }
    else return;
    this.refresh();
  }

  private canvasClick(x: number, y: number) {
    if (this.pop) { this.pop = ''; this.refresh(); }
    if (this.tool === 'pad') {
      const p = this.r.groundPoint(x, y);
      if (p) this.toast(this.w.addPad(this.padMat, Math.round(p.x * 2) / 2, Math.round(p.z * 2) / 2) ? tr('已放{0}堆置區（$2.5k）', display(MATERIAL_LABEL[this.padMat])) : tr('此處無法放置（需平坦空地、不壓道路）'));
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
    if (this.w.earth.planRoad(this.w, i, j)) this.toast(tr('已規劃道路格（$1.4k，推土機整平 → 壓路機壓實後開放）'));
  }

  private onClick(ev: Event) {
    const t = (ev.target as HTMLElement).closest('[data-act],[data-speed],[data-page]') as HTMLElement | null;
    if (!t) return;
    const w = this.w, r = this.r, o = r.overlay;
    if (t.dataset.speed) { const s = Number(t.dataset.speed); if (s === 0) this.app.togglePause(); else this.app.setSpeed(s); this.refresh(); return; }
    if (t.dataset.page && !t.dataset.act) { const p = t.dataset.page as Page; this.openPage(this.page === p && t.closest('#tabs') ? '' : p); return; }
    const a = t.dataset.act!, v = t.dataset.v ?? '';
    switch (a) {
      case 'explore': this.explore(); return;
      case 'speedcycle': { const sp = [1, 4, 16, 32, 64]; this.app.setSpeed(sp[(sp.indexOf(this.app.speed) + 1) % sp.length]); break; }
      case 'zoom': r.rig.zoomBy(Number(v)); break;
      case 'turn': r.rig.turnTo(r.rig.heading + Number(v), r.rig.pitch); break;
      case 'drawer': this.openPage(this.page ? '' : this.lastPage); return;
      case 'closePage': this.openPage(''); return;
      case 'pop': this.pop = this.pop === v ? '' : (v as UI['pop']); break;
      case 'cut': r.cutLevel = Number(v) === r.cutLevel && t.closest('#card') ? 99 : Number(v); if (t.closest('#pop')) this.pop = ''; break;
      case 'vgrid': o.grid = o.grid ? 0 : this.gridType; break;
      case 'vzones': o.zones = !o.zones; if (!o.zones) o.hoverZone = ''; break;
      case 'allroutes': o.allRoutes = !o.allRoutes; break;
      case 'vpath': o.path = !o.path; break;
      case 'vmarks': r.markers.on = !r.markers.on; break;
      case 'topview': r.rig.toggleTopView(); break;
      case 'lang': {
        const next = preferredLanguage(v);
        if (next !== getLanguage()) {
          saveLanguage(next);
          document.title = tr('看工地');
          this.root.querySelector('[data-act="drawer"]')!.setAttribute('title', tr('工地資訊與調派（I）'));
          this.root.querySelector('#progchip')!.setAttribute('title', tr('施工進度'));
          this.root.querySelector('#unhide')!.textContent = this.tv || this.isCoarse() || this.isCompact() ? tr('顯示操作列') : tr('按 H 顯示介面');
          this.root.querySelector('#toast')!.classList.remove('on');
        }
        this.pop = '';
        break;
      }
      // camera
      case 'followsel': if (this.sel?.type === 'entity') this.follow(this.sel.id); else this.toast(tr('先點選一台機具或一位工人')); this.pop = ''; break;
      case 'hookcam': this.followHook(); this.pop = ''; break;
      case 'autoplay': if (r.autoplay.on) { r.autoplay.stop(); this.toast(tr('自動播放已停止')); } else r.autoplay.start(); break;
      case 'timelapse': {
        const on = this.app.speed < 64; this.app.setSpeed(on ? 64 : 1);
        if (on) { r.autoplay.stop(); r.rig.follow = null; r.rig.focus(2, 2, 62); }
        this.toast(on ? tr('縮時攝影：64× 看全景') : tr('恢復 1×')); this.pop = ''; break;
      }
      case 'home': r.autoplay.stop(); r.rig.focus(2, 2, 62); r.rig.follow = null; this.pop = ''; break;
      case 'view': r.rig.setView(v as ViewId); break;
      case 'resetview': r.rig.resetAngle(); break;
      case 'city': r.env.setCityShown(!r.env.cityShown); break;
      case 'tilt': r.tiltOn = !r.tiltOn; break;
      case 'debug': this.debug = !this.debug; o.showLocks = this.debug; break;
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
      case 'offhire': if (this.sel?.type === 'entity') { const e2 = w.ent(this.sel.id); this.toast(e2 && w.offHire(e2.id) ? tr('{0} 收機後駛離工地', display(e2.name)) : tr('無法退租')); } break;
      case 'dismiss': if (this.sel?.type === 'entity') { const e2 = w.ent(this.sel.id); this.toast(e2 && w.dismissWorkerId(e2.id) ? tr('{0} 放下工作後離場', display(e2.name)) : tr('無法解僱')); } break;
      // sandbox
      case 'mach+': { const e2 = w.deployMachine(v); this.toast(e2 ? tr('{0} 從路口開進來（進場 {1}＋預付 {2}）', display(e2.name), money(MACHINE_DEPLOY_FEE[v as MachineKind] ?? 0), money(((MACHINE_RENT[v as MachineKind] ?? 0) * MIN_RENT_MIN) / 60)) : tr('無法調派')); break; }
      case 'mach-': { const e2 = w.offHireKind(v); this.toast(e2 ? tr('{0} 收機後駛離工地', display(e2.name)) : tr('沒有可退租的')); break; }
      case 'crew+': { const k2 = w.hireWorker(v as Trade); this.toast(k2 ? tr('招募 {0}：{1}（下一班次進場，{2}）', display(TRADE_LABEL[v as Trade]), display(k2.name), money(RECRUIT_FEE)) : tr('無法招募')); break; }
      case 'crew-': this.toast(w.dismissWorker(v as Trade) ? tr('解僱 {0} 1 名（放下工作後離場）', display(TRADE_LABEL[v as Trade])) : tr('沒有可解僱的')); break;
      case 'order': this.toast(w.logistics.order(w, v as Material, DELIVERY_SIZE[v as Material], false) ? tr('已訂購 {0} 一車（{1}）', display(MATERIAL_LABEL[v as Material]), money(MATERIAL_COST[v as Material] * DELIVERY_SIZE[v as Material])) : tr('無法訂購')); break;
      case 'toggle': { const s = w.settings as unknown as Record<string, boolean>; s[v] = !s[v]; break; }
      case 'prio': { const [bid, p] = v.split(':'); w.bmap[bid].priority = Number(p); break; }
      case 'tool': this.setTool(this.tool === v ? 'select' : (v as UI['tool'])); return;
      case 'padmat': this.padMat = v as Material; break;
      case 'save': this.app.save(); break;
      case 'load': this.app.load(); break;
      case 'craneType': this.newCraneType = v as CraneType; break;
      case 'newSite': {
        const rep = checkCraneReach(defaultSite(BUILDINGS, { type: this.newCraneType }).crane, BUILDINGS);
        if (!rep.playable) { this.toast(tr('所選塔吊位置無法覆蓋必要吊點')); return; }
        const ctLabel = display(CRANE_TYPE_LABEL[this.newCraneType]);
        if (confirm(tr('以「{0}」（{1}塔吊）開始新工地？目前進度將遺失（未存檔部分）。', display(scenarioById(v).name), ctLabel))) this.app.reset(v, this.newCraneType);
        return;
      }
      case 'evf': this.evFilter = v; break;
      case 'costr': this.costRange = v as UI['costRange']; break;
      case 'rosterTrade': this.rosterTrade = v; break;
      case 'fleetTab': this.fleetTab = v as UI['fleetTab']; (this.root.querySelector('#page') as HTMLElement | null)?.scrollTo(0, 0); break;
      case 'trafficTab': this.trafficTab = v as UI['trafficTab']; (this.root.querySelector('#page') as HTMLElement | null)?.scrollTo(0, 0); break;
      default: return;
    }
    this.refresh();
  }
  private onChange(e: Event) {
    const t = e.target as HTMLInputElement | HTMLSelectElement;
    if (t.dataset.assign && this.sel?.type === 'entity') { const ent = this.w.ent(this.sel.id); if (ent) { ent.assignZone = t.value; this.toast(t.value ? tr('指定到 {0} 棟作業', t.value) : tr('自動調度')); } }
    if (t.dataset.gridMode) {
      const m = Number(t.value);
      if (m === 1 || m === 2 || m === 3) { this.gridType = m; this.r.overlay.grid = m; this.refresh(); }
    }
    this.onInput(e);
  }
  private onInput(e: Event) {
    const t = e.target as HTMLInputElement;
    if (t.dataset.mix !== undefined) this.w.settings.concreteInterval = Number(t.value);
    if (t.dataset.reorder) this.w.settings.reorder[t.dataset.reorder as Material] = Number(t.value) / 100;
    const out = t.parentElement?.querySelector('output');
    if (out) out.textContent = t.dataset.mix !== undefined ? tr('{0} 分', t.value) : `${t.value}%`;
  }
  private locateEvent(i: number) {
    const ev = this.w.events[i]; if (!ev) return;
    if (ev.e && this.w.ent(ev.e) && !this.w.ent(ev.e)!.removed) this.locate(ev.e);
    else if (ev.b) this.locateBuilding(ev.b);
    else if (ev.x !== undefined && ev.z !== undefined) { this.r.autoplay.stop(); this.r.rig.focus(ev.x, ev.z, 20); }
  }

  // ------------------------------------------------------------------ periodic render
  update() {
    const focus = this.remote?.mark() ?? null;
    this.history.sample(this.w);
    this.renderTop(); this.renderView(); this.renderPop();
    if (this.busy !== 'side') this.renderSide();
    if (this.busy !== 'drawer') this.renderDrawer();
    this.renderTicker(); this.renderLabel();
    const tb = this.tool === 'select' ? '' : this.toolbarHtml();
    this.put('toolbar', tb); (this.root.querySelector('#toolbar') as HTMLElement).style.display = tb ? 'flex' : 'none';
    if (this.hoverAt) this.refreshHover();
    this.remote?.restore(focus);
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
    this.put('progchip', `<span class="k">${tr('進度')}</span><b class="mono">${pct(prog)}</b><i class="pbar"><b style="width:${(prog * 100).toFixed(1)}%"></b></i>`);
    const wx = { clear: tr('☀ 晴'), cloudy: tr('☁ 多雲'), rain: tr('🌧 雨'), windy: tr('🌬 強風') }[W.kind];
    const st = w.isWorkTime() ? (w.isLunch() ? tr('午休') : tr('施工中')) : tr('收工');
    this.put('clock', `<b class="mono hm">${hm(w.clock.minOfDay)}</b><span class="d">${tr('第 {0} 天 · {1}', w.clock.day, st)}</span><span class="wx">${tr('{0} {1}°C · 風 {2} m/s', wx, W.temp.toFixed(0), W.wind.toFixed(1))}</span>${W.wind >= 13 ? `<span class="badge bad">${tr('塔吊停機')}</span>` : ''}${W.rain > 0.5 ? `<span class="badge warn">${tr('暫停澆置')}</span>` : ''}`);
    const sp = [1, 4, 16, 32, 64];
    // (the speed actually reached, where the simulation falls behind the one chosen: docs/PERFORMANCE.md L1)
    const r = this.app.reached, lag = !this.app.paused && r < this.app.speed * 0.9
      ? `<span class="badge warn lag" title="${tr('模擬跟不上所選的速度：這是實際達到的速度')}">${tr('實際 {0}×', r >= 10 ? Math.round(r) : r.toFixed(1))}</span>` : '';
    if (this.tv) this.put('speeds', `<button data-speed="0" class="${this.app.paused ? 'on' : ''}" aria-label="${this.app.paused ? tr('繼續施工') : tr('暫停施工')}">${this.app.paused ? tr('繼續') : tr('暫停')}</button><button data-act="speedcycle" title="${tr('切換速度')}">${this.app.speed}×</button>${lag}`);
    else if (this.isCompact()) this.put('speeds', `<button data-speed="0" class="${this.app.paused ? 'on' : ''}" title="${tr('暫停／繼續（空白鍵）')}">${this.app.paused ? '▶' : '❚❚'}</button><button data-act="speedcycle" class="${!this.app.paused ? 'on' : ''}" title="${tr('切換速度')}">${this.app.speed}×</button>${lag}`);
    else this.put('speeds', `<button data-speed="0" class="${this.app.paused ? 'on' : ''}" title="${tr('暫停／繼續（空白鍵）')}">${this.app.paused ? '▶' : '❚❚'}</button>${sp.map((s) => `<button data-speed="${s}" class="${!this.app.paused && this.app.speed === s ? 'on' : ''}" title="${tr('速度（[ ]）')}">${s}×</button>`).join('')}${lag}`);
    const pg = this.root.querySelector('[data-act="drawer"]') as HTMLElement;
    pg.classList.toggle('on', !!this.page);
  }

  private renderView() {
    const r = this.r, o = r.overlay;
    const cut = r.cutLevel >= 99 ? tr('全部') : r.cutLevel < 0 ? `B${-r.cutLevel}` : `${r.cutLevel + 1}F`;
    const b = (act: string, icon: string, text: string, on: boolean, title: string, key = '', extra = '') =>
      `<button class="vb ${on ? 'on' : ''}" data-act="${act}" ${extra} title="${title}">${svg(icon)}<span>${text}</span>${key ? `<kbd>${key}</kbd>` : ''}</button>`;
    const layerCount = (o.grid ? 1 : 0) + (o.zones ? 1 : 0) + (o.path ? 1 : 0) + (r.markers.on ? 1 : 0);
    const camOn = this.pop === 'camera' || r.rig.topView;
    const setOn = this.pop === 'settings' || this.pop === 'language';
    if (this.tv) {
      this.put('viewbar', b('explore', 'zones', tr('探索'), false, tr('移動鏡頭與選取工地中的對象'))
        + b('pop', 'camera', tr('鏡頭'), camOn, tr('鏡頭選項'), '', 'data-v="camera"')
        + b('pop', 'layers', tr('圖層'), this.pop === 'display', tr('樓層與圖層'), '', 'data-v="display"')
        + b('pop', 'settings', tr('設定'), setOn, tr('設定'), '', 'data-v="settings"'));
      return;
    }
    if (this.isCompact()) {
      const dispOn = r.cutLevel < 99 || layerCount > 0 || this.pop === 'display' || this.pop === 'floor';
      this.put('viewbar', b('pop', 'camera', tr('鏡頭'), camOn, tr('鏡頭選項'), '', 'data-v="camera"')
        + b('pop', 'layers', tr('圖層'), dispOn, tr('樓層與圖層'), '', 'data-v="display"')
        + `<button class="ib ${setOn ? 'on' : ''}" data-act="pop" data-v="settings" title="${tr('設定')}">${svg('settings')}</button>`);
      return;
    }
    const layerOn = layerCount > 0 || this.pop === 'display';
    const layerBtn = `<button class="vb ${layerOn ? 'on' : ''}" data-act="pop" data-v="display" title="${tr('圖層：等待標示、路徑、區域、可通行網格、周邊建物')}">${svg('layers')}<span>${tr('圖層')}</span>${layerCount ? `<b class="vc">${layerCount}</b>` : ''}</button>`;
    this.put('viewbar', [
      b('pop', 'camera', tr('鏡頭'), camOn, tr('鏡頭：跟隨、自動播放、縮時、俯視、四個角落的視角'), '', 'data-v="camera"'),
      '<span class="vsep"></span>',
      b('pop', 'floors', tr('樓層 {0}', cut), r.cutLevel < 99 || this.pop === 'floor', tr('樓層剖視：隱藏上方樓層（, . 或滾輪）'), ', .', 'data-v="floor" data-wheel="floor"'),
      layerBtn,
      '<span class="vsep"></span>',
      `<button class="ib ${setOn ? 'on' : ''}" data-act="pop" data-v="settings" title="${tr('設定：畫質、移軸景深、語言、隱藏介面')}">${svg('settings')}</button>`,
    ].join(''));
  }

  private renderPop() {
    const el = this.root.querySelector('#pop') as HTMLElement;
    if (!this.pop) { el.style.display = 'none'; this.cache.pop = ''; return; }
    const r = this.r, o = r.overlay;
    let h = '';
    if (this.pop === 'camera') {
      const view = r.rig.view;
      h = `<div class="pi ${this.sel?.type === 'entity' ? '' : 'dis'}" data-act="followsel">${tr('跟隨選取對象')}<kbd>F</kbd></div>
        <div class="pi" data-act="hookcam">${tr('跟隨塔吊吊掛')}</div>
        <div class="pi" data-act="autoplay">${tr('自動播放')}<small>${tr('全景與正在施工的地方、機具輪流播放')}</small><span class="switch ${r.autoplay.on ? 'on' : ''}"></span></div>
        <div class="pi" data-act="timelapse">${this.app.speed >= 64 ? tr('停止縮時攝影') : tr('縮時攝影（64× 全景）')}</div>
        <div class="pi" data-act="home">${tr('回到全景')}</div>
        <div class="psep"></div>
        <div class="pi" data-act="topview" title="${tr('俯視：垂直俯瞰工地平面圖（T）')}">${tr('俯視')}<span class="pir"><kbd>T</kbd><span class="switch ${r.rig.topView ? 'on' : ''}"></span></span></div>
        <div class="pi row"><span>${tr('從哪個角落看')}</span><span class="seg compass">${(['nw', 'ne', 'sw', 'se'] as const).map((id) => `<button data-act="view" data-v="${id}" class="${view === id ? 'on' : ''}" title="${tr('從{0}角看工地', display(VIEWS.find((x) => x.id === id)!.label))}">${display(VIEWS.find((x) => x.id === id)!.label)}</button>`).join('')}</span></div>
        <div class="pi ${view === 'se' ? 'dis' : ''}" data-act="resetview">${tr('重設角度')}<small>${tr('東南、俯角 35°')}</small><kbd>R</kbd></div>`;
      if (this.tv || this.isCoarse() || this.isCompact()) h = `<div class="pi row"><span>${tr('縮放')}</span><span class="seg"><button data-act="zoom" data-v="0.8">${tr('拉近')}</button><button data-act="zoom" data-v="1.25">${tr('拉遠')}</button></span></div><div class="pi row"><span>${tr('旋轉')}</span><span class="seg"><button data-act="turn" data-v="0.3926990817">${tr('向左')}</button><button data-act="turn" data-v="-0.3926990817">${tr('向右')}</button></span></div>` + h;
    } else if (this.pop === 'display') {
      const cut = r.cutLevel >= 99 ? tr('全部') : r.cutLevel < 0 ? `B${-r.cutLevel}` : `${r.cutLevel + 1}F`;
      const sw = (act: string, icon: string, label: string, on: boolean, key = '', title = '') =>
        `<div class="pi" data-act="${act}"${title ? ` title="${title}"` : ''}><span class="pil">${svg(icon)}<span>${label}</span></span><span class="pir">${key ? `<kbd>${key}</kbd>` : ''}<span class="switch ${on ? 'on' : ''}"></span></span></div>`;
      h = (this.tv || this.isCompact()
        ? `<div class="pi" data-act="pop" data-v="floor"><span class="pil">${svg('floors')}<span>${tr('樓層剖視')}</span></span><small>${esc(cut)}</small></div><div class="psep"></div>`
        : '')
        + sw('vmarks', 'marks', tr('等待標示'), r.markers.on, 'M', tr('標示：在等待中的機具與工人頭上標出等待原因（M）'))
        + sw('vpath', 'path', tr('路徑'), o.path, 'P', tr('路徑：顯示選取的車輛或工人接下來的移動路線（P）'))
        + sw('vzones', 'zones', tr('區域'), o.zones, 'Z', tr('區域：進出路徑、等候位、佔用；開啟後可點選區域（Z）'))
        + sw('vgrid', 'grid', tr('可通行網格'), !!o.grid, 'G', tr('可通行網格：1 m 導航格依可否通行與原因上色（G）'))
        + '<div class="psep"></div>'
        + sw('city', 'city', tr('周邊建物'), r.env.cityShown);
    } else if (this.pop === 'settings') {
      h = `<div class="pi row"><span>${tr('畫質')}</span><span class="seg">${(['high', 'medium', 'low'] as const).map((q) => `<button data-act="quality" data-v="${q}" class="${r.quality === q ? 'on' : ''}">${{ high: tr('高'), medium: tr('中'), low: tr('低') }[q]}</button>`).join('')}</span></div>`
        + `<div class="pi" data-act="tilt">${tr('微縮景深（移軸）')}<span class="switch ${r.tiltOn ? 'on' : ''}"></span></div>`
        + '<div class="psep"></div>'
        + `<div class="pi" data-act="debug" title="${tr('顯示內部鎖、取／還預約點與完整通道狀態')}">${tr('除錯資訊')}<span class="switch ${this.debug ? 'on' : ''}"></span></div>`
        + `<div class="pi" data-act="pop" data-v="language" title="${tr('介面語言')} · ${esc(LANGUAGES[getLanguage()])}"><span class="pil">${svg('language')}<span>${tr('語言')}</span></span><small>${esc(LANGUAGES[getLanguage()])}</small></div>`
        + `<div class="pi" data-act="hideall">${tr('隱藏全部介面')}<kbd>H</kbd></div>`;
    } else if (this.pop === 'language') {
      const cur = getLanguage();
      h = Object.entries(LANGUAGES)
        .map(([code, label]) => `<div class="pi ${cur === code ? 'cur' : ''}" data-act="lang" data-v="${code}" lang="${code}">${esc(label)}</div>`)
        .join('');
    } else if (this.pop === 'floor') {
      const cur = r.cutLevel >= 99 ? 99 : r.cutLevel;
      const minCut = this.w.buildings.some((b) => b.base < 0) ? -1 : 0;
      const levels = Array.from({ length: 13 - minCut }, (_, i) => 12 - i);
      h = `<div class="pi ${cur === 99 ? 'cur' : ''}" data-act="cut" data-v="99">${tr('全部樓層')}</div>` +
        levels.map((k) => `<div class="pi ${cur === k ? 'cur' : ''}" data-act="cut" data-v="${k}">${k < 0 ? tr('顯示到 B{0}', -k) : tr('顯示到 {0}F', k + 1)}</div>`).join('') +
        `<div class="ptip">${tr('滾輪停在「樓層」上或按 , . 逐層調整；建物卡片也可直接點樓層')}</div>`;
    }
    this.put('pop', h);
    const anchor = this.popAnchor(this.pop);
    if (anchor) {
      const a = anchor.getBoundingClientRect();
      el.style.display = 'block';
      el.style.top = `${a.bottom + 6}px`;
      el.style.maxHeight = `${Math.max(160, window.innerHeight - a.bottom - 16)}px`;
      el.style.left = `${Math.max(8, Math.min(window.innerWidth - el.offsetWidth - 8, a.left))}px`;
      if (this.tv) {
        el.style.maxHeight = `${window.innerHeight * 0.95 - a.bottom - 12}px`;
        el.style.left = `${Math.max(window.innerWidth * 0.05, Math.min(window.innerWidth * 0.95 - el.offsetWidth, a.left))}px`;
      }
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
      const kinds = o.present.size ? legendFor(o.grid).filter((k) => o.present.has(k)) : legendFor(o.grid);
      const desc = ['', tr('砂石車、預拌車、泵浦車等：道路格加離路 1 m 格'), tr('挖土機、推土機：可下坑、上緩坡'), tr('工人步行')];
      const opts = ([1, 2, 3] as const).map((i) => `<option value="${i}" ${o.grid === i ? 'selected' : ''}>${esc(display(GRID_MODES[i].label))}</option>`).join('');
      parts.push(`<div class="lg"><div class="lg-head"><h5>${tr('可通行網格')}</h5><select data-grid-mode="1" aria-label="${tr('可通行網格')}">${opts}</select></div><div class="tip">${desc[o.grid]}</div><div class="lis">${kinds.map((k) => li(sw(CELL[k].rgba), display(CELL[k].label))).join('')}</div></div>`);
    }
    if (o.zones) parts.push(`<div class="lg"><h5>${tr('區域')}</h5><div class="lis">${li(ln(0x34d399), tr('進場路徑'))}${li(ln(0xf472b6), tr('出場路徑'))}${li(dot('#facc15'), tr('等候位'))}${li(dot('#fff'), tr('交還通道處'))}${li(sw([248, 113, 113, 140]), tr('已佔用'))}</div>${o.allRoutes ? '' : `<div class="tip">${tr('指向或點選區域顯示它的進出路徑')}</div>`}${o.zoneTagsShown ? '' : `<div class="tip">${tr('拉近顯示區域名稱；點區域看佔用與排隊')}</div>`}<div class="opt" data-act="allroutes" role="switch" aria-checked="${o.allRoutes}">${tr('顯示全部路徑')}<span class="switch ${o.allRoutes ? 'on' : ''}"></span></div></div>`);
    if (o.path) {
      const e = this.sel?.type === 'entity' ? this.w.ent(this.sel.id) : undefined;
      const pv = e ? pathOf(this.w, e) : null;
      let body = `<div class="tip">${tr('點選一台車輛或一位工人')}</div>`;
      if (e && pv && pv.legs.length) {
        const visMarks = this.debug ? pv.marks : pv.marks.filter((m) => m.kind !== 'acq' && m.kind !== 'rel');
        const legs = [...new Set(pv.legs.map((l) => l.kind))] as LegKind[], marks = [...new Set(visMarks.map((m) => m.kind))] as PathMarkKind[];
        const ML: Record<PathMarkKind, string> = { acq: tr('取得鎖'), rel: tr('交還鎖'), gate: tr('門禁停等'), level: tr('換樓層'), end: tr('目的地') };
        body = `<div class="lis">${legs.map((k) => li(ln(LEG[k].color), display(LEG[k].label))).join('')}${marks.map((k) => li(dot('#' + MARK_COLOR[k].toString(16).padStart(6, '0')), ML[k])).join('')}</div>`;
      } else if (e) body = `<div class="tip">${tr('{0} 目前沒有要走的路徑', esc(display(e.name)))}</div>`;
      parts.push(`<div class="lg"><h5>${tr('路徑')}</h5>${body}</div>`);
    }
    if (r.markers.on) parts.push(`<div class="lg"><h5>${tr('等待標示')}</h5><div class="lis">${Object.values(MARK_KIND).map((m) => li(`<i class="gl" style="background:${m.color}">${tr(m.glyph)}</i>`, display(m.label.split('：')[0]))).join('')}</div></div>`);
    return parts.join('');
  }

  private cardHtml(): string {
    const w = this.w, s = this.sel!;
    let head = '', sub = '', body = '';
    if (s.type === 'entity') {
      const e = w.ent(s.id);
      if (!e || e.removed) { this.sel = null; this.r.select(null); return ''; }
      head = esc(display(e.name)); sub = esc(kindLabel(e)); body = this.entityCard(e);
    } else if (s.type === 'building') {
      const b = w.bmap[s.id]; if (!b) return '';
      head = esc(display(b.def.name)); sub = tr('{0} 層{1}', b.def.floors, b.def.basements ? ` ${tr('· 地下 {0} 層', b.def.basements)}` : ''); body = this.buildingCard(b);
    } else if (s.type === 'zone') {
      const z = zoneById.get(s.id); if (!z) return '';
      head = esc(display(z.label)); sub = z.inner ? tr('作業區') : tr('車位／站位'); body = this.zoneCard(s.id);
    } else {
      const st = w.inv.stores[s.id]; if (!st) return '';
      head = st.kind === 'laydown' ? tr('轉運區') : tr('{0}堆置區', display(MATERIAL_LABEL[st.material as Material] ?? '')); sub = tr('材料存放'); body = this.storeCard(s.id);
    }
    return `<div class="ch"><div><h3>${head}</h3><div class="sub">${sub}</div></div><div class="cb"><button class="ib sm" data-act="collapse" title="${tr('收合／展開')}">${svg(this.collapsed ? 'down' : 'up')}</button><button class="ib sm" data-act="close" title="${tr('取消選取（Esc）')}">${svg('close')}</button></div></div>${this.collapsed ? '' : body}`;
  }
  private link(e: Entity) { return `<a class="ln" data-act="pick" data-v="${e.id}">${esc(display(e.name))}</a>`; }
  private names(es: Entity[]) { return es.map((x) => this.link(x)).join('、'); }
  private row(k: string, v: string) { return `<div class="row"><span class="k">${k}</span><span class="v">${v}</span></div>`; }

  private entityCard(e: Entity): string {
    const w = this.w, t = e.taskId ? w.tasks.get(e.taskId) : undefined;
    // 現在
    let h = `<div class="sec"><h4>${tr('現在')}</h4><div class="now">${esc(doing(w, e))}</div>`;
    if (t) {
      const si = LIFECYCLE.indexOf(t.state);
      h += `<div class="lifecycle">${LIFECYCLE.map((_, i) => `<span class="${i < si ? 'on' : i === si ? 'cur' : ''}"></span>`).join('')}</div><div class="lc-labels">${LIFECYCLE_LABEL.map((l) => `<span>${display(l)}</span>`).join('')}</div>`;
      h += this.row(tr('任務階段'), `<span class="badge info">${display(TASK_STATE_LABEL[t.state])}</span>`);
    }
    h += this.row(tr('位置'), esc(whereIs(w, e)));
    const a = e as Entity & Record<string, any>;
    if (e.kind === 'worker') {
      const k = e as Worker;
      if (k.carry) h += this.row(tr('搬運'), esc(display(CARRY_LABEL[k.carry] ?? display(MATERIAL_LABEL[k.carry as Material])) ?? k.carry));
      h += this.row(tr('熟練度'), `<span class="mono">${(k.skill * 100).toFixed(0)}%</span>`)
        + this.row(tr('日薪'), k.trade === 'erector' ? tr('外包安裝隊（計入塔吊作業費）') : `<span class="mono">$${WAGE_PER_DAY[k.trade]}</span>`);
    } else if (e.kind !== 'towerCrane' && e.kind !== 'hoist') h += this.row(tr('速度'), `<span class="mono">${(e.speed * 3.6).toFixed(1)} km/h</span>`);
    if (e.kind === 'dumpTruck') h += this.row(tr('載土量'), `<span class="mono">${(a.load ?? 0).toFixed(1)} / 12 m³</span>`);
    if (e.kind === 'excavator') h += this.row(tr('鏟斗'), `<span class="mono">${((a.fill ?? 0) * 100).toFixed(0)}%</span>`);
    if (e.kind === 'flatbed') {
      const parts = (a.parts as { k: PartKind }[] | undefined) ?? [];
      if (parts.length) {
        const cnt: Record<string, number> = {};
        for (const p of parts) cnt[p.k] = (cnt[p.k] ?? 0) + 1;
        h += this.row(tr('貨物'), esc(Object.entries(cnt).map(([k, n]) => `${display(PART[k as PartKind]?.label ?? k)} × ${n}`).join('、')));
      } else if (a.mat && (a.units ?? 0) > 0) {
        h += this.row(tr('貨物'), `${display(MATERIAL_LABEL[a.mat as Material] ?? a.mat)} <span class="mono">${(a.units ?? 0).toFixed(0)} ${display(MATERIAL_UNIT[a.mat as Material] ?? '')}</span>`);
      }
    }
    if (e.kind === 'mixer' || e.kind === 'pump') {
      const job = e.kind === 'mixer' ? w.logistics.jobs[a.job] : Object.values(w.logistics.jobs).find((j) => j.pump === e.id && j.state !== 'done');
      if (e.kind === 'mixer') h += this.row(tr('混凝土'), `<span class="mono">${(a.load ?? 0).toFixed(1)} m³</span>`);
      if (job) h += this.row(tr('這次澆置'), `${tr('{0}棟', job.b)} <span class="mono">${job.poured.toFixed(1)} / ${job.need.toFixed(1)} m³</span> ${tr('· 已派 {0} 車', job.mixers.length)}`);
    }
    if (e.kind === 'towerCrane') h += this.towerCraneRows(e as TowerCrane);
    if (e.kind === 'mobileCrane') {
      const mc = e as MobileCrane;
      if (mc.loadMat || mc.loadPart) {
        const r = Math.cos(mc.luff) * mc.boom;
        const wt = liftWeight(mc.loadMat, mc.loadUnits, mc.loadPart || undefined);
        const name = mc.loadPart ? display(PART[mc.loadPart].label) : display(MATERIAL_LABEL[mc.loadMat as Material] ?? mc.loadMat);
        h += this.row(tr('吊物'), `${esc(name)} · <span class="mono">${wt.toFixed(1)}</span> ${tr('t／額定')} <span class="mono">${mobileRated(r).toFixed(1)}</span> ${tr('t（半徑 {0} m）', r.toFixed(0))}`);
      }
    }
    if (e.kind === 'hoist') {
      const ho = e as Hoist, byLv: Record<number, number> = {};
      for (const q of ho.reqs) byLv[q.from] = (byLv[q.from] ?? 0) + 1;
      const b = w.bmap[ho.b];
      h += this.row(tr('乘員'), `<span class="mono">${ho.riders.length}</span> ${tr('人')}`) + this.row(tr('等候'), ho.reqs.length ? Object.entries(byLv).map(([lv, n]) => tr('{0} {1} 人', b ? display(w.construction.levelName(b, Number(lv))) : lv, n)).join('、') : tr('無'));
    }
    h += '</div>';
    // 為什麼
    const y = why(w, e);
    h += `<div class="sec"><h4>${tr('為什麼')}</h4>`;
    if (!y) h += `<div class="tip">${tr('沒有在等，正常作業中。')}</div>`;
    else {
      h += `<div class="why"><span class="badge bad">${esc(y.label)}</span>${y.mins >= 0 ? ` ${tr('已等')} <b class="mono">${dur(y.mins)}</b>` : tr('（任務層級的等待）')}</div>`;
      if (y.blocker) h += `<div class="wl">${tr('前方被 {0} 擋住', this.link(y.blocker))}</div>`;
      if (y.queue) h += `<div class="wl">${tr('排在「{0}」第', esc(y.queue.label))} <b>${y.queue.pos}</b>${tr('／{0} 位{1}', y.queue.of, y.queue.holders.length ? tr('，使用中：{0}', this.names(y.queue.holders)) : '')}</div>`;
      if (y.hoist) h += `<div class="wl">${tr('施工電梯排隊第')} <b>${y.hoist.pos}</b>${tr('／{0} 位', y.hoist.of)}</div>`;
    }
    h += '</div>';
    // 接下來
    const nx = next(w, e, this.debug);
    const canPath = e.kind === 'worker' || Array.isArray((e as Vehicle).route);
    if (nx.length || canPath) {
      h += `<div class="sec"><h4>${tr('接下來')}</h4>${nx.map((l) => `<div class="wl">› ${esc(l)}</div>`).join('') || `<div class="tip">${tr('沒有排定的移動')}</div>`}`;
      if (canPath) h += `<div class="btns"><button class="btn sm ${this.r.overlay.path ? 'on' : ''}" data-act="vpath">${tr('在場上顯示路徑（P）')}</button></div>`;
      h += '</div>';
    }
    // 持有（除錯模式顯示內部鎖）
    if (this.debug) {
      const held = heldBy(w, e.id);
      if (held.length) h += `<div class="sec"><h4>${tr('持有（內部鎖）')}</h4><div class="wl">${held.map(esc).join('、')}</div></div>`;
    }
    // 最近
    const hist = this.history.of(e.id);
    h += `<div class="sec"><h4>${tr('最近')}</h4>${hist.length ? hist.map((m) => `<div class="hist ${m.wait ? 'w' : ''}"><span class="mono">${this.dayTime(m.t)}</span><span>${esc(m.text.split(' · ').map(display).join(' · '))}</span></div>`).join('') : `<div class="tip">${tr('選取後開始記錄狀態變化')}</div>`}</div>`;
    // 動作
    let act = `<button class="btn sm" data-act="follow">${tr('跟隨（F）')}</button>`;
    if (isRentable(e.kind) && !(e as Vehicle).leaving) act += `<button class="btn sm" data-act="offhire" title="${tr('收機後駛離工地（最短租期已預付）')}">${tr('退租')}</button>`;
    if (e.kind === 'worker' && !(e as Worker).dismissed) act += `<button class="btn sm" data-act="dismiss" title="${tr('放下工作後走出工地')}">${tr('解僱')}</button>`;
    h += `<div class="sec"><div class="btns">${act}</div>`;
    if (isRentable(e.kind) || e.kind === 'towerCrane') {
      const opts = [['', tr('自動調度')], ...w.buildings.map((b) => [b.id, tr('{0}棟', b.id)])];
      h += this.row(tr('作業區域'), `<select data-assign="1">${opts.map(([v, l]) => `<option value="${v}" ${e.assignZone === v ? 'selected' : ''}>${l}</option>`).join('')}</select>`);
    }
    return h + '</div>';
  }

  /** Tower crane: type, mast and height against what the structure needs, ties, its own works, the load (docs/TOWER_CRANE.md §8). */
  private towerCraneRows(tc: TowerCrane): string {
    const w = this.w;
    const lifts = w.tasks.list().filter((x) => x.type === 'lift' && x.state === 'pending');
    let h = this.row(tr('型式'), esc(display(CRANE_TYPE_LABEL[tc.ctype])));
    if (tc.dismantled) {
      h += this.row(tr('狀態'), `<span class="badge ok">${tr('已拆除退場')}</span>`);
      return h;
    }
    if (tc.ctype !== 'climb' && tc.foundSt !== 5) {
      const fLabels: Record<number, string> = { 0: '未開挖', 1: '開挖中', 2: 'PC 墊層', 3: '鋼筋與預埋支腳', 4: '澆置與養護', 6: '基礎打除清運' };
      h += this.row(tr('塔吊基礎'), `${esc(tr(fLabels[tc.foundSt] ?? '施工中'))} <span class="mono">${Math.round((tc.foundP ?? 0) * 100)}%</span>`);
    }
    if (tc.rcSt > 0) h += this.row(tr('屋面吊'), esc(tc.rcSt >= 2 ? tr('已組裝，拆除作業中') : tr('底座已就位')));
    if (tc.ctype === 'climb') {
      const host = w.bmap[w.site.crane.host];
      const baseLabel = host ? display(w.construction.levelName(host, tc.climbLv)) : `${tc.climbLv + 1}F`;
      h += this.row(tr('塔身'), `<span class="mono">${tc.sections}</span> ${tr('節 · 底座')} ${esc(baseLabel)} · <span class="mono">${tc.slewY.toFixed(1)}</span> m`);
    } else {
      h += this.row(tr('塔身'), `<span class="mono">${tc.sections}</span> ${tr('節 · 回轉面')} <span class="mono">${tc.slewY.toFixed(1)}</span> m`);
    }
    const need = needNow(w), next = nextNeed(w, 1);
    h += this.row(tr('需求高度'), `${tr('目前')} <span class="mono">${need.toFixed(1)}</span> ${tr('m · 下一層澆置後')} <span class="mono">${next.toFixed(1)}</span> m`);
    if (tc.ctype === 'tied') {
      const host = w.bmap[w.site.crane.host];
      const done = tc.ties.filter((t) => t.st === TIE_DONE);
      const names = host ? done.map((t) => tr('{0}樓板', display(w.construction.levelName(host, t.lv)))).join('、') : '';
      const plan = w.site.crane.ties.length;
      h += this.row(tr('附著'), `<span class="mono">${done.length}</span>${tr('／{0} 道{1}', plan, names ? `（${esc(names)}）` : '')}`);
    } else if (tc.ctype === 'climb') {
      const host = w.bmap[w.site.crane.host];
      const done = tc.climbs.filter((c) => c.st === CLIMB_DONE).sort((a, b) => a.lv - b.lv);
      const names = host ? done.map((c) => tr('{0}樓板', display(w.construction.levelName(host, c.lv)))).join('、') : '';
      h += this.row(tr('爬升框'), `<span class="mono">${done.length}</span> ${tr('道')}${names ? `（${esc(names)}）` : ''}`);
    }
    if (tc.op) {
      const op = tc.op;
      h += this.row(tr('塔吊作業'), `${tr('{0} · 已進行', esc(display(opStatus(tc))))} <span class="mono">${dur(w.gm - op.t0)}</span>`);
      if (display(CRANE_WAIT[op.wait]) && !['jack', 'tie', 'climb', 'lower', 'untie', 'dismantle', 'hoist'].includes(op.wait)) h += this.row(tr('作業等候'), esc(display(CRANE_WAIT[op.wait])));
      if (op.hold) h += this.row(tr('停吊'), `<span class="badge bad">${tr('停吊中')}</span> ${tr('排隊')} <span class="mono">${lifts.length}</span> ${tr('吊等候')}`);
    } else if (tc.operational()) {
      if (tc.ctype === 'climb') {
        const host = w.bmap[w.site.crane.host];
        const ct = climbTarget(w, tc);
        const nextClimb = ct.nextLv >= 0 && host ? tr('即將內爬至 {0}樓板', display(w.construction.levelName(host, ct.nextLv)))
          : ct.blocked === 'needSlab' && host ? tr('需等 {0}樓板澆置並養護達標', display(w.construction.levelName(host, ct.needLv)))
          : ct.blocked === 'final' ? tr('已達最終爬升高度')
          : tr('下一層樓板若需超過 {0} m 時內爬', tc.slewY.toFixed(1));
        h += this.row(tr('下一次內爬'), esc(nextClimb));
      } else {
        const j = jackTarget(w, tc);
        const nextJack = j.n > tc.sections ? tr('即將頂升到 {0} 節', j.n)
          : j.blocked === 'needTie' ? tr('需要更高，但要先裝下一道附著')
          : j.blocked === 'final' ? tr('已達最終高度')
          : tr('下一層樓板若需超過 {0} m 時頂升', tc.slewY.toFixed(1));
        h += this.row(tr('下一次頂升'), esc(nextJack));
      }
    }
    const part = tc.loadPart ? display(PART[tc.loadPart].label) : '';
    if (tc.loadMat || part) {
      const r = Math.hypot(Math.sin(tc.slew) * tc.trolley, Math.cos(tc.slew) * tc.trolley);
      const t = liftWeight(tc.loadMat, tc.loadUnits, tc.loadPart || undefined);
      h += this.row(tr('吊物'), `${esc(part || (display(MATERIAL_LABEL[tc.loadMat as Material] ?? tc.loadMat)))} · <span class="mono">${t.toFixed(1)}</span> ${tr('t／額定')} <span class="mono">${towerRated(r).toFixed(1)}</span> ${tr('t（半徑 {0} m）', r.toFixed(0))}`);
    }
    const reasons = lifts.map((x) => liftWait(w, x));
    const low = reasons.filter((r) => r === 'craneLow').length;
    const over = reasons.filter((r) => r === 'overload').length;
    const notes: string[] = [];
    if (low) notes.push(tr('{0} 吊等候頂升', low));
    if (over) notes.push(tr('{0} 吊超出額定起重量', over));
    h += this.row(tr('排隊吊運'), `<span class="mono">${lifts.length}</span> ${tr('吊{0}', notes.length ? `（${notes.join('、')}）` : '')}`) + this.row(tr('風速'), `<span class="mono">${w.weather.wind.toFixed(1)}</span> ${tr('m/s（≥ {0} 停吊，≥ {1} 停止頂升／內爬）', WIND_CRANE_LIMIT, WIND_JACK_LIMIT)}`);
    return h;
  }

  private buildingCard(b: Building): string {
    const w = this.w, r = this.r;
    const p = w.construction.progress(w, b);
    const elevs = w.elevatorsFor(b.id);
    const elevReady = elevs.filter((e) => e.ready).length;
    const stairDone = b.elems.filter((e) => e.t === 'stair' && (e.st & F.STRIP)).length;
    const stairTot = b.elems.filter((e) => e.t === 'stair').length;
    let h = `<div class="sec"><div class="row"><span class="k">${tr('完成度')}</span><span class="v mono">${pct(p)}</span></div><div class="bar"><b style="width:${p * 100}%"></b></div>
      ${this.row(tr('目前階段'), esc(b.complete ? tr('已竣工') : display(b.phase) || '—'))}
      ${this.row(tr('安全梯 / 電梯'), `${stairDone}/${stairTot} 層 · ${elevReady}/${elevs.length} 座啟用`)}
      ${this.row(tr('施工優先'), `<span class="seg">${[tr('低'), tr('中'), tr('高')].map((l, i) => `<button data-act="prio" data-v="${b.id}:${i}" class="${b.priority === i ? 'on' : ''}">${l}</button>`).join('')}</span>`)}</div>`;
    // floors: click one to cut the view away above it (storey k stands on slab k - 1)
    const rows: string[] = [];
    for (let k = b.top; k >= b.base + 1; k--) {
      const els = b.elems.filter((e) => e.lv === k);
      const frac = (pred: (e: typeof els[0]) => boolean, f: number) => { const a = els.filter(pred); return a.length ? a.filter((e) => e.st & f).length / a.length : -1; };
      const st = frac((e) => e.t === 'col' || e.t === 'slab' || e.t === 'wall' || e.t === 'coreWall' || e.t === 'stair' || e.t === 'beam', F.CONC);
      const fa = frac((e) => e.t === 'facade', F.DONE), me = frac((e) => e.t === 'fit', F.MEP), fi = frac((e) => e.t === 'fit', F.DONE);
      const cell = (v: number, c: string) => (v < 0 ? '<td class="n dim">—</td>' : `<td><div class="bar ${c}"><b style="width:${v * 100}%"></b></div></td>`);
      rows.push(`<tr class="fl ${r.cutLevel === k - 1 ? 'cur' : ''}" data-act="cut" data-v="${k - 1}"><td>${k <= 0 ? 'B' + (1 - k) : k + 'F'}</td>${cell(st, '')}${cell(fa, 'b')}${cell(me, 'g')}${cell(fi, 'g')}</tr>`);
    }
    h += `<div class="sec"><h4>${tr('各樓層（點一層即剖視到該層）')}</h4><table class="t fls"><tr><th>${tr('樓層')}</th><th>${tr('結構')}</th><th>${tr('外牆')}</th><th>${tr('機電')}</th><th>${tr('裝修')}</th></tr>${rows.join('')}</table></div>`;
    // work packages under way, what holds them back, curing countdowns
    const { live, upcoming } = wpsOf(w, b);
    const wpRow = (x: typeof live[0]) => {
      const y = wpWhy(w, x);
      const status = y.cureIn > 0 ? `<span class="badge info">${tr('養護剩 {0}', dur(y.cureIn))}</span>` : y.minIn > 0 ? `<span class="badge warn">${tr('{0} 後可開始', dur(y.minIn))}</span>` : y.block ? `<span class="badge bad">${esc(y.block)}</span>` : `<span class="badge ok">${tr('進行')}</span>`;
      const deps = y.deps.length ? `<div class="dep">${tr('等：{0}{1}', y.deps.slice(0, 2).map((d) => esc(wpName(w, d))).join('、'), y.deps.length > 2 ? ` ${tr('等 {0} 項', y.deps.length)}` : '')}</div>` : '';
      return `<div class="wp"><div class="row"><span class="k">${esc(wpName(w, x))}</span><span class="v">${x.items.length ? `<span class="mono">${x.done}/${x.items.length}</span> ` : ''}${status}</span></div>${deps}</div>`;
    };
    h += `<div class="sec"><h4>${tr('進行中的工作包')}</h4>${live.slice(0, 10).map(wpRow).join('') || `<div class="tip">${tr('無')}</div>`}</div>`;
    if (upcoming.length) h += `<div class="sec"><h4>${tr('即將開始')}</h4>${upcoming.map((x) => `<div class="wl">› ${esc(wpName(w, x))}</div>`).join('')}</div>`;
    // material staged on the floors
    const stages = Object.values(w.inv.stores).filter((s) => s.kind === 'stage' && s.b === b.id && MATERIALS.some((m) => s.stock[m] > 0.05));
    if (stages.length) h += `<div class="sec"><h4>${tr('樓層工作面材料')}</h4>${stages.sort((x, y2) => y2.level - x.level).slice(0, 8).map((s) => this.row(display(w.construction.levelName(b, s.level)), MATERIALS.filter((m) => s.stock[m] > 0.05).map((m) => `${display(MATERIAL_LABEL[m])} <span class="mono">${s.stock[m].toFixed(1)}</span>`).join('、'))).join('')}</div>`;
    return h + `<div class="sec"><div class="btns"><button class="btn sm" data-act="pickb" data-v="${b.id}">${tr('鏡頭移到此棟')}</button></div></div>`;
  }

  private zoneCard(id: string): string {
    const w = this.w, z = zoneById.get(id)!;
    const row = (key: string, title: string) => {
      const l = w.locks.m[key];
      const ents = (ids: number[]) => ids.map((x) => w.ent(x)).filter((x): x is Entity => !!x && !x.removed);
      const hs = l ? ents(l.holders) : [], qs = l ? ents(l.queue) : [];
      return `<div class="sec"><h4>${title}</h4>${this.row(tr('容量'), `<span class="mono">${hs.length} / ${l?.cap ?? z.cap}</span>`)}${this.row(tr('使用中'), hs.length ? this.names(hs) : tr('無'))}${this.row(tr('排隊'), qs.length ? qs.map((q, i) => `${i + 1}. ${this.link(q)}`).join('　') : tr('無'))}</div>`;
    };
    let h = row('z:' + id, tr('佔用'));
    if (z.lane) h += row(z.lane, tr('單車通道（{0}）', esc(lockName(w, z.lane))));
    if (z.holdLock) h += row(z.holdLock, tr('等候位'));
    h += `<div class="sec">${this.row(tr('進場路徑'), tr('{0} 條', z.entries.length))}${this.row(tr('出場路徑'), tr('{0} 條', z.exits.length))}<div class="tip">${tr('開啟「區域」可在場上看到進出路徑與等候位。')}</div></div>`;
    return h;
  }

  private storeCard(id: string): string {
    const s = this.w.inv.stores[id]!;
    const mats = MATERIALS.filter((m) => s.stock[m] > 0.05 || s.inbound[m] > 0.05 || m === s.material);
    return `<div class="sec">${this.row(tr('容量'), `<span class="mono">${(this.w.inv.total(s)).toFixed(0)} / ${s.cap}</span>`)}${mats.map((m) => this.row(display(MATERIAL_LABEL[m]), `<span class="mono">${s.stock[m].toFixed(1)}</span> ${display(MATERIAL_UNIT[m])}${s.inbound[m] > 0.05 ? ` ${tr('· 送來中')} <span class="mono">${s.inbound[m].toFixed(1)}</span>` : ''}`)).join('')}</div>`;
  }

  // ------------------------------------------------------------------ left drawer
  private renderDrawer() {
    const d = this.root.querySelector('#drawer') as HTMLElement;
    d.style.display = this.page ? 'flex' : 'none';
    if (!this.page) return;
    const tab = (p: typeof PAGES[0]) => `<button data-page="${p.id}" class="${this.page === p.id ? 'on' : ''}" title="${display(p.title)}">${svg(p.id)}<span>${display(p.label)}</span></button>`;
    this.put('tabs', `<div class="tg">${tr('資訊')}</div>${PAGES.filter((p) => !p.play).map(tab).join('')}<div class="tg">${tr('管理')}</div>${PAGES.filter((p) => p.play).map(tab).join('')}`);
    const p = PAGES.find((x) => x.id === this.page)!;
    let body = '';
    switch (this.page) {
      case 'progress': body = this.progressPage(); break;
      case 'logistics': body = this.logisticsPage(); break;
      case 'traffic': body = this.trafficPage(); break;
      case 'fleet': body = this.fleetPage(); break;
      case 'cost': body = this.costPage(); break;
      case 'events': body = this.eventsPage(); break;
      case 'machines': body = this.machinesPage(); break;
      case 'crew': body = this.crewPage(); break;
      case 'supply': body = this.supplyPage(); break;
      case 'plan': body = this.planPage(); break;
      case 'save': body = this.savePage(); break;
    }
    this.put('page', `<div class="ph"><h3>${display(p.title)}</h3><button class="ib sm" data-act="closePage" title="${tr('關閉（I）')}">${svg('close')}</button></div>${body}`);
  }
  private dayTime(gm: number) {
    const tm = START_MIN + gm;
    return `D${Math.floor(tm / 1440) + this.w.startDay} ${hm(tm % 1440)}`;
  }
  private phaseBar(b: Building) {
    const w = this.w;
    let tot = 0; const parts = PHASES.map(() => ({ done: 0, all: 0 }));
    for (const id of b.wps) { const wp = w.wps[id]; const n = Math.max(1, wp.items.length); const ci = PHASES.findIndex((c) => c[1](wp.kind)); if (ci < 0) continue; parts[ci].all += n; parts[ci].done += wp.state === 'done' ? n : wp.done; tot += n; }
    return `<div class="phasebar">${PHASES.map((c, i) => `<i style="width:${tot ? (parts[i].done / tot) * 100 : 0}%;background:${c[2]}" title="${display(c[0])}"></i>`).join('')}</div>`;
  }

  private progressPage(): string {
    const w = this.w, prog = w.overallProgress();
    let h = `<div class="sec"><div class="big mono">${pct(prog)}</div><div class="bar"><b style="width:${prog * 100}%"></b></div><div class="tip">${tr('第 {0} 天 · 本次已施工 {1} 天', w.clock.day, costDay(w.gm) + 1)}</div></div>`;
    h += `<div class="sec"><h4>${tr('各棟')}</h4>${w.buildings.map((b) => `<div class="bl" data-act="pickb" data-v="${b.id}"><div class="row"><span class="k"><a class="ln">${esc(display(b.def.name))}</a></span><span class="v mono">${pct(w.construction.progress(w, b))}</span></div>${this.phaseBar(b)}<div class="tip">${esc(b.complete ? tr('已竣工') : display(b.phase) || '—')}</div></div>`).join('')}
      <div class="lis">${PHASES.map((c) => `<span class="li"><i class="sw" style="background:${c[2]}"></i>${display(c[0])}</span>`).join('')}</div></div>`;
    const curing: string[] = [], blocked: string[] = [], soon: string[] = [];
    for (const b of w.buildings) {
      const { live, upcoming, curing: cu } = wpsOf(w, b);
      for (const x of cu) curing.push(`<div class="row" data-act="pickb" data-v="${b.id}"><span class="k">${esc(wpName(w, x))}</span><span class="v"><span class="badge info">${tr('剩 {0}', dur(wpWhy(w, x).cureIn))}</span></span></div>`);
      for (const x of live) { const y = wpWhy(w, x); if (y.block && !y.cureIn) blocked.push(`<div class="row" data-act="pickb" data-v="${b.id}"><span class="k">${esc(wpName(w, x))}</span><span class="v"><span class="badge bad">${esc(y.block)}</span></span></div>`); }
      for (const x of upcoming.slice(0, 2)) soon.push(`<div class="wl">› ${esc(wpName(w, x))}</div>`);
    }
    h += `<div class="sec"><h4>${tr('養護中')}</h4>${curing.join('') || `<div class="tip">${tr('無')}</div>`}</div>`;
    h += `<div class="sec"><h4>${tr('受阻的工作包')}</h4>${blocked.slice(0, 12).join('') || `<div class="tip">${tr('無')}</div>`}</div>`;
    h += `<div class="sec"><h4>${tr('即將開始')}</h4>${soon.join('') || `<div class="tip">${tr('無')}</div>`}</div>`;
    return h;
  }

  private logisticsPage(): string {
    const w = this.w, inv = w.inv;
    const onFloors = (m: Material) => Object.values(inv.stores).filter((s) => s.kind === 'stage').reduce((a, s) => a + s.stock[m], 0);
    let h = `<div class="sec"><h4>${tr('材料在哪裡')}</h4><table class="t"><tr><th>${tr('材料')}</th><th class="n">${tr('材料場')}</th><th class="n">${tr('在途')}</th><th class="n">${tr('樓層')}</th></tr>${MATERIALS.map((m) => `<tr><td>${display(MATERIAL_LABEL[m])}</td><td class="n mono">${inv.yardStock(m).toFixed(0)}/${inv.yardCap(m)}</td><td class="n mono">${inv.inTransit(m).toFixed(0)}</td><td class="n mono">${onFloors(m).toFixed(1)}</td></tr>`).join('')}</table></div>`;
    const orders = inv.orders.filter((o) => o.state !== 'done');
    h += `<div class="sec"><h4>${tr('訂單')}</h4>${orders.map((o) => this.row(`${display(MATERIAL_LABEL[o.material])} ${o.units}${display(MATERIAL_UNIT[o.material])}${o.auto ? ` <span class="dim">${tr('自動')}</span>` : ''}`, `${display(ORDER_STATE[o.state] ?? o.state)}${o.state === 'scheduled' && o.eta > w.gm ? ` ${tr('· {0} 後出貨', dur(o.eta - w.gm))}` : ORDER_HOLD[w.logistics.orderHold(w, o)] ? ` ${tr(ORDER_HOLD[w.logistics.orderHold(w, o)])}` : ''}`)).join('') || `<div class="tip">${tr('沒有在途訂單')}</div>`}</div>`;
    const tc = w.list.find((e) => e.kind === 'towerCrane' && !e.removed);
    if (tc) {
      const lifts = w.tasks.list().filter((x) => x.type === 'lift' && x.state === 'pending');
      const hold = craneHold(w);
      const reasons = lifts.map((x) => liftWait(w, x));
      const notes: string[] = [];
      const low = reasons.filter((r) => r === 'craneLow').length;
      const over = reasons.filter((r) => r === 'overload').length;
      if (low) notes.push(tr('{0} 等候頂升', low));
      if (over) notes.push(tr('{0} 超重', over));
      h += `<div class="sec"><h4>${tr('塔吊')}</h4>${this.row(this.link(tc), esc(doing(w, tc)))}${hold ? this.row(tr('狀態'), `<span class="badge bad">${esc(hold)}</span>`) : ''}${this.row(tr('排隊吊運'), `<span class="mono">${lifts.length}</span> ${tr('吊{0}', notes.length ? `（${notes.join('、')}）` : '')}`)}</div>`;
    }
    const hoists = w.list.filter((e) => e.kind === 'hoist' && !e.removed) as Hoist[];
    if (hoists.length) h += `<div class="sec"><h4>${tr('施工電梯')}</h4>${hoists.map((ho) => this.row(this.link(ho), `${tr('乘員')} <span class="mono">${ho.riders.length}</span> ${tr('· 等候')} <span class="mono">${ho.reqs.length}</span>`)).join('')}</div>`;
    const jobs = Object.values(w.logistics.jobs).filter((j) => j.state !== 'done');
    h += `<div class="sec"><h4>${tr('混凝土澆置')}</h4>${jobs.map((j) => `<div class="wp">${this.row(tr('{0}棟 {1}', j.b, w.bmap[j.b] ? display(w.construction.levelName(w.bmap[j.b], j.lvl)) : ''), `<span class="mono">${j.poured.toFixed(1)} / ${j.need.toFixed(1)} m³</span>`)}<div class="bar b"><b style="width:${j.need ? (j.poured / j.need) * 100 : 0}%"></b></div><div class="dep">${tr('已派 {0} 車 · {1}{2}', j.mixers.length, j.state === 'waitPump' ? tr('等泵浦車') : tr('澆置中'), j.waitReason ? ` · ${esc(display(WAIT_LABEL[j.waitReason] ?? j.waitReason))}` : '')}</div></div>`).join('') || `<div class="tip">${tr('目前沒有澆置')}</div>`}</div>`;
    const pits = Object.entries(w.earth.pits);
    h += `<div class="sec"><h4>${tr('土方')}</h4>${pits.map(([id, p]) => this.row(tr('{0} 坑', id), `<span class="mono">${pct(p.progress(w), 0)}</span>${p.done ? ` ${tr('完成')}` : ''}`)).join('')}${this.row(tr('土方堆'), `<span class="mono">${w.earth.stockVolume(w).toFixed(0)}</span> m³`)}${this.row(tr('車次（場內／外運／購土）'), `<span class="mono">${w.stats.n('loadsOn')} / ${w.stats.n('loadsOff')} / ${w.stats.n('loadsIn')}</span>`)}</div>`;
    return h;
  }

  private trafficPage(): string {
    const w = this.w, allRows = lockRows(w), waitList = waiting(w);
    const isSpace = (k: string) => k.startsWith('z:') || k.startsWith('slot:') || k.startsWith('ramp:') || k.startsWith('lane:');
    const rows = this.debug ? allRows : allRows.filter((l) => l.queue.length > 0 || isSpace(l.key));
    const tabs: [UI['trafficTab'], string, number][] = [
      ['locks', tr('交通'), rows.length],
      ['waiting', tr('等待'), waitList.length],
    ];
    let h = `<div class="subtabs" role="tablist">${tabs.map(([id, label, n]) =>
      `<button role="tab" aria-selected="${this.trafficTab === id}" class="${this.trafficTab === id ? 'on' : ''}" data-act="trafficTab" data-v="${id}">${label} <span class="mono">${n}</span></button>`
    ).join('')}</div>`;
    if (this.trafficTab === 'locks') {
      const tip = this.debug
        ? tr('車輛先預約再出發：停車位、坑口、單車通道、裝載位、大門都是先到先得的鎖。這裡列出現在誰在用、誰在排。')
        : tr('顯示目前使用中的車位、作業區與排隊通道；點擊名稱可定位。');
      const heading = this.debug ? tr('鎖與排隊') : tr('車位與通道使用');
      const empty = this.debug ? tr('沒有使用中的鎖') : tr('目前無使用中的車位或排隊');
      h += `<div class="sec"><div class="tip">${tip}</div></div>`;
      h += `<div class="sec"><h4>${heading}</h4>${rows.map((l) => `<div class="lk"><div class="row"><span class="k">${l.key.startsWith('z:') ? `<a class="ln" data-act="pickz" data-v="${l.key.slice(2)}">${esc(l.label)}</a>` : esc(l.label)}</span><span class="v mono">${l.holders.length}/${l.cap}</span></div>${l.holders.length ? `<div class="dep">${tr('使用中：{0}', this.names(l.holders))}</div>` : ''}${l.queue.length ? `<div class="dep">${tr('排隊：{0}', l.queue.map((q, i) => `${i + 1}. ${this.link(q)}`).join('　'))}</div>` : ''}</div>`).join('') || `<div class="tip">${empty}</div>`}</div>`;
      const cars = w.list.filter((e) => e.kind !== 'worker' && e.kind !== 'car' && e.active && !e.removed && Array.isArray((e as Vehicle).route)).length;
      h += `<div class="sec"><h4>${tr('統計')}</h4>${this.row(tr('場內車輛'), `<span class="mono">${cars}</span>`)}${this.row(tr('壅塞化解次數'), `<span class="mono">${w.stats.n('deadlock')}</span>`)}</div>`;
      return h;
    }
    h += `<div class="sec"><h4>${tr('現在（{0}）', waitList.length)}</h4>${waitList.slice(0, 40).map(({ e, why: y }) => `<div class="roster" data-act="pick" data-v="${e.id}"><div class="rn"><b>${esc(display(e.name))}</b><span class="sub mono">${y.mins >= 0 ? dur(y.mins) : ''}</span></div><div class="rd"><span class="badge bad">${esc(y.label)}</span>${y.blocker ? ` ${tr('· 被 {0} 擋住', esc(display(y.blocker.name)))}` : ''}${y.queue ? ` ${tr('· {0} 第 {1}/{2} 位', esc(y.queue.label), y.queue.pos, y.queue.of)}` : ''}${y.hoist ? ` ${tr('· 電梯第 {0}/{1} 位', y.hoist.pos, y.hoist.of)}` : ''}</div></div>`).join('') || `<div class="tip">${tr('沒有人在等')}</div>`}</div>`;
    const wt = Object.entries(w.stats.recentWaits()).filter(([k]) => k !== 'loading' && k !== 'unloading').sort((a, b) => b[1] - a[1]);
    const max = wt[0]?.[1] ?? 1;
    h += `<div class="sec"><h4>${tr('近 12 小時的等待（工時）')}</h4>${wt.slice(0, 10).map(([k, v]) => `<div class="wait-row"><span>${esc(display(WAIT_LABEL[k] ?? k))}</span><div class="bar r"><b style="width:${(v / max) * 100}%"></b></div><span class="mono">${(v / 60).toFixed(1)}</span></div>`).join('') || `<div class="tip">${tr('無')}</div>`}</div>`;
    return h;
  }

  private fleetPage(): string {
    const w = this.w;
    const machines = w.list.filter((e) => !e.removed && (isRentable(e.kind) || e.kind === 'towerCrane' || e.kind === 'hoist'));
    const workers = w.workers();
    const tabs: [UI['fleetTab'], string, number | null][] = [
      ['machines', tr('機具'), machines.length],
      ['workers', tr('人員'), workers.length],
      ['util', tr('稼動'), null],
    ];
    let h = `<div class="subtabs" role="tablist">${tabs.map(([id, label, n]) =>
      `<button role="tab" aria-selected="${this.fleetTab === id}" class="${this.fleetTab === id ? 'on' : ''}" data-act="fleetTab" data-v="${id}">${label}${n !== null ? ` <span class="mono">${n}</span>` : ''}</button>`
    ).join('')}</div>`;
    const rosterRow = (e: Entity, tag = '') => { const y = why(w, e); return `<div class="roster" data-act="pick" data-v="${e.id}"><div class="rn"><b>${esc(display(e.name))}</b><span class="sub">${esc(whereIs(w, e))}</span></div><div class="rd">${tag}${esc(doing(w, e))}${y ? ` · <span class="badge bad">${esc(y.label)}</span>` : ''}</div></div>`; };
    if (this.fleetTab === 'machines') {
      h += `<div class="sec">${machines.map((e) => rosterRow(e, (e as Vehicle).leaving ? `<span class="badge warn">${tr('離場中')}</span> ` : '')).join('') || `<div class="tip">${tr('無')}</div>`}</div>`;
    } else if (this.fleetTab === 'workers') {
      const all = workers.filter((x) => !this.rosterTrade || x.trade === this.rosterTrade);
      const chips = [['', tr('全部')], ...TRADES.map((t) => [t, display(TRADE_LABEL[t])])].map(([k, l]) => `<button data-act="rosterTrade" data-v="${k}" class="${this.rosterTrade === k ? 'on' : ''}">${l}</button>`).join('');
      h += `<div class="sec"><div class="seg wrap">${chips}</div>${all.sort((a, b) => a.trade.localeCompare(b.trade) || a.id - b.id).map((x) => rosterRow(x, x.dismissed ? `<span class="badge warn">${tr('離場中')}</span> ` : !x.onSite ? `<span class="badge">${tr('未到場')}</span> ` : '')).join('') || `<div class="tip">${tr('無')}</div>`}</div>`;
    } else {
      const util = Object.entries(w.stats.util).filter(([, u]) => u.work + u.wait + u.idle > 0);
      h += `<div class="sec"><h4>${tr('時間花在哪（作業／等待／閒置）')}</h4>${util.map(([k, u]) => {
        const t = u.work + u.wait + u.idle;
        return `<div class="ut"><span>${k === 'worker' ? tr('工人') : display(MACHINE_LABEL[k as MachineKind] ?? k)}</span><div class="stack"><i style="width:${(u.work / t) * 100}%;background:var(--ok)"></i><i style="width:${(u.wait / t) * 100}%;background:var(--bad)"></i><i style="width:${(u.idle / t) * 100}%;background:rgba(255,255,255,0.18)"></i></div><span class="mono">${pct(u.work / t, 0)}</span></div>`;
      }).join('') || `<div class="tip">${tr('無')}</div>`}<div class="lis"><span class="li"><i class="sw" style="background:var(--ok)"></i>${tr('作業')}</span><span class="li"><i class="sw" style="background:var(--bad)"></i>${tr('等待')}</span><span class="li"><i class="sw" style="background:rgba(255,255,255,0.18)"></i>${tr('閒置')}</span></div></div>`;
    }
    return h;
  }

  private costPage(): string {
    const w = this.w, inv = w.inv, today = costDay(w.gm), days = today + 1;
    const todaySum = Object.values(inv.daily[String(today)] ?? {}).reduce((a, v) => a + v, 0);
    let h = `<div class="sec"><div class="big mono">${money(inv.cost)}</div><div class="tip">${tr('本次開工以來的累計成本。不設預算上限，所有支出只做紀錄。')}</div>
      ${this.row(tr('今日'), `<span class="mono">${money(todaySum)}</span>`)}${this.row(tr('已施工'), `<span class="mono">${days}</span> ${tr('天 · 平均每天')} <span class="mono">${money(inv.cost / days)}</span>`)}${this.row(tr('整體進度'), `<span class="mono">${pct(w.overallProgress())}</span>`)}</div>`;
    const src = this.costRange === 'today' ? inv.daily[String(today)] ?? {} : inv.spent;
    const cats = Object.entries(src).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]), max = cats[0]?.[1] ?? 1;
    h += `<div class="sec"><h4>${tr('依分類')} <span class="seg">${[['all', tr('全部')], ['today', tr('今日')]].map(([k, l]) => `<button data-act="costr" data-v="${k}" class="${this.costRange === k ? 'on' : ''}">${l}</button>`).join('')}</span></h4>${cats.map(([k, v]) => `<div class="wait-row"><span>${display(COST_LABEL[k] ?? k)}</span><div class="bar"><b style="width:${(v / max) * 100}%;background:${COST_COLOR[k] ?? 'var(--acc)'}"></b></div><span class="mono">${money(v)}</span></div>`).join('') || `<div class="tip">${tr('無')}</div>`}</div>`;
    const keys = Object.keys(inv.daily).map(Number).sort((a, b) => a - b).slice(-14);
    const tot = (d: number) => Object.values(inv.daily[String(d)]).reduce((a, v) => a + v, 0);
    const dmax = Math.max(1, ...keys.map(tot));
    h += `<div class="sec"><h4>${tr('每日支出')}</h4><div class="days">${keys.map((d) => `<div class="day" title="${tr('第 {0} 天 {1}', d + w.startDay, money(tot(d)))}"><div class="col" style="height:${(tot(d) / dmax) * 100}%">${Object.entries(inv.daily[String(d)]).filter(([, v]) => v > 0).map(([k, v]) => `<i style="flex:${v};background:${COST_COLOR[k] ?? 'var(--acc)'}"></i>`).join('')}</div><span>${d + w.startDay}</span></div>`).join('')}</div></div>`;
    h += `<div class="sec"><h4>${tr('大筆支出')}</h4>${[...inv.ledger].reverse().slice(0, 15).map((x) => `<div class="hist"><span class="mono">${this.dayTime(x.t)}</span><span>${x.what ? `${esc(display(x.what))} <span class="dim">${display(COST_LABEL[x.cat] ?? x.cat)}</span>` : display(COST_LABEL[x.cat] ?? x.cat)}</span><span class="mono">${money(x.amt)}</span></div>`).join('') || `<div class="tip">${tr('尚無')}</div>`}</div>`;
    return h;
  }

  private eventsPage(): string {
    const w = this.w;
    const chips = [['', tr('全部')], ...Object.entries(EVENT_KIND).map(([key, label]) => [key, display(label)])].map(([k, l]) => `<button data-act="evf" data-v="${k}" class="${this.evFilter === k ? 'on' : ''}">${l}</button>`).join('');
    const rows: string[] = [];
    for (let i = w.events.length - 1; i >= 0 && rows.length < 80; i--) {
      const ev = w.events[i];
      if (this.evFilter && ev.kind !== this.evFilter) continue;
      const can = ev.e !== undefined || ev.b !== undefined || ev.x !== undefined;
      rows.push(`<div class="ev ${ev.kind} ${can ? 'can' : ''}" ${can ? `data-act="pickevent" data-v="${i}" title="${tr('定位')}"` : ''}><span class="mono">${this.dayTime(ev.t)}</span><span>${esc(display(ev.text))}</span></div>`);
    }
    return `<div class="sec"><div class="seg wrap">${chips}</div>${rows.join('') || `<div class="tip">${tr('無')}</div>`}</div>`;
  }

  private stepper(minus: string, plus: string, v: string, n: number, can: boolean): string {
    return `<span class="step"><button data-act="${minus}" data-v="${v}" ${can ? '' : 'disabled'} title="${tr('減少')}">−</button><b class="mono">${n}</b><button data-act="${plus}" data-v="${v}" title="${tr('增加')}">＋</button></span>`;
  }

  private machinesPage(): string {
    const w = this.w;
    let h = `<div class="sec"><div class="tip">${tr('按 ＋ 就有一台從路口開進來、按 − 就有一台閒置的收機離場。所有支出都記在成本頁，不設上限。')}</div></div>`;
    h += `<div class="sec"><h4>${tr('租用機具')}</h4>${RENTABLE.map((k) => {
      const here = w.list.filter((e) => e.kind === k && !e.removed && !(e as Vehicle).leaving).length;
      return `<div class="pl"><span class="nm">${display(MACHINE_LABEL[k])}<small>${tr('進場 {0} · {1}/時', money(MACHINE_DEPLOY_FEE[k] ?? 0), money(MACHINE_RENT[k] ?? 0))}</small></span>${this.stepper('mach-', 'mach+', k, here, here > 0)}</div>`;
    }).join('')}</div>`;
    return h;
  }

  private crewPage(): string {
    const w = this.w;
    let h = `<div class="sec"><div class="tip">${tr('按 ＋ 招募的工人會在下一班次進場、按 − 放下手邊工作後離場。工資依日薪計，不設上限。')}</div></div>`;
    h += `<div class="sec"><h4>${tr('各工種人數')}</h4>${TRADES.map((t) => {
      const n = w.workers().filter((x) => x.trade === t && !x.dismissed).length;
      return `<div class="pl"><span class="nm">${display(TRADE_LABEL[t])}<small>${tr('日薪 ${0} · 招募 {1}', WAGE_PER_DAY[t], money(RECRUIT_FEE))}</small></span>${this.stepper('crew-', 'crew+', t, n, n > 0)}</div>`;
    }).join('')}</div>`;
    return h;
  }

  private supplyPage(): string {
    const w = this.w;
    let h = `<div class="sec"><div class="chk" data-act="toggle" data-v="autoProcure"><span>${tr('自動補貨')}</span><span class="switch ${w.settings.autoProcure ? 'on' : ''}"></span></div>
      <div class="tip">${tr('開啟時，場內存量低於補貨點就自動叫車送貨；隨時也可手動「訂一車」。')}</div></div>`;
    h += `<div class="sec"><h4>${tr('補貨點與叫貨')}</h4>${MATERIALS.map((m) => `<div class="pl"><span class="nm">${display(MATERIAL_LABEL[m])}<small>${tr('場內 {0}/{1}', w.inv.yardStock(m).toFixed(0), w.inv.yardCap(m))}</small></span><span class="rg"><input type="range" min="0" max="90" step="5" value="${Math.round(w.settings.reorder[m] * 100)}" data-reorder="${m}" title="${tr('補貨點')}"><output class="mono">${Math.round(w.settings.reorder[m] * 100)}%</output></span><button class="btn sm" data-act="order" data-v="${m}" title="${DELIVERY_SIZE[m]}${display(MATERIAL_UNIT[m])} · ${money(MATERIAL_COST[m] * DELIVERY_SIZE[m])}">${tr('訂一車')}</button></div>`).join('')}</div>`;
    return h;
  }

  private planPage(): string {
    const w = this.w;
    let h = `<div class="sec"><h4>${tr('場地設施')}</h4><div class="btns"><button class="btn ${this.tool === 'road' ? 'pri' : ''}" data-act="tool" data-v="road">${tr('規劃道路（2）')}</button><button class="btn ${this.tool === 'pad' ? 'pri' : ''}" data-act="tool" data-v="pad">${tr('放堆置區（3）')}</button></div>
      ${this.tool === 'pad' ? `<div class="seg wrap" style="margin-top:6px">${MATERIALS.map((m) => `<button data-act="padmat" data-v="${m}" class="${this.padMat === m ? 'on' : ''}">${display(MATERIAL_LABEL[m])}</button>`).join('')}</div>` : ''}
      <div class="tip" style="margin-top:6px">${tr('道路每格 $1.4k，推土機整平、壓路機壓實後開放；堆置區每處 $2.5k，需平坦空地、不壓道路。')}</div></div>`;
    h += `<div class="sec"><h4>${tr('各棟優先順序')}</h4>${w.buildings.map((b) => this.row(esc(display(b.def.name)), `<span class="seg">${[tr('低'), tr('中'), tr('高')].map((l, i) => `<button data-act="prio" data-v="${b.id}:${i}" class="${b.priority === i ? 'on' : ''}">${l}</button>`).join('')}</span>`)).join('')}</div>`;
    h += `<div class="sec"><h4>${tr('作業政策')}</h4>
      <div class="chk" data-act="toggle" data-v="nightShift"><span>${tr('夜間施工（加班費 ×1.5）')}</span><span class="switch ${w.settings.nightShift ? 'on' : ''}"></span></div>
      <div class="chk" data-act="toggle" data-v="nightSkip"><span>${tr('收工時段自動快轉')}</span><span class="switch ${w.settings.nightSkip ? 'on' : ''}"></span></div>
      <div class="chk" data-act="toggle" data-v="haulOffsite"><span>${tr('開挖土方全部外運（回填時購土）')}</span><span class="switch ${w.settings.haulOffsite ? 'on' : ''}"></span></div>
      <div class="pl"><span class="nm">${tr('混凝土派車間隔')}</span><span class="rg"><input type="range" min="10" max="60" step="2" value="${w.settings.concreteInterval}" data-mix="1"><output class="mono">${tr('{0} 分', w.settings.concreteInterval)}</output></span></div></div>`;
    return h;
  }

  private savePage(): string {
    let has = false; try { has = !!localStorage.getItem('cstr-save'); } catch { /* storage blocked */ }
    let h = `<div class="sec"><h4>${tr('本機存檔')}</h4><div class="btns"><button class="btn pri" data-act="save">${tr('存檔')}</button><button class="btn" data-act="load" ${has ? '' : 'disabled'}>${tr('讀取存檔')}</button></div></div>`;
    const types: [CraneType, string][] = [['tied', tr('外附著式')], ['climb', tr('內爬式')], ['free', tr('獨立式')]];
    const sitePreview = defaultSite(BUILDINGS, { type: this.newCraneType });
    const rep = checkCraneReach(sitePreview.crane, BUILDINGS);
    const typeDesc: Record<CraneType, string> = {
      tied: tr('立於 A 棟東側外（−9, 6），隨結構自動頂升加節並於 8F 樓板邊梁附著。'),
      climb: tr('立於 A 棟東北開間預留開口（−17, −5），以 11 節固定塔身每 2 層油壓內爬，下方開口騰空後逐層封口。'),
      free: tr('獨立基礎立於（−9, 6），不裝附著，最高頂升至獨立上限 40 m（13 節）。'),
    };
    let reachHtml = '';
    if (rep.ok) {
      reachHtml = `<div class="wl"><span class="badge ok">${tr('全場吊點皆在可及範圍內（4–54 m）')}</span></div>`;
    } else {
      if (rep.outOfRange.length) {
        reachHtml += `<div class="wl"><span class="badge ${rep.playable ? 'warn' : 'bad'}">${tr('超出單台塔吊範圍的吊點（不自動增設第二台）')}</span></div>`;
        reachHtml += rep.outOfRange.map((i) => `<div class="dep">• ${esc(display(i.label))}：<span class="mono">${i.dist.toFixed(1)} m</span>（${i.dist > i.max ? tr('超出 {0} m', i.max) : tr('小於最小半徑 {0} m', i.min)}）</div>`).join('');
      }
      if (rep.heightWarning) {
        reachHtml += `<div class="wl"><span class="badge warn">${tr('高度上限提醒')}</span></div><div class="dep">${esc(display(rep.heightWarning))}</div>`;
      }
    }
    h += `<div class="sec"><h4>${tr('塔吊型式（新工地）')}</h4><div class="seg">${types.map(([k, l]) => `<button data-act="craneType" data-v="${k}" class="${this.newCraneType === k ? 'on' : ''}">${l}</button>`).join('')}</div><div class="tip" style="margin-top:6px">${typeDesc[this.newCraneType]}</div>${reachHtml}</div>`;
    h += `<div class="sec"><h4>${tr('開始新工地')}</h4>${SCENARIOS.map((s) => `<div class="pl"><span class="nm">${esc(display(s.name))}<small>${esc(display(s.desc))}</small></span><button class="btn sm" data-act="newSite" data-v="${s.id}" ${rep.playable ? '' : 'disabled'}>${tr('開工')}</button></div>`).join('')}</div>`;
    return h;
  }

  private toolbarHtml(): string {
    if (this.tool === 'road') return `<span>${tr('規劃道路：在場上點擊或拖曳 4 m 道路格（每格 $1.4k）')}</span><button class="btn sm pri" data-act="tool" data-v="road">${tr('完成')}</button>`;
    return `<span>${tr('放堆置區：點擊平坦空地（每處 $2.5k）')}</span><span class="seg">${MATERIALS.map((m) => `<button data-act="padmat" data-v="${m}" class="${this.padMat === m ? 'on' : ''}">${display(MATERIAL_LABEL[m])}</button>`).join('')}</span><button class="btn sm pri" data-act="tool" data-v="pad">${tr('完成')}</button>`;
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
        el.className = `on ${last.kind}`;
      }
    }
    if (el.classList.contains('on') && performance.now() - this.eventAt > 7000) el.classList.remove('on');
    if (last && el.classList.contains('on')) this.put('ticker', `<span class="mono">${this.dayTime(last.t)}</span>${esc(display(last.text))}`);
  }
  private renderLabel() {
    const s = this.sel;
    if (!s || s.type !== 'entity' || this.hidden) { this.label.style.display = 'none'; return; }
    const e = this.w.ent(s.id); if (!e || !e.active) { this.label.style.display = 'none'; return; }
    const v = new THREE.Vector3(e.x, e.y + (e.kind === 'worker' ? 2.2 : e.kind === 'towerCrane' ? 62 : 4.5), e.z).project(this.r.rig.cam);
    const c = this.r.renderer.domElement;
    this.label.style.display = 'block';
    this.label.style.left = `${((v.x + 1) / 2) * c.clientWidth}px`; this.label.style.top = `${((1 - v.y) / 2) * c.clientHeight}px`;
    this.label.textContent = display(e.name);
  }
}
