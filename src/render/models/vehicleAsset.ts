import type { Object3D } from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { mountVehicleCrew } from './workerCrew.ts';

/** Fetch and validate a shared template once, then bind an independent rig for each vehicle. */
function vehicleAsset<T>(file: string, level: VehicleLod, bind: (scene: Object3D) => T) {
  let template: Object3D | undefined;
  let requested = false;
  return (): T | undefined => {
    if (template) return bind(template.clone(true));
    if (!requested && typeof document !== 'undefined' && document.baseURI) {
      requested = true;
      const url = new URL(`models/${file}`, document.baseURI).href;
      void new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).loadAsync(url).then(({ scene }) => {
        mountVehicleCrew(scene, level);
        bind(scene.clone(true));
        template = scene;
      }).catch((error: unknown) => console.warn(`Unable to load ${file}`, error));
    }
    return undefined;
  };
}

export type VehicleLod = 0 | 1 | 2;
/** False forces the procedural rig. True is equivalent to LOD0. */
export type VehicleDetail = VehicleLod | boolean;
export interface FarLodThresholds { enter: number; leave: number }

/** Span is measured in screen pixels because the site camera is orthographic. */
export function chooseVehicleLod(span: number, previous: VehicleLod, quality: 'high' | 'medium' | 'low', far?: FarLodThresholds): VehicleLod {
  const scale = quality === 'high' ? 1 : 1.35;
  if (far && span < (previous === 2 ? far.leave : far.enter) * scale) return 2;
  if (quality === 'low') return 1;
  return span >= (previous === 0 ? 96 : 120) * scale ? 0 : 1;
}

export function vehicleLods<T>(name: string, bind: (scene: Object3D) => T, includeFar = false) {
  const load = [vehicleAsset(`${name}.glb`, 0, bind), vehicleAsset(`${name}-lod1.glb`, 1, bind)];
  if (includeFar) load.push(vehicleAsset(`${name}-lod2.glb`, 2, bind));
  return (level: VehicleLod) => load[Math.min(level, load.length - 1)]();
}

/** Keep each loaded rig per vehicle and draw the most recently used one while another level loads. */
export function vehicleLodInstance<T>(load: (level: VehicleLod) => T | undefined, onLoad?: (asset: T) => void) {
  const instances: [T?, T?, T?] = [];
  let active: T | undefined;
  return (detail: VehicleDetail) => {
    if (detail === false) return undefined;
    const level = detail === true ? 0 : detail;
    if (!instances[level]) {
      const asset = load(level);
      if (asset) {
        onLoad?.(asset);
        instances[level] = asset;
      }
    }
    active = instances[level] ?? active;
    return active;
  };
}
