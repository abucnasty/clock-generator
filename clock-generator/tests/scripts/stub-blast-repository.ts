// What the tests of blast.sh's processes share (blast-claims.test.ts and blast-groups.test.ts): a repository with a stub of Vitest that
// claims and writes jobs, and the blast run in it. Each test file has a repository of its own.
import fs from 'fs';
import os from 'os';
import path from 'path';
import { spawnSync } from 'child_process';
import { afterAll, beforeAll } from 'vitest';
import { stubVitestApi } from './stub-vitest';

const scripts_dir = path.resolve(__dirname, '../../scripts/blast');
export const cache_py = path.join(scripts_dir, 'cache.py');
export const blast_sh = path.join(scripts_dir, 'blast.sh');
const git = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };

/** The test's own environment without any CLOCK_*, BLAST_* or CORE_* variable, so that a developer's setting never reaches the scripts */
const clean = () => Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(CLOCK|BLAST|CORE)_/.test(name))) as Record<string, string>;

export const JOBS = Array.from({ length: 20 }, (_, i) => `config-J${String(i + 1).padStart(2, '0')}`);
export const PROCESSES = 8;

let dir: string;
/** Set before the first test: the stub repository, the blast's cache and the file the stub writes its starts to */
export let repo: string, cache: string, log: string;
let count = 0;
export const fresh = (name: string) => path.join(dir, `${name}${count++}`);
export const env = (extra: Record<string, string> = {}) => ({ ...clean(), BLAST_CACHE: cache, STUB_LOG: log, TMPDIR: dir, ...extra });
export const blast = (extra: Record<string, string>, ...args: string[]) => spawnSync('bash', [blast_sh, ...args], { encoding: 'utf8', env: env(extra) });
export const run = (out: string, extra: Record<string, string> = {}) => blast(extra, 'run', repo, out, '-n', String(PROCESSES), '--no-store', '--no-build');
export const ledgerOf = (out: string) => fs.readFileSync(path.join(out, '.logs', 'claims.log'), 'utf8').trim().split('\n').map(line => line.split(' '));
export const durations = (mode: string) => path.join(cache, 'durations', `${mode}.json`);

/** Makes the stub repository before the tests of the file that calls it, and removes it after them */
export function withStubRepository(): void {
    beforeAll(() => {
        // realpath: the scripts print the folders they resolve, and on a Mac the temporary folder is a link (/var is /private/var)
        dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'blast-claims-')));
        repo = path.join(dir, 'repo');
        cache = path.join(dir, 'cache');
        log = path.join(dir, 'stub.log');
        const files: Record<string, string> = {
            '.gitignore': 'clock-generator/tests/game/builds/.scratch/\n',
            'clock-generator/resources/data.json': '{"a":1}', 'package-lock.json': '{}',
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
  const tmp = path.join(env.BLAST_OUT, '.' + k + '.json.' + process.pid + '.tmp');
  fs.writeFileSync(tmp, JSON.stringify({ seconds: Number(k.slice('config-J'.length)) }) + '\\n');
  fs.renameSync(tmp, path.join(env.BLAST_OUT, k + '.json'));
  process.exit(0);
}
fs.writeFileSync(path.join(env.BLAST_OUT, '.drained'), '');
`, { mode: 0o755 });
        stubVitestApi(path.join(repo, 'clock-generator'));
    });
    afterAll(() => { fs.rmSync(dir, { recursive: true, force: true }); });
}
