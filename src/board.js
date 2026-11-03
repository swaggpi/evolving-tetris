// Board storage and mechanics. The board is a flat Uint8Array of width*height
// cells (0 = empty, 1-7 = piece id). Flat beats an array of rows here because
// the AI copies and scans whole boards tens of thousands of times a second: a
// copy becomes one memcpy and a scan becomes one linear pass.

export const createCells = (width, height) => new Uint8Array(width * height);

/** Write piece cells in place. Cells above the playfield (y < 0) are dropped. */
export function writeCells(cells, width, pieceCells, id) {
  for (let i = 0; i < pieceCells.length; i++) {
    const y = pieceCells[i][1];
    if (y >= 0) cells[y * width + pieceCells[i][0]] = id;
  }
}

/**
 * Remove every full row in place, collapsing what is above it downwards.
 * @returns {number[]} cleared row indices, as numbered before the collapse.
 */
export function clearFullRows(cells, width, height) {
  const rows = [];
  for (let y = 0; y < height; y++) {
    const o = y * width;
    let full = true;
    for (let x = 0; x < width; x++) {
      if (cells[o + x] === 0) { full = false; break; }
    }
    if (full) rows.push(y);
  }
  if (rows.length === 0) return rows;

  // Compact survivors downwards, then blank whatever is left at the top.
  let write = height - 1;
  let nextCleared = rows.length - 1;
  for (let y = height - 1; y >= 0; y--) {
    if (nextCleared >= 0 && rows[nextCleared] === y) { nextCleared -= 1; continue; }
    if (write !== y) cells.copyWithin(write * width, y * width, (y + 1) * width);
    write -= 1;
  }
  cells.fill(0, 0, (write + 1) * width);
  return rows;
}

/** Non-mutating variant, for scoring a candidate placement. */
export function placeOnCells(cells, width, height, pieceCells, id) {
  const next = cells.slice();
  writeCells(next, width, pieceCells, id);
  return { cells: next, rows: clearFullRows(next, width, height) };
}

/** Array-of-rows view, for rendering and for readable test assertions. */
export function toRows(cells, width, height) {
  const rows = new Array(height);
  for (let y = 0; y < height; y++) rows[y] = Array.from(cells.subarray(y * width, (y + 1) * width));
  return rows;
}

/** Inverse of toRows, for restoring a serialized board. */
export function fromRows(rows, width, height) {
  const cells = createCells(width, height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) cells[y * width + x] = rows[y][x];
  return cells;
}
