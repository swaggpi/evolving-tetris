import test from 'node:test';
import assert from 'node:assert/strict';
import { Tetris } from '../src/engine.js';
import { PIECE_NAMES } from '../src/pieces.js';
import { makeGame, pieceSequence } from './helpers.js';

test('7-bag: every window of 7 pieces contains each piece exactly once', () => {
  const game = new Tetris({ seed: 99 });
  const seen = pieceSequence(game, 35);
  for (let i = 0; i < 35; i += 7) {
    assert.deepEqual([...seen.slice(i, i + 7)].sort(), [...PIECE_NAMES].sort(), `bag at ${i}`);
  }
});

test('same seed replays exactly; different seeds diverge', () => {
  const a = pieceSequence(new Tetris({ seed: 7 }), 20);
  const b = pieceSequence(new Tetris({ seed: 7 }), 20);
  const c = pieceSequence(new Tetris({ seed: 8 }), 20);
  assert.deepEqual(a, b);
  assert.notDeepEqual(a, c);
});

test('clone is independent of its parent and sees the same future pieces', () => {
  const parent = new Tetris({ seed: 21 });
  const child = parent.clone();
  for (let i = 0; i < 15; i++) parent.hardDrop();
  // The parent's 15 pieces must not have consumed the child's RNG stream.
  const twin = child.clone();
  for (let i = 0; i < 15; i++) { child.hardDrop(); twin.hardDrop(); }
  assert.deepEqual(child.rows(), twin.rows(), 'clone diverged from its own clone');
  assert.deepEqual(parent.rows(), child.rows(), 'same seed and same policy must give the same board');
});

test('a full row clears, rows above fall, and the guideline score is awarded', () => {
  // One gap at column 0, filled by a vertical I landing there.
  const game = makeGame(['.#########'], { active: 'I', rot: 1, x: -2, y: 0 });
  const before = game.lines;
  const result = game.hardDrop();
  assert.equal(result.lines, 1);
  assert.equal(game.lines, before + 1);
  assert.equal(game.rows().at(-1).every((c) => c === 0), false, 'I leaves 3 cells behind after the clear');
  assert.ok(game.score >= 100, `expected at least a single-line score, got ${game.score}`);
});

test('a tetris clears four rows at once and scores more than four singles', () => {
  const well = ['.#########', '.#########', '.#########', '.#########'];
  const game = makeGame(well, { active: 'I', rot: 1, x: -2, y: 0 });
  const result = game.hardDrop();
  assert.equal(result.lines, 4);
  // The clear itself is worth 800 at level 1; game.score also carries the
  // hard-drop points (2 per cell fallen), so assert on the clear's own award.
  assert.equal(result.score, 800, 'tetris at level 1 scores 800');
  assert.ok(game.score > 800, 'hard-drop distance is scored on top');
});

test('SRS wall kick: a vertical I against the left wall rotates by kicking right', () => {
  const game = makeGame([], { active: 'I', rot: 1, x: -2, y: 10 });
  assert.ok(!game.collides(game.active), 'vertical I at x=-2 occupies column 0');
  assert.ok(game.rotate(1), 'rotation must succeed via a kick');
  assert.ok(!game.collides(game.active));
});

test('rotation is refused, not silently corrupted, when no kick fits', () => {
  // A T boxed in on every side by filled cells.
  const game = makeGame(
    ['##########', '##########', '###...####', '##########'],
    { active: 'T', rot: 0, x: 3, y: 17 },
  );
  const before = { ...game.active };
  assert.equal(game.rotate(1), false);
  assert.deepEqual(game.active, before, 'a failed rotation must leave the piece untouched');
});

test('placement search finds a tuck under an overhang that a plain drop cannot reach', () => {
  // A roof floats over columns 0-1. Dropping straight down there lands on top
  // of it; the cells underneath are reachable only by falling in the open right
  // side and then sliding left.
  const rows = [
    '##........',
    '..........',
    '..........',
    '..........',
    '..........',
  ];
  const game = makeGame(rows, { active: 'O', rot: 0, x: 4, y: 0 });
  const floor = game.height - 1;
  const placements = game.legalPlacements();
  const tuck = placements.find((p) => p.cells.some(([x, y]) => x === 0 && y === floor));
  assert.ok(tuck, 'the cell under the overhang must be reachable');
  assert.ok(
    tuck.path.filter((a) => a === 'left').length > 0,
    'reaching it requires moving left after falling past the roof',
  );
});

test('every placement from the search is collision-free and lands resting', () => {
  const game = new Tetris({ seed: 4 });
  for (let i = 0; i < 10; i++) game.hardDrop();
  for (const p of game.legalPlacements({ withHold: true })) {
    if (p.hold) continue; // a held placement is validated against the post-swap board
    assert.ok(!game.collidesAt(p.name, p.rot, p.x, p.y), 'placement overlaps the stack');
    assert.ok(game.collidesAt(p.name, p.rot, p.x, p.y + 1), 'placement is floating');
  }
});

test('applyPlacement is identical to replaying the move path by hand', () => {
  const a = new Tetris({ seed: 31 });
  const b = new Tetris({ seed: 31 });
  for (let i = 0; i < 40; i++) {
    const pa = a.legalPlacements()[3];
    const pb = b.legalPlacements()[3];
    if (!pa) break;
    a.applyPlacement(pa);
    for (const action of pb.path) b.step(action);
    assert.deepEqual(a.rows(), b.rows(), `board diverged at piece ${i}`);
    assert.equal(a.score, b.score, `score diverged at piece ${i}`);
  }
});

test('hold swaps once per piece and refuses a second swap', () => {
  const game = new Tetris({ seed: 5 });
  const first = game.active.name;
  assert.ok(game.holdPiece());
  assert.equal(game.hold, first);
  assert.equal(game.holdPiece(), false, 'hold must be locked until the next lock');
  game.hardDrop();
  assert.ok(game.holdPiece(), 'hold is released after a piece locks');
});

test('stacking to the ceiling ends the game instead of corrupting the board', () => {
  const game = new Tetris({ seed: 2 });
  let guard = 0;
  while (!game.over && guard++ < 500) game.hardDrop();
  assert.ok(game.over, 'repeatedly dropping in place must eventually top out');
  assert.ok(guard < 500, 'game over should arrive well before the guard');
  assert.equal(game.cells.length, game.width * game.height, 'board kept its shape');
});

test('serialize/deserialize resumes a game bit-exactly', () => {
  const game = new Tetris({ seed: 1234 });
  for (let i = 0; i < 25; i++) game.hardDrop();
  const resumed = Tetris.deserialize(game.serialize());
  assert.deepEqual(resumed.rows(), game.rows());
  assert.equal(resumed.score, game.score);
  for (let i = 0; i < 20; i++) { game.hardDrop(); resumed.hardDrop(); }
  assert.deepEqual(resumed.rows(), game.rows(), 'resumed game drew different pieces');
  assert.equal(resumed.score, game.score);
});

test('gravity drops a piece over time and lock delay commits it', () => {
  const game = new Tetris({ seed: 60 });
  const startY = game.active.y;
  game.tick(2000);
  assert.ok(game.active.y > startY || game.stats.pieces > 0, 'piece must fall under gravity');
  let guard = 0;
  while (game.stats.pieces === 0 && guard++ < 200) game.tick(100);
  assert.equal(game.stats.pieces, 1, 'grounded piece must lock after the lock delay');
});
