# Contributing

## Pull requests

An ordinary pull request is squashed: its commit on `master` has only the title with the number, and an empty body. A
release into `prod` and its return into `master` keep a merge commit. The description stays on GitHub, where a release
reads it. Write both for someone reading them later. These rules hold for every pull request, whoever writes it.

### Branch and type

Name the branch `<type>/<slug>`, the slug at most five words in kebab-case and without the issue number (the title
carries it): `fix/moving-belt-pickup`. Every typed branch is made from `master` and merges back into it. The one exception
is a part of [a large change](#a-large-change-on-a-feature-branch). `release/<slug>` is the branch of a release pull request, which merges into `prod`
(see [Releasing](#releasing)). The type says what the change
does for the user, the person generating clocks:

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

A pull request with an entry for the user changelog (`CHANGELOG.md`) is a `feature`, `fix` or `perf`.
Split a pull request that mixes types when its parts can merge apart; otherwise give it the type with the most user
impact: `fix`, then `feature`, then `perf`.

### Title

`<type>: <what changed>`, at most 72 characters, with the issue number at the end when there is one:
`fix: infinity chest gives up its last-sorted item first (#617)`.

### Body

Start from the type's template in `.github/PULL_REQUEST_TEMPLATE/`: copy it, fill it and pass it with
`gh pr create --body-file <file>` (`--template` works only in an interactive terminal):

| Template | Types |
| --- | --- |
| `change.md` | `feature`, `fix`, `perf` |
| `refactor.md`, `test.md`, `docs.md`, `chore.md`, `release.md` | the type of the same name |

Fill every slot; a `{…}` placeholder left in shows a rule was skipped. The visible body fits on one screen, about 25
lines: put longer lists in a `<details>` block.

Write whole sentences, also in lists, as you would tell a colleague. Give the reason in the same sentence ("since", "so").
Use no semicolons, and no arrows outside a sketch. Name things as they look on the page or in the game, and give a code
name only where a reviewer will look for it. Say what happens. Name an unchanged thing only where a reader would worry
about it. Say openly what is in doubt or was not tested.

The slots that carry a rule:

- **Summary** (What moved in `docs.md`, What it covers in `test.md`): two to five sentences. The first says what the change
  does for the user, or what was wrong. When only contributors notice the change, say what they notice, or that nobody
  notices anything. Then say how it was and how it is: "Previously ... Now ...". Add a sketch only when it shows more than
  the sentences. What else a reviewer needs goes below in a `<details>` block.
- **Blast**: `ci: Rec summary`, `zero-change`, `<N> jobs moved` with the jobs listed, `selective: <jobs>`, or
  `not run: <reason>`. The Blast column of [Choose checks for the change](#choose-checks-for-the-change) says when one is
  needed; where it says not needed, write `not run:` and the row. A pull request that says behavior is unchanged shows it
  with `ci: Rec summary` or with a zero-change blast of its own.
  - `ci: Rec summary` says that this check passed and that the pull request changes no file of
    [the record](#the-record-of-the-blast-jobs). It proves that every recorded build still gives the same clocks and results.
  - It does not prove anything about a build that is not in the record, about the texts that a user reads, or about
    the time that Generate takes. A blast of your own, compared with `blast.sh compare`, also counts the clocks whose
    text alone changed. The check generates nothing on a pull request that changes documentation only, and does not run on
    one into a branch other than `master` or `prod`.
- **Evidence**: the best there is: a game recording that agrees with the simulator, the test that failed and now passes,
  the jobs the blast moved, a screenshot of the UI right after the sentence it shows. Give each result as a sentence with
  its comparison: "after 62 ticks the chest has 94 scrap, previously 61". Write `factorio: not run` when no game ran: a
  skipped game test is not game verification.
- **Checks** (`chore.md`): the commands run, each result given as in Evidence.
- **Impact**: the door (two-way, or one-way and what cannot be undone) and what it affects (whose builds, saved configs,
  CI time, or none).
- **Version**: `none` for every pull request except a release, which carries the bump (see [Releasing](#releasing)) and
  writes the generator version.
- **Changelog** (every template except `release.md`): the exact entries, one a line below `**Changelog:**`, or
  `none: no user impact` on that line. An entry is `- <Added|Changed|Fixed|Removed>: <area>: <change>`
  (see [Changelogs](#changelogs)).
- **Overview** (release): two to four whole sentences on what the release changes for the user, in the order simulation,
  generation, blueprint, ui, above the list of pull requests it ships.

### A large change on a feature branch

Use a feature branch only for a change that needs several pull requests and whose first parts would leave `master` in a
state that cannot ship. Every other change goes into `master` directly.

1. Make the branch `feature/<slug>` from `master` and push it.
2. Make a typed branch for each part from the feature branch, and open its pull request with
   `gh pr create --base feature/<slug>`. The title, template, review and squash are the same as for `master`.
3. Wait for the checks of each part before you merge it, since GitHub requires none of them on a feature branch. `Unit tests`,
   `Code checks`, `Rust core`, `UI build`, `UI samples`, `UI browser`, `Docs checks` and `Changelog entry` run, also when the
   part changes documentation only. `Gen summary` and `Rec summary` do not run. After a change to the engine, start the
   generation tests by hand with `gh workflow run test.yml --ref <type>/<slug>`, and compare a blast of your own with
   [the record](#the-record-of-the-blast-jobs).
4. Merge `master` into the feature branch often, with a merge commit and without a pull request. A push to the feature
   branch starts no checks, so start them with `gh workflow run test.yml --ref feature/<slug>`.
5. To try the branch in a browser, start `gh workflow run preview-release.yml -f branch=feature/<slug>`. The summary of the
   run shows the address, which is public and changes only when you start this command again.
6. When the whole change can ship, open a pull request from the feature branch into `master`. All checks run there, the
   generation and record checks included. Its Changelog slot repeats the entries of all its parts, because a release
   collects entries only from pull requests into `master`.

### Changelogs

Changelogs and pull requests say "user", never "player".

- `CHANGELOG.md`, for the generator and its UI, is shown in the app. It lists only what a user notices, under the Keep a
  Changelog headings, one entry per change: `<area>: <change>`, at most 15 words after the area and no full stop. Describe
  the change as a user meets it in their own build: name the item, field or result that changes, never a sample,
  scaffold or test build (they are for testing, not for users); leave out field names, geometry, mechanisms and reasons. The areas:
  - `simulation`: how the game is modelled
  - `generation`: which potential clocks are found, and which becomes the selected clock
  - `blueprint`: what the user takes into the game
  - `ui`: everything else the user sees on the page

  `- simulation: builds where several inserters share a single machine are now updated in the game's order`

  Only two kinds of pull request change this file: one into `prod` (a release, an urgent fix included), and the return of
  a release into `master` from `chore/return-<version>`. Every other one gives its entries in the Changelog slot of its
  description, with the heading in front: `- Fixed: simulation: ...`. The release collects them and merges them into the
  few themes a user notices, one entry each. `clock-generator/scripts/changelog/check.js` checks a pull request against
  these rules.
- `clock-generator-recorder/changelog.txt` is a developer log: one line per change, which may name recording fields.
  Recorder changes are `chore` or `test`.
- The Rust engine has no changelog of its own: its commits and their pull requests tell what changed. Its
  [old log](clock-generator-core/CHANGELOG.md) is not continued, so add no line to it.

## Installing

The `package.json` in the root folder names `clock-generator` and `clock-generator-ui` as npm workspaces, with one
`package-lock.json` beside it.

- `npm ci` in the root folder or in `clock-generator-ui/` installs the packages of both. Most go into `node_modules` in the
  root, and those of which the engine needs another version into `clock-generator/node_modules`.
- `npm ci` in `clock-generator/` installs only the engine's packages and removes the page's. The engine's checks run after
  it, and the page's do not until the next `npm ci` in the root.
- After a change of a dependency, write the lock file with the npm version of CI, which the "npm:" line of its log names:
  `npx -y npm@11.21.3 install --package-lock-only` in the root. An older npm drops fields that it does not know.
- Leave `packageManager` and `devEngines` out of the root's `package.json`. With npm in either, `actions/setup-node` caches
  packages by itself, also in the jobs that hold the secrets of the site.
- `typescript` is TypeScript 6 (`@typescript/typescript6`), for ESLint and the scripts, and `@typescript/native` is version 7.
  The command `tsc` has to be version 7. The package behind version 6 brings a `tsc` too, and npm links that of the folder
  that sorts first. A test checks the lock file for it.

## Where files belong

- `clock-generator-core/`: the simulator core in Rust, a cargo workspace. The site's build compiles its WebAssembly module, and Node generation and the blast load its native add-on. Building the UI needs Rust: see [its README](clock-generator-core/README.md).
- `clock-generator/resources/config-samples/`: general clock builds, one folder per target item. `config_paths` is their named catalog and is used by sample sweeps.
- `clock-generator/tests/game/mechanics/`: isolated game experiments, fixture configs/scaffolds, and probes. Their catalog is `tests/game/helpers/fixture-paths.ts`, separate from `config_paths`.
- `clock-generator/tests/game/builds/`: generated-clock throughput and recovery checks.
- `clock-generator/src/harness/`: reusable recording infrastructure used by the CLI and tests.
- Simulator regressions stay near their implementation. They may read game fixtures without launching Factorio.
- Full raw recordings and generated probe sources belong in the ignored `clock-generator/.scratch/<topic>/<run>/`, rather than beside committed fixtures.
- `clock-generator/scripts/`: sweeps and capture helpers, and the tools for checking an engine change, each with its usage in its header:
  - `blast/blast.sh`: the blast: every sample and fixture generated, every clock exported and hashed (`blast.sh run`, `compare`, `same`, `record`; `run --explore` for the explored strategies, and `run --log` for the maker log of each job: [MAKER-LOG.md](clock-generator/scripts/blast/MAKER-LOG.md)). A run resumes its folder only with the same engine content, simulator sources, native add-on file and environment variables that change what it generates (`CLOCK_EXPLORE` for `--explore`, `CLOCK_CONFIRM_CUT=0` for the search with the confirmation cut off, `CLOCK_CUT_WAIT_JUMP=0` for the full wait during loss cuts); an unknown `CLOCK_*` or `CORE_*` variable stops it. A blast locks its own output folder (a second blast of the same folder stops), so two blasts side by side both run (`BLAST_LOCK` names one lock for blasts that must take turns); its temporary files are made under the cache, not in `/tmp`; `blast.sh same` leaves out the seconds of a job and of its checks. A run stops unless every job was claimed and written once, and it takes the jobs slowest first by the seconds of the last complete run on the machine, or by `ci/record-durations.json` before there is one.
  - `blast/record.py` (through `blast.sh record write|check`): the record in `clock-generator/record/`, one small JSON per blast job (the selected clock and every other clock it weighed), written from a blast run and checked against one in CI. See [`record/README.md`](clock-generator/record/README.md).
  - `replay/replay.sh`: the replay check of a change that must keep results identical: every blast job's selected clock run with no search (the as-built run, the planning run, a speed run and, with `--losses`, the supply losses), what every entity holds and shows hashed per period, and laid against a base recorded once on the parent commit (`record`, `check`, `explain`).
  - `native/run-lane.sh`: one Factorio lane over a list of game test cases, at most four harness Factorio processes on the machine; `native/expected-from-blast.py` and `native/check.cjs` check a capture's clocks against the blast's.
  - `compare-backward-scheduling.js`: lays the walk of the Backward Scheduling strategy against the simulator on every recorded build, for a change to either of them. `backward-scheduling-differences.json` holds the known differences with their causes, and the script fails on any other.
  - `docs/`: the documentation generators and checks (`npm run docs:fields`, `docs:game-labels`; see
    [docs/README.md](docs/README.md#checks)).
  - `changelog/`: `check.js` checks the Changelog slot of a pull request, and `entries.js` lists the entries since the last release.
  - `worktree/setup.sh` gives a worktree its own `node_modules` ([installing](#installing)); `worktree/orphans.sh` lists or stops a worktree's leftover vitest and harness Factorio processes.

The [game verification guide](clock-generator/tests/game/README.md) explains setup, fixture conventions, capture commands and measured evidence.

### Where to change a decision

The [app shell](clock-generator-ui/src/app/App.tsx) connects four UI features. Keep navigation and
build replacement in [the opening’s view context](clock-generator-ui/src/app/useBuildViewContext.ts).
Pass host dependencies such as results storage from the shell. Production code outside the shell
and its entry point cannot import the shell.

| UI entry | What changes here | What comes from elsewhere |
| --- | --- | --- |
| [Import](clock-generator-ui/src/features/import/index.ts) | File and clipboard entry, examples, paste questions, preview and confirmation | The shell supplies profile storage and the engine computes conversion options |
| [Configuration](clock-generator-ui/src/features/configuration/index.ts) | List forms, entity drafts and bulk inserter edits | The form applies each patch to current rows |
| [Generation](clock-generator-ui/src/features/generation/index.ts) | Worker ownership, cancellation, replay and progress | Search issues tickets and the [worker adapter](clock-generator-ui/src/worker/ordinaryTasks.ts) translates replies |
| [Results](clock-generator-ui/src/features/results/index.ts) | Clock selection, comparison, timing and playback | Search publishes rank and the shell supplies storage |

Keep each feature’s components, hooks and tests together. Use `@/` for paths from the UI source root
as you move code. Import named exports from a feature’s `index.ts` with a path such as
`@/features/configuration`. Use relative imports for files inside the same feature. The page's types lint
(`npm run lint:types`) checks resolved imports and re-exports. Update test mocks when moving an entry point.
Generation, Copy and storage use [the selection rules](clock-generator-ui/src/features/results/selection.ts)
through `@/features/results/selection` so they can match a clock without loading the screen.
[Saved editor operations](clock-generator-ui/src/features/configuration/editor/index.ts) have
their own entry for the same reason. They apply a patch without importing dialog components.

Entity fields and question panels for more than one feature go in
[components/fields](clock-generator-ui/src/components/fields) and
[components/questions](clock-generator-ui/src/components/questions). Pass them
what they need as props so they never read a feature's state.

Put reusable UI primitives such as [SelectField](clock-generator-ui/src/controls/SelectField.tsx)
and [AppDialog](clock-generator-ui/src/controls/AppDialog.tsx) in `src/controls`. The
[production build](clock-generator-ui/scripts/ui-boundaries.ts) checks the UI module graph for
cycles and follows intermediate imports. Controls cannot reach features. Neither controls nor
features may load the app shell, [browser storage](clock-generator-ui/src/hooks/browserStorage.ts),
or the saved-build and results adapters.

In the engine, start with the operation you need. [Plan](clock-generator/src/crafting/plan/index.ts)
checks feasibility and balance. [Allocation](clock-generator/src/crafting/plan/allocation/index.ts)
chooses cycle counts. [Installation](clock-generator/src/crafting/installation/index.ts) groups windows
and builds blueprints. [Assessment](clock-generator/src/crafting/assessment/index.ts) owns evidence
and verdicts. [Search](clock-generator/src/crafting/search/index.ts) decides which attempts to run and
how to rank them. Keep ranking and scheduling inside Search.
The [Node adapter](clock-generator/src/node/index.ts) opens native jobs and installs the host.
Keep it out of browser, light, worker and coordinator graphs. The
[engine build](clock-generator/scripts/engine-boundaries.js) checks source imports and follows emitted
dependencies for cycles. [The resolved build](docs/maintainer/resolved-build.md) says who may import the steps that
make rows from a blueprint or a saved build. The page's types lint (`npm run lint:types`) checks resolved engine imports, including types.

A new file of `src/crafting/` goes into the folder of the part of the engine that it belongs to, and a test goes into the
folder of the code that it checks. The build fails when a file lies directly in `src/crafting/`:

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

The table [engine-areas.json](clock-generator/scripts/engine-areas.json) names the one test helper that may stay outside, with
the reason, and the files that only their own folder may import.

Only a context’s `index.ts` may forward an imported name. Other callers import the definition
directly. The engine build and the page's types lint check both direct exports and imported aliases.
Keep [file loading](clock-generator/src/config/loader.ts) out of the [configuration entry](clock-generator/src/config/index.ts)
so browser consumers can use its values without pulling in Node.

Search for `Source of truth` at the decision itself. Keep the rule there and point callers to it.

- **Which error wins for a closed job?** [Request::read_for_job](clock-generator-core/crates/core/src/contracts/request.rs)
  rejects malformed input before looking up the job. The [single call test](clock-generator-core/crates/job/tests/single_calls.rs)
  checks that the lookup never runs for those inputs.
- **Can this preview show a worker answer?** [usePlanAnswer](clock-generator-ui/src/features/import/preview/planAsState.ts)
  checks the query and revision. Exercise a delayed answer in [Plan As](clock-generator-ui/src/features/import/preview/PlanAs.test.tsx).
- **Which clock stays selected?** [selectionAfterRun](clock-generator-ui/src/features/results/selection.ts) matches a pick
  across list updates and restores. [Results](clock-generator-ui/src/features/results/index.ts) displays that selection.
  Test two occurrences with the same clock ID and a list whose order changes.
- **Which ordinary search runs next?** Change admission in [gates.ts](clock-generator/src/crafting/search/ordinary/gates.ts)
  and order in [planner.ts](clock-generator/src/crafting/search/ordinary/planner.ts). The Node and browser callers execute
  the plan. Keep the [planner examples](clock-generator/src/crafting/search/ordinary/planner.test.ts) and the
  [worker requests](clock-generator-ui/src/features/generation/useSimulationWorker.test.ts) independent. A search can do extra work and
  still pick the same clock.
- **What does an inserter edit replace?** [applyInserterEdit](clock-generator-ui/src/features/configuration/editor/inserters/inserterEdits.ts)
  applies a single or bulk change to each current row. Omit an untouched field. Send an explicit `undefined` to clear
  an optional setting. [useInserterRule](clock-generator-ui/src/components/fields/useInserterRule.ts) keeps a pending rule through
  a refresh in both List and the diagram.
- **Which Check reply counts?** [PendingChecks](clock-generator-ui/src/utils/checkThenGenerate.ts) owns the request,
  worker and promise. A replacement worker inherits the request number. Test the old worker answering with that
  same number and a new Check starting before the answer arrives.
- **What will Undo restore?** Use [rowEdits](clock-generator-ui/src/utils/configForm/rowEdits.ts) for both a row
  operation and its preview. For a build switch, test [the app](clock-generator-ui/src/app/App.test.tsx) with two
  different clocks. Try a missing saved record and verify the actual copied clock after Undo. Identical inputs
  can also belong to different builds.
- **Does a belt lane line up?** Exercise the geometry in a [configuration test](clock-generator/src/config/military-lanes.rule.test.ts).
  Keep the [loaded build and generated clocks](clock-generator/src/crafting/alternatives/military-science.test.ts) together.
  Generate clocks inside the test group that needs it so a lane check can run alone.

## Coding standard

Lint rules are enforced in [clock-generator/eslint.config.mjs](clock-generator/eslint.config.mjs) and [clock-generator-ui/eslint.config.js](clock-generator-ui/eslint.config.js). `npm run lint` runs ESLint without type information, so it needs less memory, and it does not report unused `eslint-disable` comments. `npm run lint:types` also runs the rules that need types: the function options of the naming rule, and the page's feature-entry rule. The Code checks job on GitHub runs `lint:types`, so some findings show only there.

- **Naming:** Use `snake_case` for variables, parameters, properties, accessors, enum names, and enum members (`_` and leading `_` are allowed on unused variables and parameters; `UPPER_CASE` is allowed alongside `snake_case` on `const` variables and `readonly` class properties). Use `PascalCase` for classes, interfaces, type aliases, type parameters, React components, React contexts, and in `clock-generator`, `const` Zod schemas (`*Schema`) and exported type-companion `const` values. Use `camelCase` for functions, methods, React hooks (`useX`), and callable variables, parameters, and properties.
- **Non-owned and persisted names:** Never rename external APIs, library/DOM/Node/React/MUI/CSS option keys, wire/JSON/Lua/Sidecar/N-API/WASM boundaries, worker messages, or persisted configuration, record, export, share-link, or browser-storage keys without a dedicated migration. Exact boundary exemptions live in [clock-generator/eslint.config.mjs](clock-generator/eslint.config.mjs) and [clock-generator-ui/eslint.config.js](clock-generator-ui/eslint.config.js).
- **File length:** Keep non-test, non-generated source files at or under 800 lines.
- **Comments:** Explain reasons, game facts, or caller contracts; keep exported API docstrings short; delete restatements. Put history (issue or PR numbers, versions, dates, "used to" / "now" changelog narration, retired terms) in commits, PR bodies, `MOVES.md`, or docs rather than code comments.
- **Helpers and dependencies:** Replace hand-rolled utilities in this order: platform built-ins first, then an existing dependency (`zod`, `fp-ts`, React, MUI), then one small well-known library. Measure bundle size and use an exact version pin for any new engine runtime dependency; show unchanged results (`ci: Rec summary` or a zero-change blast) for any replacement that could change generation or simulation results.
- **Strategy names:** Name strategies after genuine practices supported by sources read (citing only read sources); keep established Factorio terms (for example, subtick clock); otherwise use plain language.

## Reuse shared UI components

Use the shared component for a kind of input everywhere it appears, including dialogs. Add variants as props on the
shared component. In review, treat a one-off duplicate as a defect.

- Item, fluid and recipe: [ItemPickerField.tsx](clock-generator-ui/src/controls/ItemPickerField.tsx) uses the picker in [FilterItemPicker.tsx](clock-generator-ui/src/controls/FilterItemPicker.tsx).
- Setpoint rate: [SetpointRateField.tsx](clock-generator-ui/src/controls/SetpointRateField.tsx).
- Copies and numbers with units: [NumberField.tsx](clock-generator-ui/src/controls/NumberField.tsx), with [copiesProblem.ts](clock-generator-ui/src/utils/copiesProblem.ts) to check the number of copies.
- Quality: `QualityField` and the quality icons in [QualityBadge.tsx](clock-generator-ui/src/controls/QualityBadge.tsx).
- Entity labels: [entityLabel.ts](clock-generator-ui/src/utils/entityLabel.ts) for text, [EntityBadge.tsx](clock-generator-ui/src/components/EntityBadge.tsx) for badges and [EntitySelector.tsx](clock-generator-ui/src/components/EntitySelector.tsx) for selection.

## Choose checks for the change

See [Testing](docs/maintainer/testing.md) to decide where a test belongs and how to verify that a replacement catches the same fault.

Run commands from the package they belong to. Engine commands below run from `clock-generator/`.

| Change | Verification | Blast |
| --- | --- | --- |
| Documentation only | Check changed links and command paths; `npm run test:docs` ([docs checks](docs/README.md#checks)). Simulation and game runs are unnecessary. | not needed |
| File moves, import paths, fixture catalog, test/build configuration | `npm run test:typecheck`, `npm run build`, `npm run lint`, `npm run knip`, `npm run knip:prod`, and `npx vitest list --config vitest.game.config.ts --filesOnly`. Run affected simulator tests. | engine files or import paths: yes, `ci: Rec summary` or zero-change expected; catalog or configuration only: not needed |
| Shared Lua capture or a probe | Type-check, run helper unit tests and affected mechanic game tests. Preserve observation/intervention ordering and capture windows. | not needed |
| Simulator mechanic | Affected unit tests and a targeted game comparison when Factorio is available. Include generation tests when clock selection or windows change. | yes |
| Clock planning or selection | Affected generation tests and relevant clock throughput/recovery game cases when available; where a job's result moves, a new record and a MOVES.md entry ([the record](#the-record-of-the-blast-jobs)). | yes |
| Samples or fixture configs | Affected generation tests and the samples' game cases when available; the record of the jobs they feed (a new sample or fixture is a new record file). | selective: the jobs they feed |
| UI | UI lint/type checks and affected UI tests. Build when imports or package integration change. After a change to what the worker posts, [refresh the worker references](#the-uis-worker-references). | not needed |

Use `npm test -- <file>` for unit/helper tests and `npm run test:generation -- <file>` for generation tests.
Both build the engine first and run the build in `dist/`; Vitest started directly stops when that build is older than `src/`.
A test of `npm test` that replaces a module (`vi.mock`) or loads the engine again (`vi.resetModules`) runs the source instead: list it in
[`ci/source-tests.ts`](clock-generator/ci/source-tests.ts).
A new test file runs apart from all others. When it takes under a second and leaves nothing behind, add it to
[`ci/shared-tests.json`](clock-generator/ci/shared-tests.json): there the engine is loaded once for many files and not for it alone.
[Running tests](clock-generator/README.md#running-tests) says what such a file may not do; the run fails when it does.
Start with checks that cover the change; broaden them when failures or changes across several components justify it.
Broad sample sweeps, the full game suite and repeated full test runs can be expensive and often add little to a scoped change.

`npm run test:typecheck` checks simulator and game test code without running Factorio. Ordinary CI has no Factorio
installation, so it cannot produce fresh game evidence. Report which checks ran and which were skipped; a skipped
game test is not game verification.

## Generation test runtime

See [clock strategies](clock-generator/docs/clock-candidates.md) for the purpose and removal evidence of
each strategy. Duplicate verification is shared within a generation; input-starvation and output-blockage recovery
remain required. A matching window count alone is not evidence that two candidates have the same behavior.

Group assertions about the same unmodified build under a shared `beforeAll`, so one generation serves them.
Keep changed configs, explicit searches and start-dependence overrides as independent generations. Share
results only within that test run; persisted generation caches can hide regressions.

A generation is shared within a file and no further: Vitest runs each file in a context of its own. When a check in
one file needs the selection of a build that another file generates from the same config, make the check in the file
that generates it, and
keep a test in the first file that the other still makes it. A game-tied pin of a selection that is a job of the record
(`clock-generator/record/`) is checked against the record by `clock-controls.test.ts`, with no generation of its own. A
property that must hold of every job's result (not a value) belongs in `clock-generator/tests/game/builds/record-properties.ts`,
which the blast runs on every clock of every job and `blast.sh record check` reports; do not write it again as a test of
one build. A build that is a job of the record is generated once, by the record: what a test of it checked on the result and the record does not
hold (a text, a decider's description, the always-on reasons, the fuel view, the losses the simulator tries) is a per-job check
(`clock-generator/tests/game/builds/record-job-checks.ts` and `job-checks/`), run on the result the job already generated; see
[the record](#the-record-of-the-blast-jobs).

Prioritize reducing repeated generation and simulation work; adding workers is not a substitute, especially
on CI runners with limited CPU capacity. Preserve every case, phase, clock offset and recovery check.
CI runs the generation tests in two shards (`Gen 1/2` and `Gen 2/2`: `vitest --shard`, files shared out by their measured CI seconds in
`clock-generator/ci/generation-durations.json`; the count is the `shard` list of the `generation-shards` job in
`.github/workflows/test.yml`), so a pull request waits for the slowest shard. A file is never split between shards, so the slowest file sets a floor under that time however many
shards there are.
The check named "Gen summary" is the job after the shards. A pull request to `master` or `prod` that changes only Markdown,
`docs/` or `clock-generator/docs/` runs no tests in the shards, and the check reports success; a run by hand and a release run
them. CI uploads `generation-test-results-<shard>` with JSON test outcomes and a JUnit report, including when assertions
fail. Use the JUnit suite durations to include shared `beforeAll` work; individual test durations alone omit it.

For a local timing comparison, run the same affected cases before and after, with the same Node version,
worker count and machine load. Save a fresh report for each run, for example from `clock-generator/`:

```bash
npm run test:generation -- src/crafting/builds/logistic-science.generation.test.ts \
  --maxWorkers=1 --reporter=default --reporter=json \
  --outputFile=.scratch/test-results/generation-after.json
```

Compare elapsed time and CPU time as well as test names and outcomes. Use a single worker to isolate work
reduction from scheduling changes; do not report a faster test from a less busy machine as a code speedup.

## The record of the blast jobs

[`clock-generator/record/`](clock-generator/record/README.md) holds one small JSON file for each blast job: the clock the generator selects for the
sample or fixture and every clock it weighed (verdict, holds, rate, period, wakeups, windows, clock hash). The check named "Rec summary" in CI
generates every job in two shards (`Rec 1/2` and `Rec 2/2`, dealt out by the seconds each job took on a runner,
`clock-generator/ci/record-durations.json`), joins them and compares them with the committed files field by field; a difference fails with a table of job,
field, before and after in the job summary. The check runs on every pull request to `master` or `prod` that changes more than documentation, and reports
success on one that changes documentation only. Its name is stable so that it can be a required check.
It also compares the ticks that the jobs and their checks simulate with those of the last release (`clock-generator/ci/record-ticks.json`) and only warns, above
+10 % in total or +25 % in a build that had at least 5 million: a tick that itself becomes slower is not seen, and a new check of the jobs raises the number without making Generate slower.
Its runtime is at least that of the slowest job.
After a change to the jobs or the engine, refresh the durations with
`node scripts/ci/update-record-durations.js <dir of the downloaded record-jobs-* artifacts of a run>`. The record of a pull request takes two
runners, the `shard` list of the `record-shards` job in `.github/workflows/test.yml`. `scripts/blast/shard.py plan <_jobs.json> ci/record-durations.json <count>` prints the
estimated seconds of each shard, with four jobs at a time on a runner. (The count that `update-record-durations.js` prints adds a shard's
seconds one after another, so it is larger.)

**A selected clock never gets worse unless MOVES.md says so.** The same check sets the selected clock of every job against the record of the pull
request's base (the first parent of the merge commit CI tests) and fails when one got worse and its job key is not in the lines the pull request adds to
[`record/MOVES.md`](clock-generator/record/MOVES.md). The record has no target, so worse is defined by its fields, on the selected clock:

- the job generated before and now fails to (`error`);
- the verdict ranks lower: `stable`, then `no recovery`, then `unstable`;
- `holds` went from true to false;
- `rate` is lower;
- `wake_ups` (inserter wake-ups a minute) is higher.

Locally: `python3 scripts/blast/record.py worse --base <the base's record folder> --moves <the lines added to MOVES.md>`.

A pull request that changes what the generator selects or computes on purpose regenerates the record, commits the new files and adds an entry to
[`record/MOVES.md`](clock-generator/record/MOVES.md) that names each moved job and why. From `clock-generator/`, with a clean engine commit:

```bash
BLAST_GROUPS=config,pickup,overhood,front,blocked,containers,variants,fluid bash scripts/blast/blast.sh run .. <out>
bash scripts/blast/blast.sh record write <out>        # rewrites record/
bash scripts/blast/blast.sh record check <out>        # exit 0: the committed files equal the run
git diff --stat record/                               # the moved jobs; each one gets a line in MOVES.md
```

A pull request that moves no record changes no file in `record/`. A rename of jobs is checked with `blast.sh record check --map <renames.txt> <out>`
(the rename map of `blast.sh compare`), then the files are renamed with `record write`.

### Which test a check belongs in

| The check | It goes in | Why |
| --- | --- | --- |
| What the generator selects or computes for a sample or fixture as it is (verdict, rate, period, wakeups, windows, clock hash) | nothing: the record holds it | a moved value is a changed file in `record/` and a MOVES.md entry, not a hand-edited assertion |
| The same for a sample with an option set (belts with backpressure, an ingredient out of the period) that a game recording is tied to or a test pins | a job of the `variants` group: an entry in [`variant-jobs.ts`](clock-generator/tests/game/builds/variant-jobs.ts) naming the recording or test that qualifies it | the job gets the record and every property; the generation test goes |
| Something that must be true of every job's result, whatever the build | a property of `record-properties.ts` (below) | one definition, run on every clock of every job |
| A game recording's clock | its `*-clock-controls.json` entry; `clock-controls.test.ts` checks the hash against the record | no generation of its own |
| What a test of a build that is a job checked on the result, and the record does not hold: an expected text, a decider's description, the always-on reasons, the fuel view, a relation between fields | a per-job check ([`job-checks/`](clock-generator/tests/game/builds/job-checks/), above) | it runs in the record shard on the result the job already generated: a generation test of the same build would generate it a second time |
| An option or search the record does not run (a changed config, an explicit search, a start-dependence override, a ranking such as the speed-80 agricultural one), or a check of a hand-made clock or a direct call | a generation test (`*.generation.test.ts`), one generation shared in the file (above) | a job would be one more generation for a check no recording needs; add a variant job only when a recording or a pin does |
| A function or rule that needs no generation | a unit test (`npm test`) | runs on every pull request, in seconds |

A job file is never edited by hand: `record write` makes it, and `blast.sh record check` fails on a job with no file and on a file with no job.

### The property module

[`record-properties.ts`](clock-generator/tests/game/builds/record-properties.ts) holds the seven properties
([listed in `record/README.md`](clock-generator/record/README.md#the-properties)). To add one: name it in `PROPERTIES`, write its check in
`checkProperties` so that it returns the problems it finds on a clock (a message with the values) and applies only where the clock
has what it needs, then make a full blast, so that every job file carries the new module's hash (a job file from another version of the module
fails `record check`):

```bash
BLAST_GROUPS=config,pickup,overhood,front,blocked,containers,variants,fluid bash scripts/blast/blast.sh run .. <out> --full
bash scripts/blast/blast.sh record check <out>        # the problems, by job, property and clock
```

A property is never loosened because a job fails it: the failure is a finding. When a job fails one for a reason of its own, name it in
`EXCEPTIONS` (job key, property, the clock ids, the reason with the issue number), file the issue, and say so in the pull request;
`record check` lists what each exception found.

### Per-job checks

A job of the record can carry named checks on its own result: [`record-job-checks.ts`](clock-generator/tests/game/builds/record-job-checks.ts) lists them by job
key in the files of [`job-checks/`](clock-generator/tests/game/builds/job-checks/). A check is a function that throws (vitest's `expect`) when
the result is not what it states; `blast.blastrun.ts` runs a job's checks right after the property module, on the result the job already generated (a check may
simulate again from it, a loss or a clock-only run, but never generates), and writes the names that ran and the failures into the job file as `checks`.
`blast.sh record check` fails on any failure, naming the job, the check and the expected and actual values (in the job summary of "Rec summary" too), and on a job file with no `checks` or
judged by another version of the module, as it does for the properties. A check never repeats what the record pins (selected id, verdict, holds, rate,
period, wakeups, windows, clock hash, and the hashes of the insights and the assessment without their texts): a moved value is a changed file in `record/`.
What a check holds is what the record cannot: the expected text of a label, a description or an insight, a decider's description, the
always-on reasons, the fuel view, a field of the result that is not in the exported clock, or a relation between them. To add one: write it in the file
of its group (`samples.ts` for a sample as it is, `variants.ts`, `fixtures.ts`) under the job's key, and run the job (`BLAST_ONLY=<name> BLAST_GROUPS=<group> blast.sh run .. <out> --no-store`, then `blast.sh record check <out>`). A check
is never loosened because a job fails it.

### The CI jobs

| Check name | What it does | Runs |
| --- | --- | --- |
| `Unit 1/2` and `Unit 2/2` and `Code checks`, then `Unit tests` | `npm test` (the units, `clock-controls.test.ts` among them) dealt out by `ci/unit-durations.json`; knip, knip:prod, typecheck, build and types lint (`lint:types`) of `clock-generator`, plus typecheck, types lint (`lint:types`) and icons of `clock-generator-ui`, side by side in `Code checks` (`npm run checks`) | every pull request that changes more than documentation |
| `Gen 1/2` and `Gen 2/2`, then `Gen summary` | the `*.generation.test.ts` files, dealt out by `ci/generation-durations.json` | pull requests to `master` or `prod` that change more than documentation, and releases |
| `Rec 1/2` and `Rec 2/2`, then `Rec summary` | all blast jobs, joined and compared with `record/`, with the properties, the per-job checks and the never-worse rule | pull requests to `master` or `prod` that change more than documentation |
| `UI unit 1/2` and `UI unit 2/2`, then `UI build`; `UI samples 1/2` and `UI samples 2/2`, then `UI samples`; `UI browser 1/2` and `UI browser 2/2`, then `UI browser` | knip (in the first shard) and the UI fast tests (`UI build`) and sample tests (`UI samples`), dealt out by `clock-generator-ui/scripts/test-durations.json`; production bundle plus Chromium check (`UI browser`), its steps dealt out by `scripts/browser-steps.ts`. Each with the Rust core's module ([below](#the-compiled-rust-core)) | every pull request that changes more than documentation |
| `Rust core` | `cargo test` of `clock-generator-core`; also fails when the Node add-on does not compile | every pull request that changes more than documentation |
| `Docs checks` | The configuration file fields topic is current, the bold labels of the user topics are strings of the site or the game, and each relative link in the Markdown files names a file or folder that exists. On a pull request, also no added Markdown line has an "Avoid" word of the glossary ([docs/README.md](docs/README.md#checks)) | every pull request |
| `Changelog entry` | the Changelog slot of the description, and that only a release or its return changes `CHANGELOG.md` (its own workflow, `changelog.yml`) | every pull request, and each time its description is edited |

All jobs start at once. Only `Unit tests`, `Gen summary`, `Rec summary`, `UI build`, `UI samples` and `UI browser` follow others: the jobs whose results they report. When a
pull request to `master` or `prod` changes documentation only, each job finds that out by itself
([`job-due.sh`](.github/scripts/job-due.sh)) and ends with success after its first steps. `Docs checks` runs in full.

**Master pushes.** Each push to `master` gets its own Test run for the pushed commit. Even a documentation change runs
the `Unit tests`, Rust core, UI, docs and generation checks. Record checks run only on pull requests, so a change that affects
only the record can pass this run. The prefix `Master push / ` keeps the names of the nine checks that stop
a merge separate from those on pull requests.

After you merge, find the run with `gh run list --workflow test.yml --event push --branch master --commit <sha>`
and follow it through completion. If it fails, is cancelled or is missing, tell the other maintainers the SHA, the run
link if available and the first failing job. Check the latest `master`, fix a confirmed failure promptly in a follow-up
pull request and check its push run.

**Drafts.** A draft pull request runs the same checks as an open one, and marking it ready starts no second run. GitHub's
free plan runs 20 jobs at once. Test starts 15 jobs for a pull request, and then the six summaries.

The rulesets of `master` ("Protect Master Branch") and `prod` list `Rec summary` among their
required checks, so a record that moved without a file, a property problem or an unnamed worse selected clock stops a merge. After a change to the jobs, refresh `ci/record-durations.json` (above); after a change to the generation tests,
`node scripts/ci/update-generation-durations.js <dir of the downloaded generation-test-results-* artifacts of a run>` (a median of several runs is
steadier than one). After a change to the UI's tests, `node scripts/ci/update-page-durations.js <logs of the UI unit and UI samples jobs of a run>` does
the same for theirs; the script says how to get the logs. Old durations make one shard slower than the other, and never leave a test out.

#### The compiled Rust core

The jobs `Unit`, `Gen`, `Rec` and `UI samples` load the Rust core's Node add-on, and the UI jobs its WebAssembly module. Each
job takes them from a cache when nothing they are built from has changed. Else it compiles them itself, beside its other
first steps ([`rust-core`](.github/actions/rust-core/action.yml), [`rust-core.sh`](.github/scripts/rust-core.sh)). So the same compile
runs in several jobs, and no job holds a machine while it waits for another. The step "Rust core is ready" waits for the
compile before the tests, and a compile that failed fails the job.

`Rust core` saves a new add-on in the cache and `UI unit 2/2` a new module, each after its tests passed. The other jobs do
not wait for the Rust tests, so only `Rust core` tells that one failed: it has to be a required check in the ruleset.

There are two ways to compile it. The **shipping** way uses the profiles of `clock-generator-core/Cargo.toml` as they are: all that ships
is built with it, and so is each run on `master`, each pull request into `prod` and each release. The **quick** way compiles the same
source in parts side by side. It takes about half the time and gives a slightly slower core with the same results. A pull request into `master` takes the shipping build of `master` from the
cache when there is one for its sources. Only when there is none, because it changes the core, does it compile the quick way. So a fault
that only the shipping build has shows in the `master` run after the merge, before a release. The cache keys name the way, so a run that
ships never finds a quick build. A run by hand compiles the shipping way, unless you start it on another branch than `master` and `prod`
with `-f quick_core=true`.

[`core-cache-key.sh`](.github/scripts/core-cache-key.sh) makes the keys and lists what is in them. There is no fallback to a
similar key. A new source folder, build setting or build script of the core belongs in that list; a job that compiles fails when
cargo read a file that the key does not hold. A pull request reads the entries of `master` and its own. A release has no key and
builds its own. You can re-run one job alone: it looks the cache up again, and compiles when the entry is gone.

Each job prints its processor in its first steps, and its peak memory and processor time in its last
([`runner-usage.sh`](.github/scripts/runner-usage.sh)).

## The UI's worker references

[`clock-generator-ui/src/test/worker-reference/`](clock-generator-ui/src/test/worker-reference/) holds six files for three examples of the
site, opened as Layout builds (`src/test/workerReferenceExample.ts`, built from each sample's blueprint and answers by
`scripts/example-layout.ts`): `utility` (utility science 120), `chemical` (chemical science 240, shared foundry) and
`electromagnetic` (electromagnetic science 330).
Each example has two files:

- `<name>.json.zst`: every result the worker posts for one generation of the example's Layout build (the plan, the primary run and each task),
  then the clock the page selects and the order it lists the clocks in. Typed columns and explicit `undefined` values are tagged.
- `<name>-check.json`: the example's Check, as `validateConfig` gives it through the Rust core for that Layout build.

Three readers compare against these files:

| Reader | What it compares | CI job |
| --- | --- | --- |
| `src/worker/core.samples.test.ts` and `src/worker/coreUtility.samples.test.ts` (`npm run test:samples`) | the generation files | `UI samples` |
| `src/worker/coreCheck.test.ts` (`npm run test:fast`) | the Check files | `UI unit`, step "Unit tests" |
| `scripts/generate-in-browser.mjs` (`npm run test:browser`) | the generation files without their last entry, in Chromium (each example opened in the Layout view) | `UI browser` |

The browser check is the strictest. A member that is missing on one side and `undefined` on the other is a difference there. No reader
counts a blueprint string as different when only the generator's version in it is different.

**When to refresh.** Refresh the files after a change to what the worker posts, to how the three examples' Layout builds are read, or to
what the engine generates or checks for them. The three science samples also have format 2 blast jobs in the record, so an engine change
that moves them moves the record too, with its entry in `record/MOVES.md` ([the record](#the-record-of-the-blast-jobs)).

**How.** From `clock-generator-ui/`, install the packages, build the engine and the Rust core's module, then refresh:

```bash
npm ci                              # the packages of the engine and of the UI
npm run build -w clock-generator    # the engine's build (dist/), which the UI loads
npm run build:core                  # the Rust core's module, src/worker/core/engine_wasm_session.wasm
npm run refresh:worker-reference    # generates and checks the three examples, and writes the files that changed
```

The command prints `unchanged` for each file whose values are the same. For each other file it prints each path that is different, as
`added`, `removed` or `changed`, and writes the file. It writes nothing when the values are unchanged, the generator's version in the
blueprints aside: a blueprint string that differs only by that version keeps its old text. A written generation file keeps its text form,
minified or indented. No test command runs the refresh, and no test writes its own expected values.

The pull request commits the written files. Its body names each path the command printed and why it moved, as the record asks for each
moved job.

## Releasing

`master` moves on all the time. The site that people use comes from `prod`, a protected branch that holds the released
versions and nothing else. Only a push to `prod` releases and deploys, and only a merged pull request can push to it:

| Pull request | Into | From | Merge | What it does |
| --- | --- | --- | --- | --- |
| any typed change | `master` | `<type>/<slug>` | squash | uploads a preview of `master` |
| part of [a large change](#a-large-change-on-a-feature-branch) | `feature/<slug>` | `<type>/<slug>` | squash | deploys and uploads nothing |
| release | `prod` | `release/<slug>` | merge commit | releases the version and deploys it |
| return | `master` | `chore/return-<version>` | merge commit | brings the version and the changelog back |

On a push to `prod`, `release.yml` tags and releases a generator version that has no release yet, and deploys that tag to
production. A push where the generator version is not new fails.

Release saves its own test run when Test already passed on the same tree with the
[shipping build of the Rust core](#the-compiled-rust-core) (`.github/scripts/tested-tree.sh`). For a push to `prod` that is the run of
the pull request into `prod`. For a push to `master` it is the Test run of that push: Release waits for it before it uploads the preview.
A pull request into `master` does not count, because it may have tested a quick build. On a lookup miss, Release runs its tests.

The two merge commits matter. A release branch contains `prod` when its pull request opens, so the merge has no conflict and
gives the files that were tested. GitHub does not check this. If `prod` moved after the checks, the files of the merge are new, and Release runs its tests
before it releases, without the record check. The same holds for a pull request that was opened into `master` and got the base `prod`
without a new run: push a commit to it, or close and reopen it, so that its checks run for `prod`. The return puts `prod` into the history of `master`. A squashed return
leaves it out, and the next release then conflicts with the last one.

### Everyday

Typed pull requests merge into `master` unreleased. Each user-visible change gives its entry in the Changelog slot of its
description and writes `none` in its Version slot. `master` must stay shippable after every merge, because a
release can start from any commit of it.

### A release

1. Choose a commit of `master` and try it. The run summary of `release.yml` for that commit has an address for this commit only,
   which later merges do not change. This is the UAT.
2. Make the branch `release/<slug>` from that commit. If it does not contain `prod`, merge `prod` into it.
3. Bump the generator version in `clock-generator` and `clock-generator-ui`: both `package.json` files and the two entries in the
   root's `package-lock.json`. [Release a version](docs/maintainer/release-a-version.md) has the command.
4. Write the dated section of the version in the changelog. `node clock-generator/scripts/changelog/entries.js` lists the entries
   of the pull requests merged since the last release: merge them into the few themes a user notices. The lines that stand under
   `[Unreleased]` are taken along into the section.
5. Do not regenerate the [record](#the-record-of-the-blast-jobs): it holds no hash of a text, so the version bump moves
   no file in it. A record that differs from the chosen commit stops the pull request.
6. When the test finds a fault, fix it on `master` first, then `git cherry-pick -x` only that commit to the release branch and write
   the entry of its description into the dated section. Preview the branch, at an address that only a new start of this command changes:
   `gh workflow run preview-release.yml -f branch=release/<slug>`.
7. Check that the branch still contains `prod` (`git fetch origin && git merge-base --is-ancestor origin/prod HEAD`); if not, merge
   `prod` into it. Open a pull request into `prod` titled `release: x.y.z, ...`, with the `release.md` template. From the job files of
   its record run, make `clock-generator/ci/record-ticks.json` again ([Release a version](docs/maintainer/release-a-version.md), step 8).
8. abucnasty merges it, with a merge commit. The merge releases.
9. Return the version to `master`: make `chore/return-<version>` from `master` and run `git merge origin/prod`. Bring the
   changelog back as `prod` has it: `git checkout origin/prod -- CHANGELOG.md`. In any other file with a conflict keep what
   `master` has. `git diff --stat origin/master` then shows the changelog, the version files and `clock-generator/ci/record-ticks.json` only. Check that nothing unreleased
   gets lost: a line that `git diff origin/prod...origin/master -- CHANGELOG.md` adds under `[Unreleased]` was not released, so put
   it back there. `git diff origin/prod -- CHANGELOG.md` may then show only such lines. The `Closes #n` lines of the release go
   into this pull request, because GitHub closes an issue only from a pull request into `master`. Merge the
   pull request with a merge commit, never squashed.

GitHub refuses the release when the workflow files of the released commit differ from those on `master`, because a workflow's own token may
not tag such a commit. The `release` job then fails, deploys nothing and prints the commands to run by hand
([`create-release.sh`](.github/scripts/create-release.sh)).

### An urgent fix

Fix it on `master` first. Then make `release/<slug>` from `prod`, not from `master`, cherry-pick the fix and go on
with step 3 above. Its dated section holds the entry of the fix. The release carries the fix and none of the unreleased
work on `master`. A release branch that was open meanwhile then merges `prod` in before it goes on.

### Run workflow

"Run workflow" of `release.yml` is for recovery only: `gh workflow run release.yml --ref prod` deploys the latest released tag to
production again, and never makes a tag or a release. On another branch it deploys nothing.
