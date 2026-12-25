# Splitter without priority

What a splitter with both priorities "none" does when an output is blocked or two inputs compete: which output a stack
goes to and which input goes first. The [belt join family](../belt-join/README.md) has the splitter with priorities, the
movement, the positions and the probe; this family uses its probe and helpers unchanged. Recorded in Factorio 2.1.24:
turbo belts, stacks of 4 ([cases](cases.ts), [rule](reference.ts)).

**State: the first of two steps.** The rule was written before the run and the run agrees with it, apart from one step of
one stack in two copies (below). These copies were allowed to correct the rule, so they do not prove it: copies chosen
now, with the rule fixed, are still to be recorded. The simulator does not have the rule yet and refuses such a splitter.
`reference.ts` is for these tests only.

## The rule

Each lane has two memories of its own.

1. **Output.** The lane tries the remembered output first, then the other. After a stack it remembers the output that the
   stack did not go to. So a stack to the first choice switches the memory and a stack to the second leaves it.
2. **Input.** The head of the remembered input goes first. After each stack the lane remembers the input that did not hand
   it over. When both hand over in one tick, the order is as before.
3. **Room.** No head is put at the back end of an output. It goes over only when the spot 64 behind the stack ahead is on
   the output line (127 at most).
4. **Start.** The first output is the right one, the first input the left one. The run gave the first input; the rule had
   left it open, with rows stored for each.

An output with no belt behind it is a line of 128 with a shut end: it takes two stacks a lane, at 0 and 64, and then
counts as blocked.

## The run of 2026-12-24

22 copies and 4 controls in one game, 720 ticks after the build, streams from tick 120. The rule and the rows of every copy were
stored before the first game. A smoke run of three copies and the controls came first and changed nothing.

- **Controls: 4 of 4** equal their committed belt join recordings in every tick.
- **Without priority: 20 of 22 agree** in every tick: each stack's line, position and number, so that two stacks that
  change places are seen. The inserts that found no room are the predicted ones in these 20 too.
- **`two-into-two-half-full` and `two-into-left-full` differ from tick 184.** The first stack on lane 2 of the right input
  comes onto the splitter's input line at 146, where the rule has 178: one step (32) further on. It is before the
  splitter chooses anything. The belt join family saw such steps at a cut between two lines, up to 137 ticks after a
  build. In the first copy only that stack differs (75 ticks). In the second it reaches the splitter before the left
  input's head and so changes the turns of lane 2 to the end.
- **With that one step, the rule gives every later row of both copies** (`EXTRA_STEPS` in cases.ts, written after the
  run). The tests allow for these two steps and no other difference.

| Part of the rule | A rule the rows refute | Refuted by |
| --- | --- | --- |
| Output memory | one output always first | all 22 copies |
| Output memory | switches after every stack | `shut-left-fed-left`, `shut-left-fed-right`, `shut-right-fed-both`, `shut-left-in-the-run` |
| Input memory | one input always first | both `shut-*-fed-both`, both `shut-*-in-the-run`, both `two-into-*-full` |
| A memory for each lane | both lanes share them | the 17 copies with both lanes fed, but for `two-into-two-full` |
| Room | the first input's head goes to the back end | both `shut-*-fed-both`, both `shut-*-in-the-run`, the four `two-into-left-*` and `two-into-right-*` |
| Room | both inputs' heads go to the back end | the same 8 and the four `shut-*` fed from one input |
| First output | left | all 22 copies |
| First input | right | the 6 copies of the input memory, `two-into-two-full`, `two-into-two-half-full` |

## Limits

- Every splitter faces east. Whether the first output and the first input are the same sides for the other directions is
  not measured.
- Every stream comes at the insert spot 255, so every head reaches the splitter in one phase. Not recorded: other phases, lanes
  that are fed unequally, an end that shuts twice, two splitters in a row, and "none" for only one of the priorities.
- The step at the splitter's input 184 ticks after a build has no known cause. A later recording should start its
  streams later than tick 120.

## Run it again

The game test is outside CI: run it again only when the Factorio version changes. The offline tests run in `npm test`.

```bash
npm test -- tests/game/mechanics/splitter
# the rule and its rows, before a game run
SPLITTER_PREDICTIONS_DIR=.scratch/splitter/predictions npm test -- tests/game/mechanics/splitter/reference.test.ts
# a new recording (Factorio and the harness save configured, see ../../README.md)
SPLITTER_CAPTURE_DIR=.scratch/splitter/run-01 npm run test:game -- tests/game/mechanics/splitter/splitter.game.test.ts
```

The run writes the recordings and comparison.json, with each lane's first difference from the rule for each first input. The
files of `recordings/` go from there into this folder. A file holds the rows stack by stack; [recording.ts](recording.ts) reads it.
