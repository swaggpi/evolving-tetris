#!/usr/bin/env node
// Train from the command line and write the champion to JSON. The website
// ships that file as its pretrained starting point.

import { Worker } from 'node:worker_threads';
import { availableParallelism } from 'node:os';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Trainer } from '../src/trainer.js';
import { FEATURE_NAMES, GENOME_VERSION } from '../src/features.js';
import { evaluateGenome } from '../src/evaluate.js';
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
};

function nodePoolEvaluator(size) {
  const url = new URL('./node-worker.js', import.meta.url);
  const workers = Array.from({ length: size }, () => new Worker(fileURLToPath(url)));
  let nextId = 0;
  const runOn = (worker, genomes, opts) => new Promise((resolve, reject) => {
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
  return {
    size,
    async evaluate(genomes, opts) {
      const chunk = Math.ceil(genomes.length / size);
      const chunks = [];
      for (let i = 0; i < genomes.length; i += chunk) chunks.push(genomes.slice(i, i + chunk));
      const done = await Promise.all(chunks.map((c, i) => runOn(workers[i], c, opts)));
      return done.flat();
    },
    dispose() { for (const w of workers) w.terminate(); },
  };
}

const workers = Number(args.workers ?? Math.max(1, availableParallelism() - 1));
const evaluator = nodePoolEvaluator(workers);
const started = Date.now();

function writeChampion(trainer, holdout = null) {
  const best = trainer.best;
  if (!best) return;
  writeFileSync(out, `${JSON.stringify({
    version: GENOME_VERSION,
    featureNames: FEATURE_NAMES,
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
  onGeneration(stats, t) {
    const secs = ((Date.now() - started) / 1000).toFixed(0);
    process.stdout.write(
      `gen ${String(stats.generation).padStart(3)}  best ${stats.bestLines.toFixed(1).padStart(8)} lines` +
      `  mean ${stats.meanFitness.toFixed(1).padStart(8)}  median ${stats.medianLines.toFixed(1).padStart(7)}` +
      `  cap ${String(stats.maxPieces).padStart(6)}${stats.saturated ? '*' : ' '}  ${secs}s\n`,
    );
    writeChampion(t);
    if (budgetMs && Date.now() - started >= budgetMs) {
      process.stdout.write(`time budget reached after ${secs}s, stopping\n`);
      t.stop();
    }
  },
});

console.log(`training: ${JSON.stringify(config)} on ${workers} workers, ${generations} generations`);
console.log('piece cap grows automatically whenever the champion reaches its line ceiling');
await trainer.start(generations);
evaluator.dispose();

const best = trainer.best;
console.log('\nchampion weights:');
FEATURE_NAMES.forEach((n, i) => console.log(`  ${n.padEnd(18)} ${best.weights[i].toFixed(4)}`));

// Hold-out check: unseen seeds, so the reported number is not the one the GA
// was selected on.
const holdout = evaluateGenome(Float64Array.from(best.weights), {
  seeds: [90001, 90002, 90003, 90004, 90005],
  maxPieces: Number(args.holdoutPieces ?? 2000),
});
const baseline = evaluateGenome(BASELINE_WEIGHTS, {
  seeds: [90001, 90002, 90003, 90004, 90005],
  maxPieces: Number(args.holdoutPieces ?? 2000),
});
console.log(`\nheld-out (5 unseen seeds, ${args.holdoutPieces ?? 2000} pieces):`);
console.log(`  evolved   ${holdout.lines.toFixed(1)} lines, survived ${(holdout.survivalRate * 100).toFixed(0)}%`);
console.log(`  baseline  ${baseline.lines.toFixed(1)} lines, survived ${(baseline.survivalRate * 100).toFixed(0)}%`);

writeChampion(trainer, {
  seeds: 5,
  maxPieces: Number(args.holdoutPieces ?? 2000),
  lines: holdout.lines,
  survivalRate: holdout.survivalRate,
});
console.log(`\nwrote ${out}`);
