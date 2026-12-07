// Boom clearance check: do the concrete pump's placing boom and the mobile crane's boom / load ever pass
// through built structure? Geometry is checked against the live element skyline (src/sim/skyline.ts).
//   node --experimental-strip-types tools/test/boomcheck.ts [hours] [new|green]
import type { World } from '../../src/sim/world.ts';
import { craneJibDepth, structTop } from '../../src/sim/skyline.ts';
import { PumpTruck, PUMP_L } from '../../src/sim/agents/trucks.ts';
import { MobileCrane } from '../../src/sim/agents/cranes.ts';

export interface Clip { kind: string; name: string; phase: string; depth: number; at: string }

/** Depth (m) by which the boom centre line dips below the top of the structure or enters the tower crane jib sweep (≤0 = clear). */
function chainDepth(w: World, pts: { x: number; y: number; z: number }[]): { depth: number; at: string } {
  let depth = -Infinity, at = '';
  for (const p of pts) {
    const top = structTop(w, p.x, p.z);
    if (top !== -Infinity) {
      const d = top - p.y;
      if (d > depth) { depth = d; at = `(${p.x.toFixed(1)},${p.y.toFixed(1)},${p.z.toFixed(1)}) top ${top.toFixed(1)}`; }
    }
    const jd = craneJibDepth(w, p.x, p.y, p.z);
    if (jd > depth) { depth = jd; at = `(${p.x.toFixed(1)},${p.y.toFixed(1)},${p.z.toFixed(1)}) craneJib`; }
  }
  return { depth, at };
}

export function pumpPoints(p: PumpTruck) {
  const t = p.turret(), hd = p.yaw + p.slew, sx = Math.sin(hd), sz = Math.cos(hd);
  const out: { x: number; y: number; z: number }[] = [];
  let r = 0, h = 0, ang = 0;
  for (let k = 0; k < 4; k++) {
    ang += p.a[k];
    const L = PUMP_L[k], n = Math.ceil(L / 0.5);
    for (let i = k === 0 ? 3 : 1; i <= n; i++) {
      const pr = r + (Math.cos(ang) * L * i) / n, ph = h + (Math.sin(ang) * L * i) / n;
      out.push({ x: t.x + sx * pr, y: t.y + ph, z: t.z + sz * pr });
    }
    r += Math.cos(ang) * L; h += Math.sin(ang) * L;
  }
  return out;
}

export function cranePoints(m: MobileCrane) {
  const c = m.pivot3(), hd = m.yaw + m.slew, sx = Math.sin(hd), sz = Math.cos(hd);
  const out: { x: number; y: number; z: number }[] = [];
  const n = Math.ceil(m.boom / 0.5);
  for (let i = 3; i <= n; i++) {
    const s = (m.boom * i) / n;
    out.push({ x: c.x + sx * Math.cos(m.luff) * s, y: c.y + Math.sin(m.luff) * s, z: c.z + sz * Math.cos(m.luff) * s });
  }
  return out;
}

/** Clipping incidents at this instant (depth > tol). */
export function clips(w: World, tol = 0.25): Clip[] {
  const out: Clip[] = [];
  for (const e of w.list) {
    if (e.removed) continue;
    if (e instanceof PumpTruck && e.out > 0) {
      const d = chainDepth(w, pumpPoints(e));
      if (d.depth > tol) out.push({ kind: 'pump', name: e.name, phase: e.phase, depth: d.depth, at: d.at });
    }
    if (e instanceof MobileCrane && e.out > 0) {
      const d = chainDepth(w, cranePoints(e));
      if (d.depth > tol) out.push({ kind: 'crane', name: e.name, phase: e.lift.phase || e.state, depth: d.depth, at: d.at });
      if (e.loadUnits > 0 && (e.lift.phase === 'hoist' || e.lift.phase === 'toDrop')) {
        const h = e.hookWorld(), top = structTop(w, h.x, h.z);
        if (top - (h.y - 1.2) > tol) out.push({ kind: 'load', name: e.name, phase: e.lift.phase, depth: top - (h.y - 1.2), at: `(${h.x.toFixed(1)},${h.y.toFixed(1)},${h.z.toFixed(1)}) top ${top.toFixed(1)}` });
      }
    }
  }
  return out;
}

/** Seconds of deployed boom time and seconds spent clipping, per kind and phase. */
export function survey(w: World, hours: number, every = 20) {
  const busy: Record<string, number> = {}, bad: Record<string, number> = {}, worst: Record<string, Clip> = {};
  const steps = hours * 1200;
  for (let s = 0; s < steps; s++) {
    w.step();
    if (s % every) continue;
    for (const e of w.list) {
      if (e instanceof PumpTruck && e.out > 0) busy['pump:' + e.phase] = (busy['pump:' + e.phase] ?? 0) + every / 20;
      if (e instanceof MobileCrane && e.out > 0) { const k = 'crane:' + (e.lift.phase || e.state); busy[k] = (busy[k] ?? 0) + every / 20; }
    }
    for (const c of clips(w)) {
      const k = c.kind + ':' + c.phase;
      bad[k] = (bad[k] ?? 0) + every / 20;
      if (!worst[k] || c.depth > worst[k].depth) worst[k] = { ...c, at: `${w.clock.day}d ${String(w.clock.hour).padStart(2, '0')}h ${c.at}` };
    }
  }
  return { busy, bad, worst };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { newGame } = await import('../../src/sim/scenario.ts');
  const { greenfield } = await import('./kit.ts');
  const hours = Number(process.argv[2] ?? 72), mode = process.argv[3] ?? 'new';
  const w = mode === 'green' ? greenfield() : mode === 'climb' ? newGame(20261130, 'climb') : newGame();
  const t0 = performance.now();
  const r = survey(w, hours);
  console.log(`${mode} ${hours} h in ${((performance.now() - t0) / 1000).toFixed(1)} s`);
  const keys = [...new Set([...Object.keys(r.busy), ...Object.keys(r.bad)])].sort();
  for (const k of keys) console.log(`${k.padEnd(22)} deployed ${(r.busy[k] ?? 0).toFixed(0).padStart(6)} s  clipping ${(r.bad[k] ?? 0).toFixed(0).padStart(6)} s${r.worst[k] ? `  worst ${r.worst[k].depth.toFixed(1)} m ${r.worst[k].name} ${r.worst[k].at}` : ''}`);
}
