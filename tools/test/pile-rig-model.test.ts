import { strict as assert } from 'node:assert';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { Box3, InstancedMesh, Matrix4, Mesh, Vector3, type Object3D } from 'three';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { bindPileRigAsset, type PileRigPose } from '../../src/render/models/pileRigAsset.ts';
import { pileRigModel } from '../../src/render/models/pileRig.ts';
import { BuildingView } from '../../src/render/buildingView.ts';
import { PileRig } from '../../src/sim/agents/pileRig.ts';
import { SIM_DT } from '../../src/sim/config.ts';
import { F } from '../../src/sim/building.ts';
import { PILE_RIG, soldierPileTop } from '../../src/sim/pileRigGeometry.ts';
import { greenfield } from './kit.ts';

const rest: PileRigPose = { distance: 0, swing: 0, mast: 0, feed: .2, spin: 0, progress: 0, hammer: false, night: 0 };
const pos = (node: Object3D) => node.getWorldPosition(new Vector3());
const near = (a: Vector3, b: Vector3) => assert.ok(a.distanceTo(b) < .002, `${a.toArray()} differs from ${b.toArray()}`);

test('both pile rig GLBs meet their budgets and share drilling, hammer and stowed positions', async () => {
  const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
  const rigs = await Promise.all(['pile-rig', 'pile-rig-lod1'].map(async (file) => {
    const bytes = await readFile(new URL(`../../public/models/${file}.glb`, import.meta.url));
    const { scene } = await loader.parseAsync(Uint8Array.from(bytes).buffer, '');
    return bindPileRigAsset(scene);
  }));

  const matrix = new Matrix4();
  const folded: Vector3[] = [];
  const rig = new PileRig();
  for (const [lod, asset] of rigs.entries()) {
    const find = (name: string) => {
      const node = asset.root.getObjectByName(name);
      assert.ok(node, name);
      return node;
    };
    let faces = 0;
    asset.root.traverse((o) => {
      if (o instanceof Mesh) {
        faces += (o.geometry.index?.count ?? o.geometry.attributes.position.count) / 3 *
          (o instanceof InstancedMesh ? o.count : 1);
      }
    });
    console.log(`Pile rig LOD${lod}: ${faces} triangles with instances`);
    assert.ok(faces <= [15_000, 4_000][lod]);
    assert.equal(asset.pads.count, 86);
    asset.pose(rest);
    const first = (i: number) => {
      asset.pads.getMatrixAt(i, matrix);
      return new Vector3().setFromMatrixPosition(matrix);
    };
    const indices = [7, 7 + asset.pads.count / 2];
    const stop = indices.map(first);
    asset.pads.geometry.computeBoundingBox();
    assert.ok(Math.abs(stop[0].y + asset.pads.geometry.boundingBox!.min.y) < .002);
    for (const d of [.19, -.19]) {
      asset.pose({ ...rest, distance: d });
      indices.forEach((index, side) => near(first(index), stop[side].clone().add(new Vector3(0, 0, -d))));
    }

    asset.pose(rest);
    const mast = find('mast');
    const cab = new Box3().setFromObject(find('Cab_glazing'), true);
    const foldedBounds = new Box3().setFromObject(mast, true);
    assert.ok(foldedBounds.min.z > -rig.rearExtent() + .07, `rear extent ${foldedBounds.min.z}`);
    assert.ok(foldedBounds.max.y < 3.6);
    folded.push(pos(asset.sheave));
    for (let i = 0; i <= 20; i++) {
      asset.pose({ ...rest, mast: i / 20 });
      const leader = new Box3().setFromObject(mast, true);
      assert.ok(leader.max.x < cab.min.x - .03, 'leader and tooling clear the cab along the full folding path');
      for (const side of ['left', 'right']) {
        near(pos(find(`ram_pin_${side}`)), pos(find(`ram_rod_${side}`)));
        assert.ok(find(`ram_rod_${side}`).scale.y > .1);
      }
    }

    // The parking offset in navigation and the carrier pitch must not move the cutter off the pile.
    asset.root.position.set(16.17, .51, -3);
    asset.root.rotation.set(-.11, .22, .06);
    const aim = { x: 16, z: -.4, ground: .37, weight: 1 };
    const drilling = { ...rest, mast: 1, swing: -.22, progress: .28, feed: .15, aim };
    asset.pose(drilling);
    near(pos(asset.auger), new Vector3(aim.x, aim.ground - .43, aim.z));
    near(pos(asset.sheave), new Vector3(aim.x, pos(asset.sheave).y, aim.z));
    asset.pose({ ...drilling, progress: .60 });
    assert.ok(Math.abs(pos(asset.auger).x - aim.x) > .8);
    assert.ok(pos(asset.auger).y > aim.ground + 2);
    asset.pose({ ...drilling, hammer: true, progress: .48 });
    assert.ok(asset.hammer.visible && !asset.auger.visible);
    near(pos(asset.hammer), new Vector3(aim.x, soldierPileTop(.48) + .02, aim.z));
  }
  near(folded[0], folded[1]);
});

test('a real rig step aligns with a cast pile and exposes casing, cage, tremie and extraction in order', () => {
  const w = greenfield();
  const target = w.bmap.A.elems.find((e) => e.t === 'pile')!;
  const rig = new PileRig();
  w.add(rig);
  rig.x = target.x + .17;
  rig.z = target.z - PILE_RIG.reach;
  rig.yaw = .48;
  rig.arrived = true;
  rig.taskId = w.tasks.add(w, { type: 'pile', b: 'A', x: target.x, z: target.z,
    label: 'pile rig fixture', kinds: ['pileRig'], zone: '', prio: 1, d: {} }).id;
  rig.phase = 'setup';
  rig.pileX = target.x;
  rig.pileZ = target.z;
  rig.curIdx = target.id;
  const model = pileRigModel(() => false, w);
  model.root.position.set(rig.x, w.groundY(rig.x, rig.z), rig.z);
  model.root.rotation.y = rig.yaw;
  const props = model.extra![0];
  const casing = props.getObjectByName('open_casing')!;
  const cage = props.getObjectByName('suspended_rebar_cage')!;
  const tremie = props.getObjectByName('tremie_hopper')!;
  const grout = props.getObjectByName('wet_concrete')!;
  const bit = model.root.getObjectByName('auger')!;
  const stages = new Set<string>();
  let minTip = Infinity;
  let lastCasingY = Infinity;
  let lastCageY = Infinity;
  let lastTremieY = -Infinity;
  let firstCast = false;

  for (let i = 0; i < 1_100; i++) {
    rig.snapshot();
    w.t += SIM_DT;
    rig.update(w, SIM_DT);
    model.update(rig, 1, w.t, 0);
    const p = rig.j[8];
    if (props.visible) {
      stages.add(rig.state);
      if (rig.state === 'casing') {
        assert.ok(casing.visible && casing.position.y <= lastCasingY);
        lastCasingY = casing.position.y;
      } else if (rig.state === 'drilling' && p < .45) {
        const tip = pos(bit);
        assert.ok(Math.hypot(tip.x - target.x, tip.z - target.z) < .005);
        minTip = Math.min(tip.y, minTip);
      } else if (rig.state === 'cage') {
        assert.ok(cage.visible && cage.position.y <= lastCageY);
        assert.ok(Math.abs(pos(bit).x - target.x) > .8);
        lastCageY = cage.position.y;
      } else if (rig.state === 'tremie') {
        assert.ok(tremie.visible && tremie.position.y >= lastTremieY);
        assert.equal(grout.visible, p >= .82);
        lastTremieY = tremie.position.y;
      } else if (rig.state === 'extract' && p < .99) {
        assert.ok(casing.visible && casing.position.y > lastCasingY);
        assert.ok(grout.visible && grout.position.y >= w.groundY(target.x, target.z) + PILE_RIG.castTop - .002);
      }
    }
    if (target.st & F.CONC) { firstCast = true; break; }
  }
  assert.ok(firstCast);
  assert.deepEqual([...stages], ['casing', 'drilling', 'cage', 'tremie', 'extract']);
  assert.ok(minTip < w.groundY(target.x, target.z) - .4);
  assert.equal(target.fill, 1);

  const x = rig.x, z = rig.z;
  for (let i = 0; i < 130 && !rig.packUp(w, SIM_DT); i++) {
    assert.equal(rig.x, x);
    assert.equal(rig.z, z);
  }
  assert.equal(rig.mast, 0);
  assert.equal(rig.rearExtent(), PILE_RIG.rear);
});

test('the hammer follows a soldier pile to grade and lifts before the rig moves on', () => {
  const w = greenfield();
  const target = w.earth.pits.C.piles[0];
  const rig = new PileRig();
  w.add(rig);
  rig.x = target.x;
  rig.z = target.z - PILE_RIG.reach;
  rig.mast = 1;
  rig.phase = 'setup';
  rig.pileX = target.x;
  rig.pileZ = target.z;
  rig.curIdx = 0;
  rig.taskId = w.tasks.add(w, { type: 'drivePile', b: 'C', x: target.x, z: target.z,
    label: 'soldier pile fixture', kinds: ['pileRig'], zone: '', prio: 1, d: {} }).id;
  const model = pileRigModel(() => false, w);
  model.root.position.set(rig.x, w.groundY(rig.x, rig.z), rig.z);
  const hammer = model.root.getObjectByName('hammer')!;
  let hits = 0;
  let release = PILE_RIG.hammerEnd;
  for (let i = 0; i < 300; i++) {
    rig.snapshot();
    w.t += SIM_DT;
    rig.update(w, SIM_DT);
    model.update(rig, 1, w.t, 0);
    if (rig.state === 'driving') {
      const tip = pos(hammer);
      const above = tip.y - soldierPileTop(target.driven);
      assert.ok(above >= -0.002 && above <= .042, `hammer gap: ${above}`);
      hits++;
    }
    if (rig.state === 'liftingHammer') {
      assert.equal(rig.x, target.x);
      assert.equal(rig.z, target.z - PILE_RIG.reach);
      assert.equal(target.driven, 1);
      release = Math.max(release, pos(hammer).y);
    }
    if (rig.phase === 'pick') break;
  }
  assert.ok(hits > 100);
  assert.ok(release > 1.75, `lifted to ${release}, carrier at ${model.root.position.y}`);
  assert.equal(rig.phase, 'pick');
});

test('cast piles in building A remain visible slightly above grade before excavation, shrink on chip, and hide under cast raft', () => {
  const prevDoc = globalThis.document;
  const stubCtx = {
    createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }),
    putImageData() {},
    fillRect() {},
    strokeRect() {},
    clearRect() {},
    beginPath() {},
    moveTo() {},
    lineTo() {},
    arc() {},
    fill() {},
    stroke() {},
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
  };
  (globalThis as unknown as { document: unknown }).document = {
    createElement: () => ({ width: 0, height: 0, getContext: () => stubCtx }),
  };
  try {
    const w = greenfield();
    const A = w.bmap.A;
    const view = new BuildingView(A);
    const pile = A.elems.find((e) => e.t === 'pile')!;
    const gy = w.groundY(pile.x, pile.z);

    // Before casting: no pileHead drawn
    view.update(w, 99, 0);
    assert.equal(view.m.pileHead.count, 0);

    // Immediately after casting (still unexcavated): visible and slightly above grade
    pile.st |= F.CONC;
    pile.fill = 1;
    pile.pourT = w.gm;
    A.version++;
    view.update(w, 99, 0);
    assert.equal(view.m.pileHead.count, 1);
    const m = new Matrix4();
    const p = new Vector3();
    view.m.pileHead.getMatrixAt(0, m);
    p.setFromMatrixPosition(m);
    const sy = new Vector3().setFromMatrixColumn(m, 1).length();
    const yTop = p.y + sy;
    assert.ok(Math.abs(yTop - (A.levelY(A.base) + PILE_RIG.castTop)) < 1e-4, `pile top ${yTop} matches castTop`);
    assert.ok(yTop > gy + 0.15 && yTop < gy + 0.4, `pile top ${yTop} protrudes slightly above ground ${gy}`);

    // After pile-head chipping: top lowers to cutY + 0.04
    pile.st |= F.DONE;
    A.version++;
    view.update(w, 99, 0);
    assert.equal(view.m.pileHead.count, 1);
    view.m.pileHead.getMatrixAt(0, m);
    p.setFromMatrixPosition(m);
    const chippedTop = p.y + new Vector3().setFromMatrixColumn(m, 1).length();
    assert.ok(Math.abs(chippedTop - (A.levelY(A.base) - 0.48)) < 1e-4, `chipped top ${chippedTop}`);

    // Once touching raft bay is cast: pileHead is enclosed and hidden
    for (const r of A.elems) if (r.t === 'raft') r.st |= F.CONC;
    A.version++;
    view.update(w, 99, 0);
    assert.equal(view.m.pileHead.count, 0);
  } finally {
    if (prevDoc === undefined) delete (globalThis as { document?: unknown }).document;
    else (globalThis as unknown as { document: unknown }).document = prevDoc;
  }
});
