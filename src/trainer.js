// Drives the GA: genomes out to an evaluator, fitness back in, checkpoint.
// The evaluator is injected, so one loop serves browser workers and Node.

import { GA } from './ga.js';
import { createPool } from './pool.js';

export const CHECKPOINT_KEY = 'tetris-ga-checkpoint-v1';

/** Evaluate on the calling thread. Fine in Node; blocks a browser. */
export function inlineEvaluator() {
  return {
    size: 1,
    async evaluate(genomes, opts, onProgress) {
      const { evaluateGenome } = await import('./evaluate.js');
      return genomes.map((g, i) => {
        const r = evaluateGenome(Float64Array.from(g), opts);
        const out = {
          fitness: r.fitness, lines: r.lines, score: r.score, pieces: r.pieces,
          survivalRate: r.survivalRate, maxedOutRate: r.maxedOutRate, tspins: r.tspins,
        };
        if (onProgress) onProgress(i + 1, genomes.length, []);
        return out;
      });
    },
    dispose() {},
  };
}

/**
 * Spread the population over Web Workers.
 * @param {string|URL} workerUrl module URL of src/worker.js
 * @param {number} size worker count; defaults to the machine's core count
 *        minus one, so the UI thread keeps a core to render on.
 */
export function workerPoolEvaluator(workerUrl, size = 0) {
  const count = Math.max(1, size || (navigator.hardwareConcurrency || 4) - 1);
  const workers = Array.from({ length: count }, () => new Worker(workerUrl, { type: 'module' }));
  let nextId = 0;

  const run = (worker, genomes, opts) => new Promise((resolve, reject) => {
    const id = nextId++;
    const cleanup = () => {
      worker.removeEventListener('message', onMessage);
      worker.removeEventListener('error', onError);
      worker.removeEventListener('messageerror', onError);
    };
    const onMessage = (event) => {
      if (event.data.id !== id) return;
      cleanup();
      if (event.data.error) reject(new Error(event.data.error));
      else resolve(event.data.results);
    };
    // Without this a worker that fails to load never settles its promise and
    // training hangs for ever with no error anywhere — which is exactly how it
    // behaved in browsers that refuse module workers.
    const onError = (event) => {
      cleanup();
      reject(new Error(event.message || 'worker failed'));
    };
    worker.addEventListener('message', onMessage);
    worker.addEventListener('error', onError);
    worker.addEventListener('messageerror', onError);
    worker.postMessage({ id, genomes, ...opts });
  });

  const pool = createPool(workers, run);
  return {
    size: pool.size,
    evaluate: (genomes, opts, onProgress) => pool.evaluate(genomes, opts, onProgress),
    dispose() { for (const w of workers) w.terminate(); },
  };
}

/** A cheap identity for a weight vector, to tell champions apart. */
const championKey = (weights) => (weights ? Array.from(weights, (w) => w.toFixed(6)).join(',') : null);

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
      onProgress = null,
      onVerify = null,
      // Each game keeps its own checkpoint: they are separate populations and
      // one must not overwrite the other.
      storageKey = CHECKPOINT_KEY,
    } = options;

    this.ga = new GA(config);
    this.evaluator = evaluator;
    this.storage = storage;
    this.storageKey = storageKey;
    this.onGeneration = onGeneration;
    this.onProgress = onProgress;
    this.onVerify = onVerify;
    /** The last confirmation attempt: its progress, and whether it passed. */
    this.verifying = null;
    /** True only while a confirmation is actually in flight. */
    this._verifyInFlight = false;
    /** Identifies the champion already confirmed, so none is checked twice. */
    this._verifiedKey = null;
    /** Set while the run is put down and its workers released. */
    this.suspended = false;
    /** How far through the current generation the evaluators are. */
    this.progress = { done: 0, total: 0, bestScore: 0 };
    /** Set when a genome has maxed out the score counter. */
    this.solved = false;
    /** Set by cancel(): the generation in flight is abandoned, not awaited. */
    this.cancelled = false;
    /** Bumped when the worker pool is swapped, to void the generation using it. */
    this.epoch = 0;
    /** Rolling measure of how much of the wall clock is spent evaluating. */
    this.load = { busyMs: 0, wallMs: 0, share: 0 };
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
    const { maxPieces, lookahead, useHold, game } = this.ga.config;
    const total = this.ga.population.length;
    this.progress = { done: 0, total, bestScore: 0 };
    // Announce the start, not only each batch landing. Without this the bar
    // stayed full from the moment a generation finished until the first
    // result of the next one arrived — a third of the time in the 3D run,
    // where a single genome takes seconds.
    if (this.onProgress) this.onProgress(this.progress, this);
    const epoch = this.epoch;
    const startedAt = performance.now();

    let results;
    try {
      results = await this.evaluator.evaluate(
        this.ga.genomes(),
        { seeds: this.seeds(), maxPieces, lookahead, useHold, game },
        (done, count, partial) => {
          if (this.cancelled) return;
          let bestScore = 0;
          for (const r of partial) if (r && r.score > bestScore) bestScore = r.score;
          this.progress = { done, total: count, bestScore };
          if (this.onProgress) this.onProgress(this.progress, this);
        },
      );
    } catch (error) {
      // cancel() and setEvaluator() both terminate workers mid-flight, which
      // rejects whatever they were working on. Those are intended paths.
      if (this.cancelled || this.epoch !== epoch) return null;
      throw error;
    }
    if (this.cancelled || this.epoch !== epoch) return null;

    // Measure rather than assume: how much of the wall clock went on work.
    const spent = performance.now() - startedAt;
    this.load.busyMs = this.load.busyMs * 0.7 + spent * 0.3;
    this.load.wallMs = this.load.wallMs * 0.7 + (performance.now() - (this._lastGenerationAt ?? startedAt)) * 0.3;
    this._lastGenerationAt = performance.now();
    this.load.share = this.load.wallMs > 0 ? Math.min(1, this.load.busyMs / this.load.wallMs) : 0;
    const stats = this.ga.submit(results);
    this.save();

    // Maxing out during training is only a hint. It is measured over a few
    // short games on seeds the run has been selecting against, so a single
    // kind seed can make an ordinary genome look finished. Confirm it on
    // fresh seeds before calling the run over.
    // The screen is a champion that scored the target in training; the
    // confirmation is the bar. Each distinct champion is checked once: the
    // gate used to be "no confirmation has happened", which after a single
    // failure was false for ever, so a run could never be confirmed again
    // however much better it got.
    // Not once the run is over: the generation already in flight when a
    // confirmation passed would otherwise start another one, which resets
    // the result and leaves the run reporting a check it never needed.
    const key = championKey(stats.championWeights);
    if (!this.solved
      && stats.bestScore >= this.ga.config.solveTarget
      && !this._verifyInFlight
      && key !== this._verifiedKey) {
      this._verify(stats, key);
    }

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

  /**
   * Confirm the champion on games it has never seen. Every one must reach the
   * cap — pass^k, not pass@k — and the check stops at the first failure.
   */
  async _verify(stats, key) {
    const { verifyGames, verifySeedBase, verifyMaxPieces, solveTarget, game } = this.ga.config;
    this._verifyInFlight = true;
    this.verifying = { done: 0, games: verifyGames, passed: null };
    if (this.onVerify) this.onVerify(this.verifying, this);

    const epoch = this.epoch;
    let result;
    try {
      const [out] = await this.evaluator.evaluate(
        [Array.from(stats.championWeights ?? this.best.weights)],
        { game, verify: { games: verifyGames, seedBase: verifySeedBase, maxPieces: verifyMaxPieces, target: solveTarget } },
      );
      result = out;
    } catch (error) {
      this._verifyInFlight = false;
      if (this.cancelled || this.epoch !== epoch) return;
      throw error;
    }
    this._verifyInFlight = false;
    if (this.cancelled || this.epoch !== epoch) return;

    // Remember which champion this answered for, so the same one is not put
    // through ten long games again next generation.
    this._verifiedKey = key;
    this.verifying = { done: result.played, games: result.games, passed: result.passed };
    if (result.passed) {
      this.solved = true;
      this.running = false;
    }
    if (this.onVerify) this.onVerify(this.verifying, this);
  }

  /**
   * Swap in a differently sized worker pool without losing the population.
   * The generation in flight is voided, since its workers are gone.
   */
  setEvaluator(evaluator) {
    const wasRunning = this.running;
    this.epoch += 1;
    try {
      this.evaluator.dispose();
    } catch {
      // Already disposed.
    }
    this.evaluator = evaluator;
    this.running = false;
    if (wasRunning) this.start();
  }

  /**
   * Put the run down and free its workers now.
   *
   * stop() only ends the loop: the generation already handed to the workers
   * runs to completion, which in 3D means minutes of cores still busy after
   * you have looked away. This terminates that work instead. The population
   * is untouched and the last completed generation is already checkpointed,
   * so resuming costs at most the generation that was in progress.
   */
  suspend() {
    if (this.suspended) return;
    this.running = false;
    this.suspended = true;
    this.epoch += 1; // void whatever the workers were in the middle of
    try {
      this.evaluator.dispose();
    } catch {
      // Already gone.
    }
  }

  /** Pick the run back up with a fresh pool of workers. */
  resume(evaluator) {
    this.evaluator = evaluator;
    this.suspended = false;
    if (!this.solved) this.start();
  }

  /**
   * Abandon the run immediately, without waiting for the generation in
   * flight. Workers are terminated, so their results never arrive and this
   * trainer must not be reused — build a fresh one.
   */
  cancel() {
    this.cancelled = true;
    this.running = false;
    try {
      this.evaluator.dispose();
    } catch {
      // A pool that has already been disposed is fine.
    }
  }

  save() {
    if (!this.storage) return false;
    try {
      this.storage.setItem(this.storageKey, JSON.stringify(this.ga.snapshot()));
      return true;
    } catch {
      // Private mode or full quota: training continues, it just won't resume.
      return false;
    }
  }

  /** Resume a previous run if its checkpoint matches this build. */
  static load(options = {}) {
    const storage = options.storage ?? (typeof localStorage !== 'undefined' ? localStorage : null);
    const raw = storage?.getItem(options.storageKey ?? CHECKPOINT_KEY);
    if (!raw) return null;
    try {
      const trainer = new Trainer({ ...options, storage });
      trainer.ga = GA.restore(JSON.parse(raw));
      return trainer;
    } catch {
      return null;
    }
  }

  static clear(storage = typeof localStorage !== 'undefined' ? localStorage : null, key = CHECKPOINT_KEY) {
    const target = storage ?? (typeof localStorage !== 'undefined' ? localStorage : null);
    try { target?.removeItem(key); } catch { /* nothing to do */ }
  }
}
