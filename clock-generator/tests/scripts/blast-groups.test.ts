// scripts/blast/blast.sh with several builds in one start of Vitest: what a build that fails, a slot that ends and a stopped run leave,
// and what the next run makes. The claims and the lock of a run's folder: blast-claims.test.ts, which runs beside this file.
import fs from 'fs';
import path from 'path';
import { createHash } from 'crypto';
import { spawn } from 'child_process';
import { describe, expect, it } from 'vitest';
import { blast, blast_sh, env, fresh, JOBS, ledgerOf, log, repo, withStubRepository } from './stub-blast-repository';

withStubRepository();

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

    it('hands --builds to the dealing, which refuses a build to leave out that is not in the list, and refuses other words', () => {
        for (const builds of ['pull-request', 'after-merge']) {
            const out = fresh('out');
            const done = one(out, {}, '--builds', builds);
            expect(done.status).not.toBe(0);
            expect(done.stderr).toContain('which is no job');
            expect(written(out)).toEqual([]);
        }
        expect(one(fresh('out'), {}, '--builds', 'some').stderr).toContain('not some');
        expect(one(fresh('out'), { BLAST_ONLY: 'J01' }, '--builds', 'after-merge').stderr).toContain('each choose the jobs');
    }, 60000);
});
