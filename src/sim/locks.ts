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

/** Readable name of a lock key ('z:park1' → '停車位 1', 'slot:12' → '裝載位（挖土機 EX-1）', 'ramp:C' → '坡道 C'). */
export function lockLabel(key: string, nameOf: (id: number) => string | undefined = () => undefined): string {
  const [k, v = ''] = key.split(':');
  if (k === 'z') return zoneById.get(v)?.label ?? key;
  if (k === 'hold') return `${zoneById.get(v)?.label ?? v} 等候位`;
  if (k === 'slot') return `裝載位（${nameOf(Number(v)) ?? v}）`;
  if (k === 'lane') return `單車通道 ${v}`;
  if (k === 'ramp') return `坡道 ${v}`;
  if (k === 'gate') return key.endsWith(':turn') ? '大門轉彎' : '大門門禁';
  if (k === 'junc') return '場內路口（一次一台）';
  if (k === 'cjunc') return '街道路口';
  if (k === 'wide') return '寬機具專用路段';
  if (k === 'stand') return `${zoneById.get(v)?.label ?? v}（一站一台）`;
  return key;
}
