import test from 'node:test';
import assert from 'node:assert/strict';
import { FEATURE_NAMES, extractFeatures } from '../src/features.js';
import { placeOnCells, toRows } from '../src/board.js';
import { makeGame } from './helpers.js';

const featureOf = (cells, width, height, pieceCells, rows, name) =>
  extractFeatures(cells, width, height, pieceCells, rows)[FEATURE_NAMES.indexOf(name)];

test('placeOnCells clears full rows and drops everything above them', () => {
  const game = makeGame(['...#......', '.#########']);
  const { cells, rows } = placeOnCells(game.cells, game.width, game.height, [[0, 19]], 1);
  const board = toRows(cells, game.width, game.height);
  assert.deepEqual(rows, [19]);
  // The lone cell that was on row 18 must now rest on the floor.
  assert.equal(board[19][3], 1, 'row above a clear should fall by one');
  assert.equal(board[18].every((c) => c === 0), true);
});

test('placeOnCells does not mutate the board it was given', () => {
  const game = makeGame(['..........']);
  const snapshot = game.cells.join();
  placeOnCells(game.cells, game.width, game.height, [[0, 19], [1, 19]], 1);
  assert.equal(game.cells.join(), snapshot);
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
  assert.equal(featureOf(game.cells, 10, 20, [[9, 19]], [], 'holes'), 2);
  assert.equal(featureOf(open.cells, 10, 20, [[9, 19]], [], 'holes'), 0);
});

test('heights are measured from the topmost filled cell, not from filled count', () => {
  // Column 0 is two tall with a cell at each row; column 2 is one tall. An
  // empty column contributes nothing.
  const game = makeGame(['#.........', '#.#.......']);
  assert.equal(featureOf(game.cells, 10, 20, [[0, 18]], [], 'aggregateHeight'), 3);
  assert.equal(featureOf(game.cells, 10, 20, [[0, 18]], [], 'maxHeight'), 2);

  // A column whose top cell floats above a gap is still as tall as its top.
  const floating = makeGame(['#.........', '..........', '..........']);
  assert.equal(featureOf(floating.cells, 10, 20, [[9, 19]], [], 'maxHeight'), 3);
  assert.equal(featureOf(floating.cells, 10, 20, [[9, 19]], [], 'holes'), 2);
});

test('bumpiness measures the surface, and a flat floor is perfectly smooth', () => {
  const flat = makeGame(['##########']);
  const jagged = makeGame(['#.#.#.#.#.', '##########']);
  assert.equal(featureOf(flat.cells, 10, 20, [[0, 19]], [], 'bumpiness'), 0);
  assert.ok(featureOf(jagged.cells, 10, 20, [[0, 19]], [], 'bumpiness') >= 9);
});

test('a deep well costs more than a shallow one, superlinearly', () => {
  const shallow = makeGame(['#.#.......']);
  const deep = makeGame(['#.#.......', '#.#.......', '#.#.......']);
  const a = featureOf(shallow.cells, 10, 20, [[9, 19]], [], 'cumulativeWells');
  const b = featureOf(deep.cells, 10, 20, [[9, 19]], [], 'cumulativeWells');
  assert.ok(b > a * 2, `depth 3 well (${b}) should cost well over twice a depth 1 well (${a})`);
});

test('erodedPieceCells rewards clearing lines with fewer of your own cells', () => {
  const board = makeGame([]).cells;
  const cells = [[0, 19], [1, 19], [2, 19], [3, 19]];
  const none = featureOf(board, 10, 20, cells, [], 'erodedPieceCells');
  const cleared = featureOf(board, 10, 20, cells, [19], 'erodedPieceCells');
  assert.equal(none, 0);
  assert.equal(cleared, 4, '1 line x 4 piece cells in it');
});

test('landingHeight grows as a piece comes to rest higher up', () => {
  const board = makeGame([]).cells;
  const low = featureOf(board, 10, 20, [[0, 19], [1, 19]], [], 'landingHeight');
  const high = featureOf(board, 10, 20, [[0, 5], [1, 5]], [], 'landingHeight');
  assert.ok(high > low);
});
