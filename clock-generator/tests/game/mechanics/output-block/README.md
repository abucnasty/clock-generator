# Output block of recipes with several products

What a machine does when one of its item products stays in the output, recorded in Factorio 2.1.24. Two questions: from
how many of a product do inserters bring no more ingredients, and does a craft start whose product has no room?

**Any product keeps ingredients out**, from the overload multiplier times its amount in the recipe. Its chance does not
count, and neither does its place in the recipe. A block above the stack is never reached.

| Recipe | Speed | Product | No more ingredients from | Stack |
| --- | --- | --- | --- | --- |
| Uranium processing | 1 | uranium-235 (0.7%) | 2 | 100 |
| | | uranium-238 | 2 | 100 |
| Kovarex enrichment | 1 | uranium-235 | 82 | 100 |
| | | uranium-238 | 4 | 100 |
| Jellynut processing | 1.25 | jellynut seed (2%) | 3 | 10 |
| | | jelly | 12 | 100 |
| | 12 | jellynut seed | never (the block is 15) | 10 |
| | | jelly | 60 | 100 |
| Advanced metallic asteroid crushing | 1 | iron ore | 20 | 50 |
| | | copper ore | 8 | 50 |
| | | metallic asteroid chunk (10%) | never (the block is 2) | 1 |

**A craft whose product has no room starts, takes its ingredients and waits when it is finished.** Its products come out
together once every product has room for its full amount. The game asks for the room of a product that the craft gives only
by chance, too: with 10 of 10 seeds in the machine the first jellynut craft waited, though 98 of 100 give no seed.

**A full productivity bar asks for the same room.** With 10 of 10 seeds in the machine and a bar that filled after a quarter
of the first jellynut craft, the machine stopped there with no jelly out. When a hand took 4 seeds, the bar's 4 jelly came out
and the craft went on.

**A craft that waits is not counted, and its bar stays full** until its products come out. A machine with one product does the
same: `recordings.test.ts` reads it from two electric furnaces in a recorded build. In one of them a full productivity bar
came out in the same tick as the craft.

**The simulator does the same** (`recordings.test.ts`, "the simulator follows both rules"). A machine that puts its products
down itself, such as a recycler, is no part of this: there the simulator blocks at a full stack of any product. What the bar
gives of a by-product is spread over the crafts in the simulator, so with productivity its single by-products come at other
crafts than in the game.

## How it is recorded

`output-block.game.test.ts` makes one game run of 12,000 ticks with the machines of [cases.ts](cases.ts), built and logged by
[probe.lua](probe.lua):

- **Trials:** a machine that the script keeps from crafting, a full chest and an inserter. The script puts a number of one
  product in the output and logs whether the inserter picks up within 90 ticks.
- **Crafts:** machines that craft, with one product left in, or with an output that has no room or just enough for one more
  craft, one of them with a productivity bar that is almost full. In these an inserter for the blocked product is let go at a set tick.

The predictions in `cases.ts` were written before the first run. The run repeats one committed case of the
[insertion limit](../insertion-limit/README.md) tests, and its 30 trials came out the same.

```bash
OUTPUT_BLOCK_CAPTURE_DIR=.scratch/output-block \
  npm run test:game -- tests/game/mechanics/output-block/output-block.game.test.ts
```

Copy `several-products.json.zst` from the capture into `recordings/` to replace the recording. Not recorded: furnaces and
recyclers (they take ingredients by another rule), fluid products, and a generated clock.
