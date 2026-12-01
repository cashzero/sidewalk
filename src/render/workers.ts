// Instanced workers: one InstancedMesh per body part, poses composed per frame.
import * as THREE from 'three';
import type { World } from '../sim/world.ts';
import type { Worker } from '../sim/agents/worker.ts';
import { mat, merge } from './kit.ts';
import type { Trade } from '../sim/config.ts';

const MAX = 160;
/** Distance covered by one full gait cycle (two steps), m. */
const STRIDE = 1.3;
const HAT: Record<Trade, number> = { laborer: 0xf2c22b, rebar: 0xf08a24, carpenter: 0xffffff, concrete: 0x3b7fd6, facade: 0xe24c3a, mep: 0x39a35a };
const VEST: Record<Trade, number> = { laborer: 0xf3e33a, rebar: 0xf47a1f, carpenter: 0xf47a1f, concrete: 0xc7f03a, facade: 0xf3e33a, mep: 0xc7f03a };
const SKIN = [0xe0b48f, 0xc99a74, 0xa87652, 0xd6a882];

interface Part { mesh: THREE.InstancedMesh; geo: THREE.BufferGeometry }
/**
 * A-frame step ladder, 2 m, facing +z (towards the work): the fixer stands at the origin on one of the steps (every
 * 0.3 m, top faces at the rung heights the simulation uses), the back legs reach 0.35 m towards the work.
 */
function ladderGeo() {
  const g: THREE.BufferGeometry[] = [];
  const H = 2.0, zf = -0.2, zb = 0.35, top = 0.1;
  const rail = (x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, w: number, d: number) => {
    const a = new THREE.Vector3(x0, y0, z0), b = new THREE.Vector3(x1, y1, z1), dir = b.clone().sub(a), len = dir.length();
    const geo = new THREE.BoxGeometry(w, len, d);
    geo.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize()));
    geo.translate((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);
    g.push(geo);
  };
  for (const s of [-1, 1]) {
    rail(s * 0.23, 0, zf, s * 0.2, H, top, 0.045, 0.028);
    rail(s * 0.23, 0, zb, s * 0.2, H - 0.04, top + 0.02, 0.035, 0.025);
  }
  // steps: top faces at 0.3 .. 1.8 m; the top cap above the last rung
  for (let k = 1; k <= 6; k++) { const y = k * 0.3, zz = zf + (top - zf) * (y / H); g.push(new THREE.BoxGeometry(0.4, 0.03, 0.09).translate(0, y - 0.015, zz - 0.01)); }
  g.push(new THREE.BoxGeometry(0.46, 0.05, 0.16).translate(0, H + 0.025, top));
  return merge(g);
}
/** Hand-guided vibrating plate compactor held ahead of a laborer compacting shallow pit bottoms. */
function compactorGeo() {
  const g: THREE.BufferGeometry[] = [];
  // steel base plate (1 cm clear of the ground plane), engine housing, angled handle + grip
  g.push(new THREE.BoxGeometry(0.46, 0.06, 0.56).translate(0, 0.04, 0));
  g.push(new THREE.BoxGeometry(0.32, 0.28, 0.34).translate(0, 0.21, 0.02));
  const bar = (x: number) => {
    const a = new THREE.Vector3(x, 0.22, -0.14), b = new THREE.Vector3(x, 0.87, -0.45);
    const dir = b.clone().sub(a), len = dir.length();
    const geo = new THREE.BoxGeometry(0.03, len, 0.03);
    geo.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize()));
    geo.translate((a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2);
    g.push(geo);
  };
  bar(-0.18); bar(0.18);
  g.push(new THREE.BoxGeometry(0.42, 0.036, 0.036).translate(0, 0.885, -0.46));
  return merge(g);
}
/** Handheld pneumatic jackhammer / concrete breaker used for pile-head chipping. */
function breakerGeo() {
  const g: THREE.BufferGeometry[] = [];
  g.push(new THREE.CylinderGeometry(0.024, 0.012, 0.42, 8).translate(0, 0.21, 0)); // chisel point
  g.push(new THREE.BoxGeometry(0.11, 0.38, 0.11).translate(0, 0.61, 0));           // breaker body
  g.push(new THREE.BoxGeometry(0.42, 0.045, 0.045).translate(0, 0.825, 0));       // T-handle
  return merge(g);
}

export class WorkerView {
  group = new THREE.Group();
  parts: Record<string, Part> = {};
  ids: number[] = [];
  private m = new THREE.Matrix4(); private t = new THREE.Matrix4(); private q = new THREE.Quaternion(); private e = new THREE.Euler(); private v = new THREE.Vector3(); private s = new THREE.Vector3(1, 1, 1);
  carryMesh: THREE.InstancedMesh;
  /** Step ladders set up by fixers for high rebar work (Worker.lad). */
  ladderMesh: THREE.InstancedMesh;
  /** Hand plate compactors pushed by laborers during shallow pit-bottom compaction. */
  compactorMesh: THREE.InstancedMesh;
  /** Handheld concrete breakers held by laborers chipping pile heads. */
  breakerMesh: THREE.InstancedMesh;
  ring: THREE.Mesh;
  selected = 0;
  /** Hover feedback: a soft ring under the worker and a marker over the head. */
  hoverRing: THREE.Mesh; hoverMark: THREE.Mesh;
  hovered = 0;
  /** Rendered positions (x, y, z per instance) for screen-space picking. */
  private pos: number[] = [];
  sparkPoints: { x: number; y: number; z: number }[] = [];

  constructor() {
    const P = (name: string, geo: THREE.BufferGeometry, color: number, rough = 0.8) => {
      const mesh = new THREE.InstancedMesh(geo, mat({ color: 0xffffff, rough }), MAX);
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mesh.castShadow = true; mesh.receiveShadow = true; mesh.frustumCulled = false; mesh.count = 0;
      mesh.setColorAt(0, new THREE.Color(color));
      this.parts[name] = { mesh, geo }; this.group.add(mesh);
      mesh.name = 'worker:' + name;
    };
    const capsule = (r: number, l: number) => { const g = new THREE.CapsuleGeometry(r, l, 3, 8); g.translate(0, -l / 2 - r, 0); return g; };
    const torso = new THREE.BoxGeometry(0.4, 0.56, 0.24); torso.translate(0, 0.28, 0);
    P('torso', torso, 0xf47a1f, 0.7);
    const pelvis = new THREE.BoxGeometry(0.36, 0.2, 0.22); pelvis.translate(0, -0.05, 0);
    P('pelvis', pelvis, 0x2c3440);
    const head = new THREE.SphereGeometry(0.115, 12, 10); head.translate(0, 0.12, 0);
    P('head', head, 0xd6a882, 0.6);
    const hat = new THREE.SphereGeometry(0.135, 12, 8, 0, Math.PI * 2, 0, Math.PI / 2); hat.scale(1, 0.8, 1.08); hat.translate(0, 0.17, 0.005);
    const brim = new THREE.CylinderGeometry(0.17, 0.17, 0.018, 14); brim.translate(0, 0.17, 0.03);
    P('hat', hat, 0xf2c22b, 0.35); P('brim', brim, 0xf2c22b, 0.35);
    const ua = capsule(0.055, 0.2), fa = capsule(0.048, 0.18), th = capsule(0.07, 0.3), sh = capsule(0.06, 0.3);
    const boot = new THREE.BoxGeometry(0.12, 0.09, 0.24); boot.translate(0, -0.045, 0.04);
    for (const sd of ['L', 'R']) {
      P('uarm' + sd, ua, 0xf47a1f); P('farm' + sd, fa, 0xd6a882);
      P('thigh' + sd, th, 0x2c3440); P('shin' + sd, sh, 0x2c3440); P('boot' + sd, boot, 0x3a2a1c);
    }
    const carry = new THREE.BoxGeometry(0.3, 0.2, 0.9);
    this.carryMesh = new THREE.InstancedMesh(carry, mat({ color: 0xffffff, rough: 0.7 }), MAX);
    this.carryMesh.castShadow = true; this.carryMesh.count = 0; this.carryMesh.frustumCulled = false; this.carryMesh.setColorAt(0, new THREE.Color(1, 1, 1));
    this.group.add(this.carryMesh);
    this.ladderMesh = new THREE.InstancedMesh(ladderGeo(), mat({ color: 0xb9c0c6, rough: 0.45, metal: 0.6 }), 64);
    this.ladderMesh.castShadow = true; this.ladderMesh.receiveShadow = true; this.ladderMesh.count = 0; this.ladderMesh.frustumCulled = false;
    this.group.add(this.ladderMesh);
    this.compactorMesh = new THREE.InstancedMesh(compactorGeo(), mat({ color: 0xe6a61a, rough: 0.5, metal: 0.35 }), 32);
    this.compactorMesh.castShadow = true; this.compactorMesh.receiveShadow = true; this.compactorMesh.count = 0; this.compactorMesh.frustumCulled = false;
    this.group.add(this.compactorMesh);
    this.breakerMesh = new THREE.InstancedMesh(breakerGeo(), mat({ color: 0x3b444f, rough: 0.45, metal: 0.65 }), 32);
    this.breakerMesh.castShadow = true; this.breakerMesh.receiveShadow = true; this.breakerMesh.count = 0; this.breakerMesh.frustumCulled = false;
    this.group.add(this.breakerMesh);
    this.ring = new THREE.Mesh(new THREE.RingGeometry(0.55, 0.7, 32), new THREE.MeshBasicMaterial({ color: 0x2fd2ff, transparent: true, opacity: 0.9, depthTest: false }));
    this.ring.rotation.x = -Math.PI / 2; this.ring.renderOrder = 10; this.ring.visible = false;
    this.group.add(this.ring);
    const hm = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.85, depthTest: false });
    this.hoverRing = new THREE.Mesh(new THREE.RingGeometry(0.45, 0.62, 32), hm);
    this.hoverRing.rotation.x = -Math.PI / 2; this.hoverRing.renderOrder = 11; this.hoverRing.visible = false;
    const cone = new THREE.ConeGeometry(0.16, 0.32, 4); cone.rotateX(Math.PI);
    this.hoverMark = new THREE.Mesh(cone, new THREE.MeshBasicMaterial({ color: 0x2fd2ff, depthTest: false }));
    this.hoverMark.renderOrder = 11; this.hoverMark.visible = false;
    this.group.add(this.hoverRing, this.hoverMark);
  }

  private put(part: string, i: number, base: THREE.Matrix4, x: number, y: number, z: number, rx: number, ry = 0, rz = 0, out?: THREE.Matrix4) {
    this.e.set(rx, ry, rz);
    this.q.setFromEuler(this.e);
    this.v.set(x, y, z);
    this.t.compose(this.v, this.q, this.s);
    const m = out ?? this.m;
    m.multiplyMatrices(base, this.t);
    this.parts[part].mesh.setMatrixAt(i, m);
    return m;
  }

  /** Per-worker gait state (render only): stride phase, last drawn position, stride amplitude. */
  private gait = new Map<number, { ph: number; x: number; z: number; amp: number }>();
  private lastTime = -1;
  update(w: World, a: number, time: number, cutLevel = 99) {
    const fdt = this.lastTime < 0 ? 0 : Math.min(0.1, Math.max(0, time - this.lastTime));
    this.lastTime = time;
    // floors above the cutaway are hidden: so are the people on them
    const ws = w.list.filter((e) => e.kind === 'worker' && (e as Worker).onSite && !((e as Worker).mode === 'b' && (e as Worker).level > cutLevel)) as Worker[];
    this.ids.length = 0; this.pos.length = 0;
    this.sparkPoints.length = 0;
    this.hoverRing.visible = this.hoverMark.visible = false;
    const base = new THREE.Matrix4(), torsoM = new THREE.Matrix4(), hip = new THREE.Matrix4(), tmp = new THREE.Matrix4(), tmp2 = new THREE.Matrix4();
    let n = 0, nc = 0, nl = 0, np = 0, nb = 0;
    const col = new THREE.Color();
    for (const wk of ws) {
      if (n >= MAX) break;
      const i = n++;
      this.ids.push(wk.id);
      const x = wk.px + (wk.x - wk.px) * a, y = wk.py + (wk.y - wk.py) * a, z = wk.pz + (wk.z - wk.pz) * a;
      let dy = wk.yaw - wk.pyaw; dy = Math.atan2(Math.sin(dy), Math.cos(dy));
      const yaw = wk.pyaw + dy * a;
      this.pos.push(x, y, z);
      if (wk.id === this.hovered) {
        const pulse = 1 + Math.sin(time * 6) * 0.08;
        this.hoverRing.visible = this.hoverMark.visible = true;
        this.hoverRing.position.set(x, y + 0.06, z); this.hoverRing.scale.setScalar(pulse);
        this.hoverMark.position.set(x, y + 2.25 + Math.sin(time * 4) * 0.08, z); this.hoverMark.rotation.y = time * 2;
      }
      const ph = time * 7 + wk.id * 1.7;
      let anim = wk.anim;
      if (anim === 'tie' && wk.id % 3 === 0) anim = 'weld';
      // gait driven by the distance actually covered on screen: feet don't slide, nobody walks in place
      // while paused, and the stride blends in / out when starting and stopping
      const g = this.gait.get(wk.id) ?? { ph: wk.id * 1.3, x, z, amp: 0 };
      const step = Math.hypot(x - g.x, z - g.z);
      g.x = x; g.z = z;
      const spd = fdt > 0 ? step / fdt : 0;
      const walking = anim !== 'climb' && step > 1e-4 && step < 3;
      g.amp += ((walking ? Math.min(1, spd / 0.9) : 0) - g.amp) * Math.min(1, fdt * 8);
      if (walking) g.ph += Math.min(step / STRIDE, 0.22) * Math.PI * 2;
      this.gait.set(wk.id, g);
      // pose parameters
      let lean = 0, crouch = 0, shL = 0, shR = 0, elL = -0.2, elR = -0.2, hipL = 0, hipR = 0, knL = 0, knR = 0, armOutL = 0.12, armOutR = 0.12, bob = 0, headP = 0;
      if (g.amp > 0.05 && anim !== 'climb') {
        // left leg at phase φ, right leg at φ + π: hip swing sin φ, knee flexes during the swing (hip moving
        // forward), body highest at mid-stance, arms counter-swing
        const k = g.amp, sn = Math.sin(g.ph), cs = Math.cos(g.ph);
        hipL = sn * 0.42 * k; hipR = -sn * 0.42 * k;
        knL = (Math.max(0, cs) * 0.95 + 0.08) * k; knR = (Math.max(0, -cs) * 0.95 + 0.08) * k;
        shL = -sn * 0.38 * k; shR = sn * 0.38 * k; elL = elR = -0.35;
        bob = (Math.cos(2 * g.ph) * 0.5 + 0.5) * 0.035 * k; lean = 0.06 * k;
        if (anim === 'carry' || wk.carry) { shL = -2.6; shR = -0.3 + sn * 0.15 * k; elL = -1.6; elR = -0.3; lean = 0.02; }
        else if (anim === 'compact') { shL = shR = -1.05; elL = elR = -0.35; lean = 0.16; bob += Math.sin(ph * 10) * 0.004; }
      } else switch (anim) {
        case 'compact': shL = shR = -1.05; elL = elR = -0.35; lean = 0.16; bob = Math.sin(ph * 10) * 0.006; break;
        case 'chip': shL = shR = -1.2; elL = elR = -0.5; lean = 0.25; hipL = hipR = -0.2; knL = knR = 0.3; bob = Math.sin(ph * 16) * 0.012; break;
        case 'tie': case 'weld': crouch = 0.42; lean = 0.55; hipL = hipR = -1.4; knL = knR = 2.0; shL = shR = -1.1; elL = -0.6 + Math.sin(ph * 2) * 0.35; elR = -0.6 - Math.sin(ph * 2.3) * 0.35; headP = 0.4;
          if (anim === 'weld' && Math.sin(ph * 0.7) > -0.2) this.sparkPoints.push({ x: x + Math.sin(yaw) * 0.55, y: y + 0.35, z: z + Math.cos(yaw) * 0.55 });
          break;
        case 'hammer': case 'pry': lean = 0.15; shR = -2.2 + Math.max(0, Math.sin(ph * 1.6)) * 1.6; elR = -0.5; shL = -0.8; elL = -0.8; break;
        // tying at chest height, standing (column hoops, wall bars; also on a step ladder)
        case 'tieMid': lean = 0.12; shL = shR = -1.25; elL = -0.75 + Math.sin(ph * 2) * 0.3; elR = -0.75 - Math.sin(ph * 2.3) * 0.3; headP = 0.15; break;
        case 'drill': shL = shR = -1.5; elL = elR = -0.5; lean = 0.1; headP = -0.2; bob = Math.sin(ph * 6) * 0.004; break;
        case 'install': shL = shR = -2.4 + Math.sin(ph * 0.8) * 0.2; elL = elR = -0.4; lean = -0.05; headP = -0.3; break;
        case 'vibrate': lean = 0.35; shL = shR = -0.9; elL = elR = -0.5; hipL = hipR = -0.3; knL = knR = 0.4; crouch = 0.05; bob = Math.sin(ph * 4) * 0.008; break;
        case 'screed': lean = 0.5; shL = shR = -0.9 + Math.sin(ph * 0.9) * 0.4; elL = elR = -0.3; hipL = hipR = -0.6; knL = knR = 0.7; crouch = 0.1; break;
        case 'trowel': crouch = 0.3; lean = 0.4; hipL = hipR = -1.2; knL = knR = 1.7; shR = -1.0 + Math.sin(ph) * 0.4; elR = -0.4; shL = -0.4; break;
        case 'rig': lean = 0.6; shL = shR = -1.3; elL = elR = -0.4; hipL = hipR = -0.7; knL = knR = 0.8; crouch = 0.1; break;
        case 'signal': shR = -2.8 + Math.sin(ph * 0.9) * 0.4; elR = -0.2; armOutR = 0.3; headP = -0.4; break;
        case 'pick': lean = 0.8; shL = shR = -1.2; hipL = hipR = -0.5; knL = knR = 0.5; crouch = 0.05; break;
        case 'sit': crouch = 0.45; hipL = hipR = -1.5; knL = knR = 1.5; shL = shR = -0.4; elL = elR = -0.9; break;
        case 'sweep': lean = 0.25; shL = shR = -0.9 + Math.sin(ph * 1.1) * 0.5; elL = elR = -0.4; break;
        case 'climb': { const s = Math.sin(ph * 1.3); hipL = -0.6 + s * 0.5; hipR = -0.6 - s * 0.5; knL = 0.9 - s * 0.4; knR = 0.9 + s * 0.4; shL = -0.5 + s * 0.3; shR = -0.5 - s * 0.3; break; }
        default: { const s = Math.sin(time * 0.6 + wk.id); shL = 0.05 + s * 0.04; shR = -0.05 - s * 0.04; headP = Math.sin(time * 0.3 + wk.id * 3) * 0.15; }
      }
      base.makeRotationY(yaw).setPosition(x, y + 0.02 - crouch + bob, z);
      // pelvis & legs
      this.put('pelvis', i, base, 0, 0.95, 0, 0, 0, 0, hip);
      for (const [sd, side, hp, kn] of [['L', 1, hipL, knL], ['R', -1, hipR, knR]] as const) {
        const th = this.put('thigh' + sd, i, hip, side * 0.1, -0.05, 0, hp, 0, 0, tmp);
        const sh = this.put('shin' + sd, i, th, 0, -0.44, 0, kn, 0, 0, tmp2);
        this.put('boot' + sd, i, sh, 0, -0.42, 0, -hp - kn, 0, 0);
      }
      // torso, head, arms
      this.put('torso', i, hip, 0, 0.05, 0, lean, 0, 0, torsoM);
      const hd = this.put('head', i, torsoM, 0, 0.58, 0, headP, 0, 0, tmp);
      this.put('hat', i, hd, 0, 0, 0, 0); this.put('brim', i, hd, 0, 0, 0, 0);
      for (const [sd, side, sv, el, out] of [['L', 1, shL, elL, armOutL], ['R', -1, shR, elR, armOutR]] as const) {
        const uaM = this.put('uarm' + sd, i, torsoM, side * 0.25, 0.5, 0, sv, 0, side * out, tmp);
        this.put('farm' + sd, i, uaM, 0, -0.3, 0, el, 0, 0);
      }
      // colours
      const tr = wk.trade;
      const skin = SKIN[wk.id % SKIN.length];
      const pants = [0x2c3440, 0x3b3f45, 0x4a4234][wk.id % 3];
      this.parts.torso.mesh.setColorAt(i, col.setHex(VEST[tr]));
      this.parts.hat.mesh.setColorAt(i, col.setHex(HAT[tr]));
      this.parts.brim.mesh.setColorAt(i, col.setHex(HAT[tr]));
      this.parts.head.mesh.setColorAt(i, col.setHex(skin));
      this.parts.pelvis.mesh.setColorAt(i, col.setHex(pants));
      for (const sd of ['L', 'R']) {
        this.parts['uarm' + sd].mesh.setColorAt(i, col.setHex(wk.id % 2 ? VEST[tr] : 0x3a5a8a));
        this.parts['farm' + sd].mesh.setColorAt(i, col.setHex(wk.id % 2 ? skin : 0x3a5a8a));
        this.parts['thigh' + sd].mesh.setColorAt(i, col.setHex(pants));
        this.parts['shin' + sd].mesh.setColorAt(i, col.setHex(pants));
        this.parts['boot' + sd].mesh.setColorAt(i, col.setHex(0x3a2a1c));
      }
      if (wk.carry) {
        const cm = new THREE.Matrix4().makeRotationY(0).setPosition(0.12, 0.62, 0.05);
        const m2 = new THREE.Matrix4().multiplyMatrices(torsoM, cm);
        this.carryMesh.setMatrixAt(nc, m2);
        this.carryMesh.setColorAt(nc, col.setHex(({ rebar: 0x8a4f32, formwork: 0xcf5a30, facade: 0xe9e6df, mep: 0x3a74c8, blocks: 0xb9b5ae } as Record<string, number>)[wk.carry] ?? 0xffffff));
        nc++;
      }
      if (wk.lad && nl < this.ladderMesh.instanceMatrix.count) this.ladderMesh.setMatrixAt(nl++, new THREE.Matrix4().makeRotationY(wk.ladYaw).setPosition(wk.ladX, wk.ladY, wk.ladZ));
      if (anim === 'compact' && np < this.compactorMesh.instanceMatrix.count) {
        const vib = Math.abs(Math.sin(ph * 12)) * 0.012;
        this.compactorMesh.setMatrixAt(np++, new THREE.Matrix4().makeRotationY(yaw).setPosition(x + Math.sin(yaw) * 0.72, y + vib, z + Math.cos(yaw) * 0.72));
      }
      if (anim === 'chip' && nb < this.breakerMesh.instanceMatrix.count) {
        const vib = Math.abs(Math.sin(ph * 16)) * 0.03;
        this.breakerMesh.setMatrixAt(nb++, new THREE.Matrix4().makeRotationY(yaw).setPosition(x + Math.sin(yaw) * 0.42, y + vib, z + Math.cos(yaw) * 0.42));
      }
      if (wk.id === this.selected) { this.ring.visible = true; this.ring.position.set(x, y + 0.05, z); }
    }
    for (const k in this.parts) { const p = this.parts[k].mesh; p.count = n; p.instanceMatrix.needsUpdate = true; if (p.instanceColor) p.instanceColor.needsUpdate = true; }
    this.ladderMesh.count = nl; this.ladderMesh.instanceMatrix.needsUpdate = true;
    this.compactorMesh.count = np; this.compactorMesh.instanceMatrix.needsUpdate = true;
    this.breakerMesh.count = nb; this.breakerMesh.instanceMatrix.needsUpdate = true;
    this.carryMesh.count = nc; this.carryMesh.instanceMatrix.needsUpdate = true; if (this.carryMesh.instanceColor) this.carryMesh.instanceColor.needsUpdate = true;
    if (!ws.some((x) => x.id === this.selected)) this.ring.visible = false;
  }
  pick(instanceId: number): number { return this.ids[instanceId] ?? 0; }
  /** Worker whose body (projected at chest height) is closest to `ndc`, within radius r (NDC-y units). */
  nearest(cam: THREE.Camera, ndc: THREE.Vector2, r: number, aspect: number): { id: number; d: number } | null {
    let best: { id: number; d: number } | null = null;
    for (let i = 0; i < this.ids.length; i++) {
      for (const h of [0.4, 1.0, 1.55]) {   // feet, chest, head
        this.v.set(this.pos[i * 3], this.pos[i * 3 + 1] + h, this.pos[i * 3 + 2]).project(cam);
        const d = Math.hypot((this.v.x - ndc.x) * aspect, this.v.y - ndc.y);
        if (d < r && (!best || d < best.d)) best = { id: this.ids[i], d };
      }
    }
    return best;
  }
}
