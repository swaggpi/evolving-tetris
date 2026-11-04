// Module Web Worker: evaluates a slice of the population off the UI thread.

import { evaluateGenome, verifyGenome } from './evaluate.js';
import { evaluateGenome3D, verifyGenome3D } from '../src3d/evaluate3d.js';

self.onmessage = (event) => {
  const { id, genomes, seeds, maxPieces, lookahead, useHold, game, verify } = event.data;
  try {
    if (verify) {
      const check = game === '3d' ? verifyGenome3D : verifyGenome;
      self.postMessage({ id, results: [check(Float64Array.from(genomes[0]), verify)] });
      return;
    }
    const evaluate = game === '3d'
      ? (w) => evaluateGenome3D(w, { seeds, maxPieces })
      : (w) => evaluateGenome(w, { seeds, maxPieces, lookahead, useHold });
    const results = genomes.map((genome) => {
      const r = evaluate(Float64Array.from(genome));
      // runs[] is bulky and unread on the main thread; keep the clone small.
      return {
        fitness: r.fitness, lines: r.lines, score: r.score, pieces: r.pieces,
        survivalRate: r.survivalRate, maxedOutRate: r.maxedOutRate, tspins: r.tspins,
      };
    });
    self.postMessage({ id, results });
  } catch (error) {
    self.postMessage({ id, error: String(error && error.stack ? error.stack : error) });
  }
};
