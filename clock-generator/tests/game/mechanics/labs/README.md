# Labs

What an inserter brings to a lab or to a biolab full of beacons, how the biolab uses its science packs, and what both do when a level
of a research ends or the research changes. Every value below is read from the rows of a recording.

`labs.game.test.ts` runs nine game runs and `clock-by-pack.game.test.ts` one more (see [cases.ts](cases.ts)). [probe.lua](probe.lua) sets up many small builds side by side:
one legendary biolab with four legendary productivity modules 3, 16, 14 or no legendary beacons with two legendary speed
modules 3 each, one legendary stack inserter, and a chest or a turbo belt with red science packs, or agricultural ones in the two runs with packs that spoil. The runs `rows`, `normal-labs` and `clock-by-pack` have their own builds, described below. The other packs lie in the lab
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
| `spoiling` | 6,000 | agricultural packs of 100 to 10% freshness: how long they last, the limit, mixing, and packs that spoil completely |
| `spoiled-hand` | 1,200 | hands that turn to spoilage, a lab whose trash is full, and an inserter that clears it |
| `rows` | 12,000 | 84 rows of 3, 6 and 10 labs in which inserters pass packs on, and 8 single labs that an inserter empties |
| `normal-labs` | 6,000 | the count at which a hand starts at 55 labs and biolabs of 28 speeds, at researches of 15 to 120 seconds and without one, and 7 labs with a kind of pack that is missing or not used |
| `clock-by-pack` | 36,000 | 15 biolabs that get all 12 kinds from one inserter each, 14 of them on a clock that follows the packs of the research |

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

## The formula of the limit

The highest count at which a new hand starts is 1.166 x speed / seconds of the research, rounded up, at least 1 and at most 99. Without a research it is the
one of 30 seconds. That held in all 55 builds of the run `normal-labs`, for hands of 16 and of 1 where both were recorded:

| Lab | Speed | 15 s | 30 s | 45 s | 60 s | 120 s | No research |
| --- | --- | --- | --- | --- | --- | --- | --- |
| lab | 1 | 1 | 1 | 1 | 1 | 1 | 1 |
| lab with all speed research | 3.5 | 1 | 1 | 1 | 1 | 1 | 1 |
| the same with 12 legendary beacons and two productivity modules | 78.2 | 7 | 4 | 3 | 2 | 1 | 4 |

To find the steps, the bonus of a force gives a lab and a legendary biolab beside it a speed 0.02% below and 0.02% above a step:

| Research | Lab, speed at the step | Below, above | Biolab, speed at the step | Below, above |
| --- | --- | --- | --- | --- |
| 15 s | 51.46 | 4, 5 | 257.3 | 20, 21 |
| 30 s | 77.19 | 3, 4 | 385.9 | 15, 16 |
| 45 s | 77.19 | 2, 3 | 385.9 | 10, 11 |
| 60 s | 360.2 | 7, 8 | 1,801 | 35, 36 |
| 120 s | 514.6 | 5, 6 | 2,573 | 25, 26 |
| none | 154.4 | 6, 7 | 771.9 | 30, 31 |

- With the step at 98 below, these pairs put the factor between 1.16588 and 1.16612, which rules out 7/6. The speed alone counts: a lab uses twice
  as many packs as a biolab of the same speed, and both follow the same formula.
- At 15 seconds and speeds of 1,260.6, 1,260.8 and 1,273.7 a hand starts at 98, 99 and 99, and at a speed for which the formula gives 150 it starts at 99 as well, at a lab and
  a biolab. So the limit stops at 100, and a hand starts below it.
- A value of the formula that is exactly a whole number was not recorded.

**Packs the research does not use, and a missing kind.** Four kinds came to a lab in a 60 second research, one of them military packs, which that research does not use. The
fifth kind, production packs, never came or ran out.

- A lab that lacks one kind stands, and the inserters still bring every other kind, the unused one too, up to the same limit: hands of 1 started at 0 to 4 packs and the
  count stayed at 5 (0 to 18 and 19 at a biolab), and one hand of 16 went into an empty lab.
- In a lab at work the unused packs come in the same way and then stay there, while the inserter goes on with red science.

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

## A clock for all 12 kinds

A biolab at speed 444.5 with 16 beacons and 12 stack inserters with a hand of 16, one for each kind, each from its own full turbo belt. The packs are fresh
and normal, and agricultural ones age as in a normal game. The clock has a position for each kind that moves only while the research uses the kind, and it moves twice as fast at
60 seconds as at 120. So a kind that comes back into use goes on where it stopped. It takes five combinators and one constant combinator, all within the reach of a user's wires:

| Part | Setting | Reads |
| --- | --- | --- |
| the biolab | reads the packs of the current research | |
| constant combinator | 889 for each kind, 2,667 for agricultural packs | |
| decider | each kind with a signal above 0 gives its number from the constant combinator | the biolab on red, the constant combinator on green |
| decider | the same, only while the signal has no promethium packs. This makes the step twice as large in the 60 second researches used here | the same |
| arithmetic | each % 460,800 | both deciders on green, its own output on red |
| arithmetic | each x -20 | both deciders on green |
| decider | each below 0 gives 1 | the positions on red, the line above on green |

An inserter is enabled while the signal of its own pack is above 0. A hand of 16 lasts 230400 / 889 ticks at 60 seconds, and a position goes round once in exactly that time, so the
clock is neither fast nor slow. Agricultural packs go round three times a hand, since they last for less time as they age.

**The biolab as a sensor.** It gives every pack of the research with count 1, and nothing without a research. The signal is there in the first row that shows a research from the
queue, and one row later when a circuit set the research. After a level is finished and a decider sets the next one, it is empty for 3 rows.

**The windows** are 20 ticks long at 60 and at 120 seconds, the first one of a kind 19. When the research changes to one that does not use a kind, the signal of that kind ends 4 rows after the change and its
inserter is off in the fifth, also in the middle of a window. A window that opened for 2 ticks after such a change left 8 packs in the hand until the next use.

Ticks without packs from an empty lab: 12 before the first hands arrive and none after them, at 60 seconds with 4, 5, 6, 7 and 8 kinds over 6,000 ticks, at 120 seconds over 8,000, and over
twelve ends of a level at 60 and 120 seconds, queued by hand and set by a decider. A bonus of 100% to research productivity changed nothing about the packs.

Ten researches in a row, with four changes to 120 seconds, four back to 60 and one between two of 60:

| Lab | Ticks without packs in each research |
| --- | --- |
| a position for each kind, from empty | 12, 12, 5, 0, 4, 0, 0, 5, 0, 0 |
| one position for all kinds, from empty | 12, 0, 0, 0, 0, 1,778, 144, 64, 1,945, 60 |
| a position for each kind, 7 to 24 packs of each kind in the lab at the start | 798, 1,821, 949, 1,934, 199, 1,768, 147, 0, 1,989, 39 |
| inserters always enabled, from empty | 0 in all ten |

- With a position for each kind, the two 12s are the first use of kinds. The 4 and the 5s come within 270 ticks of a change to a research of 60 seconds, at kinds that were used before:
  their next hand came a few ticks after the lab had used up their last pack.
- **There is almost no margin.** The lab often has less than a tenth of a pack left when the next hand goes in.
- With one position for all kinds, kinds that a research did not use are out of step afterwards, and two of the four researches at 120 seconds ran short again and again until the research changed.
- **A lab that held packs before it got the clock goes on running short.** That held in every research at 120 seconds and in some at 60. A hand starts only at 5 packs or fewer at 120 seconds. When a kind holds more in its window, no hand
  comes and the lab stands until the next window. The other positions move on meanwhile, so other kinds miss their windows next. In a calculation with the rules above, two windows a hand
  for every kind stop this after one gap of 44 ticks. That is not recorded.

## Packs that spoil

An agricultural pack spoils in an hour, 216,000 ticks. Its freshness in an update is the time it has left divided by that.

**A pack lasts for its freshness.** The update that takes a pack adds the freshness of that update to the bar, not a whole pack. The use, the speed
of the lab and the progress in a tick are those of fresh packs while packs last. So a pack gives research in proportion to its freshness, and lasts
16.198 ticks times its freshness at 60 seconds and 32.396 times at 120. In the recording, 200 packs that age on the way:

| Freshness at the start | Ticks a pack, 60 s | Ticks a pack, 120 s |
| --- | --- | --- |
| 100% | 16.08 | 31.95 |
| 95% | 15.27 | 30.32 |
| 90% | 14.47 | 28.72 |
| 80% | 12.86 | 25.53 |
| 50% | 8.04 | 15.95 |
| 10% | 1.60 | 3.19 |

- The freshness is fixed when the lab starts a pack. The started one does not age, and nothing that happens to the packs behind it changes it.
- When one pack does not cover the use, the lab takes several in an update, up to 135 here, and keeps its speed. So 200 packs with 100
  ticks left were used up in 2 updates (3 at 120 seconds), and none spoiled in a lab at work.

**The limit does not know the freshness.** At 100, 80 and 50% a new hand starts at 9 packs at 60 seconds and at 5 at 120, from a chest and from a belt. A hand of
16 then lasts for less time: 259, 207 and 130 ticks from the first hand to the second at 60 seconds, and 516, 413 and 258 at 120.

**Packs in a lab are one stack.** A hand that goes in gives the stack the mean freshness of all its packs, rounded down to a tick (one of 97 hands gave one tick less): 9 packs of 50% and 16 fresh ones
became 25 that spoil at tick 177,120 instead of 108,000 and 216,000.

**Packs that spoil** in a lab go to its trash in that update, and a new hand starts in the next one. The trash holds 200 spoilage.

| Case | Trash with room | Full trash |
| --- | --- | --- |
| packs spoil in the lab | the slot is free, the next hand comes | the rest stays in the slot of the pack and no hand comes |
| the hand spoils on its way from a chest | it goes into the trash, the next hand comes | the arm keeps it over the lab, for as long as the trash is full |
| the hand spoils while it waits over a belt for more packs | it swings to the lab and goes into the trash | the same as above |

Nothing empties the trash by itself. A bulk inserter with a filter on spoilage, from the lab into a chest, took first the 60 in the slot and then the 200 in the
trash, and the next hand of packs came by itself. Without a filter the inserter also took good packs of every kind out of the lab, 1,234 in 900 ticks,
and came to the spoilage only after the kinds in the slots behind it.

## Rows of labs that pass packs on

The labs stand one tile apart. A stack inserter fills lab 1 from a full belt, and one between each two labs takes from the left one. Every row
starts once empty and once with one pack over the limit in each lab, so that all ask for a hand at the same time. Packs that are not under test lie in the labs from the start.

| Labs | Speed | A hand starts at, 60 s | 120 s |
| --- | --- | --- | --- |
| biolab, the speed of 16 beacons from the bonus of the force, since a row has no room for so many | 444.5 | 9 | 5 |
| biolab with the 10 beacons a row has room for | 352.84 | 7 | 4 |
| legendary lab, two productivity modules, 6 beacons | 140.07 | 3 | 2 |
| lab without modules or beacons | 3.5 | 1 | |

**What an inserter takes out of a lab**

- Every whole pack, down to none, with a research and without one, into a chest and into another lab. The lab keeps only its started pack.
- It waits over the lab until its hand is full. All 71,376 hands between labs went in full.
- Into the next lab a hand starts at the same count as from a belt (the table above).
- Of the kinds the next lab lacks, the one in the last slot goes first: promethium first, automation last. That held in all 4,450 hands of the rows with a choice. Which kind
  the next lab has fewest of does not matter. Kinds that the research does not use are passed on as well.
- An inserter that holds a part of a hand of one kind waits for more of it and brings no other kind. In one build two labs stood still while the first one
  held 12 automation, logistic and chemical packs, because the inserter waited for 4 more production packs.

**Which lab runs short.** With hands of 16 it is not the last lab: every inserter empties the lab before it. In a filled row of 3 fast biolabs at 60 seconds,
the inserter behind lab 1 took its last 9 packs at tick 1,054, and lab 1 stood in 8 ticks before its next hands came. With hands of 1 the first labs get
what the belt inserter brings, one pack in 8 ticks, and the last ones get nothing.

Ticks without packs in 12,000, for each lab after its first pack:

| Row | Labs 1 to 10 |
| --- | --- |
| 444.5, 60 s, one kind, from empty | 68, 76, 80, 59, 33, 28, 29, 19, 10, 0 |
| the same, filled | 159, 230, 250, 242, 346, 365, 365, 231, 127, 0 |
| 140.07, 60 s, one kind, from empty | 264, 382, 590, 647, 690, 742, 653, 482, 33, 0 |
| 3.5, 60 s, one kind, both starts | 0 in every lab |
| 444.5, 60 s, all four kinds, from empty | 1,581, 2,900, 4,477, 5,797, 6,022, 7,106, 7,299, 7,180, 5,632, 1,839 |

In the rows of 3 and 6 labs with hands of 16 and 4 no lab stood in the last 3,000 ticks. That includes four kinds of packs, recorded with 3 labs and hands of 16.

A hand of 16 lasts a lab of speed 3.5 for 16,457 ticks, so its rows show the first hands and not a whole round.

**How long a row may be: calculated, not recorded.** A tick by tick model of the rules above has the same ticks without packs as the recording in 63 of the 84 rows,
and in 83 the same answer to whether any lab stood. In the rows of ten with four kinds it gives some labs less than half as many
or nearly twice as many as recorded, and between 3 and 10 labs with four kinds nothing is recorded. For the 12 kinds it takes one belt inserter for each two kinds. The longest row in which it leaves no lab without packs over
60,000 ticks, after 40,000 ticks to settle:

| Labs | Kinds of packs | Hand of 16 | 4 | 1 |
| --- | --- | --- | --- | --- |
| 444.5 or 352.84 | all 4 at 60 s | 4 | 3 | 1 |
| 140.07 | all 4 at 60 s | 4 | 4 | 1 |
| 444.5, 352.84 or 140.07 | all 12 at 120 s | 2 | 2 | 1 |
| 3.5 | all 4 at 60 s | 25 | 30 or more | 30 or more |

The swings alone would be fast enough for 9 labs of 444.5 with four kinds and hands of 16. The rows are shorter because each inserter empties the lab before it and
then waits there for the rest of a hand.

## Limits of the recordings

Measured conditions: Factorio 2.1.24, a surface with a pressure of 1,000, enough of every pack. In the runs with a clock the probe sets only the counts at the start, the phase of the clock at tick 10, the research and the
progress of a level, and in the long run it refills the kinds of packs that are not under test at tick 12,000. In the run `normal-labs` the probe
sets the counts at the start, the speeds and the technology price, which keeps a short research going; the limits without a research come from counts it sets one after the other. In the run `clock-by-pack` the probe sets the researches, the counts at the start of one lab, and the progress 10 ticks before a level is
finished. The 60 second research with twelve ends starts at level 3, because at level 26 and above a tick adds so little that a level ended up to 4 ticks before the planned one. In the other runs the probe sets the counts, the started
packs and the progress shortly before a level is finished, so when that is and at which count is chosen, and what follows is measured. In the two runs with packs that spoil, the probe sets when a stack
or a hand spoils, puts the packs into the labs, and empties the trash at tick 900 where it was full. The
order in which the labs of a force are updated was seen to turn round from one finished level to the next in some forces; why is not known. Not
recorded: an arm that waits at
an empty source when a level ends, circuits that choose between researches, a clock at spoiled packs, several labs on one clock, two windows a hand for every kind, and
packs of a higher quality that spoil.

## Reading and recording

`recordings/` keeps the logs as zstd (`<run>.json.zst`). `recordings.test.ts` and `clock-by-pack.test.ts` check the tables and rules above on them without
Factorio. A game run writes a new log with `LABS_CAPTURE_DIR`, an empty directory:

```bash
LABS_CAPTURE_DIR=.scratch/labs \
  npm run test:game -- tests/game/mechanics/labs/labs.game.test.ts
```

The run `clock-by-pack` is in `clock-by-pack.game.test.ts`. Copy `<run>/<run>.json.zst` from the capture into `recordings/` to replace a log.
