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
/** Elevation for orthographic top-down plan view (just shy of π/2 to avoid lookAt gimbal lock). */
export const TOP_EL = Math.PI / 2 - 0.002;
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
  private savedAz: number = VIEWS[0].az; private savedEl = VIEW_EL;
  private keys = new Set<string>();
  aspect = 1;
  /** Suppresses 1-finger / primary-button panning (e.g. while painting roads); 2-finger pan/zoom still works. */
  lockSinglePan = false;
  onClick: ((x: number, y: number) => void) | null = null;
  /** Scopes every DOM listener of this rig; aborted when the world is reloaded. */
  private ac = new AbortController();
  dispose() { this.ac.abort(); }

  private panBy(dx: number, dy: number, h: number) {
    const s = (2 * this.zoom) / Math.max(1, h);
    const right = new THREE.Vector3(Math.cos(this.az), 0, -Math.sin(this.az));
    const fwd = new THREE.Vector3(-Math.sin(this.az), 0, -Math.cos(this.az));
    this.goalTarget.addScaledVector(right, -dx * s).addScaledVector(fwd, (dy * s) / Math.sin(this.el));
    this.follow = null; this.onPan?.();
  }

  constructor(el: HTMLElement) {
    this.cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 5, 1200);
    const sig = { signal: this.ac.signal };
    const pointers = new Map<number, { x: number; y: number }>();
    let single: { id: number; startX: number; startY: number; x: number; y: number; b: number; touch: boolean; moved: boolean } | null = null;
    let multi: { midX: number; midY: number; dist: number; ang: number } | null = null;
    let multiStart: { idA: number; ax: number; ay: number; idB: number; bx: number; by: number; midX: number; midY: number; dist: number; ang: number } | null = null;
    let multiMode: '' | 'tilt' | 'transform' = '';
    let hadMulti = false;
    const pair = () => {
      const it = pointers.entries();
      const [idA, a] = it.next().value!, [idB, b] = it.next().value!;
      return {
        idA, ax: a.x, ay: a.y, idB, bx: b.x, by: b.y,
        midX: (a.x + b.x) / 2, midY: (a.y + b.y) / 2,
        dist: Math.hypot(b.x - a.x, b.y - a.y),
        ang: Math.atan2(b.y - a.y, b.x - a.x),
      };
    };
    el.addEventListener('contextmenu', (e) => e.preventDefault(), sig);
    el.addEventListener('pointerdown', (e) => {
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      try { el.setPointerCapture(e.pointerId); } catch { /* synthetic events without active pointer */ }
      if (pointers.size === 1) {
        hadMulti = false; multi = null; multiStart = null; multiMode = '';
        single = { id: e.pointerId, startX: e.clientX, startY: e.clientY, x: e.clientX, y: e.clientY, b: e.button, touch: e.pointerType === 'touch', moved: false };
      } else {
        hadMulti = true; single = null; multiMode = '';
        const p = pair();
        multi = p; multiStart = p;
      }
    }, sig);
    el.addEventListener('pointermove', (e) => {
      if (!pointers.has(e.pointerId)) return;
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pointers.size >= 2) {
        const cur = pair();
        if (multi && multiStart) {
          if (!multiMode) {
            const pA = pointers.get(multiStart.idA), pB = pointers.get(multiStart.idB);
            const dxA = pA ? pA.x - multiStart.ax : 0, dyA = pA ? pA.y - multiStart.ay : 0;
            const dxB = pB ? pB.x - multiStart.bx : 0, dyB = pB ? pB.y - multiStart.by : 0;
            const dDist = Math.abs(cur.dist - multiStart.dist);
            const dAngS = Math.abs(wrapPi(cur.ang - multiStart.ang));
            const bothMoved = (Math.hypot(dxA, dyA) > 4 && Math.hypot(dxB, dyB) > 4) || Math.abs(dxA) > 10 || Math.abs(dxB) > 10;
            const sameVert = dyA * dyB > 0 && Math.abs(dyA) > 10 && Math.abs(dyB) > 10
              && Math.abs(dyA + dyB) > 1.8 * Math.abs(dxA + dxB) && dDist < 20 && dAngS < 0.18;
            if (sameVert) {
              multiMode = 'tilt';
              this.goalEl = clamp(this.goalEl + (cur.midY - multiStart.midY) * 0.005, 0.25, TOP_EL);
            } else if (bothMoved && (dDist > 10 || dAngS > 0.10 || Math.abs(cur.midX - multiStart.midX) > 14)) {
              multiMode = 'transform';
            }
          } else if (multiMode === 'tilt') {
            this.goalEl = clamp(this.goalEl + (cur.midY - multi.midY) * 0.005, 0.25, TOP_EL);
          }
          if (multiMode === 'transform') {
            if (multi.dist > 12 && cur.dist > 12) {
              this.goalZoom = clamp(this.goalZoom * (multi.dist / cur.dist), 8, 150);
            }
            const dAng = wrapPi(cur.ang - multi.ang);
            if (Math.abs(dAng) < 0.6) this.goalAz += dAng;
            const dMidX = cur.midX - multi.midX, dMidY = cur.midY - multi.midY;
            if (Math.abs(dMidX) > 0.1 || Math.abs(dMidY) > 0.1) this.panBy(dMidX, dMidY, el.clientHeight);
          }
        }
        multi = cur;
        return;
      }
      if (!single || e.pointerId !== single.id) return;
      const dx = e.clientX - single.x, dy = e.clientY - single.y;
      const slop = single.touch ? 10 : 4;
      if (!single.moved && Math.hypot(e.clientX - single.startX, e.clientY - single.startY) < slop) return;
      single.moved = true;
      if (single.b === 2 || e.shiftKey) { this.goalAz -= dx * 0.006; this.goalEl = clamp(this.goalEl + dy * 0.004, 0.25, TOP_EL); }
      else if (!this.lockSinglePan) this.panBy(dx, dy, el.clientHeight);
      single.x = e.clientX; single.y = e.clientY;
    }, sig);
    const endPointer = (e: PointerEvent) => {
      const wasTap = e.type === 'pointerup' && !!single && e.pointerId === single.id && !single.moved && !hadMulti && single.b === 0;
      pointers.delete(e.pointerId);
      if (pointers.size === 0) {
        single = null; multi = null; multiStart = null; multiMode = ''; hadMulti = false;
        if (wasTap && this.onClick) this.onClick(e.clientX, e.clientY);
      } else if (pointers.size === 1) {
        multi = null; multiStart = null; multiMode = '';
        const [remId, pos] = pointers.entries().next().value!;
        // Keep dragging smoothly with the remaining finger without jumping or triggering a tap on release.
        single = { id: remId, startX: pos.x, startY: pos.y, x: pos.x, y: pos.y, b: 0, touch: true, moved: true };
      } else {
        const p = pair();
        multi = p; multiStart = p; multiMode = '';
      }
    };
    el.addEventListener('pointerup', endPointer, sig);
    el.addEventListener('pointercancel', endPointer, sig);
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
    this.goalEl = clamp(el, 0.25, TOP_EL);
  }
  /** Whether the camera is in (or moving to) orthographic top-down plan view. */
  get topView(): boolean { return this.goalEl >= TOP_EL - 0.02; }
  /** Switch to north-up top-down view, or return to the previous 3D view. */
  setTopView(on: boolean) {
    if (on) {
      if (!this.topView) { this.savedAz = this.goalAz; this.savedEl = clamp(this.goalEl, 0.25, 1.35); }
      this.turnTo(0, TOP_EL);
    } else if (this.topView) {
      this.turnTo(this.savedAz, this.savedEl);
    }
  }
  /** Toggle top-down plan view on or off, returning the new state. */
  toggleTopView(): boolean { this.setTopView(!this.topView); return this.topView; }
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
