# Splitter without priority

What a splitter with both priorities "none" does when an output is blocked or two inputs compete: which output a stack
goes to, and which input goes first. Recorded in Factorio 2.1.24 with turbo belts and stacks of 4. The simulator does not
have this rule yet and refuses such a splitter. [reference.ts](reference.ts) has the rule for these tests only.

It also has the rule for a splitter with priorities whose output with the priority is shut:
[when the front stack goes to the other output](#with-priorities-the-output-with-the-priority-is-shut).

The movement, the positions and the splitter with priorities are in the [belt join family](../belt-join/README.md), whose
probe and helpers this family uses.

## The rule

Each lane has two memories of its own: an output and an input.

1. **Output.** The lane tries the remembered output first, then the other. After a stack it remembers the output that the
   stack did not go to. So a stack to the first choice switches the memory, and a stack to the second leaves it.
2. **Input.** The head of the remembered input goes first. After each stack the lane remembers the input that did not hand
   it over. When both hand over in one tick, the order is as before.
3. **Room.** A head goes to its own spot on the output line, or 64 behind the stack ahead if that is further upstream. It
   goes over only when that spot is on the output line (127 at most). With priorities, a head of the input with the
   priority can go to the far upstream spot (127) instead. Without them no head does.
4. **Start.** The first output is the right one, the first input the left one, as the splitter faces.

Within a tick `reference.ts` moves the outputs and the lines after them first, then the first input, then the other. A head
that no output takes waits at 0 on its input line. An output with no belt behind it is a line of 128 that lets
nothing out: it takes two stacks a lane, at 0 and 64, and then counts as blocked.

## How far it is checked

The rule was fixed after a first run of 22 copies and has not changed since. Two later runs recorded 40 held-out copies,
their rows predicted before the game:

| Held-out copies | |
| --- | --- |
| Agree: every stack has the rule's line, position and number in every tick | 33 |
| Fail: a stack makes another choice at a splitter than the rule, given the stacks that the recording shows there | 0 |
| Not decided: every choice is the rule's, but the rows first differ before the splitter | 7 |

**A few choices do not follow the rule.** Where two splitters feed the same belts from the sides, 1 of 6,157 choices in the
second run and 3 of 2,400 in the third are not the rule's; one of the 3 is the second run's choice recorded again. Each is in
the tick in which an output starts to move again ([below](#two-splitters-that-feed-the-same-belts-from-the-sides)). The rule is
not changed for them.

### Limits

- Not recorded: "none" for only one of the priorities, filters, belts slower than turbo, stacks of fewer than 4.
- A head's *phase* is its position on the splitter's input line modulo 32, the length of a step. Phases other than 0, 2, 6,
  10, 18 and 26 were not recorded with an output shut.
- Where an output goes onto another belt from the side and starts to move again, the order in which the game moves the
  splitter and that output is not known.
- **The step before the splitter.** A stack can come onto the splitter's input line one step (32) further on than the rule has
  it, before the splitter chooses anything. This was seen in three copies, 184 and 340 ticks after the build. Its cause is not
  known, and it can come in any recording.
- When a belt is full and stands, the game puts a stack at 255, whatever spot the script asks for.

## With priorities: the output with the priority is shut

The shut output is full. When does the front stack of an input go to the other output? Often it waits. The simulator follows
the rule, with [some limits](#what-the-simulator-does). The rule here is for an empty other input;
[what a stack on the other input does](#turns-underground-belts-side-belts-and-the-other-input) comes after it.

**The rule.** The front stack goes when the next stack is 64 behind it, or when no other stack is on the belts before the
splitter. Until then it runs up to 0 and stands. The stacks behind it close up to 64, the nearest gap first, and all of this
takes from the one step of 32 that the lane has in a tick. If a part of the step is left when every gap is closed, the front
stack goes in the same tick, and all stacks go on by that part.

As a sum: take the front stack's distance to 0, and add for each gap behind it the part beyond 64. The front stack goes in
this tick when the sum is below 32. It then lands at 45 plus the sum on the other output. With one stack behind a front stack
that stands at 0, it goes from a distance of 95, and at 96 it waits one tick more.
When the next stack is 64 behind already, later gaps do
not count: the front stack goes and lands at 45 plus its own distance to 0.

**All belts before the splitter count,** until some time after a
[side load or an inserter's drop](#side-loads-drops-and-an-output-that-still-moves). A front stack stood for 64 ticks and waited for a stack that was eight belts away.
A stack that has not come onto the first belt yet does not count.

**How far it is checked.** One game of 12 copies of 900 ticks (Factorio 2.1.24, 2026-12-24), beside two copies of the belt join
family that equal their committed recordings. The rule, eight others and the rows of each were stored before the game. All nine
gave every row of the 18 recordings of splitters with priorities that existed.

| Rule | 8 held-out copies | 4 other copies |
| --- | --- | --- |
| The rule above | all agree | all agree |
| It counts only the input line and the belt before it | 8 differ | 2 differ |
| It goes also when the sum is exactly 32 | 3 differ | 4 differ |
| It counts only the first two gaps | 8 differ | 4 differ |
| Only a front stack that stands at 0 goes before the next one is 64 behind it | 6 differ | 4 differ |
| Only the last two stacks go early (all belts, or only the belt before) | 8 differ | 4 differ |
| The last two go once they are at most 96 apart (all belts, or only the belt before) | 8 differ | 4 differ |

The [copies](shut-priority-cases.ts) have two to eight stacks in a group, both inputs, and distances from 64 to 2250. The held-out copies
draw their groups from seeds and have two pairs of priorities. In the 12 copies 719 stacks went to the other output: 431
with the next one 64 behind, 169 with none behind, and 119 because the stacks behind had closed up in that tick.
[shut-priority-recordings/](shut-priority-recordings) has the four other copies and four of the held-out ones, and
[shut-priority.test.ts](shut-priority.test.ts) replays them.

**Not recorded:**

- slower belts, a belt with a circuit connection or another splitter before the splitter. Whether they stop the count is not known.
- inserters that take stacks from the belts before the splitter
- filters, and stacks of fewer than 4

### Turns, underground belts, side belts and the other input

A second game of 26 copies of 1,200 ticks (Factorio 2.1.24, 2026-12-24), beside the same two control copies, which are
equal again. The rule, 26 others and the rows of each were stored before the game, and all of them gave every row of the
26 recordings of splitters with priorities that existed. The [copies](shut-priority-shape-cases.ts) have one shape each.
Two more have the belts before the left input of the sample `automation-240`: a left turn, three right turns and an
underground belt.

| Before the splitter | Does it stop the count? | Held-out copies that agree with the rule | Other copies |
| --- | --- | --- | --- |
| A turn, left or right, inner and outer lane | no | 4 of 4 | 2 of 2 |
| An underground belt with 3 hidden tiles; stacks in the hidden part count | no | 4 of 4 | 2 of 2 |
| The belts of `automation-240`, with the other input empty or fed | no | 2 of 2 | |
| Straight belts, both inputs fed | no | 4 of 4 | 2 of 2 |
| A side belt onto one lane | at first no, later yes | 0 of 4, with a measured cut 4 of 4 | 0 of 2, with a measured cut 2 of 2 |

**The other input.** Add two distances: from the front stack of the other input to the downstream edge of that input line,
and from the last stack on the shut output to the output's upstream edge. When the sum is at most 96, the waiting stack
goes at once. So with the last stack at the far upstream spot (127) a stack on the other input frees it from 95, and with
the last stack at 64 from 32. Otherwise a stack on the other input changes nothing. In the 7 copies with both inputs fed,
192 stacks went to the other output while the sum was at most 96.

| Other rule for a stack on the other input | Copies that differ, of 7 |
| --- | --- |
| It changes nothing | 7 |
| It frees the waiting stack wherever it is, or as soon as it is on the splitter's input line | 7 |
| It frees it only when it stands at 0, or from 32 | 7 |
| It frees it from 95, whatever the shut output holds | 4 |
| The sum of 96, but only for the input with the priority, or only for the other one | 6 and 7 |

**A side belt.** Stacks still on the side belt never count. The lane beside the one with the side load follows the rule in
every tick of all six copies. So does the lane with the side load at first, also after stacks have come onto it from the
side. From some tick on it follows the rule only with a cut, which the next section describes. With that cut
(`SIDE_BELT_CUTS` in [shut-priority-shape-cases.ts](shut-priority-shape-cases.ts)) the rule gives every row of the six
copies. Ten copies of this game are kept, two of them with a side belt.

### Side loads, drops and an output that still moves

A third game of 34 copies (Factorio 2.1.24, 2026-12-24): 24 of 1,200 ticks with a side belt or an inserter, 10 of 700 ticks
with an output that still moves. The two control copies are equal again. The rule, 21 others and the rows of each were stored
before the game. The [copies](side-load-cases.ts) have 13 known shapes and 21 held-out ones that are drawn from seeds.

**The cut.** Some time after the first stack comes onto a lane from the side, or from an inserter, the stacks far from the
splitter stop to count on that lane:

- Only the stacks between the splitter and the cut count and close up.
- With none there, a front stack that has no room waits at 0, however long the belts stay empty. When the next stack is
  past the cut, the rule above applies again. So as the only one there, that stack frees the front stack from a distance of 95.
- **The place.** After a side load the cut is one belt nearer to the splitter than the tile that takes the side load. When
  the lane next to that tile is the inner lane of a turn and a straight belt follows, it is one belt further. After an
  inserter's drop it is two belts nearer than the tile. Other forms, such as undergrounds, two turns in a
  row or drops close together, can have the cut at another place, see [what the simulator does](#what-the-simulator-does).
- **No cut** came with a side load onto the last belt before the splitter, nor with a drop one belt before it. All belts
  keep counting there.
- **The tick** is another one in each copy: at most 78 ticks after the first side load or drop in one, at least 567 in
  another. More side loads on the same tile do not change it. There is no rule for it here: the ticks are measured, copy by copy.
- A later side load nearer to the splitter brings a second cut, nearer too.
- No lane was seen to go back to the longer count. `side-load-drawn-2` has one side load, at tick 312, and its cut by
  tick 405. All belts do not count again there up to tick 1169.

So for a splitter that runs for a long time, count only the stacks up to the cut.

| Between the splitter's input line and the tile | Copies | Cut, from the downstream edge of the input line |
| --- | --- | --- |
| Side load, no belt | 2 | none |
| Side load, 1 belt | 3 | 179, the upstream edge of the input line |
| Side load, 2 belts | 2 | 435 |
| Side load, 3 belts | 5, and the 6 of the second game | 691 |
| Side load, 5 belts | 1 | 1203 |
| Side load, 2 or 3 belts and the inner lane of a turn | 1 and 1 | 435 and 691 |
| Side load, 2 belts and the outer lane of a turn | 2 | 691 |
| Side load, 5 belts, then another with 2 or 3 belts | 1 and 1 | 1203, then 435 or 691 |
| Drop, 1 belt | 2 | none |
| Drop, 3 belts | 2 | 435 |
| Drop, 4 belts | 1 | 691 |

`SIDE_LOAD_CUTS` in [side-load-cases.ts](side-load-cases.ts) has the ticks for each copy, as the earliest and the latest that
give its rows. In 16 of the 20 copies with a cut the rows are others with the cut one line nearer or further, at each of nine
ticks 30 apart. In the other four the stacks do not tell two of the lines apart.

**An output that still moves.** A front stack is refused there when it has no room, as on a full output:

- The input with the priority is refused only by a stack at the far upstream spot (127) of the output. The rule is then the
  same as for a shut output. On an output that drains, that stack stood in every tick in which it refused one, less than 64
  behind the stack ahead of it.
- The input without the priority is refused already while the last stack is too near. While that last stack is more than 64
  behind the one ahead of it, the front stack waits, also with the next one 64 behind it or with none behind it. There are
  35 such lane-ticks, and 11 of them tell this from the rule for a shut output. Once the two are 64 apart or less, the rule is the
  same as for a shut output.
- Not recorded: such a wait while a stack on the other input is near enough to free it (the sum of 96 above).

**How far it is checked.** The rows stored before the game, against the game's:

| | Agree | Fail | Not decided |
| --- | --- | --- | --- |
| 21 held-out copies | 13 | 2 | 6 |
| 13 other copies | 12 | 0 | 1 |

"Not decided" is a copy that first differs away from a choice at the splitter: a stack is one step further on or back where
two belts join, or on the output with the priority. The two copies that fail (`moving-slow-both-inputs-drawn-1` and `-2`) differ in
a tick in which the output starts to move again. The splitter chooses there as if the output still stood, which is
*input-first* of the [two orders](#two-splitters-that-feed-the-same-belts-from-the-sides) below.

After the game, each tick was worked out once more from the game's rows of the tick before. The rule then has no wrong choice
in any copy when an output that starts to move again may have either order. There are 158 such lane-ticks: 74 follow only
output-first, 55 only input-first, 29 both and none neither. All are where the output goes onto another belt from the side.
In two copies a lane changes from one order to the other during the run.
Each other rule has wrong choices in both orders:

| Other rule | Held-out copies with a wrong choice | Other copies |
| --- | --- | --- |
| No cut | 12 of 14 | 8 of 10 |
| The cut is at the tile itself | 13 of 14 | 10 of 10 |
| The cut is always one line nearer than the tile, also for a drop and at a turn's inner lane | 5 of 14 | 4 of 10 |
| A second side load nearer to the splitter changes nothing | 1 of 14 | 1 of 10 |
| All belts count again 300 ticks after the cut | 12 of 14 | 8 of 10 |
| A drop never cuts | 2 of 14 | 1 of 10 |
| An output that still moves is like a shut one for both inputs | 3 of 21 | 2 of 13 |
| An output that still moves sends the front stack to the other output at once | 7 of 21 | 2 of 13 |
| No front stack goes to the other output while the output with the priority still drains | 7 of 21 | 3 of 13 |

Twelve of the copies are kept in [side-load-recordings/](side-load-recordings), and [side-load.test.ts](side-load.test.ts)
replays them with the measured cuts.

### What the simulator does

The simulator has the rule with the lasting cut, in the [join model](../../../../src/entities/belt/join/join-model.ts) and in the
core. [simulator.test.ts](simulator.test.ts) replays 30 of the kept copies with side loads, drops, turns and shut outputs through
the simulator: from the build, and from the game's stacks once the lane is cut. It names the first difference of each copy that
has one. The core replays the same copies from `core-fixture.json.zst`, with and without skipped ticks.

What is not measured, or not the same as in the game:

- The simulator has the cut from the start. The game makes it later, within 948 ticks of the build in these copies. Eight copies
  differ before that.
- A drop with two belts between its tile and the splitter's input line cuts at 179, the upstream edge of that line. The run
  `paths-turbo` of the [drop timing recordings](../belt-drop-timing/README.md) shows this. A drop with no belt between makes
  no cut. This is not recorded.
- An output that starts to move again always moves before the splitter chooses. The game also has the other order.
  `moving-slow-both-inputs-drawn-2` differs for this reason.
- At an output that still moves, a front stack of the input without the priority waits also when a stack on the other input is
  near enough to free it. This is not recorded.
- Stacks before another splitter upstream do not count. This is not recorded.
- A lane that is cut stays cut. The game can make it one line again. In the runs `bends-turbo` and `ends-turbo` of the
  [drop timing recordings](../belt-drop-timing/README.md) 33 lanes whose last drop is in the log were one line again, each
  3,002 ticks or more after that drop. Lanes on which the drops or the side belt's stacks went on stayed cut. What makes the
  game join a lane is not known.
- A stretch that a config states as one long line counts as straight belts. The config does not say where its turns and
  undergrounds lie, so the simulator's cut can lie at another place than the game's.
- In these forms the simulator makes the cut at another place than the game. The game's places are from the drop timing
  recordings. Nearly all of those lanes have no splitter, so this takes for granted that a splitter does not move the cut.
  Only forms in the recordings were compared, so others can differ too. [cut-places.test.ts](cut-places.test.ts) checks both
  places.

  | Form | The game's cut | The simulator's cut |
  | --- | --- | --- |
  | A drop on the outer lane of a turn, and the next belt is a turn with this lane inside | three belts nearer to the splitter than the drop's tile (16 lanes) | two belts nearer |
  | A side load, and a drop on the next belt | one belt nearer than the side load's tile, right behind the drop's tile (19 lanes) | two belts nearer than the drop's tile |
  | A side load and a drop on the same belt | one belt nearer than that tile (69 lanes) | two belts nearer |
  | A drop on an underground entrance, 2 free tiles | at the end of the entrance, before its tunnel (125 lanes; one lane each with 6, 8 and 9 free tiles is the same) | two tiles nearer, in the tunnel |
  | A drop on an underground entrance, 1 free tile | behind the exit (1 lane) | before the exit |
  | A drop on an underground entrance, no free tile | behind the belt after the exit (1 lane) | behind the exit |
  | A side load onto an underground entrance, 1 to 4 or 7 free tiles | at the end of the entrance, before its tunnel (7 lanes) | one tile nearer, in the tunnel |
  | A side load onto an underground entrance, no free tile | behind the exit (1 lane) | before the exit |
  | A side load, then a turn with this lane inside, then a turn with this lane outside | between the two turns (2 lanes) | behind the second turn |
  | A side load, then a straight belt, then a turn with this lane inside, then a straight belt | behind the turn (1 lane) | before the turn |
  | A drop, then a straight belt, then a turn with this lane inside, then a straight belt | behind that last belt (1 lane) | behind the turn |
  | A drop, then a left and a right turn in either order, then an underground entrance | at the end of the entrance, before its tunnel (5 lanes; in two of them a side load also joins at that entrance) | behind the second turn; with that side load, one tile nearer than the entrance, in the tunnel |
  | Two drops, on neighbouring belts or with one belt between | two belts nearer than the drop further from the splitter (3 lanes and 2 lanes) | two belts nearer than the other drop |
  | A drop, then an underground entrance with 3 free tiles | at the end of the entrance, before its tunnel (4 lanes) | one tile nearer, in the tunnel |
  | A drop, then an underground entrance with 1 free tile | at the end of the tunnel, before the exit (1 lane) | in the tunnel |

  A drop on a straight belt right before the inner lane of a turn is recorded only with the outer lane of a second turn and
  an underground entrance behind it. With straight belts behind it, it is not recorded.

## Run it again

The offline tests run in `npm test`: [recordings.test.ts](recordings.test.ts) replays each recording once against the rule and
names every difference. For the crossed feeds it compares each splitter's choices. The game tests are outside CI: run them
again only when the Factorio version changes. They need Factorio and the harness save ([game guide](../../README.md)). From
`clock-generator/`:

```bash
# offline: the rule against the recordings
npm test -- tests/game/mechanics/splitter
# write the file again that gives the core these copies
SPLITTER_CORE_FIXTURE_WRITE=1 npm test -- tests/game/mechanics/splitter/simulator.test.ts
# record the first, the second and the third run
SPLITTER_CAPTURE_DIR=.scratch/splitter/run-01 npm run test:game -- tests/game/mechanics/splitter/splitter.game.test.ts
SPLITTER_CAPTURE_DIR=.scratch/splitter/run-02 npm run test:game -- tests/game/mechanics/splitter/held-out.game.test.ts
SPLITTER_CAPTURE_DIR=.scratch/splitter/run-03 npm run test:game -- tests/game/mechanics/splitter/every-phase.game.test.ts
# record the splitter with priorities whose output with the priority is shut, then the side loads, the drops and the output that still moves
SPLITTER_CAPTURE_DIR=.scratch/splitter/shut-priority npm run test:game -- tests/game/mechanics/splitter/shut-priority.game.test.ts
SPLITTER_CAPTURE_DIR=.scratch/splitter/side-load npm run test:game -- tests/game/mechanics/splitter/side-load.game.test.ts
```

A game run writes its recordings and comparison.json, with every difference from the rule. `recordings/` has all copies of
the first run, 32 of the 38 of the second and 14 of the 16 of the third ([second-run.ts](second-run.ts) and
[third-run.ts](third-run.ts) name those left out). [recording.ts](recording.ts) reads a file and replays the rule on it,
and [judge.ts](judge.ts) gives a copy its verdict.

The counts below were made with the recordings on the day of each run. The offline tests check the differences from the rule and
one recording against each other rule. The game tests of the second and third runs write the choices, landings and verdicts to
comparison.json again, and the third also the refusals by phase and the two orders.

## The three runs

Each run is one game, with four copies of the belt join family as controls. In every run all 4 controls equal their committed
recordings in every tick. The rule and the predicted rows were stored before each run's game, and for the second and
third runs the judge too. Before the first and the second run a smoke run of three copies and the controls came first and
changed nothing.

### First run: 22 copies that could still correct the rule

[Copies](cases.ts): one or both inputs, full or half-full, each output free, shut, shut in the run or with no belt behind it. The
rule had left the first input open; this run gave it.

- **20 of 22 agree** in every tick. The inserts that found no room are the predicted ones in these 20 too.
- **`two-into-two-half-full` and `two-into-left-full` differ from tick 184**, each by the step before the splitter: the first
  stack on lane 2 of the right input is at 146, where the rule has 178. With that one step (`EXTRA_STEPS` in
  [cases.ts](cases.ts), written after the run) the rule gives every later row of both. The tests allow for these two steps and
  no other difference. Both copies were recorded again in the second run, from tick 120 and from tick 300, and the step is in
  none of the four.

The rows of this run refute each other rule in `reference.ts`:

| Part of the rule | A rule the rows refute | Refuted by |
| --- | --- | --- |
| Output memory | one output always first | all 22 copies |
| Output memory | switches after every stack | `shut-left-fed-left`, `shut-left-fed-right`, `shut-right-fed-both`, `shut-left-in-the-run` |
| Input memory | one input always first | both `shut-*-fed-both`, both `shut-*-in-the-run`, both `two-into-*-full` |
| A memory for each lane | both lanes share them | 17 of the 18 copies with both lanes fed (all except `two-into-two-full`) |
| Room | the first input's head goes to the far upstream spot | both `shut-*-fed-both`, both `shut-*-in-the-run`, the four `two-into-left-*` and `two-into-right-*` |
| Room | both inputs' heads go to the far upstream spot | the same 8 and the four `shut-*` fed from one input |
| First output | left | all 22 copies |
| First input | right | the 6 copies of the input memory, `two-into-two-full`, `two-into-two-half-full` |

### Second run: 28 held-out copies

[Copies](held-out-cases.ts), with six crossed feeds and the two copies above beside them.

| Held-out copies | Agree | Not decided |
| --- | --- | --- |
| Facing west: both outputs free, each output shut, two into one | 4 | 0 |
| Facing north and south: both outputs free, the left one shut | 3 | 1 (`south-free`) |
| Stacks put on at 247, 239 and 231, each output shut | 0 | 6 (`spot-*`) |
| One lane full and one a quarter full, each output shut | 4 | 0 |
| An output shut twice and opened twice, fed from one input and from both | 4 | 0 |
| One stack from one input, then both inputs full, one output shut | 2 | 0 |
| Two splitters in a row, an output of the second one shut, full and half-full | 4 | 0 |

- **`south-free`** has the step before the splitter, at tick 340. With that step the rule gives every row.
- **The six `spot-*` copies** did not test what was planned: the full belt stood, so the stacks were put on at 255. With each
  stack put on where it is first seen, the rule gives every row.
- These replays were made after the run. The verdicts stay "not decided".
- The rows refute the other first output and the other first input in all four directions. In each copy at least three of the
  other rules in `reference.ts` give wrong choices.

### Third run: 12 held-out copies in other phases

[Copies](every-phase-cases.ts), with four crossed feeds beside them. The streams are thin, so that no stack stands before the
splitter and no insert is refused. One output is shut from the build and opens at 1000.

| Held-out copies, each with the left and with the right output shut | Phases | Agree |
| --- | --- | --- |
| One input half-full, put on at 247, 239 or 231 | 10, 2 or 26 | 6 of 6 |
| Both inputs a quarter full, put on at 247 and 231 | 10 and 26 | 2 of 2 |
| Both inputs a quarter full, put on at 239 and 255 | 2 and 18 | 2 of 2 |
| Both inputs a quarter full, put on at 231 and 243 | 26 and 6 | 2 of 2 |

In each copy the remembered output is refused at least 84 times in each of its phases, and at least four of the other rules
give other rows. How often a stack went to the other output than the remembered one, over all copies of each run:

| Phase | 0 | 2 | 6 | 10 | 18 | 26 |
| --- | --- | --- | --- | --- | --- | --- |
| First run | 1,576 | 0 | 0 | 0 | 1,080 | 0 |
| Second run | 5,499 | 10 | 0 | 10 | 2,093 | 2 |
| Third run | 0 | 512 | 172 | 514 | 745 | 694 |

## Two splitters that feed the same belts from the sides

In these crossed feeds two splitters face each other. Each one's outputs go from the side onto a belt that heads north and one
that heads south. Only each splitter's choices are judged, not every row.

The second run had six such copies, full and half-full: both belts free, the one that heads north shut, or shut at 400 and
opened at 650. The third run opened the half-full copy at 650, 651, 652 and 653.

**What differs.** In `crossed-half-full-shut-and-opened`, tick 654, the shut output has stacks at 0 and 64 in the tick before and
one at 32 in this one, the first tick in which it moves again. The rule sends the head there, to 96. The game sends it to the
other output, to 63. The next stack and all later choices are the rule's.

**Two orders.** [order.ts](order.ts) compares two orders for a choice at an output whose nearest stack stood in the tick before
and moves in this one. *Output-first* is the rule's: the output moves, then the input tries it. *Input-first* is a guess from the
second run: the output has room only if it had room a tick before.

| Copy | Tick | Head at | Follows |
| --- | --- | --- | --- |
| opened at 650 (as in the second run) | 654 | 18 | input-first |
| opened at 650 (as in the second run) | 677 | 18 | output-first |
| opened at 651 | 653 | 18 | input-first |
| opened at 652 | no such choice | | |
| opened at 653 | 682 | 18 | input-first |
| second run: `crossed-full-shut`, two choices | 974 | 0 | output-first |
| second run: `crossed-full-shut-and-opened`, two choices | 652, 654 | 0 | output-first |

Neither order gives all of them, and no choice follows neither. The choices that are not the rule's are those that follow
input-first. What decides the order is not known. It was seen only where the output goes onto another belt from the side,
also with [priorities](#side-loads-drops-and-an-output-that-still-moves).

**Landings from the side.** The join model, given each tick's recorded stacks of the second run, differs from the game on 30
of 4,643 landings. 26 are one step (32) further on: the first landings on an empty lane, and one at tick 452 in both half-full
copies with a shut belt. 4 are at 187 where the model has 192. Which stack is a step further on is not always the same when
the same copy is recorded in another game.
