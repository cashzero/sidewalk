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
  const ends = [0, 6].flatMap((i) => [
    [-1, i], [i, i + 1], [i + 1, i + 2], [i + 2, i + 5], [i + 5, i + 4], [i + 4, i + 3], [i + 3, -1],
  ]);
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
    /** Continuous attach / detach progress (0 = retracted at hook eye, 1 = wrapped taut under cargo). */
    setProgress(t: number) {
      progress = Math.max(0, Math.min(1, t));
      group.visible = hasLoad && progress > 0.01;
    },
    update() {
      if (!group.visible || !points.length) return;
      load.parent!.localToWorld(ring.copy(localRing));
      load.updateWorldMatrix(true, false);
      const s = progress * progress * (3 - 2 * progress);
      const stowY = hookY - load.position.y - 0.55;
      points.forEach((p, i) => {
        if (s >= 0.999) {
          world[i].copy(p).applyMatrix4(load.matrixWorld);
        } else {
          tmp.set(p.x * (0.14 + 0.86 * s), stowY + (p.y - stowY) * s, p.z * (0.14 + 0.86 * s));
          world[i].copy(tmp).applyMatrix4(load.matrixWorld);
        }
      });
      ropes.forEach((r, i) => {
        const [a, b] = ends[i];
        const from = a < 0 ? ring : world[a], to = b < 0 ? ring : world[b];
        r.mesh.visible = from.distanceToSquared(to) > 1e-6;
        if (r.mesh.visible) r.set(from, to);
      });
    },
  };
}
