// Keyboard control: gravity, lock delay, and delayed auto-shift (DAS).

import { Action, Tetris } from './engine.js';

export const DEFAULT_KEYMAP = {
  ArrowLeft: Action.LEFT,
  ArrowRight: Action.RIGHT,
  ArrowDown: Action.SOFT_DROP,
  ArrowUp: Action.CW,
  KeyX: Action.CW,
  KeyZ: Action.CCW,
  Space: Action.HARD_DROP,
  KeyC: Action.HOLD,
  ShiftLeft: Action.HOLD,
};

export class HumanGame {
  /**
   * @param {{seed?:number, dasMs?:number, arrMs?:number, softDropMs?:number,
   *          keymap?:object, onGameOver?:(game:Tetris)=>void}} opts
   */
  constructor(opts = {}) {
    const {
      seed = (Math.random() * 2 ** 32) >>> 0,
      dasMs = 150, arrMs = 33, softDropMs = 25,
      keymap = DEFAULT_KEYMAP, onGameOver = null,
    } = opts;

    this.game = new Tetris({ seed });
    this.dasMs = dasMs;
    this.arrMs = arrMs;
    this.softDropMs = softDropMs;
    this.keymap = keymap;
    this.onGameOver = onGameOver;
    this.paused = false;
    this._held = new Map(); // action -> ms the key has been down
    this._wasOver = false;
  }

  /** @returns {boolean} true when the event was consumed. */
  keyDown(event) {
    const action = this.keymap[event.code];
    if (!action || this.paused) return false;
    if (!this._held.has(action)) {
      this._held.set(action, 0);
      // Repeating actions fire again after the DAS delay; one-shots only here.
      this.game.step(action);
      this._afterStep();
    }
    return true;
  }

  keyUp(event) {
    const action = this.keymap[event.code];
    if (!action) return false;
    this._held.delete(action);
    return true;
  }

  tick(dtMs) {
    if (this.paused || this.game.over) {
      this._checkGameOver();
      return;
    }
    for (const [action, heldMs] of this._held) {
      const repeatAfter = action === Action.SOFT_DROP ? 0 : this.dasMs;
      const interval = action === Action.SOFT_DROP ? this.softDropMs : this.arrMs;
      if (action !== Action.LEFT && action !== Action.RIGHT && action !== Action.SOFT_DROP) continue;
      const before = heldMs;
      const after = before + dtMs;
      this._held.set(action, after);
      if (after < repeatAfter) continue;
      const steps = Math.floor((after - repeatAfter) / interval) - Math.floor(Math.max(0, before - repeatAfter) / interval);
      for (let i = 0; i < steps; i++) this.game.step(action);
    }
    this.game.tick(dtMs);
    this._afterStep();
  }

  _afterStep() { this._checkGameOver(); }

  _checkGameOver() {
    if (this.game.over && !this._wasOver) {
      this._wasOver = true;
      if (this.onGameOver) this.onGameOver(this.game);
    }
  }

  restart(seed = (Math.random() * 2 ** 32) >>> 0) {
    this.game = new Tetris({ seed });
    this._held.clear();
    this._wasOver = false;
    this.paused = false;
  }

  state() { return this.game.getState(); }
}
