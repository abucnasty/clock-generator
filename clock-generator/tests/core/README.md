# The Rust core against the game, and against itself

The Rust core (`clock-generator-core/`) is checked two ways that need no TypeScript simulator.

**Recorded game behavior.** `npm test` runs the ordinary tests and the `core-replay` project. The inputs of both
include saved Factorio recordings and measured values. Where a test goes depends on whether it asks the simulator:

- A check that asks the simulator nothing (arithmetic, wording, the figures of a recording, the recorded controls) stays in its
  ordinary suite beside the code or the fixture. It runs once, in a project such as `unit`, also without the add-on.
- A replay that asks the simulator goes into `replays/`. It runs once, in `core-replay`, and `on-core.setup.ts` counts the native
  requests of each test. `CLOCK_CORE_TESTS_OUT=<file>` appends a line of JSON for each test: its state, its `answered` and
  `part_answered` requests, and the verdict `core`, or `none` where the core answered nothing.
- `src/crafting/trial/belt-pickup-phases.test.ts` keeps one short run in `unit` on the default backend (`useNativeSimulator()`,
  with periodic stock and the proof cache). The `core-replay` tests open a job of their own (`openCoreForTests()`), without either.

`on_core` in `replays.json` would run a suite in `core-replay` as well as in its ordinary project. It is empty, so no suite runs twice.

About `replays/`:

- The tests in `replays/` use either full runs or the part interface in `core-part.ts` to reproduce the recorded
  configuration. A part request can operate on one lane, inserter, machine or drill, or advance a complete build.
- Optional observations record the pickup arm's waits, scheduler events and state transitions at the ticks
  the original probe sampled. Online comparisons in `tests/game/` run separately with Factorio.
- Two game probes of unsupported silo inputs, both of rocket part ingredients, use fixed pre-removal expectations bound to
  their complete input. The probe of a drill into a silo runs, and its run is compared with those expectations.
  The supported container projections are read from native runs.

**Against itself.** These answers come from the simulator, not from Factorio, and stay apart from `replays/`. `frozen/` holds requests and the core's answers to them, taken while TypeScript could still confirm
each one (equal by value). `frozen-answers.test.ts` asks the core again and compares by value. It says whether a change
moved an answer, not whether the answer is right. `CLOCK_FROZEN_LINES=<folder>` also writes both sides as lines for
`python3 -I clock-generator-core/scripts/answers_equal.py --lines <folder>/frozen.txt <folder>/now.txt`. The committed
job record (`record/`) is the other regression check.

Build the add-on with `npm run build:core-addon` (Rust, see `clock-generator-core/README.md`). Local tests in the `core-replay-source` project and in the
`core-replay` project skip when the add-on is missing. The reason names the missing file: `--reporter=verbose` prints it beside
each test, and `--reporter=json` has it as `meta.skip_reason`. CI builds the add-on for the shards of the ordinary tests and sets
`CLOCK_CORE_REQUIRED=1`: each test file then fails with that reason if the add-on is missing. `CLOCK_CORE_ADDON=<file>` takes
another add-on.
