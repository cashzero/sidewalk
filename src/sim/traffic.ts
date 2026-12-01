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

  /** Distance the vehicle can advance before a conflict. */
  gapAhead(w: World, v: Vehicle): number {
    const S = this.samp.get(v.id);
    if (!S || !S.length) return 99;
    let gap = 99, blocker = 0;
    const look = S[S.length - 1] + 6;
    const near = this.near(v.x, v.z, look + 12, this.tmp);
    for (const o of near) {
      if (o === v || o.id === v.ignoreId || (o as any).ignoreId === v.id) continue;
      if (Math.abs(o.y - v.y) > 2.5) continue;
      const isW = o.kind === 'worker';
      const oR = isW ? 0.35 : o.halfW;
      const thr = v.halfW + oR + 0.25;
      const fx = Math.sin(o.yaw), fz = Math.cos(o.yaw);
      const hl = isW ? 0 : Math.max(0, o.halfL - o.halfW);
      const rear = o instanceof Vehicle ? Math.max(0, o.rearExtent() - o.halfW) : hl;
      const ax = o.x - fx * rear, az = o.z - fz * rear, bx = o.x + fx * hl, bz = o.z + fz * hl;
      // static body check
      for (let k = 0; k < S.length; k += 3) {
        if (S[k + 2] >= gap) break;
        if (segDist(S[k], S[k + 1], ax, az, bx, bz) < thr) {
          // ignore bodies we already overlap with that are behind our front (side-by-side)
          if (S[k + 2] < 0.01) {
            const rx = o.x - v.x, rz = o.z - v.z;
            const fwd = rx * Math.sin(v.yaw) * v.moveDir + rz * Math.cos(v.yaw) * v.moveDir;
            if (fwd < 0) break;
          }
          gap = S[k + 2]; blocker = o.id; break;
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

  /** Pedestrian check: is a vehicle body right in front of (x,z) along heading? */
  pedestrianBlocked(x: number, z: number, yaw: number, selfId: number): boolean {
    const near = this.near(x, z, 6, this.tmp);
    const fx = Math.sin(yaw), fz = Math.cos(yaw);
    for (const o of near) {
      if (o.id === selfId || o.kind === 'worker') continue;
      if (!(o instanceof Vehicle) || o.speed < 0.3) continue;
      const rx = o.x - x, rz = o.z - z;
      const f = rx * fx + rz * fz, l = Math.abs(rx * fz - rz * fx);
      if (f > 0 && f < o.halfL + 1.6 && l < o.halfW + 0.8) return true;
    }
    return false;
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
