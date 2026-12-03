import type { Object3D, Matrix4, Vector3, Layers } from 'three';
/** See coplanar-audit.mjs. `found` is [pair of names with colours, { n: triangle pairs, at: one example }], most pairs first. */
export function coplanarAudit(scene: Object3D, cam: { matrixWorld: Matrix4; position: Vector3; layers: Layers }): { tris: number; found: [string, { n: number; at: string[] }][] };
