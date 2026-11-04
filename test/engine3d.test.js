import test from 'node:test';
import assert from 'node:assert/strict';
import { Tetris3D } from '../src3d/engine3d.js';
import { PIECE_BY_NAME, PIECES_3D, ROTATIONS, orientationsOf, polycubes } from '../src3d/pieces3d.js';

/** Fill a plane except for the given columns, so a placement can complete it. */
function fillPlane(game, z, holes = []) {
  for (let y = 0; y < game.depth; y++) {
    for (let x = 0; x < game.width; x++) {
      if (holes.some(([hx, hy]) => hx === x && hy === y)) continue;
      game.cells[game.index(x, y, z)] = 1;
    }
  }
}

test('the cube rotation group has exactly 24 members', () => {
  assert.equal(ROTATIONS.length, 24);
});

test('there are exactly eight tetracubes, each of four cubes', () => {
  assert.equal(PIECES_3D.length, 8);
  for (const piece of PIECES_3D) {
    assert.equal(piece.cells.length, 4, `${piece.name} is not four cubes`);
    assert.ok(piece.orientations.length <= 24);
    assert.ok(piece.orientations.length >= 1);
  }
  assert.equal(polycubes(4).length, 8, 'growing polycubes must agree');
});

test('every orientation of a piece is a rearrangement of the same four cubes', () => {
  for (const piece of PIECES_3D) {
    for (const orientation of piece.orientations) {
      assert.equal(orientation.length, 4);
      assert.deepEqual(orientationsOf(orientation).length, piece.orientations.length,
        `${piece.name} changed shape under rotation`);
    }
  }
});

test('a full plane clears and everything above it drops', () => {
  const game = new Tetris3D({ seed: 1 });
  const floor = game.height - 1;

  // Leave exactly the footprint of a flat I piece open, so dropping one in
  // completes the plane. Deriving the holes from the piece beats guessing at
  // its shape.
  const piece = PIECE_BY_NAME.I.orientations[0];
  const footprint = piece.map(([dx, dy]) => [dx, dy]);
  fillPlane(game, floor, footprint);
  game.cells[game.index(9, 9, floor - 1)] = 2; // a cube riding above the plane

  game.active = { name: 'I', rot: 0, x: 0, y: 0, z: 0 };
  game.active.z = game.ghostZ();
  const result = game.lock();

  assert.equal(result.layers, 1, 'the completed plane must clear');
  assert.equal(game.cells[game.index(9, 9, floor)], 2, 'the cube above must fall one level');
});

test('a combo builds over consecutive clears and breaks on a placement that clears nothing', () => {
  const game = new Tetris3D({ seed: 1 });
  assert.equal(game.combo, -1, 'a fresh game has no chain');

  assert.equal(game._applyScore(1), 400, 'the first clear pays no combo bonus');
  assert.equal(game.combo, 0);
  assert.equal(game._applyScore(1), 600, 'the second adds one combo step');
  assert.equal(game._applyScore(1), 800, 'and the third adds two');

  assert.equal(game._applyScore(0), 0);
  assert.equal(game.combo, -1, 'a placement that clears nothing breaks the chain');
  assert.equal(game._applyScore(1), 400, 'so the next clear starts again');
});

test('back-to-back pays half as much again, and only for difficult clears', () => {
  const game = new Tetris3D({ seed: 1 });

  assert.equal(game._applyScore(2), 1200, 'the first double has nothing to follow');
  assert.equal(game.backToBack, true);
  // 1200 * 1.5 for the back-to-back, plus one combo step.
  assert.equal(game._applyScore(2), 2000);

  // A single layer is not difficult: it takes the bonus away again.
  game._applyScore(1);
  assert.equal(game.backToBack, false, 'an easy clear ends the chain of difficult ones');
  assert.equal(game._applyScore(2), 1200 + 200 * 3, 'so the next double is unmultiplied');
});

test('the combo bonus scales with the level', () => {
  const game = new Tetris3D({ seed: 1 });
  game.level = 3;
  assert.equal(game._applyScore(1), 1200, '400 x level');
  assert.equal(game._applyScore(1), 1200 + 200 * 3, 'plus one combo step, also x level');
});

test('scoring state survives a clone', () => {
  const game = new Tetris3D({ seed: 2 });
  game._applyScore(2);
  game._applyScore(2);
  const copy = game.clone();
  assert.equal(copy.combo, game.combo);
  assert.equal(copy.backToBack, game.backToBack);
  assert.equal(copy.score, game.score);
});

test('a game reports its combo and back-to-back state', () => {
  const game = new Tetris3D({ seed: 3 });
  game._applyScore(2);
  const state = game.getState();
  assert.equal(state.combo, 0);
  assert.equal(state.backToBack, true);
});
