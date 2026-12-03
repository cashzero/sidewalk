// Task board: every unit of work flows through here with an explicit lifecycle
// Pending → Assigned → Travelling → Preparing → Executing → Completing → (agent Available)
import type { Trade } from './config.ts';
import type { Kind, Entity } from './entity.ts';
import type { World } from './world.ts';

export type TaskType =
  | 'elem' | 'rig' | 'pourCrew' | 'carry' | 'lagging'
  | 'lift' | 'unload' | 'transfer' | 'haul' | 'dig' | 'pile' | 'drivePile' | 'pour' | 'deliverConcrete' | 'deliver'
  | 'grade' | 'compact' | 'loadOut' | 'backfill' | 'spread' | 'crane';
export type TaskState = 'pending' | 'assigned' | 'travelling' | 'preparing' | 'executing' | 'completing' | 'done' | 'cancelled';
export const TASK_STATE_LABEL: Record<TaskState, string> = {
  pending: '待指派', assigned: '已指派', travelling: '前往中', preparing: '準備中', executing: '執行中', completing: '收尾中', done: '完成', cancelled: '取消',
};
export const TASK_LABEL: Record<TaskType, string> = {
  elem: '構件施工', carry: '人工搬運', rig: '吊掛作業', pourCrew: '混凝土澆置', lagging: '擋土橫板', lift: '吊運', unload: '卸貨', transfer: '材料轉運',
  haul: '土方運輸', dig: '開挖', pile: '基樁鑽掘', drivePile: '擋土樁打設', pour: '泵送澆置', deliverConcrete: '混凝土運送', deliver: '材料配送', grade: '整地', compact: '壓實',
  loadOut: '土方裝載', backfill: '回填', spread: '土堆整理', crane: '塔吊作業',
};

export interface Task {
  id: number; type: TaskType; state: TaskState; prio: number; created: number;
  kinds: Kind[]; trade?: Trade;
  x: number; z: number;          // location hint for nearest-agent assignment
  y?: number;
  zone: string;                  // area tag for player work-zone assignment
  b: string;                     // building id ('' if none)
  agent: number;
  wait: string;
  label: string;
  /** Agent that must perform it (pre-bound tasks). */
  fixed?: number;
  d: Record<string, any>;
}

/**
 * Extra assignment distance (m) for a worker who would have to change floors or buildings: getting down
 * from height y costs about 4 m of walking per metre (stairs / hoist queue and ride), another building adds
 * a fixed 40 m, and within the same building the floor difference counts. Machines: height difference only.
 */
function travelPenalty(e: Entity, t: Task): number {
  const wk = e as Entity & { mode?: string; bId?: string };
  if (e.kind !== 'worker') return t.y !== undefined ? Math.abs(e.y - t.y) * 2.5 : 0;
  const inB = wk.mode === 'b' ? wk.bId ?? '' : '';
  if (inB && t.b === inB && t.y !== undefined) return Math.abs(e.y - t.y) * 4;
  let p = inB ? e.y * 4 : 0;                       // down to the ground first
  if (inB && t.b !== inB) p += 40;                  // then across to another building
  if (t.y !== undefined && t.b !== inB) p += t.y * 4; // and up there
  return p;
}

export class TaskBoard {
  tasks: Record<number, Task> = {};
  nextId = 1;

  add(w: World, t: Omit<Task, 'id' | 'state' | 'created' | 'agent' | 'wait'>): Task {
    const task: Task = { ...t, id: this.nextId++, state: 'pending', created: w.t, agent: 0, wait: '' };
    this.tasks[task.id] = task;
    return task;
  }
  get(id: number): Task | undefined { return this.tasks[id]; }
  list(): Task[] { return Object.values(this.tasks); }
  pending(): Task[] {
    return this.list().filter((t) => t.state === 'pending').sort((a, b) => b.prio - a.prio || a.id - b.id);
  }

  /** Nearest free agent per pending task, with vertical / cross-building travel counted (see travelPenalty). */
  assignPass(w: World) {
    const pend = this.pending();
    if (!pend.length) return;
    const free = w.list.filter((e) => !e.removed && !(e as { leaving?: boolean }).leaving && e.available(w));   // off-hired machines on their way out take no work
    if (!free.length) return;
    const used = new Set<number>();
    for (const t of pend) {
      let best: Entity | null = null, bd = Infinity;
      for (const e of free) {
        if (used.has(e.id)) continue;
        if (t.fixed && t.fixed !== e.id) continue;
        if (!t.kinds.includes(e.kind)) continue;
        if (t.trade && (e as any).trade !== t.trade) continue;
        if (e.assignZone && t.zone && e.assignZone !== t.zone && !t.fixed) continue;
        const can = (e as any).canTake;
        if (can && !can.call(e, w, t)) continue;
        const d = Math.hypot(e.x - t.x, e.z - t.z) + travelPenalty(e, t);
        if (d < bd) { bd = d; best = e; }
      }
      if (best) {
        used.add(best.id);
        t.agent = best.id; t.state = 'assigned';
        best.taskId = t.id;
        (best as any).onAssign?.(w, t);
      }
    }
  }
  setState(t: Task, s: TaskState) { t.state = s; }
  complete(w: World, t: Task) {
    t.state = 'done';
    const e = t.agent ? w.ent(t.agent) : undefined;
    if (e && e.taskId === t.id) e.taskId = 0;
    delete this.tasks[t.id];
    w.onTaskDone(t);
  }
  cancel(w: World, t: Task) {
    t.state = 'cancelled';
    const e = t.agent ? w.ent(t.agent) : undefined;
    if (e && e.taskId === t.id) { e.taskId = 0; (e as any).onCancel?.(w, t); }
    delete this.tasks[t.id];
    w.onTaskCancelled(t);
  }
  /** Return a task to the pool (agent gave up / went off shift). */
  release(w: World, t: Task) {
    const e = t.agent ? w.ent(t.agent) : undefined;
    if (e && e.taskId === t.id) e.taskId = 0;
    t.agent = 0; t.state = 'pending'; t.wait = '';
    w.onTaskReleased(t);
  }
  countBy(pred: (t: Task) => boolean) { let n = 0; for (const k in this.tasks) if (pred(this.tasks[k])) n++; return n; }
}
