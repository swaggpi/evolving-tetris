// Node side of the worker pool. Mirrors src/worker.js, which targets the
// browser's Worker API; the training loop itself is shared via Trainer's
// injected evaluator.

import { parentPort } from 'node:worker_threads';
import { evaluateGenome } from '../src/evaluate.js';

parentPort.on('message', ({ id, genomes, seeds, maxPieces, lookahead, useHold }) => {
  try {
    const results = genomes.map((genome) => {
      const r = evaluateGenome(Float64Array.from(genome), { seeds, maxPieces, lookahead, useHold });
      return {
        fitness: r.fitness, lines: r.lines, score: r.score, pieces: r.pieces,
        survivalRate: r.survivalRate, maxedOutRate: r.maxedOutRate, tspins: r.tspins,
      };
    });
    parentPort.postMessage({ id, results });
  } catch (error) {
    parentPort.postMessage({ id, error: String(error?.stack ?? error) });
  }
});
