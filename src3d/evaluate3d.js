// Fitness for the 3D game: play headless, report the score.

import { Tetris3D } from './engine3d.js';
import { SOLVE_TARGET } from '../src/engine.js';
import { choosePlacement3D } from './agent3d.js';

export function playGame3D(weights, { seed = 1, maxPieces = 400 } = {}) {
  const game = new Tetris3D({ seed });
  let pieces = 0;
  while (!game.over && pieces < maxPieces) {
    const placement = choosePlacement3D(game, weights);
    if (!placement) break;
    game.applyPlacement(placement);
    pieces += 1;
  }
  return {
    pieces,
    score: game.score,
    layers: game.layers,
    survived: !game.over,
    maxedOut: game.maxedOut,
  };
}

export function evaluateGenome3D(weights, { seeds = [1], maxPieces = 400 } = {}) {
  const runs = seeds.map((seed) => playGame3D(weights, { seed, maxPieces }));
  const mean = (pick) => runs.reduce((a, r) => a + pick(r), 0) / runs.length;
  const pieces = Math.max(1, mean((r) => r.pieces));
  const effective = mean((r) => r.score) + pieces;

  return {
    // Total score multiplied by points per piece, so a fast high score beats a
    // slow one of the same size: a tetris pays 800 for four rows that singles
    // would take four placements each to clear, so patience and combos win.
    //
    // Why not simply subtract time: with score - pieces * cost, a genome that
    // scores nothing maximises fitness by topping out immediately, which is
    // the opposite of what we want. Multiplying can never reward dying, since
    // a short game has little score to multiply. Pieces are also added into
    // the effective score so that a first generation which never clears
    // anything still ranks by how long it survived, instead of tying at zero.
    fitness: (effective * effective) / pieces,
    score: mean((r) => r.score),
    lines: mean((r) => r.layers),
    pieces: mean((r) => r.pieces),
    survivalRate: mean((r) => (r.survived ? 1 : 0)),
    maxedOutRate: mean((r) => (r.maxedOut ? 1 : 0)),
    runs,
  };
}

/** The 3D counterpart of verifyGenome: every game must reach the cap. */
export function verifyGenome3D(weights, opts = {}) {
  const { games = 10, seedBase = 7_000_000, maxPieces = 400_000, target = SOLVE_TARGET } = opts;
  const runs = [];
  for (let i = 0; i < games; i++) {
    const run = playGame3D(weights, { seed: seedBase + i, maxPieces });
    runs.push(run);
    if (run.score < target) return { passed: false, played: runs.length, games, failedAt: i, target, runs };
  }
  return { passed: true, played: runs.length, games, failedAt: -1, target, runs };
}
