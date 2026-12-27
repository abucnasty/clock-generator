# Belt drop timing

When each stack of a hand lands on a turbo belt, on which lane and where on it, from each side and end of a straight line and from each
end of an underground pair, with the receiving lane empty, moving with stacks on it, full, or at the end of a line, and for every inserter
kind the engine runs. Seven more runs drop onto lanes that hold other stacks: at underground ends, on bends, around side-loaded tiles,
onto a standing queue, on a bend that runs onto another belt from the side and among stacks closer than a stack's room. One more run drops onto
entrances by the length of their tunnel, alone and with a second inserter on the lane. Recorded in the game at Factorio 2.1.24. The write-up, the tables and what differs from the simulator are in
[docs/belt-drop/](../../../../docs/belt-drop/README.md). The older single-case calibration is in [belt-drop](../belt-drop/README.md)
and the lane choice of a basic and a stack inserter in [belt-drop-lane](../belt-drop-lane/README.md).

`timing.game.test.ts` makes the runs of [cases.ts](cases.ts); [probe.lua](probe.lua) builds every scenario of a run side by side on
the staging save's surface and logs, every tick from two before the chest is filled, the hand, the inserter's status and every stack on
the transport lines of the pieces around the drop (position, count, item, a number for its unique id). Nothing is read from a setting.

| Run | Belt stack | Inserter | Scenarios |
| --- | --- | --- | --- |
| `validation-1` to `-4` | 1 to 4 | legendary stack inserter, hand 16: the calibrated case alone | 1 each |
| `stack-1` to `-4` | 1 to 4 | legendary stack inserter, hand 16: 12 approaches, lane states, directions | 240 each |
| `kinds-1`, `-3`, `-4` | 1, 3, 4 | the five electric prototypes at normal and legendary quality, the save's research | 160 each |
| `landing-turbo` | 1 | legendary stack inserter, hand 16: streams that test where a stack lands | 227 |
| `age-turbo` | 1 | legendary stack inserter, hand 16: underground ends on lines of different age | 257, of which 249 kept |
| `ends-turbo` | 1 | legendary stack inserter, hand 16: streams onto underground ends | 366 |
| `bends-turbo` | 1 | legendary stack inserter, hand 16: bends and side-loaded tiles | 568 |
| `lanes-turbo` | 1 | ten arms (below), the save's research: occupied lanes, standing queues, a bend's outer lane | 502, of which 498 kept |
| `joins-turbo` | 4, two cells 1 | legendary stack and long-handed inserter, one bulk: a bend that runs onto another belt from the side, and stopping straight lines | 50, of which 45 kept |
| `close-turbo` | 4, six cells 2 or 3 | legendary stack inserter: stacks closer than a stack's room on such a bend's inner lane and on stopping straight lines | 42, of which 37 kept |
| `paths-turbo` | 4 | legendary stack inserter, hand 4: lines with several hands, side belts, turns and undergrounds | 31, of which 27 kept |
| `tunnels-turbo` | 1 | legendary stack inserter, hand 16, in 8 scenarios with a second one: entrances with tunnels of 0 to 4 tiles | 28 |

In `validation-*`, `stack-*` and `kinds-*` a scenario is an inserter and a chest on a line of eight slots (turbo belts, or an entrance, two tunnel slots, an exit and belts for the
underground approaches), a pole and a power source. The chest is empty until tick 40; a scripted stream of copper stacks may run on the
line from tick 1 (25%, 50% and 75% of the lane's room, in every phase it has, or a full lane that stops at tick 60) or a queue may stand at
the end of a dead-end line. Then 64 iron plates go into the chest and the inserter picks up in the next tick. A line that flows ends in a
sink: its last piece is emptied after every sample. Only the belt stack size, a force setting of the run, differs between runs; the
research is checked unchanged. The other eight runs are described [below](#the-runs-that-keep-the-lane).

`recordings/` keeps, per run, only what the offline checks read, as zstd (`<run>.json.zst`): for every scenario the number of ticks logged and each hand with the
stacks it put down (tick, slot, line, position, count), and the few facts of the run (game version, belt stack bonus, research unchanged, the
pickup and drop target of each scenario). `trim-recordings.ts` makes them from the full logs the probe writes (every stack of every line, every
tick, up to 2 MB each as gzip); the full recordings are kept outside the repository. `recordings.test.ts` reads the kept ones without Factorio: it checks the probe against the calibrated case first
(`Belt.amountToDropAtTick` and `belt-drop/fixtures/turbo-stacks/speed-expectations.json.zst`), then asserts the tables of the write-up. `tests/core/replays/belt-drop-timing.test.ts` sets the
simulator's lane rule against the game, case by case. A game run compares its figures with the kept recording
(`npm run test:game` makes `validation-*`, `stack-*` and `kinds-*`; the harness reuses a recording whose probe, build and game are unchanged):

```bash
npm run test:game -- tests/game/mechanics/belt-drop-timing/timing.game.test.ts
# one run, with the full log kept in <dir>/<run>/<run>.json.zst (an empty directory)
DROP_TIMING_RUNS=stack-4 DROP_TIMING_CAPTURE_DIR=.scratch/drop-run \
  npm run test:game -- tests/game/mechanics/belt-drop-timing/timing.game.test.ts
# the eight runs that keep the lane are made only when they are named
DROP_TIMING_RUNS=landing-turbo,age-turbo,ends-turbo,bends-turbo,lanes-turbo,joins-turbo,close-turbo,tunnels-turbo \
  npm run test:game -- tests/game/mechanics/belt-drop-timing/timing.game.test.ts
# make the kept recordings from a directory holding full <run>.json.zst files (copy each one out of its <run>/ folder first)
npx esbuild tests/game/mechanics/belt-drop-timing/trim-recordings.ts --bundle --platform=node --format=cjs --outfile=.scratch/trim-recordings.cjs
node .scratch/trim-recordings.cjs <directory of full recordings> "$PWD/tests/game/mechanics/belt-drop-timing/recordings"
```

`recordings/side-drops.json.zst` holds the side-drop cells: one inserter, quality, hand, belt and belt stack size dropping
from the side onto an empty moving lane, seven hands each, with the feed schedule and the sample window in its manifest.
`cut-side-drops.ts` makes it from the recorder's runs, one directory a run with its `*-meta.json` and `*.jsonl.zst`:

```bash
npx esbuild tests/game/mechanics/belt-drop-timing/cut-side-drops.ts --bundle --platform=node --format=cjs --outfile=.scratch/cut-side-drops.cjs
node .scratch/cut-side-drops.cjs <run directory>... --out "$PWD/tests/game/mechanics/belt-drop-timing/recordings/side-drops.json.zst"
```

## The runs that keep the lane

`landing-turbo`, `age-turbo`, `ends-turbo`, `bends-turbo`, `lanes-turbo`, `joins-turbo` and `close-turbo` ask how a stack finds its place among the stacks that are already on
the lane; `tunnels-turbo` asks where the lane is split at an underground entrance. They are not part of a game test pass: a run takes 15 to 75 seconds, and is made only
when `DROP_TIMING_RUNS` names it. Their recordings also hold, for each scenario ([lane.ts](lane.ts)):

- every stack of the drop lane within half a tile of the drop spot, tick by tick, written as its first place and its moves;
- all but `landing-turbo`: which neighbouring pieces of the lane the game held as one transport line (`line_equals`), with the tick of each change;
- the stacks a script took from a standing queue, with their ticks;
- for a scenario watched for 5,000 ticks no stacks, only the ticks in which the hand emptied.

`landing.test.ts` reads them without Factorio and without the simulator, which uses the rule for one line except at an underground
entrance with a tunnel of two tiles or more. `two-line-ticks.test.ts` writes the ticks there for the core's test. Places are in 1/256 tile, 64 to a stack,
32 to a tick of the turbo belt; 0 is the drop spot, minus is behind it.

`drop-tiles.test.ts` imports blueprints of a drop onto each lane of a left and a right curve and in line onto a straight belt
from upstream and from downstream, and compares the length of the drop's line and its spot with `bends-turbo`, `lanes-turbo`
and `stack-4` here (the first stack's position plus 32).

**One transport line.** On new belts every tile starts as a line of its own. The game joins them later, at uneven times, and splits a lane again near a
tile that takes drops or a side load (see ["Where a lane is split"](../../../../docs/belt-drop/timing.md#where-a-lane-is-split)).
Where the belt with the drop spot is one line with its neighbours, a single rule gives every recorded drop tick and landing (152,587 ticks in
which a hand was ready, 52,680 drops): the stack lands at 32, or 64 behind every stack that stands at or past the spot, or at or past the landing found so
far, whichever is furthest back. The hand waits when that is 64 or more behind the spot. The stacks count where they stand after their move in that tick.

- A stack exactly on the spot holds the hand up. One tick later the new stack lands at -32. With a lone stack at -1 the new one lands at 32 at once, with one at 1
  it lands at -63.
- `landing-turbo` does not log the lines. The rule gives all its 12,261 drop ticks, and all landings but 30. Those are drops from behind with a
  stack just over the start of the next belt: the new stack lands as if that one were not there. `age-turbo` repeats such a drop: of 30 cells, the 11 that were two lines
  there ignored the stack, the 19 that were one line did not.

**Underground ends.** The drop ticks depend on whether the entrance or exit and its tunnel are one line or two. First four stacks on an empty lane, ticks after the first:

| Drop onto | One line | Two lines |
| --- | --- | --- |
| an entrance from beside or from upstream | `0,1,2,4` | `0,1,3,5` |
| an entrance from downstream | `0,1,2,4` | `0,1,2,4`, the second stack lands 32 further on |
| an exit from beside or from upstream | `0,1,2,4` | `0,1,3,5` |
| an exit from downstream that ends the line | `0,1,2`, then full; one stack behind a queue | `0,1`, then no more |

From beside and from upstream the drop spot is where the entrance's own half tile meets the tunnel. At an exit it is 1/256 into its half tile, from beside and from downstream. The stack runs
fill the chest 40 ticks after the line was built and do not log the lines; the first hands at underground ends show the figures of two lines there, some later hands those of one. In 28 cells an inserter dropped for
5,000 ticks at a tunnel of two tiles: all 12 entrances from beside or from upstream ended as two lines, all 12 exits as one.

**Entrances by the length of the tunnel.** In `tunnels-turbo` the chest is filled 640 ticks after the line was built, and the hands go on for 1,258 ticks. Each lane was one line when
the first hand came. It was split 71 to 577 ticks after the first drop, in another tick in each scenario, and stayed so as long as it was logged. Each length was recorded in
four scenarios with one inserter each: two beside the entrance, one on each side, and two upstream of it. All four gave the same:

| Tiles in the tunnel | The lane is split | First four stacks after the split |
| --- | --- | --- |
| 0 | behind the first belt after the exit | `0,1,2,4` |
| 1 | behind the exit | `0,1,2,4` |
| 2, 3 and 4 | between the entrance and its tunnel | `0,1,3,5` |

A second inserter that drops onto the same lane further upstream can move the split. Tunnel of 1, both inserters beside the lane, one scenario on each side; the second one puts down a hand every 300 ticks:

| The second inserter drops | The lane is split | First four stacks at the entrance after the split |
| --- | --- | --- |
| on the first belt before the entrance | between the tunnel and the exit | `0,1,2,4` |
| on the second or third belt before it | between the entrance and its tunnel | `0,1,3,5` |
| on the fourth belt before it | between the second and the first belt before the entrance, and behind the exit | `0,1,2,4` |

The ticks are those of hands that met no stack of the second inserter near the drop spot. The drop on the third belt differs from "behind the second belt after that tile", which would
be right before the entrance: the split is one tile further. There is also one split for both drops, where two drops 3 tiles apart on plain belts had one each
([below](#lines-of-any-pieces-where-the-game-splits-a-lane)). With the drop on the first belt the split is behind the tunnel, as in lane 2 of `lithium-feed` there.

**Bends.** The drop spot is the middle of the lane: 53 of the inner lane's 106, 148 of the outer lane's 295. A bend that is one line with both neighbours takes
`0,1,2,4`, one that is a line of its own `0,1,3,5`. All 166 cells at a bend that flows on, on lines built 600 ticks before, were one line. A stack inserter
beside such a bend drops on its inner lane; the outer lane was reached by a long-handed one, where the line turns again right before or after the bend.

**Side-loaded tiles.** A tile that a side belt runs onto, and the one before and after it, take a hand like any straight tile, on the loaded lane and on the other.

**Other kinds.** Ten arms met the same streams from beside and from behind, each timed to its own first try: inserter normal and epic, long-handed uncommon and
legendary, fast normal and rare, bulk uncommon and epic, stack rare and legendary. The first four stacks of all ten came at the same ticks after the first try and
landed at the same places.

**Standing queue.** The lane stands full up to the spot and moves on only when a stack is taken downstream. It starts in the tick after, whatever the
length of the queue, and the hand drops in the first tick in which the queue's last stack stands past the spot: 1 tick after the take when it stood on the spot; with that stack
at -64, not after one take but 3 ticks after two at once.

**A bend that side-loads.** `joins-turbo` has 41 cells at belt stack 4 and 1 in which the bend, or one straight belt after it, runs from the side onto another belt. The
receiving belt is empty for about 50 ticks, then carries stacks with gaps, and from 240 ticks after the fill its last belt is seldom emptied or is offered more than it takes, so it backs up over the join.

- The drop spots are those of any bend, counted from the start of the bend's lane: 53 of the inner lane's 106 and 148 of the outer lane's 295.
- The rule for one line gives every drop tick and landing on both lanes and in all three states of the receiving belt (13,420 ticks in which a hand was ready, 3,843 drops).
- The bend was one line with its neighbours in all those ticks. On the receiving belt the game cut the line once, 33 to 592 ticks after the fill, past the join.
- On the inner lane a new stack lands 21 before the join. A stack 1 to 10 behind the spot does not stop it, seen 25 times. The two then stand closer than a stack. When the first
  one leaves the bend, the next one does not move a full step: until the first is at the join it only closes up to 64 behind it, then it moves the rest of the step (36 times).
- Two cells drop in line from behind, and two from in front, on a line that stops and starts. Those from in front are the only ones there in which the drop line was cut off for a while.

**Stacks closer than a stack's room.** A hand lands 64 behind the stack ahead of it but asks for less room on the other side, so the stack behind it can stand 33 to 63 away, or closer in a queue.
`close-turbo` puts such stacks on the inner lane of a bend that side-loads, with hands and, for the places a hand cannot reach, with a script, and drops from in front onto a straight line that stops.
Distances count from the lane end.

- *Movement.* A stack moves 32, or up to 64 behind the next one. A gap below 64 widens, nearest to the lane end first, by at most 32 a tick for all gaps of the lane together. While the lane moves this
  holds a stack back; where the one ahead stands or moves less, the stack behind goes back. A lane on which no stack can move stays as it is, close stacks too, until one moves again.
- *Leaving by the side load.* Up to the lane end the stacks move as above, for as many places as the first one has to go. Then it is gone and the others move the rest of the step. Seen 376 times,
  with the first stack at every place from 0 to 31 from the lane end, 140 times with a third stack close too. When the receiving belt refuses the first stack, the gaps widen for the rest of the step as well
  (39 times a stack went back; once nothing on the lane could move and the stacks stayed).
- *Dropping near the lane end.* With a stack 1 to 10 behind the spot and none ahead the hand drops at once (23 times, on left and right bends, at belt stack 2, 3 and 4), as with one 11 to 31 behind it
  (48 times). The exception is a receiving belt on which no stack has stood yet: there the first hand of four cells waited a tick, with a stack 1, 4, 7 and 10 behind the spot, until that one was past it.
  A script's first put was refused in the same way in four other cells. Whether a receiving belt that has run empty again does the same is not recorded.
- *A line that stops from in front.* A drop that comes later than the rule for full steps says follows from a stack that went back, over the start of the last belt, just before that belt was emptied.
  The same stream on lines 600 ticks older gives the same hands.
- Belt stacks of 2 and 3 follow the same rules (six cells).

The core runs every kept scenario of `joins-turbo` and `close-turbo` (`join-cells.ts`, `output_belt_join_cells_tests.rs` in the core's `build/`) and its hands are set against all of the game's:
the tick of each pickup, and the tick, line, place and count of each stack. The eight scenarios without items have no hand, so only their stacks near the drop spot are compared.

An inserter one tile away drops on the inner lane, a long-handed one two tiles away on the inner lane or on the outer one, there only over the receiving belt or behind a feed that turns.

**Left out.** These scenarios are built, so that every other line stands where it was recorded, but are neither kept nor compared (`left_out` in cases.ts): eight
`standing*-late` of `age-turbo`, whose lines had run empty before the hand started, and four `bend-*-empty-young` of `lanes-turbo`, whose inserter was built one tick
before the chest was filled and picked up a tick late. The first five of `joins-turbo` are controls from five older runs, the first three of `close-turbo` from `joins-turbo`: the game run compares them with those recordings.
The two `right-side-belt-upstream-*` of `close-turbo` drop on the lane that their side belt does not feed. In twelve scenarios of `ends-turbo` (entrance from downstream) and four of `bends-turbo` one or more stream stacks found
no room at the start of the line, and side belts that stood full took fewer stacks than they were offered; the recording holds the lane as it was.

**Not known from the recordings.** What sets the tick in which the game joins or splits a line. The rule for two lines: there the game also waits in ticks in which the rule above would drop,
never the other way round. After a stop, a line that is split can start a tick later than one that is not; why is open. Which state
the lines of a real build are in.

**Not covered by these eight runs.** A second inserter before an entrance that takes drops and has a tunnel of another length than 1, neither here nor in `paths-turbo`. Belt stack sizes 2 to 4 anywhere but on a bend that side-loads, and 4 on a stopping straight line: `stack-1` to `stack-4` hold all four for the legendary stack inserter, but without the lane and the state of its
lines. The burner inserter. The other 15 pairs of the five electric kinds and five qualities on an occupied lane; `kinds-1`, `-3` and `-4` hold normal and legendary quality of each
kind there with an even stream and a full lane, without the state of the lines. The outer lane of a flowing bend with any inserter but the legendary long-handed one.

## Lines of any pieces: where the game splits a lane

`paths-turbo` (belt stack 4, 27 lines and four controls from older runs) asks where the game splits a lane that several hands and side belts touch, on lines with turns and
undergrounds. Fifteen lines are like those of the scaffolds they are named after. It is made only when `DROP_TIMING_RUNS` names it. A line stands for 640 ticks before its
touches begin; each touch comes every 128 ticks as long as the line is watched, and the state of the line is logged for at least 970 ticks after the last one has begun. The stacks of a lane
never meet. `recordings/paths-turbo.json.zst` keeps the pieces, the tick each touch begins and which neighbouring lines were one line ([path-splits.ts](path-splits.ts));
`path-splits.test.ts` holds the split of every lane as a text: b a belt, `Lin` or `Rout` a turn of which this lane is the inner or outer one, i7 and t7 an entrance and its
tunnel with 7 free tiles, o an exit, a bar where the lane is split; behind each of these d a hand beside the line, D a hand in the tunnel, s a side belt.

What the lanes of this run show:

- Before its first touch every lane was one line, up to and with the loader or the splitter's input. The three lanes without a touch stayed one line, beside a touched one.
- A drop: the split is behind the second belt or turn after it, or behind the third tile after it when the inner lane of a turn lies in between. That third tile was a belt in
  one lane (`automation-left-input`, lane 2) and an underground entrance in five, right behind two turns.
- A side load: the split is behind the first belt or turn after it. Where that is the inner lane of a turn, another turn followed in both lanes (`electromagnetic-out` and
  `flying-robot-out`, lane 2), and the split is between the two turns. With a straight belt behind that inner lane the split is one belt further, as recorded on the
  [splitter page](../splitter/README.md#side-loads-drops-and-an-output-that-still-moves). Two lanes had a belt and then the inner lane of a turn: `lithium-feed`, lane 2, was
  split behind the turn, and `electromagnetic-across`, lane 1, which ends at that turn, was not split there.
- An underground of 1 to 4 or 6 to 10 free tiles that is touched on its entrance, or whose entrance comes after a touch and no later than the places above: the split is between
  the entrance and its tunnel. One lane differs (`lithium-feed`, lane 2): behind a drop on an exit come an entrance and a tunnel of one free tile, and it was split behind that
  tunnel. With no free tile and a side load on the entrance the split is behind the exit. For a drop on the entrance `age-turbo` shows other places: behind the exit with one
  free tile, and behind the belt after the exit with none.
- A lane that ends at one of these places, or before it, and runs onto another belt from the side has no split there (`flying-robot-feed`, both lanes, and `automation-across`, lane 2).
- Two drops 1 or 2 tiles apart: one split, behind the second belt after the drop further from the lane end. 3, 5 and 6 tiles apart: one split for each. The order in which they
  begin does not change the result: 1 or 2 tiles apart with the nearer one first, its split went in the tick in which the other's came.
- A third touch between two drops 4 tiles apart, or right behind two drops, changed nothing.
- A drop with exactly two belts behind it: split before a splitter's input, not before a loader and not at a dead end. The same for a side load with one belt behind it.
- 53 and 18 belts behind a split and 36 before a drop stayed one line.
- All splits of a lane came in the same tick, 14 to 593 ticks after the latest touch. A lane waited as long after its second touch as after its first.

Nothing is known here of other belt speeds, of touches that stop, or of lanes watched for more than about 1,760 ticks after their first touch.

A full log kept as gzip by an older run is converted to one zstd frame before the trimmer reads it, so `run.json.gz`
becomes `run.json.zst`:

```bash
gunzip -c "$gzip_path" | zstd -19 -o "${gzip_path%.gz}.zst"
```

The second argument is the directory to write; give it as an absolute path. Not recorded: what stacks do on a splitter, other belt speeds
(game tests keep the turbo tier), a belt with traffic from outside the line other than the scripted stream, and inserters with a named drop
position (none of these inserters allows one).
