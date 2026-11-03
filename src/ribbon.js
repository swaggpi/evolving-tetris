// The generation ribbon: one slim bar per generation, tallest = best run so
// far. It replaces the three separate charts an earlier version drew, because
// the only question a visitor actually has is "is it getting better?".

const DIM = '#3a3450';
const LIVE = '#b9a6f7';
const BEST = '#e8c07d';
const LABEL = 'rgba(143,138,163,0.9)';
const FONT = '11px ui-monospace, SFMono-Regular, Menlo, monospace';

/** Match the backing store to the CSS size so bars stay crisp on any display. */
export function sizeToDisplay(canvas) {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const width = Math.max(1, Math.round(canvas.clientWidth * dpr));
  const height = Math.max(1, Math.round(canvas.clientHeight * dpr));
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }
  return dpr;
}

/**
 * @param {number[]} values best lines per completed generation
 * @param {boolean} pending whether another generation is currently being scored
 */
export function drawRibbon(canvas, values, pending = false) {
  const dpr = sizeToDisplay(canvas);
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const w = canvas.width / dpr;
  const h = canvas.height / dpr;
  ctx.clearRect(0, 0, w, h);

  const baseline = h - 18;
  ctx.strokeStyle = 'rgba(30,30,40,1)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(0, baseline + 0.5);
  ctx.lineTo(w, baseline + 0.5);
  ctx.stroke();

  if (values.length === 0) {
    ctx.fillStyle = LABEL;
    ctx.font = FONT;
    ctx.textBaseline = 'middle';
    ctx.fillText('scoring the first generation…', 0, baseline / 2);
    return;
  }

  const slots = values.length + (pending ? 1 : 0);
  const max = Math.max(...values, 1);
  const best = values.indexOf(max);
  // Bars thin out as the run gets long, but never below a readable hairline.
  const pitch = Math.min(26, w / Math.max(slots, 1));
  const barW = Math.max(2, Math.min(14, pitch - 5));

  values.forEach((v, i) => {
    const barH = Math.max(2, (v / max) * (baseline - 10));
    ctx.fillStyle = i === best ? BEST : (i === values.length - 1 ? LIVE : DIM);
    ctx.fillRect(i * pitch, baseline - barH, barW, barH);
  });

  if (pending) {
    // The generation being scored right now: outlined, not filled, because its
    // score is not known yet.
    const x = values.length * pitch;
    ctx.strokeStyle = DIM;
    ctx.setLineDash([2, 3]);
    ctx.strokeRect(x + 0.5, baseline - 14.5, barW - 1, 14);
    ctx.setLineDash([]);
  }

  ctx.fillStyle = LABEL;
  ctx.font = FONT;
  ctx.textBaseline = 'top';
  ctx.fillText('1', 0, baseline + 6);
  if (values.length > 1) {
    const label = String(values.length);
    ctx.textAlign = 'right';
    ctx.fillText(label, Math.min(w, values.length * pitch + barW), baseline + 6);
    ctx.textAlign = 'left';
  }
}
