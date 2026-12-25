# Ingredients of rocket silos

What inserters bring to the ingredient slots of a rocket silo that makes parts, recorded in Factorio 2.1.24: with how many
left they start a new hand, how high the slot rises, and what they do when the silo has made both rockets, the one that
stands ready and all 50 parts of the next.

**The insertion limit is the one of assembling machines:** 1.166 x crafting speed / 3 s, rounded up, plus 1, and at least 2.
It is the same for all three ingredients, because a craft takes one of each. An inserter starts a new hand when one less is
left, one tick after the craft took it. +300% rocket part productivity changes nothing.

| Crafting speed | Limit | Top with 1 inserter | with 4 |
| --- | --- | --- | --- |
| 1, 2, 2.5, 2.57 | 2 | 17 | 65 |
| 2.574, 5.14 | 3 | 18 | 66 |
| 5.148, 7.714 | 4 | 19 | 67 |
| 7.725, 7.80, 10.275 | 5 | 20 | 68 |
| 10.3 | 6 | 21 | 69 |

The hands are of 16. Four inserters were recorded at speeds 1, 2.574, 5.148, 7.725 and 10.3.

**A slot takes at most a stack and 64 more.** Nine inserters that start together stop at 84 rocket fuel and 114 low density
structures; processing units went up to 149, below their 164. The other hands wait full. Then each craft makes room for
one, and a tick later one hand gives one item. The inserter that was built last gives first, until its hand is empty,
wherever it stands.

**A silo that has made both rockets takes no new hands.** No inserter starts one, at a chest, a moving or a standing belt,
with empty slots or with a part of a craft in them. It says "waiting for source items" beside a full chest. This is no
sleep: an inserter that was switched off and on, and one that was built anew, did not start either. The same silo with 49
of the 50 parts takes hands in the next tick. A hand that is already full still goes in, whole.

**Full hands stay.** 16 rocket fuel at full slots, and 16 iron plates at a cargo of 1,000, did not change in the 4,200
and 1,400 ticks that were left of the runs, beside a belt that moves and one that stands. When the cargo becomes full while a hand still
collects, the hand stops where it is: 3 and 14 plates stayed.

The simulator has the same rule for the limit (`OverloadMultiplier`), and `recordings.test.ts` compares the two at every
speed. It does not model a silo that makes parts, so it has nothing to compare for the rest.

## How it is recorded

`rocket-silo-ingredients.game.test.ts` makes two game runs with the silos of [cases.ts](cases.ts), built and logged every tick by
[probe.lua](probe.lua):

- `ingredients`: 33 silos, 7,200 ticks. The limits in `cases.ts` were calculated before the run.
- `done-silos`: 6 silos, 4,400 ticks: the last part, full hands and a full cargo.

```bash
SILO_INGREDIENTS_CAPTURE_DIR=.scratch/silo-ingredients \
  npm run test:game -- tests/game/mechanics/rocket-silo-ingredients/rocket-silo-ingredients.game.test.ts
```

Copy each `<run>/<run>.json.zst` from the capture into `recordings/` to replace a recording. Not recorded: whether a launch
lets waiting inserters start again, the last craft of a rocket with fewer ingredients left than the limit, hands other
than 16, inserters other than legendary stack inserters, and speeds above 10.3.
