import * as THREE from 'three';
import { SIM_DT } from '../../sim/config.ts';
import { PILE_RIG } from '../../sim/pileRigGeometry.ts';
import type { PileRig } from '../../sim/agents/pileRig.ts';
import type { World } from '../../sim/world.ts';
import { box, cyl, mat } from '../kit.ts';
import { bindPileRigAsset, pileRigAsset, PILE_TRACK } from './pileRigAsset.ts';
import { pileRigWorks } from './pileRigWorks.ts';
import { vehicleLodInstance, type VehicleDetail } from './vehicleAsset.ts';
import { lj, lja, type Model } from './vehicles.ts';

function fallbackRig() {
  const steel = mat({ color: 0x8c9297, rough: .58, metal: .25 });
  const dark = mat({ color: 0x333638, rough: .72, metal: .21 });
  const ochre = mat({ color: 0xbb8a3e, rough: .61 });
  const red = mat({ color: 0xa85535, rough: .54 });
  const glass = mat({ color: 0x91a7b5, rough: .17, transparent: true, opacity: .31 });
  glass.depthWrite = false;
  const lamp = mat({ color: 0xedab46, emissive: 0xedab46, ei: .55, rough: .33 });
  const group = (parent: THREE.Object3D, name: string, x = 0, y = 0, z = 0) => {
    const g = new THREE.Group();
    g.name = name;
    g.position.set(x, y, z);
    parent.add(g);
    return g;
  };
  const scene = new THREE.Group(), root = group(scene, 'carrier');
  const shoe = group(root, 'track_prototype');
  shoe.add(box(.68, .086, .212, dark, { name: 'track_shoe' }));
  root.add(box(2.14, .37, 3.12, dark, { y: .7 }), cyl(.87, .87, .25, dark, { y: 1.0 }));
  const { axle, track, centreY } = PILE_TRACK;
  for (const [side, s] of [['left', -1], ['right', 1]] as const) {
    root.add(box(.41, .50, 3.53, dark, { x: s * track, y: .48 }));
    for (const [part, z] of [['sprocket', -axle], ['idler', axle]] as const) {
      group(root, `${part}_${side}`, s * track, centreY, z)
        .add(cyl(.408, .408, .46, dark, { rz: Math.PI / 2 }));
    }
  }
  const house = group(root, 'house');
  house.add(
    box(2.89, .27, 4.63, dark, { y: 1.27, z: -.54 }),
    box(2.78, .93, 1.26, ochre, { y: 1.70, z: -2.43, r: .16 }),
    box(1.21, .88, 1.92, ochre, { x: -.81, y: 1.83, z: -.82, r: .08 }),
    box(1.17, .69, 1.15, ochre, { y: 1.56, z: 1.6, r: .08 }),
    box(.90, .46, 1.53, ochre, { x: 1, y: 1.65, z: .59 }),
    box(.98, .13, 1.42, ochre, { x: 1, y: 2.94, z: .45 }),
    box(.13, .095, .11, lamp, { x: 1.29, y: 3.085, z: .1, name: 'beacon' }),
  );
  for (const x of [.55, 1.45]) {
    for (const z of [-.13, 1.23]) house.add(box(.075, 1.02, .073, dark, { x, y: 2.39, z }));
    house.add(box(.016, .96, 1.34, glass, { x, y: 2.39, z: .55 }));
  }
  house.add(box(.80, .95, .02, glass, { x: 1, y: 2.39, z: 1.227 }));
  const mast = group(house, 'mast', 0, PILE_RIG.pivotY, PILE_RIG.pivotZ);
  const inner = group(mast, 'mast_extension'), toolZ = PILE_RIG.reach - PILE_RIG.pivotZ;
  for (const x of [-.273, .273]) mast.add(box(.17, 5.08, .36, red, { x, y: 2.06 }));
  for (const x of [-.131, .131]) inner.add(box(.10, 4.29, .19, red, { x, y: 2.9 }));
  inner.add(box(.405, .29, .829, red, { y: 4.92, z: .243 }));
  group(inner, 'hoist_sheave', 0, 5.03, toolZ);
  group(mast, 'rotary').add(box(.758, .47, .49, ochre, { z: .45 }));
  group(mast, 'cross_slide').add(box(1, .19, .122, steel, { x: -.5, z: .186 }));
  group(mast, 'kelly').add(box(.152, 1, .152, steel, { y: .5 }));
  const bit = group(mast, 'auger');
  bit.add(cyl(.094, .106, 1.33, dark, { y: .665, seg: 7 }));
  for (let i = 0; i < 6; i++) bit.add(box(.63, .062, .16, steel, { y: .07 + i * .194, ry: i * 1.05 }));
  group(mast, 'hammer').add(box(.45, 1.15, .44, ochre, { y: .575 }));
  for (const [side, s] of [['left', -1], ['right', 1]] as const) {
    group(mast, `ram_pin_${side}`, s * .408, 2.27, -.078);
    group(house, `ram_base_${side}`, s * .425, 1.535, .80)
      .add(cyl(.095, .095, 1.18, ochre, { y: .59, seg: 8 }));
    group(house, `ram_rod_${side}`).add(cyl(.044, .044, 1, steel, { y: -.5, seg: 8 }));
  }
  return bindPileRigAsset(scene);
}

export function pileRigModel(detail: () => VehicleDetail, w: World): Model {
  const root = new THREE.Group();
  const works = pileRigWorks();
  const load = vehicleLodInstance(pileRigAsset, (asset) => {
    asset.root.traverse((o) => { o.userData.pickRoot = root; });
  });
  const fallback = fallbackRig();
  let mounted = fallback;
  root.add(mounted.root);
  return {
    root, extra: [works.root],
    update(e, a, _time, night) {
      const desired = detail();
      const asset = load(desired) ?? (desired === false ? fallback : mounted);
      if (asset !== mounted) {
        mounted.root.removeFromParent();
        mounted = asset;
        root.add(mounted.root);
      }
      const rig = e as PileRig;
      const task = w.tasks.get(rig.taskId);
      const hammer = task?.type === 'drivePile' || rig.mode === 2;
      const duration = hammer ? PILE_RIG.soldierDuration : PILE_RIG.castDuration;
      const progress = e.j[8] !== undefined ? lj(e, 8, a) : rig.mode ? Math.min(1, rig.workT / duration) : 0;
      const operating = rig.phase === 'setup' || rig.phase === 'drill' || (rig.phase === 'pick' && progress > .99);
      const stateTime = rig.stateT - (1 - a) * SIM_DT;
      const { smoothstep } = THREE.MathUtils;
      const aligning = rig.phase === 'setup' ? smoothstep(stateTime, 0, PILE_RIG.alignDuration) : 1;
      const leavingBore = hammer
        ? (rig.state === 'liftingHammer' ? smoothstep(stateTime, 0, PILE_RIG.hammerLiftDuration) : 0)
        : smoothstep(progress, .99, 1);
      const aim = operating || rig.phase === 'raiseHammer' ? {
        x: rig.pileX, z: rig.pileZ, ground: w.groundY(rig.pileX, rig.pileZ),
        weight: aligning * (1 - leavingBore),
      } : undefined;
      mounted.pose({
        distance: lj(e, 0, a) * rig.wheelR, swing: lja(e, 2, a), mast: lj(e, 3, a),
        feed: lj(e, 4, a), spin: lj(e, 5, a), progress, hammer, night, aim,
      });
      works.pose(progress, rig.mode === 1 ? aim : undefined, mounted.sheave, desired === 1 || desired === false);
    },
  };
}
