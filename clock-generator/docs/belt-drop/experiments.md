# Belt drop experiment findings

[Belt drop documentation](README.md)

What was measured, how the probe was validated, and how the simulator compares. The tables of the measurements are in the
[timing reference](timing.md).

## Coverage

The probe's runs are all on turbo belts and undergrounds, Factorio 2.1.24, with a chest of iron plates (an electric furnace in a few scenarios).
**3,352 scenarios in 16 recordings** are kept in `tests/game/mechanics/belt-drop-timing/recordings/`: 1,444 in the 11 recordings of the `validation`, `stack` and `kinds`
runs, where the first hand is judged, and 1,908 in the five later ones (`landing-turbo` 227, `age-turbo` 249, `ends-turbo` 366, `bends-turbo` 568, `lanes-turbo` 498). A 17th file,
`side-drops.json.zst`, holds 880 cells of side drops onto an empty moving lane. Four later runs are not in these counts: `joins-turbo` (45), `close-turbo` (37),
`paths-turbo` (27) and `tunnels-turbo` (28), described in the [mechanics fixture](../../tests/game/mechanics/belt-drop-timing/README.md).

| Question | Measured | Not measured |
| --- | --- | --- |
| Approach | the four sides and ends of a straight line (`left`, `right`, `back`, `front`); eight at an underground pair: beside the entrance and the exit (both sides), into and over the hood of each; bends, on the inner and the outer lane; a side-loaded tile and the tiles before and after it | splitters; the outer lane of a bend that flows on with any inserter but the legendary long-handed one |
| One transport line or two | logged in each tick in `age-turbo`, `ends-turbo`, `bends-turbo`, `lanes-turbo`, `joins-turbo`, `close-turbo` and `tunnels-turbo`: it decides the ticks at an underground end and at a bend. `paths-turbo` logs [where the game splits lanes](../../tests/game/mechanics/belt-drop-timing/README.md#lines-of-any-pieces-where-the-game-splits-a-lane) with several hands, side belts, turns and undergrounds | the state in the `stack` and `kinds` runs and in `landing-turbo`; what sets the tick in which the game joins or splits a line; the state in a real build |
| Direction the line runs | east for every approach; north, south and west for the four sides and ends, empty lane (identical to east at all four belt stack sizes) | |
| Belt speed | the probe's runs: turbo (the game tests keep one tier); an empty lane at the four speeds, in the earlier calibration and in the side-drop cells; an occupied lane at the four speeds only as single drops (below) | whole runs of the probe on express, fast and normal belts; underground ends on those belts |
| Belt stack size | 1, 2, 3 and 4 for the legendary stack inserter, 1, 3 and 4 for the other kinds; 1 to 4 for every kind in the side-drop cells | 2 to 4 with the lane and the state of its transport lines logged, except in `joins-turbo`, `close-turbo` and `paths-turbo` (the five later runs and `tunnels-turbo` are at 1) |
| Lane state | empty; a stream on 25%, 50% and 75% of the lane in every phase; uneven streams; a full lane; a queue of 2, 3 and 4 stacks at a dead end; a lane that stands full up to the drop spot and moves on when a stack is taken downstream, by a script or by a second inserter | traffic from a second inserter that drops on the lane, except upstream of an entrance (`tunnels-turbo`) |
| Inserter kind | the stack inserter at legendary quality at all four belt stack sizes; at normal and legendary quality: inserter, long-handed inserter, fast inserter, bulk inserter, stack inserter. On an empty lane, side drop: these five at all five qualities. On uneven streams and a full lane: each of the five at two qualities (`lanes-turbo`) | the other 15 pairs of kind and quality on those streams; the burner inserter (needs fuel, refused by the engine) |

**The slower belts on an occupied lane.** The repository holds 2,131 single recorded ticks of all four belts in which a hand was ready to drop: 1,804 drops and 327 ticks in
which the hand waited (851 on turbo, 599 on express, 420 on fast and 261 on normal belts). They are in `recorded-landings.json.zst`, in `clock-generator-core/crates/core/tests/fixtures/`. They come from
straight belts and bends, not from underground ends. They are single ticks with the stacks near the drop spot, not whole runs.

**The kinds that the engine takes at a belt pickup.** All five electric inserters at all five qualities take from a belt, in the combinations
that [Pickups from a belt](../game-data-and-scope.md#pickups-from-a-belt) lists (`PLACES` in `clock-generator-core/crates/core/src/build/belt_pickup_keys.rs`).
All five drop on belts, which is what this sweep measures: the **inserter, long-handed inserter, fast
inserter, bulk inserter and stack inserter, each at any of the five qualities** (the five prototypes of the game data less the burner
inserter). A drop onto a belt is not refused for any of them.

## Validation against the earlier calibration

Before any new case counted, the probe ran the calibrated case alone (`validation-1` to `-4`): turbo, one orientation (east), the side the
scaffold's inserter stands on (`left`), an empty lane, belt stack sizes 1 to 4. It reproduces `Belt.amountToDropAtTick`'s ticks (offsets
`0,1,2,4,6,…`), the amounts (1, 2, 3, 4 and the 15-item hand at 3), the landings at 3/8, 1/2, 5/8 and 5/8 tile from the end, and the
earlier calibration's own baseline file (`speed-expectations.json.zst`, turbo): both hands at every size, and the time between hands (36, 20,
14, 12 ticks). The same scenario in the run of the whole matrix gives identical figures. The earlier test
(`belt-drop/turbo-stacks.game.test.ts`) still passes on 2.1.24 for all four turbo sizes, so the game did not move between 2.1.21 and 2.1.24 on this.

## Where the simulator differs

"The simulator" is its lane rule for a belt drop (`LaneTraffic` and its counterpart in the core; the rule is in
[the simulator page](../simulator.md#a-stack-inserter-dropping-onto-a-moving-lane)) and, for an empty lane, `Belt.amountToDropAtTick`. The rule is the one the game
follows on a lane held as one transport line. The comparison is made offline (`tests/core/replays/belt-drop-timing.test.ts`): for the first hand of each scenario on a straight line the
simulator is given the hand it would give that inserter (a stack inserter's configured hand cut to whole belt stacks), the tick the hand first tries to drop
(the game's pickup and its wait on an empty lane) and the scenario's own stream of copper as the stock on the lane, and its stacks'
ticks, sizes and places are set against the game's. The rows for the other kinds and for a line that ends are replays through the simulator's
tick (`tests/core/replays/belt-drop-kinds.test.ts`, `belt-drop-timing.test.ts`).

| Case | Game | Simulator today | Verdict |
| --- | --- | --- | --- |
| Empty lane, a side or behind, legendary stack inserter, belt stack 1–4, any direction | `0,1,2,4,…`, landings 3/8, 1/2, 5/8 (behind: 0.176, 0.301, 0.426) | the same, all 3 approaches × 4 sizes × 4 directions | **equal** |
| Stream on 50% of the lane, full lane | see [timing](timing.md) | the same ticks and places in all 12 first hands per size at 50% (3 approaches × 4 phases) and the 3 per size on a full lane | **equal** |
| Stream on 75% of the lane | `0,6–8,14–16,22–24,…` | the same ticks; behind the line, in one phase of eight, the first stack lands at 0.754 along where the game puts it at 0.824 | **equal but one landing** (23 of 24 per size) |
| Stream on 25% of the lane | in 2 of 8 phases per approach the second stack goes down in the next tick (side drops, phases 4 and 6: `0,1,4,6,…` and `0,1,2,6,…`; behind the line, phases 2 and 4), a tick after the first, 1/8 tile behind it, with a stream stack within a quarter tile behind its landing (that stack waits a tick) | the same ticks and places in all 24 first hands per belt stack size | **equal** |
| Single drops on an occupied lane, straight belts and bends, all four belts | the 2,131 recorded ticks above | the same landing, or the same wait, in all of them (`src/state/lane-traffic.test.ts` and `recorded_landings.rs` in the core) | **equal** |
| A turbo line that ends at the inserter (`front`) | the last tile holds four stacks of a lane; fewer with a queue; the rest of the hand stays in the inserter | the same in every `front` scenario of the `stack` and `kinds` runs, when the drop states [`front_end_position`](../simulator.md#what-stays-different-in-a-drop-onto-a-belt); without it the lane drains freely and the whole hand lands | **equal** with that position stated |
| An underground end the line flows through, 7 approaches | depends on [one line or two](timing.md#an-underground-end-as-one-line-or-as-two); the state was not logged in the `stack` runs | the rule for one line, except for a drop from beside or from upstream onto an entrance whose tunnel is known to have two tiles or more: there the output belt uses the rule for two lines. The drop spot is that of the approach where the config states the underground end (`drop_tile` of the output belt); otherwise a hand drops at the position its `drop` gives, or on the middle of a tile of its own | the rule is the game's for **one line**. For **two lines** see [what stays different](../simulator.md#what-stays-different-in-a-drop-onto-a-belt). The core's tests set the entrances of `tunnels-turbo`, `ends-turbo` and `age-turbo` against the output belt |
| A drop into the hood of an exit, where the line ends | one line: three stacks, or one behind a queue; two lines: two stacks | `front_end_position` does not take this drop spot; the lane drains freely and the whole hand lands | **differs** in both states |
| Other kinds than the stack inserter, belt stack 1 | one item a drop, `0,1,2,4,…` | one stack of 1 item a drop: the same | **equal** |
| Other kinds than the stack inserter, belt stack 2, 3 or 4 | one item a drop (`0,1,2,4` for a hand of 4; 12 drops over 21 ticks for the bulk inserter's 12); the hand is not cut to whole belt stacks (4 at belt stack 3) | one item a drop, the hand not cut: the same, on the four belts at every quality for a side drop onto an empty lane | **equal** |
| The swing from chest to belt (delay to the first drop), all five kinds, normal and legendary | `rotation + 1`: 35, 14, 24, 9, 12, 4, 12, 4, 12, 4 | `rotationTicks(prototype, quality) + 1` | **equal** |
| Lane choice by approach | the lane farther from the inserter for a side drop; the right lane (2) for a drop along the line, either way; the same for every kind | a hand with no named drop spot takes the lane of its item or the larger stack; the config's `drop` names the lane | not compared (the config names the lane, as the [lane probe](../../tests/game/mechanics/belt-drop-lane/README.md) says) |

The differences that stay, and what is not known about them, are on [the simulator page](../simulator.md#what-stays-different-in-a-drop-onto-a-belt).

**Reproducibility.** The same scenario built in two runs (the legendary stack inserter of `stack-n` and of `kinds-n`, with the same hand, stream
and phase) gives the same ticks, sizes and lanes, and the same landings in 22 of 24 pairs. The two that differ are one scenario at belt
stack 1 and 4: behind the line, a stream of 50%, phase 2. The first stack is read 0.246 tile from the end in `stack-n` and 0.176 in
`kinds-n` (0.07 tile apart, a stream stack beside it); the ticks agree. These runs do not log the transport lines. `age-turbo` does, and it has the same two landings
from behind with a stack just over the start of the next belt: 0.246 in the 19 cells where the two belts were one line, 0.176 in the 11 where
they were two (`landing.test.ts`). So the state of the lines is the likely cause here too. The one landing the simulator misses on a 75% stream (0.754 against the
game's 0.824 along) is the same pair of places.

### What the simulator took over

1. A drop's size by kind. Every inserter except the stack inserter puts down one item a drop and keeps its whole hand; the stack
   inserter puts down the belt stack.
2. A turbo line that ends at the inserter. A drop from ahead of the last tile can state where the lane ends (`front_end_position`), and the hand waits
   when the last tile is full. An underground exit that ends the line cannot be stated this way.
3. The drop spot on an underground end, by approach, on a belt curve, by its lane, and in line with a straight belt, by approach, where the output belt of the config states the drop tile (`drop_tile`), or the import reads it. The ticks are those of one transport line, except for a drop from beside or from upstream onto an entrance whose tunnel is known to have two tiles or more.
4. The landing rule on an occupied lane. On a 25% stream the simulator puts the second stack down a tick after the first, as the game does, although a stream stack stands within
   a quarter tile behind the landing (that stack waits a tick). The drop-spacing check
   (`src/config/drop-spacing.ts`, [drops of several copies](../simulator.md#drops-of-several-copies-onto-one-belt)) asks the same rule.

## Related to the other documents

- The pickup sweep's coverage matrix lists belt drops at stack sizes 1–4 on the four speeds
  ([experiments](../belt-pickup/experiments.md#related-belt-drop-calibration)); this sweep adds the approaches, lane states and kinds.
- The [lane probe](../../tests/game/mechanics/belt-drop-lane/README.md) found the lane and the drop positions for the basic and the stack
  inserter at a yellow belt; this probe's turbo figures agree (the far lane for a side drop, the right lane along the line, a basic inserter
  one item at a time).
