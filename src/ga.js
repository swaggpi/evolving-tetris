// Tournament selection, fitness-weighted crossover, Gaussian mutation,
// elitism. Evaluates nothing itself, so the same loop runs against browser
// workers or inline in the CLI.

import { FEATURE_COUNT, GENOME_VERSION } from './features.js';
import { normalize, randomWeights } from './agent.js';
import { mulberry32 } from './engine.js';

export const DEFAULT_CONFIG = {
  populationSize: 60,
  eliteCount: 4,
  tournamentSize: 3,
  mutationRate: 0.15,     // chance each gene mutates
  mutationSigma: 0.2,     // size of a mutation, in units of the unit vector
  sigmaDecay: 0.995,      // anneal towards exploitation as generations pass
  minSigma: 0.02,
  gamesPerGenome: 3,      // seeds averaged per genome
  // Confirming a champion: games it has never seen, all of which must reach
  // the score cap before the run is called finished.
  verifyGames: 10,
  verifySeedBase: 7_000_000,
  verifyMaxPieces: 400_000,
  solveTarget: 100_000_000,
  // Starting cap. It also sets a hard ceiling on fitness (~maxPieces * 4/10
  // lines); once good genomes reach it they all score alike and selection
  // pressure disappears. So it is not fixed: it grows on demand (see below),
  // which keeps early generations cheap and later ones discriminating.
  maxPieces: 300,
  // High enough that the score counter, not the piece budget, is what finally
  // stops a strong bot. The cap only climbs when the champion earns it, so a
  // weak run never pays for this headroom.
  maxPiecesLimit: 200_000,
  capGrowth: 2,          // multiplier applied when the cap starts binding
  capTrigger: 0.5,       // share of a champion's games that must reach the cap
  lookahead: 0,
  useHold: true,
  seed: 1234,
};

export class GA {
  constructor(config = {}) {
    this.config = { ...DEFAULT_CONFIG, ...config };
    this.rng = mulberry32(this.config.seed);
    this.generation = 0;
    this.sigma = this.config.mutationSigma;
    this.population = Array.from(
      { length: this.config.populationSize },
      () => randomWeights(this.rng),
    );
    this.best = null;
    this.history = [];
    /** Fitness of every genome in the most recent generation, for the UI. */
    this.lastFitness = [];
  }

  /** Genomes awaiting evaluation, as plain arrays for structured cloning. */
  genomes() {
    return this.population.map((w) => Array.from(w));
  }

  /**
   * Fold evaluated fitness back into the population and breed the next one.
   * @param {Array<{fitness:number, lines:number, score:number}>} results
   *        one entry per genome, in population order.
   */
  submit(results) {
    if (results.length !== this.population.length) {
      throw new Error(`expected ${this.population.length} results, got ${results.length}`);
    }

    const ranked = this.population
      .map((weights, i) => ({ weights, ...results[i] }))
      .sort((a, b) => b.fitness - a.fitness);

    const champion = ranked[0];
    if (!this.best || champion.fitness > this.best.fitness) {
      this.best = {
        generation: this.generation,
        weights: Array.from(champion.weights),
        fitness: champion.fitness,
        lines: champion.lines,
        score: champion.score,
        maxedOut: (champion.maxedOutRate ?? 0) > 0,
      championWeights: Array.from(champion.weights),
        version: GENOME_VERSION,
      };
    }

    this.lastFitness = ranked.map((r) => r.fitness);

    // Grow the piece cap before it flattens the fitness signal. The signal is
    // flat once the champion stops dying: its games end because the budget ran
    // out, not because it played badly, so a better genome cannot show it.
    // Maxing the score counter is the one exception — there is nothing above
    // it, so more pieces would buy nothing.
    const saturated = champion.survivalRate >= this.config.capTrigger
      && (champion.maxedOutRate ?? 0) < 1;
    if (saturated && this.config.maxPieces < this.config.maxPiecesLimit) {
      this.config.maxPieces = Math.min(
        this.config.maxPiecesLimit,
        Math.round(this.config.maxPieces * this.config.capGrowth),
      );
    }

    const stats = {
      generation: this.generation,
      bestFitness: champion.fitness,
      bestScore: champion.score,
      bestLines: champion.lines,
      maxedOut: (champion.maxedOutRate ?? 0) > 0,
      championWeights: Array.from(champion.weights),
      meanFitness: results.reduce((a, r) => a + r.fitness, 0) / results.length,
      medianLines: ranked[Math.floor(ranked.length / 2)].lines,
      meanScore: results.reduce((a, r) => a + (r.score ?? 0), 0) / results.length,
      sigma: this.sigma,
      maxPieces: this.config.maxPieces,
      saturated,
    };
    this.history.push(stats);

    // Elites carry over untouched: the champion can never regress.
    const next = ranked.slice(0, this.config.eliteCount).map((r) => r.weights);
    while (next.length < this.config.populationSize) {
      const a = this._tournament(ranked);
      const b = this._tournament(ranked);
      next.push(this._mutate(crossover(a, b)));
    }

    this.population = next;
    this.generation += 1;
    this.sigma = Math.max(this.config.minSigma, this.sigma * this.config.sigmaDecay);
    return stats;
  }

  _tournament(ranked) {
    let winner = null;
    for (let i = 0; i < this.config.tournamentSize; i++) {
      const pick = ranked[Math.floor(this.rng() * ranked.length)];
      if (!winner || pick.fitness > winner.fitness) winner = pick;
    }
    return winner;
  }

  _mutate(weights) {
    const out = Float64Array.from(weights);
    for (let i = 0; i < out.length; i++) {
      if (this.rng() < this.config.mutationRate) out[i] += gaussian(this.rng) * this.sigma;
    }
    return normalize(out);
  }

  /** Everything needed to resume training later (e.g. from localStorage). */
  snapshot() {
    return {
      version: GENOME_VERSION,
      config: this.config,
      generation: this.generation,
      sigma: this.sigma,
      rngState: this.rng.state,
      population: this.population.map((w) => Array.from(w)),
      best: this.best,
      history: this.history,
    };
  }

  static restore(snapshot) {
    if (snapshot.version !== GENOME_VERSION) {
      throw new Error(`snapshot is genome v${snapshot.version}, this build is v${GENOME_VERSION}`);
    }
    const ga = new GA(snapshot.config);
    ga.generation = snapshot.generation;
    ga.sigma = snapshot.sigma;
    ga.rng = mulberry32(snapshot.rngState);
    ga.population = snapshot.population.map((w) => Float64Array.from(w));
    ga.best = snapshot.best;
    ga.history = snapshot.history;
    return ga;
  }
}

/**
 * Fitness-weighted average of two parents. Uniform gene swapping does badly
 * here because the weights are only meaningful relative to each other.
 */
export function crossover(a, b) {
  const wa = Math.max(a.fitness, 0) + 1e-9;
  const wb = Math.max(b.fitness, 0) + 1e-9;
  const out = new Float64Array(FEATURE_COUNT);
  for (let i = 0; i < FEATURE_COUNT; i++) out[i] = a.weights[i] * wa + b.weights[i] * wb;
  return normalize(out);
}

/** Box-Muller: normally distributed mutations. */
export function gaussian(rand) {
  let u = 0;
  while (u === 0) u = rand();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rand());
}
