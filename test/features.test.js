import test from 'node:test';
import assert from 'node:assert/strict';
import { FEATURE_NAMES, columnTops, extractFeatures } from '../src/features.js';
import { placeOnBoard } from '../src/board.js';
import { makeGame } from './helpers.js';

const featureOf = (board, width, height, cells, rows, name) =>
  extractFeatures(board, width, height, cells, rows)[FEATURE_NAMES.indexOf(name)];

test('placeOnBoard clears full rows and drops everything above them', () => {
  const game = makeGame(['...#......', '.#########']);
  const { board, rows } = placeOnBoard(game.board, game.width, game.height, [[0, 19]], 1);
  assert.deepEqual(rows, [19]);
  // The lone cell that was on row 18 must now rest on the floor.
  assert.equal(board[19][3], 1, 'row above a clear should fall by one');
  assert.equal(board[18].every((c) => c === 0), true);
});

test('placeOnBoard does not mutate the board it was given', () => {
  const game = makeGame(['..........']);
  const snapshot = JSON.stringify(game.board);
  placeOnBoard(game.board, game.width, game.height, [[0, 19], [1, 19]], 1);
  assert.equal(JSON.stringify(game.board), snapshot);
});

test('holes counts covered empty cells, not open surface dips', () => {
  // Column 3 has a filled cell with two empties beneath it: two holes. The
  // step between columns 0 and 1 is open to the sky and is not a hole.
  const game = makeGame([
    '...#......',
    '..........',
    '#.........',
  ]);
  const open = makeGame(['#.........']);
  assert.equal(featureOf(game.board, 10, 20, [[9, 19]], [], 'holes'), 2);
  assert.equal(featureOf(open.board, 10, 20, [[9, 19]], [], 'holes'), 0);
});

test('column heights and aggregate height read from the topmost filled cell', () => {
  const game = makeGame(['#.........', '#.#.......']);
  const tops = columnTops(game.board, game.width, game.height);
  assert.equal(game.height - tops[0], 2, 'column 0 is two tall');
  assert.equal(game.height - tops[2], 1, 'column 2 is one tall');
  assert.equal(game.height - tops[1], 0, 'column 1 is empty');
  assert.equal(featureOf(game.board, 10, 20, [[0, 18]], [], 'aggregateHeight'), 3);
});

test('bumpiness measures the surface, and a flat floor is perfectly smooth', () => {
  const flat = makeGame(['##########']);
  const jagged = makeGame(['#.#.#.#.#.', '##########']);
  assert.equal(featureOf(flat.board, 10, 20, [[0, 19]], [], 'bumpiness'), 0);
  assert.ok(featureOf(jagged.board, 10, 20, [[0, 19]], [], 'bumpiness') >= 9);
});

test('a deep well costs more than a shallow one, superlinearly', () => {
  const shallow = makeGame(['#.#.......']);
  const deep = makeGame(['#.#.......', '#.#.......', '#.#.......']);
  const a = featureOf(shallow.board, 10, 20, [[9, 19]], [], 'cumulativeWells');
  const b = featureOf(deep.board, 10, 20, [[9, 19]], [], 'cumulativeWells');
  assert.ok(b > a * 2, `depth 3 well (${b}) should cost well over twice a depth 1 well (${a})`);
});

test('erodedPieceCells rewards clearing lines with fewer of your own cells', () => {
  const board = makeGame([]).board;
  const cells = [[0, 19], [1, 19], [2, 19], [3, 19]];
  const none = featureOf(board, 10, 20, cells, [], 'erodedPieceCells');
  const cleared = featureOf(board, 10, 20, cells, [19], 'erodedPieceCells');
  assert.equal(none, 0);
  assert.equal(cleared, 4, '1 line x 4 piece cells in it');
});

test('landingHeight grows as a piece comes to rest higher up', () => {
  const board = makeGame([]).board;
  const low = featureOf(board, 10, 20, [[0, 19], [1, 19]], [], 'landingHeight');
  const high = featureOf(board, 10, 20, [[0, 5], [1, 5]], [], 'landingHeight');
  assert.ok(high > low);
});
