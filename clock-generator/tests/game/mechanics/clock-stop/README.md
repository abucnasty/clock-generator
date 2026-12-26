# Always on during a clock stop

Agricultural science can run out of pentapod eggs when its Clock lock stops the clock
([recorded before](../../builds/README.md)). Does it keep its eggs when the two inserters between its egg biochambers are
set to Always on? Recorded in Factorio 2.1.24, one game on five copies. A second game, without a stop, is
[below](#against-the-simulator).

**Yes, after each of the four stops of this game.** Both inserters put a full hand of 16 eggs into the other egg biochamber
while the clock stands still, so the build has eggs when the clock starts again.

| Stop at window tick | Clock off, ticks | Packs in the window cycles after it, each copy |
| --- | --- | --- |
| 455 | 300 | 736, then 800 |
| 566 | 300 | 800 from the first on |
| 940 | 300 | 800 from the first on |
| 462 | 9,000 (2.5 minutes) | 720, then 800 |

The stop at 455 has a recorded counterpart. There these two inserters had enable windows, and the other ten had the same
windows as here. It left 240 packs in the first window cycle and none after it.

## What it does not show

- It is one clock: the one the generator selected for this build with both inserters on Always on. The clock can
  change with the generator, and the recording holds its own windows.
- Stops at the other window ticks are only simulated. There all 960 stop ticks came back, with the clock off for 60, 300, 960
  and 3,000 ticks.
- No stop was longer than 2.5 minutes. Nutrients spoil after 5 minutes, which the simulator does not model.
- A power cut stops these two inserters as well. That was not recorded.

## Against the simulator

The simulator gives the same as the game in every tick: the packs, the hands of inserters 3 to 10 and 12, and the eggs into and out
of both egg biochambers. The hands at the belts (1, 2 and 11) are not compared, since they differ between the copies as well.

**Who takes first when both takers of an egg biochamber wait?** One of them puts the eggs into the other egg biochamber (inserters 5
and 8), the other into the science biochamber (9 and 10). When the biochamber has made 3 eggs, the inserter that waits with 14 of 16
takes 2, and the one with an empty hand gets 1. The one with 14 has slept longer. It sleeps on two wakeup lists: the output of the
biochamber it takes from and the input of the one it puts into. Both biochambers finish and start a craft in the same tick, so both
lists are told in that tick, and the game wakes the inserter with the outputs
([the update list](../../../../docs/simulator.md#the-update-list)).

A second game has this in both directions, once each. It has the same build, clock and start, but its clock is never stopped
(22,100 ticks). At egg biochamber 4 it is row 11,295 (inserters 5 and 10), at egg biochamber 3 row 21,855 (inserters 8 and 9). In both
the inserter with 14 takes first, in all five copies. What the simulator gives with and without this rule was written down before the
game ran.

`agricultural-science-always-on.test.ts` and `always-on-without-a-stop.test.ts` check all of this offline.

## How it is recorded

```bash
CLOCK_STOP_CAPTURE_DIR=.scratch/clock-stop \
  npm run test:game -- tests/game/mechanics/clock-stop/agricultural-science-always-on.game.test.ts
```

The game without a stop is `always-on-without-a-stop.game.test.ts`, recorded in the same way. The capture folder must exist. Copy the
file from it into `recordings/` to replace the recording. Each game test plays the clock named in [always-on.ts](always-on.ts), and
stops before the game when the generator no longer lists it. The packs after each stop were written down before the game ran.
