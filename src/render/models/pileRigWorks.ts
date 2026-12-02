import * as THREE from 'three';
import { PILE_RIG } from '../../sim/pileRigGeometry.ts';
import { mat, merge, ScreenRope } from '../kit.ts';

const { lerp, smoothstep } = THREE.MathUtils;
const CAGE_LENGTH = 5.8;
const CASING_LENGTH = 1.38;

function lathe(points: [number, number][], sides: number) {
  return new THREE.LatheGeometry(points.map(([r, y]) => new THREE.Vector2(r, y)), sides);
}

function buildParts(simplified: boolean) {
  const cage: THREE.BufferGeometry[] = [];
  const bars = simplified ? 6 : 8;
  const sides = simplified ? 3 : 5;
  for (let i = 0; i < bars; i++) {
    const a = i * Math.PI * 2 / bars + Math.PI / 2;
    cage.push(new THREE.CylinderGeometry(.016, .016, CAGE_LENGTH, sides)
      .translate(.331 * Math.sin(a), -CAGE_LENGTH / 2, .331 * Math.cos(a)));
  }
  for (let h = -.12; h > -CAGE_LENGTH; h -= simplified ? 1.30 : .40) {
    cage.push(new THREE.TorusGeometry(.340, .013, simplified ? 3 : 4, simplified ? 8 : 12).rotateX(-Math.PI / 2).translate(0, h, 0));
  }
  // The bridle terminates at the winch line; its legs end on opposite cage bars.
  const y = new THREE.Vector3(0, 1, 0);
  for (const x of [-.331, .331]) {
    const arm = new THREE.Vector3(-x, .42, 0);
    cage.push(new THREE.CylinderGeometry(.014, .014, arm.length(), sides)
      .applyQuaternion(new THREE.Quaternion().setFromUnitVectors(y, arm.normalize()))
      .translate(x / 2, .21, 0));
  }
  return {
    casing: lathe([[.457, -CASING_LENGTH], [.457, -.077], [.48, -.063], [.48, -.012],
      [.468, 0], [.401, 0], [.401, -CASING_LENGTH], [.457, -CASING_LENGTH]], simplified ? 12 : 24),
    cage: merge(cage),
    tremie: lathe([[.095, -.31], [.11, -.29], [.13, -.04], [.31, .18],
      [.31, .22], [.273, .22], [.115, .02], [.075, -.31]], simplified ? 8 : 16),
    pipe: new THREE.CylinderGeometry(.084, .084, 1, 10).translate(0, -.5, 0),
    bore: new THREE.CircleGeometry(.398, simplified ? 12 : 24).rotateX(-Math.PI / 2),
    hopperFill: new THREE.CircleGeometry(.207, simplified ? 8 : 16).rotateX(-Math.PI / 2),
    grout: new THREE.CylinderGeometry(.393, .393, .5, simplified ? 12 : 24).translate(0, -.25, 0),
    steel: mat({ color: 0x626c70, metal: .45, rough: .62 }),
    cageSteel: mat({ color: 0x6c4839, metal: .34, rough: .75 }),
    hopperSteel: mat({ color: 0x7a9181, metal: .35, rough: .63 }),
    ground: mat({ color: 0x191819, rough: 1 }),
    wet: mat({ color: 0x989695, rough: .81 }),
  };
}
let parts: [ReturnType<typeof buildParts>, ReturnType<typeof buildParts>] | undefined;

export function pileRigWorks() {
  const [g, low] = parts ??= [buildParts(false), buildParts(true)];
  const root = new THREE.Group();
  root.name = 'piling_at_bore';
  const add = (geometry: THREE.BufferGeometry, material: THREE.Material, name: string, shadow = true) => {
    const m = new THREE.Mesh(geometry, material);
    m.name = name;
    m.castShadow = shadow;
    m.receiveShadow = true;
    root.add(m);
    return m;
  };
  const casing = add(g.casing, g.steel, 'open_casing');
  const cage = add(g.cage, g.cageSteel, 'suspended_rebar_cage', false);
  const hopper = add(g.tremie, g.hopperSteel, 'tremie_hopper');
  const pipe = add(g.pipe, g.steel, 'tremie_pipe');
  const bore = add(g.bore, g.ground, 'bore', false);
  const grout = add(g.grout, g.wet, 'wet_concrete', true);
  const mix = add(g.hopperFill, g.wet, 'wet_concrete_in_hopper', false);
  const rope = new ScreenRope(0x363436, .035);
  const sling = [-1, 1].map(() => new ScreenRope(0x363436, .019));
  root.add(rope.mesh, ...sling.map((line) => line.mesh));
  const head = new THREE.Vector3(), load = new THREE.Vector3(), rim = new THREE.Vector3();
  return {
    root,
    pose(progress: number, at: { x: number; z: number; ground: number } | undefined, sheave: THREE.Object3D, simplified: boolean) {
      root.visible = !!at && progress > 0;
      if (!root.visible || !at) return;
      const { x, z, ground } = at;
      const p = progress;
      const detail = simplified ? low : g;
      casing.geometry = detail.casing;
      cage.geometry = detail.cage;
      hopper.geometry = detail.tremie;
      bore.geometry = detail.bore;
      grout.geometry = detail.grout;
      mix.geometry = detail.hopperFill;
      // The collar stays above grade and leaves a clear bore for the auger and cage.
      const extraction = smoothstep(p, .94, .993);
      casing.position.set(x, ground + lerp(1.12, .365, smoothstep(p, 0, .12)) + extraction * 1.16, z);
      casing.visible = p < .993;
      bore.position.set(x, ground + .026, z);
      bore.visible = p < .82;
      grout.visible = p >= .82;
      grout.position.set(x, ground + lerp(.022, PILE_RIG.castTop, smoothstep(p, .82, .94)), z);
      // Preserve the cage's bar spacing while its full length descends into the hole.
      cage.position.set(x, ground + lerp(5.55, -.11, smoothstep(p, .52, .74)), z);
      cage.visible = p >= .52 && p < .74;
      hopper.visible = pipe.visible = p >= .74 && p < .94;
      mix.visible = p >= .765 && p < .915;
      hopper.position.set(x, ground + lerp(1.1, 3.65, smoothstep(p, .75, .939)), z);
      mix.position.copy(hopper.position);
      mix.position.y += .142;
      pipe.position.copy(hopper.position);
      pipe.position.y -= .31;
      pipe.scale.y = hopper.position.y - ground;
      rope.mesh.visible = p >= .52 && p < .993;
      for (const line of sling) line.mesh.visible = p >= .94 && p < .993;
      if (rope.mesh.visible) {
        sheave.getWorldPosition(head);
        const lift = p < .74 ? cage.position.y + .42 : p < .94 ? hopper.position.y + .22 : casing.position.y + .43;
        rope.set(head, load.set(x, lift, z));
        if (sling[0].mesh.visible) {
          for (let i = 0; i < sling.length; i++) {
            sling[i].set(load, rim.set(x + (i === 0 ? -.445 : .445), casing.position.y, z));
          }
        }
      }
    },
  };
}
