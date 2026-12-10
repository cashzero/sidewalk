// Floor staging landings. A crane can only set a load down on (or pick one up from) a floor staging area that has
// a floor under it and open sky above it. Once the deck of the storey above starts closing over the landing, that
// floor is served by hand through the hoist / stairs. The landing bay (the 吊料口) is formed last, so the crane can
// keep landing material on the floor below until the rest of the deck is up.
// Everything here is derived live from element and task state (the geometry index is static), so it is identical
// after save / load.
import type { World } from './world.ts';
import { F, WPS, type Building, type Elem, type WPKind } from './building.ts';
import type { Store } from './inventory.ts';
import type { Task } from './tasks.ts';

/** Half extents (x, z) of the landing area around a staging point: a load on the hook and the stacks set down there. */
export const LANDING_HX = 3.0, LANDING_HZ = 1.9;

/** 'none': no floor under the landing yet; 'open': crane can land / pick; 'closing': the deck above is about to
 *  close over it (no new lifts); 'covered': the deck above is being formed or built over it. */
export type LandingState = 'none' | 'open' | 'closing' | 'covered';

/** `deck`: the deck elements (slab and beam, or raft and ground beam) of the landing's own level under it. */
interface LandingIx { over: number[]; under: number[]; deck: number[] }
const cache = new WeakMap<Building, Map<number, LandingIx>>();

const overlaps = (e: Elem, x: number, z: number) =>
  Math.abs(e.x - x) < e.w / 2 + LANDING_HX - 0.02 && Math.abs(e.z - z) < e.d / 2 + LANDING_HZ - 0.02;

/** Deck elements (slabs, beams) of the storey above the landing at `level`, and the slabs the landing stands on. */
export function landingElems(b: Building, level: number): LandingIx {
  let m = cache.get(b);
  if (!m) { m = new Map(); cache.set(b, m); }
  let ix = m.get(level);
  if (ix) return ix;
  const { x, z } = b.def.staging;
  const over: number[] = [], under: number[] = [], deck: number[] = [];
  for (const e of b.elems) {
    if (e.t !== 'slab' && e.t !== 'beam' && e.t !== 'raft' && e.t !== 'gbeam') continue;
    if (!overlaps(e, x, z)) continue;
    if (e.lv === level) deck.push(e.id);
    if (e.t !== 'slab' && e.t !== 'beam') continue;
    if (e.lv === level + 1) over.push(e.id);
    else if (e.lv === level && e.t === 'slab') under.push(e.id);
  }
  ix = { over, under, deck };
  m.set(level, ix);
  return ix;
}

/** Is element `id` part of the deck that closes over the landing at `level`? */
export function coversLanding(b: Building, level: number, id: number): boolean {
  return landingElems(b, level).over.includes(id);
}

export function landingState(w: World, s: Store): LandingState {
  const b = w.bmap[s.b];
  const ix = landingElems(b, s.level);
  if (s.level > b.base && !ix.under.every((id) => b.elems[id].st & (F.FORM | F.CONC))) return 'none';
  if (ix.over.some((id) => b.elems[id].st !== 0 || b.elems[id].wk > 0.02)) return 'covered';
  let closing = false;
  for (const wid of b.wps) {
    const wp = w.wps[wid];
    if (wp.kind !== 'slabForm' || wp.lv !== s.level + 1 || wp.state !== 'active') continue;
    let rest = true, left = false;
    for (let k = 0; k < wp.items.length; k++) {
      const cov = ix.over.includes(wp.items[k]);
      if (cov && wp.claim[k] > 0) return 'covered';   // a carpenter is on the way to close it
      if (cov && wp.claim[k] === 0) left = true;
      if (!cov && wp.claim[k] === 0) rest = false;
    }
    if (rest && left) closing = true;
  }
  return closing ? 'closing' : 'open';
}

/** A crane may set down on / pick up from this store (yard pads, laydowns and open floor landings). */
export function craneLanding(w: World, s: Store): boolean {
  return s.kind !== 'stage' || landingState(w, s) === 'open';
}
/** People can reach this store and put material down / pick it up (any floor that exists). */
export function handLanding(w: World, s: Store): boolean {
  return s.kind !== 'stage' || landingState(w, s) !== 'none';
}
/** Both ends of a lift task are stores / trucks a crane may work at right now. */
export function liftLandingsOpen(w: World, t: Task): boolean {
  const ok = (end: { type: string; id: string | number }) => {
    if (end.type !== 'store') return true;
    const s = w.inv.stores[end.id as string];
    return !s || craneLanding(w, s);
  };
  return ok(t.d.from) && ok(t.d.to);
}
/** The cure after each flat pour: until it is done the fresh concrete takes no load. */
const SET_AFTER: Partial<Record<WPKind, WPKind>> = { blinding: 'blindingCure', raftPour: 'raftCure', slabPour: 'slabSet' };
/** Less than this on a landing counts as nothing (float residue of the inventory sums). */
export const DECK_EMPTY = 1e-3;
/**
 * Whether the deck a floor landing stands on is to be kept clear for its concrete: 'pour' from the time the flat pour
 * (blinding, raft, slab) covering the landing is due — its forms and rebar done — until it is cast, 'setting' while
 * that concrete sets. Concrete is never placed round material left on the deck: the landing takes no more material
 * in that time, what is still on it when the pour falls due is taken off (Logistics.clearDecks), and the pour waits
 * for it ('deckClear'). Derived from work package state, nothing stored.
 */
export function deckHold(w: World, s: Store): 'pour' | 'setting' | null {
  if (s.kind !== 'stage') return null;
  const pours = landingPours(w, w.bmap[s.b], s.level);
  let hold: 'pour' | 'setting' | null = null;
  for (let k = 0; k < pours.length; k += 2) {
    const wp = w.wps[pours[k]];
    if (wp.state === 'locked') continue;
    if (wp.state !== 'done') return 'pour';
    if (pours[k + 1] >= 0 && w.wps[pours[k + 1]].state !== 'done') hold = 'setting';
  }
  return hold;
}
/** The flat pours covering a floor landing, [pour, its setting (−1: none)] work package ids one after the other: their
 *  kinds, levels, elements and dependencies never change, so found once per building and level (the work packages are
 *  all made with the site, before anything asks). */
const poursCache = new WeakMap<Building, { n: number; at: Map<number, number[]> }>();
function landingPours(w: World, b: Building, level: number): number[] {
  let c = poursCache.get(b);
  if (!c || c.n !== b.wps.length) { c = { n: b.wps.length, at: new Map() }; poursCache.set(b, c); }
  let out = c.at.get(level);
  if (out) return out;
  const ix = landingElems(b, level);
  out = [];
  for (const id of b.wps) {
    const wp = w.wps[id];
    const set = SET_AFTER[wp.kind];
    if (!set || WPS[wp.kind].stand(wp.lv, b.base, b.top) !== level) continue;
    if (!wp.items.some((i) => ix.deck.includes(i))) continue;
    const cure = b.wps.map((c) => w.wps[c]).find((c) => c.kind === set && c.deps.includes(wp.id));
    out.push(wp.id, cure ? cure.id : -1);
  }
  c.at.set(level, out);
  return out;
}
/** Material on a floor landing, or on its way there. */
export const deckLoad = (w: World, s: Store) => w.inv.total(s) + w.inv.totalIn(s);
/** Crane lifts already under way (assigned) to or from this floor landing. */
export function liftsAtLanding(w: World, stageId: string): number {
  return w.tasks.countBy((t) => t.type === 'lift' && t.state !== 'pending'
    && ((t.d.from.type === 'store' && t.d.from.id === stageId) || (t.d.to.type === 'store' && t.d.to.id === stageId)));
}
