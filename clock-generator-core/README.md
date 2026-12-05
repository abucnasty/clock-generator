# clock-generator-core

The simulator core of the clock generator, in Rust. The generator can give a simulation run to the core in place of the
TypeScript simulator in `clock-generator/src`. The core answers a run with the same values as the TypeScript, and
refuses by name a run that it cannot make yet: the TypeScript then makes it. The core is off by default: the
TypeScript makes every run unless the switch is on.

A job's session keeps the answers it gave and gives a kept answer again when the job asks the same run again. It keeps
at most 32 MiB of requests and answers, keeps no answer larger than 4 MiB, and drops the answer asked least recently
first.

## Contents

| Folder | What it holds |
| --- | --- |
| `crates/core` | The simulator: a config and the game data to a world, the ticks, the run, and the run's answer as text. No platform code. |
| `crates/wasm-session` | The WebAssembly binding. The site loads it in its generation workers when the page address has `?core=on`. |
| `crates/node` | The native Node add-on. The blast loads it in its core mode (`CORE_ADAPTER=core` or `shadow`). |
| `crates/batch` | Several runs of one job in one call, on threads (the add-on's `runJobBatch`). Each answer is the same as one call gives. Native builds only. |
| `data/pickup-radius.json` | The pickup arm's target radius of each belt layout and position, as the TypeScript calculates it. |
| `scripts/build.mjs` | The build of the module for the site and of the add-on for the blast. |
| `scripts/answers_equal.py` | Whether two answers are the same value, as the generator reads them (doubles bit for bit, objects by key in any order); `answers_equal_test.py` is its self-test. Temporary: it goes with the TypeScript simulator. |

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

The UI's unit tests of the core skip when the module is not built. In CI they fail instead.

## Build

From `clock-generator-ui`, `npm run build` builds the module first (`npm run build:core`). The module and the radius
table go to `clock-generator-ui/src/worker/core/`. Git ignores that folder. To use `?core=on` on the dev server, run
`npm run build:core` once before `npm run dev`.

From `clock-generator`, `npm run build:core-addon` builds the add-on to `clock-generator-core/target/engine-node.node`.
The blast's core mode loads that file when `CORE_ADAPTER_ADDON` is not set (see `scripts/blast/blast.core.ts`).

The module has no path of the build machine in it. The build writes the cargo home as `cargo` in the panic locations,
and `crates/wasm-session/build.rs` removes the custom sections.

## Run a blast in core mode

Build the add-on, then run the blast from the repository root with the proven set of the core:

```bash
CORE_ADAPTER=core CORE_ADAPTER_PROVEN=1 CORE_ADAPTER_LOG=<log folder> \
  bash clock-generator/scripts/blast/blast.sh run . <out> --no-store
```

`CORE_ADAPTER_PROVEN=1` turns on every part of the core whose answers were the same as the TypeScript's on every job of
a full blast, planning runs included. The core then makes about nine tenths of the blast's runs. The TypeScript makes the
other runs, and the log folder names the reason for each one. Each job file must be the same, byte for byte, as a blast
without the variables gives. To find a part that gives a difference, set its flag to `0` (for example
`CORE_ADAPTER_PLANNING=0`). `clock-generator/scripts/blast/blast.core.ts` lists all the flags.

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
