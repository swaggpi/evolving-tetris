// Fitness: play headless games and report how well a genome did. No rendering,
// no gravity, no timers — a placement is applied the instant it is chosen.

import { Tetris } from './engine.js';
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
    survived: !game.over,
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
  return {
    // Lines are the objective; score only breaks ties between genomes that
    // cleared the same number of lines.
    fitness: mean((r) => r.lines) + mean((r) => r.score) / 1e6,
    lines: mean((r) => r.lines),
    score: mean((r) => r.score),
    pieces: mean((r) => r.pieces),
    survivalRate: mean((r) => (r.survived ? 1 : 0)),
    runs,
  };
}
