// DOM user interface: status bar, tools, inspector & management panels, schedule, events, time.
import type { World } from '../sim/world.ts';
import type { SceneRenderer, Selection } from '../render/renderer.ts';
import { TRADES, TRADE_LABEL, MATERIALS, MATERIAL_LABEL, MATERIAL_UNIT, MACHINE_LABEL, MACHINE_RENT, MACHINE_DEPLOY_FEE, WAGE_PER_DAY, RECRUIT_FEE, MIN_RENT_MIN, type Trade, type Material, type MachineKind, DELIVERY_SIZE, MATERIAL_COST } from '../sim/config.ts';
import { TASK_LABEL, TASK_STATE_LABEL, type TaskState } from '../sim/tasks.ts';
import { WPS, F, type Building } from '../sim/building.ts';
import { tileOf, zoneById } from '../sim/layout.ts';
import { SCENARIOS, scenarioById } from '../sim/scenario.ts';
import type { Entity } from '../sim/entity.ts';
import type { Worker } from '../sim/agents/worker.ts';
import type { Vehicle } from '../sim/vehicle.ts';
import * as THREE from 'three';
import { GRID_MODES, CELL, LEG, MARK_COLOR, legendFor, pathOf, type GridMode, type LegKind, type MarkKind } from '../render/navOverlay.ts';

export const WAIT_LABEL: Record<string, string> = {
  noTruck: '等待砂石車', noPump: '等待泵浦車', noMixer: '等待預拌車', noCrew: '人力不足', noMaterial: '工作面缺料', yardEmpty: '材料場缺料', yardFull: '材料場已滿',
  craneBusy: '等待吊車', noRigger: '等待吊掛手', hoist: '等待施工電梯', traffic: '交通壅塞', queue: '排隊等候', weather: '天候停工', night: '夜間停工', curing: '混凝土養護',
  budget: '預算不足', loading: '裝載中', unloading: '卸貨中', route: '路線受阻', gate: '門禁檢查', waitPump: '等待泵送', formwork: '模板不足', excavator: '等待挖土機', landing: '等待吊料口吊運完成',
};
const SUGGEST: Record<string, string> = {
  noTruck: '挖土機常在等車：租用更多砂石車，或改善基坑出入動線。', noRigger: '吊車常等吊掛手：招募普工。', hoist: '施工電梯排隊嚴重：工人上下樓耗時，可調整優先順序集中作業樓層。',
  noMaterial: '工作面缺料：塔吊是瓶頸時可把移動式吊車指派到 B 棟，分擔吊運。', yardEmpty: '材料場缺料：提高再訂購點或手動訂購。', yardFull: '材料場已滿：用「堆置區」工具新增材料堆置區。',
  noMixer: '預拌車供應不及：縮短混凝土派車間隔。', noPump: '泵浦車忙碌：租用第二台泵浦車可讓多棟同時澆置。', queue: '站點排隊：增設道路或錯開作業。', traffic: '交通壅塞：規劃新的工區道路分流。',
  noCrew: '人力不足：招募對應工種。', formwork: '模板周轉不足：拆模趕不上時可加購模板。', weather: '天候停工：強風時塔吊停機、降雨時暫停澆置。',
};
const STATE_LABEL: Record<string, string> = {
  idle: '待命', travel: '移動中', task: '作業中', digging: '開挖中', loading: '裝載中', hauling: '運土中', dumping: '傾卸中', offsite: '場外運輸', fetching: '出場購土', enRoute: '前往工地', docking: '就位中',
  waitPour: '等待澆置', discharging: '卸料中', washout: '清洗中', leaving: '離場', packing: '收機準備離場', unloading: '卸貨中', setup: '架設中', pumping: '泵送中', waitMixer: '等待預拌車', fold: '收臂',
  forkAlign: '對正貨叉', ripping: '鬆土中', pushing: '推土中', compacting: '壓實中', toPile: '前往土堆', scooping: '鏟裝中', carrying: '搬運中', reposition: '移位中', waitTruck: '等待砂石車', toLoad: '前往裝載點', waitSlot: '等候裝載位',
  ready: '已架設待命', stow: '收車', windHold: '強風停機', toPick: '移往吊點', lowerPick: '下降吊鉤', rigWait: '等待掛鉤', rigging: '掛鉤中', hoist: '起吊', toDrop: '吊運中', lowerDrop: '落鉤',
  release: '卸鉤', clear: '收鉤', arrive: '進場', lunch: '午休', leave: '下班', off: '離場', move: '運行中', doors: '開門上下', climb: '上下樓',
};
const LIFECYCLE: TaskState[] = ['pending', 'assigned', 'travelling', 'preparing', 'executing', 'completing'];
const RENTABLE: MachineKind[] = ['excavator', 'dumpTruck', 'bulldozer', 'loader', 'roller', 'pileRig', 'pump', 'mobileCrane', 'forklift'];
const ICON: Record<string, string> = {
  select: '<path d="M5 3l12 6-5 2-2 5z"/>', road: '<path d="M8 3L5 21M16 3l3 18M12 5v3M12 11v3M12 17v3"/>', pad: '<rect x="4" y="12" width="7" height="7"/><rect x="13" y="12" width="7" height="7"/><rect x="8.5" y="5" width="7" height="7"/>',
  machines: '<path d="M3 17h12v-5H9l-2-4H3z"/><circle cx="6" cy="18" r="2"/><circle cx="13" cy="18" r="2"/><path d="M15 12l5-6 1 1-4 7"/>',
  workers: '<circle cx="12" cy="7" r="3"/><path d="M7 7a5 5 0 0110 0"/><path d="M6 20v-3a4 4 0 014-4h4a4 4 0 014 4v3"/>',
  materials: '<path d="M3 8l9-5 9 5-9 5z"/><path d="M3 8v8l9 5 9-5V8"/>', schedule: '<rect x="3" y="4" width="18" height="17" rx="2"/><path d="M3 9h18M8 2v4M16 2v4M7 13h4M7 17h7"/>',
  bottleneck: '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>', observer: '<circle cx="12" cy="12" r="3"/><path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12z"/>',
  save: '<path d="M5 3h11l3 3v15H5z"/><path d="M8 3v5h7V3M8 21v-6h8v6"/>',
};
const svg = (k: string) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${ICON[k]}</svg>`;
const money = (v: number) => (Math.abs(v) >= 1e6 ? `$${(v / 1e6).toFixed(2)}M` : `$${(v / 1e3).toFixed(1)}k`);
const pct = (v: number) => `${(v * 100).toFixed(1)}%`;
const hm = (min: number) => `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(Math.floor(min % 60)).padStart(2, '0')}`;
const esc = (s: string) => s.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]!));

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
  tool = 'select';
  panel = 'inspect';
  sel: Selection = null;
  padMat: Material = 'rebar';
  observer = false;
  private lastPanel = '';
  private w: World; private r: SceneRenderer; private app: AppCtl;
  private label!: HTMLElement;
  private painting = false;

  constructor(root: HTMLElement, w: World, r: SceneRenderer, app: AppCtl) {
    this.root = root; this.w = w; this.r = r; this.app = app;
    root.innerHTML = `
      <header id="top"><div class="ts"></div><div class="view" id="viewbar"></div></header>
      <div id="legend"></div>
      <nav id="tools">
        ${this.toolBtn('select', '選取 / 檢視 (1)')}${this.toolBtn('road', '規劃施工道路 (2)')}${this.toolBtn('pad', '設置材料堆置區 (3)')}<hr/>
        ${this.toolBtn('machines', '機具租用與部署')}${this.toolBtn('workers', '人力招募')}${this.toolBtn('materials', '材料訂購與物流')}${this.toolBtn('schedule', '施工排程與優先')}${this.toolBtn('bottleneck', '瓶頸分析')}<hr/>
        ${this.toolBtn('observer', '觀察模式 (O / H 隱藏介面)')}${this.toolBtn('save', '存檔 / 讀檔')}
      </nav>
      <aside id="panel"></aside>
      <section id="bottom"><div id="sched"></div><div id="events"></div></section>
      <section id="time"></section>
      <div id="obsbar"></div>
      <div id="toast"></div>
      <div id="label"></div>
      <div id="hovertip"></div>`;
    this.label = root.querySelector('#label')!;
    this.tip = root.querySelector('#hovertip')!;
    root.addEventListener('click', (e) => this.onClick(e), { signal: this.ac.signal });
    root.addEventListener('change', (e) => this.onChange(e), { signal: this.ac.signal });
    root.addEventListener('input', (e) => this.onInput(e), { signal: this.ac.signal });
    window.addEventListener('keydown', (e) => this.onKey(e), { signal: this.ac.signal });
    const canvas = r.renderer.domElement;
    r.rig.onClick = (x, y) => this.canvasClick(x, y);
    canvas.addEventListener('pointermove', (e) => { if (this.painting && this.tool === 'road' && (e.buttons & 1)) this.paintRoad(e.clientX, e.clientY); }, { signal: this.ac.signal });
    canvas.addEventListener('pointerdown', (e) => { if (this.tool === 'road' && e.button === 0) { this.painting = true; this.paintRoad(e.clientX, e.clientY); } }, { signal: this.ac.signal });
    window.addEventListener('pointerup', () => { this.painting = false; }, { signal: this.ac.signal });
    // hover feedback (ring under a worker, pointer cursor, name tag): one pick per animation frame at most
    canvas.addEventListener('pointermove', (e) => {
      this.hoverAt = e.buttons ? null : [e.clientX, e.clientY];
      if (!this.hoverQueued) { this.hoverQueued = true; requestAnimationFrame(() => { this.hoverQueued = false; this.refreshHover(); }); }
    }, { signal: this.ac.signal });
    canvas.addEventListener('pointerleave', () => { this.hoverAt = null; this.refreshHover(); }, { signal: this.ac.signal });
    this.renderObs();
  }
  private tip: HTMLElement;
  private hoverAt: [number, number] | null = null;
  private hoverQueued = false;
  /** Re-pick under the last cursor position (also called periodically, since workers walk away). */
  private refreshHover() {
    const at = this.tool === 'select' && !this.observer ? this.hoverAt : null;
    const s = this.r.hover(at ? at[0] : -1, at ? at[1] : -1);
    const e = s?.type === 'entity' ? this.w.ent(s.id) : undefined;
    const canvas = this.r.renderer.domElement;
    canvas.style.cursor = e ? 'pointer' : '';
    if (!e || !at) { this.tip.style.display = 'none'; return; }
    const t = e.taskId ? this.w.tasks.get(e.taskId) : undefined;
    const what = t ? esc(t.label) : (STATE_LABEL[e.state] ?? e.state);
    const wait = e.wait ? ` · <span class="bad">${WAIT_LABEL[e.wait] ?? e.wait}</span>` : '';
    this.tip.innerHTML = `<b>${esc(e.name)}</b><br>${what}${wait}`;
    this.tip.style.display = 'block';
    this.tip.style.left = `${at[0] + 16}px`; this.tip.style.top = `${at[1] + 14}px`;
  }
  private toolBtn(k: string, tip: string) { return `<button data-tool="${k}" data-tip="${tip}">${svg(k)}</button>`; }

  toast(msg: string) {
    const t = this.root.querySelector('#toast') as HTMLElement;
    t.textContent = msg; t.classList.add('on');
    clearTimeout((t as any)._h); (t as any)._h = setTimeout(() => t.classList.remove('on'), 2200);
  }

  // ------------------------------------------------------------------ events
  private onKey(e: KeyboardEvent) {
    if ((e.target as HTMLElement).tagName === 'INPUT' || (e.target as HTMLElement).tagName === 'SELECT') return;
    const k = e.key.toLowerCase();
    if (k === ' ') { this.app.togglePause(); e.preventDefault(); }
    if (k === 'h') this.root.classList.toggle('hidden');
    if (k === 'o') this.setObserver(!this.observer);
    if (k === '1') this.setTool('select'); if (k === '2') this.setTool('road'); if (k === '3') this.setTool('pad');
    if (k === 'escape') { this.select(null); this.setTool('select'); }
    if (k === 'f' && this.sel?.type === 'entity') this.follow(this.sel.id);
    if (['[', ']'].includes(k)) { const sp = [1, 4, 16, 32, 64]; const i = sp.indexOf(this.app.speed); this.app.setSpeed(sp[Math.max(0, Math.min(sp.length - 1, i + (k === ']' ? 1 : -1)))]); }
    // floor cutaway: hide the floors above to see work on the lower ones
    if (k === ',' || k === '.') this.cutStep(k === '.' ? 1 : -1);
    // display overlays: passability grid (cycles wheeled → tracked → people → off), waypoints of the selection
    if (k === 'g') { const o = this.r.overlay; o.grid = ((o.grid + 1) % GRID_MODES.length) as GridMode; this.toast(o.grid ? `可通行網格：${GRID_MODES[o.grid].label}（G 切換）` : '關閉可通行網格'); }
    if (k === 'p') { const o = this.r.overlay; o.path = !o.path; this.toast(o.path ? '顯示選取車輛 / 工人的路徑點（P）' : '隱藏路徑點'); }
  }
  private cutStep(d: number) {
    const r = this.r, top = 12;
    const cur = r.cutLevel >= 99 ? top + 1 : r.cutLevel;
    const nx = Math.max(0, Math.min(top + 1, cur + d));
    r.cutLevel = nx > top ? 99 : nx;
    this.toast(r.cutLevel >= 99 ? '顯示全部樓層' : `剖視：顯示至 ${r.cutLevel + 1}F（, . 調整）`);
    this.lastPanel = '';
  }
  private setTool(t: string) {
    if (['machines', 'workers', 'materials', 'schedule', 'bottleneck', 'observer', 'save'].includes(t)) {
      if (t === 'observer') { this.panel = this.panel === 'observerPanel' ? 'inspect' : 'observerPanel'; }
      else this.panel = this.panel === t ? 'inspect' : t;
      this.lastPanel = '';
      return;
    }
    this.tool = t;
    this.panel = t === 'select' ? 'inspect' : t;
    this.r.renderer.domElement.className = 'tool-' + t;
    this.lastPanel = '';
  }
  setObserver(on: boolean) {
    this.observer = on;
    this.root.classList.toggle('observer', on);
    this.r.rig.orbit = on ? this.r.rig.orbit : false;
    this.renderObs();
  }
  private follow(id: number) { this.r.rig.follow = () => this.r.entityPos(id); this.toast('攝影機跟隨中（拖曳畫面取消）'); }
  private followHook() {
    const tc = this.w.list.find((e) => e.kind === 'towerCrane');
    if (tc) { this.r.rig.follow = () => this.r.hookPos(tc.id); this.r.rig.focus(tc.x, tc.z, 26); this.toast('跟隨塔吊吊掛作業'); }
  }
  private select(s: Selection) { this.sel = s; this.r.select(s); this.panel = 'inspect'; this.lastPanel = ''; }
  private canvasClick(x: number, y: number) {
    if (this.tool === 'pad') {
      const p = this.r.groundPoint(x, y);
      if (p) this.toast(this.w.addPad(this.padMat, Math.round(p.x * 2) / 2, Math.round(p.z * 2) / 2) ? `已設置${MATERIAL_LABEL[this.padMat]}堆置區` : '此處無法設置（需平坦空地且不在道路上）');
      return;
    }
    if (this.tool === 'road') return;
    this.select(this.r.pick(x, y));
  }
  private paintRoad(x: number, y: number) {
    const p = this.r.groundPoint(x, y); if (!p) return;
    const [i, j] = tileOf(p.x, p.z);
    if (this.w.earth.planRoad(this.w, i, j)) this.toast('已規劃道路格（推土機整平 → 壓路機壓實後開放）');
  }
  private onClick(e: Event) {
    const t = (e.target as HTMLElement).closest('[data-tool],[data-act],[data-speed],[data-b]') as HTMLElement | null;
    if (!t) return;
    if (t.dataset.tool) { this.setTool(t.dataset.tool); return; }
    if (t.dataset.speed) { const s = Number(t.dataset.speed); if (s === 0) this.app.togglePause(); else this.app.setSpeed(s); return; }
    if (t.dataset.b) { this.select({ type: 'building', id: t.dataset.b }); const b = this.w.bmap[t.dataset.b]; const r = b.rect; this.r.rig.focus((r.x0 + r.x1) / 2, (r.z0 + r.z1) / 2, 34); return; }
    const a = t.dataset.act!, v = t.dataset.v ?? '';
    const w = this.w;
    switch (a) {
      case 'close': this.select(null); break;
      case 'follow': if (this.sel?.type === 'entity') this.follow(this.sel.id); break;
      case 'offhire': if (this.sel?.type === 'entity' && w.offHire(this.sel.id)) { this.toast('機具退租離場'); this.select(null); } break;
      case 'offhireKind': { const e2 = w.offHireKind(v); this.toast(e2 ? `${e2.name} 退租：收機後駛離工地` : '沒有可退租的機具'); break; }
      case 'rent': { const e2 = w.deployMachine(v); this.toast(e2 ? `${MACHINE_LABEL[v as MachineKind]} 已調派，正從場外進場` : '預算不足'); break; }
      case 'rosterTrade': this.rosterTrade = v; break;
      // roster row: highlight the person / machine in the scene without leaving the roster
      case 'pick': this.sel = { type: 'entity', id: Number(v) }; this.r.select(this.sel); this.lastPanel = ''; break;
      case 'locate': { const id = Number(v); const p = this.r.entityPos(id); if (p) this.r.rig.focus(p.x, p.z, 16); this.sel = { type: 'entity', id }; this.r.select(this.sel); this.lastPanel = ''; break; }
      case 'dismissId': { const e2 = w.ent(Number(v)); this.toast(e2 && w.dismissWorkerId(e2.id) ? `已解僱 ${e2.name}（放下工作後離場）` : '無法解僱'); break; }
      case 'offhireId': { const e2 = w.ent(Number(v)); this.toast(e2 && w.offHire(e2.id) ? `${e2.name} 退租：收機後駛離工地` : '無法退租'); break; }
      case 'hire': this.toast(w.hireWorker(v as Trade) ? `已招募 ${TRADE_LABEL[v as Trade]}（下一班次進場）` : '預算不足'); break;
      case 'fire': this.toast(w.dismissWorker(v as Trade) ? `已解僱 ${TRADE_LABEL[v as Trade]} 1 名` : '無可解僱人員'); break;
      case 'order': this.toast(w.logistics.order(w, v as Material, DELIVERY_SIZE[v as Material], false) ? `已訂購 ${MATERIAL_LABEL[v as Material]}` : '預算不足'); break;
      case 'toggle': { const s = w.settings as any; s[v] = !s[v]; break; }
      case 'tilt': this.r.tiltOn = !this.r.tiltOn; break;
      case 'orbit': this.r.rig.orbit = !this.r.rig.orbit; break;
      case 'hookcam': this.followHook(); break;
      case 'followsel': if (this.sel?.type === 'entity') this.follow(this.sel.id); else this.toast('先點選一台機具或工人'); break;
      case 'obs': this.setObserver(!this.observer); break;
      case 'hideui': this.root.classList.toggle('hidden'); break;
      case 'timelapse': { const on = this.app.speed < 64; this.app.setSpeed(on ? 64 : 1); this.r.rig.orbit = on; this.toast(on ? '縮時攝影：64× 並自動環繞' : '恢復 1×'); break; }
      case 'focus': { const b = w.bmap[v]; const r = b.rect; this.r.rig.focus((r.x0 + r.x1) / 2, (r.z0 + r.z1) / 2, 30); break; }
      case 'cut': this.r.cutLevel = Number(v); break;
      case 'vzones': this.r.overlay.zones = !this.r.overlay.zones; break;
      case 'vpath': this.r.overlay.path = !this.r.overlay.path; break;
      case 'quality': this.r.setQuality(v as any); break;
      case 'prio': { const [bid, p] = v.split(':'); w.bmap[bid].priority = Number(p); break; }
      case 'padmat': this.padMat = v as Material; break;
      case 'save': this.app.save(); break;
      case 'load': this.app.load(); break;
      case 'reset': this.panel = 'newSite'; this.lastPanel = ''; break;
      case 'newSite': if (confirm(`以「${scenarioById(v).name}」開始新工地？目前進度將遺失（未存檔部分）。`)) this.app.reset(v); break;
      case 'home': this.r.rig.focus(2, 2, 62); this.r.rig.follow = null; break;
    }
    this.lastPanel = '';
    this.renderObs();
  }
  private onChange(e: Event) {
    const t = e.target as HTMLSelectElement;
    if (t.dataset.assign && this.sel?.type === 'entity') { const ent = this.w.ent(this.sel.id); if (ent) { ent.assignZone = t.value; this.toast('已指定作業區域'); } }
    if (t.dataset.reorder) { this.w.settings.reorder[t.dataset.reorder as Material] = Number(t.value) / 100; }
    // top-bar display options: hand the keyboard back (G, P, , and . otherwise go to the focused select)
    if (t.dataset.cut !== undefined && t.tagName === 'SELECT') { this.r.cutLevel = Number(t.value) >= 13 ? 99 : Number(t.value); t.blur(); }
    if (t.dataset.grid !== undefined) { this.r.overlay.grid = Number(t.value) as GridMode; t.blur(); }
    this.lastPanel = '';
  }
  private onInput(e: Event) {
    const t = e.target as HTMLInputElement;
    if (t.dataset.cut !== undefined) { this.r.cutLevel = Number(t.value) >= 13 ? 99 : Number(t.value); }
    if (t.dataset.mix !== undefined) { this.w.settings.concreteInterval = Number(t.value); }
    if (t.dataset.reorder) { this.w.settings.reorder[t.dataset.reorder as Material] = Number(t.value) / 100; }
  }

  // ------------------------------------------------------------------ periodic render
  update() {
    const w = this.w;
    this.renderTop(); this.renderView(); this.renderTime(); this.renderSched(); this.renderEvents();
    const active = document.activeElement;
    const busy = active && active.tagName === 'SELECT' && this.root.querySelector('#panel')!.contains(active);
    if (!busy) this.renderPanel();
    this.renderLabel();
    if (this.hoverAt) this.refreshHover();
    void w;
  }
  private renderTop() {
    const w = this.w;
    const wk = w.workers(); const on = wk.filter((x) => x.onSite).length, busy = wk.filter((x) => x.taskId).length;
    const prog = w.overallProgress();
    const mat = (m: Material) => `<div class="mat"><span class="k">${MATERIAL_LABEL[m]}</span><span class="v mono">${w.inv.yardStock(m).toFixed(0)}<span style="color:var(--fg3)">/${w.inv.yardCap(m)}</span></span></div>`;
    (this.root.querySelector('#top .ts') as HTMLElement).innerHTML = `
      <div class="brand"><i></i>自主工地沙盒</div>
      <div class="stat"><span class="k">預算</span><span class="v mono ${w.inv.budget < 0 ? 'bad' : ''}">${money(w.inv.budget)}</span></div>
      <div class="stat"><span class="k">整體進度</span><span class="v mono">${pct(prog)}</span><div class="prog"><b style="width:${prog * 100}%"></b></div></div>
      <div class="stat"><span class="k">人力 在場 / 作業</span><span class="v mono">${on} / ${busy}</span></div>
      <div class="stat opt"><span class="k">機具</span><span class="v mono">${w.list.filter((e) => e.kind !== 'worker' && e.kind !== 'car' && e.kind !== 'mixer' && e.kind !== 'flatbed' && e.active).length} 台</span></div>
      <div class="stat opt"><span class="k">任務 待指派 / 進行</span><span class="v mono">${w.tasks.countBy((t) => t.state === 'pending')} / ${w.tasks.countBy((t) => t.state !== 'pending')}</span></div>
      <div class="spacer"></div>
      <div class="mats">${MATERIALS.map(mat).join('')}<div class="mat"><span class="k">土方堆</span><span class="v mono">${w.earth.stockVolume(w).toFixed(0)}m³</span></div></div>`;
  }
  private lastView = ''; private lastLegend = '';
  /** Display options in the top bar (floor cutaway, passability grid, zones, waypoints of the selection) and the
   *  legend of what they draw. Rebuilt only when they change, so an open select is never replaced under the cursor. */
  private renderView() {
    const r = this.r, o = r.overlay;
    const cut = r.cutLevel >= 99 ? 99 : r.cutLevel;
    const floors = [`<option value="99" ${cut === 99 ? 'selected' : ''}>全部</option>`, ...Array.from({ length: 13 }, (_, i) => 12 - i).map((k) => `<option value="${k}" ${cut === k ? 'selected' : ''}>${k + 1}F</option>`)].join('');
    const html = `<span class="vk">顯示</span>
      <label class="vsel" title="樓層剖視：隱藏上方樓層以觀看下層施工（鍵盤 , . 逐層調整）"><span>樓層</span><select data-cut="1">${floors}</select></label>
      <label class="vsel" title="可通行網格：1 m 導航格與 4 m 道路格，依可否通行與原因上色（鍵盤 G 切換）"><span>網格</span><select data-grid="1">${GRID_MODES.map((m, i) => `<option value="${i}" ${o.grid === i ? 'selected' : ''}>${m.label}</option>`).join('')}</select></label>
      <button class="vchip ${o.zones ? 'on' : ''}" data-act="vzones" title="各區域的進場（綠）與出場（粉紅）路徑、坑口等候位與佔用數">區域</button>
      <button class="vchip ${o.path ? 'on' : ''}" data-act="vpath" title="選取的車輛或工人接下來的路徑點，以及沿途要取得與交還的鎖（鍵盤 P）">路徑點</button>`;
    const bar = this.root.querySelector('#viewbar') as HTMLElement;
    if (html !== this.lastView && !(document.activeElement?.tagName === 'SELECT' && bar.contains(document.activeElement))) { bar.innerHTML = html; this.lastView = html; }
    // legend
    const sw = (c: number[]) => `<i class="sw" style="background:rgba(${c[0]},${c[1]},${c[2]},${Math.min(1, (c[3] / 255) * 2.4).toFixed(2)})"></i>`;
    const ln = (hex: number) => `<i class="ln" style="background:#${hex.toString(16).padStart(6, '0')}"></i>`;
    const li = (mark: string, text: string) => `<div class="li">${mark}<span>${text}</span></div>`;
    const parts: string[] = [];
    if (o.grid) parts.push(`<h5>可通行網格 · ${GRID_MODES[o.grid].label}</h5>${legendFor(o.grid).map((k) => li(sw(CELL[k].rgba), CELL[k].label)).join('')}`);
    if (o.zones) parts.push(`<h5>區域</h5>${li(ln(0x34d399), '進場路徑')}${li(ln(0xf472b6), '出場路徑')}${li(`<i class="dt" style="background:#facc15"></i>`, '坑口等候位')}${li(`<i class="dt" style="background:#fff"></i>`, '出場後交還通道的位置')}${li(sw([248, 113, 113, 120]), '已被佔用（標籤：佔用 / 容量）')}`);
    if (o.path) {
      const e = this.sel?.type === 'entity' ? this.w.ent(this.sel.id) : undefined;
      const pv = e ? pathOf(this.w, e) : null;
      let body: string;
      if (!e || !pv) body = '<div class="tip">點選一台車輛或一位工人</div>';
      else if (!pv.legs.length) body = `<div class="tip">${esc(e.name)}：目前沒有要走的路徑</div>`;
      else {
        const legs = [...new Set(pv.legs.map((l) => l.kind))] as LegKind[], marks = [...new Set(pv.marks.map((m) => m.kind))] as MarkKind[];
        const ML: Record<MarkKind, string> = { acq: '取得鎖（區域、通道、裝載位）', rel: '交還鎖', gate: '大門門禁停等', level: '換樓層', end: '目的地' };
        body = `<div class="tip">${esc(e.name)}</div>${legs.map((k) => li(ln(LEG[k].color), LEG[k].label)).join('')}${li(`<i class="dt" style="background:#fff"></i>`, '路徑點')}${marks.map((k) => li(`<i class="dt" style="background:#${MARK_COLOR[k].toString(16).padStart(6, '0')}"></i>`, ML[k])).join('')}`;
      }
      parts.push(`<h5>路徑點</h5>${body}`);
    }
    const lg = parts.join('');
    const el = this.root.querySelector('#legend') as HTMLElement;
    if (lg !== this.lastLegend) { el.innerHTML = lg; this.lastLegend = lg; }
    el.style.display = lg ? 'block' : 'none';
  }
  private renderTime() {
    const w = this.w, W = w.weather;
    const wx = { clear: '☀ 晴朗', cloudy: '☁ 多雲', rain: '🌧 降雨', windy: '🌬 強風' }[W.kind];
    const sp = [1, 4, 16, 32, 64];
    (this.root.querySelector('#time') as HTMLElement).innerHTML = `
      <div class="clock"><span class="hm mono">${hm(w.clock.minOfDay)}</span><span class="day">第 ${w.clock.day} 天 · ${w.isWorkTime() ? (w.isLunch() ? '午休' : '施工中') : '收工'}</span></div>
      <div class="wx">${wx} · ${W.temp.toFixed(0)}°C · 風速 ${W.wind.toFixed(1)} m/s${W.wind >= 13 ? ' <span class="badge bad">塔吊停機</span>' : ''}${W.rain > 0.5 ? ' <span class="badge warn">暫停澆置</span>' : ''}</div>
      <div class="speeds"><button data-speed="0" class="${this.app.paused ? 'on' : ''}">${this.app.paused ? '▶' : '❚❚'}</button>${sp.map((s) => `<button data-speed="${s}" class="${!this.app.paused && this.app.speed === s ? 'on' : ''}">${s}×</button>`).join('')}</div>`;
  }
  private phaseColors(b: Building) {
    const w = this.w;
    const cats: [string, (k: string) => boolean, string][] = [
      ['整地開挖', (k) => k === 'prep' || k === 'retainingPile' || k === 'excavate' || k === 'pitCompact' || k === 'pitCompactHand' || k === 'backfill', '#c99467'],
      ['基礎', (k) => k === 'piling' || k === 'pileChip' || k.startsWith('raft') || k.startsWith('blinding') || k === 'gbeamRebar', '#8f8b85'],
      ['結構', (k) => k.startsWith('col') || k.startsWith('slab'), '#f2b11d'],
      ['外牆', (k) => k === 'facade' || k === 'scaffold', '#38d6ff'],
      ['機電裝修', (k) => k === 'mep' || k === 'finish' || k === 'roof', '#57c27a'],
      ['收尾', (k) => k === 'scaffoldDown' || k === 'cleanup', '#b48cf0'],
    ];
    let tot = 0; const parts = cats.map(() => ({ done: 0, all: 0 }));
    for (const id of b.wps) { const wp = w.wps[id]; const n = Math.max(1, wp.items.length); const ci = cats.findIndex((c) => c[1](wp.kind)); if (ci < 0) continue; parts[ci].all += n; parts[ci].done += wp.state === 'done' ? n : wp.done; tot += n; }
    return cats.map((c, i) => `<i style="width:${(parts[i].done / tot) * 100}%;background:${c[2]}" title="${c[0]}"></i>`).join('');
  }
  private renderSched() {
    const w = this.w;
    (this.root.querySelector('#sched') as HTMLElement).innerHTML = w.buildings.map((b) => `
      <div class="bl" data-b="${b.id}"><span class="nm">${esc(b.def.name)}</span><div class="phasebar">${this.phaseColors(b)}</div><span class="ph">${pct(w.construction.progress(w, b))} · ${esc(b.complete ? '已竣工' : b.phase || '—')}</span></div>`).join('');
  }
  private renderEvents() {
    const w = this.w;
    const ev = w.events.slice(-7).reverse();
    (this.root.querySelector('#events') as HTMLElement).innerHTML = ev.map((e) => {
      const tm = 8 * 60 + 40 + e.t; const d = Math.floor(tm / 1440) + w.startDay;   // e.t: game minutes
      return `<div class="ev ${e.kind}"><span class="t mono">D${d} ${hm(tm % 1440)}</span><span>${esc(e.text)}</span></div>`;
    }).join('');
  }
  private renderObs() {
    const r = this.r;
    (this.root.querySelector('#obsbar') as HTMLElement).innerHTML = `
      <button class="btn sm" data-act="obs">離開觀察模式</button><button class="btn sm" data-act="orbit">${r.rig.orbit ? '停止環繞' : '自動環繞'}</button>
      <button class="btn sm" data-act="followsel">跟隨選取</button><button class="btn sm" data-act="hookcam">跟隨吊掛</button><button class="btn sm" data-act="timelapse">縮時攝影</button><button class="btn sm" data-act="hideui">隱藏 (H)</button>`;
    for (const b of this.root.querySelectorAll('#tools button')) b.classList.toggle('on', (b as HTMLElement).dataset.tool === this.tool || (b as HTMLElement).dataset.tool === this.panel || ((b as HTMLElement).dataset.tool === 'observer' && this.panel === 'observerPanel'));
  }
  private renderLabel() {
    const s = this.sel;
    if (!s || s.type !== 'entity' || this.observer) { this.label.style.display = 'none'; return; }
    const e = this.w.ent(s.id); if (!e || !e.active) { this.label.style.display = 'none'; return; }
    const v = new THREE.Vector3(e.x, e.y + (e.kind === 'worker' ? 2.2 : e.kind === 'towerCrane' ? 62 : 4.5), e.z).project(this.r.rig.cam);
    const c = this.r.renderer.domElement;
    this.label.style.display = 'block';
    this.label.style.left = `${((v.x + 1) / 2) * c.clientWidth}px`; this.label.style.top = `${((1 - v.y) / 2) * c.clientHeight}px`;
    this.label.textContent = e.name;
  }

  // ------------------------------------------------------------------ panels
  private renderPanel() {
    let html = '';
    switch (this.panel) {
      case 'inspect': html = this.inspectHtml(); break;
      case 'machines': html = this.machinesHtml(); break;
      case 'workers': html = this.workersHtml(); break;
      case 'materials': html = this.materialsHtml(); break;
      case 'schedule': html = this.scheduleHtml(); break;
      case 'bottleneck': html = this.bottleneckHtml(); break;
      case 'observerPanel': html = this.observerHtml(); break;
      case 'save': html = this.saveHtml(); break;
      case 'newSite': html = this.newSiteHtml(); break;
      case 'road': html = this.head('規劃施工道路', '點擊或拖曳以規劃 4m 道路格') + `<div class="sec"><div class="tip">道路需經過<b>推土機整平</b>與<b>壓路機壓實</b>後才開放通行。每格 $1.4k。新道路可分流車流、縮短運距，緩解站點排隊與交通壅塞。</div><div class="row"><span class="k">施工中的道路格</span><span class="v mono">${this.w.earth.roadQueue.length}</span></div><div class="btns"><button class="btn" data-tool="select">完成</button></div></div>`; break;
      case 'pad': html = this.head('設置材料堆置區', '點擊地面放置 · 每處 $2.5k') + `<div class="sec"><h4>材料種類</h4><div class="seg">${MATERIALS.map((m) => `<button data-act="padmat" data-v="${m}" class="${this.padMat === m ? 'on' : ''}">${MATERIAL_LABEL[m]}</button>`).join('')}</div><div class="tip" style="margin-top:8px">堆置區需在平坦空地、不可壓在道路上。新堆置區會增加材料場容量，並需在塔吊或堆高機可及範圍內才能有效周轉。</div><div class="btns"><button class="btn" data-tool="select">完成</button></div></div>`; break;
    }
    const p = this.root.querySelector('#panel') as HTMLElement;
    if (html !== this.lastPanel) { p.innerHTML = html; this.lastPanel = html; }
    p.style.display = html && !this.observer ? 'block' : 'none';
  }
  private head(title: string, sub = '') { return `<div class="ph"><div><h3>${title}</h3><div class="sub">${sub}</div></div><button class="x" data-act="close">✕</button></div>`; }

  private inspectHtml(): string {
    const w = this.w, s = this.sel;
    if (!s) return this.overviewHtml();
    if (s.type === 'building') return this.buildingHtml(w.bmap[s.id]);
    if (s.type === 'entity') {
      const e = w.ent(s.id);
      if (!e) { this.sel = null; return this.overviewHtml(); }
      const t = e.taskId ? w.tasks.get(e.taskId) : undefined;
      const isW = e.kind === 'worker';
      const wk = e as Worker;
      const kindLabel = isW ? TRADE_LABEL[wk.trade] : MACHINE_LABEL[e.kind as MachineKind];
      let h = this.head(esc(e.name), kindLabel);
      h += `<div class="sec"><div class="row"><span class="k">狀態</span><span class="v"><span class="badge ${e.wait ? 'warn' : t ? 'ok' : ''}">${STATE_LABEL[e.state] ?? e.state}</span></span></div>`;
      if (e.wait) h += `<div class="row"><span class="k">等待原因</span><span class="v"><span class="badge bad">${WAIT_LABEL[e.wait] ?? e.wait}</span></span></div>`;
      if (isW) {
        const loc = wk.mode === 'b' ? `${wk.bId}棟 ${w.construction.levelName(w.bmap[wk.bId], wk.level)}` : '地面';
        h += `<div class="row"><span class="k">位置</span><span class="v">${loc}</span></div>`;
        if (wk.carry) h += `<div class="row"><span class="k">搬運</span><span class="v">${wk.carry === 'scaffold' ? '外架' : wk.carry === 'lagging' ? '擋土橫板' : MATERIAL_LABEL[wk.carry as Material] ?? wk.carry}</span></div>`;
        h += `<div class="row"><span class="k">熟練度</span><span class="v mono">${(wk.skill * 100).toFixed(0)}%</span></div><div class="row"><span class="k">日薪</span><span class="v mono">$${WAGE_PER_DAY[wk.trade]}</span></div>`;
      } else {
        h += `<div class="row"><span class="k">速度</span><span class="v mono">${(e.speed * 3.6).toFixed(1)} km/h</span></div>`;
        if (e.kind === 'dumpTruck') h += `<div class="row"><span class="k">載土量</span><span class="v mono">${((e as any).load ?? 0).toFixed(1)} / 12 m³</span></div>`;
        if (e.kind === 'mixer') h += `<div class="row"><span class="k">混凝土</span><span class="v mono">${((e as any).load ?? 0).toFixed(1)} m³</span></div>`;
        if (e.kind === 'flatbed') h += `<div class="row"><span class="k">貨物</span><span class="v">${MATERIAL_LABEL[(e as any).mat as Material]} ${((e as any).units ?? 0).toFixed(0)} ${MATERIAL_UNIT[(e as any).mat as Material]}</span></div>`;
        if (e.kind === 'excavator') h += `<div class="row"><span class="k">鏟斗</span><span class="v mono">${(((e as any).fill ?? 0) * 100).toFixed(0)}%</span></div>`;
        if (e.kind === 'hoist') h += `<div class="row"><span class="k">乘員 / 等候</span><span class="v mono">${(e as any).riders.length} / ${(e as any).reqs.length}</span></div>`;
        if (RENTABLE.includes(e.kind as MachineKind) || e.kind === 'towerCrane') {
          const opts = [['', '自動調度'], ['A', 'A棟'], ['B', 'B棟'], ['C', 'C棟'], ['D', 'D棟']];
          h += `<div class="row"><span class="k">作業區域</span><span class="v"><select data-assign="1">${opts.map(([v, l]) => `<option value="${v}" ${e.assignZone === v ? 'selected' : ''}>${l}</option>`).join('')}</select></span></div>`;
          if (e.kind === 'mobileCrane') h += `<div class="tip">指定 B 棟：吊車移至 B 棟旁架設，並由堆高機將材料轉運到轉運區，分擔塔吊。</div>`;
        }
        if (MACHINE_RENT[e.kind as MachineKind]) h += `<div class="row"><span class="k">租金</span><span class="v mono">$${MACHINE_RENT[e.kind as MachineKind]}/時</span></div>`;
      }
      h += `</div>`;
      if (t) {
        const si = LIFECYCLE.indexOf(t.state);
        h += `<div class="sec"><h4>目前任務 · ${TASK_LABEL[t.type]}</h4><div style="font-weight:500">${esc(t.label)}</div>
          <div class="lifecycle">${LIFECYCLE.map((_, i) => `<span class="${i < si ? 'on' : i === si ? 'cur' : ''}"></span>`).join('')}</div>
          <div class="lc-labels"><span>待指派</span><span>指派</span><span>前往</span><span>準備</span><span>執行</span><span>收尾</span></div>
          <div class="row"><span class="k">階段</span><span class="v"><span class="badge info">${TASK_STATE_LABEL[t.state]}</span></span></div>
          ${t.wait ? `<div class="row"><span class="k">任務等待</span><span class="v"><span class="badge bad">${WAIT_LABEL[t.wait] ?? t.wait}</span></span></div>` : ''}</div>`;
      } else h += `<div class="sec"><h4>目前任務</h4><div class="tip">無 — ${isW ? '待命中，任務系統會自動指派可執行的工作。' : '待命中，有符合條件的任務時會自動派工。'}</div></div>`;
      h += `<div class="sec"><div class="btns"><button class="btn" data-act="follow">跟隨 (F)</button>${RENTABLE.includes(e.kind as MachineKind) ? '<button class="btn" data-act="offhire">退租</button>' : ''}</div></div>`;
      return h;
    }
    return this.overviewHtml();
  }
  private overviewHtml(): string {
    const w = this.w;
    let h = this.head('工地總覽', '點選工人、機具或建築查看即時狀態');
    h += `<div class="sec"><h4>各棟進度</h4>${w.buildings.map((b) => `<div class="row" data-b="${b.id}" style="cursor:pointer"><span class="k">${esc(b.def.name)}</span><span class="v mono">${pct(w.construction.progress(w, b))}</span></div><div class="bar"><b style="width:${w.construction.progress(w, b) * 100}%"></b></div>`).join('')}</div>`;
    const wt = w.stats.recentWaits(); const top = Object.entries(wt).filter(([k]) => k !== 'loading' && k !== 'unloading').sort((a, b) => b[1] - a[1]).slice(0, 3);
    h += `<div class="sec"><h4>目前主要瓶頸（近 12 小時）</h4>${top.length ? top.map(([k, v]) => `<div class="row"><span class="k">${WAIT_LABEL[k] ?? k}</span><span class="v mono">${(v / 60).toFixed(1)} 工時</span></div>`).join('') : '<div class="tip">暫無明顯瓶頸</div>'}${top[0] && SUGGEST[top[0][0]] ? `<div class="hint">${SUGGEST[top[0][0]]}</div>` : ''}</div>`;
    const sp = w.inv.spent;
    h += `<div class="sec"><h4>財務</h4><div class="row"><span class="k">工程款收入</span><span class="v mono">${money(w.inv.earned)}</span></div>${['wage', 'rent', 'material', 'concrete', 'dump', 'soil'].map((k) => `<div class="row"><span class="k">${({ wage: '工資', rent: '機具租金', material: '材料', concrete: '混凝土', dump: '土方棄置', soil: '回填購土' } as any)[k]}</span><span class="v mono">-${money(sp[k] ?? 0)}</span></div>`).join('')}</div>`;
    h += `<div class="sec"><div class="tip">操作：左鍵拖曳平移、右鍵拖曳旋轉、滾輪縮放、WASD/QE 鍵盤控制；空白鍵暫停；[ ] 調整速度；O 觀察模式；H 隱藏介面；, . 樓層剖視；G 可通行網格；P 選取對象的路徑點（顯示選項在頂端列）。</div><div class="btns"><button class="btn" data-act="home">回到全景</button></div></div>`;
    return h;
  }
  private buildingHtml(b: Building): string {
    const w = this.w;
    let h = this.head(esc(b.def.name), `${b.def.floors} 層${b.def.basements ? ` · 地下 ${b.def.basements} 層` : ''} · ${b.phase || ''}`);
    h += `<div class="sec"><div class="row"><span class="k">完成度</span><span class="v mono">${pct(w.construction.progress(w, b))}</span></div><div class="bar"><b style="width:${w.construction.progress(w, b) * 100}%"></b></div>
      <div class="row" style="margin-top:6px"><span class="k">施工優先</span><span class="v"><span class="seg">${['低', '中', '高'].map((l, i) => `<button data-act="prio" data-v="${b.id}:${i}" class="${b.priority === i ? 'on' : ''}">${l}</button>`).join('')}</span></span></div>
      <div class="btns"><button class="btn sm" data-act="focus" data-v="${b.id}">聚焦此棟</button></div></div>`;
    // per storey table
    const rows: string[] = [];
    for (let k = b.top; k >= b.base + 1; k--) {
      const els = b.elems.filter((e) => e.lv === k || ((e.t === 'slab' || e.t === 'beam') && e.lv === k));
      const frac = (pred: (e: typeof els[0]) => boolean, f: number) => { const a = els.filter(pred); return a.length ? a.filter((e) => e.st & f).length / a.length : -1; };
      const st = frac((e) => e.t === 'col' || e.t === 'slab' || e.t === 'wall' || e.t === 'beam', F.CONC);
      const fa = frac((e) => e.t === 'facade', F.DONE), me = frac((e) => e.t === 'fit', F.MEP), fi = frac((e) => e.t === 'fit', F.DONE);
      const cell = (v: number, c: string) => v < 0 ? '<td class="n" style="color:var(--fg3)">—</td>' : `<td><div class="bar ${c}"><b style="width:${v * 100}%"></b></div></td>`;
      rows.push(`<tr><td>${k <= 0 ? 'B' + (1 - k) : k + 'F'}</td>${cell(st, '')}${cell(fa, 'b')}${cell(me, 'g')}${cell(fi, 'g')}</tr>`);
    }
    h += `<div class="sec"><h4>各樓層施工進度</h4><table class="t"><tr><th>樓層</th><th>結構</th><th>外牆</th><th>機電</th><th>裝修</th></tr>${rows.join('')}</table></div>`;
    const act = b.wps.map((id) => w.wps[id]).filter((x) => x.state === 'active' || x.state === 'ready');
    h += `<div class="sec"><h4>進行中的工作包</h4>${act.slice(0, 10).map((x) => `<div class="row"><span class="k">${WPS[x.kind].label} <span style="color:var(--fg3)">${w.construction.levelName(b, WPS[x.kind].stand(x.lv, b.base, b.top))}${b.def.zones > 1 ? ` ${x.zn + 1}區` : ''}</span></span><span class="v">${x.items.length ? `<span class="mono">${x.done}/${x.items.length}</span> ` : ''}${x.block ? `<span class="badge bad">${WAIT_LABEL[x.block] ?? x.block}</span>` : '<span class="badge ok">進行</span>'}</span></div>`).join('') || '<div class="tip">無</div>'}</div>`;
    return h;
  }
  private machinesHtml(): string {
    const w = this.w;
    let h = this.head('機具租用與部署', `新機具從場外進場並自動加入調度 · 最短租期 ${MIN_RENT_MIN / 60} 小時（預付）`);
    const minRent = (k: MachineKind) => (((MACHINE_RENT[k] ?? 0) * MIN_RENT_MIN) / 60).toFixed(0);
    const rows = RENTABLE.map((k) => {
      const all = w.list.filter((e) => e.kind === k && !e.removed);
      const away = all.filter((e) => (e as Vehicle).leaving).length, here = all.length - away;
      return `<tr><td>${MACHINE_LABEL[k]}</td><td class="n mono">${here}${away ? `<span class="tip"> (離場 ${away})</span>` : ''}</td><td class="n mono">$${MACHINE_RENT[k]}</td><td class="n"><button class="btn sm" data-act="rent" data-v="${k}" title="進場費 $${MACHINE_DEPLOY_FEE[k]} ＋ 最短租期預付 $${minRent(k)}">租用</button> <button class="btn sm" data-act="offhireKind" data-v="${k}" ${here ? '' : 'disabled'} title="優先退租閒置的一台：收機後駛離工地">退租</button></td></tr>`;
    }).join('');
    h += `<div class="sec"><table class="t"><tr><th>機具</th><th>在場</th><th>租金/時</th><th></th></tr>${rows}</table>
      <div class="tip" style="margin-top:6px">預拌車與材料運輸車由供應商派遣，依訂單與澆置排程自動進場。塔式起重機與施工電梯為固定設備。</div></div>`;
    h += this.rosterMachinesHtml();
    const util = w.stats.util;
    h += `<div class="sec"><h4>機具利用率（累計）</h4>${Object.entries(util).filter(([k]) => k !== 'worker').map(([k, u]) => { const t = u.work + u.wait + u.idle || 1; return `<div class="wait-row"><span>${MACHINE_LABEL[k as MachineKind] ?? k}</span><div class="bar" style="display:flex"><b style="width:${(u.work / t) * 100}%;background:var(--ok)"></b><b style="width:${(u.wait / t) * 100}%;background:var(--bad)"></b></div><span class="mono">${((u.work / t) * 100).toFixed(0)}%</span></div>`; }).join('')}<div class="tip">綠：作業 · 紅：等待</div></div>`;
    return h;
  }
  /** Where an entity is, in words. */
  private whereOf(e: Entity): string {
    if (e.kind === 'worker') { const wk = e as Worker; return !wk.onSite ? '場外' : wk.inHoist ? '施工電梯內' : wk.mode === 'b' ? `${wk.bId}棟 ${this.w.construction.levelName(this.w.bmap[wk.bId], wk.level)}` : '地面'; }
    if (e.kind === 'towerCrane') return '固定：塔吊基座';
    if (e.kind === 'hoist') return `固定：${(e as unknown as { b: string }).b}棟外側`;
    const v = e as Vehicle;
    return v.offsite ? '場外' : v.zoneId ? (zoneById.get(v.zoneId)?.label ?? v.zoneId) : '行駛中';
  }
  /** What an entity is doing, in words (task label, else state), plus its wait reason. */
  private doingOf(e: Entity): string {
    const t = e.taskId ? this.w.tasks.get(e.taskId) : undefined;
    const what = t ? esc(t.label) : (STATE_LABEL[e.state] ?? e.state);
    return e.wait ? `${what} · <span class="badge bad">${WAIT_LABEL[e.wait] ?? e.wait}</span>` : what;
  }
  /** Personnel roster: every worker with status, place and per-person actions. */
  private rosterWorkersHtml(): string {
    const all = this.w.workers().filter((x) => !this.rosterTrade || x.trade === this.rosterTrade);
    const chips = [['', '全部'], ...TRADES.map((t) => [t, TRADE_LABEL[t]])].map(([k, l]) => `<button data-act="rosterTrade" data-v="${k}" class="${this.rosterTrade === k ? 'on' : ''}">${l}</button>`).join('');
    const rows = all.sort((a, b) => a.trade.localeCompare(b.trade) || a.id - b.id).map((x) => {
      const tag = x.dismissed ? '<span class="badge warn">離場中</span> ' : !x.onSite ? '<span class="badge">未到場</span> ' : '';
      return `<div class="roster ${this.sel?.type === 'entity' && this.sel.id === x.id ? 'on' : ''}" data-act="pick" data-v="${x.id}"><div class="rn"><b>${esc(x.name)}</b><span class="sub">${this.whereOf(x)}</span></div><div class="rd">${tag}${this.doingOf(x)}</div><div class="rb"><button class="btn sm" data-act="locate" data-v="${x.id}" title="鏡頭移到此人">定位</button>${x.dismissed ? '' : ` <button class="btn sm" data-act="dismissId" data-v="${x.id}" title="解僱：放下工作後走出工地">解僱</button>`}</div></div>`;
    }).join('');
    return `<div class="sec"><h4>人員名冊（${all.length}）</h4><div class="seg wrap">${chips}</div>${rows || '<div class="tip">沒有人員</div>'}</div>`;
  }
  /** Machine roster: every machine on site with status, hire time and per-machine actions. */
  private rosterMachinesHtml(): string {
    const w = this.w;
    const list = w.list.filter((e) => !e.removed && (RENTABLE.includes(e.kind as MachineKind) || e.kind === 'towerCrane' || e.kind === 'hoist')) as Vehicle[];
    const rows = list.map((v) => {
      const rentable = RENTABLE.includes(v.kind as MachineKind);
      const min = rentable && v.rentFrom && w.gm < v.rentFrom ? `<span class="badge">最短租期剩 ${((v.rentFrom - w.gm) / 60).toFixed(1)}h</span> ` : '';
      const tag = v.leaving ? '<span class="badge warn">退租離場中</span> ' : !rentable ? '<span class="badge">固定設備</span> ' : '';
      return `<div class="roster ${this.sel?.type === 'entity' && this.sel.id === v.id ? 'on' : ''}" data-act="pick" data-v="${v.id}"><div class="rn"><b>${esc(v.name)}</b><span class="sub">${this.whereOf(v)}</span></div><div class="rd">${tag}${min}${this.doingOf(v)}</div><div class="rb"><button class="btn sm" data-act="locate" data-v="${v.id}">定位</button>${rentable && !v.leaving ? ` <button class="btn sm" data-act="offhireId" data-v="${v.id}" title="收機後駛離工地（最短租期已預付）">退租</button>` : ''}</div></div>`;
    }).join('');
    return `<div class="sec"><h4>機具名冊（${list.length}）</h4>${rows}</div>`;
  }
  private rosterTrade = '';
  private workersHtml(): string {
    const w = this.w;
    let h = this.head('人力配置', `招募費 $${RECRUIT_FEE} / 人 · 日薪制（進場當天計薪）`);
    h += `<div class="sec"><table class="t"><tr><th>工種</th><th>人數</th><th>作業中</th><th>日薪</th><th></th></tr>${TRADES.map((t) => { const ws = w.workers().filter((x) => x.trade === t && !x.dismissed); return `<tr><td>${TRADE_LABEL[t]}</td><td class="n mono">${ws.length}</td><td class="n mono">${ws.filter((x) => x.taskId).length}</td><td class="n mono">$${WAGE_PER_DAY[t]}</td><td class="n"><button class="btn sm" data-act="hire" data-v="${t}" title="招募 1 名（下一班次從工地出入口進場）">＋</button> <button class="btn sm" data-act="fire" data-v="${t}" title="解僱 1 名（優先無工作者；放下工作後走出工地）">－</button></td></tr>`; }).join('')}</table></div>`;
    h += this.rosterWorkersHtml();
    const backlog = (t: Trade) => w.tasks.countBy((x) => x.state === 'pending' && x.trade === t);
    h += `<div class="sec"><h4>待指派工作（依工種）</h4>${TRADES.map((t) => `<div class="row"><span class="k">${TRADE_LABEL[t]}</span><span class="v mono">${backlog(t)}</span></div>`).join('')}<div class="tip">待指派工作多、且該工種作業中比例高時，增聘人力可提升速度。普工兼任吊掛手與搬運。</div></div>`;
    return h;
  }
  private materialsHtml(): string {
    const w = this.w;
    let h = this.head('材料與物流', '材料場庫存、在途與自動補貨');
    h += `<div class="sec"><div class="chk" data-act="toggle" data-v="autoProcure"><span>自動採購補貨</span><span class="switch ${w.settings.autoProcure ? 'on' : ''}"></span></div></div>`;
    h += `<div class="sec"><table class="t"><tr><th>材料</th><th>場內</th><th>在途</th><th>補貨點</th><th></th></tr>${MATERIALS.map((m) => `<tr><td>${MATERIAL_LABEL[m]}</td><td class="n mono">${w.inv.yardStock(m).toFixed(0)}/${w.inv.yardCap(m)}</td><td class="n mono">${w.inv.inTransit(m).toFixed(0)}</td><td><input type="range" min="0" max="90" step="5" value="${Math.round(w.settings.reorder[m] * 100)}" data-reorder="${m}" style="width:64px"></td><td class="n"><button class="btn sm" data-act="order" data-v="${m}" title="${DELIVERY_SIZE[m]}${MATERIAL_UNIT[m]} · $${(MATERIAL_COST[m] * DELIVERY_SIZE[m] / 1000).toFixed(1)}k">訂購</button></td></tr>`).join('')}</table></div>`;
    const onFloors = (m: Material) => Object.values(w.inv.stores).filter((s) => s.kind === 'stage').reduce((a, s) => a + s.stock[m], 0);
    h += `<div class="sec"><h4>樓層工作面存量</h4>${MATERIALS.map((m) => `<div class="row"><span class="k">${MATERIAL_LABEL[m]}</span><span class="v mono">${onFloors(m).toFixed(1)} ${MATERIAL_UNIT[m]}</span></div>`).join('')}</div>`;
    h += `<div class="sec"><h4>混凝土供應</h4><div class="row"><span class="k">派車間隔</span><span class="v"><input type="range" min="10" max="60" step="2" value="${w.settings.concreteInterval}" data-mix="1"> <span class="mono">${w.settings.concreteInterval} 分</span></span></div>
      <div class="row"><span class="k">累計澆置</span><span class="v mono">${(w.stats.sums.concrete ?? 0).toFixed(0)} m³ · ${w.stats.n('mixers')} 車次</span></div>
      <div class="chk" data-act="toggle" data-v="haulOffsite"><span>開挖土方全部外運（回填時購土）</span><span class="switch ${w.settings.haulOffsite ? 'on' : ''}"></span></div></div>`;
    h += `<div class="sec"><h4>物流統計</h4><div class="row"><span class="k">吊運次數</span><span class="v mono">${w.stats.n('lifts')}</span></div><div class="row"><span class="k">堆高機搬運</span><span class="v mono">${w.stats.n('forkMoves')}</span></div><div class="row"><span class="k">土方車次（場內/外運/購土）</span><span class="v mono">${w.stats.n('loadsOn')} / ${w.stats.n('loadsOff')} / ${w.stats.n('loadsIn')}</span></div><div class="row"><span class="k">開挖量</span><span class="v mono">${(w.stats.sums.dug ?? 0).toFixed(0)} m³</span></div></div>`;
    return h;
  }
  private scheduleHtml(): string {
    const w = this.w;
    let h = this.head('施工排程與政策', '調整優先順序與作業政策');
    h += `<div class="sec"><h4>建築優先順序</h4>${w.buildings.map((b) => `<div class="row"><span class="k">${esc(b.def.name)}</span><span class="v"><span class="seg">${['低', '中', '高'].map((l, i) => `<button data-act="prio" data-v="${b.id}:${i}" class="${b.priority === i ? 'on' : ''}">${l}</button>`).join('')}</span></span></div>`).join('')}<div class="tip">優先順序影響工人與吊車派工、材料吊運順序與泵浦車調度。</div></div>`;
    h += `<div class="sec"><h4>作業政策</h4>
      <div class="chk" data-act="toggle" data-v="nightShift"><span>夜間施工（加班費 ×1.5）</span><span class="switch ${w.settings.nightShift ? 'on' : ''}"></span></div>
      <div class="chk" data-act="toggle" data-v="nightSkip"><span>收工時段自動快轉</span><span class="switch ${w.settings.nightSkip ? 'on' : ''}"></span></div></div>`;
    const upcoming = w.buildings.flatMap((b) => b.wps.map((id) => w.wps[id]).filter((x) => x.state === 'locked' && x.deps.every((d) => w.wps[d].state !== 'locked')).slice(0, 2).map((x) => `${b.id}棟 ${WPS[x.kind].label} ${w.construction.levelName(b, WPS[x.kind].stand(x.lv, b.base, b.top))}`));
    h += `<div class="sec"><h4>即將開始（前置作業進行中）</h4>${upcoming.map((u) => `<div class="row"><span class="k">${u}</span></div>`).join('') || '<div class="tip">—</div>'}</div>`;
    return h;
  }
  private bottleneckHtml(): string {
    const w = this.w;
    let h = this.head('瓶頸分析', '近 12 小時各類等待時間（工時）');
    const wt = Object.entries(w.stats.recentWaits()).filter(([k]) => k !== 'loading' && k !== 'unloading').sort((a, b) => b[1] - a[1]);
    const max = wt[0]?.[1] ?? 1;
    h += `<div class="sec">${wt.slice(0, 10).map(([k, v]) => `<div class="wait-row"><span>${WAIT_LABEL[k] ?? k}</span><div class="bar r"><b style="width:${(v / max) * 100}%"></b></div><span class="mono">${(v / 60).toFixed(1)}</span></div>`).join('') || '<div class="tip">尚無資料</div>'}</div>`;
    const blocks: Record<string, string[]> = {};
    for (const b of w.buildings) for (const id of b.wps) { const x = w.wps[id]; if ((x.state === 'active' || x.state === 'ready') && x.block) (blocks[x.block] ??= []).push(`${b.id} ${WPS[x.kind].label}`); }
    h += `<div class="sec"><h4>受阻的工作包</h4>${Object.entries(blocks).map(([k, v]) => `<div class="row"><span class="k"><span class="badge bad">${WAIT_LABEL[k] ?? k}</span></span><span class="v" style="font-size:11px;color:var(--fg2)">${v.slice(0, 3).join('、')}${v.length > 3 ? ` 等 ${v.length} 項` : ''}</span></div>`).join('') || '<div class="tip">無</div>'}</div>`;
    const sugg = wt.slice(0, 3).map(([k]) => SUGGEST[k]).filter(Boolean);
    if (sugg.length) h += `<div class="sec"><h4>改善建議</h4>${sugg.map((s) => `<div class="hint">${s}</div>`).join('')}</div>`;
    h += `<div class="sec"><h4>交通</h4><div class="row"><span class="k">壅塞化解次數</span><span class="v mono">${w.stats.n('deadlock')}</span></div><div class="row"><span class="k">場內車輛</span><span class="v mono">${w.list.filter((e) => e.kind !== 'worker' && e.kind !== 'car' && e.active && (e as any).speed !== undefined).length}</span></div></div>`;
    return h;
  }
  private observerHtml(): string {
    const r = this.r;
    let h = this.head('觀察模式', '不影響底層模擬');
    h += `<div class="sec"><div class="btns"><button class="btn pri" data-act="obs">進入觀察模式</button><button class="btn" data-act="hideui">隱藏介面 (H)</button></div></div>
      <div class="sec"><h4>攝影機</h4>
        <div class="chk" data-act="orbit"><span>自動緩慢環繞</span><span class="switch ${r.rig.orbit ? 'on' : ''}"></span></div>
        <div class="btns"><button class="btn sm" data-act="followsel">跟隨選取對象</button><button class="btn sm" data-act="hookcam">跟隨吊掛作業</button><button class="btn sm" data-act="home">全景</button></div>
        <div class="btns">${this.w.buildings.map((b) => `<button class="btn sm" data-act="focus" data-v="${b.id}">聚焦 ${b.id}棟</button>`).join('')}</div></div>
      <div class="sec"><h4>縮時攝影</h4><div class="btns"><button class="btn" data-act="timelapse">${this.app.speed >= 64 ? '停止縮時' : '開始縮時（64× + 環繞）'}</button></div></div>
      <div class="sec"><h4>畫面</h4><div class="chk" data-act="tilt"><span>微縮景深（移軸）</span><span class="switch ${r.tiltOn ? 'on' : ''}"></span></div>
        <div class="row"><span class="k">畫質</span><span class="v"><span class="seg">${(['high', 'medium', 'low'] as const).map((q) => `<button data-act="quality" data-v="${q}" class="${r.quality === q ? 'on' : ''}">${{ high: '高', medium: '中', low: '低' }[q]}</button>`).join('')}</span></span></div></div>`;
    return h;
  }
  /** Scenario picker for a new site. */
  private newSiteHtml(): string {
    return this.head('新工地', '選擇起始場景與進度') + SCENARIOS.map((s) => `<div class="sec"><h4>${s.name}</h4><div class="tip">${s.desc}</div><div class="btns"><button class="btn pri" data-act="newSite" data-v="${s.id}">開工</button></div></div>`).join('') + `<div class="sec"><div class="btns"><button class="btn" data-tool="save">返回</button></div></div>`;
  }
  private saveHtml(): string {
    let has = false; try { has = !!localStorage.getItem('cstr-save'); } catch { /* ignore */ }
    return this.head('存檔 / 讀檔', '世界狀態序列化') + `<div class="sec"><div class="btns"><button class="btn pri" data-act="save">存檔</button><button class="btn" data-act="load" ${has ? '' : 'disabled'}>讀取存檔</button><button class="btn" data-act="reset">新工地</button></div><div class="tip" style="margin-top:8px">存檔包含地形、建築構件、工人與機具狀態、任務、庫存與交通鎖，載入後模擬可完整續行（決定性排程）。</div></div>`;
  }
}
