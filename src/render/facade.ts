// City facades: the four walls of every neighbourhood building in one mesh with one material. The window grid and
// the windows lit at night are computed in the fragment shader from per-face attributes (columns, floors, style,
// seed) instead of being painted on two canvas textures per face, which cost each building six draw calls and four
// 256² textures (docs/RENDER.md, E1).
import * as THREE from 'three';

/** Window patterns of the floors above the ground floor. */
export const FACADE_PATTERN = {
  /** punched windows, a sill and (every third style) a shadow line between floors: the apartments */
  windows: 0,
  /** glass from floor to floor between mullions, a spandrel at each floor, the sky reflected in the upper floors */
  curtainWall: 1,
  /** a barred window and, at about half of them, an air conditioner beside it: the row houses */
  homes: 2,
  /** an open corridor behind a railing with a coloured stripe along its top: the school */
  corridor: 3,
  /** no windows: the side walls of row houses, standing up where the neighbour is lower */
  blank: 4,
  /** windows with an accent band under the roof and over the ground floor: police and fire stations */
  civic: 5,
} as const;
/** What the ground floor of a face is (by default the same as the floors above). */
export const FACADE_GROUND = {
  none: 0,
  /** shop windows under a sign band in the accent colour */
  shop: 1,
  /** an arcade: the shaded walkway between columns, the shop windows lit at the back, a sign over each bay */
  arcade: 2,
  /** garage doors in the accent colour */
  garage: 3,
  /** a glazed lobby */
  lobby: 4,
  /** shop windows with a sign band of a different colour over each bay: shops under flats */
  shops: 5,
} as const;
export type FacadeSide = 'x0' | 'x1' | 'z0' | 'z1';
/** One building: its footprint, height and what its faces look like. */
export interface FacadeBox {
  x0: number; x1: number; z0: number; z1: number; h: number; floors: number; style: number; seed: number;
  /** Window pattern (FACADE_PATTERN) of every face, unless `sides` says otherwise; `windows` by default. */
  pattern?: number;
  /** Wall colour (sRGB hex) instead of the style's. */
  wallColor?: number;
  /** Accent colour (sRGB hex): sign band, civic band, garage doors, the corridor railing's stripe. */
  accent?: number;
  /** Per face (x0 = the west wall, z1 = the south wall): another window pattern, and the ground floor (FACADE_GROUND). */
  sides?: Partial<Record<FacadeSide, { pattern?: number; ground?: number }>>;
}

/** Wall colours by style (sRGB), as the canvas version painted them. */
const WALLS = [0xd9d2c5, 0xc7c9cc, 0xe3dccd, 0xb9bcc0, 0xd6c3a8, 0xa9b3bb];
/** Width of one window bay (m): a face has as many columns as fit, at least two. */
export const FACADE_BAY = 3.4;
export const facadeCols = (width: number) => Math.max(2, Math.round(width / FACADE_BAY));

const rgb = (c: number) => [(c >> 16 & 255) / 255, (c >> 8 & 255) / 255, (c & 255) / 255];
/**
 * The walls of the given buildings, in world space: four outward-facing quads per building (no roof, no floor),
 * with `uv` running left to right and bottom to top as seen from outside, and four attributes the shader reads:
 * `facade` = (columns, floors, style, seed), `kind` = (window pattern, ground floor), `wall` = the wall colour (sRGB,
 * already blended with the 25% of light grey the canvas version put under it) and `accent` (sRGB).
 */
export function facadeGeometry(boxes: FacadeBox[]): THREE.BufferGeometry {
  const pos: number[] = [], nor: number[] = [], uv: number[] = [], fac: number[] = [], kind: number[] = [], wall: number[] = [], acc: number[] = [], idx: number[] = [];
  // a face from its bottom-left corner (seen from outside), its horizontal direction and its outward normal
  const face = (bx: number, bz: number, rx: number, rz: number, len: number, nx: number, nz: number, b: FacadeBox, seed: number, side: FacadeSide) => {
    const at = pos.length / 3;
    const w = rgb(b.wallColor ?? WALLS[b.style % WALLS.length]).map((v) => v * 0.75 + 0.9 * 0.25), a = rgb(b.accent ?? 0);
    const pattern = b.sides?.[side]?.pattern ?? b.pattern ?? FACADE_PATTERN.windows, ground = b.sides?.[side]?.ground ?? FACADE_GROUND.none;
    for (const [u, v] of [[0, 0], [1, 0], [1, 1], [0, 1]]) {
      pos.push(bx + rx * len * u, b.h * v, bz + rz * len * u);
      nor.push(nx, 0, nz); uv.push(u, v);
      fac.push(facadeCols(len), b.floors, b.style, seed); kind.push(pattern, ground);
      wall.push(w[0], w[1], w[2]); acc.push(a[0], a[1], a[2]);
    }
    idx.push(at, at + 1, at + 2, at, at + 2, at + 3);
  };
  for (const b of boxes) {
    const wx = b.x1 - b.x0, wz = b.z1 - b.z0;
    face(b.x0, b.z1, 1, 0, wx, 0, 1, b, b.seed, 'z1');          // +z
    face(b.x1, b.z0, -1, 0, wx, 0, -1, b, b.seed, 'z0');        // -z
    face(b.x1, b.z1, 0, -1, wz, 1, 0, b, b.seed + 500, 'x1');   // +x
    face(b.x0, b.z0, 0, 1, wz, -1, 0, b, b.seed + 500, 'x0');   // -x
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setAttribute('facade', new THREE.Float32BufferAttribute(fac, 4));
  g.setAttribute('kind', new THREE.Float32BufferAttribute(kind, 2));
  g.setAttribute('wall', new THREE.Float32BufferAttribute(wall, 3));
  g.setAttribute('accent', new THREE.Float32BufferAttribute(acc, 3));
  g.setIndex(idx);
  return g;
}

const VERT_PARS = /* glsl */`
attribute vec4 facade;
attribute vec2 kind;
attribute vec3 wall;
attribute vec3 accent;
varying vec4 vFacade;
varying vec2 vFacKind;
varying vec3 vWall;
varying vec3 vAccent;
varying vec2 vFacUv;
`;
const VERT_MAIN = /* glsl */`
	vFacade = facade;
	vFacKind = kind;
	vWall = wall;
	vAccent = accent;
	vFacUv = uv;
`;
const FRAG_PARS = /* glsl */`
varying vec4 vFacade;
varying vec2 vFacKind;
varying vec3 vWall;
varying vec3 vAccent;
varying vec2 vFacUv;
// integer hash of a cell: the same windows are lit on every GPU
float facHash( vec3 p ) {
	uvec3 q = uvec3( ivec3( p ) ) * uvec3( 1597334673u, 3812015801u, 2798796415u );
	uint n = ( q.x ^ q.y ^ q.z ) * 1597334673u;
	return float( n >> 8 ) / 16777216.0;
}
// how much of a pixel-wide box around p lies inside the rectangle lo..hi (w = width of a pixel in the units of p):
// edges come out anti-aliased and a part thinner than a pixel fades instead of flickering
float facRect( vec2 p, vec2 w, vec2 lo, vec2 hi ) {
	vec2 a = clamp( ( p - lo ) / w + 0.5, 0.0, 1.0 ) - clamp( ( p - hi ) / w + 0.5, 0.0, 1.0 );
	return a.x * a.y;
}
vec3 facLinear( vec3 c ) {
	return mix( pow( c * 0.9478672986 + vec3( 0.0521327014 ), vec3( 2.4 ) ), c * 0.0773993808, vec3( lessThanEqual( c, vec3( 0.04045 ) ) ) );
}
// shop signs, one per bay when the shops under a block of flats each have their own (sRGB)
vec3 facSign( float h ) {
	return h < 0.17 ? vec3( 0.784, 0.278, 0.227 ) : h < 0.33 ? vec3( 0.184, 0.435, 0.690 ) : h < 0.5 ? vec3( 0.231, 0.541, 0.333 )
		: h < 0.67 ? vec3( 0.878, 0.639, 0.227 ) : h < 0.83 ? vec3( 0.918, 0.910, 0.890 ) : vec3( 0.165, 0.616, 0.561 );
}
`;
// Replaces <map_fragment>. One cell of the grid is one window bay of one floor; inside it (x to the right, y down,
// both 0..1). Pattern 0 (windows): glass 0.16–0.84 × 0.20–0.80 with a reflection in its top-left corner, a sill under
// it, and on every third style a shadow line between floors. The ground floor (the bottom row) may be a shop, an
// arcade, garage doors or a lobby instead. Colours are blended in sRGB, as the canvas did, then made linear;
// `facLit` is where the windows glow at night (0 by day: the emissive intensity is the night level).
const FRAG_COLOR = /* glsl */`
	vec3 facLit = vec3( 0.0 );
	{
		float facCols = floor( vFacade.x + 0.5 );
		float facRows = floor( vFacade.y + 0.5 );
		float facStyle = floor( vFacade.z + 0.5 );
		float facSeed = floor( vFacade.w + 0.5 );
		float facPattern = floor( vFacKind.x + 0.5 );
		float facGround = floor( vFacKind.y + 0.5 );
		vec2 facG = vec2( vFacUv.x * facCols, ( 1.0 - vFacUv.y ) * facRows );
		vec2 facW = clamp( fwidth( facG ), vec2( 0.0001 ), vec2( 0.5 ) );
		vec2 facCell = clamp( floor( facG ), vec2( 0.0 ), vec2( facCols, facRows ) - 1.0 );
		vec2 facP = facG - facCell;
		vec3 facC = vWall;
		float facOn = step( 0.58, facHash( vec3( facCell.x + facSeed, facCell.y, 3.0 ) ) );
		vec3 facGlow = facHash( vec3( facCell.x, facCell.y, facSeed ) ) > 0.5 ? vec3( 1.0, 0.851, 0.627 ) : vec3( 1.0, 0.941, 0.816 );
		float facMask = 0.0;
		if ( facGround > 0.5 && facCell.y > facRows - 1.5 ) {
			// the ground floor
			vec3 facSignC = facGround > 4.5 ? facSign( facHash( vec3( facCell.x, facSeed, 7.0 ) ) ) : vAccent;
			facOn = 1.0;
			facGlow = vec3( 1.0, 0.92, 0.78 );
			if ( facGround < 1.5 || facGround > 4.5 ) {
				// shop: a sign band right across, the shop window under it, the counters inside faintly lit
				facC = mix( facC, facSignC, facRect( facP, facW, vec2( - 1.0, 0.06 ), vec2( 2.0, 0.28 ) ) );
				facMask = facRect( facP, facW, vec2( 0.05, 0.34 ), vec2( 0.95, 1.02 ) );
				facC = mix( facC, vec3( 0.20, 0.22, 0.24 ), 0.95 * facMask );
				facC = mix( facC, vec3( 0.62, 0.58, 0.50 ), 0.30 * facRect( facP, facW, vec2( 0.10, 0.62 ), vec2( 0.90, 1.02 ) ) );
			} else if ( facGround < 2.5 ) {
				// arcade: the beam over it carries the sign, then the shade of the walkway between the columns and the
				// lit shop fronts at the back of it
				facC = mix( facC, facSignC, facRect( facP, facW, vec2( 0.10, 0.04 ), vec2( 0.90, 0.20 ) ) );
				float facShade = facRect( facP, facW, vec2( 0.09, 0.24 ), vec2( 0.91, 2.0 ) );
				facC = mix( facC, vec3( 0.11, 0.115, 0.12 ), facShade );
				facMask = facRect( facP, facW, vec2( 0.18, 0.46 ), vec2( 0.82, 1.02 ) );
				facC = mix( facC, vec3( 0.55, 0.50, 0.42 ), 0.35 * facMask );
			} else if ( facGround < 3.5 ) {
				// garage door with its panel joints; the room over it lit only through a strip of glass
				float facDoor = facRect( facP, facW, vec2( 0.08, 0.16 ), vec2( 0.92, 1.02 ) );
				facC = mix( facC, vAccent, facDoor );
				facC = mix( facC, vec3( 0.0 ), 0.25 * facDoor * step( 0.82, fract( facP.y * 6.0 ) ) );
				facMask = facRect( facP, facW, vec2( 0.08, 0.04 ), vec2( 0.92, 0.12 ) );
				facC = mix( facC, vec3( 0.18, 0.2, 0.22 ), 0.9 * facMask );
			} else {
				// lobby: glass from the floor up, with a door frame in the middle bay
				facMask = facRect( facP, facW, vec2( 0.04, 0.14 ), vec2( 0.96, 1.02 ) );
				facC = mix( facC, vec3( 0.19, 0.24, 0.29 ), 0.95 * facMask );
				facC = mix( facC, vec3( 0.85 ), 0.6 * facRect( facP, facW, vec2( 0.47, 0.14 ), vec2( 0.53, 1.02 ) ) );
			}
		} else if ( facPattern < 0.5 || facPattern > 4.5 ) {
			// windows (and the civic pattern's, with its bands)
			facMask = facRect( facP, facW, vec2( 0.16, 0.20 ), vec2( 0.84, 0.80 ) );
			facC = mix( facC, vec3( 0.157, 0.180, 0.212 ), 0.92 * facMask );
			facC = mix( facC, vec3( 0.627, 0.745, 0.843 ), 0.35 * facRect( facP, facW, vec2( 0.18, 0.22 ), vec2( 0.48, 0.47 ) ) );
			facC = mix( facC, vec3( 1.0 ), 0.35 * facRect( facP, facW, vec2( 0.12, 0.80 ), vec2( 0.88, 0.85 ) ) );
			if ( facPattern < 0.5 && mod( facStyle, 3.0 ) < 0.5 ) {
				facC = mix( facC, vec3( 0.0 ), 0.12 * facRect( facP, facW, vec2( - 1.0, 0.86 ), vec2( 2.0, 0.92 ) ) );
			}
			if ( facPattern > 4.5 ) {
				if ( facCell.y < 0.5 ) facC = mix( facC, vAccent, facRect( facP, facW, vec2( - 1.0, - 1.0 ), vec2( 2.0, 0.14 ) ) );
				if ( facCell.y > facRows - 2.5 && facCell.y < facRows - 1.5 ) facC = mix( facC, vAccent, facRect( facP, facW, vec2( - 1.0, 0.86 ), vec2( 2.0, 2.0 ) ) );
			}
			facMask = facRect( facP, facW, vec2( 0.18, 0.22 ), vec2( 0.82, 0.78 ) );
		} else if ( facPattern < 1.5 ) {
			// curtain wall: glass with the sky in it (lighter up the tower), a mullion at each bay, a spandrel at each floor
			float facSky = 0.35 + 0.45 * vFacUv.y + 0.08 * facHash( vec3( facCell.x, facCell.y, facSeed + 11.0 ) );
			facC = mix( vec3( 0.15, 0.20, 0.26 ), vec3( 0.55, 0.66, 0.76 ), facSky * 0.7 );
			facC = mix( facC, vec3( 0.30, 0.33, 0.36 ), facRect( facP, facW, vec2( - 1.0, - 1.0 ), vec2( 2.0, 0.10 ) ) );
			facC = mix( facC, vec3( 0.78, 0.80, 0.82 ), 0.8 * facRect( facP, facW, vec2( - 1.0, - 1.0 ), vec2( 0.035, 2.0 ) ) );
			facOn = step( 0.45, facHash( vec3( facCell.x + facSeed, facCell.y, 5.0 ) ) );
			facGlow = vec3( 0.86, 0.93, 1.0 );
			facMask = facRect( facP, facW, vec2( 0.035, 0.10 ), vec2( 1.0, 1.0 ) );
		} else if ( facPattern < 2.5 ) {
			// homes: a barred window (the bars fade to their average where they get thinner than a pixel), a ledge
			// under it, and an air conditioner beside about half of them
			facMask = facRect( facP, facW, vec2( 0.12, 0.22 ), vec2( 0.62, 0.78 ) );
			facC = mix( facC, vec3( 0.16, 0.18, 0.21 ), 0.92 * facMask );
			float facBars = step( 0.62, fract( facP.x * 14.0 ) ), facFine = clamp( 1.0 - facW.x * 14.0 * 1.5, 0.0, 1.0 );
			facC = mix( facC, vec3( 0.55, 0.56, 0.57 ), 0.45 * facMask * mix( 0.38, facBars, facFine ) );
			facC = mix( facC, vec3( 0.97 ), 0.3 * facRect( facP, facW, vec2( 0.08, 0.78 ), vec2( 0.66, 0.84 ) ) );
			if ( facHash( vec3( facCell.x, facCell.y, facSeed + 3.0 ) ) > 0.5 ) {
				facC = mix( facC, vec3( 0.86, 0.86, 0.84 ), facRect( facP, facW, vec2( 0.70, 0.50 ), vec2( 0.92, 0.74 ) ) );
			}
		} else if ( facPattern < 3.5 ) {
			// corridor: the slab edge, the shaded corridor with the classroom windows at the back, the railing and its stripe
			float facCorr = facRect( facP, facW, vec2( 0.06, 0.10 ), vec2( 1.0, 0.62 ) );
			facC = mix( facC, vec3( 0.24, 0.26, 0.28 ), facCorr );
			facMask = facRect( facP, facW, vec2( 0.20, 0.16 ), vec2( 0.86, 0.50 ) );
			facC = mix( facC, vec3( 0.42, 0.50, 0.56 ), 0.5 * facMask );
			facC = mix( facC, vAccent, facRect( facP, facW, vec2( - 1.0, 0.62 ), vec2( 2.0, 0.68 ) ) );
		} else {
			// blank wall: only the faint line of each floor slab
			facC = mix( facC, vec3( 0.0 ), 0.06 * facRect( facP, facW, vec2( - 1.0, 0.94 ), vec2( 2.0, 1.0 ) ) );
		}
		diffuseColor.rgb *= facLinear( facC );
		facLit = facLinear( facGlow ) * facOn * facMask;
	}
`;
// Replaces <emissivemap_fragment>: the material's emissive colour × intensity (0 by day) shows through lit windows only.
const FRAG_EMISSIVE = /* glsl */`
	totalEmissiveRadiance *= facLit;
`;

/** Insert `code` after (or instead of) the one place `anchor` occurs in a shader; a missing anchor is an error. */
function patch(src: string, anchor: string, code: string, replace = false): string {
  if (src.split(anchor).length !== 2) throw new Error(`city facade shader: expected exactly one "${anchor}" in the three.js shader`);
  return src.replace(anchor, () => (replace ? code : anchor + code));
}
/** The facade shader as a patch of three's standard material shaders (exported for the test). */
export function patchFacadeShader(shader: { vertexShader: string; fragmentShader: string }) {
  shader.vertexShader = patch(patch(shader.vertexShader, '#include <common>', VERT_PARS), '#include <begin_vertex>', VERT_MAIN);
  shader.fragmentShader = patch(patch(patch(shader.fragmentShader, '#include <common>', FRAG_PARS), '#include <map_fragment>', FRAG_COLOR, true), '#include <emissivemap_fragment>', FRAG_EMISSIVE, true);
}

/**
 * The material of the facade mesh: a standard material (lit, shadowed and fogged like everything else) whose colour
 * and emissive mask come from the window grid. `emissiveIntensity` is the night level, as for the other night
 * materials. It needs the `facade` and `wall` attributes of `facadeGeometry`.
 */
export function facadeMaterial(): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.75, metalness: 0, emissive: 0xffffff, emissiveIntensity: 0 });
  m.name = 'city-facade';
  m.onBeforeCompile = patchFacadeShader;
  m.customProgramCacheKey = () => 'city-facade';
  return m;
}
