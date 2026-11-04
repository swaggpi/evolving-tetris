// Small 2D previews: the hold slot and the next queue. Boards themselves are
// drawn by boardpainter.js, which owns the piece colours.

import { CELLS } from './pieces.js';
import { PIECE_COLORS } from './boardpainter.js';

export { PIECE_COLORS };

/** One piece drawn centred in a box. */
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
  for (const [x, y] of cells) {
    const px = x * cell;
    const py = y * cell;
    ctx.fillStyle = PIECE_COLORS[name];
    ctx.fillRect(px, py, cell, cell);
    const lip = Math.max(1, cell * 0.16);
    ctx.fillStyle = 'rgba(255,255,255,0.34)';
    ctx.fillRect(px, py, cell, lip);
    ctx.fillStyle = 'rgba(0,0,0,0.3)';
    ctx.fillRect(px, py + cell - lip, cell, lip);
  }
  ctx.restore();
}
