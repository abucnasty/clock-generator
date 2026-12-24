// .github/scripts/core-cache-key.sh: the cache key of the compiled Rust core holds everything that goes into the build. A
// missing input would let CI test an old build without a word.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const script = path.resolve(__dirname, '../../../.github/scripts/core-cache-key.sh');
const runner = { RUNNER_OS: 'Linux', RUNNER_ARCH: 'X64', ImageOS: 'ubuntu24', ImageVersion: '20261201.1.0', RUST_VERSION: '1.2.3' };
const git_user = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
const addon_deps = 'clock-generator-core/target/addon/libengine_node.d';
type Kind = 'addon' | 'wasm';
type Build = 'shipping' | 'quick';

describe('core-cache-key.sh', () => {
    let dir: string, repo: string;

    const run = (args: string[], env: Record<string, string | undefined> = {}) =>
        spawnSync('bash', [script, ...args], { cwd: repo, encoding: 'utf8', env: { PATH: `${dir}/bin:${process.env.PATH}`, HOME: dir, ...runner, ...env } });
    const key = (kind: Kind, env?: Record<string, string>, build: Build = 'shipping') => {
        const done = run(['key', kind, build], env);
        if (done.status !== 0) throw new Error(done.stderr);
        return done.stdout.trim();
    };
    const write = (name: string, text: string) => {
        fs.mkdirSync(path.dirname(path.join(repo, name)), { recursive: true });
        fs.writeFileSync(path.join(repo, name), text);
    };
    const git = (...args: string[]) => {
        const done = spawnSync('git', args, { cwd: repo, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: dir, ...git_user } });
        if (done.status !== 0) throw new Error(done.stderr);
    };
    const commit = () => { git('add', '-A'); git('commit', '-q', '-m', 'change'); };

    beforeEach(() => {
        dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'core-cache-key-')));
        repo = path.join(dir, 'repo');
        for (const name of ['Cargo.toml', 'Cargo.lock', 'rust-toolchain.toml', 'scripts/build.mjs', 'README.md', ...['core', 'job', 'node', 'wasm-session'].map(crate => `crates/${crate}/src/lib.rs`)]) {
            write(`clock-generator-core/${name}`, `first ${name}`);
        }
        write('.gitignore', 'target/\n');
        write('clock-generator/package.json', JSON.stringify({ version: '1', scripts: { 'build:core-addon': 'build addon' } }));
        write('clock-generator-ui/package.json', JSON.stringify({ version: '1', scripts: { 'build:core': 'build wasm' } }));
        fs.mkdirSync(path.join(dir, 'bin'));
        fs.writeFileSync(path.join(dir, 'bin/rustc'), '#!/bin/sh\necho "rustc 1.2.3 (abc 2026-01-01)"\n', { mode: 0o755 });
        git('init', '-q', '-b', 'main');
        commit();
    });
    afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

    /** Which of the two keys a committed change of one file moves */
    const moved = (name: string, text = 'second') => {
        const before = { addon: key('addon'), wasm: key('wasm') };
        write(name, text);
        commit();
        return (['addon', 'wasm'] as const).filter(kind => key(kind) !== before[kind]);
    };

    it('stays the same for the same commit and names the runner, the Rust and the profile', () => {
        expect(key('addon')).toBe(key('addon'));
        expect(key('addon')).toMatch(/^rust-core-addon-shipping-v\d+-Linux-X64-ubuntu24-20261201\.1\.0-rust1\.2\.3-addon-[0-9a-f]{64}$/);
        expect(key('wasm')).toMatch(/-rust1\.2\.3-wasm32-release-[0-9a-f]{64}$/);
    });

    it('names the way of compiling, so that no lookup for one can find a build of the other', () => {
        for (const kind of ['addon', 'wasm'] as const) {
            const [shipping, quick] = (['shipping', 'quick'] as const).map(build => key(kind, {}, build));
            expect.soft(shipping.startsWith(`rust-core-${kind}-shipping-`), kind).toBe(true);
            expect.soft(quick.startsWith(`rust-core-${kind}-quick-`), kind).toBe(true);
            // the settings are part of the hash too, so a change of them moves the key
            expect.soft(quick.slice(-64), kind).not.toBe(shipping.slice(-64));
        }
        for (const args of [['key', 'addon'], ['key', 'addon', 'other'], ['check', 'addon', 'some-key']]) {
            const done = run(args);
            expect.soft(done.status, args.join(' ')).toBe(2);
            expect.soft(done.stdout, args.join(' ')).toBe('');
        }
    });

    it('changes nothing of the profiles for what ships, and only the profile of the build for the quick way', () => {
        const settings = (kind: Kind, build: Build) => run(['settings', kind, build]).stdout;
        expect(settings('addon', 'shipping')).toBe('');
        expect(settings('wasm', 'shipping')).toBe('');
        expect(settings('addon', 'quick')).toBe('CARGO_PROFILE_ADDON_LTO=thin\nCARGO_PROFILE_ADDON_CODEGEN_UNITS=4\n');
        expect(settings('wasm', 'quick')).toBe('CARGO_PROFILE_RELEASE_LTO=thin\nCARGO_PROFILE_RELEASE_CODEGEN_UNITS=4\n');
    });

    it.each([
        ['clock-generator-core/Cargo.toml', ['addon', 'wasm']],
        ['clock-generator-core/Cargo.lock', ['addon', 'wasm']],
        ['clock-generator-core/rust-toolchain.toml', ['addon', 'wasm']],
        ['clock-generator-core/scripts/build.mjs', ['addon', 'wasm']],
        ['clock-generator-core/.cargo/config.toml', ['addon', 'wasm']],
        ['.cargo/config.toml', ['addon', 'wasm']],
        ['clock-generator-core/crates/core/src/lib.rs', ['addon', 'wasm']],
        ['clock-generator-core/crates/core/src/new.rs', ['addon', 'wasm']],
        ['clock-generator-core/crates/job/src/lib.rs', ['addon']],
        ['clock-generator-core/crates/node/src/lib.rs', ['addon']],
        ['clock-generator-core/crates/wasm-session/src/lib.rs', ['wasm']],
        ['clock-generator-core/crates/wasm-session/build.rs', ['wasm']],
        ['clock-generator-core/README.md', []],
        ['clock-generator/src/index.ts', []],
    ])('a change of %s moves the keys of %j', (name, kinds) => {
        expect(moved(name)).toEqual(kinds);
    });

    it('holds the npm script that builds, and no other line of package.json', () => {
        const scripts = { 'build:core-addon': 'build addon' };
        expect(moved('clock-generator/package.json', JSON.stringify({ version: '2', scripts }))).toEqual([]);
        expect(moved('clock-generator/package.json', JSON.stringify({ version: '2', scripts: { 'build:core-addon': 'build addon --fast' } }))).toEqual(['addon']);
    });

    it('moves with a file that is renamed only', () => {
        const before = key('addon');
        git('mv', 'clock-generator-core/crates/core/src/lib.rs', 'clock-generator-core/crates/core/src/main.rs');
        commit();
        expect(key('addon')).not.toBe(before);
    });

    it('moves with the runner, the Rust and the settings of cargo, and with no other variable', () => {
        const before = key('addon');
        for (const name of [...Object.keys(runner), 'RUSTFLAGS', 'CARGO_BUILD_RUSTFLAGS', 'CARGO_PROFILE_ADDON_LTO']) {
            expect.soft(key('addon', { [name]: 'other' }), name).not.toBe(before);
        }
        expect(key('addon', { SOMETHING_ELSE: 'other' })).toBe(before);
    });

    it('gives no key when the runner does not say what it is', () => {
        const done = run(['key', 'addon', 'shipping'], { ImageVersion: undefined });
        expect(done.status).not.toBe(0);
        expect(done.stdout).toBe('');
    });

    describe('check', () => {
        const check = (expected: string, env: Record<string, string> = {}) => {
            const output = path.join(dir, 'output');
            fs.writeFileSync(output, '');
            const done = run(['check', 'addon', 'shipping', expected], { ...env, GITHUB_OUTPUT: output });
            return { status: done.status, stdout: done.stdout, output: fs.readFileSync(output, 'utf8') };
        };
        const deps = (...files: string[]) => write(addon_deps, `${repo}/clock-generator-core/target/addon/libengine_node.so: ${files.map(file => `${repo}/${file}`).join(' ')}\n`);

        it('tells whether the job that built has the key of the run', () => {
            deps('clock-generator-core/crates/core/src/lib.rs', 'clock-generator-core/crates/node/src/lib.rs');
            expect(check(key('addon'))).toMatchObject({ status: 0, output: 'same=true\n' });
            expect(check(key('addon'), { ImageVersion: '20261208.1.0' })).toMatchObject({ status: 0, output: 'same=false\n' });
            // a build is never saved under the key of the other way
            expect(check(key('addon', {}, 'quick'))).toMatchObject({ status: 0, output: 'same=false\n' });
            // no key was worked out for the run
            expect(check('')).toMatchObject({ status: 0, output: 'same=false\n' });
        });

        it('fails when the build read a file that the key does not hold', () => {
            deps('clock-generator-core/crates/core/src/lib.rs', 'clock-generator/resources/data.json');
            const done = check(key('addon'));
            expect(done.status).toBe(1);
            expect(done.output).toBe('');
            expect(done.stdout).toContain('::error::The Rust core is built from clock-generator/resources/data.json');
        });

        it('fails without the list of the files cargo read', () => {
            expect(check(key('addon')).status).toBe(1);
        });

        it('fails when another Rust is installed than the key says', () => {
            deps('clock-generator-core/crates/core/src/lib.rs');
            const env = { RUST_VERSION: '1.2.4' };
            const done = check(key('addon', env), env);
            expect(done.status).toBe(1);
            expect(done.stdout).toContain('::error::The Rust core was built with rustc 1.2.3');
        });
    });
});
