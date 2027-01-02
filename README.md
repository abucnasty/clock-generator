# Factorio Clock Generator

Design circuit clocks for Factorio builds. Give the generator a build (machines, inserters, belts, chests, mining
drills) and its setpoint. It simulates each tick, finds enable windows for each inserter, and outputs a combinator
blueprint. The clock holds the setpoint with as few inserter wakeups as it can. It shows which clocks recover from a
supply stop or output blockage, and recommends one.

Use the site at <https://clock.abucnasty.dev>.

## Quick start

1. Open <https://clock.abucnasty.dev>.
2. Paste a blueprint, make a build in the Layout view, or open an example.
3. Set your research profile, setpoint and copies, then click **Generate**.
4. Copy the clock blueprint into Factorio and wire it to your inserters.

Guides for new users:

- [Paste a blueprint of your build](docs/user/paste-a-blueprint.md)
- [Build and edit in the Layout view](docs/user/build-in-the-layout-view.md)
- [Parts of a clock blueprint](docs/user/clock-blueprint-parts.md)

## Useful links

- [Documentation index](docs/README.md) — user and maintainer guides
- [Changelog](CHANGELOG.md) — user-visible changes by release
- [Contributing](CONTRIBUTING.md) — pull requests, repository organization and choosing tests
- [Engine README](clock-generator/README.md) — TypeScript library, configuration format and CLI
- [UI README](clock-generator-ui/README.md) — React and Vite site
- [Core README](clock-generator-core/README.md) — Rust simulator (WebAssembly and native add-on)
- [Game verification guide](clock-generator/tests/game/README.md) — Factorio fixtures and recordings

`clock-generator-recorder/` is an unpublished Factorio mod for recording game ticks during development.

Merges to `master` upload a preview site. Releases on `prod` deploy <https://clock.abucnasty.dev>
([How the site is published](docs/maintainer/site-and-sidecar-publishing.md)).

## Running it locally

With Node.js and [Rust](clock-generator-core/README.md#install-rust) installed:

```bash
cd clock-generator-ui
npm ci                             # installs engine and site packages
npm run build -w clock-generator   # makes the engine in clock-generator/dist
npm run build:core                 # makes the WebAssembly simulator (not in git)
npm run dev                        # starts the Vite dev server
```

In `clock-generator-ui`, `npm run build` makes the engine, simulator and site in `clock-generator-ui/dist`.
`npm run lint` runs the UI lint checks.

## Tests

See [Contributing](CONTRIBUTING.md) to select tests for a change.

In `clock-generator` (after `npm ci` in the root folder; `npm run build:core-addon` for generation and core replay
tests):

```bash
npm test                     # unit and core replay tests
npm run test:generation      # sample generation tests (a few minutes)
npm run test:all             # all engine test projects
npm run test:game -- <file>  # Factorio game tests (see the game verification guide)
```

In `clock-generator-ui`, `npm test` runs the UI tests (after `npm run build -w clock-generator` and `npm run build:core`).
`npm run test:browser` generates a clock in headless Chromium after `npm run build`.
