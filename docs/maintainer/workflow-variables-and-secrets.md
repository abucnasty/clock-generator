---
$schema: urn:oasis:names:tc:dita:xsd:reference.xsd
id: workflow-variables-and-secrets
---

# Workflow variables and secrets

The variables, secrets and inputs that the workflows in `.github/workflows/` read, and the names of the CI checks.

## Variables, secrets and inputs

| Name | Type | Read by | Values that have an effect | When it is not set |
| --- | --- | --- | --- | --- |
| `CLOUDFLARE_API_TOKEN` | Secret: an API token of the Cloudflare account, made from the template **Edit Cloudflare Workers** for the account and the zone `abucnasty.dev`. Workers Scripts Edit attaches the custom domain | `release.yml`: `production`, `preview`. `preview-release.yml`: `upload` | None | `production` and `upload` stop with an error. `preview` shows a warning, does not upload and does not show an error. |
| `CLOUDFLARE_ACCOUNT_ID` | Secret: the account ID on the overview page of the Cloudflare dashboard | `release.yml`: `production`, `preview`. `preview-release.yml`: `upload` | None | The same as `CLOUDFLARE_API_TOKEN`. |
| `GITHUB_TOKEN` | Secret that GitHub Actions gives to each run | `release.yml`: `release`, as `GH_TOKEN`, with the permission `contents: write`. `production` reads the latest GitHub release with it. `lookup` finds the tested tree with it, with the permissions `contents: read` and `actions: read`. | None | Not possible: GitHub Actions always sets it. |
| `branch` | Input of `preview-release.yml` | `preview-release.yml`: `build`, `upload` | `release/<slug>` or `feature/<slug>`, at most 47 characters. A different value stops the run. | Not possible: the input is necessary. |
| `generation` | Input of `test.yml`: `true` or `false` | `test.yml`: `generation-shards` (Gen 1/2 and Gen 2/2), `generation` (Gen summary) | `true`: the generation tests start, also when the branch changes only documentation. `release.yml` gives `true`. | A start of `test.yml` by hand: `true`. A start from a different workflow: `false`. A pull request has no input: see the checks. |
| `quick_core` | Input of `test.yml`: `true` or `false` | `test.yml`: all jobs that compile the Rust core | `true`: a run by hand compiles the Rust core the quick way, as a pull request to `master` does. It has no effect on `master` and `prod`. | `false`: a run by hand compiles the Rust core the way that ships. |

`CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` are secrets of the GitHub environment `cloudflare`, not of the
repository. Only runs from `master` and `prod` can use this environment. A job reads the secrets only
when it has `environment: cloudflare`. To set a value, use `gh secret set <name> --env cloudflare`.

## CI checks

The check names are the `name` values in `test.yml`.

On each push to `master`, Test checks the pushed commit. It runs the tests for each push,
also when the push changes only documentation. All checks below run except the record checks and the pull request step
that checks Avoid words. The names of `Unit tests`, `Code checks`, `Docs checks`, `Rust core`, `Gen summary`, `UI build`, `UI browser`, `UI samples` and the skipped
`Rec summary` start with `Master push / ` in this run. The table shows the names and conditions for pull requests,
manual runs and Release calls.

| Check | Tests | When it starts |
| --- | --- | --- |
| `Unit 1/2` and `Unit 2/2` | `npm test` in `clock-generator`, in two shards | Each run |
| Code checks | knip, knip --production (`knip:prod`), type check, `npm run build` and types lint (`lint:types`) in `clock-generator`; type check (`typecheck`), types lint (`lint:types`) and icons in `clock-generator-ui`. `npm run checks` runs them side by side. | Each run |
| Rust core | `cargo test` in `clock-generator-core`. Compiles the Node add-on of the Rust core when the cache does not have it, and saves it. Fails if the add-on does not compile. | Each run |
| `Unit tests` | The result of the `Unit` shards and Code checks | Each run |
| Docs checks | The configuration file fields topic agrees with its source. The bold labels of the user topics are correct. On a pull request, the Markdown lines it adds use none of the glossary Avoid words. | Each run |
| Gen 1/2 and Gen 2/2 | The generation tests, in two shards | Pull requests to `master` or `prod`, and runs with `generation` set to `true` |
| Gen summary | The result of the Gen shards | Pull requests to `master` or `prod`, and runs with `generation` set to `true`. Correct when the changes are only documentation. |
| Rec 1/2 and Rec 2/2 | The samples and fixtures of the blast, in two shards | Pull requests to `master` or `prod` only |
| Rec summary | Compares the results with the record in `clock-generator/record/` and checks `record-ticks.json` | Pull requests to `master` or `prod` only. Correct when the changes are only documentation. |
| Changelog entry | Checks the Changelog slot and that only a release or its return edits `CHANGELOG.md` (`changelog.yml`) | Each pull request, and each time its description changes |
| `UI unit 1/2` and `UI unit 2/2` | Fast tests of the UI (`npm run test:fast`), in two shards. The first shard also runs knip. The second saves the Rust core module when it compiled the module. | Each run |
| UI build | The result of the `UI unit` shards | Each run |
| UI samples 1/2 and UI samples 2/2 | The UI tests that make the clock of each sample, in two shards | Each run |
| UI samples | The result of the UI samples shards | Each run |
| UI browser 1/2 and UI browser 2/2 | Production bundle (`vite build`) and **Generate** in headless Chromium, on the development server and on the production files, in two shards | Each run |
| UI browser | The result of the UI browser shards | Each run |

All jobs start at the same time. Only `Unit tests`, `Gen summary`, `Rec summary`, `UI build`, `UI samples` and `UI browser` start after the jobs whose results they show.

When a pull request to `master` or `prod` changes only documentation, each job runs `.github/scripts/job-due.sh` and stops
after its first steps, without tests. The check is then correct. Documentation is Markdown files, `docs/` and
`clock-generator/docs/`. Docs checks always runs all its steps.

The jobs `Unit`, `Gen`, `Rec` and `UI samples` use the Node add-on of the Rust core. The jobs `UI unit`, `UI samples` and
`UI browser` use its WebAssembly module. Each job gets them from the cache. On a cache miss, the job compiles them
beside its first steps (`.github/actions/rust-core/action.yml`, `.github/scripts/rust-core.sh`). If the compile fails,
the job fails. A pull request to `master` compiles them the quick way: the same sources, in less time, but not the files that ship.
A run by hand on another branch than `master` and `prod` with `-f quick_core=true` does the same. All other runs
compile them the way that ships.

`Rust core` saves the add-on in the cache after its tests pass. `UI unit 2/2` saves the WebAssembly module after its
tests pass. Other jobs do not wait for Rust tests, so `Rust core` stays a required check.
`.github/scripts/core-cache-key.sh` builds the cache keys with no fallback. Add any new core source folder, build
setting or build script there, or compiling jobs fail. Each job prints its processor, peak memory and processor time
(`.github/scripts/runner-usage.sh`).

### Master push follow-up

After a merge to `master`, find the push run with `gh run list --workflow test.yml --event push --branch master --commit <sha>`
and follow it to completion. If it fails, is cancelled or is missing, tell the other maintainers the commit, run link
and first failing job. Fix a confirmed failure promptly in a follow-up pull request.

### Shard durations

After changing record jobs, generation tests or UI tests, refresh the shard duration files from `clock-generator/`:

- Record jobs: `node scripts/ci/update-record-durations.js <downloaded record-jobs-* folder>` (`scripts/blast/shard.py plan <_jobs.json> ci/record-durations.json <count>` prints estimated shard seconds at four jobs per runner).
- Generation tests: `node scripts/ci/update-generation-durations.js <downloaded generation-test-results-* folder>`.
- UI tests: `node scripts/ci/update-page-durations.js <UI unit and UI samples logs>`.

Old durations can slow one shard, but never omit a test.

### Drafts

A draft pull request starts the same checks as an open pull request. When you mark a draft as ready, no new run starts.
GitHub's free plan runs 20 jobs at once. `test.yml` starts 15 jobs for a pull request, then the six summaries.

## Related information

- [How the site is published](site-and-sidecar-publishing.md)
- [Testing](testing.md)
- [Choose checks for the change](../../CONTRIBUTING.md#choose-checks-for-the-change) in CONTRIBUTING.md
