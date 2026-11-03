// Board features the genome weights. Pure functions over a flat Uint8Array, so
// scoring a candidate placement costs no game clone, queue work or RNG draw.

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

export const GENOME_VERSION = 2;
export const FEATURE_COUNT = FEATURE_NAMES.length;

// Scratch buffers reused across calls. Feature extraction is single-threaded
// within a worker and never re-entered, so allocating per call is pure waste.
let scratchTops = null;
let scratchHeights = null;

/**
 * @param cells      board AFTER the placement and after line clears
 * @param pieceCells the placed piece's absolute cells, BEFORE clears
 * @param rows       indices of the rows that cleared
 */
export function extractFeatures(cells, width, height, pieceCells, rows, out = null) {
  if (!scratchTops || scratchTops.length !== width) {
    scratchTops = new Int32Array(width);
    scratchHeights = new Int32Array(width);
  }
  const tops = scratchTops;
  const heights = scratchHeights;
  tops.fill(height);

  let rowTransitions = 0;
  let columnTransitions = 0;
  let holes = 0;
  let aggregateHeight = 0;
  let maxHeight = 0;
  let bumpiness = 0;
  let cumulativeWells = 0;

  // Rows: one pass, counting filled<->empty flips with both walls filled.
  for (let y = 0; y < height; y++) {
    const o = y * width;
    let prev = 1;
    for (let x = 0; x < width; x++) {
      const cur = cells[o + x] !== 0 ? 1 : 0;
      if (cur !== prev) rowTransitions += 1;
      prev = cur;
      // First filled cell seen in this column is its top.
      if (cur === 1 && tops[x] === height) tops[x] = y;
    }
    if (prev === 0) rowTransitions += 1;
  }

  // Columns: above the stack is empty, below the floor is filled. Holes are
  // the empty cells below a column's top, counted in the same pass.
  for (let x = 0; x < width; x++) {
    let prev = 0;
    const top = tops[x];
    for (let y = 0; y < height; y++) {
      const cur = cells[y * width + x] !== 0 ? 1 : 0;
      if (cur !== prev) columnTransitions += 1;
      if (cur === 0 && y > top) holes += 1;
      prev = cur;
    }
    if (prev === 0) columnTransitions += 1;

    const h = height - top;
    heights[x] = h;
    aggregateHeight += h;
    if (h > maxHeight) maxHeight = h;
  }

  for (let x = 0; x < width - 1; x++) bumpiness += Math.abs(heights[x] - heights[x + 1]);

  // Wells: a gap with filled neighbours. Depth n costs 1+2+..+n, because only
  // an I piece reaches the bottom of a deep one.
  for (let x = 0; x < width; x++) {
    for (let y = 0; y < height; y++) {
      if (cells[y * width + x] !== 0) continue;
      const leftFilled = x === 0 || cells[y * width + x - 1] !== 0;
      const rightFilled = x === width - 1 || cells[y * width + x + 1] !== 0;
      if (!leftFilled || !rightFilled) continue;
      let depth = 0;
      for (let k = y; k < height && cells[k * width + x] === 0; k++) depth += 1;
      cumulativeWells += (depth * (depth + 1)) / 2;
      break; // only the topmost well in a column counts, once
    }
  }

  // Midpoint of the placed piece above the floor, before anything collapsed.
  let minY = Infinity;
  let maxY = -Infinity;
  let pieceCellsCleared = 0;
  for (let i = 0; i < pieceCells.length; i++) {
    const y = pieceCells[i][1];
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    for (let r = 0; r < rows.length; r++) if (rows[r] === y) { pieceCellsCleared += 1; break; }
  }

  const f = out ?? new Float64Array(FEATURE_COUNT);
  f[0] = height - (minY + maxY) / 2;
  f[1] = rows.length * pieceCellsCleared;
  f[2] = rowTransitions;
  f[3] = columnTransitions;
  f[4] = holes;
  f[5] = cumulativeWells;
  f[6] = aggregateHeight;
  f[7] = bumpiness;
  f[8] = maxHeight;
  f[9] = rows.length;
  return f;
}
