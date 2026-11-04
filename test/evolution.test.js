import test from 'node:test';
import assert from 'node:assert/strict';
import { GA, crossover, gaussian } from '../src/ga.js';
import { MAX_SCORE } from '../src/engine.js';
import { BASELINE_WEIGHTS, normalize, randomWeights } from '../src/agent.js';
import { evaluateGenome, playGame } from '../src/evaluate.js';
import { Trainer, inlineEvaluator } from '../src/trainer.js';
import { CheckpointStore } from '../src/checkpoints.js';
import { FEATURE_COUNT } from '../src/features.js';
import { mulberry32 } from '../src/engine.js';

const FAST = { populationSize: 12, gamesPerGenome: 1, maxPieces: 80, seed: 3 };

test('normalize returns a unit vector and leaves direction intact', () => {
  const w = normalize(Float64Array.from([3, 4, 0, 0, 0, 0, 0, 0, 0, 0]));
  const len = Math.sqrt([...w].reduce((a, v) => a + v * v, 0));
  assert.ok(Math.abs(len - 1) < 1e-12, `expected unit length, got ${len}`);
  assert.ok(w[1] > w[0] && w[0] > 0, 'relative sizes preserved');
});

test('crossover leans towards the fitter parent', () => {
  const a = { weights: Float64Array.from([1, 0, 0, 0, 0, 0, 0, 0, 0, 0]), fitness: 100 };
  const b = { weights: Float64Array.from([0, 1, 0, 0, 0, 0, 0, 0, 0, 0]), fitness: 1 };
  const child = crossover(a, b);
  assert.ok(child[0] > child[1], 'the fitter parent should dominate the child');
});

test('gaussian noise is centred on zero', () => {
  const rand = mulberry32(42);
  let sum = 0;
  for (let i = 0; i < 4000; i++) sum += gaussian(rand);
  assert.ok(Math.abs(sum / 4000) < 0.1, `mean drifted to ${sum / 4000}`);
});

test('elitism means the recorded champion can never get worse', () => {
  const ga = new GA(FAST);
  let previous = -Infinity;
  for (let gen = 0; gen < 6; gen++) {
    // Fitness that shrinks every generation: without elitism the best would
    // follow it down.
    const results = ga.genomes().map((_, i) => ({
      fitness: (10 - gen) * (i + 1), lines: i, score: i,
    }));
    ga.submit(results);
    assert.ok(ga.best.fitness >= previous, 'best fitness regressed');
    previous = ga.best.fitness;
  }
});

const results = (count, fields) => Array.from({ length: count }, () => ({ lines: 0, score: 0, ...fields }));

test('the piece cap grows only once the champion stops dying', () => {
  const ga = new GA({ ...FAST, maxPieces: 300, capGrowth: 2, capTrigger: 0.5 });

  // Champion still topping out: more pieces would tell us nothing, so the cap
  // holds and weak generations stay cheap to evaluate.
  ga.submit(results(FAST.populationSize, { fitness: 500, survivalRate: 0 }));
  assert.equal(ga.config.maxPieces, 300);

  // Champion now surviving its whole budget: the cap is what is limiting the
  // score, so it doubles.
  const stats = ga.submit(results(FAST.populationSize, { fitness: 900, survivalRate: 1 }));
  assert.equal(stats.maxedOut, false);
  assert.equal(ga.config.maxPieces, 600);
});

test('a champion that has maxed out the score does not grow the cap', () => {
  // There is nothing above a maxed-out counter, so longer games buy nothing.
  const ga = new GA({ ...FAST, maxPieces: 400 });
  const stats = ga.submit(results(FAST.populationSize, { fitness: 1e6, survivalRate: 1, maxedOutRate: 1 }));
  assert.equal(stats.maxedOut, true);
  assert.equal(ga.config.maxPieces, 400);
});

test('the piece cap never grows past its limit', () => {
  const ga = new GA({ ...FAST, maxPieces: 400, capGrowth: 4, maxPiecesLimit: 1000 });
  for (let i = 0; i < 5; i++) {
    ga.submit(results(FAST.populationSize, { fitness: 100, survivalRate: 1 }));
  }
  assert.equal(ga.config.maxPieces, 1000);
});

test('the population keeps its size and genomes stay normalized through breeding', () => {
  const ga = new GA(FAST);
  for (let gen = 0; gen < 4; gen++) {
    ga.submit(ga.genomes().map((_, i) => ({ fitness: i, lines: i, score: i })));
    assert.equal(ga.population.length, FAST.populationSize);
    for (const w of ga.population) {
      assert.equal(w.length, FEATURE_COUNT);
      const len = Math.sqrt([...w].reduce((a, v) => a + v * v, 0));
      assert.ok(Math.abs(len - 1) < 1e-9, `genome length ${len}`);
    }
  }
});

test('a GA snapshot resumes and then breeds the identical next population', () => {
  const ga = new GA(FAST);
  ga.submit(ga.genomes().map((_, i) => ({ fitness: i, lines: i, score: i })));
  const resumed = GA.restore(JSON.parse(JSON.stringify(ga.snapshot())));
  const results = ga.genomes().map((_, i) => ({ fitness: i * 2, lines: i, score: i }));
  ga.submit(results);
  resumed.submit(results);
  assert.deepEqual(resumed.genomes(), ga.genomes(), 'resumed run diverged');
});

test('identical seeds make the contest fair: one genome, same seed, same result', () => {
  const w = randomWeights(mulberry32(8));
  const a = playGame(w, { seed: 500, maxPieces: 120 });
  const b = playGame(w, { seed: 500, maxPieces: 120 });
  assert.deepEqual(a, b);
});

test('the hand-tuned baseline clearly beats random weights', () => {
  const seeds = [1, 2, 3];
  const good = evaluateGenome(BASELINE_WEIGHTS, { seeds, maxPieces: 300 });
  const rand = mulberry32(17);
  const randomMean = Array.from({ length: 5 }, () => evaluateGenome(randomWeights(rand), { seeds, maxPieces: 300 }))
    .reduce((a, r) => a + r.lines, 0) / 5;
  assert.ok(good.lines > randomMean * 2, `baseline ${good.lines} vs random ${randomMean}`);
});

test('training actually improves the population', async () => {
  const trainer = new Trainer({
    config: { ...FAST, populationSize: 20, maxPieces: 150, seed: 11 },
    evaluator: inlineEvaluator(),
    storage: null,
  });
  await trainer.start(6);
  const history = trainer.ga.history;
  const early = history.slice(0, 2).reduce((a, s) => a + s.meanFitness, 0) / 2;
  const late = history.slice(-2).reduce((a, s) => a + s.meanFitness, 0) / 2;
  assert.ok(late > early, `mean fitness did not improve: ${early} -> ${late}`);
  assert.ok(trainer.best.lines > 0, 'champion cleared no lines at all');
});

test('checkpoints are only recorded on improvement, and survive a round-trip', () => {
  const memory = new Map();
  const storage = {
    getItem: (k) => memory.get(k) ?? null,
    setItem: (k, v) => memory.set(k, v),
    removeItem: (k) => memory.delete(k),
  };
  const store = new CheckpointStore(storage);
  assert.ok(store.record({ generation: 1, weights: [1, 0, 0, 0, 0, 0, 0, 0, 0, 0], lines: 5, score: 50, fitness: 5 }));
  assert.equal(store.record({ generation: 2, weights: [0, 1, 0, 0, 0, 0, 0, 0, 0, 0], lines: 3, score: 30, fitness: 3 }), null, 'a worse champion must not be stored');
  assert.ok(store.record({ generation: 3, weights: [0, 0, 1, 0, 0, 0, 0, 0, 0, 0], lines: 9, score: 90, fitness: 9 }));
  assert.equal(store.list().length, 2);
  assert.equal(new CheckpointStore(storage).best().fitness, 9, 'archive did not persist');
});

test('a trainer checkpoint resumes the run from storage', async () => {
  const memory = new Map();
  const storage = {
    getItem: (k) => memory.get(k) ?? null,
    setItem: (k, v) => memory.set(k, v),
    removeItem: (k) => memory.delete(k),
  };
  const first = new Trainer({ config: { ...FAST, seed: 21 }, evaluator: inlineEvaluator(), storage });
  await first.start(2);
  const resumed = Trainer.load({ evaluator: inlineEvaluator(), storage });
  assert.ok(resumed, 'nothing was loaded');
  assert.equal(resumed.generation, first.generation);
  assert.deepEqual(resumed.ga.genomes(), first.ga.genomes());
});

/** An evaluator whose genomes all max out, and whose verification is scripted. */
function cappedEvaluator(verifyResult) {
  const calls = { verifications: 0 };
  return {
    calls,
    size: 1,
    evaluate: async (genomes, opts, onProgress) => {
      if (opts?.verify) {
        calls.verifications += 1;
        return [{ games: opts.verify.games, ...verifyResult }];
      }
      const results = genomes.map(() => ({
        fitness: 1e12, lines: 0, score: 100_000_000, pieces: 10,
        survivalRate: 1, maxedOutRate: 1,
      }));
      if (onProgress) onProgress(genomes.length, genomes.length, results);
      return results;
    },
    dispose() {},
  };
}

test('a max out during training is confirmed on unseen games before stopping', async () => {
  const evaluator = cappedEvaluator({ passed: true, played: 10, failedAt: -1 });
  const trainer = new Trainer({ config: { ...FAST, seed: 4 }, evaluator, storage: null });
  await trainer.start(5);

  assert.equal(evaluator.calls.verifications, 1, 'the champion must be checked, once');
  assert.equal(trainer.solved, true, 'ten from ten ends the run');
  assert.equal(trainer.running, false);
  assert.equal(trainer.verifying.passed, true);
});

test('a champion that only got lucky keeps training', async () => {
  // Maxed out while training, then failed the third unseen game.
  const evaluator = cappedEvaluator({ passed: false, played: 3, failedAt: 2 });
  const trainer = new Trainer({ config: { ...FAST, seed: 7 }, evaluator, storage: null });
  await trainer.start(3);

  assert.equal(trainer.solved, false, 'one lucky seed must not end the run');
  assert.equal(trainer.verifying.passed, false);
  assert.ok(trainer.generation >= 3, 'training carries on');
});

test('verification asks for ten unseen games against the solve target', async () => {
  let asked = null;
  const evaluator = {
    size: 1,
    evaluate: async (genomes, opts, onProgress) => {
      if (opts?.verify) { asked = opts.verify; return [{ passed: true, played: 10, games: 10, failedAt: -1 }]; }
      const results = genomes.map(() => ({ fitness: 1, lines: 0, score: 100_000_000, pieces: 1, survivalRate: 1, maxedOutRate: 0 }));
      if (onProgress) onProgress(genomes.length, genomes.length, results);
      return results;
    },
    dispose() {},
  };
  const trainer = new Trainer({ config: { ...FAST, seed: 8 }, evaluator, storage: null });
  await trainer.start(1);
  assert.equal(asked.games, 10);
  assert.ok(asked.seedBase >= 1_000_000, 'verification seeds must be far from the training ones');
  assert.ok(asked.maxPieces >= 100_000, 'and long enough to actually reach the target');
  assert.equal(asked.target, 100_000_000, 'the bar is the target, not the counter ceiling');
  assert.ok(asked.target < MAX_SCORE, 'and the ceiling sits above it, so scores can still spread');
});

test('a run that never maxes out keeps going', async () => {
  const ordinary = {
    size: 1,
    evaluate: async (genomes) => genomes.map(() => ({
      fitness: 10, lines: 1, score: 500, pieces: 10, survivalRate: 0, maxedOutRate: 0,
    })),
    dispose() {},
  };
  const trainer = new Trainer({ config: { ...FAST, seed: 5 }, evaluator: ordinary, storage: null });
  await trainer.start(3);
  assert.equal(trainer.solved, false);
  assert.equal(trainer.generation, 3);
});

test('each generation reports the average score of its population', () => {
  const ga = new GA({ ...FAST, populationSize: 4 });
  const stats = ga.submit([
    { fitness: 1, lines: 0, score: 100 },
    { fitness: 2, lines: 0, score: 200 },
    { fitness: 3, lines: 0, score: 300 },
    { fitness: 4, lines: 0, score: 400 },
  ]);
  assert.equal(stats.meanScore, 250);
});

test('progress is announced when a generation starts, not only as it lands', async () => {
  // The bar used to hang full between generations because nothing said one
  // had begun.
  const seen = [];
  const slow = {
    size: 1,
    evaluate: async (genomes, opts, onProgress) => {
      const results = genomes.map(() => ({ fitness: 1, lines: 0, score: 1, pieces: 1, survivalRate: 0, maxedOutRate: 0 }));
      if (onProgress) onProgress(genomes.length, genomes.length, results);
      return results;
    },
    dispose() {},
  };
  const trainer = new Trainer({
    config: { ...FAST, seed: 6 },
    evaluator: slow,
    storage: null,
    onProgress: (p) => seen.push(p.done),
  });
  await trainer.start(2);
  assert.ok(seen.includes(0), `a generation must announce itself at zero, saw ${JSON.stringify(seen)}`);
});

test('the counter ceiling sits well above the bar, so scores keep spreading', () => {
  // With the two equal, every strong genome would score exactly the ceiling
  // and selection between them would collapse — the saturation problem again,
  // one level up.
  assert.ok(MAX_SCORE >= 100_000_000 * 2, `ceiling ${MAX_SCORE} leaves no headroom above the target`);
});

test('a champion short of the target is never even checked', async () => {
  let verifications = 0;
  const evaluator = {
    size: 1,
    evaluate: async (genomes, opts, onProgress) => {
      if (opts?.verify) { verifications += 1; return [{ passed: true, played: 10, games: 10, failedAt: -1 }]; }
      // Comfortably good, but an order of magnitude below the bar.
      const results = genomes.map(() => ({ fitness: 1e9, lines: 0, score: 9_000_000, pieces: 100, survivalRate: 1, maxedOutRate: 0 }));
      if (onProgress) onProgress(genomes.length, genomes.length, results);
      return results;
    },
    dispose() {},
  };
  const trainer = new Trainer({ config: { ...FAST, seed: 9 }, evaluator, storage: null });
  await trainer.start(3);
  assert.equal(verifications, 0, 'verification is expensive and must not run speculatively');
  assert.equal(trainer.solved, false);
});

test('two games keep separate checkpoints and never overwrite each other', async () => {
  const memory = new Map();
  const storage = {
    getItem: (k) => memory.get(k) ?? null,
    setItem: (k, v) => memory.set(k, v),
    removeItem: (k) => memory.delete(k),
  };
  const plain = { size: 1, evaluate: async (g) => g.map(() => ({ fitness: 1, lines: 0, score: 1, pieces: 1, survivalRate: 0, maxedOutRate: 0 })), dispose() {} };

  const flat = new Trainer({ config: { ...FAST, seed: 1 }, evaluator: plain, storage });
  await flat.start(2);
  const solid = new Trainer({ config: { ...FAST, seed: 2 }, evaluator: plain, storage, storageKey: 'other-game' });
  await solid.start(4);

  assert.equal(memory.size, 2, 'each game writes its own entry');

  const flatBack = Trainer.load({ evaluator: plain, storage });
  const solidBack = Trainer.load({ evaluator: plain, storage, storageKey: 'other-game' });
  assert.equal(flatBack.generation, 2, 'the first run resumes where it stopped');
  assert.equal(solidBack.generation, 4, 'and so does the second, independently');

  Trainer.clear(storage, 'other-game');
  assert.ok(Trainer.load({ evaluator: plain, storage }), 'clearing one must leave the other');
  assert.equal(Trainer.load({ evaluator: plain, storage, storageKey: 'other-game' }), null);
});

test('suspending frees the workers and voids the generation in flight', async () => {
  let disposed = 0;
  let resolveEvaluation;
  const stalled = {
    size: 4,
    evaluate: (genomes) => new Promise((resolve) => {
      resolveEvaluation = () => resolve(genomes.map(() => ({
        fitness: 1, lines: 0, score: 1, pieces: 1, survivalRate: 0, maxedOutRate: 0,
      })));
    }),
    dispose() { disposed += 1; },
  };

  const trainer = new Trainer({ config: { ...FAST, seed: 12 }, evaluator: stalled, storage: null });
  trainer.start();
  await new Promise((r) => setTimeout(r, 10));

  trainer.suspend();
  assert.equal(disposed, 1, 'the pool must be released, not left running');
  assert.equal(trainer.running, false);
  assert.equal(trainer.suspended, true);

  // The abandoned generation must not be folded in when it finally answers.
  resolveEvaluation();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(trainer.generation, 0, 'work from a suspended run is discarded');
});

test('resuming carries on with the population it had', async () => {
  const quick = {
    size: 1,
    evaluate: async (genomes) => genomes.map((g, i) => ({
      fitness: i, lines: 0, score: i, pieces: 1, survivalRate: 0, maxedOutRate: 0,
    })),
    dispose() {},
  };
  const trainer = new Trainer({ config: { ...FAST, seed: 13 }, evaluator: quick, storage: null });
  await trainer.start(2);
  const generation = trainer.generation;
  const population = trainer.ga.genomes();

  trainer.suspend();
  assert.equal(trainer.suspended, true);

  trainer.resume({ ...quick });
  await new Promise((r) => setTimeout(r, 40));
  trainer.stop();

  assert.equal(trainer.suspended, false);
  assert.ok(trainer.generation >= generation, 'it carries on rather than restarting');
  assert.equal(trainer.ga.population.length, population.length);
});

test('a new champion is confirmed even after an earlier one failed', async () => {
  // The bug this covers: the gate was "no confirmation has happened yet",
  // which after one failure was false for ever, so a run could never be
  // confirmed again however much better it became.
  let attempts = 0;
  let generation = 0;
  const evaluator = {
    size: 1,
    evaluate: async (genomes, opts, onProgress) => {
      if (opts?.verify) {
        attempts += 1;
        return [attempts === 1
          ? { passed: false, played: 2, games: 10, failedAt: 1 }
          : { passed: true, played: 10, games: 10, failedAt: -1 }];
      }
      // A genuinely better champion every generation, so there is something
      // new to confirm each time.
      generation += 1;
      const results = genomes.map((g, i) => ({
        fitness: generation * 1e9 + i,
        lines: 0,
        score: 200_000_000 + generation,
        pieces: 50,
        survivalRate: 1,
        maxedOutRate: 0,
      }));
      if (onProgress) onProgress(genomes.length, genomes.length, results);
      return results;
    },
    dispose() {},
  };

  const trainer = new Trainer({ config: { ...FAST, seed: 21 }, evaluator, storage: null });
  await trainer.start(6);
  await new Promise((r) => setTimeout(r, 40));

  assert.ok(attempts >= 2, `a later champion must also be checked, saw ${attempts} attempts`);
  assert.equal(trainer.solved, true, 'and passing must end the run');
});

test('the same champion is never put through ten long games twice', async () => {
  let attempts = 0;
  const evaluator = {
    size: 1,
    evaluate: async (genomes, opts, onProgress) => {
      if (opts?.verify) {
        attempts += 1;
        return [{ passed: false, played: 1, games: 10, failedAt: 0 }];
      }
      // An unchanging champion: elitism carries identical weights forward.
      const results = genomes.map(() => ({
        fitness: 500, lines: 0, score: 150_000_000, pieces: 50, survivalRate: 1, maxedOutRate: 0,
      }));
      if (onProgress) onProgress(genomes.length, genomes.length, results);
      return results;
    },
    dispose() {},
  };

  const trainer = new Trainer({ config: { ...FAST, seed: 22 }, evaluator, storage: null });
  await trainer.start(5);
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(attempts, 1, `confirmation is expensive and must not repeat, saw ${attempts}`);
});

test('a confirmed run stops checking and keeps the result that confirmed it', async () => {
  // A generation already in flight when the confirmation passed used to
  // start another one, overwriting the passing result with a fresh attempt
  // sitting at zero of ten.
  let attempts = 0;
  let generation = 0;
  const evaluator = {
    size: 1,
    evaluate: async (genomes, opts, onProgress) => {
      if (opts?.verify) {
        attempts += 1;
        return [{ passed: true, played: 10, games: 10, failedAt: -1 }];
      }
      generation += 1;
      const results = genomes.map((g, i) => ({
        fitness: generation * 1e9 + i, lines: 0, score: 500_000_000,
        pieces: 20, survivalRate: 1, maxedOutRate: 1,
      }));
      if (onProgress) onProgress(genomes.length, genomes.length, results);
      return results;
    },
    dispose() {},
  };

  const trainer = new Trainer({ config: { ...FAST, seed: 31 }, evaluator, storage: null });
  await trainer.start(5);
  await new Promise((r) => setTimeout(r, 40));

  assert.equal(trainer.solved, true);
  assert.equal(attempts, 1, `one confirmation is enough, saw ${attempts}`);
  assert.equal(trainer.verifying.passed, true, 'the passing result must survive');
  assert.equal(trainer.verifying.done, 10, 'and report the games it actually played');
});
