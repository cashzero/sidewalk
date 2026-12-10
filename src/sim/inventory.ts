// Resources: the cost record (no budget), storage locations with real positions and quantities, orders.
import { MATERIALS, type Material, MATERIAL_LABEL, START_MIN } from './config.ts';
import type { PadDef } from './layout.ts';

export type StoreKind = 'pad' | 'stage' | 'laydown';
export type MatMap = Record<Material, number>;
export const zeroMat = (): MatMap => ({ rebar: 0, formwork: 0, facade: 0, mep: 0, blocks: 0 });

export interface Store {
  id: string; kind: StoreKind; material: Material | '';
  x: number; z: number; y: number; yaw: number; cap: number;
  stock: MatMap; reserved: MatMap; inbound: MatMap;
  b: string; level: number;
  version: number;
}

export interface Order {
  id: number; material: Material; units: number; eta: number; truck: number; state: 'scheduled' | 'enroute' | 'unloading' | 'done'; auto: boolean;
}

/** Day of a game minute `t` counted from the scenario's first day (0 = the first day). */
export const costDay = (t: number) => Math.floor((START_MIN + t) / (24 * 60));
/** Payments of at least this much are listed one by one in the cost record (smaller ones only add up). */
export const BIG_EXPENSE = 1000;
export interface Expense { t: number; amt: number; cat: string; what: string }

export class Inventory {
  /** Everything spent since the scenario started. There is no budget: nothing is ever refused for money
   *  (docs/UI.md §6); spending is only recorded, by category and by day. */
  cost = 0;
  stores: Record<string, Store> = {};
  formworkOwned = 0;
  orders: Order[] = [];
  nextOrder = 1;
  /** Room on each yard pad (by store id) held for the loads of trucks on their way in, not yet given an unloading
   *  task (Flatbed.resv; summed again on every logistics update, Logistics.holdRoom). Nothing else takes it. */
  held: Record<string, number> = {};
  spent: Record<string, number> = {};
  /** Spending per day (key: days since the scenario's first day, as a string) and category. */
  daily: Record<string, Record<string, number>> = {};
  /** The latest big payments (≥ BIG_EXPENSE), oldest first. */
  ledger: Expense[] = [];

  addPad(p: PadDef): Store {
    const s: Store = { id: p.id, kind: p.kind === 'laydown' ? 'laydown' : 'pad', material: p.material, x: p.x, z: p.z, y: 0, yaw: p.yaw, cap: p.cap, stock: zeroMat(), reserved: zeroMat(), inbound: zeroMat(), b: '', level: 0, version: 0 };
    this.stores[s.id] = s;
    return s;
  }
  addStage(id: string, b: string, level: number, x: number, z: number, y: number, cap = 18): Store {
    const s: Store = { id, kind: 'stage', material: '', x, z, y, yaw: 0, cap, stock: zeroMat(), reserved: zeroMat(), inbound: zeroMat(), b, level, version: 0 };
    this.stores[id] = s;
    return s;
  }
  total(s: Store): number { let n = 0; for (const m of MATERIALS) n += s.stock[m]; return n; }
  totalIn(s: Store): number { let n = 0; for (const m of MATERIALS) n += s.inbound[m]; return n; }
  /** Free space accounting for inbound commitments and room held for trucks on their way in. */
  space(s: Store, m: Material): number {
    if (s.kind !== 'stage' && s.material !== m) return 0;
    return s.cap - this.total(s) - this.totalIn(s) - (this.held[s.id] ?? 0);
  }
  available(s: Store, m: Material): number { return s.stock[m] - s.reserved[m]; }
  pads(m?: Material, kind: StoreKind = 'pad'): Store[] {
    const out: Store[] = [];
    for (const k in this.stores) { const s = this.stores[k]; if (s.kind === kind && (!m || s.material === m)) out.push(s); }
    return out.sort((a, b) => (a.id < b.id ? -1 : 1));
  }
  yardStock(m: Material): number { let n = 0; for (const s of this.pads(m)) n += s.stock[m]; return n; }
  yardFree(m: Material): number { let n = 0; for (const s of this.pads(m)) n += this.space(s, m); return n; }
  yardCap(m: Material): number { let n = 0; for (const s of this.pads(m)) n += s.cap; return n; }
  inTransit(m: Material): number { let n = 0; for (const o of this.orders) if (o.material === m && o.state !== 'done') n += o.units; return n; }
  /** Units of a material anywhere on site (yard + laydown + stages). */
  onSite(m: Material): number { let n = 0; for (const k in this.stores) n += this.stores[k].stock[m]; return n; }

  put(s: Store, m: Material, u: number) { s.stock[m] += u; s.version++; }
  take(s: Store, m: Material, u: number): number { const t = Math.min(u, s.stock[m]); s.stock[m] -= t; s.version++; return t; }

  /** Record a payment at game minute `t` (`what`: what it bought, for the list of big payments). */
  pay(t: number, amt: number, cat: string, what = '') {
    this.cost += amt;
    this.spent[cat] = (this.spent[cat] ?? 0) + amt;
    const d = String(costDay(t));
    const day = this.daily[d] ?? (this.daily[d] = {});
    day[cat] = (day[cat] ?? 0) + amt;
    if (amt >= BIG_EXPENSE) { this.ledger.push({ t, amt, cat, what }); if (this.ledger.length > 200) this.ledger.shift(); }
  }
  describe(m: Material) { return MATERIAL_LABEL[m]; }
}
