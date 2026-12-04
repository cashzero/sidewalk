import type { MachineKind } from './config.ts';
import type { World } from './world.ts';

export type Kind = 'worker' | MachineKind;

/**
 * Base simulation entity. Fields must stay plain data (numbers, strings, arrays,
 * plain objects, ids instead of references) so the world can be serialised.
 */
export class Entity {
  id = 0;
  kind: Kind = 'car';
  name = '';
  x = 0; y = 0; z = 0; yaw = 0;
  px = 0; py = 0; pz = 0; pyaw = 0;
  /** Joint / animation channel values (machine articulation), interpolated by the renderer. */
  j: number[] = [];
  pj: number[] = [];
  state = 'idle';
  stateT = 0;
  taskId = 0;
  wait = '';
  /** The wait reason `waitSince` refers to, and the game minute it began (set by World.step whenever
   *  `wait` changes): how long an entity has been waiting, for the UI. Bookkeeping only. */
  waitOf = ''; waitSince = 0;
  active = true;
  removed = false;
  halfL = 1; halfW = 0.6;
  speed = 0;
  assignZone = '';    // player work-area assignment ('' = automatic)
  hoursWorked = 0;
  rented = true;

  snapshot() {
    this.px = this.x; this.py = this.y; this.pz = this.z; this.pyaw = this.yaw;
    const j = this.j, pj = this.pj;
    if (pj.length !== j.length) pj.length = j.length;
    for (let i = 0; i < j.length; i++) pj[i] = j[i];
  }
  setState(s: string) { if (this.state !== s) { this.state = s; this.stateT = 0; } }
  update(_w: World, _dt: number): void {}
  /** Whether the entity can accept a new task now. */
  available(_w: World): boolean { return this.active && !this.removed && this.taskId === 0; }
  label(): string { return this.name; }
  /** Vehicle `by` has waited a couple of seconds for this entity standing still in its way: get out of its way if it
   *  can (someone or something with nothing to do). By default it stays. */
  makeWay(_w: World, _by: Entity): void {}
}
