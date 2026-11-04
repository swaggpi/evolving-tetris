// UI wiring. Game logic lives in the src/ modules; this file only moves data
// between the trainer, the canvases and three views.
//
// The page is meant to be watched, not operated: it starts evolving on load
// and exposes two buttons. Everything that used to be a form field is a
// constant here, chosen so a generation lands in a second or two at the start.

import { createPainter } from '../src/boardpainter.js';
import { drawPiece } from '../src/renderer.js';
import { drawRibbon } from '../src/ribbon.js';
import { Trainer, workerPoolEvaluator } from '../src/trainer.js';
import { CheckpointStore } from '../src/checkpoints.js';
import { Spectator } from '../src/spectator.js';
import { HumanGame } from '../src/human.js';
import { GENOME_VERSION } from '../src/features.js';
import { MAX_SCORE } from '../src/engine.js';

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
const CELL = { champion: 24, field: 7, arena: 22, play: 28 };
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

/** Draw boards onto a canvas, sizing the canvas to fit them exactly. */
function paint(id, boards, pad = 0) {
  const painter = painterFor(id);
  let width = 0;
  let height = 0;
  for (const b of boards) {
    width = Math.max(width, b.x + b.state.width * b.cell);
    height = Math.max(height, b.y + b.state.height * b.cell);
  }
  painter.draw(boards, width + pad, height + pad);
}

const store = new CheckpointStore();
let pretrained = null;
let view = 'watch';

// ------------------------------------------------------------------- views

function show(next) {
  view = next;
  for (const name of ['watch', 'play', 'fight']) $(`view-${name}`).hidden = name !== next;
  if (next === 'fight') fillOpponents();
}
for (const button of document.querySelectorAll('[data-view]')) {
  button.addEventListener('click', () => show(button.dataset.view));
}

// --------------------------------------------------------------- evolution

let trainer = null;
let field = [];
let fieldGeneration = -1;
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
  $('r-gen').textContent = t.generation + 1;
  $('r-best').textContent = t.best ? num(t.best.score) : '—';
  if (t.best) store.record({ ...t.best, label: `generation ${t.best.generation + 1}` });
  paintRibbon(t);
}

/** How far through scoring the current generation the workers are. */
function onProgress(progress, t) {
  const share = progress.total ? progress.done / progress.total : 0;
  $('progress-fill').style.width = `${(share * 100).toFixed(1)}%`;
  $('progress-text').textContent =
    `Scoring generation ${t.generation + 1} — ${progress.done} of ${progress.total} players`;
  $('progress-best').textContent = progress.bestScore ? `best this round ${num(progress.bestScore)}` : '';
}

function paintRibbon(t) {
  drawRibbon($('ribbon'), t.ga.history.map((s) => s.bestScore ?? s.bestLines), t.running);
}

/** Rebuild the on-screen sample whenever a new generation starts being scored. */
function syncField() {
  if (!trainer || fieldGeneration === trainer.generation) return;
  fieldGeneration = trainer.generation;
  const seed = trainer.seeds()[0];
  const population = trainer.ga.population;

  field = Array.from({ length: ON_SCREEN }, (_, i) => ({
    spectator: new Spectator(population[i % population.length], {
      seed,
      movesPerSecond: 34,
      maxPieces: trainer.config.maxPieces,
    }),
  }));
  $('r-pop').textContent = ON_SCREEN;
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
  syncField();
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
      alpha: slot.spectator.done ? 0.22 : 1,
      frame: i === leader ? LEADER : EDGE,
    });
  });
  paint('field', boards, 4);
  $('r-alive').textContent = alive;

  if (champion) {
    champion.advance(dt);
    const state = champion.state();
    paint('champ-board', [{ x: 0, y: 0, cell: cellFor(10, CELL.champion), state }]);
    $('champ-score').textContent = num(state.score);
    $('champ-maxed').hidden = !state.maxedOut;
    if (champion.done) championId = null;
  }
}

$('btn-pause').addEventListener('click', async () => {
  if (!trainer) return;
  if (trainer.running) {
    await trainer.stop();
    $('btn-pause').textContent = 'Resume';
  } else {
    $('btn-pause').textContent = 'Pause';
    trainer.start();
  }
  paintRibbon(trainer);
});

$('btn-restart').addEventListener('click', async () => {
  const button = $('btn-restart');
  button.disabled = true;
  // Stopping waits for the generation already in flight, which takes a moment.
  button.textContent = 'Starting over…';
  if (trainer) {
    await trainer.stop();
    trainer.evaluator.dispose();
  }
  Trainer.clear();
  store.clear();
  field = [];
  fieldGeneration = -1;
  championId = null;
  champion = null;
  fromScratch = true;
  trainer = buildTrainer({ resume: false, seed: (Math.random() * 2 ** 31) >>> 0 });
  $('r-gen').textContent = '1';
  $('r-best').textContent = '—';
  $('progress-fill').style.width = '0%';
  $('progress-text').textContent = 'Scoring generation 1';
  $('progress-best').textContent = '';
  $('btn-pause').textContent = 'Pause';
  button.textContent = 'Start over';
  button.disabled = false;
  paintRibbon(trainer);
  trainer.start();
});

// -------------------------------------------------------------- the match

let fight = null;

const HUMAN = 'you';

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
  return { kind: 'bot', runner: new Spectator(weights, { seed, movesPerSecond: 42 }) };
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
  paint('arena-board', [
    { x: 3, y: 3, cell, state: leftState, frame: fight.over && leftState.lines >= rightState.lines ? LEADER : EDGE },
    { x: 3 + leftState.width * cell + 52, y: 3, cell, state: rightState, frame: fight.over && rightState.lines >= leftState.lines ? LEADER : EDGE },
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

// ----------------------------------------------------------------- you play

const human = new HumanGame();
$('play-again').addEventListener('click', () => human.restart());

const humanSides = () => {
  if (view === 'play') return [human];
  if (view !== 'fight' || !fight) return [];
  return ['left', 'right'].filter((s) => fight[s].kind === HUMAN).map((s) => fight[s].runner);
};

window.addEventListener('keydown', (event) => {
  if (event.target instanceof HTMLSelectElement) return;
  for (const target of humanSides()) if (target.keyDown(event)) event.preventDefault();
});
window.addEventListener('keyup', (event) => {
  for (const target of humanSides()) target.keyUp(event);
});

function renderPlay(dt) {
  human.tick(dt);
  const state = human.state();
  paint('play-board', [{ x: 0, y: 0, cell: cellFor(10, CELL.play), state }]);
  $('play-lines').textContent = state.lines;
  $('play-score').textContent = num(state.score);

  const hold = $('play-hold').getContext('2d');
  hold.clearRect(0, 0, 104, 60);
  drawPiece(hold, state.hold, { x: 0, y: 0, w: 104, h: 60 }, 13);

  const next = $('play-next').getContext('2d');
  next.clearRect(0, 0, 104, 200);
  state.queue.slice(0, 4).forEach((name, i) => drawPiece(next, name, { x: 0, y: i * 50, w: 104, h: 46 }, 12));
}

// --------------------------------------------------------------- main loop

let lastFrame = performance.now();
function frame(now) {
  // A backgrounded tab returns a huge delta; clamp it.
  const dt = Math.min(now - lastFrame, 50);
  lastFrame = now;
  if (view === 'watch') renderWatch(dt);
  else if (view === 'fight') renderFight(dt);
  else renderPlay(dt);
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
window.addEventListener('resize', () => paintRibbon(trainer));
trainer.start();
requestAnimationFrame(frame);
