#!/usr/bin/env node
// Draw a champion file's training history as an SVG.
//
// Plain SVG with no dependencies, so the result is a text file that renders
// in a browser, in a README and in a diff. The scale is logarithmic because
// a run spans five or six orders of magnitude — on a linear axis everything
// before the last couple of generations is a flat line on the floor.

import { readFileSync, writeFileSync } from 'node:fs';

const args = Object.fromEntries(process.argv.slice(2).map((a) => {
  const [k, v = 'true'] = a.replace(/^--/, '').split('=');
  return [k, v];
}));

if (!args.in || !args.out) {
  console.error('usage: plot.js --in=champion.json --out=plot.svg [--title="..."]');
  process.exit(1);
}

const champion = JSON.parse(readFileSync(args.in, 'utf8'));
const history = champion.history ?? [];
if (history.length === 0) {
  console.error(`${args.in} has no history to plot`);
  process.exit(1);
}

const series = [
  { label: 'best of generation', color: '#e8c07d', values: history.map((h) => h.bestScore ?? 0) },
  { label: 'population average', color: '#8fdcb4', values: history.map((h) => h.meanScore ?? 0) },
];

const W = 820;
const H = 420;
const PAD = { left: 78, right: 26, top: 34, bottom: 48 };
const plotW = W - PAD.left - PAD.right;
const plotH = H - PAD.top - PAD.bottom;

const all = series.flatMap((s) => s.values).filter((v) => v > 0);
const lo = Math.max(1, Math.min(...all));
const hi = Math.max(...all, 10);
const logLo = Math.floor(Math.log10(lo));
const logHi = Math.ceil(Math.log10(hi));

const x = (i) => PAD.left + (history.length <= 1 ? 0 : (i / (history.length - 1)) * plotW);
const y = (v) => {
  const clamped = Math.max(v, 10 ** logLo);
  const t = (Math.log10(clamped) - logLo) / (logHi - logLo);
  return PAD.top + plotH - t * plotH;
};

const short = (v) => {
  if (v >= 1e9) return `${v / 1e9}B`;
  if (v >= 1e6) return `${v / 1e6}M`;
  if (v >= 1e3) return `${v / 1e3}k`;
  return String(v);
};

const parts = [];
parts.push(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" font-family="ui-monospace, SFMono-Regular, Menlo, monospace">`);
parts.push(`<rect width="${W}" height="${H}" fill="#08080b"/>`);
// Parenthesised deliberately: ?? binds tighter than ?:, so without them the
// whole thing reads as (title ?? (game === '3d')) ? '3D' : '2D'.
const title = args.title ?? (champion.game === '3d' ? '3D' : '2D');
parts.push(`<text x="${PAD.left}" y="22" fill="#ece9f5" font-size="13">${title} training — score per generation</text>`);

// Decade gridlines.
for (let p = logLo; p <= logHi; p++) {
  const gy = y(10 ** p);
  parts.push(`<line x1="${PAD.left}" y1="${gy}" x2="${W - PAD.right}" y2="${gy}" stroke="#1e1e28"/>`);
  parts.push(`<text x="${PAD.left - 10}" y="${gy + 4}" fill="#5f5b73" font-size="11" text-anchor="end">${short(10 ** p)}</text>`);
}

// Generation axis, labelled sparsely enough to stay readable.
const step = Math.max(1, Math.ceil(history.length / 10));
for (let i = 0; i < history.length; i += step) {
  parts.push(`<text x="${x(i)}" y="${H - 22}" fill="#5f5b73" font-size="11" text-anchor="middle">${i + 1}</text>`);
}
parts.push(`<text x="${PAD.left + plotW / 2}" y="${H - 6}" fill="#8f8aa3" font-size="11" text-anchor="middle">generation</text>`);

for (const s of series) {
  const d = s.values.map((v, i) => `${i === 0 ? 'M' : 'L'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
  parts.push(`<path d="${d}" fill="none" stroke="${s.color}" stroke-width="2" stroke-linejoin="round"/>`);
}

series.forEach((s, i) => {
  // Below the header line, which sits on the same side.
  const ly = PAD.top + 26 + i * 17;
  parts.push(`<rect x="${W - PAD.right - 168}" y="${ly - 8}" width="9" height="9" fill="${s.color}" rx="2"/>`);
  parts.push(`<text x="${W - PAD.right - 154}" y="${ly}" fill="#8f8aa3" font-size="11">${s.label}</text>`);
});

const last = history.at(-1);
parts.push(`<text x="${W - PAD.right}" y="22" fill="#8f8aa3" font-size="11" text-anchor="end">`
  + `${history.length} generations · best ${Math.round(last.bestScore ?? 0).toLocaleString()}</text>`);
parts.push('</svg>');

writeFileSync(args.out, `${parts.join('\n')}\n`);
console.log(`wrote ${args.out} (${history.length} generations)`);
