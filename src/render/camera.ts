import * as THREE from 'three';
import { clamp } from '../core/math.ts';

/**
 * The four standard views, each looking at the site from one corner (north is −z, east +x): the camera's azimuth
 * (0 looks from the south, π/2 from the east). The first is the default.
 */
export const VIEWS = [
  { id: 'se', label: '東南', az: Math.PI / 4 },
  { id: 'sw', label: '西南', az: -Math.PI / 4 },
  { id: 'nw', label: '西北', az: (-3 * Math.PI) / 4 },
  { id: 'ne', label: '東北', az: (3 * Math.PI) / 4 },
] as const;
export type ViewId = (typeof VIEWS)[number]['id'];
/** The default elevation of the standard views. */
export const VIEW_EL = (35 * Math.PI) / 180;
/** An angle brought into (−π, π]. */
const wrapPi = (a: number) => a - 2 * Math.PI * Math.round(a / (2 * Math.PI));

/** Orthographic isometric camera rig: 45° azimuth, 35° elevation by default. */
export class CameraRig {
  cam: THREE.OrthographicCamera;
  target = new THREE.Vector3(0, 0, 0);
  az: number = VIEWS[0].az;
  el = VIEW_EL;
  zoom = 44;               // half view height in metres
  follow: (() => THREE.Vector3 | null) | null = null;
  /** The share of the followed point's height the camera looks at (below it, to keep the ground in view; 1: at it). */
  followHeight = 0.6;
  /** The camera was moved by hand (dragged or moved with the keys): autoplay stops. */
  onPan: (() => void) | null = null;
  private goalTarget = this.target.clone(); private goalZoom = this.zoom; private goalAz = this.az; private goalEl = this.el;
  private keys = new Set<string>();
  aspect = 1;
  onClick: ((x: number, y: number) => void) | null = null;
  /** Scopes every DOM listener of this rig; aborted when the world is reloaded. */
  private ac = new AbortController();
  dispose() { this.ac.abort(); }

  constructor(el: HTMLElement) {
    this.cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 5, 1200);
    let down: { x: number; y: number; b: number; moved: boolean } | null = null;
    el.addEventListener('contextmenu', (e) => e.preventDefault(), { signal: this.ac.signal });
    el.addEventListener('pointerdown', (e) => { down = { x: e.clientX, y: e.clientY, b: e.button, moved: false }; el.setPointerCapture(e.pointerId); }, { signal: this.ac.signal });
    el.addEventListener('pointermove', (e) => {
      if (!down) return;
      const dx = e.clientX - down.x, dy = e.clientY - down.y;
      if (!down.moved && Math.hypot(dx, dy) < 4) return;
      down.moved = true;
      if (down.b === 2 || e.shiftKey) { this.goalAz -= dx * 0.006; this.goalEl = clamp(this.goalEl + dy * 0.004, 0.25, 1.35); }
      else {
        const s = (2 * this.zoom) / el.clientHeight;
        const right = new THREE.Vector3(Math.cos(this.az), 0, -Math.sin(this.az));
        const fwd = new THREE.Vector3(-Math.sin(this.az), 0, -Math.cos(this.az));
        this.goalTarget.addScaledVector(right, -dx * s).addScaledVector(fwd, (dy * s) / Math.sin(this.el));
        this.follow = null; this.onPan?.();
      }
      down.x = e.clientX; down.y = e.clientY;
    }, { signal: this.ac.signal });
    el.addEventListener('pointerup', (e) => { if (down && !down.moved && down.b === 0 && this.onClick) this.onClick(e.clientX, e.clientY); down = null; }, { signal: this.ac.signal });
    el.addEventListener('wheel', (e) => { e.preventDefault(); this.goalZoom = clamp(this.goalZoom * Math.exp(e.deltaY * 0.0012), 8, 150); }, { passive: false, signal: this.ac.signal });
    window.addEventListener('keydown', (e) => {
      if (e.defaultPrevented || !(e.target instanceof HTMLElement) || e.target.closest('input,select,textarea,[contenteditable="true"]')) return;
      if (e.key.startsWith('Arrow') && e.target !== el && document.documentElement.classList.contains('tv')) return;
      this.keys.add(e.key.toLowerCase());
      if (e.key.startsWith('Arrow')) e.preventDefault();
    }, { signal: this.ac.signal });
    window.addEventListener('keyup', (e) => this.keys.delete(e.key.toLowerCase()), { signal: this.ac.signal });
    window.addEventListener('blur', () => this.keys.clear(), { signal: this.ac.signal });
    window.addEventListener('focusin', () => this.keys.clear(), { signal: this.ac.signal });
  }
  setAspect(a: number) { this.aspect = a; }
  focus(x: number, z: number, zoom?: number) { this.goalTarget.set(x, 0, z); if (zoom) this.goalZoom = zoom; }
  zoomBy(factor: number) { this.goalZoom = clamp(this.goalZoom * factor, 8, 150); }
  /**
   * Turn to one of the standard views (`VIEWS`) at the default elevation, whatever the camera was turned to before:
   * the shorter way round, keeping what it looks at and the zoom.
   */
  setView(id: ViewId) { this.turnTo(VIEWS.find((x) => x.id === id)!.az, VIEW_EL); }
  /** Turn to azimuth `az` (the shorter way round) and elevation `el`. */
  turnTo(az: number, el: number) {
    this.goalAz += wrapPi(az - this.goalAz);
    this.goalEl = clamp(el, 0.25, 1.35);
  }
  /** The azimuth the camera is turned to (or turning to). */
  get heading() { return this.goalAz; }
  /** The elevation the camera is turned to (or turning to). */
  get pitch() { return this.goalEl; }
  /** Back to the default view's angle (from the south-east at 35°); what it looks at and the zoom stay. */
  resetAngle() { this.setView(VIEWS[0].id); }
  /** The standard view the camera is turned to (or turning to), if any. */
  get view(): ViewId | null {
    if (Math.abs(this.goalEl - VIEW_EL) > 0.02) return null;
    return VIEWS.find((v) => Math.abs(wrapPi(v.az - this.goalAz)) < 0.02)?.id ?? null;
  }
  update(dt: number) {
    const k = this.keys;
    const pan = this.zoom * 0.9 * dt;
    const right = new THREE.Vector3(Math.cos(this.az), 0, -Math.sin(this.az));
    const fwd = new THREE.Vector3(-Math.sin(this.az), 0, -Math.cos(this.az));
    const moved = ['w', 's', 'a', 'd', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright'].some((x) => k.has(x));
    if (k.has('w') || k.has('arrowup')) this.goalTarget.addScaledVector(fwd, pan);
    if (k.has('s') || k.has('arrowdown')) this.goalTarget.addScaledVector(fwd, -pan);
    if (k.has('a') || k.has('arrowleft')) this.goalTarget.addScaledVector(right, -pan);
    if (k.has('d') || k.has('arrowright')) this.goalTarget.addScaledVector(right, pan);
    if (moved) { this.follow = null; this.onPan?.(); }
    if (k.has('q')) this.goalAz += dt * 0.9;
    if (k.has('e')) this.goalAz -= dt * 0.9;
    if (k.has('=') || k.has('+')) this.goalZoom = clamp(this.goalZoom * (1 - dt), 8, 150);
    if (k.has('-')) this.goalZoom = clamp(this.goalZoom * (1 + dt), 8, 150);
    if (this.follow) { const p = this.follow(); if (p) this.goalTarget.set(p.x, p.y * this.followHeight, p.z); }
    this.goalTarget.x = clamp(this.goalTarget.x, -110, 110); this.goalTarget.z = clamp(this.goalTarget.z, -90, 90);
    const s = 1 - Math.exp(-dt * 6);
    this.target.lerp(this.goalTarget, s);
    this.zoom += (this.goalZoom - this.zoom) * s;
    this.az += (this.goalAz - this.az) * s;
    this.el += (this.goalEl - this.el) * s;
    const dist = 400;
    const dir = new THREE.Vector3(Math.sin(this.az) * Math.cos(this.el), Math.sin(this.el), Math.cos(this.az) * Math.cos(this.el));
    this.cam.position.copy(this.target).addScaledVector(dir, dist);
    this.cam.lookAt(this.target);
    const h = this.zoom, w = h * this.aspect;
    this.cam.left = -w; this.cam.right = w; this.cam.top = h; this.cam.bottom = -h;
    this.cam.near = dist - 260; this.cam.far = dist + 420;
    this.cam.updateProjectionMatrix();
  }
}
