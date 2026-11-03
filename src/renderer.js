// Canvas rendering. Reads a state snapshot, never mutates a game, so one
// function serves the human board, the wall tiles and the face-off panels.

import { CELLS, PIECE_ID } from './pieces.js';

export const PIECE_COLORS = {
  I: '#2ad4de', J: '#4169e1', L: '#ff8c1a', O: '#ffd400',
  S: '#2ecc71', T: '#a855f7', Z: '#ef4444',
};
const COLOR_BY_ID = Object.fromEntries(
  Object.entries(PIECE_COLORS).map(([name, color]) => [PIECE_ID[name], color]),
);

const EMPTY = '#0d1117';
const GRID = 'rgba(255,255,255,0.045)';

/** Pixel size of one cell that fits `state` into the canvas. */
export function fitCell(canvas, state) {
  return Math.min(canvas.width / state.width, canvas.height / state.height);
}

/**
 * @param {CanvasRenderingContext2D} ctx
 * @param {object} state a Tetris#getState() snapshot
 * @param {{cell?:number, grid?:boolean, ghost?:boolean, alpha?:number}} opts
 */
export function drawBoard(ctx, state, opts = {}) {
  const { width, height, board, active, ghostY } = state;
  const cell = opts.cell ?? fitCell(ctx.canvas, state);
  // Bevels and ghosts are noise below roughly 10px; wall tiles skip them.
  const detailed = cell >= 10;
  const grid = opts.grid ?? detailed;
  const ghost = (opts.ghost ?? true) && detailed;

  ctx.save();
  ctx.globalAlpha = opts.alpha ?? 1;

  ctx.fillStyle = EMPTY;
  ctx.fillRect(0, 0, width * cell, height * cell);

  if (grid) {
    ctx.strokeStyle = GRID;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let x = 1; x < width; x++) { ctx.moveTo(x * cell + 0.5, 0); ctx.lineTo(x * cell + 0.5, height * cell); }
    for (let y = 1; y < height; y++) { ctx.moveTo(0, y * cell + 0.5); ctx.lineTo(width * cell, y * cell + 0.5); }
    ctx.stroke();
  }

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (board[y][x] !== 0) drawCell(ctx, x, y, cell, COLOR_BY_ID[board[y][x]], detailed);
    }
  }

  if (active) {
    const color = PIECE_COLORS[active.name];
    if (ghost && ghostY !== null && ghostY > active.y) {
      ctx.globalAlpha = (opts.alpha ?? 1) * 0.22;
      for (const [x, y] of cellsAt(active.name, active.rot, active.x, ghostY)) {
        if (y >= 0) drawCell(ctx, x, y, cell, color, false);
      }
      ctx.globalAlpha = opts.alpha ?? 1;
    }
    for (const [x, y] of cellsAt(active.name, active.rot, active.x, active.y)) {
      if (y >= 0) drawCell(ctx, x, y, cell, color, detailed);
    }
  }

  if (state.over) {
    ctx.fillStyle = 'rgba(0,0,0,0.62)';
    ctx.fillRect(0, 0, width * cell, height * cell);
  }
  ctx.restore();
}

/** One piece drawn centred in a box: the hold slot and the next queue. */
export function drawPiece(ctx, name, box, cell) {
  if (!name) return;
  const cells = CELLS[name][0];
  const xs = cells.map(([x]) => x);
  const ys = cells.map(([, y]) => y);
  const minX = Math.min(...xs);
  const minY = Math.min(...ys);
  const w = Math.max(...xs) - minX + 1;
  const h = Math.max(...ys) - minY + 1;

  ctx.save();
  ctx.translate(
    box.x + (box.w - w * cell) / 2 - minX * cell,
    box.y + (box.h - h * cell) / 2 - minY * cell,
  );
  for (const [x, y] of cells) drawCell(ctx, x, y, cell, PIECE_COLORS[name], true);
  ctx.restore();
}

function drawCell(ctx, x, y, cell, color, bevel) {
  const px = x * cell;
  const py = y * cell;
  ctx.fillStyle = color;
  ctx.fillRect(px, py, cell, cell);
  if (!bevel) return;
  const lip = Math.max(1, cell * 0.12);
  ctx.fillStyle = 'rgba(255,255,255,0.28)';
  ctx.fillRect(px, py, cell, lip);
  ctx.fillStyle = 'rgba(0,0,0,0.28)';
  ctx.fillRect(px, py + cell - lip, cell, lip);
}

const cellsAt = (name, rot, x, y) => CELLS[name][rot].map(([dx, dy]) => [x + dx, y + dy]);
