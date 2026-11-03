// Board features the genome weights. Pure functions over a plain board array,
// so scoring a candidate placement costs no game clone, queue work or RNG draw.

/**
 * One genome weight per entry, in this order. Reordering invalidates saved
 * genomes, which is what GENOME_VERSION guards.
 */
export const FEATURE_NAMES = [
  'landingHeight',
  'erodedPieceCells',
  'rowTransitions',
  'columnTransitions',
  'holes',
  'cumulativeWells',
  'aggregateHeight',
  'bumpiness',
  'maxHeight',
  'linesCleared',
];

export const GENOME_VERSION = 1;
export const FEATURE_COUNT = FEATURE_NAMES.length;

/** Per-column index of the topmost filled cell, or `height` when empty. */
export function columnTops(board, width, height) {
  const tops = new Array(width).fill(height);
  for (let x = 0; x < width; x++) {
    for (let y = 0; y < height; y++) {
      if (board[y][x] !== 0) { tops[x] = y; break; }
    }
  }
  return tops;
}

/**
 * @param board board AFTER the placement and after line clears
 * @param cells the placed piece's absolute cells, BEFORE clears
 * @param rows  indices of the rows that cleared
 */
export function extractFeatures(board, width, height, cells, rows) {
  const tops = columnTops(board, width, height);

  // Midpoint of the placed piece above the floor, before anything collapsed.
  const ys = cells.map(([, y]) => y);
  const landingHeight = height - (Math.min(...ys) + Math.max(...ys)) / 2;

  const cleared = rows.length;
  const rowSet = new Set(rows);
  const pieceCellsCleared = cells.reduce((n, [, y]) => n + (rowSet.has(y) ? 1 : 0), 0);
  const erodedPieceCells = cleared * pieceCellsCleared;

  // Filled<->empty flips, counting walls and floor as filled: how ragged the
  // stack is.
  let rowTransitions = 0;
  for (let y = 0; y < height; y++) {
    let prev = 1;
    for (let x = 0; x < width; x++) {
      const cur = board[y][x] !== 0 ? 1 : 0;
      if (cur !== prev) rowTransitions += 1;
      prev = cur;
    }
    if (prev === 0) rowTransitions += 1;
  }

  let columnTransitions = 0;
  for (let x = 0; x < width; x++) {
    let prev = 1;
    for (let y = 0; y < height; y++) {
      const cur = board[y][x] !== 0 ? 1 : 0;
      if (cur !== prev) columnTransitions += 1;
      prev = cur;
    }
    if (prev === 0) columnTransitions += 1;
  }

  let holes = 0;
  for (let x = 0; x < width; x++) {
    for (let y = tops[x] + 1; y < height; y++) {
      if (board[y][x] === 0) holes += 1;
    }
  }

  // Gap with filled neighbours. Depth n costs 1+2+..+n: only an I reaches the
  // bottom of a deep one.
  let cumulativeWells = 0;
  for (let x = 0; x < width; x++) {
    for (let y = 0; y < height; y++) {
      if (board[y][x] !== 0) continue;
      const leftFilled = x === 0 || board[y][x - 1] !== 0;
      const rightFilled = x === width - 1 || board[y][x + 1] !== 0;
      if (!leftFilled || !rightFilled) continue;
      let depth = 0;
      for (let k = y; k < height && board[k][x] === 0; k++) depth += 1;
      cumulativeWells += (depth * (depth + 1)) / 2;
      break; // only the topmost well in a column counts, once
    }
  }

  let aggregateHeight = 0;
  let maxHeight = 0;
  const heights = new Array(width);
  for (let x = 0; x < width; x++) {
    heights[x] = height - tops[x];
    aggregateHeight += heights[x];
    if (heights[x] > maxHeight) maxHeight = heights[x];
  }

  let bumpiness = 0;
  for (let x = 0; x < width - 1; x++) bumpiness += Math.abs(heights[x] - heights[x + 1]);

  return Float64Array.from([
    landingHeight,
    erodedPieceCells,
    rowTransitions,
    columnTransitions,
    holes,
    cumulativeWells,
    aggregateHeight,
    bumpiness,
    maxHeight,
    cleared,
  ]);
}
