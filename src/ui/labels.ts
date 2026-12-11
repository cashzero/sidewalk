// Source labels and display formatters shared by the UI.
import { getLanguage, t as tr } from '../i18n/index.ts';
import type { TaskState } from '../sim/tasks.ts';

export const WAIT_LABEL: Record<string, string> = {
  noTruck: '等待砂石車', noPump: '等待泵浦車', noMixer: '等待預拌車', noCrew: '人力不足', noMaterial: '工作面缺料', yardEmpty: '材料場缺料', yardFull: '材料場已滿',
  craneBusy: '等待吊車', noRigger: '等待吊掛手', hoist: '等待施工電梯', elevator: '等待建物電梯', traffic: '交通壅塞', queue: '排隊等候', weather: '天候停工', night: '夜間停工', curing: '混凝土養護',
  loading: '裝載中', unloading: '卸貨中', route: '路線受阻', plan: '規劃路線中', gate: '門禁檢查', gateway: '大門轉彎：等前一台轉完，或街上車流讓出空檔', junction: '場內路口：等前一台通過，或路口另一側讓出停車空間', waitPump: '等待泵送', formwork: '模板不足', excavator: '等待挖土機', landing: '等待吊料口吊運完成',
  deckClear: '澆置面清空中：剩料移出後才開始澆置',
  noSoil: '土堆無土可鏟，等候購土進場', standTaken: '作業站位被其他車輛佔用，等它移開', lagging: '擋土橫板還沒裝到開挖深度，等候普工安裝', boxed: '四周都是挖開的陡坎，找不到能開下去的路；等滿 60 秒後慢慢爬下 1.5 m 以內的坎',
  stockFull: '堆置區坡腳沒有卸土位，等裝載機鏟走或推土機推上堆',
  goRound: '場外繞行：在路上排隊時擋到要通過的車，先開出工地繞一圈，回來再排',
  // tower crane works (docs/TOWER_CRANE.md): the crane's own waits and why lifts are not dispatched to it
  craneParts: '等候塔吊零件運到', craneCrew: '等候塔吊安裝隊', craneBreak: '安裝隊休息中', craneOp: '塔吊作業停吊',
  craneLow: '塔吊高度不足，等候頂升', craneDown: '塔吊未組立', overload: '超出額定起重量',
  erectMc: '等候移動式吊車進場就位', found: '塔吊基礎施工中', erect: '塔吊組立中',
  climb: '塔吊內爬作業中', needSlab: '需等上層樓板澆置並養護達標', crane: '等候塔吊爬離此樓層開口',
  lower: '塔吊降節中', untie: '附著拆除中', dismantle: '塔吊拆除中', haul: '等候零件清運板車',
};
export const STATE_LABEL: Record<string, string> = {
  idle: '待命', travel: '移動中', task: '作業中', digging: '開挖中', loading: '裝載中', hauling: '運土中', dumping: '傾卸中', offsite: '場外運輸', offsiteWait: '場外等候', fetching: '出場購土', enRoute: '前往工地', docking: '就位中',
  waitPour: '等待澆置', discharging: '卸料中', washout: '清洗中', leaving: '離場', packing: '收機準備離場', unloading: '卸貨中', setup: '架設中', pumping: '泵送中', waitMixer: '等待預拌車', fold: '收臂',
  forkAlign: '對正貨叉', ripping: '鬆土中', pushing: '推土中', compacting: '壓實中', toPile: '前往土堆', scooping: '鏟裝中', waitSoil: '等待土方', waitStand: '等候站位淨空', waitLagging: '等候擋土橫板', waitBoxed: '四周是陡坎，困住了', carrying: '搬運中', reposition: '移位中', waitTruck: '等待砂石車', toLoad: '前往裝載點', waitSlot: '等候裝載位',
  ready: '已架設待命', stow: '收車', windHold: '強風停機', toPick: '移往吊點', lowerPick: '下降吊鉤', rigWait: '等待掛鉤', rigging: '掛鉤中', hoist: '起吊', toDrop: '吊運中', lowerDrop: '落鉤',
  release: '卸鉤', clear: '收鉤', arrive: '進場', lunch: '午休', leave: '下班', off: '離場', move: '運行中', doors: '開門上下', climb: '上下樓',
  craneOp: '塔吊作業中',
};
export const LIFECYCLE: TaskState[] = ['pending', 'assigned', 'travelling', 'preparing', 'executing', 'completing'];
/** Names of the task lifecycle stages, in LIFECYCLE order. */
export const LIFECYCLE_LABEL = ['待指派', '指派', '前往', '準備', '執行', '收尾'];
/** Machines the sandbox can add and remove. */
export const RENTABLE = ['excavator', 'dumpTruck', 'bulldozer', 'loader', 'roller', 'pileRig', 'pump', 'mobileCrane', 'forklift'] as const;
/** Cost record categories (Inventory.spent keys). */
export const COST_LABEL: Record<string, string> = {
  wage: '工資', rent: '機具租金', deploy: '機具進場', recruit: '招募', material: '材料', concrete: '混凝土',
  dump: '土方棄置', soil: '回填購土', road: '施工道路', storage: '堆置區', crane: '塔吊組立與頂升',
};
export const COST_COLOR: Record<string, string> = {
  wage: '#38d6ff', rent: '#f2b11d', deploy: '#fb923c', recruit: '#7dd3fc', material: '#a78bfa', concrete: '#94a3b8',
  dump: '#c99467', soil: '#e7b98a', road: '#4ade80', storage: '#f472b6', crane: '#facc15',
};
export const EVENT_KIND: Record<string, string> = { milestone: '里程碑', order: '操作與訂購', weather: '天候', info: '一般' };

export const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));
const decimals = new Map<string, Intl.NumberFormat>();
export function decimal(v: number, digits: number): string {
  const language = getLanguage();
  if (language === 'zh-Hant') return v.toFixed(digits);
  const key = `${language}:${digits}`;
  let nf = decimals.get(key);
  if (!nf) {
    nf = new Intl.NumberFormat(language, { useGrouping: false, minimumFractionDigits: digits, maximumFractionDigits: digits });
    decimals.set(key, nf);
  }
  return nf.format(v);
}
export const money = (v: number) => (Math.abs(v) >= 1e6 ? `$${decimal(v / 1e6, 2)}M` : Math.abs(v) >= 1e3 ? `$${decimal(v / 1e3, 1)}k` : `$${decimal(v, 0)}`);
export const pct = (v: number, d = 1) => `${decimal(v * 100, d)}${getLanguage() === 'fr' || getLanguage() === 'de' ? '\u202f' : ''}%`;
/** Clock time "hh:mm" of a minute-of-day. */
export const hm = (min: number) => `${String(Math.floor(min / 60) % 24).padStart(2, '0')}:${String(Math.floor(min % 60)).padStart(2, '0')}`;
/** A span of game minutes: "12 分", "1 時 20 分", "2 天 3 時". */
export function dur(min: number): string {
  const m = Math.max(0, Math.floor(min));
  if (m < 60) return tr('{0} 分', m);
  if (m < 24 * 60) return tr('{0} 時{1}', Math.floor(m / 60), m % 60 ? ` ${tr('{0} 分', m % 60)}` : '');
  return tr('{0} 天{1}', Math.floor(m / 1440), Math.floor((m % 1440) / 60) ? ` ${tr('{0} 時', Math.floor((m % 1440) / 60))}` : '');
}
