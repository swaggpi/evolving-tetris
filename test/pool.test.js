import test from 'node:test';
import assert from 'node:assert/strict';
import { createPool } from '../src/pool.js';

const immediate = (worker, genomes) => Promise.resolve(genomes.map((g) => ({ fitness: g[0] })));

test('results come back in population order, whoever computed them', async () => {
  const pool = createPool(['a', 'b', 'c'], immediate);
  const genomes = Array.from({ length: 17 }, (_, i) => [i]);
  const results = await pool.evaluate(genomes, {});
  assert.equal(results.length, 17);
  assert.deepEqual(results.map((r) => r.fitness), genomes.map((g) => g[0]));
});

test('every genome is evaluated exactly once', async () => {
  const seen = [];
  const counting = (worker, genomes) => {
    seen.push(...genomes.map((g) => g[0]));
    return Promise.resolve(genomes.map((g) => ({ fitness: g[0] })));
  };
  const pool = createPool([1, 2, 3, 4, 5], counting);
  await pool.evaluate(Array.from({ length: 23 }, (_, i) => [i]), {});
  assert.deepEqual(seen.sort((a, b) => a - b), Array.from({ length: 23 }, (_, i) => i));
});

test('a slow genome does not idle the rest of the pool', async () => {
  // One genome takes far longer than the others. With work handed out on
  // demand, the remaining workers must keep draining the queue meanwhile.
  let inFlight = 0;
  let peak = 0;
  const run = async (worker, genomes) => {
    inFlight += 1;
    peak = Math.max(peak, inFlight);
    await new Promise((r) => setTimeout(r, genomes[0][0] === 0 ? 60 : 1));
    inFlight -= 1;
    return genomes.map((g) => ({ fitness: g[0] }));
  };
  const pool = createPool([1, 2, 3, 4], run);
  await pool.evaluate(Array.from({ length: 20 }, (_, i) => [i]), {});
  assert.ok(peak > 1, 'workers must run concurrently');
});

test('a pool with more workers than genomes still returns every result', async () => {
  const pool = createPool([1, 2, 3, 4, 5, 6, 7, 8], immediate);
  const results = await pool.evaluate([[0], [1]], {});
  assert.deepEqual(results.map((r) => r.fitness), [0, 1]);
});

test('an empty population resolves without dispatching work', async () => {
  let calls = 0;
  const pool = createPool([1, 2], (w, g) => { calls += 1; return immediate(w, g); });
  assert.deepEqual(await pool.evaluate([], {}), []);
  assert.equal(calls, 0);
});
