// Shared reach and tool coordinates, in metres, with +Z toward the pile.
export const PILE_RIG = {
  reach: 2.6, pivotY: 2.25, pivotZ: 1.96,
  rear: 3.3, fold: -1.48, extension: 2.34,
  alignDuration: .65, hammerLiftDuration: .80,
  hammerTravel: 4.2, hammerEnd: 0.2, castTop: 0.25, castDuration: 36, soldierDuration: 8.5,
};

export function soldierPileTop(driven: number) {
  return PILE_RIG.hammerEnd + (1 - driven) * PILE_RIG.hammerTravel;
}
