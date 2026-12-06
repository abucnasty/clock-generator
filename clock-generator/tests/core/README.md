# The Rust core against the game, and against itself

The Rust core (`clock-generator-core/`) is checked two ways that need no TypeScript simulator.

**Against the game.** The game is the ground truth. The replays of the kept game recordings (unit test files that read
data Factorio made) run with the core behind the run seam: core mode, every proven part
(`src/crafting/plan/core-result.ts` `PROVEN_CORE_PARTS`), the add-on loaded as the blast loads it.

- `replays.json` lists them. `on_core` holds the files that run on the core in `npm test` (the `core-replay` project of
  `vitest.config.ts`). A test named under `skip` goes to TypeScript today; it is skipped, with the reason as its note.
  Every other test of those files must run on the core: a test where TypeScript made a tick or a run went to
  TypeScript fails (`CLOCK_CORE_WATCH=strict`, the default). `not_yet` holds the other replay files and why they cannot
  run on the core yet.
- `replays/` holds replays rewritten to read only what the core gives, where the unit test reads TypeScript's internals
  (a spy on its scheduling, a game state the core refuses for that run). They run in the `core-replay` project alone.
- Where a recording is of one part of a build (a machine's insertion limit, an inserter's drop onto a belt, a lane's
  room for a stack), the rewrite asks the core's part entry (`core-part.ts`, a request of the kind `part`: the world of
  a config, or lone parts, and steps on one part). The steps may also tick one machine, one drill or the whole world,
  with the writes the recording's probe made between ticks. A part answer counts as the core's.
- What only a recorder shows (a moving lane's stacks, an arm's waits for its travel, the update list's events) the core
  keeps only where a request asks for it by name: a part step (`watch_arm`, `observe`), or a member of a run's answer
  (`wake_activations`, asked through `askingMembers` of `core-backend.ts`). A request that asks none is answered as
  before.
- The game tests (`npm run test:game`, which need Factorio and run on a Factorio version change) take the core with
  `CLOCK_GAME_ON_CORE=1`, through `scripts/game/run-suite.py` too. There a test the core cannot answer goes to
  TypeScript and the test goes on (`observe`); `CLOCK_CORE_TESTS_OUT=<file>` writes a line a test that says which.
- A test is on the core where the core answered its runs (the seam and the hooks above it) or its part requests, and
  TypeScript's tick loops (`SimulationTick`, `TickByHand`) made no tick (`core-backend.ts`).

**Against itself.** `frozen/` holds requests and the core's answers to them, taken while TypeScript could still confirm
each one (equal by value). `frozen-answers.test.ts` asks the core again and compares by value. It says whether a change
moved an answer, not whether the answer is right. `CLOCK_FROZEN_LINES=<folder>` also writes both sides as lines for
`python3 -I clock-generator-core/scripts/answers_equal.py --lines <folder>/frozen.txt <folder>/now.txt`. The committed
job record (`record/`) is the other regression check.

Build the add-on with `npm run build:core-addon` (Rust, see `clock-generator-core/README.md`). Local tests in the
`core-replay` project skip when the add-on is missing. CI builds the add-on for its unit shards and sets
`CLOCK_CORE_REQUIRED=1` to fail if it is missing. `CLOCK_CORE_ADDON=<file>` takes another add-on.
