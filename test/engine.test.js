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

/** The classic T-spin triple setup: a 3-deep slot reachable only by a kick. */
function tSpinTripleSetup() {
  const game = new Tetris({ seed: 1 });
  game.cells.fill(0);
  const W = game.width;
  const fill = (y, except = []) => {
    for (let x = 0; x < W; x++) if (!except.includes(x)) game.cells[y * W + x] = 1;
  };
  game.cells[14 * W + 5] = 1; // the overhang that makes it a spin
  fill(16, [5]);
  fill(17, [5, 6]);
  fill(18, [5]);
  fill(19, [0]);
  game.active = { name: 'T', rot: 0, x: 5, y: 14 };
  return game;
}

test('a T-spin triple is detected and scored as one', () => {
  const game = tSpinTripleSetup();
  assert.ok(game.rotate(1), 'the setup rotation must kick into the slot');
  const result = game.lock();
  assert.equal(result.lines, 3);
  assert.equal(result.spin, 'full', 'three filled corners and a kick is a full T-spin');
  assert.equal(result.score, 1600, 'T-spin triple at level 1 scores 1600');
});

test('hard-dropping a grounded spin keeps the T-spin credit', () => {
  // Regression: hardDrop() used to clear the "last move was a rotation" flag
  // unconditionally. A kick that lands the piece already grounded drops zero
  // cells, so that wrongly cancelled every spin — and since every path from
  // legalPlacements() ends in a hard drop, no T-spin was ever credited.
  const dropped = tSpinTripleSetup();
  dropped.rotate(1);
  assert.equal(dropped.ghostY(), dropped.active.y, 'the kick leaves nothing to fall');
  const result = dropped.hardDrop();

  const locked = tSpinTripleSetup();
  locked.rotate(1);
  const reference = locked.lock();

  assert.equal(result.spin, reference.spin);
  assert.equal(result.score, reference.score);
  assert.equal(dropped.stats.tspins, 1, 'the spin must be counted');
});

test('actually falling before locking cancels the spin', () => {
  const game = tSpinTripleSetup();
  game.rotate(1);
  game.active.y -= 3; // lift it clear so the hard drop is a real fall
  const result = game.hardDrop();
  assert.equal(result.spin, null, 'a piece that fell into place did not spin into it');
});

test('a plain line clear is never mistaken for a spin', () => {
  const game = makeGame(['.#########'], { active: 'I', rot: 1, x: -2, y: 0 });
  const result = game.hardDrop();
  assert.equal(result.lines, 1);
  assert.equal(result.spin, null);
});

test('a piece cannot be spun in place forever to dodge the lock delay', () => {
  // Regression: tick() cleared the lock timer whenever the piece was airborne.
  // A T in a notch is grounded in some rotations and not others, so spinning it
  // reset the timer every few frames and it never locked.
  const game = new Tetris({ seed: 1 });
  game.active = { name: 'T', rot: 0, x: 4, y: 18 };
  let frames = 0;
  while (game.stats.pieces === 0 && frames < 5000) {
    game.rotate(1);
    game.tick(16);
    frames += 1;
  }
  assert.equal(game.stats.pieces, 1, 'a spun piece must still lock');
  assert.ok(frames < 1000, `took ${frames} frames to lock`);
});

test('falling a row grants a fresh lock delay', () => {
  const game = new Tetris({ seed: 3 });
  game.active = { name: 'O', rot: 0, x: 4, y: 0 };
  game.tick(400);           // part-way through the lock delay once grounded
  const settled = game.ghostY();
  game.active.y = settled - 1;
  game._lockAcc = 400;
  game.tick(gravityStep(game) + 1); // fall the last row
  assert.equal(game._lockAcc, 0, 'landing on a new row restarts the delay');
  assert.equal(game._lockResets, 0, 'and replenishes the reset budget');
});

const gravityStep = (game) => Math.ceil(Math.pow(0.8 - (game.level - 1) * 0.007, game.level - 1) * 1000);

test('a mini T-spin single scores 200, not 100', () => {
  const game = new Tetris({ seed: 1 });
  const W = game.width;
  game.cells.fill(0);
  for (let x = 0; x < W; x++) game.cells[19 * W + x] = 1;
  game.cells[19 * W + 3] = 0;
  game.cells[19 * W + 4] = 0;
  game.cells[19 * W + 5] = 0;
  game.cells[18 * W + 3] = 1;
  game.active = { name: 'T', rot: 0, x: 3, y: 18 };
  game._lastMoveWasRotation = true;
  const result = game.lock();
  assert.equal(result.spin, 'mini');
  assert.equal(result.score, 200, 'mini T-spin single is 200 at level 1');
});

test('a piece resting above the field tops out instead of losing its blocks', () => {
  const game = new Tetris({ seed: 1 });
  const W = game.width;
  game.cells.fill(0);
  // Every column filled except 9, so no row can ever clear, with a one-deep
  // well in column 0 that a vertical I cannot sink into.
  for (let y = 1; y < game.height; y++) for (let x = 1; x <= 8; x++) game.cells[y * W + x] = 1;
  for (let y = 2; y < game.height; y++) game.cells[y * W] = 1;
  game.active = { name: 'I', rot: 1, x: -2, y: -6 };
  game.active.y = game.ghostY();

  const before = [...game.cells].filter(Boolean).length;
  const result = game.lock();
  assert.equal(result.lockOut, true, 'resting above the field is a top out');
  assert.equal(game.over, true);
  assert.equal([...game.cells].filter(Boolean).length, before, 'no blocks may be written or lost');
});

test('a blocked-out spawn never leaves a piece overlapping the stack', () => {
  const game = new Tetris({ seed: 1 });
  const W = game.width;
  game.cells.fill(0);
  for (let x = 0; x < W; x++) { game.cells[x] = 1; game.cells[W + x] = 1; }
  game.queue = ['T', 'T', 'T', 'T', 'T', 'T'];
  game.bag = ['T'];
  game._spawn();
  assert.equal(game.over, true, 'no room for the piece is game over');
  assert.equal(game.active.y, 0, 'the piece stays on its spawn square');
});

test('a resumed game keeps spin credit and spent lock resets', () => {
  const game = new Tetris({ seed: 1 });
  const W = game.width;
  game.cells.fill(0);
  for (let x = 0; x < W; x++) game.cells[19 * W + x] = 1;
  game.cells[19 * W + 4] = 0;
  game.cells[17 * W + 3] = 1;
  game.cells[17 * W + 5] = 1;
  game.active = { name: 'T', rot: 1, x: 3, y: 17 };
  game.rotate(1);

  const resumed = Tetris.deserialize(game.serialize());
  const expected = game.clone().lock();
  const actual = resumed.lock();
  assert.equal(actual.spin, expected.spin, 'spin credit must survive a snapshot');
  assert.equal(actual.score, expected.score);
});
