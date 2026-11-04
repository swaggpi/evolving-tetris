// Board features for the 3D well, the direct analogues of the 2D set: how
// high the stack is, how ragged its surface is, how much is buried.

export const FEATURE_NAMES_3D = [
  'landingHeight',
  'erodedCells',
  'surfaceTransitions',
  'verticalTransitions',
  'holes',
  'wells',
  'aggregateHeight',
  'bumpiness',
  'maxHeight',
  'layersCleared',
];

export const GENOME_VERSION_3D = 1;
export const FEATURE_COUNT_3D = FEATURE_NAMES_3D.length;

let scratchHeights = null;

/**
 * @param cells      well AFTER the placement and after any planes cleared
 * @param pieceCells the placed cubes, BEFORE clears
 * @param planes     z indices that cleared
 */
export function extractFeatures3D(cells, width, depth, height, pieceCells, planes, out = null) {
  const columns = width * depth;
  if (!scratchHeights || scratchHeights.length !== columns) scratchHeights = new Int32Array(columns);
  const heights = scratchHeights;

  const at = (x, y, z) => cells[(z * depth + y) * width + x];

  let holes = 0;
  let aggregateHeight = 0;
  let maxHeight = 0;
  let verticalTransitions = 0;

  for (let y = 0; y < depth; y++) {
    for (let x = 0; x < width; x++) {
      let top = height;
      let filledBelowTop = 0;
      let prev = 0; // above the stack is empty
      for (let z = 0; z < height; z++) {
        const occupied = at(x, y, z) !== 0 ? 1 : 0;
        if (occupied !== prev) verticalTransitions += 1;
        prev = occupied;
        if (occupied) {
          if (top === height) top = z;
          filledBelowTop += 1;
        }
      }
      if (prev === 0) verticalTransitions += 1; // the floor counts as solid
      const h = height - top;
      heights[y * width + x] = h;
      aggregateHeight += h;
      if (h > maxHeight) maxHeight = h;
      holes += h - filledBelowTop;
    }
  }

  // Surface transitions: filled/empty flips scanning each row and each column
  // of every layer, with the walls counted as solid. The 3D stand-in for 2D
  // row transitions, and what punishes a jagged stack.
  //
  // Layers above the stack are empty, and an empty layer always contributes
  // the same count — one flip in and one out of every row and column. Adding
  // those arithmetically instead of scanning them is what keeps a tall well
  // affordable: the agent scores a thousand candidates per piece, and early
  // on almost the whole volume is air.
  const topZ = height - maxHeight;
  let surfaceTransitions = topZ * 2 * (width + depth);
  for (let z = topZ; z < height; z++) {
    for (let y = 0; y < depth; y++) {
      let prev = 1;
      for (let x = 0; x < width; x++) {
        const cur = at(x, y, z) !== 0 ? 1 : 0;
        if (cur !== prev) surfaceTransitions += 1;
        prev = cur;
      }
      if (prev === 0) surfaceTransitions += 1;
    }
    for (let x = 0; x < width; x++) {
      let prev = 1;
      for (let y = 0; y < depth; y++) {
        const cur = at(x, y, z) !== 0 ? 1 : 0;
        if (cur !== prev) surfaceTransitions += 1;
        prev = cur;
      }
      if (prev === 0) surfaceTransitions += 1;
    }
  }

  // A well is a column sunk below all four of its neighbours; depth n costs
  // 1+2+..+n because only a tall thin piece can reach the bottom of a deep one.
  let wells = 0;
  let bumpiness = 0;
  for (let y = 0; y < depth; y++) {
    for (let x = 0; x < width; x++) {
      const h = heights[y * width + x];
      if (x + 1 < width) bumpiness += Math.abs(h - heights[y * width + x + 1]);
      if (y + 1 < depth) bumpiness += Math.abs(h - heights[(y + 1) * width + x]);

      const neighbours = [];
      if (x > 0) neighbours.push(heights[y * width + x - 1]);
      if (x + 1 < width) neighbours.push(heights[y * width + x + 1]);
      if (y > 0) neighbours.push(heights[(y - 1) * width + x]);
      if (y + 1 < depth) neighbours.push(heights[(y + 1) * width + x]);
      const lowest = Math.min(...neighbours);
      if (lowest > h) {
        const d = lowest - h;
        wells += (d * (d + 1)) / 2;
      }
    }
  }

  let minZ = Infinity;
  let maxZ = -Infinity;
  let cleared = 0;
  for (const [, , z] of pieceCells) {
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
    if (planes.includes(z)) cleared += 1;
  }

  const f = out ?? new Float64Array(FEATURE_COUNT_3D);
  f[0] = height - (minZ + maxZ) / 2;
  f[1] = planes.length * cleared;
  f[2] = surfaceTransitions;
  f[3] = verticalTransitions;
  f[4] = holes;
  f[5] = wells;
  f[6] = aggregateHeight;
  f[7] = bumpiness;
  f[8] = maxHeight;
  f[9] = planes.length;
  return f;
}
