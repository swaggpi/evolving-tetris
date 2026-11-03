// Champion archive: a copy of the best genome each time it improves, so an
// earlier version can be loaded and fought.

import { GENOME_VERSION } from './features.js';

export const ARCHIVE_KEY = 'tetris-ga-checkpoints-v1';
const MAX_ENTRIES = 24;

export class CheckpointStore {
  constructor(storage = typeof localStorage !== 'undefined' ? localStorage : null) {
    this.storage = storage;
    this.entries = this._read();
  }

  _read() {
    try {
      const raw = this.storage?.getItem(ARCHIVE_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed.filter((e) => e.version === GENOME_VERSION) : [];
    } catch {
      return [];
    }
  }

  _write() {
    try {
      this.storage?.setItem(ARCHIVE_KEY, JSON.stringify(this.entries));
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Record a champion. Returns the stored entry, or null if it was not an
   * improvement worth keeping.
   */
  record({ generation, weights, lines, score, fitness, label = null }) {
    const bestSoFar = this.best();
    if (bestSoFar && fitness <= bestSoFar.fitness) return null;
    const entry = {
      version: GENOME_VERSION,
      id: `gen-${generation}`,
      label: label ?? `gen ${generation}`,
      generation,
      weights: Array.from(weights),
      lines,
      score,
      fitness,
      savedAt: Date.now(),
    };
    this.entries.push(entry);
    // Thin the middle: the first and latest champions are the matchup worth
    // keeping, and the quota is small.
    while (this.entries.length > MAX_ENTRIES) this.entries.splice(Math.floor(this.entries.length / 2), 1);
    this._write();
    return entry;
  }

  best() {
    return this.entries.reduce((a, b) => (!a || b.fitness > a.fitness ? b : a), null);
  }

  get(id) { return this.entries.find((e) => e.id === id) ?? null; }

  list() { return this.entries.slice().sort((a, b) => a.generation - b.generation); }

  clear() {
    this.entries = [];
    try { this.storage?.removeItem(ARCHIVE_KEY); } catch { /* nothing to do */ }
  }

  /** Export/import as a file. */
  toJSON() { return JSON.stringify({ version: GENOME_VERSION, entries: this.entries }, null, 2); }

  importJSON(json) {
    const parsed = typeof json === 'string' ? JSON.parse(json) : json;
    const incoming = (parsed.entries ?? []).filter((e) => e.version === GENOME_VERSION);
    if (incoming.length === 0) throw new Error('no compatible checkpoints in that file');
    const byId = new Map(this.entries.map((e) => [e.id, e]));
    for (const e of incoming) byId.set(e.id, e);
    this.entries = [...byId.values()];
    this._write();
    return incoming.length;
  }
}
