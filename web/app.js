// UI wiring. Game logic lives in the src/ modules.

import { drawBoard, drawPiece } from '../src/renderer.js';
import { drawBars, drawLineChart, formatShort } from '../src/chart.js';
import { Trainer, workerPoolEvaluator } from '../src/trainer.js';
import { CheckpointStore } from '../src/checkpoints.js';
import { Spectator } from '../src/spectator.js';
import { HumanGame } from '../src/human.js';
import { BASELINE_WEIGHTS } from '../src/agent.js';
import { GENOME_VERSION } from '../src/features.js';

const $ = (id) => document.getElementById(id);
const WORKER_URL = new URL('../src/worker.js', import.meta.url);
const WALL_SIZE = 12;

const store = new CheckpointStore();
let pretrained = null;
let activeTab = 'train';

// ----------------------------------------------------------------------- tabs

const TABS = ['train', 'faceoff', 'play'];
for (const name of TABS) {
  $(`tab-${name}`).addEventListener('click', () => {
    activeTab = name;
    for (const other of TABS) {
      $(`tab-${other}`).setAttribute('aria-selected', String(other === name));
      $(`panel-${other}`).hidden = other !== name;
    }
    if (name === 'faceoff') refreshFighterOptions();
  });
}

// -------------------------------------------------------------------- evolve

let trainer = null;
let wall = [];
let wallGeneration = -1;
let champion = null;
let championId = null;
let genTimes = [];

function readConfig() {
  return {
    populationSize: Number($('cfg-population').value),
    gamesPerGenome: Number($('cfg-games').value),
    maxPieces: Number($('cfg-pieces').value),
    lookahead: Number($('cfg-lookahead').value),
  };
}

function buildTrainer({ resume = true } = {}) {
  const evaluator = workerPoolEvaluator(WORKER_URL);
  const options = { config: readConfig(), evaluator, onGeneration };
  const resumed = resume ? Trainer.load(options) : null;
  const next = resumed ?? new Trainer(options);

  if (!resumed && $('cfg-seedpop').value === 'pretrained' && pretrained) {
    // Seed one genome from the pretrained champion; the rest stay random.
    next.ga.population[0] = Float64Array.from(pretrained.weights);
  }

  $('st-workers').textContent = evaluator.size;
  $('train-note').textContent = resumed
    ? `resumed at generation ${resumed.generation} · ${evaluator.size} workers`
    : `${evaluator.size} workers · checkpointed to this browser`;
  return next;
}

function onGeneration(stats, t) {
  $('st-gen').textContent = t.generation;
  $('st-genbest').textContent = formatShort(stats.bestLines);
  $('st-mean').textContent = formatShort(stats.meanFitness);
  $('st-median').textContent = formatShort(stats.medianLines);
  $('st-sigma').textContent = stats.sigma.toFixed(3);
  $('st-cap').textContent = formatShort(stats.maxPieces);
  $('st-best').textContent = t.best ? formatShort(t.best.lines) : '—';

  genTimes.push(performance.now());
  if (genTimes.length > 12) genTimes.shift();
  if (genTimes.length > 1) {
    const perGen = (genTimes.at(-1) - genTimes[0]) / (genTimes.length - 1);
    $('st-rate').textContent = (60000 / perGen).toFixed(1);
  }

  if (t.best) {
    const saved = store.record({ ...t.best, label: `gen ${t.best.generation}` });
    if (saved) refreshFighterOptions();
  }

  // At the cap a strong genome is indistinguishable from a better one, so the
  // GA raises the cap itself; just say so.
  if (stats.saturated) {
    $('train-note').textContent = `champion hit the ceiling — piece cap raised to ${t.config.maxPieces}`;
  }

  drawHistory(t);
}

function drawHistory(t) {
  const h = t.ga.history;
  drawLineChart($('chart').getContext('2d'), [
    { label: 'best', color: '#e8c07d', values: h.map((s) => s.bestLines) },
    { label: 'mean', color: '#8fdcb4', values: h.map((s) => s.meanFitness) },
    { label: 'median', color: '#b9a6f7', values: h.map((s) => s.medianLines) },
  ]);
  drawBars($('bars').getContext('2d'), t.ga.lastFitness);
}

/** Rebuild the wall whenever the generation under evaluation changes. */
function syncWall() {
  if (!trainer || wallGeneration === trainer.generation) return;
  wallGeneration = trainer.generation;
  const seeds = trainer.seeds();
  const population = trainer.ga.population;
  const container = $('wall');

  if (wall.length !== WALL_SIZE) {
    container.replaceChildren();
    wall = Array.from({ length: WALL_SIZE }, (_, i) => {
      const figure = document.createElement('figure');
      figure.className = 'tile';
      figure.style.margin = '0';
      const canvas = document.createElement('canvas');
      canvas.width = 80;
      canvas.height = 160;
      canvas.className = 'board';
      const caption = document.createElement('figcaption');
      caption.innerHTML = `<span>#${i + 1}</span><span class="lines">0</span>`;
      figure.append(canvas, caption);
      container.append(figure);
      return { figure, canvas, caption: caption.querySelector('.lines'), spectator: null };
    });
  }

  wall.forEach((tile, i) => {
    const weights = population[i % population.length];
    tile.spectator = new Spectator(weights, {
      seed: seeds[0],
      movesPerSecond: 26,
      lookahead: trainer.config.lookahead,
      maxPieces: trainer.config.maxPieces,
    });
    tile.figure.classList.remove('dead', 'leader');
  });
}

/**
 * The champion board shows the best genome available: this run's champion once
 * there is one, otherwise the shipped pretrained weights, so the page plays
 * good Tetris before the visitor has trained anything.
 */
function syncChampion() {
  const source = trainer?.best
    ? { weights: trainer.best.weights, id: `gen-${trainer.best.generation}`, label: `gen ${trainer.best.generation}` }
    : (pretrained && { weights: pretrained.weights, id: 'pretrained', label: `pretrained · gen ${pretrained.generation}` });
  if (!source) return;
  if (championId === source.id && champion && !champion.done) return;

  championId = source.id;
  $('champ-label').textContent = source.label;
  // Same lookahead the genome was selected under: a showcase that searched
  // deeper than training would flatter the champion.
  champion = new Spectator(source.weights, {
    seed: (Math.random() * 2 ** 31) >>> 0,
    movesPerSecond: 34,
    lookahead: trainer?.config.lookahead ?? 0,
  });
}

function renderTrainTab(dt) {
  syncWall();
  syncChampion();

  let leader = -1;
  let leaderLines = -1;
  wall.forEach((tile, i) => {
    const s = tile.spectator;
    if (!s) return;
    s.advance(dt);
    drawBoard(tile.canvas.getContext('2d'), s.state(), { cell: 8, grid: false, ghost: false });
    tile.caption.textContent = s.game.lines;
    tile.figure.classList.toggle('dead', s.done);
    if (!s.done && s.game.lines > leaderLines) { leaderLines = s.game.lines; leader = i; }
  });
  wall.forEach((tile, i) => tile.figure.classList.toggle('leader', i === leader));

  if (champion) {
    champion.advance(dt);
    drawBoard($('champ-board').getContext('2d'), champion.state(), { cell: 18 });
    $('champ-lines').textContent = champion.game.lines;
    $('champ-score').textContent = formatShort(champion.game.score);
    $('champ-pieces').textContent = champion.pieces;
    if (champion.done) championId = null; // force a fresh game next frame
  }
}

$('btn-train').addEventListener('click', async () => {
  if (!trainer) trainer = buildTrainer();
  const button = $('btn-train');
  if (trainer.running) {
    await trainer.stop();
    button.textContent = 'resume evolving';
    button.classList.add('primary');
  } else {
    button.textContent = 'pause';
    button.classList.remove('primary');
    trainer.start();
  }
});

$('btn-reset').addEventListener('click', async () => {
  if (trainer) {
    await trainer.stop();
    trainer.evaluator.dispose();
  }
  Trainer.clear();
  genTimes = [];
  wall = [];
  wallGeneration = -1;
  championId = null;
  champion = null;
  trainer = buildTrainer({ resume: false });
  drawHistory(trainer);
  $('btn-train').textContent = 'start evolving';
  $('btn-train').classList.add('primary');
  for (const id of ['st-gen', 'st-best', 'st-genbest', 'st-mean', 'st-median', 'st-sigma', 'st-rate', 'st-cap']) {
    $(id).textContent = id === 'st-gen' ? '0' : '—';
  }
});

$('btn-export').addEventListener('click', () => {
  const best = trainer?.best ?? store.best();
  if (!best) { $('train-note').textContent = 'nothing to export yet — run a generation first'; return; }
  download('tetris-champion.json', JSON.stringify({
    version: 1, weights: best.weights, generation: best.generation,
    lines: best.lines, checkpoints: store.list(),
  }, null, 2));
});

function download(filename, text) {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

// ------------------------------------------------------------------ face-off

const HUMAN = 'human';
let fight = null;

function fighterOptions() {
  const options = [{ value: HUMAN, label: 'you (keyboard)' }];
  if (pretrained) options.push({ value: 'pretrained', label: `pretrained (gen ${pretrained.generation})` });
  options.push({ value: 'baseline', label: 'hand-tuned baseline' });
  if (trainer?.best) options.push({ value: 'champion', label: `live champion (gen ${trainer.best.generation})` });
  for (const entry of store.list()) options.push({ value: entry.id, label: `${entry.label} — ${Math.round(entry.lines)} lines` });
  return options;
}

function refreshFighterOptions() {
  for (const side of ['left', 'right']) {
    const select = $(`fo-${side}`);
    const previous = select.value;
    select.replaceChildren(...fighterOptions().map(({ value, label }) => {
      const option = document.createElement('option');
      option.value = value;
      option.textContent = label;
      return option;
    }));
    if ([...select.options].some((o) => o.value === previous)) select.value = previous;
    else select.value = side === 'left' ? (pretrained ? 'pretrained' : 'baseline') : 'baseline';
  }
}

function weightsFor(value) {
  if (value === 'baseline') return BASELINE_WEIGHTS;
  if (value === 'pretrained') return pretrained?.weights ?? BASELINE_WEIGHTS;
  if (value === 'champion') return trainer?.best?.weights ?? BASELINE_WEIGHTS;
  return store.get(value)?.weights ?? BASELINE_WEIGHTS;
}

$('fo-random').addEventListener('click', () => { $('fo-seed').value = (Math.random() * 1e6) | 0; });

$('fo-start').addEventListener('click', () => {
  const seed = Number($('fo-seed').value) || 1;
  const speed = Number($('fo-speed').value);
  // Judge genomes under the policy they were selected with.
  const lookahead = trainer?.config.lookahead ?? 0;
  const build = (side) => {
    const choice = $(`fo-${side}`).value;
    const label = $(`fo-${side}`).selectedOptions[0].textContent;
    $(`fo-name-${side}`).textContent = label;
    $(`fo-panel-${side}`).classList.remove('winner');
    if (choice === HUMAN) return { kind: HUMAN, runner: new HumanGame({ seed }) };
    return { kind: 'ai', runner: new Spectator(weightsFor(choice), { seed, movesPerSecond: speed, lookahead }) };
  };
  fight = { left: build('left'), right: build('right'), over: false };
  $('fo-verdict').textContent = '';
});

$('fo-import').addEventListener('click', () => $('fo-file').click());
$('fo-file').addEventListener('change', async (event) => {
  const file = event.target.files?.[0];
  if (!file) return;
  try {
    const parsed = JSON.parse(await file.text());
    const count = store.importJSON(parsed.checkpoints ? { version: 1, entries: parsed.checkpoints } : parsed);
    refreshFighterOptions();
    $('fo-verdict').textContent = `imported ${count} checkpoint${count === 1 ? '' : 's'}`;
  } catch (error) {
    $('fo-verdict').textContent = `import failed: ${error.message}`;
  }
  event.target.value = '';
});

function sideDone(side) {
  return side.kind === HUMAN ? side.runner.game.over : side.runner.done;
}
function sideGame(side) {
  return side.runner.game;
}

function renderFaceoff(dt) {
  if (!fight) return;
  for (const side of ['left', 'right']) {
    const fighter = fight[side];
    if (!sideDone(fighter)) {
      if (fighter.kind === HUMAN) fighter.runner.tick(dt);
      else fighter.runner.advance(dt);
    }
    const game = sideGame(fighter);
    drawBoard($(`fo-board-${side}`).getContext('2d'), game.getState(), { cell: 24 });
    $(`fo-lines-${side}`).textContent = game.lines;
    $(`fo-score-${side}`).textContent = formatShort(game.score);
  }

  if (!fight.over && sideDone(fight.left) && sideDone(fight.right)) {
    fight.over = true;
    const l = sideGame(fight.left);
    const r = sideGame(fight.right);
    const leftWins = l.lines > r.lines || (l.lines === r.lines && l.score > r.score);
    const tie = l.lines === r.lines && l.score === r.score;
    $('fo-verdict').textContent = tie
      ? `dead heat — ${l.lines} lines each`
      : `${$(`fo-name-${leftWins ? 'left' : 'right'}`).textContent} wins ${Math.max(l.lines, r.lines)} – ${Math.min(l.lines, r.lines)}`;
    if (!tie) $(`fo-panel-${leftWins ? 'left' : 'right'}`).classList.add('winner');
  }
}

// ---------------------------------------------------------------------- play

const human = new HumanGame({
  onGameOver: (game) => { $('play-status').textContent = `game over — ${game.lines} lines, ${game.score} points`; },
});

$('play-restart').addEventListener('click', () => {
  human.restart();
  $('play-status').textContent = '';
});

window.addEventListener('keydown', (event) => {
  if (event.target instanceof HTMLInputElement || event.target instanceof HTMLSelectElement) return;

  // The human side of a face-off takes priority while that tab is open.
  if (activeTab === 'faceoff' && fight) {
    for (const side of ['left', 'right']) {
      if (fight[side].kind === HUMAN && fight[side].runner.keyDown(event)) { event.preventDefault(); return; }
    }
    return;
  }
  if (activeTab !== 'play') return;
  if (event.code === 'KeyP') {
    human.paused = !human.paused;
    $('play-status').textContent = human.paused ? 'paused' : 'go';
    return;
  }
  if (human.keyDown(event)) event.preventDefault();
});

window.addEventListener('keyup', (event) => {
  if (activeTab === 'faceoff' && fight) {
    for (const side of ['left', 'right']) if (fight[side].kind === HUMAN) fight[side].runner.keyUp(event);
    return;
  }
  human.keyUp(event);
});

function renderPlay(dt) {
  human.tick(dt);
  const state = human.state();
  drawBoard($('play-board').getContext('2d'), state, { cell: 30 });
  $('play-score').textContent = formatShort(state.score);
  $('play-lines').textContent = state.lines;
  $('play-level').textContent = state.level;

  const hold = $('play-hold').getContext('2d');
  hold.clearRect(0, 0, 110, 64);
  drawPiece(hold, state.hold, { x: 0, y: 0, w: 110, h: 64 }, 14);

  const next = $('play-next').getContext('2d');
  next.clearRect(0, 0, 110, 250);
  state.queue.forEach((name, i) => drawPiece(next, name, { x: 0, y: i * 50, w: 110, h: 46 }, 13));
}

// ----------------------------------------------------------------- main loop

let lastFrame = performance.now();
function frame(now) {
  // A backgrounded tab returns a huge delta; clamp it.
  const dt = Math.min(now - lastFrame, 50);
  lastFrame = now;
  if (activeTab === 'train') renderTrainTab(dt);
  else if (activeTab === 'faceoff') renderFaceoff(dt);
  else renderPlay(dt);
  requestAnimationFrame(frame);
}

// --------------------------------------------------------------------- startup

try {
  const response = await fetch(new URL('./pretrained.json', import.meta.url));
  if (response.ok) {
    const loaded = await response.json();
    // Feature definitions are versioned: weights from an older set would be
    // read against the wrong features and play badly for no visible reason.
    pretrained = loaded.version === GENOME_VERSION ? loaded : null;
  }
} catch {
  // No pretrained file: start from random weights.
}

trainer = buildTrainer();
drawHistory(trainer);
$('st-gen').textContent = trainer.generation;
if (trainer.best) $('st-best').textContent = formatShort(trainer.best.lines);
if (trainer.generation > 0) {
  $('btn-train').textContent = 'resume evolving';
}
refreshFighterOptions();
requestAnimationFrame(frame);
