// FIFO capacity locks used for stations, ramps, gates and other shared resources.
// Deterministic: grants follow request order.
import { zoneById } from './layout.ts';

export interface LockState { cap: number; holders: number[]; queue: number[] }

export class Locks {
  m: Record<string, LockState> = {};

  get(key: string, cap = 1): LockState {
    let l = this.m[key];
    if (!l) { l = { cap, holders: [], queue: [] }; this.m[key] = l; }
    return l;
  }
  setCap(key: string, cap: number) { this.get(key, cap).cap = cap; }
  /** Request (or poll) a lock. Returns true when held. */
  acquire(key: string, id: number, cap = 1): boolean {
    const l = this.get(key, cap);
    if (l.holders.includes(id)) return true;
    if (!l.queue.includes(id)) l.queue.push(id);
    if (l.holders.length < l.cap && l.queue[0] === id) {
      l.queue.shift();
      l.holders.push(id);
      return true;
    }
    return false;
  }
  holds(key: string, id: number): boolean { const l = this.m[key]; return !!l && l.holders.includes(id); }
  release(key: string, id: number) {
    const l = this.m[key];
    if (!l) return;
    const i = l.holders.indexOf(id);
    if (i >= 0) l.holders.splice(i, 1);
    const q = l.queue.indexOf(id);
    if (q >= 0) l.queue.splice(q, 1);
  }
  /** Leave the queue for `key` (a lock it holds is kept). */
  unqueue(key: string, id: number) {
    const l = this.m[key], q = l ? l.queue.indexOf(id) : -1;
    if (q >= 0) l.queue.splice(q, 1);
  }
  /** Take `key` whatever its capacity and queue: the last resort out of a deadlock (Vehicle.takeLock). */
  force(key: string, id: number) {
    const l = this.get(key, 1);
    this.unqueue(key, id);
    if (!l.holders.includes(id)) l.holders.push(id);
  }
  /** Leave every queue (locks already held are kept). Called when an agent changes its plan, so a
   *  stale request at the head of a FIFO queue can never block everyone behind it. */
  dequeueAll(id: number) {
    for (const k in this.m) { const l = this.m[k]; const q = l.queue.indexOf(id); if (q >= 0) l.queue.splice(q, 1); }
  }
  releaseAll(id: number) {
    for (const k in this.m) this.release(k, id);
  }
  queuePos(key: string, id: number): number { const l = this.m[key]; return l ? l.queue.indexOf(id) : -1; }
}

const asIs = (s: string, ...a: (string | number)[]) => s.replace(/\{(\d+)\}/g, (m, i) => String(a[Number(i)] ?? m));

/** Readable name of a lock key ('z:park1' → '停車位 1', 'slot:12' → '裝載位（挖土機 EX-1）', 'ramp:C' → '坡道 C').
 * fmt fills in a message template and name shows a stored name (a zone label, a machine's name): the interface passes
 * its translation for both (i18n t() and display()), so a name inside a template is translated on its own, never
 * matched back out of the whole Chinese label; by default both leave the Traditional Chinese as it is. */
export function lockLabel(key: string, nameOf: (id: number) => string | undefined = () => undefined,
  fmt: (template: string, ...args: (string | number)[]) => string = asIs, name: (stored: string) => string = (s) => s): string {
  const [k, v = ''] = key.split(':');
  const zone = () => name(zoneById.get(v)?.label ?? v);
  if (k === 'z') return zoneById.has(v) ? zone() : key;
  if (k === 'hold') return fmt('{0} 等候位', zone());
  if (k === 'slot') return fmt('裝載位（{0}）', name(nameOf(Number(v)) ?? v));
  if (k === 'lane') return fmt('單車通道 {0}', v);
  if (k === 'ramp') return fmt('坡道 {0}', v);
  if (k === 'gate') return fmt(key.endsWith(':turn') ? '大門轉彎（一次一台）' : '大門門禁');
  if (k === 'junc') return fmt('場內路口（一次一台）');
  if (k === 'cjunc') return fmt('街道路口');
  if (k === 'wide') return fmt('寬機具專用路段');
  if (k === 'stand') return fmt('{0}（一站一台）', zone());
  return key;
}
