# An inserter in sleep that is switched off, or whose machine refuses the item

`waiting-hands.game.test.ts` records two things. Does a container wake an inserter with an empty hand that a circuit switched off
while it slept there? And what does a belt do to an inserter that sleeps over it since its machine takes no more of the item? The
builds are listed in [cases.ts](cases.ts), and the probe is [probe.lua](probe.lua).

`recordings/` holds two games of Factorio 2.1.24, each 520 ticks long and recorded once. `hands` has 72 small builds. `copies` has 13
of its builds at a belt again, each at 8 places, since the game splits a belt line now and then and such a build is not counted.
[recordings.test.ts](recordings.test.ts) checks both offline.

A row is read before the game updates the tick's entities. What the update of tick `t` does is first seen in row `t + 1`.

## How a build shows it

- `W` is the inserter in question and `V` its rival. Both can take one last item, or fill one last place, in the same tick. Only one of
  them gets it.
- The one that stands in front on the update list gets it. An inserter that is woken, switched on or set free joins the list in front
  of all that are on it, and of several woken in one tick the one longest in sleep acts first
  ([several inserters at one container](../waiting-loaders/README.md#several-inserters-at-one-container)).
- The status of an inserter that is switched off stays "disabled by control behavior", woken or not. So the builds ask who is first.

## At a steel chest and a cargo wagon

**A container also wakes an inserter with an empty hand that is switched off,** whether it waits for items or for room.

`V` and `W` wait with an empty hand, `V` longer. Another item, which neither of them can use, is dropped or taken in tick 50, and the one
they wait for in tick 80. In most builds a circuit switches `W` off in tick 35 or 60 and on again in tick 80, 81 or 82.

| `W` is off | Who is first | Why |
| --- | --- | --- |
| from 60, on in 81 | **`V`** | The drop or take of tick 80 wakes both, and `V` was longer in sleep. If it did not wake `W`, the switch-on would put `W` in front |
| from 35, on in 81 | `W` | The drop or take of tick 50 has already woken it while it was off, and it did not go back to sleep at the container. So nothing wakes it in 80, and the switch-on puts it in front |
| never | `V` | Both are woken in 80 |
| from 35 or 60, on in 82 | `V` | `W` is still off in tick 81 |
| from 35 or 60, on in 80 | `V` for items, `W` for room | `W` acts before the drop, finds nothing and waits again. The take comes before `W`, which finds the room at once |

- The first two rows differ only in the tick of the switch-off, before or after the drop or take of tick 50. The four pairs (chest and
  wagon, items and room) agree.
- A switch-on does not move an inserter that is on the update list: `chest-part` and `wagon-part` show it for one that waits with a part of its hand.
  It is woken while it is off and switched on for the next tick, and `V` stays in front.

## At a belt, with a machine that takes no more of the item

`W` stands over a packed turbo belt with a dead end. Its assembling machine makes electronic circuits and holds 3 iron plates, so it
takes no more, and `W` sleeps with an empty hand, or with 1 of 2 plates in it. In tick 450 a taker 6 tiles further up begins to take. The
lane first moves in tick 451 and runs without a pause until tick 474, while the stacks in front of `W` stand still. Then the machine gets
cables and starts its one craft, which makes room for one plate.

**A step of the belt wakes the inserter, and it stays on the update list while the belt runs. A craft in that time does not bring it to
the front of the list.**

`V` holds a plate for the same machine. The script sets it free 2 ticks before the craft, and it drops in the tick after the craft.
Then `W` takes a plate in that tick only if it acts before `V`.

| When the craft starts | Empty hand | Part of a hand | What it shows |
| --- | --- | --- | --- |
| in 460, the belt runs | **`V`** (`empty-runs-8`) | **`V`** (`part-runs-8`) | `W` was on the update list before `V` was set free, and the craft did not move it |
| in 460, the belt never moved | `W` (`empty-still`) | `W` (`part-still`) | The craft wakes `W` and puts it in front |
| in 490, the belt stands still again | `W` (`empty-stopped`) | `W` (`part-stopped`) | `W` went back to sleep when the belt stopped, and the craft wakes it |
| in 460, the belt runs, no `V` | `W` takes (`empty-alone`) | `W` takes (`part-alone`) | `W` does act in the tick after the craft |

- **With an empty hand it wakes in tick 451, with the first step.** `V` set free in tick 450 or 451 stands behind `W` (`empty-runs-0`,
  `empty-runs-1`), and set free in tick 452 in front of it (`empty-runs-2`).
- With a part of a hand the tick is not narrowed down by a rival. Its status turns from "waiting for more items" to "working" in row 452.
- An inserter that is on the update list without any wakeup gives `V` too (`empty-never-slept`): the script sets it free in tick 452, over the moving belt.

## At a belt, switched off before the belt moves

**When the belt runs, the sleep of an inserter with an empty hand that is switched off ends too. After that its machine does not wake it
any more.** With a part of a hand this was not recorded.

`V` and `W` stand on two sides of the belt and wait for one plate, each for its own machine (`N` and `M`). A circuit switches `W` off in
tick 440, and the belt runs from tick 451 to tick 474. Both machines start a craft in tick 490, and `W` is on again for tick 491.

| Build | Who is first | What it shows |
| --- | --- | --- |
| `off-before-run`: the belt runs | **`W`** | `W` did not wait at its machine any more, so the switch-on put it in front |
| `off-no-run`: the belt never moves | `V` | `W` still waited at its machine, whose craft woke it. The switch-on left it in its place |
| `off-taken`: no run, but a circuit is taken out of `M` in tick 460 | `W` | After the take `W` did not wait at its machine any more, so the switch-on put it in front |
| `off-before-run-alone`: the belt runs, no `V` | `W` takes | `W` does act in the tick of its switch-on, 491 |

- `V` is first in `off-no-run` since the inserters that `N` wakes stand in front of those that `M` wakes in the same tick. `P` and `Q`
  show this in every build: they are never switched, take for `M` and for `N` one tile further down, and `Q` gets the plate. It is the same
  in both build orders of the machines.
- `off-taken` differs from `off-no-run` only in the circuit that lies in `M` from the start and in the inserter that takes it out. That the take woke `W` fits this, but no row shows the wakeup itself.
- The builds do not show the tick in which `W` stops waiting at its machine.

## How often it was seen

- `copies` has the builds of the last two sections that decide them, and all counted copies of a build agree: 5 to 8 of 8 each.
  `empty-runs-*`, `empty-alone`, `empty-never-slept`, `part-stopped`, `part-stopped-alone` and the builds at a container were played once,
  in `hands`.
- A build is not counted when a line in front of `W` is split or joined before the contest, or the running lane is split between the taker
  and `W`. That is so in 15 of 104 copies, and in `hands` in `part-alone`, `off-before-run-alone` and `off-no-run-m-first`.
- 21 builds of `hands` have `-early` in the name: their cables come a tick earlier. They were for a machine that starts its craft a tick after the
  cables come. It starts in the same tick, so they are not counted either.

## Not recorded

- An inserter with an empty hand that is switched off at a car, a tank or a rocket silo.
- One with a part of its hand that is switched off over a belt.
- A taker further down the belt than `W`, and a belt that is started by a drop.
- Other belts than the turbo belt, stacks of more than one item, and other inserters than legendary stack inserters (in `chest-part` and
  `wagon-part` `W` is of normal quality).
- Other machines than an assembling machine 2.
- The simulator beside these builds.

```bash
WAITING_HANDS_CAPTURE_DIR=.scratch/waiting-hands-run \
  npm run test:game -- tests/game/mechanics/waiting-hands/waiting-hands.game.test.ts -t 'hands: hands$'
```

The second game is `-t 'hands: copies$'`.
