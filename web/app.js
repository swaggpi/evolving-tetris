// UI wiring. Game logic lives in the src/ modules; this file only moves data
// between the trainer, the canvases and the two views.
//
// The page is meant to be watched, not operated: it starts evolving on load
// and exposes two buttons. Everything that used to be a form field is a
// constant here, chosen so a generation lands in a second or two at the start.

import { createPainter } from '../src/boardpainter.js';
import { drawRibbon } from '../src/ribbon.js';
import { Trainer, workerPoolEvaluator } from '../src/trainer.js';
import { CheckpointStore } from '../src/checkpoints.js';
import { Spectator } from '../src/spectator.js';
import { HumanGame } from '../src/human.js';
import { GENOME_VERSION } from '../src/features.js';
import { MAX_SCORE } from '../src/engine.js';
import { createWellPainter } from '../src3d/render3d.js';
import { Tetris3D } from '../src3d/engine3d.js';
import { choosePlacement3D } from '../src3d/agent3d.js';
import { PIECES_3D, PIECE_BY_NAME } from '../src3d/pieces3d.js';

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

const VIEWS = ['watch', 'fight', 'solid'];
let mode = '2d';

/** The trainer whose numbers the shared readout is showing. */
const active = () => (mode === '3d' ? solid.trainer : trainer);

function show(next) {
  for (const name of VIEWS) $(`tab-${name}`).setAttribute('aria-selected', String(name === next));
  view = next === 'fight' ? 'fight' : 'watch';
  mode = next === 'solid' ? '3d' : '2d';

  $('view-watch').hidden = view !== 'watch';
  $('view-fight').hidden = view !== 'fight';
  $('about-3d').hidden = mode !== '3d';

  // Swap which boards the training view shows.
  $('champ-board').hidden = mode === '3d';
  $('well-3d').hidden = mode !== '3d';
  $('field').hidden = mode === '3d';
  $('wells-3d').hidden = mode !== '3d';
  for (const overlay of document.querySelectorAll('.overlay')) overlay.hidden = mode === '3d';

  if (next === 'fight') fillOpponents();

  // Only one population trains at a time; you can only watch one.
  if (mode === '3d') {
    trainer?.stop();
    initSolid();
  } else {
    solid.trainer?.stop();
    if (view === 'watch' && trainer && !trainer.solved && !trainer.running) trainer.start();
  }
  const t = active();
  if (t) {
    $('r-gen').textContent = t.generation + 1;
    $('r-best').textContent = t.best ? num(t.best.score) : '—';
    paintRibbon(t);
  }
}

for (const button of document.querySelectorAll('[data-view]')) {
  button.addEventListener('click', () => show(button.dataset.view));
}

// --------------------------------------------------------------- evolution

let trainer = null;
let field = [];
let champion = null;
let championId = null;
// Set by "Start over": from then on the page must show this run's own player,
// never the bot it shipped with, or starting from zero looks like nothing
// happened while the pretrained champion plays on in the big board.
let fromScratch = false;

const num = (v) => Math.round(v).toLocaleString();

function buildTrainer({ resume = true, seed = null } = {}) {
  const evaluator = workerPoolEvaluator(WORKER_URL);
  // Everything is seeded, so without a fresh seed every "Start over" would
  // replay the identical run, piece for piece.
  const config = seed === null ? CONFIG : { ...CONFIG, seed };
  const options = { config, evaluator, onGeneration, onProgress };
  return (resume && Trainer.load(options)) || new Trainer(options);
}

function onGeneration(stats, t) {
  if (t !== active()) return;
  $('r-gen').textContent = t.generation + 1;
  if (mode === '3d' && t.best) solid.best = t.best.weights;

  // Maxing out ends the run: nothing can score higher, so there is nothing
  // left to select for.
  if (t.solved) {
    $('solved').hidden = false;
    $('solved').textContent =
      `Solved. A player in generation ${t.generation + 1} maxed out the counter at ${num(MAX_SCORE)}. Training stopped.`;
    $('btn-pause').textContent = 'Resume';
    $('btn-pause').disabled = true;
    $('progress-text').textContent = 'Training finished';
    $('progress-fill').style.width = '100%';
  }
  $('r-best').textContent = t.best ? num(t.best.score) : '—';
  if (t.best) store.record({ ...t.best, label: `generation ${t.best.generation + 1}` });
  paintRibbon(t);
}

/** How far through scoring the current generation the workers are. */
function onProgress(progress, t) {
  if (t !== active()) return;
  const share = progress.total ? progress.done / progress.total : 0;
  $('progress-fill').style.width = `${(share * 100).toFixed(1)}%`;
  $('progress-text').textContent =
    `Scoring generation ${t.generation + 1} — ${progress.done} of ${progress.total} players`;
  $('progress-best').textContent = progress.bestScore ? `best this round ${num(progress.bestScore)}` : '';
}

function paintRibbon(t) {
  if (!t) return;
  drawRibbon($('ribbon'), t.ga.history.map((s) => s.bestScore ?? s.bestLines), t.running);
}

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
      seed: trainer.seeds()[0],
      movesPerSecond: 34,
      maxPieces: trainer.config.maxPieces,
    }),
    deadFor: 0,
  };
}

function syncField(dt) {
  if (!trainer) return;
  if (field.length !== ON_SCREEN) {
    field = Array.from({ length: ON_SCREEN }, (_, i) => newTile(i));
    $('r-pop').textContent = ON_SCREEN;
  }
  field.forEach((slot, i) => {
    if (!slot.spectator.done) return;
    slot.deadFor += dt;
    if (slot.deadFor >= DEAD_DWELL_MS) field[i] = newTile(i);
  });
  $('field-caption').textContent =
    `${ON_SCREEN} of this generation's ${trainer.config.populationSize}, all given the same pieces`;
}

function syncChampion() {
  let source = null;
  if (trainer?.best) {
    source = {
      weights: trainer.best.weights,
      id: `g${trainer.best.generation}`,
      label: `from generation ${trainer.best.generation + 1}`,
    };
  } else if (fromScratch && trainer) {
    // Nothing has been selected yet: show an untrained genome, which plays
    // exactly as badly as it should.
    source = { weights: trainer.ga.population[0], id: 'untrained', label: 'untrained, generation 1' };
  } else if (pretrained) {
    source = { weights: pretrained.weights, id: 'pre', label: 'trained earlier' };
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
  const cell = cellFor(FIELD_COLUMNS * 10, CELL.field, gap * (FIELD_COLUMNS - 1) + 8, $('field').parentElement);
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
  $('r-alive').textContent = alive;

  if (champion) {
    champion.advance(dt);
    const state = champion.state();
    paint('champ-board', [{
      x: 0,
      y: 0,
      cell: cellFor(10, CELL.champion),
      state,
      grey: champion.done,
      label: champion.done ? (state.maxedOut ? 'MAXED OUT' : 'GAME OVER') : null,
    }]);
    if (champion.done) championId = null;
  }
}

$('btn-pause').addEventListener('click', async () => {
  const t = active();
  if (!t) return;
  if (t.running) {
    await t.stop();
    $('btn-pause').textContent = 'Resume';
  } else {
    $('btn-pause').textContent = 'Pause';
    t.start();
  }
  paintRibbon(t);
});

$('btn-restart').addEventListener('click', () => {
  // Instant: the generation in flight is abandoned rather than awaited, which
  // at a high piece cap could otherwise take minutes.
  if (mode === '3d') {
    solid.trainer?.cancel();
    solid.trainer = null;
    solid.best = null;
    solid.champGame = null;
    solid.wells = [];
    initSolid();
  } else {
    trainer?.cancel();
    Trainer.clear();
    store.clear();
    field = [];
    championId = null;
    champion = null;
    fromScratch = true;
    trainer = buildTrainer({ resume: false, seed: (Math.random() * 2 ** 31) >>> 0 });
    trainer.start();
  }

  $('r-gen').textContent = '1';
  $('r-best').textContent = '—';
  $('progress-fill').style.width = '0%';
  $('progress-text').textContent = 'Scoring generation 1';
  $('progress-best').textContent = '';
  $('solved').hidden = true;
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

function applySpeed() {
  const speed = currentSpeed();
  $('fo-speed-label').textContent = speed.label;
  if (!fight) return;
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
  const options = [{ value: HUMAN, label: 'You' }];
  if (trainer?.best) options.push({ value: 'champion', label: `Champion · generation ${trainer.best.generation + 1}` });
  if (pretrained) options.push({ value: 'pretrained', label: 'The bot this page shipped with' });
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

$('fo-start').addEventListener('click', () => {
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

const SOLID_CONFIG = {
  populationSize: 24,
  gamesPerGenome: 1,
  maxPieces: 200,
  eliteCount: 3,
  game: '3d',
};
const SOLID_ON_SCREEN = 3;
const COLOR_BY_PIECE_ID = Object.fromEntries(PIECES_3D.map((p) => [p.id, p.color]));

const solid = {
  trainer: null,
  champPainter: undefined,
  wellPainters: [],
  champGame: null,
  wells: [],
  best: null,
  acc: 0,
  camera: { angle: 0.6, elevation: 0.62, spin: true },
};

const solidReady = () => solid.champPainter != null;

function initSolid() {
  if (solid.champPainter === undefined) {
    solid.champPainter = createWellPainter($('well-3d')) ?? null;
    if (!solid.champPainter) {
      $('s-unsupported').hidden = false;
      return;
    }
    solid.wellPainters = [...document.querySelectorAll('.well-small')].map((c) => createWellPainter(c));
    attachDrag($('well-3d'));
  }
  if (!solid.champPainter) return;

  if (!solid.trainer) {
    solid.trainer = new Trainer({
      config: SOLID_CONFIG,
      evaluator: workerPoolEvaluator(WORKER_URL),
      storage: null,
      onGeneration: onGeneration,
      onProgress: onProgress,
    });
  }
  if (!solid.trainer.running && !solid.trainer.solved) solid.trainer.start();
}

/** Drag to look around the well; the slow spin resumes once you let go. */
function attachDrag(canvas) {
  let dragging = false;
  let lastX = 0;
  let lastY = 0;
  let idle = null;

  canvas.addEventListener('pointerdown', (event) => {
    dragging = true;
    solid.camera.spin = false;
    lastX = event.clientX;
    lastY = event.clientY;
    canvas.setPointerCapture(event.pointerId);
    clearTimeout(idle);
  });
  canvas.addEventListener('pointermove', (event) => {
    if (!dragging) return;
    solid.camera.angle += (event.clientX - lastX) * 0.01;
    solid.camera.elevation = Math.min(1.5, Math.max(-0.25, solid.camera.elevation + (event.clientY - lastY) * 0.006));
    lastX = event.clientX;
    lastY = event.clientY;
  });
  const release = () => {
    if (!dragging) return;
    dragging = false;
    // Give the viewer a moment before taking the camera back.
    idle = setTimeout(() => { solid.camera.spin = true; }, 4000);
  };
  canvas.addEventListener('pointerup', release);
  canvas.addEventListener('pointercancel', release);
}

function newWell(index) {
  const population = solid.trainer.ga.population;
  return { game: new Tetris3D({ seed: solid.trainer.seeds()[0] }), weights: population[index % population.length], deadFor: 0, acc: 0 };
}

function drawWell(painter, game, size, dim = false) {
  const state = game.getState();
  if (state.active) state.active.pieceId = PIECE_BY_NAME[state.active.name].id;
  painter.draw(state, {
    angle: solid.camera.angle,
    elevation: solid.camera.elevation,
    colorOf: (id) => (dim ? '#4a4660' : (COLOR_BY_PIECE_ID[id] ?? '#8f8aa3')),
    cssWidth: size,
    cssHeight: Math.round(size * 1.12),
  });
}

function renderSolid(dt) {
  if (!solidReady()) return;
  if (solid.camera.spin) solid.camera.angle += dt * 0.00013;

  // The champion's own game, played by whatever is currently best.
  if (!solid.champGame || solid.champGame.over) {
    if (solid.champGame?.over) {
      solid.acc -= 1400; // hold the finished well briefly
      if (solid.acc > -1400) return;
    }
    solid.champGame = new Tetris3D({ seed: (Math.random() * 2 ** 31) >>> 0 });
    solid.acc = 0;
  }
  solid.acc += dt;
  if (solid.acc > 190 && solid.best) {
    solid.acc = 0;
    const placement = choosePlacement3D(solid.champGame, Float64Array.from(solid.best));
    if (placement) solid.champGame.applyPlacement(placement);
    else solid.champGame.over = true;
  }

  const champSize = cellFor(10, CELL.champion) * 10;
  drawWell(solid.champPainter, solid.champGame, champSize);

  // Three of the current population beside it.
  if (solid.wells.length !== SOLID_ON_SCREEN && solid.trainer) {
    solid.wells = Array.from({ length: SOLID_ON_SCREEN }, (_, i) => newWell(i));
  }
  const smallSize = Math.max(110, Math.min(190, (document.querySelector('.stage-right')?.clientWidth ?? 520) / 3 - 14));
  solid.wells.forEach((well, i) => {
    const painter = solid.wellPainters[i];
    if (!painter) return;
    if (well.game.over) {
      well.deadFor += dt;
      if (well.deadFor >= DEAD_DWELL_MS) solid.wells[i] = newWell(i);
    } else {
      well.acc += dt;
      if (well.acc > 150) {
        well.acc = 0;
        const placement = choosePlacement3D(well.game, Float64Array.from(well.weights));
        if (placement) well.game.applyPlacement(placement);
        else well.game.over = true;
      }
    }
    drawWell(painter, well.game, smallSize, well.game.over);
  });

  $('r-alive').textContent = solid.wells.filter((w) => !w.game.over).length;
  $('r-pop').textContent = SOLID_ON_SCREEN;
  $('field-caption').textContent =
    `${SOLID_ON_SCREEN} of this generation's ${SOLID_CONFIG.populationSize}, all given the same pieces`;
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

let lastFrame = performance.now();
function frame(now) {
  // A backgrounded tab returns a huge delta; clamp it.
  const dt = Math.min(now - lastFrame, 50);
  lastFrame = now;
  if (view === 'fight') renderFight(dt);
  else if (mode === '3d') renderSolid(dt);
  else renderWatch(dt);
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

$('x-pop').textContent = CONFIG.populationSize;
trainer = buildTrainer();
$('r-gen').textContent = trainer.generation + 1;
if (trainer.best) $('r-best').textContent = num(trainer.best.score);
paintRibbon(trainer);
window.addEventListener('resize', () => paintRibbon(active()));
trainer.start();
requestAnimationFrame(frame);
