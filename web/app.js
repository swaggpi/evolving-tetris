// UI wiring. Game logic lives in the src/ modules; this file only moves data
// between the trainer, the canvases and three views.
//
// The page is meant to be watched, not operated: it starts evolving on load
// and exposes two buttons. Everything that used to be a form field is a
// constant here, chosen so a generation lands in a second or two at the start.

import { drawBoard, drawPiece } from './src/renderer.js';
import { drawRibbon } from './src/ribbon.js';
import { Trainer, workerPoolEvaluator } from './src/trainer.js';
import { CheckpointStore } from './src/checkpoints.js';
import { Spectator } from './src/spectator.js';
import { HumanGame } from './src/human.js';
import { GENOME_VERSION } from './src/features.js';

const $ = (id) => document.getElementById(id);
const WORKER_URL = new URL('./src/worker.js', import.meta.url);

const CONFIG = {
  populationSize: 48,
  gamesPerGenome: 2,
  maxPieces: 300,
  eliteCount: 4,
};
const ON_SCREEN = 12;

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

function buildTrainer({ resume = true } = {}) {
  const evaluator = workerPoolEvaluator(WORKER_URL);
  const options = { config: CONFIG, evaluator, onGeneration };
  return (resume && Trainer.load(options)) || new Trainer(options);
}

function onGeneration(stats, t) {
  $('r-gen').textContent = t.generation + 1;
  $('r-best').textContent = t.best ? Math.round(t.best.lines).toLocaleString() : '—';
  if (t.best) store.record({ ...t.best, label: `generation ${t.best.generation + 1}` });
  paintRibbon(t);
}

function paintRibbon(t) {
  drawRibbon($('ribbon'), t.ga.history.map((s) => s.bestLines), t.running);
}

/** Rebuild the on-screen sample whenever a new generation starts being scored. */
function syncField() {
  if (!trainer || fieldGeneration === trainer.generation) return;
  fieldGeneration = trainer.generation;
  const seed = trainer.seeds()[0];
  const population = trainer.ga.population;

  if (field.length !== ON_SCREEN) {
    $('field').replaceChildren();
    field = Array.from({ length: ON_SCREEN }, () => {
      const wrap = document.createElement('div');
      wrap.className = 'cell';
      const canvas = document.createElement('canvas');
      canvas.width = 50;
      canvas.height = 100;
      wrap.append(canvas);
      $('field').append(wrap);
      return { wrap, canvas };
    });
  }

  field.forEach((cell, i) => {
    cell.spectator = new Spectator(population[i % population.length], {
      seed,
      movesPerSecond: 34,
      maxPieces: trainer.config.maxPieces,
    });
    cell.wrap.classList.remove('dead', 'leader');
  });
  $('r-pop').textContent = ON_SCREEN;
  $('field-caption').textContent =
    `${ON_SCREEN} of this generation's ${trainer.config.populationSize}, all given the same pieces`;
}

function syncChampion() {
  const source = trainer?.best
    ? { weights: trainer.best.weights, id: `g${trainer.best.generation}`, label: `from generation ${trainer.best.generation + 1}` }
    : (pretrained && { weights: pretrained.weights, id: 'pre', label: 'trained earlier' });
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

  let alive = 0;
  let leader = -1;
  let leaderLines = -1;
  for (let i = 0; i < field.length; i++) {
    const { spectator: s, canvas, wrap } = field[i];
    if (!s) continue;
    s.advance(dt);
    drawBoard(canvas.getContext('2d'), s.state(), { cell: 5, grid: false, ghost: false });
    if (s.done) { wrap.classList.add('dead'); continue; }
    alive += 1;
    if (s.game.lines > leaderLines) { leaderLines = s.game.lines; leader = i; }
  }
  field.forEach((cell, i) => cell.wrap.classList.toggle('leader', i === leader));
  $('r-alive').textContent = alive;

  if (champion) {
    champion.advance(dt);
    drawBoard($('champ-board').getContext('2d'), champion.state(), { cell: 26 });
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
  trainer = buildTrainer({ resume: false });
  $('r-gen').textContent = '1';
  $('r-best').textContent = '—';
  $('btn-pause').textContent = 'Pause';
  paintRibbon(trainer);
  trainer.start();
});

// -------------------------------------------------------------- the match

let fight = null;

function fillOpponents() {
  const options = [];
  if (trainer?.best) options.push({ value: 'champion', label: `the champion (generation ${trainer.best.generation + 1})` });
  if (pretrained) options.push({ value: 'pretrained', label: 'the bot this page shipped with' });
  for (const entry of store.list()) options.push({ value: entry.id, label: entry.label });
  const select = $('fo-opponent');
  const previous = select.value;
  select.replaceChildren(...options.map(({ value, label }) => {
    const option = document.createElement('option');
    option.value = value;
    option.textContent = label;
    return option;
  }));
  if ([...select.options].some((o) => o.value === previous)) select.value = previous;
}

function weightsFor(value) {
  if (value === 'champion') return trainer?.best?.weights;
  if (value === 'pretrained') return pretrained?.weights;
  return store.get(value)?.weights;
}

$('fo-start').addEventListener('click', () => {
  const choice = $('fo-opponent');
  const weights = weightsFor(choice.value);
  if (!weights) { $('fo-verdict').textContent = 'No trained bot yet — let a few generations run first.'; return; }
  const seed = (Math.random() * 1e6) | 0;
  $('fo-name-right').textContent = choice.selectedOptions[0].textContent;
  for (const id of ['fighter-you', 'fighter-bot']) $(id).classList.remove('winner');
  $('fo-verdict').textContent = '';
  fight = {
    you: new HumanGame({ seed }),
    bot: new Spectator(weights, { seed, movesPerSecond: 42 }),
    over: false,
  };
});

function renderFight(dt) {
  if (!fight) return;
  if (!fight.you.game.over) fight.you.tick(dt);
  if (!fight.bot.done) fight.bot.advance(dt);

  drawBoard($('fo-board-left').getContext('2d'), fight.you.state(), { cell: 24 });
  drawBoard($('fo-board-right').getContext('2d'), fight.bot.state(), { cell: 24 });
  $('fo-lines-left').textContent = fight.you.game.lines;
  $('fo-lines-right').textContent = fight.bot.game.lines;

  if (!fight.over && fight.you.game.over && fight.bot.done) {
    fight.over = true;
    const you = fight.you.game.lines;
    const bot = fight.bot.game.lines;
    if (you === bot) $('fo-verdict').textContent = `Dead heat, ${you} lines each.`;
    else {
      const youWon = you > bot;
      $(youWon ? 'fighter-you' : 'fighter-bot').classList.add('winner');
      $('fo-verdict').textContent = youWon
        ? `You win, ${you} to ${bot}.`
        : `The bot wins, ${bot} to ${you}.`;
    }
  }
}

// ----------------------------------------------------------------- you play

const human = new HumanGame();
$('play-again').addEventListener('click', () => human.restart());

window.addEventListener('keydown', (event) => {
  if (event.target instanceof HTMLSelectElement) return;
  const target = view === 'fight' ? fight?.you : (view === 'play' ? human : null);
  if (target?.keyDown(event)) event.preventDefault();
});
window.addEventListener('keyup', (event) => {
  const target = view === 'fight' ? fight?.you : (view === 'play' ? human : null);
  target?.keyUp(event);
});

function renderPlay(dt) {
  human.tick(dt);
  const state = human.state();
  drawBoard($('play-board').getContext('2d'), state, { cell: 30 });
  $('play-lines').textContent = state.lines;
  $('play-score').textContent = state.score.toLocaleString();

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
if (trainer.best) $('r-best').textContent = Math.round(trainer.best.lines).toLocaleString();
paintRibbon(trainer);
window.addEventListener('resize', () => paintRibbon(trainer));
trainer.start();
requestAnimationFrame(frame);
