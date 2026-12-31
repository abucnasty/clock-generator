// .github/scripts/preview-build.sh: preview builds reuse only exact-key shipping WASM and matching node_modules, and
// rebuild cleanly on miss, changed input or damaged artifact.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const repo_root = path.resolve(__dirname, '../../..');
const scripts_dir = path.join(repo_root, '.github/scripts');
const runner = { RUNNER_OS: 'Linux', RUNNER_ARCH: 'X64', ImageOS: 'ubuntu26', ImageVersion: '20261220.41.1' };
const git_user = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
const wasm_rel = 'clock-generator-ui/src/worker/core/engine_wasm_session.wasm';

const required_fn_exports = [
    'input_alloc',
    'out_ptr',
    'out_free',
    'take_panic',
    'open_builtin_job',
    'open_job',
    'run_job',
    'close_job',
    'job_sizes',
];

/** Builds a minimal valid WebAssembly module with zero imports and the given function exports plus memory. */
function makeWasmModule(fn_exports: string[], include_memory = true, include_import = false): Uint8Array {
    const uleb = (n: number): number[] => {
        const out: number[] = [];
        let value = n;
        do {
            let byte = value & 0x7f;
            value >>>= 7;
            if (value !== 0) byte |= 0x80;
            out.push(byte);
        } while (value !== 0);
        return out;
    };
    const str = (text: string) => {
        const bytes = Array.from(Buffer.from(text, 'utf8'));
        return [...uleb(bytes.length), ...bytes];
    };
    const section = (id: number, body: number[]) => [id, ...uleb(body.length), ...body];
    const fn_count = fn_exports.length;
    const import_offset = include_import ? 1 : 0;

    const types = section(1, [1, 0x60, 0x00, 0x00]); // 1 type: () -> ()
    const imports = include_import ? section(2, [1, ...str('env'), ...str('imp'), 0x00, 0x00]) : [];
    const funcs = fn_count > 0 ? section(3, [...uleb(fn_count), ...Array(fn_count).fill(0)]) : [];
    const memories = include_memory ? section(5, [1, 0x00, 0x01]) : [];
    const export_entries: number[][] = [];
    if (include_memory) export_entries.push([...str('memory'), 0x02, 0]);
    for (let i = 0; i < fn_count; i++) {
        export_entries.push([...str(fn_exports[i]), 0x00, ...uleb(i + import_offset)]);
    }
    const exports_sec = export_entries.length > 0
        ? section(7, [...uleb(export_entries.length), ...export_entries.flat()])
        : [];
    const code = fn_count > 0
        ? section(10, [...uleb(fn_count), ...Array.from({ length: fn_count }, () => [0x02, 0x00, 0x0b]).flat()])
        : [];

    return Uint8Array.from([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00, ...types, ...imports, ...funcs, ...memories, ...exports_sec, ...code]);
}

describe('preview-build.sh', () => {
    let dir: string, repo: string, output: string, summary: string, valid_wasm: Uint8Array;

    const write = (rel: string, content: string | Uint8Array, mode?: number) => {
        const full = path.join(repo, rel);
        fs.mkdirSync(path.dirname(full), { recursive: true });
        fs.writeFileSync(full, content, { mode });
    };
    const writeRoot = (rel: string, content: string | Uint8Array, mode?: number) => {
        const full = path.join(dir, rel);
        fs.mkdirSync(path.dirname(full), { recursive: true });
        fs.writeFileSync(full, content, { mode });
    };
    const readRoot = (rel: string) => fs.readFileSync(path.join(dir, rel), 'utf8');
    const git = (...args: string[]) => {
        const done = spawnSync('git', args, { cwd: repo, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: dir, ...git_user } });
        if (done.status !== 0) throw new Error(done.stderr);
    };
    const commit = () => { git('add', '-A'); git('commit', '-q', '-m', 'change'); };

    const installValidModules = (lock_packages: Record<string, Record<string, unknown>>) => {
        fs.rmSync(path.join(repo, 'node_modules'), { recursive: true, force: true });
        fs.mkdirSync(path.join(repo, 'node_modules/.bin'), { recursive: true });
        fs.symlinkSync(path.join(repo, 'clock-generator'), path.join(repo, 'node_modules/clock-generator'));
        write('node_modules/vite/package.json', JSON.stringify({ name: 'vite', version: '8.4.4', main: 'index.js' }));
        write('node_modules/vite/index.js', 'module.exports = {};\n');
        write('node_modules/dep-a/package.json', JSON.stringify({ name: 'dep-a', version: '1.0.0', main: 'index.js' }));
        write('node_modules/dep-a/index.js', 'module.exports = {};\n');
        write('node_modules/dep-a/client.js', 'module.exports = {};\n');
        write('node_modules/.bin/tsc', '#!/bin/sh\necho "Version 7.1.2"\n', 0o755);
        write('node_modules/.bin/vite', '#!/bin/sh\nif [ "$1" = "--version" ]; then echo "vite/8.4.4"; exit 0; fi\nif [ -n "$FAIL_VITE_ALWAYS" ]; then echo "forced vite error" >&2; exit 1; fi\nroot=$(git rev-parse --show-toplevel)\nif [ ! -f "$root/node_modules/dep-a/client.js" ]; then echo "missing dep-a/client.js" >&2; exit 1; fi\necho "vite $* PREVIEW_COMMIT=$PREVIEW_COMMIT" >> "$STUB/calls.log"\nmkdir -p dist\necho "$PREVIEW_COMMIT" > dist/index.html\n', 0o755);
        write('node_modules/.package-lock.json', JSON.stringify({
            name: 'test-workspace',
            lockfileVersion: 3,
            requires: true,
            packages: Object.fromEntries(Object.entries(lock_packages).filter(([k]) => k !== '')),
        }, null, 2));
    };

    const defaultLockPackages = () => ({
        '': { name: 'test-workspace', workspaces: ['clock-generator', 'clock-generator-ui'] },
        'clock-generator': { version: '0.35.0' },
        'clock-generator-ui': { version: '0.35.0' },
        'node_modules/vite': { version: '8.4.4', integrity: 'sha512-vite' },
        'node_modules/dep-a': { version: '1.0.0', integrity: 'sha512-depa' },
    });

    const run = (args: string[], env: Record<string, string | undefined> = {}) =>
        spawnSync('bash', [path.join(repo, '.github/scripts/preview-build.sh'), ...args], {
            cwd: repo,
            encoding: 'utf8',
            env: {
                PATH: `${dir}/bin:${process.env.PATH}`,
                HOME: dir,
                STUB: dir,
                GITHUB_OUTPUT: output,
                GITHUB_STEP_SUMMARY: summary,
                ...runner,
                ...env,
            },
        });

    beforeEach(() => {
        valid_wasm = makeWasmModule(required_fn_exports);
        dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'preview-build-')));
        repo = path.join(dir, 'repo');
        output = path.join(dir, 'output');
        summary = path.join(dir, 'summary');
        writeRoot('output', '');
        writeRoot('summary', '');
        writeRoot('valid.wasm', valid_wasm);

        // Copy real scripts into the temporary repository.
        write('.github/scripts/core-cache-key.sh', fs.readFileSync(path.join(scripts_dir, 'core-cache-key.sh'), 'utf8'), 0o755);
        write('.github/scripts/preview-build.sh', fs.readFileSync(path.join(scripts_dir, 'preview-build.sh'), 'utf8'), 0o755);

        write('.gitignore', 'node_modules/\nclock-generator-ui/dist/\nclock-generator-ui/src/worker/core/engine_wasm_session.wasm\n');
        write('package.json', JSON.stringify({ name: 'test-workspace', private: true, workspaces: ['clock-generator', 'clock-generator-ui'] }));
        write('package-lock.json', JSON.stringify({
            name: 'test-workspace',
            lockfileVersion: 3,
            requires: true,
            packages: defaultLockPackages(),
        }, null, 2));
        write('clock-generator/package.json', JSON.stringify({ name: 'clock-generator', version: '0.35.0', dependencies: { 'dep-a': '1.0.0' }, scripts: { build: 'echo engine' } }));
        write('clock-generator-ui/package.json', JSON.stringify({
            name: 'clock-generator-ui',
            version: '0.35.0',
            dependencies: { 'clock-generator': '*', 'dep-a': '1.0.0' },
            scripts: { 'build:core': 'node ../clock-generator-core/scripts/build.mjs wasm', typecheck: 'echo typecheck' },
        }));
        write('clock-generator-core/Cargo.toml', '[workspace]\n');
        write('clock-generator-core/Cargo.lock', '# lock\n');
        write('clock-generator-core/rust-toolchain.toml', '[toolchain]\nchannel = "1.101.0"\ntargets = ["wasm32-unknown-unknown"]\nprofile = "minimal"\n');
        write('clock-generator-core/scripts/build.mjs', '// build\n');
        write('clock-generator-core/crates/core/src/lib.rs', 'pub fn x() {}\n');
        write('clock-generator-core/crates/wasm-session/src/lib.rs', 'pub fn y() {}\n');

        // Stub rustup, npm and npx so build runs exercise the real script without compiling Rust.
        writeRoot('bin/rustup', '#!/bin/sh\necho "rustup $*" >> "$STUB/calls.log"\n', 0o755);
        writeRoot('bin/npm', `#!/bin/sh
echo "npm $*" >> "$STUB/calls.log"
if [ "$1" = "ci" ]; then
  if [ -f "package-lock.json" ] && [ -d "clock-generator" ] && [ -d "clock-generator-ui" ]; then
    node -e '
const fs = require("node:fs");
const path = require("node:path");
const root = process.cwd();
const lock = JSON.parse(fs.readFileSync(path.join(root, "package-lock.json"), "utf8"));
fs.mkdirSync(path.join(root, "node_modules/.bin"), { recursive: true });
fs.symlinkSync(path.join(root, "clock-generator"), path.join(root, "node_modules/clock-generator"));
fs.mkdirSync(path.join(root, "node_modules/vite"), { recursive: true });
fs.writeFileSync(path.join(root, "node_modules/vite/package.json"), JSON.stringify({ name: "vite", version: "8.4.4", main: "index.js" }));
fs.writeFileSync(path.join(root, "node_modules/vite/index.js"), "module.exports = {};\\n");
fs.mkdirSync(path.join(root, "node_modules/dep-a"), { recursive: true });
fs.writeFileSync(path.join(root, "node_modules/dep-a/package.json"), JSON.stringify({ name: "dep-a", version: "1.0.0", main: "index.js" }));
fs.writeFileSync(path.join(root, "node_modules/dep-a/index.js"), "module.exports = {};\\n");
fs.writeFileSync(path.join(root, "node_modules/dep-a/client.js"), "module.exports = {};\\n");
fs.writeFileSync(path.join(root, "node_modules/.bin/tsc"), "#!/bin/sh\\necho \\"Version 7.1.2\\"\\n", { mode: 0o755 });
fs.writeFileSync(path.join(root, "node_modules/.bin/vite"), "#!/bin/sh\\nif [ \\"$1\\" = \\"--version\\" ]; then echo \\"vite/8.4.4\\"; exit 0; fi\\nif [ -n \\"$FAIL_VITE_ALWAYS\\" ]; then echo \\"forced vite error\\" >&2; exit 1; fi\\nroot=\\$(git rev-parse --show-toplevel)\\nif [ ! -f \\"\\$root/node_modules/dep-a/client.js\\" ]; then echo \\"missing dep-a/client.js\\" >&2; exit 1; fi\\necho \\"vite $* PREVIEW_COMMIT=$PREVIEW_COMMIT\\" >> \\"$STUB/calls.log\\"\\nmkdir -p dist\\necho \\"$PREVIEW_COMMIT\\" > dist/index.html\\n", { mode: 0o755 });
fs.writeFileSync(path.join(root, "node_modules/.package-lock.json"), JSON.stringify({
  name: lock.name,
  lockfileVersion: lock.lockfileVersion,
  requires: true,
  packages: Object.fromEntries(Object.entries(lock.packages).filter(([k]) => k !== "")),
}));
'
  fi
  exit 0
fi
if [ "$1" = "run" ] && [ "$2" = "build:core" ]; then
  mkdir -p src/worker/core
  cp "$STUB/valid.wasm" src/worker/core/engine_wasm_session.wasm
  exit 0
fi
if [ "$1" = "run" ] && [ "$2" = "build" ] && [ $# -eq 2 ]; then
  mkdir -p dist
  echo "$PREVIEW_COMMIT" > dist/index.html
  exit 0
fi
exit 0
`, 0o755);
        writeRoot('bin/npx', `#!/bin/sh
echo "npx $*" >> "$STUB/calls.log"
shift # --no-install
cmd=$1
shift
exec "$(git rev-parse --show-toplevel)/node_modules/.bin/$cmd" "$@"
`, 0o755);

        git('init', '-q', '-b', 'master');
        commit();
    });

    afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

    it('produces the exact shipping WASM key of core-cache-key.sh on both the real repo and temp repo', () => {
        const from_preview = run(['key']);
        expect(from_preview.status).toBe(0);
        const direct = spawnSync('bash', [path.join(repo, '.github/scripts/core-cache-key.sh'), 'key', 'wasm', 'shipping'], {
            cwd: repo, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: dir, ...runner, RUST_VERSION: '1.101.0' },
        });
        expect(direct.status).toBe(0);
        expect(from_preview.stdout.trim()).toBe(direct.stdout.trim());
        expect(from_preview.stdout.trim()).toMatch(/^rust-core-wasm-shipping-v2-Linux-X64-ubuntu26-20261220\.41\.1-rust1\.101\.0-wasm32-release-[0-9a-f]{64}$/);
        expect(readRoot('output')).toContain(`key=${direct.stdout.trim()}\n`);
        expect(readRoot('output')).toContain('rust-version=1.101.0\n');

        // Also verify exact key equality on the real repository itself.
        const real_preview = spawnSync('bash', [path.join(scripts_dir, 'preview-build.sh'), 'key'], {
            cwd: repo_root, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: dir, ...runner },
        });
        const real_core = spawnSync('bash', [path.join(scripts_dir, 'core-cache-key.sh'), 'key', 'wasm', 'shipping'], {
            cwd: repo_root, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: dir, ...runner, RUST_VERSION: '1.101.0' },
        });
        expect(real_preview.status).toBe(0);
        expect(real_core.status).toBe(0);
        expect(real_preview.stdout.trim()).toBe(real_core.stdout.trim());
    });

    it('changes the shipping WASM key when core source, toolchain, build script, platform or Cargo env changes', () => {
        const base = run(['key']).stdout.trim();
        expect(run(['key'], { ImageVersion: '20261214.36.1' }).stdout.trim()).not.toBe(base);
        expect(run(['key'], { RUSTFLAGS: '-C opt-level=2' }).stdout.trim()).not.toBe(base);
        expect(run(['key'], { RUST_VERSION: '1.99.0' }).status).toBe(1);

        write('clock-generator-core/crates/core/src/lib.rs', 'pub fn x() { let _ = 1; }\n');
        commit();
        const after_core = run(['key']).stdout.trim();
        expect(after_core).not.toBe(base);

        write('clock-generator-core/rust-toolchain.toml', '[toolchain]\nchannel = "1.102.0"\ntargets = ["wasm32-unknown-unknown"]\nprofile = "minimal"\n');
        commit();
        const after_toolchain = run(['key']).stdout.trim();
        expect(after_toolchain).not.toBe(after_core);
        expect(after_toolchain).toContain('-rust1.102.0-');
    });

    it('reuses valid cached shipping WASM and node_modules on hit without running npm ci, rustup or build:core', () => {
        installValidModules(defaultLockPackages());
        write(wasm_rel, valid_wasm);
        const done = run(['build'], { WASM_CACHE_HIT: 'true', MODULES_CACHE_HIT: 'true', PREVIEW_COMMIT: 'abcdef1' });
        expect(done.status).toBe(0);
        expect(readRoot('output')).toContain('wasm-source=cache\n');
        expect(readRoot('output')).toContain('modules-source=cache\n');
        const calls = readRoot('calls.log');
        expect(calls).not.toContain('npm ci');
        expect(calls).not.toContain('rustup');
        expect(calls).not.toContain('build:core');
        expect(calls).toContain('npm run build -w clock-generator');
        expect(calls).toContain('npm run typecheck');
        expect(calls).toContain('vite build PREVIEW_COMMIT=abcdef1');
        expect(fs.readFileSync(path.join(repo, 'clock-generator-ui/dist/index.html'), 'utf8').trim()).toBe('abcdef1');
    });

    it('rebuilds cleanly on cache miss without trusting any pre-existing files on disk', () => {
        installValidModules(defaultLockPackages());
        write(wasm_rel, valid_wasm);
        const done = run(['build'], { WASM_CACHE_HIT: '', MODULES_CACHE_HIT: 'false', PREVIEW_COMMIT: '1234567' });
        expect(done.status).toBe(0);
        expect(readRoot('output')).toContain('wasm-source=rebuilt\n');
        expect(readRoot('output')).toContain('modules-source=rebuilt\n');
        const calls = readRoot('calls.log');
        expect(calls).toContain('npm ci');
        expect(calls).toContain('rustup toolchain install 1.101.0 --profile minimal --target wasm32-unknown-unknown --no-self-update');
        expect(calls).toContain('npm run build:core');
        expect(calls).toContain('vite build PREVIEW_COMMIT=1234567');
    });

    it.each([
        ['missing', () => {}],
        ['empty', () => write(wasm_rel, '')],
        ['corrupted bytes', () => write(wasm_rel, Buffer.from('not-wasm-at-all'))],
        ['truncated wasm', () => write(wasm_rel, valid_wasm.subarray(0, 20))],
        ['valid wasm missing required exports', () => write(wasm_rel, makeWasmModule([]))],
        ['valid wasm with unexpected imports', () => write(wasm_rel, makeWasmModule(required_fn_exports, true, true))],
        ['symlink', () => {
            fs.mkdirSync(path.dirname(path.join(repo, wasm_rel)), { recursive: true });
            fs.symlinkSync(path.join(dir, 'valid.wasm'), path.join(repo, wasm_rel));
        }],
    ])('rejects damaged cached WASM (%s) and rebuilds cleanly', (_, damage) => {
        installValidModules(defaultLockPackages());
        damage();
        expect(run(['check-wasm']).status).toBe(1);
        const done = run(['build'], { WASM_CACHE_HIT: 'true', MODULES_CACHE_HIT: 'true', PREVIEW_COMMIT: 'deadbee' });
        expect(done.status).toBe(0);
        expect(done.stdout).toContain('Cached shipping WASM failed validation; rebuilding cleanly from source.');
        expect(readRoot('output')).toContain('wasm-source=rebuilt\n');
        expect(readRoot('output')).toContain('modules-source=cache\n');
        const calls = readRoot('calls.log');
        expect(calls).not.toContain('npm ci');
        expect(calls).toContain('rustup toolchain install 1.101.0');
        expect(calls).toContain('npm run build:core');
        expect(run(['check-wasm']).status).toBe(0);
    });

    it.each([
        ['corrupted hidden lockfile', () => write('node_modules/.package-lock.json', '{broken json')],
        ['integrity mismatch in hidden lockfile', () => {
            const pkgs = defaultLockPackages();
            pkgs['node_modules/dep-a'].integrity = 'sha512-tampered';
            write('node_modules/.package-lock.json', JSON.stringify({
                name: 'test-workspace', lockfileVersion: 3, requires: true,
                packages: Object.fromEntries(Object.entries(pkgs).filter(([k]) => k !== '')),
            }));
        }],
        ['missing package folder', () => fs.rmSync(path.join(repo, 'node_modules/dep-a'), { recursive: true })],
        ['broken tsc binary', () => write('node_modules/.bin/tsc', '#!/bin/sh\nexit 1\n', 0o755)],
        ['missing workspace link', () => fs.rmSync(path.join(repo, 'node_modules/clock-generator'))],
    ])('rejects damaged cached node_modules (%s) and reinstalls cleanly', (_, damage) => {
        installValidModules(defaultLockPackages());
        write(wasm_rel, valid_wasm);
        damage();
        expect(run(['check-modules']).status).toBe(1);
        const done = run(['build'], { WASM_CACHE_HIT: 'true', MODULES_CACHE_HIT: 'true', PREVIEW_COMMIT: 'cafe123' });
        expect(done.status).toBe(0);
        expect(done.stdout).toContain('Cached node_modules failed validation; reinstalling cleanly with npm ci.');
        expect(readRoot('output')).toContain('modules-source=rebuilt\n');
        expect(readRoot('output')).toContain('wasm-source=cache\n');
        const calls = readRoot('calls.log');
        expect(calls).toContain('npm ci');
        expect(calls).not.toContain('rustup');
        expect(calls).not.toContain('build:core');
    });

    it('recovers once with clean npm ci when an internal dependency file is missing after metadata validation passes', () => {
        installValidModules(defaultLockPackages());
        write(wasm_rel, valid_wasm);
        fs.rmSync(path.join(repo, 'node_modules/dep-a/client.js'));
        // Metadata and manifests are intact so upfront check-modules passes; vite fails on the missing file.
        expect(run(['check-modules']).status).toBe(0);
        const done = run(['build'], { WASM_CACHE_HIT: 'true', MODULES_CACHE_HIT: 'true', PREVIEW_COMMIT: 'bead123' });
        expect(done.status).toBe(0);
        expect(done.stdout).toContain('Build failed while using cached node_modules; reinstalling cleanly with npm ci and retrying once.');
        expect(readRoot('output')).toContain('modules-source=rebuilt\n');
        expect(readRoot('output')).toContain('wasm-source=cache\n');
        const calls = readRoot('calls.log');
        expect(calls.match(/^npm ci$/gm)).toHaveLength(1);
        expect(calls).not.toContain('rustup');
        expect(calls).not.toContain('build:core');
        expect(fs.readFileSync(path.join(repo, 'clock-generator-ui/dist/index.html'), 'utf8').trim()).toBe('bead123');
    });

    it('propagates genuine build failures after retrying once on cached node_modules and without retrying on fresh installs', () => {
        installValidModules(defaultLockPackages());
        write(wasm_rel, valid_wasm);
        const from_cache = run(['build'], { WASM_CACHE_HIT: 'true', MODULES_CACHE_HIT: 'true', FAIL_VITE_ALWAYS: '1', PREVIEW_COMMIT: 'fail123' });
        expect(from_cache.status).not.toBe(0);
        expect(readRoot('calls.log').match(/^npm ci$/gm)).toHaveLength(1);

        writeRoot('calls.log', '');
        const from_miss = run(['build'], { WASM_CACHE_HIT: 'true', MODULES_CACHE_HIT: 'false', FAIL_VITE_ALWAYS: '1', PREVIEW_COMMIT: 'fail456' });
        expect(from_miss.status).not.toBe(0);
        expect(readRoot('calls.log').match(/^npm ci$/gm)).toHaveLength(1);
    });

    it('works when invoked from a staged helper directory against a branch checkout that lacks preview-build.sh', () => {
        const staged = path.join(dir, 'staged-scripts');
        fs.mkdirSync(staged, { recursive: true });
        fs.copyFileSync(path.join(scripts_dir, 'core-cache-key.sh'), path.join(staged, 'core-cache-key.sh'));
        fs.copyFileSync(path.join(scripts_dir, 'preview-build.sh'), path.join(staged, 'preview-build.sh'));
        fs.chmodSync(path.join(staged, 'core-cache-key.sh'), 0o755);
        fs.chmodSync(path.join(staged, 'preview-build.sh'), 0o755);

        const expected_key = run(['key']).stdout.trim();
        // Remove helper scripts from the target branch checkout, as on branches cut before this helper existed.
        fs.rmSync(path.join(repo, '.github/scripts'), { recursive: true });
        commit();

        const runStaged = (args: string[], env: Record<string, string | undefined> = {}) =>
            spawnSync('bash', [path.join(staged, 'preview-build.sh'), ...args], {
                cwd: repo,
                encoding: 'utf8',
                env: { PATH: `${dir}/bin:${process.env.PATH}`, HOME: dir, STUB: dir, GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: summary, ...runner, ...env },
            });

        const key_run = runStaged(['key']);
        expect(key_run.status).toBe(0);
        expect(key_run.stdout.trim()).toBe(expected_key);

        installValidModules(defaultLockPackages());
        write(wasm_rel, valid_wasm);
        writeRoot('output', '');
        const build_run = runStaged(['build'], { WASM_CACHE_HIT: 'true', MODULES_CACHE_HIT: 'true', PREVIEW_COMMIT: 'oldb123' });
        expect(build_run.status).toBe(0);
        expect(readRoot('output')).toContain('wasm-source=cache\n');
        expect(readRoot('output')).toContain('modules-source=cache\n');
        const calls = readRoot('calls.log');
        expect(calls).not.toContain('npm ci');
        expect(calls).not.toContain('rustup');
        expect(calls).not.toContain('build:core');
    });

    it('skips Rust and WASM lookup cleanly on pre-Rust branches with two workspace lockfiles', () => {
        const staged = path.join(dir, 'staged-scripts');
        fs.mkdirSync(staged, { recursive: true });
        fs.copyFileSync(path.join(scripts_dir, 'core-cache-key.sh'), path.join(staged, 'core-cache-key.sh'));
        fs.copyFileSync(path.join(scripts_dir, 'preview-build.sh'), path.join(staged, 'preview-build.sh'));
        fs.chmodSync(path.join(staged, 'core-cache-key.sh'), 0o755);
        fs.chmodSync(path.join(staged, 'preview-build.sh'), 0o755);

        // Pre-Rust branch layout: no root lockfile, no clock-generator-core, two workspace lockfiles.
        fs.rmSync(path.join(repo, 'package.json'));
        fs.rmSync(path.join(repo, 'package-lock.json'));
        fs.rmSync(path.join(repo, 'clock-generator-core'), { recursive: true });
        fs.rmSync(path.join(repo, '.github/scripts'), { recursive: true });
        write('clock-generator/package-lock.json', '{"name":"clock-generator","lockfileVersion":3}\n');
        write('clock-generator-ui/package-lock.json', '{"name":"clock-generator-ui","lockfileVersion":3}\n');
        commit();

        const runStaged = (args: string[], env: Record<string, string | undefined> = {}) =>
            spawnSync('bash', [path.join(staged, 'preview-build.sh'), ...args], {
                cwd: repo,
                encoding: 'utf8',
                env: { PATH: `${dir}/bin:${process.env.PATH}`, HOME: dir, STUB: dir, GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: summary, ...runner, ...env },
            });

        const key_run = runStaged(['key']);
        expect(key_run.status).toBe(0);
        expect(key_run.stdout.trim()).toBe('');
        expect(readRoot('output')).toBe('');

        const build_run = runStaged(['build'], { PREVIEW_COMMIT: '706208f' });
        expect(build_run.status).toBe(0);
        expect(readRoot('output')).toContain('wasm-source=none\n');
        expect(readRoot('output')).toContain('modules-source=rebuilt\n');
        expect(build_run.stdout).not.toContain('wasm=rebuilt');
        expect(readRoot('summary')).not.toContain('shipping WASM from `rebuilt`');
        const calls = readRoot('calls.log');
        expect(calls).not.toContain('rustup');
        expect(calls).toContain('npm ci');
        expect(calls).toContain('npm run build');
        expect(fs.readFileSync(path.join(repo, 'clock-generator-ui/dist/index.html'), 'utf8').trim()).toBe('706208f');
    });

    it('preserves strict toolchain validation on legacy branches that include clock-generator-core', () => {
        fs.rmSync(path.join(repo, 'package-lock.json'));
        write('clock-generator-ui/package-lock.json', '{"name":"clock-generator-ui","lockfileVersion":3}\n');
        fs.rmSync(path.join(repo, 'clock-generator-core/rust-toolchain.toml'));
        commit();

        const missing_toml = run(['build'], { PREVIEW_COMMIT: 'abc1234' });
        expect(missing_toml.status).not.toBe(0);
        expect(fs.existsSync(path.join(dir, 'calls.log')) ? readRoot('calls.log') : '').not.toContain('rustup');

        write('clock-generator-core/rust-toolchain.toml', '[toolchain]\nchannel = "1.101.0"\ntargets = ["wasm32-unknown-unknown"]\n');
        commit();
        const with_toml = run(['build'], { PREVIEW_COMMIT: 'abc1234' });
        expect(with_toml.status).toBe(0);
        expect(readRoot('calls.log')).toContain('rustup toolchain install 1.101.0');
        expect(readRoot('output')).toContain('wasm-source=rebuilt\n');
    });

    it('refuses quick mode or CLOCK_CORE_WASM override', () => {
        expect(run(['build'], { SIMULATOR_BUILD: 'quick' }).status).toBe(1);
        expect(run(['build'], { CLOCK_CORE_WASM: '/some/local.wasm' }).status).toBe(1);
    });
});
