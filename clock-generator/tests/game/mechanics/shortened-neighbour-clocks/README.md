# Clocks chosen after their enable windows are shortened

The generator now compares
[more clocks after it shortens enable windows](../../../../docs/clock-candidates.md#after-the-enable-windows-are-shortened). Seven recorded
builds select another clock since then. Each test here ran one of these clocks once in Factorio 2.1.24. [recordings.test.ts](recordings.test.ts) reads the
recordings without the game. The processing unit clock has moved once more since, with
[the order of the inserters on one decider](../../builds/README.md#the-clock-that-the-order-on-one-decider-moved), and `processing-unit` holds the run of the clock selected now.

| Test | Build | Copies in the game |
| --- | --- | --- |
| `processing-unit` | processing units with a circuit export, one run for the build as it is and under backpressure | the whole build |
| `military-science` | military science with grenades, with losses | all 5 |
| `military-science-scaffold` | the same build without losses, each copy and each row of output inserters | all 5 |
| `logistic-science` | logistic science with direct insertion | 1 of 6 |
| `rocket-fuel` | rocket fuel with hands of 15 jelly, with three losses | the whole build |
| `rocket-fuel-nutrients` | the same build, with the nutrients cut alone | the whole build |
| `ore-voider` | the ore voider with six beacons | the whole build |
| `lithium-plate` | lithium plates through a rocket silo | the whole build |

What the runs show:

- **Rate and losses:** every clock holds its rate and recovers from each loss of its test. No period before the first loss is short of its items.
- **After the last loss:** in military science, logistic science and rocket fuel no period of the last minute is short. The tests of the other
  three builds stop at the last recovery.
- **Military science without losses:** each of the 5 copies puts out 64 packs in every period, and each of the 2 rows of output inserters 160.
- **Ore voider:** in the baseline 23,989 of 24,000 ore is destroyed. The random range is 232. The car holds 68 ore at most, and the recycler never waits for room.

What they do not show: a second run, another start, other losses, the wakeups, or the other five copies of logistic science.

The probes, the losses and the limits are those of the same builds in [the game tests of whole builds](../../builds/README.md).

```bash
SHORTENED_CLOCKS_CAPTURE_DIR=.scratch/shortened-clocks npm run test:game -- tests/game/mechanics/shortened-neighbour-clocks/ore-voider.game.test.ts
```

A test keeps its run in one file and stops before the game when the record selects another clock. No run is repeated in the same folder.
