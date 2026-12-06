# clock-generator-core

The Rust simulator executes clock generation, build checks and timeline recordings. Node loads the native add-on.
Browser workers load the WebAssembly module. A run outside the supported configuration set reports its refusal to the caller.

See the [Rust engine changelog](CHANGELOG.md) for changes to the simulator and its bindings.

A job's session keeps the answers it gave and gives a kept answer again when the job asks the same run again. It keeps
at most 32 MiB of requests and answers, keeps no answer larger than 4 MiB, and drops the answer asked least recently
first.

## Contents

| Folder | What it holds |
| --- | --- |
| `crates/core` | The simulator: a config and the game data to a world, the ticks, the run, and the run's answer as text. No platform code. |
| `crates/wasm-session` | The WebAssembly binding used by the site's generation, check and timeline workers. |
| `crates/node` | The native add-on used by the Node package, command-line tools and blast jobs. |
| `crates/batch` | Several runs of one job in one call, on threads (the add-on's `runJobBatch`). Each answer is the same as one call gives. Native builds only. |
| `data/pickup-radius.json` | The pickup arm's target radius of each belt layout and position, as the TypeScript calculates it. |
| `scripts/build.mjs` | The build of the module for the site and of the add-on for the blast. |
| `scripts/answers_equal.py` | Whether two answers are the same value, as the generator reads them (doubles bit for bit, objects by key in any order). Its examples run in `answers_equal_test.py`. |

The core reads the radius table and does not calculate the radius. The radius uses trigonometry, and the core must give
the same doubles as the TypeScript. `src/common/belt-pickup-radius-table.test.ts` in `clock-generator` calculates the
table again from `belt-pickup-layout.ts` and compares every value. When that test fails, write the table again from the
same functions.

## Install Rust

Install Rust 1.92.0 with the `wasm32-unknown-unknown` target. With rustup, `rust-toolchain.toml` in this folder selects
the version and the target:

```bash
rustup toolchain install 1.92.0 --profile minimal --target wasm32-unknown-unknown
```

Without rustup, use a Rust 1.92.0 that has the `wasm32-unknown-unknown` standard library. If that library is in a
separate sysroot folder, set `CLOCK_GENERATOR_CORE_SYSROOT` to that folder. The build gives it to rustc as `--sysroot` for
the WebAssembly build only.

Without Rust, the site build stops with this line:

```text
clock-generator-core: cargo was not found, so the Rust core cannot be built; install Rust as clock-generator-core/README.md says
```

The UI tests require the built WebAssembly module.

## Build

From `clock-generator-ui`, `npm run build` builds the module and copies the radius table to
`clock-generator-ui/src/worker/core/`. For local development run `npm run build:core` before `npm run dev`.

From `clock-generator`, run `npm run build:core-addon` to produce `clock-generator-core/target/engine-node.node`.
The Node package and record jobs use this file by default. `CLOCK_CORE_ADDON` can name another build of the add-on.

The module has no path of the build machine in it. The build writes the cargo home as `cargo` in the panic locations,
and `crates/wasm-session/build.rs` removes the custom sections.

## Run a blast

After building the add-on and the generator, run the blast from the repository root.

```bash
bash clock-generator/scripts/blast/blast.sh run . <out> --no-store
```

## Test

From this folder:

```bash
cargo test --locked --workspace
```

The test `fraction::tests::ts_fraction_vectors` compares the core's fractions with vectors of the TypeScript's
`Fraction`. The vectors are not in the repository. Set `CLOCK_GENERATOR_CORE_FRACTION_VECTORS` to a list of `.jsonl`
files to run it; without the variable, the test checks nothing.

## Licence

MIT, as the rest of the repository: see [LICENSE](../LICENSE).
