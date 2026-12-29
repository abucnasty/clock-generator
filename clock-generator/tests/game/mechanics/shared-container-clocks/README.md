# Clocks planned with the hands of each item in a shared container

Where inserters bring different items into one container, the plan asks each of them for its own items only. With that, the planned clock of the
steel plate wagon build has half the period: 5,760 ticks for 13 periods. The generator does not select this clock, it offers it. Each test here ran it once in Factorio 2.1.24.
[recordings.test.ts](recordings.test.ts) reads the recordings without the game.

| Recording | Build order |
| --- | --- |
| `steel-wagon-belt-slack` | as in the blueprint |
| `steel-wagon-belt-slack-fill-last` | the two inserters that fill the wagon built last |

What the runs show: the clock makes 2,496 steel plates in its period, the target of 26 a second, and recovers after the drill is stopped, the output blocked and the drill stopped
again. Both build orders give the same summary.

What they do not show: a second run, another start, other losses or the wakeups.

The probe, the losses and the limits are those of the build in [the game tests of whole builds](../../builds/README.md#the-clocks-planned-with-the-hands-of-each-item).

```bash
SHARED_CONTAINER_CAPTURE_DIR=.scratch/shared-container npm run test:game -- tests/game/mechanics/shared-container-clocks/steel-wagon.game.test.ts
```

A test stops before the game when the record has another clock under this name. No run is repeated in the same folder.
