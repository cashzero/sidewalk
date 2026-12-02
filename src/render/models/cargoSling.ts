import { Group, Vector3 } from 'three';
import { UNIT_GEOM } from '../../sim/cargo.ts';
import type { Material } from '../../sim/config.ts';
import type { CraneLoadMat } from '../../sim/agents/cranes.ts';
import { ScreenRope } from '../kit.ts';

const SCAF_GEOM = { len: 1.9, wid: 0.92, h: 0.36 };
const fittings: Record<CraneLoadMat, { along: number; shoulder: number; across: number; cradle: number }> = {
  rebar: { along: 0.30, shoulder: 0.300, across: 0.351, cradle: 0.458 },
  formwork: { along: 0.33, shoulder: 0.423, across: 0.625, cradle: 0.641 },
  facade: { along: 0.30, shoulder: 0.373, across: 0.618, cradle: 0.618 },
  mep: { along: 0.32, shoulder: 0.922, across: 0.522, cradle: 0.568 },
  blocks: { along: 0.30, shoulder: 0.822, across: 0.522, cradle: 0.568 },
  scaffold: { along: 0.31, shoulder: 0.34, across: 0.44, cradle: 0.47 },
};

/** Two basket slings, each passing over the shoulder and under the lowest pallet or bundle. */
export function cargoSlingPoints(material: CraneLoadMat, count: number) {
  const g = material === 'scaffold' ? SCAF_GEOM : UNIT_GEOM[material], f = fittings[material];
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
  const ring = new Vector3(), localRing = new Vector3(0, hookY, 0);
  let points: Vector3[] = [];
  let world: Vector3[] = [];
  const ends = [0, 6].flatMap((i) => [
    [-1, i], [i, i + 1], [i + 1, i + 2], [i + 2, i + 5], [i + 5, i + 4], [i + 4, i + 3], [i + 3, -1],
  ]);
  return {
    group,
    setLoad(material: CraneLoadMat | undefined, count: number) {
      group.visible = !!material && count > 0;
      if (!material || count <= 0) return;
      points = cargoSlingPoints(material, count);
      world = points.map((p) => p.clone());
      // Keep the upper branches above even a full eight-layer load.
      load.position.y = -Math.max(minimumDrop, points[0].y - hookY + 0.80);
    },
    update() {
      if (!group.visible || !points.length) return;
      load.parent!.localToWorld(ring.copy(localRing));
      load.updateWorldMatrix(true, false);
      points.forEach((p, i) => world[i].copy(p).applyMatrix4(load.matrixWorld));
      ropes.forEach((r, i) => {
        const [a, b] = ends[i];
        const from = a < 0 ? ring : world[a], to = b < 0 ? ring : world[b];
        r.mesh.visible = from.distanceToSquared(to) > 1e-6;
        if (r.mesh.visible) r.set(from, to);
      });
    },
  };
}
