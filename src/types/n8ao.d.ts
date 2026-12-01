declare module 'n8ao' {
  import type { Scene, Camera, WebGLRenderTarget } from 'three';
  import { Pass } from 'three/examples/jsm/postprocessing/Pass.js';
  export class N8AOPass extends Pass {
    constructor(scene: Scene, camera: Camera, width?: number, height?: number);
    configuration: Record<string, any>;
    beautyRenderTarget: WebGLRenderTarget;
    setQualityMode(mode: string): void;
    setSize(w: number, h: number): void;
  }
}
