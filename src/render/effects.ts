// Lightweight particles: dust, soil spill, welding sparks, exhaust, rain.
import * as THREE from 'three';

const VS = `
attribute float aSize; attribute float aAlpha; attribute vec3 aColor;
varying float vAlpha; varying vec3 vColor;
uniform float uScale;
void main() {
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mv;
  gl_PointSize = aSize * uScale;
  vAlpha = aAlpha; vColor = aColor;
}`;
const FS = `
varying float vAlpha; varying vec3 vColor;
void main() {
  vec2 c = gl_PointCoord - 0.5;
  float d = length(c);
  if (d > 0.5) discard;
  float a = smoothstep(0.5, 0.1, d) * vAlpha;
  gl_FragColor = vec4(vColor, a);
}`;

class Pool {
  n: number; geo = new THREE.BufferGeometry(); pts: THREE.Points;
  pos: Float32Array; vel: Float32Array; life: Float32Array; max: Float32Array; size: Float32Array; alpha: Float32Array; col: Float32Array; grow: Float32Array; grav: Float32Array;
  cursor = 0; mat: THREE.ShaderMaterial;
  /** Solid particles stay opaque for their whole flight and only fade at the very end (clods, not dust). */
  solid = false;
  constructor(n: number, additive: boolean) {
    this.n = n;
    this.pos = new Float32Array(n * 3); this.vel = new Float32Array(n * 3); this.life = new Float32Array(n); this.max = new Float32Array(n).fill(1);
    this.size = new Float32Array(n); this.alpha = new Float32Array(n); this.col = new Float32Array(n * 3); this.grow = new Float32Array(n); this.grav = new Float32Array(n);
    this.geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3));
    this.geo.setAttribute('aSize', new THREE.BufferAttribute(this.size, 1));
    this.geo.setAttribute('aAlpha', new THREE.BufferAttribute(this.alpha, 1));
    this.geo.setAttribute('aColor', new THREE.BufferAttribute(this.col, 3));
    this.mat = new THREE.ShaderMaterial({ vertexShader: VS, fragmentShader: FS, transparent: true, depthWrite: false, blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending, uniforms: { uScale: { value: 10 } } });
    this.pts = new THREE.Points(this.geo, this.mat); this.pts.frustumCulled = false; this.pts.renderOrder = 5;
  }
  emit(x: number, y: number, z: number, vx: number, vy: number, vz: number, life: number, size: number, r: number, g: number, b: number, grow = 1, grav = 0) {
    const i = this.cursor; this.cursor = (this.cursor + 1) % this.n;
    this.pos.set([x, y, z], i * 3); this.vel.set([vx, vy, vz], i * 3);
    this.life[i] = life; this.max[i] = life; this.size[i] = size; this.col.set([r, g, b], i * 3); this.grow[i] = grow; this.grav[i] = grav;
  }
  update(dt: number, peak = 0.5) {
    for (let i = 0; i < this.n; i++) {
      if (this.life[i] <= 0) { this.alpha[i] = 0; continue; }
      this.life[i] -= dt;
      const t = 1 - this.life[i] / this.max[i];
      this.vel[i * 3 + 1] -= this.grav[i] * dt;
      this.pos[i * 3] += this.vel[i * 3] * dt; this.pos[i * 3 + 1] += this.vel[i * 3 + 1] * dt; this.pos[i * 3 + 2] += this.vel[i * 3 + 2] * dt;
      this.vel[i * 3] *= 0.98; this.vel[i * 3 + 2] *= 0.98;
      this.size[i] += this.grow[i] * dt;
      this.alpha[i] = this.solid ? Math.min(1, t * 25) * Math.min(1, (1 - t) / 0.12) * peak : Math.min(1, t * 6) * (1 - t) * peak;
    }
    this.geo.attributes.position.needsUpdate = true; this.geo.attributes.aSize.needsUpdate = true; this.geo.attributes.aAlpha.needsUpdate = true; this.geo.attributes.aColor.needsUpdate = true;
  }
}

export class Effects {
  group = new THREE.Group();
  dust = new Pool(1600, false);
  sparks = new Pool(500, true);
  smoke = new Pool(300, false);
  /** Opaque soil clods (excavator pouring into a truck, spoil falling). */
  clods = new Pool(900, false);
  /** Water jets and splashes (wheel wash). */
  water = new Pool(900, false);
  rain: THREE.LineSegments;
  private rainPos: Float32Array;
  private rainN = 2200;

  constructor() {
    this.clods.solid = true;
    this.group.add(this.dust.pts, this.sparks.pts, this.smoke.pts, this.clods.pts, this.water.pts);
    this.rainPos = new Float32Array(this.rainN * 6);
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(this.rainPos, 3));
    this.rain = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: 0xe4edf6, transparent: true, opacity: 0.5 }));
    this.rain.frustumCulled = false; this.rain.visible = false;
    for (let i = 0; i < this.rainN; i++) this.respawnRain(i, 0, 0, true);
    this.group.add(this.rain);
  }
  setScale(pxPerUnit: number) { for (const p of [this.dust, this.sparks, this.smoke, this.clods, this.water]) p.mat.uniforms.uScale.value = pxPerUnit; }
  dustPuff(x: number, y: number, z: number, amount: number, color = [0.87, 0.74, 0.6]) {
    const n = Math.min(6, Math.floor(amount) + (Math.random() < amount % 1 ? 1 : 0));
    for (let k = 0; k < n; k++) this.dust.emit(x + (Math.random() - 0.5) * 1.2, y + 0.3, z + (Math.random() - 0.5) * 1.2, (Math.random() - 0.5) * 0.8, 0.4 + Math.random() * 0.5, (Math.random() - 0.5) * 0.8, 2.2 + Math.random() * 1.5, 0.8 + Math.random() * 0.8, color[0], color[1], color[2], 1.4, -0.05);
  }
  cutSoil(x: number, y: number, z: number, heading: number, side: number) {
    const dx = Math.cos(heading) * side, dz = -Math.sin(heading) * side;
    const speed = 0.65 + Math.random() * 0.78, up = 0.85 + Math.random() * 1.05;
    const fade = Math.sqrt(up * up + 2.0);
    this.clods.emit(x + dx * 0.05, y + 0.09, z + dz * 0.05, dx * speed, up, dz * speed,
      (up + fade) / 9.8, 0.12 + Math.random() * 0.20, 0.52, 0.37, 0.24, 0, 9.8);
    if (Math.random() < 0.3) this.dustPuff(x, y, z, 0.65, [0.76, 0.60, 0.45]);
  }
  soilFall(from: THREE.Vector3, to: THREE.Vector3) {
    const dx = to.x - from.x, dz = to.z - from.z;
    const range = Math.hypot(dx, dz) || 1;
    for (let k = 0; k < 3; k++) {
      const spread = Math.random() - 0.5, life = 0.37 + Math.random() * 0.12;
      const x = from.x + 0.08 * dx / range - spread * 0.60 * dz / range;
      const z = from.z + 0.08 * dz / range + spread * 0.60 * dx / range;
      const fall = from.y - to.y, tint = 0.77 + Math.random() * 0.25;
      this.clods.emit(x, from.y, z, (to.x - x) * 1.28 / life, Math.min(-0.25, 4.9 * life - fall / life),
        (to.z - z) * 1.28 / life, life, 0.20 + Math.random() * 0.19, 0.57 * tint, 0.42 * tint, 0.29 * tint, 0, 9.8);
    }
    if (Math.random() < 0.35) this.dustPuff(to.x, to.y, to.z, 1.3, [0.79, 0.65, 0.50]);
  }
  /** A stream of clods leaving a bucket mouth; `amount` ~ bucket fraction poured this frame. */
  pour(x: number, y: number, z: number, amount: number, fallH: number) {
    const n = Math.min(16, Math.round(amount * 220 + Math.random()));
    const life = Math.sqrt((2 * Math.max(0.3, fallH)) / 9.8);
    for (let k = 0; k < n; k++) {
      const s = 0.85 + Math.random() * 0.3;
      this.clods.emit(x + (Math.random() - 0.5) * 0.55, y - Math.random() * 0.2, z + (Math.random() - 0.5) * 0.55, (Math.random() - 0.5) * 0.5, -0.4 - Math.random() * 0.6, (Math.random() - 0.5) * 0.5, life * (0.85 + Math.random() * 0.3), 0.2 + Math.random() * 0.2, 0.46 * s, 0.31 * s, 0.2 * s, 0, 9.8);
    }
    if (Math.random() < amount * 8) this.dustPuff(x, y - fallH, z, 1.2, [0.78, 0.62, 0.46]);
  }
  /** Water jets from a wheel-wash spray bar at (x, y, z) toward (tx, tz), with splashes there. */
  spray(x: number, y: number, z: number, tx: number, tz: number) {
    const dx = tx - x, dz = tz - z, d = Math.hypot(dx, dz) || 1;
    for (let k = 0; k < 7; k++) {
      // nozzles along the bar, jets reaching the wheels in ~0.6 s
      const v = (d / 0.6) * (0.85 + Math.random() * 0.3), oz = (Math.random() - 0.5) * 4.8;
      this.water.emit(x + (dz / d) * oz, y + (Math.random() - 0.5) * 0.3, z - (dx / d) * oz, (dx / d) * v, 1.4 + Math.random() * 0.8, (dz / d) * v, 0.55 + Math.random() * 0.15, 0.22 + Math.random() * 0.12, 0.82, 0.9, 0.98, 0.5, 6);
    }
    for (let k = 0; k < 2; k++) this.water.emit(tx + (Math.random() - 0.5) * 1.5, 0.3, tz + (Math.random() - 0.5) * 4, (Math.random() - 0.5) * 1.6, 1.6 + Math.random() * 1.2, (Math.random() - 0.5) * 1.6, 0.5, 0.3, 0.9, 0.95, 1.0, 1.2, 8);
  }
  spark(x: number, y: number, z: number) {
    for (let k = 0; k < 2; k++) this.sparks.emit(x, y, z, (Math.random() - 0.5) * 3, Math.random() * 2.5, (Math.random() - 0.5) * 3, 0.35 + Math.random() * 0.3, 0.12, 1.0, 0.75, 0.35, -0.1, 9);
  }
  exhaust(x: number, y: number, z: number) {
    this.smoke.emit(x, y, z, (Math.random() - 0.5) * 0.3, 0.9, (Math.random() - 0.5) * 0.3, 2.0, 0.4, 0.32, 0.31, 0.3, 0.8, -0.1);
  }
  private respawnRain(i: number, cx: number, cz: number, any: boolean) {
    const x = cx + (Math.random() - 0.5) * 220, z = cz + (Math.random() - 0.5) * 220, y = any ? Math.random() * 60 : 60;
    this.rainPos.set([x, y, z, x - 0.4, y - 2.4, z - 0.25], i * 6);
  }
  update(dt: number, rain: number, cx: number, cz: number) {
    this.dust.update(dt, 0.42); this.sparks.update(dt, 1); this.smoke.update(dt, 0.25); this.clods.update(dt, 1); this.water.update(dt, 0.85);
    this.rain.visible = rain > 0.08;
    if (this.rain.visible) {
      (this.rain.material as THREE.LineBasicMaterial).opacity = 0.25 + rain * 0.5;
      const active = Math.floor(this.rainN * Math.min(1, rain));
      for (let i = 0; i < this.rainN; i++) {
        if (i >= active) { this.rainPos[i * 6 + 1] = -100; this.rainPos[i * 6 + 4] = -100; continue; }
        this.rainPos[i * 6 + 1] -= 38 * dt; this.rainPos[i * 6 + 4] -= 38 * dt;
        this.rainPos[i * 6] -= 6 * dt; this.rainPos[i * 6 + 3] -= 6 * dt;
        if (this.rainPos[i * 6 + 4] < 0) this.respawnRain(i, cx, cz, false);
      }
      this.rain.geometry.attributes.position.needsUpdate = true;
    }
  }
}
