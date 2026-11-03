// Board mechanics shared by the engine (which owns and mutates a game board)
// and the feature extractor (which scores a throwaway candidate board). The
// row-clearing rule lives here once; only the copying differs between them.

/**
 * Remove every full row in place, collapsing the rows above it down.
 * @returns {number[]} indices of the cleared rows, as numbered before collapse.
 */
export function clearFullRows(board, width, height) {
  const rows = [];
  for (let y = 0; y < height; y++) {
    let full = true;
    for (let x = 0; x < width; x++) {
      if (board[y][x] === 0) { full = false; break; }
    }
    if (full) rows.push(y);
  }
  for (const y of rows) {
    board.splice(y, 1);
    board.unshift(new Array(width).fill(0));
  }
  return rows;
}

/** Write cells into a board in place. Cells above the playfield are dropped. */
export function writeCells(board, cells, id) {
  for (const [x, y] of cells) if (y >= 0) board[y][x] = id;
}

/**
 * Non-mutating variant for scoring a candidate placement.
 * @returns {{board: number[][], rows: number[]}}
 */
export function placeOnBoard(board, width, height, cells, id) {
  const next = board.map((row) => row.slice());
  writeCells(next, cells, id);
  return { board: next, rows: clearFullRows(next, width, height) };
}
