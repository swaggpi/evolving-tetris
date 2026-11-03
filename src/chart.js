// Minimal canvas charts: a line plot and a bar strip.

const AXIS = 'rgba(236,233,245,0.12)';
const TEXT = 'rgba(143,138,163,0.95)';
const FONT = '11px ui-monospace, SFMono-Regular, Menlo, monospace';

/**
 * @param {CanvasRenderingContext2D} ctx
 * @param {Array<{label:string, color:string, values:number[]}>} series
 * @param {{yLabel?:string, padding?:number}} opts
 */
export function drawLineChart(ctx, series, opts = {}) {
  const { width: w, height: h } = ctx.canvas;
  const pad = opts.padding ?? 34;
  ctx.clearRect(0, 0, w, h);

  const all = series.flatMap((s) => s.values);
  const n = Math.max(...series.map((s) => s.values.length), 2);
  const maxY = Math.max(1, ...all);
  const plotW = w - pad - 8;
  const plotH = h - pad - 8;
  const px = (i) => pad + (n <= 1 ? 0 : (i / (n - 1)) * plotW);
  const py = (v) => 8 + plotH - (v / maxY) * plotH;

  // Gridlines and y labels
  ctx.strokeStyle = AXIS;
  ctx.fillStyle = TEXT;
  ctx.font = FONT;
  ctx.lineWidth = 1;
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  for (let t = 0; t <= 4; t++) {
    const v = (maxY / 4) * t;
    const y = Math.round(py(v)) + 0.5;
    ctx.beginPath();
    ctx.moveTo(pad, y);
    ctx.lineTo(w - 8, y);
    ctx.stroke();
    ctx.fillText(formatShort(v), pad - 6, y);
  }

  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  ctx.fillText(`generation ${n - 1}`, pad + plotW / 2, h - 14);

  for (const s of series) {
    if (s.values.length === 0) continue;
    ctx.strokeStyle = s.color;
    ctx.lineWidth = 2;
    ctx.beginPath();
    s.values.forEach((v, i) => (i === 0 ? ctx.moveTo(px(i), py(v)) : ctx.lineTo(px(i), py(v))));
    ctx.stroke();
  }
}

/** Fitness sorted high to low; the distribution tightens as it converges. */
export function drawBars(ctx, values, opts = {}) {
  const { width: w, height: h } = ctx.canvas;
  const { color = '#b9a6f7', highlight = '#e8c07d' } = opts;
  ctx.clearRect(0, 0, w, h);
  if (values.length === 0) return;

  const sorted = values.slice().sort((a, b) => b - a);
  const max = Math.max(1, sorted[0]);
  const bw = w / sorted.length;
  sorted.forEach((v, i) => {
    const bh = Math.max(1, (v / max) * (h - 2));
    ctx.fillStyle = i === 0 ? highlight : color;
    ctx.globalAlpha = i === 0 ? 1 : 0.42;
    ctx.fillRect(i * bw, h - bh, Math.max(1, bw - 1), bh);
  });
  ctx.globalAlpha = 1;
}

export function formatShort(v) {
  if (v >= 1e6) return `${(v / 1e6).toFixed(1)}M`;
  if (v >= 1e3) return `${(v / 1e3).toFixed(1)}k`;
  return Math.round(v).toString();
}
