// Work scheduling for a pool of workers, shared by the browser pool and the
// CLI's worker_threads pool so the policy exists in one place.
//
// Genomes are handed out on demand rather than split up front. Evaluation cost
// varies enormously — a strong genome survives the whole piece cap while a weak
// one dies in twenty pieces — so a static split leaves most of the pool idle
// waiting for whichever chunk happened to get the survivors.

/**
 * @param {unknown[]} workers opaque worker handles
 * @param {(worker: unknown, genomes: number[][], opts: object) => Promise<object[]>} run
 * @param {{batchSize?: number}} options
 */
export function createPool(workers, run, options = {}) {
  const { batchSize = 1 } = options;

  return {
    size: workers.length,

    async evaluate(genomes, opts) {
      const results = new Array(genomes.length);
      let next = 0;

      await Promise.all(workers.map(async (worker) => {
        while (next < genomes.length) {
          const start = next;
          next = Math.min(genomes.length, next + batchSize);
          const slice = genomes.slice(start, next);
          const out = await run(worker, slice, opts);
          for (let i = 0; i < out.length; i++) results[start + i] = out[i];
        }
      }));

      return results;
    },
  };
}
