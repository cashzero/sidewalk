import type { World } from '../world.ts';
import type { Task } from '../tasks.ts';
import { Vehicle } from '../vehicle.ts';
import { angleDiff, approach, approachAngle, clamp, type Rect } from '../../core/math.ts';
import { BUCKET_VOL, TRUCK_SOIL_CAP, LOADER_BUCKET, LOT, SOIL_FEE } from '../config.ts';
import { TW, SURF } from '../terrain.ts';
import { DOZER_RIPPER, EXCAVATOR, excavatorArmTip, excavatorIk, excavatorLevelCurl, excavatorTooth, excavatorToothLink,
  vehicleGroundFrame } from '../earthmoverGeometry.ts';
import { tileCx, tileCz, zoneById } from '../layout.ts';

// ===================================================================== Excavator
export class Excavator extends Vehicle {
  swing = 0; boom = 0.5; arm = -1.7; bucket = 0.6; fill = 0;
  pr = 5; ph = 1.0;        // arm-tip target in house plane (r, h)
  sV = 0;
  phase = '';
  dv = -1;                 // dig vertex
  dumpTruck = 0;
  reposT = 0;
  lr = 4; lh = 3; ls = 0;
  constructor() {
    super(); this.zoneLocks = false;
    this.kind = 'excavator'; this.tracked = true; this.halfL = 2.4; this.halfW = 1.6;
    this.maxV = 1.6; this.accel = 0.5; this.turnR = 2.5; this.pivot = 0.35; this.wheelR = 0.35;
    this.j = [0, 0, 0, 0.5, -1.7, 0.6, 0];
  }
  canTake(_w: World, t: Task) { return t.type === 'dig'; }
  onAssign(_w: World, t: Task) { this.phase = 'go'; t.state = 'assigned'; }
  override available(w: World) { return this.active && this.taskId === 0 && w.isWorkTime(); }

  /** IK solve arm tip at (r,h) in house plane. */
  private ik(r: number, h: number) {
    const { boom, arm } = excavatorIk(r, h, EXCAVATOR.stick);
    this.boom = boom; this.arm = arm;
  }
  private aimSwing(dt: number, swing: number) {
    const error = angleDiff(this.swing, swing);
    this.sV = approach(this.sV, clamp(error * 1.6, -0.75, 0.75), 1.2 * dt);
    this.swing += this.sV * dt;
    return error;
  }
  /** Move toward a pose; returns true when settled. */
  private pose(dt: number, swingT: number, r: number, h: number, bucketT: number, rate = 2.4): boolean {
    const es = this.aimSwing(dt, swingT);
    const dr = r - this.pr, dh = h - this.ph, d = Math.hypot(dr, dh);
    const st = Math.min(d, rate * dt);
    if (d > 1e-4) { this.pr += (dr / d) * st; this.ph += (dh / d) * st; }
    this.bucket = approach(this.bucket, bucketT, 1.7 * dt);
    this.ik(this.pr, this.ph);
    return Math.abs(es) < 0.03 && d < 0.06 && Math.abs(this.bucket - bucketT) < 0.04;
  }
  private cutPose(w: World, dt: number, swing: number, targetR: number, curl: number, depth: number) {
    const prev = excavatorTooth(this.boom, this.arm, this.bucket);
    const previousCurl = this.bucket, nextCurl = approach(previousCurl, curl, dt * 1.7);
    const error = this.aimSwing(dt, swing);
    const ground = (x: number, z: number) => w.groundY(x, z);
    const { y, pitch, roll } = vehicleGroundFrame(ground, this.x, this.z, this.yaw, this.halfL, this.halfW);
    const cp = Math.cos(pitch), sp = Math.sin(pitch), cr = Math.cos(roll), sr = Math.sin(roll);
    const cs = Math.cos(this.swing), ss = Math.sin(this.swing), cy = Math.cos(this.yaw), sy = Math.sin(this.yaw);
    const groundPoint = (r: number, h: number) => {
      const rx = ss * r + EXCAVATOR.x * cs, rz = cs * r - EXCAVATOR.x * ss;
      const tx = cr * rx - sr * h, ty = sr * rx + cr * h, tz = cp * rz - sp * ty;
      const x = this.x + cy * tx + sy * tz, z = this.z - sy * tx + cy * tz;
      return { x, z, h: y + cp * ty + sp * rz };
    };
    const contactHeight = (r: number) => {
      // One more sample accounts for the small horizontal offset when the chassis is tilted.
      let h = prev.h;
      for (let i = 0; i < 2; i++) {
        const tip = groundPoint(r, h);
        h += (ground(tip.x, tip.z) - depth - tip.h) / (cp * cr);
      }
      return h;
    };

    const verticalStep = dt * 2.65;
    let r = approach(prev.r, targetR, dt * 1.5);
    let desired = contactHeight(r);
    const here = contactHeight(prev.r);
    if (Math.abs(desired - prev.h) > verticalStep) {
      // Slow the pullback at a cut face so the linear tooth speed can follow the terrain slope.
      const slope = Math.abs(desired - here);
      const room = verticalStep - Math.abs(here - prev.h);
      r = prev.r + (r - prev.r) * clamp(room / Math.max(0.001, slope), 0, 1);
      desired = contactHeight(r);
    }
    const solve = (curl: number, r: number, h: number) => {
      const link = excavatorToothLink(curl);
      const minRadius = EXCAVATOR.baseZ + Math.sqrt(Math.max(0,
        (Math.abs(EXCAVATOR.boom - Math.hypot(link.r, link.h)) + 0.31) ** 2 - (h - EXCAVATOR.baseY) ** 2));
      const pose = excavatorIk(Math.max(r, minRadius), h, link.r, link.h);
      const tooth = excavatorTooth(pose.boom, pose.arm, curl);
      return { pose, tooth, point: groundPoint(tooth.r, tooth.h), minRadius };
    };
    let h = approach(prev.h, desired, verticalStep);
    let next = solve(nextCurl, r, h);
    this.bucket = nextCurl;
    if (next.point.h < ground(next.point.x, next.point.z) - 0.13 || Math.abs(next.tooth.r - prev.r) > 0.15) {
      // Near the minimum reach curl can push the tip sideways into the cut face.
      // Hold that joint for this frame while the boom gives the tooth clearance.
      this.bucket = previousCurl;
      desired = here + 0.045;
      h = approach(prev.h, desired, verticalStep);
      next = solve(previousCurl, prev.r, h);
    }
    const { pose, tooth, point, minRadius } = next;
    this.boom = pose.boom; this.arm = pose.arm;
    const tip = excavatorArmTip(this.boom, this.arm);
    this.pr = tip.r; this.ph = tip.h;
    return {
      x: point.x, z: point.z,
      inCut: Math.abs(point.h - ground(point.x, point.z)) < 0.18 && Math.abs(error) < 0.2,
      done: Math.abs(tooth.r - Math.max(targetR, minRadius)) < 0.09 && Math.abs(error) < 0.04
        && Math.abs(this.bucket - curl) < 0.06 && Math.abs(h - desired) < 0.10,
    };
  }
  private rel(px: number, pz: number) {
    const ang = Math.atan2(px - this.x, pz - this.z);
    return { swing: angleDiff(this.yaw, ang), r: Math.hypot(px - this.x, pz - this.z) };
  }
  override update(w: World, dt: number) {
    this.stateT += dt;
    const t = this.taskId ? w.tasks.get(this.taskId) : undefined;
    if (t && t.type === 'dig') this.dig(w, t, dt);
    else {
      this.wait = '';
      this.pose(dt, 0, 4.2, 0.6, 1.2, 1.5);
      if (!this.arrived) this.drive(w, dt);
      this.setState('idle');
    }
    this.j[2] = this.swing; this.j[3] = this.boom; this.j[4] = this.arm; this.j[5] = this.bucket; this.j[6] = this.fill;
  }
  private dig(w: World, t: Task, dt: number): boolean {
    const pit = w.earth.pits[t.d.pit];
    if (!pit || pit.done) { w.tasks.complete(w, t); return false; }
    switch (this.phase) {
      case 'go': {
        // travel into the pit zone, then pick a stand
        if (this.zoneId !== pit.zone) {
          const stand = pit.bestStand(w, pit.entry.x, pit.entry.z, this.others(w, t.d.pit)) ?? pit.entry;
          if (!this.plan(w, { zone: pit.zone, target: stand })) { this.wait = 'route'; return false; }
          this.phase = 'travel'; t.state = 'travelling';
        } else this.phase = 'select';
        return false;
      }
      case 'travel':
        this.pose(dt, 0, 4.5, 1.2, 1.4, 1.5);
        this.setState('travel');
        if (this.drive(w, dt)) { this.phase = 'select'; t.state = 'preparing'; }
        return true;
      case 'select': {
        this.dv = pit.digTarget(w, this.x, this.z);
        if (this.dv < 0) {
          const stand = pit.bestStand(w, this.x, this.z, this.others(w, t.d.pit));
          if (!stand) { w.tasks.complete(w, t); return false; }
          if (Math.hypot(stand.x - this.x, stand.z - this.z) < 0.8) { this.reposT += dt; if (this.reposT > 5) { w.tasks.complete(w, t); } return false; }
          this.reposT = 0;
          delete pit.spots[this.id];
          if (this.plan(w, { zone: pit.zone, target: stand })) { this.phase = 'travel'; this.setState('reposition'); t.state = 'travelling'; }
          return false;
        }
        if (!pit.spots[this.id] || Math.hypot(pit.spots[this.id].x - this.x, pit.spots[this.id].z - this.z) > 7.5 || !pit.spotValid(w, pit.spots[this.id])) {
          const spot = pit.truckSpot(w, this.x, this.z);
          if (spot) pit.spots[this.id] = spot;
        }
        this.phase = this.fill > 0.05 ? 'toDump' : 'toDig'; t.state = 'executing';
        return true;
      }
      case 'toDig': case 'penetrate': case 'drag': {
        const vx = (this.dv % TW) + LOT.x0, vz = ((this.dv / TW) | 0) + LOT.z0;
        const hv = w.terrain.h[this.dv] - this.y;
        const { swing, r } = this.rel(vx, vz);
        this.setState('digging');
        if (this.phase === 'toDig' && this.pose(dt, swing, r + 0.5, hv + 1.6, -0.5)) { this.phase = 'penetrate'; this.stateT = 0; }
        else if (this.phase === 'penetrate') {
          const tooth = this.cutPose(w, dt, swing, r + 0.17, -0.2, 0.04);
          if ((tooth.done && tooth.inCut) || this.stateT > 4) { this.phase = 'drag'; this.stateT = 0; }
        }
        else if (this.phase === 'drag') {
          // the bucket fills progressively as it is dragged through the cut (terrain follows step by step)
          const tooth = this.cutPose(w, dt, swing, Math.max(2.3, r - 0.86), 1.24, 0.065);
          const done = tooth.done || this.stateT > 5.0 || this.fill >= 0.999;
          const room = BUCKET_VOL * (1 - this.fill);
          const want = tooth.inCut ? Math.min(room, BUCKET_VOL * 0.73 * dt) : 0;
          const dx = tooth.x - vx, dz = tooth.z - vz;
          const offset = Math.min(0.72, 0.78 / Math.max(0.1, Math.hypot(dx, dz)));
          if (want > 1e-4) this.fill += w.terrain.dig(vx + dx * offset, vz + dz * offset, want, 1.35) / BUCKET_VOL;
          if (!done) return true;
          const got = this.fill * BUCKET_VOL;
          this.phase = got > 0.05 ? 'lift' : 'select';
          this.lr = Math.max(3.5, this.pr - 0.6); this.lh = Math.max(this.ph, 1.0) + 2.6;
          const spot = pit.spots[this.id];
          this.ls = spot ? this.swing + angleDiff(this.swing, this.rel(spot.x, spot.z).swing) * 0.3 : this.swing;
          w.stats.add('dug', got);
        }
        return true;
      }
      case 'lift': {
        this.setState('digging');
        // keep the load mouth-up: while the stick is still tucked in under the machine, a full curl would tip the
        // mouth forward, so curl only as far as holds it level, reaching full curl as the stick swings out
        const carry = clamp(excavatorLevelCurl(this.boom, this.arm), 1.0, 1.85);
        if (this.pose(dt, this.ls, this.lr, this.lh, carry)) this.phase = 'toDump';
        return true;
      }
      case 'toDump': {
        const bay = !!zoneById.get(pit.zone)?.lane;
        const tid = bay ? (w.locks.m['slot:' + this.id]?.holders[0] ?? 0) : pit.loading[this.id];
        const truck = tid && pit.loading[this.id] === tid ? (w.ent(tid) as DumpTruck | undefined) : undefined;
        if (!truck || !truck.active || truck.state !== 'loading') {
          this.wait = 'noTruck'; this.setState('waitTruck');
          this.pose(dt, this.swing, this.lr, this.lh, 1.85, 1);
          // if digging cut off the truck route to our loading spot, pick a fresh reachable spot
          this.reposT += dt;
          if (this.reposT > 8) {
            this.reposT = 0;
            const cur = pit.spots[this.id];
            const from = pit.shallow ? pit.anchor : pit.entry;
            const ok = !!cur && pit.spotValid(w, cur) && !!w.nav.find(from.x, from.z, cur.x, cur.z, 1, 6000);
            if (!ok) {
              const fresh = pit.truckSpot(w, this.x, this.z);
              if (fresh) pit.spots[this.id] = fresh;
              else {
                // stand itself is cut off from trucks: step back toward the entrance with the bucket held up
                const stand = pit.bestStand(w, this.x, this.z, this.others(w, t.d.pit));
                if (stand && Math.hypot(stand.x - this.x, stand.z - this.z) >= 0.8 && this.plan(w, { zone: pit.zone, target: stand })) {
                  delete pit.spots[this.id];
                  this.phase = 'travel'; this.setState('reposition'); t.state = 'travelling';
                  return false;
                }
              }
            }
          }
          return false;
        }
        this.reposT = 0;
        this.wait = '';
        const bx = truck.x - Math.sin(truck.yaw) * 1.6, bz = truck.z - Math.cos(truck.yaw) * 1.6;
        const { swing, r } = this.rel(bx, bz);
        this.setState('loading');
        if (this.pose(dt, swing, r, truck.y - this.y + 4.1, 1.85)) this.phase = 'dump';
        return true;
      }
      case 'dump': {
        const bay = !!zoneById.get(pit.zone)?.lane;
        const tid = bay ? (w.locks.m['slot:' + this.id]?.holders[0] ?? 0) : pit.loading[this.id];
        const truck = tid && pit.loading[this.id] === tid ? (w.ent(tid) as DumpTruck | undefined) : undefined;
        // soil pours out once the bucket has opened past ~1.1 rad, landing in the bed as it goes
        const done = this.pose(dt, this.swing, this.pr, this.ph, -0.9, 0.01);
        const pour = done ? this.fill : this.bucket < 1.1 ? Math.min(this.fill, 0.85 * dt) : 0;
        if (pour > 0) { this.fill -= pour; if (truck) truck.load += pour * BUCKET_VOL; }
        if (done) {
          this.fill = 0; this.phase = 'select';
          if (truck && truck.load >= TRUCK_SOIL_CAP - BUCKET_VOL * 0.6) truck.loaded = true;
        }
        return true;
      }
    }
    return false;
  }
  private others(w: World, pitId: string) {
    const out: { x: number; z: number }[] = [];
    for (const e of w.list) if (e.kind === 'excavator' && e.id !== this.id && e.taskId) { const t = w.tasks.get(e.taskId); if (t && t.d.pit === pitId) out.push({ x: e.x, z: e.z }); }
    return out;
  }
}

// ===================================================================== Dump truck
export class DumpTruck extends Vehicle {
  load = 0; bed = 0; loaded = false; phase = ''; offDest = '';
  spotKey = '';
  idleT = 0;
  retries = 0;
  lastLoad = 0; loadIdle = 0; parkT = 0;   // loading-progress watchdog
  constructor() {
    super();
    this.kind = 'dumpTruck'; this.halfL = 4.3; this.halfW = 1.25; this.maxV = 7.5; this.turnR = 7; this.wheelR = 0.55; this.wheelBase = 4.6;
    this.j = [0, 0, 0, 0];
  }
  canTake(w: World, t: Task) {
    if (t.type !== 'haul' || this.load >= 0.5) return false;
    if (t.d.src === 'pit') {
      const pit = w.earth.pits[t.d.pit];
      if (!pit || pit.done) return false;
      const exc = w.ent(t.d.exc);
      const et = exc && !exc.removed && exc.taskId ? w.tasks.get(exc.taskId) : undefined;
      if (!et || et.type !== 'dig' || et.d.pit !== t.d.pit || (et.state !== 'executing' && (exc as Vehicle).zoneId !== pit.zone)) return false;
      const zk = 'z:' + pit.zone;
      if (this.zoneId !== pit.zone && !this.held.includes(zk)) {
        const l = w.locks.m[zk];
        if (l && l.holders.length >= l.cap) return false;
      }
    }
    return true;
  }
  onAssign(w: World, t: Task) {
    if (this.offsite) {
      // called directly from off site: re-enter at the port where we left (no position jump)
      const x = this.x, z = this.z;
      this.spawnAt(w, this.offDest || 'EN');
      this.x = x; this.z = z; this.snapshot();
      this.bed = 0; this.load = 0;
    }
    if (t.d.src === 'pit') {
      const pit = w.earth.pits[t.d.pit];
      if (pit) {
        const zk = 'z:' + pit.zone;
        if (!this.held.includes(zk) && w.locks.acquire(zk, this.id)) this.held.push(zk);
      }
    }
    this.phase = 'go'; t.state = 'assigned'; this.loaded = false; this.lastLoad = this.load; this.loadIdle = 0; this.parkT = 0;
  }
  override available(w: World) { return (this.active || this.offsite) && this.taskId === 0 && w.isWorkTime(); }
  override update(w: World, dt: number) {
    this.stateT += dt;
    if (this.offsite) {
      this.offT -= dt;
      if (this.offT > 0) return;
      if (this.phase === 'buying') {
        const x = this.x, z = this.z;
        this.spawnAt(w, this.offDest || 'EN');
        this.x = x; this.z = z; this.snapshot();
        this.bed = 0; this.load = TRUCK_SOIL_CAP; this.phase = 'deliver';
        return;
      }
      // finished dumping off site: complete the haul task while off site so pit-called dispatch can
      // assign us directly, or reserve a parking bay before driving back onto the map
      if (this.taskId) {
        const t = w.tasks.get(this.taskId);
        if (t) w.tasks.complete(w, t);
        this.load = 0; this.phase = '';
      }
      const x = this.x, z = this.z, yaw = this.yaw;
      this.spawnAt(w, this.offDest || 'EN');
      this.x = x; this.z = z; this.snapshot();
      this.bed = 0;
      if (!w.logistics.parkVehicle(this, true, false)) {
        // no free parking bay to reserve: stay off site (available for pit-called dispatch during work hours)
        this.yaw = yaw; this.offsite = true; this.active = false;
        this.offT = 5; this.wait = 'queue'; this.setState('offsite');
      }
      return;
    }
    const t = this.taskId ? w.tasks.get(this.taskId) : undefined;
    if (t && t.type === 'haul') this.haul(w, t, dt);
    else this.idle(w, dt);
    this.j[2] = this.bed; this.j[3] = this.load;
  }
  idle(w: World, dt: number) {
    this.ignoreId = 0;
    if (!this.arrived) { this.drive(w, dt); return; }
    this.idleT += dt;
    this.setState('idle');
    this.wait = '';
    if (!this.zoneId || this.idleT > 12) { this.idleT = 0; this.park(w); }
  }
  /** Backfill soil bought in: drive off site empty, come back loaded, tip it on the stockpile. */
  private fetchSoil(w: World, t: Task, dt: number) {
    this.idleT = 0;
    switch (this.phase) {
      case 'go':
        if (!this.plan(w, { port: 'EN' })) { this.wait = 'route'; return; }
        this.offDest = 'EN'; this.phase = 'toSupplier'; t.state = 'travelling'; this.setState('fetching');
        if (this.offsite) { this.offT = 55; this.phase = 'buying'; w.inv.pay(w.gm, SOIL_FEE, 'soil'); this.setState('offsite'); }
        break;
      case 'toSupplier':
        if (this.drive(w, dt) && this.offsite) { this.offT = 55; this.phase = 'buying'; w.inv.pay(w.gm, SOIL_FEE, 'soil'); this.setState('offsite'); }
        break;
      case 'deliver':
        if (!this.toStockpile(w)) { this.wait = 'route'; return; }
        t.d.dumpTo = 'stockpile'; this.phase = 'toDump'; t.state = 'completing'; this.setState('hauling');
        break;
      case 'toDump':
        if (this.drive(w, dt)) { this.phase = 'tip'; this.stateT = 0; this.setState('dumping'); }
        break;
      case 'tip': case 'lower':
        this.tipStep(w, t, dt);
        break;
    }
  }
  /** Drive to the stockpile and back up against the toe of the pile: in at the entrance, pull
   *  forward and round until the nose points at the gate road, then reverse up to the pile. */
  private toStockpile(w: World): boolean {
    if (!this.plan(w, { zone: 'stockpile' })) return false;
    const st = w.earth.dumpStand(w) ?? { x: 57.8, z: 18.6 };
    this.appendLeg([{ x: 57.4, z: 18.7 }, { x: 58.3, z: 18.0 }, { x: st.x + 0.5, z: 17.0 }], false);
    this.appendLeg([{ x: st.x + 0.2, z: 17.9 }, { x: st.x, z: st.z }], true);
    return true;
  }
  /** Raise the bed and let the load run out behind the truck onto the stockpile, then lower it. */
  private tipStep(w: World, t: Task, dt: number) {
    if (this.phase === 'tip') {
      this.bed = Math.min(1, this.bed + dt / 4);
      if (this.bed > 0.45 && this.load > 0) {
        const rx = this.x - Math.sin(this.yaw) * 5.3, rz = this.z - Math.cos(this.yaw) * 5.3;
        const v = Math.min(this.load, dt * 3.2);
        this.load -= v;
        w.terrain.deposit(rx, rz, v, 2.4, 0.75, w.earth.stockRect);
      }
      if (this.bed >= 1 && this.load <= 0.01) { this.phase = 'lower'; w.earth.onHaulDumped(w, t, false); }
    } else {
      this.bed = Math.max(0, this.bed - dt / 3);
      if (this.bed <= 0) { this.load = 0; this.phase = ''; w.tasks.complete(w, t); }
    }
  }
  /** Give up an (empty) haul: free the loading slot and let the idle logic park the truck. */
  private dropHaul(w: World, t: Task, pit: { loading: Record<number, number>; zone: string } | undefined) {
    if (pit && pit.loading[t.d.exc] === this.id) pit.loading[t.d.exc] = 0;
    // part loaded: leave with what is in the bed (a truck parked with soil in it can never take
    // another haul — it sat idle while the excavator waited for trucks)
    if (this.load >= 0.5) { this.loaded = true; this.dock = null; this.retries = 0; this.phase = 'loading'; return; }
    w.locks.dequeueAll(this.id);
    if (pit) {
      // already past the holding bay (holding the lane): leave the pit the normal way, whose exit
      // hands everything back; otherwise give back the zone place and the loading slot now
      const lane = zoneById.get(pit.zone)?.lane;
      if (lane && this.held.includes(lane)) this.zoneId = pit.zone;
      if (this.zoneId !== pit.zone) for (const h of [...this.held]) if (h === 'z:' + pit.zone || h.startsWith('slot:')) this.releaseLock(w, h);
    }
    this.dock = null; this.ignoreId = 0; this.phase = '';
    w.stats.count('haulDropped');
    w.tasks.complete(w, t);
    // don't finish driving into the pit for a job that no longer exists: head for parking now
    // (leaving the pit zone releases its lock for the next truck)
    this.route = []; this.ci = 0; this.arrived = true; this.idleT = 0;
    this.park(w);
  }
  /** Off to a parking bay (assigned before setting off); none free: wait off site — out through
   *  the site gate to the EN junction, back when there is room (see roomOnSite). */
  private park(w: World) {
    if (w.logistics.parkVehicle(this, true, false)) return;
    if (this.plan(w, { port: 'EN' })) {
      this.offDest = 'EN';
      this.offT = this.offsite ? 5 : 0;
      if (this.offsite) { this.wait = 'queue'; this.setState('offsite'); }
    }
  }
  private haul(w: World, t: Task, dt: number) {
    const fromPit = t.d.src === 'pit';
    const pit = fromPit ? w.earth.pits[t.d.pit] : undefined;
    this.idleT = 0;
    // a haul belongs to one excavator digging one pit: once the pit is finished or the excavator
    // has moved on, an empty truck drops the job (the idle logic then parks it, leaving the pit
    // zone and releasing its lock) instead of trying to reach a loading spot that no longer exists
    if (fromPit && (this.phase === 'go' || this.phase === 'retry' || this.phase === 'toLoad' || this.phase === 'loading') && !this.loaded && this.load < 1) {
      const exc = w.ent(t.d.exc);
      const et = exc && !exc.removed && exc.taskId ? w.tasks.get(exc.taskId) : undefined;
      const valid = !!pit && !pit.done && !!et && et.type === 'dig' && et.d.pit === t.d.pit;
      if (!valid) { this.dropHaul(w, t, pit); return; }
    }
    if (t.d.src === 'import') { this.fetchSoil(w, t, dt); return; }
    switch (this.phase) {
      case 'go': {
        let ok: boolean;
        if (fromPit) {
          // only drive in once the excavator is actually digging there (a truck that went in early
          // sat on the ramp waiting to be loaded while the excavator waited to get past it)
          const et = w.tasks.get(w.ent(t.d.exc)!.taskId)!;
          if (et.state !== 'executing' && (w.ent(t.d.exc) as Vehicle).zoneId !== pit!.zone) {
            this.wait = 'noExcavator';
            // meanwhile keep heading for parking instead of stopping on the road (e.g. just hired and
            // still driving in from the gate); stranded outside any zone, ask for a bay now and then
            if (!this.arrived) this.drive(w, dt);
            else if (!this.zoneId && (this.parkT -= dt) <= 0) { this.parkT = 12; this.park(w); }
            return;
          }
          // a place in the pit zone (loading, or next in the holding bay) before setting off: the
          // others wait where they are parked instead of queuing on the road at the junction
          const zk = 'z:' + pit!.zone;
          if (this.zoneId !== pit!.zone && !this.held.includes(zk)) {
            if (!w.locks.acquire(zk, this.id)) {
              this.wait = 'queue';
              if (!this.arrived) this.drive(w, dt);
              else if ((!this.zoneId || this.zoneId === 'stockpile') && (this.parkT -= dt) <= 0) { this.parkT = 12; this.park(w); }
              return;
            }
            this.held.push(zk);
          }
          const spot = pit!.spots[t.d.exc];
          // one truck per excavator goes in (down the ramp / through the entrance); the next waits in
          // the holding bay outside for the loading slot and the free way in (a pit without a
          // holding bay: it waits inside, out of the way)
          const bay = !!zoneById.get(pit!.zone)?.lane;
          const busy = !bay && pit!.loading[t.d.exc] && pit!.loading[t.d.exc] !== this.id;
          const exc = w.ent(t.d.exc);
          const tgt = busy && exc ? pit!.waitPoint(w, exc.x, exc.z) : spot ? { x: spot.x, z: spot.z } : undefined;
          ok = this.plan(w, { zone: pit!.zone, target: tgt, wait: bay ? ['slot:' + t.d.exc] : undefined });
          this.spotKey = busy ? 'wait' : spot ? `${spot.x.toFixed(1)},${spot.z.toFixed(1)}` : '';
        } else ok = this.plan(w, { zone: 'stockpile', target: w.logistics.loaderTruckSpot() });
        if (!ok) {
          // no way to the loading spot right now: retry every few seconds, give the job up after a
          // few attempts (the truck parks; earthworks issues a fresh haul with a fresh spot)
          this.wait = 'route'; this.retries++;
          if (this.retries >= 4) { this.retries = 0; this.dropHaul(w, t, pit); return; }
          this.phase = 'retry'; this.stateT = 0;
          return;
        }
        this.retries = 0;
        this.phase = 'toLoad'; t.state = 'travelling'; this.setState('toLoad');
        break;
      }
      case 'retry':
        this.stateT += dt;
        if (this.stateT > 2) this.phase = 'go';
        break;
      case 'toLoad':
        if (fromPit && !this.arrived && this.spotKey !== 'wait') {
          // the excavator re-stood while we were on our way (or waiting in the holding bay): once
          // the slot and lane are ours, head for the new spot instead of the stale one next to its tracks
          const lane = zoneById.get(pit!.zone)?.lane, spot = pit!.spots[t.d.exc], r = pit!.rect;
          const sk = 'slot:' + t.d.exc;
          const key = spot ? `${spot.x.toFixed(1)},${spot.z.toFixed(1)}` : '';
          // (once past the holding bay with both slot and lane ours; a pit without one: once inside it)
          const inside = lane ? (this.held.includes(lane) && this.held.includes(sk)) : this.x > r.x0 && this.x < r.x1 && this.z > r.z0 && this.z < r.z1;
          if (spot && key !== this.spotKey && inside) {
            this.spotKey = key; this.zoneId = pit!.zone;
            this.plan(w, { zone: pit!.zone, target: { x: spot.x, z: spot.z }, wait: lane ? [sk] : undefined });
            break;
          }
        }
        if (this.drive(w, dt)) {
          if (fromPit) {
            const spot = pit!.spots[t.d.exc];
            const bay = !!zoneById.get(pit!.zone)?.lane;
            const sk = 'slot:' + t.d.exc;
            const wait = bay ? [sk] : undefined;
            if (bay && !this.held.includes(sk)) {
              // never enter loading without holding the excavator's slot lock
              if (spot && this.plan(w, { zone: pit!.zone, target: { x: spot.x, z: spot.z }, wait })) break;
              this.wait = 'queue'; this.setState('waitSlot'); break;
            }
            if (pit!.loading[t.d.exc] && pit!.loading[t.d.exc] !== this.id) {
              const other = w.ent(pit!.loading[t.d.exc]) as DumpTruck | undefined;
              if (other && other.taskId && !other.removed && (!bay || w.locks.m[sk]?.holders[0] === other.id)) { this.wait = 'queue'; this.setState('waitSlot'); break; }
              pit!.loading[t.d.exc] = 0;
            }
            if (this.spotKey === 'wait' && spot) { this.spotKey = ''; this.plan(w, { zone: pit!.zone, target: { x: spot.x, z: spot.z }, wait }); break; }
            const key = spot ? `${spot.x.toFixed(1)},${spot.z.toFixed(1)}` : '';
            if (spot && key !== this.spotKey && Math.hypot(spot.x - this.x, spot.z - this.z) > 1.2) {
              this.spotKey = key; this.plan(w, { zone: pit!.zone, target: { x: spot.x, z: spot.z }, wait }); break;
            }
            const exc = w.ent(t.d.exc);
            if (exc && Math.hypot(exc.x - this.x, exc.z - this.z) > 9) {
              // did not make it to the excavator: retry from here
              this.retries = (this.retries ?? 0) + 1;
              if (spot && this.retries < 4 && this.plan(w, { zone: pit!.zone, target: { x: spot.x, z: spot.z }, wait })) break;
              this.wait = 'route'; this.retries = 0; this.dropHaul(w, t, pit); return;
            }
            this.retries = 0;
            if (spot) this.dock = { x: spot.x, z: spot.z, yaw: this.yaw };
            pit!.loading[t.d.exc] = this.id;
            this.ignoreId = t.d.exc;
          }
          this.phase = 'loading'; this.setState('loading'); t.state = 'executing';
        }
        break;
      case 'loading': {
        this.wait = this.loaded ? '' : 'loading';
        // no bucket for a game hour: leave with what we have (or empty) instead of blocking the slot
        if (this.load > this.lastLoad + 0.01) { this.lastLoad = this.load; this.loadIdle = 0; } else this.loadIdle += dt;
        if (!this.loaded && this.loadIdle > 60) {
          this.loadIdle = 0;
          if (this.load >= 1) this.loaded = true;
          else if (fromPit) { this.dropHaul(w, t, pit); return; }
        }
        if (fromPit) {
          const spot = pit!.spots[t.d.exc];
          // excavator moved: follow the new spot
          if (spot && Math.hypot(spot.x - this.x, spot.z - this.z) > 3 && !this.loaded) {
            pit!.loading[t.d.exc] = 0; this.phase = 'go'; break;
          }
          const exc = w.ent(t.d.exc);
          if (!exc || !exc.taskId) this.loaded = this.loaded || this.load > 1;
          if (!exc || (!exc.taskId && this.load < 1)) { pit!.loading[t.d.exc] = 0; w.tasks.complete(w, t); this.phase = ''; return; }
        }
        if (this.loaded) {
          // (the loading spot stays ours until we have pulled away from it: the next truck used to
          // drive onto it while we were still standing there)
          this.dock = null;
          // excavated soil leaves the site; only when the player keeps backfill soil does the
          // stockpile take loads, and only up to what the backfills still need
          const toStock = fromPit && !w.settings.haulOffsite && !w.earth.stockFull(w) && w.earth.stockVolume(w) < w.earth.backfillReserve(w);
          t.d.dumpTo = toStock ? 'stockpile' : 'offsite';
          const ok = toStock ? this.toStockpile(w) : this.plan(w, { port: 'EN' });
          if (!ok) { this.wait = 'route'; return; }
          this.offDest = 'EN';
          this.phase = 'toDump'; this.setState('hauling'); t.state = 'completing';
          if (this.offsite) { this.offT = 55; w.earth.onHaulDumped(w, t, true); this.phase = 'offsite'; this.setState('offsite'); }
        }
        break;
      }
      case 'toDump':
        if (this.zoneId !== 'pitC' || this.stateT > 40) this.ignoreId = 0;
        if (fromPit && pit!.loading[t.d.exc] === this.id) {
          const spot = pit!.spots[t.d.exc];
          if (!spot || Math.hypot(spot.x - this.x, spot.z - this.z) > 10 || this.offsite) pit!.loading[t.d.exc] = 0;
        }
        if (this.drive(w, dt)) {
          if (this.offsite) { this.offT = 55; w.earth.onHaulDumped(w, t, true); this.phase = 'offsite'; this.setState('offsite'); }
          else { this.phase = 'tip'; this.stateT = 0; this.setState('dumping'); }
        }
        break;
      case 'tip': case 'lower':
        this.tipStep(w, t, dt);
        break;
      case 'offsite': case 'returned':
        this.load = 0; this.phase = ''; w.tasks.complete(w, t);
        break;
    }
  }
}

// ===================================================================== Wheel loader
export class Loader extends Vehicle {
  armL = 0.1; tilt = 0.2; fill = 0; phase = ''; truckId = 0; cycle = 0;
  tgt: { x: number; z: number; tx: number; tz: number } | null = null;
  bf: { x: number; z: number; dx: number; dz: number; bound: Rect } | null = null;
  constructor() {
    super(); this.zoneLocks = false;
    this.kind = 'loader'; this.halfL = 3.6; this.halfW = 1.35; this.maxV = 4; this.turnR = 5; this.pivot = 0.12; this.wheelR = 0.75; this.wheelBase = 3.2;
    this.j = [0, 0, 0.1, 0.2, 0];
  }
  canTake(_w: World, t: Task) { return t.type === 'loadOut' || t.type === 'backfill'; }
  onAssign(_w: World, t: Task) { this.phase = 'start'; t.state = 'assigned'; this.cycle = 0; }
  override available(w: World) { return this.active && this.taskId === 0 && w.isWorkTime(); }
  override update(w: World, dt: number) {
    this.stateT += dt;
    const t = this.taskId ? w.tasks.get(this.taskId) : undefined;
    if (t) this.work(w, t, dt);
    else { this.armL = approach(this.armL, 0.1, dt * 0.4); this.tilt = approach(this.tilt, 0.25, dt); if (!this.arrived) this.drive(w, dt); this.setState('idle'); this.wait = ''; }
    this.j[2] = this.armL; this.j[3] = this.tilt; this.j[4] = this.fill;
  }
  private moveTo(w: World, x: number, z: number, rev = false) {
    this.route = [{ p: [this.x, this.z, x, z], rev, vmax: rev ? 1.8 : 3, ev: [], len: Math.hypot(x - this.x, z - this.z) }];
    this.ci = 0; this.si = 0; this.arrived = false; this.destZone = this.zoneId; this.destPort = '';
    void w;
  }
  private work(w: World, t: Task, dt: number): boolean {
    const backfill = t.type === 'backfill';
    switch (this.phase) {
      case 'start':
        if (this.zoneId !== 'stockpile') { if (this.plan(w, { zone: 'stockpile' })) { this.phase = 'travel'; t.state = 'travelling'; } return false; }
        this.phase = 'pick'; return false;
      case 'travel': if (this.drive(w, dt)) this.phase = 'pick'; return true;
      case 'pick': {
        if (backfill) {
          this.bf = w.earth.backfillPoint(w, t.d.b);
          if (!this.bf) { w.tasks.complete(w, t); return false; }
        } else {
          const truck = w.logistics.loaderTruck(this);
          if (!truck) { this.wait = 'noTruck'; this.setState('waitTruck'); this.stateT = 0; return false; }
          this.truckId = truck.id;
          this.ignoreId = truck.id;
        }
        this.wait = '';
        this.tgt = w.earth.scoopPoint(w);
        if (!this.tgt) { w.tasks.complete(w, t); return false; }
        if (this.zoneId !== 'stockpile') { this.plan(w, { zone: 'stockpile', target: { x: this.tgt.x, z: this.tgt.z } }); this.phase = 'toPile'; }
        else { if (!this.plan(w, { zone: 'stockpile', target: { x: this.tgt.x, z: this.tgt.z } })) this.moveTo(w, this.tgt.x, this.tgt.z); this.phase = 'toPile'; }
        t.state = 'executing';
        return true;
      }
      case 'toPile':
        this.armL = approach(this.armL, 0.05, dt * 0.5); this.tilt = approach(this.tilt, -0.1, dt);
        this.setState('toPile');
        if (this.drive(w, dt)) { this.moveTo(w, this.tgt!.tx - Math.sign(this.tgt!.tx - this.tgt!.x) * 1.6, this.tgt!.tz); this.phase = 'crowd'; }
        return true;
      case 'crowd':
        this.setState('scooping');
        {
          // the bucket fills as it is pushed into the pile (the pile shrinks with it), the rest on the curl
          const done = this.drive(w, dt) || this.stateT > 8;
          const room = LOADER_BUCKET * (1 - this.fill);
          const want = done ? room : Math.min(room, LOADER_BUCKET * 0.35 * dt);
          if (want > 1e-4) this.fill += w.terrain.scoop(this.tgt!.tx, this.tgt!.tz, want, 0, 1.8) / LOADER_BUCKET;
          if (done) { this.phase = 'curl'; this.stateT = 0; }
        }
        return true;
      case 'curl':
        this.tilt = approach(this.tilt, 0.9, dt * 1.2); this.armL = approach(this.armL, 0.3, dt * 0.4);
        if (this.tilt >= 0.9) { this.moveTo(w, this.x - Math.sin(this.yaw) * 5, this.z - Math.cos(this.yaw) * 5, true); this.phase = 'back'; }
        return true;
      case 'back':
        if (this.drive(w, dt)) {
          if (backfill) { this.releaseLock(w, 'z:stockpile'); this.zoneId = ''; this.toPoint(w, this.bf!.x, this.bf!.z); }
          else {
            const truck = w.ent(this.truckId) as DumpTruck | undefined;
            if (!truck) { this.phase = 'pick'; return true; }
            const sx = truck.x - Math.sin(truck.yaw) * 1.6 + Math.cos(truck.yaw) * 4.2, sz = truck.z - Math.cos(truck.yaw) * 1.6 - Math.sin(truck.yaw) * 4.2;
            this.moveTo(w, sx, sz);
          }
          this.phase = 'toDump';
        }
        return true;
      case 'toDump': {
        this.armL = approach(this.armL, 1, dt * 0.35);
        this.setState('carrying');
        if (this.drive(w, dt)) { this.phase = 'dump'; this.stateT = 0; }
        return true;
      }
      case 'dump': {
        this.armL = approach(this.armL, 1, dt * 0.4);
        if (this.armL >= 1) this.tilt = approach(this.tilt, -0.7, dt * 1.1);
        // soil runs out as the bucket tips past level, into the truck bed (or the backfill) as it falls
        const pour = this.tilt <= -0.69 ? this.fill : this.tilt < 0 ? Math.min(this.fill, 1.3 * dt) : 0;
        if (pour > 0) {
          const vol = pour * LOADER_BUCKET;
          this.fill -= pour;
          if (backfill) {
            const pit = w.earth.pits[t.d.b];
            if (pit?.shallow) w.terrain.backfill(this.bf!.dx, this.bf!.dz, vol, 2.4, 0);
            else w.terrain.deposit(this.bf!.dx, this.bf!.dz, vol, 2.0, 0.9, this.bf!.bound);
          } else { const truck = w.ent(this.truckId) as DumpTruck | undefined; if (truck) truck.load += vol; }
        }
        if (this.tilt <= -0.69) {
          const truck = backfill ? undefined : w.ent(this.truckId) as DumpTruck | undefined;
          if (truck && truck.load >= TRUCK_SOIL_CAP - LOADER_BUCKET * 0.5) truck.loaded = true;
          this.fill = 0; this.cycle++;
          this.moveTo(w, this.x - Math.sin(this.yaw) * 4, this.z - Math.cos(this.yaw) * 4, true);
          this.phase = 'retreat';
        }
        return true;
      }
      case 'retreat':
        this.tilt = approach(this.tilt, 0.1, dt); this.armL = approach(this.armL, 0.2, dt * 0.4);
        if (this.drive(w, dt)) {
          if (backfill) {
            if (!w.earth.backfillPoint(w, t.d.b) || w.earth.stockVolume(w) < 3) { w.tasks.complete(w, t); this.returnToStock(w); return true; }
            this.returnToStock(w); this.phase = 'travel';
          } else {
            const truck = w.ent(this.truckId) as DumpTruck | undefined;
            if (!truck || truck.loaded) { this.truckId = 0; this.ignoreId = 0; if (w.earth.stockVolume(w) < w.earth.stockCap * 0.55) { w.tasks.complete(w, t); return true; } }
            this.phase = 'pick';
          }
        }
        return true;
    }
    return false;
  }
  private toPoint(w: World, x: number, z: number) {
    const path = w.nav.find(this.x, this.z, x, z, 1);
    const p = [this.x, this.z];
    if (path) for (const q of path) p.push(q.x, q.z); else p.push(x, z);
    let len = 0; for (let k = 2; k < p.length; k += 2) len += Math.hypot(p[k] - p[k - 2], p[k + 1] - p[k - 1]);
    this.route = [{ p, rev: false, vmax: 3, ev: [], len }]; this.ci = 0; this.si = 0; this.arrived = false; this.destZone = ''; this.destPort = '';
  }
  private returnToStock(w: World) {
    const sp = w.earth.scoopPoint(w);
    if (sp) this.toPoint(w, sp.x, sp.z); else this.toPoint(w, 59, 21);
    this.destZone = 'stockpile';
  }
}

// ===================================================================== Bulldozer
export class Bulldozer extends Vehicle {
  ripper = 0; blade = 0.6; bladeLoad = 0; phase = ''; lane = 0; lanes: number[][] = []; passN = 0;
  constructor() {
    super(); this.zoneLocks = false;
    this.kind = 'bulldozer'; this.tracked = true; this.halfL = 2.6; this.halfW = 1.7; this.maxV = 2.2; this.turnR = 2.5; this.pivot = 0.4; this.wheelR = 0.4;
    this.j = [0, 0, 0.6, 0, 0];
  }
  canTake(_w: World, t: Task) { return t.type === 'grade' || t.type === 'spread'; }
  onAssign(w: World, t: Task) {
    this.phase = 'start'; t.state = 'assigned'; this.lane = 0; this.passN = 0;
    this.lanes = this.buildLanes(w, t);
  }
  override available(w: World) { return this.active && this.taskId === 0 && w.isWorkTime(); }
  private buildLanes(w: World, t: Task): number[][] {
    const out: number[][] = [];
    if (t.d.road) {
      for (const ti of t.d.tiles as number[]) { const x = tileCx(ti % 52), z = tileCz((ti / 52) | 0); out.push([x - 3, z, x + 3, z]); }
      return out;
    }
    const r: Rect = t.d.rect;
    if (t.type === 'spread') {
      // stay well east of R3 (x=52) and south of the R3/R4 corner (z=36..40) so DZ-1 never clips road turns
      const x0 = Math.max(r.x0 + 2.5, 56.2);
      for (let z = r.z0 + 2.5; z <= Math.min(r.z1 - 3.0, 35.5); z += 3.2) out.push([x0, z, r.x1 - 1, z]);
      return out;
    }
    // push from east to west; excess soil is carried off the plot into a spoil berm
    for (let z = r.z0 + 1.6; z <= r.z1 - 1.6; z += 3.0) out.push([r.x1 + 0.5, z, r.x0 - 1.5, z]);
    void w;
    return out;
  }
  override update(w: World, dt: number) {
    this.stateT += dt;
    const t = this.taskId ? w.tasks.get(this.taskId) : undefined;
    if (t) this.work(w, t, dt);
    else { this.ripper = approach(this.ripper, 0, dt * 0.75); this.blade = approach(this.blade, 0.6, dt * 0.3); if (!this.arrived) this.drive(w, dt); this.setState('idle'); this.wait = ''; }
    this.j[2] = this.blade; this.j[3] = this.bladeLoad; this.j[4] = this.ripper;
  }
  override packUp(_w: World, dt: number): boolean {
    this.ripper = approach(this.ripper, 0, dt * 0.75);
    this.j[4] = this.ripper;
    return this.ripper === 0;
  }
  private zoneFor(t: Task) { return t.d.zone ?? (t.type === 'spread' ? 'stockpile' : ''); }
  private work(w: World, t: Task, dt: number): boolean {
    const lane = this.lanes[this.lane];
    switch (this.phase) {
      case 'start': {
        if (!lane) { w.tasks.complete(w, t); return false; }
        const z = this.zoneFor(t);
        const ok = z ? this.plan(w, { zone: z, target: { x: lane[0], z: lane[1] } }) : this.offroad(w, lane[0], lane[1]);
        if (!ok) { this.offroad(w, lane[0], lane[1]); }
        this.phase = 'toLane'; t.state = 'travelling';
        return false;
      }
      case 'toLane':
        this.blade = approach(this.blade, 0.6, dt * 0.4);
        this.setState('travel');
        if (this.drive(w, dt)) {
          this.straight(lane[0], lane[1], lane[2], lane[3], false, 1.3);
          this.phase = 'push'; t.state = 'executing';
        }
        return true;
      case 'push': {
        const fx = Math.sin(this.yaw), fz = Math.cos(this.yaw);
        const ripping = t.type === 'grade' && !t.d.road && this.passN === 0;
        if (ripping) {
          this.setState('ripping');
          this.ripper = Math.min(1, this.ripper + dt * 0.7);
          if (this.ripper < 1) return true;
          const sx = Math.abs(fz) >= Math.abs(fx) ? Math.sign(fz) : 0;
          const sz = sx === 0 ? -Math.sign(fx) : 0;
          const bounds = t.d.rect as Rect;
          for (const side of [-1, 0, 1]) {
            const x = this.x - fx * DOZER_RIPPER.rear + fz * side * DOZER_RIPPER.side;
            const z = this.z - fz * DOZER_RIPPER.rear - fx * side * DOZER_RIPPER.side;
            if (this.speed > 0.15 && x >= bounds.x0 && x <= bounds.x1 && z >= bounds.z0 && z <= bounds.z1) {
              w.terrain.rip(x, z, sx * (side || 1), sz * (side || 1), dt);
            }
          }
          if (this.drive(w, dt)) {
            this.straight(this.x, this.z, lane[0], lane[1], true, 2.0);
            this.phase = 'back';
          }
          return true;
        }
        this.blade = approach(this.blade, 0, dt * 0.6);
        this.setState('pushing');
        const bx = this.x + fx * 3.0, bz = this.z + fz * 3.0;
        if (this.blade < 0.05) {
          if (t.type === 'spread') {
            w.terrain.relax(bx, bz, 2.2, 0.55, 1, w.earth.stockRect);
          } else {
            const target = t.d.road ? 0 : (t.d.target ?? 0);
            const r: Rect | undefined = t.d.rect;
            if (!r || (bx >= r.x0 - 0.2 && bx <= r.x1 + 0.2)) this.bladeLoad = w.terrain.blade(bx, bz, this.yaw, 1.8, 0.6, target, this.bladeLoad, 4, dt * 0.5);
          }
        }
        if (this.drive(w, dt)) {
          if (this.bladeLoad > 0.05) {
            const spoil = t.d.rect && !t.d.road && t.type === 'grade' ? { x0: t.d.rect.x0 - 7, z0: t.d.rect.z0, x1: t.d.rect.x0 - 0.5, z1: t.d.rect.z1 } : undefined;
            w.terrain.deposit(bx + fx * 1.2, bz + fz * 1.2, this.bladeLoad, 1.8, 0.9, spoil);
            this.bladeLoad = 0;
          }
          this.straight(this.x, this.z, lane[0], lane[1], true, 2.0);
          this.phase = 'back';
        }
        return true;
      }
      case 'back':
        this.ripper = approach(this.ripper, 0, dt * 0.85);
        if (this.ripper > 0) return true;
        this.blade = approach(this.blade, 0.6, dt * 0.6);
        if (this.drive(w, dt)) {
          this.lane++;
          if (this.lane >= this.lanes.length) {
            this.passN++;
            if (t.d.road) { for (const ti of t.d.tiles as number[]) if (w.roads.plan[ti] === 1) w.roads.plan[ti] = 2; w.roads.version++; w.tasks.complete(w, t); return false; }
            if (t.type === 'spread') { w.tasks.complete(w, t); this.offroad(w, 60.5, 32); return false; }
            if (this.passN >= 4) { w.tasks.complete(w, t); return false; }
            this.lane = 0;
          }
          const nl = this.lanes[this.lane];
          this.offroad(w, nl[0], nl[1]);
          this.phase = 'toLane';
        }
        return true;
    }
    return false;
  }
  straight(x0: number, z0: number, x1: number, z1: number, rev: boolean, vmax: number) {
    this.route = [{ p: [this.x, this.z, x0, z0, x1, z1], rev, vmax, ev: [], len: Math.hypot(x0 - this.x, z0 - this.z) + Math.hypot(x1 - x0, z1 - z0) }];
    if (Math.hypot(x0 - this.x, z0 - this.z) < 0.5) this.route[0].p = [this.x, this.z, x1, z1], this.route[0].len = Math.hypot(x1 - this.x, z1 - this.z);
    this.ci = 0; this.si = 0; this.arrived = false; this.destZone = this.zoneId; this.destPort = '';
  }
  offroad(w: World, x: number, z: number): boolean {
    const path = w.nav.find(this.x, this.z, x, z, 2);
    const p = [this.x, this.z];
    if (path) for (const q of path) p.push(q.x, q.z); else p.push(x, z);
    let len = 0; for (let k = 2; k < p.length; k += 2) len += Math.hypot(p[k] - p[k - 2], p[k + 1] - p[k - 1]);
    this.route = [{ p, rev: false, vmax: 2, ev: [], len }]; this.ci = 0; this.si = 0; this.arrived = false; this.destZone = this.zoneId; this.destPort = '';
    return !!path;
  }
}

// ===================================================================== Road roller
export class Roller extends Vehicle {
  vib = 0; phase = ''; lane = 0; pass = 0; lanes: number[][] = [];
  constructor() {
    super(); this.zoneLocks = false;
    this.kind = 'roller'; this.halfL = 2.6; this.halfW = 1.1; this.maxV = 2.0; this.turnR = 4; this.pivot = 0.12; this.wheelR = 0.75;
    this.j = [0, 0, 0];
  }
  canTake(_w: World, t: Task) { return t.type === 'compact'; }
  onAssign(_w: World, t: Task) {
    this.phase = 'start'; this.lane = 0; this.pass = 0; t.state = 'assigned';
    const out: number[][] = [];
    if (t.d.road) for (const ti of t.d.tiles as number[]) { const x = tileCx(ti % 52), z = tileCz((ti / 52) | 0); out.push([x - 2.5, z - 1, x + 2.5, z - 1], [x - 2.5, z + 1, x + 2.5, z + 1]); }
    else { const r: Rect = t.d.rect; for (let z = r.z0 + 1.2; z <= r.z1 - 1.2; z += 1.9) out.push([r.x0 + 0.8, z, r.x1 - 0.8, z]); }
    this.lanes = out;
  }
  override available(w: World) { return this.active && this.taskId === 0 && w.isWorkTime(); }
  override update(w: World, dt: number) {
    this.stateT += dt;
    const t = this.taskId ? w.tasks.get(this.taskId) : undefined;
    if (t) this.work(w, t, dt);
    else { this.vib = 0; if (!this.arrived) this.drive(w, dt); this.setState('idle'); this.wait = ''; }
    this.j[2] = this.vib;
  }
  private compactUnder(w: World, dt: number) {
    const T = w.terrain;
    const fx = Math.sin(this.yaw), fz = Math.cos(this.yaw);
    let dirty = false, x0 = TW, z0 = 88, x1 = 0, z1 = 0;
    for (const s of [1.6, -1.6]) for (let l = -1; l <= 1; l++) {
      const x = this.x + fx * s + fz * l, z = this.z + fz * s - fx * l;
      const cx = Math.floor(x - LOT.x0), cz = Math.floor(z - LOT.z0);
      if (cx < 0 || cz < 0 || cx >= TW - 1 || cz >= 88) continue;
      const i = cz * (TW - 1) + cx;
      T.compact[i] = Math.min(1, T.compact[i] + dt * this.speed * 0.16);
      if (T.compact[i] >= 0.85 && T.surf[i] !== SURF.compacted && T.surf[i] !== SURF.gravel && T.surf[i] !== SURF.concrete) {
        T.surf[i] = SURF.compacted;
        dirty = true;
        if (cx < x0) x0 = cx; if (cz < z0) z0 = cz; if (cx + 1 > x1) x1 = cx + 1; if (cz + 1 > z1) z1 = cz + 1;
      }
    }
    if (dirty) T.markDirty(x0, z0, x1, z1);
  }
  private work(w: World, t: Task, dt: number): boolean {
    const lane = this.lanes[this.lane];
    switch (this.phase) {
      case 'start': {
        if (!lane) { w.tasks.complete(w, t); return false; }
        const ok = t.d.zone ? this.plan(w, { zone: t.d.zone, target: { x: lane[0], z: lane[1] } }) : false;
        if (!ok) this.offroad(w, lane[0], lane[1]);
        this.phase = 'toLane'; t.state = 'travelling';
        return false;
      }
      case 'toLane':
        this.vib = 0; this.setState('travel');
        if (this.drive(w, dt)) { this.line(lane[2], lane[3], false); this.phase = 'fwd'; t.state = 'executing'; }
        return true;
      case 'fwd': case 'rev':
        this.vib = 1; this.setState('compacting');
        this.compactUnder(w, dt);
        if (this.drive(w, dt)) {
          if (this.phase === 'fwd') { this.line(lane[0], lane[1], true); this.phase = 'rev'; }
          else {
            this.pass++;
            if (this.pass >= (t.d.passes ?? 2)) {
              this.pass = 0; this.lane++;
              if (this.lane >= this.lanes.length) {
                if (t.d.road) { for (const ti of t.d.tiles as number[]) if (w.roads.plan[ti] === 2) w.roads.plan[ti] = 3; w.roads.version++; }
                if (t.d.exitAfter) {
                  const pit = w.earth.pits[t.b];
                  if (!this.plan(w, { zone: 'plotD' })) { if (pit) this.offroad(w, pit.entry.x + 2, pit.entry.z); }
                  this.vib = 0; this.phase = 'exit'; t.state = 'completing'; return false;
                }
                w.tasks.complete(w, t); this.vib = 0; return false;
              }
              const nl = this.lanes[this.lane];
              this.offroad(w, nl[0], nl[1]); this.phase = 'toLane';
            } else { this.line(lane[2], lane[3], false); this.phase = 'fwd'; }
          }
        }
        return true;
      case 'exit':
        this.vib = 0; this.setState('travel');
        if (this.drive(w, dt)) { w.tasks.complete(w, t); return false; }
        return true;
    }
    return false;
  }
  line(x: number, z: number, rev: boolean) {
    this.route = [{ p: [this.x, this.z, x, z], rev, vmax: 1.5, ev: [], len: Math.hypot(x - this.x, z - this.z) }];
    this.ci = 0; this.si = 0; this.arrived = false; this.destZone = this.zoneId; this.destPort = '';
  }
  offroad(w: World, x: number, z: number) {
    const path = w.nav.find(this.x, this.z, x, z, 1);
    const p = [this.x, this.z];
    if (path) for (const q of path) p.push(q.x, q.z); else p.push(x, z);
    let len = 0; for (let k = 2; k < p.length; k += 2) len += Math.hypot(p[k] - p[k - 2], p[k + 1] - p[k - 1]);
    this.route = [{ p, rev: false, vmax: 2, ev: [], len }]; this.ci = 0; this.si = 0; this.arrived = false; this.destZone = this.zoneId; this.destPort = '';
  }
}
void approachAngle;
