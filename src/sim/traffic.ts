// Traffic: spatial hashing, intent sampling and conflict resolution between
// moving bodies (vehicles, machines, pedestrians) plus ambient city traffic.
import type { World } from './world.ts';
import type { Entity } from './entity.ts';
import { Vehicle } from './vehicle.ts';
import { EDGE_PORTS } from './layout.ts';

const CELL = 10;
/** The spatial hash's cells over the map and a margin round it (x −120…120, z −100…100) are kept in an array, any
 *  further out in a map: the same cells, met in the same order. */
const GX0 = -12, GZ0 = -10, GW = 24, GH = 20;
/** Bodies further than a threshold by more than this are not looked at more closely (rounding is far smaller). */
const CULL = 1e-3;

function segDist(px: number, pz: number, ax: number, az: number, bx: number, bz: number): number {
  const vx = bx - ax, vz = bz - az;
  const l2 = vx * vx + vz * vz;
  let t = l2 > 0 ? ((px - ax) * vx + (pz - az) * vz) / l2 : 0;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  return Math.hypot(px - (ax + vx * t), pz - (az + vz * t));
}

/** A spatial hash of bodies in CELL-sized cells: those of the map and a margin round it in an array, any further out in
 *  a map. `near` meets cells column by column and, within one, bodies in the order they were added. */
class Grid {
  private cells: Entity[][] = Array.from({ length: GW * GH }, () => []);
  /** How many of a cell's bodies are this step's: its array is written over from the start, not emptied (emptying one
   *  gives up its storage, made again at the next body: every cell in use, every step). What lies past the count is
   *  left over from earlier steps and never read. */
  private count = new Int32Array(GW * GH);
  private used = new Int32Array(GW * GH);
  private usedN = 0;
  private far = new Map<number, Entity[]>();
  clear() {
    for (let k = 0; k < this.usedN; k++) this.count[this.used[k]] = 0;
    this.usedN = 0;
    if (this.far.size) this.far.clear();
  }
  add(e: Entity) {
    const cx = Math.floor(e.x / CELL), cz = Math.floor(e.z / CELL), i = cx - GX0, j = cz - GZ0;
    if (i >= 0 && i < GW && j >= 0 && j < GH) {
      const c = i * GH + j, n = this.count[c];
      if (!n) this.used[this.usedN++] = c;
      this.cells[c][n] = e; this.count[c] = n + 1;
      return;
    }
    const k = (cx + 50) * 1000 + (cz + 50);
    let arr = this.far.get(k);
    if (!arr) { arr = []; this.far.set(k, arr); }
    arr.push(e);
  }
  near(x: number, z: number, r: number, out: Entity[]) {
    out.length = 0;
    const c0 = Math.floor((x - r) / CELL), c1 = Math.floor((x + r) / CELL);
    const d0 = Math.floor((z - r) / CELL), d1 = Math.floor((z + r) / CELL);
    for (let cx = c0; cx <= c1; cx++) for (let cz = d0; cz <= d1; cz++) {
      const i = cx - GX0, j = cz - GZ0;
      if (i >= 0 && i < GW && j >= 0 && j < GH) {
        const c = i * GH + j, arr = this.cells[c];
        for (let q = 0, n = this.count[c]; q < n; q++) out.push(arr[q]);
      } else if (this.far.size) {
        const arr = this.far.get((cx + 50) * 1000 + (cz + 50));
        if (arr) for (let q = 0; q < arr.length; q++) out.push(arr[q]);
      }
    }
    return out;
  }
}

/** Bounding box [x0, z0, x1, z1] of the points of `P` (x, z first in each record of `stride`, from record `from` on),
 *  grown by `grow`, written into `out`. */
function box(P: number[], stride: number, grow: number, out: number[], from = 0): number[] {
  let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
  for (let k = from; k + 1 < P.length; k += stride) {
    const x = P[k], z = P[k + 1];
    if (x < x0) x0 = x; if (x > x1) x1 = x; if (z < z0) z0 = z; if (z > z1) z1 = z;
  }
  out[0] = x0 - grow; out[1] = z0 - grow; out[2] = x1 + grow; out[3] = z1 + grow;
  return out;
}
/** Gap between box `b` and the box (x0, z0)–(x1, z1) along the axis they are furthest apart on (0 if they overlap):
 *  never more than the distance between any point of one and any point of the other. */
function gapTo(b: number[], x0: number, z0: number, x1: number, z1: number): number {
  return Math.max(0, x0 - b[2], b[0] - x1, z0 - b[3], b[1] - z1);
}
const BOX_S = [0, 0, 0, 0], BOX_R = [0, 0, 0, 0], BOX_O = [0, 0, 0, 0], BOX_U = [0, 0, 0, 0];

export class Traffic {
  /** Every body; the vehicles among them alone (added in the same order: near() of it is near() of all of them
   *  without the rest, for the checks that look at vehicles only). */
  private bodies = new Grid();
  private vehicles = new Grid();
  private samp = new Map<number, number[]>();
  private pool: number[][] = [];
  carTarget = 12;
  spawnT = 0;

  key(cx: number, cz: number) { return (cx + 50) * 1000 + (cz + 50); }

  /** Called at the start of each tick: rebuild hash & publish intents. */
  prepare(w: World) {
    this.bodies.clear(); this.vehicles.clear();
    for (const a of this.samp.values()) this.pool.push(a);
    this.samp.clear();
    w.roads.load.fill(0);
    for (let li = 0; li < w.list.length; li++) {
      const e = w.list[li];
      if (!e.active || e.removed) continue;
      if (!this.isBody(e)) continue;
      this.bodies.add(e);
      if (e instanceof Vehicle) this.vehicles.add(e);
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
    // (a building's elevator car rides in its shaft, inside the core walls, never on anyone's way; and until it is
    // put in, it is not there at all: none of these hold up anything on the ground)
    if (e.kind === 'towerCrane' || e.kind === 'hoist' || e.kind === 'elevator') return false;
    return true;
  }
  near(x: number, z: number, r: number, out: Entity[]) { return this.bodies.near(x, z, r, out); }
  private tmp: Entity[] = [];
  private rPose: number[] = [];

  private maskTick = -1; private maskPad = 0;
  private wMask: Uint8Array | null = null;
  /** Nav mask covering active stationary vehicles for pedestrian pathfinding (cached per tick). */
  workerMask(w: World, pad = 0.6): Uint8Array {
    // (kept for the step, for the margin it was made with: asked for with a narrower one, it used to come back as wide)
    if (this.wMask && this.maskTick === w.t && this.maskPad === pad) return this.wMask;
    const caps: { ax: number; az: number; bx: number; bz: number; r: number }[] = [];
    for (const e of w.list) {
      if (!(e instanceof Vehicle) || e.removed || !e.active || e.offsite || e.kind === 'car' || e.kind === 'towerCrane' || e.kind === 'hoist') continue;
      if (Math.abs(e.speed) > 0.3 && !e.arrived) continue;
      const fx = Math.sin(e.yaw), fz = Math.cos(e.yaw);
      const hl = Math.max(0, e.halfL - e.halfW), rear = Math.max(0, e.rearExtent() - e.halfW);
      caps.push({ ax: e.x - fx * rear, az: e.z - fz * rear, bx: e.x + fx * hl, bz: e.z + fz * hl, r: e.halfW });
    }
    this.wMask = w.nav.bodyMask(caps, pad);
    this.maskTick = w.t; this.maskPad = pad;
    return this.wMask;
  }
  /** Active vehicle whose body (grown by `m` m) contains ground point (x, z), or null. */
  inVehicle(x: number, z: number, m = 0.55): Vehicle | null {
    const near = this.vehicles.near(x, z, 10, this.tmp);
    for (let ni = 0; ni < near.length; ni++) {
      const o = near[ni];
      if (!(o instanceof Vehicle) || o.removed || !o.active || o.offsite || o.kind === 'towerCrane' || o.kind === 'hoist') continue;
      const fx = Math.sin(o.yaw), fz = Math.cos(o.yaw), dx = x - o.x, dz = z - o.z;
      const f = dx * fx + dz * fz, l = Math.abs(dx * fz - dz * fx);
      if (f > -o.rearExtent() - m && f < o.halfL + m && l < o.halfW + m) return o;
    }
    return null;
  }
  /** Moving vehicle whose imminent path (within 8 m ahead) sweeps through ground point (x, z), or null. */
  approachingVehicle(x: number, z: number, margin = 0.85): Vehicle | null {
    const near = this.vehicles.near(x, z, 14, this.tmp);
    for (let ni = 0; ni < near.length; ni++) {
      const o = near[ni];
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
    // the boxes round the samples and the rail's poses: a body further from a box than a check's threshold cannot
    // meet that check, which is then skipped (the same bodies in the same order, so the same gap and blocker)
    const sb = box(S, 3, 0, BOX_S);
    const vlead0 = rEnd > 0 ? (v.route[v.ci]?.rev ? -Math.max(0, v.rearExtent() - v.halfW) : Math.max(0, v.halfL - v.halfW)) : 0;
    const rb = rEnd > 0 ? box(this.rPose, 4, Math.abs(vlead0), BOX_R) : BOX_R;
    // both boxes in one, and how far from the vehicle a worker can be caught by the check of its front and sides
    const ub = BOX_U;
    ub[0] = sb[0]; ub[1] = sb[1]; ub[2] = sb[2]; ub[3] = sb[3];
    if (rEnd > 0) { ub[0] = Math.min(ub[0], rb[0]); ub[1] = Math.min(ub[1], rb[1]); ub[2] = Math.max(ub[2], rb[2]); ub[3] = Math.max(ub[3], rb[3]); }
    const frontR = Math.abs(v.moveDir) === 1 ? Math.max(v.rearExtent(), v.halfL) + 1.0 + v.halfW + 0.85 + CULL : Infinity;
    const near = this.near(v.x, v.z, look + 12, this.tmp);
    for (let ni = 0; ni < near.length; ni++) {
      const o = near[ni];
      if (o === v || o.id === v.ignoreId || (o as any).ignoreId === v.id) continue;
      if (Math.abs(o.y - v.y) > 2.5) continue;
      const isW = o.kind === 'worker';
      const oR = isW ? 0.45 : o.halfW;
      const thr = v.halfW + oR + 0.25;
      const hl = isW ? 0 : Math.max(0, o.halfL - o.halfW);
      const rear = o instanceof Vehicle ? Math.max(0, o.rearExtent() - o.halfW) : hl;
      // a first look from the body's middle (all of it lies within e of it each way): far from both boxes by more
      // than the larger threshold, out of reach of the front check, and not a moving vehicle to cross paths with
      const e = Math.max(hl, rear);
      if (gapTo(ub, o.x - e, o.z - e, o.x + e, o.z + e) >= thr + CULL
        && !(isW && Math.abs(o.x - v.x) < frontR && Math.abs(o.z - v.z) < frontR)
        && (isW || !(o instanceof Vehicle) || o.speed < 0.4 || !this.samp.get(o.id))) continue;
      const fx = Math.sin(o.yaw), fz = Math.cos(o.yaw);
      const ax = o.x - fx * rear, az = o.z - fz * rear, bx = o.x + fx * hl, bz = o.z + fz * hl;
      const ox0 = Math.min(ax, bx), ox1 = Math.max(ax, bx), oz0 = Math.min(az, bz), oz1 = Math.max(az, bz);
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
      if (!isW && rEnd > 0 && o instanceof Vehicle && gapTo(rb, ox0, oz0, ox1, oz1) < v.halfW + o.halfW + 0.08 + CULL) {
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
      if (gapTo(sb, ox0, oz0, ox1, oz1) < thr + CULL) for (let k = 0; k < S.length; k += 3) {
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
      if (R.length > 3) { const ob = box(R, 3, 0, BOX_O, 3); if (gapTo(sb, ob[0], ob[1], ob[2], ob[3]) >= thr2 + CULL) continue; }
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
    const near = this.vehicles.near(x, z, 18, this.tmp);
    for (let ni = 0; ni < near.length; ni++) {
      const o = near[ni];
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
