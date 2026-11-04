// The 3D player: the same idea as the 2D agent, scoring every placement the
// piece can reach and taking the best.

import { FEATURE_COUNT_3D, extractFeatures3D } from './features3d.js';
import { PIECE_BY_NAME } from './pieces3d.js';

export function randomWeights3D(rand = Math.random) {
  const w = new Float64Array(FEATURE_COUNT_3D);
  for (let i = 0; i < FEATURE_COUNT_3D; i++) w[i] = rand() * 2 - 1;
  return normalize3D(w);
}

export function normalize3D(w) {
  let norm = 0;
  for (const v of w) norm += v * v;
  norm = Math.sqrt(norm);
  if (norm === 0) return w;
  const out = new Float64Array(w.length);
  for (let i = 0; i < w.length; i++) out[i] = w[i] / norm;
  return out;
}

const scratch = new Float64Array(FEATURE_COUNT_3D);

/**
 * Score a placement by writing it into the well, reading the features, then
 * putting the well back as it was.
 *
 * Copying the whole volume per candidate is what this avoids: a 10x10x16 well
 * is 1600 cells and the agent scores roughly a thousand candidates a piece.
 * Only a placement that completes a layer needs the slower copy, and those
 * are rare.
 */
export function scorePlacement3D(game, placement, weights) {
  const { width, depth, height } = game;
  const area = width * depth;
  const well = game.cells;
  const id = PIECE_BY_NAME[placement.name].id;

  const written = [];
  for (const [x, y, z] of placement.cells) {
    const i = (z * depth + y) * width + x;
    written.push(i);
    well[i] = id;
  }

  const planes = [];
  for (const [, , z] of placement.cells) {
    if (planes.includes(z)) continue;
    let full = true;
    for (let i = z * area; i < (z + 1) * area; i++) {
      if (well[i] === 0) { full = false; break; }
    }
    if (full) planes.push(z);
  }
  planes.sort((a, b) => a - b);

  let cells = well;
  if (planes.length) {
    cells = well.slice();
    let write = height - 1;
    let next = planes.length - 1;
    for (let z = height - 1; z >= 0; z--) {
      if (next >= 0 && planes[next] === z) { next -= 1; continue; }
      if (write !== z) cells.copyWithin(write * area, z * area, (z + 1) * area);
      write -= 1;
    }
    cells.fill(0, 0, (write + 1) * area);
  }

  const f = extractFeatures3D(cells, width, depth, height, placement.cells, planes, scratch);

  for (const i of written) well[i] = 0;

  let score = 0;
  for (let i = 0; i < f.length; i++) score += weights[i] * f[i];
  return score;
}

export function choosePlacement3D(game, weights) {
  const placements = game.legalPlacements();
  let best = null;
  let bestScore = -Infinity;
  for (const placement of placements) {
    const score = scorePlacement3D(game, placement, weights);
    if (score > bestScore) { bestScore = score; best = placement; }
  }
  return best;
}

/**
 * Score a piece's placements a few at a time instead of all at once.
 *
 * A 10x10 well offers around a thousand placements, and scoring them in one
 * call blocks for long enough to drop frames — measured at up to 200ms, which
 * is what made the 3D view stutter while the average stayed at 60fps. The
 * caller spends a budget per frame and places the piece once the scan is
 * finished. The well must not change while a scan is open, which is true
 * because the piece only lands when it closes.
 */
export function createChooser3D(game, weights) {
  const placements = game.legalPlacements();
  let index = 0;
  let best = null;
  let bestScore = -Infinity;

  return {
    total: placements.length,
    get done() { return index >= placements.length; },
    get progress() { return placements.length === 0 ? 1 : index / placements.length; },
    /** Score up to `budget` more placements. Returns the pick once finished. */
    advance(budget) {
      const end = Math.min(placements.length, index + budget);
      for (; index < end; index++) {
        const score = scorePlacement3D(game, placements[index], weights);
        if (score > bestScore) { bestScore = score; best = placements[index]; }
      }
      return index >= placements.length ? best : null;
    },

    /**
     * Score up to `fraction` of the way through the list, so the caller can
     * pace a decision against the clock and land every piece at the same
     * interval however many placements this particular piece happens to
     * have. Piece counts swing from a few hundred to a thousand, which is
     * what made pieces drop at visibly irregular times.
     */
    advanceTo(fraction) {
      const target = Math.min(placements.length, Math.ceil(fraction * placements.length));
      for (; index < target; index++) {
        const score = scorePlacement3D(game, placements[index], weights);
        if (score > bestScore) { bestScore = score; best = placements[index]; }
      }
      return index >= placements.length ? best : null;
    },

    /**
     * Score for about `ms` milliseconds. A time budget rather than a count,
     * because the same number of placements costs very different amounts on
     * a phone and on a desktop, and what has to stay constant is the frame.
     */
    advanceFor(ms) {
      const deadline = performance.now() + ms;
      while (index < placements.length) {
        // Check the clock every sixteen rather than every one: reading it is
        // not free, and sixteen placements is well under a millisecond.
        const end = Math.min(placements.length, index + 16);
        for (; index < end; index++) {
          const score = scorePlacement3D(game, placements[index], weights);
          if (score > bestScore) { bestScore = score; best = placements[index]; }
        }
        if (performance.now() >= deadline) break;
      }
      return index >= placements.length ? best : null;
    },
  };
}
