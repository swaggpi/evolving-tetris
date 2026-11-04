// Fitness: play headless games and report how well a genome did. No rendering,
// no gravity, no timers — a placement is applied the instant it is chosen.

import { SOLVE_TARGET, Tetris } from './engine.js';
import { choosePlacement } from './agent.js';

/**
 * Play one game to death or to maxPieces.
 * @param {{seed:number, maxPieces?:number, lookahead?:number, useHold?:boolean,
 *          onPiece?:(game:Tetris)=>void}} opts
 */
export function playGame(weights, opts = {}) {
  const { seed = 1, maxPieces = 500, lookahead = 0, useHold = true, onPiece = null } = opts;
  const game = new Tetris({ seed });
  let pieces = 0;

  while (!game.over && pieces < maxPieces) {
    const placement = choosePlacement(game, weights, { useHold, lookahead });
    if (!placement) break;
    game.applyPlacement(placement);
    pieces += 1;
    if (onPiece) onPiece(game);
  }

  return {
    pieces,
    lines: game.lines,
    score: game.score,
    level: game.level,
    // Still standing when the piece budget ran out, as opposed to topping out
    // or maxing the score counter — this is what says the cap was the binding
    // constraint and the games should be allowed to run longer.
    survived: !game.over,
    maxedOut: game.maxedOut,
    tspins: game.stats.tspins,
    clears: Array.from(game.stats.clears),
  };
}

/**
 * Average a genome over several seeds. Every genome in a generation gets the
 * same seeds, so fitness differences are skill and not luck.
 */
export function evaluateGenome(weights, opts = {}) {
  const { seeds = [1], maxPieces = 500, lookahead = 0, useHold = true } = opts;
  const runs = seeds.map((seed) => playGame(weights, { seed, maxPieces, lookahead, useHold }));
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
    lines: mean((r) => r.lines),
    score: mean((r) => r.score),
    pieces: mean((r) => r.pieces),
    survivalRate: mean((r) => (r.survived ? 1 : 0)),
    maxedOutRate: mean((r) => (r.maxedOut ? 1 : 0)),
    tspins: mean((r) => r.tspins),
    runs,
  };
}

/**
 * Prove a genome is reliably solved rather than luckily seeded.
 *
 * Training scores a handful of short games, which is cheap and keeps
 * selection moving, but it means a champion can max out once on a kind seed
 * and look finished. This plays `games` fresh games on seeds never used in
 * training and demands that every single one reaches the cap — pass^k, not
 * pass@k.
 *
 * It stops at the first failure. A genome that is not ready usually tops out
 * early, so the expected cost of a verification that fails is a fraction of
 * one that succeeds.
 *
 * @param {{games?:number, seedBase?:number, maxPieces?:number, target?:number}} opts
 */
export function verifyGenome(weights, opts = {}) {
  const { games = 10, seedBase = 7_000_000, maxPieces = 400_000, target = SOLVE_TARGET } = opts;
  const runs = [];

  for (let i = 0; i < games; i++) {
    const run = playGame(weights, { seed: seedBase + i, maxPieces });
    runs.push(run);
    if (run.score < target) {
      return { passed: false, played: runs.length, games, failedAt: i, target, runs };
    }
  }
  return { passed: true, played: runs.length, games, failedAt: -1, target, runs };
}
