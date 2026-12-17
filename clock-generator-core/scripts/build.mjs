// Builds the Rust core of this workspace for the generator. Run from anywhere:
//
//   node clock-generator-core/scripts/build.mjs wasm    the WebAssembly session the site loads, written to
//                                                       clock-generator-ui/src/worker/core/ (ignored by git). The UI's `npm run build` runs it (`build:core`).
//   node clock-generator-core/scripts/build.mjs addon   the Node add-on loaded by the generator and blast, written to
//                                                       clock-generator-core/target/engine-node.node. The generator's
//                                                       `npm run build:core-addon` runs it.
//
// Needs cargo with the Rust version of rust-toolchain.toml and, for `wasm`, its wasm32-unknown-unknown target. Where
// that target's standard library is not installed by rustup, CLOCK_GENERATOR_CORE_SYSROOT names a sysroot folder that
// holds it (passed to rustc as --sysroot for the WebAssembly build only). Without cargo the script stops with one line
// and exit code 1, so a build of the site never goes on without its module. CARGO and RUSTC, where set, name the
// programs to run, as cargo itself reads them. CARGO_TARGET_DIR, where set, is the folder cargo builds in (each CI runner
// of the Mac has its own); the files are copied from there.
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const workspace = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repository = path.dirname(workspace);
const manifest = path.join(workspace, 'Cargo.toml');
// cargo runs in the workspace, so a relative CARGO_TARGET_DIR is relative to it
const built = process.env.CARGO_TARGET_DIR ? path.resolve(workspace, process.env.CARGO_TARGET_DIR) : path.join(workspace, 'target');
const kind = process.argv[2];
if (kind !== 'wasm' && kind !== 'addon') {
    console.error('usage: node clock-generator-core/scripts/build.mjs wasm|addon');
    process.exit(2);
}

const cargo = process.env.CARGO ?? 'cargo';
const found = spawnSync(cargo, ['--version'], { cwd: workspace, encoding: 'utf8' });
if (found.error || found.status !== 0) {
    console.error('clock-generator-core: cargo was not found, so the Rust core cannot be built; install Rust as clock-generator-core/README.md says');
    process.exit(1);
}

function run(args) {
    const result = spawnSync(cargo, args, { cwd: workspace, stdio: 'inherit' });
    if (result.status !== 0) {
        console.error(`clock-generator-core: cargo ${args.slice(0, 2).join(' ')} failed (exit ${result.status ?? result.signal})`);
        process.exit(1);
    }
}

function copied(from, to) {
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(from, to);
    const bytes = fs.readFileSync(to);
    const digest = crypto.createHash('sha256').update(bytes).digest('hex');
    console.log(`clock-generator-core: ${path.relative(repository, to)} (${bytes.length} bytes, sha256 ${digest.slice(0, 12)})`);
}

const version = spawnSync(process.env.RUSTC ?? 'rustc', ['--version'], { cwd: workspace, encoding: 'utf8' }).stdout?.trim();
console.log(`clock-generator-core: ${found.stdout.trim()}, ${version ?? 'rustc not found'}`);

if (kind === 'wasm') {
    // The module names the registry crates' files in its panic locations: the cargo home is written as `cargo`, so no
    // path of the building machine is in it. build.rs of crates/wasm-session sets the stack and strips the module.
    const cargoHome = process.env.CARGO_HOME ?? path.join(os.homedir(), '.cargo');
    const flags = [`--remap-path-prefix=${cargoHome}=cargo`];
    const sysroot = process.env.CLOCK_GENERATOR_CORE_SYSROOT;
    if (sysroot) flags.push('--sysroot', sysroot);
    run(['build', '--release', '--locked', '--target', 'wasm32-unknown-unknown', '-p', 'engine-wasm-session',
        '--manifest-path', manifest, '--config', `target.wasm32-unknown-unknown.rustflags=${JSON.stringify(flags)}`]);
    const core = path.join(repository, 'clock-generator-ui', 'src', 'worker', 'core');
    copied(path.join(built, 'wasm32-unknown-unknown', 'release', 'engine_wasm_session.wasm'), path.join(core, 'engine_wasm_session.wasm'));
} else {
    // the profile `addon` unwinds a panic, so that the add-on returns it as a refusal
    run(['build', '--profile', 'addon', '--locked', '-p', 'engine-node', '--manifest-path', manifest]);
    const library = { linux: 'libengine_node.so', darwin: 'libengine_node.dylib', win32: 'engine_node.dll' }[process.platform];
    if (!library) {
        console.error(`clock-generator-core: no add-on file name for ${process.platform}`);
        process.exit(1);
    }
    copied(path.join(built, 'addon', library), path.join(workspace, 'target', 'engine-node.node'));
}
