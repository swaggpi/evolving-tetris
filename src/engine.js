// Tetris core: pure logic, no DOM, no dependencies. Runs identically in the
// browser and in Node.

import { CELLS, PIECE_ID, PIECE_NAMES, SPAWN_X, SPAWN_Y, kicks } from './pieces.js';
import { clearFullRows, createCells, fromRows, toRows, writeCells } from './board.js';

export const Action = {
  LEFT: 'left',
  RIGHT: 'right',
  CW: 'cw',
  CCW: 'ccw',
  SOFT_DROP: 'softDrop',
  HARD_DROP: 'hardDrop',
  HOLD: 'hold',
};

/**
 * The score counter stops here. It exists only so a game cannot run for ever;
 * it is deliberately far above the bar a run has to clear, because once a
 * population starts reaching the ceiling every strong genome scores exactly
 * the same and there is nothing left to select between them.
 */
export const MAX_SCORE = 1_000_000_000;

/**
 * What a single game must score to count as solved. Verification asks for
 * this in every one of its games, and the headroom between here and the
 * ceiling is what keeps fitness discriminating as genomes get good.
 */
export const SOLVE_TARGET = 100_000_000;

const LINE_SCORES = [0, 100, 300, 500, 800];
const TSPIN_SCORES = [400, 800, 1200, 1600];
// Indexed by lines cleared, like TSPIN_SCORES: 0 lines, single, double.
const TSPIN_MINI_SCORES = [100, 200, 400, 0];

/** Deterministic PRNG so a generation can be replayed exactly. */
export function mulberry32(seed) {
  let a = seed >>> 0;
  const next = function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    next.state = a;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  // Exposed so clone() and serialize() can reproduce the stream exactly; a
  // closure-only counter would make a clone silently advance its parent's RNG.
  next.state = a;
  return next;
}

/** Milliseconds a piece takes to fall one cell at the given level. */
export function gravityMs(level) {
  const seconds = Math.pow(0.8 - (level - 1) * 0.007, level - 1);
  return Math.max(1, seconds * 1000);
}

const Y_OFFSET = 4;
/** Action ids stored in the BFS parent trail; index 0 means "no action". */
const SEARCH_ACTIONS = [Action.LEFT, Action.RIGHT, Action.CW, Action.CCW, Action.SOFT_DROP];

/**
 * Reused BFS buffers. `seen` holds a per-search stamp rather than a flag, so a
 * search costs no clearing pass: the previous search's marks simply do not
 * match the new stamp.
 */
let SCRATCH = null;
function scratch(capacity) {
  if (!SCRATCH || SCRATCH.capacity < capacity) {
    SCRATCH = {
      capacity,
      stamp: 0,
      seen: new Int32Array(capacity),
      parent: new Int32Array(capacity),
      action: new Uint8Array(capacity),
      order: new Int32Array(capacity),
      rots: new Uint8Array(capacity),
      xs: new Int16Array(capacity),
      ys: new Int16Array(capacity),
    };
  } else if (SCRATCH.stamp >= 0x7ffffffe) {
    SCRATCH.seen.fill(0);
    SCRATCH.stamp = 0;
  }
  return SCRATCH;
}

export class Tetris {
  constructor(options = {}) {
    const {
      width = 10,
      height = 20,
      seed = (Math.random() * 2 ** 32) >>> 0,
      previewCount = 5,
      lockDelayMs = 500,
      maxLockResets = 15,
      maxScore = MAX_SCORE,
    } = options;

    this.width = width;
    this.height = height;
    this.previewCount = previewCount;
    this.lockDelayMs = lockDelayMs;
    this.maxLockResets = maxLockResets;
    this.maxScore = maxScore;
    /** True when the score counter has been maxed out: a win, not a loss. */
    this.maxedOut = false;
    this.seed = seed >>> 0;

    this.rng = mulberry32(this.seed);
    this.bag = [];
    /** Flat width*height board; use rows() for an array-of-rows view. */
    this.cells = createCells(width, height);
    this.queue = [];
    this.hold = null;
    this.holdUsed = false;
    this.active = null;

    this.score = 0;
    this.lines = 0;
    this.level = 1;
    this.combo = -1;
    this.backToBack = false;
    this.over = false;

    /** Result of the last lock. */
    this.lastClear = null;
    this.stats = { pieces: 0, clears: [0, 0, 0, 0, 0], tspins: 0, holds: 0 };

    this._lastMoveWasRotation = false;
    this._lastKickIndex = 0;
    this._gravityAcc = 0;
    this._lockAcc = 0;
    this._lockResets = 0;

    this._refillQueue();
    this._spawn();
  }

  // ---------------------------------------------------------------- randomiser

  _refillQueue() {
    while (this.queue.length <= this.previewCount) {
      if (this.bag.length === 0) {
        this.bag = PIECE_NAMES.slice();
        for (let i = this.bag.length - 1; i > 0; i--) {
          const j = Math.floor(this.rng() * (i + 1));
          [this.bag[i], this.bag[j]] = [this.bag[j], this.bag[i]];
        }
      }
      this.queue.push(this.bag.pop());
    }
  }

  _spawn(name = null) {
    const piece = name ?? this.queue.shift();
    this._refillQueue();
    this.active = { name: piece, rot: 0, x: SPAWN_X[piece], y: SPAWN_Y[piece] };
    this._lastMoveWasRotation = false;
    this._lastKickIndex = 0;
    this._gravityAcc = 0;
    this._lockAcc = 0;
    this._lockResets = 0;
    // Block out: the new piece has nowhere to stand. It stays at its spawn
    // square rather than being nudged upwards, so a renderer never draws a
    // piece sitting inside the stack.
    if (this.collides(this.active)) this.over = true;
    return this.active;
  }

  // ------------------------------------------------------------------ geometry

  /** Absolute [x, y] cells of a piece state. y may be negative (above board). */
  cellsOf(piece) {
    return CELLS[piece.name][piece.rot].map(([dx, dy]) => [piece.x + dx, piece.y + dy]);
  }

  /** Hot path: reads the offset table directly, allocating nothing. */
  collidesAt(name, rot, px, py) {
    const offsets = CELLS[name][rot];
    const { width, height, cells } = this;
    for (let i = 0; i < offsets.length; i++) {
      const x = px + offsets[i][0];
      const y = py + offsets[i][1];
      if (x < 0 || x >= width || y >= height) return true;
      if (y >= 0 && cells[y * width + x] !== 0) return true;
    }
    return false;
  }

  /** Array-of-rows view of the board. */
  rows() { return toRows(this.cells, this.width, this.height); }

  collides(piece) {
    return this.collidesAt(piece.name, piece.rot, piece.x, piece.y);
  }

  /** Lowest y the active piece can reach straight down from where it is. */
  ghostY() {
    if (!this.active) return null;
    let y = this.active.y;
    while (!this.collides({ ...this.active, y: y + 1 })) y += 1;
    return y;
  }

  isGrounded(piece = this.active) {
    return piece ? this.collides({ ...piece, y: piece.y + 1 }) : false;
  }

  // ------------------------------------------------------------------- actions

  move(dx) {
    if (this.over || !this.active) return false;
    const next = { ...this.active, x: this.active.x + dx };
    if (this.collides(next)) return false;
    this.active = next;
    this._lastMoveWasRotation = false;
    this._touchLockTimer();
    return true;
  }

  rotate(dir) {
    if (this.over || !this.active) return false;
    const from = this.active.rot;
    const to = (from + (dir > 0 ? 1 : 3)) % 4;
    const table = kicks(this.active.name, from, to);
    for (let i = 0; i < table.length; i++) {
      const [dx, dy] = table[i];
      const next = { ...this.active, rot: to, x: this.active.x + dx, y: this.active.y + dy };
      if (!this.collides(next)) {
        this.active = next;
        this._lastMoveWasRotation = true;
        this._lastKickIndex = i;
        this._touchLockTimer();
        return true;
      }
    }
    return false;
  }

  /** One cell down. Returns false when the piece is already resting. */
  softDrop(scoring = true) {
    if (this.over || !this.active) return false;
    const next = { ...this.active, y: this.active.y + 1 };
    if (this.collides(next)) return false;
    this.active = next;
    this._lastMoveWasRotation = false;
    if (scoring) this.score += 1;
    return true;
  }

  hardDrop() {
    if (this.over || !this.active) return null;
    const target = this.ghostY();
    const distance = target - this.active.y;
    this.score += 2 * distance;
    this.active.y = target;
    // Only an actual fall cancels a spin. A rotation that kicks the piece
    // straight into its resting place leaves nothing to drop, and clearing the
    // flag unconditionally here meant no T-spin was ever credited: every path
    // from legalPlacements() ends in a hard drop.
    if (distance > 0) this._lastMoveWasRotation = false;
    return this.lock();
  }

  holdPiece() {
    if (this.over || !this.active || this.holdUsed) return false;
    const swap = this.hold;
    this.hold = this.active.name;
    this.holdUsed = true;
    this.stats.holds += 1;
    this._spawn(swap ?? undefined);
    return true;
  }

  /** Apply a single discrete action. Convenience for keyboard and for AIs. */
  step(action) {
    switch (action) {
      case Action.LEFT: return this.move(-1);
      case Action.RIGHT: return this.move(1);
      case Action.CW: return this.rotate(1);
      case Action.CCW: return this.rotate(-1);
      case Action.SOFT_DROP: return this.softDrop();
      case Action.HARD_DROP: return this.hardDrop();
      case Action.HOLD: return this.holdPiece();
      default: throw new Error(`unknown action: ${action}`);
    }
  }

  // ------------------------------------------------------------- real-time play

  /**
   * Advance the clock by dtMs: applies gravity and the lock delay.
   * Pure-AI callers can ignore this entirely and use applyPlacement/hardDrop.
   */
  tick(dtMs) {
    if (this.over || !this.active) return;
    if (this.isGrounded()) {
      this._lockAcc += dtMs;
      if (this._lockAcc >= this.lockDelayMs) this.lock();
      return;
    }
    this._gravityAcc += dtMs;
    const stepMs = gravityMs(this.level);
    while (this._gravityAcc >= stepMs && !this.isGrounded()) {
      this._gravityAcc -= stepMs;
      this.softDrop(false);
      // Only falling a row earns a fresh lock delay and new resets. Clearing
      // the timer merely for being airborne let a piece rotate in a notch
      // forever: a T is ungrounded in one rotation and grounded in the next,
      // so spinning it reset the timer every few frames, around the cap.
      this._lockAcc = 0;
      this._lockResets = 0;
    }
  }

  _touchLockTimer() {
    if (this.isGrounded() && this._lockResets < this.maxLockResets) {
      this._lockResets += 1;
      this._lockAcc = 0;
    }
  }

  // --------------------------------------------------------------------- locking

  lock() {
    if (this.over || !this.active) return null;
    const piece = this.active;
    const cells = this.cellsOf(piece);
    const spin = this._detectTSpin(piece);

    // Lock out: any cell coming to rest above the playfield means the stack
    // has reached the ceiling. The field has no buffer rows above row 0, so
    // those cells cannot be stored; ending the game is the honest outcome,
    // where writing only the part that fits would silently delete blocks.
    if (cells.some(([, y]) => y < 0)) {
      this.over = true;
      this.active = null;
      this.lastClear = { lines: 0, rows: [], spin, lockOut: true, score: 0 };
      return this.lastClear;
    }

    writeCells(this.cells, this.width, cells, PIECE_ID[piece.name]);
    const rows = clearFullRows(this.cells, this.width, this.height);

    const gained = this._applyScore(rows.length, spin);
    this.lines += rows.length;
    this.level = Math.floor(this.lines / 10) + 1;
    this.stats.pieces += 1;
    this.stats.clears[rows.length] += 1;
    if (spin) this.stats.tspins += 1;

    this.lastClear = { lines: rows.length, rows, spin, lockOut: false, score: gained };
    this.holdUsed = false;
    this.active = null;

    // Maxing out ends the game the way it ends on a real machine: the counter
    // stops and there is nothing left to play for.
    if (this.score >= this.maxScore) {
      this.score = this.maxScore;
      this.maxedOut = true;
      this.over = true;
      return this.lastClear;
    }

    this._spawn();
    return this.lastClear;
  }

  _applyScore(cleared, spin) {
    const before = this.score;
    const difficult = cleared === 4 || (spin !== null && cleared > 0);

    if (cleared > 0) {
      let base;
      if (spin === 'full') base = TSPIN_SCORES[cleared];
      else if (spin === 'mini') base = TSPIN_MINI_SCORES[cleared];
      else base = LINE_SCORES[cleared];
      if (difficult && this.backToBack) base = Math.floor(base * 1.5);
      this.score += base * this.level;
      this.combo += 1;
      if (this.combo > 0) this.score += 50 * this.combo * this.level;
      this.backToBack = difficult;
    } else {
      if (spin === 'full') this.score += 400 * this.level;
      else if (spin === 'mini') this.score += 100 * this.level;
      this.combo = -1;
    }
    return this.score - before;
  }

  /** Returns 'full', 'mini' or null using the 3-corner rule. */
  _detectTSpin(piece) {
    if (piece.name !== 'T' || !this._lastMoveWasRotation) return null;
    const cx = piece.x + 1;
    const cy = piece.y + 1;
    const blocked = (x, y) => x < 0 || x >= this.width || y >= this.height
      || (y >= 0 && this.cells[y * this.width + x] !== 0);
    // Corners in spawn order: NW, NE, SE, SW. The two "front" corners rotate
    // with the piece, starting at NW/NE for rotation 0.
    const corners = [blocked(cx - 1, cy - 1), blocked(cx + 1, cy - 1), blocked(cx + 1, cy + 1), blocked(cx - 1, cy + 1)];
    if (corners.filter(Boolean).length < 3) return null;
    const front = corners[piece.rot] && corners[(piece.rot + 1) % 4];
    if (front) return 'full';
    // A kick that moved the piece two rows upgrades a mini to a full T-spin.
    return this._lastKickIndex === 4 ? 'full' : 'mini';
  }

  // ------------------------------------------------------------------ AI access

  /**
   * Every placement the active piece can actually reach, found by breadth-first
   * search over (rotation, x, y) — so tucks, spins and slides are all included,
   * not just "rotate at the top then drop".
   *
   * @param {{withHold?: boolean}} opts withHold also searches the held/next piece.
   * @returns {Array<{name, rot, x, y, hold: boolean, path: string[], cells: number[][]}>}
   */
  legalPlacements({ withHold = false } = {}) {
    const found = this._search(false);
    if (!withHold || this.holdUsed) return found;
    const other = this.hold ?? this.queue[0];
    if (!other || other === this.active?.name) return found;
    const probe = this.clone();
    if (!probe.holdPiece()) return found;
    return found.concat(probe._search(true));
  }

  _search(hold) {
    if (this.over || !this.active) return [];
    const { name } = this.active;
    if (this.collides(this.active)) return [];

    // Visit tables are keyed by (rot, y, x). Y is offset because a piece sits
    // above row 0 at spawn and after an upward kick.
    const W = this.width;
    const ySpan = this.height + Y_OFFSET * 2;
    const stride = W * ySpan;
    const capacity = stride * 4;
    const sc = scratch(capacity);
    const stamp = ++sc.stamp;
    const { seen, parent, action: viaAction, order, rots, xs, ys } = sc;

    const startIdx = (this.active.rot * ySpan + (this.active.y + Y_OFFSET)) * W + this.active.x;
    seen[startIdx] = stamp;
    parent[startIdx] = -1;
    let head = 0;
    let tail = 0;
    order[tail] = startIdx;
    rots[tail] = this.active.rot;
    xs[tail] = this.active.x;
    ys[tail] = this.active.y;
    tail += 1;

    const results = [];

    while (head < tail) {
      const idx = order[head];
      const rot = rots[head];
      const px = xs[head];
      const py = ys[head];
      head += 1;

      if (this.collidesAt(name, rot, px, py + 1)) {
        const path = [];
        for (let k = idx; parent[k] !== -1; k = parent[k]) path.unshift(SEARCH_ACTIONS[viaAction[k] - 1]);
        if (hold) path.unshift(Action.HOLD);
        path.push(Action.HARD_DROP);
        const offsets = CELLS[name][rot];
        const cells = new Array(offsets.length);
        for (let i = 0; i < offsets.length; i++) cells[i] = [px + offsets[i][0], py + offsets[i][1]];
        results.push({ name, rot, x: px, y: py, hold, path, cells });
      }

      for (let a = 0; a < 5; a++) {
        let nRot = rot;
        let nx = px;
        let ny = py;
        if (a === 0) nx -= 1;
        else if (a === 1) nx += 1;
        else if (a === 4) ny += 1;
        else {
          const to = (rot + (a === 2 ? 1 : 3)) % 4;
          const table = kicks(name, rot, to);
          let placed = false;
          for (let k = 0; k < table.length; k++) {
            const cx = px + table[k][0];
            const cy = py + table[k][1];
            if (!this.collidesAt(name, to, cx, cy)) {
              nRot = to; nx = cx; ny = cy; placed = true;
              break;
            }
          }
          if (!placed) continue;
        }

        const oy = ny + Y_OFFSET;
        if (nx < 0 || nx >= W || oy < 0 || oy >= ySpan) continue;
        const nIdx = (nRot * ySpan + oy) * W + nx;
        if (seen[nIdx] === stamp) continue;
        if (this.collidesAt(name, nRot, nx, ny)) continue;
        seen[nIdx] = stamp;
        parent[nIdx] = idx;
        viaAction[nIdx] = a + 1;
        order[tail] = nIdx;
        rots[tail] = nRot;
        xs[tail] = nx;
        ys[tail] = ny;
        tail += 1;
      }
    }
    return results;
  }

  _rotated(piece, dir) {
    const to = (piece.rot + (dir > 0 ? 1 : 3)) % 4;
    for (const [dx, dy] of kicks(piece.name, piece.rot, to)) {
      const next = { ...piece, rot: to, x: piece.x + dx, y: piece.y + dy };
      if (!this.collides(next)) return next;
    }
    return null;
  }

  /**
   * Commit a placement from legalPlacements().
   *
   * The path is replayed action by action rather than teleporting the piece, so
   * soft-drop points and rotation (hence T-spin) credit match what a player
   * doing the same placement would get. Headless training and the on-screen
   * game therefore cannot disagree.
   */
  applyPlacement(placement) {
    if (this.over) return null;
    if (!placement.path) throw new Error('placement has no move path');
    for (const action of placement.path) this.step(action);
    return this.lastClear;
  }

  // ----------------------------------------------------------- state in and out

  /** JSON-safe snapshot for renderers and feature extraction. */
  getState() {
    return {
      width: this.width,
      height: this.height,
      board: this.rows(),
      active: this.active ? { ...this.active } : null,
      ghostY: this.ghostY(),
      queue: this.queue.slice(0, this.previewCount),
      hold: this.hold,
      holdUsed: this.holdUsed,
      score: this.score,
      lines: this.lines,
      level: this.level,
      combo: this.combo,
      backToBack: this.backToBack,
      over: this.over,
      maxedOut: this.maxedOut,
      lastClear: this.lastClear,
      stats: { ...this.stats, clears: this.stats.clears.slice() },
    };
  }

  /** Full snapshot including the RNG, so a game can be resumed bit-exactly. */
  serialize() {
    return JSON.stringify({
      ...this.getState(),
      ghostY: undefined,
      seed: this.seed,
      rngState: this.rng.state,
      bag: this.bag.slice(),
      queue: this.queue.slice(),
      previewCount: this.previewCount,
      lockDelayMs: this.lockDelayMs,
      maxLockResets: this.maxLockResets,
      // Without these a resumed game loses T-spin credit for a piece already
      // rotated into place, and hands back lock resets it had spent.
      lastMoveWasRotation: this._lastMoveWasRotation,
      lastKickIndex: this._lastKickIndex,
      gravityAcc: this._gravityAcc,
      lockAcc: this._lockAcc,
      lockResets: this._lockResets,
    });
  }

  static deserialize(json) {
    const s = typeof json === 'string' ? JSON.parse(json) : json;
    const game = new Tetris({
      width: s.width,
      height: s.height,
      seed: s.seed,
      previewCount: s.previewCount,
      lockDelayMs: s.lockDelayMs,
      maxLockResets: s.maxLockResets,
    });
    game._restore(s);
    return game;
  }

  _restore(s) {
    this.cells = fromRows(s.board, this.width, this.height);
    this.active = s.active ? { ...s.active } : null;
    this.queue = s.queue.slice();
    this.bag = s.bag.slice();
    this.hold = s.hold;
    this.holdUsed = s.holdUsed;
    this.score = s.score;
    this.lines = s.lines;
    this.level = s.level;
    this.combo = s.combo;
    this.backToBack = s.backToBack;
    this.over = s.over;
    this.maxedOut = s.maxedOut ?? false;
    this.lastClear = s.lastClear;
    this.stats = { ...s.stats, clears: s.stats.clears.slice() };
    if (typeof s.rngState === 'number') this.rng = mulberry32(s.rngState);
    this._lastMoveWasRotation = s.lastMoveWasRotation ?? false;
    this._lastKickIndex = s.lastKickIndex ?? 0;
    this._gravityAcc = s.gravityAcc ?? 0;
    this._lockAcc = s.lockAcc ?? 0;
    this._lockResets = s.lockResets ?? 0;
  }

  /** Independent copy; shares nothing with the original. */
  clone() {
    const copy = Object.create(Tetris.prototype);
    Object.assign(copy, this);
    copy.cells = this.cells.slice();
    copy.active = this.active ? { ...this.active } : null;
    copy.queue = this.queue.slice();
    copy.bag = this.bag.slice();
    copy.stats = { ...this.stats, clears: this.stats.clears.slice() };
    copy.lastClear = this.lastClear ? { ...this.lastClear } : null;
    copy.rng = mulberry32(this.rng.state);
    return copy;
  }
}


