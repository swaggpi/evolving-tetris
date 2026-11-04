#!/usr/bin/env node
// Train from the command line and write the champion to JSON. The website
// ships that file as its pretrained starting point.

import { Worker } from 'node:worker_threads';
import { availableParallelism } from 'node:os';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Trainer } from '../src/trainer.js';
import { createPool } from '../src/pool.js';
import { FEATURE_NAMES, GENOME_VERSION } from '../src/features.js';
import { FEATURE_NAMES_3D, GENOME_VERSION_3D } from '../src3d/features3d.js';
import { evaluateGenome } from '../src/evaluate.js';
import { evaluateGenome3D } from '../src3d/evaluate3d.js';
import { BASELINE_WEIGHTS } from '../src/agent.js';

const args = Object.fromEntries(
  process.argv.slice(2).map((a) => {
    const [k, v = 'true'] = a.replace(/^--/, '').split('=');
    return [k, v];
  }),
);

const generations = Number(args.generations ?? 30);
const out = args.out ?? 'web/pretrained.json';
// A long run should never be all-or-nothing: stop it whenever you like and the
// best genome so far is already on disk.
const budgetMs = Number(args.maxMinutes ?? 0) * 60_000;
const config = {
  populationSize: Number(args.population ?? 60),
  gamesPerGenome: Number(args.games ?? 3),
  maxPieces: Number(args.pieces ?? 300),
  lookahead: Number(args.lookahead ?? 0),
  seed: Number(args.seed ?? 1234),
  game: args.game ?? '2d',
};

function nodePoolEvaluator(size) {
  const url = new URL('./node-worker.js', import.meta.url);
  const workers = Array.from({ length: size }, () => new Worker(fileURLToPath(url)));
  let nextId = 0;

  const run = (worker, genomes, opts) => new Promise((resolve, reject) => {
    const id = nextId++;
    const onMessage = (msg) => {
      if (msg.id !== id) return;
      worker.off('message', onMessage);
      if (msg.error) reject(new Error(msg.error));
      else resolve(msg.results);
    };
    worker.on('message', onMessage);
    worker.postMessage({ id, genomes, ...opts });
  });

  const pool = createPool(workers, run);
  return {
    size: pool.size,
    evaluate: (genomes, opts) => pool.evaluate(genomes, opts),
    dispose() { for (const w of workers) w.terminate(); },
  };
}

const workers = Number(args.workers ?? Math.max(1, availableParallelism() - 1));
const evaluator = nodePoolEvaluator(workers);
const started = Date.now();

function writeChampion(trainer, holdout = null) {
  const best = trainer.best;
  if (!best) return;
  // The two games have their own feature sets and their own versions; a file
  // stamped with the wrong one is rejected by the page as incompatible.
  const solid = config.game === '3d';
  writeFileSync(out, `${JSON.stringify({
    version: solid ? GENOME_VERSION_3D : GENOME_VERSION,
    game: config.game,
    featureNames: solid ? FEATURE_NAMES_3D : FEATURE_NAMES,
    trainedAt: new Date().toISOString(),
    config,
    generations: trainer.generation,
    generation: best.generation,
    weights: best.weights,
    trainingLines: best.lines,
    holdout,
    history: trainer.ga.history,
  }, null, 2)}\n`);
}

const trainer = new Trainer({
  config,
  evaluator,
  storage: null,
  // The run ends when a champion clears the target in every one of its
  // confirmation games, so say what each attempt did.
  onVerify(state) {
    if (state.passed === null) {
      process.stdout.write(`     confirming the champion over ${state.games} unseen games…\n`);
    } else if (state.passed) {
      process.stdout.write(`     CONFIRMED: ${state.games}/${state.games} games past the target — run complete\n`);
    } else {
      process.stdout.write(`     not yet: fell short on game ${state.done} of ${state.games}\n`);
    }
  },
  onGeneration(stats, t) {
    const secs = ((Date.now() - started) / 1000).toFixed(0);
    process.stdout.write(
      `gen ${String(stats.generation).padStart(3)}  best ${Math.round(stats.bestScore).toLocaleString().padStart(9)} pts` +
      `  (${stats.bestLines.toFixed(0).padStart(5)} lines)  avg ${Math.round(stats.meanScore).toLocaleString().padStart(11)} pts` +
      `${stats.maxedOut ? '  MAXED' : ''}` +
      `  cap ${String(stats.maxPieces).padStart(6)}${stats.saturated ? '*' : ' '}  ${secs}s\n`,
    );
    writeChampion(t);
    if (budgetMs && Date.now() - started >= budgetMs) {
      process.stdout.write(`time budget reached after ${secs}s, stopping\n`);
      t.stop();
    }
  },
});

// --from seeds one genome from an existing champion. The rest stay random,
// so the run keeps its diversity while starting from what is already known.
if (args.from) {
  const seedFile = JSON.parse(readFileSync(args.from, 'utf8'));
  trainer.ga.population[0] = Float64Array.from(seedFile.weights);
  console.log(`seeded one genome from ${args.from} (generation ${seedFile.generation}, ${Math.round(seedFile.trainingLines ?? 0)} lines)`);
}

console.log(`training: ${JSON.stringify(config)} on ${workers} workers, ${generations} generations`);
console.log('piece cap grows automatically whenever the champion reaches its line ceiling');
await trainer.start(generations);
evaluator.dispose();

const best = trainer.best;
console.log('\nchampion weights:');
const names = config.game === '3d' ? FEATURE_NAMES_3D : FEATURE_NAMES;
names.forEach((n, i) => console.log(`  ${n.padEnd(18)} ${best.weights[i].toFixed(4)}`));

// Hold-out check: unseen seeds, so the reported number is not the one the GA
// was selected on.
const holdoutOpts = { seeds: [90001, 90002, 90003, 90004, 90005], maxPieces: Number(args.holdoutPieces ?? 2000) };
const holdout = config.game === '3d'
  ? evaluateGenome3D(Float64Array.from(best.weights), holdoutOpts)
  : evaluateGenome(Float64Array.from(best.weights), holdoutOpts);
// There is no hand-tuned 3D vector to compare against, so 3D prints no
// baseline rather than printing the champion's own figures twice.
const baseline = config.game === '3d' ? null : evaluateGenome(BASELINE_WEIGHTS, holdoutOpts);
console.log(`\nconfirmation: ${trainer.solved ? 'passed' : 'not passed'}`
  + `${trainer.verifying ? ` (${trainer.verifying.done}/${trainer.verifying.games} games)` : ''}`);
console.log(`\nheld-out (5 unseen seeds, ${args.holdoutPieces ?? 2000} pieces):`);
console.log(`  evolved   ${Math.round(holdout.score).toLocaleString()} pts, ${holdout.lines.toFixed(0)} lines, maxed out ${(holdout.maxedOutRate * 100).toFixed(0)}%`);
if (baseline) {
  console.log(`  baseline  ${Math.round(baseline.score).toLocaleString()} pts, ${baseline.lines.toFixed(0)} lines`);
}

writeChampion(trainer, {
  seeds: 5,
  maxPieces: Number(args.holdoutPieces ?? 2000),
  score: holdout.score,
  lines: holdout.lines,
  survivalRate: holdout.survivalRate,
  maxedOutRate: holdout.maxedOutRate,
});
console.log(`\nwrote ${out}`);
