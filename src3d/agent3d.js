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

/** Apply a placement to a copy of the well and reduce it to features. */
export function scorePlacement3D(game, placement, weights) {
  const { width, depth, height } = game;
  const area = width * depth;
  const cells = game.cells.slice();
  const id = PIECE_BY_NAME[placement.name].id;
  for (const [x, y, z] of placement.cells) cells[(z * depth + y) * width + x] = id;

  const planes = [];
  for (let z = 0; z < height; z++) {
    let full = true;
    for (let i = z * area; i < (z + 1) * area; i++) {
      if (cells[i] === 0) { full = false; break; }
    }
    if (full) planes.push(z);
  }
  if (planes.length) {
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
