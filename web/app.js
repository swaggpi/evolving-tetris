// UI wiring. Game logic lives in the src/ modules; this file only moves data
// between the trainer, the canvases and the two views.
//
// The page is meant to be watched, not operated: it starts evolving on load
// and exposes two buttons. Everything that used to be a form field is a
// constant here, chosen so a generation lands in a second or two at the start.

import { createPainter } from '../src/boardpainter.js';
import { drawRibbon, generationAt } from '../src/ribbon.js';
import { Trainer, workerPoolEvaluator } from '../src/trainer.js';
import { CheckpointStore } from '../src/checkpoints.js';
import { Spectator } from '../src/spectator.js';
import { HumanGame } from '../src/human.js';
import { GENOME_VERSION } from '../src/features.js';
import { SOLVE_TARGET } from '../src/engine.js';
import { createWellPainter } from '../src3d/render3d.js';
import { Tetris3D } from '../src3d/engine3d.js';
import { createChooser3D } from '../src3d/agent3d.js';
import { PIECES_3D, PIECE_BY_NAME } from '../src3d/pieces3d.js';
import { GENOME_VERSION_3D } from '../src3d/features3d.js';

const $ = (id) => document.getElementById(id);
const WORKER_URL = new URL('../src/worker.js', import.meta.url);

const CONFIG = {
  populationSize: 48,
  gamesPerGenome: 2,
  maxPieces: 300,
  eliteCount: 4,
};
const ON_SCREEN = 12;
const FIELD_COLUMNS = 6;
// Cell sizes in CSS pixels. Canvases are sized from these, never the other way
// round, so a board can never be drawn larger than the canvas holding it.
const CELL = { champion: 24, field: 7, arena: 22 };
const LEADER = '#e8c07d';
const EDGE = '#232330';

const painters = {};
const painterFor = (id) => (painters[id] ??= createPainter($(id)));

/**
 * Largest cell size that still fits `cols` columns in the space available.
 * Boards are sized from this, never scaled by CSS afterwards: a canvas with a
 * fixed pixel height squashed into a narrower box distorts the whole board.
 */
function cellFor(cols, preferred, gaps = 0, container = null) {
  const room = Math.min(container?.clientWidth || Infinity, document.querySelector('main').clientWidth);
  if (!Number.isFinite(room)) return preferred;
  return Math.max(3, Math.min(preferred, Math.floor((room - gaps) / cols)));
}

/**
 * Vertical space the stage may occupy, measured from the live layout.
 *
 * The stage is two columns and the taller one decides where the controls
 * land, so both have to be budgeted against the same number — sizing only
 * the champion board shrank it while the page stayed exactly as long.
 * Measuring rather than estimating matters here: these blocks use clamped
 * sizes that change with the window.
 */
function stageBudget() {
  const stage = document.querySelector('#view-watch .stage');
  const controls = document.querySelector('#view-watch .controls');
  if (!stage || !controls) return Infinity;
  const box = stage.getBoundingClientRect();
  const below = controls.getBoundingClientRect().bottom - box.bottom;
  // Measured from the top of the document, not the viewport. getBoundingClientRect
  // is relative to the scroll position, so without this the budget shrank as
  // the page scrolled and the boards quietly resized under the reader.
  // Inside a window that scrolls its own <main> (lassemaile.de's light theme),
  // that element is the viewport. A phone scrolls anyway: full-size boards there.
  const main = stage.closest('main');
  const inner = main && getComputedStyle(main).overflowY === 'auto';
  const topOfStage = box.top + (inner ? main.scrollTop : window.scrollY);
  const bottom = inner && window.innerWidth > 700 ? main.getBoundingClientRect().bottom : window.innerHeight;
  return bottom - topOfStage - below - 14;
}

/**
 * Everything in a column that is not the canvas: captions, the ribbon, the
 * gaps between them. Measured rather than tallied up from constants, because
 * those gaps are clamped against the viewport and the constants were about
 * twenty pixels out — which is exactly what still hung off the bottom.
 */
function columnOverhead(columnSelector, canvas) {
  const column = document.querySelector(columnSelector);
  if (!column || !canvas) return 0;
  return Math.max(0, column.getBoundingClientRect().height - canvas.getBoundingClientRect().height);
}

/** Cell size for the champion board, fitting both the width and the height. */
function championCell(rows = 20) {
  const byWidth = cellFor(10, CELL.champion);
  const budget = stageBudget();
  if (!Number.isFinite(budget)) return byWidth;
  const canvas = $('well-3d').hidden ? $('champ-board') : $('well-3d');
  const room = budget - columnOverhead('#view-watch .champ', canvas);
  return Math.max(6, Math.min(byWidth, Math.floor(room / rows)));
}

/**
 * Width for the champion's 3D well.
 *
 * A well is drawn 1.12 times as tall as it is wide, nothing like a 2D
 * board's 1:2, so reusing the board's cell maths made it resize oddly: the
 * height budget was divided as though the well were twenty rows deep.
 */
const WELL_ASPECT = 1.12;

function solidWellWidth() {
  // Not the 2D board's cell cap: a well is a different shape and should use
  // the room a wide screen actually offers it.
  const main = document.querySelector('main')?.clientWidth ?? 900;
  const byWidth = Math.max(200, Math.min(540, Math.floor(main * 0.34)));
  const budget = stageBudget();
  if (!Number.isFinite(budget)) return byWidth;
  const room = budget - columnOverhead('#view-watch .champ', $('well-3d'));
  return Math.max(150, Math.min(byWidth, Math.floor(room / WELL_ASPECT)));
}

/** Width for the row of three wells, which shares its column with the ribbon. */
function solidRowWidth() {
  const column = document.querySelector('.stage-right');
  const byWidth = Math.max(240, Math.min(620, column?.clientWidth ?? 520));
  const budget = stageBudget();
  if (!Number.isFinite(budget)) return byWidth;
  const room = budget - columnOverhead('.stage-right', $('wells-3d'));
  // Each well is a third of the row wide, so the row is width/3*aspect tall.
  return Math.max(180, Math.min(byWidth, Math.floor((room / WELL_ASPECT) * SOLID_ON_SCREEN)));
}

/** Cell size for the wall of small boards: two rows, plus the ribbon below. */
function fieldCell(gap) {
  const byWidth = cellFor(FIELD_COLUMNS * 10, CELL.field, gap * (FIELD_COLUMNS - 1) + 8, $('field').parentElement);
  const budget = stageBudget();
  if (!Number.isFinite(budget)) return byWidth;
  const rows = Math.ceil(ON_SCREEN / FIELD_COLUMNS);
  const room = budget - columnOverhead('.stage-right', $('field')) - gap * (rows - 1);
  return Math.max(3, Math.min(byWidth, Math.floor(room / (rows * 20))));
}

/**
 * An ordinary 2D canvas laid over a board canvas, for the one thing the board
 * painter cannot draw: words.
 */
const overlays = {};
function overlayFor(id, width, height) {
  let overlay = overlays[id];
  if (!overlay) {
    const base = $(id);
    const canvas = document.createElement('canvas');
    canvas.className = 'overlay';
    base.parentElement.insertBefore(canvas, base.nextSibling);
    overlay = overlays[id] = { canvas, ctx: canvas.getContext('2d') };
  }
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  overlay.canvas.style.width = `${width}px`;
  overlay.canvas.style.height = `${height}px`;
  if (overlay.canvas.width !== Math.round(width * dpr)) overlay.canvas.width = Math.round(width * dpr);
  if (overlay.canvas.height !== Math.round(height * dpr)) overlay.canvas.height = Math.round(height * dpr);
  overlay.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  overlay.ctx.clearRect(0, 0, width, height);
  return overlay.ctx;
}

/** Draw boards onto a canvas, sizing the canvas to fit them exactly. */
function paint(id, boards, pad = 0) {
  const painter = painterFor(id);
  let width = 0;
  let height = 0;
  for (const b of boards) {
    width = Math.max(width, b.x + b.state.width * b.cell);
    height = Math.max(height, b.y + b.state.height * b.cell);
  }
  width += pad;
  height += pad;
  painter.draw(boards, width, height);

  const labelled = boards.filter((b) => b.label);
  if (labelled.length === 0 && !overlays[id]) return;
  const ctx = overlayFor(id, width, height);
  for (const b of labelled) {
    const w = b.state.width * b.cell;
    const h = b.state.height * b.cell;
    ctx.fillStyle = 'rgba(8,8,12,0.55)';
    ctx.fillRect(b.x, b.y, w, h);

    // Shrink the wording until it fits: a wall tile is only ~74px across.
    let size = Math.max(7, Math.round(b.cell * 1.15));
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    let text = b.label;
    ctx.font = `700 ${size}px ui-monospace, SFMono-Regular, Menlo, monospace`;
    while (size > 6 && ctx.measureText(text).width > w - 6) {
      size -= 1;
      ctx.font = `700 ${size}px ui-monospace, SFMono-Regular, Menlo, monospace`;
    }
    if (ctx.measureText(text).width > w - 4) {
      text = 'OVER';
      ctx.font = `700 ${size}px ui-monospace, SFMono-Regular, Menlo, monospace`;
    }
    ctx.fillStyle = '#ece9f5';
    ctx.fillText(text, b.x + w / 2, b.y + h / 2);
  }
}

const store = new CheckpointStore();
let pretrained = null;
let view = 'watch';

// ------------------------------------------------------------------- views

const VIEWS = ['watch', 'fight'];
let mode = '2d';

/** The trainer whose numbers the shared readout is showing. */
const active = () => (mode === '3d' ? solid.trainer : trainer);

/** Show the boards and controls that belong to the current view and mode. */
function layout() {
  for (const name of VIEWS) {
    $(`view-${name}`).hidden = name !== view;
    $(`tab-${name}`).setAttribute('aria-selected', String(name === view));
  }
  const solidMode = mode === '3d';
  $('about-3d').hidden = !solidMode;
  $('champ-board').hidden = solidMode;
  $('well-3d').hidden = !solidMode;
  $('field').hidden = solidMode;
  $('wells-3d').hidden = !solidMode;
  for (const overlay of document.querySelectorAll('.overlay')) overlay.hidden = solidMode;
  $('toggle-3d-label').hidden = false;
  $('arena-board').hidden = solidMode;
  $('arena-3d').hidden = !solidMode;
  // The opponents differ by dimension, so the list is rebuilt on every change
  // of either, not only when the arena is opened.
  if (view === 'fight') fillOpponents();

  showRunState();
  const t = active();
  if (t) {
    $('r-gen').textContent = t.generation + 1;
    $('r-best').textContent = t.best ? num(t.best.score) : '—';
    $('r-avg').textContent = num(t.ga.history.at(-1)?.meanScore ?? 0);
    paintRibbon(t);
  }
}

/** Only one population trains at a time: you can only watch one. */
/**
 * Exactly one population trains: the one being watched, in the dimension
 * being watched. The other is suspended rather than merely stopped, so its
 * workers stop competing for cores straight away instead of finishing a
 * generation you are no longer looking at.
 *
 * The arena trains neither. You are watching finished players there.
 */
function retune() {
  const wanted = view === 'watch' && !paused ? mode : null;

  if (wanted !== '2d' && trainer && !trainer.suspended) trainer.suspend();
  if (wanted !== '3d' && solid.trainer && !solid.trainer.suspended) solid.trainer.suspend();

  if (wanted === '3d') {
    initSolid();
  } else if (wanted === '2d' && trainer && !trainer.solved) {
    if (trainer.suspended) trainer.resume(workerPoolEvaluator(WORKER_URL, workersFor()));
    else if (!trainer.running) trainer.start();
  }
}

function show(next) {
  view = next;
  if (next === 'fight') fillOpponents();
  retune();
  layout();
}

$('effort').addEventListener('change', () => {
  saveSettings({ workers: wantedWorkers() });
  applyEffort();
});
$('effort').addEventListener('input', describeEffort);

$('toggle-3d').addEventListener('change', (event) => {
  mode = event.target.checked ? '3d' : '2d';
  saveSettings({ solid: mode === '3d' });
  // A match in the other dimension cannot carry over.
  if (fight && !!fight.solid !== (mode === '3d')) {
    fight = null;
    $('fo-verdict').textContent = '';
  }
  retune();
  layout();
});

for (const button of document.querySelectorAll('[data-view]')) {
  button.addEventListener('click', () => show(button.dataset.view));
}

// --------------------------------------------------------------- evolution

let trainer = null;
let field = [];
let champion = null;
let championId = null;

const num = (v) => Math.round(v).toLocaleString();

// ------------------------------------------------------------ effort dial
//
// How much of the machine training may use. It is the number of worker
// threads, because that is the thing that actually costs: each one pins a
// core while it scores its share of the generation.

/**
 * What the machine says it has. The number is advisory: privacy browsers
 * report 2 whatever the hardware, Safari caps it, and it counts logical
 * cores rather than physical ones, so treat it as a ceiling to stay under
 * and not as a measurement.
 */
function reportedCores() {
  const n = Number(navigator.hardwareConcurrency);
  if (!Number.isFinite(n) || n < 1) return 4; // not implemented: assume modest
  return Math.min(Math.round(n), 64);
}

const CORES = reportedCores();

/**
 * Every core but one. The page needs a thread to draw on; the rest are
 * offered. On a very wide machine the last few workers earn less than the
 * first — the population only splits so many ways — but the choice is the
 * viewer's to make.
 */
const MAX_WORKERS = Math.max(1, CORES - 1);

/** With one worker there is nothing to choose, so the dial is not shown. */
const EFFORT_ADJUSTABLE = MAX_WORKERS > 1;
const SETTINGS_KEY = 'tetris-settings-v1';

/** The switches a visitor set last time. They are preferences, not state. */
function loadSettings() {
  try {
    return JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? '{}') ?? {};
  } catch {
    return {};
  }
}

/**
 * The seed for a run on this browser.
 *
 * One number decides everything about a run: the starting population, every
 * mutation, and the piece sequences each generation is scored on
 * (`seed + generation * 1000 + i`). Leaving it at the library default meant
 * every visitor on every device played out the identical run — the same
 * 400, 400, 10,000 to four decimal places. It is drawn once per browser and
 * kept, so a reload resumes the same run while someone else's differs, and
 * Start over draws a fresh one.
 */
function runSeed(which) {
  const key = `seed-${which}`;
  const saved = loadSettings()[key];
  if (Number.isFinite(saved)) return saved;
  const fresh = (Math.random() * 2 ** 31) >>> 0;
  saveSettings({ [key]: fresh });
  return fresh;
}

/**
 * The sequence the games on screen play.
 *
 * Derived from the run's own seed rather than drawn afresh, so the boards
 * are reproducible with the run, differ between browsers along with it, and
 * every board on screen faces the same pieces — which is the whole point of
 * showing several side by side. Deliberately not the generation's own seed:
 * boards restart at their own pace, so reading that at restart would hand
 * each of them a different sequence and the comparison would mean nothing.
 */
const displaySeed = (which) => (runSeed(which) ^ 0x5f3a7c1d) >>> 0;

const newRunSeed = (which) => {
  const fresh = (Math.random() * 2 ** 31) >>> 0;
  saveSettings({ [`seed-${which}`]: fresh });
  return fresh;
};

function saveSettings(patch) {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify({ ...loadSettings(), ...patch }));
  } catch {
    // Private mode: the page works, it just will not remember.
  }
}

function wantedWorkers() {
  const asked = Number($('effort').value);
  return Math.max(1, Math.min(MAX_WORKERS, Number.isFinite(asked) ? asked : 1));
}

/**
 * Both games use what the dial says.
 *
 * 3D used to take one fewer, because it searches placements on the main
 * thread as well. That made the dial lie: on a four-core machine its three
 * positions read 1, 1 and 2 workers, so two of them looked identical. The
 * main-thread search is bounded by its own time budget per frame anyway, so
 * the reservation bought little and cost clarity.
 */
const workersFor = () => wantedWorkers();

function describeEffort() {
  const n = wantedWorkers();
  const t = active();
  // Workers run flat out while a generation is being scored, so the share of
  // the machine is simply how many of its cores are allowed to be busy.
  // Reporting the measured busy fraction instead would always read 100%,
  // which tells nobody anything.
  const share = Math.round((n / CORES) * 100);
  const state = !t || !t.running ? ' · idle' : '';
  $('effort-label').textContent = `${n}/${CORES} cores · ~${share}%${state}`;
}

function applyEffort() {
  const n = wantedWorkers();
  for (const t of [trainer, solid.trainer]) {
    if (!t || t.evaluator.size === n) continue;
    t.setEvaluator(workerPoolEvaluator(WORKER_URL, n));
  }
  describeEffort();
}

function buildTrainer({ resume = true, seed = null } = {}) {
  const evaluator = workerPoolEvaluator(WORKER_URL, workersFor());
  const config = { ...CONFIG, seed: seed ?? runSeed('2d') };
  const options = { config, evaluator, onGeneration, onProgress, onVerify };
  return (resume && Trainer.load(options)) || new Trainer(options);
}

function onGeneration(stats, t) {
  if (t !== active()) return;
  $('r-gen').textContent = t.generation + 1;
  if (mode === '3d' && t.best && t.best.weights !== solid.best) {
    solid.best = t.best.weights;
    solid.archive.push({ generation: t.best.generation + 1, weights: t.best.weights, score: t.best.score });
    if (solid.archive.length > 8) solid.archive.splice(1, 1); // thin the middle, keep the first

    // The open scan belongs to the previous genome; start the next piece with
    // the new one rather than finishing someone else's decision.
    solid.chooser = null;
  }

  showRunState();
  $('r-best').textContent = t.best ? num(t.best.score) : '—';
  $('r-avg').textContent = num(stats.meanScore ?? 0);
  if (t.best) store.record({ ...t.best, label: `generation ${t.best.generation + 1}` });
  describeEffort();
  paintRibbon(t);
}

/**
 * The banner and the pause button describe whichever run is on screen. The
 * 2D and 3D runs are separate populations with separate fates: one of them
 * finishing must not stop or disclaim the other.
 */
function showRunState() {
  const t = active();
  const verifying = t?.verifying;
  const solved = t?.solved === true;
  const failed = verifying && verifying.passed === false;

  $('solved').hidden = !solved && !failed;
  if (solved) {
    $('solved').textContent =
      `Solved in ${mode === '3d' ? '3D' : '2D'}. The champion passed ${num(SOLVE_TARGET)} in all `
      + `${verifying?.games ?? 10} unseen games. Training stopped.`;
  } else if (failed) {
    $('solved').textContent =
      `Nearly: the champion passed ${num(SOLVE_TARGET)} while training but fell short on game `
      + `${verifying.done} of ${verifying.games} on unseen seeds, so the run continues.`;
  }

  $('btn-pause').disabled = solved;
  $('btn-pause').textContent = solved || paused ? 'Resume' : 'Pause';
  if (solved) {
    $('progress-text').textContent = 'Training finished';
    $('progress-fill').style.width = '100%';
  }
}

/** Confirmation of a champion on unseen games, as it happens. */
function onVerify(state, t) {
  if (t !== active()) return;
  if (state.passed === null) {
    $('progress-text').textContent =
      `Confirming the champion: ${num(SOLVE_TARGET)} in each of ${state.games} unseen games…`;
  }
  showRunState();
}

/** How far through scoring the current generation the workers are. */
function onProgress(progress, t) {
  if (t !== active()) return;
  if (t.verifying && t.verifying.passed === null) return; // a check is running
  const share = progress.total ? progress.done / progress.total : 0;
  $('progress-fill').style.width = `${(share * 100).toFixed(1)}%`;
  $('progress-text').textContent =
    `Scoring generation ${t.generation + 1} — ${progress.done} of ${progress.total} players`;
  $('progress-best').textContent = progress.bestScore ? `best this round ${num(progress.bestScore)}` : '';
}

/** Generation the pointer is over in the ribbon, or -1. */
let ribbonHover = -1;

const ribbonValues = (t) => t.ga.history.map((h) => h.bestScore ?? h.bestLines);

function paintRibbon(t) {
  if (!t) return;
  drawRibbon($('ribbon'), ribbonValues(t), t.running, ribbonHover);
}

// Hovering a bar names its generation and score. The ribbon redraws on the
// move rather than keeping a separate tooltip element: it is one small
// canvas, and a second element would have to track its position anyway.
$('ribbon').addEventListener('pointermove', (event) => {
  const t = active();
  if (!t) return;
  const next = generationAt($('ribbon'), ribbonValues(t), t.running, event.offsetX);
  if (next === ribbonHover) return;
  ribbonHover = next;
  $('ribbon').style.cursor = next >= 0 ? 'pointer' : '';
  paintRibbon(t);
});

$('ribbon').addEventListener('pointerleave', () => {
  if (ribbonHover === -1) return;
  ribbonHover = -1;
  $('ribbon').style.cursor = '';
  paintRibbon(active());
});

const DEAD_DWELL_MS = 1800;

/**
 * Keep twelve games running on screen. Each tile plays a genome from the
 * current population to the end, holds on GAME OVER for a moment, then starts
 * again with whatever the population looks like by then.
 *
 * It deliberately does not reset the whole field every generation: at a low
 * piece cap a generation is scored in about a second, so doing that meant no
 * game on screen ever finished.
 */
function newTile(index) {
  const population = trainer.ga.population;
  return {
    spectator: new Spectator(population[index % population.length], {
      seed: displaySeed('2d'),
      movesPerSecond: 34,
      maxPieces: trainer.config.maxPieces,
    }),
    deadFor: 0,
  };
}

function syncField(dt) {
  if (!trainer) return;
  if (field.length !== ON_SCREEN) field = Array.from({ length: ON_SCREEN }, (_, i) => newTile(i));
  field.forEach((slot, i) => {
    if (!slot.spectator.done) return;
    slot.deadFor += dt;
    if (slot.deadFor >= DEAD_DWELL_MS) field[i] = newTile(i);
  });
  // Say what is actually on screen. These are not a synchronised snapshot of
  // one round: each tile restarts on its own a moment after it tops out, and
  // picks up whatever the population holds then, so at any instant they come
  // from several generations. Resetting them together each generation was the
  // obvious alternative and a worse one — a generation is scored in about a
  // second, so no game on screen ever reached its end.
  $('field-caption').textContent =
    `${ON_SCREEN} players from the live population of ${trainer.config.populationSize}, `
    + 'all on the same pieces, each playing until it tops out';
}

function syncChampion() {
  let source = null;
  if (trainer?.best) {
    source = {
      weights: trainer.best.weights,
      id: `g${trainer.best.generation}`,
      label: `from generation ${trainer.best.generation + 1}`,
    };
  } else if (trainer) {
    // Nothing selected yet: an untrained genome, which plays exactly as
    // badly as it should. The reference bot belongs to the arena, not here.
    source = { weights: trainer.ga.population[0], id: 'untrained', label: 'untrained, generation 1' };
  }
  if (!source) return;
  if (championId === source.id && champion && !champion.done) return;
  championId = source.id;
  $('champ-origin').textContent = source.label;
  champion = new Spectator(source.weights, {
    seed: (Math.random() * 2 ** 31) >>> 0,
    movesPerSecond: 40,
  });
}

function renderWatch(dt) {
  syncField(dt);
  syncChampion();

  const gap = 10;
  const cell = fieldCell(gap);
  const boards = [];
  let alive = 0;
  let leader = -1;
  let leaderLines = -1;

  field.forEach((slot, i) => {
    slot.spectator.advance(dt);
    if (slot.spectator.done) return;
    alive += 1;
    if (slot.spectator.game.lines > leaderLines) {
      leaderLines = slot.spectator.game.lines;
      leader = i;
    }
  });

  field.forEach((slot, i) => {
    const state = slot.spectator.state();
    boards.push({
      x: 2 + (i % FIELD_COLUMNS) * (state.width * cell + gap),
      y: 2 + Math.floor(i / FIELD_COLUMNS) * (state.height * cell + gap + 6),
      cell,
      state,
      ghost: false,
      alpha: slot.spectator.done ? 0.65 : 1,
      grey: slot.spectator.done,
      label: slot.spectator.done ? 'GAME OVER' : null,
      frame: i === leader ? LEADER : EDGE,
    });
  });
  paint('field', boards, 4);

  if (champion) {
    champion.advance(dt);
    const state = champion.state();
    paint('champ-board', [{
      x: 0,
      y: 0,
      cell: championCell(),
      state,
      grey: champion.done,
      label: champion.done ? (state.maxedOut ? 'MAXED OUT' : 'GAME OVER') : null,
    }]);
    if (champion.done) championId = null;
  }
}

$('btn-pause').addEventListener('click', async () => {
  paused = !paused;
  $('btn-pause').textContent = paused ? 'Resume' : 'Pause';
  setTimeout(describeEffort, 0);
  const t = active();
  if (!t) return;
  if (paused) await t.stop();
  else if (!t.solved) t.start();
  paintRibbon(t);
});

$('btn-restart').addEventListener('click', () => {
  // Instant: the generation in flight is abandoned rather than awaited, which
  // at a high piece cap could otherwise take minutes.
  if (mode === '3d') {
    solid.trainer?.cancel();
    Trainer.clear(undefined, SOLID_CHECKPOINT);
    newRunSeed('3d'); // a different run, not a replay of the same one
    solid.trainer = null;
    solid.best = null;
    solid.champGame = null;
    solid.wells = [];
    solid.archive = [];
    initSolid();
  } else {
    trainer?.cancel();
    Trainer.clear();
    store.clear();
    field = [];
    championId = null;
    champion = null;
      trainer = buildTrainer({ resume: false, seed: newRunSeed('2d') });
    trainer.start();
  }

  $('r-gen').textContent = '1';
  $('r-best').textContent = '—';
  $('r-avg').textContent = '—';
  $('progress-fill').style.width = '0%';
  $('progress-text').textContent = 'Scoring generation 1';
  $('progress-best').textContent = '';
  $('solved').hidden = true;
  paused = false;
  $('btn-pause').disabled = false;
  $('btn-pause').textContent = 'Pause';
  paintRibbon(active());
});

// -------------------------------------------------------------- the match

let fight = null;

const HUMAN = 'you';

/**
 * Arena speed. The dial starts where the arena has always run and ends at one
 * placement per frame, which is as fast as anything can be watched: the
 * spectator stops animating the slide and simply puts each piece where the
 * player decided to put it.
 */
const SPEEDS = [
  { label: 'normal', movesPerSecond: 42 },
  { label: 'fast', movesPerSecond: 90 },
  { label: 'faster', movesPerSecond: 180 },
  { label: 'blitz', movesPerSecond: 400 },
  { label: 'very fast', movesPerSecond: 900 },
  { label: 'ludicrous', movesPerSecond: 2000 },
  { label: 'a piece per frame', instant: true },
];

const currentSpeed = () => SPEEDS[Number($('fo-speed').value)] ?? SPEEDS[0];

// How long a 3D match takes over a piece, per notch of the same dial. The
// last notch decides a piece every frame.
const SOLID_SPEED_MS = [520, 300, 170, 95, 50, 25, 0];
const solidPieceMs = () => SOLID_SPEED_MS[Number($('fo-speed').value)] ?? SOLID_SPEED_MS[0];

function applySpeed() {
  const speed = currentSpeed();
  $('fo-speed-label').textContent = speed.label;
  if (!fight || fight.solid) return;
  for (const side of ['left', 'right']) {
    const fighter = fight[side];
    // Only the bots: a human plays at human speed whatever the dial says.
    if (fighter.kind === HUMAN) continue;
    fighter.runner.instant = speed.instant === true;
    fighter.runner.movesPerSecond = speed.movesPerSecond ?? 42;
  }
}

$('fo-speed').addEventListener('input', applySpeed);

function fighterOptions() {
  if (mode === '3d') {
    const options = solid.archive.map((entry) => ({
      value: `g${entry.generation}`,
      label: `Generation ${entry.generation} · ${num(entry.score)}`,
    })).reverse();
    if (solid.pretrained) options.push({ value: 'shipped', label: 'Reference bot' });
    return options.length ? options : [{ value: 'none', label: 'train a generation first' }];
  }
  const options = [{ value: HUMAN, label: 'You' }];
  if (trainer?.best) options.push({ value: 'champion', label: `Champion · generation ${trainer.best.generation + 1}` });
  if (pretrained) options.push({ value: 'pretrained', label: 'Reference bot' });
  for (const entry of store.list()) options.push({ value: entry.id, label: entry.label.replace(/^g/, 'G') });
  return options;
}

function fillOpponents() {
  const options = fighterOptions();
  for (const [side, fallback] of [['left', HUMAN], ['right', 'champion']]) {
    const select = $(`fo-${side}`);
    const previous = select.value;
    select.replaceChildren(...options.map(({ value, label }) => {
      const option = document.createElement('option');
      option.value = value;
      option.textContent = label;
      return option;
    }));
    if ([...select.options].some((o) => o.value === previous)) select.value = previous;
    else if ([...select.options].some((o) => o.value === fallback)) select.value = fallback;
  }
}

function weightsFor(value) {
  if (mode === '3d') {
    if (value === 'shipped') return solid.pretrained?.weights;
    return solid.archive.find((e) => `g${e.generation}` === value)?.weights;
  }
  if (value === 'champion') return trainer?.best?.weights;
  if (value === 'pretrained') return pretrained?.weights;
  return store.get(value)?.weights;
}

function buildFighter(side, seed) {
  const select = $(`fo-${side}`);
  const label = select.selectedOptions[0]?.textContent ?? '—';
  $(`name-${side}`).textContent = label;
  if (select.value === HUMAN) return { kind: HUMAN, runner: new HumanGame({ seed }) };
  const weights = weightsFor(select.value);
  if (!weights) return null;
  const speed = currentSpeed();
  return {
    kind: 'bot',
    runner: new Spectator(weights, { seed, movesPerSecond: speed.movesPerSecond ?? 42, instant: speed.instant === true }),
  };
}

const gameOf = (fighter) => fighter.runner.game;
const finished = (fighter) => (fighter.kind === HUMAN ? fighter.runner.game.over : fighter.runner.done);

/** A 3D match: two genomes, one well each, the same pieces. */
function startSolidFight() {
  const seed = (Math.random() * 1e6) | 0;
  const build = (side) => {
    const select = $(`fo-${side}`);
    const weights = weightsFor(select.value);
    $(`name-${side}`).textContent = select.selectedOptions[0]?.textContent ?? '—';
    if (!weights) return null;
    return {
      kind: 'bot',
      weights: Float64Array.from(weights),
      game: new Tetris3D({ seed }),
      chooser: null,
      elapsed: 0,
    };
  };

  const left = build('left');
  const right = build('right');
  if (!left || !right) {
    $('fo-verdict').textContent = 'No trained 3D players yet — let a generation or two run first.';
    return;
  }
  if (solid.arenaCameras.length !== 2) solid.arenaCameras = [newCamera(0.6), newCamera(1.3)];
  for (const id of ['score-left', 'score-right']) $(id).classList.remove('winner');
  $('fo-verdict').textContent = '';
  fight = { left, right, over: false, solid: true };
}

function renderSolidFight(dt) {
  const spin = dt * 0.00032;
  for (const camera of solid.arenaCameras) if (camera.spin) camera.angle += spin;

  for (const side of ['left', 'right']) {
    const fighter = fight[side];
    if (fighter.game.over || dt === 0) continue;
    if (!fighter.chooser) {
      fighter.chooser = createChooser3D(fighter.game, fighter.weights);
      fighter.elapsed = 0;
    }
    fighter.elapsed += dt;
    const pace = solidPieceMs();
    const placement = fighter.chooser.advanceTo(pace === 0 ? 1 : fighter.elapsed / pace);
    if (fighter.chooser.done) {
      fighter.chooser = null;
      if (placement) fighter.game.applyPlacement(placement);
      else fighter.game.over = true;
    }
  }

  if (solid.arenaPainter === undefined) {
    solid.arenaPainter = createWellPainter($('arena-3d')) ?? null;
    if (solid.arenaPainter) {
      attachControls($('arena-3d'), (event, canvas) => solid.arenaCameras[event.offsetX < canvas.clientWidth / 2 ? 0 : 1]);
    }
  }

  const width = Math.max(280, Math.min(620, document.querySelector('main').clientWidth * 0.46));
  if (solid.arenaPainter) {
    solid.arenaPainter.drawRow(['left', 'right'].map((side, i) => {
      const state = fight[side].game.getState();
      if (state.active) state.active.pieceId = PIECE_BY_NAME[state.active.name].id;
      return {
        state,
        angle: solid.arenaCameras[i]?.angle,
        elevation: solid.arenaCameras[i]?.elevation,
        colorOf: fight[side].game.over ? () => '#4a4660' : (id) => COLOR_BY_PIECE_ID[id] ?? '#8f8aa3',
      };
    }), {
      angle: 0,
      elevation: 0.62,
      colorOf: (id) => COLOR_BY_PIECE_ID[id] ?? '#8f8aa3',
      cssWidth: width,
      cssHeight: Math.round(width / 2 * 1.2),
      gap: 14,
    });
  }

  const l = fight.left.game;
  const r = fight.right.game;
  $('score-left').querySelector('b').textContent = num(l.score);
  $('score-right').querySelector('b').textContent = num(r.score);

  if (!fight.over && l.over && r.over) {
    fight.over = true;
    if (l.score === r.score) {
      $('fo-verdict').textContent = `Dead heat, ${num(l.score)} each.`;
      return;
    }
    const winner = l.score > r.score ? 'left' : 'right';
    $(`score-${winner}`).classList.add('winner');
    $('fo-verdict').textContent =
      `${$(`name-${winner}`).textContent} wins, ${num(Math.max(l.score, r.score))} to ${num(Math.min(l.score, r.score))}.`;
  }
}

$('fo-start').addEventListener('click', () => {
  if (mode === '3d') { startSolidFight(); return; }
  const seed = (Math.random() * 1e6) | 0;
  const left = buildFighter('left', seed);
  const right = buildFighter('right', seed);
  if (!left || !right) {
    $('fo-verdict').textContent = 'That side has no trained bot yet — let a few generations run first.';
    return;
  }
  $('fo-verdict').textContent = '';
  for (const id of ['score-left', 'score-right']) $(id).classList.remove('winner');
  fight = { left, right, over: false };
  applySpeed();
});

function renderFight(dt) {
  if (!fight) return;
  if (fight.solid) { renderSolidFight(dt); return; }
  for (const side of ['left', 'right']) {
    const fighter = fight[side];
    if (finished(fighter)) continue;
    if (fighter.kind === HUMAN) fighter.runner.tick(dt);
    else fighter.runner.advance(dt);
  }

  const cell = cellFor(20, CELL.arena, 58);
  const leftState = gameOf(fight.left).getState();
  const rightState = gameOf(fight.right).getState();
  const over = (side) => finished(fight[side]);
  const label = (state, side) => (over(side) ? (state.maxedOut ? 'MAXED OUT' : 'GAME OVER') : null);
  paint('arena-board', [
    {
      x: 3, y: 3, cell, state: leftState, grey: over('left'), label: label(leftState, 'left'),
      frame: fight.over && leftState.score >= rightState.score ? LEADER : EDGE,
    },
    {
      x: 3 + leftState.width * cell + 52, y: 3, cell, state: rightState, grey: over('right'), label: label(rightState, 'right'),
      frame: fight.over && rightState.score >= leftState.score ? LEADER : EDGE,
    },
  ], 6);

  $('score-left').querySelector('b').textContent = num(leftState.score);
  $('score-right').querySelector('b').textContent = num(rightState.score);

  if (!fight.over && finished(fight.left) && finished(fight.right)) {
    fight.over = true;
    const l = leftState.score;
    const r = rightState.score;
    if (l === r) {
      $('fo-verdict').textContent = `Dead heat, ${num(l)} each.`;
      return;
    }
    const winner = l > r ? 'left' : 'right';
    const maxed = (winner === 'left' ? leftState : rightState).maxedOut;
    $(`score-${winner}`).classList.add('winner');
    $('fo-verdict').textContent = maxed
      ? `${$(`name-${winner}`).textContent} maxed out the counter at ${num(MAX_SCORE)}.`
      : `${$(`name-${winner}`).textContent} wins, ${num(Math.max(l, r))} to ${num(Math.min(l, r))}.`;
  }
}

// ---------------------------------------------------------------- 3D mode
//
// 3D is not a separate page: it swaps which game the training view is
// training and watching. Everything around it — the readout, the progress
// bar, the ribbon, the champion slot — is the same furniture.

// Smaller and shorter than the 2D run: a 10x10 well costs around ten times
// as much per piece, and a generation that takes half a minute means the
// champion on screen is stale almost all of the time.
const SOLID_CONFIG = {
  populationSize: 16,
  gamesPerGenome: 1,
  maxPieces: 120,
  eliteCount: 2,
  game: '3d',
};
const SOLID_ON_SCREEN = 3;
const SOLID_CHECKPOINT = 'tetris-ga-3d-checkpoint-v1';
// How long a piece takes to be decided and land. Pacing by time rather than
// by work keeps the drop rate steady: the number of placements to consider
// swings from a few hundred to a thousand depending on the stack.
const CHAMP_PIECE_MS = 420;
const WELL_PIECE_MS = 620;
const COLOR_BY_PIECE_ID = Object.fromEntries(PIECES_3D.map((p) => [p.id, p.color]));

/** A camera per well, so each can be turned around on its own. */
const newCamera = (angle) => ({ angle, elevation: 0.62, spin: true, idle: null });

const solid = {
  trainer: null,
  champPainter: undefined,
  rowPainter: null,
  pretrained: null,
  arenaPainter: undefined,
  arenaCameras: [],
  archive: [],
  cameras: [],
  champGame: null,
  wells: [],
  best: null,
  acc: 0,
  camera: newCamera(0.6),
};

const solidReady = () => solid.champPainter != null;

function initSolid() {
  if (solid.champPainter === undefined) {
    solid.champPainter = createWellPainter($('well-3d')) ?? null;
    if (!solid.champPainter) {
      $('s-unsupported').hidden = false;
      return;
    }
    solid.rowPainter = createWellPainter($('wells-3d'));
    // The champion has its own camera; the three small wells share a canvas,
    // so which one a drag turns is worked out from where the pointer went down.
    attachControls($('well-3d'), () => solid.camera);
    attachControls($('wells-3d'), (event, canvas) => {
      const share = canvas.clientWidth / SOLID_ON_SCREEN;
      const index = Math.max(0, Math.min(SOLID_ON_SCREEN - 1, Math.floor(event.offsetX / share)));
      return solid.cameras[index];
    });
  }
  if (!solid.champPainter) return;

  if (!solid.trainer) {
    // Resume where this browser left off, the same way the 2D run does. A 3D
    // generation takes minutes, so losing one to a reload is expensive.
    const options = {
      config: { ...SOLID_CONFIG, seed: runSeed('3d') },
      evaluator: workerPoolEvaluator(WORKER_URL, workersFor()),
      storageKey: SOLID_CHECKPOINT,
      onGeneration,
      onProgress,
      onVerify,
    };
    solid.trainer = Trainer.load(options) ?? new Trainer(options);
  }
  if (paused || solid.trainer.solved) return;
  if (solid.trainer.suspended) solid.trainer.resume(workerPoolEvaluator(WORKER_URL, workersFor()));
  else if (!solid.trainer.running) solid.trainer.start();
}

/** Drag to look around a well. */
function attachControls(canvas, cameraFor) {
  let camera = null;
  let lastX = 0;
  let lastY = 0;

  canvas.addEventListener('pointerdown', (event) => {
    camera = cameraFor(event, canvas);
    if (!camera) return;
    camera.spin = false;
    clearTimeout(camera.idle);
    lastX = event.clientX;
    lastY = event.clientY;
    canvas.setPointerCapture(event.pointerId);
  });

  canvas.addEventListener('pointermove', (event) => {
    if (!camera) return;
    camera.angle += (event.clientX - lastX) * 0.01;
    camera.elevation = Math.min(1.5, Math.max(-0.25, camera.elevation + (event.clientY - lastY) * 0.006));
    lastX = event.clientX;
    lastY = event.clientY;
  });

  const release = () => {
    if (!camera) return;
    const released = camera;
    camera = null;
    // Give the viewer a moment before taking the camera back.
    released.idle = setTimeout(() => { released.spin = true; }, 4000);
  };
  canvas.addEventListener('pointerup', release);
  canvas.addEventListener('pointercancel', release);

}

/**
 * One of the three wells on screen.
 *
 * All three share a seed, so they genuinely face the same pieces and any
 * difference between them is the player. Each takes one of the current
 * population's best genomes at the moment it starts, so a well is never more
 * than one game behind the run — they cannot all be restarted together every
 * generation, because a 3D game lasts far longer than a generation takes to
 * score.
 */
function newWell(index) {
  const population = solid.trainer.ga.population;
  return {
    game: new Tetris3D({ seed: displaySeed('3d') }),
    weights: population[index % population.length],
    generation: solid.trainer.generation + 1,
    deadFor: 0,
    chooser: null,
    elapsed: 0,
  };
}

function drawWell(painter, game, size, dim = false) {
  const state = game.getState();
  if (state.active) state.active.pieceId = PIECE_BY_NAME[state.active.name].id;
  painter.draw(state, {
    angle: solid.camera.angle,
    elevation: solid.camera.elevation,
    colorOf: (id) => (dim ? '#4a4660' : (COLOR_BY_PIECE_ID[id] ?? '#8f8aa3')),
    cssWidth: size,
    cssHeight: Math.round(size * WELL_ASPECT),
  });
}

function renderSolid(dt) {
  if (!solidReady()) return;
  // A touch brisker than it was, and every well turns on its own camera.
  const spin = dt * 0.00032;
  if (solid.camera.spin) solid.camera.angle += spin;
  for (const camera of solid.cameras) if (camera.spin) camera.angle += spin;
  // The choosers work in their own time budget rather than off the frame
  // delta, so pausing has to stop them explicitly: dt alone will not.
  const frozen = dt === 0;

  // The champion's own game. A finished well is held for a moment, greyed,
  // before a fresh one starts — the same courtesy the small wells get.
  if (!solid.champGame) {
    solid.champGame = new Tetris3D({ seed: (Math.random() * 2 ** 31) >>> 0 });
    solid.chooser = null;
    solid.elapsed = 0;
    solid.deadFor = 0;
  }

  // This run's own champion, or an untrained genome until it has one. The
  // reference bot is deliberately not shown here: training is about what
  // this run has produced, and a shipped player sitting in the champion slot
  // made an untrained run look as though it had already got somewhere.
  const showing = solid.best ?? solid.trainer?.ga.population[0] ?? null;

  if (solid.champGame.over) {
    solid.deadFor += dt;
    if (solid.deadFor >= DEAD_DWELL_MS) {
      // Replace it here and now. Clearing it and letting the next frame
      // rebuild left this one drawing a null well, which threw and took the
      // whole animation loop with it: the page froze while training carried
      // on in the workers, and only a reload brought it back.
      solid.champGame = new Tetris3D({ seed: (Math.random() * 2 ** 31) >>> 0 });
      solid.chooser = null;
      solid.elapsed = 0;
      solid.deadFor = 0;
    }
  } else if (showing && !frozen) {
    if (!solid.chooser) {
      solid.chooser = createChooser3D(solid.champGame, Float64Array.from(showing));
      solid.elapsed = 0;
    }
    solid.elapsed += dt;
    const placement = solid.chooser.advanceTo(solid.elapsed / CHAMP_PIECE_MS);
    if (solid.chooser.done) {
      solid.chooser = null;
      if (placement) solid.champGame.applyPlacement(placement);
      else solid.champGame.over = true;
    }
  }

  const champSize = solidWellWidth();
  drawWell(solid.champPainter, solid.champGame, champSize, solid.champGame.over);
  $('champ-origin').textContent = solid.best
    ? ` · generation ${(solid.trainer?.best?.generation ?? 0) + 1}`
    : ' · untrained, generation 1';

  // Three of the current population beside it.
  if (solid.wells.length !== SOLID_ON_SCREEN && solid.trainer) {
    solid.wells = Array.from({ length: SOLID_ON_SCREEN }, (_, i) => newWell(i));
    // Start them at different angles so three wells do not read as one
    // picture repeated three times.
    solid.cameras = Array.from({ length: SOLID_ON_SCREEN }, (_, i) => newCamera(0.6 + i * 0.7));
  }
  // Advance each of the three, then draw them all in one pass.
  solid.wells.forEach((well, i) => {
    if (frozen) return;
    if (well.game.over) {
      well.deadFor += dt;
      if (well.deadFor >= DEAD_DWELL_MS) solid.wells[i] = newWell(i);
      return;
    }
    if (!well.chooser) {
      well.chooser = createChooser3D(well.game, Float64Array.from(well.weights));
      well.elapsed = 0;
    }
    well.elapsed += dt;
    const placement = well.chooser.advanceTo(well.elapsed / WELL_PIECE_MS);
    if (well.chooser.done) {
      well.chooser = null;
      if (placement) well.game.applyPlacement(placement);
      else well.game.over = true;
    }
  });

  if (solid.rowPainter) {
    const rowWidth = solidRowWidth();
    solid.rowPainter.drawRow(solid.wells.map((well, i) => {
      const state = well.game.getState();
      if (state.active) state.active.pieceId = PIECE_BY_NAME[state.active.name].id;
      return {
        state,
        angle: solid.cameras[i]?.angle,
        elevation: solid.cameras[i]?.elevation,
        colorOf: well.game.over
          ? () => '#4a4660'
          : (id) => COLOR_BY_PIECE_ID[id] ?? '#8f8aa3',
      };
    }), {
      angle: solid.camera.angle,
      elevation: solid.camera.elevation,
      colorOf: (id) => COLOR_BY_PIECE_ID[id] ?? '#8f8aa3',
      cssWidth: rowWidth,
      cssHeight: Math.round((rowWidth / SOLID_ON_SCREEN) * WELL_ASPECT),
      gap: 12,
    });
  }

  const generations = [...new Set(solid.wells.map((w) => w.generation))].sort((a, b) => a - b);
  const from = generations.length === 1 ? `generation ${generations[0]}` : `generations ${generations[0]}\u2013${generations.at(-1)}`;
  $('field-caption').textContent =
    `The best ${SOLID_ON_SCREEN} of ${from}, all on the same pieces`;
}

// --------------------------------------------------------- keyboard routing

/** Whichever arena sides the viewer is playing themselves. */
const humanSides = () => {
  if (view !== 'fight' || !fight) return [];
  return ['left', 'right'].filter((side) => fight[side].kind === HUMAN).map((side) => fight[side].runner);
};

window.addEventListener('keydown', (event) => {
  if (event.target instanceof HTMLSelectElement) return;
  for (const target of humanSides()) if (target.keyDown(event)) event.preventDefault();
});
window.addEventListener('keyup', (event) => {
  for (const target of humanSides()) target.keyUp(event);
});

// --------------------------------------------------------------- main loop

let paused = false;

let lastFrame = performance.now();
let reportedFailure = false;

function frame(now) {
  // A backgrounded tab returns a huge delta; clamp it.
  // Paused freezes the games on screen too: the frame still draws, it just
  // advances nothing. Dragging still works, since it writes the angle
  // directly rather than going through the frame's clock.
  const dt = paused ? 0 : Math.min(now - lastFrame, 50);
  lastFrame = now;
  try {
    if (view === 'fight') renderFight(dt);
    else if (mode === '3d') renderSolid(dt);
    else renderWatch(dt);
  } catch (error) {
    // A thrown frame used to end the animation for good, with no clue why.
    // Keep going and say so once: a stuttering page beats a frozen one.
    if (!reportedFailure) {
      reportedFailure = true;
      console.error('frame failed', error);
      $('solved').hidden = false;
      $('solved').textContent = 'Something went wrong drawing a frame. It will keep trying; reload if it looks stuck.';
    }
  }
  requestAnimationFrame(frame);
}

// ----------------------------------------------------------------- startup

try {
  const response = await fetch(new URL('./pretrained.json', import.meta.url));
  if (response.ok) {
    const loaded = await response.json();
    // Feature definitions are versioned: older weights would be read against
    // the wrong features and play badly for no visible reason.
    pretrained = loaded.version === GENOME_VERSION ? loaded : null;
  }
} catch {
  // No pretrained file: the page still works, it just starts from random weights.
}

try {
  const response = await fetch(new URL('./pretrained3d.json', import.meta.url));
  if (response.ok) {
    const loaded = await response.json();
    solid.pretrained = loaded.version === GENOME_VERSION_3D ? loaded : null;
  }
} catch {
  // Same again: 3D simply starts from scratch without it.
}

const settings = loadSettings();
$('effort').min = '1';
$('effort').max = String(MAX_WORKERS);
$('effort').value = String(Math.max(1, Math.min(MAX_WORKERS, settings.workers ?? Math.ceil(MAX_WORKERS / 2))));
// A slider with one position would be a lie; say the number instead.
$('effort').hidden = !EFFORT_ADJUSTABLE;
if (!EFFORT_ADJUSTABLE) $('effort').closest('.pick').firstChild.textContent = 'Using ';
describeEffort();
$('x-pop').textContent = CONFIG.populationSize;
trainer = buildTrainer();
$('r-gen').textContent = trainer.generation + 1;
if (trainer.best) $('r-best').textContent = num(trainer.best.score);
paintRibbon(trainer);
window.addEventListener('resize', () => paintRibbon(active()));
trainer.start();

// Put the visitor back in the mode they left in. This runs after the 2D
// trainer is built, so retune() can stop it and start the 3D one.
if (settings.solid) {
  $('toggle-3d').checked = true;
  mode = '3d';
  retune();
  layout();
}

describeEffort();
requestAnimationFrame(frame);
