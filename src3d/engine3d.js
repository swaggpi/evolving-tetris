// 3D Tetris: a Blockout-style well seen from above. Pure logic, no DOM.
//
// The well is width x depth x height. z grows downwards, so z = height - 1 is
// the floor and a "layer" is a full horizontal z-plane — 25 cells in the
// default 5x5 well, which is why layers are far rarer than lines in 2D.

import { PIECES_3D, PIECE_BY_NAME, PIECE_NAMES_3D } from './pieces3d.js';
import { mulberry32 } from '../src/engine.js';

export const MAX_SCORE_3D = 1_000_000_000;

// A layer is 2.5x the cells of a 2D line, so it pays about that much more.
const LAYER_SCORES = [0, 400, 1200, 2400, 4000];

// Per step of a combo, per level. Four times the 2D figure, in proportion to
// what a layer pays against a line.
const COMBO_STEP = 200;

/**
 * What counts as difficult, and so earns the back-to-back bonus.
 *
 * In 2D that means a tetris or a spin. There are no spins here, so it is any
 * clear of two planes at once: a piece is four cubes, so it has to complete
 * two hundred-cube planes in a single placement, each already missing exactly
 * the cells it fills. Rare enough to be worth chasing, which is the point —
 * a bot clearing one layer at a time should have something to reach for.
 */
const isDifficult = (layers) => layers >= 2;

export const Action3D = {
  LEFT: 'left', RIGHT: 'right', FORWARD: 'forward', BACK: 'back',
  ROLL: 'roll', PITCH: 'pitch', YAW: 'yaw',
  SOFT_DROP: 'softDrop', HARD_DROP: 'hardDrop',
};

export class Tetris3D {
  constructor(options = {}) {
    const {
      // A 10x10 footprint to match the 2D well's width. A layer is a hundred
      // cubes, so it takes twenty-five pieces to fill one perfectly.
      width = 10, depth = 10, height = 16,
      seed = (Math.random() * 2 ** 32) >>> 0,
      previewCount = 3,
      maxScore = MAX_SCORE_3D,
    } = options;

    this.width = width;
    this.depth = depth;
    this.height = height;
    this.previewCount = previewCount;
    this.maxScore = maxScore;
    this.seed = seed >>> 0;

    this.rng = mulberry32(this.seed);
    this.bag = [];
    this.cells = new Uint8Array(width * depth * height);
    this.queue = [];
    this.active = null;

    this.score = 0;
    this.layers = 0;
    this.level = 1;
    /** Consecutive clearing placements; -1 means the chain is broken. */
    this.combo = -1;
    /** Whether the last clear was a difficult one. */
    this.backToBack = false;
    this.over = false;
    this.maxedOut = false;
    this.lastClear = null;
    this.stats = { pieces: 0, clears: [0, 0, 0, 0, 0] };

    this._refillQueue();
    this._spawn();
  }

  index(x, y, z) { return (z * this.depth + y) * this.width + x; }

  // ---------------------------------------------------------------- randomiser

  _refillQueue() {
    while (this.queue.length <= this.previewCount) {
      if (this.bag.length === 0) {
        this.bag = PIECE_NAMES_3D.slice();
        for (let i = this.bag.length - 1; i > 0; i--) {
          const j = Math.floor(this.rng() * (i + 1));
          [this.bag[i], this.bag[j]] = [this.bag[j], this.bag[i]];
        }
      }
      this.queue.push(this.bag.pop());
    }
  }

  /** Centre the piece over the well and sit it as high as it will go. */
  _spawn(name = null) {
    const piece = name ?? this.queue.shift();
    this._refillQueue();
    const cells = PIECE_BY_NAME[piece].orientations[0];
    const spanX = Math.max(...cells.map((c) => c[0])) + 1;
    const spanY = Math.max(...cells.map((c) => c[1])) + 1;

    this.active = {
      name: piece,
      rot: 0,
      x: Math.floor((this.width - spanX) / 2),
      y: Math.floor((this.depth - spanY) / 2),
      z: 0,
    };
    if (this.collides(this.active)) this.over = true;
    return this.active;
  }

  // ------------------------------------------------------------------ geometry

  cellsOf(piece) {
    return PIECE_BY_NAME[piece.name].orientations[piece.rot]
      .map(([dx, dy, dz]) => [piece.x + dx, piece.y + dy, piece.z + dz]);
  }

  collidesAt(name, rot, px, py, pz) {
    const offsets = PIECE_BY_NAME[name].orientations[rot];
    const { width, depth, height, cells } = this;
    for (let i = 0; i < offsets.length; i++) {
      const x = px + offsets[i][0];
      const y = py + offsets[i][1];
      const z = pz + offsets[i][2];
      if (x < 0 || x >= width || y < 0 || y >= depth || z >= height) return true;
      if (z >= 0 && cells[(z * depth + y) * width + x] !== 0) return true;
    }
    return false;
  }

  collides(piece) { return this.collidesAt(piece.name, piece.rot, piece.x, piece.y, piece.z); }

  /** Lowest z the active piece can fall to from where it is. */
  ghostZ() {
    if (!this.active) return null;
    let z = this.active.z;
    while (!this.collidesAt(this.active.name, this.active.rot, this.active.x, this.active.y, z + 1)) z += 1;
    return z;
  }

  // ------------------------------------------------------------------- actions

  move(dx, dy) {
    if (this.over || !this.active) return false;
    const next = { ...this.active, x: this.active.x + dx, y: this.active.y + dy };
    if (this.collides(next)) return false;
    this.active = next;
    return true;
  }

  /**
   * Turn the piece about one axis. There are no wall kicks: with 24
   * orientations and a 5-wide well a kick table would be guesswork, so a
   * rotation that does not fit is simply refused.
   */
  rotate(axis) {
    if (this.over || !this.active) return false;
    const piece = PIECE_BY_NAME[this.active.name];
    const current = piece.orientations[this.active.rot];
    const turned = turnCells(current, axis);
    const target = piece.orientations.findIndex((o) => sameShape(o, turned));
    if (target < 0 || this.collidesAt(this.active.name, target, this.active.x, this.active.y, this.active.z)) return false;
    this.active = { ...this.active, rot: target };
    return true;
  }

  softDrop() {
    if (this.over || !this.active) return false;
    if (this.collidesAt(this.active.name, this.active.rot, this.active.x, this.active.y, this.active.z + 1)) return false;
    this.active = { ...this.active, z: this.active.z + 1 };
    this.score += 1;
    return true;
  }

  hardDrop() {
    if (this.over || !this.active) return null;
    const target = this.ghostZ();
    this.score += 2 * (target - this.active.z);
    this.active = { ...this.active, z: target };
    return this.lock();
  }

  step(action) {
    switch (action) {
      case Action3D.LEFT: return this.move(-1, 0);
      case Action3D.RIGHT: return this.move(1, 0);
      case Action3D.FORWARD: return this.move(0, -1);
      case Action3D.BACK: return this.move(0, 1);
      case Action3D.ROLL: return this.rotate('x');
      case Action3D.PITCH: return this.rotate('y');
      case Action3D.YAW: return this.rotate('z');
      case Action3D.SOFT_DROP: return this.softDrop();
      case Action3D.HARD_DROP: return this.hardDrop();
      default: throw new Error(`unknown action: ${action}`);
    }
  }

  // --------------------------------------------------------------------- locking

  lock() {
    if (this.over || !this.active) return null;
    const cells = this.cellsOf(this.active);
    const id = PIECE_BY_NAME[this.active.name].id;

    // Resting above the ceiling means the well is full: there is no buffer
    // region to hold the overflow, so the game ends rather than losing cubes.
    if (cells.some(([, , z]) => z < 0)) {
      this.over = true;
      this.active = null;
      this.lastClear = { layers: 0, planes: [], lockOut: true, score: 0 };
      return this.lastClear;
    }

    for (const [x, y, z] of cells) this.cells[this.index(x, y, z)] = id;

    const planes = [];
    const area = this.width * this.depth;
    for (let z = 0; z < this.height; z++) {
      let full = true;
      for (let i = z * area; i < (z + 1) * area; i++) {
        if (this.cells[i] === 0) { full = false; break; }
      }
      if (full) planes.push(z);
    }

    if (planes.length) {
      let write = this.height - 1;
      let nextCleared = planes.length - 1;
      for (let z = this.height - 1; z >= 0; z--) {
        if (nextCleared >= 0 && planes[nextCleared] === z) { nextCleared -= 1; continue; }
        if (write !== z) this.cells.copyWithin(write * area, z * area, (z + 1) * area);
        write -= 1;
      }
      this.cells.fill(0, 0, (write + 1) * area);
    }

    const gained = this._applyScore(planes.length);
    this.layers += planes.length;
    // Layers are rare, so the level climbs every five rather than every ten.
    this.level = Math.floor(this.layers / 5) + 1;
    this.stats.pieces += 1;
    this.stats.clears[planes.length] += 1;

    this.lastClear = { layers: planes.length, planes, lockOut: false, score: gained };
    this.active = null;

    if (this.score >= this.maxScore) {
      this.score = this.maxScore;
      this.maxedOut = true;
      this.over = true;
      return this.lastClear;
    }

    this._spawn();
    return this.lastClear;
  }

  /**
   * Guideline scoring, in three dimensions: the clear itself, multiplied by
   * the level, with a combo bonus for clearing on consecutive placements and
   * half as much again for a difficult clear following another.
   */
  _applyScore(cleared) {
    const before = this.score;

    if (cleared === 0) {
      this.combo = -1;
      return 0;
    }

    const difficult = isDifficult(cleared);
    let base = LAYER_SCORES[cleared];
    if (difficult && this.backToBack) base = Math.floor(base * 1.5);
    this.score += base * this.level;

    // The first clear of a chain is combo 0 and pays nothing extra; the
    // bonus starts with the second.
    this.combo += 1;
    if (this.combo > 0) this.score += COMBO_STEP * this.combo * this.level;

    this.backToBack = difficult;
    return this.score - before;
  }

  // ------------------------------------------------------------------ AI access

  /**
   * Every resting placement reachable by turning the piece above the well and
   * dropping it straight down. Unlike the 2D engine this does not search for
   * tucks: in three dimensions that space is enormous, and sliding under an
   * overhang is not something a player can see well enough to aim for.
   */
  legalPlacements() {
    if (this.over || !this.active) return [];
    const { name } = this.active;
    const piece = PIECE_BY_NAME[name];
    const results = [];
    const seen = new Set();

    for (let rot = 0; rot < piece.orientations.length; rot++) {
      const offsets = piece.orientations[rot];
      const spanX = Math.max(...offsets.map((c) => c[0])) + 1;
      const spanY = Math.max(...offsets.map((c) => c[1])) + 1;

      for (let x = 0; x <= this.width - spanX; x++) {
        for (let y = 0; y <= this.depth - spanY; y++) {
          if (this.collidesAt(name, rot, x, y, 0)) continue;
          let z = 0;
          while (!this.collidesAt(name, rot, x, y, z + 1)) z += 1;

          const cells = offsets.map(([dx, dy, dz]) => [x + dx, y + dy, z + dz]);
          // Different orientations can land on the identical set of cubes;
          // keep one of each so the agent does not score duplicates.
          const fingerprint = cells.map(([cx, cy, cz]) => this.index(cx, cy, cz)).sort((a, b) => a - b).join(',');
          if (seen.has(fingerprint)) continue;
          seen.add(fingerprint);
          results.push({ name, rot, x, y, z, cells });
        }
      }
    }
    return results;
  }

  applyPlacement(placement) {
    if (this.over) return null;
    if (this.active.name !== placement.name) {
      throw new Error(`placement is for ${placement.name}, active piece is ${this.active.name}`);
    }
    this.active = { name: placement.name, rot: placement.rot, x: placement.x, y: placement.y, z: placement.z };
    if (this.collides(this.active)) throw new Error('placement collides with the stack');
    return this.lock();
  }

  getState() {
    return {
      width: this.width,
      depth: this.depth,
      height: this.height,
      cells: this.cells.slice(),
      active: this.active ? { ...this.active, cells: this.cellsOf(this.active) } : null,
      ghostZ: this.ghostZ(),
      queue: this.queue.slice(0, this.previewCount),
      score: this.score,
      layers: this.layers,
      level: this.level,
      combo: this.combo,
      backToBack: this.backToBack,
      over: this.over,
      maxedOut: this.maxedOut,
      lastClear: this.lastClear,
      stats: { ...this.stats, clears: this.stats.clears.slice() },
    };
  }

  clone() {
    const copy = Object.create(Tetris3D.prototype);
    Object.assign(copy, this);
    copy.cells = this.cells.slice();
    copy.active = this.active ? { ...this.active } : null;
    copy.queue = this.queue.slice();
    copy.bag = this.bag.slice();
    copy.stats = { ...this.stats, clears: this.stats.clears.slice() };
    copy.rng = mulberry32(this.rng.state);
    return copy;
  }
}

const shapeKey = (cells) => cells.map((c) => c.join(',')).sort().join(' ');
const sameShape = (a, b) => shapeKey(a) === shapeKey(b);

/** One quarter turn of a shape about an axis, re-normalised to the origin. */
function turnCells(cells, axis) {
  const turn = {
    x: ([x, y, z]) => [x, -z, y],
    y: ([x, y, z]) => [z, y, -x],
    z: ([x, y, z]) => [-y, x, z],
  }[axis];
  const turned = cells.map(turn);
  const minX = Math.min(...turned.map((c) => c[0]));
  const minY = Math.min(...turned.map((c) => c[1]));
  const minZ = Math.min(...turned.map((c) => c[2]));
  return turned.map(([x, y, z]) => [x - minX, y - minY, z - minZ]);
}
