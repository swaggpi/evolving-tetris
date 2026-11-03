// Drives the GA: genomes out to an evaluator, fitness back in, checkpoint.
// The evaluator is injected, so one loop serves browser workers and Node.

import { GA } from './ga.js';

export const CHECKPOINT_KEY = 'tetris-ga-checkpoint-v1';

/** Evaluate on the calling thread. Fine in Node; blocks a browser. */
export function inlineEvaluator() {
  return {
    size: 1,
    async evaluate(genomes, opts) {
      const { evaluateGenome } = await import('./evaluate.js');
      return genomes.map((g) => {
        const r = evaluateGenome(Float64Array.from(g), opts);
        return { fitness: r.fitness, lines: r.lines, score: r.score, pieces: r.pieces, survivalRate: r.survivalRate };
      });
    },
    dispose() {},
  };
}

/**
 * Spread the population over Web Workers, one chunk each.
 * @param {string|URL} workerUrl module URL of src/worker.js
 * @param {number} size worker count; defaults to the machine's core count,
 *        minus one so the UI thread keeps a core to render on.
 */
export function workerPoolEvaluator(workerUrl, size = 0) {
  const count = Math.max(1, size || (navigator.hardwareConcurrency || 4) - 1);
  const workers = Array.from({ length: count }, () => new Worker(workerUrl, { type: 'module' }));
  let nextId = 0;

  const runOn = (worker, genomes, opts) => new Promise((resolve, reject) => {
    const id = nextId++;
    const onMessage = (event) => {
      if (event.data.id !== id) return;
      worker.removeEventListener('message', onMessage);
      if (event.data.error) reject(new Error(event.data.error));
      else resolve(event.data.results);
    };
    worker.addEventListener('message', onMessage);
    worker.postMessage({ id, genomes, ...opts });
  });

  return {
    size: count,
    async evaluate(genomes, opts) {
      const chunkSize = Math.ceil(genomes.length / count);
      const chunks = [];
      for (let i = 0; i < genomes.length; i += chunkSize) chunks.push(genomes.slice(i, i + chunkSize));
      const done = await Promise.all(chunks.map((chunk, i) => runOn(workers[i], chunk, opts)));
      return done.flat();
    },
    dispose() {
      for (const w of workers) w.terminate();
    },
  };
}

export class Trainer {
  /**
   * @param {{config?:object, evaluator?:object, storage?:Storage|null,
   *          onGeneration?:(stats:object, trainer:Trainer)=>void}} options
   */
  constructor(options = {}) {
    const {
      config = {},
      evaluator = inlineEvaluator(),
      storage = typeof localStorage !== 'undefined' ? localStorage : null,
      onGeneration = null,
    } = options;

    this.ga = new GA(config);
    this.evaluator = evaluator;
    this.storage = storage;
    this.onGeneration = onGeneration;
    this.running = false;
    this._loop = null;
  }

  get config() { return this.ga.config; }
  get best() { return this.ga.best; }
  get generation() { return this.ga.generation; }

  /**
   * Seeds for the generation about to be evaluated. Shared by every genome so
   * the contest is fair, and public so the spectator wall can play the very
   * same sequences the workers are scoring.
   */
  seeds() {
    const base = this.ga.config.seed + this.ga.generation * 1000;
    return Array.from({ length: this.ga.config.gamesPerGenome }, (_, i) => base + i);
  }

  async runGeneration() {
    const { maxPieces, lookahead, useHold } = this.ga.config;
    const results = await this.evaluator.evaluate(this.ga.genomes(), {
      seeds: this.seeds(), maxPieces, lookahead, useHold,
    });
    const stats = this.ga.submit(results);
    this.save();
    if (this.onGeneration) this.onGeneration(stats, this);
    return stats;
  }

  /** Run until stop() is called, or for `generations` if given. */
  async start(generations = Infinity) {
    if (this.running) return;
    this.running = true;
    this._loop = (async () => {
      let n = 0;
      while (this.running && n < generations) {
        await this.runGeneration();
        n += 1;
        // Yield to the event loop so the UI can paint between generations.
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
      this.running = false;
    })();
    return this._loop;
  }

  stop() {
    this.running = false;
    return this._loop ?? Promise.resolve();
  }

  save() {
    if (!this.storage) return false;
    try {
      this.storage.setItem(CHECKPOINT_KEY, JSON.stringify(this.ga.snapshot()));
      return true;
    } catch {
      // Private mode or full quota: training continues, it just won't resume.
      return false;
    }
  }

  /** Resume a previous run if its checkpoint matches this build. */
  static load(options = {}) {
    const storage = options.storage ?? (typeof localStorage !== 'undefined' ? localStorage : null);
    const raw = storage?.getItem(CHECKPOINT_KEY);
    if (!raw) return null;
    try {
      const trainer = new Trainer({ ...options, storage });
      trainer.ga = GA.restore(JSON.parse(raw));
      return trainer;
    } catch {
      return null;
    }
  }

  static clear(storage = typeof localStorage !== 'undefined' ? localStorage : null) {
    try { storage?.removeItem(CHECKPOINT_KEY); } catch { /* nothing to do */ }
  }
}
