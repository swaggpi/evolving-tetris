// Piece definitions and SRS rotation data. Pure data + helpers, no state.

/** Piece ids are 1..7 so that 0 can mean "empty cell" on the board. */
export const PIECE_NAMES = ['I', 'J', 'L', 'O', 'S', 'T', 'Z'];
export const PIECE_ID = Object.fromEntries(PIECE_NAMES.map((n, i) => [n, i + 1]));

/** Spawn matrices, exactly as in the SRS guideline. 1 = filled. */
const MATRICES = {
  I: [[0, 0, 0, 0], [1, 1, 1, 1], [0, 0, 0, 0], [0, 0, 0, 0]],
  J: [[1, 0, 0], [1, 1, 1], [0, 0, 0]],
  L: [[0, 0, 1], [1, 1, 1], [0, 0, 0]],
  O: [[1, 1], [1, 1]],
  S: [[0, 1, 1], [1, 1, 0], [0, 0, 0]],
  T: [[0, 1, 0], [1, 1, 1], [0, 0, 0]],
  Z: [[1, 1, 0], [0, 1, 1], [0, 0, 0]],
};

const rotateCW = (m) => m.map((row, r) => row.map((_, c) => m[m.length - 1 - c][r]));

const cellsOf = (m) => {
  const cells = [];
  for (let r = 0; r < m.length; r++) {
    for (let c = 0; c < m[r].length; c++) if (m[r][c]) cells.push([c, r]);
  }
  return cells;
};

/**
 * CELLS[name][rotation] -> array of [dx, dy] offsets, dy growing downwards.
 * Rotations are 0 = spawn, 1 = right (CW), 2 = 180, 3 = left (CCW).
 */
export const CELLS = {};
/** SPAWN_Y[name]: y offset that puts the piece's topmost filled row on board row 0. */
export const SPAWN_Y = {};
/** SPAWN_X[name]: guideline spawn column of the matrix's left edge. */
export const SPAWN_X = {};

for (const name of PIECE_NAMES) {
  let m = MATRICES[name];
  CELLS[name] = [];
  for (let rot = 0; rot < 4; rot++) {
    CELLS[name].push(cellsOf(m));
    m = rotateCW(m);
  }
  SPAWN_Y[name] = -Math.min(...CELLS[name][0].map(([, dy]) => dy)) || 0;
  SPAWN_X[name] = name === 'O' ? 4 : 3;
}

// SRS wall kicks. Offsets are stored with dy already flipped to "down is +".
const JLSTZ_KICKS = {
  '0>1': [[0, 0], [-1, 0], [-1, -1], [0, 2], [-1, 2]],
  '1>0': [[0, 0], [1, 0], [1, 1], [0, -2], [1, -2]],
  '1>2': [[0, 0], [1, 0], [1, 1], [0, -2], [1, -2]],
  '2>1': [[0, 0], [-1, 0], [-1, -1], [0, 2], [-1, 2]],
  '2>3': [[0, 0], [1, 0], [1, -1], [0, 2], [1, 2]],
  '3>2': [[0, 0], [-1, 0], [-1, 1], [0, -2], [-1, -2]],
  '3>0': [[0, 0], [-1, 0], [-1, 1], [0, -2], [-1, -2]],
  '0>3': [[0, 0], [1, 0], [1, -1], [0, 2], [1, 2]],
};

const I_KICKS = {
  '0>1': [[0, 0], [-2, 0], [1, 0], [-2, 1], [1, -2]],
  '1>0': [[0, 0], [2, 0], [-1, 0], [2, -1], [-1, 2]],
  '1>2': [[0, 0], [-1, 0], [2, 0], [-1, -2], [2, 1]],
  '2>1': [[0, 0], [1, 0], [-2, 0], [1, 2], [-2, -1]],
  '2>3': [[0, 0], [2, 0], [-1, 0], [2, -1], [-1, 2]],
  '3>2': [[0, 0], [-2, 0], [1, 0], [-2, 1], [1, -2]],
  '3>0': [[0, 0], [1, 0], [-2, 0], [1, 2], [-2, -1]],
  '0>3': [[0, 0], [-1, 0], [2, 0], [-1, -2], [2, 1]],
};

/** Candidate [dx, dy] offsets to try, in order, when rotating from -> to. */
export function kicks(name, from, to) {
  if (name === 'O') return [[0, 0]];
  const table = name === 'I' ? I_KICKS : JLSTZ_KICKS;
  return table[`${from}>${to}`] ?? [[0, 0]];
}
