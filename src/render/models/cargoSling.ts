import { Group, Vector3 } from 'three';
import { SCAF_UNIT_GEOM, SLING_FITTINGS, UNIT_GEOM, craneLoadDrop } from '../../sim/cargo.ts';
import type { CraneLoadMat } from '../../sim/agents/cranes.ts';
import { ScreenRope } from '../kit.ts';

/** Two basket slings, each passing over the shoulder and under the lowest pallet or bundle. */
export function cargoSlingPoints(material: CraneLoadMat, count: number) {
  const g = material === 'scaffold' ? SCAF_UNIT_GEOM : UNIT_GEOM[material], f = SLING_FITTINGS[material];
  return [-1, 1].flatMap((side) => {
    const x = side * f.along * g.len;
    const top = (count - 1) * g.h + f.shoulder + 0.028;
    return [-1, 1].flatMap((side) => [
      new Vector3(x, top, side * f.across), new Vector3(x, top, side * f.cradle),
      new Vector3(x, -0.027, side * f.cradle),
    ]);
  });
}

export function cargoSlings(load: Group, hookY: number, minimumDrop: number) {
  const group = new Group();
  group.name = 'cargo_slings';
  const ropes = Array.from({ length: 14 }, () => new ScreenRope(0xe0bd48, 0.044));
  group.add(...ropes.map((r) => r.mesh));
  const ring = new Vector3(), localRing = new Vector3(0, hookY, 0), tmp = new Vector3();
  let points: Vector3[] = [];
  let world: Vector3[] = [];
  let hasLoad = false;
  let progress = 1;
  // Each sling (base index 0 and 6) has 7 ropes:
  //   0: legA (p0 -> ring), 1..5: exterior basket cradle (p0 -> p1 -> p2 -> p5 -> p4 -> p3), 6: legB (p3 -> ring).
  const cradlePairs = [[0, 1], [1, 2], [2, 5], [5, 4], [4, 3]] as const;
  // Stagger the two slings so the rigger threads & hooks sling 1, then sling 2 (reverse on release).
  const windows = [[0, 0.60], [0.35, 0.95]] as const;
  const smooth = (t: number) => t * t * (3 - 2 * t);
  return {
    group,
    setLoad(material: CraneLoadMat | undefined, count: number) {
      hasLoad = !!material && count > 0;
      group.visible = hasLoad && progress > 0.01;
      if (!material || count <= 0) { points = []; world = []; return; }
      points = cargoSlingPoints(material, count);
      world = points.map((p) => p.clone());
      // Exact same drop height used by simulation (src/sim/cargo.ts) so cargo touches down at 0.00 m error.
      load.position.y = -craneLoadDrop(material, count, hookY, minimumDrop);
    },
    /** Continuous attach / detach progress (0 = off cargo, 1 = both slings wrapped & hooked taut). */
    setProgress(t: number) {
      progress = Math.max(0, Math.min(1, t));
      group.visible = hasLoad && progress > 0.01;
    },
    update() {
      if (!group.visible || !points.length) return;
      load.parent!.localToWorld(ring.copy(localRing));
      load.updateWorldMatrix(true, false);
      // Transform the full-scale exterior sling vertices once — never scale them inward through the cargo.
      for (let i = 0; i < points.length; i++) world[i].copy(points[i]).applyMatrix4(load.matrixWorld);

      for (let s = 0; s < 2; s++) {
        const basePt = s * 6;
        const baseRope = s * 7;
        const [t0, t1] = windows[s];
        const u = Math.max(0, Math.min(1, (progress - t0) / (t1 - t0)));

        // Stage 1 (u in [0, 0.55]): feed the webbing strap at true 1:1 size along the exterior cradle path
        // (down near side -> under bottom -> up far side -> across top shoulder).
        const wrapFrac = Math.min(1, u / 0.55);
        let totalLen = 0;
        const segLens: number[] = [];
        for (let k = 0; k < cradlePairs.length; k++) {
          const [a, b] = cradlePairs[k];
          const len = world[basePt + a].distanceTo(world[basePt + b]);
          segLens.push(len);
          totalLen += len;
        }
        let rem = totalLen * wrapFrac;
        for (let k = 0; k < cradlePairs.length; k++) {
          const rope = ropes[baseRope + 1 + k];
          const len = segLens[k];
          if (rem <= 1e-4 || len <= 1e-4) {
            rope.mesh.visible = false;
            continue;
          }
          const [a, b] = cradlePairs[k];
          const from = world[basePt + a], to = world[basePt + b];
          rope.mesh.visible = true;
          if (rem >= len) {
            rope.set(from, to);
            rem -= len;
          } else {
            tmp.copy(from).lerp(to, rem / len);
            rope.set(from, tmp);
            rem = 0;
          }
        }

        // Stage 2 (u in [0.55, 1]): lift both sling eyes from the top shoulders up onto the crane hook eye.
        const hookFrac = u <= 0.55 ? 0 : smooth((u - 0.55) / 0.45);
        const legA = ropes[baseRope];
        const legB = ropes[baseRope + 6];
        if (hookFrac <= 1e-3) {
          legA.mesh.visible = false;
          legB.mesh.visible = false;
        } else {
          const p0 = world[basePt], p3 = world[basePt + 3];
          legA.mesh.visible = true;
          tmp.copy(p0).lerp(ring, hookFrac);
          legA.set(p0, tmp);
          legB.mesh.visible = true;
          tmp.copy(p3).lerp(ring, hookFrac);
          legB.set(p3, tmp);
        }
      }
    },
  };
}
