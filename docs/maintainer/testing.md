---
$schema: urn:oasis:names:tc:dita:xsd:concept.xsd
id: testing
---

# Testing

Start with a fault a user could notice. Which input and action expose it? What result would show the fault?

Use the highest existing interface that reliably shows that result. Add a second test at another level only if it catches a different fault.
For example, the [planner](../../clock-generator/src/crafting/search/ordinary/planner.test.ts) can choose the correct search
and the [worker](../../clock-generator-ui/src/features/generation/useSimulationWorker.test.ts) can still receive an extra request.
Check the choice in the planner and the requests at the worker.

## Separate a decision from its effects

Prefer a pure function for a decision. Give it the current state and the new input, then check its return value.
Keep the function in its module. Avoid exports just for tests. Mock only an external effect you need to control, such as the arrival of a reply.

Consider a user who types a new rate while a blueprint is on its way. Test which reply can apply by giving the decision each order of arrival.
An edit can invalidate a request even if the user later types the original value.

The [page tests](../../clock-generator-ui/src/app/App.pastedBuild.test.tsx) can catch a separate fault in how the page saves the result.
Hold the reply, type a rate and release the reply before the field loses focus. Check that the text survives.
After the user applies the edit, reload and check the saved build. Check that one **Undo** after a replacement restores the previous build.

## Before you remove a case

Compare the input, initial state, backend, order of events, expected result and reason for failure.
Show which remaining assertion catches each fault. Keep both cases if you cannot show that they protect the same behavior.

For example, the [hand timing test](../../clock-generator/src/rules-of-the-game.test.ts) expects 4 ticks for a hand of 16 at one stack of 4 per tick.
Use that independent value. Two lane configurations can agree and both take 5 ticks.
Keep the comparison between lane ends if it checks a separate rule.

When in doubt, run the old and replacement tests on clean code. In a disposable copy, introduce one fault, such as adding a tick.
Check that both fail because they get 5 instead of 4. A failure to load the test proves nothing.
Remove the fault and verify that the tests pass again. Give the result in the pull request.

## Share a generation without sharing changes

In the [uranium examples](../../clock-generator/src/crafting/builds/unused-machine-and-supplies.generation.test.ts),
two checks of one centrifuge can use one result if the full configuration, overrides, starting conditions and search match.
Keep that result in one file for one run. Give each test that changes it a separate copy.
Run each case alone and with its group. Generate again for two centrifuges, a different search or a repeatability check.

Before you move a check to [the record](../../CONTRIBUTING.md#which-test-a-check-belongs-in), match the same inputs and the exact output under test.
A matching recommended clock alone cannot tell you which search ran.

## Check what the simulator did

A [Factorio recording](../../clock-generator/tests/game/README.md) gives an independent result for the inputs and ticks it covers.
A [frozen answer](../../clock-generator/tests/core/README.md) shows whether the simulator changed.
Keep the original evidence when you change a test. Never let a test write its own expected answer.

For example, the [pickup replay](../../clock-generator/tests/core/replays/belt-hand-pickup.test.ts) asks the Rust core for a sequence of pickups and checks the contents of the hand.
Reading a fixture alone would miss a fault in the native code.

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
results=$(mktemp)
CLOCK_CORE_REQUIRED=1 CLOCK_CORE_TESTS_OUT="$results" npm test -- tests/core/replays/belt-hand-pickup.test.ts
cat "$results"
```

Check for `"verdict":"core"` on each pickup case in the output. This shows that the core answered.
The test must also pass. Without `CLOCK_CORE_REQUIRED=1`, a missing add-on can cause a local skip.

From `clock-generator-ui/`, use the engine and WebAssembly module from the same revision.
The [UI build](../../clock-generator-ui/README.md#commands) prepares both. The waiting cases have their own entry point.

```sh
npm run build
npm run test:fast -- src/app/App.pastedBuild.waiting.test.tsx
```

Check the file and test names in the run. Each expected suite must run at least one test and the intended cases must pass.
A filter that selects nothing, a skipped case or a green summary for a documentation change gives no evidence about that case.
