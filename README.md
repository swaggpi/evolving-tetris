# Tetris — natural selection

A guideline Tetris engine plus a genetic algorithm that evolves a player, all in
dependency-free ES modules. The same files run in the browser and in Node, so
what trains is exactly what ships.

```
npm test             # 33 tests
npm run serve        # http://localhost:8080
npm run train        # CLI training, writes web/pretrained.json
```

The page needs a server, not `file://` — ES-module Web Workers require a real
origin.

## Layout

| Path | Role |
| --- | --- |
| `src/pieces.js` | Piece matrices, rotation states, SRS kick tables |
| `src/engine.js` | Board, gravity, lock delay, scoring, placement search |
| `src/board.js` | Flat board storage, line clearing |
| `src/features.js` | The 10 board features the genome weights |
| `src/agent.js` | Ranks candidate placements by weighted dot product |
| `src/evaluate.js` | Plays headless games, returns fitness |
| `src/ga.js` | Selection, crossover, mutation, elitism |
| `src/trainer.js` | Generation loop; evaluator is injected |
| `src/worker.js` | Browser Web Worker |
| `src/spectator.js` | Agent play, animated for watching |
| `src/human.js` | Keyboard play (DAS, soft drop, hold) |
| `src/renderer.js`, `src/chart.js` | Canvas drawing |
| `bin/train.js`, `bin/node-worker.js` | CLI training on `worker_threads` |
| `web/` | The page |

## The engine

Standard guideline rules: 10x20 board, 7-bag randomiser, SRS rotation with wall
kicks, hold, 5-piece preview, lock delay with a reset cap, guideline scoring
with combo, back-to-back and T-spin detection (3-corner rule).

Every state is reachable from the outside:

```js
import { Tetris } from './src/engine.js';

const game = new Tetris({ seed: 42 });
game.getState();                     // board, active piece, ghost, queue, hold, score…
game.legalPlacements({ withHold: true });
game.clone();                        // independent copy, same future pieces
game.serialize();                    // resume bit-exactly later
```

Two properties the AI depends on:

- **Seeded and deterministic.** Same seed, same policy, same game — which is
  what makes one genome comparable to another.
- **`legalPlacements()` is a breadth-first search** over `(rotation, x, y)`, so
  tucks, slides and spin placements are included, not just "rotate at the top
  and drop". Each result carries the move `path` that reaches it.

`applyPlacement()` replays that path rather than teleporting the piece, so
headless training and on-screen play cannot score the same placement
differently.

## The bot

A genome is 10 weights. Each candidate placement is simulated, the resulting
board is reduced to 10 features, and the placement with the highest dot product
wins.

Features: landing height, eroded piece cells, row transitions, column
transitions, holes, cumulative wells, aggregate height, bumpiness, max height,
lines cleared. The first six are Dellacherie's; `BASELINE_WEIGHTS` in
`src/agent.js` is his hand-tuned vector, kept as a benchmark the GA has to beat.

Only direction matters (placements are ranked, not thresholded), so genomes are
normalised to unit length and mutation steps stay comparable.

## Training in the browser

Training never renders. Games are played by `applyPlacement()` with no gravity
or timers, at roughly 6,300 placements/second per core, spread across
`navigator.hardwareConcurrency - 1` Web Workers. The UI thread only draws.

That number took three changes worth keeping in mind before touching the hot
path: the board is a flat `Uint8Array` (a copy is one memcpy, feature
extraction one linear pass), the placement search reuses scratch buffers and
marks visited states with a per-search stamp so it never clears them, and the
SRS kick table is precomputed rather than keyed by a built string.

The wall of small boards is a separate spectator layer: real genomes from the
current population, playing the same seeds the workers are scoring them on,
animated at a watchable speed. It shows the generation honestly without slowing
it down.

Progress checkpoints to `localStorage` each generation, so a visitor resumes
instead of restarting. Each time the champion improves it is archived, which is
what the face-off tab loads as an opponent.

### The piece cap grows itself

Fitness is lines cleared, averaged over `gamesPerGenome` seeds, with score as a
tiebreak. Games stop at `maxPieces`, which also caps fitness at
`maxPieces * 0.4` lines.

That cap is the subtle trap in this problem. A competent genome stops dying
almost immediately, and once the champion reaches the ceiling every strong
genome scores the same number — selection pressure collapses and the run looks
converged when it has only run out of measuring tape.

So the cap is not fixed. It starts low (300 pieces) and doubles whenever the
champion reaches `capTrigger` of its ceiling, up to `maxPiecesLimit`. Weak early
generations stay cheap to evaluate; strong later ones get the room they need to
be told apart. The generation log marks a growth step with `*`, and the UI says
when it happens.

Judge a champion on the hold-out, never on training fitness: `bin/train.js`
re-runs it on five unseen seeds and prints it beside the baseline.

## Results

`web/pretrained.json`, 11 generations of 100 genomes, about 15 minutes on 15
cores. Scored on five seeds it never trained on, 20,000 pieces each:

| | lines | survived all 20,000 pieces |
| --- | --- | --- |
| evolved champion | **5952** | 40% |
| reference weights | 289 | 0% |

The run shows the cap doing its job. Generations 0-5 are the champion
outgrowing the cap as fast as it can double (113 → 237 → 478 → 957 → 1913 →
3832 lines, cap 300 → 19,200). From generation 6 the cap stops being the
binding constraint and the numbers reflect real differences between genomes
(5952 → 6824 → 7044 → 9351 → 9998).

Two caveats worth keeping in view:

- The reference weights underperform the reputation of Dellacherie's published
  controller, so some of the feature definitions here must still differ from
  his. Treat that row as a floor to clear, not as a strong opponent.
- Training fitness (9998 lines) is well above hold-out performance (5952).
  That gap is the piece cap plus selection on three fixed seeds per
  generation; the hold-out number is the honest one.
- This champion was selected before the rule fixes in the engine audit, and
  scored 6386 under the old rules. It lost ~7% when a piece resting above the
  field became a top out instead of silently dropping its overhanging blocks.
  Retraining against the corrected rules would likely recover some of it.

## Face-off

Two players, one seed, identical pieces — the only variable is judgement. Either
side can be the live champion, an archived checkpoint, the hand-tuned baseline,
the shipped `pretrained.json`, or you on the keyboard. Checkpoints export and
import as JSON.

## Putting it on a site

Copy `src/` and `web/`, serve them over HTTP, and point a `<script
type="module">` at `web/app.js`. No build step, no dependencies. `web/app.js` is
the only file that touches the DOM; everything in `src/` except `renderer.js`
and `chart.js` is headless.
