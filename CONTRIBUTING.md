# Contributing

Install packages, choose checks for your change, and open a pull request. Maintainer guides and deeper reference sections follow the main path.

## Installing

The root `package.json` declares `clock-generator` and `clock-generator-ui` as npm workspaces with one root `package-lock.json`.

- `npm ci` in the root folder or in `clock-generator-ui/` installs packages for both workspaces. Most packages go into root `node_modules`, and engine-specific versions go into `clock-generator/node_modules`.
- `npm ci` in `clock-generator/` installs only the engine's packages and removes the page's until the next root `npm ci`.
- Building the simulator add-on or UI WebAssembly module requires Rust: see [Install Rust](clock-generator-core/README.md#install-rust) and [Run the UI locally](docs/maintainer/run-the-ui-locally.md).
- After changing a dependency, update the lock file with CI's npm version (from the `npm:` line in CI logs): `npx -y npm@11.21.3 install --package-lock-only` in the root. Older npm versions drop fields they do not know.
- Leave `packageManager` and `devEngines` out of the root `package.json`. With npm in either field, `actions/setup-node` caches packages automatically, including in jobs that hold site secrets.
- `typescript` is TypeScript 6 (`@typescript/typescript6`) for ESLint and scripts, and `@typescript/native` is TypeScript 7. The `tsc` command must resolve to version 7; a test checks the lock file for it.

## Choose checks for the change

See [Testing](docs/maintainer/testing.md) for where a test belongs and how to verify a replacement catches the same fault, [CI checks](docs/maintainer/workflow-variables-and-secrets.md#ci-checks) for what GitHub runs, and the [game verification guide](clock-generator/tests/game/README.md) for Factorio runs.

Run commands from the package they belong to. Engine commands below run from `clock-generator/`.

| Change | Verification | Blast |
| --- | --- | --- |
| Documentation only | Check changed links and command paths; `npm run test:docs` ([docs checks](docs/README.md#checks)). Simulation and game runs are unnecessary. | not needed |
| File moves, import paths, fixture catalog, test/build configuration | `npm run test:typecheck`, `npm run build`, `npm run lint`, `npm run knip`, `npm run knip:prod`, and `npx vitest list --config vitest.game.config.ts --filesOnly`. Run affected simulator tests. | engine files or import paths: yes, `ci: Rec summary` or zero-change expected; catalog or configuration only: not needed |
| Shared Lua capture or a probe | Type-check, run helper unit tests and affected mechanic game tests. Preserve observation/intervention ordering and capture windows. | not needed |
| Simulator mechanic | Affected unit tests and a targeted game comparison when Factorio is available. Include generation tests when clock selection or windows change. | yes |
| Clock planning or selection | Affected generation tests and relevant clock throughput/recovery game cases when available; where a job's result moves, a new record and a `MOVES.md` entry ([the record](#the-record-of-the-blast-jobs)). | yes |
| Samples or fixture configs | Affected generation tests and the samples' game cases when available; the record of the jobs they feed (a new sample or fixture is a new record file). | selective: the jobs they feed |
| UI | UI lint/type checks and affected UI tests. Build when imports or package integration change. After a change to what the worker posts, [refresh the worker references](#the-uis-worker-references). | not needed |

- Use `npm test -- <file>` for unit tests and helper tests, and `npm run test:generation -- <file>` for generation tests. Both compile `dist/` first; Vitest started directly stops when `dist/` is older than `src/`.
- A test of `npm test` that replaces a module (`vi.mock`) or loads the engine again (`vi.resetModules`) runs the source instead: list it in [`ci/source-tests.ts`](clock-generator/ci/source-tests.ts).
- A new test file runs apart from all others. When it takes under a second and leaves nothing behind, add it to [`ci/shared-tests.json`](clock-generator/ci/shared-tests.json) (rules in [Running tests](clock-generator/README.md#running-tests)).
- Start with checks that cover the change and broaden only when failures or cross-component edits justify it. Broad sample sweeps, the full game suite and repeated full runs add little to a scoped change.
- `npm run test:typecheck` checks simulator and game test code without running Factorio. Ordinary CI has no Factorio installation, so report which checks ran and which were skipped; a skipped game test is not game verification.

## Pull requests

Ordinary pull requests are squashed into `master` with only the title and number and an empty commit body. `master` must stay shippable after every merge. A release into `prod` and its return into `master` keep merge commits ([Release a version](docs/maintainer/release-a-version.md)). The pull request description stays on GitHub, where releases read it. These rules hold for every pull request.

### Branch and type

Name the branch `<type>/<slug>` with a slug of at most five kebab-case words and no issue number (the title carries it), for example `fix/moving-belt-pickup`. Every typed branch starts from `master` and merges back into `master`, except parts of [a large change](#a-large-change-on-a-feature-branch) and `release/<slug>` branches into `prod` ([Release a version](docs/maintainer/release-a-version.md)). The type says what the change does for the user:

| Type | The change | User changelog |
| --- | --- | --- |
| `feature` | adds, changes or removes something the user can do or see, samples included | Added, Changed, Removed |
| `fix` | makes a result the user sees right where it was wrong | Fixed |
| `perf` | keeps the results and makes them faster or smaller | Changed |
| `refactor` | keeps the results and changes the code: shown by `ci: Rec summary` or a zero-change blast | none |
| `test` | adds or changes tests, fixtures or game coverage only | none |
| `docs` | changes documentation only | none |
| `chore` | changes tooling, CI or scripts: nothing the user sees | none |
| `release` | prepares and dates a version | writes its section |

A pull request with an entry for `CHANGELOG.md` is a `feature`, `fix` or `perf`. Split mixed types when parts can merge apart; otherwise use the type with the most user impact (`fix`, then `feature`, then `perf`).

### Title

`<type>: <what changed>`, at most 72 characters, with the issue number last when there is one: `fix: infinity chest gives up its last-sorted item first (#617)`.

### Body

Copy the matching template from `.github/PULL_REQUEST_TEMPLATE/`, fill every slot, and pass it with `gh pr create --body-file <file>` (`--template` works only in an interactive terminal):

| Template | Types |
| --- | --- |
| `change.md` | `feature`, `fix`, `perf` |
| `refactor.md`, `test.md`, `docs.md`, `chore.md`, `release.md` | the type of the same name |

Leave no `{…}` placeholder behind. Keep the visible body to about 25 lines and put longer lists in a `<details>` block. Write whole sentences, also in lists, with the reason in the same sentence ("since", "so"). Use no semicolons, and no arrows outside a sketch. Name things as they look on the page or in the game, and give code names only where a reviewer will look for them. Say what happens, name an unchanged thing only where a reader would worry about it, and state openly what is in doubt or was not tested.

The slots that carry a rule:

- **Summary** (`What moved` in `docs.md`, `What it covers` in `test.md`): two to five sentences. Start with what the change does for the user or what was wrong (or what contributors notice). Then say "Previously ... Now ...". Add a sketch only when it shows more than the sentences, and put extra reviewer detail in `<details>`.
- **Blast**: `ci: Rec summary`, `zero-change`, `<N> jobs moved` with the jobs listed, `selective: <jobs>`, or `not run: <reason>`. The Blast column of [Choose checks for the change](#choose-checks-for-the-change) says when one is needed; where it says not needed, write `not run:` and the row. A pull request claiming unchanged behavior proves it with `ci: Rec summary` or a zero-change blast of its own. `ci: Rec summary` means the check passed and no file in [the record](#the-record-of-the-blast-jobs) changed; it proves recorded builds give the same clocks and results, not unrecorded builds, user-facing texts or Generate runtime (a local `blast.sh compare` also counts text-only changes). It generates nothing on docs-only pull requests and does not run on branches other than `master` or `prod`.
- **Evidence**: the strongest check available, each result as a sentence with its comparison ("after 62 ticks the chest has 94 scrap, previously 61"): game recording against the simulator, failing-then-passing test, moved blast jobs, or UI screenshot right after the sentence it shows. Write `factorio: not run` when no game ran.
- **Checks** (`chore.md`): the commands run, each result written as in Evidence.
- **Impact**: the door (two-way, or one-way and what cannot be undone) and what it affects (whose builds, saved configs, CI time, or none).
- **Version**: `none` for every pull request except a release, which carries the bump ([Release a version](docs/maintainer/release-a-version.md)).
- **Changelog** (every template except `release.md`): exact entries one per line below `**Changelog:**`, or `none: no user impact` on that line. Each entry is `- <Added|Changed|Fixed|Removed>: <area>: <change>` (see [Changelogs](#changelogs)).
- **Overview** (`release.md`): two to four whole sentences on what the release changes for the user, in the order simulation, generation, blueprint, ui, above the list of shipped pull requests.

### Changelogs

Changelogs and pull requests say "user", never "player".

- `CHANGELOG.md` is shown in the app and lists only what a user notices under Keep a Changelog headings, one entry per change: `<area>: <change>`, at most 15 words after `<area>:` and no full stop. Describe what the user meets in their own build: name the item, field or result that changes, never a sample, scaffold or test build, and omit field names, geometry, mechanisms and reasons. Areas:
  - `simulation`: how the game is modelled
  - `generation`: which potential clocks are found, and which becomes the selected clock
  - `blueprint`: what the user takes into the game
  - `ui`: everything else the user sees on the page

  `- simulation: builds where several inserters share a single machine are now updated in the game's order`

  Only two pull request kinds edit `CHANGELOG.md`: a release into `prod` (urgent fixes included) and its return into `master` from `chore/return-<version>`. Every other pull request puts its entries in the **Changelog** slot of its description (`- Fixed: simulation: ...`), which `clock-generator/scripts/changelog/check.js` enforces. Releases collect and merge those entries into themes.
- `clock-generator-recorder/changelog.txt` is a developer log (one line per change; may name recording fields). Recorder changes are `chore` or `test`.
- The Rust engine has no changelog of its own; its [old log](clock-generator-core/CHANGELOG.md) is not continued.

## Coding standard

Lint rules are enforced in [clock-generator/eslint.config.mjs](clock-generator/eslint.config.mjs) and [clock-generator-ui/eslint.config.js](clock-generator-ui/eslint.config.js). `npm run lint` runs without type information (lower memory, does not report unused `eslint-disable` comments). `npm run lint:types` adds type-aware rules (function naming options and the UI feature-entry rule); GitHub's `Code checks` runs `lint:types`.

- **Naming:** `snake_case` for variables, parameters, properties, accessors, enum names and enum members (`_` and leading `_` allowed on unused variables/parameters; `UPPER_CASE` allowed on `const` variables and `readonly` class properties). `PascalCase` for classes, interfaces, type aliases, type parameters, React components, React contexts, and in `clock-generator`, `const` Zod schemas (`*Schema`) and exported type-companion `const` values. `camelCase` for functions, methods, React hooks (`useX`), and callable variables, parameters and properties.
- **Non-owned and persisted names:** Never rename external APIs, library/DOM/Node/React/MUI/CSS option keys, wire/JSON/Lua/Sidecar/N-API/WASM boundaries, worker messages, or persisted configuration, record, export, share-link or browser-storage keys without a dedicated migration. Boundary exemptions live in the ESLint configs above.
- **File length:** Keep non-test, non-generated source files at or under 800 lines.
- **Comments:** Explain reasons, game facts or caller contracts, keep exported API docstrings short, and delete restatements. Put history (issue/PR numbers, versions, dates, changelog narration, retired terms) in commits, PR bodies, `MOVES.md` or docs.
- **Helpers and dependencies:** Prefer platform built-ins first, then an existing dependency (`zod`, `fp-ts`, React, MUI), then one small well-known library. Measure bundle size and pin an exact version for any new engine runtime dependency; show unchanged results (`ci: Rec summary` or a zero-change blast) for any replacement that could affect generation or simulation.
- **Strategy names:** Name strategies after genuine practices supported by read sources (citing only read sources), keep established Factorio terms (for example, subtick clock), and otherwise use plain language.

## Reuse shared UI components

Use the shared component for a kind of input everywhere it appears, including dialogs. Add variants as props on the shared component. In review, treat a one-off duplicate as a defect.

- Item, fluid and recipe: [ItemPickerField.tsx](clock-generator-ui/src/controls/ItemPickerField.tsx) uses [FilterItemPicker.tsx](clock-generator-ui/src/controls/FilterItemPicker.tsx).
- Setpoint rate: [SetpointRateField.tsx](clock-generator-ui/src/controls/SetpointRateField.tsx).
- Copies and numbers with units: [NumberField.tsx](clock-generator-ui/src/controls/NumberField.tsx), with [copiesProblem.ts](clock-generator-ui/src/utils/copiesProblem.ts) for copy checks.
- Quality: `QualityField` and quality icons in [QualityBadge.tsx](clock-generator-ui/src/controls/QualityBadge.tsx).
- Entity labels: [entityLabel.ts](clock-generator-ui/src/utils/entityLabel.ts) for text, [EntityBadge.tsx](clock-generator-ui/src/components/EntityBadge.tsx) for badges and [EntitySelector.tsx](clock-generator-ui/src/components/EntitySelector.tsx) for selection.

## Maintainer guides

Operational, publishing and release documentation lives in `docs/maintainer/`:

- [Testing](docs/maintainer/testing.md) — fault-first test design, focused checks and reading test results
- [Run the UI locally](docs/maintainer/run-the-ui-locally.md) — local Vite server with your engine and simulator build
- [Workflow variables and secrets](docs/maintainer/workflow-variables-and-secrets.md) — CI checks, Rust core builds, shard durations and secrets
- [How the site is published](docs/maintainer/site-and-sidecar-publishing.md) — `master` previews, `prod` releases, tested-tree reuse and Cloudflare hosting
- [Release a version](docs/maintainer/release-a-version.md) — release, urgent fix and `chore/return-<version>` steps
- [Redeploy the site by hand](docs/maintainer/redeploy-the-site-by-hand.md) — recovery redeploy of the latest released tag
- [Move the site to Cloudflare](docs/maintainer/move-the-site-to-cloudflare.md) — one-time Cloudflare migration and legacy Vercel redirect
- [Documentation index](docs/README.md) and [Glossary](docs/maintainer/glossary.md) — doc checks, DITA maps and settled terms

---

## Where files belong

- `clock-generator-core/`: Rust simulator core (cargo workspace). Compiles to WebAssembly for the UI and a native add-on for Node/blasts: see [its README](clock-generator-core/README.md).
- `clock-generator/resources/config-samples/`: general clock builds, one folder per target item, indexed by `config_paths`.
- `clock-generator/tests/game/mechanics/`: isolated game experiments, fixture configs/scaffolds and probes, indexed in `tests/game/helpers/fixture-paths.ts` (separate from `config_paths`).
- `clock-generator/tests/game/builds/`: generated-clock throughput and recovery checks.
- `clock-generator/src/harness/`: reusable Factorio recording infrastructure for CLI and tests.
- Simulator regressions stay near their implementation and may read game fixtures without launching Factorio.
- Full raw recordings and generated probe sources go in the ignored `clock-generator/.scratch/<topic>/<run>/`, not beside committed fixtures.
- `clock-generator/scripts/`: sweeps, capture helpers and engine-check tools, each documented in its file header:
  - `blast/blast.sh`: full sample/fixture generation and hashing (`run`, `compare`, `same`, `record`; `--explore`, `--log` per [MAKER-LOG.md](clock-generator/scripts/blast/MAKER-LOG.md)). Locks its output folder (`BLAST_LOCK` shares a lock) and keeps temporary files under the cache.
  - `blast/record.py` (via `blast.sh record write|check`): manages [`clock-generator/record/`](clock-generator/record/README.md).
  - `replay/replay.sh`: no-search replay check of every blast job's selected clock against a parent-commit base (`record`, `check`, `explain`; `--losses`).
  - `native/run-lane.sh`: one Factorio lane over game test cases (at most four harness Factorio processes); `native/expected-from-blast.py` and `native/check.cjs` compare captures against blast results.
  - `compare-backward-scheduling.js`: compares the Backward Scheduling walk against the simulator on every recorded build; `backward-scheduling-differences.json` lists known differences with causes.
  - `docs/`: doc generators and checks (`npm run docs:fields`, `docs:game-labels`; see [docs/README.md](docs/README.md#checks)).
  - `changelog/`: `check.js` validates PR Changelog slots; `entries.js` lists entries since the last release.
  - `worktree/setup.sh`: gives a worktree its own `node_modules`; `worktree/orphans.sh` lists or stops leftover vitest and harness Factorio processes.

### Where to change a decision

The [app shell](clock-generator-ui/src/app/App.tsx) connects four UI features. Keep navigation and build replacement in [the opening's view context](clock-generator-ui/src/app/useBuildViewContext.ts). Pass host dependencies such as results storage from the shell. Production code outside the shell and its entry point cannot import the shell.

| UI entry | What changes here | What comes from elsewhere |
| --- | --- | --- |
| [Import](clock-generator-ui/src/features/import/index.ts) | File and clipboard entry, paste box, examples and export menu | The shell supplies profile storage and opens pasted blueprints in the Layout view |
| [Configuration](clock-generator-ui/src/features/configuration/index.ts) | List forms, entity drafts and bulk inserter edits | The form applies each patch to current rows |
| [Generation](clock-generator-ui/src/features/generation/index.ts) | Worker ownership, cancellation, replay and progress | Search issues tickets and the [worker adapter](clock-generator-ui/src/worker/ordinaryTasks.ts) translates replies |
| [Results](clock-generator-ui/src/features/results/index.ts) | Clock selection, comparison, timing and playback | Search publishes rank and the shell supplies storage |

Keep each feature's components, hooks and tests together. Use `@/` for paths from the UI source root and import named exports from a feature's `index.ts` (such as `@/features/configuration`); use relative imports inside the same feature. `npm run lint:types` checks resolved imports and re-exports; update test mocks when moving an entry point. Generation, Copy and storage use [the selection rules](clock-generator-ui/src/features/results/selection.ts) through `@/features/results/selection` without loading the screen, and [saved editor operations](clock-generator-ui/src/features/configuration/editor/index.ts) have their own entry to apply patches without loading dialogs.

Shared entity fields go in [components/fields](clock-generator-ui/src/components/fields) as prop-driven components. Reusable UI primitives such as [SelectField](clock-generator-ui/src/controls/SelectField.tsx) and [AppDialog](clock-generator-ui/src/controls/AppDialog.tsx) go in `src/controls`. The [UI boundary check](clock-generator-ui/scripts/ui-boundaries.ts) checks for cycles: controls cannot reach features, and neither may import the app shell, [browser storage](clock-generator-ui/src/hooks/browserStorage.ts), or saved-build/results adapters.

In the engine, start at the operation you need: [Plan](clock-generator/src/crafting/plan/index.ts) (feasibility and balance), [Allocation](clock-generator/src/crafting/plan/allocation/index.ts) (cycle counts), [Installation](clock-generator/src/crafting/installation/index.ts) (window grouping and blueprints), [Assessment](clock-generator/src/crafting/assessment/index.ts) (evidence and verdicts), and [Search](clock-generator/src/crafting/search/index.ts) (attempt scheduling and ranking). Keep the [Node adapter](clock-generator/src/node/index.ts) out of browser, light, worker and coordinator graphs. The [engine build](clock-generator/scripts/engine-boundaries.js) checks source and emitted dependencies for cycles; [The resolved build](docs/maintainer/resolved-build.md) states who may import build-resolution steps; `npm run lint:types` checks resolved engine imports.

A new file of `src/crafting/` goes into the folder of the part of the engine it belongs to, and a test goes into the folder of the code it checks. The build fails when a file lies directly in `src/crafting/`:

| Folder | What it holds |
| --- | --- |
| `plan` | Whether a build can reach its target, the swings of each inserter and the items of each drill, and the planning runs |
| `facts`, `graph` | What the planner knows about a build, and the build as a graph of machines, belts and inserters |
| `sequence` | Cycle counts, and the history of transfers and states of a run |
| `clock` | The clock itself, its signals and its strategies |
| `candidates` | The ways to make another clock for a build |
| `backward-scheduling` | A clock calculated from the output back to the input, with a walk through the build that checks it |
| `generate` | Making one clock and shortening its windows |
| `alternatives` | Trying and comparing the clocks of a build |
| `search` | Which attempts run, and how clocks are ranked |
| `trial` | Running a finished clock to see whether it holds |
| `assessment` | The evidence for a clock and the verdict on it |
| `shared-lanes` | Belt lanes that several copies of a build use together |
| `rule-calls`, `wake-ups` | Whether a clock is worth it for an inserter, and the wakeups and stock of a run |
| `run-log` | What a run reports while it works |
| `explain` | Why a clock is as it is, such as the reason why it is not stable |
| `installation` | Enable windows as combinators, and the blueprint |
| `names` | How inserters, machines and builds are named |
| `builds` | Tests that make or load whole builds |
| `fixtures` | Data that the tests read |

[engine-areas.json](clock-generator/scripts/engine-areas.json) names the one test helper allowed outside those folders and the modules private to their own folder.

Only a context's `index.ts` may forward an imported name; other callers import definitions directly. Keep [file loading](clock-generator/src/config/loader.ts) out of the [configuration entry](clock-generator/src/config/index.ts) so browser consumers do not pull in Node.

Search for `Source of truth` at the decision itself. Keep the rule there and point callers to it:

- **Which error wins for a closed job?** [Request::read_for_job](clock-generator-core/crates/core/src/contracts/request.rs) rejects malformed input before looking up the job ([single call test](clock-generator-core/crates/job/tests/single_calls.rs)).
- **Which clock stays selected?** [selectionAfterRun](clock-generator-ui/src/features/results/selection.ts) matches picks across list updates and restores; [Results](clock-generator-ui/src/features/results/index.ts) displays that selection. Test duplicate clock IDs and reordered lists.
- **Which ordinary search runs next?** Change admission in [gates.ts](clock-generator/src/crafting/search/ordinary/gates.ts) and order in [planner.ts](clock-generator/src/crafting/search/ordinary/planner.ts). Keep [planner examples](clock-generator/src/crafting/search/ordinary/planner.test.ts) and [worker requests](clock-generator-ui/src/features/generation/useSimulationWorker.test.ts) independent.
- **What does an inserter edit replace?** [applyInserterEdit](clock-generator-ui/src/features/configuration/editor/inserters/inserterEdits.ts) applies single or bulk edits (omit untouched fields; send explicit `undefined` to clear an optional setting). [useInserterRule](clock-generator-ui/src/components/fields/useInserterRule.ts) keeps pending rules through refreshes.
- **Which Check reply counts?** [PendingChecks](clock-generator-ui/src/utils/checkThenGenerate.ts) owns request, worker and promise; a replacement worker inherits the request number. Test stale-worker replies and superseded checks.
- **What will Undo restore?** Use [rowEdits](clock-generator-ui/src/utils/configForm/rowEdits.ts) for row operations and previews. For build switches, test [the app](clock-generator-ui/src/app/App.test.tsx) with two clocks, missing saved records and identical inputs across builds.
- **Does a belt lane line up?** Exercise geometry in a [configuration test](clock-generator/src/config/military-lanes.rule.test.ts) and keep [loaded build and generated clocks](clock-generator/src/crafting/alternatives/military-science.test.ts) inside the group that needs them so lane checks run alone.

## The record of the blast jobs

[`clock-generator/record/`](clock-generator/record/README.md) holds one committed JSON file per blast job (the selected clock and every clock weighed). CI's `Rec summary` regenerates every job in two shards and compares them field by field ([CI checks](docs/maintainer/workflow-variables-and-secrets.md#ci-checks)). See [`record/README.md`](clock-generator/record/README.md) for regeneration commands, properties and per-job checks.

**A selected clock never gets worse unless `MOVES.md` says so.** `Rec summary` compares each job's selected clock against the pull request base and fails if one got worse without being named in the lines added to [`record/MOVES.md`](clock-generator/record/MOVES.md). Worse means:

- the job generated before and now fails (`error`);
- the verdict ranks lower (`stable`, then `no recovery`, then `unstable`);
- `holds` went from true to false;
- `rate` is lower;
- `wake_ups` (inserter wakeups a minute) is higher.

Check locally with `python3 scripts/blast/record.py worse --base <base record folder> --moves <added MOVES.md lines>` from `clock-generator/`. When a pull request changes selection or results on purpose, regenerate `record/` ([Regenerating it](clock-generator/record/README.md#regenerating-it)) and add a [`record/MOVES.md`](clock-generator/record/MOVES.md) entry naming each moved job and why. A pull request that moves no record changes no file in `record/`.

### Which test a check belongs in

| The check | It goes in | Why |
| --- | --- | --- |
| What the generator selects or computes for a sample or fixture as it is (verdict, rate, period, wakeups, windows, clock hash) | nothing: the record holds it | a moved value is a changed file in `record/` and a `MOVES.md` entry, not a hand-edited assertion |
| The same for a sample with an option set (belts with backpressure, an ingredient out of the period) that a game recording is tied to or a test pins | a job of the `variants` group: an entry in [`variant-jobs.ts`](clock-generator/tests/game/builds/variant-jobs.ts) naming the recording or test | the job gets the record and every property; the generation test goes |
| Something that must be true of every job's result, whatever the build | a property in [`record-properties.ts`](clock-generator/tests/game/builds/record-properties.ts) ([The properties](clock-generator/record/README.md#the-properties)) | one definition, run on every clock of every job |
| A game recording's clock | its `*-clock-controls.json` entry; `clock-controls.test.ts` checks the hash against the record | no generation of its own |
| What a test of a recorded build checked that the record does not hold (expected text, decider description, always-on reasons, fuel view, relation between fields) | a per-job check in [`job-checks/`](clock-generator/tests/game/builds/job-checks/) ([Per-job checks](clock-generator/record/README.md#per-job-checks)) | runs in the record shard on the already-generated result instead of generating a second time |
| An option or search the record does not run (changed config, explicit search, start-dependence override, ranking such as speed-80 agricultural), or a hand-made clock / direct call | a generation test (`*.generation.test.ts`), one generation shared in the file | avoids adding a record job no recording needs |
| A function or rule that needs no generation | a unit test (`npm test`) | runs on every pull request in seconds |

Never edit a record job file by hand: `record write` makes it, and `blast.sh record check` fails on any missing or extra file.

### Generation test runtime

See [clock strategies](clock-generator/docs/clock-candidates.md) for strategy purposes and removal evidence, and [Share a generation without sharing changes](docs/maintainer/testing.md#share-a-generation-without-sharing-changes) for sharing rules. Duplicate verification is shared within a generation; input-starvation and output-blockage recovery remain required, and a matching window count alone does not prove identical behavior.

- Share one `beforeAll` generation per unmodified build within a file (never across files or persisted caches). Keep changed configs, explicit searches and start-dependence overrides independent.
- If another file needs the selection of an already-generated build, move the check into the file that generates it and keep a small guard test that the check still runs there.
- Reduce repeated work instead of adding workers; preserve every case, phase, clock offset and recovery check. CI splits generation files into two shards (`Gen 1/2`, `Gen 2/2`) without splitting a file, and uploads JUnit reports that include shared `beforeAll` time.
- For local timing comparisons, run the same cases before and after with identical Node version, worker count (`--maxWorkers=1`) and load, and compare elapsed and CPU time:

```bash
npm run test:generation -- src/crafting/builds/logistic-science.generation.test.ts \
  --maxWorkers=1 --reporter=default --reporter=json \
  --outputFile=.scratch/test-results/generation-after.json
```

## The UI's worker references

[`clock-generator-ui/src/test/worker-reference/`](clock-generator-ui/src/test/worker-reference/) holds six files for three site examples opened as Layout builds (`src/test/workerReferenceExample.ts`, built from each sample's blueprint and answers by `scripts/example-layout.ts`): `utility` (utility science 120), `chemical` (chemical science 240, shared foundry) and `electromagnetic` (electromagnetic science 330).

- `<name>.json.zst`: every worker message for one generation of the example's Layout build (plan, primary run, tasks), then selected clock and clock order, with typed columns and explicit `undefined` values tagged.
- `<name>-check.json`: the example's Check output from `validateConfig` through the Rust core for that Layout build.

| Reader | What it compares | CI job |
| --- | --- | --- |
| `src/worker/core.samples.test.ts` and `src/worker/coreUtility.samples.test.ts` (`npm run test:samples`) | generation files | `UI samples` |
| `src/worker/coreCheck.test.ts` (`npm run test:fast`) | Check files | `UI unit` |
| `scripts/generate-in-browser.mjs` (`npm run test:browser`) | generation files without their last entry, in Chromium (each example opened in the Layout view) | `UI browser` |

The browser check is strictest: a missing member versus `undefined` is a difference there. No reader treats a blueprint string as changed when only the generator version differs.

Refresh after changing what the worker posts, how the three examples' Layout builds are read, or what the engine generates or checks for them. The three science samples also have format 2 blast jobs in the record, so an engine change that moves them moves the record too, with its entry in `record/MOVES.md` ([the record](#the-record-of-the-blast-jobs)). From `clock-generator-ui/`:

```bash
npm ci
npm run build -w clock-generator
npm run build:core
npm run refresh:worker-reference
```

The refresh prints `unchanged` or lists each `added`, `removed` or `changed` path and writes only changed files (preserving text format and ignoring version-only blueprint differences). No test runs the refresh or writes its own expected values. Commit the written files and list each printed path and reason in the pull request body.

## A large change on a feature branch

Use a feature branch only when a change needs several pull requests whose early parts would leave `master` unshippable. Every other change merges into `master` directly.

1. Create `feature/<slug>` from `master` and push it.
2. Branch each part as `<type>/<slug>` from the feature branch and open its pull request with `gh pr create --base feature/<slug>`. The title, template, review and squash are the same as for `master`.
3. Wait for each part's checks before merging, because GitHub requires none on a feature branch. `Gen summary` and `Rec summary` do not run there (all other checks do, even on docs-only parts); after an engine change, run `gh workflow run test.yml --ref <type>/<slug>` and compare a local blast with [the record](#the-record-of-the-blast-jobs).
4. Merge `master` into the feature branch often with a merge commit (no pull request) and start checks with `gh workflow run test.yml --ref feature/<slug>`.
5. Preview the branch in a browser with `gh workflow run preview-release.yml -f branch=feature/<slug>`. The run summary shows the address, which is public and changes only when you run this command again.
6. When the full change can ship, open a pull request from `feature/<slug>` into `master` so all checks run (including `Gen summary` and `Rec summary`), repeating the **Changelog** entries of all parts because releases read only pull requests into `master`.
