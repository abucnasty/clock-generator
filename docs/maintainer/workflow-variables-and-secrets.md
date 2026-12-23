---
$schema: urn:oasis:names:tc:dita:xsd:reference.xsd
id: workflow-variables-and-secrets
---

# Workflow variables and secrets

The variables, secrets and inputs that the workflows in `.github/workflows/` read, and the names of the CI checks.

## Variables, secrets and inputs

| Name | Type | Read by | Values that have an effect | When it is not set |
| --- | --- | --- | --- | --- |
| `CLOUDFLARE_API_TOKEN` | Secret: an API token of the Cloudflare account, made from the template **Edit Cloudflare Workers** for the account and the zone `abucnasty.dev`. Workers Scripts Edit attaches the custom domain | `release.yml`: `production`, `preview` | None | `production` stops with an error. `preview` shows a warning, does not upload and does not show an error. |
| `CLOUDFLARE_ACCOUNT_ID` | Secret: the account ID on the overview page of the Cloudflare dashboard | `release.yml`: `production`, `preview` | None | The same as `CLOUDFLARE_API_TOKEN`. |
| `GITHUB_TOKEN` | Secret that GitHub Actions gives to each run | `release.yml`: `release`, as `GH_TOKEN`, with the permissions `contents: write` and `pull-requests: read`. `production` reads the latest GitHub release with it. | None | Not possible: GitHub Actions always sets it. |
| `generation` | Input of `test.yml`: `true` or `false` | `test.yml`: `changes` (Changed files), `generation` (Gen summary) | `true`: the generation tests start, also when the changes are only documentation. `release.yml` gives `true`. | A start of `test.yml` by hand: `true`. A start from a different workflow: `false`. A pull request has no input: see the checks. |

## CI checks

The check names are the `name` values in `test.yml`.

On each push to `master`, Test checks the pushed commit independently of Release. `Changed files` sets `generation`
to `true` before it looks at any files. All checks below run except the record checks and the pull request step
that checks Avoid words. The names of `Unit tests`, `Rust core`, `Gen summary`, `UI build`, `UI browser`, `UI samples` and the skipped
`Rec summary` start with `Master push / ` in this run. The table shows the names and conditions for pull requests,
manual runs and Release calls.

| Check | Tests | When it starts |
| --- | --- | --- |
| Changed files | Finds if a pull request changes only documentation: Markdown files, `docs/` and `clock-generator/docs/`. Finds if the cache has the compiled Rust core. | Pull requests to `master` or `hotfix/`, and runs with `generation` set to `true` |
| Unit 1/4 to Unit 4/4 | `npm test` in `clock-generator`, in four shards | Each run. Not when Changed files finds only documentation. |
| Code checks | knip, knip --production (`knip:prod`), type check, `npm run build` and lint in `clock-generator` | Each run. Not when Changed files finds only documentation. |
| Core build | Builds the Node add-on of the Rust core for the jobs `Unit`, `Gen`, `Rec` and `UI samples` | When the cache does not have the add-on for the same sources. Not when Changed files finds only documentation. |
| Rust core | `cargo test` in `clock-generator-core`. Fails if Core build fails. | Each run. Not when Changed files finds only documentation. |
| Unit tests | The result of the Unit shards and Code checks | Each run. Not when Changed files finds only documentation. |
| Docs checks | The configuration file fields topic agrees with its source. The bold labels of the user topics are correct. On a pull request, the Markdown lines it adds use none of the glossary Avoid words. | Each run |
| Gen 1/6 to Gen 6/6 | The generation tests, in six shards | When Changed files finds changes that are not documentation, and the pull request is not a draft |
| Gen summary | The result of the Gen shards | Pull requests to `master` or `hotfix/`, and runs with `generation` set to `true`. Correct when the changes are only documentation. |
| Rec 1/3 to Rec 3/3 | The samples and fixtures of the blast, in three shards | Pull requests only, when Changed files finds changes that are not documentation, and the pull request is not a draft |
| Rec summary | Compares the results with the record in `clock-generator/record/` | Pull requests to `master` or `hotfix/` only. Correct when the changes are only documentation. |
| UI build | Build, knip, lint, icons and the unit tests of the UI | Each run. Not when Changed files finds only documentation. |
| UI samples | The UI tests that make the clock of each sample | Each run. Not when Changed files finds only documentation. |
| UI browser | **Generate** in headless Chromium, on the development server and on the production files | Each run. Not when Changed files finds only documentation. |

### Drafts

A draft pull request does not start the heavy tests: the Gen shards and the Rec shards. On a draft, Gen summary and
Rec summary start and stop with the error "not run on a draft". To start the generation tests on the branch of a
draft, type this command:

```bash
gh workflow run test.yml --ref <branch>
```

That run does not include the Rec shards: they start only on a pull request. When the pull request is not a draft, all
the checks start.

## Related information

- [How the site is published](site-and-sidecar-publishing.md)
- [The CI jobs](../../CONTRIBUTING.md#the-ci-jobs) in CONTRIBUTING.md
