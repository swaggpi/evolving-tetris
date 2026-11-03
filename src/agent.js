// The player: a weight vector that ranks candidate placements. Deterministic
// given (board, queue, weights).

import { FEATURE_COUNT, extractFeatures } from './features.js';
import { placeOnCells } from './board.js';
import { PIECE_ID } from './pieces.js';

/**
 * Dellacherie's published weights, read against the feature definitions in
 * features.js. They are a floor for the GA to clear, not a strong opponent:
 * measured here they clear a few hundred lines rather than the millions his
 * controller is known for, so some definition of mine still differs from his.
 * Treat the number as a reference point, not as a reproduction.
 */
export const BASELINE_WEIGHTS = Float64Array.from([
  -4.500158825082766, 3.4181268101392694, -3.2178882868487753, -9.348695305445199,
  -7.899265427351652, -3.3855972247263626, 0, 0, 0, 0,
]);

export function randomWeights(rand = Math.random) {
  const w = new Float64Array(FEATURE_COUNT);
  for (let i = 0; i < FEATURE_COUNT; i++) w[i] = rand() * 2 - 1;
  return normalize(w);
}

/**
 * Placements are ranked by dot product, so only the vector's direction matters.
 * Normalising keeps mutation steps comparable across genomes.
 */
export function normalize(w) {
  let norm = 0;
  for (const v of w) norm += v * v;
  norm = Math.sqrt(norm);
  if (norm === 0) return w;
  const out = new Float64Array(w.length);
  for (let i = 0; i < w.length; i++) out[i] = w[i] / norm;
  return out;
}

// One scratch vector per module: scorePlacement is called ~40x per decision and
// its features are consumed immediately.
const scratchFeatures = new Float64Array(FEATURE_COUNT);

export function scorePlacement(game, placement, weights, reuse = false) {
  const { cells, rows } = placeOnCells(
    game.cells, game.width, game.height, placement.cells, PIECE_ID[placement.name],
  );
  const f = extractFeatures(
    cells, game.width, game.height, placement.cells, rows, reuse ? scratchFeatures : null,
  );
  let score = 0;
  for (let i = 0; i < f.length; i++) score += weights[i] * f[i];
  return { score, cells, rows, features: f };
}

/**
 * Pick the best placement for the active piece.
 *
 * @param {object} opts
 * @param {boolean} opts.useHold also consider swapping to the held/next piece.
 * @param {number}  opts.lookahead 0 = this piece alone; 1 = also play the next
 *        piece greedily. Depth 1 costs ~30x more work.
 */
export function choosePlacement(game, weights, opts = {}) {
  const { useHold = true, lookahead = 0 } = opts;
  const placements = game.legalPlacements({ withHold: useHold });
  if (placements.length === 0) return null;

  let best = null;
  let bestScore = -Infinity;

  for (const placement of placements) {
    // A piece that comes to rest entirely above the playfield is a lock-out.
    if (placement.cells.every(([, y]) => y < 0)) continue;

    let total = scorePlacement(game, placement, weights, true).score;

    if (lookahead > 0) {
      const after = game.clone();
      after.applyPlacement(placement);
      if (after.over) {
        total -= 1e6;
      } else {
        const reply = chooseBestScore(after, weights, useHold);
        total += reply;
      }
    }

    if (total > bestScore) {
      bestScore = total;
      best = placement;
    }
  }
  return best;
}

function chooseBestScore(game, weights, useHold) {
  let bestScore = -Infinity;
  for (const placement of game.legalPlacements({ withHold: useHold })) {
    if (placement.cells.every(([, y]) => y < 0)) continue;
    const { score } = scorePlacement(game, placement, weights, true);
    if (score > bestScore) bestScore = score;
  }
  return bestScore === -Infinity ? -1e6 : bestScore;
}
