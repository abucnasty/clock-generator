# The Rust core against the game, and against itself

The Rust core (`clock-generator-core/`) is checked two ways that need no TypeScript simulator.

**Recorded game behavior.** `npm test` runs the ordinary tests and the `core-replay` project. Its inputs
include saved Factorio recordings and measured values. The additional suites selected by `replays.json`
run with native request accounting. Some assertions read only the recording or a generator result.

- The tests in `replays/` use either full runs or the part interface in `core-part.ts` to reproduce the recorded
  configuration. A part request can operate on one lane, inserter, machine or drill, or advance a complete build.
- Optional observations record the pickup arm's waits, scheduler events and state transitions at the ticks
  the original probe sampled. Online comparisons in `tests/game/` run separately with Factorio.
- Two game probes of unsupported silo inputs, both of rocket part ingredients, use fixed pre-removal expectations bound to
  their complete input. The probe of a drill into a silo runs, and its run is compared with those expectations.
  The supported container projections are read from native runs.

**Against itself.** `frozen/` holds requests and the core's answers to them, taken while TypeScript could still confirm
each one (equal by value). `frozen-answers.test.ts` asks the core again and compares by value. It says whether a change
moved an answer, not whether the answer is right. `CLOCK_FROZEN_LINES=<folder>` also writes both sides as lines for
`python3 -I clock-generator-core/scripts/answers_equal.py --lines <folder>/frozen.txt <folder>/now.txt`. The committed
job record (`record/`) is the other regression check.

Build the add-on with `npm run build:core-addon` (Rust, see `clock-generator-core/README.md`). Local tests in the `core-replay-source` project and in the
`core-replay` project skip when the add-on is missing. CI builds the add-on for its unit shards and sets
`CLOCK_CORE_REQUIRED=1` to fail if it is missing. `CLOCK_CORE_ADDON=<file>` takes another add-on.
