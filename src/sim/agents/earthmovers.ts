import type { World } from '../world.ts';
import type { Task } from '../tasks.ts';
import { Vehicle, V_FREE, V_REV, keepRight, onRoad, rerouteOffroad, vehicleMask, type Chunk } from '../vehicle.ts';
import type { Entity } from '../entity.ts';
import { numSig, planPose, bodyFits, bodyRig, type PoseRig, type PosePlan } from '../posePlan.ts';
import { maneuver, ROAD } from '../maneuver.ts';
import type { Pose } from '../reedsShepp.ts';
import { angleDiff, approach, approachAngle, clamp, type Rect } from '../../core/math.ts';
import { BUCKET_VOL, TRUCK_SOIL_CAP, LOADER_BUCKET, LOT, SOIL_FEE } from '../config.ts';
import { TW, SURF } from '../terrain.ts';
import { BUCKET, DOZER_RIPPER, EXCAVATOR, TY, TZ, excavatorArmTip, excavatorCurlFor, excavatorFront, excavatorIk, excavatorLevelCurl,
  excavatorTooth, excavatorToothLink, vehicleGroundFrame } from '../earthmoverGeometry.ts';
import { tileCx, tileCz, zoneById, ZONES, BUILDINGS, bRect } from '../layout.ts';
import { LOADER_WAIT, LOADER_REACH, DRIVE_ON, SCRAPE_MAX, STOCK_FACE, takeStockFace, freeStockFace, onStockFace,
  PILE_BASE, PILE_MID, RAMP_TOP, BENCH_END, PUSH_HALF, REPOSE, pileEnvelope, type Pit } from '../earthworks.ts';

// ===================================================================== Excavator
/** How much deeper into the ground a front move may take it before it is held (m; numerical slack). */
const CLIP_TOL = 0.005;
/** Nearest the arm tip comes to the boom foot in a cut (m): a little outside the fold the arm-tip solution
 *  (excavatorIk) is limited to, so the arm lifts out of the cut from where the cut left it. */
const FOLD_MIN = Math.abs(EXCAVATOR.boom - EXCAVATOR.stick) + 0.32;
/** How long the arm tip, risen over a bank, keeps that height before it may come down again (s). */
const POSE_HOLD = 0.5;
/** Fastest the boom and stick joints turn (rad/s). */
const JOINT_V = 1.2;
/** Spacing of the clearance checks along a slew (rad; about 0.8 m at the bucket). */
const ARC_STEP = 0.12;
/** How long the teeth may be held up by the ground in the way before that cut is given up (s). */
const CUT_BLOCK_T = 0.35;
/** The bucket's curl going into the ground; where that would put the bowl, stick or boom into it, other digging
 *  angles are tried: the bucket floor this much steeper than the ground (rad). */
const PEN_CURL = -0.2, PEN_ATTACK = 0.6;
/** Digging angle pulling through the cut: the bucket floor this much steeper than the ground as the teeth start
 *  along it, turning to SCOOP_ATTACK (teeth up, the mouth toward the machine: it scoops) by the time it is SCOOP_FILL
 *  full (rad). */
const DRAG_ATTACK = 0.25, SCOOP_ATTACK = -0.5, SCOOP_FILL = 0.3;
/** Steepest the bucket floor may be once there is soil in it (house-plane angle, rad): its mouth no less than 0.35
 *  rad above the horizon, so nothing spills over the cutting edge, even pulled along a slope. */
const LOADED_FLOOR = Math.PI - 0.35 - (EXCAVATOR.mouth - Math.atan2(TY, TZ));
/** Half the bucket's width, out to its side cutters (m). */
const BUCKET_HALF = BUCKET.outer - 0.04;
/** The bucket closed all the way (its curl, rad). */
const CURL_MAX = 1.85;
/** Highest the arm tip carries a load (m above the tracks): above it the stick swings up so far that the bucket,
 *  closed all the way, tips its mouth toward the horizon. */
const CARRY_TOP = 6.5;
/** How deep into the layer being cut the bowl may go while it scoops it up (m below the teeth's allowance). */
const BOWL_IN_CUT = 0.3;

export class Excavator extends Vehicle {
  swing = 0; boom = 0.5; arm = -1.7; bucket = 0.6; fill = 0;
  pr = 5; ph = 1.0;        // arm-tip target in house plane (r, h)
  sV = 0;
  phase = '';
  dv = -1;                 // dig vertex
  dumpTruck = 0;
  reposT = 0;
  lr = 4; lh = 3; ls = 0;
  /** From this sim time on it looks at its trucks' loading spot again (reviewSpot). */
  spotTry = 0;
  /** How long the teeth have not got any nearer where the cut wants them (s), and the nearest they got (m): held up by
   *  the ground in the way, or short of a hollow the bowl does not fit down into (see cutPose). */
  cutBlockT = 0; cutBest = 1e9;
  /** How much longer the arm tip keeps the height it rose to over a bank (s, see pose). */
  poseHold = 0;
  /** Stands moved to in a row for soil the bucket got into from none of them cleanly (select): 0 once it digs. */
  reachMoves = 0;
  /** This cut's bucket curl going in (digAngle) and how high above the dig point the bucket comes in (m). */
  digCurl = -0.2; digAbove = 1.6;
  constructor() {
    super(); this.zoneLocks = false;
    this.kind = 'excavator'; this.tracked = true; this.halfL = 2.4; this.halfW = 1.6;
    this.maxV = 1.6; this.accel = 0.5; this.turnR = 2.5; this.pivot = 0.35; this.wheelR = 0.35;
    this.j = [0, 0, 0, 0.5, -1.7, 0.6, 0];
  }
  canTake(_w: World, t: Task) { return t.type === 'dig'; }
  onAssign(_w: World, t: Task) { this.phase = 'go'; t.state = 'assigned'; this.reposT = 0; }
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
  /**
   * Move toward a pose; returns true when settled. The front never goes further into the ground, now or anywhere on
   * the slew still to go: a move that would is replaced by one at the height it has (swinging on over a bank, the
   * load kept up until past it), or else the slew stops and the arm tip rises straight up until the way is clear.
   */
  private pose(w: World, dt: number, swingT: number, r: number, h: number, bucketT: number, rate = 2.4): boolean {
    const b0 = this.boom, a0 = this.arm;
    const settled = this.poseStep(w, dt, swingT, r, h, bucketT, rate);
    // (the joints turn no faster than they can: coming out of a cut folded in further than the arm-tip solution
    // reaches, the arm unfolds to it rather than jumping)
    if (Math.abs(this.boom - b0) <= JOINT_V * dt && Math.abs(this.arm - a0) <= JOINT_V * dt) return settled;
    this.boom = approach(b0, this.boom, JOINT_V * dt); this.arm = approach(a0, this.arm, JOINT_V * dt);
    const tip = excavatorArmTip(this.boom, this.arm);
    this.pr = tip.r; this.ph = tip.h;
    return false;
  }
  private poseStep(w: World, dt: number, swingT: number, r: number, h: number, bucketT: number, rate: number): boolean {
    const s0 = this.swing, r0 = this.pr, h0 = this.ph, c0 = this.bucket, b0 = this.boom, a0 = this.arm;
    const es = this.aimSwing(dt, swingT);
    const dr = r - this.pr, dh = h - this.ph, d = Math.hypot(dr, dh);
    const st = Math.min(d, rate * dt);
    if (d > 1e-4) { this.pr += (dr / d) * st; this.ph += (dh / d) * st; }
    // (just risen over a bank: kept up a moment rather than coming straight back down onto it)
    if (this.poseHold > 0) { this.poseHold = Math.max(0, this.poseHold - dt); this.ph = Math.max(this.ph, h0); }
    this.bucket = approach(this.bucket, bucketT, 1.7 * dt);
    this.ik(this.pr, this.ph);
    const settled = Math.abs(es) < 0.03 && d < 0.06 && Math.abs(this.bucket - bucketT) < 0.04;
    if (this.arcClip(w, this.swing, swingT, this.boom, this.arm, this.bucket) <= CLIP_TOL) return settled;
    for (const c of [this.bucket, c0]) {
      if (this.arcClip(w, this.swing, swingT, b0, a0, c) > CLIP_TOL) continue;
      this.boom = b0; this.arm = a0; this.pr = r0; this.ph = h0; this.bucket = c;
      return false;
    }
    const tip0 = excavatorArmTip(b0, a0), up = excavatorIk(tip0.r, tip0.h + rate * dt, EXCAVATOR.stick);
    const tip = excavatorArmTip(up.boom, up.arm);
    // (at the top of its reach: no way round, go on through)
    if (tip.h - tip0.h < 0.005) return settled;
    // curling on as it rises if that comes no deeper (a loaded bucket closing as it lifts out of the cut)
    const curlOn = this.arcClip(w, s0, swingT, up.boom, up.arm, this.bucket) <= Math.max(CLIP_TOL, this.arcClip(w, s0, swingT, up.boom, up.arm, c0));
    this.swing = s0; this.sV = 0; if (!curlOn) this.bucket = c0;
    this.boom = up.boom; this.arm = up.arm; this.pr = r0 + tip.r - tip0.r; this.ph = h0 + tip.h - tip0.h;
    this.poseHold = POSE_HOLD;
    return false;
  }
  /** Ground clearance of the front at these angles (frontClip) over the slew from `from` to `to`, looked at every
   *  ARC_STEP rad. */
  private arcClip(w: World, from: number, to: number, boom: number, arm: number, curl: number) {
    const d = angleDiff(from, to), n = Math.ceil(Math.abs(d) / ARC_STEP);
    // (the chassis sits the same way all along the slew: its frame found once)
    const frame = vehicleGroundFrame((x: number, z: number) => w.groundY(x, z), this.x, this.z, this.yaw, this.halfL, this.halfW);
    let worst = -Infinity;
    for (let k = 0; k <= n; k++) worst = Math.max(worst, this.frontClip(w, boom, arm, curl, 0, this.houseToWorld(w, from + (n ? d * k / n : 0), frame)));
    return worst;
  }
  /** World position of a house-plane point (reach r, height h, lateral offset s to the boom's left) at this swing,
   *  on the chassis as it sits tilted on the ground. */
  houseToWorld(w: World, swing = this.swing, frame?: { y: number; pitch: number; roll: number }): HouseAt {
    const ground = (x: number, z: number) => w.groundY(x, z);
    const { y, pitch, roll } = frame ?? vehicleGroundFrame(ground, this.x, this.z, this.yaw, this.halfL, this.halfW);
    const cp = Math.cos(pitch), sp = Math.sin(pitch), cr = Math.cos(roll), sr = Math.sin(roll);
    const cs = Math.cos(swing), ss = Math.sin(swing), cy = Math.cos(this.yaw), sy = Math.sin(this.yaw);
    const at: HouseAt = (r: number, h: number, s = 0) => {
      const ox = EXCAVATOR.x + s, rx = ss * r + ox * cs, rz = cs * r - ox * ss;
      const tx = cr * rx - sr * h, ty = sr * rx + cr * h, tz = cp * rz - sp * ty;
      const x = this.x + cy * tx + sy * tz, z = this.z - sy * tx + cy * tz;
      return { x, z, h: y + cp * ty + sp * rz };
    };
    at.of = this; at.F = [y, cp, sp, cr, sr, cs, ss, cy, sy];
    return at;
  }
  /**
   * How deep the front attachment would sink into the terrain at these joint angles (m; 0 or less: clear): the
   * deepest of the boom, stick and bowl outline samples, checked across their width. The cutting edge and teeth
   * may be down to `cut` m into the ground (the layer being dug) and the bowl, scooping it up, BOWL_IN_CUT below
   * that; out of a cut the bowl only a little more than the sample spacing.
   */
  frontClip(w: World, boom = this.boom, arm = this.arm, curl = this.bucket, cut = 0, at: HouseAt = this.houseToWorld(w), bucketOnly = false): number {
    let worst = -Infinity;
    const F = at.of === this ? at.F : undefined;
    if (F) {
      // (at's own sums written out: the same points, without an object for each)
      const y = F[0], cp = F[1], sp = F[2], cr = F[3], sr = F[4], cs = F[5], ss = F[6], cy = F[7], sy = F[8];
      excavatorFront(boom, arm, curl, (r, h, part, half) => {
        if (bucketOnly && part < 2) return;
        const allow = part === 3 ? cut + 0.06 : part === 2 ? (cut > 0 ? cut + 0.06 + BOWL_IN_CUT : 0.06) : 0.03;
        for (let i = 0; i < 3; i++) {
          const s = i === 0 ? -half : i === 1 ? 0 : half;
          const ox = EXCAVATOR.x + s, rx = ss * r + ox * cs, rz = cs * r - ox * ss;
          const tx = cr * rx - sr * h, ty = sr * rx + cr * h, tz = cp * rz - sp * ty;
          const x = this.x + cy * tx + sy * tz, z = this.z - sy * tx + cy * tz;
          const d = w.groundY(x, z) - (y + cp * ty + sp * rz) - allow;
          if (d > worst) worst = d;
        }
      });
      return worst;
    }
    excavatorFront(boom, arm, curl, (r, h, part, half) => {
      if (bucketOnly && part < 2) return;
      const allow = part === 3 ? cut + 0.06 : part === 2 ? (cut > 0 ? cut + 0.06 + BOWL_IN_CUT : 0.06) : 0.03;
      for (const s of [-half, 0, half]) {
        const p = at(r, h, s);
        const d = w.groundY(p.x, p.z) - p.h - allow;
        if (d > worst) worst = d;
      }
    });
    return worst;
  }
  /**
   * The teeth `depth` m into the ground, pulled in along it toward `targetR` (reach from the slew centre), the bucket
   * turning to `aim`: a curl, or the digging angle that sets its floor `attack` rad steeper than the ground the teeth
   * run along toward the machine (no steeper than `maxFloor`). The bowl may go into the layer being cut, scooping it
   * up, no deeper: turning teeth-up, the teeth rise out of the cut. The stick and boom never go into the ground.
   */
  private cutPose(w: World, dt: number, swing: number, targetR: number, aim: number | { attack: number, maxFloor?: number }, depth: number) {
    const prev = excavatorTooth(this.boom, this.arm, this.bucket);
    const previousCurl = this.bucket;
    const s0 = this.swing, b0 = this.boom, a0 = this.arm;
    const error = this.aimSwing(dt, swing);
    const ground = (x: number, z: number) => w.groundY(x, z);
    const { pitch, roll } = vehicleGroundFrame(ground, this.x, this.z, this.yaw, this.halfL, this.halfW);
    const cp = Math.cos(pitch), cr = Math.cos(roll);
    const groundPoint = this.houseToWorld(w);
    // (the ground the teeth meet is the highest under the bucket's width: a step beside the line it is pulled along
    // is cut down from the top)
    const contactHeight = (r: number) => {
      // One more sample accounts for the small horizontal offset when the chassis is tilted.
      let h = prev.h;
      for (let i = 0; i < 2; i++) {
        const tip = groundPoint(r, h);
        h += (this.groundUnder(w, groundPoint, r, h) - depth - tip.h) / (cp * cr);
      }
      return h;
    };
    // the ground's run toward the machine at the teeth (a bank's face is followed at most at 70 degrees)
    const slope = clamp((contactHeight(prev.r - 0.3) - contactHeight(prev.r + 0.3)) / 0.6, -2.7, 2.7);
    // (no further closed than the bucket is carried)
    const curl = typeof aim === 'number' ? aim
      : Math.min(CURL_MAX, excavatorCurlFor(prev.r, prev.h, Math.min(Math.PI + Math.atan(slope) + aim.attack, aim.maxFloor ?? Infinity), previousCurl));
    const nextCurl = approach(previousCurl, curl, dt * 1.7);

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
    const solve = (curl: number, r: number, h: number, at = groundPoint) => {
      const link = excavatorToothLink(curl);
      const minRadius = EXCAVATOR.baseZ + Math.sqrt(Math.max(0,
        (Math.abs(EXCAVATOR.boom - Math.hypot(link.r, link.h)) + 0.31) ** 2 - (h - EXCAVATOR.baseY) ** 2));
      const pose = excavatorIk(Math.max(r, minRadius), h, link.r, link.h);
      const tooth = excavatorTooth(pose.boom, pose.arm, curl), tip = excavatorArmTip(pose.boom, pose.arm);
      // (folded in further than the arm can be swung out of the cut from: the arm tip nearer the boom foot than its
      // own solution goes, excavatorIk)
      const folded = Math.hypot(tip.r - EXCAVATOR.baseZ, tip.h - EXCAVATOR.baseY) < FOLD_MIN;
      return { pose, tooth, point: at(tooth.r, tooth.h), minRadius, folded };
    };
    // the teeth go into the layer being cut and the bowl into what it scoops up, the stick and boom not into the ground
    // (none of them deeper than they are now, where the slew left them)
    const cut = depth + 0.04, held = this.houseToWorld(w, s0);
    const clipOf = (n: ReturnType<typeof solve>, c: number, at = groundPoint) => this.frontClip(w, n.pose.boom, n.pose.arm, c, cut, at);
    const limit = Math.max(0, this.frontClip(w, b0, a0, previousCurl, cut, held)) + CLIP_TOL;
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
    // the bowl no deeper than the layer it scoops up: the teeth come up as the bucket turns teeth-up
    // (no faster than the teeth move up and down anyway)
    for (let k = 0; k < 3 && h < prev.h + verticalStep; k++) {
      const over = this.frontClip(w, next.pose.boom, next.pose.arm, this.bucket, cut, groundPoint, true);
      if (over <= 0) break;
      h = Math.min(h + over / (cp * cr) + 0.005, prev.h + verticalStep); desired = Math.max(desired, h);
      next = solve(this.bucket, next.tooth.r, h);
    }
    let blocked = false;
    if (next.folded || clipOf(next, this.bucket) > limit) {
      // A shorter step may still go (the teeth settle onto the ground rather than bounce off it), or the same with the
      // bucket held at the angle it has; the slew is held where it was when swinging on would take it into a bank. If
      // none does, the teeth stop here and come up: going on, the bowl would dig in deeper than the cut, or the stick
      // and boom go into the face of the bank below the edge they are pulling over. (The bucket is never turned back:
      // a scoop would come undone.)
      const angles = [nextCurl, previousCurl];
      let found = false;
      search: for (const hold of [false, true]) {
        const at = hold ? held : groundPoint;
        for (const f of [1, 0.5, 0.25]) {
          for (const c of angles) {
            const n = solve(c, prev.r + (r - prev.r) * f, prev.h + (h - prev.h) * f, at);
            if (n.folded || Math.abs(n.tooth.r - prev.r) > 0.15 || clipOf(n, c, at) > limit) continue;
            next = n; this.bucket = c; found = true;
            if (hold) { this.swing = s0; this.sV = 0; }
            break search;
          }
        }
      }
      if (!found) {
        // the teeth come up where they are; if even that is no better, it stays as it is
        blocked = true;
        this.swing = s0; this.sV = 0;
        next = { ...solve(previousCurl, prev.r, prev.h, held), pose: { boom: b0, arm: a0 }, tooth: prev };
        this.bucket = previousCurl;
        // (still turning the way it was going if that is clear, so a scoop closes as the teeth come up)
        let best = limit;
        for (const c of angles) {
          const n = solve(c, prev.r, prev.h + verticalStep * 0.5, held), k = n.folded ? Infinity : clipOf(n, c, held);
          if (k < best) { best = k; next = n; this.bucket = c; }
          if (k <= limit) break;
        }
      }
    }
    const { pose, tooth, point, minRadius } = next;
    this.boom = pose.boom; this.arm = pose.arm;
    const tip = excavatorArmTip(this.boom, this.arm);
    this.pr = tip.r; this.ph = tip.h;
    // (in the cut: the teeth at the ground, or the bucket, turning teeth-up, still down in it)
    const sunk = this.frontClip(w, this.boom, this.arm, this.bucket, 0, groundPoint, true) + 0.06;
    return {
      x: point.x, z: point.z, blocked,
      /** how far the teeth still are from where this step wanted them (m) */
      off: Math.hypot(tooth.r - Math.max(targetR, minRadius), tooth.h - desired),
      inCut: !blocked && (Math.abs(point.h - ground(point.x, point.z)) < 0.18 || sunk > 0.03) && Math.abs(error) < 0.2,
      done: Math.abs(tooth.r - Math.max(targetR, minRadius)) < 0.09 && Math.abs(error) < 0.04 && Math.abs(h - desired) < 0.10,
      reached: Math.abs(tooth.r - Math.max(targetR, minRadius)) < 0.09,
    };
  }
  /**
   * The bucket's curl for setting the teeth into the ground at this point with the bowl, stick and boom all clear of
   * it: PEN_CURL, or else a digging angle (the floor steeper than the ground by about PEN_ATTACK) that is; null if
   * none is — at the foot of a bank too high to reach over from here the stick and boom would go through it.
   */
  digAngle(w: World, vx: number, vz: number): number | null {
    const { swing, r } = this.rel(vx, vz);
    const at = this.houseToWorld(w, swing), reach = r + 0.17;
    // the house-plane height of the ground under the bucket at reach rr (on a tilted chassis a point's height in the
    // world, and where it sits, change with its reach and height: settled in a few rounds, as cutPose does)
    const ground = (rr: number) => {
      let h = 0;
      for (let i = 0; i < 3; i++) h += this.groundUnder(w, at, rr, h) - at(rr, h).h;
      return h;
    };
    const h = ground(reach) - 0.04, slope = clamp((ground(reach - 0.3) - ground(reach + 0.3)) / 0.6, -2.7, 2.7);
    const curls = [PEN_CURL, ...[0, 0.3, -0.3, 0.6].map((a) => excavatorCurlFor(reach, h, Math.PI + Math.atan(slope) + PEN_ATTACK + a, PEN_CURL))];
    for (const c of curls) {
      const link = excavatorToothLink(c), pose = excavatorIk(reach, h, link.r, link.h);
      const tooth = excavatorTooth(pose.boom, pose.arm, c);
      if (Math.hypot(tooth.r - reach, tooth.h - h) > 0.1) continue;
      if (this.frontClip(w, pose.boom, pose.arm, c, 0.1, at) <= 0) return c;
    }
    return null;
  }
  /** How high above the dig point the bucket comes in, held open (`digCurl` - 0.3): the lowest of a few heights with
   *  the front clear of the ground. */
  private approachHeight(w: World, vx: number, vz: number): number {
    const { swing, r } = this.rel(vx, vz);
    const at = this.houseToWorld(w, swing), hv = w.groundY(vx, vz) - at(0, 0).h, c = this.digCurl - 0.3;
    for (const above of [1.6, 2.2, 2.8, 3.6]) {
      const { boom, arm } = excavatorIk(r + 0.5, hv + above, EXCAVATOR.stick);
      if (this.frontClip(w, boom, arm, c, 0, at) <= 0) return above;
    }
    return 3.6;
  }
  /** Height of the ground under the bucket's width at reach `r` (world y; `at` from houseToWorld): the highest of
   *  its middle and its two sides. */
  private groundUnder(w: World, at: ReturnType<Excavator['houseToWorld']>, r: number, h: number) {
    let top = -Infinity;
    for (const s of [-BUCKET_HALF, 0, BUCKET_HALF]) { const p = at(r, h, s); top = Math.max(top, w.groundY(p.x, p.z)); }
    return top;
  }
  /** Lowest height from `h` up (m, in 0.4 m steps) at which the front, the arm tip at reach `r` and the bucket at
   *  `curl`, is clear of the ground at this swing. */
  private clearHeight(w: World, swing: number, r: number, h: number, curl: number) {
    const at = this.houseToWorld(w, swing);
    for (; h < 10; h += 0.4) {
      const { boom, arm } = excavatorIk(r, h, EXCAVATOR.stick);
      if (this.frontClip(w, boom, arm, curl, 0, at) <= 0) break;
    }
    return h;
  }
  /** Reach (m) to lift a load to at height `h`: `r`, or the stick pulled in from there as far as the bucket, closed
   *  all the way, needs to hold its mouth well up (a stick swung up past that tips it forward). */
  private carryReach(r: number, h: number) {
    for (r = Math.max(3.5, r); r > 3.5; r = Math.max(3.5, r - 0.25)) {
      const { boom, arm } = excavatorIk(r, h, EXCAVATOR.stick);
      if (Math.sin(boom + arm - (CURL_MAX - EXCAVATOR.bucketZero) + EXCAVATOR.mouth) > 0.6) break;
    }
    return r;
  }
  /** Count the time the teeth have not got nearer where the cut wants them (`off` m away now), nor filled the bucket. */
  private cutProgress(off: number, filling: boolean, dt: number) {
    if (off < this.cutBest - 0.01 || filling) { this.cutBest = Math.min(this.cutBest, off); this.cutBlockT = 0; }
    else this.cutBlockT += dt;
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
      this.pose(w, dt, 0, 4.2, 0.6, 1.2, 1.5);
      if (!this.arrived) this.drive(w, dt);
      this.setState('idle');
    }
    this.j[2] = this.swing; this.j[3] = this.boom; this.j[4] = this.arm; this.j[5] = this.bucket; this.j[6] = this.fill;
  }
  /**
   * Its trucks' loading spot looked at again now and then (every SPOT_RETRY s, with no truck in the holding bay for it
   * or at it): one they no longer get onto lined up (dug round since) is chosen afresh; one they never could (the pit
   * too tight for that when it was chosen) only for one they now can (the pit since grown) — moving it is not free,
   * a truck on its way to it has to find its way to the new one.
   */
  private reviewSpot(w: World, pit: Pit) {
    const cs = pit.spots[this.id];
    if (!cs || w.t < this.spotTry || pit.loading[this.id] || (w.locks.m['slot:' + this.id]?.holders.length ?? 0) > 0) return;
    this.spotTry = w.t + SPOT_RETRY;
    const way = truckWay(w, pit, this);
    if (cs.lined && way.cost(cs)) return;
    const s = pit.truckSpot(w, this.x, this.z, way);
    if (s && (cs.lined || s.lined)) pit.spots[this.id] = s;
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
      case 'travel': {
        // (carried high enough to clear a ramp coming up in front of the tracks; raised before it sets off, not on the
        // way: from a dig the front is down at the ground, and driven on so the stick dragged through the ground coming
        // up ahead, excavator-clip.test.ts; at most 3 s)
        const up = this.pose(w, dt, 0, 4.5, 1.7, 1.4, 1.5);
        this.setState('travel');
        if (!up && this.stateT < 3) return true;
        if (this.drive(w, dt)) { this.phase = 'select'; t.state = 'preparing'; }
        return true;
      }
      case 'select': {
        // (waiting for the lagging boards, or boxed in: looked at again every 2 s)
        if ((this.wait === 'lagging' || this.wait === 'boxed') && Math.floor(this.stateT / 2) === Math.floor((this.stateT - dt) / 2)) return false;
        this.dv = pit.digTarget(w, this.x, this.z, undefined, undefined, (vx, vz) => !!this.digAngle(w, vx, vz));
        if (this.dv >= 0) this.reachMoves = 0;
        // soil within reach of this stand, but none the bucket gets into cleanly from here (digAngle)
        const any = this.dv < 0 ? pit.digTarget(w, this.x, this.z) : -1;
        let alt: { x: number; z: number } | null = null;
        if (any >= 0 && this.reachMoves < 1) {
          // on to another stand once (bestStand counts what is in reach, not how the bucket gets to it) ...
          alt = pit.bestStand(w, this.x, this.z, [...this.others(w, t.d.pit), { x: this.x, z: this.z }]);
          if (alt) this.reachMoves++;
        }
        // ... and from there, still none: dig it at the nearest angle that works (the strip along a lagged wall:
        // left undug, the boards could go no deeper and the excavator waited on them for good)
        if (any >= 0 && !alt) this.dv = any;
        if (this.dv < 0) {
          const stand = alt ?? pit.bestStand(w, this.x, this.z, this.others(w, t.d.pit));
          // nothing to dig from here or anywhere better, and soil left that the lagging boards are not yet down to
          // (a deep pit dug ahead of its laborers): it waits for them, keeping the job, not dropping it to be handed
          // straight back
          const here = !stand || Math.hypot(stand.x - this.x, stand.z - this.z) < 0.8;
          if (here && pit.laggingHolds(w)) { this.wait = 'lagging'; this.setState('waitLagging'); this.reposT = 0; return false; }
          const boxedFor = this.state === 'waitBoxed' ? this.stateT : 0;
          this.wait = '';
          if (!stand && pit.firstUndug(w) >= 0 && !w.nav.find(this.x, this.z, pit.entry.x, pit.entry.z, 2)) {
            // boxed in: soil left, but no stand it can get to, nor even a way off to the pit's entry (cuts too steep for
            // it all round). It keeps the job, waiting, rather than dropping it to be handed straight back; after
            // BOXED_CLIMB it climbs over a cut of up to 1.5 m, as tracked machines do (GroundNav.climb, for this plan only)
            this.wait = 'boxed'; this.setState('waitBoxed');
            if (boxedFor > BOXED_CLIMB) {
              let ok = false;
              w.nav.climb = true;
              try {
                const out = pit.bestStand(w, this.x, this.z, this.others(w, t.d.pit));
                ok = !!out && this.plan(w, { zone: pit.zone, target: out });
              } finally { w.nav.climb = false; }
              if (ok) { w.stats.count('excClimb'); this.wait = ''; delete pit.spots[this.id]; this.phase = 'travel'; this.setState('reposition'); t.state = 'travelling'; }
            }
            return false;
          }
          if (!stand) { w.tasks.complete(w, t); return false; }
          if (Math.hypot(stand.x - this.x, stand.z - this.z) < 0.8) { this.reposT += dt; if (this.reposT > 5) { w.tasks.complete(w, t); } return false; }
          this.reposT = 0;
          delete pit.spots[this.id];
          if (this.plan(w, { zone: pit.zone, target: stand })) { this.phase = 'travel'; this.setState('reposition'); t.state = 'travelling'; }
          return false;
        }
        if (this.wait === 'lagging') this.wait = '';
        {
          const vx = (this.dv % TW) + LOT.x0, vz = ((this.dv / TW) | 0) + LOT.z0;
          this.digCurl = this.digAngle(w, vx, vz) ?? PEN_CURL;
          this.digAbove = this.approachHeight(w, vx, vz);
        }
        const cur = pit.spots[this.id];
        if (!cur || !pit.spotInReach(w, this.x, this.z, cur) || !pit.spotValid(w, cur)) {
          const spot = pit.truckSpot(w, this.x, this.z, truckWay(w, pit, this));
          if (spot) pit.spots[this.id] = spot;
        } else this.reviewSpot(w, pit);
        this.phase = this.fill > 0.05 ? 'toDump' : 'toDig'; this.stateT = 0; t.state = 'executing';
        return true;
      }
      case 'toDig': case 'penetrate': case 'drag': {
        const vx = (this.dv % TW) + LOT.x0, vz = ((this.dv / TW) | 0) + LOT.z0;
        const hv = w.terrain.h[this.dv] - this.y;
        const { swing, r } = this.rel(vx, vz);
        this.setState('digging');
        if (this.phase === 'toDig' && (this.pose(w, dt, swing, r + 0.5, hv + this.digAbove, this.digCurl - 0.3)
          || (this.stateT > 8 && Math.abs(angleDiff(this.swing, swing)) < 0.15) || this.stateT > 20)) {
          this.phase = 'penetrate'; this.stateT = 0; this.cutBlockT = 0; this.cutBest = 1e9;
        }
        else if (this.phase === 'penetrate') {
          const tooth = this.cutPose(w, dt, swing, r + 0.17, this.digCurl, 0.04);
          this.cutProgress(tooth.off, false, dt);
          if ((tooth.done && tooth.inCut) || this.stateT > 4 || this.cutBlockT > CUT_BLOCK_T) { this.phase = 'drag'; this.stateT = 0; this.cutBlockT = 0; this.cutBest = 1e9; }
        }
        else if (this.phase === 'drag') {
          // the bucket fills progressively as it is dragged through the cut (terrain follows step by step), turning
          // teeth-up as it fills: it scoops
          const tooth = this.cutPose(w, dt, swing, Math.max(2.3, r - 0.86), {
            attack: DRAG_ATTACK + (SCOOP_ATTACK - DRAG_ATTACK) * clamp(this.fill / SCOOP_FILL, 0, 1),
            maxFloor: this.fill > 0.15 ? LOADED_FLOOR : undefined }, 0.065);
          const fill0 = this.fill;
          // done at the end of the pull, where the ground stops the teeth (the edge of a bank it is pulling over), or
          // full; with soil in it, once its mouth is turned up
          const mouth = Math.sin(this.boom + this.arm - (this.bucket - EXCAVATOR.bucketZero) + EXCAVATOR.mouth);
          const mouthUp = this.fill < 0.15 || mouth > 0.25;
          const done = (tooth.done || tooth.reached || this.cutBlockT > CUT_BLOCK_T || this.fill >= 0.98) && mouthUp || this.stateT > 5.0;
          const room = BUCKET_VOL * (1 - this.fill);
          // (skimming with its mouth still turned down, it takes the soil in more slowly than once it scoops it up)
          const want = tooth.inCut ? Math.min(room, BUCKET_VOL * 0.73 * dt * clamp(1 + mouth / 1.5, 0.6, 1)) : 0;
          const dx = tooth.x - vx, dz = tooth.z - vz;
          const offset = Math.min(0.72, 0.78 / Math.max(0.1, Math.hypot(dx, dz)));
          if (want > 1e-4) this.fill += w.terrain.dig(vx + dx * offset, vz + dz * offset, want, 1.35) / BUCKET_VOL;
          this.cutProgress(tooth.off, this.fill > fill0 + 1e-4, dt);
          if (!done) return true;
          if (this.fill < 0.05) this.fill += w.terrain.dig(vx, vz, BUCKET_VOL * 0.55, 1.35) / BUCKET_VOL;
          const got = this.fill * BUCKET_VOL;
          this.phase = got > 0.05 ? 'lift' : 'select';
          // lifted clear of the ground it came out of (the scoop has brought the teeth up some way already), no higher
          // than the bucket can hold its mouth up at (pose keeps it clear of a bank on the way round)
          const at = this.houseToWorld(w), teeth = excavatorTooth(this.boom, this.arm, this.bucket), p = at(teeth.r, teeth.h);
          this.lh = Math.max(this.ph, Math.min(CARRY_TOP, Math.max(this.ph + 0.6, w.groundY(p.x, p.z) - at(0, 0).h + 3.6, 3.6)));
          this.lr = this.carryReach(this.pr - 0.6, this.lh);
          const spot = pit.spots[this.id];
          this.ls = spot ? this.swing + angleDiff(this.swing, this.rel(spot.x, spot.z).swing) * 0.3 : this.swing;
          // (higher, past a bank there, if the bucket would not clear it)
          this.lh = this.clearHeight(w, this.ls, this.lr, this.lh, CURL_MAX);
          this.stateT = 0;
          w.stats.add('dug', got);
        }
        return true;
      }
      case 'lift': {
        this.setState('digging');
        // keep the load mouth-up: while the stick is still tucked in under the machine, a full curl would tip the
        // mouth forward, so curl only as far as holds it level, reaching full curl as the stick swings out
        const carry = clamp(excavatorLevelCurl(this.boom, this.arm), 1.0, CURL_MAX);
        const pr = this.pr, ph = this.ph;
        // (or as near as the ground lets it get, swung round: no further to go)
        if (this.pose(w, dt, this.ls, this.lr, this.lh, carry)
          || (this.stateT > 1 && Math.abs(angleDiff(this.swing, this.ls)) < 0.03 && Math.hypot(this.pr - pr, this.ph - ph) < 1e-3)) this.phase = 'toDump';
        return true;
      }
      case 'toDump': {
        const bay = !!zoneById.get(pit.zone)?.lane;
        const tid = bay ? (w.locks.m['slot:' + this.id]?.holders[0] ?? 0) : pit.loading[this.id];
        const truck = tid && pit.loading[this.id] === tid ? (w.ent(tid) as DumpTruck | undefined) : undefined;
        if (!truck || !truck.active || truck.state !== 'loading') {
          this.wait = 'noTruck'; this.setState('waitTruck');
          this.pose(w, dt, this.swing, this.lr, this.lh, CURL_MAX, 1);
          this.reviewSpot(w, pit);
          // if digging cut off the truck route to our loading spot, pick a fresh reachable spot
          this.reposT += dt;
          if (this.reposT > 8) {
            this.reposT = 0;
            const cur = pit.spots[this.id];
            const from = pit.truckFrom();
            const ok = !!cur && pit.spotValid(w, cur) && !!w.nav.find(from.x, from.z, cur.x, cur.z, 1, 6000);
            if (!ok) {
              const fresh = pit.truckSpot(w, this.x, this.z, truckWay(w, pit, this));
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
        // (or as near over the bed as the ground lets it get, swung round: held short of it — a bank or the pit's
        // wall beside the truck in the way of the bucket — and no further to go)
        const pr = this.pr, ph = this.ph, h = truck.y - this.y + 4.1;
        if (this.pose(w, dt, swing, r, h, CURL_MAX)
          || (this.stateT > 1 && Math.abs(angleDiff(this.swing, swing)) < 0.03 && Math.hypot(r - this.pr, h - this.ph) > 0.06
            && Math.hypot(this.pr - pr, this.ph - ph) < 1e-3)) this.phase = 'dump';
        return true;
      }
      case 'dump': {
        const bay = !!zoneById.get(pit.zone)?.lane;
        const tid = bay ? (w.locks.m['slot:' + this.id]?.holders[0] ?? 0) : pit.loading[this.id];
        const truck = tid && pit.loading[this.id] === tid ? (w.ent(tid) as DumpTruck | undefined) : undefined;
        // soil pours out once the bucket has opened past ~1.1 rad, landing in the bed as it goes
        const c0 = this.bucket, pr = this.pr, ph = this.ph;
        const opened = this.pose(w, dt, this.swing, this.pr, this.ph, -0.9, 0.01);
        // (held from opening any further by the ground its teeth would go into — the pit's wall beside the truck: not
        // yet open enough to pour, the arm tip draws back and up, clear of it; open enough, or with nowhere to draw
        // back to either, it pours from as far open as it gets)
        const still = () => Math.abs(this.bucket - c0) < 1e-4 && Math.hypot(this.pr - pr, this.ph - ph) < 1e-4;
        let held = !opened && still();
        if (held && this.bucket >= 1.1) { this.pose(w, dt, this.swing, this.pr - 0.6, this.ph + 0.6, c0, 0.6); held = still(); }
        const pour = opened ? this.fill : this.bucket < 1.1 || held ? Math.min(this.fill, 0.85 * dt) : 0;
        if (pour > 0) { this.fill -= pour; if (truck) truck.load += pour * BUCKET_VOL; }
        const done = opened || (held && this.fill <= 1e-9);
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
  /** Its legs inside a pit or the stockpile area (Vehicle.innerLeg) go round the vehicles standing still there (a
   *  truck waiting in the holding bay, the excavator at its new stand) and the pit's own holding bay (T9), if they can. */
  protected override legAvoid(w: World): Uint8Array | undefined { return combineMask(vehicleMask(w, this, true, 40), pitHoldMask(w, this)); }
  /** In a pit its way to the loading spot and from it onto the way out are planned as poses (docs/TRAFFIC.md, pose
   *  planning): it backs onto the spot beside the excavator, lined up with it, and leaves nose first. On the
   *  stockpile likewise onto the stand it tips at (toStockpile). */
  protected override posesIn(w: World, zone: string): boolean {
    if (zone === 'stockpile') return true;
    for (const k in w.earth.pits) if (w.earth.pits[k].zone === zone) return true;
    return false;
  }
  /** Its manoeuvres are planned at its own turning radius (src/sim/posePlan.ts). */
  override poseR(): number { return this.turnR; }
  /** In a pit, beside the excavator loading it (truckRig). */
  protected override poseRig(w: World, ahead: boolean): PoseRig { return truckRig(w, this, this.loadingExc(w), ahead); }
  /** The excavator loading it on its trip (beside which it may stand, truckFits), if any. */
  private loadingExc(w: World): Vehicle | undefined {
    const t = this.taskId ? w.tasks.get(this.taskId) : undefined;
    const exc = t?.type === 'haul' && t.d.src === 'pit' ? w.ent(t.d.exc) as Vehicle | undefined : undefined;
    return exc && !exc.removed ? exc : undefined;
  }
  /** Held up off the road (in a pit, on its way in or out) by a vehicle standing still that has come to a stop in its
   *  way since it set off (the excavator moved to a new stand): the same trip planned again from here, round it.
   *  Not with a lock still to take on the way (the holding bay's: it waits there as it should). */
  protected override blockedBy(w: World, b: Entity): boolean {
    const ch = this.route[this.ci], d = this.lastDest;
    if (!(b instanceof Vehicle) || !d || !ch || ch.rev || ch.vmax > V_FREE + 0.01 || (this.phase !== 'toLoad' && this.phase !== 'toDump')) return false;
    if (this.route.some((c) => c.ev.some((e) => e.acq && !e.done))) return false;
    const m = vehicleMask(w, this, true, 40);
    if (!m || !w.nav.masked(m, b.x, b.z)) return false;
    // (only if there is a way round it to where this leg goes: else the new plan would drive the same way again)
    const ex = ch.p[ch.p.length - 2], ez = ch.p[ch.p.length - 1];
    if (w.nav.masked(m, ex, ez) || !w.nav.find(this.x, this.z, ex, ez, 1, 14000, m)) return false;
    const before = this.route;
    if (!this.plan(w, d)) { this.route = before; return false; }
    w.stats.count('truckReroute');
    return true;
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
      // called directly from off site: back in at the port where it left, on the lane in (out of sight meanwhile:
      // it comes in facing the way it drives, never turning round on the spot at the map's edge)
      this.spawnAt(w, this.offDest || 'EN');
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
  override available(w: World) { return (this.active || this.offsite) && this.taskId === 0 && w.isWorkTime() && !this.inPitStill(w); }
  /** Still holding the way into a pit it gave up a haul in (its zone, its lane, a loading slot: dropHaul keeps them
   *  until it is out): no new job until it is out — handed another haul there straight away, it would plan, fail and
   *  give that up too, holding them all along. */
  inPitStill(w: World): boolean {
    for (const h of this.held) {
      if (h.startsWith('slot:') || h.startsWith('lane:')) return true;
      if (h.startsWith('z:')) for (const id in w.earth.pits) if (h === 'z:' + w.earth.pits[id].zone) return true;
    }
    return false;
  }
  override update(w: World, dt: number) {
    this.stateT += dt;
    // a trip to the stockpile given up on the way: its face is not ours any more
    if (!this.taskId && onStockFace(w, this)) freeStockFace(w, this);
    if (this.offsite) {
      this.offT -= dt;
      if (this.offT > 0) return;
      if (this.phase === 'buying') {
        this.spawnAt(w, this.offDest || 'EN');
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
      this.bed = 0;
      if (!w.logistics.parkVehicle(this, true, false)) {
        // no free parking bay to reserve: stay off site (available for pit-called dispatch during work hours)
        this.x = x; this.z = z; this.yaw = yaw; this.snapshot(); this.offsite = true; this.active = false;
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
        // bought: off site until there is somewhere at the pile to tip (a stand clear of its toe: the loader scoops
        // the toe away, the bulldozer pushes it up) and the face is free for it (one truck tipping, or the loader,
        // at a time); never tipped where the pile already stands
        // (not keeping a place in the face's queue meanwhile: the loader scooping the toe away is what makes it room.
        // Queued at the head while it waited for room, it kept the loader off the face for good, each waiting for the
        // other: the loader in its bay with nobody holding the face, for the rest of the day — haul.test.ts,
        // backfill short of soil, 2026-12-10)
        if (!w.earth.dumpStand(w)) { if (onStockFace(w, this)) freeStockFace(w, this); this.wait = 'stockFull'; return; }
        if (!takeStockFace(w, this)) { this.wait = 'queue'; return; }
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
    const st = w.earth.dumpStand(w) ?? { x: 57.8, z: 18.6 };
    // backed onto the stand lined up with it, planned at its turning radius on the way (its load runs out behind it,
    // where it is facing: tipped askew, onto the pile — 2026-12-05, 36° off at the end of a straight reverse round a
    // quarter turn, 0.35 m above the pile's shape); the fixed way in if it plans none
    // (its tail is up against the toe there, on the slope's first cells: planned short of it if need be, the rest
    // backed straight on, lined up)
    for (const back of [0, 0.7, 1.4]) {
      if (this.plan(w, { zone: 'stockpile', target: { x: st.x, z: st.z - back, yaw: Math.PI, rev: true } }) && this.route[this.route.length - 1]?.yaw) {
        if (back) this.appendLeg([{ x: st.x, z: st.z }], true);
        return true;
      }
    }
    w.stats.count('tipStandMiss');
    if (!this.plan(w, { zone: 'stockpile' })) return false;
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
      if (this.bed <= 0) { this.load = 0; this.phase = ''; freeStockFace(w, this); w.tasks.complete(w, t); }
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
          // called half way into a parking bay (off the road, on its way in): park first and set off from the bay.
          // Planned from there, the way to the pit started back on the road behind it: it turned round into the
          // oncoming lane and met the trucks leaving nose to nose (docs/TRAFFIC.md T13)
          if (!this.arrived && this.destZone.startsWith('park') && !onRoad(this)) { this.drive(w, dt); return; }
          const spot = pit!.spots[t.d.exc];
          // one truck per excavator goes in (down the ramp / through the entrance); the next waits in
          // the holding bay outside for the loading slot and the free way in (a pit without a
          // holding bay: it waits inside, out of the way)
          const bay = !!zoneById.get(pit!.zone)?.lane;
          const busy = !bay && pit!.loading[t.d.exc] && pit!.loading[t.d.exc] !== this.id;
          const exc = w.ent(t.d.exc);
          const tgt = busy && exc ? pit!.waitPoint(w, exc.x, exc.z) : spot ? spotTarget(spot) : undefined;
          // (worked out over several steps if it is a hard one — backing down a pit's ramp —, Vehicle.planPaced: it
          // waits where it stands meanwhile)
          const planned = this.planPaced(w, { zone: pit!.zone, target: tgt, wait: bay ? ['slot:' + t.d.exc] : undefined });
          if (planned === null) return;
          ok = planned;
          this.spotKey = busy ? 'wait' : spot ? spotKeyOf(spot) : '';
        } else {
          const spot = w.logistics.loaderTruckSpot();
          ok = this.plan(w, { zone: 'stockpile', target: spot.lead });
          if (ok) this.appendLeg(spot.loop, false);
        }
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
          const key = spot ? spotKeyOf(spot) : '';
          // (once past the holding bay with both slot and lane ours; a pit without one: once inside it)
          const inside = lane ? (this.held.includes(lane) && this.held.includes(sk)) : this.x > r.x0 && this.x < r.x1 && this.z > r.z0 && this.z < r.z1;
          if (spot && key !== this.spotKey && inside) {
            this.spotKey = key; this.zoneId = pit!.zone;
            this.plan(w, { zone: pit!.zone, target: spotTarget(spot), wait: lane ? [sk] : undefined });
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
              if (spot && this.plan(w, { zone: pit!.zone, target: spotTarget(spot), wait })) break;
              this.wait = 'queue'; this.setState('waitSlot'); break;
            }
            if (pit!.loading[t.d.exc] && pit!.loading[t.d.exc] !== this.id) {
              const other = w.ent(pit!.loading[t.d.exc]) as DumpTruck | undefined;
              if (other && other.taskId && !other.removed && (!bay || w.locks.m[sk]?.holders[0] === other.id)) { this.wait = 'queue'; this.setState('waitSlot'); break; }
              pit!.loading[t.d.exc] = 0;
            }
            if (this.spotKey === 'wait' && spot) { this.spotKey = ''; this.plan(w, { zone: pit!.zone, target: spotTarget(spot), wait }); break; }
            const key = spot ? spotKeyOf(spot) : '';
            if (spot && key !== this.spotKey && Math.hypot(spot.x - this.x, spot.z - this.z) > 1.2) {
              this.spotKey = key; this.plan(w, { zone: pit!.zone, target: spotTarget(spot), wait }); break;
            }
            const exc = w.ent(t.d.exc);
            if (exc && Math.hypot(exc.x - this.x, exc.z - this.z) > 9) {
              // did not make it to the excavator: retry from here
              this.retries = (this.retries ?? 0) + 1;
              if (spot && this.retries < 4 && this.plan(w, { zone: pit!.zone, target: spotTarget(spot), wait })) break;
              this.wait = 'route'; this.retries = 0; this.dropHaul(w, t, pit); return;
            }
            this.retries = 0;
            // (lined up with the spot on the way, backing onto it: it stands where it stopped; come the plain way
            // (no manoeuvre onto it found), it settles onto the spot the way it faces)
            if (spot && !(Math.hypot(spot.x - this.x, spot.z - this.z) < 0.3 && Math.abs(angleDiff(this.yaw, spot.yaw)) < LINED_UP)) this.dock = { x: spot.x, z: spot.z, yaw: this.yaw };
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
          // (and only with the stockpile face booked for it: else it goes off site like the rest)
          const toStock = fromPit && !w.settings.haulOffsite && !w.earth.stockFull(w) && w.earth.stockVolume(w) < w.earth.backfillReserve(w) && takeStockFace(w, this, false);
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

/** How far a dump truck's body keeps from the excavator loading it (m, beyond the excavator's half width): it stands
 *  beside its tracks and turntable, the boom swinging over its bed. */
const EXC_CLEAR = 0.3;
/** How far short of the holding point a truck waiting there stands (m, its centre). */
const HOLD_SHORT = 0.5;
/** What a loading spot a truck drives off only turning round on the way (its load on) costs over one it drives off
 *  forwards (truckSpotCost; maneuver.ts's cost units, ≈ metres). */
const LOADED_TURN = 60;
/** How often an excavator looks again for a loading spot its trucks get onto lined up while theirs is not (sim s). */
const SPOT_RETRY = 30;
/** Within this of the loading spot's heading (rad, ≈ 5°) a truck stands lined up with it. */
const LINED_UP = 0.09;
/** A dump truck's size, for weighing loading spots before any truck is on its way (truckSpotCost). */
const TRUCK_BODY = { halfL: 4.3, halfW: 1.25, turnR: 7, rearExtent: () => 4.3 };

/** A loading spot as a pose to back onto (Vehicle.plan, Dest): only one a truck gets onto and off lined up (Pit.spots
 *  `lined`); the plain way to the place of any other. And the key a truck knows it by (spotKey). */
const spotTarget = (s: { x: number; z: number; yaw: number; lined?: boolean; down?: boolean }) => (s.lined ? { x: s.x, z: s.z, yaw: s.yaw, rev: true, down: s.down } : { x: s.x, z: s.z, ...(s.down ? { down: true } : {}) });
const spotKeyOf = (s: { x: number; z: number; yaw: number }) => `${s.x.toFixed(1)},${s.z.toFixed(1)},${s.yaw.toFixed(2)}`;

/**
 * Whether a dump truck (`v`: its size) may stand at a pose in a pit, for its manoeuvres: its whole body (its outline
 * and centre line, about every metre, posePlan.ts bodyFits) on ground fit to drive on (Nav.passableRaw: a cut face or a pit edge is not;
 * no further margin, the outline being its body), its centre line clear of the vehicles in `mask` (Nav.bodyMask, with
 * a passing vehicle's margin), off the roads unless `road`, and EXC_CLEAR clear of the excavator `exc` (the one
 * loading it, which it stands beside: kept out of `mask`).
 */
function truckFits(w: World, v: { halfL: number; halfW: number; rearExtent(): number }, exc: Vehicle | undefined) {
  if (!exc) return bodyFits(w, v);
  const fx = Math.sin(exc.yaw), fz = Math.cos(exc.yaw), hl = Math.max(0, exc.halfL - exc.halfW), rr = Math.max(0, exc.rearExtent() - exc.halfW);
  const ax = exc.x - fx * rr, az = exc.z - fz * rr, ux = fx * (hl + rr), uz = fz * (hl + rr), uu = ux * ux + uz * uz || 1;
  const clr = exc.halfW + EXC_CLEAR, clr2 = clr * clr;
  // (squared distances where they are clearly one side of clr or the other; Math.hypot only right at it, so every
  // answer is the one Math.hypot gives)
  const at = (x: number, z: number) => {
    const t = clamp(((x - ax) * ux + (z - az) * uz) / uu, 0, 1);
    const dx = x - ax - ux * t, dz = z - az - uz * t, d2 = dx * dx + dz * dz;
    return d2 > clr2 * (1 + 1e-9) ? true : d2 < clr2 * (1 - 1e-9) ? false : Math.hypot(dx, dz) >= clr;
  };
  // (a body whose centre is further than its reach and clr from the excavator is clear of it at every point)
  const far = (p: { x: number; z: number }, reach: number) => {
    const x = p.x, z = p.z, t = clamp(((x - ax) * ux + (z - az) * uz) / uu, 0, 1);
    const dx = x - ax - ux * t, dz = z - az - uz * t, lim = reach + clr + 1e-6;
    return dx * dx + dz * dz > lim * lim;
  };
  return bodyFits(w, v, at, undefined, far);
}
/** Combine two optional Nav masks (logical OR). */
function combineMask(a: Uint8Array | undefined, b: Uint8Array | undefined): Uint8Array | undefined {
  if (!a) return b;
  if (!b) return a;
  const out = new Uint8Array(a.length);
  for (let i = 0; i < out.length; i++) out[i] = a[i] | b[i];
  return out;
}
/** Mask covering the current pit's holding bay when `v` is already inside the pit (> 7 m from the bay), so intra-zone
 *  re-plans to a new loading spot never clip a truck waiting in or entering the holding bay (docs/TRAFFIC.md T9). */
function pitHoldMask(w: World, v: Vehicle): Uint8Array | undefined {
  if (!v.zoneId) return undefined;
  const z = zoneById.get(v.zoneId);
  if (!z?.inner) return undefined;
  const caps: { ax: number; az: number; bx: number; bz: number; r: number }[] = [];
  for (const en of z.entries) {
    if (en.hold === undefined || en.hold <= 0) continue;
    const hp = en.pts[en.hold], prev = en.pts[en.hold - 1];
    if (Math.hypot(v.x - hp.x, v.z - hp.z) <= 7) continue;
    const l = Math.hypot(hp.x - prev.x, hp.z - prev.z) || 1;
    const fx = (hp.x - prev.x) / l, fz = (hp.z - prev.z) / l;
    caps.push({ ax: hp.x - fx * 3.1, az: hp.z - fz * 3.1, bx: hp.x + fx * 3.1, bz: hp.z + fz * 3.1, r: 1.35 });
  }
  return caps.length ? w.nav.bodyMask(caps, v.halfW) : undefined;
}
/** How dump truck `v` plans its way in a pit (src/sim/posePlan.ts): at its turning radius, round the vehicles standing
 *  still nearby (none `ahead`: planned before its way is clear, Chunk.ahead) and the pit's holding bay (T9), beside
 *  excavator `exc` (truckFits); no work areas (the pit's own is where it works). */
function truckRig(w: World, v: Vehicle, exc: Vehicle | undefined, ahead: boolean): PoseRig {
  const hold = ahead ? undefined : pitHoldMask(w, v);
  if (!exc) {
    const rig = bodyRig(w, v, ahead);
    return hold ? { ...rig, veh: combineMask(rig.veh, hold) ?? rig.veh } : rig;
  }
  const rig = bodyRig(w, v, ahead, undefined, exc.id), f = truckFits(w, v, exc);
  // (its checks depend on where the excavator stands besides: PoseRig.memo)
  const memo = rig.memo && { ...rig.memo, tag: rig.memo.tag + '|exc', dyn: numSig([exc.x, exc.z, exc.yaw, exc.halfL, exc.halfW, exc.rearExtent()]) };
  return { ...rig, ...(hold ? { veh: combineMask(rig.veh, hold) ?? rig.veh } : {}), fits: (m, road) => f(m, road), memo };
}
/**
 * What a dump truck's way onto loading spot `s` beside excavator `exc` in `pit` costs (src/sim/maneuver.ts's costs),
 * each part in one manoeuvre at a truck's turning radius, clear of the excavator. Backing onto it: turned round on the
 * pit floor, from one of the points of the pit's way in nearest it (facing along the way in), or — a pit too tight to
 * turn round in — backed all the way down from one of the way in's points past the holding bay (facing back up it:
 * it turns round above, Vehicle.plan searching for that from the holding bay). Then off it onto one of the first few
 * points of the way out: forwards all the way (its load on); where it cannot, turning round on the way, at a cost
 * (LOADED_TURN: a spot it drives off forwards is the better one). Null if it cannot do both: Pit.truckSpot then
 * weighs another.
 */
function truckSpotCost(pit: { zone: string; shallow: boolean }, f: (p: Pose) => boolean, fOut: (p: Pose) => boolean, s: Pose, relaxed = false): { cost: number; down: boolean } | null {
  const z = zoneById.get(pit.zone);
  if (!z || !z.exits.length || z.exits[0].pts.length < 2) return null;
  if (!f(s)) return null;
  // a pit with a ramp (one lane): backed all the way down it and driven off forwards, only — not down nose first and
  // round on the ramp or the floor, nor round with its load on (a spot on the ramp facing down it was the cheapest
  // that way: down nose first, loaded, round 190° on the ramp, 2026-12-05); `relaxed`: where no spot lets it
  const strict = !pit.shallow && !relaxed;
  const turn = new Map<string, Pose & { d: number }>(), down = new Map<string, Pose & { d: number }>();
  for (const en of z.entries) for (let k = Math.max(1, en.hold ?? 1); k < en.pts.length; k++) {
    const p = en.pts[k], q = en.pts[k - 1], d = Math.hypot(p.x - s.x, p.z - s.z);
    if (p.x === q.x && p.z === q.z) continue;
    turn.set(`${p.x},${p.z}`, { x: p.x, z: p.z, yaw: Math.atan2(p.x - q.x, p.z - q.z), d });
    if (k > (en.hold ?? 0)) down.set(`${p.x},${p.z}`, { x: p.x, z: p.z, yaw: Math.atan2(q.x - p.x, q.z - p.z), d });
  }
  let cin: number | null = null, isDown = false;
  if (!strict) for (const a of [...turn.values()].sort((p, q) => p.d - q.d).slice(0, 3)) {
    const m = maneuver(a, s, TRUCK_BODY.turnR, f, { lastRev: true, maxCusps: 3, maxLen: a.d * 2.5 + 25 });
    if (m) { cin = m.cost; break; }
  }
  for (const a of [...down.values()].sort((p, q) => p.d - q.d)) {
    const m = maneuver(a, s, TRUCK_BODY.turnR, f, { firstRev: true, lastRev: true, maxCusps: 0, maxLen: a.d * 1.6 + 12 });
    if (m) { if (cin === null || m.cost < cin) { cin = m.cost; isDown = true; } break; }
  }
  if (cin === null) return null;
  const out = z.exits[0].pts;
  for (const fwd of strict ? [true] : [true, false]) for (let k = 0; k < Math.min(out.length - 1, 3); k++) {
    const p = out[k], q = out[k + 1];
    if (p.x === q.x && p.z === q.z) continue;
    const maxLen = Math.hypot(p.x - s.x, p.z - s.z) * 2.5 + 25;
    const m = maneuver(s, { x: p.x, z: p.z, yaw: Math.atan2(q.x - p.x, q.z - p.z) }, TRUCK_BODY.turnR, fOut, fwd ? { firstRev: false, lastRev: false, maxCusps: 0, maxLen } : { lastRev: false, maxCusps: 3, maxLen });
    if (m) return { cost: cin + m.cost + (fwd ? 0 : LOADED_TURN), down: isDown };
  }
  return null;
}

/** For Pit.truckSpot, the loading spots of excavator `exc` in `pit`: whether a truck's body fits on one (truckFits,
 *  clear of the excavator), and what its way onto it and off costs (truckSpotCost): off it, round the next truck
 *  waiting in the holding bay (it waits there while this one is loaded). */
function truckWay(w: World, pit: { zone: string; shallow: boolean }, exc: Vehicle) {
  const holds: { ax: number; az: number; bx: number; bz: number; r: number }[] = [];
  for (const en of zoneById.get(pit.zone)?.entries ?? []) {
    if (en.hold === undefined || en.hold < 1) continue;
    const h = en.pts[en.hold], q = en.pts[en.hold - 1], l = Math.hypot(h.x - q.x, h.z - q.z) || 1, fx = (h.x - q.x) / l, fz = (h.z - q.z) / l;
    // (stopped a little short of the point, HOLD_SHORT)
    const cx = h.x - fx * HOLD_SHORT, cz = h.z - fz * HOLD_SHORT, rear = TRUCK_BODY.rearExtent() - TRUCK_BODY.halfW, front = TRUCK_BODY.halfL - TRUCK_BODY.halfW;
    holds.push({ ax: cx - fx * rear, az: cz - fz * rear, bx: cx + fx * front, bz: cz + fz * front, r: TRUCK_BODY.halfW });
  }
  const fits = truckFits(w, TRUCK_BODY, exc);
  const f = fits(w.nav.bodyMask([], TRUCK_BODY.halfW), false), fOut = fits(w.nav.bodyMask(holds, TRUCK_BODY.halfW), false);
  return { fits: f, cost: (s: Pose) => truckSpotCost(pit, f, fOut, s), relaxed: pit.shallow ? undefined : (s: Pose) => truckSpotCost(pit, f, fOut, s, true) };
}

// ===================================================================== Wheel loader
export class Loader extends Vehicle {
  armL = 0.1; tilt = 0.2; fill = 0; phase = ''; truckId = 0; cycle = 0;
  tgt: { x: number; z: number; tx: number; tz: number } | null = null;
  bf: { x: number; z: number; dx: number; dz: number; bound: Rect } | null = null;
  /** The vehicle standing where it would work, while it waits for it to move (wait 'standTaken'); 0 otherwise. */
  waitFor = 0;
  /** Where that is, [x, z]: the stand on the pit edge or at the face it waits to get to, the one waitFor is the
   *  vehicle nearest (a machine parked there with nothing to do moves off: clearForLoader); [] otherwise. */
  waitAt: number[] = [];
  /** Where its current trip ends and the way it faces there (to route round a vehicle that stops in the way), null
   *  between trips. */
  goal: { x: number; z: number; yaw?: number } | null = null;
  /** Its nose is in the face, over a truck or over the pit edge: the next trip sets off backing out of it. */
  backOut = false;
  /** The poses its current trip may end at (first choice first), and the truck it is driving up to (0: none):
   *  to plan the last manoeuvre again when it gets there off the way it planned. */
  goalAlts: Pose[] = [];
  goalTruck = 0;
  /** Its current trip ends at the pit edge, tipping (see fits, 'edge'). */
  goalEdge = false;
  /** Waiting in its bay for a vehicle to clear the way to the stand it is to scoop from (see toNextStand). */
  wayWait = false;
  constructor() {
    super(); this.zoneLocks = false;
    this.kind = 'loader'; this.halfL = 3.6; this.halfW = 1.35; this.maxV = 4; this.turnR = 5; this.pivot = 0; this.wheelR = 0.75; this.wheelBase = 3.2;
    this.steerR = LOADER_STEER_R;
    this.j = [0, 0, 0.1, 0.2, 0];
  }
  canTake(_w: World, t: Task) { return t.type === 'loadOut' || t.type === 'backfill'; }
  onAssign(_w: World, t: Task) { this.phase = 'start'; t.state = 'assigned'; this.cycle = 0; }
  override available(w: World) { return this.active && this.taskId === 0 && w.isWorkTime(); }
  override update(w: World, dt: number) {
    this.stateT += dt;
    const t = this.taskId ? w.tasks.get(this.taskId) : undefined;
    if (t) this.work(w, t, dt);
    else {
      this.phase = '';
      if (onStockFace(w, this)) freeStockFace(w, this);
      this.armL = approach(this.armL, 0.1, dt * 0.4); this.tilt = approach(this.tilt, 0.25, dt);
      // nothing to do: back to its bay at the stockpile, not standing wherever the last job ended (a pit's
      // truck lane, the stockpile entrance)
      if (this.arrived && !this.inBay() && this.stateT > 5) { this.stateT = 0; this.toBay(w); }
      if (!this.arrived) this.drive(w, dt);
      this.setState('idle'); this.wait = '';
    }
    if (this.wait !== 'standTaken') { this.waitFor = 0; this.waitAt = []; }
    this.j[2] = this.armL; this.j[3] = this.tilt; this.j[4] = this.fill;
  }
  /** Straight on (or back) to (x, z) from where it stands, the way it faces: into the face. */
  private moveTo(w: World, x: number, z: number, rev = false) {
    this.route = [{ p: [this.x, this.z, x, z], rev, vmax: rev ? 1.8 : 3, ev: [], len: Math.hypot(x - this.x, z - this.z) }];
    this.ci = 0; this.si = 0; this.arrived = false; this.destZone = this.zoneId; this.destPort = '';
    void w;
  }
  private work(w: World, t: Task, dt: number): boolean {
    const backfill = t.type === 'backfill';
    switch (this.phase) {
      case 'start':
        if (!inStockWork(this.x, this.z)) {
          // on site: across it to the stockpile; still coming in from the city (just hired): by road
          const onLot = this.x > LOT.x0 && this.x < LOT.x1 && this.z > LOT.z0 && this.z < LOT.z1;
          if (onLot) this.toBay(w);
          else if (!this.plan(w, { zone: 'stockpile' })) return false;
          this.phase = 'travel'; t.state = 'travelling';
          return false;
        }
        this.phase = 'pick'; return false;
      case 'travel': if (this.drive(w, dt)) this.phase = 'pick'; return true;
      case 'pick': {
        const avoid = this.others(w);
        if (backfill) {
          this.bf = w.earth.backfillPoint(w, t.d.b, this.clearOf(w, avoid), this);
          if (!this.bf) {
            // nothing left to fill: the work package finishes (Earthworks.update); else a vehicle stands where the
            // loader would tip (the pump at its station on the pit edge): wait for it to move
            const free = w.earth.backfillPoint(w, t.d.b);
            if (!free) { w.tasks.complete(w, t); return false; }
            return this.holdOff(w, dt, 'standTaken', this.takenBy(w, free.x, free.z));
          }
        } else {
          const truck = w.logistics.loaderTruck(this);
          if (!truck) {
            // in its bay, clear of the way in the truck is coming by (the face free for a truck to tip meanwhile)
            if (onStockFace(w, this)) freeStockFace(w, this);
            if (this.arrived && !this.inBay()) this.toBay(w);
            if (!this.arrived) this.drive(w, dt);
            this.wait = 'noTruck'; this.setState('waitTruck'); return false;
          }
          this.truckId = truck.id;
          this.ignoreId = truck.id;
        }
        // (waiting for a vehicle to get out of the way: until it has, not setting off to meet it head on in the strip
        // in front of the pile as it goes, the bulldozer on its way to its standby south of the pile)
        const wf = this.wait === 'standTaken' && this.waitFor ? w.ent(this.waitFor) : undefined;
        if (wf instanceof Vehicle && !wf.removed && !wf.arrived && Math.hypot(wf.x - this.x, wf.z - this.z) < 30) return this.holdOff(w, dt, 'standTaken', wf.id);
        // (waiting in its bay for the way to a stand to clear: looked at again every 2 s)
        if (this.wayWait && this.wait === 'standTaken' && Math.floor(this.stateT / 2) === Math.floor((this.stateT - dt) / 2)) return this.holdOff(w, dt, 'standTaken', this.waitFor);
        this.wayWait = false;
        // (a load-out's stand clear of the truck it loads, too)
        const avoidS = backfill ? avoid : this.others(w, true);
        this.tgt = w.earth.scoopPoint(w, avoidS, this);
        if (!this.tgt) {
          // a truck or the bulldozer in the way of every face it could scoop: wait for it to move
          const free = w.earth.scoopPoint(w);
          if (free) {
            if (!backfill) { this.wait = 'standTaken'; this.waitFor = this.takenBy(w, free.x, free.z); this.setState('waitStand'); return false; }
            return this.holdOff(w, dt, 'standTaken', this.takenBy(w, free.x, free.z));
          }
          // nothing on the pile a bucket can pick up: a backfill keeps its task and waits for the soil being bought
          // in (src/sim/earthworks.ts), parked in its bay clear of the trucks tipping it, instead of dropping the
          // task to be handed straight back; a load-out has nothing to load
          if (!backfill) { w.tasks.complete(w, t); return false; }
          return this.holdOff(w, dt, 'noSoil');
        }
        // the face is one machine's at a time: a truck tipping there has it first
        if (!takeStockFace(w, this)) {
          // (the one at the face, or, with nobody at it, the one queued ahead of it)
          const fl = w.locks.get(STOCK_FACE, 1), by = fl.holders[0] ?? fl.queue.find((id) => id !== this.id) ?? 0;
          this.waitAt = [];
          if (!backfill) { this.wait = 'standTaken'; this.waitFor = by; this.setState('waitStand'); return false; }
          return this.holdOff(w, dt, 'standTaken', by, true);
        }
        // (none it can get to lined up from here: to its bay, choosing again there; in its bay, vehicles in the way of
        // all of them: wait there for them to move)
        if (!this.toNextStand(w, avoidS)) {
          if (!this.inBay()) { this.wait = ''; this.phase = 'travel'; return true; }
          this.wayWait = true; this.waitAt = [];
          return this.holdOff(w, dt, 'standTaken', this.inWay(w, this.tgt!.x, this.tgt!.z));
        }
        this.wait = '';
        this.phase = 'toPile';
        t.state = 'executing';
        return true;
      }
      case 'toPile':
        this.armL = approach(this.armL, 0.05, dt * 0.5); this.tilt = approach(this.tilt, -0.1, dt);
        this.setState('toPile');
        if (this.drive(w, dt)) {
          // lined up square to the face on the way there: crowd straight in at a walk, bucket flat on the ground (see
          // 'crowd' for where it stops: at most SCRAPE_MAX past the toe)
          const g = this.tgt!, dx = g.tx - g.x, dz = g.tz - g.z, d = Math.hypot(dx, dz) || 1;
          this.moveTo(w, g.tx - (dx / d) * (LOADER_REACH - SCRAPE_MAX), g.tz - (dz / d) * (LOADER_REACH - SCRAPE_MAX));
          this.route[0].vmax = 1.1;
          this.phase = 'crowd';
        }
        return true;
      case 'crowd':
        this.setState('scooping');
        this.armL = approach(this.armL, 0.02, dt * 0.5); this.tilt = approach(this.tilt, -0.05, dt);
        {
          // the bucket fills from the face as its edge goes in past the toe, the face slumping into the cut behind
          // it (Earthworks.cutFace); it stops when full, or as its front wheels reach the pile (CROWD_IN past the
          // toe of a face; a thin layer it drives onto, scraping on); what is left to fill comes in on the curl
          const fx = Math.sin(this.yaw), fz = Math.cos(this.yaw);
          const wheelsAt = w.terrain.heightAt(this.x + fx * (this.wheelBase / 2 + 0.6), this.z + fz * (this.wheelBase / 2 + 0.6));
          // (held up short of the face with next to nothing in the bucket: give it up and choose again, see 'curl')
          const held = this.wait === 'traffic' && this.blockT > 2 && this.fill < DRY;
          const done = this.drive(w, dt) || this.stateT > 10 || this.fill >= 0.98 || wheelsAt >= DRIVE_ON || held;
          const bx = this.x + fx * LOADER_REACH, bz = this.z + fz * LOADER_REACH;
          const room = LOADER_BUCKET * (1 - this.fill);
          const inFace = w.terrain.heightAt(bx + fx * 0.3, bz + fz * 0.3) > 0.05;
          const want = done ? room : inFace ? Math.min(room, LOADER_BUCKET * 0.35 * dt) : 0;
          if (want > 1e-4) this.fill += w.earth.cutFace(w, bx, bz, fx, fz, want) / LOADER_BUCKET;
          if (done) { this.phase = 'curl'; this.stateT = 0; this.route = []; this.arrived = true; this.backOut = true; }
        }
        return true;
      case 'curl':
        this.tilt = approach(this.tilt, 0.9, dt * 1.2); this.armL = approach(this.armL, 0.3, dt * 0.4);
        if (this.tilt >= 0.9) {
          // next to nothing in the bucket (it was held up short of the face): never off with an empty bucket, choose
          // where to scoop again
          if (this.fill < DRY) { this.phase = 'pick'; return true; }
          // off backing out of the face, turning on the way (a V: back out, then forward to where it tips). It keeps
          // the face: a backfill until it has driven out of the stockpile area, see 'toDump'; a load-out until the
          // truck is full, so no truck backs in to tip while it swings between the face and the truck
          if (backfill) {
            // where to tip, as things stand now (a pump may have pulled up at its station meanwhile)
            const clear = this.clearOf(w);
            if (!w.earth.backfillPoint(w, t.d.b, clear, this) && w.earth.backfillPoint(w, t.d.b)) { this.phase = 'holdLoad'; this.stateT = 0; return true; }
            if (!this.toTip(w, t, clear)) { this.route = []; this.arrived = true; this.phase = 'holdLoad'; this.stateT = 0; return true; }
          } else {
            const truck = w.ent(this.truckId) as DumpTruck | undefined;
            if (!truck) { this.phase = 'pick'; return true; }
            // (no way lined up onto either side of the truck from here: it waits with the load, see 'holdLoad', rather
            // than tipping it out wherever a way that only gets near the truck ends)
            if (!this.toTruck(w, truck)) { this.route = []; this.arrived = true; this.phase = 'holdLoad'; this.stateT = 0; return true; }
          }
          this.phase = 'toDump';
        }
        return true;
      case 'holdLoad': {
        if (!backfill) {
          // loading a truck, bucket full and no way lined up onto its side: it waits where it is (keeping the face, see
          // 'curl'), trying again every few seconds; after LOAD_HOLD_MAX, as near as it gets — never a standstill
          const truck = w.ent(this.truckId) as DumpTruck | undefined;
          if (!truck) { this.wait = ''; this.phase = 'pick'; return true; }
          this.wait = 'route'; this.waitFor = truck.id; this.setState('waitStand');
          if (this.stateT > 3 && Math.floor(this.stateT / 3) !== Math.floor((this.stateT - dt) / 3)
            && this.toTruck(w, truck, this.stateT > LOAD_HOLD_MAX)) { this.wait = ''; this.waitFor = 0; this.phase = 'toDump'; }
          return true;
        }
        // bucket full, every stand on the pit edge taken: wait in the bay, trying again every few seconds
        if (onStockFace(w, this)) freeStockFace(w, this);
        if (this.stateT > 3) {
          this.stateT = 0;
          const clear = this.clearOf(w);
          if ((w.earth.backfillPoint(w, t.d.b, clear, this) || !w.earth.backfillPoint(w, t.d.b)) && this.toTip(w, t, clear)) {
            this.wait = '';
            this.phase = 'toDump';
            return true;
          }
        }
        const free = w.earth.backfillPoint(w, t.d.b);
        this.wait = 'standTaken'; this.waitFor = free ? this.takenBy(w, free.x, free.z) : 0; this.setState('waitStand');
        if (!free) this.waitAt = [];
        // wait in the bay (from the pit edge too, with the load: not standing about among the pump and its mixers)
        if (this.arrived && !this.inBay()) this.toBay(w);
        if (!this.arrived) this.drive(w, dt);
        return false;
      }
      case 'toDump': {
        if (backfill && this.held.includes(STOCK_FACE) && !inStockWork(this.x, this.z)) freeStockFace(w, this);
        this.armL = approach(this.armL, 1, dt * 0.35);
        this.setState('carrying');
        if (this.drive(w, dt)) { this.phase = 'dump'; this.stateT = 0; }
        return true;
      }
      case 'dump': {
        // (lined up over the truck's bed, or square to the pit edge, on the way there: no squaring up on the spot)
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
          this.backOut = true;
          if (backfill) {
            // back for the next load (no soil left to scoop: it waits for more there, see 'pick'), backing away
            // from the pit edge on the way
            if (!w.earth.backfillPoint(w, t.d.b)) { w.tasks.complete(w, t); this.returnToStock(w); return true; }
            this.returnToStock(w); this.phase = 'travel';
          } else { this.offTruck(w, truck); this.phase = 'retreat'; }
        }
        return true;
      }
      case 'retreat':
        this.tilt = approach(this.tilt, 0.1, dt); this.armL = approach(this.armL, 0.2, dt * 0.4);
        if (this.drive(w, dt)) {
          const truck = w.ent(this.truckId) as DumpTruck | undefined;
          if (!truck || truck.loaded) { this.truckId = 0; this.ignoreId = 0; if (w.earth.stockVolume(w) < w.earth.stockCap * 0.55) { w.tasks.complete(w, t); return true; } }
          this.phase = 'pick';
        }
        return true;
    }
    return false;
  }
  /** Waits in its bay at the stockpile (clear of the trucks tipping there), saying why. */
  private holdOff(w: World, dt: number, why: string, by = 0, queued = false): false {
    // waiting in the bay holds no face (but stays in its queue when that is what it waits for)
    if (!queued && onStockFace(w, this)) freeStockFace(w, this);
    this.wait = why; this.waitFor = by; this.setState(why === 'noSoil' ? 'waitSoil' : 'waitStand');
    this.armL = approach(this.armL, 0.1, dt * 0.4); this.tilt = approach(this.tilt, 0.25, dt);
    if (this.arrived && !this.inBay()) this.toBay(w);
    if (!this.arrived) this.drive(w, dt);
    return false;
  }
  private inBay() { return Math.hypot(this.x - LOADER_WAIT.x, this.z - LOADER_WAIT.z) <= 1.5; }
  /** To the stand in front of the face it is to scoop (tgt), square to the face (or a metre or two further back on
   *  the same line: it crowds in from there all the same). */
  private toStand(w: World) {
    const g = this.tgt!;
    this.takePlan(w, this.standPlan(w, g, false)!, this.standAlts(g), 'stockpile', { lastRev: false, edge: true });
  }
  /**
   * To the stand of the highest soil it can get to lined up square to the face (Earthworks.scoopPoint with this as
   * its test; `avoid`: Nav.bodyMask of the vehicles to keep clear of). False if there is none from here: cornered
   * somewhere (the far end of the pile), it heads back to its bay to choose again there; in its bay, the vehicles
   * about stand in the way of every one it could get to (a truck tipping at the pile, on its way in or out): it waits
   * there for them to move (tgt: the stand it waits to get to; see 'pick'). Only where even with nothing about there
   * is no stand it could get to lined up does it make for the highest one, as near as it gets.
   */
  private toNextStand(w: World, avoid: Uint8Array): boolean {
    let plan: PosePlan | null = null;
    const sp = w.earth.scoopPoint(w, avoid, this, (c) => (plan = this.standPlan(w, c, true)) !== null);
    if (sp && plan) { this.tgt = sp; this.takePlan(w, plan, this.standAlts(sp), 'stockpile', { lastRev: false, edge: true }); return true; }
    if (!this.inBay()) { w.stats.count('loaderNoStand'); this.toBay(w); return false; }
    const bare = w.earth.scoopPoint(w, undefined, this, (c) => this.standPlan(w, c, true, true) !== null);
    if (bare) { this.tgt = bare; return false; }
    w.stats.count('loaderNoStand');
    this.toStand(w);
    return true;
  }
  /** The vehicle nearest the way from where it stands to (x, z) (the one in its way). */
  private inWay(w: World, x: number, z: number): number {
    let best = 0, bd = Infinity;
    const vx = x - this.x, vz = z - this.z, l2 = vx * vx + vz * vz || 1;
    for (const e of w.list) {
      if (!(e instanceof Vehicle) || e === this || e.removed || !e.active || e.offsite) continue;
      const t = clamp(((e.x - this.x) * vx + (e.z - this.z) * vz) / l2, 0, 1);
      const d = Math.hypot(e.x - this.x - vx * t, e.z - this.z - vz * t);
      if (d < bd) { bd = d; best = e.id; }
    }
    return best;
  }
  /** The stand in front of face `g`, square to it, or a metre or two further back on the same line (it crowds in from
   *  there all the same). */
  private standAlts(g: { x: number; z: number; tx: number; tz: number }): Pose[] {
    const d = Math.hypot(g.tx - g.x, g.tz - g.z) || 1, ux = (g.tx - g.x) / d, uz = (g.tz - g.z) / d, yaw = Math.atan2(ux, uz);
    return [0, 1, 2].map((b) => ({ x: g.x - ux * b, z: g.z - uz * b, yaw }));
  }
  /** The way to the stand for face `g` (with `exact`, only one lined up square to it; `bare`: as if no other vehicle
   *  stood about). */
  private standPlan(w: World, g: { x: number; z: number; tx: number; tz: number }, exact: boolean, bare = false): PosePlan | null {
    const alts = this.standAlts(g), yaw = alts[0].yaw, ux = Math.sin(yaw), uz = Math.cos(yaw);
    // already on that line, facing the face (a step short of the stand): it crowds in from where it is
    const along = (this.x - g.x) * ux + (this.z - g.z) * uz, across = (this.x - g.x) * uz - (this.z - g.z) * ux;
    if (!this.backOut && Math.abs(across) < 0.35 && along > -3 && along < 0.6 && Math.abs(angleDiff(this.yaw, yaw)) < 0.1) return { legs: [], goal: alts[0], exact: true };
    const pl = this.planPose(w, alts, { lastRev: false, edge: true, bare });
    return pl && (pl.exact || !exact) ? pl : null;
  }
  /**
   * Bucket full at the face, over to the truck it loads: the V a loader drives between face and truck, backing out
   * of the face and turning as it goes, then forward to the truck's side, square to it, the bucket reaching over the
   * middle of its bed. The side of the truck nearer the loader, square to it or, where that is what fits, coming
   * at it a little askew: the bucket over the middle of the bed all the same (the load heaps up there).
   */
  private toTruck(w: World, truck: DumpTruck, near = false): boolean {
    // the side nearer the loader first, else the other: only a way that ends lined up on it (one that only gets near
    // it would tip beside the bed — the side nearer could be the one against the hoarding); with `near`, past waiting
    // for that, a way as near as it gets
    const k0 = this.truckSide(truck).k;
    let best: { pl: PosePlan; alts: Pose[] } | null = null;
    for (const k of [k0, -k0]) {
      const { dx, dz, nx, nz } = this.truckSide(truck, k);
      const yaw0 = Math.atan2(-nx, -nz), alts: Pose[] = [];
      // (turned by da about the middle of the bed, the bucket reaching TRUCK_SIDE to it)
      const bx = dx - nx * TRUCK_SIDE, bz = dz - nz * TRUCK_SIDE;
      for (const da of [0, -0.15, 0.15, -0.3, 0.3]) {
        const y = yaw0 + da;
        alts.push({ x: bx - Math.sin(y) * TRUCK_SIDE, z: bz - Math.cos(y) * TRUCK_SIDE, yaw: y });
      }
      const pl = this.planPose(w, alts, { lastRev: false, truck });
      if (pl?.exact) { best = { pl, alts }; break; }
      if (pl && near && !best) best = { pl, alts };
    }
    if (!best) return false;
    this.takePlan(w, best.pl, best.alts, this.destZone || 'stockpile', { lastRev: false, truck });
    return true;
  }
  /** Where it tips into `truck` (dx, dz: on the bed's side nearer the loader), the way out from the truck there
   *  (nx, nz) and along the truck (tx, tz). */
  /** The side of the truck's bed the loader stands at to tip into it: side `k` (1 or -1), or else the side it is
   *  on now. */
  private truckSide(truck: DumpTruck, k = 0) {
    const tx = Math.sin(truck.yaw), tz = Math.cos(truck.yaw);
    const bx = truck.x - tx * BED_BACK, bz = truck.z - tz * BED_BACK;
    if (!k) k = (this.x - bx) * tz - (this.z - bz) * tx >= 0 ? 1 : -1;
    const nx = tz * k, nz = -tx * k;
    return { dx: bx + nx * TRUCK_SIDE, dz: bz + nz * TRUCK_SIDE, nx, nz, tx, tz, k };
  }
  /** Bucket empty over the truck: back to the face for the next one (the other arm of the V), backing away from the
   *  truck and turning on the way; to its bay with no face to scoop. */
  private offTruck(w: World, truck: DumpTruck | undefined) {
    const avoid = this.others(w, true);
    if (truck && !truck.loaded && w.earth.scoopPoint(w, avoid, this)) { this.toNextStand(w, avoid); return; }
    this.toBay(w);
  }
  /** To its bay at the stockpile (LOADER_WAIT), lengthwise (nose to the pile, or away from it), so it stands clear of
   *  the trucks' way to the loading spot and the dump stand. */
  private toBay(w: World) {
    this.toPose(w, [{ x: LOADER_WAIT.x, z: LOADER_WAIT.z, yaw: 0 }, { x: LOADER_WAIT.x, z: LOADER_WAIT.z, yaw: Math.PI }], 'stockpile');
  }
  /**
   * A vehicle has stopped in its way off the road (a pump that pulled up at its station on the pit edge, a mixer
   * waiting for it, the bulldozer parked at the pile), or meets one nose to nose that waits for it, or a person
   * stands in its way: go round it, or to another stand if it stands on this one or closes off the way to it, instead
   * of waiting to push through it. Held up by a person, this one plan also goes round the people standing about
   * (Vehicle.drive asks only after a few seconds: walking past, they are gone by then).
   */
  protected override blockedBy(w: World, b: Entity): boolean {
    if (b.kind === 'worker' && this.route[this.ci] && !this.route[this.ci].rev) {
      const fx = Math.sin(this.yaw), fz = Math.cos(this.yaw);
      const dx = b.x - this.x, dz = b.z - this.z, vf = dx * fx + dz * fz, vl = Math.abs(dx * fz - dz * fx);
      if (vf > 0 && vf < this.halfL + 1.5 && vl < this.halfW + 1.2) {
        const bx = this.x - fx * 3, bz = this.z - fz * 3;
        if (w.nav.passable(bx, bz, 1) && w.nav.los(this.x, this.z, bx, bz, 1)) {
          this.makeRoom({ p: [this.x, this.z, bx, bz], rev: true, vmax: V_REV, ev: [], len: 3, san: true });
          this.si = 0;
          return true;
        }
      }
    }
    roundPeople = !(b instanceof Vehicle);
    try { return this.reroute(w); } finally { roundPeople = false; }
  }
  private reroute(w: World): boolean {
    const g = this.goal, t = this.taskId ? w.tasks.get(this.taskId) : undefined;
    if (!g) return false;
    // on its way to its bay (nothing to do, or waiting there: for a truck, a stand, soil): round it to the bay (someone
    // standing in the bay itself: it waits for them to move)
    if (this.phase === '' || this.phase === 'pick' || this.phase === 'holdLoad') {
      if (!this.goalAlts.length || w.nav.masked(this.others(w), g.x, g.z)) return false;
      return this.toPose(w, this.goalAlts, this.destZone);
    }
    if (!['toDump', 'travel', 'toPile', 'retreat'].includes(this.phase)) return false;
    const avoid = this.others(w);
    // the place itself taken, or only to be got to past the vehicle: somewhere else
    if (w.nav.masked(avoid, g.x, g.z) || !w.nav.find(this.x, this.z, g.x, g.z, 1, 14000, avoid)) {
      if (t?.type === 'backfill' && this.phase === 'toDump') {
        const clear = this.clearOf(w, avoid);
        // no stand left clear: wait here with the load for one to clear ('holdLoad')
        if (!w.earth.backfillPoint(w, t.d.b, clear, this) || !this.toTip(w, t, clear)) { this.route = []; this.arrived = true; this.speed = 0; this.phase = 'holdLoad'; this.stateT = 0; return true; }
        return true;
      }
      if (this.phase === 'toDump') return false;
      if (!w.earth.scoopPoint(w, avoid, this)) { this.route = []; this.arrived = true; this.speed = 0; this.phase = 'pick'; return true; }
      if (!this.toNextStand(w, avoid)) {
        // (still in its bay, the way to every stand blocked: it stops and waits there, choosing again in 'pick')
        if (this.inBay()) { this.route = []; this.arrived = true; this.speed = 0; this.phase = 'pick'; }
        else if (this.phase === 'toPile') this.phase = 'travel';
      }
      return true;
    }
    const yaw = g.yaw ?? Math.atan2(g.x - this.x, g.z - this.z);
    const truck = this.phase === 'toDump' && t?.type === 'loadOut' ? w.ent(this.truckId) as DumpTruck | undefined : undefined;
    this.toPose(w, [{ x: g.x, z: g.z, yaw }], this.destZone, { lastRev: false, truck, edge: this.goalEdge });
    return true;
  }
  /** Where the other vehicles on site stand now, as Nav.bodyMask cells this loader cannot drive through (the same
   *  bodies and clearance Traffic.gapAhead stops for): its off-road legs and stands go round them. Not the truck
   *  it is loading (ignoreId), which it drives up to, unless `withTruck` (choosing where to scoop). While it plans
   *  its way round a person in its way (roundPeople), the people standing on the ground nearby too. */
  private others(w: World, withTruck = false): Uint8Array {
    const bodies: { ax: number; az: number; bx: number; bz: number; r: number }[] = [];
    for (const e of w.list) {
      if (e.removed || !e.active || e === this) continue;
      if (roundPeople && e.kind === 'worker' && w.traffic.isBody(e) && e.speed < 0.05 && Math.hypot(e.x - this.x, e.z - this.z) < PEOPLE_R) {
        bodies.push({ ax: e.x, az: e.z, bx: e.x, bz: e.z, r: 0.35 });
        continue;
      }
      if (!(e instanceof Vehicle) || (e.id === this.ignoreId && !withTruck) || e.offsite) continue;
      const fx = Math.sin(e.yaw), fz = Math.cos(e.yaw), hl = Math.max(0, e.halfL - e.halfW), rear = Math.max(0, e.rearExtent() - e.halfW);
      bodies.push({ ax: e.x - fx * rear, az: e.z - fz * rear, bx: e.x + fx * hl, bz: e.z + fz * hl, r: e.halfW });
    }
    return w.nav.bodyMask(bodies, this.halfW);
  }
  /** Where it may tip backfill: clear of the vehicles (`veh`, Nav.bodyMask) and of the areas where machines are at
   *  work (a pour at the pit: the pump's station and the mixers' bay), as Nav cells to keep out of. */
  private clearOf(w: World, veh = this.others(w)): Uint8Array {
    const work = w.earth.workAreas(w).filter((r) => !inRect(r, this.x, this.z));
    return work.length ? w.nav.rectMask(work, veh.slice()) : veh;
  }
  /** The stand at (x, z) taken: the vehicle nearest it (the one holding it), the stand kept as where it waits to get
   *  to (waitAt). */
  private takenBy(w: World, x: number, z: number): number {
    this.waitAt = [x, z];
    return this.nearestOther(w, x, z);
  }
  /** The other vehicle nearest (x,z): the one holding a stand. */
  private nearestOther(w: World, x: number, z: number): number {
    let best = 0, bd = Infinity;
    for (const e of w.list) {
      if (!(e instanceof Vehicle) || e === this || e.removed || !e.active || e.offsite) continue;
      const d = Math.hypot(e.x - x, e.z - z);
      if (d < bd) { bd = d; best = e.id; }
    }
    return best;
  }
  /**
   * Whether the loader may stand at pose p, as a check for manoeuvres (src/sim/maneuver.ts): its body (points along
   * its length, the nav's vehicle margin giving its width) on ground it can drive, clear of the vehicles in `avoid`,
   * not up on the pile; off the roads unless `road` (work never takes up a lane: docs/TRAFFIC.md); and clear of the
   * truck it is loading, only its raised bucket reaching over that truck's bed. `nose`: 'edge' — the front half of it,
   * up to its front axle, only on ground it can drive itself (at work: its front wheels go up to the toe of the face
   * or the pit edge, inside the nav's vehicle margin round them, the bucket reaching on over it); 'out' — the front
   * half not checked, nor that margin anywhere (only the ground under it): backing out of the face (or from over a
   * truck or the pit edge), its bucket and front wheels are still where it worked.
   */
  private fits(w: World, avoid: Uint8Array, truck: Vehicle | undefined, road: boolean, nose: 'full' | 'edge' | 'out' = 'full') {
    const rear = this.rearExtent() - this.halfW, front = this.halfL - this.halfW;
    const along = nose === 'out' ? [-rear, -rear / 2, 0] : nose === 'edge' ? [-rear, -rear / 2, 0, front / 2] : [-rear, -rear / 2, 0, front / 2, front];
    let tx0 = 0, tz0 = 0, tvx = 0, tvz = 0, tl2 = 1, clr = 0;
    if (truck) {
      const fx = Math.sin(truck.yaw), fz = Math.cos(truck.yaw), hl = truck.halfL - truck.halfW, rr = truck.rearExtent() - truck.halfW;
      tx0 = truck.x - fx * rr; tz0 = truck.z - fz * rr; tvx = fx * (hl + rr); tvz = fz * (hl + rr); tl2 = tvx * tvx + tvz * tvz || 1;
      clr = truck.halfW + this.halfW + 0.1;
    }
    return (p: Pose) => {
      const fx = Math.sin(p.yaw), fz = Math.cos(p.yaw);
      for (const s of along) {
        const x = p.x + fx * s, z = p.z + fz * s;
        const ground = nose === 'out' || (nose === 'edge' && s > 0) ? w.nav.passableRaw(x, z, 1) : w.nav.passable(x, z, 1);
        if (!ground || w.nav.masked(avoid, x, z)) return false;
        if (!road && w.isRoadAt(x, z)) { ROAD.rejects++; return false; }
        if (nearStock(x, z) && w.terrain.heightAt(x, z) >= DRIVE_ON) return false;
        // (the body up to its front wheels; the bucket arms and bucket reach over the bed)
        if (truck && s <= TRUCK_NOSE) {
          const t = clamp(((x - tx0) * tvx + (z - tz0) * tvz) / tl2, 0, 1);
          if (Math.hypot(x - tx0 - tvx * t, z - tz0 - tvz * t) < clr) return false;
        }
      }
      return true;
    };
  }
  /** Drive the legs planned (none: it is there already). */
  private follow(w: World, legs: Chunk[]) {
    if (!legs.length) { this.route = []; this.arrived = true; this.zoneId = this.destZone; void w; return; }
    this.route = legs; this.ci = 0; this.si = 0; this.arrived = false; this.destPort = '';
  }
  /**
   * Off to one of the poses `alts` (the first it can manage, in that order), arriving in zone `zone` (or none):
   * lined up on the way there, never squared up on the spot (docs/EARTHWORK.md, pose planning). See planPose.
   * False only for a `direct` re-plan that cannot be done in one go.
   */
  private toPose(w: World, alts: Pose[], zone: string, o: LoaderPoseOpts = {}): boolean {
    const pl = this.planPose(w, alts, o);
    if (!pl) return false;
    this.takePlan(w, pl, alts, zone, o);
    return true;
  }
  private takePlan(w: World, pl: PosePlan, alts: Pose[], zone: string, o: LoaderPoseOpts) {
    this.destZone = zone; this.destPort = '';
    this.goal = { x: pl.goal.x, z: pl.goal.z, yaw: pl.goal.yaw };
    this.goalAlts = alts.map((a) => ({ x: a.x, z: a.z, yaw: a.yaw })); this.goalTruck = o.truck?.id ?? 0; this.goalEdge = !!o.edge;
    this.backOut = false;
    if (!pl.exact) w.stats.count('loaderPoseMiss');
    this.follow(w, pl.legs);
  }
  /** The way from where it stands to one of the poses `alts`, lined up on the way (src/sim/posePlan.ts, planPose):
   *  planned at LOADER_R, backing out of where it worked first (backOut), its body clear of the truck it tips into. */
  private planPose(w: World, alts: Pose[], o: LoaderPoseOpts = {}): PosePlan | null {
    const veh = o.bare ? w.nav.bodyMask([], this.halfW) : this.others(w);
    const rig: PoseRig = {
      r: LOADER_R, veh, work: w.earth.workAreas(w), back: this.backOut, backOut: BACK_OUT, straightBack: STRAIGHT_BACK,
      vFwd: 2.4, vRev: 1.7, expand: SEARCH_EXPAND,
      fits: (m, road, nose, goal) => this.fits(w, m, goal ? o.truck : undefined, road, nose),
    };
    return planPose(w, { x: this.x, z: this.z, yaw: this.yaw }, alts, rig, { lastRev: o.lastRev, nose: o.edge ? 'edge' : 'full', direct: o.direct });
  }
  /** Got to a planned manoeuvre off its start (along a way across the site it does not keep to exactly, or backed
   *  off to let someone by): the last manoeuvre planned again from here, if it can be done in one go. */
  protected override replanManeuver(w: World): boolean {
    if (!this.goalAlts.length) return false;
    const truck = this.goalTruck ? w.ent(this.goalTruck) as Vehicle | undefined : undefined;
    const last = this.route[this.route.length - 1];
    return this.toPose(w, this.goalAlts, this.destZone, { lastRev: last ? last.rev : undefined, truck, edge: this.goalEdge, direct: true });
  }
  protected override legAvoid(w: World): Uint8Array { return this.others(w); }
  /** Off with a full bucket to a stand on the pit edge, facing where it tips: the deepest it can get to lined up so
   *  (Earthworks.backfillPoint with this as its test; `clear`: the cells to keep clear of). False if vehicles stand
   *  in the way of every one it could get to so (it waits with its load: 'holdLoad'). Only where even with nothing
   *  about there is none it could get to lined up does it make for the deepest one, as near as it gets. */
  private toTip(w: World, t: Task, clear: Uint8Array): boolean {
    const zone = w.earth.pits[t.d.b]?.zone ?? '', o: LoaderPoseOpts = { lastRev: false, edge: true };
    const pose = (st: { x: number; z: number; dx: number; dz: number }): Pose => ({ x: st.x, z: st.z, yaw: Math.atan2(st.dx - st.x, st.dz - st.z) });
    let plan: PosePlan | null = null;
    const bf = w.earth.backfillPoint(w, t.d.b, clear, this, (st) => { const pl = this.planPose(w, [pose(st)], o); plan = pl?.exact ? pl : null; return plan !== null; });
    if (bf && plan) { this.bf = bf; this.zoneId = ''; this.takePlan(w, plan, [pose(bf)], zone, o); return true; }
    const bare = w.earth.backfillPoint(w, t.d.b, clear, this, (st) => !!this.planPose(w, [pose(st)], { ...o, bare: true })?.exact);
    if (bare) { this.bf = bare; return false; }
    w.stats.count('loaderNoTip');
    this.bf = w.earth.backfillPoint(w, t.d.b, clear, this) ?? this.bf;
    this.zoneId = '';
    this.toPose(w, [pose(this.bf!)], zone, o);
    return true;
  }
  /** Back to the stockpile for the next bucket: to the face if it can book it now, else to its bay (a truck tipping
   *  there has it), queuing for it there ('pick') — not from the pit edge: queued at its head while it drove back
   *  across the site, the face stood free with nobody at it, everyone queued behind it waiting on it. */
  private returnToStock(w: World) {
    const avoid = this.others(w);
    if (!takeStockFace(w, this, false) || !w.earth.scoopPoint(w, avoid, this)) { this.toBay(w); return; }
    this.toNextStand(w, avoid);
  }
}

interface LoaderPoseOpts {
  /** Arrive backing (true) or forwards (false: bucket first); either if unset. */
  lastRev?: boolean;
  /** The truck it drives up to, to tip into (its bucket reaching over the bed). */
  truck?: Vehicle;
  /** Tipping over the pit edge: its front wheels go up to the edge (fits, 'edge'). */
  edge?: boolean;
  /** Only in one manoeuvre from where it stands (null if there is none). */
  direct?: boolean;
  /** As if no other vehicle stood about: to tell a way that vehicles stand in from no way at all. */
  bare?: boolean;
}

/** From a truck's centre back to the middle of its bed (m), and from there out to where a loader stands to tip into
 *  it (its centre, the bucket then reaching over the bed). */
const BED_BACK = 1.6, TRUCK_SIDE = 4.0;
/** How long a loader with a full bucket waits for a way lined up onto the truck's side before it takes one as near as it
 *  gets (sim s; Loader holdLoad): never a standstill. */
const LOAD_HOLD_MAX = 60;
/** How long an excavator boxed in by cuts too steep for it all round waits before it climbs down one (sim s; 'boxed'). */
const BOXED_CLIMB = 60;
/** How far it backs out of where it worked (the face, a truck, the pit edge) before its nose has to be clear (m). */
const BACK_OUT = 2.4;
/** How far it may back straight out of where it worked before it turns (m): out of a cut in the face. */
const STRAIGHT_BACK = [0, 2, 4, 6, 8, 10, 12];
/** How many poses a manoeuvre search may look at (maneuver.ts, searchManeuver). */
const SEARCH_EXPAND = 2500;
/** How far ahead of the loader's centre its body keeps clear of the truck it loads (m): up to its front wheels; the
 *  bucket arms and the raised bucket reach on over the truck's side and bed. */
const TRUCK_NOSE = 1.0;
/** The turning radius the loader's manoeuvres are planned at (m, at its centre): an articulated loader of its size
 *  (3.2 m wheelbase) at about 45° of articulation; it steers a little tighter than that (LOADER_STEER_R), so it can
 *  keep to the planned arcs. */
const LOADER_R = 4.3, LOADER_STEER_R = 3.9;
/** A bucket filled less than this is no load to drive off with (it scoops again). */
const DRY = 0.3;
/** Planning its way round a person in its way (Loader.blockedBy): the loader's `others` then also has the people
 *  standing on the ground within PEOPLE_R metres of it. Set only for the length of that one call. */
let roundPeople = false;
const PEOPLE_R = 30;
/** Where the bulldozer waits at the stockpile when it has pushed it up: on the bench along the top of the pile at its
 *  far (north) end, nose south (on level ground there while the pile is still low), out of the way of the trucks
 *  tipping at the foot of the pile, the loader working its south face and the trucks it loads, south of the pile;
 *  the other, when the loader is waiting for it to move from the first (the pile nearly all taken), the open ground
 *  south of the pile. */
const DOZER_STANDBY = [{ x: PILE_MID, z: 36 }, { x: 57.5, z: 12.5 }];
/** One push task's passes at most (docs/EARTHWORK.md §2): each takes a bladeful (up to 4 m³) up the ramp. */
const PUSH_PASSES = 12;
/** How far ahead of the bulldozer's centre its blade's cutting edge is (m). */
const BLADE_AHEAD = 3.0;
/** Within the ground the loader works the stockpile from (Earthworks STOCK_WORK, with a metre's margin). */
const inStockWork = (x: number, z: number) => x > 52 && x < 64 && z > 7 && z < 44;
/** Ground where the stockpile may lie, and the open ground south of it where the loader turns and loads trucks:
 *  the loader keeps off soil it cannot drive on there (DRIVE_ON). */
const nearStock = (x: number, z: number) => x > 52 && x < 64 && z > 0 && z < 44;
/** Excavator.houseToWorld's point of a house-plane position; `of`, `F`: whose it is and the frame it turns with
 *  (y, cos/sin pitch, roll, swing, yaw), for frontClip to do the same sums without an object per point. */
type HouseAt = ((r: number, h: number, s?: number) => { x: number; z: number; h: number }) & { of?: object; F?: number[] };
const inRect = (r: Rect, x: number, z: number) => x >= r.x0 && x <= r.x1 && z >= r.z0 && z <= r.z1;
/**
 * Where a site machine parked with nothing to do (`self`: where it finished its last job) goes to get out of the way
 * of vehicle `by`, which waits for it (the roller compacting the plot the bulldozer has just graded, or the other way
 * round): off the area `by` is working (its task's rect, with room for self's length), if self stands in it; else to
 * the side of by's line, clear of the way by has still to go (a truck's manoeuvre may turn back across it). On ground
 * self can drive (nav class `cls`) and get to, off the roads. Null: nowhere.
 */
function standAside(w: World, self: Vehicle, by: Entity, cls: 1 | 2): { x: number; z: number } | null {
  const t = by.taskId ? w.tasks.get(by.taskId) : undefined, r = t?.d.rect as Rect | undefined;
  if (r && inRect(r, self.x, self.z)) return outOf(w, self, [r], cls, w.earth.workAreas(w));
  const cands: { x: number; z: number }[] = [];
  {
    const md = (by as Vehicle).moveDir ?? 1, fx = Math.sin(by.yaw) * md, fz = Math.cos(by.yaw) * md;
    const lat = (self.x - by.x) * fz - (self.z - by.z) * fx, side = lat >= 0 ? 1 : -1;
    for (const sd of [side, -side]) for (const k of [0, 1.5, 3, 5, 8]) {
      const d = sd * (self.halfW + by.halfW + 1.5 + k) - lat;
      cands.push({ x: self.x + fz * d, z: self.z - fx * d });
    }
  }
  const way = by instanceof Vehicle ? by.route.slice(by.ci).flatMap((c) => c.p) : [];
  const clear = self.halfL + by.halfW + 0.5;
  const offWay = (c: { x: number; z: number }) => { for (let k = 0; k + 1 < way.length; k += 2) if (Math.hypot(way[k] - c.x, way[k + 1] - c.z) < clear) return false; return true; };
  // (nor into an area another machine is at work in: off out of it again it would stand in the way once more)
  return firstReachable(w, self, cands.filter(offWay), cls, w.earth.workAreas(w));
}
/** The nearest place clear of all of `rects` (with room for self's length round them) and of every one of `also`
 *  (other machines' work areas, Earthworks.workAreas: its body clear of them), on ground self can drive (nav class
 *  `cls`) and get to, off the roads; null if there is none. Looked for round `rects`, further out if need be: a place
 *  just off the one it leaves may be in another — leaving that, it came back, and to and fro (an idle bulldozer
 *  between plot D being compacted and pit C's way in, 341 times in 36 h of the empty lot, 2026-12-05). */
function outOf(w: World, self: Vehicle, rects: Rect[], cls: 1 | 2, also: Rect[] = [], away?: { x: number; z: number }): { x: number; z: number } | null {
  const m = self.halfL + 1.5;
  let cands: { x: number; z: number }[] = [];
  for (const out of [m, m + 4, m + 8]) for (const r of rects) {
    const R = { x0: r.x0 - out, z0: r.z0 - out, x1: r.x1 + out, z1: r.z1 + out };
    for (let x = R.x0; x <= R.x1 + 1e-6; x += 2) cands.push({ x, z: R.z0 }, { x, z: R.z1 });
    for (let z = R.z0 + 2; z < R.z1; z += 2) cands.push({ x: R.x0, z }, { x: R.x1, z });
  }
  cands.sort((a, b) => Math.hypot(a.x - self.x, a.z - self.z) - Math.hypot(b.x - self.x, b.z - self.z));
  // (with `away`, where the vehicle it makes room for comes from: the places on the far side of the first rect from
  // it first, out of the way it comes in by)
  if (away && rects.length) {
    const r = rects[0], dc = Math.hypot((r.x0 + r.x1) / 2 - away.x, (r.z0 + r.z1) / 2 - away.z);
    const far = (c: { x: number; z: number }) => Math.hypot(c.x - away.x, c.z - away.z) >= dc;
    cands = [...cands.filter(far), ...cands.filter((c) => !far(c))];
  }
  const g = self.halfL;
  return firstReachable(w, self, cands, cls, [
    ...rects.map((r) => ({ x0: r.x0 - m + 0.5, z0: r.z0 - m + 0.5, x1: r.x1 + m - 0.5, z1: r.z1 + m - 0.5 })),
    ...also.map((r) => ({ x0: r.x0 - g, z0: r.z0 - g, x1: r.x1 + g, z1: r.z1 + g })),
  ]);
}
/** Round the stand a loader waits to get to (Loader.waitAt), how far a machine parked with nothing to do is in its way
 *  (m, either way along x and z): the stand, square to the pit edge or the face, and the room it turns into it in
 *  (LOADER_R); and how far off one can be and still be (further off, the loader is held up by something else). */
const LOADER_ROOM = 8, LOADER_ROOM_MAX = 20;
/**
 * A machine parked with nothing to do that a loader is waiting for (wait 'standTaken', waitFor: the vehicle nearest
 * the stand it wants on the pit edge or at the face, Loader.waitAt): off out of the way, beyond a square round that
 * stand (LOADER_ROOM; out past where it stands now if it has moved off once and the loader still waits for it), on
 * ground it can drive (nav class `cls`) and get to, clear of the areas machines are at work in. True if it set off
 * (`go`). Without it an idle roller 5 m from the one stand left on tower A's margin held the loader up, its bucket
 * full, for 4 days: no way in to the stand, the loader never drove up to it to make it move (Vehicle.makeWay) —
 * the empty lot, lifecycle.test.ts, 2026-12-10.
 */
function clearForLoader(w: World, self: Vehicle, cls: 1 | 2, go: (x: number, z: number) => void): boolean {
  for (const e of w.list) {
    if (!(e instanceof Loader) || e.removed || e.wait !== 'standTaken' || e.waitFor !== self.id || e.waitAt.length < 2) continue;
    const [gx, gz] = e.waitAt, d = Math.max(Math.abs(self.x - gx), Math.abs(self.z - gz));
    if (d > LOADER_ROOM_MAX) continue;
    const R = Math.max(LOADER_ROOM, d + 1);
    // (on the far side of the stand from the loader if it can: not into the way it comes in by)
    const to = outOf(w, self, [{ x0: gx - R, z0: gz - R, x1: gx + R, z1: gz + R }], cls, w.earth.workAreas(w), e);
    if (to) { go(to.x, to.z); w.stats.count('madeWay'); return true; }
    // (nowhere to go just now: looked for again in a while, not every step)
    self.stateT = 0;
    return false;
  }
  return false;
}
function firstReachable(w: World, self: Vehicle, cands: { x: number; z: number }[], cls: 1 | 2, notIn: Rect[]) {
  let tries = 0;
  // (all of it off the roads, whichever way it ends up facing: nothing within its half length of the spot)
  const offRoad = (x: number, z: number) => !w.isRoadAt(x, z) && [0, 1, 2, 3, 4, 5, 6, 7].every((k) => !w.isRoadAt(x + Math.sin(k * Math.PI / 4) * (self.halfL + 0.3), z + Math.cos(k * Math.PI / 4) * (self.halfL + 0.3)));
  for (const c of cands) {
    if (!w.nav.passable(c.x, c.z, cls) || !offRoad(c.x, c.z) || notIn.some((r) => inRect(r, c.x, c.z))) continue;
    if (w.nav.find(self.x, self.z, c.x, c.z, cls, 6000)) return c;
    if (++tries >= 6) break;
  }
  return null;
}
const segDist = (x: number, z: number, ax: number, az: number, bx: number, bz: number) => {
  const dx = bx - ax, dz = bz - az, l2 = dx * dx + dz * dz, t = l2 ? clamp(((x - ax) * dx + (z - az) * dz) / l2, 0, 1) : 0;
  return Math.hypot(x - ax - dx * t, z - az - dz * t);
};
/**
 * What an idle site machine `v` standing at (x, z) is in the way of, with `m` m to spare round its body (its half
 * length, whichever way it faces: `c`): a road; an area another machine is at work in (Earthworks.workAreas); a bay —
 * the body of the vehicle that stands in it, up to 6 m either way along its heading, 1.5 m across — or a holding bay,
 * or a way in or out of one, a body's half width either side; a zone's area (a plot, a pit, the yard, the stockpile);
 * a pit; a building with room for its scaffold round it. '' if nothing: open ground. Common sense for a machine with
 * nothing to do: park where nobody is going to need the ground — the roller had stood on bay D's pump stand and the way
 * back into the mixer bay beside it all day with open ground across the way (2026-12-05).
 */
export function parkedInWay(w: World, v: Vehicle, x: number, z: number, m: number, areas = w.earth.workAreas(w)): string {
  const c = v.halfL + m;
  for (let k = 0; k <= 8; k++) { const a = (k * Math.PI) / 4, r = k === 8 ? 0 : c; if (w.isRoadAt(x + Math.sin(a) * r, z + Math.cos(a) * r)) return 'road'; }
  // (inRect of each rectangle grown by c, written out: the same comparisons without an object for each)
  if (areas.some((r) => x >= r.x0 - c && x <= r.x1 + c && z >= r.z0 - c && z <= r.z1 + c)) return 'workArea';
  for (const zn of ZONES) {
    const fx = Math.sin(zn.pose.yaw), fz = Math.cos(zn.pose.yaw), dx = x - zn.pose.x, dz = z - zn.pose.z;
    if (!zn.inner && Math.abs(dx * fx + dz * fz) < 6 + c && Math.abs(dx * fz - dz * fx) < 1.5 + c) return `bay:${zn.id}`;
    // (the ways' segments only if (x, z) is near enough the box round all their points: no farther from a segment)
    const wb = wayBox(zn), lim = 1.5 + c + 1e-3;
    if (x > wb[0] - lim && x < wb[2] + lim && z > wb[1] - lim && z < wb[3] + lim) {
      for (const e of zn.entries) for (let k = 1; k < e.pts.length; k++) if (segDist(x, z, e.pts[k - 1].x, e.pts[k - 1].z, e.pts[k].x, e.pts[k].z) < 1.5 + c) return `way:${zn.id}`;
      for (const e of zn.exits) for (let k = 1; k < e.pts.length; k++) if (segDist(x, z, e.pts[k - 1].x, e.pts[k - 1].z, e.pts[k].x, e.pts[k].z) < 1.5 + c) return `way:${zn.id}`;
    }
    const n = zn.inner;
    if (n && x >= n.x0 - c && x <= n.x1 + c && z >= n.z0 - c && z <= n.z1 + c) return `area:${zn.id}`;
  }
  for (const b of BUILDINGS) {
    const p = b.pit, r = bRect(b);
    if (p && x >= p.x0 - c && x <= p.x1 + c && z >= p.z0 - c && z <= p.z1 + c) return `pit:${b.id}`;
    if (x >= r.x0 - c - 2 && x <= r.x1 + c + 2 && z >= r.z0 - c - 2 && z <= r.z1 + c + 2) return `building:${b.id}`;
  }
  return '';
}
/** Box [x0, z0, x1, z1] round every point of a zone's ways in and out (the zones are the site's fixed layout). */
const wayBoxes = new WeakMap<object, number[]>();
function wayBox(zn: (typeof ZONES)[number]): number[] {
  let b = wayBoxes.get(zn);
  if (b) return b;
  b = [Infinity, Infinity, -Infinity, -Infinity];
  for (const e of [...zn.entries, ...zn.exits]) for (const p of e.pts) { b[0] = Math.min(b[0], p.x); b[1] = Math.min(b[1], p.z); b[2] = Math.max(b[2], p.x); b[3] = Math.max(b[3], p.z); }
  wayBoxes.set(zn, b);
  return b;
}
/** A machine parked with nothing to do looks into whether it is in the way every this many steps (1 s; parkClear). */
const PARK_LOOK = 20;
/** Parked with nothing to do where it is in the way (parkedInWay: on a bay or a way in, in an area where another
 *  machine is at work or is to work, by a pit or a building), once it has stood there a few seconds: off to the
 *  nearest open ground within 45 m, clear of all of it with half a metre to spare — so that, there, it is in nobody's
 *  way (no to and fro: where it goes is clear by more than it has to be to stay). None it can get to: it stays where
 *  it is. True if it set off. (A bulldozer on the stockpile's ground is the stockpile's business: its standby there,
 *  Bulldozer.update.) */
function parkClear(w: World, self: Vehicle, cls: 1 | 2, go: (x: number, z: number) => void): boolean {
  if (self.taskId || !self.arrived || self.leaving || self.stateT < 5) return false;
  // (looked into once a second, each machine on a step of its own: it has stood there five already, and with nowhere
  // to go it would scan the ground about it every step — docs/PERFORMANCE.md M6)
  if ((w.tick + self.id) % PARK_LOOK !== 0) return false;
  const areas = w.earth.workAreas(w);
  if (!parkedInWay(w, self, self.x, self.z, 0, areas)) return false;
  // (room for its body whichever way it ends up facing: no prop, shed or slope under any of it — the centre's cell
  // passable alone had a light tower under a parked bulldozer's blade, props.test.ts)
  const R = Math.hypot(Math.max(self.halfL, self.rearExtent()), self.halfW) + 0.3;
  const roomy = (x: number, z: number) => {
    for (let r = R; r > 0.5; r -= 1) for (let k = 0; k < 16; k++) { const a = (k * Math.PI) / 8; if (!w.nav.passableRaw(x + Math.sin(a) * r, z + Math.cos(a) * r, cls)) return false; }
    return true;
  };
  // (nor where another vehicle stands: the bulldozer went for the ground the roller stood on, just as the roller set off
  // from it for the plot — the two head on half way, 2026-12-05)
  const others = w.list.filter((e): e is Vehicle => e instanceof Vehicle && e !== self && !e.removed).map((e) => ({ x: e.x, z: e.z, r: R + Math.hypot(Math.max(e.halfL, e.rearExtent()), e.halfW) + 1 }));
  const free = (x: number, z: number) => others.every((o) => Math.hypot(x - o.x, z - o.z) >= o.r);
  const cands: { x: number; z: number; d: number }[] = [];
  for (let gx = -45; gx <= 45; gx += 2) for (let gz = -45; gz <= 45; gz += 2) {
    const d = Math.hypot(gx, gz), x = Math.round(self.x) + gx, z = Math.round(self.z) + gz;
    if (d > 45 || !w.nav.passable(x, z, cls) || inStockWork(x, z) || !roomy(x, z) || !free(x, z)) continue;
    cands.push({ x, z, d: Math.hypot(x - self.x, z - self.z) });
  }
  cands.sort((a, b) => a.d - b.d || a.x - b.x || a.z - b.z);
  const to = firstReachable(w, self, cands.filter((c) => !parkedInWay(w, self, c.x, c.z, 0.5, areas)), cls, []);
  if (!to) return false;
  go(to.x, to.z);
  w.stats.count('leftWorkArea');
  return true;
}

// ===================================================================== Bulldozer
export class Bulldozer extends Vehicle {
  ripper = 0; blade = 0.6; bladeLoad = 0; phase = ''; lane = 0; lanes: number[][] = []; passN = 0;
  /** Pushing the stockpile up: 1 once the blade has picked up a load on this pass (it stops when it has laid it). */
  carry = 0;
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
    // (pushing the stockpile up: each pass planned as it goes, pushWork)
    if (t.type === 'spread') return out;
    // pushed across the plot towards the side its spoil goes to (earthworks.ts spoilStrip; west in a task without
    // one), the soil it cuts off carried off the plot into a berm there
    const side = t.d.spoil?.side ?? 'W';
    if (side === 'W' || side === 'E') for (let z = r.z0 + 1.6; z <= r.z1 - 1.6; z += 3.0) out.push(side === 'W' ? [r.x1 + 0.5, z, r.x0 - 1.5, z] : [r.x0 - 0.5, z, r.x1 + 1.5, z]);
    else for (let x = r.x0 + 1.6; x <= r.x1 - 1.6; x += 3.0) out.push(side === 'S' ? [x, r.z1 + 0.5, x, r.z0 - 1.5] : [x, r.z0 - 0.5, x, r.z1 + 1.5]);
    void w;
    return out;
  }
  override update(w: World, dt: number) {
    this.stateT += dt;
    const t = this.taskId ? w.tasks.get(this.taskId) : undefined;
    if (t) this.work(w, t, dt);
    else {
      if (onStockFace(w, this)) freeStockFace(w, this);
      this.ripper = approach(this.ripper, 0, dt * 0.75); this.blade = approach(this.blade, this.carryLift(w), dt * 1.2);
      if (!this.arrived) this.drive(w, dt);
      // parked in somebody's way (on a bay or a way in, in an area another machine is at work or to work in): off to
      // open ground — not on the stockpile's, where its standby is (below)
      else if (!inStockWork(this.x, this.z) && parkClear(w, this, 2, (x, z) => this.offroad(w, x, z))) this.stateT = 0;
      // parked where the loader wants to work (it is waiting for this dozer to move): out of its way — at the
      // stockpile to the standby south of the pile; elsewhere (on the pit edge it tips from), or with neither standby
      // to go to, off out of the way of the stand it waits for
      else if (this.stateT > 20 && w.list.some((e) => e instanceof Loader && e.wait === 'standTaken' && e.waitFor === this.id)) {
        const to = inStockWork(this.x, this.z) ? DOZER_STANDBY.find((s) => Math.hypot(s.x - this.x, s.z - this.z) > 4 && w.nav.passable(s.x, s.z, 2)) : undefined;
        if (to) { this.offroad(w, to.x, to.z); this.stateT = 0; }
        else if (clearForLoader(w, this, 2, (x, z) => this.offroad(w, x, z))) this.stateT = 0;
      }
      this.setState('idle'); this.wait = '';
    }
    this.j[2] = this.blade; this.j[3] = this.bladeLoad; this.j[4] = this.ripper;
  }
  override packUp(_w: World, dt: number): boolean {
    this.ripper = approach(this.ripper, 0, dt * 0.75);
    this.j[4] = this.ripper;
    return this.ripper === 0;
  }
  /** Parked with nothing to do where a vehicle wants to go (the roller compacting the plot it has just graded): off
   *  out of its way (standAside). */
  override makeWay(w: World, by: Entity) {
    if (this.taskId || !this.arrived || this.leaving) return;
    const to = standAside(w, this, by, 2);
    if (to) { this.offroad(w, to.x, to.z); this.stateT = 0; w.stats.count('madeWay'); }
  }
  /** Held up on its way across the site (to its next lane, or out of someone's way): round what is in the way. */
  protected override blockedBy(w: World, _b: Entity): boolean {
    return (this.phase === 'toLane' || !this.taskId) && rerouteOffroad(w, this, 2, (x, z) => this.offroad(w, x, z));
  }
  private zoneFor(t: Task) { return t.d.zone ?? (t.type === 'spread' ? 'stockpile' : ''); }
  /** The blade's lift (Bulldozer.j[2]: its edge 0.75 m higher per unit, in the body's frame as it rides on the ground)
   *  that puts its cutting edge at height `y` where it is now, BLADE_AHEAD in front: up over the foot of a ramp the
   *  tracks have not reached yet, down below them into soil it is to cut (as far as a blade goes). */
  private liftTo(w: World, y: number): number {
    return clamp((y - this.bladeBase(w).y) / 0.75, -0.4, 1.5);
  }
  /** Height of the blade's cutting edge at lift 0 where it is now (the body's frame as it rides on the ground, as
   *  drawn): with the lift (0.75 m a unit) on top, where it cuts and lays soil; `grade`, the body's slope (rise per
   *  metre forward), the blade's bottom tilted with it. */
  private bladeBase(w: World): { y: number; grade: number } {
    const fr = vehicleGroundFrame((x, z) => w.groundY(x, z), this.x, this.z, this.yaw, this.halfL, this.halfW);
    const grade = Math.tan(fr.pitch);
    return { y: fr.y + grade * BLADE_AHEAD + 0.045, grade };
  }
  /** Carrying the blade (travelling, parked): 0.6, or high enough to clear the ground in front of it. */
  private carryLift(w: World): number {
    const fx = Math.sin(this.yaw), fz = Math.cos(this.yaw);
    return Math.max(0.6, this.liftTo(w, w.groundY(this.x + fx * BLADE_AHEAD, this.z + fz * BLADE_AHEAD) + 0.15));
  }
  /**
   * Pushing the soil trucks have tipped at the foot of the stockpile up onto it (task 'spread', docs/EARTHWORK.md §2).
   * With the stockpile face booked (one machine's at a time: a truck tipping, the loader scooping, this), pass after
   * pass: from south of the tipped soil in the push lane with the most of it (Earthworks.pushPlan), nose north, blade
   * down into it; up its lane to the foot of the ramp at the south end of the pile, over to the middle of the pile as
   * it climbs, and along the bench on top: the blade cuts what stands above the pile's shape (pileEnvelope) into a
   * bladeful (up to 4 m³, seen on the blade), rides up over the rest once full, and lays it where the pile is still
   * short of its shape, the soil slumping to its angle of repose round it; what is left at the far end of the bench
   * goes on over it, down the north slope (Earthworks.spillOver). When the blade is empty and nothing stands above
   * the shape further on, it stops and backs down for the next pass. Done when there is nothing left to push, a pass
   * got none of it up, or a truck or the loader is waiting for the face: off to wait on the bench.
   */
  private pushWork(w: World, t: Task, dt: number): boolean {
    const ea = w.earth, fx = Math.sin(this.yaw), fz = Math.cos(this.yaw);
    switch (this.phase) {
      case 'start': {
        this.blade = approach(this.blade, this.carryLift(w), dt * 1.2);
        if (!takeStockFace(w, this)) {
          if (!this.arrived) this.drive(w, dt);
          this.wait = 'queue'; this.setState('waitStand');
          return false;
        }
        this.wait = '';
        const s = this.passN < PUSH_PASSES ? ea.pushPlan(w) : null;
        if (!s) { this.endPush(w, t); return false; }
        this.lanes = [[s.x, s.z, s.total, s.room]];
        if (inStockWork(this.x, this.z) || !this.plan(w, { zone: 'stockpile', target: s })) this.offroad(w, s.x, s.z);
        this.phase = 'toLane'; t.state = 'travelling';
        return false;
      }
      case 'toLane':
        this.blade = approach(this.blade, this.carryLift(w), dt * 1.2);
        this.setState('travel');
        if (this.drive(w, dt)) {
          const [sx, sz] = this.lanes[0];
          // (not there: held up and stopped short, say) on to it first
          if (Math.hypot(sx - this.x, sz - this.z) > 1.5) { this.offroad(w, sx, sz); return true; }
          // up the lane to the foot of the ramp, over to the middle as it climbs, along the bench to its far end
          const way = [sx, PILE_BASE.z0 - BLADE_AHEAD, PILE_MID, RAMP_TOP - BLADE_AHEAD + 1.5, PILE_MID, BENCH_END - BLADE_AHEAD];
          this.lanes[1] = way;
          const p = [this.x, this.z, ...way];
          let len = 0; for (let k = 2; k < p.length; k += 2) len += Math.hypot(p[k] - p[k - 2], p[k + 1] - p[k - 1]);
          this.route = [{ p, rev: false, vmax: 1.3, ev: [], len }];
          this.ci = 0; this.si = 0; this.arrived = false; this.destZone = this.zoneId; this.destPort = '';
          this.carry = 0; this.phase = 'push'; t.state = 'executing';
        }
        return true;
      case 'push': {
        this.setState('pushing');
        const bx = this.x + fx * BLADE_AHEAD, bz = this.z + fz * BLADE_AHEAD;
        // (a bladeful, or as much as the bench can still take: none of it left over at the far end)
        const most = clamp(this.lanes[0][3] ?? 4, 0.5, 4), full = this.bladeLoad >= most - 0.05;
        // the blade down to the pile's shape where it is now: it cuts the slice standing above that until it is full,
        // then rides up over the rest, and lays its load where the pile is short of its shape (no lower than its edge
        // has got to, no higher: it is lowered and raised at a blade's pace)
        const target = full ? Math.max(pileEnvelope(bx, bz), w.groundY(bx, bz)) : pileEnvelope(bx, bz);
        this.blade = approach(this.blade, this.liftTo(w, target), dt * 0.8);
        if (this.carry < 2) {
          // (at its edge as it is, tilted with the machine; on the ground from just behind its edge to as far ahead as
          // the soil it pushes. It cuts only what stands above the pile's shape and lays soil no higher than it: up
          // the ramp and along the bench it carries its load to where the pile is still short, and lays it there)
          const base = this.bladeBase(w), edge = base.y + this.blade * 0.75;
          this.bladeLoad = w.terrain.blade(bx + fx * 0.25, bz + fz * 0.25, this.yaw, PUSH_HALF, 0.35, edge + base.grade * 0.25, this.bladeLoad, most,
            dt * 3, base.grade, pileEnvelope);
          w.terrain.relax(bx, bz, 4.5, REPOSE, 1, ea.stockRect);
          if (this.bladeLoad >= Math.min(1, most * 0.5)) this.carry = 1;
          if ((this.carry === 1 || bz > PILE_BASE.z0 + 1) && this.bladeLoad < 0.05 && ea.benchOver(w, bz) < 0.3) {
            // laid it all (or on the pile with nothing on the blade), and nothing standing above the pile's shape
            // further on to carry on with: stop (over a few decimetres, at a crawl) and back down
            this.carry = 2;
            this.route = [{ p: [this.x, this.z, this.x + fx * 0.4, this.z + fz * 0.4], rev: false, vmax: 0.4, ev: [], len: 0.4 }];
            this.ci = 0; this.si = 0; this.arrived = false;
          }
        }
        if (this.drive(w, dt)) {
          // at the far end of the bench with soil still on the blade: pushed on over the end, running down the north
          // slope of the pile (at a blade's pace; what the pile has no room left for, left in front of it)
          if (this.bladeLoad > 0.05) {
            const left = ea.spillOver(w, bx, bz, this.bladeLoad, dt * 4);
            if (left < this.bladeLoad - 1e-4) { this.bladeLoad = left; return true; }
            w.terrain.deposit(bx + fx * 0.8, bz + fz * 0.8, left, 1.6, REPOSE, ea.stockRect);
            this.bladeLoad = 0;
          }
          this.passN++;
          // another pass while there is soil to push and the last one got some of it up; a truck or the loader
          // waiting for the face meanwhile has it next (first come, first served, a pass at a time), the bulldozer
          // up out of their way on the bench, and pushing again later
          const waiting = w.locks.get(STOCK_FACE, 1).queue.some((id) => id !== this.id);
          const next = this.passN < PUSH_PASSES && !waiting ? ea.pushPlan(w) : null;
          if (!next || next.total > this.lanes[0][2] - 0.3) { this.endPush(w, t); return false; }
          const [sx, sz] = this.lanes[0], way = this.lanes[1] ?? [], p = [this.x, this.z];
          for (let k = way.length - 2; k >= 0; k -= 2) if (way[k + 1] < this.z - 0.5) p.push(way[k], way[k + 1]);
          p.push(sx, sz);
          let len = 0; for (let k = 2; k < p.length; k += 2) len += Math.hypot(p[k] - p[k - 2], p[k + 1] - p[k - 1]);
          this.route = [{ p, rev: true, vmax: 2.0, ev: [], len }];
          this.ci = 0; this.si = 0; this.arrived = false;
          this.phase = 'back';
        }
        return true;
      }
      case 'back':
        this.blade = approach(this.blade, this.carryLift(w), dt * 1.2);
        this.setState('travel');
        if (this.drive(w, dt)) this.phase = 'start';
        return true;
    }
    return false;
  }
  /** Done pushing: the face handed back, the task done, and off to wait on the bench at the north end of the pile. */
  private endPush(w: World, t: Task) {
    freeStockFace(w, this);
    this.bladeLoad = 0; this.carry = 0; this.lanes = [];
    w.tasks.complete(w, t);
    const r = DOZER_STANDBY[0];
    if (Math.hypot(r.x - this.x, r.z - this.z) > 2) this.offroad(w, r.x, r.z);
  }
  private work(w: World, t: Task, dt: number): boolean {
    if (t.type === 'spread') return this.pushWork(w, t, dt);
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
          const target = t.d.road ? 0 : (t.d.target ?? 0);
          const r: Rect | undefined = t.d.rect;
          if (!r || (bx >= r.x0 - 0.2 && bx <= r.x1 + 0.2 && bz >= r.z0 - 0.2 && bz <= r.z1 + 0.2)) this.bladeLoad = w.terrain.blade(bx, bz, this.yaw, 1.8, 0.6, target, this.bladeLoad, 4, dt * 0.5);
        }
        if (this.drive(w, dt)) {
          if (this.bladeLoad > 0.05) {
            const spoil = t.d.rect && !t.d.road && t.type === 'grade' ? (t.d.spoil?.rect ?? { x0: t.d.rect.x0 - 7, z0: t.d.rect.z0, x1: t.d.rect.x0 - 0.5, z1: t.d.rect.z1 }) : undefined;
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
  /** Off across the site to (x, z) at a crawl: round the vehicles standing about if it can (the loader waiting in
   *  its bay for this dozer to get out of its way), else the plain way. */
  offroad(w: World, x: number, z: number): boolean {
    const bodies: { ax: number; az: number; bx: number; bz: number; r: number }[] = [];
    for (const e of w.list) {
      if (!(e instanceof Vehicle) || e === this || e.removed || !e.active || e.offsite || Math.hypot(e.x - this.x, e.z - this.z) > 60) continue;
      const fx = Math.sin(e.yaw), fz = Math.cos(e.yaw), hl = Math.max(0, e.halfL - e.halfW), rear = Math.max(0, e.rearExtent() - e.halfW);
      bodies.push({ ax: e.x - fx * rear, az: e.z - fz * rear, bx: e.x + fx * hl, bz: e.z + fz * hl, r: e.halfW });
    }
    const path = (bodies.length ? w.nav.find(this.x, this.z, x, z, 2, 14000, w.nav.bodyMask(bodies, this.halfW)) : null) ?? w.nav.find(this.x, this.z, x, z, 2);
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
  /** Its manoeuvres are planned at its own turning radius (src/sim/posePlan.ts, an articulated roller): onto each lane
   *  lined up with it, shifting over to the next one on the way, never turning on the spot. */
  override poseR(): number { return this.turnR; }
  protected override poseSearch(): boolean { return true; }
  /** Onto the start of lane `l` lined up with it (its way to the far end): in the task's zone by Vehicle.plan, else
   *  as one manoeuvre from here; the plain way if neither will do. */
  private toLane(w: World, t: Task, lane: number[]) {
    const l = t.d.road ? lane : this.fitLane(w, lane);
    this.lanes[this.lane] = l;
    const yaw = Math.atan2(l[2] - l[0], l[3] - l[1]);
    if (t.d.zone && this.plan(w, { zone: t.d.zone, target: { x: l[0], z: l[1], yaw } })) return;
    const legs = this.poseLeg(w, { x: this.x, z: this.z, yaw: this.yaw }, { x: l[0], z: l[1], yaw });
    if (legs) { this.route = legs; this.ci = 0; this.si = 0; this.arrived = false; this.destZone = this.zoneId; this.destPort = ''; return; }
    this.offroad(w, l[0], l[1]);
  }
  onAssign(_w: World, t: Task) {
    this.phase = 'start'; this.lane = 0; this.pass = 0; t.state = 'assigned';
    const out: number[][] = [];
    if (t.d.road) for (const ti of t.d.tiles as number[]) { const x = tileCx(ti % 52), z = tileCz((ti / 52) | 0); out.push([x - 2.5, z - 1, x + 2.5, z - 1], [x - 2.5, z + 1, x + 2.5, z + 1]); }
    else { const r: Rect = t.d.rect; for (let z = r.z0 + 1.2; z <= r.z1 - 1.2; z += 1.9) out.push([r.x0 + 0.8, z, r.x1 - 0.8, z]); }
    this.lanes = out;
  }
  /** Lane `l` cut back at either end to where its body still stands on ground it can drive: the drum runs up to a
   *  berm or a pit wall, it does not climb it. Taken as it sets off for the lane, on the ground as it is then — the
   *  bulldozer may still be pushing the last of plot D's spoil onto the berm beside it (earthworks.ts spoilStrip):
   *  lanes cut back as it was given the task left it a lane whose end had it half up the berm's grown toe, and it
   *  went the plain way, turning sharper than it steers (2026-12-05). Left as it is if no part of it will do. */
  private fitLane(w: World, l: number[]): number[] {
    const fit = bodyFits(w, this)(w.nav.bodyMask([], this.halfW), false), yaw = Math.atan2(l[2] - l[0], l[3] - l[1]);
    const len = Math.hypot(l[2] - l[0], l[3] - l[1]), ux = (l[2] - l[0]) / len, uz = (l[3] - l[1]) / len;
    let a = 0, b = len;
    while (a < b - 3 && !fit({ x: l[0] + ux * a, z: l[1] + uz * a, yaw })) a += 0.25;
    while (b > a + 3 && !fit({ x: l[0] + ux * b, z: l[1] + uz * b, yaw })) b -= 0.25;
    if (!fit({ x: l[0] + ux * a, z: l[1] + uz * a, yaw }) || !fit({ x: l[0] + ux * b, z: l[1] + uz * b, yaw })) return l;
    return [l[0] + ux * a, l[1] + uz * a, l[0] + ux * b, l[1] + uz * b];
  }
  override available(w: World) { return this.active && this.taskId === 0 && w.isWorkTime(); }
  override update(w: World, dt: number) {
    this.stateT += dt;
    const t = this.taskId ? w.tasks.get(this.taskId) : undefined;
    if (t) this.work(w, t, dt);
    else {
      this.vib = 0;
      if (!this.arrived) this.drive(w, dt);
      else if (parkClear(w, this, 1, (x, z) => this.offroad(w, x, z))) this.stateT = 0;
      // parked where the loader wants to tip or scoop (it is waiting for this roller to move): out of its way
      else if (this.stateT > 20 && clearForLoader(w, this, 1, (x, z) => this.offroad(w, x, z))) this.stateT = 0;
      this.setState('idle'); this.wait = '';
    }
    this.j[2] = this.vib;
  }
  /** Parked with nothing to do where a vehicle wants to go (the bulldozer grading the plot it waits to compact): off
   *  out of its way (standAside). */
  override makeWay(w: World, by: Entity) {
    if (this.taskId || !this.arrived || this.leaving) return;
    const to = standAside(w, this, by, 1);
    if (to) { this.offroad(w, to.x, to.z); this.stateT = 0; w.stats.count('madeWay'); }
  }
  /** Held up on its way across the site (to its next lane, or out of someone's way): round what is in the way. */
  protected override blockedBy(w: World, _b: Entity): boolean {
    return (this.phase === 'toLane' || !this.taskId) && rerouteOffroad(w, this, 1, (x, z) => this.offroad(w, x, z));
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
        this.toLane(w, t, lane);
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
              this.toLane(w, t, this.lanes[this.lane]); this.phase = 'toLane';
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
  /** Off across the site to (x, z): round the vehicles about if it can (as the bulldozer does), else the plain way. */
  offroad(w: World, x: number, z: number) {
    const m = vehicleMask(w, this, false, 60);
    const path = (m ? w.nav.find(this.x, this.z, x, z, 1, 14000, m) : null) ?? w.nav.find(this.x, this.z, x, z, 1);
    const p = [this.x, this.z];
    if (path) for (const q of path) p.push(q.x, q.z); else p.push(x, z);
    let len = 0; for (let k = 2; k < p.length; k += 2) len += Math.hypot(p[k] - p[k - 2], p[k + 1] - p[k - 1]);
    this.route = [{ p, rev: false, vmax: 2, ev: [], len }]; this.ci = 0; this.si = 0; this.arrived = false; this.destZone = this.zoneId; this.destPort = '';
  }
}
void approachAngle;
