# Always on during a clock stop

Agricultural science can run out of pentapod eggs when its Clock lock stops the clock
([recorded before](../../builds/README.md)). Does it keep its eggs when the two inserters between its egg biochambers are
set to Always on? Recorded in Factorio 2.1.24, one game on five copies.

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

The packs are the same in every tick, and so are the hands of inserters 5, 6, 7 and 10. **Egg machine 3 differs.** When it has made 3
eggs, the game gives 2 to inserter 8, which waits with 14 of 16, and 1 to inserter 9, which has an empty hand. The simulator
gives all 3 to inserter 9. This happens 26 times, first before the first stop, and changes the hands of inserters 3, 4, 8 and 9 for
a short time. The cause is not known yet. The hands at the belts (1, 2 and 11) are not compared, since they
differ between the copies as well.

`agricultural-science-always-on.test.ts` checks all of this offline, the difference included.

## How it is recorded

```bash
CLOCK_STOP_CAPTURE_DIR=.scratch/clock-stop \
  npm run test:game -- tests/game/mechanics/clock-stop/agricultural-science-always-on.game.test.ts
```

The folder must exist. Copy the file from it into `recordings/` to replace the recording. The game test plays the
clock named in [always-on.ts](always-on.ts), and stops before the game when the generator no longer lists it. The packs after each stop were written down before the
game ran.
