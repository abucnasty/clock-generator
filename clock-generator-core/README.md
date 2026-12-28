# clock-generator-core

The Rust simulator executes clock generation, build checks and timeline recordings. Node loads the native add-on.
Browser workers load the WebAssembly module. A run outside the supported configuration set reports its refusal to the caller.

`git log -- clock-generator-core`, run in the root folder, lists the changes to the simulator and its bindings. The
[old changelog](CHANGELOG.md) is not continued.

A job's session keeps the answers it gave and gives a kept answer again when the job asks the same run again. It keeps
at most 32 MiB of requests and answers, keeps no answer larger than 4 MiB, and drops the answer asked least recently
first. An answer in a compact form counts as many bytes as the same answer in the ordinary form.

## Contents

| Folder | What it holds |
| --- | --- |
| `crates/core` | The simulator: a config and the game data to a world, the ticks, the run, and the run's answer as text. No platform code. |
| `crates/wasm-session` | The WebAssembly binding used by the site's generation, check and timeline workers. |
| `crates/node` | The native add-on used by the Node package, command-line tools and blast jobs. |
| `crates/job` | One request of a job for the add-on (`runJob`), with its panics caught. Native builds only. |
| `scripts/build.mjs` | The build of the module for the site and of the add-on for the blast. |
| `scripts/answers_equal.py` | Whether two answers are the same value, as the generator reads them (doubles bit for bit, objects by key in any order). Its examples run in `answers_equal_test.py`. |

### Belt pickup geometry

A moving lane or a lane under backpressure reports a stack position in units of 1/256 tile. At pickup the Rust arm computes the distance from its pivot to that position. Straight and underground layouts use perpendicular lane offsets. A bend uses a quarter circle with lane radii 188.16 and 67.84, and cuts off the distances from its corner to whole units. Captures from Factorio 2.1.21 constrain hand travel on these approaches. The two bend lines measured 295 and 106 units. The formulas compute distances for every whole position, including positions absent from the recordings. [Ordinary calibration](https://github.com/abucnasty/clock-generator/commit/f9bec221) · [Hand travel clips](../clock-generator/tests/game/mechanics/belt-pickup/fixtures/different-items/arm-travel-clips.json.zst) · [Bend calibration](https://github.com/abucnasty/clock-generator/commit/fb7c6e73) · [Bend captures](../clock-generator/tests/game/mechanics/belt-bend/right-upstream-hands.json.zst)

The first Rust import retained the TypeScript model’s binary64 results. A test fixture checks all 3,584 positions beside and in line with a belt against the Rust calculation. A configured built-in arm holds its approach and preferred lane. An explicit legacy table still supplies its own rows, including custom layouts. For a low-level `Pickup::Belt` literal, construct its `radius` field with `engine::belts::PickupRadius::from_rows(rows)`. Raw world descriptions retain their supplied rows, arm radius and last movement tick. Part diagnostics compute their requested rows when producing the response. [Original import](https://github.com/abucnasty/clock-generator/commit/46246ef3) · [Rust geometry](crates/core/src/world/belts/pickup_geometry.rs)

## Contributor guide

### Follow a run

1. [`requestOf` in the TypeScript run backend][backend] encodes the config, options and requested answer fields.
   `CoreCall.run` sends the text through one of two bindings. [Node][node-host] calls the [native add-on][node],
   which delegates a single request to [`run_at`][job]. A [browser worker][worker-host] writes the text into the
   [WebAssembly session][wasm] and calls `run_job`.
2. Both paths call [`Request::read`][request]. [`Request::run`][session] dispatches ordinary runs, prepare-only
   requests and [part commands][part]. For an ordinary run, the session first checks for a saved answer. On a miss,
   `Session::admit` reuses the parsed config and, when available, the world and plan prepared for the same inputs.
3. On the preparation path, the [build][build] resolves the config against the job's [game data][game-data].
   [Preparation][prepare] constructs the world and supplies the craft counts for the [plan][plan].
   `Session::run_admitted` passes the admitted input to [`clock_run`][run]. Follow that function for the
   order of recording and stop decisions, and [`step`][update] for entity visits within a tick.
4. The completed [`RunOutcome`][outcome] holds the selected observations. [`outcome_text`][response] borrows
   them to write the answer. Back in TypeScript, the [run backend][backend] checks the response and
   [`builtRunOf`][result] constructs the result read by the generator.

### Where to change something

| Change | Source |
| --- | --- |
| Config field or game data | Match the [TypeScript config producer](../clock-generator/src/crafting/plan/core-config.ts) to the [Rust config reader](crates/core/src/contracts/config.rs). Follow [prototype lookups][game-data] into the [resolved build][build] and [world installation](crates/core/src/build/world.rs). |
| Entity behavior or visit order | Start with the [machine](crates/core/src/world/machine.rs), [inserter](crates/core/src/world/inserter.rs), [drill](crates/core/src/world/drill.rs) or [container](crates/core/src/world/container.rs). [Tick updates][update] walk the [scheduler](crates/core/src/world/scheduling.rs). The [part probe][part] selects its own visits. |
| Controls or planning | [Configured controls](crates/core/src/build/controls.rs) come from overrides. [Planned controls](crates/core/src/planning/controls.rs) compile the [plan arithmetic][plan]. [World controls](crates/core/src/world/control.rs) evaluate the installed controls. [Preparation][prepare] supplies craft counts and implements `RunOptions::world_of`. |
| Repeat detection or a run stop | [World keys](crates/core/src/world/repeat_key.rs) define which states compare equal. [Repeat bins](crates/core/src/execution/repeat.rs) determine when a comparison is eligible. [`clock_run`][run] acts on the result. |
| Request check or refusal | The [request reader][request] checks the envelope, operation and members. The [option reader](crates/core/src/contracts/options/mod.rs) decodes run options. Check [`refused_before_the_run`][run] for unsupported combinations. |
| Diagnostic request | See the request types for [output-block replay](crates/core/src/contracts/options/output_block.rs) and [phase crossings](crates/core/src/contracts/options/phase_crossings.rs). Their drivers are in [output_block.rs](crates/core/src/execution/traces/output_block.rs) and [phase_crossings.rs](crates/core/src/execution/traces/phase_crossings.rs). |
| JSON order or a numeric marker | [Ordered JSON](crates/core/src/serialization/mod.rs) preserves the order of keys in the input. [Number encoding](crates/core/src/serialization/json_numbers.rs) writes numeric values and special markers. |
| Response field | Follow the [completed outcome and plan snapshots][outcome] into the [answer writer][response], its [plan](crates/core/src/contracts/response/plan.rs) or [stock](crates/core/src/contracts/response/stock.rs) projection, then the [TypeScript reader][result]. |
| Recording or final history | Tick recorders collect [transitions](crates/core/src/recording/states.rs), [transfers](crates/core/src/recording/transfers.rs) and the [timeline](crates/core/src/recording/timeline.rs). [Final history](crates/core/src/execution/history.rs) maps recorded transfers onto plan windows. See the [timeline reader](../clock-generator/src/crafting/plan/core-timeline.ts) for the host view. |
| Loss trial or shared lane | [Loss trials](crates/core/src/execution/loss.rs) set gates and judge recovery. [Copies installation](crates/core/src/build/copies.rs) connects the lanes. [Shared-lane motion](crates/core/src/world/belts/shared_lane.rs) advances their contents. |
| Host integration | Start at [`CoreCall`][backend]. Follow [Node][node-host] to the [add-on][node] and its [request call][job], or the [worker session][worker-host] to the [WebAssembly exports][wasm]. |

[backend]: ../clock-generator/src/crafting/plan/run-backend.ts
[node-host]: ../clock-generator/src/node/native.ts
[node]: crates/node/src/lib.rs
[job]: crates/job/src/lib.rs
[worker-host]: ../clock-generator-ui/src/worker/coreSession.ts
[wasm]: crates/wasm-session/src/lib.rs
[request]: crates/core/src/contracts/request.rs
[session]: crates/core/src/session/mod.rs
[part]: crates/core/src/session/part.rs
[build]: crates/core/src/build/mod.rs
[game-data]: crates/core/src/game_data.rs
[prepare]: crates/core/src/execution/prepare.rs
[plan]: crates/core/src/planning/plan.rs
[run]: crates/core/src/execution/run.rs
[update]: crates/core/src/world/update.rs
[outcome]: crates/core/src/execution/outcome.rs
[response]: crates/core/src/contracts/response/mod.rs
[result]: ../clock-generator/src/crafting/plan/core-result.ts

## Install Rust

Install Rust 1.101.0 with the `wasm32-unknown-unknown` target. With rustup, `rust-toolchain.toml` in this folder selects
the version and the target:

```bash
rustup toolchain install 1.101.0 --profile minimal --target wasm32-unknown-unknown
```

Without rustup, use a Rust 1.101.0 that has the `wasm32-unknown-unknown` standard library. If that library is in a
separate sysroot folder, set `CLOCK_GENERATOR_CORE_SYSROOT` to that folder. The build gives it to rustc as `--sysroot` for
the WebAssembly build only. asdf takes the version from `.tool-versions` in the root of the repository.

Without Rust, the site build stops with this line:

```text
clock-generator-core: cargo was not found, so the Rust core cannot be built; install Rust as clock-generator-core/README.md says
```

The UI tests require the built WebAssembly module.

## Build

Use the shipped build for measurements, blasts, CI and releases. Use the quick local build only while iterating on Rust
code.

| Build | Command | Output | Use for |
| --- | --- | --- | --- |
| Shipped add-on | `npm run build:core-addon` (in `clock-generator`) | `clock-generator-core/target/engine-node.node` | Measurements, blasts, CI, releases |
| Shipped module | `npm run build:core` or `npm run build` (in `clock-generator-ui`) | `clock-generator-ui/src/worker/core/engine_wasm_session.wasm` | Measurements, UI builds, CI, releases |
| Quick local add-on | `npm run build:core-addon:local` (in `clock-generator`) | `clock-generator-core/target/local/engine-node.node` | Local Rust edits (`CLOCK_CORE_ADDON=../clock-generator-core/target/local/engine-node.node`) |
| Quick local module | `npm run build:core:local` (in `clock-generator-ui`) | `clock-generator-core/target/local/engine_wasm_session.wasm` | Local Rust edits in UI dev/tests (`CLOCK_CORE_WASM=../clock-generator-core/target/local/engine_wasm_session.wasm`) |

The quick local builds use separate incremental Cargo profiles (`local` and `local-addon`) and write into
`clock-generator-core/target/local/`, so they never overwrite the shipped files. `vite build` refuses `CLOCK_CORE_WASM`,
so a production UI build always bundles the shipped module. On macOS, `scripts/build.mjs` adds the add-on linker flags
itself, so no `RUSTFLAGS` setting is needed.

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

Outside dependencies compile at `opt-level = 2` with `debug = "line-tables-only"` in `[profile.dev]`.

The test `fraction::tests::ts_fraction_vectors` compares the core's fractions with vectors of the TypeScript's
`Fraction`. The vectors are not in the repository. Set `CLOCK_GENERATOR_CORE_FRACTION_VECTORS` to a list of `.jsonl`
files to run it; without the variable, the test checks nothing.

## Licence

MIT, as the rest of the repository: see [LICENSE](../LICENSE).
