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
| `GITHUB_TOKEN` | Secret that GitHub Actions gives to each run | `release.yml`: `release`, as `GH_TOKEN`, with the permission `contents: write`. `production` reads the latest GitHub release with it. | None | Not possible: GitHub Actions always sets it. |
| `branch` | Input of `preview-release.yml` | `preview-release.yml`: `build`, `upload` | `release/<slug>`, at most 47 characters. A different value stops the run. | Not possible: the input is necessary. |
| `generation` | Input of `test.yml`: `true` or `false` | `test.yml`: `changes` (Changed files), `generation` (Gen summary) | `true`: the generation tests start, also when the changes are only documentation. `release.yml` gives `true`. | A start of `test.yml` by hand: `true`. A start from a different workflow: `false`. A pull request has no input: see the checks. |

`CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` are secrets of the GitHub environment `cloudflare`, not of the
repository. Only runs from `master` and `prod` can use this environment. A job reads the secrets only
when it has `environment: cloudflare`. To set a value, use `gh secret set <name> --env cloudflare`.

## CI checks

The check names are the `name` values in `test.yml`.

On each push to `master`, Test checks the pushed commit independently of Release. `Changed files` sets `generation`
to `true` before it looks at any files. All checks below run except the record checks and the pull request step
that checks Avoid words. The names of `Unit tests`, `Code checks`, `Docs checks`, `Rust core`, `Gen summary`, `UI build`, `UI browser`, `UI samples` and the skipped
`Rec summary` start with `Master push / ` in this run. The table shows the names and conditions for pull requests,
manual runs and Release calls.

| Check | Tests | When it starts |
| --- | --- | --- |
| Changed files | Finds if a pull request changes only documentation: Markdown files, `docs/` and `clock-generator/docs/`. Finds if the cache has the compiled Rust core. | Pull requests to `master` or `prod`, and runs with `generation` set to `true` |
| `Unit 1/2` and `Unit 2/2` | `npm test` in `clock-generator`, in two shards | Each run. Not when Changed files finds only documentation. |
| Code checks | knip, knip --production (`knip:prod`), type check, `npm run build` and lint in `clock-generator`; type check (`tsc -b`), lint and icons in `clock-generator-ui` | Each run. Not when Changed files finds only documentation. |
| Core build | Builds the Node add-on of the Rust core for the jobs `Unit`, `Gen`, `Rec` and `UI samples` | When the cache does not have the add-on for the same sources. Not when Changed files finds only documentation. |
| Wasm build | Builds the WebAssembly module of the Rust core for the jobs `UI build`, `UI samples` and `UI browser` | When the cache does not have the module for the same sources. Not when Changed files finds only documentation. |
| Rust core | `cargo test` in `clock-generator-core`. Fails if Core build fails. | Each run. Not when Changed files finds only documentation. |
| Unit tests | The result of the Unit shards and Code checks | Each run. Not when Changed files finds only documentation. |
| Docs checks | The configuration file fields topic agrees with its source. The bold labels of the user topics are correct. On a pull request, the Markdown lines it adds use none of the glossary Avoid words. | Each run |
| Gen 1/2 and Gen 2/2 | The generation tests, in two shards | When Changed files finds changes that are not documentation |
| Gen summary | The result of the Gen shards | Pull requests to `master` or `prod`, and runs with `generation` set to `true`. Correct when the changes are only documentation. |
| Rec 1/2 and Rec 2/2 | The samples and fixtures of the blast, in two shards | Pull requests only, when Changed files finds changes that are not documentation |
| Rec summary | Compares the results with the record in `clock-generator/record/` | Pull requests to `master` or `prod` only. Correct when the changes are only documentation. |
| UI build | knip, fast tests of the UI (`npm run test:fast`) and saves the Rust core module when built | Each run. Not when Changed files finds only documentation. |
| UI samples | The UI tests that make the clock of each sample | Each run. Not when Changed files finds only documentation. |
| UI browser | Production bundle (`vite build`) and **Generate** in headless Chromium, on the development server and on the production files | Each run. Not when Changed files finds only documentation. |

When a pull request changes only documentation, the jobs of `Unit tests`, `Code checks`, `Rust core`, `UI build`, `UI browser` and
`UI samples` do not start. The job `docs-only` reports these checks as correct.

### Drafts

A draft pull request starts the same checks as an open pull request. When you mark a draft as ready, no new run starts.

## Related information

- [How the site is published](site-and-sidecar-publishing.md)
- [The CI jobs](../../CONTRIBUTING.md#the-ci-jobs) in CONTRIBUTING.md
