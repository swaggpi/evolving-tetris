# Reference models

Trained champions, the training curves that produced them, and the numbers
they scored on games they had never seen.

| file | what it is |
| --- | --- |
| `tetris-2d.json` | champion weights for the 10×20 game |
| `tetris-2d.svg` | its training curve, best and population average per generation |
| `tetris-3d.json` | champion weights for the 10×10×16 well |
| `tetris-3d.svg` | the same for 3D |

## What they score

Measured on five seeds the runs never trained against.

| | score | lines or layers | games that maxed out | confirmed |
| --- | --- | --- | --- | --- |
| 2D champion | **882,067,035** | 11,287 lines | 80% | **yes, 10/10** |
| 2D reference weights | 644,871 | 288 lines | 0% | no |
| 3D champion | 14,567,040 | 441 layers | 0% | **no** |

"Confirmed" means the champion cleared 100,000,000 in ten consecutive games
on seeds it had never been trained against. It is worth seeing how the 2D one
went: the check failed on game 1, then on game 2 of a later champion, and
only then passed ten from ten. Two generations would have been declared
finished by the training scores alone.

The 3D champion is **not** confirmed and should not be read as the 2D one's
equal. It is 6.9x short of the bar and never maxed out a game. It was still
improving when its run ended — roughly five times better per generation, 400
to 7,204,900 over six — so the number says where a short run got to, not
where the method tops out. A 3D generation costs around ten times a 2D one
(a piece has about 970 placements against 34), and the piece cap doubles as
the champion outgrows it, so the last generation of that run took 50 minutes
on its own.

The two games also do not share a scale. A 3D layer is a hundred cubes
against a line's ten, cleared by pieces of four either way, so layers are
far rarer than lines and the level climbs every five rather than every ten.
Compare each against its own history, not against the other.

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
