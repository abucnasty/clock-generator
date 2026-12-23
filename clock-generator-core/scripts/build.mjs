// Builds the Rust core of this workspace for the generator. Run from anywhere:
//
//   node clock-generator-core/scripts/build.mjs wasm [--local]   the WebAssembly session the site loads. Default writes
//                                                                the shipped release build to
//                                                                clock-generator-ui/src/worker/core/ (ignored by git).
//                                                                The UI's `npm run build` runs it (`build:core`).
//   node clock-generator-core/scripts/build.mjs addon [--local]  the Node add-on loaded by the generator and blast. Default
//                                                                writes the shipped add-on to
//                                                                clock-generator-core/target/engine-node.node. The
//                                                                generator's `npm run build:core-addon` runs it.
//
// `--local` builds with the incremental `local` / `local-addon` profiles into clock-generator-core/target/local/ so local
// simulator edits recompile quickly without overwriting or being mistaken for shipped builds. Never use `--local` for
// measurements, CI or releases.
//
// Needs cargo with the Rust version of rust-toolchain.toml and, for `wasm`, its wasm32-unknown-unknown target. Where
// that target's standard library is not installed by rustup, CLOCK_GENERATOR_CORE_SYSROOT names a sysroot folder that
// holds it (passed to rustc as --sysroot for the WebAssembly build only). Without cargo the script stops with one line
// and exit code 1, so a build of the site never goes on without its module. CARGO and RUSTC, where set, name the
// programs to run, as cargo itself reads them.
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const workspace = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repository = path.dirname(workspace);
const manifest = path.join(workspace, 'Cargo.toml');
const targetDir = process.env.CARGO_TARGET_DIR
    ? path.resolve(workspace, process.env.CARGO_TARGET_DIR)
    : path.join(workspace, 'target');

const args = process.argv.slice(2);
const kind = args[0];
const rest = args.slice(1);
const local = rest.length === 1 && rest[0] === '--local';
if ((kind !== 'wasm' && kind !== 'addon') || (rest.length > 0 && !local)) {
    console.error('usage: node clock-generator-core/scripts/build.mjs wasm|addon [--local]');
    process.exit(2);
}

const cargo = process.env.CARGO ?? 'cargo';
const found = spawnSync(cargo, ['--version'], { cwd: workspace, encoding: 'utf8' });
if (found.error || found.status !== 0) {
    console.error('clock-generator-core: cargo was not found, so the Rust core cannot be built; install Rust as clock-generator-core/README.md says');
    process.exit(1);
}

function run(cargoArgs, env) {
    const result = spawnSync(cargo, cargoArgs, { cwd: workspace, stdio: 'inherit', env });
    if (result.status !== 0) {
        console.error(`clock-generator-core: cargo ${cargoArgs.slice(0, 2).join(' ')} failed (exit ${result.status ?? result.signal})`);
        process.exit(1);
    }
}

function copied(from, to, isLocal) {
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(from, to);
    const bytes = fs.readFileSync(to);
    const digest = crypto.createHash('sha256').update(bytes).digest('hex');
    const rel = path.relative(repository, to);
    if (isLocal) {
        console.log(`clock-generator-core: [local] ${rel} (${bytes.length} bytes, sha256 ${digest.slice(0, 12)}) — quick local build, not for measurements or releases`);
    } else {
        console.log(`clock-generator-core: ${rel} (${bytes.length} bytes, sha256 ${digest.slice(0, 12)})`);
    }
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
    // On macOS, native add-on builds often carry ld64's `dynamic_lookup` in RUSTFLAGS; strip that so wasm-ld sees the
    // wasm32 rustflags above instead of an unsupported macOS linker flag.
    let env = process.env;
    if (process.platform === 'darwin' && process.env.RUSTFLAGS?.includes('dynamic_lookup')) {
        env = { ...process.env };
        delete env.RUSTFLAGS;
    }
    const profileArgs = local ? ['--profile', 'local'] : ['--release'];
    const profileDir = local ? 'local' : 'release';
    run(['build', ...profileArgs, '--locked', '--target', 'wasm32-unknown-unknown', '-p', 'engine-wasm-session',
        '--manifest-path', manifest, '--config', `target.wasm32-unknown-unknown.rustflags=${JSON.stringify(flags)}`], env);
    const dest = local
        ? path.join(workspace, 'target', 'local', 'engine_wasm_session.wasm')
        : path.join(repository, 'clock-generator-ui', 'src', 'worker', 'core', 'engine_wasm_session.wasm');
    copied(path.join(targetDir, 'wasm32-unknown-unknown', profileDir, 'engine_wasm_session.wasm'), dest, local);
} else {
    // the profile `addon` (and `local-addon`) unwinds a panic, so that the add-on returns it as a refusal
    const profile = local ? 'local-addon' : 'addon';
    let env = process.env;
    if (process.platform === 'darwin' && !process.env.RUSTFLAGS?.includes('dynamic_lookup')) {
        const darwinFlags = '-C link-arg=-undefined -C link-arg=dynamic_lookup';
        const existing = process.env.RUSTFLAGS?.trim();
        env = { ...process.env, RUSTFLAGS: existing ? `${existing} ${darwinFlags}` : darwinFlags };
    }
    run(['build', '--profile', profile, '--locked', '-p', 'engine-node', '--manifest-path', manifest], env);
    const library = { linux: 'libengine_node.so', darwin: 'libengine_node.dylib', win32: 'engine_node.dll' }[process.platform];
    if (!library) {
        console.error(`clock-generator-core: no add-on file name for ${process.platform}`);
        process.exit(1);
    }
    const dest = local
        ? path.join(workspace, 'target', 'local', 'engine-node.node')
        : path.join(workspace, 'target', 'engine-node.node');
    copied(path.join(targetDir, profile, library), dest, local);
}
