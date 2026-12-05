// Recent activity of every machine and worker, recorded on the UI side (docs/UI.md §5.3 "最近"): each
// change of task, state or wait reason with its game time. Not part of the simulation or of saves; it
// starts empty after loading a save or opening a new site.
import type { World } from '../sim/world.ts';
import { WAIT_LABEL } from './labels.ts';
import { activityText, NOT_WAITING } from './explain.ts';

export interface Moment { t: number; text: string; wait: boolean }

export class History {
  private last = new Map<number, string>();
  private logs = new Map<number, Moment[]>();
  private keep: number;
  constructor(keep = 10) { this.keep = keep; }

  /** Look at every entity once (called with each UI refresh). */
  sample(w: World) {
    for (const e of w.list) {
      if (e.removed || e.kind === 'car') continue;
      const what = activityText(w, e), waits = !NOT_WAITING.has(e.wait);
      const key = `${what}|${waits ? e.wait : ''}`;
      if (this.last.get(e.id) === key) continue;
      const first = !this.last.has(e.id);
      this.last.set(e.id, key);
      if (first) continue;   // the state it was in when recording began is not a change
      const log = this.logs.get(e.id) ?? [];
      log.push({ t: w.gm, text: waits ? `${what} · ${WAIT_LABEL[e.wait] ?? e.wait}` : what, wait: waits });
      if (log.length > this.keep) log.shift();
      this.logs.set(e.id, log);
    }
  }
  /** Latest first. */
  of(id: number): Moment[] { return [...(this.logs.get(id) ?? [])].reverse(); }
}
