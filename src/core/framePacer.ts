// The simulation paced against the display: how many fixed steps each frame runs. Used by src/main.ts's loop and
// replayed over measured step times by tools/test/simprof.ts, so both run the same rule. No DOM, no three.
import { SIM_DT } from '../sim/config.ts';

/** Share of the time between frames the simulation may take (docs/PERFORMANCE.md L1); the rest is the scene's and the
 *  page's. About 8 ms at 60 Hz; where frames already come at 30 a second (a heavy scene, a slow device) about 16 ms.
 *  (A share, not a fixed time: a slow frame lengthens the budget by half as much, so it settles and never runs away.) */
export const SIM_SHARE = 0.5;
/** Bounds of a frame's simulation time (ms). */
export const SIM_MS_MIN = 4, SIM_MS_MAX = 25;
/** Most steps one frame runs, however cheap they are. */
export const MAX_STEPS = 120;
/** Longest wall gap (s) one frame makes up for (a tab in the background, a long load). */
export const MAX_DT = 0.1;

export class FramePacer {
  /** Simulated time owed (s): under a step after a frame that kept up, at most one frame's worth after one that ran out
   *  of time (the rest is dropped: the simulation falls behind the chosen speed rather than the frames slowing). */
  acc = 0;
  /** Wall time between frames (ms), smoothed. */
  interval = 1000 / 60;
  /** The speed reached over the last half second or so: simulated over wall time, the night skip taken out (on the
   *  scale of the chosen speed); NaN until measured since the speed was last changed. */
  reached = NaN;
  /** The last frame ran out of time with steps still owed. */
  cut = false;
  private simS = 0;
  private wallS = 0;
  private speed = NaN;

  /** Simulation time the next frame may take (ms). */
  budget(): number { return Math.min(SIM_MS_MAX, Math.max(SIM_MS_MIN, SIM_SHARE * this.interval)); }

  /**
   * A frame `wall` seconds after the last: runs `step` for the simulated time `speed` × `skip` (the night skip) asks
   * — 0 while paused — for as long as `now()` (ms) says the frame's budget lasts, at least one step if one is owed.
   * Returns the steps run.
   */
  frame(wall: number, speed: number, skip: number, step: () => void, now: () => number): number {
    const gap = Math.max(0, wall);
    this.interval += (Math.min(100, Math.max(1000 / 240, gap * 1000)) - this.interval) * 0.1;
    if (speed !== this.speed) { this.speed = speed; this.reached = NaN; this.simS = 0; this.wallS = 0; }
    const owed = Math.min(MAX_DT, gap) * speed * skip;
    this.acc += owed;
    const budget = this.budget(), t0 = now();
    let n = 0;
    this.cut = false;
    while (this.acc >= SIM_DT) {
      if (n >= MAX_STEPS) { this.acc = 0; break; }
      if (n > 0 && now() - t0 >= budget) { this.cut = true; this.acc = Math.min(this.acc, Math.max(SIM_DT, owed)); break; }
      step();
      this.acc -= SIM_DT;
      n++;
    }
    this.simS += (n * SIM_DT) / skip;
    this.wallS += Math.min(1, gap);
    if (this.wallS >= 0.5) {
      const r = this.simS / this.wallS;
      this.reached = Number.isNaN(this.reached) ? r : (this.reached + r) / 2;
      this.simS = 0; this.wallS = 0;
    }
    return n;
  }
}
