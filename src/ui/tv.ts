import { t } from '../i18n/index.ts';

/** A TV browser may use a desktop UA; the URL switch always takes precedence. */
export function isTvMode(params: URLSearchParams, userAgent: string): boolean {
  const override = params.get('tv');
  if (override === '1' || override === '0') return override === '1';
  return /Google[ /]?TV|Android[ /]?TV|Smart[ -]?TV|BRAVIA|Chromecast|MiTV|MIBOX|Nexus Player|TV Bro|HbbTV/i.test(userAgent);
}

export type Direction = 'ArrowUp' | 'ArrowDown' | 'ArrowLeft' | 'ArrowRight';
type Box = { left: number; right: number; top: number; bottom: number };

/** Prefer controls in the same row/column before moving diagonally. */
export function directionalIndex(from: Box, boxes: Box[], direction: Direction): number {
  const horizontal = direction === 'ArrowLeft' || direction === 'ArrowRight';
  const sign = direction === 'ArrowLeft' || direction === 'ArrowUp' ? -1 : 1;
  const cx = (from.left + from.right) / 2, cy = (from.top + from.bottom) / 2;
  let best = -1, score = Infinity;
  boxes.forEach((b, i) => {
    const dx = (b.left + b.right) / 2 - cx, dy = (b.top + b.bottom) / 2 - cy;
    const forward = sign * (horizontal ? dx : dy);
    if (forward <= 1) return;
    const cross = Math.abs(horizontal ? dy : dx);
    const aligned = horizontal ? b.bottom > from.top && b.top < from.bottom : b.right > from.left && b.left < from.right;
    const s = Math.hypot(forward, cross) + cross * 2 + (aligned ? 0 : 10000);
    if (s < score) { best = i; score = s; }
  });
  return best;
}

const controls = 'button,select,input,[data-act],[data-speed],[data-page]';
const isDirection = (k: string): k is Direction => ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(k);
type FocusMark = { region: string; key: string; index: number };

/** D-pad navigation over the existing UI, including controls in scrolling panels. */
export class TvNavigation {
  private ac = new AbortController();
  private root: HTMLElement;
  private canvas: HTMLCanvasElement;
  private actions: { back(): boolean; select(): void; media(): void };
  constructor(root: HTMLElement, canvas: HTMLCanvasElement, actions: {
    back(): boolean; select(): void; media(): void;
  }) {
    this.root = root; this.canvas = canvas; this.actions = actions;
    canvas.tabIndex = 0;
    window.addEventListener('keydown', (e) => this.onKey(e), { capture: true, signal: this.ac.signal });
    window.addEventListener('focusin', () => root.classList.toggle('exploring', document.activeElement === canvas), { signal: this.ac.signal });
    root.addEventListener('click', (e) => {
      const button = (e.target as HTMLElement).closest<HTMLElement>('[data-tv-scroll]');
      const panel = button?.closest<HTMLElement>('#page,#card');
      if (panel) panel.scrollBy({ top: panel.clientHeight * 0.7 * (button!.dataset.tvScroll === 'up' ? -1 : 1) });
    }, { signal: this.ac.signal });
  }
  dispose() { this.ac.abort(); this.canvas.removeAttribute('tabindex'); this.canvas.removeAttribute('aria-label'); }
  prepare() {
    this.canvas.setAttribute('aria-label', t('探索工地：方向鍵移動，確認選取，返回開啟操作列'));
    // Read-only sections must also be scrollable with a five-button remote.
    // Keep these controls in the sticky heading, so focus remains visible while scrolling.
    for (const panel of this.root.querySelectorAll<HTMLElement>('#page,#card')) {
      const heading = panel.querySelector<HTMLElement>('.ph,.ch');
      if (heading && !heading.querySelector('.tv-scroll-buttons')) {
        const group = document.createElement('span');
        group.className = 'tv-scroll-buttons';
        group.innerHTML = `<button class="ib sm" data-tv-scroll="up" aria-label="${t('向上捲動')}">↑</button><button class="ib sm" data-tv-scroll="down" aria-label="${t('向下捲動')}">↓</button>`;
        heading.insertBefore(group, heading.lastElementChild);
      }
    }
    for (const el of this.root.querySelectorAll<HTMLElement>(controls)) {
      const disabled = el.matches(':disabled,.dis') || !!el.closest('.dis');
      el.tabIndex = disabled ? -1 : 0;
      if (!el.matches('button,select,input')) el.setAttribute('role', 'button');
      if (disabled) el.setAttribute('aria-disabled', 'true'); else el.removeAttribute('aria-disabled');
      if (el.title && !el.textContent?.trim()) el.setAttribute('aria-label', el.title);
    }
  }
  private available(el: HTMLElement) {
    if (el.tabIndex < 0 || el.matches(':disabled,[aria-disabled="true"]')) return false;
    if (!el.getClientRects().length || getComputedStyle(el).visibility === 'hidden') return false;
    if (el.id === 'ticker' && !el.classList.contains('on')) return false;
    return true;
  }
  private items(scope: Element = this.root) {
    return Array.from(scope.querySelectorAll<HTMLElement>(controls)).filter((el) => this.available(el));
  }
  focus(el: HTMLElement | null) {
    if (!el) return;
    el.focus({ preventScroll: true });
    if (el !== this.canvas) el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }
  focusMenu() { this.prepare(); this.focus(this.root.querySelector('[data-act="drawer"]')); }
  focusScene() { this.focus(this.canvas); }
  focusFirst(id: string) { this.prepare(); const el = this.root.querySelector('#' + id); if (el) this.focus(this.items(el)[0] ?? null); }
  mark(): FocusMark | null {
    const el = document.activeElement;
    if (!(el instanceof HTMLElement) || !this.root.contains(el)) return null;
    const region = el.closest('#pop,#tabs,#page,#card,#legend,#top,#toolbar,#unhide,#ticker');
    if (!region) return null;
    return { region: region.id, key: this.key(el), index: this.items(region).indexOf(el) };
  }
  private key(el: HTMLElement) {
    return JSON.stringify([el.tagName, el.id, ...['act', 'v', 'page', 'speed', 'assign', 'gridMode', 'mix', 'reorder', 'tvScroll'].map((k) => el.dataset[k])]);
  }
  restore(mark: FocusMark | null) {
    this.prepare();
    if (!mark) return;
    const active = document.activeElement;
    if (active instanceof HTMLElement && this.root.contains(active) && this.available(active)) return;
    const region = this.root.querySelector('#' + mark.region);
    const items = region ? this.items(region) : [];
    const next = items.find((el) => this.key(el) === mark.key) ?? items[Math.min(Math.max(mark.index, 0), items.length - 1)];
    if (next) this.focus(next); else this.focusMenu();
  }
  private onKey(e: KeyboardEvent) {
    if (e.altKey || e.ctrlKey || e.metaKey || e.isComposing) return;
    const back = ['Escape', 'BrowserBack', 'GoBack', 'Back', 'Backspace'].includes(e.key) || [4, 461, 10009].includes(e.keyCode);
    if (back) {
      if (this.actions.back()) { e.preventDefault(); e.stopImmediatePropagation(); }
      return;
    }
    if (['MediaPlayPause', 'MediaPlay', 'MediaPause'].includes(e.key)) {
      e.preventDefault(); e.stopImmediatePropagation(); if (!e.repeat) this.actions.media(); return;
    }
    const active = document.activeElement as HTMLElement | null;
    const select = e.key === 'Enter' || e.key === 'Select' || e.key === ' ' || e.keyCode === 23;
    if (active === this.canvas) {
      if (select) { e.preventDefault(); e.stopImmediatePropagation(); if (!e.repeat) this.actions.select(); }
      return; // The camera owns the arrows only while the scene has focus.
    }
    if (select) {
      e.preventDefault(); e.stopImmediatePropagation();
      if (e.repeat) return;
      if (active && this.root.contains(active) && this.available(active)) {
        // Selects and sliders are edited with left/right, up/down always moves focus.
        if (!active.matches('input,select')) active.click();
      } else this.focusMenu();
      return;
    }
    if (!isDirection(e.key)) return;
    e.preventDefault(); e.stopImmediatePropagation();
    if (active && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
      const d = e.key === 'ArrowRight' ? 1 : -1;
      if (active instanceof HTMLInputElement && active.type === 'range') {
        if (d > 0) active.stepUp(); else active.stepDown();
        active.dispatchEvent(new Event('input', { bubbles: true })); return;
      }
      if (active instanceof HTMLSelectElement) {
        const opts = Array.from(active.options);
        let i = active.selectedIndex + d;
        while (i >= 0 && i < opts.length && opts[i].disabled) i += d;
        if (i >= 0 && i < opts.length) { active.selectedIndex = i; active.dispatchEvent(new Event('change', { bubbles: true })); }
        return;
      }
    }
    const pop = this.root.querySelector<HTMLElement>('#pop');
    const scope = pop?.style.display === 'block' ? pop : this.root;
    const items = this.items(scope);
    if (!active || !items.includes(active)) { this.focus(items[0] ?? null); return; }
    // Content outside a scroll viewport is eligible: focusing it scrolls it into view.
    const boxes = items.map((el) => el.getBoundingClientRect());
    const i = directionalIndex(active.getBoundingClientRect(), boxes, e.key);
    if (i >= 0) this.focus(items[i]);
  }
}
