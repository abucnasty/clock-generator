// The environment half of the blast cache key (scripts/blast/key.py): the variables that change what the engine generates are
// in the key by name and value (CLOCK_EXPLORE and CLOCK_SEARCH_FROM_EVERY_START), a key with none set is the one it always was, and a CLOCK_* variable no list knows
// stops the key: CLOCK_NEW_DISPATCH too, which the engine no longer reads. In core mode (CORE_ADAPTER set) the key also holds the
// CORE_* variables, the core's sources and its add-on file; without it, the key is the TypeScript one it always was.
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { spawnSync } from 'child_process';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const scriptsDir = path.resolve(__dirname, '../../scripts/blast');
const git = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };

/** The test's own environment without any CLOCK_* or CORE_* variable, so that a developer's setting never reaches key.py */
const clean = () => Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(CLOCK|CORE)_/.test(name))) as Record<string, string>;

describe('the environment in the blast cache key', () => {
    let dir: string, repo: string;
    const run = (command: string, args: string[], env: Record<string, string>, cwd?: string) =>
        spawnSync(command, args, { cwd, encoding: 'utf8', env });
    const key = (env: Record<string, string> = {}, ...args: string[]) =>
        run('python3', [path.join(scriptsDir, 'key.py'), repo, ...args], { ...clean(), ...env });
    const engineOf = (env: Record<string, string> = {}) => {
        const done = key(env);
        if (done.status !== 0) throw new Error(done.stderr);
        return JSON.parse(done.stdout);
    };

    beforeAll(() => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'blast-key-'));
        repo = path.join(dir, 'repo');
        for (const [name, text] of Object.entries({
            '.gitignore': 'clock-generator-core/target/\n',
            'clock-generator/resources/data.json': '{"a":1}', 'clock-generator/package-lock.json': '{}',
            'clock-generator/tsconfig.json': '{}', 'clock-generator/src/x.ts': 'export {}',
            'clock-generator/scripts/blast/blast.core.ts': 'export {}',
            'clock-generator-core/Cargo.toml': '[workspace]\n', 'clock-generator-core/crates/core/src/lib.rs': 'pub fn a() {}\n',
            'clock-generator-core/README.md': '# core\n',
        })) {
            fs.mkdirSync(path.dirname(path.join(repo, name)), { recursive: true });
            fs.writeFileSync(path.join(repo, name), text);
        }
        for (const args of [['init', '-q', '-b', 'main'], ['add', '-A'], ['commit', '-q', '-m', 'first']]) {
            const done = run('git', args, { ...clean(), ...git }, repo);
            if (done.status !== 0) throw new Error(done.stderr);
        }
    });
    afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

    it('keeps the key of an environment with none of them set what it was before the field', () => {
        const engine = engineOf();
        expect(engine.env).toEqual({});
        // the hash as it was computed before the environment was part of it (python's json.dumps spacing, sorted keys)
        const before = `{"format": "${engine.format}", "lock": "${engine.lock}", "resources": "${engine.resources}", "src": "${engine.src}", "tsconfig": "${engine.tsconfig}"}`;
        expect(engine.engine).toBe(crypto.createHash('sha256').update(before).digest('hex'));
        // the rest of the environment is not in it
        expect(engineOf({ PATH: `${process.env.PATH}:/nowhere`, HOME: '/nowhere', SOMETHING_ELSE: '1' }).engine).toBe(engine.engine);
    });

    it('does not count the variables the runner clears or the ones that do not reach generation', () => {
        const unset = engineOf().engine;
        for (const name of ['CLOCK_PROOF_PHASES', 'CLOCK_RECORDING_CACHE', 'CLOCK_RECORDING_CACHE_DIR', 'CLOCK_RECORDING_CACHE_LOG', 'CLOCK_GENERATOR_ROOT',
            'CLOCK_GAME_ON_CORE', 'CLOCK_CORE_ADDON', 'CLOCK_CORE_WATCH', 'CLOCK_CORE_TESTS_OUT', 'CLOCK_FROZEN_LINES']) {
            expect(engineOf({ [name]: 'x' }).engine, name).toBe(unset);
        }
        for (const value of ['0', '1']) {
            expect(engineOf({ CLOCK_CORE_REQUIRED: value }).engine, `CLOCK_CORE_REQUIRED=${value}`).toBe(unset);
        }
    });

    it('keys the search from every start by name and value, so a run with it on never shares an entry with one with it off', () => {
        const unset = engineOf();
        const on = engineOf({ CLOCK_SEARCH_FROM_EVERY_START: '1' });
        expect(on.env).toEqual({ CLOCK_SEARCH_FROM_EVERY_START: '1' });
        expect(on.engine).not.toBe(unset.engine);
    });

    it('fails closed on a CLOCK_* variable that is on no list, naming it', () => {
        for (const args of [[], ['--state']]) {
            const done = run('python3', [path.join(scriptsDir, 'key.py'), ...args, repo], { ...clean(), CLOCK_SOMETHING_NEW: '1' });
            expect(done.status).not.toBe(0);
            expect(done.stdout).toBe('');
            expect(done.stderr).toContain('CLOCK_SOMETHING_NEW');
        }
        // an empty value is still set
        expect(key({ CLOCK_SOMETHING_NEW: '' }).status).not.toBe(0);
        // every unknown one is named
        expect(key({ CLOCK_ONE: '1', CLOCK_TWO: '1' }).stderr).toMatch(/CLOCK_ONE, CLOCK_TWO/);
        // the dispatch setting is gone: a run under it stops
        for (const args of [[], ['--state']]) {
            const done = run('python3', [path.join(scriptsDir, 'key.py'), ...args, repo], { ...clean(), CLOCK_NEW_DISPATCH: '1' });
            expect(done.status).not.toBe(0);
            expect(done.stderr).toContain('CLOCK_NEW_DISPATCH');
        }
    });

    it('does not take a result made under a keyed setting as a base for a run with none set', () => {
        const cache = path.join(dir, 'cache');
        const entry = (name: string, engine: any, drop = false) => {
            const copy = { ...engine }; delete copy.dirty; if (drop) delete copy.env;
            fs.mkdirSync(path.join(cache, name), { recursive: true });
            fs.writeFileSync(path.join(cache, name, 'MANIFEST.json'), JSON.stringify({ key: name, engine: copy, jobs: { format: 'f' }, functions: { tool: 'tool' } }));
        };
        // 'on': an entry made under CLOCK_NEW_DISPATCH=1 while it was keyed
        entry('off', engineOf()); entry('off-old', engineOf(), true); entry('on', { ...engineOf(), env: { CLOCK_NEW_DISPATCH: '1' } });
        fs.writeFileSync(path.join(dir, 'jobs.json'), JSON.stringify({ format: 'f' }));
        const basesFor = (env: Record<string, string>) => {
            fs.writeFileSync(path.join(dir, 'engine.json'), JSON.stringify(engineOf(env)));
            return run('python3', [path.join(scriptsDir, 'cache.py'), 'bases', cache, path.join(dir, 'engine.json'), path.join(dir, 'jobs.json'), 'tool', repo], clean())
                .stdout.split('\n').filter(Boolean).map(line => JSON.parse(line).key).sort();
        };
        // an entry from before the field was made with none of them set
        expect(basesFor({})).toEqual(['off', 'off-old']);
    });

    describe('storing a run folder', () => {
        const check = (folder: string, current: Record<string, string>, ...claimed: string[]) => {
            fs.writeFileSync(path.join(dir, 'current.json'), JSON.stringify(engineOf(current)));
            return run('python3', [path.join(scriptsDir, 'key.py'), '--check-store', folder, path.join(dir, 'current.json'), ...claimed], clean());
        };
        const folder = (name: string, record?: object) => {
            const made = path.join(dir, name);
            fs.mkdirSync(made, { recursive: true });
            if (record) fs.writeFileSync(path.join(made, '.env.json'), JSON.stringify(record));
            return made;
        };

        it('accepts a folder made under the current environment', () => {
            expect(check(folder('off', {}), {}).status).toBe(0);
        });

        it('refuses a folder made under another environment, naming both', () => {
            const flagOn = check(folder('on-2', { CLOCK_NEW_DISPATCH: '1' }), {});
            expect(flagOn.status).not.toBe(0);
            expect(flagOn.stderr).toContain("CLOCK_NEW_DISPATCH='1'");
            expect(flagOn.stderr).toContain('none set');
            // the empty string is a value of its own
            expect(check(folder('on-3', { CLOCK_NEW_DISPATCH: '' }), {}).status).not.toBe(0);
        });

        it('refuses a folder with no record unless the environment it was made under is given, and then it must be the current one', () => {
            const old = folder('old');
            const missing = check(old, {});
            expect(missing.status).not.toBe(0);
            expect(missing.stderr).toContain('no record');
            expect(missing.stderr).toContain('--made-under');
            expect(check(old, {}, 'none').status).toBe(0);
            expect(check(old, {}, 'CLOCK_NEW_DISPATCH=1').status).not.toBe(0);
        });
    });

    describe('the core mode', () => {
        const CORE = { CORE_ADAPTER: 'core', CORE_ADAPTER_LOG: 'log' };
        const sha256 = (text: string) => crypto.createHash('sha256').update(text).digest('hex');
        const at = (rev: string, env: Record<string, string> = {}) => {
            const done = key(env, rev);
            if (done.status !== 0) throw new Error(done.stderr);
            return JSON.parse(done.stdout);
        };
        const commit = (file: string, text: string) => {
            fs.writeFileSync(path.join(repo, file), text);
            for (const args of [['add', '-A'], ['commit', '-q', '-m', file]]) {
                const done = run('git', args, { ...clean(), ...git }, repo);
                if (done.status !== 0) throw new Error(done.stderr);
            }
        };
        const state = (env: Record<string, string>) => {
            const done = run('python3', [path.join(scriptsDir, 'key.py'), '--state', repo], { ...clean(), ...env });
            if (done.status !== 0) throw new Error(done.stderr);
            return done.stdout.trim();
        };

        it('leaves the TypeScript-mode key as it was: no core field, and no CORE_* variable in it', () => {
            const unset = engineOf();
            expect(unset.core).toBeNull();
            expect(engineOf({ CORE_ADAPTER_PROVEN: '1', CORE_ADAPTER_LOG: 'x', CORE_BATCH_THREADS: '4' }).engine).toBe(unset.engine);
            expect(engineOf({ CORE_ADAPTER: '' }).engine).toBe(unset.engine);
        });

        it('gives a core-mode run a key of its own, with every core variable that can change an answer by name and value', () => {
            const typescript = engineOf(), core = engineOf(CORE);
            expect(core.engine).not.toBe(typescript.engine);
            expect(core.env).toEqual({ CORE_ADAPTER: 'core' });
            expect(core.core).toMatchObject({ tree_files: 2, glue: expect.any(String), addon_sha256: null });
            const variants: Record<string, string>[] = [{ CORE_ADAPTER: 'shadow' }, { CORE_ADAPTER_PROVEN: '1' }, { CORE_ADAPTER_PROVEN: '1', CORE_ADAPTER_PLANNING: '0' },
                { CORE_ADAPTER_NEGATIVE: 'final-history' }, { CORE_ADAPTER_SKIP: 'config-A' }, { CORE_ADAPTER_BATCH: '1' }, { CORE_BATCH_THREADS: '2' }];
            const engines = variants.map(variant => engineOf({ ...CORE, ...variant }).engine);
            expect(new Set([core.engine, ...engines]).size).toBe(variants.length + 1);
            // the folder the run writes its counts into is its own, not an answer; the core's own tests' inputs reach no blast
            expect(engineOf({ ...CORE, CORE_ADAPTER_LOG: 'another', CORE_TEST_ADDON: 'x', CORE_TEST_JOB: 'y' }).engine).toBe(core.engine);
        });

        it('fails closed on a CORE_* variable that is on no list, in either mode', () => {
            for (const env of [{ CORE_ADAPTER_SOMETHING_NEW: '1' }, { ...CORE, CORE_ADAPTER_SOMETHING_NEW: '1' }]) {
                const done = key(env);
                expect(done.status).not.toBe(0);
                expect(done.stdout).toBe('');
                expect(done.stderr).toContain('CORE_ADAPTER_SOMETHING_NEW');
            }
        });

        it('keys the add-on the run loads by its content: the default one, which the blast does not build, and one given by path', () => {
            const none = engineOf(CORE).engine;
            const addon = path.join(repo, 'clock-generator-core/target/engine-node.node');
            fs.mkdirSync(path.dirname(addon), { recursive: true });
            fs.writeFileSync(addon, 'built once');
            const built = engineOf(CORE);
            expect(built.core.addon_sha256).toBe(sha256('built once'));
            expect(built.engine).not.toBe(none);
            expect(built.dirty).toEqual([]);
            fs.writeFileSync(addon, 'built again');
            expect(engineOf(CORE).engine).not.toBe(built.engine);
            const given = path.join(dir, 'given.node');
            fs.writeFileSync(given, 'built once');
            const byPath = engineOf({ ...CORE, CORE_ADAPTER_ADDON: given });
            expect(byPath.core.addon_sha256).toBe(sha256('built once'));
            fs.writeFileSync(given, 'built again');
            expect(engineOf({ ...CORE, CORE_ADAPTER_ADDON: given }).engine).not.toBe(byPath.engine);
            // a relative path is the generator folder's, where the run's processes start
            expect(engineOf({ ...CORE, CORE_ADAPTER_ADDON: '../clock-generator-core/target/engine-node.node' }).core.addon_sha256).toBe(sha256('built again'));
            // the radius table given by path, by its content too
            fs.writeFileSync(path.join(dir, 'radius.json'), '{}');
            expect(engineOf({ ...CORE, CORE_ADAPTER_RADIUS: path.join(dir, 'radius.json') }).core.radius_sha256).toBe(sha256('{}'));
            fs.rmSync(path.join(repo, 'clock-generator-core/target'), { recursive: true });
        });

        it('sees an uncommitted change of the core in core mode, and not in TypeScript mode', () => {
            const file = path.join(repo, 'clock-generator-core/crates/core/src/lib.rs');
            const was = fs.readFileSync(file, 'utf8');
            const before = { typescript: state({}), core: state(CORE) };
            fs.writeFileSync(file, was + '// changed\n');
            try {
                expect(engineOf().dirty).toEqual([]);
                expect(engineOf(CORE).dirty).toEqual([' M clock-generator-core/crates/core/src/lib.rs']);
                expect(state({})).toBe(before.typescript);
                expect(state(CORE)).not.toBe(before.core);
            } finally {
                fs.writeFileSync(file, was);
            }
        });

        it('carries a core-mode run only from an entry of the same core, and a TypeScript run never from a core one', () => {
            const cache = path.join(dir, 'core-cache');
            const entry = (name: string, engine: any, drop = false) => {
                const copy = { ...engine }; delete copy.dirty; if (drop) delete copy.core;
                fs.mkdirSync(path.join(cache, name), { recursive: true });
                fs.writeFileSync(path.join(cache, name, 'MANIFEST.json'), JSON.stringify({ key: name, engine: copy, jobs: { format: 'f' }, functions: { tool: 'tool' } }));
            };
            const typescript = engineOf(), core = engineOf(CORE);
            // 'typescript-old': an entry from before the field
            entry('typescript', typescript); entry('typescript-old', typescript, true); entry('core', core);
            entry('other-core', { ...core, core: { ...core.core, tree: 'f'.repeat(64) } });
            fs.writeFileSync(path.join(dir, 'jobs.json'), JSON.stringify({ format: 'f' }));
            const basesFor = (env: Record<string, string>) => {
                fs.writeFileSync(path.join(dir, 'engine.json'), JSON.stringify(engineOf(env)));
                return run('python3', [path.join(scriptsDir, 'cache.py'), 'bases', cache, path.join(dir, 'engine.json'), path.join(dir, 'jobs.json'), 'tool', repo], clean())
                    .stdout.split('\n').filter(Boolean).map(line => JSON.parse(line).key).sort();
            };
            expect(basesFor({})).toEqual(['typescript', 'typescript-old']);
            expect(basesFor(CORE)).toEqual(['core']);
        });

        it('changes the core-mode key on a change of the core sources or of blast.core.ts, and not on a change of its docs; the TypeScript-mode key on none', () => {
            const before = { typescript: at('HEAD'), core: at('HEAD', CORE) };
            commit('clock-generator-core/crates/core/src/lib.rs', 'pub fn a() { let _ = 1; }\n');
            const changed = at('HEAD', CORE);
            expect(changed.engine).not.toBe(before.core.engine);
            expect(at('HEAD').engine).toBe(before.typescript.engine);
            commit('clock-generator-core/README.md', '# the core, read\n');
            expect(at('HEAD', CORE).engine).toBe(changed.engine);
            commit('clock-generator/scripts/blast/blast.core.ts', 'export const flags = 1;\n');
            expect(at('HEAD', CORE).engine).not.toBe(changed.engine);
            expect(at('HEAD').engine).toBe(before.typescript.engine);
        });
    });
});
