// Hoist coordinates are relative to the entity, with the building on its -X side.
export const HOIST = {
  carX: .20, sillX: -.60, carWidth: 1.60, carDepth: 2.20,
  doorClearHalf: 1.00, carClearX: -.345, landingEndX: -.63,
  exitX: -2.18, boardHalf: .80, landingHalf: 1.22, portalHalf: 1.34,
  queueLane: .66, queuePitch: .65,
  groundRise: .045, mastX: 1.54, sectionHeight: 1.5, headroom: 4.5,
};

/** Finished walking surface at each hoist stop in world metres. */
export function hoistStopY(b: { levelY(level: number): number }, level: number) {
  return b.levelY(level) + (level === 0 ? HOIST.groundRise : 0);
}
/** Mast sections (1.5 m each) required to serve up to floor `level` with full overhead headroom. */
export function hoistSectionsFor(b: { levelY(level: number): number }, level: number): number {
  const bottom = b.levelY(0);
  const top = hoistStopY(b, Math.max(0, level));
  return Math.max(4, Math.ceil((top - bottom + HOIST.headroom) / HOIST.sectionHeight));
}

/** Split east-wall elements around the doorway while keeping their existing construction progress. */
export function hoistWallSpans(doorZ: number, center: number, width: number): [number, number][] {
  const low = center - width / 2, high = center + width / 2;
  const start = doorZ - HOIST.portalHalf, end = doorZ + HOIST.portalHalf;
  if (high <= start || low >= end) return [[center, width]];
  const spans: [number, number][] = [];
  if (low < start) spans.push([(low + start) / 2, start - low]);
  if (high > end) spans.push([(end + high) / 2, high - end]);
  return spans;
}
