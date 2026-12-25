# Splitter without priority

What a splitter with both priorities "none" does when an output is blocked or two inputs compete: which output a stack
goes to and which input goes first. The [belt join family](../belt-join/README.md) has the splitter with priorities, the
movement, the positions and the probe; this family uses its probe and helpers unchanged. Recorded in Factorio 2.1.24:
turbo belts, stacks of 4 ([cases](cases.ts), [rule](reference.ts)).

**State: both runs are done and the rule is unchanged since the first.** The first run (22 copies) could still correct the
rule. The second (28 held-out copies) was made with the rule fixed: 21 copies agree in every tick, none fails, and 7 are not
decided, because their rows first differ before the splitter. At the splitters all 37,454 choices of the 28 copies are the
rule's. Two splitters that feed the same belts from the sides have one choice in 6,157 that is not. The simulator does not
have the rule yet and refuses such a splitter. `reference.ts` is for these tests only.

## The rule

Each lane has two memories of its own.

1. **Output.** The lane tries the remembered output first, then the other. After a stack it remembers the output that the
   stack did not go to. So a stack to the first choice switches the memory and a stack to the second leaves it.
2. **Input.** The head of the remembered input goes first. After each stack the lane remembers the input that did not hand
   it over. When both hand over in one tick, the order is as before.
3. **Room.** No head is put at the far upstream spot of an output. It goes over only when the spot 64 behind the stack ahead is on
   the output line (127 at most).
4. **Start.** The first output is the right one, the first input the left one. The run gave the first input; the rule had
   left it open, with rows stored for each.

An output with no belt behind it is a line of 128 that lets nothing out: it takes two stacks a lane, at 0 and 64, and then
counts as blocked.

## The first run, 2026-12-24

22 copies and 4 controls in one game, 720 ticks after the build, streams from tick 120. The rule and the rows of every copy were
stored before the first game. A smoke run of three copies and the controls came first and changed nothing.

- **Controls: 4 of 4** equal their committed belt join recordings in every tick.
- **Without priority: 20 of 22 agree** in every tick: each stack's line, position and number, so that two stacks that
  change places are seen. The inserts that found no room are the predicted ones in these 20 too.
- **`two-into-two-half-full` and `two-into-left-full` differ from tick 184.** The first stack on lane 2 of the right input
  comes onto the splitter's input line at 146, where the rule has 178: one step (32) further on. It is before the
  splitter chooses anything. The belt join family saw such steps at a cut between two lines, up to 137 ticks after a
  build. In the first copy only that stack differs (75 ticks). In the second it reaches the splitter before the left
  input's head and so changes the turns of lane 2 from there on.
- **With that one step, the rule gives every later row of both copies** (`EXTRA_STEPS` in cases.ts, written after the
  run). The tests allow for these two steps and no other difference.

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

## The second run, 2026-12-24

38 copies ([cases](held-out-cases.ts)) and the 4 controls in one game, 1,000 ticks, the controls 720; streams from tick 300 or
301, but for two copies. The rule, the judge and the predicted rows were stored before the first game. A smoke run of three
copies and the controls came first and changed nothing. **Controls: 4 of 4** equal their committed recordings.

[judge.ts](judge.ts) names a held-out copy. *Agrees*: every stack has the rule's line, position and number in every tick.
*Fails*: a stack makes another choice at a splitter than the rule, given the stacks that the recording shows there. *Not
decided*: every choice is the rule's, and the first difference is a stack before the splitter.

| Held-out copies | Agree | Not decided |
| --- | --- | --- |
| Facing west: both outputs free, each output shut, two into one | 4 | 0 |
| Facing north and south: both outputs free, the left one shut | 3 | 1 (`south-free`) |
| Stacks put on at 247, 239 and 231, each output shut | 0 | 6 |
| One lane full and one a quarter full, each output shut | 4 | 0 |
| An output shut twice and opened twice, fed from one input and from both | 4 | 0 |
| One stack from one input, then both inputs full, one output shut | 2 | 0 |
| Two splitters in a row, an output of the second one shut, full and half-full | 4 | 0 |

- **`south-free`**: the first stack, on lane 1 of the left input, comes onto the splitter's input line (`0,5/1`) at 146 in tick
  340, where the rule has 178: one step more. Only that stack differs, for 51 ticks. With that step the rule gives every row.
- **The six `spot-*` copies** differ from tick 445, on the first belt. When the belt is full and stands, the game puts a stack at 255
  and not at the spot the script asks for. So these copies did not test what was planned; the splitter is not involved.
  With each stack put on where it is first seen, the rule gives every row.
- **The verdicts stay as they are**: these replays were made after the run and stand beside it.
- **The first output is the right one and the first input the left one** for a splitter that faces east, south, west or
  north. In each direction the rows refute the other sides.
- **Every copy tells the rule from another one**: in each, at least three of the other rules in `reference.ts` give wrong
  choices.

**The step before the splitter.** `two-into-two-half-full` and `two-into-left-full` were recorded again, from tick 120 as in
the first run and from tick 300. The step is in none of the four: the rule alone gives every row. `south-free` has one 340
ticks after the build. So it is not tied to these copies, nor to the first ticks after a build. Its cause is not known.

### Two splitters that feed the same belts from the sides

Two splitters face each other; each one's outputs go from the side onto a belt that heads north and one that heads south. One
belt feeds each splitter, full or half-full. Both belts stay free, the one that heads north is shut, or it is shut at 400 and
opened at 650. Only each splitter's choices are judged, 6,157 in the six copies (4,743 stacks that cross).

- **6,156 are the rule's.** The other one is in `crossed-half-full-shut-and-opened`, tick 654, at the splitter that faces west,
  lane 1. The output that was shut (right) has stacks at 0 and 64 in tick 653 and one at 32 in tick 654, the first tick in
  which it moves again. The rule sends stack 303 there, to 96. The game sends it to the left output, to 63. The next stack
  goes right again, and all later choices are the rule's.
- *A guess, not tested:* the game moved the splitter's input before that output in this tick. The output then still had a stack
  at 64 and no room. In `crossed-full-shut-and-opened` the same splitter has a head waiting at 0 in tick 654, and it does go
  right, to 96. The copies with a loader behind the output have no such difference.
- **Landings from the side.** The join model, given each tick's recorded stacks, differs from the game on 30 of 4,643 landings:
  26 are one step (32) further on, the first landings on an empty lane and one at tick 452 in both half-full copies with a
  shut belt; 4 are at 187 where the model has 192 (`8,7/2` onto `9,7/1`, ticks 679, 687, 695 and 703, after the belt opened).
  Which stack is a step further on is not always the same when the same copy is recorded in another game.

## Limits

- Not recorded: "none" for only one of the priorities, filters, belts slower than turbo, stacks of fewer than 4.
- On a full belt that stands every stack was put on at 255, whatever the spot asked.
- The order in which the game moves a splitter and an output that starts to move again is not known where that output goes
  onto another belt from the side (the one choice above).
- The step before a splitter has no known cause and can come in any recording.

## Run it again

The game test is outside CI: run it again only when the Factorio version changes. The offline tests run in `npm test`.

```bash
npm test -- tests/game/mechanics/splitter
# the rule and its rows, before a game run
SPLITTER_PREDICTIONS_DIR=.scratch/splitter/predictions npm test -- tests/game/mechanics/splitter/reference.test.ts
SPLITTER_HELD_OUT_PREDICTIONS_DIR=.scratch/splitter/held-out npm test -- tests/game/mechanics/splitter/held-out.test.ts
# a new recording of the first and of the second run (Factorio and the harness save configured, see ../../README.md)
SPLITTER_CAPTURE_DIR=.scratch/splitter/run-01 npm run test:game -- tests/game/mechanics/splitter/splitter.game.test.ts
SPLITTER_CAPTURE_DIR=.scratch/splitter/run-02 npm run test:game -- tests/game/mechanics/splitter/held-out.game.test.ts
```

A run writes the recordings and comparison.json, with every difference from the rule. The files of `recordings/` go from there
into this folder: all of the first run, and 32 of the 38 of the second ([second-run.ts](second-run.ts) names the six left
out, which show nothing more). A file holds the rows stack by stack; [recording.ts](recording.ts) reads it.
