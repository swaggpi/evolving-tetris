import { Tetris } from '../src/engine.js';

/**
 * A game with a known board and a known active piece.
 * `rows` are strings: '.' is empty, any other character is a filled cell.
 */
export function makeGame(rows, { active = 'T', rot = 0, x = 3, y = 0, seed = 1 } = {}) {
  const game = new Tetris({ seed });
  const height = game.height;
  const offset = height - rows.length;
  for (let r = 0; r < rows.length; r++) {
    for (let c = 0; c < game.width; c++) {
      game.board[offset + r][c] = rows[r][c] === '.' ? 0 : 1;
    }
  }
  game.active = { name: active, rot, x, y };
  return game;
}

export const render = (game) =>
  game.board.map((row) => row.map((c) => (c ? '#' : '.')).join('')).join('\n');

/**
 * The next n pieces. The board is wiped after every lock so the stack can never
 * top out and truncate the sequence being sampled.
 */
export const pieceSequence = (game, n) => {
  const seen = [];
  for (let i = 0; i < n; i++) {
    seen.push(game.active.name);
    game.hardDrop();
    for (const row of game.board) row.fill(0);
  }
  return seen;
};
