---
$schema: urn:oasis:names:tc:dita:xsd:concept.xsd
id: testing
---

# Testing

Start with a fault a user could notice. Which input and action expose it? What result would show the fault?

Use the highest existing interface that reliably shows that result. Add a second test at another level only if it catches a different fault.
For example, the [search planner](../../clock-generator/src/crafting/search/ordinary/planner.test.ts) decides when to omit a fallback search.
The same clock can win even if a worker runs that search unnecessarily.
The [worker tests](../../clock-generator-ui/src/features/generation/useSimulationWorker.test.ts) inspect the actual `task` requests.
When the first search gives a stable clock with no wakeups, the worker must receive no request for the belt fallback.

In another example, a task on a second worker produces the recommended clock.
Only that worker must receive the `priced-proof` request, and only once.
Select another clock before the reply arrives. A reply from the wrong worker or an earlier run must have no effect.
The correct reply must add the proof to the recommended clock and leave the user's selection alone.

## Separate a decision from its effects

Prefer a pure function for a decision. Give it the current state and the new input, then verify its return value.
Keep the function in its module. Avoid exports just for tests. Mock only an external effect you need to control, such as the arrival of a reply.

Consider a user who pastes a blueprint and types a rate while the worker reads it.
The [paste tests](../../clock-generator-ui/src/app/App.paste.test.tsx) hold the reply, type the rate and release the reply before the field loses focus.
The rate must survive in the field and in the saved build, and the blueprint must not open.
They also paste a second text before the first reply arrives, and deliver the two replies in both orders. Only the second text can open.

The [tests of ordered pairs](../../clock-generator-ui/src/app/incomingLoadPairs.test.tsx) can catch a separate fault between two ways to open a build.
They press each way after each other way and release the replies in both orders. The last press must win.
Test persistence across a reload and verify that one **Undo** after a replacement restores the previous build.

## Clean up repeated tests with named rows

When cases run the same steps with different data, put them in `it.each` with named rows.
Each row holds only what changes between cases: its name, input, answers and row-specific expected results.
Keep common expected results in the runner instead of repeating them in each row.

For example, the [infinity loader tests](../../clock-generator/src/import/ee-loader.test.ts) pass each loader change in a named row.
The runner keeps the common expected questions.

```ts
it.each([
    ["input", { type: "input" }],
    ["turned", { direction: 4 }],
] as const)("keeps both questions for %s", (_, change) => {
    expect(paste(change).questions.map(q => q.key)).toEqual(["lane-item:86:1", "lane-item:86:2"]);
});
```

Use row objects when a case also carries answers or its own expected results.
Use existing helpers where they fit, such as [layout build helpers](../../clock-generator/tests/import/layout-builds.ts) for blueprints and imports.

Keep distinct checks in separate `it` blocks or separate tables.
Do not add per-row functions or flag branches to combine different steps or assertions.

When you edit a test file, leave the touched tests cleaner and skip unrelated cleanup.
Keep every existing case, input, answer and expected result.
Do not drop cases or weaken assertions during cleanup.

## Before you remove a case

Compare the input, initial state, backend, order of events, expected result and reason for failure.
Show which remaining assertion catches each fault. Keep both cases if you cannot show that they protect the same behavior.

For example, the [hand timing test](../../clock-generator/src/rules-of-the-game.test.ts) uses two items, one on each lane.
A hand of 16 takes 4 ticks at one stack of 4 per tick.
Use that independent value. Two lane configurations can agree and both take 5 ticks.
Keep the comparison between lane ends since it tests a separate rule.

When in doubt, run the old and replacement tests on clean code. In a disposable copy, introduce one fault, such as adding a tick.
Verify that both fail because they get 5 instead of 4. A failure to load the test proves nothing.
Remove the fault and verify that the tests pass again. Give the result in the pull request.

## Share a generation without sharing changes

In the [uranium examples](../../clock-generator/src/crafting/builds/unused-machine-and-supplies.generation.test.ts),
the rate and by-product tests share one generation for one centrifuge. Each gets its own copy with `structuredClone`.
Share a result only when the full configuration, overrides, starting conditions and search match. Keep it in one file for one run.
Run each case alone and with its group. Generate again for two centrifuges, a different search or a repeatability check.

Before you move a check to [the record](../../CONTRIBUTING.md#which-test-a-check-belongs-in), match the same inputs and the exact output under test.
A matching recommended clock alone cannot tell you which search ran.

## Verify what the simulator did

A [Factorio recording](../../clock-generator/tests/game/README.md) gives an independent result for the inputs and ticks it covers.
A [frozen answer](../../clock-generator/tests/core/README.md) shows whether the simulator changed.
Keep the original evidence when you change a test. Never let a test write its own expected answer.

Keep assertions about the recording alone in the ordinary suite so they can run without the add-on.
Put replays that need a native answer in [the replay folder](../../clock-generator/tests/core/replays/).
For example, the [pickup replay](../../clock-generator/tests/core/replays/belt-hand-pickup.test.ts) asks the Rust core for a sequence of pickups and verifies the contents of the hand.

## Run a focused check

[Install the packages](../../CONTRIBUTING.md#installing) from the repository root.
Choose the example for your change. See [the contributor checks](../../CONTRIBUTING.md#choose-checks-for-the-change) for the other checks to run.

From `clock-generator/`, run the timing test.

```sh
npm test -- src/rules-of-the-game.test.ts
```

For generation and the pickup replay, [install Rust](../../clock-generator-core/README.md#install-rust).
In `clock-generator/`, make the native add-on before you run either check.

```sh
npm run build:core-addon
npm run test:generation -- src/crafting/builds/unused-machine-and-supplies.generation.test.ts
```

For the replay, use a new output file each time. The runner appends one line per test.

```sh
results=$(mktemp) &&
CLOCK_CORE_REQUIRED=1 CLOCK_CORE_TESTS_OUT="$results" npm test -- tests/core/replays/belt-hand-pickup.test.ts &&
cat "$results"
```

Find each pickup case in the output. Its line must show both `"state":"pass"` and `"verdict":"core"`.
The verdict tells you that the core answered. Without `CLOCK_CORE_REQUIRED=1`, a missing add-on can cause a local skip.
Add `--reporter=verbose` after the file name to see the reason.

From `clock-generator-ui/`, use the engine and WebAssembly module from the same revision.
The [UI build](../../clock-generator-ui/README.md#commands) prepares both.

```sh
npm run build
npm run test:fast -- src/app/App.paste.test.tsx
```

## Read the result

Verify the file and test names in the run. Look for a positive test count and a pass for each case you meant to run.
A filter that selects nothing, a skipped case or a green summary for a documentation change gives no evidence about that case.

The [CI workflow](../../.github/workflows/test.yml) sets `TESTS_REQUIRED=1` for the `Unit`, `Gen`, `UI unit` and `UI samples` shards.
Each selected project must have a file before the [runner](../../clock-generator/ci/shards.cjs) divides the work.
If a shard receives files for a project, it fails when the project skips every test there.
Leave this setting unset for the focused commands above. A file filter can omit entire projects.
