# A supply that stops between two hands of one output hand

Two hands of 16 iron plates make the 16 gears of one output hand. What happens when the plates stop after the first of
these hands and come back 43 ticks later? Recorded in Factorio 2.1.24.

**The build then makes half its gears for good.** Each window cycle of 192 ticks should make 16 gears. After the stop the
build makes none in one window cycle and 16 in the next, for all 54 window cycles until the plates stop at the same place
again. That second stop brings the build back to 16 in each window cycle.

| Plates stop | Gears in the window cycles after it |
| --- | --- |
| for one window cycle, so both hands are missed | 0 once, then 16 |
| after the first hand, so the second is missed | 0, 16, 0, 16 and so on |
| after the first hand, once more | 0 once, then 16 |

**Why:** the one hand of plates makes 8 gears, and they wait in the hand of the output inserter. The next two hands of
plates make 16. The output inserter takes 8 of them to fill its hand, and 8 stay in the machine. This machine, at
crafting speed 2.85, takes no more plates from 8 gears on. So the next window cycle takes no plates: its 8 gears go into
the hand of the output inserter, and the build is where it was after the stop.

**The simulator gives the same gears in every window cycle** (`recordings.test.ts`).

## How it is recorded

`stop-between-hands.game.test.ts` makes one game run of 130 window cycles (24,960 ticks) with one assembling machine 3
between two infinity chests, on the clock in [cases.ts](cases.ts). A speed module brings the machine to 2.85.
[probe.lua](probe.lua) empties the plate chest at a tick of the clock, fills it again at a later one, and logs the machine
and both hands in every tick in which they changed. The gears of each window cycle were written down before the first run
(`PREDICTION`), and the run gave them in all 130.

```bash
STOP_BETWEEN_HANDS_CAPTURE_DIR=.scratch/stop-between-hands \
  npm run test:game -- tests/game/mechanics/stop-between-hands/stop-between-hands.game.test.ts
```

Copy `gears.json.zst` from the capture into `recordings/` to replace the recording. This is one build with one clock, and
the plates stop at one place between the hands. Not recorded: belts, other recipes and other clocks.
