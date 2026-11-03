// Watchable agent play. The agent decides instantly; this replays the chosen
// placement's path one action at a time so the piece visibly slides and drops.

import { Tetris } from './engine.js';
import { choosePlacement } from './agent.js';
import { Action } from './engine.js';

export class Spectator {
  /**
   * @param {Float64Array|number[]} weights
   * @param {{seed?:number, movesPerSecond?:number, lookahead?:number,
   *          useHold?:boolean, maxPieces?:number, instant?:boolean}} opts
   */
  constructor(weights, opts = {}) {
    const {
      seed = 1, movesPerSecond = 28, lookahead = 0,
      useHold = true, maxPieces = Infinity, instant = false,
    } = opts;

    this.weights = Float64Array.from(weights);
    this.opts = { lookahead, useHold };
    this.movesPerSecond = movesPerSecond;
    this.maxPieces = maxPieces;
    this.instant = instant;

    this.game = new Tetris({ seed });
    this.seed = seed;
    this.pieces = 0;
    this.stuck = false;
    this._path = [];
    this._acc = 0;
  }

  get done() { return this.game.over || this.stuck || this.pieces >= this.maxPieces; }

  /** Advance by dtMs of wall-clock time. */
  advance(dtMs) {
    if (this.done) return;
    if (this.instant) { this._placeInstantly(); return; }

    this._acc += dtMs;
    const msPerMove = 1000 / this.movesPerSecond;
    let budget = 64; // never block a frame, however far behind the clock is
    while (this._acc >= msPerMove && !this.done && budget-- > 0) {
      this._acc -= msPerMove;
      this._nextAction();
    }
  }

  _nextAction() {
    if (this._path.length === 0) {
      const placement = choosePlacement(this.game, this.weights, this.opts);
      if (!placement) { this.stuck = true; return; }
      this._path = placement.path.slice();
    }
    const action = this._path.shift();
    this.game.step(action);
    if (action === Action.HARD_DROP) this.pieces += 1;
  }

  _placeInstantly() {
    const placement = choosePlacement(this.game, this.weights, this.opts);
    if (!placement) { this.stuck = true; return; }
    this.game.applyPlacement(placement);
    this.pieces += 1;
  }

  state() { return this.game.getState(); }
}
