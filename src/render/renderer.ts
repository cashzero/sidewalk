import * as THREE from 'three';
import { VIEW } from './kit.ts';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { N8AOPass } from 'n8ao';
import { SMAAPass } from 'three/examples/jsm/postprocessing/SMAAPass.js';
import { OutlinePass } from 'three/examples/jsm/postprocessing/OutlinePass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import type { World } from '../sim/world.ts';
import type { Entity } from '../sim/entity.ts';
import type { Excavator } from '../sim/agents/earthmovers.ts';
import { DOZER_RIPPER, vehicleGroundFrame } from '../sim/earthmoverGeometry.ts';
import type { CityCar, PumpTruck } from '../sim/agents/trucks.ts';
import type { Hoist } from '../sim/agents/hoist.ts';
import { CameraRig, TOP_EL } from './camera.ts';
import { AutoPlay, subjectAt } from './autoplay.ts';
import { Environment } from './environment.ts';
import { TerrainView } from './terrainView.ts';
import { BuildingView } from './buildingView.ts';
import { StoreView } from './storeView.ts';
import { WorkerView } from './workers.ts';
import { Effects } from './effects.ts';
import { NavOverlay } from './navOverlay.ts';
import { StatusMarkers } from './statusMarkers.ts';
import { type Model, dumpTruckModel, mixerModel, flatbedModel, pumpModel, mobileCraneModel, carModel } from './models/vehicles.ts';
import { pileRigModel } from './models/pileRig.ts';
import { excavatorModel, bulldozerModel, loaderModel, rollerModel, forkliftModel } from './models/machines.ts';
import { chooseVehicleLod, type FarLodThresholds, type VehicleLod } from './models/vehicleAsset.ts';
import { DUMP_BED, dumpBedSurface } from './models/dumpTruckAsset.ts';
import { towerCraneModel } from './models/crane.ts';
import { TOWER_CRANE_LOD } from './models/towerCraneAsset.ts';
import { hoistModel } from './models/hoist.ts';
import { HOIST_LOD_SPAN } from './models/hoistAsset.ts';
import { CITY_TRAFFIC_LENGTHS, CITY_TRAFFIC_LOD } from './models/cityTrafficAsset.ts';
import { SURF } from '../sim/terrain.ts';
import { WHEEL_WASH, washingOut } from '../sim/layout.ts';

/** Screen radius (px) within which a click or hover catches a worker. */
const WORKER_PICK_PX = 12;

const TiltShift = {
  uniforms: { tDiffuse: { value: null }, amount: { value: 0.0 }, focus: { value: 0.5 }, res: { value: new THREE.Vector2(1, 1) } },
  vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
  fragmentShader: `uniform sampler2D tDiffuse; uniform float amount; uniform float focus; uniform vec2 res; varying vec2 vUv;
  void main(){
    float d = clamp(abs(vUv.y - focus) * 2.0 - 0.42, 0.0, 1.0);
    float r = d * d * amount;
    vec4 sum = vec4(0.0); float tw = 0.0;
    for (int i = -2; i <= 2; i++) for (int j = -2; j <= 2; j++) {
      vec2 o = vec2(float(i), float(j)) * 2.0 * r / res;
      float w = exp(-float(i*i + j*j) / 3.0);
      sum += texture2D(tDiffuse, vUv + o) * w; tw += w;
    }
    vec4 base = texture2D(tDiffuse, vUv);
    gl_FragColor = mix(base, sum / tw, step(0.001, r));
    gl_FragColor.rgb *= mix(1.0, 0.93, smoothstep(0.35, 0.85, length(vUv - 0.5)));
  }`,
};

export type Selection = { type: 'entity'; id: number } | { type: 'building'; id: string } | { type: 'store'; id: string } | { type: 'zone'; id: string } | null;

const UP = new THREE.Vector3(0, 1, 0);

// three's PCF shadows rotate their 5-tap Vogel disk by a per-SCREEN-pixel noise (interleaved gradient noise of
// gl_FragCoord). Every pan or zoom then re-dithers every shadow edge relative to the scene and the edges flicker.
// Seed the rotation from the shadow-map texel instead: the shadow map is snapped to whole texels (see lighting()),
// so the dither is fixed to the world and stays still while the camera pans and zooms.
{
  const src = THREE.ShaderChunk.shadowmap_pars_fragment;
  const from = 'float phi = interleavedGradientNoise( gl_FragCoord.xy ) * PI2;';
  const i = src.indexOf(from);
  if (i < 0) console.warn('shadow PCF noise patch: pattern not found (three.js changed?)');
  else THREE.ShaderChunk.shadowmap_pars_fragment = src.slice(0, i) + 'float phi = interleavedGradientNoise( floor( shadowCoord.xy * shadowMapSize * 2.0 ) ) * PI2;' + src.slice(i + from.length);
}

export class SceneRenderer {
  renderer: THREE.WebGLRenderer;
  scene = new THREE.Scene();
  rig: CameraRig;
  private ac = new AbortController();
  /** Release DOM listeners and GPU resources before a new world/renderer takes over the canvas. */
  dispose() {
    this.ac.abort();
    this.rig.dispose();
    for (const b of this.buildings) b.activePours.dispose();
    for (const { model } of this.views.values()) model.dispose?.();
    this.overlay.dispose();
    this.markers.dispose();
    this.composer.dispose();
    this.scene.clear();
    this.renderer.dispose();
  }
  composer: EffectComposer;
  ao: N8AOPass; renderPass: RenderPass; smaa: SMAAPass; outline: OutlinePass; tilt: ShaderPass;
  sun = new THREE.DirectionalLight(0xffffff, 3);
  hemi = new THREE.HemisphereLight(0xdfeeff, 0xc8a27a, 1.2);
  env = new Environment();
  /** Autoplay: the camera going in close on what is under way, a scene at a time (docs/UI.md §5.7). */
  autoplay = new AutoPlay();
  terrain = new TerrainView();
  buildings: BuildingView[] = [];
  stores = new StoreView();
  workers = new WorkerView();
  effects = new Effects();
  /** Passability grid, zones and the selected entity's waypoints (display only; set from the top bar). */
  overlay = new NavOverlay();
  /** Wait markers over machines and workers (display option 標示). */
  markers = new StatusMarkers();
  views = new Map<number, { model: Model; kind: string; key: string }>();
  /** Last rendered bucket fill per excavator (render-side, to see soil leaving or entering the bucket). */
  private prevFill = new Map<number, number>();
  /** Top of the load in a dump-truck bed under (x, z), if any. */
  private truckBedBelow(w: World, x: number, z: number): number | null {
    for (const e of w.list) {
      if (e.kind !== 'dumpTruck' || !e.active || (e.j[2] ?? 0) > 0.02) continue;
      const fx = Math.sin(e.yaw), fz = Math.cos(e.yaw);
      const dx = x - e.x, dz = z - e.z;
      const along = dx * fx + dz * fz, side = -dx * fz + dz * fx;
      if (along < DUMP_BED.rear || along > DUMP_BED.front || Math.abs(side) > 1.03) continue;
      return e.y + dumpBedSurface(side, along, e.j[3] ?? 0);
    }
    return null;
  }
  dynamic = new THREE.Group();
  cutLevel = 99;
  selected: Selection = null;
  quality: 'high' | 'medium' | 'low' = 'high';
  tiltOn = true;
  night = 0;
  timings = { update: 0, submit: 0, calls: 0, tris: 0 };
  partT: Record<string, number> = {};
  private frameNo = 0;
  private lastCam = new THREE.Vector4();
  private raycaster = new THREE.Raycaster();
  private time = 0;
  private w: World;
  private tv: boolean;

  constructor(canvas: HTMLCanvasElement, world: World, tv = false) {
    this.w = world;
    this.tv = tv;
    const r = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance' });
    r.setPixelRatio(tv ? Math.min(1, 1280 / window.innerWidth, 720 / window.innerHeight) : Math.min(window.devicePixelRatio, 2));
    r.shadowMap.enabled = true; r.shadowMap.type = THREE.PCFShadowMap; r.shadowMap.autoUpdate = false;
    r.toneMapping = THREE.NeutralToneMapping; r.toneMappingExposure = 0.92;
    r.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer = r;
    const pmrem = new THREE.PMREMGenerator(r);
    this.scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    (this.scene as any).environmentIntensity = 0.35;
    this.rig = new CameraRig(canvas);
    this.rig.onPan = () => this.autoplay.stop(true);
    // lights
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(4096, 4096);
    this.sun.shadow.radius = 3; this.sun.shadow.bias = -0.0004; this.sun.shadow.normalBias = 0.04;
    this.scene.add(this.sun, this.sun.target, this.hemi);
    // content
    this.env.build(world);
    this.scene.add(this.env.group, this.terrain.mesh, this.stores.group, this.workers.group, this.effects.group, this.dynamic, this.overlay.group, this.markers.group);
    for (const b of world.buildings) { const v = new BuildingView(b); this.buildings.push(v); this.scene.add(v.group); }
    // post
    const size = r.getDrawingBufferSize(new THREE.Vector2());
    const rt = new THREE.WebGLRenderTarget(size.x, size.y, { type: THREE.HalfFloatType });
    this.composer = new EffectComposer(r, rt);
    // N8AO renders the scene once and reconstructs normals from depth (no extra geometry pass)
    this.ao = new N8AOPass(this.scene, this.rig.cam, size.x, size.y);
    Object.assign(this.ao.configuration, { aoRadius: 2.2, distanceFalloff: 1.2, intensity: 2.6, gammaCorrection: false, halfRes: false });
    this.ao.configuration.color = new THREE.Color(0x1e1610);
    this.ao.setQualityMode('Medium');
    this.composer.addPass(this.ao);
    this.renderPass = new RenderPass(this.scene, this.rig.cam);
    this.renderPass.enabled = false;
    this.composer.addPass(this.renderPass);
    this.outline = new OutlinePass(new THREE.Vector2(size.x, size.y), this.scene, this.rig.cam);
    this.outline.visibleEdgeColor.set(0x38d6ff); this.outline.hiddenEdgeColor.set(0x1c6b80); this.outline.edgeStrength = 4; this.outline.edgeThickness = 1.2; this.outline.edgeGlow = 0.2;
    this.composer.addPass(this.outline);
    this.tilt = new ShaderPass(TiltShift);
    this.composer.addPass(this.tilt);
    this.smaa = new SMAAPass();
    this.composer.addPass(this.smaa);
    this.composer.addPass(new OutputPass());
    this.resize();
    window.addEventListener('resize', () => this.resize(), { signal: this.ac.signal });
  }

  resize() {
    const c = this.renderer.domElement;
    const w = c.clientWidth || window.innerWidth, h = c.clientHeight || window.innerHeight;
    if (this.tv) this.renderer.setPixelRatio(Math.min(1, 1280 / w, 720 / h));
    this.renderer.setSize(w, h, false);
    this.composer.setSize(w, h);
    this.rig.setAspect(w / h);
    const pr = this.renderer.getPixelRatio();
    this.tilt.uniforms.res.value.set(w * pr, h * pr);
  }

  setQuality(q: 'high' | 'medium' | 'low') {
    this.quality = q;
    this.ao.enabled = q !== 'low';
    this.renderPass.enabled = q === 'low';
    this.ao.configuration.halfRes = q === 'medium';
    this.ao.setQualityMode(q === 'high' ? 'Medium' : 'Low');
    this.sun.shadow.mapSize.set(q === 'high' ? 4096 : q === 'medium' ? 2048 : 1024, q === 'high' ? 4096 : q === 'medium' ? 2048 : 1024);
    this.sun.shadow.map?.dispose(); (this.sun.shadow as any).map = null;
    if (!this.tv) this.renderer.setPixelRatio(q === 'high' ? Math.min(window.devicePixelRatio, 2) : 1);
    this.resize();
  }

  // ------------------------------------------------------------------ entity views
  private vehicleDetail(e: Entity, span = 2 * e.halfL, far?: FarLodThresholds) {
    let lod: VehicleLod = 1;
    return () => {
      const pixelsPerMetre = this.renderer.domElement.height / (2 * this.rig.zoom * this.renderer.getPixelRatio());
      lod = chooseVehicleLod(span * pixelsPerMetre, lod, this.quality, far);
      return lod;
    };
  }

  private makeModel(e: Entity, w: World): Model | null {
    switch (e.kind) {
      case 'towerCrane': return towerCraneModel(this.vehicleDetail(e, TOWER_CRANE_LOD.span, TOWER_CRANE_LOD.far), undefined, w);
      case 'hoist': return hoistModel(w.bmap[(e as Hoist).b], this.vehicleDetail(e, HOIST_LOD_SPAN), () => this.cutLevel);
      case 'excavator': return excavatorModel(this.vehicleDetail(e));
      case 'bulldozer': return bulldozerModel(this.vehicleDetail(e));
      case 'loader': return loaderModel(this.vehicleDetail(e));
      case 'roller': return rollerModel(this.vehicleDetail(e));
      case 'pileRig': return pileRigModel(this.vehicleDetail(e), w);
      case 'forklift': return forkliftModel(this.vehicleDetail(e));
      case 'dumpTruck': return dumpTruckModel(this.vehicleDetail(e));
      case 'mixer': return mixerModel(this.vehicleDetail(e));
      case 'flatbed': return flatbedModel((e as any).tanker === 1, this.vehicleDetail(e));
      case 'pump': return pumpModel(this.vehicleDetail(e));
      case 'mobileCrane': return mobileCraneModel(this.vehicleDetail(e));
      case 'car': {
        const { variant = 0, color = 0 } = e as CityCar;
        return carModel(variant, color, this.vehicleDetail(e, CITY_TRAFFIC_LENGTHS[variant] ?? 2 * e.halfL, CITY_TRAFFIC_LOD));
      }
      default: return null;
    }
  }
  private syncEntities(w: World, a: number) {
    const seen = new Set<number>();
    const tmp = new THREE.Vector3();
    const ground = (x: number, z: number) => w.groundY(x, z);
    for (const e of w.list) {
      if (e.kind === 'worker' || e.removed) continue;
      let v = this.views.get(e.id);
      if (!v) {
        const model = this.makeModel(e, w);
        if (!model) continue;
        model.root.userData.pick = { type: 'entity', id: e.id };
        model.root.traverse((o) => { o.userData.pickRoot = model.root; });
        this.dynamic.add(model.root);
        if (model.extra) for (const x of model.extra) { this.dynamic.add(x); x.traverse((o) => { o.userData.pickRoot = model.root; }); }
        v = { model, kind: e.kind, key: '' };
        this.views.set(e.id, v);
      }
      seen.add(e.id);
      const vis = e.active;
      v.model.root.visible = vis;
      if (v.model.extra) for (const x of v.model.extra) x.visible = vis;
      if (!vis) continue;
      const x = e.px + (e.x - e.px) * a, z = e.pz + (e.z - e.pz) * a;
      let dy = e.yaw - e.pyaw; dy = Math.atan2(Math.sin(dy), Math.cos(dy));
      const yaw = e.pyaw + dy * a;
      const root = v.model.root;
      if (e.kind === 'towerCrane' || e.kind === 'hoist') { root.position.set(e.x, 0, e.z); root.rotation.set(0, e.kind === 'hoist' ? 0 : 0, 0); }
      else {
        // ground following: pitch & roll from terrain samples
        const fx = Math.sin(yaw), fz = Math.cos(yaw);
        const { y, pitch, roll } = vehicleGroundFrame(ground, x, z, yaw, e.halfL, e.halfW);
        root.position.set(x, y, z);
        root.rotation.set(0, 0, 0);
        root.rotateY(yaw); root.rotateX(-pitch); root.rotateZ(roll);
        // dust from moving vehicles on dirt
        if (e.speed > 1.2 && e.kind !== 'car' && Math.random() < 0.5) {
          const surf = w.terrain.surfAt(x, z);
          if (surf === SURF.dirt || surf === SURF.gravel || surf === SURF.soil || surf === SURF.compacted) {
            tmp.set(x - fx * e.halfL, y, z - fz * e.halfL);
            this.effects.dustPuff(tmp.x, tmp.y, tmp.z, e.speed * 0.15 * (w.weather.rain > 0.3 ? 0.1 : 1));
          }
        }
        if ((e.kind === 'excavator' || e.kind === 'bulldozer' || e.kind === 'loader' || e.kind === 'pileRig') && e.taskId && Math.random() < 0.04) this.effects.exhaust(x - fx * 1.2, y + 3.2, z - fz * 1.2);
      }
      v.model.update(e, a, this.time, this.night);
      v.model.pipeline?.(w, e as PumpTruck, a, this.time);
      // excavator dumping soil / truck tipping visual
      if (e.speed > 0.1 && washingOut(x, z, e.yaw, (e as { moveDir?: number }).moveDir ?? 1)) {
        // wheel wash: both spray bars jet water at the wheels of a vehicle leaving the site
        for (const s of [-1, 1]) this.effects.spray(WHEEL_WASH.x + s * 4.7, 0.6, z, x + s * 1.1, z);
      }
      if ((e.kind === 'excavator' || e.kind === 'loader') && v.model.mouth) {
        // soil leaving the bucket (pouring into a truck) falls as clods; filling while dragging kicks up dust
        const f = e.j[e.kind === 'excavator' ? 6 : 4] ?? 0, pf = this.prevFill.get(e.id) ?? f;
        this.prevFill.set(e.id, f);
        if (f < pf - 1e-4 || (f > pf + 1e-3 && Math.random() < 0.3)) {
          const m = v.model.mouth();
          const below = this.truckBedBelow(w, m.x, m.z) ?? w.groundY(m.x, m.z);
          if (f < pf) this.effects.pour(m.x, m.y, m.z, pf - f, m.y - below);
          else if (e.kind === 'loader') this.effects.dustPuff(m.x, m.y - 0.6, m.z, 0.6, [0.78, 0.62, 0.46]);
        }
      }
      if (!this.paused && v.model.bucketTooth) {
        const excavator = e as Excavator;
        if (excavator.phase === 'drag' || excavator.phase === 'penetrate') for (const index of [0, 2, 4]) {
          const tooth = v.model.bucketTooth(index, tmp);
          const surface = ground(tooth.x, tooth.z);
          if (Math.abs(tooth.y - surface) < 0.17 && Math.random() < (excavator.phase === 'drag' ? 0.31 : 0.11)) {
            this.effects.cutSoil(tooth.x, surface, tooth.z, yaw + excavator.swing, index < 2 ? -1 : 1);
          }
        }
      }
      if (!this.paused && e.kind === 'bulldozer' && e.state === 'ripping' && e.speed > 0.2 && Math.random() < 0.22) {
        const side = Math.random() < 0.5 ? -1 : 1;
        const fx = Math.sin(yaw), fz = Math.cos(yaw);
        const tx = x - fx * DOZER_RIPPER.rear + fz * side * DOZER_RIPPER.side;
        const tz = z - fz * DOZER_RIPPER.rear - fx * side * DOZER_RIPPER.side;
        if (w.terrain.surfAt(tx, tz) === SURF.soil) this.effects.cutSoil(tx, ground(tx, tz), tz, yaw, side);
      }
      if (!this.paused && v.model.soilOutlet && (e.j[2] ?? 0) > 0.45 && (e.j[3] ?? 0) < (e.pj[3] ?? 0)) {
        const dropX = x - Math.sin(yaw) * 5.3, dropZ = z - Math.cos(yaw) * 5.3;
        this.effects.soilFall(v.model.soilOutlet(), tmp.set(dropX, w.groundY(dropX, dropZ) + 0.04, dropZ));
      }
    }
    for (const [id, v] of this.views) if (!seen.has(id)) {
      this.dynamic.remove(v.model.root); if (v.model.extra) for (const x of v.model.extra) this.dynamic.remove(x);
      v.model.dispose?.();
      this.views.delete(id);
    }
  }

  // ------------------------------------------------------------------ lighting
  private lighting(w: World) {
    const h = w.clock.minOfDay / 60;
    const dayT = (h - 6) / 12.8; // 0 at sunrise, 1 at sunset
    const elev = Math.sin(Math.max(0, Math.min(1, dayT)) * Math.PI);
    const isDay = dayT > -0.02 && dayT < 1.02;
    const cloud = w.weather.cloud, rain = w.weather.rain;
    const dusk = isDay ? Math.pow(1 - elev, 3) : 0;
    this.night = isDay ? Math.max(0, 1 - elev * 6) : 1;
    const phi = Math.max(0, Math.min(1, dayT)) * Math.PI;
    let dir: THREE.Vector3;
    if (this.night < 0.95) dir = new THREE.Vector3(Math.cos(phi) * 0.75 + 0.15, Math.max(0.12, elev) * 1.1 + 0.25, Math.sin(phi) * 0.75 + 0.35).normalize();
    else dir = new THREE.Vector3(-0.4, 0.9, 0.35).normalize();
    // Shadow frustum follows the view. Its size comes in discrete steps and its centre is snapped to whole
    // shadow-map texels in light space, so panning slides the map by whole texels: shadow edges stay put instead of
    // crawling and flickering (thin casters on scaffold planks were the worst) whenever the camera moves.
    const need = this.rig.zoom * Math.max(1, this.rig.aspect) * 1.25;
    let ext = 45; while (ext < need && ext < 150) ext = Math.min(150, ext * 1.3);
    const texel = (2 * ext) / this.sun.shadow.mapSize.x;
    const lx = new THREE.Vector3().crossVectors(UP, dir).normalize(), ly = new THREE.Vector3().crossVectors(dir, lx);
    const t = this.rig.target.clone(), u = t.dot(lx), v = t.dot(ly);
    t.addScaledVector(lx, Math.round(u / texel) * texel - u).addScaledVector(ly, Math.round(v / texel) * texel - v);
    this.sun.position.copy(t).addScaledVector(dir, 220);
    this.sun.target.position.copy(t);
    const sunCol = new THREE.Color(0xfff2df).lerp(new THREE.Color(0xffa45c), dusk * 0.8);
    const moon = new THREE.Color(0x8fa8d8);
    this.sun.color.copy(sunCol).lerp(moon, this.night);
    const sunI = (3.6 * (1 - cloud * 0.72) * (1 - rain * 0.35)) * (1 - this.night) + 0.35 * this.night;
    this.sun.shadow.radius = 3 + cloud * 6;
    this.sun.intensity = sunI;
    this.hemi.intensity = (0.95 + cloud * 0.5) * (1 - this.night) + 0.28 * this.night;
    this.hemi.color.set(0xdfeeff).lerp(new THREE.Color(0x40507a), this.night);
    this.hemi.groundColor.set(0xd2aa80).lerp(new THREE.Color(0x2a2a30), this.night);
    const bg = new THREE.Color(0xd8e4ea).lerp(new THREE.Color(0xf0c8a0), dusk * 0.6).lerp(new THREE.Color(0x141a26), this.night).lerp(new THREE.Color(0x9aa4ad), rain * 0.5 * (1 - this.night));
    this.renderer.setClearColor(bg);
    this.scene.background = bg;
    (this.scene as any).environmentIntensity = 0.35 * (1 - this.night * 0.8);
    this.renderer.toneMappingExposure = 0.92 + this.night * 0.3;
    const sc = this.sun.shadow.camera as THREE.OrthographicCamera;
    sc.left = -ext; sc.right = ext; sc.top = ext; sc.bottom = -ext; sc.near = 20; sc.far = 520; sc.updateProjectionMatrix();
    this.terrain.setWetness(w, rain);
  }

  // ------------------------------------------------------------------ frame
  /** Set by the app: while paused the scene's own motion (animation clock, particles) stops; the camera still moves. */
  paused = false;
  frame(w: World, a: number, dt: number) {
    const tStart = performance.now();
    const adt = this.paused ? 0 : dt;
    this.time += adt;
    this.w = w;
    let tp = performance.now();
    const lap = (k: string) => { const n = performance.now(); this.partT[k] = n - tp; tp = n; };
    this.autoplay.update(w, adt, this.rig, (id) => this.subjectPos(id));
    this.rig.update(dt);
    VIEW.mPerPx = (2 * this.rig.zoom) / Math.max(1, this.renderer.domElement.height);
    VIEW.w = this.renderer.domElement.width; VIEW.h = this.renderer.domElement.height;
    this.lighting(w); lap('light');
    const dbg = (this as any).dbg ?? {};
    if (!dbg.noTerrain) this.terrain.update(w, dt); lap('terrain');
    const screenPxPerM = this.renderer.domElement.height / (2 * this.rig.zoom * this.renderer.getPixelRatio());
    if (!dbg.noBuild) for (const b of this.buildings) b.update(w, this.cutLevel, this.night, screenPxPerM, this.quality);
    lap('buildings');
    if (!dbg.noStores) this.stores.update(w, dt, this.cutLevel); lap('stores');
    if (!dbg.noEnt) this.syncEntities(w, a); lap('entities');
    this.workers.setDetail(screenPxPerM, this.rig.el, this.quality);
    this.workers.update(w, a, this.time, this.cutLevel); lap('workers');
    if (!this.paused) for (const p of this.workers.sparkPoints) if (Math.random() < 0.6) this.effects.spark(p.x, p.y, p.z);
    this.overlay.selZone = this.selected?.type === 'zone' ? this.selected.id : '';
    this.overlay.update(w, this.selected?.type === 'entity' ? this.selected.id : 0, dt, this.renderer.getPixelRatio());
    this.markers.update(w, a, VIEW.mPerPx * this.renderer.getPixelRatio(), this.cutLevel); lap('overlay');
    this.env.update(w, this.night);
    const pxPerUnit = this.renderer.domElement.height / (2 * this.rig.zoom);
    this.effects.setScale(pxPerUnit);
    this.effects.update(adt, w.weather.rain, this.rig.target.x, this.rig.target.z);
    const tiltFade = THREE.MathUtils.clamp((TOP_EL - this.rig.el) / 0.18, 0, 1);
    this.tilt.enabled = this.tiltOn && tiltFade > 0.01;
    this.tilt.uniforms.amount.value = this.tilt.enabled ? 3.0 * tiltFade * THREE.MathUtils.clamp((this.rig.zoom - 8) / 40, 0.25, 1) : 0;
    this.outline.enabled = !!this.outline.selectedObjects.length;
    // shadows: every other frame while the view is still (most of the scene is static), every frame while moving
    const c = this.rig;
    const camMoved = Math.abs(c.target.x - this.lastCam.x) + Math.abs(c.target.z - this.lastCam.y) + Math.abs(c.az - this.lastCam.z) + Math.abs(c.zoom - this.lastCam.w) > 1e-3;
    this.lastCam.set(c.target.x, c.target.z, c.az, c.zoom);
    this.renderer.shadowMap.needsUpdate = camMoved || (this.frameNo++ & 1) === 0;
    this.freezeAoNoise();
    const tMid = performance.now();
    this.renderer.info.autoReset = false; this.renderer.info.reset();
    this.composer.render(dt);
    const tEnd = performance.now();
    this.timings.update = tMid - tStart; this.timings.submit = tEnd - tMid;
    const pk = (window as any).__peakParts as Record<string, number> | undefined;
    if (pk) for (const [k, v] of Object.entries(this.partT)) if (v > (pk[k] ?? 0)) pk[k] = v;
    this.timings.calls = this.renderer.info.render.calls; this.timings.tris = this.renderer.info.render.triangles;
  }

  /**
   * N8AO seeds its sampling noise with performance.now() every frame; under large occluders that shows as blotchy
   * flicker even with the scene standing still. Pin its 'time' uniforms to a constant (a fixed noise pattern).
   * The quads can be rebuilt when the configuration changes, so this is checked every frame.
   */
  private freezeAoNoise() {
    // N8AO also reads its blue noise at the screen pixel (gl_FragCoord), so while the camera pans the noise pattern
    // stays on the screen and the scene slides under it: AO speckle swims and flickers. Offset the lookup by the
    // camera's pan in pixels (orthographic: a pan is a pure screen translation), which pins the noise to the scene.
    const cam = this.rig.cam; cam.updateMatrixWorld();
    const e = cam.matrixWorld.elements, p = cam.position;
    const ppu = (this.renderer.getDrawingBufferSize(this.tmpV2).y / (2 * this.rig.zoom)) * (this.ao.configuration.halfRes ? 0.5 : 1);
    const wrap = (x: number) => ((Math.round(x) % 128) + 128) % 128;
    this.aoNoiseOff.set(wrap((p.x * e[0] + p.y * e[1] + p.z * e[2]) * ppu), wrap((p.x * e[4] + p.y * e[5] + p.z * e[6]) * ppu));
    const ao = this.ao as unknown as Record<string, { material?: THREE.ShaderMaterial } | undefined>;
    for (const k of Object.keys(ao).filter((n) => n.endsWith('Quad'))) {
      const mat = ao[k]?.material;
      const u = mat?.uniforms?.time as (THREE.IUniform & { frozen?: boolean }) | undefined;
      if (u && !u.frozen) { Object.defineProperty(u, 'value', { get: () => 0, set: () => {}, configurable: true }); u.frozen = true; }
      if (mat && !mat.userData.noiseAnchored && mat.fragmentShader?.includes('gl_FragCoord.xy / 128.0')) {
        mat.fragmentShader = 'uniform vec2 cstrNoiseOff;\n' + mat.fragmentShader.replaceAll('gl_FragCoord.xy / 128.0', '(gl_FragCoord.xy + cstrNoiseOff) / 128.0');
        mat.uniforms.cstrNoiseOff = { value: this.aoNoiseOff };
        mat.userData.noiseAnchored = true; mat.needsUpdate = true;
      }
    }
  }
  private aoNoiseOff = new THREE.Vector2();
  private tmpV2 = new THREE.Vector2();

  // ------------------------------------------------------------------ picking
  /**
   * What is under the cursor. Workers are only a few pixels wide, so the nearest worker within
   * WORKER_PICK_PX on screen wins over anything else (crane jibs, masts and buildings cover large parts
   * of the screen); `scene` false limits the search to workers and machines (cheap enough for hover).
   */
  pick(clientX: number, clientY: number, scene = true): Selection {
    const c = this.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(((clientX - c.left) / c.width) * 2 - 1, -((clientY - c.top) / c.height) * 2 + 1);
    this.raycaster.setFromCamera(ndc, this.rig.cam);
    const near = this.workers.nearest(this.rig.cam, ndc, (WORKER_PICK_PX * 2) / c.height, c.width / c.height);
    if (near) return { type: 'entity', id: near.id };
    // instanced worker parts move every frame: refresh their bounds or the ray test skips them
    for (const k in this.workers.parts) this.workers.parts[k].mesh.computeBoundingSphere();
    const targets: THREE.Object3D[] = [this.dynamic, this.workers.group, ...(scene ? [...this.buildings.map((b) => b.group), this.stores.group] : [])];
    const hits = this.raycaster.intersectObjects(targets, true);
    for (const h of hits) {
      const o = h.object;
      if (o.name.startsWith('worker:') && h.instanceId !== undefined) return { type: 'entity', id: this.workers.pick(h.instanceId) };
      const root = o.userData.pickRoot as THREE.Object3D | undefined;
      if (root?.userData.pick) return root.userData.pick as Selection;
      if (o.name.startsWith('bld:')) return { type: 'building', id: o.name.split(':')[1] };
    }
    return null;
  }
  /** Hover feedback: ring under a hovered worker; returns what is hovered. */
  hover(clientX: number, clientY: number): Selection {
    const s = clientX < 0 ? null : this.pick(clientX, clientY, false);
    this.workers.hovered = s?.type === 'entity' ? s.id : 0;
    return s;
  }
  groundPoint(clientX: number, clientY: number): THREE.Vector3 | null {
    const c = this.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(((clientX - c.left) / c.width) * 2 - 1, -((clientY - c.top) / c.height) * 2 + 1);
    this.raycaster.setFromCamera(ndc, this.rig.cam);
    const p = new THREE.Vector3();
    return this.raycaster.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), p) ? p : null;
  }
  select(sel: Selection) {
    this.selected = sel;
    this.workers.selected = sel?.type === 'entity' ? sel.id : 0;
    this.outline.selectedObjects = [];
    if (sel?.type === 'entity') { const v = this.views.get(sel.id); if (v) this.outline.selectedObjects = [v.model.root]; }
    if (sel?.type === 'building') { const b = this.buildings.find((x) => x.b.id === sel.id); if (b) this.outline.selectedObjects = [b.group]; }
  }
  entityPos(id: number): THREE.Vector3 | null {
    const e = this.w.ent(id); if (!e || !e.active) return null;
    if (e.kind === 'towerCrane') { const v = this.views.get(id); return v?.model.hook?.() ?? new THREE.Vector3(e.x, 20, e.z); }
    return new THREE.Vector3(e.x, e.y, e.z);
  }
  hookPos(id: number): THREE.Vector3 | null { const v = this.views.get(id); return v?.model.hook?.() ?? null; }
  /** Where the camera looks at an entity it shows: a crane's hook as drawn, otherwise the entity. */
  subjectPos(id: number): THREE.Vector3 | null {
    const e = this.w.ent(id);
    if (e?.kind === 'towerCrane' && e.state === 'craneOp') { const p = subjectAt(e); return new THREE.Vector3(p.x, p.y, p.z); }
    return e?.kind === 'mobileCrane' ? this.hookPos(id) ?? this.entityPos(id) : this.entityPos(id);
  }
}
