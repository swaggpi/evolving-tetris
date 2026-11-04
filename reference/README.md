# Reference models

Trained champions, the training curves that produced them, and the numbers
they scored on games they had never seen.

| file | what it is |
| --- | --- |
| `tetris-2d.json` | champion weights for the 10×20 game |
| `tetris-2d.svg` | its training curve, best and population average per generation |
| `tetris-3d.json` | champion weights for the 10×10×16 well |
| `tetris-3d.svg` | the same for 3D |

Each JSON is what `bin/train.js` writes and what the page loads: the ten
weights, the feature names they line up with, the config that produced them,
the hold-out result, and the full per-generation history the plot is drawn
from.

```bash
node bin/train.js --from=reference/tetris-2d.json --generations=20   # carry on from one
node bin/plot.js --in=reference/tetris-2d.json --out=curve.svg       # redraw its curve
```

## Reading the curves

The vertical axis is logarithmic. A run spans five or six orders of magnitude
in a handful of generations, so on a linear axis everything before the last
couple of generations is a flat line along the floor.

Two things are worth looking for. The **best** line flattening at the ceiling
means the champion has stopped being measurable — every strong genome scores
the same number and selection between them has collapsed. The **average** line
is the one that keeps telling you something after that, because the rest of the
population is still catching up.

## Honest notes

These are genuinely trained, not hand-tuned, and the hold-out figures come from
seeds the runs never selected against. But a champion that tops out in training
has not necessarily solved anything: scoring is measured over a few short games
on seeds the run has been selecting against, so a kind one flatters an ordinary
genome. That is what the ten-game confirmation in `verifyGenome` is for, and
where a run stopped short of passing it, the file says so.
