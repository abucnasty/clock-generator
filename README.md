# Factorio Clock Generator

A clock generator for Factorio builds. Describe a build (its machines, inserters, belts, chests and drills, and the
rate it should make) and the generator simulates it tick by tick, works out when each inserter has to be enabled, and
gives you a blueprint of decider combinators that clock the inserters, so the build holds exactly its setpoint with
as few inserter wakeups as it can. It lists the clocks it could make, says which hold the rate and go back to it by themselves after a
supply stop or an output blockage, and selects one.

Use it on the site: <https://clock.abucnasty.dev>. The source is at
<https://github.com/abucnasty/clock-generator>.

## Repository

- `clock-generator/`: the engine, a TypeScript library that checks a configuration, simulates the build and generates the
  clocks as blueprints; also the `record` and `verify` commands that compare a build in the game with the simulator.
  See its [README](clock-generator/README.md).
- `clock-generator-ui/`: the site, a React and Vite app that builds a configuration, runs the engine in web workers and shows
  the clocks. See its [README](clock-generator-ui/README.md).
- `clock-generator-recorder/`: a Factorio mod for development that records every tick of a running build, for
  comparing the game with the simulator. It is not published.

## Running it locally

With Node.js and [Rust](clock-generator-core/README.md#install-rust) installed:

```bash
cd clock-generator-ui
npm ci               # the packages of the engine and of the site
npm run build -w clock-generator   # builds the engine
npm run build:core   # builds the simulator, which is not in git
npm run dev          # the site at the address Vite prints
```

`npm run build` in `clock-generator-ui` builds the engine and the site into `clock-generator-ui/dist`, and
`npm run lint` lints the UI.

## Tests

See [Contributing](CONTRIBUTING.md) for resource organization and choosing checks appropriate to a change.

In `clock-generator` (after `npm ci` in the root folder):

```bash
npm test                 # the unit tests
npm run test:generation  # the generation tests: the clocks of whole samples, a few minutes
npm run test:all         # both
npm run test:game -- <file> # selected game checks; requires Factorio (see the game verification guide)
```

In `clock-generator-ui`, `npm test` runs the UI's tests, and `npm run test:browser` generates a clock in a real browser.

The [game verification guide](clock-generator/tests/game/README.md) covers installation, mechanic fixtures, clock-build
checks and retained probe captures.

## Versioning

The clock generator and its UI (`clock-generator`, `clock-generator-ui`) share one version. Bump the two together, with a
section for the new version in `CHANGELOG.md`. Only the merge of a **release pull request** releases a version
(`.github/workflows/release.yml`): from a branch `release/<slug>` into the protected branch `prod`.

Every merge into `master` releases nothing: its changelog entry waits in its description for the next release pull request. On a
push to `prod`, a version with no release gets a tag and a GitHub release. A push where the generator has no new version fails.
The steps are in [Releasing](CONTRIBUTING.md#releasing).

The same workflow deploys the site, a Cloudflare Worker with static assets (`clock-generator-ui/wrangler.jsonc`);
Cloudflare deploys nothing by itself. The site users use is deployed when a version is released, from
the commit of its tag and after its GitHub release exists, so `master` can run ahead of what users have. A fix
reaches them with a release: a version bump and its changelog section.
Every merge to `master` is also uploaded as a preview, with its address in the summary of the workflow run; the
UAT of a release runs there. A release or feature branch can have a preview of its own
(`.github/workflows/preview-release.yml`). The deployments need the secrets `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`
([Workflow variables and secrets](docs/maintainer/workflow-variables-and-secrets.md)). Starting the workflow by hand
on `prod` (a recovery) deploys the latest released tag again; it never makes a release. The old address on Vercel only redirects
to the new one (`vercel.json`, deployed by hand: [Move the site to Cloudflare](docs/maintainer/move-the-site-to-cloudflare.md)).

The `clock-generator-recorder` mod is a development tool. It keeps its own version by hand and is not published. It
carries its own copy of the Lua that describes a build (`scripts/describe/`).
