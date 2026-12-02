import * as THREE from 'three';
import { pipeObstructed } from '../../sim/skyline.ts';
import type { World } from '../../sim/world.ts';
import { mat } from '../kit.ts';

type Point = { x: number; z: number };
type RoutePoint = { x: number; y: number; z: number };
const walk = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];
const length = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.z - b.z);
const groundLift = 0.19;

function clearLine(a: Point, b: Point, blocked: (x: number, z: number) => boolean) {
  const n = Math.max(1, Math.ceil(length(a, b) / 0.24));
  for (let i = 1; i <= n; i++) {
    if (blocked(THREE.MathUtils.lerp(a.x, b.x, i / n), THREE.MathUtils.lerp(a.z, b.z, i / n))) return false;
  }
  return true;
}

/** The narrow hose can pass where navigation for trucks or pedestrians cannot. */
function route(from: Point, to: Point, blocked: (x: number, z: number) => boolean, budget: { remaining: number }): Point[] | null {
  if (clearLine(from, to, blocked)) return [from, to];
  type Node = Point & { cost: number; estimate: number; previous?: Node };
  const pending: Node[] = [{ ...from, cost: 0, estimate: length(from, to) }];
  const minX = Math.min(from.x, to.x) - 13, maxX = Math.max(from.x, to.x) + 13;
  const minZ = Math.min(from.z, to.z) - 13, maxZ = Math.max(from.z, to.z) + 13;
  const best = new Map<string, number>();
  while (pending.length && budget.remaining > 0) {
    budget.remaining--;
    let i = 0;
    for (let j = 1; j < pending.length; j++) if (pending[j].estimate < pending[i].estimate) i = j;
    const p = pending.splice(i, 1)[0];
    if (p.cost > (best.get(p.x + ':' + p.z) ?? 0)) continue;
    if (length(p, to) < 1.6 && clearLine(p, to, blocked)) {
      const points: Point[] = [to];
      for (let next: Node | undefined = p; next; next = next.previous) points.push(next);
      points.reverse();
      const simplified = [points[0]];
      for (let a = 0; a < points.length - 1;) {
        let b = points.length - 1;
        while (b > a + 1 && !clearLine(points[a], points[b], blocked)) b--;
        simplified.push(points[b]); a = b;
      }
      return simplified;
    }
    for (const [dx, dz] of walk) {
      const next = { x: p.x + dx, z: p.z + dz };
      if (next.x < minX || next.x > maxX || next.z < minZ || next.z > maxZ) continue;
      const key = next.x + ':' + next.z, cost = p.cost + Math.hypot(dx, dz);
      if (cost >= (best.get(key) ?? Infinity) || !clearLine(p, next, blocked)) continue;
      best.set(key, cost);
      pending.push({ ...next, cost, estimate: cost + length(next, to), previous: p });
    }
  }
  return null;
}

interface RiserPlan {
  stand: Point;
  floorY: number;
  prefix: RoutePoint[];
}

function buildFloorRun(w: World, stand: Point, floorY: number, target: RoutePoint, budget: { remaining: number }): RoutePoint[] | null {
  const floorBlocked = (x: number, z: number) => pipeObstructed(w, x, floorY, z);
  if (floorBlocked(target.x, target.z)) return null;
  if (clearLine(stand, target, (x, z) => length({ x, z }, target) > 0.15 && floorBlocked(x, z))) {
    return [{ x: target.x, y: floorY, z: target.z }, { x: target.x, y: target.y + 0.12, z: target.z }];
  }
  const tips = [...walk.map(([dx, dz]) => ({ x: target.x + dx * 0.55, z: target.z + dz * 0.55 })), target];
  const top = tips.find((p) => !floorBlocked(p.x, p.z) && clearLine(p, target, (x, z) =>
    length({ x, z }, target) > 0.15 && floorBlocked(x, z)));
  if (!top) return null;
  const run = route(stand, top, floorBlocked, budget);
  if (!run) return null;
  return [
    ...run.slice(1).map((p) => ({ ...p, y: floorY })),
    { x: target.x, y: floorY, z: target.z },
    { x: target.x, y: target.y + 0.12, z: target.z },
  ];
}

function planRiser(w: World, building: string, start: RoutePoint, target: RoutePoint): { riser: RiserPlan; tail: RoutePoint[] } | null {
  const b = w.bmap[building], budget = { remaining: 1600 };
  const terrain = (x: number, z: number) => w.groundY(x, z);
  const atGround = (p: Point) => ({ ...p, y: terrain(p.x, p.z) + groundLift });
  const groundBlocked = (x: number, z: number) => pipeObstructed(w, x, terrain(x, z) + groundLift, z);
  const shoulder = { x: start.x, z: start.z };
  const r = b?.rect;
  // Anchor the rigid vertical riser to the building side nearest the pump (independent of target X/Z so
  // the steel riser never teleports when the pour moves from one column or bay to the next).
  const cx = r ? (r.x0 + r.x1) / 2 : shoulder.x;
  const cz = r ? (r.z0 + r.z1) / 2 : shoulder.z;
  const sides = r ? [0, -2.5, 2.5].flatMap((offset) => {
    const x = THREE.MathUtils.clamp(cx + offset, r.x0, r.x1);
    const z = THREE.MathUtils.clamp(cz + offset, r.z0, r.z1);
    return [{ x: r.x0 - 1.75, z }, { x: r.x1 + 1.75, z }, { x, z: r.z0 - 1.75 }, { x, z: r.z1 + 1.75 }];
  }) : [shoulder];
  sides.sort((a, b) => length(a, start) - length(b, start));

  // If columns on this floor can have dowels reaching levelY + 0.9 m once poured, prefer a clearance
  // above them so the riser height and horizontal floor line stay continuous across the whole pour.
  let minFloorY = target.y + 0.32;
  if (b) {
    for (const e of b.elems) {
      if (e.t === 'col' && Math.abs(b.levelY(e.lv) - target.y) < 0.5) {
        minFloorY = Math.max(minFloorY, b.levelY(e.lv) + 1.15);
        break;
      }
    }
  }
  const baseClearances = [0.32, 0.56, 0.86, 1.15, 1.42];
  const clearances = [
    ...baseClearances.filter((c) => target.y + c >= minFloorY - 1e-6),
    ...baseClearances.filter((c) => target.y + c < minFloorY - 1e-6),
  ];

  for (const stand of sides) {
    const foot = atGround(stand);
    if (groundBlocked(stand.x, stand.z)) continue;
    let ground: Point[] | null | undefined;
    for (const clearance of clearances) {
      const floor = target.y + clearance;
      const floorBlocked = (x: number, z: number) => pipeObstructed(w, x, floor, z);
      let riserClear = !floorBlocked(stand.x, stand.z);
      for (let y = Math.min(foot.y, floor); riserClear && y <= Math.max(foot.y, floor); y += 0.24) {
        if (pipeObstructed(w, stand.x, y, stand.z)) riserClear = false;
      }
      if (!riserClear) continue;
      ground ??= route(shoulder, stand, groundBlocked, budget);
      if (!ground) break;
      const tail = buildFloorRun(w, stand, floor, target, budget);
      if (!tail) continue;
      const prefix: RoutePoint[] = [start, atGround(shoulder)];
      for (let i = 1; i < ground.length; i++) {
        const a = ground[i - 1], b = ground[i], steps = Math.max(1, Math.ceil(length(a, b) / 0.38));
        for (let j = 1; j <= steps; j++) prefix.push(atGround({
          x: THREE.MathUtils.lerp(a.x, b.x, j / steps), z: THREE.MathUtils.lerp(a.z, b.z, j / steps),
        }));
      }
      prefix.push({ x: stand.x, y: floor, z: stand.z });
      return { riser: { stand, floorY: floor, prefix }, tail };
    }
  }
  return null;
}

export function pourPipelineRoute(w: World, building: string, start: RoutePoint, target: RoutePoint): RoutePoint[] | null {
  const planned = planRiser(w, building, start, target);
  return planned ? [...planned.riser.prefix, ...planned.tail] : null;
}

export function pumpPipeline() {
  const root = new THREE.Group();
  root.name = 'installed_pour_pipeline';
  const pipeMat = mat({ color: 0x768580, rough: 0.60, metal: 0.25 });
  const flowMat = mat({ color: 0x98968e, rough: 0.76 });
  const pipe = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.088, 0.088, 1, 8, 1, true), pipeMat, 620);
  const couplings = new THREE.InstancedMesh(new THREE.SphereGeometry(0.106, 7, 5), pipeMat, 620);
  for (const m of [pipe, couplings]) {
    m.raycast = () => {}; m.castShadow = true; m.receiveShadow = true; m.frustumCulled = false;
  }
  const flow = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.065, 1, 8), flowMat);
  flow.raycast = () => {};
  root.add(pipe, couplings, flow);
  root.visible = false;
  const up = new THREE.Vector3(0, 1, 0);
  const a = new THREE.Vector3(), b = new THREE.Vector3(), axis = new THREE.Vector3(), centre = new THREE.Vector3(), scale = new THREE.Vector3();
  const q = new THREE.Quaternion(), matrix = new THREE.Matrix4(), nextAxis = new THREE.Vector3();
  let key = '', tipKey = '', previousProgress = -1, riser: RiserPlan | null = null, points: RoutePoint[] | null = null;
  let total = 0;
  return {
    root,
    update(w: World, building: string, start: RoutePoint, target: RoutePoint | null, progress: number, rate: number, time: number) {
      if (!target) { root.visible = false; key = ''; tipKey = ''; riser = null; points = null; return; }
      // Fix the rigid steel pipeline (truck → ground → vertical riser) for the whole pour on this floor;
      // only the upper delivery hose swings smoothly to follow the live nozzle position.
      const next = [building, start.x.toFixed(1), start.z.toFixed(1), target.y.toFixed(1)].join(':');
      const nextTip = `${target.x.toFixed(2)}:${target.y.toFixed(2)}:${target.z.toFixed(2)}`;
      if (key !== next) {
        const planned = planRiser(w, building, start, target);
        riser = planned?.riser ?? null;
        points = planned ? [...planned.riser.prefix, ...planned.tail] : null;
        key = next; tipKey = nextTip; previousProgress = -1;
        total = 0;
        if (points) {
          for (let i = 1; i < points.length; i++) {
            const p0 = points[i - 1], p1 = points[i];
            total += Math.hypot(p1.x - p0.x, p1.y - p0.y, p1.z - p0.z);
          }
        }
      } else if (riser && tipKey !== nextTip) {
        const tail = buildFloorRun(w, riser.stand, riser.floorY, target, { remaining: 600 })
          ?? [{ x: target.x, y: riser.floorY, z: target.z }, { x: target.x, y: target.y + 0.12, z: target.z }];
        points = [...riser.prefix, ...tail];
        total = 0;
        for (let i = 1; i < points.length; i++) {
          const p0 = points[i - 1], p1 = points[i];
          total += Math.hypot(p1.x - p0.x, p1.y - p0.y, p1.z - p0.z);
        }
        tipKey = nextTip; previousProgress = -1;
      }
      root.visible = !!points && progress > 0;
      if (!points) return;
      if (progress !== previousProgress) {
        let installed = total * progress, count = 0, jointCount = 0;
        for (let i = 1; i < points.length && installed > 0 && count < pipe.instanceMatrix.count; i++) {
          const p = points[i - 1], e = points[i];
          a.set(p.x, p.y, p.z); b.set(e.x, e.y, e.z);
          const full = axis.subVectors(b, a).length();
          if (full < 1e-4) continue;
          const laid = Math.min(full, installed);
          b.lerp(a, 1 - laid / full);
          q.setFromUnitVectors(up, axis.normalize());
          matrix.compose(centre.copy(a).lerp(b, 0.5), q, scale.set(1, laid + 0.008, 1));
          pipe.setMatrixAt(count, matrix);
          const following = points[i + 1];
          const bends = following && nextAxis.set(following.x - e.x, following.y - e.y, following.z - e.z)
            .normalize().dot(axis) < 0.963;
          if (i % 5 === 0 || bends || laid < full || !following) {
            couplings.setMatrixAt(jointCount++, matrix.makeTranslation(b.x, b.y, b.z));
          }
          installed -= full; count++;
        }
        pipe.count = count; couplings.count = jointCount;
        pipe.instanceMatrix.needsUpdate = couplings.instanceMatrix.needsUpdate = true;
        previousProgress = progress;
      }
      flow.visible = progress > 0.99 && rate > 0.01;
      if (flow.visible) {
        flow.position.set(target.x, target.y + 0.071, target.z);
        flow.scale.setScalar((0.93 + Math.sin(time * 23) * 0.06) * Math.sqrt(rate));
        flow.scale.y = 0.142;
      }
    },
  };
}
