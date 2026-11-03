// Property tests. The hand-written tests check behaviours we thought of; these
// play thousands of random pieces and assert what must hold after every lock,
// which is how a clearing or compaction bug gets caught.

import test from 'node:test';
import assert from 'node:assert/strict';
import { Tetris, mulberry32 } from '../src/engine.js';
import { choosePlacement, randomWeights } from '../src/agent.js';

const filled = (game) => {
  let n = 0;
  for (let i = 0; i < game.cells.length; i++) if (game.cells[i] !== 0) n += 1;
  return n;
};

const fullRows = (game) => {
  const rows = [];
  for (let y = 0; y < game.height; y++) {
    let full = true;
    for (let x = 0; x < game.width; x++) if (game.cells[y * game.width + x] === 0) { full = false; break; }
    if (full) rows.push(y);
  }
  return rows;
};

/** Cells above the field are discarded on lock, so a piece can add fewer than 4. */
const landedCells = (placement) => placement.cells.filter(([, y]) => y >= 0).length;

const randomPlay = (seed, pieces, each) => {
  const rand = mulberry32(seed);
  const game = new Tetris({ seed });
  for (let i = 0; i < pieces && !game.over; i++) {
    const placements = game.legalPlacements();
    if (placements.length === 0) break;
    const pick = placements[Math.floor(rand() * placements.length)];
    const before = { filled: filled(game), added: landedCells(pick) };
    const result = game.applyPlacement(pick);
    if (game.over) break;
    each(game, result, before, i);
  }
  return game;
};

test('cell count is conserved across every lock in random play', () => {
  for (let g = 0; g < 40; g++) {
    randomPlay(1000 + g, 400, (game, result, before, i) => {
      const expected = before.filled + before.added - result.lines * game.width;
      assert.equal(filled(game), expected, `game ${g} piece ${i}: expected ${expected} cells, found ${filled(game)}`);
    });
  }
});

test('no completed row is ever left sitting on the board', () => {
  for (let g = 0; g < 30; g++) {
    randomPlay(5000 + g, 400, (game, _r, _b, i) => {
      assert.deepEqual(fullRows(game), [], `uncleared full row after piece ${i} of game ${g}`);
    });
  }
});

test('compaction never leaves a column holding more cells than it has depth', () => {
  for (let g = 0; g < 20; g++) {
    randomPlay(9000 + g, 300, (game) => {
      for (let x = 0; x < game.width; x++) {
        let top = game.height;
        let count = 0;
        for (let y = 0; y < game.height; y++) {
          if (game.cells[y * game.width + x] !== 0) { count += 1; if (top === game.height) top = y; }
        }
        assert.ok(count <= game.height - top, `column ${x}: ${count} cells above a top at row ${top}`);
      }
    });
  }
});

test('score and lines never go backwards, and level tracks lines', () => {
  for (let g = 0; g < 20; g++) {
    let lastScore = 0;
    let lastLines = 0;
    randomPlay(7000 + g, 300, (game) => {
      assert.ok(game.score >= lastScore, 'score went backwards');
      assert.ok(game.lines >= lastLines, 'line count went backwards');
      assert.equal(game.level, Math.floor(game.lines / 10) + 1, 'level out of step with lines');
      lastScore = game.score;
      lastLines = game.lines;
    });
  }
});

test('every searched placement replays to exactly where the search said it lands', () => {
  const rand = mulberry32(2024);
  for (let g = 0; g < 15; g++) {
    const game = new Tetris({ seed: 300 + g });
    for (let piece = 0; piece < 150 && !game.over; piece++) {
      const placements = game.legalPlacements({ withHold: true });
      if (placements.length === 0) break;
      for (let k = 0; k < Math.min(6, placements.length); k++) {
        const p = placements[Math.floor(rand() * placements.length)];
        const probe = game.clone();
        for (const action of p.path.slice(0, -1)) probe.step(action);
        assert.equal(probe.active.name, p.name, 'replay reached a different piece');
        assert.equal(probe.active.rot, p.rot, 'replay reached a different rotation');
        assert.equal(probe.active.x, p.x, 'replay reached a different column');
        assert.equal(probe.active.y, p.y, 'replay reached a different height');
      }
      game.applyPlacement(placements[Math.floor(rand() * placements.length)]);
    }
  }
});

test('interleaving searches across games does not leak the shared scratch buffers', () => {
  const make = (seed) => {
    const g = new Tetris({ seed });
    for (let i = 0; i < 40; i++) g.hardDrop();
    return g;
  };
  const a = make(11);
  const b = make(22);
  const soloA = make(11);
  const soloB = make(22);

  const interleaved = [];
  for (let i = 0; i < 5; i++) interleaved.push(a.legalPlacements().length, b.legalPlacements().length);
  const separate = [];
  for (let i = 0; i < 5; i++) separate.push(soloA.legalPlacements().length);
  for (let i = 0; i < 5; i++) separate.push(soloB.legalPlacements().length);

  assert.deepEqual(
    interleaved.filter((_, i) => i % 2 === 0).concat(interleaved.filter((_, i) => i % 2 === 1)),
    separate,
  );
});

test('a game resumed from a snapshot plays identically to one that never stopped', () => {
  const weights = randomWeights(mulberry32(5150));
  for (let g = 0; g < 5; g++) {
    const original = new Tetris({ seed: 400 + g });
    for (let i = 0; i < 25; i++) {
      const p = choosePlacement(original, weights);
      if (!p) break;
      original.applyPlacement(p);
    }
    const resumed = Tetris.deserialize(original.serialize());
    for (let i = 0; i < 60; i++) {
      const a = choosePlacement(original, weights);
      const b = choosePlacement(resumed, weights);
      if (!a || !b) break;
      original.applyPlacement(a);
      resumed.applyPlacement(b);
    }
    assert.deepEqual(resumed.rows(), original.rows(), `board diverged in game ${g}`);
    assert.equal(resumed.score, original.score, `score diverged in game ${g}`);
  }
});
