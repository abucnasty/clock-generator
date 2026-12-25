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

**A craft that waits is not counted, and its bar stays full** until its products come out. A machine with one product
does the same: `recordings.test.ts` reads it from two electric furnaces in a recorded build. In one of them a full
productivity bar came out in the same tick as the craft. A recycler does it too
([when a recycler stops](../recycler-stop/README.md)).

**A full productivity bar gives the by-products too**, each at its amount in the recipe, and a craft gives no more than that
amount. Nothing of the bonus is spread over the crafts. Advanced metallic asteroid crushing gave 10 iron ore and 4 copper ore
with every craft and the same once more with every full bar, at +50% and at +20%; the advanced carbonic and oxide recipes gave
their 2 sulfur and 2 calcite the same way. The chunk that comes back in 1 of 10 crafts takes no bonus: no bar gave one.

**The bar and the craft each ask for the room of the recipe's amount**, 4 copper ore, also where both come in one tick; the bar
pays first. In a crusher at +50% whose bar fills in the middle of the first craft, copper ore stacking to 50:

| Copper ore at the start | After the bar | After the craft |
| --- | --- | --- |
| 41 | 45 | 49 |
| 42 | 46 | 50 |
| 43 to 46 | 47 to 50 | waits |
| 47 | waits | |

**The simulator does the same** (`recordings.test.ts`, "the simulator follows both rules"). A recycler
follows a rule of its own ([when a recycler stops](../recycler-stop/README.md)). The simulator gives a by-product's bonus with
the bar as well (`bonus-recordings.test.ts`), in the ticks of the recording. A by-product that comes by chance and takes the
bonus, such as the jellynut seed, still has it spread over the crafts there: no recording shows a bar that pays one.

## How it is recorded

`output-block.game.test.ts` makes a game run of 12,000 ticks with the machines of [cases.ts](cases.ts), built and logged by
[probe.lua](probe.lua):

- **Trials:** a machine that the script keeps from crafting, a full chest and an inserter. The script puts a number of one
  product in the output and logs whether the inserter picks up within 90 ticks.
- **Crafts:** machines that craft, with one product left in, or with an output that has no room or just enough for one more
  craft, one of them with a productivity bar that is almost full. In these an inserter for the blocked product is let go at a set tick.

A second run of 10,500 ticks, `by-product-bonus.json.zst`, has the crushers of [bonus-cases.ts](bonus-cases.ts), every tick of
them logged with the productivity bar: an output that the script empties, and one with 41 to 47 of 50 copper ore. Two rules and
what each predicts were written there before the run. The research of the save for these recipes is set to 0, so that the
modules alone give the bonus. `bonus-recordings.test.ts` reads it.

The predictions in `cases.ts` were written before the first run. The run repeats one committed case of the
[insertion limit](../insertion-limit/README.md) tests, and its 30 trials came out the same.

```bash
OUTPUT_BLOCK_CAPTURE_DIR=.scratch/output-block \
  npm run test:game -- tests/game/mechanics/output-block/output-block.game.test.ts
```

The capture has a folder for each run. Copy `several-products.json.zst` or `by-product-bonus.json.zst` from it into
`recordings/` to replace the recording. Not recorded: furnaces
(they take ingredients by another rule), fluid products, and a generated clock.
