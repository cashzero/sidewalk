// Autoplay: the camera takes turns going in close on what is being built right now, machines at work and crews,
// a dozen seconds each, with a look at the whole site between every few (docs/UI.md §5.7). Reads the simulation
// only; it moves the camera rig.
import type * as THREE from 'three';
import type { World } from '../sim/world.ts';
import type { Entity, Kind } from '../sim/entity.ts';
import type { TaskType } from '../sim/tasks.ts';
import type { TowerCrane } from '../sim/agents/cranes.ts';
import { builtTop } from '../sim/skyline.ts';
import { VIEWS, VIEW_EL, type CameraRig } from './camera.ts';

/**
 * Machine states that are an animation of work worth watching (docs/ANIMATION.md), and how much: bucket in the
 * ground, body tipping, boom pumping, load on the hook, outriggers and booms going out or folding away, the
 * crane jacking itself up. Driving about is not one of them.
 */
const MACHINE_STATE: Record<string, number> = {
  digging: 5, scooping: 5, dumping: 5, pumping: 5, hoist: 5, toDrop: 5, lowerDrop: 5, craneOp: 5, setup: 5,
  ripping: 4, pushing: 4, compacting: 4, discharging: 4, fold: 4, packing: 4, lowerPick: 4, rigging: 4, release: 4, unloading: 4,
  washout: 3, stow: 3, toPick: 3, clear: 3, loading: 3, forkAlign: 3, carrying: 3, docking: 2, rigWait: 2,
};
/** A machine in the plain 「作業中」 state: by its task. */
const MACHINE_TASK: Partial<Record<TaskType, number>> = { pile: 5, drivePile: 5, dig: 5, pour: 5, lift: 5, crane: 5, loadOut: 4, grade: 4, compact: 4, backfill: 4, spread: 4 };
/** Crews at work, by their task. */
const CREW_TASK: Partial<Record<TaskType, number>> = { pourCrew: 4, lagging: 4, elem: 3, rig: 3, unload: 2, carry: 2, transfer: 1 };
/** Workers in these states are not at their work (walking, riding the hoist, at lunch). */
const CREW_AWAY = new Set(['travel', 'climb', 'doors', 'lunch', 'leave', 'off', 'arrive', 'idle', 'move']);
/** Waits that are part of the work, not a wait (as in src/ui/explain.ts). */
const NOT_WAITING = new Set(['', 'loading', 'unloading']);
/** Half the view's height, in metres, going in close on each kind. */
const ZOOM: Partial<Record<Kind, number>> = {
  towerCrane: 20, mobileCrane: 18, pump: 18, pileRig: 17, excavator: 13, dumpTruck: 13, loader: 12, bulldozer: 12,
  roller: 11, mixer: 12, flatbed: 12, forklift: 10, hoist: 12, worker: 8,
};

/** Seconds (real time, while the simulation runs) a scene is shown; it ends early if its work stops after `MIN_S`. */
export const SHOT_S = 12;
export const MIN_S = 5;
/** The whole site: the first shot, then one after every `CLOSE_PER_WIDE` close-ups, for `WIDE_S` seconds. */
export const WIDE = { x: 2, z: 2, zoom: 62 };
export const CLOSE_PER_WIDE = 4;
export const WIDE_S = 10;
/** With nothing under way: how often to look again. */
const IDLE_S = 3;

/** Something under way the camera can go in on: its subject, where it is and how interesting it is. */
export interface Scene {
  id: number; kind: Kind; weight: number;
  x: number; y: number; z: number;
  zoom: number;
  /** Others at work about it (a crew round the pour, the trucks at the excavator). */
  n: number;
  /** Where it is, roughly: the same place is not shown twice running. */
  place: string;
}

/**
 * Where the subject is: the hook for a crane, but the top of the mast (the jacking cage) while the tower crane works
 * on itself; otherwise the entity.
 */
export function subjectAt(e: Entity): { x: number; y: number; z: number } {
  if (e.kind === 'towerCrane' && e.state === 'craneOp') return { x: e.x, y: (e as TowerCrane).slewY - 2, z: e.z };
  const h = (e as Entity & { hookWorld?: () => { x: number; y: number; z: number } }).hookWorld;
  return (e.kind === 'towerCrane' || e.kind === 'mobileCrane') && h ? h.call(e) : { x: e.x, y: e.y, z: e.z };
}

/** Whether a point stands under built structure (a slab over a crew working on a floor below the top). */
function covered(w: World, x: number, y: number, z: number): boolean {
  // a column beside it is not cover: all of five points round it
  return [[0, 0], [1.5, 0], [-1.5, 0], [0, 1.5], [0, -1.5]].every(([dx, dz]) => builtTop(w, x + dx, z + dz) > y + 2.2);
}

/** How worth watching an entity is right now (0: not at work, or not to be seen). */
export function interest(w: World, e: Entity): number {
  if (e.removed || !e.active || e.kind === 'car' || !NOT_WAITING.has(e.wait)) return 0;
  const t = e.taskId ? w.tasks.get(e.taskId) : undefined;
  if (e.kind === 'worker') {
    if (!t || t.state !== 'executing' || CREW_AWAY.has(e.state)) return 0;
    if (covered(w, e.x, e.y, e.z)) return 0;
    return CREW_TASK[t.type] ?? 2;
  }
  if (e.kind === 'hoist') return e.state === 'move' && e.y > 1 ? 2 : 0;
  // a truck being unloaded stands still: what unloads it (the crane, the forklift) is the one to watch
  if (e.kind === 'flatbed' && e.state === 'unloading') return 2;
  const s = MACHINE_STATE[e.state];
  if (s) return s;
  if (e.state === 'task' || e.state === 'craneOp') return t ? MACHINE_TASK[t.type] ?? 3 : 0;
  return 0;
}

/** Everything under way now, grouped by place (12 m apart and on about the same level), the best first. */
export function scenes(w: World): Scene[] {
  const all: { e: Entity; v: number; p: { x: number; y: number; z: number } }[] = [];
  for (const e of w.list) { const v = interest(w, e); if (v > 0) all.push({ e, v, p: subjectAt(e) }); }
  // machines before crews of the same interest: the machine is the subject, the crew round it its company
  all.sort((a, b) => b.v - a.v || Number(a.e.kind === 'worker') - Number(b.e.kind === 'worker') || a.e.id - b.e.id);
  const out: Scene[] = [];
  for (const { e, v, p } of all) {
    const near = out.find((s) => Math.hypot(s.x - p.x, s.z - p.z) < 12 && Math.abs(s.y - p.y) < 5);
    if (near) { near.n++; continue; }
    out.push({
      id: e.id, kind: e.kind, weight: v, x: p.x, y: p.y, z: p.z, zoom: ZOOM[e.kind] ?? 12, n: 0,
      place: `${Math.round(p.x / 15)},${Math.round(p.z / 15)},${Math.round(p.y / 6)}`,
    });
  }
  return out;
}

/**
 * Whether the camera at azimuth `az` and elevation `el` sees the point over the buildings: the line from it towards
 * the camera does not pass under built structure for 2 m or more (a column or a mast alone does not hide it).
 */
export function seen(w: World, x: number, y: number, z: number, az: number, el: number): boolean {
  const sx = Math.sin(az), sz = Math.cos(az), rise = Math.tan(el);
  let run = 0;
  for (let s = 1.5; s < 80; s += 1) {
    if (builtTop(w, x + sx * s, z + sz * s) > y + 0.6 + s * rise) { if (++run >= 2) return false; } else run = 0;
  }
  return true;
}

const wrapPi = (a: number) => a - 2 * Math.PI * Math.round(a / (2 * Math.PI));

/** The camera's side of a scene: where it is turned to now if the scene shows from there, else the nearest corner that does. */
export function viewFor(w: World, s: Scene, az: number, el: number): number | null {
  const y = s.y + (s.kind === 'worker' ? 0.9 : 1.2);
  if (seen(w, s.x, y, s.z, az, el)) return az;
  const corners = [...VIEWS].sort((a, b) => Math.abs(wrapPi(a.az - az)) - Math.abs(wrapPi(b.az - az)));
  for (const v of corners) if (seen(w, s.x, y, s.z, v.az, VIEW_EL)) return v.az;
  return null;
}

/** What autoplay shows: a close-up, the whole site in its turn, or the whole site while nothing is under way. */
export type Showing = 'close' | 'wide' | 'idle';

/**
 * Turns the camera from scene to scene: the whole site first, then close-ups, the whole site again after every
 * `CLOSE_PER_WIDE`. `follow` gives where to look for an entity each frame (the hook for a crane). The camera keeps
 * the side it is turned to unless a scene is hidden from there.
 */
export class AutoPlay {
  on = false;
  /** What is shown ('' before the first shot). */
  showing: Showing | '' = '';
  /** The close-up being shown (null for the whole site). */
  shot: Scene | null = null;
  /** Real seconds into the current shot (or since nothing was found). */
  private t = 0;
  /** Close-ups since the whole site was last shown. */
  private closes = 0;
  private recent: Scene[] = [];
  /** A new shot: a close-up, the whole site in its turn ('wide'), or the whole site because nothing is under way ('idle', said once). */
  onShot: ((s: Scene | 'wide' | 'idle') => void) | null = null;
  /** It stopped; `byUser` when the camera was moved by hand. */
  onStop: ((byUser: boolean) => void) | null = null;

  start() { this.on = true; this.showing = ''; this.shot = null; this.recent = []; this.closes = 0; this.t = 0; }
  stop(byUser = false) {
    if (!this.on) return;
    this.on = false; this.showing = ''; this.shot = null;
    this.onStop?.(byUser);
  }

  /** `dt`: real seconds since the last frame, 0 while paused (the shot shown stays). */
  update(w: World, dt: number, rig: CameraRig, follow: (id: number) => THREE.Vector3 | null) {
    if (!this.on) return;
    this.t += dt;
    if (this.showing === 'close' && this.shot) {
      const e = w.ent(this.shot.id), live = !!e && interest(w, e) > 0;
      if (this.t < MIN_S || (live && this.t < SHOT_S)) return;
    } else if (this.showing === 'wide' && this.t < WIDE_S) return;
    else if (this.showing === 'idle' && this.t < IDLE_S) return;
    this.cut(w, rig, follow);
  }

  /** Pick the next scene: the most interesting, not the same subject or place as the last few, nor the same kind as the last. */
  pick(w: World, az: number, el: number): { s: Scene; az: number } | null {
    const score = (s: Scene) => {
      let v = s.weight + Math.min(s.n, 3) * 0.5;
      this.recent.forEach((r, i) => {
        if (r.id === s.id) v -= 8 - i;
        else if (r.place === s.place) v -= 6 - i;
      });
      if (this.recent[0]?.kind === s.kind) v -= 1.5;
      return v;
    };
    const ranked = scenes(w).map((s) => ({ s, v: score(s) })).sort((a, b) => b.v - a.v || a.s.id - b.s.id);
    for (const { s } of ranked) { const v = viewFor(w, s, az, el); if (v !== null) return { s, az: v }; }
    return ranked.length ? { s: ranked[0].s, az } : null;
  }

  private wideView(rig: CameraRig) { rig.follow = null; rig.focus(WIDE.x, WIDE.z, WIDE.zoom); }

  private cut(w: World, rig: CameraRig, follow: (id: number) => THREE.Vector3 | null) {
    const was = this.showing === 'close' ? this.shot : null;
    this.t = 0;
    // the whole site: first, and after every few close-ups
    if (this.showing === '' || (this.showing === 'close' && this.closes >= CLOSE_PER_WIDE)) {
      this.showing = 'wide'; this.shot = null; this.closes = 0;
      this.wideView(rig);
      this.onShot?.('wide');
      return;
    }
    const next = this.pick(w, rig.heading, rig.pitch);
    if (!next) {
      // nothing under way (night, lunch): stay on the whole site, said once
      if (this.showing !== 'idle') { this.wideView(rig); this.onShot?.('idle'); }
      this.showing = 'idle'; this.shot = null;
      return;
    }
    const { s, az } = next;
    if (Math.abs(wrapPi(az - rig.heading)) > 1e-6) rig.turnTo(az, VIEW_EL);
    rig.followHeight = 1;
    rig.follow = () => follow(s.id);
    rig.focus(s.x, s.z, s.zoom);
    this.recent = [s, ...this.recent].slice(0, 4);
    this.closes++;
    if (was?.id !== s.id) this.onShot?.(s);
    this.showing = 'close'; this.shot = s;
  }
}
