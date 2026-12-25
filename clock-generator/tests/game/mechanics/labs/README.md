# Labs

What an inserter brings to a biolab full of beacons, how the biolab uses its science packs, and what both do when a level
of a research ends or the research changes. Every value below is read from the rows of a recording.

`labs.game.test.ts` runs five game runs (see [cases.ts](cases.ts)). [probe.lua](probe.lua) sets up many small builds side by side:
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
| `clock` | 12,000 | inserters on four clocks: in one research, over nine changes of the research and over twelve levels |
| `clock-long` | 30,000 | the same four clocks in one research, from an ordinary start |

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

## An inserter on a clock

One stack inserter with a hand of 16 at a biolab with 16 beacons, enabled by a clock made of combinators: a counter, the position in the window
cycle, and a decider that gives a signal while the position is in the window. The inserter is enabled 2 ticks after the position is in the
window, for exactly as many ticks as the window is long. A hand of 16 lasts 230400 / 889 = 259.168 ticks at 60 seconds and twice that at 120.

| Clock | Window cycle | Window |
| --- | --- | --- |
| A | 230400 / 889 ticks, a subtick clock | 20 ticks |
| B | 240 ticks | 120 ticks |
| C | 259 ticks, 0.168 too short | 20 ticks |
| D | 240 ticks | 90 ticks |

Ticks without packs in one research, from a full belt, over 30,000 ticks, with the lowest and the highest count in brackets:

| Clock | 60 s | 120 s |
| --- | --- | --- |
| A | 0 (9 to 25) | 0 (5 to 21) |
| B | 0 (2 to 25) | 0 (2 to 21) |
| C | 86 (0 to 25) | 54 (0 to 21) |
| D | 0 (0 to 25) | 0 (1 to 21) |

- Clock C runs short because its window moves against the use of the lab until it closes before the lab has room. In the shorter run it
  ran short as well, from a belt and from a chest.
- Clock A holds only when the lab has room early in the window. A start at the edge of the window left the lab without packs once, for 85
  ticks at 60 seconds from a belt, 77 from a chest, and 48 at 120 seconds from a chest. After that it was supplied.
- Clock D is close to its limit: in the shorter run a hand came in 4.6 ticks before the lab was empty.
- A window without a new hand has one of two reasons: the lab is over its limit, or the arm still holds a part of a hand. At 120 seconds
  about half of the windows go unused.
- A hand that has only 4, 8 or 12 packs from the belt when the window closes waits over the belt until the next window.
- An arm that is on its way when the window closes finishes its swing and comes back. The status is disabled by circuit in every tick outside the
  window, also while the arm moves, so the status does not tell whether the inserter is in sleep.

The longest recorded gap after a change of the research, from a belt. The starts of the clocks were chosen by a calculation, some for a long gap:

| Clock | to 120 s | to 60 s |
| --- | --- | --- |
| A | 53 | 103 |
| B | 0 | 23 |
| C | 52 | 103 |
| D | 0 | 53 |
| always enabled | 0 | 0 |

Two of the three starts of B, and of D, had no gap at any of the nine changes. Their gaps to 60 seconds
come when the window closes while the lab is just above the limit of 5 packs and the research changes soon after: the packs then last for less than the
time to the next window. The recorded gaps are not the longest possible ones.

When a level is finished:

- With the next level in the queue, clocks A and B left no gap at 60 or 120 seconds.
- With the decider that reads the level, the lab stands still for the 2 updates without a research and the clock goes on. Clock B left no gap in
  twelve levels. Clock A moved to the edge of its window and ran short in both builds at 60 seconds, for 85 and 87 ticks; not at 120.
- A window that opens in one of those 2 updates starts a hand from rest at up to 17 packs. From a belt it stays there with 4 or 8
  packs until the lab is down to its limit and a window is open, from a chest it goes in whole and the lab holds up to 32. A window that
  opened before them starts none.

One inserter with two kinds of packs, one on each lane of the belt, brings one hand of each in a window: the second starts 11 updates after the
first. In one research clock B left no gap, and clock A only at its first two refills. After a change to 60 seconds the longest gap was 109 with A and 34 with B.

## Limits of the recordings

Measured conditions: Factorio 2.1.24, a surface with a pressure of 1,000, enough of every pack. In the runs with a clock the probe sets only the counts at the start, the phase of the clock at tick 10, the research and the
progress of a level, and in the long run it refills the kinds of packs that are not under test at tick 12,000. In the other runs the probe sets the counts, the started
packs and the progress shortly before a level is finished, so when that is and at which count is chosen, and what follows is measured. The
order in which the labs of a force are updated was seen to turn round from one finished level to the next in some forces; why is not known. Not
recorded: rows of labs that pass packs on, normal labs, researches of 15, 30 and 45 seconds, an arm that waits at
an empty source when a level ends, circuits that choose between researches, a clock at spoiled packs, several labs on one clock.

## Reading and recording

`recordings/` keeps the logs as zstd (`<run>.json.zst`), and `recordings.test.ts` checks the tables and rules above on them without
Factorio. A game run writes a new log with `LABS_CAPTURE_DIR`, an empty directory:

```bash
LABS_CAPTURE_DIR=.scratch/labs \
  npm run test:game -- tests/game/mechanics/labs/labs.game.test.ts
```

Copy `<run>/<run>.json.zst` from the capture into `recordings/` to replace a log.
