// Traffic: spatial hashing, intent sampling and conflict resolution between
// moving bodies (vehicles, machines, pedestrians) plus ambient city traffic.
import type { World } from './world.ts';
import type { Entity } from './entity.ts';
import { Vehicle } from './vehicle.ts';
import { EDGE_PORTS } from './layout.ts';

const CELL = 10;

function segDist(px: number, pz: number, ax: number, az: number, bx: number, bz: number): number {
  const vx = bx - ax, vz = bz - az;
  const l2 = vx * vx + vz * vz;
  let t = l2 > 0 ? ((px - ax) * vx + (pz - az) * vz) / l2 : 0;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  return Math.hypot(px - (ax + vx * t), pz - (az + vz * t));
}

export class Traffic {
  private grid = new Map<number, Entity[]>();
  private samp = new Map<number, number[]>();
  private pool: number[][] = [];
  carTarget = 12;
  spawnT = 0;

  key(cx: number, cz: number) { return (cx + 50) * 1000 + (cz + 50); }

  /** Called at the start of each tick: rebuild hash & publish intents. */
  prepare(w: World) {
    this.grid.clear();
    for (const a of this.samp.values()) this.pool.push(a);
    this.samp.clear();
    w.roads.load.fill(0);
    for (const e of w.list) {
      if (!e.active || e.removed) continue;
      if (!this.isBody(e)) continue;
      const k = this.key(Math.floor(e.x / CELL), Math.floor(e.z / CELL));
      let arr = this.grid.get(k); if (!arr) { arr = []; this.grid.set(k, arr); } arr.push(e);
      if (e instanceof Vehicle && !e.arrived) {
        const s = this.pool.pop() ?? [];
        const look = Math.max(7, (e.speed * e.speed) / (2 * e.decel) + 7);
        e.samples(s, look);
        this.samp.set(e.id, s);
      }
      if (e instanceof Vehicle && e.speed < 0.3 && !e.arrived) {
        const ti = Math.floor((e.x + 104) / 4), tj = Math.floor((e.z + 84) / 4);
        if (ti >= 0 && tj >= 0 && ti < 52 && tj < 42) w.roads.load[tj * 52 + ti] += 1;
      }
    }
  }
  isBody(e: Entity): boolean {
    if (e.kind === 'worker') return (e as any).mode === 'g' && (e as any).onSite;
    if (e.kind === 'towerCrane' || e.kind === 'hoist') return false;
    return true;
  }
  near(x: number, z: number, r: number, out: Entity[]) {
    out.length = 0;
    const c0 = Math.floor((x - r) / CELL), c1 = Math.floor((x + r) / CELL);
    const d0 = Math.floor((z - r) / CELL), d1 = Math.floor((z + r) / CELL);
    for (let cx = c0; cx <= c1; cx++) for (let cz = d0; cz <= d1; cz++) {
      const arr = this.grid.get(this.key(cx, cz)); if (arr) for (const e of arr) out.push(e);
    }
    return out;
  }
  private tmp: Entity[] = [];
  private rPose: number[] = [];

  private maskTick = -1;
  private wMask: Uint8Array | null = null;
  /** Nav mask covering active stationary vehicles for pedestrian pathfinding (cached per tick). */
  workerMask(w: World, pad = 0.6): Uint8Array {
    if (this.wMask && this.maskTick === w.t) return this.wMask;
    const caps: { ax: number; az: number; bx: number; bz: number; r: number }[] = [];
    for (const e of w.list) {
      if (!(e instanceof Vehicle) || e.removed || !e.active || e.offsite || e.kind === 'car' || e.kind === 'towerCrane' || e.kind === 'hoist') continue;
      if (Math.abs(e.speed) > 0.3 && !e.arrived) continue;
      const fx = Math.sin(e.yaw), fz = Math.cos(e.yaw);
      const hl = Math.max(0, e.halfL - e.halfW), rear = Math.max(0, e.rearExtent() - e.halfW);
      caps.push({ ax: e.x - fx * rear, az: e.z - fz * rear, bx: e.x + fx * hl, bz: e.z + fz * hl, r: e.halfW });
    }
    this.wMask = w.nav.bodyMask(caps, pad);
    this.maskTick = w.t;
    return this.wMask;
  }
  /** Active vehicle whose body (grown by `m` m) contains ground point (x, z), or null. */
  inVehicle(x: number, z: number, m = 0.55): Vehicle | null {
    const near = this.near(x, z, 10, this.tmp);
    for (const o of near) {
      if (!(o instanceof Vehicle) || o.removed || !o.active || o.offsite || o.kind === 'towerCrane' || o.kind === 'hoist') continue;
      const fx = Math.sin(o.yaw), fz = Math.cos(o.yaw), dx = x - o.x, dz = z - o.z;
      const f = dx * fx + dz * fz, l = Math.abs(dx * fz - dz * fx);
      if (f > -o.rearExtent() - m && f < o.halfL + m && l < o.halfW + m) return o;
    }
    return null;
  }
  /** Moving vehicle whose imminent path (within 8 m ahead) sweeps through ground point (x, z), or null. */
  approachingVehicle(x: number, z: number, margin = 0.85): Vehicle | null {
    const near = this.near(x, z, 14, this.tmp);
    for (const o of near) {
      if (!(o instanceof Vehicle) || o.removed || !o.active || o.offsite || o.kind === 'car' || Math.abs(o.speed) < 0.25) continue;
      const S = this.samp.get(o.id);
      if (!S || !S.length) continue;
      const thr = o.halfW + margin;
      for (let k = 0; k < S.length && S[k + 2] <= 8; k += 3) {
        if (Math.hypot(S[k] - x, S[k + 1] - z) < thr) return o;
      }
    }
    return null;
  }

  /** Distance the vehicle can advance before a conflict. */
  gapAhead(w: World, v: Vehicle): number {
    const S = this.samp.get(v.id);
    if (!S || !S.length) return 99;
    let gap = 99, blocker = 0;
    const look = S[S.length - 1] + 6;
    // tight-radius rail sweep (forklift in yard, T23): check exact planned poses up to S's lookahead instead of
    // coarse forward circles that falsely catch vehicles parked beside a short arc
    const rEnd = v.poseR() > 0 && v.poseR() <= 3 ? v.railPoses(this.rPose, Math.max(4, S[S.length - 1])) : 0;
    const near = this.near(v.x, v.z, look + 12, this.tmp);
    for (const o of near) {
      if (o === v || o.id === v.ignoreId || (o as any).ignoreId === v.id) continue;
      if (Math.abs(o.y - v.y) > 2.5) continue;
      const isW = o.kind === 'worker';
      const oR = isW ? 0.45 : o.halfW;
      const thr = v.halfW + oR + 0.25;
      const fx = Math.sin(o.yaw), fz = Math.cos(o.yaw);
      const hl = isW ? 0 : Math.max(0, o.halfL - o.halfW);
      const rear = o instanceof Vehicle ? Math.max(0, o.rearExtent() - o.halfW) : hl;
      const ax = o.x - fx * rear, az = o.z - fz * rear, bx = o.x + fx * hl, bz = o.z + fz * hl;
      // static body check: for workers, also check the vehicle's own front/side sweep (long vehicles' mid-body
      // swings inward on turns and S[0] begins at the leading bumper halfL ahead of centre)
      if (isW) {
        const vfx = Math.sin(v.yaw) * v.moveDir, vfz = Math.cos(v.yaw) * v.moveDir;
        const rx = o.x - v.x, rz = o.z - v.z, vf = rx * vfx + rz * vfz, vl = Math.abs(rx * vfz - rz * vfx);
        const lead = v.moveDir < 0 ? v.rearExtent() : v.halfL;
        if (vf > -0.3 && vf < lead + 1.0 && vl < v.halfW + (Math.abs(v.steer) > 0.05 ? 0.85 : 0.6)) {
          gap = 0; blocker = o.id; continue;
        }
      }
      // planned rail vs vehicle (docs/TRAFFIC.md T23): check swept leading + centre circles along exact planned poses
      // instead of coarse forward extrapolation so a turning forklift does not falsely brake for a flatbed beside its arc
      if (!isW && rEnd > 0 && o instanceof Vehicle) {
        const ch = v.route[v.ci];
        const vlead = ch?.rev ? -Math.max(0, v.rearExtent() - v.halfW) : Math.max(0, v.halfL - v.halfW);
        const thrR = v.halfW + o.halfW + 0.08;
        for (let k = 0; k < this.rPose.length; k += 4) {
          const dd = this.rPose[k + 3];
          if (dd >= gap) break;
          const px = this.rPose[k], pz = this.rPose[k + 1], py = this.rPose[k + 2];
          const vfx = Math.sin(py), vfz = Math.cos(py);
          if (segDist(px + vfx * vlead, pz + vfz * vlead, ax, az, bx, bz) < thrR
            || segDist(px, pz, ax, az, bx, bz) < thrR) {
            gap = Math.max(0, dd - 0.3); blocker = o.id; break;
          }
        }
      }
      for (let k = 0; k < S.length; k += 3) {
        if (S[k + 2] >= gap) break;
        if (!isW && rEnd > 0 && S[k + 2] <= rEnd) continue;
        const hit = segDist(S[k], S[k + 1], ax, az, bx, bz) < thr
          || (isW && k > 0 && segDist(o.x, o.z, S[k - 3], S[k - 2], S[k], S[k + 1]) < thr);
        if (hit) {
          // ignore bodies we already overlap with that are behind our front (side-by-side)
          if (S[k + 2] < 0.01) {
            const rx = o.x - v.x, rz = o.z - v.z;
            const fwd = rx * Math.sin(v.yaw) * v.moveDir + rz * Math.cos(v.yaw) * v.moveDir;
            if (fwd < 0) break;
          }
          gap = Math.max(0, S[k + 2] - (isW ? 0.5 : 0)); blocker = o.id; break;
        }
      }
      // dynamic crossing check
      if (isW || !(o instanceof Vehicle) || o.speed < 0.4) continue;
      const R = this.samp.get(o.id);
      if (!R) continue;
      const thr2 = v.halfW + o.halfW + 0.3;
      let hit = false;
      for (let k = 0; k < S.length && !hit; k += 3) {
        if (S[k + 2] >= gap) break;
        for (let m = 3; m < R.length; m += 3) {
          const dx = S[k] - R[m], dz = S[k + 1] - R[m + 1];
          if (dx * dx + dz * dz < thr2 * thr2) {
            const tA = S[k + 2] / Math.max(v.speed, 1.5), tB = R[m + 2] / Math.max(o.speed, 1.5);
            if (tB + 0.3 < tA || (Math.abs(tA - tB) <= 0.3 && o.id < v.id)) {
              const g = Math.max(0, S[k + 2] - 2.5);
              if (g < gap) { gap = g; blocker = o.id; }
            }
            hit = true; break;
          }
        }
      }
    }
    v.blocker = blocker;
    return gap;
  }

  /** Pedestrian check: vehicle blocking the next step from (x,z) along `yaw` (either its body or its approaching path). */
  pedestrianCheck(x: number, z: number, yaw: number, selfId: number): Vehicle | null {
    const fx = Math.sin(yaw), fz = Math.cos(yaw);
    const nx1 = x + fx * 0.35, nz1 = z + fz * 0.35;
    const nx2 = x + fx * 0.85, nz2 = z + fz * 0.85;
    const near = this.near(x, z, 18, this.tmp);
    for (const o of near) {
      if (o.id === selfId || !(o instanceof Vehicle) || o.removed || !o.active || o.offsite || o.kind === 'towerCrane' || o.kind === 'hoist') continue;
      const ofx = Math.sin(o.yaw), ofz = Math.cos(o.yaw), m = 0.55;
      const inO = (px: number, pz: number) => {
        const dx = px - o.x, dz = pz - o.z, f = dx * ofx + dz * ofz, l = Math.abs(dx * ofz - dz * ofx);
        return f > -o.rearExtent() - m && f < o.halfL + m && l < o.halfW + m;
      };
      if (inO(nx1, nz1) || inO(nx2, nz2)) {
        // if already inside, allow stepping strictly outward (increasing distance to vehicle centre)
        if (!inO(x, z) || Math.hypot(nx1 - o.x, nz1 - o.z) <= Math.hypot(x - o.x, z - o.z)) return o;
      }
      // approaching moving vehicle whose imminent path sweeps across our next step (if already inside the path,
      // allow stepping strictly outward so makeWay can walk off the road instead of freezing in the lane)
      if (Math.abs(o.speed) >= 0.2) {
        const S = this.samp.get(o.id);
        if (S && S.length) {
          const thr = o.halfW + 1.15;
          const reach = Math.max(10, Math.abs(o.speed) * 3.2);
          const distToPath = (px: number, pz: number) => {
            let best = segDist(px, pz, o.x, o.z, S[0], S[1]);
            for (let k = 0; k < S.length && S[k + 2] <= reach; k += 3) {
              best = Math.min(best, Math.hypot(S[k] - px, S[k + 1] - pz));
              if (k > 0) best = Math.min(best, segDist(px, pz, S[k - 3], S[k - 2], S[k], S[k + 1]));
            }
            return best;
          };
          const dNext = distToPath(nx2, nz2);
          if (dNext < thr) {
            const dCur = distToPath(x, z);
            if (dCur >= thr || dNext <= dCur + 0.05) return o;
          }
        }
      }
    }
    return null;
  }
  /** Pedestrian check: is a vehicle body right in front of (x,z) along heading? */
  pedestrianBlocked(x: number, z: number, yaw: number, selfId: number): boolean {
    return !!this.pedestrianCheck(x, z, yaw, selfId);
  }

  /** Ambient city traffic. */
  updateCity(w: World, dt: number) {
    const night = w.clock.hour < 6 || w.clock.hour >= 22;
    this.carTarget = night ? 4 : w.clock.hour >= 7 && w.clock.hour <= 9 || w.clock.hour >= 17 && w.clock.hour <= 19 ? 16 : 11;
    this.spawnT -= dt;
    let n = 0;
    for (const e of w.list) if (e.kind === 'car' && !e.removed) n++;
    if (n < this.carTarget && this.spawnT <= 0) {
      this.spawnT = w.rng.range(2, 6);
      const a = w.rng.pick(EDGE_PORTS);
      let b = w.rng.pick(EDGE_PORTS);
      if (b.id === a.id) b = EDGE_PORTS[(EDGE_PORTS.indexOf(a) + 3) % EDGE_PORTS.length];
      w.spawnCar(a.id, b.id);
    }
  }
}
