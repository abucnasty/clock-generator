# Clock Generator UI

The web front end of the Factorio clock generator: a React and Vite app for building a configuration, checking it and
generating clocks as blueprints.

It depends on the engine in `../clock-generator`, an npm workspace of the same repository, and the WebAssembly simulator built from
`../clock-generator-core`. Generation runs in a pool of web workers, so the page stays responsive while clocks are
simulated.

## Commands

Install with `npm ci`, here or in the root folder: it installs the packages of the engine too. The dev server needs the engine built (`npm run build` in `../clock-generator`) and the
WebAssembly simulator built (`npm run build:core`) first.

- `npm run dev` starts the Vite dev server.
- `npm run build` runs the build of `../clock-generator`, `build:core` (compiles the WebAssembly
  simulator from `../clock-generator-core`), `typecheck` and `vite build` (including
  [the UI boundary check](scripts/ui-boundaries.ts)) into `dist/`.
  `vite build` first brings `../clock-generator/dist-page/` up to date, the engine as ES modules, and bundles that one: Vite
  drops the parts of it that the page never calls. The dev server and the tests run the engine's `dist/`.
- `npm run typecheck` checks the app (`tsconfig.app.json`) and the settings of Vite with their scripts (`tsconfig.node.json`).
  `tsconfig.json` is for ESLint and editors, which look for this name: every TypeScript file of the folder.
- `npm run lint` ([scripts/lint.mjs](scripts/lint.mjs)) runs, side by side, ESLint ([eslint.config.js](eslint.config.js)),
  [the item-ref guard](../clock-generator/scripts/item-ref-guard.js) and the package guard
  ([engine-boundaries.js](../clock-generator/scripts/engine-boundaries.js)) on `tsconfig.app.json`; `npm run lint:fix`
  runs ESLint with `--fix`.
- `npm test` runs the UI component and render tests (`test:fast` skips `*.samples.test.*`, `test:samples` runs sample
  tests, and `refresh:worker-reference` updates [src/test/worker-reference](src/test/worker-reference/)). `npm run knip`
  checks unused code and dependencies, `npm run knip:prod` the app code without its tests (not in CI yet), and
  `npm run check:icons` ([scripts/check-icons.mjs](scripts/check-icons.mjs)) checks the icon assets. Run Knip after
  building the engine.
- `npm run preview` serves the built `dist/`.
- `npm run test:browser` ([scripts/generate-in-browser.mjs](scripts/generate-in-browser.mjs)) generates a clock for the
  logistic science example and checks the worker reference builds in headless Chromium, on the dev server and on the
  built `dist/`, failing on any error the page or a worker reports, and when `dist/` holds what only a preview has. `npm run test:browser -- --part 1/2` runs one part of
  its steps ([scripts/browser-steps.ts](scripts/browser-steps.ts)). It needs `npm run build` first and, once,
  `PLAYWRIGHT_SKIP_BROWSER_GC=1 npx playwright install --only-shell chromium`. Checkouts share the browsers, and without
  the variable an install removes those of other Playwright versions.
- Vite copies the game data and the example builds ("Try an example") from `../clock-generator/resources` into
  `public/` whenever it starts, for `dev` and `build` alike ([scripts/game-data-plugin.ts](scripts/game-data-plugin.ts)),
  and the dev server copies them again and reloads the page when they change.

## Words in the UI

One word per idea in every string a user reads. The terms, what they mean and the words they replace are in
[src/utils/glossary.ts](src/utils/glossary.ts), which also feeds the Terms popover (⋮ > Terms); new copy uses them.

## Pasting a blueprint

[ConfigImportExport](src/features/import/ConfigImportExport.tsx) (under [src/features/import](src/features/import/index.ts))
handles files, examples and clipboard input, while [useImportSession](src/components/questions/useImportSession.ts)
tracks questions and [useImportPreviewState](src/features/import/preview/useImportPreviewState.ts) owns preview state.
It sends pasted text that is not JSON to the simulation worker as the query `pasted-blueprint`, which runs the engine's
[importBlueprint](../clock-generator/src/import/index.ts). The answer is a problem, or the build with its questions. The
dialog asks again after each answer, each change of the setpoint's item or copies, each pick of a section and each
change of the research profile. Two more queries serve the research line under the setpoint: `apply-research` puts
another research profile on a build, from the base that its `research` block holds, and `research-differences` finds
the values that were changed by hand since. The words of the path are in
[src/utils/blueprintPaste.ts](src/utils/blueprintPaste.ts) and [src/utils/wayIn.ts](src/utils/wayIn.ts).

## Research profiles

The research numbers of the user's game are kept as named research profiles in this browser.
[src/utils/researchProfiles.ts](src/utils/researchProfiles.ts) owns the profile store on the storage adapter passed
from the shell (`page_local` in `localStorage` under `PROFILES_KEY`, `clock-generator-research-profiles`, with a backup
copy beside it). A configuration file carries the numbers and the name of the profile, as a label, in the build's
`research` block, not the profile itself: another browser has its own profiles.

## Maintaining the UI

[src/worker/simulation.worker.ts](src/worker/simulation.worker.ts) owns engine runtime imports and loads them from
`clock-generator/worker-engine`. Other UI modules use engine types from `clock-generator/browser` or
`clock-generator/worker-engine`, small runtime values from `clock-generator/light`, the coordinator contract from
`clock-generator/search-route`, or queries through [engineClient.ts](src/worker/engineClient.ts). [ESLint](eslint.config.js)
checks feature boundaries. The [package check](../clock-generator/scripts/engine-boundaries.js) rejects
imports outside the UI and Node-only dependencies in product code. The [build check](scripts/ui-boundaries.ts)
follows runtime dependencies of the files under `checked` in [pure-entries.json](scripts/pure-entries.json);
other features may import only those under `direct_import` past the feature's entry. See
[Where to change a decision](../CONTRIBUTING.md#where-to-change-a-decision).

[App.tsx](src/app/App.tsx) supplies [build storage](src/app/pageBuilds.ts) and [result storage](src/app/pageResults.ts).

- [useOpenBuild](src/features/configuration/build/useOpenBuild.ts) checks saved builds through the worker and
  handles cross-tab conflicts. [useBuildViewContext](src/app/useBuildViewContext.ts) restores the working view.
- [useSimulationWorker](src/features/generation/useSimulationWorker.ts) manages the pool.
  [browserAttempt](src/features/generation/browserAttempt.ts) coordinates the engine search.
- [Selection](src/features/results/selection.ts) tracks the chosen clock across updates.
  The [table](src/features/results/table/clockTable.ts) groups visible rows and preserves comparison order.
  [Kept results](src/features/results/storage/keptResults.ts) defines the stored format and eviction rules.

Replay ([FlowReplay.tsx](src/features/results/timing/FlowReplay.tsx)) uses the configuration saved with the generated
results. Node values describe one modeled copy, and transfer quantities belong to their recorded tick. The diagram is
schematic: it does not simulate physical belt positions or inserter-arm motion. Preserve these distinctions when changing
labels or animation.

### Keyboard and colour checks

Check affected workflows with the keyboard: logical Tab order, visible focus, normal menu/dialog/tab behavior, and
focus return when a control or dialog closes. Check that sticky headers and toolbars do not hide the focused control.
Use ordinary browser checks at desktop and narrow widths alongside the functional tests.

Status, selection, errors, and chart series need text, icons, shapes, or patterns in addition to colour. Check text and
meaningful graphics against the actual composited background in both themes, including hover, selected, and focus
states. The existing acceptance targets are 4.5:1 for normal text, 3:1 for large text, and 3:1 for meaningful controls
and graphics. Shared theme tokens and chart palettes have regression tests; keep those checks with palette changes.
These focused checks do not establish full WCAG conformance.
