import fs from 'fs';
import os from 'os';
import path from 'path';
import { spawnSync } from 'child_process';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { python } from './python';

const scripts_dir = path.resolve(__dirname, '../../scripts/blast');
const git = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };

/** The test's own environment without any CLOCK_* or CORE_* variable, so that a developer's setting never reaches key.py */
const clean = () => Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(CLOCK|CORE)_/.test(name))) as Record<string, string>;

describe('the environment in the engine state of a run folder', () => {
    let dir: string, repo: string;
    const run = (command: string, args: string[], env: Record<string, string>, cwd?: string) =>
        spawnSync(command, args, { cwd, encoding: 'utf8', env });
    const key = (env: Record<string, string> = {}, ...args: string[]) =>
        run(python, [path.join(scripts_dir, 'key.py'), '--state', repo, ...args], { ...clean(), ...env });
    const engineOf = (env: Record<string, string> = {}) => {
        const done = key(env);
        if (done.status !== 0) throw new Error(done.stderr);
        return { engine: done.stdout.trim() };
    };

    beforeAll(() => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'blast-key-'));
        repo = path.join(dir, 'repo');
        for (const [name, text] of Object.entries({
            '.gitignore': 'clock-generator-core/target/\n',
            'clock-generator/resources/data.json': '{"a":1}', 'package-lock.json': '{}',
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

    it('reads the lock file of the root, and the engine\'s own in a commit from before the npm workspace', () => {
        const gitIn = (...args: string[]) => {
            const done = run('git', args, { ...clean(), ...git }, repo);
            if (done.status !== 0) throw new Error(done.stderr);
        };
        const now = engineOf().engine;
        fs.writeFileSync(path.join(repo, 'package-lock.json'), '{"a":1}');
        expect(engineOf().engine).not.toBe(now);
        gitIn('checkout', '-q', '--', '.');
        gitIn('checkout', '-q', '-b', 'before');
        gitIn('mv', 'package-lock.json', 'clock-generator/package-lock.json');
        gitIn('commit', '-q', '-m', 'the engine\'s own lock file');
        // the same dependencies, so the same key
        expect(engineOf().engine).toBe(now);
        gitIn('rm', '-q', 'clock-generator/package-lock.json');
        gitIn('commit', '-q', '-m', 'no lock file');
        const none = key();
        gitIn('checkout', '-q', 'main');
        expect(none.status).not.toBe(0);
        expect(none.stderr).toContain('no package-lock.json');
        expect(engineOf().engine).toBe(now);
    });

    it('reads the settings of the build, which a commit from before the file of their own has in tsconfig.json', () => {
        const gitIn = (...args: string[]) => {
            const done = run('git', args, { ...clean(), ...git }, repo);
            if (done.status !== 0) throw new Error(done.stderr);
        };
        const before = engineOf().engine;
        gitIn('checkout', '-q', '-b', 'own-file');
        gitIn('mv', 'clock-generator/tsconfig.json', 'clock-generator/tsconfig.build.json');
        fs.writeFileSync(path.join(repo, 'clock-generator/tsconfig.json'), '{"extends":"./tsconfig.build.json"}');
        gitIn('add', '-A');
        gitIn('commit', '-q', '-m', 'the build settings in a file of their own');
        // the same settings, so the same key
        expect(engineOf().engine).toBe(before);
        fs.writeFileSync(path.join(repo, 'clock-generator/tsconfig.build.json'), '{"compilerOptions":{}}');
        const uncommitted = engineOf().engine;
        expect(uncommitted).not.toBe(before);
        gitIn('commit', '-q', '-a', '-m', 'other settings');
        expect(engineOf().engine).not.toBe(before);
        gitIn('checkout', '-q', 'main');
        expect(engineOf().engine).toBe(before);
    });

    it('keeps the key of an environment with none of them set what it was before the field', () => {
        const engine = engineOf();
        // the rest of the environment is not in it
        expect(engineOf({ PATH: `${process.env.PATH}:/nowhere`, HOME: '/nowhere', SOMETHING_ELSE: '1' }).engine).toBe(engine.engine);
    });

    it('does not count the variables the runner clears or the ones that do not reach generation', () => {
        const unset = engineOf().engine;
        for (const name of ['CLOCK_PROOF_PHASES', 'CLOCK_RECORDING_CACHE', 'CLOCK_RECORDING_CACHE_DIR', 'CLOCK_RECORDING_CACHE_LOG', 'CLOCK_GENERATOR_ROOT',
            'CLOCK_CORE_TESTS_OUT', 'CLOCK_CORE_WASM', 'CLOCK_FROZEN_LINES']) {
            expect(engineOf({ [name]: 'x' }).engine, name).toBe(unset);
        }
        for (const value of ['0', '1']) {
            expect(engineOf({ CLOCK_CORE_REQUIRED: value }).engine, `CLOCK_CORE_REQUIRED=${value}`).toBe(unset);
        }
    });

    it('prints the keyed variables that are set, for the record in the run folder', () => {
        const env = (set: Record<string, string>) => run(python, [path.join(scripts_dir, 'key.py'), '--env'], { ...clean(), ...set });
        expect(JSON.parse(env({ CLOCK_RECORDING_CACHE: 'x' }).stdout)).toEqual({});
        expect(JSON.parse(env({ CLOCK_ORBIT_JUDGING: '1', CLOCK_CUT_WAIT_JUMP: '' }).stdout)).toEqual({ CLOCK_ORBIT_JUDGING: '1', CLOCK_CUT_WAIT_JUMP: '' });
        const unknown = env({ CLOCK_SOMETHING_NEW: '1' });
        expect(unknown.status).not.toBe(0);
        expect(unknown.stderr).toContain('CLOCK_SOMETHING_NEW');
    });

    it('keys orbit judging separately from the default', () => {
        const on = engineOf({ CLOCK_ORBIT_JUDGING: '1' });
        expect(on.engine).not.toBe(engineOf().engine);
    });

    it('keys the staged flags with the policy version, so that a staged run never shares an entry with a default one or another coverage', () => {
        const unset = engineOf().engine;
        const staged = (coverage: string, policy = 'fio-1') => engineOf({ CLOCK_STAGES: 'full', CLOCK_COVERAGE: coverage, CLOCK_STAGED_POLICY: policy });
        const deeper = staged('deeper-as-today');
        const improve = engineOf({ CLOCK_STAGES: 'improve', CLOCK_COVERAGE: 'deeper-as-today', CLOCK_STAGED_POLICY: 'fio-1' }).engine;
        expect(new Set([unset, deeper.engine, staged('exhaustive').engine, staged('deeper-as-today', 'fio-2').engine, improve]).size).toBe(5);
    });

    it('takes the staged flags from the command line only, and refuses a coverage without the stages', () => {
        const blast = (args: string[], env: Record<string, string> = {}) => run('bash', [path.join(scripts_dir, 'blast.sh'), 'run', '/nowhere', '/nowhere/out', ...args], { ...clean(), ...env });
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
        for (const name of ['CLOCK_SOMETHING_NEW', 'CLOCK_NEW_DISPATCH']) { // the dispatch setting is gone: a run under it stops
            const done = key({ [name]: '1' });
            expect(done.status).not.toBe(0);
            expect(done.stdout).toBe('');
            expect(done.stderr).toContain(name);
        }
        // an empty value is still set
        expect(key({ CLOCK_SOMETHING_NEW: '' }).status).not.toBe(0);
        // every unknown one is named
        expect(key({ CLOCK_ONE: '1', CLOCK_TWO: '1' }).stderr).toMatch(/CLOCK_ONE, CLOCK_TWO/);
    });

    describe('the native simulator', () => {
        const commit = (file: string, text: string) => {
            fs.writeFileSync(path.join(repo, file), text);
            for (const args of [['add', '-A'], ['commit', '-q', '-m', file]]) {
                const done = run('git', args, { ...clean(), ...git }, repo);
                if (done.status !== 0) throw new Error(done.stderr);
            }
        };
        const state = (env: Record<string, string>) => {
            const done = run(python, [path.join(scripts_dir, 'key.py'), '--state', repo], { ...clean(), ...env });
            if (done.status !== 0) throw new Error(done.stderr);
            return done.stdout.trim();
        };

        it('rejects retired backend switches and unknown core variables', () => {
            for (const name of ['CORE_ADAPTER', 'CORE_ADAPTER_PROVEN', 'CORE_ADAPTER_SKIP', 'CORE_BATCH_THREADS', 'CORE_SOMETHING_NEW']) {
                expect(key({ [name]: 'core' }).stderr).toContain(name);
                expect(key({ [name]: 'core' }).status).not.toBe(0);
            }
        });

        it('keys the selected add-on and pickup geometry source by content', () => {
            const given = path.join(repo, 'clock-generator-core/target/engine-node.node');
            fs.mkdirSync(path.dirname(given), { recursive: true });
            fs.writeFileSync(given, 'first');
            const first = engineOf();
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
            const named = () => engineOf({ CLOCK_CORE_ADDON: '../clock-generator-core/target/other.node' }).engine, absent = named();
            fs.writeFileSync(path.join(path.dirname(given), 'other.node'), 'other');
            expect(named()).not.toBe(absent);
            fs.rmSync(given);
        });

        it('includes uncommitted Rust sources in a resumed run', () => {
            const file = path.join(repo, 'clock-generator-core/crates/core/src/lib.rs');
            const was = fs.readFileSync(file, 'utf8'), before = state({});
            fs.writeFileSync(file, was + '// changed\n');
            try { expect(state({})).not.toBe(before); }
            finally { fs.writeFileSync(file, was); }
        });

        it('changes the key for Rust sources and ignores core documentation', () => {
            const before = engineOf();
            commit('clock-generator-core/crates/core/src/lib.rs', 'pub fn a() { let _ = 1; }\n');
            const changed = engineOf();
            expect(changed.engine).not.toBe(before.engine);
            commit('clock-generator-core/README.md', '# core, read\n');
            expect(engineOf().engine).toBe(changed.engine);
        });
    });
});
