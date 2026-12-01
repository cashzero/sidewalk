import * as THREE from 'three';
import type { World } from '../sim/world.ts';
import { TW, TH, CW, CH, SURF } from '../sim/terrain.ts';
import { LOT } from '../sim/config.ts';
import { PAL } from './kit.ts';
import { terrainTextures } from './textures.ts';
import { Wear } from './wear.ts';
import { fbm } from '../core/rng.ts';

const C = (h: number) => new THREE.Color(h);
const SURF_COL = [C(PAL.soil), C(PAL.gravel), C(PAL.compacted), C(PAL.concrete), C(0xddae84)];
const DEEP = C(PAL.soilDeep), DARK = C(PAL.soilDark), WET = C(0x9a8670);

/** Soil / gravel detail blended per surface, rock strata on steep cut faces, large-scale
 *  variation to hide tiling. All projected in world space (no UV stretching on slopes). */
function terrainMaterial(wear: THREE.Texture): THREE.MeshStandardMaterial {
  const tx = terrainTextures();
  const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95, metalness: 0 });
  m.onBeforeCompile = (sh) => {
    sh.uniforms.tSoil = { value: tx.soil }; sh.uniforms.tGravel = { value: tx.gravel };
    sh.uniforms.tStrata = { value: tx.strata }; sh.uniforms.tMacro = { value: tx.macro }; sh.uniforms.tWear = { value: wear };
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float tw;\nvarying float vTw;\nvarying vec3 vTPos;\nvarying vec3 vTN;')
      .replace('#include <fog_vertex>', '#include <fog_vertex>\nvTw = tw;\nvTPos = (modelMatrix * vec4(transformed, 1.0)).xyz;\nvTN = normalize(mat3(modelMatrix) * objectNormal);');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform sampler2D tSoil, tGravel, tStrata, tMacro, tWear;\nvarying float vTw;\nvarying vec3 vTPos;\nvarying vec3 vTN;')
      .replace('#include <map_fragment>', `#include <map_fragment>
      {
        vec2 wp = vTPos.xz;
        float soil = texture2D(tSoil, wp / 7.0).r * 0.6 + texture2D(tSoil, wp / 19.0 + 0.37).r * 0.4;
        float grav = texture2D(tGravel, wp / 7.0).r;
        float macro = texture2D(tMacro, wp / 85.0).r;
        float steep = smoothstep(0.3, 0.65, 1.0 - clamp(vTN.y, 0.0, 1.0));
        float bx = smoothstep(0.3, 0.7, abs(vTN.x) / (abs(vTN.x) + abs(vTN.z) + 1e-4));
        float strata = mix(texture2D(tStrata, vec2(vTPos.x / 9.0, vTPos.y / 4.6)).r, texture2D(tStrata, vec2(vTPos.z / 9.0, vTPos.y / 4.6)).r, bx);
        float t = mix(soil, grav, vTw);
        t = mix(t, strata, steep);
        // wear: rutted, darker, smoother where machines run (fades on hard/gravel surfaces)
        float wr = texture2D(tWear, (vTPos.xz - vec2(${LOT.x0.toFixed(1)}, ${LOT.z0.toFixed(1)})) / vec2(${(LOT.x1 - LOT.x0).toFixed(1)}, ${(LOT.z1 - LOT.z0).toFixed(1)})).r;
        wr = smoothstep(0.04, 0.7, wr) * (1.0 - steep) * (1.0 - vTw * 0.55);
        t = mix(t, 0.82 + (soil - 0.84) * 0.4, wr * 0.6);
        diffuseColor.rgb *= t * 1.16 * (0.9 + (macro - 0.5) * 0.24) * (1.0 - wr * 0.13);
      }`);
  };
  m.customProgramCacheKey = () => 'terrain-v4';
  return m;
}

export class TerrainView {
  mesh: THREE.Mesh;
  geo: THREE.BufferGeometry;
  private noise = new Float32Array(TW * TH);
  private lastVersion = -1;
  private tAcc = 0;
  wetness = 0;
  forceAll = true;
  wear = new Wear();

  constructor() {
    const geo = new THREE.BufferGeometry();
    const pos = new Float32Array(TW * TH * 3), col = new Float32Array(TW * TH * 3), uv = new Float32Array(TW * TH * 2), tw = new Float32Array(TW * TH);
    for (let vz = 0; vz < TH; vz++) for (let vx = 0; vx < TW; vx++) {
      const i = vz * TW + vx;
      pos[i * 3] = LOT.x0 + vx; pos[i * 3 + 2] = LOT.z0 + vz;
      uv[i * 2] = (LOT.x0 + vx) / 9; uv[i * 2 + 1] = (LOT.z0 + vz) / 9;
      this.noise[i] = fbm(vx * 0.21, vz * 0.21, 3, 99) - 0.5;
    }
    const idx: number[] = [];
    for (let vz = 0; vz < CH; vz++) for (let vx = 0; vx < CW; vx++) {
      const a = vz * TW + vx, b = a + 1, c = a + TW, d = c + 1;
      // alternate diagonal for nicer slopes
      if ((vx + vz) & 1) idx.push(a, c, b, b, c, d); else idx.push(a, c, d, a, d, b);
    }
    geo.setIndex(idx);
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    geo.setAttribute('tw', new THREE.BufferAttribute(tw, 1));
    const m = terrainMaterial(this.wear.tex);
    this.geo = geo;
    this.mesh = new THREE.Mesh(geo, m);
    this.mesh.receiveShadow = true; this.mesh.castShadow = true;
    this.mesh.name = 'terrain';
  }

  update(w: World, dt: number) {
    this.tAcc += dt;
    this.wear.update(w, dt);
    const T = w.terrain;
    if (!T.dirty && !this.forceAll) return;
    if (this.tAcc < 0.12 && this.lastVersion >= 0 && !this.forceAll) return;
    this.tAcc = 0; this.lastVersion = T.version;
    const pos = this.geo.attributes.position as THREE.BufferAttribute, col = this.geo.attributes.color as THREE.BufferAttribute, tw = this.geo.attributes.tw as THREE.BufferAttribute;
    const all = this.forceAll;
    const x0 = all ? 0 : Math.max(0, T.dx0 - 1), x1 = all ? TW - 1 : Math.min(TW - 1, T.dx1 + 1), z0 = all ? 0 : Math.max(0, T.dz0 - 1), z1 = all ? TH - 1 : Math.min(TH - 1, T.dz1 + 1);
    this.forceAll = false;
    const c = new THREE.Color();
    for (let vz = z0; vz <= z1; vz++) for (let vx = x0; vx <= x1; vx++) {
      const i = vz * TW + vx;
      const h = T.h[i];
      if (!all && Math.abs(pos.getY(i) - h) > 0.03) this.wear.clear(LOT.x0 + vx, LOT.z0 + vz, 0.6);
      pos.setY(i, h);
      // surface: majority of the 4 adjacent cells
      const cx = Math.min(CW - 1, vx), cz = Math.min(CH - 1, vz);
      const s = T.surf[cz * CW + cx];
      c.copy(SURF_COL[s] ?? SURF_COL[0]);
      const comp = T.compact[cz * CW + cx];
      if (s === SURF.dirt && comp > 0.3) c.lerp(SURF_COL[SURF.compacted], comp * 0.6);
      // texture blend weight: 0 loose soil … 1 gravel / hard surface
      tw.setX(i, s === SURF.gravel || s === SURF.concrete ? 1 : s === SURF.compacted ? 0.45 : s === SURF.dirt ? Math.min(0.35, comp * 0.4) : 0);
      if (h < -0.25) {
        const t = Math.min(1, -h / 4.6);
        c.lerp(DARK, Math.min(1, t * 1.6) * 0.65);
        c.lerp(DEEP, Math.max(0, t - 0.5) * 0.9);
        const band = Math.sin(h * 6.5 + this.noise[i] * 4) * 0.04;
        c.offsetHSL(0, 0, band);
      } else if (h > 0.35) {
        c.lerp(C(0xe9c39c), Math.min(0.5, (h - 0.35) * 0.25));
      }
      const n = this.noise[i];
      c.offsetHSL(n * 0.015, n * 0.05, n * 0.07);
      if (this.wetness > 0) c.lerp(WET, this.wetness * 0.35);
      col.setXYZ(i, c.r, c.g, c.b);
    }
    pos.needsUpdate = true; col.needsUpdate = true; tw.needsUpdate = true;
    this.geo.computeVertexNormals();
    this.geo.computeBoundingSphere();
    T.dirty = false;
  }
  setWetness(w: World, v: number) {
    if (Math.abs(v - this.wetness) > 0.05) { this.wetness = v; this.forceAll = true; }
    void w;
    const m = this.mesh.material as THREE.MeshStandardMaterial; m.roughness = 0.95 - v * 0.35;
  }
}
