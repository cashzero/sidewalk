// Crawler rotary drilling & piling rig: drills cast-in-place foundation piles
// (casing -> auger drilling -> rebar cage lowering -> tremie pour -> casing pull)
// and drives H-beam soldier piles around deep excavation pits.
import type { World } from '../world.ts';
import type { Task } from '../tasks.ts';
import { Vehicle, rerouteOffroad, vehicleMask } from '../vehicle.ts';
import type { Entity } from '../entity.ts';
import { angleDiff, approach } from '../../core/math.ts';
import { CONCRETE_COST_M3 } from '../config.ts';
import { F, type Elem } from '../building.ts';
import { PILE_RIG } from '../pileRigGeometry.ts';

export class PileRig extends Vehicle {
  /** >0 while the tall mast is raised (must fold to 0 before driving off-site). */
  out = 0;
  swing = 0;
  mast = 0;        // 0 = folded horizontally for road transport, 1 = vertical working mast
  kelly = 0.2;     // 0..1 rotary head height along mast
  auger = 0;       // continuous rotation angle (rad)
  casing = 0;      // 0..1 steel casing insertion depth
  mode = 0;        // 0 = idle/travel, 1 = cast-in-place pile, 2 = H-beam soldier pile
  phase = '';
  curIdx = -1;
  workT = 0;
  pileX = 0;
  pileZ = 0;

  constructor() {
    super();
    this.zoneLocks = false;
    this.kind = 'pileRig';
    this.tracked = true;
    this.halfL = 3.2; this.halfW = 1.6;
    this.maxV = 2.0; this.accel = 0.6; this.turnR = 2.8; this.pivot = 0.35; this.wheelR = 0.4;
    this.j = [0, 0, 0, 0, 0.2, 0, 0, 0, 0];
  }

  override rearExtent() { return this.mast <= 0.005 ? PILE_RIG.rear : this.halfL; }
  /** Held up crawling from pile to pile (or off the ramp) by a vehicle in its way: round it, if there is a way. */
  protected override blockedBy(w: World, _b: Entity): boolean {
    const ch = this.route[this.ci];
    return !!ch && ch.vmax < 3 && rerouteOffroad(w, this, 2, (x, z) => {
      const m = vehicleMask(w, this, false, 60)!, path = w.nav.find(this.x, this.z, x, z, 2, 14000, m)!;
      const p = [this.x, this.z];
      for (const q of path) p.push(q.x, q.z);
      let len = 0; for (let k = 2; k < p.length; k += 2) len += Math.hypot(p[k] - p[k - 2], p[k + 1] - p[k - 1]);
      this.route = [{ p, rev: false, vmax: ch.vmax, ev: [], len }]; this.ci = 0; this.si = 0; this.arrived = false;
    });
  }

  canTake(_w: World, t: Task) { return t.type === 'pile' || t.type === 'drivePile'; }
  onAssign(_w: World, t: Task) { this.phase = 'pick'; this.curIdx = -1; this.workT = 0; t.state = 'assigned'; }
  override available(w: World) { return this.active && this.taskId === 0 && !this.offsite && w.isWorkTime(); }

  private syncJ() {
    this.j[2] = this.swing;
    this.j[3] = this.mast;
    this.j[4] = this.kelly;
    this.j[5] = this.auger;
    this.j[6] = this.casing;
    this.j[7] = this.mode;
    if (this.mode !== 0) {
      const duration = this.mode === 1 ? PILE_RIG.castDuration : PILE_RIG.soldierDuration;
      this.j[8] = Math.min(1, this.workT / duration);
    } else if (this.phase !== 'drill' || this.mast <= 0.005) this.j[8] = 0;
    else this.j[8] ??= 0;
  }

  /** Fold mast and retract casing/swing on the spot before driving off site. */
  override packUp(_w: World, dt: number): boolean {
    if (this.mast <= 0.001 && this.casing <= 0.001 && Math.abs(this.swing) <= 0.01) {
      this.out = 0; this.mode = 0; this.syncJ();
      return true;
    }
    this.speed = 0; this.mode = 0;
    this.casing = approach(this.casing, 0, dt * 0.7);
    this.kelly = approach(this.kelly, 0.2, dt * 0.7);
    this.swing = approach(this.swing, 0, dt * 1.1);
    if (this.casing <= 0.02 && Math.abs(this.swing) <= 0.05) this.mast = approach(this.mast, 0, dt * 0.45);
    this.out = this.mast > 0.005 ? 1 : 0;
    this.syncJ();
    return this.mast <= 0.001 && this.casing <= 0.001 && Math.abs(this.swing) <= 0.01;
  }

  override update(w: World, dt: number) {
    this.stateT += dt;
    const t = this.taskId ? w.tasks.get(this.taskId) : undefined;
    if (t && (t.type === 'pile' || t.type === 'drivePile')) this.work(w, t, dt);
    else {
      this.wait = ''; this.mode = 0;
      if (this.mast > 0.005 || this.casing > 0.005 || Math.abs(this.swing) > 0.01) {
        this.packUp(w, dt);
        this.setState('stowing');
      } else {
        if (!this.arrived) this.drive(w, dt);
        else if (this.x > 40 && this.x < 48 && this.z > 10 && this.z < 24) {
          // move off pit C's ramp entrance / holding bay once piling is done
          this.routeTo(w, 36, -4);
        }
        this.setState('idle');
      }
    }
    this.out = this.mast > 0.005 ? 1 : 0;
    this.syncJ();
  }

  private nextCastPile(w: World, bId: string): Elem | null {
    const b = w.bmap[bId]; if (!b) return null;
    const todo = b.elems.filter((e) => e.t === 'pile' && !(e.st & F.CONC));
    if (!todo.length) return null;
    // serpentine order across rows so the rig crawls short distances from pile to pile
    todo.sort((a, c) => a.iz - c.iz || ((a.iz & 1) ? c.ix - a.ix : a.ix - c.ix));
    return todo[0];
  }

  private standFor(w: World, px: number, pz: number, prefX: number, prefZ: number): { x: number; z: number } {
    const dx = prefX - px, dz = prefZ - pz, l = Math.hypot(dx, dz) || 1;
    const baseA = Math.atan2(dx / l, dz / l);
    for (const da of [0, 0.5, -0.5, 1.0, -1.0, 1.57, -1.57, Math.PI]) {
      const sx = px + Math.sin(baseA + da) * PILE_RIG.reach, sz = pz + Math.cos(baseA + da) * PILE_RIG.reach;
      if (w.nav.passable(sx, sz, 2)) return { x: sx, z: sz };
    }
    return { x: px + (dx / l) * PILE_RIG.reach, z: pz + (dz / l) * PILE_RIG.reach };
  }

  private routeTo(w: World, sx: number, sz: number, zone?: string) {
    const d = Math.hypot(sx - this.x, sz - this.z);
    if (d < 0.35) { this.route = []; this.arrived = true; return; }
    // long cross-site move: use road network into target zone if available
    if (d > 22 && zone && this.mast <= 0.01 && this.plan(w, { zone, target: { x: sx, z: sz } })) return;
    // round the vehicles standing about if it can (the pump at its station on the pit edge), else the plain way
    const m = vehicleMask(w, this, true, 40);
    const path = (m && w.nav.find(this.x, this.z, sx, sz, 2, 12000, m)) || w.nav.find(this.x, this.z, sx, sz, 2, 12000);
    const p = [this.x, this.z];
    if (path) for (const q of path) p.push(q.x, q.z);
    else p.push(sx, sz);
    let len = 0; for (let k = 2; k < p.length; k += 2) len += Math.hypot(p[k] - p[k - 2], p[k + 1] - p[k - 1]);
    this.route = [{ p, rev: false, vmax: this.mast > 0.1 ? 1.0 : this.maxV, ev: [], len }];
    this.ci = 0; this.si = 0; this.arrived = false; this.destZone = zone ?? this.zoneId; this.destPort = '';
  }

  private work(w: World, t: Task, dt: number) {
    const cast = t.type === 'pile';
    const b = w.bmap[t.b];
    const pit = w.earth.pits[t.b];
    if (!b) { w.tasks.complete(w, t); return; }

    switch (this.phase) {
      case 'pick': {
        this.mode = 0;
        if (cast) {
          const e = this.nextCastPile(w, t.b);
          if (!e) { this.phase = 'stow'; t.state = 'completing'; return; }
          this.curIdx = e.id;
          this.pileX = e.x; this.pileZ = e.z;
          const st = this.standFor(w, e.x, e.z, this.x, this.z);
          if (Math.hypot(st.x - this.x, st.z - this.z) > 16 && this.mast > 0.01) {
            this.phase = 'foldMove'; return;
          }
          this.routeTo(w, st.x, st.z, pit?.zone);
        } else {
          if (!pit) { w.tasks.complete(w, t); return; }
          const idx = pit.piles.findIndex((p) => p.driven < 1);
          if (idx < 0) { this.phase = 'stow'; t.state = 'completing'; return; }
          const p = pit.piles[idx];
          this.curIdx = idx;
          this.pileX = p.x; this.pileZ = p.z;
          const ox = p.horiz ? p.x : p.x - p.inward * PILE_RIG.reach;
          const oz = p.horiz ? p.z - p.inward * PILE_RIG.reach : p.z;
          const st = this.standFor(w, p.x, p.z, ox, oz);
          if (Math.hypot(st.x - this.x, st.z - this.z) > 16 && this.mast > 0.01) {
            this.phase = 'foldMove'; return;
          }
          this.routeTo(w, st.x, st.z);
        }
        this.phase = 'travel'; t.state = 'travelling';
        return;
      }
      case 'foldMove': {
        this.setState('stowing');
        if (this.packUp(w, dt)) this.phase = 'pick';
        return;
      }
      case 'travel': {
        this.mode = 0;
        this.swing = approach(this.swing, 0, dt * 1.2);
        this.casing = approach(this.casing, 0, dt * 0.8);
        this.kelly = approach(this.kelly, 0.35, dt * 0.8);
        this.setState('travel');
        if (this.drive(w, dt)) {
          this.phase = 'setup'; t.state = 'preparing';
        }
        return;
      }
      case 'setup': {
        this.speed = 0;
        const aim = Math.atan2(this.pileX - this.x, this.pileZ - this.z);
        const targetSwing = angleDiff(this.yaw, aim);
        this.swing = approach(this.swing, targetSwing, dt * 1.1);
        this.mast = approach(this.mast, 1, dt * 0.45);
        this.setState('setup');
        if (this.mast >= 0.999 && Math.abs(this.swing - targetSwing) < 0.04 && this.stateT >= PILE_RIG.alignDuration) {
          this.phase = 'drill'; this.workT = 0; t.state = 'executing';
        }
        return;
      }
      case 'drill': {
        this.speed = 0;
        this.mode = cast ? 1 : 2;
        if (cast) {
          const e = b.elems[this.curIdx];
          if (!e || (e.st & F.CONC)) { this.phase = 'pick'; return; }
          this.workT += dt * w.workFactor();
          const p = Math.min(1, this.workT / PILE_RIG.castDuration);
          e.wk = p;
          if (p < 0.12) {
            this.setState('casing');
            this.casing = p / 0.12;
            this.kelly = 0.85 - this.casing * 0.55;
            this.auger += dt * 4;
          } else if (p < 0.52) {
            this.setState('drilling');
            const u = (p - 0.12) / 0.40;
            this.casing = 1;
            // cyclic auger plunges & spoil lifts (4 cycles)
            this.kelly = 0.15 + 0.72 * (0.5 - 0.5 * Math.cos(u * Math.PI * 8));
            this.auger += dt * 7.5;
          } else if (p < 0.74) {
            this.setState('cage');
            const u = (p - 0.52) / 0.22;
            this.casing = 1;
            this.kelly = 0.9 - u * 0.7;
          } else if (p < 0.94) {
            this.setState('tremie');
            const u = (p - 0.74) / 0.20;
            this.casing = 1;
            this.kelly = 0.2 + u * 0.65;
          } else {
            this.setState('extract');
            const u = (p - 0.94) / 0.06;
            this.casing = Math.max(0, 1 - u);
            this.kelly = 0.85;
          }
          if (((w.tick + this.id) & 7) === 0) b.version++;
          if (p >= 1) {
            e.st |= F.CONC; e.fill = 1; e.pourT = w.gm; e.wk = 0;
            w.inv.pay(w.gm, e.vol * CONCRETE_COST_M3, 'concrete');
            w.stats.add('concrete', e.vol);
            const wp = w.findWP(t.b, 'piling');
            if (wp) {
              const k = wp.items.indexOf(e.id);
              if (k >= 0 && wp.claim[k] !== -1) { wp.claim[k] = -1; wp.done++; }
            }
            b.version++;
            this.phase = 'pick';
          }
        } else {
          const pObj = pit?.piles[this.curIdx];
          if (!pObj || pObj.driven >= 1) { this.phase = 'pick'; return; }
          this.setState('driving');
          this.workT += dt * w.workFactor();
          const u = Math.min(1, this.workT / PILE_RIG.soldierDuration);
          pObj.driven = u;
          this.kelly = 0.95 - u * 0.75 + Math.sin(w.t * 28) * 0.02;
          this.auger += dt * 3;
          pit.wallVer++;
          if (u >= 1) {
            pObj.driven = 1;
            pit.wallVer++;
            this.phase = 'raiseHammer';
            this.setState('liftingHammer');
          }
        }
        return;
      }
      case 'raiseHammer': {
        this.speed = 0;
        if (this.stateT >= PILE_RIG.hammerLiftDuration) this.phase = 'pick';
        return;
      }
      case 'stow': {
        this.setState('stowing');
        if (this.packUp(w, dt)) {
          w.tasks.complete(w, t);
          this.phase = '';
        }
        return;
      }
    }
  }
}
