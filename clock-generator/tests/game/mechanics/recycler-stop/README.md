# When a recycler stops

A recycler with a nearly full output, recorded in Factorio 2.1.24: when does it craft no more, and when do inserters bring it
no more?

**It stops as soon as the next results might not fit.** For each result the game asks for its amount, and one more where the
recipe gives a fraction, whatever the chance. The same count keeps inserters from bringing the item.

| Recycled | Result | A craft gives | Stops from | Stack |
| --- | --- | --- | --- | --- |
| Processing units | electronic circuit | 5 | 196 | 200 |
| | advanced circuit | 1 at 50% | 200 | 200 |
| Low density structure | copper plate | 5 | 96 | 100 |
| | plastic bar | 1, and 1 more at 25% | 99 | 100 |
| | steel plate | 1 at 50% | 100 | 100 |
| Radar | iron plate | 2, and 1 more at 50% | 98 | 100 |
| | electronic circuit | 1, and 1 more at 25% | 199 | 200 |
| Electronic circuit | iron plate | 1 at 25% | 100 | 100 |
| | copper cable | 1 at 75% | 200 | 200 |
| Iron chest | iron plate | 2 | 99 | 100 |
| Iron ore | iron ore | 1 at 25% | 50 | 50 |

**The next craft still starts.** It takes its item and waits when it is finished, as in other machines
([output block](../output-block/README.md)). Its results come out in the tick in which every result has room. From 188 electronic
circuits a recycler of processing units finishes two crafts, stops with 198 and holds the third.

**On bare ground it puts one item**, of its first result, and one more when that item is gone. The simulator does not model this.

**The simulator does the same** (`recordings.test.ts`, "the simulator stops in the same tick"). It gives a result that comes by
chance at its average amount, so the test compares the ticks in which luck plays no part.

## How it is recorded

`recycler-stop.game.test.ts` makes one game run of 3,000 ticks with the recyclers of [cases.ts](cases.ts), built and logged by
[probe.lua](probe.lua):

- **Trials:** a recycler that the script keeps from crafting, one result in its output and an inserter with the item. The script
  empties the output at tick 200, which shows that the inserter works.
- **Crafts:** recyclers of speed 3 and 7.5 that craft from their stock, up to four crafts in a tick. At tick 2,000 an inserter
  begins to take the blocked result, or the script empties the full chest in front of the recycler.

The predictions in `cases.ts` were written before the first run. In that run nothing lay at the result spots, so each recycler
put one item on the ground and its counts were one lower. Since then an item lies there, and every prediction holds.

```bash
RECYCLER_STOP_CAPTURE_DIR=.scratch/recycler-stop \
  npm run test:game -- tests/game/mechanics/recycler-stop/recycler-stop.game.test.ts
```

Copy `recycler-stop.json.zst` from the capture into `recordings/` to replace the recording. Not recorded: a trial of the radar's third result (gear wheels, 1 and 1 more at 25%), belts and machines at
the result spot, scrap (one roll for all its results) and extra crafts by research.
