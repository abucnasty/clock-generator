import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { spawnSync } from 'child_process';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const scripts_dir = path.resolve(__dirname, '../../scripts/blast');
const git = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };

/** The test's own environment without any CLOCK_* or CORE_* variable, so that a developer's setting never reaches key.py */
const clean = () => Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(CLOCK|CORE)_/.test(name))) as Record<string, string>;

describe('the environment in the blast cache key', () => {
    let dir: string, repo: string;
    const run = (command: string, args: string[], env: Record<string, string>, cwd?: string) =>
        spawnSync(command, args, { cwd, encoding: 'utf8', env });
    const key = (env: Record<string, string> = {}, ...args: string[]) =>
        run('python3', [path.join(scripts_dir, 'key.py'), repo, ...args], { ...clean(), ...env });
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
            'clock-generator-core/Cargo.toml': '[workspace]\n', 'clock-generator-core/crates/core/src/lib.rs': 'pub fn a() {}\n',
            'clock-generator-core/README.md': '# core\n', 'clock-generator-core/crates/core/src/world/belts/pickup_geometry.rs': 'geometry',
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
        expect(engine.core.tree_files).toBeGreaterThan(0);
        // the rest of the environment is not in it
        expect(engineOf({ PATH: `${process.env.PATH}:/nowhere`, HOME: '/nowhere', SOMETHING_ELSE: '1' }).engine).toBe(engine.engine);
    });

    it('does not count the variables the runner clears or the ones that do not reach generation', () => {
        const unset = engineOf().engine;
        for (const name of ['CLOCK_PROOF_PHASES', 'CLOCK_RECORDING_CACHE', 'CLOCK_RECORDING_CACHE_DIR', 'CLOCK_RECORDING_CACHE_LOG', 'CLOCK_GENERATOR_ROOT',
            'CLOCK_CORE_TESTS_OUT', 'CLOCK_FROZEN_LINES']) {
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

    it('keys orbit judging separately from the default', () => {
        const on = engineOf({ CLOCK_ORBIT_JUDGING: '1' });
        expect(on.env).toEqual({ CLOCK_ORBIT_JUDGING: '1' });
        expect(on.engine).not.toBe(engineOf().engine);
    });

    it('keys the staged flags with the policy version, so that a staged run never shares an entry with a default one or another coverage', () => {
        const unset = engineOf().engine;
        const staged = (coverage: string, policy = 'fio-1') => engineOf({ CLOCK_STAGES: 'full', CLOCK_COVERAGE: coverage, CLOCK_STAGED_POLICY: policy });
        const deeper = staged('deeper-as-today');
        expect(deeper.env).toEqual({ CLOCK_STAGES: 'full', CLOCK_COVERAGE: 'deeper-as-today', CLOCK_STAGED_POLICY: 'fio-1' });
        const improve = engineOf({ CLOCK_STAGES: 'improve', CLOCK_COVERAGE: 'deeper-as-today', CLOCK_STAGED_POLICY: 'fio-1' }).engine;
        expect(new Set([unset, deeper.engine, staged('exhaustive').engine, staged('deeper-as-today', 'fio-2').engine, improve]).size).toBe(5);
    });

    it('takes the staged flags from the command line only, and refuses a coverage without the stages', () => {
        const blast = (args: string[], env: Record<string, string> = {}) => run('bash', [path.join(scripts_dir, 'blast.sh'), 'key', '/nowhere', ...args], { ...clean(), ...env });
        const lone = blast(['--coverage', 'exhaustive']);
        expect(lone.status).not.toBe(0);
        expect(lone.stderr).toContain('--coverage needs --stages full');
        expect(blast(['--stages', 'find']).stderr).toContain('--stages takes full or improve');
        expect(blast(['--stages', 'improve', '--coverage', 'exhaustive']).stderr).toContain('--stages improve takes no --coverage');
        expect(blast(['--stages', 'full', '--coverage', 'all']).stderr).toContain('--coverage takes deeper-as-today or exhaustive');
        expect(blast(['--stages', 'full'], { BLAST_OVERRIDES: '{}' }).stderr).toContain('unset BLAST_OVERRIDES');
        // an ambient switch is named and dropped: the run then stops only on the worktree it was given
        const ambient = blast([], { CLOCK_STAGES: 'full', CLOCK_COVERAGE: 'exhaustive' });
        expect(ambient.stderr).toContain('CLOCK_STAGES was set in the environment and is ignored');
        expect(ambient.stderr).toContain('not a worktree');
    });

    it('fails closed on a CLOCK_* variable that is on no list, naming it', () => {
        for (const args of [[], ['--state']]) {
            const done = run('python3', [path.join(scripts_dir, 'key.py'), ...args, repo], { ...clean(), CLOCK_SOMETHING_NEW: '1' });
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
            const done = run('python3', [path.join(scripts_dir, 'key.py'), ...args, repo], { ...clean(), CLOCK_NEW_DISPATCH: '1' });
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
            return run('python3', [path.join(scripts_dir, 'cache.py'), 'bases', cache, path.join(dir, 'engine.json'), path.join(dir, 'jobs.json'), 'tool', repo], clean())
                .stdout.split('\n').filter(Boolean).map(line => JSON.parse(line).key).sort();
        };
        // an entry from before the field was made with none of them set
        expect(basesFor({})).toEqual(['off', 'off-old']);
    });

    describe('storing a run folder', () => {
        const check = (folder: string, current: Record<string, string>, ...claimed: string[]) => {
            fs.writeFileSync(path.join(dir, 'current.json'), JSON.stringify(engineOf(current)));
            return run('python3', [path.join(scripts_dir, 'key.py'), '--check-store', folder, path.join(dir, 'current.json'), ...claimed], clean());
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
            const flag_on = check(folder('on-2', { CLOCK_NEW_DISPATCH: '1' }), {});
            expect(flag_on.status).not.toBe(0);
            expect(flag_on.stderr).toContain("CLOCK_NEW_DISPATCH='1'");
            expect(flag_on.stderr).toContain('none set');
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

    describe('the native simulator', () => {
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
            const done = run('python3', [path.join(scripts_dir, 'key.py'), '--state', repo], { ...clean(), ...env });
            if (done.status !== 0) throw new Error(done.stderr);
            return done.stdout.trim();
        };

        it('rejects retired backend switches and unknown core variables', () => {
            for (const name of ['CORE_ADAPTER', 'CORE_ADAPTER_PROVEN', 'CORE_ADAPTER_SKIP', 'CORE_SOMETHING_NEW']) {
                expect(key({ [name]: 'core' }).stderr).toContain(name);
                expect(key({ [name]: 'core' }).status).not.toBe(0);
            }
            expect(engineOf({ CORE_BATCH_THREADS: '2' }).env).toEqual({ CORE_BATCH_THREADS: '2' });
        });

        it('keys the selected add-on and pickup geometry source by content', () => {
            const given = path.join(repo, 'clock-generator-core/target/engine-node.node');
            fs.mkdirSync(path.dirname(given), { recursive: true });
            fs.writeFileSync(given, 'first');
            const first = engineOf();
            expect(first.core).toMatchObject({ addon_sha256: sha256('first') });
            const geometry = 'clock-generator-core/crates/core/src/world/belts/pickup_geometry.rs';
            const before = state({});
            fs.writeFileSync(path.join(repo, geometry), 'changed geometry');
            expect(state({})).not.toBe(before);
            commit(geometry, 'changed geometry');
            expect(engineOf().engine).not.toBe(first.engine);
            commit(geometry, 'geometry');
            expect(engineOf().engine).toBe(first.engine);
            fs.writeFileSync(given, 'second');
            expect(engineOf().engine).not.toBe(first.engine);
            expect(engineOf({ CLOCK_CORE_ADDON: '../clock-generator-core/target/engine-node.node' }).core.addon_sha256).toBe(sha256('second'));
            fs.rmSync(given);
        });

        it('includes uncommitted Rust sources in a resumed run', () => {
            const file = path.join(repo, 'clock-generator-core/crates/core/src/lib.rs');
            const was = fs.readFileSync(file, 'utf8'), before = state({});
            fs.writeFileSync(file, was + '// changed\n');
            try { expect(state({})).not.toBe(before); }
            finally { fs.writeFileSync(file, was); }
        });

        it('carries a core-mode run only from an entry of the same core, and a TypeScript run never from a core one', () => {
            const cache = path.join(dir, 'core-cache');
            const entry = (name: string, engine: any, drop = false) => {
                const copy = { ...engine }; delete copy.dirty; if (drop) delete copy.core;
                fs.mkdirSync(path.join(cache, name), { recursive: true });
                fs.writeFileSync(path.join(cache, name, 'MANIFEST.json'), JSON.stringify({ key: name, engine: copy, jobs: { format: 'f' }, functions: { tool: 'tool' } }));
            };
            const core = engineOf(), typescript = { ...core, core: null };
            // 'typescript-old': an entry from before the field
            entry('typescript', typescript); entry('typescript-old', typescript, true); entry('core', core);
            entry('other-core', { ...core, core: { ...core.core, tree: 'f'.repeat(64) } });
            fs.writeFileSync(path.join(dir, 'jobs.json'), JSON.stringify({ format: 'f' }));
            const basesFor = (env: Record<string, string>) => {
                fs.writeFileSync(path.join(dir, 'engine.json'), JSON.stringify(engineOf(env)));
                return run('python3', [path.join(scripts_dir, 'cache.py'), 'bases', cache, path.join(dir, 'engine.json'), path.join(dir, 'jobs.json'), 'tool', repo], clean())
                    .stdout.split('\n').filter(Boolean).map(line => JSON.parse(line).key).sort();
            };
            expect(basesFor({})).toEqual(['core']);
        });

        it('changes the key for Rust sources and ignores core documentation', () => {
            const before = at('HEAD');
            commit('clock-generator-core/crates/core/src/lib.rs', 'pub fn a() { let _ = 1; }\n');
            const changed = at('HEAD');
            expect(changed.engine).not.toBe(before.engine);
            commit('clock-generator-core/README.md', '# core, read\n');
            expect(at('HEAD').engine).toBe(changed.engine);
        });
    });
});
