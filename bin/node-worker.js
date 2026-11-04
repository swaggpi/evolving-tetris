// Node side of the worker pool. Mirrors src/worker.js, which targets the
// browser's Worker API; the training loop itself is shared via Trainer's
// injected evaluator.

import { parentPort } from 'node:worker_threads';
import { evaluateGenome, verifyGenome } from '../src/evaluate.js';
import { evaluateGenome3D, verifyGenome3D } from '../src3d/evaluate3d.js';

parentPort.on('message', ({ id, genomes, seeds, maxPieces, lookahead, useHold, game, verify }) => {
  try {
    if (verify) {
      const check = game === '3d' ? verifyGenome3D : verifyGenome;
      parentPort.postMessage({ id, results: [check(Float64Array.from(genomes[0]), verify)] });
      return;
    }
    const evaluate = game === '3d'
      ? (w) => evaluateGenome3D(w, { seeds, maxPieces })
      : (w) => evaluateGenome(w, { seeds, maxPieces, lookahead, useHold });
    const results = genomes.map((genome) => {
      const r = evaluate(Float64Array.from(genome));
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
