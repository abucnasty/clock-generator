---
$schema: urn:oasis:names:tc:dita:xsd:reference.xsd
id: resolved-build
---

# The resolved build

A pasted blueprint and a saved build become rows in one way. The result is the resolved build: the rows, the questions, what the
user stated, and the configuration for the planner. The command line, the page and the tests all use it. No other code makes rows from entities.

## From the entities to a clock

| Step | What it does | Where |
| --- | --- | --- |
| Source | Gives the entities of a paste (`sourceOfPaste`) or of records (`sourceOfBuild`) | `src/resolve/source.ts` |
| Kind | `toEntity` makes each entity one of the 13 kinds, with only the settings that the import reads | `src/resolve/to-entity.ts` |
| Context | `contextOf` puts the entities in their places and joins the belts | `src/resolve/resolve.ts` |
| Rows | `resolve` runs the steps of the import with what the user stated. Each step records if it used a statement, and the calculated value | `src/resolve/resolve.ts`, `src/import/` |
| Result | `statedValuesOf` and `missingOf` give the list `stated`, and `status`: `ready` or `partial` | `src/resolve/result.ts` |
| Read | `readStoredBuild` adds the `config` to a ready result. A partial one has `missing` and no `config` | `src/layout-build/read.ts` |
| Page | The worker answers `layout-read` with this read, and the page generates from its `config` | `clock-generator-ui/src/worker/layoutQueries.ts` |

A stated value goes into the step that calculates the value, and not onto the finished rows. So all that depends on it, such as a
suggested target, follows it. When the user clears the value, the calculated one counts again.

[Entity records](entity-records.md) says what a record holds. [Builds of the Layout view](layout-build.md) has the rules for each
statement, and [Model of the Layout view](layout-view-model.md) says what a part of the page gets.

## Who may import what

| Code | May not | What stops it |
| --- | --- | --- |
| `src/resolve/` | Import what reads a saved build, the entry of the import, or the browser and light entries | `checkResolve` |
| A step in `src/import/`, which is each file but `index.ts` | Import `src/resolve/` | `checkResolve` |
| All other code of the engine | Run a step that calculates rows: `assemble`, `assemble-belts`, `assemble-build`, `assemble-output-lines`, `flows`, `flows-lanes`, `flows-solve` and `geometry` in `src/import/`. It may name their types | `checkRowSteps` |
| The records, `src/blueprint-io/` and `src/build/` | Import a layer above them | `checkRecords` |
| The Layout view outside its `model/` folder | Read a field of a saved build or of a read | The ESLint rule `standard/layout-model` |

The first four are in `clock-generator/scripts/engine-boundaries.js`. `npm run build` of the engine runs them, and
`tests/scripts/engine-areas.test.ts` has a forbidden import for each. The last one runs in `npm run lint:types` of the page, and
`layoutModelRule.test.ts` tests it. When you add a step that calculates rows, add its file to `rowSteps` in the script.

Tests may import each of these modules.

## What tests it

| Question | Test |
| --- | --- |
| Does each kind count what is stated, and stop when it is cleared? Is an edited build a fresh paste of itself? | `src/build/edits/every-kind.test.ts` |
| Does a saved sample give what its paste gives, also after edits? | `src/stored-build/samples.test.ts`, `src/build/edits/samples.test.ts` |
| Does the simulator run with the same values? | `tests/import/core-values.test.ts` and `import_values_tests.rs`. See [Compare the values with the core](entity-records.md#compare-the-values-with-the-core) |

In `every-kind.test.ts` the type of `CASE_OF` needs an entry for each kind, so a new kind does not compile there without one.
