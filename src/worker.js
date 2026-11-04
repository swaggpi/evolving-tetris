// Module Web Worker: evaluates a slice of the population off the UI thread.

import { evaluateGenome } from './evaluate.js';

self.onmessage = (event) => {
  const { id, genomes, seeds, maxPieces, lookahead, useHold } = event.data;
  try {
    const results = genomes.map((genome) => {
      const r = evaluateGenome(Float64Array.from(genome), { seeds, maxPieces, lookahead, useHold });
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
