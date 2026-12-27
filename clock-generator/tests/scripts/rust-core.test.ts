// .github/scripts/rust-core.sh: a job of test.yml compiles the Rust core beside its other steps. A job must never go on
// without the build it asked for, and never wait for a compile that is gone.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const scripts = path.resolve(__dirname, '../../../.github/scripts');
const addon = 'clock-generator-core/target/engine-node.node';
const wasm = 'clock-generator-ui/src/worker/core/engine_wasm_session.wasm';

describe('rust-core.sh', () => {
    let dir: string, repo: string, output: string;

    const write = (name: string, text: string, mode?: number) => {
        fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
        fs.writeFileSync(path.join(dir, name), text, { mode });
    };
    const read = (name: string) => fs.readFileSync(path.join(dir, name), 'utf8');
    const run = (args: string[], env: Record<string, string> = {}) => {
        const done = spawnSync(path.join(repo, '.github/scripts/rust-core.sh'), args, {
            cwd: repo, encoding: 'utf8', timeout: 20_000,
            env: { PATH: `${dir}/bin:${process.env.PATH}`, HOME: dir, RUNNER_TEMP: `${dir}/temp`, RUST_VERSION: '1.2.3', GITHUB_OUTPUT: output, STUB: dir, ...env },
        });
        return { status: done.status, stdout: done.stdout, stderr: done.stderr };
    };

    beforeEach(() => {
        dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rust-core-')));
        repo = path.join(dir, 'repo');
        output = path.join(dir, 'output');
        write('output', '');
        write('temp/.keep', '');
        write('repo/clock-generator/package.json', '{}');
        write('repo/clock-generator-ui/package.json', '{}');
        write('repo/clock-generator-core/Cargo.toml', '');
        write('repo/.github/scripts/rust-core.sh', fs.readFileSync(path.join(scripts, 'rust-core.sh'), 'utf8'), 0o755);
        // the real check has its own tests; this one notes what it is asked, and fails for the key `bad`
        write('repo/.github/scripts/core-cache-key.sh', `#!/bin/sh
if [ "$1" = settings ]; then
  [ "$3" != unknown ] || exit 2
  [ "$3" != quick ] || printf 'CARGO_PROFILE_X_LTO=thin-%s\\nCARGO_PROFILE_X_CODEGEN_UNITS=4\\n' "$2"
  exit 0
fi
echo "$*" >> "$STUB/checks"
[ "$4" != bad ]
`, 0o755);
        write('bin/rustup', '#!/bin/sh\necho "$*" >> "$STUB/rustup.calls"\n[ -z "$RUSTUP_FAILS" ]\n', 0o755);
        // builds the file of its script, after the file `go` is there when HOLD is set
        // HOLD: wait for `go`, at most 300 polls of 0.05 s (15 s); no `timeout` here, macOS has none
        write('bin/npm', `#!/bin/sh
if [ -n "$HOLD" ]; then i=0; while [ ! -e "$STUB/go" ] && [ "$i" -lt 300 ]; do sleep 0.05; i=$((i + 1)); done; fi
[ "$NPM_FAILS" != "$2" ] || { echo "error[E0308]: mismatched types"; exit 1; }
[ "$NPM_DIES" != "$2" ] || kill -9 $PPID
echo "$CARGO_PROFILE_X_LTO $CARGO_PROFILE_X_CODEGEN_UNITS" > "$STUB/$2.settings"
case $2 in
  build:core-addon) mkdir -p ../clock-generator-core/target; echo new > ../${addon} ;;
  build:core) mkdir -p src/worker/core; echo new > src/worker/core/engine_wasm_session.wasm ;;
esac
`, 0o755);
    });
    afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

    it('compiles the add-on and the module and checks each against its own key', () => {
        expect(run(['start', 'addon', 'wasm'], { ADDON_KEY: 'a', WASM_KEY: 'w' }).status).toBe(0);
        expect(run(['ready', 'addon', 'wasm']).status).toBe(0);
        expect(read(`repo/${addon}`)).toBe('new\n');
        expect(read(`repo/${wasm}`)).toBe('new\n');
        expect(read('checks')).toBe('check addon shipping a\ncheck wasm shipping w\n');
        expect(read('rustup.calls')).toContain('--target wasm32-unknown-unknown');
    });

    it('compiles the shipping way without any setting, and the quick way with the settings of each build', () => {
        for (const env of [undefined, { SIMULATOR_BUILD: 'shipping' }]) {
            run(['start', 'addon', 'wasm'], env);
            expect(run(['ready', 'addon', 'wasm'], env).status).toBe(0);
            expect(read('build:core-addon.settings')).toBe(' \n');
            expect(read('build:core.settings')).toBe(' \n');
        }
        fs.rmSync(path.join(dir, 'checks'));
        const quick = { SIMULATOR_BUILD: 'quick', ADDON_KEY: 'a', WASM_KEY: 'w' };
        run(['start', 'addon', 'wasm'], quick);
        expect(run(['ready', 'addon', 'wasm'], quick).status).toBe(0);
        expect(read('build:core-addon.settings')).toBe('thin-addon 4\n');
        expect(read('build:core.settings')).toBe('thin-wasm 4\n');
        expect(read('checks')).toBe('check addon quick a\ncheck wasm quick w\n');
    });

    it('compiles nothing when it does not know the way', () => {
        run(['start', 'addon'], { SIMULATOR_BUILD: 'unknown' });
        expect(run(['ready', 'addon'], { SIMULATOR_BUILD: 'unknown' }).status).toBe(1);
        expect(fs.existsSync(path.join(repo, addon))).toBe(false);
    });

    it('returns before the compile ends, and waits for it in `ready`', () => {
        run(['start', 'addon'], { HOLD: '1' });
        expect(fs.existsSync(path.join(repo, addon))).toBe(false);
        write('go', '');
        expect(run(['ready', 'addon']).status).toBe(0);
        expect(read(`repo/${addon}`)).toBe('new\n');
        expect(read('rustup.calls')).not.toContain('wasm32');
    });

    it('fails when a compile failed, shows its log, and does not take the file of an older cache for it', () => {
        write(`repo/${addon}`, 'old');
        run(['start', 'addon', 'wasm'], { NPM_FAILS: 'build:core-addon' });
        const done = run(['ready', 'addon', 'wasm']);
        expect(done.status).toBe(1);
        expect(done.stdout).toContain('error[E0308]');
        expect(done.stdout).toContain('::error::The Rust core (addon) did not compile');
        expect(done.stdout).not.toContain('::error::The Rust core (wasm)');
        expect(fs.existsSync(path.join(repo, addon))).toBe(false);
    });

    it('fails and does not hang when the compile was killed', () => {
        run(['start', 'wasm'], { NPM_DIES: 'build:core' });
        const done = run(['ready', 'wasm']);
        expect(done.status).toBe(1);
        expect(done.stdout).toContain('::error::The Rust core (wasm) did not compile');
    });

    it('fails when Rust cannot be installed', () => {
        run(['start', 'addon'], { RUSTUP_FAILS: '1' });
        expect(run(['ready', 'addon']).status).toBe(1);
    });

    it('fails when the build does not fit its key', () => {
        run(['start', 'addon'], { ADDON_KEY: 'bad' });
        expect(run(['ready', 'addon']).status).toBe(1);
    });

    it('takes a build from the cache without a compile or a check, so that it is not saved again', () => {
        write(`repo/${addon}`, 'cached');
        expect(run(['start']).status).toBe(0);
        expect(run(['ready', 'addon']).status).toBe(0);
        expect(read(`repo/${addon}`)).toBe('cached');
        expect(fs.existsSync(path.join(dir, 'checks'))).toBe(false);
        expect(fs.existsSync(path.join(dir, 'rustup.calls'))).toBe(false);
    });

    it('fails when there is neither a build from the cache nor a compile', () => {
        const done = run(['ready', 'wasm']);
        expect(done.status).toBe(1);
        expect(done.stdout).toContain('::error::There is no Rust core (wasm) to test with');
    });

    it('installs Rust once for the compile and the tests of the core', () => {
        run(['start', 'addon']);
        expect(run(['rust']).status).toBe(0);
        expect(run(['ready', 'addon']).status).toBe(0);
        expect(read('rustup.calls').match(/^toolchain install 1\.2\.3 /gm)).toHaveLength(1);
        // a later call for more than is there installs it
        expect(run(['rust', 'wasm']).status).toBe(0);
        expect(read('rustup.calls').match(/^toolchain install 1\.2\.3 /gm)).toHaveLength(2);
    });
});
