// The simulation paced against the display: how many fixed steps each frame runs. Used by src/main.ts's loop and
// replayed over measured step times by tools/test/simprof.ts, so both run the same rule. No DOM, no three.
import { SIM_DT } from '../sim/config.ts';

/** Share of the time between frames the simulation may take (docs/PERFORMANCE.md L1) up to FAST_FROM×; the rest is the
 *  scene's and the page's. About 8 ms at 60 Hz; where frames already come at 30 a second (a heavy scene, a slow device) about 16 ms.
 *  (A share, not a fixed time: a slow frame lengthens the budget by half as much, so it settles and never runs away.) */
export const SIM_SHARE = 0.5;
/** Bounds of a frame's simulation time (ms) up to FAST_FROM×; above it SIM_MS_MIN and what frameMax leaves. */
export const SIM_MS_MIN = 4, SIM_MS_MAX = 25;
/** Most steps one frame runs, however cheap they are (64× through a skipped night owes a 1000/15 ms frame 683). */
export const MAX_STEPS = 800;
/**
 * Fast forward (docs/PERFORMANCE.md R1): above FAST_FROM× the simulation has what the frame can spare of a longer
 * frame — up to 1000/30 ms at 32×, 1000/15 ms at 64× (frameMax): the picture drops to 30 or 15 frames a second, where it
 * has to, so that the speed chosen is the speed reached. Only as far as it has to: a frame whose steps are done
 * sooner is no longer for it. Up to FAST_FROM× nothing changes (half the time between frames, the frame rate kept).
 */
export const FAST_FROM = 16;
/** The longest frame aimed for at `speed` (ms); 0 where the frame rate is kept (up to FAST_FROM×). */
export const frameMax = (speed: number): number => (speed > 32 ? 1000 / 15 : speed > FAST_FROM ? 1000 / 30 : 0);
/** Frames' worth of simulated time kept owed in fast forward (FramePacer.carry); one, up to FAST_FROM×. */
export const FAST_CARRY = 8;
/** Left free of a frame aimed for (ms): the browser's own work between frames. */
const FRAME_SLACK = 2;
/** Left free of the time between frames where they come slower than aimed for (ms): more than one refresh of a 60 Hz
 *  display, so that frames the simulation itself made longer (they end on a refresh) never count as time to spare —
 *  a slow frame does not make the next ones slower. */
const IDLE_GUARD = 20;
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
  /** How many frames' worth of simulated time stays owed in fast forward when a frame runs out of time (frame). */
  carry = FAST_CARRY;
  /** What a frame takes besides the simulation (ms: drawing the scene, the page), smoothed; NaN until told (spent). */
  busy = NaN;
  private simS = 0;
  private wallS = 0;
  private speed = NaN;

  /** Simulation time the next frame may take (ms) at `speed`. */
  budget(speed = 0): number {
    const kept = Math.min(SIM_MS_MAX, Math.max(SIM_MS_MIN, SIM_SHARE * this.interval));
    // (fast forward: what a frame of frameMax ms has left besides the rest of its work — not a share of the time
    // between frames, so a slow frame does not make the next one's longer; never less than at the lower speeds)
    const max = frameMax(speed);
    if (!max || Number.isNaN(this.busy)) return kept;
    // (and where frames come slower than that whatever it does — the graphics card the limit, the page idle most of
    // each frame: the time it would stand idle, all but IDLE_GUARD)
    return Math.max(kept, max - this.busy - FRAME_SLACK, this.interval - this.busy - IDLE_GUARD);
  }
  /** Told once a frame: how long its work besides the simulation took (ms). */
  spent(ms: number) {
    const v = Math.min(100, Math.max(0, ms));
    this.busy = Number.isNaN(this.busy) ? v : this.busy + (v - this.busy) * 0.2;
  }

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
    const budget = this.budget(speed), t0 = now();
    let n = 0;
    this.cut = false;
    while (this.acc >= SIM_DT) {
      if (n >= MAX_STEPS) { this.acc = 0; break; }
      if (n > 0 && now() - t0 >= budget) {
        // (in fast forward what it could not run stays owed for a few frames more, `carry`: a dear stretch — a plan
        // being worked out — is made up for over the cheap ones after it, the frames no longer for it, frameMax)
        const keep = frameMax(speed) && !Number.isNaN(this.busy) ? this.carry : 1;
        this.cut = true; this.acc = Math.min(this.acc, Math.max(SIM_DT, owed * keep)); break;
      }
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
