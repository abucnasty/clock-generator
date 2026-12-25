# Labs

What an inserter brings to a biolab full of beacons, how the biolab uses its science packs, and what both do when a level
of a research ends or the research changes. Every value below is read from the rows of a recording.

`labs.game.test.ts` runs three game runs (see [cases.ts](cases.ts)). [probe.lua](probe.lua) sets up many small builds side by side:
one legendary biolab with four legendary productivity modules 3, 16, 14 or no legendary beacons with two legendary speed
modules 3 each, one legendary stack inserter, and a chest or a turbo belt with red science packs. The other packs lie in the lab
from the start. A force researches one thing at a time, so each kind of research has its own force, with a lab speed bonus of
+250%. The probe logs every build and every force in every tick, before the game updates its entities: a row at tick t is what
the update of tick t - 1 left.

| Run | Ticks | What it records |
| --- | --- | --- |
| `limit-and-pack` | 6,000 | the count at which a hand starts, at researches of 60 and 120 seconds and without a research; how long a pack lasts |
| `level-end-and-change` | 6,000 | nine ends of a level (queued by hand, set by a lab on a constant signal, nothing next) and changes between 60 and 120 seconds |
| `gap` | 2,400 | seven ends of a level with updates without a research after them, from circuits and set by the probe |

## The limit

The highest count at which a new hand starts:

| Beacons | Lab speed | 60 s | 120 s | No research |
| --- | --- | --- | --- | --- |
| 16 | 444.5 | 9 | 5 | 18 |
| 14 | 416.15 | 9 | 5 | 17 |
| 0 | 7 | 1 | 1 | 1 |

It is the same for hands of 16, 4 and 1, for a chest, a standing and a moving belt, for normal and legendary packs, and when the
speed of 444.5 comes from the bonus of the force alone. Without a research it does not matter what was researched before.

Every refill of a hand of 16 is the same, tick by tick. F is the update in which the lab takes a pack and its count falls to the limit:

| Update | From a chest | From a belt |
| --- | --- | --- |
| before F | waiting for space in the lab | the same |
| F | the status turns to waiting for source items | the same |
| F + 1 | takes 16 packs, working | takes 4 packs, and 4 more in each of the next 3 updates |
| F + 5 | the hand goes in | |
| F + 8 | | the hand goes in |
| F + 9 | the arm is back over the source, waiting for space | |
| F + 12 | | the arm is back over the source, waiting for space |

A full hand goes in whole at any count.

## The pack

The lab takes the next pack in the update in which the started one does not cover the use, and the rest counts. Without a next pack
the last rest gives one more working tick, then the lab is missing packs. A normal pack lasts
16.198 ticks at 60 seconds and 32.396 at 120 with 16 beacons, a legendary one six times as long: the 60 or 120 seconds of the
research in ticks, divided by the speed and the drain of 50%.

## When a level is finished

Labs are updated one after the other, and the lab that fills the level finishes it in the middle of the update. The labs behind it use
nothing in the rest of that update unless a next level is queued.

| What comes next | Whole updates without a research |
| --- | --- |
| the next level is in the queue | 0, and no lab loses an update |
| a lab sets the research on a constant signal, or on its own level passed on by a combinator | 0 |
| a lab sets the research while its own level reads 0, through a decider | 2 |
| the same with one more combinator behind the decider | 3 |
| an infinite research alone in the queue | it does not go on |

In the updates without a research the limit is the one of the last column above. What that does:

- An arm at rest does not start, not when the research ends, not when the same one comes back, and not when its lab takes a pack in
  the update that finishes the level. A return to a research with a higher limit than before wakes the arms below it.
- An arm that comes back over its source in such an update takes a second hand when the lab holds 18 packs or fewer: hands of 1, 4
  and 8 in these builds. After a hand of 16 the lab holds 25 packs (21 at 120 seconds), too many.
- A hand from a chest is full in one update and goes in. A hand of 8 from a belt needs two; when the second one has a research
  again, it stays over the belt with 4 packs until the lab is down to 9 (5 at 120 seconds). From its
  first 4 packs to the next that took 122 to 126 updates in these builds, and 252 at 120 seconds.

## A change of the research

The new limit holds from the first update after the change, by the queue and in the middle of a level alike. From 60 to 120 seconds, a
hand of 16 that is still loading from a belt stays there until the lab is down to 5 packs: 124, 126 and 128 updates after the change, with 12, 8 and 4 packs in the hand. From 120 to 60 seconds, the arms at
rest at 6 to 9 packs start in that first update.

## Limits of the recordings

Measured conditions: Factorio 2.1.24, a surface with a pressure of 1,000, enough of every pack. The probe sets the counts, the started
packs and the progress shortly before a level is finished, so when that is and at which count is chosen, and what follows is measured. The
order in which the labs of a force are updated was seen to turn round from one finished level to the next in some forces; why is not known. Not
recorded: inserters on a clock, rows of labs that pass packs on, normal labs, researches of 15, 30 and 45 seconds, an arm that waits at
an empty source when a level ends, circuits that choose between researches.

## Reading and recording

`recordings/` keeps the logs as zstd (`<run>.json.zst`), and `recordings.test.ts` checks the tables and rules above on them without
Factorio. A game run writes a new log with `LABS_CAPTURE_DIR`, an empty directory:

```bash
LABS_CAPTURE_DIR=.scratch/labs \
  npm run test:game -- tests/game/mechanics/labs/labs.game.test.ts
```

Copy `<run>/<run>.json.zst` from the capture into `recordings/` to replace a log.
