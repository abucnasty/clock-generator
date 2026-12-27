# Belt drop documentation

When an inserter's hand lands on a turbo belt: the tick of each stack, the lane and the place it lands on. It covers drops from
each side, from behind and from ahead, on straight belts and underground belts, bends and side-loaded tiles, the receiving lane in each state, and each inserter kind. Measured in the game
(Factorio 2.1.24), first for [#388](https://github.com/abucnasty/clock-generator/issues/388). The runs of the probe are on **turbo belts and
undergrounds only, the tier the game tests keep**; [coverage](experiments.md#coverage) says what is recorded of the slower belts. The
simulator now lands drops on an occupied lane by the rule that these recordings show. [Experiments](experiments.md#where-the-simulator-differs)
compares the two.

- [Diagram glossary](glossary.md): the twelve approaches, where each drop point falls, one transport line or two, the lane states, how positions are read.
- [Timing reference](timing.md): the measured tables, one per question.
- [Experiment findings](experiments.md): coverage, the check against the earlier calibration, and the comparison with the simulator.
- [Capture and configuration](capture.md): the probe, the recordings and how to repeat a run.

The [earlier calibration](../../tests/game/mechanics/belt-drop/fixtures/turbo-stacks/README.md) covers one case (a side drop onto an empty
lane at belt stack sizes 1 to 4) and `Belt.amountToDropAtTick` stands on it; this probe reproduces it before it judges anything new. The
[pickup documentation](../belt-pickup/README.md) is the same sweep for pickups, and its terms for the underground ends (entrance, exit,
hood, open half) are used here.

## In short

- **A straight line**, dropped on from a side or from behind its first tile, takes the stacks of an empty lane at ticks `0,1,2,4,6,…` from
  the first, whichever way the line runs: this is the calibrated case, and the drop from behind is the same. The first stack is read one step
  of the belt (1/8 tile) past its drop point, the second a further 1/8 behind that, the third and every later one at the same place as the
  third: from the side at 3/8, 1/2, 5/8 and again 5/8 tile from the end of the belt piece, from behind at 0.176, 0.301, 0.426 and again 0.426. A
  drop from a side lands on the lane **farther** from the inserter; a drop along the line, either way, on its right lane.
- **An underground end** gives ticks that depend on whether the game holds the entrance or exit and its tunnel as [one transport line or as
  two](glossary.md#one-transport-line-or-two). From beside, and from upstream, one line takes `0,1,2,4,…` and two lines take `0,1,3,5,…`. A drop from
  downstream of an entrance takes `0,1,2,4,…` in both states, but its second stack lands further on when the lines are two. At an exit that ends
  the line, a drop from downstream puts down three stacks on one line and two stacks on two lines. [Where the game splits a lane](timing.md#where-a-lane-is-split) is
  measured; the tick is different in each case ([timing](timing.md#an-underground-end-as-one-line-or-as-two)).
- **A line that ends at the inserter** takes a hand until its last tile is full: four stacks (a tile of a lane), fewer with a queue
  at its end, none with four queued.
- **A moving lane** with stacks on it delays and spreads the hand: a stream that fills a quarter of the lane makes a hand of four stacks
  last 6 to 8 ticks instead of 4, half of it 10 to 12, three quarters 22 to 24, and a full lane keeps the hand waiting until the
  stream has passed, then takes a stack every second tick. Where the stacks land follows the gaps.
- **Every inserter kind but the stack inserter drops one item at a time**, at the same ticks as the stack inserter's stacks (`0,1,2,4,6,…`),
  whatever the belt stack size; only the stack inserter puts down a belt stack. The wait to the first drop is the swing the engine
  already has for each kind and quality.
- **The simulator's lane rule** (`LaneTraffic`) is the game's rule for a lane held as one transport line. On a straight line it reproduces the
  first hand of the `stack` runs on an empty lane, on a lane with a quarter or half of it taken and on a full lane. With three quarters taken it gives every tick and all but
  one landing in 24 first hands. A turbo line that ends at the inserter stops the hand when the config states where the line ends.
  At an underground entrance with a tunnel of two tiles or more, the output belt uses the ticks of two lines for a drop from beside or from upstream. What stays different is on
  [the simulator page](../simulator.md#what-stays-different-in-a-drop-onto-a-belt). Every kind but the stack inserter puts down one item a drop in the simulator too, at every belt stack size.

Publishing remains on hold.
