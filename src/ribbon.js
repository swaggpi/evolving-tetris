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
 * Where the bars sit. Shared by drawing and by hit-testing, so a pointer
 * lands on the bar it looks like it is over.
 */
export function ribbonLayout(canvas, count) {
  const width = canvas.clientWidth || canvas.width;
  const pitch = Math.min(26, width / Math.max(count, 1));
  return { pitch, barW: Math.max(2, Math.min(14, pitch - 5)) };
}

/** Which generation is under this x, in CSS pixels, or -1 for none. */
export function generationAt(canvas, values, pending, offsetX) {
  const slots = values.length + (pending ? 1 : 0);
  const { pitch } = ribbonLayout(canvas, slots);
  if (pitch <= 0) return -1;
  const index = Math.floor(offsetX / pitch);
  return index >= 0 && index < values.length ? index : -1;
}

/**
 * @param {number[]} values best score per completed generation
 * @param {boolean} pending whether another generation is currently being scored
 * @param {number} hover generation to call out, or -1
 */
export function drawRibbon(canvas, values, pending = false, hover = -1) {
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
  const { pitch, barW } = ribbonLayout(canvas, slots);

  values.forEach((v, i) => {
    const barH = Math.max(2, (v / max) * (baseline - 10));
    ctx.fillStyle = i === best ? BEST : (i === values.length - 1 ? LIVE : DIM);
    if (i === hover) ctx.fillStyle = '#ece9f5';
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

  // The hovered generation's figure, placed so it never runs off either end.
  if (hover >= 0 && hover < values.length) {
    const text = `gen ${hover + 1} · ${Math.round(values[hover]).toLocaleString()}`;
    ctx.font = FONT;
    const textW = ctx.measureText(text).width;
    const boxW = textW + 14;
    const left = Math.max(0, Math.min(w - boxW, hover * pitch + barW / 2 - boxW / 2));
    const barH = Math.max(2, (values[hover] / max) * (baseline - 10));
    const top = Math.max(0, baseline - barH - 22);

    ctx.fillStyle = 'rgba(16,16,22,0.95)';
    ctx.strokeStyle = '#2b2b3a';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.rect(left + 0.5, top + 0.5, boxW - 1, 18);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = '#ece9f5';
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    ctx.fillText(text, left + 7, top + 10);
    ctx.textAlign = 'left';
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
