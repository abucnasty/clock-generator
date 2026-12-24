// scripts/blast/blast.sh's processes and `cache.py claims`: the N processes start together and every job is claimed and written once
// (a stub vitest claims as blast.blastrun.ts does, by making the job's claim folder, on more jobs than processes); the claims check
// stops the run on a job claimed twice, and refuses a folder with a claim without its job file or a listed job without a claim; a
// complete run writes the seconds of its jobs, which order the next run in the same mode. The lock of a run's folder (cache.py lock,
// the mkdir system call as the claims): of takers started together, and of two blasts of one folder, one wins.
import fs from 'fs';
import os from 'os';
import path from 'path';
import { createHash } from 'crypto';
import { spawn, spawnSync } from 'child_process';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { stubVitestApi } from './stub-vitest';

const scripts_dir = path.resolve(__dirname, '../../scripts/blast');
const cache_py = path.join(scripts_dir, 'cache.py');
const blast_sh = path.join(scripts_dir, 'blast.sh');
const git = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };

/** The test's own environment without any CLOCK_*, BLAST_* or CORE_* variable, so that a developer's setting never reaches the scripts */
const clean = () => Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(CLOCK|BLAST|CORE)_/.test(name))) as Record<string, string>;

const JOBS = Array.from({ length: 20 }, (_, i) => `config-J${String(i + 1).padStart(2, '0')}`);
const PROCESSES = 8;

let dir: string, repo: string, cache: string, log: string;
let count = 0;
const fresh = (name: string) => path.join(dir, `${name}${count++}`);
const env = (extra: Record<string, string> = {}) => ({ ...clean(), BLAST_CACHE: cache, STUB_LOG: log, TMPDIR: dir, ...extra });
const blast = (extra: Record<string, string>, ...args: string[]) => spawnSync('bash', [blast_sh, ...args], { encoding: 'utf8', env: env(extra) });
const run = (out: string, extra: Record<string, string> = {}) => blast(extra, 'run', repo, out, '-n', String(PROCESSES), '--no-store', '--no-build');
const ledgerOf = (out: string) => fs.readFileSync(path.join(out, '.logs', 'claims.log'), 'utf8').trim().split('\n').map(line => line.split(' '));
const durations = (mode: string) => path.join(cache, 'durations', `${mode}.json`);

beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'blast-claims-'));
    repo = path.join(dir, 'repo');
    cache = path.join(dir, 'cache');
    log = path.join(dir, 'stub.log');
    const files: Record<string, string> = {
        '.gitignore': 'clock-generator/tests/game/builds/.scratch/\n',
        'clock-generator/resources/data.json': '{"a":1}', 'clock-generator/package-lock.json': '{}',
        'clock-generator/tsconfig.json': '{}', 'clock-generator/src/x.ts': 'export {}',
        // the core a core-mode key holds
        'clock-generator-core/Cargo.toml': '[workspace]\n',
    };
    for (const [name, text] of Object.entries(files)) {
        fs.mkdirSync(path.dirname(path.join(repo, name)), { recursive: true });
        fs.writeFileSync(path.join(repo, name), text);
    }
    for (const args of [['init', '-q', '-b', 'main'], ['add', '-A'], ['commit', '-q', '-m', 'first']]) {
        const done = spawnSync('git', args, { cwd: repo, encoding: 'utf8', env: { ...clean(), ...git } });
        if (done.status !== 0) throw new Error(done.stderr);
    }
    // a vitest that writes the job list; else claims the first job nobody has claimed (its folder, then a ledger line), works 0.02 s (STUB_WAIT ms),
    // writes its job file (seconds: the job's number) and stops, or says no job is left. Its first line in the slot's log is the time it started.
    // STUB_TWICE=1 writes the ledger line of config-J01 twice, as a second process taking a job would.
    // STUB_FAIL and STUB_KILL (lists of jobs): it stops with exit 1 after the claim, or kills itself and the slot's process that started it.
    // It is a Node script and claims with fs.mkdirSync, the call of blast.blastrun.ts: a mkdir program can take a folder that another
    // process made between its own check and its create as made (a CI runner's did), and so claim a job twice where the runner cannot
    const list = { format: 't-1', jobs_sha256: 'a'.repeat(64), count: JOBS.length, groups: ['config'], skip: [], jobs: JOBS.map(key => ({ key, name: key.slice('config-'.length) })) };
    const vitest = path.join(repo, 'clock-generator/node_modules/.bin/vitest');
    fs.mkdirSync(path.dirname(vitest), { recursive: true });
    fs.writeFileSync(vitest, `#!/usr/bin/env node
const fs = process.getBuiltinModule('fs'), path = process.getBuiltinModule('path'), env = process.env;
console.log('start ' + Date.now() / 1000);
fs.appendFileSync(env.STUB_LOG, env.BLAST_MODE + ' ' + (env.BLAST_ORDER || 'none') + '\\n');
if (env.BLAST_MODE === 'jobs') {
  fs.writeFileSync(path.join(env.BLAST_OUT, '_jobs.json'), ${JSON.stringify(JSON.stringify(list))} + '\\n');
  process.exit(0);
}
const named = list => (list || '').split(',');
for (const k of ${JSON.stringify(JOBS)}) {
  if (env.BLAST_ONLY && !named(env.BLAST_ONLY).includes(k.slice('config-'.length))) continue;
  try { fs.mkdirSync(path.join(env.BLAST_CLAIMS, k)); } catch (error) { if (error.code === 'EEXIST') continue; throw error; }
  fs.appendFileSync(env.BLAST_LEDGER, k + ' ' + process.pid + '\\n');
  if (env.STUB_TWICE === '1' && k === 'config-J01') fs.appendFileSync(env.BLAST_LEDGER, k + ' ' + process.pid + '\\n');
  if (named(env.STUB_FAIL).includes(k)) process.exit(1);
  if (named(env.STUB_KILL).includes(k)) { process.kill(process.ppid, 'SIGKILL'); process.kill(process.pid, 'SIGKILL'); }
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Number(env.STUB_WAIT || 20));
  fs.writeFileSync(path.join(env.BLAST_OUT, k + '.json'), JSON.stringify({ seconds: Number(k.slice('config-J'.length)) }) + '\\n');
  process.exit(0);
}
fs.writeFileSync(path.join(env.BLAST_OUT, '.drained'), '');
`, { mode: 0o755 });
    stubVitestApi(path.join(repo, 'clock-generator'));
});
afterAll(() => { fs.rmSync(dir, { recursive: true, force: true }); });

describe('blast.sh: the processes and the claims', () => {
    it('starts the processes together, and claims and writes every job once, a process each', () => {
        const out = fresh('out');
        const done = run(out);
        expect(done.status, done.stdout + done.stderr).toBe(0);
        expect(done.stdout).toContain(`claims: ${JOBS.length} of ${JOBS.length} listed jobs claimed, ${JOBS.length} written; ${JOBS.length} claimed in this run by ${JOBS.length} processes`);
        expect(fs.readdirSync(path.join(out, '.claims')).sort()).toEqual(JOBS);
        expect(fs.readdirSync(out).filter(name => name.endsWith('.json') && !/^[_.]/.test(name)).sort()).toEqual(JOBS.map(key => `${key}.json`));
        const ledger = ledgerOf(out);
        expect(ledger.map(([key]) => key).sort()).toEqual(JOBS);
        expect(new Set(ledger.map(([, pid]) => pid)).size).toBe(JOBS.length);
        // each slot's first process: they start together (with a pause of 2 s between slots, as before, the first slot takes every
        // job of the stub before the second starts)
        const logs = Array.from({ length: PROCESSES }, (_, i) => path.join(out, '.logs', `proc${i + 1}.log`));
        expect(logs.filter(file => !fs.existsSync(file)), 'slots that started no process').toEqual([]);
        const firsts = logs.map(file => Number(fs.readFileSync(file, 'utf8').split('\n')[0].split(' ')[1]));
        expect(Math.max(...firsts) - Math.min(...firsts)).toBeLessThan(7);
    }, 60000);

    it('stops the run when a job is claimed twice', () => {
        const out = fresh('out');
        const done = run(out, { STUB_TWICE: '1' });
        expect(done.status).not.toBe(0);
        expect(done.stdout).toContain('TWICE: config-J01');
        expect(done.stderr).toContain('the run is incomplete');
    }, 60000);

    it('resumes a folder where a process stopped while writing its job file, and leaves the order file of a run that generated nothing', () => {
        const out = fresh('out');
        expect(run(out).status).toBe(0);
        // the process of config-J05 stopped after its claim, before the rename of its job file
        fs.rmSync(path.join(out, 'config-J05.json'));
        fs.writeFileSync(path.join(out, '.config-J05.json.999.tmp'), '{');
        const resumed = run(out);
        expect(resumed.status, resumed.stdout + resumed.stderr).toBe(0);
        expect(resumed.stdout).toContain(`claims: ${JOBS.length} of ${JOBS.length} listed jobs claimed, ${JOBS.length} written; 1 claimed in this run by 1 processes`);
        expect(ledgerOf(out)).toEqual([['config-J05', expect.any(String)]]);
        expect(fs.readdirSync(out).filter(name => name.endsWith('.tmp'))).toEqual([]);
        // nothing left to generate: the order file stays as it is
        fs.rmSync(path.join(cache, 'durations'), { recursive: true, force: true });
        const again = run(out);
        expect(again.status, again.stdout + again.stderr).toBe(0);
        expect(again.stdout).toContain('no job to generate');
        expect(fs.existsSync(durations('core'))).toBe(false);
    }, 60000);

    it('writes the seconds of a complete run, and orders the next run in the same mode by them', () => {
        fs.rmSync(path.join(cache, 'durations'), { recursive: true, force: true });
        fs.writeFileSync(log, '');
        const first = run(fresh('out'));
        expect(first.status, first.stdout + first.stderr).toBe(0);
        expect(first.stdout).toContain('order: ci/record-durations.json');
        expect(JSON.parse(fs.readFileSync(durations('core'), 'utf8'))).toEqual(Object.fromEntries(JOBS.map((key, i) => [key, i + 1])));
        const second = run(fresh('out'));
        expect(second.status, second.stdout + second.stderr).toBe(0);
        expect(second.stdout).toContain(`order: the seconds of the last blast in core mode (${durations('core')})`);
        const generated = fs.readFileSync(log, 'utf8').trim().split('\n').filter(line => line.startsWith('generate '));
        expect(generated.filter(line => line === 'generate none').length).toBeGreaterThan(0);
        expect(generated.filter(line => line === `generate ${durations('core')}`).length).toBeGreaterThan(0);
    }, 60000);
});

describe('blast.sh: several builds in one start of Vitest', () => {
    const one = (out: string, extra: Record<string, string> = {}, ...args: string[]) => blast(extra, 'run', repo, out, '-n', '1', '--no-build', ...args);
    const written = (out: string) => fs.readdirSync(out).filter(name => name.startsWith('config-')).map(name => name.replace('.json', '')).sort();
    const without = (...left: string[]) => JOBS.filter(key => !left.includes(key));
    const starts = () => fs.readFileSync(log, 'utf8').split('\n').filter(line => line.startsWith('slot ')).length;
    const resumes = (out: string, left: string[]) => {
        const again = one(out);
        expect(again.status, again.stdout + again.stderr).toBe(0);
        expect(ledgerOf(out).map(([key]) => key)).toEqual(left);
        expect(written(out)).toEqual(JOBS);
    };

    it('starts Vitest once a slot for all its builds', () => {
        fs.writeFileSync(log, '');
        const out = fresh('out');
        const done = blast({}, 'run', repo, out, '-n', '2', '--no-build');
        expect(done.status, done.stdout + done.stderr).toBe(0);
        expect(ledgerOf(out).map(([key]) => key).sort()).toEqual(JOBS);
        expect(starts()).toBe(2);
    }, 60000);

    it.each(['STUB_FAIL', 'STUB_KILL'])('names a build that stops in the middle of a group (%s), makes every other one, and makes it on the next run', how => {
        const out = fresh('out');
        const done = one(out, { [how]: 'config-J05' });
        expect(done.status).not.toBe(0);
        expect(done.stdout).toContain('CLAIM WITHOUT FILE: config-J05');
        expect(written(out)).toEqual(without('config-J05'));
        resumes(out, ['config-J05']);
    }, 60000);

    it.each(['STUB_FAIL', 'STUB_KILL'])('ends a slot at three failures in a row, and not at three with builds made between them (%s)', how => {
        const apart = fresh('out'), spread = ['config-J02', 'config-J04', 'config-J06', 'config-J08'];
        expect(one(apart, { [how]: spread.join(',') }).status).not.toBe(0);
        expect(written(apart)).toEqual(without(...spread));
        const row = fresh('out');
        const done = one(row, { [how]: 'config-J03,config-J04,config-J05' });
        expect(done.stderr).toContain('1 of 1 processes failed');
        expect(written(row)).toEqual(['config-J01', 'config-J02']);
        resumes(row, JOBS.slice(2));
    }, 60000);

    it('goes on after it was stopped in a group, and makes no build twice', async () => {
        const out = fresh('out');
        const child = spawn('bash', [blast_sh, 'run', repo, out, '-n', '2', '--no-build'], { env: env({ STUB_WAIT: '300' }), stdio: 'ignore' });
        const closed = new Promise<number | null>(resolve => { child.on('close', resolve); });
        await expect.poll(() => fs.existsSync(out) ? written(out).length : 0, { timeout: 30000 }).toBeGreaterThan(2);
        child.kill('SIGTERM');
        expect(await closed).toBe(130);
        const made = written(out);
        expect(made.length).toBeLessThan(JOBS.length);
        const again = one(out);
        expect(again.status, again.stdout + again.stderr).toBe(0);
        expect(ledgerOf(out).map(([key]) => key)).toEqual(without(...made));
        expect(written(out)).toEqual(JOBS);
    }, 60000);

    it('makes the job list once for a shard, whose own list is the one the blast writes under BLAST_ONLY', () => {
        const durations_file = fresh('durations');
        fs.writeFileSync(durations_file, '{}');
        const dealt = ['1/2', '2/2'].flatMap(shard => {
            fs.writeFileSync(log, '');
            const out = fresh('out');
            const done = one(out, { BLAST_DURATIONS: durations_file }, '--shard', shard);
            expect(done.status, done.stdout + done.stderr).toBe(0);
            expect(fs.readFileSync(log, 'utf8').split('\n').filter(line => line.startsWith('jobs '))).toHaveLength(1);
            const list = JSON.parse(fs.readFileSync(path.join(out, '_jobs.json'), 'utf8'));
            const keys = list.jobs.map((job: { key: string }) => job.key);
            expect(list).toMatchObject({ format: 't-1', groups: ['config'], skip: [], count: keys.length, only: keys.map((key: string) => key.slice('config-'.length)) });
            expect(list.jobs_sha256).toBe(createHash('sha256').update(JSON.stringify({ format: list.format, list: list.jobs })).digest('hex'));
            expect(written(out)).toEqual(keys);
            return keys;
        });
        expect(dealt.sort()).toEqual(JOBS);
    }, 60000);
});

describe("the lock of a run's folder: one taker wins", () => {
    type Done = { status: number | null; stdout: string; stderr: string };
    /** A process started now, not waited for: the takers below start together */
    const started = (command: string, args: string[], extra: Record<string, string> = {}) => new Promise<Done>(resolve => {
        const child = spawn(command, args, { env: env(extra) });
        let stdout = '', stderr = '';
        child.stdout.on('data', data => { stdout += data; });
        child.stderr.on('data', data => { stderr += data; });
        child.on('close', status => resolve({ status, stdout, stderr }));
    });
    /** PROCESSES takers of the lock of out at once, each for this test's process (alive while they run) */
    const takers = (out: string) => Promise.all(Array.from({ length: PROCESSES }, () => started('python3', [cache_py, 'lock', out, String(process.pid)])));
    const holder = (out: string) => fs.readFileSync(path.join(out, '.lock', 'pid'), 'utf8').trim();
    /** The pid of a process that has ended */
    const gone = () => String(spawnSync('true').pid);

    it('of takers started together on a free lock, one takes it and every other stops, naming the holder', async () => {
        const out = fresh('locked');
        fs.mkdirSync(out);
        const done = await takers(out);
        expect(done.filter(it => it.status === 0).length, done.map(it => it.stderr).join('')).toBe(1);
        for (const lost of done.filter(it => it.status !== 0)) expect(lost.stderr).toContain(`${out} is being generated by process ${process.pid}`);
        expect(holder(out)).toBe(String(process.pid));
    }, 60000);

    it('of takers started together on the lock of a process that is gone, or of one that names none, one takes it over', async () => {
        for (const pid of [gone(), '']) {
            const out = fresh('stale');
            fs.mkdirSync(path.join(out, '.lock'), { recursive: true });
            if (pid) fs.writeFileSync(path.join(out, '.lock', 'pid'), `${pid}\n`);
            const done = await takers(out);
            const won = done.filter(it => it.status === 0);
            expect(won.length, done.map(it => it.stderr).join('')).toBe(1);
            expect(won[0].stderr).toContain(`taking over the stale lock of ${out} (process ${pid || '?'} is gone)`);
            for (const lost of done.filter(it => it.status !== 0)) expect(lost.stderr).toContain(`is being generated by process ${process.pid}`);
            expect(holder(out)).toBe(String(process.pid));
        }
    }, 60000);

    it('of two blasts of one folder started together, one generates every job and the other stops, naming it', async () => {
        const out = fresh('out');
        const args = [blast_sh, 'run', repo, out, '-n', String(PROCESSES), '--no-store', '--no-build'];
        const done = await Promise.all([started('bash', args, { STUB_WAIT: '250' }), started('bash', args, { STUB_WAIT: '250' })]);
        const won = done.filter(it => it.status === 0), lost = done.filter(it => it.status !== 0);
        expect(won.length, done.map(it => it.stdout + it.stderr).join('\n----\n')).toBe(1);
        expect(won[0].stdout).toContain(`generating ${JOBS.length} jobs`);
        expect(lost[0].stderr).toMatch(new RegExp(`${out} is being generated by process \\d+`));
        expect(lost[0].stdout).not.toContain('generating');
        expect(ledgerOf(out).map(([key]) => key).sort()).toEqual(JOBS);
        // the lock is given back when the run ends: a third run of the folder takes it, and finds nothing to generate
        const again = run(out);
        expect(again.status, again.stdout + again.stderr).toBe(0);
        expect(again.stdout).toContain('no job to generate');
    }, 60000);

    it('takes over the lock of a blast that is gone, and stops at the lock of one that runs', () => {
        const stale = fresh('out');
        fs.mkdirSync(path.join(stale, '.lock'), { recursive: true });
        fs.writeFileSync(path.join(stale, '.lock', 'pid'), `${gone()}\n`);
        const taken = run(stale);
        expect(taken.status, taken.stdout + taken.stderr).toBe(0);
        expect(taken.stderr).toContain(`taking over the stale lock of ${stale}`);
        const held = fresh('out');
        fs.mkdirSync(path.join(held, '.lock'), { recursive: true });
        fs.writeFileSync(path.join(held, '.lock', 'pid'), `${process.pid}\n`);
        const stopped = run(held);
        expect(stopped.status).not.toBe(0);
        expect(stopped.stderr).toContain(`${held} is being generated by process ${process.pid}`);
        expect(fs.existsSync(path.join(held, '.lock'))).toBe(true);
    }, 60000);

    it('stops at a held lock where the mkdir program reports a folder another process made as its own (as the CI image did on the claims)', () => {
        // the lost race of such a program, made certain: a folder that exists when it looks is reported as made
        const bin = fresh('bin');
        fs.mkdirSync(bin);
        fs.writeFileSync(path.join(bin, 'mkdir'), `#!/bin/bash
for a in "$@"; do case "$a" in -*) ;; *) [ -d "$a" ] && exit 0 ;; esac; done
exec /usr/bin/mkdir "$@"
`, { mode: 0o755 });
        const held = fresh('out');
        fs.mkdirSync(path.join(held, '.lock'), { recursive: true });
        fs.writeFileSync(path.join(held, '.lock', 'pid'), `${process.pid}\n`);
        const stopped = run(held, { PATH: `${bin}:${process.env.PATH}` });
        expect(stopped.status, stopped.stdout + stopped.stderr).not.toBe(0);
        expect(stopped.stderr).toContain(`${held} is being generated by process ${process.pid}`);
        expect(stopped.stdout).not.toContain('generating');
        expect(holder(held)).toBe(String(process.pid));
    }, 60000);
});

describe('cache.py claims', () => {
    /** A run's folder: two listed jobs, each claimed (a ledger line) and written, then the change a test makes */
    const folder = (change: (out: string) => void = () => { }) => {
        const out = fresh('jobs');
        fs.mkdirSync(path.join(out, '.logs'), { recursive: true });
        fs.writeFileSync(path.join(out, '_jobs.json'), JSON.stringify({ jobs: [{ key: 'config-A' }, { key: 'config-B' }] }));
        for (const [key, pid] of [['config-A', 11], ['config-B', 12]]) {
            fs.mkdirSync(path.join(out, '.claims', String(key)), { recursive: true });
            fs.writeFileSync(path.join(out, `${key}.json`), '{"seconds":1}');
            fs.appendFileSync(path.join(out, '.logs', 'claims.log'), `${key} ${pid}\n`);
        }
        change(out);
        return spawnSync('python3', [cache_py, 'claims', out], { encoding: 'utf8' });
    };

    it('passes every job claimed and written once, and a job carried with its claim and no ledger line', () => {
        const done = folder();
        expect(done.status, done.stdout + done.stderr).toBe(0);
        expect(done.stdout).toContain('claims: 2 of 2 listed jobs claimed, 2 written; 2 claimed in this run by 2 processes');
        const carried = folder(out => fs.writeFileSync(path.join(out, '.logs', 'claims.log'), 'config-A 11\n'));
        expect(carried.status, carried.stdout).toBe(0);
    });

    it('refuses a job claimed twice, a claim without its job file, a listed job without a claim and a temporary job file left', () => {
        const cases: [string, (out: string) => void][] = [
            ['TWICE: config-A', out => fs.appendFileSync(path.join(out, '.logs', 'claims.log'), 'config-A 13\n')],
            ['CLAIM WITHOUT FILE: config-B', out => fs.rmSync(path.join(out, 'config-B.json'))],
            ['UNCLAIMED: config-B', out => fs.rmdirSync(path.join(out, '.claims', 'config-B'))],
            ['TEMPORARY: .config-B.json.12.tmp', out => fs.writeFileSync(path.join(out, '.config-B.json.12.tmp'), '{')],
        ];
        for (const [said, change] of cases) {
            const done = folder(change);
            expect(done.status, said).toBe(1);
            expect(done.stdout).toContain(said);
        }
    });
});
